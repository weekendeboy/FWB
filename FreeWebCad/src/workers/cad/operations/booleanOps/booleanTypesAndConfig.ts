/**
 * 布林運算設定型別、歷史選項、Glue 預檢與通用列舉輔助
 * File: FreeWebCad/src/workers/cad/operations/booleanOps/booleanTypesAndConfig.ts
 */

import type { BoundingBox3D, Vector3D } from '../../../../types/math';
import {
  BRepAlgoAPI_BooleanOperation,
  OpenCascadeInstance,
  TopoDS_Shape,
} from '../../../../types/occ';
import { BooleanOperationType } from '../../../../types/features';
import { OCCTScope, isDeletableDeleted } from '../../OCCTScope';
import { createBRepBuilder, createTopoDSCompound, createUnifySameDomain } from '../../occtCompat';
import type { TopoHistoryProvider } from '../../TNPEngine';
import {
  validateSolidTopology,
  type GeometryValidationReport,
} from '../geometryValidation';
import { isKernelProfilerEnabled, profileProcedure, tagExtractedSubSolid } from '../../profiler';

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
  /** 若呼叫端已於同形體完成 BRepGProp.VolumeProperties_1，可透傳單體有號體積以省去重複量測 */
  knownCandidateSignedVolume?: number;
  /** 僅於呼叫端已對完全未改寫之同形體通過 BRepCheck_Analyzer(shape, true) 時透傳 true */
  knownCandidateBrepValid?: boolean;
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
  /** 若呼叫端已知不可變基底形體體積（mm³），透傳以消除重複 VolumeProperties_1 呼叫 */
  knownBaseVolume?: number;
  /** 若呼叫端已知不可變工具形體體積（mm³），透傳以消除重複 VolumeProperties_1 呼叫 */
  knownToolVolume?: number;
}

/**
 * 當標準精確布林 (FuzzyValue = 0) 因微米級草圖鎖點偏移／近共面擦邊產生 0 面空 Compound 或破體時，
 * 由小到大嘗試之漸進式模糊容差重試階梯（mm），命中首個通過 BRepCheck 與體積守衛之最小容差即止。
 */
export const BOOLEAN_FUZZY_RETRY_LADDER: readonly number[] = [1e-6, 1e-5, 1e-4, 1e-3];

/** 單次布林模糊容差安全上限計算報告 (Sprint 1 — S1-3) */
export interface SafeBooleanFuzzyCeilingReport {
  /** 允許之最大安全模糊容差上限（mm）；絕不越過分離微間隙或受保護短邊/薄壁安全比例 */
  maxSafeFuzzyMm: number;
  /** 輸入形體間（或子實體間）偵測到之最小正間隙（mm）；無正間隙時為 null */
  interShapeGapMm: number | null;
  /** 輸入形體最小受保護幾何尺度（最小非退化短邊長與最小實體 AABB 跨距之最小值，mm） */
  minProtectedFeatureSizeMm: number | null;
  /** 輸入形體當前最大頂點/邊容差（mm） */
  maxInputToleranceMm: number;
  /** 決定安全上限之主因 */
  limitingFactor: 'INTER_SHAPE_GAP' | 'MIN_FEATURE_SIZE' | 'DEFAULT_LADDER_CAP';
}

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
  /** 若呼叫端已知輸入形體體積（mm³），省去 UnifySameDomain 入口之重複 VolumeProperties_1 量測 */
  knownInputVolume?: number;
  /** 若 UnifySameDomain 產生新形體且通過體積守衛與驗收，回報已量測之有號體積與質心 */
  onResultSignedVolume?: (signedVolume: number, centroid?: Vector3D) => void;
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

  if (
    options?.fuzzyValue !== undefined &&
    Number.isFinite(options.fuzzyValue) &&
    options.fuzzyValue > 0 &&
    typeof EmptyCtor?.prototype?.SetFuzzyValue !== 'function' &&
    typeof oc.FwcKernelFacade?.FuzzyBoolean === 'function'
  ) {
    const opKind = operation === 'FUSE' ? 0 : operation === 'CUT' ? 1 : 2;
    const fbRes = scope.track(
      oc.FwcKernelFacade.FuzzyBoolean(
        opKind,
        left,
        right,
        options.fuzzyValue,
        true,
        options.nonDestructive ?? true,
        false
      )
    );
    let currentShape: TopoDS_Shape | null = null;
    const ensureShape = (): TopoDS_Shape => {
      if (!currentShape) {
        currentShape = scope.track(fbRes.Shape());
      }
      return currentShape;
    };
    const adapter: BRepAlgoAPI_BooleanOperation & {
      HasWarnings: () => boolean;
      SimplifyResult: (
        unifyEdges?: boolean,
        unifyFaces?: boolean,
        angularTol?: number
      ) => void;
    } = {
      IsDone: () => fbRes.IsOk() && fbRes.IsDone(),
      Shape: () => ensureShape(),
      HasWarnings: () => false,
      SimplifyResult: (
        unifyEdges = true,
        unifyFaces = true,
        angularTol?: number
      ) => {
        if (!fbRes.IsOk() || !fbRes.IsDone()) return;
        const base = ensureShape();
        if (!base || base.IsNull()) return;
        try {
          const usd = createUnifySameDomain(
            oc,
            base,
            unifyEdges,
            unifyFaces,
            false,
            scope
          );
          if (typeof usd.SetSafeInputMode === 'function') {
            usd.SetSafeInputMode(true);
          }
          if (
            angularTol !== undefined &&
            Number.isFinite(angularTol) &&
            angularTol > 0 &&
            typeof usd.SetAngularTolerance === 'function'
          ) {
            usd.SetAngularTolerance(angularTol);
          }
          if (typeof usd.Build === 'function' && typeof usd.Shape === 'function') {
            usd.Build();
            const unified = scope.track(usd.Shape());
            if (unified && !unified.IsNull()) {
              currentShape = unified;
            }
          }
        } catch {
          // 保留原始未簡化形體，交由呼叫端後續修復/化簡流程處理
        }
      },
      Build: () => {},
      delete: () => {},
    };
    return adapter;
  }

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

