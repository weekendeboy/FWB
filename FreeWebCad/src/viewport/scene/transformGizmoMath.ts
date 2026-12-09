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


export type GizmoHandleId =
  | 'TX'
  | 'TY'
  | 'TZ'
  | 'PXY'
  | 'PYZ'
  | 'PXZ'
  | 'RX'
  | 'RY'
  | 'RZ'
  | 'SINGLE';

export type GizmoMode = 'HIDDEN' | 'FULL_6DOF' | 'SINGLE_AXIS';

export interface DragModifiers {
  shiftKey?: boolean;
  altKey?: boolean;
}

export interface TransformGizmoHUDState {
  visible: boolean;
  text: string;
  screenX: number;
  screenY: number;
  color: string;
}

export interface TransformGizmoDragUpdate {
  handleId: GizmoHandleId;
  /** 世界座標平移增量向量 (mm) */
  deltaTranslation: THREE.Vector3;
  /** 世界座標旋轉增量四元數 */
  deltaRotation: THREE.Quaternion;
  /** 單軸或主軸有號增量 (mm 或 deg) */
  scalarDelta: number;
  /** 雙軸平面增量 (僅 PXY/PYZ/PXZ) */
  planarDelta?: { u: number; v: number };
  /** 旋轉軸世界方向 (僅 RX/RY/RZ) */
  rotationAxis?: THREE.Vector3;
  /** 旋轉角度 (deg，僅 RX/RY/RZ) */
  rotationAngleDeg?: number;
  hud: TransformGizmoHUDState;
}

// ---------------------------------------------------------------------------
// 雙向同步橋接 (PropertyManager <-> CADViewport Gizmo)
// ---------------------------------------------------------------------------

export type TransformGizmoExternalState =
  | {
      mode: 'MOVE_BODY';
      pivot: Vector3D;
      translation: Vector3D;
      rotationEulerDeg: Vector3D;
      copyBody: boolean;
      sourceFeatureIds?: string[];
    }
  | {
      mode: 'SINGLE_AXIS';
      featureType: 'PAD' | 'POCKET' | 'DATUM_PLANE';
      origin: Vector3D;
      direction: Vector3D;
      value: number;
      minValue?: number;
      label: string;
      isSymmetric?: boolean;
    };

export interface MoveBodyGizmoChangeEvent {
  translation: Vector3D;
  rotationEulerDeg: Vector3D;
  isFinal: boolean;
}

export interface SingleAxisGizmoChangeEvent {
  featureType: 'PAD' | 'POCKET' | 'DATUM_PLANE';
  value: number;
  isFinal: boolean;
}

type ExternalStateListener = (state: TransformGizmoExternalState | null) => void;
type MoveBodyChangeListener = (event: MoveBodyGizmoChangeEvent) => void;
type SingleAxisChangeListener = (event: SingleAxisGizmoChangeEvent) => void;

let currentExternalState: TransformGizmoExternalState | null = null;
const externalStateListeners = new Set<ExternalStateListener>();
const moveBodyChangeListeners = new Set<MoveBodyChangeListener>();
const singleAxisChangeListeners = new Set<SingleAxisChangeListener>();

export function getTransformGizmoExternalState(): TransformGizmoExternalState | null {
  return currentExternalState;
}

export function publishTransformGizmoState(state: TransformGizmoExternalState | null): void {
  currentExternalState = state;
  externalStateListeners.forEach((fn) => {
    try {
      fn(state);
    } catch (err) {
      console.warn('TransformGizmo external state listener error:', err);
    }
  });
}

export function subscribeTransformGizmoState(listener: ExternalStateListener): () => void {
  externalStateListeners.add(listener);
  return () => {
    externalStateListeners.delete(listener);
  };
}

export function emitMoveBodyGizmoChange(event: MoveBodyGizmoChangeEvent): void {
  moveBodyChangeListeners.forEach((fn) => {
    try {
      fn(event);
    } catch (err) {
      console.warn('TransformGizmo MoveBody listener error:', err);
    }
  });
}

