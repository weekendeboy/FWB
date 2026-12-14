/**
 * 2D 幾何圖元繪製工具單擊狀態機 (LINE, RECT, CIRCLE, ARC)
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchDrawToolsHandler.ts
 */

import {
  Point2D,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchConstraint,
} from '../../types/sketch';
import {
  tangentArcFromPointAndDir,
  arcStartPoint,
  circleFromThreePoints,
  inferHorizontalOrVertical,
  generateRoundedRectangle,
  generateCenterRectangle,
} from '../../utils/sketchGeometry';
import { buildSnapConstraintsForPoint } from '../interaction/snapInference';
import { findClosestEntityScreen } from '../interaction/hitTest';
import { useSketchStore } from '../../store/useSketchStore';
import { SketchTextTool } from '../tools/SketchTextTool';
import { SketchToolActionContext, generateId } from './sketchOverlayTypes';
import { handleDrawCurveToolsPointerDown } from './sketchDrawCurveTools';
import { handleDrawArcToolsPointerDown } from './sketchDrawArcTools';

export function handleDrawToolsPointerDown(ctx: SketchToolActionContext): boolean {
  if (handleDrawCurveToolsPointerDown(ctx)) {
    return true;
  }
  if (handleDrawArcToolsPointerDown(ctx)) {
    return true;
  }

  if (ctx.activeTool === 'TEXT') {
    const store = useSketchStore.getState();
    const curDraft = SketchTextTool.getDraft();
    if (curDraft.pickingGuide) {
      const hit = findClosestEntityScreen(
        store.entities,
        { x: ctx.sx, y: ctx.sy },
        ctx.sketchToScreen,
        12,
        (ent) =>
          !ent.textGroupId &&
          (ent.type === 'LINE' || ent.type === 'ARC' || ent.type === 'CIRCLE')
      );
      if (hit) {
        const nextDraft = SketchTextTool.updateDraft({
          guideEntityId: hit.entity.id,
          pickingGuide: false,
        });
        if (nextDraft.editingGroupId) {
          store.addOrUpdateTextGroup({
            id: nextDraft.editingGroupId,
            text: nextDraft.text,
            origin: nextDraft.origin,
            height: nextDraft.height,
            charSpacingFactor: nextDraft.charSpacingFactor,
            italicAngleDeg: nextDraft.italicAngleDeg,
            alignment: nextDraft.alignment,
            angleDeg: nextDraft.angleDeg,
            guideEntityId: nextDraft.guideEntityId,
            reversePath: nextDraft.reversePath,
            offsetFromGuide: nextDraft.offsetFromGuide,
            fontSource: nextDraft.fontSource,
            customFontName: nextDraft.customFontName,
            customFontBase64: nextDraft.customFontBase64,
          });
          ctx.solveSketch().catch(() => {});
        }
        ctx.setStatusMessage(`已選取路徑導引曲線: ${hit.entity.type} (${hit.entity.id})`);
      } else {
        ctx.setStatusMessage('未點選到直線、圓弧或圓曲線，請重新點擊欲作為路徑之線條');
      }
      return true;
    }

    if (curDraft.text.trim().length > 0) {
      ctx.pushSketchSnapshot();
      const updatedDraft = SketchTextTool.updateDraft({
        origin: { x: ctx.pt.x, y: ctx.pt.y },
      });
      const saved = store.addOrUpdateTextGroup({
        id: updatedDraft.editingGroupId ?? undefined,
        text: updatedDraft.text,
        origin: updatedDraft.origin,
        height: updatedDraft.height,
        charSpacingFactor: updatedDraft.charSpacingFactor,
        italicAngleDeg: updatedDraft.italicAngleDeg,
        alignment: updatedDraft.alignment,
        angleDeg: updatedDraft.angleDeg,
        guideEntityId: updatedDraft.guideEntityId,
        reversePath: updatedDraft.reversePath,
        offsetFromGuide: updatedDraft.offsetFromGuide,
        fontSource: updatedDraft.fontSource,
        customFontName: updatedDraft.customFontName,
        customFontBase64: updatedDraft.customFontBase64,
      });
      SketchTextTool.updateDraft({ editingGroupId: saved.id });
      ctx.solveSketch().catch(() => {});
      ctx.setStatusMessage(
        `已放置文字「${saved.text}」於 (${ctx.pt.x.toFixed(1)}, ${ctx.pt.y.toFixed(1)})，可持續調整右側/左側面板或雙擊編輯`
      );
    }
    return true;
  }

  const allowAutoConstraints =
    !ctx.bypassAutoConstraints && useSketchStore.getState().autoConstraintsEnabled;

  const {
    activeTool,
    pt,
    activeSnapState,
    isConstructionMode,
    rectMode,
    rectCornerRadius,
    circleMode,
    drawState,
    pushSketchSnapshot,
    addEntity,
    addEntities,
    addConstraints,
    solveSketch,
    setStatusMessage,
  } = ctx;

  const {
    lineStart,
    setLineStart,
    lineStartSnap,
    setLineStartSnap,
    polylineArcMode,
    setPolylineArcMode,
    polylineLastDir,
    setPolylineLastDir,
    polylineLastEntityId,
    setPolylineLastEntityId,
    polylineFirstPt,
    setPolylineFirstPt,
    rectStart,
    setRectStart,
    rectStartSnap,
    setRectStartSnap,
    circleCenter,
    setCircleCenter,
    circleCenterSnap,
    setCircleCenterSnap,
    circle3Step,
    setCircle3Step,
    circle3Pt1,
    setCircle3Pt1,
    circle3Pt1Snap,
    setCircle3Pt1Snap,
    circle3Pt2,
    setCircle3Pt2,
    circle3Pt2Snap,
    setCircle3Pt2Snap,
    rect3Step,
    setRect3Step,
    rect3Pt1,
    setRect3Pt1,
    rect3Pt1Snap,
    setRect3Pt1Snap,
    rect3Pt2,
    setRect3Pt2,
    rect3Pt2Snap,
    setRect3Pt2Snap,
  } = drawState;

    if (activeTool === 'LINE') {
      if (!lineStart) {
        // 第一點：起點確定
        setLineStart(pt);
        setLineStartSnap(activeSnapState ? { ...activeSnapState } : null);
        setPolylineFirstPt(pt);
        setPolylineArcMode(false);
        setPolylineLastDir(null);
        setPolylineLastEntityId(null);
        setStatusMessage(`直線起點: (${pt.x.toFixed(2)}, ${pt.y.toFixed(2)}) (接合中可按 A 切換相切弧)`);
      } else {
        const dist = Math.hypot(pt.x - lineStart.x, pt.y - lineStart.y);
        if (dist > 1e-3) {
          if (polylineArcMode && polylineLastDir) {
            const arcData = tangentArcFromPointAndDir(lineStart, polylineLastDir, pt);
            if (arcData) {
              pushSketchSnapshot();
              const newArc: SketchArcEntity = {
                id: generateId('arc'),
                type: 'ARC',
                center: arcData.center,
                radius: arcData.radius,
                startAngle: arcData.startAngle,
                endAngle: arcData.endAngle,
                isConstruction: isConstructionMode,
              };
              addEntity(newArc);

              const sp = arcStartPoint(newArc);
              const newArcStartSub = Math.hypot(sp.x - lineStart.x, sp.y - lineStart.y) < 1e-3 ? 0 : 1;
              const newArcEndSub = newArcStartSub === 0 ? 1 : 0;

              const autoConstraints: SketchConstraint[] = [
                ...buildSnapConstraintsForPoint({ entityId: newArc.id, subIndex: newArcStartSub }, lineStartSnap),
                ...buildSnapConstraintsForPoint({ entityId: newArc.id, subIndex: newArcEndSub }, activeSnapState),
              ];
              if (polylineLastEntityId && allowAutoConstraints) {
                autoConstraints.push({
                  id: generateId('c-tangent'),
                  type: 'TANGENT',
                  targets: [
                    { entityId: newArc.id, subIndex: -1 },
                    { entityId: polylineLastEntityId, subIndex: -1 },
                  ],
                  isDriving: true,
                });
              }
              if (autoConstraints.length > 0) {
                addConstraints(autoConstraints);
                solveSketch().catch(() => {});
              }

              const isClosed =
                polylineFirstPt !== null &&
                Math.hypot(pt.x - polylineFirstPt.x, pt.y - polylineFirstPt.y) < 1e-3;
              if (isClosed) {
                setLineStart(null);
                setLineStartSnap(null);
                setPolylineArcMode(false);
                setPolylineLastDir(null);
                setPolylineLastEntityId(null);
                setPolylineFirstPt(null);
                setStatusMessage('已建立相切弧並閉合折線');
              } else {
                const exitDir =
                  newArcEndSub === 1
                    ? { x: -Math.sin(newArc.endAngle), y: Math.cos(newArc.endAngle) }
                    : { x: Math.sin(newArc.startAngle), y: -Math.cos(newArc.startAngle) };
                setLineStart(pt);
                setLineStartSnap({
                  point: pt,
                  type: 'ENDPOINT',
                  targetEntityId: newArc.id,
                  targetSubIndex: newArcEndSub,
                });
                setPolylineLastDir(exitDir);
                setPolylineLastEntityId(newArc.id);
                setPolylineArcMode(false);
                setStatusMessage(`已建立折線相切弧 (R: ${arcData.radius.toFixed(2)} mm)，按 A 可再次切換弧`);
              }
            }
          } else {
            pushSketchSnapshot();
            const newLine: SketchLineEntity = {
              id: generateId('line'),
              type: 'LINE',
              start: { ...lineStart },
              end: { ...pt },
              isConstruction: isConstructionMode,
            };
            addEntity(newLine);

            const autoConstraints: SketchConstraint[] = [
              ...buildSnapConstraintsForPoint({ entityId: newLine.id, subIndex: 0 }, lineStartSnap),
              ...buildSnapConstraintsForPoint({ entityId: newLine.id, subIndex: 1 }, activeSnapState),
            ];
            const isOppositeQuadrantSameAxis =
              lineStartSnap?.type === 'QUADRANT' &&
              activeSnapState?.type === 'QUADRANT' &&
              lineStartSnap.targetEntityId === activeSnapState.targetEntityId &&
              lineStartSnap.quadrantAxis === activeSnapState.quadrantAxis;

            if (!isOppositeQuadrantSameAxis && allowAutoConstraints) {
              if (
                activeSnapState?.guideHorizontal === true ||
                activeSnapState?.secondaryConstraint === 'HORIZONTAL' ||
                (!activeSnapState?.targetEntityId &&
                  activeSnapState?.type === 'HORIZONTAL' &&
                  activeSnapState?.isSelfAlignment === true &&
                  !activeSnapState?.isOriginTracking)
              ) {
                autoConstraints.push({
                  id: generateId('c-horiz'),
                  type: 'HORIZONTAL',
                  targets: [{ entityId: newLine.id, subIndex: -1 }],
                  isDriving: true,
                });
              } else if (
                activeSnapState?.guideVertical === true ||
                activeSnapState?.secondaryConstraint === 'VERTICAL' ||
                (!activeSnapState?.targetEntityId &&
                  activeSnapState?.type === 'VERTICAL' &&
                  activeSnapState?.isSelfAlignment === true &&
                  !activeSnapState?.isOriginTracking)
              ) {
                autoConstraints.push({
                  id: generateId('c-vert'),
                  type: 'VERTICAL',
                  targets: [{ entityId: newLine.id, subIndex: -1 }],
                  isDriving: true,
                });
              } else if (
                (activeSnapState?.type === 'TANGENT' || activeSnapState?.secondaryConstraint === 'TANGENT') &&
                (activeSnapState.secondaryTargetId || activeSnapState.targetEntityId)
              ) {
                autoConstraints.push({
                  id: generateId('c-tangent'),
                  type: 'TANGENT',
                  targets: [
                    { entityId: newLine.id, subIndex: -1 },
                    { entityId: (activeSnapState.secondaryTargetId || activeSnapState.targetEntityId)!, subIndex: -1 },
                  ],
                  isDriving: true,
                });
              } else if (
                (activeSnapState?.type === 'PERPENDICULAR' || activeSnapState?.secondaryConstraint === 'PERPENDICULAR') &&
                (activeSnapState.secondaryTargetId || activeSnapState.targetEntityId)
              ) {
                autoConstraints.push({
                  id: generateId('c-perp'),
                  type: 'PERPENDICULAR',
                  targets: [
                    { entityId: newLine.id, subIndex: -1 },
                    { entityId: (activeSnapState.secondaryTargetId || activeSnapState.targetEntityId)!, subIndex: -1 },
                  ],
                  isDriving: true,
                });
              } else if (
                (activeSnapState?.type === 'PARALLEL' || activeSnapState?.secondaryConstraint === 'PARALLEL') &&
                (activeSnapState.secondaryTargetId || activeSnapState.targetEntityId)
              ) {
                autoConstraints.push({
                  id: generateId('c-para'),
                  type: 'PARALLEL',
                  targets: [
                    { entityId: newLine.id, subIndex: -1 },
                    { entityId: (activeSnapState.secondaryTargetId || activeSnapState.targetEntityId)!, subIndex: -1 },
                  ],
                  isDriving: true,
                });
              }
            }

            if (autoConstraints.length > 0) {
              addConstraints(autoConstraints);
              solveSketch().catch(() => {});
            }

            const isClosed =
              polylineFirstPt !== null &&
              polylineLastEntityId !== null &&
              Math.hypot(pt.x - polylineFirstPt.x, pt.y - polylineFirstPt.y) < 1e-3;
            if (isClosed) {
              setLineStart(null);
              setLineStartSnap(null);
              setPolylineArcMode(false);
              setPolylineLastDir(null);
              setPolylineLastEntityId(null);
              setPolylineFirstPt(null);
              setStatusMessage(`已建立線段並閉合折線 (長度: ${dist.toFixed(2)} mm)`);
            } else {
              setStatusMessage(`已建立線段 (長度: ${dist.toFixed(2)} mm，按 A 切換相切弧)`);
              setLineStart(pt);
              setLineStartSnap({
                point: pt,
                type: 'ENDPOINT',
                targetEntityId: newLine.id,
                targetSubIndex: 1,
              });
              setPolylineLastDir({ x: (pt.x - lineStart.x) / dist, y: (pt.y - lineStart.y) / dist });
              setPolylineLastEntityId(newLine.id);
            }
          }
        }
      }
      return true;
    }

    // 2. 矩形工具 (RECT)
    if (activeTool === 'RECT') {
      if (rectMode === '3POINT' || rectMode === 'PARALLELOGRAM') {
        if (rect3Step === 0) {
          setRect3Pt1(pt);
          setRect3Pt1Snap(activeSnapState ? { ...activeSnapState } : null);
          setRect3Step(1);
          setStatusMessage(
            rectMode === 'PARALLELOGRAM' ? '平行四邊形：指定底邊第二點' : '三點矩形：指定底邊第二點'
          );
        } else if (rect3Step === 1 && rect3Pt1) {
          const d = Math.hypot(pt.x - rect3Pt1.x, pt.y - rect3Pt1.y);
          if (d > 1e-3) {
            setRect3Pt2(pt);
            setRect3Pt2Snap(activeSnapState ? { ...activeSnapState } : null);
            setRect3Step(2);
            setStatusMessage(
              rectMode === 'PARALLELOGRAM' ? '平行四邊形：指定第三角點' : '三點矩形：指定矩形高度點'
            );
          }
        } else if (rect3Step === 2 && rect3Pt1 && rect3Pt2) {
          const p1 = rect3Pt1;
          const p2 = rect3Pt2;
          const baseLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
          if (baseLen > 1e-3) {
            const ux = (p2.x - p1.x) / baseLen;
            const uy = (p2.y - p1.y) / baseLen;
            const nx = -uy;
            const ny = ux;
            const h = (pt.x - p2.x) * nx + (pt.y - p2.y) * ny;
            if (Math.abs(h) > 1e-3) {
              const p3: Point2D =
                rectMode === 'PARALLELOGRAM'
                  ? { ...pt }
                  : { x: p2.x + h * nx, y: p2.y + h * ny };
              const p4: Point2D =
                rectMode === 'PARALLELOGRAM'
                  ? { x: p1.x + (pt.x - p2.x), y: p1.y + (pt.y - p2.y) }
                  : { x: p1.x + h * nx, y: p1.y + h * ny };

              pushSketchSnapshot();
              const l1: SketchLineEntity = { id: generateId('line'), type: 'LINE', start: { ...p1 }, end: { ...p2 }, isConstruction: isConstructionMode };
              const l2: SketchLineEntity = { id: generateId('line'), type: 'LINE', start: { ...p2 }, end: { ...p3 }, isConstruction: isConstructionMode };
              const l3: SketchLineEntity = { id: generateId('line'), type: 'LINE', start: { ...p3 }, end: { ...p4 }, isConstruction: isConstructionMode };
              const l4: SketchLineEntity = { id: generateId('line'), type: 'LINE', start: { ...p4 }, end: { ...p1 }, isConstruction: isConstructionMode };

              addEntities([l1, l2, l3, l4]);

              const rectConstraints: SketchConstraint[] = [
                { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l1.id, subIndex: 1 }, { entityId: l2.id, subIndex: 0 }], isDriving: true },
                { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l2.id, subIndex: 1 }, { entityId: l3.id, subIndex: 0 }], isDriving: true },
                { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l3.id, subIndex: 1 }, { entityId: l4.id, subIndex: 0 }], isDriving: true },
                { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l4.id, subIndex: 1 }, { entityId: l1.id, subIndex: 0 }], isDriving: true },
                { id: generateId('c-para'), type: 'PARALLEL', targets: [{ entityId: l1.id, subIndex: -1 }, { entityId: l3.id, subIndex: -1 }], isDriving: true },
                { id: generateId('c-para'), type: 'PARALLEL', targets: [{ entityId: l2.id, subIndex: -1 }, { entityId: l4.id, subIndex: -1 }], isDriving: true },
                ...buildSnapConstraintsForPoint({ entityId: l1.id, subIndex: 0 }, rect3Pt1Snap),
                ...buildSnapConstraintsForPoint({ entityId: l1.id, subIndex: 1 }, rect3Pt2Snap),
              ];
              if (rectMode === '3POINT') {
                rectConstraints.push({
                  id: generateId('c-perp'),
                  type: 'PERPENDICULAR',
                  targets: [{ entityId: l1.id, subIndex: -1 }, { entityId: l2.id, subIndex: -1 }],
                  isDriving: true,
                });
                if (allowAutoConstraints) {
                  if (
                    !rect3Pt2Snap?.targetEntityId &&
                    rect3Pt2Snap?.type === 'HORIZONTAL' &&
                    rect3Pt2Snap?.isSelfAlignment === true &&
                    !rect3Pt2Snap?.isOriginTracking
                  ) {
                    rectConstraints.push({
                      id: generateId('c-horiz'),
                      type: 'HORIZONTAL',
                      targets: [{ entityId: l1.id, subIndex: -1 }],
                      isDriving: true,
                    });
                  } else if (
                    !rect3Pt2Snap?.targetEntityId &&
                    rect3Pt2Snap?.type === 'VERTICAL' &&
                    rect3Pt2Snap?.isSelfAlignment === true &&
                    !rect3Pt2Snap?.isOriginTracking
                  ) {
                    rectConstraints.push({
                      id: generateId('c-vert'),
                      type: 'VERTICAL',
                      targets: [{ entityId: l1.id, subIndex: -1 }],
                      isDriving: true,
                    });
                  }
                }
                if (Math.hypot(p3.x - pt.x, p3.y - pt.y) < 1e-3) {
                  rectConstraints.push(
                    ...buildSnapConstraintsForPoint({ entityId: l2.id, subIndex: 1 }, activeSnapState)
                  );
                } else {
                  rectConstraints.push(
                    ...buildSnapConstraintsForPoint({ entityId: l3.id, subIndex: -1 }, activeSnapState, true)
                  );
                }
              } else {
                // 平行四邊形底邊水平/垂直自動推論 (偏差 <= 0.75° 且開啟自動約束時自動加上 HORIZONTAL 或 VERTICAL 約束)
                // 僅在非原點追蹤且具自我對齊時附加約束 (DEF-28)
                const isOriginTracking = rect3Pt2Snap?.isOriginTracking === true;
                if (!isOriginTracking && allowAutoConstraints) {
                  const inf = inferHorizontalOrVertical(p1, p2, 0.75);
                  if (inf === 'HORIZONTAL') {
                    rectConstraints.push({
                      id: generateId('c-horiz'),
                      type: 'HORIZONTAL',
                      targets: [{ entityId: l1.id, subIndex: -1 }],
                      isDriving: true,
                    });
                  } else if (inf === 'VERTICAL') {
                    rectConstraints.push({
                      id: generateId('c-vert'),
                      type: 'VERTICAL',
                      targets: [{ entityId: l1.id, subIndex: -1 }],
                      isDriving: true,
                    });
                  }
                }
                rectConstraints.push(
                  ...buildSnapConstraintsForPoint({ entityId: l2.id, subIndex: 1 }, activeSnapState)
                );
              }
              addConstraints(rectConstraints);
              solveSketch().catch(() => {});
              setStatusMessage(
                rectMode === 'PARALLELOGRAM'
                  ? `已建立平行四邊形: 底長 ${baseLen.toFixed(2)} mm`
                  : `已建立三點矩形: ${baseLen.toFixed(2)} × ${Math.abs(h).toFixed(2)} mm`
              );
            }
          }
          setRect3Step(0);
          setRect3Pt1(null);
          setRect3Pt1Snap(null);
          setRect3Pt2(null);
          setRect3Pt2Snap(null);
        }
        return true;
      }

      if (!rectStart) {
        setRectStart(pt);
        setRectStartSnap(activeSnapState ? { ...activeSnapState } : null);
        setStatusMessage(
          rectMode === 'CORNER' ? '指定邊角第二點' : '指定中心矩形邊界點'
        );
      } else {
        if (rectMode === 'CORNER') {
          const x1 = rectStart.x;
          const y1 = rectStart.y;
          const x2 = pt.x;
          const y2 = pt.y;

          if (Math.abs(x2 - x1) > 1e-3 && Math.abs(y2 - y1) > 1e-3) {
            if (rectCornerRadius > 0) {
              const rounded = generateRoundedRectangle(rectStart, pt, rectCornerRadius);
              pushSketchSnapshot();
              addEntities(rounded.entities);
              addConstraints(rounded.constraints);
              solveSketch().catch(() => {});
              setStatusMessage(`已建立圓角矩形: ${Math.abs(x2 - x1).toFixed(2)} × ${Math.abs(y2 - y1).toFixed(2)} mm (圓角 R: ${rectCornerRadius} mm)`);
            } else {
              const pA: Point2D = { x: x1, y: y1 };
              const pB: Point2D = { x: x2, y: y1 };
              const pC: Point2D = { x: x2, y: y2 };
              const pD: Point2D = { x: x1, y: y2 };

              const l1: SketchLineEntity = { id: generateId('line'), type: 'LINE', start: pA, end: pB, isConstruction: isConstructionMode };
              const l2: SketchLineEntity = { id: generateId('line'), type: 'LINE', start: pB, end: pC, isConstruction: isConstructionMode };
              const l3: SketchLineEntity = { id: generateId('line'), type: 'LINE', start: pC, end: pD, isConstruction: isConstructionMode };
              const l4: SketchLineEntity = { id: generateId('line'), type: 'LINE', start: pD, end: pA, isConstruction: isConstructionMode };

              pushSketchSnapshot();
              addEntities([l1, l2, l3, l4]);

              const rectConstraints: SketchConstraint[] = [
                { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l1.id, subIndex: 1 }, { entityId: l2.id, subIndex: 0 }], isDriving: true },
                { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l2.id, subIndex: 1 }, { entityId: l3.id, subIndex: 0 }], isDriving: true },
                { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l3.id, subIndex: 1 }, { entityId: l4.id, subIndex: 0 }], isDriving: true },
                { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l4.id, subIndex: 1 }, { entityId: l1.id, subIndex: 0 }], isDriving: true },
                { id: generateId('c-horiz'), type: 'HORIZONTAL', targets: [{ entityId: l1.id, subIndex: -1 }], isDriving: true },
                { id: generateId('c-horiz'), type: 'HORIZONTAL', targets: [{ entityId: l3.id, subIndex: -1 }], isDriving: true },
                { id: generateId('c-vert'), type: 'VERTICAL', targets: [{ entityId: l2.id, subIndex: -1 }], isDriving: true },
                { id: generateId('c-vert'), type: 'VERTICAL', targets: [{ entityId: l4.id, subIndex: -1 }], isDriving: true },
                ...buildSnapConstraintsForPoint({ entityId: l1.id, subIndex: 0 }, rectStartSnap),
                ...buildSnapConstraintsForPoint({ entityId: l2.id, subIndex: 1 }, activeSnapState),
              ];
              addConstraints(rectConstraints);
              solveSketch().catch(() => {});
              setStatusMessage(`已建立邊角矩形: ${Math.abs(x2 - x1).toFixed(2)} × ${Math.abs(y2 - y1).toFixed(2)} mm (自動約束)`);
            }
          }
        } else {
          const cx = rectStart.x;
          const cy = rectStart.y;
          const dx = Math.abs(pt.x - cx);
          const dy = Math.abs(pt.y - cy);

          if (dx > 1e-3 && dy > 1e-3) {
            const pA: Point2D = { x: cx - dx, y: cy - dy };
            const pC: Point2D = { x: cx + dx, y: cy + dy };

            if (rectCornerRadius > 0) {
              const rounded = generateRoundedRectangle(pA, pC, rectCornerRadius);
              pushSketchSnapshot();
              addEntities(rounded.entities);
              addConstraints(rounded.constraints);
              solveSketch().catch(() => {});
              setStatusMessage(`已建立中心圓角矩形: ${(2 * dx).toFixed(2)} × ${(2 * dy).toFixed(2)} mm (圓角 R: ${rectCornerRadius} mm)`);
            } else {
              // 透過統一幾何產生器建立中心矩形 (黃金 13 約束系統，徹底解決 FAIL-01/DEF-01 過度定義)
              const {
                entities: rectEntities,
                constraints: rectConstraints,
                lines: [l1, l2, l3],
                centerPoint,
              } = generateCenterRectangle(
                { x: cx, y: cy },
                { x: pt.x, y: pt.y },
                { isConstruction: isConstructionMode, prefix: 'line' }
              );

              pushSketchSnapshot();
              addEntities(rectEntities);

              const cornerTarget =
                pt.x >= cx && pt.y >= cy
                  ? { entityId: l2.id, subIndex: 1 }
                  : pt.x >= cx && pt.y < cy
                  ? { entityId: l1.id, subIndex: 1 }
                  : pt.x < cx && pt.y >= cy
                  ? { entityId: l3.id, subIndex: 1 }
                  : { entityId: l1.id, subIndex: 0 };

              const allConstraints: SketchConstraint[] = [
                ...rectConstraints,
                ...buildSnapConstraintsForPoint({ entityId: centerPoint.id, subIndex: 0 }, rectStartSnap),
                ...buildSnapConstraintsForPoint(cornerTarget, activeSnapState),
              ];
              addConstraints(allConstraints);
              solveSketch().catch(() => {});
              setStatusMessage(`已建立中心矩形: ${(2 * dx).toFixed(2)} × ${(2 * dy).toFixed(2)} mm (自動約束)`);
            }
          }
        }
        setRectStart(null);
        setRectStartSnap(null);
      }
      return true;
    }

    // 3. 圓形工具 (CIRCLE)
    if (activeTool === 'CIRCLE') {
      if (circleMode === '3POINT') {
        if (circle3Step === 0) {
          setCircle3Pt1(pt);
          setCircle3Pt1Snap(activeSnapState ? { ...activeSnapState } : null);
          setCircle3Step(1);
          setStatusMessage('三點圓：指定第二點');
        } else if (circle3Step === 1 && circle3Pt1) {
          const d = Math.hypot(pt.x - circle3Pt1.x, pt.y - circle3Pt1.y);
          if (d > 1e-3) {
            setCircle3Pt2(pt);
            setCircle3Pt2Snap(activeSnapState ? { ...activeSnapState } : null);
            setCircle3Step(2);
            setStatusMessage('三點圓：指定第三點以定圓');
          }
        } else if (circle3Step === 2 && circle3Pt1 && circle3Pt2) {
          const res = circleFromThreePoints(circle3Pt1, circle3Pt2, pt);
          if (res) {
            pushSketchSnapshot();
            const newCircle: SketchCircleEntity = {
              id: generateId('circle'),
              type: 'CIRCLE',
              center: res.center,
              radius: res.radius,
              isConstruction: isConstructionMode,
            };
            addEntity(newCircle);
            const autoConstraints: SketchConstraint[] = [
              ...buildSnapConstraintsForPoint({ entityId: newCircle.id, subIndex: -1 }, circle3Pt1Snap, true),
              ...buildSnapConstraintsForPoint({ entityId: newCircle.id, subIndex: -1 }, circle3Pt2Snap, true),
              ...buildSnapConstraintsForPoint({ entityId: newCircle.id, subIndex: -1 }, activeSnapState, true),
            ];
            if (autoConstraints.length > 0) {
              addConstraints(autoConstraints);
            }
            solveSketch().catch(() => {});
            setStatusMessage(`已建立三點圓 (半徑 R: ${res.radius.toFixed(2)} mm)`);
          }
          setCircle3Step(0);
          setCircle3Pt1(null);
          setCircle3Pt1Snap(null);
          setCircle3Pt2(null);
          setCircle3Pt2Snap(null);
        }
        return true;
      }

      if (!circleCenter) {
        setCircleCenter(pt);
        setCircleCenterSnap(activeSnapState ? { ...activeSnapState } : null);
        setStatusMessage('指定圓周上一點以確定半徑');
      } else {
        const radius = Math.hypot(pt.x - circleCenter.x, pt.y - circleCenter.y);
        if (radius > 1e-2) {
          pushSketchSnapshot();
          const newCircle: SketchCircleEntity = {
            id: generateId('circle'),
            type: 'CIRCLE',
            center: { ...circleCenter },
            radius,
            isConstruction: isConstructionMode,
          };
          addEntity(newCircle);

          const autoConstraints: SketchConstraint[] = [
            ...buildSnapConstraintsForPoint({ entityId: newCircle.id, subIndex: 2 }, circleCenterSnap),
            ...buildSnapConstraintsForPoint({ entityId: newCircle.id, subIndex: -1 }, activeSnapState, true),
          ];

          if (autoConstraints.length > 0) {
            addConstraints(autoConstraints);
            solveSketch().catch(() => {});
          }

          setStatusMessage(`已建立圓形 (半徑 R: ${radius.toFixed(2)} mm)`);
        }
        setCircleCenter(null);
        setCircleCenterSnap(null);
      }
      return true;
    }



  return false;
}
