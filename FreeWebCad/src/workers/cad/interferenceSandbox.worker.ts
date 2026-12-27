/**
 * 隔離干涉檢驗沙盒 Worker (Interference Sandbox Worker)
 * File: FreeWebCad/src/workers/cad/interferenceSandbox.worker.ts
 *
 * 獨立持有輕量暫存原型 Map，與主 CAD Worker 完全隔離：
 * - 單對逾時 (3–5s) 或 Heap > 512MB 時可由主執行緒立即 terminate() 回收全部 WASM 記憶體。
 * - 所有 OCCT 暫存實例均由 OCCTScope 管理釋放。
 */

import * as Comlink from 'comlink';
import type { TopoDS_Shape } from '../../types/occ';
import type {
  InterferenceSandboxPairRequest,
  InterferenceSandboxPairResponse,
  InterferenceSandboxWorkerAPI,
} from '../../types/worker-rpc';
import { initOCCT, initOCCTFromModule, getOC, isOCCTLoaded } from './OCCTLoader';
import { OCCTScope, safeDeleteWasmObject } from './OCCTScope';
import { decodeShapeFromSandboxTransfer } from './operations/thickSolid/shellBinTransfer';
import {
  checkPairInterferenceOCCT,
  computePairClearanceOCCT,
} from './assembly/interferenceKernel';

const protoCache = new Map<string, TopoDS_Shape>();

function clearLocalCache(): void {
  for (const [hash, shape] of protoCache.entries()) {
    safeDeleteWasmObject(shape, `InterferenceSandbox.clear("${hash}")`);
  }
  protoCache.clear();
}

function getHeapBytes(): number {
  const oc = getOC() as unknown as { HEAPU8?: Uint8Array };
  return oc.HEAPU8?.byteLength ?? 0;
}

const interferenceSandboxAPI: InterferenceSandboxWorkerAPI = {
  async initFromModule(wasmModule: WebAssembly.Module): Promise<boolean> {
    await initOCCTFromModule(wasmModule);
    return isOCCTLoaded();
  },

  async initFromBinary(wasmBinary: ArrayBuffer): Promise<boolean> {
    await initOCCT(wasmBinary);
    return isOCCTLoaded();
  },

  async checkPair(
    request: InterferenceSandboxPairRequest
  ): Promise<InterferenceSandboxPairResponse> {
    if (!isOCCTLoaded()) {
      await initOCCT();
    }
    const oc = getOC();

    try {
      let shapeA = protoCache.get(request.contentHash1);
      if (!shapeA && request.shape1Buffer && request.shape1Format) {
        const decodeScope = new OCCTScope();
        try {
          const decoded = decodeShapeFromSandboxTransfer(
            oc,
            request.shape1Buffer,
            request.shape1Format,
            decodeScope
          );
          if (oc.BRepBuilderAPI_Copy_2) {
            const copyOp = decodeScope.track(new oc.BRepBuilderAPI_Copy_2(decoded, true, false));
            shapeA = copyOp.Shape();
          } else {
            shapeA = decoded;
          }
        } finally {
          decodeScope.dispose();
        }
        protoCache.set(request.contentHash1, shapeA);
      }
      let shapeB = protoCache.get(request.contentHash2);
      if (!shapeB && request.shape2Buffer && request.shape2Format) {
        const decodeScope = new OCCTScope();
        try {
          const decoded = decodeShapeFromSandboxTransfer(
            oc,
            request.shape2Buffer,
            request.shape2Format,
            decodeScope
          );
          if (oc.BRepBuilderAPI_Copy_2) {
            const copyOp = decodeScope.track(new oc.BRepBuilderAPI_Copy_2(decoded, true, false));
            shapeB = copyOp.Shape();
          } else {
            shapeB = decoded;
          }
        } finally {
          decodeScope.dispose();
        }
        protoCache.set(request.contentHash2, shapeB);
      }

      if (!shapeA || !shapeB) {
        return {
          ok: false,
          instance1Id: request.instance1Id,
          instance2Id: request.instance2Id,
          classification: 'ERROR',
          hasCollision: false,
          volumeMm3: 0,
          surfaceAreaMm2: 0,
          effectiveThicknessMm: 0,
          heapBytes: getHeapBytes(),
          errorMessage: 'Missing prototype B-Rep buffer for interference pair',
        };
      }

      const res = checkPairInterferenceOCCT(
        oc,
        shapeA,
        request.matrix1,
        shapeB,
        request.matrix2,
        {
          fuzzyToleranceMm: request.fuzzyToleranceMm,
          volumeThresholdMm3: request.volumeThresholdMm3,
          thicknessThresholdMm: request.thicknessThresholdMm,
          treatCoincidenceAsInterference: request.treatCoincidenceAsInterference,
          includeMesh: request.includeMesh,
        }
      );

      let clearanceMm: number | undefined;
      let closestPoint1 = undefined;
      let closestPoint2 = undefined;
      if (request.computeClearance && res.classification === 'CLEAR') {
        const cl = computePairClearanceOCCT(
          oc,
          shapeA,
          request.matrix1,
          shapeB,
          request.matrix2
        );
        if (cl) {
          clearanceMm = cl.clearanceMm;
          closestPoint1 = cl.closestPoint1;
          closestPoint2 = cl.closestPoint2;
        }
      }

      const payload: InterferenceSandboxPairResponse = {
        ok: true,
        instance1Id: request.instance1Id,
        instance2Id: request.instance2Id,
        classification: res.classification,
        hasCollision: res.hasCollision,
        volumeMm3: res.volumeMm3,
        surfaceAreaMm2: res.surfaceAreaMm2,
        effectiveThicknessMm: res.effectiveThicknessMm,
        centroid: res.centroid,
        clearanceMm,
        closestPoint1,
        closestPoint2,
        interferenceMesh: res.interferenceMesh,
        heapBytes: getHeapBytes(),
      };

      const transferables: Transferable[] = [];
      const m = payload.interferenceMesh;
      if (m) {
        transferables.push(
          m.facePositions.buffer,
          m.faceNormals.buffer,
          m.faceIndices.buffer,
          m.faceIdMap.buffer,
          m.edgePositions.buffer,
          m.edgeIdMap.buffer,
          m.vertexPositions.buffer
        );
      }

      return transferables.length > 0 ? Comlink.transfer(payload, transferables) : payload;
    } catch (err) {
      return {
        ok: false,
        instance1Id: request.instance1Id,
        instance2Id: request.instance2Id,
        classification: 'ERROR',
        hasCollision: false,
        volumeMm3: 0,
        surfaceAreaMm2: 0,
        effectiveThicknessMm: 0,
        heapBytes: getHeapBytes(),
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  },

  async clearCache(): Promise<void> {
    clearLocalCache();
  },
};

if (typeof self !== 'undefined' && 'addEventListener' in self) {
  Comlink.expose(interferenceSandboxAPI);
}

export { interferenceSandboxAPI };
