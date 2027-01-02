/**
 * OpenCASCADE.js CAD 幾何建模工作執行緒 (CAD Worker)
 * File: FreeWebCad/src/workers/cad/cad.worker.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律三：
 * 主執行緒（UI 層）嚴禁直接 import opencascade.js，所有幾何建模封裝於此。
 * 透過 Comlink 暴露 CADWorkerAPI，並以 Transferable ArrayBuffer 零拷貝傳遞網格。
 */

import * as Comlink from 'comlink';
import {
  CADWorkerAPI,
  AssemblyPartRegistrationResult,
  BRepMassProperties,
  TransferableMeshPayload,
  DAGRecomputeMetadata,
  DAGRepairedFeatureUpdate,
  WorkerMemoryTelemetry,
  ShellSandboxInputPayload,
  ShellSandboxFailureReason,
  ShellTransferFormat,
  StlExportOptions,
} from '../../types/worker-rpc';
import type { AssemblyPrimitiveSpec } from '../../types/assembly';
import {
  partShapeCache,
  createAssemblyPrimitiveShape,
  extractPartEntityCatalog,
  computeCachedBoundingBox,
} from './assembly/PartShapeCache';
import { computePrototypeLocalMassProps } from './assembly/massPropertiesKernel';
import {
  exportAssemblyStepWithOCCT,
  importAssemblyStepWithOCCT,
} from './assembly/stepAssemblyExchange';
import { ShapeRegistry as LocalShapeRegistry } from './ShapeRegistry';
import { DocumentTree, PartBody } from '../../types/document';
import {
  FeatureNode,
  SketchFeature,
  SolidCatalogEntry,
  isSolidFeature,
} from '../../types/features';
import {
  SketchEntity,
  type ContourRegion,
  type ContourResolveDiagnostics,
} from '../../types/sketch';
import { resolveSketchContours2D } from '../../utils/contourResolver2D';
import { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { initOCCT, isOCCTLoaded, getOC } from './OCCTLoader';
import { createBRepBuilder, createTopoDSCompound } from './occtCompat';
import { shapeRegistry } from './ShapeRegistry';
import { OCCTScope } from './OCCTScope';
import {
  DAGEngine,
} from './DAGEngine';
import {
  HeadlessTransactionEngine,
  type HeadlessAuditLogEntry,
  type HeadlessBatchOptions,
  type HeadlessBatchResult,
  type HeadlessErrorCode,
  type HeadlessModelInspection,
  type HeadlessModelInspectionOptions,
  type HeadlessRevisionId,
  type HeadlessRollbackResult,
  type HeadlessTransactionResult,
} from './headless';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import { makeWireFaces } from './operations/makeWireFace';
import {
  ensureCompoundConstructors,
} from './operations/makeTransform';
import {
  tesselateShape,
} from './operations/tesselate';
import { readBrepStream } from './io/brepReader';
import { loadStepToMesh } from './io/stepReader';
import { exportStepFromDoc } from './io/stepWriter';
import { exportStlFromDoc } from './io/stlWriter';
import {
  decodeShapeFromSandboxTransfer,
  encodeShapeForSandboxTransfer,
} from './operations/thickSolid/shellBinTransfer';

export { tesselateShape };

import {
  type SplitPreviewMeshPayload,
  runFeaturePreviewCore,
  evaluateDatumPreviewCore,
} from './previewCoordinator';
export { type SplitPreviewMeshPayload };
export function transferMeshPayload(payload: TransferableMeshPayload): TransferableMeshPayload {
  return Comlink.transfer(payload, [
    payload.facePositions.buffer,
    payload.faceNormals.buffer,
    payload.faceIndices.buffer,
    payload.faceIdMap.buffer,
    payload.edgePositions.buffer,
    payload.edgeIdMap.buffer,
    payload.vertexPositions.buffer,
  ]);
}

export function transferMeshPayloads(payloads: TransferableMeshPayload[]): TransferableMeshPayload[] {
  const buffers: Transferable[] = [];
  for (const p of payloads) {
    if (p.facePositions?.buffer) buffers.push(p.facePositions.buffer);
    if (p.faceNormals?.buffer) buffers.push(p.faceNormals.buffer);
    if (p.faceIndices?.buffer) buffers.push(p.faceIndices.buffer);
    if (p.faceIdMap?.buffer) buffers.push(p.faceIdMap.buffer);
    if (p.edgePositions?.buffer) buffers.push(p.edgePositions.buffer);
    if (p.edgeIdMap?.buffer) buffers.push(p.edgeIdMap.buffer);
    if (p.vertexPositions?.buffer) buffers.push(p.vertexPositions.buffer);
  }
  return Comlink.transfer(payloads, buffers);
}

const dagEngine = new DAGEngine(shapeRegistry);
let headlessEngine: HeadlessTransactionEngine | null = null;
let headlessSketchSolver: PlaneGCSSolver | null = null;

async function ensureHeadlessSketchSolver(): Promise<PlaneGCSSolver> {
  if (!headlessSketchSolver) {
    headlessSketchSolver = new PlaneGCSSolver();
  }
  await headlessSketchSolver.init();
  return headlessSketchSolver;
}

function isSketchOperationPayload(item: unknown): boolean {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return false;
  const rec = item as Record<string, unknown>;
  if (rec.type === 'SKETCH' || rec.type === 'GLOBAL_VARIABLE') return true;
  if (typeof rec.operation === 'object' && rec.operation !== null && !Array.isArray(rec.operation)) {
    const opType = (rec.operation as Record<string, unknown>).type;
    return opType === 'SKETCH' || opType === 'GLOBAL_VARIABLE';
  }
  return false;
}

function createEmptyMeshPayload(featureId: string = ''): TransferableMeshPayload {
  return {
    featureId,
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
    facePositions: new Float32Array(0),
    faceNormals: new Float32Array(0),
    faceIndices: new Uint32Array(0),
    faceIdMap: new Uint32Array(0),
    edgePositions: new Float32Array(0),
    edgeIdMap: new Uint32Array(0),
    vertexPositions: new Float32Array(0),
  };
}

/**
 * 智慧基底實體查找器 (Task 3.7 / P3-FAIL-03 修復)
 * 嚴格排除 SKETCH 與 DATUM_PLANE，從當前回溯棒以前的特徵倒序尋找最後一個未被抑制的有效 3D 實體
 */
export function resolveBaseSolidShape(
  activeBody: PartBody | undefined,
  rollbackIndex: number | undefined,
  activeFeatureId?: string,
  registry: { get(id: string): TopoDS_Shape | undefined } = shapeRegistry
): TopoDS_Shape | undefined {
  if (!activeBody) return undefined;
  const rIdx = rollbackIndex ?? -1;
  const effective = rIdx >= 0 ? activeBody.features.slice(0, rIdx + 1) : activeBody.features;

  // 若 activeFeatureId 已存在於清單中（編輯既有特徵模式），僅搜尋該特徵之前的節點
  const existingIdx = activeFeatureId ? effective.findIndex((f) => f.id === activeFeatureId) : -1;
  const searchLimit = existingIdx >= 0 ? existingIdx : effective.length;

  for (let i = searchLimit - 1; i >= 0; i--) {
    const f = effective[i];
    if (!f.isSuppressed && isSolidFeature(f)) {
      const s = registry.get(f.id);
      if (s && !s.IsNull()) return s;
    }
  }

  // 若特徵清單中未找到（例如外部直接指定 tipFeatureId 或單元測試中的 mockDoc），退回嘗試 activeBody.tipFeatureId
  // 僅在非編輯既有特徵（existingIdx < 0）時才退回至 tipFeatureId，避免在編輯首個實體時誤取其下游實體
  if (existingIdx < 0 && activeBody.tipFeatureId) {
    const isNonSolid = activeBody.features.some(
      (f) => f.id === activeBody.tipFeatureId && !isSolidFeature(f)
    );
    if (!isNonSolid) {
      const s = registry.get(activeBody.tipFeatureId);
      if (s && !s.IsNull()) return s;
    }
  }

  return undefined;
}

let latestPreviewSeq = 0;
let workerRecomputeCount = 0;

type ExtendedCADWorkerAPI = CADWorkerAPI & {
  rehydrateDocument(
    doc: DocumentTree,
    options?: { preservePrecomputedShells?: boolean }
  ): Promise<TransferableMeshPayload[]>;
  setShellSandboxEnforced(enforced: boolean): Promise<void>;
  injectPrecomputedShellResult(
    featureId: string,
    fingerprint: string,
    shapeBuffer: ArrayBuffer | null,
    format: ShellTransferFormat,
    errorMessage?: string,
    failureMeta?: { failureReason?: ShellSandboxFailureReason; timedOut?: boolean }
  ): Promise<void>;
};

const cadWorkerAPI: ExtendedCADWorkerAPI = {
  /**
   * 初始化 OpenCASCADE WASM 核心
   */
  async initKernel(wasmBinary?: ArrayBuffer, onProgress?: (progress: number) => void): Promise<boolean> {
    try {
      await initOCCT(wasmBinary, {
        onProgress: onProgress ? (progress: number) => onProgress(progress) : undefined,
      });
      return isOCCTLoaded();
    } catch (err) {
      console.error('cad.worker: initKernel failed:', err);
      throw err;
    }
  },

  /**
   * 依據 DocumentTree DAG 特徵序列執行重算，回傳網格清單
   * (由 Task 3.1 接入 DAGEngine 完整增量重算管線)
   */
  async recomputeDocument(doc: DocumentTree): Promise<TransferableMeshPayload[]> {
    latestPreviewSeq += 1;
    try {
      const oc = getOC();
      const payloads = dagEngine.recomputeDocument(doc, oc);
      workerRecomputeCount += 1;
      return transferMeshPayloads(payloads);
    } catch (err) {
      console.error('cad.worker: recomputeDocument error:', err);
      // 特徵重算非預期例外後備防護 (P13-BOUND-03)：
      // 嘗試自 ShapeRegistry 取出最近一個有效的實體形體網格，保證視埠渲染上游既有實體，防止視埠模型蒸發黑屏
      try {
        const oc = getOC();
        const activeBody = doc.bodies.find((b) => b.id === doc.activeBodyId) ?? doc.bodies[0];
        const lastSolid = resolveBaseSolidShape(activeBody, doc.rollbackIndex);
        if (lastSolid && !lastSolid.IsNull()) {
          const fallbackFeatureId = activeBody?.tipFeatureId ?? 'fallback-solid';
          const fallbackPayload = tesselateShape(oc, lastSolid, fallbackFeatureId, {
            quality: 'QUALITY',
          });
          return transferMeshPayloads([fallbackPayload]);
        }
      } catch (fallbackErr) {
        console.warn('cad.worker: fallback mesh generation failed:', fallbackErr);
      }
      return [];
    }
  },

  /**
   * 雙 Worker 熱回收後之文件快速重水合
   */
  async rehydrateDocument(
    doc: DocumentTree,
    options?: { preservePrecomputedShells?: boolean }
  ): Promise<TransferableMeshPayload[]> {
    const preserve = Boolean(options?.preservePrecomputedShells);
    if (!preserve) {
      dagEngine.clearFingerprints();
      dagEngine.clearFeatureTools();
      dagEngine.clearPrecomputedShellResults();
      shapeRegistry.clear();
    }
    return this.recomputeDocument(doc);
  },

  /**
   * 控制是否強制所有 THICK_SOLID 僅能透過隔離沙盒執行（啟用後主 Worker 嚴禁直呼 makeThickSolid）
   */
  async setShellSandboxEnforced(enforced: boolean): Promise<void> {
    dagEngine.setShellSandboxEnforced(Boolean(enforced));
  },

  /**
   * 回報當前 WASM Heap 與幾何快取記憶體遙測
   */
  async getMemoryTelemetry(): Promise<WorkerMemoryTelemetry> {
    let wasmHeapBytes = 0;
    if (isOCCTLoaded()) {
      const oc = getOC() as OpenCascadeInstance & { HEAPU8?: Uint8Array };
      wasmHeapBytes = oc.HEAPU8?.byteLength ?? 0;
    }
    const lastDoc = dagEngine.getLastDocument();
    let solidRegistryCount = 0;
    if (lastDoc) {
      for (const body of lastDoc.bodies) {
        solidRegistryCount += dagEngine.getSolidCatalog(body.id).length;
      }
    }
    return {
      wasmHeapBytes,
      cachedShapeCount: shapeRegistry.size,
      solidRegistryCount,
      recomputeCount: workerRecomputeCount,
    };
  },

  /**
   * 特徵建立/編輯即時預覽 (產生黃色半透明網格，不寫入 ShapeRegistry 快取)
   * 內建 Latest-wins 預覽序號防阻塞保護 (Edge Case D)：若佇列已有更新請求則略過舊請求
   */
  async generateFeaturePreview(
    doc: DocumentTree,
    activeFeature: FeatureNode,
    requestSeq?: number
  ): Promise<TransferableMeshPayload | null> {
    const myPreviewSeq = requestSeq !== undefined ? requestSeq : ++latestPreviewSeq;
    if (myPreviewSeq < latestPreviewSeq) {
      return null;
    }
    latestPreviewSeq = myPreviewSeq;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (myPreviewSeq < latestPreviewSeq) {
      return null;
    }

    try {
      return runFeaturePreviewCore(doc, activeFeature, dagEngine, resolveBaseSolidShape, transferMeshPayload);
    } catch (err) {
      console.warn('cad.worker: generateFeaturePreview failed:', err);
      return null;
    }
  },

  /**
   * 預覽計算參考基準幾何 (基準軸 / 基準點 / 局部座標系) 之空間姿態
   */
  async evaluateDatumPreview(
    doc: DocumentTree,
    activeFeature: FeatureNode
  ): Promise<DAGRepairedFeatureUpdate | null> {
    try {
      return evaluateDatumPreviewCore(doc, activeFeature, resolveBaseSolidShape);
    } catch (err) {
      console.warn('cad.worker: evaluateDatumPreview failed:', err);
      return null;
    }
  },
  /**
   * 從 .brp 二進位串流還原實體並網格化
   */
  async loadBrepStream(featureId: string, brepBuffer: ArrayBuffer): Promise<TransferableMeshPayload> {
    try {
      const oc = getOC();
      const payload = readBrepStream(oc, featureId, brepBuffer, true);
      return transferMeshPayload(payload);
    } catch (err) {
      console.error(`cad.worker: loadBrepStream failed for ${featureId}:`, err);
      const empty = createEmptyMeshPayload(featureId);
      return transferMeshPayload(empty);
    }
  },

  /**
   * 從 STEP 檔案串流還原實體並網格化
   */
  async loadStepStream(featureId: string, stepBuffer: ArrayBuffer): Promise<TransferableMeshPayload> {
    try {
      const oc = getOC();
      const payload = loadStepToMesh(oc, featureId, stepBuffer, true);
      return transferMeshPayload(payload);
    } catch (err) {
      console.error(`cad.worker: loadStepStream failed for ${featureId}:`, err);
      const empty = createEmptyMeshPayload(featureId);
      return transferMeshPayload(empty);
    }
  },

  /**
   * 匯出 STEP AP214 實體檔案
   */
  async exportSTEP(doc: DocumentTree): Promise<ArrayBuffer> {
    try {
      const oc = getOC();
      const stepBytes = exportStepFromDoc(oc, doc);
      const buf = stepBytes.buffer.slice(
        stepBytes.byteOffset,
        stepBytes.byteOffset + stepBytes.byteLength
      ) as ArrayBuffer;
      return buf;
    } catch (err) {
      console.error('cad.worker: exportSTEP failed:', err);
      return new ArrayBuffer(0);
    }
  },

  /**
   * 匯出 STL 二進位網格檔案（含前後雙重驗證、版本核實與開放曲面守衛）
   */
  async exportSTL(
    doc: DocumentTree,
    linearDeflection: number,
    options?: StlExportOptions
  ): Promise<ArrayBuffer> {
    const oc = getOC();
    ensureCompoundConstructors(oc);
    const lastMeta = dagEngine.getLastRecomputeMetadata();
    const lastDoc = dagEngine.getLastDocument();
    const currentVersion = lastMeta?.recomputeVersion ?? dagEngine.getRecomputeVersion();
    const solidKeysByBodyId: Record<string, string[]> = {};
    for (const body of doc.bodies) {
      solidKeysByBodyId[body.id] = dagEngine.getSolidCatalog(body.id).map((s) => s.solidKey);
    }
    const buf = exportStlFromDoc(oc, doc, linearDeflection, {
      ...options,
      documentId: doc.id,
      lastDocumentId: lastDoc?.id,
      isGeometryStale:
        options?.isGeometryStale === true || lastMeta?.isGeometryStale === true,
      currentRecomputeVersion: currentVersion,
      solidKeysByBodyId,
      requireSolid: true,
    });
    return Comlink.transfer(buf, [buf]);
  },

  /**
   * 查詢指定 Body 當前持久化多實體目錄
   */
  async getSolidCatalog(bodyId: string): Promise<SolidCatalogEntry[]> {
    return dagEngine.getSolidCatalog(bodyId);
  },

  /**
   * 匯出指定 Body 內單一 solidKey 為獨立 STEP AP214 ArrayBuffer（Comlink 零拷貝傳輸）
   */
  async exportSolidSTEP(bodyId: string, solidKey: string): Promise<ArrayBuffer> {
    const oc = getOC();
    ensureCompoundConstructors(oc);
    const buf = dagEngine.exportSolidSTEP(bodyId, solidKey, oc);
    return Comlink.transfer(buf, [buf]);
  },

  /**
   * 匯出指定 Body 內單一 solidKey 為獨立 Binary STL ArrayBuffer（Comlink 零拷貝傳輸，含前後雙重驗證與版本核實）
   */
  async exportSolidSTL(
    bodyId: string,
    solidKey: string,
    linearDeflection: number,
    options?: StlExportOptions
  ): Promise<ArrayBuffer> {
    const oc = getOC();
    ensureCompoundConstructors(oc);
    const buf = dagEngine.exportSolidSTL(bodyId, solidKey, linearDeflection, oc, options);
    return Comlink.transfer(buf, [buf]);
  },

  /**
   * 將草圖圖元轉為 TopoDS_Wire / TopoDS_Face，存入 ShapeRegistry 並細分回傳網格
   */
  async tessellateSketchProfile(
    sketchId: string,
    entities: Record<string, SketchEntity>,
    plane: SketchPlaneDefinition
  ): Promise<TransferableMeshPayload> {
    try {
      const oc = getOC();
      ensureCompoundConstructors(oc);
      const scope = new OCCTScope();
      try {
        const faces = makeWireFaces(oc, entities, plane, scope);
        if (faces.length === 0) {
          const empty = createEmptyMeshPayload(sketchId);
          return transferMeshPayload(empty);
        }

        let compoundOrFace: TopoDS_Shape;
        if (faces.length === 1) {
          compoundOrFace = faces[0];
          scope.untrack(compoundOrFace);
        } else {
          const compBuilder = scope.track(createBRepBuilder(oc));
          const comp = scope.track(createTopoDSCompound(oc));
          compBuilder.MakeCompound(comp);
          for (const face of faces) {
            compBuilder.Add(comp, face);
            scope.untrack(face);
          }
          scope.untrack(comp);
          compoundOrFace = comp;
        }

        // 存入 ShapeRegistry 快取池
        shapeRegistry.set(sketchId, compoundOrFace);

        // 細分形體回傳網格
        const payload = tesselateShape(oc, compoundOrFace, sketchId);
        return transferMeshPayload(payload);
      } finally {
        scope.dispose();
      }
    } catch (err) {
      console.error(`cad.worker: tessellateSketchProfile failed for ${sketchId}:`, err);
      const empty = createEmptyMeshPayload(sketchId);
      return transferMeshPayload(empty);
    }
  },

  /**
   * 解析草圖所有閉合輪廓區域（純 2D 拓撲計算，支援以 sketchId 查詢最新文件或直接傳入 entities）
   */
  async resolveSketchContours(
    sketchIdOrEntities: string | SketchEntity[] | Record<string, SketchEntity>,
    entitiesArg?: SketchEntity[] | Record<string, SketchEntity>
  ): Promise<{ regions: ContourRegion[]; diagnostics: ContourResolveDiagnostics }> {
    let targetEntities = entitiesArg;
    if (typeof sketchIdOrEntities === 'string') {
      if (!targetEntities) {
        const lastDoc = dagEngine.getLastDocument();
        const sk = lastDoc?.bodies
          .flatMap((b) => b.features)
          .find((f): f is SketchFeature => f.type === 'SKETCH' && f.id === sketchIdOrEntities);
        if (!sk) {
          throw new Error(`resolveSketchContours: 找不到草圖 (${sketchIdOrEntities})`);
        }
        targetEntities = sk.entities;
      }
    } else {
      targetEntities = sketchIdOrEntities;
    }
    return resolveSketchContours2D(targetEntities ?? {});
  },

  /**
   * 釋放指定特徵的形體快取與工具體快取
   */
  async disposeFeatureShape(featureId: string): Promise<void> {
    shapeRegistry.delete(featureId);
    dagEngine.deleteFeatureTool(featureId);
  },

  /**
   * 釋放所有特徵快取形體與工具體快取
   */
  async disposeAll(): Promise<void> {
    headlessEngine?.dispose();
    headlessEngine = null;
    shapeRegistry.clear();
    dagEngine.clearFeatureTools();
    dagEngine.clearFingerprints();
    dagEngine.clearPrecomputedShellResults();
    dagEngine.clearDocumentContext();
    dagEngine.resetStats();
  },

  /**
   * 取得最近一次 recomputeDocument 之 TNP 修復元資料與實體 Tip ID
   */
  async getLastRecomputeMetadata(): Promise<DAGRecomputeMetadata | null> {
    return dagEngine.getLastRecomputeMetadata();
  },

  /**
   * 查詢指定特徵（預設為當前實體 Tip）之精確 OCCT B-Rep 體積與表面積
   */
  async getBRepMassProperties(featureId?: string): Promise<BRepMassProperties | null> {
    if (!isOCCTLoaded()) return null;
    const oc = getOC();
    let targetId = featureId;
    if (!targetId) {
      const lastDoc = dagEngine.getLastDocument();
      const activeBody =
        lastDoc?.bodies.find((b) => b.id === lastDoc.activeBodyId) ?? lastDoc?.bodies[0];
      targetId = activeBody?.tipFeatureId ?? undefined;
    }
    if (!targetId) return null;
    const shape = shapeRegistry.get(targetId);
    if (!shape || shape.IsNull()) return null;

    const scope = new OCCTScope();
    try {
      const volProps = scope.track(new oc.GProp_GProps_1());
      try {
        oc.BRepGProp.VolumeProperties_1(shape, volProps, false, false, false);
      } catch {
        oc.BRepGProp.VolumeProperties_1(shape, volProps, false, false);
      }
      const surfProps = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(shape, surfProps, false, false);
      const volume = Math.abs(volProps.Mass());
      const surfaceArea = Math.abs(surfProps.Mass());
      if (!Number.isFinite(volume) || !Number.isFinite(surfaceArea)) return null;
      return { volume, surfaceArea };
    } catch (err) {
      console.warn(`cad.worker: getBRepMassProperties failed for ${targetId}:`, err);
      return null;
    } finally {
      scope.dispose();
    }
  },

  /**
   * Sprint 1: 擷取抽殼上游基底實體之無網格二進位流與 0-based 開口面索引供隔離沙盒執行
   */
  async prepareShellSandboxInput(
    doc: DocumentTree,
    targetFeature: FeatureNode
  ): Promise<ShellSandboxInputPayload | null> {
    if (!isOCCTLoaded()) return null;
    const oc = getOC();
    const payload = dagEngine.prepareShellSandboxInput(doc, targetFeature, oc);
    if (!payload) return null;
    return Comlink.transfer(payload, [payload.shapeBuffer]);
  },

  /**
   * Sprint 1: 接收隔離抽殼沙盒產出之無網格二進位實體流（或錯誤訊息）並注入主狀態 DAGEngine
   */
  async injectPrecomputedShellResult(
    featureId: string,
    fingerprint: string,
    shapeBuffer: ArrayBuffer | null,
    format: ShellTransferFormat,
    errorMessage?: string,
    failureMeta?: { failureReason?: ShellSandboxFailureReason; timedOut?: boolean }
  ): Promise<void> {
    if (!isOCCTLoaded()) return;
    if (!shapeBuffer || shapeBuffer.byteLength === 0 || errorMessage) {
      dagEngine.setPrecomputedShellResult(
        featureId,
        fingerprint,
        null,
        errorMessage ?? '隔離抽殼沙盒未回傳有效幾何形體',
        failureMeta
      );
      return;
    }
    const oc = getOC();
    const scope = new OCCTScope();
    try {
      const shape = decodeShapeFromSandboxTransfer(oc, shapeBuffer, format, scope);
      scope.untrack(shape);
      dagEngine.setPrecomputedShellResult(featureId, fingerprint, shape);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      dagEngine.setPrecomputedShellResult(featureId, fingerprint, null, msg, failureMeta);
    } finally {
      scope.dispose();
    }
  },

  /**
   * 初始化完全隔離之 Headless Session（獨立 ShapeRegistry 與 DAGEngine，不影響 UI 主狀態）
   */
  async initHeadlessSession(
    doc: DocumentTree
  ): Promise<{ revision: HeadlessRevisionId; inspection: HeadlessModelInspection | null }> {
    if (!isOCCTLoaded()) {
      throw new Error('CAD kernel is not initialized. Call initKernel() first.');
    }
    headlessEngine?.dispose();
    headlessEngine = new HeadlessTransactionEngine({
      oc: getOC(),
      initialDoc: doc,
      ...(headlessSketchSolver ? { sketchSolver: headlessSketchSolver } : {}),
    });
    return {
      revision: headlessEngine.getCurrentRevision(),
      inspection: headlessEngine.inspectModel(),
    };
  },

  /**
   * 唯讀檢視隔離 Headless Session 當前實體拓撲與持久參照
   */
  async inspectHeadlessModel(
    bodyId?: string,
    options?: HeadlessModelInspectionOptions
  ): Promise<HeadlessModelInspection | null> {
    if (!headlessEngine || !isOCCTLoaded()) return null;
    return headlessEngine.inspectModel(bodyId, options);
  },

  /**
   * 執行 Headless AI 指令（PREVIEW / COMMIT）
   */
  async executeHeadlessCommand(rawCommand: unknown): Promise<HeadlessTransactionResult> {
    if (!headlessEngine || !isOCCTLoaded()) {
      const raw =
        typeof rawCommand === 'object' && rawCommand !== null && !Array.isArray(rawCommand)
          ? (rawCommand as Record<string, unknown>)
          : null;
      return {
        ok: false,
        mode: raw?.mode === 'COMMIT' ? 'COMMIT' : 'PREVIEW',
        commandId: typeof raw?.commandId === 'string' ? raw.commandId : '',
        baseRevision: typeof raw?.baseRevision === 'string' ? raw.baseRevision : '',
        newRevision: '',
        error: {
          code: 'PRECHECK_FAILED',
          message: 'Headless session is not initialized. Call initHeadlessSession() first.',
        },
        rolledBack: false,
      };
    }
    if (isSketchOperationPayload(rawCommand)) {
      headlessEngine.setSketchSolver(await ensureHeadlessSketchSolver());
    }
    return headlessEngine.execute(rawCommand);
  },

  /**
   * 批次執行多筆 Headless AI 指令（支援自動串接版本與失敗整批回滾）
   */
  async executeHeadlessBatch(
    commands: readonly unknown[],
    options?: HeadlessBatchOptions
  ): Promise<HeadlessBatchResult> {
    if (!headlessEngine || !isOCCTLoaded()) {
      return {
        ok: false,
        startRevision: '',
        finalRevision: '',
        rolledBack: false,
        results: [],
        error: {
          code: 'PRECHECK_FAILED',
          message: 'Headless session is not initialized. Call initHeadlessSession() first.',
        },
      };
    }
    if (commands.some(isSketchOperationPayload)) {
      headlessEngine.setSketchSolver(await ensureHeadlessSketchSolver());
    }
    return headlessEngine.executeBatch(commands, options);
  },

  /**
   * 將隔離 Headless Session 回滾至指定版本
   */
  async rollbackHeadlessSession(
    targetRevision: HeadlessRevisionId
  ): Promise<HeadlessRollbackResult> {
    if (!headlessEngine || !isOCCTLoaded()) {
      return {
        ok: false,
        revision: '',
        error: {
          code: 'ROLLBACK_FAILED',
          message: 'Headless session is not initialized. Call initHeadlessSession() first.',
        },
      };
    }
    return headlessEngine.rollbackTo(targetRevision);
  },

  /**
   * 讀取隔離 Headless Session 之不可變交易稽核日誌
   */
  async getHeadlessAuditLog(): Promise<readonly HeadlessAuditLogEntry[]> {
    if (!headlessEngine) {
      return [];
    }
    return headlessEngine.getAuditLog();
  },

  /**
   * 自隔離 Headless Session 經 Evidence Gate 驗證後匯出 STEP AP214（Comlink 零拷貝傳輸）
   */
  async exportHeadlessSTEP(bodyId?: string): Promise<ArrayBuffer> {
    if (!headlessEngine || !isOCCTLoaded()) {
      throw new Error('Headless session is not initialized. Call initHeadlessSession() first.');
    }
    const result = headlessEngine.exportSTEP(bodyId);
    if (!result.ok) {
      throw new Error(`[${result.errorCode}] ${result.message}`);
    }
    const buf = result.data.buffer.slice(
      result.data.byteOffset,
      result.data.byteOffset + result.data.byteLength
    ) as ArrayBuffer;
    return Comlink.transfer(buf, [buf]);
  },

  /**
   * 自隔離 Headless Session 經 Evidence Gate 驗證後匯出 Binary STL（Comlink 零拷貝傳輸）
   */
  async exportHeadlessSTL(
    bodyId?: string,
    linearDeflection?: number
  ): Promise<ArrayBuffer> {
    if (!headlessEngine || !isOCCTLoaded()) {
      throw new Error('Headless session is not initialized. Call initHeadlessSession() first.');
    }
    ensureCompoundConstructors(getOC());
    const result = headlessEngine.exportSTL(bodyId, linearDeflection);
    if (!result.ok) {
      throw new Error(`[${result.errorCode}] ${result.message}`);
    }
    return Comlink.transfer(result.data, [result.data]);
  },

  /**
   * 自隔離 Headless Session 經 Evidence Gate 驗證後匯出 .wcad 參數化專案檔（Comlink 零拷貝傳輸）
   */
  async exportHeadlessWCAD(
    bodyId?: string,
    options?: { includeMeshCache?: boolean }
  ): Promise<ArrayBuffer> {
    if (!headlessEngine || !isOCCTLoaded()) {
      throw new Error('Headless session is not initialized. Call initHeadlessSession() first.');
    }
    const result = headlessEngine.exportWCAD(bodyId, options);
    if (!result.ok) {
      throw new Error(`[${result.errorCode}] ${result.message}`);
    }
    const buf = result.data.buffer.slice(
      result.data.byteOffset,
      result.data.byteOffset + result.data.byteLength
    ) as ArrayBuffer;
    return Comlink.transfer(buf, [buf]);
  },

  /**
   * 於完全隔離之臨時 HeadlessTransactionEngine 執行 PART_JSON 操作，回傳產出的 DocumentTree。
   * 絕不修改全域 headlessEngine 或 UI 主文件，並於 finally 釋放所有臨時 OCCT Shape。
   */
  async buildHeadlessPartDocument(
    baseDoc: DocumentTree,
    operations: readonly unknown[]
  ): Promise<
    | { ok: true; document: DocumentTree }
    | {
        ok: false;
        failedStepIndex?: number;
        error: {
          code: HeadlessErrorCode;
          message: string;
          issues?: Array<{ path: string; code: string; message: string }>;
          details?: Record<string, unknown>;
        };
      }
  > {
    if (!isOCCTLoaded()) {
      await initOCCT();
    }
    const oc = getOC();
    ensureCompoundConstructors(oc);

    const tempEngine = new HeadlessTransactionEngine({
      oc,
      initialDoc: baseDoc,
      ...(operations.some(isSketchOperationPayload)
        ? { sketchSolver: await ensureHeadlessSketchSolver() }
        : {}),
    });
    try {
      const startRev = tempEngine.getCurrentRevision();
      const envelopes = operations.map((item, idx) => {
        if (
          typeof item === 'object' &&
          item !== null &&
          !Array.isArray(item) &&
          'operation' in item
        ) {
          const rec = item as Record<string, unknown>;
          return {
            ...rec,
            schemaVersion: rec.schemaVersion ?? '1.0',
            commandId:
              typeof rec.commandId === 'string' && rec.commandId.trim().length > 0
                ? rec.commandId
                : `part-op-${idx + 1}`,
            baseRevision: startRev,
            mode: 'COMMIT',
          };
        }
        return {
          schemaVersion: '1.0',
          commandId: `part-op-${idx + 1}`,
          baseRevision: startRev,
          mode: 'COMMIT',
          operation: item,
        };
      });

      const batchResult = tempEngine.executeBatch(envelopes, {
        atomic: true,
        autoChainRevision: true,
      });

      if (!batchResult.ok) {
        const err = batchResult.error ?? {
          code: 'KERNEL_EXECUTION_FAILED' as const,
          message: 'Isolated PART_JSON batch failed.',
        };
        return {
          ok: false,
          failedStepIndex: batchResult.failedStepIndex,
          error: {
            code: err.code,
            message: err.message,
            ...(err.issues ? { issues: err.issues } : {}),
            ...(err.details ? { details: err.details } : {}),
          },
        };
      }

      const builtDoc = JSON.parse(JSON.stringify(tempEngine.getCurrentDocument())) as DocumentTree;
      return { ok: true, document: builtDoc };
    } finally {
      tempEngine.dispose();
    }
  },

  // Phase 4A: Assembly PartShapeCache RPC
  async registerAssemblyPartFromPrimitive(
    contentHash: string,
    partId: string,
    spec: AssemblyPrimitiveSpec
  ): Promise<AssemblyPartRegistrationResult> {
    if (!isOCCTLoaded()) {
      await initOCCT();
    }
    const oc = getOC();
    ensureCompoundConstructors(oc);
    const scope = new OCCTScope();
    try {
      const existing = partShapeCache.get(contentHash);
      if (existing) {
        partShapeCache.acquire(contentHash);
        const meshPayload = tesselateShape(oc, existing.protoShape, partId, undefined, undefined, {
          quality: 'QUALITY',
        });
        const localMassProps = computePrototypeLocalMassProps(oc, existing.protoShape, scope);
        const res: AssemblyPartRegistrationResult = {
          contentHash,
          partId,
          boundingBox: existing.boundingBox,
          entityCatalog: existing.entityCatalog,
          meshPayload,
          localMassProps,
        };
        return Comlink.transfer(res, [
          meshPayload.facePositions.buffer,
          meshPayload.faceNormals.buffer,
          meshPayload.faceIndices.buffer,
          meshPayload.faceIdMap.buffer,
          meshPayload.edgePositions.buffer,
          meshPayload.edgeIdMap.buffer,
          meshPayload.vertexPositions.buffer,
        ]);
      }

      const shape = createAssemblyPrimitiveShape(oc, spec, scope);
      const boundingBox = computeCachedBoundingBox(oc, shape, scope);
      const entityCatalog = extractPartEntityCatalog(oc, shape, partId, scope);
      const localMassProps = computePrototypeLocalMassProps(oc, shape, scope);
      const meshPayload = tesselateShape(oc, shape, partId, undefined, undefined, {
        quality: 'QUALITY',
      });
      partShapeCache.put(contentHash, shape, boundingBox, entityCatalog);

      const res: AssemblyPartRegistrationResult = {
        contentHash,
        partId,
        boundingBox,
        entityCatalog,
        meshPayload,
        localMassProps,
      };
      return Comlink.transfer(res, [
        meshPayload.facePositions.buffer,
        meshPayload.faceNormals.buffer,
        meshPayload.faceIndices.buffer,
        meshPayload.faceIdMap.buffer,
        meshPayload.edgePositions.buffer,
        meshPayload.edgeIdMap.buffer,
        meshPayload.vertexPositions.buffer,
      ]);
    } finally {
      scope.dispose();
    }
  },

  async registerAssemblyPartFromDoc(
    contentHash: string,
    partId: string,
    doc: DocumentTree
  ): Promise<AssemblyPartRegistrationResult> {
    if (!isOCCTLoaded()) {
      await initOCCT();
    }
    const oc = getOC();
    ensureCompoundConstructors(oc);
    const scope = new OCCTScope();
    const tempRegistry = new LocalShapeRegistry();
    try {
      const tempDag = new DAGEngine(tempRegistry);
      tempDag.recomputeDocument(doc, oc);
      const activeBody = doc.bodies.find((b) => b.id === doc.activeBodyId) ?? doc.bodies[0];
      const tipId = activeBody?.tipFeatureId;
      const tipShape = tipId ? tempRegistry.get(tipId) : undefined;
      if (!tipShape || tipShape.IsNull()) {
        throw new Error(`registerAssemblyPartFromDoc: no valid tip solid for ${partId}`);
      }
      if (!oc.BRepBuilderAPI_Copy_2) {
        throw new Error('registerAssemblyPartFromDoc: BRepBuilderAPI_Copy_2 unavailable');
      }
      // 複製引用至獨立長期 Handle，避免 tempRegistry.clear() 刪除已快取之 Shape
      const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(tipShape, true, false));
      const persistentShape = copier.Shape();
      const boundingBox = computeCachedBoundingBox(oc, persistentShape, scope);
      const entityCatalog = extractPartEntityCatalog(oc, persistentShape, partId, scope);
      const localMassProps = computePrototypeLocalMassProps(oc, persistentShape, scope);
      const meshPayload = tesselateShape(oc, persistentShape, partId, undefined, undefined, {
        quality: 'QUALITY',
      });
      partShapeCache.put(contentHash, persistentShape, boundingBox, entityCatalog);

      const res: AssemblyPartRegistrationResult = {
        contentHash,
        partId,
        boundingBox,
        entityCatalog,
        meshPayload,
        localMassProps,
      };
      return Comlink.transfer(res, [
        meshPayload.facePositions.buffer,
        meshPayload.faceNormals.buffer,
        meshPayload.faceIndices.buffer,
        meshPayload.faceIdMap.buffer,
        meshPayload.edgePositions.buffer,
        meshPayload.edgeIdMap.buffer,
        meshPayload.vertexPositions.buffer,
      ]);
    } finally {
      tempRegistry.clear();
      scope.dispose();
    }
  },

  async registerAssemblyPartFromStep(
    contentHash: string,
    partId: string,
    stepBuffer: ArrayBuffer
  ): Promise<AssemblyPartRegistrationResult> {
    if (!isOCCTLoaded()) {
      await initOCCT();
    }
    const oc = getOC();
    ensureCompoundConstructors(oc);
    const scope = new OCCTScope();
    try {
      const meshResult = loadStepToMesh(oc, partId, stepBuffer, true);
      const importedShape = shapeRegistry.get(partId);
      if (!importedShape || importedShape.IsNull()) {
        throw new Error(`registerAssemblyPartFromStep: failed to load STEP for ${partId}`);
      }
      if (!oc.BRepBuilderAPI_Copy_2) {
        throw new Error('registerAssemblyPartFromStep: BRepBuilderAPI_Copy_2 unavailable');
      }
      const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(importedShape, true, false));
      const persistentShape = copier.Shape();
      shapeRegistry.delete(partId);

      const boundingBox = computeCachedBoundingBox(oc, persistentShape, scope);
      const entityCatalog = extractPartEntityCatalog(oc, persistentShape, partId, scope);
      const localMassProps = computePrototypeLocalMassProps(oc, persistentShape, scope);
      partShapeCache.put(contentHash, persistentShape, boundingBox, entityCatalog);

      const res: AssemblyPartRegistrationResult = {
        contentHash,
        partId,
        boundingBox,
        entityCatalog,
        meshPayload: meshResult,
        localMassProps,
      };
      return Comlink.transfer(res, [
        meshResult.facePositions.buffer,
        meshResult.faceNormals.buffer,
        meshResult.faceIndices.buffer,
        meshResult.faceIdMap.buffer,
        meshResult.edgePositions.buffer,
        meshResult.edgeIdMap.buffer,
        meshResult.vertexPositions.buffer,
      ]);
    } finally {
      scope.dispose();
    }
  },

  async registerAssemblyPartFromActiveBody(
    contentHash: string,
    partId: string,
    bodyId?: string
  ): Promise<AssemblyPartRegistrationResult> {
    if (!isOCCTLoaded()) {
      await initOCCT();
    }
    const oc = getOC();
    ensureCompoundConstructors(oc);
    const scope = new OCCTScope();
    try {
      const candidateKey = bodyId ? `${bodyId}` : undefined;
      let sourceShape = candidateKey ? shapeRegistry.get(candidateKey) : undefined;
      if (!sourceShape) {
        const allKeys = Array.from(shapeRegistry.keys());
        for (let i = allKeys.length - 1; i >= 0; i--) {
          const k = allKeys[i];
          if (!k.toLowerCase().includes('sketch') && !k.toLowerCase().includes('datum')) {
            const s = shapeRegistry.get(k);
            if (s && !s.IsNull()) {
              sourceShape = s;
              break;
            }
          }
        }
      }
      if (!sourceShape || sourceShape.IsNull()) {
        throw new Error(`registerAssemblyPartFromActiveBody: no active solid found`);
      }
      if (!oc.BRepBuilderAPI_Copy_2) {
        throw new Error('registerAssemblyPartFromActiveBody: BRepBuilderAPI_Copy_2 unavailable');
      }
      const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(sourceShape, true, false));
      const persistentShape = copier.Shape();
      const boundingBox = computeCachedBoundingBox(oc, persistentShape, scope);
      const entityCatalog = extractPartEntityCatalog(oc, persistentShape, partId, scope);
      const localMassProps = computePrototypeLocalMassProps(oc, persistentShape, scope);
      const meshPayload = tesselateShape(oc, persistentShape, partId, undefined, undefined, {
        quality: 'QUALITY',
      });
      partShapeCache.put(contentHash, persistentShape, boundingBox, entityCatalog);

      const res: AssemblyPartRegistrationResult = {
        contentHash,
        partId,
        boundingBox,
        entityCatalog,
        meshPayload,
        localMassProps,
      };
      return Comlink.transfer(res, [
        meshPayload.facePositions.buffer,
        meshPayload.faceNormals.buffer,
        meshPayload.faceIndices.buffer,
        meshPayload.faceIdMap.buffer,
        meshPayload.edgePositions.buffer,
        meshPayload.edgeIdMap.buffer,
        meshPayload.vertexPositions.buffer,
      ]);
    } finally {
      scope.dispose();
    }
  },

  async releaseAssemblyPart(contentHash: string): Promise<void> {
    partShapeCache.release(contentHash);
  },

  async exportAssemblyPrototypeBin(
    contentHash: string
  ): Promise<{ format: ShellTransferFormat; buffer: ArrayBuffer } | null> {
    if (!isOCCTLoaded()) {
      await initOCCT();
    }
    const entry = partShapeCache.get(contentHash);
    if (!entry) return null;
    const oc = getOC();
    const scope = new OCCTScope();
    try {
      const encoded = encodeShapeForSandboxTransfer(oc, entry.protoShape, scope);
      return Comlink.transfer(
        { format: encoded.format, buffer: encoded.buffer },
        [encoded.buffer]
      );
    } finally {
      scope.dispose();
    }
  },

  async getAssemblyPartCacheStats() {
    return partShapeCache.getStats();
  },

  async clearAssemblyPartCache(): Promise<void> {
    partShapeCache.clear();
  },

  async exportAssemblyStep(request) {
    if (!isOCCTLoaded()) {
      await initOCCT();
    }
    const oc = getOC();
    return exportAssemblyStepWithOCCT(oc, request);
  },

  async importAssemblyStep(stepText, options) {
    if (!isOCCTLoaded()) {
      await initOCCT();
    }
    const oc = getOC();
    const res = importAssemblyStepWithOCCT(oc, stepText, options);
    return {
      backend: res.backend,
      schema: res.parsed.schema,
      productNames: res.parsed.productNames,
      instanceCount: res.parsed.instances.length,
      nodeCount: res.parsed.nodes.length,
      solidCount: res.solidCount,
      centroidMm: res.centroidMm,
      warnings: res.parsed.warnings,
    };
  },
};

if (typeof self !== 'undefined' && 'addEventListener' in self) {
  Comlink.expose(cadWorkerAPI);
}

export { cadWorkerAPI };
export type CADWorkerType = typeof cadWorkerAPI;
