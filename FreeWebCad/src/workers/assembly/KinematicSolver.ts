/**
 * 純 TypeScript 混合式 6-DOF 剛體結合求解器 (KinematicSolver)
 * File: FreeWebCad/src/workers/assembly/KinematicSolver.ts
 *
 * Phase 4B 完整管線：
 * 1. 連通分量拆解 (Union-Find，含三剛體 SYMMETRIC 連通)
 * 2. 無環 LOCK 鏈解析快解 (零迭代)
 * 3. 剛體叢集約簡 (RCR)：將相容 LOCK 剛體團摺疊為超級節點
 * 4. Active-Set 外迴圈 (LIMIT_DISTANCE / LIMIT_ANGLE / WIDTH FREE 單雙邊拉格朗日乘數釋放)
 * 5. 雙重無因次化 R^3 x SO(3) 切空間尺度不變 LM + Soft-Target 子步內插/阻尼/硬約束拋光
 * 6. 四階段 SVD 左零空間衝突見證 + 列主元 QR 冗餘診斷 (拖曳模式跳過以達 60 FPS)
 */

import type {
  AssemblyDofReport,
  AssemblyMate,
  AssemblyPoseUpdate,
  AssemblySolveOverallStatus,
  AssemblySolveRequest,
  AssemblySolveResponse,
  InstanceDofReport,
  MateSolveStatus,
} from '../../types/assembly';
import type { Vector3D } from '../../types/math';
import {
  applyPoseStep,
  evaluateMateResidualAndJacobian,
  preAlignMateHemisphere,
  type BodyPoseState,
} from './mateResiduals';
import {
  evaluateAdvancedMate,
  isAdvancedMateType,
  type LimitBoundState,
} from './advancedMateResiduals';
import { findConnectedComponents, trySolveAcyclicLockFastPath } from './analyticalFastPath';
import { buildRigidClusters, expandClusterPoses } from './rigidClusterReduction';
import {
  columnPivotedQR,
  computeConditionNumberFromJTJ,
  computeFullSVD,
  fromVec3,
  logSO3,
  mat3ToQuat,
  mat3Transpose,
  poseToMatrix4x4,
  quatToMat3,
  solveSymmetricWithFallback,
  toVec3,
  vec3Norm,
  mat3Mul,
  type Mat3,
  type Vec3,
} from './so3Math';

interface ActiveLimitMeta {
  mateId: string;
  rowIndex: number;
  bound: LimitBoundState;
}

interface LimitSnapshot {
  mateId: string;
  measure: number;
  min: number;
  max: number;
}

interface AssembledSystem {
  m: number;
  n: number;
  r: Float64Array;
  J: Float64Array;
  rowToMateId: string[];
  mateRowRanges: Array<{ mateId: string; start: number; count: number }>;
  activeLimits: ActiveLimitMeta[];
  limitSnapshots: LimitSnapshot[];
  phaseUpdates: Record<string, number>;
}

function estimateCharacteristicLength(bodyMap: Map<string, BodyPoseState>): number {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const body of bodyMap.values()) {
    const [x, y, z] = body.p;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return 100;
  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  return Math.max(diag, 100);
}

interface DampingAnchor {
  freeIds: string[];
  poses: Array<{ p: Vec3; R: Mat3 }>;
  weight: number;
}

