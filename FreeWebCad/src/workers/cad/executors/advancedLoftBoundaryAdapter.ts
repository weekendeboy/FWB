/**
 * File: FreeWebCad/src/workers/cad/executors/advancedLoftBoundaryAdapter.ts
 */

import { Vector3D } from '../../../types/math';
import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Wire,
  TopoDS_Vertex,
} from '../../../types/occ';
import {
  LoftFeature,
  LoftGuideCurveRef,
  LoftEndConstraint,
  SurfaceLoftSectionRef,
  SurfaceBoundaryFeature,
  SurfaceBoundaryEdgeSpec,
  SketchFeature,
  DatumPointFeature,
} from '../../../types/features';
import {
  DAGRepairedFeatureUpdate,
} from '../../../types/worker-rpc';
import { TopoSubShapeRef } from '../../../types/tnp';
import { OCCTScope } from '../OCCTScope';
import { makeWireFaces } from '../operations/makeWireFace';
import { buildSketchPathWire } from '../operations/wireEdgeBuilder';
import {
  orderEdgesIntoSingleSpine,
} from '../operations/makeSurfaceSweep';
import {
  makeGuidedTangentLoft,
  makeBoundarySurface,
  GuidedLoftSectionInput,
  ResolvedLoftEndConstraint,
  ResolvedBoundaryEdgeInput,
} from '../operations/makeBoundaryAndGuidedLoft';
import {
  resolveDirectionFromRef,
} from '../dagReferenceResolver';
import { FeatureExecutionContext, resolveTopoSubShape, resolveEdgeRefOrSketchEntity } from './executorTypes';

function extractFirstWireFromShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  label: string,
  scope: OCCTScope
): TopoDS_Wire {
  if (shape.ShapeType() === oc.TopAbs_ShapeEnum.TopAbs_WIRE) {
    return scope.track(oc.TopoDS.Wire_1(shape));
  }
  const wExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_WIRE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  if (wExp.More()) {
    return scope.track(oc.TopoDS.Wire_1(scope.track(wExp.Current())));
  }
  const edges: TopoDS_Edge[] = [];
  const eExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (eExp.More()) {
    edges.push(scope.track(oc.TopoDS.Edge_1(scope.track(eExp.Current()))));
    eExp.Next();
  }
  if (edges.length === 0) {
    throw new Error(`${label}: 未包含可用的線框或邊線`);
  }
  return orderEdgesIntoSingleSpine(oc, edges, 1e-4, scope).wire;
}


export function resolveAdvancedLoftSections(
  ctx: FeatureExecutionContext,
  sections: readonly SurfaceLoftSectionRef[],
  requireClosed: boolean,
  label: string
): GuidedLoftSectionInput[] {
  const { oc, allFeatures, currentSolid, evaluatedSketchPlanes, evaluatedDatumPoints, shapeRegistry, scope } = ctx;
  const inputs: GuidedLoftSectionInput[] = [];

  for (const sec of sections) {
    if (sec.refType === 'DATUM_POINT') {
      const dpId = sec.refId ?? '';
      const pose = evaluatedDatumPoints?.get(dpId);
      const dpFeat = allFeatures.find(
        (f): f is DatumPointFeature => f.type === 'DATUM_POINT' && f.id === dpId
      );
      const pos = pose?.position ?? dpFeat?.position ?? dpFeat?.coordinates;
      if (!pos) {
        throw new Error(`${label}: 找不到基準點截面 (${dpId})`);
      }
      const gp = scope.track(new oc.gp_Pnt_3(pos.x, pos.y, pos.z));
      const mkV = scope.track(new oc.BRepBuilderAPI_MakeVertex(gp));
      const vertex: TopoDS_Vertex = scope.track(mkV.Vertex());
      inputs.push({ vertex, isClosed: true });
    } else if (sec.refType === 'EDGE_CHAIN') {
      const edges: TopoDS_Edge[] = [];
      for (const ref of sec.edgeRefs ?? []) {
        const res = resolveTopoSubShape(oc, ref, currentSolid, shapeRegistry, scope);
        if (!res) {
          throw new Error(`${label}: 找不到截面邊線參照 (${ref.persistentId})`);
        }
        edges.push(scope.track(oc.TopoDS.Edge_1(res.shape)));
      }
      if (edges.length === 0) {
        throw new Error(`${label}: EDGE_CHAIN 截面未包含任何邊線`);
      }
      const ordered = orderEdgesIntoSingleSpine(oc, edges, 1e-4, scope);
      inputs.push({ wire: ordered.wire, isClosed: ordered.isClosed });
    } else {
      const skId = sec.refId ?? '';
      const skFeat = allFeatures.find(
        (f): f is SketchFeature => f.type === 'SKETCH' && f.id === skId
      );
      if (!skFeat) {
        throw new Error(`${label}: 找不到截面草圖 (${skId})`);
      }
      const plane = evaluatedSketchPlanes.get(skFeat.id) ?? skFeat.plane;
      let resolvedClosedWire: TopoDS_Wire | null = null;
      try {
        const faces = makeWireFaces(oc, skFeat.entities, plane, scope);
        if (faces.length > 0 && oc.BRepTools && typeof oc.BRepTools.OuterWire === 'function') {
          const idx = Math.min(Math.max(0, sec.outerWireIndex ?? 0), faces.length - 1);
          resolvedClosedWire = scope.track(oc.BRepTools.OuterWire(faces[idx]));
        }
      } catch {
        resolvedClosedWire = null;
      }

      if (resolvedClosedWire) {
        inputs.push({
          wire: resolvedClosedWire,
          isClosed: true,
          planeOrigin: plane.origin,
          planeNormal: plane.normal,
        });
      } else {
        const pathRes = buildSketchPathWire(oc, skFeat.entities, plane, scope);
        if (requireClosed && !pathRes.isClosed) {
          throw new Error(`${label}: 實體放樣截面草圖「${skFeat.name}」未閉合`);
        }
        inputs.push({
          wire: pathRes.wire,
          isClosed: pathRes.isClosed,
          planeOrigin: plane.origin,
          planeNormal: plane.normal,
        });
      }
    }
  }
  return inputs;
}

