import { describe, it, expect, beforeEach } from 'vitest';
import {
  parseMathExpression,
  evaluateVariableTable,
  isFormulaExpression,
} from '../mathExpressionParser';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';
import { SketchLineEntity } from '../../types/sketch';

describe('Task 2.31: 全域設計變數表、跨尺寸參數表達式引擎與動態公式依賴重算', () => {
  beforeEach(() => {
    useCadStore.getState().createNewDocument('TestDoc');
    useSketchStore.getState().resetSketch();
  });

  describe('1. mathExpressionParser 擴充能力 (前導 = 號、符號變數查表、min/max/反三角函式)', () => {
    it('應支援前導 = 號與符號變數查表 (含精確匹配與大小寫不敏感回退)', () => {
      const vars = { Width: 100, Thickness: 12, d1: 40 };

      const r1 = parseMathExpression('= Width / 2 + 5', 'mm', vars);
      expect(r1.success).toBe(true);
      expect(r1.value).toBe(55);

      const r2 = parseMathExpression('width * 2 + THICKNESS', 'mm', vars);
      expect(r2.success).toBe(true);
      expect(r2.value).toBe(212);

      const r3 = parseMathExpression('= d1 * 1.5', 'mm', vars);
      expect(r3.success).toBe(true);
      expect(r3.value).toBe(60);
    });

    it('遇到未定義的參數變數時應回傳明確錯誤訊息', () => {
      const res = parseMathExpression('= UnknownParam * 2', 'mm', { Width: 100 });
      expect(res.success).toBe(false);
      expect(res.error).toBe('未知的參數變數 "UnknownParam"');
    });

    it('應支援 min, max 與 asin, acos, atan 工程數學函式', () => {
      expect(parseMathExpression('min(100, 45, 80)').value).toBe(45);
      expect(parseMathExpression('max(10, 25 * 2, 30)').value).toBe(50);
      expect(parseMathExpression('asin(0.5)').value).toBeCloseTo(Math.PI / 6, 6);
      expect(parseMathExpression('acos(0.5)').value).toBeCloseTo(Math.PI / 3, 6);
      expect(parseMathExpression('atan(1)').value).toBeCloseTo(Math.PI / 4, 6);

      // 超出定義域 [-1, 1] 防護
      const invalidAsin = parseMathExpression('asin(1.5)');
      expect(invalidAsin.success).toBe(false);
      expect(invalidAsin.error).toContain('asin');
    });

    it('isFormulaExpression 應正確區分純常數與動態公式', () => {
      expect(isFormulaExpression('50')).toBe(false);
      expect(isFormulaExpression('25.40')).toBe(false);
      expect(isFormulaExpression('= 50')).toBe(true);
      expect(isFormulaExpression('Width / 2')).toBe(true);
      expect(isFormulaExpression('100 / 2')).toBe(true);
    });
  });

  describe('2. evaluateVariableTable 拓撲 DAG 求值與循環參照攔截 (Cycle Detection)', () => {
    it('應依據 DAG 拓撲順序自動解析跨變數多層依賴 (不受宣告順序影響)', () => {
      const { values, errors } = evaluateVariableTable(
        {
          TotalLength: '= BaseWidth + Margin * 2',
          Margin: 'Thickness * 1.5',
          BaseWidth: 'Width / 2',
        },
        { Width: 200, Thickness: 10 }
      );

      expect(Object.keys(errors)).toHaveLength(0);
      expect(values.BaseWidth).toBe(100);
      expect(values.Margin).toBe(15);
      expect(values.TotalLength).toBe(130);
    });

    it('應精確攔截雙節點與多節點循環參照，絕不陷入無窮遞迴', () => {
      const res2 = evaluateVariableTable({
        A: 'B + 1',
        B: 'A * 2',
      });
      expect(res2.errors.A).toBe('循環參照錯誤: A -> B -> A');
      expect(res2.errors.B).toBe('循環參照錯誤: A -> B -> A');

      const resSelf = evaluateVariableTable({
        SelfVar: 'SelfVar + 10',
      });
      expect(resSelf.errors.SelfVar).toBe('循環參照錯誤: SelfVar -> SelfVar');
    });
  });

  describe('3. 全域設計變數表 (DocumentTree.variables) 與跨尺寸動態連動 + PlaneGCS 求解', () => {
    it('修改全域變數或上游命名約束時，應自動更新下游約束並驅動 PlaneGCS 幾何求解', async () => {
      const cadStore = useCadStore.getState();

      // 1. 建立全域設計變數 Width = 100, Offset = Width / 10 (10)
      expect(cadStore.setGlobalVariable('Width', '100').success).toBe(true);
      expect(cadStore.setGlobalVariable('Offset', '= Width / 10').success).toBe(true);
      expect(useCadStore.getState().document?.variables?.Width.value).toBe(100);
      expect(useCadStore.getState().document?.variables?.Offset.value).toBe(10);

      // 攔截循環參照寫入全域變數
      const cycleAttempt = cadStore.setGlobalVariable('Width', '= Offset * 2');
      expect(cycleAttempt.success).toBe(false);
      expect(cycleAttempt.error).toContain('循環參照錯誤');
      expect(useCadStore.getState().document?.variables?.Width.value).toBe(100);

      // 2. 建立兩條水平直線 L1 與 L2
      const sketchStore = useSketchStore.getState();
      sketchStore.addEntities([
        {
          id: 'L1',
          type: 'LINE',
          isConstruction: false,
          start: { x: 0, y: 0 },
          end: { x: 50, y: 0 },
        },
        {
          id: 'L2',
          type: 'LINE',
          isConstruction: false,
          start: { x: 0, y: 20 },
          end: { x: 30, y: 20 },
        },
      ]);

      // 加入固定點與水平約束，以及命名尺寸 BaseLen (= Width) 與下游公式尺寸 c2 (= BaseLen * 0.5 + Offset)
      sketchStore.addConstraints([
        {
          id: 'c-fix1',
          type: 'FIXED',
          targets: [{ entityId: 'L1', subIndex: 0 }],
          isDriving: true,
        },
        {
          id: 'c-horiz1',
          type: 'HORIZONTAL',
          targets: [{ entityId: 'L1', subIndex: -1 }],
          isDriving: true,
        },
        {
          id: 'c-fix2',
          type: 'FIXED',
          targets: [{ entityId: 'L2', subIndex: 0 }],
          isDriving: true,
        },
        {
          id: 'c-horiz2',
          type: 'HORIZONTAL',
          targets: [{ entityId: 'L2', subIndex: -1 }],
          isDriving: true,
        },
        {
          id: 'c-base',
          name: 'BaseLen',
          type: 'DISTANCE',
          targets: [{ entityId: 'L1', subIndex: -1 }],
          value: 50,
          expression: '= Width',
          isDriving: true,
        },
        {
          id: 'c-derived',
          name: 'DerivedLen',
          type: 'DISTANCE',
          targets: [{ entityId: 'L2', subIndex: -1 }],
          value: 30,
          expression: '= BaseLen * 0.5 + Offset',
          isDriving: true,
        },
      ]);

      // 驗證新增約束時已自動依序求值: BaseLen = 100, DerivedLen = 100 * 0.5 + 10 = 60
      expect(useSketchStore.getState().constraints['c-base'].value).toBe(100);
      expect(useSketchStore.getState().constraints['c-derived'].value).toBe(60);

      // 3. 修改上游命名約束 BaseLen 為常數 140，驗證下游 DerivedLen 自動更新為 140 * 0.5 + 10 = 80
      useSketchStore.getState().updateConstraintValue('c-base', 140);
      expect(useSketchStore.getState().constraints['c-base'].value).toBe(140);
      expect(useSketchStore.getState().constraints['c-derived'].value).toBe(80);

      // 4. 修改全域變數 Width 為 200 -> Offset 自動變為 20 -> DerivedLen 自動變為 140 * 0.5 + 20 = 90
      useCadStore.getState().setGlobalVariable('Width', '200');
      expect(useCadStore.getState().document?.variables?.Offset.value).toBe(20);
      expect(useSketchStore.getState().constraints['c-derived'].value).toBe(90);

      // 5. 交由真實 PlaneGCSSolver 求解並驗證幾何座標收斂
      const solver = new PlaneGCSSolver();
      await solver.init();
      const solveRes = solver.solve(
        useSketchStore.getState().entities,
        useSketchStore.getState().constraints
      );
      expect(solveRes.conflictingConstraints).toHaveLength(0);
      const solvedL1 = solveRes.entities['L1'] as SketchLineEntity;
      const solvedL2 = solveRes.entities['L2'] as SketchLineEntity;
      const len1 = Math.hypot(
        solvedL1.end.x - solvedL1.start.x,
        solvedL1.end.y - solvedL1.start.y
      );
      const len2 = Math.hypot(
        solvedL2.end.x - solvedL2.start.x,
        solvedL2.end.y - solvedL2.start.y
      );
      expect(len1).toBeCloseTo(140, 4);
      expect(len2).toBeCloseTo(90, 4);
    });
  });
});
