/**
 * Phase 2D OCCT Core Stability, Ownership & B-Rep / Mesh Lifecycle Regression Gates
 * File: FreeWebCad/src/workers/__tests__/phase2dCoreStabilityAndLifecycle.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  FeatureNode,
  DatumPlaneFeature,
  SketchFeature,
  PadFeature,
  PocketFeature,
  SweepFeature,
  BooleanFeature,
  ThickSolidFeature,
  FilletFeature,
} from '../../types/features';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPlaneDefinition,
} from '../../types/sketch';
import { TopoSubShapeRef } from '../../types/tnp';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP, SKETCH_PLANE_RIGHT } from '../../utils/sketchPlaneMath';
import { computeOffsetDatumPlane } from '../../utils/datumPlanes';
import { OCCTScope, Deletable } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import {
  buildSubShapeIndex,
  getSubShape,
  shapeHasCachedTriangulation,
} from '../cad/operations/tesselate';
import {
  fuseShapes,
  cutShapes,
  extractSolidsFromShape,
  measureMaxVertexEdgeTolerance,
} from '../cad/operations/booleanOps';
import { assembleSolidsFromClosedShells, collectUniqueShellsFromShape } from '../cad/operations/shellAssembly';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { readStepStreamWithHealing } from '../cad/io/stepReader';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import {
  tryPreconditionedNativeFillet,
  tryHybridFilletRecovery,
} from '../cad/operations/filletHybridRecovery';
import { readBrepStream } from '../cad/io/brepReader';
import { allocateShortMemfsPath } from '../cad/io/memfsTempPath';
import { shapeRegistry } from '../cad/ShapeRegistry';
import { getOcctEnumToken, OcctEnumToken } from '../cad/occtCompat';

function makeDoc(id: string, features: FeatureNode[]): DocumentTree {
  return {
    id,
    name: id,
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Part1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: features[features.length - 1]?.id ?? '',
        features,
      },
    ],
    variables: {},
  };
}

function makeSketch(
  id: string,
  name: string,
  supportPlaneId: string,
  plane: SketchPlaneDefinition,
  list: SketchEntity[]
): SketchFeature {
  const entities: Record<string, SketchEntity> = {};
  for (const e of list) entities[e.id] = e;
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId,
    plane,
    entities,
    constraints: {},
  };
}

function makeLine(id: string, x1: number, y1: number, x2: number, y2: number): SketchLineEntity {
  return { id, type: 'LINE', isConstruction: false, start: { x: x1, y: y1 }, end: { x: x2, y: y2 } };
}

function makeCircle(id: string, cx: number, cy: number, radius: number): SketchCircleEntity {
  return { id, type: 'CIRCLE', isConstruction: false, center: { x: cx, y: cy }, radius };
}

function makeArcByStartEnd(
  id: string,
  cx: number,
  cy: number,
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  ccw = true
): SketchArcEntity {
  const radius = Math.hypot(sx - cx, sy - cy);
  const startAngle = Math.atan2(sy - cy, sx - cx);
  let endAngle = Math.atan2(ey - cy, ex - cx);
  if (ccw) {
    while (endAngle <= startAngle) endAngle += Math.PI * 2;
  } else {
    while (endAngle >= startAngle) endAngle -= Math.PI * 2;
  }
  return {
    id,
    type: 'ARC',
    isConstruction: false,
    center: { x: cx, y: cy },
    radius,
    startAngle,
    endAngle,
  };
}

function isBRepValid(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): boolean {
  const chk = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return chk.IsValid_1(shape);
}

function inspectEdgeMeta(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope) {
  const idx = buildSubShapeIndex(oc, shape, scope);
  const out: Array<{
    index: number;
    curveType: OcctEnumToken | undefined;
    length: number;
    pMid: { x: number; y: number; z: number };
  }> = [];
  for (let i = 0; i < idx.edgeCount; i++) {
    const edge = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, idx, 'EDGE', i)));
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const mid = scope.track(curve.Value(0.5 * (curve.FirstParameter() + curve.LastParameter())));
    const gp = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(edge, gp, false, false);
    out.push({
      index: i,
      curveType: getOcctEnumToken(curve.GetType()),
      length: gp.Mass(),
      pMid: { x: mid.X(), y: mid.Y(), z: mid.Z() },
    });
  }
  return out;
}

function inspectFaceMeta(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope) {
  const idx = buildSubShapeIndex(oc, shape, scope);
  const out: Array<{
    index: number;
    surfType: OcctEnumToken | undefined;
    minorRadius?: number;
    centroid: { x: number; y: number; z: number };
    maxY: number;
  }> = [];
  for (let i = 0; i < idx.faceCount; i++) {
    const face = scope.track(oc.TopoDS.Face_1(getSubShape(oc, idx, 'FACE', i)));
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const st = getOcctEnumToken(surf.GetType());
    let minorRadius: number | undefined;
    if (st === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Torus) && typeof surf.Torus === 'function') {
      const tor = scope.track(surf.Torus());
      minorRadius = tor.MinorRadius();
    }
    const gp = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, gp, false, false);
    const cg = scope.track(gp.CentreOfMass());
    const box = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(face, box, false);
    const pMax = scope.track(box.CornerMax());
    out.push({
      index: i,
      surfType: st,
      minorRadius,
      centroid: { x: cg.X(), y: cg.Y(), z: cg.Z() },
      maxY: pMax.Y(),
    });
  }
  return out;
}

function makeSubRef(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  type: 'FACE' | 'EDGE',
  idx: number,
  srcId: string,
  scope: OCCTScope
): TopoSubShapeRef {
  return createTopoSubShapeRef(oc, shape, type, idx, srcId, `${srcId}:${type}`, scope);
}

describe('Phase 2D OCCT Core Stability & Lifecycle Verification', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  });

  it('Test 1: Exact Mesh-Free ShapeRegistry & featureToolRegistry invariant after incremental DAGEngine tessellation', () => {
    const reg = new ShapeRegistry();
    const dag = new DAGEngine(reg);
    try {
      const skBase = makeSketch('sk-base', 'Base', 'plane-top', SKETCH_PLANE_TOP, [
        makeLine('l1', 0, 0, 40, 0),
        makeLine('l2', 40, 0, 40, 30),
        makeLine('l3', 40, 30, 0, 30),
        makeLine('l4', 0, 30, 0, 0),
      ]);
      const padBase: PadFeature = {
        id: 'pad-base',
        name: 'PadBase',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skBase.id,
        depth: 15,
        isSymmetric: false,
        isReversed: false,
      };
      const m1 = dag.recomputeDocument(makeDoc('doc-mesh-free', [skBase, padBase]), oc);
      expect(m1.length).toBe(1);
      expect(m1[0].facePositions.length).toBeGreaterThan(0);

      const scope = new OCCTScope();
      try {
        for (const key of ['sk-base', 'pad-base']) {
          const sh = reg.get(key);
          expect(sh && !sh.IsNull()).toBe(true);
          expect(shapeHasCachedTriangulation(oc, sh!, scope)).toBe(false);
        }
        const tool = dag.getFeatureTool('pad-base');
        if (tool) {
          expect(shapeHasCachedTriangulation(oc, tool.shape, scope)).toBe(false);
        }
      } finally {
        scope.dispose();
      }
    } finally {
      dag.clearFeatureTools();
      reg.clear();
    }
  });

  it('Test 4: OCCTScope Set deduplication & zero Use-After-Free on Fillet helpers after inner opScope disposal', () => {
    // 4a: double track + single untrack preserves ownership safely (no double-track UAF)
    let delCount = 0;
    const dummy: Deletable = {
      delete: () => {
        delCount++;
      },
    };
    const s = new OCCTScope();
    s.track(dummy);
    s.track(dummy);
    expect(s.size).toBe(1);
    s.untrack(dummy);
    expect(s.size).toBe(0);
    s.dispose();
    expect(delCount).toBe(0);

    // 4b: tryPreconditionedNativeFillet & makeFilletChamfer return untracked shapes surviving opScope.dispose()
    const outerScope = new OCCTScope();
    try {
      const box = outerScope.track(outerScope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20)).Shape());
      const edges: TopoDS_Shape[] = [];
      const exp = outerScope.track(
        new oc.TopExp_Explorer_2(box, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      while (exp.More()) {
        edges.push(outerScope.track(exp.Current()));
        exp.Next();
      }
      const edge0 = outerScope.track(oc.TopoDS.Edge_1(edges[0]));

      const opScope1 = new OCCTScope();
      let preOut: TopoDS_Shape | null = null;
      try {
        preOut = tryPreconditionedNativeFillet(oc, box, [edge0], 1.5, opScope1);
      } finally {
        opScope1.dispose();
      }
      expect(preOut).not.toBeNull();
      outerScope.track(preOut!);
      expect((preOut as unknown as { isDeleted?: () => boolean }).isDeleted?.() ?? false).toBe(false);
      expect(isBRepValid(oc, preOut!, outerScope)).toBe(true);

      const ref0 = makeSubRef(oc, box, 'EDGE', 0, 'box', outerScope);
      const opScope2 = new OCCTScope();
      let filletOut: TopoDS_Shape;
      try {
        filletOut = makeFilletChamfer(
          oc,
          { type: 'FILLET', baseShape: box, radius: 1.5, targetEdges: [ref0], tangentPropagation: false },
          opScope2
        );
      } finally {
        opScope2.dispose();
      }
      outerScope.track(filletOut);
      expect((filletOut as unknown as { isDeleted?: () => boolean }).isDeleted?.() ?? false).toBe(false);
      const secondBox = outerScope.track(outerScope.track(new oc.BRepPrimAPI_MakeBox_1(10, 10, 10)).Shape());
      const fused = outerScope.track(fuseShapes(oc, filletOut, secondBox, outerScope));
      expect(isBRepValid(oc, fused, outerScope)).toBe(true);
    } finally {
      outerScope.dispose();
    }

    // 4c: tryHybridFilletRecovery untracked return test (null or surviving valid shape)
    const opScope3 = new OCCTScope();
    const boxScope = new OCCTScope();
    try {
      const b = boxScope.track(boxScope.track(new oc.BRepPrimAPI_MakeBox_1(10, 10, 10)).Shape());
      const idx = buildSubShapeIndex(oc, b, boxScope);
      const e0 = boxScope.track(oc.TopoDS.Edge_1(getSubShape(oc, idx, 'EDGE', 0)));
      const e1 = boxScope.track(oc.TopoDS.Edge_1(getSubShape(oc, idx, 'EDGE', 1)));
      const hyb = tryHybridFilletRecovery(oc, b, [e0, e1], 1.0, opScope3);
      opScope3.dispose();
      if (hyb) {
        boxScope.track(hyb);
        expect((hyb as unknown as { isDeleted?: () => boolean }).isDeleted?.() ?? false).toBe(false);
      }
    } finally {
      boxScope.dispose();
    }
  });

  it('Test 6: Real WASM brepReader roundtrip works with <=10B path & strips cached triangulation', () => {
    shapeRegistry.clear();
    const scope = new OCCTScope();
    const writePath = allocateShortMemfsPath('t', 'brp');
    expect(writePath.length).toBeLessThanOrEqual(10);
    try {
      const box = scope.track(scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 15, 10)).Shape());
      // Intentionally mesh the source box before writing .brp so the .brp stream embeds Poly_Triangulation
      scope.track(new oc.BRepMesh_IncrementalMesh_2(box, 0.2, false, 0.5, false));
      expect(shapeHasCachedTriangulation(oc, box, scope)).toBe(true);

      const prog = scope.track(new oc.Handle_Message_ProgressIndicator_1!());
      const writeOk = oc.BRepTools.Write_2?.(box, writePath, prog);
      expect(writeOk).toBe(true);
      const bytes = new Uint8Array(oc.FS.readFile(writePath));
      expect(bytes.byteLength).toBeGreaterThan(100);

      const payload = readBrepStream(oc, 'imported-brp-1', bytes, true);
      expect(payload.facePositions.length).toBeGreaterThan(0);

      const cached = shapeRegistry.get('imported-brp-1');
      expect(cached && !cached.IsNull()).toBe(true);
      expect(shapeHasCachedTriangulation(oc, cached!, scope)).toBe(false);
      expect(isBRepValid(oc, cached!, scope)).toBe(true);
    } finally {
      try {
        oc.FS.unlink(writePath);
      } catch {
        // ignore
      }
      shapeRegistry.clear();
      scope.dispose();
    }
  });

  it('Wave 1 Gate Check: 301-1 Incremental vs Full Recompute fixes feat-fillet-r15 & r10 BRepCheck validity', () => {
    const X_ARC_CENTER = -26 + Math.sqrt(210 * 210 - 184 * 184);
    const Y_ARC_CENTER = -164;
    const X_PATH_RIGHT = 100;
    const Y_PATH_RIGHT = Y_ARC_CENTER + Math.sqrt(210 * 210 - (X_PATH_RIGHT - X_ARC_CENTER) ** 2);
    const X_NECK_TANGENT = Math.sqrt(26 * 26 - 20 * 20);
    const X_TIP_CORNER = -10 + Math.sqrt(100 * 100 - 12.5 * 12.5);

    const buildS2Prefix = (dag: DAGEngine, reg: ShapeRegistry): FeatureNode[] => {
      const peakComputed = computeOffsetDatumPlane(
        SKETCH_PLANE_RIGHT.origin,
        SKETCH_PLANE_RIGHT.normal,
        X_ARC_CENTER,
        false,
        SKETCH_PLANE_RIGHT.xDir
      );
      const peakPlane: SketchPlaneDefinition = {
        ...SKETCH_PLANE_RIGHT,
        id: 'datum-peak',
        name: 'datum-peak',
        origin: { x: X_ARC_CENTER, y: 0, z: 0 },
      };
      const ySideTop = -54 + Math.sqrt(100 * 100 - 26 * 26);
      const ySideBot = -54 + Math.sqrt(94 * 94 - 26 * 26);
      const features: FeatureNode[] = [
        makeSketch('sk-sweep-path', 'path', 'plane-front', SKETCH_PLANE_FRONT, [
          makeArcByStartEnd('arc-path', X_ARC_CENTER, Y_ARC_CENTER, X_PATH_RIGHT, Y_PATH_RIGHT, -26, 20, true),
        ]),
        {
          id: 'datum-peak',
          name: 'datum-peak',
          type: 'DATUM_PLANE',
          isVisible: true,
          isSuppressed: false,
          placement: { position: peakComputed.position, rotation: peakComputed.rotation },
          referenceMode: 'OFFSET',
          referencePlaneId: 'plane-right',
          offsetDistance: X_ARC_CENTER,
          isReversed: false,
        } as DatumPlaneFeature,
        makeSketch('sk-sweep-prof', 'prof', 'datum-peak', peakPlane, [
          makeArcByStartEnd('arc-top', 0, -54, 26, ySideTop, -26, ySideTop, true),
          makeLine('line-left', -26, ySideTop, -26, ySideBot),
          makeArcByStartEnd('arc-bot', 0, -54, 26, ySideBot, -26, ySideBot, true),
          makeLine('line-right', 26, ySideBot, 26, ySideTop),
        ]),
        {
          id: 'feat-sweep',
          name: 'sweep',
          type: 'SWEEP',
          isVisible: true,
          isSuppressed: false,
          operation: 'ADD',
          profileSketchId: 'sk-sweep-prof',
          pathSketchId: 'sk-sweep-path',
          orientationMode: 'FRENET',
          transitionMode: 'TRANSFORMED',
          mergeSolids: true,
        } as SweepFeature,
        makeSketch('sk-intersect', 'int', 'plane-top', SKETCH_PLANE_TOP, [
          makeArcByStartEnd('arc-hub', 0, 0, X_NECK_TANGENT, 20, X_NECK_TANGENT, -20, true),
          makeLine('line-bot', X_NECK_TANGENT, -20, X_TIP_CORNER, -12.5),
          makeArcByStartEnd('arc-tip', -10, 0, X_TIP_CORNER, -12.5, X_TIP_CORNER, 12.5, true),
          makeLine('line-top', X_TIP_CORNER, 12.5, X_NECK_TANGENT, 20),
        ]),
        {
          id: 'feat-intersect-tool',
          name: 'tool',
          type: 'PAD',
          isVisible: true,
          isSuppressed: false,
          sketchId: 'sk-intersect',
          depth: 60,
          isSymmetric: false,
          isReversed: false,
          mergeSolids: false,
        } as PadFeature,
        {
          id: 'feat-common',
          name: 'common',
          type: 'BOOLEAN',
          isVisible: true,
          isSuppressed: false,
          operation: 'COMMON',
          targetBodyFeatureId: 'feat-sweep',
          toolBodyFeatureIds: ['feat-intersect-tool'],
          simplifyResult: true,
        } as BooleanFeature,
      ];
      dag.recomputeDocument(makeDoc('d-301-parity', [...features]), oc);
      const sc = new OCCTScope();
      try {
        const s1 = reg.get('feat-common')!;
        const s1Faces = inspectFaceMeta(oc, s1, sc);
        const topTorus = s1Faces.find((f) => f.minorRadius && Math.abs(f.minorRadius - 100) < 0.1)!;
        features.push(
          makeSketch('sk-hub', 'hub', 'plane-top', SKETCH_PLANE_TOP, [makeCircle('c-hub', 0, 0, 26)]),
          {
            id: 'feat-pad-hub',
            name: 'hub',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk-hub',
            depth: 35,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: true,
            endCondition: 'UP_TO_SURFACE',
            targetSurfaceRef: makeSubRef(oc, s1, 'FACE', topTorus.index, 'feat-common', sc),
            autoExtendSurface: true,
          } as PadFeature
        );
        dag.recomputeDocument(makeDoc('d-301-parity', [...features]), oc);
        const sHub = reg.get('feat-pad-hub')!;
        const botHubPlane = inspectFaceMeta(oc, sHub, sc).find(
          (f) => f.surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane) && Math.abs(f.centroid.y) < 0.05
        )!;
        features.push({
          id: 'feat-shell',
          name: 'shell',
          type: 'THICK_SOLID',
          isVisible: true,
          isSuppressed: false,
          thickness: -3.5,
          openingFaces: [makeSubRef(oc, sHub, 'FACE', botHubPlane.index, 'feat-pad-hub', sc)],
        } as ThickSolidFeature);
        dag.recomputeDocument(makeDoc('d-301-parity', [...features]), oc);
        const sShell = reg.get('feat-shell')!;
        const shellCeiling = inspectFaceMeta(oc, sShell, sc).find(
          (f) =>
            (f.minorRadius && Math.abs(f.minorRadius - 96.5) < 0.2) ||
            (Math.hypot(f.centroid.x, f.centroid.z) < 22 && f.centroid.y > 20 && f.centroid.y < 36 && f.maxY < 38)
        )!;
        features.push(
          makeSketch('sk-pocket47', 'p47', 'plane-top', SKETCH_PLANE_TOP, [makeCircle('c-47', 0, 0, 23.5)]),
          {
            id: 'feat-pocket-47',
            name: 'p47',
            type: 'POCKET',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk-pocket47',
            depth: 35,
            isThroughAll: false,
            isSymmetric: false,
            isReversed: false,
            endCondition: 'UP_TO_SURFACE',
            targetSurfaceRef: makeSubRef(oc, sShell, 'FACE', shellCeiling.index, 'feat-shell', sc),
            autoExtendSurface: true,
          } as PocketFeature
        );
        dag.recomputeDocument(makeDoc('d-301-parity', [...features]), oc);
        const sP47 = reg.get('feat-pocket-47')!;
        const p47Ceiling = inspectFaceMeta(oc, sP47, sc).find(
          (f) => f.minorRadius && Math.abs(f.minorRadius - 96.5) < 0.1
        )!;
        features.push(
          makeSketch('sk-boss20', 'b20', 'plane-top', SKETCH_PLANE_TOP, [makeCircle('c-20', 0, 0, 10)]),
          {
            id: 'feat-boss-20',
            name: 'b20',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk-boss20',
            depth: 30,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: true,
            endCondition: 'OFFSET_FROM_SURFACE',
            targetSurfaceRef: makeSubRef(oc, sP47, 'FACE', p47Ceiling.index, 'feat-pocket-47', sc),
            surfaceOffset: 1.0,
            surfaceOffsetMode: 'NORMAL',
            reverseSurfaceOffset: true,
            autoExtendSurface: true,
          } as PadFeature
        );
        dag.recomputeDocument(makeDoc('d-301-parity', [...features]), oc);
        const sBoss = reg.get('feat-boss-20')!;
        const bossCylEdges = inspectEdgeMeta(oc, sBoss, sc).filter(
          (e) =>
            e.curveType !== getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
            e.pMid.y > 15 &&
            Math.hypot(e.pMid.x, e.pMid.z) > 9.5 &&
            Math.hypot(e.pMid.x, e.pMid.z) < 10.5
        );
        features.push({
          id: 'feat-fillet-r2-boss',
          name: 'r2boss',
          type: 'FILLET',
          isVisible: true,
          isSuppressed: false,
          mode: 'CONSTANT',
          radius: 2,
          targetEdges: bossCylEdges.map((e) => makeSubRef(oc, sBoss, 'EDGE', e.index, 'feat-boss-20', sc)),
          tangentPropagation: false,
        } as FilletFeature);
        dag.recomputeDocument(makeDoc('d-301-parity', [...features]), oc);
        const sR2B = reg.get('feat-fillet-r2-boss')!;
        const bossCeil2 = inspectFaceMeta(oc, sR2B, sc).find(
          (f) => f.minorRadius && Math.abs(f.minorRadius - 96.5) < 0.2
        )!;
        features.push(
          makeSketch('sk-square12', 'sq12', 'plane-top', SKETCH_PLANE_TOP, [
            makeLine('sq-1', -6, -6, 6, -6),
            makeLine('sq-2', 6, -6, 6, 6),
            makeLine('sq-3', 6, 6, -6, 6),
            makeLine('sq-4', -6, 6, -6, -6),
          ]),
          {
            id: 'feat-square-12',
            name: 'sq12',
            type: 'POCKET',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk-square12',
            depth: 30,
            isThroughAll: false,
            isSymmetric: false,
            isReversed: false,
            endCondition: 'UP_TO_SURFACE',
            targetSurfaceRef: makeSubRef(oc, sR2B, 'FACE', bossCeil2.index, 'feat-fillet-r2-boss', sc),
            autoExtendSurface: true,
          } as PocketFeature
        );
        dag.recomputeDocument(makeDoc('d-301-parity', [...features]), oc);
        const sSq = reg.get('feat-square-12')!;
        const sqEdges = inspectEdgeMeta(oc, sSq, sc);
        const neck = sqEdges.filter(
          (e) =>
            e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
            Math.abs(e.pMid.x - X_NECK_TANGENT) < 0.2 &&
            Math.abs(Math.abs(e.pMid.z) - 20) < 0.2
        );
        const hubArm = sqEdges.filter(
          (e) =>
            e.curveType !== getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
            e.length > 10 &&
            e.pMid.y > 27 && e.pMid.y < 36 &&
            e.pMid.x > 13.5 && e.pMid.x <= 26.5 &&
            Math.abs(Math.hypot(e.pMid.x, e.pMid.z) - 26) < 0.4
        );
        features.push({
          id: 'feat-fillet-r15',
          name: 'r15',
          type: 'FILLET',
          isVisible: true,
          isSuppressed: false,
          mode: 'CONSTANT',
          radius: 15,
          targetEdges: [...neck, ...hubArm].map((e) => makeSubRef(oc, sSq, 'EDGE', e.index, 'feat-square-12', sc)),
          tangentPropagation: true,
        } as FilletFeature);
        dag.recomputeDocument(makeDoc('d-301-parity', [...features]), oc);
        const sR15 = reg.get('feat-fillet-r15')!;
        const tipEdges = inspectEdgeMeta(oc, sR15, sc).filter(
          (e) =>
            e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
            Math.abs(e.pMid.x - X_TIP_CORNER) < 0.2 &&
            Math.abs(Math.abs(e.pMid.z) - 12.5) < 0.2
        );
        features.push({
          id: 'feat-fillet-r10',
          name: 'r10',
          type: 'FILLET',
          isVisible: true,
          isSuppressed: false,
          mode: 'CONSTANT',
          radius: 10,
          targetEdges: tipEdges.map((e) => makeSubRef(oc, sR15, 'EDGE', e.index, 'feat-fillet-r15', sc)),
          tangentPropagation: false,
        } as FilletFeature);
        dag.recomputeDocument(makeDoc('d-301-parity', [...features]), oc);
        const sR10 = reg.get('feat-fillet-r10')!;
        const armBot9Edges = inspectEdgeMeta(oc, sR10, sc)
          .filter((e) => {
            if (e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line)) return false;
            const xm = e.pMid.x;
            const ym = e.pMid.y;
            const zm = Math.abs(e.pMid.z);
            if (xm > 80 && xm < 90.2 && ym > 35 && ym < 41) return true;
            if (xm > 35 && xm <= 80 && ym > 33 && ym < 40 && zm > 13) return true;
            if (xm > 25 && xm < 35 && ym > 23 && ym < 35 && zm > 18 && Math.abs(e.length - 18.75) < 1) return true;
            if (xm > 15.5 && xm < 21 && ym > 10 && ym < 22 && zm > 19 && e.length > 12) return true;
            return false;
          });
        features.push({
          id: 'feat-fillet-r2-s2',
          name: 'r2-s2',
          type: 'FILLET',
          isVisible: true,
          isSuppressed: false,
          mode: 'CONSTANT',
          radius: 2,
          targetEdges: armBot9Edges.map((e) => makeSubRef(oc, sR10, 'EDGE', e.index, 'feat-fillet-r10', sc)),
          tangentPropagation: false,
        } as FilletFeature);
        dag.recomputeDocument(makeDoc('d-301-parity', [...features]), oc);
        return features;
      } finally {
        sc.dispose();
      }
    };

    const incReg = new ShapeRegistry();
    const incDag = new DAGEngine(incReg);
    const fullReg = new ShapeRegistry();
    const fullDag = new DAGEngine(fullReg);
    const checkScope = new OCCTScope();
    try {
      const builtFeatures = buildS2Prefix(incDag, incReg);
      fullDag.recomputeDocument(makeDoc('d-301-full', JSON.parse(JSON.stringify(builtFeatures)) as FeatureNode[]), oc);

      const tolStats: Array<{ id: string; incValid: boolean; fullValid: boolean; incTol: number; fullTol: number; incVol: number; fullVol: number }> = [];
      for (const id of ['feat-fillet-r15', 'feat-fillet-r10', 'feat-fillet-r2-s2']) {
        const incSh = incReg.get(id)!;
        const fullSh = fullReg.get(id)!;
        const incValid = isBRepValid(oc, incSh, checkScope);
        const fullValid = isBRepValid(oc, fullSh, checkScope);
        const incTol = measureMaxVertexEdgeTolerance(oc, incSh);
        const fullTol = measureMaxVertexEdgeTolerance(oc, fullSh);
        const incGp = checkScope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.VolumeProperties_1(incSh, incGp, false, false, false);
        const fullGp = checkScope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.VolumeProperties_1(fullSh, fullGp, false, false, false);
        const incVol = incGp.Mass();
        const fullVol = fullGp.Mass();
        console.log(`[Wave 2 Gate 301-1 ${id}]`, { incValid, fullValid, incTol, fullTol, incVol, fullVol });
        tolStats.push({ id, incValid, fullValid, incTol, fullTol, incVol, fullVol });
      }
      for (const st of tolStats) {
        expect(st.incValid).toBe(true);
        expect(st.fullValid).toBe(true);
        expect(Math.abs(st.incVol - st.fullVol)).toBeLessThanOrEqual(1e-3);
        expect(Math.abs(st.incTol - st.fullTol)).toBeLessThanOrEqual(1e-4);
      }
      const s2Final = tolStats.find((s) => s.id === 'feat-fillet-r2-s2')!;
      expect(s2Final.incTol).toBeLessThanOrEqual(0.05);
      expect(s2Final.fullTol).toBeLessThanOrEqual(0.05);
    } finally {
      checkScope.dispose();
      incDag.clearFeatureTools();
      incReg.clear();
      fullDag.clearFeatureTools();
      fullReg.clear();
    }
  });

  it('Test 3: Outward & Inward THICK_SOLID (open + closed + legacy positive-thickness compat)', () => {
    const skBox = makeSketch('sk-box-t3', 'Box', 'plane-top', SKETCH_PLANE_TOP, [
      makeLine('l1', 0, 0, 20, 0),
      makeLine('l2', 20, 0, 20, 20),
      makeLine('l3', 20, 20, 0, 20),
      makeLine('l4', 0, 20, 0, 0),
    ]);
    const padBox: PadFeature = {
      id: 'pad-box-t3',
      name: 'Pad',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: skBox.id,
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };

    const scope = new OCCTScope();
    const regBase = new ShapeRegistry();
    const dagBase = new DAGEngine(regBase);
    try {
      dagBase.recomputeDocument(makeDoc('d-t3-base', [skBox, padBox]), oc);
      const baseShape = regBase.get('pad-box-t3')!;
      // SKETCH_PLANE_TOP extrudes along +Y (normal = +Y), so the top face is at centroid.y > 9.9
      const topFace = inspectFaceMeta(oc, baseShape, scope).find(
        (f) => f.centroid.y > 9.9
      )!;
      expect(topFace).toBeDefined();
      const topRef = makeSubRef(oc, baseShape, 'FACE', topFace.index, 'pad-box-t3', scope);

      const getBBox = (sh: TopoDS_Shape) => {
        const box = scope.track(new oc.Bnd_Box_1());
        oc.BRepBndLib.Add(sh, box, false);
        const min = scope.track(box.CornerMin());
        const max = scope.track(box.CornerMax());
        const gp = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.VolumeProperties_1(sh, gp, false, false, false);
        return {
          vol: gp.Mass(),
          spans: [max.X() - min.X(), max.Y() - min.Y(), max.Z() - min.Z()],
        };
      };

      // 3a: Outward open (isOutward: true) -> bbox expands 20x20x10 -> 24x24x12!
      const rOutOpen = new ShapeRegistry();
      const dOutOpen = new DAGEngine(rOutOpen);
      const shOutOpen: ThickSolidFeature = {
        id: 'shell-out-open',
        name: 'OutOpen',
        type: 'THICK_SOLID',
        isVisible: true,
        isSuppressed: false,
        thickness: 2,
        isOutward: true,
        openingFaces: [topRef],
      };
      dOutOpen.recomputeDocument(makeDoc('d-t3-oo', [skBox, padBox, shOutOpen]), oc);
      expect(dOutOpen.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const outOpenShape = rOutOpen.get('shell-out-open')!;
      expect(isBRepValid(oc, outOpenShape, scope)).toBe(true);
      const mOO = getBBox(outOpenShape);
      expect(mOO.vol).toBeGreaterThan(2500);
      expect(mOO.vol).toBeLessThan(4000);
      expect(mOO.spans[0]).toBeGreaterThan(23.5);
      expect(mOO.spans[1]).toBeGreaterThan(11.5);
      expect(mOO.spans[2]).toBeGreaterThan(23.5);
      dOutOpen.clearFeatureTools();
      rOutOpen.clear();

      // 3b: Outward closed (isOutward: true, openingFaces: []) -> expands 24x24x14!
      const rOutClosed = new ShapeRegistry();
      const dOutClosed = new DAGEngine(rOutClosed);
      const shOutClosed: ThickSolidFeature = {
        id: 'shell-out-closed',
        name: 'OutClosed',
        type: 'THICK_SOLID',
        isVisible: true,
        isSuppressed: false,
        thickness: 2,
        isOutward: true,
        openingFaces: [],
      };
      dOutClosed.recomputeDocument(makeDoc('d-t3-oc', [skBox, padBox, shOutClosed]), oc);
      expect(dOutClosed.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const outClosedShape = rOutClosed.get('shell-out-closed')!;
      expect(isBRepValid(oc, outClosedShape, scope)).toBe(true);
      const mOC = getBBox(outClosedShape);
      expect(mOC.vol).toBeGreaterThan(3000);
      expect(mOC.spans[0]).toBeGreaterThan(23.5);
      expect(mOC.spans[1]).toBeGreaterThan(13.5);
      expect(mOC.spans[2]).toBeGreaterThan(23.5);
      dOutClosed.clearFeatureTools();
      rOutClosed.clear();

      // 3c: Legacy positive thickness without isOutward (must remain inward!)
      const rLegacy = new ShapeRegistry();
      const dLegacy = new DAGEngine(rLegacy);
      const shLegacy: ThickSolidFeature = {
        id: 'shell-legacy-in',
        name: 'LegacyIn',
        type: 'THICK_SOLID',
        isVisible: true,
        isSuppressed: false,
        thickness: 2,
        openingFaces: [topRef],
      };
      dLegacy.recomputeDocument(makeDoc('d-t3-leg', [skBox, padBox, shLegacy]), oc);
      expect(dLegacy.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const legShape = rLegacy.get('shell-legacy-in')!;
      expect(isBRepValid(oc, legShape, scope)).toBe(true);
      const mLeg = getBBox(legShape);
      expect(mLeg.vol).toBeCloseTo(1952, 0);
      expect(mLeg.spans[0]).toBeCloseTo(20, 1);
      dLegacy.clearFeatureTools();
      rLegacy.clear();
    } finally {
      scope.dispose();
      dagBase.clearFeatureTools();
      regBase.clear();
    }
  });

  it('Test 5: Multi-solid cut split & hollow STEP / shell assembly preserve disconnected solids and inner cavities', () => {
    const scope = new OCCTScope();
    try {
      // 5a: Cutting center 10mm out of a 30x10x10 bar splits into 2 disconnected solids (vol=2000)
      const bar = scope.track(scope.track(new oc.BRepPrimAPI_MakeBox_1(30, 10, 10)).Shape());
      const pMid = scope.track(new oc.gp_Pnt_3(10, -1, -1));
      const cutter = scope.track(scope.track(new oc.BRepPrimAPI_MakeBox_2(pMid, 10, 12, 12)).Shape());
      const splitRes = scope.track(cutShapes(oc, bar, cutter, scope));
      const splitSolids = extractSolidsFromShape(oc, splitRes, scope);
      expect(splitSolids.length).toBe(2);
      const splitShells = collectUniqueShellsFromShape(oc, splitRes, scope);
      expect(splitShells.length).toBe(2);
      const reassembledSplit = assembleSolidsFromClosedShells(oc, splitShells, scope);
      for (const rs of reassembledSplit) scope.track(rs);
      expect(reassembledSplit.length).toBe(2);

      // 5b: Hollow box (20^3 - 12^3 = 6272) preserves 1 hollow solid through shell assembly & STEP roundtrip
      const outer = scope.track(scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20)).Shape());
      const pCav = scope.track(new oc.gp_Pnt_3(4, 4, 4));
      const inner = scope.track(scope.track(new oc.BRepPrimAPI_MakeBox_2(pCav, 12, 12, 12)).Shape());
      const hollow = scope.track(cutShapes(oc, outer, inner, scope));
      expect(extractSolidsFromShape(oc, hollow, scope).length).toBe(1);
      const hollowShells = collectUniqueShellsFromShape(oc, hollow, scope);
      expect(hollowShells.length).toBe(2);
      const assembledHollow = assembleSolidsFromClosedShells(oc, hollowShells, scope);
      for (const ah of assembledHollow) scope.track(ah);
      expect(assembledHollow.length).toBe(1);
      expect(isBRepValid(oc, assembledHollow[0], scope)).toBe(true);
      const gp = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.VolumeProperties_1(assembledHollow[0], gp, true, false, false);
      expect(gp.Mass()).toBeCloseTo(6272, 1);

      const stepBytes = exportStepFromShapes(oc, [hollow]);
      const healedStep = readStepStreamWithHealing(oc, stepBytes);
      scope.track(healedStep.shape);
      expect(extractSolidsFromShape(oc, healedStep.shape, scope).length).toBe(1);
      const gpStep = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.VolumeProperties_1(healedStep.shape, gpStep, true, false, false);
      expect(gpStep.Mass()).toBeCloseTo(6272, 1);
    } finally {
      scope.dispose();
    }
  });
});
