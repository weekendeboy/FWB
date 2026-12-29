/**
 * Playwright Node 端標準 STEP 唯讀量測輔助器
 * File: FreeWebCad/e2e/helpers/stepTruthNode.ts
 *
 * 直接於 Node 測試端透過 OCCT WASM 計算 Ground Truth `.stp` 之精確 B-Rep 體積，
 * 搭配 inspectStepFileContent 取得拓撲面數與包圍盒，避免每支 E2E 開頭在瀏覽器內重複
 * 透過 OpenFileDialog 讀檔＋Three.js 全模三角化＋立即開新檔清場之冗餘開銷。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { inspectStepFileContent, StepInspectionReport } from './fullUiCadHelper';
import { OCCTScope } from '../../src/workers/cad/OCCTScope';
import { readStepStream } from '../../src/workers/cad/io/stepReader';
import { installOCCT76CompatLayer } from '../../src/workers/cad/occtCompat';
import { computeExactOptimalBBox } from '../../src/workers/cad/operations/optimalBBox';
import type { OpenCascadeInstance } from '../../src/types/occ';

export interface NodeStepGroundTruth {
  volume: number;
  report: StepInspectionReport;
  boundingBox: {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
    spanX: number;
    spanY: number;
    spanZ: number;
  };
}

export interface StepTruthNodeRuntimeStats {
  calls: number;
  cacheHits: number;
  cacheMisses: number;
  totalBBoxMs: number;
  lastBBoxMs: number;
  lastTotalFaces: number;
  lastEvaluatedFaces: number;
  lastUsedWholeShapeFastExit: boolean;
}

const MAX_CACHE_ENTRIES = 64;
const stepTruthCache = new Map<string, NodeStepGroundTruth>();

const runtimeStats: StepTruthNodeRuntimeStats = {
  calls: 0,
  cacheHits: 0,
  cacheMisses: 0,
  totalBBoxMs: 0,
  lastBBoxMs: 0,
  lastTotalFaces: 0,
  lastEvaluatedFaces: 0,
  lastUsedWholeShapeFastExit: false,
};

function cloneGroundTruth(v: NodeStepGroundTruth): NodeStepGroundTruth {
  return {
    volume: v.volume,
    report: structuredClone(v.report),
    boundingBox: {
      min: { ...v.boundingBox.min },
      max: { ...v.boundingBox.max },
      spanX: v.boundingBox.spanX,
      spanY: v.boundingBox.spanY,
      spanZ: v.boundingBox.spanZ,
    },
  };
}

export function getStepTruthNodeStats(): StepTruthNodeRuntimeStats {
  return { ...runtimeStats };
}

export function resetStepTruthNodeStats(): void {
  runtimeStats.calls = 0;
  runtimeStats.cacheHits = 0;
  runtimeStats.cacheMisses = 0;
  runtimeStats.totalBBoxMs = 0;
  runtimeStats.lastBBoxMs = 0;
  runtimeStats.lastTotalFaces = 0;
  runtimeStats.lastEvaluatedFaces = 0;
  runtimeStats.lastUsedWholeShapeFastExit = false;
}

export function clearStepTruthNodeCache(): void {
  stepTruthCache.clear();
}

let cachedOCPromise: Promise<OpenCascadeInstance> | null = null;
let cachedWasmBuffer: ArrayBuffer | null = null;

async function getNodeOCCT(): Promise<OpenCascadeInstance> {
  if (cachedOCPromise) return cachedOCPromise;

  cachedOCPromise = (async () => {
    const occDir = path.resolve(process.cwd(), 'public/occ');
    if (!cachedWasmBuffer) {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(occDir, 'manifest.json'), 'utf8')
      ) as { totalSize: number; parts: string[] };
      const stitched = new Uint8Array(manifest.totalSize);
      let offset = 0;
      for (const partName of manifest.parts) {
        const partBuf = fs.readFileSync(path.join(occDir, partName));
        stitched.set(new Uint8Array(partBuf.buffer, partBuf.byteOffset, partBuf.byteLength), offset);
        offset += partBuf.byteLength;
      }
      cachedWasmBuffer = stitched.buffer;
    }

    const g = globalThis as unknown as {
      self?: typeof globalThis;
      initOpenCascade?: (opts: { wasmBinary: ArrayBuffer }) => { ready: Promise<OpenCascadeInstance> };
    };
    if (typeof g.self === 'undefined') {
      g.self = globalThis;
    }
    if (typeof g.initOpenCascade !== 'function') {
      const gluePath = path.join(occDir, 'opencascade.wasm.js');
      const rawGlueScript = fs.readFileSync(gluePath, 'utf8');
      if (/\bexport\s+default\b/.test(rawGlueScript) || /\bimport\.meta\b/.test(rawGlueScript)) {
        const dynImport = new Function('u', 'return import(u)') as (
          u: string
        ) => Promise<{ default?: typeof g.initOpenCascade }>;
        const mod = await dynImport(pathToFileURL(gluePath).href);
        if (typeof mod?.default === 'function') {
          g.initOpenCascade = mod.default;
        }
      } else {
        const cjsCompatScript = rawGlueScript.replace(
          /^\s*export\s+default\s+([A-Za-z0-9_$]+)\s*;?\s*$/m,
          'self.initOpenCascade = $1;'
        );
        const localRequire =
          typeof require === 'function' ? require : createRequire(path.join(process.cwd(), 'package.json'));
        const runner = new Function('self', '__dirname', '__filename', 'require', cjsCompatScript);
        runner.call(globalThis, globalThis, occDir, gluePath, localRequire);
      }
    }
    if (typeof g.initOpenCascade !== 'function') {
      throw new Error('stepTruthNode: failed to load initOpenCascade');
    }

    const ocResult = g.initOpenCascade({ wasmBinary: cachedWasmBuffer }) as unknown as
      | { ready?: Promise<OpenCascadeInstance> }
      | Promise<OpenCascadeInstance>;
    const oc =
      ocResult && 'ready' in ocResult && ocResult.ready instanceof Promise
        ? await ocResult.ready
        : await (ocResult as Promise<OpenCascadeInstance>);
    installOCCT76CompatLayer(oc);
    return oc;
  })().catch((err) => {
    cachedOCPromise = null;
    throw err;
  });

  return cachedOCPromise;
}

/**
 * 唯讀量測標準 .step/.stp 檔案之 B-Rep 體積、包圍盒與拓撲統計（不觸發瀏覽器渲染）
 * 採用 SHA-256 內容快取與修剪型精準 Optimal BBox（免三角網格化，對齊 BRepBndLib.AddOptimal）。
 */
