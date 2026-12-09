/**
 * SolidWorks 草圖鏡射 (Mirror Entities) 幾何引擎
 * File: FreeWebCad/src/viewport/tools/MirrorEntitiesTool.ts
 *
 * 規格說明：
 * 1. 支援選取多個來源圖元 (點、線段、圓、圓弧、直槽口) 與 1 條對稱基準線 (中心線或實線)。
 * 2. 對稱座標幾何變換與向量防翻轉演算法 (歷史問題 4.4 RCA 對策)。
 * 3. 約束派發與 DSU 生成樹防冗餘過定義 (P2-03)：
 *    - 內部端點重合使用並查集 (Disjoint Set Union) 生成樹，確保 K 個節點僅建立 K-1 條重合約束，
 *      徹底消除封閉多邊形與多叉節點鏡射後之閉環過定義。
 *    - 已被對稱軸或內部 COINCIDENT 鎖定之線段端點不再重複施壓 SYMMETRIC，確保自由度精準滿秩。
 */

import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
  Point2D,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';
import { ellipseArcStartPoint, ellipseArcEndPoint } from './PowerTrimTool';


export interface MirroredCurveMeta {
  kind: 'LINE' | 'ARC';
  src: SketchLineEntity | SketchArcEntity;
  mir: SketchLineEntity | SketchArcEntity;
  inverted: boolean;
}


