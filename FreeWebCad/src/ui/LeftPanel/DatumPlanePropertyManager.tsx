/**
 * SolidWorks 風格基準面特徵屬性管理面板 (DatumPlanePropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/DatumPlanePropertyManager.tsx
 *
 * 規格說明：
 * 1. 支援 SolidWorks 參考幾何三大核心工程模式：
 *    - 模式一：等距平移 (OFFSET)
 *    - 模式二：夾角旋轉 (ANGLE，繞指定邊線/軸向套用羅德里格旋轉公式)
 *    - 模式三：兩面中性面 (MIDPLANE，支援平行面等距中性面與相交面平分中性面)
 * 2. 雙參考槽 (First Reference / Second Reference) 智慧選取槽：
 *    - 支援 3D 視埠表面 (FACE) 與邊線 (EDGE) 互動點選
 *    - 支援預設前/上/右基準面、既有自訂基準面與標準空間座標軸 (X, Y, Z)
 * 3. 尺寸算式即時解析與全域變數綁定 (支援 mm, deg, 三角函數與四則運算)
 * 4. 視埠即時動態預覽 (Live Preview) 閉環聯動
 */

import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Layers,
  Sliders,
  Compass,
  Split,
} from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { DatumPlaneFeature, DatumPlaneReferenceMode } from '../../types/features';
import { TopoSubShapeRef } from '../../types/tnp';
import { SelectionMode } from '../../types/viewport';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import {
  computeOffsetDatumPlane,
  computeAngleDatumPlane,
  computeMidPlane,
  ComputedDatumPlaneResult,
} from '../../utils/datumPlanes';
import { setDatumPlanePreview } from '../../viewport/DatumPlaneRenderer';
import {
  publishTransformGizmoState,
  subscribeSingleAxisGizmoChange,
} from '../../viewport/scene/TransformDraggerGizmo';
import { PropertyManagerHeader } from './components/PropertyManagerHeader';
import {
  resolveRef1Plane,
  resolveRef2Axis,
  resolveRef2Plane,
} from './datumPlane/datumPlaneResolver';
import {
  ActiveSlotType,
  FirstReferenceSlot,
  AngleAxisSlot,
  MidplaneSecondSlot,
} from './datumPlane/DatumReferenceSlots';
import { DatumPlaneParamsSection } from './datumPlane/DatumPlaneParamsSection';

