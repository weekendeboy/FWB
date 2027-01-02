import {
  SketchSlice,
  SketchDiagnosticsSolverSlice,
  syncDrivenConstraintValues,
} from './sketchStoreHelpers';
import { useCadStore } from '../useCadStore';
import { useUIStore } from '../useUIStore';
import { workerPool } from '../../workers/workerPool';
import { syncSketchConstraintExpressions } from '../../utils/mathExpressionParser';
import {
  computeSketchDiagnostics,
  findMissingCoincidences,
  autoRepairMissingCoincidences,
  autoHealSketchTopology,
} from '../../utils/sketchTransformUtils';

export const createSketchDiagnosticsSolverSlice: SketchSlice<SketchDiagnosticsSolverSlice> = (
  set,
  get
) => {
  let activeSolveCount = 0;
  return {
  isSolving: false,
  dof: 0,
  solverStatus: 'EMPTY',
  entityDofMap: {},
  conflictingConstraintIds: [],
  redundantConstraintIds: [],
  partiallyRedundantConstraintIds: [],

  scaleSketchOnFirstDrivingDimension: (constraintId, newValue, oldValue) => {
    let scaled = false;
    set((state) => {
      // 判定條件：當前草圖中僅有 1 個線性驅動尺寸約束 (DISTANCE, DISTANCE_X, DISTANCE_Y, DIAMETER)
      const drivingLinear = Object.values(state.constraints).filter(
        (c) =>
          c.isDriving &&
          (c.type === 'DISTANCE' ||
            c.type === 'DISTANCE_X' ||
            c.type === 'DISTANCE_Y' ||
            c.type === 'DIAMETER')
      );

      if (drivingLinear.length !== 1 || drivingLinear[0].id !== constraintId) {
        return;
      }

      const effOldVal = oldValue ?? drivingLinear[0].value ?? 0;
      if (effOldVal <= 1e-4 || newValue <= 1e-4) {
        return;
      }

      const scale = newValue / effOldVal;
      if (Math.abs(scale - 1) < 1e-5) {
        return;
      }

      // 縮放錨定中心：以原點 (0, 0) 為基準等比縮放全草圖
      const center = { x: 0, y: 0 };

      // 以 center 為中心，將草圖內全部圖元等比例縮放
      for (const ent of Object.values(state.entities)) {
        if (ent.type === 'POINT') {
          ent.position.x = center.x + (ent.position.x - center.x) * scale;
          ent.position.y = center.y + (ent.position.y - center.y) * scale;
        } else if (ent.type === 'LINE') {
          ent.start.x = center.x + (ent.start.x - center.x) * scale;
          ent.start.y = center.y + (ent.start.y - center.y) * scale;
          ent.end.x = center.x + (ent.end.x - center.x) * scale;
          ent.end.y = center.y + (ent.end.y - center.y) * scale;
        } else if (ent.type === 'CIRCLE') {
          ent.center.x = center.x + (ent.center.x - center.x) * scale;
          ent.center.y = center.y + (ent.center.y - center.y) * scale;
          ent.radius *= scale;
        } else if (ent.type === 'ARC') {
          ent.center.x = center.x + (ent.center.x - center.x) * scale;
          ent.center.y = center.y + (ent.center.y - center.y) * scale;
          ent.radius *= scale;
        } else if (ent.type === 'SLOT') {
          ent.center1.x = center.x + (ent.center1.x - center.x) * scale;
          ent.center1.y = center.y + (ent.center1.y - center.y) * scale;
          ent.center2.x = center.x + (ent.center2.x - center.x) * scale;
          ent.center2.y = center.y + (ent.center2.y - center.y) * scale;
          ent.radius *= scale;
        }
      }

      // 同步縮放 LOCK 約束固定座標
      for (const c of Object.values(state.constraints)) {
        if (c.type === 'LOCK') {
          if (c.valueX !== undefined) {
            c.valueX = center.x + (c.valueX - center.x) * scale;
          }
          if (c.valueY !== undefined) {
            c.valueY = center.y + (c.valueY - center.y) * scale;
          }
        }
      }

      // 同步縮放尺寸偏移量，使視埠標註外觀比例一致
      for (const dimKey of Object.keys(state.dimensionOffsets)) {
        state.dimensionOffsets[dimKey] *= scale;
      }

      // 更新此尺寸約束值
      state.constraints[constraintId].value = newValue;
      scaled = true;
    });
    return scaled;
  },

  evaluateConstraintExpressions: async () => {
    let evalResult: { values: Record<string, number>; errors: Record<string, string> } = {
      values: {},
      errors: {},
    };
    set((state) => {
      const res = syncSketchConstraintExpressions(
        state.constraints,
        useCadStore.getState().document?.variables
      );
      evalResult = { values: res.values, errors: res.errors };
    });
    await get().solveSketch().catch(() => {});
    return evalResult;
  },

  cleanupDegenerateAndDuplicates: async (candidateIds?: string[]): Promise<boolean> => {
    let toRemove = candidateIds;
    if (!toRemove) {
      const report = computeSketchDiagnostics(get().entities);
      const setIds = new Set<string>(report.degenerateEntities ?? []);
      for (const pair of report.overlappingSegments ?? []) {
        if (pair.length >= 2) setIds.add(pair[1]);
      }
      toRemove = Array.from(setIds);
    }
    if (toRemove.length === 0) return true;

    get().pushSketchSnapshot();
    for (const id of toRemove) {
      get().removeEntity(id);
    }

    try {
      const res = await get().solveSketch();
      if (
        res.status === 'FAILED' ||
        res.status === 'OVER_CONSTRAINED' ||
        res.conflictingConstraints.length > 0
      ) {
        get().undoSketch();
        await get().solveSketch().catch(() => {});
        const msg = '清理圖元後草圖求解失敗或引發過定義，已自動還原復原草圖';
        useUIStore.getState().setStatusMessage(msg);
        const cadState = useCadStore.getState() as unknown as { setStatusMessage?: (m: string) => void };
        cadState.setStatusMessage?.(msg);
        return false;
      }
      const msg = `已清理 ${toRemove.length} 個退化或重複圖元`;
      useUIStore.getState().setStatusMessage(msg);
      return true;
    } catch {
      get().undoSketch();
      await get().solveSketch().catch(() => {});
      const msg = '清理圖元後求解拋出異常，已自動復原草圖';
      useUIStore.getState().setStatusMessage(msg);
      const cadState = useCadStore.getState() as unknown as { setStatusMessage?: (m: string) => void };
      cadState.setStatusMessage?.(msg);
      return false;
    }
  },

  setSolveResult: (result) =>
    set((state) => {
      state.solverStatus = result.status;
      state.dof = result.dof;
      state.entities = result.entities;
      state.conflictingConstraintIds = result.conflictingConstraints;
      state.redundantConstraintIds = result.redundantConstraints;
      state.partiallyRedundantConstraintIds = result.partiallyRedundantConstraints ?? [];
      const incomingMap = { ...(result.entityDofMap ?? {}) };
      const entityIds = Object.keys(result.entities);
      if (
        entityIds.length > 0 &&
        (result.status === 'FULLY_CONSTRAINED' ||
          (result.dof === 0 &&
            result.status !== 'OVER_CONSTRAINED' &&
            result.status !== 'FAILED' &&
            result.status !== 'EMPTY' &&
            result.conflictingConstraints.length === 0))
      ) {
        for (const id of entityIds) {
          if (incomingMap[id] === undefined) {
            incomingMap[id] = true;
          }
        }
      }
      state.entityDofMap = incomingMap;
      syncDrivenConstraintValues(state.entities, state.constraints);
    }),

  removeRedundantConstraints: async () => {
    const { redundantConstraintIds, partiallyRedundantConstraintIds } = get();
    const toRemove = Array.from(
      new Set([...redundantConstraintIds, ...partiallyRedundantConstraintIds])
    );
    if (toRemove.length === 0) return 0;

    get().pushSketchSnapshot();
    set((state) => {
      for (const id of toRemove) {
        delete state.constraints[id];
      }
      state.redundantConstraintIds = [];
      state.partiallyRedundantConstraintIds = [];
      if (state.selectedConstraintId && toRemove.includes(state.selectedConstraintId)) {
        state.selectedConstraintId = null;
      }
    });

    await get().solveSketch().catch(() => {});
    return toRemove.length;
  },

  repairMissingCoincidences: async (maxGap = 0.05) => {
    const { entities, constraints } = get();
    const pairs = findMissingCoincidences(entities, constraints, maxGap);
    if (pairs.length === 0) return 0;

    get().pushSketchSnapshot();
    const repairResult = autoRepairMissingCoincidences(entities, constraints, maxGap);

    set((state) => {
      state.entities = repairResult.updatedEntities;
      for (const c of repairResult.newConstraints) {
        state.constraints[c.id] = c;
      }
    });

    await get().solveSketch();
    return repairResult.newConstraints.length;
  },

  autoHealSketch: async (options) => {
    const { entities, constraints } = get();
    const healResult = autoHealSketchTopology(entities, constraints, options);
    const {
      removedDegenerates,
      trimmedWhiskers,
      splitTJunctions,
      repairedCoincidences,
    } = healResult.summary;
    const repairedTotal =
      removedDegenerates + trimmedWhiskers + splitTJunctions + repairedCoincidences;

    if (repairedTotal === 0) {
      return {
        repairedTotal: 0,
        canMakeWireFace: healResult.canMakeWireFace,
      };
    }

    get().pushSketchSnapshot();

    set((state) => {
      state.entities = healResult.entities;
      state.constraints = healResult.constraints;
      state.selectedEntityIds = state.selectedEntityIds.filter((id) =>
        Boolean(healResult.entities[id])
      );
      state.selectedTargets = state.selectedTargets.filter((t) =>
        Boolean(healResult.entities[t.entityId])
      );
      if (state.selectedConstraintId && !healResult.constraints[state.selectedConstraintId]) {
        state.selectedConstraintId = null;
      }
    });

    await get().solveSketch().catch(() => {});
    const finalDiag = computeSketchDiagnostics(get().entities, {
      maxWhiskerLength: options?.maxWhiskerLength,
    });

    return {
      repairedTotal,
      canMakeWireFace: finalDiag.canMakeWireFace,
    };
  },

  solveSketch: async () => {
    set((state) => {
      syncSketchConstraintExpressions(
        state.constraints,
        useCadStore.getState().document?.variables
      );
    });
    const { entities, constraints } = get();
    activeSolveCount += 1;
    set((state) => {
      state.isSolving = true;
    });
    try {
      const worker = workerPool.getSketchWorker();
      const result = await worker.solveSketch(entities, constraints);
      get().setSolveResult(result);
      return result;
    } catch (err) {
      if (typeof Worker === 'undefined') {
        return {
          status: get().solverStatus,
          dof: get().dof,
          entities: { ...entities },
          conflictingConstraints: get().conflictingConstraintIds,
          redundantConstraints: get().redundantConstraintIds,
          entityDofMap: get().entityDofMap,
        };
      }
      console.error('Failed to solve sketch in worker:', err);
      throw err;
    } finally {
      activeSolveCount = Math.max(0, activeSolveCount - 1);
      if (activeSolveCount === 0) {
        set((state) => {
          state.isSolving = false;
        });
      }
    }
  },

  dragSolve: async (entityId, subIndex, targetX, targetY) => {
    const { entities, constraints } = get();
    activeSolveCount += 1;
    set((state) => {
      state.isSolving = true;
    });
    try {
      const worker = workerPool.getSketchWorker();
      const result = await worker.dragSolve(
        entities,
        constraints,
        entityId,
        subIndex,
        targetX,
        targetY
      );
      get().setSolveResult(result);
      return result;
    } catch (err) {
      if (typeof Worker === 'undefined') {
        return {
          status: get().solverStatus,
          dof: get().dof,
          entities: { ...entities },
          conflictingConstraints: [],
          redundantConstraints: [],
          entityDofMap: get().entityDofMap,
        };
      }
      console.error('Failed to drag solve in worker:', err);
      throw err;
    } finally {
      activeSolveCount = Math.max(0, activeSolveCount - 1);
      if (activeSolveCount === 0) {
        set((state) => {
          state.isSolving = false;
        });
      }
    }
  },
  };
};
