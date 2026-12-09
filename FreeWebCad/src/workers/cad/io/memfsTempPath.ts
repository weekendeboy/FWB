/**
 * Emscripten OCCT WASM MEMFS 安全短路徑配置器
 * File: FreeWebCad/src/workers/cad/io/memfsTempPath.ts
 *
 * 實測確認目前 OpenCASCADE WASM 建置中，BRepTools.Read_2 / Write_2 及
 * STEPControl_Reader.ReadFile / STEPControl_Writer.Write 於檔案路徑超過
 * 10 ASCII bytes 時會靜默失敗或傳回錯誤碼。
 * 本模組集中產生單調遞增且嚴格 <= 10 ASCII bytes 的唯一暫存路徑。
 */

let memfsPathSeq = 0;

/**
 * 配置嚴格 <= 10 ASCII bytes 的唯一 MEMFS 暫存路徑（例如 `b1.brp`, `w42.stp`）。
 *
 * @param prefix Single ASCII letter prefix (e.g., `'b'`, `'r'`, `'w'`)
 * @param ext Short file extension without leading dot (`'brp'` or `'stp'`)
 */
export function allocateShortMemfsPath(prefix: string, ext: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9]/g, '').slice(0, 1) || 'f';
  const cleanExt = ext.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4) || 'dat';
  // Max digits allowed so `${prefix}${num}.${ext}`.length <= 10
  const maxDigits = Math.max(1, 10 - cleanPrefix.length - 1 - cleanExt.length);
  const mod = Math.pow(10, maxDigits);
  memfsPathSeq = (memfsPathSeq + 1) % mod;
  const candidate = `${cleanPrefix}${memfsPathSeq}.${cleanExt}`;
  if (candidate.length > 10) {
    throw new Error(`MEMFS temp path exceeds 10-byte limit: ${candidate}`);
  }
  return candidate;
}
