/**
 * ISO 公制標準螺紋孔、沉頭孔 (ISO 4762)、皿頭孔 (ISO 10642) 與通孔配合 (ISO 273) 工程規格庫
 * File: FreeWebCad/src/utils/holeStandards.ts
 *
 * 數值來源對齊 FreeCAD PartDesign::Hole (FeatureHole.cpp) 及 ISO 2306 / ISO 273 / ISO 4762 / ISO 10642 標準。
 */

import type {
  HoleCutType,
  HoleDepthType,
  HoleDrillPointType,
  HoleFitType,
  HoleThreadStandard,
} from '../types/features';

export interface MetricHoleStandardEntry {
  /** 公稱規格名稱，例如 'M6' */
  size: string;
  /** 完整標註，例如 'M6x1.0' 或 'M6x0.75' */
  designation: string;
  /** 公稱螺紋大徑 d (mm) */
  nominalDiameter: number;
  /** 螺距 P (mm) */
  pitch: number;
  /** 攻牙底孔直徑 Tap Drill (mm, ISO 2306 / d - P) */
  tapDrillDiameter: number;
  /** 通孔配合直徑 (mm, ISO 273) */
  clearance: {
    CLOSE: number;
    NORMAL: number;
    LOOSE: number;
  };
  /** 內六角沉頭孔規格 (ISO 4762 / DIN 974-1) */
  counterbore: {
    diameter: number;
    depth: number;
  };
  /** 沉頭皿頭孔規格 (ISO 10642 / DIN 74-AF) */
  countersink: {
    diameter: number;
    angle: number;
  };
}

interface RawMetricSpec {
  size: string;
  nominalDiameter: number;
  coarsePitch: number;
  coarseTapDrill: number;
  finePitch: number;
  fineTapDrill: number;
  clearanceClose: number;
  clearanceNormal: number;
  clearanceLoose: number;
  cbDiameter: number;
  cbDepth: number;
  csDiameter: number;
}

