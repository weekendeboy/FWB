/**
 * 草圖幾何繪製自動推論器 (Auto-Inference)
 * File: FreeWebCad/src/viewport/generators/autoInference.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
} from '../../types/sketch';
/**
 * 檢查角度是否落在逆時針 (CCW) 圓弧角度區間 [startAngle, endAngle] 內
 */
function isAngleBetweenCCW(angle: number, startAngle: number, endAngle: number): boolean {
  const normalize = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const a = normalize(angle);
  const s = normalize(startAngle);
  const e = normalize(endAngle);
  if (s <= e) {
    return a >= s && a <= e;
  }
  return a >= s || a <= e;
}

/**
 * 依據兩點向量夾角推論是否接近水平或垂直 (DEF-03, DEF-04)
 * @param p1 起點
 * @param p2 終點
 * @param thresholdDeg 角度容差閾值 (預設 5 度)
 * @returns 'HORIZONTAL' | 'VERTICAL' | null
 */
export function inferHorizontalOrVertical(
  p1: Point2D,
  p2: Point2D,
  thresholdDeg = 5
): 'HORIZONTAL' | 'VERTICAL' | null {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) {
    return null;
  }

  // 計算與水平軸之最小夾角 (取值區間 [0, π/2])
  const angleRad = Math.atan2(Math.abs(dy), Math.abs(dx));
  const thresholdRad = (thresholdDeg * Math.PI) / 180;

  // 接近水平軸 (偏差 <= 5°)
  if (angleRad <= thresholdRad) {
    return 'HORIZONTAL';
  }

  // 接近垂直軸 (偏差 <= 5°，即角度接近 π/2)
  if (Math.PI / 2 - angleRad <= thresholdRad) {
    return 'VERTICAL';
  }

  return null;
}

export interface TangentInferenceResult {
  targetEntityId: string;
  snappedPoint: Point2D;
  guideLine: { x1: number; y1: number; x2: number; y2: number };
}

/**
 * 繪製期相切 (TANGENT) 即時推論 (夾角容差 <= 5°)
 * 支援從圓/弧端點引出相切線，或從任意點引向圓/弧之切線
 */
export function inferTangentToCurve(
  p1: Point2D,
  p2: Point2D,
  entities: Record<string, SketchEntity>,
  thresholdDeg = 5
): TangentInferenceResult | null {
  const vx = p2.x - p1.x;
  const vy = p2.y - p1.y;
  const lenV = Math.hypot(vx, vy);
  if (lenV < 1e-4) return null;
  const thresholdRad = (thresholdDeg * Math.PI) / 180;

  for (const ent of Object.values(entities)) {
    if (ent.type === 'CIRCLE' || ent.type === 'ARC') {
      const c = ent as SketchCircleEntity | SketchArcEntity;
      const center = c.center;
      const radius = c.radius;
      const distFromCenter = Math.hypot(p1.x - center.x, p1.y - center.y);

      // Case 1: 起點 p1 在圓或弧上 (例如從圓弧端點起畫)
      if (Math.abs(distFromCenter - radius) <= 1e-2) {
        if (ent.type === 'ARC') {
          const a = ent as SketchArcEntity;
          const startAngle = a.startAngle;
          const endAngle = a.endAngle;
          const angP1 = Math.atan2(p1.y - center.y, p1.x - center.x);
          if (!isAngleBetweenCCW(angP1, startAngle, endAngle) &&
              Math.hypot(p1.x - (center.x + radius * Math.cos(startAngle)), p1.y - (center.y + radius * Math.sin(startAngle))) > 1e-2 &&
              Math.hypot(p1.x - (center.x + radius * Math.cos(endAngle)), p1.y - (center.y + radius * Math.sin(endAngle))) > 1e-2) {
            continue;
          }
        }

        // 切線方向與半徑向量正交
        const rx = (p1.x - center.x) / radius;
        const ry = (p1.y - center.y) / radius;
        const t1 = { x: -ry, y: rx };
        const t2 = { x: ry, y: -rx };

        const dot1 = (vx * t1.x + vy * t1.y) / lenV;
        const dot2 = (vx * t2.x + vy * t2.y) / lenV;
        const maxDot = Math.max(dot1, dot2);
        const bestT = dot1 >= dot2 ? t1 : t2;

        if (maxDot >= Math.cos(thresholdRad)) {
          const snapped = {
            x: p1.x + bestT.x * lenV,
            y: p1.y + bestT.y * lenV,
          };
          return {
            targetEntityId: ent.id,
            snappedPoint: snapped,
            guideLine: {
              x1: p1.x - bestT.x * 5000,
              y1: p1.y - bestT.y * 5000,
              x2: p1.x + bestT.x * 5000,
              y2: p1.y + bestT.y * 5000,
            },
          };
        }
      }

      // Case 2: p1 在圓外，尋求過 p1 的外切線（僅在線段接近切點且夾角 <= 2.5° 時才推論，避免短斜線誤觸發）
      if (distFromCenter > radius + 1e-4) {
        const tangentDist = Math.sqrt(Math.max(0, distFromCenter * distFromCenter - radius * radius));
        if (lenV >= tangentDist * 0.65 && lenV <= tangentDist * 1.5) {
          const phi = Math.atan2(center.y - p1.y, center.x - p1.x);
          const alpha = Math.asin(Math.min(1, Math.max(-1, radius / distFromCenter)));
          const tangAngles = [phi + alpha, phi - alpha];
          const extCosThreshold = Math.cos(Math.min(thresholdRad, (2.5 * Math.PI) / 180));

          for (const tangAng of tangAngles) {
            const tx = Math.cos(tangAng);
            const ty = Math.sin(tangAng);
            const dot = (vx * tx + vy * ty) / lenV;
            if (dot >= extCosThreshold) {
              const snapped = {
                x: p1.x + tx * lenV,
                y: p1.y + ty * lenV,
              };
              return {
                targetEntityId: ent.id,
                snappedPoint: snapped,
                guideLine: {
                  x1: p1.x - tx * 5000,
                  y1: p1.y - ty * 5000,
                  x2: p1.x + tx * 5000,
                  y2: p1.y + ty * 5000,
                },
              };
            }
          }
        }
      }
    }
  }

  return null;
}

