/**
 * Task 3.35：2D 草圖複合曲線編輯工具鏈全面升級整合測試
 * File: FreeWebCad/src/viewport/__tests__/compoundCurveToolsRemediation.test.ts
 *
 * 覆蓋範圍：
 * - P1-02 (U-2D-03): OffsetEntitiesTool 線弧混合有向拓撲鏈、外凸 R+d / 內凹 R-d 與相鄰交點閉合 + 約束求解
 * - P1-11: OffsetEntitiesTool 雙向 ARC 封口正確切線方向（垂直/水平/斜線/圓弧皆非共線半圓）
 * - P1-03 (U-2D-06): FilletChamferTool 分離雙弧、虛擬延伸線弧與虛擬延伸雙線圓角（自動延展/修剪弧角）
 * - P1-10 (N-08) & P2-05: PowerTrimTool / ExtendSplitTool 對 SLOT 展開求交切割延伸分割，以及中心矩形/多邊形修剪後去冗餘衝突
 * - P2-04: ExtendSplitTool.splitEntity 整圓分割外部 TANGENT / POINT_ON_CURVE 依接觸角度精準遷移至 arcA / arcB
 * - P2-03 & P2-02: MirrorEntitiesTool DSU 生成樹消弭過定義、PatternEntitiesTool 環狀陣列中心關聯約束與 dragSolve
 * - P3-01 (U-2D-04) & P3-02: Offset/Fillet 即時預覽訂閱通道與失敗具體原因診斷
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import { computeSketchDiagnostics } from '../SketchDiagnostics';
import {
  arcStartPoint,
  arcEndPoint,
  isAngleBetweenCCW,
  generateRoundedRectangle,
  generateCenterRectangle,
  generateRegularPolygon,
} from '../../utils/sketchGeometry';
import { decomposeStraightSlot } from '../generators/slotDecomposer';
import {
  OffsetEntitiesTool,
  chainAndOrderMixedCurves,
  OffsetPreviewConfig,
} from '../tools/OffsetEntitiesTool';
import {
  FilletChamferTool,
  FilletChamferPreviewState,
} from '../tools/FilletChamferTool';
import { PowerTrimTool } from '../tools/PowerTrimTool';
import { ExtendSplitTool } from '../tools/ExtendSplitTool';
import { MirrorEntitiesTool } from '../tools/MirrorEntitiesTool';
import { PatternEntitiesTool } from '../tools/PatternEntitiesTool';
import type {
  Point2D,
  SketchEntity,
  SketchPointEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchSlotEntity,
  SketchConstraint,
} from '../../types/sketch';

function arrToRecord<T extends { id: string }>(items: T[]): Record<string, T> {
  const rec: Record<string, T> = {};
  for (const item of items) rec[item.id] = item;
  return rec;
}

function endpointAt(ent: SketchLineEntity | SketchArcEntity, subIndex: 0 | 1): Point2D {
  if (ent.type === 'LINE') return subIndex === 0 ? ent.start : ent.end;
  return subIndex === 0 ? arcStartPoint(ent) : arcEndPoint(ent);
}

describe('Task 3.35: Compound Curve Editing Toolchain Remediation', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  // ============================================================================
  // 1. P1-02 (U-2D-03): Mixed LINE+ARC Offset chain ordering, closure & solve
  // ============================================================================
  describe('P1-02 (U-2D-03): Mixed LINE+ARC Offset Topology Chain & Closure', () => {
    it('chains and offsets a rounded rectangle smoothly outward without breaks or conflicts', () => {
      const rrect = generateRoundedRectangle({ x: 0, y: 0 }, { x: 60, y: 40 }, 8);
      const allEntities = arrToRecord(rrect.entities);
      const curves = rrect.entities.filter(
        (e): e is SketchLineEntity | SketchArcEntity =>
          (e.type === 'LINE' || e.type === 'ARC') && !e.isConstruction
      );
      expect(curves.length).toBe(8);

      const chains = chainAndOrderMixedCurves(curves);
      expect(chains.length).toBe(1);
      expect(chains[0].isClosed).toBe(true);
      expect(chains[0].segments.length).toBe(8);

      // 嘗試向外等距 +5 mm（依外框簽署面積方向自動判斷向外或向內；檢驗兩者之一為 R+5 且閉合）
      const resPos = OffsetEntitiesTool.execute(curves, { distance: 5 });
      const resNeg = OffsetEntitiesTool.execute(curves, { distance: -5 });

      const posArcs = resPos.newEntities.filter((e): e is SketchArcEntity => e.type === 'ARC');
      const negArcs = resNeg.newEntities.filter((e): e is SketchArcEntity => e.type === 'ARC');
      expect(posArcs.length).toBe(4);
      expect(negArcs.length).toBe(4);

      const outerRes = posArcs[0].radius > 10 ? resPos : resNeg;
      const innerRes = posArcs[0].radius < 10 ? resPos : resNeg;
      expect((outerRes.newEntities.find((e) => e.type === 'ARC') as SketchArcEntity).radius).toBeCloseTo(13, 3);
      expect((innerRes.newEntities.find((e) => e.type === 'ARC') as SketchArcEntity).radius).toBeCloseTo(3, 3);

      // 驗證外等距曲線閉合連續性 (< 1e-4) 且產生 COINCIDENT / TANGENT 約束
      const outerCurves = outerRes.newEntities.filter(
        (e): e is SketchLineEntity | SketchArcEntity => e.type === 'LINE' || e.type === 'ARC'
      );
      expect(outerCurves.length).toBe(8);

      const coincs = outerRes.newConstraints.filter((c) => c.type === 'COINCIDENT');
      const tangs = outerRes.newConstraints.filter((c) => c.type === 'TANGENT');
      expect(coincs.length).toBeGreaterThanOrEqual(8);
      expect(tangs.length).toBeGreaterThanOrEqual(8);

      for (const cc of coincs) {
        const [t0, t1] = cc.targets;
        const e0 = outerCurves.find((e) => e.id === t0.entityId);
        const e1 = outerCurves.find((e) => e.id === t1.entityId);
        expect(e0 && e1).toBeTruthy();
        if (e0 && e1 && (t0.subIndex === 0 || t0.subIndex === 1) && (t1.subIndex === 0 || t1.subIndex === 1)) {
          const p0 = endpointAt(e0, t0.subIndex);
          const p1 = endpointAt(e1, t1.subIndex);
          expect(Math.hypot(p0.x - p1.x, p0.y - p1.y)).toBeLessThan(1e-3);
        }
      }

      // 丟入真實 PlaneGCSSolver 驗證無衝突且無冗餘
      const solveEntities: Record<string, SketchEntity> = {
        ...allEntities,
        ...arrToRecord(outerRes.newEntities),
      };
      const solveConstraints: Record<string, SketchConstraint> = {
        ...arrToRecord(rrect.constraints),
        ...arrToRecord(outerRes.newConstraints),
      };
      const solved = solver.solve(solveEntities, solveConstraints);
      expect(solved.status).not.toBe('FAILED');
      expect(solved.conflictingConstraints.length).toBe(0);
      expect(solved.redundantConstraints.length).toBe(0);
    });

    it('handles mixed convex and concave arcs along an open U-channel chain', () => {
      // U-channel open chain: L1 -> convex arc (center (20, 10), R=10, -pi/2 -> 0) ->
      // L2 -> concave notch arc (center (40, 20), R=10, pi -> 3pi/2) -> L3
      const l1: SketchLineEntity = {
        id: 'u-l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 20, y: 0 },
        isConstruction: false,
      };
      const aConvex: SketchArcEntity = {
        id: 'u-a-convex',
        type: 'ARC',
        center: { x: 20, y: 10 },
        radius: 10,
        startAngle: -Math.PI / 2,
        endAngle: 0,
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'u-l2',
        type: 'LINE',
        start: { x: 30, y: 10 },
        end: { x: 30, y: 20 },
        isConstruction: false,
      };
      // 從 (30,20) 到 (40,30) 但弧心在 (40,20)? 不，內凹從 (30,20) 到 (40,30) CW 是角 pi -> pi/2 (中心在 (40,20) 外凸)
      // 真內凹應弧心在右側/左下? 例如 (40, 30) 中心在 (30, 30), CW: start=(30,20) [-pi/2] -> (40,30) [0] 反向? 試 (30,20)->(40,30) 弧心 (30,30): start=-pi/2 -> 0 是 CCW (左下凸向右下); 若從 (30,20)->(40,30) 弧心 (40,20): ang 180 -> 90 是 CW!
      const aConcave: SketchArcEntity = {
        id: 'u-a-concave',
        type: 'ARC',
        center: { x: 40, y: 20 },
        radius: 10,
        startAngle: Math.PI / 2, // (40, 30)
        endAngle: Math.PI, // (30, 20) => 從 (30,20) 順時針到 (40,30)！
        isConstruction: false,
      };
      const l3: SketchLineEntity = {
        id: 'u-l3',
        type: 'LINE',
        start: { x: 40, y: 30 },
        end: { x: 60, y: 30 },
        isConstruction: false,
      };

      const selection = [l1, aConvex, l2, aConcave, l3];
      const chains = chainAndOrderMixedCurves(selection);
      expect(chains.length).toBe(1);
      expect(chains[0].segments.length).toBe(5);
      // aConvex 是順著 CCW (-pi/2 -> 0)，aConcave 沿鏈反向 (PI -> PI/2)
      expect(chains[0].segments[1].reversed).toBe(false);
      expect(chains[0].segments[3].reversed).toBe(true);

      const res = OffsetEntitiesTool.execute(selection, { distance: 3 });
      const newArcs = res.newEntities.filter((e): e is SketchArcEntity => e.type === 'ARC');
      expect(newArcs.length).toBe(2);

      // 外凸弧與內凹弧半徑必定分別往相反方向增減 (一個 ~13, 一個 ~7 或反之取決於偏移側)
      const radii = newArcs.map((a) => a.radius).sort((a, b) => a - b);
      expect(radii[0]).toBeCloseTo(7, 3);
      expect(radii[1]).toBeCloseTo(13, 3);

      // 相鄰端點接縫誤差 < 1e-3
      const coincs = res.newConstraints.filter((c) => c.type === 'COINCIDENT');
      expect(coincs.length).toBeGreaterThanOrEqual(4);
      const outCurves = res.newEntities.filter(
        (e): e is SketchLineEntity | SketchArcEntity => e.type === 'LINE' || e.type === 'ARC'
      );
      for (const cc of coincs) {
        const [t0, t1] = cc.targets;
        const e0 = outCurves.find((e) => e.id === t0.entityId);
        const e1 = outCurves.find((e) => e.id === t1.entityId);
        if (e0 && e1 && (t0.subIndex === 0 || t0.subIndex === 1) && (t1.subIndex === 0 || t1.subIndex === 1)) {
          const p0 = endpointAt(e0, t0.subIndex);
          const p1 = endpointAt(e1, t1.subIndex);
          expect(Math.hypot(p0.x - p1.x, p0.y - p1.y)).toBeLessThan(1e-3);
        }
      }
    });

    it('offsets a decomposed straight SLOT contour into a closed outer loop cleanly', () => {
      const dec = decomposeStraightSlot({ x: 0, y: 0 }, { x: 40, y: 0 }, 10);
      const slotBoundary = [dec.topLine, dec.bottomLine, dec.leftArc, dec.rightArc];
      const res = OffsetEntitiesTool.execute(slotBoundary, { distance: 4 });
      const arcs = res.newEntities.filter((e): e is SketchArcEntity => e.type === 'ARC');
      const lines = res.newEntities.filter((e): e is SketchLineEntity => e.type === 'LINE');
      expect(arcs.length).toBe(2);
      expect(lines.length).toBe(2);
      // 外推或內縮兩條半圓弧半徑一致（同為 14 或同為 6）
      expect(arcs[0].radius).toBeCloseTo(arcs[1].radius, 3);
      expect(Math.abs(arcs[0].radius - 10)).toBeCloseTo(4, 3);

      const solved = solver.solve(
        { ...arrToRecord(dec.entities), ...arrToRecord(res.newEntities) },
        { ...arrToRecord(dec.constraints), ...arrToRecord(res.newConstraints) }
      );
      expect(solved.status).not.toBe('FAILED');
      expect(solved.conflictingConstraints.length).toBe(0);
    });
  });

  // ============================================================================
  // 2. P1-11: Bidirectional Offset with ARC caps in arbitrary angles
  // ============================================================================
  describe('P1-11: Bidirectional Offset ARC End Caps at Arbitrary Orientations', () => {
    it('builds non-degenerate semicircular ARC caps for vertical line without collinear collapse', () => {
      const vLine: SketchLineEntity = {
        id: 'v-line',
        type: 'LINE',
        start: { x: 10, y: 0 },
        end: { x: 10, y: 40 },
        isConstruction: false,
      };
      const res = OffsetEntitiesTool.execute([vLine], {
        distance: 5,
        bidirectional: true,
        capEnds: 'ARC',
      });

      const lines = res.newEntities.filter((e): e is SketchLineEntity => e.type === 'LINE');
      const arcs = res.newEntities.filter((e): e is SketchArcEntity => e.type === 'ARC');
      expect(lines.length).toBe(2);
      expect(arcs.length).toBe(2);

      // 兩段封口圓弧中心必落在 x=10, y=0 與 y=40，且半徑 === 5，掃角 === PI
      const sortedArcs = [...arcs].sort((a, b) => a.center.y - b.center.y);
      expect(sortedArcs[0].center.x).toBeCloseTo(10, 3);
      expect(sortedArcs[0].center.y).toBeCloseTo(0, 3);
      expect(sortedArcs[0].radius).toBeCloseTo(5, 3);
      // 底端圓弧中點必須朝 -Y 向外突 (-5)，而非舊 bug 的 +X
      const botMidAng = sortedArcs[0].startAngle + Math.PI / 2;
      const botMid = {
        x: sortedArcs[0].center.x + sortedArcs[0].radius * Math.cos(botMidAng),
        y: sortedArcs[0].center.y + sortedArcs[0].radius * Math.sin(botMidAng),
      };
      expect(botMid.y).toBeLessThan(-4);

      expect(sortedArcs[1].center.x).toBeCloseTo(10, 3);
      expect(sortedArcs[1].center.y).toBeCloseTo(40, 3);
      expect(sortedArcs[1].radius).toBeCloseTo(5, 3);
      const topMidAng = sortedArcs[1].startAngle + Math.PI / 2;
      const topMid = {
        x: sortedArcs[1].center.x + sortedArcs[1].radius * Math.cos(topMidAng),
        y: sortedArcs[1].center.y + sortedArcs[1].radius * Math.sin(topMidAng),
      };
      expect(topMid.y).toBeGreaterThan(44);

      const solved = solver.solve(
        { 'v-line': vLine, ...arrToRecord(res.newEntities) },
        arrToRecord(res.newConstraints)
      );
      expect(solved.status).not.toBe('FAILED');
      expect(solved.conflictingConstraints.length).toBe(0);
    });

    it('builds semicircular ARC caps cleanly for diagonal 45° line and single ARC', () => {
      const diagLine: SketchLineEntity = {
        id: 'diag-line',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 30, y: 30 },
        isConstruction: false,
      };
      const diagRes = OffsetEntitiesTool.execute([diagLine], {
        distance: 4,
        bidirectional: true,
        capEnds: 'ARC',
      });
      const diagArcs = diagRes.newEntities.filter((e): e is SketchArcEntity => e.type === 'ARC');
      expect(diagArcs.length).toBe(2);
      for (const a of diagArcs) {
        expect(a.radius).toBeCloseTo(4, 3);
      }

      const openArc: SketchArcEntity = {
        id: 'open-arc',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 25,
        startAngle: 0,
        endAngle: Math.PI / 2,
        isConstruction: false,
      };
      const arcRes = OffsetEntitiesTool.execute([openArc], {
        distance: 5,
        bidirectional: true,
        capEnds: 'ARC',
      });
      const arcOffsets = arcRes.newEntities.filter((e): e is SketchArcEntity => e.type === 'ARC');
      // 2 offset arcs (R=30, R=20) + 2 cap arcs (R=5)
      expect(arcOffsets.length).toBe(4);
      const capArcs = arcOffsets.filter((a) => Math.abs(a.radius - 5) < 1e-2);
      expect(capArcs.length).toBe(2);
    });
  });

  // ============================================================================
  // 3. P1-03 (U-2D-06): Disjoint Arc+Arc, Virtual Line+Arc, Virtual Line+Line Fillet
  // ============================================================================
  describe('P1-03 (U-2D-06): Non-Intersecting Arc+Arc & Virtual Extension Fillets', () => {
    it('fillets two completely disjoint arcs and extends their sweep angles smoothly', () => {
      // 兩段分離不相交的圓弧：圓心 (0,0) R=20 與 圓心 (50,0) R=20，皆上半圓小片段
      const arc1: SketchArcEntity = {
        id: 'disjoint-a1',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 20,
        startAngle: Math.PI * 0.25,
        endAngle: Math.PI * 0.75,
        isConstruction: false,
      };
      const arc2: SketchArcEntity = {
        id: 'disjoint-a2',
        type: 'ARC',
        center: { x: 50, y: 0 },
        radius: 20,
        startAngle: Math.PI * 0.25,
        endAngle: Math.PI * 0.75,
        isConstruction: false,
      };

      const res = FilletChamferTool.executeFillet(arc1, arc2, 15, {}, {
        hintPoint: { x: 25, y: 12 },
      });
      expect(res).not.toBeNull();
      if (!res) return;

      expect(res.newArc.radius).toBeCloseTo(15, 4);
      const newArc1 = res.trimmedEntities.find((e) => e.id === arc1.id) as SketchArcEntity;
      const newArc2 = res.trimmedEntities.find((e) => e.id === arc2.id) as SketchArcEntity;
      expect(newArc1).toBeDefined();
      expect(newArc2).toBeDefined();

      // 檢驗圓角圓心到兩弧圓心之距離皆精確相切於 R_arc ± r_fillet
      const d1 = Math.hypot(res.newArc.center.x - arc1.center.x, res.newArc.center.y - arc1.center.y);
      const d2 = Math.hypot(res.newArc.center.x - arc2.center.x, res.newArc.center.y - arc2.center.y);
      expect(
        Math.min(Math.abs(d1 - (arc1.radius + 15)), Math.abs(d1 - Math.abs(arc1.radius - 15)))
      ).toBeLessThan(1e-3);
      expect(
        Math.min(Math.abs(d2 - (arc2.radius + 15)), Math.abs(d2 - Math.abs(arc2.radius - 15)))
      ).toBeLessThan(1e-3);

      // 驗證新圓角端點與延伸/修剪後兩弧端點重合且能被 PlaneGCS 收斂求解
      const spF = arcStartPoint(res.newArc);
      const epF = arcEndPoint(res.newArc);
      const pts1 = [arcStartPoint(newArc1), arcEndPoint(newArc1)];
      const pts2 = [arcStartPoint(newArc2), arcEndPoint(newArc2)];
      const minGap1 = Math.min(
        Math.hypot(spF.x - pts1[0].x, spF.y - pts1[0].y),
        Math.hypot(spF.x - pts1[1].x, spF.y - pts1[1].y),
        Math.hypot(epF.x - pts1[0].x, epF.y - pts1[0].y),
        Math.hypot(epF.x - pts1[1].x, epF.y - pts1[1].y)
      );
      const minGap2 = Math.min(
        Math.hypot(spF.x - pts2[0].x, spF.y - pts2[0].y),
        Math.hypot(spF.x - pts2[1].x, spF.y - pts2[1].y),
        Math.hypot(epF.x - pts2[0].x, epF.y - pts2[0].y),
        Math.hypot(epF.x - pts2[1].x, epF.y - pts2[1].y)
      );
      expect(minGap1).toBeLessThan(1e-3);
      expect(minGap2).toBeLessThan(1e-3);

      const solved = solver.solve(
        {
          [newArc1.id]: newArc1,
          [newArc2.id]: newArc2,
          [res.newArc.id]: res.newArc,
        },
        arrToRecord(res.newConstraints)
      );
      expect(solved.status).not.toBe('FAILED');
      expect(solved.conflictingConstraints.length).toBe(0);
    });

    it('fillets a LINE and an ARC whose existing segments do not touch (virtual extension)', () => {
      const line: SketchLineEntity = {
        id: 'virt-line',
        type: 'LINE',
        start: { x: -10, y: 24 },
        end: { x: 10, y: 24 },
        isConstruction: false,
      };
      const arc: SketchArcEntity = {
        id: 'virt-arc',
        type: 'ARC',
        center: { x: 30, y: 0 },
        radius: 20,
        startAngle: -Math.PI * 0.25,
        endAngle: Math.PI * 0.2,
        isConstruction: false,
      };

      const res = FilletChamferTool.executeFillet(line, arc, 6, {}, {
        hintPoint: { x: 20, y: 22 },
      });
      expect(res).not.toBeNull();
      if (!res) return;

      expect(res.newArc.radius).toBeCloseTo(6, 4);
      const tLine = res.trimmedEntities.find((e) => e.id === line.id) as SketchLineEntity;
      const tArc = res.trimmedEntities.find((e) => e.id === arc.id) as SketchArcEntity;

      // 直線應往右側切點延伸
      expect(tLine.end.x).toBeGreaterThan(10);
      // 新圓角弧端點必須銜接於線與弧
      const fPts = [arcStartPoint(res.newArc), arcEndPoint(res.newArc)];
      const minLineGap = Math.min(
        Math.hypot(fPts[0].x - tLine.end.x, fPts[0].y - tLine.end.y),
        Math.hypot(fPts[1].x - tLine.end.x, fPts[1].y - tLine.end.y)
      );
      expect(minLineGap).toBeLessThan(1e-3);

      const solved = solver.solve(
        {
          [tLine.id]: tLine,
          [tArc.id]: tArc,
          [res.newArc.id]: res.newArc,
        },
        arrToRecord(res.newConstraints)
      );
      expect(solved.status).not.toBe('FAILED');
      expect(solved.conflictingConstraints.length).toBe(0);
    });

    it('fillets two virtually intersecting non-touching LINEs with optional preserveCorner', () => {
      const l1: SketchLineEntity = {
        id: 'vl1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 20, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'vl2',
        type: 'LINE',
        start: { x: 30, y: 12 },
        end: { x: 30, y: 40 },
        isConstruction: false,
      };
      const res = FilletChamferTool.executeFillet(l1, l2, 8, {}, { preserveCorner: true });
      expect(res).not.toBeNull();
      if (!res) return;

      expect(res.virtualCornerPoint).toBeDefined();
      expect(res.virtualCornerPoint?.position.x).toBeCloseTo(30, 3);
      expect(res.virtualCornerPoint?.position.y).toBeCloseTo(0, 3);

      const entities: Record<string, SketchEntity> = {
        [res.newArc.id]: res.newArc,
        ...arrToRecord(res.trimmedEntities),
      };
      if (res.virtualCornerPoint) {
        entities[res.virtualCornerPoint.id] = res.virtualCornerPoint;
      }
      const solved = solver.solve(entities, arrToRecord(res.newConstraints));
      expect(solved.status).not.toBe('FAILED');
      expect(solved.conflictingConstraints.length).toBe(0);
    });
  });

  // ============================================================================
  // 4. P1-10 (N-08) & P2-05: SLOT Trim/Extend/Split & Composite Cleanup on Trim
  // ============================================================================
  describe('P1-10 (N-08) & P2-05: SLOT Unified Expansion & Center-Rectangle/Polygon Trim Cleanup', () => {
    it('expands and trims a SLOT entity intersected by a cutting line cleanly', () => {
      const slot: SketchSlotEntity = {
        id: 'slot-1',
        type: 'SLOT',
        center1: { x: 0, y: 0 },
        center2: { x: 40, y: 0 },
        radius: 10,
        isConstruction: false,
      };
      const cutter: SketchLineEntity = {
        id: 'cut-x20',
        type: 'LINE',
        start: { x: 20, y: -20 },
        end: { x: 20, y: 20 },
        isConstruction: false,
      };

      const trimTool = new PowerTrimTool();
      // 點擊槽口頂部右側區段 (x = 30, y = 10)
      const res = trimTool.trimToClosest(
        { x: 30, y: 10 },
        { [slot.id]: slot, [cutter.id]: cutter },
        {},
        slot.id
      );

      expect(res.trimmed).toBe(true);
      expect(res.newEntities[slot.id]).toBeUndefined();
      // 應已展開為 2 弧 + 剩餘直線段（左半頂線 + 底線 + 中心線 + 中心點），並保留切割線
      const lines = Object.values(res.newEntities).filter((e) => e.type === 'LINE' && !e.isConstruction);
      const arcs = Object.values(res.newEntities).filter((e) => e.type === 'ARC');
      expect(arcs.length).toBe(2);
      expect(lines.length).toBeGreaterThanOrEqual(2);

      const solved = solver.solve(res.newEntities, res.newConstraints);
      expect(solved.status).not.toBe('FAILED');
      expect(solved.conflictingConstraints.length).toBe(0);
    });

    it('supports EXTEND and SPLIT on SLOT entities and hitting SLOT boundaries', () => {
      const slot: SketchSlotEntity = {
        id: 'slot-target',
        type: 'SLOT',
        center1: { x: 0, y: 0 },
        center2: { x: 40, y: 0 },
        radius: 10,
        isConstruction: false,
      };
      const shortLine: SketchLineEntity = {
        id: 'ext-to-slot',
        type: 'LINE',
        start: { x: 20, y: 30 },
        end: { x: 20, y: 18 },
        isConstruction: false,
      };

      // 1. 直線向 SLOT 外框延伸
      const extRes = ExtendSplitTool.extendEntity(
        shortLine.id,
        { x: 20, y: 18 },
        { [slot.id]: slot, [shortLine.id]: shortLine },
        {}
      );
      expect(extRes).not.toBeNull();
      if (!extRes) return;

      expect(extRes.removedEntityIds).toContain(slot.id);
      expect((extRes.addedEntities?.length ?? 0)).toBeGreaterThanOrEqual(4);
      const updatedLine = extRes.updatedEntity as SketchLineEntity;
      expect(updatedLine.end.x).toBeCloseTo(20, 3);
      expect(updatedLine.end.y).toBeCloseTo(10, 3);

      // 2. 直接 SPLIT 點擊 SLOT 頂邊中點
      const splitRes = ExtendSplitTool.splitEntity(
        slot.id,
        { x: 20, y: 10 },
        { [slot.id]: slot },
        {}
      );
      expect(splitRes).not.toBeNull();
      if (!splitRes) return;
      expect(splitRes.removedEntityId).toBe(slot.id);
      const splitNonConstrLines = splitRes.newEntities.filter(
        (e) => e.type === 'LINE' && !e.isConstruction
      );
      // 頂線被分成兩條 + 完整底線 = 3 條實線
      expect(splitNonConstrLines.length).toBe(3);

      const solved = solver.solve(
        arrToRecord(splitRes.newEntities),
        arrToRecord([...splitRes.migratedConstraints, ...splitRes.newConstraints])
      );
      expect(solved.status).not.toBe('FAILED');
      expect(solved.conflictingConstraints.length).toBe(0);
    });

    it('P2-05: cleans up conflicting diagonal SYMMETRIC/MIDPOINT after trimming Center Rectangle or Regular Polygon', () => {
      // Case A: 中心矩形切掉頂邊
      const crect = generateCenterRectangle({ x: 0, y: 0 }, { x: 20, y: 10 });
      const topLine = crect.entities.find(
        (e): e is SketchLineEntity =>
          e.type === 'LINE' && !e.isConstruction && Math.abs(e.start.y - 10) < 1e-3 && Math.abs(e.end.y - 10) < 1e-3
      );
      expect(topLine).toBeDefined();

      const trimTool = new PowerTrimTool();
      const resRect = trimTool.trimToClosest(
        { x: 0, y: 10 },
        arrToRecord(crect.entities),
        arrToRecord(crect.constraints),
        topLine?.id
      );
      expect(resRect.trimmed).toBe(true);

      const solvedRect = solver.solve(resRect.newEntities, resRect.newConstraints);
      expect(solvedRect.status).not.toBe('OVER_CONSTRAINED');
      expect(solvedRect.status).not.toBe('FAILED');
      expect(solvedRect.conflictingConstraints.length).toBe(0);

      // Case B: 正六邊形切掉其中一條邊
      const hex = generateRegularPolygon({ x: 0, y: 0 }, { x: 20, y: 0 }, 6, 'INSCRIBED');
      const hexFirstEdge = hex.entities.find(
        (e): e is SketchLineEntity => e.type === 'LINE' && !e.isConstruction
      );
      expect(hexFirstEdge).toBeDefined();
      if (!hexFirstEdge) return;

      const edgeMid = {
        x: (hexFirstEdge.start.x + hexFirstEdge.end.x) * 0.5,
        y: (hexFirstEdge.start.y + hexFirstEdge.end.y) * 0.5,
      };
      const resHex = trimTool.trimToClosest(
        edgeMid,
        arrToRecord(hex.entities),
        arrToRecord(hex.constraints),
        hexFirstEdge.id
      );
      expect(resHex.trimmed).toBe(true);

      const solvedHex = solver.solve(resHex.newEntities, resHex.newConstraints);
      expect(solvedHex.status).not.toBe('OVER_CONSTRAINED');
      expect(solvedHex.status).not.toBe('FAILED');
      expect(solvedHex.conflictingConstraints.length).toBe(0);
    });
  });

  // ============================================================================
  // 5. P2-04: Circle Split Constraint Migration to Nearest Half-Arc
  // ============================================================================
  describe('P2-04: Circle Split Angle-Based Constraint Migration', () => {
    it('migrates TANGENT and POINT_ON_CURVE strictly to whichever semicircle contains contact angle', () => {
      const circle: SketchCircleEntity = {
        id: 'c-main',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 20,
        isConstruction: false,
      };
      const topTangentLine: SketchLineEntity = {
        id: 'l-top-tan',
        type: 'LINE',
        start: { x: -30, y: 20 },
        end: { x: 30, y: 20 },
        isConstruction: false,
      };
      const botPoint: SketchPointEntity = {
        id: 'p-bot-poc',
        type: 'POINT',
        position: { x: 0, y: -20 },
        isConstruction: false,
      };

      const initConstraints: Record<string, SketchConstraint> = {
        'c-fix-center': {
          id: 'c-fix-center',
          type: 'FIXED',
          targets: [{ entityId: 'c-main', subIndex: 2 }],
          isDriving: true,
        },
        'c-radius': {
          id: 'c-radius',
          type: 'DISTANCE',
          targets: [{ entityId: 'c-main', subIndex: -1 }],
          value: 20,
          isDriving: true,
        },
        'c-tan-top': {
          id: 'c-tan-top',
          type: 'TANGENT',
          targets: [
            { entityId: 'c-main', subIndex: -1 },
            { entityId: 'l-top-tan', subIndex: -1 },
          ],
          isDriving: true,
        },
        'c-poc-bot': {
          id: 'c-poc-bot',
          type: 'POINT_ON_CURVE',
          targets: [
            { entityId: 'p-bot-poc', subIndex: 0 },
            { entityId: 'c-main', subIndex: -1 },
          ],
          isDriving: true,
        },
      };

      // 在 (20, 0) [angle = 0] 分割，應切成 [0, PI] 上半圓弧與 [PI, 2PI] 下半圓弧
      const splitRes = ExtendSplitTool.splitEntity(
        'c-main',
        { x: 20, y: 0 },
        { 'c-main': circle, 'l-top-tan': topTangentLine, 'p-bot-poc': botPoint },
        initConstraints
      );
      expect(splitRes).not.toBeNull();
      if (!splitRes) return;

      const arcs = splitRes.newEntities.filter((e): e is SketchArcEntity => e.type === 'ARC');
      expect(arcs.length).toBe(2);

      const topArc = arcs.find((a) => isAngleBetweenCCW(Math.PI / 2, a.startAngle, a.endAngle));
      const botArc = arcs.find((a) => isAngleBetweenCCW(-Math.PI / 2, a.startAngle, a.endAngle));
      expect(topArc).toBeDefined();
      expect(botArc).toBeDefined();
      expect(topArc!.id).not.toBe(botArc!.id);

      const allAfterConstraints = [...splitRes.migratedConstraints, ...splitRes.newConstraints];
      const tanC = allAfterConstraints.find((c) => c.id === 'c-tan-top');
      const pocC = allAfterConstraints.find((c) => c.id === 'c-poc-bot');
      expect(tanC?.targets.some((t) => t.entityId === topArc!.id)).toBe(true);
      expect(tanC?.targets.some((t) => t.entityId === botArc!.id)).toBe(false);
      expect(pocC?.targets.some((t) => t.entityId === botArc!.id)).toBe(true);
      expect(pocC?.targets.some((t) => t.entityId === topArc!.id)).toBe(false);

      const solved = solver.solve(
        {
          'l-top-tan': topTangentLine,
          'p-bot-poc': botPoint,
          ...arrToRecord(splitRes.newEntities),
        },
        arrToRecord(allAfterConstraints)
      );
      expect(solved.status).not.toBe('FAILED');
      expect(solved.conflictingConstraints.length).toBe(0);
      expect(solved.redundantConstraints.length).toBe(0);
    });
  });

  // ============================================================================
  // 6. P2-03 & P2-02: Mirror DSU Spanning Tree & Circular Pattern Relations
  // ============================================================================
  describe('P2-03 & P2-02: Mirror DSU Redundancy Elimination & Circular Pattern Constraints', () => {
    it('P2-03: mirrors closed quad along y-axis edge with zero redundant/conflicting constraints via DSU', () => {
      const axis: SketchLineEntity = {
        id: 'sym-y',
        type: 'LINE',
        start: { x: 0, y: -50 },
        end: { x: 0, y: 50 },
        isConstruction: true,
      };
      // 封閉四邊形貼合對稱軸 x=0：(0,0)->(20,0)->(20,30)->(0,30)->(0,0)
      const q1: SketchLineEntity = { id: 'q1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false };
      const q2: SketchLineEntity = { id: 'q2', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 30 }, isConstruction: false };
      const q3: SketchLineEntity = { id: 'q3', type: 'LINE', start: { x: 20, y: 30 }, end: { x: 0, y: 30 }, isConstruction: false };
      const q4: SketchLineEntity = { id: 'q4', type: 'LINE', start: { x: 0, y: 30 }, end: { x: 0, y: 0 }, isConstruction: false };
      const quad = [q1, q2, q3, q4];

      // 原始輪廓本身之固定與閉合約束
      const baseConstraints: Record<string, SketchConstraint> = {
        c_ax_s: { id: 'c_ax_s', type: 'FIXED', targets: [{ entityId: axis.id, subIndex: 0 }], isDriving: true },
        c_ax_e: { id: 'c_ax_e', type: 'FIXED', targets: [{ entityId: axis.id, subIndex: 1 }], isDriving: true },
        c_q1_q2: { id: 'c_q1_q2', type: 'COINCIDENT', targets: [{ entityId: 'q1', subIndex: 1 }, { entityId: 'q2', subIndex: 0 }], isDriving: true },
        c_q2_q3: { id: 'c_q2_q3', type: 'COINCIDENT', targets: [{ entityId: 'q2', subIndex: 1 }, { entityId: 'q3', subIndex: 0 }], isDriving: true },
        c_q3_q4: { id: 'c_q3_q4', type: 'COINCIDENT', targets: [{ entityId: 'q3', subIndex: 1 }, { entityId: 'q4', subIndex: 0 }], isDriving: true },
        c_q4_q1: { id: 'c_q4_q1', type: 'COINCIDENT', targets: [{ entityId: 'q4', subIndex: 1 }, { entityId: 'q1', subIndex: 0 }], isDriving: true },
        c_q1_fix: { id: 'c_q1_fix', type: 'FIXED', targets: [{ entityId: 'q1', subIndex: 0 }], isDriving: true },
        c_q2_fix: { id: 'c_q2_fix', type: 'FIXED', targets: [{ entityId: 'q2', subIndex: 1 }], isDriving: true },
      };

      const res = MirrorEntitiesTool.execute(quad, axis, { copy: true });
      const allEntities: Record<string, SketchEntity> = {
        [axis.id]: axis,
        ...arrToRecord(quad),
        ...arrToRecord(res.newEntities),
      };
      const allConstraints: Record<string, SketchConstraint> = {
        ...baseConstraints,
        ...arrToRecord(res.newConstraints),
      };

      const solved = solver.solve(allEntities, allConstraints);
      expect(solved.status).not.toBe('OVER_CONSTRAINED');
      expect(solved.status).not.toBe('FAILED');
      expect(solved.conflictingConstraints.length).toBe(0);
      expect(solved.redundantConstraints.length).toBe(0);
      expect(solved.partiallyRedundantConstraints?.length ?? 0).toBe(0);

      // 分離多邊形鏡射亦不可產生閉環冗餘重合
      const t1: SketchLineEntity = { id: 't1', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 30, y: 0 }, isConstruction: false };
      const t2: SketchLineEntity = { id: 't2', type: 'LINE', start: { x: 30, y: 0 }, end: { x: 20, y: 20 }, isConstruction: false };
      const t3: SketchLineEntity = { id: 't3', type: 'LINE', start: { x: 20, y: 20 }, end: { x: 10, y: 0 }, isConstruction: false };
      const triRes = MirrorEntitiesTool.execute([t1, t2, t3], axis, { copy: true });
      const diag = computeSketchDiagnostics([axis, t1, t2, t3, ...triRes.newEntities]);
      expect(diag.openVertices.length).toBe(0);

      const solvedTri = solver.solve(
        {
          [axis.id]: axis,
          t1,
          t2,
          t3,
          ...arrToRecord(triRes.newEntities),
        },
        {
          c_ax_s: baseConstraints.c_ax_s,
          c_ax_e: baseConstraints.c_ax_e,
          c_t12: { id: 'c_t12', type: 'COINCIDENT', targets: [{ entityId: 't1', subIndex: 1 }, { entityId: 't2', subIndex: 0 }], isDriving: true },
          c_t23: { id: 'c_t23', type: 'COINCIDENT', targets: [{ entityId: 't2', subIndex: 1 }, { entityId: 't3', subIndex: 0 }], isDriving: true },
          c_t31: { id: 'c_t31', type: 'COINCIDENT', targets: [{ entityId: 't3', subIndex: 1 }, { entityId: 't1', subIndex: 0 }], isDriving: true },
          c_t1f: { id: 'c_t1f', type: 'FIXED', targets: [{ entityId: 't1', subIndex: 0 }], isDriving: true },
          c_t2f: { id: 'c_t2f', type: 'FIXED', targets: [{ entityId: 't2', subIndex: 1 }], isDriving: true },
          ...arrToRecord(triRes.newConstraints),
        }
      );
      expect(solvedTri.status).not.toBe('OVER_CONSTRAINED');
      expect(solvedTri.conflictingConstraints.length).toBe(0);
      expect(solvedTri.redundantConstraints.length).toBe(0);
    });

    it('P2-02: circular pattern emits orbital constraints keeping instances concentric around origin even under dragSolve', () => {
      const srcCircle: SketchCircleEntity = {
        id: 'hole-0',
        type: 'CIRCLE',
        center: { x: 30, y: 0 },
        radius: 5,
        isConstruction: false,
      };
      const patRes = PatternEntitiesTool.executeCircularPattern([srcCircle], {
        sourceEntityIds: ['hole-0'],
        center: { x: 0, y: 0 },
        count: 4,
        totalAngle: 360,
        equalSpacing: true,
      });
      expect(patRes.newEntities.length).toBe(3);

      // 驗證存在與原點關聯距離/弦距/同半徑約束
      const hasOrbitDistance = patRes.newConstraints.some(
        (c) => c.type === 'DISTANCE' && c.targets.some((t) => t.entityId === 'ORIGIN')
      );
      expect(hasOrbitDistance).toBe(true);

      const entities: Record<string, SketchEntity> = {
        [srcCircle.id]: srcCircle,
        ...arrToRecord(patRes.newEntities),
      };
      const constraints: Record<string, SketchConstraint> = {
        // 固定來源圓之圓心 (30, 0) 與半徑 5
        c_src_fix: { id: 'c_src_fix', type: 'FIXED', targets: [{ entityId: 'hole-0', subIndex: 2 }], isDriving: true },
        c_src_rad: { id: 'c_src_rad', type: 'DISTANCE', targets: [{ entityId: 'hole-0', subIndex: -1 }], value: 5, isDriving: true },
        ...arrToRecord(patRes.newConstraints),
      };

      const solved = solver.solve(entities, constraints);
      expect(solved.status).not.toBe('FAILED');
      expect(solved.conflictingConstraints.length).toBe(0);

      // 嘗試拖拉第一個陣列圓之圓心往 (0, 60)，求解器應保持其圓周軌道半徑 = 30
      const inst1 = patRes.newEntities[0] as SketchCircleEntity;
      const dragged = solver.dragSolve(solved.entities, constraints, inst1.id, 2, 0, 60);
      expect(dragged.status).not.toBe('FAILED');
      for (const e of patRes.newEntities) {
        const solvedC = dragged.entities[e.id] as SketchCircleEntity;
        const rOrbit = Math.hypot(solvedC.center.x, solvedC.center.y);
        expect(rOrbit).toBeCloseTo(30, 2);
        expect(solvedC.radius).toBeCloseTo(5, 3);
      }

      // 亦驗證 SLOT 環狀陣列無衝突且含 EQUAL_RADIUS
      const srcSlot: SketchSlotEntity = {
        id: 'slot-src',
        type: 'SLOT',
        center1: { x: 25, y: 0 },
        center2: { x: 40, y: 0 },
        radius: 4,
        isConstruction: false,
      };
      const slotPat = PatternEntitiesTool.executeCircularPattern([srcSlot], {
        sourceEntityIds: ['slot-src'],
        center: { x: 0, y: 0 },
        count: 3,
        totalAngle: 360,
        equalSpacing: true,
      });
      expect(slotPat.newConstraints.some((c) => c.type === 'EQUAL_RADIUS')).toBe(true);
    });
  });

  // ============================================================================
  // 7. P3-01 (U-2D-04) & P3-02: Live Preview Subscriptions & Failure Diagnostics
  // ============================================================================
  describe('P3-01 (U-2D-04) & P3-02: Live Preview Pub/Sub & Failure Diagnostics', () => {
    it('notifies subscribers cleanly for Offset and Fillet/Chamfer previews', () => {
      const receivedOffset: Array<OffsetPreviewConfig | null> = [];
      const unsubOffset = OffsetEntitiesTool.subscribeOffsetPreview((cfg) => {
        receivedOffset.push(cfg);
      });

      const line: SketchLineEntity = {
        id: 'prev-l1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 20, y: 0 },
        isConstruction: false,
      };
      const offRes = OffsetEntitiesTool.execute([line], { distance: 5 });
      OffsetEntitiesTool.setActiveOffsetPreview({
        selectedEntityIds: ['prev-l1'],
        options: { distance: 5 },
        previewEntities: offRes.newEntities,
      });
      expect(receivedOffset.length).toBe(1);
      expect(receivedOffset[0]?.previewEntities.length).toBeGreaterThan(0);

      OffsetEntitiesTool.setActiveOffsetPreview(null);
      expect(OffsetEntitiesTool.getActiveOffsetPreview()).toBeNull();
      unsubOffset();

      const receivedFillet: Array<FilletChamferPreviewState | null> = [];
      const unsubFillet = FilletChamferTool.subscribeFilletPreview((st) => {
        receivedFillet.push(st);
      });
      FilletChamferTool.setActiveFilletPreview({
        errorReason: '圓角半徑過大',
        cursorPoint: { x: 10, y: 10 },
      });
      expect(receivedFillet.length).toBe(1);
      expect(receivedFillet[0]?.errorReason).toContain('圓角半徑過大');
      FilletChamferTool.setActiveFilletPreview(null);
      expect(FilletChamferTool.getActiveFilletPreview()).toBeNull();
      unsubFillet();
    });

    it('diagnoses concrete causes for invalid Fillet and Chamfer inputs', () => {
      const l1: SketchLineEntity = { id: 'd1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isConstruction: false };
      const lParallel: SketchLineEntity = { id: 'd2', type: 'LINE', start: { x: 0, y: 5 }, end: { x: 10, y: 5 }, isConstruction: false };
      const lPerp: SketchLineEntity = { id: 'd3', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 10 }, isConstruction: false };
      const a1: SketchArcEntity = { id: 'da1', type: 'ARC', center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: 1, isConstruction: false };
      const aConcentric: SketchArcEntity = { id: 'da2', type: 'ARC', center: { x: 0, y: 0 }, radius: 20, startAngle: 0, endAngle: 1, isConstruction: false };

      expect(FilletChamferTool.diagnoseFilletFailure(l1, lParallel, 2)).toContain('平行');
      expect(FilletChamferTool.diagnoseFilletFailure(l1, lPerp, 50)).toContain('最大容許');
      expect(FilletChamferTool.diagnoseFilletFailure(a1, aConcentric, 2)).toContain('同心');
      expect(FilletChamferTool.diagnoseChamferFailure(l1, a1, 2, 2)).toContain('直線');
      expect(FilletChamferTool.diagnoseChamferFailure(l1, lParallel, 2, 2)).toContain('平行');
      expect(FilletChamferTool.diagnoseChamferFailure(l1, lPerp, 25, 25)).toContain('過大');
    });
  });
});
