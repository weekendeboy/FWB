/**
 * SolidWorks 風格 3D 邊界圓角屬性面板 (Fillet3DPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx
 *
 * 嚴格區隔於 2D 草圖圓角面板 (FilletPropertyPanel.tsx)
 * 規格：
 * 1. 綠勾 ✓ 與紅叉 ✗ 確認控制列 (支援 Enter / Esc 與 ConfirmCorner 同步)
 * 2. 支援模式切換：「固定半徑 (Constant)」⇄「變化半徑 (Variable)」
 * 3. 邊線選取清單：即時同步視埠中 selectedSubShapes (EDGE / FACE)，支援「選取面邊界」與單一/一鍵清除
 * 4. 變化半徑模式：支援起終點 V1/V2 半徑、一鍵反轉 (Swap V1/V2)、多個 u ∈ (0, 1) 中間控制站點、
 *    平滑/線性過渡模式切換，並與 3D 視埠 VariableFilletOverlay 雙向連動
 * 5. 半徑與比例輸入框完整支援全域變數與純手寫 mathExpressionParser 算式解析
 * 6. 即時琥珀色半透明預覽 (CADWorker.generateFeaturePreview)
 */

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  FilletFeature,
  FilletMode,
  FilletRadiusProfileKind,
  FilletSpecGuardResult,
  VARIABLE_SETBACK_UNLOCKED,
  VariableFilletEdgeSpec,
} from '../../../types/features';
import { TopoSubShapeRef } from '../../../types/tnp';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import {
  setVariableFilletOverlayState,
  subscribeVariableFilletStationClick,
} from '../../../viewport/scene/VariableFilletOverlay';
import {
  classifyFilletRadiusProfile,
  estimateMinimumSetbackDistance,
  findIncidentEdgesForVertex,
  IncidentEdgeCandidate,
  validateFilletSpecGuard,
} from '../components/setbackUiUtils';
import {
  ControlPointDraft,
  VariableSpecDraft,
  SetbackVertexDraft,
  buildSetbackDraftsFromFeature,
  buildVariableDraftsFromFeature,
  evaluateSetbackSpecs,
} from './filletDraftTypes';
import { useFilletPreviewEffect } from './useFilletPreviewEffect';
import { workerPool } from '../../../workers/workerPool';

export type FilletController = ReturnType<typeof useFillet3DController>;

