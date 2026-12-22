/**
 * 布林運算設定型別、歷史選項、Glue 預檢與通用列舉輔助
 * File: FreeWebCad/src/workers/cad/operations/booleanOps/booleanTypesAndConfig.ts
 */

import {
  BRepAlgoAPI_BooleanOperation,
  OpenCascadeInstance,
  TopoDS_Shape,
} from '../../../../types/occ';
import { BooleanOperationType } from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import { createBRepBuilder, createTopoDSCompound } from '../../occtCompat';
import { TopoHistoryProvider } from '../../TNPEngine';
import type { GeometryValidationReport } from '../geometryValidation';

export type BooleanGlueMode = 'OFF' | 'NONE' | 'SHIFT' | 'FULL' | 'COINCIDENT';
export type OCCTHistoryProvider = TopoHistoryProvider;

/** 單次布林運算結果之結構化分類狀態 (Sprint 1 — S1-2) */
export type BooleanOutcomeStatus =
  | 'VALID_CHANGE'
  | 'PROVEN_NO_INTERSECTION'
  | 'LEGAL_FULL_CUT'
  | 'EXPECTED_CUT_NO_VOLUME_LOSS'
  | 'INVALID'
  | 'INDETERMINATE';

/** 單次布林結果分類選項 */
export interface BooleanClassifyOptions {
  /** 是否允許工具完全包覆目標之合法切空（預設 true） */
  allowFullCut?: boolean;
  /** 是否禁止多實體間跨實體共享邊/頂點之零厚度接觸（預設 true） */
  forbidCrossSolidContact?: boolean;
  /** 是否顯式預期 CUT 必須產生體積減少（仍以獨立 COMMON 交集為最終判準） */
  expectedVolumeReduction?: boolean;
  /** 本次嘗試使用之模糊容差值（mm，預設 0） */
  fuzzyUsed?: number;
  /** 總嘗試次數（預設 1） */
  attempts?: number;
  /** OCCT 演算法是否回報 HasWarnings() === true */
  hadWarnings?: boolean;
}

/** 單次布林結果分類報告與判定證據 */
export interface BooleanOutcomeReport {
  status: BooleanOutcomeStatus;
  operation: BooleanOperationType;
  shape: TopoDS_Shape | null;
  validation: GeometryValidationReport | null;
  baseVolume: number;
  resultVolume: number;
  volumeDelta: number;
  fuzzyUsed: number;
  attempts: number;
  hadWarnings: boolean;
  reason: string;
}

export interface BooleanOpOptions {
  /** 是否填寫 OCCT 內部歷史對照表 (預覽路徑設為 false 可省記憶體) */
  fillHistory?: boolean;
  /** 條件式共面黏合模式 (預設 'OFF'/'NONE'；僅在純表面貼合且通過安全守衛時採用) */
  glueMode?: BooleanGlueMode;
  /** 於布林運算物件銷毀前接收歷史查詢介面與最終結果形體 */
  onHistory?: (op: OCCTHistoryProvider, finalShape: TopoDS_Shape) => void;
  /** 是否保護輸入形體免被就地改寫（預設 true，對應 SetNonDestructive(true)） */
  nonDestructive?: boolean;
  /** 多工具布林是否優先採單次 SetArguments + SetTools 批次提交（預設 true） */
  useBatch?: boolean;
  /** 啟用 Glue 模式時是否執行穿透預檢與結果合法性驗證回退（預設 true） */
  guardGlue?: boolean;
  /** UnifySameDomain 化簡時需保護免被合併之拓撲子形體清單 */
  keepShapes?: TopoDS_Shape[];
  /** OCCT BOPAlgo 模糊容差 (SetFuzzyValue)；未指定時採預設精確 0，僅於微米級近共面退化時由內部重試階梯啟用 */
  fuzzyValue?: number;
}

/**
 * 當標準精確布林 (FuzzyValue = 0) 因微米級草圖鎖點偏移／近共面擦邊產生 0 面空 Compound 或破體時，
 * 由小到大嘗試之漸進式模糊容差重試階梯（mm），命中首個通過 BRepCheck 與體積守衛之最小容差即止。
 */
export const BOOLEAN_FUZZY_RETRY_LADDER: readonly number[] = [1e-6, 1e-5, 1e-4, 1e-3];

