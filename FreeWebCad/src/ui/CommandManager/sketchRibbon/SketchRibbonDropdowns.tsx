/**
 * 草圖 Ribbon 工具列下拉按鈕子元件群 (SketchRibbonDropdowns)
 * File: FreeWebCad/src/ui/CommandManager/sketchRibbon/SketchRibbonDropdowns.tsx
 */

import React from 'react';
import {
  SketchCornerRectIcon,
  SketchCenterRectIcon,
  SketchThreePointRectIcon,
  SketchParallelogramIcon,
  SketchCenterCircleIcon,
  SketchThreePointCircleIcon,
  SketchEllipseIcon,
  SketchPartialEllipseIcon,
  SketchParabolaIcon,
  SketchThreePointArcIcon,
  SketchCenterArcIcon,
  SketchTangentArcIcon,
  SketchStraightSlotIcon,
  SketchCenterSlotIcon,
  SketchArcSlotIcon,
  SketchThreePointArcSlotIcon,
  SketchFilletIcon,
  SketchChamferIcon,
  SketchTrimIcon,
  SketchExtendIcon,
  SketchSplitIcon,
} from '../../../components/icons/CadIcons';
import { useSketchStore } from '../../../store/useSketchStore';
import { useUIStore } from '../../../store/useUIStore';
import { isTabletLayout } from '../../../utils/deviceProfile';
import { getSketchToolPrompt } from '../../../utils/sketchToolPrompts';
import { RibbonDropdownButton } from './RibbonDropdownButton';
import { tryStartSketch } from './sketchStarter';

const notifyToolPrompt = (tool: string, rectMode?: string, circleMode?: string): void => {
  const uiState = useUIStore.getState();
  uiState.setStatusMessage(
    getSketchToolPrompt(tool, {
      isTouch: isTabletLayout(uiState.layoutMode),
      rectMode,
      circleMode,
    })
  );
};

export const RectDropdownButton: React.FC = () => {
  const isSketching = useSketchStore((state) => state.isSketching);
  const activeTool = useSketchStore((state) => state.activeTool);
  const rectMode = useSketchStore((state) => state.rectMode);
  const setActiveTool = useSketchStore((state) => state.setActiveTool);
  const setRectMode = useSketchStore((state) => state.setRectMode);

  const handleRectToolClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('RECT')) return;
      return;
    }
    if (activeTool === 'RECT') {
      const nextMode = rectMode === 'CORNER' ? 'CENTER' : 'CORNER';
      setRectMode(nextMode);
      notifyToolPrompt('RECT', nextMode);
    } else {
      setActiveTool('RECT');
      notifyToolPrompt('RECT', rectMode);
    }
  };

  return (
    <RibbonDropdownButton
      label={
        rectMode === 'CENTER'
          ? '中心矩形'
          : rectMode === '3POINT'
          ? '三點矩形'
          : rectMode === 'PARALLELOGRAM'
          ? '平行四邊形'
          : '邊角矩形'
      }
      icon={
        rectMode === 'CENTER' ? (
          <SketchCenterRectIcon className="w-6 h-6" />
        ) : rectMode === '3POINT' ? (
          <SketchThreePointRectIcon className="w-6 h-6" />
        ) : rectMode === 'PARALLELOGRAM' ? (
          <SketchParallelogramIcon className="w-6 h-6" />
        ) : (
          <SketchCornerRectIcon className="w-6 h-6" />
        )
      }
      active={activeTool === 'RECT'}
      title={`${rectMode === 'CENTER' ? '中心矩形' : '邊角矩形'} (點擊啟用或切換模式)`}
      dropdownTitle="選擇矩形類型"
      onClick={handleRectToolClick}
      items={[
        {
          key: 'CORNER',
          label: '邊角矩形',
          description: '兩對角點定義',
          icon: <SketchCornerRectIcon className="w-5 h-5 shrink-0" />,
          active: rectMode === 'CORNER' && activeTool === 'RECT',
          onClick: () => {
            setRectMode('CORNER');
            if (!isSketching) tryStartSketch('RECT');
            else {
              setActiveTool('RECT');
              notifyToolPrompt('RECT', 'CORNER');
            }
          },
        },
        {
          key: 'CENTER',
          label: '中心矩形',
          description: '中心點向外擴展',
          icon: <SketchCenterRectIcon className="w-5 h-5 shrink-0" />,
          active: rectMode === 'CENTER' && activeTool === 'RECT',
          onClick: () => {
            setRectMode('CENTER');
            if (!isSketching) tryStartSketch('RECT');
            else {
              setActiveTool('RECT');
              notifyToolPrompt('RECT', 'CENTER');
            }
          },
        },
        {
          key: '3POINT',
          label: '三點矩形',
          description: '兩點定基準邊，一點定高',
          icon: <SketchThreePointRectIcon className="w-5 h-5 shrink-0" />,
          active: rectMode === '3POINT' && activeTool === 'RECT',
          onClick: () => {
            setRectMode('3POINT');
            if (!isSketching) tryStartSketch('RECT');
            else {
              setActiveTool('RECT');
              notifyToolPrompt('RECT', '3POINT');
            }
          },
        },
        {
          key: 'PARALLELOGRAM',
          label: '平行四邊形',
          description: '兩點定底邊，一點定斜邊',
          icon: <SketchParallelogramIcon className="w-5 h-5 shrink-0" />,
          active: rectMode === 'PARALLELOGRAM' && activeTool === 'RECT',
          onClick: () => {
            setRectMode('PARALLELOGRAM');
            if (!isSketching) tryStartSketch('RECT');
            else {
              setActiveTool('RECT');
              notifyToolPrompt('RECT', 'PARALLELOGRAM');
            }
          },
        },
      ]}
    />
  );
};

