/**
 * SolidWorks 風格路徑掃掠屬性面板 (SweepPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/SweepPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列（支援 Enter / Esc 與 ConfirmationCorner 同步）
 * 2. 操作模式切換：掃掠填料 (ADD / AdditivePipe) ⇄ 掃掠除料 (SUBTRACT / SubtractivePipe)
 * 3. 雙選取插槽：
 *    - 藍色插槽：輪廓截面 (Profile Sketch)，支援下拉選單與特徵樹/視埠點選
 *    - 紫色插槽：掃掠路徑 (Path Sketch / 3D Edges)，支援 2D 路徑草圖與 3D 實體邊線多選 (EDGE 模式)
 * 4. 方向標架模式 (Standard / Frenet / Fixed / Binormal，含副法線向量輸入) 與轉角過渡模式 (Transformed / Right Corner / Round Corner)
 * 5. 即時產生黃色半透明預覽網格 (CADWorker.generateFeaturePreview)
 * 6. 確認套用時消費並隱藏輪廓草圖與路徑草圖
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  FeatureScopeMode,
  SweepFeature,
  SweepOperation,
  SweepOrientationMode,
  SweepTransitionMode,
  SketchFeature,
  HelixCurveFeature,
  SpiralCurveFeature,
  ProjectedCurveFeature,
} from '../../../types/features';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type { Vector3D } from '../../../types/math';
import type { SelectionMode } from '../../../types/viewport';
import type {
  FeatureCheckStatus,
  FeatureValidationDiagnostic,
  TransferableMeshPayload,
} from '../../../types/worker-rpc';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import { workerPool } from '../../../workers/workerPool';
import { useFeaturePreviewSession } from '../useFeaturePreviewSession';
import {
  buildFeatureScopeFields,
  getDefaultScopeMode,
} from '../components/FeatureScopeSection';

export type SelectionSlot = 'PROFILE' | 'PATH';
export type PathSourceMode =
  | 'SKETCH'
  | 'HELIX'
  | 'SPIRAL'
  | 'PROJECTED_CURVE'
  | 'EDGES';

export const SWEEP_INCOMPLETE_BADGE_LABEL = '未完成檢查（提交前會補做）';

export interface SweepDiagnosticFeedback {
  checkStatus: FeatureCheckStatus;
  failureType?: string;
  stationIndex?: number;
  pathParameter?: number;
  stationRange?: {
    startRatio: number;
    endRatio: number;
    startIndex?: number;
    endIndex?: number;
  };
  curvatureRadiusMm?: number;
  jacobianValue?: number;
  failedFaceIds: Array<string | number>;
  incompleteBadgeText: string | null;
  summary: string;
  detail: string;
  displayMessage: string | null;
  offendingEdgeRefs: TopoSubShapeRef[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFeatureCheckStatus(value: unknown): value is FeatureCheckStatus {
  return value === 'PASSED' || value === 'FAILED' || value === 'INCOMPLETE';
}

function isSweepDiagnosticObject(value: unknown): value is FeatureValidationDiagnostic {
  return (
    isRecord(value) &&
    (value.featureType === 'SWEEP' || value.featureType === 'SURFACE_SWEEP') &&
    (value.mode === 'PREVIEW' || value.mode === 'COMMIT') &&
    isFeatureCheckStatus(value.checkStatus)
  );
}

function extractSweepFaceIdsFromText(msg: string): Array<string | number> {
  const ids: Array<string | number> = [];
  const seen = new Set<string>();
  const addId = (val: string | number) => {
    const key = String(val).trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    ids.push(val);
  };
  for (const m of msg.matchAll(/(?:Face|表面|面)\s*[:#]?\s*(\d+)/gi)) {
    const num = Number(m[1]);
    if (Number.isFinite(num)) addId(num);
  }
  return ids;
}

function extractSweepNumericMetrics(msg: string): {
  stationIndex?: number;
  pathParameter?: number;
  curvatureRadiusMm?: number;
  jacobianValue?: number;
} {
  const stationMatch = msg.match(/(?:站點|station)\s*#?(\d+)/i);
  const stationIndex = stationMatch ? Number(stationMatch[1]) : undefined;

  const paramMatch = msg.match(
    /(?:路徑參數|參數\s*s|參數\s*t|\bs|\bt)\s*=\s*([0-9]+(?:\.[0-9]+)?)/i
  );
  const pathParameter = paramMatch ? Number(paramMatch[1]) : undefined;

  const radiusMatch = msg.match(
    /(?:等價)?(?:最小)?曲率半徑[^\d+-]*([0-9]+(?:\.[0-9]+)?)\s*mm|\bR\s*=\s*([0-9]+(?:\.[0-9]+)?)\s*mm/i
  );
  const radiusRaw = radiusMatch?.[1] ?? radiusMatch?.[2];
  const curvatureRadiusMm = radiusRaw !== undefined ? Number(radiusRaw) : undefined;

  const jacobianMatch = msg.match(/Jacobian\s*J\s*=\s*(-?[0-9]+(?:\.[0-9]+)?)|\bJ\s*=\s*(-?[0-9]+(?:\.[0-9]+)?)/i);
  const jacobianRaw = jacobianMatch?.[1] ?? jacobianMatch?.[2];
  const jacobianValue = jacobianRaw !== undefined ? Number(jacobianRaw) : undefined;

  return {
    ...(stationIndex !== undefined && Number.isFinite(stationIndex) ? { stationIndex } : {}),
    ...(pathParameter !== undefined && Number.isFinite(pathParameter) ? { pathParameter } : {}),
    ...(curvatureRadiusMm !== undefined && Number.isFinite(curvatureRadiusMm)
      ? { curvatureRadiusMm }
      : {}),
    ...(jacobianValue !== undefined && Number.isFinite(jacobianValue) ? { jacobianValue } : {}),
  };
}

export function extractSweepValidationDiagnostic(
  source: unknown,
  featureType: 'SWEEP' | 'SURFACE_SWEEP',
  featureId?: string,
  mode: 'PREVIEW' | 'COMMIT' = 'PREVIEW'
): FeatureValidationDiagnostic | null {
  if (!source) return null;
  if (isSweepDiagnosticObject(source)) {
    return source.featureType === featureType ? source : null;
  }
  if (isRecord(source) && isSweepDiagnosticObject(source.diagnostic)) {
    return source.diagnostic.featureType === featureType ? source.diagnostic : null;
  }

  const msg =
    typeof source === 'string'
      ? source
      : source instanceof Error
      ? source.message
      : isRecord(source) && typeof source.message === 'string'
      ? source.message
      : '';
  const trimmed = msg.trim();
  if (!trimmed) return null;

  const isIncomplete =
    /\[INCOMPLETE\]|PREVIEW_SKIPPED_GLOBAL_CHECK|未完成檢查|未完成|省略.*自交|略過.*自交/i.test(
      trimmed
    );
  const checkStatus: FeatureCheckStatus = isIncomplete ? 'INCOMPLETE' : 'FAILED';
  const metrics = extractSweepNumericMetrics(trimmed);
  const failedFaceIds = extractSweepFaceIdsFromText(trimmed);

  let failureType = 'SWEEP_EXECUTION_FAILED';
  if (isIncomplete) {
    failureType = /預覽|preview/i.test(trimmed)
      ? 'PREVIEW_SKIPPED_GLOBAL_CHECK'
      : 'SWEEP_VALIDATION_INCOMPLETE';
  } else if (/單面.*反摺|內部反摺|法向翻轉|SINGLE_FACE_FOLD/i.test(trimmed)) {
    failureType = 'SINGLE_FACE_FOLD';
  } else if (/非相鄰|非鄰接|NON_ADJACENT_SELF_INTERSECTION|穿透|最小距離接觸/i.test(trimmed)) {
    failureType = 'NON_ADJACENT_SELF_INTERSECTION';
  } else if (/尖角斜接|MITER_DEGENERATION/i.test(trimmed)) {
    failureType = 'MITER_DEGENERATION';
  } else if (/尖角反摺|SHARP_CORNER_FOLD/i.test(trimmed)) {
    failureType = 'SHARP_CORNER_FOLD';
  } else if (/曲率|Jacobian|\bJ\s*=|CURVATURE_FOLD|轉折過急|彎曲過急/i.test(trimmed)) {
    failureType = 'CURVATURE_FOLD';
  } else if (/自交|自相交/i.test(trimmed)) {
    failureType = 'NON_ADJACENT_SELF_INTERSECTION';
  } else if (/副法線|BINORMAL/i.test(trimmed)) {
    failureType = 'INVALID_BINORMAL_VECTOR';
  }

  return {
    featureId,
    featureType,
    mode,
    checkStatus,
    failureType,
    ...(metrics.stationIndex !== undefined ? { stationIndex: metrics.stationIndex } : {}),
    ...(metrics.pathParameter !== undefined ? { pathParameter: metrics.pathParameter } : {}),
    ...(failedFaceIds.length > 0 ? { failedFaceIds } : {}),
    ...(metrics.jacobianValue !== undefined
      ? { worstDeviation: 1 - metrics.jacobianValue }
      : {}),
    ...(isIncomplete ? { incompleteReason: trimmed } : {}),
    reason: trimmed,
  };
}

function matchSweepOffendingEdges(
  diag: FeatureValidationDiagnostic,
  pathEdgeRefs: TopoSubShapeRef[]
): TopoSubShapeRef[] {
  if (pathEdgeRefs.length === 0) return [];
  const ratio =
    diag.pathParameter ??
    diag.stationRange?.startRatio;
  if (ratio !== undefined && Number.isFinite(ratio)) {
    const clamped = Math.max(0, Math.min(0.999999, ratio));
    const idx = Math.min(pathEdgeRefs.length - 1, Math.floor(clamped * pathEdgeRefs.length));
    return pathEdgeRefs[idx] ? [pathEdgeRefs[idx]] : [];
  }
  if (diag.stationIndex !== undefined && Number.isFinite(diag.stationIndex)) {
    const idx = Math.max(0, Math.min(pathEdgeRefs.length - 1, Math.floor(diag.stationIndex)));
    return pathEdgeRefs[idx] ? [pathEdgeRefs[idx]] : [];
  }
  return [pathEdgeRefs[0]];
}

export function formatSweepDiagnosticFeedback(
  diag: FeatureValidationDiagnostic | null,
  context: {
    pathEdgeRefs: TopoSubShapeRef[];
  }
): SweepDiagnosticFeedback | null {
  if (!diag) return null;

  const reason = (diag.reason ?? diag.incompleteReason ?? '').trim();
  const parsedMetrics = extractSweepNumericMetrics(reason);
  const stationIndex =
    diag.stationIndex ?? diag.stationRange?.startIndex ?? parsedMetrics.stationIndex;
  const pathParameter =
    diag.pathParameter ?? diag.stationRange?.startRatio ?? parsedMetrics.pathParameter;
  const curvatureRadiusMm = parsedMetrics.curvatureRadiusMm;

  const isCurvatureFailure =
    diag.failureType === 'CURVATURE_FOLD' ||
    diag.failureType === 'SHARP_CORNER_FOLD' ||
    diag.failureType === 'MITER_DEGENERATION' ||
    diag.failureType === 'CURVATURE_OR_CORNER_PRECHECK_FAILED' ||
    /曲率|Jacobian|\bJ\s*=|尖角/i.test(reason);

  const jacobianValue =
    parsedMetrics.jacobianValue ??
    (isCurvatureFailure &&
    diag.worstDeviation !== undefined &&
    Number.isFinite(diag.worstDeviation)
      ? Number((1 - diag.worstDeviation).toFixed(3))
      : undefined);

  const failedFaceIds =
    diag.failedFaceIds && diag.failedFaceIds.length > 0
      ? [...diag.failedFaceIds]
      : extractSweepFaceIdsFromText(reason);

  const offendingEdgeRefs =
    diag.checkStatus === 'PASSED'
      ? []
      : matchSweepOffendingEdges(diag, context.pathEdgeRefs);

  if (diag.checkStatus === 'PASSED') {
    return {
      checkStatus: 'PASSED',
      failureType: diag.failureType,
      stationIndex,
      pathParameter,
      stationRange: diag.stationRange,
      curvatureRadiusMm,
      jacobianValue,
      failedFaceIds: [],
      incompleteBadgeText: null,
      summary: '掃掠曲率、單面反摺與非鄰接自交檢查均通過',
      detail: reason || '所有幾何驗證項目皆已通過。',
      displayMessage: null,
      offendingEdgeRefs: [],
    };
  }

  if (diag.checkStatus === 'INCOMPLETE') {
    const detail =
      diag.incompleteReason ??
      reason ??
      '預覽快速模式略過非鄰接區段自交與單面反摺高成本檢查，正式提交前將補做完整驗證。';
    const summary = `${SWEEP_INCOMPLETE_BADGE_LABEL}：預覽已略過高成本全域自交／單面反摺檢查，不可視為安全通過`;
    return {
      checkStatus: 'INCOMPLETE',
      failureType: diag.failureType ?? 'PREVIEW_SKIPPED_GLOBAL_CHECK',
      stationIndex,
      pathParameter,
      stationRange: diag.stationRange,
      curvatureRadiusMm,
      jacobianValue,
      failedFaceIds,
      incompleteBadgeText: SWEEP_INCOMPLETE_BADGE_LABEL,
      summary,
      detail,
      displayMessage: `【${SWEEP_INCOMPLETE_BADGE_LABEL}】${detail}`,
      offendingEdgeRefs,
    };
  }

  // FAILED
  const facePhrase =
    failedFaceIds.length > 0
      ? failedFaceIds
          .map((id) => (typeof id === 'number' ? `Face #${id}` : String(id)))
          .join('、')
      : '';
  const rangeParts: string[] = [];
  if (diag.stationRange) {
    if (
      diag.stationRange.startIndex !== undefined &&
      diag.stationRange.endIndex !== undefined
    ) {
      rangeParts.push(`站點 #${diag.stationRange.startIndex}～#${diag.stationRange.endIndex}`);
    }
    rangeParts.push(
      `路徑區段 t=${diag.stationRange.startRatio.toFixed(3)}～${diag.stationRange.endRatio.toFixed(3)}`
    );
  } else {
    if (stationIndex !== undefined) rangeParts.push(`站點 #${stationIndex}`);
    if (pathParameter !== undefined) rangeParts.push(`路徑參數 t=${pathParameter.toFixed(3)}`);
  }
  const locationPhrase = rangeParts.join('，');

  let summary = '掃掠幾何檢查失敗';
  if (isCurvatureFailure) {
    const metricBits: string[] = [];
    if (locationPhrase) metricBits.push(locationPhrase);
    if (curvatureRadiusMm !== undefined) {
      metricBits.push(`曲率半徑 R=${curvatureRadiusMm.toFixed(3)} mm`);
    }
    if (jacobianValue !== undefined) {
      metricBits.push(`Jacobian J=${jacobianValue.toFixed(3)}`);
    }
    summary = `路徑彎曲過急（${metricBits.length > 0 ? metricBits.join('、') : '曲率超限'}）`;
  } else if (
    diag.failureType === 'SINGLE_FACE_FOLD' ||
    /單面.*反摺|內部反摺|法向翻轉/i.test(reason)
  ) {
    const loc = [facePhrase ? `涉及面：${facePhrase}` : '', locationPhrase]
      .filter(Boolean)
      .join('；');
    summary = `單面反摺異常${loc ? `（${loc}）` : ''}`;
  } else if (
    diag.failureType === 'NON_ADJACENT_SELF_INTERSECTION' ||
    /非相鄰|非鄰接|自交|自相交|穿透/i.test(reason)
  ) {
    const loc = [facePhrase ? `涉及面：${facePhrase}` : '', locationPhrase]
      .filter(Boolean)
      .join('；');
    summary = `非鄰接自交異常${loc ? `（${loc}）` : ''}`;
  } else if (diag.failureType === 'INVALID_BINORMAL_VECTOR') {
    summary = '副法線向量不可為零向量';
  }

  const detail = reason || '請檢查掃掠路徑曲率半徑、轉角過渡模式或截面尺寸。';
  return {
    checkStatus: 'FAILED',
    failureType: diag.failureType,
    stationIndex,
    pathParameter,
    stationRange: diag.stationRange,
    curvatureRadiusMm,
    jacobianValue,
    failedFaceIds,
    incompleteBadgeText: null,
    summary,
    detail,
    displayMessage: `【檢查失敗 FAILED】${summary}。詳情：${detail}（已保留原截面與路徑欄位供修正）`,
    offendingEdgeRefs,
  };
}

export function useSweepController() {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedIds,
    selectedSubShapes,
    activeFeatureId,
    previewMeshPayload,
    featureErrors,
    setSelectionMode,
    setSelectedSubShapes,
    setHoveredSubShape,
    addFeature,
    updateFeature,
    removeFeature,
    consumeSketchFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find(
      (f): f is SweepFeature => f.id === editingFeatureId && f.type === 'SWEEP'
    );
  }, [editingFeatureId, document]);

  const availableSketches = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter((f): f is SketchFeature => f.type === 'SKETCH');
  }, [document]);

  const availableHelices = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter((f): f is HelixCurveFeature => f.type === 'HELIX');
  }, [document]);

  const availableSpirals = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter((f): f is SpiralCurveFeature => f.type === 'SPIRAL');
  }, [document]);

  const availableProjectedCurves = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter(
      (f): f is ProjectedCurveFeature => f.type === 'PROJECTED_CURVE'
    );
  }, [document]);

  const initialOperation: SweepOperation =
    editingFeature?.operation ??
    (activePropertyManager?.data?.operation === 'SUBTRACT' ? 'SUBTRACT' : 'ADD');

  const initialDefaults = useMemo(() => {
    if (editingFeature) {
      return {
        profileId: editingFeature.profileSketchId,
        pathId: editingFeature.pathSketchId ?? '',
        helixId: editingFeature.pathHelixId ?? '',
        spiralId: editingFeature.pathSpiralId ?? '',
        curveId: editingFeature.pathCurveFeatureId ?? '',
        pathMode: (
          editingFeature.pathHelixId
            ? 'HELIX'
            : editingFeature.pathSpiralId
            ? 'SPIRAL'
            : editingFeature.pathCurveFeatureId
            ? 'PROJECTED_CURVE'
            : editingFeature.pathEdgeRefs && editingFeature.pathEdgeRefs.length > 0
            ? 'EDGES'
            : 'SKETCH'
        ) as PathSourceMode,
      };
    }

    const baseSelectedIds = selectedIds.map((id) => id.split(':')[0]);
    const selectedSketch = availableSketches.find(
      (s) => baseSelectedIds.includes(s.id) || s.id === activeFeatureId
    );
    const selectedHelix = availableHelices.find(
      (h) => baseSelectedIds.includes(h.id) || h.id === activeFeatureId
    );
    const selectedSpiral = availableSpirals.find(
      (sp) => baseSelectedIds.includes(sp.id) || sp.id === activeFeatureId
    );
    const selectedProjCurve = availableProjectedCurves.find(
      (pc) => baseSelectedIds.includes(pc.id) || pc.id === activeFeatureId
    );

    let profileId = '';
    let pathId = '';
    const helixId = selectedHelix?.id ?? '';
    const spiralId = selectedSpiral?.id ?? '';
    const curveId = selectedProjCurve?.id ?? '';

    if (selectedSketch) {
      profileId = selectedSketch.id;
      const other = availableSketches.find((s) => s.id !== profileId);
      pathId = other?.id ?? '';
    } else if (availableSketches.length >= 2) {
      profileId = availableSketches[availableSketches.length - 2].id;
      pathId = availableSketches[availableSketches.length - 1].id;
    } else if (availableSketches.length === 1) {
      profileId = availableSketches[0].id;
    }

    const inferredMode: PathSourceMode = helixId
      ? 'HELIX'
      : spiralId
      ? 'SPIRAL'
      : curveId
      ? 'PROJECTED_CURVE'
      : 'SKETCH';

    return {
      profileId,
      pathId,
      helixId,
      spiralId,
      curveId,
      pathMode: inferredMode,
    };
  }, [
    editingFeature,
    availableSketches,
    availableHelices,
    availableSpirals,
    availableProjectedCurves,
    selectedIds,
    activeFeatureId,
  ]);

  const [operation, setOperation] = useState<SweepOperation>(initialOperation);
  const [activeSlot, setActiveSlot] = useState<SelectionSlot>('PATH');
  const [profileSketchId, setProfileSketchId] = useState<string>(initialDefaults.profileId);
  const [pathMode, setPathMode] = useState<PathSourceMode>(initialDefaults.pathMode);
  const [pathSketchId, setPathSketchId] = useState<string>(initialDefaults.pathId);
  const [pathHelixId, setPathHelixId] = useState<string>(initialDefaults.helixId);
  const [pathSpiralId, setPathSpiralId] = useState<string>(initialDefaults.spiralId);
  const [pathCurveFeatureId, setPathCurveFeatureId] = useState<string>(
    initialDefaults.curveId
  );
  const [pathEdgeRefs, setPathEdgeRefs] = useState<TopoSubShapeRef[]>(
    editingFeature?.pathEdgeRefs ? [...editingFeature.pathEdgeRefs] : []
  );
  const [orientationMode, setOrientationMode] = useState<SweepOrientationMode>(
    editingFeature?.orientationMode ??
      (initialDefaults.pathMode === 'HELIX' ||
      initialDefaults.pathMode === 'PROJECTED_CURVE'
        ? 'AUXILIARY_SPINE'
        : initialDefaults.pathMode === 'SPIRAL'
        ? 'BINORMAL'
        : 'STANDARD')
  );
  const [binormalXExpr, setBinormalXExpr] = useState<string>(
    String(editingFeature?.binormalVector?.x ?? 0)
  );
  const [binormalYExpr, setBinormalYExpr] = useState<string>(
    String(editingFeature?.binormalVector?.y ?? 1)
  );
  const [binormalZExpr, setBinormalZExpr] = useState<string>(
    String(editingFeature?.binormalVector?.z ?? 0)
  );
  const [transitionMode, setTransitionMode] = useState<SweepTransitionMode>(
    editingFeature?.transitionMode ?? 'TRANSFORMED'
  );
  const [mergeSolids, setMergeSolids] = useState<boolean>(
    editingFeature?.mergeSolids !== false
  );
  const [scopeMode, setScopeMode] = useState<FeatureScopeMode>(
    editingFeature?.scopeMode ?? getDefaultScopeMode(initialOperation === 'ADD')
  );
  const [targetSolidKeys, setTargetSolidKeys] = useState<string[]>(
    editingFeature?.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
  );
  const [validationErrorMessage, setValidationErrorMessage] = useState<string | null>(null);
  const [runtimeDiagnostic, setRuntimeDiagnostic] =
    useState<FeatureValidationDiagnostic | null>(null);

  const prevSelectionModeRef = useRef<SelectionMode>(useCadStore.getState().selectionMode);
  const lastSelectedIdsKeyRef = useRef<string>(selectedIds.join(','));
  const lastSubShapesKeyRef = useRef<string>(
    selectedSubShapes.map((s) => s.persistentId).join(',')
  );
  const pendingCommitFeatureIdRef = useRef<string | null>(null);

  // 掛載時保存原本選取模式，卸載時僅當已無活躍 PropertyManager 才安全復原 (P3-06)
  useEffect(() => {
    prevSelectionModeRef.current = useCadStore.getState().selectionMode;
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevSelectionModeRef.current);
      }
      setPreviewMeshPayload(null);
      setHoveredSubShape(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload, setHoveredSubShape]);

  // 切換至 3D 邊線路徑選取模式時自動切換視埠拾取為 EDGE
  useEffect(() => {
    if (pathMode === 'EDGES') {
      setSelectionMode('EDGE');
    }
  }, [pathMode, setSelectionMode]);

  // 編輯既有特徵時回填所有欄位
  useEffect(() => {
    if (!editingFeature) return;
    setOperation(editingFeature.operation);
    setProfileSketchId(editingFeature.profileSketchId);
    if (editingFeature.pathHelixId) {
      setPathMode('HELIX');
      setPathHelixId(editingFeature.pathHelixId);
      setPathSpiralId('');
      setPathCurveFeatureId('');
      setPathSketchId('');
      setPathEdgeRefs([]);
    } else if (editingFeature.pathSpiralId) {
      setPathMode('SPIRAL');
      setPathSpiralId(editingFeature.pathSpiralId);
      setPathHelixId('');
      setPathCurveFeatureId('');
      setPathSketchId('');
      setPathEdgeRefs([]);
    } else if (editingFeature.pathCurveFeatureId) {
      setPathMode('PROJECTED_CURVE');
      setPathCurveFeatureId(editingFeature.pathCurveFeatureId);
      setPathHelixId('');
      setPathSpiralId('');
      setPathSketchId('');
      setPathEdgeRefs([]);
    } else if (editingFeature.pathEdgeRefs && editingFeature.pathEdgeRefs.length > 0) {
      setPathMode('EDGES');
      setPathEdgeRefs([...editingFeature.pathEdgeRefs]);
      setPathSketchId(editingFeature.pathSketchId ?? '');
      setPathHelixId('');
      setPathSpiralId('');
      setPathCurveFeatureId('');
      lastSubShapesKeyRef.current = editingFeature.pathEdgeRefs
        .map((s) => s.persistentId)
        .join(',');
      setSelectedSubShapes([...editingFeature.pathEdgeRefs]);
    } else {
      setPathMode('SKETCH');
      setPathSketchId(editingFeature.pathSketchId ?? '');
      setPathHelixId('');
      setPathSpiralId('');
      setPathCurveFeatureId('');
      setPathEdgeRefs([]);
    }
    setOrientationMode(editingFeature.orientationMode ?? 'STANDARD');
    setBinormalXExpr(String(editingFeature.binormalVector?.x ?? 0));
    setBinormalYExpr(String(editingFeature.binormalVector?.y ?? 1));
    setBinormalZExpr(String(editingFeature.binormalVector?.z ?? 0));
    setTransitionMode(editingFeature.transitionMode ?? 'TRANSFORMED');
    setMergeSolids(editingFeature.mergeSolids !== false);
    setScopeMode(
      editingFeature.scopeMode ??
        getDefaultScopeMode(editingFeature.operation === 'ADD')
    );
    setTargetSolidKeys(
      editingFeature.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
    );
  }, [editingFeature, setSelectedSubShapes]);

  // 未編輯模式中切換建立類型時同步 operation
  useEffect(() => {
    if (editingFeature) return;
    const op = activePropertyManager?.data?.operation;
    if (op === 'ADD' || op === 'SUBTRACT') {
      setOperation(op);
      setScopeMode((prev) =>
        prev === 'SELECTED_BODIES' ? prev : getDefaultScopeMode(op === 'ADD')
      );
    }
  }, [editingFeature, activePropertyManager?.data?.operation]);

  // 監聽視埠/特徵樹點選草圖節點，填入當前啟用之藍色/紫色插槽
  useEffect(() => {
    const key = selectedIds.join(',');
    if (key === lastSelectedIdsKeyRef.current) return;
    lastSelectedIdsKeyRef.current = key;

    const latestRaw = selectedIds[selectedIds.length - 1];
    if (!latestRaw) return;
    const latestId = latestRaw.split(':')[0];

    const helixMatch = availableHelices.find((h) => h.id === latestId);
    if (helixMatch && activeSlot === 'PATH') {
      setPathMode('HELIX');
      setPathHelixId(helixMatch.id);
      setOrientationMode('AUXILIARY_SPINE');
      return;
    }

    const spiralMatch = availableSpirals.find((sp) => sp.id === latestId);
    if (spiralMatch && activeSlot === 'PATH') {
      setPathMode('SPIRAL');
      setPathSpiralId(spiralMatch.id);
      setOrientationMode('BINORMAL');
      return;
    }

    const curveMatch = availableProjectedCurves.find((pc) => pc.id === latestId);
    if (curveMatch && activeSlot === 'PATH') {
      setPathMode('PROJECTED_CURVE');
      setPathCurveFeatureId(curveMatch.id);
      setOrientationMode('AUXILIARY_SPINE');
      return;
    }

    const sketchMatch = availableSketches.find((s) => s.id === latestId);
    if (!sketchMatch) return;

    if (activeSlot === 'PROFILE') {
      setProfileSketchId(sketchMatch.id);
      if (pathSketchId === sketchMatch.id) {
        const alt = availableSketches.find((s) => s.id !== sketchMatch.id);
        setPathSketchId(alt?.id ?? '');
      }
    } else if (activeSlot === 'PATH' && pathMode === 'SKETCH') {
      if (sketchMatch.id !== profileSketchId) {
        setPathSketchId(sketchMatch.id);
      }
    }
  }, [
    selectedIds,
    availableSketches,
    availableHelices,
    availableSpirals,
    availableProjectedCurves,
    activeSlot,
    pathMode,
    profileSketchId,
    pathSketchId,
  ]);

  // 監聽 3D 視埠 EDGE 選取並填入紫色路徑邊線插槽
  useEffect(() => {
    if (pathMode !== 'EDGES') return;
    const key = selectedSubShapes.map((s) => s.persistentId).join(',');
    if (key === lastSubShapesKeyRef.current) return;
    lastSubShapesKeyRef.current = key;

    const edgeSelections = selectedSubShapes.filter((s) => s.subType === 'EDGE');
    const latest = edgeSelections[edgeSelections.length - 1];
    if (latest) {
      const clickedSketch = availableSketches.find(
        (s) => s.id === latest.sourceFeatureId && s.id !== profileSketchId
      );
      if (clickedSketch) {
        setPathMode('SKETCH');
        setPathSketchId(clickedSketch.id);
        setPathEdgeRefs([]);
        return;
      }
    }
    setPathEdgeRefs(edgeSelections);
  }, [pathMode, selectedSubShapes, availableSketches, profileSketchId]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const parsedBinormal = useMemo<Vector3D>(() => {
    const rx = parseMathExpression(binormalXExpr, 'mm', variableMap);
    const ry = parseMathExpression(binormalYExpr, 'mm', variableMap);
    const rz = parseMathExpression(binormalZExpr, 'mm', variableMap);
    return {
      x: rx.success ? rx.value : Number(binormalXExpr) || 0,
      y: ry.success ? ry.value : Number(binormalYExpr) || 0,
      z: rz.success ? rz.value : Number(binormalZExpr) || 0,
    };
  }, [binormalXExpr, binormalYExpr, binormalZExpr, variableMap]);

  const hasValidPath =
    pathMode === 'EDGES'
      ? pathEdgeRefs.length > 0
      : pathMode === 'HELIX'
      ? Boolean(pathHelixId)
      : pathMode === 'SPIRAL'
      ? Boolean(pathSpiralId)
      : pathMode === 'PROJECTED_CURVE'
      ? Boolean(pathCurveFeatureId)
      : Boolean(pathSketchId) && pathSketchId !== profileSketchId;

  const isBinormalValid =
    orientationMode !== 'BINORMAL' ||
    Math.hypot(parsedBinormal.x, parsedBinormal.y, parsedBinormal.z) > 1e-6;

  const storeDiagnostic = useMemo<FeatureValidationDiagnostic | null>(() => {
    const pmDataDiag = extractSweepValidationDiagnostic(
      activePropertyManager?.data?.diagnostic,
      'SWEEP',
      editingFeatureId
    );
    if (pmDataDiag) return pmDataDiag;

    if (previewMeshPayload?.previewDiagnostic?.featureType === 'SWEEP') {
      return previewMeshPayload.previewDiagnostic;
    }

    const trackedId = editingFeatureId ?? pendingCommitFeatureIdRef.current ?? undefined;
    if (trackedId && featureErrors[trackedId]) {
      return extractSweepValidationDiagnostic(
        featureErrors[trackedId],
        'SWEEP',
        trackedId,
        'COMMIT'
      );
    }
    return null;
  }, [activePropertyManager?.data?.diagnostic, previewMeshPayload, editingFeatureId, featureErrors]);

  const activeDiagnostic = runtimeDiagnostic ?? storeDiagnostic;

  const diagnosticFeedback = useMemo<SweepDiagnosticFeedback | null>(
    () =>
      formatSweepDiagnosticFeedback(activeDiagnostic, {
        pathEdgeRefs,
      }),
    [activeDiagnostic, pathEdgeRefs]
  );

  // 當診斷定位出問題路徑邊線區段時，同步觸發 3D 視埠既有高亮狀態
  useEffect(() => {
    if (
      diagnosticFeedback &&
      diagnosticFeedback.checkStatus === 'FAILED' &&
      diagnosticFeedback.offendingEdgeRefs.length > 0
    ) {
      setHoveredSubShape(diagnosticFeedback.offendingEdgeRefs[0]);
    } else if (diagnosticFeedback?.checkStatus === 'PASSED') {
      setHoveredSubShape(null);
    }
  }, [diagnosticFeedback, setHoveredSubShape]);

  const errorMessage = validationErrorMessage ?? diagnosticFeedback?.displayMessage ?? null;

  const buildSweepPayload = (id: string, name: string): SweepFeature => ({
    id,
    name,
    type: 'SWEEP',
    isVisible: true,
    isSuppressed: false,
    operation,
    profileSketchId,
    pathSketchId: pathMode === 'SKETCH' && pathSketchId ? pathSketchId : undefined,
    pathHelixId: pathMode === 'HELIX' && pathHelixId ? pathHelixId : undefined,
    pathSpiralId: pathMode === 'SPIRAL' && pathSpiralId ? pathSpiralId : undefined,
    pathCurveFeatureId:
      pathMode === 'PROJECTED_CURVE' && pathCurveFeatureId
        ? pathCurveFeatureId
        : undefined,
    pathEdgeRefs:
      pathMode === 'EDGES' && pathEdgeRefs.length > 0
        ? pathEdgeRefs.map((ref) => ({ ...ref }))
        : undefined,
    orientationMode,
    binormalVector: orientationMode === 'BINORMAL' ? { ...parsedBinormal } : undefined,
    transitionMode,
    mergeSolids: operation === 'ADD' ? mergeSolids : undefined,
    ...buildFeatureScopeFields(
      operation === 'ADD',
      operation === 'ADD' ? mergeSolids : undefined,
      scopeMode,
      targetSolidKeys
    ),
  });

  const previewSession = useFeaturePreviewSession();

  // 即時產生黃色半透明掃掠預覽網格與三態診斷回饋（統一走防抖 + 搶佔取消 + 過期結果防護）
  useEffect(() => {
    if (!document || !profileSketchId || !hasValidPath || !isBinormalValid) {
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      if (!isBinormalValid) {
        setValidationErrorMessage('BINORMAL 模式之副法線向量不可為零向量');
      } else {
        setValidationErrorMessage(null);
      }
      return;
    }

    setValidationErrorMessage(null);

    const previewId = editingFeatureId ?? `sweep-preview-${Date.now()}`;
    return previewSession.schedule(
      document,
      () => buildSweepPayload(previewId, editingFeature ? editingFeature.name : '掃掠預覽'),
      {
        debounceMs: 150,
        onResult: (payload: TransferableMeshPayload | null) => {
          if (payload) {
            // 預覽模式未明確回報 PASSED 時，不得假裝安全通過，顯式標記 INCOMPLETE（提交前補做）
            const diag: FeatureValidationDiagnostic =
              payload.previewDiagnostic?.featureType === 'SWEEP'
                ? payload.previewDiagnostic
                : {
                    featureId: previewId,
                    featureType: 'SWEEP',
                    mode: 'PREVIEW',
                    checkStatus: 'INCOMPLETE',
                    failureType: 'PREVIEW_SKIPPED_GLOBAL_CHECK',
                    incompleteReason:
                      '預覽快速模式略過非鄰接區段自交與單面反摺高成本檢查，正式提交前將補做完整驗證。',
                  };
            setRuntimeDiagnostic(diag);
            if (diag.checkStatus === 'FAILED') {
              setPreviewMeshPayload(null);
            } else {
              setPreviewMeshPayload(payload);
            }
          } else {
            setPreviewMeshPayload(null);
            setRuntimeDiagnostic({
              featureId: previewId,
              featureType: 'SWEEP',
              mode: 'PREVIEW',
              checkStatus: 'FAILED',
              failureType: 'SWEEP_EXECUTION_FAILED',
              reason:
                '無法建構掃掠預覽：路徑可能存在彎曲過急（曲率半徑過小導致自交反摺）、非鄰接自交或截面／路徑不連續。',
            });
          }
        },
        onError: (err: unknown) => {
          const diag = extractSweepValidationDiagnostic(err, 'SWEEP', previewId, 'PREVIEW');
          setRuntimeDiagnostic(
            diag ?? {
              featureId: previewId,
              featureType: 'SWEEP',
              mode: 'PREVIEW',
              checkStatus: 'FAILED',
              failureType: 'SWEEP_EXECUTION_FAILED',
              reason: err instanceof Error ? err.message : String(err),
            }
          );
          setPreviewMeshPayload(null);
        },
      }
    );
  }, [
    document,
    editingFeatureId,
    editingFeature,
    operation,
    profileSketchId,
    pathMode,
    pathSketchId,
    pathHelixId,
    pathSpiralId,
    pathCurveFeatureId,
    pathEdgeRefs,
    orientationMode,
    parsedBinormal,
    transitionMode,
    mergeSolids,
    scopeMode,
    targetSolidKeys,
    hasValidPath,
    isBinormalValid,
    previewSession,
    setPreviewMeshPayload,
  ]);

  const handleRemoveEdgeRef = (persistentId: string) => {
    const next = pathEdgeRefs.filter((e) => e.persistentId !== persistentId);
    const nextSubShapes = selectedSubShapes.filter((s) => s.persistentId !== persistentId);
    lastSubShapesKeyRef.current = nextSubShapes.map((s) => s.persistentId).join(',');
    setPathEdgeRefs(next);
    setSelectedSubShapes(nextSubShapes);
  };

  const handleClearEdgeRefs = () => {
    const nextSubShapes = selectedSubShapes.filter((s) => s.subType !== 'EDGE');
    lastSubShapesKeyRef.current = nextSubShapes.map((s) => s.persistentId).join(',');
    setPathEdgeRefs([]);
    setSelectedSubShapes(nextSubShapes);
  };

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  const handleConfirm = async () => {
    if (!document) {
      closePropertyManager();
      setSelectedSubShapes([]);
      return;
    }

    if (!profileSketchId) {
      const msg = '請先選擇一個封閉 2D 草圖作為掃掠輪廓截面';
      setValidationErrorMessage(msg);
      setStatusMessage(msg);
      return;
    }

    if (!hasValidPath) {
      const msg =
        pathMode === 'EDGES'
          ? '請在 3D 視埠點選至少一條實體邊線作為掃掠路徑'
          : pathMode === 'HELIX'
          ? '請選擇一條 3D 螺旋曲線作為掃掠路徑'
          : pathMode === 'SPIRAL'
          ? '請選擇一條平面蝸線作為掃掠路徑'
          : pathMode === 'PROJECTED_CURVE'
          ? '請選擇一條 3D 投影曲線作為掃掠路徑'
          : '請選擇與輪廓截面不同的 2D 路徑草圖';
      setValidationErrorMessage(msg);
      setStatusMessage(msg);
      return;
    }

    if (!isBinormalValid) {
      const msg = 'BINORMAL 模式之副法線向量不可為零向量';
      setValidationErrorMessage(msg);
      setStatusMessage(msg);
      return;
    }

    previewSession.beginCommit();
    setValidationErrorMessage(null);

    const prefix = operation === 'SUBTRACT' ? '掃掠除料' : '掃掠填料';
    const isExistingEdit = Boolean(editingFeatureId && editingFeature);
    let targetFeatureId: string;
    let targetFeatureName: string;

    if (editingFeatureId && editingFeature) {
      targetFeatureId = editingFeatureId;
      targetFeatureName = editingFeature.name;
      const updated = buildSweepPayload(editingFeatureId, editingFeature.name);
      updateFeature(editingFeatureId, updated);
    } else if (pendingCommitFeatureIdRef.current) {
      targetFeatureId = pendingCommitFeatureIdRef.current;
      targetFeatureName = `${prefix}`;
      const updated = buildSweepPayload(targetFeatureId, targetFeatureName);
      updateFeature(targetFeatureId, updated);
    } else {
      const activeBody =
        document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
      const sweepCount =
        (activeBody?.features.filter((f) => f.type === 'SWEEP').length ?? 0) + 1;
      const newSweep = buildSweepPayload(`sweep-${Date.now()}`, `${prefix}${sweepCount}`);
      targetFeatureId = newSweep.id;
      targetFeatureName = newSweep.name;
      pendingCommitFeatureIdRef.current = newSweep.id;
      addFeature(newSweep);
    }

    try {
      await recomputeDocument();
      const latestState = useCadStore.getState();
      let metaDiag: FeatureValidationDiagnostic | null = null;
      try {
        const cadWorker = workerPool.getCADWorker();
        if (typeof cadWorker.getLastRecomputeMetadata === 'function') {
          const meta = await cadWorker.getLastRecomputeMetadata();
          const candidate = meta?.featureDiagnostics?.[targetFeatureId];
          if (candidate && candidate.featureType === 'SWEEP') {
            metaDiag = candidate;
          }
        }
      } catch {
        // 無 Worker 環境改採 store featureErrors
      }

      const featErr = latestState.featureErrors[targetFeatureId];
      const featStatus = latestState.featureStatuses[targetFeatureId];

      if (
        (metaDiag && metaDiag.checkStatus !== 'PASSED') ||
        featErr ||
        featStatus === 'FAILED'
      ) {
        const diag =
          metaDiag ??
          extractSweepValidationDiagnostic(
            featErr ?? `掃掠「${targetFeatureName}」未通過幾何驗證`,
            'SWEEP',
            targetFeatureId,
            'COMMIT'
          );
        setRuntimeDiagnostic(diag);
        const feedback = formatSweepDiagnosticFeedback(diag, { pathEdgeRefs });
        if (feedback?.offendingEdgeRefs.length) {
          setHoveredSubShape(feedback.offendingEdgeRefs[0]);
        }
        setStatusMessage(
          feedback?.displayMessage ?? `掃掠「${targetFeatureName}」建立失敗`
        );
        // 保留面板與截面／路徑欄位供使用者調整
        previewSession.endCommit();
        return;
      }

      consumeSketchFeature(profileSketchId);
      if (pathMode === 'SKETCH' && pathSketchId) {
        consumeSketchFeature(pathSketchId);
      }
      pendingCommitFeatureIdRef.current = null;
      setRuntimeDiagnostic(null);
      setHoveredSubShape(null);
      closePropertyManager();
      setSelectedSubShapes([]);
      setStatusMessage(
        isExistingEdit
          ? `已更新掃掠特徵「${targetFeatureName}」`
          : `已建立${prefix}「${targetFeatureName}」`
      );
    } catch (err) {
      const diag = extractSweepValidationDiagnostic(
        err,
        'SWEEP',
        targetFeatureId,
        'COMMIT'
      );
      setRuntimeDiagnostic(diag);
      const feedback = formatSweepDiagnosticFeedback(diag, { pathEdgeRefs });
      if (feedback?.offendingEdgeRefs.length) {
        setHoveredSubShape(feedback.offendingEdgeRefs[0]);
      }
      setStatusMessage(
        feedback?.displayMessage ??
          `掃掠建立失敗: ${err instanceof Error ? err.message : String(err)}`
      );
      previewSession.endCommit();
    }
  };

  const handleCancel = () => {
    previewSession.cancel({ clearMesh: true, cancelWorker: true });
    setHoveredSubShape(null);
    if (pendingCommitFeatureIdRef.current) {
      removeFeature(pendingCommitFeatureIdRef.current);
      pendingCommitFeatureIdRef.current = null;
    }
    closePropertyManager();
    setSelectedSubShapes([]);
  };

  confirmRef.current = handleConfirm;
  cancelRef.current = handleCancel;

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => confirmRef.current(),
      onCancel: () => cancelRef.current(),
    });
    return () => {
      registerPropertyManagerCallbacks({});
    };
  }, [registerPropertyManagerCallbacks]);

  return {
    activePropertyManager,
    operation,
    handleConfirm,
    handleCancel,
    setOperation,
    setActiveSlot,
    activeSlot,
    availableSketches,
    profileSketchId,
    setProfileSketchId,
    pathSketchId,
    setPathSketchId,
    setPathMode,
    pathMode,
    setOrientationMode,
    setSelectionMode,
    pathHelixId,
    setPathHelixId,
    availableHelices,
    pathSpiralId,
    setPathSpiralId,
    availableSpirals,
    pathCurveFeatureId,
    setPathCurveFeatureId,
    availableProjectedCurves,
    orientationMode,
    pathEdgeRefs,
    handleClearEdgeRefs,
    handleRemoveEdgeRef,
    setBinormalXExpr,
    setBinormalYExpr,
    setBinormalZExpr,
    binormalXExpr,
    binormalYExpr,
    binormalZExpr,
    transitionMode,
    setTransitionMode,
    mergeSolids,
    setMergeSolids,
    scopeMode,
    setScopeMode,
    targetSolidKeys,
    setTargetSolidKeys,
    errorMessage,
    diagnostic: activeDiagnostic,
    diagnosticFeedback,
  };
}
