/**
 * SolidWorks 風格 3D 拔模斜度屬性面板 (DraftPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/DraftPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列 (支援 Enter / Esc 與 ConfirmationCorner 同步)
 * 2. 拔模類型切換：中性面 (NEUTRAL_PLANE) / 分模線 (PARTING_LINE) / 階梯拔模 (STEP_DRAFT)
 * 3. 拔模角度輸入框 (0.1° ~ 45°)：支援全域設計變數與 mathExpressionParser 算式求值，以及雙向對稱/非對稱第二角度 α₂
 * 4. 中性平面 / 拉模方向：支援預設基準面、自訂基準面、基準軸、實體面與直線邊，並可翻轉拉模上下判定
 * 5. 分模線定義槽位：支援視埠多選 3D 分模邊線 (EDGE) 或指定 2D 分模草圖，並可切換自動沿拉模方向分割側壁面
 * 6. 階梯台階形式切換：斜面過渡台階 (TAPERED_STEP) vs 垂直插穿台階 (PERPENDICULAR_STEP)
 * 7. 即時琥珀色半透明幾何預覽 (CADWorker.generateFeaturePreview)
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  DraftFeature,
  DraftMode,
  DraftBothSidesMode,
  StepDraftTransition,
  DatumPlaneFeature,
  DatumLineFeature,
  SketchFeature,
} from '../../../types/features';
import { TopoSubShapeRef } from '../../../types/tnp';
import {
  FeatureCheckStatus,
  FeatureValidationDiagnostic,
  TransferableMeshPayload,
} from '../../../types/worker-rpc';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import { workerPool } from '../../../workers/workerPool';

export type DraftPickMode = 'TARGET_FACES' | 'NEUTRAL_FACE' | 'PULL_REF' | 'PARTING_EDGES';

export interface DraftDiagnosticFeedback {
  checkStatus: FeatureCheckStatus;
  failureType?: string;
  failedSide?: 'UPPER' | 'LOWER' | 'BOTH';
  failedFaceIds: Array<string | number>;
  surfaceType?: string;
  badgeLabel: string;
  summary: string;
  detail: string;
  displayMessage: string | null;
  offendingFaceRefs: TopoSubShapeRef[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFeatureCheckStatus(value: unknown): value is FeatureCheckStatus {
  return value === 'PASSED' || value === 'FAILED' || value === 'INCOMPLETE';
}

function isFeatureValidationDiagnostic(value: unknown): value is FeatureValidationDiagnostic {
  return (
    isRecord(value) &&
    typeof value.featureType === 'string' &&
    (value.mode === 'PREVIEW' || value.mode === 'COMMIT') &&
    isFeatureCheckStatus(value.checkStatus)
  );
}

function extractDraftFaceIdsFromText(msg: string): Array<string | number> {
  const ids: Array<string | number> = [];
  const seen = new Set<string>();
  const addId = (val: string | number) => {
    const key = String(val).trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    ids.push(val);
  };

  const persistentMatches = msg.matchAll(/\(([^()\s]*Face[^()\s]*)\)/gi);
  for (const m of persistentMatches) {
    if (m[1]) addId(m[1]);
  }
  const expectedMatches = msg.matchAll(/([A-Za-z0-9_-]+:Face:\d+(?::(?:UPPER|LOWER)#\d+)?)/gi);
  for (const m of expectedMatches) {
    if (m[1]) addId(m[1]);
  }
  const singleMatches = msg.matchAll(/(?:Face|表面|面)\s*[:#]?\s*(\d+)/gi);
  for (const m of singleMatches) {
    const num = Number(m[1]);
    if (Number.isFinite(num)) addId(num);
  }
  const listMatch = msg.match(/faces?\s*=\s*\[([^\]]+)\]/i);
  if (listMatch) {
    for (const token of listMatch[1].split(',')) {
      const trimmed = token.trim();
      if (!trimmed) continue;
      const num = Number(trimmed);
      addId(Number.isFinite(num) ? num : trimmed);
    }
  }
  return ids;
}

function extractUnsupportedSurfaceType(msg: string): string | undefined {
  const bracketMatch = msg.match(/\[([A-Za-z0-9_]+)\/(?:FAILED|INCOMPLETE|PASSED)\]/);
  if (bracketMatch && bracketMatch[1] && bracketMatch[1] !== 'SurfaceType') {
    return bracketMatch[1];
  }
  const typeMatch = msg.match(
    /\b(BSplineSurface|BezierSurface|SurfaceOfRevolution|SurfaceOfExtrusion|OffsetSurface|Torus|Sphere|OtherSurface|Unknown)\b/i
  );
  return typeMatch?.[1];
}

export function extractDraftValidationDiagnostic(
  source: unknown,
  featureId?: string,
  mode: 'PREVIEW' | 'COMMIT' = 'PREVIEW'
): FeatureValidationDiagnostic | null {
  if (!source) return null;
  if (isFeatureValidationDiagnostic(source)) {
    return source.featureType === 'DRAFT' ? source : null;
  }
  if (isRecord(source) && isFeatureValidationDiagnostic(source.diagnostic)) {
    return source.diagnostic.featureType === 'DRAFT' ? source.diagnostic : null;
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

  const isIncomplete = /\[(?:[A-Za-z0-9_]+\/)?INCOMPLETE\]|INCOMPLETE|未完成/i.test(trimmed);
  const checkStatus: FeatureCheckStatus = isIncomplete ? 'INCOMPLETE' : 'FAILED';

  const hasUpper = /\[UPPER\]|\(UPPER\)|上側|第一側/i.test(trimmed);
  const hasLower = /\[LOWER\]|\(LOWER\)|下側|第二側|angle2/i.test(trimmed);
  const failedSide: 'UPPER' | 'LOWER' | 'BOTH' | undefined =
    hasUpper && hasLower
      ? 'BOTH'
      : hasUpper
      ? 'UPPER'
      : hasLower
      ? 'LOWER'
      : /雙側|both\s*sides/i.test(trimmed)
      ? 'BOTH'
      : undefined;

  const failedFaceIds = extractDraftFaceIdsFromText(trimmed);

  let failureType = 'DRAFT_EXECUTION_FAILED';
  if (isIncomplete) {
    failureType = 'DRAFT_SURFACE_CHECK_INCOMPLETE';
  } else if (
    /缺漏|遺失|漏拔|缺少.*目標面|未命中.*目標|找不到.*側|missing.*side|原子提交失敗/i.test(trimmed)
  ) {
    failureType = 'MISSING_DRAFT_SIDE_FACES';
  } else if (
    /SurfaceType\/FAILED|不支援|非平面|非圓柱|自由曲面|BSplineSurface|BezierSurface|Torus|Sphere/i.test(
      trimmed
    )
  ) {
    failureType = 'UNSUPPORTED_DRAFT_SURFACE';
  } else if (
    /平行於拉拔|平行.*拉模|法向反轉|雙向折疊|與拉拔方向衝突|與拉模方向衝突|奇異點|法向.*退化|拉拔方向|pull/i.test(
      trimmed
    )
  ) {
    failureType = 'PULL_DIRECTION_CONFLICT';
  } else if (/角度|angle/i.test(trimmed)) {
    failureType = 'INVALID_DRAFT_ANGLE';
  } else if (/分模線|分模|parting/i.test(trimmed)) {
    failureType = 'INVALID_PARTING_LINE';
  }

  return {
    featureId,
    featureType: 'DRAFT',
    mode,
    checkStatus,
    failureType,
    ...(failedSide ? { failedSide } : {}),
    ...(failedFaceIds.length > 0 ? { failedFaceIds } : {}),
    ...(isIncomplete ? { incompleteReason: trimmed } : {}),
    reason: trimmed,
  };
}

function matchDraftOffendingFaceRefs(
  failedFaceIds: Array<string | number>,
  candidates: TopoSubShapeRef[]
): TopoSubShapeRef[] {
  if (failedFaceIds.length === 0 || candidates.length === 0) return [];
  const matched: TopoSubShapeRef[] = [];
  const seen = new Set<string>();
  for (const id of failedFaceIds) {
    const idStr = String(id).trim();
    const numericMatch = idStr.match(/(?:Face:|#)?(\d+)$/i);
    const idNum =
      typeof id === 'number'
        ? id
        : numericMatch
        ? Number(numericMatch[1])
        : Number.NaN;
    for (const ref of candidates) {
      if (seen.has(ref.persistentId)) continue;
      const isMatch =
        ref.persistentId === idStr ||
        idStr.startsWith(`${ref.persistentId}:`) ||
        (Number.isFinite(idNum) && ref.localIndex === idNum);
      if (isMatch) {
        seen.add(ref.persistentId);
        matched.push(ref);
      }
    }
  }
  return matched;
}

function formatDraftSideLabel(side: 'UPPER' | 'LOWER' | 'BOTH'): string {
  if (side === 'UPPER') return '第一側 (UPPER)';
  if (side === 'LOWER') return '第二側 (LOWER)';
  return '雙側（第一側與第二側）';
}

export function formatDraftDiagnosticFeedback(
  diag: FeatureValidationDiagnostic | null,
  context: {
    targetFaces: TopoSubShapeRef[];
    neutralFaceRef: TopoSubShapeRef | null;
    pullSubShapeRef: TopoSubShapeRef | null;
  }
): DraftDiagnosticFeedback | null {
  if (!diag) return null;

  const reason = (diag.reason ?? diag.incompleteReason ?? '').trim();
  const failedFaceIds = diag.failedFaceIds ? [...diag.failedFaceIds] : [];
  const surfaceType = extractUnsupportedSurfaceType(reason);
  const candidateFaces: TopoSubShapeRef[] = [
    ...context.targetFaces,
    ...(context.neutralFaceRef ? [context.neutralFaceRef] : []),
    ...(context.pullSubShapeRef && context.pullSubShapeRef.subType === 'FACE'
      ? [context.pullSubShapeRef]
      : []),
  ];
  const offendingFaceRefs = matchDraftOffendingFaceRefs(failedFaceIds, candidateFaces);

  const faceLabels =
    offendingFaceRefs.length > 0
      ? offendingFaceRefs.map((f) => `表面 #${f.localIndex} (${f.persistentId})`)
      : failedFaceIds.map((id) => (typeof id === 'number' ? `表面 #${id}` : `表面 (${id})`));
  const facePhrase = faceLabels.length > 0 ? faceLabels.join('、') : '';

  if (diag.checkStatus === 'PASSED') {
    return {
      checkStatus: 'PASSED',
      failureType: diag.failureType,
      failedSide: diag.failedSide,
      failedFaceIds,
      surfaceType,
      badgeLabel: '檢查通過 (PASSED)',
      summary: '拔模幾何與曲面可拔模性驗證通過',
      detail: reason || '所有目標拔模面已通過驗證。',
      displayMessage: null,
      offendingFaceRefs: [],
    };
  }

  if (diag.checkStatus === 'INCOMPLETE') {
    const detail =
      diag.incompleteReason ??
      reason ??
      '拔模曲面可拔模性檢查未完成，系統不會假設此幾何安全，提交前將補做完整驗證。';
    const summary = facePhrase
      ? `未完成檢查（提交前會補做）：${facePhrase} 尚未完成可拔模性探測`
      : '未完成檢查（提交前會補做）：拔模幾何驗證未完成';
    return {
      checkStatus: 'INCOMPLETE',
      failureType: diag.failureType ?? 'DRAFT_SURFACE_CHECK_INCOMPLETE',
      failedSide: diag.failedSide,
      failedFaceIds,
      surfaceType,
      badgeLabel: '未完成檢查（提交前會補做）',
      summary,
      detail,
      displayMessage: `【未完成檢查（提交前會補做）】${summary}。${detail}（已保留原角度與選取欄位）`,
      offendingFaceRefs,
    };
  }

  // FAILED
  let summary = '拔模幾何檢查失敗';
  if (
    diag.failureType === 'MISSING_DRAFT_SIDE_FACES' ||
    (diag.failedSide && /缺漏|遺失|漏拔|未命中|回滾|missing/i.test(reason))
  ) {
    const sideText = diag.failedSide ? formatDraftSideLabel(diag.failedSide) : '目標側';
    summary = `${sideText}漏拔${facePhrase ? `（影響面：${facePhrase}）` : ''}，已整體回滾禁止單側提交`;
  } else if (diag.failureType === 'UNSUPPORTED_DRAFT_SURFACE') {
    const typeText = surfaceType ? `${surfaceType} 不支援曲面` : '不支援之自由曲面';
    summary = `${facePhrase || '所選表面'}屬於${typeText}（目前僅支援解析 Plane / Cylinder / Cone）`;
  } else if (
    diag.failureType === 'PULL_DIRECTION_CONFLICT' ||
    diag.failureType === 'INVALID_PULL_DIRECTION'
  ) {
    summary = `${facePhrase || '所選表面'}與拉拔方向衝突（法向平行、退化或反轉折疊）`;
  } else if (diag.failureType === 'INVALID_PARTING_LINE') {
    summary = '分模線未有效切穿目標側壁或分模邊線無效';
  } else if (diag.failureType === 'INVALID_DRAFT_ANGLE') {
    summary = '拔模角度超出有效範圍或造成相鄰面自交';
  } else if (diag.failedSide) {
    summary = `${formatDraftSideLabel(diag.failedSide)}拔模驗證失敗${facePhrase ? `（${facePhrase}）` : ''}`;
  } else if (facePhrase) {
    summary = `${facePhrase}無法套用拔模斜度`;
  }

  const detail = reason || '請檢查拔模角度、拉拔方向與目標表面類型。';
  return {
    checkStatus: 'FAILED',
    failureType: diag.failureType,
    failedSide: diag.failedSide,
    failedFaceIds,
    surfaceType,
    badgeLabel: '檢查失敗 (FAILED)',
    summary,
    detail,
    displayMessage: `【檢查失敗 FAILED】${summary}。詳情：${detail}（已保留原角度與選取欄位供修正）`,
    offendingFaceRefs,
  };
}

export function areSubShapeRefsEqual(
  a: TopoSubShapeRef[],
  b: TopoSubShapeRef[]
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (item, idx) =>
        item.persistentId === b[idx]?.persistentId &&
        item.subType === b[idx]?.subType
    )
  );
}

export function useDraftController(options?: {
  previewTimerRef?: React.MutableRefObject<number | null>;
  clearPendingPreview?: () => void;
}) {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedSubShapes,
    previewMeshPayload,
    featureErrors,
    setSelectionMode,
    setSelectedSubShapes,
    setHoveredSubShape,
    addFeature,
    updateFeature,
    removeFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find(
      (f): f is DraftFeature => f.id === editingFeatureId && f.type === 'DRAFT'
    );
  }, [editingFeatureId, document]);

  const activeBodyFeatures = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features ?? [];
  }, [document]);

  const customDatumPlanes = useMemo(() => {
    return activeBodyFeatures.filter(
      (f): f is DatumPlaneFeature =>
        f.type === 'DATUM_PLANE' &&
        !f.isSuppressed &&
        f.id !== 'plane-front' &&
        f.id !== 'plane-top' &&
        f.id !== 'plane-right'
    );
  }, [activeBodyFeatures]);

  const datumLines = useMemo(() => {
    return activeBodyFeatures.filter(
      (f): f is DatumLineFeature => f.type === 'DATUM_LINE' && !f.isSuppressed
    );
  }, [activeBodyFeatures]);

  const availableSketches = useMemo(() => {
    return activeBodyFeatures.filter(
      (f): f is SketchFeature => f.type === 'SKETCH' && !f.isSuppressed
    );
  }, [activeBodyFeatures]);

  const [draftMode, setDraftMode] = useState<DraftMode>(
    () => editingFeature?.draftMode ?? 'NEUTRAL_PLANE'
  );
  const [angleExpr, setAngleExpr] = useState<string>(() =>
    editingFeature ? String(editingFeature.angle) : '5'
  );
  const [angle2Expr, setAngle2Expr] = useState<string>(() =>
    editingFeature ? String(editingFeature.angle2 ?? editingFeature.angle) : '5'
  );
  const [isReversed, setIsReversed] = useState<boolean>(() =>
    Boolean(editingFeature?.isReversed)
  );
  const [reversePull, setReversePull] = useState<boolean>(() =>
    Boolean(editingFeature?.reversePull)
  );
  const [neutralPlanePreset, setNeutralPlanePreset] = useState<string>(() =>
    typeof editingFeature?.neutralPlaneRef === 'string'
      ? editingFeature.neutralPlaneRef
      : 'plane-front'
  );
  const [neutralFaceRef, setNeutralFaceRef] = useState<TopoSubShapeRef | null>(() =>
    editingFeature?.neutralPlaneRef && typeof editingFeature.neutralPlaneRef !== 'string'
      ? editingFeature.neutralPlaneRef
      : null
  );
  const [pullDirectionPreset, setPullDirectionPreset] = useState<string>(() =>
    typeof editingFeature?.pullDirectionRef === 'string'
      ? editingFeature.pullDirectionRef
      : 'AUTO'
  );
  const [pullSubShapeRef, setPullSubShapeRef] = useState<TopoSubShapeRef | null>(() =>
    editingFeature?.pullDirectionRef && typeof editingFeature.pullDirectionRef !== 'string'
      ? editingFeature.pullDirectionRef
      : null
  );
  const [targetFaces, setTargetFaces] = useState<TopoSubShapeRef[]>(() =>
    editingFeature?.targetFaces
      ? [...editingFeature.targetFaces]
      : selectedSubShapes.filter((s) => s.subType === 'FACE')
  );
  const [partingEdges, setPartingEdges] = useState<TopoSubShapeRef[]>(() =>
    editingFeature?.partingEdges
      ? [...editingFeature.partingEdges]
      : selectedSubShapes.filter((s) => s.subType === 'EDGE')
  );
  const [partingSketchId, setPartingSketchId] = useState<string>(
    () => editingFeature?.partingSketchId ?? ''
  );
  const [allowFaceSplit, setAllowFaceSplit] = useState<boolean>(
    () => editingFeature?.allowFaceSplit !== false
  );
  const [bothSidesMode, setBothSidesMode] = useState<DraftBothSidesMode>(
    () => editingFeature?.bothSidesMode ?? 'SINGLE_SIDE'
  );
  const [stepTransition, setStepTransition] = useState<StepDraftTransition>(
    () => editingFeature?.stepTransition ?? 'TAPERED_STEP'
  );
  const [pickMode, setPickMode] = useState<DraftPickMode>('TARGET_FACES');
  const [validationErrorMessage, setValidationErrorMessage] = useState<string | null>(null);
  const [runtimeDiagnostic, setRuntimeDiagnostic] =
    useState<FeatureValidationDiagnostic | null>(null);

  const lastHandledSubCountRef = useRef<number>(selectedSubShapes.length);
  const targetFacesRef = useRef<TopoSubShapeRef[]>(targetFaces);
  targetFacesRef.current = targetFaces;
  const pendingCommitFeatureIdRef = useRef<string | null>(null);

  // 編輯既有特徵時回填參數
  useEffect(() => {
    if (editingFeature) {
      setDraftMode(editingFeature.draftMode ?? 'NEUTRAL_PLANE');
      setAngleExpr(String(editingFeature.angle));
      setAngle2Expr(String(editingFeature.angle2 ?? editingFeature.angle));
      setIsReversed(Boolean(editingFeature.isReversed));
      setReversePull(Boolean(editingFeature.reversePull));
      setTargetFaces([...(editingFeature.targetFaces ?? [])]);
      setPartingEdges([...(editingFeature.partingEdges ?? [])]);
      setPartingSketchId(editingFeature.partingSketchId ?? '');
      setAllowFaceSplit(editingFeature.allowFaceSplit !== false);
      setBothSidesMode(editingFeature.bothSidesMode ?? 'SINGLE_SIDE');
      setStepTransition(editingFeature.stepTransition ?? 'TAPERED_STEP');

      if (typeof editingFeature.neutralPlaneRef === 'string') {
        setNeutralPlanePreset(editingFeature.neutralPlaneRef);
        setNeutralFaceRef(null);
      } else if (editingFeature.neutralPlaneRef) {
        setNeutralFaceRef(editingFeature.neutralPlaneRef);
      }
      if (!editingFeature.pullDirectionRef) {
        setPullDirectionPreset('AUTO');
        setPullSubShapeRef(null);
      } else if (typeof editingFeature.pullDirectionRef === 'string') {
        setPullDirectionPreset(editingFeature.pullDirectionRef);
        setPullSubShapeRef(null);
      } else {
        setPullSubShapeRef(editingFeature.pullDirectionRef);
      }
    }
  }, [editingFeature]);

  // 切換至 FACE 選取模式，卸載時安全復原
  useEffect(() => {
    const prevMode = useCadStore.getState().selectionMode;
    setSelectionMode('FACE');
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevMode);
      }
      clearPendingPreview();
      setPreviewMeshPayload(null);
      setHoveredSubShape(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload, setHoveredSubShape]);

  // 依據當前拾取欄位同步視埠點選之子圖元
  useEffect(() => {
    if (selectedSubShapes.length === 0) {
      lastHandledSubCountRef.current = 0;
      return;
    }

    if (pickMode === 'TARGET_FACES') {
      const faces = selectedSubShapes.filter((s) => s.subType === 'FACE');
      if (faces.length > 0) {
        setTargetFaces((prev) => (areSubShapeRefsEqual(prev, faces) ? prev : faces));
      }
      lastHandledSubCountRef.current = selectedSubShapes.length;
      return;
    }

    if (pickMode === 'PARTING_EDGES') {
      const edges = selectedSubShapes.filter((s) => s.subType === 'EDGE');
      if (edges.length > 0) {
        setPartingEdges((prev) => (areSubShapeRefsEqual(prev, edges) ? prev : edges));
      }
      lastHandledSubCountRef.current = selectedSubShapes.length;
      return;
    }

    const latest = selectedSubShapes[selectedSubShapes.length - 1];
    if (!latest) return;

    if (pickMode === 'NEUTRAL_FACE' && latest.subType === 'FACE') {
      setNeutralFaceRef(latest);
      setPickMode('TARGET_FACES');
      setSelectionMode('FACE');
      setSelectedSubShapes(targetFacesRef.current);
    } else if (pickMode === 'PULL_REF') {
      setPullSubShapeRef(latest);
      setPickMode('TARGET_FACES');
      setSelectionMode('FACE');
      setSelectedSubShapes(targetFacesRef.current);
    }
    lastHandledSubCountRef.current = selectedSubShapes.length;
  }, [selectedSubShapes, pickMode, setSelectionMode, setSelectedSubShapes]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const parsedAngle = useMemo(() => {
    const res = parseMathExpression(angleExpr, 'deg', variableMap);
    return res.success ? res.value : 0;
  }, [angleExpr, variableMap]);

  const parsedAngle2 = useMemo(() => {
    const res = parseMathExpression(angle2Expr, 'deg', variableMap);
    return res.success ? res.value : 0;
  }, [angle2Expr, variableMap]);

  const effectiveNeutralPlaneRef: string | TopoSubShapeRef = useMemo(() => {
    return neutralFaceRef ?? neutralPlanePreset;
  }, [neutralFaceRef, neutralPlanePreset]);

  const effectivePullDirectionRef: string | TopoSubShapeRef | undefined = useMemo(() => {
    if (pullSubShapeRef) return pullSubShapeRef;
    if (pullDirectionPreset === 'AUTO') return undefined;
    return pullDirectionPreset;
  }, [pullSubShapeRef, pullDirectionPreset]);

  const storeDiagnostic = useMemo<FeatureValidationDiagnostic | null>(() => {
    const pmDataDiag = extractDraftValidationDiagnostic(
      activePropertyManager?.data?.diagnostic,
      editingFeatureId
    );
    if (pmDataDiag) return pmDataDiag;

    if (previewMeshPayload?.previewDiagnostic?.featureType === 'DRAFT') {
      return previewMeshPayload.previewDiagnostic;
    }

    const trackedId = editingFeatureId ?? pendingCommitFeatureIdRef.current ?? undefined;
    if (trackedId && featureErrors[trackedId]) {
      return extractDraftValidationDiagnostic(featureErrors[trackedId], trackedId, 'COMMIT');
    }
    return null;
  }, [activePropertyManager?.data?.diagnostic, previewMeshPayload, editingFeatureId, featureErrors]);

  const activeDiagnostic = runtimeDiagnostic ?? storeDiagnostic;

  const diagnosticFeedback = useMemo<DraftDiagnosticFeedback | null>(
    () =>
      formatDraftDiagnosticFeedback(activeDiagnostic, {
        targetFaces,
        neutralFaceRef,
        pullSubShapeRef,
      }),
    [activeDiagnostic, targetFaces, neutralFaceRef, pullSubShapeRef]
  );

  // 當診斷標示出問題表面時，觸發 3D 視埠既有高亮狀態而不清空使用者原選取清單
  useEffect(() => {
    if (
      diagnosticFeedback &&
      diagnosticFeedback.checkStatus !== 'PASSED' &&
      diagnosticFeedback.offendingFaceRefs.length > 0
    ) {
      setHoveredSubShape(diagnosticFeedback.offendingFaceRefs[0]);
    } else if (diagnosticFeedback?.checkStatus === 'PASSED') {
      setHoveredSubShape(null);
    }
  }, [diagnosticFeedback, setHoveredSubShape]);

  const errorMessage = validationErrorMessage ?? diagnosticFeedback?.displayMessage ?? null;

  const switchPickSlot = (nextMode: DraftPickMode) => {
    if (nextMode === pickMode) {
      setPickMode('TARGET_FACES');
      setSelectionMode('FACE');
      setSelectedSubShapes(targetFaces);
      return;
    }
    setPickMode(nextMode);
    if (nextMode === 'PARTING_EDGES') {
      setSelectionMode('EDGE');
      setSelectedSubShapes(partingEdges);
    } else if (nextMode === 'PULL_REF') {
      setSelectionMode('EDGE');
    } else {
      setSelectionMode('FACE');
      if (nextMode === 'TARGET_FACES') {
        setSelectedSubShapes(targetFaces);
      }
    }
  };

  const handleRemoveTargetFace = (persistentId: string) => {
    const next = targetFaces.filter((f) => f.persistentId !== persistentId);
    setTargetFaces(next);
    if (pickMode === 'TARGET_FACES') {
      setSelectedSubShapes(next);
    }
  };

  const handleClearTargetFaces = () => {
    setTargetFaces([]);
    if (pickMode === 'TARGET_FACES') {
      setSelectedSubShapes([]);
    }
  };

  const handleRemovePartingEdge = (persistentId: string) => {
    const next = partingEdges.filter((e) => e.persistentId !== persistentId);
    setPartingEdges(next);
    if (pickMode === 'PARTING_EDGES') {
      setSelectedSubShapes(next);
    }
  };

  const handleClearPartingEdges = () => {
    setPartingEdges([]);
    if (pickMode === 'PARTING_EDGES') {
      setSelectedSubShapes([]);
    }
  };

  const previewTokenRef = useRef(0);
  const localPreviewTimerRef = useRef<number | null>(null);
  const previewTimerRef = options?.previewTimerRef ?? localPreviewTimerRef;
  const isPartingOrStep = draftMode === 'PARTING_LINE' || draftMode === 'STEP_DRAFT';
  const hasPartingSource = Boolean(partingSketchId) || partingEdges.length > 0;

  const clearPendingPreview = options?.clearPendingPreview ?? (() => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
  });

  // 即時更新黃色半透明預覽與三態診斷回饋
  useEffect(() => {
    const ready =
      draftMode === 'NEUTRAL_PLANE' ? targetFaces.length > 0 : hasPartingSource;
    const validAngle2 =
      !isPartingOrStep ||
      bothSidesMode !== 'ASYMMETRIC' ||
      (parsedAngle2 >= 0.1 && parsedAngle2 <= 45);

    if (
      !document ||
      !ready ||
      parsedAngle < 0.1 ||
      parsedAngle > 45 ||
      !validAngle2
    ) {
      clearPendingPreview();
      setPreviewMeshPayload(null);
      if (parsedAngle !== 0 && (parsedAngle < 0.1 || parsedAngle > 45)) {
        setValidationErrorMessage('拔模角度必須介於 0.1° ~ 45° 之間（已保留原輸入值）');
      } else if (
        isPartingOrStep &&
        bothSidesMode === 'ASYMMETRIC' &&
        parsedAngle2 !== 0 &&
        (parsedAngle2 < 0.1 || parsedAngle2 > 45)
      ) {
        setValidationErrorMessage('第二側拔模角度必須介於 0.1° ~ 45° 之間（已保留原輸入值）');
      } else {
        setValidationErrorMessage(null);
      }
      return;
    }

    setValidationErrorMessage(null);

    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    let cancelled = false;
    const currentToken = ++previewTokenRef.current;

    const timer = window.setTimeout(() => {
      previewTimerRef.current = null;
      if (cancelled) return;
      const tempDraft: DraftFeature = {
        id: editingFeatureId ?? `draft-preview-${Date.now()}`,
        name: editingFeature ? editingFeature.name : '拔模預覽',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces,
        neutralPlaneRef: effectiveNeutralPlaneRef,
        pullDirectionRef: effectivePullDirectionRef,
        angle: parsedAngle,
        isReversed,
        draftMode,
        partingEdges: isPartingOrStep ? partingEdges : undefined,
        partingSketchId: isPartingOrStep && partingSketchId ? partingSketchId : undefined,
        allowFaceSplit: isPartingOrStep ? allowFaceSplit : undefined,
        bothSidesMode: isPartingOrStep ? bothSidesMode : undefined,
        angle2: isPartingOrStep && bothSidesMode === 'ASYMMETRIC' ? parsedAngle2 : undefined,
        reversePull: isPartingOrStep ? reversePull : undefined,
        stepTransition: draftMode === 'STEP_DRAFT' ? stepTransition : undefined,
      };

      workerPool
        .getCADWorker()
        .generateFeaturePreview(document, tempDraft)
        .then((payload: TransferableMeshPayload | null) => {
          if (cancelled || previewTokenRef.current !== currentToken) return;
          if (payload) {
            const payloadDiag =
              payload.previewDiagnostic?.featureType === 'DRAFT'
                ? payload.previewDiagnostic
                : {
                    featureId: tempDraft.id,
                    featureType: 'DRAFT' as const,
                    mode: 'PREVIEW' as const,
                    checkStatus: 'PASSED' as const,
                  };
            setRuntimeDiagnostic(payloadDiag);
            if (payloadDiag.checkStatus === 'FAILED') {
              setPreviewMeshPayload(null);
            } else {
              setPreviewMeshPayload(payload);
            }
          } else {
            setPreviewMeshPayload(null);
            const fallbackDiag: FeatureValidationDiagnostic = {
              featureId: tempDraft.id,
              featureType: 'DRAFT',
              mode: 'PREVIEW',
              checkStatus: 'FAILED',
              failureType: isPartingOrStep ? 'INVALID_PARTING_LINE' : 'PULL_DIRECTION_CONFLICT',
              failedFaceIds: targetFaces.map((f) => f.persistentId),
              reason: isPartingOrStep
                ? '分模線未能有效切穿側壁，或第一側／第二側目標面與拉拔方向衝突導致拔模預覽無法建構。'
                : '所選拔模表面可能平行於拉拔方向、屬於不支援自由曲面或拔模角度造成相鄰面自交。',
            };
            setRuntimeDiagnostic(fallbackDiag);
          }
        })
        .catch((err: unknown) => {
          if (cancelled || previewTokenRef.current !== currentToken) return;
          const diag = extractDraftValidationDiagnostic(err, tempDraft.id, 'PREVIEW');
          setRuntimeDiagnostic(
            diag ?? {
              featureId: tempDraft.id,
              featureType: 'DRAFT',
              mode: 'PREVIEW',
              checkStatus: 'FAILED',
              failureType: 'DRAFT_EXECUTION_FAILED',
              reason: err instanceof Error ? err.message : String(err),
            }
          );
          setPreviewMeshPayload(null);
        });
    }, 150);
    previewTimerRef.current = timer;

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (previewTimerRef.current === timer) {
        previewTimerRef.current = null;
      }
    };
  }, [
    document,
    draftMode,
    isPartingOrStep,
    hasPartingSource,
    targetFaces,
    partingEdges,
    partingSketchId,
    allowFaceSplit,
    bothSidesMode,
    stepTransition,
    reversePull,
    effectiveNeutralPlaneRef,
    effectivePullDirectionRef,
    parsedAngle,
    parsedAngle2,
    isReversed,
    editingFeatureId,
    editingFeature,
    setPreviewMeshPayload,
  ]);

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  const handleConfirm = async () => {
    if (!document) return;
    if (draftMode === 'NEUTRAL_PLANE' && targetFaces.length === 0) {
      const msg = '請先在視埠中點選至少一個欲施加拔模斜度的側面';
      setValidationErrorMessage(msg);
      setStatusMessage(msg);
      return;
    }
    if (isPartingOrStep && !hasPartingSource) {
      const msg = '分模線／階梯拔模請先選擇 2D 分模草圖或於視埠點選 3D 分模邊線';
      setValidationErrorMessage(msg);
      setStatusMessage(msg);
      return;
    }
    if (parsedAngle < 0.1 || parsedAngle > 45) {
      const msg = '拔模角度必須介於 0.1° 至 45° 之間';
      setValidationErrorMessage(msg);
      setStatusMessage(msg);
      return;
    }
    if (
      isPartingOrStep &&
      bothSidesMode === 'ASYMMETRIC' &&
      (parsedAngle2 < 0.1 || parsedAngle2 > 45)
    ) {
      const msg = '第二側拔模角度必須介於 0.1° 至 45° 之間';
      setValidationErrorMessage(msg);
      setStatusMessage(msg);
      return;
    }

    clearPendingPreview();
    setPreviewMeshPayload(null);
    setValidationErrorMessage(null);

    const draftPayload: Partial<DraftFeature> = {
      targetFaces,
      neutralPlaneRef: effectiveNeutralPlaneRef,
      pullDirectionRef: effectivePullDirectionRef,
      angle: parsedAngle,
      isReversed,
      draftMode,
      partingEdges: isPartingOrStep ? partingEdges : undefined,
      partingSketchId: isPartingOrStep && partingSketchId ? partingSketchId : undefined,
      allowFaceSplit: isPartingOrStep ? allowFaceSplit : undefined,
      bothSidesMode: isPartingOrStep ? bothSidesMode : undefined,
      angle2: isPartingOrStep && bothSidesMode === 'ASYMMETRIC' ? parsedAngle2 : undefined,
      reversePull: isPartingOrStep ? reversePull : undefined,
      stepTransition: draftMode === 'STEP_DRAFT' ? stepTransition : undefined,
    };

    let targetFeatureId: string;
    let targetFeatureName: string;
    const isExistingEdit = Boolean(editingFeatureId && editingFeature);

    if (editingFeatureId && editingFeature) {
      targetFeatureId = editingFeatureId;
      targetFeatureName = editingFeature.name;
      updateFeature(editingFeatureId, draftPayload);
    } else if (pendingCommitFeatureIdRef.current) {
      targetFeatureId = pendingCommitFeatureIdRef.current;
      targetFeatureName = '拔模';
      updateFeature(targetFeatureId, draftPayload);
    } else {
      const activeBody =
        document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
      const draftCount = activeBody
        ? activeBody.features.filter((f) => f.type === 'DRAFT').length + 1
        : 1;
      const newDraft: DraftFeature = {
        id: `draft-${Date.now()}`,
        name: `拔模${draftCount}`,
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces,
        neutralPlaneRef: effectiveNeutralPlaneRef,
        pullDirectionRef: effectivePullDirectionRef,
        angle: parsedAngle,
        isReversed,
        draftMode,
        partingEdges: isPartingOrStep ? partingEdges : undefined,
        partingSketchId: isPartingOrStep && partingSketchId ? partingSketchId : undefined,
        allowFaceSplit: isPartingOrStep ? allowFaceSplit : undefined,
        bothSidesMode: isPartingOrStep ? bothSidesMode : undefined,
        angle2: isPartingOrStep && bothSidesMode === 'ASYMMETRIC' ? parsedAngle2 : undefined,
        reversePull: isPartingOrStep ? reversePull : undefined,
        stepTransition: draftMode === 'STEP_DRAFT' ? stepTransition : undefined,
      };
      targetFeatureId = newDraft.id;
      targetFeatureName = newDraft.name;
      pendingCommitFeatureIdRef.current = newDraft.id;
      addFeature(newDraft);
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
          if (candidate && candidate.featureType === 'DRAFT') {
            metaDiag = candidate;
          }
        }
      } catch {
        // Worker 尚未初始化或測試環境無 Worker 時改採 store featureErrors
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
          extractDraftValidationDiagnostic(
            featErr ?? `拔模「${targetFeatureName}」重算未通過幾何驗證`,
            targetFeatureId,
            'COMMIT'
          );
        setRuntimeDiagnostic(diag);
        const feedback = formatDraftDiagnosticFeedback(diag, {
          targetFaces,
          neutralFaceRef,
          pullSubShapeRef,
        });
        if (feedback?.offendingFaceRefs.length) {
          setHoveredSubShape(feedback.offendingFaceRefs[0]);
        }
        setStatusMessage(
          feedback?.displayMessage ?? `3D 拔模「${targetFeatureName}」建立失敗`
        );
        // 保留面板與所有原角度／選取欄位供使用者修正
        return;
      }

      pendingCommitFeatureIdRef.current = null;
      setRuntimeDiagnostic(null);
      setHoveredSubShape(null);
      closePropertyManager();
      setSelectedSubShapes([]);
      setStatusMessage(
        isExistingEdit
          ? `已更新拔模特徵「${targetFeatureName}」 (${parsedAngle}°)`
          : `已套用 3D 拔模斜度 (${parsedAngle}°)`
      );
    } catch (err) {
      const diag = extractDraftValidationDiagnostic(err, targetFeatureId, 'COMMIT');
      setRuntimeDiagnostic(diag);
      const feedback = formatDraftDiagnosticFeedback(diag, {
        targetFaces,
        neutralFaceRef,
        pullSubShapeRef,
      });
      if (feedback?.offendingFaceRefs.length) {
        setHoveredSubShape(feedback.offendingFaceRefs[0]);
      }
      setStatusMessage(
        feedback?.displayMessage ??
          `3D 拔模建立失敗: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleCancel = () => {
    clearPendingPreview();
    setPreviewMeshPayload(null);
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
    handleConfirm,
    handleCancel,
    activePropertyManager,
    errorMessage,
    diagnostic: activeDiagnostic,
    diagnosticFeedback,
    setDraftMode,
    draftMode,
    setIsReversed,
    isReversed,
    angleExpr,
    setAngleExpr,
    isPartingOrStep,
    setBothSidesMode,
    bothSidesMode,
    angle2Expr,
    setAngle2Expr,
    setStepTransition,
    stepTransition,
    switchPickSlot,
    pickMode,
    neutralFaceRef,
    setNeutralFaceRef,
    neutralPlanePreset,
    setNeutralPlanePreset,
    customDatumPlanes,
    setReversePull,
    reversePull,
    pullSubShapeRef,
    setPullSubShapeRef,
    pullDirectionPreset,
    setPullDirectionPreset,
    datumLines,
    partingSketchId,
    setPartingSketchId,
    availableSketches,
    partingEdges,
    handleClearPartingEdges,
    handleRemovePartingEdge,
    allowFaceSplit,
    setAllowFaceSplit,
    targetFaces,
    handleClearTargetFaces,
    handleRemoveTargetFace,
  };
}
