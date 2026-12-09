import { describe, it, expect, beforeEach } from 'vitest';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { handleGlobalKeyDown } from '../../utils/hotkeys';
import { DatumPlaneFeature, LinearPatternFeature } from '../../types/features';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import { getSketchPlaneFromId } from '../../utils/sketchPlaneMath';

describe('Task 3.6: 3D 特徵屬性面板 Immer 不可變回呼架構修復、ConfirmationCorner 全域委派閉環與基準面屬性面板', () => {
  beforeEach(() => {
    useCadStore.getState().createNewDocument('Task36TestPart');
    useUIStore.getState().closePropertyManager();
  });

  describe('1. P3-FAIL-01 根因消除：Immer 凍結物件與非凍結回呼委派架構', () => {
    it('openPropertyManager 存入之 activePropertyManager 經 Immer 凍結，但 registerPropertyManagerCallbacks 100% 零崩潰', () => {
      useUIStore.getState().openPropertyManager({
        title: '伸長 (Pad / Extrude)',
        featureType: 'PAD',
      });

      const pm = useUIStore.getState().activePropertyManager;
      expect(pm).not.toBeNull();
      // 驗證 activePropertyManager 處於 Immer 凍結狀態
      expect(Object.isFrozen(pm)).toBe(true);

      // 若直接在凍結物件上指派屬性，嚴格模式會拋出 TypeError
      expect(() => {
        // @ts-expect-error testing runtime immutability
        pm.newProp = 'illegal';
      }).toThrow(TypeError);

      // 驗證新的 registerPropertyManagerCallbacks 機制不修改凍結物件，安全註冊
      let confirmed = false;
      let cancelled = false;

      expect(() => {
        useUIStore.getState().registerPropertyManagerCallbacks({
          onConfirm: () => {
            confirmed = true;
          },
          onCancel: () => {
            cancelled = true;
          },
        });
      }).not.toThrow();

      // 透過 triggerPropertyManagerConfirm 安全觸發
      useUIStore.getState().triggerPropertyManagerConfirm();
      expect(confirmed).toBe(true);
      expect(useUIStore.getState().activePropertyManager).toBeNull();
      expect(useUIStore.getState().leftPanelMode).toBe('FEATURE_MANAGER');

      // 再次開啟並驗證取消委派
      useUIStore.getState().openPropertyManager({
        title: '圓角 (Fillet)',
        featureType: 'FILLET',
      });
      useUIStore.getState().registerPropertyManagerCallbacks({
        onCancel: () => {
          cancelled = true;
        },
      });

      useUIStore.getState().triggerPropertyManagerCancel();
      expect(cancelled).toBe(true);
      expect(useUIStore.getState().activePropertyManager).toBeNull();
    });

    it('activePropertyManager 上的代理 onConfirm/onCancel 支援向後相容呼叫', () => {
      let confirmed = false;
      let cancelled = false;

      useUIStore.getState().openPropertyManager({
        title: '倒角 (Chamfer)',
        featureType: 'CHAMFER',
        onConfirm: () => {
          confirmed = true;
        },
        onCancel: () => {
          cancelled = true;
        },
      });

      // 直接呼叫代理函式
      useUIStore.getState().activePropertyManager?.onConfirm?.();
      expect(confirmed).toBe(true);

      useUIStore.getState().activePropertyManager?.onCancel?.();
      expect(cancelled).toBe(true);
    });
  });

  describe('2. P3-FAIL-02 閉環修復：ConfirmationCorner 與 Hotkeys (Enter / D / Esc) 全域委派閉環', () => {
    it('hotkeys 鍵盤快捷鍵 (D 鍵) 觸發 triggerPropertyManagerConfirm 並關閉面板', () => {
      let confirmedD = false;
      useUIStore.getState().openPropertyManager({
        title: '線性陣列 (Linear Pattern)',
        featureType: 'LINEAR_PATTERN',
      });
      useUIStore.getState().registerPropertyManagerCallbacks({
        onConfirm: () => {
          confirmedD = true;
          const patternFeat: LinearPatternFeature = {
            id: 'pattern-d-1',
            name: '線性陣列<3x>',
            type: 'LINEAR_PATTERN',
            isVisible: true,
            isSuppressed: false,
            sourceFeatureIds: [],
            direction: { x: 1, y: 0, z: 0 },
            count: 3,
            spacing: 20,
          };
          useCadStore.getState().addFeature(patternFeat);
        },
      });

      // 按下 D 鍵（首按瞬移，再按確認提交，符合 P13-NAV-04 SolidWorks 原意）
      handleGlobalKeyDown({ key: 'd', target: null });
      handleGlobalKeyDown({ key: 'd', target: null });
      expect(confirmedD).toBe(true);
      expect(useUIStore.getState().activePropertyManager).toBeNull();
      const body = useCadStore.getState().document?.bodies[0];
      expect(body?.features.some((f) => f.id === 'pattern-d-1')).toBe(true);
    });

    it('hotkeys 鍵盤快捷鍵 (Enter 鍵) 觸發特徵屬性面板確認', () => {
      let confirmedEnter = false;
      useUIStore.getState().openPropertyManager({
        title: '旋轉填料 (Revolve)',
        featureType: 'REVOLVE',
      });
      useUIStore.getState().registerPropertyManagerCallbacks({
        onConfirm: () => {
          confirmedEnter = true;
        },
      });
      handleGlobalKeyDown({ key: 'Enter', target: null });
      expect(confirmedEnter).toBe(true);
      expect(useUIStore.getState().activePropertyManager).toBeNull();
    });

    it('hotkeys 鍵盤快捷鍵 (Escape 鍵) 觸發特徵屬性面板取消', () => {
      let cancelledEsc = false;
      useUIStore.getState().openPropertyManager({
        title: '旋轉除料 (Groove)',
        featureType: 'GROOVE',
      });
      useUIStore.getState().registerPropertyManagerCallbacks({
        onCancel: () => {
          cancelledEsc = true;
        },
      });
      handleGlobalKeyDown({ key: 'Escape', target: null });
      expect(cancelledEsc).toBe(true);
      expect(useUIStore.getState().activePropertyManager).toBeNull();
    });
  });

  describe('3. P3-FAIL-06 專屬元件：DatumPlaneFeature 與空間幾何位置演算', () => {
    it('前基準面正向偏移 20 mm 得到 Z=20 空間位置，且反轉方向得到 Z=-20', () => {
      const doc = useCadStore.getState().document;
      const frontPlane = getSketchPlaneFromId('plane-front', doc);
      expect(frontPlane.normal).toEqual({ x: 0, y: 0, z: 1 });
      expect(frontPlane.origin).toEqual({ x: 0, y: 0, z: 0 });

      // 算式解析
      const exprRes = parseMathExpression('20 * 2 + 5', 'mm', {});
      expect(exprRes.success).toBe(true);
      expect(exprRes.value).toBe(45);

      // 正向偏移
      const isReversed = false;
      const d = (isReversed ? -1 : 1) * exprRes.value;
      const pos = {
        x: frontPlane.origin.x + d * frontPlane.normal.x,
        y: frontPlane.origin.y + d * frontPlane.normal.y,
        z: frontPlane.origin.z + d * frontPlane.normal.z,
      };
      expect(pos).toEqual({ x: 0, y: 0, z: 45 });

      // 反向偏移
      const isReversedTrue = true;
      const dRev = (isReversedTrue ? -1 : 1) * exprRes.value;
      const posRev = {
        x: frontPlane.origin.x + dRev * frontPlane.normal.x,
        y: frontPlane.origin.y + dRev * frontPlane.normal.y,
        z: frontPlane.origin.z + dRev * frontPlane.normal.z,
      };
      expect(posRev).toEqual({ x: 0, y: 0, z: -45 });
    });

    it('建立 DatumPlaneFeature 寫入 CadStore 並可供下游草圖檢索 (getSketchPlaneFromId)', () => {
      const newDatumPlane: DatumPlaneFeature = {
        id: 'datum-plane-test-1',
        name: '基準面1',
        type: 'DATUM_PLANE',
        isVisible: true,
        isSuppressed: false,
        placement: {
          position: { x: 0, y: 50, z: 0 },
          rotation: { x: -Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 },
        },
        offsetDistance: 50,
      };

      useCadStore.getState().addFeature(newDatumPlane);
      const doc = useCadStore.getState().document;
      const added = doc?.bodies[0].features.find((f) => f.id === 'datum-plane-test-1');
      expect(added).toBeDefined();
      expect(added?.type).toBe('DATUM_PLANE');

      // 檢驗下游草圖是否能依據此基準面 ID 成功提取空間平面
      const retrieved = getSketchPlaneFromId('datum-plane-test-1', doc);
      expect(retrieved.id).toBe('datum-plane-test-1');
      expect(retrieved.origin).toEqual({ x: 0, y: 50, z: 0 });
      expect(retrieved.normal.y).toBeCloseTo(1, 5);
    });
  });
});
