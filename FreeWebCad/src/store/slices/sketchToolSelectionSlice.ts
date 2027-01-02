import {
  SketchSlice,
  SketchActiveTool,
  SketchToolSelectionSlice,
  getStoredPreference,
  setStoredPreference,
} from './sketchStoreHelpers';
import { ConstraintTarget } from '../../types/sketch';

const PURE_DRAWING_TOOLS: ReadonlySet<SketchActiveTool> = new Set<SketchActiveTool>([
  'LINE',
  'RECT',
  'CIRCLE',
  'ARC',
  'ELLIPSE',
  'ARC_OF_ELLIPSE',
  'PARABOLA',
  'HYPERBOLA',
  'ARC_OF_HYPERBOLA',
  'SLOT',
  'POLYGON',
  'BSPLINE',
  'POINT',
  'TEXT',
]);

export const createSketchToolSelectionSlice: SketchSlice<SketchToolSelectionSlice> = (
  set,
  get
) => ({
  selectedEntityIds: [],
  selectedTargets: [],
  activeTool: null,
  isConstructionMode: false,
  rectMode: 'CORNER',
  rectCornerRadius: 0,
  circleMode: 'CENTER',
  arcMode: '3POINT',
  slotMode: 'STRAIGHT',
  filletRadius: 10,
  filletPreserveCorner: true,
  chamferMode: 'EQUAL_DISTANCE',
  chamferDistance: 10,
  chamferDistance2: 10,
  chamferAngle: 45,
  polygonSides: 6,
  polygonMode: 'INSCRIBED',
  snapEnabled: getStoredPreference('fwc_sketch_snapEnabled', true),
  showGrid: getStoredPreference('fwc_sketch_showGrid', true),
  gridSnapEnabled: getStoredPreference('fwc_sketch_gridSnapEnabled', false),
  gridSize: getStoredPreference('fwc_sketch_gridSize', 1),
  autoConstraintsEnabled: getStoredPreference('fwc_sketch_autoConstraintsEnabled', true),
  activeSnap: null,
  activeDimensionInput: null,
  showConstraintIcons: true,

  setActiveTool: (tool) =>
    set((state) => {
      state.activeTool = tool;
      state.activeSnap = null;
      if (tool !== null && PURE_DRAWING_TOOLS.has(tool)) {
        state.selectedEntityIds = [];
        state.selectedTargets = [];
        state.selectedConstraintId = null;
      }
    }),

  selectEntity: (id, multi = false) =>
    set((state) => {
      if (!multi) {
        state.selectedEntityIds = [id];
        state.selectedTargets = [{ entityId: id, subIndex: -1 }];
      } else {
        const index = state.selectedEntityIds.indexOf(id);
        if (index >= 0) {
          state.selectedEntityIds.splice(index, 1);
          state.selectedTargets = state.selectedTargets.filter((t) => t.entityId !== id);
        } else {
          state.selectedEntityIds.push(id);
          state.selectedTargets.push({ entityId: id, subIndex: -1 });
        }
      }
    }),

  selectEntities: (ids, multi = false) =>
    set((state) => {
      if (!multi) {
        state.selectedEntityIds = [...ids];
        state.selectedTargets = ids.map((id) => ({ entityId: id, subIndex: -1 }));
      } else {
        for (const id of ids) {
          if (!state.selectedEntityIds.includes(id)) {
            state.selectedEntityIds.push(id);
            state.selectedTargets.push({ entityId: id, subIndex: -1 });
          }
        }
      }
    }),

  selectTarget: (target: ConstraintTarget, multi = false) =>
    set((state) => {
      if (!multi) {
        state.selectedTargets = [target];
        state.selectedEntityIds = [target.entityId];
      } else {
        const index = state.selectedTargets.findIndex(
          (t) => t.entityId === target.entityId && (t.subIndex ?? -1) === (target.subIndex ?? -1)
        );
        if (index >= 0) {
          state.selectedTargets.splice(index, 1);
        } else {
          state.selectedTargets.push(target);
        }
        state.selectedEntityIds = Array.from(new Set(state.selectedTargets.map((t) => t.entityId)));
      }
    }),

  selectTargets: (targets: ConstraintTarget[], multi = false) =>
    set((state) => {
      if (!multi) {
        state.selectedTargets = [...targets];
      } else {
        for (const target of targets) {
          const exists = state.selectedTargets.some(
            (t) => t.entityId === target.entityId && (t.subIndex ?? -1) === (target.subIndex ?? -1)
          );
          if (!exists) {
            state.selectedTargets.push(target);
          }
        }
      }
      state.selectedEntityIds = Array.from(new Set(state.selectedTargets.map((t) => t.entityId)));
    }),

  clearSketchSelection: () =>
    set((state) => {
      state.selectedEntityIds = [];
      state.selectedTargets = [];
      state.selectedConstraintId = null;
    }),

  setShowConstraintIcons: (show) =>
    set((state) => {
      state.showConstraintIcons = show;
    }),

  selectUnderConstrainedEntities: () => {
    const { entities, entityDofMap } = get();
    const underIds = Object.keys(entities).filter((id) => entityDofMap[id] === false);
    get().selectEntities(underIds);
    return underIds;
  },

  resetSketch: () =>
    set((state) => {
      state.entities = {};
      state.constraints = {};
      state.textGroups = [];
      state.activeTextGroupId = null;
      state.selectedEntityIds = [];
      state.selectedTargets = [];
      state.selectedConstraintId = null;
      state.dimensionOffsets = {};
      state.dimensionAngles = {};
      state.dof = 0;
      state.solverStatus = 'EMPTY';
      state.entityDofMap = {};
      state.activeSnap = null;
      state.conflictingConstraintIds = [];
      state.redundantConstraintIds = [];
      state.partiallyRedundantConstraintIds = [];
      state.activeDimensionInput = null;
      state.sketchPast = [];
      state.sketchFuture = [];
    }),

  setIsConstructionMode: (val) =>
    set((state) => {
      state.isConstructionMode = val;
    }),

  toggleConstructionMode: () =>
    set((state) => {
      state.isConstructionMode = !state.isConstructionMode;
    }),

  toggleSelectedEntitiesConstruction: () => {
    if (get().selectedEntityIds.length === 0) return;
    get().pushSketchSnapshot();
    set((state) => {
      for (const id of state.selectedEntityIds) {
        const entity = state.entities[id];
        if (entity) {
          entity.isConstruction = !entity.isConstruction;
        }
      }
    });
    get().solveSketch().catch(() => {});
  },

  setRectMode: (mode) =>
    set((state) => {
      state.rectMode = mode;
    }),

  setRectCornerRadius: (radius) =>
    set((state) => {
      state.rectCornerRadius = radius;
    }),

  setCircleMode: (mode) =>
    set((state) => {
      state.circleMode = mode;
    }),

  setArcMode: (mode) =>
    set((state) => {
      state.arcMode = mode;
    }),

  setSlotMode: (mode) =>
    set((state) => {
      state.slotMode = mode;
    }),

  setFilletRadius: (radius) =>
    set((state) => {
      state.filletRadius = radius;
    }),

  setFilletPreserveCorner: (preserve) =>
    set((state) => {
      state.filletPreserveCorner = preserve;
    }),

  setChamferMode: (mode) =>
    set((state) => {
      state.chamferMode = mode;
    }),

  setChamferDistance: (distance) =>
    set((state) => {
      state.chamferDistance = distance;
    }),

  setChamferDistance2: (distance) =>
    set((state) => {
      state.chamferDistance2 = distance;
    }),

  setChamferAngle: (angle) =>
    set((state) => {
      state.chamferAngle = angle;
    }),

  setPolygonSides: (sides) =>
    set((state) => {
      state.polygonSides = Math.max(3, Math.min(32, Math.round(sides)));
    }),

  setPolygonMode: (mode) =>
    set((state) => {
      state.polygonMode = mode;
    }),

  setActiveSnap: (snap) =>
    set((state) => {
      state.activeSnap = snap;
    }),

  setSnapEnabled: (enabled) => {
    setStoredPreference('fwc_sketch_snapEnabled', enabled);
    set((state) => {
      state.snapEnabled = enabled;
    });
  },

  setShowGrid: (show) => {
    setStoredPreference('fwc_sketch_showGrid', show);
    set((state) => {
      state.showGrid = show;
    });
  },

  setGridSnapEnabled: (enabled) => {
    setStoredPreference('fwc_sketch_gridSnapEnabled', enabled);
    set((state) => {
      state.gridSnapEnabled = enabled;
    });
  },

  setGridSize: (size) => {
    setStoredPreference('fwc_sketch_gridSize', size);
    set((state) => {
      state.gridSize = size;
    });
  },

  setAutoConstraintsEnabled: (enabled) => {
    setStoredPreference('fwc_sketch_autoConstraintsEnabled', enabled);
    set((state) => {
      state.autoConstraintsEnabled = enabled;
    });
  },

  selectAllEntities: () =>
    set((state) => {
      state.selectedEntityIds = Object.keys(state.entities);
      state.selectedTargets = [];
    }),

  openDimensionInput: (input) =>
    set((state) => {
      state.activeDimensionInput = input;
    }),

  closeDimensionInput: () =>
    set((state) => {
      state.activeDimensionInput = null;
    }),
});
