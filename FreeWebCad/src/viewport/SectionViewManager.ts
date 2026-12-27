/**
 * 1–3 平面多零件獨立色彩 Stencil 動態剖面檢視管理器 (SectionViewManager)
 * File: FreeWebCad/src/viewport/SectionViewManager.ts
 *
 * 嚴格對齊 Phase 4 架構指南 §3.2 三階段 WebGL 2 管線：
 * - Stage 1 (renderOrder = 0)：全組裝裁切實體與邊線，先建立 DEPTH24_STENCIL8 深度緩衝。
 * - Stage 2A/2B (renderOrder = B_{p,i})：經 AABB 剔除後僅對相交實例執行背面 IncrementWrap / 正面 DecrementWrap。
 * - Stage 3 (renderOrder = B_{p,i} + 1)：實例專屬色彩 Cap Quad 封口 + ZeroStencilOp 原子歸零
 *   + 互斥 clippingPlanes (向保留側微幅重疊 1e-4 mm 防雙面交線 1px 細縫) + polygonOffset 防 Z-fighting。
 */

import * as THREE from 'three';
import type { SectionPlaneConfig } from '../types/assembly';
import type { BoundingBox3D } from '../types/math';
import type { AssemblyRenderer } from './AssemblyRenderer';

export const SECTION_CAP_MICRO_OVERLAP_MM = 1e-4;

export interface SectionPassMetadata {
  planeIndex: number;
  instanceId: string;
  baseOrder: number;
  capOrder: number;
  colorHex: number;
}

/**
 * 測試局部 AABB 經世界矩陣變換後的 8 頂點是否跨越剖面 (純 TS 剔除)
 */
export function doesWorldBoxCrossPlane(
  localBox: BoundingBox3D,
  worldMatrix: THREE.Matrix4,
  plane: THREE.Plane
): boolean {
  const xs = [localBox.min.x, localBox.max.x];
  const ys = [localBox.min.y, localBox.max.y];
  const zs = [localBox.min.z, localBox.max.z];
  const corner = new THREE.Vector3();
  let hasPos = false;
  let hasNeg = false;

  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        corner.set(x, y, z).applyMatrix4(worldMatrix);
        const d = plane.distanceToPoint(corner);
        if (d > 1e-6) hasPos = true;
        else if (d < -1e-6) hasNeg = true;
        if (hasPos && hasNeg) return true;
      }
    }
  }
  return false;
}

export function sectionConfigToThreePlane(cfg: SectionPlaneConfig): THREE.Plane {
  const sign = cfg.flipped ? -1 : 1;
  const n = new THREE.Vector3(
    cfg.normal.x * sign,
    cfg.normal.y * sign,
    cfg.normal.z * sign
  );
  if (n.lengthSq() < 1e-12) n.set(0, -1, 0);
  else n.normalize();
  return new THREE.Plane(n, -cfg.offset * sign);
}

interface BuiltCapBinding {
  plane: THREE.Plane;
  capMesh: THREE.Mesh;
  stencilBackMesh: THREE.Mesh;
  stencilFrontMesh: THREE.Mesh;
  instanceGroup: THREE.Group;
}

