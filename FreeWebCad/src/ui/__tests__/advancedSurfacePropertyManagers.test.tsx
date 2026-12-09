/**
 * Task 3.88 純前端 UI 與 Three.js 視埠單元測試：
 * 1. SurfaceRibbon / PropertyManager / FeatureManagerTree 對 SURFACE_SWEEP、SURFACE_LOFT、SURFACE_BOUNDARY 完整整合
 * 2. SurfaceSweepPropertyManager 多型態輪廓、8 種方向模式、雙引導線與 DUAL_GUIDE_ANISOTROPIC 預警徽章
 * 3. LoftPropertyManager 與 SurfaceLoftPropertyManager 共用 LoftGuideAndConstraintSection、回填與 [0.6, 2.5] 權重夾限
 * 4. SurfaceBoundaryPropertyManager U/V direction1Curves / direction2Curves、C0/G1/G2、虛擬相切帶與角點降級預警
 * 5. RenderPipeline 對 bodyKind === 'SURFACE' 開殼網格實作 THREE.DoubleSide 正反面微染色 shader 與 .dispose() 釋放
 *
 * File: FreeWebCad/src/ui/__tests__/advancedSurfacePropertyManagers.test.tsx
 */

import * as THREE from 'three';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { StateCreator, StoreApi, UseBoundStore } from 'zustand';

vi.mock('zustand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('zustand')>();
  const makeBoundStore = <T,>(
    initializer: StateCreator<T, [], []>
  ): UseBoundStore<StoreApi<T>> => {
    const api = actual.createStore<T>()(initializer);
    api.getInitialState = api.getState;
    const useBoundStore = ((selector?: (state: T) => unknown) =>
      actual.useStore(api, selector ?? ((s) => s))) as UseBoundStore<
      StoreApi<T>
    >;
    Object.assign(useBoundStore, api);
    return useBoundStore;
  };
  const customCreate = (<T,>(initializer?: StateCreator<T, [], []>) =>
    initializer !== undefined
      ? makeBoundStore(initializer)
      : makeBoundStore) as typeof actual.create;
  return {
    ...actual,
    create: customCreate,
    default: customCreate,
  };
});

