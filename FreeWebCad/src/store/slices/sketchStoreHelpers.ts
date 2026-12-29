import { StateCreator } from 'zustand';
import {
  SketchEntity,
  SketchConstraint,
  SketchSolverStatus,
  SketchSolveResult,
  SketchEntityType,
  SketchConstraintType,
  Point2D,
  ConstraintTarget,
  SketchLineEntity,
  SnapType,
  SnapInference,
  SketchTextGroup,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';
import { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import { TopoSubShapeRef } from '../../types/tnp';

export function getStoredPreference<T>(key: string, defaultValue: T): T {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const val = window.localStorage.getItem(key);
      if (val !== null) return JSON.parse(val) as T;
    }
  } catch {
    // fallback
  }
  return defaultValue;
}

export function setStoredPreference<T>(key: string, value: T): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // fallback
  }
}

export interface ActiveDimensionInput {
  constraintId: string;
  initialValue: number;
  unit: 'mm' | 'deg';
  screenPosition: { x: number; y: number };
  isNew?: boolean;
}

export type SketchActiveTool =
  | 'SELECT'
  | 'RECT'
  | 'POINT'
  | SketchEntityType
  | SketchConstraintType
  | 'SMART_DIMENSION'
  | 'TRIM'
  | 'CONVERT'
  | 'OFFSET'
  | 'FILLET'
  | 'CHAMFER'
  | 'EXTEND'
  | 'SPLIT'
  | 'POLYGON'
  | 'MIRROR'
  | 'PATTERN'
  | 'MOVE'
  | 'ROTATE'
  | 'SCALE'
  | 'JOIN'
  | 'TEXT'
  | null;

export type { SnapType, SnapInference };

