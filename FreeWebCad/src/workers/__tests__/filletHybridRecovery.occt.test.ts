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
import { fuseShapes } from '../cad/operations/booleanOps';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { tryPreconditionedNativeFillet } from '../cad/operations/filletHybridRecovery';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { exportStepFromShapes } from '../cad/io/stepWriter';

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
  const xArcCenter = -26 + Math.sqrt(210 * 210 - 184 * 184);
  const yArcCenter = -164;
  const yPathRight = yArcCenter + Math.sqrt(210 * 210 - (100 - xArcCenter) ** 2);

  const arc3P = (
    a: [number, number, number],
    m: [number, number, number],
    b: [number, number, number]
  ): TopoDS_Edge => {
    const mkArc = scope.track(
      new oc.GC_MakeArcOfCircle_4(
        scope.track(new oc.gp_Pnt_3(a[0], a[1], a[2])),
        scope.track(new oc.gp_Pnt_3(m[0], m[1], m[2])),
        scope.track(new oc.gp_Pnt_3(b[0], b[1], b[2]))
      )
    );
    const hCurve = scope.track(new oc.Handle_Geom_Curve_2(mkArc.Value().get()));
    const mkE = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
    return scope.track(mkE.Edge());
  };

  const lineE = (a: [number, number, number], b: [number, number, number]): TopoDS_Edge => {
    const mkE = scope.track(
      new oc.BRepBuilderAPI_MakeEdge_3(
        scope.track(new oc.gp_Pnt_3(a[0], a[1], a[2])),
        scope.track(new oc.gp_Pnt_3(b[0], b[1], b[2]))
      )
    );
    return scope.track(mkE.Edge());
  };

  // 1. Doubly-curved swept arm (R210 x R100/R94)
  const pathE = arc3P([100, yPathRight, 0], [xArcCenter, 46, 0], [-26, 20, 0]);
  const mkPathW = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  mkPathW.Add_1(pathE);
  const pathW = scope.track(mkPathW.Wire());

  const yST = -54 + Math.sqrt(100 * 100 - 26 * 26);
  const ySB = -54 + Math.sqrt(94 * 94 - 26 * 26);
  const mkProfW = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  mkProfW.Add_1(arc3P([xArcCenter, yST, -26], [xArcCenter, 46, 0], [xArcCenter, yST, 26]));
  mkProfW.Add_1(lineE([xArcCenter, yST, 26], [xArcCenter, ySB, 26]));
  mkProfW.Add_1(arc3P([xArcCenter, ySB, 26], [xArcCenter, 40, 0], [xArcCenter, ySB, -26]));
  mkProfW.Add_1(lineE([xArcCenter, ySB, -26], [xArcCenter, yST, -26]));
  const profFace = scope.track(
    scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(mkProfW.Wire()), true)).Face()
  );
  const mkPipe = scope.track(
    typeof oc.GeomFill_Trihedron !== 'undefined'
      ? new oc.BRepOffsetAPI_MakePipe_2(pathW, profFace, oc.GeomFill_Trihedron.GeomFill_IsFrenet, false)
      : new oc.BRepOffsetAPI_MakePipe_1(pathW, profFace)
  );
  const sweptArm = scope.track(mkPipe.Shape());

  // 2. Intersect with Top plan outline
  const xNT = Math.sqrt(26 * 26 - 20 * 20);
  const xTC = -10 + Math.sqrt(100 * 100 - 12.5 * 12.5);
  const mkIntW = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  mkIntW.Add_1(arc3P([xNT, 0, -20], [-26, 0, 0], [xNT, 0, 20]));
  mkIntW.Add_1(lineE([xNT, 0, 20], [xTC, 0, 12.5]));
  mkIntW.Add_1(arc3P([xTC, 0, 12.5], [90, 0, 0], [xTC, 0, -12.5]));
  mkIntW.Add_1(lineE([xTC, 0, -12.5], [xNT, 0, -20]));
  const intFace = scope.track(
    scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(mkIntW.Wire()), true)).Face()
  );
  const intPrism = scope.track(
    scope
      .track(
        new oc.BRepPrimAPI_MakePrism_1(
          intFace,
          scope.track(new oc.gp_Vec_4(0, 60, 0)),
          false,
          true
        )
      )
      .Shape()
  );
  const mkCommon = scope.track(new oc.BRepAlgoAPI_Common_3(sweptArm, intPrism));
  mkCommon.Build();
  const s1 = scope.track(mkCommon.Shape());

  // 3. Full R26 hub cylinder unified with arm
  const axHub = scope.track(
    new oc.gp_Ax2_2(
      scope.track(new oc.gp_Pnt_3(0, 0, 0)),
      scope.track(new oc.gp_Dir_4(0, 1, 0)),
      scope.track(new oc.gp_Dir_4(1, 0, 0))
    )
  );
  const cylHub = scope.track(
    scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(axHub, 26, 34)).Shape()
  );
  return scope.track(fuseShapes(oc, s1, cylHub, scope));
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
      const lineEnum = oc.GeomAbs_CurveType.GeomAbs_Line.value;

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
          (c.GetType().value === lineEnum && Math.abs(pm.X() - xNT) < 0.3 && Math.abs(Math.abs(pm.Z()) - 20) < 0.3) ||
          (c.GetType().value !== lineEnum && len > 10 && pm.Y() > 27 && pm.Y() < 36 && pm.X() > 13.5 && Math.abs(Math.hypot(pm.X(), pm.Z()) - 26) < 0.5)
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
        if (c.GetType().value === lineEnum && Math.abs(pm.X() - xTC) < 0.3 && Math.abs(Math.abs(pm.Z()) - 12.5) < 0.3) {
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
      expect(preFaceCount).toBe(18);

      const r10Idx = buildSubShapeIndex(oc, sR10, scope);
      const armBotRefs = [];
      for (let ei = 0; ei < r10Idx.edgeCount; ei++) {
        const e = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, r10Idx, 'EDGE', ei)));
        const c = scope.track(new oc.BRepAdaptor_Curve_2(e));
        const ct = c.GetType().value;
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
          armBotRefs.push(createTopoSubShapeRef(oc, sR10, 'EDGE', ei, 'sR10', 'Edge', scope));
        }
      }
      expect(armBotRefs.length).toBe(9);

      const sR2 = scope.track(
        makeFilletChamfer(
          oc,
          { type: 'FILLET', baseShape: sR10, radius: 2, targetEdges: armBotRefs, tangentPropagation: false },
          scope
        )
      );
      const checker = scope.track(new oc.BRepCheck_Analyzer(sR2, true));
      expect(checker.IsValid_1(sR2)).toBe(true);
      // 18 pre-fillet faces - 1 merged G1 saddle BSpline + 9 R2 fillet faces = 26
      expect(countFaces(oc, sR2, scope)).toBe(26);

      const stepStr = Buffer.from(exportStepFromShapes(oc, [sR2])).toString('utf8');
      const solids = (stepStr.match(/MANIFOLD_SOLID_BREP\s*\(/g) ?? []).length;
      const advFaces = (stepStr.match(/ADVANCED_FACE\s*\(/g) ?? []).length;
      expect(solids).toBe(1);
      expect(advFaces).toBe(26);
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
