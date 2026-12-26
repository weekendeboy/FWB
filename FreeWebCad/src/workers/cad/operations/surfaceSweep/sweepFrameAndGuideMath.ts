/**
 * 掃出曲面雙反射 RMF 標架數學、脊線排序與導引線求交
 * File: FreeWebCad/src/workers/cad/operations/surfaceSweep/sweepFrameAndGuideMath.ts
 */

import {
  TopoDS_Wire,
  TopoDS_Edge,
  gp_Trsf,
} from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import type { SweepTransitionMode } from '../../../../types/features';
import {
  addVec,
  crossVec,
  dotVec,
  normalizeVec,
  scaleVec,
  subVec,
} from '../../../../utils/sketchPlaneMath';
import { chooseOrthogonalVector } from '../../../../utils/datumPlanes';
import { OCCTScope } from '../../OCCTScope';
import type { OpenCascadeInstance } from '../../../../types/occ';

export * from './surfaceSweepTypes';
import {
  type SweepFrame,
  type SweepCurvatureCheckResult,
  type RMFSequenceResult,
  readEdgeGeomMeta,
  vecDist,
  rotateVecAroundAxis,
  applyTrsfScale,
} from './surfaceSweepTypes';

export function computeDoubleReflectionRMF(
  points: readonly Vector3D[],
  tangents: readonly Vector3D[],
  arcLengths: readonly number[],
  options?: {
    initialNormal?: Vector3D;
    isClosedG1?: boolean;
    curvatures?: readonly number[];
  }
): RMFSequenceResult {
  const n = points.length;
  if (n < 2 || tangents.length !== n || arcLengths.length !== n) {
    throw new Error('computeDoubleReflectionRMF: 點列、切線與弧長陣列長度必須相等且至少 2 站。');
  }

  const unitTans = tangents.map((t) => normalizeVec(t));
  const normals = new Array<Vector3D>(n);

  let r0: Vector3D;
  if (options?.initialNormal) {
    const raw = subVec(
      options.initialNormal,
      scaleVec(unitTans[0], dotVec(options.initialNormal, unitTans[0]))
    );
    const mag = Math.hypot(raw.x, raw.y, raw.z);
    r0 = mag > 1e-6 ? scaleVec(raw, 1 / mag) : normalizeVec(chooseOrthogonalVector(unitTans[0]));
  } else {
    r0 = normalizeVec(chooseOrthogonalVector(unitTans[0]));
  }
  normals[0] = r0;

  for (let i = 0; i < n - 1; i++) {
    const ti = unitTans[i];
    const tip1 = unitTans[i + 1];
    const ri = normals[i];

    const v1 = subVec(points[i + 1], points[i]);
    const c1 = dotVec(v1, v1);

    let rL: Vector3D;
    let tL: Vector3D;
    if (c1 < 1e-18) {
      rL = ri;
      tL = ti;
    } else {
      rL = subVec(ri, scaleVec(v1, (2 / c1) * dotVec(v1, ri)));
      tL = subVec(ti, scaleVec(v1, (2 / c1) * dotVec(v1, ti)));
    }

    const v2 = subVec(tip1, tL);
    const c2 = dotVec(v2, v2);
    const rRaw = c2 < 1e-18 ? rL : subVec(rL, scaleVec(v2, (2 / c2) * dotVec(v2, rL)));

    const proj = subVec(rRaw, scaleVec(tip1, dotVec(rRaw, tip1)));
    const pMag = Math.hypot(proj.x, proj.y, proj.z);
    normals[i + 1] =
      pMag > 1e-12 ? scaleVec(proj, 1 / pMag) : normalizeVec(chooseOrthogonalVector(tip1));
  }

  const totalLen = Math.max(1e-9, arcLengths[n - 1] - arcLengths[0]);
  let holonomyAngleRad = 0;
  let compensatedClosed = false;

  if (options?.isClosedG1) {
    const tEnd = unitTans[n - 1];
    const rEnd = normals[n - 1];
    const rStartProj = normalizeVec(subVec(normals[0], scaleVec(tEnd, dotVec(normals[0], tEnd))));
    const cosPhi = Math.max(-1, Math.min(1, dotVec(rEnd, rStartProj)));
    const sinPhi = dotVec(crossVec(rEnd, rStartProj), tEnd);
    const fixAngle = Math.atan2(sinPhi, cosPhi);
    holonomyAngleRad = -fixAngle;

    for (let i = 0; i < n; i++) {
      const s = (arcLengths[i] - arcLengths[0]) / totalLen;
      const rot = rotateVecAroundAxis(normals[i], unitTans[i], fixAngle * s);
      normals[i] = normalizeVec(subVec(rot, scaleVec(unitTans[i], dotVec(rot, unitTans[i]))));
    }
    normals[n - 1] = { ...normals[0] };
    compensatedClosed = true;
  }

  const frames: SweepFrame[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const t = unitTans[i];
    const r = normals[i];
    const b = normalizeVec(crossVec(t, r));
    frames[i] = {
      s: (arcLengths[i] - arcLengths[0]) / totalLen,
      arcLength: arcLengths[i],
      u: i / (n - 1),
      origin: points[i],
      tangent: t,
      normal: r,
      binormal: b,
      curvature: options?.curvatures ? (options.curvatures[i] ?? 0) : 0,
    };
  }

  return {
    frames,
    holonomyAngleRad,
    compensatedClosed,
  };
}