const METRIC_M2_TO_M24_DATA: readonly RawMetricSpec[] = [
  {
    size: 'M2',
    nominalDiameter: 2.0,
    coarsePitch: 0.4,
    coarseTapDrill: 1.6,
    finePitch: 0.25,
    fineTapDrill: 1.75,
    clearanceClose: 2.2,
    clearanceNormal: 2.4,
    clearanceLoose: 2.6,
    cbDiameter: 4.4,
    cbDepth: 2.4,
    csDiameter: 4.4,
  },
  {
    size: 'M2.5',
    nominalDiameter: 2.5,
    coarsePitch: 0.45,
    coarseTapDrill: 2.05,
    finePitch: 0.35,
    fineTapDrill: 2.15,
    clearanceClose: 2.7,
    clearanceNormal: 2.9,
    clearanceLoose: 3.1,
    cbDiameter: 5.4,
    cbDepth: 2.9,
    csDiameter: 5.5,
  },
  {
    size: 'M3',
    nominalDiameter: 3.0,
    coarsePitch: 0.5,
    coarseTapDrill: 2.5,
    finePitch: 0.35,
    fineTapDrill: 2.65,
    clearanceClose: 3.2,
    clearanceNormal: 3.4,
    clearanceLoose: 3.6,
    cbDiameter: 6.0,
    cbDepth: 3.4,
    csDiameter: 6.5,
  },
  {
    size: 'M3.5',
    nominalDiameter: 3.5,
    coarsePitch: 0.6,
    coarseTapDrill: 2.9,
    finePitch: 0.35,
    fineTapDrill: 3.15,
    clearanceClose: 3.7,
    clearanceNormal: 3.9,
    clearanceLoose: 4.2,
    cbDiameter: 6.8,
    cbDepth: 3.9,
    csDiameter: 7.6,
  },
  {
    size: 'M4',
    nominalDiameter: 4.0,
    coarsePitch: 0.7,
    coarseTapDrill: 3.3,
    finePitch: 0.5,
    fineTapDrill: 3.5,
    clearanceClose: 4.3,
    clearanceNormal: 4.5,
    clearanceLoose: 4.8,
    cbDiameter: 8.0,
    cbDepth: 4.4,
    csDiameter: 9.0,
  },
  {
    size: 'M5',
    nominalDiameter: 5.0,
    coarsePitch: 0.8,
    coarseTapDrill: 4.2,
    finePitch: 0.5,
    fineTapDrill: 4.5,
    clearanceClose: 5.3,
    clearanceNormal: 5.5,
    clearanceLoose: 5.8,
    cbDiameter: 10.0,
    cbDepth: 5.4,
    csDiameter: 11.2,
  },
  {
    size: 'M6',
    nominalDiameter: 6.0,
    coarsePitch: 1.0,
    coarseTapDrill: 5.0,
    finePitch: 0.75,
    fineTapDrill: 5.25,
    clearanceClose: 6.4,
    clearanceNormal: 6.6,
    clearanceLoose: 7.0,
    cbDiameter: 11.0,
    cbDepth: 6.4,
    csDiameter: 13.5,
  },
  {
    size: 'M8',
    nominalDiameter: 8.0,
    coarsePitch: 1.25,
    coarseTapDrill: 6.8,
    finePitch: 1.0,
    fineTapDrill: 7.0,
    clearanceClose: 8.4,
    clearanceNormal: 9.0,
    clearanceLoose: 10.0,
    cbDiameter: 15.0,
    cbDepth: 8.6,
    csDiameter: 18.0,
  },
  {
    size: 'M10',
    nominalDiameter: 10.0,
    coarsePitch: 1.5,
    coarseTapDrill: 8.5,
    finePitch: 1.25,
    fineTapDrill: 8.75,
    clearanceClose: 10.5,
    clearanceNormal: 11.0,
    clearanceLoose: 12.0,
    cbDiameter: 18.0,
    cbDepth: 10.6,
    csDiameter: 22.4,
  },
  {
    size: 'M12',
    nominalDiameter: 12.0,
    coarsePitch: 1.75,
    coarseTapDrill: 10.2,
    finePitch: 1.25,
    fineTapDrill: 10.75,
    clearanceClose: 13.0,
    clearanceNormal: 13.5,
    clearanceLoose: 14.5,
    cbDiameter: 20.0,
    cbDepth: 12.6,
    csDiameter: 27.0,
  },
  {
    size: 'M14',
    nominalDiameter: 14.0,
    coarsePitch: 2.0,
    coarseTapDrill: 12.0,
    finePitch: 1.5,
    fineTapDrill: 12.5,
    clearanceClose: 15.0,
    clearanceNormal: 15.5,
    clearanceLoose: 16.5,
    cbDiameter: 23.0,
    cbDepth: 14.6,
    csDiameter: 31.0,
  },
  {
    size: 'M16',
    nominalDiameter: 16.0,
    coarsePitch: 2.0,
    coarseTapDrill: 14.0,
    finePitch: 1.5,
    fineTapDrill: 14.5,
    clearanceClose: 17.0,
    clearanceNormal: 17.5,
    clearanceLoose: 18.5,
    cbDiameter: 26.0,
    cbDepth: 16.6,
    csDiameter: 34.0,
  },
  {
    size: 'M18',
    nominalDiameter: 18.0,
    coarsePitch: 2.5,
    coarseTapDrill: 15.5,
    finePitch: 1.5,
    fineTapDrill: 16.5,
    clearanceClose: 19.0,
    clearanceNormal: 20.0,
    clearanceLoose: 21.0,
    cbDiameter: 29.0,
    cbDepth: 18.6,
    csDiameter: 36.5,
  },
  {
    size: 'M20',
    nominalDiameter: 20.0,
    coarsePitch: 2.5,
    coarseTapDrill: 17.5,
    finePitch: 1.5,
    fineTapDrill: 18.5,
    clearanceClose: 21.0,
    clearanceNormal: 22.0,
    clearanceLoose: 24.0,
    cbDiameter: 33.0,
    cbDepth: 20.6,
    csDiameter: 40.5,
  },
  {
    size: 'M22',
    nominalDiameter: 22.0,
    coarsePitch: 2.5,
    coarseTapDrill: 19.5,
    finePitch: 1.5,
    fineTapDrill: 20.5,
    clearanceClose: 23.0,
    clearanceNormal: 24.0,
    clearanceLoose: 26.0,
    cbDiameter: 36.0,
    cbDepth: 22.6,
    csDiameter: 42.0,
  },
  {
    size: 'M24',
    nominalDiameter: 24.0,
    coarsePitch: 3.0,
    coarseTapDrill: 21.0,
    finePitch: 2.0,
    fineTapDrill: 22.0,
    clearanceClose: 25.0,
    clearanceNormal: 26.0,
    clearanceLoose: 28.0,
    cbDiameter: 39.0,
    cbDepth: 24.6,
    csDiameter: 44.0,
  },
];

