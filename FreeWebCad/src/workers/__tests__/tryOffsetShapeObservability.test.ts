import { describe, it, expect, vi } from 'vitest';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { tryOffsetShape } from '../cad/operations/thickSolid/thickSolidMultiThickness';

function createMockShape(isNull = false): TopoDS_Shape {
  return {
    IsNull: () => isNull,
    IsSame: () => false,
    delete: vi.fn(),
  } as unknown as TopoDS_Shape;
}

function createMockOc(opts: {
  isDone?: boolean;
  throwErr?: unknown;
  resultShape?: TopoDS_Shape;
  faceCount?: number;
}) {
  const performByJoin = vi.fn(() => {
    if (opts.throwErr !== undefined) {
      throw opts.throwErr;
    }
  });
  const mkOffset = {
    PerformByJoin: performByJoin,
    IsDone: () => opts.isDone ?? true,
    Shape: () => opts.resultShape ?? createMockShape(false),
    delete: vi.fn(),
  };

  let explored = 0;
  const maxFaces = opts.faceCount ?? 1;
  const faceShape = createMockShape(false);

  const oc = {
    BRepOffsetAPI_MakeOffsetShape_1: vi.fn(() => mkOffset),
    Message_ProgressRange_1: vi.fn(() => ({ delete: vi.fn() })),
    BRepOffset_Mode: { BRepOffset_Skin: { value: 0 } },
    GeomAbs_JoinType: { GeomAbs_Arc: { value: 0 } },
    TopAbs_ShapeEnum: { TopAbs_FACE: { value: 4 } },
    TopExp_Explorer_2: vi.fn(() => {
      explored = 0;
      return {
        More: () => explored < maxFaces,
        Next: () => {
          explored += 1;
        },
        Current: () => faceShape,
        delete: vi.fn(),
      };
    }),
    TopoDS: {
      Face_1: (s: TopoDS_Shape) => s,
    },
  } as unknown as OpenCascadeInstance;

  return { oc, performByJoin };
}

describe('tryOffsetShape observability', () => {
  it('returns shape, null error, and non-negative elapsedMs on success', () => {
    const scope = new OCCTScope();
    const expected = createMockShape(false);
    const { oc, performByJoin } = createMockOc({ resultShape: expected, faceCount: 1 });
    try {
      const res = tryOffsetShape(
        oc,
        createMockShape(false),
        -3,
        1e-3,
        oc.GeomAbs_JoinType.GeomAbs_Arc,
        scope
      );
      expect(performByJoin).toHaveBeenCalledTimes(1);
      expect(res.shape).toBe(expected);
      expect(res.error).toBeNull();
      expect(res.skipped).toBeUndefined();
      expect(res.elapsedMs).toBeGreaterThanOrEqual(0);
    } finally {
      scope.dispose();
    }
  });

  it('surfaces exception message instead of silently returning null', () => {
    const scope = new OCCTScope();
    const { oc, performByJoin } = createMockOc({
      throwErr: new Error('BRepAlgo_Image::FirstImageFrom missing key'),
    });
    try {
      const res = tryOffsetShape(
        oc,
        createMockShape(false),
        -3,
        1e-3,
        oc.GeomAbs_JoinType.GeomAbs_Arc,
        scope
      );
      expect(performByJoin).toHaveBeenCalledTimes(1);
      expect(res.shape).toBeNull();
      expect(res.error).toContain('BRepAlgo_Image::FirstImageFrom');
      expect(res.elapsedMs).toBeGreaterThanOrEqual(0);
    } finally {
      scope.dispose();
    }
  });

  it('skips PerformByJoin when outer deadlineMs is already exhausted', () => {
    const scope = new OCCTScope();
    const { oc, performByJoin } = createMockOc({ faceCount: 1 });
    try {
      const pastDeadline = performance.now() - 10;
      const res = tryOffsetShape(
        oc,
        createMockShape(false),
        -3,
        1e-3,
        oc.GeomAbs_JoinType.GeomAbs_Arc,
        scope,
        false,
        pastDeadline
      );
      expect(performByJoin).not.toHaveBeenCalled();
      expect(res.shape).toBeNull();
      expect(res.skipped).toBe(true);
      expect(res.error).toBe('budget-exhausted');
      expect(res.elapsedMs).toBe(0);
    } finally {
      scope.dispose();
    }
  });
});
