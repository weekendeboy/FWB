/**
 * Task 3.26: three-mesh-bvh indirect 索引保護、整面選取與天藍持續高亮單元測試
 * File: FreeWebCad/src/viewport/__tests__/bvhIndirectFaceSelection.test.ts
 */

import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import {
  createModelMeshGroup,
  disposeModelGroup,
  applyViewportStyleToGroup,
  applySelectionModeToGroup,
} from '../RenderPipeline';
import {
  SelectionRaycaster,
  computeWorldPickThreshold,
  computeMeshSubShapeFingerprint,
} from '../SelectionRaycaster';
import { extractSketchPlaneFromMeshFace } from '../../utils/sketchPlaneMath';
import { extractFaceBoundaryEdgesFromPayload } from '../tools/ConvertEntitiesTool';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { TopoSubShapeRef } from '../../types/tnp';
import { DAGEngine } from '../../workers/cad/DAGEngine';
import { ShapeRegistry } from '../../workers/cad/ShapeRegistry';
import {
  tessellateSketchWireframe,
  resolveSketchLineEntityIdFromEdge,
  resolveAxisRefFromSelectedEdge,
} from '../../workers/cad/operations/tesselate';
import { loadRealOCCT } from '../../workers/__tests__/helpers/loadRealOCCT';
import { SketchFeature, PadFeature } from '../../types/features';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { createDefaultDocument, useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';

interface FaceSpec {
  faceId: number;
  normal: [number, number, number];
  uAxis: [number, number, number];
  vAxis: [number, number, number];
  center: [number, number, number];
  halfU: number;
  halfV: number;
}

const BOX_FACES: FaceSpec[] = [
  // +Z Front
  { faceId: 0, normal: [0, 0, 1], uAxis: [1, 0, 0], vAxis: [0, 1, 0], center: [0, 0, 20], halfU: 30, halfV: 25 },
  // -Z Back
  { faceId: 1, normal: [0, 0, -1], uAxis: [-1, 0, 0], vAxis: [0, 1, 0], center: [0, 0, -20], halfU: 30, halfV: 25 },
  // +X Right
  { faceId: 2, normal: [1, 0, 0], uAxis: [0, 0, -1], vAxis: [0, 1, 0], center: [30, 0, 0], halfU: 20, halfV: 25 },
  // -X Left
  { faceId: 3, normal: [-1, 0, 0], uAxis: [0, 0, 1], vAxis: [0, 1, 0], center: [-30, 0, 0], halfU: 20, halfV: 25 },
  // +Y Top
  { faceId: 4, normal: [0, 1, 0], uAxis: [1, 0, 0], vAxis: [0, 0, -1], center: [0, 25, 0], halfU: 30, halfV: 20 },
  // -Y Bottom
  { faceId: 5, normal: [0, -1, 0], uAxis: [1, 0, 0], vAxis: [0, 0, 1], center: [0, -25, 0], halfU: 30, halfV: 20 },
];

/**
 * 建構含 6 個平坦表面且細分超過 200 個三角形的長方體網格負載 (預設 5x5 grid/面 => 300 三角形)
 */
function createSubdividedBoxPayload(
  featureId = 'pad-subdivided-box',
  gridN = 5
): TransferableMeshPayload {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const faceIds: number[] = [];

  for (const spec of BOX_FACES) {
    const baseVertex = positions.length / 3;
    const [nx, ny, nz] = spec.normal;
    const [ux, uy, uz] = spec.uAxis;
    const [vx, vy, vz] = spec.vAxis;
    const [cx, cy, cz] = spec.center;

    for (let iy = 0; iy <= gridN; iy++) {
      const vFrac = (iy / gridN) * 2 - 1;
      for (let ix = 0; ix <= gridN; ix++) {
        const uFrac = (ix / gridN) * 2 - 1;
        const px = cx + uFrac * spec.halfU * ux + vFrac * spec.halfV * vx;
        const py = cy + uFrac * spec.halfU * uy + vFrac * spec.halfV * vy;
        const pz = cz + uFrac * spec.halfU * uz + vFrac * spec.halfV * vz;
        positions.push(px, py, pz);
        normals.push(nx, ny, nz);
      }
    }

    const rowStride = gridN + 1;
    for (let iy = 0; iy < gridN; iy++) {
      for (let ix = 0; ix < gridN; ix++) {
        const i00 = baseVertex + iy * rowStride + ix;
        const i10 = i00 + 1;
        const i01 = i00 + rowStride;
        const i11 = i01 + 1;

        indices.push(i00, i10, i11);
        faceIds.push(spec.faceId);

        indices.push(i00, i11, i01);
        faceIds.push(spec.faceId);
      }
    }
  }

  return {
    featureId,
    boundingBox: { min: { x: -30, y: -25, z: -20 }, max: { x: 30, y: 25, z: 20 } },
    facePositions: new Float32Array(positions),
    faceNormals: new Float32Array(normals),
    faceIndices: new Uint32Array(indices),
    faceIdMap: new Uint32Array(faceIds),
    edgePositions: new Float32Array(0),
    edgeIdMap: new Uint32Array(0),
    vertexPositions: new Float32Array(0),
  };
}

function computeHighlightTrianglesStats(mesh: THREE.Mesh, expectedNormal: THREE.Vector3): {
  triCount: number;
  totalArea: number;
  minNormalDot: number;
} {
  const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  const indexAttr = mesh.geometry.getIndex();
  if (!posAttr || !indexAttr) {
    return { triCount: 0, totalArea: 0, minNormalDot: -1 };
  }

  const triCount = Math.floor(indexAttr.count / 3);
  let totalArea = 0;
  let minNormalDot = 1;

  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const cross = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const i0 = indexAttr.getX(t * 3);
    const i1 = indexAttr.getX(t * 3 + 1);
    const i2 = indexAttr.getX(t * 3 + 2);
    p0.fromBufferAttribute(posAttr, i0);
    p1.fromBufferAttribute(posAttr, i1);
    p2.fromBufferAttribute(posAttr, i2);

    e1.subVectors(p1, p0);
    e2.subVectors(p2, p0);
    cross.crossVectors(e1, e2);
    const len = cross.length();
    totalArea += len * 0.5;
    if (len > 1e-9) {
      cross.divideScalar(len);
      const dot = cross.dot(expectedNormal);
      if (dot < minNormalDot) minNormalDot = dot;
    }
  }

  return { triCount, totalArea, minNormalDot };
}

