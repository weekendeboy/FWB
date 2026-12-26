/**
 * Sprint 5 Task S5-7 (5.6) 純 UI 診斷回饋與欄位保留單元測試
 * File: FreeWebCad/src/ui/__tests__/sprint5DiagnosticFeedbackUi.test.tsx
 *
 * 驗證範圍：
 * 1. 拔模 (DraftPropertyManager / useDraftController)：第一/二側漏拔、不支援曲面、拉拔方向衝突、INCOMPLETE 徽章與欄位保留
 * 2. 實體掃掠與曲面掃掠 (SweepPropertyManager / SurfaceSweepPropertyManager)：彎曲過急(站點/R/J)、非鄰接自交、單面反摺與 INCOMPLETE 警示徽章
 * 3. 實體放樣與曲面放樣 (LoftPropertyManager / SurfaceLoftPropertyManager)：導引線偏離(導引編號/區段/最差偏差 mm)、內外環/中心線失敗原因、異常高亮與欄位保留
 * 4. 主執行緒 WASM 隔離與 Strict TS 靜態守衛
 */

import fs from 'node:fs';
import path from 'node:path';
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

import { DraftPropertyManager } from '../LeftPanel/DraftPropertyManager';
import {
  extractDraftValidationDiagnostic,
  formatDraftDiagnosticFeedback,
} from '../LeftPanel/draft/useDraftController';
import { SweepPropertyManager } from '../LeftPanel/SweepPropertyManager';
import {
  SWEEP_INCOMPLETE_BADGE_LABEL,
  extractSweepValidationDiagnostic,
  formatSweepDiagnosticFeedback,
} from '../LeftPanel/sweep/useSweepController';
import { SurfaceSweepPropertyManager } from '../LeftPanel/surface/SurfaceSweepPropertyManager';
import {
  LOFT_INCOMPLETE_BADGE_LABEL,
  LoftPropertyManager,
  extractLoftValidationDiagnostic,
  formatLoftDiagnosticFeedback,
} from '../LeftPanel/LoftPropertyManager';
import { SurfaceLoftPropertyManager } from '../LeftPanel/surface/SurfaceLoftPropertyManager';
import { useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type {
  DraftFeature,
  HelixCurveFeature,
  LoftFeature,
  SketchFeature,
  SurfaceLoftFeature,
  SurfaceSweepFeature,
  SweepFeature,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type {
  FeatureValidationDiagnostic,
  TransferableMeshPayload,
} from '../../types/worker-rpc';

const MOCK_FACE_1: TopoSubShapeRef = {
  persistentId: 'pad-base:Face:3',
  sourceFeatureId: 'pad-base',
  subType: 'FACE',
  localIndex: 3,
  fingerprint: {
    surfaceType: 'PLANE',
    areaOrLength: 800,
    centroid: { x: 10, y: 0, z: 5 },
    normalOrDirection: { x: 1, y: 0, z: 0 },
    adjacentSubShapeHashes: [],
  },
};

const MOCK_EDGE_1: TopoSubShapeRef = {
  persistentId: 'pad-base:Edge:1',
  sourceFeatureId: 'pad-base',
  subType: 'EDGE',
  localIndex: 1,
  fingerprint: {
    curveType: 'BSPLINE',
    areaOrLength: 45,
    centroid: { x: 15, y: 5, z: 0 },
    normalOrDirection: { x: 1, y: 0, z: 0 },
    adjacentSubShapeHashes: [],
  },
};

const MOCK_EDGE_2: TopoSubShapeRef = {
  persistentId: 'pad-base:Edge:2',
  sourceFeatureId: 'pad-base',
  subType: 'EDGE',
  localIndex: 2,
  fingerprint: {
    curveType: 'CIRCLE',
    areaOrLength: 22,
    centroid: { x: 25, y: 12, z: 0 },
    normalOrDirection: { x: 0, y: 1, z: 0 },
    adjacentSubShapeHashes: [],
  },
};

function makeEmptyPreviewPayload(
  featureId: string,
  previewDiagnostic: FeatureValidationDiagnostic
): TransferableMeshPayload {
  return {
    featureId,
    bodyKind: 'SOLID',
    boundingBox: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 10, y: 10, z: 10 },
    },
    facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    vertexPositions: new Float32Array([0, 0, 0]),
    previewDiagnostic,
  };
}

