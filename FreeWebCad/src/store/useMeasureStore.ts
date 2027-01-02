/**
 * 3D 幾何測量狀態管理 (useMeasureStore)
 * File: FreeWebCad/src/store/useMeasureStore.ts
 */

import { create } from 'zustand';
import type { Vector3D } from '../types/math';

export type MeasureSubType = 'FACE' | 'EDGE' | 'VERTEX' | 'DATUM_PLANE';

export interface MeasureTarget {
  id: string;
  label: string;
  subType: MeasureSubType;
  point: Vector3D;
  normal?: Vector3D;
  areaOrLength?: number;
  isPlanar?: boolean;
}

export interface MeasureSummary {
  distance?: number;
  delta?: Vector3D;
  parallelPlaneDistance?: number;
  pointToPlaneDistance?: number;
  angleDeg?: number;
  singleArea?: number;
  singleLength?: number;
}

export function computeMeasureSummary(targets: readonly MeasureTarget[]): MeasureSummary {
  if (targets.length === 0) return {};

  if (targets.length === 1) {
    const t = targets[0];
    if (t.subType === 'FACE' && t.areaOrLength !== undefined && t.areaOrLength > 0) {
      return { singleArea: t.areaOrLength };
    }
    if (t.subType === 'EDGE' && t.areaOrLength !== undefined && t.areaOrLength > 0) {
      return { singleLength: t.areaOrLength };
    }
    return {};
  }

  const [a, b] = targets;
  const dx = b.point.x - a.point.x;
  const dy = b.point.y - a.point.y;
  const dz = b.point.z - a.point.z;
  const distance = Math.hypot(dx, dy, dz);
  const summary: MeasureSummary = {
    distance,
    delta: { x: Math.abs(dx), y: Math.abs(dy), z: Math.abs(dz) },
  };

  const aIsPlane =
    (a.subType === 'DATUM_PLANE' || (a.subType === 'FACE' && a.isPlanar !== false)) &&
    Boolean(a.normal);
  const bIsPlane =
    (b.subType === 'DATUM_PLANE' || (b.subType === 'FACE' && b.isPlanar !== false)) &&
    Boolean(b.normal);

  if (aIsPlane && bIsPlane && a.normal && b.normal) {
    const n1Len = Math.hypot(a.normal.x, a.normal.y, a.normal.z) || 1;
    const n2Len = Math.hypot(b.normal.x, b.normal.y, b.normal.z) || 1;
    const n1x = a.normal.x / n1Len;
    const n1y = a.normal.y / n1Len;
    const n1z = a.normal.z / n1Len;
    const n2x = b.normal.x / n2Len;
    const n2y = b.normal.y / n2Len;
    const n2z = b.normal.z / n2Len;

    const rawDot = n1x * n2x + n1y * n2y + n1z * n2z;
    const absDot = Math.min(1, Math.abs(rawDot));
    const angleDeg = (Math.acos(absDot) * 180) / Math.PI;
    summary.angleDeg = angleDeg;

    // 兩平面平行（夾角 < ~1.8°）時計算精確法向間距
    if (absDot >= 0.9995) {
      summary.parallelPlaneDistance = Math.abs(dx * n1x + dy * n1y + dz * n1z);
    }
  } else if (aIsPlane && a.normal) {
    const nLen = Math.hypot(a.normal.x, a.normal.y, a.normal.z) || 1;
    summary.pointToPlaneDistance =
      Math.abs(dx * a.normal.x + dy * a.normal.y + dz * a.normal.z) / nLen;
  } else if (bIsPlane && b.normal) {
    const nLen = Math.hypot(b.normal.x, b.normal.y, b.normal.z) || 1;
    summary.pointToPlaneDistance =
      Math.abs(dx * b.normal.x + dy * b.normal.y + dz * b.normal.z) / nLen;
  }

  return summary;
}

interface MeasureState {
  targets: MeasureTarget[];
  addMeasureTarget: (target: MeasureTarget) => MeasureTarget[];
  removeMeasureTarget: (id: string) => void;
  clearMeasureTargets: () => void;
}

export const useMeasureStore = create<MeasureState>((set) => ({
  targets: [],
  addMeasureTarget: (target) => {
    let nextTargets: MeasureTarget[] = [];
    set((state) => {
      // 若重複點選同一個目標則維持不變；滿 2 個時以新一輪第 1 個替換
      if (state.targets.some((t) => t.id === target.id)) {
        nextTargets = state.targets;
        return state;
      }
      if (state.targets.length >= 2) {
        nextTargets = [target];
      } else {
        nextTargets = [...state.targets, target];
      }
      return { targets: nextTargets };
    });
    return nextTargets;
  },
  removeMeasureTarget: (id) =>
    set((state) => ({
      targets: state.targets.filter((t) => t.id !== id),
    })),
  clearMeasureTargets: () => set({ targets: [] }),
}));