export function buildAdvancedLoftToolShape(
  ctx: FeatureExecutionContext,
  loft: LoftFeature,
  previewMode = false
): {
  shape: TopoDS_Shape;
  repairedGuideCurves?: LoftGuideCurveRef[];
  repairedStartConstraint?: LoftEndConstraint;
  repairedEndConstraint?: LoftEndConstraint;
} {
  const { oc, scope } = ctx;
  const sectionInputs = resolveAdvancedLoftSections(
    ctx,
    loft.sections.map((s) => ({
      refType: s.refType,
      refId: s.refId,
      outerWireIndex: s.outerWireIndex,
    })),
    true,
    `LOFT ${loft.id}`
  );
  const guideWires: TopoDS_Wire[] = [];
  let hasRepairedGuides = false;
  const repairedGuideCurves = loft.guideCurves
    ? loft.guideCurves.map((g) => {
        const res = resolveLoftGuideCurveWire(ctx, g, `LOFT ${loft.id}`);
        guideWires.push(res.wire);
        if (res.repairedGuide) {
          hasRepairedGuides = true;
          return res.repairedGuide;
        }
        return g;
      })
    : undefined;

  const centerlineWire = loft.centerlineRef
    ? resolveLoftGuideCurveWire(ctx, loft.centerlineRef, `LOFT ${loft.id}`).wire
    : undefined;
  const startRes = resolveLoftEndConstraintInput(ctx, loft.startConstraint);
  const endRes = resolveLoftEndConstraintInput(ctx, loft.endConstraint);

  const loftRes = makeGuidedTangentLoft(oc, {
    sections: sectionInputs,
    guideWires: guideWires.length > 0 ? guideWires : undefined,
    centerlineWire,
    startConstraint: startRes.constraint,
    endConstraint: endRes.constraint,
    isSolid: loft.isSolid !== false,
    isRuled: loft.isRuled,
    isClosed: loft.isClosed,
    seamlessClosed: loft.seamlessClosed,
    useSmoothing: loft.useSmoothing,
    stationDensity: previewMode ? 5 : loft.stationDensity,
    previewMode,
  });

  return {
    shape: scope.track(loftRes.shape),
    ...(hasRepairedGuides && repairedGuideCurves ? { repairedGuideCurves } : {}),
    ...(startRes.repairedConstraint ? { repairedStartConstraint: startRes.repairedConstraint } : {}),
    ...(endRes.repairedConstraint ? { repairedEndConstraint: endRes.repairedConstraint } : {}),
  };
}


