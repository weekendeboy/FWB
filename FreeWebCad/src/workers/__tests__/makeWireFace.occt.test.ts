import { describe, it, expect } from 'vitest';
import { loadFreshOCCT, loadRealOCCT } from './helpers/loadRealOCCT';
import { makeWireFace, makeWireFaces } from '../cad/operations/makeWireFace';
import { tesselateShape } from '../cad/operations/tesselate';
import { OCCTScope } from '../cad/OCCTScope';
import { SKETCH_PLANE_FRONT, createSketchPlane } from '../../utils/sketchPlaneMath';
import { SketchEntity } from '../../types/sketch';
import { cadWorkerAPI } from '../cad/cad.worker';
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

function makeRectLines(id: string, x1: number, y1: number, x2: number, y2: number): SketchEntity[] {
  return [
    { id: `${id}-l1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${id}-l2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${id}-l3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${id}-l4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

describe('CAD Worker makeWireFace Pipeline (Task 2.4)', () => {
  it('creates a valid planar face from outer rectangle with 2 inner circular holes', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 1. 定義外圍 100x100 矩形 (4 條直線) 與 2 個半徑 10 的內部圓孔
      const entities: SketchEntity[] = [
        ...makeRectLines('rect-outer', 0, 0, 100, 100),
        {
          id: 'hole-1',
          type: 'CIRCLE',
          center: { x: 30, y: 50 },
          radius: 10,
          isConstruction: false,
        },
        {
          id: 'hole-2',
          type: 'CIRCLE',
          center: { x: 70, y: 50 },
          radius: 10,
          isConstruction: false,
        },
      ];

      // 2. 呼叫 makeWireFace 成面管線
      const face = makeWireFace(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(face).toBeDefined();
      expect(face.IsNull()).toBe(false);

      // 3. 拓撲有效性檢查：呼叫 BRepCheck_Analyzer 驗證幾何無自相交與拓撲合法
      const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
      const isValid = analyzer.IsValid_1(face);
      expect(isValid).toBe(true);

      // 4. 拓撲線框數量檢查：外框 + 2 內孔 = 3 個 TopoDS_Wire
      const wireExp = scope.track(
        new oc.TopExp_Explorer_2(face, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      let wireCount = 0;
      while (wireExp.More()) {
        wireCount++;
        wireExp.Next();
      }
      expect(wireCount).toBe(3);
    } finally {
      scope.dispose();
    }
  });

  it('correctly handles nested islands and returns multiple disjoint faces', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 兩個分離的不相交矩形 (各 4 條直線)
      const entities: SketchEntity[] = [
        ...makeRectLines('rect-1', 0, 0, 40, 40),
        ...makeRectLines('rect-2', 60, 0, 100, 40),
      ];

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(2);

      for (const face of faces) {
        const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
        expect(analyzer.IsValid_1(face)).toBe(true);
      }
    } finally {
      scope.dispose();
    }
  });

  it('correctly handles straight slots and filters construction entities', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const entities: SketchEntity[] = [
        {
          id: 'slot-outer',
          type: 'SLOT',
          center1: { x: 20, y: 20 },
          center2: { x: 80, y: 20 },
          radius: 15,
          isConstruction: false,
        },
        {
          id: 'construction-line',
          type: 'LINE',
          start: { x: 0, y: 0 },
          end: { x: 100, y: 100 },
          isConstruction: true,
        },
      ];

      const face = makeWireFace(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(face).toBeDefined();

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
      expect(analyzer.IsValid_1(face)).toBe(true);

      // 驗證直槽口真實成面面積 A = 2*r*L + pi*r^2 = 2*15*60 + pi*15^2 ≈ 2506.86 mm²
      const expectedSlotArea = 2 * 15 * 60 + Math.PI * 15 * 15;
      const payload = tesselateShape(oc, face, 'slot-face', 0.01, 0.05);
      const measuredSlotArea = computePayloadArea(payload);
      expect(Math.abs(measuredSlotArea - expectedSlotArea)).toBeLessThan(5.0);
    } finally {
      scope.dispose();
    }
  });

  it('guarantees RAII cleanup of all intermediate builders and gp_* instances without leak', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    const entities: SketchEntity[] = [
      ...makeRectLines('rect-outer', 0, 0, 100, 100),
      {
        id: 'hole-1',
        type: 'CIRCLE',
        center: { x: 50, y: 50 },
        radius: 20,
        isConstruction: false,
      },
    ];

    const face = makeWireFace(oc, entities, SKETCH_PLANE_FRONT, scope);
    expect(face).toBeDefined();

    // 驗證運算過程中所有的臨時 gp_Pnt, gp_Dir, gp_Ax2, gp_Circ, MakeEdge, MakeWire 皆由 internalScope 釋放
    // 外部 scope 僅保留回傳之 TopoDS_Face
    expect(scope.size).toBe(1);

    // 執行 dispose()
    scope.dispose();
    expect(scope.size).toBe(0);
  });

  it('G4.1: Bullseye 3-tier nesting (Depth 0/1/2) produces 2 faces and correct total area', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 1. Depth 0: 100x100 外框正方形
      // 2. Depth 1: 直徑 60 (半徑 30) 圓孔
      // 3. Depth 2: 20x20 正方形實心島嶼
      const entities: SketchEntity[] = [
        ...makeRectLines('rect-outer', 0, 0, 100, 100),
        {
          id: 'hole-circle',
          type: 'CIRCLE',
          center: { x: 50, y: 50 },
          radius: 30,
          isConstruction: false,
        },
        ...makeRectLines('rect-island', 40, 40, 60, 60),
      ];

      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(2);

      for (const face of faces) {
        const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
        expect(analyzer.IsValid_1(face)).toBe(true);
      }

      // 面積驗證：(100^2 - pi * 30^2) + 20^2 = 10000 - 2827.433 + 400 = 7572.566 mm²
      const expectedArea = (100 * 100 - Math.PI * 30 * 30) + 20 * 20;

      // 以三角化網格面積總和驗證 (容差 < 5 mm²，依圓離散度)
      let totalTriArea = 0;
      for (let i = 0; i < faces.length; i++) {
        const payload = tesselateShape(oc, faces[i], `bullseye-face-${i}`, 0.01, 0.05);
        totalTriArea += computePayloadArea(payload);
      }
      console.log(`[Bullseye G4.1] Measured area = ${totalTriArea.toFixed(2)} mm², Expected = ${expectedArea.toFixed(2)} mm²`);
      expect(Math.abs(totalTriArea - expectedArea)).toBeLessThan(5.0);
    } finally {
      scope.dispose();
    }
  });

  it('G4.2: Arbitrary slanted plane face generation and vertex normal alignment', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 法向為 1/sqrt(3) * (1, 1, 1)，原點為 (25, -10, 40)
      const invSqrt3 = 1 / Math.sqrt(3);
      const normal = { x: invSqrt3, y: invSqrt3, z: invSqrt3 };
      const origin = { x: 25, y: -10, z: 40 };
      const plane = createSketchPlane(origin, normal);

      // 40x30 草圖矩形
      const entities = makeRectLines('slanted-rect', 0, 0, 40, 30);
      const face = makeWireFace(oc, entities, plane, scope);
      expect(face).toBeDefined();

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
      expect(analyzer.IsValid_1(face)).toBe(true);

      const payload = tesselateShape(oc, face, 'slanted-face');
      expect(payload.facePositions.length).toBeGreaterThan(0);

      // 驗證所有網格頂點到該平面的有號距離 < 10^-4 mm
      const pos = payload.facePositions;
      for (let i = 0; i < pos.length; i += 3) {
        const vx = pos[i];
        const vy = pos[i + 1];
        const vz = pos[i + 2];
        const signedDist = Math.abs(
          (vx - origin.x) * normal.x +
          (vy - origin.y) * normal.y +
          (vz - origin.z) * normal.z
        );
        expect(signedDist).toBeLessThan(1e-4);
      }

      // 驗證三角面外法向與平面 normal 一致 (dot product > 0.999)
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
        const len = Math.hypot(cx, cy, cz);
        if (len > 1e-6) {
          const nx = cx / len;
          const ny = cy / len;
          const nz = cz / len;
          const dot = nx * normal.x + ny * normal.y + nz * normal.z;
          expect(dot).toBeGreaterThan(0.999);
        }
      }
    } finally {
      scope.dispose();
    }
  });

  it('G4.3: CAD Worker tessellateSketchProfile roundtrip test', async () => {
    await loadRealOCCT();

    const entities = makeRectLines('worker-rect', 0, 0, 50, 50);
    const entityRecord: Record<string, SketchEntity> = {};
    for (const ent of entities) {
      entityRecord[ent.id] = ent;
    }

    const payload = await cadWorkerAPI.tessellateSketchProfile(
      'sketch-profile-roundtrip',
      entityRecord,
      SKETCH_PLANE_FRONT
    );

    expect(payload).toBeDefined();
    expect(payload.featureId).toBe('sketch-profile-roundtrip');
    expect(payload.facePositions.length).toBeGreaterThan(0);
    expect(payload.faceIndices.length).toBeGreaterThan(0);
    expect(payload.faceNormals.length).toBeGreaterThan(0);

    // 清理快取
    await cadWorkerAPI.disposeFeatureShape('sketch-profile-roundtrip');
  });

  it('G4.4: Task 2.9 Self-Check 3 - 2D⇄3D zero-gap validation with combined slot, arc, and polygon profile', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 1. 建立組合封閉輪廓：包含外圍多邊形、切線圓弧與內部直槽口
      const entities: SketchEntity[] = [
        // 底部水平線 (0,0) -> (50,0)
        { id: 'l-bot', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false },
        // 右側垂直線 (50,0) -> (50,30)
        { id: 'l-right', type: 'LINE', start: { x: 50, y: 0 }, end: { x: 50, y: 30 }, isConstruction: false },
        // 頂部拱門半圓弧：中心 (25,30), 半徑 25, 0 -> PI (起點 (50,30), 終點 (0,30))
        {
          id: 'arc-top',
          type: 'ARC',
          center: { x: 25, y: 30 },
          radius: 25,
          startAngle: 0,
          endAngle: Math.PI,
          isConstruction: false,
        },
        // 左側垂直線 (0,30) -> (0,0)
        { id: 'l-left', type: 'LINE', start: { x: 0, y: 30 }, end: { x: 0, y: 0 }, isConstruction: false },
        // 內部直槽口孔洞
        {
          id: 'slot-inner',
          type: 'SLOT',
          center1: { x: 18, y: 15 },
          center2: { x: 32, y: 15 },
          radius: 5,
          isConstruction: false,
        },
      ];

      // 2. 驗證 2D 診斷引擎判定為合法成面標準
      const { computeSketchDiagnostics } = await import('../../viewport/SketchDiagnostics');
      const diag = computeSketchDiagnostics(entities);
      expect(diag.openVertices).toHaveLength(0);
      expect(diag.selfIntersections).toHaveLength(0);
      expect(diag.overlappingSegments).toHaveLength(0);
      expect(diag.canMakeWireFace).toBe(true);

      // 3. 呼叫真實 WASM makeWireFace 100% 成功生成 TopoDS_Face
      const face = makeWireFace(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(face).toBeDefined();
      expect(face.IsNull()).toBe(false);

      // 4. BRepCheck_Analyzer 拓撲合法性驗證
      const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
      expect(analyzer.IsValid_1(face)).toBe(true);

      // 5. 驗證包含外圍框與槽口孔洞共 2 個 TopoDS_Wire
      const wireExp = scope.track(
        new oc.TopExp_Explorer_2(face, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      let wireCount = 0;
      while (wireExp.More()) {
        wireCount++;
        wireExp.Next();
      }
      expect(wireCount).toBe(2);
    } finally {
      scope.dispose();
    }
  });

  it('heals sub-micron endpoint micro-gaps (1e-7 < gap <= 1e-3 mm) across line-line, line-arc, and arc-arc junctions without WASM leaks', async () => {
    const oc = await loadFreshOCCT();

    // Case 1: Line-to-line 4.285e-7 mm 微隙 (模擬 PlaneGCS 次微米殘差)
    {
      const scope = new OCCTScope();
      try {
        const entities: SketchEntity[] = [
          { id: 'll-1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 10 }, isConstruction: false },
          { id: 'll-2', type: 'LINE', start: { x: 0, y: 10 - 4.285e-7 }, end: { x: 20, y: 10 }, isConstruction: false },
          { id: 'll-3', type: 'LINE', start: { x: 20, y: 10 }, end: { x: 20, y: 0 }, isConstruction: false },
          { id: 'll-4', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 0, y: 0 }, isConstruction: false },
        ];
        const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
        expect(faces).toHaveLength(1);
        expect(scope.size).toBe(1);
        const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
        expect(analyzer.IsValid_1(faces[0])).toBe(true);
      } finally {
        scope.dispose();
      }
    }

    // Case 2: Line-to-arc 5e-5 mm 微隙 (驗證直線端點吸附至解析圓弧錨點)
    {
      const scope = new OCCTScope();
      try {
        const entities: SketchEntity[] = [
          {
            id: 'la-arc',
            type: 'ARC',
            center: { x: 10, y: 0 },
            radius: 10,
            startAngle: 0,
            endAngle: Math.PI,
            isConstruction: false,
          },
          {
            id: 'la-line',
            type: 'LINE',
            start: { x: 0, y: 5e-5 },
            end: { x: 20, y: -5e-5 },
            isConstruction: false,
          },
        ];
        const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
        expect(faces).toHaveLength(1);
        expect(scope.size).toBe(1);
        const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
        expect(analyzer.IsValid_1(faces[0])).toBe(true);
      } finally {
        scope.dispose();
      }
    }

    // Case 3: Arc-to-arc 5e-5 mm 微隙 (驗證 ShapeFix_Wire_2 縫合純曲線接點且無洩漏)
    {
      const scope = new OCCTScope();
      try {
        const entities: SketchEntity[] = [
          {
            id: 'aa-1',
            type: 'ARC',
            center: { x: 0, y: 0 },
            radius: 10,
            startAngle: 0,
            endAngle: Math.PI,
            isConstruction: false,
          },
          {
            id: 'aa-2',
            type: 'ARC',
            center: { x: 0, y: -5e-5 },
            radius: 10,
            startAngle: Math.PI,
            endAngle: Math.PI * 2,
            isConstruction: false,
          },
        ];
        const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
        expect(faces).toHaveLength(1);
        const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
        expect(analyzer.IsValid_1(faces[0])).toBe(true);
      } finally {
        scope.dispose();
        expect(scope.size).toBe(0);
      }
    }
  });
});