function assembleSystem(
  mates: AssemblyMate[],
  bodyMap: Map<string, BodyPoseState>,
  numFreeBodies: number,
  Lc: number,
  activeBounds: Map<string, LimitBoundState>,
  phaseState?: Record<string, number>,
  softTarget?: AssemblySolveRequest['softTarget'],
  dampingAnchor?: DampingAnchor
): AssembledSystem {
  const rList: number[] = [];
  const jRows: number[][] = [];
  const rowToMateId: string[] = [];
  const mateRowRanges: Array<{ mateId: string; start: number; count: number }> = [];
  const activeLimits: ActiveLimitMeta[] = [];
  const limitSnapshots: LimitSnapshot[] = [];
  const phaseUpdates: Record<string, number> = {};
  const n = numFreeBodies * 6;

  for (const mate of mates) {
    if (mate.isSuppressed) continue;
    const bodyA = bodyMap.get(mate.entity1.instanceId);
    const bodyB = bodyMap.get(mate.entity2.instanceId);
    if (!bodyA || !bodyB) continue;
    const bodyC = mate.symmetryPlane
      ? bodyMap.get(mate.symmetryPlane.instanceId)
      : undefined;

    const allFixed =
      bodyA.isFixed &&
      bodyB.isFixed &&
      (!bodyC || bodyC.isFixed);
    if (allFixed) continue;

    const start = rList.length;

    if (isAdvancedMateType(mate.type)) {
      const bound = activeBounds.get(mate.id) ?? 'NONE';
      const evalAdv = evaluateAdvancedMate(mate, bodyA, bodyB, bodyC, Lc, bound, phaseState);
      if (evalAdv.updatedPhase) {
        Object.assign(phaseUpdates, evalAdv.updatedPhase);
      }
      if (
        evalAdv.isLimitMate &&
        evalAdv.limitMeasure !== undefined &&
        evalAdv.limitMin !== undefined &&
        evalAdv.limitMax !== undefined
      ) {
        limitSnapshots.push({
          mateId: mate.id,
          measure: evalAdv.limitMeasure,
          min: evalAdv.limitMin,
          max: evalAdv.limitMax,
        });
      }
      for (let i = 0; i < evalAdv.rowCount; i++) {
        if (evalAdv.activeLimitRowIdx === i && bound !== 'NONE') {
          activeLimits.push({
            mateId: mate.id,
            rowIndex: rList.length,
            bound,
          });
        }
        rList.push(evalAdv.residuals[i]);
        const fullRow = new Array<number>(n).fill(0);
        for (const term of evalAdv.rowBodyJac[i]) {
          const tb = bodyMap.get(term.instanceId);
          if (tb && !tb.isFixed && tb.freeIndex >= 0) {
            const col = tb.freeIndex * 6;
            for (let k = 0; k < 6; k++) fullRow[col + k] += term.j6[k];
          }
        }
        jRows.push(fullRow);
        rowToMateId.push(mate.id);
      }
      mateRowRanges.push({ mateId: mate.id, start, count: evalAdv.rowCount });
    } else {
      const evalRes = evaluateMateResidualAndJacobian(mate, bodyA, bodyB, Lc);
      for (let i = 0; i < evalRes.rowCount; i++) {
        rList.push(evalRes.residuals[i]);
        const srcRow = evalRes.jacobianRows[i];
        const fullRow = new Array<number>(n).fill(0);
        if (!bodyA.isFixed && bodyA.freeIndex >= 0) {
          const colA = bodyA.freeIndex * 6;
          for (let k = 0; k < 6; k++) fullRow[colA + k] += srcRow[k];
        }
        if (!bodyB.isFixed && bodyB.freeIndex >= 0) {
          const colB = bodyB.freeIndex * 6;
          for (let k = 0; k < 6; k++) fullRow[colB + k] += srcRow[6 + k];
        }
        jRows.push(fullRow);
        rowToMateId.push(mate.id);
      }
      mateRowRanges.push({ mateId: mate.id, start, count: evalRes.rowCount });
    }
  }

  // Soft-Target drag rows (clamped weight in [0.005, 0.03])
  if (softTarget) {
    const body = bodyMap.get(softTarget.instanceId);
    if (body && !body.isFixed && body.freeIndex >= 0) {
      const w = softTarget.weight;
      const invLc = w / Lc;
      const localP = toVec3(softTarget.localGrabPoint);
      const rGrab: Vec3 = [
        body.R[0] * localP[0] + body.R[1] * localP[1] + body.R[2] * localP[2],
        body.R[3] * localP[0] + body.R[4] * localP[1] + body.R[5] * localP[2],
        body.R[6] * localP[0] + body.R[7] * localP[1] + body.R[8] * localP[2],
      ];
      const worldGrab: Vec3 = [
        body.p[0] + rGrab[0],
        body.p[1] + rGrab[1],
        body.p[2] + rGrab[2],
      ];
      const tgt = toVec3(softTarget.worldTarget);
      const col = body.freeIndex * 6;
      for (let axis = 0; axis < 3; axis++) {
        rList.push((worldGrab[axis] - tgt[axis]) * invLc);
        const fullRow = new Array<number>(n).fill(0);
        fullRow[col + axis] = w;
        if (axis === 0) {
          fullRow[col + 4] = rGrab[2] * invLc;
          fullRow[col + 5] = -rGrab[1] * invLc;
        } else if (axis === 1) {
          fullRow[col + 3] = -rGrab[2] * invLc;
          fullRow[col + 5] = rGrab[0] * invLc;
        } else {
          fullRow[col + 3] = rGrab[1] * invLc;
          fullRow[col + 4] = -rGrab[0] * invLc;
        }
        jRows.push(fullRow);
        rowToMateId.push('__soft_drag__');
      }
    }
  }

  // Weak damping rows to anchor ungrabbed secondary DOF during drag
  if (dampingAnchor && dampingAnchor.weight > 0) {
    const wd = dampingAnchor.weight;
    const invLc = wd / Lc;
    for (let bi = 0; bi < dampingAnchor.freeIds.length; bi++) {
      const id = dampingAnchor.freeIds[bi];
      const b = bodyMap.get(id);
      if (!b || b.isFixed || b.freeIndex < 0) continue;
      const anchor = dampingAnchor.poses[bi];
      const col = b.freeIndex * 6;
      for (let axis = 0; axis < 3; axis++) {
        rList.push((b.p[axis] - anchor.p[axis]) * invLc);
        const row = new Array<number>(n).fill(0);
        row[col + axis] = wd;
        jRows.push(row);
        rowToMateId.push('__damp__');
      }
      const wErr = logSO3(mat3Mul(b.R, mat3Transpose(anchor.R)));
      for (let axis = 0; axis < 3; axis++) {
        rList.push(wErr[axis] * wd);
        const row = new Array<number>(n).fill(0);
        row[col + 3 + axis] = wd;
        jRows.push(row);
        rowToMateId.push('__damp__');
      }
    }
  }

  const m = rList.length;
  const r = new Float64Array(rList);
  const J = new Float64Array(m * n);
  for (let i = 0; i < m; i++) {
    const src = jRows[i];
    for (let j = 0; j < n; j++) {
      J[i * n + j] = src[j];
    }
  }
  return {
    m,
    n,
    r,
    J,
    rowToMateId,
    mateRowRanges,
    activeLimits,
    limitSnapshots,
    phaseUpdates,
  };
}

function buildNormalEquations(sys: AssembledSystem): {
  JTJ: Float64Array;
  JTr: Float64Array;
  cost: number;
  maxRes: number;
  hardMaxRes: number;
} {
  const { m, n, J, r, rowToMateId } = sys;
  const JTJ = new Float64Array(n * n);
  const JTr = new Float64Array(n);
  let cost = 0;
  let maxRes = 0;
  let hardMaxRes = 0;

  for (let i = 0; i < m; i++) {
    const ri = r[i];
    cost += 0.5 * ri * ri;
    const ar = Math.abs(ri);
    if (ar > maxRes) maxRes = ar;
    const mateId = rowToMateId[i];
    if (mateId !== '__soft_drag__' && mateId !== '__damp__' && ar > hardMaxRes) {
      hardMaxRes = ar;
    }
    const rowOff = i * n;
    for (let j = 0; j < n; j++) {
      const Jij = J[rowOff + j];
      if (Jij === 0) continue;
      JTr[j] += Jij * ri;
      for (let k = j; k < n; k++) {
        JTJ[j * n + k] += Jij * J[rowOff + k];
      }
    }
  }
  for (let j = 0; j < n; j++) {
    for (let k = j + 1; k < n; k++) {
      JTJ[k * n + j] = JTJ[j * n + k];
    }
  }
  return { JTJ, JTr, cost, maxRes, hardMaxRes };
}

