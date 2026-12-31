/**
 * SolidWorks 左下角 XYZ 座標軸球指示器 (CoordinateGizmo)
 * File: FreeWebCad/src/viewport/CoordinateGizmo.ts
 *
 * 規格：
 * 1. 視埠左下角顯示經典 CAD 座標軸系 (X: 紅色, Y: 綠色, Z: 藍色)
 * 2. 隨同主相機旋轉姿態同步連動
 * 3. 點擊座標軸箭頭或端點可切換對應方向視角
 * 4. 資源 100% 釋放
 */

import * as THREE from 'three';
import { ViewOrientation } from '../types/viewport';

export interface CoordinateGizmoOptions {
  size?: number;
  onAxisClick?: (orientation: ViewOrientation) => void;
}

export class CoordinateGizmo {
  private scene: THREE.Scene;
  private camera: THREE.OrthographicCamera;
  private mainCamera: THREE.PerspectiveCamera;
  private onAxisClick?: (orientation: ViewOrientation) => void;

  public size: number;
  private bottomOffset = 16;
  private raycaster = new THREE.Raycaster();
  private mouse = new THREE.Vector2();

  private xArrow: THREE.Mesh;
  private yArrow: THREE.Mesh;
  private zArrow: THREE.Mesh;
  private originBall: THREE.Mesh;

  private materials: THREE.Material[] = [];
  private geometries: THREE.BufferGeometry[] = [];

  constructor(
    mainCamera: THREE.PerspectiveCamera,
    options: CoordinateGizmoOptions = {}
  ) {
    this.mainCamera = mainCamera;
    this.size = options.size ?? 96;
    this.onAxisClick = options.onAxisClick;

    this.scene = new THREE.Scene();

    // 正交相機觀察 Gizmo 原點
    const aspect = 1;
    const frustumSize = 3.5;
    this.camera = new THREE.OrthographicCamera(
      -frustumSize * aspect,
      frustumSize * aspect,
      frustumSize,
      -frustumSize,
      0.1,
      50
    );
    this.camera.position.set(0, 0, 10);
    this.camera.lookAt(0, 0, 0);

    // 建立 Gizmo 軸向實體
    const { xMesh, yMesh, zMesh, originMesh } = this.buildGizmoMeshes();
    this.xArrow = xMesh;
    this.yArrow = yMesh;
    this.zArrow = zMesh;
    this.originBall = originMesh;

    this.scene.add(this.originBall);
    this.scene.add(this.xArrow);
    this.scene.add(this.yArrow);
    this.scene.add(this.zArrow);

    // 加入環境光與平行光
    const ambient = new THREE.AmbientLight(0xffffff, 1.2);
    const directional = new THREE.DirectionalLight(0xffffff, 1.5);
    directional.position.set(2, 3, 4);
    this.scene.add(ambient);
    this.scene.add(directional);
  }

  private buildGizmoMeshes() {
    const axisLength = 1.6;
    const coneRadius = 0.18;
    const coneHeight = 0.45;
    const cylRadius = 0.05;

    // 原點球
    const originGeo = new THREE.SphereGeometry(0.16, 16, 16);
    const originMat = new THREE.MeshBasicMaterial({ color: 0x94a3b8 });
    this.geometries.push(originGeo);
    this.materials.push(originMat);
    const originMesh = new THREE.Mesh(originGeo, originMat);
    originMesh.name = 'gizmo_origin';

    // X 軸 (紅)
    const xGeo = new THREE.CylinderGeometry(cylRadius, cylRadius, axisLength, 12);
    xGeo.translate(0, axisLength / 2, 0);
    xGeo.rotateZ(-Math.PI / 2);
    const xConeGeo = new THREE.ConeGeometry(coneRadius, coneHeight, 16);
    xConeGeo.translate(0, coneHeight / 2, 0);
    xConeGeo.rotateZ(-Math.PI / 2);
    xConeGeo.translate(axisLength, 0, 0);

    const xMat = new THREE.MeshLambertMaterial({ color: 0xef4444 });
    this.materials.push(xMat);

    const xCyl = new THREE.Mesh(xGeo, xMat);
    const xCone = new THREE.Mesh(xConeGeo, xMat);
    const xMesh = new THREE.Mesh();
    xMesh.name = 'gizmo_x';
    xMesh.add(xCyl);
    xMesh.add(xCone);
    this.geometries.push(xGeo, xConeGeo);

    // Y 軸 (綠)
    const yGeo = new THREE.CylinderGeometry(cylRadius, cylRadius, axisLength, 12);
    yGeo.translate(0, axisLength / 2, 0);
    const yConeGeo = new THREE.ConeGeometry(coneRadius, coneHeight, 16);
    yConeGeo.translate(0, coneHeight / 2 + axisLength, 0);

    const yMat = new THREE.MeshLambertMaterial({ color: 0x10b981 });
    this.materials.push(yMat);

    const yCyl = new THREE.Mesh(yGeo, yMat);
    const yCone = new THREE.Mesh(yConeGeo, yMat);
    const yMesh = new THREE.Mesh();
    yMesh.name = 'gizmo_y';
    yMesh.add(yCyl);
    yMesh.add(yCone);
    this.geometries.push(yGeo, yConeGeo);

    // Z 軸 (藍)
    const zGeo = new THREE.CylinderGeometry(cylRadius, cylRadius, axisLength, 12);
    zGeo.translate(0, axisLength / 2, 0);
    zGeo.rotateX(Math.PI / 2);
    const zConeGeo = new THREE.ConeGeometry(coneRadius, coneHeight, 16);
    zConeGeo.translate(0, coneHeight / 2, 0);
    zConeGeo.rotateX(Math.PI / 2);
    zConeGeo.translate(0, 0, axisLength);

    const zMat = new THREE.MeshLambertMaterial({ color: 0x0ea5e9 });
    this.materials.push(zMat);

    const zCyl = new THREE.Mesh(zGeo, zMat);
    const zCone = new THREE.Mesh(zConeGeo, zMat);
    const zMesh = new THREE.Mesh();
    zMesh.name = 'gizmo_z';
    zMesh.add(zCyl);
    zMesh.add(zCone);
    this.geometries.push(zGeo, zConeGeo);

    return { xMesh, yMesh, zMesh, originMesh };
  }