import { getOcctEnumToken, OcctEnumToken } from '../../occtCompat';

export function getNumericEnum(raw: unknown): OcctEnumToken | undefined {
  return getOcctEnumToken(raw);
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
 *    - 若任一軸存在明確分離間隙（axisOverlap < -min(contactToleranceMm, 1e-5)），嚴格判定分離
 *      （保護 0.001 mm 微間隙不被誤判為表面接觸）；
 *    - 若所有工具體與基底在至少一軸為零間隙邊界貼合（-separationTol <= minAxisOverlap <= contactToleranceMm）
 *      且另外兩軸具正投影重疊，判定為 ALLOWED_SURFACE_CONTACT；
 *    - 若任一工具體在三軸皆有實質穿透（minAxisOverlap > contactToleranceMm），嚴格降級回 'OFF'
 *      並回傳 REJECTED_INTERIOR_OVERLAP，從源頭阻斷 Glue 誤用破體。
 */
export function checkGluePrecondition(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShapes: ReadonlyArray<TopoDS_Shape>,
  requestedGlue: BooleanGlueMode,
  scope: OCCTScope,
  contactToleranceMm = 1e-4
): GluePreconditionReport {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'checkGluePrecondition',
      'VALIDATION',
      'booleanTypesAndConfig',
      () => checkGluePreconditionImpl(oc, baseShape, toolShapes, requestedGlue, scope, contactToleranceMm),
      {
        inputShapes: [baseShape, ...toolShapes],
        params: { requestedGlue, toolCount: toolShapes.length },
        tolerance: contactToleranceMm,
      }
    );
  }
  return checkGluePreconditionImpl(oc, baseShape, toolShapes, requestedGlue, scope, contactToleranceMm);
}

function checkGluePreconditionImpl(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShapes: ReadonlyArray<TopoDS_Shape>,
  requestedGlue: BooleanGlueMode,
  scope: OCCTScope,
  contactToleranceMm = 1e-4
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

    const separationTol = Math.min(contactToleranceMm, 1e-5);
    let maxInteriorOverlap = 0;
    let hasSurfaceContact = false;
    let maxContactDepth = 0;

    for (const tool of toolShapes) {
      const toolBox = measureShapeAABB(oc, tool, localScope);
      if (!toolBox) continue;

      const ox = Math.min(baseBox.maxX, toolBox.maxX) - Math.max(baseBox.minX, toolBox.minX);
      const oy = Math.min(baseBox.maxY, toolBox.maxY) - Math.max(baseBox.minY, toolBox.minY);
      const oz = Math.min(baseBox.maxZ, toolBox.maxZ) - Math.max(baseBox.minZ, toolBox.minZ);

      if (ox < -separationTol || oy < -separationTol || oz < -separationTol) {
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

/**
 * 單次呼叫 BRepGProp.VolumeProperties_1 同時取得有號體積與質心（零額外幾何運算成本）。
 */
export function measureSignedVolumeAndCentroid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { signedVolume: number; centroid?: Vector3D } | null {
  if (!shape || shape.IsNull() || !oc.BRepGProp || typeof oc.BRepGProp.VolumeProperties_1 !== 'function') {
    return null;
  }
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    try {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
    }
    const mass = props.Mass();
    if (!Number.isFinite(mass)) {
      return null;
    }
    let centroid: Vector3D | undefined;
    if (typeof props.CentreOfMass === 'function') {
      const com = scope.track(props.CentreOfMass());
      const cx = com.X();
      const cy = com.Y();
      const cz = com.Z();
      if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)) {
        centroid = { x: cx, y: cy, z: cz };
      }
    }
    return { signedVolume: mass, centroid };
  } catch {
    return null;
  }
}

