import { describe, it, expect, vi } from 'vitest';
import { OCCTScope, Deletable } from '../cad/OCCTScope';

describe('OCCTScope RAII Disposer', () => {
  it('tracks deletable objects and releases them in LIFO order upon dispose', () => {
    const disposalOrder: number[] = [];

    const obj1: Deletable = {
      delete: vi.fn(() => disposalOrder.push(1)),
    };
    const obj2: Deletable = {
      delete: vi.fn(() => disposalOrder.push(2)),
    };
    const obj3: Deletable = {
      delete: vi.fn(() => disposalOrder.push(3)),
    };

    const scope = new OCCTScope();
    scope.track(obj1);
    scope.track(obj2);
    scope.track(obj3);

    expect(scope.size).toBe(3);

    scope.dispose();

    expect(scope.size).toBe(0);
    expect(obj1.delete).toHaveBeenCalledTimes(1);
    expect(obj2.delete).toHaveBeenCalledTimes(1);
    expect(obj3.delete).toHaveBeenCalledTimes(1);
    expect(obj1.isDeleted).toBe(true);
    expect(obj2.isDeleted).toBe(true);
    expect(obj3.isDeleted).toBe(true);

    // LIFO 逆序釋放驗證 (依賴項先釋放，底層幾何後釋放)
    expect(disposalOrder).toEqual([3, 2, 1]);
  });

  it('correctly disposes Embind objects where isDeleted is a method returning boolean', () => {
    let isDeletedState = false;
    const embindObj: Deletable = {
      delete: vi.fn(() => {
        isDeletedState = true;
      }),
      isDeleted: () => isDeletedState,
    };

    const scope = new OCCTScope();
    scope.track(embindObj);
    expect(scope.size).toBe(1);

    scope.dispose();
    expect(scope.size).toBe(0);
    expect(embindObj.delete).toHaveBeenCalledTimes(1);
    expect(typeof embindObj.isDeleted === 'function' && embindObj.isDeleted()).toBe(true);

    // 二次追蹤已刪除物件再次 dispose 不重複呼叫 delete
    scope.track(embindObj);
    scope.dispose();
    expect(embindObj.delete).toHaveBeenCalledTimes(1);
  });

  it('supports trackAll for batch tracking', () => {
    const objs: Deletable[] = [
      { delete: vi.fn() },
      { delete: vi.fn() },
      { delete: vi.fn() },
    ];

    const scope = new OCCTScope();
    scope.trackAll(objs);
    expect(scope.size).toBe(3);

    scope.dispose();
    expect(scope.size).toBe(0);
    objs.forEach((o) => expect(o.delete).toHaveBeenCalledTimes(1));
  });

  it('untrack removes object from disposal queue', () => {
    const keepObj: Deletable = { delete: vi.fn() };
    const discardObj: Deletable = { delete: vi.fn() };

    const scope = new OCCTScope();
    scope.track(keepObj);
    scope.track(discardObj);
    expect(scope.size).toBe(2);

    scope.untrack(keepObj);
    expect(scope.size).toBe(1);

    scope.dispose();

    expect(keepObj.delete).not.toHaveBeenCalled();
    expect(discardObj.delete).toHaveBeenCalledTimes(1);
  });

  it('handles exceptions in delete without aborting subsequent disposals', () => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const faultyObj: Deletable = {
      delete: vi.fn(() => {
        throw new Error('OCCT C++ internal destructor failure');
      }),
    };
    const goodObj: Deletable = {
      delete: vi.fn(),
    };

    const scope = new OCCTScope();
    scope.track(goodObj);
    scope.track(faultyObj);

    scope.dispose();

    expect(faultyObj.delete).toHaveBeenCalledTimes(1);
    expect(goodObj.delete).toHaveBeenCalledTimes(1);
    expect(goodObj.isDeleted).toBe(true);

    consoleWarnSpy.mockRestore();
  });

  it('static run helper auto-disposes tracked objects upon completion or error', () => {
    const obj: Deletable = { delete: vi.fn() };

    const result = OCCTScope.run((scope) => {
      scope.track(obj);
      return 42;
    });

    expect(result).toBe(42);
    expect(obj.delete).toHaveBeenCalledTimes(1);

    // 驗證拋出例外時亦必定觸發 dispose
    const obj2: Deletable = { delete: vi.fn() };
    expect(() => {
      OCCTScope.run((scope) => {
        scope.track(obj2);
        throw new Error('Operation aborted');
      });
    }).toThrow('Operation aborted');

    expect(obj2.delete).toHaveBeenCalledTimes(1);
  });

  it('static runAsync helper auto-disposes on async completion', async () => {
    const obj: Deletable = { delete: vi.fn() };

    const result = await OCCTScope.runAsync(async (scope) => {
      scope.track(obj);
      await new Promise((r) => setTimeout(r, 10));
      return 'done';
    });

    expect(result).toBe('done');
    expect(obj.delete).toHaveBeenCalledTimes(1);
  });
});
