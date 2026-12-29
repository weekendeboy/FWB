/**
 * 隔離抽殼沙盒工作執行緒 (Shell Sandbox Worker)
 * File: FreeWebCad/src/workers/cad/shellSandbox.worker.ts
 *
 * 嚴格遵守雙層 Watchdog 架構（Sprint 1）：
 * 1. 無任何持久化文件狀態（不持有 ShapeRegistry），隨時可被主執行緒硬 terminate() 回收全部 WASM 記憶體。
 * 2. 優先接收主執行緒已預編譯之 WebAssembly.Module 零重編實例化，達成熱備份極速就緒。
 * 3. 透過 Transferable ArrayBuffer 接收無網格 BinTools/BRep 二進位流，呼叫 C++ FwcKernelFacade.ShellSolidV2
 *    （若未重編 WASM 則退回帶預檢與軟期限守衛的 makeThickSolid），再零拷貝回傳結果或預覽網格。
 */

import * as Comlink from 'comlink';
import type { ThickSolidFaceOverride } from '../../types/features';
import type {
  ShellSandboxFailureReason,
  ShellSandboxRunRequest,
  ShellSandboxRunResponse,
  ShellSandboxWorkerAPI,
  ShellTransferThicknessOverride,
  TransferableMeshPayload,
} from '../../types/worker-rpc';
import { initOCCT, initOCCTFromModule, getOC, isOCCTLoaded } from './OCCTLoader';
import { OCCTScope } from './OCCTScope';
import {
  decodeShapeFromSandboxTransfer,
  encodeShapeForSandboxTransfer,
  extractArrayBufferFromFwcBin,
  reverifyTransferredShellTargets,
  writeArrayBufferToFwcBin,
} from './operations/thickSolid/shellBinTransfer';
import { makeThickSolid } from './operations/makeThickSolid';
import { tesselateShape } from './operations/tesselate';
import { createTopoSubShapeRef } from './TNPEngine';

function collectTransferables(resp: ShellSandboxRunResponse): Transferable[] {
  const list: Transferable[] = [];
  if (resp.shapeBuffer && resp.shapeBuffer.byteLength > 0) {
    list.push(resp.shapeBuffer);
  }
  const mesh = resp.previewMesh;
  if (mesh) {
    if (mesh.facePositions?.buffer) list.push(mesh.facePositions.buffer);
    if (mesh.faceNormals?.buffer) list.push(mesh.faceNormals.buffer);
    if (mesh.faceIndices?.buffer) list.push(mesh.faceIndices.buffer);
    if (mesh.faceIdMap?.buffer) list.push(mesh.faceIdMap.buffer);
    if (mesh.edgePositions?.buffer) list.push(mesh.edgePositions.buffer);
    if (mesh.edgeIdMap?.buffer) list.push(mesh.edgeIdMap.buffer);
    if (mesh.vertexPositions?.buffer) list.push(mesh.vertexPositions.buffer);
  }
  return list;
}

function classifyShellFailure(
  timedOut: boolean,
  errorMessage?: string
): { timedOut: boolean; failureReason: ShellSandboxFailureReason } {
  const msg = (errorMessage ?? '').toLowerCase();
  const isTimeout =
    timedOut ||
    msg.includes('userbreak') ||
    msg.includes('deadline') ||
    msg.includes('timed out') ||
    msg.includes('timeout');
  if (isTimeout) {
    return { timedOut: true, failureReason: 'EXEC_TIMEOUT' };
  }
  if (
    msg.includes('aborted(') ||
    msg.includes('memory access out of bounds') ||
    msg.includes('out of memory') ||
    msg.includes('wasm') ||
    msg.includes('runtimeerror')
  ) {
    return { timedOut: false, failureReason: 'WORKER_CRASH' };
  }
  return { timedOut: false, failureReason: 'UNSUPPORTED_GEOMETRY' };
}

