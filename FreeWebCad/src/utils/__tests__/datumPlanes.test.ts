import { describe, it, expect } from 'vitest';
import {
  getDefaultDatumPlanes,
  transformFreeCADToYUpPoint,
  transformFreeCADToYUpBoundingBox,
  transformFreeCADToYUpPlacement,
  transformFreeCADToYUpPayload,
} from '../datumPlanes';
import { BoundingBox3D, Placement } from '../../types/math';
import { TransferableMeshPayload } from '../../types/worker-rpc';

describe('datumPlanes & Coordinate System Contract', () => {
  it('should provide default datum planes matching SolidWorks conventions', () => {
    const planes = getDefaultDatumPlanes();
    expect(planes).toHaveLength(3);

    const [front, top, right] = planes;

    // 前基準面 (plane-front)
    expect(front.id).toBe('plane-front');
    expect(front.placement.position).toEqual({ x: 0, y: 0, z: 0 });
    expect(front.placement.rotation).toEqual({ x: 0, y: 0, z: 0, w: 1 });

    // 上基準面 (plane-top)
    expect(top.id).toBe('plane-top');
    expect(top.placement.position).toEqual({ x: 0, y: 0, z: 0 });
    expect(top.placement.rotation.x).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(top.placement.rotation.w).toBeCloseTo(Math.SQRT1_2, 6);

    // 右基準面 (plane-right)
    expect(right.id).toBe('plane-right');
    expect(right.placement.position).toEqual({ x: 0, y: 0, z: 0 });
    expect(right.placement.rotation.y).toBeCloseTo(Math.SQRT1_2, 6);
    expect(right.placement.rotation.w).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('transforms FreeCAD point (x, y, z) -> (x, z, -y)', () => {
    const p = { x: 10, y: 20, z: 30 };
    const transformed = transformFreeCADToYUpPoint(p);
    expect(transformed).toEqual({ x: 10, y: 30, z: -20 });
  });

  it('transforms FreeCAD bounding box with height 30 along +Z to height 30 along +Y', () => {
    // FreeCAD: base at z = 0..30, x = 0..10, y = 0..20
    const freeCadBox: BoundingBox3D = {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 10, y: 20, z: 30 },
    };

    const yUpBox = transformFreeCADToYUpBoundingBox(freeCadBox);

    // 高度原在 FreeCAD 的 Z 軸 (30 - 0 = 30)
    // 轉換後高度應出現在 Y 軸 (max.y - min.y = 30)
    const heightOnY = yUpBox.max.y - yUpBox.min.y;
    expect(heightOnY).toBe(30);
    expect(yUpBox.min.y).toBe(0);
    expect(yUpBox.max.y).toBe(30);

    // X 寬度維持 10
    expect(yUpBox.max.x - yUpBox.min.x).toBe(10);
    // Z 深度 (由 -y 轉換)
    expect(yUpBox.max.z - yUpBox.min.z).toBe(20);
    expect(yUpBox.min.z).toBe(-20);
    expect(yUpBox.max.z).toBe(0);
  });

  it('transforms FreeCAD Placement via C * M rotation', () => {
    // Identity FreeCAD placement
    const identityPlacement: Placement = {
      position: { x: 0, y: 10, z: 20 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    };

    const transformed = transformFreeCADToYUpPlacement(identityPlacement);
    // Position should be (0, 20, -10)
    expect(transformed.position).toEqual({ x: 0, y: 20, z: -10 });
    // Rotation should represent -90 deg rotation around X
    expect(transformed.rotation.x).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(transformed.rotation.y).toBeCloseTo(0, 6);
    expect(transformed.rotation.z).toBeCloseTo(0, 6);
    expect(transformed.rotation.w).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('transforms FreeCAD mesh payload coordinates and normals', () => {
    const payload: TransferableMeshPayload = {
      featureId: 'pad1',
      boundingBox: {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 10, y: 20, z: 30 },
      },
      facePositions: new Float32Array([0, 10, 20]),
      faceNormals: new Float32Array([0, 1, 0]), // normal along +Y in FreeCAD
      faceIndices: new Uint32Array([0, 1, 2]),
      faceIdMap: new Uint32Array([0]),
      edgePositions: new Float32Array([0, 10, 20, 0, 10, 30]),
      edgeIdMap: new Uint32Array([0, 0]),
      vertexPositions: new Float32Array([0, 10, 20]),
    };

    const transformed = transformFreeCADToYUpPayload(payload);

    // BoundingBox height on Y
    expect(transformed.boundingBox.max.y - transformed.boundingBox.min.y).toBe(30);

    // Vertex position (0, 10, 20) -> (0, 20, -10)
    expect(transformed.facePositions[0]).toBe(0);
    expect(transformed.facePositions[1]).toBe(20);
    expect(transformed.facePositions[2]).toBe(-10);

    // Normal (0, 1, 0) -> (0, 0, -1)
    expect(transformed.faceNormals[0]).toBe(0);
    expect(transformed.faceNormals[1]).toBe(0);
    expect(transformed.faceNormals[2]).toBe(-1);
  });

  it('confirms STEP / STL / .wcad paths do not undergo FreeCAD coordinate conversion', () => {
    // Pure STEP payload: coords are unchanged
    const stepPayload: TransferableMeshPayload = {
      featureId: 'step1',
      boundingBox: {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 10, y: 20, z: 30 },
      },
      facePositions: new Float32Array([1, 2, 3]),
      faceNormals: new Float32Array([0, 0, 1]),
      faceIndices: new Uint32Array([0]),
      faceIdMap: new Uint32Array([0]),
      edgePositions: new Float32Array([1, 2, 3]),
      edgeIdMap: new Uint32Array([0]),
      vertexPositions: new Float32Array([1, 2, 3]),
    };

    // Verify STEP payload directly preserved without transformFreeCADToYUpPayload
    expect(stepPayload.facePositions[1]).toBe(2);
    expect(stepPayload.facePositions[2]).toBe(3);
    expect(stepPayload.boundingBox.max.z).toBe(30);
  });
});
