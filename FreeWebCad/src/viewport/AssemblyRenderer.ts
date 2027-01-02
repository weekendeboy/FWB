/**
 * Three.js 組合件共享幾何渲染器 (Scheme A: 共用 BufferGeometry + MeshBVH 的獨立 THREE.Mesh)
 * File: FreeWebCad/src/viewport/AssemblyRenderer.ts
 *
 * 設計依據 docs/reports/phase4-assembly-architecture-research.md §1.2：
 * 1. 相同原型 (contentHash) 僅上傳 1 份 VBO/IBO 與建構 1 份 MeshBVH (indirect: true)。
 * 2. 每實例為獨立 THREE.Group / THREE.Mesh，支援 O(1) 顯隱、獨立外觀/Ghost、單實例單面高亮與未來多色 Stencil 剖面。
 * 3. 引用計數管理 BufferGeometry 與 Material Pool：移除單一實例絕不銷毀仍在共用的幾何；僅 refCount===0 或 dispose() 時釋放 GPU 資源。
 */

import * as THREE from 'three';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import type { AssemblyComponentInstance, AssemblyPartPrototype } from '../types/assembly';
import type { BoundingBox3D, Quaternion, Vector3D } from '../types/math';
import type { TopoShapeType } from '../types/tnp';
import type { SelectionMode, ViewportStyle } from '../types/viewport';
import type { SubShapePrimitiveRange, TransferableMeshPayload } from '../types/worker-rpc';
import { buildSubShapeRangeMap, findSubShapeRangeByPrimitive } from '../utils/subShapeRangeLookup';
import {
  appendEdgeSegments,
  appendFaceTriangles,
  appendVertexPoint,
  createHighlightLayers,
  disposeHighlightLayers,
  updateOverlayGeometry,
  type HighlightLayers,
} from './raycast/highlightMeshBuilder';
import { computeWorldPickThreshold } from './raycast/raycastThreshold';
import { ExplodeTrailRenderer } from './ExplodeTrailRenderer';
import type { ExplodeTrailSegment } from '../utils/explodedView';
import type { Matrix4x4 } from '../types/math';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

export interface PrototypeGpuEntry {
  contentHash: string;
  faceGeometry: THREE.BufferGeometry;
  edgeGeometry: THREE.BufferGeometry;
  vertexGeometry: THREE.BufferGeometry;
  localBoundingBox: BoundingBox3D;
  refCount: number;
}

interface PooledMaterialEntry {
  key: string;
  material: THREE.MeshStandardMaterial;
  refCount: number;
}

export interface AssemblyInstanceObject extends THREE.Group {
  userData: {
    isAssemblyInstance: true;
    isModelMeshGroup: true;
    instanceId: string;
    contentHash: string;
    partDocumentId: string;
    featureId: string;
    materialKey: string;
  };
  faceMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  edgeLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  vertexPoints: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
}

export interface AssemblyRaycastHit {
  instanceId: string;
  contentHash: string;
  partDocumentId: string;
  subType: TopoShapeType;
  localIndex: number;
  point: THREE.Vector3;
  normal?: THREE.Vector3;
  distance: number;
  instanceGroup: AssemblyInstanceObject;
}

export interface AssemblyRendererStats {
  prototypeGeometryCount: number;
  instanceCount: number;
  materialPoolSize: number;
}

function rgbTupleToHex(color?: [number, number, number]): number {
  if (!color) return 0xc0c8d0;
  const r = Math.max(0, Math.min(255, Math.round(color[0] <= 1 ? color[0] * 255 : color[0])));
  const g = Math.max(0, Math.min(255, Math.round(color[1] <= 1 ? color[1] * 255 : color[1])));
  const b = Math.max(0, Math.min(255, Math.round(color[2] <= 1 ? color[2] * 255 : color[2])));
  return (r << 16) | (g << 8) | b;
}

