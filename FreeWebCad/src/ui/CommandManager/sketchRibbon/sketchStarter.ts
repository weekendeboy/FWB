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
  const resolved = resolveSelectedPlaneOrFace();
  if (resolved === 'REJECTED_CURVED') {
    useUIStore.getState().setStatusMessage('請選取平坦表面或基準面以建立草圖');
    return false;
  }
  if (resolved) {
    useSketchStore
      .getState()
      .startSketch(`sketch-${Date.now()}`, resolved.planeId, resolved.planeDef, resolved.supportFaceRef);
    useUIStore.getState().setIsWaitingForSketchPlane(false);
    useUIStore.getState().setActiveRibbonTab('SKETCH');
    if (requestedTool === 'TRIM') {
      useUIStore.getState().setStatusMessage('剪裁圖元：請按住滑鼠左鍵劃過欲修剪之實體線段 (Power Trim)，或單擊修剪至最近交點');
    } else if (requestedTool === 'EXTEND') {
      useUIStore.getState().setStatusMessage('延伸邊線：點選線段或圓弧端點以延伸至鄰近實體邊界');
    } else {
      useUIStore.getState().setStatusMessage(`已在 ${resolved.planeDef.name} 建立草圖`);
    }
    if (requestedTool && requestedTool !== 'SELECT') {
      useSketchStore.getState().setActiveTool(requestedTool);
    }
    scheduleNormalToSketch();
    return true;
  }

  // 若未事先選取任何平面：
  // 防呆體驗最佳化：若當前為無實體模型的空場景，自動預設以「前基準面 (Front Plane)」建立草圖！
  const { meshPayloads, document } = useCadStore.getState();
  if (meshPayloads.length === 0) {
    const frontPlaneDef = getSketchPlaneFromId('plane-front', document);
    useSketchStore
      .getState()
      .startSketch(`sketch-${Date.now()}`, 'plane-front', frontPlaneDef);
    useUIStore.getState().setIsWaitingForSketchPlane(false);
    useUIStore.getState().setActiveRibbonTab('SKETCH');
    if (requestedTool === 'TRIM') {
      useUIStore.getState().setStatusMessage('剪裁圖元：請按住滑鼠左鍵劃過欲修剪之實體線段 (Power Trim)，或單擊修剪至最近交點');
    } else if (requestedTool === 'EXTEND') {
      useUIStore.getState().setStatusMessage('延伸邊線：點選線段或圓弧端點以延伸至鄰近實體邊界');
    } else {
      useUIStore.getState().setStatusMessage(`已自動在「前基準面」建立草圖 (可在左側特徵樹切換其他基準面)`);
    }
    if (requestedTool && requestedTool !== 'SELECT') {
      useSketchStore.getState().setActiveTool(requestedTool);
    }
    scheduleNormalToSketch();
    return true;
  }

  // 先按「草圖繪製」再選面：若未選取任何平面且場景有實體模型，進入等待選取提示狀態
  useUIStore.getState().setIsWaitingForSketchPlane(true);
  useUIStore.getState().setActiveRibbonTab('SKETCH');
  useUIStore.getState().setStatusMessage('草圖繪製：請在視埠中點選實體平坦表面，或於左側特徵樹選取基準面');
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