/**
 * 4. 將 3×3 正交旋轉矩陣 R = [dstX, dstY, dstZ] · [srcX, srcY, srcZ]^T 穩健分解為軸角 (axis, angleRad)
 */
export function decomposeRotationMatrixToAxisAngle(
  srcFrame: { x: Vector3D; y: Vector3D; z: Vector3D },
  dstFrame: { x: Vector3D; y: Vector3D; z: Vector3D }
): { axis: Vector3D; angleRad: number } {
  // R_ij = dstX_i*srcX_j + dstY_i*srcY_j + dstZ_i*srcZ_j
  const r00 = dstFrame.x.x * srcFrame.x.x + dstFrame.y.x * srcFrame.y.x + dstFrame.z.x * srcFrame.z.x;
  const r01 = dstFrame.x.x * srcFrame.x.y + dstFrame.y.x * srcFrame.y.y + dstFrame.z.x * srcFrame.z.y;
  const r02 = dstFrame.x.x * srcFrame.x.z + dstFrame.y.x * srcFrame.y.z + dstFrame.z.x * srcFrame.z.z;

  const r10 = dstFrame.x.y * srcFrame.x.x + dstFrame.y.y * srcFrame.y.x + dstFrame.z.y * srcFrame.z.x;
  const r11 = dstFrame.x.y * srcFrame.x.y + dstFrame.y.y * srcFrame.y.y + dstFrame.z.y * srcFrame.z.y;
  const r12 = dstFrame.x.y * srcFrame.x.z + dstFrame.y.y * srcFrame.y.z + dstFrame.z.y * srcFrame.z.z;

  const r20 = dstFrame.x.z * srcFrame.x.x + dstFrame.y.z * srcFrame.y.x + dstFrame.z.z * srcFrame.z.x;
  const r21 = dstFrame.x.z * srcFrame.x.y + dstFrame.y.z * srcFrame.y.y + dstFrame.z.z * srcFrame.z.y;
  const r22 = dstFrame.x.z * srcFrame.x.z + dstFrame.y.z * srcFrame.y.z + dstFrame.z.z * srcFrame.z.z;

  const trace = r00 + r11 + r22;
  const cosTheta = Math.max(-1, Math.min(1, 0.5 * (trace - 1)));
  const angleRad = Math.acos(cosTheta);

  if (angleRad < 1e-10) {
    return { axis: { x: 0, y: 0, z: 1 }, angleRad: 0 };
  }

  if (Math.PI - angleRad < 1e-4) {
    // θ ≈ π 奇異處理：由 (R + I) / 2 最大對角元求取穩定單位旋轉軸
    const xx = 0.5 * (r00 + 1);
    const yy = 0.5 * (r11 + 1);
    const zz = 0.5 * (r22 + 1);
    const xy = 0.25 * (r01 + r10);
    const xz = 0.25 * (r02 + r20);
    const yz = 0.25 * (r12 + r21);

    if (xx >= yy && xx >= zz) {
      const x = Math.sqrt(Math.max(0, xx));
      const invX = x > 1e-9 ? 1 / x : 0;
      return {
        axis: normalizeVec({ x, y: xy * invX, z: xz * invX }),
        angleRad: Math.PI,
      };
    }
    if (yy >= xx && yy >= zz) {
      const y = Math.sqrt(Math.max(0, yy));
      const invY = y > 1e-9 ? 1 / y : 0;
      return {
        axis: normalizeVec({ x: xy * invY, y, z: yz * invY }),
        angleRad: Math.PI,
      };
    }
    const z = Math.sqrt(Math.max(0, zz));
    const invZ = z > 1e-9 ? 1 / z : 0;
    return {
      axis: normalizeVec({ x: xz * invZ, y: yz * invZ, z }),
      angleRad: Math.PI,
    };
  }

  const rawAxis = {
    x: r21 - r12,
    y: r02 - r20,
    z: r10 - r01,
  };
  const mag = Math.hypot(rawAxis.x, rawAxis.y, rawAxis.z);
  if (mag < 1e-12) {
    return { axis: { x: 0, y: 0, z: 1 }, angleRad: 0 };
  }
  return {
    axis: scaleVec(rawAxis, 1 / mag),
    angleRad,
  };
}

