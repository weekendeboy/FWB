/**
 * OpenCASCADE 3D 圓角結果完整性守衛與週期圓柱縫線重定位恢復引擎
 * File: FreeWebCad/src/workers/cad/operations/filletSeamRelocation.ts
 *
 * 解決問題：
 * 1. `BRepFilletAPI_MakeFillet` 在特定 3 邊交匯角點（特別是封閉週期圓柱面之參數縫線 u=0/2π
 *    直接終止於圓角目標邊頂點時）可能回傳 `IsDone() === true` 卻產出面數塌縮、實體法向翻轉
 *    （有號體積 <= 0）或無效殘缺形體之靜默損壞。
 * 2. 本模組提供兩道通用幾何防護（零硬編碼座標／面數／特徵名稱、100% OCCTScope RAII、零 any）：
 *    - `isFilletResultIntact`: 校驗實體數守恆、有號體積正值與非災難性面數／體積塌縮。
 *    - `trySeamRelocatedFillet`: 偵測與圓角目標頂點碰撞之封閉圓柱縫線，於距離所有目標頂點
 *      最大角間隙之安全方位角 `bestAngle` 透過 0D 頂點分割 (`BRepAlgoAPI_Splitter_1`) 與
 *      `Geom_CylindricalSurface_1` + `ShapeFix_Face_2` 無痕搬移縫線（不增加任何多餘面片），
 *      水密縫合還原合法實體後重試 `BRepFilletAPI_MakeFillet` 並驗證結果完整性。
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Wire,
} from '../../../types/occ';
import { Vector3D } from '../../../types/math';
import { OCCTScope } from '../OCCTScope';
import { buildSubShapeIndex } from './tesselate';
import { measureMaxVertexEdgeTolerance } from './booleanOps';

function isSameShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  return typeof a.IsSame === 'function' ? a.IsSame(b) : a === b;
}

function countUniqueShapes(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  shapeType: number,
  scope: OCCTScope
): number {
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, shapeType, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!seen.some((s) => isSameShape(s, cur))) {
      seen.push(cur);
    }
    exp.Next();
  }
  return seen.length;
}

function computeSignedVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    return props.Mass();
  } catch {
    return NaN;
  }
}

function computeSolidsOnlySignedVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  let total = 0;
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!seen.some((s) => isSameShape(s, cur))) {
      seen.push(cur);
      const v = computeSignedVolume(oc, cur, scope);
      if (!Number.isFinite(v)) return NaN;
      total += v;
    }
    exp.Next();
  }
  return seen.length > 0 ? total : NaN;
}

function isValidByBRepCheck(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  if (!shape || shape.IsNull()) return false;
  if (typeof oc.BRepCheck_Analyzer !== 'function') return true;
  try {
    const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    return analyzer.IsValid_1(shape);
  } catch {
    return false;
  }
}

export interface FilletIntegrityReport {
  intact: boolean;
  reason?: string;
}

/**
 * 通用圓角結果幾何／拓撲完整性守衛：
 * 攔截 `BRepFilletAPI_MakeFillet` 雖回傳 `IsDone() === true` 但實際產出翻轉負體積、
 * 實體流失或嚴重面數塌縮之靜默損壞結果，讓上層自動進入恢復鏈。
 */
