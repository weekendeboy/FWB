/**
 * SolidWorks 標準滑鼠導覽視角控制器 (ViewportController)
 * File: FreeWebCad/src/viewport/ViewportController.ts
 *
 * 嚴格遵守 SolidWorks 經典操控習慣：
 * 1. 中鍵拖曳 (MMB drag)：繞中心目標旋轉 (Orbit)
 * 2. Ctrl + 中鍵拖曳 (Ctrl + MMB drag) 或 Shift + 中鍵：平移 (Pan)
 * 3. 滾輪滑動 (Scroll Wheel)：對準滑鼠游標三維方向縮放 (Zoom to cursor)
 * 4. F 鍵：整頁最適大小 (Zoom to Fit)
 * 5. 標準視向切換 (Top, Bottom, Front, Back, Left, Right, Isometric, Normal To)
 */

import * as THREE from 'three';
import { ViewOrientation } from '../types/viewport';
import {
  SketchPlaneDefinition,
  computeNormalToCamera,
  getSketchPlaneFromId,
} from '../utils/sketchPlaneMath';
import { useSketchStore } from '../store/useSketchStore';
import { useCadStore } from '../store/useCadStore';
import { useUIStore } from '../store/useUIStore';
import { useAssemblyStore } from '../store/useAssemblyStore';
import {
  MATE_TOUCH_DRAG_THRESHOLD_PX,
  TOUCH_DRAG_THRESHOLD_PX,
  TOUCH_NAV_COOLDOWN_MS,
  computeTwoFingerGesture,
  type ScreenPoint,
} from './interaction/touchGestureState';
import {
  computeFitFrustum,
  distanceToNormalizedZoom,
  normalizedZoomToDistance,
  orthoZoomToNormalized,
  normalizedToOrthoZoom,
} from './interaction/touchNavMath';
import { computeSceneBoundingBox } from './utils/viewportBoundingBox';

export type CameraProjectionMode = 'PERSPECTIVE' | 'ORTHOGRAPHIC';

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export interface ViewportControllerOptions {
  orbitSpeed?: number;
  panSpeed?: number;
  zoomSpeed?: number;
  minDistance?: number;
  maxDistance?: number;
  invertZoom?: boolean;
  scene?: THREE.Scene;
}

export class ViewportController {
  public camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  public perspectiveCamera: THREE.PerspectiveCamera;
  public orthographicCamera: THREE.OrthographicCamera;
  public projectionMode: CameraProjectionMode = 'PERSPECTIVE';

  public domElement: HTMLElement;
  public target: THREE.Vector3 = new THREE.Vector3(0, 0, 0);

  public isOrbiting = false;
  public isPanning = false;
  public isInteractionLocked = false;
  public isTouchNavigating = false;
  public lastTouchNavigationEndMs = 0;
  private lastMouseX = 0;
  private lastMouseY = 0;

  // 多點觸控指標追蹤（選項 A：單指旋轉 >=10px、雙指縮放平移、嚴禁三指手勢）
  private activeTouchPointers: Map<number, ScreenPoint> = new Map();
  private touchPointerGen: Map<number, number> = new Map();
  private touchPointerSeq = 0;
  private touchCleanupTimers: Set<ReturnType<typeof setTimeout>> = new Set();
  private touchStartPos: ScreenPoint | null = null;
  private isSingleTouchOrbitActive = false;
  private isTwoFingerActive = false;

  public orbitSpeed: number;
  public panSpeed: number;
  public zoomSpeed: number;
  public minDistance: number;
  public maxDistance: number;
  public invertZoom: boolean;

  public pivotIndicator: THREE.Group;
  private scene?: THREE.Scene;

  private onUpdateCallback?: () => void;
  private zoomListeners: Set<(normalizedZoom: number) => void> = new Set();
  private boundingBoxProvider: (() => THREE.Box3 | null) | null = null;
  private animationToken = 0;
  private _isAnimating = false;

  public get isAnimating(): boolean {
    return this._isAnimating;
  }

  constructor(
    camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
    domElement: HTMLElement,
    options: ViewportControllerOptions = {}
  ) {
    this.domElement = domElement;

    const width = domElement.clientWidth || 800;
    const height = domElement.clientHeight || 600;
    const aspect = width / Math.max(height, 1);

    if (camera instanceof THREE.PerspectiveCamera) {
      this.perspectiveCamera = camera;
      this.orthographicCamera = new THREE.OrthographicCamera(
        -100 * aspect,
        100 * aspect,
        100,
        -100,
        0.1,
        10000
      );
      this.orthographicCamera.position.copy(camera.position);
      this.orthographicCamera.quaternion.copy(camera.quaternion);
      this.orthographicCamera.up.copy(camera.up);
      this.camera = camera;
      this.projectionMode = 'PERSPECTIVE';
    } else {
      this.orthographicCamera = camera;
      this.perspectiveCamera = new THREE.PerspectiveCamera(45, aspect, 0.1, 10000);
      this.perspectiveCamera.position.copy(camera.position);
      this.perspectiveCamera.quaternion.copy(camera.quaternion);
      this.perspectiveCamera.up.copy(camera.up);
      this.camera = camera;
      this.projectionMode = 'ORTHOGRAPHIC';
    }

    this.orbitSpeed = options.orbitSpeed ?? 0.005;
    this.panSpeed = options.panSpeed ?? 0.002;
    this.zoomSpeed = options.zoomSpeed ?? 0.0015;
    this.minDistance = options.minDistance ?? 0.1;
    this.maxDistance = options.maxDistance ?? 5000;
    this.invertZoom = options.invertZoom ?? true;

    this.pivotIndicator = this.createPivotIndicator();
    if (options.scene) {
      this.setScene(options.scene);
    }

    this.initEventListeners();
  }

