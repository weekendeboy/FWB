/**
 * 2D 曲線與特殊圖元繪製工具 (POINT, ELLIPSE, ARC_OF_ELLIPSE, PARABOLA, BSPLINE, POLYGON, SLOT)
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchDrawCurveTools.ts
 */

import {
  Point2D,
  SketchPointEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchBSplineEntity,
  SketchConstraint,
  SnapInference,
} from '../../types/sketch';
import {
  decomposeStraightSlot,
  generateArcSlot,
  generate3PointArcSlot,
  arcFromStartEndAndPoint,
} from '../../utils/sketchGeometry';
import { buildSnapConstraintsForPoint } from '../interaction/snapInference';
import { SketchToolActionContext, generateId } from './sketchOverlayTypes';

const curveToolSnapsMap = new WeakMap<object, Array<SnapInference | null>>();

function pushToolSnap(tool: object, snap: SnapInference | null | undefined, reset = false): void {
  const list = reset ? [] : [...(curveToolSnapsMap.get(tool) ?? [])];
  list.push(snap ? { ...snap } : null);
  curveToolSnapsMap.set(tool, list);
}

export function clearToolSnapHistory(tool: object): void {
  curveToolSnapsMap.delete(tool);
}

/**
 * 去除 B-Spline 雙擊結束或重複點擊時於尾部產生的重疊控制點，並重整均勻節點與重數向量
 */
export function deduplicateTrailingBSplinePoles(
  entity: SketchBSplineEntity,
  tolerance = 1e-3
): SketchBSplineEntity {
  if (!entity.poles || entity.poles.length <= 2) {
    return entity;
  }
  const nextPoles = [...entity.poles];
  while (nextPoles.length > 2) {
    const last = nextPoles[nextPoles.length - 1];
    const prev = nextPoles[nextPoles.length - 2];
    if (Math.hypot(last.x - prev.x, last.y - prev.y) <= tolerance) {
      nextPoles.pop();
    } else {
      break;
    }
  }
  if (nextPoles.length === entity.poles.length) {
    return entity;
  }

  const nextDegree = Math.max(1, Math.min(entity.degree, nextPoles.length - 1));
  const nextWeights =
    entity.weights && entity.weights.length === entity.poles.length
      ? entity.weights.slice(0, nextPoles.length)
      : undefined;

  let nextKnots: number[] | undefined = entity.knots;
  let nextMults: number[] | undefined = entity.mults;
  if (entity.periodic) {
    nextKnots = undefined;
    nextMults = undefined;
  } else if (entity.mults !== undefined) {
    const spanCount = Math.max(1, nextPoles.length - nextDegree);
    nextKnots = Array.from({ length: spanCount + 1 }, (_, i) => i / spanCount);
    nextMults = nextKnots.map((_, i) =>
      i === 0 || i === nextKnots!.length - 1 ? nextDegree + 1 : 1
    );
  } else {
    // 含扁平 knots 且無 mults，或兩者皆為 undefined 時一併重設由 buildClampedKnotVector 重算
    nextKnots = undefined;
    nextMults = undefined;
  }

  return {
    ...entity,
    poles: nextPoles,
    degree: nextDegree,
    weights: nextWeights,
    knots: nextKnots,
    mults: nextMults,
  };
}

/**
 * 取出並消費已記錄的 B-Spline 控制點鎖點記錄，轉為對應控制點之幾何約束
 */
export function consumeBSplineSnapConstraints(
  tool: object,
  entityId: string,
  poleCount: number
): SketchConstraint[] {
  const snaps = curveToolSnapsMap.get(tool) ?? [];
  curveToolSnapsMap.delete(tool);
  const out: SketchConstraint[] = [];
  const limit = Math.min(poleCount, snaps.length);
  for (let i = 0; i < limit; i++) {
    const snap = snaps[i];
    if (snap) {
      out.push(...buildSnapConstraintsForPoint({ entityId, subIndex: i }, snap));
    }
  }
  return out;
}

