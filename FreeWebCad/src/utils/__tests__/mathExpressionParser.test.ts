import { describe, it, expect } from 'vitest';
import { parseMathExpression } from '../mathExpressionParser';

describe('mathExpressionParser (智慧尺寸算式引擎)', () => {
  describe('基本四則運算與優先級', () => {
    it('應正確計算 100/2 為 50', () => {
      const res = parseMathExpression('100/2');
      expect(res.success).toBe(true);
      expect(res.value).toBe(50);
    });

    it('應正確計算 25.4 * 2 為 50.8', () => {
      const res = parseMathExpression('25.4 * 2');
      expect(res.success).toBe(true);
      expect(res.value).toBeCloseTo(50.8, 5);
    });

    it('應正確依括號優先級計算 (10 + 20) * 3 為 90', () => {
      const res = parseMathExpression('(10 + 20) * 3');
      expect(res.success).toBe(true);
      expect(res.value).toBe(90);
    });

    it('應正確計算連續運算 10 + 20 * 2 為 50', () => {
      const res = parseMathExpression('10 + 20 * 2');
      expect(res.success).toBe(true);
      expect(res.value).toBe(50);
    });

    it('應支援冪次運算 2^3 為 8 與 2^3 + 1 為 9', () => {
      expect(parseMathExpression('2^3').value).toBe(8);
      expect(parseMathExpression('2^3 + 1').value).toBe(9);
    });

    it('應支援正負單元運算子 -5 + 10 為 5', () => {
      expect(parseMathExpression('-5 + 10').value).toBe(5);
      expect(parseMathExpression('+(10 - 2)').value).toBe(8);
    });
  });

  describe('工程單位自動換算', () => {
    it('應正確換算 2 in 為 50.8 mm', () => {
      const res = parseMathExpression('2 in');
      expect(res.success).toBe(true);
      expect(res.value).toBeCloseTo(50.8, 5);
    });

    it('應正確換算 10 cm 為 100 mm', () => {
      const res = parseMathExpression('10 cm');
      expect(res.success).toBe(true);
      expect(res.value).toBe(100);
    });

    it('應正確換算 1.5 m 為 1500 mm', () => {
      const res = parseMathExpression('1.5 m');
      expect(res.success).toBe(true);
      expect(res.value).toBe(1500);
    });

    it('應支援多單位混合運算 1 in + 10 mm 為 35.4 mm', () => {
      const res = parseMathExpression('1 in + 10 mm');
      expect(res.success).toBe(true);
      expect(res.value).toBeCloseTo(35.4, 5);
    });

    it('角度模式下應正確處理 45 deg 與 1 rad', () => {
      const degRes = parseMathExpression('45 deg', 'deg');
      expect(degRes.success).toBe(true);
      expect(degRes.value).toBe(45);

      const radRes = parseMathExpression('1 rad', 'deg');
      expect(radRes.success).toBe(true);
      expect(radRes.value).toBeCloseTo(180 / Math.PI, 4);
    });
  });

  describe('工程數學函式與常數', () => {
    it('應支援 50 + sqrt(100) 為 60', () => {
      const res = parseMathExpression('50 + sqrt(100)');
      expect(res.success).toBe(true);
      expect(res.value).toBe(60);
    });

    it('應支援三角函式 sin, cos, tan 搭配 deg', () => {
      expect(parseMathExpression('sin(30 deg)').value).toBeCloseTo(0.5, 5);
      expect(parseMathExpression('cos(60 deg)').value).toBeCloseTo(0.5, 5);
      expect(parseMathExpression('tan(45 deg)').value).toBeCloseTo(1.0, 5);
    });

    it('應支援絕對值函式 abs(-25.4) 為 25.4', () => {
      expect(parseMathExpression('abs(-25.4)').value).toBeCloseTo(25.4, 5);
    });

    it('應支援數學常數 pi 與 e', () => {
      expect(parseMathExpression('2 * pi').value).toBeCloseTo(2 * Math.PI, 5);
      expect(parseMathExpression('e').value).toBeCloseTo(Math.E, 5);
    });
  });

  describe('錯誤防禦機制 (語法錯誤不崩潰、不拋出例外)', () => {
    it('除以零應回傳錯誤而非 Infinity', () => {
      const res = parseMathExpression('10/0');
      expect(res.success).toBe(false);
      expect(res.error).toBeDefined();
      expect(res.error).toContain('除以零');
    });

    it('非法非數字字元 (如 abc) 應回傳錯誤', () => {
      const res = parseMathExpression('abc');
      expect(res.success).toBe(false);
      expect(res.error).toBeDefined();
    });

    it('空字串應回傳錯誤', () => {
      const res = parseMathExpression('   ');
      expect(res.success).toBe(false);
      expect(res.error).toBeDefined();
    });

    it('括號未對齊應回傳錯誤', () => {
      const res = parseMathExpression('(10 + 20');
      expect(res.success).toBe(false);
      expect(res.error).toBeDefined();
    });

    it('負數開根號應回傳錯誤', () => {
      const res = parseMathExpression('sqrt(-4)');
      expect(res.success).toBe(false);
      expect(res.error).toContain('負數');
    });

    it('未預期的運算子應回傳錯誤', () => {
      const res = parseMathExpression('10 +* 5');
      expect(res.success).toBe(false);
      expect(res.error).toBeDefined();
    });

    it('小於 CAD 最小幾何容差 (1e-6 mm) 數值應提出警示與支援截斷 (P13-BOUND-05)', () => {
      // 1. 預設模式：放行數值但回傳警告提示
      const resWarn = parseMathExpression('1e-12');
      expect(resWarn.success).toBe(true);
      expect(resWarn.warning).toContain('CAD 最小幾何容差');

      // 2. 強制容差模式：阻止低於容差之微小尺寸
      const resEnforce = parseMathExpression('1e-12', 'mm', undefined, { enforceMinTolerance: true });
      expect(resEnforce.success).toBe(false);
      expect(resEnforce.error).toContain('尺寸小於 CAD 最小幾何容差');

      // 3. 截斷模式：將微小非零尺寸自動截斷至 1e-6 mm
      const resClamp = parseMathExpression('1e-12', 'mm', undefined, { clampMinTolerance: true });
      expect(resClamp.success).toBe(true);
      expect(resClamp.value).toBe(1e-6);

      // 4. 角度模式不受 mm 幾何容差限制
      const resDeg = parseMathExpression('1e-12 deg', 'deg');
      expect(resDeg.success).toBe(true);
      expect(resDeg.warning).toBeUndefined();
    });
  });
});
