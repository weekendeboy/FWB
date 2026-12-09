import * as THREE from 'three';
import type { GizmoHandleId } from './transformGizmoMath';

  export function createColliderMaterial(): THREE.MeshBasicMaterial {
    return new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      depthTest: false,
      colorWrite: false,
      side: THREE.DoubleSide,
    });
  }

  export function createAxisArrow(
  registerHandleMaterial: (handleId: GizmoHandleId, color: number, opacity: number, mat: THREE.MeshBasicMaterial | THREE.LineBasicMaterial) => void,
    handleId: GizmoHandleId,
    localDir: THREE.Vector3,
    color: number,
    targetList: THREE.Object3D[]
  ): THREE.Group {
    const group = new THREE.Group();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), localDir);
    group.quaternion.copy(q);

    // 1. 細軸桿 (CylinderGeometry)
    const shaftGeom = new THREE.CylinderGeometry(0.02, 0.02, 0.78, 12);
    const shaftMat = new THREE.MeshBasicMaterial({
      color,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.95,
    });
    const shaftMesh = new THREE.Mesh(shaftGeom, shaftMat);
    shaftMesh.position.y = 0.39;
    shaftMesh.renderOrder = 1001;
    shaftMesh.userData = { gizmoHandleId: handleId };
    group.add(shaftMesh);

    // 2. 箭頭錐體 (ConeGeometry)
    const coneGeom = new THREE.ConeGeometry(0.068, 0.24, 16);
    const coneMat = new THREE.MeshBasicMaterial({
      color,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.98,
    });
    const coneMesh = new THREE.Mesh(coneGeom, coneMat);
    coneMesh.position.y = 0.88;
    coneMesh.renderOrder = 1001;
    coneMesh.userData = { gizmoHandleId: handleId };
    group.add(coneMesh);

    // 3. 獨立隱藏寬容度碰撞管 (提升細箭頭滑鼠拾取準確率)
    const colliderGeom = new THREE.CylinderGeometry(0.11, 0.11, 1.06, 8);
    const colliderMat = createColliderMaterial();
    const colliderMesh = new THREE.Mesh(colliderGeom, colliderMat);
    colliderMesh.position.y = 0.53;
    colliderMesh.renderOrder = 1000;
    colliderMesh.userData = { gizmoHandleId: handleId, isGizmoCollider: true };
    group.add(colliderMesh);

    registerHandleMaterial(handleId, color, 0.96, shaftMat);
    registerHandleMaterial(handleId, color, 0.98, coneMat);
    targetList.push(colliderMesh, shaftMesh, coneMesh);

    return group;
  }

  export function createPlanarSlider(
  registerHandleMaterial: (handleId: GizmoHandleId, color: number, opacity: number, mat: THREE.MeshBasicMaterial | THREE.LineBasicMaterial) => void,
  pickTargets: THREE.Object3D[],
    handleId: 'PXY' | 'PYZ' | 'PXZ',
    color: number
  ): THREE.Group {
    const group = new THREE.Group();
    const size = 0.24;
    const offset = 0.34;

    const planeGeom = new THREE.PlaneGeometry(size, size);
    const planeMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    });
    const planeMesh = new THREE.Mesh(planeGeom, planeMat);
    planeMesh.renderOrder = 1001;
    planeMesh.userData = { gizmoHandleId: handleId };

    const edgesGeom = new THREE.EdgesGeometry(planeGeom);
    const edgesMat = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: 0.88,
      depthTest: false,
      depthWrite: false,
    });
    const edgeLines = new THREE.LineSegments(edgesGeom, edgesMat);
    edgeLines.renderOrder = 1002;
    planeMesh.add(edgeLines);

    if (handleId === 'PXY') {
      planeMesh.position.set(offset, offset, 0);
    } else if (handleId === 'PYZ') {
      planeMesh.rotation.y = -Math.PI / 2;
      planeMesh.position.set(0, offset, offset);
    } else {
      planeMesh.rotation.x = Math.PI / 2;
      planeMesh.position.set(offset, 0, offset);
    }

    group.add(planeMesh);
    registerHandleMaterial(handleId, color, 0.32, planeMat);
    registerHandleMaterial(handleId, color, 0.88, edgesMat);
    pickTargets.push(planeMesh);

    return group;
  }

  export function createRotationArc(
  registerHandleMaterial: (handleId: GizmoHandleId, color: number, opacity: number, mat: THREE.MeshBasicMaterial | THREE.LineBasicMaterial) => void,
  pickTargets: THREE.Object3D[],
    handleId: 'RX' | 'RY' | 'RZ',
    color: number
  ): THREE.Group {
    const group = new THREE.Group();
    const radius = 0.68;
    const startAngle = Math.PI * 0.12;
    const sweepAngle = Math.PI * 0.26;

    // 1. 彩色旋轉圓弧 (TorusGeometry)
    const torusGeom = new THREE.TorusGeometry(radius, 0.02, 12, 36, sweepAngle);
    const torusMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
      depthWrite: false,
    });
    const torusMesh = new THREE.Mesh(torusGeom, torusMat);
    torusMesh.rotation.z = startAngle;
    torusMesh.renderOrder = 1001;
    torusMesh.userData = { gizmoHandleId: handleId };
    group.add(torusMesh);

    // 2. 角度刻度弧線段 (每 15° 一條短刻度)
    const tickPts: THREE.Vector3[] = [];
    const tickSteps = 6;
    for (let i = 0; i <= tickSteps; i++) {
      const a = startAngle + (sweepAngle * i) / tickSteps;
      const rIn = radius - 0.045;
      const rOut = radius + 0.045;
      tickPts.push(
        new THREE.Vector3(Math.cos(a) * rIn, Math.sin(a) * rIn, 0),
        new THREE.Vector3(Math.cos(a) * rOut, Math.sin(a) * rOut, 0)
      );
    }
    const tickGeom = new THREE.BufferGeometry().setFromPoints(tickPts);
    const tickMat = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
      depthWrite: false,
    });
    const tickLines = new THREE.LineSegments(tickGeom, tickMat);
    tickLines.renderOrder = 1002;
    group.add(tickLines);

    // 3. 寬容度隱藏碰撞圓環
    const colliderGeom = new THREE.TorusGeometry(radius, 0.09, 8, 24, sweepAngle);
    const colliderMat = createColliderMaterial();
    const colliderMesh = new THREE.Mesh(colliderGeom, colliderMat);
    colliderMesh.rotation.z = startAngle;
    colliderMesh.renderOrder = 1000;
    colliderMesh.userData = { gizmoHandleId: handleId, isGizmoCollider: true };
    group.add(colliderMesh);

    if (handleId === 'RX') {
      group.rotation.y = -Math.PI / 2;
    } else if (handleId === 'RY') {
      group.rotation.x = Math.PI / 2;
    }

    registerHandleMaterial(handleId, color, 0.92, torusMat);
    registerHandleMaterial(handleId, color, 0.85, tickMat);
    pickTargets.push(colliderMesh, torusMesh);

    return group;
  }

