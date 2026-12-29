/**
 * 精準修剪型 Optimal B-Rep 包圍盒計算模組（零網格化）
 * File: FreeWebCad/src/workers/cad/operations/optimalBBox.ts
 *
 * 演算法：
 * 1. Vertex Seed：先以所有拓撲頂點座標建立內界（innerBox ⊆ ExactBBox）。
 * 2. Whole-Shape Fast-Exit：以單次 BRepBndLib.Add(shape, box, false) 檢查，
 *    若保守包圍盒已完全落在頂點內界內（如純多面體），直接零 AddOptimal 回傳。
 * 3. Face Loose-Box Culling：僅保留保守包圍盒凸出目前 innerBox 之候選面。
 * 4. Free-Edge Handling：針對不隸屬任何面的自由邊（TopAbs_EDGE avoid TopAbs_FACE）進行 AddOptimal。
 * 5. Descending-Protrusion Pruning：依凸出量由大到小排序，先行展開 innerBox，
 *    動態剪枝後續已被涵蓋的候選面後，才呼叫 BRepBndLib.AddOptimal(face, box, false, false)。
 *
 * 注意：所有 Emscripten C++ 實例皆納入 OCCTScope / iterScope RAII 回收。
 */

import type { Bnd_Box, OpenCascadeInstance, TopoDS_Face, TopoDS_Shape } from '../../../types/occ';
import { OCCTScope } from '../OCCTScope';

export interface ExactOptimalBBoxStats {
  totalFaces: number;
  candidateFaces: number;
  evaluatedFaces: number;
  evaluatedFreeEdges: number;
  usedWholeShapeFastExit: boolean;
  usedLegacyMeshFallback: boolean;
}

export interface ExactOptimalBBoxResult {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
  spanX: number;
  spanY: number;
  spanZ: number;
  stats: ExactOptimalBBoxStats;
}

interface CandidateFace {
  face: TopoDS_Face;
  bMinX: number;
  bMinY: number;
  bMinZ: number;
  bMaxX: number;
  bMaxY: number;
  bMaxZ: number;
  protrusion: number;
}

function createZeroResult(
  statsOverrides?: Partial<ExactOptimalBBoxStats>
): ExactOptimalBBoxResult {
  return {
    min: { x: 0, y: 0, z: 0 },
    max: { x: 0, y: 0, z: 0 },
    spanX: 0,
    spanY: 0,
    spanZ: 0,
    stats: {
      totalFaces: 0,
      candidateFaces: 0,
      evaluatedFaces: 0,
      evaluatedFreeEdges: 0,
      usedWholeShapeFastExit: false,
      usedLegacyMeshFallback: false,
      ...statsOverrides,
    },
  };
}

function readBoxExtents(
  box: Bnd_Box
): [number, number, number, number, number, number] {
  if (
    typeof box.GetXMin === 'function' &&
    typeof box.GetYMin === 'function' &&
    typeof box.GetZMin === 'function' &&
    typeof box.GetXMax === 'function' &&
    typeof box.GetYMax === 'function' &&
    typeof box.GetZMax === 'function'
  ) {
    return [
      box.GetXMin(),
      box.GetYMin(),
      box.GetZMin(),
      box.GetXMax(),
      box.GetYMax(),
      box.GetZMax(),
    ];
  }

  const pntScope = new OCCTScope();
  try {
    const minPnt = pntScope.track(box.CornerMin());
    const maxPnt = pntScope.track(box.CornerMax());
    return [
      minPnt.X(),
      minPnt.Y(),
      minPnt.Z(),
      maxPnt.X(),
      maxPnt.Y(),
      maxPnt.Z(),
    ];
  } finally {
    pntScope.dispose();
  }
}

function resetOrCreateBox(
  oc: OpenCascadeInstance,
  reusableBox: Bnd_Box | null,
  iterScope: OCCTScope
): Bnd_Box {
  if (reusableBox && typeof reusableBox.SetVoid === 'function') {
    reusableBox.SetVoid();
    return reusableBox;
  }
  return iterScope.track(new oc.Bnd_Box_1());
}

/**
 * 計算形體的精準軸對齊包圍盒（與 BRepBndLib.AddOptimal(shape, box, false, false) 數值一致，
 * 透過頂點內界 + 保守包圍盒凸出排序剪枝大幅降低 WASM AddOptimal 呼叫量且完全免三角網格化）。
 */