export function subscribeMoveBodyGizmoChange(listener: MoveBodyChangeListener): () => void {
  moveBodyChangeListeners.add(listener);
  return () => {
    moveBodyChangeListeners.delete(listener);
  };
}

export function emitSingleAxisGizmoChange(event: SingleAxisGizmoChangeEvent): void {
  singleAxisChangeListeners.forEach((fn) => {
    try {
      fn(event);
    } catch (err) {
      console.warn('TransformGizmo SingleAxis listener error:', err);
    }
  });
}

export function subscribeSingleAxisGizmoChange(listener: SingleAxisChangeListener): () => void {
  singleAxisChangeListeners.add(listener);
  return () => {
    singleAxisChangeListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// 純數學投影與工程步進吸附函式 (供精確互動與單元測試驗證)
// ---------------------------------------------------------------------------

export function cleanZeroNumber(val: number): number {
  return Math.abs(val) < 1e-9 ? 0 : val;
}

/**
 * 射線對空間軸線計算最近點參數 t: L(t) = axisOrigin + t * normalize(axisDir)
 */
export function projectRayOntoAxis(
  rayOrigin: THREE.Vector3,
  rayDir: THREE.Vector3,
  axisOrigin: THREE.Vector3,
  axisDir: THREE.Vector3
): number | null {
  const drLen = rayDir.length();
  const uLen = axisDir.length();
  if (drLen < 1e-12 || uLen < 1e-12) return null;

  const dr = rayDir.clone().divideScalar(drLen);
  const u = axisDir.clone().divideScalar(uLen);
  const w0 = new THREE.Vector3().subVectors(rayOrigin, axisOrigin);

  const b = dr.dot(u);
  const denom = 1 - b * b;
  if (denom < 1e-6) {
    // 射線與軸線近乎平行
    return null;
  }

  const d = dr.dot(w0);
  const e = u.dot(w0);
  return (e - b * d) / denom;
}

/**
 * 射線與 3D 平面求交點
 */
export function intersectRayWithPlane(
  rayOrigin: THREE.Vector3,
  rayDir: THREE.Vector3,
  planeOrigin: THREE.Vector3,
  planeNormal: THREE.Vector3
): THREE.Vector3 | null {
  const nLen = planeNormal.length();
  const drLen = rayDir.length();
  if (nLen < 1e-12 || drLen < 1e-12) return null;

  const n = planeNormal.clone().divideScalar(nLen);
  const dr = rayDir.clone().divideScalar(drLen);

  const denom = dr.dot(n);
  if (Math.abs(denom) < 1e-6) {
    return null;
  }

  const diff = new THREE.Vector3().subVectors(planeOrigin, rayOrigin);
  const s = diff.dot(n) / denom;
  if (s < 0) {
    return null;
  }

  return rayOrigin.clone().addScaledVector(dr, s);
}

/**
 * 計算兩向量繞指定單位軸向之有號夾角 (弧度 rad，遵循右手定則)
 */
export function computeSignedAngleAroundAxis(
  v0: THREE.Vector3,
  v1: THREE.Vector3,
  axisDir: THREE.Vector3
): number {
  const u = axisDir.clone();
  if (u.lengthSq() < 1e-12) return 0;
  u.normalize();

  // 投影至垂直於軸向的平面以消除數值誤差
  const p0 = v0.clone().addScaledVector(u, -v0.dot(u));
  const p1 = v1.clone().addScaledVector(u, -v1.dot(u));

  if (p0.lengthSq() < 1e-12 || p1.lengthSq() < 1e-12) {
    return 0;
  }
  p0.normalize();
  p1.normalize();

  const cross = new THREE.Vector3().crossVectors(p0, p1);
  return Math.atan2(cross.dot(u), p0.dot(p1));
}

/**
 * 平移步進吸附：預設 1 mm；Shift 為 5 mm；Alt 為 0.01 mm 微調
 */
export function snapLinearValue(value: number, modifiers?: DragModifiers): number {
  const step = modifiers?.altKey ? 0.01 : modifiers?.shiftKey ? 5 : 1;
  const snapped = Math.round(value / step) * step;
  return cleanZeroNumber(Math.round(snapped * 1000) / 1000);
}

/**
 * 角度步進吸附：預設 5°；Shift 為 15°；Alt 為 0.01° 微調
 */
export function snapAngleDegrees(angleDeg: number, modifiers?: DragModifiers): number {
  const step = modifiers?.altKey ? 0.01 : modifiers?.shiftKey ? 15 : 5;
  const snapped = Math.round(angleDeg / step) * step;
  return cleanZeroNumber(Math.round(snapped * 1000) / 1000);
}

/**
 * 依據攝影機型別 (Perspective / Orthographic) 與距離計算螢幕等像素自適應縮放倍率
 */
export function computeGizmoAdaptiveScale(
  camera: THREE.Camera,
  gizmoWorldPos: THREE.Vector3,
  viewportHeightPx = 600,
  targetPixels = 100
): number {
  const hPx = Math.max(viewportHeightPx, 1);
  const desiredPx = Math.max(targetPixels, 10);

  if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
    const persp = camera as THREE.PerspectiveCamera;
    const dist = Math.max(persp.position.distanceTo(gizmoWorldPos), 0.1);
    const fovRad = THREE.MathUtils.degToRad(persp.fov || 45);
    const zoom = Math.max(persp.zoom || 1, 1e-4);
    const worldHeight = (2 * dist * Math.tan(fovRad / 2)) / zoom;
    return Math.max((desiredPx / hPx) * worldHeight, 0.01);
  }

  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const ortho = camera as THREE.OrthographicCamera;
    const zoom = Math.max(ortho.zoom || 1, 1e-4);
    const worldHeight = Math.abs(ortho.top - ortho.bottom) / zoom;
    return Math.max((desiredPx / hPx) * worldHeight, 0.01);
  }

  return 20;
}