export function resolveLoftGuideCurveWire(
  ctx: FeatureExecutionContext,
  guide: LoftGuideCurveRef,
  label: string
): { wire: TopoDS_Wire; repairedGuide?: LoftGuideCurveRef } {
  const { oc, allFeatures, currentSolid, evaluatedSketchPlanes, shapeRegistry, scope } = ctx;
  if (guide.refType === 'HELIX' && guide.helixId) {
    const helixShape = shapeRegistry.get(guide.helixId);
    if (!helixShape || helixShape.IsNull()) {
      throw new Error(`${label}: 找不到螺旋導引線 (${guide.helixId})`);
    }
    return { wire: extractFirstWireFromShape(oc, helixShape, `${label} 導引螺旋`, scope) };
  }
  if (guide.refType === 'EDGES') {
    const edges: TopoDS_Edge[] = [];
    let hasRepaired = false;
    const rawRefs = guide.edgeRefs ?? [];
    const resolvedRefs = rawRefs.map((r) => ({ ...r }));
    for (let i = 0; i < rawRefs.length; i++) {
      const ref = rawRefs[i];
      const res = resolveTopoSubShape(oc, ref, currentSolid, shapeRegistry, scope);
      if (!res) {
        throw new Error(`${label}: 找不到導引邊線參照 (${ref.persistentId})`);
      }
      if (res.updatedRef) {
        resolvedRefs[i] = res.updatedRef;
        hasRepaired = true;
      }
      edges.push(scope.track(oc.TopoDS.Edge_1(res.shape)));
    }
    if (edges.length === 0) {
      throw new Error(`${label}: 導引邊線鏈為空`);
    }
    return {
      wire: orderEdgesIntoSingleSpine(oc, edges, 1e-4, scope).wire,
      ...(hasRepaired ? { repairedGuide: { ...guide, edgeRefs: resolvedRefs } } : {}),
    };
  }
  const skId = guide.sketchId ?? '';
  const skFeat = allFeatures.find(
    (f): f is SketchFeature => f.type === 'SKETCH' && f.id === skId
  );
  if (!skFeat) {
    throw new Error(`${label}: 找不到導引線草圖 (${skId})`);
  }
  const plane = evaluatedSketchPlanes.get(skFeat.id) ?? skFeat.plane;
  return { wire: buildSketchPathWire(oc, skFeat.entities, plane, scope).wire };
}

export function resolveLoftEndConstraintInput(
  ctx: FeatureExecutionContext,
  c: LoftEndConstraint | undefined
): { constraint?: ResolvedLoftEndConstraint; repairedConstraint?: LoftEndConstraint } {
  if (!c || c.type === 'NONE') return {};
  const {
    oc,
    allFeatures,
    currentSolid,
    evaluatedSketchPlanes,
    evaluatedDatumLines,
    evaluatedCoordSystems,
    shapeRegistry,
    scope,
  } = ctx;

  let hasRepaired = false;
  let repairedDirectionRef: string | TopoSubShapeRef | undefined = c.directionRef;

  let directionVector = c.directionVector;
  if (c.type === 'DIRECTION_VECTOR' && c.directionRef) {
    if (typeof c.directionRef === 'object') {
      const dirRes = resolveTopoSubShape(oc, c.directionRef, currentSolid, shapeRegistry, scope);
      if (dirRes?.updatedRef) {
        repairedDirectionRef = dirRes.updatedRef;
        hasRepaired = true;
      }
    }
    directionVector = resolveDirectionFromRef(
      oc,
      repairedDirectionRef!,
      directionVector ?? { x: 0, y: 0, z: 1 },
      allFeatures,
      evaluatedSketchPlanes,
      (id?: string) => (id ? shapeRegistry.get(id) ?? null : currentSolid ?? null),
      scope,
      evaluatedDatumLines,
      evaluatedCoordSystems
    );
  }

  const supportFaces: TopoDS_Face[] = [];
  const rawFaces = c.supportFaceRefs ?? [];
  const repairedFaceRefs = c.supportFaceRefs ? rawFaces.map((r) => ({ ...r })) : undefined;
  for (let i = 0; i < rawFaces.length; i++) {
    const ref = rawFaces[i];
    const fRes = resolveTopoSubShape(oc, ref, currentSolid, shapeRegistry, scope);
    if (fRes) {
      supportFaces.push(scope.track(oc.TopoDS.Face_1(fRes.shape)));
      if (fRes.updatedRef && repairedFaceRefs) {
        repairedFaceRefs[i] = fRes.updatedRef;
        hasRepaired = true;
      }
    }
  }

  return {
    constraint: {
      type: c.type,
      weight: c.weight,
      directionVector,
      supportFaces: supportFaces.length > 0 ? supportFaces : undefined,
      isReversed: c.isReversed,
    },
    ...(hasRepaired
      ? {
          repairedConstraint: {
            ...c,
            ...(repairedDirectionRef !== undefined ? { directionRef: repairedDirectionRef } : {}),
            ...(repairedFaceRefs ? { supportFaceRefs: repairedFaceRefs } : {}),
          },
        }
      : {}),
  };
}


