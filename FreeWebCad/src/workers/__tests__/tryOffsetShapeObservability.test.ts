import { describe, it, expect, vi } from 'vitest';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { tryOffsetShape } from '../cad/operations/thickSolid/thickSolidMultiThickness';
import {
  validateClosedHollowDiagnostics,
  type ShapeTopologyDiagnostics,
} from '../cad/operations/thickSolid/thickSolidGeometryCheck';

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

  it('prefers FwcKernelFacade.OffsetShapeWithDeadline and deletes C++ handles on success', () => {
    const scope = new OCCTScope();
    const expected = createMockShape(false);
    const { oc, performByJoin } = createMockOc({ faceCount: 1 });
    const inBufDelete = vi.fn();
    const resDelete = vi.fn();
    const inBuf = { ByteLength: () => 128, delete: inBufDelete };
    const outBin = { ByteLength: () => 128, delete: vi.fn() };
    const offsetRes = {
      IsOk: () => true,
      TimedOut: () => false,
      StatusCode: () => 0,
      BinResult: () => outBin,
      ErrorMessage: () => '',
      delete: resDelete,
    };
    const offsetFn = vi.fn(() => offsetRes);
    (oc as unknown as Record<string, unknown>).FwcKernelFacade = {
      WriteBinShape: vi.fn(() => inBuf),
      ReadBinShape: vi.fn(() => expected),
      OffsetShapeWithDeadline: offsetFn,
    };
    try {
      const res = tryOffsetShape(
        oc,
        createMockShape(false),
        -3,
        1e-3,
        oc.GeomAbs_JoinType.GeomAbs_Arc,
        scope
      );
      expect(offsetFn).toHaveBeenCalledTimes(1);
      expect(performByJoin).not.toHaveBeenCalled();
      expect(res.shape).toBe(expected);
      expect(res.error).toBeNull();
      expect(inBufDelete).toHaveBeenCalledTimes(1);
      expect(resDelete).toHaveBeenCalledTimes(1);
    } finally {
      scope.dispose();
    }
  });

  it('surfaces readable timeout error from OffsetShapeWithDeadline and deletes handles', () => {
    const scope = new OCCTScope();
    const { oc, performByJoin } = createMockOc({ faceCount: 1 });
    const inBufDelete = vi.fn();
    const resDelete = vi.fn();
    (oc as unknown as Record<string, unknown>).FwcKernelFacade = {
      WriteBinShape: vi.fn(() => ({ ByteLength: () => 64, delete: inBufDelete })),
      ReadBinShape: vi.fn(),
      OffsetShapeWithDeadline: vi.fn(() => ({
        IsOk: () => false,
        TimedOut: () => true,
        StatusCode: () => 1,
        BinResult: () => ({ ByteLength: () => 0, delete: vi.fn() }),
        ErrorMessage: () => 'OffsetShapeWithDeadline: soft deadline exceeded',
        delete: resDelete,
      })),
    };
    try {
      const res = tryOffsetShape(
        oc,
        createMockShape(false),
        -3,
        1e-3,
        oc.GeomAbs_JoinType.GeomAbs_Arc,
        scope
      );
      expect(performByJoin).not.toHaveBeenCalled();
      expect(res.shape).toBeNull();
      expect(res.error).toContain('soft deadline exceeded');
      expect(res.error).toContain('timedOut=true');
      expect(inBufDelete).toHaveBeenCalledTimes(1);
      expect(resDelete).toHaveBeenCalledTimes(1);
    } finally {
      scope.dispose();
    }
  });

  it('falls back to legacy PerformByJoin and cleans up buffer when OffsetShapeWithDeadline throws', () => {
    const scope = new OCCTScope();
    const expected = createMockShape(false);
    const { oc, performByJoin } = createMockOc({ resultShape: expected, faceCount: 1 });
    const inBufDelete = vi.fn();
    (oc as unknown as Record<string, unknown>).FwcKernelFacade = {
      WriteBinShape: vi.fn(() => ({ ByteLength: () => 64, delete: inBufDelete })),
      ReadBinShape: vi.fn(),
      OffsetShapeWithDeadline: vi.fn(() => {
        throw new Error('simulated bridge throw');
      }),
    };
    try {
      const res = tryOffsetShape(
        oc,
        createMockShape(false),
        -3,
        1e-3,
        oc.GeomAbs_JoinType.GeomAbs_Arc,
        scope
      );
      expect(inBufDelete).toHaveBeenCalledTimes(1);
      expect(performByJoin).toHaveBeenCalledTimes(1);
      expect(res.shape).toBe(expected);
      expect(res.error).toBeNull();
    } finally {
      scope.dispose();
    }
  });
});

