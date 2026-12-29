/**
 * OpenCASCADE.js 分塊 WASM 重組與實例化加載器
 * File: FreeWebCad/src/workers/cad/OCCTLoader.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二 與 task-1.2-dual-worker-occt-wasm.md 規格：
 * 1. 讀取 manifest.json，非同步下載 4 個 WASM 分塊 (part0.bin ~ part3.bin)
 * 2. 以單一 Uint8Array 零間隙重組為完整的 WASM 二進位 Buffer
 * 3. 引入 opencascade.wasm.js 膠水程式碼 (self.initOpenCascade) 並傳入 wasmBinary 實例化
 * 4. 提供 0% ~ 100% 平滑進度回調，供主執行緒 StatusBar 掌握加載狀態
 */

import { OpenCascadeInstance } from '../../types/occ';
import { installOCCT76CompatLayer } from './occtCompat';

export interface OCCManifest {
  totalSize: number;
  parts: string[];
  version?: string;
}

export type ProgressCallback = (progress: number, stage: string) => void;

export interface OCCTLoaderOptions {
  basePath?: string;
  onProgress?: ProgressCallback | ((progress: number) => void);
  fetchFn?: typeof fetch;
  glueLoader?: () => Promise<void>;
  concurrency?: number;
  useCacheStorage?: boolean;
  cacheStorage?: CacheStorage;
}

interface InitOpenCascadeModule {
  ready: Promise<OpenCascadeInstance>;
  [key: string]: unknown;
}

interface GlobalWithOC {
  initOpenCascade?: (options: {
    wasmBinary?: ArrayBuffer;
    locateFile?: (file: string) => string;
  }) => InitOpenCascadeModule;
  ___cxa_is_pointer_type?: (typeInfoPtr: number) => number;
  __cxa_is_pointer_type?: (typeInfoPtr: number) => number;
  ___cxa_can_catch?: (thrownTypePtr: number, catchTypePtr: number, adjustedPtrAddr: number) => number;
  __cxa_can_catch?: (thrownTypePtr: number, catchTypePtr: number, adjustedPtrAddr: number) => number;
}

interface EmscriptenRttiModule {
  HEAPU32?: Uint32Array;
  ___getTypeName?: (typeInfoPtr: number) => number;
  UTF8ToString?: (strPtr: number) => string;
  _free?: (ptr: number) => void;
}

let cachedOC: OpenCascadeInstance | null = null;
let initPromise: Promise<OpenCascadeInstance> | null = null;
let activeRttiModule: EmscriptenRttiModule | null = null;

function readRttiTypeName(mod: EmscriptenRttiModule, tiPtr: number): string {
  if (!tiPtr || typeof mod.___getTypeName !== 'function' || typeof mod.UTF8ToString !== 'function') {
    return '';
  }
  const strPtr = mod.___getTypeName(tiPtr);
  if (!strPtr) return '';
  try {
    return mod.UTF8ToString(strPtr);
  } finally {
    if (typeof mod._free === 'function') {
      mod._free(strPtr);
    }
  }
}

