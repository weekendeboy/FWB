/**
 * SolidWorks 視埠射線求交螢幕像素容差計算
 * File: FreeWebCad/src/viewport/raycast/raycastThreshold.ts
 */

import * as THREE from 'three';
import { Vector3D } from '../../types/math';

export const MIN_WORLD_PICK_THRESHOLD = 0.15;
export const MAX_WORLD_PICK_THRESHOLD = 12.0;

/**
 * 將螢幕像素半徑 (pixelRadius) 依透視/正交投影參數動態轉換為世界座標拾取半徑，並嚴格箝位於 [0.15, 12]
 */
export function computeWorldPickThreshold(
  camera: THREE.Camera,
  hitPointOrTarget?: THREE.Vector3 | Vector3D | number,
  pixelRadius = 7,
  viewportHeightPx = 800
): number {
  const safeHeight = Math.max(1, viewportHeightPx || 800);
  const safePixels = Math.max(1, pixelRadius);

  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const ortho = camera as THREE.OrthographicCamera;
    const zoom = Math.max(ortho.zoom || 1, 1e-6);
    const frustumHeight = Math.abs(ortho.top - ortho.bottom) / zoom;
    const worldThreshold = (frustumHeight / safeHeight) * safePixels;
    return Math.min(MAX_WORLD_PICK_THRESHOLD, Math.max(MIN_WORLD_PICK_THRESHOLD, worldThreshold));
  }

  if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
    const persp = camera as THREE.PerspectiveCamera;
    const camPos = new THREE.Vector3();
    persp.getWorldPosition(camPos);

    let dist: number;
    if (typeof hitPointOrTarget === 'number') {
      dist = hitPointOrTarget;
    } else if (hitPointOrTarget) {
      dist = camPos.distanceTo(
        new THREE.Vector3(hitPointOrTarget.x, hitPointOrTarget.y, hitPointOrTarget.z)
      );
    } else {
      dist = camPos.length();
    }

    const safeDist = Math.max(0.1, Number.isFinite(dist) ? dist : 100);
    const fovRad = THREE.MathUtils.degToRad(persp.fov || 45);
    const zoom = Math.max(persp.zoom || 1, 1e-6);
    const frustumHeight = (2 * safeDist * Math.tan(fovRad * 0.5)) / zoom;
    const worldThreshold = (frustumHeight / safeHeight) * safePixels;
    return Math.min(MAX_WORLD_PICK_THRESHOLD, Math.max(MIN_WORLD_PICK_THRESHOLD, worldThreshold));
  }

  return Math.min(MAX_WORLD_PICK_THRESHOLD, Math.max(MIN_WORLD_PICK_THRESHOLD, 1.5));
}