function makeValidHollowDiag(overrides?: Partial<ShapeTopologyDiagnostics>): ShapeTopologyDiagnostics {
  return {
    solidCount: 1,
    shellCount: 2,
    faceCount: 22,
    edgeCount: 58,
    vertexCount: 40,
    isValid: true,
    solids: [{ idx: 0, orientation: 'FORWARD', volume: 144758.15 }],
    checkIssues: [],
    totalIssueCount: 0,
    edgeIncidence: { inc0: 0, inc1Free: 8, inc2Manifold: 50, incGe3NonManifold: 0 },
    islandCount: 2,
    islands: [
      { faceCount: 12, hasFreeEdge: true },
      { faceCount: 10, hasFreeEdge: true },
    ],
    freeBounds: { tol: 1e-3, closedLoopCount: 0, openLoopCount: 0 },
    ...overrides,
  };
}

describe('validateClosedHollowDiagnostics', () => {
  it('accepts valid dual-shell hollow solid with verified benign inc1Free edges', () => {
    const res = validateClosedHollowDiagnostics(
      makeValidHollowDiag(),
      { totalInc1: 8, benignCount: 8, realFreeCount: 0, realFreeDetails: [] },
      { outerVol: 368350.21, cavityVol: 223586.4, shellVol: 144758.15, expectedShellCount: 2 }
    );
    expect(res.ok).toBe(true);
    expect(res.reasons).toEqual([]);
  });

  it('rejects real free edges, open/closed loops, issues, or missing edgeAudit', () => {
    const rReal = validateClosedHollowDiagnostics(
      makeValidHollowDiag(),
      { totalInc1: 8, benignCount: 7, realFreeCount: 1, realFreeDetails: [] },
      { outerVol: 368350.21, cavityVol: 223586.4, shellVol: 144758.15, expectedShellCount: 2 }
    );
    expect(rReal.ok).toBe(false);
    expect(rReal.reasons.join(' ')).toContain('realFreeCount=1');

    const rNoAudit = validateClosedHollowDiagnostics(
      makeValidHollowDiag(),
      null,
      { outerVol: 368350.21, cavityVol: 223586.4, shellVol: 144758.15, expectedShellCount: 2 }
    );
    expect(rNoAudit.ok).toBe(false);

    const rLoop = validateClosedHollowDiagnostics(
      makeValidHollowDiag({ freeBounds: { tol: 1e-3, closedLoopCount: 1, openLoopCount: 0 } }),
      { totalInc1: 8, benignCount: 8, realFreeCount: 0, realFreeDetails: [] },
      { outerVol: 368350.21, cavityVol: 223586.4, shellVol: 144758.15, expectedShellCount: 2 }
    );
    expect(rLoop.ok).toBe(false);

    const rIssue = validateClosedHollowDiagnostics(
      makeValidHollowDiag({ isValid: false, totalIssueCount: 1 }),
      { totalInc1: 8, benignCount: 8, realFreeCount: 0, realFreeDetails: [] },
      { outerVol: 368350.21, cavityVol: 223586.4, shellVol: 144758.15, expectedShellCount: 2 }
    );
    expect(rIssue.ok).toBe(false);
  });

  it('rejects swallowed inner shell or volume drift > 0.5%', () => {
    const rSwallowed = validateClosedHollowDiagnostics(
      makeValidHollowDiag({ shellCount: 1, islandCount: 1 }),
      { totalInc1: 8, benignCount: 8, realFreeCount: 0, realFreeDetails: [] },
      { outerVol: 368350.21, cavityVol: 223586.4, shellVol: 144758.15, expectedShellCount: 2 }
    );
    expect(rSwallowed.ok).toBe(false);

    const rDrift = validateClosedHollowDiagnostics(
      makeValidHollowDiag(),
      { totalInc1: 8, benignCount: 8, realFreeCount: 0, realFreeDetails: [] },
      { outerVol: 368350.21, cavityVol: 223586.4, shellVol: 150000, expectedShellCount: 2 }
    );
    expect(rDrift.ok).toBe(false);
  });
});
