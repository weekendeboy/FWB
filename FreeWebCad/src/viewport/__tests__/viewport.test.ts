/**
 * 3D Viewport 與渲染管線單元測試
 * File: FreeWebCad/src/viewport/__tests__/viewport.test.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as THREE from 'three';
import {
  createModelMeshGroup,
  disposeModelGroup,
  applyViewportStyleToGroup,
  applySelectionModeToGroup,
} from '../RenderPipeline';
import { ViewportController } from '../ViewportController';
import { CoordinateGizmo } from '../CoordinateGizmo';
import { SelectionRaycaster } from '../SelectionRaycaster';
import { computeSceneBoundingBox } from '../utils/viewportBoundingBox';
import { TransferableMeshPayload } from '../../types/worker-rpc';

function createDummyPayload(id = 'feat-test'): TransferableMeshPayload {
  return {
    featureId: id,
    boundingBox: { min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } },
    // 1 三角面 (3 頂點)
    facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    // 1 線段 (2 頂點)
    edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    // 3 關鍵頂點
    vertexPositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
  };
}

describe('RenderPipeline (Three-layer mesh & GPU disposal)', () => {
  it('creates three distinct layers (Face Mesh, Edge LineSegments, Vertex Points) from payload', () => {
    const payload = createDummyPayload('test-cube');
    const group = createModelMeshGroup(payload);

    expect(group.userData.featureId).toBe('test-cube');
    expect(group.faceMesh).toBeDefined();
    expect(group.edgeLines).toBeDefined();
    expect(group.vertexPoints).toBeDefined();

    // 驗證三層圖元在 group 內的層級結構
    expect(group.children.length).toBe(3);
    expect(group.faceMesh.geometry.getAttribute('position').count).toBe(3);
    expect(group.edgeLines.geometry.getAttribute('position').count).toBe(2);
    expect(group.vertexPoints.geometry.getAttribute('position').count).toBe(3);

    // 驗證 BVH 與 PolygonOffset 設置
    expect(group.faceMesh.material.polygonOffset).toBe(true);
    expect(group.edgeLines.material.depthTest).toBe(true);
    expect(group.vertexPoints.visible).toBe(false); // 預設隱藏
  });

  it('correctly toggles viewport styles (Shaded with edges, Shaded, Hidden edges, Wireframe)', () => {
    const payload = createDummyPayload();
    const group = createModelMeshGroup(payload);

    // 1. SHADED_EDGES
    applyViewportStyleToGroup(group, 'SHADED_EDGES');
    expect(group.faceMesh.visible).toBe(true);
    expect(group.edgeLines.visible).toBe(true);

    // 2. SHADED
    applyViewportStyleToGroup(group, 'SHADED');
    expect(group.faceMesh.visible).toBe(true);
    expect(group.edgeLines.visible).toBe(false);

    // 3. WIREFRAME
    applyViewportStyleToGroup(group, 'WIREFRAME');
    expect(group.faceMesh.visible).toBe(false);
    expect(group.edgeLines.visible).toBe(true);

    // 4. HIDDEN_EDGES
    applyViewportStyleToGroup(group, 'HIDDEN_EDGES');
    expect(group.faceMesh.visible).toBe(true);
    expect(group.faceMesh.material.transparent).toBe(true);
    expect(group.faceMesh.material.opacity).toBe(0.2);
    expect(group.edgeLines.visible).toBe(true);

    // 5. 切回 SHADED_EDGES 驗證透明度徹底復原 (P13-VIS-01)
    applyViewportStyleToGroup(group, 'SHADED_EDGES');
    expect(group.faceMesh.visible).toBe(true);
    expect(group.faceMesh.material.transparent).toBe(false);
    expect(group.faceMesh.material.opacity).toBe(1.0);
    expect(group.edgeLines.visible).toBe(true);

    // 6. 再次切換 HIDDEN_EDGES 後切回 SHADED 驗證對稱可逆
    applyViewportStyleToGroup(group, 'HIDDEN_EDGES');
    expect(group.faceMesh.material.transparent).toBe(true);
    applyViewportStyleToGroup(group, 'SHADED');
    expect(group.faceMesh.visible).toBe(true);
    expect(group.faceMesh.material.transparent).toBe(false);
    expect(group.faceMesh.material.opacity).toBe(1.0);
    expect(group.edgeLines.visible).toBe(false);
  });

  it('correctly toggles vertex point visibility according to SelectionMode', () => {
    const payload = createDummyPayload();
    const group = createModelMeshGroup(payload);

    applySelectionModeToGroup(group, 'FACE');
    expect(group.vertexPoints.visible).toBe(false);

    applySelectionModeToGroup(group, 'VERTEX');
    expect(group.vertexPoints.visible).toBe(true);

    applySelectionModeToGroup(group, 'EDGE');
    expect(group.vertexPoints.visible).toBe(false);
  });

  it('strictly disposes geometry, materials and BVH boundsTree to prevent GPU leaks', () => {
    const payload = createDummyPayload();
    const group = createModelMeshGroup(payload);

    const faceGeomDispose = vi.spyOn(group.faceMesh.geometry, 'dispose');
    const edgeGeomDispose = vi.spyOn(group.edgeLines.geometry, 'dispose');
    const vertGeomDispose = vi.spyOn(group.vertexPoints.geometry, 'dispose');

    const faceMatDispose = vi.spyOn(group.faceMesh.material, 'dispose');
    const edgeMatDispose = vi.spyOn(group.edgeLines.material, 'dispose');
    const vertMatDispose = vi.spyOn(group.vertexPoints.material, 'dispose');

    disposeModelGroup(group);

    expect(faceGeomDispose).toHaveBeenCalled();
    expect(edgeGeomDispose).toHaveBeenCalled();
    expect(vertGeomDispose).toHaveBeenCalled();

    expect(faceMatDispose).toHaveBeenCalled();
    expect(edgeMatDispose).toHaveBeenCalled();
    expect(vertMatDispose).toHaveBeenCalled();

    expect(group.children.length).toBe(0);
  });
});

describe('ViewportController (SolidWorks navigation)', () => {
  let camera: THREE.PerspectiveCamera;
  let domElement: HTMLElement;
  let controller: ViewportController;

  beforeEach(() => {
    camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);

    // Mock window & DOM events for Node test runner
    if (typeof globalThis.window === 'undefined') {
      (globalThis as unknown as { window: typeof globalThis }).window = globalThis;
    }
    if (typeof globalThis.addEventListener !== 'function') {
      globalThis.addEventListener = vi.fn();
      globalThis.removeEventListener = vi.fn();
    }

    domElement = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 500 } as DOMRect),
    } as unknown as HTMLElement;

    controller = new ViewportController(camera, domElement);
  });

  it('orbits camera around target when dragging MMB', () => {
    const initialPos = camera.position.clone();
    controller.orbit(50, 0);

    expect(camera.position.x).not.toBe(initialPos.x);
    expect(camera.position.z).not.toBe(initialPos.z);
  });

  it('pans camera and target synchronously', () => {
    const initialTarget = controller.target.clone();
    const initialCamPos = camera.position.clone();

    controller.pan(20, -20);

    expect(controller.target.x).not.toBe(initialTarget.x);
    expect(camera.position.x).not.toBe(initialCamPos.x);
  });

  it('zooms to fit target bounding box with F key', () => {
    const box = new THREE.Box3(new THREE.Vector3(-10, -10, -10), new THREE.Vector3(10, 10, 10));
    controller.zoomToFit(box);

    const dist = camera.position.distanceTo(controller.target);
    expect(dist).toBeGreaterThan(10);
    expect(dist).toBeLessThan(500);
  });

  it('zooms to off-center cursor in perspective mode with zero rotation (quaternion strictly locked)', () => {
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    controller.target.set(0, 0, 0);

    const initialQuat = camera.quaternion.clone();
    const initialDist = camera.position.distanceTo(controller.target);

    // 對準偏右上方游標縮放 (NDC: 0.6, 0.4)
    controller.zoomToCursor(-100, new THREE.Vector2(0.6, 0.4));

    // 1. 相機旋轉姿態 (Quaternion) 必須嚴格保持一致，絕不可旋轉視角！
    expect(camera.quaternion.x).toBeCloseTo(initialQuat.x, 6);
    expect(camera.quaternion.y).toBeCloseTo(initialQuat.y, 6);
    expect(camera.quaternion.z).toBeCloseTo(initialQuat.z, 6);
    expect(camera.quaternion.w).toBeCloseTo(initialQuat.w, 6);

    // 2. 視線方向向量 (target - position) 方向必須保持平行不變
    const dir = new THREE.Vector3().subVectors(controller.target, camera.position).normalize();
    expect(dir.x).toBeCloseTo(0, 5);
    expect(dir.y).toBeCloseTo(0, 5);
    expect(dir.z).toBeCloseTo(-1, 5);

    // 3. 距離必須縮小 (Zoom In)
    const newDist = camera.position.distanceTo(controller.target);
    expect(newDist).toBeLessThan(initialDist);

    // 4. 相機與 target 均向游標偏向側平移
    expect(camera.position.x).toBeGreaterThan(0);
    expect(camera.position.y).toBeGreaterThan(0);
    expect(controller.target.x).toBeGreaterThan(0);
    expect(controller.target.y).toBeGreaterThan(0);
  });

  it('sets view orientations (TOP, FRONT, RIGHT, ISOMETRIC)', () => {
    controller.setOrientation('FRONT', false);
    expect(camera.position.z).toBeGreaterThan(0);
    expect(Math.abs(camera.position.x)).toBeLessThan(1e-4);

    controller.setOrientation('TOP', false);
    expect(camera.position.y).toBeGreaterThan(0);

    controller.setOrientation('RIGHT', false);
    expect(camera.position.x).toBeGreaterThan(0);
  });

  it('switches between Perspective and Orthographic projection preserving target and visual framing', () => {
    camera.position.set(0, 0, 100);
    controller.target.set(0, 0, 0);

    expect(controller.projectionMode).toBe('PERSPECTIVE');
    expect(controller.activeCamera).toBe(camera);

    // 切換為正交投影
    controller.setProjectionMode('ORTHOGRAPHIC');
    expect(controller.projectionMode).toBe('ORTHOGRAPHIC');
    expect(controller.activeCamera).toBe(controller.orthographicCamera);

    // 正交相機位置與姿態應與透視相機一致
    expect(controller.orthographicCamera.position.z).toBeCloseTo(100, 3);
    expect(controller.orthographicCamera.position.x).toBeCloseTo(0, 3);

    // 視野垂直可見高度應等於 2 * distance * tan(fov/2)
    const expectedVisibleHeight = 2 * 100 * Math.tan(((45 * Math.PI) / 180) / 2);
    const orthoHeight = controller.orthographicCamera.top - controller.orthographicCamera.bottom;
    expect(orthoHeight).toBeCloseTo(expectedVisibleHeight, 2);

    // 切換回透視投影
    controller.setProjectionMode('PERSPECTIVE');
    expect(controller.projectionMode).toBe('PERSPECTIVE');
    expect(controller.activeCamera).toBe(camera);
    expect(camera.position.z).toBeCloseTo(100, 1);

    // 驗證 toggleProjectionMode
    const mode1 = controller.toggleProjectionMode();
    expect(mode1).toBe('ORTHOGRAPHIC');
    const mode2 = controller.toggleProjectionMode();
    expect(mode2).toBe('PERSPECTIVE');
  });

  it('operates zoom, pan, and zoomToFit in orthographic mode', () => {
    controller.setProjectionMode('ORTHOGRAPHIC');

    const initialZoom = controller.orthographicCamera.zoom;
    controller.zoomToCursor(-100, new THREE.Vector2(0, 0));
    expect(controller.orthographicCamera.zoom).not.toBe(initialZoom);

    const initialTarget = controller.target.clone();
    controller.pan(20, -20);
    expect(controller.target.x).not.toBe(initialTarget.x);

    const box = new THREE.Box3(new THREE.Vector3(-15, -15, -15), new THREE.Vector3(15, 15, 15));
    controller.zoomToFit(box);
    expect(controller.orthographicCamera.zoom).toBe(1);
    expect(controller.orthographicCamera.top).toBeGreaterThan(15);
  });

  it('handles setNormalToPlane when startUp is anti-parallel with target Up without NaN (Anti-parallel singularity fix)', () => {
    // 設置相機 Up 向量為反向 (0, -1, 0)
    camera.up.set(0, -1, 0);
    camera.position.set(0, 0, 100);
    controller.target.set(0, 0, 0);

    const plane = {
      id: 'plane-test',
      name: '測試平面',
      origin: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 0, z: 1 },
      xDir: { x: 1, y: 0, z: 0 },
      yDir: { x: 0, y: 1, z: 0 }, // 目標 Up 為 (0, 1, 0)，與 startUp (0, -1, 0) 點積為 -1 (< -0.999)
    };

    // 執行對準平面 (不帶動畫直接跳轉以檢驗最終姿態)
    controller.setNormalToPlane(plane, false);

    expect(Number.isNaN(camera.position.x)).toBe(false);
    expect(Number.isNaN(camera.position.y)).toBe(false);
    expect(Number.isNaN(camera.position.z)).toBe(false);
    expect(Number.isNaN(camera.up.x)).toBe(false);
    expect(Number.isNaN(camera.up.y)).toBe(false);
    expect(Number.isNaN(camera.up.z)).toBe(false);

    expect(camera.up.length()).toBeCloseTo(1, 5);
    expect(camera.up.y).toBeCloseTo(1, 4);

    // 驗證正交相機模式下的 setNormalToPlane
    controller.setProjectionMode('ORTHOGRAPHIC');
    controller.orthographicCamera.up.set(0, -1, 0);
    controller.setNormalToPlane(plane, false);

    expect(Number.isNaN(controller.orthographicCamera.position.x)).toBe(false);
    expect(Number.isNaN(controller.orthographicCamera.up.y)).toBe(false);
    expect(controller.orthographicCamera.up.y).toBeCloseTo(1, 4);
  });

  it('dynamically sets surface orbit pivot and rotates without centrifugal fling (Task 3.21)', () => {
    // 相機初始於 (0, 0, 100)，面向原點 (0, 0, 0)
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    controller.target.set(0, 0, 0);

    // 模擬 MMB 命中實體表面 (50, 50, 50) 處的錨點
    const surfaceAnchor = new THREE.Vector3(50, 50, 50);
    controller.setOrbitPivot(surfaceAnchor);

    // 1. target 立即更新至該錨點，相機世界位置嚴格保持不突跳
    expect(controller.target.x).toBe(50);
    expect(controller.target.y).toBe(50);
    expect(controller.target.z).toBe(50);
    expect(camera.position.x).toBe(0);
    expect(camera.position.y).toBe(0);
    expect(camera.position.z).toBe(100);

    // 2. Pivot 指示器應處於顯示狀態並位於 (50, 50, 50)
    expect(controller.pivotIndicator.visible).toBe(true);
    expect(controller.pivotIndicator.position.x).toBe(50);
    expect(controller.pivotIndicator.position.y).toBe(50);
    expect(controller.pivotIndicator.position.z).toBe(50);

    // 計算初始相機至錨點距離
    const initialDist = camera.position.distanceTo(surfaceAnchor);

    // 3. 拖曳中鍵旋轉 (deltaX = 40, deltaY = -30)
    controller.orbit(40, -30);

    // 驗證旋轉半徑完全圍繞 (50, 50, 50)，距離嚴格守恆，消除離心甩動
    const newDist = camera.position.distanceTo(controller.target);
    expect(newDist).toBeCloseTo(initialDist, 4);

    // 4. 釋放中鍵隱藏指示器
    controller.hideOrbitPivotIndicator();
    expect(controller.pivotIndicator.visible).toBe(false);

    // 5. 點擊空白處重設支點
    controller.setBoundingBoxProvider(() => new THREE.Box3(new THREE.Vector3(-10, -10, -10), new THREE.Vector3(10, 10, 10)));
    controller.resetOrbitPivot();
    expect(controller.target.x).toBeCloseTo(0, 4);
    expect(controller.target.y).toBeCloseTo(0, 4);
    expect(controller.target.z).toBeCloseTo(0, 4);
  });

  it('un-locks pole singularity (Elevation / Top & Bottom view without gimbal lock or NaN) (Task 3.21)', () => {
    // 切換至正頂視圖 (TOP View)
    controller.setOrientation('TOP', false);
    expect(camera.position.y).toBeGreaterThan(0);
    expect(Math.abs(camera.position.x)).toBeLessThan(1e-4);
    expect(Math.abs(camera.position.z)).toBeLessThan(1e-4);

    // 從頂視角越過極點旋轉
    controller.orbit(30, 80);

    expect(Number.isNaN(camera.position.x)).toBe(false);
    expect(Number.isNaN(camera.position.y)).toBe(false);
    expect(Number.isNaN(camera.position.z)).toBe(false);
    expect(Number.isNaN(camera.up.x)).toBe(false);
    expect(Number.isNaN(camera.up.y)).toBe(false);
    expect(Number.isNaN(camera.up.z)).toBe(false);

    expect(camera.up.length()).toBeCloseTo(1, 4);

    // 連續 360 度大角度翻滾 (Pitch & Yaw 複合連續 10 次旋轉)
    for (let i = 0; i < 10; i++) {
      controller.orbit(50, 50);
      expect(Number.isNaN(camera.position.x)).toBe(false);
      expect(Number.isNaN(camera.up.y)).toBe(false);
      expect(camera.up.length()).toBeCloseTo(1, 4);
    }
  });

  it('orbits horizontally on screen when dragging left/right in TOP view without Z-axis roll lock (Top Plane)', () => {
    // 正頂視圖 (上基準面)
    controller.setOrientation('TOP', false);
    const initialDist = camera.position.distanceTo(controller.target);
    expect(camera.position.y).toBeGreaterThan(0);
    expect(Math.abs(camera.position.x)).toBeLessThan(1e-4);
    expect(Math.abs(camera.position.z)).toBeLessThan(1e-4);

    // 水平拖曳滑鼠 (deltaX = 50, deltaY = 0)
    controller.orbit(50, 0);

    // 相機應繞視圖上軸 (0, 0, -1) 水平旋轉，position.x 必須有水平側向位移 (呈現 3D 水平旋轉，而非原地滾轉 Z 軸)
    expect(Math.abs(camera.position.x)).toBeGreaterThan(1);
    expect(camera.position.distanceTo(controller.target)).toBeCloseTo(initialDist, 3);
  });

  it('performs 1:1 pixel-accurate pan in both perspective and orthographic projections (Task 3.21)', () => {
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    controller.target.set(0, 0, 0);

    const initialPos = camera.position.clone();
    const initialTgt = controller.target.clone();

    // 透視模式平移
    controller.pan(50, -30);
    const pDeltaX = controller.target.x - initialTgt.x;
    const pDeltaY = controller.target.y - initialTgt.y;
    expect(pDeltaX).not.toBe(0);
    expect(pDeltaY).not.toBe(0);
    // 相機與 target 嚴格同調平移
    expect(camera.position.x - initialPos.x).toBeCloseTo(pDeltaX, 5);
    expect(camera.position.y - initialPos.y).toBeCloseTo(pDeltaY, 5);

    // 正交模式平移
    controller.setProjectionMode('ORTHOGRAPHIC');
    const orthoPos = controller.orthographicCamera.position.clone();
    const orthoTgt = controller.target.clone();
    controller.pan(50, -30);
    const oDeltaX = controller.target.x - orthoTgt.x;
    const oDeltaY = controller.target.y - orthoTgt.y;
    expect(oDeltaX).not.toBe(0);
    expect(oDeltaY).not.toBe(0);
    expect(controller.orthographicCamera.position.x - orthoPos.x).toBeCloseTo(oDeltaX, 5);
    expect(controller.orthographicCamera.position.y - orthoPos.y).toBeCloseTo(oDeltaY, 5);
  });

  it('properly disposes pivot indicator geometries and materials upon controller disposal (Task 3.21)', () => {
    const scene = new THREE.Scene();
    const testController = new ViewportController(camera, domElement, { scene });
    expect(testController.pivotIndicator.parent).toBe(scene);

    const sphereMesh = testController.pivotIndicator.children[0] as THREE.Mesh;
    const geomDispose = vi.spyOn(sphereMesh.geometry, 'dispose');
    const matDispose = vi.spyOn(sphereMesh.material as THREE.Material, 'dispose');

    testController.dispose();

    expect(geomDispose).toHaveBeenCalled();
    expect(matDispose).toHaveBeenCalled();
    expect(testController.pivotIndicator.parent).toBeNull();
  });
});

describe('CoordinateGizmo', () => {
  it('initializes and handles click events on axes', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(50, 50, 50);

    const onAxisClick = vi.fn();
    const gizmo = new CoordinateGizmo(camera, { onAxisClick });

    expect(gizmo.size).toBe(96);
    gizmo.updateOrientation(new THREE.Vector3(0, 0, 0));

    // 測試非 Gizmo 區域點擊不觸發
    const rect = { left: 0, top: 0, right: 800, bottom: 600 } as DOMRect;
    const handled = gizmo.handleClick(500, 500, rect);
    expect(handled).toBe(false);
    expect(onAxisClick).not.toHaveBeenCalled();

    gizmo.dispose();
  });
});

describe('SelectionRaycaster', () => {
  it('hits face mesh and resolves subIndex from faceIdMap', () => {
    const scene = new THREE.Scene();
    const raycaster = new SelectionRaycaster(scene);

    const payload = createDummyPayload('box-feature');
    const group = createModelMeshGroup(payload);
    scene.add(group);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(0, 0, 50);
    camera.lookAt(0, 0, 0);

    // 射線穿過原點 (NDC 0, 0)
    const hit = raycaster.castRay(new THREE.Vector2(0, 0), camera, [group], 'FACE');

    expect(hit).not.toBeNull();
    if (hit) {
      expect(hit.target.type).toBe('FACE');
      expect(hit.target.id).toBe('box-feature:Face:0');
      expect(hit.target.subIndex).toBe(0);
    }

    raycaster.clearHighlight();
    raycaster.dispose();
    disposeModelGroup(group);
  });
});

describe('ViewportController reduced-motion & animation cancellation (Wave 3A)', () => {
  it('snaps synchronously when prefers-reduced-motion: reduce matches', () => {
    const win = globalThis as unknown as {
      window?: {
        matchMedia?: (query: string) => { matches: boolean };
        addEventListener?: typeof addEventListener;
        removeEventListener?: typeof removeEventListener;
      };
      requestAnimationFrame?: (cb: FrameRequestCallback) => number;
    };
    const prevWindow = win.window;
    const prevRaf = win.requestAnimationFrame;
    const rafSpy = vi.fn(() => 1);
    const mockMatchMedia = vi.fn((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
    }));

    win.window = {
      ...(prevWindow ?? {}),
      matchMedia: mockMatchMedia,
      addEventListener: prevWindow?.addEventListener ?? vi.fn(),
      removeEventListener: prevWindow?.removeEventListener ?? vi.fn(),
    };
    win.requestAnimationFrame = rafSpy;

    try {
      const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
      camera.position.set(0, 0, 100);
      camera.lookAt(0, 0, 0);
      const domElement = {
        clientWidth: 500,
        clientHeight: 500,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 500 } as DOMRect),
      } as unknown as HTMLElement;
      const controller = new ViewportController(camera, domElement);

      controller.setOrientation('TOP', true);
      expect(controller.isAnimating).toBe(false);
      expect(camera.position.y).toBeGreaterThan(50);
      expect(Math.abs(camera.position.z)).toBeLessThan(1e-4);
      expect(rafSpy).not.toHaveBeenCalled();

      const rightPlane = {
        id: 'plane-right',
        name: 'Right Plane',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 },
        xDir: { x: 0, y: 0, z: -1 },
        yDir: { x: 0, y: 1, z: 0 },
      };
      controller.setNormalToPlane(rightPlane, true);
      expect(controller.isAnimating).toBe(false);
      expect(camera.position.x).toBeGreaterThan(50);
      expect(camera.up.y).toBeCloseTo(1, 4);
      expect(rafSpy).not.toHaveBeenCalled();
    } finally {
      win.window = prevWindow;
      win.requestAnimationFrame = prevRaf;
    }
  });

  it('cancels an in-flight orientation animation when zoomToFit is called', () => {
    const win = globalThis as unknown as {
      window?: {
        matchMedia?: (query: string) => { matches: boolean };
        addEventListener?: typeof addEventListener;
        removeEventListener?: typeof removeEventListener;
      };
      requestAnimationFrame?: (cb: FrameRequestCallback) => number;
    };
    const prevWindow = win.window;
    const prevRaf = win.requestAnimationFrame;
    const queuedFrames: FrameRequestCallback[] = [];

    win.window = {
      ...(prevWindow ?? {}),
      matchMedia: vi.fn(() => ({ matches: false })),
      addEventListener: prevWindow?.addEventListener ?? vi.fn(),
      removeEventListener: prevWindow?.removeEventListener ?? vi.fn(),
    };
    win.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      queuedFrames.push(cb);
      return queuedFrames.length;
    });

    try {
      const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
      camera.position.set(0, 0, 100);
      const domElement = {
        clientWidth: 500,
        clientHeight: 500,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 500 } as DOMRect),
      } as unknown as HTMLElement;
      const controller = new ViewportController(camera, domElement);

      controller.setOrientation('TOP', true);
      expect(controller.isAnimating).toBe(true);
      expect(queuedFrames.length).toBe(1);

      const box = new THREE.Box3(new THREE.Vector3(-20, -20, -20), new THREE.Vector3(20, 20, 20));
      controller.zoomToFit(box);
      expect(controller.isAnimating).toBe(false);
      const fittedPos = camera.position.clone();

      // Running the stale frame callback must not overwrite zoomToFit result
      queuedFrames[0](performance.now() + 100);
      expect(camera.position.distanceTo(fittedPos)).toBeLessThan(1e-6);
      expect(controller.isAnimating).toBe(false);
    } finally {
      win.window = prevWindow;
      win.requestAnimationFrame = prevRaf;
    }
  });

  it('computeSceneBoundingBox ignores hidden ancestor groups and helper overlays, falling back to datum planes', () => {
    const testScene = new THREE.Scene();

    // Hidden parent containing a visible child mesh (simulates TransformDraggerGizmo_Root)
    const gizmoRoot = new THREE.Group();
    gizmoRoot.name = 'TransformDraggerGizmo_Root';
    gizmoRoot.visible = false;
    const gizmoChildGeo = new THREE.BoxGeometry(20, 20, 20);
    const gizmoChildMat = new THREE.MeshBasicMaterial();
    const gizmoChild = new THREE.Mesh(gizmoChildGeo, gizmoChildMat);
    gizmoChild.visible = true;
    gizmoRoot.add(gizmoChild);
    testScene.add(gizmoRoot);

    // Visible preview mesh group should be excluded
    const previewGroup = new THREE.Group();
    previewGroup.name = 'previewMeshGroup';
    const previewGeo = new THREE.BoxGeometry(5, 5, 5);
    const previewMat = new THREE.MeshBasicMaterial();
    const previewMesh = new THREE.Mesh(previewGeo, previewMat);
    previewGroup.add(previewMesh);
    testScene.add(previewGroup);

    // Visible helper mesh (selection highlight) should be excluded
    const helperGeo = new THREE.BoxGeometry(10, 10, 10);
    const helperMat = new THREE.MeshBasicMaterial();
    const helperMesh = new THREE.Mesh(helperGeo, helperMat);
    helperMesh.userData = { isHelper: true };
    testScene.add(helperMesh);

    // Generic hidden parent with visible child mesh should also be excluded
    const hiddenParent = new THREE.Group();
    hiddenParent.visible = false;
    const hiddenChildGeo = new THREE.BoxGeometry(40, 40, 40);
    const hiddenChildMat = new THREE.MeshBasicMaterial();
    const hiddenChild = new THREE.Mesh(hiddenChildGeo, hiddenChildMat);
    hiddenChild.visible = true;
    hiddenParent.add(hiddenChild);
    testScene.add(hiddenParent);

    // Fallback datum plane (100x100)
    const datumGeo = new THREE.PlaneGeometry(100, 100);
    const datumMat = new THREE.MeshBasicMaterial();
    const datumMesh = new THREE.Mesh(datumGeo, datumMat);
    datumMesh.userData = { isDatumPlaneFace: true };
    testScene.add(datumMesh);

    try {
      const fallbackBox = computeSceneBoundingBox(testScene);
      expect(fallbackBox).not.toBeNull();
      const fallbackSize = new THREE.Vector3();
      fallbackBox!.getSize(fallbackSize);
      expect(fallbackSize.x).toBeCloseTo(100, 4);
      expect(fallbackSize.y).toBeCloseTo(100, 4);

      // Adding a real visible solid should ignore helpers and return only the solid bounds
      const solidGeo = new THREE.BoxGeometry(60, 40, 20);
      solidGeo.translate(0, 20, 0);
      const solidMat = new THREE.MeshBasicMaterial();
      const solidMesh = new THREE.Mesh(solidGeo, solidMat);
      testScene.add(solidMesh);
      try {
        const solidBox = computeSceneBoundingBox(testScene);
        expect(solidBox).not.toBeNull();
        expect(solidBox!.min.y).toBeCloseTo(0, 4);
        expect(solidBox!.max.y).toBeCloseTo(40, 4);
        expect(solidBox!.max.x).toBeCloseTo(30, 4);
      } finally {
        testScene.remove(solidMesh);
        solidGeo.dispose();
        solidMat.dispose();
      }
    } finally {
      gizmoChildGeo.dispose();
      gizmoChildMat.dispose();
      previewGeo.dispose();
      previewMat.dispose();
      helperGeo.dispose();
      helperMat.dispose();
      hiddenChildGeo.dispose();
      hiddenChildMat.dispose();
      datumGeo.dispose();
      datumMat.dispose();
    }
  });

  it('setNormalToPlane resets orthographic zoom to 1 and frames asymmetric solid around plane origin', () => {
    const testScene = new THREE.Scene();
    const tallGeo = new THREE.BoxGeometry(40, 134, 40);
    tallGeo.translate(0, 67, 0); // Y in [0, 134]
    const tallMat = new THREE.MeshBasicMaterial();
    const tallMesh = new THREE.Mesh(tallGeo, tallMat);
    testScene.add(tallMesh);

    const orthoCam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 10000);
    orthoCam.position.set(0, 0, 50);
    const domElement = {
      clientWidth: 1280,
      clientHeight: 720,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 } as DOMRect),
    } as unknown as HTMLElement;
    const ctrl = new ViewportController(orthoCam, domElement, { scene: testScene });

    try {
      ctrl.setProjectionMode('ORTHOGRAPHIC');
      ctrl.orthographicCamera.zoom = 3.5;
      ctrl.orthographicCamera.updateProjectionMatrix();

      const frontPlane = {
        id: 'plane-front',
        name: 'Front Plane',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };

      ctrl.setNormalToPlane(frontPlane, false);

      expect(ctrl.orthographicCamera.zoom).toBe(1);
      expect(ctrl.orthographicCamera.top).toBeGreaterThanOrEqual(134 * 1.35 - 1e-4);
      expect(ctrl.orthographicCamera.bottom).toBeLessThanOrEqual(-134 * 1.35 + 1e-4);
    } finally {
      ctrl.dispose();
      tallGeo.dispose();
      tallMat.dispose();
    }
  });
});
