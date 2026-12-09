/**
 * SolidWorks Offset Entities (等距實體) 混合曲線鏈等距與修剪求交模組
 * File: FreeWebCad/src/viewport/tools/offset/offsetMixedChain.ts
 */

import {
  Point2D,
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
} from '../../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../../utils/sketchGeometry';
import { generateId } from '../trim/splitEntity';
import {
  MixedCurveChain,
  OrientedCurveSegment,
  dist2D,
  normalizeAngle,
  getArcSweep,
  getSegmentEndpointTangents,
} from './offsetChainBuilder';
import {
  intersectInfiniteLines,
  intersectInfiniteLineWithCircle,
  intersectTwoCircles,
} from './offsetCurveGenerator';

/**
 * 對有序連續線段鏈 (Polyline Chain) 執行帶斜接 (Miter) 等距（保留純直線法向慣例）
 */
export function offsetLineChain(
  lines: SketchLineEntity[],
  dist: number,
  isClosed: boolean
): SketchLineEntity[] {
  if (lines.length === 0) return [];

  const n = lines.length;
  const dirs: Point2D[] = [];
  const rawStarts: Point2D[] = [];
  const rawEnds: Point2D[] = [];

  for (let i = 0; i < n; i++) {
    const l = lines[i];
    const dx = l.end.x - l.start.x;
    const dy = l.end.y - l.start.y;
    const len = Math.hypot(dx, dy) || 1e-6;
    const dir = { x: dx / len, y: dy / len };
    // 逆時針旋轉 90 度法向 (純直線既有慣例)
    const norm = { x: -dir.y, y: dir.x };
    dirs.push(dir);

    rawStarts.push({
      x: l.start.x + dist * norm.x,
      y: l.start.y + dist * norm.y,
    });
    rawEnds.push({
      x: l.end.x + dist * norm.x,
      y: l.end.y + dist * norm.y,
    });
  }

  const offsetStarts: Point2D[] = [...rawStarts];
  const offsetEnds: Point2D[] = [...rawEnds];

  for (let i = 0; i < n - 1; i++) {
    const corner = intersectInfiniteLines(rawStarts[i], dirs[i], rawStarts[i + 1], dirs[i + 1]);
    if (corner) {
      offsetEnds[i] = { ...corner };
      offsetStarts[i + 1] = { ...corner };
    }
  }

  if (isClosed && n > 1) {
    const corner = intersectInfiniteLines(rawStarts[n - 1], dirs[n - 1], rawStarts[0], dirs[0]);
    if (corner) {
      offsetEnds[n - 1] = { ...corner };
      offsetStarts[0] = { ...corner };
    }
  }

  const result: SketchLineEntity[] = [];
  for (let i = 0; i < n; i++) {
    result.push({
      id: generateId('line-offset'),
      type: 'LINE',
      start: offsetStarts[i],
      end: offsetEnds[i],
      isConstruction: false,
    });
  }

  return result;
}

export interface RawOffsetSegment {
  kind: 'LINE' | 'ARC';
  id: string;
  source: OrientedCurveSegment;
  // For LINE
  rawStart?: Point2D;
  rawEnd?: Point2D;
  dir?: Point2D;
  // For ARC
  center?: Point2D;
  radius?: number;
  // Current start/end in chain direction
  chainStart: Point2D;
  chainEnd: Point2D;
}

/**
 * 計算兩個相鄰原始偏移段之間的精確交點
 */
export function intersectAdjacentRawOffsetSegments(
  segA: RawOffsetSegment,
  segB: RawOffsetSegment
): Point2D | null {
  const refPt: Point2D = {
    x: (segA.chainEnd.x + segB.chainStart.x) * 0.5,
    y: (segA.chainEnd.y + segB.chainStart.y) * 0.5,
  };

  if (dist2D(segA.chainEnd, segB.chainStart) < 1e-3) {
    return refPt;
  }

  let candidates: Point2D[] = [];
  if (segA.kind === 'LINE' && segB.kind === 'LINE') {
    const pt = intersectInfiniteLines(segA.rawStart!, segA.dir!, segB.rawStart!, segB.dir!);
    if (pt) candidates = [pt];
  } else if (segA.kind === 'LINE' && segB.kind === 'ARC') {
    candidates = intersectInfiniteLineWithCircle(segA.rawStart!, segA.dir!, segB.center!, segB.radius!);
  } else if (segA.kind === 'ARC' && segB.kind === 'LINE') {
    candidates = intersectInfiniteLineWithCircle(segB.rawStart!, segB.dir!, segA.center!, segA.radius!);
  } else if (segA.kind === 'ARC' && segB.kind === 'ARC') {
    candidates = intersectTwoCircles(segA.center!, segA.radius!, segB.center!, segB.radius!);
  }

  if (candidates.length === 0) {
    return null;
  }

  let best = candidates[0];
  let bestDist = dist2D(best, refPt);
  for (let i = 1; i < candidates.length; i++) {
    const d = dist2D(candidates[i], refPt);
    if (d < bestDist) {
      bestDist = d;
      best = candidates[i];
    }
  }
  return best;
}

