import { describe, it, expect } from 'vitest';
import {
  FilletChamferTool,
  computeFillet,
  computeChamfer,
  findFilletableCorners,
} from '../tools/FilletChamferTool';
import {
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
  SketchEntity,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';
import { loadRealOCCT } from '../../workers/__tests__/helpers/loadRealOCCT';
import { makeWireFaces } from '../../workers/cad/operations/makeWireFace';
import { OCCTScope } from '../../workers/cad/OCCTScope';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';

describe('Sketch Fillet & Chamfer Geometric Engine & Constraint Migration', () => {
  // 建立標準 100x100 逆時針封閉矩形與約束
  function create100x100Rectangle() {
    const l1: SketchLineEntity = {
      id: 'rect-l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 100, y: 0 },
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'rect-l2',
      type: 'LINE',
      start: { x: 100, y: 0 },
      end: { x: 100, y: 100 },
      isConstruction: false,
    };
    const l3: SketchLineEntity = {
      id: 'rect-l3',
      type: 'LINE',
      start: { x: 100, y: 100 },
      end: { x: 0, y: 100 },
      isConstruction: false,
    };
    const l4: SketchLineEntity = {
      id: 'rect-l4',
      type: 'LINE',
      start: { x: 0, y: 100 },
      end: { x: 0, y: 0 },
      isConstruction: false,
    };

    const constraints: Record<string, SketchConstraint> = {
      'c-coinc-1-2': {
        id: 'c-coinc-1-2',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'rect-l1', subIndex: 1 },
          { entityId: 'rect-l2', subIndex: 0 },
        ],
        isDriving: true,
      },
      'c-coinc-2-3': {
        id: 'c-coinc-2-3',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'rect-l2', subIndex: 1 },
          { entityId: 'rect-l3', subIndex: 0 },
        ],
        isDriving: true,
      },
      'c-coinc-3-4': {
        id: 'c-coinc-3-4',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'rect-l3', subIndex: 1 },
          { entityId: 'rect-l4', subIndex: 0 },
        ],
        isDriving: true,
      },
      'c-coinc-4-1': {
        id: 'c-coinc-4-1',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'rect-l4', subIndex: 1 },
          { entityId: 'rect-l1', subIndex: 0 },
        ],
        isDriving: true,
      },
      'c-horiz-1': {
        id: 'c-horiz-1',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'rect-l1', subIndex: -1 }],
        isDriving: true,
      },
      'c-vert-2': {
        id: 'c-vert-2',
        type: 'VERTICAL',
        targets: [{ entityId: 'rect-l2', subIndex: -1 }],
        isDriving: true,
      },
      'c-horiz-3': {
        id: 'c-horiz-3',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'rect-l3', subIndex: -1 }],
        isDriving: true,
      },
      'c-vert-4': {
        id: 'c-vert-4',
        type: 'VERTICAL',
        targets: [{ entityId: 'rect-l4', subIndex: -1 }],
        isDriving: true,
      },
    };

    const entities: Record<string, SketchEntity> = {
      [l1.id]: l1,
      [l2.id]: l2,
      [l3.id]: l3,
      [l4.id]: l4,
    };

    return { l1, l2, l3, l4, entities, constraints };
  }

  describe('1. Corner Detection', () => {
    it('detects all 4 shared corners of a 100x100 rectangle', () => {
      const { entities } = create100x100Rectangle();
      const corners = findFilletableCorners(entities);
      expect(corners).toHaveLength(4);

      const cornerPoints = corners.map((c) => ({
        x: Math.round(c.point.x),
        y: Math.round(c.point.y),
      }));

      expect(cornerPoints).toContainEqual({ x: 100, y: 0 });
      expect(cornerPoints).toContainEqual({ x: 100, y: 100 });
      expect(cornerPoints).toContainEqual({ x: 0, y: 100 });
      expect(cornerPoints).toContainEqual({ x: 0, y: 0 });
    });
  });

  describe('2. Single Corner Fillet Calculation & Constraints Migration', () => {
    it('computes R=10 fillet on corner (100, 0) and generates valid arc and constraints', () => {
      const { l1, l2, constraints } = create100x100Rectangle();
      const res = computeFillet(l1, l2, 10, constraints, { preserveCorner: true });
      expect(res).not.toBeNull();
      if (!res) return;

      const { newArc, trimmedLines, newConstraints, migratedConstraints } = res;

      expect(newArc.type).toBe('ARC');
      expect(newArc.radius).toBeCloseTo(10, 5);
      expect(newArc.center.x).toBeCloseTo(90, 5);
      expect(newArc.center.y).toBeCloseTo(10, 5);

      // 檢查弧端點
      const pStart = arcStartPoint(newArc);
      const pEnd = arcEndPoint(newArc);
      expect(pStart.x).toBeCloseTo(90, 4);
      expect(pStart.y).toBeCloseTo(0, 4);
      expect(pEnd.x).toBeCloseTo(100, 4);
      expect(pEnd.y).toBeCloseTo(10, 4);

      // 檢查裁切後的線段端點
      const tLine1 = trimmedLines[0];
      const tLine2 = trimmedLines[1];
      expect(tLine1.start).toEqual({ x: 0, y: 0 });
      expect(tLine1.end.x).toBeCloseTo(90, 4);
      expect(tLine1.end.y).toBeCloseTo(0, 4);

      expect(tLine2.start.x).toBeCloseTo(100, 4);
      expect(tLine2.start.y).toBeCloseTo(10, 4);
      expect(tLine2.end).toEqual({ x: 100, y: 100 });

      // 檢查端點無縫密合 (< 1e-6)
      const d1 = Math.hypot(tLine1.end.x - pStart.x, tLine1.end.y - pStart.y);
      const d2 = Math.hypot(tLine2.start.x - pEnd.x, tLine2.start.y - pEnd.y);
      expect(d1).toBeLessThan(1e-6);
      expect(d2).toBeLessThan(1e-6);

      // 檢查約束遷移
      // 原 HORIZONTAL 和 VERTICAL 必須存在於 migratedConstraints
      const horiz = migratedConstraints.find((c) => c.type === 'HORIZONTAL');
      const vert = migratedConstraints.find((c) => c.type === 'VERTICAL');
      expect(horiz).toBeDefined();
      expect(vert).toBeDefined();

      // 原兩線在 (100, 0) 的 COINCIDENT 應被移除，並新增弧與線的 COINCIDENT
      const coincCorner = migratedConstraints.find((c) => c.id === 'c-coinc-1-2');
      expect(coincCorner).toBeUndefined();

      const newCoincs = newConstraints.filter((c) => c.type === 'COINCIDENT');
      expect(newCoincs).toHaveLength(2);

      const newTangents = newConstraints.filter((c) => c.type === 'TANGENT');
      expect(newTangents).toHaveLength(2);

      const radiusDist = newConstraints.find((c) => c.type === 'DISTANCE');
      expect(radiusDist).toBeDefined();
      expect(radiusDist?.value).toBe(10);
    });
  });

  describe('3. Sequential 4-Corner Fillet on 100x100 Rectangle & Loop Closure', () => {
    it('fillets all 4 corners with R=10 and forms a closed continuous 8-piece loop', () => {
      const { entities, constraints } = create100x100Rectangle();

      let currentEntities: Record<string, SketchEntity> = { ...entities };
      let currentConstraints: Record<string, SketchConstraint> = { ...constraints };

      const cornerSequence = [
        { l1: 'rect-l1', l2: 'rect-l2' },
        { l1: 'rect-l2', l2: 'rect-l3' },
        { l1: 'rect-l3', l2: 'rect-l4' },
        { l1: 'rect-l4', l2: 'rect-l1' },
      ];

      const createdArcs: SketchArcEntity[] = [];

      for (const pair of cornerSequence) {
        const line1 = currentEntities[pair.l1] as SketchLineEntity;
        const line2 = currentEntities[pair.l2] as SketchLineEntity;
        const res = FilletChamferTool.executeFillet(line1, line2, 10, currentConstraints);
        expect(res).not.toBeNull();
        if (!res) continue;

        for (const tl of res.trimmedLines) {
          currentEntities[tl.id] = tl;
        }
        currentEntities[res.newArc.id] = res.newArc;
        createdArcs.push(res.newArc);

        const nextC: Record<string, SketchConstraint> = {};
        for (const mc of res.migratedConstraints) nextC[mc.id] = mc;
        for (const nc of res.newConstraints) nextC[nc.id] = nc;
        currentConstraints = nextC;
      }

      // 總共應有 4 條線段 + 4 個圓弧 = 8 個圖元
      const allEnts = Object.values(currentEntities);
      expect(allEnts).toHaveLength(8);
      expect(createdArcs).toHaveLength(4);

      const lines = allEnts.filter((e): e is SketchLineEntity => e.type === 'LINE');
      expect(lines).toHaveLength(4);

      // 每條線段縮短至 80 mm
      for (const l of lines) {
        const len = Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y);
        expect(len).toBeCloseTo(80, 4);
      }

      // 4 個圓弧半徑均為 10 mm
      for (const a of createdArcs) {
        expect(a.radius).toBeCloseTo(10, 5);
      }

      // 驗證原本 4 條線的水平/垂直約束完全保留
      const horizConstraints = Object.values(currentConstraints).filter((c) => c.type === 'HORIZONTAL');
      const vertConstraints = Object.values(currentConstraints).filter((c) => c.type === 'VERTICAL');
      expect(horizConstraints).toHaveLength(2);
      expect(vertConstraints).toHaveLength(2);

      // 驗證首尾接合封閉性 (8 頂點距離小於 1e-6)
      const orderedLoop: SketchEntity[] = [
        currentEntities['rect-l1'],
        createdArcs[0],
        currentEntities['rect-l2'],
        createdArcs[1],
        currentEntities['rect-l3'],
        createdArcs[2],
        currentEntities['rect-l4'],
        createdArcs[3],
      ];

      for (let i = 0; i < 8; i++) {
        const curr = orderedLoop[i];
        const next = orderedLoop[(i + 1) % 8];

        const pCurrEnd =
          curr.type === 'LINE'
            ? (curr as SketchLineEntity).end
            : arcEndPoint(curr as SketchArcEntity);
        const pNextStart =
          next.type === 'LINE'
            ? (next as SketchLineEntity).start
            : arcStartPoint(next as SketchArcEntity);

        const gap = Math.hypot(pCurrEnd.x - pNextStart.x, pCurrEnd.y - pNextStart.y);
        expect(gap).toBeLessThan(1e-5);
      }
    });

    it('generates a valid closed TopoDS_Face via makeWireFaces in OCCT WASM', async () => {
      const oc = await loadRealOCCT();
      const scope = new OCCTScope();

      try {
        const { entities, constraints } = create100x100Rectangle();
        let currentEntities: Record<string, SketchEntity> = { ...entities };
        let currentConstraints: Record<string, SketchConstraint> = { ...constraints };

        const cornerSequence = [
          { l1: 'rect-l1', l2: 'rect-l2' },
          { l1: 'rect-l2', l2: 'rect-l3' },
          { l1: 'rect-l3', l2: 'rect-l4' },
          { l1: 'rect-l4', l2: 'rect-l1' },
        ];

        for (const pair of cornerSequence) {
          const line1 = currentEntities[pair.l1] as SketchLineEntity;
          const line2 = currentEntities[pair.l2] as SketchLineEntity;
          const res = FilletChamferTool.executeFillet(line1, line2, 10, currentConstraints);
          if (!res) continue;
          for (const tl of res.trimmedLines) currentEntities[tl.id] = tl;
          currentEntities[res.newArc.id] = res.newArc;
          const nextC: Record<string, SketchConstraint> = {};
          for (const mc of res.migratedConstraints) nextC[mc.id] = mc;
          for (const nc of res.newConstraints) nextC[nc.id] = nc;
          currentConstraints = nextC;
        }

        const faces = makeWireFaces(
          oc,
          Object.values(currentEntities),
          SKETCH_PLANE_FRONT,
          scope
        );

        expect(faces).toHaveLength(1);
        expect(faces[0].IsNull()).toBe(false);
      } finally {
        scope.dispose();
      }
    });
  });

  describe('4. Chamfer Calculation & Modes', () => {
    it('computes Equal Distance chamfer with d=10 on 90 degree corner', () => {
      const { l1, l2, constraints } = create100x100Rectangle();
      const res = computeChamfer(l1, l2, 10, 10, constraints);
      expect(res).not.toBeNull();
      if (!res) return;

      const { newChamferLine, trimmedLines, newConstraints } = res;

      expect(newChamferLine.type).toBe('LINE');
      const chamferLen = Math.hypot(
        newChamferLine.end.x - newChamferLine.start.x,
        newChamferLine.end.y - newChamferLine.start.y
      );
      // 10 * sqrt(2) ≈ 14.1421
      expect(chamferLen).toBeCloseTo(10 * Math.SQRT2, 4);

      // 端點接合
      expect(trimmedLines[0].end).toEqual(newChamferLine.start);
      expect(trimmedLines[1].start).toEqual(newChamferLine.end);

      const coincs = newConstraints.filter((c) => c.type === 'COINCIDENT');
      expect(coincs).toHaveLength(2);
    });

    it('computes Angle-Distance chamfer with d1=10, angle=30 deg', () => {
      const { l1, l2, constraints } = create100x100Rectangle();
      const d1 = 10;
      const d2 = d1 * Math.tan((30 * Math.PI) / 180); // ≈ 5.7735
      const res = computeChamfer(l1, l2, d1, d2, constraints);
      expect(res).not.toBeNull();
      if (!res) return;

      const { newChamferLine, trimmedLines } = res;
      expect(trimmedLines[0].end.x).toBeCloseTo(90, 4);
      expect(trimmedLines[0].end.y).toBeCloseTo(0, 4);

      expect(trimmedLines[1].start.x).toBeCloseTo(100, 4);
      expect(trimmedLines[1].start.y).toBeCloseTo(d2, 4);

      const chamferLen = Math.hypot(
        newChamferLine.end.x - newChamferLine.start.x,
        newChamferLine.end.y - newChamferLine.start.y
      );
      expect(chamferLen).toBeCloseTo(Math.hypot(d1, d2), 4);
    });

    it('solves preserveCorner Fillet and Chamfer on a fully constrained 100x100 rectangle with DOF = 0 and 0 conflicts', async () => {
      const solver = new PlaneGCSSolver();
      await solver.init();

      try {
        // 1. 建立完全約束之 100x100 矩形 (原點鎖定 + 寬 100 + 高 100)
        const base = create100x100Rectangle();
        base.constraints['c-fix-origin'] = {
          id: 'c-fix-origin',
          type: 'FIXED',
          targets: [{ entityId: 'rect-l1', subIndex: 0 }],
          isDriving: true,
        };
        base.constraints['c-dist-w'] = {
          id: 'c-dist-w',
          type: 'DISTANCE',
          targets: [{ entityId: 'rect-l1' }],
          value: 100,
          isDriving: true,
        };
        base.constraints['c-dist-h'] = {
          id: 'c-dist-h',
          type: 'DISTANCE',
          targets: [{ entityId: 'rect-l2' }],
          value: 100,
          isDriving: true,
        };

        // 2. 在 (100, 0) 執行 preserveCorner: true 之 R=15 圓角
        const filletRes = computeFillet(base.l1, base.l2, 15, base.constraints, {
          preserveCorner: true,
        });
        expect(filletRes).not.toBeNull();
        expect(filletRes!.virtualCornerPoint).toBeDefined();

        const filletEnts: Record<string, SketchEntity> = { ...base.entities };
        for (const tl of filletRes!.trimmedLines) filletEnts[tl.id] = tl;
        filletEnts[filletRes!.newArc.id] = filletRes!.newArc;
        if (filletRes!.virtualCornerPoint) {
          filletEnts[filletRes!.virtualCornerPoint.id] = filletRes!.virtualCornerPoint;
        }

        const filletConstraints: Record<string, SketchConstraint> = {};
        for (const mc of filletRes!.migratedConstraints) filletConstraints[mc.id] = mc;
        for (const nc of filletRes!.newConstraints) filletConstraints[nc.id] = nc;

        const solvedFillet = solver.solve(filletEnts, filletConstraints);
        expect(solvedFillet.status).toBe('FULLY_CONSTRAINED');
        expect(solvedFillet.dof).toBe(0);
        expect(solvedFillet.conflictingConstraints).toHaveLength(0);
        expect(solvedFillet.redundantConstraints).toHaveLength(0);

        // 驗證外框總高 (rect-l3 的 y 座標) 仍保持 100 mm
        const solvedL3 = solvedFillet.entities['rect-l3'] as SketchLineEntity;
        expect(solvedL3.start.y).toBeCloseTo(100, 4);
        expect(solvedL3. start.x).toBeCloseTo(100, 4);

        // 3. 在另一組完全約束矩形上執行 preserveCorner: true 之 10x10 倒角並驗證零衝突與 DOF = 0
        const baseChamfer = create100x100Rectangle();
        baseChamfer.constraints['c-fix-origin'] = {
          id: 'c-fix-origin',
          type: 'FIXED',
          targets: [{ entityId: 'rect-l1', subIndex: 0 }],
          isDriving: true,
        };
        baseChamfer.constraints['c-dist-w'] = {
          id: 'c-dist-w',
          type: 'DISTANCE',
          targets: [{ entityId: 'rect-l1' }],
          value: 100,
          isDriving: true,
        };
        baseChamfer.constraints['c-dist-h'] = {
          id: 'c-dist-h',
          type: 'DISTANCE',
          targets: [{ entityId: 'rect-l2' }],
          value: 100,
          isDriving: true,
        };

        const chamferRes = computeChamfer(baseChamfer.l1, baseChamfer.l2, 12, 12, baseChamfer.constraints, {
          preserveCorner: true,
        });
        expect(chamferRes).not.toBeNull();
        expect(chamferRes!.virtualCornerPoint).toBeDefined();

        const chamferEnts: Record<string, SketchEntity> = { ...baseChamfer.entities };
        for (const tl of chamferRes!.trimmedLines) chamferEnts[tl.id] = tl;
        chamferEnts[chamferRes!.newChamferLine.id] = chamferRes!.newChamferLine;
        if (chamferRes!.virtualCornerPoint) {
          chamferEnts[chamferRes!.virtualCornerPoint.id] = chamferRes!.virtualCornerPoint;
        }

        const chamferConstraints: Record<string, SketchConstraint> = {};
        for (const mc of chamferRes!.migratedConstraints) chamferConstraints[mc.id] = mc;
        for (const nc of chamferRes!.newConstraints) chamferConstraints[nc.id] = nc;

        const solvedChamfer = solver.solve(chamferEnts, chamferConstraints);
        expect(solvedChamfer.status).toBe('FULLY_CONSTRAINED');
        expect(solvedChamfer.dof).toBe(0);
        expect(solvedChamfer.conflictingConstraints).toHaveLength(0);
        expect(solvedChamfer.redundantConstraints).toHaveLength(0);
      } finally {
        solver.dispose();
      }
    });
  });

  describe('5. Edge Cases & Degenerate Handling', () => {
    it('returns null if fillet radius exceeds line length', () => {
      const { l1, l2, constraints } = create100x100Rectangle();
      // 半徑 120 超過線長 100
      const res = computeFillet(l1, l2, 120, constraints);
      expect(res).toBeNull();
    });

    it('returns null if lines are parallel or collinear', () => {
      const parallel1: SketchLineEntity = {
        id: 'p1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
        isConstruction: false,
      };
      const parallel2: SketchLineEntity = {
        id: 'p2',
        type: 'LINE',
        start: { x: 0, y: 10 },
        end: { x: 100, y: 10 },
        isConstruction: false,
      };
      const res = computeFillet(parallel1, parallel2, 10);
      expect(res).toBeNull();
    });

    it('returns null if chamfer distance exceeds line length', () => {
      const { l1, l2, constraints } = create100x100Rectangle();
      const res = computeChamfer(l1, l2, 150, 150, constraints);
      expect(res).toBeNull();
    });
  });

  describe('6. Task 3.65 (DEBT-308-3-01): Line+Arc preserveCorner 圓弧半徑保留與四角連圓無冗餘收斂', () => {
    it('preserves single-target ARC radius DISTANCE constraint when preserveCorner = true', () => {
      const yOut10 = Math.sqrt(46 * 46 - 100);
      const arcOut: SketchArcEntity = {
        id: 'arc-out',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 46,
        startAngle: Math.atan2(yOut10, 10),
        endAngle: Math.atan2(yOut10, -10),
        isConstruction: false,
      };
      const lineR: SketchLineEntity = {
        id: 'line-r',
        type: 'LINE',
        start: { x: 10, y: Math.sqrt(18 * 18 - 100) },
        end: { x: 10, y: yOut10 },
        isConstruction: false,
      };
      const constraints: Record<string, SketchConstraint> = {
        'c-rad-out': {
          id: 'c-rad-out',
          type: 'DISTANCE',
          targets: [{ entityId: 'arc-out', subIndex: -1 }],
          value: 46,
          isDriving: true,
        },
        'c-vert-r': {
          id: 'c-vert-r',
          type: 'VERTICAL',
          targets: [{ entityId: 'line-r', subIndex: -1 }],
          isDriving: true,
        },
        'c-coinc': {
          id: 'c-coinc',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'line-r', subIndex: 1 },
            { entityId: 'arc-out', subIndex: 0 },
          ],
          isDriving: true,
        },
      };

      const res = computeFillet(lineR, arcOut, 10, constraints, {
        preserveCorner: true,
        hintPoint: { x: 10, y: yOut10 },
      });
      expect(res).not.toBeNull();
      const migratedRad = res!.migratedConstraints.find((c) => c.id === 'c-rad-out');
      expect(migratedRad).toBeDefined();
      expect(migratedRad!.targets).toEqual([{ entityId: 'arc-out', subIndex: -1 }]);
      expect(migratedRad!.value).toBe(46);
    });

    it('solves all 4 sequential Line+Arc corners (R10x2, R5x2) with preserveCorner=true without redundant or conflicting constraints', async () => {
      // 對應 308-3 進料筒標準輪廓：右側 X>0 同心弧 R46/R18 與 X=10 上下兩條垂直線交會，施作 R10×2、R5×2 圓角
      const yOut10 = Math.sqrt(46 * 46 - 100);
      const yIn10 = Math.sqrt(18 * 18 - 100);
      const yOut5 = Math.sqrt(46 * 46 - 25);
      const yIn5 = Math.sqrt(18 * 18 - 25);
      let entities: Record<string, SketchEntity> = {
        arcOut: {
          id: 'arcOut',
          type: 'ARC',
          center: { x: 0, y: 0 },
          radius: 46,
          startAngle: Math.atan2(-yOut5, 5),
          endAngle: Math.atan2(yOut5, 5),
          isConstruction: false,
        },
        arcIn: {
          id: 'arcIn',
          type: 'ARC',
          center: { x: 0, y: 0 },
          radius: 18,
          startAngle: Math.atan2(-yIn5, 5),
          endAngle: Math.atan2(yIn5, 5),
          isConstruction: false,
        },
        lTop: {
          id: 'lTop',
          type: 'LINE',
          start: { x: 10, y: 49 },
          end: { x: 10, y: 11 },
          isConstruction: false,
        },
        lBot: {
          id: 'lBot',
          type: 'LINE',
          start: { x: 10, y: -11 },
          end: { x: 10, y: -49 },
          isConstruction: false,
        },
      };
      let constraints: Record<string, SketchConstraint> = {
        fOut: { id: 'fOut', type: 'FIXED', targets: [{ entityId: 'arcOut', subIndex: 2 }], isDriving: true },
        fIn: { id: 'fIn', type: 'FIXED', targets: [{ entityId: 'arcIn', subIndex: 2 }], isDriving: true },
        dOut: { id: 'dOut', type: 'DISTANCE', value: 46, targets: [{ entityId: 'arcOut', subIndex: -1 }], isDriving: true },
        dIn: { id: 'dIn', type: 'DISTANCE', value: 18, targets: [{ entityId: 'arcIn', subIndex: -1 }], isDriving: true },
        vTop: { id: 'vTop', type: 'VERTICAL', targets: [{ entityId: 'lTop', subIndex: -1 }], isDriving: true },
        vBot: { id: 'vBot', type: 'VERTICAL', targets: [{ entityId: 'lBot', subIndex: -1 }], isDriving: true },
      };

      const solver = new PlaneGCSSolver();
      await solver.init();
      try {
        const corners: Array<[string, string, number, { x: number; y: number }]> = [
          ['lTop', 'arcOut', 10, { x: 10, y: yOut10 }],
          ['lTop', 'arcIn', 5, { x: 10, y: yIn10 }],
          ['lBot', 'arcIn', 5, { x: 10, y: -yIn10 }],
          ['lBot', 'arcOut', 10, { x: 10, y: -yOut10 }],
        ];
        for (const [e1Id, e2Id, r, hintPoint] of corners) {
          const e1 = entities[e1Id] as SketchLineEntity | SketchArcEntity;
          const e2 = entities[e2Id] as SketchLineEntity | SketchArcEntity;
          const res = computeFillet(e1, e2, r, constraints, { preserveCorner: true, hintPoint });
          expect(res).not.toBeNull();
          entities = { ...entities, [res!.newArc.id]: res!.newArc };
          for (const te of res!.trimmedEntities ?? res!.trimmedLines) {
            entities[te.id] = te;
          }
          if (res!.virtualCornerPoint) {
            entities[res!.virtualCornerPoint.id] = res!.virtualCornerPoint;
          }
          constraints = {};
          for (const mc of res!.migratedConstraints) constraints[mc.id] = mc;
          for (const nc of res!.newConstraints) constraints[nc.id] = nc;

          const solveRes = await solver.solve(entities, constraints);
          expect(solveRes.status).not.toBe('FAILED');
          expect(solveRes.status).not.toBe('OVER_CONSTRAINED');
          expect(solveRes.conflictingConstraints).toHaveLength(0);
          expect(solveRes.redundantConstraints).toHaveLength(0);
          entities = solveRes.entities;
        }

        expect((entities['arcOut'] as SketchArcEntity).radius).toBeCloseTo(46, 3);
        expect((entities['arcIn'] as SketchArcEntity).radius).toBeCloseTo(18, 3);

        const oc = await loadRealOCCT();
        const scope = new OCCTScope();
        try {
          const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
          expect(faces).toHaveLength(1);
        } finally {
          scope.dispose();
        }
      } finally {
        solver.dispose();
      }
    });
  });
});