export interface UnifySameDomainOptions {
  unifyEdges?: boolean;
  unifyFaces?: boolean;
  concatBSplines?: boolean;
  /** 預設 true，防止 UnifySameDomain 就地修改輸入 TShape */
  safeInputMode?: boolean;
  allowInternalEdges?: boolean;
  linearTolerance?: number;
  angularTolerance?: number;
  keepShapes?: TopoDS_Shape[];
  /** 若回傳 false，放棄該候選合併結果並跳過演化歷史擷取 */
  acceptCandidate?: (candidate: TopoDS_Shape, checkScope: OCCTScope) => boolean;
  /** 若為 true，單次主公差未通過驗收時不回退無公差重試 */
  disableToleranceFallback?: boolean;
}

/** BOPAlgo_Glue 前置安全性預檢報告 */
export interface GluePreconditionReport {
  requestedMode: BooleanGlueMode;
  effectiveMode: BooleanGlueMode;
  safeToGlue: boolean;
  reason:
    | 'GLUE_OFF'
    | 'ALLOWED_SURFACE_CONTACT'
    | 'REJECTED_INTERIOR_OVERLAP'
    | 'REJECTED_DISJOINT_OR_EMPTY';
  overlapDepthMm: number;
}

/** 單次批次多工具布林結果 */
export interface BatchBooleanResult {
  shape: TopoDS_Shape;
  usedBatchPath: boolean;
  glueApplied: BooleanGlueMode;
  fellBackFromGlue: boolean;
  fellBackFromBatch: boolean;
}

export interface BooleanOpWithSimplify {
  SimplifyResult?: (
    unifyEdges?: boolean,
    unifyFaces?: boolean,
    angularTol?: number
  ) => void;
}

export interface ShapeUpgradeUnifySameDomain {
  SetLinearTolerance?: (tol: number) => void;
  SetAngularTolerance?: (tol: number) => void;
  SetSafeInputMode?: (theValue: boolean) => void;
  AllowInternalEdges?: (theValue: boolean) => void;
  KeepShape?: (theShape: TopoDS_Shape) => void;
  Build?: () => void;
  Shape?: () => TopoDS_Shape;
  History_1?: () => { get?: () => TopoHistoryProvider; delete?: () => void };
  delete: () => void;
}

export type UnifySameDomainCtor = new (
  shape: TopoDS_Shape,
  unifyEdges: boolean,
  unifyFaces: boolean,
  concatBSplines: boolean
) => ShapeUpgradeUnifySameDomain;

/**
 * 於布林運算完成後呼叫 OCCT 內建結果簡化 (`SimplifyResult`)；
 * `SetFuzzyValue` 僅於支援該方法的 OCCT 7.6+ WASM 建置中，透過 `options.fuzzyValue` 條件式啟用。
 */

export function isPlanarOnlyShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  if (!shape || shape.IsNull()) return false;
  const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
  const planeVal = getNumericEnum(surfEnum?.GeomAbs_Plane);
  if (planeVal === undefined) return false;

  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  let faceCount = 0;
  while (exp.More()) {
    faceCount++;
    const fShape = scope.track(exp.Current());
    try {
      const face = scope.track(oc.TopoDS.Face_1(fShape));
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const st = getNumericEnum(surf.GetType?.());
      if (st !== planeVal) {
        return false;
      }
    } catch {
      return false;
    }
    exp.Next();
  }
  return faceCount > 0;
}

export function normalizeGlueMode(glueMode: BooleanGlueMode | undefined): 'OFF' | 'SHIFT' | 'FULL' {
  if (!glueMode || glueMode === 'NONE' || glueMode === 'OFF') return 'OFF';
  if (glueMode === 'COINCIDENT' || glueMode === 'FULL') return 'FULL';
  return 'SHIFT';
}

export function isGlueEnabled(glueMode: BooleanGlueMode | undefined): boolean {
  return normalizeGlueMode(glueMode) !== 'OFF';
}

export function tryApplyBooleanGlue(
  oc: OpenCascadeInstance,
  mkOp: unknown,
  glueMode: BooleanGlueMode | undefined
): boolean {
  const normalized = normalizeGlueMode(glueMode);
  if (normalized === 'OFF' || !mkOp || typeof mkOp !== 'object') {
    return false;
  }
  const opWithGlue = mkOp as { SetGlue?: (mode: unknown) => void };
  if (typeof opWithGlue.SetGlue !== 'function') {
    return false;
  }
  const glueEnum = (oc as unknown as Record<string, Record<string, unknown> | undefined>)
    .BOPAlgo_GlueEnum;
  if (!glueEnum) return false;
  const enumVal =
    normalized === 'FULL'
      ? glueEnum.BOPAlgo_GlueFull ?? glueEnum.BOPAlgo_GlueShift
      : glueEnum.BOPAlgo_GlueShift;
  if (enumVal === undefined) return false;
  try {
    opWithGlue.SetGlue(enumVal);
    return true;
  } catch {
    return false;
  }
}