function runLMLoop(
  mates: AssemblyMate[],
  bodyMap: Map<string, BodyPoseState>,
  freeIds: string[],
  Lc: number,
  maxIters: number,
  tolerance: number,
  activeBounds: Map<string, LimitBoundState>,
  phaseState: Record<string, number>,
  softTarget?: AssemblySolveRequest['softTarget'],
  dampingAnchor?: DampingAnchor
): { iterations: number; worstCond: number; maxRes: number } {
  const n = freeIds.length * 6;
  let lambda = 1e-3;
  const nu = 2.0;
  let iterations = 0;
  let worstCond = 1;
  let lastMaxRes = 0;

  for (let iter = 0; iter < maxIters; iter++) {
    const sys = assembleSystem(
      mates,
      bodyMap,
      freeIds.length,
      Lc,
      activeBounds,
      phaseState,
      softTarget,
      dampingAnchor
    );
    if (sys.m === 0) break;
    Object.assign(phaseState, sys.phaseUpdates);

    const { JTJ, JTr, cost, maxRes, hardMaxRes } = buildNormalEquations(sys);
    lastMaxRes = hardMaxRes;

    // Stop when both soft and hard converged (or hard-only mode)
    const gradNorm = vec3Norm([
      ...JTr.slice(0, Math.min(3, n)),
    ] as Vec3);
    let maxGrad = gradNorm;
    for (let j = 0; j < n; j++) {
      const ag = Math.abs(JTr[j]);
      if (ag > maxGrad) maxGrad = ag;
    }

    if (!softTarget && !dampingAnchor && hardMaxRes < tolerance) {
      break;
    }
    if ((softTarget || dampingAnchor) && maxGrad < 1e-10 && maxRes < 1e-6) {
      break;
    }
    iterations++;

    const cond = computeConditionNumberFromJTJ(JTJ, n);
    if (Number.isFinite(cond) && cond > worstCond) worstCond = cond;

    let accepted = false;
    const backupPoses = freeIds.map((id) => {
      const b = bodyMap.get(id)!;
      return {
        p: [b.p[0], b.p[1], b.p[2]] as Vec3,
        R: [...b.R] as Mat3,
      };
    });
    const backupPhase = { ...phaseState };

    for (let tryCount = 0; tryCount < 8; tryCount++) {
      const A = new Float64Array(JTJ);
      const rhs = new Float64Array(n);
      // 維度無因次系統中未約束自由度 (null-space) 的 JTJ 對角元素趨近 0；
      // 必須使用各向同性下限 (minDiag >= 1)，避免 1e-6 級各向異性阻尼使微擾耦合在自由方向放大 10^6 倍並發散
      let maxDiag = 1.0;
      for (let j = 0; j < n; j++) {
        if (A[j * n + j] > maxDiag) maxDiag = A[j * n + j];
      }
      const minDiag = Math.max(1.0, maxDiag * 1e-3);
      for (let j = 0; j < n; j++) {
        const diag = Math.max(A[j * n + j], minDiag);
        A[j * n + j] += lambda * diag;
        rhs[j] = -JTr[j];
      }

      const step = solveSymmetricWithFallback(A, rhs, n);
      if (!step) {
        lambda *= 10;
        continue;
      }

      // 步長鉗制：||dw_i|| <= 0.26 rad (15 deg), ||dp_i|| <= 0.3 * Lc
      let clampScale = 1.0;
      for (let bi = 0; bi < freeIds.length; bi++) {
        const off = bi * 6;
        const dpNorm = Math.hypot(step[off], step[off + 1], step[off + 2]);
        const dwNorm = Math.hypot(step[off + 3], step[off + 4], step[off + 5]);
        if (dpNorm > 0.3) clampScale = Math.min(clampScale, 0.3 / dpNorm);
        if (dwNorm > 0.26) clampScale = Math.min(clampScale, 0.26 / dwNorm);
      }

      for (let bi = 0; bi < freeIds.length; bi++) {
        const b = bodyMap.get(freeIds[bi])!;
        const off = bi * 6;
        applyPoseStep(
          b,
          [step[off] * clampScale, step[off + 1] * clampScale, step[off + 2] * clampScale],
          [step[off + 3] * clampScale, step[off + 4] * clampScale, step[off + 5] * clampScale],
          Lc
        );
      }

      const nextSys = assembleSystem(
        mates,
        bodyMap,
        freeIds.length,
        Lc,
        activeBounds,
        phaseState,
        softTarget,
        dampingAnchor
      );
      let nextCost = 0;
      for (let i = 0; i < nextSys.m; i++) {
        nextCost += 0.5 * nextSys.r[i] * nextSys.r[i];
      }

      if (nextCost < cost) {
        accepted = true;
        Object.assign(phaseState, nextSys.phaseUpdates);
        lambda = Math.max(lambda / 3, 1e-12);
        const relImprove = (cost - nextCost) / Math.max(cost, 1e-15);
        if (relImprove < 1e-12) {
          if (softTarget || dampingAnchor || nextCost > 1e-10) {
            iter = maxIters;
          }
        }
        break;
      }

      // Restore backup
      for (let bi = 0; bi < freeIds.length; bi++) {
        const b = bodyMap.get(freeIds[bi])!;
        b.p = [backupPoses[bi].p[0], backupPoses[bi].p[1], backupPoses[bi].p[2]];
        b.R = [...backupPoses[bi].R] as Mat3;
      }
      for (const k of Object.keys(phaseState)) {
        if (!(k in backupPhase)) delete phaseState[k];
      }
      Object.assign(phaseState, backupPhase);
      lambda *= nu * Math.pow(2, tryCount);
    }

    if (!accepted) {
      break;
    }
  }

  return { iterations, worstCond, maxRes: lastMaxRes };
}

