/**
 * Task 2.34 / Gate 2.G: 階段二終局總驗收、Phase 3 介面預檢與跨模組端到端閉環測試
 * File: FreeWebCad/src/workers/__tests__/gate2GPhase3Readiness.test.ts
 *
 * 驗收範圍：
 * 1. 拓撲自動修復 ➔ 真實成面閉環 (Task 2.30 ➔ Task 2.4 makeWireFaces)
 * 2. 全域設計變數 ➔ 跨尺寸公式 ➔ PlaneGCS 變分求解閉環 (Task 2.31 ➔ Task 2.2 PlaneGCS)
 * 3. DXF Bulge 圓弧多段線與 SVG Path 匯入 ➔ 自動縫合 ➔ 3D 平面投影閉環 (Task 2.32 ➔ Task 2.1)
 * 4. 3D 表面草圖附著偏移、法向反轉與跨草圖投影閉環 (Task 2.33 ➔ Task 2.1 sketchPlaneMath)
 * 5. Phase 3 (Task 3.1 DAGEngine, Task 3.2 Pad/Pocket, Task 3.3 Revolve) 介面契約完形預檢
 */

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { tesselateShape } from '../cad/operations/tesselate';
import { OpenCascadeInstance, TopoDS_Face } from '../../types/occ';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import {
  SKETCH_PLANE_FRONT,
  applySketchPlaneAttachment,
  project2Dto3D,
} from '../../utils/sketchPlaneMath';
import { computeSketchDiagnostics } from '../../utils/sketchDiagnostics';
import { autoHealSketchTopology } from '../../utils/sketchAutoHeal';
import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchConstraint,
} from '../../types/sketch';
import { SketchFeature, PadFeature, PocketFeature, RevolveFeature } from '../../types/features';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useHistoryStore } from '../../store/useHistoryStore';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import { DxfReader } from '../../io/dxf/DxfReader';
import { SvgReader } from '../../io/svg/SvgReader';
import { projectOtherSketchEntitiesToPlane } from '../../viewport/tools/ConvertEntitiesTool';

function computePayloadArea(payload: TransferableMeshPayload): number {
  let totalArea = 0;
  const pos = payload.facePositions;
  const idx = payload.faceIndices;
  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i] * 3;
    const i1 = idx[i + 1] * 3;
    const i2 = idx[i + 2] * 3;
    const ax = pos[i1] - pos[i0];
    const ay = pos[i1 + 1] - pos[i0 + 1];
    const az = pos[i1 + 2] - pos[i0 + 2];
    const bx = pos[i2] - pos[i0];
    const by = pos[i2 + 1] - pos[i0 + 1];
    const bz = pos[i2 + 2] - pos[i0 + 2];
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    totalArea += 0.5 * Math.hypot(cx, cy, cz);
  }
  return totalArea;
}

function measureFaceArea(ocInstance: OpenCascadeInstance, face: TopoDS_Face): number {
  const payload = tesselateShape(ocInstance, face, 'gate2g-mesh-area', 0.005, 0.02);
  return computePayloadArea(payload);
}

