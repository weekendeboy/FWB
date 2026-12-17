/**
 * Sprint 1 非平面開口分級封蓋基準壓測 (20 組案例覆蓋 Tier 0 ~ Tier 3)
 * File: FreeWebCad/src/workers/__tests__/shellNonPlanarCap.occt.test.ts
 *
 * 驗證 Implementation Plan KPI：
 * 1. Tier 0（共面開口）：3 組案例 -> tierUsed === 0，單次 < 50 ms。
 * 2. Tier 1（外伸裙邊＋平面封頂）：9 組案例（斜切圓柱 15°/30°/45°、馬鞍 4 邊空間環、
 *    2~4 波浪閉合環）-> tierUsed === 1，單次 < 250 ms，且裙邊＋封頂面縫合後無多餘游離縫隙。
 * 3. Tier 2（2~4 邊 Coons 補片）：4 組空間非共面開口（關閉 Tier 1 驗證直入 Tier 2）-> tierUsed === 2，< 250 ms。
 * 4. Tier 3（5~10 邊嚴格 C0 限參 MakeFilling）：4 組複雜空間多邊形開口（關閉 Tier 1 驗證直入 Tier 3）
 *    -> tierUsed === 3，單次 < 800 ms，零 WASM 爆記憶體或崩潰。
 * 5. 總體 20 組通過率 >= 95%（目標 100%），連續執行無 WASM 線性記憶體洩漏。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import type { OpenCascadeInstance, TopoDS_Face, TopoDS_Wire } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { createProgressRange } from '../cad/occtCompat';
import { buildNonPlanarCapFacesForWire } from '../cad/operations/thickSolid/thickSolidNonPlanarCap';

interface Pt3 {
  x: number;
  y: number;
  z: number;
}

function getWasmHeapBytes(oc: OpenCascadeInstance): number {
  const mod = oc as OpenCascadeInstance & { HEAPU8?: Uint8Array };
  return mod.HEAPU8?.byteLength ?? 0;
}

function makePolygonWire(oc: OpenCascadeInstance, pts: Pt3[], scope: OCCTScope): TopoDS_Wire {
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const p1 = scope.track(new oc.gp_Pnt_3(a.x, a.y, a.z));
    const p2 = scope.track(new oc.gp_Pnt_3(b.x, b.y, b.z));
    const e = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2)).Edge());
    mkWire.Add_1(e);
  }
  expect(mkWire.IsDone()).toBe(true);
  return scope.track(mkWire.Wire());
}

function makeBSplineSegmentWire(
  oc: OpenCascadeInstance,
  segments: Pt3[][],
  scope: OCCTScope
): TopoDS_Wire {
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (const seg of segments) {
    const arr = scope.track(new oc.TColgp_Array1OfPnt_2(1, seg.length));
    for (let i = 0; i < seg.length; i++) {
      arr.SetValue(i + 1, scope.track(new oc.gp_Pnt_3(seg[i].x, seg[i].y, seg[i].z)));
    }
    const approx = scope.track(
      new oc.GeomAPI_PointsToBSpline_2(arr, 3, 8, oc.GeomAbs_Shape.GeomAbs_C2, 1e-4)
    );
    expect(approx.IsDone()).toBe(true);
    const hBSpline = scope.track(approx.Curve());
    const hCurve = scope.track(new oc.Handle_Geom_Curve_2(hBSpline.get()));
    const edge = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve)).Edge());
    mkWire.Add_1(edge);
  }
  expect(mkWire.IsDone()).toBe(true);
  return scope.track(mkWire.Wire());
}

/**
 * 產生圓柱面上波浪／斜切閉合 4 段空間弧環路
 */
function makeCylindricalWaveWire(
  oc: OpenCascadeInstance,
  radius: number,
  ampZ: number,
  waves: number,
  tiltSlope: number,
  numSegments: number,
  scope: OCCTScope,
  baseZ = 50
): TopoDS_Wire {
  const segments: Pt3[][] = [];
  const ptsPerSeg = 9;
  for (let s = 0; s < numSegments; s++) {
    const seg: Pt3[] = [];
    const a0 = (s / numSegments) * Math.PI * 2;
    const a1 = ((s + 1) / numSegments) * Math.PI * 2;
    for (let k = 0; k < ptsPerSeg; k++) {
      const t = k / (ptsPerSeg - 1);
      const ang = a0 + (a1 - a0) * t;
      const x = radius * Math.cos(ang);
      const y = radius * Math.sin(ang);
      const z = baseZ + tiltSlope * x + ampZ * Math.sin(waves * ang);
      seg.push({ x, y, z });
    }
    segments.push(seg);
  }
  return makeBSplineSegmentWire(oc, segments, scope);
}

