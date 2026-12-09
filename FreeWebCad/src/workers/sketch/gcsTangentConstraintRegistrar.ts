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

import { SketchConstraint, ConstraintTarget } from '../../types/sketch';
import type { GCSMapper, TargetPointCoords } from './GCSMapper';


export function registerTangentConstraint(
  mapper: GCSMapper,
  t1: ConstraintTarget,
  t2: ConstraintTarget,
  tagId: number,
  driving: boolean,
  allConstraints: Record<string, SketchConstraint> = {}
): void {
  const sys = mapper.sys;
  let sharedSub1: number | undefined =
    t1.subIndex === 0 || t1.subIndex === 1 ? t1.subIndex : undefined;
  let sharedSub2: number | undefined =
    t2.subIndex === 0 || t2.subIndex === 1 ? t2.subIndex : undefined;

  if (sharedSub1 === undefined || sharedSub2 === undefined) {
    for (const c of Object.values(allConstraints)) {
      if (c.isActive === false) continue;
      if (c.type === 'COINCIDENT' && c.targets.length >= 2) {
        const ct1 = c.targets[0];
        const ct2 = c.targets[1];
        if (
          ct1.entityId === t1.entityId &&
          ct2.entityId === t2.entityId &&
          (ct1.subIndex === 0 || ct1.subIndex === 1) &&
          (ct2.subIndex === 0 || ct2.subIndex === 1)
        ) {
          sharedSub1 = ct1.subIndex;
          sharedSub2 = ct2.subIndex;
          break;
        }
        if (
          ct2.entityId === t1.entityId &&
          ct1.entityId === t2.entityId &&
          (ct2.subIndex === 0 || ct2.subIndex === 1) &&
          (ct1.subIndex === 0 || ct1.subIndex === 1)
        ) {
          sharedSub1 = ct2.subIndex;
          sharedSub2 = ct1.subIndex;
          break;
        }
      }
    }
  }

  const l1 = mapper.getTargetLine(t1);
  const l2 = mapper.getTargetLine(t2);
  const p1Params = mapper.getEntityParams(t1.entityId);
  const p2Params = mapper.getEntityParams(t2.entityId);

  if (l1 && p1Params && p2Params && p2Params.startAngle !== undefined && sharedSub1 !== undefined && sharedSub2 !== undefined) {
    const lp1 = mapper.makePointGeom(p1Params.startX, p1Params.startY);
    const lp2 = mapper.makePointGeom(p1Params.endX, p1Params.endY);
    const centerPt = mapper.makePointGeom(p2Params.centerX, p2Params.centerY);
    const touchPt =
      sharedSub2 === 0
        ? mapper.makePointGeom(p2Params.startX, p2Params.startY)
        : mapper.makePointGeom(p2Params.endX, p2Params.endY);
    sys.add_constraint_perpendicular_pppp(lp1, lp2, centerPt, touchPt, tagId, driving, 1.0);
    return;
  }

  if (l2 && p2Params && p1Params && p1Params.startAngle !== undefined && sharedSub1 !== undefined && sharedSub2 !== undefined) {
    const lp1 = mapper.makePointGeom(p2Params.startX, p2Params.startY);
    const lp2 = mapper.makePointGeom(p2Params.endX, p2Params.endY);
    const centerPt = mapper.makePointGeom(p1Params.centerX, p1Params.centerY);
    const touchPt =
      sharedSub1 === 0
        ? mapper.makePointGeom(p1Params.startX, p1Params.startY)
        : mapper.makePointGeom(p1Params.endX, p1Params.endY);
    sys.add_constraint_perpendicular_pppp(lp1, lp2, centerPt, touchPt, tagId, driving, 1.0);
    return;
  }

  if (
    p1Params?.startAngle !== undefined &&
    p2Params?.startAngle !== undefined &&
    sharedSub1 !== undefined &&
    sharedSub2 !== undefined
  ) {
    const end1X = sharedSub1 === 0 ? p1Params.startX : p1Params.endX;
    const end1Y = sharedSub1 === 0 ? p1Params.startY : p1Params.endY;
    const end2X = sharedSub2 === 0 ? p2Params.startX : p2Params.endX;
    const end2Y = sharedSub2 === 0 ? p2Params.startY : p2Params.endY;
    const radLine1 = mapper.makeLineGeom(p1Params.centerX, p1Params.centerY, end1X, end1Y);
    const radLine2 = mapper.makeLineGeom(p2Params.centerX, p2Params.centerY, end2X, end2Y);
    sys.add_constraint_parallel(radLine1, radLine2, tagId, driving, 1.0);
    return;
  }

  // 若為端點透過 POINT_ON_CURVE 附著於目標曲線（如 圓角弧端點/線端點 附著於整圓），
  // 以「接觸點法線垂直/平行」取代全域 tangent_cc/tangent_lc，避免與 POINT_ON_CURVE 產生 Jacobian 冗餘奇異
  let pocTouchOn1Sub: number | undefined;
  let pocTouchOn2Sub: number | undefined;
  for (const c of Object.values(allConstraints)) {
    if (c.isActive === false || c.type !== 'POINT_ON_CURVE' || c.targets.length < 2) continue;
    const [ptTarget, curveTarget] = c.targets;
    if (
      ptTarget.entityId === t1.entityId &&
      curveTarget.entityId === t2.entityId &&
      (ptTarget.subIndex === 0 || ptTarget.subIndex === 1)
    ) {
      pocTouchOn1Sub = ptTarget.subIndex;
      break;
    }
    if (
      ptTarget.entityId === t2.entityId &&
      curveTarget.entityId === t1.entityId &&
      (ptTarget.subIndex === 0 || ptTarget.subIndex === 1)
    ) {
      pocTouchOn2Sub = ptTarget.subIndex;
      break;
    }
  }

  if (pocTouchOn1Sub !== undefined && p1Params && p2Params && p2Params.centerX !== undefined) {
    const touchX = pocTouchOn1Sub === 0 ? p1Params.startX : p1Params.endX;
    const touchY = pocTouchOn1Sub === 0 ? p1Params.startY : p1Params.endY;
    if (l1) {
      const lp1 = mapper.makePointGeom(p1Params.startX, p1Params.startY);
      const lp2 = mapper.makePointGeom(p1Params.endX, p1Params.endY);
      const centerPt = mapper.makePointGeom(p2Params.centerX, p2Params.centerY);
      const touchPt = mapper.makePointGeom(touchX, touchY);
      sys.add_constraint_perpendicular_pppp(lp1, lp2, centerPt, touchPt, tagId, driving, 1.0);
      return;
    }
    if (p1Params.centerX !== undefined && touchX !== undefined && touchY !== undefined) {
      const radLine1 = mapper.makeLineGeom(p1Params.centerX, p1Params.centerY, touchX, touchY);
      const radLine2 = mapper.makeLineGeom(p2Params.centerX, p2Params.centerY, touchX, touchY);
      sys.add_constraint_parallel(radLine1, radLine2, tagId, driving, 1.0);
      return;
    }
  }

  if (pocTouchOn2Sub !== undefined && p1Params && p2Params && p1Params.centerX !== undefined) {
    const touchX = pocTouchOn2Sub === 0 ? p2Params.startX : p2Params.endX;
    const touchY = pocTouchOn2Sub === 0 ? p2Params.startY : p2Params.endY;
    if (l2) {
      const lp1 = mapper.makePointGeom(p2Params.startX, p2Params.startY);
      const lp2 = mapper.makePointGeom(p2Params.endX, p2Params.endY);
      const centerPt = mapper.makePointGeom(p1Params.centerX, p1Params.centerY);
      const touchPt = mapper.makePointGeom(touchX, touchY);
      sys.add_constraint_perpendicular_pppp(lp1, lp2, centerPt, touchPt, tagId, driving, 1.0);
      return;
    }
    if (p2Params.centerX !== undefined && touchX !== undefined && touchY !== undefined) {
      const radLine1 = mapper.makeLineGeom(p1Params.centerX, p1Params.centerY, touchX, touchY);
      const radLine2 = mapper.makeLineGeom(p2Params.centerX, p2Params.centerY, touchX, touchY);
      sys.add_constraint_parallel(radLine1, radLine2, tagId, driving, 1.0);
      return;
    }
  }

  const c1 = mapper.getCircleOrArcAsCircle(t1);
  const c2 = mapper.getCircleOrArcAsCircle(t2);
  if (l1 && c2) {
    sys.add_constraint_tangent_lc(l1, c2, tagId, driving, 1.0);
    return;
  }

  if (c1 && l2) {
    sys.add_constraint_tangent_lc(l2, c1, tagId, driving, 1.0);
    return;
  }

  if (c1 && c2) {
    sys.add_constraint_tangent_cc(c1, c2, tagId, driving, 1.0);
    return;
  }
}