export function getTargetPoint2D(
  entities: Record<string, SketchEntity>,
  t: ConstraintTarget
): Point2D | null {
  if (t.entityId === 'ORIGIN') return { x: 0, y: 0 };
  const ent = entities[t.entityId];
  if (!ent) return null;
  if (ent.type === 'POINT') return ent.position;
  if (ent.type === 'LINE') return t.subIndex === 1 ? ent.end : t.subIndex === 0 ? ent.start : null;
  if (ent.type === 'CIRCLE') return t.subIndex === 2 || t.subIndex === 0 || t.subIndex === undefined ? ent.center : null;
  if (ent.type === 'ARC') {
    if (t.subIndex === 0) return arcStartPoint(ent);
    if (t.subIndex === 1) return arcEndPoint(ent);
    if (t.subIndex === 2 || t.subIndex === undefined) return ent.center;
    return null;
  }
  if (ent.type === 'SLOT') {
    if (t.subIndex === 0) return ent.center1;
    if (t.subIndex === 1) return ent.center2;
    return null;
  }
  if (ent.type === 'ELLIPSE') {
    const cos = Math.cos(ent.rotation);
    const sin = Math.sin(ent.rotation);
    if (t.subIndex === 0) {
      return {
        x: ent.center.x + ent.majorRadius * cos,
        y: ent.center.y + ent.majorRadius * sin,
      };
    }
    if (t.subIndex === 1) {
      return {
        x: ent.center.x - ent.majorRadius * cos,
        y: ent.center.y - ent.majorRadius * sin,
      };
    }
    if (t.subIndex === 3) {
      return {
        x: ent.center.x - ent.minorRadius * sin,
        y: ent.center.y + ent.minorRadius * cos,
      };
    }
    if (t.subIndex === 4) {
      return {
        x: ent.center.x + ent.minorRadius * sin,
        y: ent.center.y - ent.minorRadius * cos,
      };
    }
    if (t.subIndex === 5 || t.subIndex === 6) {
      const a = ent.majorRadius;
      const b = ent.minorRadius;
      const c = Math.sqrt(Math.max(0, Math.abs(a * a - b * b)));
      const sign = t.subIndex === 6 ? -1 : 1;
      const fLocal = a >= b ? { x: sign * c, y: 0 } : { x: 0, y: sign * c };
      return {
        x: ent.center.x + fLocal.x * cos - fLocal.y * sin,
        y: ent.center.y + fLocal.x * sin + fLocal.y * cos,
      };
    }
    if (t.subIndex === 2 || t.subIndex === -1 || t.subIndex === undefined) {
      return ent.center;
    }
    return null;
  }
  if (ent.type === 'ARC_OF_ELLIPSE') {
    const cos = Math.cos(ent.rotation);
    const sin = Math.sin(ent.rotation);
    const evalPt = (ang: number): Point2D => {
      const lx = ent.majorRadius * Math.cos(ang);
      const ly = ent.minorRadius * Math.sin(ang);
      return {
        x: ent.center.x + lx * cos - ly * sin,
        y: ent.center.y + lx * sin + ly * cos,
      };
    };
    if (t.subIndex === 0) return evalPt(ent.startAngle);
    if (t.subIndex === 1) return evalPt(ent.endAngle);
    if (t.subIndex === 5 || t.subIndex === 6) {
      const a = ent.majorRadius;
      const b = ent.minorRadius;
      const c = Math.sqrt(Math.max(0, Math.abs(a * a - b * b)));
      const sign = t.subIndex === 6 ? -1 : 1;
      const fLocal = a >= b ? { x: sign * c, y: 0 } : { x: 0, y: sign * c };
      return {
        x: ent.center.x + fLocal.x * cos - fLocal.y * sin,
        y: ent.center.y + fLocal.x * sin + fLocal.y * cos,
      };
    }
    if (t.subIndex === 2 || t.subIndex === -1 || t.subIndex === undefined) {
      return ent.center;
    }
    return null;
  }
  if (ent.type === 'PARABOLA' || ent.type === 'ARC_OF_PARABOLA') {
    const cos = Math.cos(ent.rotation);
    const sin = Math.sin(ent.rotation);
    const focus: Point2D = {
      x: ent.vertex.x + ent.focalLength * cos,
      y: ent.vertex.y + ent.focalLength * sin,
    };
    if (t.subIndex === 5) return focus;
    if (t.subIndex === 2 || t.subIndex === -1 || t.subIndex === undefined) return ent.vertex;
    if (ent.type === 'ARC_OF_PARABOLA') {
      const evalPar = (v: number): Point2D => {
        const u = (v * v) / (4 * Math.max(1e-4, ent.focalLength));
        return {
          x: ent.vertex.x + u * cos - v * sin,
          y: ent.vertex.y + u * sin + v * cos,
        };
      };
      if (t.subIndex === 0) return evalPar(ent.startParam);
      if (t.subIndex === 1) return evalPar(ent.endParam);
    } else {
      if (t.subIndex === 0) return ent.vertex;
      if (t.subIndex === 1) return focus;
    }
    return null;
  }
  if (ent.type === 'HYPERBOLA' || ent.type === 'ARC_OF_HYPERBOLA') {
    const cos = Math.cos(ent.rotation);
    const sin = Math.sin(ent.rotation);
    const evalHyp = (param: number): Point2D => {
      const lx = ent.majorRadius * Math.cosh(param);
      const ly = ent.minorRadius * Math.sinh(param);
      return {
        x: ent.center.x + lx * cos - ly * sin,
        y: ent.center.y + lx * sin + ly * cos,
      };
    };
    if (t.subIndex === 0) return evalHyp('startParam' in ent ? ent.startParam : -2);
    if (t.subIndex === 1) return evalHyp('endParam' in ent ? ent.endParam : 2);
    if (t.subIndex === 5 || t.subIndex === 6) {
      const c = Math.hypot(ent.majorRadius, ent.minorRadius);
      const sign = t.subIndex === 6 ? -1 : 1;
      return {
        x: ent.center.x + sign * c * cos,
        y: ent.center.y + sign * c * sin,
      };
    }
    if (t.subIndex === 2 || t.subIndex === -1 || t.subIndex === undefined) {
      return ent.center;
    }
    return null;
  }
  if (ent.type === 'BSPLINE') {
    const idx = t.subIndex ?? 0;
    if (idx >= 0 && idx < ent.poles.length) {
      return ent.poles[idx];
    }
    return null;
  }
  return null;
}

