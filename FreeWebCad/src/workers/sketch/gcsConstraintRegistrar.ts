/**
 * PlaneGCS 草圖幾何約束註冊器 (GCSConstraintRegistrar)
 * File: FreeWebCad/src/workers/sketch/gcsConstraintRegistrar.ts
 *
 * 職責：
 * 將前端高階幾何與尺寸約束 (COINCIDENT, HORIZONTAL, VERTICAL, PARALLEL, PERPENDICULAR,
 * TANGENT, CONCENTRIC, EQUAL_LENGTH, EQUAL_RADIUS, DISTANCE, DISTANCE_X, DISTANCE_Y,
 * ANGLE, FIXED, POINT_ON_CURVE, MIDPOINT, SYMMETRIC, ARC_LENGTH, LOCK, BLOCK, DIAMETER)
 * 映射至 GCS 求解器底層方程式，從 GCSMapper 抽離以遵守單一檔案 < 800 LOC 規範。
 */

import { SketchConstraint } from '../../types/sketch';
import type { GCSMapper, TargetPointCoords } from './GCSMapper';

import { registerTangentConstraint, findSharedPoint } from './gcsTangentConstraintRegistrar';
export { registerTangentConstraint, findSharedPoint } from './gcsTangentConstraintRegistrar';

export function registerConstraintsToMapper(
  mapper: GCSMapper,
  constraints: Record<string, SketchConstraint>
): void {
  const sys = mapper.sys;

  for (const constraint of Object.values(constraints)) {
    if (constraint.isActive === false || !constraint.isDriving) {
      // 停用約束或從動參考尺寸不傳入 PlaneGCS 驅動方程式，徹底杜絕過定義報錯並釋放 DOF
      continue;
    }

    const tagId = mapper.allocateNextTagId(constraint.id);
    const isDriving = constraint.isDriving;
    const targets = constraint.targets;

    switch (constraint.type) {
      case 'COINCIDENT': {
        if (targets.length >= 2) {
          const p1 = mapper.getTargetPoint(targets[0]);
          const p2 = mapper.getTargetPoint(targets[1]);
          if (p1 && p2) {
            sys.add_constraint_equal(p1.xParam, p2.xParam, tagId, isDriving, 0, 1.0);
            sys.add_constraint_equal(p1.yParam, p2.yParam, tagId, isDriving, 0, 1.0);
          } else if (p1 && !p2) {
            const lineGeom = mapper.getTargetLine(targets[1]);
            if (lineGeom) {
              const ptGeom = mapper.makePointGeom(p1.xParam, p1.yParam);
              sys.add_constraint_point_on_line_pl(ptGeom, lineGeom, tagId, isDriving, 1.0);
            } else {
              const circleGeom = mapper.getCircleOrArcAsCircle(targets[1]);
              if (circleGeom) {
                const ptGeom = mapper.makePointGeom(p1.xParam, p1.yParam);
                sys.add_constraint_point_on_circle(ptGeom, circleGeom, tagId, isDriving, 1.0);
              }
            }
          } else if (!p1 && p2) {
            const lineGeom = mapper.getTargetLine(targets[0]);
            if (lineGeom) {
              const ptGeom = mapper.makePointGeom(p2.xParam, p2.yParam);
              sys.add_constraint_point_on_line_pl(ptGeom, lineGeom, tagId, isDriving, 1.0);
            } else {
              const circleGeom = mapper.getCircleOrArcAsCircle(targets[0]);
              if (circleGeom) {
                const ptGeom = mapper.makePointGeom(p2.xParam, p2.yParam);
                sys.add_constraint_point_on_circle(ptGeom, circleGeom, tagId, isDriving, 1.0);
              }
            }
          }
        }
        break;
      }

      case 'HORIZONTAL': {
        if (targets.length === 1) {
          // 單一線段水平 (限制兩端點 Y 座標相等)
          const p1 = mapper.getTargetPoint({ entityId: targets[0].entityId, subIndex: 0 });
          const p2 = mapper.getTargetPoint({ entityId: targets[0].entityId, subIndex: 1 });
          if (p1 && p2) {
            sys.add_constraint_equal(p1.yParam, p2.yParam, tagId, isDriving, 0, 1.0);
          }
        } else if (targets.length >= 2) {
          // 兩點水平共線
          const p1 = mapper.getTargetPoint(targets[0]);
          const p2 = mapper.getTargetPoint(targets[1]);
          if (p1 && p2) {
            sys.add_constraint_equal(p1.yParam, p2.yParam, tagId, isDriving, 0, 1.0);
          }
        }
        break;
      }

      case 'VERTICAL': {
        if (targets.length === 1) {
          // 單一線段垂直 (限制兩端點 X 座標相等)
          const p1 = mapper.getTargetPoint({ entityId: targets[0].entityId, subIndex: 0 });
          const p2 = mapper.getTargetPoint({ entityId: targets[0].entityId, subIndex: 1 });
          if (p1 && p2) {
            sys.add_constraint_equal(p1.xParam, p2.xParam, tagId, isDriving, 0, 1.0);
          }
        } else if (targets.length >= 2) {
          // 兩點垂直共線
          const p1 = mapper.getTargetPoint(targets[0]);
          const p2 = mapper.getTargetPoint(targets[1]);
          if (p1 && p2) {
            sys.add_constraint_equal(p1.xParam, p2.xParam, tagId, isDriving, 0, 1.0);
          }
        }
        break;
      }

      case 'PARALLEL': {
        if (targets.length >= 2) {
          const l1 = mapper.getTargetLine(targets[0]);
          const l2 = mapper.getTargetLine(targets[1]);
          if (l1 && l2) {
            sys.add_constraint_parallel(l1, l2, tagId, isDriving, 1.0);
          }
        }
        break;
      }

      case 'PERPENDICULAR': {
        if (targets.length >= 3) {
          // 曲線與曲線透過 Via Point (目標 3) 正交 (切線夾角 90°)
          const crv1 = mapper.getTargetCurve(targets[0]);
          const crv2 = mapper.getTargetCurve(targets[1]);
          const pt = mapper.getTargetPoint(targets[2]);
          if (crv1 && crv2 && pt) {
            const ptGeom = mapper.makePointGeom(pt.xParam, pt.yParam);
            const halfPiParam = sys.push_p_param(Math.PI / 2, true);
            sys.add_constraint_angle_via_point(crv1, crv2, ptGeom, halfPiParam, tagId, isDriving, 1.0);
          }
        } else if (targets.length >= 2) {
          const l1 = mapper.getTargetLine(targets[0]);
          const l2 = mapper.getTargetLine(targets[1]);
          if (l1 && l2) {
            sys.add_constraint_perpendicular_ll(l1, l2, tagId, isDriving, 1.0);
          } else {
            const crv1 = mapper.getTargetCurve(targets[0]);
            const crv2 = mapper.getTargetCurve(targets[1]);
            const sharedPt = findSharedPoint(mapper, targets[0], targets[1], constraints);
            if (crv1 && crv2 && sharedPt) {
              const ptGeom = mapper.makePointGeom(sharedPt.xParam, sharedPt.yParam);
              const halfPiParam = sys.push_p_param(Math.PI / 2, true);
              sys.add_constraint_angle_via_point(crv1, crv2, ptGeom, halfPiParam, tagId, isDriving, 1.0);
            } else {
              const a2 = mapper.getTargetArc(targets[1]);
              if (l1 && a2) {
                const lParams = mapper.getEntityParams(targets[0].entityId);
                if (lParams && lParams.startX !== undefined) {
                  const p1 = mapper.makePointGeom(lParams.startX, lParams.startY);
                  const p2 = mapper.makePointGeom(lParams.endX, lParams.endY);
                  sys.add_constraint_perpendicular_line2arc(p1, p2, a2, tagId, isDriving, 1.0);
                }
              } else {
                const a1 = mapper.getTargetArc(targets[0]);
                if (a1 && l2) {
                  const lParams = mapper.getEntityParams(targets[1].entityId);
                  if (lParams && lParams.startX !== undefined) {
                    const p1 = mapper.makePointGeom(lParams.startX, lParams.startY);
                    const p2 = mapper.makePointGeom(lParams.endX, lParams.endY);
                    sys.add_constraint_perpendicular_arc2line(a1, p1, p2, tagId, isDriving, 1.0);
                  }
                } else if (a1 && a2) {
                  sys.add_constraint_perpendicular_arc2arc(a1, false, a2, false, tagId, isDriving, 1.0);
                }
              }
            }
          }
        }
        break;
      }

      case 'TANGENT': {
        if (targets.length >= 2) {
          registerTangentConstraint(mapper, targets[0], targets[1], tagId, isDriving, constraints);
        }
        break;
      }

      case 'CONCENTRIC': {
        if (targets.length >= 2) {
          const p1 = mapper.getTargetPoint({ entityId: targets[0].entityId, subIndex: 2 });
          const p2 = mapper.getTargetPoint({ entityId: targets[1].entityId, subIndex: 2 });
          if (p1 && p2) {
            sys.add_constraint_equal(p1.xParam, p2.xParam, tagId, isDriving, 0, 1.0);
            sys.add_constraint_equal(p1.yParam, p2.yParam, tagId, isDriving, 0, 1.0);
          }
        }
        break;
      }

      case 'EQUAL_LENGTH': {
        if (targets.length >= 2) {
          const l1 = mapper.getTargetLine(targets[0]);
          const l2 = mapper.getTargetLine(targets[1]);
          if (l1 && l2) {
            sys.add_constraint_equal_length(l1, l2, tagId, isDriving, 1.0);
          }
        }
        break;
      }

      case 'EQUAL_RADIUS': {
        if (targets.length >= 2) {
          const c1 = mapper.getTargetCircle(targets[0]);
          const c2 = mapper.getTargetCircle(targets[1]);
          const a1 = mapper.getTargetArc(targets[0]);
          const a2 = mapper.getTargetArc(targets[1]);

          if (c1 && c2) {
            sys.add_constraint_equal_radius_cc(c1, c2, tagId, isDriving, 1.0);
          } else if (c1 && a2) {
            sys.add_constraint_equal_radius_ca(c1, a2, tagId, isDriving, 1.0);
          } else if (a1 && c2) {
            sys.add_constraint_equal_radius_ca(c2, a1, tagId, isDriving, 1.0);
          } else if (a1 && a2) {
            sys.add_constraint_equal_radius_aa(a1, a2, tagId, isDriving, 1.0);
          } else {
            const r1 = mapper.getTargetRadiusParam(targets[0]);
            const r2 = mapper.getTargetRadiusParam(targets[1]);
            if (r1 !== undefined && r2 !== undefined) {
              sys.add_constraint_equal(r1, r2, tagId, isDriving, 0, 1.0);
            }
          }
        }
        break;
      }

      case 'DIAMETER': {
        const diaVal = constraint.value ?? 0;
        const radiusVal = diaVal / 2;
        const radiusParam = sys.push_p_param(radiusVal, true);

        if (targets.length >= 1) {
          const rParam = mapper.getTargetRadiusParam(targets[0]);
          if (rParam !== undefined) {
            sys.add_constraint_equal(rParam, radiusParam, tagId, isDriving, 0, 1.0);
          }
        }
        break;
      }

      case 'DISTANCE': {
        const distVal = constraint.value ?? 0;
        const distParam = sys.push_p_param(distVal, true);

        if (targets.length === 1) {
          // 圓形或圓弧半徑標註
          const rParam = mapper.getTargetRadiusParam(targets[0]);
          if (rParam !== undefined) {
            sys.add_constraint_equal(rParam, distParam, tagId, isDriving, 0, 1.0);
          } else {
            // 單一線段長度標註
            const p1 = mapper.getTargetPoint({ entityId: targets[0].entityId, subIndex: 0 });
            const p2 = mapper.getTargetPoint({ entityId: targets[0].entityId, subIndex: 1 });
            if (p1 && p2) {
              const pt1 = mapper.makePointGeom(p1.xParam, p1.yParam);
              const pt2 = mapper.makePointGeom(p2.xParam, p2.yParam);
              sys.add_constraint_p2p_distance(pt1, pt2, distParam, tagId, isDriving, 1.0);
            }
          }
        } else if (targets.length >= 2) {
          const r1 = mapper.getTargetRadiusParam(targets[0]);
          const r2 = mapper.getTargetRadiusParam(targets[1]);
          const p1 =
            mapper.getTargetPoint(targets[0]) ??
            mapper.getTargetPoint({ entityId: targets[0].entityId, subIndex: 2 });
          const p2 =
            mapper.getTargetPoint(targets[1]) ??
            mapper.getTargetPoint({ entityId: targets[1].entityId, subIndex: 2 });

          if (
            r1 !== undefined &&
            r2 !== undefined &&
            p1 &&
            p2 &&
            (p1.xParam !== p2.xParam || p1.yParam !== p2.yParam) &&
            (constraint.circleDistanceMode !== undefined ||
              targets[0].subIndex === 2 ||
              targets[1].subIndex === 2)
          ) {
            // 雙圓/雙弧間之距離標註 (P3-03: 圓心距 CENTER, 最小內距 MIN, 最大外距 MAX)
            const mode = constraint.circleDistanceMode ?? 'CENTER';
            const r1Val = sys.get_p_param(r1);
            const r2Val = sys.get_p_param(r2);
            let effCenterDist = distVal;

            if (mode === 'MIN') {
              effCenterDist = distVal + r1Val + r2Val;
            } else if (mode === 'MAX') {
              effCenterDist = Math.max(1e-4, distVal - r1Val - r2Val);
            }
            const centerDistParam = sys.push_p_param(effCenterDist, true);
            const pt1 = mapper.makePointGeom(p1.xParam, p1.yParam);
            const pt2 = mapper.makePointGeom(p2.xParam, p2.yParam);
            sys.add_constraint_p2p_distance(pt1, pt2, centerDistParam, tagId, isDriving, 1.0);
          } else if (
            r1 !== undefined &&
            r2 !== undefined &&
            targets[0].entityId !== targets[1].entityId &&
            (!p1 || !p2 || (p1.xParam === p2.xParam && p1.yParam === p2.yParam))
          ) {
            // 兩同心圓或圓弧之半徑差 (徑向等距距離)
            const v1 = sys.get_p_param(r1);
            const v2 = sys.get_p_param(r2);
            if (v2 >= v1) {
              sys.add_constraint_difference(r1, r2, distParam, tagId, isDriving, 1.0);
            } else {
              sys.add_constraint_difference(r2, r1, distParam, tagId, isDriving, 1.0);
            }
          } else {
            const p1Pt = mapper.getTargetPoint(targets[0]);
            const p2Pt = mapper.getTargetPoint(targets[1]);
            if (p1Pt && p2Pt) {
              const pt1 = mapper.makePointGeom(p1Pt.xParam, p1Pt.yParam);
              const pt2 = mapper.makePointGeom(p2Pt.xParam, p2Pt.yParam);
              sys.add_constraint_p2p_distance(pt1, pt2, distParam, tagId, isDriving, 1.0);
            } else if (p1Pt && !p2Pt) {
              // 點到線距離
              const ptGeom = mapper.makePointGeom(p1Pt.xParam, p1Pt.yParam);
              const lineGeom = mapper.getTargetLine(targets[1]);
              if (lineGeom) {
                sys.add_constraint_p2l_distance(ptGeom, lineGeom, distParam, tagId, isDriving, 1.0);
              }
            } else if (!p1Pt && p2Pt) {
              // 線到點距離
              const lineGeom = mapper.getTargetLine(targets[0]);
              const ptGeom = mapper.makePointGeom(p2Pt.xParam, p2Pt.yParam);
              if (lineGeom) {
                sys.add_constraint_p2l_distance(ptGeom, lineGeom, distParam, tagId, isDriving, 1.0);
              }
            } else {
              // 兩平行線段距離
              const l1Params = mapper.getEntityParams(targets[0].entityId);
              const line2Geom = mapper.getTargetLine(targets[1]);
              if (l1Params && l1Params.startX !== undefined && line2Geom) {
                const ptGeom = mapper.makePointGeom(l1Params.startX, l1Params.startY);
                sys.add_constraint_p2l_distance(ptGeom, line2Geom, distParam, tagId, isDriving, 1.0);
              }
            }
          }
        }
        break;
      }

      case 'DISTANCE_X': {
        const rawVal = constraint.value ?? 0;
        const distVal = Math.abs(rawVal);
        const distParam = sys.push_p_param(distVal, true);
        let p1: TargetPointCoords | null = null;
        let p2: TargetPointCoords | null = null;

        if (targets.length === 1) {
          p1 = mapper.getTargetPoint({ entityId: targets[0].entityId, subIndex: 0 });
          p2 = mapper.getTargetPoint({ entityId: targets[0].entityId, subIndex: 1 });
        } else if (targets.length >= 2) {
          p1 = mapper.getTargetPoint(targets[0]);
          p2 = mapper.getTargetPoint(targets[1]);
        }

        if (p1 && p2) {
          const v1 = sys.get_p_param(p1.xParam);
          const v2 = sys.get_p_param(p2.xParam);
          let isReversed = false;
          if (constraint.direction !== undefined) {
            isReversed = constraint.direction === -1;
          } else if (rawVal < 0) {
            isReversed = true;
          } else {
            isReversed = v2 < v1;
          }

          if (isReversed) {
            sys.add_constraint_difference(p2.xParam, p1.xParam, distParam, tagId, isDriving, 1.0);
          } else {
            sys.add_constraint_difference(p1.xParam, p2.xParam, distParam, tagId, isDriving, 1.0);
          }
        }
        break;
      }

      case 'DISTANCE_Y': {
        const rawVal = constraint.value ?? 0;
        const distVal = Math.abs(rawVal);
        const distParam = sys.push_p_param(distVal, true);
        let p1: TargetPointCoords | null = null;
        let p2: TargetPointCoords | null = null;

        if (targets.length === 1) {
          p1 = mapper.getTargetPoint({ entityId: targets[0].entityId, subIndex: 0 });
          p2 = mapper.getTargetPoint({ entityId: targets[0].entityId, subIndex: 1 });
        } else if (targets.length >= 2) {
          p1 = mapper.getTargetPoint(targets[0]);
          p2 = mapper.getTargetPoint(targets[1]);
        }

        if (p1 && p2) {
          const v1 = sys.get_p_param(p1.yParam);
          const v2 = sys.get_p_param(p2.yParam);
          let isReversed = false;
          if (constraint.direction !== undefined) {
            isReversed = constraint.direction === -1;
          } else if (rawVal < 0) {
            isReversed = true;
          } else {
            isReversed = v2 < v1;
          }

          if (isReversed) {
            sys.add_constraint_difference(p2.yParam, p1.yParam, distParam, tagId, isDriving, 1.0);
          } else {
            sys.add_constraint_difference(p1.yParam, p2.yParam, distParam, tagId, isDriving, 1.0);
          }
        }
        break;
      }

      case 'ANGLE': {
        const rad = ((constraint.value ?? 0) * Math.PI) / 180;
        const angleParam = sys.push_p_param(rad, true);
        if (targets.length >= 3) {
          // 兩曲線透過 Via Point (目標 3) 夾角
          const crv1 = mapper.getTargetCurve(targets[0]);
          const crv2 = mapper.getTargetCurve(targets[1]);
          const pt = mapper.getTargetPoint(targets[2]);
          if (crv1 && crv2 && pt) {
            const ptGeom = mapper.makePointGeom(pt.xParam, pt.yParam);
            sys.add_constraint_angle_via_point(crv1, crv2, ptGeom, angleParam, tagId, isDriving, 1.0);
          }
        } else if (targets.length >= 2) {
          const l1 = mapper.getTargetLine(targets[0]);
          const l2 = mapper.getTargetLine(targets[1]);
          if (l1 && l2) {
            sys.add_constraint_l2l_angle_ll(l1, l2, angleParam, tagId, isDriving, 1.0);
          } else {
            const crv1 = mapper.getTargetCurve(targets[0]);
            const crv2 = mapper.getTargetCurve(targets[1]);
            const sharedPt = findSharedPoint(mapper, targets[0], targets[1], constraints);
            if (crv1 && crv2 && sharedPt) {
              const ptGeom = mapper.makePointGeom(sharedPt.xParam, sharedPt.yParam);
              sys.add_constraint_angle_via_point(crv1, crv2, ptGeom, angleParam, tagId, isDriving, 1.0);
            }
          }
        }
        break;
      }

      case 'FIXED': {
        for (const target of targets) {
          const pt = mapper.getTargetPoint(target);
          if (pt) {
            const currentX = sys.get_p_param(pt.xParam);
            const currentY = sys.get_p_param(pt.yParam);
            const ptGeom = mapper.makePointGeom(pt.xParam, pt.yParam);
            const fixedX = sys.push_p_param(currentX, true);
            const fixedY = sys.push_p_param(currentY, true);
            sys.add_constraint_coordinate_x(ptGeom, fixedX, tagId, isDriving, 1.0);
            sys.add_constraint_coordinate_y(ptGeom, fixedY, tagId, isDriving, 1.0);
          } else if (target.subIndex === -1 || target.subIndex === undefined) {
            // 全線段固定：固定其兩端點
            const p1 = mapper.getTargetPoint({ entityId: target.entityId, subIndex: 0 });
            const p2 = mapper.getTargetPoint({ entityId: target.entityId, subIndex: 1 });
            if (p1 && p2) {
              const p1Geom = mapper.makePointGeom(p1.xParam, p1.yParam);
              const p2Geom = mapper.makePointGeom(p2.xParam, p2.yParam);
              const fx1 = sys.push_p_param(sys.get_p_param(p1.xParam), true);
              const fy1 = sys.push_p_param(sys.get_p_param(p1.yParam), true);
              const fx2 = sys.push_p_param(sys.get_p_param(p2.xParam), true);
              const fy2 = sys.push_p_param(sys.get_p_param(p2.yParam), true);
              sys.add_constraint_coordinate_x(p1Geom, fx1, tagId, isDriving, 1.0);
              sys.add_constraint_coordinate_y(p1Geom, fy1, tagId, isDriving, 1.0);
              sys.add_constraint_coordinate_x(p2Geom, fx2, tagId, isDriving, 1.0);
              sys.add_constraint_coordinate_y(p2Geom, fy2, tagId, isDriving, 1.0);
            }
          }
        }
        break;
      }

      case 'POINT_ON_CURVE': {
        if (targets.length >= 2) {
          let ptTarget = targets.find((t) => mapper.getTargetPoint(t) !== null);
          let curveTarget = targets.find((t) => t !== ptTarget);
          if (!ptTarget || !curveTarget) {
            ptTarget = targets[0];
            curveTarget = targets[1];
          }
          const pt = mapper.getTargetPoint(ptTarget);
          if (pt) {
            const ptGeom = mapper.makePointGeom(pt.xParam, pt.yParam);
            const lineGeom = mapper.getTargetLine(curveTarget);
            if (lineGeom) {
              sys.add_constraint_point_on_line_pl(ptGeom, lineGeom, tagId, isDriving, 1.0);
            } else {
              const circleGeom = mapper.getCircleOrArcAsCircle(curveTarget);
              if (circleGeom) {
                sys.add_constraint_point_on_circle(ptGeom, circleGeom, tagId, isDriving, 1.0);
              }
            }
          }
        }
        break;
      }

      case 'MIDPOINT': {
        if (targets.length >= 2) {
          const pt = mapper.getTargetPoint(targets[0]);
          const lParams = mapper.getEntityParams(targets[1].entityId);
          if (pt && lParams && lParams.startX !== undefined) {
            const midPt = mapper.makePointGeom(pt.xParam, pt.yParam);
            const lp1 = mapper.makePointGeom(lParams.startX, lParams.startY);
            const lp2 = mapper.makePointGeom(lParams.endX, lParams.endY);
            sys.add_constraint_point_on_line_ppp(midPt, lp1, lp2, tagId, isDriving, 1.0);
            sys.add_constraint_point_on_perp_bisector_ppp(midPt, lp1, lp2, tagId, isDriving, 1.0);
          }
        }
        break;
      }

      case 'SYMMETRIC': {
        if (targets.length >= 3) {
          // 自動識別哪一個是直線對稱軸
          let symLineIdx = targets.findIndex(
            (t) => mapper.getTargetLine(t) !== null && (t.subIndex === -1 || t.subIndex === undefined)
          );
          if (symLineIdx < 0) {
            symLineIdx = 2; // fallback
          }
          const symTarget = targets[symLineIdx];
          const otherTargets = targets.filter((_, i) => i !== symLineIdx);
          const symLine = mapper.getTargetLine(symTarget);

          if (symLine && otherTargets.length === 2) {
            const pt1 = mapper.getTargetPoint(otherTargets[0]);
            const pt2 = mapper.getTargetPoint(otherTargets[1]);
            if (pt1 && pt2) {
              // 兩點對稱
              const p1Geom = mapper.makePointGeom(pt1.xParam, pt1.yParam);
              const p2Geom = mapper.makePointGeom(pt2.xParam, pt2.yParam);
              sys.add_constraint_p2p_symmetric_ppl(p1Geom, p2Geom, symLine, tagId, isDriving, 1.0);
            } else {
              // 兩線對稱
              const l1Start = mapper.getTargetPoint({ entityId: otherTargets[0].entityId, subIndex: 0 });
              const l1End = mapper.getTargetPoint({ entityId: otherTargets[0].entityId, subIndex: 1 });
              const l2Start = mapper.getTargetPoint({ entityId: otherTargets[1].entityId, subIndex: 0 });
              const l2End = mapper.getTargetPoint({ entityId: otherTargets[1].entityId, subIndex: 1 });

              if (l1Start && l1End && l2Start && l2End) {
                const v1x = sys.get_p_param(l1End.xParam) - sys.get_p_param(l1Start.xParam);
                const v1y = sys.get_p_param(l1End.yParam) - sys.get_p_param(l1Start.yParam);
                const v2x = sys.get_p_param(l2End.xParam) - sys.get_p_param(l2Start.xParam);
                const v2y = sys.get_p_param(l2End.yParam) - sys.get_p_param(l2Start.yParam);

                const symStart = mapper.getTargetPoint({ entityId: symTarget.entityId, subIndex: 0 });
                const symEnd = mapper.getTargetPoint({ entityId: symTarget.entityId, subIndex: 1 });

                let sameDir = true;
                if (symStart && symEnd) {
                  const sDx = sys.get_p_param(symEnd.xParam) - sys.get_p_param(symStart.xParam);
                  const sDy = sys.get_p_param(symEnd.yParam) - sys.get_p_param(symStart.yParam);
                  const sLen = Math.hypot(sDx, sDy) || 1;
                  const ux = sDx / sLen;
                  const uy = sDy / sLen;

                  const proj1 = v1x * ux + v1y * uy;
                  const proj2 = v2x * ux + v2y * uy;

                  if (Math.abs(proj1) > 1e-6 && Math.abs(proj2) > 1e-6) {
                    sameDir = proj1 * proj2 >= 0;
                  } else {
                    const nx = -uy;
                    const ny = ux;
                    const normProj1 = v1x * nx + v1y * ny;
                    const normProj2 = v2x * nx + v2y * ny;
                    sameDir = normProj1 * normProj2 <= 0;
                  }
                } else {
                  sameDir = (v1x * v2x + v1y * v2y) >= 0;
                }

                const p1S = mapper.makePointGeom(l1Start.xParam, l1Start.yParam);
                const p1E = mapper.makePointGeom(l1End.xParam, l1End.yParam);

                if (sameDir) {
                  const p2S = mapper.makePointGeom(l2Start.xParam, l2Start.yParam);
                  const p2E = mapper.makePointGeom(l2End.xParam, l2End.yParam);
                  sys.add_constraint_p2p_symmetric_ppl(p1S, p2S, symLine, tagId, isDriving, 1.0);
                  sys.add_constraint_p2p_symmetric_ppl(p1E, p2E, symLine, tagId, isDriving, 1.0);
                } else {
                  const p2S = mapper.makePointGeom(l2Start.xParam, l2Start.yParam);
                  const p2E = mapper.makePointGeom(l2End.xParam, l2End.yParam);
                  sys.add_constraint_p2p_symmetric_ppl(p1S, p2E, symLine, tagId, isDriving, 1.0);
                  sys.add_constraint_p2p_symmetric_ppl(p1E, p2S, symLine, tagId, isDriving, 1.0);
                }
              }
            }
          } else {
            // 點對點相對於對稱點
            const pt1 = mapper.getTargetPoint(targets[0]);
            const pt2 = mapper.getTargetPoint(targets[1]);
            const symPt = mapper.getTargetPoint(targets[2]);
            if (pt1 && pt2 && symPt) {
              const p1Geom = mapper.makePointGeom(pt1.xParam, pt1.yParam);
              const p2Geom = mapper.makePointGeom(pt2.xParam, pt2.yParam);
              const symPtGeom = mapper.makePointGeom(symPt.xParam, symPt.yParam);
              sys.add_constraint_p2p_symmetric_ppp(p1Geom, p2Geom, symPtGeom, tagId, isDriving, 1.0);
            }
          }
        }
        break;
      }

      case 'ARC_LENGTH': {
        if (targets.length >= 1) {
          const arcGeom = mapper.getTargetArc(targets[0]);
          if (arcGeom) {
            const distVal = Math.max(1e-6, constraint.value ?? 0);
            const distParam = sys.push_p_param(distVal, true);
            sys.add_constraint_arc_length(arcGeom, distParam, tagId, isDriving, 1.0);
          }
        }
        break;
      }

      case 'LOCK': {
        for (const target of targets) {
          const pt = mapper.getTargetPoint(target);
          if (pt) {
            const currentX = sys.get_p_param(pt.xParam);
            const currentY = sys.get_p_param(pt.yParam);
            const lockX = constraint.valueX ?? currentX;
            const lockY = constraint.valueY ?? currentY;
            const ptGeom = mapper.makePointGeom(pt.xParam, pt.yParam);
            const fixedX = sys.push_p_param(lockX, true);
            const fixedY = sys.push_p_param(lockY, true);
            sys.add_constraint_coordinate_x(ptGeom, fixedX, tagId, isDriving, 1.0);
            sys.add_constraint_coordinate_y(ptGeom, fixedY, tagId, isDriving, 1.0);
          } else {
            const params = mapper.getEntityParams(target.entityId);
            if (params) {
              if (params.startX !== undefined && params.startAngle === undefined) {
                const p1Geom = mapper.makePointGeom(params.startX, params.startY);
                const p2Geom = mapper.makePointGeom(params.endX, params.endY);
                const fx1 = sys.push_p_param(sys.get_p_param(params.startX), true);
                const fy1 = sys.push_p_param(sys.get_p_param(params.startY), true);
                const fx2 = sys.push_p_param(sys.get_p_param(params.endX), true);
                const fy2 = sys.push_p_param(sys.get_p_param(params.endY), true);
                sys.add_constraint_coordinate_x(p1Geom, fx1, tagId, isDriving, 1.0);
                sys.add_constraint_coordinate_y(p1Geom, fy1, tagId, isDriving, 1.0);
                sys.add_constraint_coordinate_x(p2Geom, fx2, tagId, isDriving, 1.0);
                sys.add_constraint_coordinate_y(p2Geom, fy2, tagId, isDriving, 1.0);
              } else if (params.centerX !== undefined) {
                const cGeom = mapper.makePointGeom(params.centerX, params.centerY);
                const lockX = constraint.valueX ?? sys.get_p_param(params.centerX);
                const lockY = constraint.valueY ?? sys.get_p_param(params.centerY);
                const fcx = sys.push_p_param(lockX, true);
                const fcy = sys.push_p_param(lockY, true);
                sys.add_constraint_coordinate_x(cGeom, fcx, tagId, isDriving, 1.0);
                sys.add_constraint_coordinate_y(cGeom, fcy, tagId, isDriving, 1.0);
              }
            }
          }
        }
        break;
      }

      case 'BLOCK': {
        for (const target of targets) {
          const params = mapper.getEntityParams(target.entityId);
          if (!params) continue;

          if (params.x !== undefined) {
            const ptGeom = mapper.makePointGeom(params.x, params.y);
            const fx = sys.push_p_param(sys.get_p_param(params.x), true);
            const fy = sys.push_p_param(sys.get_p_param(params.y), true);
            sys.add_constraint_coordinate_x(ptGeom, fx, tagId, isDriving, 1.0);
            sys.add_constraint_coordinate_y(ptGeom, fy, tagId, isDriving, 1.0);
          } else if (params.startX !== undefined && params.startAngle === undefined) {
            const p1Geom = mapper.makePointGeom(params.startX, params.startY);
            const p2Geom = mapper.makePointGeom(params.endX, params.endY);
            const fx1 = sys.push_p_param(sys.get_p_param(params.startX), true);
            const fy1 = sys.push_p_param(sys.get_p_param(params.startY), true);
            const fx2 = sys.push_p_param(sys.get_p_param(params.endX), true);
            const fy2 = sys.push_p_param(sys.get_p_param(params.endY), true);
            sys.add_constraint_coordinate_x(p1Geom, fx1, tagId, isDriving, 1.0);
            sys.add_constraint_coordinate_y(p1Geom, fy1, tagId, isDriving, 1.0);
            sys.add_constraint_coordinate_x(p2Geom, fx2, tagId, isDriving, 1.0);
            sys.add_constraint_coordinate_y(p2Geom, fy2, tagId, isDriving, 1.0);
          } else if (params.centerX !== undefined && params.startAngle === undefined) {
            const cGeom = mapper.makePointGeom(params.centerX, params.centerY);
            const fcx = sys.push_p_param(sys.get_p_param(params.centerX), true);
            const fcy = sys.push_p_param(sys.get_p_param(params.centerY), true);
            const fr = sys.push_p_param(sys.get_p_param(params.radius), true);
            sys.add_constraint_coordinate_x(cGeom, fcx, tagId, isDriving, 1.0);
            sys.add_constraint_coordinate_y(cGeom, fcy, tagId, isDriving, 1.0);
            sys.add_constraint_equal(params.radius, fr, tagId, isDriving, 0, 1.0);
          } else if (params.startAngle !== undefined) {
            const cGeom = mapper.makePointGeom(params.centerX, params.centerY);
            const fcx = sys.push_p_param(sys.get_p_param(params.centerX), true);
            const fcy = sys.push_p_param(sys.get_p_param(params.centerY), true);
            const fr = sys.push_p_param(sys.get_p_param(params.radius), true);
            const fsa = sys.push_p_param(sys.get_p_param(params.startAngle), true);
            const fea = sys.push_p_param(sys.get_p_param(params.endAngle), true);
            sys.add_constraint_coordinate_x(cGeom, fcx, tagId, isDriving, 1.0);
            sys.add_constraint_coordinate_y(cGeom, fcy, tagId, isDriving, 1.0);
            sys.add_constraint_equal(params.radius, fr, tagId, isDriving, 0, 1.0);
            sys.add_constraint_equal(params.startAngle, fsa, tagId, isDriving, 0, 1.0);
            sys.add_constraint_equal(params.endAngle, fea, tagId, isDriving, 0, 1.0);
          } else if (params.c1x !== undefined) {
            const p1Geom = mapper.makePointGeom(params.c1x, params.c1y);
            const p2Geom = mapper.makePointGeom(params.c2x, params.c2y);
            const fc1x = sys.push_p_param(sys.get_p_param(params.c1x), true);
            const fc1y = sys.push_p_param(sys.get_p_param(params.c1y), true);
            const fc2x = sys.push_p_param(sys.get_p_param(params.c2x), true);
            const fc2y = sys.push_p_param(sys.get_p_param(params.c2y), true);
            const fr = sys.push_p_param(sys.get_p_param(params.radius), true);
            sys.add_constraint_coordinate_x(p1Geom, fc1x, tagId, isDriving, 1.0);
            sys.add_constraint_coordinate_y(p1Geom, fc1y, tagId, isDriving, 1.0);
            sys.add_constraint_coordinate_x(p2Geom, fc2x, tagId, isDriving, 1.0);
            sys.add_constraint_coordinate_y(p2Geom, fc2y, tagId, isDriving, 1.0);
            sys.add_constraint_equal(params.radius, fr, tagId, isDriving, 0, 1.0);
          }
        }
        break;
      }
    }
  }
}