  /**
   * 同步主相機旋轉姿態至 Gizmo
   */
  public updateOrientation(target: THREE.Vector3): void {
    const dir = new THREE.Vector3().subVectors(this.mainCamera.position, target).normalize();
    this.camera.position.copy(dir).multiplyScalar(5);
    this.camera.up.copy(this.mainCamera.up);
    this.camera.lookAt(0, 0, 0);
  }

  /**
   * 調整左下角 Gizmo 的垂直底部偏移（觸控模式避開虛擬搖桿與縮放滑桿）
   */
  public setBottomOffset(px: number): void {
    this.bottomOffset = Math.max(16, px);
  }

  /**
   * 於主視埠左下角繪製 Gizmo
   */
  public render(renderer: THREE.WebGLRenderer): void {
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    renderer.clearDepth();

    // 視埠左下角偏移 (預設 16px；觸控模式自動上移至搖桿上方)
    renderer.setViewport(16, this.bottomOffset, this.size, this.size);
    renderer.setScissor(16, this.bottomOffset, this.size, this.size);
    renderer.setScissorTest(true);

    renderer.render(this.scene, this.camera);

    renderer.setScissorTest(false);
    renderer.autoClear = prevAutoClear;
  }

  /**
   * 處理點擊事件：若點中 X/Y/Z 軸箭頭則通知切換視角
   * 平板／觸控輸入時自動擴大命中容差，不改變桌機渲染尺寸
   */
  public handleClick(
    clientX: number,
    clientY: number,
    containerRect: DOMRect,
    options?: { pointerType?: string; isTablet?: boolean }
  ): boolean {
    const isTouchOrTablet = Boolean(options?.isTablet || options?.pointerType === 'touch');
    const hitPadding = isTouchOrTablet ? 16 : 0;

    const gizmoLeft = containerRect.left + 16;
    const gizmoBottom = containerRect.bottom - this.bottomOffset;
    const gizmoTop = gizmoBottom - this.size;
    const gizmoRight = gizmoLeft + this.size;

    if (
      clientX >= gizmoLeft - hitPadding &&
      clientX <= gizmoRight + hitPadding &&
      clientY >= gizmoTop - hitPadding &&
      clientY <= gizmoBottom + hitPadding
    ) {
      // 點在 Gizmo 矩形（或觸控擴充命中區）內
      this.mouse.x = ((clientX - gizmoLeft) / this.size) * 2 - 1;
      this.mouse.y = -((clientY - gizmoTop) / this.size) * 2 + 1;

      this.raycaster.setFromCamera(this.mouse, this.camera);
      const intersects = this.raycaster.intersectObjects(
        [this.xArrow, this.yArrow, this.zArrow, this.originBall],
        true
      );

      if (intersects.length > 0) {
        let hitObj: THREE.Object3D | null = intersects[0].object;
        while (hitObj && hitObj.parent && hitObj.parent !== this.scene) {
          hitObj = hitObj.parent;
        }

        if (hitObj?.name === 'gizmo_x') {
          this.onAxisClick?.('RIGHT');
        } else if (hitObj?.name === 'gizmo_y') {
          this.onAxisClick?.('TOP');
        } else if (hitObj?.name === 'gizmo_z') {
          this.onAxisClick?.('FRONT');
        } else if (hitObj?.name === 'gizmo_origin') {
          this.onAxisClick?.('ISOMETRIC');
        }
        return true;
      }

      if (isTouchOrTablet) {
        this.camera.updateMatrixWorld();
        const candidates: { orientation: ViewOrientation; point: THREE.Vector3 }[] = [
          { orientation: 'RIGHT', point: new THREE.Vector3(1.8, 0, 0) },
          { orientation: 'TOP', point: new THREE.Vector3(0, 1.8, 0) },
          { orientation: 'FRONT', point: new THREE.Vector3(0, 0, 1.8) },
          { orientation: 'ISOMETRIC', point: new THREE.Vector3(0, 0, 0) },
        ];
        const maxPxDist = 24;
        let bestOrientation: ViewOrientation | null = null;
        let bestDist = maxPxDist;

        for (const candidate of candidates) {
          const projected = candidate.point.clone().project(this.camera);
          const sx = gizmoLeft + ((projected.x + 1) * 0.5) * this.size;
          const sy = gizmoTop + ((1 - projected.y) * 0.5) * this.size;
          const dist = Math.hypot(clientX - sx, clientY - sy);
          if (dist <= bestDist) {
            bestDist = dist;
            bestOrientation = candidate.orientation;
          }
        }

        if (bestOrientation) {
          this.onAxisClick?.(bestOrientation);
          return true;
        }
      }
    }
    return false;
  }

  public dispose(): void {
    this.geometries.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
  }
}
