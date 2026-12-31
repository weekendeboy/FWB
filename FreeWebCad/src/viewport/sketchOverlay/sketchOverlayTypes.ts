/**
 * SketchOverlay 內部互動狀態與上下文型別定義
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchOverlayTypes.ts
 */

import React from 'react';
import { Point2D, SketchEntity, SketchConstraint, SketchSolveResult } from '../../types/sketch';
import { SnapInference } from '../../store/useSketchStore';
import { EllipseTool } from '../tools/EllipseTool';
import { PartialEllipseTool } from '../tools/PartialEllipseTool';
import { ParabolaTool } from '../tools/ParabolaTool';
import { BSplineTool } from '../tools/BSplineTool';
import { PowerTrimTool } from '../tools/PowerTrimTool';

export function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
}

export interface BoxSelectState {
  isActive: boolean;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

export interface DragState {
  entityId: string;
  subIndex: number;
  startPt: Point2D;
  startScreen?: Point2D;
  dragOffset?: Point2D;
  pendingCtrlClone?: boolean;
  ctrlCloneSourceIds?: string[];
  lockWarningShown?: boolean;
}

export interface SketchDrawState {
  lineStart: Point2D | null;
  setLineStart: React.Dispatch<React.SetStateAction<Point2D | null>>;
  lineStartSnap: SnapInference | null;
  setLineStartSnap: React.Dispatch<React.SetStateAction<SnapInference | null>>;
  polylineArcMode: boolean;
  setPolylineArcMode: React.Dispatch<React.SetStateAction<boolean>>;
  polylineLastDir: Point2D | null;
  setPolylineLastDir: React.Dispatch<React.SetStateAction<Point2D | null>>;
  polylineLastEntityId: string | null;
  setPolylineLastEntityId: React.Dispatch<React.SetStateAction<string | null>>;
  polylineFirstPt: Point2D | null;
  setPolylineFirstPt: React.Dispatch<React.SetStateAction<Point2D | null>>;

  rectStart: Point2D | null;
  setRectStart: React.Dispatch<React.SetStateAction<Point2D | null>>;
  rectStartSnap: SnapInference | null;
  setRectStartSnap: React.Dispatch<React.SetStateAction<SnapInference | null>>;

  circleCenter: Point2D | null;
  setCircleCenter: React.Dispatch<React.SetStateAction<Point2D | null>>;
  circleCenterSnap: SnapInference | null;
  setCircleCenterSnap: React.Dispatch<React.SetStateAction<SnapInference | null>>;

  circle3Step: number;
  setCircle3Step: React.Dispatch<React.SetStateAction<number>>;
  circle3Pt1: Point2D | null;
  setCircle3Pt1: React.Dispatch<React.SetStateAction<Point2D | null>>;
  circle3Pt1Snap: SnapInference | null;
  setCircle3Pt1Snap: React.Dispatch<React.SetStateAction<SnapInference | null>>;
  circle3Pt2: Point2D | null;
  setCircle3Pt2: React.Dispatch<React.SetStateAction<Point2D | null>>;
  circle3Pt2Snap: SnapInference | null;
  setCircle3Pt2Snap: React.Dispatch<React.SetStateAction<SnapInference | null>>;

  arcStep: number;
  setArcStep: React.Dispatch<React.SetStateAction<number>>;
  arcStartPt: Point2D | null;
  setArcStartPt: React.Dispatch<React.SetStateAction<Point2D | null>>;
  arcStartSnap: SnapInference | null;
  setArcStartSnap: React.Dispatch<React.SetStateAction<SnapInference | null>>;
  arcEndPt: Point2D | null;
  setArcEndPt: React.Dispatch<React.SetStateAction<Point2D | null>>;
  arcEndSnap: SnapInference | null;
  setArcEndSnap: React.Dispatch<React.SetStateAction<SnapInference | null>>;

  centerArcStep: number;
  setCenterArcStep: React.Dispatch<React.SetStateAction<number>>;
  centerArcCenter: Point2D | null;
  setCenterArcCenter: React.Dispatch<React.SetStateAction<Point2D | null>>;
  centerArcCenterSnap: SnapInference | null;
  setCenterArcCenterSnap: React.Dispatch<React.SetStateAction<SnapInference | null>>;
  centerArcStart: Point2D | null;
  setCenterArcStart: React.Dispatch<React.SetStateAction<Point2D | null>>;
  centerArcStartSnap: SnapInference | null;
  setCenterArcStartSnap: React.Dispatch<React.SetStateAction<SnapInference | null>>;
  centerArcLastCursorAngleRef: React.MutableRefObject<number | null>;
  centerArcAccumulatedAngleRef: React.MutableRefObject<number>;

