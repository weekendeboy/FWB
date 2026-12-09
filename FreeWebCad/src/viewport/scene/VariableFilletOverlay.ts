/**
 * 3D 視埠變化半徑圓角 (Variable Radius Fillet) 站點控制標記覆蓋層
 * File: FreeWebCad/src/viewport/scene/VariableFilletOverlay.ts
 *
 * 職責：
 * 1. 當 Fillet3DPropertyManager 切換至「變化半徑 (VARIABLE)」模式時，於 3D 視埠選定邊線之
 *    V1 (u=0)、V2 (u=1) 及所有中間控制站點 u ∈ (0, 1) 繪製高對比控制球標與 R 半徑標籤。
 * 2. 支援點擊標記球聚焦對應輸入欄位，以及點擊選定邊線上任意位置計算弧長比例 u 快速新增站點。
 * 3. 嚴格落實 GEMINI.md 鐵律二 GPU 資源釋放規範：所有 BufferGeometry、Material、Texture 100% 安全 Dispose。
 */

import * as THREE from 'three';
import type { VariableFilletEdgeSpec } from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { ModelMeshGroup } from '../RenderPipeline';

export interface VariableFilletOverlayState {
  active: boolean;
  specs: VariableFilletEdgeSpec[];
  focusedEdgePersistentId?: string;
  /** -1 = V1, -2 = V2, >= 0 = controlPoints[index] */
  focusedStationIndex?: number;
}

export interface VariableFilletStationClickEvent {
  edgePersistentId: string;
  stationType: 'V1' | 'V2' | 'CONTROL' | 'ADD_ON_EDGE';
  controlIndex?: number;
  u?: number;
}

export interface VariableFilletMarkerHit {
  edgePersistentId: string;
  stationType: 'V1' | 'V2' | 'CONTROL';
  controlIndex?: number;
  u: number;
  distance: number;
}

// ---------------------------------------------------------------------------
// 雙向同步事件匯流排 (Fillet3DPropertyManager <-> CADViewport)
// ---------------------------------------------------------------------------

let currentOverlayState: VariableFilletOverlayState | null = null;
const stateListeners = new Set<(state: VariableFilletOverlayState | null) => void>();
const clickListeners = new Set<(event: VariableFilletStationClickEvent) => void>();

export function setVariableFilletOverlayState(state: VariableFilletOverlayState | null): void {
  currentOverlayState = state;
  stateListeners.forEach((listener) => {
    try {
      listener(state);
    } catch (err) {
      console.warn('Error in VariableFilletOverlay state listener:', err);
    }
  });
}

export function getVariableFilletOverlayState(): VariableFilletOverlayState | null {
  return currentOverlayState;
}

export function subscribeVariableFilletOverlayState(
  listener: (state: VariableFilletOverlayState | null) => void
): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

export function emitVariableFilletStationClick(event: VariableFilletStationClickEvent): void {
  clickListeners.forEach((listener) => {
    try {
      listener(event);
    } catch (err) {
      console.warn('Error in VariableFilletOverlay click listener:', err);
    }
  });
}

export function subscribeVariableFilletStationClick(
  listener: (event: VariableFilletStationClickEvent) => void
): () => void {
  clickListeners.add(listener);
  return () => {
    clickListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// GPU 資源釋放與標籤 Sprite 工具
// ---------------------------------------------------------------------------

function disposeGroupResources(group: THREE.Group): void {
  group.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.geometry?.dispose();
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => m.dispose());
      } else {
        child.material?.dispose();
      }
    } else if (child instanceof THREE.Sprite) {
      child.geometry?.dispose();
      if (child.material) {
        child.material.map?.dispose();
        child.material.dispose();
      }
    }
  });
}

function createRadiusBadgeSprite(
  text: string,
  bgHex: string,
  borderHex: string
): THREE.Sprite | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // 圓角背景標籤
  const padX = 8;
  const padY = 10;
  const w = canvas.width - padX * 2;
  const h = canvas.height - padY * 2;
  const r = 10;

  ctx.fillStyle = bgHex;
  ctx.strokeStyle = borderHex;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(padX + r, padY);
  ctx.lineTo(padX + w - r, padY);
  ctx.quadraticCurveTo(padX + w, padY, padX + w, padY + r);
  ctx.lineTo(padX + w, padY + h - r);
  ctx.quadraticCurveTo(padX + w, padY + h, padX + w - r, padY + h);
  ctx.lineTo(padX + r, padY + h);
  ctx.quadraticCurveTo(padX, padY + h, padX, padY + h - r);
  ctx.lineTo(padX, padY + r);
  ctx.quadraticCurveTo(padX, padY, padX + r, padY);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.font = 'bold 24px "Consolas", "Segoe UI", monospace';
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);

  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;

  const mat = new THREE.SpriteMaterial({
    map: texture,
    depthTest: false,
    depthWrite: false,
    transparent: true,
  });

  const sprite = new THREE.Sprite(mat);
  sprite.renderOrder = 1001;
  return sprite;
}