export function configureBooleanOp(
  oc: OpenCascadeInstance,
  mkOp: unknown,
  glueMode: BooleanGlueMode | undefined,
  options?: BooleanOpOptions
): boolean {
  const nonDestructive = options?.nonDestructive ?? true;
  if (mkOp && typeof mkOp === 'object') {
    const op = mkOp as {
      SetNonDestructive?: (theFlag: boolean) => void;
      SetFuzzyValue?: (theFuzz: number) => void;
    };
    if (typeof op.SetNonDestructive === 'function') {
      try {
        op.SetNonDestructive(nonDestructive);
      } catch {
        // 忽略不支援非破壞標記之建構子
      }
    }
    if (
      options?.fuzzyValue !== undefined &&
      Number.isFinite(options.fuzzyValue) &&
      options.fuzzyValue > 0 &&
      typeof op.SetFuzzyValue === 'function'
    ) {
      try {
        op.SetFuzzyValue(options.fuzzyValue);
      } catch {
        // 忽略不支援 SetFuzzyValue 之舊版 WASM 建置
      }
    }
  }
  applyHistoryOption(mkOp, options?.fillHistory);
  return tryApplyBooleanGlue(oc, mkOp, glueMode);
}

/**
 * 優先以無參數建構子 (BRepAlgoAPI_*_1) + SetArguments/SetTools 建立布林演算法實例，
 * 確保 SetNonDestructive / SetToFillHistory / SetGlue 於唯一一次 Build() 前生效，
 * 避免 _3 雙參數建構子在建構當下先以預設破壞式設定執行一次 Build() 後又重算第二次。
 */
export function createConfiguredBooleanOp(
  oc: OpenCascadeInstance,
  operation: BooleanOperationType,
  left: TopoDS_Shape,
  right: TopoDS_Shape,
  glueMode: BooleanGlueMode | undefined,
  scope: OCCTScope,
  options?: BooleanOpOptions
): BRepAlgoAPI_BooleanOperation {
  const EmptyCtor =
    operation === 'FUSE'
      ? oc.BRepAlgoAPI_Fuse_1
      : operation === 'CUT'
        ? oc.BRepAlgoAPI_Cut_1
        : oc.BRepAlgoAPI_Common_1;

  if (typeof EmptyCtor === 'function' && typeof oc.TopTools_ListOfShape_1 === 'function') {
    const mkOp = scope.track(new EmptyCtor());
    if (typeof mkOp.SetArguments === 'function' && typeof mkOp.SetTools === 'function') {
      const argsList = scope.track(new oc.TopTools_ListOfShape_1());
      argsList.Append_1(left);
      const toolsList = scope.track(new oc.TopTools_ListOfShape_1());
      toolsList.Append_1(right);
      mkOp.SetArguments(argsList);
      mkOp.SetTools(toolsList);
      configureBooleanOp(oc, mkOp, glueMode, options);
      mkOp.Build();
      return mkOp;
    }
  }

  const mkFallback =
    operation === 'FUSE'
      ? scope.track(new oc.BRepAlgoAPI_Fuse_3(left, right))
      : operation === 'CUT'
        ? scope.track(new oc.BRepAlgoAPI_Cut_3(left, right))
        : scope.track(new oc.BRepAlgoAPI_Common_3(left, right));
  configureBooleanOp(oc, mkFallback, glueMode, options);
  mkFallback.Build();
  return mkFallback;
}

const fillHistoryStack: boolean[] = [];

/**
 * 查詢目前執行上下文是否啟用布林歷史填充 (SetToFillHistory)
 */
export function shouldFillBooleanHistory(explicit?: boolean): boolean {
  if (explicit !== undefined) return explicit;
  if (fillHistoryStack.length > 0) {
    return fillHistoryStack[fillHistoryStack.length - 1];
  }
  return true;
}

/**
 * 於指定同步區塊內臨時覆寫布林歷史開關（典型用於 generateFeaturePreview 預覽記憶體瘦身）
 */
export function runWithBooleanFillHistory<T>(fillHistory: boolean, fn: () => T): T {
  fillHistoryStack.push(fillHistory);
  try {
    return fn();
  } finally {
    fillHistoryStack.pop();
  }
}

export function applyHistoryOption(mkOp: unknown, fillHistory: boolean | undefined): void {
  if (shouldFillBooleanHistory(fillHistory) !== false || !mkOp || typeof mkOp !== 'object') return;
  const opWithHist = mkOp as { SetToFillHistory?: (flag: boolean) => void };
  if (typeof opWithHist.SetToFillHistory === 'function') {
    try {
      opWithHist.SetToFillHistory(false);
    } catch {
      // 忽略不支援歷史開關的建構器
    }
  }
}

