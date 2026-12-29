/**
 * SolidWorks 風格 3D 掃出曲面屬性面板 (SurfaceSweepPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/surface/SurfaceSweepPropertyManager.tsx
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useUIStore } from '../../../../store/useUIStore';
import { useCadStore } from '../../../../store/useCadStore';
import type {
  DatumLineFeature,
  DatumPointFeature,
  FeatureNode,
  SketchFeature,
  SurfaceSweepFeature,
  SurfaceSweepGuideContactMode,
  SurfaceSweepGuideRef,
  SurfaceSweepOrientationMode,
  SurfaceSweepProfileRef,
  SurfaceSweepScalingMode,
  SweepTransitionMode,
} from '../../../../types/features';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import type { SelectionMode } from '../../../../types/viewport';
import type {
  FeatureValidationDiagnostic,
  TransferableMeshPayload,
} from '../../../../types/worker-rpc';
import { parseMathExpression } from '../../../../utils/mathExpressionParser';
import { workerPool } from '../../../../workers/workerPool';
import { useFeaturePreviewSession } from '../../useFeaturePreviewSession';
import {
  extractSweepValidationDiagnostic,
  formatSweepDiagnosticFeedback,
  type SweepDiagnosticFeedback,
} from '../../sweep/useSweepController';

export type PathMode = 'SKETCH' | 'HELIX' | 'CURVE' | 'EDGES';
export type PickTarget = 'PROFILE_EDGES' | 'PATH_EDGES' | 'GUIDE_EDGES' | 'SUPPORT_FACE';

export function inferInitialProfiles(feat: SurfaceSweepFeature | undefined, defaultSketchId: string): SurfaceSweepProfileRef[] {
  if (feat?.profiles && feat.profiles.length > 0) {
    return feat.profiles.map((p) => ({
      ...p,
      edgeRefs: p.edgeRefs ? [...p.edgeRefs] : undefined,
    }));
  }
  if (feat?.profileSketchId) {
    return [{ refType: 'SKETCH', sketchId: feat.profileSketchId }];
  }
  if (feat?.profileEdgeRefs && feat.profileEdgeRefs.length > 0) {
    return [{ refType: 'EDGE_CHAIN', edgeRefs: [...feat.profileEdgeRefs] }];
  }
  return defaultSketchId ? [{ refType: 'SKETCH', sketchId: defaultSketchId }] : [];
}

export function inferInitialPathMode(feat: SurfaceSweepFeature | undefined): PathMode {
  if (!feat) return 'SKETCH';
  if (feat.pathHelixId) return 'HELIX';
  if (feat.pathCurveFeatureId) return 'CURVE';
  if (feat.pathEdgeRefs && feat.pathEdgeRefs.length > 0) return 'EDGES';
  return 'SKETCH';
}

export function useSurfaceSweepController() {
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
    setHoveredSubShape,
    addFeature,
    updateFeature,
    removeFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;

  const activeBody = useMemo(() => {
    if (!document) return undefined;
    return document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
  }, [document]);

  const upstreamFeatures = useMemo<FeatureNode[]>(() => {
    if (!activeBody || !document) return [];
    const rIdx = document.rollbackIndex;
    const effective =
      rIdx >= 0 && rIdx < activeBody.features.length
        ? activeBody.features.slice(0, rIdx + 1)
        : activeBody.features;
    const limitIdx = editingFeatureId
      ? effective.findIndex((f) => f.id === editingFeatureId)
      : effective.length;
    const sliced = limitIdx >= 0 ? effective.slice(0, limitIdx) : effective;
    return sliced.filter((f) => !f.isSuppressed);
  }, [activeBody, document, editingFeatureId]);

  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !activeBody) return undefined;
    return activeBody.features.find(
      (f): f is SurfaceSweepFeature =>
        f.id === editingFeatureId && f.type === 'SURFACE_SWEEP'
    );
  }, [editingFeatureId, activeBody]);

  const availableSketches = useMemo(
    () => upstreamFeatures.filter((f): f is SketchFeature => f.type === 'SKETCH'),
    [upstreamFeatures]
  );

  const availableDatumPoints = useMemo(
    () => upstreamFeatures.filter((f): f is DatumPointFeature => f.type === 'DATUM_POINT'),
    [upstreamFeatures]
  );

  const availableCurves = useMemo(
    () =>
      upstreamFeatures.filter(
        (f) =>
          f.type === 'HELIX' ||
          f.type === 'SPIRAL' ||
          f.type === 'PROJECTED_CURVE'
      ),
    [upstreamFeatures]
  );

  const availableHelices = useMemo(
    () => upstreamFeatures.filter((f) => f.type === 'HELIX'),
    [upstreamFeatures]
  );

  const availableAuxiliarySpines = useMemo(
    () =>
      upstreamFeatures.filter(
        (f): f is DatumLineFeature | FeatureNode =>
          f.type === 'DATUM_LINE' ||
          f.type === 'HELIX' ||
          f.type === 'SPIRAL' ||
          f.type === 'PROJECTED_CURVE'
      ),
    [upstreamFeatures]
  );

  const defaultProfileSketchId = availableSketches[0]?.id ?? '';
  const defaultPathSketchId =
    availableSketches.length >= 2 ? availableSketches[1].id : '';

  const [profiles, setProfiles] = useState<SurfaceSweepProfileRef[]>(() =>
    inferInitialProfiles(editingFeature, defaultProfileSketchId)
  );
  const [profileAddKey, setProfileAddKey] = useState<string>('');
  const [pathMode, setPathMode] = useState<PathMode>(() =>
    inferInitialPathMode(editingFeature)
  );
  const [pathSketchId, setPathSketchId] = useState<string>(
    () => editingFeature?.pathSketchId ?? defaultPathSketchId
  );
  const [pathHelixId, setPathHelixId] = useState<string>(
    () => editingFeature?.pathHelixId ?? availableHelices[0]?.id ?? ''
  );
  const [pathCurveFeatureId, setPathCurveFeatureId] = useState<string>(
    () => editingFeature?.pathCurveFeatureId ?? availableCurves[0]?.id ?? ''
  );
  const [pathEdgeRefs, setPathEdgeRefs] = useState<TopoSubShapeRef[]>(() =>
    editingFeature?.pathEdgeRefs ? [...editingFeature.pathEdgeRefs] : []
  );

  const [orientationMode, setOrientationMode] = useState<SurfaceSweepOrientationMode>(
    () => editingFeature?.orientationMode ?? 'STANDARD'
  );
  const [binormalXExpr, setBinormalXExpr] = useState<string>(() =>
    String(editingFeature?.binormalVector?.x ?? 0)
  );
  const [binormalYExpr, setBinormalYExpr] = useState<string>(() =>
    String(editingFeature?.binormalVector?.y ?? 1)
  );
  const [binormalZExpr, setBinormalZExpr] = useState<string>(() =>
    String(editingFeature?.binormalVector?.z ?? 0)
  );
  const [supportFaceRef, setSupportFaceRef] = useState<TopoSubShapeRef | undefined>(
    () => editingFeature?.supportFaceRef
  );
  const [auxiliarySpineFeatureId, setAuxiliarySpineFeatureId] = useState<string>(
    () => editingFeature?.auxiliarySpineFeatureId ?? ''
  );

  const [guideCurveRefs, setGuideCurveRefs] = useState<SurfaceSweepGuideRef[]>(() =>
    editingFeature?.guideCurveRefs
      ? editingFeature.guideCurveRefs.map((g) => ({
          ...g,
          edgeRefs: g.edgeRefs ? [...g.edgeRefs] : undefined,
        }))
      : []
  );
  const [guideAddKey, setGuideAddKey] = useState<string>('');
  const [guideContactMode, setGuideContactMode] =
    useState<SurfaceSweepGuideContactMode>(
      () => editingFeature?.guideContactMode ?? 'CONTACT'
    );
  const [guideCurvilinearEquivalence, setGuideCurvilinearEquivalence] =
    useState<boolean>(() => Boolean(editingFeature?.guideCurvilinearEquivalence));

  const [scalingMode, setScalingMode] = useState<SurfaceSweepScalingMode>(
    () => editingFeature?.scalingMode ?? 'NONE'
  );
  const [endScaleExpr, setEndScaleExpr] = useState<string>(() =>
    String(editingFeature?.endScaleFactor ?? 1.0)
  );
  const [twistAngleExpr, setTwistAngleExpr] = useState<string>(() =>
    String(editingFeature?.twistAngleDeg ?? 0)
  );
  const [transitionMode, setTransitionMode] = useState<SweepTransitionMode>(
    () => editingFeature?.transitionMode ?? 'TRANSFORMED'
  );
  const [cornerFilletRadiusExpr, setCornerFilletRadiusExpr] = useState<string>(() =>
    String(editingFeature?.cornerFilletRadius ?? 2)
  );
  const [flipNormal, setFlipNormal] = useState<boolean>(() =>
    Boolean(editingFeature?.flipNormal)
  );
  const [enableCurvatureCheck, setEnableCurvatureCheck] = useState<boolean>(
    () => editingFeature?.enableCurvatureCheck !== false
  );
  const [enableSelfIntersectionCheck, setEnableSelfIntersectionCheck] =
    useState<boolean>(() => editingFeature?.enableSelfIntersectionCheck !== false);

  const [activePickTarget, setActivePickTarget] =
    useState<PickTarget>('PATH_EDGES');
  const [validationErrorMessage, setValidationErrorMessage] = useState<string | null>(null);
  const [runtimeDiagnostic, setRuntimeDiagnostic] =
    useState<FeatureValidationDiagnostic | null>(null);

  const prevSelectionModeRef = useRef<SelectionMode>(useCadStore.getState().selectionMode);
  const lastSubShapesKeyRef = useRef<string>(
    selectedSubShapes.map((s) => s.persistentId).join(',')
  );
  const pendingCommitFeatureIdRef = useRef<string | null>(null);

  useEffect(() => {
    prevSelectionModeRef.current = useCadStore.getState().selectionMode;
    setSelectionMode('EDGE');
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevSelectionModeRef.current);
      }
      setPreviewMeshPayload(null);
      setHoveredSubShape(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload, setHoveredSubShape]);

  const activatePick = (target: PickTarget) => {
    setActivePickTarget(target);
    setSelectionMode(target === 'SUPPORT_FACE' ? 'FACE' : 'EDGE');
  };

  useEffect(() => {
    if (!editingFeature) return;
    setProfiles(inferInitialProfiles(editingFeature, defaultProfileSketchId));
    setPathMode(inferInitialPathMode(editingFeature));
    setPathSketchId(editingFeature.pathSketchId ?? '');
    setPathHelixId(editingFeature.pathHelixId ?? '');
    setPathCurveFeatureId(editingFeature.pathCurveFeatureId ?? '');
    setPathEdgeRefs(
      editingFeature.pathEdgeRefs ? [...editingFeature.pathEdgeRefs] : []
    );
    setOrientationMode(editingFeature.orientationMode ?? 'STANDARD');
    if (editingFeature.binormalVector) {
      setBinormalXExpr(String(editingFeature.binormalVector.x));
      setBinormalYExpr(String(editingFeature.binormalVector.y));
      setBinormalZExpr(String(editingFeature.binormalVector.z));
    }
    setSupportFaceRef(editingFeature.supportFaceRef);
    setAuxiliarySpineFeatureId(editingFeature.auxiliarySpineFeatureId ?? '');
    setGuideCurveRefs(editingFeature.guideCurveRefs ?? []);
    setGuideContactMode(editingFeature.guideContactMode ?? 'CONTACT');
    setGuideCurvilinearEquivalence(Boolean(editingFeature.guideCurvilinearEquivalence));
    setScalingMode(editingFeature.scalingMode ?? 'NONE');
    setEndScaleExpr(String(editingFeature.endScaleFactor ?? 1.0));
    setTwistAngleExpr(String(editingFeature.twistAngleDeg ?? 0));
    setTransitionMode(editingFeature.transitionMode ?? 'TRANSFORMED');
    setCornerFilletRadiusExpr(String(editingFeature.cornerFilletRadius ?? 2));
    setFlipNormal(Boolean(editingFeature.flipNormal));
    setEnableCurvatureCheck(editingFeature.enableCurvatureCheck !== false);
    setEnableSelfIntersectionCheck(editingFeature.enableSelfIntersectionCheck !== false);
  }, [editingFeature, defaultProfileSketchId]);

  useEffect(() => {
    const key = selectedSubShapes.map((s) => s.persistentId).join(',');
    if (key === lastSubShapesKeyRef.current) return;
    lastSubShapesKeyRef.current = key;

    const latest = selectedSubShapes[selectedSubShapes.length - 1];
    if (!latest) return;

    if (activePickTarget === 'SUPPORT_FACE' && latest.subType === 'FACE') {
      setSupportFaceRef(latest);
    } else if (activePickTarget === 'PATH_EDGES' && latest.subType === 'EDGE') {
      setPathMode('EDGES');
      setPathEdgeRefs(selectedSubShapes.filter((s) => s.subType === 'EDGE'));
    }
  }, [selectedSubShapes, activePickTarget]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const parsedNums = useMemo(() => {
    const p = (expr: string, def: number) => {
      const r = parseMathExpression(expr, 'mm', variableMap);
      return r.success ? r.value : def;
    };
    const binormalVector = {
      x: p(binormalXExpr, 0),
      y: p(binormalYExpr, 1),
      z: p(binormalZExpr, 0),
    };
    const endScaleFactor = Math.max(0.02, p(endScaleExpr, 1.0));
    const twistAngleDeg = parseMathExpression(twistAngleExpr, 'deg', variableMap).value;
    const cornerFilletRadius = Math.max(0.1, p(cornerFilletRadiusExpr, 2));
    return {
      binormalVector,
      endScaleFactor,
      twistAngleDeg: Number.isFinite(twistAngleDeg) ? twistAngleDeg : 0,
      cornerFilletRadius,
    };
  }, [
    binormalXExpr,
    binormalYExpr,
    binormalZExpr,
    endScaleExpr,
    twistAngleExpr,
    cornerFilletRadiusExpr,
    variableMap,
  ]);

  const storeDiagnostic = useMemo<FeatureValidationDiagnostic | null>(() => {
    const pmDataDiag = extractSweepValidationDiagnostic(
      activePropertyManager?.data?.diagnostic,
      'SURFACE_SWEEP',
      editingFeatureId
    );
    if (pmDataDiag) return pmDataDiag;

    if (previewMeshPayload?.previewDiagnostic?.featureType === 'SURFACE_SWEEP') {
      return previewMeshPayload.previewDiagnostic;
    }

    const trackedId = editingFeatureId ?? pendingCommitFeatureIdRef.current ?? undefined;
    if (trackedId && featureErrors[trackedId]) {
      return extractSweepValidationDiagnostic(
        featureErrors[trackedId],
        'SURFACE_SWEEP',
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

  // 當診斷標示問題路徑邊線區段時，同步觸發 3D 視埠既有高亮狀態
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

  const errorMessage =
    validationErrorMessage ??
    (diagnosticFeedback?.checkStatus === 'FAILED'
      ? diagnosticFeedback.displayMessage
      : null);

  // 前端即時幾何參數警示 + S5-3/S5-4/S5-6 INCOMPLETE 警示徽章（絕不假裝安全）
  const liveClientWarnings = useMemo<string[]>(() => {
    const warns: string[] = [];
    if (
      diagnosticFeedback?.checkStatus === 'INCOMPLETE' &&
      diagnosticFeedback.displayMessage
    ) {
      warns.push(diagnosticFeedback.displayMessage);
    }
    if (activeDiagnostic?.warnings) {
      for (const w of activeDiagnostic.warnings) {
        if (w && !warns.some((existing) => existing.includes(w))) {
          warns.push(w);
        }
      }
    }
    if (
      scalingMode === 'DUAL_GUIDE_ANISOTROPIC' &&
      guideCurveRefs.length < 2
    ) {
      warns.push('雙引導線非等向縮放 (DUAL_GUIDE_ANISOTROPIC) 建議至少指定 2 條引導線。');
    }
    if (orientationMode === 'SURFACE_SUPPORT' && !supportFaceRef) {
      warns.push('Darboux 支撐面法向模式須於視埠選取一張支撐面 (FACE)。');
    }
    if (orientationMode === 'AUXILIARY_SPINE' && !auxiliarySpineFeatureId && pathMode !== 'HELIX') {
      warns.push('AUXILIARY_SPINE 模式須指定輔助脊線或使用 3D 螺旋線路徑。');
    }
    return warns;
  }, [
    diagnosticFeedback,
    activeDiagnostic?.warnings,
    scalingMode,
    guideCurveRefs.length,
    orientationMode,
    supportFaceRef,
    auxiliarySpineFeatureId,
    pathMode,
  ]);

  const buildPayload = (name: string): SurfaceSweepFeature => {
    const first = profiles[0];
    return {
      id: editingFeature?.id ?? 'surf-sweep-preview',
      name,
      type: 'SURFACE_SWEEP',
      isVisible: editingFeature?.isVisible ?? true,
      isSuppressed: false,
      profileSketchId: first?.refType === 'SKETCH' ? first.sketchId : undefined,
      profileEdgeRefs: first?.refType === 'EDGE_CHAIN' ? first.edgeRefs : undefined,
      profiles: profiles.map((p) => ({
        ...p,
        edgeRefs: p.edgeRefs ? p.edgeRefs.map((e) => ({ ...e })) : undefined,
      })),
      pathSketchId: pathMode === 'SKETCH' && pathSketchId ? pathSketchId : undefined,
      pathHelixId: pathMode === 'HELIX' && pathHelixId ? pathHelixId : undefined,
      pathCurveFeatureId:
        pathMode === 'CURVE' && pathCurveFeatureId ? pathCurveFeatureId : undefined,
      pathEdgeRefs:
        pathMode === 'EDGES' && pathEdgeRefs.length > 0
          ? pathEdgeRefs.map((e) => ({ ...e }))
          : undefined,
      orientationMode,
      binormalVector:
        orientationMode === 'BINORMAL' ? { ...parsedNums.binormalVector } : undefined,
      supportFaceRef:
        orientationMode === 'SURFACE_SUPPORT' ? supportFaceRef : undefined,
      auxiliarySpineFeatureId:
        orientationMode === 'AUXILIARY_SPINE' && auxiliarySpineFeatureId
          ? auxiliarySpineFeatureId
          : undefined,
      guideCurveRefs:
        guideCurveRefs.length > 0
          ? guideCurveRefs.map((g) => ({
              ...g,
              edgeRefs: g.edgeRefs ? g.edgeRefs.map((e) => ({ ...e })) : undefined,
            }))
          : undefined,
      guideContactMode: guideCurveRefs.length > 0 ? guideContactMode : undefined,
      guideCurvilinearEquivalence:
        guideCurveRefs.length > 0 ? guideCurvilinearEquivalence : undefined,
      scalingMode,
      endScaleFactor:
        scalingMode === 'LINEAR_UNIFORM' || scalingMode === 'QUADRATIC_UNIFORM'
          ? parsedNums.endScaleFactor
          : undefined,
      twistAngleDeg:
        Math.abs(parsedNums.twistAngleDeg) > 1e-4 ? parsedNums.twistAngleDeg : undefined,
      transitionMode,
      cornerFilletRadius:
        transitionMode === 'ROUND_CORNER' ? parsedNums.cornerFilletRadius : undefined,
      flipNormal,
      enableCurvatureCheck,
      enableSelfIntersectionCheck,
    };
  };

  const previewSession = useFeaturePreviewSession();

  useEffect(() => {
    const hasPath =
      (pathMode === 'SKETCH' && Boolean(pathSketchId)) ||
      (pathMode === 'HELIX' && Boolean(pathHelixId)) ||
      (pathMode === 'CURVE' && Boolean(pathCurveFeatureId)) ||
      (pathMode === 'EDGES' && pathEdgeRefs.length > 0);

    if (!document || profiles.length === 0 || !hasPath) {
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      return;
    }

    setValidationErrorMessage(null);
    let candidateId = editingFeature?.id ?? 'surf-sweep-preview';
    return previewSession.schedule(
      document,
      () => {
        const candidate = buildPayload(editingFeature?.name ?? 'SurfaceSweepPreview');
        candidateId = candidate.id;
        return candidate;
      },
      {
        debounceMs: 150,
        onResult: (preview: TransferableMeshPayload | null) => {
          if (preview) {
            // 預覽模式若略過高成本全域自交／單面反摺檢查，顯式標記 INCOMPLETE（提交前會補做）
            const diag: FeatureValidationDiagnostic =
              preview.previewDiagnostic?.featureType === 'SURFACE_SWEEP'
                ? preview.previewDiagnostic
                : {
                    featureId: candidateId,
                    featureType: 'SURFACE_SWEEP',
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
              setPreviewMeshPayload(preview);
            }
          } else {
            setPreviewMeshPayload(null);
            setRuntimeDiagnostic({
              featureId: candidateId,
              featureType: 'SURFACE_SWEEP',
              mode: 'PREVIEW',
              checkStatus: 'FAILED',
              failureType: 'SWEEP_EXECUTION_FAILED',
              reason:
                '無法建構掃出曲面預覽：脊線曲率過急、發生單面反摺／非鄰接自交或輪廓與路徑不相容。',
            });
          }
        },
        onError: (err: unknown) => {
          setPreviewMeshPayload(null);
          const diag = extractSweepValidationDiagnostic(
            err,
            'SURFACE_SWEEP',
            candidateId,
            'PREVIEW'
          );
          setRuntimeDiagnostic(
            diag ?? {
              featureId: candidateId,
              featureType: 'SURFACE_SWEEP',
              mode: 'PREVIEW',
              checkStatus: 'FAILED',
              failureType: 'SWEEP_EXECUTION_FAILED',
              reason: err instanceof Error ? err.message : String(err),
            }
          );
        },
      }
    );
  }, [
    document,
    editingFeature,
    profiles,
    pathMode,
    pathSketchId,
    pathHelixId,
    pathCurveFeatureId,
    pathEdgeRefs,
    orientationMode,
    parsedNums,
    supportFaceRef,
    auxiliarySpineFeatureId,
    guideCurveRefs,
    guideContactMode,
    guideCurvilinearEquivalence,
    scalingMode,
    transitionMode,
    flipNormal,
    enableCurvatureCheck,
    enableSelfIntersectionCheck,
    setPreviewMeshPayload,
  ]);

  const handleAddProfile = () => {
    if (!profileAddKey) return;
    if (profileAddKey === '__EDGES__') {
      const edges = selectedSubShapes.filter((s) => s.subType === 'EDGE');
      if (edges.length === 0) {
        setStatusMessage('請先在 3D 視埠選取實體邊線 (EDGE) 再加入輪廓');
        return;
      }
      setProfiles((prev) => [...prev, { refType: 'EDGE_CHAIN', edgeRefs: [...edges] }]);
      setProfileAddKey('');
      return;
    }
    const [kind, id] = profileAddKey.split(':');
    if (kind === 'SKETCH') {
      setProfiles((prev) => [...prev, { refType: 'SKETCH', sketchId: id }]);
    } else if (kind === 'DATUM_POINT') {
      setProfiles((prev) => [...prev, { refType: 'DATUM_POINT', datumPointId: id }]);
    }
    setProfileAddKey('');
  };

  const handleAddGuide = () => {
    if (!guideAddKey || guideCurveRefs.length >= 2) return;
    if (guideAddKey === '__EDGES__') {
      const edges = selectedSubShapes.filter((s) => s.subType === 'EDGE');
      if (edges.length === 0) {
        setStatusMessage('請先於視埠選取 3D 邊線作為引導線');
        return;
      }
      setGuideCurveRefs((prev) => [...prev, { refType: 'EDGE_CHAIN', edgeRefs: [...edges] }]);
      setGuideAddKey('');
      return;
    }
    const [kind, id] = guideAddKey.split(':');
    if (kind === 'SKETCH') {
      setGuideCurveRefs((prev) => [...prev, { refType: 'SKETCH', sketchId: id }]);
    } else if (kind === 'CURVE') {
      setGuideCurveRefs((prev) => [...prev, { refType: 'CURVE_FEATURE', curveFeatureId: id }]);
    }
    setGuideAddKey('');
  };

  const handleConfirm = async () => {
    if (!document || !activeBody) return;
    if (profiles.length === 0) {
      const msg = '掃出曲面至少需要一個輪廓截面';
      setValidationErrorMessage(msg);
      setStatusMessage(msg);
      return;
    }

    setValidationErrorMessage(null);
    previewSession.beginCommit();

    const count =
      activeBody.features.filter((f) => f.type === 'SURFACE_SWEEP').length + 1;
    const built = buildPayload(editingFeature?.name ?? `SurfaceSweep-${count}`);
    const { id: _ignored, ...rest } = built;

    let targetFeatureId: string;
    const isExistingEdit = Boolean(editingFeature);

    if (editingFeature) {
      targetFeatureId = editingFeature.id;
      updateFeature(editingFeature.id, rest);
    } else if (pendingCommitFeatureIdRef.current) {
      targetFeatureId = pendingCommitFeatureIdRef.current;
      updateFeature(targetFeatureId, rest);
    } else {
      targetFeatureId = `surf-sweep-${Date.now()}`;
      pendingCommitFeatureIdRef.current = targetFeatureId;
      addFeature({ id: targetFeatureId, ...rest });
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
          if (candidate && candidate.featureType === 'SURFACE_SWEEP') {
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
            featErr ?? `掃出曲面「${built.name}」未通過幾何驗證`,
            'SURFACE_SWEEP',
            targetFeatureId,
            'COMMIT'
          );
        setRuntimeDiagnostic(diag);
        const feedback = formatSweepDiagnosticFeedback(diag, { pathEdgeRefs });
        if (feedback?.offendingEdgeRefs.length) {
          setHoveredSubShape(feedback.offendingEdgeRefs[0]);
        }
        setStatusMessage(
          feedback?.displayMessage ?? `掃出曲面「${built.name}」建立失敗`
        );
        // 保留面板與輪廓／脊線／引導線欄位供使用者修正
        previewSession.endCommit();
        return;
      }

      pendingCommitFeatureIdRef.current = null;
      setRuntimeDiagnostic(null);
      setHoveredSubShape(null);
      closePropertyManager();
      setStatusMessage(
        isExistingEdit
          ? `已更新掃出曲面「${built.name}」`
          : `已建立掃出曲面「${built.name}」`
      );
    } catch (err) {
      const diag = extractSweepValidationDiagnostic(
        err,
        'SURFACE_SWEEP',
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
          `掃出曲面建立失敗: ${err instanceof Error ? err.message : String(err)}`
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
  };

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});
  confirmRef.current = handleConfirm;
  cancelRef.current = handleCancel;

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => confirmRef.current(),
      onCancel: () => cancelRef.current(),
    });
    return () => registerPropertyManagerCallbacks({});
  }, [registerPropertyManagerCallbacks]);

  return {
    activePropertyManager,
    handleConfirm,
    handleCancel,
    errorMessage,
    diagnostic: activeDiagnostic,
    diagnosticFeedback,
    profiles,
    availableSketches,
    availableDatumPoints,
    setProfiles,
    profileAddKey,
    setProfileAddKey,
    handleAddProfile,
    setPathMode,
    activatePick,
    pathMode,
    pathSketchId,
    setPathSketchId,
    pathHelixId,
    setPathHelixId,
    availableHelices,
    pathCurveFeatureId,
    setPathCurveFeatureId,
    availableCurves,
    pathEdgeRefs,
    orientationMode,
    setOrientationMode,
    binormalXExpr,
    setBinormalXExpr,
    binormalYExpr,
    setBinormalYExpr,
    binormalZExpr,
    setBinormalZExpr,
    supportFaceRef,
    auxiliarySpineFeatureId,
    setAuxiliarySpineFeatureId,
    availableAuxiliarySpines,
    guideCurveRefs,
    setGuideCurveRefs,
    guideAddKey,
    setGuideAddKey,
    handleAddGuide,
    guideContactMode,
    setGuideContactMode,
    guideCurvilinearEquivalence,
    setGuideCurvilinearEquivalence,
    scalingMode,
    setScalingMode,
    twistAngleExpr,
    setTwistAngleExpr,
    endScaleExpr,
    setEndScaleExpr,
    transitionMode,
    setTransitionMode,
    cornerFilletRadiusExpr,
    setCornerFilletRadiusExpr,
    flipNormal,
    setFlipNormal,
    enableCurvatureCheck,
    setEnableCurvatureCheck,
    enableSelfIntersectionCheck,
    setEnableSelfIntersectionCheck,
    liveClientWarnings,
  };
}
