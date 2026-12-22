/**
 * Sprint 1 — 任務 S1-1：共用幾何驗證契約 `geometryValidation.ts` OCCT 單元與整合測試
 * File: FreeWebCad/src/workers/__tests__/geometryValidation.occt.test.ts
 * 執行指令: npx vitest run --config vitest.occt.config.ts src/workers/__tests__/geometryValidation.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { createBRepBuilder, createTopoDSCompound } from '../cad/occtCompat';
import {
  createConfiguredBooleanOp,
  cutShapes,
  fuseShapes,
} from '../cad/operations/booleanOps';
import {
  validateGeometry,
  validateSolidTopology,
  detectCrossSolidContact,
} from '../cad/operations/geometryValidation';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

function makeRawBopFuse(
  oc: OpenCascadeInstance,
  left: TopoDS_Shape,
  right: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  const mkFuse = createConfiguredBooleanOp(oc, 'FUSE', left, right, 'OFF', scope, {
    fillHistory: false,
    nonDestructive: true,
  });
  return scope.track(mkFuse.Shape());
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

function makeConeZ(
  oc: OpenCascadeInstance,
  cx: number,
  cy: number,
  z0: number,
  r1: number,
  r2: number,
  height: number,
  scope: OCCTScope
): TopoDS_Shape {
  const origin = scope.track(new oc.gp_Pnt_3(cx, cy, z0));
  const dir = scope.track(new oc.gp_Dir_4(0, 0, 1));
  const ax2 = scope.track(new oc.gp_Ax2_3(origin, dir));
  const mkCone = scope.track(new oc.BRepPrimAPI_MakeCone_3!(ax2, r1, r2, height));
  return scope.track(mkCone.Shape());
}

function makeRevolvedSphere(
  oc: OpenCascadeInstance,
  radius: number,
  scope: OCCTScope
): TopoDS_Shape {
  const pSouth = scope.track(new oc.gp_Pnt_3(0, 0, -radius));
  const pEquator = scope.track(new oc.gp_Pnt_3(radius, 0, 0));
  const pNorth = scope.track(new oc.gp_Pnt_3(0, 0, radius));

  const mkArc = scope.track(new oc.GC_MakeArcOfCircle_4(pSouth, pEquator, pNorth));
  const arcHandle = scope.track(mkArc.Value());
  const curveHandle = scope.track(new oc.Handle_Geom_Curve_2(arcHandle.get()));
  const eArc = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_24(curveHandle)).Edge());
  const eAxis = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(pNorth, pSouth)).Edge());

  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  mkWire.Add_1(eArc);
  mkWire.Add_1(eAxis);
  const wire = scope.track(mkWire.Wire());

  const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
  const semiDisk = scope.track(mkFace.Face());

  const origin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
  const dirZ = scope.track(new oc.gp_Dir_4(0, 0, 1));
  const ax1 = scope.track(new oc.gp_Ax1_2(origin, dirZ));
  const mkRevol = scope.track(new oc.BRepPrimAPI_MakeRevol_2(semiDisk, ax1, false));
  return scope.track(mkRevol.Shape());
}

function makeOpenPlanarRectFace(
  oc: OpenCascadeInstance,
  width: number,
  height: number,
  scope: OCCTScope
): TopoDS_Shape {
  const p0 = scope.track(new oc.gp_Pnt_3(0, 0, 0));
  const p1 = scope.track(new oc.gp_Pnt_3(width, 0, 0));
  const p2 = scope.track(new oc.gp_Pnt_3(width, height, 0));
  const p3 = scope.track(new oc.gp_Pnt_3(0, height, 0));

  const e0 = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p0, p1)).Edge());
  const e1 = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2)).Edge());
  const e2 = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p2, p3)).Edge());
  const e3 = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p3, p0)).Edge());

  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  mkWire.Add_1(e0);
  mkWire.Add_1(e1);
  mkWire.Add_1(e2);
  mkWire.Add_1(e3);
  const wire = scope.track(mkWire.Wire());

  const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
  return scope.track(mkFace.Face());
}

function makeEmptyCompound(oc: OpenCascadeInstance, scope: OCCTScope): TopoDS_Shape {
  const builder = scope.track(createBRepBuilder(oc));
  const comp = scope.track(createTopoDSCompound(oc));
  builder.MakeCompound(comp);
  return comp;
}

describe('Sprint 1 S1-1: Shared Geometry Validation Contract (geometryValidation.ts)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120_000);

  it('1. 合法單一方塊 → valid: true, openEdges: 0, nonManifoldEdges: 0, pinchVertices: 0', () => {
    const scope = new OCCTScope();
    try {
      const box = makeBox(oc, 0, 0, 0, 10, 20, 30, scope);
      const report = validateGeometry(oc, box, scope, { expectedKind: 'SOLID' });

      expect(report.valid).toBe(true);
      expect(report.reasons).toEqual([]);
      expect(report.brepValid).toBe(true);
      expect(report.solidCount).toBe(1);
      expect(report.faceCount).toBe(6);
      expect(Math.abs(report.totalVolume - 6000)).toBeLessThan(1e-3);
      expect(report.edgeSummary.openEdges).toBe(0);
      expect(report.edgeSummary.sameOrientationEdges).toBe(0);
      expect(report.edgeSummary.nonManifoldEdges).toBe(0);
      expect(report.edgeSummary.manifoldEdges).toBe(12);
      expect(report.vertexSummary.pinchVertices).toBe(0);
    } finally {
      scope.dispose();
    }
  });

  it('2. 合法圓柱體（含週期接縫邊 seam edge）→ valid: true, openEdges: 0, nonManifoldEdges: 0', () => {
    const scope = new OCCTScope();
    try {
      const cyl = makeCylinderZ(oc, 0, 0, 0, 10, 20, scope);
      const report = validateGeometry(oc, cyl, scope, { expectedKind: 'SOLID' });
      const expectedVol = Math.PI * 100 * 20;

      expect(report.valid).toBe(true);
      expect(report.reasons).toEqual([]);
      expect(report.solidCount).toBe(1);
      expect(report.faceCount).toBe(3);
      expect(Math.abs(report.totalVolume - expectedVol)).toBeLessThan(1e-2);
      expect(report.edgeSummary.seamEdgesDetected).toBeGreaterThanOrEqual(1);
      expect(report.edgeSummary.openEdges).toBe(0);
      expect(report.edgeSummary.sameOrientationEdges).toBe(0);
      expect(report.edgeSummary.nonManifoldEdges).toBe(0);
      expect(report.vertexSummary.pinchVertices).toBe(0);
    } finally {
      scope.dispose();
    }
  });

  it('3a. 合法尖頂圓錐（含極點退化邊與接縫邊）→ valid: true, openEdges: 0, nonManifoldEdges: 0', () => {
    const scope = new OCCTScope();
    try {
      const cone = makeConeZ(oc, 0, 0, 0, 10, 0, 20, scope);
      const report = validateGeometry(oc, cone, scope, { expectedKind: 'SOLID' });
      const expectedVol = (Math.PI * 100 * 20) / 3;

      expect(report.valid).toBe(true);
      expect(report.reasons).toEqual([]);
      expect(report.solidCount).toBe(1);
      expect(report.faceCount).toBe(2);
      expect(Math.abs(report.totalVolume - expectedVol)).toBeLessThan(1e-2);
      expect(report.edgeSummary.degeneratedEdgesSkipped).toBeGreaterThanOrEqual(1);
      expect(report.edgeSummary.seamEdgesDetected).toBeGreaterThanOrEqual(1);
      expect(report.edgeSummary.openEdges).toBe(0);
      expect(report.edgeSummary.nonManifoldEdges).toBe(0);
      expect(report.vertexSummary.pinchVertices).toBe(0);
    } finally {
      scope.dispose();
    }
  });

  it('3b. 合法旋轉球體（含南北極退化邊與經線接縫邊）→ valid: true, openEdges: 0, nonManifoldEdges: 0', () => {
    const scope = new OCCTScope();
    try {
      const sphere = makeRevolvedSphere(oc, 10, scope);
      const report = validateGeometry(oc, sphere, scope, { expectedKind: 'SOLID' });
      const expectedVol = (4 / 3) * Math.PI * 1000;

      expect(report.valid).toBe(true);
      expect(report.reasons).toEqual([]);
      expect(report.solidCount).toBe(1);
      expect(Math.abs(report.totalVolume - expectedVol)).toBeLessThan(0.05);
      expect(report.edgeSummary.degeneratedEdgesSkipped).toBeGreaterThanOrEqual(2);
      expect(report.edgeSummary.seamEdgesDetected).toBeGreaterThanOrEqual(1);
      expect(report.edgeSummary.openEdges).toBe(0);
      expect(report.edgeSummary.nonManifoldEdges).toBe(0);
      expect(report.vertexSummary.pinchVertices).toBe(0);
    } finally {
      scope.dispose();
    }
  });

  it('4a. 帶貫穿孔方塊 → valid: true, openEdges: 0, nonManifoldEdges: 0, pinchVertices: 0', () => {
    const scope = new OCCTScope();
    try {
      const plate = makeBox(oc, 0, 0, 0, 40, 40, 10, scope);
      const holeTool = makeCylinderZ(oc, 20, 20, -2, 5, 14, scope);
      const holed = scope.track(cutShapes(oc, plate, holeTool, scope));
      const expectedVol = 16000 - Math.PI * 25 * 10;

      const report = validateGeometry(oc, holed, scope, { expectedKind: 'SOLID' });

      expect(report.valid).toBe(true);
      expect(report.reasons).toEqual([]);
      expect(report.solidCount).toBe(1);
      expect(report.faceCount).toBe(7);
      expect(Math.abs(report.totalVolume - expectedVol)).toBeLessThan(0.05);
      expect(report.edgeSummary.openEdges).toBe(0);
      expect(report.edgeSummary.sameOrientationEdges).toBe(0);
      expect(report.edgeSummary.nonManifoldEdges).toBe(0);
      expect(report.vertexSummary.pinchVertices).toBe(0);
    } finally {
      scope.dispose();
    }
  });

  it('4b. 帶封閉內腔雙殼實體（外大盒減去內部小盒，shellCount === 2）→ valid: true, openEdges: 0, pinchVertices: 0', () => {
    const scope = new OCCTScope();
    try {
      const outer = makeBox(oc, 0, 0, 0, 20, 20, 20, scope);
      const inner = makeBox(oc, 5, 5, 5, 10, 10, 10, scope);
      const hollow = scope.track(cutShapes(oc, outer, inner, scope));

      const report = validateGeometry(oc, hollow, scope, {
        expectedKind: 'SOLID',
        allowMultipleShellsPerSolid: true,
      });

      expect(report.valid).toBe(true);
      expect(report.reasons).toEqual([]);
      expect(report.solidCount).toBe(1);
      expect(report.solids[0].shellCount).toBe(2);
      expect(report.faceCount).toBe(12);
      expect(Math.abs(report.totalVolume - 7000)).toBeLessThan(0.05);
      expect(report.edgeSummary.openEdges).toBe(0);
      expect(report.edgeSummary.sameOrientationEdges).toBe(0);
      expect(report.edgeSummary.nonManifoldEdges).toBe(0);
      expect(report.vertexSummary.pinchVertices).toBe(0);

      // 若意圖明確禁止多殼，應回報 MULTIPLE_SHELLS_NOT_ALLOWED
      const strictSingleShell = validateGeometry(oc, hollow, scope, {
        expectedKind: 'SOLID',
        allowMultipleShellsPerSolid: false,
      });
      expect(strictSingleShell.valid).toBe(false);
      expect(strictSingleShell.reasons).toContain('MULTIPLE_SHELLS_NOT_ALLOWED');
    } finally {
      scope.dispose();
    }
  });

  it('5. 獨立微實體 0.09 mm 立方體 (0.000729 mm³) → valid: true（絕不可誤殺）', () => {
    const scope = new OCCTScope();
    try {
      const microCube = makeBox(oc, 50, 0, 0, 0.09, 0.09, 0.09, scope);
      const report = validateGeometry(oc, microCube, scope, { expectedKind: 'SOLID' });

      expect(report.valid).toBe(true);
      expect(report.reasons).toEqual([]);
      expect(report.solidCount).toBe(1);
      expect(report.faceCount).toBe(6);
      expect(Math.abs(report.totalVolume - 0.000729)).toBeLessThan(1e-6);
      expect(report.edgeSummary.openEdges).toBe(0);
      expect(report.edgeSummary.nonManifoldEdges).toBe(0);
      expect(report.vertexSummary.pinchVertices).toBe(0);
    } finally {
      scope.dispose();
    }
  });

  it('6. B03(a) 兩圓柱外切 FUSE 結果 → valid: false，命中 CROSS_SOLID_SHARED_EDGE / NON_MANIFOLD_EDGE', () => {
    const scope = new OCCTScope();
    try {
      const cylA = makeCylinderZ(oc, 0, 0, 0, 10, 20, scope);
      const cylB = makeCylinderZ(oc, 20, 0, 0, 10, 20, scope);
      const fused = makeRawBopFuse(oc, cylA, cylB, scope);

      // 即便預期 MULTI_SOLID，跨實體零厚度切線共享仍必須被攔截
      const report = validateGeometry(oc, fused, scope, {
        expectedKind: 'MULTI_SOLID',
        operation: 'FUSE',
      });

      expect(report.valid).toBe(false);
      expect(report.solidCount).toBe(2);
      expect(report.crossSolidContact.sharedEdgesAcrossSolids).toBeGreaterThanOrEqual(1);
      expect(report.crossSolidContact.hasZeroThicknessContact).toBe(true);
      expect(report.reasons).toContain('CROSS_SOLID_SHARED_EDGE');
      expect(report.reasons).toContain('NON_MANIFOLD_EDGE');
    } finally {
      scope.dispose();
    }
  });

  it('7a. B03(b1) 兩方塊共點 FUSE 結果 → valid: false，命中 CROSS_SOLID_SHARED_VERTEX', () => {
    const scope = new OCCTScope();
    try {
      const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
      const boxB = makeBox(oc, 10, 10, 10, 10, 10, 10, scope);
      const fused = makeRawBopFuse(oc, boxA, boxB, scope);

      const report = validateGeometry(oc, fused, scope, {
        expectedKind: 'MULTI_SOLID',
        operation: 'FUSE',
      });

      expect(report.valid).toBe(false);
      expect(report.solidCount).toBe(2);
      expect(report.crossSolidContact.sharedVerticesAcrossSolids).toBeGreaterThanOrEqual(1);
      expect(report.crossSolidContact.hasZeroThicknessContact).toBe(true);
      expect(report.reasons).toContain('CROSS_SOLID_SHARED_VERTEX');
    } finally {
      scope.dispose();
    }
  });

  it('7b. 單實體內共點捏合假單體 (兩殼共享頂點裝入單一 Solid) → validateSolidTopology 命中 PINCH_VERTEX', () => {
    const scope = new OCCTScope();
    try {
      const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
      const boxB = makeBox(oc, 10, 10, 10, 10, 10, 10, scope);
      const fused = makeRawBopFuse(oc, boxA, boxB, scope);

      // 擷取兩方塊已共享 (10,10,10) 頂點之兩個殼層，強行組裝成單一 TopoDS_Solid 以驗證捏合頂點偵測器
      const mkSolid = scope.track(new oc.BRepBuilderAPI_MakeSolid_1!());
      const shExp = scope.track(
        new oc.TopExp_Explorer_2(
          fused,
          oc.TopAbs_ShapeEnum.TopAbs_SHELL,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      let addedShells = 0;
      while (shExp.More()) {
        const sh = scope.track(oc.TopoDS.Shell_1(scope.track(shExp.Current())));
        mkSolid.Add!(sh);
        addedShells++;
        shExp.Next();
      }
      expect(addedShells).toBe(2);
      const pinchSolid = scope.track(mkSolid.Solid());

      const solidReport = validateSolidTopology(oc, pinchSolid, scope);

      expect(solidReport.valid).toBe(false);
      expect(solidReport.vertexSummary.pinchVertices).toBe(1);
      expect(solidReport.reasons).toContain('PINCH_VERTEX');
    } finally {
      scope.dispose();
    }
  });

  it('8. B03(b2) 兩方塊共邊 FUSE 結果 → valid: false，命中 CROSS_SOLID_SHARED_EDGE / NON_MANIFOLD_EDGE', () => {
    const scope = new OCCTScope();
    try {
      const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
      const boxB = makeBox(oc, 10, 10, 0, 10, 10, 10, scope);
      const fused = makeRawBopFuse(oc, boxA, boxB, scope);

      const report = validateGeometry(oc, fused, scope, {
        expectedKind: 'MULTI_SOLID',
        operation: 'FUSE',
      });

      expect(report.valid).toBe(false);
      expect(report.solidCount).toBe(2);
      expect(report.crossSolidContact.sharedEdgesAcrossSolids).toBeGreaterThanOrEqual(1);
      expect(report.crossSolidContact.sharedVerticesAcrossSolids).toBeGreaterThanOrEqual(2);
      expect(report.reasons).toContain('CROSS_SOLID_SHARED_EDGE');
      expect(report.reasons).toContain('NON_MANIFOLD_EDGE');
    } finally {
      scope.dispose();
    }
  });

  it('9. B03(c) 兩方塊整面相貼 FUSE 結果 → valid: true, solidCount: 1, faceCount: 6, |vol - 2000| < 0.01', () => {
    const scope = new OCCTScope();
    try {
      const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
      const boxB = makeBox(oc, 10, 0, 0, 10, 10, 10, scope);
      const fused = scope.track(fuseShapes(oc, boxA, boxB, scope));

      const report = validateGeometry(oc, fused, scope, {
        expectedKind: 'SOLID',
        operation: 'FUSE',
      });

      expect(report.valid).toBe(true);
      expect(report.reasons).toEqual([]);
      expect(report.solidCount).toBe(1);
      expect(report.faceCount).toBe(6);
      expect(Math.abs(report.totalVolume - 2000)).toBeLessThan(0.01);
      expect(report.edgeSummary.openEdges).toBe(0);
      expect(report.edgeSummary.nonManifoldEdges).toBe(0);
      expect(report.vertexSummary.pinchVertices).toBe(0);
    } finally {
      scope.dispose();
    }
  });

  it('10. 單張開放平面在 SURFACE 下 valid: true，在 SOLID 下 valid: false (UNEXPECTED_SOLID_COUNT + OPEN_EDGE)', () => {
    const scope = new OCCTScope();
    try {
      const openFace = makeOpenPlanarRectFace(oc, 20, 10, scope);

      const surfaceReport = validateGeometry(oc, openFace, scope, { expectedKind: 'SURFACE' });
      expect(surfaceReport.valid).toBe(true);
      expect(surfaceReport.reasons).toEqual([]);
      expect(surfaceReport.faceCount).toBe(1);
      expect(surfaceReport.edgeSummary.openEdges).toBe(4);
      expect(surfaceReport.edgeSummary.nonManifoldEdges).toBe(0);

      const solidReport = validateGeometry(oc, openFace, scope, { expectedKind: 'SOLID' });
      expect(solidReport.valid).toBe(false);
      expect(solidReport.reasons).toContain('UNEXPECTED_SOLID_COUNT');
      expect(solidReport.reasons).toContain('OPEN_EDGE');
    } finally {
      scope.dispose();
    }
  });

  it('11a. 空 Compound 與 Null Shape 在 allowEmpty: false 下 valid: false (NULL_OR_EMPTY)', () => {
    const scope = new OCCTScope();
    try {
      const emptyComp = makeEmptyCompound(oc, scope);

      const nullReport = validateGeometry(oc, null, scope, { allowEmpty: false });
      expect(nullReport.valid).toBe(false);
      expect(nullReport.isEmpty).toBe(true);
      expect(nullReport.reasons).toEqual(['NULL_OR_EMPTY']);

      const emptyReport = validateGeometry(oc, emptyComp, scope, { allowEmpty: false });
      expect(emptyReport.valid).toBe(false);
      expect(emptyReport.isEmpty).toBe(true);
      expect(emptyReport.reasons).toEqual(['NULL_OR_EMPTY']);
    } finally {
      scope.dispose();
    }
  });

  it('11b. 空 Compound 與 Null Shape 在 allowEmpty: true 下依意圖合法放行，或於顯式 expectedSolidCount >= 1 時報 UNEXPECTED_SOLID_COUNT', () => {
    const scope = new OCCTScope();
    try {
      const emptyComp = makeEmptyCompound(oc, scope);

      const legalTotalCutReport = validateGeometry(oc, emptyComp, scope, {
        expectedKind: 'SOLID',
        operation: 'CUT',
        allowEmpty: true,
      });
      expect(legalTotalCutReport.valid).toBe(true);
      expect(legalTotalCutReport.isEmpty).toBe(true);
      expect(legalTotalCutReport.reasons).toEqual([]);

      const nullAllowEmptyReport = validateGeometry(oc, null, scope, {
        expectedKind: 'ANY',
        allowEmpty: true,
      });
      expect(nullAllowEmptyReport.valid).toBe(true);
      expect(nullAllowEmptyReport.reasons).toEqual([]);

      // 若呼叫端同時要求 expectedSolidCount: 1，即使 allowEmpty: true 仍應檢查顯式數量意圖
      const countMismatchReport = validateGeometry(oc, emptyComp, scope, {
        expectedKind: 'SOLID',
        allowEmpty: true,
        expectedSolidCount: 1,
      });
      expect(countMismatchReport.valid).toBe(false);
      expect(countMismatchReport.reasons).toEqual(['UNEXPECTED_SOLID_COUNT']);
    } finally {
      scope.dispose();
    }
  });

  it('12. 兩個完全分離之方塊在 MULTI_SOLID 下 valid: true 且 detectCrossSolidContact 無零厚度接觸', () => {
    const scope = new OCCTScope();
    try {
      const boxA = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
      const boxB = makeBox(oc, 30, 0, 0, 10, 10, 10, scope);
      const fused = scope.track(fuseShapes(oc, boxA, boxB, scope));

      const cross = detectCrossSolidContact(oc, [boxA, boxB], scope);
      expect(cross.checked).toBe(true);
      expect(cross.sharedEdgesAcrossSolids).toBe(0);
      expect(cross.sharedVerticesAcrossSolids).toBe(0);
      expect(cross.hasZeroThicknessContact).toBe(false);

      const report = validateGeometry(oc, fused, scope, {
        expectedKind: 'MULTI_SOLID',
        expectedSolidCount: 2,
      });
      expect(report.valid).toBe(true);
      expect(report.reasons).toEqual([]);
      expect(report.solidCount).toBe(2);
      expect(Math.abs(report.totalVolume - 2000)).toBeLessThan(0.01);
    } finally {
      scope.dispose();
    }
  });
});