function createSprint5Doc(): DocumentTree {
  const sk1: SketchFeature = {
    id: 'sk-sec-1',
    name: 'Sketch-Section-1',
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

  const sk2: SketchFeature = {
    id: 'sk-sec-2',
    name: 'Sketch-Section-2',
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

  const skGuide1: SketchFeature = {
    id: 'sk-guide-1',
    name: 'Sketch-Guide-A',
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {},
    constraints: {},
  };

  const skGuide2: SketchFeature = {
    id: 'sk-guide-2',
    name: 'Sketch-Guide-B',
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {},
    constraints: {},
  };

  const helix: HelixCurveFeature = {
    id: 'helix-cl',
    name: 'Centerline-Helix',
    type: 'HELIX',
    isVisible: true,
    isSuppressed: false,
    definitionMode: 'HEIGHT_AND_PITCH',
    basePlaneOrFaceRef: 'plane-top',
    radius: 15,
    pitch: 10,
    height: 30,
    revolutions: 2,
    startAngleDeg: 0,
    handedness: 'RIGHT_HAND',
  };

  return {
    id: 'doc-s5-7',
    name: 'Sprint 5 Diagnostic UI Test',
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
        tipFeatureId: 'helix-cl',
        features: [sk1, sk2, skGuide1, skGuide2, helix],
      },
    ],
  };
}

