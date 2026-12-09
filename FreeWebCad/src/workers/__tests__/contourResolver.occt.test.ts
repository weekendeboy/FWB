import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import {
  resolveSketchContours2D,
  resolveContours,
} from '../cad/operations/contourResolver';
import { OCCTScope } from '../cad/OCCTScope';
import { SKETCH_PLANE_FRONT, createSketchPlane } from '../../utils/sketchPlaneMath';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Face } from '../../types/occ';
import type { SketchEntity } from '../../types/sketch';

/** 以 OCCT BRepGProp 解析計算 Face 精確曲面面積 (mm²) */
function measureExactFaceArea(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
    return props.Mass();
  } finally {
    scope.dispose();
  }
}

/** 以 OCCT BRepGProp 解析計算 Face 所有拓撲邊總長度 / 周長 (mm) */
function measureExactBoundaryLength(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(shape, props, false, false);
    return props.Mass();
  } finally {
    scope.dispose();
  }
}

/** 計算 TopoDS_Face 內的 TopoDS_Wire 總數 (外環 + 內孔) */
function countFaceWires(oc: OpenCascadeInstance, face: TopoDS_Face): number {
  const scope = new OCCTScope();
  try {
    const exp = scope.track(
      new oc.TopExp_Explorer_2(
        face,
        oc.TopAbs_ShapeEnum.TopAbs_WIRE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    let count = 0;
    while (exp.More()) {
      count++;
      exp.Next();
    }
    return count;
  } finally {
    scope.dispose();
  }
}

/** 驗證 TopoDS_Face 通過 BRepCheck_Analyzer 2-Manifold 校驗 */
function assertFaceValid(oc: OpenCascadeInstance, face: TopoDS_Face): void {
  const scope = new OCCTScope();
  try {
    expect(face.IsNull()).toBe(false);
    const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
    expect(analyzer.IsValid_1(face)).toBe(true);
  } finally {
    scope.dispose();
  }
}

function makeRectLines(
  prefix: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SketchEntity[] {
  return [
    { id: `${prefix}-b`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${prefix}-r`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${prefix}-t`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${prefix}-l`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

describe('P0 Stage 1 數學考卷：ContourResolver 共用草圖輪廓解析與 selectedContours', () => {
  it('考題 1：單一矩形與單一圓形之精確面積與邊界周長', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 1A. 100 x 50 矩形 + 一條應被忽略的建構對角線
      const rectEntities: SketchEntity[] = [
        ...makeRectLines('rect', 0, 0, 100, 50),
        { id: 'const-diag', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 100, y: 50 }, isConstruction: true },
      ];
      const rectRes = resolveContours(oc, rectEntities, SKETCH_PLANE_FRONT, scope);
      expect(rectRes.regions).toHaveLength(1);
      expect(rectRes.faces).toHaveLength(1);
      assertFaceValid(oc, rectRes.faces[0]);
      expect(measureExactFaceArea(oc, rectRes.faces[0])).toBeCloseTo(5000, 3);
      expect(measureExactBoundaryLength(oc, rectRes.faces[0])).toBeCloseTo(300, 3);

      // 1B. R = 20 圓形
      const circleEntities: SketchEntity[] = [
        { id: 'c1', type: 'CIRCLE', center: { x: 10, y: -5 }, radius: 20, isConstruction: false },
      ];
      const circRes = resolveContours(oc, circleEntities, SKETCH_PLANE_FRONT, scope);
      expect(circRes.regions).toHaveLength(1);
      expect(circRes.faces).toHaveLength(1);
      assertFaceValid(oc, circRes.faces[0]);
      expect(measureExactFaceArea(oc, circRes.faces[0])).toBeCloseTo(Math.PI * 400, 2);
      expect(measureExactBoundaryLength(oc, circRes.faces[0])).toBeCloseTo(2 * Math.PI * 20, 2);
    } finally {
      scope.dispose();
    }
  });

  it('考題 2：共用草圖 T 型交點與內部橫線切分出 3 個子區，且 selectedContours 精準只取指定單塊', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 100x100 外框 [0,100]x[0,100]
      // 加一條水平中線 (0,50)-(100,50)（兩端為 T 型交點）
      // 加一條下半部垂直中線 (50,0)-(50,50)（兩端皆為 T 型交點）
      // 應解析出 3 個基本封閉區：
      //   上半區: [0,100]x[50,100], 面積 = 5000 mm², 周長 = 300 mm
      //   左下區: [0,50]x[0,50],   面積 = 2500 mm², 周長 = 200 mm
      //   右下區: [50,100]x[0,50], 面積 = 2500 mm², 周長 = 200 mm
      const entities: SketchEntity[] = [
        ...makeRectLines('box', 0, 0, 100, 100),
        { id: 'h-mid', type: 'LINE', start: { x: 0, y: 50 }, end: { x: 100, y: 50 }, isConstruction: false },
        { id: 'v-lower', type: 'LINE', start: { x: 50, y: 0 }, end: { x: 50, y: 50 }, isConstruction: false },
      ];

      const fullRes = resolveContours(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(fullRes.regions).toHaveLength(3);
      expect(fullRes.faces).toHaveLength(3);
      expect(fullRes.diagnostics.intersectionPoints.length).toBeGreaterThanOrEqual(4);

      const measuredAreas = fullRes.faces
        .map((f) => {
          assertFaceValid(oc, f);
          return measureExactFaceArea(oc, f);
        })
        .sort((a, b) => a - b);

      expect(measuredAreas[0]).toBeCloseTo(2500, 2);
      expect(measuredAreas[1]).toBeCloseTo(2500, 2);
      expect(measuredAreas[2]).toBeCloseTo(5000, 2);
      expect(measuredAreas.reduce((s, v) => s + v, 0)).toBeCloseTo(10000, 2);

      // 驗證 selectedContours：只選左下區（interiorPoint 落在 x<50, y<50）
      const bottomLeft = fullRes.regions.find(
        (r) => r.interiorPoint.x < 50 && r.interiorPoint.y < 50
      );
      expect(bottomLeft).toBeDefined();

      const singleScope = new OCCTScope();
      try {
        const pickedRes = resolveContours(oc, entities, SKETCH_PLANE_FRONT, singleScope, {
          selectedContourIds: [bottomLeft!.id],
        });
        expect(pickedRes.selectedRegions).toHaveLength(1);
        expect(pickedRes.faces).toHaveLength(1);
        assertFaceValid(oc, pickedRes.faces[0]);
        expect(measureExactFaceArea(oc, pickedRes.faces[0])).toBeCloseTo(2500, 2);
        expect(measureExactBoundaryLength(oc, pickedRes.faces[0])).toBeCloseTo(200, 2);
      } finally {
        singleScope.dispose();
      }
    } finally {
      scope.dispose();
    }
  });

  it('考題 3：交叉十字線（X 型穿插）切分出 4 塊等面積區域與精確周長', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 80x80 外框 + 兩條完整貫穿的十字線 (40,0)-(40,80) 與 (0,40)-(80,40)
      const entities: SketchEntity[] = [
        ...makeRectLines('grid', 0, 0, 80, 80),
        { id: 'cross-v', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 80 }, isConstruction: false },
        { id: 'cross-h', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 80, y: 40 }, isConstruction: false },
      ];

      const res = resolveContours(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(res.regions).toHaveLength(4);
      expect(res.faces).toHaveLength(4);

      for (const face of res.faces) {
        assertFaceValid(oc, face);
        expect(measureExactFaceArea(oc, face)).toBeCloseTo(1600, 2);
        expect(measureExactBoundaryLength(oc, face)).toBeCloseTo(160, 2);
      }
    } finally {
      scope.dispose();
    }
  });

  it('考題 4：外輪廓 + 多內孔 + 3 層 Bullseye 巢狀島嶼之區域分離與個別選取', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // Depth 0: 100x100 外框 [0,100]x[0,100]
      // Depth 1: 兩個圓孔：大孔 (50,50) R=30、小孔 (12,12) R=5
      // Depth 2: 位於大孔內之實心島嶼 [40,60]x[40,60] (20x20)
      const entities: SketchEntity[] = [
        ...makeRectLines('outer', 0, 0, 100, 100),
        { id: 'hole-big', type: 'CIRCLE', center: { x: 50, y: 50 }, radius: 30, isConstruction: false },
        { id: 'hole-small', type: 'CIRCLE', center: { x: 12, y: 12 }, radius: 5, isConstruction: false },
        ...makeRectLines('island', 40, 40, 60, 60),
      ];

      const res = resolveContours(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(res.regions).toHaveLength(2);
      expect(res.faces).toHaveLength(2);

      const outerRegion = res.regions.find((r) => r.depth === 0);
      const islandRegion = res.regions.find((r) => r.depth === 2);
      expect(outerRegion).toBeDefined();
      expect(islandRegion).toBeDefined();
      expect(outerRegion!.innerContours).toHaveLength(2);
      expect(islandRegion!.innerContours).toHaveLength(0);

      const expectedOuterArea = 100 * 100 - Math.PI * 30 * 30 - Math.PI * 5 * 5;
      const expectedIslandArea = 20 * 20;

      // 驗證僅選取外環區域（應含 3 個 Wire：1 外環 + 2 內孔）
      const outerScope = new OCCTScope();
      try {
        const onlyOuter = resolveContours(oc, entities, SKETCH_PLANE_FRONT, outerScope, {
          selectedContourIds: [outerRegion!.id],
        });
        expect(onlyOuter.faces).toHaveLength(1);
        assertFaceValid(oc, onlyOuter.faces[0]);
        expect(countFaceWires(oc, onlyOuter.faces[0])).toBe(3);
        expect(measureExactFaceArea(oc, onlyOuter.faces[0])).toBeCloseTo(expectedOuterArea, 1);
      } finally {
        outerScope.dispose();
      }

      // 驗證僅選取中央島嶼（應含 1 個 Wire，面積精確 400 mm²）
      const islandScope = new OCCTScope();
      try {
        const onlyIsland = resolveContours(oc, entities, SKETCH_PLANE_FRONT, islandScope, {
          selectedContourIds: [islandRegion!.id],
        });
        expect(onlyIsland.faces).toHaveLength(1);
        assertFaceValid(oc, onlyIsland.faces[0]);
        expect(countFaceWires(oc, onlyIsland.faces[0])).toBe(1);
        expect(measureExactFaceArea(oc, onlyIsland.faces[0])).toBeCloseTo(expectedIslandArea, 2);
      } finally {
        islandScope.dispose();
      }
    } finally {
      scope.dispose();
    }
  });

  it('考題 5：直線貫穿圓（弦割圓）精確切分出兩個弓形，面積符合解析幾何公式', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 圓心 (0,0), R = 20；割線 y = 10 從 x = -30 貫穿至 x = 30（含兩側外部毛刺）
      // 小弓形面積 A_minor = R² arccos(d/R) - d * sqrt(R² - d²), d = 10, R = 20
      //   = 400 * (π/3) - 10 * sqrt(300) ≈ 245.6739 mm²
      // 大弓形面積 A_major = π * R² - A_minor ≈ 1010.9631 mm²
      const R = 20;
      const d = 10;
      const expectedMinorArea = R * R * Math.acos(d / R) - d * Math.sqrt(R * R - d * d);
      const expectedMajorArea = Math.PI * R * R - expectedMinorArea;
      const chordLen = 2 * Math.sqrt(R * R - d * d);
      const minorArcLen = R * (2 * Math.acos(d / R));
      const expectedMinorPerimeter = chordLen + minorArcLen;

      const entities: SketchEntity[] = [
        { id: 'circ', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: R, isConstruction: false },
        { id: 'secant', type: 'LINE', start: { x: -30, y: d }, end: { x: 30, y: d }, isConstruction: false },
      ];

      const res = resolveContours(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(res.regions).toHaveLength(2);
      expect(res.faces).toHaveLength(2);

      const pairs = res.faces
        .map((f) => {
          assertFaceValid(oc, f);
          return {
            area: measureExactFaceArea(oc, f),
            perimeter: measureExactBoundaryLength(oc, f),
          };
        })
        .sort((a, b) => a.area - b.area);

      expect(pairs[0].area).toBeCloseTo(expectedMinorArea, 1);
      expect(pairs[0].perimeter).toBeCloseTo(expectedMinorPerimeter, 1);
      expect(pairs[1].area).toBeCloseTo(expectedMajorArea, 1);
      expect(pairs[0].area + pairs[1].area).toBeCloseTo(Math.PI * R * R, 1);
    } finally {
      scope.dispose();
    }
  });

  it('考題 6：懸掛毛刺線段自動剝離不破壞封閉面，純開放鏈不誤認成輪廓', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 6A. 100x100 矩形外掛一條從 (100,50) 延伸至 (130,50) 的懸掛線
      const withWhisker: SketchEntity[] = [
        ...makeRectLines('sq', 0, 0, 100, 100),
        { id: 'whisker', type: 'LINE', start: { x: 100, y: 50 }, end: { x: 130, y: 50 }, isConstruction: false },
      ];
      const res = resolveContours(oc, withWhisker, SKETCH_PLANE_FRONT, scope);
      expect(res.regions).toHaveLength(1);
      expect(res.faces).toHaveLength(1);
      expect(res.diagnostics.danglingEntityIds).toContain('whisker');
      assertFaceValid(oc, res.faces[0]);
      expect(measureExactFaceArea(oc, res.faces[0])).toBeCloseTo(10000, 2);
      expect(measureExactBoundaryLength(oc, res.faces[0])).toBeCloseTo(400, 2);

      // 6B. 純開放 L 型折線 -> 不可產生任何封閉區域
      const openOnly: SketchEntity[] = [
        { id: 'o1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false },
        { id: 'o2', type: 'LINE', start: { x: 50, y: 0 }, end: { x: 50, y: 40 }, isConstruction: false },
      ];
      const open2D = resolveSketchContours2D(openOnly);
      expect(open2D.regions).toHaveLength(0);
      expect(open2D.diagnostics.openEndpoints).toHaveLength(2);
    } finally {
      scope.dispose();
    }
  });

  it('考題 7：微小端點間隙容差癒合（5e-4 mm 癒合成功；0.5 mm 超過容差拒絕成面）', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 7A. 端點間隙 5e-4 mm (< default vertexTolerance 1e-3 mm) -> 應自動合併閉合
      const microGapEntities: SketchEntity[] = [
        { id: 'g1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false },
        { id: 'g2', type: 'LINE', start: { x: 50, y: 0.0005 }, end: { x: 50, y: 40 }, isConstruction: false },
        { id: 'g3', type: 'LINE', start: { x: 50, y: 40 }, end: { x: 0, y: 40 }, isConstruction: false },
        { id: 'g4', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 0, y: 0 }, isConstruction: false },
      ];
      const healed = resolveContours(oc, microGapEntities, SKETCH_PLANE_FRONT, scope);
      expect(healed.regions).toHaveLength(1);
      expect(healed.faces).toHaveLength(1);
      assertFaceValid(oc, healed.faces[0]);
      expect(measureExactFaceArea(oc, healed.faces[0])).toBeCloseTo(2000, 1);

      // 7B. 端點間隙 0.5 mm (> vertexTolerance 1e-3 mm) -> 不得誤判為封閉區域
      const largeGapEntities: SketchEntity[] = [
        { id: 'lg1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false },
        { id: 'lg2', type: 'LINE', start: { x: 50, y: 0.5 }, end: { x: 50, y: 40 }, isConstruction: false },
        { id: 'lg3', type: 'LINE', start: { x: 50, y: 40 }, end: { x: 0, y: 40 }, isConstruction: false },
        { id: 'lg4', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 0, y: 0 }, isConstruction: false },
      ];
      const broken = resolveSketchContours2D(largeGapEntities);
      expect(broken.regions).toHaveLength(0);
      expect(broken.diagnostics.openEndpoints.length).toBeGreaterThanOrEqual(2);
    } finally {
      scope.dispose();
    }
  });

  it('考題 8：多分離輪廓指定選取、傾斜 3D 平面面積不變量與 OCCTScope RAII 零洩漏', async () => {
    const oc = await loadFreshOCCT();
    const invSqrt3 = 1 / Math.sqrt(3);
    const slantedPlane = createSketchPlane(
      { x: 15, y: -20, z: 30 },
      { x: invSqrt3, y: invSqrt3, z: invSqrt3 }
    );

    const entities: SketchEntity[] = [
      ...makeRectLines('rA', 0, 0, 40, 40),   // 面積 1600 mm², 周長 160 mm
      ...makeRectLines('rB', 60, 0, 120, 30), // 面積 1800 mm², 周長 180 mm
    ];

    const preview2D = resolveSketchContours2D(entities);
    expect(preview2D.regions).toHaveLength(2);
    const regionB = preview2D.regions.find((r) => Math.abs(r.area - 1800) < 1e-3);
    expect(regionB).toBeDefined();

    const scope = new OCCTScope();
    const picked = resolveContours(oc, entities, slantedPlane, scope, {
      selectedContours: {
        sketchId: 'sketch-shared-1',
        regions: [regionB!],
      },
    });

    expect(picked.faces).toHaveLength(1);
    assertFaceValid(oc, picked.faces[0]);
    expect(measureExactFaceArea(oc, picked.faces[0])).toBeCloseTo(1800, 2);
    expect(measureExactBoundaryLength(oc, picked.faces[0])).toBeCloseTo(180, 2);

    // 驗證外部 scope 僅保留輸出結果（face + outerWire，不含任何 gp_Pnt / MakeEdge / MakeWire / ShapeFix 暫存）
    const expectedTracked =
      picked.resolvedFaces.reduce((acc, item) => acc + 2 + item.innerWires.length, 0);
    expect(scope.size).toBe(expectedTracked);
    scope.dispose();
    expect(scope.size).toBe(0);
  });
});
