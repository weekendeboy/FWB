/**
 * PlaneGCS WASM 圖元轉換與封裝映射器 (GCSWrapper / GCSMapper)
 * File: FreeWebCad/src/workers/sketch/gcsWrapper.ts
 *
 * 職責：
 * 1. 為草圖所有圖元（點、線、圓、圓弧、槽口、橢圓、橢圓弧、雙曲線、雙曲弧、拋物線、拋物弧、B-Spline）
 *    於 @salusoft89/planegcs 求解系統中分配連續記憶體參數指標 (double*)。
 * 2. 封裝與建立各圖元對應之 PlaneGCS 幾何實例 (Point, Line, Circle, Arc, Ellipse, Hyperbola,
 *    Parabola, ArcOfEllipse, ArcOfHyperbola, ArcOfParabola, BSpline)。
 * 3. 雙向座標映射：
 *    - Push: 將前端幾何參數轉換並載入至 PlaneGCS 內部模型。
 *    - Pull: 求解收斂後，精確提取數值解並回填更新前端資料結構 (Center, Radii, Rotation, Angles, Poles)。
 * 4. 100% RAII 管理所有於 Emscripten 堆積分配之 GCS 幾何物件與向量 (IntVector / DoubleVector)，杜絕 WASM 記憶體洩漏。
 */

