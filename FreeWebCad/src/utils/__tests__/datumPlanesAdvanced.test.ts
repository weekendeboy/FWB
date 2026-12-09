import { describe, it, expect } from 'vitest';
import {
  rodriguesRotate,
  quaternionFromAxisAngle,
  computeRotationFromNormalAndXDir,
  computeOffsetDatumPlane,
  computeAngleDatumPlane,
  computeMidPlane,
  extractAxisFromMeshEdge,
} from '../datumPlanes';
import { TransferableMeshPayload } from '../../types/worker-rpc';

describe('Task 3.24: Advanced Datum Plane Mathematical Engine', () => {
  describe('1. 羅德里格旋轉公式 (rodriguesRotate) 與四元數', () => {
    it('繞 Y 軸旋轉 90 度：(1, 0, 0) 應旋轉至 (0, 0, -1)', () => {
      const v = { x: 1, y: 0, z: 0 };
      const axis = { x: 0, y: 1, z: 0 };
      const res = rodriguesRotate(v, axis, Math.PI / 2);

      expect(res.x).toBeCloseTo(0, 5);
      expect(res.y).toBeCloseTo(0, 5);
      expect(res.z).toBeCloseTo(-1, 5);
    });

    it('繞 X 軸旋轉 90 度：(0, 0, 1) 應旋轉至 (0, -1, 0)', () => {
      const v = { x: 0, y: 0, z: 1 };
      const axis = { x: 1, y: 0, z: 0 };
      const res = rodriguesRotate(v, axis, Math.PI / 2);

      expect(res.x).toBeCloseTo(0, 5);
      expect(res.y).toBeCloseTo(-1, 5);
      expect(res.z).toBeCloseTo(0, 5);
    });

    it('繞自身旋轉：向量保持不變', () => {
      const v = { x: 0, y: 1, z: 0 };
      const axis = { x: 0, y: 1, z: 0 };
      const res = rodriguesRotate(v, axis, 1.234);

      expect(res.x).toBeCloseTo(0, 5);
      expect(res.y).toBeCloseTo(1, 5);
      expect(res.z).toBeCloseTo(0, 5);
    });

    it('quaternionFromAxisAngle 正確計算軸角四元數', () => {
      const q = quaternionFromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI / 2);
      expect(q.x).toBeCloseTo(0, 5);
      expect(q.y).toBeCloseTo(Math.SQRT1_2, 5);
      expect(q.z).toBeCloseTo(0, 5);
      expect(q.w).toBeCloseTo(Math.SQRT1_2, 5);
      const len = Math.hypot(q.x, q.y, q.z, q.w);
      expect(len).toBeCloseTo(1, 5);
    });

    it('computeRotationFromNormalAndXDir 與預設前/上/右基準面四元數完全一致', () => {
      // 前基準面: 法向 +Z, X軸 +X
      const qFront = computeRotationFromNormalAndXDir({ x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 0 });
      expect(qFront.x).toBeCloseTo(0, 5);
      expect(qFront.y).toBeCloseTo(0, 5);
      expect(qFront.z).toBeCloseTo(0, 5);
      expect(qFront.w).toBeCloseTo(1, 5);

      // 上基準面: 法向 +Y, X軸 +X
      const qTop = computeRotationFromNormalAndXDir({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 });
      expect(qTop.x).toBeCloseTo(-Math.SQRT1_2, 5);
      expect(qTop.y).toBeCloseTo(0, 5);
      expect(qTop.z).toBeCloseTo(0, 5);
      expect(qTop.w).toBeCloseTo(Math.SQRT1_2, 5);

      // 右基準面: 法向 +X, X軸 -Z
      const qRight = computeRotationFromNormalAndXDir({ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
      expect(qRight.x).toBeCloseTo(0, 5);
      expect(qRight.y).toBeCloseTo(Math.SQRT1_2, 5);
      expect(qRight.z).toBeCloseTo(0, 5);
      expect(qRight.w).toBeCloseTo(Math.SQRT1_2, 5);
    });
  });

  describe('2. 模式一：等距平移基準面 (OFFSET)', () => {
    it('前基準面正向平移 50mm', () => {
      const res = computeOffsetDatumPlane({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 50, false);
      expect(res.position).toEqual({ x: 0, y: 0, z: 50 });
      expect(res.normal).toEqual({ x: 0, y: 0, z: 1 });
      expect(res.rotation.w).toBeCloseTo(1, 5);
    });

    it('前基準面反向平移 30mm', () => {
      const res = computeOffsetDatumPlane({ x: 10, y: 10, z: 0 }, { x: 0, y: 0, z: 1 }, 30, true);
      expect(res.position).toEqual({ x: 10, y: 10, z: -30 });
      expect(res.normal).toEqual({ x: 0, y: 0, z: 1 });
    });

    it('任意傾斜基準面平移維持法向正交', () => {
      const refN = { x: 0, y: Math.SQRT1_2, z: Math.SQRT1_2 };
      const res = computeOffsetDatumPlane({ x: 0, y: 0, z: 0 }, refN, 10);
      expect(res.position.y).toBeCloseTo(10 * Math.SQRT1_2, 5);
      expect(res.position.z).toBeCloseTo(10 * Math.SQRT1_2, 5);
      expect(res.normal.y).toBeCloseTo(Math.SQRT1_2, 5);
      expect(res.normal.z).toBeCloseTo(Math.SQRT1_2, 5);
    });
  });

  describe('3. 模式二：夾角旋轉基準面 (ANGLE)', () => {
    it('前基準面繞 Y 軸旋轉 45 度：法向變為 (sin45°, 0, cos45°)', () => {
      const refOrigin = { x: 0, y: 0, z: 0 };
      const refNormal = { x: 0, y: 0, z: 1 };
      const axisOrigin = { x: 0, y: 0, z: 0 };
      const axisDir = { x: 0, y: 1, z: 0 };

      const res = computeAngleDatumPlane(
        refOrigin,
        refNormal,
        axisOrigin,
        axisDir,
        45,
        false
      );

      expect(res.position).toEqual({ x: 0, y: 0, z: 0 });
      expect(res.normal.x).toBeCloseTo(Math.SQRT1_2, 5);
      expect(res.normal.y).toBeCloseTo(0, 5);
      expect(res.normal.z).toBeCloseTo(Math.SQRT1_2, 5);

      // 旋轉軸應天然垂直於旋轉後法向（軸落在新平面內）
      const dotAxisN = res.normal.x * axisDir.x + res.normal.y * axisDir.y + res.normal.z * axisDir.z;
      expect(dotAxisN).toBeCloseTo(0, 5);
    });

    it('旋轉 90 度：法向完全轉移至 +X 軸', () => {
      const res = computeAngleDatumPlane(
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 1 },
        { x: 10, y: 5, z: 0 },
        { x: 0, y: 1, z: 0 },
        90,
        false
      );

      // 新平面通過旋轉軸原點
      expect(res.position).toEqual({ x: 10, y: 5, z: 0 });
      expect(res.normal.x).toBeCloseTo(1, 5);
      expect(res.normal.y).toBeCloseTo(0, 5);
      expect(res.normal.z).toBeCloseTo(0, 5);
    });

    it('反向旋轉 45 度 (isReversed = true)', () => {
      const res = computeAngleDatumPlane(
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 1 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 1, z: 0 },
        45,
        true
      );

      expect(res.normal.x).toBeCloseTo(-Math.SQRT1_2, 5);
      expect(res.normal.y).toBeCloseTo(0, 5);
      expect(res.normal.z).toBeCloseTo(Math.SQRT1_2, 5);
    });

    it('旋轉基準面通過偏心邊線：邊線上任意點代入平面方程恆成立', () => {
      const axisOrigin = { x: 50, y: 20, z: 30 };
      const axisDir = { x: 1, y: 0, z: 0 }; // 水平軸
      const refNormal = { x: 0, y: 1, z: 0 }; // 水平頂面

      const res = computeAngleDatumPlane(
        { x: 0, y: 20, z: 0 },
        refNormal,
        axisOrigin,
        axisDir,
        30,
        false
      );

      // 平面方程: N · (X - P) = 0
      // 沿 axisDir 任取一點 P_test = axisOrigin + 100 * axisDir
      const pTest = { x: axisOrigin.x + 100 * axisDir.x, y: axisOrigin.y, z: axisOrigin.z };
      const dist =
        res.normal.x * (pTest.x - res.position.x) +
        res.normal.y * (pTest.y - res.position.y) +
        res.normal.z * (pTest.z - res.position.z);
      expect(dist).toBeCloseTo(0, 5);
    });
  });

  describe('4. 模式三：兩面中性面 (MIDPLANE)', () => {
    it('兩同向平行面：取得正中間等距面 (isParallel: true)', () => {
      const p1 = { origin: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 1 } };
      const p2 = { origin: { x: 0, y: 0, z: 40 }, normal: { x: 0, y: 0, z: 1 } };

      const res = computeMidPlane(p1, p2);
      expect(res.isParallel).toBe(true);
      expect(res.position.z).toBeCloseTo(20, 5);
      expect(res.normal).toEqual({ x: 0, y: 0, z: 1 });
    });

    it('兩相對（法向相反）平行面：自動識別並取得中間面', () => {
      const p1 = { origin: { x: 10, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } };
      const p2 = { origin: { x: 50, y: 0, z: 0 }, normal: { x: -1, y: 0, z: 0 } };

      const res = computeMidPlane(p1, p2);
      expect(res.isParallel).toBe(true);
      expect(res.position.x).toBeCloseTo(30, 5);
      expect(res.normal.x).toBeCloseTo(1, 5);
    });

    it('兩 90 度正交相交面：取得 45 度角平分中性面 (isParallel: false)', () => {
      // YZ 平面 (法向 +X) 與 XZ 平面 (法向 +Y)
      const p1 = { origin: { x: 0, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } };
      const p2 = { origin: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } };

      const res = computeMidPlane(p1, p2);
      expect(res.isParallel).toBe(false);
      expect(res.position).toEqual({ x: 0, y: 0, z: 0 });
      expect(res.normal.x).toBeCloseTo(Math.SQRT1_2, 5);
      expect(res.normal.y).toBeCloseTo(Math.SQRT1_2, 5);
      expect(res.normal.z).toBeCloseTo(0, 5);

      // 角平分面法向量與兩原法向量夾角相等 (各 45 度, dot = sqrt(1/2))
      const dot1 = res.normal.x * 1 + res.normal.y * 0;
      const dot2 = res.normal.x * 0 + res.normal.y * 1;
      expect(dot1).toBeCloseTo(Math.SQRT1_2, 5);
      expect(dot2).toBeCloseTo(Math.SQRT1_2, 5);
    });

    it('帶有位置偏移的相交面：中性面準確通過兩面交線', () => {
      // 平面 1: x = 10, 法向 (1, 0, 0)
      // 平面 2: y = 20, 法向 (0, 1, 0)
      // 交線必為 (10, 20, z)
      const p1 = { origin: { x: 10, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } };
      const p2 = { origin: { x: 0, y: 20, z: 0 }, normal: { x: 0, y: 1, z: 0 } };

      const res = computeMidPlane(p1, p2);
      expect(res.position.x).toBeCloseTo(10, 5);
      expect(res.position.y).toBeCloseTo(20, 5);
      expect(res.normal.x).toBeCloseTo(Math.SQRT1_2, 5);
      expect(res.normal.y).toBeCloseTo(Math.SQRT1_2, 5);
    });
  });

  describe('5. extractAxisFromMeshEdge 邊線軸提取', () => {
    it('能從網格負載中精確提取指定邊線之起點與方向', () => {
      const mockPayload: TransferableMeshPayload = {
        featureId: 'pad-1',
        boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 100, y: 100, z: 100 } },
        facePositions: new Float32Array(),
        faceNormals: new Float32Array(),
        faceIndices: new Uint32Array(),
        faceIdMap: new Uint32Array(),
        // 兩條線段:
        // seg 0: edge 0, (0, 0, 0) -> (0, 50, 0)
        // seg 1: edge 1, (10, 20, 30) -> (40, 20, 30)
        edgePositions: new Float32Array([
          0, 0, 0,   0, 50, 0,
          10, 20, 30, 40, 20, 30,
        ]),
        edgeIdMap: new Uint32Array([0, 1]),
        vertexPositions: new Float32Array(),
      };

      const axis0 = extractAxisFromMeshEdge(mockPayload, 0);
      expect(axis0).not.toBeNull();
      expect(axis0?.origin).toEqual({ x: 0, y: 0, z: 0 });
      expect(axis0?.direction).toEqual({ x: 0, y: 1, z: 0 });

      const axis1 = extractAxisFromMeshEdge(mockPayload, 1);
      expect(axis1).not.toBeNull();
      expect(axis1?.origin).toEqual({ x: 10, y: 20, z: 30 });
      expect(axis1?.direction).toEqual({ x: 1, y: 0, z: 0 });

      const axisNonExistent = extractAxisFromMeshEdge(mockPayload, 999);
      expect(axisNonExistent).toBeNull();
    });
  });

  describe('6. DatumPlaneRenderer 視埠 3D 渲染與動態預覽管線', () => {
    it('能正確建立場景群組、更新基準面並自適應縮放大小', async () => {
      const THREE = await import('three');
      const { DatumPlaneRenderer, setDatumPlanePreview } = await import(
        '../../viewport/DatumPlaneRenderer'
      );
      const { DEFAULT_DATUM_PLANES } = await import('../datumPlanes');

      const scene = new THREE.Scene();
      const renderer = new DatumPlaneRenderer(scene);

      expect(scene.children.length).toBe(1);
      const rootGroup = scene.children[0] as InstanceType<typeof THREE.Group>;
      expect(rootGroup.name).toBe('DatumPlaneRenderer_Root');

      // 更新預設 3 基準面
      renderer.updatePlanes(DEFAULT_DATUM_PLANES, true);
      const planesGroup = rootGroup.children[0] as InstanceType<typeof THREE.Group>;
      expect(planesGroup.children.length).toBe(3);

      // 自適應包圍盒尺寸計算
      const sizeNormal = renderer.computeAdaptiveSize(null);
      expect(sizeNormal).toBe(100);

      const sizeLarge = renderer.computeAdaptiveSize({
        min: { x: -100, y: -100, z: -100 },
        max: { x: 100, y: 100, z: 100 },
      });
      expect(sizeLarge).toBe(250); // 200 * 1.25 = 250

      // 動態即時預覽 (Live Preview)
      setDatumPlanePreview({
        position: { x: 15, y: 25, z: 35 },
        rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
        name: '即時預覽面',
      });
      const previewGroup = rootGroup.children[1] as InstanceType<typeof THREE.Group>;
      expect(previewGroup.visible).toBe(true);
      expect(previewGroup.children.length).toBe(1);
      const previewMesh = previewGroup.children[0] as InstanceType<typeof THREE.Group>;
      expect(previewMesh.position.x).toBe(15);
      expect(previewMesh.position.y).toBe(25);
      expect(previewMesh.position.z).toBe(35);

      // 清除預覽
      setDatumPlanePreview(null);
      expect(previewGroup.children.length).toBe(0);

      // 隱藏全域基準面
      renderer.updatePlanes(DEFAULT_DATUM_PLANES, false);
      expect(planesGroup.visible).toBe(false);

      // 安全釋放資源
      renderer.dispose();
      expect(scene.children.length).toBe(0);
    });
  });

  describe('7. 實體表面基準面重算防退回驗證 (DAGEngine Attachment & Offset Protection)', () => {
    it('平移基準面在 DAGEngine 重算時必須保持 offsetDistance 偏移，不可回縮至實體面原點', async () => {
      const { applySketchPlaneAttachment } = await import('../sketchPlaneMath');

      const mockExtractedPlane = {
        id: 'face-0',
        name: '實體頂面',
        origin: { x: 0, y: 50, z: 0 },
        normal: { x: 0, y: 1, z: 0 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 0, z: -1 },
      };

      // 正向偏移 20mm
      const attached = applySketchPlaneAttachment(mockExtractedPlane, 20, false);
      expect(attached.origin.y).toBe(70);
      expect(attached.normal.y).toBe(1);

      // 反向偏移 20mm
      const attachedRev = applySketchPlaneAttachment(mockExtractedPlane, 20, true);
      expect(attachedRev.origin.y).toBe(30);
      expect(attachedRev.normal.y).toBe(-1);
    });
  });
});