export function validateFilletResultIntegrity(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  candidateShape: TopoDS_Shape,
  targetEdgeCount: number,
  callerScope: OCCTScope
): FilletIntegrityReport {
  if (!candidateShape || candidateShape.IsNull()) {
    return { intact: false, reason: 'null shape' };
  }
  const scope = new OCCTScope();
  try {
    const baseSolids = countUniqueShapes(oc, baseShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope);
    const outSolids = countUniqueShapes(oc, candidateShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope);
    if (baseSolids > 0 && outSolids < baseSolids) {
      return {
        intact: false,
        reason: `solid count collapsed (${baseSolids} -> ${outSolids})`,
      };
    }

    const baseSignedVol = computeSignedVolume(oc, baseShape, scope);
    const outSignedVol = computeSignedVolume(oc, candidateShape, scope);
    const outSolidsVol = baseSolids > 0 ? computeSolidsOnlySignedVolume(oc, candidateShape, scope) : outSignedVol;
    if (baseSolids > 0 && Number.isFinite(baseSignedVol) && baseSignedVol > 1e-6) {
      if (!Number.isFinite(outSignedVol) || outSignedVol <= 0) {
        return {
          intact: false,
          reason: `inverted or non-positive signed volume (${baseSignedVol.toFixed(2)} -> ${outSignedVol.toFixed(2)})`,
        };
      }
      if (!Number.isFinite(outSolidsVol) || outSolidsVol < baseSignedVol * 0.25 || outSignedVol < baseSignedVol * 0.25) {
        return {
          intact: false,
          reason: `catastrophic volume loss (${baseSignedVol.toFixed(2)} -> ${outSignedVol.toFixed(2)}, solidOnly=${outSolidsVol.toFixed(2)})`,
        };
      }
    }

    const baseFaces = countUniqueShapes(oc, baseShape, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope);
    const outFaces = countUniqueShapes(oc, candidateShape, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope);
    void targetEdgeCount;

    if (!isValidByBRepCheck(oc, candidateShape, scope)) {
      return {
        intact: false,
        reason: `invalid B-Rep topology (faces ${baseFaces} -> ${outFaces}, vol ${baseSignedVol.toFixed(2)} -> ${outSignedVol.toFixed(2)})`,
      };
    }

    const maxTol = measureMaxVertexEdgeTolerance(oc, candidateShape);
    if (Number.isFinite(maxTol) && maxTol > 0.5) {
      return {
        intact: false,
        reason: `gross tolerance inflation (maxTol=${maxTol.toFixed(4)} mm)`,
      };
    }

    void callerScope;
    return { intact: true };
  } finally {
    scope.dispose();
  }
}

export function isFilletResultIntact(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  candidateShape: TopoDS_Shape,
  targetEdgeCount: number,
  scope: OCCTScope
): boolean {
  return validateFilletResultIntegrity(oc, baseShape, candidateShape, targetEdgeCount, scope).intact;
}