export const CircleDropdownButton: React.FC = () => {
  const isSketching = useSketchStore((state) => state.isSketching);
  const activeTool = useSketchStore((state) => state.activeTool);
  const circleMode = useSketchStore((state) => state.circleMode);
  const setActiveTool = useSketchStore((state) => state.setActiveTool);
  const setCircleMode = useSketchStore((state) => state.setCircleMode);

  return (
    <RibbonDropdownButton
      label={circleMode === '3POINT' ? '三點圓' : '圓形'}
      icon={
        circleMode === '3POINT' ? (
          <SketchThreePointCircleIcon className="w-6 h-6" />
        ) : (
          <SketchCenterCircleIcon className="w-6 h-6" />
        )
      }
      active={activeTool === 'CIRCLE'}
      title={`${circleMode === '3POINT' ? '三點圓' : '圓心圓'} (點擊切換)`}
      dropdownTitle="選擇圓形類型"
      onClick={() => {
        if (!isSketching) {
          if (!tryStartSketch('CIRCLE')) return;
          return;
        }
        const nextTool = activeTool === 'CIRCLE' ? 'SELECT' : 'CIRCLE';
        setActiveTool(nextTool);
        notifyToolPrompt(nextTool, undefined, circleMode);
      }}
      items={[
        {
          key: 'CENTER',
          label: '圓心圓',
          description: '中心點 + 半徑點',
          icon: <SketchCenterCircleIcon className="w-5 h-5 shrink-0" />,
          active: circleMode === 'CENTER' && activeTool === 'CIRCLE',
          onClick: () => {
            setCircleMode('CENTER');
            if (!isSketching) tryStartSketch('CIRCLE');
            else {
              setActiveTool('CIRCLE');
              notifyToolPrompt('CIRCLE', undefined, 'CENTER');
            }
          },
        },
        {
          key: '3POINT',
          label: '三點圓',
          description: '圓周上任三點確定圓',
          icon: <SketchThreePointCircleIcon className="w-5 h-5 shrink-0" />,
          active: circleMode === '3POINT' && activeTool === 'CIRCLE',
          onClick: () => {
            setCircleMode('3POINT');
            if (!isSketching) tryStartSketch('CIRCLE');
            else {
              setActiveTool('CIRCLE');
              notifyToolPrompt('CIRCLE', undefined, '3POINT');
            }
          },
        },
      ]}
    />
  );
};