function canCatchItaniumRtti(
  mod: EmscriptenRttiModule,
  thrownTi: number,
  catchTi: number,
  adjustedPtrAddr: number,
  depth = 0
): number {
  if (!catchTi) return 1;
  if (!thrownTi || depth > 24) return 0;
  if (thrownTi === catchTi) return 1;

  const catchName = readRttiTypeName(mod, catchTi);
  const thrownName = readRttiTypeName(mod, thrownTi);
  if (catchName.length > 0 && thrownName === catchName) {
    return 1;
  }

  const heap = mod.HEAPU32;
  if (!heap) return 0;

  const curObj = adjustedPtrAddr ? heap[adjustedPtrAddr >>> 2] : 0;
  const vtable = heap[thrownTi >>> 2];
  if (!vtable) return 0;

  const metaTi = heap[(vtable - 4) >>> 2];
  const metaName = readRttiTypeName(mod, metaTi);

  if (metaName.includes('si_class_type_info')) {
    const baseTi = heap[(thrownTi + 8) >>> 2];
    if (adjustedPtrAddr) {
      heap[adjustedPtrAddr >>> 2] = curObj;
    }
    return canCatchItaniumRtti(mod, baseTi, catchTi, adjustedPtrAddr, depth + 1);
  }

  if (metaName.includes('vmi_class_type_info')) {
    const rawCount = heap[(thrownTi + 12) >>> 2];
    const baseCount = Math.min(rawCount, 32);
    for (let i = 0; i < baseCount; i++) {
      const baseTi = heap[(thrownTi + 16 + i * 8) >>> 2];
      const offsetFlags = heap[(thrownTi + 20 + i * 8) >>> 2] | 0;
      if ((offsetFlags & 2) === 0) continue; // __public_mask = 0x2
      const offset = offsetFlags >> 8;
      let nextObj = curObj;
      if ((offsetFlags & 1) !== 0) {
        if (curObj) {
          const vtbl = heap[curObj >>> 2];
          const vbaseOff = heap[(vtbl + offset) >>> 2] | 0;
          nextObj = (curObj + vbaseOff) >>> 0;
        }
      } else {
        nextObj = (curObj + offset) >>> 0;
      }
      if (adjustedPtrAddr) {
        heap[adjustedPtrAddr >>> 2] = nextObj;
      }
      if (canCatchItaniumRtti(mod, baseTi, catchTi, adjustedPtrAddr, depth + 1) === 1) {
        return 1;
      }
      if (adjustedPtrAddr) {
        heap[adjustedPtrAddr >>> 2] = curObj;
      }
    }
  }

  return 0;
}

/**
 * 掛載 32-bit Itanium C++ ABI RTTI 例外橋接 (`___cxa_can_catch` / `___cxa_is_pointer_type`)
 * 讓 OCCT WASM 內部 `try { ... } catch (const Standard_Failure&)` 可安全攔截可恢復幾何例外。
 */
export function installOCCTExceptionBridge(ocInstance: unknown): void {
  if (!ocInstance || typeof ocInstance !== 'object') {
    return;
  }
  activeRttiModule = ocInstance as EmscriptenRttiModule;

  const globalObj = globalThis as unknown as GlobalWithOC;
  const isPointerType = (tiPtr: number): number => {
    if (!activeRttiModule || !tiPtr) return 0;
    return readRttiTypeName(activeRttiModule, tiPtr).includes('pointer_type_info') ? 1 : 0;
  };
  const canCatch = (catchTi: number, thrownTi: number, adjustedPtrAddr: number): number => {
    if (!activeRttiModule) {
      return catchTi === 0 ? 1 : 0;
    }
    return canCatchItaniumRtti(activeRttiModule, thrownTi, catchTi, adjustedPtrAddr, 0);
  };

  globalObj.___cxa_is_pointer_type = isPointerType;
  globalObj.__cxa_is_pointer_type = isPointerType;
  globalObj.___cxa_can_catch = canCatch;
  globalObj.__cxa_can_catch = canCatch;
}

/**
 * 檢查 OpenCASCADE WASM 模組是否已完成加載與初始化
 */
export function isOCCTLoaded(): boolean {
  return cachedOC !== null;
}

/**
 * 取得已快取的 OpenCascade 實例；若尚未加載則拋出例外
 */
export function getOC(): OpenCascadeInstance {
  if (!cachedOC) {
    throw new Error('OpenCASCADE kernel has not been initialized. Call initOCCT() first.');
  }
  return cachedOC;
}

/**
 * 重設加載器狀態（專供單元測試使用）
 */
export function resetOCCTForTesting(): void {
  cachedOC = null;
  initPromise = null;
}

const OCCT_WASM_CACHE_NAME = 'freewebcad-occt-wasm-v1';

/**
 * 下載 manifest.json 並以受控併發分塊下載、拼接重組為完整的 WASM ArrayBuffer
 * 支援平行分塊 (concurrency 預設 4、範圍 1~6)、單調遞增進度及 Cache Storage 安全降級。
 */