export function syncDrivenConstraintValues(
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>
) {
  for (const c of Object.values(constraints)) {
    if (c.isDriving !== false) continue;
    if (c.type === 'DIAMETER') {
      if (c.targets.length >= 1) {
        const ent = entities[c.targets[0].entityId];
        if (ent?.type === 'CIRCLE' || ent?.type === 'ARC' || ent?.type === 'SLOT') {
          c.value = ent.radius * 2;
        }
      }
    } else if (c.type === 'DISTANCE') {
      if (c.targets.length === 1) {
        const ent = entities[c.targets[0].entityId];
        if (ent?.type === 'LINE') {
          c.value = Math.hypot(ent.end.x - ent.start.x, ent.end.y - ent.start.y);
        } else if (ent?.type === 'CIRCLE' || ent?.type === 'ARC' || ent?.type === 'SLOT') {
          c.value = ent.radius;
        }
      } else if (c.targets.length >= 2) {
        const p1 = getTargetPoint2D(entities, c.targets[0]);
        const p2 = getTargetPoint2D(entities, c.targets[1]);
        if (p1 && p2) {
          c.value = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        } else {
          const e1 = entities[c.targets[0].entityId];
          const e2 = entities[c.targets[1].entityId];
          if (p1 && e2?.type === 'LINE') {
            const dx = e2.end.x - e2.start.x;
            const dy = e2.end.y - e2.start.y;
            const len = Math.hypot(dx, dy);
            if (len > 1e-6) {
              c.value = Math.abs((p1.x - e2.start.x) * dy - (p1.y - e2.start.y) * dx) / len;
            }
          } else if (p2 && e1?.type === 'LINE') {
            const dx = e1.end.x - e1.start.x;
            const dy = e1.end.y - e1.start.y;
            const len = Math.hypot(dx, dy);
            if (len > 1e-6) {
              c.value = Math.abs((p2.x - e1.start.x) * dy - (p2.y - e1.start.y) * dx) / len;
            }
          } else if (e1?.type === 'LINE' && e2?.type === 'LINE') {
            const dx = e2.end.x - e2.start.x;
            const dy = e2.end.y - e2.start.y;
            const len = Math.hypot(dx, dy);
            if (len > 1e-6) {
              c.value = Math.abs((e1.start.x - e2.start.x) * dy - (e1.start.y - e2.start.y) * dx) / len;
            }
          }
        }
      }
    } else if (c.type === 'DISTANCE_X') {
      if (c.targets.length === 1 && entities[c.targets[0].entityId]?.type === 'LINE') {
        const l = entities[c.targets[0].entityId] as SketchLineEntity;
        c.value = Math.abs(l.end.x - l.start.x);
      } else if (c.targets.length >= 2) {
        const p1 = getTargetPoint2D(entities, c.targets[0]);
        const p2 = getTargetPoint2D(entities, c.targets[1]);
        if (p1 && p2) c.value = Math.abs(p2.x - p1.x);
      }
    } else if (c.type === 'DISTANCE_Y') {
      if (c.targets.length === 1 && entities[c.targets[0].entityId]?.type === 'LINE') {
        const l = entities[c.targets[0].entityId] as SketchLineEntity;
        c.value = Math.abs(l.end.y - l.start.y);
      } else if (c.targets.length >= 2) {
        const p1 = getTargetPoint2D(entities, c.targets[0]);
        const p2 = getTargetPoint2D(entities, c.targets[1]);
        if (p1 && p2) c.value = Math.abs(p2.y - p1.y);
      }
    } else if (c.type === 'ANGLE' && c.targets.length >= 2) {
      const e1 = entities[c.targets[0].entityId];
      const e2 = entities[c.targets[1].entityId];
      if (e1?.type === 'LINE' && e2?.type === 'LINE') {
        const v1x = e1.end.x - e1.start.x;
        const v1y = e1.end.y - e1.start.y;
        const v2x = e2.end.x - e2.start.x;
        const v2y = e2.end.y - e2.start.y;
        const len1 = Math.hypot(v1x, v1y);
        const len2 = Math.hypot(v2x, v2y);
        if (len1 > 1e-6 && len2 > 1e-6) {
          const cosA = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (len1 * len2)));
          const deg = (Math.acos(cosA) * 180) / Math.PI;
          const prev = c.value ?? deg;
          c.value = Math.abs(180 - deg - prev) < Math.abs(deg - prev) ? 180 - deg : deg;
        }
      }
    } else if (c.type === 'ARC_LENGTH' && c.targets.length >= 1) {
      const ent = entities[c.targets[0].entityId];
      if (ent?.type === 'ARC') {
        let sweep = ent.endAngle - ent.startAngle;
        while (sweep < 0) sweep += 2 * Math.PI;
        while (sweep >= 2 * Math.PI) sweep -= 2 * Math.PI;
        c.value = ent.radius * sweep;
      }
    }
  }
}