/**
 * 5. 四步剛體鏈建構 gp_Trsf_1：T_total = T_toTarget · T_twist · T_scale · T_rot · T_toOrigin
 */
export function buildFrameAlignmentTrsf(
  oc: OpenCascadeInstance,
  srcFrame: SweepFrame,
  dstFrame: SweepFrame,
  options: {
    scaleFactor?: number;
    twistAngleRad?: number;
  },
  scope: OCCTScope
): gp_Trsf {
  const scaleFactor = options.scaleFactor ?? 1.0;
  const twistAngleRad = options.twistAngleRad ?? 0;

  const { axis, angleRad } = decomposeRotationMatrixToAxisAngle(
    { x: srcFrame.normal, y: srcFrame.binormal, z: srcFrame.tangent },
    { x: dstFrame.normal, y: dstFrame.binormal, z: dstFrame.tangent }
  );

  const total = scope.track(new oc.gp_Trsf_1());
  const origin0 = scope.track(new oc.gp_Pnt_3(0, 0, 0));

  const rightMul = (stepTrsf: gp_Trsf) => {
    if (typeof total.Multiply === 'function') {
      total.Multiply(stepTrsf);
    } else if (typeof total.PreMultiply === 'function') {
      // fallback: 不太會觸發，僅作安全防衛
      total.PreMultiply(stepTrsf);
    }
  };

  // T_toTarget
  if (Math.hypot(dstFrame.origin.x, dstFrame.origin.y, dstFrame.origin.z) > 1e-12) {
    const vDst = scope.track(
      new oc.gp_Vec_4(dstFrame.origin.x, dstFrame.origin.y, dstFrame.origin.z)
    );
    const tDst = scope.track(new oc.gp_Trsf_1());
    tDst.SetTranslation_1(vDst);
    rightMul(tDst);
  }

  // T_twist (around dstFrame.tangent at origin0)
  if (Math.abs(twistAngleRad) > 1e-10) {
    const tDir = scope.track(
      new oc.gp_Dir_4(dstFrame.tangent.x, dstFrame.tangent.y, dstFrame.tangent.z)
    );
    const axTwist = scope.track(new oc.gp_Ax1_2(origin0, tDir));
    const tTwist = scope.track(new oc.gp_Trsf_1());
    tTwist.SetRotation_1(axTwist, twistAngleRad);
    rightMul(tTwist);
  }

  // T_scale
  if (Math.abs(scaleFactor - 1.0) > 1e-8) {
    const tScale = scope.track(new oc.gp_Trsf_1());
    applyTrsfScale(oc, tScale, { x: 0, y: 0, z: 0 }, scaleFactor, scope);
    rightMul(tScale);
  }

  // T_rot
  if (Math.abs(angleRad) > 1e-10) {
    const rDir = scope.track(new oc.gp_Dir_4(axis.x, axis.y, axis.z));
    const axRot = scope.track(new oc.gp_Ax1_2(origin0, rDir));
    const tRot = scope.track(new oc.gp_Trsf_1());
    tRot.SetRotation_1(axRot, angleRad);
    rightMul(tRot);
  }

  // T_toOrigin
  if (Math.hypot(srcFrame.origin.x, srcFrame.origin.y, srcFrame.origin.z) > 1e-12) {
    const vSrc = scope.track(
      new oc.gp_Vec_4(-srcFrame.origin.x, -srcFrame.origin.y, -srcFrame.origin.z)
    );
    const tSrc = scope.track(new oc.gp_Trsf_1());
    tSrc.SetTranslation_1(vSrc);
    rightMul(tSrc);
  }

  return total;
}

export interface GuidePlaneIntersectionOptions {
  /** 限制於導引線歸一化弧長區間 [tMin, tMax] ∈ [0, 1] 內求交，避免多解跨段抓到遠端飛點 */
  normalizedRange?: readonly [number, number];
  /** 預期參考點（例如單調弧長對應點），用於多解時優先選取最鄰近合理交點 */
  expectedPoint?: Vector3D;
  /** 最低曲線切向與平面法向夾角餘弦門檻 |T·N|，過濾幾乎相切之病態滑移交點 */
  minNormalAlignment?: number;
}

/**
 * 6. 導引線與脊線站點法平面 π_i: (X - P_i) · T_i = 0 之保底牛頓－二分混合求交器
 */
