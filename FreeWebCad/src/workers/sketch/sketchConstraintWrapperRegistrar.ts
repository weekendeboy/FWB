/**
 * 草圖約束求解調度器 (SketchSolver / PlaneGCSSolver)
 * File: FreeWebCad/src/workers/sketch/sketchSolver.ts
 *
 * 職責：
 * 1. 封裝與調度 @salusoft89/planegcs 求解系統，支援完整 2D 圖元（點、線、圓、弧、槽口、橢圓、橢圓弧、
 *    雙曲線、雙曲弧、拋物線、拋物弧、B-Spline）與幾何/尺寸約束。
 * 2. 約束分派與映射 (registerConstraintsToWrapper)：
 *    - COINCIDENT: 端點、中心、焦點、控制點重合
 *    - POINT_ON_CURVE: 點在線/圓/弧/橢圓/雙曲弧/拋物弧/B-Spline 上
 *    - TANGENT: 線-圓、線-弧、圓-圓、圓-弧、弧-弧、線-橢圓 (tangent_le)、B-Spline 節點切向 (tangent_at_bspline_knot)
 *    - CONCENTRIC: 圓/弧/橢圓/雙曲線同心約束
 *    - EQUAL_LENGTH / EQUAL_RADIUS / EQUAL_RADII / EQUAL_FOCUS: 等長、等半徑、雙橢圓等長短軸、雙拋物線等焦距
 *    - HORIZONTAL / VERTICAL: 線段、橢圓長軸、特徵點對齊
 *    - 尺寸約束: 距離、水平/垂直尺寸、角度、弧長、直徑、長短半徑
 * 3. 連通分量圖分割 (Connected Components DSU) 隔離求解，防止非相關子圖過定義交叉感染。
 * 4. 整合 DOFCalculator 進行雅可比矩陣奇異性、部分冗餘與欠定義圖元著色分析。
 * 5. 整合 DragHandler 支援 SolidWorks 式特徵點運動學即時拖曳求解 (< 15ms)。
 */

import {
  Constraint_Alignment,
} from '@salusoft89/planegcs';
import type {
  Ellipse as GcsEllipse,
  ArcOfHyperbola as GcsArcOfHyperbola,
  ArcOfParabola as GcsArcOfParabola,
} from '@salusoft89/planegcs/dist/planegcs_dist/gcs_system.js';
import {
  SketchConstraint,
  ConstraintTarget,
} from '../../types/sketch';
import { GCSWrapper } from './gcsWrapper';


