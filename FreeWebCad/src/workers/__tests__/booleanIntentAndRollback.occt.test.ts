/**
 * Sprint 1 — 任務 S1-0：布林意圖分類、微間隙/小實體保護、多孔路徑與失敗回滾基準測試 (B03 ~ B06)
 * File: FreeWebCad/src/workers/__tests__/booleanIntentAndRollback.occt.test.ts
 * 執行指令: npx vitest run --config vitest.occt.config.ts src/workers/__tests__/booleanIntentAndRollback.occt.test.ts
 *
 * 設計規範：
 * - 100% 透過 loadRealOCCT 載入真實 OCCT WASM，所有暫存 C++ 實例皆由 OCCTScope 管理釋放。
 * - 每個驗收子案例獨立一個 atomic `it(...)` / `it.fails(...)`。
 * - 嚴禁放寬容差或使用 `it.skip`；現行基準 (18b4b60) 上重現 Sprint 1 待修復缺口者，
 *   以 Vitest 原生 `it.fails(...)` 搭配 `// TODO(S1-X): ...` 固定失敗基準並輸出實測指標。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope, isDeletableDeleted } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { isInEvolutionTransaction } from '../cad/tnpEvolutionHistory';
import {
  fuseShapes,
  cutShapes,
  commonShapes,
  runSingleBooleanOp,
  classifySingleBooleanOutcome,
  executeClassifiedBooleanOp,
  batchBooleanShapes,
  multiBooleanShapes,
  checkGluePrecondition,
  extractSolidsFromShape,
  unifyBooleanShape,
  filterDegenerateSliverSolids,
  verifyBatchCutCoverage,
} from '../cad/operations/booleanOps';
import { computeSafeBooleanFuzzyCeiling } from '../cad/operations/booleanOps/booleanTypesAndConfig';
import { validateGeometry } from '../cad/operations/geometryValidation';
import { makeHole } from '../cad/operations/makeHole';
import {
  combineShapesIntoCompound,
  makeLinearPattern,
} from '../cad/operations/makeTransform';
import { tryLocalizedBooleanFuse } from '../cad/operations/localizedBooleanFuse';
import { computeHoleCutVolume } from '../../utils/holeStandards';
import {
  SolidIdentityRegistry,
  executeScopedBoolean,
  registerStandaloneSolids,
} from '../cad/solidScopeEngine';
import {
  canBypassScopedBooleanForSingleSolid,
  executeMultiBodyBooleanFeature,
} from '../cad/executors/scopedBooleanExecutor';
import { createBRepBuilder, createTopoDSCompound } from '../cad/occtCompat';
import type { DocumentTree } from '../../types/document';
import type { BooleanFeature, FeatureNode, HoleFeature, SketchFeature } from '../../types/features';
import type { SketchEntity, SketchPlaneDefinition } from '../../types/sketch';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

interface ShapeDiagnostic {
  solids: number;
  faces: number;
  cylindricalFaces?: number;
  volume: number;
  valid: boolean;
  error: string | null;
}

const FRONT_PLANE: SketchPlaneDefinition = {
  id: 'plane-front',
  name: 'Front Plane',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

function getNumericEnum(raw: unknown): number | undefined {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

function makeBox(
  oc: OpenCascadeInstance,
  x: number,
  y: number,
  z: number,
  dx: number,
  dy: number,
  dz: number,
  scope: OCCTScope
): TopoDS_Shape {
  const corner = scope.track(new oc.gp_Pnt_3(x, y, z));
  const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_2(corner, dx, dy, dz));
  return scope.track(mkBox.Shape());
}

function makeCylinderZ(
  oc: OpenCascadeInstance,
  cx: number,
  cy: number,
  z0: number,
  radius: number,
  height: number,
  scope: OCCTScope
): TopoDS_Shape {
  const origin = scope.track(new oc.gp_Pnt_3(cx, cy, z0));
  const dir = scope.track(new oc.gp_Dir_4(0, 0, 1));
  const ax2 = scope.track(new oc.gp_Ax2_3(origin, dir));
  const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(ax2, radius, height));
  return scope.track(mkCyl.Shape());
}

function inspectShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | null | undefined,
  scope: OCCTScope,
  includeCylinders = false
): ShapeDiagnostic {
  if (!shape || shape.IsNull()) {
    return { solids: 0, faces: 0, volume: 0, valid: false, error: null };
  }
  const solids = extractSolidsFromShape(oc, shape, scope).length;
  let faces = 0;
  let cylindricalFaces = 0;
  const cylEnumVal = getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder);

  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    faces++;
    if (includeCylinders && cylEnumVal !== undefined) {
      const fShape = scope.track(exp.Current());
      const face = scope.track(oc.TopoDS.Face_1(fShape));
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      if (getNumericEnum(surf.GetType()) === cylEnumVal) {
        cylindricalFaces++;
      }
    }
    exp.Next();
  }

  let volume = 0;
  if (faces > 0) {
    const props = scope.track(new oc.GProp_GProps_1());
    try {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
    }
    const mass = props.Mass();
    volume = Number.isFinite(mass) ? mass : 0;
  }

  let valid = false;
  if (faces > 0) {
    const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    valid = analyzer.IsValid_2();
  }

  return {
    solids,
    faces,
    ...(includeCylinders ? { cylindricalFaces } : {}),
    volume,
    valid,
    error: null,
  };
}

function isSameShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  return typeof a.IsSame === 'function' ? a.IsSame(b) : a === b;
}

/**
 * 檢查多實體結果中是否存在跨實體共用之非流形邊 (edge shared by >2 faces) 或跨實體共用頂點，
 * 用於偵測零厚度共點/共邊/外切線接觸在未經意圖分類前被 BOP 強行拓撲共享之現象。
 */
function inspectNonManifoldContact(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { nonManifoldEdges: number; sharedVerticesAcrossSolids: number } {
  const edgeFaceCounts: Array<{ edge: TopoDS_Shape; count: number }> = [];
  const faceExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (faceExp.More()) {
    const face = scope.track(faceExp.Current());
    const seenOnThisFace: TopoDS_Shape[] = [];
    const edgeExp = scope.track(
      new oc.TopExp_Explorer_2(
        face,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (edgeExp.More()) {
      const edge = scope.track(edgeExp.Current());
      const alreadyOnFace = seenOnThisFace.some((e) => isSameShape(e, edge));
      if (!alreadyOnFace) {
        seenOnThisFace.push(edge);
        const existing = edgeFaceCounts.find((item) => isSameShape(item.edge, edge));
        if (existing) {
          existing.count++;
        } else {
          edgeFaceCounts.push({ edge, count: 1 });
        }
      }
      edgeExp.Next();
    }
    faceExp.Next();
  }
  const nonManifoldEdges = edgeFaceCounts.filter((e) => e.count > 2).length;

  const solids = extractSolidsFromShape(oc, shape, scope);
  const vertexSolidCounts: Array<{ vertex: TopoDS_Shape; count: number }> = [];
  for (const solid of solids) {
    const seenOnSolid: TopoDS_Shape[] = [];
    const vExp = scope.track(
      new oc.TopExp_Explorer_2(
        solid,
        oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (vExp.More()) {
      const v = scope.track(vExp.Current());
      if (!seenOnSolid.some((sv) => isSameShape(sv, v))) {
        seenOnSolid.push(v);
        const existing = vertexSolidCounts.find((item) => isSameShape(item.vertex, v));
        if (existing) {
          existing.count++;
        } else {
          vertexSolidCounts.push({ vertex: v, count: 1 });
        }
      }
      vExp.Next();
    }
  }
  const sharedVerticesAcrossSolids = vertexSolidCounts.filter((v) => v.count > 1).length;

  return { nonManifoldEdges, sharedVerticesAcrossSolids };
}

function logMetric(caseId: string, data: Record<string, unknown>): void {
  console.log(`[S1-0][${caseId}] ${JSON.stringify(data)}`);
}

function makeRectEntities(
  prefix: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Record<string, SketchEntity> {
  return {
    [`${prefix}_l1`]: {
      id: `${prefix}_l1`,
      type: 'LINE',
      isConstruction: false,
      start: { x: x0, y: y0 },
      end: { x: x1, y: y0 },
    },
    [`${prefix}_l2`]: {
      id: `${prefix}_l2`,
      type: 'LINE',
      isConstruction: false,
      start: { x: x1, y: y0 },
      end: { x: x1, y: y1 },
    },
    [`${prefix}_l3`]: {
      id: `${prefix}_l3`,
      type: 'LINE',
      isConstruction: false,
      start: { x: x1, y: y1 },
      end: { x: x0, y: y1 },
    },
    [`${prefix}_l4`]: {
      id: `${prefix}_l4`,
      type: 'LINE',
      isConstruction: false,
      start: { x: x0, y: y1 },
      end: { x: x0, y: y0 },
    },
  };
}

function makeRectSketch(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  plane: SketchPlaneDefinition = FRONT_PLANE
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: makeRectEntities(id, x0, y0, x1, y1),
    constraints: {},
  };
}

function makeCircleSketch(
  id: string,
  cx: number,
  cy: number,
  radius: number,
  plane: SketchPlaneDefinition = FRONT_PLANE
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: {
      [`${id}_c1`]: {
        id: `${id}_c1`,
        type: 'CIRCLE',
        isConstruction: false,
        center: { x: cx, y: cy },
        radius,
      },
    },
    constraints: {},
  };
}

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
        name: 'Body 1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: null,
        features,
      },
    ],
  };
}