export function intersectGuideCurveWithNormalPlane(
  oc: OpenCascadeInstance,
  guideWire: TopoDS_Wire,
  planeOrigin: Vector3D,
  planeNormal: Vector3D,
  scope: OCCTScope,
  options?: GuidePlaneIntersectionOptions
): { point: Vector3D; distanceToOrigin: number; converged: boolean } {
  const n = normalizeVec(planeNormal);
  const edges: TopoDS_Edge[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      guideWire,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    edges.push(scope.track(oc.TopoDS.Edge_1(cur)));
    exp.Next();
  }

  if (edges.length === 0) {
    throw new Error('intersectGuideCurveWithNormalPlane: 引導線不包含任何拓撲邊線。');
  }

  // 建立待搜尋邊段清單；若指定 normalizedRange，先依端點連續串接計算各邊弧長區間並裁剪參數範圍
  interface EdgeSearchSegment {
    edge: TopoDS_Edge;
    uStart: number;
    uEnd: number;
  }
  const searchSegments: EdgeSearchSegment[] = [];

  if (options?.normalizedRange) {
    const rawRange = options.normalizedRange;
    const tMin = Math.max(0, Math.min(rawRange[0], rawRange[1]));
    const tMax = Math.min(1, Math.max(rawRange[0], rawRange[1]));

    const rawChain: Array<{
      edge: TopoDS_Edge;
      start: Vector3D;
      end: Vector3D;
      u0: number;
      u1: number;
      length: number;
      reversed: boolean;
    }> = [];

    const revEnum =
      typeof oc.TopAbs_Orientation?.TopAbs_REVERSED === 'number'
        ? oc.TopAbs_Orientation.TopAbs_REVERSED
        : (oc.TopAbs_Orientation?.TopAbs_REVERSED as unknown as { value?: number })?.value ?? -1;

    for (const e of edges) {
      const gp = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(e, gp, false, false);
      const len = Math.abs(gp.Mass());
      if (len < 1e-7) continue;
      const ad = scope.track(new oc.BRepAdaptor_Curve_2(e));
      const u0 = ad.FirstParameter();
      const u1 = ad.LastParameter();
      const p0g = scope.track(ad.Value(u0));
      const p1g = scope.track(ad.Value(u1));
      const p0: Vector3D = { x: p0g.X(), y: p0g.Y(), z: p0g.Z() };
      const p1: Vector3D = { x: p1g.X(), y: p1g.Y(), z: p1g.Z() };
      let rev = false;
      if (typeof e.Orientation_1 === 'function') {
        const ori = e.Orientation_1() as unknown as number | { value?: number };
        const oriVal = typeof ori === 'number' ? ori : ori?.value ?? -2;
        rev = oriVal === revEnum;
      }
      rawChain.push({
        edge: e,
        start: rev ? p1 : p0,
        end: rev ? p0 : p1,
        u0,
        u1,
        length: len,
        reversed: rev,
      });
    }

    const ordered = rawChain.length > 0 ? [rawChain[0]] : [];
    const used = new Array<boolean>(rawChain.length).fill(false);
    if (rawChain.length > 0) used[0] = true;
    let tail = ordered.length > 0 ? ordered[0].end : { x: 0, y: 0, z: 0 };
    for (let step = 1; step < rawChain.length; step++) {
      let bestIdx = -1;
      let bestDist = Infinity;
      let flip = false;
      for (let j = 0; j < rawChain.length; j++) {
        if (used[j]) continue;
        const dS = vecDist(tail, rawChain[j].start);
        const dE = vecDist(tail, rawChain[j].end);
        if (dS < bestDist) {
          bestDist = dS;
          bestIdx = j;
          flip = false;
        }
        if (dE < bestDist) {
          bestDist = dE;
          bestIdx = j;
          flip = true;
        }
      }
      if (bestIdx === -1) break;
      used[bestIdx] = true;
      const item = rawChain[bestIdx];
      const nextItem = flip
        ? { ...item, start: item.end, end: item.start, reversed: !item.reversed }
        : item;
      ordered.push(nextItem);
      tail = nextItem.end;
    }

    const totalLen = Math.max(
      1e-9,
      ordered.reduce((acc, seg) => acc + seg.length, 0)
    );
    let accLen = 0;
    for (const seg of ordered) {
      const s0 = accLen / totalLen;
      const s1 = (accLen + seg.length) / totalLen;
      accLen += seg.length;
      if (s1 < tMin - 1e-6 || s0 > tMax + 1e-6) continue;
      const fLo = Math.max(0, Math.min(1, (tMin - s0) / Math.max(1e-9, s1 - s0)));
      const fHi = Math.max(0, Math.min(1, (tMax - s0) / Math.max(1e-9, s1 - s0)));
      const uA = seg.reversed
        ? seg.u1 - (seg.u1 - seg.u0) * fLo
        : seg.u0 + (seg.u1 - seg.u0) * fLo;
      const uB = seg.reversed
        ? seg.u1 - (seg.u1 - seg.u0) * fHi
        : seg.u0 + (seg.u1 - seg.u0) * fHi;
      const uStart = Math.min(uA, uB);
      const uEnd = Math.max(uA, uB);
      if (uEnd - uStart > 1e-12) {
        searchSegments.push({ edge: seg.edge, uStart, uEnd });
      }
    }
  } else {
    for (const edge of edges) {
      const ad = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      searchSegments.push({ edge, uStart: ad.FirstParameter(), uEnd: ad.LastParameter() });
    }
  }

  let bestConverged: { point: Vector3D; distOrigin: number; rankDist: number } | null = null;
  let bestFallback: { point: Vector3D; absG: number; dist: number } | null = null;
  const refPt = options?.expectedPoint ?? planeOrigin;
  const minAlign = options?.minNormalAlignment ?? 0;

  const evalG = (ad: ReturnType<OpenCascadeInstance['BRepAdaptor_Curve_2']['prototype']['constructor']> | InstanceType<OpenCascadeInstance['BRepAdaptor_Curve_2']>, u: number) => {
    const gp = scope.track(new oc.gp_Pnt_1());
    const gv = scope.track(new oc.gp_Vec_1());
    let pt: Vector3D;
    let derivVec: Vector3D;
    if (typeof ad.D1 === 'function') {
      ad.D1(u, gp, gv);
      pt = { x: gp.X(), y: gp.Y(), z: gp.Z() };
      derivVec = { x: gv.X(), y: gv.Y(), z: gv.Z() };
    } else {
      const vp = scope.track(ad.Value(u));
      pt = { x: vp.X(), y: vp.Y(), z: vp.Z() };
      const u0 = ad.FirstParameter();
      const u1 = ad.LastParameter();
      const du = Math.max(1e-7, (u1 - u0) * 1e-4);
      const uP = Math.min(u1, u + du);
      const uM = Math.max(u0, u - du);
      const vp1 = scope.track(ad.Value(uP));
      const vp0 = scope.track(ad.Value(uM));
      const inv = 1 / Math.max(1e-9, uP - uM);
      derivVec = {
        x: (vp1.X() - vp0.X()) * inv,
        y: (vp1.Y() - vp0.Y()) * inv,
        z: (vp1.Z() - vp0.Z()) * inv,
      };
    }
    const g = dotVec(subVec(pt, planeOrigin), n);
    const gpPrime = dotVec(derivVec, n);
    const derivLen = Math.hypot(derivVec.x, derivVec.y, derivVec.z);
    const normalAlign = derivLen > 1e-9 ? Math.abs(gpPrime) / derivLen : 1;
    return { pt, g, gpPrime, normalAlign };
  };

  for (const seg of searchSegments) {
    const ad = scope.track(new oc.BRepAdaptor_Curve_2(seg.edge));
    const u0 = seg.uStart;
    const u1 = seg.uEnd;
    const steps = 64;

    let prevU = u0;
    let prevEv = evalG(ad, prevU);
    if (!bestFallback || Math.abs(prevEv.g) < bestFallback.absG) {
      bestFallback = {
        point: prevEv.pt,
        absG: Math.abs(prevEv.g),
        dist: vecDist(prevEv.pt, planeOrigin),
      };
    }

    for (let i = 1; i <= steps; i++) {
      const curU = u0 + ((u1 - u0) * i) / steps;
      const curEv = evalG(ad, curU);

      if (!bestFallback || Math.abs(curEv.g) < bestFallback.absG) {
        bestFallback = {
          point: curEv.pt,
          absG: Math.abs(curEv.g),
          dist: vecDist(curEv.pt, planeOrigin),
        };
      }

      if (prevEv.g * curEv.g <= 0) {
        let a = prevU;
        let fa = prevEv.g;
        let b = curU;
        let u = Math.abs(fa) < Math.abs(curEv.g) ? a : b;
        let ev = Math.abs(fa) < Math.abs(curEv.g) ? prevEv : curEv;

        for (let iter = 0; iter < 40; iter++) {
          if (Math.abs(ev.g) < 1e-8) break;
          if (fa * ev.g <= 0) {
            b = u;
          } else {
            a = u;
            fa = ev.g;
          }

          let nextU = 0.5 * (a + b);
          if (Math.abs(ev.gpPrime) > 1e-10) {
            const newtonU = u - ev.g / ev.gpPrime;
            if (newtonU > a && newtonU < b) {
              nextU = newtonU;
            }
          }
          if (Math.abs(nextU - u) < 1e-13 && Math.abs(b - a) < 1e-12) {
            u = nextU;
            ev = evalG(ad, u);
            break;
          }
          u = nextU;
          ev = evalG(ad, u);
        }

        if (Math.abs(ev.g) < 1e-7 && ev.normalAlign >= minAlign) {
          const dOrigin = vecDist(ev.pt, planeOrigin);
          const rankDist = vecDist(ev.pt, refPt);
          if (!bestConverged || rankDist < bestConverged.rankDist) {
            bestConverged = { point: ev.pt, distOrigin: dOrigin, rankDist };
          }
        }
      }

      prevU = curU;
      prevEv = curEv;
    }
  }

  if (bestConverged) {
    return {
      point: bestConverged.point,
      distanceToOrigin: bestConverged.distOrigin,
      converged: true,
    };
  }

  const fb = bestFallback ?? { point: planeOrigin, absG: Infinity, dist: 0 };
  return {
    point: fb.point,
    distanceToOrigin: fb.dist,
    converged: false,
  };
}