export function measureSolidVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  return Math.abs(measureSignedVolume(oc, shape, scope));
}

export interface ImmutableSolidMetrics {
  signedVolume?: number;
  volume: number;
  centroid?: Vector3D;
  boundingBox?: BoundingBox3D;
  brepValid?: boolean;
}

export type ImmutableSolidMetricsPatch = Partial<ImmutableSolidMetrics>;

const IMMUTABLE_METRICS_HASH_BOUND = 1_048_573;

function cloneMetricsBoundingBox(box: BoundingBox3D): BoundingBox3D {
  return {
    min: { x: box.min.x, y: box.min.y, z: box.min.z },
    max: { x: box.max.x, y: box.max.y, z: box.max.z },
  };
}

function cloneImmutableMetrics(metrics: ImmutableSolidMetrics): ImmutableSolidMetrics {
  return {
    ...(metrics.signedVolume !== undefined ? { signedVolume: metrics.signedVolume } : {}),
    volume: metrics.volume,
    ...(metrics.centroid
      ? { centroid: { x: metrics.centroid.x, y: metrics.centroid.y, z: metrics.centroid.z } }
      : {}),
    ...(metrics.boundingBox ? { boundingBox: cloneMetricsBoundingBox(metrics.boundingBox) } : {}),
    ...(metrics.brepValid !== undefined ? { brepValid: metrics.brepValid } : {}),
  };
}

function retainShallowImmutableHandle(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape
): TopoDS_Shape | null {
  if (!shape || isDeletableDeleted(shape) || shape.IsNull()) {
    return null;
  }
  const shapeType = getNumericEnum(shape.ShapeType?.());
  const solidEnum = getNumericEnum(oc.TopAbs_ShapeEnum?.TopAbs_SOLID);
  const compoundEnum = getNumericEnum(oc.TopAbs_ShapeEnum?.TopAbs_COMPOUND);
  try {
    let retained: TopoDS_Shape | null = null;
    if (solidEnum !== undefined && shapeType === solidEnum && typeof oc.TopoDS?.Solid_1 === 'function') {
      retained = oc.TopoDS.Solid_1(shape);
    } else if (
      compoundEnum !== undefined &&
      shapeType === compoundEnum &&
      typeof oc.TopoDS?.Compound_1 === 'function'
    ) {
      retained = oc.TopoDS.Compound_1(shape);
    }
    // 僅在 WASM 回傳獨立包裝器時保留（排除測試模擬將原物件原樣回傳導致誤刪）
    if (!retained || retained === shape || retained.IsNull()) {
      return null;
    }
    return retained;
  } catch {
    return null;
  }
}

/**
 * 單次 DAG 重算作用域內之不可變實體量測快取（僅供已定型/提交之不變 TopoDS_Solid / TopoDS_Compound 使用）。
 * 鐵律：
 * 1. 以 `HashCode + IsEqual`（同時比對 TShape + Location + Orientation）索引，位移或翻向形體絕不誤命中；
 * 2. 以獨立 `keyScope` 持有淺拷貝 TopoDS 包裝器（零幾何複製），於作用域 `finally` 100% 逆序 `.delete()`；
 * 3. 嚴禁寫入可能被 in-place 修改（ShapeFix / LimitTolerance / Clean）之中間暫存形體。
 */
export class ImmutableSolidMetricsCache {
  private buckets = new Map<
    number,
    Array<{ shape: TopoDS_Shape; metrics: ImmutableSolidMetrics }>
  >();
  private keyScope = new OCCTScope();
  private disposed = false;

