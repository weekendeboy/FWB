/**
 * 草圖繪製狀態機狀態與重設邏輯 Hook (useSketchDrawState)
 * File: FreeWebCad/src/viewport/sketchOverlay/useSketchDrawState.ts
 */

import { useState, useRef, useCallback } from 'react';
import { Point2D } from '../../types/sketch';
import { SnapInference } from '../../store/useSketchStore';
import { SketchDrawState } from './sketchOverlayTypes';
import { PowerTrimTool } from '../tools/PowerTrimTool';
import { EllipseTool } from '../tools/EllipseTool';
import { PartialEllipseTool } from '../tools/PartialEllipseTool';
import { ParabolaTool } from '../tools/ParabolaTool';
import { BSplineTool } from '../tools/BSplineTool';

export function useSketchDrawState() {
  const [lineStart, setLineStart] = useState<Point2D | null>(null);
  const [lineStartSnap, setLineStartSnap] = useState<SnapInference | null>(null);
  const [polylineArcMode, setPolylineArcMode] = useState<boolean>(false);
  const [polylineLastDir, setPolylineLastDir] = useState<Point2D | null>(null);
  const [polylineLastEntityId, setPolylineLastEntityId] = useState<string | null>(null);
  const [polylineFirstPt, setPolylineFirstPt] = useState<Point2D | null>(null);
  const [rectStart, setRectStart] = useState<Point2D | null>(null);
  const [rectStartSnap, setRectStartSnap] = useState<SnapInference | null>(null);
  const [circleCenter, setCircleCenter] = useState<Point2D | null>(null);
  const [circleCenterSnap, setCircleCenterSnap] = useState<SnapInference | null>(null);

  const [circle3Step, setCircle3Step] = useState<number>(0);
  const [circle3Pt1, setCircle3Pt1] = useState<Point2D | null>(null);
  const [circle3Pt1Snap, setCircle3Pt1Snap] = useState<SnapInference | null>(null);
  const [circle3Pt2, setCircle3Pt2] = useState<Point2D | null>(null);
  const [circle3Pt2Snap, setCircle3Pt2Snap] = useState<SnapInference | null>(null);

  const [arcStep, setArcStep] = useState<number>(0);
  const [arcStartPt, setArcStartPt] = useState<Point2D | null>(null);
  const [arcStartSnap, setArcStartSnap] = useState<SnapInference | null>(null);
  const [arcEndPt, setArcEndPt] = useState<Point2D | null>(null);
  const [arcEndSnap, setArcEndSnap] = useState<SnapInference | null>(null);

  const [centerArcStep, setCenterArcStep] = useState<number>(0);
  const [centerArcCenter, setCenterArcCenter] = useState<Point2D | null>(null);
  const [centerArcCenterSnap, setCenterArcCenterSnap] = useState<SnapInference | null>(null);
  const [centerArcStart, setCenterArcStart] = useState<Point2D | null>(null);
  const [centerArcStartSnap, setCenterArcStartSnap] = useState<SnapInference | null>(null);
  const centerArcLastCursorAngleRef = useRef<number | null>(null);
  const centerArcAccumulatedAngleRef = useRef<number>(0);

  const [tangentArcStep, setTangentArcStep] = useState<number>(0);
  const [tangentArcStart, setTangentArcStart] = useState<Point2D | null>(null);
  const [tangentArcDir, setTangentArcDir] = useState<Point2D | null>(null);
  const [tangentRefEntityId, setTangentRefEntityId] = useState<string | null>(null);
  const [tangentRefSubIndex, setTangentRefSubIndex] = useState<number>(1);

  const [polyCenter, setPolyCenter] = useState<Point2D | null>(null);
  const [polyCenterSnap, setPolyCenterSnap] = useState<SnapInference | null>(null);

  const [rect3Step, setRect3Step] = useState<number>(0);
  const [rect3Pt1, setRect3Pt1] = useState<Point2D | null>(null);
  const [rect3Pt1Snap, setRect3Pt1Snap] = useState<SnapInference | null>(null);
  const [rect3Pt2, setRect3Pt2] = useState<Point2D | null>(null);
  const [rect3Pt2Snap, setRect3Pt2Snap] = useState<SnapInference | null>(null);

  const [slotStep, setSlotStep] = useState<number>(0);
  const [slotCenter1, setSlotCenter1] = useState<Point2D | null>(null);
  const [slotCenter1Snap, setSlotCenter1Snap] = useState<SnapInference | null>(null);
  const [slotCenter2, setSlotCenter2] = useState<Point2D | null>(null);
  const [slotCenter2Snap, setSlotCenter2Snap] = useState<SnapInference | null>(null);
  const [slotArcEnd, setSlotArcEnd] = useState<Point2D | null>(null);

  const trimToolRef = useRef<PowerTrimTool>(new PowerTrimTool());
  const ellipseToolRef = useRef<EllipseTool>(new EllipseTool());
  const partialEllipseToolRef = useRef<PartialEllipseTool>(new PartialEllipseTool());
  const parabolaToolRef = useRef<ParabolaTool>(new ParabolaTool());
  const bsplineToolRef = useRef<BSplineTool>(new BSplineTool());

  const cancelDrawing = useCallback(() => {
    setLineStart(null);
    setLineStartSnap(null);
    setPolylineArcMode(false);
    setPolylineLastDir(null);
    setPolylineLastEntityId(null);
    setPolylineFirstPt(null);
    setRectStart(null);
    setRectStartSnap(null);
    setRect3Step(0);
    setRect3Pt1(null);
    setRect3Pt1Snap(null);
    setRect3Pt2(null);
    setRect3Pt2Snap(null);
    setCircleCenter(null);
    setCircleCenterSnap(null);
    setCircle3Step(0);
    setCircle3Pt1(null);
    setCircle3Pt1Snap(null);
    setCircle3Pt2(null);
    setCircle3Pt2Snap(null);
    setArcStep(0);
    setArcStartPt(null);
    setArcStartSnap(null);
    setArcEndPt(null);
    setArcEndSnap(null);
    setCenterArcStep(0);
    setCenterArcCenter(null);
    setCenterArcCenterSnap(null);
    setCenterArcStart(null);
    setCenterArcStartSnap(null);
    centerArcLastCursorAngleRef.current = null;
    centerArcAccumulatedAngleRef.current = 0;
    setTangentArcStep(0);
    setTangentArcStart(null);
    setTangentArcDir(null);
    setTangentRefEntityId(null);
    setPolyCenter(null);
    setPolyCenterSnap(null);
    setSlotStep(0);
    setSlotCenter1(null);
    setSlotCenter1Snap(null);
    setSlotCenter2(null);
    setSlotCenter2Snap(null);
    setSlotArcEnd(null);
    ellipseToolRef.current.reset();
    partialEllipseToolRef.current.reset();
    parabolaToolRef.current.reset();
    bsplineToolRef.current.reset();
  }, []);

  const isDrawingActive =
    !!lineStart ||
    !!rectStart ||
    rect3Step > 0 ||
    !!circleCenter ||
    circle3Step > 0 ||
    arcStep > 0 ||
    centerArcStep > 0 ||
    tangentArcStep > 0 ||
    !!polyCenter ||
    slotStep > 0 ||
    ellipseToolRef.current.getStep() > 0 ||
    partialEllipseToolRef.current.getStep() > 0 ||
    parabolaToolRef.current.getStep() > 0 ||
    bsplineToolRef.current.getPoles().length > 0;

  const drawState: SketchDrawState = {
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
    polyCenter,
    setPolyCenter,
    polyCenterSnap,
    setPolyCenterSnap,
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
  };

  return {
    drawState,
    cancelDrawing,
    isDrawingActive,
    trimToolRef,
    ellipseToolRef,
    partialEllipseToolRef,
    parabolaToolRef,
    bsplineToolRef,
    centerArcLastCursorAngleRef,
    centerArcAccumulatedAngleRef,
  };
}
