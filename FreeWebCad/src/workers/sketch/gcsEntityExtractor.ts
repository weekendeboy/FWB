/**
 * PlaneGCS 約束求解後前端圖元數值回填器 (gcsEntityExtractor)
 * File: FreeWebCad/src/workers/sketch/gcsEntityExtractor.ts
 */

import type {
  SketchEntity,
  Point2D,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchBSplineEntity,
} from '../../types/sketch';
import type { GcsSystem } from '@salusoft89/planegcs';

export function extractUpdatedEntities(
  sys: GcsSystem,
  entityParams: Map<string, Record<string, number>>,
  originalEntities: Record<string, SketchEntity>
): Record<string, SketchEntity> {
    const updated: Record<string, SketchEntity> = {};

    for (const [id, entity] of Object.entries(originalEntities)) {
      const params = entityParams.get(id);
      if (!params) {
        updated[id] = entity;
        continue;
      }

      switch (entity.type) {
        case 'POINT': {
          updated[id] = {
            ...entity,
            position: {
              x: sys.get_p_param(params.x),
              y: sys.get_p_param(params.y),
            },
          };
          break;
        }

        case 'LINE': {
          updated[id] = {
            ...entity,
            start: {
              x: sys.get_p_param(params.startX),
              y: sys.get_p_param(params.startY),
            },
            end: {
              x: sys.get_p_param(params.endX),
              y: sys.get_p_param(params.endY),
            },
          };
          break;
        }

        case 'CIRCLE': {
          updated[id] = {
            ...entity,
            center: {
              x: sys.get_p_param(params.centerX),
              y: sys.get_p_param(params.centerY),
            },
            radius: Math.abs(sys.get_p_param(params.radius)),
          };
          break;
        }

        case 'ARC': {
          updated[id] = {
            ...entity,
            center: {
              x: sys.get_p_param(params.centerX),
              y: sys.get_p_param(params.centerY),
            },
            radius: Math.abs(sys.get_p_param(params.radius)),
            startAngle: sys.get_p_param(params.startAngle),
            endAngle: sys.get_p_param(params.endAngle),
          };
          break;
        }

        case 'SLOT': {
          updated[id] = {
            ...entity,
            center1: {
              x: sys.get_p_param(params.c1x),
              y: sys.get_p_param(params.c1y),
            },
            center2: {
              x: sys.get_p_param(params.c2x),
              y: sys.get_p_param(params.c2y),
            },
            radius: Math.abs(sys.get_p_param(params.radius)),
          };
          break;
        }

        case 'ELLIPSE': {
          const cx = sys.get_p_param(params.centerX);
          const cy = sys.get_p_param(params.centerY);
          const f1x = sys.get_p_param(params.focus1X);
          const f1y = sys.get_p_param(params.focus1Y);
          const b = Math.abs(sys.get_p_param(params.radmin));

          const dfx = f1x - cx;
          const dfy = f1y - cy;
          const c = Math.hypot(dfx, dfy);
          let a: number;
          let rotation: number;

          if (params.major1X !== undefined && params.major1Y !== undefined) {
            const m1x = sys.get_p_param(params.major1X);
            const m1y = sys.get_p_param(params.major1Y);
            a = Math.hypot(m1x - cx, m1y - cy);
            rotation = a > 1e-6 ? Math.atan2(m1y - cy, m1x - cx) : (c > 1e-6 ? Math.atan2(dfy, dfx) : ((entity as SketchEllipseEntity).rotation ?? 0));
          } else {
            a = Math.sqrt(c * c + b * b);
            rotation = c > 1e-6 ? Math.atan2(dfy, dfx) : ((entity as SketchEllipseEntity).rotation ?? 0);
          }

          updated[id] = {
            ...entity,
            center: { x: cx, y: cy },
            majorRadius: a,
            minorRadius: b,
            rotation,
          };
          break;
        }

        case 'ARC_OF_ELLIPSE': {
          const cx = sys.get_p_param(params.centerX);
          const cy = sys.get_p_param(params.centerY);
          const f1x = sys.get_p_param(params.focus1X);
          const f1y = sys.get_p_param(params.focus1Y);
          const b = Math.abs(sys.get_p_param(params.radmin));

          const dfx = f1x - cx;
          const dfy = f1y - cy;
          const c = Math.hypot(dfx, dfy);
          const a = Math.sqrt(c * c + b * b);
          const rotation = c > 1e-6 ? Math.atan2(dfy, dfx) : ((entity as SketchArcOfEllipseEntity).rotation ?? 0);
          const startAngle = sys.get_p_param(params.startAngle);
          const endAngle = sys.get_p_param(params.endAngle);

          updated[id] = {
            ...entity,
            center: { x: cx, y: cy },
            majorRadius: a,
            minorRadius: b,
            rotation,
            startAngle,
            endAngle,
          };
          break;
        }

        case 'HYPERBOLA': {
          const cx = sys.get_p_param(params.centerX);
          const cy = sys.get_p_param(params.centerY);
          const f1x = sys.get_p_param(params.focus1X);
          const f1y = sys.get_p_param(params.focus1Y);
          const b = Math.abs(sys.get_p_param(params.radmin));

          const dfx = f1x - cx;
          const dfy = f1y - cy;
          const c = Math.hypot(dfx, dfy);
          const a = Math.sqrt(Math.max(0, c * c - b * b));
          const rotation = c > 1e-6 ? Math.atan2(dfy, dfx) : ((entity as SketchHyperbolaEntity).rotation ?? 0);

          updated[id] = {
            ...entity,
            center: { x: cx, y: cy },
            majorRadius: a,
            minorRadius: b,
            rotation,
          };
          break;
        }

        case 'ARC_OF_HYPERBOLA': {
          const cx = sys.get_p_param(params.centerX);
          const cy = sys.get_p_param(params.centerY);
          const f1x = sys.get_p_param(params.focus1X);
          const f1y = sys.get_p_param(params.focus1Y);
          const b = Math.abs(sys.get_p_param(params.radmin));

          const dfx = f1x - cx;
          const dfy = f1y - cy;
          const c = Math.hypot(dfx, dfy);
          const a = Math.sqrt(Math.max(0, c * c - b * b));
          const rotation = c > 1e-6 ? Math.atan2(dfy, dfx) : ((entity as SketchArcOfHyperbolaEntity).rotation ?? 0);
          const startParam = sys.get_p_param(params.startAngle);
          const endParam = sys.get_p_param(params.endAngle);

          updated[id] = {
            ...entity,
            center: { x: cx, y: cy },
            majorRadius: a,
            minorRadius: b,
            rotation,
            startParam,
            endParam,
          };
          break;
        }

        case 'PARABOLA': {
          const vx = sys.get_p_param(params.vertexX);
          const vy = sys.get_p_param(params.vertexY);
          const f1x = sys.get_p_param(params.focus1X);
          const f1y = sys.get_p_param(params.focus1Y);

          const dfx = f1x - vx;
          const dfy = f1y - vy;
          const focalLength = Math.hypot(dfx, dfy);
          const rotation = focalLength > 1e-6 ? Math.atan2(dfy, dfx) : ((entity as SketchParabolaEntity).rotation ?? 0);

          updated[id] = {
            ...entity,
            vertex: { x: vx, y: vy },
            focalLength,
            rotation,
          };
          break;
        }

        case 'ARC_OF_PARABOLA': {
          const vx = sys.get_p_param(params.vertexX);
          const vy = sys.get_p_param(params.vertexY);
          const f1x = sys.get_p_param(params.focus1X);
          const f1y = sys.get_p_param(params.focus1Y);

          const dfx = f1x - vx;
          const dfy = f1y - vy;
          const focalLength = Math.hypot(dfx, dfy);
          const rotation = focalLength > 1e-6 ? Math.atan2(dfy, dfx) : ((entity as SketchArcOfParabolaEntity).rotation ?? 0);
          const startParam = sys.get_p_param(params.startAngle);
          const endParam = sys.get_p_param(params.endAngle);

          updated[id] = {
            ...entity,
            vertex: { x: vx, y: vy },
            focalLength,
            rotation,
            startParam,
            endParam,
          };
          break;
        }

        case 'BSPLINE': {
          const bs = entity as SketchBSplineEntity;
          const updatedPoles = bs.poles.map((_pole: Point2D, i: number) => ({
            x: sys.get_p_param(params[`pole_${i}_x`]),
            y: sys.get_p_param(params[`pole_${i}_y`]),
          }));

          updated[id] = {
            ...entity,
            poles: updatedPoles,
          };
          break;
        }
      }
    }

    return updated;
  }
