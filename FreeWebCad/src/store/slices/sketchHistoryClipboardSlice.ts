import {
  SketchSlice,
  SketchHistoryClipboardSlice,
} from './sketchStoreHelpers';
import { cloneEntitiesWithInternalConstraints } from '../../utils/sketchTransformUtils';
import { SketchEntity, SketchConstraint, Point2D } from '../../types/sketch';

const serializeSketchSnapshot = (
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>
): string => JSON.stringify({ entities, constraints });

export const createSketchHistoryClipboardSlice: SketchSlice<SketchHistoryClipboardSlice> = (
  set,
  get
) => ({
  sketchClipboard: null,
  sketchPast: [],
  sketchFuture: [],

  pushSketchSnapshot: () =>
    set((state) => {
      const currentSerialized = serializeSketchSnapshot(state.entities, state.constraints);
      const lastSnap = state.sketchPast[state.sketchPast.length - 1];
      if (lastSnap && serializeSketchSnapshot(lastSnap.entities, lastSnap.constraints) === currentSerialized) {
        return;
      }
      const snap = {
        entities: JSON.parse(JSON.stringify(state.entities)) as Record<string, SketchEntity>,
        constraints: JSON.parse(JSON.stringify(state.constraints)) as Record<string, SketchConstraint>,
      };
      state.sketchPast = [...state.sketchPast.slice(-49), snap];
      state.sketchFuture = [];
    }),

  undoSketch: () => {
    const { sketchPast, sketchFuture, entities, constraints } = get();
    if (sketchPast.length === 0) return false;
    const currentSerialized = serializeSketchSnapshot(entities, constraints);

    // 跳過與當前幾何／約束完全相同的空快照（例如僅選取或取消操作留下的無效步驟）
    let targetIndex = sketchPast.length - 1;
    while (
      targetIndex >= 0 &&
      serializeSketchSnapshot(sketchPast[targetIndex].entities, sketchPast[targetIndex].constraints) ===
        currentSerialized
    ) {
      targetIndex -= 1;
    }

    if (targetIndex < 0) {
      set((state) => {
        state.sketchPast = [];
      });
      return false;
    }

    const previous = sketchPast[targetIndex];
    const newPast = sketchPast.slice(0, targetIndex);
    const current = {
      entities: JSON.parse(JSON.stringify(entities)) as Record<string, SketchEntity>,
      constraints: JSON.parse(JSON.stringify(constraints)) as Record<string, SketchConstraint>,
    };
    const isPrevEmpty = Object.keys(previous.entities).length === 0;
    set((state) => {
      state.sketchPast = newPast;
      state.sketchFuture = [current, ...sketchFuture];
      state.entities = JSON.parse(JSON.stringify(previous.entities)) as Record<string, SketchEntity>;
      state.constraints = JSON.parse(JSON.stringify(previous.constraints)) as Record<string, SketchConstraint>;
      state.selectedEntityIds = [];
      state.selectedTargets = [];
      state.selectedConstraintId = null;
      state.conflictingConstraintIds = [];
      state.redundantConstraintIds = [];
      state.partiallyRedundantConstraintIds = [];
      if (isPrevEmpty) {
        state.dof = 0;
        state.solverStatus = 'EMPTY';
        state.entityDofMap = {};
      }
    });
    if (!isPrevEmpty) {
      void get().solveSketch().catch(() => {});
    }
    return true;
  },

  redoSketch: () => {
    const { sketchFuture, entities, constraints } = get();
    if (sketchFuture.length === 0) return false;
    const currentSerialized = serializeSketchSnapshot(entities, constraints);
    let targetIndex = 0;
    while (
      targetIndex < sketchFuture.length &&
      serializeSketchSnapshot(sketchFuture[targetIndex].entities, sketchFuture[targetIndex].constraints) ===
        currentSerialized
    ) {
      targetIndex += 1;
    }
    if (targetIndex >= sketchFuture.length) {
      set((state) => {
        state.sketchFuture = [];
      });
      return false;
    }

    const next = sketchFuture[targetIndex];
    const newFuture = sketchFuture.slice(targetIndex + 1);
    const current = {
      entities: JSON.parse(JSON.stringify(entities)) as Record<string, SketchEntity>,
      constraints: JSON.parse(JSON.stringify(constraints)) as Record<string, SketchConstraint>,
    };
    const isNextEmpty = Object.keys(next.entities).length === 0;
    set((state) => {
      state.sketchPast = [...state.sketchPast, current];
      state.sketchFuture = newFuture;
      state.entities = JSON.parse(JSON.stringify(next.entities)) as Record<string, SketchEntity>;
      state.constraints = JSON.parse(JSON.stringify(next.constraints)) as Record<string, SketchConstraint>;
      state.selectedEntityIds = [];
      state.selectedTargets = [];
      state.selectedConstraintId = null;
      state.conflictingConstraintIds = [];
      state.redundantConstraintIds = [];
      state.partiallyRedundantConstraintIds = [];
      if (isNextEmpty) {
        state.dof = 0;
        state.solverStatus = 'EMPTY';
        state.entityDofMap = {};
      }
    });
    if (!isNextEmpty) {
      void get().solveSketch().catch(() => {});
    }
    return true;
  },

  canUndoSketch: () => get().sketchPast.length > 0,
  canRedoSketch: () => get().sketchFuture.length > 0,

  copySelectedEntities: () => {
    const { entities, constraints, selectedEntityIds } = get();
    if (selectedEntityIds.length === 0) return;
    const selSet = new Set(selectedEntityIds);
    const selectedEntitiesList: SketchEntity[] = [];
    for (const id of selectedEntityIds) {
      if (entities[id]) {
        selectedEntitiesList.push(JSON.parse(JSON.stringify(entities[id])));
      }
    }
    if (selectedEntitiesList.length === 0) return;

    const selectedConstraintsList: SketchConstraint[] = [];
    for (const c of Object.values(constraints)) {
      if (c.targets.length > 0 && c.targets.every((t) => selSet.has(t.entityId))) {
        if (c.type !== 'FIXED' && c.type !== 'BLOCK' && c.type !== 'LOCK') {
          selectedConstraintsList.push(JSON.parse(JSON.stringify(c)));
        }
      }
    }

    set((state) => {
      state.sketchClipboard = {
        entities: selectedEntitiesList,
        constraints: selectedConstraintsList,
      };
    });
  },

  cutSelectedEntities: () => {
    get().copySelectedEntities();
    get().deleteSelectedEntities();
  },

  pasteEntities: async (offset: Point2D = { x: 10, y: 10 }) => {
    const { sketchClipboard } = get();
    if (!sketchClipboard || sketchClipboard.entities.length === 0) return [];

    const { newEntities, newConstraints } = cloneEntitiesWithInternalConstraints(
      sketchClipboard.entities,
      sketchClipboard.constraints,
      sketchClipboard.entities.map((e) => e.id),
      offset
    );

    get().pushSketchSnapshot();

    set((state) => {
      for (const ent of newEntities) {
        state.entities[ent.id] = ent;
      }
      for (const c of newConstraints) {
        state.constraints[c.id] = c;
      }
      state.selectedEntityIds = newEntities.map((e) => e.id);
      state.selectedTargets = [];
    });

    await get().solveSketch();
    return newEntities.map((e) => e.id);
  },
});