export const EllipseDropdownButton: React.FC = () => {
  const isSketching = useSketchStore((state) => state.isSketching);
  const activeTool = useSketchStore((state) => state.activeTool);
  const setActiveTool = useSketchStore((state) => state.setActiveTool);

  return (
    <RibbonDropdownButton
      label={activeTool === 'ARC_OF_ELLIPSE' ? '部分橢圓' : activeTool === 'PARABOLA' ? '拋物線' : '橢圓'}
      icon={
        activeTool === 'ARC_OF_ELLIPSE' ? (
          <SketchPartialEllipseIcon className="w-6 h-6" />
        ) : activeTool === 'PARABOLA' ? (
          <SketchParabolaIcon className="w-6 h-6" />
        ) : (
          <SketchEllipseIcon className="w-6 h-6" />
        )
      }
      active={activeTool === 'ELLIPSE' || activeTool === 'ARC_OF_ELLIPSE' || activeTool === 'PARABOLA'}
      title="橢圓與圓錐曲線 (包含橢圓、部分橢圓弧與拋物線)"
      dropdownTitle="選擇圓錐曲線類型"
      onClick={() => {
        if (!isSketching) {
          if (!tryStartSketch('ELLIPSE')) return;
        } else {
          setActiveTool('ELLIPSE');
          notifyToolPrompt('ELLIPSE');
        }
      }}
      items={[
        {
          key: 'ELLIPSE',
          label: '橢圓',
          description: '中心 + 長短軸端點',
          icon: <SketchEllipseIcon className="w-5 h-5 shrink-0" />,
          active: activeTool === 'ELLIPSE',
          onClick: () => {
            if (!isSketching) tryStartSketch('ELLIPSE');
            else {
              setActiveTool('ELLIPSE');
              notifyToolPrompt('ELLIPSE');
            }
          },
        },
        {
          key: 'ARC_OF_ELLIPSE',
          label: '部分橢圓弧',
          description: '中心 + 長短軸 + 掃掠角',
          icon: <SketchPartialEllipseIcon className="w-5 h-5 shrink-0" />,
          active: activeTool === 'ARC_OF_ELLIPSE',
          onClick: () => {
            if (!isSketching) tryStartSketch('ARC_OF_ELLIPSE');
            else {
              setActiveTool('ARC_OF_ELLIPSE');
              notifyToolPrompt('ARC_OF_ELLIPSE');
            }
          },
        },
        {
          key: 'PARABOLA',
          label: '拋物線',
          description: '頂點 + 焦距 + 開口寬',
          icon: <SketchParabolaIcon className="w-5 h-5 shrink-0" />,
          active: activeTool === 'PARABOLA',
          onClick: () => {
            if (!isSketching) tryStartSketch('PARABOLA');
            else {
              setActiveTool('PARABOLA');
              notifyToolPrompt('PARABOLA');
            }
          },
        },
      ]}
    />
  );
};

export const ArcDropdownButton: React.FC = () => {
  const isSketching = useSketchStore((state) => state.isSketching);
  const activeTool = useSketchStore((state) => state.activeTool);
  const arcMode = useSketchStore((state) => state.arcMode);
  const setActiveTool = useSketchStore((state) => state.setActiveTool);
  const setArcMode = useSketchStore((state) => state.setArcMode);

  return (
    <RibbonDropdownButton
      label={arcMode === 'CENTER' ? '圓心弧' : arcMode === 'TANGENT' ? '相切弧' : '三點弧'}
      icon={
        arcMode === 'CENTER' ? (
          <SketchCenterArcIcon className="w-6 h-6" />
        ) : arcMode === 'TANGENT' ? (
          <SketchTangentArcIcon className="w-6 h-6" />
        ) : (
          <SketchThreePointArcIcon className="w-6 h-6" />
        )
      }
      active={activeTool === 'ARC'}
      title={`${arcMode === 'CENTER' ? '圓心弧' : arcMode === 'TANGENT' ? '相切弧' : '三點弧'}`}
      dropdownTitle="選擇圓弧類型"
      onClick={() => {
        if (!isSketching) {
          if (!tryStartSketch('ARC')) return;
          return;
        }
        const nextTool = activeTool === 'ARC' ? 'SELECT' : 'ARC';
        setActiveTool(nextTool);
        notifyToolPrompt(nextTool);
      }}
      items={[
        {
          key: '3POINT',
          label: '三點定弧',
          description: '起點、終點、弧上點',
          icon: <SketchThreePointArcIcon className="w-5 h-5 shrink-0" />,
          active: arcMode === '3POINT' && activeTool === 'ARC',
          onClick: () => {
            setArcMode('3POINT');
            if (!isSketching) tryStartSketch('ARC');
            else {
              setActiveTool('ARC');
              notifyToolPrompt('ARC');
            }
          },
        },
        {
          key: 'CENTER',
          label: '圓心起訖弧',
          description: '圓心、起點、掃過終點',
          icon: <SketchCenterArcIcon className="w-5 h-5 shrink-0" />,
          active: arcMode === 'CENTER' && activeTool === 'ARC',
          onClick: () => {
            setArcMode('CENTER');
            if (!isSketching) tryStartSketch('ARC');
            else {
              setActiveTool('ARC');
              notifyToolPrompt('ARC');
            }
          },
        },
        {
          key: 'TANGENT',
          label: '相切弧',
          description: '端點相切平滑過渡',
          icon: <SketchTangentArcIcon className="w-5 h-5 shrink-0" />,
          active: arcMode === 'TANGENT' && activeTool === 'ARC',
          onClick: () => {
            setArcMode('TANGENT');
            if (!isSketching) tryStartSketch('ARC');
            else {
              setActiveTool('ARC');
              notifyToolPrompt('ARC');
            }
          },
        },
      ]}
    />
  );
};

