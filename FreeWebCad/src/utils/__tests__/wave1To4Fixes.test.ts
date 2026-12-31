import { describe, expect, it, beforeEach } from 'vitest';
import * as THREE from 'three';
import { useCadStore } from '../../store/useCadStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { useUIStore } from '../../store/useUIStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useHistoryStore } from '../../store/useHistoryStore';
import { isWorkspaceDirty, resetWorkspaceToNewPart } from '../documentReset';
import { buildSketchPlanePickerGroups } from '../planePickerOptions';
import { formatSketchDofSummary } from '../sketchStatusSummary';
import { computeSceneBoundingBox } from '../../viewport/utils/viewportBoundingBox';
import {
  computeAutoInsertOffsetX,
  eulerDegToPlacement,
  placementToEulerDeg,
} from '../assemblyPlacementUtils';
import type { AssemblyComponentInstance, AssemblyPartPrototype, MateTarget } from '../../types/assembly';
import { placementToMatrix4x4 } from '../assemblyMath';
import type { DatumPlaneFeature } from '../../types/features';

function makeDummyInstance(id: string, name: string, x = 0): AssemblyComponentInstance {
  const placement = {
    position: { x, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  };
  return {
    instanceId: id,
    name,
    partDocumentId: `part-${id}`,
    contentHash: 'hash-box',
    transformMatrix: placementToMatrix4x4(placement),
    placement,
    isFixed: false,
    dofStatus: 'UNDER_DEFINED',
    remainingDof: 6,
  };
}

function makeMateTarget(instanceId: string, subType: 'FACE' | 'EDGE', localIndex: number): MateTarget {
  return {
    instanceId,
    instancePath: [instanceId],
    partId: `part-${instanceId}`,
    subShapeRef: {
      persistentId: `${instanceId}:${subType}:${localIndex}`,
      sourceFeatureId: `part-${instanceId}`,
      subType,
      localIndex,
      fingerprint: {
        areaOrLength: 100,
        centroid: { x: 0, y: 0, z: 0 },
        normalOrDirection: { x: 0, y: 0, z: 1 },
        adjacentSubShapeHashes: [],
      },
    },
  };
}

describe('Wave 1-4 Core Fixes', () => {
  beforeEach(() => {
    useAssemblyStore.getState().resetAssembly({ keepMode: false });
    useCadStore.getState().createNewDocument('Part1');
    useHistoryStore.getState().clearHistory();
    useUIStore.setState({
      activeRibbonTab: 'FEATURES',
      cameraProjection: 'PERSPECTIVE',
      projectionBeforeSketch: null,
      layoutMode: 'DESKTOP',
      isLeftDrawerOpen: true,
      activePropertyManager: null,
      mateBottomSheetHeightPx: 0,
    });
  });

  it('H1: detects dirty assembly state and resets both part and assembly to blank Part1', () => {
    expect(isWorkspaceDirty()).toBe(false);

    useAssemblyStore.getState().createNewAssembly('AsmTest');
    useAssemblyStore.getState().insertInstance(makeDummyInstance('i1', 'PartA', 0));
    useUIStore.getState().setActiveRibbonTab('ASSEMBLY');

    expect(isWorkspaceDirty()).toBe(true);

    resetWorkspaceToNewPart('Part1');

    expect(useAssemblyStore.getState().isAssemblyMode).toBe(false);
    expect(Object.keys(useAssemblyStore.getState().instances)).toHaveLength(0);
    expect(Object.keys(useAssemblyStore.getState().mates)).toHaveLength(0);
    expect(useUIStore.getState().activeRibbonTab).toBe('FEATURES');
    expect(useCadStore.getState().document?.name).toBe('Part1');
    expect(isWorkspaceDirty()).toBe(false);
  });

  it('N1: pushPendingMateTarget rejects duplicate face and same-instance second pick', () => {
    const asm = useAssemblyStore.getState();
    const t1 = makeMateTarget('i1', 'FACE', 0);
    const t1Dup = makeMateTarget('i1', 'FACE', 0);
    const t1OtherFace = makeMateTarget('i1', 'FACE', 2);
    const t2 = makeMateTarget('i2', 'FACE', 1);
    const t3 = makeMateTarget('i3', 'FACE', 0);

    expect(asm.pushPendingMateTarget(t1)).toBe('ADDED');
    expect(asm.pushPendingMateTarget(t1Dup)).toBe('DUPLICATE_FACE');
    expect(asm.pushPendingMateTarget(t1OtherFace)).toBe('SAME_INSTANCE');
    expect(useAssemblyStore.getState().pendingMateTargets).toHaveLength(1);

    expect(asm.pushPendingMateTarget(t2)).toBe('ADDED');
    expect(useAssemblyStore.getState().pendingMateTargets).toHaveLength(2);

    expect(asm.pushPendingMateTarget(t3)).toBe('REPLACED');
    expect(useAssemblyStore.getState().pendingMateTargets).toHaveLength(1);
    expect(useAssemblyStore.getState().pendingMateTargets[0].instanceId).toBe('i3');
  });

  it('N9: buildSketchPlanePickerGroups deduplicates default planes and separates custom planes', () => {
    const defaultPlacement = {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    };
    const features: DatumPlaneFeature[] = [
      {
        id: 'plane-front',
        name: 'Front Plane',
        type: 'DATUM_PLANE',
        placement: defaultPlacement,
        offsetDistance: 0,
        isSuppressed: false,
        isVisible: true,
      },
      {
        id: 'plane-custom-1',
        name: '基準面 1',
        type: 'DATUM_PLANE',
        placement: {
          position: { x: 0, y: 0, z: 20 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        offsetDistance: 20,
        isSuppressed: false,
        isVisible: true,
      },
      {
        id: 'plane-custom-1',
        name: '基準面 1 (dup)',
        type: 'DATUM_PLANE',
        placement: {
          position: { x: 0, y: 0, z: 20 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        offsetDistance: 20,
        isSuppressed: false,
        isVisible: true,
      },
    ];

    const groups = buildSketchPlanePickerGroups(features);
    expect(groups.defaultPlanes.map((p) => p.id)).toEqual([
      'plane-front',
      'plane-top',
      'plane-right',
    ]);
    expect(groups.customPlanes).toHaveLength(1);
    expect(groups.customPlanes[0].id).toBe('plane-custom-1');
  });

  it('N10: entering sketch switches to ORTHOGRAPHIC and exiting restores unless manually toggled', () => {
    useUIStore.setState({ cameraProjection: 'PERSPECTIVE', projectionBeforeSketch: null });

    useSketchStore.getState().startSketch('sk-1', 'plane-front');
    expect(useUIStore.getState().cameraProjection).toBe('ORTHOGRAPHIC');
    expect(useUIStore.getState().projectionBeforeSketch).toBe('PERSPECTIVE');

    useSketchStore.getState().exitSketch();
    expect(useUIStore.getState().cameraProjection).toBe('PERSPECTIVE');
    expect(useUIStore.getState().projectionBeforeSketch).toBeNull();

    // Manual toggle inside sketch should be preserved on exit
    useSketchStore.getState().startSketch('sk-2', 'plane-front');
    expect(useUIStore.getState().cameraProjection).toBe('ORTHOGRAPHIC');
    useUIStore.getState().toggleCameraProjection();
    expect(useUIStore.getState().cameraProjection).toBe('PERSPECTIVE');
    useSketchStore.getState().exitSketch();
    expect(useUIStore.getState().cameraProjection).toBe('PERSPECTIVE');
  });

  it('N8: formatSketchDofSummary avoids contradictory DOF: 0 | 0/N text', () => {
    expect(
      formatSketchDofSummary({
        totalEntities: 0,
        solverStatus: 'EMPTY',
        dof: 0,
        entityDofMap: {},
      }).kind
    ).toBe('EMPTY');

    expect(
      formatSketchDofSummary({
        totalEntities: 3,
        solverStatus: 'EMPTY',
        dof: 0,
        entityDofMap: {},
      }).kind
    ).toBe('PENDING');

    const fully = formatSketchDofSummary({
      totalEntities: 2,
      solverStatus: 'FULLY_CONSTRAINED',
      dof: 0,
      entityDofMap: {},
      entityIds: ['l1', 'l2'],
    });
    expect(fully.kind).toBe('FULLY_CONSTRAINED');
    expect(fully.text).toContain('2/2 完全約束');

    const under = formatSketchDofSummary({
      totalEntities: 2,
      solverStatus: 'UNDER_CONSTRAINED',
      dof: 4,
      entityDofMap: { l1: true, l2: false },
      entityIds: ['l1', 'l2'],
    });
    expect(under.kind).toBe('UNDER_CONSTRAINED');
    expect(under.text).toContain('DOF: 4');
    expect(under.text).toContain('1/2 完全約束');
  });

  it('H4: computeSceneBoundingBox excludes datum planes when solid meshes exist', () => {
    const scene = new THREE.Scene();

    const datumGroup = new THREE.Group();
    datumGroup.name = 'DatumPlaneRenderer_Root';
    const datumMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(100, 100),
      new THREE.MeshBasicMaterial()
    );
    datumMesh.userData.isDatumPlaneFace = true;
    datumGroup.add(datumMesh);
    scene.add(datumGroup);

    // Without solid geometry -> falls back to datum planes
    const fallbackBox = computeSceneBoundingBox(scene);
    expect(fallbackBox).not.toBeNull();
    expect(fallbackBox!.max.x - fallbackBox!.min.x).toBeCloseTo(100, 1);

    // With solid geometry (20x20x20) -> excludes 100mm datum planes
    const solidMesh = new THREE.Mesh(
      new THREE.BoxGeometry(20, 20, 20),
      new THREE.MeshStandardMaterial()
    );
    scene.add(solidMesh);
    scene.updateMatrixWorld(true);

    const solidBox = computeSceneBoundingBox(scene);
    expect(solidBox).not.toBeNull();
    expect(solidBox!.max.x - solidBox!.min.x).toBeCloseTo(20, 1);

    datumMesh.geometry.dispose();
    (datumMesh.material as THREE.Material).dispose();
    solidMesh.geometry.dispose();
    (solidMesh.material as THREE.Material).dispose();
  });

  it('H5: tablet MATE uses compact bottom sheet path without opening left drawer, and closePropertyManager closes drawer', () => {
    useUIStore.setState({ layoutMode: 'TABLET_PORTRAIT', isLeftDrawerOpen: false });

    useUIStore.getState().openPropertyManager({
      title: '標準結合',
      featureType: 'PAD',
      data: { assemblyPanel: 'MATE' },
    });
    expect(useUIStore.getState().isLeftDrawerOpen).toBe(false);

    useUIStore.getState().openPropertyManager({
      title: '伸長填料',
      featureType: 'PAD',
    });
    expect(useUIStore.getState().isLeftDrawerOpen).toBe(true);

    useUIStore.getState().closePropertyManager();
    expect(useUIStore.getState().isLeftDrawerOpen).toBe(false);
  });

  it('H6: computes non-overlapping X offset, converts Euler degrees, renames, and supports undo/redo', () => {
    const inst1 = makeDummyInstance('i1', 'Box1', 0);
    const proto: AssemblyPartPrototype = {
      contentHash: 'hash-box',
      partId: 'part-i1',
      name: 'Box',
      entityCatalog: [],
      boundingBox: {
        min: { x: -40, y: -20, z: -10 },
        max: { x: 40, y: 20, z: 10 },
      },
    };

    const offsetX = computeAutoInsertOffsetX({ i1: inst1 }, { 'hash-box': proto }, 15, 20);
    expect(offsetX).toBe(75); // maxX(40) + clearance(20) + halfWidth(15)

    const { placement } = eulerDegToPlacement({ x: 10, y: 20, z: 30 }, { rx: 0, ry: 90, rz: 0 });
    const back = placementToEulerDeg(placement);
    expect(back.ry).toBeCloseTo(90, 0);

    const asm = useAssemblyStore.getState();
    asm.insertInstance(inst1);
    expect(asm.canUndoAssembly()).toBe(true);

    asm.renameInstance('i1', '底座零件');
    expect(useAssemblyStore.getState().instances.i1.name).toBe('底座零件');

    expect(asm.undoAssembly()).toBe(true);
    expect(useAssemblyStore.getState().instances.i1.name).toBe('Box1');

    expect(asm.redoAssembly()).toBe(true);
    expect(useAssemblyStore.getState().instances.i1.name).toBe('底座零件');
  });
});
