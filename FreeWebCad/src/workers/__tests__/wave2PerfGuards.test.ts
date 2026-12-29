/**
 * Wave 2 效能與安全退回防線單元測試（純邏輯 / 模擬 OCCT，免 WASM）
 * File: FreeWebCad/src/workers/__tests__/wave2PerfGuards.test.ts
 */

import { describe, expect, it, vi } from 'vitest';
import type { OpenCascadeInstance, TopoDS_Face, TopoDS_Shape } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { validateGeometry } from '../cad/operations/geometryValidation';
import {
  configureBooleanOp,
  createConfiguredBooleanOp,
} from '../cad/operations/booleanOps/booleanTypesAndConfig';
import {
  measurePointToShapeDistance,
  measureShapePairDistance,
} from '../cad/operations/loftBoundary/loftBoundaryTypes';
import { shouldPreferCavityVolumeOverOffsetShape } from '../cad/operations/thickSolid/thickSolidMultiThickness';
import { tryMakeThickSolidWithSanityCheck } from '../cad/operations/thickSolid/thickSolidGeometryCheck';

function createShape(id: number, overrides?: Partial<TopoDS_Shape>): TopoDS_Shape {
  const shape = {
    IsNull: () => false,
    IsSame: (other: TopoDS_Shape) => other === shape,
    IsEqual: (other: TopoDS_Shape) => other === shape,
    HashCode: () => id,
    ShapeType: () => 2,
    Orientation_1: () => 0,
    delete: () => {},
    ...overrides,
  } as unknown as TopoDS_Shape;
  return shape;
}

function makeDiagOc(diagJson: Record<string, unknown>, isValid = true) {
  const binDelete = vi.fn();
  const diagDelete = vi.fn();
  const writeBinShape = vi.fn(() => ({
    ByteLength: () => 128,
    delete: binDelete,
  }));
  const inspectShapeDiagnostics = vi.fn(() => ({
    IsOk: () => true,
    StatusCode: () => 0,
    IsValid: () => isValid,
    DiagnosticsJson: () => JSON.stringify(diagJson),
    ErrorMessage: () => '',
    delete: diagDelete,
  }));
  const oc = {
    FwcKernelFacade: {
      WriteBinShape: writeBinShape,
      InspectShapeDiagnostics: inspectShapeDiagnostics,
    },
    TopAbs_ShapeEnum: {
      TopAbs_SOLID: 2,
      TopAbs_SHELL: 3,
      TopAbs_FACE: 4,
      TopAbs_EDGE: 6,
      TopAbs_VERTEX: 7,
      TopAbs_SHAPE: 8,
    },
    TopAbs_Orientation: {
      TopAbs_FORWARD: 0,
      TopAbs_REVERSED: 1,
      TopAbs_INTERNAL: 2,
      TopAbs_EXTERNAL: 3,
    },
    TopExp_Explorer_2: class {
      public More(): boolean {
        return false;
      }
      public Current(): TopoDS_Shape {
        return createShape(999);
      }
      public Next(): void {}
      public delete(): void {}
    },
    BRepCheck_Analyzer: class {
      public IsValid_2(): boolean {
        return isValid;
      }
      public IsValid_1(): boolean {
        return isValid;
      }
      public delete(): void {}
    },
    BRepGProp: {
      VolumeProperties_1: (_s: TopoDS_Shape, props: { _mass?: number }) => {
        props._mass = 123.456;
      },
    },
    GProp_GProps_1: class {
      public _mass = 0;
      public Mass(): number {
        return this._mass;
      }
      public delete(): void {}
    },
  } as unknown as OpenCascadeInstance;
  return { oc, writeBinShape, inspectShapeDiagnostics, binDelete, diagDelete };
}