export const DatumPlanePropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedSubShapes,
    meshPayloads,
    selectionMode,
    setSelectionMode,
    addFeature,
    updateFeature,
    recomputeDocument,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const body =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return body?.features.find(
      (f): f is DatumPlaneFeature => f.id === editingFeatureId && f.type === 'DATUM_PLANE'
    );
  }, [editingFeatureId, document]);

  // 三大工程模式狀態
  const [referenceMode, setReferenceMode] = useState<DatumPlaneReferenceMode>(
    editingFeature?.referenceMode ?? 'OFFSET'
  );

  // 當前作用中的參考選取槽 (Slot 1 vs Slot 2)
  const [activeSlot, setActiveSlot] = useState<ActiveSlotType>('ref1');

  const initialFace =
    editingFeature?.referenceFace ?? (selectedSubShapes.find((s) => s.subType === 'FACE') || null);

  // 第一參考面選取狀態
  const [ref1Face, setRef1Face] = useState<TopoSubShapeRef | null>(initialFace);
  const [selectedPlaneId1, setSelectedPlaneId1] = useState<string>(
    initialFace ? 'selected-face' : (editingFeature?.referencePlaneId ?? 'plane-front')
  );

  // 第二參考選取狀態 (ANGLE 邊線或 MIDPLANE 第二面)
  const [ref2Edge, setRef2Edge] = useState<TopoSubShapeRef | null>(
    editingFeature?.referenceEdge ?? null
  );
  const [selectedAxisId, setSelectedAxisId] = useState<string>(
    editingFeature?.referenceEdge ? 'selected-edge' : 'axis-y'
  );

  const [ref2Face, setRef2Face] = useState<TopoSubShapeRef | null>(
    editingFeature?.referenceFace2 ?? null
  );
  const [selectedPlaneId2, setSelectedPlaneId2] = useState<string>(
    editingFeature?.referenceFace2
      ? 'selected-face'
      : (editingFeature?.referencePlaneId2 ?? 'plane-top')
  );

  // 尺寸參數與反向狀態
  const [offsetExpr, setOffsetExpr] = useState<string>(
    editingFeature ? String(Math.abs(editingFeature.offsetDistance)) : '20'
  );
  const [angleExpr, setAngleExpr] = useState<string>(
    editingFeature?.angle !== undefined ? String(editingFeature.angle) : '45'
  );
  const [isReversed, setIsReversed] = useState<boolean>(
    editingFeature?.isReversed ?? (editingFeature ? editingFeature.offsetDistance < 0 : false)
  );

  // 若處於編輯既有特徵模式，自動同步既有特徵參數
  useEffect(() => {
    if (editingFeature) {
      setReferenceMode(editingFeature.referenceMode ?? 'OFFSET');
      setOffsetExpr(String(Math.abs(editingFeature.offsetDistance)));
      if (editingFeature.angle !== undefined) {
        setAngleExpr(String(editingFeature.angle));
      }
      setIsReversed(
        editingFeature.isReversed ?? (editingFeature.offsetDistance < 0)
      );
      if (editingFeature.referenceFace) {
        setSelectedPlaneId1('selected-face');
        setRef1Face(editingFeature.referenceFace);
      } else if (editingFeature.referencePlaneId) {
        setSelectedPlaneId1(editingFeature.referencePlaneId);
      }
      if (editingFeature.referenceEdge) {
        setSelectedAxisId('selected-edge');
        setRef2Edge(editingFeature.referenceEdge);
      }
      if (editingFeature.referenceFace2) {
        setSelectedPlaneId2('selected-face');
        setRef2Face(editingFeature.referenceFace2);
      } else if (editingFeature.referencePlaneId2) {
        setSelectedPlaneId2(editingFeature.referencePlaneId2);
      }
    }
  }, [editingFeature]);

  // 掛載時記錄初始選取模式（避免被前置 EDGE 污染），僅於卸載時復原
  const initialSelectionModeRef = useRef<SelectionMode>(
    selectionMode === 'EDGE' ? 'FACE' : selectionMode
  );
  useEffect(() => {
    const restoreMode = initialSelectionModeRef.current;
    return () => {
      setSelectionMode(restoreMode);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 當前選取槽變更時，自動切換視埠拾取模式 (FACE vs EDGE)
  useEffect(() => {
    if (activeSlot === 'ref2' && referenceMode === 'ANGLE') {
      setSelectionMode('EDGE');
    } else {
      setSelectionMode('FACE');
    }
  }, [activeSlot, referenceMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // 監聽視埠子圖元點選，分派至作用中之參考槽
  useEffect(() => {
    if (selectedSubShapes.length === 0) return;
    const latest = selectedSubShapes[selectedSubShapes.length - 1];

    if (activeSlot === 'ref1') {
      if (latest.subType === 'FACE') {
        setRef1Face(latest);
        setSelectedPlaneId1('selected-face');
      }
    } else if (activeSlot === 'ref2') {
      if (referenceMode === 'ANGLE' && latest.subType === 'EDGE') {
        setRef2Edge(latest);
        setSelectedAxisId('selected-edge');
      } else if (referenceMode === 'MIDPLANE' && latest.subType === 'FACE') {
        setRef2Face(latest);
        setSelectedPlaneId2('selected-face');
      }
    }
  }, [selectedSubShapes, activeSlot, referenceMode]);

  // 取得文件中所有既有的基準面特徵 (不含預設前/上/右)
  const existingCustomPlanes = useMemo(() => {
    if (!document) return [];
    return document.bodies.flatMap((b) =>
      b.features.filter(
        (f): f is DatumPlaneFeature =>
          f.type === 'DATUM_PLANE' &&
          f.id !== 'plane-front' &&
          f.id !== 'plane-top' &&
          f.id !== 'plane-right' &&
          f.id !== editingFeatureId
      )
    );
  }, [document, editingFeatureId]);

  // 變數表字典映射
  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  // 表達式解析：偏移距離
  const parsedOffsetResult = useMemo(() => {
    return parseMathExpression(offsetExpr, 'mm', variableMap);
  }, [offsetExpr, variableMap]);

  const parsedOffset = useMemo(() => {
    if (parsedOffsetResult.success && Number.isFinite(parsedOffsetResult.value)) {
      return parsedOffsetResult.value;
    }
    return 20.0;
  }, [parsedOffsetResult]);

  // 表達式解析：旋轉角度
  const parsedAngleResult = useMemo(() => {
    return parseMathExpression(angleExpr, 'deg', variableMap);
  }, [angleExpr, variableMap]);

  const parsedAngle = useMemo(() => {
    if (parsedAngleResult.success && Number.isFinite(parsedAngleResult.value)) {
      return parsedAngleResult.value;
    }
    return 45.0;
  }, [parsedAngleResult]);

  // 第一參考面幾何萃取
  const resolvedRef1 = useMemo(() => {
    return resolveRef1Plane(
      selectedPlaneId1,
      ref1Face,
      meshPayloads,
      document,
      existingCustomPlanes
    );
  }, [selectedPlaneId1, ref1Face, meshPayloads, document, existingCustomPlanes]);

  // 第二參考軸幾何萃取 (供 ANGLE 模式)
  const resolvedRef2Axis = useMemo(() => {
    return resolveRef2Axis(selectedAxisId, ref2Edge, meshPayloads);
  }, [selectedAxisId, ref2Edge, meshPayloads]);

  // 第二參考面幾何萃取 (供 MIDPLANE 模式)
  const resolvedRef2Plane = useMemo(() => {
    return resolveRef2Plane(
      selectedPlaneId2,
      ref2Face,
      meshPayloads,
      document,
      existingCustomPlanes
    );
  }, [selectedPlaneId2, ref2Face, meshPayloads, document, existingCustomPlanes]);

  // 依據當前模式綜合計算最終基準面幾何
  const computedResult = useMemo<
    ComputedDatumPlaneResult & { isParallel?: boolean }
  >(() => {
    if (referenceMode === 'OFFSET') {
      return computeOffsetDatumPlane(
        resolvedRef1.origin,
        resolvedRef1.normal,
        parsedOffset,
        isReversed,
        resolvedRef1.xDir,
        resolvedRef1.rotation
      );
    }

    if (referenceMode === 'ANGLE') {
      return computeAngleDatumPlane(
        resolvedRef1.origin,
        resolvedRef1.normal,
        resolvedRef2Axis.origin,
        resolvedRef2Axis.direction,
        parsedAngle,
        isReversed,
        resolvedRef1.xDir
      );
    }

    // MIDPLANE
    return computeMidPlane(
      {
        origin: resolvedRef1.origin,
        normal: resolvedRef1.normal,
        xDir: resolvedRef1.xDir,
      },
      {
        origin: resolvedRef2Plane.origin,
        normal: resolvedRef2Plane.normal,
        xDir: resolvedRef2Plane.xDir,
      },
      isReversed
    );
  }, [
    referenceMode,
    resolvedRef1,
    resolvedRef2Axis,
    resolvedRef2Plane,
    parsedOffset,
    parsedAngle,
    isReversed,
  ]);

  // 視埠即時動態預覽連動 (Live Preview)
  useEffect(() => {
    const previewName = editingFeature?.name || '基準面預覽';
    setDatumPlanePreview({
      position: computedResult.position,
      rotation: computedResult.rotation,
      name: previewName,
    });
    return () => {
      setDatumPlanePreview(null);
    };
  }, [computedResult, editingFeature?.name]);

  // 偏移基準面 (OFFSET 模式) 同步單軸法向拖曳手柄
  useEffect(() => {
    if (referenceMode !== 'OFFSET') {
      publishTransformGizmoState(null);
      return;
    }
    const sign = isReversed ? -1 : 1;
    publishTransformGizmoState({
      mode: 'SINGLE_AXIS',
      featureType: 'DATUM_PLANE',
      origin: resolvedRef1.origin,
      direction: {
        x: resolvedRef1.normal.x * sign,
        y: resolvedRef1.normal.y * sign,
        z: resolvedRef1.normal.z * sign,
      },
      value: parsedOffset,
      minValue: -10000,
      label: 'Offset',
    });
  }, [referenceMode, resolvedRef1, parsedOffset, isReversed]);

  useEffect(() => {
    const unsub = subscribeSingleAxisGizmoChange((ev) => {
      if (ev.featureType === 'DATUM_PLANE') {
        setOffsetExpr(String(ev.value));
      }
    });
    return () => {
      unsub();
      publishTransformGizmoState(null);
    };
  }, []);

  // 確認套用建立或更新基準面
  const handleConfirm = async () => {
    try {
      const datumPlaneData = {
        referenceMode,
        placement: {
          position: computedResult.position,
          rotation: computedResult.rotation,
        },
        referenceFace:
          selectedPlaneId1 === 'selected-face' ? (ref1Face ?? undefined) : undefined,
        referencePlaneId:
          selectedPlaneId1 !== 'selected-face' ? selectedPlaneId1 : undefined,
        referenceEdge:
          referenceMode === 'ANGLE' && selectedAxisId === 'selected-edge'
            ? (ref2Edge ?? undefined)
            : undefined,
        referenceFace2:
          referenceMode === 'MIDPLANE' && selectedPlaneId2 === 'selected-face'
            ? (ref2Face ?? undefined)
            : undefined,
        referencePlaneId2:
          referenceMode === 'MIDPLANE' && selectedPlaneId2 !== 'selected-face'
            ? selectedPlaneId2
            : undefined,
        offsetDistance: parsedOffset,
        angle: parsedAngle,
        isReversed,
      };

      if (editingFeatureId && editingFeature) {
        updateFeature(editingFeatureId, datumPlaneData);
        closePropertyManager();
        setStatusMessage(`已更新基準面「${editingFeature.name}」`);
        return;
      }

      const totalPlanesCount =
        (document?.bodies.flatMap((b) =>
          b.features.filter((f) => f.type === 'DATUM_PLANE')
        ).length ?? 0) + 1;

      const newDatumPlane: DatumPlaneFeature = {
        id: `datum-plane-${Date.now()}`,
        name: `基準面${totalPlanesCount}`,
        type: 'DATUM_PLANE',
        isVisible: true,
        isSuppressed: false,
        ...datumPlaneData,
      };

      addFeature(newDatumPlane);
      closePropertyManager();
      await recomputeDocument();
      setStatusMessage(`已建立基準面「${newDatumPlane.name}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Failed to save datum plane:', err);
      setStatusMessage(`基準面建立失敗: ${msg}`);
    }
  };

  const handleCancel = () => {
    closePropertyManager();
  };

  const confirmRef = useRef(handleConfirm);
  const cancelRef = useRef(handleCancel);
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
      <PropertyManagerHeader
        title={activePropertyManager?.title || '基準面 (Datum Plane)'}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
        confirmTestId="datum-confirm-btn"
        cancelTestId="datum-cancel-btn"
        icon={<Layers className="w-4 h-4 text-sky-400" />}
      />

      <div className="p-3 space-y-3.5">
        {/* 三大工程模式切換頁籤 */}
        <div className="space-y-1">
          <label className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">
            基準面模式 (Reference Mode)
          </label>
          <div className="grid grid-cols-3 gap-1 p-0.5 bg-slate-900 rounded border border-slate-750">
            <button
              type="button"
              data-testid="datum-mode-offset"
              onClick={() => {
                setReferenceMode('OFFSET');
                setActiveSlot('ref1');
              }}
              className={`flex items-center justify-center gap-1 py-1.5 px-1 rounded text-[11px] font-medium transition-colors ${
                referenceMode === 'OFFSET'
                  ? 'bg-sky-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              }`}
              title="等距平移 (Offset Plane)"
            >
              <Sliders className="w-3.5 h-3.5" />
              <span>平移</span>
            </button>

            <button
              type="button"
              data-testid="datum-mode-angle"
              onClick={() => {
                setReferenceMode('ANGLE');
                setActiveSlot('ref1');
              }}
              className={`flex items-center justify-center gap-1 py-1.5 px-1 rounded text-[11px] font-medium transition-colors ${
                referenceMode === 'ANGLE'
                  ? 'bg-sky-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              }`}
              title="繞軸/邊線夾角旋轉 (Angle Plane)"
            >
              <Compass className="w-3.5 h-3.5" />
              <span>旋轉</span>
            </button>

            <button
              type="button"
              data-testid="datum-mode-midplane"
              onClick={() => {
                setReferenceMode('MIDPLANE');
                setActiveSlot('ref1');
              }}
              className={`flex items-center justify-center gap-1 py-1.5 px-1 rounded text-[11px] font-medium transition-colors ${
                referenceMode === 'MIDPLANE'
                  ? 'bg-sky-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              }`}
              title="兩面中間面 (MidPlane)"
            >
              <Split className="w-3.5 h-3.5" />
              <span>中性面</span>
            </button>
          </div>
        </div>

        {/* 第一參考選取槽 */}
        <FirstReferenceSlot
          activeSlot={activeSlot}
          setActiveSlot={setActiveSlot}
          selectedPlaneId1={selectedPlaneId1}
          setSelectedPlaneId1={setSelectedPlaneId1}
          ref1Face={ref1Face}
          resolvedRef1={resolvedRef1}
          existingCustomPlanes={existingCustomPlanes}
        />

        {/* 模式二：第二參考 (旋轉軸) */}
        {referenceMode === 'ANGLE' && (
          <AngleAxisSlot
            activeSlot={activeSlot}
            setActiveSlot={setActiveSlot}
            selectedAxisId={selectedAxisId}
            setSelectedAxisId={setSelectedAxisId}
            ref2Edge={ref2Edge}
            resolvedRef2Axis={resolvedRef2Axis}
          />
        )}

        {/* 模式三：第二參考 (中性面第二面) */}
        {referenceMode === 'MIDPLANE' && (
          <MidplaneSecondSlot
            activeSlot={activeSlot}
            setActiveSlot={setActiveSlot}
            selectedPlaneId2={selectedPlaneId2}
            setSelectedPlaneId2={setSelectedPlaneId2}
            ref2Face={ref2Face}
            resolvedRef2Plane={resolvedRef2Plane}
            existingCustomPlanes={existingCustomPlanes}
            isParallel={computedResult.isParallel}
          />
        )}

        {/* 參數輸入群與結果展示卡 */}
        <DatumPlaneParamsSection
          referenceMode={referenceMode}
          offsetExpr={offsetExpr}
          setOffsetExpr={setOffsetExpr}
          parsedOffsetResult={parsedOffsetResult}
          parsedOffset={parsedOffset}
          angleExpr={angleExpr}
          setAngleExpr={setAngleExpr}
          parsedAngleResult={parsedAngleResult}
          parsedAngle={parsedAngle}
          isReversed={isReversed}
          setIsReversed={setIsReversed}
          computedResult={computedResult}
        />
      </div>
    </div>
  );
};
