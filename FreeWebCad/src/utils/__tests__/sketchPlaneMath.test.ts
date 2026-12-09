import { describe, it, expect } from 'vitest';
import {
  createSketchPlane,
  project2Dto3D,
  project3Dto2D,
  intersectRayWithPlane,
  projectRayToPlane2D,
  computeNormalToCamera,
  getSketchPlaneFromId,
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_TOP,
  SKETCH_PLANE_RIGHT,
  dotVec,
  crossVec,
  normalizeVec,
  extractSketchPlaneFromMeshFace,
  SketchPlaneDefinition,
} from '../sketchPlaneMath';
import { Point2D } from '../../types/sketch';
import { Vector3D } from '../../types/math';

describe('sketchPlaneMath 2D⇄3D Coordinate Transformations', () => {
  const planes: SketchPlaneDefinition[] = [
    SKETCH_PLANE_FRONT,
    SKETCH_PLANE_TOP,
    SKETCH_PLANE_RIGHT,
    // 自訂任意斜面 (原點偏移 + 任意法向量)
    createSketchPlane(
      { x: 12.5, y: -45.2, z: 88.0 },
      { x: 1, y: 2, z: 3 },
      { x: 0, y: 1, z: 0 },
      'plane-slanted',
      '任意傾斜基準面'
    ),
    // 45 度旋轉基準面
    createSketchPlane(
      { x: 0, y: 10, z: 0 },
      { x: Math.SQRT1_2, y: Math.SQRT1_2, z: 0 },
      { x: 0, y: 0, z: 1 },
      'plane-45deg',
      '45度基準面'
    ),
  ];

  it('guarantees orthonormal basis for all created sketch planes', () => {
    for (const plane of planes) {
      const { normal, xDir, yDir } = plane;

      // 模長皆為 1
      expect(Math.hypot(normal.x, normal.y, normal.z)).toBeCloseTo(1, 10);
      expect(Math.hypot(xDir.x, xDir.y, xDir.z)).toBeCloseTo(1, 10);
      expect(Math.hypot(yDir.x, yDir.y, yDir.z)).toBeCloseTo(1, 10);

      // 互相正交 (內積為 0)
      expect(Math.abs(dotVec(normal, xDir))).toBeLessThan(1e-10);
      expect(Math.abs(dotVec(normal, yDir))).toBeLessThan(1e-10);
      expect(Math.abs(dotVec(xDir, yDir))).toBeLessThan(1e-10);

      // 右手定則：xDir × yDir = normal
      const crossXY = crossVec(xDir, yDir);
      expect(crossXY.x).toBeCloseTo(normal.x, 9);
      expect(crossXY.y).toBeCloseTo(normal.y, 9);
      expect(crossXY.z).toBeCloseTo(normal.z, 9);
    }
  });

  it('verifies 2D -> 3D -> 2D reversibility with error < 10^-7 mm (Self-Check Gate)', () => {
    const testPoints2D: Point2D[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: -50.12345, y: 120.67891 },
      { x: 0.000001, y: -0.000002 },
      { x: 9999.9999, y: -8888.8888 },
      { x: -345.678, y: -987.654 },
      { x: 42.0, y: 42.0 },
    ];

    for (const plane of planes) {
      for (const p2d of testPoints2D) {
        // 1. 2D -> 3D
        const p3d = project2Dto3D(p2d, plane);

        // 2. 3D -> 2D
        const roundtrip2d = project3Dto2D(p3d, plane);

        // 誤差檢驗
        const errX = Math.abs(roundtrip2d.x - p2d.x);
        const errY = Math.abs(roundtrip2d.y - p2d.y);

        expect(errX).toBeLessThan(1e-7);
        expect(errY).toBeLessThan(1e-7);
      }
    }
  });

  it('verifies 3D (on plane) -> 2D -> 3D reversibility with error < 10^-7 mm', () => {
    for (const plane of planes) {
      // 於平面上產生 10 個隨機點
      for (let i = 0; i < 10; i++) {
        const u = (Math.random() - 0.5) * 500;
        const v = (Math.random() - 0.5) * 500;
        const orig3D = project2Dto3D({ x: u, y: v }, plane);

        const p2d = project3Dto2D(orig3D, plane);
        const roundtrip3D = project2Dto3D(p2d, plane);

        const dist = Math.hypot(
          roundtrip3D.x - orig3D.x,
          roundtrip3D.y - orig3D.y,
          roundtrip3D.z - orig3D.z
        );

        expect(dist).toBeLessThan(1e-7);
      }
    }
  });

  it('correctly calculates ray-plane intersection and 2D projection', () => {
    // 以前基準面 (Z=0, Normal=+Z) 為例
    const plane = SKETCH_PLANE_FRONT;

    // 射線從 (15, 25, 100) 朝 (0, 0, -1) 射入
    const rayOrigin: Vector3D = { x: 15, y: 25, z: 100 };
    const rayDir: Vector3D = { x: 0, y: 0, z: -1 };

    const hit3D = intersectRayWithPlane(rayOrigin, rayDir, plane);
    expect(hit3D).not.toBeNull();
    expect(hit3D!.x).toBeCloseTo(15);
    expect(hit3D!.y).toBeCloseTo(25);
    expect(hit3D!.z).toBeCloseTo(0);

    const hit2D = projectRayToPlane2D(rayOrigin, rayDir, plane);
    expect(hit2D).not.toBeNull();
    expect(hit2D!.x).toBeCloseTo(15);
    expect(hit2D!.y).toBeCloseTo(25);
  });

  it('handles parallel ray safely by returning null', () => {
    const plane = SKETCH_PLANE_FRONT; // normal = (0, 0, 1)
    const rayOrigin: Vector3D = { x: 10, y: 20, z: 30 };
    const parallelDir: Vector3D = { x: 1, y: 0, z: 0 }; // dot with normal = 0

    const hit = intersectRayWithPlane(rayOrigin, parallelDir, plane);
    expect(hit).toBeNull();
  });

  it('correctly calculates Normal To (Ctrl+8) camera transformation aligned with sketch Y-axis', () => {
    for (const plane of planes) {
      const cam = computeNormalToCamera(plane, { x: 100, y: 100, z: 100 }, undefined, 200);

      // Target 在原點
      expect(cam.target.x).toBeCloseTo(plane.origin.x);
      expect(cam.target.y).toBeCloseTo(plane.origin.y);
      expect(cam.target.z).toBeCloseTo(plane.origin.z);

      // Position = Target + 200 * normal
      expect(cam.position.x).toBeCloseTo(plane.origin.x + plane.normal.x * 200);
      expect(cam.position.y).toBeCloseTo(plane.origin.y + plane.normal.y * 200);
      expect(cam.position.z).toBeCloseTo(plane.origin.z + plane.normal.z * 200);

      // Up 向量對齊草圖 Y 軸
      expect(cam.up.x).toBeCloseTo(plane.yDir.x);
      expect(cam.up.y).toBeCloseTo(plane.yDir.y);
      expect(cam.up.z).toBeCloseTo(plane.yDir.z);

      // 視線方向 (Target - Position) 與 Normal 反向
      const viewDir = normalizeVec({
        x: cam.target.x - cam.position.x,
        y: cam.target.y - cam.position.y,
        z: cam.target.z - cam.position.z,
      });
      expect(viewDir.x).toBeCloseTo(-plane.normal.x);
      expect(viewDir.y).toBeCloseTo(-plane.normal.y);
      expect(viewDir.z).toBeCloseTo(-plane.normal.z);

      // 相機右方向 (viewDir × Up) 嚴格對齊草圖 X 軸
      const rightDir = crossVec(viewDir, cam.up);
      // (-N) × V = U
      expect(rightDir.x).toBeCloseTo(plane.xDir.x);
      expect(rightDir.y).toBeCloseTo(plane.xDir.y);
      expect(rightDir.z).toBeCloseTo(plane.xDir.z);
    }
  });

  it('extracts flat plane definition from TransferableMeshPayload and rejects curved faces', () => {
    // 1. 平坦四邊形 (2 個同向三角面，法向均為 +Z)
    const flatPayload = {
      featureId: 'pad-1',
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 0 } },
      facePositions: new Float32Array([
        0, 0, 0,
        10, 0, 0,
        10, 10, 0,
        0, 10, 0,
      ]),
      faceNormals: new Float32Array([
        0, 0, 1,
        0, 0, 1,
        0, 0, 1,
        0, 0, 1,
      ]),
      faceIndices: new Uint32Array([
        0, 1, 2, // tri 1
        0, 2, 3, // tri 2
      ]),
      faceIdMap: new Uint32Array([0, 0]),
      edgePositions: new Float32Array(0),
      edgeIdMap: new Uint32Array(0),
      vertexPositions: new Float32Array(0),
    };

    const extracted = extractSketchPlaneFromMeshFace(flatPayload, 0, 'pad-1');
    expect(extracted).not.toBeNull();
    if (extracted) {
      expect(extracted.normal.z).toBeCloseTo(1, 5);
      expect(extracted.origin.x).toBeCloseTo(5, 3);
      expect(extracted.origin.y).toBeCloseTo(5, 3);
      expect(extracted.origin.z).toBeCloseTo(0, 3);
      expect(dotVec(extracted.normal, extracted.xDir)).toBeCloseTo(0, 6);
      expect(dotVec(extracted.normal, extracted.yDir)).toBeCloseTo(0, 6);
    }

    // 2. 圓柱或彎曲曲面 (2 個法向不平行的三角面)
    const curvedPayload = {
      featureId: 'pad-1',
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 5 } },
      facePositions: new Float32Array([
        0, 0, 0,
        10, 0, 0,
        10, 10, 0,
        0, 10, 5, // 頂點 3 向上傾斜，使第二個三角形法向改變
      ]),
      faceNormals: new Float32Array(0),
      faceIndices: new Uint32Array([
        0, 1, 2,
        0, 2, 3,
      ]),
      faceIdMap: new Uint32Array([0, 0]),
      edgePositions: new Float32Array(0),
      edgeIdMap: new Uint32Array(0),
      vertexPositions: new Float32Array(0),
    };

    const rejected = extractSketchPlaneFromMeshFace(curvedPayload, 0, 'pad-1');
    expect(rejected).toBeNull();
  });

  it('resolves default datum plane IDs correctly via getSketchPlaneFromId', () => {
    expect(getSketchPlaneFromId('plane-front')).toEqual(SKETCH_PLANE_FRONT);
    expect(getSketchPlaneFromId('plane-top')).toEqual(SKETCH_PLANE_TOP);
    expect(getSketchPlaneFromId('plane-right')).toEqual(SKETCH_PLANE_RIGHT);
    expect(getSketchPlaneFromId(null)).toEqual(SKETCH_PLANE_FRONT);
  });
});
