/**
 * Gate 2.B: 10 種進階草圖輪廓真實 OCCT WASM 成面與理論面積驗證
 * File: FreeWebCad/src/workers/__tests__/advancedSketchContours.occt.test.ts
 *
 * 嚴守 GEMINI.md 鐵律二記憶體零洩漏規範：
 * 所有 C++ 暫存物件與 TopoDS_Face 均納入 OCCTScope 在 finally 區塊釋放。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { tesselateShape } from '../cad/operations/tesselate';
import { OCCTScope } from '../cad/OCCTScope';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { SketchEntity } from '../../types/sketch';
import { OpenCascadeInstance, TopoDS_Face } from '../../types/occ';
import { TransferableMeshPayload } from '../../types/worker-rpc';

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

function measureFaceArea(oc: OpenCascadeInstance, face: TopoDS_Face): number {
  const payload = tesselateShape(oc, face, 'mesh-area-test', 0.005, 0.02);
  return computePayloadArea(payload);
}

describe('Gate 2.B: 10 種進階草圖輪廓真實 OCCT WASM 成面驗證', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  });

  it('1. 圓角矩形（含 preserveCorner: true 虛擬建構點過濾）', () => {
    const scope = new OCCTScope();
    try {
      // 40 x 20 矩形，右上角圓角 R = 5
      const entities: SketchEntity[] = [
        // 底邊 (0, 0) -> (40, 0)
        { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false },
        // 右邊 (40, 0) -> (40, 15)
        { id: 'l2', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 15 }, isConstruction: false },
        // 圓角弧 (40, 15) -> (35, 20)，圓心 (35, 15)，半徑 5，逆時針 0 -> PI/2
        {
          id: 'arc-fillet',
          type: 'ARC',
          center: { x: 35, y: 15 },
          radius: 5,
          startAngle: 0,
          endAngle: Math.PI / 2,
          isConstruction: false,
        },
        // 頂邊 (35, 20) -> (0, 20)
        { id: 'l3', type: 'LINE', start: { x: 35, y: 20 }, end: { x: 0, y: 20 }, isConstruction: false },
        // 左邊 (0, 20) -> (0, 0)
        { id: 'l4', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false },
        // preserveCorner: true 生成的虛擬角隅建構點 (40, 20)，必須被 makeWireFaces 自動過濾
        {
          id: 'pt-virtual-corner',
          type: 'POINT',
          position: { x: 40, y: 20 },
          isConstruction: true,
        },
      ];

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toHaveLength(1);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      // 理論面積 A = 40 * 20 - 5^2 * (1 - PI / 4) ≈ 794.635 mm²
      const expectedArea = 800 - 25 * (1 - Math.PI / 4);
      const measuredArea = measureFaceArea(oc, faces[0]);
      expect(Math.abs(measuredArea - expectedArea)).toBeLessThan(0.3);
    } finally {
      scope.dispose();
    }
  });

  it('2. 倒角矩形（ANGLE_DISTANCE 與 preserveCorner: true 虛擬點過濾）', () => {
    const scope = new OCCTScope();
    try {
      // 40 x 20 矩形，右上角 d1 = 6, alpha = 45° (d2 = 6)
      const entities: SketchEntity[] = [
        { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false },
        { id: 'l2', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 14 }, isConstruction: false },
        { id: 'chamfer-line', type: 'LINE', start: { x: 40, y: 14 }, end: { x: 34, y: 20 }, isConstruction: false },
        { id: 'l3', type: 'LINE', start: { x: 34, y: 20 }, end: { x: 0, y: 20 }, isConstruction: false },
        { id: 'l4', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false },
        {
          id: 'pt-chamfer-corner',
          type: 'POINT',
          position: { x: 40, y: 20 },
          isConstruction: true,
        },
      ];

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toHaveLength(1);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      // 理論面積 A = 800 - 0.5 * 6 * 6 = 782 mm²
      const expectedArea = 782;
      const measuredArea = measureFaceArea(oc, faces[0]);
      expect(Math.abs(measuredArea - expectedArea)).toBeLessThan(0.1);
    } finally {
      scope.dispose();
    }
  });

  it('3. PowerTrim 修剪後之 L 型連通封閉輪廓', () => {
    const scope = new OCCTScope();
    try {
      // 6 條線段構成之 L 型輪廓
      const entities: SketchEntity[] = [
        { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false },
        { id: 'l2', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 15 }, isConstruction: false },
        { id: 'l3', type: 'LINE', start: { x: 40, y: 15 }, end: { x: 15, y: 15 }, isConstruction: false },
        { id: 'l4', type: 'LINE', start: { x: 15, y: 15 }, end: { x: 15, y: 30 }, isConstruction: false },
        { id: 'l5', type: 'LINE', start: { x: 15, y: 30 }, end: { x: 0, y: 30 }, isConstruction: false },
        { id: 'l6', type: 'LINE', start: { x: 0, y: 30 }, end: { x: 0, y: 0 }, isConstruction: false },
      ];

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toHaveLength(1);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      // 理論面積 A = 40 * 15 + 15 * 15 = 600 + 225 = 825 mm²
      const expectedArea = 825;
      const measuredArea = measureFaceArea(oc, faces[0]);
      expect(Math.abs(measuredArea - expectedArea)).toBeLessThan(0.1);
    } finally {
      scope.dispose();
    }
  });

  it('4. Split 分割後與新線段構成之五邊形屋頂輪廓', () => {
    const scope = new OCCTScope();
    try {
      // 矩形頂邊分割為兩條斜邊形成屋頂五邊形
      const entities: SketchEntity[] = [
        { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false },
        { id: 'l2', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 20 }, isConstruction: false },
        { id: 'roof-r', type: 'LINE', start: { x: 40, y: 20 }, end: { x: 20, y: 35 }, isConstruction: false },
        { id: 'roof-l', type: 'LINE', start: { x: 20, y: 35 }, end: { x: 0, y: 20 }, isConstruction: false },
        { id: 'l4', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false },
      ];

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toHaveLength(1);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      // 理論面積 A = 40 * 20 + 0.5 * 40 * 15 = 800 + 300 = 1100 mm²
      const expectedArea = 1100;
      const measuredArea = measureFaceArea(oc, faces[0]);
      expect(Math.abs(measuredArea - expectedArea)).toBeLessThan(0.1);
    } finally {
      scope.dispose();
    }
  });

  it('5. Mirror 鏡射對稱封閉六邊形輪廓', () => {
    const scope = new OCCTScope();
    try {
      // 左右對稱對稱軸為 Y 軸 (x = 0)
      const entities: SketchEntity[] = [
        { id: 'r1', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 25, y: 10 }, isConstruction: false },
        { id: 'r2', type: 'LINE', start: { x: 25, y: 10 }, end: { x: 25, y: -10 }, isConstruction: false },
        { id: 'r3', type: 'LINE', start: { x: 25, y: -10 }, end: { x: 0, y: -20 }, isConstruction: false },
        { id: 'm3', type: 'LINE', start: { x: 0, y: -20 }, end: { x: -25, y: -10 }, isConstruction: false },
        { id: 'm2', type: 'LINE', start: { x: -25, y: -10 }, end: { x: -25, y: 10 }, isConstruction: false },
        { id: 'm1', type: 'LINE', start: { x: -25, y: 10 }, end: { x: 0, y: 20 }, isConstruction: false },
      ];

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toHaveLength(1);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      // 理論面積：兩個對稱梯形，高 25，上底 20，下底 40 -> 2 * ((20 + 40) / 2 * 25) = 1500 mm²
      const expectedArea = 1500;
      const measuredArea = measureFaceArea(oc, faces[0]);
      expect(Math.abs(measuredArea - expectedArea)).toBeLessThan(0.1);
    } finally {
      scope.dispose();
    }
  });

  it('6. 2D (2 × 2) 雙軸矩陣陣列多孔島嶼 Bullseye 奇偶分類成面', () => {
    const scope = new OCCTScope();
    try {
      // 外框 100 × 100 矩形，內含 2 × 2 陣列之 4 個半徑 r = 5 圓孔
      const entities: SketchEntity[] = [
        { id: 'out-1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, isConstruction: false },
        { id: 'out-2', type: 'LINE', start: { x: 100, y: 0 }, end: { x: 100, y: 100 }, isConstruction: false },
        { id: 'out-3', type: 'LINE', start: { x: 100, y: 100 }, end: { x: 0, y: 100 }, isConstruction: false },
        { id: 'out-4', type: 'LINE', start: { x: 0, y: 100 }, end: { x: 0, y: 0 }, isConstruction: false },
        // 2 × 2 圓孔 (間距 40，起點 (30, 30))
        { id: 'hole-0-0', type: 'CIRCLE', center: { x: 30, y: 30 }, radius: 5, isConstruction: false },
        { id: 'hole-0-1', type: 'CIRCLE', center: { x: 70, y: 30 }, radius: 5, isConstruction: false },
        { id: 'hole-1-0', type: 'CIRCLE', center: { x: 30, y: 70 }, radius: 5, isConstruction: false },
        { id: 'hole-1-1', type: 'CIRCLE', center: { x: 70, y: 70 }, radius: 5, isConstruction: false },
      ];

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      // Bullseye 分類器應產生 1 個外框且挖除 4 個內孔之單一 Face
      expect(faces).toHaveLength(1);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      // 理論面積 A = 10000 - 4 * (pi * 5^2) = 10000 - 100 * pi ≈ 9685.84 mm²
      const expectedArea = 10000 - 100 * Math.PI;
      const measuredArea = measureFaceArea(oc, faces[0]);
      expect(Math.abs(measuredArea - expectedArea)).toBeLessThan(1.0);
    } finally {
      scope.dispose();
    }
  });

  it('7. Circular Pattern (環狀陣列) 多島嶼獨立面成面', () => {
    const scope = new OCCTScope();
    try {
      // 3 個半徑 6 的互不相交圓形分佈在 120° 環狀陣列上
      const R = 25;
      const r = 6;
      const cx = 50;
      const cy = 50;

      const entities: SketchEntity[] = [
        {
          id: 'circ-0',
          type: 'CIRCLE',
          center: { x: cx + R * Math.cos(0), y: cy + R * Math.sin(0) },
          radius: r,
          isConstruction: false,
        },
        {
          id: 'circ-1',
          type: 'CIRCLE',
          center: { x: cx + R * Math.cos((2 * Math.PI) / 3), y: cy + R * Math.sin((2 * Math.PI) / 3) },
          radius: r,
          isConstruction: false,
        },
        {
          id: 'circ-2',
          type: 'CIRCLE',
          center: { x: cx + R * Math.cos((4 * Math.PI) / 3), y: cy + R * Math.sin((4 * Math.PI) / 3) },
          radius: r,
          isConstruction: false,
        },
      ];

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toHaveLength(3);

      let totalMeasured = 0;
      for (const face of faces) {
        const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
        expect(analyzer.IsValid_1(face)).toBe(true);
        totalMeasured += measureFaceArea(oc, face);
      }

      // 總理論面積 A = 3 * pi * 6^2 = 108 * pi ≈ 339.292 mm²
      const expectedTotal = 108 * Math.PI;
      expect(Math.abs(totalMeasured - expectedTotal)).toBeLessThan(1.0);
    } finally {
      scope.dispose();
    }
  });

  it('8. Regular Polygon（正六邊形，建構圓與中心點自動過濾）', () => {
    const scope = new OCCTScope();
    try {
      const R = 10;
      const center = { x: 20, y: 20 };
      const n = 6;

      const entities: SketchEntity[] = [];

      // 建構外接圓 (isConstruction: true，應被乾淨過濾)
      entities.push({
        id: 'poly-ref-circle',
        type: 'CIRCLE',
        center,
        radius: R,
        isConstruction: true,
      });

      // 中心點 (POINT，應被乾淨過濾)
      entities.push({
        id: 'poly-center-pt',
        type: 'POINT',
        position: center,
        isConstruction: true,
      });

      // 6 條邊線
      for (let i = 0; i < n; i++) {
        const a1 = (i * 2 * Math.PI) / n;
        const a2 = ((i + 1) * 2 * Math.PI) / n;
        entities.push({
          id: `poly-edge-${i}`,
          type: 'LINE',
          start: { x: center.x + R * Math.cos(a1), y: center.y + R * Math.sin(a1) },
          end: { x: center.x + R * Math.cos(a2), y: center.y + R * Math.sin(a2) },
          isConstruction: false,
        });
      }

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toHaveLength(1);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      // 正六邊形理論面積 A = (3 * sqrt(3) / 2) * R^2 ≈ 259.8076 mm²
      const expectedArea = ((3 * Math.sqrt(3)) / 2) * R * R;
      const measuredArea = measureFaceArea(oc, faces[0]);
      expect(Math.abs(measuredArea - expectedArea)).toBeLessThan(0.3);
    } finally {
      scope.dispose();
    }
  });

  it('9. Centerpoint Straight Slot（中心點直槽口，中心點 POINT 自動過濾）', () => {
    const scope = new OCCTScope();
    try {
      const L = 20; // 圓心距
      const r = 5; // 槽口半徑

      const entities: SketchEntity[] = [
        // 直槽口圖元 (SLOT)
        {
          id: 'slot-straight',
          type: 'SLOT',
          center1: { x: 10, y: 0 },
          center2: { x: 30, y: 0 },
          radius: r,
          isConstruction: false,
        },
        // 中心點 POINT (應被自動過濾)
        {
          id: 'slot-center-point',
          type: 'POINT',
          position: { x: 20, y: 0 },
          isConstruction: true,
        },
      ];

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toHaveLength(1);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      // 理論面積 A = 2 * r * L + pi * r^2 = 2 * 5 * 20 + 25 * pi = 200 + 25*pi ≈ 278.5398 mm²
      const expectedArea = 2 * r * L + Math.PI * r * r;
      const measuredArea = measureFaceArea(oc, faces[0]);
      expect(Math.abs(measuredArea - expectedArea)).toBeLessThan(0.3);
    } finally {
      scope.dispose();
    }
  });

  it('10. Arc Slot（圓弧槽口，建構中心弧過濾，內外弧逆時針 CCW 定義與理論面積）', () => {
    const scope = new OCCTScope();
    try {
      const Rc = 20; // 中心弧半徑
      const theta1 = 0;
      const theta2 = Math.PI / 2;
      const deltaTheta = theta2 - theta1; // pi / 2
      const r = 4; // 槽半徑 (Rc > r)

      // 圓弧槽口分解為 4 段邊界 ARC + 1 段建構中心弧
      // 依規格：全部 4 段 ARC 皆遵守逆時針 CCW startAngle -> endAngle (sweep <= 2*pi)
      const entities: SketchEntity[] = [
        // 1. 建構中心弧 (isConstruction: true，必須被過濾)
        {
          id: 'arc-slot-center-ref',
          type: 'ARC',
          center: { x: 0, y: 0 },
          radius: Rc,
          startAngle: theta1,
          endAngle: theta2,
          isConstruction: true,
        },
        // 2. 外側同心弧 (外半徑 Rc + r = 24，逆時針 0 -> PI/2，由 (24, 0) 掃至 (0, 24))
        {
          id: 'arc-slot-outer',
          type: 'ARC',
          center: { x: 0, y: 0 },
          radius: Rc + r,
          startAngle: theta1,
          endAngle: theta2,
          isConstruction: false,
        },
        // 3. 終端圓蓋弧 (圓心在 (0, 20)，半徑 r=4，逆時針 PI/2 -> 3PI/2，由 (0, 24) 掃至 (0, 16))
        {
          id: 'arc-slot-cap2',
          type: 'ARC',
          center: { x: 0, y: Rc },
          radius: r,
          startAngle: Math.PI / 2,
          endAngle: (3 * Math.PI) / 2,
          isConstruction: false,
        },
        // 4. 內側同心弧 (內半徑 Rc - r = 16，逆時針 0 -> PI/2，由 (16, 0) 掃至 (0, 16)，由 makeWireFace 反向接合)
        // 注意：sweep 為槽口張角 PI/2，絕不可誤存為 3PI/2 優弧！
        {
          id: 'arc-slot-inner',
          type: 'ARC',
          center: { x: 0, y: 0 },
          radius: Rc - r,
          startAngle: theta1,
          endAngle: theta2,
          isConstruction: false,
        },
        // 5. 起端圓蓋弧 (圓心在 (20, 0)，半徑 r=4，逆時針 PI -> 2PI，由 (16, 0) 掃至 (24, 0) 接回外弧起點)
        {
          id: 'arc-slot-cap1',
          type: 'ARC',
          center: { x: Rc, y: 0 },
          radius: r,
          startAngle: Math.PI,
          endAngle: 2 * Math.PI,
          isConstruction: false,
        },
      ];

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toHaveLength(1);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      // 理論面積公式：A = 2 * Rc * r * deltaTheta + pi * r^2
      // A = 2 * 20 * 4 * (PI / 2) + pi * 16 = 80*pi + 16*pi = 96*pi ≈ 301.5929 mm²
      const expectedArea = 2 * Rc * r * deltaTheta + Math.PI * r * r;
      const measuredArea = measureFaceArea(oc, faces[0]);
      expect(Math.abs(measuredArea - expectedArea)).toBeLessThan(0.3);
    } finally {
      scope.dispose();
    }
  });
});