export const SlotDropdownButton: React.FC = () => {
  const isSketching = useSketchStore((state) => state.isSketching);
  const activeTool = useSketchStore((state) => state.activeTool);
  const slotMode = useSketchStore((state) => state.slotMode);
  const setActiveTool = useSketchStore((state) => state.setActiveTool);
  const setSlotMode = useSketchStore((state) => state.setSlotMode);

  const selectSlot = () => {
    if (!isSketching) {
      if (!tryStartSketch('SLOT')) return;
      return;
    }
    const nextTool = activeTool === 'SLOT' ? 'SELECT' : 'SLOT';
    setActiveTool(nextTool);
    notifyToolPrompt(nextTool);
    if (nextTool === 'SLOT') {
      useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
    }
  };

  return (
    <RibbonDropdownButton
      label={
        slotMode === 'CENTER_STRAIGHT'
          ? '中心槽口'
          : slotMode === 'ARC'
          ? '圓弧槽口'
          : slotMode === '3POINT_ARC'
          ? '3點弧槽'
          : '直槽口'
      }
      icon={
        slotMode === 'CENTER_STRAIGHT' ? (
          <SketchCenterSlotIcon className="w-6 h-6" />
        ) : slotMode === 'ARC' ? (
          <SketchArcSlotIcon className="w-6 h-6" />
        ) : slotMode === '3POINT_ARC' ? (
          <SketchThreePointArcSlotIcon className="w-6 h-6" />
        ) : (
          <SketchStraightSlotIcon className="w-6 h-6" />
        )
      }
      active={activeTool === 'SLOT'}
      title={
        slotMode === 'CENTER_STRAIGHT'
          ? '中心點直槽口 (中心點 + 端點圓心 + 半徑)'
          : slotMode === 'ARC'
          ? '圓弧槽口 (圓心起訖弧 + 槽寬半徑)'
          : slotMode === '3POINT_ARC'
          ? '三點圓弧槽口 (三點定弧 + 槽寬半徑)'
          : '直槽口 (兩中心點 + 槽寬半徑)'
      }
      dropdownTitle="選擇槽口類型"
      menuWidth="w-48"
      onClick={selectSlot}
      items={[
        {
          key: 'STRAIGHT',
          label: '直槽口',
          description: '兩端圓心 + 槽寬半徑',
          icon: <SketchStraightSlotIcon className="w-5 h-5 shrink-0" />,
          active: slotMode === 'STRAIGHT' && activeTool === 'SLOT',
          onClick: () => {
            if (!isSketching) tryStartSketch('SLOT');
            else setActiveTool('SLOT');
            setSlotMode('STRAIGHT');
            useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
          },
        },
        {
          key: 'CENTER_STRAIGHT',
          label: '中心點直槽口',
          description: '中心點 + 端點圓心 + 半徑',
          icon: <SketchCenterSlotIcon className="w-5 h-5 shrink-0" />,
          active: slotMode === 'CENTER_STRAIGHT' && activeTool === 'SLOT',
          onClick: () => {
            if (!isSketching) tryStartSketch('SLOT');
            else setActiveTool('SLOT');
            setSlotMode('CENTER_STRAIGHT');
            useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
          },
        },
        {
          key: 'ARC',
          label: '圓弧槽口',
          description: '圓心起訖弧 + 槽寬半徑',
          icon: <SketchArcSlotIcon className="w-5 h-5 shrink-0" />,
          active: slotMode === 'ARC' && activeTool === 'SLOT',
          onClick: () => {
            if (!isSketching) tryStartSketch('SLOT');
            else setActiveTool('SLOT');
            setSlotMode('ARC');
            useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
          },
        },
        {
          key: '3POINT_ARC',
          label: '三點圓弧槽口',
          description: '三點定弧 + 槽寬半徑',
          icon: <SketchThreePointArcSlotIcon className="w-5 h-5 shrink-0" />,
          active: slotMode === '3POINT_ARC' && activeTool === 'SLOT',
          onClick: () => {
            if (!isSketching) tryStartSketch('SLOT');
            else setActiveTool('SLOT');
            setSlotMode('3POINT_ARC');
            useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
          },
        },
      ]}
    />
  );
};

