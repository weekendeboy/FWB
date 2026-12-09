import {
  SketchSlice,
  SketchHistoryClipboardSlice,
} from './sketchStoreHelpers';
import { cloneEntitiesWithInternalConstraints } from '../../utils/sketchTransformUtils';
import { SketchEntity, SketchConstraint, Point2D } from '../../types/sketch';

export const createSketchHistoryClipboardSlice: SketchSlice<SketchHistoryClipboardSlice> = (
  set,
  get
) => ({
  sketchClipboard: null,
  sketchPast: [],
  sketchFuture: [],

  pushSketchSnapshot: () =>
    set((state) => {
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
    const previous = sketchPast[sketchPast.length - 1];
    const newPast = sketchPast.slice(0, sketchPast.length - 1);
    const current = {
      entities: JSON.parse(JSON.stringify(entities)) as Record<string, SketchEntity>,
      constraints: JSON.parse(JSON.stringify(constraints)) as Record<string, SketchConstraint>,
    };
    set((state) => {
      state.sketchPast = newPast;
      state.sketchFuture = [current, ...sketchFuture];
      state.entities = JSON.parse(JSON.stringify(previous.entities)) as Record<string, SketchEntity>;
      state.constraints = JSON.parse(JSON.stringify(previous.constraints)) as Record<string, SketchConstraint>;
      state.selectedEntityIds = [];
      state.selectedTargets = [];
      state.selectedConstraintId = null;
    });
    return true;
  },

  redoSketch: () => {
    const { sketchFuture, entities, constraints } = get();
    if (sketchFuture.length === 0) return false;
    const next = sketchFuture[0];
    const newFuture = sketchFuture.slice(1);
    const current = {
      entities: JSON.parse(JSON.stringify(entities)) as Record<string, SketchEntity>,
      constraints: JSON.parse(JSON.stringify(constraints)) as Record<string, SketchConstraint>,
    };
    set((state) => {
      state.sketchPast = [...state.sketchPast, current];
      state.sketchFuture = newFuture;
      state.entities = JSON.parse(JSON.stringify(next.entities)) as Record<string, SketchEntity>;
      state.constraints = JSON.parse(JSON.stringify(next.constraints)) as Record<string, SketchConstraint>;
      state.selectedEntityIds = [];
      state.selectedTargets = [];
      state.selectedConstraintId = null;
    });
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
