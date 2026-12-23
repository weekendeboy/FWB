/**
 * Sprint 1 — S1-6a: Registry 延遲釋放交易與安全回滾原語（真實 OCCT WASM 驗收測試）
 * File: FreeWebCad/src/workers/__tests__/registryTransactionRollback.occt.test.ts
 *
 * 涵蓋：
 * 1. OCCTScope 共用安全釋放輔助（isDeletableDeleted / safeDeleteWasmObject）與子 Scope 所有權移交
 * 2. ShapeRegistry deferred-disposal transaction commit / rollback（含同 key 連續覆寫兩次）
 * 3. FeatureToolRegistry deferred-disposal transaction commit / rollback（含 op 與工具體還原）
 * 4. SolidIdentityRegistry deferred-disposal transaction commit / rollback
 *    （含 setSolid + deleteSolid + recordAbsorption + clearBody）
 * 5. tnpEvolutionHistory deferred evolution transaction commit / rollback（含巢狀交易）
 * 6. 200 輪 commit + rollback 混合壓測，驗證 HEAPU8.byteLength 無膨脹且無重複釋放錯誤
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Solid } from '../../types/occ';
import {
  OCCTScope,
  isDeletableDeleted,
  safeDeleteWasmObject,
} from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { FeatureToolRegistry } from '../cad/featureToolRegistry';
import {
  SolidIdentityRegistry,
  type SolidIdentityRecord,
  computeSolidGeometryMetrics,
  deepCopySolid,
} from '../cad/solidIdentityRegistry';
import {
  EvolutionHistorySession,
  beginEvolutionTransaction,
  commitEvolutionTransaction,
  deferEvolutionCallback,
  isInEvolutionTransaction,
  recordBuilderEvolution,
  rollbackEvolutionTransaction,
  runWithFeatureEvolutionContext,
} from '../cad/tnpEvolutionHistory';

interface MakeBoxCtor {
  BRepPrimAPI_MakeBox_1: new (dx: number, dy: number, dz: number) => {
    Shape(): TopoDS_Shape;
    delete(): void;
  };
}

function makeOwnedBox(
  oc: OpenCascadeInstance,
  dx: number,
  dy: number,
  dz: number
): TopoDS_Shape {
  return OCCTScope.run((scope) => {
    const mk = scope.track(new (oc as unknown as MakeBoxCtor).BRepPrimAPI_MakeBox_1(dx, dy, dz));
    return mk.Shape();
  });
}

function makeOwnedSolid(
  oc: OpenCascadeInstance,
  dx: number,
  dy: number,
  dz: number
): TopoDS_Solid {
  return OCCTScope.run((scope) => {
    const box = scope.track(makeOwnedBox(oc, dx, dy, dz));
    return deepCopySolid(oc, box, scope);
  });
}

function measureVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  return OCCTScope.run((scope) => {
    const props = scope.track(new oc.GProp_GProps_1());
    try {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
    }
    return Math.abs(props.Mass());
  });
}

function assertValidBox(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  expectedVolume: number
): void {
  expect(isDeletableDeleted(shape)).toBe(false);
  OCCTScope.run((scope) => {
    const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    expect(analyzer.IsValid_1(shape)).toBe(true);
  });
  expect(Math.abs(measureVolume(oc, shape) - expectedVolume)).toBeLessThan(1e-2);
}

function makeSolidRecord(
  oc: OpenCascadeInstance,
  solidKey: string,
  sourceFeatureId: string,
  dx: number,
  dy: number,
  dz: number
): SolidIdentityRecord {
  const solid = makeOwnedSolid(oc, dx, dy, dz);
  const metrics = OCCTScope.run((scope) => computeSolidGeometryMetrics(oc, solid, scope));
  return {
    solidKey,
    sourceFeatureId,
    name: solidKey,
    solid,
    volume: metrics.volume,
    centroid: metrics.centroid,
    boundingBox: metrics.boundingBox,
  };
}

describe('S1-6a: Registry Deferred-Disposal Transactions & Safe Rollback (OCCT)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120_000);

  it('OCCTScope: createChildScope 與 transferOwnership 安全移交所有權且防重複釋放', () => {
    const parent = new OCCTScope();
    let winner!: TopoDS_Shape;
    let temp!: TopoDS_Shape;

    try {
      const child = parent.createChildScope();
      try {
        winner = child.track(makeOwnedBox(oc, 10, 10, 10));
        temp = child.track(makeOwnedBox(oc, 5, 5, 5));
        expect(child.hasTracked(winner)).toBe(true);
        expect(child.hasTracked(temp)).toBe(true);

        child.transferOwnership(winner, parent);
        expect(child.hasTracked(winner)).toBe(false);
        expect(parent.hasTracked(winner)).toBe(true);
      } finally {
        child.dispose();
      }

      expect(isDeletableDeleted(temp)).toBe(true);
      assertValidBox(oc, winner, 1000);

      // 重複安全釋放回傳 false 且不拋例外
      expect(safeDeleteWasmObject(temp)).toBe(false);
      expect(safeDeleteWasmObject(null)).toBe(false);
      expect(safeDeleteWasmObject(undefined)).toBe(false);
    } finally {
      parent.dispose();
    }

    expect(isDeletableDeleted(winner)).toBe(true);
  });

  it('ShapeRegistry commit: 覆寫並 commit 後，舊形體已釋放且新形體有效且體積正確', () => {
    const registry = new ShapeRegistry();
    try {
      const oldBox = makeOwnedBox(oc, 10, 10, 10);
      const midBox = makeOwnedBox(oc, 15, 10, 10);
      const newBox = makeOwnedBox(oc, 20, 10, 10);

      registry.set('f1', oldBox);
      expect(registry.isInTransaction()).toBe(false);

      const tx = registry.beginTransaction();
      expect(registry.isInTransaction()).toBe(true);
      expect(() => registry.beginTransaction()).toThrow(/already active/);

      registry.set('f1', midBox);
      // 交易期間舊形體絕不提前釋放
      expect(isDeletableDeleted(oldBox)).toBe(false);

      registry.set('f1', newBox);
      expect(isDeletableDeleted(oldBox)).toBe(false);
      expect(isDeletableDeleted(midBox)).toBe(false);

      tx.commit();
      expect(registry.isInTransaction()).toBe(false);
      // 重複 commit 為安全 no-op
      tx.commit();

      expect(isDeletableDeleted(oldBox)).toBe(true);
      expect(isDeletableDeleted(midBox)).toBe(true);
      expect(registry.get('f1')).toBe(newBox);
      assertValidBox(oc, newBox, 2000);
    } finally {
      registry.clear();
    }
  });

  it('ShapeRegistry rollback: 同 key 連續覆寫兩次後回滾，舊形體存活可用且交易期新形體全數釋放', () => {
    const registry = new ShapeRegistry();
    try {
      const origA = makeOwnedBox(oc, 10, 10, 10);
      const origB = makeOwnedBox(oc, 5, 5, 5);
      const newA1 = makeOwnedBox(oc, 12, 10, 10);
      const newA2 = makeOwnedBox(oc, 14, 10, 10);
      const brandNewC = makeOwnedBox(oc, 8, 8, 8);

      registry.set('a', origA);
      registry.set('b', origB);

      const tx = registry.beginTransaction();
      registry.set('a', newA1);
      registry.set('a', newA2);
      registry.delete('b');
      registry.set('c', brandNewC);

      expect(registry.has('b')).toBe(false);
      expect(registry.has('c')).toBe(true);
      expect(isDeletableDeleted(origA)).toBe(false);
      expect(isDeletableDeleted(origB)).toBe(false);

      tx.rollback();
      expect(registry.isInTransaction()).toBe(false);
      // 重複 rollback 為安全 no-op
      tx.rollback();

      expect(registry.get('a')).toBe(origA);
      expect(registry.get('b')).toBe(origB);
      expect(registry.has('c')).toBe(false);

      assertValidBox(oc, origA, 1000);
      assertValidBox(oc, origB, 125);
      expect(isDeletableDeleted(newA1)).toBe(true);
      expect(isDeletableDeleted(newA2)).toBe(true);
      expect(isDeletableDeleted(brandNewC)).toBe(true);

      // 交易中呼叫 clear() 必須安全終止交易並釋放所有交易期與交易前形體
      const extra1 = makeOwnedBox(oc, 6, 6, 6);
      const extraTx = registry.beginTransaction();
      registry.set('a', extra1);
      registry.clear();
      expect(registry.isInTransaction()).toBe(false);
      expect(registry.size).toBe(0);
      expect(isDeletableDeleted(origA)).toBe(true);
      expect(isDeletableDeleted(origB)).toBe(true);
      expect(isDeletableDeleted(extra1)).toBe(true);
      extraTx.rollback(); // 安全 no-op
    } finally {
      registry.clear();
    }
  });

  it('FeatureToolRegistry commit & rollback: 完整還原工具體與 op 並零洩漏釋放淘汰工具體', () => {
    const tools = new FeatureToolRegistry();
    try {
      const origTool = makeOwnedBox(oc, 10, 10, 10);
      const midTool = makeOwnedBox(oc, 20, 10, 10);
      const newTool = makeOwnedBox(oc, 30, 10, 10);
      const tempTool = makeOwnedBox(oc, 4, 4, 4);

      tools.set('t1', 'FUSE', origTool);

      // 1) Rollback 驗證
      const rbTx = tools.beginTransaction();
      expect(tools.isInTransaction()).toBe(true);
      tools.set('t1', 'CUT', midTool);
      tools.set('t1', 'CUT', newTool);
      tools.set('t2', 'FUSE', tempTool);
      expect(isDeletableDeleted(origTool)).toBe(false);

      rbTx.rollback();
      expect(tools.isInTransaction()).toBe(false);
      expect(tools.get('t1')?.op).toBe('FUSE');
      expect(tools.get('t1')?.shape).toBe(origTool);
      expect(tools.has('t2')).toBe(false);

      assertValidBox(oc, origTool, 1000);
      expect(isDeletableDeleted(midTool)).toBe(true);
      expect(isDeletableDeleted(newTool)).toBe(true);
      expect(isDeletableDeleted(tempTool)).toBe(true);

      // 2) Commit 驗證
      const nextTool = makeOwnedBox(oc, 25, 10, 10);
      const cmTx = tools.beginTransaction();
      tools.set('t1', 'CUT', nextTool);
      expect(isDeletableDeleted(origTool)).toBe(false);
      cmTx.commit();

      expect(isDeletableDeleted(origTool)).toBe(true);
      expect(tools.get('t1')?.op).toBe('CUT');
      expect(tools.get('t1')?.shape).toBe(nextTool);
      assertValidBox(oc, nextTool, 2500);
    } finally {
      tools.clear();
    }
  });

  it('SolidIdentityRegistry commit & rollback: 覆蓋 setSolid / deleteSolid / recordAbsorption / clearBody', () => {
    const registry = new SolidIdentityRegistry();
    try {
      const recA = makeSolidRecord(oc, 's_a', 'pad_a', 10, 10, 10); // 1000
      const recB = makeSolidRecord(oc, 's_b', 'pad_b', 20, 10, 10); // 2000
      const recC = makeSolidRecord(oc, 's_c', 'pad_c', 5, 5, 5); // 125

      registry.setSolid('body1', recA);
      registry.setSolid('body1', recB);
      registry.recordAbsorption('body1', 's_legacy', 's_a');
      registry.setSolid('body2', recC);

      // 1) Rollback 驗證（涵蓋連續覆寫 + deleteSolid + recordAbsorption + clearBody）
      const recA1 = makeSolidRecord(oc, 's_a', 'pad_a', 11, 10, 10);
      const recA2 = makeSolidRecord(oc, 's_a', 'pad_a', 12, 10, 10);
      const recD = makeSolidRecord(oc, 's_d', 'pad_d', 7, 7, 7);

      const rbTx = registry.beginTransaction();
      expect(registry.isInTransaction()).toBe(true);
      registry.setSolid('body1', recA1);
      registry.setSolid('body1', recA2);
      registry.setSolid('body1', recD);
      expect(registry.deleteSolid('body1', 's_b')).toBe(true);
      registry.recordAbsorption('body1', 's_b', 's_a');
      registry.recordAbsorption('body1', 's_legacy', 's_d');
      registry.clearBody('body2');

      expect(registry.hasBody('body2')).toBe(false);
      expect(isDeletableDeleted(recA.solid)).toBe(false);
      expect(isDeletableDeleted(recB.solid)).toBe(false);
      expect(isDeletableDeleted(recC.solid)).toBe(false);

      rbTx.rollback();
      expect(registry.isInTransaction()).toBe(false);

      const cat1 = registry.toCatalog('body1');
      const cat2 = registry.toCatalog('body2');
      expect(cat1.map((c) => c.solidKey)).toEqual(['s_a', 's_b']);
      expect(cat2.map((c) => c.solidKey)).toEqual(['s_c']);
      expect(registry.resolveAbsorbedKey('body1', 's_legacy')).toBe('s_a');
      expect(registry.resolveAbsorbedKey('body1', 's_b')).toBe('s_b');

      // 原本每個 record.solid 皆存活且可量測正確體積
      assertValidBox(oc, registry.getSolid('body1', 's_a')!.solid, 1000);
      assertValidBox(oc, registry.getSolid('body1', 's_b')!.solid, 2000);
      assertValidBox(oc, registry.getSolid('body2', 's_c')!.solid, 125);

      // 交易期建立之 solid 皆已釋放
      expect(isDeletableDeleted(recA1.solid)).toBe(true);
      expect(isDeletableDeleted(recA2.solid)).toBe(true);
      expect(isDeletableDeleted(recD.solid)).toBe(true);

      // 2) Commit 驗證
      const recACommit = makeSolidRecord(oc, 's_a', 'pad_a', 15, 10, 10); // 1500
      const cmTx = registry.beginTransaction();
      registry.setSolid('body1', recACommit);
      registry.deleteSolid('body1', 's_b');
      registry.recordAbsorption('body1', 's_b', 's_a');
      registry.clearBody('body2');
      cmTx.commit();

      expect(isDeletableDeleted(recA.solid)).toBe(true);
      expect(isDeletableDeleted(recB.solid)).toBe(true);
      expect(isDeletableDeleted(recC.solid)).toBe(true);
      expect(registry.hasBody('body2')).toBe(false);
      expect(registry.resolveAbsorbedKey('body1', 's_b')).toBe('s_a');
      assertValidBox(oc, registry.getSolid('body1', 's_a')!.solid, 1500);
    } finally {
      registry.clearAll();
    }
  });

  it('tnpEvolutionHistory deferred commit & rollback: 回滾不觸發延遲回呼且不殘留步驟，提交才執行', () => {
    const session = new EvolutionHistorySession();
    const events: string[] = [];

    OCCTScope.run((scope) => {
      const baseBox = scope.track(makeOwnedBox(oc, 10, 10, 10));
      const step1Box = scope.track(makeOwnedBox(oc, 10, 10, 10));
      const step2Box = scope.track(makeOwnedBox(oc, 10, 10, 10));

      recordBuilderEvolution(oc, session, 'feat-1', 'base', baseBox, step1Box, undefined, scope);
      expect(session.getSteps()).toHaveLength(1);

      runWithFeatureEvolutionContext(session, 'feat-2', 'feat-1', step1Box, () => {
        // 1) Rollback：回呼不執行、演化步驟不殘留
        beginEvolutionTransaction();
        expect(isInEvolutionTransaction()).toBe(true);
        recordBuilderEvolution(oc, session, 'feat-2', 'feat-1', step1Box, step2Box, undefined, scope);
        deferEvolutionCallback(() => {
          events.push('rolled-back');
        });
        expect(session.getSteps()).toHaveLength(2);
        expect(events).toEqual([]);

        rollbackEvolutionTransaction();
        expect(isInEvolutionTransaction()).toBe(false);
        expect(session.getSteps()).toHaveLength(1);
        expect(session.getStep('feat-2')).toBeUndefined();
        expect(events).toEqual([]);

        // 2) 巢狀交易：內層 commit 上移回呼至外層，外層 rollback 一併丟棄
        const outer = beginEvolutionTransaction();
        recordBuilderEvolution(oc, session, 'feat-outer', 'feat-1', step1Box, step2Box, undefined, scope);
        const inner = beginEvolutionTransaction();
        deferEvolutionCallback(() => {
          events.push('nested-discarded');
        });
        inner.commit();
        expect(events).toEqual([]); // 尚未真正執行
        outer.rollback();
        expect(events).toEqual([]);
        expect(session.getSteps()).toHaveLength(1);

        // 3) Commit：依 FIFO 正式執行延遲回呼並保留演化步驟
        beginEvolutionTransaction();
        recordBuilderEvolution(oc, session, 'feat-2', 'feat-1', step1Box, step2Box, undefined, scope);
        deferEvolutionCallback(() => {
          events.push('committed-1');
        });
        deferEvolutionCallback(() => {
          events.push('committed-2');
        });
        expect(events).toEqual([]);

        commitEvolutionTransaction();
        expect(isInEvolutionTransaction()).toBe(false);
        expect(events).toEqual(['committed-1', 'committed-2']);
        expect(session.getSteps()).toHaveLength(2);
        expect(session.getStep('feat-2')).toBeDefined();
      });
    });

    session.clear();
  });

  it('200 輪 commit + rollback 混合壓測：HEAPU8.byteLength 無膨脹且無重複釋放錯誤', () => {
    const shapeReg = new ShapeRegistry();
    const toolReg = new FeatureToolRegistry();
    const solidReg = new SolidIdentityRegistry();

    const runRound = (i: number): void => {
      const sTx = shapeReg.beginTransaction();
      const tTx = toolReg.beginTransaction();
      const rTx = solidReg.beginTransaction();

      const size = 10 + (i % 5);
      const shape1 = makeOwnedBox(oc, size, 10, 10);
      const shape2 = makeOwnedBox(oc, size + 1, 10, 10);
      const tool1 = makeOwnedBox(oc, size, 8, 8);
      const solid1 = makeSolidRecord(oc, 's_main', 'pad_main', size, 10, 10);

      shapeReg.set('main', shape1);
      shapeReg.set('main', shape2);
      shapeReg.delete('scratch');
      toolReg.set('tool_main', i % 2 === 0 ? 'FUSE' : 'CUT', tool1);
      solidReg.setSolid('body1', solid1);
      solidReg.recordAbsorption('body1', 's_old', 's_main');

      if (i % 2 === 0) {
        sTx.commit();
        tTx.commit();
        rTx.commit();
      } else {
        sTx.rollback();
        tTx.rollback();
        rTx.rollback();
      }
    };

    try {
      // 初始基準資料
      shapeReg.set('main', makeOwnedBox(oc, 10, 10, 10));
      toolReg.set('tool_main', 'FUSE', makeOwnedBox(oc, 10, 8, 8));
      solidReg.setSolid('body1', makeSolidRecord(oc, 's_main', 'pad_main', 10, 10, 10));

      // 暖機 5 輪，排除首次 malloc/free 池擴容雜訊
      for (let i = 0; i < 5; i++) {
        runRound(i);
      }

      const heapBefore = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
      for (let i = 0; i < 200; i++) {
        runRound(i);
      }
      const heapAfter = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;

      console.log(
        `[S1-6a 200-round stress] HEAPU8.byteLength before=${heapBefore} after=${heapAfter} delta=${heapAfter - heapBefore}`
      );
      expect(heapAfter).toBe(heapBefore);

      // 200 輪後每個 Registry 基準項目必須仍健康存活
      const finalShape = shapeReg.get('main');
      const finalTool = toolReg.get('tool_main');
      const finalSolid = solidReg.getSolid('body1', 's_main');
      expect(finalShape).toBeDefined();
      expect(finalTool).toBeDefined();
      expect(finalSolid).toBeDefined();
      expect(isDeletableDeleted(finalShape)).toBe(false);
      expect(isDeletableDeleted(finalTool?.shape)).toBe(false);
      expect(isDeletableDeleted(finalSolid?.solid)).toBe(false);
    } finally {
      shapeReg.clear();
      toolReg.clear();
      solidReg.clearAll();
    }
  });
});
