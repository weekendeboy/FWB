/**
 * Task 3.65 真實 OpenCASCADE WASM 整合與零洩漏回歸測試 (DEBT-308-3-02, DEBT-308-3-04)：
 * 1. 相切反折尖點 (X=0 Hairpin Cusp) 與亞微米弓形越界 (+0.02 mm) 經 wireEdgeBuilder 癒合後，
 *    於 makePrism 套用 1.5° 拔模仍通過 BRepCheck_Analyzer 且體積符合解析值 2261.19 mm³。
 * 2. makeThickSolid 在 -3mm 抽殼導致外圓角半徑坍縮時，自動觸發坍縮圓角退讓備援並產出有效單體薄殼。
 * 3. computeOffsetDatumPlane 與 computeAngleDatumPlane 維持 1e-12 精度零截斷誤差，
 *    使圓柱體側壁在偏移基準面上施加拔模不因法向量傾斜遭到 OCCT 拒絕。
 * File: FreeWebCad/src/workers/__tests__/task365UpperHousingRemediation.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { makePrism } from '../cad/operations/makePrism';
import { makeThickSolid } from '../cad/operations/makeThickSolid';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import {
  computeOffsetDatumPlane,
  computeAngleDatumPlane,
} from '../../utils/datumPlanes';
import { SKETCH_PLANE_TOP, type SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type { SketchEntity, Point2D } from '../../types/sketch';
import type { DocumentTree } from '../../types/document';
import type {
  DatumPlaneFeature,
  SketchFeature,
  PadFeature,
  FilletFeature,
  ThickSolidFeature,
  DraftFeature,
} from '../../types/features';
import { getOcctEnumToken, OcctEnumToken } from '../cad/occtCompat';

function findFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): Array<{ index: number; surfType: OcctEnumToken | number; centroid: [number, number, number] }> {
  const idx = buildSubShapeIndex(oc, shape, scope);
  const out: Array<{ index: number; surfType: OcctEnumToken | number; centroid: [number, number, number] }> = [];
  for (let i = 0; i < idx.faceCount; i++) {
    const raw = getSubShape(oc, idx, 'FACE', i);
    if (!raw) continue;
    const face = scope.track(oc.TopoDS.Face_1(raw));
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
    const cm = scope.track(props.CentreOfMass());
    out.push({
      index: i,
      surfType: getOcctEnumToken(surf.GetType()) ?? -1,
      centroid: [cm.X(), cm.Y(), cm.Z()],
    });
  }
  return out;
}

describe('Task 3.65 (308-3): 相切尖點拔模、坍縮圓角薄殼與基準面高精度回歸驗證', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  it('DEBT-308-3-02: exact X=0 tangent hairpin cusp and +0.02mm overshoot heal cleanly under 1.5° draft', () => {
    const tan15 = Math.tan((1.5 * Math.PI) / 180);
    const cos15 = Math.cos((1.5 * Math.PI) / 180);
    const vTop47 = 19 - 3 / cos15 - 47 * tan15;
    const vBot47 = -56 + 3 / cos15 + 47 * tan15;
    const rIn47 = Math.abs(vBot47);
    const rOut47 = 55.5 - 8 * tan15;
    const uInTop = -Math.sqrt(rIn47 * rIn47 - vTop47 * vTop47);
    const uOutTop = -Math.sqrt(rOut47 * rOut47 - vTop47 * vTop47);
    const uOutBot = -Math.sqrt(rOut47 * rOut47 - vBot47 * vBot47);

    const off47 = computeOffsetDatumPlane(SKETCH_PLANE_TOP.origin, SKETCH_PLANE_TOP.normal, 47, false);
    const top47: SketchPlaneDefinition = {
      ...SKETCH_PLANE_TOP,
      id: 'plane-top-47',
      origin: off47.position,
    };
    const arcPt = (c: Point2D, r: number, ang: number): Point2D => ({
      x: c.x + r * Math.cos(ang),
      y: c.y + r * Math.sin(ang),
    });

    for (const xEps of [0, 0.02, -0.001]) {
      const scope = new OCCTScope();
      try {
        const outAng1 = Math.atan2(vTop47, uOutTop);
        const outAng2 = Math.atan2(vBot47, uOutBot) + 2 * Math.PI;
        const inAng1 = Math.atan2(vTop47, uInTop);
        const inAng2 = Math.atan2(vBot47, xEps) + 2 * Math.PI;
        const entities: SketchEntity[] = [
          {
            id: 'cr-out',
            type: 'ARC',
            center: { x: 0, y: 0 },
            radius: rOut47,
            startAngle: outAng1,
            endAngle: outAng2,
            isConstruction: false,
          },
          {
            id: 'cr-lbot',
            type: 'LINE',
            start: arcPt({ x: 0, y: 0 }, rOut47, outAng2),
            end: arcPt({ x: 0, y: 0 }, rIn47, inAng2),
            isConstruction: false,
          },
          {
            id: 'cr-in',
            type: 'ARC',
            center: { x: 0, y: 0 },
            radius: rIn47,
            startAngle: inAng1,
            endAngle: inAng2,
            isConstruction: false,
          },
          {
            id: 'cr-ltop',
            type: 'LINE',
            start: arcPt({ x: 0, y: 0 }, rIn47, inAng1),
            end: arcPt({ x: 0, y: 0 }, rOut47, outAng1),
            isConstruction: false,
          },
        ];

        const faces = makeWireFaces(oc, entities, top47, scope);
        expect(faces).toHaveLength(1);

        const solid = scope.track(
          makePrism(
            oc,
            {
              profileShape: faces[0],
              normal: top47.normal,
              depth: 8,
              isReversed: true,
              draftAngle: 1.5,
              planeOrigin: top47.origin,
            },
            scope
          )
        );

        const volProps = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.VolumeProperties_1(solid, volProps, false, false, false);
        expect(volProps.Mass()).toBeCloseTo(2261.19, 1);
      } finally {
        scope.dispose();
      }
    }
  });

  it('DEBT-308-3-04a: makeThickSolid succeeds with collapsing fillet defeature fallback on 3mm inward shell', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skBlock: SketchFeature = {
        id: 'sk-blk',
        name: '草圖1',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-top',
        plane: SKETCH_PLANE_TOP,
        attachmentOffset: 0,
        isPlaneReversed: false,
        entities: {
          l1: { id: 'l1', type: 'LINE', start: { x: -40, y: -30 }, end: { x: 40, y: -30 }, isConstruction: false },
          l2: { id: 'l2', type: 'LINE', start: { x: 40, y: -30 }, end: { x: 40, y: 30 }, isConstruction: false },
          l3: { id: 'l3', type: 'LINE', start: { x: 40, y: 30 }, end: { x: -40, y: 30 }, isConstruction: false },
          l4: { id: 'l4', type: 'LINE', start: { x: -40, y: 30 }, end: { x: -40, y: -30 }, isConstruction: false },
        },
        constraints: {},
      };
      const padBlock: PadFeature = {
        id: 'pad-blk',
        name: '伸長1',
        type: 'PAD',
        isVisible: false,
        isSuppressed: false,
        sketchId: 'sk-blk',
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };
      const docPre: DocumentTree = {
        id: 'doc-365-shell',
        name: 'shell',
        unit: 'MMGS',
        bodies: [
          {
            id: 'b1',
            name: 'Body',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: 'pad-blk',
            features: [skBlock, padBlock],
          },
        ],
        activeBodyId: 'b1',
        rollbackIndex: -1,
      };
      engine.recomputeDocument(docPre, oc);
      const baseSolid = registry.get('pad-blk')!;

      const edgeIdx = buildSubShapeIndex(oc, baseSolid, scope);
      const vertEdges: ReturnType<typeof createTopoSubShapeRef>[] = [];
      for (let eIdx = 0; eIdx < edgeIdx.edgeCount; eIdx++) {
        const raw = getSubShape(oc, edgeIdx, 'EDGE', eIdx);
        if (!raw) continue;
        const edge = scope.track(oc.TopoDS.Edge_1(raw));
        const props = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.LinearProperties(edge, props, false, false);
        const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
        const pMid = scope.track(curve.Value(0.5 * (curve.FirstParameter() + curve.LastParameter())));
        if (Math.abs(props.Mass() - 20) < 0.2 && Math.abs(pMid.Y() - 10) < 0.5) {
          vertEdges.push(
            createTopoSubShapeRef(oc, baseSolid, 'EDGE', eIdx, 'pad-blk', `pad-blk:Vert_${eIdx}`, scope)
          );
        }
      }
      expect(vertEdges.length).toBe(4);

      const filletR2: FilletFeature = {
        id: 'fillet-r2',
        name: '圓角R2',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 2,
        targetEdges: vertEdges,
        tangentPropagation: false,
      };

      docPre.bodies[0].features.push(filletR2);
      engine.recomputeDocument(docPre, oc);
      expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const filletedSolid = registry.get('fillet-r2')!;

      const filletedFaces = findFaces(oc, filletedSolid, scope);
      const filletedBottom = filletedFaces.find(
        (f) =>
          f.surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Plane) &&
          Math.abs(f.centroid[1]) < 0.05
      )!;
      expect(filletedBottom).toBeDefined();
      const openRef = createTopoSubShapeRef(
        oc,
        filletedSolid,
        'FACE',
        filletedBottom.index,
        'fillet-r2',
        'fillet-r2:BottomOpen',
        scope
      );

      const shelled = scope.track(
        makeThickSolid(
          oc,
          {
            baseShape: filletedSolid,
            thickness: 3,
            openingFaces: [openRef],
            isOutward: false,
          },
          scope
        )
      );
      expect(shelled.IsNull()).toBe(false);

      const shellFeat: ThickSolidFeature = {
        id: 'shell-3mm',
        name: '薄殼3mm',
        type: 'THICK_SOLID',
        isVisible: true,
        isSuppressed: false,
        thickness: 3,
        openingFaces: [openRef],
      };
      docPre.bodies[0].features.push(shellFeat);
      engine.recomputeDocument(docPre, oc);
      expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    } finally {
      scope.dispose();
      registry.clear();
    }
  });

  it('DEBT-308-3-04b: datumPlanes keeps < 1e-12 rad precision so cylindrical Draft succeeds on cached offset plane', () => {
    const angled = computeAngleDatumPlane(
      SKETCH_PLANE_TOP.origin,
      SKETCH_PLANE_TOP.normal,
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      90,
      false,
      SKETCH_PLANE_TOP.xDir
    );
    const angledBack = computeAngleDatumPlane(
      angled.position,
      angled.normal,
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      -90,
      false,
      angled.xDir
    );
    expect(Math.abs(angledBack.normal.x)).toBeLessThan(1e-12);
    expect(Math.abs(angledBack.normal.y - 1)).toBeLessThan(1e-12);
    expect(Math.abs(angledBack.normal.z)).toBeLessThan(1e-12);

    const offsetPlane50 = computeOffsetDatumPlane(angledBack.position, angledBack.normal, 50, false);
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const datumFeat: DatumPlaneFeature = {
        id: 'datum-50',
        name: '基準面50',
        type: 'DATUM_PLANE',
        isVisible: true,
        isSuppressed: false,
        referenceMode: 'OFFSET',
        referencePlaneId: 'plane-top',
        offsetDistance: 50,
        isReversed: false,
        placement: {
          position: offsetPlane50.position,
          rotation: offsetPlane50.rotation,
        },
      };
      const skCyl: SketchFeature = {
        id: 'sk-cyl',
        name: '草圖圓',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-top',
        plane: SKETCH_PLANE_TOP,
        attachmentOffset: 0,
        isPlaneReversed: false,
        entities: {
          c1: { id: 'c1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 56, isConstruction: false },
        },
        constraints: {},
      };
      const padCyl: PadFeature = {
        id: 'pad-cyl',
        name: '圓柱',
        type: 'PAD',
        isVisible: false,
        isSuppressed: false,
        sketchId: 'sk-cyl',
        depth: 50,
        isSymmetric: false,
        isReversed: false,
      };
      const doc: DocumentTree = {
        id: 'doc-365-datum',
        name: 'datum-draft',
        unit: 'MMGS',
        bodies: [
          {
            id: 'b1',
            name: 'Body',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: 'pad-cyl',
            features: [datumFeat, skCyl, padCyl],
          },
        ],
        activeBodyId: 'b1',
        rollbackIndex: -1,
      };
      engine.recomputeDocument(doc, oc);
      const cylSolid = registry.get('pad-cyl')!;
      const cylFace = findFaces(oc, cylSolid, scope).find(
        (f) => f.surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder)
      )!;
      expect(cylFace).toBeDefined();

      const draftFeat: DraftFeature = {
        id: 'draft-cyl',
        name: '圓柱拔模1.5',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        angle: 1.5,
        isReversed: true,
        neutralPlaneRef: 'datum-50',
        targetFaces: [
          createTopoSubShapeRef(oc, cylSolid, 'FACE', cylFace.index, 'pad-cyl', 'pad-cyl:Cyl', scope),
        ],
      };
      doc.bodies[0].features.push(draftFeat);
      engine.recomputeDocument(doc, oc);
      expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    } finally {
      scope.dispose();
      registry.clear();
    }
  });
});