export function computeExactOptimalBBox(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | null | undefined,
  scope: OCCTScope
): ExactOptimalBBoxResult {
  if (!shape || shape.IsNull()) {
    return createZeroResult();
  }

  const addOptimal = oc.BRepBndLib?.AddOptimal;
  if (typeof addOptimal !== 'function') {
    scope.track(new oc.BRepMesh_IncrementalMesh_2(shape, 0.05, false, 0.5, false));
    const legacyBox = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, legacyBox, true);
    if (legacyBox.IsVoid()) {
      return createZeroResult({ usedLegacyMeshFallback: true });
    }
    const [minX, minY, minZ, maxX, maxY, maxZ] = readBoxExtents(legacyBox);
    return {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
      spanX: maxX - minX,
      spanY: maxY - minY,
      spanZ: maxZ - minZ,
      stats: {
        totalFaces: 0,
        candidateFaces: 0,
        evaluatedFaces: 0,
        evaluatedFreeEdges: 0,
        usedWholeShapeFastExit: false,
        usedLegacyMeshFallback: true,
      },
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const grow = (x: number, y: number, z: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  };

  // 1. Seed innerBox with all topological vertices (strictly on the shape surface)
  const vExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (vExp.More()) {
    const iterScope = new OCCTScope();
    try {
      const cur = iterScope.track(vExp.Current());
      const v = iterScope.track(oc.TopoDS.Vertex_1(cur));
      const p = iterScope.track(oc.BRep_Tool.Pnt(v));
      grow(p.X(), p.Y(), p.Z());
    } finally {
      iterScope.dispose();
    }
    vExp.Next();
  }

const CONTAINMENT_EPS = 1e-6;

  // 2. Whole-shape fast-exit for pure polyhedra / shapes bounded by vertices
  const looseBox = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, looseBox, false);
  if (looseBox.IsVoid()) {
    return createZeroResult();
  }
  const hasVertexSeed = Number.isFinite(minX);
  if (hasVertexSeed) {
    const [wMinX, wMinY, wMinZ, wMaxX, wMaxY, wMaxZ] = readBoxExtents(looseBox);
    if (
      wMinX >= minX - CONTAINMENT_EPS &&
      wMinY >= minY - CONTAINMENT_EPS &&
      wMinZ >= minZ - CONTAINMENT_EPS &&
      wMaxX <= maxX + CONTAINMENT_EPS &&
      wMaxY <= maxY + CONTAINMENT_EPS &&
      wMaxZ <= maxZ + CONTAINMENT_EPS
    ) {
      return {
        min: { x: minX, y: minY, z: minZ },
        max: { x: maxX, y: maxY, z: maxZ },
        spanX: maxX - minX,
        spanY: maxY - minY,
        spanZ: maxZ - minZ,
        stats: {
          totalFaces: 0,
          candidateFaces: 0,
          evaluatedFaces: 0,
          evaluatedFreeEdges: 0,
          usedWholeShapeFastExit: true,
          usedLegacyMeshFallback: false,
        },
      };
    }
  }

  // 3. Collect faces whose loose conservative box protrudes beyond innerBox
  const candidates: CandidateFace[] = [];
  let totalFaces = 0;
  const fExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (fExp.More()) {
    totalFaces++;
    const iterScope = new OCCTScope();
    try {
      const cur = iterScope.track(fExp.Current());
      const face = oc.TopoDS.Face_1(cur);
      const faceBox = resetOrCreateBox(oc, looseBox, iterScope);
      oc.BRepBndLib.Add(face, faceBox, false);
      if (!faceBox.IsVoid()) {
        const [bMinX, bMinY, bMinZ, bMaxX, bMaxY, bMaxZ] = readBoxExtents(faceBox);
        const protrusion = !Number.isFinite(minX)
          ? Infinity
          : Math.max(
              minX - bMinX,
              minY - bMinY,
              minZ - bMinZ,
              bMaxX - maxX,
              bMaxY - maxY,
              bMaxZ - maxZ
            );
        if (protrusion > CONTAINMENT_EPS) {
          scope.track(face);
          candidates.push({
            face,
            bMinX,
            bMinY,
            bMinZ,
            bMaxX,
            bMaxY,
            bMaxZ,
            protrusion,
          });
        } else {
          iterScope.track(face);
        }
      } else {
        iterScope.track(face);
      }
    } finally {
      iterScope.dispose();
    }
    fExp.Next();
  }

  // 4. Free-edge handling (edges not owned by any face; empty on closed solids/shells)
  const optBox = scope.track(new oc.Bnd_Box_1());
  let evaluatedFreeEdges = 0;
  const eExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_FACE
    )
  );
  while (eExp.More()) {
    const iterScope = new OCCTScope();
    try {
      const cur = iterScope.track(eExp.Current());
      const edge = iterScope.track(oc.TopoDS.Edge_1(cur));
      const edgeLooseBox = resetOrCreateBox(oc, looseBox, iterScope);
      oc.BRepBndLib.Add(edge, edgeLooseBox, false);
      if (!edgeLooseBox.IsVoid()) {
        const [bMinX, bMinY, bMinZ, bMaxX, bMaxY, bMaxZ] = readBoxExtents(edgeLooseBox);
        const protrudes =
          !Number.isFinite(minX) ||
          bMinX < minX - CONTAINMENT_EPS ||
          bMinY < minY - CONTAINMENT_EPS ||
          bMinZ < minZ - CONTAINMENT_EPS ||
          bMaxX > maxX + CONTAINMENT_EPS ||
          bMaxY > maxY + CONTAINMENT_EPS ||
          bMaxZ > maxZ + CONTAINMENT_EPS;
        if (protrudes) {
          const edgeOptBox = resetOrCreateBox(oc, optBox, iterScope);
          addOptimal.call(oc.BRepBndLib, edge, edgeOptBox, false, false);
          evaluatedFreeEdges++;
          if (!edgeOptBox.IsVoid()) {
            const [oMinX, oMinY, oMinZ, oMaxX, oMaxY, oMaxZ] = readBoxExtents(edgeOptBox);
            grow(oMinX, oMinY, oMinZ);
            grow(oMaxX, oMaxY, oMaxZ);
          }
        }
      }
    } finally {
      iterScope.dispose();
    }
    eExp.Next();
  }

  // 5. Sort candidates by descending protrusion so outermost faces expand innerBox earliest
  candidates.sort((a, b) => {
    if (a.protrusion === b.protrusion) return 0;
    return b.protrusion - a.protrusion;
  });

  let evaluatedFaces = 0;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const stillProtrudes =
      !Number.isFinite(minX) ||
      c.bMinX < minX - CONTAINMENT_EPS ||
      c.bMinY < minY - CONTAINMENT_EPS ||
      c.bMinZ < minZ - CONTAINMENT_EPS ||
      c.bMaxX > maxX + CONTAINMENT_EPS ||
      c.bMaxY > maxY + CONTAINMENT_EPS ||
      c.bMaxZ > maxZ + CONTAINMENT_EPS;
    if (!stillProtrudes) continue;

    const iterScope = new OCCTScope();
    try {
      const faceOptBox = resetOrCreateBox(oc, optBox, iterScope);
      addOptimal.call(oc.BRepBndLib, c.face, faceOptBox, false, false);
      evaluatedFaces++;
      if (!faceOptBox.IsVoid()) {
        const [oMinX, oMinY, oMinZ, oMaxX, oMaxY, oMaxZ] = readBoxExtents(faceOptBox);
        grow(oMinX, oMinY, oMinZ);
        grow(oMaxX, oMaxY, oMaxZ);
      }
    } finally {
      iterScope.dispose();
    }
  }

  // 6. Final safety fallback for degenerate shapes with no vertices/faces/free edges
  if (!Number.isFinite(minX)) {
    const iterScope = new OCCTScope();
    try {
      const fallbackOptBox = resetOrCreateBox(oc, optBox, iterScope);
      addOptimal.call(oc.BRepBndLib, shape, fallbackOptBox, false, false);
      if (!fallbackOptBox.IsVoid()) {
        const [oMinX, oMinY, oMinZ, oMaxX, oMaxY, oMaxZ] = readBoxExtents(fallbackOptBox);
        grow(oMinX, oMinY, oMinZ);
        grow(oMaxX, oMaxY, oMaxZ);
      }
    } finally {
      iterScope.dispose();
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
    return createZeroResult({
      totalFaces,
      candidateFaces: candidates.length,
      evaluatedFaces,
      evaluatedFreeEdges,
    });
  }

  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    spanX: maxX - minX,
    spanY: maxY - minY,
    spanZ: maxZ - minZ,
    stats: {
      totalFaces,
      candidateFaces: candidates.length,
      evaluatedFaces,
      evaluatedFreeEdges,
      usedWholeShapeFastExit: false,
      usedLegacyMeshFallback: false,
    },
  };
}