/**
 * Active-Set 雙邊不等式檢查與拉格朗日乘數釋放
 * 回傳 true 表示 activeBounds 有變更，須再次執行 LM
 */
function updateActiveSetBounds(
  sys: AssembledSystem,
  activeBounds: Map<string, LimitBoundState>
): boolean {
  let changed = false;
  const { m, n, J, r } = sys;

  // 1. 檢查未啟用之限位結合是否越界
  for (const snap of sys.limitSnapshots) {
    const cur = activeBounds.get(snap.mateId) ?? 'NONE';
    if (cur === 'NONE') {
      if (snap.measure > snap.max + 1e-7) {
        activeBounds.set(snap.mateId, 'UPPER');
        changed = true;
      } else if (snap.measure < snap.min - 1e-7) {
        activeBounds.set(snap.mateId, 'LOWER');
        changed = true;
      }
    }
  }

  if (changed) return true;

  // 2. 對已啟用之限位列計算拉格朗日乘數 lambda：拉離邊界 (lambda < -1e-6) 即釋放
  if (sys.activeLimits.length === 0) return false;

  for (const active of sys.activeLimits) {
    const rowOff = active.rowIndex * n;
    let jNormSq = 0;
    for (let j = 0; j < n; j++) {
      jNormSq += J[rowOff + j] * J[rowOff + j];
    }
    if (jNormSq < 1e-12) {
      activeBounds.set(active.mateId, 'NONE');
      changed = true;
      continue;
    }
    // Other-row gradient g_other = sum_{i != active} r_i J_i
    let dot = 0;
    for (let j = 0; j < n; j++) {
      const jaj = J[rowOff + j];
      if (jaj === 0) continue;
      let gOtherJ = 0;
      for (let i = 0; i < m; i++) {
        if (i === active.rowIndex) continue;
        gOtherJ += r[i] * J[i * n + j];
      }
      dot += jaj * gOtherJ;
    }
    // For active constraint c(x) <= 0 with residual r = c(x) (c=g-gMax for UPPER, c=gMin-g for LOWER),
    // stationarity of 0.5*||r_other||^2 + lambda*c(x) gives: g_other + lambda * J_active = 0
    // => lambda = -(J_active . g_other) / ||J_active||^2
    // Pushing into wall => g_other points toward violating c>0 => J_active . g_other < 0 => lambda > 0
    // Pulling away => J_active . g_other > 0 => lambda < 0 => release!
    const lambda = -dot / jNormSq;
    if (lambda < -1e-6) {
      activeBounds.set(active.mateId, 'NONE');
      changed = true;
    }
  }

  return changed;
}

