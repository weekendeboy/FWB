/**
 * SolidWorks 專業經典草圖工具列 Ribbon 元件 (SketchRibbon)
 * File: FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx
 */

import React, { useRef, useEffect } from 'react';
import {
  SketchDrawIcon,
  SketchFinishIcon,
  SmartDimensionIcon,
  SketchLineIcon,
  SketchBSplineIcon,
  SketchPolygonIcon,
  SketchPointIcon,
  SketchTextIcon,
  SketchConstructionIcon,
  SketchExtendIcon,
  SketchConvertEntitiesIcon,
  SketchOffsetIcon,
  SketchMirrorIcon,
  SketchPatternIcon,
  SketchMoveIcon,
  SketchRotateIcon,
  SketchScaleIcon,
  SketchJoinIcon,
  NormalToPlaneIcon,
  SketchSnapIcon,
  SketchAutoConstrainIcon,
} from '../../components/icons/CadIcons';
import { useSketchStore, SketchActiveTool } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { isTabletLayout } from '../../utils/deviceProfile';
import { getSketchToolPrompt } from '../../utils/sketchToolPrompts';
import {
  RibbonButton,
  RibbonDivider,
  CornerRectangleIcon,
  CenterRectangleIcon,
  EllipseRibbonIcon,
} from './sketchRibbon/ribbonToolsConfig';
import {
  RectDropdownButton,
  CircleDropdownButton,
  EllipseDropdownButton,
  ArcDropdownButton,
  SlotDropdownButton,
  FilletChamferDropdownButton,
  TrimDropdownButton,
} from './sketchRibbon/SketchRibbonDropdowns';
import {
  resolveSelectedPlaneOrFace,
  tryStartSketch,
  executeConvertEntities,
} from './sketchRibbon/sketchStarter';

export {
  resolveSelectedPlaneOrFace,
  tryStartSketch,
  CornerRectangleIcon,
  CenterRectangleIcon,
  EllipseRibbonIcon,
};