export interface FilletChamferProps {
  onFilletClick: () => void;
  onChamferClick: () => void;
}

export const FilletChamferDropdownButton: React.FC<FilletChamferProps> = ({
  onFilletClick,
  onChamferClick,
}) => {
  const activeTool = useSketchStore((state) => state.activeTool);

  return (
    <RibbonDropdownButton
      label={activeTool === 'CHAMFER' ? '草圖倒角' : '草圖圓角'}
      icon={
        activeTool === 'CHAMFER' ? (
          <SketchChamferIcon className="w-6 h-6" />
        ) : (
          <SketchFilletIcon className="w-6 h-6" />
        )
      }
      active={activeTool === 'FILLET' || activeTool === 'CHAMFER'}
      title="草圖圓角 / 倒角"
      dropdownTitle="選擇圓角或倒角"
      onClick={onFilletClick}
      items={[
        {
          key: 'FILLET',
          label: '草圖圓角',
          description: '兩相交線平滑導圓',
          icon: <SketchFilletIcon className="w-5 h-5 shrink-0" />,
          active: activeTool === 'FILLET',
          onClick: onFilletClick,
        },
        {
          key: 'CHAMFER',
          label: '草圖倒角',
          description: '角隅斜切切除',
          icon: <SketchChamferIcon className="w-5 h-5 shrink-0" />,
          active: activeTool === 'CHAMFER',
          onClick: onChamferClick,
        },
      ]}
    />
  );
};

export interface TrimDropdownProps {
  onExtendClick: () => void;
  onSplitClick: () => void;
}

export const TrimDropdownButton: React.FC<TrimDropdownProps> = ({
  onExtendClick,
  onSplitClick,
}) => {
  const isSketching = useSketchStore((state) => state.isSketching);
  const activeTool = useSketchStore((state) => state.activeTool);
  const setActiveTool = useSketchStore((state) => state.setActiveTool);

  const handleTrimClick = () => {
    if (!isSketching) {
      if (!tryStartSketch('TRIM')) return;
      return;
    }
    const nextTool = activeTool === 'TRIM' ? 'SELECT' : 'TRIM';
    setActiveTool(nextTool);
    notifyToolPrompt(nextTool);
  };

  return (
    <RibbonDropdownButton
      label={activeTool === 'SPLIT' ? '分割邊線' : '剪裁圖元'}
      icon={
        activeTool === 'SPLIT' ? (
          <SketchSplitIcon className="w-6 h-6" />
        ) : (
          <SketchTrimIcon className="w-6 h-6" />
        )
      }
      active={activeTool === 'TRIM' || activeTool === 'SPLIT'}
      title={activeTool === 'SPLIT' ? '分割圖元' : '剪裁圖元'}
      dropdownTitle="選擇修剪或分割類型"
      onClick={handleTrimClick}
      items={[
        {
          key: 'TRIM',
          label: '剪裁圖元',
          description: 'Power Trim 劃過修剪',
          icon: <SketchTrimIcon className="w-5 h-5 shrink-0" />,
          active: activeTool === 'TRIM',
          onClick: handleTrimClick,
        },
        {
          key: 'EXTEND',
          label: '延伸邊線',
          description: '延伸至鄰近實體邊界',
          icon: <SketchExtendIcon className="w-5 h-5 shrink-0" />,
          active: activeTool === 'EXTEND',
          onClick: onExtendClick,
        },
        {
          key: 'SPLIT',
          label: '分割圖元',
          description: '一點切斷為兩子圖元',
          icon: <SketchSplitIcon className="w-5 h-5 shrink-0" />,
          active: activeTool === 'SPLIT',
          onClick: onSplitClick,
        },
      ]}
    />
  );
};