export async function downloadAndStitchWasm(options: OCCTLoaderOptions = {}): Promise<ArrayBuffer> {
  const defaultBasePath = `${import.meta.env?.BASE_URL ?? '/'}occ/`;
  const basePath = options.basePath ?? defaultBasePath;
  const normalizedBasePath = basePath.replace(/\/$/, '');
  const onProgress = options.onProgress;
  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  const useCacheStorage = options.useCacheStorage ?? true;
  const cacheStorage =
    options.cacheStorage ??
    (typeof globalThis !== 'undefined' && 'caches' in globalThis ? globalThis.caches : undefined);

  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is not available in the current execution environment');
  }

  // 1. 下載並解析 manifest.json
  const manifestUrl = `${normalizedBasePath}/manifest.json`;
  onProgress?.(0, '讀取 WASM 清單...');
  const manifestRes = await fetchImpl(manifestUrl);
  if (!manifestRes.ok) {
    throw new Error(`Failed to load manifest.json from "${manifestUrl}": ${manifestRes.status} ${manifestRes.statusText}`);
  }

  const manifest = (await manifestRes.json()) as OCCManifest;
  if (!manifest || typeof manifest.totalSize !== 'number' || !Array.isArray(manifest.parts)) {
    throw new Error('Invalid manifest.json structure: missing totalSize or parts array');
  }

  const manifestVersion = manifest.version ?? `${manifest.totalSize}-${manifest.parts.join(',')}`;
  const cacheKey = `${normalizedBasePath}/opencascade.wasm?v=${encodeURIComponent(manifestVersion)}`;

  onProgress?.(5, '開始下載 WASM 分塊二進位流...');

  // 2. 嘗試從 Cache Storage 讀取已組裝之 WASM（權限限制、無痕模式或配額錯誤皆靜默降級）
  let openedCache: Cache | null = null;
  if (useCacheStorage && cacheStorage && typeof cacheStorage.open === 'function') {
    try {
      openedCache = await cacheStorage.open(OCCT_WASM_CACHE_NAME);
      const cachedRes = await openedCache.match(cacheKey);
      if (cachedRes && cachedRes.ok) {
        const cachedBuffer = await cachedRes.arrayBuffer();
        if (cachedBuffer.byteLength === manifest.totalSize) {
          onProgress?.(80, '從本地快取載入 WASM 核心完成');
          return cachedBuffer;
        }
      }
    } catch {
      openedCache = null;
    }
  }

  // 3. 配置單一平坦 Uint8Array 緩衝區並以受控併發下載分塊
  const partCount = manifest.parts.length;
  const stitchedBuffer = new Uint8Array(manifest.totalSize);

  if (partCount === 0) {
    if (manifest.totalSize !== 0) {
      throw new Error(
        `Stitched WASM binary size mismatch: expected ${manifest.totalSize} bytes, got 0 bytes`
      );
    }
    onProgress?.(80, 'WASM 分塊拼接完成');
    return stitchedBuffer.buffer;
  }

  const rawConcurrency = options.concurrency ?? 4;
  const normalizedConcurrency = Number.isFinite(rawConcurrency) ? Math.floor(rawConcurrency) : 4;
  const workerCount = Math.max(1, Math.min(6, normalizedConcurrency, partCount));

  const partBuffers: Array<Uint8Array | null> = new Array(partCount).fill(null);
  let nextPartIndex = 0;
  let completedParts = 0;
  let totalBytesLoaded = 0;
  let maxReportedProgress = 5;

  async function downloadWorker(): Promise<void> {
    while (true) {
      const idx = nextPartIndex;
      nextPartIndex += 1;
      if (idx >= partCount) {
        return;
      }

      const partName = manifest.parts[idx];
      const partUrl = `${normalizedBasePath}/${partName}`;
      const partRes = await fetchImpl(partUrl);
      if (!partRes.ok) {
        throw new Error(`Failed to download WASM part "${partName}": ${partRes.status} ${partRes.statusText}`);
      }

      const partArrayBuffer = await partRes.arrayBuffer();
      const partBytes = new Uint8Array(partArrayBuffer);
      partBuffers[idx] = partBytes;
      completedParts += 1;
      totalBytesLoaded += partBytes.byteLength;

      if (totalBytesLoaded > manifest.totalSize) {
        throw new Error(
          `WASM part "${partName}" exceeds expected totalSize (${totalBytesLoaded} > ${manifest.totalSize})`
        );
      }

      // 分塊下載進度：嚴格單調遞增 5% ~ 80%
      const rawProgress =
        manifest.totalSize > 0
          ? 5 + Math.round((totalBytesLoaded / manifest.totalSize) * 75)
          : 80;
      const monotonicProgress = Math.min(80, Math.max(maxReportedProgress, rawProgress));
      maxReportedProgress = monotonicProgress;

      onProgress?.(
        monotonicProgress,
        `下載 WASM 分塊 [${completedParts}/${partCount}] (${Math.round((totalBytesLoaded / 1024 / 1024) * 10) / 10} MB)...`
      );
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => downloadWorker()));

  // 4. 嚴格依 manifest.parts 索引順序寫入對應位移
  let currentOffset = 0;
  for (let i = 0; i < partCount; i++) {
    const partBytes = partBuffers[i];
    if (!partBytes) {
      throw new Error(`Missing downloaded WASM part "${manifest.parts[i]}" at index ${i}`);
    }
    if (currentOffset + partBytes.byteLength > manifest.totalSize) {
      throw new Error(
        `WASM part "${manifest.parts[i]}" exceeds expected totalSize (${currentOffset + partBytes.byteLength} > ${manifest.totalSize})`
      );
    }
    stitchedBuffer.set(partBytes, currentOffset);
    currentOffset += partBytes.byteLength;
  }

  if (currentOffset !== manifest.totalSize) {
    throw new Error(
      `Stitched WASM binary size mismatch: expected ${manifest.totalSize} bytes, got ${currentOffset} bytes`
    );
  }

  // 5. 寫回 Cache Storage（失敗時靜默降級）
  if (useCacheStorage && openedCache && typeof openedCache.put === 'function' && typeof Response === 'function') {
    try {
      await openedCache.put(
        cacheKey,
        new Response(stitchedBuffer.slice(0), {
          headers: { 'Content-Type': 'application/wasm' },
        })
      );
    } catch {
      // ignore Cache Storage put errors (e.g. QuotaExceededError / private browsing)
    }
  }

  onProgress?.(80, 'WASM 分塊拼接完成');
  return stitchedBuffer.buffer;
}