/**
 * 從已套用偏移與反向之 SketchPlaneDefinition 反推原始基準平面 basePlane
 */
export function recoverBasePlane(
  effectivePlane: SketchPlaneDefinition,
  offsetDistance = 0,
  isReversed = false
): SketchPlaneDefinition {
  const baseOrigin = {
    x: effectivePlane.origin.x - effectivePlane.normal.x * offsetDistance,
    y: effectivePlane.origin.y - effectivePlane.normal.y * offsetDistance,
    z: effectivePlane.origin.z - effectivePlane.normal.z * offsetDistance,
  };
  const neg = (v: number) => (Math.abs(v) < 1e-15 ? 0 : -v);
  const baseNormal = isReversed
    ? {
        x: neg(effectivePlane.normal.x),
        y: neg(effectivePlane.normal.y),
        z: neg(effectivePlane.normal.z),
      }
    : { ...effectivePlane.normal };
  const baseXDir = isReversed
    ? {
        x: neg(effectivePlane.xDir.x),
        y: neg(effectivePlane.xDir.y),
        z: neg(effectivePlane.xDir.z),
      }
    : { ...effectivePlane.xDir };
  return {
    id: effectivePlane.id,
    name: effectivePlane.name,
    origin: baseOrigin,
    normal: baseNormal,
    xDir: baseXDir,
    yDir: { ...effectivePlane.yDir },
  };
}

// ==========================================
// Slice Interfaces & State Definitions
// ==========================================

export interface SketchLifecycleState {
  isSketching: boolean;
  activeSketchId: string | null;
  supportPlaneId: string | null;
  basePlane: SketchPlaneDefinition | null;
  plane: SketchPlaneDefinition | null;
  supportFaceRef: TopoSubShapeRef | null;
  attachmentOffset: number;
  isPlaneReversed: boolean;
  initialSnapshot: {
    entities: Record<string, SketchEntity>;
    constraints: Record<string, SketchConstraint>;
    textGroups?: SketchTextGroup[];
    supportPlaneId?: string;
    plane?: SketchPlaneDefinition;
    supportFaceRef?: TopoSubShapeRef | null;
    attachmentOffset?: number;
    isPlaneReversed?: boolean;
  } | null;
}

export interface SketchLifecycleActions {
  startSketch: (
    sketchId: string,
    supportPlaneId: string,
    plane?: SketchPlaneDefinition,
    supportFaceRef?: TopoSubShapeRef,
    attachmentOffset?: number,
    isPlaneReversed?: boolean
  ) => void;
  editSketch: (featureId: string) => boolean;
  confirmSketch: () => Promise<void>;
  cancelSketch: () => void;
  exitSketch: () => void;
  setSketchAttachment: (
    offsetOrSketchId: number | string,
    isReversedOrOffset?: boolean | number,
    maybeIsReversed?: boolean
  ) => Promise<void>;
  reattachSketchPlane: (
    sketchFeatureId: string,
    newSupportPlaneId: string,
    newPlaneDef?: SketchPlaneDefinition,
    newSupportFaceRef?: TopoSubShapeRef,
    offset?: number,
    isReversed?: boolean
  ) => Promise<boolean>;
  projectFromOtherSketch: (sourceSketchId: string, targetEntityIds?: string[]) => Promise<number>;
}

export interface SketchEntityConstraintState {
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  textGroups: SketchTextGroup[];
  activeTextGroupId: string | null;
  selectedConstraintId: string | null;
  dimensionOffsets: Record<string, number>;
  dimensionAngles: Record<string, number>;
}

