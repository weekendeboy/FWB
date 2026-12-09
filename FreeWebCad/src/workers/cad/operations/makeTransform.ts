/**
 * OpenCASCADE 3D 線性陣列 (Linear Pattern)、環狀陣列 (Circular Pattern) 與鏡射 (Mirrored) 幾何特徵運算
 * File: FreeWebCad/src/workers/cad/operations/makeTransform.ts
 *
 * 嚴格遵循 GEMINI.md 鐵律二、三與 Task 3.5 / Task 3.31 規格：
 * 1. 線性陣列 (LINEAR_PATTERN)：
 *    - 支援方向 1 與方向 2 (2D 矩陣陣列)、雙向反轉與跳過實例 (`skippedInstances`)
 *    - 支援特徵工具體分離 (`toolBodies` 含 FUSE / CUT) 與獨立多本體 (`mergeSolids === false` -> `TopoDS_Compound`)
 * 2. 環狀陣列 (CIRCULAR_PATTERN)：
 *    - gp_Ax1_2 + SetRotation_1(ax1, angleRad) + BRepBuilderAPI_Transform_2
 *    - 支援 isEqualSpacing、方向反轉、跳過實例、工具體 FUSE/CUT 與獨立多本體
 * 3. 鏡射 (MIRRORED)：
 *    - gp_Ax2_3(originPnt, normalDir) + SetMirror_3(mirrorAx2) + BRepBuilderAPI_Transform_2
 *    - 支援工具體 FUSE/CUT 與獨立多本體
 * 4. 嚴格使用 OCCTScope 管理所有暫存物件，確保 WASM 記憶體零洩漏。
 */

import { OpenCascadeInstance, TopoDS_Shape, gp_Trsf } from '../../../types/occ';
import { Vector3D } from '../../../types/math';
import { OCCTScope } from '../OCCTScope';
import { createBRepBuilder, createTopoDSCompound } from '../occtCompat';
import { fuseShapes, cutShapes, unifySameDomain } from './booleanOps';

export interface FeatureToolItem {
  op: 'FUSE' | 'CUT';
  shape: TopoDS_Shape;
}

export interface MakeLinearPatternParams {
  type: 'LINEAR_PATTERN';
  baseShape: TopoDS_Shape;
  toolBodies?: FeatureToolItem[];
  direction: Vector3D;
  isReversed?: boolean;
  count: number;
  spacing: number;
  direction2?: Vector3D;
  count2?: number;
  spacing2?: number;
  isReversed2?: boolean;
  skippedInstances?: string[];
  mergeSolids?: boolean;
}

export interface MakeCircularPatternParams {
  type: 'CIRCULAR_PATTERN';
  baseShape: TopoDS_Shape;
  toolBodies?: FeatureToolItem[];
  axisOrigin?: Vector3D;
  axisDirection: Vector3D;
  isReversed?: boolean;
  count: number;
  totalAngle: number; // 角度制 (deg)
  isEqualSpacing?: boolean;
  skippedInstances?: string[];
  mergeSolids?: boolean;
}

export interface MakeMirroredParams {
  type: 'MIRRORED';
  baseShape: TopoDS_Shape;
  toolBodies?: FeatureToolItem[];
  mirrorPlaneOrigin: Vector3D;
  mirrorPlaneNormal: Vector3D;
  mergeSolids?: boolean;
}

export interface MakeMoveCopyBodyParams {
  type: 'MOVE_BODY';
  baseShape: TopoDS_Shape;
  /** 若僅針對特定獨立本體變換，傳入該子形體；未傳入時直接變換 baseShape */
  targetShape?: TopoDS_Shape;
  /** 未參與變換之獨立實體，於 MOVE_BODY 完成後併入結果 Compound */
  uninvolvedShapes?: TopoDS_Shape[];
  translation: Vector3D;
  rotationEulerDeg?: Vector3D;
  pivot?: Vector3D;
  copyBody?: boolean;
}

export type MakeTransformParams =
  | MakeLinearPatternParams
  | MakeCircularPatternParams
  | MakeMirroredParams
  | MakeMoveCopyBodyParams;

/**
 * 確保 Emscripten OpenCASCADE WASM 之單一建構子命名相容 (`BRep_Builder` -> `BRep_Builder_1`, `TopoDS_Compound` -> `TopoDS_Compound_1`)
 */
