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
import type {
  ShellSandboxRunRequest,
  ShellSandboxRunResponse,
  ShellSandboxWorkerAPI,
  TransferableMeshPayload,
} from '../../types/worker-rpc';
import { initOCCT, initOCCTFromModule, getOC, isOCCTLoaded } from './OCCTLoader';
import { OCCTScope } from './OCCTScope';
import {
  decodeShapeFromSandboxTransfer,
  encodeShapeForSandboxTransfer,
  extractArrayBufferFromFwcBin,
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
    const oc = getOC();
    const scope = new OCCTScope();

    try {
      const facade = oc.FwcKernelFacade;
      const openCsv = request.openingFaceIndices.join(',');

      // Primary C++ Sprint 1 Path: single-entry FwcKernelFacade.ShellSolidV2 with FwcDeadlineProgress
      if (
        facade &&
        typeof facade.ShellSolidV2 === 'function' &&
        request.format === 'BINTOOLS'
      ) {
        const inputBin = writeArrayBufferToFwcBin(oc, request.shapeBuffer, scope);
        const packBit = request.wantPreviewMesh ? 0 : 4;
        const res = scope.track(
          facade.ShellSolidV2(
            inputBin,
            openCsv,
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
          return {
            ok: false,
            timedOut,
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
      }

      // Bridge Path (before rebuilt Sprint 1 WASM artifact is swapped into public/occ/):
      // Decode mesh-free stream -> run makeThickSolid inside isolated sandbox -> transfer result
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
          statusCode: -1,
          riskFlags: 0,
          totalMs: performance.now() - t0,
          format: request.format,
          errorMessage: 'Sandbox failed to deserialize base solid',
        };
      }

      const openingRefs = request.openingFaceIndices.map((localIndex) =>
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

      const resultSolid = scope.track(
        makeThickSolid(
          oc,
          {
            baseShape: baseSolid,
            thickness: Math.abs(request.signedOffset),
            isOutward: request.signedOffset > 0,
            openingFaces: openingRefs,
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
      return {
        ok: false,
        timedOut: msg.includes('UserBreak') || msg.includes('deadline'),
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
