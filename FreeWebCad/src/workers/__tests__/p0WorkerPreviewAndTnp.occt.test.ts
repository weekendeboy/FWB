/**
 * Task 3.85 無頭 OpenCASCADE WASM 驗收測試：
 * 1. DatumPlane 變更觸發 SPIRAL / PROJECTED_CURVE 與 SWEEP (pathSpiralId / pathCurveFeatureId) 指紋連動重算
 * 2. cadWorkerAPI.generateFeaturePreview 五大 P0 能力輕量降載即時預覽 (SPIRAL / PROJECTED_CURVE / SURFACE_SWEEP / 進階 LOFT / SURFACE_LOFT / SURFACE_BOUNDARY / Setback FILLET)
 * 3. TNP 幾何重定位修復回寫 DAGRecomputeMetadata.repairedFeatures
 * 4. tesselateShape 多實體 solidSubRanges 歸屬標記與 50 次 Copy_2 清除網格重細分 HEAPU8 零洩漏壓測
 *
 * File: FreeWebCad/src/workers/__tests__/p0WorkerPreviewAndTnp.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { cadWorkerAPI } from '../cad/cad.worker';
import { buildSubShapeIndex, getSubShape, tesselateShape } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import type { DocumentTree } from '../../types/document';
import type {
  DatumPlaneFeature,
  FeatureNode,
  FilletFeature,
  LoftFeature,
  PadFeature,
  ProjectedCurveFeature,
  SketchFeature,
  SpiralCurveFeature,
  SurfaceBoundaryFeature,
  SurfaceLoftFeature,
  SurfaceSweepFeature,
  SweepFeature,
} from '../../types/features';
import type { SketchEntity, SketchPlaneDefinition } from '../../types/sketch';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

const XY_PLANE: SketchPlaneDefinition = {
  id: 'plane-top',
  name: 'Top Plane',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

function makeZPlane(id: string, z: number): SketchPlaneDefinition {
  return {
    id,
    name: id,
    origin: { x: 0, y: 0, z },
    normal: { x: 0, y: 0, z: 1 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };
}

function makeYZPlane(id: string, x: number): SketchPlaneDefinition {
  return {
    id,
    name: id,
    origin: { x, y: 0, z: 0 },
    normal: { x: 1, y: 0, z: 0 },
    xDir: { x: 0, y: 1, z: 0 },
    yDir: { x: 0, y: 0, z: 1 },
  };
}

function makeRectEntities(
  prefix: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Record<string, SketchEntity> {
  return {
    [`${prefix}_l1`]: {
      id: `${prefix}_l1`,
      type: 'LINE',
      isConstruction: false,
      start: { x: x0, y: y0 },
      end: { x: x1, y: y0 },
    },
    [`${prefix}_l2`]: {
      id: `${prefix}_l2`,
      type: 'LINE',
      isConstruction: false,
      start: { x: x1, y: y0 },
      end: { x: x1, y: y1 },
    },
    [`${prefix}_l3`]: {
      id: `${prefix}_l3`,
      type: 'LINE',
      isConstruction: false,
      start: { x: x1, y: y1 },
      end: { x: x0, y: y1 },
    },
    [`${prefix}_l4`]: {
      id: `${prefix}_l4`,
      type: 'LINE',
      isConstruction: false,
      start: { x: x0, y: y1 },
      end: { x: x0, y: y0 },
    },
  };
}

function makeCircleEntity(
  id: string,
  cx: number,
  cy: number,
  radius: number
): Record<string, SketchEntity> {
  return {
    [id]: {
      id,
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: cx, y: cy },
      radius,
    },
  };
}

function makeLineSketch(
  id: string,
  plane: SketchPlaneDefinition,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  supportPlaneId = plane.id
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId,
    plane,
    entities: {
      [`${id}_seg`]: {
        id: `${id}_seg`,
        type: 'LINE',
        isConstruction: false,
        start: { x: x0, y: y0 },
        end: { x: x1, y: y1 },
      },
    },
    constraints: {},
  };
}

function makeRectSketch(
  id: string,
  plane: SketchPlaneDefinition,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: makeRectEntities(id, x0, y0, x1, y1),
    constraints: {},
  };
}

function makeCircleSketch(
  id: string,
  plane: SketchPlaneDefinition,
  cx: number,
  cy: number,
  radius: number
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: makeCircleEntity(`${id}_c`, cx, cy, radius),
    constraints: {},
  };
}

function makeDoc(features: FeatureNode[]): DocumentTree {
  return {
    id: 'doc-task385',
    name: 'Task 3.85 P0 Worker Verification',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Part1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: null,
        features,
      },
    ],
  };
}

function findMatchingRefByTargetPoint(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  subType: 'FACE' | 'EDGE' | 'VERTEX',
  target: { x: number; y: number; z: number }
): TopoSubShapeRef {
  const scope = new OCCTScope();
  try {
    const subIdx = buildSubShapeIndex(oc, shape, scope);
    const list =
      subType === 'FACE' ? subIdx.faces : subType === 'EDGE' ? subIdx.edges : subIdx.vertices;
    let bestIdx = -1;
    let bestDist = Infinity;

    for (let i = 0; i < list.length; i++) {
      let cx = 0;
      let cy = 0;
      let cz = 0;
      if (subType === 'VERTEX') {
        const v = scope.track(oc.TopoDS.Vertex_1(list[i]));
        const p = scope.track(oc.BRep_Tool.Pnt(v));
        cx = p.X();
        cy = p.Y();
        cz = p.Z();
      } else if (subType === 'EDGE') {
        const edge = scope.track(oc.TopoDS.Edge_1(list[i]));
        const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
        const mid = (adaptor.FirstParameter() + adaptor.LastParameter()) * 0.5;
        const p = scope.track(adaptor.Value(mid));
        cx = p.X();
        cy = p.Y();
        cz = p.Z();
      } else {
        const props = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.SurfaceProperties_1(list[i], props, false, false);
        const c = scope.track(props.CentreOfMass());
        cx = c.X();
        cy = c.Y();
        cz = c.Z();
      }
      const d = Math.hypot(cx - target.x, cy - target.y, cz - target.z);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }

    if (bestIdx < 0) {
      throw new Error(`No ${subType} found near target`);
    }
    const subShape = getSubShape(oc, subIdx, subType, bestIdx);
    const fp = computeSubShapeFingerprint(oc, subShape, subType, scope);
    return {
      persistentId: `${sourceFeatureId}:${subType}:${bestIdx}`,
      sourceFeatureId,
      subType,
      localIndex: bestIdx,
      fingerprint: fp,
    };
  } finally {
    scope.dispose();
  }
}

describe('Task 3.85: P0 Worker 指紋連動、TNP 回寫、輕量預覽與網格安全閉環', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  it('T1: DatumPlane 變更連動 SPIRAL / PROJECTED_CURVE 與 SWEEP 路徑切換指紋精準失效', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const datumCurvePlane: DatumPlaneFeature = {
      id: 'dp_curve',
      name: 'Curve Offset Plane',
      type: 'DATUM_PLANE',
      isVisible: false,
      isSuppressed: false,
      referenceMode: 'OFFSET',
      referencePlaneId: 'plane-front',
      offsetDistance: 20,
      isReversed: false,
      placement: {
        position: { x: 0, y: 0, z: 20 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      },
    };

    const padBase: PadFeature = {
      id: 'pad_base',
      name: 'Base Plate',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_base',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };

    const skSrc: SketchFeature = makeLineSketch(
      'sk_proj_src',
      makeZPlane('dp_curve', 20),
      5,
      10,
      25,
      10,
      'dp_curve'
    );

    const spiral1: SpiralCurveFeature = {
      id: 'spiral_1',
      name: 'Spiral 1',
      type: 'SPIRAL',
      isVisible: true,
      isSuppressed: false,
      lawType: 'ARCHIMEDEAN',
      basePlaneOrFaceRef: 'dp_curve',
      centerOffset: { u: 0, v: 0 },
      startRadius: 10,
      pitch: 4,
      revolutions: 0.75,
      startAngleDeg: 0,
      direction: 'OUTWARD',
      handedness: 'CCW',
    };

    const proj1: ProjectedCurveFeature = {
      id: 'proj_1',
      name: 'Projected 1',
      type: 'PROJECTED_CURVE',
      isVisible: true,
      isSuppressed: false,
      mode: 'SKETCH_ON_FACE',
      sourceSketchId: 'sk_proj_src',
      targetPlaneId: 'dp_curve',
      customDirection: { x: 0, y: 0, z: -1 },
      resultFilter: 'CLOSEST_TO_SOURCE',
    };

    const skProfileSpiral: SketchFeature = makeCircleSketch(
      'sk_sw_prof',
      makeYZPlane('p_yz_10', 10),
      0,
      20,
      1.2
    );

    const sweepPath: SweepFeature = {
      id: 'sweep_1',
      name: 'Sweep 1',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk_sw_prof',
      pathSpiralId: 'spiral_1',
      orientationMode: 'STANDARD',
      transitionMode: 'TRANSFORMED',
      mergeSolids: false,
    };

    const doc = makeDoc([
      datumCurvePlane,
      makeRectSketch('sk_base', XY_PLANE, 0, 0, 30, 30),
      padBase,
      skSrc,
      spiral1,
      proj1,
      skProfileSpiral,
      sweepPath,
    ]);

    const meshes1 = engine.recomputeDocument(doc, oc);
    const meta1 = engine.getLastRecomputeMetadata()!;
    expect(meta1.tipFeatureId).toBe('sweep_1');
    expect(meta1.featureStatuses?.['spiral_1']).toBe('SUCCESS');
    expect(meta1.featureStatuses?.['proj_1']).toBe('SUCCESS');
    expect(meta1.featureStatuses?.['sweep_1']).toBe('SUCCESS');

    const spiralMesh1 = meshes1.find((m) => m.featureId === 'spiral_1');
    const projMesh1 = meshes1.find((m) => m.featureId === 'proj_1');
    expect(spiralMesh1?.bodyKind).toBe('CURVE');
    expect(projMesh1?.bodyKind).toBe('CURVE');
    expect(Math.abs(spiralMesh1!.boundingBox.min.z - 20)).toBeLessThan(0.05);
    expect(Math.abs(projMesh1!.boundingBox.min.z - 20)).toBeLessThan(0.05);

    // 二次重算全數命中快取
    engine.recomputeDocument(doc, oc);
    expect(engine.wasRecomputed('spiral_1')).toBe(false);
    expect(engine.wasRecomputed('proj_1')).toBe(false);
    expect(engine.wasRecomputed('sweep_1')).toBe(false);

    // 編輯上游 DatumPlane Z=20 -> Z=35，SPIRAL、PROJECTED_CURVE 與依賴它之 SWEEP 應連動失效重算
    datumCurvePlane.offsetDistance = 35;
    datumCurvePlane.placement = {
      position: { x: 0, y: 0, z: 35 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    };

    const meshes2 = engine.recomputeDocument(doc, oc);
    expect(engine.wasRecomputed('dp_curve')).toBe(true);
    expect(engine.wasRecomputed('spiral_1')).toBe(true);
    expect(engine.wasRecomputed('proj_1')).toBe(true);
    expect(engine.wasRecomputed('sweep_1')).toBe(true);

    const spiralMesh2 = meshes2.find((m) => m.featureId === 'spiral_1');
    const projMesh2 = meshes2.find((m) => m.featureId === 'proj_1');
    expect(Math.abs(spiralMesh2!.boundingBox.min.z - 35)).toBeLessThan(0.05);
    expect(Math.abs(projMesh2!.boundingBox.min.z - 35)).toBeLessThan(0.05);

    // 切換 SWEEP 路徑欄位 pathSpiralId -> pathCurveFeatureId，僅 SWEEP 重算且應精準切換
    const skProfLine = makeCircleSketch('sk_sw_line_prof', makeYZPlane('p_yz_5', 5), 10, 35, 1.0);
    doc.bodies[0].features.splice(doc.bodies[0].features.length - 1, 0, skProfLine);
    sweepPath.profileSketchId = 'sk_sw_line_prof';
    sweepPath.pathSpiralId = undefined;
    sweepPath.pathCurveFeatureId = 'proj_1';

    const meshes3 = engine.recomputeDocument(doc, oc);
    expect(engine.wasRecomputed('spiral_1')).toBe(false);
    expect(engine.wasRecomputed('proj_1')).toBe(false);
    expect(engine.wasRecomputed('sweep_1')).toBe(true);
    const solidMesh3 = meshes3.find((m) => m.featureId === 'sweep_1');
    expect(solidMesh3?.bodyKind).toBe('SOLID');
    expect(solidMesh3!.facePositions.length).toBeGreaterThan(0);

    registry.clear();
    engine.clearFingerprints();
  });

  it('T2: cadWorkerAPI.generateFeaturePreview 接通 SPIRAL / PROJECTED_CURVE / SURFACE_SWEEP / 進階 LOFT / SURFACE_LOFT / SURFACE_BOUNDARY / Setback FILLET', async () => {
    const pZ0 = makeZPlane('p_z0', 0);
    const pZ20 = makeZPlane('p_z20', 20);
    const pXZ: SketchPlaneDefinition = {
      id: 'p_xz',
      name: 'XZ',
      origin: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: -1, z: 0 },
      xDir: { x: 1, y: 0, z: 0 },
      yDir: { x: 0, y: 0, z: 1 },
    };

    const padForSetback: PadFeature = {
      id: 'pad_prev_base',
      name: 'Preview Base Box',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_box',
      depth: 20,
      isSymmetric: false,
      isReversed: false,
    };

    const doc = makeDoc([
      makeRectSketch('sk_box', XY_PLANE, 0, 0, 30, 30),
      padForSetback,
      makeCircleSketch('sk_c0', pZ0, 50, 0, 8),
      makeCircleSketch('sk_c1', pZ20, 50, 0, 5),
      makeLineSketch('sk_guide_line', pXZ, 58, 0, 55, 20),
      makeLineSketch('sk_sw_path', XY_PLANE, 50, 40, 80, 40),
      makeLineSketch('sk_sw_sec', pXZ, 50, 0, 50, 10),
      // 邊界曲面 4 條草圖邊線：在 z=0 構成矩形 [40,60] x [-20,-5]
      makeLineSketch('sk_b_u1', pZ0, 40, -20, 60, -20),
      makeLineSketch('sk_b_u2', pZ0, 40, -5, 60, -5),
      makeLineSketch('sk_b_v1', pZ0, 40, -20, 40, -5),
      makeLineSketch('sk_b_v2', pZ0, 60, -20, 60, -5),
    ]);

    await cadWorkerAPI.recomputeDocument(doc);

    // 建立臨時 shape 以抽取真實 TNP 邊與頂點供 Setback FILLET 預覽
    const tmpRegistry = new ShapeRegistry();
    const tmpEngine = new DAGEngine(tmpRegistry);
    tmpEngine.recomputeDocument(doc, oc);
    const boxShape = tmpRegistry.get('pad_prev_base')!;
    const vCorner = findMatchingRefByTargetPoint(oc, boxShape, 'pad_prev_base', 'VERTEX', {
      x: 30,
      y: 30,
      z: 20,
    });
    const eTopX = findMatchingRefByTargetPoint(oc, boxShape, 'pad_prev_base', 'EDGE', {
      x: 15,
      y: 30,
      z: 20,
    });
    const eTopY = findMatchingRefByTargetPoint(oc, boxShape, 'pad_prev_base', 'EDGE', {
      x: 30,
      y: 15,
      z: 20,
    });
    const eVertZ = findMatchingRefByTargetPoint(oc, boxShape, 'pad_prev_base', 'EDGE', {
      x: 30,
      y: 30,
      z: 10,
    });
    const topFaceRef = findMatchingRefByTargetPoint(oc, boxShape, 'pad_prev_base', 'FACE', {
      x: 15,
      y: 15,
      z: 20,
    });
    tmpRegistry.clear();
    tmpEngine.clearFingerprints();

    // 1. SPIRAL 黃色預覽
    const spiralPrevFeat: SpiralCurveFeature = {
      id: 'prev_spiral',
      name: 'Preview Spiral',
      type: 'SPIRAL',
      isVisible: true,
      isSuppressed: false,
      lawType: 'ARCHIMEDEAN',
      basePlaneOrFaceRef: 'plane-top',
      startRadius: 5,
      pitch: 3,
      revolutions: 1.5,
      startAngleDeg: 0,
      direction: 'OUTWARD',
      handedness: 'CCW',
    };
    const spiralPayload = await cadWorkerAPI.generateFeaturePreview(doc, spiralPrevFeat);
    expect(spiralPayload).not.toBeNull();
    expect(spiralPayload!.bodyKind).toBe('CURVE');
    expect(spiralPayload!.facePositions.length).toBe(0);
    expect(spiralPayload!.edgePositions.length).toBeGreaterThan(0);

    // 2. PROJECTED_CURVE 黃色預覽
    const projPrevFeat: ProjectedCurveFeature = {
      id: 'prev_proj',
      name: 'Preview Projected Curve',
      type: 'PROJECTED_CURVE',
      isVisible: true,
      isSuppressed: false,
      mode: 'SKETCH_ON_FACE',
      sourceSketchId: 'sk_sw_path',
      targetFaces: [topFaceRef],
      customDirection: { x: 0, y: 0, z: -1 },
    };
    // 以貼齊盒頂面的線草圖作為來源以命中頂面
    doc.bodies[0].features.push(makeLineSketch('sk_on_box', makeZPlane('p_z30', 30), 5, 5, 25, 25));
    projPrevFeat.sourceSketchId = 'sk_on_box';
    const projPayload = await cadWorkerAPI.generateFeaturePreview(doc, projPrevFeat);
    expect(projPayload).not.toBeNull();
    expect(projPayload!.bodyKind).toBe('CURVE');
    expect(projPayload!.facePositions.length).toBe(0);
    expect(projPayload!.edgePositions.length).toBeGreaterThan(0);

    // 3. SURFACE_SWEEP 降載預覽 (previewMode: true -> 14 站且輸出 bodyKind: 'SURFACE')
    const surfSweepPrev: SurfaceSweepFeature = {
      id: 'prev_surf_sweep',
      name: 'Preview Surface Sweep',
      type: 'SURFACE_SWEEP',
      isVisible: true,
      isSuppressed: false,
      profileSketchId: 'sk_sw_sec',
      pathSketchId: 'sk_sw_path',
      orientationMode: 'RMF_CUSTOM',
      stationCount: 30,
    };
    const surfSweepPayload = await cadWorkerAPI.generateFeaturePreview(doc, surfSweepPrev);
    expect(surfSweepPayload).not.toBeNull();
    expect(surfSweepPayload!.bodyKind).toBe('SURFACE');
    expect(surfSweepPayload!.facePositions.length).toBeGreaterThan(0);

    // 4. 進階 LOFT（含 guideCurves）與 SURFACE_LOFT 降載預覽
    const advLoftPrev: LoftFeature = {
      id: 'prev_adv_loft',
      name: 'Preview Advanced Loft',
      type: 'LOFT',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      sections: [
        { refType: 'SKETCH', refId: 'sk_c0' },
        { refType: 'SKETCH', refId: 'sk_c1' },
      ],
      guideCurves: [{ id: 'g1', refType: 'SKETCH', sketchId: 'sk_guide_line' }],
      isSolid: true,
      isRuled: false,
      isClosed: false,
      stationDensity: 12,
    };
    const advLoftPayload = await cadWorkerAPI.generateFeaturePreview(doc, advLoftPrev);
    expect(advLoftPayload).not.toBeNull();
    expect(advLoftPayload!.facePositions.length).toBeGreaterThan(0);

    const surfLoftPrev: SurfaceLoftFeature = {
      id: 'prev_surf_loft',
      name: 'Preview Surface Loft',
      type: 'SURFACE_LOFT',
      isVisible: true,
      isSuppressed: false,
      sections: [
        { refType: 'SKETCH', refId: 'sk_c0' },
        { refType: 'SKETCH', refId: 'sk_c1' },
      ],
      guideCurves: [{ id: 'g1', refType: 'SKETCH', sketchId: 'sk_guide_line' }],
      stationDensity: 12,
    };
    const surfLoftPayload = await cadWorkerAPI.generateFeaturePreview(doc, surfLoftPrev);
    expect(surfLoftPayload).not.toBeNull();
    expect(surfLoftPayload!.bodyKind).toBe('SURFACE');
    expect(surfLoftPayload!.facePositions.length).toBeGreaterThan(0);

    // 5. SURFACE_BOUNDARY 降載預覽
    const surfBoundaryPrev: SurfaceBoundaryFeature = {
      id: 'prev_surf_bnd',
      name: 'Preview Surface Boundary',
      type: 'SURFACE_BOUNDARY',
      isVisible: true,
      isSuppressed: false,
      direction1Curves: [
        { edgeRef: { sketchId: 'sk_b_u1', entityId: 'sk_b_u1_seg' }, continuity: 'C0' },
        { edgeRef: { sketchId: 'sk_b_u2', entityId: 'sk_b_u2_seg' }, continuity: 'C0' },
      ],
      direction2Curves: [
        { edgeRef: { sketchId: 'sk_b_v1', entityId: 'sk_b_v1_seg' }, continuity: 'C0' },
        { edgeRef: { sketchId: 'sk_b_v2', entityId: 'sk_b_v2_seg' }, continuity: 'C0' },
      ],
    };
    const surfBndPayload = await cadWorkerAPI.generateFeaturePreview(doc, surfBoundaryPrev);
    expect(surfBndPayload).not.toBeNull();
    expect(surfBndPayload!.bodyKind).toBe('SURFACE');
    expect(surfBndPayload!.facePositions.length).toBeGreaterThan(0);

    // 6. Setback FILLET 預覽 (previewMode: true -> 強制 G1/Degree=3/NbPtsOnCur=10/NbIter=1)
    const setbackFilletPrev: FilletFeature = {
      id: 'prev_setback_fillet',
      name: 'Preview Setback Fillet',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      mode: 'CONSTANT',
      radius: 3,
      targetEdges: [eTopX, eTopY, eVertZ],
      setbackVertices: [
        {
          vertexRef: vCorner,
          continuity: 'G2',
          edgeDistances: [
            { edgeRef: eTopX, setbackDistance: 8 },
            { edgeRef: eTopY, setbackDistance: 8 },
            { edgeRef: eVertZ, setbackDistance: 8 },
          ],
        },
      ],
    };
    const setbackPayload = await cadWorkerAPI.generateFeaturePreview(doc, setbackFilletPrev);
    expect(setbackPayload).not.toBeNull();
    expect(setbackPayload!.facePositions.length).toBeGreaterThan(0);
    expect(setbackPayload!.edgePositions.length).toBeGreaterThan(0);

    await cadWorkerAPI.disposeAll();
  });

  it('T3: 上游局部拓撲索引漂移時，PROJECTED_CURVE / SURFACE_SWEEP / LOFT / SURFACE_BOUNDARY / Setback FILLET 皆真實回寫 repairedFeatures', () => {
    // 先取得單獨方塊 pad_main 的原始 TNP 參照（localIndex 在未加入干擾體前）
    const regBase = new ShapeRegistry();
    const engBase = new DAGEngine(regBase);
    const baseBoxDoc = makeDoc([
      makeRectSketch('sk_main', XY_PLANE, 0, 0, 30, 30),
      {
        id: 'pad_main',
        name: 'Main Box',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_main',
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      } satisfies PadFeature,
    ]);
    engBase.recomputeDocument(baseBoxDoc, oc);
    const origBox = regBase.get('pad_main')!;

    const topFaceOrig = findMatchingRefByTargetPoint(oc, origBox, 'pad_main', 'FACE', {
      x: 15,
      y: 15,
      z: 20,
    });
    const frontEdgeOrig = findMatchingRefByTargetPoint(oc, origBox, 'pad_main', 'EDGE', {
      x: 15,
      y: 0,
      z: 20,
    });
    const rightEdgeOrig = findMatchingRefByTargetPoint(oc, origBox, 'pad_main', 'EDGE', {
      x: 30,
      y: 15,
      z: 20,
    });
    const backEdgeOrig = findMatchingRefByTargetPoint(oc, origBox, 'pad_main', 'EDGE', {
      x: 15,
      y: 30,
      z: 20,
    });
    const leftEdgeOrig = findMatchingRefByTargetPoint(oc, origBox, 'pad_main', 'EDGE', {
      x: 0,
      y: 15,
      z: 20,
    });
    const vertCornerOrig = findMatchingRefByTargetPoint(oc, origBox, 'pad_main', 'VERTEX', {
      x: 30,
      y: 30,
      z: 20,
    });
    const vertEdgeZOrig = findMatchingRefByTargetPoint(oc, origBox, 'pad_main', 'EDGE', {
      x: 30,
      y: 30,
      z: 10,
    });
    const vert00CornerOrig = findMatchingRefByTargetPoint(oc, origBox, 'pad_main', 'VERTEX', {
      x: 0,
      y: 0,
      z: 20,
    });
    const vert00EdgeZOrig = findMatchingRefByTargetPoint(oc, origBox, 'pad_main', 'EDGE', {
      x: 0,
      y: 0,
      z: 10,
    });
    void vertCornerOrig;
    regBase.clear();
    engBase.clearFingerprints();

    // 刻意構造「漂移索引 (localIndex 設為過時偏移值 + sourceFeatureId 指向融合後最後實體)」的參照
    const drift = (ref: TopoSubShapeRef, badIndex: number, srcId = 'pad_main'): TopoSubShapeRef => ({
      ...ref,
      sourceFeatureId: srcId,
      localIndex: badIndex,
    });

    const pShiftY = XY_PLANE;
    const padPre: PadFeature = {
      id: 'pad_pre',
      name: 'Upstream Shift Body',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_pre',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };

    const padMainMerged: PadFeature = {
      id: 'pad_main',
      name: 'Main Box',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_main',
      depth: 20,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };

    const pcFeat: ProjectedCurveFeature = {
      id: 'pc_tnp',
      name: 'PC TNP',
      type: 'PROJECTED_CURVE',
      isVisible: true,
      isSuppressed: false,
      mode: 'SKETCH_ON_FACE',
      sourceEdgeRefs: [drift(frontEdgeOrig, 0, 'pad_main')],
      targetFaces: [drift(topFaceOrig, 0, 'pad_main')],
      customDirection: { x: 0, y: 0, z: -1 },
    };

    const swSurfFeat: SurfaceSweepFeature = {
      id: 'sw_surf_tnp',
      name: 'Surf Sweep TNP',
      type: 'SURFACE_SWEEP',
      isVisible: true,
      isSuppressed: false,
      profileEdgeRefs: [drift(frontEdgeOrig, 0, 'pad_main')],
      pathEdgeRefs: [drift(rightEdgeOrig, 0, 'pad_main')],
      supportFaceRef: drift(topFaceOrig, 0, 'pad_main'),
      orientationMode: 'SURFACE_SUPPORT',
    };

    const pBoundaryZ = makeZPlane('p_bnd_z', 30);
    const sbFeat: SurfaceBoundaryFeature = {
      id: 'sb_tnp',
      name: 'Surf Boundary TNP',
      type: 'SURFACE_BOUNDARY',
      isVisible: true,
      isSuppressed: false,
      direction1Curves: [
        { edgeRef: drift(frontEdgeOrig, 0, 'pad_main'), continuity: 'C0' },
        { edgeRef: drift(backEdgeOrig, 0, 'pad_main'), continuity: 'C0' },
      ],
      direction2Curves: [
        { edgeRef: drift(leftEdgeOrig, 0, 'pad_main'), continuity: 'C0' },
        { edgeRef: drift(rightEdgeOrig, 0, 'pad_main'), continuity: 'C0' },
      ],
    };
    void pBoundaryZ;

    // 進階 LOFT（帶過時邊線/法向面約束）
    const pLoft1 = makeZPlane('p_loft_1', 40);
    const pLoft2 = makeZPlane('p_loft_2', 55);
    const pLoftXZ: SketchPlaneDefinition = {
      id: 'p_loft_xz',
      name: 'Loft XZ',
      origin: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: -1, z: 0 },
      xDir: { x: 1, y: 0, z: 0 },
      yDir: { x: 0, y: 0, z: 1 },
    };
    const loftFeat: LoftFeature = {
      id: 'loft_tnp',
      name: 'Advanced Loft TNP',
      type: 'LOFT',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      sections: [
        { refType: 'SKETCH', refId: 'sk_l_c0' },
        { refType: 'SKETCH', refId: 'sk_l_c1' },
      ],
      guideCurves: [
        {
          id: 'g_edge',
          refType: 'EDGES',
          edgeRefs: [drift(vertEdgeZOrig, vertEdgeZOrig.localIndex + 50, 'pad_main')],
        },
      ],
      startConstraint: {
        type: 'DIRECTION_VECTOR',
        weight: 1.0,
        directionRef: drift(vertEdgeZOrig, vertEdgeZOrig.localIndex + 50, 'pad_main'),
      },
      isSolid: true,
      isRuled: false,
      isClosed: false,
      mergeSolids: false,
    };
    void pLoftXZ;

    // Setback FILLET（選取與 loft_tnp 遠離之角點 (0,0,20) 與 3 匯聚邊，給予錯誤 localIndex 驗證修復回寫）
    const filletSetbackFeat: FilletFeature = {
      id: 'fillet_tnp',
      name: 'Setback Fillet TNP',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      mode: 'CONSTANT',
      radius: 3,
      targetEdges: [
        drift(frontEdgeOrig, frontEdgeOrig.localIndex + 50, 'pad_main'),
        drift(leftEdgeOrig, leftEdgeOrig.localIndex + 50, 'pad_main'),
        drift(vert00EdgeZOrig, vert00EdgeZOrig.localIndex + 50, 'pad_main'),
      ],
      setbackVertices: [
        {
          vertexRef: drift(vert00CornerOrig, vert00CornerOrig.localIndex + 50, 'pad_main'),
          continuity: 'G1',
          edgeDistances: [
            {
              edgeRef: drift(frontEdgeOrig, frontEdgeOrig.localIndex + 50, 'pad_main'),
              setbackDistance: 8,
            },
            {
              edgeRef: drift(leftEdgeOrig, leftEdgeOrig.localIndex + 50, 'pad_main'),
              setbackDistance: 8,
            },
            {
              edgeRef: drift(vert00EdgeZOrig, vert00EdgeZOrig.localIndex + 50, 'pad_main'),
              setbackDistance: 8,
            },
          ],
        },
      ],
    };

    // 調整 loft_tnp 使曲線位置落在頂面邊緣處可成功構建：讓 sk_l_c0 靠在 (30,30,20) 與 sk_l_c1 (30,30,10)?
    // 注意 vertEdgeZOrig 是 (30,30,0)->(30,30,20) 垂直線段；用雙圓分別在 z=0 與 z=20 中心 (25,30) r=5 可穿刺 (30,30)！
    const regTnp = new ShapeRegistry();
    const engTnp = new DAGEngine(regTnp);
    const docTnp = makeDoc([
      makeRectSketch('sk_pre', pShiftY, -30, -30, -10, -10),
      padPre,
      makeRectSketch('sk_main', XY_PLANE, 0, 0, 30, 30),
      padMainMerged,
      pcFeat,
      swSurfFeat,
      sbFeat,
      filletSetbackFeat,
      makeCircleSketch('sk_l_c0', makeZPlane('p_z0_loft', 0), 25, 30, 5),
      makeCircleSketch('sk_l_c1', makeZPlane('p_z20_loft', 20), 25, 30, 5),
      loftFeat,
    ]);
    void pLoft1;
    void pLoft2;

    engTnp.recomputeDocument(docTnp, oc);
    const meta = engTnp.getLastRecomputeMetadata()!;
    expect(meta.featureStatuses?.['pc_tnp']).toBe('SUCCESS');
    expect(meta.featureStatuses?.['sw_surf_tnp']).toBe('SUCCESS');
    expect(meta.featureStatuses?.['sb_tnp']).toBe('SUCCESS');
    expect(meta.featureStatuses?.['loft_tnp']).toBe('SUCCESS');
    expect(meta.featureStatuses?.['fillet_tnp']).toBe('SUCCESS');

    const findRepaired = (id: string) => meta.repairedFeatures.find((r) => r.featureId === id);

    // 確認 5 個特徵之 TNP 修復負載皆真實回寫（因上游加入 pad_pre 使 pad_main 索引整體偏移，故回寫索引 > 原索引且質心精準吻合）
    const repPc = findRepaired('pc_tnp');
    expect(repPc).toBeDefined();
    expect(repPc!.targetFaces?.[0].localIndex).toBeGreaterThanOrEqual(6);
    expect(repPc!.targetFaces?.[0].fingerprint?.centroid.z).toBeCloseTo(20, 2);
    expect(repPc!.sourceEdgeRefs?.[0].localIndex).toBeGreaterThanOrEqual(12);
    expect(repPc!.sourceEdgeRefs?.[0].fingerprint?.centroid.x).toBeCloseTo(15, 2);

    const repSw = findRepaired('sw_surf_tnp');
    expect(repSw).toBeDefined();
    expect(repSw!.profileEdgeRefs?.[0].localIndex).toBeGreaterThanOrEqual(12);
    expect(repSw!.pathEdgeRefs?.[0].localIndex).toBeGreaterThanOrEqual(12);
    expect(repSw!.supportFaceRef?.localIndex).toBeGreaterThanOrEqual(6);
    expect(repSw!.supportFaceRef?.fingerprint?.centroid.z).toBeCloseTo(20, 2);

    const repSb = findRepaired('sb_tnp');
    expect(repSb).toBeDefined();
    const sbD10 = repSb!.direction1Curves?.[0].edgeRef as TopoSubShapeRef;
    const sbD21 = repSb!.direction2Curves?.[1].edgeRef as TopoSubShapeRef;
    expect(sbD10.localIndex).toBeGreaterThanOrEqual(12);
    expect(sbD10.fingerprint?.centroid.x).toBeCloseTo(15, 2);
    expect(sbD21.localIndex).toBeGreaterThanOrEqual(12);
    expect(sbD21.fingerprint?.centroid.x).toBeCloseTo(30, 2);

    const repFillet = findRepaired('fillet_tnp');
    expect(repFillet).toBeDefined();
    expect(repFillet!.setbackVertices?.[0].vertexRef.localIndex).toBeGreaterThanOrEqual(8);
    expect(repFillet!.setbackVertices?.[0].vertexRef.fingerprint?.centroid.x).toBeCloseTo(0, 2);
    expect(repFillet!.setbackVertices?.[0].vertexRef.fingerprint?.centroid.y).toBeCloseTo(0, 2);
    expect(repFillet!.setbackVertices?.[0].vertexRef.fingerprint?.centroid.z).toBeCloseTo(20, 2);
    expect(repFillet!.setbackVertices?.[0].edgeDistances[2].edgeRef.localIndex).toBeGreaterThanOrEqual(
      12
    );

    const repLoft = findRepaired('loft_tnp');
    expect(repLoft).toBeDefined();
    expect(repLoft!.guideCurves?.[0].edgeRefs?.[0].localIndex).toBeGreaterThanOrEqual(12);
    expect(
      (repLoft!.startConstraint?.directionRef as TopoSubShapeRef).localIndex
    ).toBeGreaterThanOrEqual(12);

    regTnp.clear();
    engTnp.clearFingerprints();
  });

  it('T4: tesselateShape 多實體 solidSubRanges 精準分組與 50 次 Copy_2 + inParallel=false 重細分 HEAPU8 零洩漏', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const doc = makeDoc([
      makeRectSketch('sk_a', XY_PLANE, 0, 0, 20, 20),
      {
        id: 'pad_a',
        name: 'Solid A',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_a',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: true,
      } satisfies PadFeature,
      makeRectSketch('sk_b', XY_PLANE, 25, 0, 45, 20),
      {
        id: 'pad_b',
        name: 'Solid B',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_b',
        depth: 12,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: false,
      } satisfies PadFeature,
    ]);

    const meshes = engine.recomputeDocument(doc, oc);
    const meta = engine.getLastRecomputeMetadata()!;
    const solidMesh = meshes.find((m) => m.featureId === 'pad_b' && m.bodyKind === 'SOLID')!;
    expect(solidMesh).toBeDefined();
    expect(solidMesh.solidSubRanges?.length).toBe(2);

    const rangeA = solidMesh.solidSubRanges!.find((r) => r.solidKey === 'pad_a')!;
    const rangeB = solidMesh.solidSubRanges!.find((r) => r.solidKey === 'pad_b')!;
    expect(rangeA).toBeDefined();
    expect(rangeB).toBeDefined();
    expect(rangeA.faceIndices.length).toBe(6);
    expect(rangeB.faceIndices.length).toBe(6);

    const overlap = rangeA.faceIndices.filter((f) => rangeB.faceIndices.includes(f));
    expect(overlap.length).toBe(0);
    expect(rangeA.triangleCount + rangeB.triangleCount).toBe(solidMesh.faceIndices.length / 3);

    const tipShape = registry.get('pad_b')!;
    const catalog = meta.solidCatalog?.['body-1'] ?? [];
    expect(catalog.length).toBe(2);

    const solidMetadata = catalog.map((c) => ({
      solidKey: c.solidKey,
      volume: c.volume,
      centroid: c.centroid,
      boundingBox: c.boundingBox,
    }));

    const getHeapLen = () => (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8?.length ?? 0;
    let warmupHeap = 0;

    for (let i = 0; i < 55; i++) {
      const m = tesselateShape(oc, tipShape, 'remesh-loop', 0.1, 0.4, {
        solidMetadata,
        cleanCachedMesh: true,
      });
      expect(m.faceIndices.length).toBe(solidMesh.faceIndices.length);
      expect(m.solidSubRanges?.length).toBe(2);
      if (i === 4) {
        warmupHeap = getHeapLen();
      }
    }

    const finalHeap = getHeapLen();
    expect(finalHeap).toBe(warmupHeap);

    registry.clear();
    engine.clearFingerprints();
  });
});