/**
 * 載入 opencascade.wasm.js 膠水腳本，使 self.initOpenCascade 可供呼叫
 * 遵循標準 CSP (script-src 'self') 規範，徹底消除 new Function 與 eval (P13-SYNTAX-06)
 */
export async function ensureGlueScriptLoaded(
  basePath: string = `${import.meta.env?.BASE_URL ?? '/'}occ/`,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<void> {
  const globalObj = globalThis as unknown as GlobalWithOC;
  if (typeof globalObj.initOpenCascade === 'function') {
    return;
  }

  // 確保 self 在 Node.js / Worker / Window 各執行環境下均正確指向全域物件
  if (typeof (globalThis as unknown as { self?: unknown }).self === 'undefined') {
    (globalThis as unknown as { self: typeof globalThis }).self = globalThis;
  }

  const scriptUrl = `${basePath.replace(/\/$/, '')}/opencascade.wasm.js`;

  // 策略 A: Worker 專屬 importScripts (傳統 Worker 環境)
  const workerGlobal = globalThis as unknown as { importScripts?: (...urls: string[]) => void };
  if (typeof workerGlobal.importScripts === 'function') {
    try {
      workerGlobal.importScripts(scriptUrl);
      if (typeof globalObj.initOpenCascade === 'function') {
        return;
      }
    } catch {
      // 若在 ES Module Worker 中 importScripts 不可用，轉向策略 B
    }
  }

  // 策略 B: 優先嘗試原生 ESM 動態載入（避開 Vite dev 禁止 import public/ 目錄的報錯；生產環境避免 blob: URL 影響 import.meta.url 解析）
  if (!import.meta.env?.DEV) {
    try {
      const mod = (await import(/* @vite-ignore */ scriptUrl)) as { default?: GlobalWithOC['initOpenCascade'] };
      if (typeof mod?.default === 'function' && typeof globalObj.initOpenCascade !== 'function') {
        globalObj.initOpenCascade = mod.default;
      }
      if (typeof globalObj.initOpenCascade === 'function') {
        return;
      }
    } catch {
      // 若環境禁止直接 import 靜態腳本，轉向策略 C (Blob / Data URI)
    }
  }

  // 策略 C: Fetch 膠水腳本文字內容，透過標準合規的 Blob URL / Data URL 動態模組載入 (符合嚴格 CSP 規範)
  const res = await fetchImpl(scriptUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch glue script from "${scriptUrl}": ${res.status} ${res.statusText}`);
  }
  const scriptText = await res.text();

  let loaded = false;

  // 嘗試以 Blob URL 進行安全模組載入
  if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const blob = new Blob([scriptText], { type: 'application/javascript' });
    const blobUrl = URL.createObjectURL(blob);
    try {
      const mod = (await import(/* @vite-ignore */ blobUrl)) as { default?: GlobalWithOC['initOpenCascade'] };
      if (typeof mod?.default === 'function' && typeof globalObj.initOpenCascade !== 'function') {
        globalObj.initOpenCascade = mod.default;
      }
      loaded = typeof globalObj.initOpenCascade === 'function';
    } catch {
      // 若 Blob URL 載入失敗，轉向 Data URI
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  // 若 Blob URL 未成功，嘗試 Data URI 模組載入
  if (!loaded && typeof globalObj.initOpenCascade !== 'function') {
    const base64Code =
      typeof Buffer !== 'undefined'
        ? Buffer.from(scriptText, 'utf-8').toString('base64')
        : btoa(unescape(encodeURIComponent(scriptText)));
    const dataUri = `data:text/javascript;base64,${base64Code}`;
    try {
      const mod = (await import(/* @vite-ignore */ dataUri)) as { default?: GlobalWithOC['initOpenCascade'] };
      if (typeof mod?.default === 'function' && typeof globalObj.initOpenCascade !== 'function') {
        globalObj.initOpenCascade = mod.default;
      }
    } catch {
      // 忽略
    }
  }

  if (typeof globalObj.initOpenCascade !== 'function') {
    throw new Error('opencascade.wasm.js loaded but self.initOpenCascade was not defined');
  }
}

/**
 * 初始化 OpenCASCADE WASM 模組
 * 若傳入已拼接之 wasmBinary 則跳過下載，否則依據 basePath 自行下載並重組
 * @param wasmBinary 可選的預載入 WASM 二進位 Buffer
 * @param options 加載配置選項
 * @returns 初始化後的 OpenCascadeInstance
 */
export async function initOCCT(
  wasmBinary?: ArrayBuffer,
  options: OCCTLoaderOptions = {}
): Promise<OpenCascadeInstance> {
  if (cachedOC) {
    installOCCTExceptionBridge(cachedOC);
    installOCCT76CompatLayer(cachedOC);
    options.onProgress?.(100, '幾何核心已就緒 (快取)');
    return cachedOC;
  }

  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    const defaultBasePath = `${import.meta.env?.BASE_URL ?? '/'}occ/`;
    const basePath = options.basePath ?? defaultBasePath;
    const onProgress = options.onProgress;
    const fetchImpl = options.fetchFn ?? globalThis.fetch;

    // 1. 取得完整 WASM 二進位 ArrayBuffer
    let binaryBuffer: ArrayBuffer;
    if (wasmBinary && wasmBinary.byteLength > 0) {
      binaryBuffer = wasmBinary;
      onProgress?.(80, '使用傳入之 WASM 二進位 Buffer');
    } else {
      binaryBuffer = await downloadAndStitchWasm({
        basePath,
        onProgress,
        fetchFn: fetchImpl,
        concurrency: options.concurrency,
        useCacheStorage: options.useCacheStorage,
        cacheStorage: options.cacheStorage,
      });
    }

    // 2. 載入膠水腳本
    onProgress?.(85, '載入 OpenCASCADE WASM 膠水腳本...');
    if (options.glueLoader) {
      await options.glueLoader();
    } else {
      await ensureGlueScriptLoaded(basePath, fetchImpl);
    }

    // 3. 呼叫 initOpenCascade 進行 WASM 實例化
    onProgress?.(90, '正在編譯與初始化幾何運算核心...');
    const globalObj = globalThis as unknown as GlobalWithOC;
    if (typeof globalObj.initOpenCascade !== 'function') {
      throw new Error('self.initOpenCascade is not available');
    }

    const normalizedBasePath = basePath.replace(/\/$/, '');
    const ocResult = globalObj.initOpenCascade({
      wasmBinary: binaryBuffer,
      locateFile: (file: string) => `${normalizedBasePath}/${file}`,
    }) as unknown as { ready?: Promise<OpenCascadeInstance> } | Promise<OpenCascadeInstance>;

    const oc =
      ocResult && 'ready' in ocResult && ocResult.ready instanceof Promise
        ? await ocResult.ready
        : await (ocResult as Promise<OpenCascadeInstance>);
    cachedOC = oc;
    installOCCTExceptionBridge(oc);
    installOCCT76CompatLayer(oc);

    onProgress?.(100, '幾何核心初始化成功');
    return oc;
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

/**
 * 將已重組之 WASM ArrayBuffer 編譯為可跨 Worker 零重編分發的無狀態 WebAssembly.Module
 */
export async function compileOCCTWasmModule(wasmBinary: ArrayBuffer): Promise<WebAssembly.Module> {
  if (!wasmBinary || wasmBinary.byteLength === 0) {
    throw new Error('compileOCCTWasmModule: empty wasmBinary buffer');
  }
  return WebAssembly.compile(wasmBinary);
}

/**
 * 透過已預編譯之 WebAssembly.Module 直接實例化 OpenCASCADE 核心（供隔離沙盒與熱備份 Worker 零重編啟動）
 */
export async function initOCCTFromModule(
  wasmModule: WebAssembly.Module,
  options: OCCTLoaderOptions = {}
): Promise<OpenCascadeInstance> {
  if (cachedOC) {
    installOCCTExceptionBridge(cachedOC);
    installOCCT76CompatLayer(cachedOC);
    return cachedOC;
  }

  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    const defaultBasePath = `${import.meta.env?.BASE_URL ?? '/'}occ/`;
    const basePath = options.basePath ?? defaultBasePath;
    const fetchImpl = options.fetchFn ?? globalThis.fetch;

    if (options.glueLoader) {
      await options.glueLoader();
    } else {
      await ensureGlueScriptLoaded(basePath, fetchImpl);
    }

    const globalObj = globalThis as unknown as {
      initOpenCascade?: (opts: {
        locateFile?: (file: string) => string;
        instantiateWasm?: (
          imports: WebAssembly.Imports,
          receiveInstance: (instance: WebAssembly.Instance, mod?: WebAssembly.Module) => void
        ) => Record<string, unknown>;
      }) => { ready?: Promise<OpenCascadeInstance> } | Promise<OpenCascadeInstance>;
    };

    if (typeof globalObj.initOpenCascade !== 'function') {
      throw new Error('initOCCTFromModule: self.initOpenCascade is not available');
    }

    const normalizedBasePath = basePath.replace(/\/$/, '');
    const ocResult = globalObj.initOpenCascade({
      locateFile: (file: string) => `${normalizedBasePath}/${file}`,
      instantiateWasm(imports, receiveInstance) {
        WebAssembly.instantiate(wasmModule, imports)
          .then((instance) => {
            receiveInstance(instance, wasmModule);
          })
          .catch((err) => {
            console.error('initOCCTFromModule: WebAssembly.instantiate failed:', err);
          });
        return {};
      },
    });

    const oc =
      ocResult && 'ready' in ocResult && ocResult.ready instanceof Promise
        ? await ocResult.ready
        : await (ocResult as Promise<OpenCascadeInstance>);

    cachedOC = oc;
    installOCCTExceptionBridge(oc);
    installOCCT76CompatLayer(oc);
    return oc;
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}