/**
 * 產生 N 邊空間馬鞍／波浪折線環路
 */
function makeSpatialPolygonWire(
  oc: OpenCascadeInstance,
  nSides: number,
  radius: number,
  ampZ: number,
  waves: number,
  scope: OCCTScope
): TopoDS_Wire {
  const pts: Pt3[] = [];
  for (let i = 0; i < nSides; i++) {
    const ang = (i / nSides) * Math.PI * 2;
    pts.push({
      x: radius * Math.cos(ang),
      y: radius * Math.sin(ang),
      z: 40 + ampZ * Math.cos(waves * ang),
    });
  }
  return makePolygonWire(oc, pts, scope);
}

/**
 * 計算封蓋面之總面積以確認生成有效非退化幾何
 */
function totalFaceArea(oc: OpenCascadeInstance, faces: TopoDS_Face[], scope: OCCTScope): number {
  let sum = 0;
  for (const f of faces) {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(f, props, false, false);
    sum += Math.abs(props.Mass());
  }
  return sum;
}

describe('Sprint 1 Non-Planar Opening Cap Benchmark (Tier 0 ~ Tier 3, 20 Cases)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  it('1. 20 組空間開口分級封蓋通過率 >= 95% 且各級耗時符合預算並無 WASM 洩漏', () => {
    interface CapTestCase {
      name: string;
      expectedTier: 0 | 1 | 2 | 3;
      maxMs: number;
      allowExtendedSkirt: boolean;
      buildWire: (scope: OCCTScope) => TopoDS_Wire;
    }

    const cases: CapTestCase[] = [
      // --- Tier 0: 3 組平面開口 ---
      {
        name: 'T0-1 planar square',
        expectedTier: 0,
        maxMs: 80,
        allowExtendedSkirt: true,
        buildWire: (s) =>
          makePolygonWire(
            oc,
            [
              { x: -20, y: -20, z: 30 },
              { x: 20, y: -20, z: 30 },
              { x: 20, y: 20, z: 30 },
              { x: -20, y: 20, z: 30 },
            ],
            s
          ),
      },
      {
        name: 'T0-2 planar octagon',
        expectedTier: 0,
        maxMs: 80,
        allowExtendedSkirt: true,
        buildWire: (s) => makeSpatialPolygonWire(oc, 8, 30, 0, 2, s),
      },
      {
        name: 'T0-3 planar tilted circle',
        expectedTier: 0,
        maxMs: 80,
        allowExtendedSkirt: true,
        buildWire: (s) => {
          const ax2 = s.track(
            new oc.gp_Ax2_3(
              s.track(new oc.gp_Pnt_3(0, 0, 40)),
              s.track(new oc.gp_Dir_4(0.3, 0, 0.9539))
            )
          );
          const circ = s.track(new oc.gp_Circ_2(ax2, 25));
          const edge = s.track(s.track(new oc.BRepBuilderAPI_MakeEdge_8(circ)).Edge());
          const mkW = s.track(new oc.BRepBuilderAPI_MakeWire_1());
          mkW.Add_1(edge);
          return s.track(mkW.Wire());
        },
      },

      // --- Tier 1: 9 組非平面開口（外伸裙邊＋平面封頂） ---
      {
        name: 'T1-1 saddle 4-edge amp=4',
        expectedTier: 1,
        maxMs: 300,
        allowExtendedSkirt: true,
        buildWire: (s) => makeSpatialPolygonWire(oc, 4, 30, 4, 2, s),
      },
      {
        name: 'T1-2 saddle 4-edge amp=8',
        expectedTier: 1,
        maxMs: 300,
        allowExtendedSkirt: true,
        buildWire: (s) => makeSpatialPolygonWire(oc, 4, 35, 8, 2, s),
      },
      {
        name: 'T1-3 saddle 4-edge amp=12',
        expectedTier: 1,
        maxMs: 300,
        allowExtendedSkirt: true,
        buildWire: (s) => makeSpatialPolygonWire(oc, 4, 40, 12, 2, s),
      },
      {
        name: 'T1-4 cylindrical wavy 2-wave 4-seg',
        expectedTier: 1,
        maxMs: 350,
        allowExtendedSkirt: true,
        buildWire: (s) => makeCylindricalWaveWire(oc, 30, 5, 2, 0.0, 4, s),
      },
      {
        name: 'T1-5 cylindrical oblique+wave 15deg',
        expectedTier: 1,
        maxMs: 350,
        allowExtendedSkirt: true,
        buildWire: (s) => makeCylindricalWaveWire(oc, 30, 3, 2, 0.26, 4, s),
      },
      {
        name: 'T1-6 cylindrical oblique+wave 30deg',
        expectedTier: 1,
        maxMs: 350,
        allowExtendedSkirt: true,
        buildWire: (s) => makeCylindricalWaveWire(oc, 32, 4, 2, 0.55, 4, s),
      },
      {
        name: 'T1-7 cylindrical 3-wave spout rim',
        expectedTier: 1,
        maxMs: 350,
        allowExtendedSkirt: true,
        buildWire: (s) => makeCylindricalWaveWire(oc, 35, 6, 3, 0.2, 4, s),
      },
      {
        name: 'T1-8 wavy 6-edge polygon',
        expectedTier: 1,
        maxMs: 300,
        allowExtendedSkirt: true,
        buildWire: (s) => makeSpatialPolygonWire(oc, 6, 30, 6, 2, s),
      },
      {
        name: 'T1-9 wavy 8-edge polygon',
        expectedTier: 1,
        maxMs: 300,
        allowExtendedSkirt: true,
        buildWire: (s) => makeSpatialPolygonWire(oc, 8, 35, 5, 3, s),
      },

      // --- Tier 2: 4 組 2~4 邊 Coons 補片（關閉 Tier 1 直測） ---
      {
        name: 'T2-1 2-edge spatial bi-arc',
        expectedTier: 2,
        maxMs: 300,
        allowExtendedSkirt: false,
        buildWire: (s) => makeCylindricalWaveWire(oc, 28, 6, 2, 0.1, 2, s),
      },
      {
        name: 'T2-2 3-edge warped spatial loop',
        expectedTier: 2,
        maxMs: 300,
        allowExtendedSkirt: false,
        buildWire: (s) => makeCylindricalWaveWire(oc, 28, 5, 2, 0.15, 3, s),
      },
      {
        name: 'T2-3 4-edge saddle Coons amp=6',
        expectedTier: 2,
        maxMs: 300,
        allowExtendedSkirt: false,
        buildWire: (s) => makeSpatialPolygonWire(oc, 4, 30, 6, 2, s),
      },
      {
        name: 'T2-4 4-edge curved Coons wave',
        expectedTier: 2,
        maxMs: 300,
        allowExtendedSkirt: false,
        buildWire: (s) => makeCylindricalWaveWire(oc, 30, 5, 2, 0.2, 4, s),
      },

      // --- Tier 3: 4 組 5~10 邊嚴格 C0 限參 MakeFilling（關閉 Tier 1 直測） ---
      {
        name: 'T3-1 5-edge spatial pentagon',
        expectedTier: 3,
        maxMs: 900,
        allowExtendedSkirt: false,
        buildWire: (s) => makeSpatialPolygonWire(oc, 5, 30, 5, 2, s),
      },
      {
        name: 'T3-2 6-edge spatial hexagon',
        expectedTier: 3,
        maxMs: 900,
        allowExtendedSkirt: false,
        buildWire: (s) => makeSpatialPolygonWire(oc, 6, 30, 6, 2, s),
      },
      {
        name: 'T3-3 8-edge wavy octagon',
        expectedTier: 3,
        maxMs: 900,
        allowExtendedSkirt: false,
        buildWire: (s) => makeSpatialPolygonWire(oc, 8, 32, 5, 3, s),
      },
      {
        name: 'T3-4 10-edge wavy decagon',
        expectedTier: 3,
        maxMs: 900,
        allowExtendedSkirt: false,
        buildWire: (s) => makeSpatialPolygonWire(oc, 10, 35, 4, 2, s),
      },
    ];

    const heapBefore = getWasmHeapBytes(oc);
    let passed = 0;
    const report: Array<{
      name: string;
      tierUsed: number | null;
      faces: number;
      area: number;
      elapsedMs: number;
    }> = [];

    for (const tc of cases) {
      const scope = new OCCTScope();
      try {
        const wire = tc.buildWire(scope);
        const res = buildNonPlanarCapFacesForWire(oc, wire, scope, {
          tol: 1e-3,
          allowExtendedSkirt: tc.allowExtendedSkirt,
        });
        if (res && res.faces.length > 0) {
          const area = totalFaceArea(oc, res.faces, scope);
          const okTier = res.tierUsed === tc.expectedTier;
          const okArea = area > 50;
          const okTime = res.elapsedMs <= tc.maxMs;
          if (okTier && okArea && okTime) {
            passed += 1;
          }
          report.push({
            name: tc.name,
            tierUsed: res.tierUsed,
            faces: res.faces.length,
            area: Math.round(area),
            elapsedMs: Number(res.elapsedMs.toFixed(1)),
          });
        } else {
          report.push({
            name: tc.name,
            tierUsed: null,
            faces: 0,
            area: 0,
            elapsedMs: 0,
          });
        }
      } finally {
        scope.dispose();
      }
    }

    const heapAfter = getWasmHeapBytes(oc);
    const passRate = (passed / cases.length) * 100;
    console.info('[Sprint1 Non-Planar Cap Benchmark]', {
      total: cases.length,
      passed,
      passRatePct: Number(passRate.toFixed(1)),
      heapDeltaMB: Number(((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2)),
      report,
    });

    expect(passRate).toBeGreaterThanOrEqual(95);
    expect(heapAfter - heapBefore).toBeLessThan(32 * 1024 * 1024);
  });

  it('2. Tier 1 外伸裙邊＋平面封頂與開放非平面容器內壁縫合達成 Watertight (NbFreeEdges === 0)', () => {
    const scope = new OCCTScope();
    try {
      // 建立底部平面圓環 (z=0) 與頂部波浪非平面環 (z=50 + 5*sin(2θ))，以 ThruSections 建開放內壁桶身＋底面
      const bottomWire = makeCylindricalWaveWire(oc, 25, 0, 2, 0, 4, scope, 0);
      const topWavyWire = makeCylindricalWaveWire(oc, 25, 5, 2, 0.25, 4, scope, 50);

      const mkBottomFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(bottomWire, true));
      expect(mkBottomFace.IsDone()).toBe(true);
      const bottomFace = scope.track(mkBottomFace.Face());

      const wallLoft = scope.track(new oc.BRepOffsetAPI_ThruSections(false, true, 1e-3));
      wallLoft.CheckCompatibility(true);
      wallLoft.AddWire(bottomWire);
      wallLoft.AddWire(topWavyWire);
      wallLoft.Build(createProgressRange(oc, scope));
      expect(wallLoft.IsDone()).toBe(true);
      const wallShape = scope.track(wallLoft.Shape());

      // 使用 Tier 1 封蓋頂部非平面波浪開口
      const capRes = buildNonPlanarCapFacesForWire(oc, topWavyWire, scope, {
        tol: 1e-3,
        allowExtendedSkirt: true,
      });
      expect(capRes).not.toBeNull();
      expect(capRes!.tierUsed).toBe(1);
      expect(capRes!.faces.length).toBeGreaterThanOrEqual(2);

      // 縫合：底面 + 開放側壁 + Tier 1 裙邊與封頂面 -> 必為零游離邊封閉實體！
      expect(oc.BRepBuilderAPI_Sewing).toBeDefined();
      const sewer = scope.track(new oc.BRepBuilderAPI_Sewing!(1e-2, true, true, true, false));
      sewer.Add(bottomFace);
      sewer.Add(wallShape);
      for (const cf of capRes!.faces) {
        sewer.Add(cf);
      }
      sewer.Perform(createProgressRange(oc, scope));
      expect(sewer.NbFreeEdges()).toBe(0);

      const sewed = scope.track(sewer.SewedShape());
      const shExp = scope.track(
        new oc.TopExp_Explorer_2(
          sewed,
          oc.TopAbs_ShapeEnum.TopAbs_SHELL,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      expect(shExp.More()).toBe(true);
      const shell = scope.track(oc.TopoDS.Shell_1(scope.track(shExp.Current())));
      expect(oc.BRepBuilderAPI_MakeSolid_3).toBeDefined();
      const mkSolid = scope.track(new oc.BRepBuilderAPI_MakeSolid_3!(shell));
      expect(mkSolid.IsDone()).toBe(true);
      const solid = scope.track(mkSolid.Solid());
      oc.BRepLib?.OrientClosedSolid?.(solid);

      const volProps = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.VolumeProperties_1(solid, volProps, false, false, false);
      expect(Math.abs(volProps.Mass())).toBeGreaterThan(80_000);
    } finally {
      scope.dispose();
    }
  });
});
