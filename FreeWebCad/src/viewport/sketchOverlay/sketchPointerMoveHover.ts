/**
 * 2D 草圖游標懸浮檢測、Fillet/Chamfer 預覽更新與欠定義拖曳求解節流排程
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchPointerMoveHover.ts
 */

import React from 'react';
import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchBSplineEntity,
  SketchConstraint,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';
import { findClosestEntityScreen, hitTestSketchEntityScreen } from '../interaction/hitTest';
import { FilletChamferTool } from '../tools/FilletChamferTool';
import { FilletableEntity } from '../tools/fillet/filletChamferMath';

/** 檢查游標懸浮是否處於可拖曳的幾何圖元或端點上 (供游標樣式 cursor-grab 判斷) */
export function isPointOverDraggable(
  sx: number,
  sy: number,
  rawPt: Point2D | null,
  entities: Record<string, SketchEntity>,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null
): boolean {
  const HOVER_THRESHOLD = 10;

  for (const ent of Object.values(entities)) {
    const checkPt = (pt: Point2D) => {
      const scr = sketchToScreen(pt);
      return Boolean(scr && Math.hypot(scr.x - sx, scr.y - sy) <= HOVER_THRESHOLD);
    };

    if (ent.type === 'POINT') {
      if (checkPt(ent.position)) return true;
    } else if (ent.type === 'LINE') {
      const l = ent as SketchLineEntity;
      if (checkPt(l.start) || checkPt(l.end)) return true;
    } else if (ent.type === 'CIRCLE') {
      const c = ent as SketchCircleEntity;
      if (checkPt(c.center) || checkPt({ x: c.center.x + c.radius, y: c.center.y })) return true;
    } else if (ent.type === 'ARC') {
      const a = ent as SketchArcEntity;
      if (checkPt(a.center) || checkPt(arcStartPoint(a)) || checkPt(arcEndPoint(a))) return true;
    } else if (ent.type === 'SLOT') {
      const s = ent as SketchSlotEntity;
      if (checkPt(s.center1) || checkPt(s.center2)) return true;
    } else if (ent.type === 'ELLIPSE') {
      const el = ent as SketchEllipseEntity;
      const cos = Math.cos(el.rotation);
      const sin = Math.sin(el.rotation);
      const a = el.majorRadius;
      const b = el.minorRadius;
      const c = Math.sqrt(Math.max(0, Math.abs(a * a - b * b)));
      const fLocal = a >= b ? { x: c, y: 0 } : { x: 0, y: c };
      if (
        checkPt(el.center) ||
        checkPt({ x: el.center.x + a * cos, y: el.center.y + a * sin }) ||
        checkPt({ x: el.center.x - a * cos, y: el.center.y - a * sin }) ||
        checkPt({ x: el.center.x - b * sin, y: el.center.y + b * cos }) ||
        checkPt({ x: el.center.x + b * sin, y: el.center.y - b * cos }) ||
        checkPt({
          x: el.center.x + fLocal.x * cos - fLocal.y * sin,
          y: el.center.y + fLocal.x * sin + fLocal.y * cos,
        })
      ) {
        return true;
      }
    } else if (ent.type === 'ARC_OF_ELLIPSE') {
      const ael = ent as SketchArcOfEllipseEntity;
      const cos = Math.cos(ael.rotation);
      const sin = Math.sin(ael.rotation);
      const evalAng = (ang: number): Point2D => {
        const lx = ael.majorRadius * Math.cos(ang);
        const ly = ael.minorRadius * Math.sin(ang);
        return { x: ael.center.x + lx * cos - ly * sin, y: ael.center.y + lx * sin + ly * cos };
      };
      if (checkPt(ael.center) || checkPt(evalAng(ael.startAngle)) || checkPt(evalAng(ael.endAngle))) {
        return true;
      }
    } else if (ent.type === 'PARABOLA' || ent.type === 'ARC_OF_PARABOLA') {
      const par = ent as SketchParabolaEntity | SketchArcOfParabolaEntity;
      const cos = Math.cos(par.rotation);
      const sin = Math.sin(par.rotation);
      const focus = { x: par.vertex.x + par.focalLength * cos, y: par.vertex.y + par.focalLength * sin };
      if (checkPt(par.vertex) || checkPt(focus)) return true;
      if ('startParam' in par) {
        const evalPar = (v: number): Point2D => {
          const u = (v * v) / (4 * Math.max(1e-4, par.focalLength));
          return { x: par.vertex.x + u * cos - v * sin, y: par.vertex.y + u * sin + v * cos };
        };
        if (checkPt(evalPar(par.startParam)) || checkPt(evalPar(par.endParam))) return true;
      }
    } else if (ent.type === 'HYPERBOLA' || ent.type === 'ARC_OF_HYPERBOLA') {
      const hyp = ent as SketchHyperbolaEntity | SketchArcOfHyperbolaEntity;
      const cos = Math.cos(hyp.rotation);
      const sin = Math.sin(hyp.rotation);
      const c = Math.hypot(hyp.majorRadius, hyp.minorRadius);
      if (
        checkPt(hyp.center) ||
        checkPt({ x: hyp.center.x + c * cos, y: hyp.center.y + c * sin })
      ) {
        return true;
      }
      if ('startParam' in hyp) {
        const evalHyp = (t: number): Point2D => {
          const lx = hyp.majorRadius * Math.cosh(t);
          const ly = hyp.minorRadius * Math.sinh(t);
          return { x: hyp.center.x + lx * cos - ly * sin, y: hyp.center.y + lx * sin + ly * cos };
        };
        if (checkPt(evalHyp(hyp.startParam)) || checkPt(evalHyp(hyp.endParam))) return true;
      }
    } else if (ent.type === 'BSPLINE') {
      const bsp = ent as SketchBSplineEntity;
      if (bsp.poles.some((pole) => checkPt(pole))) return true;
    }

    if (
      hitTestSketchEntityScreen(ent, { x: sx, y: sy }, {
        thresholdPixels: HOVER_THRESHOLD,
        sketchToScreen,
        sketchCursor: rawPt,
      })
    ) {
      return true;
    }
  }

  return false;
}