export function isShapeTopologicallyValid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  if (!shape || shape.IsNull()) return false;
  if (typeof oc.BRepCheck_Analyzer !== 'function') return true;
  try {
    const chk = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    return chk.IsValid_1(shape);
  } catch {
    return false;
  }
}

/**
 * 檢查布林差集 (CUT) 結果是否為健康正向實體：
 * 非空、帶正有號體積（防 0 面空 Compound 與反轉殼層）、不超過基底體積且通過 BRepCheck_Analyzer。
 */
export function isHealthyCutShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | null | undefined,
  baseVol: number,
  scope: OCCTScope
): boolean {
  if (!shape || shape.IsNull()) return false;
  const signedVol = measureSignedVolume(oc, shape, scope);
  if (signedVol <= 0) return false;
  if (baseVol > 1e-3 && signedVol > baseVol + 1e-2) return false;
  return isShapeTopologicallyValid(oc, shape, scope);
}

/**
 * 量測形體所有頂點與邊線的最大幾何容差 (BRep_Tool.Tolerance_3 / Tolerance_2)。
 */

export function getNumericEnum(raw: unknown): number | undefined {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

export function ensureLocalCompoundCtors(oc: OpenCascadeInstance): void {
  const rec = oc as unknown as Record<string, unknown>;
  if (!rec.BRep_Builder_1 && typeof rec.BRep_Builder === 'function') {
    rec.BRep_Builder_1 = rec.BRep_Builder;
  }
  if (!rec.TopoDS_Compound_1 && typeof rec.TopoDS_Compound === 'function') {
    rec.TopoDS_Compound_1 = rec.TopoDS_Compound;
  }
}

/**
 * 從任意 TopoDS_Shape (單一 Solid 或 TopoDS_Compound) 萃取獨立之 TopoDS_Solid 清單
 */

export interface AABB3D {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export function measureShapeAABB(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): AABB3D | null {
  if (!shape || shape.IsNull()) return null;
  if (typeof oc.Bnd_Box_1 !== 'function' || typeof oc.BRepBndLib?.Add !== 'function') {
    return null;
  }
  const bnd = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, bnd, false);
  if (bnd.IsVoid()) return null;
  const cMin = scope.track(bnd.CornerMin());
  const cMax = scope.track(bnd.CornerMax());
  return {
    minX: cMin.X(),
    minY: cMin.Y(),
    minZ: cMin.Z(),
    maxX: cMax.X(),
    maxY: cMax.Y(),
    maxZ: cMax.Z(),
  };
}

/**
 * 1. BOPAlgo_Glue 前置幾何安全預檢：
 *    計算 baseShape 與每個 toolShape 的精確 3D AABB 交集厚度（三個座標軸重疊長度之最小值）：
 *    - 若所有工具體與基底在至少一軸僅為邊界貼合（minAxisOverlap <= contactTol，如 1e-2 mm）
 *      且另外兩軸具正投影重疊，判定為 ALLOWED_SURFACE_CONTACT；
 *    - 若任一工具體在三軸皆有實質穿透（minAxisOverlap > contactTol），嚴格降級回 'OFF'
 *      並回傳 REJECTED_INTERIOR_OVERLAP，從源頭阻斷 Glue 誤用破體。
 */
export function checkGluePrecondition(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShapes: ReadonlyArray<TopoDS_Shape>,
  requestedGlue: BooleanGlueMode,
  scope: OCCTScope,
  contactToleranceMm = 1e-2
): GluePreconditionReport {
  void scope;
  const normalized = normalizeGlueMode(requestedGlue);
  if (normalized === 'OFF') {
    return {
      requestedMode: requestedGlue,
      effectiveMode: 'OFF',
      safeToGlue: false,
      reason: 'GLUE_OFF',
      overlapDepthMm: 0,
    };
  }

  const localScope = new OCCTScope();
  try {
    const baseBox = measureShapeAABB(oc, baseShape, localScope);
    if (!baseBox) {
      return {
        requestedMode: requestedGlue,
        effectiveMode: 'OFF',
        safeToGlue: false,
        reason: 'REJECTED_DISJOINT_OR_EMPTY',
        overlapDepthMm: 0,
      };
    }

    let maxInteriorOverlap = 0;
    let hasSurfaceContact = false;
    let maxContactDepth = 0;

    for (const tool of toolShapes) {
      const toolBox = measureShapeAABB(oc, tool, localScope);
      if (!toolBox) continue;

      const ox = Math.min(baseBox.maxX, toolBox.maxX) - Math.max(baseBox.minX, toolBox.minX);
      const oy = Math.min(baseBox.maxY, toolBox.maxY) - Math.max(baseBox.minY, toolBox.minY);
      const oz = Math.min(baseBox.maxZ, toolBox.maxZ) - Math.max(baseBox.minZ, toolBox.minZ);

      if (ox < -contactToleranceMm || oy < -contactToleranceMm || oz < -contactToleranceMm) {
        continue;
      }

      const minOverlap = Math.min(ox, oy, oz);
      if (ox > contactToleranceMm && oy > contactToleranceMm && oz > contactToleranceMm) {
        if (minOverlap > maxInteriorOverlap) {
          maxInteriorOverlap = minOverlap;
        }
      } else {
        const positiveAxes =
          (ox > contactToleranceMm ? 1 : 0) +
          (oy > contactToleranceMm ? 1 : 0) +
          (oz > contactToleranceMm ? 1 : 0);
        if (positiveAxes >= 2) {
          hasSurfaceContact = true;
          maxContactDepth = Math.max(maxContactDepth, Math.max(0, minOverlap));
        }
      }
    }

    if (maxInteriorOverlap > contactToleranceMm) {
      return {
        requestedMode: requestedGlue,
        effectiveMode: 'OFF',
        safeToGlue: false,
        reason: 'REJECTED_INTERIOR_OVERLAP',
        overlapDepthMm: maxInteriorOverlap,
      };
    }

    if (hasSurfaceContact) {
      return {
        requestedMode: requestedGlue,
        effectiveMode: requestedGlue,
        safeToGlue: true,
        reason: 'ALLOWED_SURFACE_CONTACT',
        overlapDepthMm: maxContactDepth,
      };
    }

    return {
      requestedMode: requestedGlue,
      effectiveMode: 'OFF',
      safeToGlue: false,
      reason: 'REJECTED_DISJOINT_OR_EMPTY',
      overlapDepthMm: 0,
    };
  } finally {
    localScope.dispose();
  }
}

export function measureSignedVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (!shape || shape.IsNull() || !oc.BRepGProp || typeof oc.BRepGProp.VolumeProperties_1 !== 'function') {
    return 0;
  }
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    try {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
    }
    const mass = props.Mass();
    return Number.isFinite(mass) ? mass : 0;
  } catch {
    return 0;
  }
}