export async function measureGroundTruthStepNode(stepPath: string): Promise<NodeStepGroundTruth> {
  const stepContent = fs.readFileSync(stepPath, 'utf8');
  const contentKey = createHash('sha256').update(stepContent).digest('hex');

  runtimeStats.calls++;
  const cached = stepTruthCache.get(contentKey);
  if (cached) {
    runtimeStats.cacheHits++;
    return cloneGroundTruth(cached);
  }
  runtimeStats.cacheMisses++;

  const report = inspectStepFileContent(stepContent);
  const oc = await getNodeOCCT();
  const scope = new OCCTScope();

  try {
    const shape = scope.track(readStepStream(oc, new Uint8Array(Buffer.from(stepContent, 'utf8'))));
    const props = scope.track(new oc.GProp_GProps_1());
    try {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
    }
    const volume = Math.abs(props.Mass());

    const bboxStart = performance.now();
    const bboxResult = computeExactOptimalBBox(oc, shape, scope);
    const bboxElapsed = performance.now() - bboxStart;

    runtimeStats.totalBBoxMs += bboxElapsed;
    runtimeStats.lastBBoxMs = bboxElapsed;
    runtimeStats.lastTotalFaces = bboxResult.stats.totalFaces;
    runtimeStats.lastEvaluatedFaces = bboxResult.stats.evaluatedFaces;
    runtimeStats.lastUsedWholeShapeFastExit = bboxResult.stats.usedWholeShapeFastExit;

    const result: NodeStepGroundTruth = {
      volume,
      report,
      boundingBox: {
        min: bboxResult.min,
        max: bboxResult.max,
        spanX: bboxResult.spanX,
        spanY: bboxResult.spanY,
        spanZ: bboxResult.spanZ,
      },
    };

    if (stepTruthCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = stepTruthCache.keys().next().value;
      if (oldestKey !== undefined) {
        stepTruthCache.delete(oldestKey);
      }
    }
    stepTruthCache.set(contentKey, cloneGroundTruth(result));

    return result;
  } finally {
    scope.dispose();
  }
}