function buildEntry(raw: RawMetricSpec, isFine: boolean): MetricHoleStandardEntry {
  const pitch = isFine ? raw.finePitch : raw.coarsePitch;
  const tapDrillDiameter = isFine ? raw.fineTapDrill : raw.coarseTapDrill;
  return {
    size: raw.size,
    designation: `${raw.size}x${pitch}`,
    nominalDiameter: raw.nominalDiameter,
    pitch,
    tapDrillDiameter,
    clearance: {
      CLOSE: raw.clearanceClose,
      NORMAL: raw.clearanceNormal,
      LOOSE: raw.clearanceLoose,
    },
    counterbore: {
      diameter: raw.cbDiameter,
      depth: raw.cbDepth,
    },
    countersink: {
      diameter: raw.csDiameter,
      angle: 90,
    },
  };
}

export const ISO_METRIC_COARSE_TABLE: readonly MetricHoleStandardEntry[] =
  METRIC_M2_TO_M24_DATA.map((d) => buildEntry(d, false));

export const ISO_METRIC_FINE_TABLE: readonly MetricHoleStandardEntry[] =
  METRIC_M2_TO_M24_DATA.map((d) => buildEntry(d, true));

export const STANDARD_METRIC_SIZES: readonly string[] = METRIC_M2_TO_M24_DATA.map((d) => d.size);

/**
 * 依據標準與規格字串 (支援 'M6' 或 'M6x1.0' 或 'm6') 查詢工程孔規格
 */
export function getMetricHoleSpec(
  standard: HoleThreadStandard,
  threadSize: string
): MetricHoleStandardEntry | undefined {
  if (standard === 'NONE') return undefined;
  const table =
    standard === 'ISO_METRIC_FINE' ? ISO_METRIC_FINE_TABLE : ISO_METRIC_COARSE_TABLE;
  const normalized = threadSize.trim().toUpperCase();
  const baseSize = normalized.split('X')[0];
  return (
    table.find((e) => e.designation.toUpperCase() === normalized) ??
    table.find((e) => e.size.toUpperCase() === baseSize)
  );
}

/**
 * 列出指定螺紋標準下所有規格名稱 (M2 ~ M24)
 */
export function listMetricHoleSpecs(standard: HoleThreadStandard): readonly MetricHoleStandardEntry[] {
  if (standard === 'ISO_METRIC_FINE') return ISO_METRIC_FINE_TABLE;
  if (standard === 'ISO_METRIC_COARSE') return ISO_METRIC_COARSE_TABLE;
  return [];
}

/**
 * 公式推算預設沉頭規格 (對應 FreeCAD FeatureHole::calculateAndSetCounterbore)
 */
export function estimateCounterboreDimensions(diameter: number): {
  diameter: number;
  depth: number;
} {
  const safeDia = Math.max(0.5, diameter);
  return {
    diameter: Number((1.5 * safeDia + 1.0).toFixed(2)),
    depth: Number(safeDia.toFixed(2)),
  };
}

/**
 * 公式推算預設皿頭規格 (對應 FreeCAD FeatureHole::calculateAndSetCountersink)
 */