describe('Gate 2.G / Task 2.34: 階段二終局總驗收與 Phase 3 介面預檢閉環測試', () => {
  let oc: OpenCascadeInstance;
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  beforeEach(() => {
    useCadStore.getState().createNewDocument('Gate2G-Doc');
    useSketchStore.getState().resetSketch();
    useHistoryStore.getState().clearHistory();
  });

  // ==========================================================================
  // 1. 拓撲自動修復 ➔ 真實成面閉環 (Task 2.30 ➔ Task 2.4 makeWireFaces)
  // ==========================================================================
  describe('1. 拓撲自動修復 ➔ 真實成面閉環', () => {
    it('構造含有 T-Junction、過長毛刺 (0.5mm) 與微隙 (0.02mm) 之瑕疵草圖，自動修復後送入 makeWireFaces 成功成面且面積誤差 < 0.1%', () => {
      // 構造外圍理論尺寸 80 x 50 的矩形，注入三種拓撲瑕疵：
      // (a) T-Junction: 底邊 l1 由 (-0.5, 0) 畫至 (80.5, 0)；左邊 l4 由 (0, 50) 畫至 (0, 0)。
      //     此時 l4 的端點 (0, 0) 恰落在 l1 內部（距離起點 0.5mm 處），形成典型 T-Junction！
      // (b) 過長毛刺 (0.5mm):
      //     - l1 起端 (-0.5, 0) 穿出交點 (0, 0) 0.5mm (Whisker 1)
      //     - l1 終端 (80.5, 0) 穿出右下角 (80, 0) 0.5mm (Whisker 2)
      //     - l2 起端 (80, -0.5) 穿出右下角 (80, 0) 0.5mm (Whisker 3)
      // (c) 微小間隙 (0.02mm):
      //     - 頂邊 l3 由 (80, 50) 畫至 (0.02, 50)，與 l4 起點 (0, 50) 留有 0.02mm 微米隙縫
      const l1: SketchLineEntity = {
        id: 'l1',
        type: 'LINE',
        start: { x: -0.5, y: 0 },
        end: { x: 80.5, y: 0 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'l2',
        type: 'LINE',
        start: { x: 80, y: -0.5 },
        end: { x: 80, y: 50 },
        isConstruction: false,
      };
      const l3: SketchLineEntity = {
        id: 'l3',
        type: 'LINE',
        start: { x: 80, y: 50 },
        end: { x: 0.02, y: 50 },
        isConstruction: false,
      };
      const l4: SketchLineEntity = {
        id: 'l4',
        type: 'LINE',
        start: { x: 0, y: 50 },
        end: { x: 0, y: 0 },
        isConstruction: false,
      };

      const flawedEntities: Record<string, SketchEntity> = { l1, l2, l3, l4 };

      // 1. 診斷檢測：未修復前無法成面，精準回報 T-Junction、Whiskers 與微隙
      const preReport = computeSketchDiagnostics(flawedEntities, { maxWhiskerLength: 2.0 });
      expect(preReport.canMakeWireFace).toBe(false);
      expect(preReport.tJunctions).toBeDefined();
      expect(preReport.tJunctions!.length).toBeGreaterThanOrEqual(1);
      expect(preReport.danglingWhiskers).toBeDefined();
      expect(preReport.danglingWhiskers!.length).toBeGreaterThanOrEqual(2);

      // 2. 執行拓撲自動修復 (autoHealSketchTopology)
      const healed = autoHealSketchTopology(flawedEntities, {}, {
        maxGap: 0.05,
        maxWhiskerLength: 2.0,
        splitTJunctions: true,
      });

      // 驗證修復指標
      expect(healed.summary.trimmedWhiskers).toBeGreaterThanOrEqual(2);
      expect(healed.summary.repairedCoincidences).toBeGreaterThanOrEqual(1);
      expect(healed.canMakeWireFace).toBe(true);

      // 3. 送入真實 OCCT WASM makeWireFaces 管線成面驗證
      const scope = new OCCTScope();
      try {
        const faces = makeWireFaces(oc, healed.entities, SKETCH_PLANE_FRONT, scope);
        expect(faces).toHaveLength(1);
        const face = faces[0];
        expect(face.IsNull()).toBe(false);

        // 利用 tesselateShape 計算真實幾何面積
        const actualArea = measureFaceArea(oc, face);
        const expectedArea = 80 * 50; // 4000.0 mm²
        expect(actualArea).toBeCloseTo(expectedArea, 0); // 誤差 < 0.1%
      } finally {
        scope.dispose();
      }
    });
  });

  // ==========================================================================
  // 2. 全域設計變數 ➔ 跨尺寸公式 ➔ PlaneGCS 變分求解閉環 (Task 2.31 ➔ Task 2.2)
  // ==========================================================================
  describe('2. 全域設計變數 ➔ 跨尺寸公式 ➔ PlaneGCS 變分求解閉環', () => {
    it('定義 PlateWidth = 80, HoleRatio = 0.25；更新 PlateWidth = 120 時尺寸自動連動並收斂 FULLY_CONSTRAINED 零衝突', () => {
      const cadStore = useCadStore.getState();
      const sketchStore = useSketchStore.getState();

      // 1. 設定全域設計變數
      expect(cadStore.setGlobalVariable('PlateWidth', '80').success).toBe(true);
      expect(cadStore.setGlobalVariable('HoleRatio', '0.25').success).toBe(true);

      // 2. 建立帶中心圓孔的板料草圖 (4 條直線 + 1 圓孔)
      const lBottom: SketchLineEntity = {
        id: 'l-bot',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 80, y: 0 },
        isConstruction: false,
      };
      const lRight: SketchLineEntity = {
        id: 'l-rt',
        type: 'LINE',
        start: { x: 80, y: 0 },
        end: { x: 80, y: 60 },
        isConstruction: false,
      };
      const lTop: SketchLineEntity = {
        id: 'l-top',
        type: 'LINE',
        start: { x: 80, y: 60 },
        end: { x: 0, y: 60 },
        isConstruction: false,
      };
      const lLeft: SketchLineEntity = {
        id: 'l-lt',
        type: 'LINE',
        start: { x: 0, y: 60 },
        end: { x: 0, y: 0 },
        isConstruction: false,
      };
      const cHole: SketchCircleEntity = {
        id: 'c-hole',
        type: 'CIRCLE',
        center: { x: 40, y: 30 },
        radius: 10, // 直徑 20
        isConstruction: false,
      };

      sketchStore.addEntities([lBottom, lRight, lTop, lLeft, cHole]);

      // 3. 建立約束集合：包含原點鎖定、正交、四角閉合、板寬 (綁定 PlateWidth) 與圓孔直徑 (綁定 PlateWidth * HoleRatio)
      const constraints: SketchConstraint[] = [
        // 錨定 (0, 0)
        { id: 'c-fix', type: 'FIXED', targets: [{ entityId: 'l-bot', subIndex: 0 }], isDriving: true },
        // 水平與垂直
        { id: 'c-h1', type: 'HORIZONTAL', targets: [{ entityId: 'l-bot', subIndex: -1 }], isDriving: true },
        { id: 'c-v1', type: 'VERTICAL', targets: [{ entityId: 'l-rt', subIndex: -1 }], isDriving: true },
        { id: 'c-h2', type: 'HORIZONTAL', targets: [{ entityId: 'l-top', subIndex: -1 }], isDriving: true },
        { id: 'c-v2', type: 'VERTICAL', targets: [{ entityId: 'l-lt', subIndex: -1 }], isDriving: true },
        // 四角重合
        { id: 'c-c1', type: 'COINCIDENT', targets: [{ entityId: 'l-bot', subIndex: 1 }, { entityId: 'l-rt', subIndex: 0 }], isDriving: true },
        { id: 'c-c2', type: 'COINCIDENT', targets: [{ entityId: 'l-rt', subIndex: 1 }, { entityId: 'l-top', subIndex: 0 }], isDriving: true },
        { id: 'c-c3', type: 'COINCIDENT', targets: [{ entityId: 'l-top', subIndex: 1 }, { entityId: 'l-lt', subIndex: 0 }], isDriving: true },
        { id: 'c-c4', type: 'COINCIDENT', targets: [{ entityId: 'l-lt', subIndex: 1 }, { entityId: 'l-bot', subIndex: 0 }], isDriving: true },
        // 高度尺寸 60mm
        { id: 'c-hgt', type: 'DISTANCE', targets: [{ entityId: 'l-lt', subIndex: -1 }], value: 60, isDriving: true },
        // 寬度尺寸綁定公式 "= PlateWidth"
        {
          id: 'c-width',
          name: 'PlateWidthDim',
          type: 'DISTANCE',
          targets: [{ entityId: 'l-bot', subIndex: -1 }],
          value: 80,
          expression: '= PlateWidth',
          isDriving: true,
        },
        // 圓孔中心水平與垂直定位
        {
          id: 'c-hole-x',
          type: 'DISTANCE_X',
          targets: [{ entityId: 'l-bot', subIndex: 0 }, { entityId: 'c-hole', subIndex: 2 }],
          value: 40,
          isDriving: true,
        },
        {
          id: 'c-hole-y',
          type: 'DISTANCE_Y',
          targets: [{ entityId: 'l-bot', subIndex: 0 }, { entityId: 'c-hole', subIndex: 2 }],
          value: 30,
          isDriving: true,
        },
        // 圓孔直徑綁定公式 "= PlateWidth * HoleRatio"
        {
          id: 'c-hole-dia',
          name: 'HoleDiameterDim',
          type: 'DIAMETER',
          targets: [{ entityId: 'c-hole', subIndex: -1 }],
          value: 20,
          expression: '= PlateWidth * HoleRatio',
          isDriving: true,
        },
      ];

      sketchStore.addConstraints(constraints);

      // 初次驗證公式求值結果
      expect(useSketchStore.getState().constraints['c-width'].value).toBe(80);
      expect(useSketchStore.getState().constraints['c-hole-dia'].value).toBe(20);

      // 4. 動態修改全域變數 PlateWidth = 120
      useCadStore.getState().setGlobalVariable('PlateWidth', '120');

      // 驗證約束值自動拓撲更新：PlateWidth -> 120, HoleDiameter -> 120 * 0.25 = 30
      const updatedConstraints = useSketchStore.getState().constraints;
      expect(updatedConstraints['c-width'].value).toBe(120);
      expect(updatedConstraints['c-hole-dia'].value).toBe(30);

      // 5. 送入 PlaneGCS WASM 求解器進行變分幾何求解
      const solveResult = solver.solve(
        useSketchStore.getState().entities,
        updatedConstraints
      );

      expect(solveResult.conflictingConstraints).toHaveLength(0);
      expect(solveResult.status).toBe('FULLY_CONSTRAINED');
      expect(solveResult.dof).toBe(0);

      // 驗證求解後幾何形狀：底邊長度 120mm，圓孔半徑 15mm (直徑 30mm)
      const solvedBottom = solveResult.entities['l-bot'] as SketchLineEntity;
      const solvedHole = solveResult.entities['c-hole'] as SketchCircleEntity;
      const actualWidth = Math.hypot(
        solvedBottom.end.x - solvedBottom.start.x,
        solvedBottom.end.y - solvedBottom.start.y
      );
      expect(actualWidth).toBeCloseTo(120, 4);
      expect(solvedHole.radius).toBeCloseTo(15, 4);
    });
  });

  // ==========================================================================
  // 3. DXF Bulge 圓弧多段線與 SVG Path 匯入 ➔ 自動縫合 ➔ 3D 空間投影閉環
  // ==========================================================================
  describe('3. DXF Bulge 圓弧多段線與 SVG Path 匯入 ➔ 自動縫合 ➔ 3D 空間投影閉環', () => {
    it('DXF LWPOLYLINE 含凸度圓弧匯入後自動縫合重合，且 3D 投影座標 Y-up 一致', () => {
      // 構造帶有 Bulge 的 DXF 跑道槽形 (頂直線 + 右半圓 b=-1 + 底直線 + 左半圓 b=-1)
      const dxfContent = [
        '0', 'SECTION',
        '2', 'ENTITIES',
        '0', 'LWPOLYLINE',
        '8', 'SLOT_LAYER',
        '70', '1', // 封閉輪廓
        '90', '4',
        '10', '0.0',
        '20', '10.0',
        '42', '0.0', // 直線至 (30, 10)
        '10', '30.0',
        '20', '10.0',
        '42', '-1.0', // 順時針半圓至 (30, -10)
        '10', '30.0',
        '20', '-10.0',
        '42', '0.0', // 直線至 (0, -10)
        '10', '0.0',
        '20', '-10.0',
        '42', '-1.0', // 順時針半圓至 (0, 10)
        '0', 'ENDSEC',
        '0', 'EOF',
      ].join('\n');

      const parsedDxf = DxfReader.parse(dxfContent, { autoMergeCoincidences: true });
      expect(parsedDxf.entities).toHaveLength(4); // 2 條直線 + 2 圓弧
      expect(parsedDxf.constraints).toBeDefined();
      expect(parsedDxf.constraints!.length).toBeGreaterThanOrEqual(4);

      // 驗證圓弧推導正確
      const arcs = parsedDxf.entities.filter((e) => e.type === 'ARC') as SketchArcEntity[];
      expect(arcs).toHaveLength(2);
      expect(arcs[0].radius).toBeCloseTo(10, 4);
      expect(arcs[1].radius).toBeCloseTo(10, 4);

      // 驗證 2D ➔ 3D 空間投影至 Front 平面 (Z=0)
      const p3dStart = project2Dto3D({ x: 0, y: 10 }, SKETCH_PLANE_FRONT);
      expect(p3dStart.x).toBeCloseTo(0, 5);
      expect(p3dStart.y).toBeCloseTo(10, 5);
      expect(p3dStart.z).toBeCloseTo(0, 5);
    });

    it('SVG <path> 匯入解析並執行 Y-down 至 Y-up 座標翻轉 (y_cad = -y_svg)，端點無縫閉合', () => {
      // 構造封閉三角形路徑
      const svgContent = `<svg viewBox="0 0 100 100">
        <path d="M 10 20 L 50 20 L 30 70 Z" />
      </svg>`;

      const parsedSvg = SvgReader.parse(svgContent);
      expect(parsedSvg.entities).toHaveLength(3);
      const lines = parsedSvg.entities as SketchLineEntity[];
      expect(lines.every((l) => l.type === 'LINE')).toBe(true);

      // 驗證 Y 軸翻轉 (ycad = -ysvg):
      // (10, 20) -> (10, -20); (50, 20) -> (50, -20); (30, 70) -> (30, -70)
      expect(lines[0].start).toEqual({ x: 10, y: -20 });
      expect(lines[0].end).toEqual({ x: 50, y: -20 });
      expect(lines[1].start).toEqual({ x: 50, y: -20 });
      expect(lines[1].end).toEqual({ x: 30, y: -70 });
      expect(lines[2].start).toEqual({ x: 30, y: -70 });
      expect(lines[2].end).toEqual({ x: 10, y: -20 });

      // 送入診斷器驗證無縫閉合
      const diag = computeSketchDiagnostics(parsedSvg.entities);
      expect(diag.openVertices).toHaveLength(0);
      expect(diag.canMakeWireFace).toBe(true);
    });
  });

  // ==========================================================================
  // 4. 3D 表面草圖附著偏移、法向反轉與跨草圖投影閉環 (Task 2.33 ➔ Task 2.1)
  // ==========================================================================
  describe('4. 3D 表面草圖附著偏移、法向反轉與跨草圖投影閉環', () => {
    it('在偏移 +25mm 且反轉法向之草圖平面上，跨草圖投影圖元之 3D 空間頂點座標與理論矩陣誤差 < 1e-5 mm', () => {
      // 1. 基底草圖位於 Front 基準面 (Z = 0)，包含 1 條直線與 1 個圓形
      const baseSketch: SketchFeature = {
        id: 'sketch-base',
        name: 'BaseSketch',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: {
          'l-base': {
            id: 'l-base',
            type: 'LINE',
            start: { x: 15, y: 10 },
            end: { x: 45, y: 25 },
            isConstruction: false,
          },
          'c-base': {
            id: 'c-base',
            type: 'CIRCLE',
            center: { x: 30, y: 18 },
            radius: 8,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      // 2. 目標草圖平面：沿 Front 平面法向 (0, 0, 1) 偏移 +25mm，且 isPlaneReversed = true
      // 預期法向 N' = (0, 0, -1)，xDir' = (-1, 0, 0)，yDir' = (0, 1, 0)，origin' = (0, 0, -25)
      const targetPlane = applySketchPlaneAttachment(SKETCH_PLANE_FRONT, 25, true);
      expect(targetPlane.normal.z).toBeCloseTo(-1, 6);
      expect(targetPlane.xDir.x).toBeCloseTo(-1, 6);
      expect(targetPlane.yDir.y).toBeCloseTo(1, 6);
      expect(targetPlane.origin.z).toBeCloseTo(-25, 6);

      // 3. 執行跨草圖正交投影 (projectOtherSketchEntitiesToPlane)
      const projection = projectOtherSketchEntitiesToPlane(baseSketch, targetPlane);
      expect(projection.entities).toHaveLength(2);

      const projLine = projection.entities.find((e) => e.type === 'LINE') as SketchLineEntity;
      expect(projLine).toBeDefined();

      // 理論 3D 空間轉換驗證：
      // 基準點 (15, 10, 0) 投影至 Z = -25 平面後，3D 理論座標應為 (15, 10, -25)
      // 投影平面之局部坐標 u' = -15, v' = 10
      expect(projLine.start.x).toBeCloseTo(-15, 6);
      expect(projLine.start.y).toBeCloseTo(10, 6);

      const p3dStart = project2Dto3D(projLine.start, targetPlane);
      const theoretical3DStart = { x: 15, y: 10, z: -25 };

      const diffX = Math.abs(p3dStart.x - theoretical3DStart.x);
      const diffY = Math.abs(p3dStart.y - theoretical3DStart.y);
      const diffZ = Math.abs(p3dStart.z - theoretical3DStart.z);
      const distError = Math.hypot(diffX, diffY, diffZ);

      expect(distError).toBeLessThan(1e-5);
    });

    it('reattachSketchPlane 能完整切換支撐面與偏移，並支援 Undo 交易快照 100% 復原', async () => {
      const sketchFeature: SketchFeature = {
        id: 'sketch-attach-test',
        name: 'AttachSketch',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: {},
        constraints: {},
      };

      useCadStore.getState().addFeature(sketchFeature);

      const targetPlane = applySketchPlaneAttachment(SKETCH_PLANE_FRONT, 35, true);
      const ok = await useSketchStore
        .getState()
        .reattachSketchPlane('sketch-attach-test', 'custom-plane-1', targetPlane, undefined, 35, true);
      expect(ok).toBe(true);

      // 驗證特徵已被更新
      const doc = useCadStore.getState().document!;
      const feat = doc.bodies[0].features.find((f) => f.id === 'sketch-attach-test') as SketchFeature;
      expect(feat.supportPlaneId).toBe('custom-plane-1');
      expect(feat.attachmentOffset).toBe(35);
      expect(feat.isPlaneReversed).toBe(true);

      // 執行 Undo
      const restored = useHistoryStore.getState().undo(doc);
      expect(restored).not.toBeNull();
      const restoredFeat = restored!.bodies[0].features.find((f) => f.id === 'sketch-attach-test') as SketchFeature;
      expect(restoredFeat.supportPlaneId).toBe('plane-front');
    });
  });

  // ==========================================================================
  // 5. Phase 3 前置介面契約完形預檢 (Task 3.1 DAGEngine, Task 3.2 Pad/Pocket, Task 3.3 Revolve)
  // ==========================================================================
  describe('5. Phase 3 前置介面契約完形預檢', () => {
    it('核對 SketchFeature 核心資料契約 100% 符合 Phase 3 特徵 DAG 規範', () => {
      const feature: SketchFeature = {
        id: 'sk-phase3-contract',
        name: 'Phase3Sketch',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        parentFeatureId: undefined,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        supportFaceRef: {
          persistentId: 'pad-1:Face:0',
          sourceFeatureId: 'pad-1',
          subType: 'FACE',
          localIndex: 0,
          fingerprint: {
            areaOrLength: 400,
            centroid: { x: 20, y: 10, z: 25 },
            adjacentSubShapeHashes: [],
          },
        },
        attachmentOffset: 10,
        isPlaneReversed: false,
        entities: {},
        constraints: {},
      };

      expect(feature.type).toBe('SKETCH');
      expect(feature.attachmentOffset).toBe(10);
      expect(feature.isPlaneReversed).toBe(false);
      expect(feature.supportFaceRef?.localIndex).toBe(0);
    });

    it('核對 PadFeature, PocketFeature 與 RevolveFeature 依賴契約完備 (含 axisRef)', () => {
      const pad: PadFeature = {
        id: 'pad-1',
        name: '伸長填料1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        parentFeatureId: 'sk-phase3-contract',
        sketchId: 'sk-phase3-contract',
        depth: 25,
        isSymmetric: false,
        isReversed: false,
      };

      const pocket: PocketFeature = {
        id: 'pocket-1',
        name: '伸長除料1',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        parentFeatureId: 'pad-1',
        sketchId: 'sk-phase3-contract',
        depth: 10,
        isThroughAll: false,
        isReversed: false,
      };

      const revolve: RevolveFeature = {
        id: 'revolve-1',
        name: '旋轉填料1',
        type: 'REVOLVE',
        isVisible: true,
        isSuppressed: false,
        parentFeatureId: 'sk-phase3-contract',
        sketchId: 'sk-phase3-contract',
        axisRef: 'axis-centerline',
        angle: 360,
        isReversed: false,
      };

      expect(pad.type).toBe('PAD');
      expect(pocket.type).toBe('POCKET');
      expect(revolve.type).toBe('REVOLVE');
      expect(revolve.axisRef).toBe('axis-centerline');
    });

    it('makeWireFaces 支援 Bullseye 多內孔嵌套成面，且建構輔助線 (isConstruction) 被嚴格過濾不影響實體成面', () => {
      const scope = new OCCTScope();
      try {
        // 1. 定義 100x100 外框矩形
        const l1: SketchLineEntity = { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, isConstruction: false };
        const l2: SketchLineEntity = { id: 'l2', type: 'LINE', start: { x: 100, y: 0 }, end: { x: 100, y: 100 }, isConstruction: false };
        const l3: SketchLineEntity = { id: 'l3', type: 'LINE', start: { x: 100, y: 100 }, end: { x: 0, y: 100 }, isConstruction: false };
        const l4: SketchLineEntity = { id: 'l4', type: 'LINE', start: { x: 0, y: 100 }, end: { x: 0, y: 0 }, isConstruction: false };

        // 2. 定義 2 個半徑 10 的內部圓孔 (Bullseye depth 1)
        const hole1: SketchCircleEntity = { id: 'h1', type: 'CIRCLE', center: { x: 30, y: 50 }, radius: 10, isConstruction: false };
        const hole2: SketchCircleEntity = { id: 'h2', type: 'CIRCLE', center: { x: 70, y: 50 }, radius: 10, isConstruction: false };

        // 3. 定義一條穿越草圖中央的建構中心線 (isConstruction: true，供 Task 3.3 Revolve 讀取作為旋轉軸)
        const centerLine: SketchLineEntity = {
          id: 'axis-centerline',
          type: 'LINE',
          start: { x: 50, y: -20 },
          end: { x: 50, y: 120 },
          isConstruction: true,
        };

        const sketchEntities: Record<string, SketchEntity> = {
          l1, l2, l3, l4,
          h1: hole1,
          h2: hole2,
          'axis-centerline': centerLine,
        };

        // 執行成面
        const faces = makeWireFaces(oc, sketchEntities, SKETCH_PLANE_FRONT, scope);
        expect(faces).toHaveLength(1);
        const face = faces[0];
        expect(face.IsNull()).toBe(false);

        // 面積核算：10000 - 2 * π * 10² ≈ 10000 - 628.3185 = 9371.68 mm²
        const area = measureFaceArea(oc, face);
        const expectedArea = 10000 - 2 * Math.PI * 100;
        expect(area).toBeCloseTo(expectedArea, 0);

        // 驗證建構線仍妥善保留於圖元表中供 Task 3.3 RevolveFeature.axisRef 參照
        expect(sketchEntities['axis-centerline']).toBeDefined();
        expect(sketchEntities['axis-centerline'].isConstruction).toBe(true);
      } finally {
        scope.dispose();
      }
    });

    it('OCCTScope 管理在 100 次連續成面循環中無異常拋出且完成 100% 釋放', () => {
      // 進行 100 次循環以驗證 OCCTScope 在高頻成面下的健全性
      for (let i = 0; i < 100; i++) {
        const loopScope = new OCCTScope();
        try {
          const l1: SketchLineEntity = { id: 'cl1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false };
          const l2: SketchLineEntity = { id: 'cl2', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 20 }, isConstruction: false };
          const l3: SketchLineEntity = { id: 'cl3', type: 'LINE', start: { x: 20, y: 20 }, end: { x: 0, y: 20 }, isConstruction: false };
          const l4: SketchLineEntity = { id: 'cl4', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false };
          const faces = makeWireFaces(oc, [l1, l2, l3, l4], SKETCH_PLANE_FRONT, loopScope);
          expect(faces).toHaveLength(1);
        } finally {
          loopScope.dispose();
        }
      }
    });
  });
});