  public get(shape: TopoDS_Shape | undefined | null): ImmutableSolidMetrics | undefined {
    if (this.disposed || !shape || isDeletableDeleted(shape) || shape.IsNull()) {
      return undefined;
    }
    if (typeof shape.HashCode !== 'function' || typeof shape.IsEqual !== 'function') {
      return undefined;
    }
    const hash = shape.HashCode(IMMUTABLE_METRICS_HASH_BOUND);
    const bucket = this.buckets.get(hash);
    if (!bucket) {
      return undefined;
    }
    for (const entry of bucket) {
      if (isDeletableDeleted(entry.shape)) {
        continue;
      }
      if (
        entry.shape === shape ||
        (typeof entry.shape.IsEqual === 'function' && entry.shape.IsEqual(shape))
      ) {
        return entry.metrics;
      }
    }
    return undefined;
  }

  public set(
    oc: OpenCascadeInstance,
    shape: TopoDS_Shape | undefined | null,
    patch: ImmutableSolidMetricsPatch
  ): void {
    if (this.disposed || !shape || isDeletableDeleted(shape) || shape.IsNull()) {
      return;
    }
    if (typeof shape.HashCode !== 'function' || typeof shape.IsEqual !== 'function') {
      return;
    }
    const hasFiniteVolume = patch.volume !== undefined && Number.isFinite(patch.volume);
    const hasFiniteSignedVolume =
      patch.signedVolume !== undefined && Number.isFinite(patch.signedVolume);
    const effectiveVolume = hasFiniteVolume
      ? patch.volume!
      : hasFiniteSignedVolume
        ? Math.abs(patch.signedVolume!)
        : undefined;
    const hasBrepValid = typeof patch.brepValid === 'boolean';

    if (effectiveVolume === undefined && !hasBrepValid) {
      return;
    }

    const hash = shape.HashCode(IMMUTABLE_METRICS_HASH_BOUND);
    let bucket = this.buckets.get(hash);
    if (bucket) {
      for (const entry of bucket) {
        if (isDeletableDeleted(entry.shape)) {
          continue;
        }
        if (
          entry.shape === shape ||
          (typeof entry.shape.IsEqual === 'function' && entry.shape.IsEqual(shape))
        ) {
          if (hasFiniteSignedVolume) {
            entry.metrics.signedVolume = patch.signedVolume;
          }
          if (effectiveVolume !== undefined) {
            entry.metrics.volume = effectiveVolume;
          }
          if (patch.centroid && (effectiveVolume !== undefined || Number.isFinite(entry.metrics.volume))) {
            entry.metrics.centroid = {
              x: patch.centroid.x,
              y: patch.centroid.y,
              z: patch.centroid.z,
            };
          }
          if (patch.boundingBox) {
            entry.metrics.boundingBox = cloneMetricsBoundingBox(patch.boundingBox);
          }
          if (hasBrepValid) {
            entry.metrics.brepValid = patch.brepValid;
          }
          return;
        }
      }
    }

    const retained = retainShallowImmutableHandle(oc, shape);
    if (!retained) {
      return;
    }
    this.keyScope.track(retained);
    if (!bucket) {
      bucket = [];
      this.buckets.set(hash, bucket);
    }
    const initialMetrics: ImmutableSolidMetrics = {
      ...(hasFiniteSignedVolume ? { signedVolume: patch.signedVolume } : {}),
      volume: effectiveVolume ?? Number.NaN,
      ...(patch.centroid && effectiveVolume !== undefined ? { centroid: patch.centroid } : {}),
      ...(patch.boundingBox ? { boundingBox: patch.boundingBox } : {}),
      ...(hasBrepValid ? { brepValid: patch.brepValid } : {}),
    };
    bucket.push({
      shape: retained,
      metrics: cloneImmutableMetrics(initialMetrics),
    });
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.buckets.clear();
    this.keyScope.dispose();
  }
}

const immutableSolidMetricsCacheStack: ImmutableSolidMetricsCache[] = [];

export function getActiveImmutableSolidMetricsCache(): ImmutableSolidMetricsCache | null {
  return immutableSolidMetricsCacheStack.length > 0
    ? immutableSolidMetricsCacheStack[immutableSolidMetricsCacheStack.length - 1]
    : null;
}