describe('Wave 2 Performance & Safety Guards', () => {
  describe('2A: InspectShapeDiagnostics fast path & legacy fallback', () => {
    it('uses C++ InspectShapeDiagnostics once and disposes bin/diag handles via OCCTScope', () => {
      const solid = createShape(1);
      const validPayload = {
        solidCount: 1,
        shellCount: 1,
        faceCount: 40,
        edgeCount: 120,
        vertexCount: 80,
        isValid: true,
        solids: [{ idx: 0, orientation: 'FORWARD', volume: 5432.1234 }],
        totalIssueCount: 0,
        edgeIncidence: { inc0: 0, inc1Free: 0, inc2Manifold: 120, incGe3NonManifold: 0 },
        islandCount: 1,
        freeBounds: { tol: 0.001, closedLoopCount: 0, openLoopCount: 0 },
      };
      const { oc, writeBinShape, inspectShapeDiagnostics, binDelete, diagDelete } =
        makeDiagOc(validPayload, true);

      const scope = new OCCTScope();
      try {
        const report = validateGeometry(oc, solid, scope, { expectedKind: 'SOLID' });
        expect(report.valid).toBe(true);
        expect(report.solidCount).toBe(1);
        expect(report.faceCount).toBe(40);
        expect(report.edgeSummary.manifoldEdges).toBe(120);
        expect(report.vertexSummary.totalUniqueVertices).toBe(80);
        expect(report.totalVolume).toBeCloseTo(5432.1234, 4);
        expect(writeBinShape).toHaveBeenCalledTimes(1);
        expect(inspectShapeDiagnostics).toHaveBeenCalledTimes(1);
        expect(binDelete).toHaveBeenCalledTimes(1);
        expect(diagDelete).toHaveBeenCalledTimes(1);
      } finally {
        scope.dispose();
      }
    });

    it('falls back to legacy JS path for SURFACE, invalid, free edges, multi-shell, or multi-solid diagnostics', () => {
      const basePayload = {
        solidCount: 1,
        shellCount: 1,
        faceCount: 40,
        edgeCount: 120,
        vertexCount: 80,
        isValid: true,
        solids: [{ idx: 0, orientation: 'FORWARD', volume: 500 }],
        totalIssueCount: 0,
        edgeIncidence: { inc0: 0, inc1Free: 0, inc2Manifold: 120, incGe3NonManifold: 0 },
        islandCount: 1,
        freeBounds: { tol: 0.001, closedLoopCount: 0, openLoopCount: 0 },
      };

      const cases: Array<{ name: string; payload: Record<string, unknown>; isValid?: boolean }> = [
        { name: 'isValid=false', payload: { ...basePayload, isValid: false }, isValid: false },
        {
          name: 'inc1Free>0',
          payload: {
            ...basePayload,
            edgeIncidence: { inc0: 0, inc1Free: 2, inc2Manifold: 118, incGe3NonManifold: 0 },
          },
        },
        { name: 'shellCount>1', payload: { ...basePayload, shellCount: 2 } },
        { name: 'solidCount>1', payload: { ...basePayload, solidCount: 2 } },
      ];

      for (const tc of cases) {
        const solid = createShape(10);
        const { oc, binDelete, diagDelete } = makeDiagOc(tc.payload, tc.isValid ?? true);
        const scope = new OCCTScope();
        try {
          const report = validateGeometry(oc, solid, scope, { expectedKind: 'SOLID' });
          // Mock legacy explorer yields 0 faces/solids -> NULL_OR_EMPTY proves legacy fallback ran
          expect(report.reasons, tc.name).toContain('NULL_OR_EMPTY');
          expect(binDelete, tc.name).toHaveBeenCalledTimes(1);
          expect(diagDelete, tc.name).toHaveBeenCalledTimes(1);
        } finally {
          scope.dispose();
        }
      }

      // SURFACE skips InspectShapeDiagnostics entirely
      const surfaceShape = createShape(11);
      const { oc, inspectShapeDiagnostics } = makeDiagOc(basePayload, true);
      const scope = new OCCTScope();
      try {
        validateGeometry(oc, surfaceShape, scope, { expectedKind: 'SURFACE' });
        expect(inspectShapeDiagnostics).not.toHaveBeenCalled();
      } finally {
        scope.dispose();
      }
    });
  });

  describe('2B: SetUseOBB(true) wiring & FuzzyBoolean OBB routing', () => {
    it('configureBooleanOp calls SetUseOBB(true) by default and honors useOBB: false', () => {
      const setUseOBB = vi.fn();
      const setNonDestructive = vi.fn();
      const op = { SetUseOBB: setUseOBB, SetNonDestructive: setNonDestructive };
      const oc = {} as unknown as OpenCascadeInstance;

      configureBooleanOp(oc, op, 'OFF');
      expect(setUseOBB).toHaveBeenCalledWith(true);

      configureBooleanOp(oc, op, 'OFF', { useOBB: false });
      expect(setUseOBB).toHaveBeenCalledWith(false);
    });

    it('routes non-glue non-history ops via FuzzyBoolean(useOBB=true) when prototype lacks SetUseOBB, while keeping native path for fillHistory or glue', () => {
      const left = createShape(20);
      const right = createShape(21);
      const out = createShape(22);

      const fuzzyResDelete = vi.fn();
      const fuzzyBoolean = vi.fn(() => ({
        IsOk: () => true,
        IsDone: () => true,
        Shape: () => out,
        ErrorMessage: () => '',
        delete: fuzzyResDelete,
      }));
      const nativeBuild = vi.fn();
      class MockOpCtor {
        public SetArguments(): void {}
        public SetTools(): void {}
        public SetNonDestructive(): void {}
        public SetGlue(): void {}
        public Build(): void {
          nativeBuild();
        }
        public IsDone(): boolean {
          return true;
        }
        public Shape(): TopoDS_Shape {
          return out;
        }
        public delete(): void {}
      }
      const oc = {
        BRepAlgoAPI_Common_1: MockOpCtor,
        BRepAlgoAPI_Fuse_1: MockOpCtor,
        BRepAlgoAPI_Cut_1: MockOpCtor,
        TopTools_ListOfShape_1: class {
          public Append_1(): void {}
          public delete(): void {}
        },
        BOPAlgo_GlueEnum: { BOPAlgo_GlueShift: 1 },
        FwcKernelFacade: { FuzzyBoolean: fuzzyBoolean },
      } as unknown as OpenCascadeInstance;

      const scope = new OCCTScope();
      try {
        const resObb = createConfiguredBooleanOp(oc, 'COMMON', left, right, 'OFF', scope, {
          fillHistory: false,
        });
        expect(resObb.IsDone()).toBe(true);
        expect(fuzzyBoolean).toHaveBeenCalledWith(2, left, right, 0, true, true, false);
        expect(nativeBuild).toHaveBeenCalledTimes(0);

        createConfiguredBooleanOp(oc, 'COMMON', left, right, 'OFF', scope, {
          fillHistory: true,
        });
        expect(nativeBuild).toHaveBeenCalledTimes(1);

        createConfiguredBooleanOp(oc, 'FUSE', left, right, 'SHIFT', scope, {
          fillHistory: false,
        });
        expect(nativeBuild).toHaveBeenCalledTimes(2);
        expect(fuzzyBoolean).toHaveBeenCalledTimes(1);
      } finally {
        scope.dispose();
        expect(fuzzyResDelete).toHaveBeenCalledTimes(1);
      }
    });
  });

  describe('2A-2: BRepExtrema_DistShapeShape_2 dedup & redundant Perform skip', () => {
    it('skips Perform() when already IsDone() and caches symmetric pairs and quantized points', () => {
      const sA = createShape(30);
      const sB = createShape(31);
      let ctorCount = 0;
      let performCount = 0;

      const oc = {
        Extrema_ExtFlag: { Extrema_ExtFlag_MINMAX: 1 },
        Extrema_ExtAlgo: { Extrema_ExtAlgo_Grad: 1 },
        gp_Pnt_3: class {
          public delete(): void {}
        },
        BRepBuilderAPI_MakeVertex: class {
          public IsDone(): boolean {
            return true;
          }
          public Vertex(): TopoDS_Shape {
            return createShape(99);
          }
          public delete(): void {}
        },
        BRepExtrema_DistShapeShape_2: class {
          constructor() {
            ctorCount++;
          }
          public IsDone(): boolean {
            return true;
          }
          public Perform(): void {
            performCount++;
          }
          public Value(): number {
            return 2.5;
          }
          public delete(): void {}
        },
      } as unknown as OpenCascadeInstance;

      const scope = new OCCTScope();
      try {
        expect(measureShapePairDistance(oc, sA, sB, scope)).toBe(2.5);
        expect(measureShapePairDistance(oc, sB, sA, scope)).toBe(2.5);
        expect(ctorCount).toBe(1);
        expect(performCount).toBe(0);

        expect(measurePointToShapeDistance(oc, { x: 1, y: 2, z: 3 }, sA, scope)).toBe(2.5);
        expect(measurePointToShapeDistance(oc, { x: 1.0000001, y: 2, z: 3 }, sA, scope)).toBe(2.5);
        expect(ctorCount).toBe(2);
        expect(performCount).toBe(0);
      } finally {
        scope.dispose();
      }
    });
  });

  describe('2C: THICK_SOLID fail-fast & MakeThickSolidByJoin dedup', () => {
    it('tryMakeThickSolidWithSanityCheck honors useIntersectionOverrides=[true]', () => {
      const solid = createShape(40);
      const face = createShape(41) as unknown as TopoDS_Face;
      const recordedUseInter: boolean[] = [];

      const oc = {
        GeomAbs_JoinType: { GeomAbs_Arc: 0, GeomAbs_Intersection: 2 },
        BRepOffset_Mode: { BRepOffset_Skin: 0 },
        TopAbs_ShapeEnum: { TopAbs_FACE: 4, TopAbs_SHAPE: 8 },
        TopTools_ListOfShape_1: class {
          public Append_1(): void {}
          public delete(): void {}
        },
        TopExp_Explorer_2: class {
          public More(): boolean {
            return false;
          }
          public Next(): void {}
          public delete(): void {}
        },
        BRepGProp: {
          VolumeProperties_1: (_s: TopoDS_Shape, p: { _m?: number }) => {
            p._m = 1000;
          },
        },
        GProp_GProps_1: class {
          public _m = 0;
          public Mass(): number {
            return this._m;
          }
          public delete(): void {}
        },
        BRepOffsetAPI_MakeThickSolid: class {
          public MakeThickSolidByJoin(
            _s: TopoDS_Shape,
            _f: unknown,
            _off: number,
            _tol: number,
            _mode: unknown,
            useInter: boolean
          ): void {
            recordedUseInter.push(useInter);
          }
          public IsDone(): boolean {
            return false;
          }
          public delete(): void {}
        },
      } as unknown as OpenCascadeInstance;

      const scope = new OCCTScope();
      try {
        tryMakeThickSolidWithSanityCheck(
          oc,
          solid,
          [face],
          -2,
          1e-3,
          scope,
          [oc.GeomAbs_JoinType.GeomAbs_Arc],
          undefined,
          [true]
        );
        expect(recordedUseInter).toEqual([true]);
      } finally {
        scope.dispose();
      }
    });

    it('shouldPreferCavityVolumeOverOffsetShape distinguishes non-analytic vs pure analytic solids', () => {
      const makeSolidOc = (surfaceTypes: number[]): OpenCascadeInstance => {
        let idx = 0;
        return {
          FwcKernelFacade: {
            BuildOffsetCavityVolume: () => ({}),
            WriteBinShape: () => ({}),
            ReadBinShape: () => ({}),
          },
          TopAbs_ShapeEnum: { TopAbs_FACE: 4, TopAbs_SHAPE: 8 },
          GeomAbs_SurfaceType: {
            GeomAbs_Plane: 0,
            GeomAbs_Cylinder: 1,
            GeomAbs_BSplineSurface: 7,
            GeomAbs_SurfaceOfRevolution: 8,
            GeomAbs_OffsetSurface: 9,
            GeomAbs_BezierSurface: 6,
          },
          TopExp_Explorer_2: class {
            private cur = 0;
            public More(): boolean {
              return this.cur < surfaceTypes.length;
            }
            public Current(): TopoDS_Shape {
              idx = this.cur;
              return createShape(50 + this.cur);
            }
            public Next(): void {
              this.cur++;
            }
            public delete(): void {}
          },
          TopoDS: {
            Face_1: (s: TopoDS_Shape) => s,
          },
          BRepAdaptor_Surface_2: class {
            private t = surfaceTypes[idx];
            public GetType(): number {
              return this.t;
            }
            public delete(): void {}
          },
        } as unknown as OpenCascadeInstance;
      };

      const solid = createShape(60);
      const scope = new OCCTScope();
      try {
        expect(shouldPreferCavityVolumeOverOffsetShape(makeSolidOc([0, 1, 0]), solid, scope)).toBe(
          false
        );
        expect(shouldPreferCavityVolumeOverOffsetShape(makeSolidOc([0, 7, 1]), solid, scope)).toBe(
          true
        );
        expect(shouldPreferCavityVolumeOverOffsetShape(makeSolidOc([0, 8]), solid, scope)).toBe(
          true
        );
      } finally {
        scope.dispose();
      }
    });
  });
});