const shellSandboxAPI: ShellSandboxWorkerAPI = {
  async initFromModule(wasmModule: WebAssembly.Module): Promise<boolean> {
    await initOCCTFromModule(wasmModule);
    return isOCCTLoaded();
  },

  async initFromBinary(wasmBinary: ArrayBuffer): Promise<boolean> {
    await initOCCT(wasmBinary);
    return isOCCTLoaded();
  },

  async runShellSolidV2(request: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
    const t0 = performance.now();
    const jobSeq = request.jobSeq;
    const slotId = request.slotId;
    const oc = getOC();
    const scope = new OCCTScope();

    try {
      const facade = oc.FwcKernelFacade;
      const hasFaceOverrides = Boolean(
        request.faceThicknessOverrides && request.faceThicknessOverrides.length > 0
      );
      const hasAnchors = Boolean(
        request.targetSolidAnchor ||
          (request.openingFaceAnchors && request.openingFaceAnchors.length > 0) ||
          request.faceThicknessOverrides?.some(
            (ov) => ov.faceAnchors && ov.faceAnchors.length > 0
          )
      );
      const canUseShellSolidV2 =
        !hasFaceOverrides &&
        Boolean(facade) &&
        typeof facade?.ShellSolidV2 === 'function' &&
        request.format === 'BINTOOLS';

      // Decode mesh-free stream (both BINTOOLS & BREP_ASCII) and strictly reverify anchors/overrides
      const runNativeShellSolidV2 = (
        openingFaceIndices: number[]
      ): ShellSandboxRunResponse => {
        const inputBin = writeArrayBufferToFwcBin(oc, request.shapeBuffer, scope);
        const packBit = request.wantPreviewMesh ? 0 : 4;
        const res = scope.track(
          facade!.ShellSolidV2!(
            inputBin,
            openingFaceIndices.join(','),
            request.signedOffset,
            request.closingTolerance,
            request.softDeadlineMs,
            request.optionsBitmask | packBit
          )
        );

        const ok = res.IsOk();
        const timedOut = res.TimedOut();
        const statusCode = res.StatusCode();
        const riskFlags = res.RiskFlags();
        const preflightJson = res.PreflightJson();
        const timingsJson = res.TimingsJson();
        const errorMessage = res.ErrorMessage();

        if (!ok) {
          const classified = classifyShellFailure(timedOut, errorMessage);
          return {
            ok: false,
            timedOut: classified.timedOut,
            failureReason: classified.failureReason,
            jobSeq,
            slotId,
            statusCode,
            riskFlags,
            totalMs: performance.now() - t0,
            format: 'BINTOOLS',
            preflightJson,
            timingsJson,
            errorMessage: errorMessage || 'ShellSolidV2 failed',
          };
        }

        let previewMesh: TransferableMeshPayload | undefined;
        let shapeBuffer: ArrayBuffer | undefined;

        if (request.wantPreviewMesh) {
          const shape = scope.track(res.Shape());
          previewMesh = tesselateShape(oc, shape, request.featureId, { quality: 'PREVIEW' });
        } else {
          const binOut = scope.track(res.BinResult());
          shapeBuffer = extractArrayBufferFromFwcBin(oc, binOut);
        }

        const payload: ShellSandboxRunResponse = {
          ok: true,
          timedOut: false,
          jobSeq,
          slotId,
          statusCode,
          riskFlags,
          totalMs: performance.now() - t0,
          format: 'BINTOOLS',
          shapeBuffer,
          previewMesh,
          preflightJson,
          timingsJson,
        };
        return Comlink.transfer(payload, collectTransferables(payload));
      };

      // Fast path when no anchors and no multi-thickness overrides are present
      let triedNativeShellV2 = false;
      if (canUseShellSolidV2 && !hasAnchors && facade) {
        triedNativeShellV2 = true;
        const nativeResp = runNativeShellSolidV2(request.openingFaceIndices);
        if (nativeResp.ok || nativeResp.timedOut) {
          return nativeResp;
        }
      }

      const baseSolid = decodeShapeFromSandboxTransfer(
        oc,
        request.shapeBuffer,
        request.format,
        scope
      );
      if (!baseSolid || baseSolid.IsNull()) {
        return {
          ok: false,
          timedOut: false,
          failureReason: 'UNSUPPORTED_GEOMETRY',
          jobSeq,
          slotId,
          statusCode: -1,
          riskFlags: 0,
          totalMs: performance.now() - t0,
          format: request.format,
          errorMessage: 'Sandbox failed to deserialize base solid',
        };
      }

      let verifiedOpeningFaceIndices = request.openingFaceIndices;
      let verifiedOverrides: ShellTransferThicknessOverride[] =
        request.faceThicknessOverrides ?? [];

      if (hasAnchors || hasFaceOverrides) {
        const reverify = reverifyTransferredShellTargets(
          oc,
          baseSolid,
          {
            openingFaceIndices: request.openingFaceIndices,
            openingFaceAnchors: request.openingFaceAnchors,
            targetSolidAnchor: request.targetSolidAnchor,
            faceThicknessOverrides: request.faceThicknessOverrides,
          },
          scope
        );
        if (!reverify.ok) {
          return {
            ok: false,
            timedOut: false,
            failureReason: 'UNSUPPORTED_GEOMETRY',
            jobSeq,
            slotId,
            statusCode: -1,
            riskFlags: 0,
            totalMs: performance.now() - t0,
            format: request.format,
            errorMessage: `Sandbox target reverification failed: ${reverify.reason}`,
          };
        }
        verifiedOpeningFaceIndices = reverify.openingFaceIndices;
        verifiedOverrides = reverify.faceThicknessOverrides;
      }

      // Single-thickness C++ ShellSolidV2 path after anchor reverification
      if (canUseShellSolidV2 && facade && !triedNativeShellV2) {
        triedNativeShellV2 = true;
        const nativeResp = runNativeShellSolidV2(verifiedOpeningFaceIndices);
        if (nativeResp.ok || nativeResp.timedOut) {
          return nativeResp;
        }
      }

      // Bridge & multi-thickness override path: execute makeThickSolid inside isolated sandbox
      const openingRefs = verifiedOpeningFaceIndices.map((localIndex) =>
        createTopoSubShapeRef(
          oc,
          baseSolid,
          'FACE',
          localIndex,
          request.featureId,
          `${request.featureId}:FACE`,
          scope
        )
      );

      const overrideSpecs: ThickSolidFaceOverride[] = verifiedOverrides
        .filter((ov) => ov.faceIndices.length > 0)
        .map((ov, ovIdx) => ({
          id: `${request.featureId}:OV:${ovIdx}`,
          thickness: ov.thickness,
          faces: ov.faceIndices.map((localIndex) =>
            createTopoSubShapeRef(
              oc,
              baseSolid,
              'FACE',
              localIndex,
              request.featureId,
              `${request.featureId}:OV:${ovIdx}:FACE`,
              scope
            )
          ),
        }));

      const resultSolid = scope.track(
        makeThickSolid(
          oc,
          {
            baseShape: baseSolid,
            thickness: Math.abs(request.signedOffset),
            isOutward: request.signedOffset > 0,
            openingFaces: openingRefs,
            faceThicknessOverrides: overrideSpecs.length > 0 ? overrideSpecs : undefined,
            closingTolerance: request.closingTolerance,
            deadlineMs: request.softDeadlineMs,
            optionsBitmask: request.optionsBitmask,
          },
          scope
        )
      );

      let previewMesh: TransferableMeshPayload | undefined;
      let shapeBuffer: ArrayBuffer | undefined;
      let outFormat = request.format;

      if (request.wantPreviewMesh) {
        previewMesh = tesselateShape(oc, resultSolid, request.featureId, { quality: 'PREVIEW' });
      } else {
        const encoded = encodeShapeForSandboxTransfer(oc, resultSolid, scope);
        shapeBuffer = encoded.buffer;
        outFormat = encoded.format;
      }

      const payload: ShellSandboxRunResponse = {
        ok: true,
        timedOut: false,
        jobSeq,
        slotId,
        statusCode: 0,
        riskFlags: 0,
        totalMs: performance.now() - t0,
        format: outFormat,
        shapeBuffer,
        previewMesh,
      };
      return Comlink.transfer(payload, collectTransferables(payload));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const classified = classifyShellFailure(false, msg);
      return {
        ok: false,
        timedOut: classified.timedOut,
        failureReason: classified.failureReason,
        jobSeq,
        slotId,
        statusCode: -9,
        riskFlags: 0,
        totalMs: performance.now() - t0,
        format: request.format,
        errorMessage: msg,
      };
    } finally {
      scope.dispose();
    }
  },
};

if (typeof self !== 'undefined' && 'addEventListener' in self) {
  Comlink.expose(shellSandboxAPI);
}

export { shellSandboxAPI };
export type ShellSandboxWorkerType = typeof shellSandboxAPI;