describe('Sprint 1 S1-0: Boolean Intent Classification & Rollback Benchmarks (B03 ~ B06)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120_000);

  // ===========================================================================
  // B03: 接觸與交集分類基準
  // ===========================================================================
  describe('B03: 接觸與交集分類基準 (Contact & Intersection Classification)', () => {
    it('B03(a): 兩圓柱外切 (R=10, 圓心距 20) 執行 FUSE 必須拒絕零厚度非流形接觸', () => {
      const scope = new OCCTScope();
      try {
        const cylA = makeCylinderZ(oc, 0, 0, 0, 10, 20, scope);
        const cylB = makeCylinderZ(oc, 20, 0, 0, 10, 20, scope);
        let metric: ShapeDiagnostic = { solids: 0, faces: 0, volume: 0, valid: false, error: null };
        let nonManifold = { nonManifoldEdges: 0, sharedVerticesAcrossSolids: 0 };
        let threw = false;

        try {
          const fused = scope.track(fuseShapes(oc, cylA, cylB, scope));
          metric = inspectShape(oc, fused, scope);
          nonManifold = inspectNonManifoldContact(oc, fused, scope);
        } catch (err) {
          threw = true;
          metric.error = err instanceof Error ? err.message : String(err);
        }

        logMetric('B03(a)-tangent-cylinders-fuse', { ...metric, ...nonManifold, threw });

        // 嚴格基準：兩外切圓柱僅線接觸（零厚度非流形），必須明確拒絕（拋錯）且不得提交為零厚度假單體
        expect(threw).toBe(true);
        expect(metric.error).toContain('INVALID');
      } finally {
        scope.dispose();
      }
    });

    it('B03(b1): 兩方塊共點 ([0,10]^3 與 [10,20]^3) 執行 FUSE 必須拒絕零厚度非流形接觸', () => {
      const scope = new OCCTScope();
      try {
        const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const boxB = makeBox(oc, 10, 10, 10, 10, 10, 10, scope);
        let metric: ShapeDiagnostic = { solids: 0, faces: 0, volume: 0, valid: false, error: null };
        let nonManifold = { nonManifoldEdges: 0, sharedVerticesAcrossSolids: 0 };
        let threw = false;

        try {
          const fused = scope.track(fuseShapes(oc, boxA, boxB, scope));
          metric = inspectShape(oc, fused, scope);
          nonManifold = inspectNonManifoldContact(oc, fused, scope);
        } catch (err) {
          threw = true;
          metric.error = err instanceof Error ? err.message : String(err);
        }

        logMetric('B03(b1)-vertex-touch-boxes-fuse', { ...metric, ...nonManifold, threw });

        // 嚴格基準：共點接觸為零厚度非流形，必須明確拒絕（拋錯）
        expect(threw).toBe(true);
        expect(metric.error).toContain('INVALID');
      } finally {
        scope.dispose();
      }
    });

    it('B03(b2): 兩方塊共邊 ([0,10]^3 與 [10,20]x[10,20]x[0,10]) 執行 FUSE 必須拒絕零厚度非流形接觸', () => {
      const scope = new OCCTScope();
      try {
        const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const boxB = makeBox(oc, 10, 10, 0, 10, 10, 10, scope);
        let metric: ShapeDiagnostic = { solids: 0, faces: 0, volume: 0, valid: false, error: null };
        let nonManifold = { nonManifoldEdges: 0, sharedVerticesAcrossSolids: 0 };
        let threw = false;

        try {
          const fused = scope.track(fuseShapes(oc, boxA, boxB, scope));
          metric = inspectShape(oc, fused, scope);
          nonManifold = inspectNonManifoldContact(oc, fused, scope);
        } catch (err) {
          threw = true;
          metric.error = err instanceof Error ? err.message : String(err);
        }

        logMetric('B03(b2)-edge-touch-boxes-fuse', { ...metric, ...nonManifold, threw });

        // 嚴格基準：共邊接觸為零厚度非流形，必須明確拒絕（拋錯）
        expect(threw).toBe(true);
        expect(metric.error).toContain('INVALID');
      } finally {
        scope.dispose();
      }
    });

    it('B03(c): 兩方塊整面相貼執行 FUSE 必須合成有效單體且體積誤差 < 0.01 mm³', () => {
      const scope = new OCCTScope();
      try {
        const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const boxB = makeBox(oc, 10, 0, 0, 10, 10, 10, scope);
        const fused = scope.track(fuseShapes(oc, boxA, boxB, scope));
        const metric = inspectShape(oc, fused, scope);

        logMetric('B03(c)-face-touch-boxes-fuse', { ...metric });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(1);
        expect(metric.faces).toBe(6);
        expect(Math.abs(metric.volume - 2000)).toBeLessThan(0.01);
      } finally {
        scope.dispose();
      }
    });

    it('B03(d1): 兩方塊完全分離 (間距 20 mm) 之 COMMON 空交集與 FUSE 雙實體分類實測', () => {
      const scope = new OCCTScope();
      try {
        const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const boxB = makeBox(oc, 30, 0, 0, 10, 10, 10, scope);

        const commonOut = scope.track(commonShapes(oc, boxA, boxB, scope));
        const commonMetric = inspectShape(oc, commonOut, scope);

        const fuseOut = scope.track(fuseShapes(oc, boxA, boxB, scope));
        const fuseMetric = inspectShape(oc, fuseOut, scope);

        logMetric('B03(d1)-disjoint-boxes', {
          common: commonMetric,
          fuse: fuseMetric,
        });

        expect(commonMetric.solids).toBe(0);
        expect(commonMetric.volume).toBe(0);

        expect(fuseMetric.valid).toBe(true);
        expect(fuseMetric.solids).toBe(2);
        expect(fuseMetric.faces).toBe(12);
        expect(Math.abs(fuseMetric.volume - 2000)).toBeLessThan(0.01);
      } finally {
        scope.dispose();
      }
    });

    it('B03(d2): 兩方塊實際相交 (重疊 5x10x10 = 500 mm³) 之 COMMON 與 FUSE 實測', () => {
      const scope = new OCCTScope();
      try {
        const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const boxB = makeBox(oc, 5, 0, 0, 10, 10, 10, scope);

        const commonOut = scope.track(commonShapes(oc, boxA, boxB, scope));
        const commonMetric = inspectShape(oc, commonOut, scope);

        const fuseOut = scope.track(fuseShapes(oc, boxA, boxB, scope));
        const fuseMetric = inspectShape(oc, fuseOut, scope);

        logMetric('B03(d2)-overlapping-boxes', {
          common: commonMetric,
          fuse: fuseMetric,
        });

        expect(commonMetric.valid).toBe(true);
        expect(commonMetric.solids).toBe(1);
        expect(commonMetric.faces).toBe(6);
        expect(Math.abs(commonMetric.volume - 500)).toBeLessThan(0.01);

        expect(fuseMetric.valid).toBe(true);
        expect(fuseMetric.solids).toBe(1);
        expect(fuseMetric.faces).toBe(6);
        expect(Math.abs(fuseMetric.volume - 1500)).toBeLessThan(0.01);
      } finally {
        scope.dispose();
      }
    });
  });

  // ===========================================================================
  // B04: 保護 0.001 mm 微間隙與獨立小實體基準
  // ===========================================================================
  describe('B04: 保護 0.001 mm 微間隙與獨立小實體基準 (Micro-Gap & Micro-Solid Preservation)', () => {
    it('B04(a1): 兩個相距 0.001 mm 的方塊執行 fuseShapes 必須維持 2 個獨立實體不可黏合', () => {
      const scope = new OCCTScope();
      try {
        const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const boxB = makeBox(oc, 10.001, 0, 0, 10, 10, 10, scope);

        const fused = scope.track(fuseShapes(oc, boxA, boxB, scope));
        const metric = inspectShape(oc, fused, scope);

        logMetric('B04(a1)-micro-gap-0.001-fuse', { ...metric });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(2);
        expect(metric.faces).toBe(12);
        expect(Math.abs(metric.volume - 2000)).toBeLessThan(0.01);
      } finally {
        scope.dispose();
      }
    });

    // S1-3 已收斂 checkGluePrecondition 預設 contactToleranceMm=1e-4 並加入 1e-5 分離守衛，0.001 mm 微間隙必判定 REJECTED_DISJOINT_OR_EMPTY
    it('B04(a2): checkGluePrecondition 不得將 0.001 mm 微間隙誤判為表面接觸 (ALLOWED_SURFACE_CONTACT)', () => {
      const scope = new OCCTScope();
      try {
        const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const boxB = makeBox(oc, 10.001, 0, 0, 10, 10, 10, scope);

        const report = checkGluePrecondition(oc, boxA, [boxB], 'SHIFT', scope);
        const fusedGlue = scope.track(fuseShapes(oc, boxA, boxB, scope, { glueMode: 'SHIFT' }));
        const metric = inspectShape(oc, fusedGlue, scope);

        logMetric('B04(a2)-micro-gap-0.001-glue-precondition', {
          report,
          ...metric,
        });

        expect(report.safeToGlue).toBe(false);
        expect(report.reason).toBe('REJECTED_DISJOINT_OR_EMPTY');
        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(2);
      } finally {
        scope.dispose();
      }
    });

    it('B04(a3): DAGEngine 連續 PAD (mergeSolids=true) 相距 0.001 mm 必須保留為 2 個獨立實體', () => {
      const registry = new ShapeRegistry();
      const engine = new DAGEngine(registry);
      const scope = new OCCTScope();
      try {
        const doc = makeDoc('doc-b04-a3', [
          makeRectSketch('sk_a', 0, 0, 10, 10),
          {
            id: 'pad_a',
            name: 'Pad A',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_a',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: true,
          },
          makeRectSketch('sk_b', 10.001, 0, 20.001, 10),
          {
            id: 'pad_b',
            name: 'Pad B',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_b',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: true,
          },
        ]);

        engine.recomputeDocument(doc, oc);
        const catalog = engine.getSolidCatalog('body-1');
        const tipShape = registry.get('pad_b');
        const metric = inspectShape(oc, tipShape, scope);

        logMetric('B04(a3)-dag-micro-gap-0.001', {
          ...metric,
          catalogCount: catalog.length,
          solidKeys: catalog.map((c) => c.solidKey),
        });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(2);
        expect(catalog).toHaveLength(2);
        expect(Math.abs(metric.volume - 2000)).toBeLessThan(0.01);
      } finally {
        scope.dispose();
        engine.clearFingerprints();
        engine.clearFeatureTools();
        registry.clear();
      }
    });

    // S1-3 已加入 computeSafeBooleanFuzzyCeiling 安全公差上限守衛，顯式 fuzzyValue=1e-3 與重試階梯皆不得越過微間隙安全上限
    it('B04(a4): 兩個相距 0.001 mm 的方塊於 fuzzyValue=1e-3 (重試階梯上限) 執行 fuseShapes 亦不得跨間隙黏合', () => {
      const scope = new OCCTScope();
      try {
        const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const boxB = makeBox(oc, 10.001, 0, 0, 10, 10, 10, scope);

        const fused = scope.track(fuseShapes(oc, boxA, boxB, scope, { fuzzyValue: 1e-3 }));
        const metric = inspectShape(oc, fused, scope);

        logMetric('B04(a4)-micro-gap-0.001-fuzzy-1e-3', { ...metric });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(2);
        expect(metric.faces).toBe(12);
        expect(Math.abs(metric.volume - 2000)).toBeLessThan(0.01);
      } finally {
        scope.dispose();
      }
    });

    // S1-3 已重寫 filterDegenerateSliverSolids 與微實體公差縮放，有效獨立 0.09 mm 小立方體不再因體積 < 1e-3 mm³ 遭誤刪
    it('B04(b1): DAGEngine 預設作用域對主體切孔時，並列之 0.09 mm 獨立小立方體 (0.000729 mm³) 必須完整保留', () => {
      const registry = new ShapeRegistry();
      const engine = new DAGEngine(registry);
      const scope = new OCCTScope();
      try {
        const doc = makeDoc('doc-b04-b1', [
          makeRectSketch('sk_main', 0, 0, 20, 20),
          {
            id: 'pad_main',
            name: 'Main Block',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_main',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: true,
          },
          makeRectSketch('sk_micro', 50, 0, 50.09, 0.09),
          {
            id: 'pad_micro',
            name: 'Micro Cube 0.09',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_micro',
            depth: 0.09,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: false,
          },
          makeCircleSketch('sk_hole', 10, 10, 3),
          {
            id: 'pocket_main_default',
            name: 'Hole on Main (Default Scope)',
            type: 'POCKET',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_hole',
            depth: 10,
            isThroughAll: true,
            isReversed: false,
          },
        ]);

        engine.recomputeDocument(doc, oc);
        const catalog = engine.getSolidCatalog('body-1');
        const tipShape = registry.get('pocket_main_default');
        const metric = inspectShape(oc, tipShape, scope);
        const microEntry = catalog.find((c) => c.solidKey === 'pad_micro');
        const mainEntry = catalog.find((c) => c.solidKey === 'pad_main');
        const expectedMainVol = 4000 - Math.PI * 9 * 10;

        logMetric('B04(b1)-micro-solid-dag-default-scope', {
          ...metric,
          catalogCount: catalog.length,
          solidKeys: catalog.map((c) => c.solidKey),
          microVol: microEntry?.volume ?? null,
          microCentroid: microEntry?.centroid ?? null,
          mainVol: mainEntry?.volume ?? null,
        });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(2);
        expect(catalog).toHaveLength(2);
        expect(microEntry).toBeDefined();
        expect(Math.abs(microEntry!.volume - 0.000729)).toBeLessThan(1e-6);
        expect(Math.abs(microEntry!.centroid.x - 50.045)).toBeLessThan(1e-4);
        expect(Math.abs(microEntry!.centroid.y - 0.045)).toBeLessThan(1e-4);
        expect(Math.abs(microEntry!.centroid.z - 0.045)).toBeLessThan(1e-4);
        expect(mainEntry).toBeDefined();
        expect(Math.abs(mainEntry!.volume - expectedMainVol)).toBeLessThan(0.05);
      } finally {
        scope.dispose();
        engine.clearFingerprints();
        engine.clearFeatureTools();
        registry.clear();
      }
    });

    it('B04(b2): DAGEngine SELECTED_BODIES 僅對主體切孔時，並列之 0.09 mm 獨立小立方體 (0.000729 mm³) 必須完整保留', () => {
      const registry = new ShapeRegistry();
      const engine = new DAGEngine(registry);
      const scope = new OCCTScope();
      try {
        const doc = makeDoc('doc-b04-b2', [
          makeRectSketch('sk_main', 0, 0, 20, 20),
          {
            id: 'pad_main',
            name: 'Main Block',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_main',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: true,
          },
          makeRectSketch('sk_micro', 50, 0, 50.09, 0.09),
          {
            id: 'pad_micro',
            name: 'Micro Cube 0.09',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_micro',
            depth: 0.09,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: false,
          },
          makeCircleSketch('sk_hole', 10, 10, 3),
          {
            id: 'pocket_main_selected',
            name: 'Hole on Main (Selected Scope)',
            type: 'POCKET',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_hole',
            depth: 10,
            isThroughAll: true,
            isReversed: false,
            scopeMode: 'SELECTED_BODIES',
            targetSolidKeys: ['pad_main'],
          },
        ]);

        engine.recomputeDocument(doc, oc);
        const catalog = engine.getSolidCatalog('body-1');
        const tipShape = registry.get('pocket_main_selected');
        const metric = inspectShape(oc, tipShape, scope);
        const microEntry = catalog.find((c) => c.solidKey === 'pad_micro');
        const mainEntry = catalog.find((c) => c.solidKey === 'pad_main');
        const expectedMainVol = 4000 - Math.PI * 9 * 10;

        logMetric('B04(b2)-micro-solid-dag-selected-scope', {
          ...metric,
          catalogCount: catalog.length,
          solidKeys: catalog.map((c) => c.solidKey),
          microVol: microEntry?.volume ?? null,
          microCentroid: microEntry?.centroid ?? null,
          mainVol: mainEntry?.volume ?? null,
        });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(2);
        expect(catalog).toHaveLength(2);
        expect(microEntry).toBeDefined();
        expect(Math.abs(microEntry!.volume - 0.000729)).toBeLessThan(1e-6);
        expect(Math.abs(microEntry!.centroid.x - 50.045)).toBeLessThan(1e-4);
        expect(Math.abs(microEntry!.centroid.y - 0.045)).toBeLessThan(1e-4);
        expect(Math.abs(microEntry!.centroid.z - 0.045)).toBeLessThan(1e-4);
        expect(mainEntry).toBeDefined();
        expect(Math.abs(mainEntry!.volume - expectedMainVol)).toBeLessThan(0.05);
      } finally {
        scope.dispose();
        engine.clearFingerprints();
        engine.clearFeatureTools();
        registry.clear();
      }
    });

    it('B04(b3): executeScopedBoolean (ALL_BODIES) 僅與主體相交切孔時，0.09 mm 獨立小立方體必須完整保留', () => {
      const solidReg = new SolidIdentityRegistry();
      const scope = new OCCTScope();
      try {
        const mainBox = makeBox(oc, 0, 0, 0, 20, 20, 10, scope);
        const microBox = makeBox(oc, 50, 0, 0, 0.09, 0.09, 0.09, scope);
        registerStandaloneSolids(oc, 'body-1', 'pad_main', 'Main Block', mainBox, solidReg, scope);
        registerStandaloneSolids(oc, 'body-1', 'pad_micro', 'Micro Cube', microBox, solidReg, scope);

        const holeTool = makeCylinderZ(oc, 10, 10, -2, 3, 14, scope);
        const res = executeScopedBoolean({
          oc,
          bodyId: 'body-1',
          featureId: 'cut_main_all',
          featureName: 'Cut Main All Bodies',
          operation: 'CUT',
          toolShape: holeTool,
          scopeConfig: { scopeMode: 'ALL_BODIES' },
          registry: solidReg,
          scope,
        });
        scope.track(res.resultShape);

        const catalog = solidReg.toCatalog('body-1');
        const metric = inspectShape(oc, res.resultShape, scope);
        const microEntry = catalog.find((c) => c.solidKey === 'pad_micro');
        const expectedMainVol = 4000 - Math.PI * 9 * 10;

        logMetric('B04(b3)-micro-solid-executeScopedBoolean-all', {
          ...metric,
          catalogCount: catalog.length,
          solidKeys: catalog.map((c) => c.solidKey),
          microVol: microEntry?.volume ?? null,
          microCentroid: microEntry?.centroid ?? null,
        });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(2);
        expect(catalog).toHaveLength(2);
        expect(microEntry).toBeDefined();
        expect(Math.abs(microEntry!.volume - 0.000729)).toBeLessThan(1e-6);
        expect(Math.abs(microEntry!.centroid.x - 50.045)).toBeLessThan(1e-4);
        expect(Math.abs(microEntry!.centroid.y - 0.045)).toBeLessThan(1e-4);
        expect(Math.abs(microEntry!.centroid.z - 0.045)).toBeLessThan(1e-4);
        expect(Math.abs(metric.volume - (expectedMainVol + 0.000729))).toBeLessThan(0.05);
      } finally {
        scope.dispose();
        solidReg.clearAll();
      }
    });
  });

  // ===========================================================================
  // B05: 120×50×20 方塊 6 個互不重疊 Ø8 貫穿孔
  // ===========================================================================
  describe('B05: 120×50×20 方塊 6 個互不重疊 Ø8 貫穿孔 (Batch / Sequential / Compound / Control)', () => {
    const SIX_HOLE_CENTERS: ReadonlyArray<readonly [number, number]> = [
      [20, 15],
      [60, 15],
      [100, 15],
      [20, 35],
      [60, 35],
      [100, 35],
    ];
    const EXPECTED_6_HOLE_VOL = 120 * 50 * 20 - 6 * Math.PI * 16 * 20;
    const SINGLE_HOLE_VOL = Math.PI * 16 * 20;

    it('B05(a): 批次路徑 (useBatch: true) 切出 6 個 Ø8 貫穿孔，體積誤差 < 0.01%', () => {
      const scope = new OCCTScope();
      try {
        const plate = makeBox(oc, 0, 0, 0, 120, 50, 20, scope);
        const tools = SIX_HOLE_CENTERS.map(([cx, cy]) =>
          makeCylinderZ(oc, cx, cy, -2, 4, 24, scope)
        );

        const batchRes = batchBooleanShapes(oc, plate, tools, 'CUT', true, scope, {
          useBatch: true,
        });
        scope.track(batchRes.shape);
        const metric = inspectShape(oc, batchRes.shape, scope, true);
        const relErr = Math.abs(metric.volume - EXPECTED_6_HOLE_VOL) / EXPECTED_6_HOLE_VOL;

        logMetric('B05(a)-6holes-batch', {
          ...metric,
          usedBatchPath: batchRes.usedBatchPath,
          fellBackFromBatch: batchRes.fellBackFromBatch,
          expectedVol: EXPECTED_6_HOLE_VOL,
          relErrPct: relErr * 100,
        });

        expect(batchRes.usedBatchPath).toBe(true);
        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(1);
        expect(metric.cylindricalFaces).toBe(6);
        expect(relErr).toBeLessThan(1e-4);
      } finally {
        scope.dispose();
      }
    });

    it('B05(b): 逐件路徑 (useBatch: false) 切出 6 個 Ø8 貫穿孔，體積誤差 < 0.01%', () => {
      const scope = new OCCTScope();
      try {
        const plate = makeBox(oc, 0, 0, 0, 120, 50, 20, scope);
        const tools = SIX_HOLE_CENTERS.map(([cx, cy]) =>
          makeCylinderZ(oc, cx, cy, -2, 4, 24, scope)
        );

        const out = scope.track(
          multiBooleanShapes(oc, plate, tools, 'CUT', true, scope, { useBatch: false })
        );
        const metric = inspectShape(oc, out, scope, true);
        const relErr = Math.abs(metric.volume - EXPECTED_6_HOLE_VOL) / EXPECTED_6_HOLE_VOL;

        logMetric('B05(b)-6holes-sequential', {
          ...metric,
          expectedVol: EXPECTED_6_HOLE_VOL,
          relErrPct: relErr * 100,
        });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(1);
        expect(metric.cylindricalFaces).toBe(6);
        expect(relErr).toBeLessThan(1e-4);
      } finally {
        scope.dispose();
      }
    });

    it('B05(c): 複合工具路徑 (Compound tool) 切出 6 個 Ø8 貫穿孔，體積誤差 < 0.01%', () => {
      const scope = new OCCTScope();
      try {
        const plate = makeBox(oc, 0, 0, 0, 120, 50, 20, scope);
        const tools = SIX_HOLE_CENTERS.map(([cx, cy]) =>
          makeCylinderZ(oc, cx, cy, -2, 4, 24, scope)
        );
        const compoundTool = scope.track(combineShapesIntoCompound(oc, tools, scope));

        const out = scope.track(cutShapes(oc, plate, compoundTool, scope));
        const metric = inspectShape(oc, out, scope, true);
        const relErr = Math.abs(metric.volume - EXPECTED_6_HOLE_VOL) / EXPECTED_6_HOLE_VOL;

        logMetric('B05(c)-6holes-compound-tool', {
          ...metric,
          expectedVol: EXPECTED_6_HOLE_VOL,
          relErrPct: relErr * 100,
        });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(1);
        expect(metric.cylindricalFaces).toBe(6);
        expect(relErr).toBeLessThan(1e-4);
      } finally {
        scope.dispose();
      }
    });

    it('B05(d): 故意漏掉 1 孔 (僅 5 孔工具 vs 預期 6 孔) 對照基準，體積與孔數差異可被量測檢出', () => {
      const scope = new OCCTScope();
      try {
        const plate = makeBox(oc, 0, 0, 0, 120, 50, 20, scope);
        const fiveTools = SIX_HOLE_CENTERS.slice(0, 5).map(([cx, cy]) =>
          makeCylinderZ(oc, cx, cy, -2, 4, 24, scope)
        );

        const out = scope.track(
          multiBooleanShapes(oc, plate, fiveTools, 'CUT', true, scope, { useBatch: true })
        );
        const metric = inspectShape(oc, out, scope, true);
        const volDeltaVsSixHoles = metric.volume - EXPECTED_6_HOLE_VOL;
        const relErrVsSixHoles = Math.abs(volDeltaVsSixHoles) / EXPECTED_6_HOLE_VOL;

        logMetric('B05(d)-missing-1-hole-control', {
          ...metric,
          expected6HoleVol: EXPECTED_6_HOLE_VOL,
          volDeltaVsSixHoles,
          expectedSingleHoleVol: SINGLE_HOLE_VOL,
          relErrVsSixHolesPct: relErrVsSixHoles * 100,
        });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(1);
        expect(metric.cylindricalFaces).toBe(5);
        // 缺少 1 孔造成的體積多出應精確等於單孔體積，且遠超 0.01% 門檻
        expect(Math.abs(volDeltaVsSixHoles - SINGLE_HOLE_VOL)).toBeLessThan(0.05);
        expect(relErrVsSixHoles).toBeGreaterThan(5e-3);
      } finally {
        scope.dispose();
      }
    });
  });

  // ===========================================================================
  // B06: 合法切空 / 無交集 / 異常失敗回滾基準
  // ===========================================================================
  describe('B06: 合法切空 / 無交集 / 異常失敗回滾基準 (Total Cut, Disjoint & Rollback)', () => {
    it('B06(a1): 工具完全包覆目標執行 cutShapes (合法切空) 必須回傳空實體，不可誤退回原實體', () => {
      const scope = new OCCTScope();
      try {
        const base = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const envelopTool = makeBox(oc, -5, -5, -5, 20, 20, 20, scope);

        let metric: ShapeDiagnostic = { solids: 0, faces: 0, volume: 0, valid: false, error: null };
        let threw = false;
        try {
          const out = scope.track(cutShapes(oc, base, envelopTool, scope));
          metric = inspectShape(oc, out, scope);
        } catch (err) {
          threw = true;
          metric.error = err instanceof Error ? err.message : String(err);
        }

        logMetric('B06(a1)-enveloping-total-cut-cutShapes', { ...metric, threw });

        expect(threw).toBe(false);
        expect(metric.solids).toBe(0);
        expect(metric.faces).toBe(0);
        expect(metric.volume).toBe(0);
      } finally {
        scope.dispose();
      }
    });

    it('B06(a2): executeScopedBoolean 對雙實體中單一實體執行完全包覆切空，應移除被切空實體並保留未選取實體', () => {
      const solidReg = new SolidIdentityRegistry();
      const scope = new OCCTScope();
      try {
        const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const boxB = makeBox(oc, 30, 0, 0, 10, 10, 10, scope);
        registerStandaloneSolids(oc, 'body-1', 'solid_a', 'Solid A', boxA, solidReg, scope);
        registerStandaloneSolids(oc, 'body-1', 'solid_b', 'Solid B', boxB, solidReg, scope);

        const envelopToolA = makeBox(oc, -5, -5, -5, 20, 20, 20, scope);
        const res = executeScopedBoolean({
          oc,
          bodyId: 'body-1',
          featureId: 'cut_envelop_a',
          featureName: 'Cut Envelop A',
          operation: 'CUT',
          toolShape: envelopToolA,
          scopeConfig: { scopeMode: 'SELECTED_BODIES', targetSolidKeys: ['solid_a'] },
          registry: solidReg,
          scope,
        });
        scope.track(res.resultShape);

        const metric = inspectShape(oc, res.resultShape, scope);
        const catalog = solidReg.toCatalog('body-1');

        logMetric('B06(a2)-scoped-envelop-one-of-two', {
          ...metric,
          catalogCount: catalog.length,
          solidKeys: catalog.map((c) => c.solidKey),
        });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(1);
        expect(Math.abs(metric.volume - 1000)).toBeLessThan(0.01);
        expect(catalog).toHaveLength(1);
        expect(catalog[0].solidKey).toBe('solid_b');
        expect(Math.abs(catalog[0].volume - 1000)).toBeLessThan(0.01);
      } finally {
        scope.dispose();
        solidReg.clearAll();
      }
    });

    it('B06(b1): 工具與目標完全無交集執行 cutShapes 必須完整保留原實體', () => {
      const scope = new OCCTScope();
      try {
        const base = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const disjointTool = makeBox(oc, 50, 0, 0, 10, 10, 10, scope);

        const out = scope.track(cutShapes(oc, base, disjointTool, scope));
        const metric = inspectShape(oc, out, scope);

        logMetric('B06(b1)-disjoint-cut-cutShapes', { ...metric });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(1);
        expect(metric.faces).toBe(6);
        expect(Math.abs(metric.volume - 1000)).toBeLessThan(0.01);
      } finally {
        scope.dispose();
      }
    });

    it('B06(b2): DAGEngine 執行無交集 POCKET 不得誤刪任何既有實體或破壞識別碼', () => {
      const registry = new ShapeRegistry();
      const engine = new DAGEngine(registry);
      const scope = new OCCTScope();
      try {
        const doc = makeDoc('doc-b06-b2', [
          makeRectSketch('sk_a', 0, 0, 10, 10),
          {
            id: 'pad_a',
            name: 'Pad A',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_a',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: true,
          },
          makeRectSketch('sk_b', 20, 0, 30, 10),
          {
            id: 'pad_b',
            name: 'Pad B',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_b',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: false,
          },
          makeRectSketch('sk_miss', 80, 0, 90, 10),
          {
            id: 'pocket_miss',
            name: 'Pocket Disjoint',
            type: 'POCKET',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_miss',
            depth: 10,
            isThroughAll: true,
            isReversed: false,
            scopeMode: 'ALL_BODIES',
          },
        ]);

        engine.recomputeDocument(doc, oc);
        const meta = engine.getLastRecomputeMetadata();
        const catalog = engine.getSolidCatalog('body-1');
        const tipShape = registry.get(meta?.tipFeatureId ?? 'pocket_miss');
        const metric = inspectShape(oc, tipShape, scope);

        logMetric('B06(b2)-dag-disjoint-pocket', {
          ...metric,
          status: meta?.featureStatuses?.['pocket_miss'],
          tipFeatureId: meta?.tipFeatureId,
          solidKeys: catalog.map((c) => c.solidKey),
        });

        expect(metric.valid).toBe(true);
        expect(metric.solids).toBe(2);
        expect(Math.abs(metric.volume - 2000)).toBeLessThan(0.01);
        expect(catalog.map((c) => c.solidKey)).toEqual(['pad_a', 'pad_b']);
      } finally {
        scope.dispose();
        engine.clearFingerprints();
        engine.clearFeatureTools();
        registry.clear();
      }
    });

    it('B06(c1): DAGEngine 下游 BOOLEAN 失敗後維持上游實體/識別碼不變，修正重算後與全新重建一致', () => {
      const registry = new ShapeRegistry();
      const engine = new DAGEngine(registry);
      const freshRegistry = new ShapeRegistry();
      const freshEngine = new DAGEngine(freshRegistry);
      const scope = new OCCTScope();
      try {
        // Step 1: 建立有效三實體模型（pad_a 與 pad_tool 相離，pad_untouched 獨立）
        const baseFeatures: FeatureNode[] = [
          makeRectSketch('sk_a', 0, 0, 20, 20),
          {
            id: 'pad_a',
            name: 'Pad A',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_a',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: true,
          },
          makeRectSketch('sk_tool', 40, 0, 50, 10),
          {
            id: 'pad_tool',
            name: 'Pad Tool',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_tool',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: false,
          },
          makeRectSketch('sk_untouched', 80, 0, 90, 10),
          {
            id: 'pad_untouched',
            name: 'Pad Untouched',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_untouched',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: false,
          },
        ];

        engine.recomputeDocument(makeDoc('doc-b06-c1', baseFeatures), oc);
        const beforeCatalog = engine.getSolidCatalog('body-1');
        expect(beforeCatalog).toHaveLength(3);

        // Step 2: 加入會失敗的下游 BOOLEAN COMMON（pad_a 與 pad_tool 完全無交集）
        const failedDoc = makeDoc('doc-b06-c1', [
          ...baseFeatures,
          {
            id: 'bool_fail',
            name: 'Boolean Common Fail',
            type: 'BOOLEAN',
            isVisible: true,
            isSuppressed: false,
            operation: 'COMMON',
            targetBodyFeatureId: 'pad_a',
            toolBodyFeatureIds: ['pad_tool'],
          },
        ]);
        engine.recomputeDocument(failedDoc, oc);
        const failMeta = engine.getLastRecomputeMetadata()!;
        const afterFailCatalog = engine.getSolidCatalog('body-1');
        const tipAfterFail = registry.get(failMeta.tipFeatureId ?? '');
        const failTipMetric = inspectShape(oc, tipAfterFail, scope);

        // Step 3: 修正參數（移動 sk_tool 與 pad_a 相交 [10,20]x[0,10] 並改為 CUT）後重算
        const fixedFeatures: FeatureNode[] = [
          baseFeatures[0],
          baseFeatures[1],
          makeRectSketch('sk_tool', 10, 0, 20, 10),
          baseFeatures[3],
          baseFeatures[4],
          baseFeatures[5],
          {
            id: 'bool_fail',
            name: 'Boolean Cut Fixed',
            type: 'BOOLEAN',
            isVisible: true,
            isSuppressed: false,
            operation: 'CUT',
            targetBodyFeatureId: 'pad_a',
            toolBodyFeatureIds: ['pad_tool'],
          },
        ];
        const fixedDoc = makeDoc('doc-b06-c1', fixedFeatures);
        engine.recomputeDocument(fixedDoc, oc);
        const fixedMeta = engine.getLastRecomputeMetadata()!;
        const fixedCatalog = engine.getSolidCatalog('body-1');
        const fixedMetric = inspectShape(oc, registry.get('bool_fail'), scope);

        // Step 4: 全新 DAGEngine 重建對照
        freshEngine.recomputeDocument(makeDoc('doc-b06-c1-fresh', fixedFeatures), oc);
        const freshCatalog = freshEngine.getSolidCatalog('body-1');
        const freshMetric = inspectShape(oc, freshRegistry.get('bool_fail'), scope);

        logMetric('B06(c1)-dag-boolean-fail-and-recover', {
          failStatus: failMeta.featureStatuses?.['bool_fail'],
          failError: failMeta.featureErrors?.['bool_fail'] ?? null,
          failTipFeatureId: failMeta.tipFeatureId,
          failTipMetric,
          afterFailKeys: afterFailCatalog.map((c) => c.solidKey),
          fixedStatus: fixedMeta.featureStatuses?.['bool_fail'],
          fixedMetric,
          freshMetric,
          fixedKeys: fixedCatalog.map((c) => c.solidKey),
          freshKeys: freshCatalog.map((c) => c.solidKey),
        });

        // 失敗當下檢查
        expect(failMeta.featureStatuses?.['bool_fail']).toBe('FAILED');
        expect(failMeta.tipFeatureId).toBe('pad_untouched');
        expect(failTipMetric.valid).toBe(true);
        expect(failTipMetric.solids).toBe(3);
        expect(Math.abs(failTipMetric.volume - 6000)).toBeLessThan(0.05);
        expect(afterFailCatalog.map((c) => c.solidKey)).toEqual(
          beforeCatalog.map((c) => c.solidKey)
        );
        expect(
          Math.abs(
            afterFailCatalog.find((c) => c.solidKey === 'pad_untouched')!.volume - 1000
          )
        ).toBeLessThan(0.01);

        // 修正重算 vs 全新重建一致性
        expect(fixedMeta.featureStatuses?.['bool_fail']).toBe('SUCCESS');
        expect(fixedMetric.valid).toBe(true);
        expect(fixedMetric.solids).toBe(freshMetric.solids);
        expect(fixedMetric.faces).toBe(freshMetric.faces);
        expect(Math.abs(fixedMetric.volume - freshMetric.volume)).toBeLessThan(0.01);
        expect(fixedCatalog.map((c) => c.solidKey)).toEqual(
          freshCatalog.map((c) => c.solidKey)
        );
      } finally {
        scope.dispose();
        engine.clearFingerprints();
        engine.clearFeatureTools();
        registry.clear();
        freshEngine.clearFingerprints();
        freshEngine.clearFeatureTools();
        freshRegistry.clear();
      }
    });

    // S1-5 已改由 executeScopedBoolean 先暫存驗證再原子提交，因此 B06(c2) 全切空失敗不再半套清空 solidRegistry；
    // （註：S1-6 仍將為 DAGEngine 補齊跨特徵層級之完整快照回滾）
    it('B06(c2): DAGEngine 下游 POCKET (ALL_BODIES) 全切空失敗後必須完整回滾 solidRegistry，修正重算後與全新重建一致', () => {
      const registry = new ShapeRegistry();
      const engine = new DAGEngine(registry);
      const freshRegistry = new ShapeRegistry();
      const freshEngine = new DAGEngine(freshRegistry);
      const scope = new OCCTScope();
      try {
        const baseFeatures: FeatureNode[] = [
          makeRectSketch('sk_a', 0, 0, 10, 10),
          {
            id: 'pad_a',
            name: 'Pad A',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_a',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: true,
          },
          makeRectSketch('sk_b', 20, 0, 30, 10),
          {
            id: 'pad_b',
            name: 'Pad B',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_b',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: false,
          },
        ];

        engine.recomputeDocument(makeDoc('doc-b06-c2', baseFeatures), oc);
        const beforeCatalog = engine.getSolidCatalog('body-1');
        expect(beforeCatalog).toHaveLength(2);

        // 下游 POCKET 完全包覆 pad_a 與 pad_b -> executeScopedBoolean 逐個刪除後拋出「將所有目標實體完全切除」
        const failDoc = makeDoc('doc-b06-c2', [
          ...baseFeatures,
          makeRectSketch('sk_cut', -5, -5, 35, 15),
          {
            id: 'pocket_wipe',
            name: 'Pocket Wipe All',
            type: 'POCKET',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_cut',
            depth: 20,
            isThroughAll: true,
            isReversed: false,
            scopeMode: 'ALL_BODIES',
          },
        ]);
        engine.recomputeDocument(failDoc, oc);
        const failMeta = engine.getLastRecomputeMetadata()!;
        const afterFailCatalog = engine.getSolidCatalog('body-1');
        const tipAfterFail = registry.get(failMeta.tipFeatureId ?? '');
        const failTipMetric = inspectShape(oc, tipAfterFail, scope);

        // 修正草圖參數為只切 pad_a 中央 4x4 貫穿孔，驗證與全新重建一致
        const fixedFeatures: FeatureNode[] = [
          ...baseFeatures,
          makeRectSketch('sk_cut', 3, 3, 7, 7),
          {
            id: 'pocket_wipe',
            name: 'Pocket Fixed',
            type: 'POCKET',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_cut',
            depth: 20,
            isThroughAll: true,
            isReversed: false,
            scopeMode: 'ALL_BODIES',
          },
        ];
        engine.recomputeDocument(makeDoc('doc-b06-c2', fixedFeatures), oc);
        const fixedMeta = engine.getLastRecomputeMetadata()!;
        const fixedCatalog = engine.getSolidCatalog('body-1');
        const fixedMetric = inspectShape(oc, registry.get('pocket_wipe'), scope);

        freshEngine.recomputeDocument(makeDoc('doc-b06-c2-fresh', fixedFeatures), oc);
        const freshCatalog = freshEngine.getSolidCatalog('body-1');
        const freshMetric = inspectShape(oc, freshRegistry.get('pocket_wipe'), scope);

        logMetric('B06(c2)-dag-pocket-partial-mutate-rollback', {
          failStatus: failMeta.featureStatuses?.['pocket_wipe'],
          failError: failMeta.featureErrors?.['pocket_wipe'] ?? null,
          failTipFeatureId: failMeta.tipFeatureId,
          failTipMetric,
          afterFailCatalogCount: afterFailCatalog.length,
          afterFailKeys: afterFailCatalog.map((c) => c.solidKey),
          fixedStatus: fixedMeta.featureStatuses?.['pocket_wipe'],
          fixedMetric,
          freshMetric,
        });

        // 失敗當下檢查：solidRegistry 必須完整回滾至上游健康雙實體狀態，不可殘留空表或遭部分刪改
        expect(failMeta.featureStatuses?.['pocket_wipe']).toBe('FAILED');
        expect(failMeta.tipFeatureId).toBe('pad_b');
        expect(failTipMetric.valid).toBe(true);
        expect(failTipMetric.solids).toBe(2);
        expect(afterFailCatalog).toHaveLength(2);
        expect(afterFailCatalog.map((c) => c.solidKey)).toEqual(['pad_a', 'pad_b']);
        expect(Math.abs(afterFailCatalog[0].volume - 1000)).toBeLessThan(0.01);
        expect(Math.abs(afterFailCatalog[1].volume - 1000)).toBeLessThan(0.01);

        // 修正重算 vs 全新重建一致性
        expect(fixedMeta.featureStatuses?.['pocket_wipe']).toBe('SUCCESS');
        expect(fixedMetric.valid).toBe(true);
        expect(fixedMetric.solids).toBe(freshMetric.solids);
        expect(fixedMetric.faces).toBe(freshMetric.faces);
        expect(Math.abs(fixedMetric.volume - freshMetric.volume)).toBeLessThan(0.01);
        expect(fixedCatalog.map((c) => c.solidKey)).toEqual(
          freshCatalog.map((c) => c.solidKey)
        );
      } finally {
        scope.dispose();
        engine.clearFingerprints();
        engine.clearFeatureTools();
        registry.clear();
        freshEngine.clearFingerprints();
        freshEngine.clearFeatureTools();
        freshRegistry.clear();
      }
    });
  });

  // ===========================================================================
  // S1-2: 單次布林結果分類與零厚度接觸拒絕驗證
  // ===========================================================================
  describe('S1-2: 單次布林結果分類 (Single-Boolean Outcome Classification)', () => {
    it('S1-2(a): 無警告卻回傳未切除原形 (hadWarnings=false 且具真實交集) 必須分類為 EXPECTED_CUT_NO_VOLUME_LOSS', () => {
      const scope = new OCCTScope();
      try {
        const base = makeBox(oc, 0, 0, 0, 20, 20, 10, scope);
        const overlappingTool = makeBox(oc, 5, 5, -2, 10, 10, 14, scope);

        // 模擬 OCCT HasWarnings() === false 但靜默回傳未切除基底形體
        const report = classifySingleBooleanOutcome(
          oc,
          'CUT',
          base,
          overlappingTool,
          base,
          scope,
          { hadWarnings: false, fuzzyUsed: 0, attempts: 1 }
        );

        logMetric('S1-2(a)-silent-noop-cut', {
          status: report.status,
          baseVolume: report.baseVolume,
          resultVolume: report.resultVolume,
          volumeDelta: report.volumeDelta,
          hadWarnings: report.hadWarnings,
          reason: report.reason,
        });

        expect(report.status).toBe('EXPECTED_CUT_NO_VOLUME_LOSS');
        expect(report.hadWarnings).toBe(false);
        expect(Math.abs(report.baseVolume - 4000)).toBeLessThan(0.01);
        expect(Math.abs(report.resultVolume - 4000)).toBeLessThan(0.01);
        expect(Math.abs(report.volumeDelta)).toBeLessThan(1e-6);
        expect(report.reason).toContain('COMMON overlap');
      } finally {
        scope.dispose();
      }
    });

    it('S1-2(b): 合法切空透過 executeClassifiedBooleanOp 必為 LEGAL_FULL_CUT 且 attempts=1，allowFullCut=false 則為 INVALID', () => {
      const scope = new OCCTScope();
      try {
        const base = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const envelopTool = makeBox(oc, -5, -5, -5, 20, 20, 20, scope);

        const allowedReport = executeClassifiedBooleanOp(oc, 'CUT', base, envelopTool, scope, {
          allowFullCut: true,
        });
        if (allowedReport.shape) {
          scope.track(allowedReport.shape);
        }

        const disallowedReport = executeClassifiedBooleanOp(oc, 'CUT', base, envelopTool, scope, {
          allowFullCut: false,
        });

        logMetric('S1-2(b)-legal-full-cut', {
          allowedStatus: allowedReport.status,
          allowedAttempts: allowedReport.attempts,
          allowedFuzzy: allowedReport.fuzzyUsed,
          disallowedStatus: disallowedReport.status,
          disallowedAttempts: disallowedReport.attempts,
          disallowedShapeNull: disallowedReport.shape === null,
        });

        expect(allowedReport.status).toBe('LEGAL_FULL_CUT');
        expect(allowedReport.attempts).toBe(1);
        expect(allowedReport.fuzzyUsed).toBe(0);
        expect(allowedReport.resultVolume).toBe(0);
        expect(Math.abs(allowedReport.baseVolume - 1000)).toBeLessThan(0.01);

        expect(disallowedReport.status).toBe('INVALID');
        expect(disallowedReport.attempts).toBe(1);
        expect(disallowedReport.shape).toBeNull();
      } finally {
        scope.dispose();
      }
    });

    it('S1-2(c): 工具與目標無交集透過 executeClassifiedBooleanOp 必為 PROVEN_NO_INTERSECTION 且保留原形，部分重疊空結果必為 INDETERMINATE', () => {
      const scope = new OCCTScope();
      try {
        const base = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const disjointTool = makeBox(oc, 40, 0, 0, 10, 10, 10, scope);
        const partialTool = makeBox(oc, 5, 0, 0, 10, 10, 10, scope);

        const disjointReport = executeClassifiedBooleanOp(oc, 'CUT', base, disjointTool, scope);
        if (disjointReport.shape) {
          scope.track(disjointReport.shape);
        }

        const unexpectedEmptyReport = classifySingleBooleanOutcome(
          oc,
          'CUT',
          base,
          partialTool,
          null,
          scope
        );

        logMetric('S1-2(c)-no-intersection-vs-indeterminate', {
          disjointStatus: disjointReport.status,
          disjointAttempts: disjointReport.attempts,
          disjointResultVol: disjointReport.resultVolume,
          unexpectedEmptyStatus: unexpectedEmptyReport.status,
          unexpectedEmptyReason: unexpectedEmptyReport.reason,
        });

        expect(disjointReport.status).toBe('PROVEN_NO_INTERSECTION');
        expect(disjointReport.attempts).toBe(1);
        expect(disjointReport.shape).not.toBeNull();
        expect(Math.abs(disjointReport.resultVolume - 1000)).toBeLessThan(0.01);

        expect(unexpectedEmptyReport.status).toBe('INDETERMINATE');
        expect(unexpectedEmptyReport.resultVolume).toBe(0);
      } finally {
        scope.dispose();
      }
    });

    it('S1-2(d): 零厚度接觸透過 executeClassifiedBooleanOp(FUSE) 必為 INVALID 且不重試模糊焊合 (attempts=1)，runSingleBooleanOp 同步拒絕', () => {
      const scope = new OCCTScope();
      try {
        const cylA = makeCylinderZ(oc, 0, 0, 0, 10, 20, scope);
        const cylB = makeCylinderZ(oc, 20, 0, 0, 10, 20, scope);
        const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const boxVertex = makeBox(oc, 10, 10, 10, 10, 10, 10, scope);
        const boxEdge = makeBox(oc, 10, 10, 0, 10, 10, 10, scope);

        const cylReport = executeClassifiedBooleanOp(oc, 'FUSE', cylA, cylB, scope);
        const vertexReport = executeClassifiedBooleanOp(oc, 'FUSE', boxA, boxVertex, scope);
        const edgeReport = executeClassifiedBooleanOp(oc, 'FUSE', boxA, boxEdge, scope);

        let singleOpThrew = false;
        try {
          const out = runSingleBooleanOp(oc, boxA, boxEdge, 'FUSE', true, scope);
          scope.track(out);
        } catch {
          singleOpThrew = true;
        }

        logMetric('S1-2(d)-zero-thickness-classified-rejection', {
          cylStatus: cylReport.status,
          cylAttempts: cylReport.attempts,
          cylReasons: cylReport.validation?.reasons ?? [],
          vertexStatus: vertexReport.status,
          vertexAttempts: vertexReport.attempts,
          vertexReasons: vertexReport.validation?.reasons ?? [],
          edgeStatus: edgeReport.status,
          edgeAttempts: edgeReport.attempts,
          edgeReasons: edgeReport.validation?.reasons ?? [],
          singleOpThrew,
        });

        expect(cylReport.status).toBe('INVALID');
        expect(cylReport.shape).toBeNull();
        expect(cylReport.attempts).toBe(1);
        expect(cylReport.validation?.reasons).toContain('CROSS_SOLID_SHARED_EDGE');

        expect(vertexReport.status).toBe('INVALID');
        expect(vertexReport.shape).toBeNull();
        expect(vertexReport.attempts).toBe(1);
        expect(vertexReport.validation?.reasons).toContain('CROSS_SOLID_SHARED_VERTEX');

        expect(edgeReport.status).toBe('INVALID');
        expect(edgeReport.shape).toBeNull();
        expect(edgeReport.attempts).toBe(1);
        expect(edgeReport.validation?.reasons).toContain('CROSS_SOLID_SHARED_EDGE');
        expect(edgeReport.validation?.reasons).toContain('NON_MANIFOLD_EDGE');

        expect(singleOpThrew).toBe(true);
      } finally {
        scope.dispose();
      }
    });
  });

  // =========================================================================
  // S1-3: 安全公差上限守衛、微實體保護與 FUSE/CUT 曲線修補隔離
  // =========================================================================
  describe('S1-3: 安全公差上限守衛、微實體保護與 FUSE/CUT 曲線修補隔離', () => {
    it('S1-3(a): computeSafeBooleanFuzzyCeiling 依微間隙與最小受保護特徵尺度封頂，越過上限時停止放寬 fuzzyValue', () => {
      const scope = new OCCTScope();
      try {
        const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const boxB = makeBox(oc, 10.001, 0, 0, 10, 10, 10, scope);

        const gapCeiling = computeSafeBooleanFuzzyCeiling(oc, boxA, boxB, scope);
        const clampedReport = executeClassifiedBooleanOp(oc, 'FUSE', boxA, boxB, scope, {
          fuzzyValue: 1e-3,
        });
        if (clampedReport.shape) {
          scope.track(clampedReport.shape);
        }
        const clampedMetric = inspectShape(oc, clampedReport.shape, scope);

        // 測試薄壁 / 短邊受保護特徵（0.002 mm 薄片，安全係數 0.1 -> 上限 <= 2e-4）
        const thinSlabA = makeBox(oc, 0, 0, 0, 10, 10, 0.002, scope);
        const thinSlabB = makeBox(oc, 5, 0, 0, 10, 10, 0.002, scope);
        const featureCeiling = computeSafeBooleanFuzzyCeiling(oc, thinSlabA, thinSlabB, scope);

        logMetric('S1-3(a)-safe-fuzzy-ceiling', {
          gapCeiling,
          clampedStatus: clampedReport.status,
          clampedFuzzyUsed: clampedReport.fuzzyUsed,
          clampedAttempts: clampedReport.attempts,
          clampedSolids: clampedMetric.solids,
          clampedVolume: clampedMetric.volume,
          featureCeiling,
        });

        expect(gapCeiling.limitingFactor).toBe('INTER_SHAPE_GAP');
        expect(gapCeiling.interShapeGapMm).not.toBeNull();
        expect(Math.abs((gapCeiling.interShapeGapMm ?? 0) - 0.001)).toBeLessThan(1e-5);
        expect(gapCeiling.maxSafeFuzzyMm).toBeGreaterThan(0);
        expect(gapCeiling.maxSafeFuzzyMm).toBeLessThan(3e-4);

        expect(clampedReport.status).toBe('VALID_CHANGE');
        expect(clampedReport.fuzzyUsed).toBeLessThanOrEqual(gapCeiling.maxSafeFuzzyMm + 1e-12);
        expect(clampedReport.fuzzyUsed).toBeLessThan(1e-3);
        expect(clampedMetric.valid).toBe(true);
        expect(clampedMetric.solids).toBe(2);
        expect(Math.abs(clampedMetric.volume - 2000)).toBeLessThan(0.01);

        expect(featureCeiling.limitingFactor).toBe('MIN_FEATURE_SIZE');
        expect(featureCeiling.minProtectedFeatureSizeMm).not.toBeNull();
        expect(Math.abs((featureCeiling.minProtectedFeatureSizeMm ?? 0) - 0.002)).toBeLessThan(1e-5);
        expect(featureCeiling.maxSafeFuzzyMm).toBeLessThanOrEqual(2e-4 + 1e-12);
      } finally {
        scope.dispose();
      }
    });

    it('S1-3(b): FUSE 路徑不套用 CUT 專用 concatBSplines=true 曲線合併修補，CUT 路徑則正常保留該修補', () => {
      const scope = new OCCTScope();
      try {
        interface UnifyCallRecord {
          unifyEdges: boolean;
          unifyFaces: boolean;
          concatBSplines: boolean;
        }
        const createSpyOc = (records: UnifyCallRecord[]): OpenCascadeInstance =>
          new Proxy(oc, {
            get(target, prop, receiver) {
              const value: unknown = Reflect.get(target, prop, receiver);
              if (
                (prop === 'ShapeUpgrade_UnifySameDomain_2' ||
                  prop === 'ShapeUpgrade_UnifySameDomain') &&
                typeof value === 'function'
              ) {
                const ctor = value as new (...args: unknown[]) => unknown;
                return new Proxy(ctor, {
                  construct(ctorTarget, argArray: unknown[], newTarget) {
                    records.push({
                      unifyEdges: Boolean(argArray[1]),
                      unifyFaces: Boolean(argArray[2]),
                      concatBSplines: Boolean(argArray[3]),
                    });
                    return Reflect.construct(ctorTarget, argArray, newTarget);
                  },
                });
              }
              return value;
            },
          });

        const baseBox = makeBox(oc, 0, 0, 0, 20, 20, 10, scope);
        const bossCyl = makeCylinderZ(oc, 10, 10, 5, 5, 10, scope);
        const holeCyl = makeCylinderZ(oc, 10, 10, -2, 3, 20, scope);

        const fuseUnifyCalls: UnifyCallRecord[] = [];
        const fuseSpyOc = createSpyOc(fuseUnifyCalls);
        const fused = scope.track(fuseShapes(fuseSpyOc, baseBox, bossCyl, scope));
        const fusedMetric = inspectShape(oc, fused, scope);

        const directFuseCalls: UnifyCallRecord[] = [];
        const directFuseSpyOc = createSpyOc(directFuseCalls);
        const directFuseOut = unifyBooleanShape(directFuseSpyOc, fused, scope, undefined, {
          operation: 'FUSE',
        });
        if (directFuseOut !== fused) {
          scope.track(directFuseOut);
        }

        const cutUnifyCalls: UnifyCallRecord[] = [];
        const cutSpyOc = createSpyOc(cutUnifyCalls);
        const cutOut = scope.track(cutShapes(cutSpyOc, fused, holeCyl, scope));
        const cutMetric = inspectShape(oc, cutOut, scope);

        const directCutCalls: UnifyCallRecord[] = [];
        const directCutSpyOc = createSpyOc(directCutCalls);
        const directCutOut = unifyBooleanShape(directCutSpyOc, cutOut, scope, undefined, {
          operation: 'CUT',
        });
        if (directCutOut !== cutOut) {
          scope.track(directCutOut);
        }

        logMetric('S1-3(b)-fuse-vs-cut-curve-healing-isolation', {
          fuseUnifyCalls,
          directFuseCalls,
          cutUnifyCalls,
          directCutCalls,
          fusedMetric,
          cutMetric,
        });

        expect(fusedMetric.valid).toBe(true);
        expect(fusedMetric.solids).toBe(1);
        expect(fuseUnifyCalls.length).toBeGreaterThanOrEqual(1);
        expect(fuseUnifyCalls.some((c) => c.concatBSplines)).toBe(false);

        expect(directFuseCalls.length).toBe(1);
        expect(directFuseCalls[0].concatBSplines).toBe(false);

        expect(cutMetric.valid).toBe(true);
        expect(cutMetric.solids).toBe(1);
        expect(cutUnifyCalls.some((c) => c.concatBSplines)).toBe(true);
        expect(directCutCalls.some((c) => c.concatBSplines)).toBe(true);
      } finally {
        scope.dispose();
      }
    });

    it('S1-3(c): filterDegenerateSliverSolids 保留獨立有效 0.09 mm 微立方體，但仍濾除超薄退化薄片實體', () => {
      const scope = new OCCTScope();
      try {
        const mainBox = makeBox(oc, 0, 0, 0, 20, 20, 10, scope);
        const microCube = makeBox(oc, 50, 0, 0, 0.09, 0.09, 0.09, scope);
        // 體積 10 * 10 * 5e-6 = 5e-4 < 1e-3 且厚度 5e-6 < 1e-4 的真正薄片碎屑
        const waferSliver = makeBox(oc, -30, 0, 0, 10, 10, 5e-6, scope);

        const compound = scope.track(
          combineShapesIntoCompound(oc, [mainBox, microCube, waferSliver], scope)
        );
        const filtered = filterDegenerateSliverSolids(oc, compound, scope, 1e-3, [mainBox]);
        if (filtered !== compound) {
          scope.track(filtered);
        }
        const remainingSolids = extractSolidsFromShape(oc, filtered, scope);
        const metric = inspectShape(oc, filtered, scope);
        const volumes = remainingSolids
          .map((s) => inspectShape(oc, s, scope).volume)
          .sort((a, b) => a - b);

        logMetric('S1-3(c)-sliver-filter-micro-vs-wafer', {
          ...metric,
          remainingCount: remainingSolids.length,
          volumes,
        });

        expect(metric.valid).toBe(true);
        expect(remainingSolids).toHaveLength(2);
        expect(Math.abs(volumes[0] - 0.000729)).toBeLessThan(1e-6);
        expect(Math.abs(volumes[1] - 4000)).toBeLessThan(0.01);
      } finally {
        scope.dispose();
      }
    });
  });

  // =========================================================================
  // S1-4a: 批次布林覆蓋驗證、整批失敗退回逐件與 B02 皿頭孔驗證
  // =========================================================================
  describe('S1-4a: 批次布林逐工具覆蓋驗證、退回逐件重試與 B02 孔特徵驗證', () => {
    it('S1-4a(a): B05 漏孔偵測防呆 — 6 個有效孔位工具僅切出 5 孔時，verifyBatchCutCoverage 必須精準回報 missingToolIndices=[5]', () => {
      const scope = new OCCTScope();
      try {
        const base = makeBox(oc, 0, 0, 0, 120, 50, 20, scope);
        const holeXs = [15, 33, 51, 69, 87, 105];
        const allSixTools = holeXs.map((x) => makeCylinderZ(oc, x, 25, -2, 4, 24, scope));

        // 刻意只切前 5 孔，模擬批次布林無警告漏切第 6 孔 (index=5)
        const onlyFiveRes = batchBooleanShapes(oc, base, allSixTools.slice(0, 5), 'CUT', true, scope, {
          useBatch: true,
        });
        scope.track(onlyFiveRes.shape);

        const missedReport = verifyBatchCutCoverage(oc, base, allSixTools, onlyFiveRes.shape, scope);

        // 對照：完整切除 6 孔必須通過覆蓋驗證
        const allSixRes = batchBooleanShapes(oc, base, allSixTools, 'CUT', true, scope, {
          useBatch: true,
        });
        scope.track(allSixRes.shape);
        const fullReport = verifyBatchCutCoverage(oc, base, allSixTools, allSixRes.shape, scope);

        logMetric('S1-4a(a)-b05-missed-hole-detection', {
          missedOk: missedReport.ok,
          missedIndices: missedReport.missingToolIndices,
          missedEffective: missedReport.effectiveToolIndices,
          missedToolsOverlap: missedReport.toolsOverlapEachOther,
          missedVolConsistent: missedReport.volumeLossConsistent,
          hole5ResidualMm3: missedReport.entries[5]?.residualOverlapMm3,
          hole5ExpectedMm3: missedReport.entries[5]?.expectedOverlapMm3,
          missedReason: missedReport.reason,
          fullOk: fullReport.ok,
          fullMissedIndices: fullReport.missingToolIndices,
          fullActualLossMm3: fullReport.actualVolumeLossMm3,
          fullExpectedSumMm3: fullReport.expectedSumOverlapMm3,
        });

        expect(missedReport.ok).toBe(false);
        expect(missedReport.toolsOverlapEachOther).toBe(false);
        expect(missedReport.effectiveToolIndices).toEqual([0, 1, 2, 3, 4, 5]);
        expect(missedReport.missingToolIndices).toEqual([5]);
        expect(missedReport.volumeLossConsistent).toBe(false);
        expect(missedReport.entries[5].covered).toBe(false);
        expect(missedReport.entries[5].residualOverlapMm3).toBeGreaterThan(1000);

        expect(fullReport.ok).toBe(true);
        expect(fullReport.missingToolIndices).toEqual([]);
        expect(fullReport.volumeLossConsistent).toBe(true);
      } finally {
        scope.dispose();
      }
    });

    it('S1-4a(b): 重疊多工具聯集覆蓋 — 兩互疊切除圓柱走 batchBooleanShapes 必須以聯集覆蓋通過驗證且體積與解析值一致', () => {
      const scope = new OCCTScope();
      try {
        const base = makeBox(oc, 0, 0, 0, 100, 50, 20, scope);
        const radius = 6;
        const dist = 8; // 圓心距 8 < 2*R = 12，兩孔具實質透鏡重疊區域
        const cylA = makeCylinderZ(oc, 46, 25, -2, radius, 24, scope);
        const cylB = makeCylinderZ(oc, 46 + dist, 25, -2, radius, 24, scope);

        const batchRes = batchBooleanShapes(oc, base, [cylA, cylB], 'CUT', true, scope, {
          useBatch: true,
        });
        scope.track(batchRes.shape);

        const validation = validateGeometry(oc, batchRes.shape, scope, {
          expectedKind: 'SOLID',
          operation: 'CUT',
        });
        const coverage = verifyBatchCutCoverage(oc, base, [cylA, cylB], batchRes.shape, scope);

        // 解析雙圓聯集面積：2*π*R² - [2*R²*acos(d/(2R)) - (d/2)*sqrt(4R² - d²)]
        const lensArea =
          2 * radius * radius * Math.acos(dist / (2 * radius)) -
          0.5 * dist * Math.sqrt(4 * radius * radius - dist * dist);
        const unionArea = 2 * Math.PI * radius * radius - lensArea;
        const expectedCutVol = unionArea * 20;
        const expectedVol = 100 * 50 * 20 - expectedCutVol;
        const actualCutVol = 100 * 50 * 20 - validation.totalVolume;

        logMetric('S1-4a(b)-overlapping-tools-union-coverage', {
          usedBatchPath: batchRes.usedBatchPath,
          fellBackFromBatch: batchRes.fellBackFromBatch,
          valid: validation.valid,
          reasons: validation.reasons,
          toolsOverlapEachOther: coverage.toolsOverlapEachOther,
          coverageOk: coverage.ok,
          missingToolIndices: coverage.missingToolIndices,
          expectedCutVol,
          actualCutVol,
          volErrMm3: Math.abs(actualCutVol - expectedCutVol),
        });

        expect(batchRes.usedBatchPath).toBe(true);
        expect(batchRes.fellBackFromBatch).toBe(false);
        expect(validation.valid).toBe(true);
        expect(validation.edgeSummary.openEdges).toBe(0);
        expect(validation.edgeSummary.nonManifoldEdges).toBe(0);
        expect(coverage.ok).toBe(true);
        expect(coverage.toolsOverlapEachOther).toBe(true);
        expect(coverage.missingToolIndices).toEqual([]);
        expect(coverage.volumeLossConsistent).toBe(true);
        expect(Math.abs(validation.totalVolume - expectedVol)).toBeLessThan(0.1);
      } finally {
        scope.dispose();
      }
    });

    it('S1-4a(c): 整批靜默漏切自動退回逐件重試 — 模擬批次路徑漏切第 6 孔，batchBooleanShapes 必偵測並退回逐件 (fellBackFromBatch=true) 切滿 6 孔', () => {
      const scope = new OCCTScope();
      try {
        const base = makeBox(oc, 0, 0, 0, 120, 50, 20, scope);
        const holeXs = [15, 33, 51, 69, 87, 105];
        const sixTools = holeXs.map((x) => makeCylinderZ(oc, x, 25, -2, 4, 24, scope));
        let truncatedBatchCount = 0;

        // 建立非突變 Proxy：當 BRepAlgoAPI_Cut_1 一次收到全部 6 工具（批次路徑）時，刻意只放行前 5 工具，
        // 模擬 OCCT 批次路徑無警告、拓撲有效但靜默漏切第 6 孔的缺陷；單工具逐件與 COMMON 驗證不受影響。
        const listAppendedCounts = new WeakMap<object, number>();
        const faultyBatchOc: OpenCascadeInstance = new Proxy(oc, {
          get(target, prop, receiver) {
            const value: unknown = Reflect.get(target, prop, receiver);
            if (prop === 'TopTools_ListOfShape_1' && typeof value === 'function') {
              const ListCtor = value as new () => {
                Append_1: (shape: TopoDS_Shape) => unknown;
              };
              return new Proxy(ListCtor, {
                construct(ctorTarget, argArray: unknown[], newTarget) {
                  const listInst = Reflect.construct(ctorTarget, argArray, newTarget) as {
                    Append_1: (shape: TopoDS_Shape) => unknown;
                  };
                  listAppendedCounts.set(listInst, 0);
                  const origAppend = listInst.Append_1;
                  if (typeof origAppend === 'function') {
                    listInst.Append_1 = (s: TopoDS_Shape) => {
                      listAppendedCounts.set(listInst, (listAppendedCounts.get(listInst) ?? 0) + 1);
                      return origAppend.call(listInst, s);
                    };
                  }
                  return listInst;
                },
              });
            }
            if (prop === 'BRepAlgoAPI_Cut_1' && typeof value === 'function') {
              const CutCtor = value as new () => {
                SetTools?: (list: unknown) => void;
              };
              return new Proxy(CutCtor, {
                construct(ctorTarget, argArray: unknown[], newTarget) {
                  const inst = Reflect.construct(ctorTarget, argArray, newTarget) as {
                    SetTools?: (list: unknown) => void;
                  };
                  const origSetTools = inst.SetTools;
                  if (typeof origSetTools === 'function') {
                    inst.SetTools = (list: unknown) => {
                      const count =
                        list && typeof list === 'object' ? (listAppendedCounts.get(list) ?? 0) : 0;
                      if (count === 6) {
                        truncatedBatchCount++;
                        const fiveList = scope.track(new oc.TopTools_ListOfShape_1());
                        for (let i = 0; i < 5; i++) {
                          fiveList.Append_1(sixTools[i]);
                        }
                        origSetTools.call(inst, fiveList);
                        return;
                      }
                      origSetTools.call(inst, list);
                    };
                  }
                  return inst;
                },
              });
            }
            return value;
          },
        });

        const recoveredRes = batchBooleanShapes(faultyBatchOc, base, sixTools, 'CUT', true, scope, {
          useBatch: true,
        });
        scope.track(recoveredRes.shape);

        const validation = validateGeometry(oc, recoveredRes.shape, scope, {
          expectedKind: 'SOLID',
          operation: 'CUT',
        });
        const coverage = verifyBatchCutCoverage(oc, base, sixTools, recoveredRes.shape, scope);
        const metric = inspectShape(oc, recoveredRes.shape, scope, true);
        const expectedVol = 120 * 50 * 20 - 6 * Math.PI * 16 * 20;

        logMetric('S1-4a(c)-batch-silent-miss-fallback-sequential', {
          truncatedBatchCount,
          usedBatchPath: recoveredRes.usedBatchPath,
          fellBackFromBatch: recoveredRes.fellBackFromBatch,
          valid: validation.valid,
          coverageOk: coverage.ok,
          missingToolIndices: coverage.missingToolIndices,
          cylindricalFaces: metric.cylindricalFaces,
          volume: metric.volume,
          expectedVol,
        });

        expect(truncatedBatchCount).toBeGreaterThanOrEqual(1);
        expect(recoveredRes.usedBatchPath).toBe(false);
        expect(recoveredRes.fellBackFromBatch).toBe(true);
        expect(validation.valid).toBe(true);
        expect(coverage.ok).toBe(true);
        expect(coverage.missingToolIndices).toEqual([]);
        expect(metric.cylindricalFaces).toBe(6);
        expect(Math.abs(metric.volume - expectedVol) / expectedVol).toBeLessThan(1e-4);
      } finally {
        scope.dispose();
      }
    });

    it('S1-4a(d): FUSE 批次零厚度接觸攔截 — 兩外切圓柱透過 batchBooleanShapes(FUSE) 必遭拒絕不得提交假單體', () => {
      const scope = new OCCTScope();
      try {
        const cylA = makeCylinderZ(oc, 0, 0, 0, 10, 20, scope);
        const cylB = makeCylinderZ(oc, 20, 0, 0, 10, 20, scope);

        let rejected = false;
        let errorMsg = '';
        try {
          const res = batchBooleanShapes(oc, cylA, [cylB], 'FUSE', true, scope, { useBatch: true });
          scope.track(res.shape);
        } catch (err) {
          rejected = true;
          errorMsg = err instanceof Error ? err.message : String(err);
        }

        logMetric('S1-4a(d)-batch-fuse-zero-thickness-rejection', {
          rejected,
          errorMsg,
        });

        expect(rejected).toBe(true);
        expect(errorMsg.length).toBeGreaterThan(0);
      } finally {
        scope.dispose();
      }
    });

    it('S1-4a(e): B02 規格皿頭孔驗證 — makeHole 鑽 Ø5×10、118° 鑽尖、Ø5.6×90° 皿頭孔，拓撲有效、面數增加且體積誤差 < 0.5 mm³', () => {
      const scope = new OCCTScope();
      try {
        const base = makeBox(oc, 0, 0, 0, 40, 40, 20, scope);
        const baseMetric = inspectShape(oc, base, scope);

        const holeFeat: HoleFeature = {
          id: 'hole-b02-cs',
          name: 'B02 Ø5x10 118° + Ø5.6x90° 皿頭孔',
          type: 'HOLE',
          isVisible: true,
          isSuppressed: false,
          placementPoints: [{ point: { x: 20, y: 20, z: 20 }, normal: { x: 0, y: 0, z: 1 } }],
          holeCutType: 'COUNTERSINK',
          threadStandard: 'ISO_METRIC_COARSE',
          threadSize: 'M5',
          fitType: 'NORMAL',
          diameter: 5.0,
          depthType: 'DIMENSION',
          depth: 10.0,
          holeCutDiameter: 5.6,
          holeCutAngle: 90,
          drillPoint: 'ANGLED',
          drillPointAngle: 118,
          threaded: false,
        };

        const { resultSolid } = makeHole(
          oc,
          {
            hole: holeFeat,
            baseShape: base,
            allFeatures: [],
            evaluatedSketchPlanes: new Map(),
          },
          scope
        );
        scope.track(resultSolid);

        const validation = validateGeometry(oc, resultSolid, scope, {
          expectedKind: 'SOLID',
          operation: 'CUT',
        });

        // 統計柱面、錐面、平面數量（透過 HashCode + IsSame 去重，零 TopExp.MapShapes_*）
        const surfEnum = oc.GeomAbs_SurfaceType as Record<string, { value?: number }>;
        const cylVal = getNumericEnum(surfEnum.GeomAbs_Cylinder);
        const coneVal = getNumericEnum(surfEnum.GeomAbs_Cone);
        const planeVal = getNumericEnum(surfEnum.GeomAbs_Plane);
        let cylinders = 0;
        let cones = 0;
        let planes = 0;
        const faceBuckets = new Map<number, TopoDS_Shape[]>();
        const fExp = scope.track(
          new oc.TopExp_Explorer_2(
            resultSolid,
            oc.TopAbs_ShapeEnum.TopAbs_FACE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (fExp.More()) {
          const cur = scope.track(fExp.Current());
          const h = typeof cur.HashCode === 'function' ? cur.HashCode(1_000_003) : 0;
          const bucket = faceBuckets.get(h) ?? [];
          if (!bucket.some((s) => (typeof s.IsSame === 'function' ? s.IsSame(cur) : s === cur))) {
            bucket.push(cur);
            faceBuckets.set(h, bucket);
            const face = scope.track(oc.TopoDS.Face_1(cur));
            const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
            const st = getNumericEnum(surf.GetType());
            if (st === cylVal) cylinders++;
            else if (st === coneVal) cones++;
            else if (st === planeVal) planes++;
          }
          fExp.Next();
        }

        // 解析公式計算：Ø5 深 10、118° 鑽尖、Ø5.6×90° 皿頭孔
        const rMain = 2.5;
        const rCs = 2.8;
        const hCs = (rCs - rMain) / Math.tan((45 * Math.PI) / 180); // 0.3 mm
        const vCs = (Math.PI * hCs * (rCs * rCs + rCs * rMain + rMain * rMain)) / 3;
        const vCyl = Math.PI * rMain * rMain * (10.0 - hCs);
        const tipH = rMain / Math.tan((59 * Math.PI) / 180);
        const vTip = (Math.PI * rMain * rMain * tipH) / 3;
        const analyticalCutVol = vCs + vCyl + vTip;
        const helperCutVol = computeHoleCutVolume({
          diameter: 5.0,
          depth: 10.0,
          depthType: 'DIMENSION',
          holeCutType: 'COUNTERSINK',
          holeCutDiameter: 5.6,
          holeCutAngle: 90,
          drillPoint: 'ANGLED',
          drillPointAngle: 118,
        });
        const actualCutVol = baseMetric.volume - validation.totalVolume;

        logMetric('S1-4a(e)-b02-countersink-hole', {
          valid: validation.valid,
          reasons: validation.reasons,
          baseFaces: baseMetric.faces,
          resultFaces: validation.faceCount,
          cylinders,
          cones,
          planes,
          analyticalCutVol,
          helperCutVol,
          actualCutVol,
          errVsAnalyticalMm3: Math.abs(actualCutVol - analyticalCutVol),
          errVsHelperMm3: Math.abs(actualCutVol - helperCutVol),
        });

        expect(validation.valid).toBe(true);
        expect(validation.solidCount).toBe(1);
        expect(validation.edgeSummary.openEdges).toBe(0);
        expect(validation.edgeSummary.nonManifoldEdges).toBe(0);
        expect(validation.vertexSummary.pinchVertices).toBe(0);
        expect(validation.faceCount).toBeGreaterThan(baseMetric.faces);
        expect(cylinders).toBeGreaterThanOrEqual(1); // 主孔圓柱面
        expect(cones).toBeGreaterThanOrEqual(2); // 118° 鑽尖錐面 + 90° 皿頭錐面
        expect(planes).toBeGreaterThanOrEqual(6);
        expect(Math.abs(actualCutVol - analyticalCutVol)).toBeLessThan(0.5);
        expect(Math.abs(actualCutVol - helperCutVol)).toBeLessThan(0.5);
      } finally {
        scope.dispose();
      }
    });
  });

  // =========================================================================
  // S1-4b: 局部融合與陣列變換布林驗證契約
  // =========================================================================
  describe('S1-4b: 局部融合與陣列變換布林驗證契約 (Localized Fuse & Pattern Transform Guards)', () => {
    it('S1-4b(a): makeLinearPattern 在 120×50×20 方塊上以單一 Ø8 圓柱工具陣列切出 2×3 共 6 孔，拓撲合法、6 柱面貫通且體積誤差 < 0.01%', () => {
      const scope = new OCCTScope();
      try {
        const plate = makeBox(oc, 0, 0, 0, 120, 50, 20, scope);
        const seedHole = makeCylinderZ(oc, 20, 15, -2, 4, 24, scope);
        const seededPlate = scope.track(cutShapes(oc, plate, seedHole, scope));

        const patterned = scope.track(
          makeLinearPattern(
            oc,
            {
              type: 'LINEAR_PATTERN',
              baseShape: seededPlate,
              toolBodies: [{ op: 'CUT', shape: seedHole }],
              direction: { x: 1, y: 0, z: 0 },
              count: 3,
              spacing: 40,
              direction2: { x: 0, y: 1, z: 0 },
              count2: 2,
              spacing2: 20,
              mergeSolids: true,
            },
            scope
          )
        );

        const validation = validateGeometry(oc, patterned, scope, {
          expectedKind: 'SOLID',
          operation: 'CUT',
        });
        const metric = inspectShape(oc, patterned, scope, true);
        const expectedVol = 120 * 50 * 20 - 6 * Math.PI * 16 * 20;
        const relErr = Math.abs(validation.totalVolume - expectedVol) / expectedVol;

        // 以完整 6 孔工具對原板進行獨立覆蓋驗證
        const allSixCenters: ReadonlyArray<readonly [number, number]> = [
          [20, 15],
          [60, 15],
          [100, 15],
          [20, 35],
          [60, 35],
          [100, 35],
        ];
        const allSixTools = allSixCenters.map(([cx, cy]) =>
          makeCylinderZ(oc, cx, cy, -2, 4, 24, scope)
        );
        const coverage = verifyBatchCutCoverage(oc, plate, allSixTools, patterned, scope);

        logMetric('S1-4b(a)-linear-pattern-6-holes-cut', {
          valid: validation.valid,
          reasons: validation.reasons,
          solidCount: validation.solidCount,
          faceCount: validation.faceCount,
          cylindricalFaces: metric.cylindricalFaces,
          openEdges: validation.edgeSummary.openEdges,
          sameOrientationEdges: validation.edgeSummary.sameOrientationEdges,
          nonManifoldEdges: validation.edgeSummary.nonManifoldEdges,
          pinchVertices: validation.vertexSummary.pinchVertices,
          volume: validation.totalVolume,
          expectedVol,
          relErrPct: relErr * 100,
          coverageOk: coverage.ok,
          missingToolIndices: coverage.missingToolIndices,
        });

        expect(validation.valid).toBe(true);
        expect(validation.solidCount).toBe(1);
        expect(validation.edgeSummary.openEdges).toBe(0);
        expect(validation.edgeSummary.sameOrientationEdges).toBe(0);
        expect(validation.edgeSummary.nonManifoldEdges).toBe(0);
        expect(validation.vertexSummary.pinchVertices).toBe(0);
        expect(metric.cylindricalFaces).toBe(6);
        expect(coverage.ok).toBe(true);
        expect(coverage.missingToolIndices).toEqual([]);
        expect(relErr).toBeLessThan(1e-4);
      } finally {
        scope.dispose();
      }
    });

    it('S1-4b(b): makeLinearPattern CUT 複合批次靜默漏切 1 孔時，自動偵測並退回逐實例相減切滿 6 孔', () => {
      const scope = new OCCTScope();
      try {
        const plate = makeBox(oc, 0, 0, 0, 120, 50, 20, scope);
        const seedHole = makeCylinderZ(oc, 20, 15, -2, 4, 24, scope);
        const seededPlate = scope.track(cutShapes(oc, plate, seedHole, scope));

        let interceptedCompoundCutCount = 0;
        const listItemsMap = new WeakMap<object, TopoDS_Shape[]>();

        // 模擬 OCCT 複合工具批次 CUT 無警告漏切第 5 個陣列實例，驗證 applyPatternTransforms
        // 透過 verifyBatchCutCoverage 檢出並自動退回逐實例相減切滿全部 6 孔。
        const faultyCompoundCutOc: OpenCascadeInstance = new Proxy(oc, {
          get(target, prop, receiver) {
            const value: unknown = Reflect.get(target, prop, receiver);
            if (prop === 'TopTools_ListOfShape_1' && typeof value === 'function') {
              const ListCtor = value as new () => {
                Append_1: (shape: TopoDS_Shape) => unknown;
              };
              return new Proxy(ListCtor, {
                construct(ctorTarget, argArray: unknown[], newTarget) {
                  const listInst = Reflect.construct(ctorTarget, argArray, newTarget) as {
                    Append_1: (shape: TopoDS_Shape) => unknown;
                  };
                  const items: TopoDS_Shape[] = [];
                  listItemsMap.set(listInst, items);
                  const origAppend = listInst.Append_1;
                  if (typeof origAppend === 'function') {
                    listInst.Append_1 = (s: TopoDS_Shape) => {
                      items.push(s);
                      return origAppend.call(listInst, s);
                    };
                  }
                  return listInst;
                },
              });
            }
            if (prop === 'BRepAlgoAPI_Cut_1' && typeof value === 'function') {
              const CutCtor = value as new () => {
                SetTools?: (list: unknown) => void;
              };
              return new Proxy(CutCtor, {
                construct(ctorTarget, argArray: unknown[], newTarget) {
                  const inst = Reflect.construct(ctorTarget, argArray, newTarget) as {
                    SetTools?: (list: unknown) => void;
                  };
                  const origSetTools = inst.SetTools;
                  if (typeof origSetTools === 'function') {
                    inst.SetTools = (list: unknown) => {
                      const items =
                        list && typeof list === 'object' ? listItemsMap.get(list) : undefined;
                      if (items && items.length === 1) {
                        const subSolids = extractSolidsFromShape(oc, items[0], scope);
                        if (subSolids.length === 5) {
                          interceptedCompoundCutCount++;
                          const truncatedComp = scope.track(
                            combineShapesIntoCompound(oc, subSolids.slice(0, 4), scope)
                          );
                          const truncatedList = scope.track(new oc.TopTools_ListOfShape_1());
                          truncatedList.Append_1(truncatedComp);
                          origSetTools.call(inst, truncatedList);
                          return;
                        }
                      }
                      origSetTools.call(inst, list);
                    };
                  }
                  return inst;
                },
              });
            }
            return value;
          },
        });

        const recovered = scope.track(
          makeLinearPattern(
            faultyCompoundCutOc,
            {
              type: 'LINEAR_PATTERN',
              baseShape: seededPlate,
              toolBodies: [{ op: 'CUT', shape: seedHole }],
              direction: { x: 1, y: 0, z: 0 },
              count: 3,
              spacing: 40,
              direction2: { x: 0, y: 1, z: 0 },
              count2: 2,
              spacing2: 20,
              mergeSolids: true,
            },
            scope
          )
        );

        const validation = validateGeometry(oc, recovered, scope, {
          expectedKind: 'SOLID',
          operation: 'CUT',
        });
        const metric = inspectShape(oc, recovered, scope, true);
        const expectedVol = 120 * 50 * 20 - 6 * Math.PI * 16 * 20;
        const relErr = Math.abs(validation.totalVolume - expectedVol) / expectedVol;

        logMetric('S1-4b(b)-linear-pattern-missed-hole-fallback', {
          interceptedCompoundCutCount,
          valid: validation.valid,
          reasons: validation.reasons,
          cylindricalFaces: metric.cylindricalFaces,
          volume: validation.totalVolume,
          expectedVol,
          relErrPct: relErr * 100,
        });

        expect(interceptedCompoundCutCount).toBeGreaterThanOrEqual(1);
        expect(validation.valid).toBe(true);
        expect(validation.solidCount).toBe(1);
        expect(metric.cylindricalFaces).toBe(6);
        expect(relErr).toBeLessThan(1e-4);
      } finally {
        scope.dispose();
      }
    });

    it('S1-4b(c): makeLinearPattern FUSE 陣列實例與主體呈共邊零厚度接觸時，單體逐件與批次路徑皆明確攔截拒絕', () => {
      const scope = new OCCTScope();
      try {
        const baseBox = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);

        // 1) count=2 對角位移 (+10, +10, 0)：兩方塊共享 x=10, y=10 鉛直邊（零厚度非流形接觸）
        let rejectedSmall = false;
        let smallErr = '';
        try {
          const out = scope.track(
            makeLinearPattern(
              oc,
              {
                type: 'LINEAR_PATTERN',
                baseShape: baseBox,
                direction: { x: 1, y: 1, z: 0 },
                count: 2,
                spacing: Math.SQRT2 * 10,
                mergeSolids: true,
              },
              scope
            )
          );
          void out;
        } catch (err) {
          rejectedSmall = true;
          smallErr = err instanceof Error ? err.message : String(err);
        }

        // 2) count=8 觸發 >6 複合批次聯集分支，亦須在退回逐件後精確攔截不得靜默吞錯
        let rejectedBatch = false;
        let batchErr = '';
        try {
          const out = scope.track(
            makeLinearPattern(
              oc,
              {
                type: 'LINEAR_PATTERN',
                baseShape: baseBox,
                direction: { x: 1, y: 1, z: 0 },
                count: 8,
                spacing: Math.SQRT2 * 10,
                mergeSolids: true,
              },
              scope
            )
          );
          void out;
        } catch (err) {
          rejectedBatch = true;
          batchErr = err instanceof Error ? err.message : String(err);
        }

        logMetric('S1-4b(c)-linear-pattern-fuse-edge-contact-rejection', {
          rejectedSmall,
          smallErr,
          rejectedBatch,
          batchErr,
        });

        expect(rejectedSmall).toBe(true);
        expect(smallErr).toContain('INVALID');
        expect(rejectedBatch).toBe(true);
        expect(batchErr).toContain('INVALID');
      } finally {
        scope.dispose();
      }
    });

    it('S1-4b(d): tryLocalizedBooleanFuse 1.1 驗證契約 — 合法高面數穿透工具命中快速路徑，殘缺開邊縫合候選必安全釋放並回退 null', () => {
      const scope = new OCCTScope();
      try {
        // 建立 >= 18 面的多面階梯基底實體（滿足 MIN_BASE_FACES >= 15）
        const mainBox = makeBox(oc, -30, 0, -20, 60, 10, 40, scope);
        const lugL = makeBox(oc, -30, 10, -20, 8, 6, 40, scope);
        const lugR = makeBox(oc, 22, 10, -20, 8, 6, 40, scope);
        const foot1 = makeBox(oc, -26, -4, -16, 10, 4, 10, scope);
        const foot2 = makeBox(oc, 16, -4, 6, 10, 4, 10, scope);
        const b1 = scope.track(fuseShapes(oc, mainBox, lugL, scope));
        const b2 = scope.track(fuseShapes(oc, b1, lugR, scope));
        const b3 = scope.track(fuseShapes(oc, b2, foot1, scope));
        const baseSolid = scope.track(fuseShapes(oc, b3, foot2, scope));

        // 建立 6 個互不重疊穿透方塊 (6*6 = 36 面 >= MIN_TOOL_FACES = 30)，底面埋入 Y=9.2 穿過 Y=10 頂面
        const toolBlocks = [-15, -9, -3, 3, 9, 15].map((x0) =>
          makeBox(oc, x0, 9.2, -2, 4, 2.2, 4, scope)
        );
        const toolCompound = scope.track(combineShapesIntoCompound(oc, toolBlocks, scope));

        // 1) 合法件：快速命中 tryLocalizedBooleanFuse 且完全通過 1.1 validateGeometry 契約
        const localized = tryLocalizedBooleanFuse(oc, baseSolid, toolCompound);
        expect(localized).not.toBeNull();
        scope.track(localized!);

        const locValidation = validateGeometry(oc, localized!, scope, {
          expectedKind: 'SOLID',
          operation: 'FUSE',
          forbidCrossSolidContact: true,
          allowMultipleShellsPerSolid: true,
        });
        const refFuse = scope.track(new oc.BRepAlgoAPI_Fuse_3(baseSolid, toolCompound));
        refFuse.Build();
        expect(refFuse.IsDone()).toBe(true);
        const refShape = scope.track(refFuse.Shape());
        const refMetric = inspectShape(oc, refShape, scope);

        // 2) 構造 5 面缺失頂面之開殼 Solid（含 4 條開邊），驗證 validateGeometry 檢出 OPEN_EDGE
        //    且當縫合候選產出殘缺 Solid 時，tryLocalizedBooleanFuse 必須釋放候選並安全回傳 null。
        expect(typeof oc.BRepBuilderAPI_Sewing).toBe('function');
        expect(typeof oc.BRepBuilderAPI_MakeSolid_3).toBe('function');
        const openSrcBox = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const sewOpen = scope.track(new oc.BRepBuilderAPI_Sewing!(1e-4, true, true, true, false));
        let faceIdx = 0;
        const fExp = scope.track(
          new oc.TopExp_Explorer_2(
            openSrcBox,
            oc.TopAbs_ShapeEnum.TopAbs_FACE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (fExp.More()) {
          const curFace = scope.track(fExp.Current());
          if (faceIdx > 0) {
            sewOpen.Add(curFace);
          }
          faceIdx++;
          fExp.Next();
        }
        const progOpen = scope.track(new oc.Message_ProgressRange_1!());
        sewOpen.Perform(progOpen);
        const openSewed = scope.track(sewOpen.SewedShape());
        const shExp = scope.track(
          new oc.TopExp_Explorer_2(
            openSewed,
            oc.TopAbs_ShapeEnum.TopAbs_SHELL,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        expect(shExp.More()).toBe(true);
        const openShell = scope.track(oc.TopoDS.Shell_1(scope.track(shExp.Current())));
        const mkBrokenSolid = scope.track(new oc.BRepBuilderAPI_MakeSolid_3!(openShell));
        const brokenSolidTemplate = scope.track(mkBrokenSolid.Solid());

        const brokenCheck = validateGeometry(oc, brokenSolidTemplate, scope, {
          expectedKind: 'SOLID',
          operation: 'FUSE',
          forbidCrossSolidContact: true,
          allowMultipleShellsPerSolid: true,
        });

        let injectedBrokenSolid = false;
        const faultyMakeSolidOc: OpenCascadeInstance = new Proxy(oc, {
          get(target, prop, receiver) {
            const value: unknown = Reflect.get(target, prop, receiver);
            if (prop === 'BRepBuilderAPI_MakeSolid_3' && typeof value === 'function') {
              const MakeSolidCtor = value as new (...args: unknown[]) => {
                Solid: () => TopoDS_Shape;
              };
              return new Proxy(MakeSolidCtor, {
                construct(ctorTarget, argArray: unknown[], newTarget) {
                  const inst = Reflect.construct(ctorTarget, argArray, newTarget) as {
                    Solid: () => TopoDS_Shape;
                  };
                  inst.Solid = () => {
                    injectedBrokenSolid = true;
                    const copier = scope.track(
                      new oc.BRepBuilderAPI_Copy_2!(brokenSolidTemplate, true, false)
                    );
                    const copied = scope.track(copier.Shape());
                    return oc.TopoDS.Solid_1(copied);
                  };
                  return inst;
                },
              });
            }
            return value;
          },
        });

        const rejectedLocalized = tryLocalizedBooleanFuse(
          faultyMakeSolidOc,
          baseSolid,
          toolCompound
        );

        logMetric('S1-4b(d)-localized-fuse-validation-contract', {
          locValid: locValidation.valid,
          locReasons: locValidation.reasons,
          locVol: locValidation.totalVolume,
          refVol: refMetric.volume,
          volDiffMm3: Math.abs(locValidation.totalVolume - refMetric.volume),
          brokenCheckValid: brokenCheck.valid,
          brokenCheckReasons: brokenCheck.reasons,
          brokenOpenEdges: brokenCheck.edgeSummary.openEdges,
          injectedBrokenSolid,
          rejectedReturnedNull: rejectedLocalized === null,
        });

        expect(locValidation.valid).toBe(true);
        expect(locValidation.solidCount).toBe(1);
        expect(locValidation.edgeSummary.openEdges).toBe(0);
        expect(locValidation.edgeSummary.sameOrientationEdges).toBe(0);
        expect(locValidation.edgeSummary.nonManifoldEdges).toBe(0);
        expect(locValidation.vertexSummary.pinchVertices).toBe(0);
        expect(Math.abs(locValidation.totalVolume - refMetric.volume)).toBeLessThan(1e-2);

        expect(brokenCheck.valid).toBe(false);
        expect(brokenCheck.reasons).toContain('OPEN_EDGE');
        expect(injectedBrokenSolid).toBe(true);
        expect(rejectedLocalized).toBeNull();
      } finally {
        scope.dispose();
      }
    });
  });

  // =========================================================================
  // S1-5: 多實體操作範圍、合法切空證據與原子暫存提交
  // =========================================================================
  describe('S1-5: 多實體操作範圍、合法切空證據與原子提交 (Solid Scope & Atomic Commit)', () => {
    it('S1-5(a): 無法區分空結果原因（部分重疊卻回傳 0 面空 Compound）時必須拒絕刪除目標並完整保留所有實體', () => {
      const scope = new OCCTScope();
      const solidRegistry = new SolidIdentityRegistry();
      try {
        const solidA = makeBox(oc, 0, 0, 0, 20, 20, 10, scope);
        const solidB = makeBox(oc, 40, 0, 0, 20, 20, 10, scope);
        registerStandaloneSolids(oc, 'body-1', 'solid_a', 'Solid A', solidA, solidRegistry, scope);
        registerStandaloneSolids(oc, 'body-1', 'solid_b', 'Solid B', solidB, solidRegistry, scope);

        // 工具僅部分重疊 solid_a ([10,20]x[5,15]x[0,10])，絕非完全包覆
        const partialTool = makeBox(oc, 10, 5, -2, 20, 10, 14, scope);

        let rejected = false;
        let errorMsg = '';
        try {
          const res = executeScopedBoolean({
            oc,
            bodyId: 'body-1',
            featureId: 'pocket_indeterminate',
            featureName: 'Pocket Indeterminate',
            operation: 'CUT',
            toolShape: partialTool,
            scopeConfig: { scopeMode: 'SELECTED_BODIES', targetSolidKeys: ['solid_a'] },
            registry: solidRegistry,
            scope,
            // 模擬異常回傳 0 面空 Compound，卻缺乏工具完全包覆證據
            cutShapeFn: (occ, _base, _tool, innerScope) => {
              const builder = innerScope.track(createBRepBuilder(occ));
              const emptyComp = createTopoDSCompound(occ);
              builder.MakeCompound(emptyComp);
              return emptyComp;
            },
          });
          scope.track(res.resultShape);
        } catch (err) {
          rejected = true;
          errorMsg = err instanceof Error ? err.message : String(err);
        }

        const afterSolids = solidRegistry.getBodySolids('body-1');
        logMetric('S1-5(a)-indeterminate-empty-refuse-delete', {
          rejected,
          errorMsg,
          remainingKeys: afterSolids.map((s) => s.solidKey),
          remainingVolumes: afterSolids.map((s) => s.volume),
        });

        expect(rejected).toBe(true);
        expect(errorMsg).toContain('INDETERMINATE');
        expect(afterSolids.map((s) => s.solidKey)).toEqual(['solid_a', 'solid_b']);
        expect(Math.abs(afterSolids[0].volume - 4000)).toBeLessThan(0.01);
        expect(Math.abs(afterSolids[1].volume - 4000)).toBeLessThan(0.01);
      } finally {
        solidRegistry.clearAll();
        scope.dispose();
      }
    });

    it('S1-5(b): allowFullCutRemoval=false 禁止切空移除目標；預設 true 時僅移除具 LEGAL_FULL_CUT 證據者並保留未選取體', () => {
      const scope = new OCCTScope();
      const solidRegistry = new SolidIdentityRegistry();
      try {
        const solidA = makeBox(oc, 0, 0, 0, 20, 20, 10, scope);
        const solidB = makeBox(oc, 40, 0, 0, 20, 20, 10, scope);
        registerStandaloneSolids(oc, 'body-1', 'solid_a', 'Solid A', solidA, solidRegistry, scope);
        registerStandaloneSolids(oc, 'body-1', 'solid_b', 'Solid B', solidB, solidRegistry, scope);

        const envelopToolA = makeBox(oc, -5, -5, -5, 30, 30, 20, scope);

        // 1. 顯式關閉 allowFullCutRemoval -> 拒絕刪除，Registry 原封不動
        let disallowedRejected = false;
        let disallowedError = '';
        try {
          const res = executeScopedBoolean({
            oc,
            bodyId: 'body-1',
            featureId: 'cut_disallow_full',
            featureName: 'Cut Disallow Full',
            operation: 'CUT',
            toolShape: envelopToolA,
            scopeConfig: { scopeMode: 'SELECTED_BODIES', targetSolidKeys: ['solid_a'] },
            registry: solidRegistry,
            scope,
            allowFullCutRemoval: false,
          });
          scope.track(res.resultShape);
        } catch (err) {
          disallowedRejected = true;
          disallowedError = err instanceof Error ? err.message : String(err);
        }

        const afterDisallowed = solidRegistry.getBodySolids('body-1');
        expect(disallowedRejected).toBe(true);
        expect(afterDisallowed.map((s) => s.solidKey)).toEqual(['solid_a', 'solid_b']);
        expect(Math.abs(afterDisallowed[0].volume - 4000)).toBeLessThan(0.01);
        expect(Math.abs(afterDisallowed[1].volume - 4000)).toBeLessThan(0.01);

        // 2. 預設 allowFullCutRemoval=true -> 經獨立 COMMON 證實 LEGAL_FULL_CUT 後移除 solid_a，完整保留 solid_b
        const allowedRes = executeScopedBoolean({
          oc,
          bodyId: 'body-1',
          featureId: 'cut_allow_full',
          featureName: 'Cut Allow Full',
          operation: 'CUT',
          toolShape: envelopToolA,
          scopeConfig: { scopeMode: 'SELECTED_BODIES', targetSolidKeys: ['solid_a'] },
          registry: solidRegistry,
          scope,
        });
        scope.track(allowedRes.resultShape);

        const afterAllowed = solidRegistry.getBodySolids('body-1');
        const val = validateGeometry(oc, allowedRes.resultShape, scope, {
          expectedKind: 'SOLID',
          operation: 'CUT',
        });

        logMetric('S1-5(b)-allowFullCutRemoval-toggle', {
          disallowedRejected,
          disallowedError,
          afterAllowedKeys: afterAllowed.map((s) => s.solidKey),
          afterAllowedVol: afterAllowed[0]?.volume ?? 0,
          resultValid: val.valid,
          resultSolidCount: val.solidCount,
        });

        expect(afterAllowed.map((s) => s.solidKey)).toEqual(['solid_b']);
        expect(Math.abs(afterAllowed[0].volume - 4000)).toBeLessThan(0.01);
        expect(val.valid).toBe(true);
        expect(val.solidCount).toBe(1);
        expect(Math.abs(val.totalVolume - 4000)).toBeLessThan(0.01);
      } finally {
        solidRegistry.clearAll();
        scope.dispose();
      }
    });

    it('S1-5(c): 多實體中途失敗原子性 — 第一體切除成功、第二體失敗時，solidRegistry 零半套寫入', () => {
      const scope = new OCCTScope();
      const solidRegistry = new SolidIdentityRegistry();
      try {
        const solidA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const solidB = makeBox(oc, 20, 0, 0, 10, 10, 10, scope);
        const solidC = makeBox(oc, 60, 0, 0, 10, 10, 10, scope);
        registerStandaloneSolids(oc, 'body-1', 'solid_a', 'Solid A', solidA, solidRegistry, scope);
        registerStandaloneSolids(oc, 'body-1', 'solid_b', 'Solid B', solidB, solidRegistry, scope);
        registerStandaloneSolids(oc, 'body-1', 'solid_c', 'Solid C', solidC, solidRegistry, scope);

        // 工具橫跨 solid_a ([5,10]) 與 solid_b ([20,25])，完全不碰 solid_c
        const bridgeCutTool = makeBox(oc, 5, 0, -2, 20, 10, 14, scope);
        let callIndex = 0;
        let rejected = false;
        let errorMsg = '';

        try {
          const res = executeScopedBoolean({
            oc,
            bodyId: 'body-1',
            featureId: 'cut_second_fails',
            featureName: 'Cut Second Fails',
            operation: 'CUT',
            toolShape: bridgeCutTool,
            scopeConfig: { scopeMode: 'ALL_BODIES' },
            registry: solidRegistry,
            scope,
            cutShapeFn: (occ, base, tool, innerScope) => {
              callIndex++;
              if (callIndex === 1) {
                // 第一個實體正常半切（原 1000 -> 500 mm³）
                return cutShapes(occ, base, tool, innerScope);
              }
              // 第二個實體模擬無證據空結果失敗
              const builder = innerScope.track(createBRepBuilder(occ));
              const emptyComp = createTopoDSCompound(occ);
              builder.MakeCompound(emptyComp);
              return emptyComp;
            },
          });
          scope.track(res.resultShape);
        } catch (err) {
          rejected = true;
          errorMsg = err instanceof Error ? err.message : String(err);
        }

        const afterSolids = solidRegistry.getBodySolids('body-1');
        logMetric('S1-5(c)-staged-atomic-no-partial-commit', {
          callIndex,
          rejected,
          errorMsg,
          remainingKeys: afterSolids.map((s) => s.solidKey),
          remainingVolumes: afterSolids.map((s) => s.volume),
        });

        expect(callIndex).toBe(2);
        expect(rejected).toBe(true);
        expect(afterSolids.map((s) => s.solidKey)).toEqual(['solid_a', 'solid_b', 'solid_c']);
        // 關鍵斷言：solid_a 必須維持原始 1000 mm³，絕不可被半套覆寫成 500 mm³
        expect(Math.abs(afterSolids[0].volume - 1000)).toBeLessThan(0.01);
        expect(Math.abs(afterSolids[1].volume - 1000)).toBeLessThan(0.01);
        expect(Math.abs(afterSolids[2].volume - 1000)).toBeLessThan(0.01);
      } finally {
        solidRegistry.clearAll();
        scope.dispose();
      }
    });

    it('S1-5(d): 多體 BOOLEAN (COMMON / FUSE / CUT) 預期輸出、零厚度拒絕、保留未參與體與多體不繞過作用域', () => {
      const scope = new OCCTScope();
      const solidRegistry = new SolidIdentityRegistry();
      try {
        const boxA = makeBox(oc, 0, 0, 0, 20, 20, 10, scope); // 4000
        const boxKeep = makeBox(oc, 80, 0, 0, 10, 10, 10, scope); // 1000
        registerStandaloneSolids(oc, 'body-1', 'pad_a', 'Pad A', boxA, solidRegistry, scope);
        // 單體時未指定 scopeMode 允許快速路徑
        expect(canBypassScopedBooleanForSingleSolid(undefined, solidRegistry, 'body-1')).toBe(true);

        registerStandaloneSolids(oc, 'body-1', 'pad_keep', 'Pad Keep', boxKeep, solidRegistry, scope);
        // 多體文件即使未指定 scopeMode 亦絕不可繞過作用域隔離
        expect(canBypassScopedBooleanForSingleSolid(undefined, solidRegistry, 'body-1')).toBe(false);

        const overlapTool = makeBox(oc, 10, 0, 0, 20, 20, 10, scope); // 與 boxA 重疊 [10,20]x[0,20]x[0,10] = 2000
        const disjointTool = makeBox(oc, 40, 0, 0, 10, 10, 10, scope);
        const tangentCylA = makeCylinderZ(oc, 0, 0, 0, 10, 20, scope);
        const tangentCylB = makeCylinderZ(oc, 20, 0, 0, 10, 20, scope);

        const shapeMap = new Map<string, TopoDS_Shape>([
          ['pad_a', boxA],
          ['pad_overlap', overlapTool],
          ['pad_disjoint', disjointTool],
          ['pad_keep', boxKeep],
          ['cyl_a', tangentCylA],
          ['cyl_b', tangentCylB],
        ]);
        const getShape = (id: string) => shapeMap.get(id);
        const getFeatureTool = () => undefined;

        const currentWithOverlap = scope.track(
          combineShapesIntoCompound(oc, [boxA, overlapTool, boxKeep], scope)
        );
        const currentWithDisjoint = scope.track(
          combineShapesIntoCompound(oc, [boxA, disjointTool, boxKeep], scope)
        );
        const currentWithTangent = scope.track(
          combineShapesIntoCompound(oc, [tangentCylA, tangentCylB, boxKeep], scope)
        );

        const makeBoolFeat = (
          id: string,
          operation: 'FUSE' | 'CUT' | 'COMMON',
          targetId: string,
          toolId: string
        ): BooleanFeature => ({
          id,
          name: id,
          type: 'BOOLEAN',
          isVisible: true,
          isSuppressed: false,
          operation,
          targetBodyFeatureId: targetId,
          toolBodyFeatureIds: [toolId],
        });

        // 1. COMMON 有效重疊：產出 2000 (交集) + 1000 (pad_keep) = 3000，2 實體
        const commonValid = scope.track(
          executeMultiBodyBooleanFeature(
            oc,
            makeBoolFeat('bool_common_ok', 'COMMON', 'pad_a', 'pad_overlap'),
            currentWithOverlap,
            [],
            getShape,
            getFeatureTool,
            scope
          )
        );
        const commonVal = validateGeometry(oc, commonValid, scope, {
          expectedKind: 'MULTI_SOLID',
          operation: 'COMMON',
        });

        // 2. COMMON 無交集：明確拋錯
        let disjointCommonRejected = false;
        try {
          const out = executeMultiBodyBooleanFeature(
            oc,
            makeBoolFeat('bool_common_miss', 'COMMON', 'pad_a', 'pad_disjoint'),
            currentWithDisjoint,
            [],
            getShape,
            getFeatureTool,
            scope
          );
          scope.track(out);
        } catch {
          disjointCommonRejected = true;
        }

        // 3. FUSE 有效重疊：產出 6000 (聯集) + 1000 (pad_keep) = 7000，2 實體
        const fuseValid = scope.track(
          executeMultiBodyBooleanFeature(
            oc,
            makeBoolFeat('bool_fuse_ok', 'FUSE', 'pad_a', 'pad_overlap'),
            currentWithOverlap,
            [],
            getShape,
            getFeatureTool,
            scope
          )
        );
        const fuseVal = validateGeometry(oc, fuseValid, scope, {
          expectedKind: 'MULTI_SOLID',
          operation: 'FUSE',
        });

        // 4. FUSE 零厚度外切圓柱：明確拋錯拒絕
        let zeroThickFuseRejected = false;
        try {
          const out = executeMultiBodyBooleanFeature(
            oc,
            makeBoolFeat('bool_fuse_tangent', 'FUSE', 'cyl_a', 'cyl_b'),
            currentWithTangent,
            [],
            getShape,
            getFeatureTool,
            scope
          );
          scope.track(out);
        } catch {
          zeroThickFuseRejected = true;
        }

        // 5. CUT 有效重疊：產出 2000 (差集) + 1000 (pad_keep) = 3000，2 實體
        const cutValid = scope.track(
          executeMultiBodyBooleanFeature(
            oc,
            makeBoolFeat('bool_cut_ok', 'CUT', 'pad_a', 'pad_overlap'),
            currentWithOverlap,
            [],
            getShape,
            getFeatureTool,
            scope
          )
        );
        const cutVal = validateGeometry(oc, cutValid, scope, {
          expectedKind: 'MULTI_SOLID',
          operation: 'CUT',
        });

        // 6. CUT 無交集：保留原目標 4000 + pad_keep 1000 = 5000，不誤刪目標
        const cutDisjoint = scope.track(
          executeMultiBodyBooleanFeature(
            oc,
            makeBoolFeat('bool_cut_miss', 'CUT', 'pad_a', 'pad_disjoint'),
            currentWithDisjoint,
            [],
            getShape,
            getFeatureTool,
            scope
          )
        );
        const cutDisjointVal = validateGeometry(oc, cutDisjoint, scope, {
          expectedKind: 'MULTI_SOLID',
          operation: 'CUT',
        });

        logMetric('S1-5(d)-multibody-boolean-matrix', {
          commonValid: commonVal.valid,
          commonSolids: commonVal.solidCount,
          commonVol: commonVal.totalVolume,
          disjointCommonRejected,
          fuseValid: fuseVal.valid,
          fuseSolids: fuseVal.solidCount,
          fuseVol: fuseVal.totalVolume,
          zeroThickFuseRejected,
          cutValid: cutVal.valid,
          cutSolids: cutVal.solidCount,
          cutVol: cutVal.totalVolume,
          cutDisjointValid: cutDisjointVal.valid,
          cutDisjointSolids: cutDisjointVal.solidCount,
          cutDisjointVol: cutDisjointVal.totalVolume,
        });

        expect(commonVal.valid).toBe(true);
        expect(commonVal.solidCount).toBe(2);
        expect(Math.abs(commonVal.totalVolume - 3000)).toBeLessThan(0.05);
        expect(disjointCommonRejected).toBe(true);

        expect(fuseVal.valid).toBe(true);
        expect(fuseVal.solidCount).toBe(2);
        expect(Math.abs(fuseVal.totalVolume - 7000)).toBeLessThan(0.05);
        expect(zeroThickFuseRejected).toBe(true);

        expect(cutVal.valid).toBe(true);
        expect(cutVal.solidCount).toBe(2);
        expect(Math.abs(cutVal.totalVolume - 3000)).toBeLessThan(0.05);

        expect(cutDisjointVal.valid).toBe(true);
        expect(cutDisjointVal.solidCount).toBe(2);
        expect(Math.abs(cutDisjointVal.totalVolume - 5000)).toBeLessThan(0.05);
      } finally {
        solidRegistry.clearAll();
        scope.dispose();
      }
    });

    it('S1-5(e): 單實體全切空 POCKET 必遭拒絕保留原體；多實體未指定 scopeMode 之 HOLE 仍須走作用域隔離保護未碰實體', () => {
      const registry1 = new ShapeRegistry();
      const engine1 = new DAGEngine(registry1);
      const registry2 = new ShapeRegistry();
      const engine2 = new DAGEngine(registry2);
      const scope = new OCCTScope();
      try {
        // 1. 單實體全切空 POCKET：單體快速路徑禁止清空唯一實體
        const singleWipeDoc = makeDoc('doc-s1-5e-single-wipe', [
          makeRectSketch('sk_base', 0, 0, 10, 10),
          {
            id: 'pad_only',
            name: 'Pad Only',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_base',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: true,
          },
          makeRectSketch('sk_wipe', -5, -5, 15, 15),
          {
            id: 'pocket_single_wipe',
            name: 'Pocket Single Wipe',
            type: 'POCKET',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_wipe',
            depth: 20,
            isThroughAll: true,
            isReversed: false,
          },
        ]);
        engine1.recomputeDocument(singleWipeDoc, oc);
        const meta1 = engine1.getLastRecomputeMetadata()!;
        const cat1 = engine1.getSolidCatalog('body-1');
        const tip1Metric = inspectShape(oc, registry1.get(meta1.tipFeatureId ?? ''), scope);

        // 2. 多實體 + 未指定 scopeMode 之 HOLE：只鑽 pad_a，完整保護 pad_b
        const multiHoleDoc = makeDoc('doc-s1-5e-multi-hole', [
          makeRectSketch('sk_a', 0, 0, 20, 20),
          {
            id: 'pad_a',
            name: 'Pad A',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_a',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: true,
          },
          makeRectSketch('sk_b', 40, 0, 60, 20),
          {
            id: 'pad_b',
            name: 'Pad B',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_b',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: false,
          },
          {
            id: 'hole_a',
            name: 'Hole On Pad A',
            type: 'HOLE',
            isVisible: true,
            isSuppressed: false,
            placementPoints: [{ point: { x: 10, y: 10, z: 10 }, normal: { x: 0, y: 0, z: 1 } }],
            holeCutType: 'NONE',
            threadStandard: 'ISO_METRIC_COARSE',
            threadSize: 'M6',
            fitType: 'NORMAL',
            diameter: 6,
            depthType: 'THROUGH_ALL',
            depth: 10,
            drillPoint: 'FLAT',
            drillPointAngle: 118,
            threaded: false,
          },
        ]);
        engine2.recomputeDocument(multiHoleDoc, oc);
        const meta2 = engine2.getLastRecomputeMetadata()!;
        const cat2 = engine2.getSolidCatalog('body-1');
        const tip2Val = validateGeometry(oc, registry2.get('hole_a') ?? null, scope, {
          expectedKind: 'MULTI_SOLID',
          operation: 'CUT',
        });
        const expectedPadAVol = 4000 - Math.PI * 9 * 10;

        logMetric('S1-5(e)-single-wipe-and-multi-hole', {
          singleWipeStatus: meta1.featureStatuses?.['pocket_single_wipe'],
          singleWipeTip: meta1.tipFeatureId,
          singleWipeCatKeys: cat1.map((c) => c.solidKey),
          singleWipeTipVol: tip1Metric.volume,
          multiHoleStatus: meta2.featureStatuses?.['hole_a'],
          multiHoleKeys: cat2.map((c) => c.solidKey),
          padAVol: cat2.find((c) => c.solidKey === 'pad_a')?.volume ?? 0,
          expectedPadAVol,
          padBVol: cat2.find((c) => c.solidKey === 'pad_b')?.volume ?? 0,
          multiHoleValid: tip2Val.valid,
        });

        expect(meta1.featureStatuses?.['pocket_single_wipe']).toBe('FAILED');
        expect(meta1.tipFeatureId).toBe('pad_only');
        expect(cat1.map((c) => c.solidKey)).toEqual(['pad_only']);
        expect(Math.abs(tip1Metric.volume - 1000)).toBeLessThan(0.01);

        expect(meta2.featureStatuses?.['hole_a']).toBe('SUCCESS');
        expect(tip2Val.valid).toBe(true);
        expect(tip2Val.solidCount).toBe(2);
        expect(cat2.map((c) => c.solidKey)).toEqual(['pad_a', 'pad_b']);
        expect(Math.abs(cat2.find((c) => c.solidKey === 'pad_a')!.volume - expectedPadAVol)).toBeLessThan(0.5);
        expect(Math.abs(cat2.find((c) => c.solidKey === 'pad_b')!.volume - 4000)).toBeLessThan(0.01);
      } finally {
        scope.dispose();
        engine1.clearFingerprints();
        engine1.clearFeatureTools();
        registry1.clear();
        engine2.clearFingerprints();
        engine2.clearFeatureTools();
        registry2.clear();
      }
    });
  });

  // ===========================================================================
  // S1-6b: DAGEngine 延遲釋放交易接線與全狀態原子回滾驗證
  // ===========================================================================
  describe('S1-6b: DAGEngine 延遲釋放交易接線與全狀態原子回滾 (Full Transaction Rollback)', () => {
    it('S1-6b(a): 失敗後完整回滾 Shape/Tool/Solid/Evolution/Tip、維持無關 Body 獨立成功，修正重算與全新重建一致', () => {
      const registry = new ShapeRegistry();
      const engine = new DAGEngine(registry);
      const freshRegistry = new ShapeRegistry();
      const freshEngine = new DAGEngine(freshRegistry);
      const scope = new OCCTScope();

      try {
        const baseFeatures: FeatureNode[] = [
          makeRectSketch('sk_a', 0, 0, 10, 10),
          {
            id: 'pad_a',
            name: 'Pad A',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_a',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: true,
          },
          makeRectSketch('sk_b', 20, 0, 30, 10),
          {
            id: 'pad_b',
            name: 'Pad B',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_b',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
            mergeSolids: false,
          },
          makeRectSketch('sk_hole_a', 3, 3, 7, 7),
          {
            id: 'pocket_a',
            name: 'Pocket A',
            type: 'POCKET',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_hole_a',
            depth: 10,
            isThroughAll: true,
            isReversed: false,
            scopeMode: 'SELECTED_BODIES',
            targetSolidKeys: ['pad_a'],
          },
        ];

        // 步驟 1: 單 Body 建立基準狀態（含工具快取、演化歷史、指紋與雙實體）
        engine.recomputeDocument(makeDoc('doc-s1-6b-a', baseFeatures), oc);
        const healthyMeta = engine.getLastRecomputeMetadata()!;
        expect(healthyMeta.tipFeatureId).toBe('pocket_a');

        const prevTipShape = registry.get('pocket_a')!;
        const prevToolPadA = engine.getFeatureTool('pad_a');
        const prevToolPadB = engine.getFeatureTool('pad_b');
        const prevToolPocketA = engine.getFeatureTool('pocket_a');
        const prevCatalog = engine.getSolidCatalog('body-1');
        const prevEvoFeatureIds = engine.getLastEvolutionSteps().map((s) => s.featureId);

        expect(prevToolPadA).toBeDefined();
        expect(prevToolPadB).toBeDefined();
        expect(prevToolPocketA).toBeDefined();
        expect(prevCatalog.map((c) => c.solidKey)).toEqual(['pad_a', 'pad_b']);
        expect(Math.abs(prevCatalog[0].volume - 840)).toBeLessThan(0.01);
        expect(Math.abs(prevCatalog[1].volume - 1000)).toBeLessThan(0.01);

        // 步驟 2: 加入非法全切空 POCKET（單 Body），驗證演化歷史不殘留髒步驟、工具快取不殘留髒工具
        const failSingleDoc = makeDoc('doc-s1-6b-a', [
          ...baseFeatures,
          makeRectSketch('sk_wipe', -5, -5, 35, 15),
          {
            id: 'pocket_wipe',
            name: 'Pocket Wipe All',
            type: 'POCKET',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_wipe',
            depth: 20,
            isThroughAll: true,
            isReversed: false,
            scopeMode: 'ALL_BODIES',
          },
        ]);
        engine.recomputeDocument(failSingleDoc, oc);
        const failSingleMeta = engine.getLastRecomputeMetadata()!;
        const afterFailEvoIds = engine.getLastEvolutionSteps().map((s) => s.featureId);

        expect(failSingleMeta.featureStatuses?.['pocket_wipe']).toBe('FAILED');
        expect(failSingleMeta.tipFeatureId).toBe('pocket_a');
        expect(afterFailEvoIds).toEqual(prevEvoFeatureIds);
        expect(afterFailEvoIds).not.toContain('pocket_wipe');

        // 交易皆已妥善關閉
        expect(registry.isInTransaction()).toBe(false);
        expect(engine.featureToolRegistry.isInTransaction()).toBe(false);
        expect(engine.solidRegistry.isInTransaction()).toBe(false);
        expect(isInEvolutionTransaction()).toBe(false);

        // 上游形體指標存活且有效（絕未誤釋放）
        expect(registry.get('pocket_a')).toBe(prevTipShape);
        expect(isDeletableDeleted(prevTipShape)).toBe(false);
        const tipMetricAfterFail = inspectShape(oc, prevTipShape, scope);
        expect(tipMetricAfterFail.valid).toBe(true);
        expect(tipMetricAfterFail.solids).toBe(2);
        expect(Math.abs(tipMetricAfterFail.volume - 1840)).toBeLessThan(0.05);

        // 上游工具快取完整存活且未殘留失敗特徵髒工具
        expect(engine.getFeatureTool('pad_a')?.shape).toBe(prevToolPadA?.shape);
        expect(engine.getFeatureTool('pad_b')?.shape).toBe(prevToolPadB?.shape);
        expect(engine.getFeatureTool('pocket_a')?.shape).toBe(prevToolPocketA?.shape);
        expect(isDeletableDeleted(prevToolPadA?.shape)).toBe(false);
        expect(isDeletableDeleted(prevToolPadB?.shape)).toBe(false);
        expect(isDeletableDeleted(prevToolPocketA?.shape)).toBe(false);
        expect(engine.getFeatureTool('pocket_wipe')).toBeUndefined();

        // 實體目錄與未選實體 100% 不變
        const afterFailCatalog = engine.getSolidCatalog('body-1');
        expect(afterFailCatalog.map((c) => c.solidKey)).toEqual(['pad_a', 'pad_b']);
        expect(Math.abs(afterFailCatalog[0].volume - 840)).toBeLessThan(0.01);
        expect(Math.abs(afterFailCatalog[1].volume - 1000)).toBeLessThan(0.01);

        // 步驟 3: 同文件內加入第二個無關 Body，驗證 body-1 失敗絕不污染 body-2
        const multiBodyFailDoc: DocumentTree = {
          ...failSingleDoc,
          bodies: [
            failSingleDoc.bodies[0],
            {
              id: 'body-2',
              name: 'Independent Body',
              placement: {
                position: { x: 0, y: 0, z: 0 },
                rotation: { x: 0, y: 0, z: 0, w: 1 },
              },
              tipFeatureId: null,
              features: [
                makeRectSketch('sk_other', 100, 0, 115, 15),
                {
                  id: 'pad_other',
                  name: 'Pad Other',
                  type: 'PAD',
                  isVisible: true,
                  isSuppressed: false,
                  sketchId: 'sk_other',
                  depth: 10,
                  isSymmetric: false,
                  isReversed: false,
                  mergeSolids: true,
                },
              ],
            },
          ],
        };
        const multiPayloads = engine.recomputeDocument(multiBodyFailDoc, oc);
        const multiMeta = engine.getLastRecomputeMetadata()!;
        expect(multiMeta.featureStatuses?.['pocket_wipe']).toBe('FAILED');
        expect(multiMeta.featureStatuses?.['pad_other']).toBe('SUCCESS');
        expect(multiMeta.bodyTips?.['body-1']).toBe('pocket_a');
        expect(multiMeta.bodyTips?.['body-2']).toBe('pad_other');
        expect(multiPayloads.some((p) => p.featureId === 'pocket_a')).toBe(true);
        expect(multiPayloads.some((p) => p.featureId === 'pad_other')).toBe(true);
        const body2Catalog = engine.getSolidCatalog('body-2');
        expect(body2Catalog).toHaveLength(1);
        expect(Math.abs(body2Catalog[0].volume - 2250)).toBeLessThan(0.01);

        // 步驟 4: 修正失敗特徵為合法切孔並重算，驗證與全新 DAGEngine 完全一致
        const fixedFeatures: FeatureNode[] = [
          ...baseFeatures,
          makeRectSketch('sk_wipe', 24, 4, 26, 6),
          {
            id: 'pocket_wipe',
            name: 'Pocket Fixed',
            type: 'POCKET',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk_wipe',
            depth: 20,
            isThroughAll: true,
            isReversed: false,
            scopeMode: 'ALL_BODIES',
          },
        ];
        engine.recomputeDocument(makeDoc('doc-s1-6b-a', fixedFeatures), oc);
        const fixedMeta = engine.getLastRecomputeMetadata()!;
        const fixedMetric = inspectShape(oc, registry.get('pocket_wipe'), scope);
        const fixedCatalog = engine.getSolidCatalog('body-1');

        freshEngine.recomputeDocument(makeDoc('doc-s1-6b-a-fresh', fixedFeatures), oc);
        const freshMetric = inspectShape(oc, freshRegistry.get('pocket_wipe'), scope);
        const freshCatalog = freshEngine.getSolidCatalog('body-1');

        logMetric('S1-6b(a)-dag-full-tx-rollback', {
          failTip: failSingleMeta.tipFeatureId,
          afterFailEvoIds,
          body2Vol: body2Catalog[0].volume,
          fixedMetric,
          freshMetric,
          fixedKeys: fixedCatalog.map((c) => c.solidKey),
        });

        expect(fixedMeta.featureStatuses?.['pocket_wipe']).toBe('SUCCESS');
        expect(fixedMetric.valid).toBe(true);
        expect(fixedMetric.solids).toBe(freshMetric.solids);
        expect(fixedMetric.faces).toBe(freshMetric.faces);
        expect(Math.abs(fixedMetric.volume - freshMetric.volume)).toBeLessThan(0.01);
        expect(fixedCatalog.map((c) => c.solidKey)).toEqual(freshCatalog.map((c) => c.solidKey));
      } finally {
        scope.dispose();
        engine.clearFingerprints();
        engine.clearFeatureTools();
        registry.clear();
        freshEngine.clearFingerprints();
        freshEngine.clearFeatureTools();
        freshRegistry.clear();
      }
    });

    it('S1-6b(b): 連續失敗→修正重算 20 輪壓測：無重複釋放例外且 HEAPU8.byteLength 無膨脹', () => {
      const registry = new ShapeRegistry();
      const engine = new DAGEngine(registry);
      const scope = new OCCTScope();

      const baseFeatures: FeatureNode[] = [
        makeRectSketch('sk_a', 0, 0, 20, 20),
        {
          id: 'pad_a',
          name: 'Pad A',
          type: 'PAD',
          isVisible: true,
          isSuppressed: false,
          sketchId: 'sk_a',
          depth: 10,
          isSymmetric: false,
          isReversed: false,
          mergeSolids: true,
        },
        makeRectSketch('sk_b', 30, 0, 50, 20),
        {
          id: 'pad_b',
          name: 'Pad B',
          type: 'PAD',
          isVisible: true,
          isSuppressed: false,
          sketchId: 'sk_b',
          depth: 10,
          isSymmetric: false,
          isReversed: false,
          mergeSolids: false,
        },
      ];

      const runFailFixCycle = (i: number): void => {
        const prevPocketTool = engine.getFeatureTool('pocket_cycle');
        // 1) 失敗輪：完全包覆雙實體切空
        engine.recomputeDocument(
          makeDoc('doc-s1-6b-stress', [
            ...baseFeatures,
            makeRectSketch('sk_cut', -5, -5, 55, 25),
            {
              id: 'pocket_cycle',
              name: 'Pocket Cycle Fail',
              type: 'POCKET',
              isVisible: true,
              isSuppressed: false,
              sketchId: 'sk_cut',
              depth: 20,
              isThroughAll: true,
              isReversed: false,
              scopeMode: 'ALL_BODIES',
            },
          ]),
          oc
        );
        const failMeta = engine.getLastRecomputeMetadata()!;
        expect(failMeta.featureStatuses?.['pocket_cycle']).toBe('FAILED');
        expect(failMeta.tipFeatureId).toBe('pad_b');
        expect(engine.getSolidCatalog('body-1')).toHaveLength(2);
        expect(engine.getFeatureTool('pocket_cycle')?.shape).toBe(prevPocketTool?.shape);
        if (prevPocketTool) {
          expect(isDeletableDeleted(prevPocketTool.shape)).toBe(false);
        }

        // 2) 修正輪：動態變動孔尺寸強制重算
        const half = 2 + (i % 4) * 0.5;
        engine.recomputeDocument(
          makeDoc('doc-s1-6b-stress', [
            ...baseFeatures,
            makeRectSketch('sk_cut', 10 - half, 10 - half, 10 + half, 10 + half),
            {
              id: 'pocket_cycle',
              name: 'Pocket Cycle Fix',
              type: 'POCKET',
              isVisible: true,
              isSuppressed: false,
              sketchId: 'sk_cut',
              depth: 20,
              isThroughAll: true,
              isReversed: false,
              scopeMode: 'ALL_BODIES',
            },
          ]),
          oc
        );
        const fixMeta = engine.getLastRecomputeMetadata()!;
        expect(fixMeta.featureStatuses?.['pocket_cycle']).toBe('SUCCESS');
        expect(fixMeta.tipFeatureId).toBe('pocket_cycle');
        expect(engine.getSolidCatalog('body-1')).toHaveLength(2);
      };

      try {
        // 暖機 3 輪
        for (let i = 0; i < 3; i++) {
          runFailFixCycle(i);
        }

        const heapBefore = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
        for (let i = 0; i < 20; i++) {
          runFailFixCycle(i);
        }
        const heapAfter = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;

        logMetric('S1-6b(b)-20-cycle-fail-fix-heap', {
          heapBefore,
          heapAfter,
          delta: heapAfter - heapBefore,
        });

        expect(heapAfter).toBe(heapBefore);
        expect(registry.isInTransaction()).toBe(false);
        expect(engine.featureToolRegistry.isInTransaction()).toBe(false);
        expect(engine.solidRegistry.isInTransaction()).toBe(false);
        expect(isInEvolutionTransaction()).toBe(false);
      } finally {
        scope.dispose();
        engine.clearFingerprints();
        engine.clearFeatureTools();
        registry.clear();
      }
    });
  });
});