function solveWithActiveSet(
  mates: AssemblyMate[],
  bodyMap: Map<string, BodyPoseState>,
  freeIds: string[],
  Lc: number,
  maxIterations: number,
  tolerance: number,
  phaseState: Record<string, number>,
  softTarget?: AssemblySolveRequest['softTarget'],
  dampingWeight = 1e-4
): { iterations: number; worstCond: number; maxRes: number } {
  const hasLimit = mates.some(
    (m) =>
      m.type === 'LIMIT_DISTANCE' ||
      m.type === 'LIMIT_ANGLE' ||
      (m.type === 'WIDTH' && m.widthMode === 'FREE')
  );
  const activeBounds = new Map<string, LimitBoundState>();

  // Initialize active bounds from current state
  const initSys = assembleSystem(mates, bodyMap, freeIds.length, Lc, activeBounds, phaseState);
  for (const snap of initSys.limitSnapshots) {
    if (snap.measure > snap.max + 1e-7) activeBounds.set(snap.mateId, 'UPPER');
    else if (snap.measure < snap.min - 1e-7) activeBounds.set(snap.mateId, 'LOWER');
    else activeBounds.set(snap.mateId, 'NONE');
  }

  let totalIter = 0;
  let worstCond = 1;
  let maxRes = 0;

  // Determine sub-steps for Soft-Target drag
  const dragBody = softTarget ? bodyMap.get(softTarget.instanceId) : undefined;
  const doSubstep = Boolean(softTarget && dragBody && !dragBody.isFixed);

  if (doSubstep && softTarget && dragBody) {
    const clampedWeight = Math.max(0.005, Math.min(0.03, softTarget.weight || 0.015));
    const localP = toVec3(softTarget.localGrabPoint);
    const startWorld: Vec3 = [
      dragBody.p[0] + dragBody.R[0] * localP[0] + dragBody.R[1] * localP[1] + dragBody.R[2] * localP[2],
      dragBody.p[1] + dragBody.R[3] * localP[0] + dragBody.R[4] * localP[1] + dragBody.R[5] * localP[2],
      dragBody.p[2] + dragBody.R[6] * localP[0] + dragBody.R[7] * localP[1] + dragBody.R[8] * localP[2],
    ];
    const finalTarget = toVec3(softTarget.worldTarget);
    const dist = Math.hypot(
      finalTarget[0] - startWorld[0],
      finalTarget[1] - startWorld[1],
      finalTarget[2] - startWorld[2]
    );
    const subSteps = dist > 0.2 * Lc ? Math.min(8, Math.ceil(dist / (0.2 * Lc))) : 1;

    for (let s = 1; s <= subSteps; s++) {
      const t = s / subSteps;
      const stepTarget: AssemblySolveRequest['softTarget'] = {
        instanceId: softTarget.instanceId,
        localGrabPoint: softTarget.localGrabPoint,
        worldTarget: {
          x: startWorld[0] + (finalTarget[0] - startWorld[0]) * t,
          y: startWorld[1] + (finalTarget[1] - startWorld[1]) * t,
          z: startWorld[2] + (finalTarget[2] - startWorld[2]) * t,
        },
        weight: clampedWeight,
      };
      const anchor: DampingAnchor = {
        freeIds,
        poses: freeIds.map((id) => {
          const b = bodyMap.get(id)!;
          return { p: [b.p[0], b.p[1], b.p[2]] as Vec3, R: [...b.R] as Mat3 };
        }),
        weight: dampingWeight,
      };

      const outerMax = hasLimit ? 6 : 1;
      for (let outer = 0; outer < outerMax; outer++) {
        const res = runLMLoop(
          mates,
          bodyMap,
          freeIds,
          Lc,
          Math.min(maxIterations, 20),
          tolerance,
          activeBounds,
          phaseState,
          stepTarget,
          anchor
        );
        totalIter += res.iterations;
        worstCond = Math.max(worstCond, res.worstCond);
        maxRes = res.maxRes;

        if (!hasLimit) break;
        const postSys = assembleSystem(
          mates,
          bodyMap,
          freeIds.length,
          Lc,
          activeBounds,
          phaseState,
          stepTarget,
          anchor
        );
        if (!updateActiveSetBounds(postSys, activeBounds)) break;
      }
    }

    // Hard-constraint polish (zero soft target, zero damping) -> residual < 1e-9
    const polishRes = runLMLoop(
      mates,
      bodyMap,
      freeIds,
      Lc,
      Math.min(maxIterations, 15),
      tolerance,
      activeBounds,
      phaseState
    );
    totalIter += polishRes.iterations;
    worstCond = Math.max(worstCond, polishRes.worstCond);
    maxRes = polishRes.maxRes;
    return { iterations: totalIter, worstCond, maxRes };
  }

  // Standard static solve with Active-Set outer loop
  const outerMax = hasLimit ? 6 : 1;
  for (let outer = 0; outer < outerMax; outer++) {
    const res = runLMLoop(
      mates,
      bodyMap,
      freeIds,
      Lc,
      maxIterations,
      tolerance,
      activeBounds,
      phaseState
    );
    totalIter += res.iterations;
    worstCond = Math.max(worstCond, res.worstCond);
    maxRes = res.maxRes;

    if (!hasLimit) break;
    const postSys = assembleSystem(mates, bodyMap, freeIds.length, Lc, activeBounds, phaseState);
    if (!updateActiveSetBounds(postSys, activeBounds)) break;
  }

  return { iterations: totalIter, worstCond, maxRes };
}

/**
 * 執行完整純 TS 混合 6-DOF 結合求解與 SVD/QR 診斷
 */
