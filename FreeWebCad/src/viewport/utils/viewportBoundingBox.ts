/**
 * SolidWorks 3D CAD 視埠最適縮放 (Zoom to Fit / F 鍵) 包圍盒計算
 * File: FreeWebCad/src/viewport/utils/viewportBoundingBox.ts
 */

import * as THREE from 'three';
import { Point2D, SketchEntity } from '../../types/sketch';
import { SketchPlaneDefinition, project2Dto3D } from '../../utils/sketchPlaneMath';

/**
 * 計算草圖全體圖元投影於 3D 空間之最適縮放包圍盒 (F 鍵)
 */
export function computeSketchBoundingBox(
  entities: Record<string, SketchEntity>,
  plane: SketchPlaneDefinition
): THREE.Box3 {
  const entityList = Object.values(entities);
  if (entityList.length === 0) {
    // 空草圖：以基準面原點為中心 60x60mm
    const box = new THREE.Box3();
    const p1 = project2Dto3D({ x: -30, y: -30 }, plane);
    const p2 = project2Dto3D({ x: 30, y: 30 }, plane);
    box.expandByPoint(new THREE.Vector3(p1.x, p1.y, p1.z));
    box.expandByPoint(new THREE.Vector3(p2.x, p2.y, p2.z));
    return box;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const expandPt = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  for (const ent of entityList) {
    if (ent.type === 'POINT') {
      expandPt(ent.position.x, ent.position.y);
    } else if (ent.type === 'LINE') {
      expandPt(ent.start.x, ent.start.y);
      expandPt(ent.end.x, ent.end.y);
    } else if (ent.type === 'CIRCLE') {
      expandPt(ent.center.x - ent.radius, ent.center.y - ent.radius);
      expandPt(ent.center.x + ent.radius, ent.center.y + ent.radius);
    } else if (ent.type === 'ARC') {
      expandPt(ent.center.x - ent.radius, ent.center.y - ent.radius);
      expandPt(ent.center.x + ent.radius, ent.center.y + ent.radius);
    } else if (ent.type === 'SLOT') {
      const r = ent.radius;
      expandPt(ent.center1.x - r, ent.center1.y - r);
      expandPt(ent.center1.x + r, ent.center1.y + r);
      expandPt(ent.center2.x - r, ent.center2.y - r);
      expandPt(ent.center2.x + r, ent.center2.y + r);
    }
  }

  if (minX === Infinity) {
    minX = -30;
    maxX = 30;
    minY = -30;
    maxY = 30;
  }

  const width = Math.max(maxX - minX, 10);
  const height = Math.max(maxY - minY, 10);
  const padX = width * 0.2;
  const padY = height * 0.2;

  const corners2D: Point2D[] = [
    { x: minX - padX, y: minY - padY },
    { x: maxX + padX, y: minY - padY },
    { x: maxX + padX, y: maxY + padY },
    { x: minX - padX, y: maxY + padY },
  ];

  const box = new THREE.Box3();
  for (const c of corners2D) {
    const p3d = project2Dto3D(c, plane);
    box.expandByPoint(new THREE.Vector3(p3d.x, p3d.y, p3d.z));
  }
  return box;
}

const EXCLUDED_HELPER_GROUP_NAMES = new Set([
  'DatumPlaneRenderer_Root',
  'DatumPlaneRenderer_Planes',
  'DatumPlaneRenderer_Preview',
  'DatumGeometryRenderer_Root',
  'PivotIndicator',
  'TransformDraggerGizmo',
  'AssemblyInterferenceGroup',
  'AssemblyExplodeTrailGroup',
  'AssemblySectionPlaneGroup',
  'PreviewMeshRenderer',
]);

function isExcludedFromSolidFit(obj: THREE.Object3D): boolean {
  let curr: THREE.Object3D | null = obj;
  while (curr) {
    if (EXCLUDED_HELPER_GROUP_NAMES.has(curr.name)) {
      return true;
    }
    if (
      curr.userData?.isDatumPlaneFace === true ||
      curr.userData?.isHelper === true ||
      curr.userData?.isGizmo === true ||
      curr.userData?.isPreview === true
    ) {
      return true;
    }
    curr = curr.parent;
  }
  return false;
}

/**
 * 計算全 3D 場景實體網格之整體包圍盒 (F 鍵)
 * 優先僅計算實體零件／組裝件網格，避免預設 100mm 基準面稀釋小零件畫面比例；
 * 僅當場景完全無實體網格時才退回基準面範圍。
 */
export function computeSceneBoundingBox(scene: THREE.Scene): THREE.Box3 | null {
  const solidBox = new THREE.Box3();
  const fallbackBox = new THREE.Box3();
  let hasSolidGeometry = false;
  let hasFallbackGeometry = false;

  scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.visible || !obj.geometry) return;
    if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
    const localBox = obj.geometry.boundingBox;
    if (!localBox || localBox.isEmpty()) return;

    const worldBox = localBox.clone().applyMatrix4(obj.matrixWorld);
    if (isExcludedFromSolidFit(obj)) {
      if (obj.userData?.isDatumPlaneFace === true) {
        fallbackBox.union(worldBox);
        hasFallbackGeometry = true;
      }
      return;
    }

    solidBox.union(worldBox);
    hasSolidGeometry = true;
  });

  if (hasSolidGeometry && !solidBox.isEmpty()) {
    return solidBox;
  }
  return hasFallbackGeometry && !fallbackBox.isEmpty() ? fallbackBox : null;
}