export type SweepCurvatureFailureReason =
  | 'CURVATURE_FOLD'
  | 'CORNER_MITER_FOLD'
  | 'CORNER_REVERSAL';

export type SweepFrameTransportMode =
  | 'STANDARD'
  | 'FRENET'
  | 'FIXED'
  | 'BINORMAL'
  | 'AUXILIARY_SPINE'
  | 'RMF_CUSTOM'
  | 'SURFACE_SUPPORT'
  | 'DISCRETE';

/** 首個超限風險區結構化診斷資訊 */
export interface SweepOffendingZone {
  status: 'FAILED';
  reason: SweepCurvatureFailureReason;
  stationIndex: number;
  /** 歸一化弧長參數 t ∈ [0, 1] */
  pathParameter: number;
  arcLength: number;
  position: Vector3D;
  curvature: number;
  /** 局部最小曲率半徑 1/κ（尖角斜接時為等價最小轉彎半徑） */
  radiusOfCurvature: number;
  /** 內彎方向最大截面偏移 d_in (mm) */
  inwardOffset: number;
  /** 局部風險指標 J = 1 - κ · d_in */
  jacobian: number;
  cornerAngleRad?: number;
  cornerIndex?: number;
  adjacentMinLength?: number;
}

/** 脊線尖角或 G0/G1 不連續轉折處幾何資訊 */
export interface SweepCornerContinuityInfo {
  cornerIndex: number;
  stationIndex: number;
  pathParameter: number;
  arcLength: number;
  position: Vector3D;
  outTangent: Vector3D;
  inTangent: Vector3D;
  turnAngleRad: number;
  continuity: 'G0' | 'G1';
  adjacentMinLength: number;
  cornerFilletRadius?: number;
}

