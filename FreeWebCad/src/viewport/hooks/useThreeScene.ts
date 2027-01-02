/**
 * Three.js WebGLRenderer 生命週期、場景燈光、相機與導覽控制器 Hook
 * File: FreeWebCad/src/viewport/hooks/useThreeScene.ts
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { ViewportController } from '../ViewportController';
import { ViewOrientation } from '../../types/viewport';
import type { HeadlessOrientationEventDetail } from '../../types/headlessBridge';
import { CoordinateGizmo } from '../CoordinateGizmo';
import { SelectionRaycaster } from '../SelectionRaycaster';
import { PreviewMeshRenderer } from '../PreviewMeshRenderer';
import { DatumPlaneRenderer } from '../DatumPlaneRenderer';
import { ModelMeshGroup, disposeModelGroup } from '../RenderPipeline';
import {
  getInitialLayoutModeOverride,
  readCurrentDeviceLayout,
} from '../../utils/deviceProfile';
import {
  TABLET_IDLE_RENDER_TIMEOUT_MS,
  detectSoftwareWebGLRenderer,
  isInEdgeSwipeGuardZone,
  resolveWebGLDevicePolicy,
} from '../webglTabletPolicy';

type TestBridgeWithContextState = NonNullable<Window['__test_bridge__']> & {
  isWebGLContextLost?: boolean;
};

export interface UseThreeSceneProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
}

export function useThreeScene({ containerRef, canvasRef }: UseThreeSceneProps) {
  const [cameraTick, setCameraTick] = useState(0);
  const [isWebGLContextLost, setIsWebGLContextLost] = useState(false);
  const [contextRestoreTick, setContextRestoreTick] = useState(0);

  // Three.js 實例參照
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controllerRef = useRef<ViewportController | null>(null);
  const gizmoRef = useRef<CoordinateGizmo | null>(null);
  const raycasterRef = useRef<SelectionRaycaster | null>(null);
  const previewRendererRef = useRef<PreviewMeshRenderer | null>(null);
  const datumPlaneRendererRef = useRef<DatumPlaneRenderer | null>(null);
  const modelGroupsRef = useRef<Map<string, ModelMeshGroup>>(new Map());
  const contextLostRef = useRef(false);
  const requestRenderRef = useRef<() => void>(() => {});

  const requestRender = useCallback(() => {
    requestRenderRef.current();
  }, []);

  // 初始化 Three.js 場景與渲染器
  useEffect(() => {
    if (!containerRef.current || !canvasRef.current) return;

    const container = containerRef.current;
    const canvas = canvasRef.current;
    const width = container.clientWidth || 800;
    const height = container.clientHeight || 600;
    const policy = resolveWebGLDevicePolicy(
      readCurrentDeviceLayout(getInitialLayoutModeOverride()),
      detectSoftwareWebGLRenderer()
    );
    let disposed = false;

    // 1. 建立 Scene
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0f172a); // slate-900
    sceneRef.current = scene;

    // 2. 建立 Camera (SolidWorks 經典 45 度等角起始視向)
    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 10000);
    camera.position.set(120, 100, 140);
    camera.lookAt(0, 0, 0);
    cameraRef.current = camera;

    // 3. 建立 WebGLRenderer (啟用 stencil 供多色動態剖面封口；桌機維持高畫質預設，平板啟用省電穩定政策)
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: policy.antialias,
      alpha: false,
      stencil: true,
      powerPreference: policy.powerPreference,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, policy.maxPixelRatio));
    renderer.setSize(width, height, false);
    renderer.shadowMap.enabled = policy.shadowMapEnabled;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.localClippingEnabled = true;
    rendererRef.current = renderer;

    // 4. SolidWorks 專業 CAD 光照管線
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.7);
    scene.add(ambientLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.0);
    keyLight.position.set(150, 200, 150);
    keyLight.castShadow = policy.shadowMapEnabled;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x94a3b8, 0.5);
    fillLight.position.set(-150, -100, -150);
    scene.add(fillLight);

    const topLight = new THREE.DirectionalLight(0xffffff, 0.4);
    topLight.position.set(0, 200, 0);
    scene.add(topLight);

    // 5. SolidWorks 參考工作格線與基準原點
    const gridHelper = new THREE.GridHelper(300, 30, 0x334155, 0x1e293b);
    gridHelper.position.y = -0.01;
    scene.add(gridHelper);

    // 6. 導覽控制器 (ViewportController)
    const controller = new ViewportController(camera, container, {
      orbitSpeed: 0.005,
      panSpeed: 0.0018,
      zoomSpeed: 0.0015,
      scene,
    });
    controllerRef.current = controller;

    // 7. 座標軸球指示器 (CoordinateGizmo)
    const gizmo = new CoordinateGizmo(camera, {
      size: 96,
      onAxisClick: (orientation) => {
        controller.setOrientation(orientation, true);
        wakeRender();
      },
    });
    gizmoRef.current = gizmo;

    // 8. 射線拾取器 (SelectionRaycaster)
    const raycaster = new SelectionRaycaster(scene);
    raycasterRef.current = raycaster;

    // 8.5 特徵即時預覽渲染器 (PreviewMeshRenderer)
    const previewRenderer = new PreviewMeshRenderer(scene);
    previewRendererRef.current = previewRenderer;

    // 8.6 基準面渲染與即時預覽管線 (DatumPlaneRenderer)
    const datumPlaneRenderer = new DatumPlaneRenderer(scene);
    datumPlaneRendererRef.current = datumPlaneRenderer;

    // 渲染循環控制（含分頁隱藏停幀、平板閒置降頻與 WebGL Context Lost 防護）
    let animationFrameId: number | null = null;
    let lastActivityMs = performance.now();
    contextLostRef.current = false;

    const stopRenderLoop = () => {
      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
    };

    const animate = () => {
      animationFrameId = null;
      if (disposed || contextLostRef.current || document.hidden) {
        return;
      }

      // 渲染主 CAD 場景 (使用目前活動相機：透視或正交)
      renderer.setViewport(0, 0, container.clientWidth, container.clientHeight);
      renderer.setScissorTest(false);
      renderer.render(scene, controller.activeCamera);

      // 於左下角同步渲染 CoordinateGizmo
      gizmo.updateOrientation(controller.target);
      gizmo.render(renderer);

      if (
        policy.enableIdleThrottling &&
        performance.now() - lastActivityMs >= TABLET_IDLE_RENDER_TIMEOUT_MS
      ) {
        return;
      }
      animationFrameId = requestAnimationFrame(animate);
    };

    const wakeRender = () => {
      lastActivityMs = performance.now();
      if (disposed || contextLostRef.current || document.hidden || animationFrameId !== null) {
        return;
      }
      animationFrameId = requestAnimationFrame(animate);
    };

    requestRenderRef.current = wakeRender;

    controller.setOnUpdate(() => {
      setCameraTick((t) => (t + 1) % 1000000);
      wakeRender();
    });

    const syncBridgeContextLost = (lost: boolean) => {
      if (typeof window !== 'undefined' && window.__test_bridge__) {
        (window.__test_bridge__ as TestBridgeWithContextState).isWebGLContextLost = lost;
      }
    };

    // 暴露測試橋樑給 E2E 硬斷言檢驗
    if (typeof window !== 'undefined' && window.__test_bridge__) {
      window.__test_bridge__.viewportController = controller;
      window.__test_bridge__.viewportScene = scene;
      window.__test_bridge__.datumPlaneRenderer = datumPlaneRenderer;
      window.__test_bridge__.modelGroups = modelGroupsRef.current;
      window.__test_bridge__.selectionRaycaster = raycaster;
      syncBridgeContextLost(false);
    }

    // 監聽 HeadsUpViewToolbar 與 window.fwcHeadless 標準視角方位切換事件
    const handleSetOrientationEvent = (ev: Event) => {
      const customEv = ev as CustomEvent<ViewOrientation | HeadlessOrientationEventDetail>;
      const detail = customEv.detail;
      if (!detail) return;
      if (typeof detail === 'string') {
        controller.setOrientation(detail, true);
        wakeRender();
        return;
      }
      if (typeof detail === 'object' && typeof detail.view === 'string') {
        controller.setOrientation(detail.view, detail.animate ?? true);
        if (detail.fitToView === true) {
          controller.zoomToFit();
        }
        wakeRender();
      }
    };
    window.addEventListener('fwc-set-orientation', handleSetOrientationEvent);

    const handleZoomStepEvent = (ev: Event) => {
      const customEv = ev as CustomEvent<{ direction?: 'IN' | 'OUT' }>;
      const dir = customEv.detail?.direction;
      if (dir !== 'IN' && dir !== 'OUT') return;
      controller.zoomToCursor(dir === 'IN' ? -180 : 180, new THREE.Vector2(0, 0));
      wakeRender();
    };
    window.addEventListener('fwc-zoom-step', handleZoomStepEvent);

    const handleZoomFitEvent = () => {
      controller.zoomToFit();
      wakeRender();
    };
    window.addEventListener('fwc-zoom-fit', handleZoomFitEvent);

    // 平板邊緣防側滑返回與防 iPadOS Apple Pencil Scribble 劫持畫布
    const handleTouchStart = (ev: TouchEvent) => {
      for (let i = 0; i < ev.touches.length; i++) {
        const touch = ev.touches[i];
        if (touch && isInEdgeSwipeGuardZone(touch.clientX, window.innerWidth)) {
          ev.preventDefault();
          break;
        }
      }
      wakeRender();
    };
    const handleTouchMove = (ev: TouchEvent) => {
      ev.preventDefault();
      wakeRender();
    };
    const handleInteractionWake = () => {
      wakeRender();
    };

    canvas.addEventListener('touchstart', handleTouchStart, { passive: false });
    canvas.addEventListener('touchmove', handleTouchMove, { passive: false });
    canvas.addEventListener('pointerdown', handleInteractionWake, { passive: true });
    canvas.addEventListener('pointermove', handleInteractionWake, { passive: true });
    canvas.addEventListener('pointerup', handleInteractionWake, { passive: true });
    canvas.addEventListener('wheel', handleInteractionWake, { passive: true });

    // 頁面可見度切換停幀與喚醒
    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopRenderLoop();
      } else {
        wakeRender();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // WebGL Context Lost / Restored 無縫恢復
    const handleContextLost = (ev: Event) => {
      ev.preventDefault();
      contextLostRef.current = true;
      stopRenderLoop();
      syncBridgeContextLost(true);
      setIsWebGLContextLost(true);
    };
    const handleContextRestored = () => {
      contextLostRef.current = false;
      const restoreWidth = container.clientWidth || 800;
      const restoreHeight = container.clientHeight || 600;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, policy.maxPixelRatio));
      renderer.setSize(restoreWidth, restoreHeight, false);
      renderer.localClippingEnabled = true;
      syncBridgeContextLost(false);
      setIsWebGLContextLost(false);
      setContextRestoreTick((n) => n + 1);
      wakeRender();
    };
    canvas.addEventListener('webglcontextlost', handleContextLost);
    canvas.addEventListener('webglcontextrestored', handleContextRestored);

    // 啟動首幀渲染循環
    if (!document.hidden) {
      animationFrameId = requestAnimationFrame(animate);
    }

    // 11. 自適應螢幕大小監控 (ResizeObserver；平板啟用防抖減少 WebKit VRAM 重配置)
    const applyResize = (newWidth: number, newHeight: number) => {
      if (disposed || contextLostRef.current || newWidth <= 0 || newHeight <= 0) return;
      const aspect = newWidth / newHeight;
      controller.perspectiveCamera.aspect = aspect;
      controller.perspectiveCamera.updateProjectionMatrix();

      const ortho = controller.orthographicCamera;
      const h = ortho.top - ortho.bottom;
      const w = h * aspect;
      ortho.left = -w / 2;
      ortho.right = w / 2;
      ortho.updateProjectionMatrix();

      renderer.setSize(newWidth, newHeight, false);
      wakeRender();
    };

    let resizeTimerId: ReturnType<typeof setTimeout> | null = null;
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width: newWidth, height: newHeight } = entry.contentRect;
        if (newWidth <= 0 || newHeight <= 0) continue;
        if (policy.resizeDebounceMs > 0) {
          if (resizeTimerId !== null) {
            clearTimeout(resizeTimerId);
          }
          resizeTimerId = setTimeout(() => {
            resizeTimerId = null;
            applyResize(newWidth, newHeight);
          }, policy.resizeDebounceMs);
        } else {
          applyResize(newWidth, newHeight);
        }
      }
    });
    resizeObserver.observe(container);

    // 清理資源（嚴禁於 unmount 主動呼叫 loseContext()，避免 StrictMode 毒化同一個 canvas）
    return () => {
      disposed = true;
      requestRenderRef.current = () => {};
      if (resizeTimerId !== null) {
        clearTimeout(resizeTimerId);
        resizeTimerId = null;
      }
      window.removeEventListener('fwc-set-orientation', handleSetOrientationEvent);
      window.removeEventListener('fwc-zoom-step', handleZoomStepEvent);
      window.removeEventListener('fwc-zoom-fit', handleZoomFitEvent);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      canvas.removeEventListener('touchstart', handleTouchStart);
      canvas.removeEventListener('touchmove', handleTouchMove);
      canvas.removeEventListener('pointerdown', handleInteractionWake);
      canvas.removeEventListener('pointermove', handleInteractionWake);
      canvas.removeEventListener('pointerup', handleInteractionWake);
      canvas.removeEventListener('wheel', handleInteractionWake);
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored);
      stopRenderLoop();
      resizeObserver.disconnect();
      controller.dispose();
      gizmo.dispose();
      raycaster.dispose();
      previewRenderer.dispose();
      previewRendererRef.current = null;
      datumPlaneRenderer.dispose();
      datumPlaneRendererRef.current = null;

      if (typeof window !== 'undefined' && window.__test_bridge__) {
        window.__test_bridge__.viewportController = null;
        window.__test_bridge__.viewportScene = null;
        window.__test_bridge__.datumPlaneRenderer = null;
        window.__test_bridge__.modelGroups = null;
        window.__test_bridge__.selectionRaycaster = null;
        syncBridgeContextLost(false);
      }

      // 清除全部模型
      modelGroupsRef.current.forEach((group) => {
        scene.remove(group);
        disposeModelGroup(group);
      });
      modelGroupsRef.current.clear();

      gridHelper.geometry.dispose();
      (gridHelper.material as THREE.Material).dispose();
      ambientLight.dispose();
      keyLight.dispose();
      fillLight.dispose();
      topLight.dispose();
      renderer.dispose();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    cameraTick,
    isWebGLContextLost,
    contextRestoreTick,
    requestRender,
    sceneRef,
    cameraRef,
    rendererRef,
    controllerRef,
    gizmoRef,
    raycasterRef,
    previewRendererRef,
    datumPlaneRendererRef,
    modelGroupsRef,
  };
}