export function useFillet3DController() {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    meshPayloads,
    selectedSubShapes,
    setSelectionMode,
    setSelectedSubShapes,
    addFeature,
    updateFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find(
      (f): f is FilletFeature => f.id === editingFeatureId && f.type === 'FILLET'
    );
  }, [editingFeatureId, document]);

  const [filletMode, setFilletMode] = useState<FilletMode>(() =>
    editingFeature
      ? editingFeature.mode ??
        (editingFeature.variableSpecs && editingFeature.variableSpecs.length > 0
          ? 'VARIABLE'
          : 'CONSTANT')
      : 'CONSTANT'
  );
  const [radiusExpr, setRadiusExpr] = useState<string>(() =>
    editingFeature ? String(editingFeature.radius ?? 2) : '2'
  );
  const [isPickingFaceEdges, setIsPickingFaceEdges] = useState<boolean>(false);
  const [isPickingSetbackVertex, setIsPickingSetbackVertex] = useState<boolean>(false);
  const [tangentPropagation, setTangentPropagation] = useState<boolean>(
    () => editingFeature?.tangentPropagation ?? true
  );
  const [variableDrafts, setVariableDrafts] = useState<VariableSpecDraft[]>(() =>
    buildVariableDraftsFromFeature(editingFeature)
  );
  const [setbackDrafts, setSetbackDrafts] = useState<SetbackVertexDraft[]>(() =>
    buildSetbackDraftsFromFeature(editingFeature)
  );
  const [focusedEdgeId, setFocusedEdgeId] = useState<string | undefined>(
    () => editingFeature?.variableSpecs?.[0]?.edgeRef.persistentId
  );
  const [focusedStationIndex, setFocusedStationIndex] = useState<number | undefined>(undefined);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const v1InputRef = useRef<HTMLInputElement | null>(null);
  const v2InputRef = useRef<HTMLInputElement | null>(null);

  // 若處於編輯既有特徵模式，自動回填既有參數
  useEffect(() => {
    if (editingFeature) {
      const initMode: FilletMode =
        editingFeature.mode ??
        (editingFeature.variableSpecs && editingFeature.variableSpecs.length > 0
          ? 'VARIABLE'
          : 'CONSTANT');
      setFilletMode(initMode);
      setRadiusExpr(String(editingFeature.radius ?? 2));
      setTangentPropagation(editingFeature.tangentPropagation ?? true);

      const restoredSetbackDrafts = buildSetbackDraftsFromFeature(editingFeature);
      setSetbackDrafts(restoredSetbackDrafts);
      const restoredVertices = restoredSetbackDrafts.map((sv) => sv.vertexRef);

      if (editingFeature.variableSpecs && editingFeature.variableSpecs.length > 0) {
        const drafts = buildVariableDraftsFromFeature(editingFeature);
        setVariableDrafts(drafts);
        setFocusedEdgeId(drafts[0]?.edgeRef.persistentId);
        const refs = editingFeature.variableSpecs.map((s) => s.edgeRef);
        setSelectedSubShapes([...refs, ...restoredVertices]);
      } else if (editingFeature.targetEdges && editingFeature.targetEdges.length > 0) {
        setSelectedSubShapes([...editingFeature.targetEdges, ...restoredVertices]);
      } else if (restoredVertices.length > 0) {
        setSelectedSubShapes(restoredVertices);
      }
    }
  }, [editingFeature, setSelectedSubShapes]);

  // 1. 切換至邊線選取模式，卸載時安全復原
  useEffect(() => {
    const currentMode = useCadStore.getState().selectionMode;
    const prevMode = currentMode === 'EDGE' ? 'FACE' : currentMode;
    setSelectionMode('EDGE');
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevMode);
      }
      setPreviewMeshPayload(null);
      setVariableFilletOverlayState(null);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 2. 篩選當前選取之 3D 邊線或面邊界環 (EDGE / FACE) 與縮進頂點 (VERTEX)
  const targetEdges = useMemo(() => {
    if (filletMode === 'VARIABLE') {
      return selectedSubShapes.filter((s) => s.subType === 'EDGE');
    }
    return selectedSubShapes.filter((s) => s.subType === 'EDGE' || s.subType === 'FACE');
  }, [selectedSubShapes, filletMode]);

  const selectedVertices = useMemo(
    () => selectedSubShapes.filter((s) => s.subType === 'VERTEX'),
    [selectedSubShapes]
  );

  const vertexIncidentCandidates = useMemo(() => {
    const map = new Map<string, IncidentEdgeCandidate[]>();
    const edgeRefsOnly = targetEdges.filter((s) => s.subType === 'EDGE');
    for (const vRef of selectedVertices) {
      map.set(
        vRef.persistentId,
        findIncidentEdgesForVertex(vRef, meshPayloads, edgeRefsOnly)
      );
    }
    return map;
  }, [selectedVertices, meshPayloads, targetEdges]);

  // 2.5 變化半徑模式下，自動同步 selectedSubShapes (EDGE) 與 variableDrafts
  useEffect(() => {
    if (filletMode !== 'VARIABLE') return;
    const edgeRefs = selectedSubShapes.filter((s) => s.subType === 'EDGE');

    setVariableDrafts((prev) => {
      const next: VariableSpecDraft[] = [];
      for (const ref of edgeRefs) {
        const existing = prev.find((d) => d.edgeRef.persistentId === ref.persistentId);
        if (existing) {
          next.push({ ...existing, edgeRef: ref });
        } else {
          next.push({
            edgeRef: ref,
            startRadiusExpr: '3',
            endRadiusExpr: '2',
            controlPoints: [],
            transitionMode: 'SMOOTH',
          });
        }
      }
      return next;
    });

    if (edgeRefs.length > 0) {
      setFocusedEdgeId((prevFocus) =>
        prevFocus && edgeRefs.some((r) => r.persistentId === prevFocus)
          ? prevFocus
          : edgeRefs[edgeRefs.length - 1].persistentId
      );
    } else {
      setFocusedEdgeId(undefined);
    }
  }, [selectedSubShapes, filletMode]);

  // 3. 變數表字典映射
  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  // 4. 解析數值
  const parsedRadius = useMemo(() => {
    const res = parseMathExpression(radiusExpr, 'mm', variableMap);
    return res.success && Number.isFinite(res.value) && res.value > 0 ? res.value : 0;
  }, [radiusExpr, variableMap]);

  const parsedVariableSpecs = useMemo((): {
    specs: VariableFilletEdgeSpec[];
    validationError: string | null;
  } => {
    if (filletMode !== 'VARIABLE') {
      return { specs: [], validationError: null };
    }
    const specs: VariableFilletEdgeSpec[] = [];
    for (let i = 0; i < variableDrafts.length; i++) {
      const d = variableDrafts[i];
      const r1Res = parseMathExpression(d.startRadiusExpr, 'mm', variableMap);
      const r2Res = parseMathExpression(d.endRadiusExpr, 'mm', variableMap);
      if (!r1Res.success || !Number.isFinite(r1Res.value) || r1Res.value <= 0) {
        return {
          specs: [],
          validationError: `邊線 <${d.edgeRef.localIndex}> 起點半徑 R1 必須為大於 0 之有限正數`,
        };
      }
      if (!r2Res.success || !Number.isFinite(r2Res.value) || r2Res.value <= 0) {
        return {
          specs: [],
          validationError: `邊線 <${d.edgeRef.localIndex}> 終點半徑 R2 必須為大於 0 之有限正數`,
        };
      }

      const cps: Array<{ u: number; radius: number }> = [];
      for (let k = 0; k < d.controlPoints.length; k++) {
        const cp = d.controlPoints[k];
        const uRes = parseMathExpression(cp.uExpr, 'mm', variableMap);
        const cpRRes = parseMathExpression(cp.radiusExpr, 'mm', variableMap);
        if (!uRes.success || !Number.isFinite(uRes.value) || uRes.value <= 0 || uRes.value >= 1) {
          return {
            specs: [],
            validationError: `邊線 <${d.edgeRef.localIndex}> 站點 #${k + 1} 比例 u 必須嚴格介於 (0, 1)`,
          };
        }
        if (!cpRRes.success || !Number.isFinite(cpRRes.value) || cpRRes.value <= 0) {
          return {
            specs: [],
            validationError: `邊線 <${d.edgeRef.localIndex}> 站點 #${k + 1} 半徑必須為大於 0 之有限正數`,
          };
        }
        cps.push({ u: uRes.value, radius: cpRRes.value });
      }

      specs.push({
        edgeRef: d.edgeRef,
        startRadius: r1Res.value,
        endRadius: r2Res.value,
        controlPoints: cps.length > 0 ? cps : undefined,
        transitionMode: d.transitionMode,
      });
    }
    return { specs, validationError: null };
  }, [filletMode, variableDrafts, variableMap]);

  const getEdgeRadius = useCallback(
    (edgeRef: TopoSubShapeRef): number => {
      if (filletMode === 'VARIABLE') {
        const spec = parsedVariableSpecs.specs.find(
          (s) =>
            s.edgeRef.persistentId === edgeRef.persistentId ||
            s.edgeRef.localIndex === edgeRef.localIndex
        );
        if (spec) {
          return Math.max(spec.startRadius, spec.endRadius);
        }
      }
      return parsedRadius > 0 ? parsedRadius : 2;
    },
    [filletMode, parsedVariableSpecs.specs, parsedRadius]
  );

  // 4.3 同步 selectedSubShapes (VERTEX) 與 Setback 草稿清單，並自動帶入匯聚邊與預設安全縮進距離
  useEffect(() => {
    setSetbackDrafts((prev) => {
      const next: SetbackVertexDraft[] = [];
      for (const vRef of selectedVertices) {
        const existing = prev.find(
          (d) => d.vertexRef.persistentId === vRef.persistentId
        );
        const candidates = vertexIncidentCandidates.get(vRef.persistentId) ?? [];

        if (existing) {
          const nextEdgeDistances =
            existing.edgeDistances.length > 0
              ? existing.edgeDistances
              : candidates.map((cand, idx) => {
                  const dMin = estimateMinimumSetbackDistance(
                    idx,
                    candidates,
                    getEdgeRadius
                  );
                  const safeDefault = Math.max(
                    Number((dMin * 1.25).toFixed(2)),
                    Number((getEdgeRadius(cand.edgeRef) * 2).toFixed(2))
                  );
                  return {
                    edgeRef: cand.edgeRef,
                    distanceExpr: String(safeDefault),
                  };
                });
          next.push({
            ...existing,
            vertexRef: vRef,
            edgeDistances: nextEdgeDistances,
          });
        } else {
          next.push({
            vertexRef: vRef,
            edgeDistances: candidates.map((cand, idx) => {
              const dMin = estimateMinimumSetbackDistance(
                idx,
                candidates,
                getEdgeRadius
              );
              const safeDefault = Math.max(
                Number((dMin * 1.25).toFixed(2)),
                Number((getEdgeRadius(cand.edgeRef) * 2).toFixed(2))
              );
              return {
                edgeRef: cand.edgeRef,
                distanceExpr: String(safeDefault),
              };
            }),
            continuity: 'G1',
            shoulderRatio: 0.65,
            allowQuadFallback: true,
          });
        }
      }
      return next;
    });
  }, [selectedVertices, vertexIncidentCandidates, getEdgeRadius]);

  const parsedSetbackSpecs = useMemo(
    () => evaluateSetbackSpecs(setbackDrafts, vertexIncidentCandidates, getEdgeRadius, variableMap),
    [setbackDrafts, vertexIncidentCandidates, getEdgeRadius, variableMap]
  );

  const radiusProfileKind = useMemo(
    (): FilletRadiusProfileKind =>
      filletMode === 'VARIABLE'
        ? classifyFilletRadiusProfile(parsedVariableSpecs.specs)
        : 'PER_EDGE_CONSTANT',
    [filletMode, parsedVariableSpecs.specs]
  );

  const hasTrueVariableRadius = radiusProfileKind === 'ALONG_EDGE_VARIABLE';
  const isVariableSetbackBlocked = !VARIABLE_SETBACK_UNLOCKED && hasTrueVariableRadius;

  const setbackEdgeLengths = useMemo(() => {
    const lengths: Record<string, number> = {};
    for (const candidates of vertexIncidentCandidates.values()) {
      for (const cand of candidates) {
        if (cand.edgeLength > 0) {
          lengths[cand.edgeRef.persistentId] = cand.edgeLength;
          if (cand.edgeRef.sourceFeatureId) {
            lengths[`${cand.edgeRef.sourceFeatureId}:${cand.edgeRef.localIndex}`] =
              cand.edgeLength;
          }
        }
      }
    }
    return lengths;
  }, [vertexIncidentCandidates]);

  const guardResult = useMemo((): FilletSpecGuardResult => {
    if (filletMode === 'VARIABLE') {
      return validateFilletSpecGuard({
        mode: 'VARIABLE',
        radius: parsedVariableSpecs.specs[0]?.startRadius,
        variableSpecs: parsedVariableSpecs.specs,
        setbackVertices:
          parsedSetbackSpecs.specs.length > 0
            ? parsedSetbackSpecs.specs
            : setbackDrafts.length > 0 && isVariableSetbackBlocked
              ? setbackDrafts.map((sv) => ({
                  vertexRef: sv.vertexRef,
                  edgeDistances: [],
                  continuity: sv.continuity,
                  shoulderRatio: sv.shoulderRatio,
                  allowQuadFallback: sv.allowQuadFallback,
                }))
              : undefined,
        edgeLengths: setbackEdgeLengths,
        variableSetbackUnlocked: VARIABLE_SETBACK_UNLOCKED,
      });
    }
    return validateFilletSpecGuard({
      mode: 'CONSTANT',
      radius: parsedRadius > 0 ? parsedRadius : undefined,
      setbackVertices: parsedSetbackSpecs.specs,
      edgeLengths: setbackEdgeLengths,
      variableSetbackUnlocked: VARIABLE_SETBACK_UNLOCKED,
    });
  }, [
    filletMode,
    parsedRadius,
    parsedVariableSpecs.specs,
    parsedSetbackSpecs.specs,
    setbackDrafts,
    isVariableSetbackBlocked,
    setbackEdgeLengths,
  ]);

  const blockingValidationError = useMemo((): string | null => {
    if (filletMode === 'VARIABLE' && parsedVariableSpecs.validationError) {
      return parsedVariableSpecs.validationError;
    }
    if (!guardResult.valid) {
      return guardResult.message ?? '圓角參數不合法或包含尚未支援的組合。';
    }
    if (parsedSetbackSpecs.validationError) {
      return parsedSetbackSpecs.validationError;
    }
    return null;
  }, [
    filletMode,
    parsedVariableSpecs.validationError,
    guardResult,
    parsedSetbackSpecs.validationError,
  ]);

  const isConfirmDisabled =
    targetEdges.length === 0 ||
    (filletMode === 'CONSTANT' && parsedRadius <= 0) ||
    (filletMode === 'VARIABLE' && parsedVariableSpecs.specs.length === 0) ||
    blockingValidationError !== null;

  // 4.5 同步 3D 視埠站點標記覆蓋層
  useEffect(() => {
    if (filletMode === 'VARIABLE' && parsedVariableSpecs.specs.length > 0) {
      setVariableFilletOverlayState({
        active: true,
        specs: parsedVariableSpecs.specs,
        focusedEdgePersistentId: focusedEdgeId,
        focusedStationIndex,
      });
    } else {
      setVariableFilletOverlayState(null);
    }
  }, [filletMode, parsedVariableSpecs.specs, focusedEdgeId, focusedStationIndex]);

  // 4.6 監聽 3D 視埠站點標記點擊與邊線上快速新增站點事件
  useEffect(() => {
    if (filletMode !== 'VARIABLE') return;
    return subscribeVariableFilletStationClick((ev) => {
      setFocusedEdgeId(ev.edgePersistentId);
      if (ev.stationType === 'V1') {
        setFocusedStationIndex(-1);
        setTimeout(() => v1InputRef.current?.focus(), 0);
      } else if (ev.stationType === 'V2') {
        setFocusedStationIndex(-2);
        setTimeout(() => v2InputRef.current?.focus(), 0);
      } else if (ev.stationType === 'CONTROL') {
        setFocusedStationIndex(ev.controlIndex);
      } else if (ev.stationType === 'ADD_ON_EDGE' && ev.u !== undefined) {
        const uVal = Math.max(0.01, Math.min(0.99, ev.u));
        setVariableDrafts((prev) =>
          prev.map((d) => {
            if (d.edgeRef.persistentId !== ev.edgePersistentId) return d;
            const r1 = parseMathExpression(d.startRadiusExpr, 'mm', variableMap);
            const r2 = parseMathExpression(d.endRadiusExpr, 'mm', variableMap);
            const interpR =
              r1.success && r2.success
                ? Number((r1.value * (1 - uVal) + r2.value * uVal).toFixed(2))
                : 2;
            const newCp: ControlPointDraft = {
              id: `cp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              uExpr: String(Number(uVal.toFixed(3))),
              radiusExpr: String(interpR),
            };
            const updatedCps = [...d.controlPoints, newCp];
            setFocusedStationIndex(updatedCps.length - 1);
            return { ...d, controlPoints: updatedCps };
          })
        );
      }
    });
  }, [filletMode, variableMap]);

  // 切換固定/變化模式
  const handleSwitchMode = (nextMode: FilletMode) => {
    setFilletMode(nextMode);
    setErrorMessage(null);
    if (nextMode === 'VARIABLE') {
      if (isPickingFaceEdges) {
        setIsPickingFaceEdges(false);
        setSelectionMode(isPickingSetbackVertex ? 'VERTEX' : 'EDGE');
      }
      // 過濾掉 FACE 項目，保留 EDGE 與 VERTEX
      const kept = selectedSubShapes.filter(
        (s) => s.subType === 'EDGE' || s.subType === 'VERTEX'
      );
      if (kept.length !== selectedSubShapes.length) {
        setSelectedSubShapes(kept);
      }
    }
  };

  // 移除單一選取項目
  const handleRemoveEdge = (persistentId: string) => {
    setSelectedSubShapes(selectedSubShapes.filter((s) => s.persistentId !== persistentId));
  };

  // 清除全部選取邊線 / 面邊界
  const handleClearEdges = () => {
    setSelectedSubShapes(
      selectedSubShapes.filter((s) => s.subType !== 'EDGE' && s.subType !== 'FACE')
    );
  };

  // 切換「選取面邊界 (Face Edges)」模式
  const handleToggleFaceEdges = () => {
    if (filletMode === 'VARIABLE') return;
    const next = !isPickingFaceEdges;
    setIsPickingFaceEdges(next);
    if (next) {
      setIsPickingSetbackVertex(false);
    }
    setSelectionMode(next ? 'FACE' : 'EDGE');
  };

  // 切換「選取縮進頂點 (VERTEX)」模式（保留既有 EDGE 選取）
  const handleToggleSetbackVertexPicking = () => {
    if (isVariableSetbackBlocked) {
      setIsPickingSetbackVertex(false);
      setStatusMessage('同邊變半徑與退縮接角組合尚未啟用（F01 驗收通過前已停用），無法新增退縮頂點');
      return;
    }
    const next = !isPickingSetbackVertex;
    setIsPickingSetbackVertex(next);
    if (next) {
      setIsPickingFaceEdges(false);
    }
    setSelectionMode(next ? 'VERTEX' : isPickingFaceEdges ? 'FACE' : 'EDGE');
  };

  const handleRemoveSetbackVertex = (vertexPersistentId: string) => {
    setSelectedSubShapes(
      selectedSubShapes.filter((s) => s.persistentId !== vertexPersistentId)
    );
    setSetbackDrafts((prev) =>
      prev.filter((sv) => sv.vertexRef.persistentId !== vertexPersistentId)
    );
  };

  const updateSetbackDraft = useCallback(
    (vertexPersistentId: string, updater: (draft: SetbackVertexDraft) => SetbackVertexDraft) => {
      setSetbackDrafts((prev) =>
        prev.map((d) =>
          d.vertexRef.persistentId === vertexPersistentId ? updater(d) : d
        )
      );
    },
    []
  );

  // 更新變化半徑邊線草稿欄位
  const updateVariableDraft = useCallback(
    (persistentId: string, updater: (draft: VariableSpecDraft) => VariableSpecDraft) => {
      setVariableDrafts((prev) =>
        prev.map((d) => (d.edgeRef.persistentId === persistentId ? updater(d) : d))
      );
    },
    []
  );

  // 一鍵反轉起終點 (Swap V1/V2)
  const handleSwapEndpoints = (persistentId: string) => {
    updateVariableDraft(persistentId, (d) => ({
      ...d,
      startRadiusExpr: d.endRadiusExpr,
      endRadiusExpr: d.startRadiusExpr,
      controlPoints: d.controlPoints
        .map((cp) => {
          const uRes = parseMathExpression(cp.uExpr, 'mm', variableMap);
          const nextU = uRes.success ? Number((1 - uRes.value).toFixed(4)) : 0.5;
          return {
            ...cp,
            uExpr: String(Math.max(0.01, Math.min(0.99, nextU))),
          };
        })
        .reverse(),
    }));
  };

  // 新增中間控制站點
  const handleAddControlPoint = (persistentId: string) => {
    updateVariableDraft(persistentId, (d) => {
      const nextU = d.controlPoints.length === 0 ? 0.5 : 0.25;
      const r1 = parseMathExpression(d.startRadiusExpr, 'mm', variableMap);
      const r2 = parseMathExpression(d.endRadiusExpr, 'mm', variableMap);
      const avgR =
        r1.success && r2.success ? Number(((r1.value + r2.value) / 2).toFixed(2)) : 2;
      const newCp: ControlPointDraft = {
        id: `cp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        uExpr: String(nextU),
        radiusExpr: String(avgR),
      };
      return {
        ...d,
        controlPoints: [...d.controlPoints, newCp],
      };
    });
  };

  // 刪除中間控制站點
  const handleRemoveControlPoint = (persistentId: string, cpId: string) => {
    updateVariableDraft(persistentId, (d) => ({
      ...d,
      controlPoints: d.controlPoints.filter((cp) => cp.id !== cpId),
    }));
  };

  const previewTokenRef = useRef(0);

  useFilletPreviewEffect({
    document,
    filletMode,
    targetEdges,
    parsedRadius,
    parsedVariableSpecs,
    parsedSetbackSpecs,
    hasSetbackDrafts: setbackDrafts.length > 0,
    edgeLengths: setbackEdgeLengths,
    tangentPropagation,
    editingFeatureId,
    editingFeature,
    setPreviewMeshPayload,
    setErrorMessage,
    previewTokenRef,
  });

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  // 6. 確認套用 (✓ / Enter)
  const handleConfirm = async () => {
    if (!document || targetEdges.length === 0) {
      setStatusMessage('請先在視埠中點選至少一條欲倒圓角之邊線');
      return;
    }

    if (filletMode === 'CONSTANT' && parsedRadius <= 0) {
      setStatusMessage('圓角半徑必須為大於 0 之正數');
      return;
    }

    if (filletMode === 'VARIABLE') {
      if (parsedVariableSpecs.validationError) {
        setErrorMessage(parsedVariableSpecs.validationError);
        setStatusMessage(parsedVariableSpecs.validationError);
        return;
      }
      if (parsedVariableSpecs.specs.length === 0) {
        setStatusMessage('請先設定變化半徑圓角邊線參數');
        return;
      }
    }

    if (blockingValidationError) {
      setErrorMessage(blockingValidationError);
      setStatusMessage(blockingValidationError);
      return;
    }

    if (parsedSetbackSpecs.validationError) {
      setErrorMessage(parsedSetbackSpecs.validationError);
      setStatusMessage(parsedSetbackSpecs.validationError);
      return;
    }

    const setbackVerticesPayload =
      parsedSetbackSpecs.specs.length > 0 ? parsedSetbackSpecs.specs : undefined;

    previewTokenRef.current += 1;
    workerPool.cancelPendingPreviews();
    setPreviewMeshPayload(null);
    setVariableFilletOverlayState(null);

    if (editingFeatureId && editingFeature) {
      const updates: Partial<FilletFeature> =
        filletMode === 'VARIABLE'
          ? {
              mode: 'VARIABLE',
              radius: parsedVariableSpecs.specs[0]?.startRadius ?? parsedRadius,
              targetEdges: parsedVariableSpecs.specs.map((s) => s.edgeRef),
              variableSpecs: parsedVariableSpecs.specs,
              tangentPropagation,
              setbackVertices: setbackVerticesPayload,
            }
          : {
              mode: 'CONSTANT',
              radius: parsedRadius,
              targetEdges,
              variableSpecs: undefined,
              tangentPropagation,
              setbackVertices: setbackVerticesPayload,
            };
      updateFeature(editingFeatureId, updates);
      closePropertyManager();
      setSelectedSubShapes([]);
      setStatusMessage(
        filletMode === 'VARIABLE'
          ? `已成功更新變化半徑圓角「${editingFeature.name}」`
          : `已成功更新 3D 圓角「${editingFeature.name}」 (R=${parsedRadius} mm)`
      );
      return;
    }

    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const filletCount = activeBody
      ? activeBody.features.filter((f) => f.type === 'FILLET').length + 1
      : 1;

    const newFillet: FilletFeature =
      filletMode === 'VARIABLE'
        ? {
            id: `fillet-${Date.now()}`,
            name: `變化圓角${filletCount}`,
            type: 'FILLET',
            isVisible: true,
            isSuppressed: false,
            mode: 'VARIABLE',
            radius: parsedVariableSpecs.specs[0]?.startRadius ?? 2,
            targetEdges: parsedVariableSpecs.specs.map((s) => s.edgeRef),
            variableSpecs: parsedVariableSpecs.specs,
            tangentPropagation,
            setbackVertices: setbackVerticesPayload,
          }
        : {
            id: `fillet-${Date.now()}`,
            name: `圓角${filletCount}`,
            type: 'FILLET',
            isVisible: true,
            isSuppressed: false,
            mode: 'CONSTANT',
            radius: parsedRadius,
            targetEdges,
            tangentPropagation,
            setbackVertices: setbackVerticesPayload,
          };

    addFeature(newFillet);
    closePropertyManager();
    setSelectedSubShapes([]);

    try {
      await recomputeDocument();
      setStatusMessage(
        filletMode === 'VARIABLE'
          ? `已成功套用變化半徑 3D 圓角 (${parsedVariableSpecs.specs.length} 條邊線)`
          : `已成功套用 3D 圓角 (R=${parsedRadius} mm)`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`3D 圓角建立失敗: ${msg}`);
    }
  };

  // 7. 取消放棄 (✗ / Esc)
  const handleCancel = () => {
    previewTokenRef.current += 1;
    workerPool.cancelPendingPreviews();
    setPreviewMeshPayload(null);
    setVariableFilletOverlayState(null);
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

  const focusedDraft = useMemo(() => {
    if (variableDrafts.length === 0) return undefined;
    return (
      variableDrafts.find((d) => d.edgeRef.persistentId === focusedEdgeId) ?? variableDrafts[0]
    );
  }, [variableDrafts, focusedEdgeId]);

  return {
    handleConfirm,
    handleCancel,
    activePropertyManager,
    handleSwitchMode,
    filletMode,
    targetEdges,
    handleClearEdges,
    handleToggleFaceEdges,
    isPickingFaceEdges,
    focusedDraft,
    setFocusedEdgeId,
    setFocusedStationIndex,
    handleRemoveEdge,
    parsedRadius,
    radiusExpr,
    setRadiusExpr,
    tangentPropagation,
    setTangentPropagation,
    handleSwapEndpoints,
    variableMap,
    v1InputRef,
    updateVariableDraft,
    v2InputRef,
    handleAddControlPoint,
    focusedStationIndex,
    handleRemoveControlPoint,
    setbackDrafts,
    handleToggleSetbackVertexPicking,
    isPickingSetbackVertex,
    handleRemoveSetbackVertex,
    parsedSetbackSpecs,
    updateSetbackDraft,
    hasTrueVariableRadius,
    radiusProfileKind,
    isVariableSetbackBlocked,
    variableSetbackUnlocked: VARIABLE_SETBACK_UNLOCKED,
    guardResult,
    blockingValidationError,
    isConfirmDisabled,
    errorMessage: blockingValidationError ?? errorMessage,
  };
}
