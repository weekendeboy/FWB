/**
 * 空間座標系契約與預設基準面單一資料來源 (Single Source of Truth)
 * File: FreeWebCad/src/utils/datumPlanes.ts
 *
 * 依據 docs/ARCHITECTURE_MAPPING.md 座標系契約（SolidWorks 慣例）：
 * 文件世界座標系為 Y-up (+Y 朝上, +Z 朝前, +X 朝右)
 *
 * | 基準面  | ID           | 原點     | 法向 N | 草圖 X 軸 U | 草圖 Y 軸 V = N × U | 旋轉四元數 (x, y, z, w)              |
 * | 前基準面 | plane-front  | (0, 0, 0)| +Z     | +X          | +Y                  | (0, 0, 0, 1)                         |
 * | 上基準面 | plane-top    | (0, 0, 0)| +Y     | +X          | -Z                  | (-sqrt(1/2), 0, 0, sqrt(1/2))        |
 * | 右基準面 | plane-right  | (0, 0, 0)| +X     | -Z          | +Y                  | (0, sqrt(1/2), 0, sqrt(1/2))         |
 */

import * as THREE from 'three';
import { DatumPlaneFeature } from '../types/features';
import { Vector3D, BoundingBox3D, Placement, Quaternion } from '../types/math';
import type { Point2D, SketchPlaneDefinition } from '../types/sketch';
import { TransferableMeshPayload } from '../types/worker-rpc';
import {
  addVec,
  subVec,
  scaleVec,
  dotVec,
  crossVec,
  lengthVec,
  normalizeVec,
  rotateVecByQuaternion,
} from './sketchPlaneMath';

export const DEFAULT_DATUM_PLANES: DatumPlaneFeature[] = [
  {
    id: 'plane-front',
    name: '前基準面',
    type: 'DATUM_PLANE',
    isVisible: true,
    isSuppressed: false,
    placement: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    },
    offsetDistance: 0,
  },
  {
    id: 'plane-top',
    name: '上基準面',
    type: 'DATUM_PLANE',
    isVisible: true,
    isSuppressed: false,
    placement: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: -Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 },
    },
    offsetDistance: 0,
  },
  {
    id: 'plane-right',
    name: '右基準面',
    type: 'DATUM_PLANE',
    isVisible: true,
    isSuppressed: false,
    placement: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
    },
    offsetDistance: 0,
  },
];

/**
 * 取得深拷貝的預設基準面清單
 */
export function getDefaultDatumPlanes(): DatumPlaneFeature[] {
  return JSON.parse(JSON.stringify(DEFAULT_DATUM_PLANES));
}

/**
 * 數值微小誤差歸零清理
 */
export function cleanZero(val: number): number {
  return Math.abs(val) < 1e-12 ? 0 : val;
}

/**
 * 2D 草圖點投影至 3D 空間世界座標：
 * P_3D = Origin + p.x * U + p.y * V
 */
export function project2DPointTo3D(p: Point2D, plane: SketchPlaneDefinition): Vector3D {
  return {
    x: cleanZero(plane.origin.x + p.x * plane.xDir.x + p.y * plane.yDir.x),
    y: cleanZero(plane.origin.y + p.x * plane.xDir.y + p.y * plane.yDir.y),
    z: cleanZero(plane.origin.z + p.x * plane.xDir.z + p.y * plane.yDir.z),
  };
}

/**
 * 2D 草圖方向向量投影至 3D 空間世界座標：
 * D_3D = dx * U + dy * V
 */
export function project2DDirectionTo3D(
  dx: number,
  dy: number,
  plane: SketchPlaneDefinition
): Vector3D {
  return {
    x: cleanZero(dx * plane.xDir.x + dy * plane.yDir.x),
    y: cleanZero(dx * plane.xDir.y + dy * plane.yDir.y),
    z: cleanZero(dx * plane.xDir.z + dy * plane.yDir.z),
  };
}

/**
 * 空間局部座標架軸系建構 (供 gp_Ax2 建立圓錐曲線與二次曲線):
 * 給定 2D 中心點/頂點與旋轉角度 theta (rad)，計算 3D 局部位置、3D 主軸向量 X_axis 與法向量 N
 */
