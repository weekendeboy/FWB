import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { onGlobalVariablesChanged } from './useCadStore';
import {
  ActiveDimensionInput,
  SketchActiveTool,
  SnapType,
  SnapInference,
  SketchTextGroupInput,
  SketchState,
  SketchActions,
  SketchStore,
  getTargetPoint2D,
  syncDrivenConstraintValues,
  recoverBasePlane,
} from './slices/sketchStoreHelpers';
import { createSketchLifecycleSlice } from './slices/sketchLifecycleSlice';
import { createSketchEntityConstraintSlice } from './slices/sketchEntityConstraintSlice';
import { createSketchHistoryClipboardSlice } from './slices/sketchHistoryClipboardSlice';
import { createSketchDiagnosticsSolverSlice } from './slices/sketchDiagnosticsSolverSlice';
import { createSketchToolSelectionSlice } from './slices/sketchToolSelectionSlice';

export {
  computeSketchDiagnostics,
  findMissingCoincidences,
  autoRepairMissingCoincidences,
  autoHealSketchTopology,
  cloneEntitiesWithInternalConstraints,
  joinCurveEndpoints,
  projectOtherSketchEntitiesToPlane,
} from '../utils/sketchTransformUtils';

export type {
  ActiveDimensionInput,
  SketchActiveTool,
  SnapType,
  SnapInference,
  SketchTextGroupInput,
  SketchState,
  SketchActions,
  SketchStore,
};

export { getTargetPoint2D, syncDrivenConstraintValues, recoverBasePlane };

export const useSketchStore = create<SketchStore>()(
  immer((...a) => ({
    ...createSketchLifecycleSlice(...a),
    ...createSketchEntityConstraintSlice(...a),
    ...createSketchHistoryClipboardSlice(...a),
    ...createSketchDiagnosticsSolverSlice(...a),
    ...createSketchToolSelectionSlice(...a),
  }))
);

onGlobalVariablesChanged(() => {
  if (Object.keys(useSketchStore.getState().constraints).length > 0) {
    void useSketchStore.getState().evaluateConstraintExpressions();
  }
});
