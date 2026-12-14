/**
 * SolidWorks 風格 3D 邊界倒角屬性面板 (Chamfer3DPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/Chamfer3DPropertyManager.tsx
 *
 * 規格：
 * 1. 綠勾 ✓ 與紅叉 ✗ 確認控制列
 * 2. 邊線選取清單：即時同步視埠中 selectedSubShapes (EDGE)，支援點擊移除單一參照或一鍵清除
 * 3. 支援「等距離 (Equal Distance)」與「雙距離非對稱 (Two Distances)」模式切換
 * 4. 雙距離模式支援「參照面 (Reference Face)」切換點選與「反轉方向 (對調 D1 / D2)」按鈕 (P1-06)
 * 5. 距離輸入框：支援全域變數與純手寫 mathExpressionParser 算式解析
 * 6. 即時琥珀色半透明預覽 (CADWorker.generateFeaturePreview)
 * 7. 自動將視埠切換至 'EDGE' 選取模式，卸載時安全復原
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Check, X, Scissors, Trash2, Layers, AlertCircle, ArrowLeftRight } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { ChamferFeature } from '../../types/features';
import { TopoSubShapeRef } from '../../types/tnp';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import { workerPool } from '../../workers/workerPool';

export const Chamfer3DPropertyManager: React.FC = () => {
  const { activePropertyManager, closePropertyManager, registerPropertyManagerCallbacks, setStatusMessage } = useUIStore();
  const {
    document,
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
    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find((f): f is ChamferFeature => f.id === editingFeatureId && f.type === 'CHAMFER');
  }, [editingFeatureId, document]);

  const [hasTwoDistances, setHasTwoDistances] = useState<boolean>(false);
  const [distanceExpr, setDistanceExpr] = useState<string>('1.5');
  const [distance2Expr, setDistance2Expr] = useState<string>('1.5');
  const [refFaceSubShapeRef, setRefFaceSubShapeRef] = useState<TopoSubShapeRef | undefined>(undefined);
  const [isPickingRefFace, setIsPickingRefFace] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // 若處於編輯既有特徵模式，自動回填既有參數
  useEffect(() => {
    if (editingFeature) {
      setDistanceExpr(String(editingFeature.distance));
      const isAsym = editingFeature.distance2 !== undefined && editingFeature.distance2 !== editingFeature.distance;
      setHasTwoDistances(isAsym);
      setDistance2Expr(String(editingFeature.distance2 ?? editingFeature.distance));
      setRefFaceSubShapeRef(editingFeature.refFaceSubShapeRef);
      if (editingFeature.targetEdges && editingFeature.targetEdges.length > 0) {
        setSelectedSubShapes([...editingFeature.targetEdges]);
      }
    }
  }, [editingFeature, setSelectedSubShapes]);

  // 1. 切換至邊線選取模式，卸載時安全復原（僅當已無活躍 PropertyManager 時復原，消除面板切換競態 P3-06）
  useEffect(() => {
    const currentMode = useCadStore.getState().selectionMode;
    const prevMode = currentMode === 'EDGE' ? 'FACE' : currentMode;
    setSelectionMode('EDGE');
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevMode);
      }
      setPreviewMeshPayload(null);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 若取消雙距離模式，停止參照面點選並復原邊線選取模式
  useEffect(() => {
    if (!hasTwoDistances && isPickingRefFace) {
      setIsPickingRefFace(false);
      setSelectionMode('EDGE');
    }
  }, [hasTwoDistances, isPickingRefFace, setSelectionMode]);

  // 當於雙距離模式在視埠點選 FACE 時，擷取為參照面並自動切回 EDGE 選取
  useEffect(() => {
    if (!hasTwoDistances) return;
    const pickedFaces = selectedSubShapes.filter((s) => s.subType === 'FACE');
    if (pickedFaces.length > 0) {
      const latestFace = pickedFaces[pickedFaces.length - 1];
      setRefFaceSubShapeRef(latestFace);
      setSelectedSubShapes(selectedSubShapes.filter((s) => s.subType !== 'FACE'));
      setIsPickingRefFace(false);
      setSelectionMode('EDGE');
    }
  }, [hasTwoDistances, selectedSubShapes, setSelectedSubShapes, setSelectionMode]);

  // 2. 篩選當前選取之 3D 邊線
  const targetEdges = useMemo(() => {
    return selectedSubShapes.filter((s) => s.subType === 'EDGE');
  }, [selectedSubShapes]);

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
  const parsedDistance = useMemo(() => {
    const res = parseMathExpression(distanceExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 0;
  }, [distanceExpr, variableMap]);

  const parsedDistance2 = useMemo(() => {
    if (!hasTwoDistances) return undefined;
    const res = parseMathExpression(distance2Expr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : parsedDistance;
  }, [hasTwoDistances, distance2Expr, parsedDistance, variableMap]);

  // 移除單一選取邊線
  const handleRemoveEdge = (persistentId: string) => {
    setSelectedSubShapes(selectedSubShapes.filter((s) => s.persistentId !== persistentId));
  };

  // 清除全部選取邊線
  const handleClearEdges = () => {
    setSelectedSubShapes(selectedSubShapes.filter((s) => s.subType !== 'EDGE'));
  };

  // 切換參照面視埠選取模式
  const handleTogglePickRefFace = () => {
    const next = !isPickingRefFace;
    setIsPickingRefFace(next);
    setSelectionMode(next ? 'FACE' : 'EDGE');
  };

  // 對調距離 1 與距離 2 (反轉非對稱方向)
  const handleSwapDistances = () => {
    const prev1 = distanceExpr;
    const prev2 = distance2Expr;
    setDistanceExpr(prev2);
    setDistance2Expr(prev1);
  };

  const previewTokenRef = useRef(0);

  // 5. 即時更新黃色半透明預覽
  useEffect(() => {
    if (!document || targetEdges.length === 0 || parsedDistance <= 0) {
      setPreviewMeshPayload(null);
      setErrorMessage(null);
      return;
    }

    const currentToken = ++previewTokenRef.current;

    const tempChamfer: ChamferFeature = {
      id: editingFeatureId ?? `chamfer-preview-${Date.now()}`,
      name: editingFeature ? editingFeature.name : '倒角預覽',
      type: 'CHAMFER',
      isVisible: true,
      isSuppressed: false,
      distance: parsedDistance,
      distance2: parsedDistance2,
      targetEdges,
      refFaceSubShapeRef: hasTwoDistances ? refFaceSubShapeRef : undefined,
    };

    const timer = window.setTimeout(() => {
      if (previewTokenRef.current !== currentToken) return;
      workerPool
        .scheduleFeaturePreview(document, tempChamfer)
        .then((payload: TransferableMeshPayload | null) => {
          if (previewTokenRef.current === currentToken) {
            if (payload) {
              setPreviewMeshPayload(payload);
              setErrorMessage(null);
            } else {
              setPreviewMeshPayload(null);
              setErrorMessage('倒角距離可能超出邊線鄰域或相鄰表面邊界');
            }
          }
        })
        .catch((err: unknown) => {
          if (previewTokenRef.current === currentToken) {
            const msg = err instanceof Error ? err.message : String(err);
            setErrorMessage(msg);
            setPreviewMeshPayload(null);
          }
        });
    }, 200);

    return () => {
      window.clearTimeout(timer);
      workerPool.cancelPendingPreviews();
    };
  }, [
    document,
    targetEdges,
    parsedDistance,
    parsedDistance2,
    hasTwoDistances,
    refFaceSubShapeRef,
    editingFeatureId,
    editingFeature,
    setPreviewMeshPayload,
  ]);

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  // 6. 確認套用 (✓ / Enter)
  const handleConfirm = async () => {
    if (!document || targetEdges.length === 0 || parsedDistance <= 0) {
      if (targetEdges.length === 0) {
        setStatusMessage('請先在視埠中點選至少一條欲倒角之邊線');
      } else if (parsedDistance <= 0) {
        setStatusMessage('倒角距離必須為大於 0 之正數');
      }
      return;
    }

    setPreviewMeshPayload(null);

    if (editingFeatureId && editingFeature) {
      updateFeature(editingFeatureId, {
        distance: parsedDistance,
        distance2: parsedDistance2,
        targetEdges,
        refFaceSubShapeRef: hasTwoDistances ? refFaceSubShapeRef : undefined,
      });
      closePropertyManager();
      setSelectedSubShapes([]);
      setStatusMessage(`已成功更新 3D 倒角「${editingFeature.name}」 (D=${parsedDistance} mm)`);
      return;
    }

    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const chamferCount = activeBody ? activeBody.features.filter((f) => f.type === 'CHAMFER').length + 1 : 1;

    const newChamfer: ChamferFeature = {
      id: `chamfer-${Date.now()}`,
      name: `倒角${chamferCount}`,
      type: 'CHAMFER',
      isVisible: true,
      isSuppressed: false,
      distance: parsedDistance,
      distance2: parsedDistance2,
      targetEdges,
      refFaceSubShapeRef: hasTwoDistances ? refFaceSubShapeRef : undefined,
    };

    addFeature(newChamfer);
    closePropertyManager();
    setSelectedSubShapes([]);

    try {
      await recomputeDocument();
      setStatusMessage(`已成功套用 3D 倒角 (D=${parsedDistance} mm)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`3D 倒角建立失敗: ${msg}`);
    }
  };

  // 7. 取消放棄 (✗ / Esc)
  const handleCancel = () => {
    setPreviewMeshPayload(null);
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

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* 經典綠勾 ✓ / 紅叉 ✗ 確認控制列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={handleConfirm}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
            title="確認套用 (Enter / ✓)"
            aria-label="確認套用"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
            title="放棄取消 (Esc / ✗)"
            aria-label="放棄取消"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>

        <div className="font-semibold text-slate-200 text-xs truncate max-w-[170px] flex items-center gap-1.5">
          <Scissors className="w-4 h-4 text-cyan-300" />
          <span>{activePropertyManager?.title || '倒角 (Chamfer)'}</span>
        </div>
      </div>

      <div className="p-3 space-y-4">
        {/* 選取項目清單 (Items to Chamfer) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-cyan-300" />
              要倒角的項目 (邊線)
            </span>
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-cyan-300">{targetEdges.length} 條已選取</span>
              {targetEdges.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearEdges}
                  className="text-slate-400 hover:text-rose-400 text-[10px] underline"
                >
                  清除
                </button>
              )}
            </div>
          </div>

          <div className="min-h-[56px] max-h-32 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
            {targetEdges.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1.5 leading-relaxed text-center">
                請在 3D 視埠中點選要倒角的實體邊線
              </div>
            ) : (
              targetEdges.map((edge) => (
                <div
                  key={edge.persistentId}
                  className="flex items-center justify-between px-2 py-1 bg-slate-800 hover:bg-slate-750 rounded text-slate-300 text-[11px] group"
                >
                  <span className="font-mono text-cyan-300">邊線 &lt;{edge.localIndex}&gt;</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveEdge(edge.persistentId)}
                    className="text-slate-500 hover:text-rose-400 opacity-60 group-hover:opacity-100 transition-opacity"
                    title="移除此邊線"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        {/* 倒角參數 (Chamfer Parameters) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span>倒角類型</span>
            <label className="flex items-center gap-1.5 cursor-pointer text-[10px] text-slate-400 hover:text-slate-200">
              <input
                type="checkbox"
                checked={hasTwoDistances}
                onChange={(e) => setHasTwoDistances(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-cyan-500 focus:ring-0"
              />
              <span>雙距離 (非對稱)</span>
            </label>
          </div>

          <div>
            <div className="flex justify-between text-slate-400 text-[11px] mb-1">
              <span>距離 {hasTwoDistances ? '1' : ''} (Distance)</span>
              <span className="text-cyan-300 font-mono">{parsedDistance.toFixed(2)} mm</span>
            </div>
            <div className="flex items-center space-x-1.5">
              <input
                type="text"
                value={distanceExpr}
                onChange={(e) => setDistanceExpr(e.target.value)}
                placeholder="1.5 mm"
                className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-cyan-500 font-mono"
              />
              <span className="text-slate-400 text-xs shrink-0">mm</span>
            </div>
          </div>

          {hasTwoDistances && (
            <>
              <div>
                <div className="flex justify-between text-slate-400 text-[11px] mb-1">
                  <span>距離 2 (Distance 2)</span>
                  <span className="text-cyan-300 font-mono">{(parsedDistance2 ?? parsedDistance).toFixed(2)} mm</span>
                </div>
                <div className="flex items-center space-x-1.5">
                  <input
                    type="text"
                    value={distance2Expr}
                    onChange={(e) => setDistance2Expr(e.target.value)}
                    placeholder="1.5 mm"
                    className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-cyan-500 font-mono"
                  />
                  <span className="text-slate-400 text-xs shrink-0">mm</span>
                </div>
              </div>

              {/* 反轉方向 (對調 D1 / D2) */}
              <button
                type="button"
                onClick={handleSwapDistances}
                className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-slate-900 hover:bg-slate-750 border border-slate-700 text-slate-200 text-[11px] transition-colors"
                title="對調距離 1 與距離 2"
              >
                <ArrowLeftRight className="w-3.5 h-3.5 text-cyan-300" />
                <span>反轉方向 (對調 D1 / D2)</span>
              </button>

              {/* 參照面 (Reference Face) 選取欄 */}
              <div className="space-y-1.5 pt-1 border-t border-slate-750/80">
                <div className="flex items-center justify-between text-[11px] text-slate-300 font-semibold">
                  <span>參照面 (Reference Face)</span>
                  {refFaceSubShapeRef && (
                    <button
                      type="button"
                      onClick={() => setRefFaceSubShapeRef(undefined)}
                      className="text-slate-400 hover:text-rose-400 text-[10px] underline"
                    >
                      清除
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleTogglePickRefFace}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded border text-[11px] transition-colors ${
                    isPickingRefFace
                      ? 'bg-cyan-950/60 border-cyan-400 text-cyan-200'
                      : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  {refFaceSubShapeRef ? (
                    <span className="font-mono text-cyan-300">
                      表面 &lt;{refFaceSubShapeRef.localIndex}&gt;
                    </span>
                  ) : (
                    <span className="text-slate-400 italic">
                      {isPickingRefFace ? '請於視埠中點選相鄰表面...' : '點擊切換視埠點選參照面'}
                    </span>
                  )}
                  <span className="text-[10px] text-cyan-400 shrink-0 ml-2">
                    {isPickingRefFace ? '選面中' : '選取'}
                  </span>
                </button>
              </div>
            </>
          )}
        </div>

        {/* 錯誤警告訊息 */}
        {errorMessage && (
          <div className="flex items-start gap-1.5 p-2 rounded bg-rose-950/60 border border-rose-800/80 text-rose-300 text-[11px] leading-tight">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}
      </div>
    </div>
  );
};