export function computeConicAxes3D(
  centerOrVertex: Point2D,
  rotation: number,
  plane: SketchPlaneDefinition
): {
  center3D: Vector3D;
  majorDir3D: Vector3D;
  normalDir3D: Vector3D;
} {
  const center3D = project2DPointTo3D(centerOrVertex, plane);
  const cosR = Math.cos(rotation);
  const sinR = Math.sin(rotation);
  const dir3D = project2DDirectionTo3D(cosR, sinR, plane);
  const majorDir3D = normalizeVec(dir3D);
  const normalDir3D = normalizeVec(plane.normal);
  return {
    center3D,
    majorDir3D,
    normalDir3D,
  };
}

/**
 * 挑選與給定法向量非共線且正交之單位向量
 */
export function chooseOrthogonalVector(normal: Vector3D): Vector3D {
  const dotY = Math.abs(dotVec(normal, { x: 0, y: 1, z: 0 }));
  let ref: Vector3D;
  if (dotY < 0.9) {
    ref = { x: 0, y: 1, z: 0 };
  } else {
    ref = { x: 1, y: 0, z: 0 };
  }
  const u = crossVec(ref, normal);
  return normalizeVec(u);
}

/**
 * 羅德里格旋轉公式 (Rodrigues' Rotation Formula):
 * 將向量 v 繞單位旋轉軸 axis 旋轉 angleRad 弧度：
 * v' = v·cosθ + (axis × v)·sinθ + axis·(axis · v)·(1 - cosθ)
 */
export function rodriguesRotate(v: Vector3D, axis: Vector3D, angleRad: number): Vector3D {
  const k = normalizeVec(axis);
  const cosT = Math.cos(angleRad);
  const sinT = Math.sin(angleRad);
  const kDotV = dotVec(k, v);
  const kCrossV = crossVec(k, v);

  return {
    x: cleanZero(v.x * cosT + kCrossV.x * sinT + k.x * kDotV * (1 - cosT)),
    y: cleanZero(v.y * cosT + kCrossV.y * sinT + k.y * kDotV * (1 - cosT)),
    z: cleanZero(v.z * cosT + kCrossV.z * sinT + k.z * kDotV * (1 - cosT)),
  };
}

/**
 * 繞旋轉軸之角度轉換為姿態四元數
 */
export function quaternionFromAxisAngle(axis: Vector3D, angleRad: number): Quaternion {
  const k = normalizeVec(axis);
  const half = angleRad / 2;
  const sinHalf = Math.sin(half);
  return {
    x: cleanZero(k.x * sinHalf),
    y: cleanZero(k.y * sinHalf),
    z: cleanZero(k.z * sinHalf),
    w: cleanZero(Math.cos(half)),
  };
}

/**
 * 給定平面法向量 normal 與可選之 X 軸方向 xDir，構建正交正規化基準系並轉換為旋轉四元數
 */
export function computeRotationFromNormalAndXDir(normal: Vector3D, xDir?: Vector3D): Quaternion {
  const normN = new THREE.Vector3(normal.x, normal.y, normal.z).normalize();
  let normX: THREE.Vector3;

  if (xDir) {
    const rawX = new THREE.Vector3(xDir.x, xDir.y, xDir.z);
    // 投影 xDir 至垂直於 normN 之平面
    rawX.addScaledVector(normN, -rawX.dot(normN));
    if (rawX.lengthSq() > 1e-6) {
      normX = rawX.normalize();
    } else {
      const ortho = chooseOrthogonalVector({ x: normN.x, y: normN.y, z: normN.z });
      normX = new THREE.Vector3(ortho.x, ortho.y, ortho.z);
    }
  } else {
    const ortho = chooseOrthogonalVector({ x: normN.x, y: normN.y, z: normN.z });
    normX = new THREE.Vector3(ortho.x, ortho.y, ortho.z);
  }

  const normY = new THREE.Vector3().crossVectors(normN, normX).normalize();
  const finalX = new THREE.Vector3().crossVectors(normY, normN).normalize();
  const m = new THREE.Matrix4().makeBasis(finalX, normY, normN);
  const q = new THREE.Quaternion().setFromRotationMatrix(m);

  return {
    x: cleanZero(q.x),
    y: cleanZero(q.y),
    z: cleanZero(q.z),
    w: cleanZero(q.w),
  };
}

/**
 * 四元數乘法 qA * qB
 */
