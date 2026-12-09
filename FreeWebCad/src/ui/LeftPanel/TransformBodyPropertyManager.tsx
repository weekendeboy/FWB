/**
 * SolidWorks / FreeCAD 風格 3D 實體移動 / 旋轉 / 複製屬性面板 (TransformBodyPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/TransformBodyPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列 (PropertyManagerHeader)
 * 2. 支援變換整個累積實體或指定獨立特徵實體 (sourceFeatureIds)
 * 3. 支援「移動原實體」或「複製為獨立新實體 (copyBody)」切換
 * 4. XYZ 平移 (mm) 與繞支點 (pivot) 之 XYZ 歐拉旋轉角度 (deg)，支援數學算式與全域變數
 * 5. 與視埠 3D Triad TransformDraggerGizmo 雙向即時連動 (60 FPS 拖曳同步數值，放開觸發精確 B-Rep 預覽)
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Move, RotateCw, Copy, Crosshair, RotateCcw, Layers } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import {
  FeatureNode,
  MoveCopyBodyFeature,
  isSolidFeature,
} from '../../types/features';
import { Vector3D } from '../../types/math';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import { workerPool } from '../../workers/workerPool';
import { PropertyManagerHeader } from './components/PropertyManagerHeader';
import {
  publishTransformGizmoState,
  subscribeMoveBodyGizmoChange,
  cleanZeroNumber,
} from '../../viewport/scene/TransformDraggerGizmo';

function computeTargetBoundingBoxCenter(
  payloads: TransferableMeshPayload[],
  sourceIds: string[]
): Vector3D {
  const matched =
    sourceIds.length > 0
      ? payloads.filter((p) => sourceIds.includes(p.featureId))
      : payloads;
  const list = matched.length > 0 ? matched : payloads;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const p of list) {
    if (!p.boundingBox) continue;
    const { min, max } = p.boundingBox;
    if (
      !Number.isFinite(min.x) ||
      !Number.isFinite(max.x) ||
      (min.x === 0 && max.x === 0 && min.y === 0 && max.y === 0 && min.z === 0 && max.z === 0)
    ) {
      continue;
    }
    minX = Math.min(minX, min.x);
    minY = Math.min(minY, min.y);
    minZ = Math.min(minZ, min.z);
    maxX = Math.max(maxX, max.x);
    maxY = Math.max(maxY, max.y);
    maxZ = Math.max(maxZ, max.z);
  }

  if (!Number.isFinite(minX)) {
    return { x: 0, y: 0, z: 0 };
  }

  return {
    x: cleanZeroNumber(Math.round(((minX + maxX) / 2) * 1000) / 1000),
    y: cleanZeroNumber(Math.round(((minY + maxY) / 2) * 1000) / 1000),
    z: cleanZeroNumber(Math.round(((minZ + maxZ) / 2) * 1000) / 1000),
  };
}

export const TransformBodyPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    meshPayloads,
    addFeature,
    updateFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const body =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return body?.features.find(
      (f): f is MoveCopyBodyFeature => f.id === editingFeatureId && f.type === 'MOVE_BODY'
    );
  }, [editingFeatureId, document]);

  const upstreamSolidFeatures = useMemo<FeatureNode[]>(() => {
    if (!document) return [];
    const body =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!body) return [];
    const rIdx = document.rollbackIndex;
    const effective =
      rIdx >= 0 && rIdx < body.features.length ? body.features.slice(0, rIdx + 1) : body.features;
    const limitIdx = editingFeatureId
      ? effective.findIndex((f) => f.id === editingFeatureId)
      : effective.length;
    const sliced = limitIdx >= 0 ? effective.slice(0, limitIdx) : effective;
    return sliced.filter((f) => isSolidFeature(f) && !f.isSuppressed);
  }, [document, editingFeatureId]);

  const initialSourceIds = useMemo<string[]>(() => {
    if (editingFeature?.sourceFeatureIds) {
      return [...editingFeature.sourceFeatureIds];
    }
    const dataIds = activePropertyManager?.data?.sourceFeatureIds;
    if (Array.isArray(dataIds)) {
      return dataIds.filter((id): id is string => typeof id === 'string');
    }
    return [];
  }, [editingFeature, activePropertyManager?.data]);

  const [sourceFeatureIds, setSourceFeatureIds] = useState<string[]>(initialSourceIds);
  const [copyBody, setCopyBody] = useState<boolean>(Boolean(editingFeature?.copyBody));

  const [txExpr, setTxExpr] = useState<string>(
    editingFeature ? String(editingFeature.translation.x) : '0'
  );
  const [tyExpr, setTyExpr] = useState<string>(
    editingFeature ? String(editingFeature.translation.y) : '0'
  );
  const [tzExpr, setTzExpr] = useState<string>(
    editingFeature ? String(editingFeature.translation.z) : '0'
  );

  const [rxExpr, setRxExpr] = useState<string>(
    editingFeature?.rotationEulerDeg ? String(editingFeature.rotationEulerDeg.x) : '0'
  );
  const [ryExpr, setRyExpr] = useState<string>(
    editingFeature?.rotationEulerDeg ? String(editingFeature.rotationEulerDeg.y) : '0'
  );
  const [rzExpr, setRzExpr] = useState<string>(
    editingFeature?.rotationEulerDeg ? String(editingFeature.rotationEulerDeg.z) : '0'
  );

  const initialPivot = useMemo(() => {
    if (editingFeature?.pivot) return editingFeature.pivot;
    return computeTargetBoundingBoxCenter(meshPayloads, initialSourceIds);
  }, [editingFeature, meshPayloads, initialSourceIds]);

  const [pivot, setPivot] = useState<Vector3D>(initialPivot);
  const [previewCommitTick, setPreviewCommitTick] = useState(0);
  const suppressPreviewRef = useRef(false);
  const isGizmoDraggingRef = useRef(false);

  // 回填編輯特徵參數
  useEffect(() => {
    if (editingFeature) {
      setSourceFeatureIds([...(editingFeature.sourceFeatureIds ?? [])]);
      setCopyBody(Boolean(editingFeature.copyBody));
      setTxExpr(String(editingFeature.translation.x));
      setTyExpr(String(editingFeature.translation.y));
      setTzExpr(String(editingFeature.translation.z));
      setRxExpr(String(editingFeature.rotationEulerDeg?.x ?? 0));
      setRyExpr(String(editingFeature.rotationEulerDeg?.y ?? 0));
      setRzExpr(String(editingFeature.rotationEulerDeg?.z ?? 0));
      if (editingFeature.pivot) {
        setPivot({ ...editingFeature.pivot });
      }
    }
  }, [editingFeature]);

  // 變數表映射
  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const parseLinear = (expr: string): number => {
    const res = parseMathExpression(expr, 'mm', variableMap);
    return res.success && Number.isFinite(res.value) ? res.value : 0;
  };
  const parseAngle = (expr: string): number => {
    const res = parseMathExpression(expr, 'deg', variableMap);
    return res.success && Number.isFinite(res.value) ? res.value : 0;
  };

  const translation = useMemo<Vector3D>(
    () => ({
      x: parseLinear(txExpr),
      y: parseLinear(tyExpr),
      z: parseLinear(tzExpr),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [txExpr, tyExpr, tzExpr, variableMap]
  );

  const rotationEulerDeg = useMemo<Vector3D>(
    () => ({
      x: parseAngle(rxExpr),
      y: parseAngle(ryExpr),
      z: parseAngle(rzExpr),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rxExpr, ryExpr, rzExpr, variableMap]
  );

  // 發布 3D Triad Gizmo 狀態至 CADViewport
  useEffect(() => {
    if (isGizmoDraggingRef.current) return;
    publishTransformGizmoState({
      mode: 'MOVE_BODY',
      pivot,
      translation,
      rotationEulerDeg,
      copyBody,
      sourceFeatureIds,
    });
  }, [pivot, translation, rotationEulerDeg, copyBody, sourceFeatureIds]);

  // 訂閱來自 CADViewport 3D Triad Gizmo 的即時拖曳回傳
  useEffect(() => {
    return subscribeMoveBodyGizmoChange((ev) => {
      if (!ev.isFinal) {
        isGizmoDraggingRef.current = true;
        suppressPreviewRef.current = true;
      } else {
        isGizmoDraggingRef.current = false;
        suppressPreviewRef.current = false;
      }

      setTxExpr(String(ev.translation.x));
      setTyExpr(String(ev.translation.y));
      setTzExpr(String(ev.translation.z));
      setRxExpr(String(ev.rotationEulerDeg.x));
      setRyExpr(String(ev.rotationEulerDeg.y));
      setRzExpr(String(ev.rotationEulerDeg.z));

      if (ev.isFinal) {
        setPreviewCommitTick((t) => t + 1);
      }
    });
  }, []);

  // 卸載時關閉 Gizmo 與預覽網格
  useEffect(() => {
    return () => {
      publishTransformGizmoState(null);
      setPreviewMeshPayload(null);
    };
  }, [setPreviewMeshPayload]);

  // 觸發 Worker 即時預覽（拖曳過程中暫緩 Worker 呼叫以維持 60 FPS 矩陣預覽，pointerup 後自動重算 B-Rep 預覽）
  const previewTokenRef = useRef(0);
  useEffect(() => {
    if (!document || suppressPreviewRef.current) {
      return;
    }

    const currentToken = ++previewTokenRef.current;

    const tempMove: MoveCopyBodyFeature = {
      id: editingFeatureId ?? `move-preview-${Date.now()}`,
      name: editingFeature ? editingFeature.name : '移動預覽',
      type: 'MOVE_BODY',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: sourceFeatureIds.length > 0 ? sourceFeatureIds : undefined,
      translation,
      rotationEulerDeg,
      pivot,
      copyBody,
    };

    workerPool
      .getCADWorker()
      .generateFeaturePreview(document, tempMove)
      .then((payload: TransferableMeshPayload | null) => {
        if (previewTokenRef.current === currentToken) {
          setPreviewMeshPayload(payload);
        }
      })
      .catch((err: unknown) => {
        console.warn('TransformBodyPropertyManager: preview failed', err);
      });
  }, [
    document,
    sourceFeatureIds,
    translation,
    rotationEulerDeg,
    pivot,
    copyBody,
    previewCommitTick,
    editingFeatureId,
    editingFeature,
    setPreviewMeshPayload,
  ]);

  const toggleSourceFeature = (featId: string) => {
    setSourceFeatureIds((prev) => {
      const next = prev.includes(featId) ? prev.filter((id) => id !== featId) : [...prev, featId];
      setPivot(computeTargetBoundingBoxCenter(meshPayloads, next));
      return next;
    });
  };

  const handleResetTransform = () => {
    setTxExpr('0');
    setTyExpr('0');
    setTzExpr('0');
    setRxExpr('0');
    setRyExpr('0');
    setRzExpr('0');
  };

  const handleResetPivot = () => {
    setPivot(computeTargetBoundingBoxCenter(meshPayloads, sourceFeatureIds));
  };

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  const handleConfirm = async () => {
    if (!document) {
      closePropertyManager();
      return;
    }

    publishTransformGizmoState(null);
    setPreviewMeshPayload(null);

    if (editingFeatureId && editingFeature) {
      updateFeature(editingFeatureId, {
        sourceFeatureIds: sourceFeatureIds.length > 0 ? sourceFeatureIds : undefined,
        translation,
        rotationEulerDeg,
        pivot,
        copyBody,
      });
      closePropertyManager();
      setStatusMessage(`已更新「${editingFeature.name}」`);
      return;
    }

    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const moveCount = activeBody
      ? activeBody.features.filter((f) => f.type === 'MOVE_BODY').length + 1
      : 1;

    const newMoveFeature: MoveCopyBodyFeature = {
      id: `move-body-${Date.now()}`,
      name: copyBody ? `複製移動實體${moveCount}` : `移動旋轉實體${moveCount}`,
      type: 'MOVE_BODY',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: sourceFeatureIds.length > 0 ? sourceFeatureIds : undefined,
      translation,
      rotationEulerDeg,
      pivot,
      copyBody,
    };

    addFeature(newMoveFeature);
    closePropertyManager();
    await recomputeDocument();
    setStatusMessage(`已套用「${newMoveFeature.name}」`);
  };

  const handleCancel = () => {
    publishTransformGizmoState(null);
    setPreviewMeshPayload(null);
    closePropertyManager();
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

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      <PropertyManagerHeader
        title={activePropertyManager?.title || '移動/複製實體 (Move / Transform)'}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
        confirmTestId="move-body-confirm-btn"
        cancelTestId="move-body-cancel-btn"
        icon={<Move className="w-4 h-4 text-sky-400" />}
      />

      <div className="p-3 space-y-3.5">
        {/* 操作提示 */}
        <div className="px-2.5 py-1.5 rounded bg-sky-950/40 border border-sky-500/30 text-[11px] text-sky-200 leading-relaxed">
          拖曳視埠 3D 三軸箭頭、雙軸平面方塊或旋轉圓環。預設吸附 1mm / 5°（Shift 粗調 5mm / 15°，Alt 0.01 微調）。
        </div>

        {/* 目標實體選取 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-amber-400" />
              變換目標實體 (Target Bodies)
            </span>
            <span className="text-[10px] text-slate-400">
              {sourceFeatureIds.length === 0 ? '全部累積實體' : `已選 ${sourceFeatureIds.length} 項`}
            </span>
          </div>

          {upstreamSolidFeatures.length > 0 && (
            <div className="max-h-28 overflow-y-auto space-y-1 bg-slate-900/80 rounded p-1.5 border border-slate-700/70">
              <label className="flex items-center gap-2 px-1 py-0.5 rounded hover:bg-slate-800 cursor-pointer text-[11px]">
                <input
                  type="checkbox"
                  checked={sourceFeatureIds.length === 0}
                  onChange={() => {
                    setSourceFeatureIds([]);
                    setPivot(computeTargetBoundingBoxCenter(meshPayloads, []));
                  }}
                  className="rounded border-slate-600 bg-slate-800 text-sky-500"
                />
                <span className="text-slate-200 font-medium">整個累積實體 (Entire Body)</span>
              </label>
              {upstreamSolidFeatures.map((feat) => (
                <label
                  key={feat.id}
                  className="flex items-center gap-2 px-1 py-0.5 rounded hover:bg-slate-800 cursor-pointer text-[11px]"
                >
                  <input
                    type="checkbox"
                    checked={sourceFeatureIds.includes(feat.id)}
                    onChange={() => toggleSourceFeature(feat.id)}
                    className="rounded border-slate-600 bg-slate-800 text-sky-500"
                  />
                  <span className="text-slate-300 truncate">{feat.name}</span>
                </label>
              ))}
            </div>
          )}

          {/* 複製開關 */}
          <label className="flex items-center justify-between pt-1 cursor-pointer">
            <span className="flex items-center gap-1.5 text-[11px] text-slate-200">
              <Copy className="w-3.5 h-3.5 text-emerald-400" />
              複製產生獨立本體 (Copy Body)
            </span>
            <input
              type="checkbox"
              data-testid="move-body-copy-checkbox"
              checked={copyBody}
              onChange={(e) => setCopyBody(e.target.checked)}
              className="rounded border-slate-600 bg-slate-800 text-emerald-500"
            />
          </label>
        </div>

        {/* 平移 Translation (mm) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Move className="w-3.5 h-3.5 text-sky-400" />
              空間平移 (Translation)
            </span>
            <button
              type="button"
              onClick={handleResetTransform}
              className="flex items-center gap-1 text-[10px] text-slate-400 hover:text-white px-1.5 py-0.5 rounded hover:bg-slate-700"
              title="歸零所有平移與旋轉"
            >
              <RotateCcw className="w-3 h-3" />
              <span>歸零</span>
            </button>
          </div>

          {(
            [
              { label: 'ΔX', value: txExpr, setter: setTxExpr, color: 'text-rose-400', testId: 'move-body-tx' },
              { label: 'ΔY', value: tyExpr, setter: setTyExpr, color: 'text-emerald-400', testId: 'move-body-ty' },
              { label: 'ΔZ', value: tzExpr, setter: setTzExpr, color: 'text-blue-400', testId: 'move-body-tz' },
            ] as const
          ).map((item) => (
            <div key={item.label} className="flex items-center gap-2">
              <span className={`w-7 font-mono font-bold text-xs ${item.color}`}>{item.label}</span>
              <input
                type="text"
                data-testid={item.testId}
                value={item.value}
                onChange={(e) => item.setter(e.target.value)}
                className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-sky-500"
              />
              <span className="text-[10px] text-slate-500 w-6">mm</span>
            </div>
          ))}
        </div>

        {/* 旋轉 Rotation Euler XYZ (deg) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <RotateCw className="w-3.5 h-3.5 text-amber-400" />
              繞支點歐拉旋轉 (Rotation XYZ)
            </span>
          </div>

          {(
            [
              { label: 'Rx', value: rxExpr, setter: setRxExpr, color: 'text-rose-400', testId: 'move-body-rx' },
              { label: 'Ry', value: ryExpr, setter: setRyExpr, color: 'text-emerald-400', testId: 'move-body-ry' },
              { label: 'Rz', value: rzExpr, setter: setRzExpr, color: 'text-blue-400', testId: 'move-body-rz' },
            ] as const
          ).map((item) => (
            <div key={item.label} className="flex items-center gap-2">
              <span className={`w-7 font-mono font-bold text-xs ${item.color}`}>{item.label}</span>
              <input
                type="text"
                data-testid={item.testId}
                value={item.value}
                onChange={(e) => item.setter(e.target.value)}
                className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-sky-500"
              />
              <span className="text-[10px] text-slate-500 w-6">deg</span>
            </div>
          ))}

          {/* 旋轉支點顯示與重設 */}
          <div className="pt-1.5 border-t border-slate-700/70 flex items-center justify-between text-[10px] text-slate-400">
            <span className="flex items-center gap-1 font-mono truncate">
              <Crosshair className="w-3 h-3 text-slate-400 shrink-0" />
              支點: ({pivot.x.toFixed(1)}, {pivot.y.toFixed(1)}, {pivot.z.toFixed(1)})
            </span>
            <button
              type="button"
              onClick={handleResetPivot}
              className="text-sky-400 hover:text-sky-300 shrink-0 ml-2"
              title="重設支點為目標實體包圍盒質心"
            >
              重設質心
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
