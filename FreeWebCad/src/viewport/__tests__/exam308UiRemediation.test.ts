/**
 * Task 3.51 驗收測試：15200-1060308 全 UI E2E 實測缺陷修復與舉一反三驗證
 * File: FreeWebCad/src/viewport/__tests__/exam308UiRemediation.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type React from 'react';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import {
  Point2D,
  SketchEntity,
  SketchConstraint,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
} from '../../types/sketch';
import { findSnapInference } from '../interaction/snapInference';
import { findClosestEntityScreen } from '../interaction/hitTest';
import { findDimensionHoverTarget } from '../dimension/dimensionHitTest';
import { handleSelectPointerDown } from '../sketchOverlay/sketchSelectHandler';
import { handleDrawArcToolsPointerDown } from '../sketchOverlay/sketchDrawArcTools';
import { FilletChamferTool } from '../tools/FilletChamferTool';
import { formatEntityShortId } from '../../ui/LeftPanel/sketchRelations/RelationDefinitions';
import { handleGlobalKeyDown } from '../../utils/hotkeys';
import { useSketchStore } from '../../store/useSketchStore';
import { useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import type { DragState, SketchToolActionContext } from '../sketchOverlay/sketchOverlayTypes';

describe('Task 3.51: Exam 15200-1060308 Full-UI E2E Bug Remediation', () => {
  let solver: PlaneGCSSolver;

  const makeScaleMapper = (pxPerMm = 4, originX = 400, originY = 300) => {
    const sketchToScreen = (p: Point2D) => ({
      x: originX + p.x * pxPerMm,
      y: originY - p.y * pxPerMm,
    });
    const screenToSketch = (sx: number, sy: number): Point2D => ({
      x: (sx - originX) / pxPerMm,
      y: (originY - sy) / pxPerMm,
    });
    return { sketchToScreen, screenToSketch };
  };

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  beforeEach(() => {
    useSketchStore.getState().exitSketch();
    useCadStore.getState().createNewDocument('Part1');
    useUIStore.getState().closePropertyManager();
  });

  // =========================================================================
  // 1. BUG-308-01: 小角度短斜線不被誤拉平為 HORIZONTAL，且 ON_ENTITY 像素門檻收斂至 <= 7px
  // =========================================================================
  describe('BUG-308-01: Slanted line snap angle guard & tightened ON_ENTITY screen threshold', () => {
    it('does NOT snap 5° and 10° short slanted lines to HORIZONTAL at 4 px/mm zoom', () => {
      const { sketchToScreen } = makeScaleMapper(4);

      // 308-2 刀尖 5° 短斜線: (-45, 23) -> (-38, 22.39)
      const p1 = { x: -45, y: 23 };
      const p2 = { x: -38, y: 22.39 };
      const s2 = sketchToScreen(p2);
      const snap5Deg = findSnapInference(
        p2,
        {},
        { sketchToScreen, snapEnabled: true, refPoint: p1 },
        s2.x,
        s2.y
      );
      expect(snap5Deg?.type).not.toBe('HORIZONTAL');

      // 308-2 底部 10° 短斜線: (-10, -19.60) -> (-14.92, -18.73), 外側有 Ø44 (R=22) 圓盤
      const circle44: SketchCircleEntity = {
        id: 'c-44',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 22,
        isConstruction: false,
      };
      const q1 = { x: -10, y: -19.5959 };
      const q2 = { x: -14.924, y: -18.7277 }; // dist from origin ~23.94, 1.94mm outside R=22 -> 7.76px (> 7px)
      const sq2 = sketchToScreen(q2);
      const snap10Deg = findSnapInference(
        q2,
        { [circle44.id]: circle44 },
        { sketchToScreen, snapEnabled: true, refPoint: q1 },
        sq2.x,
        sq2.y
      );
      expect(snap10Deg?.type).not.toBe('HORIZONTAL');
      expect(snap10Deg?.type).not.toBe('ON_ENTITY');
    });

    it('still snaps genuine near-horizontal lines (<= 2°) to HORIZONTAL', () => {
      const { sketchToScreen } = makeScaleMapper(4);
      const p1 = { x: 0, y: 10 };
      const p2 = { x: 50, y: 10.4 }; // 0.46°
      const s2 = sketchToScreen(p2);
      const snapHoriz = findSnapInference(
        p2,
        {},
        { sketchToScreen, snapEnabled: true, refPoint: p1 },
        s2.x,
        s2.y
      );
      expect(snapHoriz?.type).toBe('HORIZONTAL');
      expect(snapHoriz?.point.y).toBeCloseTo(10, 6);
    });
  });

  // =========================================================================
  // 2. BUG-308-02: 三點定弧第 3 點排斥起終點/本體吸附且不注入幽靈 TANGENT 約束
  // =========================================================================
  describe('BUG-308-02: 3-point arc 3rd point excludes start/end & skips auto TANGENT', () => {
    it('ignores excludePoints and ON_ENTITY/TANGENT when disableEntitySnap is enabled', () => {
      const { sketchToScreen } = makeScaleMapper(4);
      const line: SketchLineEntity = {
        id: 'l-ref',
        type: 'LINE',
        start: { x: -20, y: 10 },
        end: { x: 20, y: 10 },
        isConstruction: false,
      };
      const startPt = { x: -20, y: 10 };
      const endPt = { x: 20, y: 10 };
      const nearEndScr = sketchToScreen({ x: 19.5, y: 10.2 });

      const snap = findSnapInference(
        { x: 19.5, y: 10.2 },
        { [line.id]: line },
        {
          sketchToScreen,
          snapEnabled: true,
          excludePoints: [startPt, endPt],
          disableEntitySnap: true,
        },
        nearEndScr.x,
        nearEndScr.y
      );
      expect(snap).toBeNull();
    });

    it('creates 3-point arc without injecting automatic TANGENT constraint on 3rd click', () => {
      const addEntity = vi.fn();
      const addConstraints = vi.fn();
      const solveSketch = vi.fn().mockResolvedValue({});
      const setArcStep = vi.fn();
      const setArcStartPt = vi.fn();
      const setArcStartSnap = vi.fn();
      const setArcEndPt = vi.fn();
      const setArcEndSnap = vi.fn();

      const ctx = {
        activeTool: 'ARC',
        arcMode: '3POINT',
        drawState: {
          arcStep: 2,
          arcStartPt: { x: -45, y: 23 },
          arcStartSnap: null,
          arcEndPt: { x: -14.92, y: -18.73 },
          arcEndSnap: null,
          setArcStep,
          setArcStartPt,
          setArcStartSnap,
          setArcEndPt,
          setArcEndSnap,
        },
        pt: { x: -39, y: -8 },
        sx: 244,
        sy: 332,
        activeSnapState: {
          point: { x: -39, y: -8 },
          type: 'ON_ENTITY',
          targetEntityId: 'c-44',
        },
        isConstructionMode: false,
        entities: {},
        constraints: {},
        pushSketchSnapshot: vi.fn(),
        addEntity,
        addConstraints,
        solveSketch,
        setStatusMessage: vi.fn(),
        sketchToScreen: (p: Point2D) => ({ x: 400 + p.x * 4, y: 300 - p.y * 4 }),
      } as unknown as SketchToolActionContext;

      const handled = handleDrawArcToolsPointerDown(ctx);
      expect(handled).toBe(true);
      expect(addEntity).toHaveBeenCalledTimes(1);
      // 3rd point activeSnapState had ON_ENTITY; previously this injected TANGENT!
      expect(addConstraints).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 3. BUG-308-03 & BUG-308-04: 最近距離拾取、徽章多選衝突保護與延遲 Ctrl+拖曳複製
  // =========================================================================
  describe('BUG-308-03 & BUG-308-04: Closest-distance picking, badge protection & Ctrl+Click', () => {
    it('picks the closest entity (regardless of insertion order) in findClosestEntityScreen & findDimensionHoverTarget', () => {
      const { sketchToScreen, screenToSketch } = makeScaleMapper(4);
      const lineFar: SketchLineEntity = {
        id: 'line-far',
        type: 'LINE',
        start: { x: 0, y: 1.5 }, // 6px above y=0 at 4px/mm
        end: { x: 20, y: 1.5 },
        isConstruction: false,
      };
      const lineNear: SketchLineEntity = {
        id: 'line-near',
        type: 'LINE',
        start: { x: 0, y: 0.25 }, // 1px above y=0
        end: { x: 20, y: 0.25 },
        isConstruction: false,
      };
      const entities: Record<string, SketchEntity> = {
        [lineFar.id]: lineFar,
        [lineNear.id]: lineNear,
      };
      const clickScr = sketchToScreen({ x: 10, y: 0.2 });

      const closest = findClosestEntityScreen(entities, clickScr, sketchToScreen, 10);
      expect(closest?.entity.id).toBe('line-near');

      const dimTarget = findDimensionHoverTarget(
        clickScr.x,
        clickScr.y,
        entities,
        sketchToScreen,
        screenToSketch,
        null
      );
      expect(dimTarget?.entityId).toBe('line-near');
    });

    it('Ctrl+Click toggles multi-selection WITHOUT cloning on pointerdown; badge click respects active selection', () => {
      const { sketchToScreen } = makeScaleMapper(4);
      const line1: SketchLineEntity = {
        id: 'line-1',
        type: 'LINE',
        start: { x: -20, y: 10 },
        end: { x: 20, y: 10 },
        isConstruction: false,
      };
      const horizBadgeConstraint: SketchConstraint = {
        id: 'c-horiz-1',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'line-1', subIndex: -1 }],
        isDriving: true,
      };
      const entities: Record<string, SketchEntity> = { [line1.id]: line1 };
      const constraints: Record<string, SketchConstraint> = {
        [horizBadgeConstraint.id]: horizBadgeConstraint,
      };

      // A. 點擊約束徽章本身 (無前置多選) -> 只選取約束，不選入 targetEntityIds
      const midScr = sketchToScreen({ x: 0, y: 10 });
      const selectConstraint = vi.fn();
      const selectEntities = vi.fn();
      const selectTarget = vi.fn();
      const addEntities = vi.fn();
      const dragStateRef: { current: DragState | null } = { current: null };

      handleSelectPointerDown({
        e: { ctrlKey: false, shiftKey: false } as React.PointerEvent<HTMLCanvasElement>,
        pt: { x: 3, y: 12 },
        rawPt: { x: 3, y: 12 },
        sx: midScr.x + 12,
        sy: midScr.y - 10,
        showConstraintIcons: true,
        entities,
        constraints,
        selectedEntityIds: [],
        dragStateRef,
        setIsDragging: vi.fn(),
        setBoxSelectState: vi.fn(),
        selectConstraint,
        selectEntities,
        selectTarget,
        clearSketchSelection: vi.fn(),
        pushSketchSnapshot: vi.fn(),
        addEntities,
        addConstraints: vi.fn(),
        setStatusMessage: vi.fn(),
        sketchToScreen,
      });

      expect(selectConstraint).toHaveBeenCalledWith('c-horiz-1');
      expect(selectEntities).not.toHaveBeenCalled();

      // B. Ctrl+Click 命中圖元 -> 多選且 pointerdown 不得立即 clone
      const clickOnLineScr = sketchToScreen({ x: 10, y: 10 });
      handleSelectPointerDown({
        e: { ctrlKey: true, shiftKey: false } as React.PointerEvent<HTMLCanvasElement>,
        pt: { x: 10, y: 10 },
        rawPt: { x: 10, y: 10 },
        sx: clickOnLineScr.x,
        sy: clickOnLineScr.y,
        showConstraintIcons: true,
        entities,
        constraints,
        selectedEntityIds: [],
        dragStateRef,
        setIsDragging: vi.fn(),
        setBoxSelectState: vi.fn(),
        selectConstraint: vi.fn(),
        selectEntities,
        selectTarget,
        clearSketchSelection: vi.fn(),
        pushSketchSnapshot: vi.fn(),
        addEntities,
        addConstraints: vi.fn(),
        setStatusMessage: vi.fn(),
        sketchToScreen,
      });

      expect(selectTarget).toHaveBeenCalledWith({ entityId: 'line-1', subIndex: -1 }, true);
      expect(addEntities).not.toHaveBeenCalled();
      expect(dragStateRef.current?.pendingCtrlClone).toBe(true);
    });
  });

  // =========================================================================
  // 4. BUG-308-05: 實例化時間戳 ID 格式化不截斷重複
  // =========================================================================
  describe('BUG-308-05: Unique readable short IDs for timestamped entities & constraints', () => {
    it('formats timestamped entities and constraints uniquely', () => {
      const e1: SketchLineEntity = {
        id: 'line-1795056738433-abc12',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
        isConstruction: false,
      };
      const e2: SketchArcEntity = {
        id: 'arc-1795056738433-def34',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 10,
        startAngle: 0,
        endAngle: 1,
        isConstruction: false,
      };
      const entities: Record<string, SketchEntity> = { [e1.id]: e1, [e2.id]: e2 };

      const lbl1 = formatEntityShortId(e1.id, entities);
      const lbl2 = formatEntityShortId(e2.id, entities);
      expect(lbl1).toBe('Line#1');
      expect(lbl2).toBe('Arc#2');
      expect(lbl1).not.toBe(lbl2);

      const cid1 = formatEntityShortId('c-coinc-1795056738433-xy12z');
      const cid2 = formatEntityShortId('c-coinc-1795056738433-pq98w');
      expect(cid1).not.toBe(cid2);
    });
  });

  // =========================================================================
  // 5. BUG-308-06: 2D 圓角支援整圓 (CIRCLE + ARC / CIRCLE + LINE) 且 PlaneGCS 求解通過
  // =========================================================================
  describe('BUG-308-06: 2D Sketch Fillet supports full CIRCLE (CIRCLE+ARC & CIRCLE+LINE)', () => {
    it('creates R5 fillet between Ø44 CIRCLE and R30 ARC while preserving intact circle and solving cleanly', () => {
      const circle44: SketchCircleEntity = {
        id: 'c-44',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 22,
        isConstruction: false,
      };
      // R30 圓弧位於第二象限上方，端點 (-38, 22.39) 至 (-23.5, 6.0) 左右
      const r30Center = { x: -12.3, y: 37.8 };
      const aStart = Math.atan2(6.0 - r30Center.y, -23.5 - r30Center.x);
      const aEnd = Math.atan2(22.39 - r30Center.y, -38.0 - r30Center.x);
      const r30Arc: SketchArcEntity = {
        id: 'arc-r30',
        type: 'ARC',
        center: r30Center,
        radius: Math.hypot(-38 - r30Center.x, 22.39 - r30Center.y),
        startAngle: aStart,
        endAngle: aEnd,
        isConstruction: false,
      };

      const filletRes = FilletChamferTool.executeFillet(
        circle44,
        r30Arc,
        5,
        {},
        { preserveCorner: false, hintPoint: { x: -21, y: 11 } }
      );
      expect(filletRes).not.toBeNull();
      expect(filletRes!.newArc.radius).toBeCloseTo(5, 4);
      // 整圓不可被裁切寫入 trimmedEntities
      expect(filletRes!.trimmedEntities?.some((e) => e.id === circle44.id)).toBe(false);
      // 整圓側必須發出 POINT_ON_CURVE + TANGENT，而非對不存在端點發 COINCIDENT
      expect(
        filletRes!.newConstraints.some(
          (c) => c.type === 'POINT_ON_CURVE' && c.targets.some((t) => t.entityId === circle44.id)
        )
      ).toBe(true);
      expect(
        filletRes!.newConstraints.some(
          (c) => c.type === 'TANGENT' && c.targets.some((t) => t.entityId === circle44.id)
        )
      ).toBe(true);

      // 送入 PlaneGCS 驗證可實際收斂求解
      const nextEntities: Record<string, SketchEntity> = {
        [circle44.id]: circle44,
      };
      for (const te of filletRes!.trimmedEntities ?? []) {
        nextEntities[te.id] = te;
      }
      nextEntities[filletRes!.newArc.id] = filletRes!.newArc;

      const nextConstraints: Record<string, SketchConstraint> = {};
      for (const nc of filletRes!.newConstraints) {
        nextConstraints[nc.id] = nc;
      }

      const solved = solver.solve(nextEntities, nextConstraints);
      expect(['SOLVED', 'UNDER_CONSTRAINED']).toContain(solved.status);
      expect(solved.conflictingConstraints ?? []).toHaveLength(0);
    });

    it('creates fillet between LINE and CIRCLE and solves cleanly', () => {
      const circle: SketchCircleEntity = {
        id: 'c-base',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 20,
        isConstruction: false,
      };
      const line: SketchLineEntity = {
        id: 'l-top',
        type: 'LINE',
        start: { x: -30, y: 15 },
        end: { x: 30, y: 15 },
        isConstruction: false,
      };

      const res = FilletChamferTool.executeFillet(
        line,
        circle,
        4,
        {},
        { preserveCorner: false, hintPoint: { x: -16, y: 14 } }
      );
      expect(res).not.toBeNull();
      expect(res!.newArc.radius).toBeCloseTo(4, 4);
      expect(res!.trimmedEntities?.some((e) => e.id === line.id)).toBe(true);
      expect(res!.trimmedEntities?.some((e) => e.id === circle.id)).toBe(false);
    });
  });

  // =========================================================================
  // 6. BUG-308-07: 新建文件狀態清理與 3D Delete 刪除特徵快捷鍵
  // =========================================================================
  describe('BUG-308-07: Ctrl+N cleans active sketch/PropertyManager & Delete removes 3D features', () => {
    it('Ctrl+N exits active sketch and resets document to Part1', () => {
      useSketchStore.getState().startSketch('sketch-1', 'plane-front');
      expect(useSketchStore.getState().isSketching).toBe(true);

      handleGlobalKeyDown({
        key: 'n',
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        target: null,
        preventDefault: vi.fn(),
      } as unknown as KeyboardEvent);

      expect(useSketchStore.getState().isSketching).toBe(false);
      expect(useCadStore.getState().document?.name).toBe('Part1');
    });

    it('Delete key in 3D mode removes selected custom feature while protecting default planes', () => {
      const cad = useCadStore.getState();
      cad.addFeature({
        id: 'pad-test-1',
        name: 'Extrude1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-1',
        depth: 10,
        isReversed: false,
        isSymmetric: false,
      });

      cad.select('plane-front', false);
      cad.select('pad-test-1', true);

      handleGlobalKeyDown({
        key: 'Delete',
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        target: null,
        preventDefault: vi.fn(),
      } as unknown as KeyboardEvent);

      const featureIds = useCadStore.getState().document!.bodies[0].features.map((f) => f.id);
      expect(featureIds).not.toContain('pad-test-1');
      expect(featureIds).toContain('plane-front');
    });
  });

  // =========================================================================
  // 7. 舉一反三擴充驗證：小半徑 R5 圓弧 / Ø3 小孔圓周拾取與 ORIGIN 優先權
  // =========================================================================
  describe('Small R5 arc & Ø3 hole circumference picking + ORIGIN priority', () => {
    it('picks small R5 arc midpoint & Ø3 hole circumference over far endpoints/centers in both dimension and select modes', () => {
      const { sketchToScreen, screenToSketch } = makeScaleMapper(4.2, 400, 300);
      // Small R5 arc at (-23.5, 13.3), radius 5 -> endpoints ~9px chord, ~21px from center
      const smallArc: SketchArcEntity = {
        id: 'arc-r5-test',
        type: 'ARC',
        center: { x: -23.5, y: 13.3 },
        radius: 5,
        startAngle: Math.PI * 1.15,
        endAngle: Math.PI * 1.85,
        isConstruction: false,
      };
      // Small Ø3 hole (R=1.5 -> 6.3px at 4.2 px/mm) centered at (11.31, 11.31)
      const smallHole: SketchCircleEntity = {
        id: 'circle-d3-test',
        type: 'CIRCLE',
        center: { x: 11.31, y: 11.31 },
        radius: 1.5,
        isConstruction: false,
      };
      // Concentric Ø44 circle centered at (0,0)
      const baseCircle: SketchCircleEntity = {
        id: 'circle-origin-test',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 22,
        isConstruction: false,
      };
      const entities: Record<string, SketchEntity> = {
        [smallArc.id]: smallArc,
        [smallHole.id]: smallHole,
        [baseCircle.id]: baseCircle,
      };

      // A. Clicking R5 arc midpoint (bottom at (-23.5, 8.3)) should pick ARC body, not endpoints
      const r5Mid = { x: -23.5, y: 8.3 };
      const r5Scr = sketchToScreen(r5Mid);
      const dimR5 = findDimensionHoverTarget(r5Scr.x, r5Scr.y, entities, sketchToScreen, screenToSketch, null);
      expect(dimR5?.entityId).toBe(smallArc.id);
      expect(dimR5?.type).toBe('ARC');

      // B. Clicking Ø3 circumference at (12.81, 11.31) (~6.3px from center) should pick CIRCLE, not center
      const holeEdge = { x: 12.81, y: 11.31 };
      const holeEdgeScr = sketchToScreen(holeEdge);
      const dimHole = findDimensionHoverTarget(
        holeEdgeScr.x,
        holeEdgeScr.y,
        entities,
        sketchToScreen,
        screenToSketch,
        null
      );
      expect(dimHole?.entityId).toBe(smallHole.id);
      expect(dimHole?.type).toBe('CIRCLE');

      const selectTarget = vi.fn();
      const dragStateRef: { current: DragState | null } = { current: null };
      handleSelectPointerDown({
        e: { ctrlKey: false, shiftKey: false } as React.PointerEvent<HTMLCanvasElement>,
        pt: holeEdge,
        rawPt: holeEdge,
        sx: holeEdgeScr.x,
        sy: holeEdgeScr.y,
        showConstraintIcons: false,
        entities,
        constraints: {},
        selectedEntityIds: [],
        dragStateRef,
        setIsDragging: vi.fn(),
        setBoxSelectState: vi.fn(),
        selectConstraint: vi.fn(),
        selectEntities: vi.fn(),
        selectTarget,
        clearSketchSelection: vi.fn(),
        pushSketchSnapshot: vi.fn(),
        addEntities: vi.fn(),
        addConstraints: vi.fn(),
        setStatusMessage: vi.fn(),
        sketchToScreen,
      });
      expect(selectTarget).toHaveBeenCalledWith({ entityId: smallHole.id, subIndex: -1 }, false);

      // C. Clicking (0,0) with a concentric circle at (0,0) must preserve ORIGIN rather than stealing to circle.center
      const originScr = sketchToScreen({ x: 0, y: 0 });
      const dimOrigin = findDimensionHoverTarget(
        originScr.x,
        originScr.y,
        entities,
        sketchToScreen,
        screenToSketch,
        null
      );
      expect(dimOrigin?.entityId).toBe('ORIGIN');
    });
  });
});
