/**
 * SolidWorks 風格旋轉填料屬性面板 (RevolvePropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/RevolvePropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列
 * 2. 草圖輪廓選擇器 (自動選取當前或最近草圖)
 * 3. 旋轉軸選擇器 (自動偵測草圖內第一條 isConstruction === true 中心線作為預設軸，支援標準軸與 3D 直線邊)
 * 4. 旋轉角度輸入 (支援算式與全域變數，預設 360°，快速按鈕 360°/270°/180°/90°)
 * 5. 反向旋轉切換按鈕
 * 6. 即時產生黃色半透明預覽網格 (CADWorker.generateFeaturePreview)
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Check, X, ArrowUpDown, Sliders, Layers, RotateCw } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { FeatureScopeMode, RevolveFeature, SketchFeature, DatumLineFeature, CoordinateSystemFeature } from '../../types/features';
import {
  FeatureScopeSection,
  buildFeatureScopeFields,
  getDefaultScopeMode,
} from './components/FeatureScopeSection';
import { SketchLineEntity } from '../../types/sketch';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import { resolveSketchContours2D } from '../../utils/contourResolver2D';
import { useFeaturePreviewSession } from './useFeaturePreviewSession';
import { resolveAxisRefFromSelectedEdge } from '../../workers/cad/operations/tesselate';
import { inferDefaultRevolveAxis } from './revolveAxisInference';
import {
  SelectedContoursSection,
  buildSelectedContoursFields,
} from './components/SelectedContoursSection';

export const RevolvePropertyManager: React.FC = () => {
  const { activePropertyManager, closePropertyManager, registerPropertyManagerCallbacks } = useUIStore();
  const {
    document,
    selectedIds,
    selectedSubShapes,
    activeFeatureId,
    setSelectionMode,
    setSelectedSubShapes,
    addFeature,
    updateFeature,
    consumeSketchFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find((f): f is RevolveFeature => f.id === editingFeatureId && f.type === 'REVOLVE');
  }, [editingFeatureId, document]);

  // 1. 取得文件中所有可用的草圖清單
  const availableSketches = useMemo(() => {
    if (!document) return [];
    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter((f): f is SketchFeature => f.type === 'SKETCH');
  }, [document]);

  const { availableDatumLines, availableCoordSystems } = useMemo(() => {
    if (!document) return { availableDatumLines: [], availableCoordSystems: [] };
    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return { availableDatumLines: [], availableCoordSystems: [] };
    return {
      availableDatumLines: activeBody.features.filter(
        (f): f is DatumLineFeature => f.type === 'DATUM_LINE' && !f.isSuppressed
      ),
      availableCoordSystems: activeBody.features.filter(
        (f): f is CoordinateSystemFeature => f.type === 'COORDINATE_SYSTEM' && !f.isSuppressed
      ),
    };
  }, [document]);

  // 2. 初始草圖推斷：優先選中目前被選取的 Sketch，其次為最後一個草圖
  const defaultSketchId = useMemo(() => {
    const selectedSketch = availableSketches.find(
      (s) => selectedIds.includes(s.id) || s.id === activeFeatureId
    );
    if (selectedSketch) return selectedSketch.id;
    if (availableSketches.length > 0) return availableSketches[availableSketches.length - 1].id;
    return '';
  }, [availableSketches, selectedIds, activeFeatureId]);

  const [selectedSketchId, setSelectedSketchId] = useState<string>(defaultSketchId);
  const [selectedContourIds, setSelectedContourIds] = useState<string[]>(() =>
    editingFeature?.selectedContourIds
      ? [...editingFeature.selectedContourIds]
      : editingFeature?.selectedContours?.regions.map((r) => r.id) ?? []
  );

  // 取得當前選中草圖物件
  const currentSketch = useMemo(() => {
    return availableSketches.find((s) => s.id === selectedSketchId);
  }, [availableSketches, selectedSketchId]);

  // 提取草圖內的線段 (分組為中心線與一般輪廓線)
  const { centerlines, regularLines } = useMemo(() => {
    const cl: SketchLineEntity[] = [];
    const rl: SketchLineEntity[] = [];
    if (currentSketch?.entities) {
      for (const ent of Object.values(currentSketch.entities)) {
        if (ent.type === 'LINE') {
          if (ent.isConstruction) {
            cl.push(ent as SketchLineEntity);
          } else {
            rl.push(ent as SketchLineEntity);
          }
        }
      }
    }
    return { centerlines: cl, regularLines: rl };
  }, [currentSketch]);

  // 3. 旋轉軸選取狀態 (優先草圖建構中心線 ➔ 貼齊 y=0 單側實線推論 u-axis ➔ 預設標準 Y 軸)
  const [axisRef, setAxisRef] = useState<string>('axis-y');
  const [isReversed, setIsReversed] = useState<boolean>(false);
  const [angleExpr, setAngleExpr] = useState<string>('360');
  const [mergeSolids, setMergeSolids] = useState<boolean>(true);
  const [scopeMode, setScopeMode] = useState<FeatureScopeMode>(
    () => editingFeature?.scopeMode ?? getDefaultScopeMode(true)
  );
  const [targetSolidKeys, setTargetSolidKeys] = useState<string[]>(() =>
    editingFeature?.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
  );
  const lastAutoAxisSketchRef = useRef<string | null>(null);

  // 若處於編輯既有特徵模式，自動回填既有參數
  useEffect(() => {
    if (editingFeature) {
      setSelectedSketchId(editingFeature.sketchId);
      setAxisRef(editingFeature.axisRef);
      setAngleExpr(String(editingFeature.angle));
      setIsReversed(Boolean(editingFeature.isReversed));
      setMergeSolids(editingFeature.mergeSolids !== false);
      setScopeMode(editingFeature.scopeMode ?? getDefaultScopeMode(true));
      setTargetSolidKeys(
        editingFeature.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
      );
      setSelectedContourIds(
        editingFeature.selectedContourIds
          ? [...editingFeature.selectedContourIds]
          : editingFeature.selectedContours?.regions.map((r) => r.id) ?? []
      );
    }
  }, [editingFeature]);

  const candidateRegions = useMemo(
    () => (currentSketch ? resolveSketchContours2D(currentSketch.entities).regions : []),
    [currentSketch]
  );

  const contourFields = useMemo(
    () => buildSelectedContoursFields(selectedSketchId, selectedContourIds, candidateRegions),
    [selectedSketchId, selectedContourIds, candidateRegions]
  );

  // 當切換草圖時，優先使用中心線或依實線邊界貼齊 y=0 推論 u-axis (DEBT-308-1-04)
  useEffect(() => {
    if (editingFeature && editingFeature.sketchId === selectedSketchId) {
      lastAutoAxisSketchRef.current = selectedSketchId;
      return;
    }
    if (!selectedSketchId) {
      setAxisRef('axis-y');
      return;
    }
    if (lastAutoAxisSketchRef.current === selectedSketchId && centerlines.length === 0) {
      return;
    }
    const inferred = inferDefaultRevolveAxis(centerlines, regularLines, 'axis-y');
    setAxisRef(inferred);
    lastAutoAxisSketchRef.current = selectedSketchId;
  }, [selectedSketchId, centerlines, regularLines, editingFeature]);

  // 切換至邊線選取模式以供視埠點選旋轉軸，卸載時僅於無其他活躍 PropertyManager 時復原 (消除切換競態 P3-06)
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

  // 同步目前選擇之草圖 ID 至 activePropertyManager.data，供 3D 視埠暫時顯示該草圖線段以點選旋轉軸
  useEffect(() => {
    useUIStore.setState((state) => {
      if (
        state.activePropertyManager &&
        state.activePropertyManager.featureType === 'REVOLVE'
      ) {
        state.activePropertyManager.data = {
          ...(state.activePropertyManager.data ?? {}),
          selectedSketchId,
        };
      }
    });
  }, [selectedSketchId]);

  // 若使用者在視埠選取了 3D 實體邊線或草圖線段，自動反查並填入軸線參照
  useEffect(() => {
    const edgeList = selectedSubShapes.filter((s) => s.subType === 'EDGE');
    const selectedEdge = edgeList[edgeList.length - 1];
    if (selectedEdge) {
      const resolvedAxis = resolveAxisRefFromSelectedEdge(selectedEdge, currentSketch);
      setAxisRef(resolvedAxis);
    }
  }, [selectedSubShapes, currentSketch]);

  // 若使用者在視埠或特徵樹點選了基準軸或局部座標系軸向，自動填入旋轉軸參照
  useEffect(() => {
    const latestId = selectedIds[selectedIds.length - 1];
    if (!latestId) return;
    const baseId = latestId.split(':')[0];
    if (availableDatumLines.some((dl) => dl.id === latestId)) {
      setAxisRef(latestId);
    } else if (availableCoordSystems.some((cs) => cs.id === baseId)) {
      setAxisRef(/:(X|Y|Z)$/i.test(latestId) ? latestId : `${baseId}:Z`);
    }
  }, [selectedIds, availableDatumLines, availableCoordSystems]);

  // 4. 變數表字典映射
  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  // 5. 解析角度數值
  const parsedAngle = useMemo(() => {
    const res = parseMathExpression(angleExpr, 'deg', variableMap);
    if (res.success && res.value > 0) {
      return Math.min(360, res.value);
    }
    return 360;
  }, [angleExpr, variableMap]);

  const previewSession = useFeaturePreviewSession();

  // 6. 即時更新黃色半透明預覽（統一走防抖 + 搶佔取消 + 過期結果防護）
  useEffect(() => {
    if (!document || !selectedSketchId || !axisRef) {
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      return;
    }

    return previewSession.schedule(
      document,
      () => ({
        id: editingFeatureId ?? `revolve-preview-${Date.now()}`,
        name: editingFeature ? editingFeature.name : '旋轉預覽',
        type: 'REVOLVE',
        isVisible: true,
        isSuppressed: false,
        sketchId: selectedSketchId,
        axisRef,
        angle: parsedAngle,
        isReversed,
        mergeSolids,
        ...contourFields,
        ...buildFeatureScopeFields(true, mergeSolids, scopeMode, targetSolidKeys),
      }),
      {
        debounceMs: 120,
        onResult: (payload: TransferableMeshPayload | null) => {
          setPreviewMeshPayload(payload);
        },
        onError: (err: unknown) => {
          console.warn('RevolvePropertyManager: preview failed', err);
        },
      }
    );
  }, [
    document,
    selectedSketchId,
    axisRef,
    parsedAngle,
    isReversed,
    mergeSolids,
    scopeMode,
    targetSolidKeys,
    contourFields,
    editingFeatureId,
    editingFeature,
    previewSession,
    setPreviewMeshPayload,
  ]);

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  // 7. 確認套用 (✓ / Enter)
  const handleConfirm = async () => {
    if (!document || !selectedSketchId) {
      closePropertyManager();
      setSelectedSubShapes([]);
      return;
    }

    previewSession.beginCommit();

    if (editingFeatureId && editingFeature) {
      updateFeature(editingFeatureId, {
        sketchId: selectedSketchId,
        axisRef,
        angle: parsedAngle,
        isReversed,
        mergeSolids,
        ...contourFields,
        ...buildFeatureScopeFields(true, mergeSolids, scopeMode, targetSolidKeys),
      });
      consumeSketchFeature(selectedSketchId);
      closePropertyManager();
      setSelectedSubShapes([]);
      return;
    }

    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const existingCount = activeBody?.features.filter((f) => f.type === 'REVOLVE').length ?? 0;
    const featName = `旋轉填料${existingCount + 1}`;

    const newRevolve: RevolveFeature = {
      id: `revolve-${Date.now()}`,
      name: featName,
      type: 'REVOLVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: selectedSketchId,
      axisRef,
      angle: parsedAngle,
      isReversed,
      mergeSolids,
      ...contourFields,
      ...buildFeatureScopeFields(true, mergeSolids, scopeMode, targetSolidKeys),
    };

    addFeature(newRevolve);
    consumeSketchFeature(selectedSketchId);
    closePropertyManager();
    setSelectedSubShapes([]);
    await recomputeDocument();
  };

  // 8. 取消放棄 (✗ / Esc)
  const handleCancel = () => {
    previewSession.cancel({ clearMesh: true, cancelWorker: true });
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
      {/* 頂部 SolidWorks 經典綠勾 ✓ / 紅叉 ✗ 控制列 */}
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

        <div className="font-semibold text-slate-200 text-xs truncate max-w-[170px]">
          {activePropertyManager?.title || '旋轉填料 (Revolve Boss)'}
        </div>
      </div>

      <div className="p-3 space-y-4">
        {/* 草圖輪廓選擇器 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              選取草圖 (Sketch Profile)
            </span>
          </div>

          {availableSketches.length === 0 ? (
            <div className="text-[11px] text-amber-400/90 italic p-1 bg-amber-950/30 rounded border border-amber-500/30">
              尚無可用草圖，請先建立閉合草圖輪廓。
            </div>
          ) : (
            <select
              value={selectedSketchId}
              onChange={(e) => {
                setSelectedSketchId(e.target.value);
                setSelectedContourIds([]);
              }}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
            >
              {availableSketches.map((sk) => (
                <option key={sk.id} value={sk.id}>
                  {sk.name} ({Object.keys(sk.entities).length} 圖元)
                </option>
              ))}
            </select>
          )}
        </div>

        <SelectedContoursSection
          sketchId={selectedSketchId}
          sketchEntities={currentSketch?.entities}
          selectedContourIds={selectedContourIds}
          onChangeSelectedContourIds={setSelectedContourIds}
          initialSelectedContours={editingFeature?.selectedContours}
          autoActivateWhenMultiple={false}
        />

        {/* 旋轉軸心選擇器 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <RotateCw className="w-3.5 h-3.5 text-amber-300" />
              旋轉軸心 (Axis of Revolution)
            </span>
            <button
              type="button"
              onClick={() => setIsReversed(!isReversed)}
              className={`p-1 rounded transition-colors ${
                isReversed
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
              title="反轉旋轉方向"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
            </button>
          </div>

          <select
            value={axisRef}
            onChange={(e) => setAxisRef(e.target.value)}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500 font-mono"
          >
            {centerlines.length > 0 && (
              <optgroup label="草圖建構中心線 (自動推薦)">
                {centerlines.map((l) => (
                  <option key={l.id} value={l.id}>
                    中心線: {l.id} ({l.start.x.toFixed(1)},{l.start.y.toFixed(1)} ➔ {l.end.x.toFixed(1)},{l.end.y.toFixed(1)})
                  </option>
                ))}
              </optgroup>
            )}

            {regularLines.length > 0 && (
              <optgroup label="草圖實線邊界">
                {regularLines.map((l) => (
                  <option key={l.id} value={l.id}>
                    線段: {l.id} ({l.start.x.toFixed(1)},{l.start.y.toFixed(1)} ➔ {l.end.x.toFixed(1)},{l.end.y.toFixed(1)})
                  </option>
                ))}
              </optgroup>
            )}

            <optgroup label="標準基準軸">
              <option value="axis-y">標準 Y 軸 (世界座標系)</option>
              <option value="axis-x">標準 X 軸 (世界座標系)</option>
              <option value="axis-z">標準 Z 軸 (世界座標系)</option>
            </optgroup>

            <optgroup label="草圖平面局部軸">
              <option value="v-axis">草圖 V 軸 (垂直軸)</option>
              <option value="u-axis">草圖 U 軸 (水平軸)</option>
            </optgroup>

            {(availableDatumLines.length > 0 || availableCoordSystems.length > 0) && (
              <optgroup label="參考基準軸與局部座標系">
                {availableDatumLines.map((dl) => (
                  <option key={dl.id} value={dl.id}>
                    基準軸: {dl.name}
                  </option>
                ))}
                {availableCoordSystems.flatMap((cs) => [
                  <option key={`${cs.id}:X`} value={`${cs.id}:X`}>
                    {cs.name} (+X 軸)
                  </option>,
                  <option key={`${cs.id}:Y`} value={`${cs.id}:Y`}>
                    {cs.name} (+Y 軸)
                  </option>,
                  <option key={`${cs.id}:Z`} value={`${cs.id}:Z`}>
                    {cs.name} (+Z 軸)
                  </option>,
                ])}
              </optgroup>
            )}

            {axisRef.includes('Edge:') && (
              <optgroup label="選取之 3D 實體邊線">
                <option value={axisRef}>3D 邊線參照: {axisRef}</option>
              </optgroup>
            )}
          </select>
          <div className="text-[10px] text-slate-400 italic">
            * 提示：草圖內繪製的建構中心線將自動優先辨識為旋轉軸心。
          </div>
        </div>

        {/* 旋轉角度 (Angle) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-amber-400" />
            旋轉角度 (Revolve Angle)
          </div>

          <div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={angleExpr}
                onChange={(e) => setAngleExpr(e.target.value)}
                placeholder="例如 360 或 Angle / 2"
                className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500 font-mono"
              />
              <span className="text-slate-400 text-xs font-semibold">度 (deg)</span>
            </div>
            <div className="text-[10px] text-slate-400 mt-1 flex justify-between">
              <span>有效角度: {parsedAngle.toFixed(2)}°</span>
              {isReversed && <span className="text-amber-400 font-medium">方向: 反向</span>}
            </div>
          </div>

          {/* 角度快速預設按鈕 */}
          <div className="grid grid-cols-4 gap-1 pt-1">
            {['360', '270', '180', '90'].map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setAngleExpr(preset)}
                className={`py-1 rounded text-[11px] font-medium border transition-colors ${
                  angleExpr === preset
                    ? 'bg-blue-600/30 border-blue-500 text-blue-300 font-semibold'
                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-750'
                }`}
              >
                {preset}°
              </button>
            ))}
          </div>
        </div>

        {/* 合併結果 (Merge Result) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={mergeSolids}
              onChange={(e) => setMergeSolids(e.target.checked)}
              className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
            />
            <span>合併結果 (Merge Result)</span>
          </label>
          {!mergeSolids && (
            <div className="text-[10px] text-amber-300/90 mt-1 pl-5">
              取消勾選將建立獨立多本體 (TopoDS_Compound)
            </div>
          )}
        </div>

        {/* 特徵範圍 (Feature Scope) */}
        <FeatureScopeSection
          isAdditive={true}
          mergeSolids={mergeSolids}
          scopeMode={scopeMode}
          onScopeModeChange={setScopeMode}
          targetSolidKeys={targetSolidKeys}
          onTargetSolidKeysChange={setTargetSolidKeys}
        />
      </div>
    </div>
  );
};
