/**
 * SolidWorks 經典藍綠框選空間求交運算 (Box Selection)
 * File: FreeWebCad/src/viewport/utils/boxSelectionUtils.ts
 */

import * as THREE from 'three';
import { ModelMeshGroup } from '../RenderPipeline';

/**
 * 走訪所有已加載模型，比對其頂點在螢幕空間的包含/接觸狀態，計算被框選之特徵 ID 集合
 * - 左至右 (Window Select)：實線藍框，實體採樣頂點必須全部在框內
 * - 右至左 (Crossing Select)：虛線綠框，只要碰觸到任一頂點即認定選中
 */
export function executeBoxSelection(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  rect: DOMRect,
  activeCam: THREE.Camera,
  modelGroups: Map<string, ModelMeshGroup>
): string[] {
  const isWindowSelect = currentX >= startX; // 左至右為 Window，右至左為 Crossing

  const minX = Math.min(startX, currentX);
  const maxX = Math.max(startX, currentX);
  const minY = Math.min(startY, currentY);
  const maxY = Math.max(startY, currentY);

  const selectedFeatureIds: string[] = [];

  modelGroups.forEach((group, featId) => {
    const faceMesh = group.faceMesh;
    const geom = faceMesh.geometry;
    const posAttr = geom.getAttribute('position');

    if (posAttr && activeCam) {
      let insideCount = 0;
      const totalVerts = posAttr.count;

      for (let i = 0; i < totalVerts; i += 2) {
        const vertWorld = new THREE.Vector3(
          posAttr.getX(i),
          posAttr.getY(i),
          posAttr.getZ(i)
        ).applyMatrix4(faceMesh.matrixWorld);

        const vertScreen = vertWorld.project(activeCam);
        const sx = ((vertScreen.x + 1) / 2) * rect.width;
        const sy = ((-vertScreen.y + 1) / 2) * rect.height;

        if (sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) {
          insideCount++;
          if (!isWindowSelect) {
            // Crossing 模式：碰觸一個頂點即可認定選中
            break;
          }
        }
      }

      if (isWindowSelect) {
        // Window 模式：完全包含 (所有採樣頂點均在框內)
        if (insideCount > 0 && insideCount >= Math.floor(totalVerts / 2)) {
          selectedFeatureIds.push(featId);
        }
      } else {
        // Crossing 模式：接觸即選
        if (insideCount > 0) {
          selectedFeatureIds.push(featId);
        }
      }
    }
  });

  return selectedFeatureIds;
}
