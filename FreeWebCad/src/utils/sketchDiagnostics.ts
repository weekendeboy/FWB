/**
 * 草圖 2D 拓撲即時診斷引擎 (Sketch Diagnostics Engine)
 * File: FreeWebCad/src/utils/sketchDiagnostics.ts
 *
 * 職責：
 * 1. 2D 草圖輪廓 6 大幾何與拓撲缺陷即時檢測：
 *    - 開放端點 (Open Vertices, degree === 1)
 *    - 自相交幾何 (Self-Intersections: 線-線、線-弧、弧-弧、圓-線、圓-弧)
 *    - 重疊圖元 (Overlapping Segments)
 *    - 退化圖元 (Degenerate Entities: 長度/半徑 <= 1e-4)
 *    - 非流形頂點 (Non-Manifold Vertices, degree > 2)
 *    - 丁字交點 (T-Junctions: 端點落於其他圖元內部)
 *    - 穿出毛刺 (Dangling Whiskers)
 * 2. 成面可行性預檢 (canMakeWireFace)
 * 3. 供 SketchOverlay 即時警告環 (Amber Ring) 渲染、RelationsPanel 清理及自動癒合管線消費。
 */

import type {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  Point2D,
  SketchDiagnosticReport,
} from '../types/sketch';
import { arcStartPoint, arcEndPoint } from './sketchGeometry';

export const DIAGNOSTIC_TOLERANCE = 1e-3;

interface NormalizedGeometry {
  lines: Array<{ id: string; start: Point2D; end: Point2D; isSlotPart?: boolean }>;
  arcs: Array<{
    id: string;
    center: Point2D;
    radius: number;
    startAngle: number;
    endAngle: number;
    start: Point2D;
    end: Point2D;
    isSlotPart?: boolean;
  }>;
  circles: Array<{ id: string; center: Point2D; radius: number; isSlotPart?: boolean }>;
  degenerateEntities: string[];
}

function normalizeEntitiesForDiag(
  entities: Record<string, SketchEntity> | SketchEntity[]
): NormalizedGeometry {
  const list = Array.isArray(entities) ? entities : Object.values(entities);
  const lines: NormalizedGeometry['lines'] = [];
  const arcs: NormalizedGeometry['arcs'] = [];
  const circles: NormalizedGeometry['circles'] = [];
  const degenerateEntities: string[] = [];

  for (const ent of list) {
    if (ent.isConstruction) continue;

    switch (ent.type) {
      case 'LINE': {
        const l = ent as SketchLineEntity;
        if (Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y) > 1e-4) {
          lines.push({ id: l.id, start: { ...l.start }, end: { ...l.end } });
        } else {
          degenerateEntities.push(l.id);
        }
        break;
      }
      case 'ARC': {
        const a = ent as SketchArcEntity;
        const TWO_PI = Math.PI * 2;
        const sweep = ((a.endAngle - a.startAngle) % TWO_PI + TWO_PI) % TWO_PI;
        if (a.radius > 1e-4 && sweep > 1e-4) {
          const sp = arcStartPoint(a);
          const ep = arcEndPoint(a);
          arcs.push({
            id: a.id,
            center: { ...a.center },
            radius: a.radius,
            startAngle: a.startAngle,
            endAngle: a.endAngle,
            start: sp,
            end: ep,
          });
        } else {
          degenerateEntities.push(a.id);
        }
        break;
      }
      case 'CIRCLE': {
        const c = ent as SketchCircleEntity;
        if (c.radius > 1e-4) {
          circles.push({ id: c.id, center: { ...c.center }, radius: c.radius });
        } else {
          degenerateEntities.push(c.id);
        }
        break;
      }
      case 'SLOT': {
        const s = ent as SketchSlotEntity;
        const c1 = s.center1;
        const c2 = s.center2;
        const r = s.radius;
        if (r <= 1e-4) {
          degenerateEntities.push(s.id);
          break;
        }
        const dx = c2.x - c1.x;
        const dy = c2.y - c1.y;
        const len = Math.hypot(dx, dy);

        if (len <= 1e-4) {
          circles.push({ id: `${s.id}_deg`, center: { ...c1 }, radius: r, isSlotPart: true });
          break;
        }

        const ang = Math.atan2(dy, dx);
        const normX = -Math.sin(ang) * r;
        const normY = Math.cos(ang) * r;
        const p1 = { x: c1.x + normX, y: c1.y + normY };
        const p2 = { x: c2.x + normX, y: c2.y + normY };
        const p3 = { x: c2.x - normX, y: c2.y - normY };
        const p4 = { x: c1.x - normX, y: c1.y - normY };

        lines.push({ id: `${s.id}_l1`, start: p1, end: p2, isSlotPart: true });
        lines.push({ id: `${s.id}_l2`, start: p3, end: p4, isSlotPart: true });

        arcs.push({
          id: `${s.id}_a1`,
          center: { ...c2 },
          radius: r,
          startAngle: ang - Math.PI / 2,
          endAngle: ang + Math.PI / 2,
          start: p2,
          end: p3,
          isSlotPart: true,
        });

        arcs.push({
          id: `${s.id}_a2`,
          center: { ...c1 },
          radius: r,
          startAngle: ang + Math.PI / 2,
          endAngle: ang + (Math.PI * 3) / 2,
          start: p4,
          end: p1,
          isSlotPart: true,
        });
        break;
      }
    }
  }

  return { lines, arcs, circles, degenerateEntities };
}

