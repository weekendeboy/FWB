/**
 * SolidWorks Offset Entities (等距實體) 曲線鏈拓撲排序與有向鏈建置模組
 * File: FreeWebCad/src/viewport/tools/offset/offsetChainBuilder.ts
 */

import { Point2D, SketchLineEntity, SketchArcEntity } from '../../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../../utils/sketchGeometry';

export interface LineChain {
  orderedLines: SketchLineEntity[];
  isClosed: boolean;
}

export interface OrientedCurveSegment {
  entity: SketchLineEntity | SketchArcEntity;
  /**
   * 對 LINE：entity.start -> entity.end 已調整為沿鏈前進方向 (startPt -> endPt)。
   * 對 ARC：reversed = false 表示沿逆時針 (startAngle -> endAngle) 前進；
   *        reversed = true 表示沿順時針 (endAngle -> startAngle) 前進。
   */
  reversed: boolean;
  startPt: Point2D;
  endPt: Point2D;
}

export interface MixedCurveChain {
  segments: OrientedCurveSegment[];
  isClosed: boolean;
  signedArea: number;
}

export const CHAIN_TOL = 0.05; // 50 微米端點容許誤差

export function dist2D(p1: Point2D, p2: Point2D): number {
  return Math.hypot(p1.x - p2.x, p1.y - p2.y);
}

export function normalizeAngle(a: number): number {
  return ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
}

export function getArcSweep(arc: SketchArcEntity): number {
  const s = normalizeAngle(arc.endAngle - arc.startAngle);
  return s < 1e-6 ? 2 * Math.PI : s;
}

/**
 * 計算線段或圓弧在指定前進方向下的起訖端點
 */
export function getSegmentEndpoints(
  ent: SketchLineEntity | SketchArcEntity,
  reversed: boolean
): { startPt: Point2D; endPt: Point2D } {
  if (ent.type === 'LINE') {
    return reversed
      ? { startPt: { ...ent.end }, endPt: { ...ent.start } }
      : { startPt: { ...ent.start }, endPt: { ...ent.end } };
  }
  const sp = arcStartPoint(ent);
  const ep = arcEndPoint(ent);
  return reversed
    ? { startPt: ep, endPt: sp }
    : { startPt: sp, endPt: ep };
}

/**
 * 計算有向曲線段在起點與終點的單位切線方向（依鏈前進方向）
 */
export function getSegmentEndpointTangents(seg: OrientedCurveSegment): {
  startTangent: Point2D;
  endTangent: Point2D;
} {
  if (seg.entity.type === 'LINE') {
    const dx = seg.endPt.x - seg.startPt.x;
    const dy = seg.endPt.y - seg.startPt.y;
    const len = Math.hypot(dx, dy) || 1e-6;
    const t = { x: dx / len, y: dy / len };
    return { startTangent: t, endTangent: t };
  }
  const arc = seg.entity;
  const sAng = seg.reversed ? arc.endAngle : arc.startAngle;
  const eAng = seg.reversed ? arc.startAngle : arc.endAngle;
  const dirSign = seg.reversed ? -1 : 1;
  return {
    startTangent: { x: -Math.sin(sAng) * dirSign, y: Math.cos(sAng) * dirSign },
    endTangent: { x: -Math.sin(eAng) * dirSign, y: Math.cos(eAng) * dirSign },
  };
}

/**
 * 將曲線段採樣為多邊形點列以計算 Shoelace 有向面積
 */
export function computeChainSignedArea(segments: OrientedCurveSegment[]): number {
  const pts: Point2D[] = [];
  for (const seg of segments) {
    if (seg.entity.type === 'LINE') {
      pts.push(seg.startPt);
    } else {
      const arc = seg.entity;
      const sweep = getArcSweep(arc);
      const steps = 12;
      for (let i = 0; i < steps; i++) {
        const frac = i / steps;
        const ang = seg.reversed
          ? arc.startAngle + sweep * (1 - frac)
          : arc.startAngle + sweep * frac;
        pts.push({
          x: arc.center.x + arc.radius * Math.cos(ang),
          y: arc.center.y + arc.radius * Math.sin(ang),
        });
      }
    }
  }
  if (pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    sum += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return sum / 2;
}

/**
 * 反轉整條有向曲線鏈
 */
export function reverseMixedChainSegments(segments: OrientedCurveSegment[]): OrientedCurveSegment[] {
  const reversed: OrientedCurveSegment[] = [];
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    if (seg.entity.type === 'LINE') {
      const flippedLine: SketchLineEntity = {
        ...seg.entity,
        start: { ...seg.endPt },
        end: { ...seg.startPt },
      };
      reversed.push({
        entity: flippedLine,
        reversed: false,
        startPt: { ...flippedLine.start },
        endPt: { ...flippedLine.end },
      });
    } else {
      const nextRev = !seg.reversed;
      const pts = getSegmentEndpoints(seg.entity, nextRev);
      reversed.push({
        entity: seg.entity,
        reversed: nextRev,
        startPt: pts.startPt,
        endPt: pts.endPt,
      });
    }
  }
  return reversed;
}

/**
 * 將亂序或方向未對齊的直線與圓弧混合圖元集編排為連續首尾相接的有向拓撲鏈 (P1-02)
 */