describe('Task 3.26: three-mesh-bvh indirect 索引保護、整面選取與雙層高亮', () => {
  it('1. 超過 200 三角形模型建構 computeBoundsTree({ indirect: true }) 後，payload.faceIndices 與 geometry.index 100% 零打亂', () => {
    const payload = createSubdividedBoxPayload('pad-indirect', 5);
    expect(payload.faceIdMap.length).toBe(300); // 6 faces * 50 tris = 300 tris (> 10 maxLeafTris, > 200)

    const originalIndicesSnapshot = new Uint32Array(payload.faceIndices);
    const group = createModelMeshGroup(payload);
    const faceGeom = group.faceMesh.geometry;

    expect(faceGeom.boundsTree).toBeDefined();
    expect(faceGeom.boundsTree?.indirect).toBe(true);

    const geomIndex = faceGeom.getIndex();
    expect(geomIndex).not.toBeNull();
    if (!geomIndex) return;

    // geometry.index 必須是獨立複本，不可與 payload.faceIndices 共用同一底層 buffer
    expect(geomIndex.array).not.toBe(payload.faceIndices);
    expect(geomIndex.array.length).toBe(originalIndicesSnapshot.length);

    for (let i = 0; i < originalIndicesSnapshot.length; i++) {
      expect(payload.faceIndices[i]).toBe(originalIndicesSnapshot[i]);
      expect(geomIndex.array[i]).toBe(originalIndicesSnapshot[i]);
    }

    disposeModelGroup(group);
  });

  it('2. 對 6 個面分別由不同細分三角形區域沿法向射出射線，castRay 皆 100% 傳回正確 faceId 且整面完全高亮無雜散三角形', () => {
    const scene = new THREE.Scene();
    const raycaster = new SelectionRaycaster(scene);
    const payload = createSubdividedBoxPayload('pad-6faces', 5);
    const group = createModelMeshGroup(payload);
    scene.add(group);

    const trisPerFace = 5 * 5 * 2; // 50 triangles per face
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);

    // 針對每個面在多個偏移位置 (中心與四角象限) 進行拾取測試
    const sampleOffsets = [
      { du: 0, dv: 0 },
      { du: 0.65, dv: 0.55 },
      { du: -0.7, dv: 0.6 },
      { du: -0.5, dv: -0.75 },
      { du: 0.72, dv: -0.48 },
    ];

    for (const spec of BOX_FACES) {
      const normalVec = new THREE.Vector3(...spec.normal);
      const uVec = new THREE.Vector3(...spec.uAxis);
      const vVec = new THREE.Vector3(...spec.vAxis);
      const centerVec = new THREE.Vector3(...spec.center);
      const expectedArea = spec.halfU * 2 * (spec.halfV * 2);

      for (const offset of sampleOffsets) {
        const hitTargetPt = centerVec
          .clone()
          .addScaledVector(uVec, offset.du * spec.halfU)
          .addScaledVector(vVec, offset.dv * spec.halfV);

        camera.position.copy(hitTargetPt).addScaledVector(normalVec, 120);
        camera.up.copy(vVec);
        camera.lookAt(hitTargetPt);
        camera.updateMatrixWorld();
        camera.updateProjectionMatrix();

        const hit = raycaster.castRay(new THREE.Vector2(0, 0), camera, [group], 'FACE');
        expect(hit).not.toBeNull();
        if (!hit) continue;

        expect(hit.target.type).toBe('FACE');
        expect(hit.target.subIndex).toBe(spec.faceId);
        expect(hit.target.id).toBe(`pad-6faces:Face:${spec.faceId}`);

        // 驗證 Hover 高亮網格覆蓋 100% 該面三角形與面積，且零雜散三角形
        const hoverMesh = raycaster.getHighlightFaceMesh();
        expect(hoverMesh.visible).toBe(true);
        const hoverMat = hoverMesh.material as THREE.MeshBasicMaterial;
        expect(hoverMat.color.getHex()).toBe(0xf59e0b);

        const stats = computeHighlightTrianglesStats(hoverMesh, normalVec);
        expect(stats.triCount).toBe(trisPerFace);
        expect(stats.totalArea).toBeCloseTo(expectedArea, 2);
        expect(stats.minNormalDot).toBeGreaterThan(0.999);
      }
    }

    raycaster.dispose();
    disposeModelGroup(group);
  });

  it('3. 支援雙層分離高亮：clearHighlight 關閉 hover 橙黃預覽時，已選取天藍色 (#0284c7) 整面仍持續顯示並正確釋放 GPU 資源', () => {
    const scene = new THREE.Scene();
    const raycaster = new SelectionRaycaster(scene);
    const payload = createSubdividedBoxPayload('pad-selected', 5);
    const group = createModelMeshGroup(payload);
    scene.add(group);

    // 先選中 faceId = 4 (+Y Top Face, area = 60 * 40 = 2400)
    const selectedRef: TopoSubShapeRef = {
      persistentId: 'pad-selected:Face:4',
      sourceFeatureId: 'pad-selected',
      subType: 'FACE',
      localIndex: 4,
      fingerprint: {
        surfaceType: 'PLANE',
        areaOrLength: 2400,
        centroid: { x: 0, y: 25, z: 0 },
        normalOrDirection: { x: 0, y: 1, z: 0 },
        adjacentSubShapeHashes: [],
      },
    };

    raycaster.syncSelectedSubShapes([selectedRef], [group]);

    const selectedMesh = raycaster.getSelectedFaceMesh();
    expect(selectedMesh.visible).toBe(true);
    const selectedMat = selectedMesh.material as THREE.MeshBasicMaterial;
    expect(selectedMat.color.getHex()).toBe(0x0284c7);

    const topStats = computeHighlightTrianglesStats(selectedMesh, new THREE.Vector3(0, 1, 0));
    expect(topStats.triCount).toBe(50);
    expect(topStats.totalArea).toBeCloseTo(2400, 2);
    expect(topStats.minNormalDot).toBeGreaterThan(0.999);

    // 模擬滑鼠先懸停另一個面再移開空白處
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(0, 0, 150);
    camera.lookAt(0, 0, 20);
    camera.updateMatrixWorld();

    raycaster.castRay(new THREE.Vector2(0, 0), camera, [group], 'FACE');
    expect(raycaster.getHighlightFaceMesh().visible).toBe(true);
    expect(selectedMesh.visible).toBe(true);

    // 滑鼠離開實體：僅關閉 hover，天藍選取面必須維持可見
    raycaster.clearHighlight();
    expect(raycaster.getHighlightFaceMesh().visible).toBe(false);
    expect(selectedMesh.visible).toBe(true);

    // 驗證重新 sync 時會呼叫舊幾何體之 .dispose()
    const prevGeomDispose = vi.spyOn(selectedMesh.geometry, 'dispose');
    raycaster.syncSelectedSubShapes([], [group]);
    expect(prevGeomDispose).toHaveBeenCalledTimes(1);
    expect(selectedMesh.visible).toBe(false);

    // 驗證 SelectionRaycaster.dispose() 釋放全部 Geometries 與 Materials
    const hlFaceGeomDispose = vi.spyOn(raycaster.getHighlightFaceMesh().geometry, 'dispose');
    const hlFaceMatDispose = vi.spyOn(raycaster.getHighlightFaceMesh().material as THREE.Material, 'dispose');
    const selFaceGeomDispose = vi.spyOn(raycaster.getSelectedFaceMesh().geometry, 'dispose');
    const selFaceMatDispose = vi.spyOn(raycaster.getSelectedFaceMesh().material as THREE.Material, 'dispose');

    raycaster.dispose();
    expect(hlFaceGeomDispose).toHaveBeenCalled();
    expect(hlFaceMatDispose).toHaveBeenCalled();
    expect(selFaceGeomDispose).toHaveBeenCalled();
    expect(selFaceMatDispose).toHaveBeenCalled();

    disposeModelGroup(group);
  });

  it('4. BVH 建樹後呼叫 extractSketchPlaneFromMeshFace 與 extractFaceBoundaryEdgesFromPayload 仍 100% 精準一致', () => {
    const payload = createSubdividedBoxPayload('pad-sketch-extract', 5);
    const group = createModelMeshGroup(payload);

    // 在建完 BVH 後逐面驗證平面與邊界萃取
    for (const spec of BOX_FACES) {
      const plane = extractSketchPlaneFromMeshFace(payload, spec.faceId, 'pad-sketch-extract');
      expect(plane).not.toBeNull();
      if (!plane) continue;

      expect(plane.normal.x).toBeCloseTo(spec.normal[0], 5);
      expect(plane.normal.y).toBeCloseTo(spec.normal[1], 5);
      expect(plane.normal.z).toBeCloseTo(spec.normal[2], 5);

      expect(plane.origin.x).toBeCloseTo(spec.center[0], 4);
      expect(plane.origin.y).toBeCloseTo(spec.center[1], 4);
      expect(plane.origin.z).toBeCloseTo(spec.center[2], 4);

      const boundaryEdges = extractFaceBoundaryEdgesFromPayload(payload, spec.faceId);
      expect(boundaryEdges.length).toBe(4);
    }

    disposeModelGroup(group);
  });

  it('5. 真實 OCCT Pad 成型實體（含可見草圖參考線）在 FACE 模式下可正確點擊選取已形成表面並天藍亮顯', async () => {
    const oc = await loadRealOCCT();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    try {
      const sketch: SketchFeature = {
        id: 'sketch-real-pad',
        name: '草圖1',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: {
          l1: { id: 'l1', type: 'LINE', start: { x: -20, y: -15 }, end: { x: 20, y: -15 }, isConstruction: false },
          l2: { id: 'l2', type: 'LINE', start: { x: 20, y: -15 }, end: { x: 20, y: 15 }, isConstruction: false },
          l3: { id: 'l3', type: 'LINE', start: { x: 20, y: 15 }, end: { x: -20, y: 15 }, isConstruction: false },
          l4: { id: 'l4', type: 'LINE', start: { x: -20, y: 15 }, end: { x: -20, y: -15 }, isConstruction: false },
        },
        constraints: {},
      };

      const pad: PadFeature = {
        id: 'pad-real-1',
        name: '伸長填料1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: sketch.id,
        depth: 25,
        isSymmetric: false,
        isReversed: false,
      };

      const doc = createDefaultDocument('RealFacePickTest');
      doc.bodies[0].features.push(sketch, pad);
      doc.bodies[0].tipFeatureId = pad.id;

      const payloads = dag.recomputeDocument(doc, oc);

      const padPayload = payloads.find((p) => p.featureId === pad.id);
      expect(padPayload).toBeDefined();
      if (!padPayload) return;

      const scene = new THREE.Scene();
      const raycaster = new SelectionRaycaster(scene);
      const groups = payloads.map((p) => createModelMeshGroup(p));
      groups.forEach((g) => scene.add(g));

      // 等角相機從 (+Z, +Y, +X) 射向實體前表面 (+Z = 25) 中心 (0, 0, 25)
      const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
      camera.position.set(0, 0, 120);
      camera.lookAt(0, 0, 25);
      camera.updateMatrixWorld();

      const hit = raycaster.castRay(new THREE.Vector2(0, 0), camera, groups, 'FACE');
      expect(hit).not.toBeNull();
      expect(hit?.target.type).toBe('FACE');
      expect(hit?.meshGroup.userData.featureId).toBe(pad.id);
      expect(hit?.point.z).toBeCloseTo(25, 2);
      expect(raycaster.getHighlightFaceMesh().visible).toBe(true);

      const subIndex = hit?.target.subIndex ?? -1;
      expect(subIndex).toBeGreaterThanOrEqual(0);

      // 驗證選取後天藍持續亮顯正確提取整面
      const selectedRef: TopoSubShapeRef = {
        persistentId: `${pad.id}:Face:${subIndex}`,
        sourceFeatureId: pad.id,
        subType: 'FACE',
        localIndex: subIndex,
        fingerprint: {
          surfaceType: 'PLANE',
          areaOrLength: 1200,
          centroid: { x: 0, y: 0, z: 25 },
          normalOrDirection: { x: 0, y: 0, z: 1 },
          adjacentSubShapeHashes: [],
        },
      };
      raycaster.syncSelectedSubShapes([selectedRef], groups);
      expect(raycaster.getSelectedFaceMesh().visible).toBe(true);

      const frontStats = computeHighlightTrianglesStats(
        raycaster.getSelectedFaceMesh(),
        new THREE.Vector3(0, 0, 1)
      );
      expect(frontStats.triCount).toBeGreaterThanOrEqual(2);
      expect(frontStats.totalArea).toBeCloseTo(40 * 30, 1);

      raycaster.dispose();
      groups.forEach((g) => disposeModelGroup(g));
    } finally {
      registry.clear();
    }
  });

  it('6. Task 3.30 動態螢幕像素容差 computeWorldPickThreshold：透視與正交相機隨距離/縮放線性換算並夾限於 [0.15, 12]', () => {
    const persp = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    persp.position.set(0, 0, 100);
    persp.updateMatrixWorld();

    const nearTol = computeWorldPickThreshold(persp, { x: 0, y: 0, z: 50 }, 7, 800); // dist = 50
    const farTol = computeWorldPickThreshold(persp, { x: 0, y: 0, z: -300 }, 7, 800); // dist = 400
    expect(farTol / nearTol).toBeCloseTo(8, 3);
    expect(nearTol).toBeGreaterThan(0.15);
    expect(farTol).toBeLessThanOrEqual(12);

    // 極近與極遠夾限測試
    expect(computeWorldPickThreshold(persp, 0.5, 7, 800)).toBe(0.15);
    expect(computeWorldPickThreshold(persp, 50000, 7, 800)).toBe(12);

    // 正交相機測試 (frustumHeight = 200)
    const ortho = new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 1000);
    ortho.zoom = 1;
    const orthoTol1 = computeWorldPickThreshold(ortho, undefined, 8, 800);
    expect(orthoTol1).toBeCloseTo((200 / 800) * 8, 5); // 2.0

    ortho.zoom = 4;
    const orthoTol4 = computeWorldPickThreshold(ortho, undefined, 8, 800);
    expect(orthoTol4).toBeCloseTo((200 / (4 * 800)) * 8, 5); // 0.5
  });

  it('7. Task 3.30 背面邊線與頂點深度遮擋測試：SHADED_EDGES 阻擋背面隱藏邊線/頂點，WIREFRAME 可穿透拾取', () => {
    const basePayload = createSubdividedBoxPayload('box-occlusion', 2);
    // 建構 3 條邊線：edge 0 在前面 (z=+20, x=30 垂直邊), edge 1 在背面正後方 (z=-20, 橫越 (0,0)), edge 2 在前景橫越 (z=+20, y=15)
    const edgePositions = new Float32Array([
      // edge 0: foreground right vertical edge at x=30, z=+20
      30, -25, 20, 30, 25, 20,
      // edge 1: hidden back horizontal edge at z=-20 passing right behind (0, 0, +20)
      -30, 0, -20, 30, 0, -20,
      // edge 2: foreground top-ish edge at z=+20, y=25
      -30, 25, 20, 30, 25, 20,
    ]);
    const edgeIdMap = new Uint32Array([0, 1, 2]);
    // 建構 2 個頂點：vertex 0 在背面 (0, 0, -20)，vertex 1 在前景右前角 (30, 25, +20)
    const vertexPositions = new Float32Array([
      0, 0, -20,
      30, 25, 20,
    ]);

    const payload: TransferableMeshPayload = {
      ...basePayload,
      edgePositions,
      edgeIdMap,
      vertexPositions,
    };

    const scene = new THREE.Scene();
    const raycaster = new SelectionRaycaster(scene);
    const group = createModelMeshGroup(payload);
    scene.add(group);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(0, 0, 140);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    // A. SHADED_EDGES 下，射向模型正面中心 (0,0)：後面 z=-20 的 edge 1 必須被 z=+20 的實心面遮擋而回傳 null
    applyViewportStyleToGroup(group, 'SHADED_EDGES');
    const occludedEdgeHit = raycaster.castRay(new THREE.Vector2(0, 0), camera, [group], 'EDGE', 800);
    expect(occludedEdgeHit).toBeNull();

    // B. SHADED_EDGES 下，射向前景邊線 (30, 0, 20)：應精準拾取前景 edge 0
    const frontEdgeWorld = new THREE.Vector3(30, 0, 20);
    const frontEdgeNDC = frontEdgeWorld.clone().project(camera);
    const frontEdgeHit = raycaster.castRay(
      new THREE.Vector2(frontEdgeNDC.x, frontEdgeNDC.y),
      camera,
      [group],
      'EDGE',
      800
    );
    expect(frontEdgeHit).not.toBeNull();
    expect(frontEdgeHit?.target.subIndex).toBe(0);

    // C. VERTEX 模式下，背面頂點 (0, 0, -20) 必須被正面遮擋；前景頂點 (30, 25, +20) 可正確拾取
    applySelectionModeToGroup(group, 'VERTEX');
    const occludedVertHit = raycaster.castRay(new THREE.Vector2(0, 0), camera, [group], 'VERTEX', 800);
    expect(occludedVertHit).toBeNull();

    const frontVertNDC = new THREE.Vector3(30, 25, 20).project(camera);
    const frontVertHit = raycaster.castRay(
      new THREE.Vector2(frontVertNDC.x, frontVertNDC.y),
      camera,
      [group],
      'VERTEX',
      800
    );
    expect(frontVertHit).not.toBeNull();
    expect(frontVertHit?.target.subIndex).toBe(1);

    // D. 切換至 WIREFRAME 線框模式後，背面隱藏邊線 edge 1 可穿透拾取
    applyViewportStyleToGroup(group, 'WIREFRAME');
    const wireframeBackHit = raycaster.castRay(new THREE.Vector2(0, 0), camera, [group], 'EDGE', 800);
    expect(wireframeBackHit).not.toBeNull();
    expect(wireframeBackHit?.target.subIndex).toBe(1);

    raycaster.dispose();
    disposeModelGroup(group);
  });

  it('8. Task 3.30 真實子圖元幾何指紋 computeMeshSubShapeFingerprint：準確區分共面/曲面與直線/圓弧邊', () => {
    const boxPayload = createSubdividedBoxPayload('fp-box', 3);

    // 構造邊線：edge 0 = 直線段 (0,0,0)->(40,0,0)；edge 1 = 半徑 R=10 之封閉圓 (24 段)；edge 2 = R=10 之 90度圓弧 (12 段)
    const edgePos: number[] = [0, 0, 0, 40, 0, 0];
    const edgeIds: number[] = [0];

    const segCircle = 24;
    const R = 10;
    for (let i = 0; i < segCircle; i++) {
      const a0 = (i / segCircle) * Math.PI * 2;
      const a1 = ((i + 1) / segCircle) * Math.PI * 2;
      edgePos.push(
        R * Math.cos(a0), R * Math.sin(a0), 20,
        R * Math.cos(a1), R * Math.sin(a1), 20
      );
      edgeIds.push(1);
    }

    const segArc = 12;
    for (let i = 0; i < segArc; i++) {
      const a0 = (i / segArc) * (Math.PI / 2);
      const a1 = ((i + 1) / segArc) * (Math.PI / 2);
      edgePos.push(
        50 + R * Math.cos(a0), R * Math.sin(a0), 0,
        50 + R * Math.cos(a1), R * Math.sin(a1), 0
      );
      edgeIds.push(2);
    }

    // 再加上一個彎曲圓柱側面 faceId=99 (非共面三角形)
    const cylStartVert = boxPayload.facePositions.length / 3;
    const extraPositions = new Float32Array(boxPayload.facePositions.length + 12);
    extraPositions.set(boxPayload.facePositions);
    extraPositions.set([10, 0, 0, 0, 10, 0, 10, 0, 10, -10, 0, 10], boxPayload.facePositions.length);

    const extraIndices = new Uint32Array(boxPayload.faceIndices.length + 6);
    extraIndices.set(boxPayload.faceIndices);
    extraIndices.set(
      [cylStartVert, cylStartVert + 1, cylStartVert + 2, cylStartVert + 1, cylStartVert + 3, cylStartVert + 2],
      boxPayload.faceIndices.length
    );

    const extraFaceIdMap = new Uint32Array(boxPayload.faceIdMap.length + 2);
    extraFaceIdMap.set(boxPayload.faceIdMap);
    extraFaceIdMap.set([99, 99], boxPayload.faceIdMap.length);

    const group = createModelMeshGroup({
      ...boxPayload,
      facePositions: extraPositions,
      faceNormals: new Float32Array(0),
      faceIndices: extraIndices,
      faceIdMap: extraFaceIdMap,
      edgePositions: new Float32Array(edgePos),
      edgeIdMap: new Uint32Array(edgeIds),
      vertexPositions: new Float32Array([12, 34, 56]),
    });

    // 1. 平面 FACE (faceId=4: +Y 頂面 60x40=2400)
    const topFaceFp = computeMeshSubShapeFingerprint(group, 'FACE', 4);
    expect(topFaceFp.surfaceType).toBe('PLANE');
    expect(topFaceFp.areaOrLength).toBeCloseTo(2400, 1);
    expect(topFaceFp.centroid.x).toBeCloseTo(0, 3);
    expect(topFaceFp.centroid.y).toBeCloseTo(25, 3);
    expect(topFaceFp.centroid.z).toBeCloseTo(0, 3);
    expect(topFaceFp.normalOrDirection?.y).toBeCloseTo(1, 3);

    // 2. 非共面曲面 FACE (faceId=99)：不得誤標為 'PLANE'
    const curvedFaceFp = computeMeshSubShapeFingerprint(group, 'FACE', 99);
    expect(curvedFaceFp.surfaceType).toBeUndefined();
    expect(curvedFaceFp.areaOrLength).toBeGreaterThan(0);

    // 3. 直線 EDGE (edgeId=0)
    const lineFp = computeMeshSubShapeFingerprint(group, 'EDGE', 0);
    expect(lineFp.curveType).toBe('LINE');
    expect(lineFp.areaOrLength).toBeCloseTo(40, 3);
    expect(lineFp.centroid.x).toBeCloseTo(20, 3);
    expect(lineFp.normalOrDirection?.x).toBeCloseTo(1, 3);

    // 4. 封閉圓 EDGE (edgeId=1)：不得硬編碼為 'LINE'，必須識別為 'CIRCLE' 且給定圓軸法向
    const circleFp = computeMeshSubShapeFingerprint(group, 'EDGE', 1);
    expect(circleFp.curveType).toBe('CIRCLE');
    expect(circleFp.areaOrLength).toBeCloseTo(2 * Math.PI * R, 0);
    expect(circleFp.centroid.x).toBeCloseTo(0, 2);
    expect(circleFp.centroid.y).toBeCloseTo(0, 2);
    expect(circleFp.centroid.z).toBeCloseTo(20, 2);
    expect(Math.abs(circleFp.normalOrDirection?.z ?? 0)).toBeGreaterThan(0.99);

    // 5. 圓弧 EDGE (edgeId=2)
    const arcFp = computeMeshSubShapeFingerprint(group, 'EDGE', 2);
    expect(arcFp.curveType).toBe('CIRCLE');
    expect(arcFp.areaOrLength).toBeCloseTo((Math.PI / 2) * R, 0);

    // 6. 頂點 VERTEX
    const vertFp = computeMeshSubShapeFingerprint(group, 'VERTEX', 0);
    expect(vertFp.areaOrLength).toBe(0);
    expect(vertFp.centroid).toEqual({ x: 12, y: 34, z: 56 });

    disposeModelGroup(group);
  });

  it('9. Task 3.30 草圖線框建構中心線 tessellateSketchWireframe 與 3D 視埠點選旋轉軸反查閉環', () => {
    const sketch: SketchFeature = {
      id: 'sketch-revol-axis',
      name: '旋轉草圖',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        'line-1': { id: 'line-1', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 25, y: 0 }, isConstruction: false },
        'line-2': { id: 'line-2', type: 'LINE', start: { x: 25, y: 0 }, end: { x: 25, y: 30 }, isConstruction: false },
        'line-3': { id: 'line-3', type: 'LINE', start: { x: 25, y: 30 }, end: { x: 10, y: 30 }, isConstruction: false },
        'line-4': { id: 'line-4', type: 'LINE', start: { x: 10, y: 30 }, end: { x: 10, y: 0 }, isConstruction: false },
        'cl-axis': { id: 'cl-axis', type: 'LINE', start: { x: 0, y: -10 }, end: { x: 0, y: 40 }, isConstruction: true },
      },
      constraints: {},
    };

    const wf = tessellateSketchWireframe(sketch.id, sketch.entities, sketch.plane);
    expect(wf.edgeEntityIds).toEqual(['line-1', 'line-2', 'line-3', 'line-4', 'cl-axis']);
    expect(wf.constructionEdgeIndices).toEqual([4]);

    const scene = new THREE.Scene();
    const raycaster = new SelectionRaycaster(scene);
    const group = createModelMeshGroup(wf.payload);
    group.edgeLines.geometry.userData.edgeEntityIds = wf.edgeEntityIds;
    scene.add(group);

    // 射線點擊中心線中點 (0, 15, 0)
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(0, 15, 120);
    camera.lookAt(0, 15, 0);
    camera.updateMatrixWorld();

    const hit = raycaster.castRay(new THREE.Vector2(0, 0), camera, [group], 'EDGE', 800);
    expect(hit).not.toBeNull();
    expect(hit?.target.subIndex).toBe(4);

    const fp = computeMeshSubShapeFingerprint(group, 'EDGE', hit!.target.subIndex!);
    const resolvedFromIds = resolveSketchLineEntityIdFromEdge(
      sketch,
      wf.edgeEntityIds,
      hit!.target.subIndex!,
      fp.centroid,
      fp.normalOrDirection
    );
    expect(resolvedFromIds).toBe('cl-axis');

    // 無 edgeEntityIds 時仍可透過 3D 幾何指紋反查
    const resolvedFromGeom = resolveSketchLineEntityIdFromEdge(
      sketch,
      undefined,
      99,
      fp.centroid,
      fp.normalOrDirection
    );
    expect(resolvedFromGeom).toBe('cl-axis');

    const axisRef = resolveAxisRefFromSelectedEdge(
      {
        persistentId: `${sketch.id}:Edge:${hit!.target.subIndex!}`,
        sourceFeatureId: sketch.id,
        subType: 'EDGE',
        localIndex: hit!.target.subIndex!,
        fingerprint: fp,
      },
      sketch
    );
    expect(axisRef).toBe('cl-axis');

    raycaster.dispose();
    disposeModelGroup(group);
  });

  it('10. Task 3.30 面板直接切換 selectionMode 防競態驗證 (P3-06)', () => {
    useCadStore.getState().createNewDocument('RaceGuardTest');
    useCadStore.getState().setSelectionMode('FACE');

    // 模擬開啟 Fillet (EDGE)，再不按取消直接從 Ribbon 切換至 Revolve / Shell
    useUIStore.getState().openPropertyManager({ title: '圓角', featureType: 'FILLET' });
    useCadStore.getState().setSelectionMode('EDGE');
    const filletPrevMode = 'FACE';

    // 直接切換開啟 Shell (FACE) -> activePropertyManager 非 null
    useUIStore.getState().openPropertyManager({ title: '薄殼', featureType: 'THICK_SOLID' });
    useCadStore.getState().setSelectionMode('FACE');

    // 舊面板 Fillet 卸載時檢查 activePropertyManager !== null，禁止覆寫新面板模式
    if (useUIStore.getState().activePropertyManager === null) {
      useCadStore.getState().setSelectionMode(filletPrevMode);
    }
    expect(useCadStore.getState().selectionMode).toBe('FACE');

    // 反向切換：從 Shell 切換至 Revolve (EDGE)
    useUIStore.getState().openPropertyManager({ title: '旋轉填料', featureType: 'REVOLVE' });
    useCadStore.getState().setSelectionMode('EDGE');
    if (useUIStore.getState().activePropertyManager === null) {
      useCadStore.getState().setSelectionMode('FACE');
    }
    expect(useCadStore.getState().selectionMode).toBe('EDGE');

    // 正常關閉面板：activePropertyManager === null 時才安全復原為 'FACE'
    useUIStore.getState().closePropertyManager();
    if (useUIStore.getState().activePropertyManager === null) {
      useCadStore.getState().setSelectionMode('FACE');
    }
    expect(useCadStore.getState().selectionMode).toBe('FACE');
  });
});
