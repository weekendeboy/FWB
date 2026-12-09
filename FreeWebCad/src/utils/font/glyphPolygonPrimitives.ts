import type {
  Point2D,
  SketchLineEntity,
  SketchConstraint,
} from '../../types/sketch';

export interface FontGlyphDefinition {
  advanceWidth: number;
  contours: Point2D[][]; // 外框為 CCW (signedArea > 0)，孔洞為 CW (signedArea < 0)
}

export interface ParsedTrueTypeFont {
  fontFamily: string;
  unitsPerEm: number;
  ascender: number;
  descender: number;
  cmap: Map<number, number>;
  glyphs: Map<number, FontGlyphDefinition>;
  glyphWidths: number[];
}

export interface TextCharacterPose {
  char: string;
  charIndex: number;
  baselineCenter: Point2D;
  tangentAngleRad: number;
  loopCount: number;
}

export interface GenerateSketchTextResult {
  entities: SketchLineEntity[];
  constraints: SketchConstraint[];
  contours: Point2D[][];
  characterPoses: TextCharacterPose[];
  totalWidth: number;
}

// ============================================================================
// 多邊形面積與幾何輔助函式
// ============================================================================

export function computeSignedArea(pts: Point2D[]): number {
  if (pts.length < 3) return 0;
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

export function ensureWinding(pts: Point2D[], ccw: boolean): Point2D[] {
  const area = computeSignedArea(pts);
  if ((ccw && area < 0) || (!ccw && area > 0)) {
    return [...pts].reverse();
  }
  return pts.map((p) => ({ x: p.x, y: p.y }));
}

export function sanitizeClosedPolygon(pts: Point2D[], minSegLen = 1e-4): Point2D[] {
  const cleaned: Point2D[] = [];
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (cleaned.length > 0) {
      const prev = cleaned[cleaned.length - 1];
      if (Math.hypot(p.x - prev.x, p.y - prev.y) < minSegLen) continue;
    }
    cleaned.push({ x: p.x, y: p.y });
  }
  while (cleaned.length >= 2) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) < minSegLen) {
      cleaned.pop();
    } else {
      break;
    }
  }
  return cleaned;
}

export function makeRect(x: number, y: number, w: number, h: number, ccw = true): Point2D[] {
  const pts: Point2D[] = [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
  return ensureWinding(pts, ccw);
}

export function makeEllipsePoly(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  segments = 16,
  ccw = true,
  startAng = 0,
  endAng = Math.PI * 2
): Point2D[] {
  const pts: Point2D[] = [];
  const full = Math.abs(endAng - startAng - Math.PI * 2) < 1e-6;
  const count = full ? segments : segments + 1;
  for (let i = 0; i < count; i++) {
    const t = startAng + ((endAng - startAng) * i) / segments;
    pts.push({
      x: cx + rx * Math.cos(t),
      y: cy + ry * Math.sin(t),
    });
  }
  return ensureWinding(pts, ccw);
}

export function makeStadiumRect(
  x0: number,
  y0: number,
  w: number,
  h: number,
  r: number,
  ccw = true,
  arcSegs = 4
): Point2D[] {
  const rr = Math.min(r, w * 0.48, h * 0.48);
  const pts: Point2D[] = [];
  const addArc = (cx: number, cy: number, a0: number, a1: number) => {
    for (let i = 0; i <= arcSegs; i++) {
      const a = a0 + ((a1 - a0) * i) / arcSegs;
      pts.push({ x: cx + rr * Math.cos(a), y: cy + rr * Math.sin(a) });
    }
  };
  // CCW 四角弧
  addArc(x0 + w - rr, y0 + rr, -Math.PI / 2, 0);
  addArc(x0 + w - rr, y0 + h - rr, 0, Math.PI / 2);
  addArc(x0 + rr, y0 + h - rr, Math.PI / 2, Math.PI);
  addArc(x0 + rr, y0 + rr, Math.PI, Math.PI * 1.5);
  return ensureWinding(sanitizeClosedPolygon(pts, 1e-4), ccw);
}

export function makeHollowEllipseGlyph(
  advanceWidth: number,
  cx: number,
  cy: number,
  rxOut: number,
  ryOut: number,
  rxIn: number,
  ryIn: number,
  segments = 16
): FontGlyphDefinition {
  return {
    advanceWidth,
    contours: [
      makeEllipsePoly(cx, cy, rxOut, ryOut, segments, true),
      makeEllipsePoly(cx, cy, rxIn, ryIn, segments, false),
    ],
  };
}

export function makeOpenArcBand(
  cx: number,
  cy: number,
  rxOut: number,
  ryOut: number,
  rxIn: number,
  ryIn: number,
  startDeg: number,
  endDeg: number,
  segments = 14
): Point2D[] {
  const a0 = (startDeg * Math.PI) / 180;
  const a1 = (endDeg * Math.PI) / 180;
  const pts: Point2D[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = a0 + ((a1 - a0) * i) / segments;
    pts.push({ x: cx + rxOut * Math.cos(a), y: cy + ryOut * Math.sin(a) });
  }
  for (let i = segments; i >= 0; i--) {
    const a = a0 + ((a1 - a0) * i) / segments;
    pts.push({ x: cx + rxIn * Math.cos(a), y: cy + ryIn * Math.sin(a) });
  }
  return ensureWinding(sanitizeClosedPolygon(pts, 1e-4), true);
}

export function glyphFromPolys(
  advanceWidth: number,
  ...polys: Array<{ pts: Point2D[]; ccw?: boolean }>
): FontGlyphDefinition {
  return {
    advanceWidth,
    contours: polys.map((p) => ensureWinding(sanitizeClosedPolygon(p.pts, 1e-4), p.ccw ?? true)),
  };
}

// ============================================================================