export interface PerpendicularInferenceResult {
  targetEntityId: string;
  snappedPoint: Point2D;
  guideLine: { x1: number; y1: number; x2: number; y2: number };
}

/**
 * 繪製期垂直 (PERPENDICULAR) 即時推論 (夾角容差 <= 5°)
 */
export function inferPerpendicularToLine(
  p1: Point2D,
  p2: Point2D,
  entities: Record<string, SketchEntity>,
  thresholdDeg = 5
): PerpendicularInferenceResult | null {
  const vx = p2.x - p1.x;
  const vy = p2.y - p1.y;
  const lenV = Math.hypot(vx, vy);
  if (lenV < 1e-4) return null;
  const sinThreshold = Math.sin((thresholdDeg * Math.PI) / 180);

  for (const ent of Object.values(entities)) {
    if (ent.type === 'LINE') {
      const l = ent as SketchLineEntity;
      const ux = l.end.x - l.start.x;
      const uy = l.end.y - l.start.y;
      const lenU = Math.hypot(ux, uy);
      if (lenU < 1e-4) continue;

      const dot = Math.abs(vx * ux + vy * uy) / (lenV * lenU);
      if (dot <= sinThreshold) {
        // 求線段法向量並對齊 v 方向
        let nx = -uy / lenU;
        let ny = ux / lenU;
        if (vx * nx + vy * ny < 0) {
          nx = -nx;
          ny = -ny;
        }

        const snapped = {
          x: p1.x + nx * lenV,
          y: p1.y + ny * lenV,
        };
        return {
          targetEntityId: ent.id,
          snappedPoint: snapped,
          guideLine: {
            x1: p1.x - nx * 5000,
            y1: p1.y - ny * 5000,
            x2: p1.x + nx * 5000,
            y2: p1.y + ny * 5000,
          },
        };
      }
    }
  }

  return null;
}

export interface ParallelInferenceResult {
  targetEntityId: string;
  snappedPoint: Point2D;
  guideLine: { x1: number; y1: number; x2: number; y2: number };
}

/**
 * 繪製期平行 (PARALLEL) 即時推論 (夾角容差 <= 5°)
 */
export function inferParallelToLine(
  p1: Point2D,
  p2: Point2D,
  entities: Record<string, SketchEntity>,
  thresholdDeg = 5
): ParallelInferenceResult | null {
  const vx = p2.x - p1.x;
  const vy = p2.y - p1.y;
  const lenV = Math.hypot(vx, vy);
  if (lenV < 1e-4) return null;
  const cosThreshold = Math.cos((thresholdDeg * Math.PI) / 180);

  for (const ent of Object.values(entities)) {
    if (ent.type === 'LINE') {
      const l = ent as SketchLineEntity;
      const ux = l.end.x - l.start.x;
      const uy = l.end.y - l.start.y;
      const lenU = Math.hypot(ux, uy);
      if (lenU < 1e-4) continue;

      const dotVal = (vx * ux + vy * uy) / (lenV * lenU);
      if (Math.abs(dotVal) >= cosThreshold) {
        let dx = ux / lenU;
        let dy = uy / lenU;
        if (dotVal < 0) {
          dx = -dx;
          dy = -dy;
        }

        const snapped = {
          x: p1.x + dx * lenV,
          y: p1.y + dy * lenV,
        };
        return {
          targetEntityId: ent.id,
          snappedPoint: snapped,
          guideLine: {
            x1: p1.x - dx * 5000,
            y1: p1.y - dy * 5000,
            x2: p1.x + dx * 5000,
            y2: p1.y + dy * 5000,
          },
        };
      }
    }
  }

  return null;
}
