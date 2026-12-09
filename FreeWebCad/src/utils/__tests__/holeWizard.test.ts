/**
 * Task 3.45 單元測試：ISO 公制標準螺紋孔與異型孔工程規格庫驗證
 * File: FreeWebCad/src/utils/__tests__/holeWizard.test.ts
 */

import { describe, it, expect } from 'vitest';
import {
  ISO_METRIC_COARSE_TABLE,
  ISO_METRIC_FINE_TABLE,
  STANDARD_METRIC_SIZES,
  getMetricHoleSpec,
  listMetricHoleSpecs,
  estimateCounterboreDimensions,
  estimateCountersinkDimensions,
  resolveHoleStandardValues,
  findClosestMetricSpec,
  computeHoleCutVolume,
  validateHoleParameters,
} from '../holeStandards';

describe('Task 3.45: ISO Metric Hole Standards & Engineering Calculations', () => {
  it('收錄 M2 至 M24 完整 16 種公制粗牙與細牙標準規格', () => {
    expect(STANDARD_METRIC_SIZES[0]).toBe('M2');
    expect(STANDARD_METRIC_SIZES[STANDARD_METRIC_SIZES.length - 1]).toBe('M24');
    expect(ISO_METRIC_COARSE_TABLE.length).toBe(16);
    expect(ISO_METRIC_FINE_TABLE.length).toBe(16);
    expect(listMetricHoleSpecs('NONE').length).toBe(0);
  });

  it('精確查表 ISO 2306 攻牙底孔徑、ISO 273 通孔配合徑、ISO 4762 沉頭與 ISO 10642 皿頭', () => {
    const m6Coarse = getMetricHoleSpec('ISO_METRIC_COARSE', 'M6');
    expect(m6Coarse).toBeDefined();
    expect(m6Coarse!.nominalDiameter).toBe(6.0);
    expect(m6Coarse!.pitch).toBe(1.0);
    expect(m6Coarse!.tapDrillDiameter).toBe(5.0);
    expect(m6Coarse!.clearance).toEqual({ CLOSE: 6.4, NORMAL: 6.6, LOOSE: 7.0 });
    expect(m6Coarse!.counterbore).toEqual({ diameter: 11.0, depth: 6.4 });
    expect(m6Coarse!.countersink).toEqual({ diameter: 13.5, angle: 90 });

    const m10Fine = getMetricHoleSpec('ISO_METRIC_FINE', 'm10x1.25');
    expect(m10Fine).toBeDefined();
    expect(m10Fine!.nominalDiameter).toBe(10.0);
    expect(m10Fine!.pitch).toBe(1.25);
    expect(m10Fine!.tapDrillDiameter).toBe(8.75);
    expect(m10Fine!.counterbore).toEqual({ diameter: 18.0, depth: 10.6 });
    expect(m10Fine!.countersink).toEqual({ diameter: 22.4, angle: 90 });
  });

  it('聯動推算螺紋底孔徑與通孔配合等級 (CLOSE / NORMAL / LOOSE)', () => {
    const tappedM8 = resolveHoleStandardValues({
      threadStandard: 'ISO_METRIC_COARSE',
      threadSize: 'M8',
      threaded: true,
      holeCutType: 'COUNTERBORE',
    });
    expect(tappedM8.diameter).toBe(6.8);
    expect(tappedM8.threadPitch).toBe(1.25);
    expect(tappedM8.holeCutDiameter).toBe(15.0);
    expect(tappedM8.holeCutDepth).toBe(8.6);

    const clearanceM8Loose = resolveHoleStandardValues({
      threadStandard: 'ISO_METRIC_COARSE',
      threadSize: 'M8',
      fitType: 'LOOSE',
      threaded: false,
      holeCutType: 'COUNTERSINK',
    });
    expect(clearanceM8Loose.diameter).toBe(10.0);
    expect(clearanceM8Loose.holeCutDiameter).toBe(18.0);
    expect(clearanceM8Loose.holeCutAngle).toBe(90);
  });

  it('支援公式推算與直徑反查最接近公制規格', () => {
    expect(estimateCounterboreDimensions(10)).toEqual({ diameter: 16, depth: 10 });
    expect(estimateCountersinkDimensions(10)).toEqual({ diameter: 22.4, angle: 90 });

    const closestByTap = findClosestMetricSpec(8.5, 'ISO_METRIC_COARSE', true);
    expect(closestByTap?.size).toBe('M10');

    const closestByNom = findClosestMetricSpec(11.9, 'ISO_METRIC_COARSE', false);
    expect(closestByNom?.size).toBe('M12');
  });

  it('正確計算簡單孔、沉頭孔、皿頭孔與 118° 鑽尖理論切除體積 V_cut', () => {
    // 1. 簡單平底孔 Ø6, H=10 => π * 3^2 * 10 = 90π
    const vSimple = computeHoleCutVolume({
      diameter: 6,
      depth: 10,
      holeCutType: 'NONE',
      drillPoint: 'FLAT',
    });
    expect(vSimple).toBeCloseTo(Math.PI * 9 * 10, 6);

    // 2. M6 沉頭孔：CB Ø11 x 6.4 + 主孔 Ø6.6 x (15 - 6.4)
    const vCb = computeHoleCutVolume({
      diameter: 6.6,
      depth: 15,
      holeCutType: 'COUNTERBORE',
      holeCutDiameter: 11.0,
      holeCutDepth: 6.4,
      drillPoint: 'FLAT',
    });
    const expectedCb = Math.PI * 5.5 * 5.5 * 6.4 + Math.PI * 3.3 * 3.3 * (15 - 6.4);
    expect(vCb).toBeCloseTo(expectedCb, 6);

    // 3. M10 皿頭孔 (90°)：CS Ø22.4 + 主孔 Ø11 x 20 + 118° 鑽尖
    const rCs = 11.2;
    const rMain = 5.5;
    const hCs = rCs - rMain; // tan(45°) = 1
    const hTip = rMain / Math.tan((59 * Math.PI) / 180);
    const expectedCs =
      (Math.PI * hCs * (rCs * rCs + rCs * rMain + rMain * rMain)) / 3 +
      Math.PI * rMain * rMain * (20 - hCs) +
      (Math.PI * rMain * rMain * hTip) / 3;
    const vCs = computeHoleCutVolume({
      diameter: 11.0,
      depth: 20,
      holeCutType: 'COUNTERSINK',
      holeCutDiameter: 22.4,
      holeCutAngle: 90,
      drillPoint: 'ANGLED',
      drillPointAngle: 118,
    });
    expect(vCs).toBeCloseTo(expectedCs, 6);
  });

  it('嚴格驗證異型孔幾何參數邊界條件並回傳明確錯誤訊息', () => {
    expect(
      validateHoleParameters({
        diameter: 6,
        depth: 15,
        depthType: 'DIMENSION',
        holeCutType: 'COUNTERBORE',
        holeCutDiameter: 5,
        holeCutDepth: 5,
        drillPoint: 'ANGLED',
        drillPointAngle: 118,
      })
    ).toEqual({ valid: false, error: '沉頭外徑必須大於主孔直徑' });

    expect(
      validateHoleParameters({
        diameter: 6,
        depth: 10,
        depthType: 'DIMENSION',
        holeCutType: 'COUNTERBORE',
        holeCutDiameter: 11,
        holeCutDepth: 10,
        drillPoint: 'FLAT',
        drillPointAngle: 118,
      })
    ).toEqual({ valid: false, error: '沉頭深度必須小於主孔總深度' });

    expect(
      validateHoleParameters({
        diameter: 10,
        depth: 20,
        depthType: 'DIMENSION',
        holeCutType: 'COUNTERSINK',
        holeCutDiameter: 22,
        holeCutAngle: 90,
        drillPoint: 'ANGLED',
        drillPointAngle: 135,
      })
    ).toEqual({ valid: true });
  });
});