// ---------------------------------------------------------------------------
// 邊線離散折線萃取與弧長內插
// ---------------------------------------------------------------------------

interface EdgePolyline {
  points: THREE.Vector3[];
  cumLengths: number[];
  totalLength: number;
}

export function extractEdgePolylineFromModelGroups(
  edgeRef: TopoSubShapeRef,
  modelGroups: Map<string, ModelMeshGroup>
): EdgePolyline | null {
  let targetGroup: ModelMeshGroup | undefined = modelGroups.get(edgeRef.sourceFeatureId);
  if (!targetGroup || targetGroup.userData?.isSketchProfile) {
    // 若來源特徵已被下游特徵覆寫，搜尋目前可見的非草圖實體群組
    for (const grp of modelGroups.values()) {
      if (!grp.userData?.isSketchProfile && grp.visible) {
        targetGroup = grp;
      }
    }
  }
  if (!targetGroup?.edgeLines?.geometry) return null;

  const geo = targetGroup.edgeLines.geometry;
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
  const edgeIdMap = geo.userData?.edgeIdMap as Uint32Array | undefined;
  if (!posAttr || !edgeIdMap) return null;

  const segments: Array<[THREE.Vector3, THREE.Vector3]> = [];
  for (let s = 0; s < edgeIdMap.length; s++) {
    if (edgeIdMap[s] === edgeRef.localIndex) {
      const i0 = s * 2;
      const i1 = s * 2 + 1;
      if (i1 < posAttr.count) {
        segments.push([
          new THREE.Vector3(posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0)),
          new THREE.Vector3(posAttr.getX(i1), posAttr.getY(i1), posAttr.getZ(i1)),
        ]);
      }
    }
  }

  if (segments.length === 0) return null;

  const points: THREE.Vector3[] = [segments[0][0].clone(), segments[0][1].clone()];
  for (let i = 1; i < segments.length; i++) {
    const [pA, pB] = segments[i];
    const last = points[points.length - 1];
    if (last.distanceToSquared(pA) < 1e-6) {
      points.push(pB.clone());
    } else if (last.distanceToSquared(pB) < 1e-6) {
      points.push(pA.clone());
    } else {
      points.push(pA.clone(), pB.clone());
    }
  }

  const cumLengths: number[] = [0];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += points[i - 1].distanceTo(points[i]);
    cumLengths.push(total);
  }

  return { points, cumLengths, totalLength: total };
}

function interpolatePolylineAtU(polyline: EdgePolyline, u: number): THREE.Vector3 {
  const clampedU = Math.max(0, Math.min(1, u));
  if (polyline.points.length === 0) return new THREE.Vector3();
  if (polyline.points.length === 1 || polyline.totalLength <= 1e-9) {
    return polyline.points[0].clone();
  }
  if (clampedU <= 0) return polyline.points[0].clone();
  if (clampedU >= 1) return polyline.points[polyline.points.length - 1].clone();

  const targetDist = clampedU * polyline.totalLength;
  for (let i = 1; i < polyline.cumLengths.length; i++) {
    const d0 = polyline.cumLengths[i - 1];
    const d1 = polyline.cumLengths[i];
    if (targetDist <= d1 || i === polyline.cumLengths.length - 1) {
      const segLen = d1 - d0;
      const t = segLen > 1e-9 ? (targetDist - d0) / segLen : 0;
      return new THREE.Vector3().lerpVectors(polyline.points[i - 1], polyline.points[i], t);
    }
  }
  return polyline.points[polyline.points.length - 1].clone();
}