function disposeSingleGeometry(geom: THREE.BufferGeometry): void {
  if (typeof geom.disposeBoundsTree === 'function') {
    try {
      geom.disposeBoundsTree();
    } catch {
      // Safe guard if boundsTree was never built
    }
  }
  geom.dispose();
  if (geom.userData) {
    geom.userData.faceIdMap = undefined;
    geom.userData.faceRanges = undefined;
    geom.userData.faceRangeMap = undefined;
    geom.userData.edgeIdMap = undefined;
    geom.userData.edgeRanges = undefined;
    geom.userData.edgeRangeMap = undefined;
  }
}

export class AssemblyRenderer {
  private readonly scene: THREE.Scene;
  private readonly rootGroup: THREE.Group;
  private readonly prototypes = new Map<string, PrototypeGpuEntry>();
  private readonly instances = new Map<string, AssemblyInstanceObject>();
  private readonly materialPool = new Map<string, PooledMaterialEntry>();
  private readonly sharedEdgeMaterial: THREE.LineBasicMaterial;
  private readonly sharedSelectedEdgeMaterial: THREE.LineBasicMaterial;
  private readonly sharedConflictEdgeMaterial: THREE.LineBasicMaterial;
  private readonly sharedVertexMaterial: THREE.PointsMaterial;
  private readonly highlightLayers: HighlightLayers;
  private readonly interferenceGroup: THREE.Group;
  private readonly interferenceMaterial: THREE.MeshStandardMaterial;
  private readonly explodeTrailRenderer: ExplodeTrailRenderer;
  private explodeOverrides = new Map<string, Matrix4x4>();
  private readonly raycaster: THREE.Raycaster;
  private readonly tempBox = new THREE.Box3();
  private readonly tempMatrix = new THREE.Matrix4();
  private readonly tempQuat = new THREE.Quaternion();
  private readonly tempVec = new THREE.Vector3();
  private readonly tempScale = new THREE.Vector3();
  private activeClippingPlanes: THREE.Plane[] = [];
  private conflictingInstanceIds = new Set<string>();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'AssemblyRootGroup';
    this.scene.add(this.rootGroup);