export function resolveAndBuildBoundarySurface(
  ctx: FeatureExecutionContext,
  sb: SurfaceBoundaryFeature,
  tryFormSolid: boolean,
  previewMode = false
): { shape: TopoDS_Shape; repairedFeature?: DAGRepairedFeatureUpdate } {
  const { oc, currentSolid, shapeRegistry, scope } = ctx;

  let hasRepairedDir1 = false;
  let hasRepairedDir2 = false;

  const resolveEdgeSpecList = (
    specs: readonly SurfaceBoundaryEdgeSpec[],
    markRepaired: () => void
  ): { inputs: ResolvedBoundaryEdgeInput[]; repairedSpecs: SurfaceBoundaryEdgeSpec[] } => {
    const repairedSpecs: SurfaceBoundaryEdgeSpec[] = [];
    const inputs = specs.map((spec) => {
      const { edge, updatedRef } = resolveEdgeRefOrSketchEntity(ctx, spec.edgeRef);
      let nextSpec: SurfaceBoundaryEdgeSpec = spec;
      if (updatedRef) {
        nextSpec = { ...nextSpec, edgeRef: updatedRef };
        markRepaired();
      }
      let supportFace: TopoDS_Face | undefined;
      if (spec.supportFaceRef) {
        const fRes = resolveTopoSubShape(oc, spec.supportFaceRef, currentSolid, shapeRegistry, scope);
        if (fRes) {
          supportFace = scope.track(oc.TopoDS.Face_1(fRes.shape));
          if (fRes.updatedRef) {
            nextSpec = { ...nextSpec, supportFaceRef: fRes.updatedRef };
            markRepaired();
          }
        }
      }
      repairedSpecs.push(nextSpec);
      return {
        edge,
        continuity: spec.continuity,
        supportFace,
        tangentDirection: spec.tangentDirection,
        tangentWeight: spec.tangentWeight,
      };
    });
    return { inputs, repairedSpecs };
  };

  const d1 = resolveEdgeSpecList(sb.direction1Curves ?? [], () => {
    hasRepairedDir1 = true;
  });
  const d2 = resolveEdgeSpecList(sb.direction2Curves ?? [], () => {
    hasRepairedDir2 = true;
  });
  const passingPoints: Vector3D[] = [];
  for (const pt of sb.passingPoints ?? []) {
    if (pt.pointRef) {
      const pRes = resolveTopoSubShape(oc, pt.pointRef, currentSolid, shapeRegistry, scope);
      if (pRes) {
        const vert = scope.track(oc.TopoDS.Vertex_1(pRes.shape));
        const gp = scope.track(oc.BRep_Tool.Pnt(vert));
        passingPoints.push({ x: gp.X(), y: gp.Y(), z: gp.Z() });
        continue;
      }
    }
    if (pt.coords) passingPoints.push(pt.coords);
  }

  const res = makeBoundarySurface(oc, {
    direction1Curves: d1.inputs,
    direction2Curves: d2.inputs.length > 0 ? d2.inputs : undefined,
    passingPoints: passingPoints.length > 0 ? passingPoints : undefined,
    style: sb.style,
    tryFormSolid,
    tolerance: sb.tolerance,
    previewMode,
  });
  return {
    shape: scope.track(res.shape),
    ...(hasRepairedDir1 || hasRepairedDir2
      ? {
          repairedFeature: {
            featureId: sb.id,
            ...(hasRepairedDir1 ? { direction1Curves: d1.repairedSpecs } : {}),
            ...(hasRepairedDir2 ? { direction2Curves: d2.repairedSpecs } : {}),
          },
        }
      : {}),
  };
}