import { SurfaceRibbon } from '../CommandManager/SurfaceRibbon';
import { PropertyManager } from '../LeftPanel/PropertyManager';
import { FeatureManagerTree } from '../LeftPanel/FeatureManagerTree';
import { SurfaceSweepPropertyManager } from '../LeftPanel/surface/SurfaceSweepPropertyManager';
import { SurfaceLoftPropertyManager } from '../LeftPanel/surface/SurfaceLoftPropertyManager';
import { SurfaceBoundaryPropertyManager } from '../LeftPanel/surface/SurfaceBoundaryPropertyManager';
import { LoftPropertyManager } from '../LeftPanel/LoftPropertyManager';
import {
  clampLoftTangencyWeight,
  LOFT_WEIGHT_MIN,
  LOFT_WEIGHT_MAX,
} from '../LeftPanel/components/LoftGuideAndConstraintSection';
import { useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import {
  SURFACE_BACK_FACE_TINT,
  SURFACE_FRONT_FACE_COLOR,
  applyViewportStyleToGroup,
  createModelMeshGroup,
  createSurfaceFaceMaterial,
  disposeModelGroup,
} from '../../viewport/RenderPipeline';
import type { DocumentTree } from '../../types/document';
import type {
  HelixCurveFeature,
  LoftFeature,
  SketchFeature,
  SurfaceBoundaryFeature,
  SurfaceLoftFeature,
  SurfaceSweepFeature,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { TransferableMeshPayload } from '../../types/worker-rpc';

const MOCK_EDGE_REF: TopoSubShapeRef = {
  persistentId: 'pad-base:Edge:1',
  sourceFeatureId: 'pad-base',
  subType: 'EDGE',
  localIndex: 1,
  fingerprint: {
    curveType: 'LINE',
    areaOrLength: 40,
    centroid: { x: 20, y: 0, z: 0 },
    normalOrDirection: { x: 1, y: 0, z: 0 },
    adjacentSubShapeHashes: [],
  },
};

const MOCK_FACE_REF: TopoSubShapeRef = {
  persistentId: 'pad-base:Face:2',
  sourceFeatureId: 'pad-base',
  subType: 'FACE',
  localIndex: 2,
  fingerprint: {
    surfaceType: 'PLANE',
    areaOrLength: 1600,
    centroid: { x: 0, y: 0, z: 10 },
    normalOrDirection: { x: 0, y: 0, z: 1 },
    adjacentSubShapeHashes: [],
  },
};

function createTestDoc(): DocumentTree {
  const sketch1: SketchFeature = {
    id: 'sk-prof-1',
    name: 'Sketch-Profile-1',
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {
      l1: {
        id: 'l1',
        type: 'LINE',
        isConstruction: false,
        start: { x: -10, y: 0 },
        end: { x: 10, y: 0 },
      },
    },
    constraints: {},
  };

  const sketch2: SketchFeature = {
    id: 'sk-prof-2',
    name: 'Sketch-Profile-2',
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entities: {
      l2: {
        id: 'l2',
        type: 'LINE',
        isConstruction: false,
        start: { x: -12, y: 20 },
        end: { x: 12, y: 20 },
      },
    },
    constraints: {},
  };

  const guideSketch: SketchFeature = {
    id: 'sk-guide-1',
    name: 'Sketch-Guide-1',
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {
      g1: {
        id: 'g1',
        type: 'LINE',
        isConstruction: false,
        start: { x: 10, y: 0 },
        end: { x: 12, y: 20 },
      },
    },
    constraints: {},
  };

  const helix: HelixCurveFeature = {
    id: 'helix-1',
    name: 'Helix-1',
    type: 'HELIX',
    isVisible: true,
    isSuppressed: false,
    definitionMode: 'HEIGHT_AND_PITCH',
    basePlaneOrFaceRef: 'plane-top',
    radius: 15,
    pitch: 10,
    height: 30,
    revolutions: 3,
    startAngleDeg: 0,
    handedness: 'RIGHT_HAND',
  };

  return {
    id: 'doc-surface-388',
    name: 'Task 3.88 Advanced Surface Test',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    variables: {},
    bodies: [
      {
        id: 'body-1',
        name: 'Part1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: 'helix-1',
        features: [sketch1, sketch2, guideSketch, helix],
      },
    ],
  };
}

describe('Task 3.88: 掃出/放樣/邊界曲面 UI、多導引放樣與開殼雙面微染色視埠測試', () => {
  beforeEach(() => {
    useCadStore.setState({
      document: createTestDoc(),
      selectedIds: [],
      selectedSubShapes: [],
      selectionMode: 'FACE',
      featureErrors: {},
    });
    useUIStore.setState({
      activePropertyManager: null,
      activeRibbonTab: 'SURFACES',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. SurfaceRibbon 與 PropertyManager 完整暴露並路由 SURFACE_SWEEP / SURFACE_LOFT / SURFACE_BOUNDARY', () => {
    const ribbonHtml = renderToStaticMarkup(<SurfaceRibbon />);
    expect(ribbonHtml).toContain('掃出曲面');
    expect(ribbonHtml).toContain('放樣曲面');
    expect(ribbonHtml).toContain('邊界曲面');

    useUIStore.setState({
      activePropertyManager: { title: '掃出曲面', featureType: 'SURFACE_SWEEP' },
    });
    const sweepRouteHtml = renderToStaticMarkup(<PropertyManager />);
    expect(sweepRouteHtml).toContain('掃出曲面');

    useUIStore.setState({
      activePropertyManager: { title: '放樣曲面', featureType: 'SURFACE_LOFT' },
    });
    const loftRouteHtml = renderToStaticMarkup(<PropertyManager />);
    expect(loftRouteHtml).toContain('放樣曲面');

    useUIStore.setState({
      activePropertyManager: { title: '邊界曲面', featureType: 'SURFACE_BOUNDARY' },
    });
    const boundaryRouteHtml = renderToStaticMarkup(<PropertyManager />);
    expect(boundaryRouteHtml).toContain('邊界曲面 (Boundary Surface)');
  });

  it('2. FeatureManagerTree 顯示 SURFACE_SWEEP / SURFACE_LOFT / SURFACE_BOUNDARY 節點與曲面徽章', () => {
    const doc = createTestDoc();
    const surfSweep: SurfaceSweepFeature = {
      id: 'ss-1',
      name: 'SurfaceSweep-1',
      type: 'SURFACE_SWEEP',
      isVisible: true,
      isSuppressed: false,
      orientationMode: 'STANDARD',
      profiles: [{ refType: 'SKETCH', sketchId: 'sk-prof-1' }],
      pathSketchId: 'sk-guide-1',
    };
    const surfLoft: SurfaceLoftFeature = {
      id: 'sl-1',
      name: 'SurfaceLoft-1',
      type: 'SURFACE_LOFT',
      isVisible: true,
      isSuppressed: false,
      sections: [
        { refType: 'SKETCH', refId: 'sk-prof-1' },
        { refType: 'SKETCH', refId: 'sk-prof-2' },
        { refType: 'SKETCH', refId: 'sk-guide-1' },
      ],
    };
    const surfBoundary: SurfaceBoundaryFeature = {
      id: 'sb-1',
      name: 'SurfaceBoundary-1',
      type: 'SURFACE_BOUNDARY',
      isVisible: true,
      isSuppressed: false,
      direction1Curves: [
        { edgeRef: { sketchId: 'sk-prof-1', entityId: 'l1' }, continuity: 'C0' },
        { edgeRef: { sketchId: 'sk-prof-2', entityId: 'l2' }, continuity: 'C0' },
      ],
    };
    doc.bodies[0].features.push(surfSweep, surfLoft, surfBoundary);
    useCadStore.setState({ document: doc });

    const treeHtml = renderToStaticMarkup(<FeatureManagerTree />);
    expect(treeHtml).toContain('SurfaceSweep-1');
    expect(treeHtml).toContain('SurfaceLoft-1');
    expect(treeHtml).toContain('SurfaceBoundary-1');
    expect(treeHtml).toContain('曲面');
  });

  it('3. SurfaceSweepPropertyManager 渲染 8 種方向模式、多輪廓、雙引導線與 DUAL_GUIDE_ANISOTROPIC 警語', () => {
    const doc = createTestDoc();
    const editing: SurfaceSweepFeature = {
      id: 'ss-edit',
      name: 'SurfaceSweep-Edit',
      type: 'SURFACE_SWEEP',
      isVisible: true,
      isSuppressed: false,
      profiles: [{ refType: 'SKETCH', sketchId: 'sk-prof-1' }],
      pathSketchId: 'sk-guide-1',
      orientationMode: 'RMF_CUSTOM',
      guideCurveRefs: [{ refType: 'SKETCH', sketchId: 'sk-guide-1' }],
      scalingMode: 'DUAL_GUIDE_ANISOTROPIC',
      twistAngleDeg: 45,
      flipNormal: true,
    };
    doc.bodies[0].features.push(editing);
    useCadStore.setState({ document: doc });
    useUIStore.setState({
      activePropertyManager: {
        title: '掃出曲面 (Swept Surface)',
        featureType: 'SURFACE_SWEEP',
        editingFeatureId: 'ss-edit',
      },
    });

    const html = renderToStaticMarkup(<SurfaceSweepPropertyManager />);
    expect(html).toContain('掃出曲面 (Swept Surface)');
    expect(html).toContain('STANDARD');
    expect(html).toContain('FIXED');
    expect(html).toContain('AUXILIARY_SPINE');
    expect(html).toContain('BINORMAL');
    expect(html).toContain('SURFACE_SUPPORT');
    expect(html).toContain('RMF_CUSTOM');
    expect(html).toContain('DUAL_GUIDE_ANISOTROPIC');
    expect(html).toContain('建議至少指定 2 條引導線');
    expect(html).toContain('翻轉開殼曲面法向 (Flip Normal)');
  });

  it('4. clampLoftTangencyWeight 嚴格夾限於 [0.6, 2.5]，且 Loft 與 SurfaceLoft 皆整合多導引與首尾相切約束', () => {
    expect(LOFT_WEIGHT_MIN).toBe(0.6);
    expect(LOFT_WEIGHT_MAX).toBe(2.5);
    expect(clampLoftTangencyWeight(0.1)).toBe(0.6);
    expect(clampLoftTangencyWeight(0.6)).toBe(0.6);
    expect(clampLoftTangencyWeight(1.45)).toBe(1.45);
    expect(clampLoftTangencyWeight(5.0)).toBe(2.5);
    expect(clampLoftTangencyWeight(Number.NaN)).toBe(1.0);

    const doc = createTestDoc();
    const editingSolidLoft: LoftFeature = {
      id: 'loft-edit',
      name: 'Loft-Edit',
      type: 'LOFT',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      sections: [
        { refType: 'SKETCH', refId: 'sk-prof-1' },
        { refType: 'SKETCH', refId: 'sk-prof-2' },
        { refType: 'SKETCH', refId: 'sk-guide-1' },
      ],
      isSolid: true,
      isRuled: false,
      isClosed: true,
      guideCurves: [{ id: 'g-1', refType: 'SKETCH', sketchId: 'sk-guide-1' }],
      centerlineRef: { id: 'c-1', refType: 'HELIX', helixId: 'helix-1' },
      startConstraint: { type: 'TANGENT_TO_FACE', weight: 1.5 },
      endConstraint: { type: 'NORMAL_TO_PROFILE', weight: 0.8 },
      seamlessClosed: true,
    };
    const editingSurfLoft: SurfaceLoftFeature = {
      id: 'surf-loft-edit',
      name: 'SurfaceLoft-Edit',
      type: 'SURFACE_LOFT',
      isVisible: true,
      isSuppressed: false,
      sections: [
        { refType: 'SKETCH', refId: 'sk-prof-1' },
        { refType: 'SKETCH', refId: 'sk-prof-2' },
        { refType: 'DATUM_POINT', refId: 'dp-end' },
      ],
      guideCurves: [{ id: 'g-2', refType: 'SKETCH', sketchId: 'sk-guide-1' }],
      startConstraint: { type: 'CURVATURE_TO_FACE', weight: 1.2 },
      endConstraint: { type: 'NONE', weight: 1.0 },
      isRuled: true,
      isClosed: true,
      seamlessClosed: true,
    };
    doc.bodies[0].features.push(editingSolidLoft, editingSurfLoft);
    useCadStore.setState({ document: doc });

    useUIStore.setState({
      activePropertyManager: {
        title: '疊層拉伸 (Loft)',
        featureType: 'LOFT',
        editingFeatureId: 'loft-edit',
      },
    });
    const loftHtml = renderToStaticMarkup(<LoftPropertyManager />);
    expect(loftHtml).toContain('導引線與中心脊線');
    expect(loftHtml).toContain('起始約束 (Start Constraint)');
    expect(loftHtml).toContain('終止約束 (End Constraint)');
    expect(loftHtml).toContain('無縫');

    useUIStore.setState({
      activePropertyManager: {
        title: '放樣曲面 (Lofted Surface)',
        featureType: 'SURFACE_LOFT',
        editingFeatureId: 'surf-loft-edit',
      },
    });
    const surfLoftHtml = renderToStaticMarkup(<SurfaceLoftPropertyManager />);
    expect(surfLoftHtml).toContain('放樣曲面');
    expect(surfLoftHtml).toContain('導引線與中心脊線');
    expect(surfLoftHtml).toContain('直紋曲面 (Ruled)');
    expect(surfLoftHtml).toContain('雙半環無縫閉環');
  });

  it('5. SurfaceBoundaryPropertyManager 渲染 U/V 雙方向邊線、C0/G1/G2、虛擬相切帶、Style 選單與角點降級警示', () => {
    const doc = createTestDoc();
    const editingBoundary: SurfaceBoundaryFeature = {
      id: 'sb-edit',
      name: 'SurfaceBoundary-Edit',
      type: 'SURFACE_BOUNDARY',
      isVisible: true,
      isSuppressed: false,
      direction1Curves: [
        {
          edgeRef: { sketchId: 'sk-prof-1', entityId: 'l1' },
          continuity: 'G1',
          tangentDirection: { x: 0, y: 1, z: 0 },
          tangentWeight: 1.25,
        },
        {
          edgeRef: MOCK_EDGE_REF,
          continuity: 'G2',
          supportFaceRef: MOCK_FACE_REF,
        },
      ],
      direction2Curves: [
        {
          edgeRef: { sketchId: 'sk-guide-1', entityId: 'g1' },
          continuity: 'G1',
        },
        {
          edgeRef: { sketchId: 'sk-prof-2', entityId: 'l2' },
          continuity: 'C0',
        },
      ],
      style: 'CURVED',
      tryFormSolid: true,
      mergeSolids: true,
    };
    doc.bodies[0].features.push(editingBoundary);
    useCadStore.setState({ document: doc });
    useUIStore.setState({
      activePropertyManager: {
        title: '邊界曲面 (Boundary Surface)',
        featureType: 'SURFACE_BOUNDARY',
        editingFeatureId: 'sb-edit',
      },
    });

    const html = renderToStaticMarkup(<SurfaceBoundaryPropertyManager />);
    expect(html).toContain('編輯邊界曲面');
    expect(html).toContain('方向 1 — U 向主輪廓');
    expect(html).toContain('方向 2 — V 向導引／側邊界');
    expect(html).toContain('草圖邊線虛擬相切帶 (tangentDirection)');
    expect(html).toContain('支撐面: pad-base:Face:2');
    expect(html).toContain('CURVED（光順曲率）');
    expect(html).toContain('與當前實體聯集 (Merge solids)');
    expect(html).toContain('data-testid="boundary-corner-warning"');
  });

  it('6. RenderPipeline 對 bodyKind === SURFACE 啟用 THREE.DoubleSide 正反面微染色 shader 並於銷毀時 100% 呼叫 .dispose()', () => {
    const payload: TransferableMeshPayload = {
      featureId: 'surf-double-test',
      bodyKind: 'SURFACE',
      boundingBox: {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 10, y: 10, z: 0 },
      },
      facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
      faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      faceIndices: new Uint32Array([0, 1, 2]),
      faceIdMap: new Uint32Array([0]),
      edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
      edgeIdMap: new Uint32Array([0]),
      vertexPositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    };

    const group = createModelMeshGroup(payload);
    expect(group.userData.isSurfaceBody).toBe(true);
    expect(group.faceMesh.material.side).toBe(THREE.DoubleSide);
    expect(group.faceMesh.material.color.getHex()).toBe(SURFACE_FRONT_FACE_COLOR);
    expect(group.faceMesh.material.userData.backTintHex).toBe(SURFACE_BACK_FACE_TINT);
    expect(group.faceMesh.material.userData.doubleSideBackTint).toBe(true);

    // 驗證 onBeforeCompile 確實注入 !gl_FrontFacing 背面微染色邏輯與 surfaceBackTint uniform
    const directMat = createSurfaceFaceMaterial();
    const mockShader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '',
      fragmentShader: `#include <common>
void main() {
  #include <color_fragment>
}`,
    };
    directMat.onBeforeCompile(
      mockShader as unknown as THREE.WebGLProgramParametersWithUniforms,
      {} as THREE.WebGLRenderer
    );
    expect(mockShader.fragmentShader).toContain('uniform vec3 surfaceBackTint;');
    expect(mockShader.fragmentShader).toContain('if (!gl_FrontFacing)');
    expect((mockShader.uniforms.surfaceBackTint.value as THREE.Color).getHex()).toBe(
      SURFACE_BACK_FACE_TINT
    );
    directMat.dispose();

    // 驗證 SHADED / SHADED_EDGES 保持開殼半透明特性
    applyViewportStyleToGroup(group, 'SHADED_EDGES');
    expect(group.faceMesh.visible).toBe(true);
    expect(group.faceMesh.material.transparent).toBe(true);
    expect(group.faceMesh.material.opacity).toBe(0.85);

    // 驗證 100% GPU dispose
    const faceGeomSpy = vi.spyOn(group.faceMesh.geometry, 'dispose');
    const faceMatSpy = vi.spyOn(group.faceMesh.material, 'dispose');
    const edgeGeomSpy = vi.spyOn(group.edgeLines.geometry, 'dispose');
    const edgeMatSpy = vi.spyOn(group.edgeLines.material, 'dispose');
    const vertexGeomSpy = vi.spyOn(group.vertexPoints.geometry, 'dispose');
    const vertexMatSpy = vi.spyOn(group.vertexPoints.material, 'dispose');

    disposeModelGroup(group);

    expect(faceGeomSpy).toHaveBeenCalledTimes(1);
    expect(faceMatSpy).toHaveBeenCalledTimes(1);
    expect(edgeGeomSpy).toHaveBeenCalledTimes(1);
    expect(edgeMatSpy).toHaveBeenCalledTimes(1);
    expect(vertexGeomSpy).toHaveBeenCalledTimes(1);
    expect(vertexMatSpy).toHaveBeenCalledTimes(1);
    expect(group.children.length).toBe(0);
  });
});
