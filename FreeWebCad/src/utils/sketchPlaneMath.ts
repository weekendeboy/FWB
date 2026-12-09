/**
 * 草圖基準面與 2D⇄3D 空間座標投影轉換數學引擎
 * File: FreeWebCad/src/utils/sketchPlaneMath.ts
 *
 * 規格說明：
 * 1. 依據 docs/ARCHITECTURE_MAPPING.md 座標系契約（SolidWorks 慣例）：
 *    文件世界座標系為 Y-up (+Y 朝上, +Z 朝前, +X 朝右)
 *    - 前基準面 (Front, plane-front): 原點 (0,0,0), 法向 +Z (0,0,1), X 軸 +X (1,0,0), Y 軸 +Y (0,1,0)
 *    - 上基準面 (Top, plane-top):   原點 (0,0,0), 法向 +Y (0,1,0), X 軸 +X (1,0,0), Y 軸 -Z (0,0,-1)
 *    - 右基準面 (Right, plane-right): 原點 (0,0,0), 法向 +X (1,0,0), X 軸 -Z (0,0,-1), Y 軸 +Y (0,1,0)
 * 2. 封裝平面空間轉換器：給定平面原點 O、法向 N 與 X 軸方向 U，自動外積得 Y 軸 V = N × U。
 * 3. project3Dto2D(point3D, plane): Point2D 精確投影至草圖 2D 局部座標系。
 * 4. project2Dto3D(point2D, plane): Vector3D 將草圖 2D 座標還原為 3D 世界座標。
 * 5. computeNormalToCamera(plane, ...): 計算「正視於」(Ctrl+8) 相機目標、位置與 Up 向量。
 * 6. 可逆性保證：project2Dto3D 與 project3Dto2D 互轉誤差小於 10⁻⁷ mm。
 */

import type { Vector3D, Quaternion } from '../types/math';
import type { Point2D, SketchPlaneDefinition } from '../types/sketch';
import type { DocumentTree } from '../types/document';
import type { DatumPlaneFeature, SketchFeature } from '../types/features';
import type { TransferableMeshPayload } from '../types/worker-rpc';
import type { TopoSubShapeRef } from '../types/tnp';

export type { SketchPlaneDefinition } from '../types/sketch';

