/**
 * 實體分割切割刀片建構器（基準面／草圖薄片／延伸單面）
 * File: FreeWebCad/src/workers/cad/operations/splitToolBuilder.ts
 */


import type { Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
} from '../../../types/occ';
import type { SketchEntity } from '../../../types/sketch';
import type { SketchPlaneDefinition } from '../../../utils/sketchPlaneMath';
import type { SplitBodyMode, SplitBodyChunkMetadata } from '../../../types/features';
import { OCCTScope } from '../OCCTScope';
import { createBRepBuilder, createTopoDSCompound } from '../occtCompat';
import { ensureCompoundConstructors } from './makeTransform';
import {
  buildSketchPathWire,
  normalizeSketchEntities,
  buildEdgeSegmentsAndLoops,
} from './wireEdgeBuilder';

export type SplitToolInput =
  | {
      kind: 'DATUM_PLANE';
      plane: SketchPlaneDefinition;
    }
  | {
      kind: 'SKETCH';
      entities: SketchEntity[] | Record<string, SketchEntity>;
      plane: SketchPlaneDefinition;
    }
  | {
      kind: 'SURFACE' | 'FACE';
      shape: TopoDS_Shape;
    }
  | {
      kind: 'SOLID';
      shape: TopoDS_Shape;
    };

export interface MakeSplitParams {
  mode: SplitBodyMode;
  targetSolids: TopoDS_Shape[];
  tools?: SplitToolInput[];
  keptBodyIndices?: number[];
  autoExtendTools?: boolean;
  mergeCoincidentInterfaces?: boolean;
}

export interface MakeSplitResult {
  shape: TopoDS_Shape;
  chunks: SplitBodyChunkMetadata[];
  allChunkCount: number;
}

export const SPLIT_CHUNK_PALETTE = [
  '#38bdf8',
  '#f59e0b',
  '#34d399',
  '#f472b6',
  '#a78bfa',
  '#fb7185',
  '#2dd4bf',
  '#facc15',
];

export interface Box3D {
  min: Vector3D;
  max: Vector3D;
}

