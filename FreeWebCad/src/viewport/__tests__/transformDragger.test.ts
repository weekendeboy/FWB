/**
 * Task 3.49 單元測試：TransformDraggerGizmo 射線投影、角度計算、吸附、螢幕等像素縮放與 GPU 釋放
 * File: FreeWebCad/src/viewport/__tests__/transformDragger.test.ts
 */

import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import {
  TransformDraggerGizmo,
  projectRayOntoAxis,
  intersectRayWithPlane,
  computeSignedAngleAroundAxis,
  snapLinearValue,
  snapAngleDegrees,
  computeGizmoAdaptiveScale,
} from '../scene/TransformDraggerGizmo';

describe('Task 3.49: TransformDraggerGizmo Math, Interaction & GPU Disposal', () => {
  it('1. projectRayOntoAxis: 射線對單軸投影誤差 < 1e-5', () => {
    const axisOrigin = new THREE.Vector3(10, 20, 30);
    const axisDir = new THREE.Vector3(1, 1, 0).normalize();

    // 構造一條距離軸線最近點位於 t = 15.25 的斜交射線
    const expectedT = 15.25;
    const closestOnAxis = axisOrigin.clone().addScaledVector(axisDir, expectedT);
    const perpOffset = new THREE.Vector3(0, 0, 12);
    const rayOrigin = closestOnAxis.clone().add(perpOffset).add(new THREE.Vector3(-4, 4, 8));
    // 射線方向與 axisDir 正交且經過 closestOnAxis + perpOffset
    const rayDir = new THREE.Vector3(4, -4, -8).normalize();

    const t = projectRayOntoAxis(rayOrigin, rayDir, axisOrigin, axisDir);
    expect(t).not.toBeNull();
    expect(Math.abs((t as number) - expectedT)).toBeLessThan(1e-5);

    // 射線平行於軸線時回傳 null
    const parallelT = projectRayOntoAxis(
      new THREE.Vector3(0, 0, 5),
      axisDir.clone(),
      axisOrigin,
      axisDir
    );
    expect(parallelT).toBeNull();
  });

  it('2. intersectRayWithPlane & computeSignedAngleAroundAxis: 平面求交與有號角度誤差 < 1e-5', () => {
    const planeOrigin = new THREE.Vector3(5, 5, 10);
    const planeNormal = new THREE.Vector3(0, 0, 1);

    const hit = intersectRayWithPlane(
      new THREE.Vector3(15, 25, 50),
      new THREE.Vector3(0, 0, -1),
      planeOrigin,
      planeNormal
    );
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeCloseTo(15, 6);
    expect(hit!.y).toBeCloseTo(25, 6);
    expect(hit!.z).toBeCloseTo(10, 6);

    // 背後射線回傳 null
    const behindHit = intersectRayWithPlane(
      new THREE.Vector3(15, 25, 50),
      new THREE.Vector3(0, 0, 1),
      planeOrigin,
      planeNormal
    );
    expect(behindHit).toBeNull();

    // 繞 +Z 軸 CCW (+90°) 與 CW (-45°) 旋轉角度計算
    const zAxis = new THREE.Vector3(0, 0, 1);
    const v0 = new THREE.Vector3(1, 0, 0);
    const vPlus90 = new THREE.Vector3(0, 1, 0);
    const vMinus45 = new THREE.Vector3(Math.SQRT1_2, -Math.SQRT1_2, 0);

    const angPlus = THREE.MathUtils.radToDeg(computeSignedAngleAroundAxis(v0, vPlus90, zAxis));
    const angMinus = THREE.MathUtils.radToDeg(computeSignedAngleAroundAxis(v0, vMinus45, zAxis));
    expect(Math.abs(angPlus - 90)).toBeLessThan(1e-5);
    expect(Math.abs(angMinus - -45)).toBeLessThan(1e-5);

    // 繞任意斜軸旋轉 37.5°
    const customAxis = new THREE.Vector3(1, 2, -1).normalize();
    const orthoBase = new THREE.Vector3(1, 0, 1).normalize();
    const rotQ = new THREE.Quaternion().setFromAxisAngle(
      customAxis,
      THREE.MathUtils.degToRad(37.5)
    );
    const rotated = orthoBase.clone().applyQuaternion(rotQ);
    const recoveredDeg = THREE.MathUtils.radToDeg(
      computeSignedAngleAroundAxis(orthoBase, rotated, customAxis)
    );
    expect(Math.abs(recoveredDeg - 37.5)).toBeLessThan(1e-5);
  });

  it('3. 工程步進吸附 (Snapping): 平移 1/5/0.01mm，旋轉 5°/15°/0.01°', () => {
    expect(snapLinearValue(14.6)).toBe(15);
    expect(snapLinearValue(-14.6)).toBe(-15);
    expect(snapLinearValue(12.4, { shiftKey: true })).toBe(10);
    expect(snapLinearValue(12.6, { shiftKey: true })).toBe(15);
    expect(snapLinearValue(12.346, { altKey: true })).toBeCloseTo(12.35, 4);

    expect(snapAngleDegrees(43)).toBe(45);
    expect(snapAngleDegrees(-44)).toBe(-45);
    expect(snapAngleDegrees(22, { shiftKey: true })).toBe(15);
    expect(snapAngleDegrees(24, { shiftKey: true })).toBe(30);
    expect(snapAngleDegrees(12.344, { altKey: true })).toBeCloseTo(12.34, 4);
  });

  it('4. 固定螢幕像素自適應縮放 (Perspective & Orthographic)', () => {
    const origin = new THREE.Vector3(0, 0, 0);
    const perspCam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 10000);
    perspCam.position.set(0, 0, 100);
    perspCam.lookAt(origin);
    perspCam.updateMatrixWorld();

    const s100 = computeGizmoAdaptiveScale(perspCam, origin, 600, 100);
    perspCam.position.set(0, 0, 200);
    perspCam.updateMatrixWorld();
    const s200 = computeGizmoAdaptiveScale(perspCam, origin, 600, 100);
    expect(s200 / s100).toBeCloseTo(2, 5);

    const orthoCam = new THREE.OrthographicCamera(-150, 150, 100, -100, 0.1, 10000);
    orthoCam.position.set(0, 0, 100);
    orthoCam.zoom = 1;
    const sOrtho1 = computeGizmoAdaptiveScale(orthoCam, origin, 600, 100);
    orthoCam.zoom = 2;
    const sOrtho2 = computeGizmoAdaptiveScale(orthoCam, origin, 600, 100);
    expect(sOrtho1 / sOrtho2).toBeCloseTo(2, 5);
  });

  it('5. TransformDraggerGizmo 視埠射線拾取、單軸/旋轉拖曳與 HUD 標尺輸出', () => {
    const scene = new THREE.Scene();
    const gizmo = new TransformDraggerGizmo(scene);
    const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
    cam.position.set(0, 0, 120);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();

    gizmo.setFull6DOFMode({ x: 0, y: 0, z: 0 });
    const scale = gizmo.updateScale(cam, 600);
    expect(scale).toBeGreaterThan(0);

    // 將 +X 箭頭錐體 (0.88 * scale, 0, 0) 投影至 NDC 座標進行拾取測試
    const xHandleWorld = new THREE.Vector3(0.88 * scale, 0, 0);
    const ndcStart = xHandleWorld.clone().project(cam);

    const picked = gizmo.pickHandle(new THREE.Vector2(ndcStart.x, ndcStart.y), cam);
    expect(picked?.handleId).toBe('TX');

    const begun = gizmo.beginDrag(new THREE.Vector2(ndcStart.x, ndcStart.y), cam, { x: 320, y: 300 });
    expect(begun).toBe('TX');
    expect(gizmo.isDragging()).toBe(true);

    // 向 +X 移動 +15 mm
    const movedWorld = xHandleWorld.clone().add(new THREE.Vector3(15.2, 0, 0));
    const ndcMove = movedWorld.project(cam);
    const update = gizmo.updateDrag(new THREE.Vector2(ndcMove.x, ndcMove.y), cam, {}, { x: 360, y: 300 });
    expect(update).not.toBeNull();
    expect(update!.handleId).toBe('TX');
    expect(update!.deltaTranslation.x).toBe(15);
    expect(update!.deltaTranslation.y).toBe(0);
    expect(update!.deltaTranslation.z).toBe(0);
    expect(update!.hud.visible).toBe(true);
    expect(update!.hud.text).toBe('ΔX = +15.0 mm');

    gizmo.endDrag();
    expect(gizmo.isDragging()).toBe(false);

    // 測試 RZ 旋轉圓環拾取與 -45° 旋轉
    const r = 0.68 * scale;
    const rzAngle = Math.PI / 4;
    const rzPoint = new THREE.Vector3(Math.cos(rzAngle) * r, Math.sin(rzAngle) * r, 0);
    const rzNdcStart = rzPoint.clone().project(cam);
    const rzBegun = gizmo.beginDrag(new THREE.Vector2(rzNdcStart.x, rzNdcStart.y), cam, { x: 340, y: 260 });
    expect(rzBegun).toBe('RZ');

    const rzEndAngle = rzAngle - THREE.MathUtils.degToRad(45);
    const rzEndPoint = new THREE.Vector3(Math.cos(rzEndAngle) * r, Math.sin(rzEndAngle) * r, 0);
    const rzNdcEnd = rzEndPoint.project(cam);
    const rzUpdate = gizmo.updateDrag(new THREE.Vector2(rzNdcEnd.x, rzNdcEnd.y), cam, {}, { x: 350, y: 290 });
    expect(rzUpdate).not.toBeNull();
    expect(rzUpdate!.rotationAngleDeg).toBe(-45);
    expect(rzUpdate!.hud.text).toBe('ΔRz = -45.0°');

    gizmo.endDrag();

    // 測試單軸模式
    gizmo.setSingleAxisMode({ x: 0, y: 0, z: 20 }, { x: 0, y: 1, z: 0 }, { label: 'Depth' });
    expect(gizmo.getMode()).toBe('SINGLE_AXIS');

    gizmo.dispose();
  });

  it('6. TransformDraggerGizmo.dispose(): 100% 釋放所有 BufferGeometry 與 Material GPU 資源', () => {
    const scene = new THREE.Scene();
    const gizmo = new TransformDraggerGizmo(scene);
    const root = gizmo.getRootGroup();

    const geomSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    const matSpies: Array<ReturnType<typeof vi.spyOn>> = [];

    root.traverse((child) => {
      if (
        child instanceof THREE.Mesh ||
        child instanceof THREE.Line ||
        child instanceof THREE.LineSegments
      ) {
        if (child.geometry) {
          geomSpies.push(vi.spyOn(child.geometry, 'dispose'));
        }
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => matSpies.push(vi.spyOn(m, 'dispose')));
        } else if (child.material) {
          matSpies.push(vi.spyOn(child.material, 'dispose'));
        }
      }
    });

    expect(geomSpies.length).toBeGreaterThan(10);
    expect(matSpies.length).toBeGreaterThan(10);

    gizmo.dispose();

    for (const spy of geomSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    for (const spy of matSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(root.children.length).toBe(0);
    expect(scene.children.includes(root)).toBe(false);
  });
});
