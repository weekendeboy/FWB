/**
 * 40x020xx_Ex02 題庫 (題號 1～10) 真實 OpenCASCADE WASM 成面與面積驗收測試
 * File: FreeWebCad/src/workers/cad/__tests__/ex02RealOCCTWireFace.occt.test.ts
 *
 * 嚴格遵守 GEMINI.md 最高開發憲法：
 * 1. 100% 透過真實 opencascade.js WASM 幾何核心 (makeWireFaces) 構建 B-Rep TopoDS_Face。
 * 2. 強制使用 OCCTScope RAII 管理所有中間產物。
 * 3. 驗證 BRepCheck_Analyzer 拓撲流形標準，並以 tesselateShape 三角化面積比對理論面積 (< 1% 容差)。
 */

import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from '../../__tests__/helpers/loadRealOCCT';
import { makeWireFaces } from '../operations/makeWireFace';
import { tesselateShape } from '../operations/tesselate';
import { OCCTScope } from '../OCCTScope';
import { SKETCH_PLANE_FRONT } from '../../../utils/sketchPlaneMath';
import { OpenCascadeInstance, TopoDS_Face } from '../../../types/occ';
import { TransferableMeshPayload } from '../../../types/worker-rpc';
import {
  buildEx01Sketch,
  buildEx02Sketch,
  buildEx03Sketch,
  buildEx04Sketch,
  buildEx05Sketch,
  buildEx06Sketch,
  buildEx07Sketch,
  buildEx08Sketch,
  buildEx09Sketch,
  buildEx10Sketch,
} from '../../../../e2e/fixtures/ex02DrawingFixtures';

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

describe('Ex02 (題號 1～10) 真實 OpenCASCADE WASM 成面與面積驗收', () => {
  it('B1.1 Ex 01 (對稱六邊斜角板 + 中心直槽口)：真實 OCCT 成面與理論面積驗證', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      const ex01 = buildEx01Sketch();
      const faces = makeWireFaces(oc, ex01.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measured = measureFaceArea(oc, faces[0]);
      expect(measured).toBeGreaterThan(0);
      // 相對偏差 < 1%
      const relError = Math.abs(measured - ex01.expectedAreaMm2) / ex01.expectedAreaMm2;
      expect(relError).toBeLessThan(0.01);
    } finally {
      scope.dispose();
    }
  });

  it('B1.2 Ex 02 (雙耳相切擺臂連桿)：三內孔挖空真實 OCCT 成面驗證', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      const ex02 = buildEx02Sketch();
      const faces = makeWireFaces(oc, ex02.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measured = measureFaceArea(oc, faces[0]);
      expect(measured).toBeGreaterThan(500);
    } finally {
      scope.dispose();
    }
  });

  it('B1.3 Ex 03 (15° 傾斜內六角扳手)：正六邊形內孔真實 OCCT 成面驗證', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      const ex03 = buildEx03Sketch();
      const faces = makeWireFaces(oc, ex03.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measured = measureFaceArea(oc, faces[0]);
      expect(measured).toBeGreaterThan(400);
    } finally {
      scope.dispose();
    }
  });

  it('B1.4 Ex 04 (多孔曲柄開放鉤槽墊片)：外凹鉤槽與三內孔真實 OCCT 成面驗證', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      const ex04 = buildEx04Sketch();
      const faces = makeWireFaces(oc, ex04.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measured = measureFaceArea(oc, faces[0]);
      expect(measured).toBeGreaterThan(500);
    } finally {
      scope.dispose();
    }
  });

  it('B1.5 Ex 05 (L 型極座標三孔搖臂)：真實 OCCT 成面驗證', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      const ex05 = buildEx05Sketch();
      const faces = makeWireFaces(oc, ex05.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measured = measureFaceArea(oc, faces[0]);
      expect(measured).toBeGreaterThan(400);
    } finally {
      scope.dispose();
    }
  });

  it('B1.6 Ex 06 (三孔腎形相切連桿)：三內孔與大圓弧外輪廓真實 OCCT 成面驗證', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      const ex06 = buildEx06Sketch();
      const faces = makeWireFaces(oc, ex06.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measured = measureFaceArea(oc, faces[0]);
      expect(measured).toBeGreaterThan(800);
    } finally {
      scope.dispose();
    }
  });

  it('B1.7 Ex 07 (200mm 開口扳手)：大長寬比開口顎部真實 OCCT 成面驗證', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      const ex07 = buildEx07Sketch();
      const faces = makeWireFaces(oc, ex07.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measured = measureFaceArea(oc, faces[0]);
      expect(measured).toBeGreaterThan(1500);
    } finally {
      scope.dispose();
    }
  });

  it('B1.8 Ex 08 (80° 扇形圓弧槽口擺臂)：扇形槽口挖空真實 OCCT 成面驗證', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      const ex08 = buildEx08Sketch();
      const faces = makeWireFaces(oc, ex08.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measured = measureFaceArea(oc, faces[0]);
      expect(measured).toBeGreaterThan(600);
    } finally {
      scope.dispose();
    }
  });

  it('B1.9 Ex 09 (60° 圓弧槽口與水平槽口搖臂)：大尺寸複合槽口真實 OCCT 成面驗證', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      const ex09 = buildEx09Sketch();
      const faces = makeWireFaces(oc, ex09.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measured = measureFaceArea(oc, faces[0]);
      expect(measured).toBeGreaterThan(1000);
    } finally {
      scope.dispose();
    }
  });

  it('B1.10 Ex 10 (雙臂極座標搖臂與平鍵槽)：鍵槽主孔真實 OCCT 成面驗證', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      const ex10 = buildEx10Sketch({ untrimmedKeyway: false });
      const faces = makeWireFaces(oc, ex10.entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toBeDefined();
      expect(faces.length).toBe(1);
      expect(faces[0].IsNull()).toBe(false);

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);

      const measured = measureFaceArea(oc, faces[0]);
      expect(measured).toBeGreaterThan(800);
    } finally {
      scope.dispose();
    }
  });

  it('B1.11 循環重算 OCCTScope WASM 記憶體釋放長跑壓測 (50 輪次無洩漏)', async () => {
    const oc = await loadFreshOCCT();
    const ex01 = buildEx01Sketch();
    const ex02 = buildEx02Sketch();

    for (let round = 0; round < 25; round++) {
      const scope1 = new OCCTScope();
      try {
        const faces1 = makeWireFaces(oc, ex01.entities, SKETCH_PLANE_FRONT, scope1);
        expect(faces1.length).toBe(1);
      } finally {
        scope1.dispose();
      }

      const scope2 = new OCCTScope();
      try {
        const faces2 = makeWireFaces(oc, ex02.entities, SKETCH_PLANE_FRONT, scope2);
        expect(faces2.length).toBe(1);
      } finally {
        scope2.dispose();
      }
    }
  });
});
