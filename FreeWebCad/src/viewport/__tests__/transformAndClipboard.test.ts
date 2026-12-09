/**
 * 單元與整合測試套件：草圖圖元幾何變換 (Move / Rotate / Scale)、合併曲線 (Join Curves) 與剪貼簿機制
 * File: FreeWebCad/src/viewport/__tests__/transformAndClipboard.test.ts
 *
 * 規格依據 docs/tasks/task-2.16-transform-tools-join-clipboard.md
 * 驗證重點：
 * 1. Move (平移原件與平移複製) 測試：座標精確偏移 (Δx, Δy) 且真實 PlaneGCS 求解收斂。
 * 2. Rotate (旋轉原件與旋轉複製) 測試：CCW 起訖角防翻轉，水平/垂直軸向約束自動解綁，PlaneGCS 求解無衝突。
 * 3. Scale (等比縮放) 測試：座標與半徑等比放大，內部 DISTANCE 尺寸約束值同步縮放，PlaneGCS 求解收斂。
 * 4. Join Curves (端點縫合補重合) 測試：中點預對齊、補齊 COINCIDENT 約束，PlaneGCS 求解完全閉合 (< 1e-6)。
 * 5. Clipboard (同草圖與跨草圖 Copy / Cut / Paste) 測試：剪貼簿狀態跨草圖持久、內部相對約束完整映射、求解無衝突。
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import {
  moveEntities,
  rotateEntities,
  scaleEntities,
  cloneEntitiesWithInternalConstraints,
} from '../tools/TransformEntitiesTool';
import { joinCurveEndpoints } from '../tools/JoinCurvesTool';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPointEntity,
  SketchConstraint,
} from '../../types/sketch';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import { useSketchStore } from '../../store/useSketchStore';
import { useCadStore, createDefaultDocument } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { workerPool } from '../../workers/workerPool';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';

describe('Task 2.16: Transform Tools, Join Curves & Clipboard Mechanisms', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  beforeEach(() => {
    useCadStore.setState({
      document: createDefaultDocument('TransformTestDoc'),
      rollbackIndex: -1,
      selectedIds: [],
      selectedSubShapes: [],
      meshPayloads: [],
    });
    useSketchStore.getState().resetSketch();
    useUIStore.setState({
      activeRibbonTab: 'SKETCH',
      leftPanelMode: 'FEATURE_MANAGER',
      activePropertyManager: null,
      statusMessage: 'Ready',
    });

    vi.spyOn(workerPool, 'getSketchWorker').mockReturnValue({
      solveSketch: async (
        entities: Record<string, SketchEntity>,
        constraints: Record<string, SketchConstraint>
      ) => {
        return solver.solve(entities, constraints);
      },
      dragSolve: async (
        entities: Record<string, SketchEntity>,
        constraints: Record<string, SketchConstraint>,
        id: string,
        sub: number,
        tx: number,
        ty: number
      ) => {
        return solver.dragSolve(entities, constraints, id, sub, tx, ty);
      },
    } as ReturnType<typeof workerPool.getSketchWorker>);
  });

  describe('1. Move (平移原件與平移複製) 幾何引擎驗證', () => {
    it('應精確平移原件控制點座標 (+Δx, +Δy)，並在 keepRelations = false 時解除外部錨定', async () => {
      // 建立包含 4 條線段的封閉矩形
      const l1: SketchLineEntity = { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false };
      const l2: SketchLineEntity = { id: 'l2', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 30 }, isConstruction: false };
      const l3: SketchLineEntity = { id: 'l3', type: 'LINE', start: { x: 40, y: 30 }, end: { x: 0, y: 30 }, isConstruction: false };
      const l4: SketchLineEntity = { id: 'l4', type: 'LINE', start: { x: 0, y: 30 }, end: { x: 0, y: 0 }, isConstruction: false };

      const entities: Record<string, SketchEntity> = { l1, l2, l3, l4 };
      const constraints: Record<string, SketchConstraint> = {
        c1: { id: 'c1', type: 'COINCIDENT', targets: [{ entityId: 'l1', subIndex: 1 }, { entityId: 'l2', subIndex: 0 }], isDriving: true, isActive: true },
        c2: { id: 'c2', type: 'COINCIDENT', targets: [{ entityId: 'l2', subIndex: 1 }, { entityId: 'l3', subIndex: 0 }], isDriving: true, isActive: true },
        c3: { id: 'c3', type: 'COINCIDENT', targets: [{ entityId: 'l3', subIndex: 1 }, { entityId: 'l4', subIndex: 0 }], isDriving: true, isActive: true },
        c4: { id: 'c4', type: 'COINCIDENT', targets: [{ entityId: 'l4', subIndex: 1 }, { entityId: 'l1', subIndex: 0 }], isDriving: true, isActive: true },
        h1: { id: 'h1', type: 'HORIZONTAL', targets: [{ entityId: 'l1', subIndex: -1 }], isDriving: true, isActive: true },
        v1: { id: 'v1', type: 'VERTICAL', targets: [{ entityId: 'l2', subIndex: -1 }], isDriving: true, isActive: true },
        fix: { id: 'fix', type: 'FIXED', targets: [{ entityId: 'l1', subIndex: 0 }], isDriving: true, isActive: true },
      };

      // 移動原件 (copy = false, keepRelations = false)
      const res = moveEntities(entities, constraints, ['l1', 'l2', 'l3', 'l4'], { x: 25, y: 35 }, { copy: false, keepRelations: false });

      expect(res.modifiedEntities.length).toBe(4);
      expect(res.newEntities.length).toBe(0);
      expect(res.removedConstraintIds).toContain('fix'); // FIXED 約束被自動移除

      const modL1 = res.modifiedEntities.find((e) => e.id === 'l1') as SketchLineEntity;
      expect(modL1.start.x).toBeCloseTo(25, 5);
      expect(modL1.start.y).toBeCloseTo(35, 5);
      expect(modL1.end.x).toBeCloseTo(65, 5);
      expect(modL1.end.y).toBeCloseTo(35, 5);

      // 套用回實體並送入真實 PlaneGCS 求解
      const movedEntitiesMap: Record<string, SketchEntity> = {};
      for (const ent of res.modifiedEntities) movedEntitiesMap[ent.id] = ent;
      const validConstraints: Record<string, SketchConstraint> = {};
      for (const c of Object.values(constraints)) {
        if (!res.removedConstraintIds.includes(c.id)) {
          validConstraints[c.id] = c;
        }
      }

      const solveRes = solver.solve(movedEntitiesMap, validConstraints);
      expect(solveRes.status).not.toBe('OVER_CONSTRAINED');
      expect(solveRes.status).not.toBe('FAILED');
    });

    it('cloneEntitiesWithInternalConstraints 應正確克隆圖元並映射內部約束', () => {
      const line: SketchLineEntity = { id: 'c-l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isConstruction: false };
      const constraints: SketchConstraint[] = [
        { id: 'c-h', type: 'HORIZONTAL', targets: [{ entityId: 'c-l1', subIndex: -1 }], isDriving: true, isActive: true },
        { id: 'c-fix', type: 'FIXED', targets: [{ entityId: 'c-l1', subIndex: 0 }], isDriving: true, isActive: true },
      ];

      const { newEntities, newConstraints, idMap } = cloneEntitiesWithInternalConstraints(
        [line],
        constraints,
        ['c-l1'],
        { x: 5, y: 5 }
      );

      expect(newEntities.length).toBe(1);
      expect(newEntities[0].id).not.toBe('c-l1');
      expect(idMap.get('c-l1')).toBe(newEntities[0].id);
      expect(newConstraints.length).toBe(1); // FIXED 錨定排除，保留 HORIZONTAL
      expect(newConstraints[0].type).toBe('HORIZONTAL');
      expect(newConstraints[0].targets[0].entityId).toBe(newEntities[0].id);
    });

    it('應正確執行平移複製 (copy = true)，產生全新圖元與新內部約束', async () => {
      const l1: SketchLineEntity = { id: 'line-src', type: 'LINE', start: { x: 10, y: 10 }, end: { x: 30, y: 10 }, isConstruction: false };
      const constraints: Record<string, SketchConstraint> = {
        h: { id: 'c-horiz', type: 'HORIZONTAL', targets: [{ entityId: 'line-src', subIndex: -1 }], isDriving: true, isActive: true },
      };

      const res = moveEntities({ [l1.id]: l1 }, constraints, [l1.id], { x: 20, y: 40 }, { copy: true });

      expect(res.newEntities.length).toBe(1);
      const copyLine = res.newEntities[0] as SketchLineEntity;
      expect(copyLine.id).not.toBe(l1.id);
      expect(copyLine.start.x).toBeCloseTo(30, 5);
      expect(copyLine.start.y).toBeCloseTo(50, 5);
      expect(copyLine.end.x).toBeCloseTo(50, 5);
      expect(copyLine.end.y).toBeCloseTo(50, 5);

      expect(res.newConstraints.length).toBe(1);
      expect(res.newConstraints[0].type).toBe('HORIZONTAL');
      expect(res.newConstraints[0].targets[0].entityId).toBe(copyLine.id);

      // 原件與複本一起求解
      const allEntities: Record<string, SketchEntity> = { [l1.id]: l1, [copyLine.id]: copyLine };
      const allConstraints: Record<string, SketchConstraint> = {
        ...constraints,
        [res.newConstraints[0].id]: res.newConstraints[0],
      };
      const solveRes = solver.solve(allEntities, allConstraints);
      expect(solveRes.status).not.toBe('OVER_CONSTRAINED');
      expect(solveRes.status).not.toBe('FAILED');
    });
  });

  describe('2. Rotate (旋轉原件與旋轉複製) 幾何引擎驗證', () => {
    it('旋轉 45 度時圓弧 CCW 起訖角保持不變，水平/垂直約束自動解除且 PlaneGCS 求解無衝突', async () => {
      // 1. 矩形與 90 度圓弧
      const l1: SketchLineEntity = { id: 'rl1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false };
      const arc1: SketchArcEntity = {
        id: 'ra1',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 10,
        startAngle: 0,
        endAngle: Math.PI / 2, // 90 度逆時針
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = { rl1: l1, ra1: arc1 };
      const constraints: Record<string, SketchConstraint> = {
        h: { id: 'c-h', type: 'HORIZONTAL', targets: [{ entityId: 'rl1', subIndex: -1 }], isDriving: true, isActive: true },
      };

      // 繞原點旋轉 45 度 (copy = false)
      const res = rotateEntities(entities, constraints, ['rl1', 'ra1'], { x: 0, y: 0 }, 45, { copy: false });

      // HORIZONTAL 約束應被自動解除
      expect(res.removedConstraintIds).toContain('c-h');

      // 檢查圓弧旋轉後之幾何
      const rotArc = res.modifiedEntities.find((e) => e.id === 'ra1') as SketchArcEntity;
      expect(rotArc.center.x).toBeCloseTo(0, 5);
      expect(rotArc.center.y).toBeCloseTo(0, 5);
      expect(rotArc.radius).toBeCloseTo(10, 5);
      expect(rotArc.startAngle).toBeCloseTo(Math.PI / 4, 5);
      expect(rotArc.endAngle).toBeCloseTo((3 * Math.PI) / 4, 5);

      // 逆時針掃過角維持 Math.PI / 2
      const sweep = ((rotArc.endAngle - rotArc.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      expect(sweep).toBeCloseTo(Math.PI / 2, 5);

      // 線段旋轉 45 度後斜率為 1
      const rotLine = res.modifiedEntities.find((e) => e.id === 'rl1') as SketchLineEntity;
      expect(rotLine.start.x).toBeCloseTo(0, 5);
      expect(rotLine.start.y).toBeCloseTo(0, 5);
      expect(rotLine.end.x).toBeCloseTo(20 * Math.cos(Math.PI / 4), 5);
      expect(rotLine.end.y).toBeCloseTo(20 * Math.sin(Math.PI / 4), 5);

      // 求解驗證
      const rotEntitiesMap: Record<string, SketchEntity> = {};
      for (const ent of res.modifiedEntities) rotEntitiesMap[ent.id] = ent;
      const solveRes = solver.solve(rotEntitiesMap, {});
      expect(solveRes.status).not.toBe('OVER_CONSTRAINED');
      expect(solveRes.status).not.toBe('FAILED');
    });

    it('旋轉複製 (copy = true) 應保留內部相對約束 (COINCIDENT/PERPENDICULAR) 並剔除 HORIZONTAL/VERTICAL', async () => {
      const l1: SketchLineEntity = { id: 'rl-a', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false };
      const l2: SketchLineEntity = { id: 'rl-b', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 20 }, isConstruction: false };

      const entities: Record<string, SketchEntity> = { 'rl-a': l1, 'rl-b': l2 };
      const constraints: Record<string, SketchConstraint> = {
        c_coin: { id: 'c_coin', type: 'COINCIDENT', targets: [{ entityId: 'rl-a', subIndex: 1 }, { entityId: 'rl-b', subIndex: 0 }], isDriving: true, isActive: true },
        c_perp: { id: 'c_perp', type: 'PERPENDICULAR', targets: [{ entityId: 'rl-a', subIndex: -1 }, { entityId: 'rl-b', subIndex: -1 }], isDriving: true, isActive: true },
        c_h: { id: 'c_h', type: 'HORIZONTAL', targets: [{ entityId: 'rl-a', subIndex: -1 }], isDriving: true, isActive: true },
      };

      const res = rotateEntities(entities, constraints, ['rl-a', 'rl-b'], { x: 0, y: 0 }, 45, { copy: true });
      expect(res.newEntities.length).toBe(2);
      expect(res.newConstraints.length).toBe(2); // COINCIDENT 與 PERPENDICULAR 被保留，HORIZONTAL 被剔除
      expect(res.newConstraints.some((c) => c.type === 'HORIZONTAL')).toBe(false);
      expect(res.newConstraints.some((c) => c.type === 'COINCIDENT')).toBe(true);
      expect(res.newConstraints.some((c) => c.type === 'PERPENDICULAR')).toBe(true);

      const allEnts: Record<string, SketchEntity> = { ...entities };
      for (const ent of res.newEntities) allEnts[ent.id] = ent;
      const allCons: Record<string, SketchConstraint> = { ...constraints };
      for (const c of res.newConstraints) allCons[c.id] = c;

      const solveRes = solver.solve(allEnts, allCons);
      expect(solveRes.status).not.toBe('OVER_CONSTRAINED');
      expect(solveRes.status).not.toBe('FAILED');
    });
  });

  describe('3. Scale (等比縮放) 幾何引擎驗證', () => {
    it('等比縮放倍率 k = 2.5 時，座標、半徑與內部 DISTANCE 尺寸數值同步放大且求解收斂', async () => {
      const line: SketchLineEntity = { id: 's-line', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false };
      const circle: SketchCircleEntity = { id: 's-circle', type: 'CIRCLE', center: { x: 0, y: 20 }, radius: 10, isConstruction: false };

      const entities: Record<string, SketchEntity> = { 's-line': line, 's-circle': circle };
      const constraints: Record<string, SketchConstraint> = {
        dist: {
          id: 'c-dist',
          type: 'DISTANCE',
          targets: [{ entityId: 's-line', subIndex: 0 }, { entityId: 's-line', subIndex: 1 }],
          value: 20,
          isDriving: true,
          isActive: true,
        },
      };

      const res = scaleEntities(entities, constraints, ['s-line', 's-circle'], { x: 0, y: 0 }, 2.5, { copy: false });

      const scaledLine = res.modifiedEntities.find((e) => e.id === 's-line') as SketchLineEntity;
      const scaledCircle = res.modifiedEntities.find((e) => e.id === 's-circle') as SketchCircleEntity;

      expect(scaledLine.end.x).toBeCloseTo(50, 5);
      expect(scaledLine.end.y).toBeCloseTo(0, 5);
      expect(scaledCircle.radius).toBeCloseTo(25, 5);
      expect(scaledCircle.center.y).toBeCloseTo(50, 5);

      // 尺寸約束值應同步乘以 2.5 (20 -> 50)
      const modConst = res.modifiedConstraints?.find((c) => c.id === 'c-dist');
      expect(modConst).toBeDefined();
      expect(modConst?.value).toBeCloseTo(50, 5);

      // 傳入 PlaneGCS 求解，驗證幾何與約束 100% 收斂
      const scaledMap: Record<string, SketchEntity> = {
        [scaledLine.id]: scaledLine,
        [scaledCircle.id]: scaledCircle,
      };
      const scaledConstraints: Record<string, SketchConstraint> = {
        [modConst!.id]: modConst!,
      };

      const solveRes = solver.solve(scaledMap, scaledConstraints);
      expect(solveRes.status).not.toBe('OVER_CONSTRAINED');
      expect(solveRes.status).not.toBe('FAILED');
    });

    it('縮放複製 (copy = true) 應克隆圖元並將內部 DISTANCE 約束數值同步等比縮放', async () => {
      const line: SketchLineEntity = { id: 's-src', type: 'LINE', start: { x: 10, y: 10 }, end: { x: 30, y: 10 }, isConstruction: false };
      const constraints: Record<string, SketchConstraint> = {
        dist: {
          id: 'c-dist-src',
          type: 'DISTANCE',
          targets: [{ entityId: 's-src', subIndex: 0 }, { entityId: 's-src', subIndex: 1 }],
          value: 20,
          isDriving: true,
          isActive: true,
        },
      };

      const res = scaleEntities({ 's-src': line }, constraints, ['s-src'], { x: 0, y: 0 }, 1.5, { copy: true });
      expect(res.newEntities.length).toBe(1);
      const copyLine = res.newEntities[0] as SketchLineEntity;
      expect(copyLine.start.x).toBeCloseTo(15, 5);
      expect(copyLine.start.y).toBeCloseTo(15, 5);
      expect(copyLine.end.x).toBeCloseTo(45, 5);
      expect(copyLine.end.y).toBeCloseTo(15, 5);

      expect(res.newConstraints.length).toBe(1);
      expect(res.newConstraints[0].value).toBeCloseTo(30, 5); // 20 * 1.5 = 30
      expect(res.newConstraints[0].targets[0].entityId).toBe(copyLine.id);
    });
  });

  describe('4. Join Curves (端點縫合補重合) 幾何引擎驗證', () => {
    it('兩條間隔 0.5 mm 的分離線段縫合後，座標中點對齊且自動添加 COINCIDENT 約束求解閉合', async () => {
      const lineA: SketchLineEntity = { id: 'line-a', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isConstruction: false };
      const lineB: SketchLineEntity = { id: 'line-b', type: 'LINE', start: { x: 10.5, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false };

      const entities: Record<string, SketchEntity> = { 'line-a': lineA, 'line-b': lineB };
      const constraints: Record<string, SketchConstraint> = {};

      const res = joinCurveEndpoints(entities, constraints, ['line-a', 'line-b'], { maxGap: 1.0 });
      expect(res.success).toBe(true);
      expect(res.modifiedEntities.length).toBe(2);
      expect(res.newConstraints.length).toBe(1);

      const modA = res.modifiedEntities.find((e) => e.id === 'line-a') as SketchLineEntity;
      const modB = res.modifiedEntities.find((e) => e.id === 'line-b') as SketchLineEntity;

      // 端點預先對齊至中點 10.25
      expect(modA.end.x).toBeCloseTo(10.25, 5);
      expect(modB.start.x).toBeCloseTo(10.25, 5);

      const coinConstraint = res.newConstraints[0];
      expect(coinConstraint.type).toBe('COINCIDENT');
      expect(coinConstraint.targets).toEqual([
        { entityId: 'line-a', subIndex: 1 },
        { entityId: 'line-b', subIndex: 0 },
      ]);

      // 傳入真實 PlaneGCS 求解
      const joinedEntities = { [modA.id]: modA, [modB.id]: modB };
      const joinedConstraints = { [coinConstraint.id]: coinConstraint };
      const solveRes = solver.solve(joinedEntities, joinedConstraints);

      expect(solveRes.status).not.toBe('OVER_CONSTRAINED');
      expect(solveRes.status).not.toBe('FAILED');

      const solvedA = solveRes.entities['line-a'] as SketchLineEntity;
      const solvedB = solveRes.entities['line-b'] as SketchLineEntity;
      const finalDist = Math.hypot(solvedA.end.x - solvedB.start.x, solvedA.end.y - solvedB.start.y);
      expect(finalDist).toBeLessThan(1e-6);
    });

    it('圓弧與線段端點距離在容差內，順利縫合並建立 COINCIDENT 約束', async () => {
      const arc: SketchArcEntity = {
        id: 'arc-j',
        type: 'ARC',
        center: { x: 10, y: 0 },
        radius: 10,
        startAngle: Math.PI,
        endAngle: Math.PI / 2, // 終點在 (10, 10)
        isConstruction: false,
      };
      // 線段起點在 (10, 10.4)
      const line: SketchLineEntity = {
        id: 'line-j',
        type: 'LINE',
        start: { x: 10, y: 10.4 },
        end: { x: 30, y: 10.4 },
        isConstruction: false,
      };

      const res = joinCurveEndpoints({ 'arc-j': arc, 'line-j': line }, {}, ['arc-j', 'line-j'], { maxGap: 1.0 });
      expect(res.success).toBe(true);
      expect(res.newConstraints.length).toBe(1);
      expect(res.newConstraints[0].type).toBe('COINCIDENT');
    });

    it('支援共線直線合併 (mergeCollinear = true) 為單一直線', async () => {
      const line1: SketchLineEntity = { id: 'cl1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isConstruction: false };
      const line2: SketchLineEntity = { id: 'cl2', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 25, y: 0 }, isConstruction: false };

      const res = joinCurveEndpoints({ cl1: line1, cl2: line2 }, {}, ['cl1', 'cl2'], { maxGap: 1.0, mergeCollinear: true });
      expect(res.success).toBe(true);
      expect(res.mergedEntity).toBeDefined();
      expect(res.removedEntityIds).toEqual(['cl1', 'cl2']);

      const merged = res.mergedEntity as SketchLineEntity;
      expect(merged.start.x).toBeCloseTo(0, 5);
      expect(merged.start.y).toBeCloseTo(0, 5);
      expect(merged.end.x).toBeCloseTo(25, 5);
      expect(merged.end.y).toBeCloseTo(0, 5);
    });
  });

  describe('5. Clipboard (同草圖與跨草圖 Copy / Cut / Paste) 整合測試', () => {
    it('支援複製帶有內部約束的圖元群組，並在新草圖貼上時保留約束拓撲且求解無衝突', async () => {
      const store = useSketchStore.getState();

      // 1. 在草圖 1 中建立兩條垂直且首尾重合的線段
      store.startSketch('sketch-1', 'plane-front', SKETCH_PLANE_FRONT);

      const l1: SketchLineEntity = { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 30, y: 0 }, isConstruction: false };
      const l2: SketchLineEntity = { id: 'l2', type: 'LINE', start: { x: 30, y: 0 }, end: { x: 30, y: 20 }, isConstruction: false };

      store.addEntities([l1, l2]);
      store.addConstraints([
        {
          id: 'c-coin',
          type: 'COINCIDENT',
          targets: [{ entityId: 'l1', subIndex: 1 }, { entityId: 'l2', subIndex: 0 }],
          isDriving: true,
          isActive: true,
        },
        {
          id: 'c-perp',
          type: 'PERPENDICULAR',
          targets: [{ entityId: 'l1', subIndex: -1 }, { entityId: 'l2', subIndex: -1 }],
          isDriving: true,
          isActive: true,
        },
      ]);

      // 2. 選取兩條線段並執行複製
      store.selectEntities(['l1', 'l2']);
      store.copySelectedEntities();

      expect(useSketchStore.getState().sketchClipboard).not.toBeNull();
      expect(useSketchStore.getState().sketchClipboard?.entities.length).toBe(2);
      expect(useSketchStore.getState().sketchClipboard?.constraints.length).toBe(2);

      // 3. 退出草圖 1，進入全新的草圖 2 (跨草圖工作流)
      store.exitSketch();
      expect(useSketchStore.getState().sketchClipboard).not.toBeNull(); // 退出時剪貼簿狀態必須持久保留！

      store.startSketch('sketch-2', 'plane-top');
      expect(Object.keys(useSketchStore.getState().entities).length).toBe(0);

      // 4. 呼叫 pasteEntities 貼上至草圖 2
      const pastedIds = await store.pasteEntities({ x: 15, y: 25 });
      expect(pastedIds.length).toBe(2);
      expect(pastedIds[0]).not.toBe('l1');
      expect(pastedIds[1]).not.toBe('l2');

      const currentEntities = useSketchStore.getState().entities;
      const currentConstraints = useSketchStore.getState().constraints;

      expect(Object.keys(currentEntities).length).toBe(2);
      expect(Object.keys(currentConstraints).length).toBe(2);

      // 檢查貼上之新線段座標已精確偏移 (15, 25)
      const pastedL1 = currentEntities[pastedIds[0]] as SketchLineEntity;
      expect(pastedL1.start.x).toBeCloseTo(15, 5);
      expect(pastedL1.start.y).toBeCloseTo(25, 5);

      // 檢查內部重合與垂直約束正確重新綁定至新圖元 ID
      const newConstraintsList = Object.values(currentConstraints);
      const coin = newConstraintsList.find((c) => c.type === 'COINCIDENT');
      const perp = newConstraintsList.find((c) => c.type === 'PERPENDICULAR');

      expect(coin).toBeDefined();
      expect(perp).toBeDefined();
      expect(coin?.targets[0].entityId).toBe(pastedIds[0]);
      expect(coin?.targets[1].entityId).toBe(pastedIds[1]);

      // 5. 送入真實 PlaneGCS 求解，驗證求解狀態成功
      const solveRes = solver.solve(currentEntities, currentConstraints);
      expect(solveRes.status).not.toBe('OVER_CONSTRAINED');
      expect(solveRes.status).not.toBe('FAILED');
    });

    it('支援 cutSelectedEntities 剪下圖元並於同草圖貼上', async () => {
      const store = useSketchStore.getState();
      store.startSketch('sketch-cut', 'plane-front');

      const pt: SketchPointEntity = { id: 'p-cut', type: 'POINT', position: { x: 5, y: 5 }, isConstruction: false };
      store.addEntity(pt);
      store.selectEntity(pt.id);

      store.cutSelectedEntities();
      expect(useSketchStore.getState().entities['p-cut']).toBeUndefined(); // 原圖元已刪除
      expect(useSketchStore.getState().sketchClipboard?.entities.length).toBe(1);

      const pasted = await store.pasteEntities({ x: 10, y: 10 });
      expect(pasted.length).toBe(1);
      const newPt = useSketchStore.getState().entities[pasted[0]] as SketchPointEntity;
      expect(newPt.position.x).toBeCloseTo(15, 5);
      expect(newPt.position.y).toBeCloseTo(15, 5);
    });
  });
});
