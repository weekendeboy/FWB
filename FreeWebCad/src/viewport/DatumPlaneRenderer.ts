/**
 * 3D 視埠基準面渲染器與即時動態預覽管線 (DatumPlaneRenderer)
 * File: FreeWebCad/src/viewport/DatumPlaneRenderer.ts
 *
 * 規格說明：
 * 1. 依據 SolidWorks 標準工程風格，在 3D 視埠渲染半透明青藍色矩形面片 (#0ea5e9, opacity: 0.15) 與邊框線段 (#0284c7)
 * 2. 視埠左上角帶有輕量化文字標記 (如「前基準面」、「基準面1」)
 * 3. 依據模型包圍盒尺寸自適應擴展基準面大小 (預設 100 x 100 mm，隨模型動態等比縮放)
 * 4. 支援 PropertyManager 編輯期間的即時動態預覽 (Live Preview, 琥珀色半透明 #f59e0b)
 * 5. 支援視埠互動點選 (Raycast 拾取) 與狀態變色：
 *    - 懸停狀態：橙色邊框 (#f59e0b) 與增亮面片
 *    - 選取狀態：SolidWorks 經典天藍色選取高亮 (#0284c7, opacity 0.35, 邊框 #38bdf8)
 * 6. 嚴格落實 GEMINI.md 鐵律二 GPU 資源釋放規範：所有 BufferGeometry、Material、Texture 100% 安全 Dispose
 */

import * as THREE from 'three';
import { DatumPlaneFeature } from '../types/features';
import { Vector3D, Quaternion, BoundingBox3D } from '../types/math';

export interface DatumPlanePreviewDef {
  position: Vector3D;
  rotation: Quaternion;
  name?: string;
  size?: number;
}

export interface DatumPlaneHitResult {
  planeId: string;
  point: THREE.Vector3;
  distance: number;
}

type PreviewListener = (preview: DatumPlanePreviewDef | null) => void;
const previewListeners = new Set<PreviewListener>();

/**
 * 全域廣播基準面即時動態預覽
 */
export function setDatumPlanePreview(preview: DatumPlanePreviewDef | null): void {
  previewListeners.forEach((listener) => {
    try {
      listener(preview);
    } catch (err) {
      console.warn('Error in datum plane preview listener:', err);
    }
  });
}

/**
 * 訂閱基準面動態預覽事件
 */
export function subscribeDatumPlanePreview(listener: PreviewListener): () => void {
  previewListeners.add(listener);
  return () => {
    previewListeners.delete(listener);
  };
}

/**
 * 安全遞迴釋放 Three.js 群組內所有 Geometry、Material 與 Texture 顯存
 */
function disposeGroupResources(group: THREE.Group): void {
  group.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
      if (child.geometry) {
        child.geometry.dispose();
      }
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => m.dispose());
      } else if (child.material) {
        child.material.dispose();
      }
    } else if (child instanceof THREE.Sprite) {
      if (child.geometry) {
        child.geometry.dispose();
      }
      if (child.material) {
        if (child.material.map) {
          child.material.map.dispose();
        }
        child.material.dispose();
      }
    }
  });
}

/**
 * 建立角落文字 Sprite 標籤
 */
function createPlaneLabelSprite(name: string, isPreview = false): THREE.Sprite | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = 'bold 24px "Segoe UI", -apple-system, BlinkMacSystemFont, Arial, sans-serif';
  ctx.fillStyle = isPreview ? '#fbbf24' : '#38bdf8';
  ctx.fillText(name, 6, 38);

  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;

  const spriteMaterial = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    depthTest: true,
  });

  const sprite = new THREE.Sprite(spriteMaterial);
  sprite.scale.set(24, 6, 1);
  return sprite;
}

export interface PlaneMeshGroupResult {
  group: THREE.Group;
  faceMesh: THREE.Mesh;
  edgeLines: THREE.LineSegments;
  sprite: THREE.Sprite | null;
}

/**
 * 建立單一基準面網格群組 (含透明雙面 Face Mesh、邊框線與角落文字)
 */
