/**
 * SolidWorks 風格 3D 薄殼掏空屬性面板 (ShellPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/ShellPropertyManager.tsx
 *
 * 規格：
 * 1. 綠勾 ✓ 與紅叉 ✗ 確認控制列
 * 2. 表面選取清單：即時同步視埠中 selectedSubShapes (FACE)，做為移除之開口面
 * 3. 薄殼壁厚輸入框：支援全域變數與純手寫 mathExpressionParser 算式解析
 * 4. 支援「向內掏空 (預設)」與「向外薄殼 (Shell Outward)」
 * 5. 即時琥珀色半透明預覽 (CADWorker.generateFeaturePreview)
 * 6. 自動將視埠切換至 'FACE' 選取模式，卸載時安全復原
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Check, X, Box, Trash2, Layers, AlertCircle } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { ThickSolidFeature } from '../../types/features';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import { workerPool } from '../../workers/workerPool';

export const ShellPropertyManager: React.FC = () => {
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
    return activeBody?.features.find((f): f is ThickSolidFeature => f.id === editingFeatureId && f.type === 'THICK_SOLID');
  }, [editingFeatureId, document]);

  const [thicknessExpr, setThicknessExpr] = useState<string>('1.0');
  const [isOutward, setIsOutward] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // 若處於編輯既有特徵模式，自動回填既有參數
  useEffect(() => {
    if (editingFeature) {
      setThicknessExpr(String(Math.abs(editingFeature.thickness)));
      setIsOutward(Boolean(editingFeature.isOutward));
      if (editingFeature.openingFaces && editingFeature.openingFaces.length > 0) {
        setSelectedSubShapes([...editingFeature.openingFaces]);
      }
    }
  }, [editingFeature, setSelectedSubShapes]);

  // 1. 切換至表面選取模式，卸載時安全復原（僅當已無活躍 PropertyManager 時復原，消除面板切換競態 P3-06）
  useEffect(() => {
    const currentMode = useCadStore.getState().selectionMode;
    const prevMode = currentMode === 'EDGE' ? 'FACE' : currentMode;
    setSelectionMode('FACE');
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevMode);
      }
      setPreviewMeshPayload(null);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 2. 篩選當前選取之 3D 表面
  const openingFaces = useMemo(() => {
    return selectedSubShapes.filter((s) => s.subType === 'FACE');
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
  const parsedThickness = useMemo(() => {
    const res = parseMathExpression(thicknessExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 0;
  }, [thicknessExpr, variableMap]);

  // 移除單一選取表面
  const handleRemoveFace = (persistentId: string) => {
    setSelectedSubShapes(selectedSubShapes.filter((s) => s.persistentId !== persistentId));
  };

  // 清除全部選取表面
  const handleClearFaces = () => {
    setSelectedSubShapes(selectedSubShapes.filter((s) => s.subType !== 'FACE'));
  };

  const previewTokenRef = useRef(0);

  // 5. 即時更新黃色半透明預覽
  useEffect(() => {
    if (!document || parsedThickness <= 0) {
      setPreviewMeshPayload(null);
      setErrorMessage(null);
      return;
    }

    const currentToken = ++previewTokenRef.current;

    const tempShell: ThickSolidFeature = {
      id: editingFeatureId ?? `shell-preview-${Date.now()}`,
      name: editingFeature ? editingFeature.name : '薄殼預覽',
      type: 'THICK_SOLID',
      isVisible: true,
      isSuppressed: false,
      thickness: parsedThickness,
      isOutward,
      openingFaces,
    };

    const timer = window.setTimeout(() => {
      if (previewTokenRef.current !== currentToken) return;
      workerPool
        .getCADWorker()
        .generateFeaturePreview(document, tempShell)
        .then((payload: TransferableMeshPayload | null) => {
          if (previewTokenRef.current === currentToken) {
            if (payload) {
              setPreviewMeshPayload(payload);
              setErrorMessage(null);
            } else {
              setPreviewMeshPayload(null);
              setErrorMessage('薄殼壁厚過大或造成幾何內部自相交潰縮');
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
    }, 150);

    return () => {
      window.clearTimeout(timer);
    };
  }, [document, openingFaces, parsedThickness, isOutward, setPreviewMeshPayload]);

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  // 6. 確認套用 (✓ / Enter)
  const handleConfirm = async () => {
    if (!document || parsedThickness <= 0) {
      setStatusMessage('薄殼厚度必須為大於 0 之正數');
      return;
    }

    setPreviewMeshPayload(null);

    if (editingFeatureId && editingFeature) {
      updateFeature(editingFeatureId, {
        thickness: parsedThickness,
        isOutward,
        openingFaces,
      });
      closePropertyManager();
      setSelectedSubShapes([]);
      setStatusMessage(`已成功更新 3D 薄殼「${editingFeature.name}」 (t=${parsedThickness} mm)`);
      return;
    }

    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const shellCount = activeBody ? activeBody.features.filter((f) => f.type === 'THICK_SOLID').length + 1 : 1;

    const newShell: ThickSolidFeature = {
      id: `shell-${Date.now()}`,
      name: `薄殼${shellCount}`,
      type: 'THICK_SOLID',
      isVisible: true,
      isSuppressed: false,
      thickness: parsedThickness,
      isOutward,
      openingFaces,
    };

    addFeature(newShell);
    closePropertyManager();
    setSelectedSubShapes([]);

    try {
      await recomputeDocument();
      setStatusMessage(`已成功套用 3D 薄殼 (t=${parsedThickness} mm)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`3D 薄殼建立失敗: ${msg}`);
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
          <Box className="w-4 h-4 text-indigo-400" />
          <span>{activePropertyManager?.title || '薄殼 (Shell)'}</span>
        </div>
      </div>

      <div className="p-3 space-y-4">
        {/* 開口表面選取清單 (Faces to Remove) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-indigo-400" />
              移除表面 (開口)
            </span>
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-indigo-400">{openingFaces.length} 個已選取</span>
              {openingFaces.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearFaces}
                  className="text-slate-400 hover:text-rose-400 text-[10px] underline"
                >
                  清除
                </button>
              )}
            </div>
          </div>

          <div className="min-h-[56px] max-h-32 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
            {openingFaces.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1.5 leading-relaxed text-center">
                點選要移除的表面形成開口；若不選則保留為封閉中空掏空
              </div>
            ) : (
              openingFaces.map((face) => (
                <div
                  key={face.persistentId}
                  className="flex items-center justify-between px-2 py-1 bg-slate-800 hover:bg-slate-750 rounded text-slate-300 text-[11px] group"
                >
                  <span className="font-mono text-indigo-300">表面 &lt;{face.localIndex}&gt;</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveFace(face.persistentId)}
                    className="text-slate-500 hover:text-rose-400 opacity-60 group-hover:opacity-100 transition-opacity"
                    title="移除此開口面"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        {/* 薄殼壁厚參數 (Shell Parameters) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span>壁厚參數</span>
            <label className="flex items-center gap-1.5 cursor-pointer text-[10px] text-slate-400 hover:text-slate-200">
              <input
                type="checkbox"
                checked={isOutward}
                onChange={(e) => setIsOutward(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-indigo-500 focus:ring-0"
              />
              <span>向外增厚 (Shell Outward)</span>
            </label>
          </div>

          <div>
            <div className="flex justify-between text-slate-400 text-[11px] mb-1">
              <span>壁厚 (Thickness t)</span>
              <span className="text-indigo-400 font-mono">{parsedThickness.toFixed(2)} mm</span>
            </div>
            <div className="flex items-center space-x-1.5">
              <input
                type="text"
                value={thicknessExpr}
                onChange={(e) => setThicknessExpr(e.target.value)}
                placeholder="1.0 mm"
                className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-indigo-500 font-mono"
              />
              <span className="text-slate-400 text-xs shrink-0">mm</span>
            </div>
          </div>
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