export class SectionViewManager {
  private readonly scene: THREE.Scene;
  private readonly rootGroup: THREE.Group;
  private readonly capGeometry: THREE.PlaneGeometry;
  private readonly ownedMaterials: THREE.Material[] = [];
  private bindings: BuiltCapBinding[] = [];
  private activeMetadata: SectionPassMetadata[] = [];
  private activePlaneCount = 0;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'SectionViewStencilGroup';
    this.scene.add(this.rootGroup);
    this.capGeometry = new THREE.PlaneGeometry(1, 1);
  }

  public getPassMetadata(): SectionPassMetadata[] {
    return this.activeMetadata;
  }

  public getActivePlaneCount(): number {
    return this.activePlaneCount;
  }

  public update(
    configs: SectionPlaneConfig[],
    assemblyRenderer: AssemblyRenderer
  ): void {
    this.clearMeshes();

    const enabled = configs.filter((c) => c.enabled).slice(0, 3);
    if (enabled.length === 0) {
      this.activePlaneCount = 0;
      assemblyRenderer.setClippingPlanes([]);
      return;
    }

    const activePlanes = enabled.map(sectionConfigToThreePlane);
    this.activePlaneCount = activePlanes.length;

    // Stage 1: 全組裝基礎網格套用全部啟用剖面
    assemblyRenderer.setClippingPlanes(activePlanes);

    const entries = assemblyRenderer.getActiveInstanceRenderEntries();
    if (entries.length === 0) return;

    // 計算組裝包圍球以自適應調整 Cap Quad 尺寸
    const asmBox = new THREE.Box3();
    for (const e of entries) {
      e.group.updateMatrixWorld(true);
      const b = new THREE.Box3(
        new THREE.Vector3(e.localBoundingBox.min.x, e.localBoundingBox.min.y, e.localBoundingBox.min.z),
        new THREE.Vector3(e.localBoundingBox.max.x, e.localBoundingBox.max.y, e.localBoundingBox.max.z)
      ).applyMatrix4(e.group.matrixWorld);
      asmBox.union(b);
    }
    const sphere = new THREE.Sphere();
    asmBox.getBoundingSphere(sphere);
    const quadSize = Math.max(sphere.radius * 2.8, 200);
    const N = entries.length;

    let lastCapMesh: THREE.Mesh | null = null;

    for (let p = 0; p < activePlanes.length; p++) {
      const planeP = activePlanes[p];
      // 互斥裁切平面 (其餘 K - 1 個平面，向保留側微幅重疊 1e-4 mm 防止交線 1px 細縫)
      const otherPlanes: THREE.Plane[] = [];
      for (let q = 0; q < activePlanes.length; q++) {
        if (q === p) continue;
        const cloned = activePlanes[q].clone();
        cloned.constant += SECTION_CAP_MICRO_OVERLAP_MM;
        otherPlanes.push(cloned);
      }

      // Compute Cap Quad transform strictly lying on planeP centered at projected sphere center
      const planeCenter = new THREE.Vector3();
      planeP.projectPoint(sphere.center, planeCenter);
      const lookTarget = planeCenter.clone().add(planeP.normal);

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (!doesWorldBoxCrossPlane(entry.localBoundingBox, entry.group.matrixWorld, planeP)) {
          continue;
        }

        const baseOrder = 10 + (p * N + i) * 2;
        const capOrder = baseOrder + 1;

        // Stage 2A: BackSide -> IncrementWrapStencilOp
        const backMat = new THREE.MeshBasicMaterial({
          side: THREE.BackSide,
          colorWrite: false,
          depthWrite: false,
          depthTest: false,
          clippingPlanes: [planeP],
          stencilWrite: true,
          stencilRef: 0,
          stencilFunc: THREE.AlwaysStencilFunc,
          stencilFail: THREE.IncrementWrapStencilOp,
          stencilZFail: THREE.IncrementWrapStencilOp,
          stencilZPass: THREE.IncrementWrapStencilOp,
        });
        this.ownedMaterials.push(backMat);

        const stencilBackMesh = new THREE.Mesh(entry.group.faceMesh.geometry, backMat);
        stencilBackMesh.renderOrder = baseOrder;
        stencilBackMesh.matrixAutoUpdate = false;
        stencilBackMesh.matrix.copy(entry.group.matrixWorld);
        stencilBackMesh.frustumCulled = false;

        // Stage 2B: FrontSide -> DecrementWrapStencilOp
        const frontMat = new THREE.MeshBasicMaterial({
          side: THREE.FrontSide,
          colorWrite: false,
          depthWrite: false,
          depthTest: false,
          clippingPlanes: [planeP],
          stencilWrite: true,
          stencilRef: 0,
          stencilFunc: THREE.AlwaysStencilFunc,
          stencilFail: THREE.DecrementWrapStencilOp,
          stencilZFail: THREE.DecrementWrapStencilOp,
          stencilZPass: THREE.DecrementWrapStencilOp,
        });
        this.ownedMaterials.push(frontMat);

        const stencilFrontMesh = new THREE.Mesh(entry.group.faceMesh.geometry, frontMat);
        stencilFrontMesh.renderOrder = baseOrder;
        stencilFrontMesh.matrixAutoUpdate = false;
        stencilFrontMesh.matrix.copy(entry.group.matrixWorld);
        stencilFrontMesh.frustumCulled = false;

        // Stage 3: Per-instance distinct color Cap Quad + ZeroStencilOp atomic clear
        const capColor = new THREE.Color(entry.colorHex).multiplyScalar(0.92);
        const capMat = new THREE.MeshStandardMaterial({
          color: capColor,
          roughness: 0.55,
          metalness: 0.1,
          side: THREE.DoubleSide,
          clippingPlanes: otherPlanes,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
          depthTest: true,
          depthWrite: true,
          colorWrite: true,
          stencilWrite: true,
          stencilRef: 0,
          stencilFunc: THREE.NotEqualStencilFunc,
          stencilFail: THREE.ZeroStencilOp,
          stencilZFail: THREE.ZeroStencilOp,
          stencilZPass: THREE.ZeroStencilOp,
        });
        this.ownedMaterials.push(capMat);

        const capMesh = new THREE.Mesh(this.capGeometry, capMat);
        capMesh.name = `SectionCap_p${p}_${entry.instanceId}`;
        capMesh.renderOrder = capOrder;
        capMesh.position.copy(planeCenter);
        capMesh.lookAt(lookTarget);
        capMesh.scale.set(quadSize, quadSize, 1);
        capMesh.updateMatrixWorld(true);
        capMesh.frustumCulled = false;

        this.rootGroup.add(stencilBackMesh, stencilFrontMesh, capMesh);
        this.bindings.push({
          plane: planeP,
          capMesh,
          stencilBackMesh,
          stencilFrontMesh,
          instanceGroup: entry.group,
        });
        this.activeMetadata.push({
          planeIndex: p,
          instanceId: entry.instanceId,
          baseOrder,
          capOrder,
          colorHex: entry.colorHex,
        });
        lastCapMesh = capMesh;
      }
    }

    // 保底於最末封口網格後清除 Stencil 緩衝，避免跨幀殘留
    if (lastCapMesh) {
      lastCapMesh.onAfterRender = (renderer) => {
        renderer.clearStencil();
      };
    }
  }

  /**
   * 60 FPS 拖曳快速路徑：同步 Stencil proxy 網格之世界矩陣
   */
  public syncTransforms(): void {
    for (const b of this.bindings) {
      b.instanceGroup.updateMatrixWorld(true);
      b.stencilBackMesh.matrix.copy(b.instanceGroup.matrixWorld);
      b.stencilFrontMesh.matrix.copy(b.instanceGroup.matrixWorld);
    }
  }

  private clearMeshes(): void {
    while (this.rootGroup.children.length > 0) {
      const child = this.rootGroup.children[0];
      if (child instanceof THREE.Mesh) {
        child.onAfterRender = () => {};
      }
      this.rootGroup.remove(child);
    }
    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    this.ownedMaterials.length = 0;
    this.bindings = [];
    this.activeMetadata = [];
  }

  public clear(assemblyRenderer?: AssemblyRenderer): void {
    this.clearMeshes();
    this.activePlaneCount = 0;
    assemblyRenderer?.setClippingPlanes([]);
  }

  public dispose(assemblyRenderer?: AssemblyRenderer): void {
    this.clear(assemblyRenderer);
    this.capGeometry.dispose();
    this.scene.remove(this.rootGroup);
  }
}