export function runWithImmutableSolidMetricsCache<T>(
  fn: (cache: ImmutableSolidMetricsCache) => T
): T {
  const cache = new ImmutableSolidMetricsCache();
  immutableSolidMetricsCacheStack.push(cache);
  try {
    return fn(cache);
  } finally {
    immutableSolidMetricsCacheStack.pop();
    cache.dispose();
  }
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
        if (isKernelProfilerEnabled()) {
          tagExtractedSubSolid(shape, cur, solids.length);
        }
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

function measureLocalMaxTolerance(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (!shape || shape.IsNull() || !oc.BRep_Tool) return 0;
  let maxTol = 0;
  if (typeof oc.BRep_Tool.Tolerance_3 === 'function') {
    const ev = scope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (ev.More()) {
      try {
        const v = scope.track(oc.TopoDS.Vertex_1(scope.track(ev.Current())));
        const t = oc.BRep_Tool.Tolerance_3(v);
        if (typeof t === 'number' && Number.isFinite(t) && t > maxTol) {
          maxTol = t;
        }
      } catch {
        // 忽略無效頂點容差查詢
      }
      ev.Next();
    }
  }
  if (typeof oc.BRep_Tool.Tolerance_2 === 'function') {
    const ee = scope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (ee.More()) {
      try {
        const e = scope.track(oc.TopoDS.Edge_1(scope.track(ee.Current())));
        const t = oc.BRep_Tool.Tolerance_2(e);
        if (typeof t === 'number' && Number.isFinite(t) && t > maxTol) {
          maxTol = t;
        }
      } catch {
        // 忽略無效邊線容差查詢
      }
      ee.Next();
    }
  }
  return maxTol;
}

function measureAABBSeparationGap(a: AABB3D, b: AABB3D): number {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  const dz = Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ);
  return Math.hypot(dx, dy, dz);
}

function countFacesQuick(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  limit: number
): number {
  let count = 0;
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    count++;
    if (count > limit) return count;
    exp.Next();
  }
  return count;
}

function measureExactPairGap(
  oc: OpenCascadeInstance,
  sA: TopoDS_Shape,
  boxA: AABB3D,
  sB: TopoDS_Shape,
  boxB: AABB3D,
  scope: OCCTScope
): number {
  const aabbGap = measureAABBSeparationGap(boxA, boxB);
  const canRunExtrema =
    typeof oc.BRepExtrema_DistShapeShape_2 === 'function' &&
    Boolean(oc.Extrema_ExtFlag) &&
    Boolean(oc.Extrema_ExtAlgo);

  if (!canRunExtrema) {
    return aabbGap;
  }

  // 若 AABB 已相隔 > 1 mm，不需要高成本極值查詢（aabbGap * 0.25 已遠大於階梯上限 1e-3）
  if (aabbGap > 1.0) {
    return aabbGap;
  }

  if (countFacesQuick(oc, sA, scope, 120) > 120 || countFacesQuick(oc, sB, scope, 120) > 120) {
    return aabbGap;
  }

  const distScope = new OCCTScope();
  try {
    const dss = distScope.track(
      new oc.BRepExtrema_DistShapeShape_2!(
        sA,
        sB,
        oc.Extrema_ExtFlag!.Extrema_ExtFlag_MINMAX,
        oc.Extrema_ExtAlgo!.Extrema_ExtAlgo_Grad
      )
    );
    if (dss.IsDone()) {
      const val = dss.Value();
      if (Number.isFinite(val) && val >= 0) {
        return Math.max(aabbGap, val);
      }
    }
  } catch {
    // 若極值計算例外則安全退回 AABB 下界
  } finally {
    distScope.dispose();
  }
  return aabbGap;
}