export function multiplyQuaternions(a: Quaternion, b: Quaternion): Quaternion {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

/**
 * 空間基準面計算回傳介面
 */
export interface ComputedDatumPlaneResult {
  position: Vector3D;
  normal: Vector3D;
  rotation: Quaternion;
  xDir: Vector3D;
  yDir: Vector3D;
}

/**
 * 模式一：等距平移基準面 (OFFSET) 空間幾何計算
 * 位置：P = P_ref + (isReversed ? -1 : 1) * d * N_ref
 */
export function computeOffsetDatumPlane(
  refOrigin: Vector3D,
  refNormal: Vector3D,
  offsetDistance: number,
  isReversed = false,
  refXDir?: Vector3D,
  refRotation?: Quaternion
): ComputedDatumPlaneResult {
  const normN = normalizeVec(refNormal);
  const d = (isReversed ? -1 : 1) * offsetDistance;
  const position: Vector3D = {
    x: cleanZero(refOrigin.x + d * normN.x),
    y: cleanZero(refOrigin.y + d * normN.y),
    z: cleanZero(refOrigin.z + d * normN.z),
  };

  let rotation: Quaternion;
  let xDir: Vector3D;
  let yDir: Vector3D;

  if (refRotation) {
    rotation = { ...refRotation };
    const baseNormal: Vector3D = { x: 0, y: 0, z: 1 };
    const baseX: Vector3D = { x: 1, y: 0, z: 0 };
    const rotN = normalizeVec(rotateVecByQuaternion(baseNormal, rotation));
    const rotX = normalizeVec(rotateVecByQuaternion(baseX, rotation));
    xDir = rotX;
    yDir = normalizeVec(crossVec(rotN, rotX));
  } else {
    rotation = computeRotationFromNormalAndXDir(normN, refXDir);
    const baseX: Vector3D = { x: 1, y: 0, z: 0 };
    xDir = normalizeVec(rotateVecByQuaternion(baseX, rotation));
    yDir = normalizeVec(crossVec(normN, xDir));
  }

  return {
    position,
    normal: normN,
    rotation,
    xDir,
    yDir,
  };
}

/**
 * 模式二：夾角旋轉基準面 (ANGLE) 空間幾何計算
 * 繞線性軸線 axisDir 套用羅德里格旋轉公式旋轉 angleDeg 度，且平面通過 axisOrigin
 */
export function computeAngleDatumPlane(
  _refOrigin: Vector3D,
  refNormal: Vector3D,
  axisOrigin: Vector3D,
  axisDir: Vector3D,
  angleDeg: number,
  isReversed = false,
  refXDir?: Vector3D
): ComputedDatumPlaneResult {
  const normN = normalizeVec(refNormal);
  const normAxis = normalizeVec(axisDir);
  const effAngleRad = ((isReversed ? -1 : 1) * (angleDeg * Math.PI)) / 180;

  // 繞軸套用羅德里格旋轉公式獲得旋轉後法向
  const rotatedNormal = normalizeVec(rodriguesRotate(normN, normAxis, effAngleRad));

  // 基準面原點通過旋轉軸線上的點
  const position: Vector3D = {
    x: cleanZero(axisOrigin.x),
    y: cleanZero(axisOrigin.y),
    z: cleanZero(axisOrigin.z),
  };

  // 旋轉後的局部 X 方向：若有提供 refXDir 且與旋轉軸不共線，套用羅德里格同步旋轉；
  // 否則若旋轉軸垂直於法向，則軸向天然可作為新平面的局部向量
  let rotatedXDir: Vector3D;
  if (refXDir && Math.abs(dotVec(refXDir, normAxis)) < 0.99) {
    rotatedXDir = normalizeVec(rodriguesRotate(refXDir, normAxis, effAngleRad));
  } else if (Math.abs(dotVec(normAxis, rotatedNormal)) < 0.99) {
    rotatedXDir = normAxis;
  } else {
    rotatedXDir = chooseOrthogonalVector(rotatedNormal);
  }

  const rotation = computeRotationFromNormalAndXDir(rotatedNormal, rotatedXDir);
  const baseNormal: Vector3D = { x: 0, y: 0, z: 1 };
  const baseX: Vector3D = { x: 1, y: 0, z: 0 };
  const finalNormal = normalizeVec(rotateVecByQuaternion(baseNormal, rotation));
  const finalXDir = normalizeVec(rotateVecByQuaternion(baseX, rotation));
  const finalYDir = normalizeVec(crossVec(finalNormal, finalXDir));

  return {
    position,
    normal: finalNormal,
    rotation,
    xDir: finalXDir,
    yDir: finalYDir,
  };
}

/**
 * 模式三：兩面中性面 (MIDPLANE) 空間幾何計算結果
 */
export interface ComputedMidPlaneResult extends ComputedDatumPlaneResult {
  isParallel: boolean;
}

/**
 * 模式三：兩面中性面 (MIDPLANE) 空間幾何計算
 * 若兩面平行，取兩面間距中心平分面；若兩面相交，取交線上之點與夾角平分法向
 */
export function computeMidPlane(
  plane1: { origin: Vector3D; normal: Vector3D; xDir?: Vector3D },
  plane2: { origin: Vector3D; normal: Vector3D; xDir?: Vector3D },
  isReversed = false
): ComputedMidPlaneResult {
  const n1 = normalizeVec(plane1.normal);
  const p1 = plane1.origin;
  const n2 = normalizeVec(plane2.normal);
  const p2 = plane2.origin;

  const crossN = crossVec(n1, n2);
  const crossLen = lengthVec(crossN);

  if (crossLen < 1e-4) {
    // 平行平面
    const pAvg = scaleVec(addVec(p1, p2), 0.5);
    const position: Vector3D = {
      x: cleanZero(pAvg.x),
      y: cleanZero(pAvg.y),
      z: cleanZero(pAvg.z),
    };

    const finalN = isReversed ? scaleVec(n1, -1) : n1;
    const refX = plane1.xDir ? plane1.xDir : chooseOrthogonalVector(finalN);
    const rotation = computeRotationFromNormalAndXDir(finalN, refX);

    const baseNormal: Vector3D = { x: 0, y: 0, z: 1 };
    const baseX: Vector3D = { x: 1, y: 0, z: 0 };
    const normal = normalizeVec(rotateVecByQuaternion(baseNormal, rotation));
    const xDir = normalizeVec(rotateVecByQuaternion(baseX, rotation));
    const yDir = normalizeVec(crossVec(normal, xDir));

    return {
      position,
      normal,
      rotation,
      xDir,
      yDir,
      isParallel: true,
    };
  }

  // 相交平面 (夾角平分面)
  const dot = dotVec(n1, n2);
  const n2Aligned = dot < 0 ? scaleVec(n2, -1) : n2;
  const bisectorN = normalizeVec(addVec(n1, n2Aligned));
  const finalN = isReversed ? scaleVec(bisectorN, -1) : bisectorN;

  const lineDir = normalizeVec(crossN);

  const c = dotVec(n1, n2);
  const d1 = dotVec(n1, p1);
  const d2 = dotVec(n2, p2);
  const det = 1 - c * c;

  let pLine: Vector3D;
  if (Math.abs(det) > 1e-9) {
    const a = (d1 - c * d2) / det;
    const b = (d2 - c * d1) / det;
    pLine = addVec(scaleVec(n1, a), scaleVec(n2, b));
  } else {
    pLine = scaleVec(addVec(p1, p2), 0.5);
  }

  const pAvg = scaleVec(addVec(p1, p2), 0.5);
  const t = dotVec(subVec(pAvg, pLine), lineDir);
  const pProjected = addVec(pLine, scaleVec(lineDir, t));

  const position: Vector3D = {
    x: cleanZero(pProjected.x),
    y: cleanZero(pProjected.y),
    z: cleanZero(pProjected.z),
  };

  const rotation = computeRotationFromNormalAndXDir(finalN, lineDir);
  const baseNormal: Vector3D = { x: 0, y: 0, z: 1 };
  const baseX: Vector3D = { x: 1, y: 0, z: 0 };
  const normal = normalizeVec(rotateVecByQuaternion(baseNormal, rotation));
  const xDir = normalizeVec(rotateVecByQuaternion(baseX, rotation));
  const yDir = normalizeVec(crossVec(normal, xDir));

  return {
    position,
    normal,
    rotation,
    xDir,
    yDir,
    isParallel: false,
  };
}

/**
 * 從 TransferableMeshPayload 中提取特定邊線 (edgeIndex) 的 3D 原點與方向向量
 */
export function extractAxisFromMeshEdge(
  payload: TransferableMeshPayload,
  edgeIndex: number
): { origin: Vector3D; direction: Vector3D } | null {
  const { edgePositions, edgeIdMap } = payload;
  if (!edgePositions || !edgeIdMap || edgePositions.length === 0) return null;

  let firstPt: Vector3D | null = null;
  let lastPt: Vector3D | null = null;

  for (let segIdx = 0; segIdx < edgeIdMap.length; segIdx++) {
    if (edgeIdMap[segIdx] === edgeIndex) {
      const idx1 = segIdx * 6;
      const idx2 = segIdx * 6 + 3;
      if (idx2 + 2 < edgePositions.length) {
        const p1: Vector3D = {
          x: edgePositions[idx1],
          y: edgePositions[idx1 + 1],
          z: edgePositions[idx1 + 2],
        };
        const p2: Vector3D = {
          x: edgePositions[idx2],
          y: edgePositions[idx2 + 1],
          z: edgePositions[idx2 + 2],
        };
        if (!firstPt) firstPt = p1;
        lastPt = p2;
      }
    }
  }

  if (!firstPt || !lastPt) return null;
  const dirVec: Vector3D = {
    x: lastPt.x - firstPt.x,
    y: lastPt.y - firstPt.y,
    z: lastPt.z - firstPt.z,
  };
  const len = Math.hypot(dirVec.x, dirVec.y, dirVec.z);
  if (len < 1e-9) return null;

  return {
    origin: firstPt,
    direction: { x: dirVec.x / len, y: dirVec.y / len, z: dirVec.z / len },
  };
}

/**
 * FreeCAD (Z-up) → 文件世界 (Y-up) 固定三維點座標轉換 C (繞 X 軸 -90°):
 * (x, y, z) → (x, z, -y)
 */
export function transformFreeCADToYUpPoint(p: Vector3D): Vector3D {
  return {
    x: p.x === 0 ? 0 : p.x,
    y: p.z === 0 ? 0 : p.z,
    z: -p.y === 0 ? 0 : -p.y,
  };
}

/**
 * FreeCAD (Z-up) → 文件世界 (Y-up) 包圍盒轉換:
 * 高度由 Z 軸轉移至 Y 軸
 */
export function transformFreeCADToYUpBoundingBox(bb: BoundingBox3D): BoundingBox3D {
  const min = transformFreeCADToYUpPoint(bb.min);
  const max = transformFreeCADToYUpPoint(bb.max);
  return {
    min: {
      x: Math.min(min.x, max.x),
      y: Math.min(min.y, max.y),
      z: Math.min(min.z, max.z),
    },
    max: {
      x: Math.max(min.x, max.x),
      y: Math.max(min.y, max.y),
      z: Math.max(min.z, max.z),
    },
  };
}

/**
 * FreeCAD (Z-up) → 文件世界 (Y-up) Placement 轉換:
 * 矩陣 M 改為 C · M，其中 C 為繞 X 軸 -90° 旋轉
 */
export function transformFreeCADToYUpPlacement(placement: Placement): Placement {
  const rotC: Quaternion = {
    x: -Math.SQRT1_2,
    y: 0,
    z: 0,
    w: Math.SQRT1_2,
  };

  const newPos = transformFreeCADToYUpPoint(placement.position);
  const newRot = multiplyQuaternions(rotC, placement.rotation);

  const len = Math.hypot(newRot.x, newRot.y, newRot.z, newRot.w);
  return {
    position: newPos,
    rotation: len > 1e-9 ? {
      x: newRot.x / len,
      y: newRot.y / len,
      z: newRot.z / len,
      w: newRot.w / len,
    } : { x: 0, y: 0, z: 0, w: 1 },
  };
}

/**
 * 針對 FreeCAD .FCStd 還原之 TransferableMeshPayload 套用座標轉換 C:
 * 所有頂點與法向量 (x, y, z) 轉化為 (x, z, -y)
 */
export function transformFreeCADToYUpPayload(payload: TransferableMeshPayload): TransferableMeshPayload {
  const transformBuffer = (buf: Float32Array): Float32Array => {
    const out = new Float32Array(buf.length);
    for (let i = 0; i < buf.length; i += 3) {
      const x = buf[i];
      const y = buf[i + 1];
      const z = buf[i + 2];
      out[i] = x === 0 ? 0 : x;
      out[i + 1] = z === 0 ? 0 : z;
      out[i + 2] = -y === 0 ? 0 : -y;
    }
    return out;
  };

  return {
    featureId: payload.featureId,
    boundingBox: transformFreeCADToYUpBoundingBox(payload.boundingBox),
    facePositions: transformBuffer(payload.facePositions),
    faceNormals: transformBuffer(payload.faceNormals),
    faceIndices: new Uint32Array(payload.faceIndices),
    faceIdMap: new Uint32Array(payload.faceIdMap),
    edgePositions: transformBuffer(payload.edgePositions),
    edgeIdMap: new Uint32Array(payload.edgeIdMap),
    vertexPositions: transformBuffer(payload.vertexPositions),
  };
}