    this.sharedEdgeMaterial = new THREE.LineBasicMaterial({
      color: 0x243342,
      linewidth: 1,
      depthTest: true,
    });
    this.sharedSelectedEdgeMaterial = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      linewidth: 1,
      depthTest: true,
    });
    this.sharedConflictEdgeMaterial = new THREE.LineBasicMaterial({
      color: 0xfb7185,
      linewidth: 1,
      depthTest: true,
    });
    this.sharedVertexMaterial = new THREE.PointsMaterial({
      color: 0x0284c7,
      size: 6,
      sizeAttenuation: false,
      depthTest: true,
    });

    this.interferenceGroup = new THREE.Group();
    this.interferenceGroup.name = 'AssemblyInterferenceGroup';
    this.rootGroup.add(this.interferenceGroup);
    this.explodeTrailRenderer = new ExplodeTrailRenderer();
    this.rootGroup.add(this.explodeTrailRenderer.group);
    this.interferenceMaterial = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0x7f1d1d,
      emissiveIntensity: 0.45,
      transparent: true,
      opacity: 0.65,
      roughness: 0.3,
      metalness: 0.05,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    this.highlightLayers = createHighlightLayers(this.rootGroup as unknown as THREE.Scene);
    this.raycaster = new THREE.Raycaster();
    (this.raycaster as THREE.Raycaster & { firstHitOnly?: boolean }).firstHitOnly = true;
  }

  public setVisible(visible: boolean): void {
    this.rootGroup.visible = visible;
    if (!visible) {
      this.clearHighlights();
    }
  }

  public getRootGroup(): THREE.Group {
    return this.rootGroup;
  }

  public getInstanceObject(instanceId: string): AssemblyInstanceObject | undefined {
    return this.instances.get(instanceId);
  }

  public getStats(): AssemblyRendererStats {
    return {
      prototypeGeometryCount: this.prototypes.size,
      instanceCount: this.instances.size,
      materialPoolSize: this.materialPool.size,
    };
  }

  private createPrototypeGpuEntry(
    contentHash: string,
    payload: TransferableMeshPayload
  ): PrototypeGpuEntry {
    const faceGeometry = new THREE.BufferGeometry();
    faceGeometry.setAttribute('position', new THREE.BufferAttribute(payload.facePositions, 3));
    if (payload.faceNormals.length === payload.facePositions.length) {
      faceGeometry.setAttribute('normal', new THREE.BufferAttribute(payload.faceNormals, 3));
    } else if (payload.facePositions.length > 0) {
      faceGeometry.computeVertexNormals();
    }
    if (payload.faceIndices.length > 0) {
      faceGeometry.setIndex(new THREE.BufferAttribute(payload.faceIndices, 1));
    }
    faceGeometry.userData.faceIdMap = payload.faceIdMap;
    if (payload.faceRanges && payload.faceRanges.length > 0) {
      faceGeometry.userData.faceRanges = payload.faceRanges;
      faceGeometry.userData.faceRangeMap = buildSubShapeRangeMap(payload.faceRanges);
    }
    if (payload.facePositions.length > 0 && payload.faceIndices.length > 0) {
      faceGeometry.computeBoundingBox();
      faceGeometry.computeBoundingSphere();
      try {
        (faceGeometry as THREE.BufferGeometry & { computeBoundsTree: (opts?: { indirect?: boolean }) => void }).computeBoundsTree({
          indirect: true,
        });
      } catch {
        // Headless fallback
      }
    }

    const edgeGeometry = new THREE.BufferGeometry();
    edgeGeometry.setAttribute('position', new THREE.BufferAttribute(payload.edgePositions, 3));
    edgeGeometry.userData.edgeIdMap = payload.edgeIdMap;
    if (payload.edgeRanges && payload.edgeRanges.length > 0) {
      edgeGeometry.userData.edgeRanges = payload.edgeRanges;
      edgeGeometry.userData.edgeRangeMap = buildSubShapeRangeMap(payload.edgeRanges);
    }
    if (payload.edgePositions.length > 0) {
      edgeGeometry.computeBoundingSphere();
    }

    const vertexGeometry = new THREE.BufferGeometry();
    vertexGeometry.setAttribute('position', new THREE.BufferAttribute(payload.vertexPositions, 3));
    if (payload.vertexPositions.length > 0) {
      vertexGeometry.computeBoundingSphere();
    }

    return {
      contentHash,
      faceGeometry,
      edgeGeometry,
      vertexGeometry,
      localBoundingBox: payload.boundingBox,
      refCount: 0,
    };
  }

  private acquirePrototype(
    contentHash: string,
    proto: AssemblyPartPrototype
  ): PrototypeGpuEntry | null {
    let entry = this.prototypes.get(contentHash);
    if (!entry) {
      if (!proto.meshPayload) return null;
      entry = this.createPrototypeGpuEntry(contentHash, proto.meshPayload);
      this.prototypes.set(contentHash, entry);
    }
    entry.refCount += 1;
    return entry;
  }

  private releasePrototype(contentHash: string): void {
    const entry = this.prototypes.get(contentHash);
    if (!entry) return;
    entry.refCount = Math.max(0, entry.refCount - 1);
    if (entry.refCount === 0) {
      disposeSingleGeometry(entry.faceGeometry);
      disposeSingleGeometry(entry.edgeGeometry);
      disposeSingleGeometry(entry.vertexGeometry);
      this.prototypes.delete(contentHash);
    }
  }

  private acquireMaterial(
    colorHex: number,
    opacity: number,
    wireframe: boolean,
    selected: boolean,
    conflicting = false
  ): { key: string; material: THREE.MeshStandardMaterial } {
    const effectiveHex = conflicting ? 0xf43f5e : selected ? 0x7dd3fc : colorHex;
    const isTransparent = opacity < 0.999;
    const key = `${effectiveHex.toString(16)}_${opacity.toFixed(3)}_${wireframe ? 1 : 0}`;
    let entry = this.materialPool.get(key);
    if (!entry) {
      const material = new THREE.MeshStandardMaterial({
        color: effectiveHex,
        roughness: 0.35,
        metalness: 0.2,
        transparent: isTransparent,
        opacity,
        wireframe,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        clippingPlanes: this.activeClippingPlanes,
      });
      entry = { key, material, refCount: 0 };
      this.materialPool.set(key, entry);
    } else if (materialHasStaleClipping(entry.material, this.activeClippingPlanes)) {
      entry.material.clippingPlanes = this.activeClippingPlanes;
      entry.material.needsUpdate = true;
    }
    entry.refCount += 1;
    return { key, material: entry.material };
  }

  public setClippingPlanes(planes: THREE.Plane[]): void {
    this.activeClippingPlanes = planes.slice();
    for (const entry of this.materialPool.values()) {
      entry.material.clippingPlanes = this.activeClippingPlanes;
      entry.material.needsUpdate = true;
    }
    this.sharedEdgeMaterial.clippingPlanes = this.activeClippingPlanes;
    this.sharedEdgeMaterial.needsUpdate = true;
    this.sharedSelectedEdgeMaterial.clippingPlanes = this.activeClippingPlanes;
    this.sharedSelectedEdgeMaterial.needsUpdate = true;
    this.sharedConflictEdgeMaterial.clippingPlanes = this.activeClippingPlanes;
    this.sharedConflictEdgeMaterial.needsUpdate = true;
  }

  public setConflictingInstances(instanceIds: string[]): void {
    this.conflictingInstanceIds = new Set(instanceIds);
  }

  public getActiveInstanceRenderEntries(): Array<{
    instanceId: string;
    group: AssemblyInstanceObject;
    colorHex: number;
    localBoundingBox: BoundingBox3D;
  }> {
    const out: Array<{
      instanceId: string;
      group: AssemblyInstanceObject;
      colorHex: number;
      localBoundingBox: BoundingBox3D;
    }> = [];
    for (const [id, group] of this.instances.entries()) {
      if (!group.visible) continue;
      const proto = this.prototypes.get(group.userData.contentHash);
      if (!proto) continue;
      const mat = group.faceMesh.material;
      out.push({
        instanceId: id,
        group,
        colorHex: mat.color.getHex(),
        localBoundingBox: proto.localBoundingBox,
      });
    }
    return out;
  }

  public setInterferenceMeshes(payloads: TransferableMeshPayload[]): void {
    this.clearInterferenceMeshes();
    for (const payload of payloads) {
      if (!payload.facePositions || payload.facePositions.length === 0) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(payload.facePositions, 3));
      if (payload.faceNormals && payload.faceNormals.length === payload.facePositions.length) {
        geom.setAttribute('normal', new THREE.BufferAttribute(payload.faceNormals, 3));
      } else {
        geom.computeVertexNormals();
      }
      if (payload.faceIndices && payload.faceIndices.length > 0) {
        geom.setIndex(new THREE.BufferAttribute(payload.faceIndices, 1));
      }
      const mesh = new THREE.Mesh(geom, this.interferenceMaterial);
      mesh.renderOrder = 5;
      this.interferenceGroup.add(mesh);
    }
  }

  public clearInterferenceMeshes(): void {
    while (this.interferenceGroup.children.length > 0) {
      const child = this.interferenceGroup.children[0] as THREE.Mesh;
      this.interferenceGroup.remove(child);
      if (child.geometry) {
        child.geometry.dispose();
      }
    }
  }

  private releaseMaterial(key: string): void {
    const entry = this.materialPool.get(key);
    if (!entry) return;
    entry.refCount = Math.max(0, entry.refCount - 1);
    if (entry.refCount === 0) {
      entry.material.dispose();
      this.materialPool.delete(key);
    }
  }

  public syncInstances(
    instances: Record<string, AssemblyComponentInstance>,
    prototypes: Record<string, AssemblyPartPrototype>,
    viewportStyle: ViewportStyle,
    selectionMode: SelectionMode,
    selectedInstanceIds: string[]
  ): void {
    const selectedSet = new Set(selectedInstanceIds);
    const activeIds = new Set(Object.keys(instances));

    // 1. 移除已刪除或原型變更的實例
    for (const [id, group] of Array.from(this.instances.entries())) {
      const inst = instances[id];
      const nextHash = inst?.contentHash ?? inst?.partDocumentId;
      if (!activeIds.has(id) || nextHash !== group.userData.contentHash) {
        this.rootGroup.remove(group);
        this.releaseMaterial(group.userData.materialKey);
        this.releasePrototype(group.userData.contentHash);
        this.instances.delete(id);
      }
    }

    // 2. 新增或更新實例
    const isWireframe = viewportStyle === 'WIREFRAME';
    const showEdges = viewportStyle === 'SHADED_EDGES' || viewportStyle === 'HIDDEN_EDGES' || isWireframe;
    const showVertices = selectionMode === 'VERTEX';

    for (const inst of Object.values(instances)) {
      const hash = inst.contentHash ?? inst.partDocumentId;
      const proto = prototypes[hash];
      const isSelected = selectedSet.has(inst.instanceId);
      const isConflicting =
        inst.dofStatus === 'OVER_DEFINED' || this.conflictingInstanceIds.has(inst.instanceId);
      const isHidden = inst.isSuppressed === true || inst.isVisible === false;
      const opacity = inst.opacity ?? 1.0;
      const baseColor = rgbTupleToHex(inst.color);

      let group = this.instances.get(inst.instanceId);
      if (!group) {
        if (!proto || !proto.meshPayload) continue;
        const gpuEntry = this.acquirePrototype(hash, proto);
        if (!gpuEntry) continue;

        const matRef = this.acquireMaterial(baseColor, opacity, isWireframe, isSelected, isConflicting);
        group = new THREE.Group() as AssemblyInstanceObject;
        group.name = `AsmInstance_${inst.instanceId}`;
        group.userData = {
          isAssemblyInstance: true,
          isModelMeshGroup: true,
          instanceId: inst.instanceId,
          contentHash: hash,
          partDocumentId: inst.partDocumentId,
          featureId: inst.instanceId,
          materialKey: matRef.key,
        };

        const faceMesh = new THREE.Mesh(gpuEntry.faceGeometry, matRef.material);
        faceMesh.name = `${inst.instanceId}_faces`;
        const edgeLines = new THREE.LineSegments(
          gpuEntry.edgeGeometry,
          isConflicting
            ? this.sharedConflictEdgeMaterial
            : isSelected
            ? this.sharedSelectedEdgeMaterial
            : this.sharedEdgeMaterial
        );
        edgeLines.name = `${inst.instanceId}_edges`;
        const vertexPoints = new THREE.Points(gpuEntry.vertexGeometry, this.sharedVertexMaterial);
        vertexPoints.name = `${inst.instanceId}_vertices`;

        group.faceMesh = faceMesh;
        group.edgeLines = edgeLines;
        group.vertexPoints = vertexPoints;
        group.add(faceMesh, edgeLines, vertexPoints);
        this.rootGroup.add(group);
        this.instances.set(inst.instanceId, group);
      } else {
        // 更新材質池參考 (顏色 / 選取 / 衝突 / 透明度 / 線框改變時)
        const wantKey = `${(isConflicting ? 0xf43f5e : isSelected ? 0x7dd3fc : baseColor).toString(16)}_${opacity.toFixed(3)}_${isWireframe ? 1 : 0}`;
        if (wantKey !== group.userData.materialKey) {
          const nextMat = this.acquireMaterial(baseColor, opacity, isWireframe, isSelected, isConflicting);
          this.releaseMaterial(group.userData.materialKey);
          group.faceMesh.material = nextMat.material;
          group.userData.materialKey = nextMat.key;
        }
      }

      group.visible = !isHidden;
      group.faceMesh.visible = !isWireframe;
      group.edgeLines.visible = showEdges;
      group.edgeLines.material = isConflicting
        ? this.sharedConflictEdgeMaterial
        : isSelected
        ? this.sharedSelectedEdgeMaterial
        : this.sharedEdgeMaterial;
      group.vertexPoints.visible = showVertices;

      // 更新剛體矩陣 (若有非破壞性爆炸覆寫則優先套用渲染覆寫矩陣)
      const renderMat = this.explodeOverrides.get(inst.instanceId) ?? inst.transformMatrix;
      this.tempMatrix.fromArray(renderMat);
      this.tempMatrix.decompose(this.tempVec, this.tempQuat, this.tempScale);
      group.position.copy(this.tempVec);
      group.quaternion.copy(this.tempQuat);
      group.scale.set(1, 1, 1);
      group.updateMatrixWorld(true);
    }
  }

  /**
   * 套用非破壞性爆炸視圖覆寫矩陣與虛線軌跡線 (絕不改寫 Store 名義位姿)
   */
  public setExplodeOverrides(
    overrides: Record<string, Matrix4x4>,
    trails: ExplodeTrailSegment[] = []
  ): void {
    this.explodeOverrides.clear();
    for (const [id, mat] of Object.entries(overrides)) {
      this.explodeOverrides.set(id, mat);
      const group = this.instances.get(id);
      if (!group) continue;
      this.tempMatrix.fromArray(mat);
      this.tempMatrix.decompose(this.tempVec, this.tempQuat, this.tempScale);
      group.position.copy(this.tempVec);
      group.quaternion.copy(this.tempQuat);
      group.scale.set(1, 1, 1);
      group.updateMatrixWorld(true);
    }
    this.explodeTrailRenderer.updateTrails(trails);
  }

  public clearExplodeOverrides(instances?: Record<string, AssemblyComponentInstance>): void {
    const affected = Array.from(this.explodeOverrides.keys());
    this.explodeOverrides.clear();
    this.explodeTrailRenderer.clearGeometry();
    if (!instances) return;
    for (const id of affected) {
      const inst = instances[id];
      const group = this.instances.get(id);
      if (!inst || !group) continue;
      this.tempMatrix.fromArray(inst.transformMatrix);
      this.tempMatrix.decompose(this.tempVec, this.tempQuat, this.tempScale);
      group.position.copy(this.tempVec);
      group.quaternion.copy(this.tempQuat);
      group.scale.set(1, 1, 1);
      group.updateMatrixWorld(true);
    }
  }

  /**
   * 60 FPS 拖曳直寫 Three.js Object3D 矩陣 (完全繞過 React / Zustand)
   */
  public applyInstanceTransformDirect(
    instanceId: string,
    position: Vector3D,
    quaternion: Quaternion
  ): void {
    const group = this.instances.get(instanceId);
    if (!group) return;
    group.position.set(position.x, position.y, position.z);
    group.quaternion.set(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
    group.updateMatrixWorld(true);
  }

  /**
   * 兩階段寬窄拾取：Stage 1 World AABB 粗篩 -> Stage 2 共用 MeshBVH firstHitOnly 精準追蹤
   */
  public raycast(
    mouseNDC: THREE.Vector2,
    camera: THREE.Camera,
    selectionMode: SelectionMode,
    viewportHeightPx = 600
  ): AssemblyRaycastHit | null {
    if (!this.rootGroup.visible || this.instances.size === 0) return null;

    this.raycaster.setFromCamera(mouseNDC, camera);
    const candidates: AssemblyInstanceObject[] = [];

    for (const group of this.instances.values()) {
      if (!group.visible) continue;
      const proto = this.prototypes.get(group.userData.contentHash);
      if (!proto) continue;
      this.tempBox.min.set(
        proto.localBoundingBox.min.x,
        proto.localBoundingBox.min.y,
        proto.localBoundingBox.min.z
      );
      this.tempBox.max.set(
        proto.localBoundingBox.max.x,
        proto.localBoundingBox.max.y,
        proto.localBoundingBox.max.z
      );
      this.tempBox.applyMatrix4(group.matrixWorld);
      this.tempBox.expandByScalar(1.0);
      if (this.raycaster.ray.intersectsBox(this.tempBox)) {
        candidates.push(group);
      }
    }

    if (candidates.length === 0) return null;

    // 取得最近遮擋實體面距離
    const faceMeshes = candidates.map((g) => g.faceMesh).filter((m) => m.visible);
    const faceHits = faceMeshes.length > 0 ? this.raycaster.intersectObjects(faceMeshes, false) : [];
    const closestFaceHit = faceHits[0];

    // 若處於 EDGE / VERTEX 模式，先測線或點並套用背面遮擋保護
    if (selectionMode === 'EDGE') {
      const edgeObjs = candidates.map((g) => g.edgeLines).filter((l) => l.visible);
      const refDist = closestFaceHit?.point ?? camera.position;
      this.raycaster.params.Line = {
        threshold: computeWorldPickThreshold(camera, refDist, 6, viewportHeightPx),
      };
      const edgeHits = this.raycaster.intersectObjects(edgeObjs, false);
      for (const hit of edgeHits) {
        if (closestFaceHit && hit.distance > closestFaceHit.distance + 0.5) continue;
        const group = hit.object.parent as AssemblyInstanceObject | null;
        if (!group) continue;
        const subIndex = this.resolveEdgeIndex(group.edgeLines.geometry, hit.index);
        return {
          instanceId: group.userData.instanceId,
          contentHash: group.userData.contentHash,
          partDocumentId: group.userData.partDocumentId,
          subType: 'EDGE',
          localIndex: subIndex,
          point: hit.point.clone(),
          distance: hit.distance,
          instanceGroup: group,
        };
      }
    }

    if (selectionMode === 'VERTEX') {
      const ptObjs = candidates.map((g) => g.vertexPoints).filter((p) => p.visible);
      const refDist = closestFaceHit?.point ?? camera.position;
      this.raycaster.params.Points = {
        threshold: computeWorldPickThreshold(camera, refDist, 8, viewportHeightPx),
      };
      const ptHits = this.raycaster.intersectObjects(ptObjs, false);
      for (const hit of ptHits) {
        if (closestFaceHit && hit.distance > closestFaceHit.distance + 0.5) continue;
        const group = hit.object.parent as AssemblyInstanceObject | null;
        if (!group) continue;
        return {
          instanceId: group.userData.instanceId,
          contentHash: group.userData.contentHash,
          partDocumentId: group.userData.partDocumentId,
          subType: 'VERTEX',
          localIndex: hit.index ?? 0,
          point: hit.point.clone(),
          distance: hit.distance,
          instanceGroup: group,
        };
      }
    }

    if (closestFaceHit) {
      const group = closestFaceHit.object.parent as AssemblyInstanceObject | null;
      if (group) {
        const subIndex = this.resolveFaceIndex(group.faceMesh.geometry, closestFaceHit.faceIndex);
        return {
          instanceId: group.userData.instanceId,
          contentHash: group.userData.contentHash,
          partDocumentId: group.userData.partDocumentId,
          subType: 'FACE',
          localIndex: subIndex,
          point: closestFaceHit.point.clone(),
          normal: closestFaceHit.face?.normal
            ?.clone()
            .transformDirection(group.matrixWorld),
          distance: closestFaceHit.distance,
          instanceGroup: group,
        };
      }
    }

    return null;
  }

  private resolveFaceIndex(geometry: THREE.BufferGeometry, faceIndex?: number | null): number {
    if (typeof faceIndex !== 'number' || faceIndex < 0) return 0;
    const ranges = geometry.userData?.faceRanges as readonly SubShapePrimitiveRange[] | undefined;
    if (ranges && ranges.length > 0) {
      const found = findSubShapeRangeByPrimitive(ranges, faceIndex);
      if (found) return found.id;
    }
    const map = geometry.userData?.faceIdMap as Uint32Array | undefined;
    if (map && faceIndex < map.length) return map[faceIndex];
    return 0;
  }

  private resolveEdgeIndex(geometry: THREE.BufferGeometry, vertexIndex?: number): number {
    if (typeof vertexIndex !== 'number' || vertexIndex < 0) return 0;
    const segIdx = Math.floor(vertexIndex / 2);
    const ranges = geometry.userData?.edgeRanges as readonly SubShapePrimitiveRange[] | undefined;
    if (ranges && ranges.length > 0) {
      const found = findSubShapeRangeByPrimitive(ranges, segIdx);
      if (found) return found.id;
    }
    const map = geometry.userData?.edgeIdMap as Uint32Array | undefined;
    if (map && segIdx < map.length) return map[segIdx];
    return 0;
  }

  public setHoverHit(hit: AssemblyRaycastHit | null): void {
    const facePos: number[] = [];
    const faceIndices: number[] = [];
    const edgePos: number[] = [];
    const ptPos: number[] = [];

    if (hit) {
      hit.instanceGroup.updateMatrixWorld(true);
      if (hit.subType === 'FACE') {
        appendFaceTriangles(
          hit.instanceGroup.faceMesh,
          hit.localIndex,
          facePos,
          faceIndices,
          0,
          true
        );
      } else if (hit.subType === 'EDGE') {
        appendEdgeSegments(hit.instanceGroup.edgeLines, hit.localIndex, edgePos, true);
      } else if (hit.subType === 'VERTEX') {
        appendVertexPoint(hit.instanceGroup.vertexPoints, hit.localIndex, ptPos);
      }
    }

    updateOverlayGeometry(this.highlightLayers.highlightFaceMesh, facePos, faceIndices);
    this.highlightLayers.highlightFaceMesh.visible = facePos.length > 0;
    updateOverlayGeometry(this.highlightLayers.highlightEdgeLine, edgePos);
    this.highlightLayers.highlightEdgeLine.visible = edgePos.length > 0;
    updateOverlayGeometry(this.highlightLayers.highlightPoint, ptPos);
    this.highlightLayers.highlightPoint.visible = ptPos.length > 0;
  }

  public clearHighlights(): void {
    this.setHoverHit(null);
    updateOverlayGeometry(this.highlightLayers.selectedFaceMesh, []);
    this.highlightLayers.selectedFaceMesh.visible = false;
    updateOverlayGeometry(this.highlightLayers.selectedEdgeLines, []);
    this.highlightLayers.selectedEdgeLines.visible = false;
    updateOverlayGeometry(this.highlightLayers.selectedPoints, []);
    this.highlightLayers.selectedPoints.visible = false;
  }

  public dispose(): void {
    this.clearHighlights();
    this.clearInterferenceMeshes();
    this.explodeOverrides.clear();
    this.explodeTrailRenderer.dispose();
    this.rootGroup.remove(this.explodeTrailRenderer.group);
    this.interferenceMaterial.dispose();
    this.rootGroup.remove(this.interferenceGroup);
    disposeHighlightLayers(this.highlightLayers);

    for (const group of this.instances.values()) {
      this.rootGroup.remove(group);
    }
    this.instances.clear();

    for (const entry of this.prototypes.values()) {
      disposeSingleGeometry(entry.faceGeometry);
      disposeSingleGeometry(entry.edgeGeometry);
      disposeSingleGeometry(entry.vertexGeometry);
    }
    this.prototypes.clear();

    for (const entry of this.materialPool.values()) {
      entry.material.dispose();
    }
    this.materialPool.clear();

    this.sharedEdgeMaterial.dispose();
    this.sharedSelectedEdgeMaterial.dispose();
    this.sharedConflictEdgeMaterial.dispose();
    this.sharedVertexMaterial.dispose();
    this.scene.remove(this.rootGroup);
  }
}

function materialHasStaleClipping(
  mat: THREE.MeshStandardMaterial,
  planes: THREE.Plane[]
): boolean {
  const cur = mat.clippingPlanes ?? [];
  if (cur.length !== planes.length) return true;
  for (let i = 0; i < planes.length; i++) {
    if (cur[i] !== planes[i]) return true;
  }
  return false;
}