export function registerConstraintsToGcsWrapper(
  wrapper: GCSWrapper,
  constraints: Record<string, SketchConstraint>
): void {
    const sys = wrapper.sys;
    let nextTagId = 1;

    // 預建立具重合端點之曲線對索引，使共享端點處之 TANGENT 使用 angle_via_point 避免 PlaneGCS Jacobian 降秩冗餘
    const coincidentEndpointPairs = new Map<
      string,
      { entityA: string; subA: 0 | 1; entityB: string; subB: 0 | 1 }
    >();
    for (const c of Object.values(constraints)) {
      if (c.isActive === false || !c.isDriving || c.type !== 'COINCIDENT' || c.targets.length < 2) {
        continue;
      }
      const [ta, tb] = c.targets;
      if (
        ta.entityId !== tb.entityId &&
        (ta.subIndex === 0 || ta.subIndex === 1) &&
        (tb.subIndex === 0 || tb.subIndex === 1)
      ) {
        const key = [ta.entityId, tb.entityId].sort().join('::');
        if (!coincidentEndpointPairs.has(key)) {
          coincidentEndpointPairs.set(key, {
            entityA: ta.entityId,
            subA: ta.subIndex,
            entityB: tb.entityId,
            subB: tb.subIndex,
          });
        }
      }
    }

    const getCurveEndpointTangent = (
      entityId: string,
      subIdx: 0 | 1
    ): { x: number; y: number } | null => {
      const p = wrapper.getEntityParams(entityId);
      if (!p) return null;
      if (p.startAngle !== undefined && p.endAngle !== undefined) {
        const ang = sys.get_p_param(subIdx === 0 ? p.startAngle : p.endAngle);
        return { x: -Math.sin(ang), y: Math.cos(ang) };
      }
      if (p.startX !== undefined && p.startY !== undefined && p.endX !== undefined && p.endY !== undefined) {
        const dx = sys.get_p_param(p.endX) - sys.get_p_param(p.startX);
        const dy = sys.get_p_param(p.endY) - sys.get_p_param(p.startY);
        const len = Math.hypot(dx, dy);
        if (len > 1e-12) {
          return { x: dx / len, y: dy / len };
        }
      }
      return null;
    };

    for (const constraint of Object.values(constraints)) {
      if (constraint.isActive === false || !constraint.isDriving) {
        continue;
      }

      const tagId = nextTagId++;
      wrapper.tagToConstraintId.set(tagId, constraint.id);
      wrapper.constraintIdToTag.set(constraint.id, tagId);
      const isDriving = constraint.isDriving;

      switch (constraint.type) {
        case 'COINCIDENT': {
          if (constraint.targets.length >= 2) {
            const p1 = wrapper.getTargetPoint(constraint.targets[0]);
            const p2 = wrapper.getTargetPoint(constraint.targets[1]);
            if (p1 && p2) {
              const p1Geom = wrapper.makePointGeom(p1.xParam, p1.yParam);
              const p2Geom = wrapper.makePointGeom(p2.xParam, p2.yParam);
              sys.add_constraint_p2p_coincident(p1Geom, p2Geom, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'HORIZONTAL': {
          for (const target of constraint.targets) {
            if (target.subIndex === undefined || target.subIndex === -1) {
              // 線段本體
              const line = wrapper.getTargetLine(target);
              if (line) {
                sys.add_constraint_horizontal_l(line, tagId, isDriving, 1.0);
                continue;
              }
            }

            // 橢圓或雙曲線水平長軸
            const epParams = wrapper.getEntityParams(target.entityId);
            if (epParams && epParams.focus1X !== undefined && (target.subIndex === undefined || target.subIndex === -1 || target.subIndex === 0 || target.subIndex === 1)) {
              const cPt = wrapper.makePointGeom(epParams.centerX, epParams.centerY);
              const fPt = wrapper.makePointGeom(epParams.focus1X, epParams.focus1Y);
              sys.add_constraint_horizontal_pp(cPt, fPt, tagId, isDriving, 1.0);
              continue;
            }

            // 拋物線水平軸
            if (epParams && epParams.vertexX !== undefined && (target.subIndex === undefined || target.subIndex === -1 || target.subIndex === 0)) {
              const vPt = wrapper.makePointGeom(epParams.vertexX, epParams.vertexY);
              const fPt = wrapper.makePointGeom(epParams.focus1X, epParams.focus1Y);
              sys.add_constraint_horizontal_pp(vPt, fPt, tagId, isDriving, 1.0);
              continue;
            }

            const p = wrapper.getTargetPoint(target);
            if (p) {
              const ptGeom = wrapper.makePointGeom(p.xParam, p.yParam);
              sys.add_constraint_coordinate_y(ptGeom, wrapper.originYParam, tagId, isDriving, 1.0);
            }
          }

          if (constraint.targets.length >= 2) {
            const p1 = wrapper.getTargetPoint(constraint.targets[0]);
            const p2 = wrapper.getTargetPoint(constraint.targets[1]);
            if (p1 && p2) {
              const p1Geom = wrapper.makePointGeom(p1.xParam, p1.yParam);
              const p2Geom = wrapper.makePointGeom(p2.xParam, p2.yParam);
              sys.add_constraint_horizontal_pp(p1Geom, p2Geom, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'VERTICAL': {
          for (const target of constraint.targets) {
            if (target.subIndex === undefined || target.subIndex === -1) {
              const line = wrapper.getTargetLine(target);
              if (line) {
                sys.add_constraint_vertical_l(line, tagId, isDriving, 1.0);
                continue;
              }
            }

            const epParams = wrapper.getEntityParams(target.entityId);
            if (epParams && epParams.focus1X !== undefined && (target.subIndex === undefined || target.subIndex === -1 || target.subIndex === 0 || target.subIndex === 1)) {
              const cPt = wrapper.makePointGeom(epParams.centerX, epParams.centerY);
              const fPt = wrapper.makePointGeom(epParams.focus1X, epParams.focus1Y);
              sys.add_constraint_vertical_pp(cPt, fPt, tagId, isDriving, 1.0);
              continue;
            }

            if (epParams && epParams.vertexX !== undefined && (target.subIndex === undefined || target.subIndex === -1 || target.subIndex === 0)) {
              const vPt = wrapper.makePointGeom(epParams.vertexX, epParams.vertexY);
              const fPt = wrapper.makePointGeom(epParams.focus1X, epParams.focus1Y);
              sys.add_constraint_vertical_pp(vPt, fPt, tagId, isDriving, 1.0);
              continue;
            }

            const p = wrapper.getTargetPoint(target);
            if (p) {
              const ptGeom = wrapper.makePointGeom(p.xParam, p.yParam);
              sys.add_constraint_coordinate_x(ptGeom, wrapper.originXParam, tagId, isDriving, 1.0);
            }
          }

          if (constraint.targets.length >= 2) {
            const p1 = wrapper.getTargetPoint(constraint.targets[0]);
            const p2 = wrapper.getTargetPoint(constraint.targets[1]);
            if (p1 && p2) {
              const p1Geom = wrapper.makePointGeom(p1.xParam, p1.yParam);
              const p2Geom = wrapper.makePointGeom(p2.xParam, p2.yParam);
              sys.add_constraint_vertical_pp(p1Geom, p2Geom, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'PARALLEL': {
          if (constraint.targets.length >= 2) {
            const l1 = wrapper.getTargetLine(constraint.targets[0]);
            const l2 = wrapper.getTargetLine(constraint.targets[1]);
            if (l1 && l2) {
              sys.add_constraint_parallel(l1, l2, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'PERPENDICULAR': {
          if (constraint.targets.length >= 2) {
            const l1 = wrapper.getTargetLine(constraint.targets[0]);
            const l2 = wrapper.getTargetLine(constraint.targets[1]);
            if (l1 && l2) {
              sys.add_constraint_perpendicular_ll(l1, l2, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'POINT_ON_CURVE': {
          if (constraint.targets.length >= 2) {
            let ptTarget: ConstraintTarget = constraint.targets[0];
            let crvTarget: ConstraintTarget = constraint.targets[1];

            // 自動識別點與曲線順序
            let p = wrapper.getTargetPoint(ptTarget);
            if (!p) {
              ptTarget = constraint.targets[1];
              crvTarget = constraint.targets[0];
              p = wrapper.getTargetPoint(ptTarget);
            }

            if (p) {
              const ptGeom = wrapper.makePointGeom(p.xParam, p.yParam);

              // 1. Ellipse
              const el = wrapper.getTargetEllipse(crvTarget);
              if (el) {
                sys.add_constraint_point_on_ellipse(ptGeom, el, tagId, isDriving, 1.0);
                break;
              }

              // 2. Arc of Ellipse
              const ael = wrapper.getTargetArcOfEllipse(crvTarget);
              if (ael) {
                sys.add_constraint_point_on_ellipse(ptGeom, ael as unknown as GcsEllipse, tagId, isDriving, 1.0);
                break;
              }

              // 3. Hyperbola / Arc of Hyperbola
              const ah = wrapper.getTargetArcOfHyperbola(crvTarget) ?? wrapper.getTargetHyperbola(crvTarget);
              if (ah) {
                sys.add_constraint_point_on_hyperbolic_arc(ptGeom, ah as unknown as GcsArcOfHyperbola, tagId, isDriving, 1.0);
                break;
              }

              // 4. Parabola / Arc of Parabola
              const ap = wrapper.getTargetArcOfParabola(crvTarget) ?? wrapper.getTargetParabola(crvTarget);
              if (ap) {
                sys.add_constraint_point_on_parabolic_arc(ptGeom, ap as unknown as GcsArcOfParabola, tagId, isDriving, 1.0);
                break;
              }

              // 5. BSpline
              const bs = wrapper.getTargetBSpline(crvTarget);
              if (bs) {
                const uParam = sys.push_p_param(0.5, false);
                sys.add_constraint_point_on_bspline(ptGeom, bs, uParam, tagId, isDriving, 1.0);
                break;
              }

              // 6. Line
              const line = wrapper.getTargetLine(crvTarget);
              if (line) {
                sys.add_constraint_point_on_line_pl(ptGeom, line, tagId, isDriving, 1.0);
                break;
              }

              // 7. Circle
              const circle = wrapper.getTargetCircle(crvTarget);
              if (circle) {
                sys.add_constraint_point_on_circle(ptGeom, circle, tagId, isDriving, 1.0);
                break;
              }

              // 8. Arc
              const arc = wrapper.getTargetArc(crvTarget);
              if (arc) {
                sys.add_constraint_point_on_arc(ptGeom, arc, tagId, isDriving, 1.0);
                break;
              }
            }
          }
          break;
        }

        case 'TANGENT': {
          if (constraint.targets.length >= 2) {
            const t1 = constraint.targets[0];
            const t2 = constraint.targets[1];

            const l1 = wrapper.getTargetLine(t1);
            const l2 = wrapper.getTargetLine(t2);
            const el1 = wrapper.getTargetEllipse(t1) ?? wrapper.getTargetArcOfEllipse(t1);
            const el2 = wrapper.getTargetEllipse(t2) ?? wrapper.getTargetArcOfEllipse(t2);

            // 1. 直線與橢圓相切
            if (l1 && el2) {
              sys.add_constraint_tangent_le(l1, el2 as unknown as GcsEllipse, tagId, isDriving, 1.0);
              break;
            }
            if (l2 && el1) {
              sys.add_constraint_tangent_le(l2, el1 as unknown as GcsEllipse, tagId, isDriving, 1.0);
              break;
            }

            // 2. B-Spline 與直線切向
            const bs1 = wrapper.getTargetBSpline(t1);
            const bs2 = wrapper.getTargetBSpline(t2);
            if (bs1 && l2) {
              const kIdx = constraint.knotIndex ?? 0;
              sys.add_constraint_tangent_at_bspline_knot(bs1, l2, kIdx, tagId, isDriving, 1.0);
              break;
            }
            if (bs2 && l1) {
              const kIdx = constraint.knotIndex ?? 0;
              sys.add_constraint_tangent_at_bspline_knot(bs2, l1, kIdx, tagId, isDriving, 1.0);
              break;
            }

            // 3. 常規直線與圓/弧、圓-圓相切：若兩曲線具有重合端點，改採 angle_via_point 消除切點 Jacobian 重疊冗餘
            const pairKey = [t1.entityId, t2.entityId].sort().join('::');
            const coincPair = coincidentEndpointPairs.get(pairKey);
            if (coincPair) {
              const g1 = wrapper.getTargetLine(t1) ?? wrapper.getTargetArc(t1);
              const g2 = wrapper.getTargetLine(t2) ?? wrapper.getTargetArc(t2);
              const sub1 = coincPair.entityA === t1.entityId ? coincPair.subA : coincPair.subB;
              const sub2 = coincPair.entityA === t2.entityId ? coincPair.subA : coincPair.subB;
              const sharedPt = wrapper.getTargetPoint({ entityId: t1.entityId, subIndex: sub1 });
              const tan1 = getCurveEndpointTangent(t1.entityId, sub1);
              const tan2 = getCurveEndpointTangent(t2.entityId, sub2);
              if (g1 && g2 && sharedPt && tan1 && tan2) {
                const dot = tan1.x * tan2.x + tan1.y * tan2.y;
                const targetAngle = dot >= 0 ? 0.0 : Math.PI;
                const ptGeom = wrapper.makePointGeom(sharedPt.xParam, sharedPt.yParam);
                const angParam = sys.push_p_param(targetAngle, true);
                sys.add_constraint_angle_via_point(g1, g2, ptGeom, angParam, tagId, isDriving, 1.0);
                break;
              }
            }

            const c1 = wrapper.getCircleOrArcAsCircle(t1);
            const c2 = wrapper.getCircleOrArcAsCircle(t2);
            if (l1 && c2) {
              sys.add_constraint_tangent_lc(l1, c2, tagId, isDriving, 1.0);
              break;
            }
            if (c1 && l2) {
              sys.add_constraint_tangent_lc(l2, c1, tagId, isDriving, 1.0);
              break;
            }
            if (c1 && c2) {
              sys.add_constraint_tangent_cc(c1, c2, tagId, isDriving, 1.0);
              break;
            }
          }
          break;
        }

        case 'TANGENT_AT_KNOT': {
          if (constraint.targets.length >= 2) {
            const t1 = constraint.targets[0];
            const t2 = constraint.targets[1];
            const bs = wrapper.getTargetBSpline(t1) ?? wrapper.getTargetBSpline(t2);
            const line = wrapper.getTargetLine(t2) ?? wrapper.getTargetLine(t1);
            if (bs && line) {
              const knotIndex = constraint.knotIndex ?? 0;
              sys.add_constraint_tangent_at_bspline_knot(bs, line, knotIndex, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'CONCENTRIC': {
          if (constraint.targets.length >= 2) {
            const c1 = wrapper.getTargetPoint({ entityId: constraint.targets[0].entityId, subIndex: 2 });
            const c2 = wrapper.getTargetPoint({ entityId: constraint.targets[1].entityId, subIndex: 2 });
            if (c1 && c2) {
              const p1Geom = wrapper.makePointGeom(c1.xParam, c1.yParam);
              const p2Geom = wrapper.makePointGeom(c2.xParam, c2.yParam);
              sys.add_constraint_p2p_coincident(p1Geom, p2Geom, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'EQUAL_RADIUS':
        case 'EQUAL_RADII': {
          if (constraint.targets.length >= 2) {
            const t1 = constraint.targets[0];
            const t2 = constraint.targets[1];

            // 雙橢圓等長短軸
            const el1 = wrapper.getTargetEllipse(t1);
            const el2 = wrapper.getTargetEllipse(t2);
            if (el1 && el2) {
              sys.add_constraint_equal_radii_ee(el1, el2, tagId, isDriving, 1.0);
              break;
            }

            // 雙雙曲線等長短軸
            const ah1 = wrapper.getTargetArcOfHyperbola(t1);
            const ah2 = wrapper.getTargetArcOfHyperbola(t2);
            if (ah1 && ah2) {
              sys.add_constraint_equal_radii_ahah(ah1, ah2, tagId, isDriving, 1.0);
              break;
            }

            // 常規圓/弧等半徑
            const r1 = wrapper.getTargetRadiusParam(t1);
            const r2 = wrapper.getTargetRadiusParam(t2);
            if (r1 !== undefined && r2 !== undefined) {
              sys.add_constraint_equal(r1, r2, tagId, isDriving, Constraint_Alignment.NoInternalAlignment, 1.0);
            }
          }
          break;
        }

        case 'EQUAL_FOCUS': {
          if (constraint.targets.length >= 2) {
            const ap1 = wrapper.getTargetArcOfParabola(constraint.targets[0]);
            const ap2 = wrapper.getTargetArcOfParabola(constraint.targets[1]);
            if (ap1 && ap2) {
              sys.add_constraint_equal_focus(ap1, ap2, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'EQUAL_LENGTH': {
          if (constraint.targets.length >= 2) {
            const l1 = wrapper.getTargetLine(constraint.targets[0]);
            const l2 = wrapper.getTargetLine(constraint.targets[1]);
            if (l1 && l2) {
              sys.add_constraint_equal_length(l1, l2, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'FIXED': {
          for (const target of constraint.targets) {
            const p = wrapper.getTargetPoint(target);
            if (p) {
              const curX = sys.get_p_param(p.xParam);
              const curY = sys.get_p_param(p.yParam);
              const fixX = sys.push_p_param(curX, true);
              const fixY = sys.push_p_param(curY, true);
              sys.add_constraint_equal(p.xParam, fixX, tagId, isDriving, Constraint_Alignment.NoInternalAlignment, 1.0);
              sys.add_constraint_equal(p.yParam, fixY, tagId, isDriving, Constraint_Alignment.NoInternalAlignment, 1.0);
            }
          }
          break;
        }

        case 'DISTANCE': {
          if (constraint.targets.length >= 2 && constraint.value !== undefined) {
            const p1 = wrapper.getTargetPoint(constraint.targets[0]);
            const p2 = wrapper.getTargetPoint(constraint.targets[1]);
            if (p1 && p2) {
              const p1Geom = wrapper.makePointGeom(p1.xParam, p1.yParam);
              const p2Geom = wrapper.makePointGeom(p2.xParam, p2.yParam);
              const dParam = sys.push_p_param(Math.abs(constraint.value), true);
              sys.add_constraint_p2p_distance(p1Geom, p2Geom, dParam, tagId, isDriving, 1.0);
            }
          } else if (constraint.targets.length === 1 && constraint.value !== undefined) {
            const target = constraint.targets[0];
            const epParams = wrapper.getEntityParams(target.entityId);
            // 橢圓長軸半徑標註 (subIndex: 0 或 1)
            if (epParams && epParams.major1X !== undefined && (target.subIndex === 0 || target.subIndex === 1)) {
              const cPt = wrapper.makePointGeom(epParams.centerX, epParams.centerY);
              const mPt = target.subIndex === 1
                ? wrapper.makePointGeom(epParams.major2X, epParams.major2Y)
                : wrapper.makePointGeom(epParams.major1X, epParams.major1Y);
              const dParam = sys.push_p_param(Math.abs(constraint.value), true);
              sys.add_constraint_p2p_distance(cPt, mPt, dParam, tagId, isDriving, 1.0);
            } else {
              const rParam = wrapper.getTargetRadiusParam(target);
              if (rParam !== undefined) {
                // 單一圓、圓弧、槽口或橢圓短軸半徑尺寸標註
                const dParam = sys.push_p_param(Math.abs(constraint.value), true);
                sys.add_constraint_equal(rParam, dParam, tagId, isDriving, Constraint_Alignment.NoInternalAlignment, 1.0);
              } else {
                const line = wrapper.getTargetLine(target);
                if (line) {
                  // 單一線段長度尺寸標註 (Length Dimension)
                  const p1 = wrapper.getTargetPoint({ entityId: target.entityId, subIndex: 0 });
                  const p2 = wrapper.getTargetPoint({ entityId: target.entityId, subIndex: 1 });
                  if (p1 && p2) {
                    const p1Geom = wrapper.makePointGeom(p1.xParam, p1.yParam);
                    const p2Geom = wrapper.makePointGeom(p2.xParam, p2.yParam);
                    const dParam = sys.push_p_param(Math.abs(constraint.value), true);
                    sys.add_constraint_p2p_distance(p1Geom, p2Geom, dParam, tagId, isDriving, 1.0);
                  }
                }
              }
            }
          }
          break;
        }

        case 'DISTANCE_X': {
          if (constraint.targets.length >= 2 && constraint.value !== undefined) {
            const p1 = wrapper.getTargetPoint(constraint.targets[0]);
            const p2 = wrapper.getTargetPoint(constraint.targets[1]);
            if (p1 && p2) {
              const dParam = sys.push_p_param(Math.abs(constraint.value), true);
              sys.add_constraint_difference(p2.xParam, p1.xParam, dParam, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'DISTANCE_Y': {
          if (constraint.targets.length >= 2 && constraint.value !== undefined) {
            const p1 = wrapper.getTargetPoint(constraint.targets[0]);
            const p2 = wrapper.getTargetPoint(constraint.targets[1]);
            if (p1 && p2) {
              const dParam = sys.push_p_param(Math.abs(constraint.value), true);
              sys.add_constraint_difference(p2.yParam, p1.yParam, dParam, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'ANGLE': {
          if (constraint.targets.length >= 2 && constraint.value !== undefined) {
            const l1 = wrapper.getTargetLine(constraint.targets[0]);
            const l2 = wrapper.getTargetLine(constraint.targets[1]);
            if (l1 && l2) {
              const radVal = (constraint.value * Math.PI) / 180;
              const angleParam = sys.push_p_param(radVal, true);
              sys.add_constraint_l2l_angle_ll(l1, l2, angleParam, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'MIDPOINT': {
          if (constraint.targets.length >= 2) {
            const p = wrapper.getTargetPoint(constraint.targets[0]);
            const l = wrapper.getTargetLine(constraint.targets[1]);
            if (p && l) {
              const pGeom = wrapper.makePointGeom(p.xParam, p.yParam);
              sys.add_constraint_point_on_perp_bisector_pl(pGeom, l, tagId, isDriving, 1.0);
              sys.add_constraint_point_on_line_pl(pGeom, l, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'SYMMETRIC': {
          if (constraint.targets.length >= 3) {
            const p1 = wrapper.getTargetPoint(constraint.targets[0]);
            const p2 = wrapper.getTargetPoint(constraint.targets[1]);
            const l = wrapper.getTargetLine(constraint.targets[2]);
            if (p1 && p2 && l) {
              const p1Geom = wrapper.makePointGeom(p1.xParam, p1.yParam);
              const p2Geom = wrapper.makePointGeom(p2.xParam, p2.yParam);
              sys.add_constraint_p2p_symmetric_ppl(p1Geom, p2Geom, l, tagId, isDriving, 1.0);
            } else if (p1 && p2) {
              const symPt = wrapper.getTargetPoint(constraint.targets[2]);
              if (symPt) {
                const p1Geom = wrapper.makePointGeom(p1.xParam, p1.yParam);
                const p2Geom = wrapper.makePointGeom(p2.xParam, p2.yParam);
                const symPtGeom = wrapper.makePointGeom(symPt.xParam, symPt.yParam);
                sys.add_constraint_p2p_symmetric_ppp(p1Geom, p2Geom, symPtGeom, tagId, isDriving, 1.0);
              }
            }
          }
          break;
        }

        case 'ARC_LENGTH': {
          if (constraint.targets.length >= 1 && constraint.value !== undefined) {
            const arc = wrapper.getTargetArc(constraint.targets[0]);
            if (arc) {
              const lenParam = sys.push_p_param(Math.abs(constraint.value), true);
              sys.add_constraint_arc_length(arc, lenParam, tagId, isDriving, 1.0);
            }
          }
          break;
        }

        case 'LOCK': {
          for (const target of constraint.targets) {
            const p = wrapper.getTargetPoint(target);
            if (p) {
              const targetX = constraint.valueX ?? sys.get_p_param(p.xParam);
              const targetY = constraint.valueY ?? sys.get_p_param(p.yParam);
              const fixX = sys.push_p_param(targetX, true);
              const fixY = sys.push_p_param(targetY, true);
              sys.add_constraint_equal(p.xParam, fixX, tagId, isDriving, Constraint_Alignment.NoInternalAlignment, 1.0);
              sys.add_constraint_equal(p.yParam, fixY, tagId, isDriving, Constraint_Alignment.NoInternalAlignment, 1.0);
            }
          }
          break;
        }

        case 'DIAMETER': {
          if (constraint.targets.length >= 1 && constraint.value !== undefined) {
            const c = wrapper.getTargetCircle(constraint.targets[0]);
            if (c) {
              const dParam = sys.push_p_param(Math.abs(constraint.value), true);
              sys.add_constraint_circle_diameter(c, dParam, tagId, isDriving, 1.0);
            }
          }
          break;
        }
      }
    }
}
