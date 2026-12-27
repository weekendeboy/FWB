/**
 * 純 TypeScript 混合式 6-DOF 剛體結合求解器 (KinematicSolver)
 * File: FreeWebCad/src/workers/assembly/KinematicSolver.ts
 *
 * 求解管線：
 * 1. 連通分量拆解 (Union-Find)
 * 2. 無環 LOCK 鏈解析快解 (零迭代)
 * 3. 雙重無因次化 R^3 x SO(3) 切空間尺度不變 Levenberg-Marquardt (含步長鉗制與半球防護)
 * 4. 四階段 SVD 左零空間衝突見證 + 列主元 QR 冗餘診斷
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
import { findConnectedComponents, trySolveAcyclicLockFastPath } from './analyticalFastPath';
import {
  columnPivotedQR,
  computeConditionNumberFromJTJ,
  computeFullSVD,
  fromVec3,
  mat3ToQuat,
  poseToMatrix4x4,
  quatToMat3,
  solveSymmetricWithFallback,
  toVec3,
  vec3Norm,
  type Vec3,
} from './so3Math';

interface AssembledSystem {
  m: number;
  n: number;
  r: Float64Array;
  J: Float64Array;
  rowToMateId: string[];
  mateRowRanges: Array<{ mateId: string; start: number; count: number }>;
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

function assembleSystem(
  mates: AssemblyMate[],
  bodyMap: Map<string, BodyPoseState>,
  numFreeBodies: number,
  Lc: number,
  softTarget?: AssemblySolveRequest['softTarget']
): AssembledSystem {
  const rList: number[] = [];
  const jRows: number[][] = [];
  const rowToMateId: string[] = [];
  const mateRowRanges: Array<{ mateId: string; start: number; count: number }> = [];
  const n = numFreeBodies * 6;

  for (const mate of mates) {
    if (mate.isSuppressed) continue;
    const bodyA = bodyMap.get(mate.entity1.instanceId);
    const bodyB = bodyMap.get(mate.entity2.instanceId);
    if (!bodyA || !bodyB) continue;
    if (bodyA.isFixed && bodyB.isFixed) continue;

    const evalRes = evaluateMateResidualAndJacobian(mate, bodyA, bodyB, Lc);
    const start = rList.length;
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

  // 可選低權重拖曳軟目標 (預留 Phase 4B)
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
        // d(R*p)/dw = -[rGrab]_x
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

  const m = rList.length;
  const r = new Float64Array(rList);
  const J = new Float64Array(m * n);
  for (let i = 0; i < m; i++) {
    const src = jRows[i];
    for (let j = 0; j < n; j++) {
      J[i * n + j] = src[j];
    }
  }
  return { m, n, r, J, rowToMateId, mateRowRanges };
}

function buildNormalEquations(sys: AssembledSystem): {
  JTJ: Float64Array;
  JTr: Float64Array;
  cost: number;
  maxRes: number;
} {
  const { m, n, J, r } = sys;
  const JTJ = new Float64Array(n * n);
  const JTr = new Float64Array(n);
  let cost = 0;
  let maxRes = 0;

  for (let i = 0; i < m; i++) {
    const ri = r[i];
    cost += 0.5 * ri * ri;
    const ar = Math.abs(ri);
    if (ar > maxRes) maxRes = ar;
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
  return { JTJ, JTr, cost, maxRes };
}

/**
 * 執行完整純 TS 混合 6-DOF 結合求解與 SVD/QR 診斷
 */