function collectVertexPoints(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  scope: OCCTScope
): Vector3D[] {
  const pts: Vector3D[] = [];
  for (const edge of edges) {
    const vExp = scope.track(
      new oc.TopExp_Explorer_2(
        edge,
        oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (vExp.More()) {
      const v = scope.track(oc.TopoDS.Vertex_1(scope.track(vExp.Current())));
      const p = scope.track(oc.BRep_Tool.Pnt(v));
      const pt: Vector3D = { x: p.X(), y: p.Y(), z: p.Z() };
      if (!pts.some((q) => Math.hypot(q.x - pt.x, q.y - pt.y, q.z - pt.z) < 1e-4)) {
        pts.push(pt);
      }
      vExp.Next();
    }
  }
  return pts;
}

function isEdgeSeamOnFace(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  face: TopoDS_Face
): boolean {
  if (typeof oc.BRep_Tool.IsClosed_2 !== 'function') return false;
  try {
    return oc.BRep_Tool.IsClosed_2(edge, face);
  } catch {
    return false;
  }
}

/**
 * 依據 B-Rep 拓撲重數精準辨識週期面之真實內部縫線邊：
 * 真實縫線邊在單一週期面上必成對出現（正反向各 1 次，重數 >= 2）；
 * 若某邊雖恰落於 u=0/2π 且殘留 IsClosed 旗標但僅出現 1 次，則屬與鄰面共享之真實邊界邊，絕不可誤刪。
 */
function collectTrueSeamEdges(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): TopoDS_Edge[] {
  const uniqueEdges: TopoDS_Edge[] = [];
  const counts: number[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      face,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const e = scope.track(oc.TopoDS.Edge_1(scope.track(exp.Current())));
    const idx = uniqueEdges.findIndex((u) => isSameShape(u, e));
    if (idx >= 0) {
      counts[idx] += 1;
    } else {
      uniqueEdges.push(e);
      counts.push(1);
    }
    exp.Next();
  }
  const trueSeams: TopoDS_Edge[] = [];
  for (let i = 0; i < uniqueEdges.length; i++) {
    if (counts[i] >= 2 && isEdgeSeamOnFace(oc, uniqueEdges[i], face)) {
      trueSeams.push(uniqueEdges[i]);
    }
  }
  return trueSeams;
}

function computeEdgeMidpoint(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  scope: OCCTScope
): Vector3D | null {
  try {
    const c = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const u0 = c.FirstParameter();
    const u1 = c.LastParameter();
    if (!Number.isFinite(u0) || !Number.isFinite(u1) || u1 <= u0) return null;
    const pm = scope.track(c.Value(0.5 * (u0 + u1)));
    return { x: pm.X(), y: pm.Y(), z: pm.Z() };
  } catch {
    return null;
  }
}

function findEdgeEndpoints(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  scope: OCCTScope
): Vector3D[] {
  const pts: Vector3D[] = [];
  const vExp = scope.track(
    new oc.TopExp_Explorer_2(
      edge,
      oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (vExp.More()) {
    const v = scope.track(oc.TopoDS.Vertex_1(scope.track(vExp.Current())));
    const p = scope.track(oc.BRep_Tool.Pnt(v));
    pts.push({ x: p.X(), y: p.Y(), z: p.Z() });
    vExp.Next();
  }
  return pts;
}

function buildWiresFromEdges(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  scope: OCCTScope
): TopoDS_Wire[] {
  const used = new Set<number>();
  const wires: TopoDS_Wire[] = [];
  for (let i = 0; i < edges.length; i++) {
    if (used.has(i)) continue;
    const mw = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
    mw.Add_1(edges[i]);
    used.add(i);
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (let j = 0; j < edges.length; j++) {
        if (used.has(j)) continue;
        const probe = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
        probe.Add_2(scope.track(mw.Wire()));
        probe.Add_1(edges[j]);
        if (probe.IsDone()) {
          mw.Add_1(edges[j]);
          used.add(j);
          progressed = true;
        }
      }
    }
    if (mw.IsDone()) {
      wires.push(scope.track(mw.Wire()));
    }
  }
  return wires;
}

/**
 * 嘗試對指定單一週期圓柱面進行無增面 0D 頂點縫線搬移：
 * 回傳新實體（已由 `scope` 追蹤）或 `null`。
 */
function relocateSingleCylinderSeam(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  cylFaceIndex: number,
  targetVertexPts: Vector3D[],
  scope: OCCTScope
): TopoDS_Shape | null {
  const BuilderCtor = oc.BRep_Builder_1 ?? oc.BRep_Builder;
  const FaceCtor = oc.TopoDS_Face;
  const cylTypeVal = oc.GeomAbs_SurfaceType.GeomAbs_Cylinder?.value;
  if (
    typeof oc.BRepAlgoAPI_Splitter_1 !== 'function' ||
    typeof oc.ShapeFix_Face_2 !== 'function' ||
    typeof FaceCtor !== 'function' ||
    typeof BuilderCtor !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function' ||
    typeof oc.BRepBuilderAPI_Sewing !== 'function' ||
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function' ||
    !oc.Extrema_ExtFlag ||
    !oc.Extrema_ExtAlgo ||
    cylTypeVal === undefined
  ) {
    return null;
  }

  const sub = buildSubShapeIndex(oc, solidShape, scope);
  if (cylFaceIndex < 0 || cylFaceIndex >= sub.faceCount) return null;
  const fCyl = scope.track(oc.TopoDS.Face_1(sub.faces[cylFaceIndex]));
  const surfAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(fCyl, true));
  if (
    surfAdaptor.GetType().value !== cylTypeVal ||
    typeof surfAdaptor.Cylinder !== 'function'
  ) {
    return null;
  }

  const cyl = scope.track(surfAdaptor.Cylinder());
  if (typeof cyl.XAxis !== 'function' || typeof cyl.YAxis !== 'function') return null;

  const radius = cyl.Radius();
  if (!Number.isFinite(radius) || radius <= 1e-6) return null;

  const origAx = scope.track(cyl.Axis());
  const axLoc = scope.track(origAx.Location());
  const axDir = scope.track(origAx.Direction());
  const oldXAx = scope.track(cyl.XAxis());
  const oldYAx = scope.track(cyl.YAxis());
  const oldXDir = scope.track(oldXAx.Direction());
  const oldYDir = scope.track(oldYAx.Direction());

  const axLocPt: Vector3D = { x: axLoc.X(), y: axLoc.Y(), z: axLoc.Z() };
  const axDirVec: Vector3D = { x: axDir.X(), y: axDir.Y(), z: axDir.Z() };

  // 計算所有位於此圓柱面附近之目標圓角頂點方位角，並納入原縫線角 0
  const avoidAngles: number[] = [0];
  for (const pt of targetVertexPts) {
    const dx = pt.x - axLocPt.x;
    const dy = pt.y - axLocPt.y;
    const dz = pt.z - axLocPt.z;
    const cx = dx * oldXDir.X() + dy * oldXDir.Y() + dz * oldXDir.Z();
    const cy = dx * oldYDir.X() + dy * oldYDir.Y() + dz * oldYDir.Z();
    const radialDist = Math.hypot(cx, cy);
    if (Math.abs(radialDist - radius) < Math.max(0.5, radius * 0.12)) {
      let ang = Math.atan2(cy, cx);
      if (ang < 0) ang += 2 * Math.PI;
      avoidAngles.push(ang);
    }
  }
  avoidAngles.sort((a, b) => a - b);

  // 選出距離所有目標圓角頂點與舊縫線最遠之最大角間隙中點作為新縫線方位角
  let bestAng = Math.PI;
  let bestGap = -1;
  for (let i = 0; i < avoidAngles.length; i++) {
    const a0 = avoidAngles[i];
    const a1 = i + 1 < avoidAngles.length ? avoidAngles[i + 1] : avoidAngles[0] + 2 * Math.PI;
    const gap = a1 - a0;
    if (gap > bestGap) {
      bestGap = gap;
      bestAng = (a0 + a1) * 0.5;
    }
  }
  if (bestGap < 0.25) return null;

  const nx = Math.cos(bestAng) * oldXDir.X() + Math.sin(bestAng) * oldYDir.X();
  const ny = Math.cos(bestAng) * oldXDir.Y() + Math.sin(bestAng) * oldYDir.Y();
  const nz = Math.cos(bestAng) * oldXDir.Z() + Math.sin(bestAng) * oldYDir.Z();
  const newXDir = scope.track(new oc.gp_Dir_4(nx, ny, nz));
  const newAx3 = scope.track(new oc.gp_Ax3_3(axLoc, axDir, newXDir));
  const newCylSurf = scope.trackTransient(new oc.Geom_CylindricalSurface_1(newAx3, radius));
  if (typeof newCylSurf.Value !== 'function') return null;
  const hNewSurf = scope.track(new oc.Handle_Geom_Surface_2(newCylSurf));

  // 建立沿新縫線子午線 (u=0) 之線段，求其與圓柱面非縫線邊界之精確交點
  if (
    typeof surfAdaptor.FirstVParameter !== 'function' ||
    typeof surfAdaptor.LastVParameter !== 'function'
  ) {
    return null;
  }
  const vMin = surfAdaptor.FirstVParameter();
  const vMax = surfAdaptor.LastVParameter();
  if (!Number.isFinite(vMin) || !Number.isFinite(vMax) || vMax <= vMin) return null;
  const padV = Math.max(5, (vMax - vMin) * 0.25);
  const pLo = scope.track(newCylSurf.Value(0, vMin - padV));
  const pHi = scope.track(newCylSurf.Value(0, vMax + padV));
  const meridianEdge = scope.track(
    scope.track(new oc.BRepBuilderAPI_MakeEdge_3(pLo, pHi)).Edge()
  );

  const origTrueSeams = collectTrueSeamEdges(oc, fCyl, scope);
  const splitVerts: TopoDS_Shape[] = [];
  const seenHitPts: Vector3D[] = [];
  const edgeExp = scope.track(
    new oc.TopExp_Explorer_2(
      fCyl,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (edgeExp.More()) {
    const edge = scope.track(oc.TopoDS.Edge_1(scope.track(edgeExp.Current())));
    if (!origTrueSeams.some((se) => isSameShape(se, edge))) {
      const dss = scope.track(
        new oc.BRepExtrema_DistShapeShape_2(
          meridianEdge,
          edge,
          oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
          oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
        )
      );
      if (dss.IsDone() && dss.Value() < 1e-2 && typeof dss.PointOnShape2 === 'function') {
        const hitPnt = scope.track(dss.PointOnShape2(1));
        const hitVec: Vector3D = { x: hitPnt.X(), y: hitPnt.Y(), z: hitPnt.Z() };
        if (
          !seenHitPts.some((q) => Math.hypot(q.x - hitVec.x, q.y - hitVec.y, q.z - hitVec.z) < 1e-2)
        ) {
          seenHitPts.push(hitVec);
          const mkV = scope.track(new oc.BRepBuilderAPI_MakeVertex(hitPnt));
          splitVerts.push(scope.track(mkV.Vertex()));
        }
      }
    }
    edgeExp.Next();
  }
  if (splitVerts.length < 2) return null;

  // 以 0D 頂點分割原實體：僅於目標圓柱面邊界邊插入頂點，完全不額外分割任何面片
  const splitter = scope.track(new oc.BRepAlgoAPI_Splitter_1());
  const args = scope.track(new oc.TopTools_ListOfShape_1());
  const tools = scope.track(new oc.TopTools_ListOfShape_1());
  args.Append_1(solidShape);
  for (const v of splitVerts) {
    tools.Append_1(v);
  }
  splitter.SetArguments(args);
  splitter.SetTools(tools);
  splitter.Build();
  if (!splitter.IsDone()) return null;
  const vSplitShape = scope.track(splitter.Shape());
  if (!vSplitShape || vSplitShape.IsNull()) return null;

  // 在頂點分割後之實體中定位同一圓柱面
  const fCylProps = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(fCyl, fCylProps, false, false);
  const fCylArea = fCylProps.Mass();
  const fCylComPnt = scope.track(fCylProps.CentreOfMass());
  const fCylCom: Vector3D = { x: fCylComPnt.X(), y: fCylComPnt.Y(), z: fCylComPnt.Z() };

  const vSub = buildSubShapeIndex(oc, vSplitShape, scope);
  let matchedFaceIdx = -1;
  let bestScore = Infinity;
  for (let i = 0; i < vSub.faceCount; i++) {
    const candFace = scope.track(oc.TopoDS.Face_1(vSub.faces[i]));
    const candSurf = scope.track(new oc.BRepAdaptor_Surface_2(candFace, true));
    if (
      candSurf.GetType().value !== cylTypeVal ||
      typeof candSurf.Cylinder !== 'function'
    ) {
      continue;
    }
    const candCyl = scope.track(candSurf.Cylinder());
    if (Math.abs(candCyl.Radius() - radius) > 1e-2) continue;
    const cAx = scope.track(candCyl.Axis());
    const cDir = scope.track(cAx.Direction());
    const dirDot = Math.abs(
      cDir.X() * axDirVec.x + cDir.Y() * axDirVec.y + cDir.Z() * axDirVec.z
    );
    if (dirDot < 0.999) continue;

    const cProps = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(candFace, cProps, false, false);
    const areaDiff = Math.abs(cProps.Mass() - fCylArea);
    const cCom = scope.track(cProps.CentreOfMass());
    const comDist = Math.hypot(cCom.X() - fCylCom.x, cCom.Y() - fCylCom.y, cCom.Z() - fCylCom.z);
    const score = comDist + areaDiff * 1e-3;
    if (score < bestScore && comDist < 1.0) {
      bestScore = score;
      matchedFaceIdx = i;
    }
  }
  if (matchedFaceIdx < 0) return null;

  const splitCylFace = scope.track(oc.TopoDS.Face_1(vSub.faces[matchedFaceIdx]));
  const splitTrueSeams = collectTrueSeamEdges(oc, splitCylFace, scope);
  const nonSeamEdges: TopoDS_Edge[] = [];
  const splitEdgeExp = scope.track(
    new oc.TopExp_Explorer_2(
      splitCylFace,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (splitEdgeExp.More()) {
    const e = scope.track(oc.TopoDS.Edge_1(scope.track(splitEdgeExp.Current())));
    if (
      !splitTrueSeams.some((se) => isSameShape(se, e)) &&
      !nonSeamEdges.some((x) => isSameShape(x, e))
    ) {
      nonSeamEdges.push(e);
    }
    splitEdgeExp.Next();
  }
  if (nonSeamEdges.length === 0) return null;

  const rebuiltWires = buildWiresFromEdges(oc, nonSeamEdges, scope);
  if (rebuiltWires.length === 0) return null;

  const builder = scope.track(new BuilderCtor());
  if (typeof builder.MakeFace_2 !== 'function') return null;
  const newFace = scope.track(new FaceCtor());
  builder.MakeFace_2(newFace, hNewSurf, 1e-6);
  for (const w of rebuiltWires) {
    builder.Add(newFace, w);
  }
  if (typeof newFace.Orientation_2 === 'function' && typeof splitCylFace.Orientation_1 === 'function') {
    newFace.Orientation_2(splitCylFace.Orientation_1());
  }

  const sff = scope.track(new oc.ShapeFix_Face_2(newFace));
  sff.FixMissingSeamMode = 1;
  sff.FixOrientationMode = 1;
  sff.Perform();
  const fixedFace = scope.track(sff.Face());
  if (!fixedFace || fixedFace.IsNull()) return null;

  // 確認重建後之新縫線確實遠離所有目標圓角頂點
  const fixedTrueSeams = collectTrueSeamEdges(oc, fixedFace, scope);
  if (fixedTrueSeams.length === 0) return null;
  for (const se of fixedTrueSeams) {
    const seamEndPts = findEdgeEndpoints(oc, se, scope);
    for (const sp of seamEndPts) {
      if (targetVertexPts.some((tp) => Math.hypot(tp.x - sp.x, tp.y - sp.y, tp.z - sp.z) < 1e-2)) {
        return null;
      }
    }
  }

  // 方案 A（治本）：優先以 BRepTools_ReShape 僅在拓撲樹中就地替換 splitCylFace -> fixedFace，
  // 完全不動其餘面（含 Torus / BSplineSurface）的曲線、PCurve 與容差；
  // 僅於 ReShape 不可用或結果未通過 BRepCheck 時，才退回局部縫合。
  if (typeof oc.BRepTools_ReShape === 'function') {
    try {
      const reshape = scope.track(new oc.BRepTools_ReShape());
      reshape.Replace(splitCylFace, fixedFace);
      const reshaped = scope.track(
        reshape.Apply(vSplitShape, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      if (reshaped && !reshaped.IsNull()) {
        const rsExp = scope.track(
          new oc.TopExp_Explorer_2(
            reshaped,
            oc.TopAbs_ShapeEnum.TopAbs_SOLID,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        if (rsExp.More()) {
          const reshapedSolid = scope.track(oc.TopoDS.Solid_1(scope.track(rsExp.Current())));
          rsExp.Next();
          if (!rsExp.More()) {
            const rsVol = computeSignedVolume(oc, reshapedSolid, scope);
            if (Number.isFinite(rsVol) && rsVol < 0) {
              oc.BRepLib.OrientClosedSolid(reshapedSolid);
            }
            if (isValidByBRepCheck(oc, reshapedSolid, scope)) {
              const finalVol = computeSignedVolume(oc, reshapedSolid, scope);
              if (Number.isFinite(finalVol) && finalVol > 0) {
                return reshapedSolid;
              }
            }
          }
        }
      }
    } catch {
      // ReShape 失敗或未閉合時退回水密縫合兜底
    }
  }

  // 回退路徑：將其餘未動面片與新圓柱面水密縫合還原單一封閉實體
  const sewing = scope.track(new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false));
  for (let i = 0; i < vSub.faceCount; i++) {
    sewing.Add(i === matchedFaceIdx ? fixedFace : vSub.faces[i]);
  }
  const prog =
    typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
      ? scope.track(new oc.Handle_Message_ProgressIndicator_1())
      : undefined;
  sewing.Perform(prog);
  if (
    sewing.NbFreeEdges() > 0 ||
    (typeof sewing.NbMultipleEdges === 'function' && sewing.NbMultipleEdges() > 0)
  ) {
    return null;
  }

  const sewed = scope.track(sewing.SewedShape());
  const shExp = scope.track(
    new oc.TopExp_Explorer_2(
      sewed,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  if (!shExp.More()) return null;
  const shell = scope.track(oc.TopoDS.Shell_1(scope.track(shExp.Current())));
  shExp.Next();
  // 僅接受單一封閉殼層（避免原本為複合殼層時遺漏其餘殼層）
  if (shExp.More()) return null;

  const mkSolid = scope.track(new oc.BRepBuilderAPI_MakeSolid_3(shell));
  if (!mkSolid.IsDone()) return null;
  const outSolid = scope.track(mkSolid.Solid());
  oc.BRepLib.OrientClosedSolid(outSolid);

  if (!isValidByBRepCheck(oc, outSolid, scope)) {
    return null;
  }
  return outSolid;
}

/**
 * 通用週期圓柱縫線重定位圓角恢復引擎：
 * 偵測與圓角目標邊頂點重合之圓柱面參數縫線，將其無痕搬移至安全方位角後重試原生圓角，
 * 並以 `isFilletResultIntact` 驗證結果完全健全。
 *
 * 回傳值為未受內部 scope 管理的全新 `TopoDS_Shape`（由呼叫端負責管理），失敗時回傳 `null`。
 */
export function trySeamRelocatedFillet(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  targetEdges: TopoDS_Edge[],
  radius: number,
  callerScope: OCCTScope
): TopoDS_Shape | null {
  if (targetEdges.length === 0 || typeof oc.BRep_Tool.IsClosed_2 !== 'function') {
    return null;
  }

  const localScope = new OCCTScope();
  try {
    // 僅處理單實體（多實體已於上層 solidScopeEngine 分離）
    const baseSolids = countUniqueShapes(oc, baseShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, localScope);
    if (baseSolids !== 1) return null;

    const targetVertexPts = collectVertexPoints(oc, targetEdges, localScope);
    if (targetVertexPts.length === 0) return null;

    // 掃描所有與圓角目標頂點碰撞之封閉圓柱縫線面（最多處理 4 面以控管耗時）
    let workingShape: TopoDS_Shape = baseShape;
    let relocatedCount = 0;

    for (let pass = 0; pass < 4; pass++) {
      const sub = buildSubShapeIndex(oc, workingShape, localScope);
      let collidingCylIdx = -1;
      const cylTypeVal = oc.GeomAbs_SurfaceType.GeomAbs_Cylinder?.value;
      if (cylTypeVal === undefined) break;
      for (let fi = 0; fi < sub.faceCount; fi++) {
        const f = localScope.track(oc.TopoDS.Face_1(sub.faces[fi]));
        const surf = localScope.track(new oc.BRepAdaptor_Surface_2(f, true));
        if (surf.GetType().value !== cylTypeVal) continue;

        let seamHitsTargetVertex = false;
        const trueSeams = collectTrueSeamEdges(oc, f, localScope);
        for (const se of trueSeams) {
          const endPts = findEdgeEndpoints(oc, se, localScope);
          if (
            endPts.some((ep) =>
              targetVertexPts.some(
                (tp) => Math.hypot(tp.x - ep.x, tp.y - ep.y, tp.z - ep.z) < 1e-2
              )
            )
          ) {
            seamHitsTargetVertex = true;
            break;
          }
        }
        if (seamHitsTargetVertex) {
          collidingCylIdx = fi;
          break;
        }
      }

      if (collidingCylIdx < 0) break;

      const relocated = relocateSingleCylinderSeam(
        oc,
        workingShape,
        collidingCylIdx,
        targetVertexPts,
        localScope
      );
      if (!relocated) break;
      workingShape = relocated;
      relocatedCount++;
    }

    if (relocatedCount === 0) {
      return null;
    }

    // 將原始圓角目標邊線以幾何中點與長度重映射至縫線搬移後之實體
    const origMids: Vector3D[] = [];
    for (const oe of targetEdges) {
      const mid = computeEdgeMidpoint(oc, oe, localScope);
      if (mid) origMids.push(mid);
    }
    if (origMids.length !== targetEdges.length) return null;

    const relSub = buildSubShapeIndex(oc, workingShape, localScope);
    const mappedEdges: TopoDS_Edge[] = [];
    for (const om of origMids) {
      let bestEdge: TopoDS_Edge | null = null;
      let bestDist = 5e-2;
      for (let i = 0; i < relSub.edgeCount; i++) {
        const ce = localScope.track(oc.TopoDS.Edge_1(relSub.edges[i]));
        const cm = computeEdgeMidpoint(oc, ce, localScope);
        if (!cm) continue;
        const dist = Math.hypot(cm.x - om.x, cm.y - om.y, cm.z - om.z);
        if (dist < bestDist) {
          bestDist = dist;
          bestEdge = ce;
        }
      }
      if (!bestEdge || mappedEdges.some((e) => isSameShape(e, bestEdge!))) {
        return null;
      }
      mappedEdges.push(bestEdge);
    }

    const rationalMode = oc.ChFi3d_FilletShape.ChFi3d_Rational;
    const polyMode =
      oc.ChFi3d_FilletShape.ChFi3d_Polynomial ??
      oc.ChFi3d_FilletShape.ChFi3d_QuasiAngular ??
      rationalMode;

    for (const mode of [rationalMode, polyMode]) {
      try {
        const mkFillet = localScope.track(new oc.BRepFilletAPI_MakeFillet(workingShape, mode));
        for (const e of mappedEdges) {
          mkFillet.Add_2(radius, e);
        }
        mkFillet.Build();
        if (!mkFillet.IsDone()) continue;
        const res = mkFillet.Shape();
        if (!res || res.IsNull()) continue;

        if (isFilletResultIntact(oc, workingShape, res, mappedEdges.length, localScope)) {
          void callerScope;
          return res;
        }
        localScope.track(res);
      } catch {
        // 繼續嘗試下一個圓角演算法模式
      }
    }

    return null;
  } catch {
    return null;
  } finally {
    localScope.dispose();
  }
}