function createPlaneMeshGroup(
  width: number,
  height: number,
  name: string,
  isPreview = false
): PlaneMeshGroupResult {
  const group = new THREE.Group();

  // 1. 半透明平面面網格
  const geom = new THREE.PlaneGeometry(width, height);
  const faceMat = new THREE.MeshBasicMaterial({
    color: isPreview ? 0xf59e0b : 0x0ea5e9,
    transparent: true,
    opacity: isPreview ? 0.28 : 0.15,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -0.5,
    polygonOffsetUnits: -0.5,
  });
  const faceMesh = new THREE.Mesh(geom, faceMat);
  faceMesh.userData = { isDatumPlaneFace: true };
  group.add(faceMesh);

  // 2. 邊框線段
  const edgeGeom = new THREE.EdgesGeometry(geom);
  const edgeMat = new THREE.LineBasicMaterial({
    color: isPreview ? 0xfbbf24 : 0x0284c7,
    transparent: true,
    opacity: isPreview ? 0.9 : 0.75,
    depthWrite: false,
  });
  const edgeLines = new THREE.LineSegments(edgeGeom, edgeMat);
  edgeLines.userData = { isDatumPlaneEdge: true };
  group.add(edgeLines);

  // 3. 角落標記名稱 Sprite (置於平面左上角)
  const sprite = createPlaneLabelSprite(name, isPreview);
  if (sprite) {
    sprite.position.set(-width / 2 + 12, height / 2 - 4, 0.05);
    group.add(sprite);
  }

  return { group, faceMesh, edgeLines, sprite };
}

export class DatumPlaneRenderer {
  private scene: THREE.Scene;
  private rootGroup = new THREE.Group();
  private planesGroup = new THREE.Group();
  private previewGroup = new THREE.Group();

  private planeMeshMap = new Map<
    string,
    {
      group: THREE.Group;
      faceMesh: THREE.Mesh;
      edgeLines: THREE.LineSegments;
      sprite: THREE.Sprite | null;
      name: string;
      size: number;
    }
  >();

  private selectedPlaneIds = new Set<string>();
  private hoveredPlaneId: string | null = null;

  private currentSize = 100;
  private unsubscribePreview: (() => void) | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.rootGroup.name = 'DatumPlaneRenderer_Root';
    this.planesGroup.name = 'DatumPlaneRenderer_Planes';
    this.previewGroup.name = 'DatumPlaneRenderer_Preview';

    this.rootGroup.add(this.planesGroup);
    this.rootGroup.add(this.previewGroup);
    this.scene.add(this.rootGroup);

