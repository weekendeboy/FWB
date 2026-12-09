/**
 * 3D 空間投影曲線 BFGS-LM 曲面反求與 Clamped B-Spline 求解器
 * File: FreeWebCad/src/workers/cad/operations/projectedCurve/projectionMathSolver.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Face,
  TopoDS_Wire,
} from '../../../../types/occ';
import {
  crossVec,
  dotVec,
  scaleVec,
  subVec,
} from '../../../../utils/sketchPlaneMath';
import { OCCTScope } from '../../OCCTScope';
export * from './projectionTypesAndApis';
import {
  type SurfaceClosestPointResult,
  type ClampedCubicBSpline3DData,
  type ClampedCubicBSpline2DData,
  vecDist,
  resolveProjectionApis,
} from './projectionTypesAndApis';
import type { Vector3D } from '../../../../types/math';
import { isShapeReversed } from './projectionTypesAndApis';

export function projectPointOntoSurfaceBFGSLM(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  queryPoint: Vector3D,
  options?: {
    prevUV?: { u: number; v: number };
    trimTolerance?: number;
    maxIterations?: number;
  }
): SurfaceClosestPointResult {
  const apis = resolveProjectionApis(oc);
  const trimTol = Math.max(1e-5, options?.trimTolerance ?? 1e-2);
  const maxIter = Math.max(5, options?.maxIterations ?? 25);
  const reversedFace = isShapeReversed(oc, face);

  const scope = new OCCTScope();
  try {
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    let uMin = surf.FirstUParameter?.() ?? 0;
    let uMax = surf.LastUParameter?.() ?? 1;
    let vMin = surf.FirstVParameter?.() ?? 0;
    let vMax = surf.LastVParameter?.() ?? 1;

    if (!Number.isFinite(uMin) || Math.abs(uMin) > 1e6) uMin = -500;
    if (!Number.isFinite(uMax) || Math.abs(uMax) > 1e6) uMax = 500;
    if (!Number.isFinite(vMin) || Math.abs(vMin) > 1e6) vMin = -500;
    if (!Number.isFinite(vMax) || Math.abs(vMax) > 1e6) vMax = 500;

    const uSpan = Math.max(1e-9, uMax - uMin);
    const vSpan = Math.max(1e-9, vMax - vMin);

    // 不依賴 IsUPeriodic：透過參數盒對邊幾何重合判定 U/V 週期性
    const evalPointFast = (u: number, v: number): Vector3D => {
      const p = scope.track(new oc.gp_Pnt_1());
      const d1u = scope.track(new oc.gp_Vec_1());
      const d1v = scope.track(new oc.gp_Vec_1());
      if (typeof surf.D1 === 'function') {
        surf.D1(u, v, p, d1u, d1v);
      } else if (typeof surf.D0 === 'function') {
        surf.D0(u, v, p);
      } else if (typeof surf.Value === 'function') {
        const vp = scope.track(surf.Value(u, v));
        return { x: vp.X(), y: vp.Y(), z: vp.Z() };
      }
      return { x: p.X(), y: p.Y(), z: p.Z() };
    };

    const uMid = 0.5 * (uMin + uMax);
    const vMid = 0.5 * (vMin + vMax);
    const isUPeriodic =
      uSpan > 1e-6 &&
      vecDist(evalPointFast(uMin, vMid), evalPointFast(uMax, vMid)) < 1e-4;
    const isVPeriodic =
      vSpan > 1e-6 &&
      vecDist(evalPointFast(uMid, vMin), evalPointFast(uMid, vMax)) < 1e-4;

    const wrapParam = (val: number, minV: number, maxV: number, periodic: boolean): number => {
      if (!periodic) {
        return Math.max(minV, Math.min(maxV, val));
      }
      const span = maxV - minV;
      if (span <= 1e-12) return minV;
      let shifted = (val - minV) % span;
      if (shifted < 0) shifted += span;
      return minV + shifted;
    };

    const paramDiff = (a: number, b: number, span: number, periodic: boolean): number => {
      let d = a - b;
      if (periodic && span > 1e-12) {
        while (d > 0.5 * span) d -= span;
        while (d < -0.5 * span) d += span;
      }
      return d;
    };

    interface EvalD1State {
      u: number;
      v: number;
      point: Vector3D;
      su: Vector3D;
      sv: Vector3D;
      f: number;
      gu: number;
      gv: number;
      dist: number;
    }

    const evalD1 = (rawU: number, rawV: number): EvalD1State => {
      const u = wrapParam(rawU, uMin, uMax, isUPeriodic);
      const v = wrapParam(rawV, vMin, vMax, isVPeriodic);

      const p = scope.track(new oc.gp_Pnt_1());
      const d1u = scope.track(new oc.gp_Vec_1());
      const d1v = scope.track(new oc.gp_Vec_1());
      if (typeof surf.D1 === 'function') {
        surf.D1(u, v, p, d1u, d1v);
      } else {
        throw new Error('OCCT WASM 缺少 BRepAdaptor_Surface.D1 方法。');
      }

      const point: Vector3D = { x: p.X(), y: p.Y(), z: p.Z() };
      const su: Vector3D = { x: d1u.X(), y: d1u.Y(), z: d1u.Z() };
      const sv: Vector3D = { x: d1v.X(), y: d1v.Y(), z: d1v.Z() };
      const r = subVec(point, queryPoint);
      const distSq = r.x * r.x + r.y * r.y + r.z * r.z;

      return {
        u,
        v,
        point,
        su,
        sv,
        f: 0.5 * distSq,
        gu: dotVec(r, su),
        gv: dotVec(r, sv),
        dist: Math.sqrt(distSq),
      };
    };

    const projectedGradInf = (st: EvalD1State): number => {
      let pgu = st.gu;
      let pgv = st.gv;
      if (!isUPeriodic) {
        if (st.u <= uMin + 1e-12 && pgu > 0) pgu = 0;
        if (st.u >= uMax - 1e-12 && pgu < 0) pgu = 0;
      }
      if (!isVPeriodic) {
        if (st.v <= vMin + 1e-12 && pgv > 0) pgv = 0;
        if (st.v >= vMax - 1e-12 && pgv < 0) pgv = 0;
      }
      return Math.max(Math.abs(pgu), Math.abs(pgv));
    };

    const runBFGSLMFromSeed = (seedU: number, seedV: number) => {
      let curr = evalD1(seedU, seedV);
      let b00 = dotVec(curr.su, curr.su);
      let b01 = dotVec(curr.su, curr.sv);
      let b11 = dotVec(curr.sv, curr.sv);
      let lambda = Math.max(1e-8, 1e-6 * (b00 + b11 + 1));
      b00 += lambda;
      b11 += lambda;

      let converged = projectedGradInf(curr) < 1e-8;
      let iter = 0;

      while (!converged && iter < maxIter) {
        iter++;
        let gEffU = curr.gu;
        let gEffV = curr.gv;
        if (!isUPeriodic) {
          if (curr.u <= uMin + 1e-12 && gEffU > 0) gEffU = 0;
          if (curr.u >= uMax - 1e-12 && gEffU < 0) gEffU = 0;
        }
        if (!isVPeriodic) {
          if (curr.v <= vMin + 1e-12 && gEffV > 0) gEffV = 0;
          if (curr.v >= vMax - 1e-12 && gEffV < 0) gEffV = 0;
        }

        // 求解 2x2 正定系統 B * step = -gEff
        const det = b00 * b11 - b01 * b01;
        let du: number;
        let dv: number;
        if (det > 1e-18 && b00 > 0 && b11 > 0) {
          du = -(b11 * gEffU - b01 * gEffV) / det;
          dv = -(-b01 * gEffU + b00 * gEffV) / det;
        } else {
          // 退化/非正定時退回最速下降 / Gauss-Newton
          const gn00 = dotVec(curr.su, curr.su) + 1e-4;
          const gn11 = dotVec(curr.sv, curr.sv) + 1e-4;
          du = -gEffU / gn00;
          dv = -gEffV / gn11;
        }

        // 檢查下降方向
        if (du * gEffU + dv * gEffV >= 0) {
          du = -gEffU / Math.max(1, dotVec(curr.su, curr.su));
          dv = -gEffV / Math.max(1, dotVec(curr.sv, curr.sv));
        }

        // 單步跨距限幅（<= 0.25 參數盒寬度）
        const maxDu = 0.25 * uSpan;
        const maxDv = 0.25 * vSpan;
        const scaleClamp = Math.max(
          1,
          Math.abs(du) / Math.max(1e-12, maxDu),
          Math.abs(dv) / Math.max(1e-12, maxDv)
        );
        du /= scaleClamp;
        dv /= scaleClamp;

        // Armijo 線搜尋（含邊界投影與週期回繞）
        const slope = gEffU * du + gEffV * dv;
        let alpha = 1.0;
        let nextState: EvalD1State | null = null;
        for (let ls = 0; ls < 12; ls++) {
          const cand = evalD1(curr.u + alpha * du, curr.v + alpha * dv);
          if (cand.f <= curr.f + 1e-4 * alpha * slope || cand.f < curr.f - 1e-15) {
            nextState = cand;
            break;
          }
          alpha *= 0.5;
        }

        if (!nextState) {
          // 增強阻尼並再試一輪純 Gauss-Newton 步
          lambda = Math.min(1e6, lambda * 10);
          b00 = dotVec(curr.su, curr.su) + lambda;
          b01 = dotVec(curr.su, curr.sv);
          b11 = dotVec(curr.sv, curr.sv) + lambda;
          if (Math.max(Math.abs(alpha * du), Math.abs(alpha * dv)) < 1e-9) {
            break;
          }
          continue;
        }

        const suStep = paramDiff(nextState.u, curr.u, uSpan, isUPeriodic);
        const svStep = paramDiff(nextState.v, curr.v, vSpan, isVPeriodic);
        const yu = nextState.gu - curr.gu;
        const yv = nextState.gv - curr.gv;
        const sNorm = Math.hypot(suStep, svStep);
        const yNorm = Math.hypot(yu, yv);
        const sy = suStep * yu + svStep * yv;

        // 2x2 BFGS 曲率更新（嚴格保持正定）
        if (sNorm > 1e-13 && sy > 1e-12 * sNorm * yNorm) {
          const bs0 = b00 * suStep + b01 * svStep;
          const bs1 = b01 * suStep + b11 * svStep;
          const sbs = suStep * bs0 + svStep * bs1;
          if (sbs > 1e-18) {
            b00 = b00 - (bs0 * bs0) / sbs + (yu * yu) / sy;
            b01 = b01 - (bs0 * bs1) / sbs + (yu * yv) / sy;
            b11 = b11 - (bs1 * bs1) / sbs + (yv * yv) / sy;
            lambda = Math.max(1e-8, lambda * 0.5);
          }
        } else {
          // 凹面區域維持正定 J^T J + lambda I 防止曲率反號破壞
          lambda = Math.min(1e3, Math.max(1e-6, lambda * 2));
          b00 = dotVec(nextState.su, nextState.su) + lambda;
          b01 = dotVec(nextState.su, nextState.sv);
          b11 = dotVec(nextState.sv, nextState.sv) + lambda;
        }

        curr = nextState;
        if (projectedGradInf(curr) < 1e-8 || sNorm < 1e-9) {
          converged = true;
        }
      }

      return { state: curr, converged, iterations: iter };
    };

    // 9x9 全域種子評估
    const gridSeeds: Array<{ u: number; v: number; dist: number }> = [];
    const nGrid = 9;
    for (let iu = 0; iu < nGrid; iu++) {
      const u = uMin + (uSpan * iu) / (nGrid - 1);
      for (let iv = 0; iv < nGrid; iv++) {
        const v = vMin + (vSpan * iv) / (nGrid - 1);
        const p = evalPointFast(u, v);
        gridSeeds.push({ u, v, dist: vecDist(p, queryPoint) });
      }
    }
    gridSeeds.sort((a, b) => a.dist - b.dist);

    let bestResult: { state: EvalD1State; converged: boolean; iterations: number } | null = null;
    if (options?.prevUV) {
      const warm = runBFGSLMFromSeed(options.prevUV.u, options.prevUV.v);
      bestResult = warm;
      // 若暖啟動表現明顯遜於網格最近種子，自動補跑 Top-3 防止凹面焦點跳面
      if (!warm.converged || warm.state.dist > gridSeeds[0].dist + 1e-3) {
        const topK = Math.min(3, gridSeeds.length);
        for (let k = 0; k < topK; k++) {
          const cand = runBFGSLMFromSeed(gridSeeds[k].u, gridSeeds[k].v);
          if (!bestResult || cand.state.dist < bestResult.state.dist) {
            bestResult = cand;
          }
        }
      }
    } else {
      const topK = Math.min(3, gridSeeds.length);
      for (let k = 0; k < topK; k++) {
        const cand = runBFGSLMFromSeed(gridSeeds[k].u, gridSeeds[k].v);
        if (!bestResult || cand.state.dist < bestResult.state.dist) {
          bestResult = cand;
        }
      }
    }

    const finalState = bestResult!.state;
    const rawCross = crossVec(finalState.su, finalState.sv);
    const crossMag = Math.hypot(rawCross.x, rawCross.y, rawCross.z);
    let normal: Vector3D =
      crossMag > 1e-12 ? scaleVec(rawCross, 1 / crossMag) : { x: 0, y: 0, z: 1 };
    if (reversedFace) {
      normal = scaleVec(normal, -1);
    }

    // 內孔與裁剪邊界歸屬判定（BRepExtrema_DistShapeShape_2）
    let onFace = true;
    const gpPt = scope.track(
      new oc.gp_Pnt_3(finalState.point.x, finalState.point.y, finalState.point.z)
    );
    const mkVtx = scope.track(new oc.BRepBuilderAPI_MakeVertex(gpPt));
    const vtxShape = scope.track(mkVtx.Shape());
    const DistCtor = apis.BRepExtrema_DistShapeShape_2!;
    const extrema = scope.track(
      new DistCtor(
        vtxShape,
        face,
        oc.Extrema_ExtFlag?.Extrema_ExtFlag_MINMAX,
        oc.Extrema_ExtAlgo?.Extrema_ExtAlgo_Grad
      )
    );
    if (extrema.IsDone()) {
      onFace = extrema.Value() <= trimTol;
    }

    return {
      u: finalState.u,
      v: finalState.v,
      point: finalState.point,
      normal,
      distance: finalState.dist,
      onFace,
      converged: bestResult!.converged,
      iterations: bestResult!.iterations,
    };
  } finally {
    scope.dispose();
  }
}

function evaluateBSplineBasisAtSpan(
  span: number,
  u: number,
  degree: number,
  knotsU: number[]
): number[] {
  const N = new Array<number>(degree + 1).fill(0);
  const left = new Array<number>(degree + 1).fill(0);
  const right = new Array<number>(degree + 1).fill(0);
  N[0] = 1;

  for (let j = 1; j <= degree; j++) {
    left[j] = u - knotsU[span + 1 - j];
    right[j] = knotsU[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = Math.abs(denom) > 1e-15 ? N[r] / denom : 0;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }

  return N;
}

function solveClampedCubicBSplineGeneric(
  coords: Array<[number, number, number]>,
  startTan?: [number, number, number],
  endTan?: [number, number, number]
): {
  poles: Array<[number, number, number]>;
  knots: number[];
  mults: number[];
  degree: 3;
} {
  const nPts = coords.length;
  if (nPts < 2) {
    throw new Error('solveClampedCubicBSpline: 至少需要 2 個點。');
  }

  const m = nPts - 1;
  const t = new Array<number>(m + 1);
  t[0] = 0;
  for (let i = 0; i < m; i++) {
    const d = Math.hypot(
      coords[i + 1][0] - coords[i][0],
      coords[i + 1][1] - coords[i][1],
      coords[i + 1][2] - coords[i][2]
    );
    t[i + 1] = t[i] + Math.max(1e-9, d);
  }

  const normalizeTuple = (v: [number, number, number]): [number, number, number] => {
    const mag = Math.hypot(v[0], v[1], v[2]);
    return mag > 1e-12 ? [v[0] / mag, v[1] / mag, v[2] / mag] : [1, 0, 0];
  };

  // 若端點切線未顯式提供，採弦長二次拉格朗日插值求一階導數
  const estimateEndpointTan = (isStart: boolean): [number, number, number] => {
    if (m === 1) {
      return normalizeTuple([
        coords[1][0] - coords[0][0],
        coords[1][1] - coords[0][1],
        coords[1][2] - coords[0][2],
      ]);
    }
    if (isStart) {
      const h0 = t[1] - t[0];
      const h1 = t[2] - t[1];
      const w0 = -(2 * h0 + h1) / (h0 * (h0 + h1));
      const w1 = (h0 + h1) / (h0 * h1);
      const w2 = -h0 / (h1 * (h0 + h1));
      return normalizeTuple([
        w0 * coords[0][0] + w1 * coords[1][0] + w2 * coords[2][0],
        w0 * coords[0][1] + w1 * coords[1][1] + w2 * coords[2][1],
        w0 * coords[0][2] + w1 * coords[1][2] + w2 * coords[2][2],
      ]);
    }
    const h0 = t[m - 1] - t[m - 2];
    const h1 = t[m] - t[m - 1];
    const w0 = h1 / (h0 * (h0 + h1));
    const w1 = -(h0 + h1) / (h0 * h1);
    const w2 = (h0 + 2 * h1) / (h1 * (h0 + h1));
    return normalizeTuple([
      w0 * coords[m - 2][0] + w1 * coords[m - 1][0] + w2 * coords[m][0],
      w0 * coords[m - 2][1] + w1 * coords[m - 1][1] + w2 * coords[m][1],
      w0 * coords[m - 2][2] + w1 * coords[m - 1][2] + w2 * coords[m][2],
    ]);
  };

  const t0Vec = startTan ? normalizeTuple(startTan) : estimateEndpointTan(true);
  const tmVec = endTan ? normalizeTuple(endTan) : estimateEndpointTan(false);

  if (m === 1) {
    const segLen = t[1] - t[0];
    const p0: [number, number, number] = [...coords[0]];
    const p3: [number, number, number] = [...coords[1]];
    const p1: [number, number, number] = [
      p0[0] + (t0Vec[0] * segLen) / 3,
      p0[1] + (t0Vec[1] * segLen) / 3,
      p0[2] + (t0Vec[2] * segLen) / 3,
    ];
    const p2: [number, number, number] = [
      p3[0] - (tmVec[0] * segLen) / 3,
      p3[1] - (tmVec[1] * segLen) / 3,
      p3[2] - (tmVec[2] * segLen) / 3,
    ];
    return { poles: [p0, p1, p2, p3], knots: [t[0], t[1]], mults: [4, 4], degree: 3 };
  }

  const mults = new Array<number>(m + 1).fill(1);
  mults[0] = 4;
  mults[m] = 4;

  const knotsU: number[] = [t[0], t[0], t[0], t[0]];
  for (let i = 1; i < m; i++) knotsU.push(t[i]);
  knotsU.push(t[m], t[m], t[m], t[m]);

  const p0: [number, number, number] = [...coords[0]];
  const pLast: [number, number, number] = [...coords[m]];
  const hFirst = (t[1] - t[0]) / 3;
  const hLast = (t[m] - t[m - 1]) / 3;
  const p1: [number, number, number] = [
    p0[0] + t0Vec[0] * hFirst,
    p0[1] + t0Vec[1] * hFirst,
    p0[2] + t0Vec[2] * hFirst,
  ];
  const pPenult: [number, number, number] = [
    pLast[0] - tmVec[0] * hLast,
    pLast[1] - tmVec[1] * hLast,
    pLast[2] - tmVec[2] * hLast,
  ];

  const interiorCount = m - 1;
  const sub = new Array<number>(interiorCount).fill(0);
  const diag = new Array<number>(interiorCount).fill(1);
  const sup = new Array<number>(interiorCount).fill(0);
  const rhs0 = new Array<number>(interiorCount).fill(0);
  const rhs1 = new Array<number>(interiorCount).fill(0);
  const rhs2 = new Array<number>(interiorCount).fill(0);

  for (let r = 0; r < interiorCount; r++) {
    const i = r + 1;
    const basis = evaluateBSplineBasisAtSpan(i + 3, t[i], 3, knotsU);
    const wPrev = basis[0];
    const wCurr = basis[1];
    const wNext = basis[2];

    diag[r] = wCurr;
    let x0 = coords[i][0];
    let x1 = coords[i][1];
    let x2 = coords[i][2];

    if (r === 0) {
      x0 -= wPrev * p1[0];
      x1 -= wPrev * p1[1];
      x2 -= wPrev * p1[2];
    } else {
      sub[r] = wPrev;
    }

    if (r === interiorCount - 1) {
      x0 -= wNext * pPenult[0];
      x1 -= wNext * pPenult[1];
      x2 -= wNext * pPenult[2];
    } else {
      sup[r] = wNext;
    }

    rhs0[r] = x0;
    rhs1[r] = x1;
    rhs2[r] = x2;
  }

  for (let r = 1; r < interiorCount; r++) {
    const factor = Math.abs(diag[r - 1]) > 1e-14 ? sub[r] / diag[r - 1] : 0;
    diag[r] -= factor * sup[r - 1];
    rhs0[r] -= factor * rhs0[r - 1];
    rhs1[r] -= factor * rhs1[r - 1];
    rhs2[r] -= factor * rhs2[r - 1];
  }

  const interior: Array<[number, number, number]> = new Array(interiorCount);
  const lastR = interiorCount - 1;
  const lastDen = Math.abs(diag[lastR]) > 1e-14 ? diag[lastR] : 1;
  interior[lastR] = [rhs0[lastR] / lastDen, rhs1[lastR] / lastDen, rhs2[lastR] / lastDen];
  for (let r = lastR - 1; r >= 0; r--) {
    const den = Math.abs(diag[r]) > 1e-14 ? diag[r] : 1;
    interior[r] = [
      (rhs0[r] - sup[r] * interior[r + 1][0]) / den,
      (rhs1[r] - sup[r] * interior[r + 1][1]) / den,
      (rhs2[r] - sup[r] * interior[r + 1][2]) / den,
    ];
  }

  return {
    poles: [p0, p1, ...interior, pPenult, pLast],
    knots: t,
    mults,
    degree: 3,
  };
}

/**
 * 3. 非均勻弦長參數化 Clamped Cubic C² 3D B-Spline 求解器
 */
