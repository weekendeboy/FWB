/**
 * 跨 Worker 零網格 B-Rep 二進位傳輸輔助層
 * File: FreeWebCad/src/workers/cad/operations/thickSolid/shellBinTransfer.ts
 *
 * 1. 優先使用 OCCT 7.6+ FwcKernelFacade.WriteBinShape / ReadBinShape（BinTools 無網格二進位流 + HEAPU8 零損複製）。
 * 2. 若當前 WASM 尚未包含 WriteBinShape（CI 建置替換前），無縫退回 FwcKernelFacade.WriteBRepToString / ReadBRepFromString
 *    （同為無網格串流），確保雙槽隔離沙盒池立即具備完整端對端功能。
 */

import type {
  FwcBinaryBuffer,
  OpenCascadeInstance,
  TopoDS_Shape,
} from '../../../../types/occ';
import type { ShellTransferFormat } from '../../../../types/worker-rpc';
import { OCCTScope } from '../../OCCTScope';

type OCWithHeap = OpenCascadeInstance & {
  HEAPU8?: Uint8Array;
  FwcBinaryBuffer?: new () => FwcBinaryBuffer;
  FwcBinaryBuffer_1?: new () => FwcBinaryBuffer;
};

export interface EncodedShapeTransfer {
  buffer: ArrayBuffer;
  format: ShellTransferFormat;
}

function getBinaryBufferCtor(oc: OpenCascadeInstance): (new () => FwcBinaryBuffer) | null {
  const mod = oc as OCWithHeap;
  if (typeof mod.FwcBinaryBuffer_1 === 'function') return mod.FwcBinaryBuffer_1;
  if (typeof mod.FwcBinaryBuffer === 'function') return mod.FwcBinaryBuffer;
  return null;
}

export function extractArrayBufferFromFwcBin(
  oc: OpenCascadeInstance,
  binBuf: FwcBinaryBuffer
): ArrayBuffer {
  const len = binBuf.ByteLength();
  if (len <= 0) {
    return new ArrayBuffer(0);
  }
  const heap = (oc as OCWithHeap).HEAPU8;
  if (!heap) {
    throw new Error('extractArrayBufferFromFwcBin: OCCT HEAPU8 is unavailable');
  }
  const ptr = binBuf.DataPtr() >>> 0;
  const copy = new Uint8Array(len);
  copy.set(heap.subarray(ptr, ptr + len));
  return copy.buffer;
}

export function writeArrayBufferToFwcBin(
  oc: OpenCascadeInstance,
  buffer: ArrayBuffer,
  scope: OCCTScope
): FwcBinaryBuffer {
  const Ctor = getBinaryBufferCtor(oc);
  if (!Ctor) {
    throw new Error('writeArrayBufferToFwcBin: FwcBinaryBuffer constructor is unavailable');
  }
  const heap = (oc as OCWithHeap).HEAPU8;
  if (!heap) {
    throw new Error('writeArrayBufferToFwcBin: OCCT HEAPU8 is unavailable');
  }
  const binBuf = scope.track(new Ctor());
  const u8 = new Uint8Array(buffer);
  binBuf.Resize(u8.byteLength);
  if (u8.byteLength > 0) {
    // Re-fetch HEAPU8 after Resize in case WASM memory grew
    const freshHeap = (oc as OCWithHeap).HEAPU8!;
    const ptr = binBuf.DataPtr() >>> 0;
    freshHeap.set(u8, ptr);
  }
  return binBuf;
}

/**
 * 將 TopoDS_Shape 序列化為無網格二進位 ArrayBuffer（準備以 Transferable 零拷貝跨 Worker 傳遞）
 */
export function encodeShapeForSandboxTransfer(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): EncodedShapeTransfer {
  const facade = oc.FwcKernelFacade;
  if (
    facade &&
    typeof facade.WriteBinShape === 'function' &&
    Boolean((oc as OCWithHeap).HEAPU8)
  ) {
    const binBuf = scope.track(facade.WriteBinShape(shape));
    const buffer = extractArrayBufferFromFwcBin(oc, binBuf);
    if (buffer.byteLength > 0) {
      return { buffer, format: 'BINTOOLS' };
    }
  }

  if (facade && typeof facade.WriteBRepToString === 'function') {
    const brepStr = facade.WriteBRepToString(shape);
    const bytes = new TextEncoder().encode(brepStr);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return { buffer: copy.buffer, format: 'BREP_ASCII' };
  }

  throw new Error('encodeShapeForSandboxTransfer: no mesh-free BRep serializer available on FwcKernelFacade');
}

/**
 * 自跨 Worker 傳入之 ArrayBuffer 還原 TopoDS_Shape（受呼叫端 OCCTScope 管理）
 */
export function decodeShapeFromSandboxTransfer(
  oc: OpenCascadeInstance,
  buffer: ArrayBuffer,
  format: ShellTransferFormat,
  scope: OCCTScope
): TopoDS_Shape {
  const facade = oc.FwcKernelFacade;
  if (
    format === 'BINTOOLS' &&
    facade &&
    typeof facade.ReadBinShape === 'function' &&
    getBinaryBufferCtor(oc) !== null
  ) {
    const binBuf = writeArrayBufferToFwcBin(oc, buffer, scope);
    return scope.track(facade.ReadBinShape(binBuf));
  }

  if (facade && typeof facade.ReadBRepFromString === 'function') {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer));
    return scope.track(facade.ReadBRepFromString(text));
  }

  throw new Error(`decodeShapeFromSandboxTransfer: unable to decode format=${format}`);
}