import type {
  GcsSystem,
  ModuleStatic,
} from '@salusoft89/planegcs';
import type {
  Line as GcsLine,
  Circle as GcsCircle,
  Arc as GcsArc,
  Ellipse as GcsEllipse,
  Hyperbola as GcsHyperbola,
  Parabola as GcsParabola,
  ArcOfEllipse as GcsArcOfEllipse,
  ArcOfHyperbola as GcsArcOfHyperbola,
  ArcOfParabola as GcsArcOfParabola,
  BSpline as GcsBSpline,
} from '@salusoft89/planegcs/dist/planegcs_dist/gcs_system.js';
import {
  SketchEntity,
  SketchPointEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchBSplineEntity,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';


export interface GcsEntityRegistrationHost {
  readonly sys: GcsSystem;
  readonly mod?: ModuleStatic;
  readonly entityParams: Map<string, Record<string, number>>;
  readonly lineGeometries: Map<string, GcsLine>;
  readonly circleGeometries: Map<string, GcsCircle>;
  readonly arcGeometries: Map<string, GcsArc>;
  readonly ellipseGeometries: Map<string, GcsEllipse>;
  readonly arcOfEllipseGeometries: Map<string, GcsArcOfEllipse>;
  readonly hyperbolaGeometries: Map<string, GcsHyperbola>;
  readonly arcOfHyperbolaGeometries: Map<string, GcsArcOfHyperbola>;
  readonly parabolaGeometries: Map<string, GcsParabola>;
  readonly arcOfParabolaGeometries: Map<string, GcsArcOfParabola>;
  readonly bsplineGeometries: Map<string, GcsBSpline>;
  readonly allocatedGeometries: Array<{ delete: () => void }>;
  readonly allocatedVectors: Array<{ delete: () => void }>;
  makeLineGeom(p1x: number, p1y: number, p2x: number, p2y: number): GcsLine;
  makeCircleGeom(cx: number, cy: number, radiusParam: number): GcsCircle;
  makeArcGeom(cx: number, cy: number, sx: number, sy: number, ex: number, ey: number, radiusParam: number, startAngParam: number, endAngParam: number): GcsArc;
}

export function registerEntitiesToGcs(
  host: GcsEntityRegistrationHost,
  entities: Record<string, SketchEntity>
): void {
    for (const [id, entity] of Object.entries(entities)) {
      switch (entity.type) {
        case 'POINT': {
          const pt = entity as SketchPointEntity;
          const x = host.sys.push_p_param(pt.position.x, false);
          const y = host.sys.push_p_param(pt.position.y, false);
          host.entityParams.set(id, { x, y });
          break;
        }

        case 'LINE': {
          const line = entity as SketchLineEntity;
          const startX = host.sys.push_p_param(line.start.x, false);
          const startY = host.sys.push_p_param(line.start.y, false);
          const endX = host.sys.push_p_param(line.end.x, false);
          const endY = host.sys.push_p_param(line.end.y, false);
          host.entityParams.set(id, { startX, startY, endX, endY });
          host.lineGeometries.set(id, host.makeLineGeom(startX, startY, endX, endY));
          break;
        }

        case 'CIRCLE': {
          const circle = entity as SketchCircleEntity;
          const centerX = host.sys.push_p_param(circle.center.x, false);
          const centerY = host.sys.push_p_param(circle.center.y, false);
          const radius = host.sys.push_p_param(circle.radius, false);
          host.entityParams.set(id, { centerX, centerY, radius });
          host.circleGeometries.set(id, host.makeCircleGeom(centerX, centerY, radius));
          break;
        }

        case 'ARC': {
          const arc = entity as SketchArcEntity;
          const centerX = host.sys.push_p_param(arc.center.x, false);
          const centerY = host.sys.push_p_param(arc.center.y, false);
          const radius = host.sys.push_p_param(arc.radius, false);
          const startAngle = host.sys.push_p_param(arc.startAngle, false);
          const endAngle = host.sys.push_p_param(arc.endAngle, false);

          const sp = arcStartPoint(arc);
          const ep = arcEndPoint(arc);
          const startX = host.sys.push_p_param(sp.x, false);
          const startY = host.sys.push_p_param(sp.y, false);
          const endX = host.sys.push_p_param(ep.x, false);
          const endY = host.sys.push_p_param(ep.y, false);

          host.entityParams.set(id, {
            centerX,
            centerY,
            radius,
            startAngle,
            endAngle,
            startX,
            startY,
            endX,
            endY,
          });

          const arcGeom = host.makeArcGeom(
            centerX,
            centerY,
            startX,
            startY,
            endX,
            endY,
            startAngle,
            endAngle,
            radius
          );
          host.sys.add_constraint_arc_rules(arcGeom, 0, true, 1.0);
          host.arcGeometries.set(id, arcGeom);
          break;
        }

        case 'SLOT': {
          const slot = entity as SketchSlotEntity;
          const c1x = host.sys.push_p_param(slot.center1.x, false);
          const c1y = host.sys.push_p_param(slot.center1.y, false);
          const c2x = host.sys.push_p_param(slot.center2.x, false);
          const c2y = host.sys.push_p_param(slot.center2.y, false);
          const radius = host.sys.push_p_param(slot.radius, false);
          host.entityParams.set(id, { c1x, c1y, c2x, c2y, radius });
          host.lineGeometries.set(id, host.makeLineGeom(c1x, c1y, c2x, c2y));
          break;
        }

        case 'ELLIPSE': {
          const el = entity as SketchEllipseEntity;
          const cx = host.sys.push_p_param(el.center.x, false);
          const cy = host.sys.push_p_param(el.center.y, false);

          const a = Math.max(1e-4, el.majorRadius);
          const b = Math.max(1e-4, el.minorRadius);
          const rot = el.rotation ?? 0;
          const c = Math.sqrt(Math.max(0, a * a - b * b));

          const f1xVal = el.center.x + c * Math.cos(rot);
          const f1yVal = el.center.y + c * Math.sin(rot);
          const f1x = host.sys.push_p_param(f1xVal, false);
          const f1y = host.sys.push_p_param(f1yVal, false);
          const radmin = host.sys.push_p_param(b, false);

          const elGeom = host.sys.make_ellipse(cx, cy, f1x, f1y, radmin);
          host.allocatedGeometries.push(elGeom);
          host.ellipseGeometries.set(id, elGeom);

          // 綁定長軸兩端頂點內部對齊約束 (Internal Alignment: Major Diameter)
          const cosRot = Math.cos(rot);
          const sinRot = Math.sin(rot);
          const v1xVal = el.center.x + a * cosRot;
          const v1yVal = el.center.y + a * sinRot;
          const v2xVal = el.center.x - a * cosRot;
          const v2yVal = el.center.y - a * sinRot;

          const major1X = host.sys.push_p_param(v1xVal, false);
          const major1Y = host.sys.push_p_param(v1yVal, false);
          const major2X = host.sys.push_p_param(v2xVal, false);
          const major2Y = host.sys.push_p_param(v2yVal, false);

          const ptMaj1 = host.sys.make_point(major1X, major1Y);
          const ptMaj2 = host.sys.make_point(major2X, major2Y);
          host.allocatedGeometries.push(ptMaj1, ptMaj2);

          host.sys.add_constraint_internal_alignment_ellipse_major_diameter(
            elGeom,
            ptMaj2,
            ptMaj1,
            0,
            true,
            1.0
          );

          host.entityParams.set(id, {
            centerX: cx,
            centerY: cy,
            focus1X: f1x,
            focus1Y: f1y,
            radmin,
            major1X,
            major1Y,
            major2X,
            major2Y,
          });
          break;
        }

        case 'ARC_OF_ELLIPSE': {
          const ael = entity as SketchArcOfEllipseEntity;
          const cx = host.sys.push_p_param(ael.center.x, false);
          const cy = host.sys.push_p_param(ael.center.y, false);

          const a = Math.max(1e-4, ael.majorRadius);
          const b = Math.max(1e-4, ael.minorRadius);
          const rot = ael.rotation ?? 0;
          const c = Math.sqrt(Math.max(0, a * a - b * b));

          const f1xVal = ael.center.x + c * Math.cos(rot);
          const f1yVal = ael.center.y + c * Math.sin(rot);
          const f1x = host.sys.push_p_param(f1xVal, false);
          const f1y = host.sys.push_p_param(f1yVal, false);
          const radmin = host.sys.push_p_param(b, false);

          const sa = ael.startAngle;
          const ea = ael.endAngle;
          const startAngle = host.sys.push_p_param(sa, false);
          const endAngle = host.sys.push_p_param(ea, false);

          // 局部坐標起點與終點經旋轉變換
          const cosRot = Math.cos(rot);
          const sinRot = Math.sin(rot);
          const spLocalX = a * Math.cos(sa);
          const spLocalY = b * Math.sin(sa);
          const epLocalX = a * Math.cos(ea);
          const epLocalY = b * Math.sin(ea);

          const spWorldX = ael.center.x + spLocalX * cosRot - spLocalY * sinRot;
          const spWorldY = ael.center.y + spLocalX * sinRot + spLocalY * cosRot;
          const epWorldX = ael.center.x + epLocalX * cosRot - epLocalY * sinRot;
          const epWorldY = ael.center.y + epLocalX * sinRot + epLocalY * cosRot;

          const startX = host.sys.push_p_param(spWorldX, false);
          const startY = host.sys.push_p_param(spWorldY, false);
          const endX = host.sys.push_p_param(epWorldX, false);
          const endY = host.sys.push_p_param(epWorldY, false);

          host.entityParams.set(id, {
            centerX: cx,
            centerY: cy,
            focus1X: f1x,
            focus1Y: f1y,
            radmin,
            startAngle,
            endAngle,
            startX,
            startY,
            endX,
            endY,
          });

          const aelGeom = host.sys.make_arc_of_ellipse(
            cx,
            cy,
            f1x,
            f1y,
            startX,
            startY,
            endX,
            endY,
            startAngle,
            endAngle,
            radmin
          );
          host.allocatedGeometries.push(aelGeom);
          host.sys.add_constraint_arc_of_ellipse_rules(aelGeom, 0, true, 1.0);
          host.arcOfEllipseGeometries.set(id, aelGeom);
          break;
        }

        case 'HYPERBOLA': {
          const hyp = entity as SketchHyperbolaEntity;
          const cx = host.sys.push_p_param(hyp.center.x, false);
          const cy = host.sys.push_p_param(hyp.center.y, false);

          const a = Math.max(1e-4, hyp.majorRadius);
          const b = Math.max(1e-4, hyp.minorRadius);
          const rot = hyp.rotation ?? 0;
          const c = Math.sqrt(a * a + b * b);

          const f1xVal = hyp.center.x + c * Math.cos(rot);
          const f1yVal = hyp.center.y + c * Math.sin(rot);
          const f1x = host.sys.push_p_param(f1xVal, false);
          const f1y = host.sys.push_p_param(f1yVal, false);
          const radmin = host.sys.push_p_param(b, false);

          host.entityParams.set(id, {
            centerX: cx,
            centerY: cy,
            focus1X: f1x,
            focus1Y: f1y,
            radmin,
          });

          const hypGeom = host.sys.make_hyperbola(cx, cy, f1x, f1y, radmin);
          host.allocatedGeometries.push(hypGeom);
          host.hyperbolaGeometries.set(id, hypGeom);
          break;
        }

        case 'ARC_OF_HYPERBOLA': {
          const ah = entity as SketchArcOfHyperbolaEntity;
          const cx = host.sys.push_p_param(ah.center.x, false);
          const cy = host.sys.push_p_param(ah.center.y, false);

          const a = Math.max(1e-4, ah.majorRadius);
          const b = Math.max(1e-4, ah.minorRadius);
          const rot = ah.rotation ?? 0;
          const c = Math.sqrt(a * a + b * b);

          const f1xVal = ah.center.x + c * Math.cos(rot);
          const f1yVal = ah.center.y + c * Math.sin(rot);
          const f1x = host.sys.push_p_param(f1xVal, false);
          const f1y = host.sys.push_p_param(f1yVal, false);
          const radmin = host.sys.push_p_param(b, false);

          const startParam = host.sys.push_p_param(ah.startParam, false);
          const endParam = host.sys.push_p_param(ah.endParam, false);

          const cosRot = Math.cos(rot);
          const sinRot = Math.sin(rot);
          const spLocalX = a * Math.cosh(ah.startParam);
          const spLocalY = b * Math.sinh(ah.startParam);
          const epLocalX = a * Math.cosh(ah.endParam);
          const epLocalY = b * Math.sinh(ah.endParam);

          const startX = host.sys.push_p_param(ah.center.x + spLocalX * cosRot - spLocalY * sinRot, false);
          const startY = host.sys.push_p_param(ah.center.y + spLocalX * sinRot + spLocalY * cosRot, false);
          const endX = host.sys.push_p_param(ah.center.x + epLocalX * cosRot - epLocalY * sinRot, false);
          const endY = host.sys.push_p_param(ah.center.y + epLocalX * sinRot + epLocalY * cosRot, false);

          host.entityParams.set(id, {
            centerX: cx,
            centerY: cy,
            focus1X: f1x,
            focus1Y: f1y,
            radmin,
            startAngle: startParam,
            endAngle: endParam,
            startX,
            startY,
            endX,
            endY,
          });

          const ahGeom = host.sys.make_arc_of_hyperbola(
            cx,
            cy,
            f1x,
            f1y,
            startX,
            startY,
            endX,
            endY,
            startParam,
            endParam,
            radmin
          );
          host.allocatedGeometries.push(ahGeom);
          host.sys.add_constraint_arc_of_hyperbola_rules(ahGeom, 0, true, 1.0);
          host.arcOfHyperbolaGeometries.set(id, ahGeom);
          break;
        }

        case 'PARABOLA': {
          const par = entity as SketchParabolaEntity;
          const vx = host.sys.push_p_param(par.vertex.x, false);
          const vy = host.sys.push_p_param(par.vertex.y, false);

          const p = Math.max(1e-4, par.focalLength);
          const rot = par.rotation ?? 0;
          const f1xVal = par.vertex.x + p * Math.cos(rot);
          const f1yVal = par.vertex.y + p * Math.sin(rot);
          const f1x = host.sys.push_p_param(f1xVal, false);
          const f1y = host.sys.push_p_param(f1yVal, false);

          host.entityParams.set(id, {
            vertexX: vx,
            vertexY: vy,
            focus1X: f1x,
            focus1Y: f1y,
          });

          const parGeom = host.sys.make_parabola(vx, vy, f1x, f1y);
          host.allocatedGeometries.push(parGeom);
          host.parabolaGeometries.set(id, parGeom);
          break;
        }

        case 'ARC_OF_PARABOLA': {
          const ap = entity as SketchArcOfParabolaEntity;
          const vx = host.sys.push_p_param(ap.vertex.x, false);
          const vy = host.sys.push_p_param(ap.vertex.y, false);

          const p = Math.max(1e-4, ap.focalLength);
          const rot = ap.rotation ?? 0;
          const f1xVal = ap.vertex.x + p * Math.cos(rot);
          const f1yVal = ap.vertex.y + p * Math.sin(rot);
          const f1x = host.sys.push_p_param(f1xVal, false);
          const f1y = host.sys.push_p_param(f1yVal, false);

          const startParam = host.sys.push_p_param(ap.startParam, false);
          const endParam = host.sys.push_p_param(ap.endParam, false);

          const cosRot = Math.cos(rot);
          const sinRot = Math.sin(rot);
          const t1 = ap.startParam;
          const t2 = ap.endParam;
          const spLocalX = p * t1 * t1;
          const spLocalY = 2 * p * t1;
          const epLocalX = p * t2 * t2;
          const epLocalY = 2 * p * t2;

          const startX = host.sys.push_p_param(ap.vertex.x + spLocalX * cosRot - spLocalY * sinRot, false);
          const startY = host.sys.push_p_param(ap.vertex.y + spLocalX * sinRot + spLocalY * cosRot, false);
          const endX = host.sys.push_p_param(ap.vertex.x + epLocalX * cosRot - epLocalY * sinRot, false);
          const endY = host.sys.push_p_param(ap.vertex.y + epLocalX * sinRot + epLocalY * cosRot, false);

          host.entityParams.set(id, {
            vertexX: vx,
            vertexY: vy,
            focus1X: f1x,
            focus1Y: f1y,
            startAngle: startParam,
            endAngle: endParam,
            startX,
            startY,
            endX,
            endY,
          });

          const apGeom = host.sys.make_arc_of_parabola(
            vx,
            vy,
            f1x,
            f1y,
            startX,
            startY,
            endX,
            endY,
            startParam,
            endParam
          );
          host.allocatedGeometries.push(apGeom);
          host.sys.add_constraint_arc_of_parabola_rules(apGeom, 0, true, 1.0);
          host.arcOfParabolaGeometries.set(id, apGeom);
          break;
        }

        case 'BSPLINE': {
          const bs = entity as SketchBSplineEntity;
          const paramMap: Record<string, number> = {};
          const poleIndices: number[] = [];

          for (let i = 0; i < bs.poles.length; i++) {
            const px = host.sys.push_p_param(bs.poles[i].x, false);
            const py = host.sys.push_p_param(bs.poles[i].y, false);
            paramMap[`pole_${i}_x`] = px;
            paramMap[`pole_${i}_y`] = py;
            poleIndices.push(px, py);
          }

          const degree = bs.degree ?? 3;
          const periodic = bs.periodic ?? false;
          const poleCount = bs.poles.length;

          // Start & End point params
          const startX = poleIndices[0];
          const startY = poleIndices[1];
          const endX = poleIndices[poleIndices.length - 2];
          const endY = poleIndices[poleIndices.length - 1];

          // Weights
          const weights = bs.weights && bs.weights.length === poleCount ? bs.weights : new Array(poleCount).fill(1.0);
          const weightIndices: number[] = [];
          for (let i = 0; i < weights.length; i++) {
            const wp = host.sys.push_p_param(weights[i], true);
            weightIndices.push(wp);
            paramMap[`weight_${i}`] = wp;
          }

          // Knots & Mults (OpenCASCADE format)
          let knots = bs.knots;
          let mults = bs.mults;

          if (!knots || !mults || knots.length === 0) {
            if (periodic) {
              const numKnots = poleCount + 1;
              knots = [];
              mults = [];
              for (let i = 0; i < numKnots; i++) {
                knots.push(i);
                mults.push(1);
              }
            } else {
              const numInner = poleCount - degree - 1;
              knots = [0];
              mults = [degree + 1];
              for (let i = 1; i <= numInner; i++) {
                knots.push(i / (numInner + 1));
                mults.push(1);
              }
              knots.push(1);
              mults.push(degree + 1);
            }
          }

          const knotIndices: number[] = [];
          for (let i = 0; i < knots.length; i++) {
            const kp = host.sys.push_p_param(knots[i], true);
            knotIndices.push(kp);
            paramMap[`knot_${i}`] = kp;
          }

          host.entityParams.set(id, paramMap);

          if (host.mod) {
            const polesVec = new host.mod.IntVector();
            for (const idx of poleIndices) polesVec.push_back(idx);
            host.allocatedVectors.push(polesVec);

            const weightsVec = new host.mod.IntVector();
            for (const idx of weightIndices) weightsVec.push_back(idx);
            host.allocatedVectors.push(weightsVec);

            const knotsVec = new host.mod.IntVector();
            for (const idx of knotIndices) knotsVec.push_back(idx);
            host.allocatedVectors.push(knotsVec);

            const multsVec = new host.mod.IntVector();
            for (const m of mults) multsVec.push_back(m);
            host.allocatedVectors.push(multsVec);

            const bsGeom = host.sys.make_bspline(
              startX,
              startY,
              endX,
              endY,
              polesVec,
              weightsVec,
              knotsVec,
              multsVec,
              degree,
              periodic
            );
            host.allocatedGeometries.push(bsGeom);
            host.bsplineGeometries.set(id, bsGeom);
          }
          break;
        }
      }
    }
}
