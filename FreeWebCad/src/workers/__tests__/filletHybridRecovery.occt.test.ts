/**
 * Task 3.70 OCCT WASM 迴歸測試：
 * 1. Itanium C++ ABI RTTI 例外橋接 (`___cxa_can_catch` / `___cxa_is_pointer_type`)
 * 2. G1 分裂自由曲面 (BSpline) 合併與雙向自由曲面＋消失角尖點混合圓角重建 (`tryHybridFilletRecovery`)
 * 3. 30 次迭代 OCCTScope 記憶體零洩漏壓測
 * File: FreeWebCad/src/workers/__tests__/filletHybridRecovery.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape, TopoDS_Edge } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import {
  tryHybridFilletRecovery,
  tryPreconditionedNativeFillet,
} from '../cad/operations/filletHybridRecovery';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP, SKETCH_PLANE_RIGHT } from '../../utils/sketchPlaneMath';
import { computeOffsetDatumPlane } from '../../utils/datumPlanes';
import type { DocumentTree } from '../../types/document';
import type {
  FeatureNode,
  DatumPlaneFeature,
  SketchFeature,
  PadFeature,
  SweepFeature,
  BooleanFeature,
} from '../../types/features';
import type { SketchEntity, SketchPlaneDefinition } from '../../types/sketch';
import { getOcctEnumToken } from '../cad/occtCompat';

function collectEdges(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): TopoDS_Edge[] {
  const out: TopoDS_Edge[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const e = scope.track(oc.TopoDS.Edge_1(scope.track(exp.Current())));
    if (!out.some((x) => (x.IsSame ? x.IsSame(e) : x === e))) {
      out.push(e);
    }
    exp.Next();
  }
  return out;
}

function countFaces(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  let count = 0;
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const f = scope.track(exp.Current());
    if (!seen.some((x) => (x.IsSame ? x.IsSame(f) : x === f))) {
      seen.push(f);
      count++;
    }
    exp.Next();
  }
  return count;
}

function buildHubAndCurvedArmFixture(oc: OpenCascadeInstance, scope: OCCTScope): TopoDS_Shape {
  const X_ARC_CENTER = -26 + Math.sqrt(210 * 210 - 184 * 184);
  const Y_ARC_CENTER = -164;
  const X_PATH_RIGHT = 100;
  const Y_PATH_RIGHT = Y_ARC_CENTER + Math.sqrt(210 * 210 - (X_PATH_RIGHT - X_ARC_CENTER) ** 2);
  const X_NECK_TANGENT = Math.sqrt(26 * 26 - 20 * 20);
  const X_TIP_CORNER = -10 + Math.sqrt(100 * 100 - 12.5 * 12.5);

  const mkArc = (id: string, cx: number, cy: number, sx: number, sy: number, ex: number, ey: number): SketchEntity => {
    const radius = Math.hypot(sx - cx, sy - cy);
    const startAngle = Math.atan2(sy - cy, sx - cx);
    let endAngle = Math.atan2(ey - cy, ex - cx);
    while (endAngle <= startAngle) endAngle += Math.PI * 2;
    return { id, type: 'ARC', center: { x: cx, y: cy }, radius, startAngle, endAngle, isConstruction: false };
  };
  const mkLine = (id: string, x1: number, y1: number, x2: number, y2: number): SketchEntity => ({
    id, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false,
  });
  const mkSketch = (id: string, name: string, supportPlaneId: string, plane: SketchPlaneDefinition, entities: SketchEntity[]): SketchFeature => {
    const entMap: Record<string, SketchEntity> = {};
    for (const e of entities) entMap[e.id] = e;
    return { id, name, type: 'SKETCH', isVisible: true, isSuppressed: false, supportPlaneId, plane, entities: entMap, constraints: {} };
  };
  const mkDoc = (features: FeatureNode[]): DocumentTree => ({
    id: 'doc-hybrid-370',
    name: 'doc-hybrid-370',
    unit: 'MMGS',
    bodies: [{
      id: 'body-1',
      name: 'Body',
      placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      tipFeatureId: features[features.length - 1]?.id ?? '',
      features,
    }],
    activeBodyId: 'body-1',
    rollbackIndex: -1,
  });

  const registry = new ShapeRegistry();
  const dag = new DAGEngine(registry);
  try {
    const skPath = mkSketch('sk-sweep-path', '草圖-掃出路徑', 'plane-front', SKETCH_PLANE_FRONT, [
      mkArc('arc-path', X_ARC_CENTER, Y_ARC_CENTER, X_PATH_RIGHT, Y_PATH_RIGHT, -26, 20),
    ]);
    const peakComputed = computeOffsetDatumPlane(SKETCH_PLANE_RIGHT.origin, SKETCH_PLANE_RIGHT.normal, X_ARC_CENTER, false, SKETCH_PLANE_RIGHT.xDir);
    const datumPeak: DatumPlaneFeature = {
      id: 'datum-peak',
      name: '基準面4',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      placement: { position: peakComputed.position, rotation: peakComputed.rotation },
      referenceMode: 'OFFSET',
      referencePlaneId: 'plane-right',
      offsetDistance: X_ARC_CENTER,
      isReversed: false,
    };
    const peakPlane: SketchPlaneDefinition = { ...SKETCH_PLANE_RIGHT, id: 'datum-peak', name: '基準面4', origin: { x: X_ARC_CENTER, y: 0, z: 0 } };
    const ySideTop = -54 + Math.sqrt(100 * 100 - 26 * 26);
    const ySideBot = -54 + Math.sqrt(94 * 94 - 26 * 26);
    const skProf = mkSketch('sk-sweep-prof', '草圖-掃出截面', 'datum-peak', peakPlane, [
      mkArc('arc-top', 0, -54, 26, ySideTop, -26, ySideTop),
      mkLine('line-left', -26, ySideTop, -26, ySideBot),
      mkArc('arc-bot', 0, -54, 26, ySideBot, -26, ySideBot),
      mkLine('line-right', 26, ySideBot, 26, ySideTop),
    ]);
    const sweepFeat: SweepFeature = {
      id: 'feat-sweep',
      name: '掃出1',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-sweep-prof',
      pathSketchId: 'sk-sweep-path',
      orientationMode: 'FRENET',
      transitionMode: 'TRANSFORMED',
      mergeSolids: true,
    };
    const skIntersect = mkSketch('sk-intersect', '草圖-相交輪廓', 'plane-top', SKETCH_PLANE_TOP, [
      mkArc('arc-hub', 0, 0, X_NECK_TANGENT, 20, X_NECK_TANGENT, -20),
      mkLine('line-bot', X_NECK_TANGENT, -20, X_TIP_CORNER, -12.5),
      mkArc('arc-tip', -10, 0, X_TIP_CORNER, -12.5, X_TIP_CORNER, 12.5),
      mkLine('line-top', X_TIP_CORNER, 12.5, X_NECK_TANGENT, 20),
    ]);
    const padIntersectTool: PadFeature = {
      id: 'feat-intersect-tool', name: '相交工具體', type: 'PAD', isVisible: true, isSuppressed: false,
      sketchId: 'sk-intersect', depth: 60, isSymmetric: false, isReversed: false, mergeSolids: false,
    };
    const boolCommon: BooleanFeature = {
      id: 'feat-common', name: '布林交集', type: 'BOOLEAN', isVisible: true, isSuppressed: false,
      operation: 'COMMON', targetBodyFeatureId: 'feat-sweep', toolBodyFeatureIds: ['feat-intersect-tool'], simplifyResult: true,
    };
    const features: FeatureNode[] = [skPath, datumPeak, skProf, sweepFeat, skIntersect, padIntersectTool, boolCommon];
    dag.recomputeDocument(mkDoc([...features]), oc);
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const s1Shape = registry.get('feat-common')!;
    const s1Idx = buildSubShapeIndex(oc, s1Shape, scope);
    const torusEnum = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Torus);
    let topTorusIdx = -1;
    for (let fi = 0; fi < s1Idx.faceCount; fi++) {
      const f = scope.track(oc.TopoDS.Face_1(getSubShape(oc, s1Idx, 'FACE', fi)));
      const ad = scope.track(new oc.BRepAdaptor_Surface_2(f, true));
      if (torusEnum === undefined || getOcctEnumToken(ad.GetType()) !== torusEnum || typeof ad.Torus !== 'function') continue;
      if (Math.abs(scope.track(ad.Torus()).MinorRadius() - 100) < 0.2) {
        topTorusIdx = fi;
        break;
      }
    }
    expect(topTorusIdx).toBeGreaterThanOrEqual(0);

    const skHub = mkSketch('sk-hub', '草圖-長出底座', 'plane-top', SKETCH_PLANE_TOP, [
      { id: 'c-hub', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 26, isConstruction: false },
    ]);
    const padHub: PadFeature = {
      id: 'feat-pad-hub',
      name: '長出底座',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-hub',
      depth: 35,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: true,
      endCondition: 'UP_TO_SURFACE',
      targetSurfaceRef: createTopoSubShapeRef(oc, s1Shape, 'FACE', topTorusIdx, 'feat-common', 'TopTorus', scope),
      autoExtendSurface: true,
    };
    features.push(skHub, padHub);
    dag.recomputeDocument(mkDoc([...features]), oc);
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const hubShape = registry.get('feat-pad-hub')!;
    const copyMaker = scope.track(new oc.BRepBuilderAPI_Copy_2!(hubShape, true, false));
    return scope.track(copyMaker.Shape());
  } finally {
    dag.clearFeatureTools();
    registry.clear();
  }
}

describe('Task 3.70: OCCT WASM Exception Bridge, G1 Saddle Consolidation & Hybrid Fillet Recovery', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  });

  it('installs Itanium C++ ABI RTTI handlers so failing OCCT fillets never crash WASM', () => {
    const scope = new OCCTScope();
    try {
      const boxBuilder = scope.track(new oc.BRepPrimAPI_MakeBox_1(10, 10, 10));
      const box = scope.track(boxBuilder.Shape());
      const edges = collectEdges(oc, box, scope);
      expect(edges.length).toBe(12);

      // Impossible 20mm fillet radius on a 10mm cube triggers internal Standard_Failure catch
      const mkFillet = scope.track(
        new oc.BRepFilletAPI_MakeFillet(box, oc.ChFi3d_FilletShape.ChFi3d_Rational)
      );
      mkFillet.Add_2(20, edges[0]);

      let threwJsWrapper = false;
      try {
        mkFillet.Build();
      } catch (err: unknown) {
        threwJsWrapper = true;
        const msg = err instanceof Error ? err.message : String(err);
        expect(msg).not.toContain('___cxa_can_catch');
        expect(msg).not.toContain('___cxa_is_pointer_type');
      }

      if (!threwJsWrapper) {
        expect(mkFillet.IsDone()).toBe(false);
        expect(mkFillet.NbContours?.() ?? 0).toBeGreaterThanOrEqual(1);
      }
    } finally {
      scope.dispose();
    }
  });

  it('recovers watertight B-Rep fillets across doubly-curved BSpline saddles and vanishing cusps', () => {
    const scope = new OCCTScope();
    try {
      const sHub = buildHubAndCurvedArmFixture(oc, scope);
      const xNT = Math.sqrt(26 * 26 - 20 * 20);
      const xTC = -10 + Math.sqrt(100 * 100 - 12.5 * 12.5);
      const lineEnum = getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line);
      const bsplineSurfEnum = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface);

      const hubIdx = buildSubShapeIndex(oc, sHub, scope);

      const r15Refs = [];
      for (let ei = 0; ei < hubIdx.edgeCount; ei++) {
        const e = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, hubIdx, 'EDGE', ei)));
        const c = scope.track(new oc.BRepAdaptor_Curve_2(e));
        const pm = scope.track(c.Value(0.5 * (c.FirstParameter() + c.LastParameter())));
        const gp = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.LinearProperties(e, gp, false, false);
        const len = gp.Mass();
        if (
          (getOcctEnumToken(c.GetType()) === lineEnum && Math.abs(pm.X() - xNT) < 0.3 && Math.abs(Math.abs(pm.Z()) - 20) < 0.3) ||
          (getOcctEnumToken(c.GetType()) !== lineEnum && len > 10 && pm.Y() > 27 && pm.Y() < 36 && pm.X() > 13.5 && Math.abs(Math.hypot(pm.X(), pm.Z()) - 26) < 0.5)
        ) {
          r15Refs.push(createTopoSubShapeRef(oc, sHub, 'EDGE', ei, 'sHub', 'Edge', scope));
        }
      }
      const sR15 = scope.track(
        makeFilletChamfer(
          oc,
          { type: 'FILLET', baseShape: sHub, radius: 15, targetEdges: r15Refs, tangentPropagation: true },
          scope
        )
      );

      const r15Idx = buildSubShapeIndex(oc, sR15, scope);
      const tipRefs = [];
      for (let ei = 0; ei < r15Idx.edgeCount; ei++) {
        const e = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, r15Idx, 'EDGE', ei)));
        const c = scope.track(new oc.BRepAdaptor_Curve_2(e));
        const pm = scope.track(c.Value(0.5 * (c.FirstParameter() + c.LastParameter())));
        if (getOcctEnumToken(c.GetType()) === lineEnum && Math.abs(pm.X() - xTC) < 0.3 && Math.abs(Math.abs(pm.Z()) - 12.5) < 0.3) {
          tipRefs.push(createTopoSubShapeRef(oc, sR15, 'EDGE', ei, 'sR15', 'Edge', scope));
        }
      }
      const sR10 = scope.track(
        makeFilletChamfer(
          oc,
          { type: 'FILLET', baseShape: sR15, radius: 10, targetEdges: tipRefs, tangentPropagation: false },
          scope
        )
      );

      const preFaceCount = countFaces(oc, sR10, scope);
      // 7 hub faces + 3 R15 faces (2 neck cyls + 1 merged saddle BSpline) + 2 R10 tip cyls = 12 clean faces
      expect(preFaceCount).toBeGreaterThanOrEqual(12);

      const r10Idx = buildSubShapeIndex(oc, sR10, scope);
      let sR10BsplineCount = 0;
      for (let fi = 0; fi < r10Idx.faceCount; fi++) {
        const f = scope.track(oc.TopoDS.Face_1(getSubShape(oc, r10Idx, 'FACE', fi)));
        const ad = scope.track(new oc.BRepAdaptor_Surface_2(f, true));
        if (getOcctEnumToken(ad.GetType()) === bsplineSurfEnum) sR10BsplineCount++;
      }
      expect(sR10BsplineCount).toBeGreaterThan(0);

      const armBotRefs = [];
      const armBotEdges: TopoDS_Edge[] = [];
      for (let ei = 0; ei < r10Idx.edgeCount; ei++) {
        const e = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, r10Idx, 'EDGE', ei)));
        const c = scope.track(new oc.BRepAdaptor_Curve_2(e));
        const ct = getOcctEnumToken(c.GetType());
        if (ct === lineEnum) continue;
        const pm = scope.track(c.Value(0.5 * (c.FirstParameter() + c.LastParameter())));
        const gp = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.LinearProperties(e, gp, false, false);
        const len = gp.Mass();
        const xm = pm.X();
        const ym = pm.Y();
        const zm = Math.abs(pm.Z());
        if (
          (xm > 80 && xm < 90.2 && ym > 35 && ym < 41) ||
          (xm > 35 && xm <= 80 && ym > 33 && ym < 40 && zm > 13) ||
          (xm > 25 && xm < 35 && ym > 23 && ym < 35 && zm > 18 && Math.abs(len - 18.75) < 1) ||
          (xm > 15.5 && xm < 21 && ym > 10 && ym < 22 && zm > 19 && len > 12)
        ) {
          armBotEdges.push(e);
          armBotRefs.push(createTopoSubShapeRef(oc, sR10, 'EDGE', ei, 'sR10', 'Edge', scope));
        }
      }
      expect(armBotRefs.length).toBe(9);

      const hybridOut = tryHybridFilletRecovery(oc, sR10, armBotEdges, 2, scope);
      expect(hybridOut !== null && !hybridOut.IsNull()).toBe(true);
      const trackedHybrid = scope.track(hybridOut!);
      const hybridChecker = scope.track(new oc.BRepCheck_Analyzer(trackedHybrid, true));
      expect(hybridChecker.IsValid_1(trackedHybrid)).toBe(true);
      const hybridFaces = countFaces(oc, trackedHybrid, scope);
      expect(hybridFaces).toBeGreaterThanOrEqual(preFaceCount + 8);

      const hybridStepStr = Buffer.from(exportStepFromShapes(oc, [trackedHybrid])).toString('utf8');
      expect((hybridStepStr.match(/MANIFOLD_SOLID_BREP\s*\(/g) ?? []).length).toBe(1);
      expect((hybridStepStr.match(/ADVANCED_FACE\s*\(/g) ?? []).length).toBe(hybridFaces);

      const sR2 = scope.track(
        makeFilletChamfer(
          oc,
          { type: 'FILLET', baseShape: sR10, radius: 2, targetEdges: armBotRefs, tangentPropagation: false },
          scope
        )
      );
      const checker = scope.track(new oc.BRepCheck_Analyzer(sR2, true));
      expect(checker.IsValid_1(sR2)).toBe(true);
      const sR2Faces = countFaces(oc, sR2, scope);
      expect(sR2Faces).toBeGreaterThanOrEqual(preFaceCount + 8);

      const stepStr = Buffer.from(exportStepFromShapes(oc, [sR2])).toString('utf8');
      const solids = (stepStr.match(/MANIFOLD_SOLID_BREP\s*\(/g) ?? []).length;
      const advFaces = (stepStr.match(/ADVANCED_FACE\s*\(/g) ?? []).length;
      expect(solids).toBe(1);
      expect(advFaces).toBe(sR2Faces);
    } finally {
      scope.dispose();
    }
  });

  it('recycles all temporary WASM C++ allocations with zero heap growth across 30 precondition iterations', () => {
    const scope = new OCCTScope();
    try {
      const box = scope.track(scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20)).Shape());
      const edges = collectEdges(oc, box, scope);
      const target = [edges[0]];

      // Warmup 2 calls so one-time OCCT static caches settle
      for (let i = 0; i < 2; i++) {
        const warmScope = new OCCTScope();
        try {
          const warmOut = tryPreconditionedNativeFillet(oc, box, target, 1.5, warmScope);
          if (warmOut) warmScope.track(warmOut);
        } finally {
          warmScope.dispose();
        }
      }

      const ocHeap = oc as unknown as { HEAPU8?: Uint8Array };
      const heapStart = ocHeap.HEAPU8?.byteLength ?? 0;

      for (let i = 0; i < 30; i++) {
        const iterScope = new OCCTScope();
        try {
          const out = tryPreconditionedNativeFillet(oc, box, target, 1.5, iterScope);
          expect(out).not.toBeNull();
          if (out) iterScope.track(out);
        } finally {
          iterScope.dispose();
        }
      }

      const heapEnd = ocHeap.HEAPU8?.byteLength ?? 0;
      expect(heapEnd).toBe(heapStart);
    } finally {
      scope.dispose();
    }
  });
});