/** 逐站點曲率與尖角轉接預檢選項 */
export interface SweepCurvatureCheckOptions {
  /** 各站點實際變形後（含姿態、扭轉、縮放、導引曲線變形）的世界座標截面點列 */
  stationProfilePoints?: ReadonlyArray<readonly Vector3D[]>;
  /** 各站點等向縮放倍率（長度對應 frames.length） */
  stationScales?: readonly number[];
  /** 各站點扭轉角（弧度，長度對應 frames.length） */
  stationTwistAnglesRad?: readonly number[];
  /** 沿程縮放倍率函式（未提供 stationProfilePoints / stationScales 時呼叫） */
  scaleFactorAt?: (s: number, stationIndex: number, frame: SweepFrame) => number;
  /** 沿程扭轉角函式（弧度；未提供 stationProfilePoints / stationTwistAnglesRad 時呼叫） */
  twistAngleRadAt?: (s: number, stationIndex: number, frame: SweepFrame) => number;
  /** 掃掠姿態模式（FIXED 保持截面姿態不隨切向旋轉；其餘依當地框架傳輸） */
  orientationMode?: SweepFrameTransportMode;
  /** BINORMAL 模式指定之固定副法線參考向量 */
  binormalVector?: Vector3D;
  /** 局部風險值門檻 J <= threshold 即攔截（預設 0.05） */
  jacobianThreshold?: number;
  /** 脊線尖角與 G0/G1 不連續轉折處資訊 */
  corners?: readonly SweepCornerContinuityInfo[];
  /** 轉角過渡模式（TRANSFORMED / RIGHT_CORNER / ROUND_CORNER） */
  transitionMode?: SweepTransitionMode;
  /** ROUND_CORNER 明確指定之圓角半徑 (mm) */
  cornerFilletRadius?: number;
}

/** 擴充版逐站點曲率預檢報告（相容既有 SweepCurvatureCheckResult） */
export interface SweepCurvatureCheckResultExtended extends SweepCurvatureCheckResult {
  status: 'PASSED' | 'FAILED';
  reason?: SweepCurvatureFailureReason;
  pathParameter?: number;
  arcLength?: number;
  position?: Vector3D;
  cornerAngleRad?: number;
  effectiveCornerRadius?: number;
  stationSamplesChecked?: number;
  firstOffendingZone?: SweepOffendingZone;
}

