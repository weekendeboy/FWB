import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readStepStream, loadStepToMesh } from '../cad/io/stepReader';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { shapeRegistry } from '../cad/ShapeRegistry';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

describe('CAD Worker STEP Import & Export Engine', () => {
  beforeEach(() => {
    shapeRegistry.clear();
  });

  it('readStepStream writes temp file, calls ReadFile and TransferRoots, unlinks temp file and cleans reader', () => {
    const fsWritten: Record<string, Uint8Array> = {};
    const fsUnlinked: string[] = [];
    const deletedList: string[] = [];

    const mockShape = {
      IsNull: () => false,
      delete: () => deletedList.push('stepShape'),
    } as unknown as TopoDS_Shape;

    const mockReader = {
      ReadFile: vi.fn().mockReturnValue(1), // Done
      TransferRoots: vi.fn(),
      OneShape: vi.fn().mockReturnValue(mockShape),
      delete: () => deletedList.push('stepReader'),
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
      STEPControl_Reader_1: class {
        constructor() {
          return mockReader;
        }
      },
      IFSelect_ReturnStatus: {
        IFSelect_RetDone: 1,
      },
    } as unknown as OpenCascadeInstance;

    const dummyStep = new Uint8Array([83, 84, 69, 80]); // "STEP"
    const shape = readStepStream(mockOc, dummyStep);

    expect(shape).toBe(mockShape);

    // 驗證 MEMFS 寫入與移除（嚴格 <= 10 bytes 安全短路徑）
    const writtenKeys = Object.keys(fsWritten);
    expect(writtenKeys.length).toBe(1);
    expect(writtenKeys[0]).toMatch(/^r\d+\.stp$/);
    expect(writtenKeys[0].length).toBeLessThanOrEqual(10);
    expect(fsUnlinked).toContain(writtenKeys[0]);

    // 驗證 Reader 呼叫
    expect(mockReader.ReadFile).toHaveBeenCalledWith(writtenKeys[0]);
    expect(mockReader.TransferRoots).toHaveBeenCalled();

    // 驗證 Reader 已被 OCCTScope 釋放
    expect(deletedList).toContain('stepReader');
  });

  it('loadStepToMesh tessellates and caches shape in ShapeRegistry', () => {
    const mockShape = {
      IsNull: () => false,
      delete: vi.fn(),
    } as unknown as TopoDS_Shape;

    const mockReader = {
      ReadFile: () => 1,
      TransferRoots: () => {},
      OneShape: () => mockShape,
      delete: vi.fn(),
    };

    const mockOc = {
      FS: {
        writeFile: () => {},
        unlink: () => {},
      },
      STEPControl_Reader_1: class {
        constructor() {
          return mockReader;
        }
      },
      IFSelect_ReturnStatus: {
        IFSelect_RetDone: 1,
      },
      BRepMesh_IncrementalMesh_2: class {
        delete() {}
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
        delete() {}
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

    const payload = loadStepToMesh(mockOc, 'feat-step-mesh', new Uint8Array([1, 2]), true);

    expect(payload.featureId).toBe('feat-step-mesh');
    expect(shapeRegistry.get('feat-step-mesh')).toBe(mockShape);
  });

  it('exportStepFromShapes writes STEP, reads output and unlinks temp file', () => {
    const fsUnlinked: string[] = [];
    const deletedList: string[] = [];
    const dummyOutput = new Uint8Array([73, 83, 79, 45]); // "ISO-"

    const mockWriter = {
      Transfer: vi.fn(),
      Write: vi.fn(),
      delete: () => deletedList.push('stepWriter'),
    };

    const mockOc = {
      FS: {
        readFile: () => dummyOutput,
        unlink: (path: string) => fsUnlinked.push(path),
      },
      STEPControl_Writer_1: class {
        constructor() {
          return mockWriter;
        }
      },
      STEPControl_StepModelType: {
        STEPControl_AsIs: 0,
      },
    } as unknown as OpenCascadeInstance;

    const mockShape = {
      IsNull: () => false,
    } as unknown as TopoDS_Shape;

    const stepBytes = exportStepFromShapes(mockOc, [mockShape]);

    expect(stepBytes).toEqual(dummyOutput);
    expect(mockWriter.Transfer).toHaveBeenCalledWith(mockShape, 0, true);
    expect(mockWriter.Write).toHaveBeenCalled();
    expect(fsUnlinked.length).toBe(1);
    expect(deletedList).toContain('stepWriter');
  });
});