export type SketchTextGroupInput = Omit<
  SketchTextGroup,
  'id' | 'generatedEntityIds' | 'generatedConstraintIds'
> & {
  id?: string;
};

export interface SketchEntityConstraintActions {
  addEntity: (entity: SketchEntity) => void;
  addEntities: (entities: SketchEntity[]) => void;
  updateEntity: (id: string, updates: Partial<SketchEntity>) => void;
  removeEntity: (id: string) => void;
  addConstraint: (constraint: SketchConstraint) => void;
  addConstraints: (constraints: SketchConstraint[]) => void;
  updateConstraint: (id: string, updates: Partial<SketchConstraint>) => void;
  updateConstraintValue: (id: string, value: number, expression?: string) => void;
  toggleConstraintDriving: (id: string) => Promise<boolean>;
  toggleConstraintActive: (id: string) => Promise<void>;
  removeConstraint: (id: string) => void;
  setDimensionOffset: (constraintId: string, offset: number) => void;
  setDimensionAngle: (constraintId: string, angle: number) => void;
  selectConstraint: (id: string | null) => void;
  clearAllConstraints: () => Promise<void>;
  clearAllSketchContent: () => void;
  renameConstraint: (id: string, name: string) => void;
  deleteSelectedEntities: () => void;
  joinSelectedEntities: (maxGap?: number) => Promise<boolean>;
  addOrUpdateTextGroup: (input: SketchTextGroupInput) => SketchTextGroup;
  removeTextGroup: (groupId: string) => void;
  setActiveTextGroupId: (groupId: string | null) => void;
}

export interface SketchHistoryClipboardState {
  sketchClipboard: {
    entities: SketchEntity[];
    constraints: SketchConstraint[];
  } | null;
  sketchPast: Array<{
    entities: Record<string, SketchEntity>;
    constraints: Record<string, SketchConstraint>;
  }>;
  sketchFuture: Array<{
    entities: Record<string, SketchEntity>;
    constraints: Record<string, SketchConstraint>;
  }>;
}

export interface SketchHistoryClipboardActions {
  pushSketchSnapshot: () => void;
  undoSketch: () => boolean;
  redoSketch: () => boolean;
  canUndoSketch: () => boolean;
  canRedoSketch: () => boolean;
  copySelectedEntities: () => void;
  cutSelectedEntities: () => void;
  pasteEntities: (offset?: Point2D) => Promise<string[]>;
}

export interface SketchDiagnosticsSolverState {
  isSolving: boolean;
  dof: number;
  solverStatus: SketchSolverStatus;
  entityDofMap: Record<string, boolean>;
  conflictingConstraintIds: string[];
  redundantConstraintIds: string[];
  partiallyRedundantConstraintIds: string[];
}

export interface SketchDiagnosticsSolverActions {
  scaleSketchOnFirstDrivingDimension: (
    constraintId: string,
    newValue: number,
    oldValue?: number
  ) => boolean;
  evaluateConstraintExpressions: () => Promise<{
    values: Record<string, number>;
    errors: Record<string, string>;
  }>;
  cleanupDegenerateAndDuplicates: (candidateIds?: string[]) => Promise<boolean>;
  setSolveResult: (result: SketchSolveResult) => void;
  removeRedundantConstraints: () => Promise<number>;
  repairMissingCoincidences: (maxGap?: number) => Promise<number>;
  autoHealSketch: (options?: {
    maxGap?: number;
    maxWhiskerLength?: number;
    splitTJunctions?: boolean;
  }) => Promise<{ repairedTotal: number; canMakeWireFace: boolean }>;
  solveSketch: () => Promise<SketchSolveResult>;
  dragSolve: (
    entityId: string,
    subIndex: number,
    targetX: number,
    targetY: number
  ) => Promise<SketchSolveResult>;
}