export function solveAssembly(request: AssemblySolveRequest): AssemblySolveResponse {
  const maxIterations = request.maxIterations ?? 50;
  const tolerance = request.tolerance ?? 1e-9;
  const enableFastPath = request.enableAnalyticalFastPath ?? true;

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

  // 確保抑制實例仍回傳原位姿
  const mateStatuses: Record<string, MateSolveStatus> = {};
  const mateResiduals: Record<string, number> = {};
  const activeMates: AssemblyMate[] = [];
  for (const m of request.mates) {
    if (m.isSuppressed) {
      mateStatuses[m.id] = 'SUPPRESSED';
      mateResiduals[m.id] = 0;
    } else if (bodyMap.has(m.entity1.instanceId) && bodyMap.has(m.entity2.instanceId)) {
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

  for (const compIds of components) {
    const compSet = new Set(compIds);
    const compMates = activeMates.filter(
      (m) => compSet.has(m.entity1.instanceId) && compSet.has(m.entity2.instanceId)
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

    if (n === 0) {
      continue;
    }

    if (compMates.length === 0) {
      totalDof += n;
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

    // 1. 嘗試無環 LOCK 鏈解析快解
    let solvedFast = false;
    if (enableFastPath && !request.softTarget) {
      solvedFast = trySolveAcyclicLockFastPath(compIds, compMates, bodyMap);
      if (solvedFast) {
        usedFastPath = true;
      }
    }

    // 2. 預旋同半球以避開 180° 反向偽根
    if (!solvedFast) {
      for (const m of compMates) {
        const bA = bodyMap.get(m.entity1.instanceId)!;
        const bB = bodyMap.get(m.entity2.instanceId)!;
        preAlignMateHemisphere(bA, bB, m);
      }
    }

    const Lc = estimateCharacteristicLength(bodyMap);

    // 3. 雙重無因次化尺度不變 LM 求解
    if (!solvedFast) {
      let lambda = 1e-3;
      const nu = 2.0;

      for (let iter = 0; iter < maxIterations; iter++) {
        const sys = assembleSystem(compMates, bodyMap, freeIds.length, Lc, request.softTarget);
        if (sys.m === 0) break;
        const { JTJ, JTr, cost, maxRes } = buildNormalEquations(sys);

        if (maxRes < tolerance) {
          globalMaxRes = Math.max(globalMaxRes, maxRes);
          break;
        }
        totalIterations++;

        const cond = computeConditionNumberFromJTJ(JTJ, n);
        if (Number.isFinite(cond) && cond > worstCond) worstCond = cond;

        let accepted = false;
        const backupPoses = freeIds.map((id) => {
          const b = bodyMap.get(id)!;
          return {
            p: [b.p[0], b.p[1], b.p[2]] as Vec3,
            R: [...b.R] as typeof b.R,
          };
        });

        for (let tryCount = 0; tryCount < 8; tryCount++) {
          const A = new Float64Array(JTJ);
          const rhs = new Float64Array(n);
          for (let j = 0; j < n; j++) {
            const diag = Math.max(A[j * n + j], 1e-6);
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

          const nextSys = assembleSystem(compMates, bodyMap, freeIds.length, Lc, request.softTarget);
          let nextCost = 0;
          for (let i = 0; i < nextSys.m; i++) {
            nextCost += 0.5 * nextSys.r[i] * nextSys.r[i];
          }

          if (nextCost < cost) {
            accepted = true;
            lambda = Math.max(lambda / 3, 1e-12);
            const relImprove = (cost - nextCost) / Math.max(cost, 1e-15);
            if (relImprove < 1e-12 && nextCost > 1e-10) {
              // Stagnated at local minimum (e.g. conflict or unreachable)
              iter = maxIterations;
            }
            break;
          }

          // Reject step and restore backup
          for (let bi = 0; bi < freeIds.length; bi++) {
            const b = bodyMap.get(freeIds[bi])!;
            b.p = [backupPoses[bi].p[0], backupPoses[bi].p[1], backupPoses[bi].p[2]];
            b.R = [...backupPoses[bi].R] as typeof b.R;
          }
          lambda *= nu * Math.pow(2, tryCount);
        }

        if (!accepted) {
          break;
        }
      }
    }

    // 4. 四階段 SVD 左零空間衝突見證 + 列主元 QR 冗餘診斷 (排除軟拖曳約束)
    const diagSys = assembleSystem(compMates, bodyMap, freeIds.length, Lc);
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

    // 萃取右零空間 V_0 給出各剛體剩餘 DOF 與自由方向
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
        // Conflict witness c = U_0 * w
        for (let i = 0; i < mv; i++) {
          let ci = 0;
          for (let k = 0; k < leftNullDim; k++) {
            ci += svd.U[i * mv + (rank + k)] * w[k];
          }
          if (Math.abs(ci) > 1e-6) {
            conflictingSet.add(vMateIds[i]);
          }
        }
      } else if (vec3Norm([compMaxRes, 0, 0]) <= 1e-5) {
        // 相容冗餘：對 Jhat^T 執行列主元 QR 標示可容忍之冗餘約束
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
        for (const id of [mate.entity1.instanceId, mate.entity2.instanceId]) {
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
  };
}