export function computeEdgeParamAtWorldPoint(
  edgeRef: TopoSubShapeRef,
  worldPoint: THREE.Vector3,
  modelGroups: Map<string, ModelMeshGroup>
): number | null {
  const polyline = extractEdgePolylineFromModelGroups(edgeRef, modelGroups);
  if (!polyline || polyline.points.length < 2 || polyline.totalLength <= 1e-9) {
    return null;
  }

  let bestDistSq = Infinity;
  let bestArcDist = polyline.totalLength * 0.5;
  const ab = new THREE.Vector3();
  const ap = new THREE.Vector3();
  const proj = new THREE.Vector3();

  for (let i = 1; i < polyline.points.length; i++) {
    const a = polyline.points[i - 1];
    const b = polyline.points[i];
    ab.subVectors(b, a);
    const lenSq = ab.lengthSq();
    let t = 0;
    if (lenSq > 1e-12) {
      ap.subVectors(worldPoint, a);
      t = Math.max(0, Math.min(1, ap.dot(ab) / lenSq));
    }
    proj.copy(a).addScaledVector(ab, t);
    const distSq = proj.distanceToSquared(worldPoint);
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      const segLen = polyline.cumLengths[i] - polyline.cumLengths[i - 1];
      bestArcDist = polyline.cumLengths[i - 1] + t * segLen;
    }
  }

  const u = bestArcDist / polyline.totalLength;
  return Math.round(Math.max(0.01, Math.min(0.99, u)) * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// Three.js 覆蓋層渲染器類別
// ---------------------------------------------------------------------------

export class VariableFilletOverlay {
  private scene: THREE.Scene;
  private rootGroup: THREE.Group;
  private markerMeshes: THREE.Mesh[] = [];

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'VariableFilletOverlayGroup';
    this.scene.add(this.rootGroup);
  }

  public clear(): void {
    this.markerMeshes = [];
    while (this.rootGroup.children.length > 0) {
      const child = this.rootGroup.children[0];
      this.rootGroup.remove(child);
      if (child instanceof THREE.Group) {
        disposeGroupResources(child);
      }
    }
  }

  public update(
    state: VariableFilletOverlayState | null,
    modelGroups: Map<string, ModelMeshGroup>,
    camera?: THREE.Camera | null
  ): void {
    this.clear();
    if (!state || !state.active || state.specs.length === 0) {
      return;
    }

    for (const spec of state.specs) {
      const polyline = extractEdgePolylineFromModelGroups(spec.edgeRef, modelGroups);
      if (!polyline) continue;

      const edgeGroup = new THREE.Group();
      const baseScale = Math.max(0.6, Math.min(2.4, polyline.totalLength * 0.04));

      const addStationMarker = (
        u: number,
        radiusVal: number,
        stationType: 'V1' | 'V2' | 'CONTROL',
        colorHex: number,
        badgeBg: string,
        badgeBorder: string,
        labelText: string,
        controlIndex?: number
      ) => {
        const pos = interpolatePolylineAtU(polyline, u);
        const isFocused =
          state.focusedEdgePersistentId === spec.edgeRef.persistentId &&
          ((stationType === 'V1' && state.focusedStationIndex === -1) ||
            (stationType === 'V2' && state.focusedStationIndex === -2) ||
            (stationType === 'CONTROL' && state.focusedStationIndex === controlIndex));

        let markerRadius = baseScale;
        if (camera) {
          const dist = camera.position.distanceTo(pos);
          if (Number.isFinite(dist) && dist > 0) {
            markerRadius = Math.max(0.4, Math.min(3.5, dist * 0.014));
          }
        }
        if (isFocused) {
          markerRadius *= 1.35;
        }

        const sphereGeo = new THREE.SphereGeometry(markerRadius, 18, 14);
        const sphereMat = new THREE.MeshBasicMaterial({
          color: isFocused ? 0xfef08a : colorHex,
          depthTest: false,
          transparent: true,
          opacity: 0.95,
        });
        const sphere = new THREE.Mesh(sphereGeo, sphereMat);
        sphere.position.copy(pos);
        sphere.renderOrder = 1000;
        sphere.userData = {
          isVariableFilletMarker: true,
          edgePersistentId: spec.edgeRef.persistentId,
          stationType,
          controlIndex,
          u,
          radius: radiusVal,
        };
        edgeGroup.add(sphere);
        this.markerMeshes.push(sphere);

        const sprite = createRadiusBadgeSprite(labelText, badgeBg, badgeBorder);
        if (sprite) {
          sprite.position.set(pos.x, pos.y + markerRadius * 2.4, pos.z);
          sprite.scale.set(markerRadius * 7.5, markerRadius * 1.9, 1);
          edgeGroup.add(sprite);
        }
      };

      // V1 (u = 0)
      addStationMarker(
        0,
        spec.startRadius,
        'V1',
        0x10b981,
        'rgba(6, 78, 59, 0.92)',
        '#34d399',
        `V1 R${Number(spec.startRadius.toFixed(2))}`
      );

      // V2 (u = 1)
      addStationMarker(
        1,
        spec.endRadius,
        'V2',
        0xf59e0b,
        'rgba(120, 53, 15, 0.92)',
        '#fbbf24',
        `V2 R${Number(spec.endRadius.toFixed(2))}`
      );

      // 中間控制站點 u ∈ (0, 1)
      if (spec.controlPoints && spec.controlPoints.length > 0) {
        spec.controlPoints.forEach((cp, idx) => {
          addStationMarker(
            cp.u,
            cp.radius,
            'CONTROL',
            0xa855f7,
            'rgba(88, 28, 135, 0.92)',
            '#c084fc',
            `u=${cp.u.toFixed(2)} R${Number(cp.radius.toFixed(2))}`,
            idx
          );
        });
      }

      this.rootGroup.add(edgeGroup);
    }
  }

  public raycastMarkers(raycaster: THREE.Raycaster): VariableFilletMarkerHit | null {
    if (this.markerMeshes.length === 0) return null;
    const hits = raycaster.intersectObjects(this.markerMeshes, false);
    if (hits.length === 0) return null;

    const first = hits[0];
    const ud = first.object.userData;
    if (!ud?.isVariableFilletMarker) return null;

    return {
      edgePersistentId: String(ud.edgePersistentId),
      stationType: ud.stationType as 'V1' | 'V2' | 'CONTROL',
      controlIndex: typeof ud.controlIndex === 'number' ? ud.controlIndex : undefined,
      u: Number(ud.u),
      distance: first.distance,
    };
  }

  public dispose(): void {
    this.clear();
    this.scene.remove(this.rootGroup);
  }
}
