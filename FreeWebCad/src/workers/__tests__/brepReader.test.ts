import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readBrepStream } from '../cad/io/brepReader';
import { shapeRegistry } from '../cad/ShapeRegistry';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

describe('CAD Worker brepReader protocol', () => {
  beforeEach(() => {
    shapeRegistry.clear();
  });

  it('writes stream to MEMFS, reads via BRepTools.Read_2, tessellates and unlinks temp file', () => {
    const fsWritten: Record<string, Uint8Array> = {};
    const fsUnlinked: string[] = [];
    const deletedList: string[] = [];

    const mockShape = {
      IsNull: () => false,
      ShapeType: () => 0,
      Orientation: () => 0,
      delete: () => deletedList.push('shape'),
    } as unknown as TopoDS_Shape;

    const mockBuilder = {
      delete: () => deletedList.push('builder'),
    };

    const mockOc = {
      FS: {
        writeFile: (path: string, data: Uint8Array) => {
          fsWritten[path] = data;
        },
        unlink: (path: string) => {
          fsUnlinked.push(path);
        },
      },
      TopoDS_Shape_1: class {
        constructor() {
          return mockShape;
        }
      },
      BRep_Builder_1: class {
        constructor() {
          return mockBuilder;
        }
      },
      BRepTools: {
        Read_2: vi.fn(),
      },
      // 網格細分所需之最低限度 Mock
      BRepMesh_IncrementalMesh_2: class {
        delete() {
          deletedList.push('incMesh');
        }
      },
      TopLoc_Location_1: class {
        Transformation() {
          return { delete: () => {} };
        }
        delete() {}
      },
      TopExp_Explorer_2: class {
        More() {
          return false;
        }
        Next() {}
        Current() {
          return mockShape;
        }
        delete() {
          deletedList.push('explorer');
        }
      },
      TopAbs_ShapeEnum: {
        TopAbs_FACE: 4,
        TopAbs_EDGE: 6,
        TopAbs_VERTEX: 7,
        TopAbs_SHAPE: 0,
      },
      TopAbs_Orientation: {
        TopAbs_FORWARD: 0,
        TopAbs_REVERSED: 1,
      },
    } as unknown as OpenCascadeInstance;

    const dummyBrep = new Uint8Array([1, 2, 3, 4]);
    const payload = readBrepStream(mockOc, 'feat-brp-1', dummyBrep, true);

    expect(payload.featureId).toBe('feat-brp-1');

    // 驗證 MEMFS 寫入與移除（嚴格 <= 10 bytes 安全短路徑）
    const writtenKeys = Object.keys(fsWritten);
    expect(writtenKeys.length).toBe(1);
    expect(writtenKeys[0]).toMatch(/^b\d+\.brp$/);
    expect(writtenKeys[0].length).toBeLessThanOrEqual(10);
    expect(fsWritten[writtenKeys[0]]).toEqual(dummyBrep);
    expect(fsUnlinked).toContain(writtenKeys[0]);

    // 驗證 BRepTools.Read_2 被呼叫
    expect(mockOc.BRepTools.Read_2).toHaveBeenCalledWith(mockShape, writtenKeys[0], mockBuilder);

    // 驗證 Builder 在 scope 中被及時釋放
    expect(deletedList).toContain('builder');

    // 驗證 Shape 已被登錄至 ShapeRegistry
    expect(shapeRegistry.get('feat-brp-1')).toBe(mockShape);
  });

  it('throws error and unlinks temp file if shape is null', () => {
    const fsUnlinked: string[] = [];
    const deletedList: string[] = [];

    const mockNullShape = {
      IsNull: () => true,
      delete: () => deletedList.push('nullShape'),
    } as unknown as TopoDS_Shape;

    const mockOc = {
      FS: {
        writeFile: () => {},
        unlink: (path: string) => fsUnlinked.push(path),
      },
      TopoDS_Shape_1: class {
        constructor() {
          return mockNullShape;
        }
      },
      BRep_Builder_1: class {
        delete() {}
      },
      BRepTools: {
        Read_2: () => {},
      },
    } as unknown as OpenCascadeInstance;

    expect(() => readBrepStream(mockOc, 'feat-fail', new Uint8Array([0]), false)).toThrow(
      '無法從 .brp 二進位串流還原實體形體'
    );

    expect(fsUnlinked.length).toBe(1);
    expect(deletedList).toContain('nullShape');
  });

  it('cleans up tracked shape via scope.dispose() if Read_2 throws an exception (P13-SYNTAX-01)', () => {
    const fsUnlinked: string[] = [];
    const deletedList: string[] = [];

    const mockCorruptShape = {
      IsNull: () => false,
      delete: () => deletedList.push('corruptShape'),
    } as unknown as TopoDS_Shape;

    const mockOc = {
      FS: {
        writeFile: () => {},
        unlink: (path: string) => fsUnlinked.push(path),
      },
      TopoDS_Shape_1: class {
        constructor() {
          return mockCorruptShape;
        }
      },
      BRep_Builder_1: class {
        delete() {
          deletedList.push('builder');
        }
      },
      BRepTools: {
        Read_2: () => {
          throw new Error('Corrupted stream error');
        },
      },
    } as unknown as OpenCascadeInstance;

    expect(() => readBrepStream(mockOc, 'feat-corrupt', new Uint8Array([0]), true)).toThrow(
      'Corrupted stream error'
    );

    expect(fsUnlinked.length).toBe(1);
    expect(deletedList).toContain('corruptShape');
    expect(deletedList).toContain('builder');
    expect(shapeRegistry.has('feat-corrupt')).toBe(false);
  });
});
