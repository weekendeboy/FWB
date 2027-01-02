/**
 * 觸控虛擬搖桿、對數縮放滑桿與直向螢幕最適縮放純數學模組
 * File: FreeWebCad/src/viewport/interaction/touchNavMath.ts
 */

export interface JoystickVelocityResult {
  /** 正規化水平搖桿偏移 (-1..1) */
  normX: number;
  /** 正規化垂直搖桿偏移 (-1..1) */
  normY: number;
  /** 死區正規化後的速度向量 (-1..1) */
  vx: number;
  /** 死區正規化後的速度向量 (-1..1) */
  vy: number;
  /** 扣除死區後的位移強度 (0..1) */
  magnitude: number;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * 計算虛擬旋轉搖桿輸出速度：
 * - 內圈死區 (deadzoneRatio) 歸零，防止輕微觸碰造成畫面抖動
 * - 外圈採非線性指數曲線 (gamma = 1.65)，微推可精細對位、推到底可快速翻轉視角
 */
export function computeJoystickVelocity(
  dxPx: number,
  dyPx: number,
  maxRadiusPx: number,
  deadzoneRatio = 0.14,
  gamma = 1.65
): JoystickVelocityResult {
  const safeMax = Math.max(1, maxRadiusPx);
  const rawLen = Math.hypot(dxPx, dyPx);
  if (rawLen < 1e-6) {
    return { normX: 0, normY: 0, vx: 0, vy: 0, magnitude: 0 };
  }

  const clampedLen = Math.min(rawLen, safeMax);
  const dirX = dxPx / rawLen;
  const dirY = dyPx / rawLen;
  const ratio = clampedLen / safeMax;
  const normX = dirX * ratio;
  const normY = dirY * ratio;

  if (ratio <= deadzoneRatio) {
    return { normX, normY, vx: 0, vy: 0, magnitude: 0 };
  }

  const scaled = (ratio - deadzoneRatio) / (1 - deadzoneRatio);
  const magnitude = Math.pow(Math.max(0, Math.min(1, scaled)), gamma);
  return {
    normX,
    normY,
    vx: dirX * magnitude,
    vy: dirY * magnitude,
    magnitude,
  };
}

/**
 * 透視相機距離 -> 對數正規化縮放值 t ∈ [0, 1]
 * t = 0 代表最遠（縮小），t = 1 代表最近（放大）
 */
export function distanceToNormalizedZoom(
  distance: number,
  minDistance: number,
  maxDistance: number
): number {
  const safeMin = Math.max(1e-4, minDistance);
  const safeMax = Math.max(safeMin * 1.01, maxDistance);
  const clamped = Math.max(safeMin, Math.min(safeMax, distance));
  const denom = Math.log(safeMax / safeMin);
  if (denom <= 1e-9) return 0.5;
  return clamp01(1 - Math.log(clamped / safeMin) / denom);
}

/**
 * 對數正規化縮放值 t ∈ [0, 1] -> 透視相機距離
 */
export function normalizedZoomToDistance(
  t: number,
  minDistance: number,
  maxDistance: number
): number {
  const safeMin = Math.max(1e-4, minDistance);
  const safeMax = Math.max(safeMin * 1.01, maxDistance);
  const clampedT = clamp01(t);
  return safeMin * Math.pow(safeMax / safeMin, 1 - clampedT);
}

/**
 * 正交相機 zoom -> 對數正規化縮放值 t ∈ [0, 1]
 */
export function orthoZoomToNormalized(
  zoom: number,
  minZoom: number,
  maxZoom: number
): number {
  const safeMin = Math.max(1e-4, minZoom);
  const safeMax = Math.max(safeMin * 1.01, maxZoom);
  const clamped = Math.max(safeMin, Math.min(safeMax, zoom));
  return clamp01(Math.log(clamped / safeMin) / Math.log(safeMax / safeMin));
}

/**
 * 對數正規化縮放值 t ∈ [0, 1] -> 正交相機 zoom
 */
export function normalizedToOrthoZoom(
  t: number,
  minZoom: number,
  maxZoom: number
): number {
  const safeMin = Math.max(1e-4, minZoom);
  const safeMax = Math.max(safeMin * 1.01, maxZoom);
  const clampedT = clamp01(t);
  return safeMin * Math.pow(safeMax / safeMin, clampedT);
}

export interface FitFrustumResult {
  /** 正交視椎寬度 */
  orthoWidth: number;
  /** 正交視椎高度 */
  orthoHeight: number;
  /** 透視相機建議距離 */
  perspectiveDistance: number;
}

/**
 * 依據視埠長寬比 (含手機直向 aspect < 1) 計算同時包覆水平與垂直範圍的最適視椎。
 * 解決舊版僅以垂直 FOV / 垂直高度計算導致直向小螢幕左右裁切的問題。
 */
export function computeFitFrustum(params: {
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  aspect: number;
  vFovRad: number;
  margin?: number;
  perspectiveMargin?: number;
}): FitFrustumResult {
  const { sizeX, sizeY, sizeZ, aspect, vFovRad } = params;
  const safeAspect = Math.max(0.1, Number.isFinite(aspect) ? aspect : 1);
  const orthoMargin = params.margin ?? 1.3;
  const perspMargin = params.perspectiveMargin ?? 1.5;

  const maxDim = Math.max(sizeX, sizeY, sizeZ, 20);
  const fitHeight = maxDim * orthoMargin;
  const fitWidth = maxDim * orthoMargin;

  let orthoHeight = fitHeight;
  let orthoWidth = orthoHeight * safeAspect;
  if (orthoWidth < fitWidth) {
    orthoWidth = fitWidth;
    orthoHeight = orthoWidth / safeAspect;
  }

  const safeVFov = Math.max(0.1, Math.min(Math.PI - 0.1, vFovRad));
  const tanHalfVFov = Math.tan(safeVFov / 2);
  const tanHalfHFov = tanHalfVFov * safeAspect;

  const boundingRadius = Math.max(
    Math.hypot(sizeX, sizeY, sizeZ) / 2,
    maxDim / 2
  );
  const distV = boundingRadius / tanHalfVFov;
  const distH = boundingRadius / Math.max(0.05, tanHalfHFov);
  const perspectiveDistance = Math.max(distV, distH) * perspMargin;

  return {
    orthoWidth,
    orthoHeight,
    perspectiveDistance,
  };
}