export function measureSolidVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  return Math.abs(measureSignedVolume(oc, shape, scope));
}

export function extractSolidsFromShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape[] {
  const solids: TopoDS_Shape[] = [];
  if (!shape || shape.IsNull()) {
    return solids;
  }

  const solidEnum = getNumericEnum(oc.TopAbs_ShapeEnum?.TopAbs_SOLID);
  const sType = getNumericEnum(shape.ShapeType?.());
  if (solidEnum !== undefined && sType === solidEnum) {
    solids.push(shape);
    return solids;
  }

  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (cur && !cur.IsNull()) {
      const dup = solids.some((existing) =>
        typeof existing.IsSame === 'function' ? existing.IsSame(cur) : existing === cur
      );
      if (!dup) {
        solids.push(cur);
      }
    }
    exp.Next();
  }
  return solids;
}

export function buildCompoundFromSolids(
  oc: OpenCascadeInstance,
  solids: TopoDS_Shape[],
  scope: OCCTScope
): TopoDS_Shape {
  if (solids.length === 1) {
    return solids[0];
  }
  ensureLocalCompoundCtors(oc);
  const builder = scope.track(createBRepBuilder(oc));
  const comp = scope.track(createTopoDSCompound(oc));
  builder.MakeCompound(comp);
  for (const s of solids) {
    if (s && !s.IsNull()) {
      builder.Add(comp, s);
    }
  }
  scope.untrack(comp);
  return comp;
}

export function filterDegenerateSliverSolids(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  minAbsVolume = 1e-3
): TopoDS_Shape {
  if (!shape || shape.IsNull()) {
    return shape;
  }
  const solids = extractSolidsFromShape(oc, shape, scope);
  if (solids.length <= 1) {
    return shape;
  }

  const volumes = solids.map((s) => measureSolidVolume(oc, s, scope));
  const maxVol = Math.max(...volumes);
  if (!(maxVol > 1.0)) {
    return shape;
  }

  const kept = solids.filter((_, idx) => volumes[idx] >= minAbsVolume);
  if (kept.length === 0 || kept.length === solids.length) {
    return shape;
  }

  if (kept.length === 1) {
    scope.untrack(kept[0]);
    return kept[0];
  }
  return buildCompoundFromSolids(oc, kept, scope);
}