// ---------------------------------------------------------------------------
// 常數與配色設定
// ---------------------------------------------------------------------------

export const COLOR_X = 0xef4444; // #ef4444 紅
export const COLOR_Y = 0x22c55e; // #22c55e 綠
export const COLOR_Z = 0x3b82f6; // #3b82f6 藍
export const COLOR_SINGLE = 0xf59e0b; // #f59e0b 琥珀金
export const COLOR_ACTIVE = 0xfacc15; // #facc15 亮黃高亮
export const COLOR_ORIGIN = 0xe2e8f0;

export const HANDLE_COLORS: Record<GizmoHandleId, string> = {
  TX: '#ef4444',
  TY: '#22c55e',
  TZ: '#3b82f6',
  PXY: '#3b82f6',
  PYZ: '#ef4444',
  PXZ: '#22c55e',
  RX: '#ef4444',
  RY: '#22c55e',
  RZ: '#3b82f6',
  SINGLE: '#f59e0b',
};

export interface HandleVisualRecord {
  handleId: GizmoHandleId;
  baseColor: number;
  baseOpacity: number;
  materials: Array<THREE.MeshBasicMaterial | THREE.LineBasicMaterial>;
}

export interface ActiveDragSession {
  handleId: GizmoHandleId;
  dragOrigin: THREE.Vector3;
  dragOrientation: THREE.Quaternion;
  axisWorld: THREE.Vector3;
  planeNormalWorld: THREE.Vector3;
  planeUWorld?: THREE.Vector3;
  planeVWorld?: THREE.Vector3;
  startParam?: number;
  startPlaneHit?: THREE.Vector3;
  startRadialVec?: THREE.Vector3;
}