export function findSharedPoint(
  mapper: GCSMapper,
  t1: ConstraintTarget,
  t2: ConstraintTarget,
  allConstraints: Record<string, SketchConstraint> = {}
): TargetPointCoords | null {
  const p1 = mapper.getTargetPoint(t1);
  const p2 = mapper.getTargetPoint(t2);
  if (p1 && p2 && p1.xParam === p2.xParam && p1.yParam === p2.yParam) {
    return p1;
  }

  for (const c of Object.values(allConstraints)) {
    if (c.isActive === false) continue;
    if (c.type === 'COINCIDENT' && c.targets.length >= 2) {
      const ct1 = c.targets[0];
      const ct2 = c.targets[1];
      if (
        (ct1.entityId === t1.entityId && ct2.entityId === t2.entityId) ||
        (ct2.entityId === t1.entityId && ct1.entityId === t2.entityId)
      ) {
        const pt = ct1.entityId === t1.entityId ? mapper.getTargetPoint(ct1) : mapper.getTargetPoint(ct2);
        if (pt) return pt;
      }
    }
  }

  const subs = [0, 1];
  for (const s1 of subs) {
    const pt1 = mapper.getTargetPoint({ entityId: t1.entityId, subIndex: s1 });
    if (!pt1) continue;
    for (const s2 of subs) {
      const pt2 = mapper.getTargetPoint({ entityId: t2.entityId, subIndex: s2 });
      if (!pt2) continue;
      const dx = mapper.sys.get_p_param(pt1.xParam) - mapper.sys.get_p_param(pt2.xParam);
      const dy = mapper.sys.get_p_param(pt1.yParam) - mapper.sys.get_p_param(pt2.yParam);
      if (Math.hypot(dx, dy) < 1e-4) {
        return pt1;
      }
    }
  }

  return null;
}