export function chainAndOrderMixedCurves(
  entities: (SketchLineEntity | SketchArcEntity)[]
): MixedCurveChain[] {
  if (entities.length === 0) return [];

  const unvisited = entities.map((e) => ({ ...e }));
  const chains: MixedCurveChain[] = [];

  const getNaturalPts = (ent: SketchLineEntity | SketchArcEntity): [Point2D, Point2D] => {
    if (ent.type === 'LINE') {
      return [ent.start, ent.end];
    }
    return [arcStartPoint(ent), arcEndPoint(ent)];
  };

  while (unvisited.length > 0) {
    let startIndex = 0;
    let startReversed = false;

    // 優先選擇只有一端相接的開放端點圖元作為起點
    for (let i = 0; i < unvisited.length; i++) {
      const [sA, eA] = getNaturalPts(unvisited[i]);
      let startNeighbors = 0;
      let endNeighbors = 0;

      for (let j = 0; j < unvisited.length; j++) {
        if (i === j) continue;
        const [sB, eB] = getNaturalPts(unvisited[j]);
        if (dist2D(sA, sB) < CHAIN_TOL || dist2D(sA, eB) < CHAIN_TOL) {
          startNeighbors++;
        }
        if (dist2D(eA, sB) < CHAIN_TOL || dist2D(eA, eB) < CHAIN_TOL) {
          endNeighbors++;
        }
      }

      if (startNeighbors === 0 && endNeighbors > 0) {
        startIndex = i;
        startReversed = false;
        break;
      } else if (endNeighbors === 0 && startNeighbors > 0) {
        startIndex = i;
        startReversed = true;
        break;
      }
    }

    const first = unvisited.splice(startIndex, 1)[0];
    const currentChain: OrientedCurveSegment[] = [];

    if (first.type === 'LINE') {
      const orientedLine: SketchLineEntity = startReversed
        ? { ...first, start: { ...first.end }, end: { ...first.start } }
        : { ...first, start: { ...first.start }, end: { ...first.end } };
      currentChain.push({
        entity: orientedLine,
        reversed: false,
        startPt: { ...orientedLine.start },
        endPt: { ...orientedLine.end },
      });
    } else {
      const pts = getSegmentEndpoints(first, startReversed);
      currentChain.push({
        entity: { ...first },
        reversed: startReversed,
        startPt: pts.startPt,
        endPt: pts.endPt,
      });
    }

    while (unvisited.length > 0) {
      const curEnd = currentChain[currentChain.length - 1].endPt;
      let foundIdx = -1;
      let invert = false;

      for (let j = 0; j < unvisited.length; j++) {
        const [candStart, candEnd] = getNaturalPts(unvisited[j]);
        if (dist2D(curEnd, candStart) < CHAIN_TOL) {
          foundIdx = j;
          invert = false;
          break;
        }
        if (dist2D(curEnd, candEnd) < CHAIN_TOL) {
          foundIdx = j;
          invert = true;
          break;
        }
      }

      if (foundIdx === -1) break;

      const nextEnt = unvisited.splice(foundIdx, 1)[0];
      if (nextEnt.type === 'LINE') {
        const orientedLine: SketchLineEntity = invert
          ? { ...nextEnt, start: { ...nextEnt.end }, end: { ...nextEnt.start } }
          : { ...nextEnt, start: { ...nextEnt.start }, end: { ...nextEnt.end } };
        currentChain.push({
          entity: orientedLine,
          reversed: false,
          startPt: { ...orientedLine.start },
          endPt: { ...orientedLine.end },
        });
      } else {
        const pts = getSegmentEndpoints(nextEnt, invert);
        currentChain.push({
          entity: { ...nextEnt },
          reversed: invert,
          startPt: pts.startPt,
          endPt: pts.endPt,
        });
      }
    }

    const firstSeg = currentChain[0];
    const lastSeg = currentChain[currentChain.length - 1];
    const isClosed =
      currentChain.length >= 2 && dist2D(lastSeg.endPt, firstSeg.startPt) < CHAIN_TOL;

    const hasArc = currentChain.some((s) => s.entity.type === 'ARC');
    let finalSegments = currentChain;
    let signedArea = isClosed ? computeChainSignedArea(finalSegments) : 0;

    // 混合曲線鏈統一正規化方向：封閉鏈統一為逆時針 (signedArea > 0)；開放弧鏈確保主圓弧方向正向
    if (hasArc) {
      if (isClosed && signedArea < 0) {
        finalSegments = reverseMixedChainSegments(finalSegments);
        signedArea = -signedArea;
      } else if (!isClosed && finalSegments.length >= 2) {
        let totalSignedSweep = 0;
        for (const seg of finalSegments) {
          if (seg.entity.type === 'ARC') {
            const sweep = getArcSweep(seg.entity);
            totalSignedSweep += seg.reversed ? -sweep : sweep;
          }
        }
        if (totalSignedSweep < -1e-4) {
          finalSegments = reverseMixedChainSegments(finalSegments);
        }
      }
    }

    chains.push({
      segments: finalSegments,
      isClosed,
      signedArea,
    });
  }

  return chains;
}

/**
 * 將亂序或方向未對齊的直線段集拓撲排序為連續首尾相接的鏈 (Polyline Chain)
 */
export function chainAndOrderSegments(rawLines: SketchLineEntity[]): LineChain[] {
  if (rawLines.length === 0) return [];
  if (rawLines.length === 1) {
    return [{ orderedLines: [{ ...rawLines[0] }], isClosed: false }];
  }

  const mixedChains = chainAndOrderMixedCurves(rawLines);
  return mixedChains.map((mc) => {
    const orderedLines = mc.segments.map((s) => s.entity as SketchLineEntity);
    return {
      orderedLines,
      isClosed: orderedLines.length >= 3 && mc.isClosed,
    };
  });
}