export const SketchRibbon: React.FC = () => {
  const isSketching = useSketchStore((state) => state.isSketching);
  const activeTool = useSketchStore((state) => state.activeTool);
  const isConstructionMode = useSketchStore((state) => state.isConstructionMode);
  const autoConstraintsEnabled = useSketchStore((state) => state.autoConstraintsEnabled);
  const snapEnabled = useSketchStore((state) => state.snapEnabled);
  const selectedEntityIds = useSketchStore((state) => state.selectedEntityIds);
  const supportPlaneId = useSketchStore((state) => state.supportPlaneId);
  const attachmentOffset = useSketchStore((state) => state.attachmentOffset);
  const isPlaneReversed = useSketchStore((state) => state.isPlaneReversed);

  const setActiveTool = useSketchStore((state) => state.setActiveTool);
  const confirmSketch = useSketchStore((state) => state.confirmSketch);
  const toggleConstructionMode = useSketchStore((state) => state.toggleConstructionMode);
  const setAutoConstraintsEnabled = useSketchStore((state) => state.setAutoConstraintsEnabled);
  const setSnapEnabled = useSketchStore((state) => state.setSnapEnabled);
  const toggleSelectedEntitiesConstruction = useSketchStore((state) => state.toggleSelectedEntitiesConstruction);
  const joinSelectedEntities = useSketchStore((state) => state.joinSelectedEntities);
  const setSketchAttachment = useSketchStore((state) => state.setSketchAttachment);

  const handleConvertEntitiesClick = () => {
    executeConvertEntities(supportPlaneId);
  };

  const handleOffsetEntitiesClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('OFFSET')) return;
      return;
    }
    setActiveTool(activeTool === 'OFFSET' ? 'SELECT' : 'OFFSET');
    useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
    useUIStore.getState().setStatusMessage('等距圖元：請在視埠中點選線段、圓弧或鏈條進行偏移');
  };

  const handleMirrorEntitiesClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('MIRROR')) return;
      return;
    }
    setActiveTool(activeTool === 'MIRROR' ? 'SELECT' : 'MIRROR');
    useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
    useUIStore.getState().setStatusMessage('鏡射圖元：請在左側面板指定圖元與對稱軸');
  };

  const handlePatternEntitiesClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('PATTERN')) return;
      return;
    }
    setActiveTool(activeTool === 'PATTERN' ? 'SELECT' : 'PATTERN');
    useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
    useUIStore.getState().setStatusMessage('草圖陣列：請在左側面板設定線性或環狀陣列參數');
  };

  const handleMoveEntitiesClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('MOVE')) return;
      return;
    }
    setActiveTool(activeTool === 'MOVE' ? 'SELECT' : 'MOVE');
    useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
    useUIStore.getState().setStatusMessage('移動圖元：請在左側面板設定平移位移量');
  };

  const handleRotateEntitiesClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('ROTATE')) return;
      return;
    }
    setActiveTool(activeTool === 'ROTATE' ? 'SELECT' : 'ROTATE');
    useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
    useUIStore.getState().setStatusMessage('旋轉圖元：請在左側面板設定中心點與角度');
  };

  const handleScaleEntitiesClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('SCALE')) return;
      return;
    }
    setActiveTool(activeTool === 'SCALE' ? 'SELECT' : 'SCALE');
    useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
    useUIStore.getState().setStatusMessage('縮放圖元：請在左側面板設定基準點與縮放倍率');
  };

  const handleJoinCurvesClick = async () => {
    if (!isSketching) return;
    const ok = await joinSelectedEntities();
    if (ok) {
      useUIStore.getState().setStatusMessage('已成功縫合端點並建立重合約束');
    } else {
      useUIStore.getState().setStatusMessage('無法縫合端點：請先選取 2 個圖元或 2 個相鄰端點');
    }
  };

  const handleTextToolClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('TEXT')) return;
      useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
      return;
    }
    const nextTool = activeTool === 'TEXT' ? 'SELECT' : 'TEXT';
    setActiveTool(nextTool);
    if (nextTool === 'TEXT') {
      useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
      useUIStore.getState().setStatusMessage('草圖文字：請在左側屬性面板設定內容後，單擊畫布放置文字');
    } else {
      useUIStore.getState().setStatusMessage('已切換為選取模式');
    }
  };

  const sketchStartTimeRef = useRef<number>(0);
  useEffect(() => {
    if (isSketching) {
      sketchStartTimeRef.current = Date.now();
    }
  }, [isSketching]);

  const handleToggleSketch = () => {
    if (isSketching) {
      // 防呆防手震：草圖剛開啟 400ms 內忽略退出請求，防止雙擊「草圖繪製」瞬間閃退
      if (Date.now() - sketchStartTimeRef.current < 400) {
        return;
      }
      void confirmSketch();
    } else {
      tryStartSketch('SELECT');
    }
  };

  const selectTool = (tool: SketchActiveTool) => {
    if (!isSketching) {
      if (!tryStartSketch(tool)) return;
      return;
    }
    const nextTool = activeTool === tool ? 'SELECT' : tool;
    setActiveTool(nextTool);
    const uiState = useUIStore.getState();
    const sketchState = useSketchStore.getState();
    uiState.setStatusMessage(
      getSketchToolPrompt(nextTool, {
        isTouch: isTabletLayout(uiState.layoutMode),
        rectMode: sketchState.rectMode,
        circleMode: sketchState.circleMode,
      })
    );
  };

  const handleFilletClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('FILLET')) return;
      return;
    }
    const nextTool = activeTool === 'FILLET' ? 'SELECT' : 'FILLET';
    if (nextTool === 'FILLET' && selectedEntityIds.length !== 2) {
      useSketchStore.getState().clearSketchSelection();
    }
    setActiveTool(nextTool);
    useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
    useUIStore.getState().setStatusMessage('草圖圓角：點選兩相鄰線段或角隅建立圓角');
  };

  const handleChamferClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('CHAMFER')) return;
      return;
    }
    const nextTool = activeTool === 'CHAMFER' ? 'SELECT' : 'CHAMFER';
    if (nextTool === 'CHAMFER' && selectedEntityIds.length !== 2) {
      useSketchStore.getState().clearSketchSelection();
    }
    setActiveTool(nextTool);
    useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
    useUIStore.getState().setStatusMessage('草圖倒角：點選兩相鄰線段或角隅建立倒角');
  };

  const handlePolygonClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('POLYGON')) return;
      return;
    }
    setActiveTool(activeTool === 'POLYGON' ? 'SELECT' : 'POLYGON');
    useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
    useUIStore.getState().setStatusMessage('正多邊形：點選中心點後向外拖曳');
  };

  const handleExtendClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('EXTEND')) return;
      return;
    }
    const nextTool = activeTool === 'EXTEND' ? 'SELECT' : 'EXTEND';
    setActiveTool(nextTool);
    if (nextTool === 'EXTEND') {
      useUIStore.getState().setStatusMessage('延伸邊線：點選線段或圓弧端點以延伸至鄰近實體邊界');
    } else {
      useUIStore.getState().setStatusMessage('已切換為選取模式');
    }
  };

  const handleSplitClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('SPLIT')) return;
      return;
    }
    setActiveTool(activeTool === 'SPLIT' ? 'SELECT' : 'SPLIT');
    useUIStore.getState().setStatusMessage('分割邊線：點選線段或圓弧上欲切斷之位置');
  };

  const handleNormalToClick = () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '8', ctrlKey: true }));
  };

  return (
    <div className="flex items-center h-full gap-0.5">
      {/* 1. 草圖主要動作按鈕 */}
      <RibbonButton
        label={isSketching ? '結束草圖' : '草圖繪製'}
        icon={
          isSketching ? (
            <SketchFinishIcon className="w-6 h-6" />
          ) : (
            <SketchDrawIcon className="w-6 h-6" />
          )
        }
        active={isSketching}
        onClick={handleToggleSketch}
        title={isSketching ? '完成並離開草圖 (D / Enter)' : '建立或編輯 2D 草圖'}
      />

      {/* 2. 智慧型尺寸標註 */}
      <RibbonButton
        label="智慧型尺寸"
        icon={<SmartDimensionIcon className="w-6 h-6" />}
        active={activeTool === 'SMART_DIMENSION'}
        onClick={() => selectTool('SMART_DIMENSION')}
        title="智慧型尺寸 (標註長度、距離、半徑或角度)"
      />

      <RibbonDivider />

      {/* 3. 基礎幾何圖元：直線 */}
      <RibbonButton
        label="直線"
        icon={<SketchLineIcon className="w-6 h-6" />}
        active={activeTool === 'LINE'}
        onClick={() => selectTool('LINE')}
        title="直線 (點擊兩點繪製線段，連續點擊自動接合)"
      />

      {/* 4. 矩形 */}
      <RectDropdownButton />

      {/* 5. 圓形 */}
      <CircleDropdownButton />

      {/* 5.5. 橢圓工具組 */}
      <EllipseDropdownButton />

      {/* 5.6. B-Spline 曲線獨立按鈕 */}
      <RibbonButton
        label="B-Spline"
        icon={<SketchBSplineIcon className="w-6 h-6" />}
        active={activeTool === 'BSPLINE'}
        onClick={() => {
          if (!isSketching) {
            if (!tryStartSketch('BSPLINE')) return;
          } else {
            const nextTool = activeTool === 'BSPLINE' ? 'SELECT' : 'BSPLINE';
            setActiveTool(nextTool);
            const uiState = useUIStore.getState();
            uiState.setStatusMessage(
              getSketchToolPrompt(nextTool, { isTouch: isTabletLayout(uiState.layoutMode) })
            );
          }
        }}
        title="B-Spline 自由曲線 (控制多邊形 Style Spline，連續單擊放置頂點，Enter 結束)"
      />

      {/* 6. 圓弧 */}
      <ArcDropdownButton />

      {/* 7. 正多邊形 */}
      <RibbonButton
        label="正多邊形"
        icon={<SketchPolygonIcon className="w-6 h-6" />}
        active={activeTool === 'POLYGON'}
        onClick={handlePolygonClick}
        title="正多邊形 (指定邊數，點選中心與外接/內切半徑)"
      />

      {/* 8. 槽口 */}
      <SlotDropdownButton />

      {/* 9. 草圖點 */}
      <RibbonButton
        label="點"
        icon={<SketchPointIcon className="w-6 h-6" />}
        active={activeTool === 'POINT'}
        onClick={() => selectTool('POINT')}
        title="點 (單擊以在草圖平面建立草圖點)"
      />

      {/* 9.5. 草圖向量文字 */}
      <RibbonButton
        label="文字"
        icon={<SketchTextIcon className="w-6 h-6" />}
        active={activeTool === 'TEXT'}
        onClick={handleTextToolClick}
        title="草圖文字 (Sketch Text / ShapeString: 產生閉合可拉伸工程字輪廓並支援沿直線/圓弧排列)"
      />

      <RibbonDivider />

      {/* 10. 草圖圓角與倒角 */}
      <FilletChamferDropdownButton
        onFilletClick={handleFilletClick}
        onChamferClick={handleChamferClick}
      />

      {/* 建構幾何線模式開關 */}
      <RibbonButton
        label="建構線"
        icon={<SketchConstructionIcon className="w-6 h-6" />}
        active={isConstructionMode}
        onClick={() => {
          if (selectedEntityIds.length > 0) {
            toggleSelectedEntitiesConstruction();
          } else {
            toggleConstructionMode();
          }
        }}
        title="建構幾何線 (虛線，作為輔助線不參與實體特徵成形)"
      />

      {/* 11. 修剪圖元下拉選單 */}
      <TrimDropdownButton
        onExtendClick={handleExtendClick}
        onSplitClick={handleSplitClick}
      />

      {/* 12. 顯著一級延伸圖元按鈕 */}
      <RibbonButton
        label="延伸圖元"
        icon={<SketchExtendIcon className="w-6 h-6" />}
        active={activeTool === 'EXTEND'}
        onClick={handleExtendClick}
        title="延伸圖元 (Extend: 延伸至鄰近實體邊界)"
      />

      {/* 10. 轉換實體圖元 */}
      <RibbonButton
        label="轉換實體"
        icon={<SketchConvertEntitiesIcon className="w-6 h-6" />}
        active={activeTool === 'CONVERT'}
        onClick={handleConvertEntitiesClick}
        title="轉換實體圖元 (將選取的 3D 實體邊線投影至當前草圖平面)"
      />

      {/* 11. 等距圖元 */}
      <RibbonButton
        label="等距圖元"
        icon={<SketchOffsetIcon className="w-6 h-6" />}
        active={activeTool === 'OFFSET'}
        onClick={handleOffsetEntitiesClick}
        title="等距圖元 (對選取的輪廓生成指定距離的等距線條)"
      />

      {/* 12. 鏡射圖元 */}
      <RibbonButton
        label="鏡射圖元"
        icon={<SketchMirrorIcon className="w-6 h-6" />}
        active={activeTool === 'MIRROR'}
        onClick={handleMirrorEntitiesClick}
        title="鏡射圖元 (對選取的草圖圖元相對於中心線或實線建立對稱複本)"
      />

      {/* 13. 草圖陣列 */}
      <RibbonButton
        label="草圖陣列"
        icon={<SketchPatternIcon className="w-6 h-6" />}
        active={activeTool === 'PATTERN'}
        onClick={handlePatternEntitiesClick}
        title="草圖陣列 (對選取的圖元建立線性或環狀等距分佈實例)"
      />

      {/* 14. 移動圖元 */}
      <RibbonButton
        label="移動圖元"
        icon={<SketchMoveIcon className="w-6 h-6" />}
        active={activeTool === 'MOVE'}
        onClick={handleMoveEntitiesClick}
        title="移動圖元 (平移選取的草圖圖元或產生平移複本)"
      />

      {/* 15. 旋轉圖元 */}
      <RibbonButton
        label="旋轉圖元"
        icon={<SketchRotateIcon className="w-6 h-6" />}
        active={activeTool === 'ROTATE'}
        onClick={handleRotateEntitiesClick}
        title="旋轉圖元 (繞指定中心點旋轉選取的草圖圖元)"
      />

      {/* 16. 縮放圖元 */}
      <RibbonButton
        label="縮放圖元"
        icon={<SketchScaleIcon className="w-6 h-6" />}
        active={activeTool === 'SCALE'}
        onClick={handleScaleEntitiesClick}
        title="縮放圖元 (繞指定基準點等比縮放選取的草圖圖元)"
      />

      {/* 17. 合併端點 */}
      <RibbonButton
        label="合併端點"
        icon={<SketchJoinIcon className="w-6 h-6" />}
        active={activeTool === 'JOIN'}
        onClick={handleJoinCurvesClick}
        title="合併端點 (自動搜尋選取圖元最近開放端點並建立重合約束)"
      />

      <RibbonDivider />

      {/* 10. 正視於快捷視角 */}
      <RibbonButton
        label="正視於"
        icon={<NormalToPlaneIcon className="w-6 h-6" />}
        onClick={handleNormalToClick}
        badge="Ctrl+8"
        title="正視於草圖基準面 (Ctrl+8)"
      />

      {/* 10.5 幾何吸附與自動幾何約束切換鈕 */}
      <RibbonButton
        label="幾何吸附"
        icon={
          <SketchSnapIcon
            className={`w-6 h-6 transition-opacity ${
              snapEnabled ? 'opacity-100' : 'opacity-40 grayscale'
            }`}
          />
        }
        active={snapEnabled}
        onClick={() => setSnapEnabled(!snapEnabled)}
        title="物件幾何吸附開關 (端點/中點/圓心/正交，按住 Alt 可暫時略過)"
      />

      <RibbonButton
        label="自動約束"
        icon={
          <SketchAutoConstrainIcon
            className={`w-6 h-6 transition-opacity ${
              autoConstraintsEnabled ? 'opacity-100' : 'opacity-40 grayscale'
            }`}
          />
        }
        active={autoConstraintsEnabled}
        onClick={() => setAutoConstraintsEnabled(!autoConstraintsEnabled)}
        title="自動幾何約束開關 (水平/垂直/重合/相切自動推論，按住 Alt 可暫時略過)"
      />

      {/* 18. 草圖附著偏移與法向反轉控制 */}
      {isSketching && (
        <>
          <RibbonDivider />
          <div className="flex flex-col justify-center px-2 py-0.5 h-[60px] bg-slate-800/50 border border-slate-700/60 rounded text-[10px] text-slate-300 gap-1">
            <div className="flex items-center gap-1">
              <span className="text-slate-400 whitespace-nowrap">偏移(mm):</span>
              <input
                type="number"
                step="1"
                value={attachmentOffset}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  setSketchAttachment(Number.isFinite(val) ? val : 0, isPlaneReversed);
                }}
                aria-label="草圖附著偏移"
                className="w-14 px-1 py-0.5 bg-slate-900 border border-slate-700 rounded text-[11px] text-white font-mono focus:outline-none focus:border-blue-500"
              />
            </div>
            <button
              type="button"
              onClick={() => setSketchAttachment(attachmentOffset, !isPlaneReversed)}
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium border transition-colors ${
                isPlaneReversed
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                  : 'bg-slate-700/60 text-slate-300 border-slate-600/60 hover:bg-slate-700'
              }`}
              title="反轉草圖平面法向 (N -> -N, U -> -U 維持右手正交座標系)"
            >
              {isPlaneReversed ? '法向：已反轉' : '反轉法向'}
            </button>
          </div>
        </>
      )}
    </div>
  );
};