export function solveAssembly(request: AssemblySolveRequest): AssemblySolveResponse {
  const maxIterations = request.maxIterations ?? 50;
  const tolerance = request.tolerance ?? 1e-9;
  const enableFastPath = request.enableAnalyticalFastPath ?? true;
  const enableRcr = request.enableRcr ?? true;
  const isDragMode = Boolean(request.dragMode || request.softTarget);
  const dampingWeight = request.dampingWeight ?? 1e-4;
  const phaseState: Record<string, number> = request.phaseState ? { ...request.phaseState } : {};

  const activeInstances = request.instances.filter((i) => !i.isSuppressed);
  const bodyMap = new Map<string, BodyPoseState>();
  const instanceOrder: string[] = [];

  for (const inst of activeInstances) {
    instanceOrder.push(inst.instanceId);
    bodyMap.set(inst.instanceId, {
      instanceId: inst.instanceId,
      p: toVec3(inst.placement.position),
      R: quatToMat3(inst.placement.rotation),
      isFixed: inst.isFixed,
      freeIndex: -1,
    });
  }

  const mateStatuses: Record<string, MateSolveStatus> = {};
  const mateResiduals: Record<string, number> = {};
  const activeMates: AssemblyMate[] = [];
  for (const m of request.mates) {
    if (m.isSuppressed) {
      mateStatuses[m.id] = 'SUPPRESSED';
      mateResiduals[m.id] = 0;
    } else if (
      bodyMap.has(m.entity1.instanceId) &&
      bodyMap.has(m.entity2.instanceId) &&
      (!m.symmetryPlane || bodyMap.has(m.symmetryPlane.instanceId))
    ) {
      mateStatuses[m.id] = 'OK';
      mateResiduals[m.id] = 0;
      activeMates.push(m);
    } else {
      mateStatuses[m.id] = 'BROKEN_REF';
      mateResiduals[m.id] = 0;
    }
  }

  const components = findConnectedComponents(instanceOrder, activeMates);
  const conflictingSet = new Set<string>();
  const redundantSet = new Set<string>();
  const singularSet = new Set<string>();
  const instanceReports: Record<string, InstanceDofReport> = {};

  for (const inst of request.instances) {
    if (inst.isSuppressed) {
      instanceReports[inst.instanceId] = {
        instanceId: inst.instanceId,
        status: inst.isFixed ? 'FIXED' : 'UNDER_DEFINED',
        remainingDof: 0,
        freeTranslationAxes: [],
        freeRotationAxes: [],
      };
    }
  }

  let totalDof = 0;
  let totalRank = 0;
  let totalEqCount = 0;
  let totalVarCount = 0;
  let globalMaxRes = 0;
  let totalIterations = 0;
  let worstCond = 1;
  let usedFastPath = false;
  let totalRcrClusterCount = 0;
  let totalRcrReducedVarCount = 0;

  for (const compIds of components) {
    const compSet = new Set(compIds);
    const compMates = activeMates.filter(
      (m) =>
        compSet.has(m.entity1.instanceId) &&
        compSet.has(m.entity2.instanceId) &&
        (!m.symmetryPlane || compSet.has(m.symmetryPlane.instanceId))
    );
    const freeIds: string[] = [];
    for (const id of compIds) {
      const b = bodyMap.get(id)!;
      if (!b.isFixed) {
        b.freeIndex = freeIds.length;
        freeIds.push(id);
      } else {
        b.freeIndex = -1;
        instanceReports[id] = {
          instanceId: id,
          status: 'FIXED',
          remainingDof: 0,
          freeTranslationAxes: [],
          freeRotationAxes: [],
        };
      }
    }

    const n = freeIds.length * 6;
    totalVarCount += n;
    if (n === 0) continue;

    if (compMates.length === 0) {
      totalDof += n;
      totalRcrClusterCount += compIds.length;
      totalRcrReducedVarCount += n;
      for (const id of freeIds) {
        instanceReports[id] = {
          instanceId: id,
          status: 'UNDER_DEFINED',
          remainingDof: 6,
          freeTranslationAxes: [
            { x: 1, y: 0, z: 0 },
            { x: 0, y: 1, z: 0 },
            { x: 0, y: 0, z: 1 },
          ],
          freeRotationAxes: [
            { x: 1, y: 0, z: 0 },
            { x: 0, y: 1, z: 0 },
            { x: 0, y: 0, z: 1 },
          ],
        };
      }
      continue;
    }

    // 1. 無環 LOCK 鏈解析快解
    let solvedFast = false;
    if (enableFastPath && !request.softTarget) {
      solvedFast = trySolveAcyclicLockFastPath(compIds, compMates, bodyMap);
      if (solvedFast) {
        usedFastPath = true;
      }
    }

    // 2. 預旋同半球 (拖曳模式絕對禁止，避免 360° 連續旋轉跳支)
    if (!solvedFast && !isDragMode) {
      const alignedBodyIds = new Set<string>();
      for (const m of compMates) {
        if (isAdvancedMateType(m.type)) continue;
        const bA = bodyMap.get(m.entity1.instanceId)!;
        const bB = bodyMap.get(m.entity2.instanceId)!;
        preAlignMateHemisphere(bA, bB, m, alignedBodyIds);
      }
    }

    const Lc = estimateCharacteristicLength(bodyMap);

    // 3. 嘗試 RCR 剛體叢集約簡
    let usedRcrForComp = false;
    let rcrData: ReturnType<typeof buildRigidClusters> | null = null;
    if (!solvedFast && enableRcr) {
      const candidate = buildRigidClusters(compIds, compMates, bodyMap);
      const reducedFreeIds = candidate.clusterOrder.filter(
        (cid) => !candidate.clusterBodyMap.get(cid)!.isFixed
      );
      if (candidate.collapsedMateIds.size > 0 && reducedFreeIds.length < freeIds.length) {
        rcrData = candidate;
        usedRcrForComp = true;
        totalRcrClusterCount += candidate.clusters.length;
        totalRcrReducedVarCount += reducedFreeIds.length * 6;
      } else {
        totalRcrClusterCount += compIds.length;
        totalRcrReducedVarCount += n;
      }
    } else {
      totalRcrClusterCount += compIds.length;
      totalRcrReducedVarCount += n;
    }

    if (!solvedFast) {
      if (usedRcrForComp && rcrData) {
        const reducedFreeIds: string[] = [];
        for (const cid of rcrData.clusterOrder) {
          const cb = rcrData.clusterBodyMap.get(cid)!;
          if (!cb.isFixed) {
            cb.freeIndex = reducedFreeIds.length;
            reducedFreeIds.push(cid);
          } else {
            cb.freeIndex = -1;
          }
        }

        // Remap softTarget into cluster frame if dragging a member of a rigid cluster
        let mappedSoftTarget = request.softTarget;
        if (mappedSoftTarget && compSet.has(mappedSoftTarget.instanceId)) {
          const cid = rcrData.bodyToClusterId.get(mappedSoftTarget.instanceId);
          const off = rcrData.bodyToOffset.get(mappedSoftTarget.instanceId);
          if (cid && off) {
            const lp = toVec3(mappedSoftTarget.localGrabPoint);
            const clusterLocal: Vec3 = [
              off.tRel[0] + off.RRel[0] * lp[0] + off.RRel[1] * lp[1] + off.RRel[2] * lp[2],
              off.tRel[1] + off.RRel[3] * lp[0] + off.RRel[4] * lp[1] + off.RRel[5] * lp[2],
              off.tRel[2] + off.RRel[6] * lp[0] + off.RRel[7] * lp[1] + off.RRel[8] * lp[2],
            ];
            mappedSoftTarget = {
              ...mappedSoftTarget,
              instanceId: cid,
              localGrabPoint: fromVec3(clusterLocal),
            };
          }
        } else {
          mappedSoftTarget = undefined;
        }

        if (reducedFreeIds.length > 0 && rcrData.reducedMates.length > 0) {
          const solveRes = solveWithActiveSet(
            rcrData.reducedMates,
            rcrData.clusterBodyMap,
            reducedFreeIds,
            Lc,
            maxIterations,
            tolerance,
            phaseState,
            mappedSoftTarget,
            dampingWeight
          );
          totalIterations += solveRes.iterations;
          worstCond = Math.max(worstCond, solveRes.worstCond);
          globalMaxRes = Math.max(globalMaxRes, solveRes.maxRes);
        }

        expandClusterPoses(rcrData.clusters, rcrData.clusterBodyMap, bodyMap);
      } else {
        const compSoftTarget =
          request.softTarget && compSet.has(request.softTarget.instanceId)
            ? request.softTarget
            : undefined;
        const solveRes = solveWithActiveSet(
          compMates,
          bodyMap,
          freeIds,
          Lc,
          maxIterations,
          tolerance,
          phaseState,
          compSoftTarget,
          dampingWeight
        );
        totalIterations += solveRes.iterations;
        worstCond = Math.max(worstCond, solveRes.worstCond);
        globalMaxRes = Math.max(globalMaxRes, solveRes.maxRes);
      }
    }

    // 4. 診斷階段
    const diagBounds = new Map<string, LimitBoundState>();
    const preDiagSys = assembleSystem(compMates, bodyMap, freeIds.length, Lc, diagBounds, phaseState);
    for (const snap of preDiagSys.limitSnapshots) {
      if (snap.measure > snap.max - 1e-6) diagBounds.set(snap.mateId, 'UPPER');
      else if (snap.measure < snap.min + 1e-6) diagBounds.set(snap.mateId, 'LOWER');
    }
    const diagSys = assembleSystem(compMates, bodyMap, freeIds.length, Lc, diagBounds, phaseState);
    totalEqCount += diagSys.m;

    let compMaxRes = 0;
    for (const range of diagSys.mateRowRanges) {
      let mateMax = 0;
      for (let i = range.start; i < range.start + range.count; i++) {
        const av = Math.abs(diagSys.r[i]);
        if (av > mateMax) mateMax = av;
      }
      mateResiduals[range.mateId] = mateMax;
      if (mateMax > compMaxRes) compMaxRes = mateMax;
    }
    if (compMaxRes > globalMaxRes) globalMaxRes = compMaxRes;

    // 拖曳模式跳過完整 SVD/QR 診斷以確保 60 FPS
    if (isDragMode) {
      for (const id of freeIds) {
        instanceReports[id] = {
          instanceId: id,
          status: 'UNDER_DEFINED',
          remainingDof: 1,
          freeTranslationAxes: [],
          freeRotationAxes: [],
        };
      }
      continue;
    }

    // Stage 1: Row normalization
    const Jhat = new Float64Array(diagSys.m * n);
    const rhat = new Float64Array(diagSys.m);
    const validRowIndices: number[] = [];
    for (let i = 0; i < diagSys.m; i++) {
      let rowNormSq = 0;
      for (let j = 0; j < n; j++) {
        const v = diagSys.J[i * n + j];
        rowNormSq += v * v;
      }
      const rowNorm = Math.sqrt(rowNormSq);
      if (rowNorm < 1e-12) {
        singularSet.add(diagSys.rowToMateId[i]);
        continue;
      }
      validRowIndices.push(i);
      const inv = 1 / rowNorm;
      rhat[i] = diagSys.r[i] * inv;
      for (let j = 0; j < n; j++) {
        Jhat[i * n + j] = diagSys.J[i * n + j] * inv;
      }
    }

    const mv = validRowIndices.length;
    const Jv = new Float64Array(mv * n);
    const rv = new Float64Array(mv);
    const vMateIds: string[] = [];
    for (let idx = 0; idx < mv; idx++) {
      const src = validRowIndices[idx];
      rv[idx] = rhat[src];
      vMateIds.push(diagSys.rowToMateId[src]);
      for (let j = 0; j < n; j++) {
        Jv[idx * n + j] = Jhat[src * n + j];
      }
    }

    // Stage 2: Full SVD
    const svd = computeFullSVD(Jv, mv, n);
    const sMax = svd.S[0] ?? 0;
    const rankTol = 1e-6 * sMax;
    let rank = 0;
    for (let i = 0; i < svd.S.length; i++) {
      if (sMax > 1e-12 && svd.S[i] > rankTol) {
        rank++;
      }
    }
    totalRank += rank;
    const compDof = Math.max(0, n - rank);
    totalDof += compDof;

    const nullDim = n - rank;
    for (let bi = 0; bi < freeIds.length; bi++) {
      const id = freeIds[bi];
      const off = bi * 6;
      if (nullDim === 0) {
        instanceReports[id] = {
          instanceId: id,
          status: 'FULLY_DEFINED',
          remainingDof: 0,
          freeTranslationAxes: [],
          freeRotationAxes: [],
        };
        continue;
      }

      let frobSq = 0;
      const transAxes: Vector3D[] = [];
      const rotAxes: Vector3D[] = [];
      for (let k = rank; k < n; k++) {
        const tx = svd.V[(off + 0) * n + k];
        const ty = svd.V[(off + 1) * n + k];
        const tz = svd.V[(off + 2) * n + k];
        const rx = svd.V[(off + 3) * n + k];
        const ry = svd.V[(off + 4) * n + k];
        const rz = svd.V[(off + 5) * n + k];
        const tLen = Math.hypot(tx, ty, tz);
        const rLen = Math.hypot(rx, ry, rz);
        frobSq += tLen * tLen + rLen * rLen;
        if (tLen > 1e-3) {
          transAxes.push(fromVec3([tx / tLen, ty / tLen, tz / tLen]));
        }
        if (rLen > 1e-3) {
          rotAxes.push(fromVec3([rx / rLen, ry / rLen, rz / rLen]));
        }
      }

      const bodyDof = Math.round(frobSq);
      instanceReports[id] = {
        instanceId: id,
        status: Math.sqrt(frobSq) < 1e-5 ? 'FULLY_DEFINED' : 'UNDER_DEFINED',
        remainingDof: Math.sqrt(frobSq) < 1e-5 ? 0 : Math.min(6, Math.max(1, bodyDof)),
        freeTranslationAxes: transAxes,
        freeRotationAxes: rotAxes,
      };
    }

    // Stage 3: 左零空間見證向量 c = U_0 (U_0^T rhat) 區分「衝突」與「相容冗餘」
    let hasConflict = false;
    if (mv > rank) {
      const leftNullDim = mv - rank;
      const w = new Float64Array(leftNullDim);
      let wNormSq = 0;
      for (let k = 0; k < leftNullDim; k++) {
        const uCol = rank + k;
        let dot = 0;
        for (let i = 0; i < mv; i++) {
          dot += svd.U[i * mv + uCol] * rv[i];
        }
        w[k] = dot;
        wNormSq += dot * dot;
      }
      const wNorm = Math.sqrt(wNormSq);
      if (wNorm > 1e-5) {
        hasConflict = true;
        for (let i = 0; i < mv; i++) {
          let ci = 0;
          for (let k = 0; k < leftNullDim; k++) {
            ci += svd.U[i * mv + (rank + k)] * w[k];
          }
          if (Math.abs(ci) > 1e-6) {
            conflictingSet.add(vMateIds[i]);
          }
        }
      } else if (compMaxRes <= 1e-5) {
        const AT = new Float64Array(n * mv);
        for (let i = 0; i < mv; i++) {
          for (let j = 0; j < n; j++) {
            AT[j * mv + i] = Jv[i * n + j];
          }
        }
        const qr = columnPivotedQR(AT, n, mv, 1e-6);
        for (let k = qr.rank; k < mv; k++) {
          const rowIdx = qr.pivot[k];
          if (rowIdx >= 0 && rowIdx < vMateIds.length) {
            redundantSet.add(vMateIds[rowIdx]);
          }
        }
      }
    }

    // Stage 4: 滿秩非線性不可達檢查
    if (!hasConflict && rank === mv && compMaxRes > 1e-5) {
      hasConflict = true;
      for (const range of diagSys.mateRowRanges) {
        if ((mateResiduals[range.mateId] ?? 0) > 1e-5) {
          conflictingSet.add(range.mateId);
        }
      }
    }

    if (hasConflict) {
      for (const mateId of conflictingSet) {
        const mate = compMates.find((m) => m.id === mateId);
        if (!mate) continue;
        const endpoints = [mate.entity1.instanceId, mate.entity2.instanceId];
        if (mate.symmetryPlane) endpoints.push(mate.symmetryPlane.instanceId);
        for (const id of endpoints) {
          const rep = instanceReports[id];
          if (rep && !bodyMap.get(id)?.isFixed) {
            rep.status = 'OVER_DEFINED';
          }
        }
      }
    }
  }

  for (const mateId of redundantSet) {
    if (!conflictingSet.has(mateId) && mateStatuses[mateId] === 'OK') {
      mateStatuses[mateId] = 'REDUNDANT';
    }
  }
  for (const mateId of conflictingSet) {
    mateStatuses[mateId] = 'CONFLICT';
  }

  const conflictingMateIds = Array.from(conflictingSet);
  const redundantMateIds = Array.from(redundantSet);
  const singularMateIds = Array.from(singularSet);

  let solveStatus: AssemblySolveOverallStatus = 'CONVERGED';
  let dofStatus: AssemblyDofReport['status'] =
    totalDof === 0 ? 'FULLY_DEFINED' : 'UNDER_DEFINED';

  if (conflictingMateIds.length > 0) {
    solveStatus = 'OVERCONSTRAINED_CONFLICT';
    dofStatus = 'OVERCONSTRAINED_CONFLICT';
  } else if (globalMaxRes > 1e-5) {
    solveStatus = 'DID_NOT_CONVERGE';
  } else if (singularMateIds.length > 0 && totalDof === 0) {
    dofStatus = 'SINGULAR';
  }

  const poses: Record<string, AssemblyPoseUpdate> = {};
  const packedPoses = new Float64Array(instanceOrder.length * 7);
  for (let i = 0; i < instanceOrder.length; i++) {
    const id = instanceOrder[i];
    const b = bodyMap.get(id)!;
    const q = mat3ToQuat(b.R);
    poses[id] = {
      placement: {
        position: fromVec3(b.p),
        rotation: q,
      },
      transformMatrix: poseToMatrix4x4(b.p, b.R),
    };
    const off = i * 7;
    packedPoses[off] = b.p[0];
    packedPoses[off + 1] = b.p[1];
    packedPoses[off + 2] = b.p[2];
    packedPoses[off + 3] = q.x;
    packedPoses[off + 4] = q.y;
    packedPoses[off + 5] = q.z;
    packedPoses[off + 6] = q.w;
  }

  const dofReport: AssemblyDofReport = {
    totalDof,
    status: dofStatus,
    instances: instanceReports,
    conflictingMateIds,
    redundantMateIds,
    singularMateIds,
    conditionNumber: Number.isFinite(worstCond) ? worstCond : 1,
    rank: totalRank,
    equationCount: totalEqCount,
    variableCount: totalVarCount,
  };

  return {
    ok: solveStatus === 'CONVERGED',
    status: solveStatus,
    poses,
    instanceOrder,
    packedPoses,
    dofReport,
    mateStatuses,
    mateResiduals,
    conflictingMateIds,
    redundantMateIds,
    maxResidual: globalMaxRes,
    iterations: totalIterations,
    conditionNumber: dofReport.conditionNumber,
    usedFastPath,
    phaseState,
    rcrClusterCount: totalRcrClusterCount,
    rcrReducedVariableCount: totalRcrReducedVarCount,
  };
}
