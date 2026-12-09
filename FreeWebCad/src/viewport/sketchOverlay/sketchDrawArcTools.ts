/**
 * 2D 圓弧繪製工具單擊狀態機 (3-Point Arc, Centerpoint Arc, Tangent Arc)
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchDrawArcTools.ts
 */

import {
  Point2D,
  SketchArcEntity,
  SketchLineEntity,
  SketchConstraint,
} from '../../types/sketch';
import {
  arcStartPoint,
  arcEndPoint,
  arcFromStartEndAndPoint,
  tangentArcFromPointAndDir,
} from '../../utils/sketchGeometry';
import { buildSnapConstraintsForPoint } from '../interaction/snapInference';
import { SketchToolActionContext, generateId } from './sketchOverlayTypes';

export function handleDrawArcToolsPointerDown(ctx: SketchToolActionContext): boolean {
  const {
    activeTool,
    pt,
    sx,
    sy,
    activeSnapState,
    isConstructionMode,
    arcMode,
    entities,
    drawState,
    pushSketchSnapshot,
    addEntity,
    addConstraints,
    solveSketch,
    setStatusMessage,
    sketchToScreen,
  } = ctx;

  const {
    arcStep,
    setArcStep,
    arcStartPt,
    setArcStartPt,
    arcStartSnap,
    setArcStartSnap,
    arcEndPt,
    setArcEndPt,
    arcEndSnap,
    setArcEndSnap,
    centerArcStep,
    setCenterArcStep,
    centerArcCenter,
    setCenterArcCenter,
    centerArcCenterSnap,
    setCenterArcCenterSnap,
    centerArcStart,
    setCenterArcStart,
    centerArcStartSnap,
    setCenterArcStartSnap,
    centerArcLastCursorAngleRef,
    centerArcAccumulatedAngleRef,
    tangentArcStep,
    setTangentArcStep,
    tangentArcStart,
    setTangentArcStart,
    tangentArcDir,
    setTangentArcDir,
    tangentRefEntityId,
    setTangentRefEntityId,
    tangentRefSubIndex,
    setTangentRefSubIndex,
  } = drawState;

    // 4. 圓弧工具 (ARC)
    if (activeTool === 'ARC') {
      if (arcMode === 'CENTER') {
        if (centerArcStep === 0) {
          setCenterArcCenter(pt);
          setCenterArcCenterSnap(activeSnapState ? { ...activeSnapState } : null);
          setCenterArcStep(1);
          setStatusMessage('圓心弧：指定起點 (以定半徑)');
        } else if (centerArcStep === 1 && centerArcCenter) {
          const r = Math.hypot(pt.x - centerArcCenter.x, pt.y - centerArcCenter.y);
          if (r > 1e-3) {
            setCenterArcStart(pt);
            setCenterArcStartSnap(activeSnapState ? { ...activeSnapState } : null);
            setCenterArcStep(2);
            const initAngle = Math.atan2(pt.y - centerArcCenter.y, pt.x - centerArcCenter.x);
            centerArcLastCursorAngleRef.current = initAngle;
            centerArcAccumulatedAngleRef.current = 0;
            setStatusMessage('圓心弧：指定終點');
          }
        } else if (centerArcStep === 2 && centerArcCenter && centerArcStart) {
          const r = Math.hypot(centerArcStart.x - centerArcCenter.x, centerArcStart.y - centerArcCenter.y);
          const theta1 = Math.atan2(centerArcStart.y - centerArcCenter.y, centerArcStart.x - centerArcCenter.x);
          const theta2 = Math.atan2(pt.y - centerArcCenter.y, pt.x - centerArcCenter.x);
          const accum = centerArcAccumulatedAngleRef.current;

          let startAngle: number;
          let endAngle: number;
          let isClockwise = false;

          if (Math.abs(accum) > 1e-4) {
            isClockwise = accum < 0;
          } else {
            let diff = Math.atan2(Math.sin(theta2 - theta1), Math.cos(theta2 - theta1));
            isClockwise = diff < 0;
          }

          if (isClockwise) {
            // 順時針：使用者由 theta1 畫至 theta2 (順時針方向)。
            // 拓撲上圓弧為 CCW，故幾何起角為 theta2，終角為 theta1
            startAngle = theta2;
            endAngle = theta1;
          } else {
            // 逆時針：使用者由 theta1 畫至 theta2 (逆時針方向)。
            startAngle = theta1;
            endAngle = theta2;
          }

          let sweep = ((endAngle - startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          if (sweep < 1e-4) sweep = 2 * Math.PI;
          endAngle = startAngle + sweep;

          pushSketchSnapshot();
          const newArc: SketchArcEntity = {
            id: generateId('arc'),
            type: 'ARC',
            center: { ...centerArcCenter },
            radius: r,
            startAngle,
            endAngle,
            isConstruction: isConstructionMode,
          };
          addEntity(newArc);
          const sp = arcStartPoint(newArc);
          const ep = arcEndPoint(newArc);

          // 若為順時針，使用者點擊的起點落在 endAngle (subIndex: 1)，終點落在 startAngle (subIndex: 0)
          const startSubIndex = isClockwise ? 1 : 0;
          const endSubIndex = isClockwise ? 0 : 1;

          const autoConstraints: SketchConstraint[] = [
            ...buildSnapConstraintsForPoint({ entityId: newArc.id, subIndex: 2 }, centerArcCenterSnap),
            ...buildSnapConstraintsForPoint({ entityId: newArc.id, subIndex: startSubIndex }, centerArcStartSnap),
          ];
          const userEndTargetPt = isClockwise ? sp : ep;
          if (Math.hypot(userEndTargetPt.x - pt.x, userEndTargetPt.y - pt.y) < 1e-2) {
            autoConstraints.push(
              ...buildSnapConstraintsForPoint({ entityId: newArc.id, subIndex: endSubIndex }, activeSnapState)
            );
          }
          if (autoConstraints.length > 0) {
            addConstraints(autoConstraints);
          }
          solveSketch().catch(() => {});
          setStatusMessage(`已建立圓心弧 (半徑: ${r.toFixed(2)} mm)`);

          setCenterArcStep(0);
          setCenterArcCenter(null);
          setCenterArcCenterSnap(null);
          setCenterArcStart(null);
          setCenterArcStartSnap(null);
          centerArcLastCursorAngleRef.current = null;
          centerArcAccumulatedAngleRef.current = 0;
        }
        return true;
      }

      if (arcMode === 'TANGENT') {
        if (tangentArcStep === 0) {
          let foundPt: Point2D | null = null;
          let foundDir: Point2D | null = null;
          let foundEntityId: string | null = null;
          let foundSubIndex = 1;
          const PICK_THRESHOLD = 15;

          for (const ent of Object.values(entities)) {
            if (ent.type === 'LINE') {
              const l = ent as SketchLineEntity;
              const sScr = sketchToScreen(l.start);
              const eScr = sketchToScreen(l.end);
              const dStart = sScr ? Math.hypot(sScr.x - sx, sScr.y - sy) : Infinity;
              const dEnd = eScr ? Math.hypot(eScr.x - sx, eScr.y - sy) : Infinity;
              if (dEnd <= PICK_THRESHOLD) {
                foundPt = l.end;
                const len = Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y);
                foundDir = len > 1e-6 ? { x: (l.end.x - l.start.x) / len, y: (l.end.y - l.start.y) / len } : { x: 1, y: 0 };
                foundEntityId = l.id;
                foundSubIndex = 1;
                break;
              } else if (dStart <= PICK_THRESHOLD) {
                foundPt = l.start;
                const len = Math.hypot(l.start.x - l.end.x, l.start.y - l.end.y);
                foundDir = len > 1e-6 ? { x: (l.start.x - l.end.x) / len, y: (l.start.y - l.end.y) / len } : { x: 1, y: 0 };
                foundEntityId = l.id;
                foundSubIndex = 0;
                break;
              }
            } else if (ent.type === 'ARC') {
              const a = ent as SketchArcEntity;
              const sp = arcStartPoint(a);
              const ep = arcEndPoint(a);
              const sScr = sketchToScreen(sp);
              const eScr = sketchToScreen(ep);
              const dStart = sScr ? Math.hypot(sScr.x - sx, sScr.y - sy) : Infinity;
              const dEnd = eScr ? Math.hypot(eScr.x - sx, eScr.y - sy) : Infinity;
              if (dEnd <= PICK_THRESHOLD) {
                foundPt = ep;
                foundDir = { x: -Math.sin(a.endAngle), y: Math.cos(a.endAngle) };
                foundEntityId = a.id;
                foundSubIndex = 1;
                break;
              } else if (dStart <= PICK_THRESHOLD) {
                foundPt = sp;
                foundDir = { x: Math.sin(a.startAngle), y: -Math.cos(a.startAngle) };
                foundEntityId = a.id;
                foundSubIndex = 0;
                break;
              }
            }
          }

          if (foundPt && foundDir && foundEntityId) {
            setTangentArcStart(foundPt);
            setTangentArcDir(foundDir);
            setTangentRefEntityId(foundEntityId);
            setTangentRefSubIndex(foundSubIndex);
            setTangentArcStep(1);
            setStatusMessage('相切弧：移動滑鼠並單擊指定終點');
          } else {
            setStatusMessage('相切弧：請點選既有線段或圓弧之端點');
          }
        } else if (tangentArcStep === 1 && tangentArcStart && tangentArcDir && tangentRefEntityId) {
          const arcData = tangentArcFromPointAndDir(tangentArcStart, tangentArcDir, pt);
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
            const newArcStartSub = Math.hypot(sp.x - tangentArcStart.x, sp.y - tangentArcStart.y) < 1e-3 ? 0 : 1;
            const newArcEndSub = newArcStartSub === 0 ? 1 : 0;

            const autoConstraints: SketchConstraint[] = [
              {
                id: generateId('c-tangent'),
                type: 'TANGENT',
                targets: [
                  { entityId: newArc.id, subIndex: -1 },
                  { entityId: tangentRefEntityId, subIndex: -1 },
                ],
                isDriving: true,
              },
              {
                id: generateId('c-coinc'),
                type: 'COINCIDENT',
                targets: [
                  { entityId: newArc.id, subIndex: newArcStartSub },
                  { entityId: tangentRefEntityId, subIndex: tangentRefSubIndex },
                ],
                isDriving: true,
              },
              ...buildSnapConstraintsForPoint({ entityId: newArc.id, subIndex: newArcEndSub }, activeSnapState),
            ];
            addConstraints(autoConstraints);
            solveSketch().catch(() => {});
            setStatusMessage(`已建立相切弧 (半徑: ${arcData.radius.toFixed(2)} mm)`);
          }
          setTangentArcStep(0);
          setTangentArcStart(null);
          setTangentArcDir(null);
          setTangentRefEntityId(null);
        }
        return true;
      }

      if (arcStep === 0) {
        setArcStartPt(pt);
        setArcStartSnap(activeSnapState ? { ...activeSnapState } : null);
        setArcStep(1);
        setStatusMessage('三點弧：指定弧終點');
      } else if (arcStep === 1) {
        setArcEndPt(pt);
        setArcEndSnap(activeSnapState ? { ...activeSnapState } : null);
        setArcStep(2);
        setStatusMessage('三點弧：移動滑鼠並單擊指定弧上經過點');
      } else if (arcStep === 2 && arcStartPt && arcEndPt) {
        const arcData = arcFromStartEndAndPoint(arcStartPt, arcEndPt, pt);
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
          const startSub = Math.hypot(sp.x - arcStartPt.x, sp.y - arcStartPt.y) < 1e-3 ? 0 : 1;
          const endSub = startSub === 0 ? 1 : 0;

          const autoConstraints: SketchConstraint[] = [
            ...buildSnapConstraintsForPoint({ entityId: newArc.id, subIndex: startSub }, arcStartSnap),
            ...buildSnapConstraintsForPoint({ entityId: newArc.id, subIndex: endSub }, arcEndSnap),
          ];

          if (autoConstraints.length > 0) {
            addConstraints(autoConstraints);
            solveSketch().catch(() => {});
          }

          setStatusMessage(`已建立三點弧 (半徑: ${arcData.radius.toFixed(2)} mm)`);
        }
        setArcStep(0);
        setArcStartPt(null);
        setArcStartSnap(null);
        setArcEndPt(null);
        setArcEndSnap(null);
      }
      return true;
    }

  return false;
}
