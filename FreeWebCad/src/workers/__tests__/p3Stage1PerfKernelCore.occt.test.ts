/**
 * P3 Stage 1 數學考卷：非破壞性批次布林引擎與全域尺度自適應解析法線細分核心
 * 執行：npm run test:occt -- src/workers/__tests__/p3Stage1PerfKernelCore.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import {
  tesselateShape,
  computeAdaptiveTessellationParams,
  findSubShapeRangeByPrimitive,
  cleanShapeTriangulation,
} from '../cad/operations/tesselate';
import {
  batchBooleanShapes,
  checkGluePrecondition,
  extractSolidsFromShape,
} from '../cad/operations/booleanOps';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type { TransferableMeshPayload } from '../../types/worker-rpc';

function measureVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  return Math.abs(props.Mass());
}

function isShapeValid(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): boolean {
  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return analyzer.IsValid_2();
}

function countFacesAndTriangulated(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { totalFaces: number; triangulatedFaces: number } {
  let totalFaces = 0;
  let triangulatedFaces = 0;
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const face = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())));
    const loc = scope.track(new oc.TopLoc_Location_1());
    const hTri = scope.track(oc.BRep_Tool.Triangulation(face, loc));
    totalFaces++;
    if (!hTri.IsNull()) {
      triangulatedFaces++;
    }
    exp.Next();
  }
  return { totalFaces, triangulatedFaces };
}

function computeMeshSurfaceArea(payload: TransferableMeshPayload): number {
  const pos = payload.facePositions;
  const idx = payload.faceIndices;
  let totalArea = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const i1 = idx[i] * 3;
    const i2 = idx[i + 1] * 3;
    const i3 = idx[i + 2] * 3;
    const ux = pos[i2] - pos[i1];
    const uy = pos[i2 + 1] - pos[i1 + 1];
    const uz = pos[i2 + 2] - pos[i1 + 2];
    const vx = pos[i3] - pos[i1];
    const vy = pos[i3 + 1] - pos[i1 + 1];
    const vz = pos[i3 + 2] - pos[i1 + 2];
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    totalArea += 0.5 * Math.hypot(cx, cy, cz);
  }
  return totalArea;
}

describe('P3 Stage 1 數學考卷：非破壞性批次布林與自適應解析法線細分核心', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  it('Q1：全域尺度自適應偏差（1 mm 微型件 vs 500 mm 大型件）與 PREVIEW/QUALITY 兩段畫質', () => {
    const scope = new OCCTScope();
    try {
      // 1A. 500 mm 半徑、1000 mm 高之大型圓柱（對角線 ≈ 1732 mm）
      const largeCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(500, 1000)).Shape();
      scope.track(largeCyl);

      const qParams = computeAdaptiveTessellationParams(oc, largeCyl, 'QUALITY', scope);
      const pParams = computeAdaptiveTessellationParams(oc, largeCyl, 'PREVIEW', scope);

      expect(qParams.isRelative).toBe(false);
      expect(qParams.inParallel).toBe(false);
      expect(pParams.isRelative).toBe(false);
      expect(pParams.inParallel).toBe(false);
      expect(qParams.diagonalLength).toBeGreaterThan(1500);
      expect(qParams.linearDeflection).toBeGreaterThan(1.0);
      expect(qParams.angularDeflection).toBeCloseTo(0.35, 3);
      expect(pParams.angularDeflection).toBeCloseTo(0.5, 3);
      expect(pParams.linearDeflection).toBeGreaterThan(qParams.linearDeflection);

      // 比較固定 0.1 mm 絕對偏差 vs QUALITY 自適應偏差 vs PREVIEW 自適應偏差（獨立拷貝避免舊網格殘留）
      const largeFixed = scope.track(new oc.BRepBuilderAPI_Copy_2!(largeCyl, true, false)).Shape();
      scope.track(largeFixed);
      const largeQuality = scope.track(new oc.BRepBuilderAPI_Copy_2!(largeCyl, true, false)).Shape();
      scope.track(largeQuality);
      const largePreview = scope.track(new oc.BRepBuilderAPI_Copy_2!(largeCyl, true, false)).Shape();
      scope.track(largePreview);

      const meshFixed = tesselateShape(oc, largeFixed, 'large-fixed', 0.1, 0.35);
      const meshQuality = tesselateShape(oc, largeQuality, 'large-quality', { quality: 'QUALITY' });
      const meshPreview = tesselateShape(oc, largePreview, 'large-preview', { quality: 'PREVIEW' });

      const triFixed = meshFixed.faceIndices.length / 3;
      const triQuality = meshQuality.faceIndices.length / 3;
      const triPreview = meshPreview.faceIndices.length / 3;

      expect(triFixed).toBeGreaterThan(triQuality * 3);
      expect(triPreview).toBeLessThan(triQuality);
      expect(meshQuality.tessellationMeta?.quality).toBe('QUALITY');
      expect(meshPreview.tessellationMeta?.quality).toBe('PREVIEW');

      // 1B. 1 mm 半徑、4 mm 高之微型圓柱：自適應偏差不可過粗，離散面積應精確逼近理論值
      const tinyCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(1, 4)).Shape();
      scope.track(tinyCyl);
      const tinyParams = computeAdaptiveTessellationParams(oc, tinyCyl, 'QUALITY', scope);
      expect(tinyParams.linearDeflection).toBeLessThanOrEqual(0.02);

      const tinyMesh = tesselateShape(oc, tinyCyl, 'tiny-quality', { quality: 'QUALITY' });
      const exactTinyArea = 2 * Math.PI * 1 * 1 + 2 * Math.PI * 1 * 4; // 10π ≈ 31.4159 mm²
      const measuredTinyArea = computeMeshSurfaceArea(tinyMesh);
      expect(Math.abs(measuredTinyArea - exactTinyArea) / exactTinyArea).toBeLessThan(0.015);
    } finally {
      scope.dispose();
    }
  });

  it('Q2：解析曲面光滑法線精確度、內孔 REVERSED、旋轉 90° 與鏡射 TopLoc_Location 不變量', () => {
    const scope = new OCCTScope();
    try {
      // 2A. 實心外圓柱 (R=10, H=20)：所有側面頂點法線須精確指向徑向單位向量 (x/R, y/R, 0)
      const cyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(10, 20)).Shape();
      scope.track(cyl);
      const cylMesh = tesselateShape(oc, cyl, 'outer-cyl', { quality: 'PREVIEW', useAnalyticalNormals: true });
      expect(cylMesh.tessellationMeta?.analyticalNormalFaces).toBeGreaterThanOrEqual(3);
      expect(cylMesh.tessellationMeta?.identityTransformFaces).toBeGreaterThanOrEqual(3);

      let sideVertexChecks = 0;
      for (let i = 0; i < cylMesh.facePositions.length; i += 3) {
        const x = cylMesh.facePositions[i];
        const y = cylMesh.facePositions[i + 1];
        const z = cylMesh.facePositions[i + 2];
        const nx = cylMesh.faceNormals[i];
        const ny = cylMesh.faceNormals[i + 1];
        const nz = cylMesh.faceNormals[i + 2];
        // 僅檢驗側面（法線 Z 分量接近 0，避免端蓋圓周頂點）
        if (Math.abs(nz) < 0.1 && z >= -0.01 && z <= 20.01) {
          const r = Math.hypot(x, y);
          const dot = (x / r) * nx + (y / r) * ny;
          expect(dot).toBeGreaterThan(0.9999);
          sideVertexChecks++;
        }
      }
      expect(sideVertexChecks).toBeGreaterThan(16);

      // 2B. 挖孔方塊內孔圓柱面 (TopAbs_REVERSED)：法線必須指向孔軸心 (20, 20)
      const base = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 20)).Shape();
      scope.track(base);
      const ax2 = scope.track(
        new oc.gp_Ax2_3(scope.track(new oc.gp_Pnt_3(20, 20, -2)), scope.track(new oc.gp_Dir_4(0, 0, 1)))
      );
      const holeTool = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(ax2, 6, 24)).Shape();
      scope.track(holeTool);
      const boredRes = batchBooleanShapes(oc, base, [holeTool], 'CUT', true, scope);
      scope.track(boredRes.shape);

      const boredMesh = tesselateShape(oc, boredRes.shape, 'bored-box', { quality: 'QUALITY' });
      let holeVertChecks = 0;
      for (let i = 0; i < boredMesh.facePositions.length; i += 3) {
        const x = boredMesh.facePositions[i];
        const y = boredMesh.facePositions[i + 1];
        const nx = boredMesh.faceNormals[i];
        const ny = boredMesh.faceNormals[i + 1];
        const nz = boredMesh.faceNormals[i + 2];
        const dx = x - 20;
        const dy = y - 20;
        const r = Math.hypot(dx, dy);
        if (Math.abs(r - 6) < 0.05 && Math.abs(nz) < 0.1) {
          const dot = (dx / r) * nx + (dy / r) * ny;
          expect(dot).toBeLessThan(-0.999);
          holeVertChecks++;
        }
      }
      expect(holeVertChecks).toBeGreaterThan(16);

      // 2C. 旋轉 90° 圓柱 (!loc.IsIdentity())：法線必須經 trsf 轉換後仍精確指向外徑向
      const rotTrsf = scope.track(new oc.gp_Trsf_1());
      const rotAxis = scope.track(
        new oc.gp_Ax1_2(scope.track(new oc.gp_Pnt_3(0, 0, 0)), scope.track(new oc.gp_Dir_4(0, 0, 1)))
      );
      rotTrsf.SetRotation_1(rotAxis, Math.PI / 2);
      const rotCyl = scope.track(new oc.BRepBuilderAPI_Transform_2(cyl, rotTrsf, false)).Shape();
      scope.track(rotCyl);
      const rotMesh = tesselateShape(oc, rotCyl, 'rot-cyl', { quality: 'QUALITY' });
      let rotChecks = 0;
      for (let i = 0; i < rotMesh.facePositions.length; i += 3) {
        const x = rotMesh.facePositions[i];
        const y = rotMesh.facePositions[i + 1];
        const nx = rotMesh.faceNormals[i];
        const ny = rotMesh.faceNormals[i + 1];
        const nz = rotMesh.faceNormals[i + 2];
        if (Math.abs(nz) < 0.1) {
          const r = Math.hypot(x, y);
          expect((x / r) * nx + (y / r) * ny).toBeGreaterThan(0.9999);
          rotChecks++;
        }
      }
      expect(rotChecks).toBeGreaterThan(16);

      // 2D. 鏡射立方體 (trsf.IsNegative() === true)：中心 (-10, 10, 10)，所有頂點法線朝外
      const box20 = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20)).Shape();
      scope.track(box20);
      const mirTrsf = scope.track(new oc.gp_Trsf_1());
      const mirAx2 = scope.track(
        new oc.gp_Ax2_3(scope.track(new oc.gp_Pnt_3(0, 0, 0)), scope.track(new oc.gp_Dir_4(1, 0, 0)))
      );
      mirTrsf.SetMirror_3!(mirAx2);
      const mirBox = scope.track(new oc.BRepBuilderAPI_Transform_2(box20, mirTrsf, false)).Shape();
      scope.track(mirBox);
      const mirMesh = tesselateShape(oc, mirBox, 'mir-box', { quality: 'QUALITY' });
      for (let i = 0; i < mirMesh.facePositions.length; i += 3) {
        const dx = mirMesh.facePositions[i] - -10;
        const dy = mirMesh.facePositions[i + 1] - 10;
        const dz = mirMesh.facePositions[i + 2] - 10;
        const dot = dx * mirMesh.faceNormals[i] + dy * mirMesh.faceNormals[i + 1] + dz * mirMesh.faceNormals[i + 2];
        expect(dot).toBeGreaterThan(0);
      }
    } finally {
      scope.dispose();
    }
  });

  it('Q3：faceRanges / edgeRanges 連續單調契約與 O(log F) 二分反查 1:1 等價性', () => {
    const scope = new OCCTScope();
    try {
      const base = scope.track(new oc.BRepPrimAPI_MakeBox_1(80, 40, 15)).Shape();
      scope.track(base);
      const tools: TopoDS_Shape[] = [];
      for (let i = 0; i < 3; i++) {
        const ax2 = scope.track(
          new oc.gp_Ax2_3(
            scope.track(new oc.gp_Pnt_3(16 + i * 24, 20, -2)),
            scope.track(new oc.gp_Dir_4(0, 0, 1))
          )
        );
        const c = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(ax2, 5, 20)).Shape();
        scope.track(c);
        tools.push(c);
      }
      const res = batchBooleanShapes(oc, base, tools, 'CUT', true, scope);
      scope.track(res.shape);

      const payload = tesselateShape(oc, res.shape, 'ranges-test', { quality: 'QUALITY' });
      expect(payload.faceRanges).toBeDefined();
      expect(payload.edgeRanges).toBeDefined();

      const fRanges = payload.faceRanges!;
      const eRanges = payload.edgeRanges!;
      expect(fRanges.length).toBeGreaterThanOrEqual(9); // 6 外面 + 3 圓孔內壁
      expect(eRanges.length).toBeGreaterThanOrEqual(18);

      // 驗證 faceRanges 嚴格連續無間隙且 1:1 等價於 faceIdMap
      let expectedFirst = 0;
      for (const r of fRanges) {
        expect(r.first).toBe(expectedFirst);
        expect(r.count).toBeGreaterThan(0);
        expectedFirst += r.count;
      }
      expect(expectedFirst).toBe(payload.faceIdMap.length);

      for (let t = 0; t < payload.faceIdMap.length; t++) {
        const hit = findSubShapeRangeByPrimitive(fRanges, t);
        expect(hit).not.toBeNull();
        expect(hit!.id).toBe(payload.faceIdMap[t]);
      }
      expect(findSubShapeRangeByPrimitive(fRanges, -1)).toBeNull();
      expect(findSubShapeRangeByPrimitive(fRanges, payload.faceIdMap.length)).toBeNull();

      // 驗證 edgeRanges 嚴格連續無間隙且 1:1 等價於 edgeIdMap
      let expectedEdgeFirst = 0;
      for (const r of eRanges) {
        expect(r.first).toBe(expectedEdgeFirst);
        expect(r.count).toBeGreaterThan(0);
        expectedEdgeFirst += r.count;
      }
      expect(expectedEdgeFirst).toBe(payload.edgeIdMap.length);

      for (let s = 0; s < payload.edgeIdMap.length; s++) {
        const hit = findSubShapeRangeByPrimitive(eRanges, s);
        expect(hit).not.toBeNull();
        expect(hit!.id).toBe(payload.edgeIdMap[s]);
      }
      expect(findSubShapeRangeByPrimitive(eRanges, -1)).toBeNull();
      expect(findSubShapeRangeByPrimitive(eRanges, payload.edgeIdMap.length)).toBeNull();
    } finally {
      scope.dispose();
    }
  });

  it('Q4：單次批次多工具布林 + SetNonDestructive(true) 增量網格複用 + 多實體無損隔離', () => {
    const scope = new OCCTScope();
    try {
      // 4A. 120x50x20 基座先網格化，再單次批次切除 6 貫穿圓孔 (R=4)
      const base = scope.track(new oc.BRepPrimAPI_MakeBox_1(120, 50, 20)).Shape();
      scope.track(base);
      scope.track(new oc.BRepMesh_IncrementalMesh_2(base, 0.1, false, 0.35, false));

      const holeTools: TopoDS_Shape[] = [];
      for (let i = 0; i < 6; i++) {
        const ax2 = scope.track(
          new oc.gp_Ax2_3(
            scope.track(new oc.gp_Pnt_3(15 + i * 18, 25, -2)),
            scope.track(new oc.gp_Dir_4(0, 0, 1))
          )
        );
        const cyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(ax2, 4, 24)).Shape();
        scope.track(cyl);
        holeTools.push(cyl);
      }

      const cutBatch = batchBooleanShapes(oc, base, holeTools, 'CUT', false, scope, {
        nonDestructive: true,
        useBatch: true,
      });
      scope.track(cutBatch.shape);

      expect(cutBatch.usedBatchPath).toBe(true);
      expect(cutBatch.fellBackFromBatch).toBe(false);
      expect(isShapeValid(oc, cutBatch.shape, scope)).toBe(true);
      expect(extractSolidsFromShape(oc, cutBatch.shape, scope)).toHaveLength(1);

      const expectedCutVol = 120 * 50 * 20 - 6 * Math.PI * 16 * 20;
      const actualCutVol = measureVolume(oc, cutBatch.shape, scope);
      expect(Math.abs(actualCutVol - expectedCutVol) / expectedCutVol).toBeLessThan(1e-4);

      // 非破壞性驗證：上游 base 仍完整保有 6/6 面網格，且結果未改動之 4 個側面天然複用既有網格
      const baseTri = countFacesAndTriangulated(oc, base, scope);
      expect(baseTri.totalFaces).toBe(6);
      expect(baseTri.triangulatedFaces).toBe(6);

      const resPreMeshTri = countFacesAndTriangulated(oc, cutBatch.shape, scope);
      expect(resPreMeshTri.triangulatedFaces).toBeGreaterThanOrEqual(4);

      // 4B. 單次批次聯集 4 顆凸台 (12x20x10)
      const bossTools: TopoDS_Shape[] = [];
      for (let i = 0; i < 4; i++) {
        const b = scope
          .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(10 + i * 26, 15, 20)), 12, 20, 10))
          .Shape();
        scope.track(b);
        bossTools.push(b);
      }
      const fuseBatch = batchBooleanShapes(oc, base, bossTools, 'FUSE', true, scope, {
        nonDestructive: true,
        useBatch: true,
      });
      scope.track(fuseBatch.shape);
      expect(fuseBatch.usedBatchPath).toBe(true);
      expect(isShapeValid(oc, fuseBatch.shape, scope)).toBe(true);
      const expectedFuseVol = 120 * 50 * 20 + 4 * 12 * 20 * 10;
      expect(Math.abs(measureVolume(oc, fuseBatch.shape, scope) - expectedFuseVol)).toBeLessThan(1e-2);

      // 4C. 多實體獨立性：Body A (40³ at [0..40]) + Body B (30³ at [100..130])，僅切 Body A 中心圓孔
      const bodyA = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 40)).Shape();
      scope.track(bodyA);
      const bodyB = scope
        .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(100, 0, 0)), 30, 30, 30))
        .Shape();
      scope.track(bodyB);

      const ocCompound = oc as unknown as {
        BRep_Builder_1?: new () => ReturnType<() => InstanceType<NonNullable<OpenCascadeInstance['BRep_Builder']>>>;
        BRep_Builder?: new () => ReturnType<() => InstanceType<NonNullable<OpenCascadeInstance['BRep_Builder']>>>;
        TopoDS_Compound_1?: new () => ReturnType<() => InstanceType<NonNullable<OpenCascadeInstance['TopoDS_Compound']>>>;
        TopoDS_Compound?: new () => ReturnType<() => InstanceType<NonNullable<OpenCascadeInstance['TopoDS_Compound']>>>;
      };
      const BuilderCtor = ocCompound.BRep_Builder_1 ?? ocCompound.BRep_Builder!;
      const CompoundCtor = ocCompound.TopoDS_Compound_1 ?? ocCompound.TopoDS_Compound!;
      const builder = scope.track(new BuilderCtor());
      const compound = scope.track(new CompoundCtor());
      builder.MakeCompound(compound);
      builder.Add(compound, bodyA);
      builder.Add(compound, bodyB);

      const toolOnA = scope
        .track(
          new oc.BRepPrimAPI_MakeCylinder_3!(
            scope.track(
              new oc.gp_Ax2_3(scope.track(new oc.gp_Pnt_3(20, 20, -2)), scope.track(new oc.gp_Dir_4(0, 0, 1)))
            ),
            8,
            44
          )
        )
        .Shape();
      scope.track(toolOnA);

      const multiCut = batchBooleanShapes(oc, compound, [toolOnA], 'CUT', true, scope);
      scope.track(multiCut.shape);
      const outSolids = extractSolidsFromShape(oc, multiCut.shape, scope);
      expect(outSolids).toHaveLength(2);

      const solidMetrics = outSolids
        .map((s) => ({
          vol: measureVolume(oc, s, scope),
          faces: countFacesAndTriangulated(oc, s, scope).totalFaces,
        }))
        .sort((a, b) => a.vol - b.vol);

      // 較小實體為未受影響之 Body B：體積精確 27000 mm³、面數精確 6
      expect(Math.abs(solidMetrics[0].vol - 27000)).toBeLessThan(1e-6);
      expect(solidMetrics[0].faces).toBe(6);
      // 較大實體為已開孔之 Body A：體積精確 64000 - π*64*40
      const expectedBodyAVol = 64000 - Math.PI * 64 * 40;
      expect(Math.abs(solidMetrics[1].vol - expectedBodyAVol) / expectedBodyAVol).toBeLessThan(1e-4);
    } finally {
      scope.dispose();
    }
  });

  it('Q5：受保護 BOPAlgo_Glue 前置檢核＋實質穿透誤用自動安全回退', () => {
    const scope = new OCCTScope();
    try {
      // 5A. 合法共面貼合：下盒 [0..30]x[0..30]x[0..20] 與上盒 [5..25]x[5..25]x[20..35] 僅於 z=20 貼合
      const lowerBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(30, 30, 20)).Shape();
      scope.track(lowerBox);
      const touchingTopBox = scope
        .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(5, 5, 20)), 20, 20, 15))
        .Shape();
      scope.track(touchingTopBox);

      const preSafe = checkGluePrecondition(oc, lowerBox, [touchingTopBox], 'SHIFT', scope);
      expect(preSafe.safeToGlue).toBe(true);
      expect(preSafe.effectiveMode).toBe('SHIFT');
      expect(preSafe.reason).toBe('ALLOWED_SURFACE_CONTACT');

      const gluedFuse = batchBooleanShapes(oc, lowerBox, [touchingTopBox], 'FUSE', true, scope, {
        glueMode: 'SHIFT',
        guardGlue: true,
      });
      scope.track(gluedFuse.shape);
      expect(isShapeValid(oc, gluedFuse.shape, scope)).toBe(true);
      expect(Math.abs(measureVolume(oc, gluedFuse.shape, scope) - (30 * 30 * 20 + 20 * 20 * 15))).toBeLessThan(1e-2);

      // 5B. 危險穿透誤用：第二盒 [15..45]x[0..30]x[0..20] 與下盒有 15x30x20 = 9000 mm³ 實質重疊
      const overlappingBox = scope
        .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(15, 0, 0)), 30, 30, 20))
        .Shape();
      scope.track(overlappingBox);

      const preUnsafe = checkGluePrecondition(oc, lowerBox, [overlappingBox], 'FULL', scope);
      expect(preUnsafe.safeToGlue).toBe(false);
      expect(preUnsafe.effectiveMode).toBe('OFF');
      expect(preUnsafe.reason).toBe('REJECTED_INTERIOR_OVERLAP');
      expect(preUnsafe.overlapDepthMm).toBeCloseTo(15, 2);

      const guardedFuse = batchBooleanShapes(oc, lowerBox, [overlappingBox], 'FUSE', true, scope, {
        glueMode: 'FULL',
        guardGlue: true,
      });
      scope.track(guardedFuse.shape);
      expect(guardedFuse.glueApplied).toBe('OFF');
      expect(isShapeValid(oc, guardedFuse.shape, scope)).toBe(true);
      // 精確聯集體積 = 45 * 30 * 20 = 27000 mm³（絕不重複疊加或破體）
      expect(Math.abs(measureVolume(oc, guardedFuse.shape, scope) - 27000)).toBeLessThan(1e-2);
    } finally {
      scope.dispose();
    }
  });

  it('Q6：cleanShapeTriangulation 共享 TShape 安全防呆＋連續 50 輪 WASM Heap 零增長壓測', async () => {
    const freshOc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 6A. 共享 TShape 防護驗證
      const base = scope.track(new freshOc.BRepPrimAPI_MakeBox_1(60, 40, 20)).Shape();
      scope.track(base);
      scope.track(new freshOc.BRepMesh_IncrementalMesh_2(base, 0.1, false, 0.35, false));

      const hole = scope
        .track(
          new freshOc.BRepPrimAPI_MakeCylinder_3!(
            scope.track(
              new freshOc.gp_Ax2_3(
                scope.track(new freshOc.gp_Pnt_3(30, 20, -2)),
                scope.track(new freshOc.gp_Dir_4(0, 0, 1))
              )
            ),
            6,
            24
          )
        )
        .Shape();
      scope.track(hole);

      const cutRes = batchBooleanShapes(freshOc, base, [hole], 'CUT', false, scope, {
        nonDestructive: true,
      });
      scope.track(cutRes.shape);
      scope.track(new freshOc.BRepMesh_IncrementalMesh_2(cutRes.shape, 0.1, false, 0.35, false));

      // base 與活躍 cutRes 共享 4 個側面 TShape -> 必須安全略過清理，不可誤刪 cutRes 網格
      const blockedClean = cleanShapeTriangulation(freshOc, base, [cutRes.shape], scope);
      expect(blockedClean.cleaned).toBe(false);
      expect(blockedClean.skippedReason).toBe('SHARED_TSHAPE_WITH_PROTECTED');
      const activeAfterBlocked = countFacesAndTriangulated(freshOc, cutRes.shape, scope);
      expect(activeAfterBlocked.triangulatedFaces).toBe(activeAfterBlocked.totalFaces);

      // 獨立深拷貝無共享 TShape -> 應成功清理全數三角網格
      const orphanCopy = scope.track(new freshOc.BRepBuilderAPI_Copy_2!(base, true, true)).Shape();
      scope.track(orphanCopy);
      scope.track(new freshOc.BRepMesh_IncrementalMesh_2(orphanCopy, 0.1, false, 0.35, false));
      expect(countFacesAndTriangulated(freshOc, orphanCopy, scope).triangulatedFaces).toBe(6);

      const okClean = cleanShapeTriangulation(freshOc, orphanCopy, [cutRes.shape], scope);
      expect(okClean.cleaned).toBe(true);
      expect(countFacesAndTriangulated(freshOc, orphanCopy, scope).triangulatedFaces).toBe(0);
    } finally {
      scope.dispose();
    }

    // 6B. 連續 50 輪「批次多孔布林 + 交替畫質自適應細分 + 網格清理」WASM Heap 零增長壓測
    let heapAfterWarmup = 0;
    let heapAtEnd = 0;
    for (let round = 1; round <= 50; round++) {
      const iterScope = new OCCTScope();
      try {
        const b = iterScope.track(new freshOc.BRepPrimAPI_MakeBox_1(80, 30, 15)).Shape();
        iterScope.track(b);
        const h1 = iterScope
          .track(
            new freshOc.BRepPrimAPI_MakeCylinder_3!(
              iterScope.track(
                new freshOc.gp_Ax2_3(
                  iterScope.track(new freshOc.gp_Pnt_3(20, 15, -2)),
                  iterScope.track(new freshOc.gp_Dir_4(0, 0, 1))
                )
              ),
              4,
              19
            )
          )
          .Shape();
        iterScope.track(h1);
        const h2 = iterScope
          .track(
            new freshOc.BRepPrimAPI_MakeCylinder_3!(
              iterScope.track(
                new freshOc.gp_Ax2_3(
                  iterScope.track(new freshOc.gp_Pnt_3(60, 15, -2)),
                  iterScope.track(new freshOc.gp_Dir_4(0, 0, 1))
                )
              ),
              4,
              19
            )
          )
          .Shape();
        iterScope.track(h2);

        const res = batchBooleanShapes(freshOc, b, [h1, h2], 'CUT', true, iterScope);
        iterScope.track(res.shape);
        const quality = round % 2 === 0 ? 'QUALITY' : 'PREVIEW';
        const mesh = tesselateShape(freshOc, res.shape, `stress-${round}`, { quality });
        expect(mesh.faceRanges && mesh.faceRanges.length).toBeGreaterThanOrEqual(8);
        cleanShapeTriangulation(freshOc, res.shape, [], iterScope);
      } finally {
        iterScope.dispose();
      }

      const curHeap = (freshOc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
      if (round === 10) {
        heapAfterWarmup = curHeap;
      }
      if (round === 50) {
        heapAtEnd = curHeap;
      }
    }

    expect(heapAfterWarmup).toBeGreaterThan(0);
    expect(heapAtEnd - heapAfterWarmup).toBe(0);
  }, 60000);
});
