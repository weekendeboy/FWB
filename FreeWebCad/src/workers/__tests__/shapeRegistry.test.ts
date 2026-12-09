import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { TopoDS_Shape } from '../../types/occ';

function createMockShape(_id: string): TopoDS_Shape {
  return {
    delete: vi.fn(),
    ShapeType: () => 0,
    Orientation: () => 0,
    IsNull: () => false,
  };
}

describe('ShapeRegistry Topology Shape Cache Pool', () => {
  let registry: ShapeRegistry;

  beforeEach(() => {
    registry = new ShapeRegistry();
  });

  it('stores and retrieves shapes by featureId', () => {
    const shape = createMockShape('pad-1');
    registry.set('pad-1', shape);

    expect(registry.has('pad-1')).toBe(true);
    expect(registry.get('pad-1')).toBe(shape);
    expect(registry.size).toBe(1);
    expect(Array.from(registry.keys())).toEqual(['pad-1']);
  });

  it('prevents memory leak on overwrite by explicitly deleting previous shape', () => {
    const oldShape = createMockShape('old-pad');
    const newShape = createMockShape('new-pad');

    registry.set('feat-1', oldShape);
    expect(oldShape.delete).not.toHaveBeenCalled();

    // 重新賦值同一個 featureId
    registry.set('feat-1', newShape);

    expect(oldShape.delete).toHaveBeenCalledTimes(1);
    expect(oldShape.isDeleted).toBe(true);
    expect(newShape.delete).not.toHaveBeenCalled();
    expect(registry.get('feat-1')).toBe(newShape);
    expect(registry.size).toBe(1);
  });

  it('deleting an existing feature shape invokes .delete() and removes it from cache', () => {
    const shape = createMockShape('revolve-1');
    registry.set('rev-1', shape);

    const deleted = registry.delete('rev-1');
    expect(deleted).toBe(true);
    expect(shape.delete).toHaveBeenCalledTimes(1);
    expect(shape.isDeleted).toBe(true);
    expect(registry.has('rev-1')).toBe(false);
    expect(registry.size).toBe(0);

    // 刪除不存在的 ID 回傳 false
    expect(registry.delete('non-existent')).toBe(false);
  });

  it('clear() deletes all stored shapes and empties the registry', () => {
    const s1 = createMockShape('s1');
    const s2 = createMockShape('s2');
    const s3 = createMockShape('s3');

    registry.set('f1', s1);
    registry.set('f2', s2);
    registry.set('f3', s3);
    expect(registry.size).toBe(3);

    registry.clear();

    expect(s1.delete).toHaveBeenCalledTimes(1);
    expect(s2.delete).toHaveBeenCalledTimes(1);
    expect(s3.delete).toHaveBeenCalledTimes(1);
    expect(registry.size).toBe(0);
  });

  it('removeSubsequent batch-deletes specified feature list', () => {
    const s1 = createMockShape('s1');
    const s2 = createMockShape('s2');
    const s3 = createMockShape('s3');

    registry.set('f1', s1);
    registry.set('f2', s2);
    registry.set('f3', s3);

    registry.removeSubsequent(['f2', 'f3']);

    expect(registry.has('f1')).toBe(true);
    expect(registry.has('f2')).toBe(false);
    expect(registry.has('f3')).toBe(false);
    expect(s1.delete).not.toHaveBeenCalled();
    expect(s2.delete).toHaveBeenCalledTimes(1);
    expect(s3.delete).toHaveBeenCalledTimes(1);
  });
});