  tangentArcStep: number;
  setTangentArcStep: React.Dispatch<React.SetStateAction<number>>;
  tangentArcStart: Point2D | null;
  setTangentArcStart: React.Dispatch<React.SetStateAction<Point2D | null>>;
  tangentArcDir: Point2D | null;
  setTangentArcDir: React.Dispatch<React.SetStateAction<Point2D | null>>;
  tangentRefEntityId: string | null;
  setTangentRefEntityId: React.Dispatch<React.SetStateAction<string | null>>;
  tangentRefSubIndex: number;
  setTangentRefSubIndex: React.Dispatch<React.SetStateAction<number>>;

  polyCenter: Point2D | null;
  setPolyCenter: React.Dispatch<React.SetStateAction<Point2D | null>>;
  polyCenterSnap: SnapInference | null;
  setPolyCenterSnap: React.Dispatch<React.SetStateAction<SnapInference | null>>;

  rect3Step: number;
  setRect3Step: React.Dispatch<React.SetStateAction<number>>;
  rect3Pt1: Point2D | null;
  setRect3Pt1: React.Dispatch<React.SetStateAction<Point2D | null>>;
  rect3Pt1Snap: SnapInference | null;
  setRect3Pt1Snap: React.Dispatch<React.SetStateAction<SnapInference | null>>;
  rect3Pt2: Point2D | null;
  setRect3Pt2: React.Dispatch<React.SetStateAction<Point2D | null>>;
  rect3Pt2Snap: SnapInference | null;
  setRect3Pt2Snap: React.Dispatch<React.SetStateAction<SnapInference | null>>;

  slotStep: number;
  setSlotStep: React.Dispatch<React.SetStateAction<number>>;
  slotCenter1: Point2D | null;
  setSlotCenter1: React.Dispatch<React.SetStateAction<Point2D | null>>;
  slotCenter1Snap: SnapInference | null;
  setSlotCenter1Snap: React.Dispatch<React.SetStateAction<SnapInference | null>>;
  slotCenter2: Point2D | null;
  setSlotCenter2: React.Dispatch<React.SetStateAction<Point2D | null>>;
  slotCenter2Snap: SnapInference | null;
  setSlotCenter2Snap: React.Dispatch<React.SetStateAction<SnapInference | null>>;
  slotArcEnd: Point2D | null;
  setSlotArcEnd: React.Dispatch<React.SetStateAction<Point2D | null>>;
}

export interface SketchToolActionContext {
  activeTool: string | null;
  pt: Point2D;
  sx: number;
  sy: number;
  activeSnapState: SnapInference | null;
  bypassAutoConstraints?: boolean;
  isConstructionMode: boolean;
  rectMode: string;
  rectCornerRadius: number;
  circleMode: string;
  arcMode: string;
  slotMode: string;
  polygonSides: number;
  polygonMode: string;
  filletRadius: number;
  filletPreserveCorner: boolean;
  chamferMode: 'EQUAL_DISTANCE' | 'DISTANCE_DISTANCE' | 'ANGLE_DISTANCE';
  chamferDistance: number;
  chamferDistance2: number;
  chamferAngle: number;
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  selectedEntityIds: string[];
  drawState: SketchDrawState;
  pushSketchSnapshot: () => void;
  undoSketch: () => void;
  addEntity: (e: SketchEntity) => void;
  addEntities: (e: SketchEntity[]) => void;
  addConstraints: (c: SketchConstraint[]) => void;
  solveSketch: () => Promise<SketchSolveResult>;
  setStatusMessage: (msg: string) => void;
  selectEntity: (id: string, multi?: boolean) => void;
  selectEntities: (ids: string[]) => void;
  clearSketchSelection: () => void;
  selectConstraint: (id: string | null) => void;
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null;
  screenToSketch: (sx: number, sy: number) => Point2D | null;
  ellipseTool: EllipseTool;
  partialEllipseTool: PartialEllipseTool;
  parabolaTool: ParabolaTool;
  bsplineTool: BSplineTool;
  trimTool: PowerTrimTool;
}
