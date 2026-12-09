import { describe, it, expect, vi } from 'vitest';
import { tesselateShape } from '../cad/operations/tesselate';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

describe('CAD Worker tesselateShape operation', () => {
  it('returns empty payload when shape is null or IsNull() returns true', () => {
    const mockOc = {} as unknown as OpenCascadeInstance;
    const nullShape = {
      IsNull: () => true,
      ShapeType: () => 0,
      Orientation: () => 0,
      delete: vi.fn(),
    } as unknown as TopoDS_Shape;

    const payload = tesselateShape(mockOc, nullShape, 'feat-empty');
    expect(payload.featureId).toBe('feat-empty');
    expect(payload.facePositions.length).toBe(0);
    expect(payload.faceNormals.length).toBe(0);
    expect(payload.faceIndices.length).toBe(0);
    expect(payload.faceIdMap.length).toBe(0);
    expect(payload.edgePositions.length).toBe(0);
    expect(payload.edgeIdMap.length).toBe(0);
    expect(payload.vertexPositions.length).toBe(0);
    expect(payload.boundingBox).toEqual({
      min: { x: 0, y: 0, z: 0 },
      max: { x: 0, y: 0, z: 0 },
    });
  });

  it('correctly tessellates a mocked shape and tracks/disposes all C++ instances', () => {
    const deletedList: string[] = [];

    const mockShape = {
      IsNull: () => false,
      ShapeType: () => 0,
      Orientation: () => 0,
      delete: () => deletedList.push('mockShape'),
    } as unknown as TopoDS_Shape;

    const mockTrsf = {
      delete: () => deletedList.push('trsf'),
    };

    const mockLocation = {
      Transformation: () => mockTrsf,
      delete: () => deletedList.push('location'),
    };
    void mockLocation;

    let faceExpCount = 0;
    const mockFaceExp = {
      More: () => faceExpCount < 1,
      Next: () => {
        faceExpCount++;
      },
      Current: () => ({ delete: () => deletedList.push('faceShape') }),
      delete: () => deletedList.push('faceExp'),
    };

    let edgeExpCount = 0;
    const mockEdgeExp = {
      More: () => edgeExpCount < 1,
      Next: () => {
        edgeExpCount++;
      },
      Current: () => ({ delete: () => deletedList.push('edgeShape') }),
      delete: () => deletedList.push('edgeExp'),
    };

    let vertExpCount = 0;
    const mockVertExp = {
      More: () => vertExpCount < 1,
      Next: () => {
        vertExpCount++;
      },
      Current: () => ({ delete: () => deletedList.push('vertShape') }),
      delete: () => deletedList.push('vertExp'),
    };

    const mockNodes = [
      { X: () => 0, Y: () => 0, Z: () => 0, delete: () => deletedList.push('pnt0') },
      { X: () => 10, Y: () => 0, Z: () => 0, delete: () => deletedList.push('pnt1') },
      { X: () => 0, Y: () => 10, Z: () => 0, delete: () => deletedList.push('pnt2') },
    ];

    const mockTriangle = {
      Value: (i: number) => i,
      delete: () => deletedList.push('triangle'),
    };

    const mockTriangulation = {
      NbNodes: () => 3,
      NbTriangles: () => 1,
      Node: (i: number) => ({
        Transformed: () => mockNodes[i - 1],
        delete: () => deletedList.push(`node${i}`),
      }),
      Triangle: () => mockTriangle,
    };

    const mockTriHandle = {
      IsNull: () => false,
      get: () => mockTriangulation,
      delete: () => deletedList.push('triHandle'),
    };

    const mockCurve = {
      FirstParameter: () => 0,
      LastParameter: () => 10,
      GetType: () => ({ value: 1 }), // Line
      Value: (t: number) => ({
        X: () => t,
        Y: () => 0,
        Z: () => 0,
        delete: () => deletedList.push(`curvePnt${t}`),
      }),
      delete: () => deletedList.push('curve'),
    };

    const mockOc = {
      BRepMesh_IncrementalMesh_2: class {
        delete() {
          deletedList.push('incMesh');
        }
      },
      TopLoc_Location_1: class {
        Transformation() {
          return mockTrsf;
        }
        delete() {
          deletedList.push('loc');
        }
      },
      TopExp_Explorer_2: class {
        constructor(_s: unknown, type: number) {
          if (type === 4) return mockFaceExp;
          if (type === 6) return mockEdgeExp;
          return mockVertExp;
        }
      },
      TopoDS: {
        Face_1: () => ({
          Orientation: () => 0,
          Orientation_1: () => 0,
          delete: () => deletedList.push('face'),
        }),
        Edge_1: () => ({
          delete: () => deletedList.push('edge'),
        }),
        Vertex_1: () => ({
          delete: () => deletedList.push('vert'),
        }),
      },
      BRep_Tool: {
        Triangulation: () => mockTriHandle,
        Pnt: () => ({
          X: () => 5,
          Y: () => 5,
          Z: () => 0,
          delete: () => deletedList.push('vertPnt'),
        }),
      },
      BRepAdaptor_Curve_2: class {
        constructor() {
          return mockCurve;
        }
      },
      GeomAbs_CurveType: {
        GeomAbs_Line: { value: 1 },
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

    const payload = tesselateShape(mockOc, mockShape, 'feat-test-1');

    // 驗證 Face 提取
    expect(payload.facePositions.length).toBe(9); // 3 vertices * 3 coords
    expect(payload.faceIndices.length).toBe(3); // 1 triangle
    expect(payload.faceIdMap[0]).toBe(0);
    expect(payload.faceNormals.length).toBe(9);

    // 驗證 Edge 提取
    expect(payload.edgePositions.length).toBe(6); // 1 segment * 2 points * 3 coords
    expect(payload.edgeIdMap[0]).toBe(0);

    // 驗證 Vertex 提取
    expect(payload.vertexPositions.length).toBe(3);

    // 驗證邊界盒
    expect(payload.boundingBox.min.x).toBe(0);
    expect(payload.boundingBox.max.x).toBe(10);

    // 驗證所有暫存 C++ 實例均有被 delete 釋放
    expect(deletedList).toContain('incMesh');
    expect(deletedList).toContain('loc');
    expect(deletedList).toContain('face');
    expect(deletedList).toContain('triHandle');
    expect(deletedList).toContain('triangle');
    expect(deletedList).toContain('curve');
    expect(deletedList).toContain('edge');
    expect(deletedList).toContain('vert');
    expect(deletedList).toContain('vertPnt');
  });
});