export function ensureCompoundConstructors(oc: OpenCascadeInstance): void {
  const rec = oc as unknown as Record<string, unknown>;
  if (!rec.BRep_Builder_1 && typeof rec.BRep_Builder === 'function') {
    rec.BRep_Builder_1 = rec.BRep_Builder;
  }
  if (!rec.TopoDS_Compound_1 && typeof rec.TopoDS_Compound === 'function') {
    rec.TopoDS_Compound_1 = rec.TopoDS_Compound;
  }
}

function getShapeTypeNumeric(shape: TopoDS_Shape): number | undefined {
  if (!shape || typeof shape.ShapeType !== 'function') return undefined;
  const raw = shape.ShapeType() as unknown;
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

function getCompoundEnumNumeric(oc: OpenCascadeInstance): number | undefined {
  const raw = oc.TopAbs_ShapeEnum?.TopAbs_COMPOUND as unknown;
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

/**
 * 深層複製單一 TopoDS_Shape，回傳獨立擁有 C++ handle 之新實例（不納入 scope，由呼叫者或 Registry 負責釋放）
 */
export function cloneShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  if (!shape || shape.IsNull()) {
    throw new Error('cloneShape: shape is null or undefined.');
  }
  const trsf = scope.track(new oc.gp_Trsf_1());
  const xform = scope.track(new oc.BRepBuilderAPI_Transform_2(shape, trsf, true));
  const cloned = xform.Shape();
  if (!cloned || cloned.IsNull()) {
    throw new Error('cloneShape: BRepBuilderAPI_Transform_2 produced a null shape.');
  }
  return cloned;
}

/**
 * 將多個 TopoDS_Shape 組裝為獨立多實體複合體 (TopoDS_Compound)，展平巢狀 Compound 內的 TopoDS_Solid
 * 回傳之 Compound 不納入 scope，由呼叫者或 Registry 負責釋放
 */
export function combineShapesIntoCompound(
  oc: OpenCascadeInstance,
  shapes: TopoDS_Shape[],
  scope: OCCTScope
): TopoDS_Shape {
  ensureCompoundConstructors(oc);
  const builder = scope.track(createBRepBuilder(oc));
  const comp = scope.track(createTopoDSCompound(oc));
  builder.MakeCompound(comp);

  const compoundEnumVal = getCompoundEnumNumeric(oc);

  for (const s of shapes) {
    if (!s || s.IsNull()) continue;
    const sTypeVal = getShapeTypeNumeric(s);
    const isCompound = compoundEnumVal !== undefined && sTypeVal === compoundEnumVal;

    if (isCompound && oc.TopExp_Explorer_2) {
      const solidExp = scope.track(
        new oc.TopExp_Explorer_2(
          s,
          oc.TopAbs_ShapeEnum.TopAbs_SOLID,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      let solidCount = 0;
      while (solidExp.More()) {
        const curSolid = scope.track(solidExp.Current());
        if (curSolid && !curSolid.IsNull()) {
          builder.Add(comp, curSolid);
          solidCount++;
        }
        solidExp.Next();
      }
      if (solidCount === 0) {
        builder.Add(comp, s);
      }
    } else {
      builder.Add(comp, s);
    }
  }

  scope.untrack(comp);
  return comp;
}

function normalizeVector(v: Vector3D): Vector3D {
  const len = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
  if (len < 1e-9) {
    throw new Error('makeTransform: Vector magnitude is near zero, cannot normalize.');
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function extractSolidsFromShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape[] {
  const solids: TopoDS_Shape[] = [];
  if (!shape || shape.IsNull() || !oc.TopExp_Explorer_2) {
    return solids;
  }
  const solidExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (solidExp.More()) {
    const cur = scope.track(solidExp.Current());
    if (cur && !cur.IsNull()) {
      solids.push(cur);
    }
    solidExp.Next();
  }
  return solids;
}

function fuseWithCompoundFallback(
  oc: OpenCascadeInstance,
  base: TopoDS_Shape,
  tool: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  try {
    return fuseShapes(oc, base, tool, scope);
  } catch (err) {
    const baseType = getShapeTypeNumeric(base);
    const compType = getCompoundEnumNumeric(oc);
    if (compType !== undefined && baseType === compType) {
      const subSolids = extractSolidsFromShape(oc, base, scope);
      if (subSolids.length > 0) {
        let acc = tool;
        const leftover: TopoDS_Shape[] = [];
        for (const sub of subSolids) {
          try {
            acc = scope.track(fuseShapes(oc, acc, sub, scope));
          } catch {
            leftover.push(sub);
          }
        }
        if (leftover.length > 0) {
          return combineShapesIntoCompound(oc, [acc, ...leftover], scope);
        }
        if (acc !== tool) {
          scope.untrack(acc);
        }
        return acc;
      }
    }
    throw err;
  }
}

/**
 * 共用變換與工具體布林/複合體組裝執行器
 */
function applyPatternTransforms(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolBodies: FeatureToolItem[] | undefined,
  transforms: gp_Trsf[],
  mergeSolids: boolean,
  scope: OCCTScope
): TopoDS_Shape {
  if (transforms.length === 0) {
    return baseShape;
  }

  const validTools = (toolBodies ?? []).filter((t) => t.shape && !t.shape.IsNull());
  const effectiveTools: FeatureToolItem[] =
    validTools.length > 0 ? validTools : [{ op: 'FUSE', shape: baseShape }];

  let accShape: TopoDS_Shape = baseShape;

  for (const tool of effectiveTools) {
    const instShapes: TopoDS_Shape[] = [];
    for (const trsf of transforms) {
      const xform = scope.track(new oc.BRepBuilderAPI_Transform_2(tool.shape, trsf, true));
      const instShape = scope.track(xform.Shape());
      if (instShape && !instShape.IsNull()) {
        instShapes.push(instShape);
      }
    }

    if (instShapes.length === 0) continue;

    if (tool.op === 'CUT') {
      let cutDone = false;
      if (instShapes.length > 1) {
        try {
          const batchComp = scope.track(combineShapesIntoCompound(oc, instShapes, scope));
          const batchCut = scope.track(cutShapes(oc, accShape, batchComp, scope));
          if (batchCut && !batchCut.IsNull()) {
            accShape = batchCut;
            cutDone = true;
          }
        } catch {
          // 複合工具布林失敗時自動退避為逐實例相減
        }
      }
      if (!cutDone) {
        for (let idx = 0; idx < instShapes.length; idx++) {
          const nextShape = scope.track(cutShapes(oc, accShape, instShapes[idx], scope));
          if (!nextShape || nextShape.IsNull()) {
            throw new Error(`makeTransform: Boolean cut produced a null shape at instance ${idx}.`);
          }
          accShape = nextShape;
        }
        const unifiedCut = unifySameDomain(oc, accShape, scope, true, true, false);
        if (unifiedCut !== accShape && unifiedCut && !unifiedCut.IsNull()) {
          accShape = scope.track(unifiedCut);
        }
      }
    } else if (!mergeSolids) {
      const nextComp = scope.track(
        combineShapesIntoCompound(oc, [accShape, ...instShapes], scope)
      );
      if (!nextComp || nextComp.IsNull()) {
        throw new Error('makeTransform: Compound assembly produced a null shape.');
      }
      accShape = nextComp;
    } else {
      let fuseDone = false;
      // 當實體數量 > 6 時先嘗試一次化合物批次聯集；中小型陣列 (<= 6) 直接依序聯集，
      // 避免相鄰實例在 batchComp 內彼此共面接觸違反 BRepAlgoAPI 引數不相交前提而遺留重複接縫面。
      if (instShapes.length > 6) {
        try {
          const baseSolidCount = Math.max(1, extractSolidsFromShape(oc, accShape, scope).length);
          const batchComp = scope.track(combineShapesIntoCompound(oc, instShapes, scope));
          const batchFuse = scope.track(fuseWithCompoundFallback(oc, accShape, batchComp, scope));
          if (
            batchFuse &&
            !batchFuse.IsNull() &&
            extractSolidsFromShape(oc, batchFuse, scope).length <= baseSolidCount
          ) {
            accShape = batchFuse;
            fuseDone = true;
          }
        } catch {
          // 複合工具聯集失敗時自動退避為逐實例聯集
        }
      }
      if (!fuseDone) {
        for (let idx = 0; idx < instShapes.length; idx++) {
          const nextShape = scope.track(
            fuseWithCompoundFallback(oc, accShape, instShapes[idx], scope)
          );
          if (!nextShape || nextShape.IsNull()) {
            throw new Error(`makeTransform: Boolean fuse produced a null shape at instance ${idx}.`);
          }
          accShape = nextShape;
        }
        const unifiedFuse = unifySameDomain(oc, accShape, scope, true, true, false);
        if (unifiedFuse !== accShape && unifiedFuse && !unifiedFuse.IsNull()) {
          accShape = scope.track(unifiedFuse);
        }
      }
    }
  }

  // 僅將最終結果形體從臨時 scope 解除追蹤，所有中間過程形體皆由 scope.dispose() 釋放
  if (accShape !== baseShape) {
    scope.untrack(accShape);
  }

  return accShape;
}

/**
 * 執行 3D 線性陣列運算 (支援方向 1 & 2 矩陣、跳過實例、工具體 FUSE/CUT 與獨立實體)
 */
export function makeLinearPattern(
  oc: OpenCascadeInstance,
  params: MakeLinearPatternParams,
  scope: OCCTScope
): TopoDS_Shape {
  const {
    baseShape,
    toolBodies,
    direction,
    isReversed = false,
    count,
    spacing,
    direction2,
    count2 = 1,
    spacing2 = 0,
    isReversed2 = false,
    skippedInstances,
    mergeSolids = true,
  } = params;

  if (!baseShape || baseShape.IsNull()) {
    throw new Error('makeLinearPattern: baseShape is null or undefined.');
  }

  if (count < 1) {
    throw new Error(`makeLinearPattern: count must be at least 1 (got ${count}).`);
  }

  const c1 = Math.max(1, Math.floor(count));
  const c2 = Math.max(1, Math.floor(count2));
  const hasDir1 = c1 > 1 && Math.abs(spacing) >= 1e-9;
  const hasDir2 = c2 > 1 && Math.abs(spacing2) >= 1e-9 && Boolean(direction2);

  if (!hasDir1 && !hasDir2) {
    return baseShape;
  }

  const u1 = normalizeVector(direction);
  const sign1 = isReversed ? -1 : 1;

  const u2 = hasDir2 && direction2 ? normalizeVector(direction2) : { x: 0, y: 0, z: 0 };
  const sign2 = isReversed2 ? -1 : 1;

  const skippedSet = new Set((skippedInstances ?? []).map((s) => s.trim()).filter(Boolean));
  const transforms: gp_Trsf[] = [];

  for (let i = 0; i < c1; i++) {
    for (let j = 0; j < c2; j++) {
      // 跳過原始種子位置 (0, 0)
      if (i === 0 && j === 0) continue;

      // 跳過使用者指定排除之實例索引
      if (skippedSet.has(`${i},${j}`) || (j === 0 && skippedSet.has(`${i}`))) {
        continue;
      }

      const d1 = i * spacing * sign1;
      const d2 = j * spacing2 * sign2;
      const vx = d1 * u1.x + d2 * u2.x;
      const vy = d1 * u1.y + d2 * u2.y;
      const vz = d1 * u1.z + d2 * u2.z;

      if (Math.hypot(vx, vy, vz) < 1e-9) continue;

      const trsf = scope.track(new oc.gp_Trsf_1());
      const vec = scope.track(new oc.gp_Vec_4(vx, vy, vz));
      trsf.SetTranslation_1(vec);
      transforms.push(trsf);
    }
  }

  return applyPatternTransforms(oc, baseShape, toolBodies, transforms, mergeSolids, scope);
}

/**
 * 執行 3D 環狀陣列運算 (支援工具體 FUSE/CUT、反向、跳過實例與獨立實體)
 */
export function makeCircularPattern(
  oc: OpenCascadeInstance,
  params: MakeCircularPatternParams,
  scope: OCCTScope
): TopoDS_Shape {
  const {
    baseShape,
    toolBodies,
    axisOrigin = { x: 0, y: 0, z: 0 },
    axisDirection,
    isReversed = false,
    count,
    totalAngle,
    isEqualSpacing = true,
    skippedInstances,
    mergeSolids = true,
  } = params;

  if (!baseShape || baseShape.IsNull()) {
    throw new Error('makeCircularPattern: baseShape is null or undefined.');
  }

  if (count < 1) {
    throw new Error(`makeCircularPattern: count must be at least 1 (got ${count}).`);
  }

  if (count === 1) {
    return baseShape;
  }

  const u = normalizeVector(axisDirection);
  let deltaRad: number;

  if (isEqualSpacing) {
    if (Math.abs(totalAngle - 360) < 1e-4) {
      deltaRad = (2 * Math.PI) / count;
    } else {
      deltaRad = (totalAngle * (Math.PI / 180)) / count;
    }
  } else {
    deltaRad = totalAngle * (Math.PI / 180);
  }

  if (isReversed) {
    deltaRad = -deltaRad;
  }

  const originPnt = scope.track(new oc.gp_Pnt_3(axisOrigin.x, axisOrigin.y, axisOrigin.z));
  const dir = scope.track(new oc.gp_Dir_4(u.x, u.y, u.z));
  const ax1 = scope.track(new oc.gp_Ax1_2(originPnt, dir));

  const skippedSet = new Set((skippedInstances ?? []).map((s) => s.trim()).filter(Boolean));
  const transforms: gp_Trsf[] = [];

  for (let k = 1; k < count; k++) {
    if (skippedSet.has(`${k}`) || skippedSet.has(`${k},0`)) {
      continue;
    }
    const angleRad = k * deltaRad;
    const trsf = scope.track(new oc.gp_Trsf_1());
    trsf.SetRotation_1(ax1, angleRad);
    transforms.push(trsf);
  }

  return applyPatternTransforms(oc, baseShape, toolBodies, transforms, mergeSolids, scope);
}

/**
 * 執行 3D 鏡射運算 (支援工具體 FUSE/CUT 與獨立實體)
 */
export function makeMirrored(
  oc: OpenCascadeInstance,
  params: MakeMirroredParams,
  scope: OCCTScope
): TopoDS_Shape {
  const {
    baseShape,
    toolBodies,
    mirrorPlaneOrigin,
    mirrorPlaneNormal,
    mergeSolids = true,
  } = params;

  if (!baseShape || baseShape.IsNull()) {
    throw new Error('makeMirrored: baseShape is null or undefined.');
  }

  const n = normalizeVector(mirrorPlaneNormal);

  const originPnt = scope.track(
    new oc.gp_Pnt_3(mirrorPlaneOrigin.x, mirrorPlaneOrigin.y, mirrorPlaneOrigin.z)
  );
  const normalDir = scope.track(new oc.gp_Dir_4(n.x, n.y, n.z));
  const mirrorAx2 = scope.track(new oc.gp_Ax2_3(originPnt, normalDir));

  const trsf = scope.track(new oc.gp_Trsf_1());
  trsf.SetMirror_3(mirrorAx2);

  return applyPatternTransforms(oc, baseShape, toolBodies, [trsf], mergeSolids, scope);
}

/**
 * 計算 TopoDS_Shape 之包圍盒中心點（供 MOVE_BODY 預設旋轉支點使用）
 */
export function computeShapeBoundingBoxCenter(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): Vector3D {
  if (
    !shape ||
    shape.IsNull() ||
    typeof oc.Bnd_Box_1 !== 'function' ||
    !oc.BRepBndLib ||
    typeof oc.BRepBndLib.Add !== 'function'
  ) {
    return { x: 0, y: 0, z: 0 };
  }
  const bndBox = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, bndBox, false);
  if (bndBox.IsVoid()) {
    return { x: 0, y: 0, z: 0 };
  }
  const cMin = scope.track(bndBox.CornerMin());
  const cMax = scope.track(bndBox.CornerMax());
  return {
    x: (cMin.X() + cMax.X()) / 2,
    y: (cMin.Y() + cMax.Y()) / 2,
    z: (cMin.Z() + cMax.Z()) / 2,
  };
}

/**
 * 執行 3D 剛體移動 / 旋轉 / 複製實體運算 (MOVE_BODY)
 * 依序套用繞支點 pivot 之 XYZ 歐拉旋轉 (Rx * Ry * Rz) 與空間平移 translation。
 * 當 copyBody === true 時保留原實體並以 TopoDS_Compound 回傳原實體 + 變換後複製實體。
 */
export function makeMoveCopyBody(
  oc: OpenCascadeInstance,
  params: MakeMoveCopyBodyParams,
  scope: OCCTScope
): { resultShape: TopoDS_Shape; transformedTarget: TopoDS_Shape } {
  const {
    baseShape,
    targetShape,
    uninvolvedShapes = [],
    translation,
    rotationEulerDeg,
    pivot,
    copyBody = false,
  } = params;

  const subject = targetShape && !targetShape.IsNull() ? targetShape : baseShape;
  if (!subject || subject.IsNull()) {
    throw new Error('makeMoveCopyBody: target shape is null or undefined.');
  }

  const effectivePivot = pivot ?? computeShapeBoundingBoxCenter(oc, subject, scope);
  const rxRad = ((rotationEulerDeg?.x ?? 0) * Math.PI) / 180;
  const ryRad = ((rotationEulerDeg?.y ?? 0) * Math.PI) / 180;
  const rzRad = ((rotationEulerDeg?.z ?? 0) * Math.PI) / 180;

  const trsf = scope.track(new oc.gp_Trsf_1());

  // 1. 先串接平移矩陣 T，再右乘旋轉矩陣 R (T * Rx * Ry * Rz)，使變換順序為：先繞支點旋轉，再平移
  const tx = Number.isFinite(translation.x) ? translation.x : 0;
  const ty = Number.isFinite(translation.y) ? translation.y : 0;
  const tz = Number.isFinite(translation.z) ? translation.z : 0;

  if (Math.hypot(tx, ty, tz) > 1e-12 && typeof trsf.Multiply === 'function') {
    const trsfTrans = scope.track(new oc.gp_Trsf_1());
    const vec = scope.track(new oc.gp_Vec_4(tx, ty, tz));
    trsfTrans.SetTranslation_1(vec);
    trsf.Multiply(trsfTrans);
  } else if (Math.hypot(tx, ty, tz) > 1e-12) {
    const vec = scope.track(new oc.gp_Vec_4(tx, ty, tz));
    trsf.SetTranslation_1(vec);
  }

  const applyAxisRotation = (dx: number, dy: number, dz: number, angleRad: number) => {
    if (Math.abs(angleRad) <= 1e-12) return;
    const pnt = scope.track(new oc.gp_Pnt_3(effectivePivot.x, effectivePivot.y, effectivePivot.z));
    const dir = scope.track(new oc.gp_Dir_4(dx, dy, dz));
    const ax1 = scope.track(new oc.gp_Ax1_2(pnt, dir));
    const trsfRot = scope.track(new oc.gp_Trsf_1());
    trsfRot.SetRotation_1(ax1, angleRad);
    if (typeof trsf.Multiply === 'function') {
      trsf.Multiply(trsfRot);
    } else {
      trsf.SetRotation_1(ax1, angleRad);
    }
  };

  applyAxisRotation(1, 0, 0, rxRad);
  applyAxisRotation(0, 1, 0, ryRad);
  applyAxisRotation(0, 0, 1, rzRad);

  const xform = scope.track(new oc.BRepBuilderAPI_Transform_2(subject, trsf, true));
  const movedRaw = xform.Shape();
  if (!movedRaw || movedRaw.IsNull()) {
    throw new Error('makeMoveCopyBody: BRepBuilderAPI_Transform_2 produced a null shape.');
  }

  if (copyBody) {
    scope.track(movedRaw);
    const comp = combineShapesIntoCompound(oc, [baseShape, movedRaw], scope);
    if (!comp || comp.IsNull()) {
      throw new Error('makeMoveCopyBody: Compound assembly for copyBody produced a null shape.');
    }
    const transformedClone = cloneShape(oc, movedRaw, scope);
    return { resultShape: comp, transformedTarget: transformedClone };
  }

  if (uninvolvedShapes.length > 0) {
    scope.track(movedRaw);
    const comp = combineShapesIntoCompound(oc, [movedRaw, ...uninvolvedShapes], scope);
    if (!comp || comp.IsNull()) {
      throw new Error('makeMoveCopyBody: Compound assembly for multi-body move produced a null shape.');
    }
    const transformedClone = cloneShape(oc, movedRaw, scope);
    return { resultShape: comp, transformedTarget: transformedClone };
  }

  // movedRaw 尚未被追蹤，直接交由外部呼叫者管理生命週期
  const transformedClone = cloneShape(oc, movedRaw, scope);
  return { resultShape: movedRaw, transformedTarget: transformedClone };
}

/**
 * 3D 空間變換主路由器
 */
export function makeTransform(
  oc: OpenCascadeInstance,
  params: MakeTransformParams,
  scope: OCCTScope
): TopoDS_Shape {
  switch (params.type) {
    case 'LINEAR_PATTERN':
      return makeLinearPattern(oc, params, scope);
    case 'CIRCULAR_PATTERN':
      return makeCircularPattern(oc, params, scope);
    case 'MIRRORED':
      return makeMirrored(oc, params, scope);
    case 'MOVE_BODY':
      return makeMoveCopyBody(oc, params, scope).resultShape;
    default:
      throw new Error(`makeTransform: Unsupported transform type "${(params as { type: string }).type}".`);
  }
}
