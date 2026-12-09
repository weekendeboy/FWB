/**
 * SolidWorks 風格 3D 邊界曲面屬性面板 (SurfaceBoundaryPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/surface/SurfaceBoundaryPropertyManager.tsx
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useUIStore } from '../../../../store/useUIStore';
import { useCadStore } from '../../../../store/useCadStore';
import type {
  DatumPointFeature,
  SketchFeature,
  SurfaceBoundaryContinuity,
  SurfaceBoundaryEdgeSpec,
  SurfaceBoundaryFeature,
  SurfaceBoundaryStyle,
} from '../../../../types/features';

export type Vec3 = NonNullable<SurfaceBoundaryEdgeSpec['tangentDirection']>;
import type { TopoSubShapeRef } from '../../../../types/tnp';
import type { SelectionMode } from '../../../../types/viewport';
import { parseMathExpression } from '../../../../utils/mathExpressionParser';
import { workerPool } from '../../../../workers/workerPool';

export type DirectionBucket = 'DIR1' | 'DIR2';
export type PickTarget =
  | { kind: 'DIR1_EDGE' }
  | { kind: 'DIR2_EDGE' }
  | { kind: 'SUPPORT_FACE'; bucket: DirectionBucket; index: number }
  | { kind: 'PASSING_POINT' };

export const CONTINUITY_OPTIONS: Array<{
  value: SurfaceBoundaryContinuity;
  label: string;
}> = [
  { value: 'C0', label: 'C0 自由 (位置)' },
  { value: 'G1', label: 'G1 相切' },
  { value: 'G2', label: 'G2 曲率連續' },
];

export const STYLE_OPTIONS: Array<{
  value: SurfaceBoundaryStyle;
  label: string;
  desc: string;
}> = [
  { value: 'AUTO', label: 'AUTO（自動推斷）', desc: '依邊界網格與連續性自動選取最穩健曲面演算法' },
  { value: 'COONS', label: 'COONS（雙向插值）', desc: '經典雙向邊界 Coons 混合曲面' },
  { value: 'STRETCH', label: 'STRETCH（張緊最小化）', desc: '降低曲面內部波紋與高曲率過衝' },
  { value: 'CURVED', label: 'CURVED（光順曲率）', desc: '強化高階光滑與連續性過渡' },
  { value: 'PLATE_FILL', label: 'PLATE_FILL（N 邊填補/點雲）', desc: '適合多邊閉環、單方向加通過點約束' },
];

export function isTopoSubShapeRef(
  edgeRef: SurfaceBoundaryEdgeSpec['edgeRef']
): edgeRef is TopoSubShapeRef {
  return 'persistentId' in edgeRef;
}

export function cloneEdgeSpec(spec: SurfaceBoundaryEdgeSpec): SurfaceBoundaryEdgeSpec {
  return {
    ...spec,
    edgeRef: isTopoSubShapeRef(spec.edgeRef) ? { ...spec.edgeRef } : { ...spec.edgeRef },
    supportFaceRef: spec.supportFaceRef ? { ...spec.supportFaceRef } : undefined,
    tangentDirection: spec.tangentDirection ? { ...spec.tangentDirection } : undefined,
  };
}

export function formatEdgeLabel(
  edgeRef: SurfaceBoundaryEdgeSpec['edgeRef'],
  sketchNameMap: Map<string, string>
): string {
  if (isTopoSubShapeRef(edgeRef)) {
    return `3D 邊線 (${edgeRef.persistentId})`;
  }
  const skName = sketchNameMap.get(edgeRef.sketchId) ?? edgeRef.sketchId;
  return `草圖「${skName}」/${edgeRef.entityId}`;
}

export function useSurfaceBoundaryController() {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedSubShapes,
    setSelectionMode,
    addFeature,
    updateFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;

  const activeBody = useMemo(() => {
    if (!document) return undefined;
    return document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
  }, [document]);

  const editingFeature = useMemo(() => {
    if (!activeBody || !editingFeatureId) return undefined;
    const f = activeBody.features.find((item) => item.id === editingFeatureId);
    return f?.type === 'SURFACE_BOUNDARY' ? f : undefined;
  }, [activeBody, editingFeatureId]);

  const { availableSketches, availableDatumPoints, sketchNameMap } = useMemo(() => {
    const all = activeBody?.features ?? [];
    const editIdx = editingFeature
      ? all.findIndex((f) => f.id === editingFeature.id)
      : all.length;
    const upstream = editIdx >= 0 ? all.slice(0, editIdx) : all;

    const sketches = upstream.filter(
      (f): f is SketchFeature => f.type === 'SKETCH' && !f.isSuppressed
    );
    const datumPoints = upstream.filter(
      (f): f is DatumPointFeature => f.type === 'DATUM_POINT' && !f.isSuppressed
    );
    const nameMap = new Map<string, string>();
    sketches.forEach((sk) => nameMap.set(sk.id, sk.name));

    return {
      availableSketches: sketches,
      availableDatumPoints: datumPoints,
      sketchNameMap: nameMap,
    };
  }, [activeBody, editingFeature]);

  const sketchEntityOptions = useMemo(() => {
    const opts: Array<{ key: string; label: string; sketchId: string; entityId: string }> = [];
    for (const sk of availableSketches) {
      const entities = Object.values(sk.entities);
      for (const ent of entities) {
        if (ent.isConstruction) continue;
        opts.push({
          key: `${sk.id}::${ent.id}`,
          label: `${sk.name} · ${ent.id} (${ent.type})`,
          sketchId: sk.id,
          entityId: ent.id,
        });
      }
    }
    return opts;
  }, [availableSketches]);

  const [direction1Curves, setDirection1Curves] = useState<SurfaceBoundaryEdgeSpec[]>(() =>
    editingFeature?.direction1Curves ? editingFeature.direction1Curves.map(cloneEdgeSpec) : []
  );
  const [direction2Curves, setDirection2Curves] = useState<SurfaceBoundaryEdgeSpec[]>(() =>
    editingFeature?.direction2Curves ? editingFeature.direction2Curves.map(cloneEdgeSpec) : []
  );
  const [passingPoints, setPassingPoints] = useState<
    Array<{ pointRef?: TopoSubShapeRef; coords?: Vec3 }>
  >(() =>
    editingFeature?.passingPoints
      ? editingFeature.passingPoints.map((pt) => ({
          pointRef: pt.pointRef ? { ...pt.pointRef } : undefined,
          coords: pt.coords ? { ...pt.coords } : undefined,
        }))
      : []
  );
  const [style, setStyle] = useState<SurfaceBoundaryStyle>(
    () => editingFeature?.style ?? 'AUTO'
  );
  const [tryFormSolid, setTryFormSolid] = useState<boolean>(
    () => Boolean(editingFeature?.tryFormSolid)
  );
  const [mergeSolids, setMergeSolids] = useState<boolean>(
    () => editingFeature?.mergeSolids !== false
  );
  const [toleranceExpr, setToleranceExpr] = useState<string>(() =>
    String(editingFeature?.tolerance ?? 1e-4)
  );

  const [dir1SketchPickKey, setDir1SketchPickKey] = useState<string>(
    () => sketchEntityOptions[0]?.key ?? ''
  );
  const [dir2SketchPickKey, setDir2SketchPickKey] = useState<string>(
    () => sketchEntityOptions[0]?.key ?? ''
  );
  const [pointCoordsExpr, setPointCoordsExpr] = useState<{ x: string; y: string; z: string }>({
    x: '0',
    y: '0',
    z: '0',
  });
  const [pickTarget, setPickTarget] = useState<PickTarget>({ kind: 'DIR1_EDGE' });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [previewDiagnostics, setPreviewDiagnostics] = useState<string[]>([]);

  const prevSelectionModeRef = useRef<SelectionMode>(useCadStore.getState().selectionMode);
  const lastSubShapesKeyRef = useRef<string>(
    selectedSubShapes.map((s) => s.persistentId).join(',')
  );

  useEffect(() => {
    prevSelectionModeRef.current = useCadStore.getState().selectionMode;
    setSelectionMode('EDGE');
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevSelectionModeRef.current);
      }
      setPreviewMeshPayload(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload]);

  useEffect(() => {
    if (!editingFeature) return;
    setDirection1Curves(editingFeature.direction1Curves.map(cloneEdgeSpec));
    setDirection2Curves(
      editingFeature.direction2Curves ? editingFeature.direction2Curves.map(cloneEdgeSpec) : []
    );
    setPassingPoints(
      editingFeature.passingPoints
        ? editingFeature.passingPoints.map((pt) => ({
            pointRef: pt.pointRef ? { ...pt.pointRef } : undefined,
            coords: pt.coords ? { ...pt.coords } : undefined,
          }))
        : []
    );
    setStyle(editingFeature.style ?? 'AUTO');
    setTryFormSolid(Boolean(editingFeature.tryFormSolid));
    setMergeSolids(editingFeature.mergeSolids !== false);
    setToleranceExpr(String(editingFeature.tolerance ?? 1e-4));
  }, [editingFeature]);

  const activatePickTarget = (next: PickTarget) => {
    setPickTarget(next);
    if (next.kind === 'SUPPORT_FACE') {
      setSelectionMode('FACE');
    } else if (next.kind === 'PASSING_POINT') {
      setSelectionMode('VERTEX');
    } else {
      setSelectionMode('EDGE');
    }
  };

  useEffect(() => {
    const key = selectedSubShapes.map((s) => s.persistentId).join(',');
    if (key === lastSubShapesKeyRef.current) return;
    lastSubShapesKeyRef.current = key;

    const latest = selectedSubShapes[selectedSubShapes.length - 1];
    if (!latest) return;

    if ((pickTarget.kind === 'DIR1_EDGE' || pickTarget.kind === 'DIR2_EDGE') && latest.subType === 'EDGE') {
      const setter =
        pickTarget.kind === 'DIR1_EDGE' ? setDirection1Curves : setDirection2Curves;
      setter((prev) => {
        const exists = prev.some(
          (item) =>
            isTopoSubShapeRef(item.edgeRef) &&
            item.edgeRef.persistentId === latest.persistentId
        );
        if (exists) return prev;
        return [...prev, { edgeRef: latest, continuity: 'C0' }];
      });
    } else if (pickTarget.kind === 'SUPPORT_FACE' && latest.subType === 'FACE') {
      const setter =
        pickTarget.bucket === 'DIR1' ? setDirection1Curves : setDirection2Curves;
      setter((prev) =>
        prev.map((item, idx) =>
          idx === pickTarget.index ? { ...item, supportFaceRef: latest } : item
        )
      );
    } else if (pickTarget.kind === 'PASSING_POINT' && latest.subType === 'VERTEX') {
      setPassingPoints((prev) => {
        const exists = prev.some(
          (pt) => pt.pointRef?.persistentId === latest.persistentId
        );
        if (exists) return prev;
        return [...prev, { pointRef: latest }];
      });
    }
  }, [selectedSubShapes, pickTarget]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const parsedTolerance = useMemo(() => {
    const res = parseMathExpression(toleranceExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 1e-4;
  }, [toleranceExpr, variableMap]);

  /**
   * 檢測邊界角點法向衝突或虛擬相切帶缺失風險，提供即時品質預警
   */
  const conflictWarnings = useMemo(() => {
    const warnings: string[] = [];
    const hasDir1Tangent = direction1Curves.some((c) => c.continuity !== 'C0');
    const hasDir2Tangent = direction2Curves.some((c) => c.continuity !== 'C0');

    if (hasDir1Tangent && hasDir2Tangent) {
      warnings.push(
        'U / V 兩方向均設有 G1/G2 連續性約束，若交點切線不共面將自動降級較低相容性邊界以確保曲面收斂。'
      );
    }

    const missingVirtualRibbon = [...direction1Curves, ...direction2Curves].some(
      (c) =>
        c.continuity !== 'C0' &&
        !isTopoSubShapeRef(c.edgeRef) &&
        !c.supportFaceRef &&
        !c.tangentDirection
    );
    if (missingVirtualRibbon) {
      warnings.push(
        '草圖邊線已啟用 G1/G2 連續性但未指定虛擬相切帶方向 (tangentDirection)，請填入方向向量否則將自動退回 C0。'
      );
    }

    for (const msg of previewDiagnostics) {
      if (!warnings.includes(msg)) {
        warnings.push(msg);
      }
    }
    return warnings;
  }, [direction1Curves, direction2Curves, previewDiagnostics]);

  const buildPayload = (name: string): SurfaceBoundaryFeature => ({
    id: editingFeature?.id ?? `surf-boundary-preview`,
    name,
    type: 'SURFACE_BOUNDARY',
    isVisible: editingFeature?.isVisible ?? true,
    isSuppressed: editingFeature?.isSuppressed ?? false,
    direction1Curves: direction1Curves.map(cloneEdgeSpec),
    direction2Curves:
      direction2Curves.length > 0 ? direction2Curves.map(cloneEdgeSpec) : undefined,
    passingPoints: passingPoints.length > 0 ? passingPoints : undefined,
    style,
    tryFormSolid,
    mergeSolids: tryFormSolid ? mergeSolids : undefined,
    tolerance: parsedTolerance,
  });

  useEffect(() => {
    if (!document || direction1Curves.length < 2) {
      setPreviewMeshPayload(null);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const candidate = buildPayload(
          editingFeature?.name ?? 'SurfaceBoundaryPreview'
        );
        const preview = await workerPool
          .getCADWorker()
          .generateFeaturePreview(document, candidate);
        if (!cancelled) {
          setPreviewMeshPayload(preview);
          setErrorMessage(null);
          setPreviewDiagnostics([]);
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          setPreviewMeshPayload(null);
          if (msg.includes('降級') || msg.includes('角點') || msg.includes('連續')) {
            setPreviewDiagnostics([msg]);
          } else {
            setErrorMessage(msg);
          }
        }
      }
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    document,
    editingFeature,
    direction1Curves,
    direction2Curves,
    passingPoints,
    style,
    tryFormSolid,
    mergeSolids,
    parsedTolerance,
    setPreviewMeshPayload,
  ]);

  const addSelectedEdges = (bucket: DirectionBucket) => {
    const edges = selectedSubShapes.filter((s) => s.subType === 'EDGE');
    if (edges.length === 0) {
      setStatusMessage('請先在 3D 視埠選取至少一條邊線 (EDGE)');
      return;
    }
    const setter = bucket === 'DIR1' ? setDirection1Curves : setDirection2Curves;
    setter((prev) => {
      const next = [...prev];
      for (const edge of edges) {
        const exists = next.some(
          (item) =>
            isTopoSubShapeRef(item.edgeRef) &&
            item.edgeRef.persistentId === edge.persistentId
        );
        if (!exists) {
          next.push({ edgeRef: edge, continuity: 'C0' });
        }
      }
      return next;
    });
  };

  const addSketchEdge = (bucket: DirectionBucket) => {
    const key = bucket === 'DIR1' ? dir1SketchPickKey : dir2SketchPickKey;
    const found = sketchEntityOptions.find((opt) => opt.key === key);
    if (!found) return;
    const setter = bucket === 'DIR1' ? setDirection1Curves : setDirection2Curves;
    setter((prev) => [
      ...prev,
      {
        edgeRef: { sketchId: found.sketchId, entityId: found.entityId },
        continuity: 'C0',
      },
    ]);
  };

  const updateEdgeSpec = (
    bucket: DirectionBucket,
    index: number,
    updater: (spec: SurfaceBoundaryEdgeSpec) => SurfaceBoundaryEdgeSpec
  ) => {
    const setter = bucket === 'DIR1' ? setDirection1Curves : setDirection2Curves;
    setter((prev) => prev.map((item, idx) => (idx === index ? updater(item) : item)));
  };

  const moveEdgeSpec = (bucket: DirectionBucket, index: number, delta: -1 | 1) => {
    const setter = bucket === 'DIR1' ? setDirection1Curves : setDirection2Curves;
    setter((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const removeEdgeSpec = (bucket: DirectionBucket, index: number) => {
    const setter = bucket === 'DIR1' ? setDirection1Curves : setDirection2Curves;
    setter((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleAddCoordPoint = () => {
    const px = parseMathExpression(pointCoordsExpr.x, 'mm', variableMap);
    const py = parseMathExpression(pointCoordsExpr.y, 'mm', variableMap);
    const pz = parseMathExpression(pointCoordsExpr.z, 'mm', variableMap);
    if (!px.success || !py.success || !pz.success) {
      setErrorMessage('通過點座標公式格式無效');
      return;
    }
    setPassingPoints((prev) => [
      ...prev,
      { coords: { x: px.value, y: py.value, z: pz.value } },
    ]);
  };

  const handleAddDatumPointCoords = (pt: DatumPointFeature) => {
    setPassingPoints((prev) => [...prev, { coords: { ...pt.position } }]);
  };

  const handleConfirm = async () => {
    if (!document || !activeBody) return;
    if (direction1Curves.length < 2) {
      setErrorMessage('方向 1 (U 向) 至少需要 2 條邊界曲線');
      return;
    }
    if (direction2Curves.length === 1) {
      setErrorMessage('方向 2 (V 向) 若啟用導引曲線，請至少提供 2 條（或清空改用純 U 向插值）');
      return;
    }

    const count =
      activeBody.features.filter((f) => f.type === 'SURFACE_BOUNDARY').length + 1;
    const built = buildPayload(editingFeature?.name ?? `SurfaceBoundary-${count}`);
    const { id: _ignored, ...rest } = built;

    if (editingFeature) {
      updateFeature(editingFeature.id, rest);
    } else {
      addFeature({ id: `surf-boundary-${Date.now()}`, ...rest });
    }

    setPreviewMeshPayload(null);
    closePropertyManager();
    await recomputeDocument();
    setStatusMessage(
      editingFeature
        ? `已更新邊界曲面「${built.name}」`
        : `已建立邊界曲面「${built.name}」`
    );
  };

  const handleCancel = () => {
    setPreviewMeshPayload(null);
    closePropertyManager();
    setStatusMessage('已取消邊界曲面編輯');
  };

  const handleConfirmRef = useRef(handleConfirm);
  handleConfirmRef.current = handleConfirm;
  const handleCancelRef = useRef(handleCancel);
  handleCancelRef.current = handleCancel;

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => handleConfirmRef.current(),
      onCancel: () => handleCancelRef.current(),
    });
    return () => registerPropertyManagerCallbacks({});
  }, [registerPropertyManagerCallbacks]);

  return {
    pickTarget,
    activatePickTarget,
    addSelectedEdges,
    sketchEntityOptions,
    addSketchEdge,
    sketchNameMap,
    moveEdgeSpec,
    removeEdgeSpec,
    updateEdgeSpec,
    editingFeature,
    handleConfirm,
    handleCancel,
    errorMessage,
    conflictWarnings,
    direction1Curves,
    dir1SketchPickKey,
    setDir1SketchPickKey,
    direction2Curves,
    dir2SketchPickKey,
    setDir2SketchPickKey,
    passingPoints,
    availableDatumPoints,
    handleAddDatumPointCoords,
    pointCoordsExpr,
    setPointCoordsExpr,
    handleAddCoordPoint,
    setPassingPoints,
    style,
    setStyle,
    tryFormSolid,
    setTryFormSolid,
    mergeSolids,
    setMergeSolids,
    toleranceExpr,
    setToleranceExpr,
  };
}
