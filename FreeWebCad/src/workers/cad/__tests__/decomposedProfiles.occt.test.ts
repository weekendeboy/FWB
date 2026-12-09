import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from '../../__tests__/helpers/loadRealOCCT';
import { makeWireFaces } from '../operations/makeWireFace';
import { tesselateShape } from '../operations/tesselate';
import { OCCTScope } from '../OCCTScope';
import { SKETCH_PLANE_FRONT } from '../../../utils/sketchPlaneMath';
import { decomposeStraightSlot } from '../../../viewport/generators/slotDecomposer';
import {
  generateArcSlot,
  generate3PointArcSlot,
  arcFromStartEndAndPoint,
} from '../../../utils/sketchGeometry';
import { SketchEntity } from '../../../types/sketch';
import { OpenCascadeInstance, TopoDS_Face } from '../../../types/occ';
import { TransferableMeshPayload } from '../../../types/worker-rpc';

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
  const payload = tesselateShape(oc, face, 'mesh-area-test', 0.001, 0.005);
  return computePayloadArea(payload);
}

describe('Task 2.29 / Gate 2.F: 4 種槽口真實 OCCT WASM 成面與長跑零洩漏驗證', () => {
  it('1. 直槽口 (Straight Slot) 真實成面與理論面積驗證 (< 0.1% 偏差)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const c1 = { x: -20, y: 0 };
      const c2 = { x: 20, y: 0 };
      const radius = 10;
      const L = Math.hypot(c2.x - c1.x, c2.y - c1.y); // 40
      const expectedArea = 2 * radius * L + Math.PI * radius * radius;

      const decomposed = decomposeStraightSlot(c1, c2, radius, { prefix: 'test-straight-slot' });

      const faces = makeWireFaces(oc, decomposed.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measuredArea = measureFaceArea(oc, faces[0]);
      const relError = Math.abs(measuredArea - expectedArea) / expectedArea;
      expect(relError).toBeLessThan(0.001); // 偏差 < 0.1%
    } finally {
      scope.dispose();
    }
  });

  it('2. 中心槽口 (Centerpoint Straight Slot) 真實成面與理論面積驗證 (< 0.1% 偏差)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const c1 = { x: -15, y: -10 };
      const c2 = { x: 15, y: 10 };
      const radius = 8;
      const L = Math.hypot(c2.x - c1.x, c2.y - c1.y); // sqrt(1300) ~ 36.0555
      const expectedArea = 2 * radius * L + Math.PI * radius * radius;

      const decomposed = decomposeStraightSlot(c1, c2, radius, {
        isCenterPoint: true,
        prefix: 'test-center-slot',
      });

      const faces = makeWireFaces(oc, decomposed.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measuredArea = measureFaceArea(oc, faces[0]);
      const relError = Math.abs(measuredArea - expectedArea) / expectedArea;
      expect(relError).toBeLessThan(0.001); // 偏差 < 0.1%
    } finally {
      scope.dispose();
    }
  });

  it('3. 圓弧槽口 (Centerpoint Arc Slot) 真實成面與理論面積驗證 (< 0.1% 偏差)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const center = { x: 0, y: 0 };
      const arcRadius = 50;
      const startAngle = 0;
      const endAngle = Math.PI / 2;
      const slotRadius = 10;
      const sweep = Math.PI / 2;
      const expectedArea = 2 * arcRadius * slotRadius * sweep + Math.PI * slotRadius * slotRadius; // 600 * PI

      const arcSlot = generateArcSlot(
        center,
        arcRadius,
        startAngle,
        endAngle,
        slotRadius,
        'test-arc-slot'
      );

      const faces = makeWireFaces(oc, arcSlot.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measuredArea = measureFaceArea(oc, faces[0]);
      const relError = Math.abs(measuredArea - expectedArea) / expectedArea;
      expect(relError).toBeLessThan(0.001); // 偏差 < 0.1%
    } finally {
      scope.dispose();
    }
  });

  it('4. 三點圓弧槽口 (3-Point Arc Slot) 真實成面與理論面積驗證 (< 0.1% 偏差)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const p1 = { x: -40, y: 10 };
      const p2 = { x: 40, y: 10 };
      const pThrough = { x: 0, y: 35 };
      const slotRadius = 8;

      const arcGeom = arcFromStartEndAndPoint(p1, p2, pThrough);
      expect(arcGeom).not.toBeNull();
      if (!arcGeom) throw new Error('arcGeom is null');
      const sweep =
        ((arcGeom.endAngle - arcGeom.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) ||
        2 * Math.PI;
      const expectedArea =
        2 * arcGeom.radius * slotRadius * sweep + Math.PI * slotRadius * slotRadius;

      const slot3p = generate3PointArcSlot(p1, p2, pThrough, slotRadius, 'test-3p-slot');

      const faces = makeWireFaces(oc, slot3p.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measuredArea = measureFaceArea(oc, faces[0]);
      const relError = Math.abs(measuredArea - expectedArea) / expectedArea;
      expect(relError).toBeLessThan(0.001); // 偏差 < 0.1%
    } finally {
      scope.dispose();
    }
  });

  it('5. 圓角矩形過渡面成面驗證 (line + arc transition with startAngle/endAngle)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 40 x 20 矩形，右上角倒圓角 R = 5
      const filletedEntities: SketchEntity[] = [
        { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false },
        { id: 'l2', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 15 }, isConstruction: false },
        {
          id: 'arc-fillet',
          type: 'ARC',
          center: { x: 35, y: 15 },
          radius: 5,
          startAngle: 0,
          endAngle: Math.PI / 2,
          isConstruction: false,
        },
        { id: 'l3', type: 'LINE', start: { x: 35, y: 20 }, end: { x: 0, y: 20 }, isConstruction: false },
        { id: 'l4', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false },
      ];

      const faces = makeWireFaces(oc, filletedEntities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);
    } finally {
      scope.dispose();
    }
  });

  it('6. 4 種槽口輪廓 1,000 次長跑迴圈 makeWireFaces 驗證 OCCTScope 零記憶體膨脹', async () => {
    const oc = await loadFreshOCCT();

    const straight = decomposeStraightSlot({ x: -20, y: 0 }, { x: 20, y: 0 }, 10, {
      prefix: 'leak-straight',
    });
    const centerSlot = decomposeStraightSlot({ x: -15, y: -10 }, { x: 15, y: 10 }, 8, {
      isCenterPoint: true,
      prefix: 'leak-center',
    });
    const arcSlot = generateArcSlot(
      { x: 0, y: 0 },
      50,
      0,
      Math.PI / 2,
      10,
      'leak-arc-slot'
    );
    const slot3p = generate3PointArcSlot(
      { x: -40, y: 10 },
      { x: 40, y: 10 },
      { x: 0, y: 35 },
      8,
      'leak-3p-slot'
    );

    const slotEntitySets = [
      straight.entities,
      centerSlot.entities,
      arcSlot.entities,
      slot3p.entities,
    ];

    // 預熱 20 次
    for (let i = 0; i < 20; i++) {
      const scope = new OCCTScope();
      try {
        makeWireFaces(oc, slotEntitySets[i % 4], SKETCH_PLANE_FRONT, scope);
      } finally {
        scope.dispose();
      }
    }

    const initialHeap = (oc as any).HEAPU8 ? (oc as any).HEAPU8.byteLength : 0;

    // 長跑 1,000 次，輪流建立 4 種槽口面
    for (let i = 0; i < 1000; i++) {
      const scope = new OCCTScope();
      try {
        const faces = makeWireFaces(oc, slotEntitySets[i % 4], SKETCH_PLANE_FRONT, scope);
        if (i % 250 === 0) {
          expect(faces.length).toBe(1);
        }
      } finally {
        scope.dispose();
      }
    }

    const finalHeap = (oc as any).HEAPU8 ? (oc as any).HEAPU8.byteLength : 0;
    // WASM 線性堆積記憶體無階梯式膨脹
    expect(finalHeap).toBe(initialHeap);
  }, 120000);
});
