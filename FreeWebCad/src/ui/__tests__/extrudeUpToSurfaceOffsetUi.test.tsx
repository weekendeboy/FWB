/**
 * Task 3.69 純前端 UI 與 DAG 相依性單元測試：
 * 1. ExtrudeSurfaceTerminationSection / PadPropertyManager / PocketPropertyManager 渲染與回填狀態
 * 2. dagFingerprint.ts 對 PAD/POCKET targetSurfaceFeatureId、targetSurfaceRef 與 offset 參數的依賴圖與快取敏感度
 * File: FreeWebCad/src/ui/__tests__/extrudeUpToSurfaceOffsetUi.test.tsx
 */

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, beforeEach } from 'vitest';
import { ExtrudeSurfaceTerminationSection } from '../LeftPanel/components/ExtrudeSurfaceTerminationSection';
import { PadPropertyManager } from '../LeftPanel/PadPropertyManager';
import { PocketPropertyManager } from '../LeftPanel/PocketPropertyManager';
import { useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import {
  buildDependencyGraph,
  computeFingerprint,
} from '../../workers/cad/dagFingerprint';
import type { DocumentTree } from '../../types/document';
import type { DatumPlaneFeature, PadFeature, PocketFeature, SketchFeature, SurfaceOffsetFeature } from '../../types/features';

function createTestDoc(): DocumentTree {
  const dpDefault = getDefaultDatumPlanes();
  const customPlane: DatumPlaneFeature = {
    id: 'dp-custom-1',
    name: '基準面4',
    type: 'DATUM_PLANE',
    isVisible: true,
    isSuppressed: false,
    offsetDistance: 25,
    referencePlaneId: 'plane-front',
    placement: { position: { x: 0, y: 0, z: 25 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  };
  const sk1: SketchFeature = {
    id: 'sk-1',
    name: '草圖1',
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {},
    constraints: {},
  };
  const surfOff: SurfaceOffsetFeature = {
    id: 'surf-off-1',
    name: '偏移曲面1',
    type: 'SURFACE_OFFSET',
    isVisible: true,
    isSuppressed: false,
    targetFaces: [
      {
        persistentId: 'pad-0:Face:2',
        sourceFeatureId: 'pad-0',
        subType: 'FACE',
        localIndex: 2,
        fingerprint: {
          surfaceType: 'PLANE',
          areaOrLength: 100,
          centroid: { x: 0, y: 0, z: 10 },
          adjacentSubShapeHashes: [],
        },
      },
    ],
    offsetDistance: 2,
  };
  const padEditing: PadFeature = {
    id: 'pad-edit-1',
    name: '伸長填料1',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-1',
    depth: 20,
    isSymmetric: false,
    isReversed: false,
    endCondition: 'OFFSET_FROM_SURFACE',
    targetSurfaceFeatureId: 'surf-off-1',
    surfaceOffset: 5,
    surfaceOffsetMode: 'NORMAL',
    reverseSurfaceOffset: false,
    autoExtendSurface: true,
  };
  return {
    id: 'doc-ui-369',
    name: 'Test369',
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-1',
        name: 'Body',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        features: [...dpDefault, customPlane, sk1, surfOff, padEditing],
        tipFeatureId: 'pad-edit-1',
      },
    ],
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    variables: {},
  };
}

describe('Task 3.69: Pad / Pocket Up-To-Surface & Offset UI & DAG Fingerprint Tests', () => {
  beforeEach(() => {
    const doc = createTestDoc();
    useCadStore.setState({
      document: doc,
      selectedIds: [],
      selectedSubShapes: [],
      activeFeatureId: null,
    });
    useUIStore.setState({ activePropertyManager: null });
  });

  it('ExtrudeSurfaceTerminationSection 正確列出自由曲面、自訂基準面與無重複之預設基準面，並顯示平移模式切換', () => {
    const doc = useCadStore.getState().document;
    const html = renderToStaticMarkup(
      <ExtrudeSurfaceTerminationSection
        document={doc}
        endCondition="OFFSET_FROM_SURFACE"
        targetSurfaceFeatureId="surf-off-1"
        setTargetSurfaceFeatureId={() => {}}
        targetSurfaceRef={null}
        setTargetSurfaceRef={() => {}}
        surfaceOffsetExpr="5"
        setSurfaceOffsetExpr={() => {}}
        parsedSurfaceOffset={5}
        surfaceOffsetMode="TRANSLATE"
        setSurfaceOffsetMode={() => {}}
        reverseSurfaceOffset={false}
        setReverseSurfaceOffset={() => {}}
        autoExtendSurface={true}
        setAutoExtendSurface={() => {}}
      />
    );
    expect(html).toContain('[曲面] 偏移曲面1');
    expect(html).toContain('[基準面] 基準面4');
    expect(html).toContain('[預設基準面] 前基準面');
    // 不可出現重複基準面選項
    expect((html.match(/value="plane-front"/g) ?? []).length).toBe(1);
    expect(html).toContain('法向等距 (Normal)');
    expect(html).toContain('沿伸長方向平移');
    expect(html).toContain('自動延伸曲面確保完全截斷');
  });

  it('PadPropertyManager 與 PocketPropertyManager 正確顯示新增的「成形到一面」與「到曲面平移處」選項', () => {
    useUIStore.setState({
      activePropertyManager: { featureType: 'PAD', title: '伸長填料', editingFeatureId: 'pad-edit-1' },
    });
    const padHtml = renderToStaticMarkup(<PadPropertyManager />);
    expect(padHtml).toContain('成形到一面 (Up to Surface)');
    expect(padHtml).toContain('到曲面平移處 (Offset from Surface)');

    useUIStore.setState({
      activePropertyManager: { featureType: 'POCKET', title: '伸長除料' },
    });
    const pocketHtml = renderToStaticMarkup(<PocketPropertyManager />);
    expect(pocketHtml).toContain('成形到一面 (Up to Surface)');
    expect(pocketHtml).toContain('到曲面平移處 (Offset from Surface)');
  });

  it('dagFingerprint: PAD 與 POCKET 對 targetSurfaceFeatureId / targetSurfaceRef 建立依賴邊且 hash 隨偏移參數變更', () => {
    const doc = createTestDoc();
    const pocketWithFace: PocketFeature = {
      id: 'pocket-face-1',
      name: '伸長除料1',
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-1',
      depth: 10,
      isThroughAll: false,
      isSymmetric: false,
      isReversed: false,
      endCondition: 'OFFSET_FROM_SURFACE',
      targetSurfaceRef: {
        persistentId: 'dp-custom-1:Face:0',
        sourceFeatureId: 'dp-custom-1',
        subType: 'FACE',
        localIndex: 0,
        fingerprint: {
          surfaceType: 'PLANE',
          areaOrLength: 100,
          centroid: { x: 0, y: 0, z: 25 },
          adjacentSubShapeHashes: [],
        },
      },
      surfaceOffset: 1.5,
      surfaceOffsetMode: 'NORMAL',
      reverseSurfaceOffset: true,
    };

    const allFeatures = [...doc.bodies[0].features, pocketWithFace];
    const graph = buildDependencyGraph(allFeatures);

    expect(graph.downstreamMap.get('surf-off-1')).toContain('pad-edit-1');
    expect(graph.downstreamMap.get('dp-custom-1')).toContain('pocket-face-1');

    const padFeat = doc.bodies[0].features.find((f) => f.id === 'pad-edit-1') as PadFeature;
    const hBase = computeFingerprint(padFeat, 'up-1');
    const hOffsetChanged = computeFingerprint({ ...padFeat, surfaceOffset: 7.5 }, 'up-1');
    const hModeChanged = computeFingerprint({ ...padFeat, surfaceOffsetMode: 'TRANSLATE' }, 'up-1');
    const hRevChanged = computeFingerprint({ ...padFeat, reverseSurfaceOffset: true }, 'up-1');

    expect(hBase).not.toBe(hOffsetChanged);
    expect(hBase).not.toBe(hModeChanged);
    expect(hBase).not.toBe(hRevChanged);

    const pkBase = computeFingerprint(pocketWithFace, 'up-2');
    const pkFlipped = computeFingerprint({ ...pocketWithFace, reverseSurfaceOffset: false }, 'up-2');
    expect(pkBase).not.toBe(pkFlipped);
  });
});
