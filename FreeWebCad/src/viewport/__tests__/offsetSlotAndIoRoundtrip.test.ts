/**
 * Task 2.17: 等距參數化驅動約束鏈、三點圓弧槽口、圓角矩形建構器與 DXF / .wcad 往返驗證
 * File: FreeWebCad/src/viewport/__tests__/offsetSlotAndIoRoundtrip.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import { OffsetEntitiesTool } from '../tools/OffsetEntitiesTool';
import {
  generateRoundedRectangle,
  generate3PointArcSlot,
} from '../../utils/sketchGeometry';
import { computeSketchDiagnostics } from '../SketchDiagnostics';
import { DxfWriter } from '../../io/dxf/DxfWriter';
import { DxfReader } from '../../io/dxf/DxfReader';
import { WCADWriter } from '../../io/wcad/WCADWriter';
import { WCADReader } from '../../io/wcad/WCADReader';
import { createDefaultDocument } from '../../store/useCadStore';
import {
  SketchEntity,
  SketchConstraint,
  SketchLineEntity,
  SketchPointEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
} from '../../types/sketch';
import { SketchFeature } from '../../types/features';

describe('Task 2.17: Offset Parametric Linkage, Slot, RoundedRect & IO Roundtrip', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  describe('1. Offset 參數化連動測試 (PlaneGCS 真實求解)', () => {
    it('矩形向外等距 5mm，修改原矩形寬度由 40 變為 60 時，外圍等距矩形自動連動擴展為 70mm', () => {
      // 1. 構建原始 40 x 20 矩形
      const l1: SketchLineEntity = {
        id: 'orig-l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 40, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'orig-l2',
        type: 'LINE',
        start: { x: 40, y: 0 },
        end: { x: 40, y: 20 },
        isConstruction: false,
      };
      const l3: SketchLineEntity = {
        id: 'orig-l3',
        type: 'LINE',
        start: { x: 40, y: 20 },
        end: { x: 0, y: 20 },
        isConstruction: false,
      };
      const l4: SketchLineEntity = {
        id: 'orig-l4',
        type: 'LINE',
        start: { x: 0, y: 20 },
        end: { x: 0, y: 0 },
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = {
        [l1.id]: l1,
        [l2.id]: l2,
        [l3.id]: l3,
        [l4.id]: l4,
      };

      const constraints: Record<string, SketchConstraint> = {
        'c-coin-12': {
          id: 'c-coin-12',
          type: 'COINCIDENT',
          targets: [{ entityId: l1.id, subIndex: 1 }, { entityId: l2.id, subIndex: 0 }],
          isDriving: true,
        },
        'c-coin-23': {
          id: 'c-coin-23',
          type: 'COINCIDENT',
          targets: [{ entityId: l2.id, subIndex: 1 }, { entityId: l3.id, subIndex: 0 }],
          isDriving: true,
        },
        'c-coin-34': {
          id: 'c-coin-34',
          type: 'COINCIDENT',
          targets: [{ entityId: l3.id, subIndex: 1 }, { entityId: l4.id, subIndex: 0 }],
          isDriving: true,
        },
        'c-coin-41': {
          id: 'c-coin-41',
          type: 'COINCIDENT',
          targets: [{ entityId: l4.id, subIndex: 1 }, { entityId: l1.id, subIndex: 0 }],
          isDriving: true,
        },
        'c-horiz-1': {
          id: 'c-horiz-1',
          type: 'HORIZONTAL',
          targets: [{ entityId: l1.id, subIndex: -1 }],
          isDriving: true,
        },
        'c-vert-2': {
          id: 'c-vert-2',
          type: 'VERTICAL',
          targets: [{ entityId: l2.id, subIndex: -1 }],
          isDriving: true,
        },
        'c-horiz-3': {
          id: 'c-horiz-3',
          type: 'HORIZONTAL',
          targets: [{ entityId: l3.id, subIndex: -1 }],
          isDriving: true,
        },
        'c-vert-4': {
          id: 'c-vert-4',
          type: 'VERTICAL',
          targets: [{ entityId: l4.id, subIndex: -1 }],
          isDriving: true,
        },
        // 錨定原點
        'c-fix-origin': {
          id: 'c-fix-origin',
          type: 'FIXED',
          targets: [{ entityId: l1.id, subIndex: 0 }],
          isDriving: true,
        },
        // 寬度尺寸 40mm
        'c-dim-w': {
          id: 'c-dim-w',
          type: 'DISTANCE',
          targets: [{ entityId: l1.id, subIndex: -1 }],
          value: 40,
          isDriving: true,
        },
        // 高度尺寸 20mm
        'c-dim-h': {
          id: 'c-dim-h',
          type: 'DISTANCE',
          targets: [{ entityId: l2.id, subIndex: -1 }],
          value: 20,
          isDriving: true,
        },
      };

      // 2. 執行向外等距 distance = -5mm (生成外圍矩形，CCW 逆時針向外為 -5)
      const offsetRes = OffsetEntitiesTool.execute([l1, l2, l3, l4], {
        distance: -5,
        addOffsetConstraints: true,
      });

      expect(offsetRes.newEntities.length).toBe(4);
      // 應產生 4 COINCIDENT + 4 PARALLEL + 4 DISTANCE = 12 約束
      expect(offsetRes.newConstraints.length).toBe(12);

      for (const ent of offsetRes.newEntities) {
        entities[ent.id] = ent;
      }
      for (const c of offsetRes.newConstraints) {
        constraints[c.id] = c;
      }

      // 3. 首次求解
      const sol1 = solver.solve(entities, constraints);
      expect(sol1.conflictingConstraints).toHaveLength(0);
      expect(sol1.redundantConstraints).toHaveLength(0);
      expect(sol1.status).toBe('FULLY_CONSTRAINED');

      // 驗證初始外圍矩形寬度為 50mm, 高度為 30mm
      const offL1 = sol1.entities[offsetRes.newEntities[0].id] as SketchLineEntity;
      const offL2 = sol1.entities[offsetRes.newEntities[1].id] as SketchLineEntity;
      const initW = Math.hypot(offL1.end.x - offL1.start.x, offL1.end.y - offL1.start.y);
      const initH = Math.hypot(offL2.end.x - offL2.start.x, offL2.end.y - offL2.start.y);
      expect(initW).toBeCloseTo(50, 2);
      expect(initH).toBeCloseTo(30, 2);

      // 4. 將原矩形寬度由 40 改為 60mm，再次求解驗證等距圖元自動保持偏移距離連動變形！
      constraints['c-dim-w'].value = 60;
      const sol2 = solver.solve(sol1.entities, constraints);
      expect(sol2.conflictingConstraints).toHaveLength(0);
      expect(sol2.redundantConstraints).toHaveLength(0);
      expect(sol2.status).toBe('FULLY_CONSTRAINED');

      const updatedOrigL1 = sol2.entities[l1.id] as SketchLineEntity;
      const updatedOffL1 = sol2.entities[offsetRes.newEntities[0].id] as SketchLineEntity;
      const updatedOffL2 = sol2.entities[offsetRes.newEntities[1].id] as SketchLineEntity;

      const newOrigW = Math.hypot(updatedOrigL1.end.x - updatedOrigL1.start.x, updatedOrigL1.end.y - updatedOrigL1.start.y);
      const newOffW = Math.hypot(updatedOffL1.end.x - updatedOffL1.start.x, updatedOffL1.end.y - updatedOffL1.start.y);
      const newOffH = Math.hypot(updatedOffL2.end.x - updatedOffL2.start.x, updatedOffL2.end.y - updatedOffL2.start.y);

      expect(newOrigW).toBeCloseTo(60, 4);
      // 外圍寬度自動連動擴展為 70mm (誤差 < 1e-4)！
      expect(newOffW).toBeCloseTo(70, 4);
      // 高度維持 30mm
      expect(newOffH).toBeCloseTo(30, 4);
    });
  });

  describe('2. generateRoundedRectangle 與 generate3PointArcSlot 求解與閉合測試', () => {
    it('generateRoundedRectangle 生成 4 線 + 4 弧，求解無衝突且輪廓完全封閉', () => {
      const p1 = { x: 0, y: 0 };
      const p2 = { x: 80, y: 50 };
      const cornerRadius = 8;

      const res = generateRoundedRectangle(p1, p2, cornerRadius);
      expect(res.lines).toHaveLength(4);
      expect(res.arcs).toHaveLength(4);
      expect(res.entities).toHaveLength(8);
      // 8 COINCIDENT + 4 HORIZ/VERT + 8 TANGENT + 3 EQUAL_RADIUS + 1 DISTANCE = 24 約束
      expect(res.constraints).toHaveLength(24);

      // 檢查拓撲診斷：開放端點數必為 0 (完全封閉)
      const diag = computeSketchDiagnostics(res.entities);
      expect(diag.openVertices).toHaveLength(0);
      expect(diag.degenerateEntities).toHaveLength(0);

      // 送入 PlaneGCS 求解驗證非奇異收斂
      const entities: Record<string, SketchEntity> = {};
      const constraints: Record<string, SketchConstraint> = {};
      for (const ent of res.entities) entities[ent.id] = ent;
      for (const c of res.constraints) constraints[c.id] = c;

      const solveRes = solver.solve(entities, constraints);
      expect(solveRes.conflictingConstraints).toHaveLength(0);
      expect(solveRes.redundantConstraints).toHaveLength(0);
      expect(solveRes.status).toBe('UNDER_CONSTRAINED');
      // 36 參數 - 32 約束 = 4 剩餘自由度 (X, Y 位置與整體長寬)
      expect(solveRes.dof).toBe(4);
    });

    it('generate3PointArcSlot 依據三點定弧並生成圓弧槽口，求解無衝突且實體輪廓完全封閉', () => {
      const p1 = { x: 0, y: 0 };
      const p2 = { x: 60, y: 0 };
      const pThrough = { x: 30, y: 20 };
      const slotRadius = 6;

      const res = generate3PointArcSlot(p1, p2, pThrough, slotRadius);
      expect(res.entities).toHaveLength(5);
      expect(res.centerArc.isConstruction).toBe(true);
      expect(res.outerArc.isConstruction).toBe(false);
      expect(res.innerArc.isConstruction).toBe(false);
      expect(res.cap1Arc.isConstruction).toBe(false);
      expect(res.cap2Arc.isConstruction).toBe(false);

      // 檢查實體輪廓 (去除中心建構弧後) 完全封閉
      const solidArcs = res.entities.filter((e) => !e.isConstruction);
      const diag = computeSketchDiagnostics(solidArcs);
      expect(diag.openVertices).toHaveLength(0);

      // 送入 PlaneGCS 求解驗證
      const entities: Record<string, SketchEntity> = {};
      const constraints: Record<string, SketchConstraint> = {};
      for (const ent of res.entities) entities[ent.id] = ent;
      for (const c of res.constraints) constraints[c.id] = c;

      const solveRes = solver.solve(entities, constraints);
      expect(solveRes.conflictingConstraints).toHaveLength(0);
      expect(solveRes.redundantConstraints).toHaveLength(0);
    });
  });

  describe('3. DXF 全圖元 (含 SLOT) 匯出與 DxfReader 讀回往返測試', () => {
    it('包含 POINT、LINE、CIRCLE、ARC、SLOT 之草圖匯出 DXF 後讀回，SLOT 被正確轉為 2 線與 2 弧且端點封閉無遺失', () => {
      const point: SketchPointEntity = {
        id: 'pt-1',
        type: 'POINT',
        position: { x: 10, y: 15 },
        isConstruction: false,
      };
      const line: SketchLineEntity = {
        id: 'line-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      const circle: SketchCircleEntity = {
        id: 'circ-1',
        type: 'CIRCLE',
        center: { x: 100, y: 50 },
        radius: 20,
        isConstruction: false,
      };
      const arc: SketchArcEntity = {
        id: 'arc-1',
        type: 'ARC',
        center: { x: 0, y: 50 },
        radius: 15,
        startAngle: 0,
        endAngle: Math.PI / 2,
        isConstruction: false,
      };
      const slot: SketchSlotEntity = {
        id: 'slot-1',
        type: 'SLOT',
        center1: { x: 20, y: 30 },
        center2: { x: 80, y: 30 },
        radius: 8,
        isConstruction: false,
      };

      const sketchEntities: SketchEntity[] = [point, line, circle, arc, slot];

      // 1. 匯出 DXF 字串
      const dxfText = DxfWriter.exportSketch(sketchEntities);
      expect(dxfText).toContain('SECTION');
      expect(dxfText).toContain('ENTITIES');
      expect(dxfText).toContain('LINE');
      expect(dxfText).toContain('ARC');
      expect(dxfText).toContain('CIRCLE');
      expect(dxfText).toContain('POINT');

      // 2. 使用 DxfReader 讀回
      const parseResult = DxfReader.parse(dxfText);
      const parsedEntities = parseResult.entities;

      // 原本 1 條 line + slot 分解出 2 條 line = 3 條 line
      const parsedLines = parsedEntities.filter((e) => e.type === 'LINE') as SketchLineEntity[];
      expect(parsedLines).toHaveLength(3);

      // 原本 1 段 arc + slot 分解出 2 段 arc = 3 段 arc
      const parsedArcs = parsedEntities.filter((e) => e.type === 'ARC') as SketchArcEntity[];
      expect(parsedArcs).toHaveLength(3);

      // 原本 1 個 circle
      const parsedCircles = parsedEntities.filter((e) => e.type === 'CIRCLE') as SketchCircleEntity[];
      expect(parsedCircles).toHaveLength(1);
      expect(parsedCircles[0].center.x).toBeCloseTo(100, 2);
      expect(parsedCircles[0].radius).toBeCloseTo(20, 2);

      // 原本 1 個 point
      const parsedPoints = parsedEntities.filter((e) => e.type === 'POINT') as SketchPointEntity[];
      expect(parsedPoints).toHaveLength(1);
      expect(parsedPoints[0].position.x).toBeCloseTo(10, 2);

      // 3. 驗證從 SLOT 分解出的 2 條直線與 2 段圓弧在幾何上完全閉合
      // slot 分解出的 2 條線長度應為 center1 與 center2 之距離 60mm
      const slotLines = parsedLines.filter((l) => {
        const len = Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y);
        return Math.abs(len - 60) < 0.1;
      });
      expect(slotLines).toHaveLength(2);

      // slot 分解出的 2 段弧半徑應為 8mm
      const slotArcs = parsedArcs.filter((a) => Math.abs(a.radius - 8) < 0.1);
      expect(slotArcs).toHaveLength(2);

      // 驗證這 4 個圖元構成封閉輪廓
      const slotDecomposedDiag = computeSketchDiagnostics([...slotLines, ...slotArcs]);
      expect(slotDecomposedDiag.openVertices).toHaveLength(0);
    });
  });

  describe('4. .wcad 專案檔草圖全圖元與全約束序列化往返測試', () => {
    it('包含 POINT、LINE、CIRCLE、ARC、SLOT 與各型約束 (ARC_LENGTH, BLOCK, LOCK, isActive) 的草圖在 .wcad 打包解包後 100% 無損一致', () => {
      const doc = createDefaultDocument('FullSketchPart');

      const entities: Record<string, SketchEntity> = {
        'pt-1': { id: 'pt-1', type: 'POINT', position: { x: 5, y: 10 }, isConstruction: false },
        'line-1': { id: 'line-1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false },
        'circ-1': { id: 'circ-1', type: 'CIRCLE', center: { x: 25, y: 25 }, radius: 12.5, isConstruction: false },
        'arc-1': { id: 'arc-1', type: 'ARC', center: { x: 10, y: 10 }, radius: 8, startAngle: 0, endAngle: Math.PI, isConstruction: false },
        'slot-1': { id: 'slot-1', type: 'SLOT', center1: { x: 10, y: 40 }, center2: { x: 40, y: 40 }, radius: 5, isConstruction: false },
      };

      const constraints: Record<string, SketchConstraint> = {
        'c-horiz': {
          id: 'c-horiz',
          name: 'H_Line1',
          type: 'HORIZONTAL',
          targets: [{ entityId: 'line-1', subIndex: -1 }],
          isDriving: true,
          isActive: true,
        },
        'c-dist': {
          id: 'c-dist',
          name: 'Length_Line1',
          type: 'DISTANCE',
          targets: [{ entityId: 'line-1', subIndex: -1 }],
          value: 50,
          isDriving: true,
          isActive: true,
        },
        'c-arc-len': {
          id: 'c-arc-len',
          name: 'ArcLength_1',
          type: 'ARC_LENGTH',
          targets: [{ entityId: 'arc-1', subIndex: -1 }],
          value: 25.1327,
          isDriving: true,
          isActive: true,
        },
        'c-lock': {
          id: 'c-lock',
          type: 'LOCK',
          targets: [{ entityId: 'pt-1', subIndex: 0 }],
          valueX: 5,
          valueY: 10,
          isDriving: true,
          isActive: true,
        },
        'c-block': {
          id: 'c-block',
          type: 'BLOCK',
          targets: [{ entityId: 'circ-1', subIndex: -1 }],
          isDriving: true,
          isActive: true,
        },
        'c-suppressed': {
          id: 'c-suppressed',
          name: 'SuppressedConstraint',
          type: 'PARALLEL',
          targets: [{ entityId: 'line-1', subIndex: -1 }, { entityId: 'slot-1', subIndex: -1 }],
          isDriving: true,
          isActive: false, // 停用約束
        },
      };

      const sketchFeature: SketchFeature = {
        id: 'feat-sketch-main',
        name: 'Sketch1',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: {
          id: 'plane-front',
          name: 'Front Plane',
          origin: { x: 0, y: 0, z: 0 },
          xDir: { x: 1, y: 0, z: 0 },
          yDir: { x: 0, y: 1, z: 0 },
          normal: { x: 0, y: 0, z: 1 },
        },
        entities,
        constraints,
      };

      doc.bodies[0].features.push(sketchFeature);

      // 序列化為 .wcad ZIP 二進位
      const bytes = WCADWriter.serialize(doc, [], { author: 'ParametricEngineer' });
      expect(bytes.byteLength).toBeGreaterThan(0);

      // 反序列化
      const pkg = WCADReader.deserialize(bytes);
      expect(pkg.metadata.author).toBe('ParametricEngineer');
      expect(pkg.document.name).toBe('FullSketchPart');

      const restoredFeature = pkg.document.bodies[0].features.find(
        (f) => f.id === 'feat-sketch-main'
      ) as SketchFeature;
      expect(restoredFeature).toBeDefined();

      // 比對圖元完整性
      expect(Object.keys(restoredFeature.entities)).toHaveLength(5);
      expect(restoredFeature.entities['pt-1']).toEqual(entities['pt-1']);
      expect(restoredFeature.entities['line-1']).toEqual(entities['line-1']);
      expect(restoredFeature.entities['circ-1']).toEqual(entities['circ-1']);
      expect(restoredFeature.entities['arc-1']).toEqual(entities['arc-1']);
      expect(restoredFeature.entities['slot-1']).toEqual(entities['slot-1']);

      // 比對約束完整性與各欄位無損
      expect(Object.keys(restoredFeature.constraints)).toHaveLength(6);
      expect(restoredFeature.constraints['c-horiz']).toEqual(constraints['c-horiz']);
      expect(restoredFeature.constraints['c-dist']).toEqual(constraints['c-dist']);
      expect(restoredFeature.constraints['c-arc-len']).toEqual(constraints['c-arc-len']);
      expect(restoredFeature.constraints['c-lock']).toEqual(constraints['c-lock']);
      expect(restoredFeature.constraints['c-block']).toEqual(constraints['c-block']);
      expect(restoredFeature.constraints['c-suppressed']).toEqual(constraints['c-suppressed']);
      expect(restoredFeature.constraints['c-suppressed'].isActive).toBe(false);
    });
  });
});