export interface SketchToolSelectionState {
  selectedEntityIds: string[];
  selectedTargets: ConstraintTarget[];
  activeTool: SketchActiveTool;
  isConstructionMode: boolean;
  rectMode: 'CORNER' | 'CENTER' | '3POINT' | 'PARALLELOGRAM';
  rectCornerRadius: number;
  circleMode: 'CENTER' | '3POINT';
  arcMode: '3POINT' | 'CENTER' | 'TANGENT';
  slotMode: 'STRAIGHT' | 'CENTER_STRAIGHT' | 'ARC' | '3POINT_ARC';
  filletRadius: number;
  filletPreserveCorner: boolean;
  chamferMode: 'EQUAL_DISTANCE' | 'ANGLE_DISTANCE';
  chamferDistance: number;
  chamferDistance2: number;
  chamferAngle: number;
  polygonSides: number;
  polygonMode: 'INSCRIBED' | 'CIRCUMSCRIBED';
  snapEnabled: boolean;
  showGrid: boolean;
  gridSnapEnabled: boolean;
  gridSize: number;
  autoConstraintsEnabled: boolean;
  activeSnap: SnapInference | null;
  activeDimensionInput: ActiveDimensionInput | null;
  showConstraintIcons: boolean;
}

export interface SketchToolSelectionActions {
  setActiveTool: (tool: SketchActiveTool) => void;
  selectEntity: (id: string, multi?: boolean) => void;
  selectEntities: (ids: string[], multi?: boolean) => void;
  selectTarget: (target: ConstraintTarget, multi?: boolean) => void;
  selectTargets: (targets: ConstraintTarget[], multi?: boolean) => void;
  clearSketchSelection: () => void;
  setShowConstraintIcons: (show: boolean) => void;
  selectUnderConstrainedEntities: () => string[];
  resetSketch: () => void;
  setIsConstructionMode: (val: boolean) => void;
  toggleConstructionMode: () => void;
  toggleSelectedEntitiesConstruction: () => void;
  setRectMode: (mode: 'CORNER' | 'CENTER' | '3POINT' | 'PARALLELOGRAM') => void;
  setRectCornerRadius: (radius: number) => void;
  setCircleMode: (mode: 'CENTER' | '3POINT') => void;
  setArcMode: (mode: '3POINT' | 'CENTER' | 'TANGENT') => void;
  setSlotMode: (mode: 'STRAIGHT' | 'CENTER_STRAIGHT' | 'ARC' | '3POINT_ARC') => void;
  setFilletRadius: (radius: number) => void;
  setFilletPreserveCorner: (preserve: boolean) => void;
  setChamferMode: (mode: 'EQUAL_DISTANCE' | 'ANGLE_DISTANCE') => void;
  setChamferDistance: (distance: number) => void;
  setChamferDistance2: (distance: number) => void;
  setChamferAngle: (angle: number) => void;
  setPolygonSides: (sides: number) => void;
  setPolygonMode: (mode: 'INSCRIBED' | 'CIRCUMSCRIBED') => void;
  setActiveSnap: (snap: SnapInference | null) => void;
  setSnapEnabled: (enabled: boolean) => void;
  setShowGrid: (show: boolean) => void;
  setGridSnapEnabled: (enabled: boolean) => void;
  setGridSize: (size: number) => void;
  setAutoConstraintsEnabled: (enabled: boolean) => void;
  selectAllEntities: () => void;
  openDimensionInput: (input: ActiveDimensionInput) => void;
  closeDimensionInput: () => void;
}

export type SketchLifecycleSlice = SketchLifecycleState & SketchLifecycleActions;
export type SketchEntityConstraintSlice = SketchEntityConstraintState & SketchEntityConstraintActions;
export type SketchHistoryClipboardSlice = SketchHistoryClipboardState & SketchHistoryClipboardActions;
export type SketchDiagnosticsSolverSlice = SketchDiagnosticsSolverState & SketchDiagnosticsSolverActions;
export type SketchToolSelectionSlice = SketchToolSelectionState & SketchToolSelectionActions;

export type SketchState = SketchLifecycleState &
  SketchEntityConstraintState &
  SketchHistoryClipboardState &
  SketchDiagnosticsSolverState &
  SketchToolSelectionState;

export type SketchActions = SketchLifecycleActions &
  SketchEntityConstraintActions &
  SketchHistoryClipboardActions &
  SketchDiagnosticsSolverActions &
  SketchToolSelectionActions;

export type SketchStore = SketchState & SketchActions;

export type SketchSlice<T> = StateCreator<
  SketchStore,
  [['zustand/immer', never]],
  [],
  T
>;