export function buildMirrorConstraints(params: {
  copy: boolean;
  newEntities: SketchEntity[];
  mirroredCurves: MirroredCurveMeta[];
  symmetryAxis: SketchLineEntity;
  pinnedSubIndices: Map<string, Set<0 | 1>>;
  markPinned: (entityId: string, sub: 0 | 1) => void;
  TOL: number;
  generateId: (prefix: string) => string;
}): SketchConstraint[] {
  const { copy, newEntities, mirroredCurves, symmetryAxis, pinnedSubIndices, markPinned, TOL, generateId } = params;
  const newConstraints: SketchConstraint[] = [];
  // 使用並查集 (DSU) 生成樹建立鏡射圖元內部端點重合約束，杜絕閉環或共點群組冗餘過定義 (P2-03)
  if (copy && newEntities.length > 1) {
    const dist = (p1: Point2D, p2: Point2D) => Math.hypot(p1.x - p2.x, p1.y - p2.y);

    const getEndpoints = (ent: SketchEntity): [Point2D, Point2D] | null => {
      if (ent.type === 'LINE') {
        return [ent.start, ent.end];
      }
      if (ent.type === 'ARC') {
        return [arcStartPoint(ent), arcEndPoint(ent)];
      }
      if (ent.type === 'ARC_OF_ELLIPSE') {
        return [ellipseArcStartPoint(ent), ellipseArcEndPoint(ent)];
      }
      if (ent.type === 'BSPLINE' && ent.poles.length >= 2) {
        return [ent.poles[0], ent.poles[ent.poles.length - 1]];
      }
      return null;
    };

    const parent = new Array<number>(newEntities.length).fill(0).map((_, idx) => idx);
    const find = (idx: number): number => {
      if (parent[idx] === idx) return idx;
      parent[idx] = find(parent[idx]);
      return parent[idx];
    };
    const union = (a: number, b: number): void => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    };

    for (let i = 0; i < newEntities.length; i++) {
      const entA = newEntities[i];
      const ptsA = getEndpoints(entA);
      if (!ptsA) continue;

      for (let j = i + 1; j < newEntities.length; j++) {
        if (find(i) === find(j)) continue; // 同一連通分量，略過以保持無環生成樹

        const entB = newEntities[j];
        const ptsB = getEndpoints(entB);
        if (!ptsB) continue;

        let matchSubA: 0 | 1 | null = null;
        let matchSubB: 0 | 1 | null = null;

        if (dist(ptsA[0], ptsB[0]) < TOL) {
          matchSubA = 0;
          matchSubB = 0;
        } else if (dist(ptsA[0], ptsB[1]) < TOL) {
          matchSubA = 0;
          matchSubB = 1;
        } else if (dist(ptsA[1], ptsB[0]) < TOL) {
          matchSubA = 1;
          matchSubB = 0;
        } else if (dist(ptsA[1], ptsB[1]) < TOL) {
          matchSubA = 1;
          matchSubB = 1;
        }

        if (matchSubA !== null && matchSubB !== null) {
          const aPinned = pinnedSubIndices.get(entA.id)?.has(matchSubA) ?? false;
          const bPinned = pinnedSubIndices.get(entB.id)?.has(matchSubB) ?? false;

          // 若兩端皆已被軸線鎖定則無須再加冗餘內部重合
          if (aPinned && bPinned) continue;

          newConstraints.push({
            id: generateId('c-coin-mir-int'),
            type: 'COINCIDENT',
            targets: [
              { entityId: entA.id, subIndex: matchSubA },
              { entityId: entB.id, subIndex: matchSubB },
            ],
            isDriving: true,
          });
          union(i, j);

          // 標記受重合牽引的端點以免後續再被重複施壓 SYMMETRIC
          if (!bPinned) {
            markPinned(entB.id, matchSubB);
          } else {
            markPinned(entA.id, matchSubA);
          }
        }
      }
    }
  }

  // 依據端點鎖定狀態精簡 SYMMETRIC / EQUAL_RADIUS 約束，確保多邊形鏡射 0 冗餘、0 衝突
  if (copy) {
    for (const meta of mirroredCurves) {
      const pinned = pinnedSubIndices.get(meta.mir.id) ?? new Set<0 | 1>();

      if (meta.kind === 'LINE') {
        const l = meta.src as SketchLineEntity;
        const mirLine = meta.mir as SketchLineEntity;
        const p0 = pinned.has(0);
        const p1 = pinned.has(1);

        if (!p0 && !p1) {
          const sSub: 0 | 1 = meta.inverted ? 1 : 0;
          const eSub: 0 | 1 = meta.inverted ? 0 : 1;
          newConstraints.push(
            {
              id: generateId('c-sym-s'),
              type: 'SYMMETRIC',
              targets: [
                { entityId: l.id, subIndex: sSub },
                { entityId: mirLine.id, subIndex: 0 },
                { entityId: symmetryAxis.id, subIndex: -1 },
              ],
              isDriving: true,
            },
            {
              id: generateId('c-sym-e'),
              type: 'SYMMETRIC',
              targets: [
                { entityId: l.id, subIndex: eSub },
                { entityId: mirLine.id, subIndex: 1 },
                { entityId: symmetryAxis.id, subIndex: -1 },
              ],
              isDriving: true,
            }
          );
        } else if (!p0 && p1) {
          newConstraints.push({
            id: generateId('c-sym'),
            type: 'SYMMETRIC',
            targets: [
              { entityId: l.id, subIndex: meta.inverted ? 1 : 0 },
              { entityId: mirLine.id, subIndex: 0 },
              { entityId: symmetryAxis.id, subIndex: -1 },
            ],
            isDriving: true,
          });
        } else if (p0 && !p1) {
          newConstraints.push({
            id: generateId('c-sym'),
            type: 'SYMMETRIC',
            targets: [
              { entityId: l.id, subIndex: meta.inverted ? 0 : 1 },
              { entityId: mirLine.id, subIndex: 1 },
              { entityId: symmetryAxis.id, subIndex: -1 },
            ],
            isDriving: true,
          });
        }
      } else {
        const a = meta.src as SketchArcEntity;
        const newArc = meta.mir as SketchArcEntity;
        const pinnedCount = (pinned.has(0) ? 1 : 0) + (pinned.has(1) ? 1 : 0);

        if (pinnedCount < 2) {
          newConstraints.push({
            id: generateId('c-sym'),
            type: 'SYMMETRIC',
            targets: [
              { entityId: a.id, subIndex: 2 },
              { entityId: newArc.id, subIndex: 2 },
              { entityId: symmetryAxis.id, subIndex: -1 },
            ],
            isDriving: true,
          });
        }
        if (pinnedCount === 0 || pinnedCount === 2) {
          newConstraints.push({
            id: generateId('c-eq-rad'),
            type: 'EQUAL_RADIUS',
            targets: [
              { entityId: a.id, subIndex: -1 },
              { entityId: newArc.id, subIndex: -1 },
            ],
            isDriving: true,
          });
        }
      }
    }
  }

  return newConstraints;
}