    // 訂閱即時動態預覽事件
    this.unsubscribePreview = subscribeDatumPlanePreview((preview) => {
      this.updatePreview(preview);
    });
  }

  /**
   * 依據模型包圍盒自適應計算基準面尺寸 (空場景預設 100mm；有實體時隨模型比例動態縮放，最小 24mm)
   */
  public computeAdaptiveSize(boundingBox?: BoundingBox3D | null): number {
    if (!boundingBox) return 100;
    const dx = Math.abs(boundingBox.max.x - boundingBox.min.x);
    const dy = Math.abs(boundingBox.max.y - boundingBox.min.y);
    const dz = Math.abs(boundingBox.max.z - boundingBox.min.z);
    const maxDim = Math.max(dx, dy, dz);
    if (maxDim > 0.5) {
      return Math.max(24, Math.min(2000, Math.round(maxDim * 1.25)));
    }
    return 100;
  }

  /**
   * 更新特定基準面的材質色彩 (選取高亮 / 懸停預覽 / 預設常態)
   */
  private updateMeshAppearance(
    faceMesh: THREE.Mesh,
    edgeLines: THREE.LineSegments,
    planeId: string
  ): void {
    const isSelected = this.selectedPlaneIds.has(planeId);
    const isHovered = this.hoveredPlaneId === planeId;

    const faceMat = faceMesh.material as THREE.MeshBasicMaterial;
    const edgeMat = edgeLines.material as THREE.LineBasicMaterial;

    if (isSelected) {
      // SolidWorks 選取色彩：天藍色高亮 (#0284c7), 邊框亮藍 (#38bdf8), opacity 0.35
      faceMat.color.setHex(0x0284c7);
      faceMat.opacity = 0.35;
      edgeMat.color.setHex(0x38bdf8);
      edgeMat.opacity = 1.0;
    } else if (isHovered) {
      // SolidWorks 懸停色彩：溫暖橙色邊框 (#f59e0b), 稍增半透明度
      faceMat.color.setHex(0x0ea5e9);
      faceMat.opacity = 0.25;
      edgeMat.color.setHex(0xf59e0b);
      edgeMat.opacity = 1.0;
    } else {
      // 標準預設色彩：半透明青藍色 (#0ea5e9, opacity 0.15), 邊框深天藍 (#0284c7)
      faceMat.color.setHex(0x0ea5e9);
      faceMat.opacity = 0.15;
      edgeMat.color.setHex(0x0284c7);
      edgeMat.opacity = 0.75;
    }
  }

  /**
   * 設定當前被選取的基準面清單並更新色彩
   */
  public setSelectedPlaneIds(selectedIds: string[]): void {
    this.selectedPlaneIds = new Set(selectedIds);
    for (const [id, item] of this.planeMeshMap.entries()) {
      this.updateMeshAppearance(item.faceMesh, item.edgeLines, id);
    }
  }

  /**
   * 設定當前滑鼠懸停之基準面並更新色彩
   */
  public setHoveredPlaneId(hoveredId: string | null): void {
    if (this.hoveredPlaneId === hoveredId) return;
    this.hoveredPlaneId = hoveredId;
    for (const [id, item] of this.planeMeshMap.entries()) {
      this.updateMeshAppearance(item.faceMesh, item.edgeLines, id);
    }
  }

  /**
   * 射線拾取求交 (Raycast)：檢測滑鼠射線是否擊中任何可見基準面
   */
  public raycast(raycaster: THREE.Raycaster): DatumPlaneHitResult | null {
    if (!this.planesGroup.visible) return null;

    // 確保世界矩陣最新，消除渲染幀間隙求交誤差
    this.rootGroup.updateMatrixWorld(true);

    const hits: DatumPlaneHitResult[] = [];

    for (const [id, item] of this.planeMeshMap.entries()) {
      if (!item.group.visible) continue;
      // 針對雙面 PlaneGeometry 面片執行求交
      const intersects = raycaster.intersectObject(item.faceMesh, false);
      if (intersects.length > 0) {
        hits.push({
          planeId: id,
          point: intersects[0].point,
          distance: intersects[0].distance,
        });
      }
    }

    if (hits.length === 0) return null;
    hits.sort((a, b) => a.distance - b.distance);
    return hits[0];
  }

  /**
   * 同步更新特徵樹中全部基準面幾何
   */
  public updatePlanes(
    planes: DatumPlaneFeature[],
    isGlobalVisible = true,
    boundingBox?: BoundingBox3D | null
  ): void {
    if (!isGlobalVisible) {
      this.planesGroup.visible = false;
      return;
    }
    this.planesGroup.visible = true;

    const newSize = this.computeAdaptiveSize(boundingBox);
    const sizeChanged = Math.abs(newSize - this.currentSize) > 5;
    this.currentSize = newSize;

    const activePlaneIds = new Set<string>();

    for (const plane of planes) {
      activePlaneIds.add(plane.id);
      const isVisible = (plane.isVisible ?? true) && !plane.isSuppressed;

      const existing = this.planeMeshMap.get(plane.id);
      if (existing) {
        if (!isVisible) {
          existing.group.visible = false;
          continue;
        }

        // 若尺寸或名稱發生改變，重建網格
        if (sizeChanged || existing.name !== plane.name || existing.size !== this.currentSize) {
          this.planesGroup.remove(existing.group);
          disposeGroupResources(existing.group);

          const { group, faceMesh, edgeLines, sprite } = createPlaneMeshGroup(
            this.currentSize,
            this.currentSize,
            plane.name,
            false
          );
          group.position.set(
            plane.placement.position.x,
            plane.placement.position.y,
            plane.placement.position.z
          );
          group.quaternion.set(
            plane.placement.rotation.x,
            plane.placement.rotation.y,
            plane.placement.rotation.z,
            plane.placement.rotation.w
          );
          group.visible = true;
          this.planesGroup.add(group);
          this.updateMeshAppearance(faceMesh, edgeLines, plane.id);
          this.planeMeshMap.set(plane.id, {
            group,
            faceMesh,
            edgeLines,
            sprite,
            name: plane.name,
            size: this.currentSize,
          });
        } else {
          // 僅位姿更新
          existing.group.position.set(
            plane.placement.position.x,
            plane.placement.position.y,
            plane.placement.position.z
          );
          existing.group.quaternion.set(
            plane.placement.rotation.x,
            plane.placement.rotation.y,
            plane.placement.rotation.z,
            plane.placement.rotation.w
          );
          existing.group.visible = true;
          this.updateMeshAppearance(existing.faceMesh, existing.edgeLines, plane.id);
        }
      } else if (isVisible) {
        // 新建基準面網格
        const { group, faceMesh, edgeLines, sprite } = createPlaneMeshGroup(
          this.currentSize,
          this.currentSize,
          plane.name,
          false
        );
        group.position.set(
          plane.placement.position.x,
          plane.placement.position.y,
          plane.placement.position.z
        );
        group.quaternion.set(
          plane.placement.rotation.x,
          plane.placement.rotation.y,
          plane.placement.rotation.z,
          plane.placement.rotation.w
        );
        group.visible = true;
        this.planesGroup.add(group);
        this.updateMeshAppearance(faceMesh, edgeLines, plane.id);
        this.planeMeshMap.set(plane.id, {
          group,
          faceMesh,
          edgeLines,
          sprite,
          name: plane.name,
          size: this.currentSize,
        });
      }
    }

    // 清理已被刪除的基準面網格
    for (const [id, item] of this.planeMeshMap.entries()) {
      if (!activePlaneIds.has(id)) {
        this.planesGroup.remove(item.group);
        disposeGroupResources(item.group);
        this.planeMeshMap.delete(id);
      }
    }
  }

  /**
   * 即時預覽基準面 (Live Preview)
   */
  public updatePreview(preview: DatumPlanePreviewDef | null): void {
    // 釋放舊預覽網格
    while (this.previewGroup.children.length > 0) {
      const child = this.previewGroup.children[0];
      this.previewGroup.remove(child);
      if (child instanceof THREE.Group) {
        disposeGroupResources(child);
      }
    }

    if (!preview) {
      this.previewGroup.visible = false;
      return;
    }

    const previewSize = preview.size ?? this.currentSize;
    const { group: previewMesh } = createPlaneMeshGroup(
      previewSize,
      previewSize,
      preview.name || '預覽基準面',
      true
    );

    previewMesh.position.set(preview.position.x, preview.position.y, preview.position.z);
    previewMesh.quaternion.set(
      preview.rotation.x,
      preview.rotation.y,
      preview.rotation.z,
      preview.rotation.w
    );

    this.previewGroup.add(previewMesh);
    this.previewGroup.visible = true;
  }

  /**
   * 釋放全部渲染器資源
   */
  public dispose(): void {
    if (this.unsubscribePreview) {
      this.unsubscribePreview();
      this.unsubscribePreview = null;
    }

    // 釋放所有基準面網格
    for (const item of this.planeMeshMap.values()) {
      this.planesGroup.remove(item.group);
      disposeGroupResources(item.group);
    }
    this.planeMeshMap.clear();

    // 釋放預覽網格
    while (this.previewGroup.children.length > 0) {
      const child = this.previewGroup.children[0];
      this.previewGroup.remove(child);
      if (child instanceof THREE.Group) {
        disposeGroupResources(child);
      }
    }

    this.scene.remove(this.rootGroup);
  }
}