/**
 * 對含圓弧之線弧混合鏈進行統一偏移、相鄰求交修剪與約束建立 (P1-02)
 * 使用 CCW 外法向 (T_y, -T_x)：distance > 0 向外，distance < 0 向內
 */
export function offsetMixedChain(
  chain: MixedCurveChain,
  dist: number,
  options: {
    addOffsetConstraints: boolean;
    syntheticIds: Set<string>;
  }
): {
  offsetEntities: (SketchLineEntity | SketchArcEntity)[];
  constraints: SketchConstraint[];
  startChainPt: Point2D;
  endChainPt: Point2D;
  startChainSubIndex: number;
  endChainSubIndex: number;
} {
  const { segments, isClosed } = chain;
  const n = segments.length;

  // 1. 生成每段偏移曲線的初始候選幾何
  const rawSegs: RawOffsetSegment[] = [];
  for (const seg of segments) {
    if (seg.entity.type === 'LINE') {
      const dx = seg.endPt.x - seg.startPt.x;
      const dy = seg.endPt.y - seg.startPt.y;
      const len = Math.hypot(dx, dy) || 1e-6;
      const dir = { x: dx / len, y: dy / len };
      // CCW 封閉鏈右側外法向 N_out = (dir.y, -dir.x)
      const nOut = { x: dir.y, y: -dir.x };
      const rawStart: Point2D = {
        x: seg.startPt.x + dist * nOut.x,
        y: seg.startPt.y + dist * nOut.y,
      };
      const rawEnd: Point2D = {
        x: seg.endPt.x + dist * nOut.x,
        y: seg.endPt.y + dist * nOut.y,
      };
      rawSegs.push({
        kind: 'LINE',
        id: generateId('line-offset'),
        source: seg,
        rawStart,
        rawEnd,
        dir,
        chainStart: { ...rawStart },
        chainEnd: { ...rawEnd },
      });
    } else {
      const arc = seg.entity;
      // 外凸圓弧 (reversed=false) R + d；內凹圓弧 (reversed=true) R - d
      const rNew = Math.max(0.1, seg.reversed ? arc.radius - dist : arc.radius + dist);
      const sAng = seg.reversed ? arc.endAngle : arc.startAngle;
      const eAng = seg.reversed ? arc.startAngle : arc.endAngle;
      rawSegs.push({
        kind: 'ARC',
        id: generateId('arc-offset'),
        source: seg,
        center: { ...arc.center },
        radius: rNew,
        chainStart: {
          x: arc.center.x + rNew * Math.cos(sAng),
          y: arc.center.y + rNew * Math.sin(sAng),
        },
        chainEnd: {
          x: arc.center.x + rNew * Math.cos(eAng),
          y: arc.center.y + rNew * Math.sin(eAng),
        },
      });
    }
  }

  // 2. 相鄰偏移段求交並修剪連接端點
  const joinCount = isClosed && n > 1 ? n : n - 1;
  for (let i = 0; i < joinCount; i++) {
    const nextIdx = (i + 1) % n;
    const inter = intersectAdjacentRawOffsetSegments(rawSegs[i], rawSegs[nextIdx]);
    if (inter) {
      rawSegs[i].chainEnd = { ...inter };
      rawSegs[nextIdx].chainStart = { ...inter };
    }
  }

  // 3. 轉為標準 SketchLineEntity / SketchArcEntity
  const offsetEntities: (SketchLineEntity | SketchArcEntity)[] = [];
  const startSubIndices: number[] = [];
  const endSubIndices: number[] = [];

  for (let i = 0; i < n; i++) {
    const raw = rawSegs[i];
    if (raw.kind === 'LINE') {
      offsetEntities.push({
        id: raw.id,
        type: 'LINE',
        start: { ...raw.chainStart },
        end: { ...raw.chainEnd },
        isConstruction: false,
      });
      startSubIndices.push(0);
      endSubIndices.push(1);
    } else {
      const origArc = raw.source.entity as SketchArcEntity;
      const c = raw.center!;
      const r = raw.radius!;
      const angStart = normalizeAngle(Math.atan2(raw.chainStart.y - c.y, raw.chainStart.x - c.x));
      const angEnd = normalizeAngle(Math.atan2(raw.chainEnd.y - c.y, raw.chainEnd.x - c.x));

      let startAngle: number;
      let endAngle: number;
      if (!raw.source.reversed) {
        startAngle = angStart;
        const sweep = normalizeAngle(angEnd - angStart);
        endAngle = sweep < 1e-6 ? angStart + getArcSweep(origArc) : angStart + sweep;
        startSubIndices.push(0);
        endSubIndices.push(1);
      } else {
        startAngle = angEnd;
        const sweep = normalizeAngle(angStart - angEnd);
        endAngle = sweep < 1e-6 ? angEnd + getArcSweep(origArc) : angEnd + sweep;
        startSubIndices.push(1);
        endSubIndices.push(0);
      }

      offsetEntities.push({
        id: raw.id,
        type: 'ARC',
        center: { ...c },
        radius: r,
        startAngle,
        endAngle,
        isConstruction: false,
      });
    }
  }

  // 4. 建立混合鏈拓撲與幾何約束
  const constraints: SketchConstraint[] = [];
  const tangentArcFlags = new Array<number>(n).fill(0);

  for (let i = 0; i < joinCount; i++) {
    const nextIdx = (i + 1) % n;
    const entA = offsetEntities[i];
    const entB = offsetEntities[nextIdx];

    constraints.push({
      id: generateId('c-coin-mix'),
      type: 'COINCIDENT',
      targets: [
        { entityId: entA.id, subIndex: endSubIndices[i] },
        { entityId: entB.id, subIndex: startSubIndices[nextIdx] },
      ],
      isDriving: true,
    });

    if (entA.type === 'ARC' || entB.type === 'ARC') {
      const tA = getSegmentEndpointTangents(segments[i]).endTangent;
      const tB = getSegmentEndpointTangents(segments[nextIdx]).startTangent;
      const dot = tA.x * tB.x + tA.y * tB.y;
      if (dot > 0.999) {
        tangentArcFlags[i]++;
        tangentArcFlags[nextIdx]++;
        constraints.push({
          id: generateId('c-tan-mix'),
          type: 'TANGENT',
          targets: [
            { entityId: entA.id, subIndex: -1 },
            { entityId: entB.id, subIndex: -1 },
          ],
          isDriving: true,
        });
      }
    }
  }

  if (options.addOffsetConstraints) {
    for (let i = 0; i < n; i++) {
      const srcEnt = segments[i].entity;
      const offEnt = offsetEntities[i];
      const isSynthetic = options.syntheticIds.has(srcEnt.id);

      if (!isSynthetic) {
        if (offEnt.type === 'LINE' && srcEnt.type === 'LINE') {
          constraints.push(
            {
              id: generateId('c-par-mix'),
              type: 'PARALLEL',
              targets: [
                { entityId: srcEnt.id, subIndex: -1 },
                { entityId: offEnt.id, subIndex: -1 },
              ],
              isDriving: true,
            },
            {
              id: generateId('c-dist-mix'),
              type: 'DISTANCE',
              targets: [
                { entityId: offEnt.id, subIndex: 0 },
                { entityId: srcEnt.id, subIndex: -1 },
              ],
              value: Math.abs(dist),
              isDriving: true,
            }
          );
        } else if (offEnt.type === 'ARC' && srcEnt.type === 'ARC') {
          // 僅對未同時受雙側相切鄰邊夾持的圓弧添加同心約束，避免與相切幾何構成冗餘閉環
          if (tangentArcFlags[i] <= 1) {
            constraints.push({
              id: generateId('c-conc-mix'),
              type: 'CONCENTRIC',
              targets: [
                { entityId: srcEnt.id, subIndex: -1 },
                { entityId: offEnt.id, subIndex: -1 },
              ],
              isDriving: true,
            });
          }
          if (tangentArcFlags[i] === 0) {
            constraints.push({
              id: generateId('c-rad-mix'),
              type: 'DISTANCE',
              targets: [{ entityId: offEnt.id, subIndex: -1 }],
              value: offEnt.radius,
              isDriving: true,
            });
          }
        }
      }
    }
  }

  const firstOff = offsetEntities[0];
  const lastOff = offsetEntities[n - 1];
  const startChainPt =
    firstOff.type === 'LINE'
      ? firstOff.start
      : startSubIndices[0] === 0
      ? arcStartPoint(firstOff)
      : arcEndPoint(firstOff);
  const endChainPt =
    lastOff.type === 'LINE'
      ? lastOff.end
      : endSubIndices[n - 1] === 0
      ? arcStartPoint(lastOff)
      : arcEndPoint(lastOff);

  return {
    offsetEntities,
    constraints,
    startChainPt,
    endChainPt,
    startChainSubIndex: startSubIndices[0],
    endChainSubIndex: endSubIndices[n - 1],
  };
}