function measureMinProtectedFeatureSize(
  oc: OpenCascadeInstance,
  solids: ReadonlyArray<TopoDS_Shape>,
  boxes: ReadonlyArray<AABB3D | null>,
  scope: OCCTScope
): number | null {
  let minFeature = Number.POSITIVE_INFINITY;
  const hasLinearProps =
    typeof oc.BRepGProp?.LinearProperties === 'function' &&
    typeof oc.GProp_GProps_1 === 'function';
  const props = hasLinearProps ? scope.track(new oc.GProp_GProps_1()) : null;

  for (let i = 0; i < solids.length; i++) {
    const box = boxes[i];
    if (box) {
      const spanMin = Math.min(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ);
      if (Number.isFinite(spanMin) && spanMin > 1e-7 && spanMin < minFeature) {
        minFeature = spanMin;
      }
    }

    if (props) {
      const ee = scope.track(
        new oc.TopExp_Explorer_2(
          solids[i],
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (ee.More()) {
        try {
          const edge = scope.track(oc.TopoDS.Edge_1(scope.track(ee.Current())));
          if (typeof oc.BRep_Tool?.Degenerated === 'function' && oc.BRep_Tool.Degenerated(edge)) {
            ee.Next();
            continue;
          }
          oc.BRepGProp.LinearProperties(edge, props, false, false);
          const len = Math.abs(props.Mass());
          if (Number.isFinite(len) && len > 1e-5 && len < minFeature) {
            let isCollapsedSliver = false;
            if (len < 1e-2 && oc.BRep_Tool) {
              const eTol =
                typeof oc.BRep_Tool.Tolerance_2 === 'function'
                  ? oc.BRep_Tool.Tolerance_2(edge)
                  : 0;
              let vTolSum = 0;
              if (typeof oc.BRep_Tool.Tolerance_3 === 'function') {
                const vScope = new OCCTScope();
                try {
                  const ev = vScope.track(
                    new oc.TopExp_Explorer_2(
                      edge,
                      oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
                      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
                    )
                  );
                  let vCount = 0;
                  while (ev.More() && vCount < 2) {
                    const v = vScope.track(oc.TopoDS.Vertex_1(vScope.track(ev.Current())));
                    const vt = oc.BRep_Tool.Tolerance_3(v);
                    if (typeof vt === 'number' && Number.isFinite(vt)) {
                      vTolSum += vt;
                    }
                    vCount++;
                    ev.Next();
                  }
                } finally {
                  vScope.dispose();
                }
              }
              const collapseFloor = Math.max(
                1e-5,
                (Number.isFinite(eTol) ? eTol : 0) * 2,
                vTolSum
              );
              if (len <= collapseFloor) {
                isCollapsedSliver = true;
              }
            }
            if (!isCollapsedSliver) {
              minFeature = len;
            }
          }
        } catch {
          // 忽略異常邊線長度量測
        }
        ee.Next();
      }
    }
  }

  return Number.isFinite(minFeature) ? minFeature : null;
}

/**
 * 計算單次布林運算之安全模糊公差上限 (`SetFuzzyValue` 上限，Sprint 1 — S1-3)：
 * 1. 量測輸入形體（含多實體子體對）間之最小正分離間隙 `interShapeGapMm`，
 *    限制 `fuzzyValue <= max(0, (gap - 2 * maxInputTol) * 0.25)`，防止跨過 `0.001 mm` 微間隙焊合；
 * 2. 量測輸入形體最小受保護短邊與最小 AABB 厚度 `minProtectedFeatureSizeMm`，
 *    限制 `fuzzyValue <= minProtectedFeatureSizeMm * 0.1`；
 * 3. 取兩者與 `BOOLEAN_FUZZY_RETRY_LADDER` 上限 (`1e-3`) 之最小值。
 */
export function computeSafeBooleanFuzzyCeiling(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  scope: OCCTScope
): SafeBooleanFuzzyCeilingReport {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'computeSafeBooleanFuzzyCeiling',
      'VALIDATION',
      'booleanTypesAndConfig',
      () => computeSafeBooleanFuzzyCeilingImpl(oc, baseShape, toolShape, scope),
      { inputShapes: [baseShape, toolShape] }
    );
  }
  return computeSafeBooleanFuzzyCeilingImpl(oc, baseShape, toolShape, scope);
}

