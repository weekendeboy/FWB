import {
  SketchSlice,
  SketchEntityConstraintSlice,
  syncDrivenConstraintValues,
} from './sketchStoreHelpers';
import { useCadStore } from '../useCadStore';
import { useUIStore } from '../useUIStore';
import { syncSketchConstraintExpressions } from '../../utils/mathExpressionParser';
import { joinCurveEndpoints } from '../../utils/sketchTransformUtils';
import { generateSketchTextEntities } from '../../utils/fontTextGenerator';
import { ConstraintTarget, SketchTextGroup } from '../../types/sketch';

export const createSketchEntityConstraintSlice: SketchSlice<SketchEntityConstraintSlice> = (
  set,
  get
) => ({
  entities: {},
  constraints: {},
  textGroups: [],
  activeTextGroupId: null,
  selectedConstraintId: null,
  dimensionOffsets: {},
  dimensionAngles: {},

  addEntity: (entity) =>
    set((state) => {
      state.entities[entity.id] = entity;
    }),

  addEntities: (entities) =>
    set((state) => {
      for (const entity of entities) {
        state.entities[entity.id] = entity;
      }
    }),

  updateEntity: (id, updates) =>
    set((state) => {
      const entity = state.entities[id];
      if (entity) {
        Object.assign(entity, updates);
      }
    }),

  removeEntity: (id) =>
    set((state) => {
      const removedGroupId = state.entities[id]?.textGroupId;
      delete state.entities[id];
      state.selectedEntityIds = state.selectedEntityIds.filter((eId) => eId !== id);
      state.selectedTargets = state.selectedTargets.filter((t) => t.entityId !== id);
      // Clean up associated constraints
      for (const [cId, constraint] of Object.entries(state.constraints)) {
        if (constraint.targets.some((t) => t.entityId === id)) {
          delete state.constraints[cId];
        }
      }
      if (removedGroupId) {
        const grp = state.textGroups.find((g) => g.id === removedGroupId);
        if (grp) {
          grp.generatedEntityIds = grp.generatedEntityIds.filter((eid) => eid !== id);
        }
      }
    }),

  addConstraint: (constraint) =>
    set((state) => {
      state.constraints[constraint.id] = constraint;
      syncSketchConstraintExpressions(
        state.constraints,
        useCadStore.getState().document?.variables
      );
    }),

  addConstraints: (constraints) =>
    set((state) => {
      for (const c of constraints) {
        state.constraints[c.id] = c;
      }
      syncSketchConstraintExpressions(
        state.constraints,
        useCadStore.getState().document?.variables
      );
    }),

  updateConstraint: (id, updates) =>
    set((state) => {
      const c = state.constraints[id];
      if (c) {
        Object.assign(c, updates);
        syncSketchConstraintExpressions(
          state.constraints,
          useCadStore.getState().document?.variables
        );
      }
    }),

  updateConstraintValue: (id, value, expression) =>
    set((state) => {
      const c = state.constraints[id];
      if (c) {
        c.value = value;
        c.expression = expression && expression.trim() ? expression.trim() : undefined;
        syncSketchConstraintExpressions(
          state.constraints,
          useCadStore.getState().document?.variables
        );
      }
    }),

  toggleConstraintDriving: async (id: string): Promise<boolean> => {
    const c = get().constraints[id];
    if (!c) return false;

    // Case 1: Switching from Driving (true) to Driven (false)
    // Always safe (releases a degree of freedom)
    if (c.isDriving !== false) {
      get().pushSketchSnapshot();
      set((state) => {
        const targetConstraint = state.constraints[id];
        if (targetConstraint) {
          targetConstraint.isDriving = false;
        }
        syncDrivenConstraintValues(state.entities, state.constraints);
      });
      await get().solveSketch().catch(() => {});
      return true;
    }

    // Case 2: Switching from Driven (false) to Driving (true)
    // 1. Snapshot prior state
    get().pushSketchSnapshot();
    // 2. Synchronize current measured geometry value to constraint.value before setting isDriving = true
    set((state) => {
      syncDrivenConstraintValues(state.entities, state.constraints);
      const targetConstraint = state.constraints[id];
      if (targetConstraint) {
        targetConstraint.isDriving = true;
      }
    });

    // 3. Solve and pre-check convergence
    try {
      const res = await get().solveSketch();
      const isThisConstraintConflicting =
        res.conflictingConstraints.includes(id) ||
        res.redundantConstraints.includes(id);

      if (
        isThisConstraintConflicting ||
        (res.status === 'FAILED' && isThisConstraintConflicting)
      ) {
        get().undoSketch();
        set((state) => {
          state.sketchFuture.shift();
        });
        await get().solveSketch().catch(() => {});
        const msg = '無法切換為驅動尺寸：將導致草圖過約束或約束衝突，已自動維持為從動參考尺寸';
        useUIStore.getState().setStatusMessage(msg);
        const cadState = useCadStore.getState() as unknown as { setStatusMessage?: (m: string) => void };
        cadState.setStatusMessage?.(msg);
        return false;
      }
      return true;
    } catch {
      get().undoSketch();
      set((state) => {
        state.sketchFuture.shift();
      });
      await get().solveSketch().catch(() => {});
      const msg = '無法切換為驅動尺寸：將導致草圖過約束或約束衝突，已自動維持為從動參考尺寸';
      useUIStore.getState().setStatusMessage(msg);
      const cadState = useCadStore.getState() as unknown as { setStatusMessage?: (m: string) => void };
      cadState.setStatusMessage?.(msg);
      return false;
    }
  },

  toggleConstraintActive: async (id: string): Promise<void> => {
    const c = get().constraints[id];
    if (!c) return;

    get().pushSketchSnapshot();
    set((state) => {
      const target = state.constraints[id];
      if (target) {
        target.isActive = target.isActive === false ? true : false;
      }
    });

    await get().solveSketch().catch(() => {});
  },

  removeConstraint: (id) =>
    set((state) => {
      delete state.constraints[id];
      if (state.selectedConstraintId === id) {
        state.selectedConstraintId = null;
      }
    }),

  setDimensionOffset: (constraintId, offset) =>
    set((state) => {
      state.dimensionOffsets[constraintId] = offset;
    }),

  setDimensionAngle: (constraintId, angle) =>
    set((state) => {
      state.dimensionAngles[constraintId] = angle;
    }),

  selectConstraint: (id) =>
    set((state) => {
      state.selectedConstraintId = id;
    }),

  clearAllConstraints: async () => {
    if (Object.keys(get().constraints).length === 0) return;
    get().pushSketchSnapshot();
    set((state) => {
      state.constraints = {};
      state.selectedConstraintId = null;
      state.dimensionOffsets = {};
      state.dimensionAngles = {};
      state.conflictingConstraintIds = [];
      state.redundantConstraintIds = [];
      state.partiallyRedundantConstraintIds = [];
    });
    await get().solveSketch().catch(() => {});
  },

  clearAllSketchContent: () => {
    get().pushSketchSnapshot();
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
      state.conflictingConstraintIds = [];
      state.redundantConstraintIds = [];
      state.partiallyRedundantConstraintIds = [];
      state.activeDimensionInput = null;
    });
  },

  renameConstraint: (id, name) =>
    set((state) => {
      const c = state.constraints[id];
      if (c) {
        c.name = name.trim() ? name.trim() : undefined;
        syncSketchConstraintExpressions(
          state.constraints,
          useCadStore.getState().document?.variables
        );
      }
    }),

  deleteSelectedEntities: () => {
    const { selectedEntityIds, selectedConstraintId } = get();
    if (selectedEntityIds.length === 0) {
      if (selectedConstraintId) {
        get().pushSketchSnapshot();
        set((state) => {
          delete state.constraints[selectedConstraintId];
          state.selectedConstraintId = null;
        });
        get().solveSketch().catch(() => {});
      }
      return;
    }
    get().pushSketchSnapshot();
    set((state) => {
      const removedIds = new Set(selectedEntityIds);
      for (const id of selectedEntityIds) {
        delete state.entities[id];
        for (const [cId, constraint] of Object.entries(state.constraints)) {
          if (constraint.targets.some((t) => t.entityId === id)) {
            delete state.constraints[cId];
          }
        }
      }
      state.textGroups = state.textGroups
        .map((g) => ({
          ...g,
          generatedEntityIds: g.generatedEntityIds.filter((eid) => !removedIds.has(eid)),
        }))
        .filter((g) => g.generatedEntityIds.length > 0 || g.text.trim().length === 0);
      state.selectedEntityIds = [];
      state.selectedTargets = [];
      if (selectedConstraintId && !state.constraints[selectedConstraintId]) {
        state.selectedConstraintId = null;
      }
    });
  },

  joinSelectedEntities: async (maxGap = 5.0) => {
    const { entities, constraints, selectedEntityIds, selectedTargets } = get();
    let targetsOrIds: string[] | ConstraintTarget[] = [];
    if (selectedTargets.length >= 2) {
      targetsOrIds = selectedTargets.slice(0, 2);
    } else if (selectedEntityIds.length >= 2) {
      targetsOrIds = selectedEntityIds.slice(0, 2);
    } else {
      return false;
    }

    const res = joinCurveEndpoints(entities, constraints, targetsOrIds, { maxGap });
    if (!res.success) {
      return false;
    }

    get().pushSketchSnapshot();
    set((state) => {
      if (res.removedEntityIds) {
        for (const rid of res.removedEntityIds) {
          delete state.entities[rid];
        }
      }
      if (res.mergedEntity) {
        state.entities[res.mergedEntity.id] = res.mergedEntity;
      }
      for (const ent of res.modifiedEntities) {
        state.entities[ent.id] = ent;
      }
      for (const c of res.newConstraints) {
        state.constraints[c.id] = c;
      }
    });

    await get().solveSketch();
    return true;
  },

  addOrUpdateTextGroup: (input) => {
    const groupId =
      input.id && input.id.trim().length > 0
        ? input.id.trim()
        : `textgrp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    let resultingGroup!: SketchTextGroup;
    set((state) => {
      // 先徹底清除此群組先前生成之所有舊圖元與約束，確保零孤兒殘留
      const existingIdx = state.textGroups.findIndex((g) => g.id === groupId);
      const oldEntitySet = new Set<string>();
      const oldConstraintSet = new Set<string>();

      if (existingIdx >= 0) {
        for (const eid of state.textGroups[existingIdx].generatedEntityIds) {
          oldEntitySet.add(eid);
        }
        for (const cid of state.textGroups[existingIdx].generatedConstraintIds) {
          oldConstraintSet.add(cid);
        }
      }
      for (const [eid, ent] of Object.entries(state.entities)) {
        if (ent.textGroupId === groupId) {
          oldEntitySet.add(eid);
        }
      }
      for (const eid of oldEntitySet) {
        delete state.entities[eid];
      }
      for (const [cid, c] of Object.entries(state.constraints)) {
        if (
          oldConstraintSet.has(cid) ||
          c.targets.some((t) => oldEntitySet.has(t.entityId))
        ) {
          delete state.constraints[cid];
        }
      }
      state.selectedEntityIds = state.selectedEntityIds.filter((id) => !oldEntitySet.has(id));
      state.selectedTargets = state.selectedTargets.filter((t) => !oldEntitySet.has(t.entityId));

      const gen = generateSketchTextEntities(
        {
          id: groupId,
          text: input.text,
          origin: { ...input.origin },
          height: input.height,
          charSpacingFactor: input.charSpacingFactor,
          italicAngleDeg: input.italicAngleDeg,
          alignment: input.alignment,
          angleDeg: input.angleDeg,
          guideEntityId: input.guideEntityId,
          reversePath: input.reversePath,
          offsetFromGuide: input.offsetFromGuide,
          fontSource: input.fontSource,
          customFontName: input.customFontName,
          customFontBase64: input.customFontBase64,
        },
        state.entities
      );

      for (const ent of gen.entities) {
        state.entities[ent.id] = ent;
      }
      for (const c of gen.constraints) {
        state.constraints[c.id] = c;
      }

      resultingGroup = {
        id: groupId,
        text: input.text,
        origin: { ...input.origin },
        height: input.height,
        charSpacingFactor: input.charSpacingFactor,
        italicAngleDeg: input.italicAngleDeg,
        alignment: input.alignment,
        angleDeg: input.angleDeg,
        guideEntityId: input.guideEntityId,
        reversePath: input.reversePath,
        offsetFromGuide: input.offsetFromGuide,
        fontSource: input.fontSource,
        customFontName: input.customFontName,
        customFontBase64: input.customFontBase64,
        generatedEntityIds: gen.entities.map((e) => e.id),
        generatedConstraintIds: gen.constraints.map((c) => c.id),
      };

      if (existingIdx >= 0) {
        state.textGroups[existingIdx] = resultingGroup;
      } else {
        state.textGroups.push(resultingGroup);
      }
      state.activeTextGroupId = groupId;
    });

    return resultingGroup;
  },

  removeTextGroup: (groupId) =>
    set((state) => {
      const idx = state.textGroups.findIndex((g) => g.id === groupId);
      const removedEntities = new Set<string>();
      const removedConstraints = new Set<string>();
      if (idx >= 0) {
        for (const eid of state.textGroups[idx].generatedEntityIds) removedEntities.add(eid);
        for (const cid of state.textGroups[idx].generatedConstraintIds) removedConstraints.add(cid);
        state.textGroups.splice(idx, 1);
      }
      for (const [eid, ent] of Object.entries(state.entities)) {
        if (ent.textGroupId === groupId) {
          removedEntities.add(eid);
        }
      }
      for (const eid of removedEntities) {
        delete state.entities[eid];
      }
      for (const [cid, c] of Object.entries(state.constraints)) {
        if (
          removedConstraints.has(cid) ||
          c.targets.some((t) => removedEntities.has(t.entityId))
        ) {
          delete state.constraints[cid];
        }
      }
      state.selectedEntityIds = state.selectedEntityIds.filter((id) => !removedEntities.has(id));
      state.selectedTargets = state.selectedTargets.filter((t) => !removedEntities.has(t.entityId));
      if (state.activeTextGroupId === groupId) {
        state.activeTextGroupId = null;
      }
    }),

  setActiveTextGroupId: (groupId) =>
    set((state) => {
      state.activeTextGroupId = groupId;
    }),
});