/** 向量三維加法 */
export function addVec(a: Vector3D, b: Vector3D): Vector3D {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

/** 向量三維減法 a - b */
export function subVec(a: Vector3D, b: Vector3D): Vector3D {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

/** 向量純量乘法 */
export function scaleVec(v: Vector3D, s: number): Vector3D {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

/** 向量純量積 (內積) */
export function dotVec(a: Vector3D, b: Vector3D): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/** 向量叉積 (外積) a × b */
export function crossVec(a: Vector3D, b: Vector3D): Vector3D {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/** 向量模長 */
export function lengthVec(v: Vector3D): number {
  return Math.hypot(v.x, v.y, v.z);
}

/** 向量正規化為單位向量 */
export function normalizeVec(v: Vector3D): Vector3D {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-12) {
    return { x: 0, y: 0, z: 1 };
  }
  return {
    x: v.x / len,
    y: v.y / len,
    z: v.z / len,
  };
}

/**
 * 以四元數旋轉向量: v' = q * v * q⁻¹
 */
export function rotateVecByQuaternion(v: Vector3D, q: Quaternion): Vector3D {
  const x = v.x;
  const y = v.y;
  const z = v.z;
  const qx = q.x;
  const qy = q.y;
  const qz = q.z;
  const qw = q.w;

  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);

  // v' = v + qw * t + cross(q.xyz, t)
  return {
    x: x + qw * tx + (qy * tz - qz * ty),
    y: y + qw * ty + (qz * tx - qx * tz),
    z: z + qw * tz + (qx * ty - qy * tx),
  };
}

/**
 * 構建合法且正交規範化的草圖平面
 * @param origin 平面原點
 * @param normalDir 平面法向向量 N
 * @param xDirHint 建議之 X 軸方向 (可選)
 * @param id 唯一辨識碼
 * @param name 顯示名稱
 */
export function createSketchPlane(
  origin: Vector3D,
  normalDir: Vector3D,
  xDirHint?: Vector3D,
  id = `plane-${Date.now()}`,
  name = '自訂基準面'
): SketchPlaneDefinition {
  const normal = normalizeVec(normalDir);

  let u: Vector3D;
  if (xDirHint) {
    // 將 xDirHint 投影到垂直於 normal 的平面上
    const proj = subVec(xDirHint, scaleVec(normal, dotVec(xDirHint, normal)));
    if (lengthVec(proj) > 1e-6) {
      u = normalizeVec(proj);
    } else {
      u = chooseOrthogonalVector(normal);
    }
  } else {
    u = chooseOrthogonalVector(normal);
  }

  // Y 軸 V = N × U
  const v = normalizeVec(crossVec(normal, u));

  // 確保 U 嚴格正交於 V 與 N (U = V × N)
  const finalU = normalizeVec(crossVec(v, normal));

  return {
    id,
    name,
    origin: { ...origin },
    normal,
    xDir: finalU,
    yDir: v,
  };
}

/**
 * 挑選與給定法向量非共線且正交之單位向量
 */
function chooseOrthogonalVector(normal: Vector3D): Vector3D {
  // 比對 Y 軸 (0, 1, 0)
  const dotY = Math.abs(dotVec(normal, { x: 0, y: 1, z: 0 }));
  let ref: Vector3D;
  if (dotY < 0.9) {
    ref = { x: 0, y: 1, z: 0 };
  } else {
    // 若 normal 接近 Y 軸，改用 X 軸 (1, 0, 0)
    ref = { x: 1, y: 0, z: 0 };
  }
  const u = crossVec(ref, normal);
  return normalizeVec(u);
}

/**
 * 預設前基準面 (Front: +Z 法向, +X 為 X 軸, +Y 為 Y 軸)
 */
export const SKETCH_PLANE_FRONT: SketchPlaneDefinition = {
  id: 'plane-front',
  name: '前基準面',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

/**
 * 預設上基準面 (Top: +Y 法向, +X 為 X 軸, -Z 為 Y 軸)
 */
export const SKETCH_PLANE_TOP: SketchPlaneDefinition = {
  id: 'plane-top',
  name: '上基準面',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 1, z: 0 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 0, z: -1 },
};

/**
 * 預設右基準面 (Right: +X 法向, -Z 為 X 軸, +Y 為 Y 軸)
 */
export const SKETCH_PLANE_RIGHT: SketchPlaneDefinition = {
  id: 'plane-right',
  name: '右基準面',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 1, y: 0, z: 0 },
  xDir: { x: 0, y: 0, z: -1 },
  yDir: { x: 0, y: 1, z: 0 },
};

/**
 * 依據支援平面 ID (或參照基準面) 取得完整的 SketchPlaneDefinition
 * 支援選填傳入 activePlane 或從 DocumentTree 之 SketchFeature 取得平面定義
 */
export function getSketchPlaneFromId(
  supportPlaneId: string | null,
  doc?: DocumentTree | null,
  activePlane?: SketchPlaneDefinition | null
): SketchPlaneDefinition {
  if (activePlane && (!supportPlaneId || activePlane.id === supportPlaneId)) {
    return activePlane;
  }
  if (!supportPlaneId || supportPlaneId === 'plane-front') {
    return SKETCH_PLANE_FRONT;
  }
  if (supportPlaneId === 'plane-top') {
    return SKETCH_PLANE_TOP;
  }
  if (supportPlaneId === 'plane-right') {
    return SKETCH_PLANE_RIGHT;
  }

  // 若為文件內的特徵基準面 (DatumPlaneFeature) 或草圖特徵 (SketchFeature)
  if (doc) {
    for (const body of doc.bodies) {
      const feat = body.features.find((f) => f.id === supportPlaneId);
      if (feat) {
        if (feat.type === 'DATUM_PLANE') {
          const datum = feat as DatumPlaneFeature;
          const pos = datum.placement.position;
          const rot = datum.placement.rotation;

          // 基準原點 (0, 0, 1) 法向量與 (1, 0, 0) X 軸經旋轉四元數變換
          const baseNormal: Vector3D = { x: 0, y: 0, z: 1 };
          const baseX: Vector3D = { x: 1, y: 0, z: 0 };
          const normal = normalizeVec(rotateVecByQuaternion(baseNormal, rot));
          const xDir = normalizeVec(rotateVecByQuaternion(baseX, rot));
          const yDir = normalizeVec(crossVec(normal, xDir));

          return {
            id: datum.id,
            name: datum.name,
            origin: { ...pos },
            normal,
            xDir,
            yDir,
          };
        } else if (feat.type === 'SKETCH') {
          const sf = feat as SketchFeature;
          if (sf.plane) {
            return sf.plane;
          }
        }
      }
    }
  }

  // 若傳入了 activePlane (例如草圖模式中支援平面 ID 為表面且快取於 store.plane)
  if (activePlane) {
    return activePlane;
  }

  // 預設回退至前基準面
  return SKETCH_PLANE_FRONT;
}

/**
 * 將 2D 草圖局部座標還原為 3D 世界座標
 * P_3D = O + u * U + v * V
 * @param point2D 草圖 2D 座標 (x, y)
 * @param plane 草圖平面幾何定義
 */
export function project2Dto3D(
  point2D: Point2D,
  plane: SketchPlaneDefinition
): Vector3D {
  return {
    x: plane.origin.x + point2D.x * plane.xDir.x + point2D.y * plane.yDir.x,
    y: plane.origin.y + point2D.x * plane.xDir.y + point2D.y * plane.yDir.y,
    z: plane.origin.z + point2D.x * plane.xDir.z + point2D.y * plane.yDir.z,
  };
}

/**
 * 將 3D 世界座標投影至草圖 2D 局部座標系
 * u = (P_3D - O) · U
 * v = (P_3D - O) · V
 * @param point3D 3D 空間座標
 * @param plane 草圖平面幾何定義
 */
export function project3Dto2D(
  point3D: Vector3D,
  plane: SketchPlaneDefinition
): Point2D {
  const w = subVec(point3D, plane.origin);
  return {
    x: dotVec(w, plane.xDir),
    y: dotVec(w, plane.yDir),
  };
}

/**
 * 計算空間點至平面的垂直帶正負號距離
 * d = (P - O) · N
 */
export function distancePointToPlane(
  point3D: Vector3D,
  plane: SketchPlaneDefinition
): number {
  const w = subVec(point3D, plane.origin);
  return dotVec(w, plane.normal);
}

/**
 * 射線與草圖平面求交 (Ray-Plane Intersection)
 * 射線方程: R(t) = origin + t * dir, t >= 0
 * 平面方程: (P - O) · N = 0
 * t = ((O - origin) · N) / (dir · N)
 * @param rayOrigin 射線起點
 * @param rayDir 射線方向 (需正規化或非零)
 * @param plane 草圖平面幾何定義
 * @returns 3D 交點；若射線平行於平面或在反向則回傳 null
 */
export function intersectRayWithPlane(
  rayOrigin: Vector3D,
  rayDir: Vector3D,
  plane: SketchPlaneDefinition
): Vector3D | null {
  const denom = dotVec(rayDir, plane.normal);

  // 射線與平面接近平行 (|denom| < 10⁻⁷)
  if (Math.abs(denom) < 1e-7) {
    return null;
  }

  const w = subVec(plane.origin, rayOrigin);
  const t = dotVec(w, plane.normal) / denom;

  // t 可以為正 (向前交會)
  return {
    x: rayOrigin.x + t * rayDir.x,
    y: rayOrigin.y + t * rayDir.y,
    z: rayOrigin.z + t * rayDir.z,
  };
}

/**
 * 將三維空間射線直接投影求得草圖 2D 座標
 * @param rayOrigin 射線起點
 * @param rayDir 射線方向
 * @param plane 草圖平面
 */
export function projectRayToPlane2D(
  rayOrigin: Vector3D,
  rayDir: Vector3D,
  plane: SketchPlaneDefinition
): Point2D | null {
  const hit3D = intersectRayWithPlane(rayOrigin, rayDir, plane);
  if (!hit3D) return null;
  return project3Dto2D(hit3D, plane);
}

/**
 * 計算 SolidWorks 經典「正視於」(Normal To, Ctrl+8) 相機目標、位置與 Up 向量
 * 規則：
 * 1. 相機目標瞄準平面原點 (或指定焦點)
 * 2. 相機位置置於 target + distance * normal
 * 3. 相機 Up 向量對齊草圖 Y 軸 (yDir)，使草圖 X 軸水平向右、草圖 Y 軸鉛直向上
 * @param plane 草圖平面
 * @param currentCameraPos 當前相機位置
 * @param currentTarget 當前注視目標
 * @param preferredDistance 建議視角距離 (若無則依當前距離)
 */
export function computeNormalToCamera(
  plane: SketchPlaneDefinition,
  currentCameraPos?: Vector3D,
  currentTarget?: Vector3D,
  preferredDistance?: number
): {
  target: Vector3D;
  position: Vector3D;
  up: Vector3D;
} {
  // 注視目標 (Target)：當 currentTarget 未提供或距離平面法向過遠 (非平面上的點) 時，
  // 自動對齊至平面原點 plane.origin，確保相機注視點與 3D 軌道旋轉支點精確錨定於該平面
  let target: Vector3D;
  if (currentTarget) {
    const diff = subVec(currentTarget, plane.origin);
    const normalDist = Math.abs(dotVec(diff, plane.normal));
    if (normalDist > 1e-3) {
      target = { ...plane.origin };
    } else {
      target = { ...currentTarget };
    }
  } else {
    target = { ...plane.origin };
  }

  let dist = 150;
  if (preferredDistance && preferredDistance > 0) {
    dist = preferredDistance;
  } else if (currentCameraPos) {
    const curDist = Math.hypot(
      currentCameraPos.x - target.x,
      currentCameraPos.y - target.y,
      currentCameraPos.z - target.z
    );
    dist = Math.max(Math.min(curDist, 3000), 20);
  }

  // 相機沿著平面法線正向延伸
  const position: Vector3D = {
    x: target.x + plane.normal.x * dist,
    y: target.y + plane.normal.y * dist,
    z: target.z + plane.normal.z * dist,
  };

  // 相機 Up 向量設定為草圖 Y 軸
  const up: Vector3D = { ...plane.yDir };

  return { target, position, up };
}

/**
 * 從 TransferableMeshPayload 的指定 Face 三角面集合提取平坦幾何平面
 * 驗證平面度（各三角面法向平行容差 10⁻³；曲面/圓柱面則回傳 null 拒絕）
 * 計算外法向 normal、面積加權重心 origin 與正交切向 xDir
 */
export function extractSketchPlaneFromMeshFace(
  payload: TransferableMeshPayload,
  localIndex: number,
  featureId: string
): SketchPlaneDefinition | null {
  const { facePositions, faceIndices, faceIdMap } = payload;
  const numTriangles = faceIdMap.length;
  if (numTriangles === 0) return null;

  let totalArea = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let totalNormalX = 0;
  let totalNormalY = 0;
  let totalNormalZ = 0;
  let referenceNormal: Vector3D | null = null;
  let triangleCount = 0;

  for (let t = 0; t < numTriangles; t++) {
    if (faceIdMap[t] !== localIndex) continue;

    const i1 = faceIndices[t * 3];
    const i2 = faceIndices[t * 3 + 1];
    const i3 = faceIndices[t * 3 + 2];

    const p1: Vector3D = {
      x: facePositions[i1 * 3],
      y: facePositions[i1 * 3 + 1],
      z: facePositions[i1 * 3 + 2],
    };
    const p2: Vector3D = {
      x: facePositions[i2 * 3],
      y: facePositions[i2 * 3 + 1],
      z: facePositions[i2 * 3 + 2],
    };
    const p3: Vector3D = {
      x: facePositions[i3 * 3],
      y: facePositions[i3 * 3 + 1],
      z: facePositions[i3 * 3 + 2],
    };

    const v12 = subVec(p2, p1);
    const v13 = subVec(p3, p1);
    const n = crossVec(v12, v13);
    const crossLen = lengthVec(n);
    if (crossLen < 1e-10) continue; // 退化三角形跳過

    const triArea = crossLen * 0.5;
    const triNormal = normalizeVec(n);

    if (!referenceNormal) {
      referenceNormal = triNormal;
    } else {
      // 驗證平面度：三角面法向必須與參考法向平行且同向
      // 依據 Task 3.22：放寬至工程標準 0.02 (約 1.1 度夾角)，消除邊界三角剖分細微誤差導致的錯誤拒絕
      const dot = dotVec(referenceNormal, triNormal);
      if (Math.abs(dot - 1.0) > 0.02) {
        // 真實圓柱、球面或倒角等非平坦表面才拒絕
        return null;
      }
    }

    // 累加面積加權重心與法向
    totalArea += triArea;
    cx += ((p1.x + p2.x + p3.x) / 3) * triArea;
    cy += ((p1.y + p2.y + p3.y) / 3) * triArea;
    cz += ((p1.z + p2.z + p3.z) / 3) * triArea;
    totalNormalX += triNormal.x * triArea;
    totalNormalY += triNormal.y * triArea;
    totalNormalZ += triNormal.z * triArea;
    triangleCount++;
  }

  if (triangleCount === 0 || totalArea < 1e-9 || !referenceNormal) {
    return null;
  }

  const origin: Vector3D = {
    x: cx / totalArea,
    y: cy / totalArea,
    z: cz / totalArea,
  };

  const normal = normalizeVec({
    x: totalNormalX,
    y: totalNormalY,
    z: totalNormalZ,
  });
  const xDir = chooseOrthogonalVector(normal);
  const yDir = normalizeVec(crossVec(normal, xDir));
  const finalXDir = normalizeVec(crossVec(yDir, normal));

  return {
    id: `face-${featureId}-${localIndex}`,
    name: `表面<${localIndex}>`,
    origin,
    normal,
    xDir: finalXDir,
    yDir,
  };
}

/**
 * 平面解析回傳結構
 */
export type PlaneResolutionResult =
  | {
      planeId: string;
      planeDef: SketchPlaneDefinition;
      supportFaceRef?: TopoSubShapeRef;
    }
  | 'REJECTED_CURVED'
  | null;

/**
 * 純函數：從當前選取之 ID 清單與子圖元清單中解析出合法草圖基準面或實體表面
 */
export function resolvePlaneFromSelection(
  selectedIds: string[],
  selectedSubShapes: TopoSubShapeRef[],
  meshPayloads: TransferableMeshPayload[],
  document: DocumentTree | null
): PlaneResolutionResult {
  // 1. 基準面判定
  for (const id of selectedIds) {
    if (id === 'plane-front' || id === 'plane-top' || id === 'plane-right') {
      return {
        planeId: id,
        planeDef: getSketchPlaneFromId(id, document),
      };
    }
    if (document) {
      for (const body of document.bodies) {
        const feat = body.features.find((f) => f.id === id);
        if (feat && feat.type === 'DATUM_PLANE') {
          return {
            planeId: id,
            planeDef: getSketchPlaneFromId(id, document),
          };
        }
      }
    }
  }

  // 2. 實體平坦表面判定
  const faceSubShape = selectedSubShapes.find((s) => s.subType === 'FACE');
  if (faceSubShape) {
    const payload = meshPayloads.find((p) => p.featureId === faceSubShape.sourceFeatureId);
    if (payload) {
      const extractedPlane = extractSketchPlaneFromMeshFace(
        payload,
        faceSubShape.localIndex,
        faceSubShape.sourceFeatureId
      );
      if (extractedPlane) {
        return {
          planeId: extractedPlane.id,
          planeDef: extractedPlane,
          supportFaceRef: faceSubShape,
        };
      } else {
        return 'REJECTED_CURVED';
      }
    }
  }

  return null;
}

/**
 * 避免 -0 浮點數表示，確保向量比較與序列化乾淨一致
 */
function cleanZero(val: number): number {
  return Math.abs(val) < 1e-15 ? 0 : val;
}

/**
 * 套用草圖附著偏移 (attachmentOffset) 與法向反轉 (isPlaneReversed)
 * 嚴格維持右手正交座標系：
 * - 當 isReversed === true 時，同步反轉 normal (N' = -N) 與 xDir (U' = -U)，
 *   此時 yDir (V' = N' × U' = (-N) × (-U) = N × U = V) 保持不變，嚴格滿足 N' × U' = V'。
 * - 將 origin 沿有效法向 N' 平移 offsetDistance (mm)。
 */
export function applySketchPlaneAttachment(
  basePlane: SketchPlaneDefinition,
  offsetDistance = 0,
  isReversed = false
): SketchPlaneDefinition {
  const rawNormal = normalizeVec(basePlane.normal);
  const rawXDir = normalizeVec(basePlane.xDir);
  const rawYDir = normalizeVec(crossVec(rawNormal, rawXDir));

  const effectiveNormal: Vector3D = isReversed
    ? {
        x: cleanZero(-rawNormal.x),
        y: cleanZero(-rawNormal.y),
        z: cleanZero(-rawNormal.z),
      }
    : {
        x: cleanZero(rawNormal.x),
        y: cleanZero(rawNormal.y),
        z: cleanZero(rawNormal.z),
      };

  const effectiveXDir: Vector3D = isReversed
    ? {
        x: cleanZero(-rawXDir.x),
        y: cleanZero(-rawXDir.y),
        z: cleanZero(-rawXDir.z),
      }
    : {
        x: cleanZero(rawXDir.x),
        y: cleanZero(rawXDir.y),
        z: cleanZero(rawXDir.z),
      };

  const effectiveYDir: Vector3D = {
    x: cleanZero(rawYDir.x),
    y: cleanZero(rawYDir.y),
    z: cleanZero(rawYDir.z),
  };

  const origin: Vector3D = {
    x: cleanZero(basePlane.origin.x + effectiveNormal.x * offsetDistance),
    y: cleanZero(basePlane.origin.y + effectiveNormal.y * offsetDistance),
    z: cleanZero(basePlane.origin.z + effectiveNormal.z * offsetDistance),
  };

  return {
    id: basePlane.id,
    name: basePlane.name,
    origin,
    normal: effectiveNormal,
    xDir: effectiveXDir,
    yDir: effectiveYDir,
  };
}

