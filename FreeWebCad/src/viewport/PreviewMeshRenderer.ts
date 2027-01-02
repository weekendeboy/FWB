/**
 * 特徵即時預覽半透明黃色網格管線 (PreviewMeshRenderer)
 * File: FreeWebCad/src/viewport/PreviewMeshRenderer.ts
 *
 * 嚴格對齊 SolidWorks 特徵即時預覽外觀：
 * 1. 伸長填料/除料等指令執行中，顯示半透明黃色實體 (#facc15, opacity: 0.65)
 * 2. 邊線以金黃色深線勾勒 (#ca8a04)
 * 3. 不寫入 DocumentTree 或 ShapeRegistry 快取
 * 4. 變更參數時即時置換，並嚴格 dispose 舊幾何顯存
 */

import * as THREE from 'three';
import { TransferableMeshPayload } from '../types/worker-rpc';

export class PreviewMeshRenderer {
  private scene: THREE.Scene;
  private previewGroup: THREE.Group;
  private previewFaceMesh: THREE.Mesh | null = null;
  private previewEdgeLines: THREE.LineSegments | null = null;

  private faceMaterial: THREE.MeshStandardMaterial;
  private edgeMaterial: THREE.LineBasicMaterial;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.previewGroup = new THREE.Group();
    this.previewGroup.name = 'previewMeshGroup';
    this.scene.add(this.previewGroup);

    // SolidWorks 特徵建立預覽黃色材質
    this.faceMaterial = new THREE.MeshStandardMaterial({
      color: 0xfacc15, // yellow-400
      transparent: true,
      opacity: 0.58,
      roughness: 0.4,
      metalness: 0.1,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.edgeMaterial = new THREE.LineBasicMaterial({
      color: 0xca8a04, // yellow-600
      linewidth: 1.5,
      depthTest: true,
    });
  }

  /**
   * 更新或繪製即時預覽幾何體
   */
  public setPreviewPayload(payload: TransferableMeshPayload | null): void {
    this.clear();
    this.resetTransform();

    if (!payload || payload.facePositions.length === 0) return;

    // 1. 表面 Mesh
    const faceGeom = new THREE.BufferGeometry();
    faceGeom.setAttribute('position', new THREE.BufferAttribute(payload.facePositions, 3));
    if (payload.faceNormals.length > 0) {
      faceGeom.setAttribute('normal', new THREE.BufferAttribute(payload.faceNormals, 3));
    } else {
      faceGeom.computeVertexNormals();
    }
    if (payload.faceIndices.length > 0) {
      faceGeom.setIndex(new THREE.BufferAttribute(payload.faceIndices, 1));
    }

    this.previewFaceMesh = new THREE.Mesh(faceGeom, this.faceMaterial);
    this.previewGroup.add(this.previewFaceMesh);

    // 2. 邊界線段
    if (payload.edgePositions.length > 0) {
      const edgeGeom = new THREE.BufferGeometry();
      edgeGeom.setAttribute('position', new THREE.BufferAttribute(payload.edgePositions, 3));
      this.previewEdgeLines = new THREE.LineSegments(edgeGeom, this.edgeMaterial);
      this.previewGroup.add(this.previewEdgeLines);
    }
  }

  /**
   * 清除預覽網格並釋放 GPU 幾何顯存
   */
  /**
   * 60 FPS 即時預覽矩陣變換（供 TransformDraggerGizmo 拖曳期間零 Worker 延遲預覽）
   */
  public setTransform(position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    this.previewGroup.position.copy(position);
    this.previewGroup.quaternion.copy(quaternion);
    this.previewGroup.updateMatrixWorld(true);
  }

  public resetTransform(): void {
    this.previewGroup.position.set(0, 0, 0);
    this.previewGroup.quaternion.identity();
    this.previewGroup.updateMatrixWorld(true);
  }

  public clear(): void {
    if (this.previewFaceMesh) {
      if (this.previewFaceMesh.geometry) {
        this.previewFaceMesh.geometry.dispose();
      }
      this.previewGroup.remove(this.previewFaceMesh);
      this.previewFaceMesh = null;
    }
    if (this.previewEdgeLines) {
      if (this.previewEdgeLines.geometry) {
        this.previewEdgeLines.geometry.dispose();
      }
      this.previewGroup.remove(this.previewEdgeLines);
      this.previewEdgeLines = null;
    }
  }

  public dispose(): void {
    this.clear();
    this.faceMaterial.dispose();
    this.edgeMaterial.dispose();
    this.scene.remove(this.previewGroup);
  }
}
