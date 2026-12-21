import { describe, it, expect, vi } from 'vitest';
import { SolidMassCache, areSolidsMatching } from '../cad/executors/scopedBooleanExecutor';
import {
  buildUniformClampedCubicKnots,
  fitUniformCubicBSplinePoles,
} from '../cad/operations/makeSurface';
import { tesselateShape } from '../cad/operations/tesselate';
import { OCCTScope } from '../cad/OCCTScope';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

function makeMockSolid(id: number, mass: number, cx: number, cy: number, cz: number): TopoDS_Shape {
  return {
    IsNull: () => false,
    HashCode: () => id,
    IsSame: (other: TopoDS_Shape) => (other as unknown as { __id: number }).__id === id,
    IsEqual: (other: TopoDS_Shape) => (other as unknown as { __id: number }).__id === id,
    delete: () => undefined,
    __id: id,
    __mass: mass,
    __cx: cx,
    __cy: cy,
    __cz: cz,
  } as unknown as TopoDS_Shape;
}

describe('exam-304-2 perf guards', () => {
  it('SolidMassCache computes VolumeProperties_1 once per unique solid across O(N^2) checks', () => {
    const volCalls = vi.fn((shape: TopoDS_Shape, props: { __val?: number; __c?: [number, number, number] }) => {
      const s = shape as unknown as { __mass: number; __cx: number; __cy: number; __cz: number };
      props.__val = s.__mass;
      props.__c = [s.__cx, s.__cy, s.__cz];
    });
    const mockOc = {
      GProp_GProps_1: class {
        public __val = 0;
        public __c: [number, number, number] = [0, 0, 0];
        public Mass() {
          return this.__val;
        }
        public CentreOfMass() {
          const [x, y, z] = this.__c;
          return { X: () => x, Y: () => y, Z: () => z, delete: () => undefined };
        }
        public delete() {}
      },
      BRepGProp: {
        VolumeProperties_1: volCalls,
      },
    } as unknown as OpenCascadeInstance;

    const solids = [
      makeMockSolid(1, 100, 1, 0, 0),
      makeMockSolid(2, 200, 2, 0, 0),
      makeMockSolid(3, 300, 3, 0, 0),
      makeMockSolid(4, 400, 4, 0, 0),
    ];
    const cache = new SolidMassCache();
    const scope = new OCCTScope();
    try {
      for (let i = 0; i < solids.length; i++) {
        for (let j = i + 1; j < solids.length; j++) {
          expect(areSolidsMatching(mockOc, solids[i], solids[j], scope, cache)).toBe(false);
        }
      }
      // 4 distinct solids => exactly 4 VolumeProperties_1 calls instead of 12 (2 * C(4,2))
      expect(volCalls).toHaveBeenCalledTimes(4);
    } finally {
      scope.dispose();
    }
  });

  it('fitUniformCubicBSplinePoles reproduces a cubic 3D curve and pins endpoints', () => {
    const sample = (t: number): [number, number, number] => [
      t * 10,
      3 * t * t - 2 * t + 1,
      Math.pow(t, 3) * 5 - 4 * t * t + t,
    ];
    const pts: Array<[number, number, number]> = [];
    for (let k = 0; k < 17; k++) {
      pts.push(sample(k / 16));
    }
    const nPoles = 6;
    const poles = fitUniformCubicBSplinePoles(pts, nPoles);
    expect(poles).not.toBeNull();
    expect(poles!.length).toBe(nPoles);
    expect(poles![0]).toEqual(pts[0]);
    expect(poles![nPoles - 1]).toEqual(pts[pts.length - 1]);

    const { distinct, mults } = buildUniformClampedCubicKnots(nPoles);
    expect(distinct).toEqual([0, 1 / 3, 2 / 3, 1]);
    expect(mults).toEqual([4, 1, 1, 4]);

    // Check midpoint reproduction via De Casteljau / uniform cubic knot check (error < 1e-10)
    // Using the exact same knot vector sum of weighted poles at interior samples
    const evalCurve = (t: number): [number, number, number] => {
      const full: number[] = [];
      for (let i = 0; i < distinct.length; i++) {
        for (let r = 0; r < mults[i]; r++) full.push(distinct[i]);
      }
      const p = 3;
      const N = new Array<number>(nPoles).fill(0);
      let span = p;
      for (let i = p; i < nPoles; i++) {
        if (t >= full[i] && t < full[i + 1]) {
          span = i;
          break;
        }
      }
      const left = [0, 0, 0, 0];
      const right = [0, 0, 0, 0];
      const b = [1, 0, 0, 0];
      for (let j = 1; j <= p; j++) {
        left[j] = t - full[span + 1 - j];
        right[j] = full[span + j] - t;
        let saved = 0;
        for (let r = 0; r < j; r++) {
          const d = right[r + 1] + left[j - r];
          const tmp = d > 1e-15 ? b[r] / d : 0;
          b[r] = saved + right[r + 1] * tmp;
          saved = left[j - r] * tmp;
        }
        b[j] = saved;
      }
      for (let j = 0; j <= p; j++) N[span - p + j] = b[j];
      let x = 0, y = 0, z = 0;
      for (let i = 0; i < nPoles; i++) {
        x += N[i] * poles![i][0];
        y += N[i] * poles![i][1];
        z += N[i] * poles![i][2];
      }
      return [x, y, z];
    };

    for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      const got = evalCurve(t);
      const exp = sample(t);
      const err = Math.hypot(got[0] - exp[0], got[1] - exp[1], got[2] - exp[2]);
      expect(err).toBeLessThan(1e-9);
    }
  });

  it('tesselateShape skips BRepBndLib.AddOptimal when BRepBndLib.Add is already tight and calls it when inflated', () => {
    const runWithBndMax = (addMaxCoord: number) => {
      const addOptimal = vi.fn((_s: unknown, box: { set: (min: number, max: number) => void }) => {
        box.set(0, 10);
      });
      const verts: Array<[number, number, number]> = [
        [0, 0, 0],
        [10, 10, 10],
      ];
      const mockOc = {
        TopAbs_ShapeEnum: {
          TopAbs_FACE: { value: 4 },
          TopAbs_EDGE: { value: 6 },
          TopAbs_VERTEX: { value: 7 },
          TopAbs_SHAPE: { value: 8 },
        },
        Bnd_Box_1: class {
          private min = 0;
          private max = 10;
          public set(mn: number, mx: number) {
            this.min = mn;
            this.max = mx;
          }
          public IsVoid() {
            return false;
          }
          public CornerMin() {
            const v = this.min;
            return { X: () => v, Y: () => v, Z: () => v, delete: () => undefined };
          }
          public CornerMax() {
            const v = this.max;
            return { X: () => v, Y: () => v, Z: () => v, delete: () => undefined };
          }
          public delete() {}
        },
        BRepBndLib: {
          Add: (_s: unknown, box: { set: (min: number, max: number) => void }) => {
            box.set(0, addMaxCoord);
          },
          AddOptimal: addOptimal,
        },
        TopExp_Explorer_2: class {
          private idx = 0;
          private kind: number | { value: number };
          constructor(_s: unknown, kind: number | { value: number }) {
            this.kind = kind;
          }
          public More() {
            const k = typeof this.kind === 'number' ? this.kind : this.kind?.value;
            return k === 7 && this.idx < verts.length;
          }
          public Current() {
            const p = verts[this.idx];
            return { __p: p, IsNull: () => false, delete: () => undefined };
          }
          public Next() {
            this.idx++;
          }
          public delete() {}
        },
        TopoDS: {
          Vertex_1: (v: unknown) => v,
        },
        BRep_Tool: {
          Pnt: (v: { __p: [number, number, number] }) => ({
            X: () => v.__p[0],
            Y: () => v.__p[1],
            Z: () => v.__p[2],
            delete: () => undefined,
          }),
        },
        BRepMesh_IncrementalMesh_2: class {
          public delete() {}
        },
        TopTools_IndexedMapOfShape_1: class {
          public Extent() {
            return 0;
          }
          public delete() {}
        },
        TopExp: {
          MapShapes_1: () => undefined,
        },
      } as unknown as OpenCascadeInstance;

      const shape = { IsNull: () => false, delete: () => undefined } as unknown as TopoDS_Shape;
      tesselateShape(mockOc, shape, 'test-tight', { quality: 'QUALITY' });
      return addOptimal.mock.calls.length;
    };

    // Tight box: Add gives [0,10]^3 (diag=17.32), verts give [0,10]^3 (diag=17.32) => AddOptimal skipped
    expect(runWithBndMax(10)).toBe(0);
    // Inflated box: Add gives [0,50]^3 (diag=86.6 > 1.25 * 17.32) => AddOptimal invoked
    expect(runWithBndMax(50)).toBe(1);
  });
});