function isAngleOnArc(angle: number, startAngle: number, endAngle: number): boolean {
  const TWO_PI = Math.PI * 2;
  const sweep = ((endAngle - startAngle) % TWO_PI + TWO_PI) % TWO_PI || TWO_PI;
  const delta = ((angle - startAngle) % TWO_PI + TWO_PI) % TWO_PI;
  return delta <= sweep + 1e-4 || Math.abs(delta - sweep) <= 1e-4;
}

function isClosePoints(p1: Point2D, p2: Point2D, tol = DIAGNOSTIC_TOLERANCE): boolean {
  return Math.hypot(p1.x - p2.x, p1.y - p2.y) <= tol;
}

function hasClosePoint(list: Point2D[], p: Point2D, tol = DIAGNOSTIC_TOLERANCE): boolean {
  return list.some((pt) => isClosePoints(pt, p, tol));
}

/**
 * 執行草圖即時拓撲診斷
 */
export function computeSketchDiagnostics(
  entities: Record<string, SketchEntity> | SketchEntity[],
  options?: { maxWhiskerLength?: number }
): SketchDiagnosticReport {
  const { lines, arcs, circles, degenerateEntities } = normalizeEntitiesForDiag(entities);
  const maxWhiskerLength = options?.maxWhiskerLength ?? 2.0;

  interface VertexNode {
    point: Point2D;
    degree: number;
    entityIds: string[];
  }
  const nodes: VertexNode[] = [];

  const addEndpoint = (p: Point2D, entityId: string) => {
    for (const node of nodes) {
      if (isClosePoints(node.point, p, DIAGNOSTIC_TOLERANCE)) {
        node.degree++;
        node.entityIds.push(entityId);
        return;
      }
    }
    nodes.push({ point: { ...p }, degree: 1, entityIds: [entityId] });
  };

  for (const line of lines) {
    addEndpoint(line.start, line.id);
    addEndpoint(line.end, line.id);
  }

  for (const arc of arcs) {
    addEndpoint(arc.start, arc.id);
    addEndpoint(arc.end, arc.id);
  }

  const openVertices: Point2D[] = nodes
    .filter((n) => n.degree === 1)
    .map((n) => ({ ...n.point }));

  const nonManifoldVertices: Point2D[] = nodes
    .filter((n) => n.degree > 2)
    .map((n) => ({ ...n.point }));

  const overlappingSegments: string[][] = [];
  const lineCount = lines.length;

  for (let i = 0; i < lineCount; i++) {
    const l1 = lines[i];
    const dx1 = l1.end.x - l1.start.x;
    const dy1 = l1.end.y - l1.start.y;
    const len1 = Math.hypot(dx1, dy1);
    if (len1 <= 1e-4) continue;

    const ux1 = dx1 / len1;
    const uy1 = dy1 / len1;
    const nx1 = -uy1;
    const ny1 = ux1;

    for (let j = i + 1; j < lineCount; j++) {
      const l2 = lines[j];
      const distStart = Math.abs((l2.start.x - l1.start.x) * nx1 + (l2.start.y - l1.start.y) * ny1);
      const distEnd = Math.abs((l2.end.x - l1.start.x) * nx1 + (l2.end.y - l1.start.y) * ny1);

      if (distStart <= DIAGNOSTIC_TOLERANCE && distEnd <= DIAGNOSTIC_TOLERANCE) {
        const s2 = (l2.start.x - l1.start.x) * ux1 + (l2.start.y - l1.start.y) * uy1;
        const e2 = (l2.end.x - l1.start.x) * ux1 + (l2.end.y - l1.start.y) * uy1;
        const min2 = Math.min(s2, e2);
        const max2 = Math.max(s2, e2);

        const overlapLen = Math.min(len1, max2) - Math.max(0, min2);
        if (overlapLen > DIAGNOSTIC_TOLERANCE) {
          overlappingSegments.push([l1.id, l2.id]);
        }
      }
    }
  }

  for (let i = 0; i < circles.length; i++) {
    for (let j = i + 1; j < circles.length; j++) {
      const c1 = circles[i];
      const c2 = circles[j];
      if (
        isClosePoints(c1.center, c2.center, DIAGNOSTIC_TOLERANCE) &&
        Math.abs(c1.radius - c2.radius) <= DIAGNOSTIC_TOLERANCE
      ) {
        overlappingSegments.push([c1.id, c2.id]);
      }
    }
  }

  for (let i = 0; i < arcs.length; i++) {
    for (let j = i + 1; j < arcs.length; j++) {
      const a1 = arcs[i];
      const a2 = arcs[j];
      if (
        isClosePoints(a1.center, a2.center, DIAGNOSTIC_TOLERANCE) &&
        Math.abs(a1.radius - a2.radius) <= DIAGNOSTIC_TOLERANCE
      ) {
        const midAngle2 = a2.startAngle + (((a2.endAngle - a2.startAngle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2)) * 0.5;
        const midAngle1 = a1.startAngle + (((a1.endAngle - a1.startAngle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2)) * 0.5;
        if (
          isAngleOnArc(midAngle2, a1.startAngle, a1.endAngle) ||
          isAngleOnArc(midAngle1, a2.startAngle, a2.endAngle)
        ) {
          overlappingSegments.push([a1.id, a2.id]);
        }
      }
    }
  }

  const selfIntersections: Point2D[] = [];

  for (let i = 0; i < lineCount; i++) {
    const l1 = lines[i];
    const d1x = l1.end.x - l1.start.x;
    const d1y = l1.end.y - l1.start.y;

    for (let j = i + 1; j < lineCount; j++) {
      const l2 = lines[j];
      const d2x = l2.end.x - l2.start.x;
      const d2y = l2.end.y - l2.start.y;

      const det = d1x * d2y - d1y * d2x;
      if (Math.abs(det) < 1e-10) continue;

      const dx = l2.start.x - l1.start.x;
      const dy = l2.start.y - l1.start.y;
      const t = (dx * d2y - dy * d2x) / det;
      const u = (dx * d1y - dy * d1x) / det;

      if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
        const ix = l1.start.x + t * d1x;
        const iy = l1.start.y + t * d1y;
        const pt: Point2D = { x: ix, y: iy };

        const isEndConnect =
          (isClosePoints(pt, l1.start) || isClosePoints(pt, l1.end)) &&
          (isClosePoints(pt, l2.start) || isClosePoints(pt, l2.end));

        if (!isEndConnect) {
          if (!hasClosePoint(selfIntersections, pt)) {
            selfIntersections.push(pt);
          }
        }
      }
    }
  }

  for (const line of lines) {
    const lx1 = line.start.x;
    const ly1 = line.start.y;
    const lx2 = line.end.x;
    const ly2 = line.end.y;
    const ldx = lx2 - lx1;
    const ldy = ly2 - ly1;
    const lineLenSq = ldx * ldx + ldy * ldy;
    if (lineLenSq < 1e-8) continue;

    for (const arc of arcs) {
      const cx = arc.center.x;
      const cy = arc.center.y;
      const tProj = ((cx - lx1) * ldx + (cy - ly1) * ldy) / lineLenSq;
      const px = lx1 + tProj * ldx;
      const py = ly1 + tProj * ldy;
      const distSq = (cx - px) * (cx - px) + (cy - py) * (cy - py);
      const rSq = arc.radius * arc.radius;

      if (distSq <= rSq + 1e-6) {
        const h = Math.sqrt(Math.max(0, rSq - distSq));
        const unitX = ldx / Math.sqrt(lineLenSq);
        const unitY = ldy / Math.sqrt(lineLenSq);

        const candidates: Point2D[] = [
          { x: px + unitX * h, y: py + unitY * h },
          { x: px - unitX * h, y: py - unitY * h },
        ];

        for (const cand of candidates) {
          const tCand = ((cand.x - lx1) * ldx + (cand.y - ly1) * ldy) / lineLenSq;
          if (tCand < -1e-5 || tCand > 1 + 1e-5) continue;

          const candAngle = Math.atan2(cand.y - cy, cand.x - cx);
          if (!isAngleOnArc(candAngle, arc.startAngle, arc.endAngle)) continue;

          const isEndConnect =
            (isClosePoints(cand, line.start) || isClosePoints(cand, line.end)) &&
            (isClosePoints(cand, arc.start) || isClosePoints(cand, arc.end));

          if (!isEndConnect && !hasClosePoint(selfIntersections, cand)) {
            selfIntersections.push(cand);
          }
        }
      }
    }
  }

  const arcCount = arcs.length;
  for (let i = 0; i < arcCount; i++) {
    const a1 = arcs[i];
    for (let j = i + 1; j < arcCount; j++) {
      const a2 = arcs[j];
      const d = Math.hypot(a2.center.x - a1.center.x, a2.center.y - a1.center.y);
      if (d < 1e-6 || d > a1.radius + a2.radius + 1e-6 || d < Math.abs(a1.radius - a2.radius) - 1e-6) {
        continue;
      }

      const a = (a1.radius * a1.radius - a2.radius * a2.radius + d * d) / (2 * d);
      const h = Math.sqrt(Math.max(0, a1.radius * a1.radius - a * a));
      const midX = a1.center.x + (a * (a2.center.x - a1.center.x)) / d;
      const midY = a1.center.y + (a * (a2.center.y - a1.center.y)) / d;

      const pX1 = midX + (h * (a2.center.y - a1.center.y)) / d;
      const pY1 = midY - (h * (a2.center.x - a1.center.x)) / d;
      const pX2 = midX - (h * (a2.center.y - a1.center.y)) / d;
      const pY2 = midY + (h * (a2.center.x - a1.center.x)) / d;

      for (const cand of [{ x: pX1, y: pY1 }, { x: pX2, y: pY2 }]) {
        const ang1 = Math.atan2(cand.y - a1.center.y, cand.x - a1.center.x);
        const ang2 = Math.atan2(cand.y - a2.center.y, cand.x - a2.center.x);

        if (isAngleOnArc(ang1, a1.startAngle, a1.endAngle) && isAngleOnArc(ang2, a2.startAngle, a2.endAngle)) {
          const isEndConnect =
            (isClosePoints(cand, a1.start) || isClosePoints(cand, a1.end)) &&
            (isClosePoints(cand, a2.start) || isClosePoints(cand, a2.end));

          if (!isEndConnect && !hasClosePoint(selfIntersections, cand)) {
            selfIntersections.push(cand);
          }
        }
      }
    }
  }

  for (const circle of circles) {
    for (const line of lines) {
      const lx1 = line.start.x;
      const ly1 = line.start.y;
      const ldx = line.end.x - lx1;
      const ldy = line.end.y - ly1;
      const lineLenSq = ldx * ldx + ldy * ldy;
      if (lineLenSq < 1e-8) continue;

      const tProj = ((circle.center.x - lx1) * ldx + (circle.center.y - ly1) * ldy) / lineLenSq;
      const px = lx1 + tProj * ldx;
      const py = ly1 + tProj * ldy;
      const distSq = (circle.center.x - px) ** 2 + (circle.center.y - py) ** 2;
      const rSq = circle.radius * circle.radius;

      if (distSq <= rSq + 1e-6) {
        const h = Math.sqrt(Math.max(0, rSq - distSq));
        const unitX = ldx / Math.sqrt(lineLenSq);
        const unitY = ldy / Math.sqrt(lineLenSq);
        for (const cand of [
          { x: px + unitX * h, y: py + unitY * h },
          { x: px - unitX * h, y: py - unitY * h },
        ]) {
          const tCand = ((cand.x - lx1) * ldx + (cand.y - ly1) * ldy) / lineLenSq;
          if (tCand >= -1e-5 && tCand <= 1 + 1e-5 && !hasClosePoint(selfIntersections, cand)) {
            selfIntersections.push(cand);
          }
        }
      }
    }

    for (const arc of arcs) {
      const d = Math.hypot(circle.center.x - arc.center.x, circle.center.y - arc.center.y);
      if (d < 1e-6 || d > arc.radius + circle.radius + 1e-6 || d < Math.abs(arc.radius - circle.radius) - 1e-6) {
        continue;
      }
      const a = (arc.radius * arc.radius - circle.radius * circle.radius + d * d) / (2 * d);
      const h = Math.sqrt(Math.max(0, arc.radius * arc.radius - a * a));
      const midX = arc.center.x + (a * (circle.center.x - arc.center.x)) / d;
      const midY = arc.center.y + (a * (circle.center.y - arc.center.y)) / d;

      const pX1 = midX + (h * (circle.center.y - arc.center.y)) / d;
      const pY1 = midY - (h * (circle.center.x - arc.center.x)) / d;
      const pX2 = midX - (h * (circle.center.y - arc.center.y)) / d;
      const pY2 = midY + (h * (circle.center.x - arc.center.x)) / d;

      for (const cand of [{ x: pX1, y: pY1 }, { x: pX2, y: pY2 }]) {
        const ang = Math.atan2(cand.y - arc.center.y, cand.x - arc.center.x);
        if (isAngleOnArc(ang, arc.startAngle, arc.endAngle) && !hasClosePoint(selfIntersections, cand)) {
          selfIntersections.push(cand);
        }
      }
    }
  }

  const overlappingPairSet = new Set<string>();
  for (const pair of overlappingSegments) {
    if (pair.length >= 2) {
      overlappingPairSet.add(`${pair[0]}:${pair[1]}`);
      overlappingPairSet.add(`${pair[1]}:${pair[0]}`);
    }
  }

  const getEndpointDegree = (p: Point2D): number => {
    for (const node of nodes) {
      if (isClosePoints(node.point, p, DIAGNOSTIC_TOLERANCE)) {
        return node.degree;
      }
    }
    return 1;
  };

  const tJunctions: NonNullable<SketchDiagnosticReport['tJunctions']> = [];
  const standaloneLines = lines.filter((l) => !l.isSlotPart);
  const standaloneArcs = arcs.filter((a) => !a.isSlotPart);

  const candidateEndpoints: Array<{ entityId: string; subIndex: 0 | 1; point: Point2D }> = [];
  for (const line of standaloneLines) {
    candidateEndpoints.push(
      { entityId: line.id, subIndex: 0, point: line.start },
      { entityId: line.id, subIndex: 1, point: line.end }
    );
  }
  for (const arc of standaloneArcs) {
    candidateEndpoints.push(
      { entityId: arc.id, subIndex: 0, point: arc.start },
      { entityId: arc.id, subIndex: 1, point: arc.end }
    );
  }

  for (const ep of candidateEndpoints) {
    for (const hostLine of standaloneLines) {
      if (hostLine.id === ep.entityId) continue;
      if (overlappingPairSet.has(`${ep.entityId}:${hostLine.id}`)) continue;
      if (
        isClosePoints(ep.point, hostLine.start, DIAGNOSTIC_TOLERANCE) ||
        isClosePoints(ep.point, hostLine.end, DIAGNOSTIC_TOLERANCE)
      ) {
        continue;
      }

      const dx = hostLine.end.x - hostLine.start.x;
      const dy = hostLine.end.y - hostLine.start.y;
      const lenSq = dx * dx + dy * dy;
      const len = Math.sqrt(lenSq);
      if (len <= 1e-4) continue;

      const paramT = ((ep.point.x - hostLine.start.x) * dx + (ep.point.y - hostLine.start.y) * dy) / lenSq;
      if (paramT <= 0 || paramT >= 1) continue;

      const proj: Point2D = {
        x: hostLine.start.x + paramT * dx,
        y: hostLine.start.y + paramT * dy,
      };
      const perpDist = Math.hypot(ep.point.x - proj.x, ep.point.y - proj.y);
      const distStart = Math.hypot(proj.x - hostLine.start.x, proj.y - hostLine.start.y);
      const distEnd = Math.hypot(proj.x - hostLine.end.x, proj.y - hostLine.end.y);

      if (
        perpDist <= DIAGNOSTIC_TOLERANCE &&
        distStart > DIAGNOSTIC_TOLERANCE &&
        distEnd > DIAGNOSTIC_TOLERANCE
      ) {
        tJunctions.push({
          endpointTarget: { entityId: ep.entityId, subIndex: ep.subIndex },
          hostEntityId: hostLine.id,
          point: proj,
          paramT,
        });
      }
    }

    for (const hostArc of standaloneArcs) {
      if (hostArc.id === ep.entityId) continue;
      if (overlappingPairSet.has(`${ep.entityId}:${hostArc.id}`)) continue;
      if (
        isClosePoints(ep.point, hostArc.start, DIAGNOSTIC_TOLERANCE) ||
        isClosePoints(ep.point, hostArc.end, DIAGNOSTIC_TOLERANCE)
      ) {
        continue;
      }

      const radDist = Math.abs(
        Math.hypot(ep.point.x - hostArc.center.x, ep.point.y - hostArc.center.y) - hostArc.radius
      );
      if (radDist > DIAGNOSTIC_TOLERANCE) continue;

      const TWO_PI = Math.PI * 2;
      const sweep = ((hostArc.endAngle - hostArc.startAngle) % TWO_PI + TWO_PI) % TWO_PI || TWO_PI;
      const ang = Math.atan2(ep.point.y - hostArc.center.y, ep.point.x - hostArc.center.x);
      const delta = ((ang - hostArc.startAngle) % TWO_PI + TWO_PI) % TWO_PI;
      if (delta <= 0 || delta >= sweep) continue;

      const paramT = delta / sweep;
      const proj: Point2D = {
        x: hostArc.center.x + hostArc.radius * Math.cos(hostArc.startAngle + delta),
        y: hostArc.center.y + hostArc.radius * Math.sin(hostArc.startAngle + delta),
      };
      const distStart = Math.hypot(proj.x - hostArc.start.x, proj.y - hostArc.start.y);
      const distEnd = Math.hypot(proj.x - hostArc.end.x, proj.y - hostArc.end.y);
      const arcDistStart = delta * hostArc.radius;
      const arcDistEnd = (sweep - delta) * hostArc.radius;

      if (
        distStart > DIAGNOSTIC_TOLERANCE &&
        distEnd > DIAGNOSTIC_TOLERANCE &&
        arcDistStart > DIAGNOSTIC_TOLERANCE &&
        arcDistEnd > DIAGNOSTIC_TOLERANCE
      ) {
        tJunctions.push({
          endpointTarget: { entityId: ep.entityId, subIndex: ep.subIndex },
          hostEntityId: hostArc.id,
          point: proj,
          paramT,
        });
      }
    }
  }

  const danglingWhiskers: NonNullable<SketchDiagnosticReport['danglingWhiskers']> = [];
  const tjEndpointKeySet = new Set(
    tJunctions.map((tj) => `${tj.endpointTarget.entityId}:${tj.endpointTarget.subIndex}`)
  );

  for (const line of standaloneLines) {
    const ldx = line.end.x - line.start.x;
    const ldy = line.end.y - line.start.y;
    const lineLenSq = ldx * ldx + ldy * ldy;
    const lineLen = Math.sqrt(lineLenSq);
    if (lineLen <= 1e-4) continue;

    const interiorHits: Array<{ t: number; point: Point2D }> = [];
    const addHit = (tVal: number, pt: Point2D) => {
      const dStart = tVal * lineLen;
      const dEnd = (1 - tVal) * lineLen;
      if (dStart <= DIAGNOSTIC_TOLERANCE || dEnd <= DIAGNOSTIC_TOLERANCE) return;
      if (!interiorHits.some((h) => Math.abs(h.t - tVal) * lineLen <= DIAGNOSTIC_TOLERANCE)) {
        interiorHits.push({ t: tVal, point: pt });
      }
    };

    for (const otherLine of lines) {
      if (otherLine.id === line.id) continue;
      if (overlappingPairSet.has(`${line.id}:${otherLine.id}`)) continue;
      const d2x = otherLine.end.x - otherLine.start.x;
      const d2y = otherLine.end.y - otherLine.start.y;
      const len2 = Math.hypot(d2x, d2y);
      if (len2 <= 1e-4) continue;

      const det = ldx * d2y - ldy * d2x;
      if (Math.abs(det) < 1e-10) continue;

      const dx = otherLine.start.x - line.start.x;
      const dy = otherLine.start.y - line.start.y;
      const t = (dx * d2y - dy * d2x) / det;
      const u = (dx * ldy - dy * ldx) / det;

      const uTol = DIAGNOSTIC_TOLERANCE / len2;
      if (t > 0 && t < 1 && u >= -uTol && u <= 1 + uTol) {
        addHit(t, { x: line.start.x + t * ldx, y: line.start.y + t * ldy });
      }
    }

    for (const arc of arcs) {
      const cx = arc.center.x;
      const cy = arc.center.y;
      const tProj = ((cx - line.start.x) * ldx + (cy - line.start.y) * ldy) / lineLenSq;
      const px = line.start.x + tProj * ldx;
      const py = line.start.y + tProj * ldy;
      const distSq = (cx - px) * (cx - px) + (cy - py) * (cy - py);
      const rSq = arc.radius * arc.radius;
      if (distSq <= rSq + 1e-6) {
        const h = Math.sqrt(Math.max(0, rSq - distSq));
        const unitX = ldx / lineLen;
        const unitY = ldy / lineLen;
        for (const cand of [
          { x: px + unitX * h, y: py + unitY * h },
          { x: px - unitX * h, y: py - unitY * h },
        ]) {
          const tCand = ((cand.x - line.start.x) * ldx + (cand.y - line.start.y) * ldy) / lineLenSq;
          const candAngle = Math.atan2(cand.y - cy, cand.x - cx);
          if (
            tCand > 0 &&
            tCand < 1 &&
            isAngleOnArc(candAngle, arc.startAngle, arc.endAngle) &&
            !isClosePoints(cand, arc.start, DIAGNOSTIC_TOLERANCE) &&
            !isClosePoints(cand, arc.end, DIAGNOSTIC_TOLERANCE)
          ) {
            addHit(tCand, cand);
          }
        }
      }
    }

    for (const circle of circles) {
      const cx = circle.center.x;
      const cy = circle.center.y;
      const tProj = ((cx - line.start.x) * ldx + (cy - line.start.y) * ldy) / lineLenSq;
      const px = line.start.x + tProj * ldx;
      const py = line.start.y + tProj * ldy;
      const distSq = (cx - px) * (cx - px) + (cy - py) * (cy - py);
      const rSq = circle.radius * circle.radius;
      if (distSq <= rSq + 1e-6) {
        const h = Math.sqrt(Math.max(0, rSq - distSq));
        const unitX = ldx / lineLen;
        const unitY = ldy / lineLen;
        for (const cand of [
          { x: px + unitX * h, y: py + unitY * h },
          { x: px - unitX * h, y: py - unitY * h },
        ]) {
          const tCand = ((cand.x - line.start.x) * ldx + (cand.y - line.start.y) * ldy) / lineLenSq;
          if (tCand > 0 && tCand < 1) {
            addHit(tCand, cand);
          }
        }
      }
    }

    if (interiorHits.length > 0) {
      interiorHits.sort((a, b) => a.t - b.t);
      const firstHit = interiorHits[0];
      const lastHit = interiorHits[interiorHits.length - 1];

      const startLen = firstHit.t * lineLen;
      const startRem = (1 - firstHit.t) * lineLen;
      const canTrimStart =
        getEndpointDegree(line.start) === 1 &&
        !tjEndpointKeySet.has(`${line.id}:0`) &&
        startLen > DIAGNOSTIC_TOLERANCE &&
        startLen <= maxWhiskerLength &&
        startRem > DIAGNOSTIC_TOLERANCE;

      const endLen = (1 - lastHit.t) * lineLen;
      const endRem = lastHit.t * lineLen;
      const canTrimEnd =
        getEndpointDegree(line.end) === 1 &&
        !tjEndpointKeySet.has(`${line.id}:1`) &&
        endLen > DIAGNOSTIC_TOLERANCE &&
        endLen <= maxWhiskerLength &&
        endRem > DIAGNOSTIC_TOLERANCE;

      if (canTrimStart && canTrimEnd) {
        if ((lastHit.t - firstHit.t) * lineLen > DIAGNOSTIC_TOLERANCE) {
          danglingWhiskers.push(
            {
              entityId: line.id,
              trimEndSubIndex: 0,
              intersectionPoint: { ...firstHit.point },
              length: startLen,
            },
            {
              entityId: line.id,
              trimEndSubIndex: 1,
              intersectionPoint: { ...lastHit.point },
              length: endLen,
            }
          );
        } else if (startLen <= endLen) {
          danglingWhiskers.push({
            entityId: line.id,
            trimEndSubIndex: 0,
            intersectionPoint: { ...firstHit.point },
            length: startLen,
          });
        } else {
          danglingWhiskers.push({
            entityId: line.id,
            trimEndSubIndex: 1,
            intersectionPoint: { ...lastHit.point },
            length: endLen,
          });
        }
      } else if (canTrimStart) {
        danglingWhiskers.push({
          entityId: line.id,
          trimEndSubIndex: 0,
          intersectionPoint: { ...firstHit.point },
          length: startLen,
        });
      } else if (canTrimEnd) {
        danglingWhiskers.push({
          entityId: line.id,
          trimEndSubIndex: 1,
          intersectionPoint: { ...lastHit.point },
          length: endLen,
        });
      }
    }
  }

  for (const arc of standaloneArcs) {
    const TWO_PI = Math.PI * 2;
    const sweep = ((arc.endAngle - arc.startAngle) % TWO_PI + TWO_PI) % TWO_PI || TWO_PI;
    const arcLen = arc.radius * sweep;
    if (arcLen <= 1e-4) continue;

    const interiorHits: Array<{ t: number; point: Point2D }> = [];
    const addArcHit = (cand: Point2D) => {
      if (
        isClosePoints(cand, arc.start, DIAGNOSTIC_TOLERANCE) ||
        isClosePoints(cand, arc.end, DIAGNOSTIC_TOLERANCE)
      ) {
        return;
      }
      const ang = Math.atan2(cand.y - arc.center.y, cand.x - arc.center.x);
      const delta = ((ang - arc.startAngle) % TWO_PI + TWO_PI) % TWO_PI;
      if (delta <= 0 || delta >= sweep) return;
      const tVal = delta / sweep;
      const dStart = tVal * arcLen;
      const dEnd = (1 - tVal) * arcLen;
      if (dStart <= DIAGNOSTIC_TOLERANCE || dEnd <= DIAGNOSTIC_TOLERANCE) return;
      if (!interiorHits.some((h) => Math.abs(h.t - tVal) * arcLen <= DIAGNOSTIC_TOLERANCE)) {
        interiorHits.push({ t: tVal, point: cand });
      }
    };

    for (const line of lines) {
      const ldx = line.end.x - line.start.x;
      const ldy = line.end.y - line.start.y;
      const lineLenSq = ldx * ldx + ldy * ldy;
      const lineLen = Math.sqrt(lineLenSq);
      if (lineLen <= 1e-4) continue;
      const tProj = ((arc.center.x - line.start.x) * ldx + (arc.center.y - line.start.y) * ldy) / lineLenSq;
      const px = line.start.x + tProj * ldx;
      const py = line.start.y + tProj * ldy;
      const distSq = (arc.center.x - px) ** 2 + (arc.center.y - py) ** 2;
      const rSq = arc.radius * arc.radius;
      if (distSq <= rSq + 1e-6) {
        const h = Math.sqrt(Math.max(0, rSq - distSq));
        const unitX = ldx / lineLen;
        const unitY = ldy / lineLen;
        for (const cand of [
          { x: px + unitX * h, y: py + unitY * h },
          { x: px - unitX * h, y: py - unitY * h },
        ]) {
          const tCand = ((cand.x - line.start.x) * ldx + (cand.y - line.start.y) * ldy) / lineLenSq;
          if (
            tCand * lineLen > DIAGNOSTIC_TOLERANCE &&
            (1 - tCand) * lineLen > DIAGNOSTIC_TOLERANCE
          ) {
            addArcHit(cand);
          }
        }
      }
    }

    for (const otherArc of arcs) {
      if (otherArc.id === arc.id) continue;
      if (overlappingPairSet.has(`${arc.id}:${otherArc.id}`)) continue;
      const d = Math.hypot(otherArc.center.x - arc.center.x, otherArc.center.y - arc.center.y);
      if (
        d < 1e-6 ||
        d > arc.radius + otherArc.radius + 1e-6 ||
        d < Math.abs(arc.radius - otherArc.radius) - 1e-6
      ) {
        continue;
      }
      const a = (arc.radius ** 2 - otherArc.radius ** 2 + d * d) / (2 * d);
      const h = Math.sqrt(Math.max(0, arc.radius ** 2 - a * a));
      const midX = arc.center.x + (a * (otherArc.center.x - arc.center.x)) / d;
      const midY = arc.center.y + (a * (otherArc.center.y - arc.center.y)) / d;
      const pX1 = midX + (h * (otherArc.center.y - arc.center.y)) / d;
      const pY1 = midY - (h * (otherArc.center.x - arc.center.x)) / d;
      const pX2 = midX - (h * (otherArc.center.y - arc.center.y)) / d;
      const pY2 = midY + (h * (otherArc.center.x - arc.center.x)) / d;
      for (const cand of [
        { x: pX1, y: pY1 },
        { x: pX2, y: pY2 },
      ]) {
        const ang2 = Math.atan2(cand.y - otherArc.center.y, cand.x - otherArc.center.x);
        if (
          isAngleOnArc(ang2, otherArc.startAngle, otherArc.endAngle) &&
          !isClosePoints(cand, otherArc.start, DIAGNOSTIC_TOLERANCE) &&
          !isClosePoints(cand, otherArc.end, DIAGNOSTIC_TOLERANCE)
        ) {
          addArcHit(cand);
        }
      }
    }

    if (interiorHits.length > 0) {
      interiorHits.sort((a, b) => a.t - b.t);
      const firstHit = interiorHits[0];
      const lastHit = interiorHits[interiorHits.length - 1];

      const startLen = firstHit.t * arcLen;
      const startRem = (1 - firstHit.t) * arcLen;
      const canTrimStart =
        getEndpointDegree(arc.start) === 1 &&
        !tjEndpointKeySet.has(`${arc.id}:0`) &&
        startLen > DIAGNOSTIC_TOLERANCE &&
        startLen <= maxWhiskerLength &&
        startRem > DIAGNOSTIC_TOLERANCE;

      const endLen = (1 - lastHit.t) * arcLen;
      const endRem = lastHit.t * arcLen;
      const canTrimEnd =
        getEndpointDegree(arc.end) === 1 &&
        !tjEndpointKeySet.has(`${arc.id}:1`) &&
        endLen > DIAGNOSTIC_TOLERANCE &&
        endLen <= maxWhiskerLength &&
        endRem > DIAGNOSTIC_TOLERANCE;

      if (canTrimStart) {
        danglingWhiskers.push({
          entityId: arc.id,
          trimEndSubIndex: 0,
          intersectionPoint: { ...firstHit.point },
          length: startLen,
        });
      }
      if (canTrimEnd && (!canTrimStart || (lastHit.t - firstHit.t) * arcLen > DIAGNOSTIC_TOLERANCE)) {
        danglingWhiskers.push({
          entityId: arc.id,
          trimEndSubIndex: 1,
          intersectionPoint: { ...lastHit.point },
          length: endLen,
        });
      }
    }
  }

  const hasClosedCircles = circles.length > 0;
  const totalBoundaryElements = lines.length + arcs.length;
  const isBoundaryClosed = totalBoundaryElements >= 2 && openVertices.length === 0;

  const canMakeWireFace =
    (hasClosedCircles || isBoundaryClosed) &&
    openVertices.length === 0 &&
    selfIntersections.length === 0 &&
    overlappingSegments.length === 0 &&
    degenerateEntities.length === 0 &&
    nonManifoldVertices.length === 0 &&
    tJunctions.length === 0 &&
    danglingWhiskers.length === 0;

  return {
    openVertices,
    selfIntersections,
    overlappingSegments,
    degenerateEntities,
    nonManifoldVertices,
    tJunctions,
    danglingWhiskers,
    canMakeWireFace,
  };
}
