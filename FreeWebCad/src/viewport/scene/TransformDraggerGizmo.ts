/**
 * Three.js 3D 三軸互動變換拖曳手柄與幾何投影核心 (TransformDraggerGizmo)
 * File: FreeWebCad/src/viewport/scene/TransformDraggerGizmo.ts
 *
 * 對應 FreeCAD SoTransformDragger / Gizmo 與 SolidWorks 3D Triad 操控器：
 * 1. 純 Three.js 自繪幾何（零外部套件依賴）：
 *    - 三軸平移箭頭 (+X 紅 #ef4444 / +Y 綠 #22c55e / +Z 藍 #3b82f6) + 寬容度隱藏碰撞管
 *    - 三平面雙軸平移滑塊 (XY / YZ / XZ 半透明平面方塊)
 *    - 三軸旋轉圓環 (TorusGeometry 圓弧 + 角度刻度線 + 碰撞圓環)
 *    - 單軸方向拖曳手柄 (供 Pad / Pocket / DatumPlane OFFSET 使用)
 * 2. 固定螢幕像素自適應縮放 (updateScale)，確保無論鏡頭遠近始終保持 ~100px 可點大小。
 * 3. 精準射線對軸線最近參數投影、平面求交、有號旋轉夾角與工程步進吸附 (1/5/0.01mm, 5°/15°)。
 * 4. 嚴格實作 dispose()，100% 釋放所有 BufferGeometry 與 Material，杜絕 GPU 顯存洩漏。
 */

import * as THREE from 'three';
import type { Vector3D } from '../../types/math';

export {
  type GizmoHandleId,
  type GizmoMode,
  type DragModifiers,
  type TransformGizmoHUDState,
  type TransformGizmoDragUpdate,
  type TransformGizmoExternalState,
  type MoveBodyGizmoChangeEvent,
  type SingleAxisGizmoChangeEvent,
  getTransformGizmoExternalState,
  publishTransformGizmoState,
  subscribeTransformGizmoState,
  emitMoveBodyGizmoChange,
  subscribeMoveBodyGizmoChange,
  emitSingleAxisGizmoChange,
  subscribeSingleAxisGizmoChange,
  cleanZeroNumber,
  projectRayOntoAxis,
  intersectRayWithPlane,
  computeSignedAngleAroundAxis,
  snapLinearValue,
  snapAngleDegrees,
  computeGizmoAdaptiveScale,
} from './transformGizmoMath';
import {
  type GizmoHandleId,
  type GizmoMode,
  type DragModifiers,
  type TransformGizmoHUDState,
  type TransformGizmoDragUpdate,
  type HandleVisualRecord,
  type ActiveDragSession,
  COLOR_X,
  COLOR_Y,
  COLOR_Z,
  COLOR_SINGLE,
  HANDLE_COLORS,
  COLOR_ACTIVE,
  COLOR_ORIGIN,
  projectRayOntoAxis,
  intersectRayWithPlane,
  computeSignedAngleAroundAxis,
  snapLinearValue,
  snapAngleDegrees,
  computeGizmoAdaptiveScale,
} from './transformGizmoMath';
import {
  createAxisArrow,
  createPlanarSlider,
  createRotationArc,
} from './transformGizmoMeshBuilders';

export class TransformDraggerGizmo {
  private scene: THREE.Scene;
  private rootGroup: THREE.Group;
  private fullGroup: THREE.Group;
  private singleAxisGroup: THREE.Group;
  private singleAxisArrowGroup: THREE.Group;

  private mode: GizmoMode = 'HIDDEN';
  private raycaster = new THREE.Raycaster();
  private pickTargets: THREE.Object3D[] = [];
  private singlePickTargets: THREE.Object3D[] = [];
  private handleVisuals = new Map<GizmoHandleId, HandleVisualRecord>();

  private hoveredHandle: GizmoHandleId | null = null;
  private activeDrag: ActiveDragSession | null = null;
  private singleAxisLabel = 'Depth';
  private singleAxisBaseColor = COLOR_SINGLE;

