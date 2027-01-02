import { useSketchStore, SketchActiveTool } from '../../../store/useSketchStore';
import { useCadStore } from '../../../store/useCadStore';
import { useUIStore } from '../../../store/useUIStore';
import {
  getSketchPlaneFromId,
  resolvePlaneFromSelection,
  SketchPlaneDefinition,
} from '../../../utils/sketchPlaneMath';
import {
  ConvertEntitiesTool,
  projectOtherSketchEntitiesToPlane,
} from '../../../viewport/tools/ConvertEntitiesTool';
import { TopoSubShapeRef } from '../../../types/tnp';
import { SketchFeature } from '../../../types/features';
import { SketchEntity, SketchConstraint } from '../../../types/sketch';
import { isTabletLayout } from '../../../utils/deviceProfile';
import { getSketchToolPrompt } from '../../../utils/sketchToolPrompts';

export const resolveSelectedPlaneOrFace = (): {
  planeId: string;
  planeDef: SketchPlaneDefinition;
  supportFaceRef?: TopoSubShapeRef;
} | null | 'REJECTED_CURVED' => {
  const { selectedIds, selectedSubShapes, meshPayloads, document } = useCadStore.getState();
  return resolvePlaneFromSelection(selectedIds, selectedSubShapes, meshPayloads, document);
};

const scheduleNormalToSketch = (): void => {
  if (typeof window === 'undefined') return;
  const dispatchNormalTo = () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '8', ctrlKey: true }));
  };
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    queueMicrotask(dispatchNormalTo);
  } else {
    setTimeout(dispatchNormalTo, 50);
  }
};

export const tryStartSketch = (requestedTool: SketchActiveTool = 'SELECT'): boolean => {
  const uiState = useUIStore.getState();
  const isTouch = isTabletLayout(uiState.layoutMode);
  const resolved = resolveSelectedPlaneOrFace();
  if (resolved === 'REJECTED_CURVED') {
    uiState.setStatusMessage('請選取平坦表面或基準面以建立草圖', { severity: 'warning' });
    return false;
  }
  if (resolved) {
    useSketchStore
      .getState()
      .startSketch(`sketch-${Date.now()}`, resolved.planeId, resolved.planeDef, resolved.supportFaceRef);
    uiState.setIsWaitingForSketchPlane(false);
    uiState.setActiveRibbonTab('SKETCH');
    if (requestedTool && requestedTool !== 'SELECT') {
      useSketchStore.getState().setActiveTool(requestedTool);
      const sketchState = useSketchStore.getState();
      uiState.setStatusMessage(
        getSketchToolPrompt(requestedTool, {
          isTouch,
          rectMode: sketchState.rectMode,
          circleMode: sketchState.circleMode,
        })
      );
    } else {
      uiState.setStatusMessage(`已在 ${resolved.planeDef.name} 建立草圖`);
    }
    scheduleNormalToSketch();
    return true;
  }

  // 若未事先選取任何平面：
  const { meshPayloads, document } = useCadStore.getState();
  if (meshPayloads.length === 0) {
    // 觸控模式：跳出基準面選擇卡片，避免誤建於預設平面
    if (isTouch) {
      uiState.setIsWaitingForSketchPlane(true);
      uiState.openSketchPlanePicker(requestedTool ?? 'SELECT');
      uiState.setStatusMessage('草圖繪製：請選擇前／上／右基準面或自訂基準面');
      return false;
    }

    // 桌機模式空場景：維持自動以「前基準面」建立草圖（保留既有桌機測試契約）
    const frontPlaneDef = getSketchPlaneFromId('plane-front', document);
    useSketchStore
      .getState()
      .startSketch(`sketch-${Date.now()}`, 'plane-front', frontPlaneDef);
    uiState.setIsWaitingForSketchPlane(false);
    uiState.setActiveRibbonTab('SKETCH');
    if (requestedTool && requestedTool !== 'SELECT') {
      useSketchStore.getState().setActiveTool(requestedTool);
      const sketchState = useSketchStore.getState();
      uiState.setStatusMessage(
        getSketchToolPrompt(requestedTool, {
          isTouch: false,
          rectMode: sketchState.rectMode,
          circleMode: sketchState.circleMode,
        })
      );
    } else {
      uiState.setStatusMessage('已自動在「前基準面」建立草圖');
    }
    scheduleNormalToSketch();
    return true;
  }

  // 先按「草圖繪製」再選面：若未選取任何平面且場景有實體模型，進入等待選取提示狀態
  uiState.setIsWaitingForSketchPlane(true);
  uiState.setActiveRibbonTab('SKETCH');
  uiState.setStatusMessage(
    isTouch
      ? '草圖繪製：請在視埠中點選實體平坦表面，或點選「基準面」選取'
      : '草圖繪製：請在視埠中點選實體平坦表面，或於左側特徵樹選取基準面'
  );
  if (isTouch) {
    uiState.openSketchPlanePicker(requestedTool ?? 'SELECT');
  }
  return false;
};

export const executeConvertEntities = (supportPlaneId: string | null): void => {
  const isSketching = useSketchStore.getState().isSketching;
  if (!isSketching) {
    if (!tryStartSketch('CONVERT')) return;
  }
  const { selectedSubShapes, selectedIds, meshPayloads, document } = useCadStore.getState();
  const currentPlane =
    useSketchStore.getState().plane ?? getSketchPlaneFromId(supportPlaneId, document);
  const curActiveSketchId = useSketchStore.getState().activeSketchId;

  const allConvertedEntities: SketchEntity[] = [];
  const allConvertedConstraints: SketchConstraint[] = [];

  // 1. 轉換已選取之 3D 實體邊線 (EDGE) 或 3D 實體平坦表面周界 (FACE)
  const convertedSubShapes = ConvertEntitiesTool.convertSelectedSubShapes(
    meshPayloads,
    selectedSubShapes,
    currentPlane
  );
  allConvertedEntities.push(...convertedSubShapes.entities);
  allConvertedConstraints.push(...convertedSubShapes.constraints);

  // 2. 跨草圖正交投影：若於特徵樹選取了其他可見 SKETCH 特徵，一併正交投影其圖元至當前草圖平面
  if (document && selectedIds.length > 0) {
    for (const body of document.bodies) {
      for (const feat of body.features) {
        if (
          feat.type === 'SKETCH' &&
          feat.id !== curActiveSketchId &&
          selectedIds.includes(feat.id)
        ) {
          const projected = projectOtherSketchEntitiesToPlane(
            feat as SketchFeature,
            currentPlane
          );
          allConvertedEntities.push(...projected.entities);
          allConvertedConstraints.push(...projected.constraints);
        }
      }
    }
  }

  if (allConvertedEntities.length > 0) {
    useSketchStore.getState().pushSketchSnapshot();
    useSketchStore.getState().addEntities(allConvertedEntities);
    for (const c of allConvertedConstraints) {
      useSketchStore.getState().addConstraint(c);
    }
    useSketchStore.getState().solveSketch().catch(console.error);
    useUIStore
      .getState()
      .setStatusMessage(`已轉換 ${allConvertedEntities.length} 個外部幾何/邊界為草圖圖元`);
  } else {
    useSketchStore.getState().setActiveTool('CONVERT');
    useUIStore
      .getState()
      .setStatusMessage(
        '轉換實體圖元：請點選 3D 邊界線 (Edge)、平坦表面 (Face) 或其他草圖進行投影'
      );
  }
};