  public get activeCamera(): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    return this.camera;
  }

  public syncCameras(): void {
    if (this.camera === this.perspectiveCamera) {
      this.orthographicCamera.position.copy(this.perspectiveCamera.position);
      this.orthographicCamera.quaternion.copy(this.perspectiveCamera.quaternion);
      this.orthographicCamera.up.copy(this.perspectiveCamera.up);
    } else {
      this.perspectiveCamera.position.copy(this.orthographicCamera.position);
      this.perspectiveCamera.quaternion.copy(this.orthographicCamera.quaternion);
      this.perspectiveCamera.up.copy(this.orthographicCamera.up);
    }
  }

  /**
   * 切換透視 / 正交投影模式並保留目前 target 與視覺大小
   */
  public setProjectionMode(mode: CameraProjectionMode): void {
    if (this.projectionMode === mode) return;

    const width = this.domElement.clientWidth || 800;
    const height = this.domElement.clientHeight || 600;
    const aspect = width / Math.max(height, 1);

    if (mode === 'ORTHOGRAPHIC') {
      const distance = Math.max(this.perspectiveCamera.position.distanceTo(this.target), 1);
      const fovRad = (this.perspectiveCamera.fov * Math.PI) / 180;
      const visibleHeight = 2 * distance * Math.tan(fovRad / 2);
      const visibleWidth = visibleHeight * aspect;

      this.orthographicCamera.left = -visibleWidth / 2;
      this.orthographicCamera.right = visibleWidth / 2;
      this.orthographicCamera.top = visibleHeight / 2;
      this.orthographicCamera.bottom = -visibleHeight / 2;
      this.orthographicCamera.zoom = 1;
      this.orthographicCamera.position.copy(this.perspectiveCamera.position);
      this.orthographicCamera.quaternion.copy(this.perspectiveCamera.quaternion);
      this.orthographicCamera.up.copy(this.perspectiveCamera.up);
      this.orthographicCamera.updateProjectionMatrix();

      this.camera = this.orthographicCamera;
      this.projectionMode = 'ORTHOGRAPHIC';
    } else {
      const visibleHeight =
        (this.orthographicCamera.top - this.orthographicCamera.bottom) /
        Math.max(this.orthographicCamera.zoom, 1e-4);
      const fovRad = (this.perspectiveCamera.fov * Math.PI) / 180;
      const newDistance = visibleHeight / 2 / Math.tan(fovRad / 2);

      const dir = new THREE.Vector3().subVectors(this.orthographicCamera.position, this.target);
      if (dir.lengthSq() < 1e-4) {
        dir.set(1, 1, 1);
      }
      dir.normalize();

      this.perspectiveCamera.position.copy(this.target).addScaledVector(dir, newDistance);
      this.perspectiveCamera.quaternion.copy(this.orthographicCamera.quaternion);
      this.perspectiveCamera.up.copy(this.orthographicCamera.up);
      this.perspectiveCamera.lookAt(this.target);
      this.perspectiveCamera.updateProjectionMatrix();

      this.camera = this.perspectiveCamera;
      this.projectionMode = 'PERSPECTIVE';
    }

    this.notifyUpdate();
  }

  public toggleProjectionMode(): CameraProjectionMode {
    const next = this.projectionMode === 'PERSPECTIVE' ? 'ORTHOGRAPHIC' : 'PERSPECTIVE';
    this.setProjectionMode(next);
    return next;
  }

  public setOnUpdate(cb: () => void): void {
    this.onUpdateCallback = cb;
  }

  public getActiveTouchCount(): number {
    return this.activeTouchPointers.size;
  }

  public isRecentlyTouchNavigating(
    nowMs = performance.now(),
    cooldownMs = TOUCH_NAV_COOLDOWN_MS
  ): boolean {
    if (this.isTouchNavigating) return true;
    return (
      this.lastTouchNavigationEndMs > 0 &&
      nowMs - this.lastTouchNavigationEndMs >= 0 &&
      nowMs - this.lastTouchNavigationEndMs <= cooldownMs
    );
  }

  public setInteractionLocked(locked: boolean): void {
    this.isInteractionLocked = locked;
    if (locked) {
      this.isOrbiting = false;
      this.isPanning = false;
      this.activeTouchPointers.clear();
      this.touchStartPos = null;
      this.isSingleTouchOrbitActive = false;
      this.isTwoFingerActive = false;
      this.isTouchNavigating = false;
      this.hideOrbitPivotIndicator();
    }
  }

  private notifyUpdate(): void {
    this.onUpdateCallback?.();
    if (this.zoomListeners.size > 0) {
      const norm = this.getNormalizedZoom();
      this.zoomListeners.forEach((cb) => cb(norm));
    }
  }

  /**
   * 訂閱視角縮放比例變化 (0..1 對數正規化)，供獨立縮放滑桿即時同步
   */
  public subscribeZoomChange(listener: (normalizedZoom: number) => void): () => void {
    this.zoomListeners.add(listener);
    return () => {
      this.zoomListeners.delete(listener);
    };
  }

  /**
   * 依球座標增量旋轉視角 (供虛擬旋轉搖桿呼叫，自動夾限避免極點萬向鎖)
   */
  public orbitByDelta(dAzimuthRad: number, dPolarRad: number): void {
    this.animationToken += 1;
    this._isAnimating = false;
    const offset = new THREE.Vector3().subVectors(this.perspectiveCamera.position, this.target);
    if (offset.lengthSq() < 1e-6) {
      offset.set(1, 1, 1);
    }
    const spherical = new THREE.Spherical().setFromVector3(offset);
    spherical.theta += dAzimuthRad;
    spherical.phi = THREE.MathUtils.clamp(spherical.phi + dPolarRad, 0.08, Math.PI - 0.08);
    offset.setFromSpherical(spherical);
    this.perspectiveCamera.position.copy(this.target).add(offset);
    this.perspectiveCamera.up.set(0, 1, 0);
    this.perspectiveCamera.lookAt(this.target);
    this.perspectiveCamera.updateMatrixWorld();
    this.syncCameras();
    this.notifyUpdate();
  }

  /**
   * 取得目前相機相對於目標點的方位角／極角 (角度制，供搖桿即時顯示)
   */
  public getOrbitAnglesDeg(): { azimuth: number; polar: number } {
    const offset = new THREE.Vector3().subVectors(this.perspectiveCamera.position, this.target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    return {
      azimuth: Math.round(THREE.MathUtils.radToDeg(spherical.theta)),
      polar: Math.round(THREE.MathUtils.radToDeg(spherical.phi)),
    };
  }

  /**
   * 取得對數正規化縮放值 (0 = 最遠縮小, 1 = 最近放大)
   */
  public getNormalizedZoom(): number {
    if (this.projectionMode === 'ORTHOGRAPHIC') {
      return orthoZoomToNormalized(this.orthographicCamera.zoom, 0.1, 12);
    }
    const distance = this.perspectiveCamera.position.distanceTo(this.target);
    return distanceToNormalizedZoom(distance, this.minDistance, this.maxDistance);
  }

  /**
   * 設定對數正規化縮放值 (0 = 最遠縮小, 1 = 最近放大)，不改變相機旋轉方向
   */
  public setNormalizedZoom(t: number): void {
    this.animationToken += 1;
    this._isAnimating = false;
    if (this.projectionMode === 'ORTHOGRAPHIC') {
      this.orthographicCamera.zoom = normalizedToOrthoZoom(t, 0.1, 12);
      this.orthographicCamera.updateProjectionMatrix();
    } else {
      const nextDist = normalizedZoomToDistance(t, this.minDistance, this.maxDistance);
      const dir = new THREE.Vector3().subVectors(this.perspectiveCamera.position, this.target);
      if (dir.lengthSq() < 1e-6) {
        dir.set(1, 1, 1);
      }
      dir.normalize();
      this.perspectiveCamera.position.copy(this.target).addScaledVector(dir, nextDist);
      this.perspectiveCamera.updateMatrixWorld();
    }
    this.syncCameras();
    this.notifyUpdate();
  }

  /**
   * 重置視角為標準等角並執行最適大小 (供搖桿雙擊使用)
   */
  public resetViewOrientation(): void {
    this.setOrientation('ISOMETRIC', false);
    this.zoomToFit();
  }

  private clearTouchCleanupTimers(): void {
    this.touchCleanupTimers.forEach((timerId) => clearTimeout(timerId));
    this.touchCleanupTimers.clear();
  }

  private onWindowBlur = (): void => {
    this.clearTouchCleanupTimers();
    this.activeTouchPointers.clear();
    this.touchPointerGen.clear();
    this.touchStartPos = null;
    this.isSingleTouchOrbitActive = false;
    this.isTwoFingerActive = false;
    this.isTouchNavigating = false;
  };

  // Capture 階段兜底清理：子層浮動面板若呼叫 stopPropagation() 阻止氣泡至 window，
  // 透過 macrotask (setTimeout 0) 在同一次事件派發完成後再回收殘留 pointerId，
  // 不影響 React onPointerUp 同步讀取 getActiveTouchCount()，同時徹底杜絕 pointerId 洩漏。
  private onPointerEndCapture = (e: PointerEvent): void => {
    if (e.pointerType !== 'touch') return;
    const pid = e.pointerId;
    const capturedGen = this.touchPointerGen.get(pid);
    if (capturedGen === undefined) return;
    const timerId = setTimeout(() => {
      this.touchCleanupTimers.delete(timerId);
      if (this.touchPointerGen.get(pid) !== capturedGen) return;
      this.endTouchPointer(pid);
    }, 0);
    this.touchCleanupTimers.add(timerId);
  };

  private initEventListeners(): void {
    this.domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerCancel);
    window.addEventListener('pointerup', this.onPointerEndCapture, true);
    window.addEventListener('pointercancel', this.onPointerEndCapture, true);
    window.addEventListener('blur', this.onWindowBlur);
    this.domElement.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', this.onKeyDown);
  }

  public dispose(): void {
    this.domElement.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerCancel);
    window.removeEventListener('pointerup', this.onPointerEndCapture, true);
    window.removeEventListener('pointercancel', this.onPointerEndCapture, true);
    window.removeEventListener('blur', this.onWindowBlur);
    this.domElement.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('keydown', this.onKeyDown);
    this.clearTouchCleanupTimers();
    this.activeTouchPointers.clear();
    this.touchPointerGen.clear();
    this.touchStartPos = null;
    this.isSingleTouchOrbitActive = false;
    this.isTwoFingerActive = false;
    this.isTouchNavigating = false;

    if (this.scene && this.pivotIndicator.parent === this.scene) {
      this.scene.remove(this.pivotIndicator);
    }
    this.pivotIndicator.traverse((child) => {
      if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else if (child.material) {
          child.material.dispose();
        }
      }
    });
  }

  /**
   * 建立微型 Three.js 旋轉中心指示標誌 (SolidWorks 經典天藍色中心點與微型三軸)
   */
  private createPivotIndicator(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'PivotIndicator';
    group.renderOrder = 9999;

    // 1. 中心點球體 (天藍色半透明)
    const sphereGeom = new THREE.SphereGeometry(1.2, 16, 16);
    const sphereMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8, // sky-400
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    const sphere = new THREE.Mesh(sphereGeom, sphereMat);
    sphere.renderOrder = 9999;
    group.add(sphere);

    // 2. 三軸微型指示線段 (X: 紅, Y: 綠, Z: 藍)
    const axisLength = 6;
    const createAxis = (dir: THREE.Vector3, color: number) => {
      const geom = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        dir.clone().multiplyScalar(axisLength),
      ]);
      const mat = new THREE.LineBasicMaterial({
        color,
        linewidth: 2,
        depthTest: false,
        transparent: true,
        opacity: 0.9,
      });
      const line = new THREE.Line(geom, mat);
      line.renderOrder = 9999;
      return line;
    };

    group.add(createAxis(new THREE.Vector3(1, 0, 0), 0xef4444)); // X-Red
    group.add(createAxis(new THREE.Vector3(0, 1, 0), 0x22c55e)); // Y-Green
    group.add(createAxis(new THREE.Vector3(0, 0, 1), 0x3b82f6)); // Z-Blue

    group.visible = false;
    return group;
  }

  /**
   * 將旋轉指示標誌掛載至指定 Three.js 場景
   */
  public setScene(scene: THREE.Scene): void {
    if (this.scene && this.pivotIndicator.parent === this.scene) {
      this.scene.remove(this.pivotIndicator);
    }
    this.scene = scene;
    this.scene.add(this.pivotIndicator);
  }

  /**
   * 更新旋轉中心指示標誌之螢幕視覺大小，確保縮放時保持像素尺寸清晰可辨
   */
  public updatePivotIndicatorScale(): void {
    if (!this.pivotIndicator.visible) return;
    const dist = this.camera.position.distanceTo(this.pivotIndicator.position);
    let scale = 1;
    const clientH = Math.max(this.domElement.clientHeight || 600, 1);
    if (this.camera instanceof THREE.PerspectiveCamera) {
      const fovRad = (this.camera.fov * Math.PI) / 180;
      scale = ((dist * Math.tan(fovRad / 2) * 2) / clientH) * 4;
    } else {
      const ortho = this.orthographicCamera;
      const h = (ortho.top - ortho.bottom) / Math.max(ortho.zoom, 1e-4);
      scale = (h / clientH) * 4;
    }
    this.pivotIndicator.scale.setScalar(Math.max(scale, 0.05));
  }

  /**
   * 顯示旋轉中心指示標誌於指定 3D 空間錨點
   */
  public showOrbitPivotIndicator(point: THREE.Vector3): void {
    this.pivotIndicator.position.copy(point);
    this.pivotIndicator.visible = true;
    this.updatePivotIndicatorScale();
    this.notifyUpdate();
  }

  /**
   * 隱藏旋轉中心指示標誌
   */
  public hideOrbitPivotIndicator(): void {
    this.pivotIndicator.visible = false;
    this.notifyUpdate();
  }

  /**
   * 設定動態旋轉支點 (SolidWorks 中鍵點擊表面錨點)
   */
  public setOrbitPivot(point: THREE.Vector3 | null): void {
    if (point) {
      this.camera.position.distanceTo(point);
      this.target.copy(point);
      this.showOrbitPivotIndicator(point);
    } else {
      this.resetOrbitPivot();
    }
  }

  /**
   * 重設旋轉支點至全場景模型包圍盒中心
   */
  public resetOrbitPivot(): void {
    const box = this.boundingBoxProvider ? this.boundingBoxProvider() : null;
    if (box && !box.isEmpty()) {
      box.getCenter(this.target);
    }
    this.hideOrbitPivotIndicator();
  }

  /**
   * 執行雙指平移＋對準中點 Pinch 縮放（供觸控事件與單元測試共用）
   */
  public applyTwoFingerGesture(
    prevP1: ScreenPoint,
    prevP2: ScreenPoint,
    currP1: ScreenPoint,
    currP2: ScreenPoint
  ): boolean {
    const gesture = computeTwoFingerGesture(prevP1, prevP2, currP1, currP2);
    if (!gesture.isValid) {
      return false;
    }

    if (gesture.panDelta.dx !== 0 || gesture.panDelta.dy !== 0) {
      this.pan(gesture.panDelta.dx, gesture.panDelta.dy);
    }

    const clampedScale = THREE.MathUtils.clamp(gesture.pinchScale, 0.1, 10);
    if (Math.abs(clampedScale - 1) > 1e-4 && this.zoomSpeed > 0) {
      const rect = this.domElement.getBoundingClientRect();
      const width = rect.width > 0 ? rect.width : this.domElement.clientWidth || 800;
      const height = rect.height > 0 ? rect.height : this.domElement.clientHeight || 600;
      const left = rect.width > 0 ? rect.left : 0;
      const top = rect.height > 0 ? rect.top : 0;
      const midpointNDC = new THREE.Vector2(
        ((gesture.midpoint.x - left) / width) * 2 - 1,
        -((gesture.midpoint.y - top) / height) * 2 + 1
      );
      const deltaY = -Math.log(clampedScale) / this.zoomSpeed;
      this.zoomToCursor(deltaY, midpointNDC);
    }

    this.notifyUpdate();
    return true;
  }

  private endTouchPointer(pointerId: number): void {
    this.touchPointerGen.delete(pointerId);
    if (!this.activeTouchPointers.has(pointerId)) return;
    this.activeTouchPointers.delete(pointerId);

    const remaining = this.activeTouchPointers.size;
    if (remaining < 2) {
      this.isTwoFingerActive = false;
    }

    if (remaining === 0) {
      if (this.isTouchNavigating) {
        this.lastTouchNavigationEndMs = performance.now();
      }
      this.isTouchNavigating = false;
      this.isSingleTouchOrbitActive = false;
      this.isOrbiting = false;
      this.isPanning = false;
      this.touchStartPos = null;
      this.hideOrbitPivotIndicator();
    } else if (remaining === 1) {
      // 雙指降為單指時不立即重啟單指旋轉，避免抬手瞬間抖動或誤觸選取
      this.touchStartPos = null;
      this.isSingleTouchOrbitActive = false;
      this.isOrbiting = false;
      this.isPanning = false;
      if (this.isTouchNavigating) {
        this.lastTouchNavigationEndMs = performance.now();
      }
    }
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (this.isInteractionLocked) return;

    // 觸控筆永遠讓位給精準選取／框選／Gizmo 拖曳
    if (e.pointerType === 'pen') {
      return;
    }

    // 選項 A 多點觸控追蹤（僅 touch；草圖模式保留雙指縮放／平移，單指旋轉由 onPointerMove 擋除）
    if (e.pointerType === 'touch') {
      this.touchPointerSeq += 1;
      this.touchPointerGen.set(e.pointerId, this.touchPointerSeq);
      this.activeTouchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const count = this.activeTouchPointers.size;

      if (count === 1) {
        this.touchStartPos = { x: e.clientX, y: e.clientY };
        this.isSingleTouchOrbitActive = false;
        this.isTwoFingerActive = false;
      } else if (count === 2) {
        this.isTwoFingerActive = true;
        this.isTouchNavigating = true;
        this.isSingleTouchOrbitActive = false;
        this.isOrbiting = false;
        this.isPanning = false;
      } else {
        // 3 指以上停止導覽計算，避免衝突平板系統手勢
        this.isTwoFingerActive = false;
        this.isSingleTouchOrbitActive = false;
        this.isOrbiting = false;
        this.isPanning = false;
      }
      return;
    }

    // 僅中鍵 (button === 1) 啟動視角旋轉或平移
    if (e.button === 1) {
      e.preventDefault();
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;

      if (e.ctrlKey || e.shiftKey) {
        this.isPanning = true;
      } else {
        this.isOrbiting = true;
      }
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.isInteractionLocked) return;

    if (e.pointerType === 'touch') {
      const prev = this.activeTouchPointers.get(e.pointerId);
      if (!prev) return;

      const curr: ScreenPoint = { x: e.clientX, y: e.clientY };
      const count = this.activeTouchPointers.size;

      if (count >= 3) {
        this.activeTouchPointers.set(e.pointerId, curr);
        return;
      }

      if (count === 2) {
        let otherPos: ScreenPoint | null = null;
        for (const [id, pt] of this.activeTouchPointers.entries()) {
          if (id !== e.pointerId) {
            otherPos = pt;
            break;
          }
        }
        this.activeTouchPointers.set(e.pointerId, curr);
        if (otherPos) {
          this.isTwoFingerActive = true;
          this.isTouchNavigating = true;
          this.applyTwoFingerGesture(prev, otherPos, curr, otherPos);
        }
        return;
      }

      // 單指觸控：僅在非草圖模式且非框選模式下，移動 >= 10px 啟動 Orbit
      this.activeTouchPointers.set(e.pointerId, curr);
      if (this.isTwoFingerActive || this.isTouchNavigating && !this.isSingleTouchOrbitActive) {
        return;
      }
      const uiForOrbit = useUIStore.getState();
      if (useSketchStore.getState().isSketching || uiForOrbit.isBoxSelectMode) {
        return;
      }
      if (!this.isSingleTouchOrbitActive) {
        if (!this.touchStartPos) return;
        const asmForOrbit = useAssemblyStore.getState();
        const isSingleFacePicking =
          uiForOrbit.isWaitingForSketchPlane ||
          uiForOrbit.activeDialog === 'MEASURE' ||
          (asmForOrbit.isAssemblyMode &&
            (uiForOrbit.activePropertyManager?.data?.assemblyPanel === 'MATE' ||
              asmForOrbit.rebindMateContext !== null));
        const orbitThreshold = isSingleFacePicking
          ? MATE_TOUCH_DRAG_THRESHOLD_PX
          : TOUCH_DRAG_THRESHOLD_PX;
        const dist = Math.hypot(curr.x - this.touchStartPos.x, curr.y - this.touchStartPos.y);
        if (dist < orbitThreshold) {
          return;
        }
        this.isSingleTouchOrbitActive = true;
        this.isOrbiting = true;
        this.isTouchNavigating = true;
      }

      this.orbit(curr.x - prev.x, curr.y - prev.y);
      this.notifyUpdate();
      return;
    }

    if (!this.isOrbiting && !this.isPanning) return;

    const deltaX = e.clientX - this.lastMouseX;
    const deltaY = e.clientY - this.lastMouseY;
    this.lastMouseX = e.clientX;
    this.lastMouseY = e.clientY;

    if (this.isOrbiting) {
      this.orbit(deltaX, deltaY);
    } else if (this.isPanning) {
      this.pan(deltaX, deltaY);
    }

    this.notifyUpdate();
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.endTouchPointer(e.pointerId);
      return;
    }
    if (e.button === 1) {
      this.isOrbiting = false;
      this.isPanning = false;
      this.hideOrbitPivotIndicator();
    }
  };

  private onPointerCancel = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.endTouchPointer(e.pointerId);
      return;
    }
    if (this.isOrbiting || this.isPanning) {
      this.isOrbiting = false;
      this.isPanning = false;
      this.hideOrbitPivotIndicator();
    }
  };

  private onWheel = (e: WheelEvent): void => {
    if (this.isInteractionLocked) {
      e.preventDefault();
      return;
    }
    e.preventDefault();

    const rect = this.domElement.getBoundingClientRect();
    const mouseNDC = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );

    const delta = this.invertZoom ? -e.deltaY : e.deltaY;
    this.zoomToCursor(delta, mouseNDC);
    this.notifyUpdate();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return;

    // Ctrl + 8: 正視於 (Normal To)
    if ((e.ctrlKey || e.metaKey) && (e.key === '8' || e.code === 'Digit8' || e.code === 'Numpad8')) {
      e.preventDefault();
      this.setOrientation('NORMAL_TO', true);
      return;
    }

    // F 鍵：最適大小 (Zoom to Fit)
    if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      this.zoomToFit();
      this.notifyUpdate();
    }
  };

  /**
   * 繞目標點軌道旋轉 (SolidWorks 經典視角旋轉，四元數姿態解鎖)
   * 視角空間 Trackball 算法：
   * 1. 垂直旋轉 (Pitch)：繞相機局部水平軸 right 旋轉，上下拖曳永遠對應視圖俯仰
   * 2. 水平旋轉 (Yaw)：繞相機當前上軸 up 旋轉，左右拖曳永遠對應視圖偏航，各基準面旋轉手感 100% 一致
   */
  public orbit(deltaX: number, deltaY: number): void {
    // 依據相機螢幕座標系提取 Right 與 Up 軸
    this.camera.updateMatrixWorld();
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    this.camera.matrixWorld.extractBasis(right, up, new THREE.Vector3());

    // 1. 垂直旋轉 (Pitch)：繞相機局部水平軸 right 旋轉
    const pitchAngle = -deltaY * this.orbitSpeed;
    const qPitch = new THREE.Quaternion().setFromAxisAngle(right.normalize(), pitchAngle);

    // 2. 水平旋轉 (Yaw)：繞相機局部上軸 up 旋轉 (視角空間偏航，消除在上/下基準面滾轉 Z 軸之異常)
    const yawAngle = -deltaX * this.orbitSpeed;
    const qYaw = new THREE.Quaternion().setFromAxisAngle(up.normalize(), yawAngle);

    // 組合旋轉四元數
    const qRot = new THREE.Quaternion().multiplyQuaternions(qYaw, qPitch);

    // 更新相機位置與朝向
    const offset = new THREE.Vector3().subVectors(this.camera.position, this.target);
    offset.applyQuaternion(qRot);
    this.camera.position.copy(this.target).add(offset);
    this.camera.up.applyQuaternion(qRot).normalize();
    this.camera.lookAt(this.target);
    this.syncCameras();

    if (this.pivotIndicator.visible) {
      this.updatePivotIndicatorScale();
    }
  }

  /**
   * 依據相機螢幕座標系平移視圖 (Pan)，與滑鼠螢幕位移 1:1 精確同步
   */
  public pan(deltaX: number, deltaY: number): void {
    this.camera.updateMatrixWorld();
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    this.camera.matrixWorld.extractBasis(right, up, new THREE.Vector3());

    let factor: number;
    const clientH = Math.max(this.domElement.clientHeight || 600, 1);
    if (this.projectionMode === 'ORTHOGRAPHIC') {
      const h =
        (this.orthographicCamera.top - this.orthographicCamera.bottom) /
        Math.max(this.orthographicCamera.zoom, 1e-4);
      factor = h / clientH;
    } else {
      const dist = this.camera.position.distanceTo(this.target);
      const fovRad = (this.perspectiveCamera.fov * Math.PI) / 180;
      factor = (2 * dist * Math.tan(fovRad / 2)) / clientH;
    }

    const moveVector = new THREE.Vector3()
      .addScaledVector(right, -deltaX * factor)
      .addScaledVector(up, deltaY * factor);

    this.camera.position.add(moveVector);
    this.target.add(moveVector);
    this.syncCameras();

    if (this.pivotIndicator.visible) {
      this.updatePivotIndicatorScale();
    }
  }

  /**
   * 對準滑鼠游標縮放 (Zoom to Cursor)
   * 嚴格遵守 CAD 規範：縮放為純平移運動，相機朝向姿態 (Quaternion) 必須保持不變，嚴禁改變視角或造成座標旋轉！
   */
  public zoomToCursor(deltaY: number, mouseNDC: THREE.Vector2): void {
    const zoomFactor = Math.exp(deltaY * this.zoomSpeed);

    if (this.projectionMode === 'ORTHOGRAPHIC') {
      const oldZoom = this.orthographicCamera.zoom;
      const newZoom = THREE.MathUtils.clamp(
        oldZoom / zoomFactor,
        0.001,
        1000
      );
      this.orthographicCamera.zoom = newZoom;
      this.orthographicCamera.updateProjectionMatrix();

      // 在正交投影下，為了對準游標縮放，亦需平移相機與 target
      const aspect =
        (this.domElement.clientWidth || 800) /
        Math.max(this.domElement.clientHeight || 600, 1);
      const hOld =
        (this.orthographicCamera.top - this.orthographicCamera.bottom) / oldZoom;
      const wOld = hOld * aspect;
      const hNew =
        (this.orthographicCamera.top - this.orthographicCamera.bottom) / newZoom;
      const wNew = hNew * aspect;

      const right = new THREE.Vector3();
      const up = new THREE.Vector3();
      this.orthographicCamera.matrixWorld.extractBasis(right, up, new THREE.Vector3());

      const shiftX = mouseNDC.x * (wOld - wNew) * 0.5;
      const shiftY = mouseNDC.y * (hOld - hNew) * 0.5;

      const move = new THREE.Vector3()
        .addScaledVector(right, shiftX)
        .addScaledVector(up, shiftY);

      this.orthographicCamera.position.add(move);
      this.target.add(move);
      this.syncCameras();
      if (this.pivotIndicator.visible) {
        this.updatePivotIndicatorScale();
      }
      this.notifyUpdate();
      return;
    }

    // 透視投影 (PERSPECTIVE)
    const camToTarget = new THREE.Vector3().subVectors(this.target, this.perspectiveCamera.position);
    const currentDist = camToTarget.length();
    if (currentDist < 1e-4) return;

    const viewDir = camToTarget.clone().divideScalar(currentDist); // 光軸單位向量 (指向 target)

    // 透過 Raycaster 取得通過滑鼠游標的射線方向
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(mouseNDC, this.perspectiveCamera);
    const rayDir = raycaster.ray.direction;

    // 計算射線與垂直於光軸且通過 target 之平面的交點 (游標在焦平面的三維錨點)
    const denom = rayDir.dot(viewDir);
    if (Math.abs(denom) < 1e-6) return;

    const t = currentDist / denom;
    const cursorWorld = raycaster.ray.origin.clone().addScaledVector(rayDir, t);

    // 計算縮放後新距離與比例
    const newDist = THREE.MathUtils.clamp(
      currentDist * zoomFactor,
      this.minDistance,
      this.maxDistance
    );
    const ratio = newDist / currentDist;

    // 核心幾何推導：相機與 target 同步依照 cursorWorld 錨點進行純平移縮放
    // 向量 (target' - pos') 嚴格等於 ratio * (target - pos)，方向完全一致
    // 嚴禁呼叫 camera.lookAt()！相機旋轉姿態 (Quaternion) 100% 保持鎖定，徹底杜絕旋轉！
    const newPos = cursorWorld
      .clone()
      .sub(
        cursorWorld
          .clone()
          .sub(this.perspectiveCamera.position)
          .multiplyScalar(ratio)
      );
    const newTarget = cursorWorld
      .clone()
      .sub(
        cursorWorld
          .clone()
          .sub(this.target)
          .multiplyScalar(ratio)
      );

    this.perspectiveCamera.position.copy(newPos);
    this.target.copy(newTarget);
    this.perspectiveCamera.updateMatrixWorld();
    this.syncCameras();
    if (this.pivotIndicator.visible) {
      this.updatePivotIndicatorScale();
    }
    this.notifyUpdate();
  }

  /**
   * 設定動態包圍盒提供器 (供 F 鍵最適縮放即時取得草圖圖元或 3D 實體模型範圍)
   */
  public setBoundingBoxProvider(provider: (() => THREE.Box3 | null) | null): void {
    this.boundingBoxProvider = provider;
  }

  /**
   * 聚焦至指定目標或全場景之最適大小 (Zoom to Fit - F)
   */
  public zoomToFit(box?: THREE.Box3): void {
    this.animationToken += 1;
    this._isAnimating = false;
    const providedBox = !box && this.boundingBoxProvider ? this.boundingBoxProvider() : null;
    const targetBox = box || providedBox || new THREE.Box3(
      new THREE.Vector3(-25, -25, -25),
      new THREE.Vector3(25, 25, 25)
    );

    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    targetBox.getCenter(center);
    targetBox.getSize(size);

    const maxDim = Math.max(size.x, size.y, size.z, 20);
    this.target.copy(center);

    // 保持相機當前朝向的角度，調整距離
    const dir = new THREE.Vector3().subVectors(this.camera.position, this.target);
    if (dir.lengthSq() < 1e-4) {
      dir.set(1, 1, 1);
    }
    dir.normalize();

    const aspect =
      (this.domElement.clientWidth || 800) /
      Math.max(this.domElement.clientHeight || 600, 1);
    const vFovRad = (this.perspectiveCamera.fov * Math.PI) / 180;
    const frustum = computeFitFrustum({
      sizeX: size.x,
      sizeY: size.y,
      sizeZ: size.z,
      aspect,
      vFovRad,
      margin: 1.3,
      perspectiveMargin: 1.5,
    });

    if (this.projectionMode === 'ORTHOGRAPHIC') {
      const w = frustum.orthoWidth;
      const h = frustum.orthoHeight;

      this.orthographicCamera.left = -w / 2;
      this.orthographicCamera.right = w / 2;
      this.orthographicCamera.top = h / 2;
      this.orthographicCamera.bottom = -h / 2;
      this.orthographicCamera.zoom = 1;
      this.orthographicCamera.position.copy(this.target).addScaledVector(dir, maxDim * 2);
      this.orthographicCamera.lookAt(this.target);
      this.orthographicCamera.updateProjectionMatrix();
    } else {
      const cameraDistance = THREE.MathUtils.clamp(
        frustum.perspectiveDistance,
        this.minDistance,
        this.maxDistance
      );

      this.perspectiveCamera.position.copy(this.target).addScaledVector(dir, cameraDistance);
      this.perspectiveCamera.lookAt(this.target);
      this.perspectiveCamera.updateProjectionMatrix();
    }

    this.syncCameras();
    this.notifyUpdate();
  }

  /**
   * 切換 SolidWorks 常用視角方位
   */
  public setOrientation(
    orientation: ViewOrientation,
    animate = true,
    plane?: SketchPlaneDefinition
  ): void {
    const offset = new THREE.Vector3().subVectors(this.camera.position, this.target);
    const distance = Math.max(offset.length(), 50);

    const newOffset = new THREE.Vector3();

    switch (orientation) {
      case 'FRONT':
        newOffset.set(0, 0, distance);
        this.camera.up.set(0, 1, 0);
        break;
      case 'BACK':
        newOffset.set(0, 0, -distance);
        this.camera.up.set(0, 1, 0);
        break;
      case 'TOP':
        newOffset.set(0, distance, 0);
        this.camera.up.set(0, 0, -1);
        break;
      case 'BOTTOM':
        newOffset.set(0, -distance, 0);
        this.camera.up.set(0, 0, 1);
        break;
      case 'LEFT':
        newOffset.set(-distance, 0, 0);
        this.camera.up.set(0, 1, 0);
        break;
      case 'RIGHT':
        newOffset.set(distance, 0, 0);
        this.camera.up.set(0, 1, 0);
        break;
      case 'ISOMETRIC':
      default:
        newOffset.set(distance * 0.577, distance * 0.577, distance * 0.577);
        this.camera.up.set(0, 1, 0);
        break;
      case 'NORMAL_TO': {
        const sketchState = useSketchStore.getState();
        const targetPlane =
          plane ??
          sketchState.plane ??
          getSketchPlaneFromId(
            sketchState.supportPlaneId,
            useCadStore.getState().document,
            sketchState.plane
          );
        this.setNormalToPlane(targetPlane, animate);
        return;
      }
    }

    const token = ++this.animationToken;
    if (!animate || prefersReducedMotion()) {
      this._isAnimating = false;
      this.camera.position.copy(this.target).add(newOffset);
      this.camera.lookAt(this.target);
      this.syncCameras();
      this.notifyUpdate();
      return;
    }

    // 平滑插值過渡
    this._isAnimating = true;
    const startPos = this.camera.position.clone();
    const endPos = this.target.clone().add(newOffset);
    const startTime = performance.now();
    const duration = 250; // 250ms 平滑過渡

    const animateStep = () => {
      if (token !== this.animationToken) return;
      const now = performance.now();
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / duration, 1);

      // Ease-out cubic
      const ease = 1 - Math.pow(1 - progress, 3);
      this.camera.position.lerpVectors(startPos, endPos, ease);
      this.camera.lookAt(this.target);
      this.syncCameras();
      this.notifyUpdate();

      if (progress < 1) {
        requestAnimationFrame(animateStep);
      } else {
        this._isAnimating = false;
      }
    };

    requestAnimationFrame(animateStep);
  }

  /**
   * 正視於指定草圖基準面 (Normal To Plane)
   * 相機正對平面法向，並對齊草圖 Y 軸朝上
   */
  public setNormalToPlane(plane: SketchPlaneDefinition, animate = true): void {
    const currentPos = {
      x: this.camera.position.x,
      y: this.camera.position.y,
      z: this.camera.position.z,
    };
    // 正視於草圖基準面時，注視焦點與旋轉支點精確錨定於該平面的幾何原點 plane.origin
    const aspect =
      (this.domElement.clientWidth || 800) /
      Math.max(this.domElement.clientHeight || 600, 1);
    const curDist = Math.hypot(
      currentPos.x - plane.origin.x,
      currentPos.y - plane.origin.y,
      currentPos.z - plane.origin.z
    );

    let requiredH = 0;
    const sketchState = useSketchStore.getState();
    if (sketchState.isSketching && Object.keys(sketchState.entities).length === 0) {
      requiredH = Math.max(requiredH, 120);
    }

    if (this.scene) {
      const sceneBox = computeSceneBoundingBox(this.scene);
      if (sceneBox && !sceneBox.isEmpty()) {
        const xs = [sceneBox.min.x, sceneBox.max.x];
        const ys = [sceneBox.min.y, sceneBox.max.y];
        const zs = [sceneBox.min.z, sceneBox.max.z];
        let maxAbsU = 0;
        let maxAbsV = 0;
        for (const cx of xs) {
          for (const cy of ys) {
            for (const cz of zs) {
              const dx = cx - plane.origin.x;
              const dy = cy - plane.origin.y;
              const dz = cz - plane.origin.z;
              const u = dx * plane.xDir.x + dy * plane.xDir.y + dz * plane.xDir.z;
              const v = dx * plane.yDir.x + dy * plane.yDir.y + dz * plane.yDir.z;
              if (Math.abs(u) > maxAbsU) maxAbsU = Math.abs(u);
              if (Math.abs(v) > maxAbsV) maxAbsV = Math.abs(v);
            }
          }
        }
        const safeAspect = Math.max(0.25, aspect);
        const boxReqH = Math.max(2 * maxAbsV * 1.35, (2 * maxAbsU * 1.35) / safeAspect);
        requiredH = Math.max(requiredH, boxReqH);
      }
    }

    const preferredDistance =
      requiredH > 0
        ? Math.max(Math.min(Math.max(curDist, 20), 3000), requiredH / 0.8)
        : undefined;
    const normalCam = computeNormalToCamera(plane, currentPos, plane.origin, preferredDistance);

    const targetVec = new THREE.Vector3(normalCam.target.x, normalCam.target.y, normalCam.target.z);
    const posVec = new THREE.Vector3(normalCam.position.x, normalCam.position.y, normalCam.position.z);
    const upVec = new THREE.Vector3(normalCam.up.x, normalCam.up.y, normalCam.up.z).normalize();

    const updateOrthoFrustum = () => {
      if (this.projectionMode === 'ORTHOGRAPHIC' || this.camera instanceof THREE.OrthographicCamera) {
        const currentAspect =
          (this.domElement.clientWidth || 800) /
          Math.max(this.domElement.clientHeight || 600, 1);
        const distance = posVec.distanceTo(targetVec);
        const h = Math.max(distance * 0.8, 20);
        const w = h * currentAspect;
        this.orthographicCamera.left = -w / 2;
        this.orthographicCamera.right = w / 2;
        this.orthographicCamera.top = h / 2;
        this.orthographicCamera.bottom = -h / 2;
        this.orthographicCamera.zoom = 1;
        this.orthographicCamera.updateProjectionMatrix();
      }
    };

    const token = ++this.animationToken;
    if (!animate || prefersReducedMotion()) {
      this._isAnimating = false;
      this.target.copy(targetVec);
      this.camera.position.copy(posVec);
      this.camera.up.copy(upVec);
      this.camera.lookAt(this.target);
      updateOrthoFrustum();
      this.syncCameras();
      this.notifyUpdate();
      return;
    }

    this._isAnimating = true;
    const startPos = this.camera.position.clone();
    const startTarget = this.target.clone();
    const startUp = this.camera.up.clone().normalize();
    const startTime = performance.now();
    const duration = 250;

    // 檢查反向 Up 向量奇異點 (startUp 與 upVec 點積 < -0.999)
    const upDot = startUp.dot(upVec);
    const isAntiParallel = upDot < -0.999;
    const qStart = new THREE.Quaternion();
    const qEnd = new THREE.Quaternion();

    if (isAntiParallel) {
      // 挑選與視線方向正交之過渡旋轉軸
      const viewDir = new THREE.Vector3().subVectors(targetVec, posVec).normalize();
      let rotAxis = new THREE.Vector3().crossVectors(startUp, viewDir);
      if (rotAxis.lengthSq() < 1e-6) {
        rotAxis =
          Math.abs(startUp.x) < 0.9
            ? new THREE.Vector3(1, 0, 0).cross(startUp)
            : new THREE.Vector3(0, 1, 0).cross(startUp);
      }
      rotAxis.normalize();
      qEnd.setFromAxisAngle(rotAxis, Math.PI);
    }

    const animateStep = () => {
      if (token !== this.animationToken) return;
      const now = performance.now();
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / duration, 1);
      const ease = 1 - Math.pow(1 - progress, 3);

      this.camera.position.lerpVectors(startPos, posVec, ease);
      this.target.lerpVectors(startTarget, targetVec, ease);

      if (isAntiParallel) {
        const qCur = qStart.clone().slerp(qEnd, ease);
        this.camera.up.copy(startUp).applyQuaternion(qCur).normalize();
      } else {
        this.camera.up.lerpVectors(startUp, upVec, ease).normalize();
      }

      this.camera.lookAt(this.target);
      updateOrthoFrustum();
      this.syncCameras();
      this.notifyUpdate();

      if (progress < 1) {
        requestAnimationFrame(animateStep);
      } else {
        this._isAnimating = false;
      }
    };

    requestAnimationFrame(animateStep);
  }
}