  private hudState: TransformGizmoHUDState = {
    visible: false,
    text: '',
    screenX: 0,
    screenY: 0,
    color: '#facc15',
  };

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'TransformDraggerGizmo_Root';
    this.rootGroup.visible = false;
    this.rootGroup.renderOrder = 1000;

    this.fullGroup = new THREE.Group();
    this.fullGroup.name = 'TransformDraggerGizmo_Full6DOF';
    this.rootGroup.add(this.fullGroup);

    this.singleAxisGroup = new THREE.Group();
    this.singleAxisGroup.name = 'TransformDraggerGizmo_SingleAxis';
    this.singleAxisGroup.visible = false;
    this.rootGroup.add(this.singleAxisGroup);

    this.singleAxisArrowGroup = new THREE.Group();
    this.singleAxisGroup.add(this.singleAxisArrowGroup);

    this.buildFull6DOFGizmo();
    this.buildSingleAxisGizmo();

    this.scene.add(this.rootGroup);
  }

  public getMode(): GizmoMode {
    return this.mode;
  }

  public getRootGroup(): THREE.Group {
    return this.rootGroup;
  }

  public isDragging(): boolean {
    return this.activeDrag !== null;
  }

  public getHoveredHandle(): GizmoHandleId | null {
    return this.hoveredHandle;
  }

  public getHUDState(): TransformGizmoHUDState {
    return { ...this.hudState };
  }

  /**
   * 隱藏 Gizmo
   */
  public hide(): void {
    this.mode = 'HIDDEN';
    this.rootGroup.visible = false;
    this.fullGroup.visible = false;
    this.singleAxisGroup.visible = false;
    this.hoveredHandle = null;
    this.activeDrag = null;
    this.hudState.visible = false;
    this.refreshHandleColors();
  }

  /**
   * 顯示完整 6-DOF 三軸平移與旋轉 Gizmo
   */
  public setFull6DOFMode(origin: Vector3D, orientation?: THREE.Quaternion): void {
    this.mode = 'FULL_6DOF';
    this.rootGroup.visible = true;
    this.fullGroup.visible = true;
    this.singleAxisGroup.visible = false;
    this.rootGroup.position.set(origin.x, origin.y, origin.z);
    if (orientation) {
      this.rootGroup.quaternion.copy(orientation);
    } else {
      this.rootGroup.quaternion.identity();
    }
    this.rootGroup.updateMatrixWorld(true);
  }

  /**
   * 顯示單軸法向拖曳箭頭手柄 (Pad / Pocket / DatumPlane OFFSET)
   */
  public setSingleAxisMode(
    origin: Vector3D,
    direction: Vector3D,
    options?: { label?: string; color?: number }
  ): void {
    this.mode = 'SINGLE_AXIS';
    this.rootGroup.visible = true;
    this.fullGroup.visible = false;
    this.singleAxisGroup.visible = true;
    this.rootGroup.position.set(origin.x, origin.y, origin.z);
    this.rootGroup.quaternion.identity();

    const dir = new THREE.Vector3(direction.x, direction.y, direction.z);
    if (dir.lengthSq() < 1e-12) {
      dir.set(0, 0, 1);
    } else {
      dir.normalize();
    }

    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    this.singleAxisArrowGroup.quaternion.copy(q);

    if (options?.label) {
      this.singleAxisLabel = options.label;
    }
    if (options?.color !== undefined) {
      this.singleAxisBaseColor = options.color;
      const rec = this.handleVisuals.get('SINGLE');
      if (rec) {
        rec.baseColor = options.color;
        this.refreshHandleColors();
      }
    }

    this.rootGroup.updateMatrixWorld(true);
  }

  /**
   * 依目前攝影機與視埠高度即時更新螢幕固定像素尺寸 (~100px)
   */
  public updateScale(camera: THREE.Camera | null, viewportHeightPx = 600): number {
    if (!camera || !this.rootGroup.visible) return 1;
    const scale = computeGizmoAdaptiveScale(camera, this.rootGroup.position, viewportHeightPx, 100);
    this.rootGroup.scale.setScalar(scale);
    this.rootGroup.updateMatrixWorld(true);
    return scale;
  }

  private registerHandleMaterial(
    handleId: GizmoHandleId,
    baseColor: number,
    baseOpacity: number,
    mat: THREE.MeshBasicMaterial | THREE.LineBasicMaterial
  ): void {
    const existing = this.handleVisuals.get(handleId);
    if (existing) {
      existing.materials.push(mat);
    } else {
      this.handleVisuals.set(handleId, {
        handleId,
        baseColor,
        baseOpacity,
        materials: [mat],
      });
    }
  }

  private buildFull6DOFGizmo(): void {
    // 中心原點球
    const centerGeom = new THREE.SphereGeometry(0.065, 16, 12);
    const centerMat = new THREE.MeshBasicMaterial({
      color: COLOR_ORIGIN,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.95,
    });
    const centerMesh = new THREE.Mesh(centerGeom, centerMat);
    centerMesh.renderOrder = 1002;
    this.fullGroup.add(centerMesh);

    // 三軸平移箭頭
    this.fullGroup.add(
      createAxisArrow(this.registerHandleMaterial.bind(this), 'TX', new THREE.Vector3(1, 0, 0), COLOR_X, this.pickTargets)
    );
    this.fullGroup.add(
      createAxisArrow(this.registerHandleMaterial.bind(this), 'TY', new THREE.Vector3(0, 1, 0), COLOR_Y, this.pickTargets)
    );
    this.fullGroup.add(
      createAxisArrow(this.registerHandleMaterial.bind(this), 'TZ', new THREE.Vector3(0, 0, 1), COLOR_Z, this.pickTargets)
    );

    // 三平面雙軸滑塊
    this.fullGroup.add(createPlanarSlider(this.registerHandleMaterial.bind(this), this.pickTargets, 'PXY', COLOR_Z));
    this.fullGroup.add(createPlanarSlider(this.registerHandleMaterial.bind(this), this.pickTargets, 'PYZ', COLOR_X));
    this.fullGroup.add(createPlanarSlider(this.registerHandleMaterial.bind(this), this.pickTargets, 'PXZ', COLOR_Y));

    // 三軸旋轉圓弧環
    this.fullGroup.add(createRotationArc(this.registerHandleMaterial.bind(this), this.pickTargets, 'RX', COLOR_X));
    this.fullGroup.add(createRotationArc(this.registerHandleMaterial.bind(this), this.pickTargets, 'RY', COLOR_Y));
    this.fullGroup.add(createRotationArc(this.registerHandleMaterial.bind(this), this.pickTargets, 'RZ', COLOR_Z));
  }

  private buildSingleAxisGizmo(): void {
    const baseSphereGeom = new THREE.SphereGeometry(0.055, 14, 10);
    const baseSphereMat = new THREE.MeshBasicMaterial({
      color: COLOR_ORIGIN,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.9,
    });
    const baseSphere = new THREE.Mesh(baseSphereGeom, baseSphereMat);
    baseSphere.renderOrder = 1002;
    this.singleAxisArrowGroup.add(baseSphere);

    const arrow = createAxisArrow(this.registerHandleMaterial.bind(this), 
      'SINGLE',
      new THREE.Vector3(0, 1, 0),
      this.singleAxisBaseColor,
      this.singlePickTargets
    );
    this.singleAxisArrowGroup.add(arrow);
  }

  private refreshHandleColors(): void {
    const activeHandle = this.activeDrag?.handleId ?? this.hoveredHandle;
    for (const [id, rec] of this.handleVisuals.entries()) {
      const isHighlighted = activeHandle === id;
      for (const mat of rec.materials) {
        mat.color.setHex(isHighlighted ? COLOR_ACTIVE : rec.baseColor);
        if (mat instanceof THREE.MeshBasicMaterial) {
          mat.opacity = isHighlighted
            ? Math.min(1, rec.baseOpacity + 0.35)
            : rec.baseOpacity;
        }
      }
    }
  }

  /**
   * 執行 Gizmo 射線拾取 (於滑鼠懸停與按下時呼叫)
   */
  public pickHandle(
    mouseNDC: THREE.Vector2,
    camera: THREE.Camera
  ): { handleId: GizmoHandleId; point: THREE.Vector3 } | null {
    if (this.mode === 'HIDDEN' || !this.rootGroup.visible) {
      return null;
    }

    this.rootGroup.updateMatrixWorld(true);
    this.raycaster.setFromCamera(mouseNDC, camera);

    const targets = this.mode === 'FULL_6DOF' ? this.pickTargets : this.singlePickTargets;
    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length === 0) {
      return null;
    }

    for (const hit of hits) {
      const hId = hit.object.userData?.gizmoHandleId as GizmoHandleId | undefined;
      if (hId) {
        return { handleId: hId, point: hit.point.clone() };
      }
    }
    return null;
  }

  /**
   * 更新懸停高亮狀態；回傳命中的 HandleId（若無命中回傳 null）
   */
  public updateHover(mouseNDC: THREE.Vector2, camera: THREE.Camera): GizmoHandleId | null {
    if (this.activeDrag) {
      return this.activeDrag.handleId;
    }
    const picked = this.pickHandle(mouseNDC, camera);
    const nextHover = picked?.handleId ?? null;
    if (nextHover !== this.hoveredHandle) {
      this.hoveredHandle = nextHover;
      this.refreshHandleColors();
    }
    return nextHover;
  }

  private getHandleWorldVectors(
    handleId: GizmoHandleId,
    orientation: THREE.Quaternion
  ): {
    axisWorld: THREE.Vector3;
    planeNormalWorld: THREE.Vector3;
    planeUWorld?: THREE.Vector3;
    planeVWorld?: THREE.Vector3;
  } {
    if (handleId === 'SINGLE') {
      const qSingle = new THREE.Quaternion().multiplyQuaternions(
        orientation,
        this.singleAxisArrowGroup.quaternion
      );
      const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(qSingle).normalize();
      return { axisWorld: axis, planeNormalWorld: axis.clone() };
    }

    const xAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(orientation).normalize();
    const yAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(orientation).normalize();
    const zAxis = new THREE.Vector3(0, 0, 1).applyQuaternion(orientation).normalize();

    switch (handleId) {
      case 'TX':
      case 'RX':
        return { axisWorld: xAxis, planeNormalWorld: xAxis };
      case 'TY':
      case 'RY':
        return { axisWorld: yAxis, planeNormalWorld: yAxis };
      case 'TZ':
      case 'RZ':
        return { axisWorld: zAxis, planeNormalWorld: zAxis };
      case 'PXY':
        return {
          axisWorld: zAxis,
          planeNormalWorld: zAxis,
          planeUWorld: xAxis,
          planeVWorld: yAxis,
        };
      case 'PYZ':
        return {
          axisWorld: xAxis,
          planeNormalWorld: xAxis,
          planeUWorld: yAxis,
          planeVWorld: zAxis,
        };
      case 'PXZ':
        return {
          axisWorld: yAxis,
          planeNormalWorld: yAxis,
          planeUWorld: xAxis,
          planeVWorld: zAxis,
        };
    }
  }

  /**
   * 嘗試啟動 Gizmo 拖曳；若滑鼠命中把手則鎖定並回傳命中的 HandleId
   */
  public beginDrag(
    mouseNDC: THREE.Vector2,
    camera: THREE.Camera,
    screenPos?: { x: number; y: number }
  ): GizmoHandleId | null {
    const picked = this.pickHandle(mouseNDC, camera);
    if (!picked) {
      return null;
    }

    this.raycaster.setFromCamera(mouseNDC, camera);
    const rayOrigin = this.raycaster.ray.origin.clone();
    const rayDir = this.raycaster.ray.direction.clone().normalize();

    const dragOrigin = this.rootGroup.position.clone();
    const dragOrientation = this.rootGroup.quaternion.clone();
    const { axisWorld, planeNormalWorld, planeUWorld, planeVWorld } =
      this.getHandleWorldVectors(picked.handleId, dragOrientation);

    const session: ActiveDragSession = {
      handleId: picked.handleId,
      dragOrigin,
      dragOrientation,
      axisWorld,
      planeNormalWorld,
      planeUWorld,
      planeVWorld,
    };

    if (
      picked.handleId === 'TX' ||
      picked.handleId === 'TY' ||
      picked.handleId === 'TZ' ||
      picked.handleId === 'SINGLE'
    ) {
      const tStart = projectRayOntoAxis(rayOrigin, rayDir, dragOrigin, axisWorld);
      if (tStart === null) return null;
      session.startParam = tStart;
    } else if (
      picked.handleId === 'PXY' ||
      picked.handleId === 'PYZ' ||
      picked.handleId === 'PXZ'
    ) {
      const hitStart = intersectRayWithPlane(rayOrigin, rayDir, dragOrigin, planeNormalWorld);
      if (!hitStart) return null;
      session.startPlaneHit = hitStart;
    } else {
      // 旋轉圓環 RX / RY / RZ
      const hitStart = intersectRayWithPlane(rayOrigin, rayDir, dragOrigin, planeNormalWorld);
      if (!hitStart) return null;
      const radial = hitStart.clone().sub(dragOrigin);
      if (radial.lengthSq() < 1e-8) return null;
      session.startPlaneHit = hitStart;
      session.startRadialVec = radial.normalize();
    }

    this.activeDrag = session;
    this.hoveredHandle = picked.handleId;
    this.refreshHandleColors();

    this.hudState = {
      visible: true,
      text: this.formatHUDText(picked.handleId, 0),
      screenX: screenPos?.x ?? 0,
      screenY: screenPos?.y ?? 0,
      color: HANDLE_COLORS[picked.handleId],
    };

    return picked.handleId;
  }

  private formatHUDText(
    handleId: GizmoHandleId,
    val1: number,
    val2?: number
  ): string {
    const fmt = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
    switch (handleId) {
      case 'TX':
        return `ΔX = ${fmt(val1)} mm`;
      case 'TY':
        return `ΔY = ${fmt(val1)} mm`;
      case 'TZ':
        return `ΔZ = ${fmt(val1)} mm`;
      case 'SINGLE':
        return `Δ${this.singleAxisLabel} = ${fmt(val1)} mm`;
      case 'PXY':
        return `ΔXY = (${fmt(val1)}, ${fmt(val2 ?? 0)}) mm`;
      case 'PYZ':
        return `ΔYZ = (${fmt(val1)}, ${fmt(val2 ?? 0)}) mm`;
      case 'PXZ':
        return `ΔXZ = (${fmt(val1)}, ${fmt(val2 ?? 0)}) mm`;
      case 'RX':
        return `ΔRx = ${fmt(val1)}°`;
      case 'RY':
        return `ΔRy = ${fmt(val1)}°`;
      case 'RZ':
        return `ΔRz = ${fmt(val1)}°`;
    }
  }

  /**
   * 拖曳移動計算，回傳精確步進吸附後之位移 / 旋轉增量與 HUD 標尺狀態
   */
  public updateDrag(
    mouseNDC: THREE.Vector2,
    camera: THREE.Camera,
    modifiers?: DragModifiers,
    screenPos?: { x: number; y: number }
  ): TransformGizmoDragUpdate | null {
    if (!this.activeDrag) return null;

    this.raycaster.setFromCamera(mouseNDC, camera);
    const rayOrigin = this.raycaster.ray.origin;
    const rayDir = this.raycaster.ray.direction;
    const session = this.activeDrag;

    const deltaTranslation = new THREE.Vector3();
    const deltaRotation = new THREE.Quaternion();

    if (
      session.handleId === 'TX' ||
      session.handleId === 'TY' ||
      session.handleId === 'TZ' ||
      session.handleId === 'SINGLE'
    ) {
      const tCur = projectRayOntoAxis(rayOrigin, rayDir, session.dragOrigin, session.axisWorld);
      if (tCur === null || session.startParam === undefined) return null;

      const snapped = snapLinearValue(tCur - session.startParam, modifiers);
      deltaTranslation.copy(session.axisWorld).multiplyScalar(snapped);

      this.hudState = {
        visible: true,
        text: this.formatHUDText(session.handleId, snapped),
        screenX: screenPos?.x ?? this.hudState.screenX,
        screenY: screenPos?.y ?? this.hudState.screenY,
        color: HANDLE_COLORS[session.handleId],
      };

      return {
        handleId: session.handleId,
        deltaTranslation,
        deltaRotation,
        scalarDelta: snapped,
        hud: { ...this.hudState },
      };
    }

    if (
      session.handleId === 'PXY' ||
      session.handleId === 'PYZ' ||
      session.handleId === 'PXZ'
    ) {
      const hitCur = intersectRayWithPlane(
        rayOrigin,
        rayDir,
        session.dragOrigin,
        session.planeNormalWorld
      );
      if (
        !hitCur ||
        !session.startPlaneHit ||
        !session.planeUWorld ||
        !session.planeVWorld
      ) {
        return null;
      }

      const rawDiff = hitCur.clone().sub(session.startPlaneHit);
      const uSnapped = snapLinearValue(rawDiff.dot(session.planeUWorld), modifiers);
      const vSnapped = snapLinearValue(rawDiff.dot(session.planeVWorld), modifiers);

      deltaTranslation
        .addScaledVector(session.planeUWorld, uSnapped)
        .addScaledVector(session.planeVWorld, vSnapped);

      this.hudState = {
        visible: true,
        text: this.formatHUDText(session.handleId, uSnapped, vSnapped),
        screenX: screenPos?.x ?? this.hudState.screenX,
        screenY: screenPos?.y ?? this.hudState.screenY,
        color: HANDLE_COLORS[session.handleId],
      };

      return {
        handleId: session.handleId,
        deltaTranslation,
        deltaRotation,
        scalarDelta: Math.hypot(uSnapped, vSnapped),
        planarDelta: { u: uSnapped, v: vSnapped },
        hud: { ...this.hudState },
      };
    }

    // 繞軸旋轉 RX / RY / RZ
    const hitCur = intersectRayWithPlane(
      rayOrigin,
      rayDir,
      session.dragOrigin,
      session.planeNormalWorld
    );
    if (!hitCur || !session.startRadialVec) return null;

    const curRadial = hitCur.clone().sub(session.dragOrigin);
    if (curRadial.lengthSq() < 1e-8) return null;

    const rawRad = computeSignedAngleAroundAxis(
      session.startRadialVec,
      curRadial,
      session.axisWorld
    );
    const snappedDeg = snapAngleDegrees(THREE.MathUtils.radToDeg(rawRad), modifiers);
    const snappedRad = THREE.MathUtils.degToRad(snappedDeg);

    deltaRotation.setFromAxisAngle(session.axisWorld, snappedRad);

    this.hudState = {
      visible: true,
      text: this.formatHUDText(session.handleId, snappedDeg),
      screenX: screenPos?.x ?? this.hudState.screenX,
      screenY: screenPos?.y ?? this.hudState.screenY,
      color: HANDLE_COLORS[session.handleId],
    };

    return {
      handleId: session.handleId,
      deltaTranslation,
      deltaRotation,
      scalarDelta: snappedDeg,
      rotationAxis: session.axisWorld.clone(),
      rotationAngleDeg: snappedDeg,
      hud: { ...this.hudState },
    };
  }

  /**
   * 結束目前拖曳階段
   */
  public endDrag(): void {
    this.activeDrag = null;
    this.hudState.visible = false;
    this.refreshHandleColors();
  }

  /**
   * 釋放所有 Three.js Geometry 與 Material GPU 顯存資源
   */
  public dispose(): void {
    this.hide();
    this.rootGroup.traverse((child) => {
      if (
        child instanceof THREE.Mesh ||
        child instanceof THREE.Line ||
        child instanceof THREE.LineSegments
      ) {
        if (child.geometry) {
          child.geometry.dispose();
        }
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else if (child.material) {
          child.material.dispose();
        }
      }
    });
    this.pickTargets = [];
    this.singlePickTargets = [];
    this.handleVisuals.clear();
    this.rootGroup.clear();
    if (this.rootGroup.parent) {
      this.rootGroup.parent.remove(this.rootGroup);
    }
  }
}
