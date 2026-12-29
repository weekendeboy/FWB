import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { initOCCT, initOCCTFromModule, installOCCTExceptionBridge } from '../../cad/OCCTLoader';
import { installOCCT76CompatLayer } from '../../cad/occtCompat';
import { OpenCascadeInstance } from '../../../types/occ';

const require = createRequire(import.meta.url);

let realOCCTPromise: Promise<OpenCascadeInstance> | null = null;
let stitchedBinaryBuffer: ArrayBuffer | null = null;
let compiledWasmModulePromise: Promise<WebAssembly.Module> | null = null;

async function getCompiledWasmModule(): Promise<WebAssembly.Module | null> {
  if (typeof WebAssembly?.compile !== 'function') {
    return null;
  }
  if (!compiledWasmModulePromise) {
    compiledWasmModulePromise = (async () => {
      const binary = await getStitchedWasmBinary();
      return WebAssembly.compile(binary);
    })().catch((err) => {
      compiledWasmModulePromise = null;
      throw err;
    });
  }
  try {
    return await compiledWasmModulePromise;
  } catch {
    return null;
  }
}

async function getStitchedWasmBinary(): Promise<ArrayBuffer> {
  if (stitchedBinaryBuffer) {
    return stitchedBinaryBuffer;
  }

  const occDir = path.resolve(process.cwd(), 'public/occ');
  const manifestPath = path.join(occDir, 'manifest.json');
  const manifestText = await fs.readFile(manifestPath, 'utf-8');
  const manifest = JSON.parse(manifestText) as { totalSize: number; parts: string[] };

  const stitchedBuffer = new Uint8Array(manifest.totalSize);
  let offset = 0;

  for (const partName of manifest.parts) {
    const partFilePath = path.join(occDir, partName);
    const partBuf = await fs.readFile(partFilePath);
    stitchedBuffer.set(new Uint8Array(partBuf.buffer, partBuf.byteOffset, partBuf.byteLength), offset);
    offset += partBuf.byteLength;
  }

  if (offset !== manifest.totalSize) {
    throw new Error(`Stitched WASM binary size mismatch: expected ${manifest.totalSize}, got ${offset}`);
  }

  stitchedBinaryBuffer = stitchedBuffer.buffer;
  return stitchedBinaryBuffer;
}

async function ensureTestGlueLoaded(): Promise<void> {
  const globalObj = globalThis as unknown as {
    self?: typeof globalThis;
    initOpenCascade?: unknown;
  };
  if (typeof globalObj.self === 'undefined') {
    globalObj.self = globalThis;
  }

  if (typeof globalObj.initOpenCascade === 'function') {
    return;
  }

  const occDir = path.resolve(process.cwd(), 'public/occ');
  const glueFilePath = path.join(occDir, 'opencascade.wasm.js');
  const glueScript = await fs.readFile(glueFilePath, 'utf-8');
  if (/\bexport\s+default\b/.test(glueScript)) {
    try {
      const mod = (await import(/* @vite-ignore */ pathToFileURL(glueFilePath).href)) as { default?: unknown };
      if (typeof mod?.default === 'function') {
        globalObj.initOpenCascade = mod.default;
      }
    } catch {
      const dataUri = `data:text/javascript;base64,${Buffer.from(glueScript, 'utf-8').toString('base64')}`;
      const mod = (await import(/* @vite-ignore */ dataUri)) as { default?: unknown };
      if (typeof mod?.default === 'function') {
        globalObj.initOpenCascade = mod.default;
      }
    }
  } else {
    const runner = new Function('self', '__dirname', '__filename', 'require', glueScript);
    runner.call(globalThis, globalThis, occDir, glueFilePath, require);
  }

  if (typeof globalObj.initOpenCascade !== 'function') {
    throw new Error('Failed to define initOpenCascade from glue script in test helper');
  }
}

/**
 * 載入真實的 OpenCASCADE WASM 模組並在測試環境中快取為單例
 */
export async function loadRealOCCT(): Promise<OpenCascadeInstance> {
  if (realOCCTPromise) {
    return realOCCTPromise;
  }

  realOCCTPromise = (async () => {
    await ensureTestGlueLoaded();
    const compiledModule = await getCompiledWasmModule();
    if (compiledModule) {
      try {
        return await initOCCTFromModule(compiledModule, {
          glueLoader: async () => {},
        });
      } catch {
        // Fallback to raw binary init below
      }
    }
    const binary = await getStitchedWasmBinary();
    const oc = await initOCCT(binary, {
      glueLoader: async () => {},
    });
    return oc;
  })();

  return realOCCTPromise;
}

/**
 * 每次回傳全新 OCCT 實例，不經單例快取，確保 WASM 線性堆積為初始狀態。
 * 優先重用已預編譯之無狀態 WebAssembly.Module 消除 56+ 檔重複編譯 24 MiB WASM 的冷啟動耗時。
 */
export async function loadFreshOCCT(): Promise<OpenCascadeInstance> {
  await ensureTestGlueLoaded();
  const globalObj = globalThis as unknown as {
    initOpenCascade: (options: {
      wasmBinary?: ArrayBuffer;
      instantiateWasm?: (
        imports: WebAssembly.Imports,
        receiveInstance: (instance: WebAssembly.Instance, mod?: WebAssembly.Module) => void
      ) => Record<string, unknown>;
    }) => { ready?: Promise<OpenCascadeInstance> } | Promise<OpenCascadeInstance>;
  };

  const compiledModule = await getCompiledWasmModule();
  let oc: OpenCascadeInstance | null = null;

  if (compiledModule && typeof WebAssembly?.instantiate === 'function') {
    try {
      let instantiateError: unknown = null;
      let rejectInstantiate: ((reason?: unknown) => void) | null = null;
      const instantiateFailPromise = new Promise<never>((_resolve, reject) => {
        rejectInstantiate = reject;
      });
      const ocResult = globalObj.initOpenCascade({
        instantiateWasm(imports, receiveInstance) {
          WebAssembly.instantiate(compiledModule, imports)
            .then((instance) => {
              receiveInstance(instance, compiledModule);
            })
            .catch((err) => {
              instantiateError = err;
              rejectInstantiate?.(err);
            });
          return {};
        },
      });
      const readyPromise =
        ocResult && 'ready' in ocResult && ocResult.ready instanceof Promise
          ? ocResult.ready
          : (ocResult as Promise<OpenCascadeInstance>);
      oc = await Promise.race([readyPromise, instantiateFailPromise]);
      if (instantiateError) {
        throw instantiateError;
      }
    } catch {
      oc = null;
    }
  }

  if (!oc) {
    const binary = await getStitchedWasmBinary();
    const ocResult = globalObj.initOpenCascade({
      wasmBinary: binary.slice(0),
    });
    oc =
      ocResult && 'ready' in ocResult && ocResult.ready instanceof Promise
        ? await ocResult.ready
        : await (ocResult as Promise<OpenCascadeInstance>);
  }

  installOCCTExceptionBridge(oc);
  installOCCT76CompatLayer(oc);
  return oc;
}
