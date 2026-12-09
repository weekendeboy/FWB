/**
 * File: FreeWebCad/src/workers/cad/executors/executorTypes.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Face,
} from '../../../types/occ';
import {
  FeatureNode,
  SketchFeature,
  DatumPlaneFeature,
} from '../../../types/features';
import {
  SketchPlaneDefinition,
  rotateVecByQuaternion,
  normalizeVec,
} from '../../../utils/sketchPlaneMath';
import {
  DAGRepairedFeatureUpdate,
  EvaluatedDatumLinePose,
  EvaluatedDatumPointPose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import { TopoSubShapeRef } from '../../../types/tnp';
import { ShapeRegistry } from '../ShapeRegistry';
import { OCCTScope } from '../OCCTScope';
import { makeWireFaces } from '../operations/makeWireFace';
import type { SelectedContours } from '../../../types/sketch';
import { buildSketchPathWire } from '../operations/wireEdgeBuilder';
import {
  FeatureToolItem,
  combineShapesIntoCompound,
} from '../operations/makeTransform';
import {
  resolveSubShapeRef,
} from '../TNPEngine';
import {
  SolidIdentityRegistry,
} from '../solidScopeEngine';

export interface FeatureExecutionContext {
  oc: OpenCascadeInstance;
  feat: FeatureNode;
  allFeatures: FeatureNode[];
  currentSolid: TopoDS_Shape | undefined;
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumLines?: Map<string, EvaluatedDatumLinePose>;
  evaluatedDatumPoints?: Map<string, EvaluatedDatumPointPose>;
  evaluatedCoordSystems?: Map<string, EvaluatedCoordSystemPose>;
  shapeRegistry: ShapeRegistry;
  getFeatureTool: (id: string) => FeatureToolItem | undefined;
  setFeatureTool: (id: string, op: 'FUSE' | 'CUT', shape: TopoDS_Shape) => void;
  scope: OCCTScope;
  bodyId?: string;
  solidRegistry?: SolidIdentityRegistry;
}

export interface FeatureExecutionResult {
  newSolid?: TopoDS_Shape;
  lastSolidId?: string;
  repairedFeature?: DAGRepairedFeatureUpdate;
}

export function datumPlaneToSketchPlane(dp: DatumPlaneFeature): SketchPlaneDefinition {
  const rot = dp.placement.rotation;
  return {
    id: dp.id,
    name: dp.name,
    origin: { ...dp.placement.position },
    normal: normalizeVec(rotateVecByQuaternion({ x: 0, y: 0, z: 1 }, rot)),
    xDir: normalizeVec(rotateVecByQuaternion({ x: 1, y: 0, z: 0 }, rot)),
    yDir: normalizeVec(rotateVecByQuaternion({ x: 0, y: 1, z: 0 }, rot)),
  };
}

export interface ResolveFeatureProfileParams {
  oc: OpenCascadeInstance;
  sketchId: string;
  selectedContourIds?: string[];
  selectedContours?: SelectedContours;
  skFeat?: SketchFeature;
  plane?: SketchPlaneDefinition;
  shapeRegistry: { get(id: string): TopoDS_Shape | undefined };
  scope: OCCTScope;
}

function combineFacesIntoProfileShape(
  oc: OpenCascadeInstance,
  faces: TopoDS_Face[],
  scope: OCCTScope
): TopoDS_Shape | undefined {
  if (faces.length === 0) return undefined;
  if (faces.length === 1) return faces[0];
  return combineShapesIntoCompound(oc, faces, scope);
}

/**
 * 解析特徵所需之草圖輪廓 Face / Compound：
 * 若有指定 selectedContourIds / selectedContours，略過整張草圖快取並精確擷取目標 Region；
 * 否則優先重用 shapeRegistry 快取，必要時才從 skFeat 補建。
 */
export function resolveFeatureProfileShape(
  params: ResolveFeatureProfileParams
): TopoDS_Shape | undefined {
  const {
    oc,
    sketchId,
    selectedContourIds,
    selectedContours,
    skFeat,
    plane,
    shapeRegistry,
    scope,
  } = params;
  const hasContourSelection =
    selectedContourIds !== undefined || selectedContours !== undefined;
  const resolvedPlane = plane ?? skFeat?.plane;

  if (hasContourSelection) {
    if (!skFeat || !resolvedPlane) return undefined;
    const faces = makeWireFaces(oc, skFeat.entities, resolvedPlane, scope, {
      selectedContourIds,
      selectedContours,
      useContourResolver: true,
    });
    return combineFacesIntoProfileShape(oc, faces, scope);
  }

  let profileShape = shapeRegistry.get(sketchId);
  if ((!profileShape || profileShape.IsNull()) && skFeat && resolvedPlane) {
    const faces = makeWireFaces(oc, skFeat.entities, resolvedPlane, scope);
    profileShape = combineFacesIntoProfileShape(oc, faces, scope);
  }
  return profileShape;
}

export function resolveTopoSubShape(
  oc: OpenCascadeInstance,
  ref: TopoSubShapeRef,
  currentSolid: TopoDS_Shape | undefined,
  shapeRegistry: ShapeRegistry,
  scope: OCCTScope
): { shape: TopoDS_Shape; updatedRef?: TopoSubShapeRef } | null {
  const targetShape =
    (ref.sourceFeatureId && shapeRegistry.get(ref.sourceFeatureId)) || currentSolid;
  if (!targetShape || targetShape.IsNull()) return null;
  const prevLocalIndex = ref.localIndex;
  const resolved = resolveSubShapeRef(oc, targetShape, ref, scope);
  if (!resolved) return null;
  const updatedRef =
    resolved.resolvedIndex !== prevLocalIndex ? { ...resolved.updatedRef } : undefined;
  return { shape: resolved.resolvedShape, updatedRef };
}

export function resolveEdgeRefOrSketchEntity(
  ctx: FeatureExecutionContext,
  ref: TopoSubShapeRef | { sketchId: string; entityId: string }
): { edge: TopoDS_Edge; updatedRef?: TopoSubShapeRef } {
  const { oc, allFeatures, evaluatedSketchPlanes, currentSolid, shapeRegistry, scope } = ctx;
  if ('sketchId' in ref) {
    const skFeat = allFeatures.find(
      (f): f is SketchFeature => f.type === 'SKETCH' && f.id === ref.sketchId
    );
    if (!skFeat) {
      throw new Error(`找不到草圖特徵 (${ref.sketchId})`);
    }
    const entity = skFeat.entities?.[ref.entityId];
    if (!entity) {
      throw new Error(`草圖 (${ref.sketchId}) 中找不到圖元 (${ref.entityId})`);
    }
    const plane = evaluatedSketchPlanes.get(skFeat.id) ?? skFeat.plane;
    const wireRes = buildSketchPathWire(oc, { [ref.entityId]: entity }, plane, scope);
    const exp = scope.track(
      new oc.TopExp_Explorer_2(
        wireRes.wire,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    if (!exp.More()) {
      throw new Error(`草圖圖元 (${ref.entityId}) 無法轉換為拓撲邊線`);
    }
    const edge = scope.track(oc.TopoDS.Edge_1(scope.track(exp.Current())));
    return { edge };
  }

  const res = resolveTopoSubShape(oc, ref, currentSolid, shapeRegistry, scope);
  if (!res) {
    throw new Error(`無法解析邊線參照 (${ref.persistentId})`);
  }
  const edge = scope.track(oc.TopoDS.Edge_1(res.shape));
  return { edge, updatedRef: res.updatedRef };
}
