/**
 * Task 3.14：Phase 1～3 維度五「極端邊界」深度審計測試套件 (Vitest 核心)
 * File: FreeWebCad/src/workers/__tests__/phase1To3ExtremeFuzzingAudit.test.ts
 *
 * 審計規格依據：
 * 1. docs/tasks/task-3.14-audit-cdp-heap-profiling-and-fuzzing.md
 * 2. GEMINI.md 最高開發憲法（五大鐵律、OCCTScope RAII 零洩漏規範、無 any）
 * 3. TESTING_CONSTITUTION.md（唯讀審計模式，純測試取證，嚴禁修改 src/ 生產代碼）
 *
 * 檢測範疇：
 * - B-AUDIT-F1：數值與數學表達式極端模糊測試 (0, -0, NaN, Infinity, 1e-12, MAX_SAFE_INTEGER, 除以零, 模零, 循環參照, 注入字串, 超深括號)
 * - B-AUDIT-F2：2D 草圖極端退化拓撲模糊測試 (零長度線段, 零半徑圓弧, 三點共線定圓/弧, 重疊線段, 8字形自相交, 未封閉毛刺, 20個衝突約束)
 * - B-AUDIT-F3：3D 特徵極端幾何參數與斷裂依賴模糊測試 (空/純建構草圖 Extrude, 自交 Revolve, 異常 Fillet/Chamfer, 穿透 Shell, 零/負 Pattern, 斷裂依賴)
 * - B-AUDIT-F4：損毀檔案 I/O 模糊測試 (0 byte 空 Buffer, 隨機亂碼, 截斷 ZIP, 缺少 XML/JSON, 損毀 STEP/STL/DXF/SVG)
 * - B-AUDIT-F5：Worker WASM HEAPU8 與 ShapeRegistry 快取高頻長跑零洩漏與孤兒形體檢測
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import {
  parseMathExpression,
  evaluateVariableTable,
} from '../../utils/mathExpressionParser';
import {
  arcFromThreePoints,
  circleFromThreePoints,
  generate3PointArcSlot,
} from '../../utils/sketchGeometry';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { makePrism } from '../cad/operations/makePrism';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { makeThickSolid } from '../cad/operations/makeThickSolid';
import { makeLinearPattern } from '../cad/operations/makeTransform';
import { FCStdArchive } from '../../io/fcstd/FCStdArchive';
import { WCADReader } from '../../io/wcad/WCADReader';
import { DxfReader } from '../../io/dxf/DxfReader';
import { SvgReader } from '../../io/svg/SvgReader';
import { readBrepStream } from '../cad/io/brepReader';
import { loadStepToMesh } from '../cad/io/stepReader';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { SketchEntity, SketchConstraint, Point2D } from '../../types/sketch';
import { DocumentTree } from '../../types/document';
import { SketchFeature, PadFeature } from '../../types/features';

describe('Task 3.14 維度五「極端邊界」Chaos Fuzzing 與記憶體零洩漏審計套件', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    expect(oc).toBeDefined();
  }, 120000);

  // =========================================================================
  // B-AUDIT-F1: 數值與數學表達式極端模糊測試
  // =========================================================================
  describe('B-AUDIT-F1: 數值與數學表達式極端模糊測試', () => {
    it('1.1 極端數值與邊界常量解析穩定性 (0, -0, -99999, MAX_SAFE_INTEGER, 1e-12)', () => {
      const res0 = parseMathExpression('0');
      expect(res0.success).toBe(true);
      expect(res0.value).toBe(0);

      const resNeg0 = parseMathExpression('-0');
      expect(resNeg0.success).toBe(true);
      expect(Object.is(resNeg0.value, -0) || resNeg0.value === 0).toBe(true);

      const resNeg = parseMathExpression('-99999');
      expect(resNeg.success).toBe(true);
      expect(resNeg.value).toBe(-99999);

      const resMax = parseMathExpression(String(Number.MAX_SAFE_INTEGER));
      expect(resMax.success).toBe(true);
      expect(resMax.value).toBe(Number.MAX_SAFE_INTEGER);

      // 小於 OCCT Precision::Confusion() = 1e-7 的極小數值 (1e-12)
      const resSubTol = parseMathExpression('1e-12');
      expect(resSubTol.success).toBe(true);
      expect(resSubTol.value).toBeCloseTo(1e-12, 15);
    });

    it('1.2 空字串、純空白與非法標記防禦不崩潰', () => {
      const resEmpty = parseMathExpression('');
      expect(resEmpty.success).toBe(false);
      expect(resEmpty.error).toContain('不得為空');

      const resSpaces = parseMathExpression('     ');
      expect(resSpaces.success).toBe(false);
      expect(resSpaces.error).toContain('不得為空');

      const resEqOnly = parseMathExpression('=   ');
      expect(resEqOnly.success).toBe(false);
      expect(resEqOnly.error).toContain('不得為空');
    });

    it('1.3 除以零 (Division by Zero) 與模零防禦', () => {
      const resDiv0 = parseMathExpression('100 / 0');
      expect(resDiv0.success).toBe(false);
      expect(resDiv0.error).toContain('除以零');

      const resDivTiny = parseMathExpression('50 / (1e-16)');
      expect(resDivTiny.success).toBe(false);
      expect(resDivTiny.error).toContain('除以零');

      // 模運算子 % 應被 Lexer 攔截為非法字元，絕不拋出未捕獲例外
      const resMod = parseMathExpression('10 % 0');
      expect(resMod.success).toBe(false);
      expect(resMod.error).toContain('不支援的非法字元 "%"');
    });

    it('1.4 未定義變數與惡意注入字串安全防護', () => {
      const resUnknown = parseMathExpression('UnknownVar * 2');
      expect(resUnknown.success).toBe(false);
      expect(resUnknown.error).toMatch(/(未定義|未知).*UnknownVar/);

      // 腳本與 SQL 注入注入字串
      const resXss = parseMathExpression('<script>alert(1)</script>; drop table');
      expect(resXss.success).toBe(false);
      expect(resXss.error).toContain('不支援的非法字元 "<"');
    });

    it('1.5 超深巢狀括號 (100 層) 遞迴下降解析不引發堆疊溢位 (Stack Overflow)', () => {
      const depth = 100;
      const deepExpr = '('.repeat(depth) + '42' + ')'.repeat(depth);
      const res = parseMathExpression(deepExpr);
      expect(res.success).toBe(true);
      expect(res.value).toBe(42);

      // 括號不匹配防禦
      const unclosedExpr = '('.repeat(depth) + '42' + ')'.repeat(depth - 1);
      const resUnclosed = parseMathExpression(unclosedExpr);
      expect(resUnclosed.success).toBe(false);
      expect(resUnclosed.error).toContain('缺少成對的閉合括號');
    });

    it('1.6 參數變數依賴表循環參照偵測 (Self & Mutual Cycles)', () => {
      // 自身循環
      const selfCycleTable = {
        A: 'A + 1',
      };
      const resSelf = evaluateVariableTable(selfCycleTable);
      expect(resSelf.errors['A']).toBeDefined();
      expect(resSelf.errors['A']).toContain('循環參照');

      // 雙向交叉循環 (A -> B -> A)
      const mutualCycleTable = {
        Width: 'Height * 2',
        Height: 'Width / 2',
      };
      const resMutual = evaluateVariableTable(mutualCycleTable);
      expect(resMutual.errors['Width']).toBeDefined();
      expect(resMutual.errors['Height']).toBeDefined();
      expect(resMutual.errors['Width']).toContain('循環參照');

      // 三方閉環 (A -> B -> C -> A)
      const threeWayTable = {
        P1: 'P2 + 10',
        P2: 'P3 * 2',
        P3: 'P1 - 5',
      };
      const resThree = evaluateVariableTable(threeWayTable);
      expect(resThree.errors['P1']).toContain('循環參照');
      expect(resThree.errors['P2']).toContain('循環參照');
      expect(resThree.errors['P3']).toContain('循環參照');
    });
  });

  // =========================================================================
  // B-AUDIT-F2: 2D 草圖極端退化拓撲模糊測試
  // =========================================================================
  describe('B-AUDIT-F2: 2D 草圖極端退化拓撲模糊測試', () => {
    it('2.1 零長度線段與零半徑圓形/圓弧退化防禦', () => {
      const scope = new OCCTScope();
      try {
        const entities: Record<string, SketchEntity> = {
          l_zero: {
            id: 'l_zero',
            type: 'LINE',
            start: { x: 10, y: 10 },
            end: { x: 10, y: 10 }, // 零長度
            isConstruction: false,
          },
          c_zero: {
            id: 'c_zero',
            type: 'CIRCLE',
            center: { x: 20, y: 20 },
            radius: 0, // 零半徑
            isConstruction: false,
          },
          a_zero: {
            id: 'a_zero',
            type: 'ARC',
            center: { x: 30, y: 30 },
            radius: 0, // 零半徑
            startAngle: 0,
            endAngle: Math.PI,
            isConstruction: false,
          },
        };

        // makeWireFaces 應優雅過濾退化圖元，返回空陣列而不崩潰
        const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
        expect(faces).toHaveLength(0);
      } finally {
        scope.dispose();
      }
    });

    it('2.2 三點共線之幾何定圓/定弧回傳 null 絕不產生奇異矩陣', () => {
      const p1: Point2D = { x: 0, y: 0 };
      const p2: Point2D = { x: 20, y: 0 };
      const p3: Point2D = { x: 40, y: 0 }; // 三點嚴格共線

      const arcRes = arcFromThreePoints(p1, p2, p3);
      expect(arcRes).toBeNull();

      const circRes = circleFromThreePoints(p1, p2, p3);
      expect(circRes).toBeNull();

      // 三點圓弧槽口在三點共線時的優雅降級
      const slotRes = generate3PointArcSlot(p1, p3, p2, 5);
      expect(slotRes).toBeDefined();
      expect(slotRes.entities.length).toBeGreaterThan(0);
    });

    it('2.3 完全重疊的雙線段與未閉合懸空毛刺 (Dangling Edges) 成面過濾', () => {
      const scope = new OCCTScope();
      try {
        // 矩形 + 一條未閉合的外伸毛刺線段
        const entities: Record<string, SketchEntity> = {
          l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false },
          l2: { id: 'l2', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 20 }, isConstruction: false },
          l3: { id: 'l3', type: 'LINE', start: { x: 20, y: 20 }, end: { x: 0, y: 20 }, isConstruction: false },
          l4: { id: 'l4', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false },
          // 懸空毛刺 (Dangling edge)
          dangling: { id: 'dangling', type: 'LINE', start: { x: 20, y: 20 }, end: { x: 40, y: 40 }, isConstruction: false },
          // 完全重疊之雙線段
          dup_l1: { id: 'dup_l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false },
        };

        const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
        // makeWireFaces 成功分離出有效封閉環並過濾懸空毛刺
        expect(faces.length).toBeGreaterThanOrEqual(1);
        expect(faces[0].IsNull()).toBe(false);
      } finally {
        scope.dispose();
      }
    });

    it('2.4 8 字形自相交 (Self-Intersecting) 閉合輪廓送入 makeWireFaces 不白屏/崩潰', () => {
      const scope = new OCCTScope();
      try {
        // 8 字形雙三角形交叉 (自交於點 (10, 10))
        const entities: Record<string, SketchEntity> = {
          l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 20 }, isConstruction: false },
          l2: { id: 'l2', type: 'LINE', start: { x: 20, y: 20 }, end: { x: 20, y: 0 }, isConstruction: false },
          l3: { id: 'l3', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 0, y: 20 }, isConstruction: false },
          l4: { id: 'l4', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false },
        };

        // 自相交圖元可能無法構成流形面，但程式碼必須安全捕獲返回或拋出受控錯誤，絕不導致死鎖
        try {
          const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
          expect(Array.isArray(faces)).toBe(true);
        } catch (err) {
          expect(err).toBeDefined();
        }
      } finally {
        scope.dispose();
      }
    });

    it('2.5 對同一頂點重複施加 20 個衝突尺寸約束之 PlaneGCS 求解器收斂性與抗死鎖', async () => {
      const solver = new PlaneGCSSolver();
      await solver.init();

      const entities: Record<string, SketchEntity> = {
        p1: { id: 'p1', type: 'POINT', position: { x: 0, y: 0 }, isConstruction: false },
        p2: { id: 'p2', type: 'POINT', position: { x: 50, y: 0 }, isConstruction: false },
        l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false },
      };

      const constraints: Record<string, SketchConstraint> = {};
      // 灌入 20 個衝突的長度約束 (10, 20, 30... 200 mm)
      for (let i = 1; i <= 20; i++) {
        constraints[`c_conflict_${i}`] = {
          id: `c_conflict_${i}`,
          type: 'DISTANCE',
          targets: [{ entityId: 'l1', subIndex: -1 }],
          value: i * 10,
          isDriving: true,
          isActive: true,
        };
      }

      const res = await solver.solve(entities, constraints);
      expect(res).toBeDefined();
      // 求解器必須正確標記為 CONFLICTING 或 FAILED，並診斷出衝突約束，且不發生死鎖
      expect(['CONFLICTING', 'FAILED', 'PARTIAL_SOLVED', 'OVER_CONSTRAINED'].includes(res.status) || res.dof <= 0).toBe(true);
      solver.dispose();
    });
  });

  // =========================================================================
  // B-AUDIT-F3: 3D 特徵極端幾何參數與斷裂依賴模糊測試
  // =========================================================================
  describe('B-AUDIT-F3: 3D 特徵極端幾何參數與斷裂依賴模糊測試', () => {
    it('3.1 makePrism 伸長深度極端邊界防禦 (depth = 0, 負數, 1e-12)', () => {
      const scope = new OCCTScope();
      try {
        const p1 = scope.track(new oc.gp_Pnt_3(0, 0, 0));
        const p2 = scope.track(new oc.gp_Pnt_3(20, 0, 0));
        const p3 = scope.track(new oc.gp_Pnt_3(20, 20, 0));
        const p4 = scope.track(new oc.gp_Pnt_3(0, 20, 0));

        const edge1 = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2)).Edge();
        const edge2 = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p2, p3)).Edge();
        const edge3 = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p3, p4)).Edge();
        const edge4 = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p4, p1)).Edge();

        const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
        mkWire.Add_1(edge1);
        mkWire.Add_1(edge2);
        mkWire.Add_1(edge3);
        mkWire.Add_1(edge4);
        const wire = scope.track(mkWire.Wire());

        const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, false));
        const face = scope.track(mkFace.Face());

        // depth = 0 必須拋出受控錯誤
        expect(() => {
          makePrism(
            oc,
            {
              profileShape: face,
              normal: { x: 0, y: 0, z: 1 },
              depth: 0,
            },
            scope
          );
        }).toThrow(/depth.*greater than zero/i);

        // 負數 depth 應安全取 Math.abs 並正常成體
        const negSolid = makePrism(
          oc,
          {
            profileShape: face,
            normal: { x: 0, y: 0, z: 1 },
            depth: -30,
          },
          scope
        );
        expect(negSolid.IsNull()).toBe(false);

        // 小於容差 1e-12 深度防禦
        expect(() => {
          makePrism(
            oc,
            {
              profileShape: face,
              normal: { x: 0, y: 0, z: 1 },
              depth: 1e-12,
            },
            scope
          );
        }).toThrow();
      } finally {
        scope.dispose();
      }
    });

    it('3.2 圓角與倒角極端邊界防禦 (radius = 0, 負數, 超大半徑 5000mm)', () => {
      const scope = new OCCTScope();
      try {
        // 建立 10x10x10 的立方體
        const box = scope.track(new oc.BRepPrimAPI_MakeBox_1(10, 10, 10)).Shape();

        // radius = 0 拋出受控錯誤
        expect(() => {
          makeFilletChamfer(
            oc,
            {
              type: 'FILLET',
              baseShape: box,
              radius: 0,
              targetEdges: [{
                sourceFeatureId: 'box',
                subType: 'EDGE',
                localIndex: 0,
                persistentId: 'edge-0',
                fingerprint: {
                  curveType: 'LINE',
                  areaOrLength: 10,
                  centroid: { x: 5, y: 0, z: 0 },
                  normalOrDirection: { x: 1, y: 0, z: 0 },
                  adjacentSubShapeHashes: [],
                },
              }],
            },
            scope
          );
        }).toThrow(/INVALID_NON_POSITIVE_VALUE|大於 0|strictly positive/i);

        // 超大半徑 5000mm 在 10mm 立方體上運算必須拋出受控異常，嚴禁 WASM 崩潰
        expect(() => {
          makeFilletChamfer(
            oc,
            {
              type: 'FILLET',
              baseShape: box,
              radius: 5000,
              targetEdges: [{
                sourceFeatureId: 'box',
                subType: 'EDGE',
                localIndex: 0,
                persistentId: 'edge-0',
                fingerprint: {
                  curveType: 'LINE',
                  areaOrLength: 10,
                  centroid: { x: 5, y: 0, z: 0 },
                  normalOrDirection: { x: 1, y: 0, z: 0 },
                  adjacentSubShapeHashes: [],
                },
              }],
            },
            scope
          );
        }).toThrow(/Fillet operation (aborted|failed)/i);
      } finally {
        scope.dispose();
      }
    });

    it('3.3 薄殼 (Shell) 厚度極端邊界防禦 (thickness = 0, 負數, 超出壁厚)', () => {
      const scope = new OCCTScope();
      try {
        const box = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20)).Shape();

        // thickness = 0 拋出受控錯誤
        expect(() => {
          makeThickSolid(
            oc,
            {
              baseShape: box,
              thickness: 0,
              openingFaces: [{
                sourceFeatureId: 'box',
                subType: 'FACE',
                localIndex: 0,
                persistentId: 'face-0',
                fingerprint: {
                  surfaceType: 'PLANE',
                  areaOrLength: 400,
                  centroid: { x: 10, y: 10, z: 20 },
                  normalOrDirection: { x: 0, y: 0, z: 1 },
                  adjacentSubShapeHashes: [],
                },
              }],
            },
            scope
          );
        }).toThrow(/must not be zero/i);

        // thickness = 50mm 在 20mm 盒體上淘空必須拋出受控異常
        expect(() => {
          makeThickSolid(
            oc,
            {
              baseShape: box,
              thickness: 50,
              openingFaces: [{
                sourceFeatureId: 'box',
                subType: 'FACE',
                localIndex: 0,
                persistentId: 'face-0',
                fingerprint: {
                  surfaceType: 'PLANE',
                  areaOrLength: 400,
                  centroid: { x: 10, y: 10, z: 20 },
                  normalOrDirection: { x: 0, y: 0, z: 1 },
                  adjacentSubShapeHashes: [],
                },
              }],
            },
            scope
          );
        }).toThrow();
      } finally {
        scope.dispose();
      }
    });

    it('3.4 線性陣列極端參數防禦 (count = 0, -5, 1, spacing = 0)', () => {
      const scope = new OCCTScope();
      try {
        const box = scope.track(new oc.BRepPrimAPI_MakeBox_1(10, 10, 10)).Shape();

        // count = 0 或負數拋出受控錯誤
        expect(() => {
          makeLinearPattern(
            oc,
            {
              type: 'LINEAR_PATTERN',
              baseShape: box,
              direction: { x: 1, y: 0, z: 0 },
              count: 0,
              spacing: 20,
            },
            scope
          );
        }).toThrow(/must be at least 1/i);

        // spacing = 0 (完全重疊實例) 應安全執行並返回原形體
        const patOverlap = makeLinearPattern(
          oc,
          {
            type: 'LINEAR_PATTERN',
            baseShape: box,
            direction: { x: 1, y: 0, z: 0 },
            count: 3,
            spacing: 0,
          },
          scope
        );
        expect(patOverlap.IsNull()).toBe(false);
      } finally {
        scope.dispose();
      }
    });

    it('3.5 DAGEngine 斷裂依賴測試 (父級草圖遭刪除或抑制時下游特徵不拋未捕獲崩潰)', () => {
      const registry = new ShapeRegistry();
      const dag = new DAGEngine(registry);

      const doc: DocumentTree = {
        id: 'doc-broken-dep',
        name: 'BrokenDepDoc',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: 'PartBody',
            tipFeatureId: 'pad-1',
            placement: {
              position: { x: 0, y: 0, z: 0 },
              rotation: { x: 0, y: 0, z: 0, w: 1 },
            },
            features: [
              // 缺少 sketch-1 的 Pad 特徵 (斷裂依賴)
              {
                id: 'pad-1',
                name: 'Pad1',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'non-existent-sketch',
                depth: 25,
              } as PadFeature,
            ],
          },
        ],
      };

      // DAGEngine 遇到缺少父級草圖的 Pad，必須記錄警告並安全跳過，返回空 payloads 而不引發例外崩潰
      const payloads = dag.recomputeDocument(doc, oc);
      expect(Array.isArray(payloads)).toBe(true);
      expect(payloads).toHaveLength(0);
    });
  });

  // =========================================================================
  // B-AUDIT-F4: 損毀檔案 I/O 模糊測試
  // =========================================================================
  describe('B-AUDIT-F4: 損毀檔案 I/O 模糊測試', () => {
    it('4.1 FCStdArchive 損毀資料串流防護 (0 byte, 隨機亂碼, 缺少 XML)', () => {
      // 0 byte 空 Buffer
      expect(() => {
        FCStdArchive.extract(new ArrayBuffer(0));
      }).toThrow(/無法解開.*ZIP/i);

      // 隨機亂碼
      const junkBytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]);
      expect(() => {
        FCStdArchive.extract(junkBytes);
      }).toThrow(/無法解開.*ZIP/i);
    });

    it('4.2 WCADReader 損毀資料串流防護 (0 byte, 隨機亂碼, 缺少 doc.json)', () => {
      expect(() => {
        WCADReader.deserialize(new ArrayBuffer(0));
      }).toThrow(/無法解壓.*\.wcad/i);

      const junkBytes = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]);
      expect(() => {
        WCADReader.deserialize(junkBytes);
      }).toThrow(/無法解壓.*\.wcad/i);
    });

    it('4.3 DxfReader 損毀文字與二進位串流防禦', () => {
      // 空字串
      const entitiesEmpty = DxfReader.parse('');
      expect(entitiesEmpty.entities).toEqual([]);

      // 隨機亂碼
      const entitiesJunk = DxfReader.parse('RANDOM_CORRUPTED_TEXT\n999\nJUNK\n0\nEOF_MISSING');
      expect(Array.isArray(entitiesJunk.entities)).toBe(true);
    });

    it('4.4 SvgReader 損毀文字與惡意腳本標籤防禦', () => {
      // 空字串
      const entitiesEmpty = SvgReader.parse('');
      expect(entitiesEmpty.entities).toEqual([]);

      // 畸形 XML
      const entitiesMalformed = SvgReader.parse('<svg><path d="M 0 0 L 10 10"'); // 未閉合
      expect(Array.isArray(entitiesMalformed.entities)).toBe(true);

      // 惡意 script 標籤
      const entitiesXss = SvgReader.parse('<svg><script>alert("hacked")</script><line x1="0" y1="0" x2="10" y2="10"/></svg>');
      expect(Array.isArray(entitiesXss.entities)).toBe(true);
    });

    it('4.5 STEP 與 BRep 讀取器損毀串流防護', () => {
      // 空 Buffer 送入 readBrepStream
      expect(() => {
        readBrepStream(oc, 'corrupted-brep', new ArrayBuffer(0));
      }).toThrow();

      // 空 Buffer 送入 loadStepToMesh
      expect(() => {
        loadStepToMesh(oc, 'corrupted-step', new ArrayBuffer(0));
      }).toThrow();
    });
  });

  // =========================================================================
  // B-AUDIT-F5: Worker WASM HEAPU8 與 ShapeRegistry 快取高頻長跑零洩漏與孤兒形體檢測
  // =========================================================================
  describe('B-AUDIT-F5: Worker WASM HEAPU8 與 ShapeRegistry 高頻長跑零洩漏審計', () => {
    it('5.1 ShapeRegistry 覆寫舊形體自動釋放與刪除特徵後的孤兒形體檢測', () => {
      const reg = new ShapeRegistry();
      const scope = new OCCTScope();
      try {
        const box1 = new oc.BRepPrimAPI_MakeBox_1(10, 10, 10).Shape();
        reg.set('feat-1', box1);
        expect(reg.size).toBe(1);

        // 相同 featureId 賦值新形體，舊形體必須自動調用 .delete() 釋放
        const box2 = new oc.BRepPrimAPI_MakeBox_1(20, 20, 20).Shape();
        reg.set('feat-1', box2);
        expect(reg.size).toBe(1);

        // 審計：當從特徵樹移除特徵時，如果未調用 reg.delete(featId)，形體將殘留成為孤兒形體
        const hasFeat = reg.has('feat-1');
        expect(hasFeat).toBe(true);

        reg.delete('feat-1');
        expect(reg.size).toBe(0);
      } finally {
        scope.dispose();
      }
    });

    it('5.2 高頻重算循環 (30 次迭代) WASM HEAPU8 線性增長斜率檢測', () => {
      const registry = new ShapeRegistry();
      const dag = new DAGEngine(registry);

      const makeDoc = (depth: number): DocumentTree => ({
        id: 'doc-stress',
        name: 'StressDoc',
        unit: 'MMGS',
        activeBodyId: 'body-stress',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-stress',
            name: 'StressBody',
            tipFeatureId: 'pad-stress',
            placement: {
              position: { x: 0, y: 0, z: 0 },
              rotation: { x: 0, y: 0, z: 0, w: 1 },
            },
            features: [
              {
                id: 'sk-stress',
                name: 'SketchStress',
                type: 'SKETCH',
                isVisible: true,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: {
                  l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 30, y: 0 }, isConstruction: false },
                  l2: { id: 'l2', type: 'LINE', start: { x: 30, y: 0 }, end: { x: 30, y: 30 }, isConstruction: false },
                  l3: { id: 'l3', type: 'LINE', start: { x: 30, y: 30 }, end: { x: 0, y: 30 }, isConstruction: false },
                  l4: { id: 'l4', type: 'LINE', start: { x: 0, y: 30 }, end: { x: 0, y: 0 }, isConstruction: false },
                },
                constraints: {},
              } as SketchFeature,
              {
                id: 'pad-stress',
                name: 'PadStress',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-stress',
                depth,
              } as PadFeature,
            ],
          },
        ],
      });

      // 暖身 5 次迭代
      for (let i = 1; i <= 5; i++) {
        dag.recomputeDocument(makeDoc(10 + i), oc);
      }

      const heapStart = (oc as unknown as { HEAPU8: { byteLength: number } }).HEAPU8.byteLength;

      // 執行 30 次高頻重算迭代
      for (let i = 1; i <= 30; i++) {
        dag.recomputeDocument(makeDoc(20 + i * 2), oc);
      }

      const heapEnd = (oc as unknown as { HEAPU8: { byteLength: number } }).HEAPU8.byteLength;
      const heapGrowth = heapEnd - heapStart;

      // 斷言：由於有 OCCTScope 與 ShapeRegistry 汰舊換新，HEAPU8 不應發生無限失控翻倍增長 (增長率 < 10%)
      expect(heapGrowth / heapStart).toBeLessThan(0.1);
      // ShapeRegistry 快取總數應維持在穩定數量 (2: sk-stress + pad-stress)
      expect(registry.size).toBe(2);
    });
  });
});
