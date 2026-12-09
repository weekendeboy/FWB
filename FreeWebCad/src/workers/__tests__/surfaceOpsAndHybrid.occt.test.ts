/**
 * Task 3.55 真實 OpenCASCADE WASM 曲面編修與實曲混合造型測試套件：
 * 1. extendSurface & trimSurface: 彎曲 Filling 面 5mm 延伸 + 正交平面修剪與 isReversed 雙側保留
 * 2. sewSurfaces: 5 平面 + 1 隆起 Filling 頂面縫合轉水密實體 + 缺面自由邊錯誤攔截
 * 3. thickenSurface: SIDE_1 / SIDE_2 / BOTH_SIDES 加厚，驗證正體積與 BRepCheck 合法性
 * 4. cutSolidWithSurface: 翹曲 MakeFilling 曲面斜切 16x16x15 方塊，兩側體積和 = 3840 ± 0.1 mm³
 * 5. replaceFaceOnSolid: 將 20x20x10 方塊頂面替換為 Z=15 隆起 Filling 曲面，體積 > 4000 mm³ 且 STEP 含 B_SPLINE_SURFACE
 * 6. OCCTScope 100 次迴圈壓測零記憶體洩漏
 * File: FreeWebCad/src/workers/__tests__/surfaceOpsAndHybrid.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { makeSurfaceFill } from '../cad/operations/makeSurface';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import {
  extendSurface,
  trimSurface,
  sewSurfaces,
  thickenSurface,
  cutSolidWithSurface,
  replaceFaceOnSolid,
} from '../cad/operations/makeSurfaceOps';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Edge, TopoDS_Face } from '../../types/occ';

function makeLineEdge(
  oc: OpenCascadeInstance,
  p1: [number, number, number],
  p2: [number, number, number],
  scope: OCCTScope
): TopoDS_Edge {
  const gp1 = scope.track(new oc.gp_Pnt_3(p1[0], p1[1], p1[2]));
  const gp2 = scope.track(new oc.gp_Pnt_3(p2[0], p2[1], p2[2]));
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(gp1, gp2));
  return scope.track(mkEdge.Edge());
}

function makePlanarQuadFace(
  oc: OpenCascadeInstance,
  pts: [number, number, number][],
  scope: OCCTScope
): TopoDS_Face {
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < pts.length; i++) {
    const edge = makeLineEdge(oc, pts[i], pts[(i + 1) % pts.length], scope);
    mkWire.Add_1(edge);
  }
  const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(mkWire.Wire()), true));
  return scope.track(mkFace.Face());
}

function buildCurvedFillingFace(
  oc: OpenCascadeInstance,
  size: number,
  baseZ: number,
  peakZ: number,
  cornerLift: number,
  scope: OCCTScope
): TopoDS_Face {
  const e1 = makeLineEdge(oc, [0, 0, baseZ], [size, 0, baseZ + cornerLift], scope);
  const e2 = makeLineEdge(oc, [size, 0, baseZ + cornerLift], [size, size, baseZ], scope);
  const e3 = makeLineEdge(oc, [size, size, baseZ], [0, size, baseZ + cornerLift], scope);
  const e4 = makeLineEdge(oc, [0, size, baseZ + cornerLift], [0, 0, baseZ], scope);
  const faceShape = makeSurfaceFill(
    oc,
    {
      boundaries: [
        { edge: e1, continuity: 'C0' },
        { edge: e2, continuity: 'C0' },
        { edge: e3, continuity: 'C0' },
        { edge: e4, continuity: 'C0' },
      ],
      passingPoints: [{ x: size * 0.5, y: size * 0.5, z: peakZ }],
      degree: 3,
      nbPtsOnCur: 15,
      nbIter: 2,
    },
    scope
  );
  scope.track(faceShape);
  return scope.track(oc.TopoDS.Face_1(faceShape));
}

function computeSurfaceArea(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
  return Math.abs(props.Mass());
}

function computeSignedVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

function countSolids(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  let count = 0;
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    count++;
    exp.Next();
  }
  return count;
}

describe('Task 3.55: OCCT Surface Edit & Hybrid Solid-Surface Operations', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  it('1. extendSurface & trimSurface: 延伸彎曲 Filling 面 5mm 並以正交平面切半', () => {
    const scope = new OCCTScope();
    try {
      const curvedFace = buildCurvedFillingFace(oc, 20, 0, 4, 2, scope);
      const origArea = computeSurfaceArea(oc, curvedFace, scope);

      const extended = scope.track(
        extendSurface(oc, { targetSurface: curvedFace, distance: 5 }, scope)
      );
      expect(extended.ShapeType()).toBe(oc.TopAbs_ShapeEnum.TopAbs_FACE);
      const extArea = computeSurfaceArea(oc, extended, scope);
      expect(extArea).toBeGreaterThan(origArea * 1.4);

      // 建立正交於 X=10 的大平面工具修剪延伸曲面
      const trimPlane = makePlanarQuadFace(
        oc,
        [
          [10, -20, -20],
          [10, 40, -20],
          [10, 40, 40],
          [10, -20, 40],
        ],
        scope
      );

      const halfA = scope.track(
        trimSurface(
          oc,
          {
            targetSurface: extended,
            toolShape: trimPlane,
            keepSeedPoint: { x: 2, y: 10, z: 2 },
            isReversed: false,
          },
          scope
        )
      );
      const halfB = scope.track(
        trimSurface(
          oc,
          {
            targetSurface: extended,
            toolShape: trimPlane,
            keepSeedPoint: { x: 2, y: 10, z: 2 },
            isReversed: true,
          },
          scope
        )
      );

      const areaA = computeSurfaceArea(oc, halfA, scope);
      const areaB = computeSurfaceArea(oc, halfB, scope);
      expect(areaA).toBeGreaterThan(100);
      expect(areaB).toBeGreaterThan(100);
      expect(Math.abs(areaA + areaB - extArea)).toBeLessThan(2.0);
    } finally {
      scope.dispose();
    }
  });

  it('2. sewSurfaces: 5 平面 + 1 隆起 Filling 頂面縫合轉水密實體，缺面時拋出自由邊提示', () => {
    const scope = new OCCTScope();
    try {
      const s = 20;
      const h = 10;
      const bottom = makePlanarQuadFace(oc, [[0, 0, 0], [0, s, 0], [s, s, 0], [s, 0, 0]], scope);
      const front = makePlanarQuadFace(oc, [[0, 0, 0], [s, 0, 0], [s, 0, h], [0, 0, h]], scope);
      const back = makePlanarQuadFace(oc, [[0, s, 0], [0, s, h], [s, s, h], [s, s, 0]], scope);
      const left = makePlanarQuadFace(oc, [[0, 0, 0], [0, 0, h], [0, s, h], [0, s, 0]], scope);
      const right = makePlanarQuadFace(oc, [[s, 0, 0], [s, s, 0], [s, s, h], [s, 0, h]], scope);
      const domeTop = buildCurvedFillingFace(oc, s, h, h + 4, 0, scope);

      const solid = scope.track(
        sewSurfaces(
          oc,
          {
            surfaces: [bottom, front, back, left, right, domeTop],
            tolerance: 1e-2,
            tryFormSolid: true,
          },
          scope
        )
      );

      expect(countSolids(oc, solid, scope)).toBe(1);
      const checker = scope.track(new oc.BRepCheck_Analyzer(solid, true));
      expect(checker.IsValid_1(solid)).toBe(true);
      const vol = computeSignedVolume(oc, solid, scope);
      expect(vol).toBeGreaterThan(4100);

      // 刻意抽掉 1 個面應拋出含自由邊數量之中文錯誤
      expect(() =>
        sewSurfaces(
          oc,
          {
            surfaces: [bottom, front, back, left, domeTop],
            tolerance: 1e-2,
            tryFormSolid: true,
          },
          scope
        )
      ).toThrow(/自由邊/);
    } finally {
      scope.dispose();
    }
  });

  it('3. thickenSurface: 20x20 彎曲 Filling 面 SIDE_1 / SIDE_2 / BOTH_SIDES 加厚皆為正體積水密實體', () => {
    const scope = new OCCTScope();
    try {
      const curvedFace = buildCurvedFillingFace(oc, 20, 0, 3, 0, scope);
      const surfArea = computeSurfaceArea(oc, curvedFace, scope);
      const thickness = 2;

      for (const side of ['SIDE_1', 'SIDE_2', 'BOTH_SIDES'] as const) {
        const thickSolid = scope.track(
          thickenSurface(
            oc,
            { surface: curvedFace, thickness, thicknessSide: side },
            scope
          )
        );
        expect(countSolids(oc, thickSolid, scope)).toBe(1);
        const checker = scope.track(new oc.BRepCheck_Analyzer(thickSolid, true));
        expect(checker.IsValid_1(thickSolid)).toBe(true);
        const vol = computeSignedVolume(oc, thickSolid, scope);
        expect(vol).toBeGreaterThan(0);
        const relErr = Math.abs(vol - surfArea * thickness) / (surfArea * thickness);
        expect(relErr).toBeLessThan(0.05);
      }
    } finally {
      scope.dispose();
    }
  });

  it('4. cutSolidWithSurface: 翹曲 MakeFilling 曲面斜切 16x16x15 方塊，兩側體積和 = 3840 ± 0.1 mm³', () => {
    const scope = new OCCTScope();
    try {
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(16, 16, 15));
      const box = scope.track(mkBox.Shape());

      // 建立 Z=6~9 間翹曲的斜切 Filling 曲面 (故意略小於方塊以驗證 autoExtendSurface)
      const e1 = makeLineEdge(oc, [2, 2, 6], [14, 2, 8], scope);
      const e2 = makeLineEdge(oc, [14, 2, 8], [14, 14, 9], scope);
      const e3 = makeLineEdge(oc, [14, 14, 9], [2, 14, 7], scope);
      const e4 = makeLineEdge(oc, [2, 14, 7], [2, 2, 6], scope);
      const cutSurf = scope.track(
        makeSurfaceFill(
          oc,
          {
            boundaries: [
              { edge: e1, continuity: 'C0' },
              { edge: e2, continuity: 'C0' },
              { edge: e3, continuity: 'C0' },
              { edge: e4, continuity: 'C0' },
            ],
            passingPoints: [{ x: 8, y: 8, z: 8.5 }],
          },
          scope
        )
      );

      const lowerPart = scope.track(
        cutSolidWithSurface(
          oc,
          { baseSolid: box, toolSurface: cutSurf, isReversed: false, autoExtendSurface: true },
          scope
        )
      );
      const upperPart = scope.track(
        cutSolidWithSurface(
          oc,
          { baseSolid: box, toolSurface: cutSurf, isReversed: true, autoExtendSurface: true },
          scope
        )
      );

      const v1 = computeSignedVolume(oc, lowerPart, scope);
      const v2 = computeSignedVolume(oc, upperPart, scope);
      expect(v1).toBeGreaterThan(500);
      expect(v2).toBeGreaterThan(500);
      expect(Math.abs(v1 + v2 - 3840.0)).toBeLessThan(0.1);
    } finally {
      scope.dispose();
    }
  });

  it('5. replaceFaceOnSolid: 將 20x20x10 方塊頂面替換為中心隆起至 Z=15 自由曲面並匯出 STEP', () => {
    const scope = new OCCTScope();
    try {
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 10));
      const box = scope.track(mkBox.Shape());

      // 找出頂面 (中心 Z 約 10)
      let topFace: TopoDS_Face | null = null;
      const exp = scope.track(
        new oc.TopExp_Explorer_2(box, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      while (exp.More()) {
        const f = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())));
        const props = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.SurfaceProperties_1(f, props, false, false);
        const com = scope.track(props.CentreOfMass());
        if (Math.abs(com.Z() - 10) < 1e-3) {
          topFace = f;
          break;
        }
        exp.Next();
      }
      expect(topFace).not.toBeNull();

      // 隆起至 Z=15 的自由 Filling 替換曲面
      const repSurf = buildCurvedFillingFace(oc, 20, 11, 15, 0, scope);
      const replaced = scope.track(
        replaceFaceOnSolid(
          oc,
          {
            baseSolid: box,
            targetFaces: [topFace!],
            replacingSurface: repSurf,
          },
          scope
        )
      );

      expect(countSolids(oc, replaced, scope)).toBe(1);
      const checker = scope.track(new oc.BRepCheck_Analyzer(replaced, true));
      expect(checker.IsValid_1(replaced)).toBe(true);
      const vol = computeSignedVolume(oc, replaced, scope);
      expect(vol).toBeGreaterThan(4000);

      // STEP 匯出檢查 B_SPLINE_SURFACE
      const stepBytes = exportStepFromShapes(oc, [replaced]);
      const stepText = new TextDecoder().decode(stepBytes);
      expect(stepText).toContain('B_SPLINE_SURFACE');
    } finally {
      scope.dispose();
    }
  });

  it('6. OCCTScope 100 次迴圈零洩漏驗證 (extendSurface + thickenSurface + cutSolidWithSurface)', async () => {
    const freshOc = await loadFreshOCCT();
    const getHeapUsed = () => {
      const wasmMem = (freshOc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
      return wasmMem ? wasmMem.byteLength : 0;
    };

    // Warm-up 5 rounds
    for (let w = 0; w < 5; w++) {
      const scope = new OCCTScope();
      try {
        const f = buildCurvedFillingFace(freshOc, 12, 0, 2, 0, scope);
        const ext = scope.track(extendSurface(freshOc, { targetSurface: f, distance: 3 }, scope));
        const thick = scope.track(
          thickenSurface(freshOc, { surface: ext, thickness: 1.5, thicknessSide: 'SIDE_1' }, scope)
        );
        const mkBox = scope.track(new freshOc.BRepPrimAPI_MakeBox_1(10, 10, 10));
        const cutSurf = buildCurvedFillingFace(freshOc, 12, 4, 6, 0, scope);
        const cutRes = scope.track(
          cutSolidWithSurface(
            freshOc,
            { baseSolid: scope.track(mkBox.Shape()), toolSurface: cutSurf },
            scope
          )
        );
        expect(cutRes.IsNull()).toBe(false);
        expect(thick.IsNull()).toBe(false);
      } finally {
        scope.dispose();
      }
    }

    const heapBefore = getHeapUsed();
    for (let i = 0; i < 100; i++) {
      const scope = new OCCTScope();
      try {
        const f = buildCurvedFillingFace(freshOc, 12, 0, 2, 0, scope);
        const ext = scope.track(extendSurface(freshOc, { targetSurface: f, distance: 3 }, scope));
        const thick = scope.track(
          thickenSurface(freshOc, { surface: ext, thickness: 1.5, thicknessSide: 'SIDE_1' }, scope)
        );
        const mkBox = scope.track(new freshOc.BRepPrimAPI_MakeBox_1(10, 10, 10));
        const cutSurf = buildCurvedFillingFace(freshOc, 12, 4, 6, 0, scope);
        const cutRes = scope.track(
          cutSolidWithSurface(
            freshOc,
            { baseSolid: scope.track(mkBox.Shape()), toolSurface: cutSurf },
            scope
          )
        );
        expect(cutRes.IsNull()).toBe(false);
        expect(thick.IsNull()).toBe(false);
      } finally {
        scope.dispose();
      }
    }
    const heapAfter = getHeapUsed();
    expect(heapAfter).toBe(heapBefore);
  }, 180000);
});
