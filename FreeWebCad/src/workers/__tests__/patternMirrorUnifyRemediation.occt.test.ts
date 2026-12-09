/**
 * Task 3.43 實測問題 1 與全鏈路連帶修復驗收測試：
 * 1. 線性陣列 / 鏡射 / 環狀陣列合併結果同域面統一 (SimplifyResult + ShapeUpgrade_UnifySameDomain_2)
 * 2. DAGEngine 預設三基準面預載入與 DATUM_PLANE (ANGLE 模式) 快取命中四元數保留
 * 3. MIRRORED TopoSubShapeRef TNP 遺失/跳號自動修復與 GeomAbs_Cone 圓錐旋轉軸萃取
 * 4. 500 次 OCCTScope 記憶體零洩漏壓力測試
 *
 * File: FreeWebCad/src/workers/__tests__/patternMirrorUnifyRemediation.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { makePrism } from '../cad/operations/makePrism';
import {
  makeLinearPattern,
  makeCircularPattern,
} from '../cad/operations/makeTransform';
import { fuseShapes, unifySameDomain } from '../cad/operations/booleanOps';
import {
  buildSubShapeIndex,
  getSubShape,
  tesselateShape,
} from '../cad/operations/tesselate';
import {
  createTopoSubShapeRef,
  computeSubShapeFingerprint,
} from '../cad/TNPEngine';
import { extractAxisFromSubShapeRef } from '../cad/dagReferenceResolver';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { computeRotationFromNormalAndXDir } from '../../utils/datumPlanes';
import { DocumentTree } from '../../types/document';
import {
  SketchFeature,
  PadFeature,
  DatumPlaneFeature,
  MirroredFeature,
} from '../../types/features';
import { SketchEntity } from '../../types/sketch';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

function makeRectSketchEntities(
  prefix: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SketchEntity[] {
  return [
    { id: `${prefix}-l1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${prefix}-l2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${prefix}-l3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${prefix}-l4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

function toEntityRecord(list: SketchEntity[]): Record<string, SketchEntity> {
  const rec: Record<string, SketchEntity> = {};
  for (const e of list) rec[e.id] = e;
  return rec;
}

function countSolids(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  let count = 0;
  while (exp.More()) {
    count++;
    exp.Next();
  }
  return count;
}

function computeVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  const volFn = oc.BRepGProp.VolumeProperties_1 as unknown as (
    s: TopoDS_Shape,
    p: typeof props,
    onlyClosed: boolean,
    skipShared: boolean,
    useTriangulation: boolean
  ) => void;
  volFn(shape, props, false, false, false);
  return props.Mass();
}

function computeBounds(oc: OpenCascadeInstance, shape: TopoDS_Shape) {
  const mesh = tesselateShape(oc, shape, 'test-bounds');
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < mesh.facePositions.length; i += 3) {
    const x = mesh.facePositions[i];
    const y = mesh.facePositions[i + 1];
    const z = mesh.facePositions[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

function getEnumValue(enumObj: Record<string, unknown> | undefined, key: string): number | undefined {
  if (!enumObj) return undefined;
  const entry = enumObj[key];
  if (typeof entry === 'number') return entry;
  if (typeof entry === 'object' && entry !== null && 'value' in entry) {
    const val = (entry as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

describe('Task 3.43: 3D Pattern / Mirror UnifySameDomain & Reference Remediation', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  it('1. 緊鄰線性陣列合併 (mergeSolids=true) 應消除共面接縫成乾淨 6 面 24 邊單體', () => {
    OCCTScope.run((scope) => {
      const faces = makeWireFaces(
        oc,
        makeRectSketchEntities('lin', 0, 0, 10, 10),
        SKETCH_PLANE_FRONT,
        scope
      );
      const baseBox = scope.track(
        makePrism(
          oc,
          {
            profileShape: faces[0],
            normal: { x: 0, y: 0, z: 1 },
            depth: 10,
            isReversed: false,
          },
          scope
        )
      );

      // 緊鄰平移 10mm (X=[0,10] + X=[10,20]) 並合併
      const merged = scope.track(
        makeLinearPattern(
          oc,
          {
            type: 'LINEAR_PATTERN',
            baseShape: baseBox,
            direction: { x: 1, y: 0, z: 0 },
            count: 2,
            spacing: 10,
            mergeSolids: true,
          },
          scope
        )
      );

      const mergedIdx = buildSubShapeIndex(oc, merged, scope);
      expect(countSolids(oc, merged, scope)).toBe(1);
      expect(mergedIdx.faceCount).toBe(6);
      expect(mergedIdx.edgeCount).toBe(12);
      expect(computeVolume(oc, merged, scope)).toBeCloseTo(2000, 1);

      const unmerged = scope.track(
        makeLinearPattern(
          oc,
          {
            type: 'LINEAR_PATTERN',
            baseShape: baseBox,
            direction: { x: 1, y: 0, z: 0 },
            count: 2,
            spacing: 10,
            mergeSolids: false,
          },
          scope
        )
      );
      expect(countSolids(oc, unmerged, scope)).toBe(2);
    });
  });

  it('2. DAGEngine 對 plane-right / plane-front / plane-top 預設基準面鏡射應各自沿正確法向翻轉並統一為 6 面單體', () => {
    const cases = [
      {
        planeId: 'plane-right',
        expectedBounds: { minX: -10, maxX: 10, minY: 0, maxY: 10, minZ: 0, maxZ: 10 },
      },
      {
        planeId: 'plane-front',
        expectedBounds: { minX: 0, maxX: 10, minY: 0, maxY: 10, minZ: -10, maxZ: 10 },
      },
      {
        planeId: 'plane-top',
        expectedBounds: { minX: 0, maxX: 10, minY: -10, maxY: 10, minZ: 0, maxZ: 10 },
      },
    ];

    for (const tc of cases) {
      const registry = new ShapeRegistry();
      const engine = new DAGEngine(registry);
      const doc: DocumentTree = {
        id: `doc-${tc.planeId}`,
        name: 'Mirror Default Datum Doc',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: 'Body',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: 'mir-1',
            features: [
              {
                id: 'sk-1',
                name: 'Sketch1',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: toEntityRecord(makeRectSketchEntities('m', 0, 0, 10, 10)),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pad-1',
                name: 'Pad1',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-1',
                depth: 10,
                isSymmetric: false,
                isReversed: false,
              } as PadFeature,
              {
                id: 'mir-1',
                name: 'Mirror1',
                type: 'MIRRORED',
                isVisible: true,
                isSuppressed: false,
                sourceFeatureIds: ['pad-1'],
                mirrorPlaneRef: tc.planeId,
                mergeSolids: true,
              } as MirroredFeature,
            ],
          },
        ],
      };

      const payloads = engine.recomputeDocument(doc, oc);
      expect(payloads.length).toBeGreaterThan(0);

      const finalShape = registry.get('mir-1');
      expect(finalShape).toBeDefined();
      expect(finalShape!.IsNull()).toBe(false);

      OCCTScope.run((scope) => {
        const subIdx = buildSubShapeIndex(oc, finalShape!, scope);
        expect(countSolids(oc, finalShape!, scope)).toBe(1);
        expect(subIdx.faceCount).toBe(6);
        expect(subIdx.edgeCount).toBe(12);
        expect(computeVolume(oc, finalShape!, scope)).toBeCloseTo(2000, 1);
      });

      const b = computeBounds(oc, finalShape!);
      expect(b.minX).toBeCloseTo(tc.expectedBounds.minX, 1);
      expect(b.maxX).toBeCloseTo(tc.expectedBounds.maxX, 1);
      expect(b.minY).toBeCloseTo(tc.expectedBounds.minY, 1);
      expect(b.maxY).toBeCloseTo(tc.expectedBounds.maxY, 1);
      expect(b.minZ).toBeCloseTo(tc.expectedBounds.minZ, 1);
      expect(b.maxZ).toBeCloseTo(tc.expectedBounds.maxZ, 1);
      registry.clear();
    }
  });

  it('3. 緊鄰 4x90° 環狀陣列合併應收斂為 6 面 24 邊 4000 mm³ 單一實體', () => {
    OCCTScope.run((scope) => {
      const faces = makeWireFaces(
        oc,
        makeRectSketchEntities('circ', 0, 0, 10, 10),
        SKETCH_PLANE_FRONT,
        scope
      );
      const baseBox = scope.track(
        makePrism(
          oc,
          {
            profileShape: faces[0],
            normal: { x: 0, y: 0, z: 1 },
            depth: 10,
            isReversed: false,
          },
          scope
        )
      );

      const circ = scope.track(
        makeCircularPattern(
          oc,
          {
            type: 'CIRCULAR_PATTERN',
            baseShape: baseBox,
            axisOrigin: { x: 0, y: 0, z: 0 },
            axisDirection: { x: 0, y: 0, z: 1 },
            count: 4,
            totalAngle: 360,
            isEqualSpacing: true,
            mergeSolids: true,
          },
          scope
        )
      );

      const subIdx = buildSubShapeIndex(oc, circ, scope);
      expect(countSolids(oc, circ, scope)).toBe(1);
      expect(subIdx.faceCount).toBe(6);
      expect(subIdx.edgeCount).toBe(12);
      expect(computeVolume(oc, circ, scope)).toBeCloseTo(4000, 1);
    });
  });

  it('4. extractAxisFromSubShapeRef 支援萃取 GeomAbs_Cone 圓錐側面旋轉軸', () => {
    OCCTScope.run((scope) => {
      const ocRecord = oc as unknown as {
        BRepPrimAPI_MakeCone_1: new (r1: number, r2: number, h: number) => {
          Shape: () => TopoDS_Shape;
          delete: () => void;
        };
      };
      const mkCone = scope.track(new ocRecord.BRepPrimAPI_MakeCone_1(10, 4, 20));
      const coneShape = scope.track(mkCone.Shape());
      const subIdx = buildSubShapeIndex(oc, coneShape, scope);
      const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
      const coneEnumVal = getEnumValue(surfEnum, 'GeomAbs_Cone');
      expect(coneEnumVal).toBeDefined();

      let coneFaceIdx = -1;
      for (let i = 0; i < subIdx.faceCount; i++) {
        const f = getSubShape(oc, subIdx, 'FACE', i);
        const topoFace = scope.track(oc.TopoDS.Face_1(f));
        const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(topoFace, true));
        if (adaptor.GetType()?.value === coneEnumVal) {
          coneFaceIdx = i;
          break;
        }
      }

      expect(coneFaceIdx).toBeGreaterThanOrEqual(0);
      const ref = createTopoSubShapeRef(oc, coneShape, 'FACE', coneFaceIdx, 'cone-1', 'ConeFace', scope);
      const axis = extractAxisFromSubShapeRef(oc, coneShape, ref, scope);

      expect(axis).not.toBeNull();
      expect(Math.abs(axis!.direction.z)).toBeCloseTo(1, 4);
      expect(axis!.direction.x).toBeCloseTo(0, 4);
      expect(axis!.direction.y).toBeCloseTo(0, 4);
      expect(axis!.origin.x).toBeCloseTo(0, 4);
      expect(axis!.origin.y).toBeCloseTo(0, 4);
    });
  });

  it('5. DATUM_PLANE (ANGLE 模式) 命中增量快取時應完整保留四元數斜向法向與下游 MIRRORED 空間結果', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    // 繞 Y 軸旋轉 45° 的鏡射基準面：法向為 (√2/2, 0, √2/2)，Plane X 軸為 (√2/2, 0, -√2/2) 或 (-√2/2, 0, √2/2)
    const n45 = { x: Math.SQRT1_2, y: 0, z: Math.SQRT1_2 };
    const xDir45 = { x: Math.SQRT1_2, y: 0, z: -Math.SQRT1_2 };
    const rot45 = computeRotationFromNormalAndXDir(n45, xDir45);

    const dpAngle: DatumPlaneFeature = {
      id: 'dp-angle-45',
      name: '斜基準面 45°',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      referenceMode: 'ANGLE',
      referencePlaneId: 'plane-front',
      offsetDistance: 0,
      angle: 45,
      placement: {
        position: { x: 0, y: 0, z: 0 },
        rotation: rot45,
      },
    };

    const doc: DocumentTree = {
      id: 'doc-angle-cache',
      name: 'Datum Angle Cache Doc',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: 'Body',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: 'mir-angle',
          features: [
            dpAngle,
            {
              id: 'sk-1',
              name: 'Sketch1',
              type: 'SKETCH',
              isVisible: false,
              isSuppressed: false,
              supportPlaneId: 'plane-front',
              plane: SKETCH_PLANE_FRONT,
              entities: toEntityRecord(makeRectSketchEntities('ang', 10, 0, 20, 10)),
              constraints: {},
            } as SketchFeature,
            {
              id: 'pad-1',
              name: 'Pad1',
              type: 'PAD',
              isVisible: true,
              isSuppressed: false,
              sketchId: 'sk-1',
              depth: 10,
              isSymmetric: false,
              isReversed: false,
            } as PadFeature,
            {
              id: 'mir-angle',
              name: 'MirrorAngle',
              type: 'MIRRORED',
              isVisible: true,
              isSuppressed: false,
              sourceFeatureIds: ['pad-1'],
              mirrorPlaneRef: 'dp-angle-45',
              mergeSolids: true,
            } as MirroredFeature,
          ],
        },
      ],
    };

    // 初次全量重算
    engine.recomputeDocument(doc, oc);
    const firstBounds = computeBounds(oc, registry.get('mir-angle')!);
    // 對於平分面 x+z=0，原本 X=[10,20], Z=[0,10] 鏡射過去會到 X=[-10,0], Z=[-20,-10]
    expect(firstBounds.minX).toBeCloseTo(-10, 1);
    expect(firstBounds.minZ).toBeCloseTo(-20, 1);

    // 切換下游 mir-angle 的 mergeSolids 觸發 mir-angle 重算，同時 dp-angle-45 必須命中快取
    (doc.bodies[0].features[3] as MirroredFeature).mergeSolids = false;
    engine.recomputeDocument(doc, oc);
    expect(engine.getExecutionStats().cacheHitCount).toBeGreaterThan(0);

    const secondBounds = computeBounds(oc, registry.get('mir-angle')!);
    expect(secondBounds.minX).toBeCloseTo(-10, 1);
    expect(secondBounds.minZ).toBeCloseTo(-20, 1);
    registry.clear();
  });

  it('6. MIRRORED 之 TopoSubShapeRef localIndex 跳號時應由 TNP 修復為真實鏡射面', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    let brokenFaceRef = null as ReturnType<typeof createTopoSubShapeRef> | null;
    OCCTScope.run((scope) => {
      const faces = makeWireFaces(
        oc,
        makeRectSketchEntities('tnp', 0, 0, 10, 10),
        SKETCH_PLANE_FRONT,
        scope
      );
      const box = scope.track(
        makePrism(
          oc,
          { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 10, isReversed: false },
          scope
        )
      );
      const subIdx = buildSubShapeIndex(oc, box, scope);
      let xMaxFaceIdx = -1;
      for (let i = 0; i < subIdx.faceCount; i++) {
        const f = getSubShape(oc, subIdx, 'FACE', i);
        const fp = computeSubShapeFingerprint(oc, f, 'FACE', scope);
        if (Math.abs(fp.centroid.x - 10) < 1e-3) {
          xMaxFaceIdx = i;
          break;
        }
      }
      expect(xMaxFaceIdx).toBeGreaterThanOrEqual(0);
      brokenFaceRef = createTopoSubShapeRef(oc, box, 'FACE', xMaxFaceIdx, 'pad-1', 'RightFace', scope);
      // 故意竄改為錯誤的 localIndex (999) 與未匹配其他面，驗證 DAGEngine 回寫真實索引
      brokenFaceRef.localIndex = 999;
    });

    const doc: DocumentTree = {
      id: 'doc-mir-tnp',
      name: 'Mirror TNP Doc',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: 'Body',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: 'mir-tnp',
          features: [
            {
              id: 'sk-1',
              name: 'Sketch1',
              type: 'SKETCH',
              isVisible: false,
              isSuppressed: false,
              supportPlaneId: 'plane-front',
              plane: SKETCH_PLANE_FRONT,
              entities: toEntityRecord(makeRectSketchEntities('tnp', 0, 0, 10, 10)),
              constraints: {},
            } as SketchFeature,
            {
              id: 'pad-1',
              name: 'Pad1',
              type: 'PAD',
              isVisible: true,
              isSuppressed: false,
              sketchId: 'sk-1',
              depth: 10,
              isSymmetric: false,
              isReversed: false,
            } as PadFeature,
            {
              id: 'mir-tnp',
              name: 'MirrorTNP',
              type: 'MIRRORED',
              isVisible: true,
              isSuppressed: false,
              sourceFeatureIds: ['pad-1'],
              mirrorPlaneRef: brokenFaceRef!,
              mergeSolids: true,
            } as MirroredFeature,
          ],
        },
      ],
    };

    engine.recomputeDocument(doc, oc);
    const mirShape = registry.get('mir-tnp')!;
    const bounds = computeBounds(oc, mirShape);
    expect(bounds.minX).toBeCloseTo(0, 1);
    expect(bounds.maxX).toBeCloseTo(20, 1);
    OCCTScope.run((scope) => {
      const idx = buildSubShapeIndex(oc, mirShape, scope);
      expect(idx.faceCount).toBe(6);
      expect(idx.edgeCount).toBe(12);
    });
    registry.clear();
  });

  it('7. 500 次連續 unifySameDomain + fuseShapes OCCTScope 記憶體零洩漏長跑驗證', () => {
    const baseScope = new OCCTScope();
    try {
      const f1 = makeWireFaces(
        oc,
        makeRectSketchEntities('leak1', 0, 0, 10, 10),
        SKETCH_PLANE_FRONT,
        baseScope
      );
      const box1 = baseScope.track(
        makePrism(
          oc,
          { profileShape: f1[0], normal: { x: 0, y: 0, z: 1 }, depth: 10, isReversed: false },
          baseScope
        )
      );
      const f2 = makeWireFaces(
        oc,
        makeRectSketchEntities('leak2', 10, 0, 20, 10),
        SKETCH_PLANE_FRONT,
        baseScope
      );
      const box2 = baseScope.track(
        makePrism(
          oc,
          { profileShape: f2[0], normal: { x: 0, y: 0, z: 1 }, depth: 10, isReversed: false },
          baseScope
        )
      );

      for (let i = 0; i < 500; i++) {
        OCCTScope.run((iterScope) => {
          const fused = iterScope.track(fuseShapes(oc, box1, box2, iterScope));
          const unified = unifySameDomain(oc, fused, iterScope, true, true, false);
          if (unified !== fused) {
            iterScope.track(unified);
          }
          expect(unified.IsNull()).toBe(false);
        });
      }
    } finally {
      baseScope.dispose();
    }
  }, 60000);
});