/** FILLET / CHAMFER 游標懸浮即時預覽更新 */
export function updateFilletChamferHoverPreview(params: {
  activeTool: string;
  effectivePt: Point2D;
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  selectedEntityIds: string[];
  filletRadius: number;
  filletPreserveCorner: boolean;
  chamferMode: 'EQUAL_DISTANCE' | 'DISTANCE_DISTANCE' | 'ANGLE_DISTANCE';
  chamferDistance: number;
  chamferDistance2: number;
  chamferAngle: number;
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null;
}) {
  const {
    activeTool,
    effectivePt,
    entities,
    constraints,
    selectedEntityIds,
    filletRadius,
    filletPreserveCorner,
    chamferMode,
    chamferDistance,
    chamferDistance2,
    chamferAngle,
    sketchToScreen,
  } = params;

  const selectedCurves = selectedEntityIds
    .map((id) => entities[id])
    .filter((item): item is FilletableEntity =>
      Boolean(
        item &&
          (item.type === 'LINE' || item.type === 'ARC' || item.type === 'CIRCLE')
      )
    );

  if (selectedCurves.length >= 2) return;

  const hoverScreen = sketchToScreen(effectivePt);
  const HOVER_THRESHOLD = 14;
  const chamferD2 =
    chamferMode === 'EQUAL_DISTANCE'
      ? chamferDistance
      : chamferDistance2 > 0
      ? chamferDistance2
      : chamferDistance * Math.tan((chamferAngle * Math.PI) / 180);

  let updatedPreview = false;

  if (hoverScreen) {
    // 1. 優先檢測懸浮角隅
    const corners = FilletChamferTool.findCorners(entities);
    let hitCorner = null;
    let bestCornerDist = HOVER_THRESHOLD;
    for (const c of corners) {
      const sc = sketchToScreen(c.point);
      if (!sc) continue;
      const d = Math.hypot(hoverScreen.x - sc.x, hoverScreen.y - sc.y);
      if (d <= bestCornerDist) {
        bestCornerDist = d;
        hitCorner = c;
      }
    }

    if (hitCorner) {
      updatedPreview = true;
      try {
        if (activeTool === 'FILLET') {
          const res = FilletChamferTool.executeFillet(
            hitCorner.entity1,
            hitCorner.entity2,
            filletRadius,
            constraints,
            { preserveCorner: filletPreserveCorner, hintPoint: effectivePt }
          );
          if (res) {
            FilletChamferTool.setActiveFilletPreview({
              newArc: res.newArc,
              trimmedEntities: res.trimmedEntities,
              errorReason: null,
              cursorPoint: effectivePt,
            });
          } else {
            FilletChamferTool.setActiveFilletPreview({
              errorReason: FilletChamferTool.diagnoseFilletFailure(
                hitCorner.entity1,
                hitCorner.entity2,
                filletRadius
              ),
              cursorPoint: effectivePt,
            });
          }
        } else if (hitCorner.entity1.type === 'LINE' && hitCorner.entity2.type === 'LINE') {
          const chamferOpts = {
            preserveCorner: filletPreserveCorner,
            mode: (chamferMode === 'DISTANCE_DISTANCE' ? 'TWO_DISTANCES' : chamferMode) as 'EQUAL_DISTANCE' | 'TWO_DISTANCES' | 'ANGLE_DISTANCE',
            angleDeg: chamferAngle,
          };
          const res = FilletChamferTool.executeChamfer(
            hitCorner.entity1,
            hitCorner.entity2,
            chamferDistance,
            chamferD2,
            constraints,
            chamferOpts
          );
          if (res) {
            FilletChamferTool.setActiveFilletPreview({
              newChamferLine: res.newChamferLine,
              trimmedEntities: res.trimmedEntities,
              errorReason: null,
              cursorPoint: effectivePt,
            });
          } else {
            FilletChamferTool.setActiveFilletPreview({
              errorReason: FilletChamferTool.diagnoseChamferFailure(
                hitCorner.entity1,
                hitCorner.entity2,
                chamferDistance,
                chamferD2,
                chamferOpts
              ),
              cursorPoint: effectivePt,
            });
          }
        }
      } catch (err) {
        FilletChamferTool.setActiveFilletPreview({
          errorReason: (err as Error).message,
          cursorPoint: effectivePt,
        });
      }
    } else if (selectedCurves.length === 1) {
      // 2. 若已選取第一條曲線，檢查游標懸浮距離最近之第二條曲線
      const firstCurve = selectedCurves[0];
      const closestSecond = findClosestEntityScreen(
        entities,
        hoverScreen,
        sketchToScreen,
        HOVER_THRESHOLD,
        (ent) =>
          !ent.isConstruction &&
          ent.id !== firstCurve.id &&
          (ent.type === 'LINE' ||
            ((ent.type === 'ARC' || ent.type === 'CIRCLE') && activeTool === 'FILLET'))
      );
      const hoveredSecond = closestSecond ? (closestSecond.entity as FilletableEntity) : null;

      if (hoveredSecond) {
        updatedPreview = true;
        try {
          if (activeTool === 'FILLET') {
            const res = FilletChamferTool.executeFillet(
              firstCurve,
              hoveredSecond,
              filletRadius,
              constraints,
              { preserveCorner: filletPreserveCorner, hintPoint: effectivePt }
            );
            if (res) {
              FilletChamferTool.setActiveFilletPreview({
                newArc: res.newArc,
                trimmedEntities: res.trimmedEntities,
                errorReason: null,
                cursorPoint: effectivePt,
              });
            } else {
              FilletChamferTool.setActiveFilletPreview({
                errorReason: FilletChamferTool.diagnoseFilletFailure(
                  firstCurve,
                  hoveredSecond,
                  filletRadius
                ),
                cursorPoint: effectivePt,
              });
            }
          } else if (firstCurve.type === 'LINE' && hoveredSecond.type === 'LINE') {
            const chamferOpts = {
              preserveCorner: filletPreserveCorner,
              mode: (chamferMode === 'DISTANCE_DISTANCE' ? 'TWO_DISTANCES' : chamferMode) as 'EQUAL_DISTANCE' | 'TWO_DISTANCES' | 'ANGLE_DISTANCE',
              angleDeg: chamferAngle,
            };
            const res = FilletChamferTool.executeChamfer(
              firstCurve,
              hoveredSecond,
              chamferDistance,
              chamferD2,
              constraints,
              chamferOpts
            );
            if (res) {
              FilletChamferTool.setActiveFilletPreview({
                newChamferLine: res.newChamferLine,
                trimmedEntities: res.trimmedEntities,
                errorReason: null,
                cursorPoint: effectivePt,
              });
            } else {
              FilletChamferTool.setActiveFilletPreview({
                errorReason: FilletChamferTool.diagnoseChamferFailure(
                  firstCurve,
                  hoveredSecond,
                  chamferDistance,
                  chamferD2,
                  chamferOpts
                ),
                cursorPoint: effectivePt,
              });
            }
          } else if (activeTool === 'CHAMFER') {
            FilletChamferTool.setActiveFilletPreview({
              errorReason: '草圖倒角目前僅支援直線圖元',
              cursorPoint: effectivePt,
            });
          }
        } catch (err) {
          FilletChamferTool.setActiveFilletPreview({
            errorReason: (err as Error).message,
            cursorPoint: effectivePt,
          });
        }
      }
    }
  }

  if (!updatedPreview && FilletChamferTool.getActiveFilletPreview()) {
    FilletChamferTool.setActiveFilletPreview(null);
  }
}

/** 欠定義圖元拖曳求解節流調度器 (In-Flight RPC 鎖) */
export function scheduleDragSolve(
  entityId: string,
  subIndex: number,
  x: number,
  y: number,
  dragInFlightRef: React.MutableRefObject<boolean>,
  pendingDragTargetRef: React.MutableRefObject<{ entityId: string; subIndex: number; x: number; y: number } | null>,
  dragSolve: (id: string, sub: number, tx: number, ty: number) => Promise<unknown>
) {
  if (dragInFlightRef.current) {
    pendingDragTargetRef.current = { entityId, subIndex, x, y };
    return;
  }
  dragInFlightRef.current = true;
  dragSolve(entityId, subIndex, x, y)
    .catch(() => {})
    .finally(() => {
      dragInFlightRef.current = false;
      if (pendingDragTargetRef.current) {
        const next = pendingDragTargetRef.current;
        pendingDragTargetRef.current = null;
        scheduleDragSolve(
          next.entityId,
          next.subIndex,
          next.x,
          next.y,
          dragInFlightRef,
          pendingDragTargetRef,
          dragSolve
        );
      }
    });
}