function computeSafeBooleanFuzzyCeilingImpl(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  scope: OCCTScope
): SafeBooleanFuzzyCeilingReport {
  void scope;
  const ladderCap = BOOLEAN_FUZZY_RETRY_LADDER[BOOLEAN_FUZZY_RETRY_LADDER.length - 1];
  const innerScope = new OCCTScope();
  try {
    const maxInputToleranceMm = Math.max(
      measureLocalMaxTolerance(oc, baseShape, innerScope),
      measureLocalMaxTolerance(oc, toolShape, innerScope)
    );

    const rawBaseSolids = extractSolidsFromShape(oc, baseShape, innerScope);
    const rawToolSolids = extractSolidsFromShape(oc, toolShape, innerScope);
    const baseSolids = rawBaseSolids.length > 0 ? rawBaseSolids : [baseShape];
    const toolSolids = rawToolSolids.length > 0 ? rawToolSolids : [toolShape];

    const baseBoxes = baseSolids.map((s) => measureShapeAABB(oc, s, innerScope));
    const toolBoxes = toolSolids.map((s) => measureShapeAABB(oc, s, innerScope));

    let minPositiveGap = Number.POSITIVE_INFINITY;
    const recordGapIfPositive = (
      sA: TopoDS_Shape,
      boxA: AABB3D | null,
      sB: TopoDS_Shape,
      boxB: AABB3D | null
    ): void => {
      if (!boxA || !boxB) return;
      const g = measureExactPairGap(oc, sA, boxA, sB, boxB, innerScope);
      if (Number.isFinite(g) && g > 1e-7 && g < minPositiveGap) {
        minPositiveGap = g;
      }
    };

    for (let i = 0; i < baseSolids.length; i++) {
      for (let j = 0; j < toolSolids.length; j++) {
        recordGapIfPositive(baseSolids[i], baseBoxes[i], toolSolids[j], toolBoxes[j]);
      }
    }
    if (baseSolids.length >= 2 && baseSolids.length <= 16) {
      for (let i = 0; i < baseSolids.length; i++) {
        for (let j = i + 1; j < baseSolids.length; j++) {
          recordGapIfPositive(baseSolids[i], baseBoxes[i], baseSolids[j], baseBoxes[j]);
        }
      }
    }
    if (toolSolids.length >= 2 && toolSolids.length <= 16) {
      for (let i = 0; i < toolSolids.length; i++) {
        for (let j = i + 1; j < toolSolids.length; j++) {
          recordGapIfPositive(toolSolids[i], toolBoxes[i], toolSolids[j], toolBoxes[j]);
        }
      }
    }

    const interShapeGapMm = Number.isFinite(minPositiveGap) ? minPositiveGap : null;
    const allSolids = [...baseSolids, ...toolSolids];
    const allBoxes = [...baseBoxes, ...toolBoxes];
    const minProtectedFeatureSizeMm = measureMinProtectedFeatureSize(
      oc,
      allSolids,
      allBoxes,
      innerScope
    );

    const gapCap =
      interShapeGapMm !== null
        ? Math.max(0, (interShapeGapMm - maxInputToleranceMm * 2) * 0.25)
        : Number.POSITIVE_INFINITY;
    const featureCap =
      minProtectedFeatureSizeMm !== null
        ? Math.max(0, minProtectedFeatureSizeMm * 0.1)
        : Number.POSITIVE_INFINITY;

    const maxSafeFuzzyMm = Math.min(ladderCap, gapCap, featureCap);
    let limitingFactor: SafeBooleanFuzzyCeilingReport['limitingFactor'] = 'DEFAULT_LADDER_CAP';
    if (gapCap <= featureCap && gapCap < ladderCap) {
      limitingFactor = 'INTER_SHAPE_GAP';
    } else if (featureCap < ladderCap) {
      limitingFactor = 'MIN_FEATURE_SIZE';
    }

    return {
      maxSafeFuzzyMm,
      interShapeGapMm,
      minProtectedFeatureSizeMm,
      maxInputToleranceMm,
      limitingFactor,
    };
  } finally {
    innerScope.dispose();
  }
}

interface ProtectedSolidFingerprint {
  solid: TopoDS_Shape;
  volume: number;
  box: AABB3D | null;
}

function matchesProtectedSolid(
  candidate: TopoDS_Shape,
  candVol: number,
  candBox: AABB3D | null,
  protectedList: ReadonlyArray<ProtectedSolidFingerprint>
): boolean {
  for (const entry of protectedList) {
    if (
      typeof entry.solid.IsSame === 'function'
        ? entry.solid.IsSame(candidate)
        : entry.solid === candidate
    ) {
      return true;
    }
    const volTol = Math.max(1e-9, entry.volume * 1e-4);
    if (Math.abs(candVol - entry.volume) <= volTol && candBox && entry.box) {
      const boxTol = 1e-4;
      if (
        Math.abs(candBox.minX - entry.box.minX) <= boxTol &&
        Math.abs(candBox.minY - entry.box.minY) <= boxTol &&
        Math.abs(candBox.minZ - entry.box.minZ) <= boxTol &&
        Math.abs(candBox.maxX - entry.box.maxX) <= boxTol &&
        Math.abs(candBox.maxY - entry.box.maxY) <= boxTol &&
        Math.abs(candBox.maxZ - entry.box.maxZ) <= boxTol
      ) {
        return true;
      }
    }
  }
  return false;
}