/** 結構化曲率／尖角自交攔截錯誤（供實體與開放曲面共用） */
export class SweepCurvatureSafetyError extends Error {
  readonly status = 'FAILED' as const;
  readonly diagnostics: SweepCurvatureCheckResultExtended;

  constructor(diagnostics: SweepCurvatureCheckResultExtended) {
    super(
      diagnostics.message ??
        `掃掠內凹曲率或尖角轉接預檢失敗 [FAILED]（station=${diagnostics.offendingStationIndex}, J=${diagnostics.minJacobianRatio.toFixed(3)} ≤ 0.05）。`
    );
    this.name = 'SweepCurvatureSafetyError';
    this.diagnostics = diagnostics;
  }
}

/**
 * 依據掃掠姿態模式、局部標架、縮放倍率與扭轉角，將 baseFrame 截面點變換至目標站點之世界座標
 */
export function transformProfilePointsToStation(
  profilePointsInBaseFrame: readonly Vector3D[],
  baseFrame: SweepFrame,
  targetFrame: SweepFrame,
  options?: {
    scaleFactor?: number;
    twistAngleRad?: number;
    orientationMode?: SweepFrameTransportMode;
    binormalVector?: Vector3D;
    frenetPrincipalNormal?: Vector3D | null;
  }
): Vector3D[] {
  const scaleFactor = options?.scaleFactor ?? 1.0;
  const twistAngleRad = options?.twistAngleRad ?? 0.0;
  const mode = options?.orientationMode ?? 'STANDARD';

  if (mode === 'FIXED') {
    return profilePointsInBaseFrame.map((pt) => {
      const scaledRel = scaleVec(subVec(pt, baseFrame.origin), scaleFactor);
      const twisted =
        Math.abs(twistAngleRad) > 1e-10
          ? rotateVecAroundAxis(scaledRel, baseFrame.tangent, twistAngleRad)
          : scaledRel;
      return addVec(targetFrame.origin, twisted);
    });
  }

  let dstN = targetFrame.normal;
  let dstB = targetFrame.binormal;
  const dstT = targetFrame.tangent;

  if (mode === 'BINORMAL' && options?.binormalVector) {
    const rawB = options.binormalVector;
    const bProj = subVec(rawB, scaleVec(dstT, dotVec(rawB, dstT)));
    const bMag = Math.hypot(bProj.x, bProj.y, bProj.z);
    if (bMag > 1e-6) {
      dstB = scaleVec(bProj, 1 / bMag);
      dstN = normalizeVec(crossVec(dstB, dstT));
    }
  } else if (mode === 'FRENET' && options?.frenetPrincipalNormal) {
    const fn = options.frenetPrincipalNormal;
    const nProj = subVec(fn, scaleVec(dstT, dotVec(fn, dstT)));
    const nMag = Math.hypot(nProj.x, nProj.y, nProj.z);
    if (nMag > 1e-6) {
      dstN = scaleVec(nProj, 1 / nMag);
      dstB = normalizeVec(crossVec(dstT, dstN));
    }
  }

  const cosT = Math.cos(twistAngleRad);
  const sinT = Math.sin(twistAngleRad);

  return profilePointsInBaseFrame.map((pt) => {
    const rel = subVec(pt, baseFrame.origin);
    const uN = dotVec(rel, baseFrame.normal) * scaleFactor;
    const uB = dotVec(rel, baseFrame.binormal) * scaleFactor;
    const uT = dotVec(rel, baseFrame.tangent) * scaleFactor;

    const rN = uN * cosT - uB * sinT;
    const rB = uN * sinT + uB * cosT;

    return addVec(
      targetFrame.origin,
      addVec(scaleVec(dstN, rN), addVec(scaleVec(dstB, rB), scaleVec(dstT, uT)))
    );
  });
}

/**
 * 依據輪廓點列與平面法向，選取與截面實際位置對齊之脊線基準站點框架
 * （支援開放脊線起點、反序終點，以及封閉環形路徑任一角度起始點）
 */