describe('Sprint 5 Task S5-7: 左側屬性面板拔模／掃掠／放樣三態診斷回饋測試', () => {
  beforeEach(() => {
    useCadStore.setState({
      document: createSprint5Doc(),
      selectedIds: [],
      selectedSubShapes: [],
      hoveredSubShape: null,
      previewMeshPayload: null,
      featureErrors: {},
      featureStatuses: {},
      selectionMode: 'FACE',
    });
    useUIStore.setState({
      activePropertyManager: null,
      statusMessage: '',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. 拔模面板：明確呈現第一/二側漏拔、不支援曲面與拉拔方向衝突，且保留原角度與選取面', () => {
    const doc = createSprint5Doc();
    const editingDraft: DraftFeature = {
      id: 'draft-1',
      name: 'Draft-1',
      type: 'DRAFT',
      isVisible: true,
      isSuppressed: false,
      draftMode: 'PARTING_LINE',
      angle: 7.5,
      angle2: 4.25,
      bothSidesMode: 'ASYMMETRIC',
      neutralPlaneRef: 'plane-top',
      pullDirectionRef: 'axis-z',
      targetFaces: [MOCK_FACE_1],
      partingEdges: [MOCK_EDGE_1],
    };
    doc.bodies[0].features.push(editingDraft);

    const lowerMissedDiag: FeatureValidationDiagnostic = {
      featureId: 'draft-1',
      featureType: 'DRAFT',
      mode: 'COMMIT',
      checkStatus: 'FAILED',
      failureType: 'MISSED_DRAFT_SIDE',
      failedSide: 'LOWER',
      failedFaceIds: ['pad-base:Face:3'],
      reason: '分模線雙側拔模第二側 (LOWER) 漏拔，Face 3 角度未達 4.25°',
    };

    const fbMissed = formatDraftDiagnosticFeedback(lowerMissedDiag, {
      targetFaces: [MOCK_FACE_1],
      neutralFaceRef: null,
      pullSubShapeRef: null,
    });
    expect(fbMissed?.checkStatus).toBe('FAILED');
    expect(fbMissed?.failedSide).toBe('LOWER');
    expect(fbMissed?.offendingFaceRefs.map((f) => f.persistentId)).toEqual(['pad-base:Face:3']);
    expect(fbMissed?.displayMessage).toContain('第二側');
    expect(fbMissed?.displayMessage).toContain('pad-base:Face:3');

    const unsupportedDiag = extractDraftValidationDiagnostic(
      '拔模失敗：目標面 pad-base:Face:3 屬於不支援曲面 [BSplineSurface/FAILED]',
      'draft-1',
      'PREVIEW'
    );
    const fbUnsupported = formatDraftDiagnosticFeedback(unsupportedDiag, {
      targetFaces: [MOCK_FACE_1],
      neutralFaceRef: null,
      pullSubShapeRef: null,
    });
    expect(fbUnsupported?.surfaceType).toBe('BSplineSurface');
    expect(fbUnsupported?.displayMessage).toContain('BSplineSurface');

    const conflictDiag = extractDraftValidationDiagnostic(
      '拔模失敗：目標面法向與拉拔方向平行衝突 (Face 3)',
      'draft-1',
      'COMMIT'
    );
    const fbConflict = formatDraftDiagnosticFeedback(conflictDiag, {
      targetFaces: [MOCK_FACE_1],
      neutralFaceRef: null,
      pullSubShapeRef: null,
    });
    expect(fbConflict?.displayMessage).toContain('拉拔方向衝突');

    useCadStore.setState({
      document: doc,
      previewMeshPayload: makeEmptyPreviewPayload('draft-1', lowerMissedDiag),
    });
    useUIStore.setState({
      activePropertyManager: {
        title: '拔模 (Draft)',
        featureType: 'DRAFT',
        editingFeatureId: 'draft-1',
        data: { diagnostic: lowerMissedDiag },
      },
    });

    const html = renderToStaticMarkup(<DraftPropertyManager />);
    expect(html).toContain('第二側');
    expect(html).toContain('pad-base:Face:3');
    // 保留原本的角度輸入與選取面
    expect(html).toContain('7.5');
    expect(html).toContain('4.25');
  });

  it('2. 實體掃掠面板：明確呈現彎曲過急(站點/R/J)、非鄰接自交/單面反摺與 INCOMPLETE 警示徽章', () => {
    const tightBendDiag: FeatureValidationDiagnostic = {
      featureId: 'sweep-1',
      featureType: 'SWEEP',
      mode: 'COMMIT',
      checkStatus: 'FAILED',
      failureType: 'CURVATURE_OVERLOAD',
      stationIndex: 5,
      pathParameter: 0.425,
      reason: '掃掠路徑彎曲過急：站點 #5（s=0.425），曲率半徑 R=2.40 mm 小於輪廓外緣半徑，Jacobian J=-0.180',
    };
    const fbTight = formatSweepDiagnosticFeedback(tightBendDiag, {
      pathEdgeRefs: [MOCK_EDGE_1, MOCK_EDGE_2],
    });
    expect(fbTight?.checkStatus).toBe('FAILED');
    expect(fbTight?.stationIndex).toBe(5);
    expect(fbTight?.curvatureRadiusMm).toBeCloseTo(2.4, 2);
    expect(fbTight?.jacobianValue).toBeCloseTo(-0.18, 3);
    expect(fbTight?.displayMessage).toContain('站點 #5');
    expect(fbTight?.displayMessage).toContain('2.40 mm');
    expect(fbTight?.displayMessage).toContain('-0.180');
    expect(fbTight?.offendingEdgeRefs.length).toBeGreaterThan(0);

    const selfIntersectDiag = extractSweepValidationDiagnostic(
      '掃掠產生非鄰接自交 (Face 2 與 Face 7 重疊貫穿)',
      'SWEEP',
      'sweep-1',
      'COMMIT'
    );
    const fbSelf = formatSweepDiagnosticFeedback(selfIntersectDiag, {
      pathEdgeRefs: [MOCK_EDGE_1],
    });
    expect(fbSelf?.displayMessage).toContain('非鄰接自交');

    const foldDiag = extractSweepValidationDiagnostic(
      '掃掠單面反摺 (SINGLE_FACE_FOLD)，站點 #3 發生法向翻轉',
      'SWEEP',
      'sweep-1',
      'COMMIT'
    );
    const fbFold = formatSweepDiagnosticFeedback(foldDiag, {
      pathEdgeRefs: [MOCK_EDGE_1],
    });
    expect(fbFold?.displayMessage).toContain('單面反摺');

    const doc = createSprint5Doc();
    const editingSweep: SweepFeature = {
      id: 'sweep-1',
      name: 'Sweep-1',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-sec-1',
      pathSketchId: 'sk-guide-1',
      orientationMode: 'STANDARD',
      transitionMode: 'TRANSFORMED',
    };
    doc.bodies[0].features.push(editingSweep);

    const incompleteDiag: FeatureValidationDiagnostic = {
      featureId: 'sweep-1',
      featureType: 'SWEEP',
      mode: 'PREVIEW',
      checkStatus: 'INCOMPLETE',
      incompleteReason: '預覽略過全域非鄰接自交與 BOP 實體核對',
    };

    useCadStore.setState({
      document: doc,
      previewMeshPayload: makeEmptyPreviewPayload('sweep-1', incompleteDiag),
    });
    useUIStore.setState({
      activePropertyManager: {
        title: '掃掠填料 (Swept Boss)',
        featureType: 'SWEEP',
        editingFeatureId: 'sweep-1',
      },
    });

    const html = renderToStaticMarkup(<SweepPropertyManager />);
    expect(html).toContain(SWEEP_INCOMPLETE_BADGE_LABEL);
    expect(html).toContain('預覽略過全域非鄰接自交');
  });

  it('3. 曲面掃掠面板：FAILED 顯示於紅框、INCOMPLETE 顯示「未完成檢查（提交前會補做）」警示徽章', () => {
    const doc = createSprint5Doc();
    const editingSurfSweep: SurfaceSweepFeature = {
      id: 'ss-1',
      name: 'SurfaceSweep-1',
      type: 'SURFACE_SWEEP',
      isVisible: true,
      isSuppressed: false,
      profiles: [{ refType: 'SKETCH', sketchId: 'sk-sec-1' }],
      pathSketchId: 'sk-guide-1',
      orientationMode: 'STANDARD',
      twistAngleDeg: 25,
    };
    doc.bodies[0].features.push(editingSurfSweep);

    const incompleteDiag: FeatureValidationDiagnostic = {
      featureId: 'ss-1',
      featureType: 'SURFACE_SWEEP',
      mode: 'PREVIEW',
      checkStatus: 'INCOMPLETE',
      incompleteReason: '曲面預覽未執行高成本全域自交核對',
    };

    useCadStore.setState({
      document: doc,
      previewMeshPayload: makeEmptyPreviewPayload('ss-1', incompleteDiag),
    });
    useUIStore.setState({
      activePropertyManager: {
        title: '掃出曲面 (Swept Surface)',
        featureType: 'SURFACE_SWEEP',
        editingFeatureId: 'ss-1',
      },
    });

    const htmlIncomplete = renderToStaticMarkup(<SurfaceSweepPropertyManager />);
    expect(htmlIncomplete).toContain('data-testid="surface-sweep-warning-badges"');
    expect(htmlIncomplete).toContain(SWEEP_INCOMPLETE_BADGE_LABEL);
    expect(htmlIncomplete).toContain('25');

    const failedDiag: FeatureValidationDiagnostic = {
      featureId: 'ss-1',
      featureType: 'SURFACE_SWEEP',
      mode: 'COMMIT',
      checkStatus: 'FAILED',
      failureType: 'SINGLE_FACE_FOLD',
      stationIndex: 4,
      reason: '曲面掃掠於站點 #4 發生單面反摺，曲率半徑 R=1.80 mm，J=-0.250',
    };
    useCadStore.setState({
      document: doc,
      previewMeshPayload: makeEmptyPreviewPayload('ss-1', failedDiag),
    });
    const htmlFailed = renderToStaticMarkup(<SurfaceSweepPropertyManager />);
    expect(htmlFailed).toContain('單面反摺');
    expect(htmlFailed).toContain('站點 #4');
    expect(htmlFailed).toContain('1.80 mm');
  });

  it('4. 實體放樣面板：呈現導引線偏離(導引編號/區段/偏差 mm)、內外環與中心線失敗原因，保留原欄位並反白', () => {
    const doc = createSprint5Doc();
    const editingLoft: LoftFeature = {
      id: 'loft-1',
      name: 'Loft-1',
      type: 'LOFT',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      sections: [
        { refType: 'SKETCH', refId: 'sk-sec-1' },
        { refType: 'SKETCH', refId: 'sk-sec-2' },
      ],
      guideCurves: [
        { id: 'g-1', refType: 'SKETCH', sketchId: 'sk-guide-1' },
        { id: 'g-2', refType: 'SKETCH', sketchId: 'sk-guide-2' },
      ],
      centerlineRef: { id: 'cl-1', refType: 'HELIX', helixId: 'helix-cl' },
      isSolid: true,
      isRuled: false,
      isClosed: false,
    };
    doc.bodies[0].features.push(editingLoft);

    const guideDeviationDiag: FeatureValidationDiagnostic = {
      featureId: 'loft-1',
      featureType: 'LOFT',
      mode: 'COMMIT',
      checkStatus: 'FAILED',
      failureType: 'GUIDE_RESIDUAL_EXCEEDED',
      guideIndex: 2,
      stationIndex: 3,
      pathParameter: 0.65,
      worstDeviation: 0.428,
      reason: '導引線全長殘差超標 [FAILED]（導引線 #2，區段 #3，參數 t=0.650，最大偏差 0.4280 mm >= 0.050 mm）',
    };

    useCadStore.setState({
      document: doc,
      previewMeshPayload: makeEmptyPreviewPayload('loft-1', guideDeviationDiag),
    });
    useUIStore.setState({
      activePropertyManager: {
        title: '放樣填料 (Loft Boss)',
        featureType: 'LOFT',
        editingFeatureId: 'loft-1',
      },
    });

    const html = renderToStaticMarkup(<LoftPropertyManager />);
    expect(html).toContain('data-testid="loft-diagnostic-banner"');
    expect(html).toContain('data-check-status="FAILED"');
    expect(html).toContain('data-testid="loft-offending-guide-highlight"');
    expect(html).toContain('導引線 #2');
    expect(html).toContain('Sketch-Guide-B');
    expect(html).toContain('區段 #3');
    expect(html).toContain('0.4280 mm');
    expect(html).toContain('已保留原截面與導引欄位');
    // 保留原始截面與導引名稱
    expect(html).toContain('Sketch-Section-1');
    expect(html).toContain('Sketch-Section-2');

    // 內外環無法保留診斷
    const innerLoopDiag = extractLoftValidationDiagnostic(
      '實體放樣內外環無法保留：截面 #2 內環 #1 拓撲數量不一致，已拒絕防實心封口退化',
      'LOFT',
      'loft-1',
      'COMMIT'
    );
    const fbInner = formatLoftDiagnosticFeedback(innerLoopDiag, {
      sections: editingLoft.sections,
      guideCurves: editingLoft.guideCurves ?? [],
      centerlineRef: editingLoft.centerlineRef,
    });
    expect(fbInner?.isInnerLoopIssue).toBe(true);
    expect(fbInner?.title).toContain('內外環');
    expect(fbInner?.summary).toContain('截面 #2');
    expect(fbInner?.summary).toContain('內環／孔洞 #1');

    // 中心線無法保留診斷
    const centerlineDiag = extractLoftValidationDiagnostic(
      '中心脊線未單調穿刺所有截面，CENTERLINE 約束無法保留',
      'LOFT',
      'loft-1',
      'COMMIT'
    );
    const fbCenter = formatLoftDiagnosticFeedback(centerlineDiag, {
      sections: editingLoft.sections,
      guideCurves: editingLoft.guideCurves ?? [],
      centerlineRef: editingLoft.centerlineRef,
      resolveFeatureName: (id) => (id === 'helix-cl' ? 'Centerline-Helix' : undefined),
    });
    expect(fbCenter?.isCenterlineIssue).toBe(true);
    expect(fbCenter?.title).toContain('中心線');
    expect(fbCenter?.summary).toContain('Centerline-Helix');
    expect(fbCenter?.offendingFeatureId).toBe('helix-cl');

    // INCOMPLETE 徽章
    const loftIncomplete: FeatureValidationDiagnostic = {
      featureId: 'loft-1',
      featureType: 'LOFT',
      mode: 'PREVIEW',
      checkStatus: 'INCOMPLETE',
      incompleteReason: '預覽略過全長導引線殘差採樣',
    };
    useCadStore.setState({
      document: doc,
      previewMeshPayload: makeEmptyPreviewPayload('loft-1', loftIncomplete),
    });
    const htmlInc = renderToStaticMarkup(<LoftPropertyManager />);
    expect(htmlInc).toContain('data-testid="loft-incomplete-badge"');
    expect(htmlInc).toContain(LOFT_INCOMPLETE_BADGE_LABEL);
  });

  it('5. 曲面放樣面板：反白異常截面列與導引線區段，並呈現 INCOMPLETE 徽章且不清空輸入', () => {
    const doc = createSprint5Doc();
    const editingSurfLoft: SurfaceLoftFeature = {
      id: 'sl-1',
      name: 'SurfaceLoft-1',
      type: 'SURFACE_LOFT',
      isVisible: true,
      isSuppressed: false,
      sections: [
        { refType: 'SKETCH', refId: 'sk-sec-1' },
        { refType: 'SKETCH', refId: 'sk-sec-2' },
      ],
      guideCurves: [{ id: 'sg-1', refType: 'SKETCH', sketchId: 'sk-guide-1' }],
      isRuled: false,
    };
    doc.bodies[0].features.push(editingSurfLoft);

    const piercingFailDiag: FeatureValidationDiagnostic = {
      featureId: 'sl-1',
      featureType: 'SURFACE_LOFT',
      mode: 'COMMIT',
      checkStatus: 'FAILED',
      failureType: 'GUIDE_PIERCING_FAILED',
      guideIndex: 1,
      worstDeviation: 0.315,
      reason: '放樣導引線未穿刺／接觸截面 #2 與導引線 #1（最小距離 0.3150 mm > 0.001 mm）。',
    };

    useCadStore.setState({
      document: doc,
      previewMeshPayload: makeEmptyPreviewPayload('sl-1', piercingFailDiag),
    });
    useUIStore.setState({
      activePropertyManager: {
        title: '放樣曲面 (Lofted Surface)',
        featureType: 'SURFACE_LOFT',
        editingFeatureId: 'sl-1',
      },
    });

    const html = renderToStaticMarkup(<SurfaceLoftPropertyManager />);
    expect(html).toContain('data-testid="surface-loft-diagnostic-banner"');
    expect(html).toContain('data-testid="surface-loft-offending-section-1"');
    expect(html).toContain('data-offending="true"');
    expect(html).toContain('data-testid="surface-loft-offending-guide-highlight"');
    expect(html).toContain('導引線 #1');
    expect(html).toContain('0.3150 mm');
    expect(html).toContain('Sketch-Section-1');
    expect(html).toContain('Sketch-Section-2');

    // INCOMPLETE 狀態
    const surfIncomplete: FeatureValidationDiagnostic = {
      featureId: 'sl-1',
      featureType: 'SURFACE_LOFT',
      mode: 'PREVIEW',
      checkStatus: 'INCOMPLETE',
      incompleteReason: '預覽略過全域曲面自交檢查',
    };
    useCadStore.setState({
      document: doc,
      previewMeshPayload: makeEmptyPreviewPayload('sl-1', surfIncomplete),
    });
    const htmlInc = renderToStaticMarkup(<SurfaceLoftPropertyManager />);
    expect(htmlInc).toContain('data-testid="surface-loft-incomplete-badge"');
    expect(htmlInc).toContain(LOFT_INCOMPLETE_BADGE_LABEL);
  });

  it('6. 硬性守衛：5 個目標 UI 檔案零 WASM import 且零 any / @ts-ignore / @ts-expect-error', () => {
    const uiDir = path.resolve(__dirname, '..');
    const targetFiles = [
      path.join(uiDir, 'LeftPanel/draft/useDraftController.ts'),
      path.join(uiDir, 'LeftPanel/sweep/useSweepController.ts'),
      path.join(uiDir, 'LeftPanel/surface/sweep/useSurfaceSweepController.ts'),
      path.join(uiDir, 'LeftPanel/LoftPropertyManager.tsx'),
      path.join(uiDir, 'LeftPanel/surface/SurfaceLoftPropertyManager.tsx'),
    ];

    for (const filePath of targetFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).not.toMatch(/from\s+['"]opencascade\.js['"]/);
      expect(content).not.toMatch(/from\s+['"]@salusoft89\/planegcs['"]/);
      expect(content).not.toMatch(/@ts-ignore|@ts-expect-error|@ts-nocheck/);
      expect(content).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
    }
  });
});