function measureMaxFaceArea(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (
    typeof oc.BRepGProp?.SurfaceProperties_1 !== 'function' ||
    typeof oc.GProp_GProps_1 !== 'function'
  ) {
    return 0;
  }
  let maxArea = 0;
  const props = scope.track(new oc.GProp_GProps_1());
  const fe = scope.track(
    new oc.TopExp_Explorer_2(
      solid,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (fe.More()) {
    try {
      const f = scope.track(fe.Current());
      oc.BRepGProp.SurfaceProperties_1(f, props, false, false);
      const area = Math.abs(props.Mass());
      if (Number.isFinite(area) && area > maxArea) {
        maxArea = area;
      }
    } catch {
      // 忽略單面面積量測失敗
    }
    fe.Next();
  }
  return maxArea;
}

/**
 * 過濾布林運算產生的「極端退化薄片實體」，嚴格保護獨立合法微實體 (Sprint 1 — S1-3)：
 * - **禁止**僅因體積 `< 0.001 mm³` 就刪除實體（例如 0.09 mm 獨立立方體 = 0.000729 mm³ 必須完整保留）；
 * - 凡匹配輸入端既有獨立小實體者一律保留；
 * - 僅當候選小實體同時滿足 `vol < minAbsVolume` 且屬於「拓撲無效（validateSolidTopology 不通過）」
 *   或「體積 <= 1e-9 / 最小軸跨距或等價薄片厚度 (vol / maxFaceArea) < 1e-4 mm」時才濾除。
 */
export function filterDegenerateSliverSolids(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  minAbsVolume = 1e-3,
  protectedInputShapes?: TopoDS_Shape[]
): TopoDS_Shape {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'filterDegenerateSliverSolids',
      'HEALING',
      'booleanTypesAndConfig',
      () => filterDegenerateSliverSolidsImpl(oc, shape, scope, minAbsVolume, protectedInputShapes),
      { inputShapes: [shape], tolerance: minAbsVolume }
    );
  }
  return filterDegenerateSliverSolidsImpl(oc, shape, scope, minAbsVolume, protectedInputShapes);
}

function filterDegenerateSliverSolidsImpl(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  minAbsVolume = 1e-3,
  protectedInputShapes?: TopoDS_Shape[]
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

  const hasSubThresholdCandidate = volumes.some((v) => v < minAbsVolume);
  if (!hasSubThresholdCandidate) {
    return shape;
  }

  const checkScope = new OCCTScope();
  try {
    const protectedFingerprints: ProtectedSolidFingerprint[] = [];
    if (protectedInputShapes && protectedInputShapes.length > 0) {
      for (const inp of protectedInputShapes) {
        if (!inp || inp.IsNull()) continue;
        const inpSolids = extractSolidsFromShape(oc, inp, checkScope);
        for (const is of inpSolids) {
          const iv = measureSolidVolume(oc, is, checkScope);
          if (iv > 1e-9 && iv < minAbsVolume * 10) {
            protectedFingerprints.push({
              solid: is,
              volume: iv,
              box: measureShapeAABB(oc, is, checkScope),
            });
          }
        }
      }
    }

    const SLIVER_THICKNESS_THRESHOLD_MM = 1e-4;
    // 區分「合法刻意建立之獨立微實體 (如 B04(b1) / S1-3(c) 之 0.09³ = 7.29e-4 mm³)」與
    // 「主體旁之極微布林殘片 (如 DEBT-308-1-06 之 0.02³ = 8e-6 mm³, 佔比 1e-9)」。
    const MICRO_FRAGMENT_MAX_VOLUME_MM3 = 1e-4;
    const MICRO_FRAGMENT_MAX_VOLUME_RATIO = 1e-5;
    const kept: TopoDS_Shape[] = [];

    for (let idx = 0; idx < solids.length; idx++) {
      const solid = solids[idx];
      const vol = volumes[idx];

      if (vol >= minAbsVolume) {
        kept.push(solid);
        continue;
      }

      const box = measureShapeAABB(oc, solid, checkScope);
      if (
        protectedFingerprints.length > 0 &&
        matchesProtectedSolid(solid, vol, box, protectedFingerprints)
      ) {
        kept.push(solid);
        continue;
      }

      if (!(vol > 1e-9)) {
        continue;
      }

      const topoReport = validateSolidTopology(oc, solid, checkScope, {
        solidIndex: idx,
        allowMultipleShellsPerSolid: true,
        minPositiveVolumeMm3: 1e-9,
      });
      if (!topoReport.valid) {
        continue;
      }

      if (
        vol < MICRO_FRAGMENT_MAX_VOLUME_MM3 &&
        vol / maxVol < MICRO_FRAGMENT_MAX_VOLUME_RATIO
      ) {
        continue;
      }

      const minAxisSpan = box
        ? Math.min(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ)
        : 0;
      const maxFaceArea = measureMaxFaceArea(oc, solid, checkScope);
      const equivThickness = maxFaceArea > 1e-12 ? vol / maxFaceArea : minAxisSpan;

      if (
        minAxisSpan < SLIVER_THICKNESS_THRESHOLD_MM ||
        equivThickness < SLIVER_THICKNESS_THRESHOLD_MM
      ) {
        continue;
      }

      kept.push(solid);
    }

    if (kept.length === 0 || kept.length === solids.length) {
      return shape;
    }

    if (kept.length === 1) {
      scope.untrack(kept[0]);
      return kept[0];
    }
    return buildCompoundFromSolids(oc, kept, scope);
  } finally {
    checkScope.dispose();
  }
}
