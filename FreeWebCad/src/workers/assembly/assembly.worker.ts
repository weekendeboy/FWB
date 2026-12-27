/**
 * 零 WASM 負擔之獨立組合件 6-DOF 求解器 Worker
 * File: FreeWebCad/src/workers/assembly/assembly.worker.ts
 *
 * 嚴格遵守 Phase 4 架構指南：絕不 import opencascade.js 或 planegcs。
 */

import * as Comlink from 'comlink';
import type {
  AssemblyDofReport,
  AssemblySolveRequest,
  AssemblySolveResponse,
} from '../../types/assembly';
import { solveAssembly } from './KinematicSolver';

export interface AssemblySolverWorkerAPI {
  ping(): string;
  solveAssembly(request: AssemblySolveRequest): AssemblySolveResponse;
  getDofReport(request: AssemblySolveRequest): AssemblyDofReport;
}

const assemblySolverWorkerAPI: AssemblySolverWorkerAPI = {
  ping(): string {
    return 'assembly-solver-ok';
  },

  solveAssembly(request: AssemblySolveRequest): AssemblySolveResponse {
    const result = solveAssembly(request);
    return Comlink.transfer(result, [result.packedPoses.buffer]);
  },

  getDofReport(request: AssemblySolveRequest): AssemblyDofReport {
    return solveAssembly(request).dofReport;
  },
};

if (typeof self !== 'undefined' && 'addEventListener' in self) {
  Comlink.expose(assemblySolverWorkerAPI);
}

export { assemblySolverWorkerAPI };