export function solveClampedCubicBSpline3D(
  points: Vector3D[],
  startTangent?: Vector3D,
  endTangent?: Vector3D
): ClampedCubicBSpline3DData {
  const solved = solveClampedCubicBSplineGeneric(
    points.map((p) => [p.x, p.y, p.z]),
    startTangent ? [startTangent.x, startTangent.y, startTangent.z] : undefined,
    endTangent ? [endTangent.x, endTangent.y, endTangent.z] : undefined
  );
  return {
    poles: solved.poles.map((p) => ({ x: p[0], y: p[1], z: p[2] })),
    knots: solved.knots,
    mults: solved.mults,
    degree: 3,
  };
}

/**
 * 4. 2D 參數空間 Clamped Cubic C² B-Spline 求解器
 */
export function solveClampedCubicBSpline2D(
  uvPoints: Array<{ u: number; v: number }>,
  startTangent?: { du: number; dv: number },
  endTangent?: { du: number; dv: number }
): ClampedCubicBSpline2DData {
  const solved = solveClampedCubicBSplineGeneric(
    uvPoints.map((p) => [p.u, p.v, 0]),
    startTangent ? [startTangent.du, startTangent.dv, 0] : undefined,
    endTangent ? [endTangent.du, endTangent.dv, 0] : undefined
  );
  return {
    poles: solved.poles.map((p) => ({ u: p[0], v: p[1] })),
    knots: solved.knots,
    mults: solved.mults,
    degree: 3,
  };
}

