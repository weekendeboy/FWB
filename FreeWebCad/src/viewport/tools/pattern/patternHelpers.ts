/**
 * 草圖陣列共用型別與拓撲幾何輔助函式
 * File: FreeWebCad/src/viewport/tools/pattern/patternHelpers.ts
 */

import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
  Point2D,
  LinearPatternConfig,
  CircularPatternConfig,
} from '../../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../../utils/sketchGeometry';
import { ellipseArcStartPoint, ellipseArcEndPoint } from '../PowerTrimTool';

export interface PatternResult {
  newEntities: SketchEntity[];
  newConstraints: SketchConstraint[];
}

export type PatternPreviewListener = (config: LinearPatternConfig | CircularPatternConfig | null) => void;
let activePatternPreviewConfig: LinearPatternConfig | CircularPatternConfig | null = null;
const previewListeners: Set<PatternPreviewListener> = new Set();

export function setActivePatternPreview(config: LinearPatternConfig | CircularPatternConfig | null): void {
  activePatternPreviewConfig = config;
  previewListeners.forEach((l) => l(config));
}

export function getActivePatternPreview(): LinearPatternConfig | CircularPatternConfig | null {
  return activePatternPreviewConfig;
}

export function subscribePatternPreview(listener: PatternPreviewListener): () => void {
  previewListeners.add(listener);
  return () => {
    previewListeners.delete(listener);
  };
}

export function generatePatternId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export const TOL = 0.05; // 50 微米端點容許誤差

export function rotatePoint(p: Point2D, center: Point2D, angleRad: number): Point2D {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return {
    x: center.x + dx * cos - dy * sin,
    y: center.y + dx * sin + dy * cos,
  };
}

export function createInternalCoincidentConstraints(
  instances: SketchEntity[][],
  newConstraints: SketchConstraint[]
): void {
  const dist = (p1: Point2D, p2: Point2D) => Math.hypot(p1.x - p2.x, p1.y - p2.y);

  const getEndpoints = (ent: SketchEntity): [Point2D, Point2D] | null => {
    if (ent.type === 'LINE') {
      const l = ent as SketchLineEntity;
      return [l.start, l.end];
    }
    if (ent.type === 'ARC') {
      const a = ent as SketchArcEntity;
      return [arcStartPoint(a), arcEndPoint(a)];
    }
    if (ent.type === 'ARC_OF_ELLIPSE') {
      return [ellipseArcStartPoint(ent), ellipseArcEndPoint(ent)];
    }
    if (ent.type === 'BSPLINE' && ent.poles.length >= 2) {
      return [ent.poles[0], ent.poles[ent.poles.length - 1]];
    }
    return null;
  };

  for (const instEntities of instances) {
    if (instEntities.length < 2) continue;

    // Disjoint Set Union (DSU) 確保內部重合約束構成生成樹，杜絕閉環冗餘
    const parent = new Array(instEntities.length).fill(0).map((_, i) => i);
    const find = (i: number): number => {
      if (parent[i] === i) return i;
      parent[i] = find(parent[i]);
      return parent[i];
    };
    const union = (i: number, j: number): boolean => {
      const rootI = find(i);
      const rootJ = find(j);
      if (rootI !== rootJ) {
        parent[rootI] = rootJ;
        return true;
      }
      return false;
    };

    for (let i = 0; i < instEntities.length; i++) {
      const entA = instEntities[i];
      const ptsA = getEndpoints(entA);
      if (!ptsA) continue;

      for (let j = i + 1; j < instEntities.length; j++) {
        if (find(i) === find(j)) continue; // 已在同一個連通分量中，略過以防閉環過約束

        const entB = instEntities[j];
        const ptsB = getEndpoints(entB);
        if (!ptsB) continue;

        let connected = false;
        if (dist(ptsA[0], ptsB[0]) < TOL) {
          newConstraints.push({
            id: generatePatternId('c-pat-coin'),
            type: 'COINCIDENT',
            targets: [
              { entityId: entA.id, subIndex: 0 },
              { entityId: entB.id, subIndex: 0 },
            ],
            isDriving: true,
          });
          connected = true;
        } else if (dist(ptsA[0], ptsB[1]) < TOL) {
          newConstraints.push({
            id: generatePatternId('c-pat-coin'),
            type: 'COINCIDENT',
            targets: [
              { entityId: entA.id, subIndex: 0 },
              { entityId: entB.id, subIndex: 1 },
            ],
            isDriving: true,
          });
          connected = true;
        } else if (dist(ptsA[1], ptsB[0]) < TOL) {
          newConstraints.push({
            id: generatePatternId('c-pat-coin'),
            type: 'COINCIDENT',
            targets: [
              { entityId: entA.id, subIndex: 1 },
              { entityId: entB.id, subIndex: 0 },
            ],
            isDriving: true,
          });
          connected = true;
        } else if (dist(ptsA[1], ptsB[1]) < TOL) {
          newConstraints.push({
            id: generatePatternId('c-pat-coin'),
            type: 'COINCIDENT',
            targets: [
              { entityId: entA.id, subIndex: 1 },
              { entityId: entB.id, subIndex: 1 },
            ],
            isDriving: true,
          });
          connected = true;
        }

        if (connected) {
          union(i, j);
        }
      }
    }
  }
}

/**
 * 執行草圖線性陣列 (Linear Pattern)
 * 支援 1D 單向陣列與 2D (Rows × Columns) 雙軸矩陣展開
 * 嚴格遵循生成樹 (Spanning Tree) 拓撲，杜絕閉環過約束 (Over-constrained Loop)
 */