export function handleDrawCurveToolsPointerDown(ctx: SketchToolActionContext): boolean {
  const {
    activeTool,
    pt,
    activeSnapState,
    isConstructionMode,
    slotMode,
    polygonSides,
    polygonMode,
    drawState,
    pushSketchSnapshot,
    addEntity,
    addEntities,
    addConstraints,
    solveSketch,
    setStatusMessage,
    ellipseTool,
    partialEllipseTool,
    parabolaTool,
    bsplineTool,
  } = ctx;

  const {
    polyCenter,
    setPolyCenter,
    polyCenterSnap,
    setPolyCenterSnap,
    slotStep,
    setSlotStep,
    slotCenter1,
    setSlotCenter1,
    slotCenter1Snap,
    setSlotCenter1Snap,
    slotCenter2,
    setSlotCenter2,
    slotCenter2Snap,
    setSlotCenter2Snap,
    slotArcEnd,
    setSlotArcEnd,
  } = drawState;

    if (activeTool === 'POINT') {
      pushSketchSnapshot();
      const newPoint: SketchPointEntity = {
        id: generateId('point'),
        type: 'POINT',
        position: { ...pt },
        isConstruction: isConstructionMode,
      };
      addEntity(newPoint);

      const autoConstraints = buildSnapConstraintsForPoint(
        { entityId: newPoint.id, subIndex: 0 },
        activeSnapState
      );

      if (autoConstraints.length > 0) {
        addConstraints(autoConstraints);
        solveSketch().catch(() => {});
      }
      setStatusMessage(`已建立草圖點: (${pt.x.toFixed(2)}, ${pt.y.toFixed(2)})`);
      return true;
    }

    // 0.2 橢圓工具 (ELLIPSE)
    if (activeTool === 'ELLIPSE') {
      const savedCenterSnap = ellipseTool.centerSnap ?? activeSnapState;
      pushToolSnap(ellipseTool, activeSnapState, ellipseTool.step === 0);
      const res = ellipseTool.onMouseDown(pt, activeSnapState);
      if (res.entity) {
        const snaps = curveToolSnapsMap.get(ellipseTool) ?? [];
        curveToolSnapsMap.delete(ellipseTool);
        pushSketchSnapshot();
        res.entity.isConstruction = isConstructionMode;
        addEntity(res.entity);
        if (res.auxEntities && res.auxEntities.length > 0) {
          addEntities(res.auxEntities);
        }
        const newConstraints: SketchConstraint[] = [
          ...buildSnapConstraintsForPoint({ entityId: res.entity.id, subIndex: 2 }, snaps[0] ?? savedCenterSnap),
          ...buildSnapConstraintsForPoint({ entityId: res.entity.id, subIndex: 0 }, snaps[1]),
        ];
        if (newConstraints.length > 0) {
          addConstraints(newConstraints);
        }
        solveSketch().catch(() => {});
        setStatusMessage(`已建立橢圓: A=${res.entity.majorRadius.toFixed(1)} mm, B=${res.entity.minorRadius.toFixed(1)} mm`);
      } else {
        setStatusMessage(
          res.step === 1 ? '橢圓：請點擊確定長軸端點' : '橢圓：請點擊確定短軸端點'
        );
      }
      return true;
    }

    // 0.3 部分橢圓弧工具 (ARC_OF_ELLIPSE)
    if (activeTool === 'ARC_OF_ELLIPSE') {
      pushToolSnap(partialEllipseTool, activeSnapState, partialEllipseTool.step === 0);
      const res = partialEllipseTool.onMouseDown(pt, activeSnapState);
      if (res.entity) {
        const snaps = curveToolSnapsMap.get(partialEllipseTool) ?? [];
        curveToolSnapsMap.delete(partialEllipseTool);
        pushSketchSnapshot();
        res.entity.isConstruction = isConstructionMode;
        addEntity(res.entity);
        if (res.auxEntities && res.auxEntities.length > 0) {
          addEntities(res.auxEntities);
        }
        const newConstraints: SketchConstraint[] = [
          ...buildSnapConstraintsForPoint({ entityId: res.entity.id, subIndex: 2 }, snaps[0]),
          ...buildSnapConstraintsForPoint({ entityId: res.entity.id, subIndex: 0 }, snaps[1]),
          ...buildSnapConstraintsForPoint({ entityId: res.entity.id, subIndex: 1 }, snaps[3]),
        ];
        if (newConstraints.length > 0) {
          addConstraints(newConstraints);
        }
        solveSketch().catch(() => {});
        setStatusMessage(`已建立部分橢圓弧: A=${res.entity.majorRadius.toFixed(1)} mm, B=${res.entity.minorRadius.toFixed(1)} mm`);
      } else {
        const stepMsg = ['橢圓弧：請點擊確定中心點', '橢圓弧：請點擊確定長軸端點', '橢圓弧：請點擊確定短軸端點', '橢圓弧：請點擊確定掃掠終止端點'][res.step] || '橢圓弧繪製中';
        setStatusMessage(stepMsg);
      }
      return true;
    }

    // 0.4 拋物線工具 (PARABOLA)
    if (activeTool === 'PARABOLA') {
      pushToolSnap(parabolaTool, activeSnapState, parabolaTool.step === 0);
      const res = parabolaTool.onMouseDown(pt, activeSnapState);
      if (res.entity) {
        const snaps = curveToolSnapsMap.get(parabolaTool) ?? [];
        curveToolSnapsMap.delete(parabolaTool);
        pushSketchSnapshot();
        res.entity.isConstruction = isConstructionMode;
        addEntity(res.entity);
        const newConstraints: SketchConstraint[] = [
          ...buildSnapConstraintsForPoint({ entityId: res.entity.id, subIndex: 2 }, snaps[0]),
          ...buildSnapConstraintsForPoint({ entityId: res.entity.id, subIndex: 5 }, snaps[1]),
        ];
        if (newConstraints.length > 0) {
          addConstraints(newConstraints);
        }
        solveSketch().catch(() => {});
        setStatusMessage(`已建立拋物線弧: 焦距 p=${res.entity.focalLength.toFixed(1)} mm`);
      } else {
        const stepMsg = ['拋物線：請點擊確定頂點', '拋物線：請點擊確定對稱軸與焦距', '拋物線：請點擊確定弧長範圍'][res.step] || '拋物線繪製中';
        setStatusMessage(stepMsg);
      }
      return true;
    }

    // 0.5 B-Spline 工具 (BSPLINE)
    if (activeTool === 'BSPLINE') {
      const existingSnaps = curveToolSnapsMap.get(bsplineTool) ?? [];
      pushToolSnap(bsplineTool, activeSnapState, existingSnaps.length === 0);
      const res = bsplineTool.onMouseDown(pt, activeSnapState);
      if (res.entity) {
        const finalEntity = deduplicateTrailingBSplinePoles(res.entity);
        pushSketchSnapshot();
        finalEntity.isConstruction = isConstructionMode;
        addEntity(finalEntity);
        const snapConstraints = consumeBSplineSnapConstraints(
          bsplineTool,
          finalEntity.id,
          finalEntity.poles.length
        );
        if (snapConstraints.length > 0) {
          addConstraints(snapConstraints);
        }
        solveSketch().catch(() => {});
        setStatusMessage(`已建立 B-Spline 曲線: 階數=${finalEntity.degree}, 控制點=${finalEntity.poles.length}`);
      } else {
        setStatusMessage(`B-Spline：已放置 ${res.polesCount} 個控制點 (雙擊或 Enter 完成，Esc 取消)`);
      }
      return true;
    }

    // 4.5 正多邊形工具 (POLYGON)
    if (activeTool === 'POLYGON') {
      if (!polyCenter) {
        setPolyCenter(pt);
        setPolyCenterSnap(activeSnapState ? { ...activeSnapState } : null);
        setStatusMessage('正多邊形：指定外接/內切半徑點');
      } else {
        const C = polyCenter;
        const R = Math.hypot(pt.x - C.x, pt.y - C.y);
        const N = polygonSides;
        if (R > 1e-2 && N >= 3) {
          const theta0 = Math.atan2(pt.y - C.y, pt.x - C.x);
          const Rv = polygonMode === 'CIRCUMSCRIBED' ? R / Math.cos(Math.PI / N) : R;
          const startAngle = polygonMode === 'CIRCUMSCRIBED' ? theta0 - Math.PI / N : theta0;

          const vertices: Point2D[] = [];
          for (let i = 0; i < N; i++) {
            const a = startAngle + (2 * Math.PI * i) / N;
            vertices.push({
              x: C.x + Rv * Math.cos(a),
              y: C.y + Rv * Math.sin(a),
            });
          }

          pushSketchSnapshot();
          const lines: SketchLineEntity[] = [];
          for (let i = 0; i < N; i++) {
            const nextI = (i + 1) % N;
            lines.push({
              id: generateId('line'),
              type: 'LINE',
              start: vertices[i],
              end: vertices[nextI],
              isConstruction: isConstructionMode,
            });
          }

          const centerPt: SketchPointEntity = {
            id: generateId('point'),
            type: 'POINT',
            position: { ...C },
            isConstruction: true,
          };
          const refCircle: SketchCircleEntity = {
            id: generateId('circle'),
            type: 'CIRCLE',
            center: { ...C },
            radius: R,
            isConstruction: true,
          };

          addEntities([...lines, centerPt, refCircle]);

          const polyConstraints: SketchConstraint[] = [
            {
              id: generateId('c-coinc'),
              type: 'COINCIDENT',
              targets: [
                { entityId: centerPt.id, subIndex: 0 },
                { entityId: refCircle.id, subIndex: 2 },
              ],
              isDriving: true,
            },
            ...buildSnapConstraintsForPoint({ entityId: centerPt.id, subIndex: 0 }, polyCenterSnap),
            ...buildSnapConstraintsForPoint({ entityId: refCircle.id, subIndex: -1 }, activeSnapState, true),
          ];
          for (let i = 0; i < N; i++) {
            const nextI = (i + 1) % N;
            polyConstraints.push({
              id: generateId('c-coinc'),
              type: 'COINCIDENT',
              targets: [
                { entityId: lines[i].id, subIndex: 1 },
                { entityId: lines[nextI].id, subIndex: 0 },
              ],
              isDriving: true,
            });
            if (polygonMode === 'INSCRIBED') {
              polyConstraints.push({
                id: generateId('c-oncurve'),
                type: 'POINT_ON_CURVE',
                targets: [
                  { entityId: lines[i].id, subIndex: 0 },
                  { entityId: refCircle.id, subIndex: -1 },
                ],
                isDriving: true,
              });
            } else {
              polyConstraints.push({
                id: generateId('c-tangent'),
                type: 'TANGENT',
                targets: [
                  { entityId: lines[i].id, subIndex: -1 },
                  { entityId: refCircle.id, subIndex: -1 },
                ],
                isDriving: true,
              });
            }
          }
          const eqLenCount = polygonMode === 'CIRCUMSCRIBED' && N === 4 ? N - 2 : N - 1;
          for (let i = 1; i <= eqLenCount; i++) {
            polyConstraints.push({
              id: generateId('c-eqlen'),
              type: 'EQUAL_LENGTH',
              targets: [
                { entityId: lines[0].id, subIndex: -1 },
                { entityId: lines[i].id, subIndex: -1 },
              ],
              isDriving: true,
            });
          }
          if (polygonMode === 'CIRCUMSCRIBED' && N === 4) {
            polyConstraints.push({
              id: generateId('c-perp'),
              type: 'PERPENDICULAR',
              targets: [
                { entityId: lines[0].id, subIndex: -1 },
                { entityId: lines[1].id, subIndex: -1 },
              ],
              isDriving: true,
            });
          }

          addConstraints(polyConstraints);
          solveSketch().catch(() => {});
          setStatusMessage(`已建立正 ${N} 邊形 (${polygonMode === 'INSCRIBED' ? '內接' : '外切'})`);
        }
        setPolyCenter(null);
        setPolyCenterSnap(null);
      }
      return true;
    }

    // 5. 槽口工具 (SLOT: STRAIGHT / CENTER_STRAIGHT / ARC / 3POINT_ARC)
    if (activeTool === 'SLOT') {
      if (slotMode === '3POINT_ARC') {
        if (slotStep === 0) {
          setSlotCenter1(pt);
          setSlotCenter1Snap(activeSnapState ? { ...activeSnapState } : null);
          setSlotStep(1);
          setStatusMessage('三點圓弧槽口：指定中心圓弧終點');
        } else if (slotStep === 1 && slotCenter1) {
          const d = Math.hypot(pt.x - slotCenter1.x, pt.y - slotCenter1.y);
          if (d > 1) {
            setSlotCenter2(pt);
            setSlotCenter2Snap(activeSnapState ? { ...activeSnapState } : null);
            setSlotStep(2);
            setStatusMessage('三點圓弧槽口：指定弧上通過點 (曲率)');
          }
        } else if (slotStep === 2 && slotCenter1 && slotCenter2) {
          const arcGeom = arcFromStartEndAndPoint(slotCenter1, slotCenter2, pt);
          if (arcGeom) {
            setSlotArcEnd({ ...pt });
            setSlotStep(3);
            setStatusMessage('三點圓弧槽口：指定槽寬半徑');
          }
        } else if (slotStep === 3 && slotCenter1 && slotCenter2 && slotArcEnd) {
          const arcGeom = arcFromStartEndAndPoint(slotCenter1, slotCenter2, slotArcEnd);
          if (arcGeom) {
            const C = arcGeom.center;
            const rc = arcGeom.radius;
            const distFromC = Math.hypot(pt.x - C.x, pt.y - C.y);
            const r = Math.max(0.5, Math.min(rc - 0.5, Math.abs(distFromC - rc) || 5));

            pushSketchSnapshot();
            const slotRes = generate3PointArcSlot(slotCenter1, slotCenter2, slotArcEnd, r);
            addEntities(slotRes.entities);
            addConstraints(slotRes.constraints);
            solveSketch().catch(() => {});
            setStatusMessage(`已建立三點圓弧槽口 (中心弧 R: ${rc.toFixed(1)} mm, 槽半徑: ${r.toFixed(1)} mm)`);
          }

          setSlotStep(0);
          setSlotCenter1(null);
          setSlotCenter1Snap(null);
          setSlotCenter2(null);
          setSlotCenter2Snap(null);
          setSlotArcEnd(null);
        }
        return true;
      }

      if (slotMode === 'ARC') {
        if (slotStep === 0) {
          setSlotCenter1(pt);
          setSlotCenter1Snap(activeSnapState ? { ...activeSnapState } : null);
          setSlotStep(1);
          setStatusMessage('圓弧槽口：指定中心圓弧起點');
        } else if (slotStep === 1 && slotCenter1) {
          const rc = Math.hypot(pt.x - slotCenter1.x, pt.y - slotCenter1.y);
          if (rc > 2) {
            setSlotCenter2(pt);
            setSlotCenter2Snap(activeSnapState ? { ...activeSnapState } : null);
            setSlotStep(2);
            setStatusMessage('圓弧槽口：指定中心圓弧終點');
          }
        } else if (slotStep === 2 && slotCenter1 && slotCenter2) {
          const rc = Math.hypot(slotCenter2.x - slotCenter1.x, slotCenter2.y - slotCenter1.y);
          const theta1 = Math.atan2(slotCenter2.y - slotCenter1.y, slotCenter2.x - slotCenter1.x);
          const thetaRaw = Math.atan2(pt.y - slotCenter1.y, pt.x - slotCenter1.x);
          const sweep = ((thetaRaw - theta1) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          if (sweep > 0.05 && sweep < 2 * Math.PI - 0.05) {
            const theta2 = theta1 + sweep;
            setSlotArcEnd({
              x: slotCenter1.x + rc * Math.cos(theta2),
              y: slotCenter1.y + rc * Math.sin(theta2),
            });
            setSlotStep(3);
            setStatusMessage('圓弧槽口：指定槽寬半徑');
          }
        } else if (slotStep === 3 && slotCenter1 && slotCenter2 && slotArcEnd) {
          const C = slotCenter1;
          const rc = Math.hypot(slotCenter2.x - C.x, slotCenter2.y - C.y);
          const theta1 = Math.atan2(slotCenter2.y - C.y, slotCenter2.x - C.x);
          const thetaRaw = Math.atan2(slotArcEnd.y - C.y, slotArcEnd.x - C.x);
          const sweep = ((thetaRaw - theta1) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          const theta2 = theta1 + sweep;
          const distFromC = Math.hypot(pt.x - C.x, pt.y - C.y);
          const r = Math.max(0.5, Math.min(rc - 0.5, Math.abs(distFromC - rc) || 5));

          pushSketchSnapshot();
          const slotRes = generateArcSlot(C, rc, theta1, theta2, r);
          addEntities(slotRes.entities);
          addConstraints([
            ...slotRes.constraints,
            ...buildSnapConstraintsForPoint({ entityId: slotRes.centerArc.id, subIndex: 2 }, slotCenter1Snap),
            ...buildSnapConstraintsForPoint({ entityId: slotRes.centerArc.id, subIndex: 0 }, slotCenter2Snap),
          ]);
          solveSketch().catch(() => {});
          setStatusMessage(`已建立圓弧槽口 (中心弧 R: ${rc.toFixed(1)} mm, 槽半徑: ${r.toFixed(1)} mm)`);

          setSlotStep(0);
          setSlotCenter1(null);
          setSlotCenter1Snap(null);
          setSlotCenter2(null);
          setSlotCenter2Snap(null);
          setSlotArcEnd(null);
        }
        return true;
      }

      if (slotStep === 0) {
        setSlotCenter1(pt);
        setSlotCenter1Snap(activeSnapState ? { ...activeSnapState } : null);
        setSlotStep(1);
        setStatusMessage(
          slotMode === 'CENTER_STRAIGHT' ? '中心點直槽口：指定一端圓心' : '直槽口：指定第二圓心'
        );
      } else if (slotStep === 1) {
        const centerDist = Math.hypot(pt.x - slotCenter1!.x, pt.y - slotCenter1!.y);
        if (centerDist > 1e-2) {
          setSlotCenter2(pt);
          setSlotCenter2Snap(activeSnapState ? { ...activeSnapState } : null);
          setSlotStep(2);
          setStatusMessage('槽口：指定槽寬半徑');
        }
      } else if (slotStep === 2 && slotCenter1 && slotCenter2) {
        const c1 =
          slotMode === 'CENTER_STRAIGHT'
            ? { x: 2 * slotCenter1.x - slotCenter2.x, y: 2 * slotCenter1.y - slotCenter2.y }
            : slotCenter1;
        const c2 = slotCenter2;
        const dx = c2.x - c1.x;
        const dy = c2.y - c1.y;
        const len = Math.hypot(dx, dy);

        let radius = 10;
        if (len > 1e-4) {
          radius = Math.abs((pt.x - c1.x) * dy - (pt.y - c1.y) * dx) / len;
        }
        radius = Math.max(radius, 0.5);

        pushSketchSnapshot();

        // 槽口圖元拆解 (DEF-02, DEF-03, DEF-28): 分解為 2 條直線 + 2 條圓弧 + 1 條中心線 (+ 可選中心點)
        const isCenterMode = slotMode === 'CENTER_STRAIGHT';
        const isTracking = slotCenter2Snap?.isOriginTracking === true;
        const decomposed = decomposeStraightSlot(c1, c2, radius, {
          isCenterPoint: isCenterMode,
          isConstruction: isConstructionMode,
          autoInference: !isTracking,
          thresholdDeg: 5,
        });

        addEntities(decomposed.entities);

        const snapConstraints: SketchConstraint[] = [];
        if (isCenterMode && decomposed.midPoint) {
          snapConstraints.push(
            ...buildSnapConstraintsForPoint({ entityId: decomposed.midPoint.id, subIndex: 0 }, slotCenter1Snap),
            ...buildSnapConstraintsForPoint({ entityId: decomposed.rightArc.id, subIndex: 2 }, slotCenter2Snap)
          );
        } else {
          snapConstraints.push(
            ...buildSnapConstraintsForPoint({ entityId: decomposed.leftArc.id, subIndex: 2 }, slotCenter1Snap),
            ...buildSnapConstraintsForPoint({ entityId: decomposed.rightArc.id, subIndex: 2 }, slotCenter2Snap)
          );
        }

        const allSlotConstraints = [...decomposed.constraints, ...snapConstraints];
        if (allSlotConstraints.length > 0) {
          addConstraints(allSlotConstraints);
          solveSketch().catch(() => {});
        }
        setStatusMessage(
          isCenterMode
            ? `已建立中心點直槽口 (槽長: ${len.toFixed(2)} mm, 半徑: ${radius.toFixed(2)} mm)`
            : `已建立直槽口 (槽長: ${len.toFixed(2)} mm, 半徑: ${radius.toFixed(2)} mm)`
        );

        setSlotStep(0);
        setSlotCenter1(null);
        setSlotCenter1Snap(null);
        setSlotCenter2(null);
        setSlotCenter2Snap(null);
      }
      return true;
    }

  return false;
}