export function estimateCountersinkDimensions(diameter: number): {
  diameter: number;
  angle: number;
} {
  const safeDia = Math.max(0.5, diameter);
  return {
    diameter: Number((2.24 * safeDia).toFixed(2)),
    angle: 90,
  };
}

export interface HoleStandardResolutionInput {
  threadStandard: HoleThreadStandard;
  threadSize?: string;
  fitType?: HoleFitType;
  threaded: boolean;
  holeCutType: HoleCutType;
}

export interface ResolvedHoleStandardValues {
  diameter: number;
  threadPitch: number;
  holeCutDiameter?: number;
  holeCutDepth?: number;
  holeCutAngle?: number;
  spec?: MetricHoleStandardEntry;
}

/**
 * 依據所選工程標準、螺紋規格、配合等級與是否攻牙，自動推算並回傳標準尺寸組合
 */
export function resolveHoleStandardValues(
  input: HoleStandardResolutionInput
): ResolvedHoleStandardValues {
  const {
    threadStandard,
    threadSize = 'M6',
    fitType = 'NORMAL',
    threaded,
    holeCutType,
  } = input;

  const spec = getMetricHoleSpec(threadStandard, threadSize);
  if (!spec) {
    const fallbackDia = 6.0;
    const cb = estimateCounterboreDimensions(fallbackDia);
    const cs = estimateCountersinkDimensions(fallbackDia);
    return {
      diameter: fallbackDia,
      threadPitch: 1.0,
      holeCutDiameter:
        holeCutType === 'COUNTERBORE'
          ? cb.diameter
          : holeCutType === 'COUNTERSINK'
          ? cs.diameter
          : undefined,
      holeCutDepth: holeCutType === 'COUNTERBORE' ? cb.depth : undefined,
      holeCutAngle: holeCutType === 'COUNTERSINK' ? cs.angle : undefined,
    };
  }

  const diameter = threaded ? spec.tapDrillDiameter : spec.clearance[fitType];

  return {
    diameter,
    threadPitch: spec.pitch,
    holeCutDiameter:
      holeCutType === 'COUNTERBORE'
        ? spec.counterbore.diameter
        : holeCutType === 'COUNTERSINK'
        ? spec.countersink.diameter
        : undefined,
    holeCutDepth: holeCutType === 'COUNTERBORE' ? spec.counterbore.depth : undefined,
    holeCutAngle: holeCutType === 'COUNTERSINK' ? spec.countersink.angle : undefined,
    spec,
  };
}

/**
 * 依目標直徑反查最接近之 ISO 公制規格
 */
export function findClosestMetricSpec(
  diameter: number,
  standard: HoleThreadStandard = 'ISO_METRIC_COARSE',
  threaded = false
): MetricHoleStandardEntry | undefined {
  const table = listMetricHoleSpecs(standard);
  if (table.length === 0) return undefined;
  let best = table[0];
  let bestDiff = Infinity;
  for (const entry of table) {
    const refDia = threaded ? entry.tapDrillDiameter : entry.nominalDiameter;
    const diff = Math.abs(refDia - diameter);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = entry;
    }
  }
  return best;
}

export interface HoleVolumeParams {
  diameter: number;
  depth: number;
  depthType?: HoleDepthType;
  holeCutType: HoleCutType;
  holeCutDiameter?: number;
  holeCutDepth?: number;
  holeCutAngle?: number;
  drillPoint: HoleDrillPointType;
  drillPointAngle?: number;
}

/**
 * 計算工程標準孔於實體內移除之理論體積 V_cut (mm³)，供規格檢驗與幾何精度誤差比對
 */
