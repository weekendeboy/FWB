/**
 * 組合件零件擺放偏移與歐拉角轉換純函式 (assemblyPlacementUtils)
 * File: FreeWebCad/src/utils/assemblyPlacementUtils.ts
 */

import * as THREE from 'three';
import type { AssemblyComponentInstance, AssemblyPartPrototype } from '../types/assembly';
import type { Placement } from '../types/math';
import { placementToMatrix4x4, transformPointByMatrix } from './assemblyMath';

export interface EulerAnglesDeg {
  rx: number;
  ry: number;
  rz: number;
}

/**
 * 依現有組裝件所有可見實例之世界包圍盒最大 X 值，自動計算下一個插入零件的 X 偏移量，
 * 避免新零件與既有零件重疊於原點。
 */
export function computeAutoInsertOffsetX(
  instances: Record<string, AssemblyComponentInstance>,
  prototypes: Record<string, AssemblyPartPrototype>,
  newPartHalfWidth = 25,
  clearanceMm = 20
): number {
  const list = Object.values(instances);
  if (list.length === 0) return 0;

  let maxWorldX = -Infinity;
  for (const inst of list) {
    if (inst.isSuppressed) continue;
    const proto =
      (inst.contentHash ? prototypes[inst.contentHash] : undefined) ??
      prototypes[inst.partDocumentId];
    const bbox = proto?.boundingBox;
    if (bbox) {
      const xs = [bbox.min.x, bbox.max.x];
      const ys = [bbox.min.y, bbox.max.y];
      const zs = [bbox.min.z, bbox.max.z];
      for (const x of xs) {
        for (const y of ys) {
          for (const z of zs) {
            const p = transformPointByMatrix({ x, y, z }, inst.transformMatrix);
            if (p.x > maxWorldX) maxWorldX = p.x;
          }
        }
      }
    } else {
      const posX = inst.placement?.position?.x ?? inst.transformMatrix[12] ?? 0;
      const estimatedMax = posX + 30;
      if (estimatedMax > maxWorldX) maxWorldX = estimatedMax;
    }
  }

  if (!Number.isFinite(maxWorldX)) {
    return list.length * 60;
  }

  return Math.round((maxWorldX + Math.max(5, clearanceMm) + Math.max(0, newPartHalfWidth)) * 10) / 10;
}

export function estimatePrimitiveHalfWidth(
  spec: { kind: string; width?: number; radius?: number }
): number {
  if (spec.kind === 'cylinder' && typeof spec.radius === 'number') {
    return spec.radius;
  }
  if (typeof spec.width === 'number') {
    return spec.width / 2;
  }
  return 25;
}

export function placementToEulerDeg(placement: Placement): EulerAnglesDeg {
  const q = new THREE.Quaternion(
    placement.rotation.x,
    placement.rotation.y,
    placement.rotation.z,
    placement.rotation.w
  );
  const euler = new THREE.Euler().setFromQuaternion(q, 'XYZ');
  const radToDeg = 180 / Math.PI;
  const round1 = (v: number) => {
    const r = Math.round(v * 10) / 10;
    return Object.is(r, -0) ? 0 : r;
  };
  return {
    rx: round1(euler.x * radToDeg),
    ry: round1(euler.y * radToDeg),
    rz: round1(euler.z * radToDeg),
  };
}

export function eulerDegToPlacement(
  position: { x: number; y: number; z: number },
  eulerDeg: EulerAnglesDeg
): { placement: Placement; matrix: ReturnType<typeof placementToMatrix4x4> } {
  const degToRad = Math.PI / 180;
  const euler = new THREE.Euler(
    eulerDeg.rx * degToRad,
    eulerDeg.ry * degToRad,
    eulerDeg.rz * degToRad,
    'XYZ'
  );
  const q = new THREE.Quaternion().setFromEuler(euler);
  const placement: Placement = {
    position: {
      x: Number.isFinite(position.x) ? position.x : 0,
      y: Number.isFinite(position.y) ? position.y : 0,
      z: Number.isFinite(position.z) ? position.z : 0,
    },
    rotation: { x: q.x, y: q.y, z: q.z, w: q.w },
  };
  return {
    placement,
    matrix: placementToMatrix4x4(placement),
  };
}
