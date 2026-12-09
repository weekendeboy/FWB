/**
 * SolidWorks 風格封閉草圖輪廓辨識、奇偶鏤空著色與拓撲診斷標記
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchClosedLoops.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchDiagnosticReport,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';

export interface ClosedSketchLoop {
  id: string;
  type: 'CIRCLE' | 'SLOT' | 'CURVE_CYCLE';
  entityIds: string[];
  points: Point2D[];
  center?: Point2D;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  area: number;
  depth: number;
  isHole: boolean;
  renderSubpath: (path: Path2D, sketchToScreen: (p: Point2D) => { x: number; y: number } | null) => void;
}

/** 供無頭測試環境使用之 Path2D Polyfill */
export class CanvasPath2DPolyfill {
  public ops: Array<{ op: string; args: unknown[] }> = [];
  moveTo(x: number, y: number) {
    this.ops.push({ op: 'moveTo', args: [x, y] });
  }
  lineTo(x: number, y: number) {
    this.ops.push({ op: 'lineTo', args: [x, y] });
  }
  arc(...args: unknown[]) {
    this.ops.push({ op: 'arc', args });
  }
  closePath() {
    this.ops.push({ op: 'closePath', args: [] });
  }
}

/** 計算多邊形面積 (Shoelace Formula) */
export function computePolygonArea(pts: Point2D[]): number {
  if (pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    sum += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(sum) / 2;
}

/** 計算多邊形包圍盒 */
export function computePolygonBBox(pts: Point2D[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/** 射線法判定點是否在多邊形內部 (Point-in-Polygon) */
export function isPointInPolygon(pt: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x,
      yi = poly[i].y;
    const xj = poly[j].x,
      yj = poly[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** 判定 inner 迴路是否完全被 outer 迴路包含 */
export function isLoopEnclosedBy(inner: ClosedSketchLoop, outer: ClosedSketchLoop): boolean {
  // 1. 包圍盒快速排除
  if (
    inner.bbox.minX < outer.bbox.minX - 1e-4 ||
    inner.bbox.maxX > outer.bbox.maxX + 1e-4 ||
    inner.bbox.minY < outer.bbox.minY - 1e-4 ||
    inner.bbox.maxY > outer.bbox.maxY + 1e-4
  ) {
    return false;
  }
  // 2. 面積比較：內環面積必小於外環
  if (inner.area >= outer.area) {
    return false;
  }
  // 3. 測試點採樣 (包含 center 與頂點)
  const testPts: Point2D[] = [];
  if (inner.center) {
    testPts.push(inner.center);
  }
  if (inner.points.length > 0) {
    testPts.push(inner.points[0]);
    testPts.push(inner.points[Math.floor(inner.points.length / 2)]);
  }

  for (const pt of testPts) {
    if (isPointInPolygon(pt, outer.points)) {
      return true;
    }
  }
  return false;
}

/** 提取草圖中所有封閉迴路並建立主從巢狀結構 (Find Closed Loops & Build Hierarchy) */
export function findClosedLoops(entities: Record<string, SketchEntity>): ClosedSketchLoop[] {
  const loops: ClosedSketchLoop[] = [];

  // 1. 獨立封閉圖元：圓形與直槽口
  for (const ent of Object.values(entities)) {
    if (ent.isConstruction) continue;
    if (ent.type === 'CIRCLE') {
      const c = ent as SketchCircleEntity;
      const pts: Point2D[] = [];
      const SAMPLES = 32;
      for (let i = 0; i < SAMPLES; i++) {
        const theta = (i * 2 * Math.PI) / SAMPLES;
        pts.push({
          x: c.center.x + c.radius * Math.cos(theta),
          y: c.center.y + c.radius * Math.sin(theta),
        });
      }
      loops.push({
        id: c.id,
        type: 'CIRCLE',
        entityIds: [c.id],
        points: pts,
        center: c.center,
        bbox: {
          minX: c.center.x - c.radius,
          minY: c.center.y - c.radius,
          maxX: c.center.x + c.radius,
          maxY: c.center.y + c.radius,
        },
        area: Math.PI * c.radius * c.radius,
        depth: 0,
        isHole: false,
        renderSubpath: (path, sketchToScreen) => {
          const SAMPLES = 48;
          let first = true;
          for (let i = 0; i <= SAMPLES; i++) {
            const ang = (i * 2 * Math.PI) / SAMPLES;
            const pt = {
              x: c.center.x + c.radius * Math.cos(ang),
              y: c.center.y + c.radius * Math.sin(ang),
            };
            const scr = sketchToScreen(pt);
            if (scr) {
              if (first) {
                path.moveTo(scr.x, scr.y);
                first = false;
              } else {
                path.lineTo(scr.x, scr.y);
              }
            }
          }
          path.closePath();
        },
      });
    } else if (ent.type === 'SLOT') {
      const s = ent as SketchSlotEntity;
      const pts: Point2D[] = [];
      const SAMPLES = 16;
      const ang = Math.atan2(s.center2.y - s.center1.y, s.center2.x - s.center1.x);
      const norm = ang + Math.PI / 2;
      for (let i = 0; i <= SAMPLES; i++) {
        const th = norm + (i * Math.PI) / SAMPLES;
        pts.push({
          x: s.center1.x + s.radius * Math.cos(th),
          y: s.center1.y + s.radius * Math.sin(th),
        });
      }
      for (let i = 0; i <= SAMPLES; i++) {
        const th = norm + Math.PI + (i * Math.PI) / SAMPLES;
        pts.push({
          x: s.center2.x + s.radius * Math.cos(th),
          y: s.center2.y + s.radius * Math.sin(th),
        });
      }
      const cMid = { x: (s.center1.x + s.center2.x) / 2, y: (s.center1.y + s.center2.y) / 2 };
      const d = Math.hypot(s.center2.x - s.center1.x, s.center2.y - s.center1.y);
      loops.push({
        id: s.id,
        type: 'SLOT',
        entityIds: [s.id],
        points: pts,
        center: cMid,
        bbox: computePolygonBBox(pts),
        area: 2 * s.radius * d + Math.PI * s.radius * s.radius,
        depth: 0,
        isHole: false,
        renderSubpath: (path, sketchToScreen) => {
          const c1Scr = sketchToScreen(s.center1);
          const c2Scr = sketchToScreen(s.center2);
          const rScr = sketchToScreen({ x: s.center1.x + s.radius, y: s.center1.y });
          if (c1Scr && c2Scr && rScr) {
            const rPx = Math.hypot(rScr.x - c1Scr.x, rScr.y - c1Scr.y);
            const aScr = Math.atan2(c2Scr.y - c1Scr.y, c2Scr.x - c1Scr.x);
            const nScr = aScr + Math.PI / 2;
            path.arc(c1Scr.x, c1Scr.y, rPx, nScr, nScr + Math.PI);
            path.arc(c2Scr.x, c2Scr.y, rPx, nScr + Math.PI, nScr);
            path.closePath();
          }
        },
      });
    }
  }

  // 2. 組合封閉輪廓：線段與圓弧 (Planar simple cycle tracing)
  interface SegmentCurve {
    id: string;
    start: Point2D;
    end: Point2D;
    points: Point2D[];
  }

  const curves: SegmentCurve[] = [];
  for (const ent of Object.values(entities)) {
    if (ent.isConstruction) continue;
    if (ent.type === 'LINE') {
      const l = ent as SketchLineEntity;
      curves.push({
        id: l.id,
        start: l.start,
        end: l.end,
        points: [l.start, l.end],
      });
    } else if (ent.type === 'ARC') {
      const a = ent as SketchArcEntity;
      const sp = arcStartPoint(a);
      const ep = arcEndPoint(a);
      const pts: Point2D[] = [];
      const SAMPLES = 24;
      const sweep =
        ((a.endAngle - a.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) ||
        2 * Math.PI;
      for (let i = 0; i <= SAMPLES; i++) {
        const theta = a.startAngle + (sweep * i) / SAMPLES;
        pts.push({
          x: a.center.x + a.radius * Math.cos(theta),
          y: a.center.y + a.radius * Math.sin(theta),
        });
      }
      curves.push({
        id: a.id,
        start: sp,
        end: ep,
        points: pts,
      });
    }
  }

  const TOLERANCE = 1e-3; // 1 微米 (1 μm = 0.001 mm) 嚴格校準收斂為與 CAD Worker 完全一致
  const isClose = (p1: Point2D, p2: Point2D) => Math.hypot(p1.x - p2.x, p1.y - p2.y) <= TOLERANCE;
  const used = new Set<string>();

  for (let i = 0; i < curves.length; i++) {
    if (used.has(curves[i].id)) continue;

    const loopPath: Point2D[] = [...curves[i].points];
    const loopIds = [curves[i].id];
    let currEnd = curves[i].end;
    const startPt = curves[i].start;
    let closed = false;

    for (let step = 0; step < curves.length; step++) {
      if (isClose(currEnd, startPt) && loopIds.length >= 2) {
        closed = true;
        break;
      }

      let foundNext = false;
      for (let j = 0; j < curves.length; j++) {
        const nextId = curves[j].id;
        if (loopIds.includes(nextId)) continue;

        if (isClose(currEnd, curves[j].start)) {
          for (let k = 1; k < curves[j].points.length; k++) {
            loopPath.push(curves[j].points[k]);
          }
          currEnd = curves[j].end;
          loopIds.push(nextId);
          foundNext = true;
          break;
        } else if (isClose(currEnd, curves[j].end)) {
          for (let k = curves[j].points.length - 2; k >= 0; k--) {
            loopPath.push(curves[j].points[k]);
          }
          currEnd = curves[j].start;
          loopIds.push(nextId);
          foundNext = true;
          break;
        }
      }

      if (!foundNext) break;
    }

    if (closed && isClose(currEnd, startPt)) {
      for (const id of loopIds) {
        used.add(id);
      }
      let sumX = 0,
        sumY = 0;
      for (const p of loopPath) {
        sumX += p.x;
        sumY += p.y;
      }
      const cPt = { x: sumX / loopPath.length, y: sumY / loopPath.length };
      loops.push({
        id: loopIds.join('-'),
        type: 'CURVE_CYCLE',
        entityIds: [...loopIds],
        points: loopPath,
        center: cPt,
        bbox: computePolygonBBox(loopPath),
        area: computePolygonArea(loopPath),
        depth: 0,
        isHole: false,
        renderSubpath: (path, sketchToScreen) => {
          let first = true;
          for (const p of loopPath) {
            const scr = sketchToScreen(p);
            if (scr) {
              if (first) {
                path.moveTo(scr.x, scr.y);
                first = false;
              } else {
                path.lineTo(scr.x, scr.y);
              }
            }
          }
          path.closePath();
        },
      });
    }
  }

  // 3. 計算各迴路包圍盒與點包含關係（Point-in-Polygon），判定主從巢狀結構與 Depth
  for (let i = 0; i < loops.length; i++) {
    let depth = 0;
    for (let j = 0; j < loops.length; j++) {
      if (i !== j && isLoopEnclosedBy(loops[i], loops[j])) {
        depth++;
      }
    }
    loops[i].depth = depth;
    loops[i].isHole = depth % 2 === 1;
  }

  return loops;
}

/** 構建複合 Path2D (Compound Path2D for Even-Odd Fill) */
export function buildCompoundContourPath(
  loops: ClosedSketchLoop[],
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null
): Path2D {
  const path =
    typeof Path2D !== 'undefined'
      ? new Path2D()
      : (new CanvasPath2DPolyfill() as unknown as Path2D);
  for (const loop of loops) {
    loop.renderSubpath(path, sketchToScreen);
  }
  return path;
}

/** 繪製封閉輪廓半透明著色 (SolidWorks Shaded Sketch Contours - Even-Odd 複合奇偶鏤空填充) */
export function drawShadedSketchContours(
  ctx: CanvasRenderingContext2D,
  entities: Record<string, SketchEntity>,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null,
  diagnosticReport: SketchDiagnosticReport
): { loops: ClosedSketchLoop[]; compoundPath: Path2D | null } {
  // 唯有在 openVertices.length === 0 且 selfIntersections.length === 0 時，才對封閉輪廓著淡藍色；一旦出現破口或自相交，底色立即消失
  if (
    diagnosticReport.openVertices.length > 0 ||
    diagnosticReport.selfIntersections.length > 0 ||
    diagnosticReport.overlappingSegments.length > 0
  ) {
    return { loops: [], compoundPath: null };
  }

  // 1. 提取所有封閉迴路並判定主從巢狀結構 (Loop Hierarchy)
  const loops = findClosedLoops(entities);
  if (loops.length === 0) {
    return { loops: [], compoundPath: null };
  }

  // 2. 構建單一 Compound Path2D
  const compoundPath = buildCompoundContourPath(loops, sketchToScreen);

  // 3. 使用 Canvas 2D 原生 'evenodd' 規則填充：外環著淡天藍色，內孔完全透明中空！
  ctx.save();
  ctx.fillStyle = 'rgba(59, 130, 246, 0.12)'; // SolidWorks 經典半透明天藍色
  ctx.fill(compoundPath, 'evenodd');
  ctx.restore();

  return { loops, compoundPath };
}

/** 繪製懸空開放端點琥珀色警示圓圈 (Amber Ring，附十字標記) */
export function drawOpenVertexWarning(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.save();
  // 1. 琥珀色半透明發光光暈
  ctx.beginPath();
  ctx.arc(x, y, 7.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(245, 158, 11, 0.25)';
  ctx.fill();

  // 2. 琥珀色發光外圈
  ctx.beginPath();
  ctx.arc(x, y, 7.5, 0, Math.PI * 2);
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 3. 內附精準十字標記 (Crosshair)
  ctx.beginPath();
  ctx.moveTo(x - 4, y);
  ctx.lineTo(x + 4, y);
  ctx.moveTo(x, y - 4);
  ctx.lineTo(x, y + 4);
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();
}

/** 繪製自相交異常紅色警示標記 */
export function drawSelfIntersectionWarning(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.save();
  // 1. 紅色半透明外圈光暈
  ctx.beginPath();
  ctx.arc(x, y, 6.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(239, 68, 68, 0.25)';
  ctx.fill();

  // 2. 紅色警示外圈
  ctx.beginPath();
  ctx.arc(x, y, 6.5, 0, Math.PI * 2);
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 3. 內附紅色 X 標記
  ctx.beginPath();
  ctx.moveTo(x - 3.5, y - 3.5);
  ctx.lineTo(x + 3.5, y + 3.5);
  ctx.moveTo(x + 3.5, y - 3.5);
  ctx.lineTo(x - 3.5, y + 3.5);
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.restore();
}