export function getNumericEnumValue(raw: unknown): number | undefined {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

export function computeBoxForShapes(
  oc: OpenCascadeInstance,
  shapes: TopoDS_Shape[],
  scope: OCCTScope
): Box3D | null {
  if (typeof oc.Bnd_Box_1 !== 'function' || !oc.BRepBndLib) {
    return null;
  }
  const box = scope.track(new oc.Bnd_Box_1());
  let added = false;
  for (const s of shapes) {
    if (s && !s.IsNull()) {
      oc.BRepBndLib.Add(s, box, false);
      added = true;
    }
  }
  if (!added || box.IsVoid()) {
    return null;
  }
  const cMin = scope.track(box.CornerMin());
  const cMax = scope.track(box.CornerMax());
  return {
    min: { x: cMin.X(), y: cMin.Y(), z: cMin.Z() },
    max: { x: cMax.X(), y: cMax.Y(), z: cMax.Z() },
  };
}

export function getBoxMetrics(box: Box3D | null): { center: Vector3D; diag: number } {
  if (!box) {
    return { center: { x: 0, y: 0, z: 0 }, diag: 100 };
  }
  const dx = box.max.x - box.min.x;
  const dy = box.max.y - box.min.y;
  const dz = box.max.z - box.min.z;
  return {
    center: {
      x: (box.min.x + box.max.x) * 0.5,
      y: (box.min.y + box.max.y) * 0.5,
      z: (box.min.z + box.max.z) * 0.5,
    },
    diag: Math.max(20, Math.hypot(dx, dy, dz)),
  };
}

export function doesBoxEnvelopeTarget(toolBox: Box3D | null, targetBox: Box3D | null, margin = 2.0): boolean {
  if (!toolBox || !targetBox) return true;
  return (
    toolBox.min.x <= targetBox.min.x - margin &&
    toolBox.max.x >= targetBox.max.x + margin &&
    toolBox.min.y <= targetBox.min.y - margin &&
    toolBox.max.y >= targetBox.max.y + margin &&
    toolBox.min.z <= targetBox.min.z - margin &&
    toolBox.max.z >= targetBox.max.z + margin
  );
}

export function normalizeVec3(v: Vector3D, fallback: Vector3D): Vector3D {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len <= 1e-12) return fallback;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

export function chooseOrthonormalAxes(normal: Vector3D): { xDir: Vector3D; yDir: Vector3D } {
  const ref = Math.abs(normal.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const xRaw: Vector3D = {
    x: ref.y * normal.z - ref.z * normal.y,
    y: ref.z * normal.x - ref.x * normal.z,
    z: ref.x * normal.y - ref.y * normal.x,
  };
  const xDir = normalizeVec3(xRaw, { x: 1, y: 0, z: 0 });
  const yDir = normalizeVec3(
    {
      x: normal.y * xDir.z - normal.z * xDir.y,
      y: normal.z * xDir.x - normal.x * xDir.z,
      z: normal.x * xDir.y - normal.y * xDir.x,
    },
    { x: 0, y: 1, z: 0 }
  );
  return { xDir, yDir };
}

export function collectFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Face[] {
  const faces: TopoDS_Face[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    faces.push(scope.track(oc.TopoDS.Face_1(cur)));
    exp.Next();
  }
  return faces;
}

export function isPlanarFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): boolean {
  try {
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const surfType = getNumericEnumValue(surf.GetType());
    const planeType = getNumericEnumValue(oc.GeomAbs_SurfaceType?.GeomAbs_Plane);
    return surfType !== undefined && planeType !== undefined && surfType === planeType;
  } catch {
    return false;
  }
}

export function makeEnlargedPlanarFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  targetCenter: Vector3D,
  halfSpan: number,
  scope: OCCTScope
): TopoDS_Face | null {
  try {
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const pln = scope.track(surf.Plane());
    const ax1 = scope.track(pln.Axis());
    const locPnt = scope.track(pln.Location());
    const dir = scope.track(ax1.Direction());
    const origin: Vector3D = { x: locPnt.X(), y: locPnt.Y(), z: locPnt.Z() };
    const normal = normalizeVec3({ x: dir.X(), y: dir.Y(), z: dir.Z() }, { x: 0, y: 0, z: 1 });
    const { xDir, yDir } = chooseOrthonormalAxes(normal);
    const toTarget = {
      x: targetCenter.x - origin.x,
      y: targetCenter.y - origin.y,
      z: targetCenter.z - origin.z,
    };
    const uCenter = toTarget.x * xDir.x + toTarget.y * xDir.y + toTarget.z * xDir.z;
    const vCenter = toTarget.x * yDir.x + toTarget.y * yDir.y + toTarget.z * yDir.z;
    const distFromOrigin = Math.hypot(uCenter, vCenter);
    const span = Math.max(halfSpan, distFromOrigin + halfSpan);

    if (typeof oc.BRepBuilderAPI_MakeFace_16 === 'function') {
      const planeCenter: Vector3D = {
        x: origin.x + xDir.x * uCenter + yDir.x * vCenter,
        y: origin.y + xDir.y * uCenter + yDir.y * vCenter,
        z: origin.z + xDir.z * uCenter + yDir.z * vCenter,
      };
      const corners: [number, number, number][] = [
        [
          planeCenter.x - xDir.x * span - yDir.x * span,
          planeCenter.y - xDir.y * span - yDir.y * span,
          planeCenter.z - xDir.z * span - yDir.z * span,
        ],
        [
          planeCenter.x + xDir.x * span - yDir.x * span,
          planeCenter.y + xDir.y * span - yDir.y * span,
          planeCenter.z + xDir.z * span - yDir.z * span,
        ],
        [
          planeCenter.x + xDir.x * span + yDir.x * span,
          planeCenter.y + xDir.y * span + yDir.y * span,
          planeCenter.z + xDir.z * span + yDir.z * span,
        ],
        [
          planeCenter.x - xDir.x * span + yDir.x * span,
          planeCenter.y - xDir.y * span + yDir.y * span,
          planeCenter.z - xDir.z * span + yDir.z * span,
        ],
      ];
      const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      for (let i = 0; i < 4; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % 4];
        const p1 = scope.track(new oc.gp_Pnt_3(a[0], a[1], a[2]));
        const p2 = scope.track(new oc.gp_Pnt_3(b[0], b[1], b[2]));
        const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
        mkWire.Add_1(scope.track(mkEdge.Edge()));
      }
      const mkFace = scope.track(
        new oc.BRepBuilderAPI_MakeFace_16(pln, scope.track(mkWire.Wire()), true)
      );
      if (mkFace.IsDone()) {
        const outFace = scope.track(mkFace.Face());
        if (!outFace.IsNull()) return outFace;
      }
    }

    if (typeof oc.BRepBuilderAPI_MakeFace_9 === 'function') {
      const mkFace = scope.track(
        new oc.BRepBuilderAPI_MakeFace_9(pln, -span, span, -span, span)
      );
      if (mkFace.IsDone()) {
        const outFace = scope.track(mkFace.Face());
        if (!outFace.IsNull()) return outFace;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function tryAutoExtendSingleFaceTool(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  targetBox: Box3D | null,
  targetCenter: Vector3D,
  diag: number,
  scope: OCCTScope
): TopoDS_Shape {
  const faces = collectFaces(oc, shape, scope);
  if (faces.length !== 1) {
    return shape;
  }
  const toolBox = computeBoxForShapes(oc, [shape], scope);
  if (doesBoxEnvelopeTarget(toolBox, targetBox, 2.0)) {
    return shape;
  }

  const face = faces[0];
  if (isPlanarFace(oc, face, scope)) {
    const enlarged = makeEnlargedPlanarFace(oc, face, targetCenter, Math.max(50, diag * 2.5), scope);
    if (enlarged) {
      return enlarged;
    }
  }

  if (typeof oc.TopoDS_Face === 'function' && oc.BRepLib?.ExtendFace) {
    const extDist = Math.max(5.0, diag * 0.5);
    try {
      const outFace = scope.track(new oc.TopoDS_Face());
      oc.BRepLib.ExtendFace(face, extDist, true, true, true, true, outFace);
      if (outFace && !outFace.IsNull()) {
        return outFace;
      }
    } catch {
      // 某些解析曲面無法使用 ExtendFace 時維持原曲面
    }
  }

  return shape;
}

export function packShapesIntoCompound(
  oc: OpenCascadeInstance,
  shapes: TopoDS_Shape[],
  scope: OCCTScope
): TopoDS_Shape {
  ensureCompoundConstructors(oc);
  const builder = scope.track(createBRepBuilder(oc));
  const comp = scope.track(createTopoDSCompound(oc));
  builder.MakeCompound(comp);
  for (const s of shapes) {
    if (s && !s.IsNull()) {
      builder.Add(comp, s);
    }
  }
  return comp;
}

export function buildDatumPlaneBlade(
  oc: OpenCascadeInstance,
  plane: SketchPlaneDefinition,
  targetCenter: Vector3D,
  diag: number,
  scope: OCCTScope
): TopoDS_Shape {
  const normal = normalizeVec3(plane.normal, { x: 0, y: 0, z: 1 });
  const xDir = normalizeVec3(plane.xDir, chooseOrthonormalAxes(normal).xDir);
  const yDir = normalizeVec3(plane.yDir, chooseOrthonormalAxes(normal).yDir);

  const originPnt = scope.track(
    new oc.gp_Pnt_3(plane.origin.x, plane.origin.y, plane.origin.z)
  );
  const normalDir = scope.track(new oc.gp_Dir_4(normal.x, normal.y, normal.z));
  const pln = scope.track(new oc.gp_Pln_3(originPnt, normalDir));

  const toTarget = {
    x: targetCenter.x - plane.origin.x,
    y: targetCenter.y - plane.origin.y,
    z: targetCenter.z - plane.origin.z,
  };
  const uCenter = toTarget.x * xDir.x + toTarget.y * xDir.y + toTarget.z * xDir.z;
  const vCenter = toTarget.x * yDir.x + toTarget.y * yDir.y + toTarget.z * yDir.z;
  const bladeCenter: Vector3D = {
    x: plane.origin.x + xDir.x * uCenter + yDir.x * vCenter,
    y: plane.origin.y + xDir.y * uCenter + yDir.y * vCenter,
    z: plane.origin.z + xDir.z * uCenter + yDir.z * vCenter,
  };

  const halfSpan = Math.max(50, diag * 2.5);
  const corners: [number, number, number][] = [
    [
      bladeCenter.x - xDir.x * halfSpan - yDir.x * halfSpan,
      bladeCenter.y - xDir.y * halfSpan - yDir.y * halfSpan,
      bladeCenter.z - xDir.z * halfSpan - yDir.z * halfSpan,
    ],
    [
      bladeCenter.x + xDir.x * halfSpan - yDir.x * halfSpan,
      bladeCenter.y + xDir.y * halfSpan - yDir.y * halfSpan,
      bladeCenter.z + xDir.z * halfSpan - yDir.z * halfSpan,
    ],
    [
      bladeCenter.x + xDir.x * halfSpan + yDir.x * halfSpan,
      bladeCenter.y + xDir.y * halfSpan + yDir.y * halfSpan,
      bladeCenter.z + xDir.z * halfSpan + yDir.z * halfSpan,
    ],
    [
      bladeCenter.x - xDir.x * halfSpan + yDir.x * halfSpan,
      bladeCenter.y - xDir.y * halfSpan + yDir.y * halfSpan,
      bladeCenter.z - xDir.z * halfSpan + yDir.z * halfSpan,
    ],
  ];

  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const p1 = scope.track(new oc.gp_Pnt_3(a[0], a[1], a[2]));
    const p2 = scope.track(new oc.gp_Pnt_3(b[0], b[1], b[2]));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    mkWire.Add_1(scope.track(mkEdge.Edge()));
  }
  const wire = scope.track(mkWire.Wire());

  if (typeof oc.BRepBuilderAPI_MakeFace_16 === 'function') {
    const mkFace16 = scope.track(new oc.BRepBuilderAPI_MakeFace_16(pln, wire, true));
    if (mkFace16.IsDone()) {
      const face = scope.track(mkFace16.Face());
      if (face && !face.IsNull()) {
        return face;
      }
    }
  }

  const mkFace15 = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
  if (!mkFace15.IsDone()) {
    throw new Error('建立基準面切割刀片失敗 (BRepBuilderAPI_MakeFace)');
  }
  return scope.track(mkFace15.Face());
}

export function extrudeWireToThinSheet(
  oc: OpenCascadeInstance,
  wire: TopoDS_Shape,
  plane: SketchPlaneDefinition,
  targetCenter: Vector3D,
  diag: number,
  scope: OCCTScope
): TopoDS_Shape {
  const normal = normalizeVec3(plane.normal, { x: 0, y: 0, z: 1 });
  const toTarget = {
    x: targetCenter.x - plane.origin.x,
    y: targetCenter.y - plane.origin.y,
    z: targetCenter.z - plane.origin.z,
  };
  const projNormal = toTarget.x * normal.x + toTarget.y * normal.y + toTarget.z * normal.z;
  const halfExt = Math.max(50, diag * 1.5);
  const startOffset = projNormal - halfExt;
  const totalSpan = halfExt * 2;

  const trsf = scope.track(new oc.gp_Trsf_1());
  const shiftVec = scope.track(
    new oc.gp_Vec_4(
      normal.x * startOffset,
      normal.y * startOffset,
      normal.z * startOffset
    )
  );
  trsf.SetTranslation_1(shiftVec);
  const mover = scope.track(new oc.BRepBuilderAPI_Transform_2(wire, trsf, false));
  const shiftedWire = scope.track(mover.Shape());

  const extVec = scope.track(
    new oc.gp_Vec_4(normal.x * totalSpan, normal.y * totalSpan, normal.z * totalSpan)
  );
  const prism = scope.track(new oc.BRepPrimAPI_MakePrism_1(shiftedWire, extVec, false, true));
  prism.Build();
  if (!prism.IsDone()) {
    throw new Error('草圖切割薄膜曲面拉伸失敗 (BRepPrimAPI_MakePrism_1)');
  }
  const sheet = scope.track(prism.Shape());
  if (!sheet || sheet.IsNull()) {
    throw new Error('草圖切割薄膜曲面結果為空');
  }
  return sheet;
}

/**
 * 建構分割工具幾何形體 (基準面刀片 / 草圖拉伸薄片 / 自由曲面或實體面自動延伸)
 * 回傳之 TopoDS_Shape 由呼叫端傳入的 scope 管理釋放
 */
export function buildSplitToolShape(
  oc: OpenCascadeInstance,
  tool: SplitToolInput,
  targetSolids: TopoDS_Shape[],
  autoExtendTools: boolean,
  scope: OCCTScope
): TopoDS_Shape {
  const internalScope = new OCCTScope();
  try {
    const targetBox = computeBoxForShapes(oc, targetSolids, internalScope);
    const { center: targetCenter, diag } = getBoxMetrics(targetBox);

    let resultShape: TopoDS_Shape;

    if (tool.kind === 'DATUM_PLANE') {
      resultShape = buildDatumPlaneBlade(oc, tool.plane, targetCenter, diag, internalScope);
    } else if (tool.kind === 'SKETCH') {
      let singleWireRes: { wire: TopoDS_Shape; isClosed: boolean } | null = null;
      try {
        singleWireRes = buildSketchPathWire(oc, tool.entities, tool.plane, internalScope);
      } catch {
        singleWireRes = null;
      }

      if (singleWireRes) {
        let sheet = extrudeWireToThinSheet(
          oc,
          singleWireRes.wire,
          tool.plane,
          targetCenter,
          diag,
          internalScope
        );
        if (autoExtendTools && !singleWireRes.isClosed) {
          sheet = tryAutoExtendSingleFaceTool(
            oc,
            sheet,
            targetBox,
            targetCenter,
            diag,
            internalScope
          );
        }
        resultShape = sheet;
      } else {
        // 處理同一草圖內含多條獨立互不相交曲線的切分情況
        const normalized = normalizeSketchEntities(tool.entities);
        const { closedLoops, segments } = buildEdgeSegmentsAndLoops(
          oc,
          normalized,
          tool.plane,
          internalScope
        );
        const sheets: TopoDS_Shape[] = [];
        for (const loop of closedLoops) {
          sheets.push(
            extrudeWireToThinSheet(oc, loop.wire, tool.plane, targetCenter, diag, internalScope)
          );
        }
        for (const seg of segments) {
          const mkWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());
          mkWire.Add_1(seg.edge);
          if (mkWire.IsDone()) {
            const w = internalScope.track(mkWire.Wire());
            let sheet = extrudeWireToThinSheet(
              oc,
              w,
              tool.plane,
              targetCenter,
              diag,
              internalScope
            );
            if (autoExtendTools) {
              sheet = tryAutoExtendSingleFaceTool(
                oc,
                sheet,
                targetBox,
                targetCenter,
                diag,
                internalScope
              );
            }
            sheets.push(sheet);
          }
        }
        if (sheets.length === 0) {
          throw new Error('草圖切割工具不包含可用的幾何輪廓或線條');
        }
        resultShape =
          sheets.length === 1
            ? sheets[0]
            : packShapesIntoCompound(oc, sheets, internalScope);
      }
    } else if (tool.kind === 'SURFACE' || tool.kind === 'FACE') {
      if (!tool.shape || tool.shape.IsNull()) {
        throw new Error('切割曲面或實體面形體為空');
      }
      resultShape = autoExtendTools
        ? tryAutoExtendSingleFaceTool(
            oc,
            tool.shape,
            targetBox,
            targetCenter,
            diag,
            internalScope
          )
        : tool.shape;
    } else {
      if (!tool.shape || tool.shape.IsNull()) {
        throw new Error('切割工具實體形體為空');
      }
      resultShape = tool.shape;
    }

    // 若 resultShape 與傳入 tool.shape 為同一 JS 物件，建立複製句柄以免 caller 雙重追蹤釋放
    if ('shape' in tool && resultShape === tool.shape) {
      if (typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
        const copier = internalScope.track(new oc.BRepBuilderAPI_Copy_2(resultShape, true, false));
        const copied = copier.Shape();
        if (copied && !copied.IsNull()) {
          return scope.track(copied);
        }
      }
      return resultShape;
    }

    internalScope.untrack(resultShape);
    return scope.track(resultShape);
  } finally {
    internalScope.dispose();
  }
}