export function buildBSplineWireFrom3DPoints(
  oc: OpenCascadeInstance,
  points: Vector3D[],
  scope: OCCTScope,
  startTangent?: Vector3D,
  endTangent?: Vector3D
): TopoDS_Wire {
  const maxPerSeg = 180;
  const internalScope = new OCCTScope();
  try {
    const mkWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());
    let startIdx = 0;
    while (startIdx < points.length - 1) {
      const endIdx = Math.min(points.length - 1, startIdx + maxPerSeg - 1);
      const slice = points.slice(startIdx, endIdx + 1);
      const segStartTan = startIdx === 0 ? startTangent : undefined;
      const segEndTan = endIdx === points.length - 1 ? endTangent : undefined;
      const spline = solveClampedCubicBSpline3D(slice, segStartTan, segEndTan);

      const ocPoles = internalScope.track(new oc.TColgp_Array1OfPnt_2(1, spline.poles.length));
      for (let i = 0; i < spline.poles.length; i++) {
        const pnt = internalScope.track(
          new oc.gp_Pnt_3(spline.poles[i].x, spline.poles[i].y, spline.poles[i].z)
        );
        ocPoles.SetValue(i + 1, pnt);
      }

      const ocKnots = internalScope.track(new oc.TColStd_Array1OfReal_2(1, spline.knots.length));
      for (let i = 0; i < spline.knots.length; i++) {
        ocKnots.SetValue(i + 1, spline.knots[i]);
      }

      const ocMults = internalScope.track(new oc.TColStd_Array1OfInteger_2(1, spline.mults.length));
      for (let i = 0; i < spline.mults.length; i++) {
        ocMults.SetValue(i + 1, spline.mults[i]);
      }

      const bspline = internalScope.trackTransient(
        new oc.Geom_BSplineCurve_1(ocPoles, ocKnots, ocMults, spline.degree, false)
      );
      const hCurve = internalScope.track(new oc.Handle_Geom_Curve_2(bspline));
      const mkEdge = internalScope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
      if (!mkEdge.IsDone()) {
        throw new Error('建立投影 B-Spline 邊線失敗。');
      }
      mkWire.Add_1(internalScope.track(mkEdge.Edge()));
      startIdx = endIdx;
    }

    if (!mkWire.IsDone()) {
      throw new Error('組裝投影 B-Spline 線框失敗。');
    }
    return scope.track(mkWire.Wire());
  } finally {
    internalScope.dispose();
  }
}