export function computeHoleCutVolume(params: HoleVolumeParams): number {
  const {
    diameter,
    depth,
    depthType = 'DIMENSION',
    holeCutType,
    holeCutDiameter,
    holeCutDepth,
    holeCutAngle = 90,
    drillPoint,
    drillPointAngle = 118,
  } = params;

  if (diameter <= 0 || depth <= 0) return 0;
  const r = diameter / 2;
  let volume = 0;
  let mainCylHeight = depth;

  if (holeCutType === 'COUNTERBORE' && holeCutDiameter && holeCutDepth) {
    const rCb = holeCutDiameter / 2;
    const hCb = Math.min(holeCutDepth, depth);
    volume += Math.PI * rCb * rCb * hCb;
    mainCylHeight = Math.max(0, depth - hCb);
  } else if (holeCutType === 'COUNTERSINK' && holeCutDiameter && holeCutDiameter > diameter) {
    const rCs = holeCutDiameter / 2;
    const halfAngleRad = ((holeCutAngle / 2) * Math.PI) / 180;
    const tanHalf = Math.tan(halfAngleRad);
    if (tanHalf > 1e-9) {
      const hCsFull = (rCs - r) / tanHalf;
      if (hCsFull <= depth) {
        volume += (Math.PI * hCsFull * (rCs * rCs + rCs * r + r * r)) / 3;
        mainCylHeight = depth - hCsFull;
      } else {
        const rBot = Math.max(0, rCs - depth * tanHalf);
        volume += (Math.PI * depth * (rCs * rCs + rCs * rBot + rBot * rBot)) / 3;
        mainCylHeight = 0;
      }
    }
  }

  volume += Math.PI * r * r * mainCylHeight;

  if (drillPoint === 'ANGLED' && depthType !== 'THROUGH_ALL') {
    const tipHalfAngleRad = ((drillPointAngle / 2) * Math.PI) / 180;
    const tanTip = Math.tan(tipHalfAngleRad);
    if (tanTip > 1e-9) {
      const hTip = r / tanTip;
      volume += (Math.PI * r * r * hTip) / 3;
    }
  }

  return volume;
}

export interface HoleValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * 檢驗異型孔工程參數幾何合法性
 */
export function validateHoleParameters(params: {
  diameter: number;
  depth: number;
  depthType: HoleDepthType;
  holeCutType: HoleCutType;
  holeCutDiameter?: number;
  holeCutDepth?: number;
  holeCutAngle?: number;
  drillPoint: HoleDrillPointType;
  drillPointAngle: number;
}): HoleValidationResult {
  if (!Number.isFinite(params.diameter) || params.diameter <= 0.05) {
    return { valid: false, error: '孔徑必須大於 0.05 mm' };
  }
  if (params.depthType === 'DIMENSION' && (!Number.isFinite(params.depth) || params.depth <= 0.05)) {
    return { valid: false, error: '孔深必須大於 0.05 mm' };
  }
  if (params.holeCutType === 'COUNTERBORE') {
    const cbDia = params.holeCutDiameter ?? 0;
    const cbDepth = params.holeCutDepth ?? 0;
    if (cbDia <= params.diameter) {
      return { valid: false, error: '沉頭外徑必須大於主孔直徑' };
    }
    if (cbDepth <= 0) {
      return { valid: false, error: '沉頭深度必須大於 0 mm' };
    }
    if (params.depthType === 'DIMENSION' && cbDepth >= params.depth) {
      return { valid: false, error: '沉頭深度必須小於主孔總深度' };
    }
  }
  if (params.holeCutType === 'COUNTERSINK') {
    const csDia = params.holeCutDiameter ?? 0;
    const csAngle = params.holeCutAngle ?? 90;
    if (csDia <= params.diameter) {
      return { valid: false, error: '皿頭外徑必須大於主孔直徑' };
    }
    if (!Number.isFinite(csAngle) || csAngle <= 1 || csAngle >= 179) {
      return { valid: false, error: '皿頭錐角必須介於 1° 至 179° 之間' };
    }
  }
  if (params.drillPoint === 'ANGLED') {
    if (!Number.isFinite(params.drillPointAngle) || params.drillPointAngle <= 1 || params.drillPointAngle >= 179) {
      return { valid: false, error: '鑽尖角度必須介於 1° 至 179° 之間' };
    }
  }
  return { valid: true };
}