export function selectClosestSpineBaseFrame(
  frames: readonly SweepFrame[],
  profilePoints: readonly Vector3D[],
  profilePlaneOrigin?: Vector3D,
  profilePlaneNormal?: Vector3D
): SweepFrame {
  if (frames.length === 0) {
    throw new Error('selectClosestSpineBaseFrame: 脊線框架不可為空。');
  }
  if (profilePoints.length === 0) {
    return frames[0];
  }

  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const pt of profilePoints) {
    cx += pt.x;
    cy += pt.y;
    cz += pt.z;
  }
  const invN = 1 / profilePoints.length;
  const centroid: Vector3D = { x: cx * invN, y: cy * invN, z: cz * invN };

  let maxRad = 0;
  let profLen = 0;
  for (let i = 0; i < profilePoints.length; i++) {
    const dC = vecDist(profilePoints[i], centroid);
    if (dC > maxRad) maxRad = dC;
    if (i + 1 < profilePoints.length) {
      profLen += vecDist(profilePoints[i + 1], profilePoints[i]);
    }
  }

  const nearTol = Math.max(1e-2, 0.05 * Math.max(profLen, maxRad * 2));
  const unitNormal = profilePlaneNormal ? normalizeVec(profilePlaneNormal) : null;
  const planeRefOrigin = profilePlaneOrigin ?? centroid;

  const isFrameMatchingProfile = (f: SweepFrame): boolean => {
    const aligned = unitNormal ? Math.abs(dotVec(unitNormal, f.tangent)) > 0.5 : true;
    if (!aligned) return false;

    for (const pt of profilePoints) {
      if (vecDist(pt, f.origin) <= nearTol) return true;
    }
    const distToPlane = unitNormal
      ? Math.abs(dotVec(subVec(f.origin, planeRefOrigin), unitNormal))
      : 0;
    const distToCentroid = vecDist(f.origin, centroid);
    return distToPlane <= nearTol && distToCentroid <= maxRad + nearTol;
  };

  if (isFrameMatchingProfile(frames[0])) {
    return frames[0];
  }
  const lastFrame = frames[frames.length - 1];
  if (frames.length > 1 && isFrameMatchingProfile(lastFrame)) {
    return lastFrame;
  }

  let bestFrame = frames[0];
  let bestScore = Infinity;
  for (const f of frames) {
    const distC = vecDist(f.origin, centroid);
    const alignedPenalty =
      unitNormal && Math.abs(dotVec(unitNormal, f.tangent)) <= 0.5 ? 1e6 : 0;
    const planePenalty = unitNormal
      ? Math.abs(dotVec(subVec(f.origin, planeRefOrigin), unitNormal)) * 2
      : 0;
    const score = distC + planePenalty + alignedPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestFrame = f;
    }
  }
  return bestFrame;
}

/**
 * 從已排序的脊線邊線列抽取 G0/G1 不連續轉折與尖角資訊，供共用曲率與斜接反摺預檢使用
 */
export function extractSpineCornersContinuityInfo(
  oc: OpenCascadeInstance,
  orderedEdges: readonly TopoDS_Edge[],
  frames: readonly SweepFrame[],
  isClosed: boolean,
  cornerFilletRadius: number | undefined,
  scope: OCCTScope
): SweepCornerContinuityInfo[] {
  if (orderedEdges.length < 2 || frames.length < 2) {
    return [];
  }

  const metas = orderedEdges
    .map((edge) => readEdgeGeomMeta(oc, edge, scope))
    .filter((m): m is NonNullable<typeof m> => m !== null);

  if (metas.length < 2) {
    return [];
  }

  const totalLen = Math.max(
    1e-9,
    metas.reduce((acc, m) => acc + m.length, 0)
  );
  const sharpAngleThreshRad = (2 * Math.PI) / 180;
  const corners: SweepCornerContinuityInfo[] = [];

  const findNearestStationIndex = (targetArc: number): number => {
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < frames.length; i++) {
      const diff = Math.abs(frames[i].arcLength - targetArc);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  let accLen = 0;
  const pairCount = isClosed ? metas.length : metas.length - 1;
  for (let i = 0; i < pairCount; i++) {
    const a = metas[i];
    const b = metas[(i + 1) % metas.length];
    accLen += a.length;

    const d = Math.max(-1, Math.min(1, dotVec(a.endTan, b.startTan)));
    const turnAngleRad = Math.acos(d);
    if (turnAngleRad <= sharpAngleThreshRad) {
      continue;
    }

    const arcPos = i === metas.length - 1 && isClosed ? 0 : accLen;
    const pathParam = i === metas.length - 1 && isClosed ? 0 : Math.min(1, arcPos / totalLen);
    const stationIndex = findNearestStationIndex(arcPos);
    const adjacentMinLength = Math.min(a.length, b.length);

    corners.push({
      cornerIndex: i,
      stationIndex,
      pathParameter: pathParam,
      arcLength: arcPos,
      position: { ...a.end },
      outTangent: a.endTan,
      inTangent: b.startTan,
      turnAngleRad,
      continuity: 'G0',
      adjacentMinLength,
      ...(cornerFilletRadius !== undefined ? { cornerFilletRadius } : {}),
    });
  }

  return corners;
}

/**
 * 7. 雙引導線非等向單軸拉寬（2-Rail Anisotropic Section Rebuild）
 */