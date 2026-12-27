/**
 * 組合件統一控制器 (AssemblyController)
 * File: FreeWebCad/src/utils/assemblyController.ts
 *
 * 協調 useAssemblyStore、CAD Worker (PartShapeCache)、Assembly Solver Worker (純 TS 6-DOF)
 * 以及 .wcasm 讀寫。於 Vitest Node 無 Worker 環境下自動回退至同執行緒純 TS KinematicSolver。
 */

import { useAssemblyStore } from '../store/useAssemblyStore';
import { useUIStore } from '../store/useUIStore';
import type {
  AssemblyComponentInstance,
  AssemblyDatumEntity,
  AssemblyInterferenceReport,
  AssemblyMate,
  AssemblyPartPrototype,
  AssemblyPrimitiveSpec,
  AssemblySolveResponse,
  InterferencePairReport,
  MateAlignment,
  MateTarget,
  MateType,
  WidthMateMode,
} from '../types/assembly';
import type { DocumentTree } from '../types/document';
import type { Matrix4x4, Placement } from '../types/math';
import { sha256Hex } from '../io/wcasm/sha256';
import { WCASMWriter } from '../io/wcasm/WCASMWriter';
import { WCASMReader } from '../io/wcasm/WCASMReader';
import { assertNoAssemblyCycle } from '../io/wcasm/assemblyDagGuard';
import { solveAssembly as solveAssemblySync } from '../workers/assembly/KinematicSolver';
import { initializeMechanicalMateRef } from '../workers/assembly/advancedMateResiduals';
import { findBroadPhaseCandidatePairs } from './interferenceBroadPhase';
import { workerPool } from '../workers/workerPool';
import {
  IDENTITY_PLACEMENT,
  cloneMatrix4x4,
  clonePlacement,
  computeTransformedBoundingBox,
  matrix4x4ToPlacement,
  placementToMatrix4x4,
} from './assemblyMath';
import {
  mat3Mul,
  mat3MulTransposeVec,
  mat3ToQuat,
  mat3Transpose,
  quatToMat3,
  toVec3,
  vec3Sub,
} from '../workers/assembly/so3Math';

export interface InsertComponentOptions {
  name?: string;
  initialTransform?: Placement | Matrix4x4;
  fixed?: boolean;
  color?: [number, number, number];
}

export interface InsertComponentResult {
  ok: boolean;
  instanceId: string;
  contentHash: string;
  partId: string;
  boundingBox: AssemblyPartPrototype['boundingBox'];
  dof: number;
  error?: string;
}

export interface AddMateTransactionInput {
  id?: string;
  name?: string;
  type: MateType;
  targetA: MateTarget;
  targetB: MateTarget;
  alignment?: MateAlignment;
  value?: number;
  lockRotation?: boolean;
  // Phase 4B 進階與機械結合欄位
  targetA2?: MateTarget;
  targetB2?: MateTarget;
  symmetryPlane?: MateTarget;
  widthMode?: WidthMateMode;
  limitMin?: number;
  limitMax?: number;
  gearRatio?: number;
  screwPitch?: number;
}

export interface AddMateTransactionOptions {
  dryRun?: boolean;
  rejectOnConflict?: boolean;
}

export interface AddMateTransactionResult {
  ok: boolean;
  mateId?: string;
  status: AssemblySolveResponse['status'];
  conflictingMateIds: string[];
  redundantMateIds: string[];
  maxResidual: number;
  totalDof: number;
  error?: string;
}

let instanceSeq = 0;
let mateSeq = 0;

function isMatrix4x4(v: Placement | Matrix4x4): v is Matrix4x4 {
  return Array.isArray(v) && v.length === 16;
}

function resolvePlacementAndMatrix(initial?: Placement | Matrix4x4): {
  placement: Placement;
  matrix: Matrix4x4;
} {
  if (!initial) {
    const p = clonePlacement(IDENTITY_PLACEMENT);
    return { placement: p, matrix: placementToMatrix4x4(p) };
  }
  if (isMatrix4x4(initial)) {
    const m = cloneMatrix4x4(initial);
    return { placement: matrix4x4ToPlacement(m), matrix: m };
  }
  const p = clonePlacement(initial);
  return { placement: p, matrix: placementToMatrix4x4(p) };
}

function makeInstanceId(prefix: string): string {
  instanceSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${instanceSeq}`;
}

function makeMateId(type: MateType): string {
  mateSeq += 1;
  return `mate-${type.toLowerCase()}-${Date.now().toString(36)}-${mateSeq}`;
}

async function runSolver(
  instances: AssemblyComponentInstance[],
  mates: AssemblyMate[]
): Promise<AssemblySolveResponse> {
  const req = {
    instances,
    mates,
    maxIterations: 50,
    tolerance: 1e-9,
    enableAnalyticalFastPath: true,
  };
  if (typeof Worker !== 'undefined') {
    try {
      const worker = workerPool.getAssemblySolverWorker();
      return await worker.solveAssembly(req);
    } catch {
      // 安全回退至純 TS 同執行緒求解 (zero-WASM)
    }
  }
  return solveAssemblySync(req);
}

function hydrateTargetLocalDatum(target: MateTarget): MateTarget {
  if (target.cachedLocalDatum) return target;
  const state = useAssemblyStore.getState();
  const inst = state.instances[target.instanceId];
  if (!inst) return target;
  const hash = inst.contentHash ?? inst.partDocumentId;
  const proto = state.prototypes[hash];
  if (!proto) return target;
  const matched = proto.entityCatalog.find(
    (e) =>
      e.subType === target.subShapeRef.subType &&
      e.localIndex === target.subShapeRef.localIndex
  );
  if (!matched) return target;
  return {
    ...target,
    partId: proto.partId,
    cachedLocalDatum: matched,
  };
}

function createPlaceholderPrimitiveCatalog(
  spec: AssemblyPrimitiveSpec
): {
  boundingBox: AssemblyPartPrototype['boundingBox'];
  entityCatalog: AssemblyDatumEntity[];
} {
  if (spec.kind === 'cylinder') {
    const bb = {
      min: { x: -spec.radius, y: 0, z: -spec.radius },
      max: { x: spec.radius, y: spec.height, z: spec.radius },
    };
    return { boundingBox: bb, entityCatalog: [] };
  }
  const h = spec.kind === 'box' ? spec.height : spec.thickness;
  const d = spec.kind === 'box' ? spec.depth : spec.height;
  return {
    boundingBox: {
      min: { x: -spec.width / 2, y: 0, z: -d / 2 },
      max: { x: spec.width / 2, y: h, z: d / 2 },
    },
    entityCatalog: [],
  };
}

export class AssemblyController {
  public async insertComponentFromPrimitive(
    spec: AssemblyPrimitiveSpec,
    options: InsertComponentOptions = {}
  ): Promise<InsertComponentResult> {
    const store = useAssemblyStore.getState();
    if (!store.isAssemblyMode) {
      store.setAssemblyMode(true);
    }

    const contentHash = sha256Hex(JSON.stringify({ kind: 'primitive', spec }));
    const partId = `prim-${spec.kind}-${contentHash.slice(0, 8)}`;
    const defaultName =
      spec.kind === 'box'
        ? `Block_${spec.width}x${spec.height}x${spec.depth}`
        : spec.kind === 'cylinder'
        ? `Pin_D${spec.radius * 2}x${spec.height}`
        : `Plate_${spec.width}x${spec.height}x${spec.thickness}_D${spec.holeRadius * 2}`;

    let proto = store.prototypes[contentHash];
    if (!proto) {
      if (workerPool.isCADReady()) {
        const worker = workerPool.getCADWorker();
        if (typeof worker.registerAssemblyPartFromPrimitive === 'function') {
          const reg = await worker.registerAssemblyPartFromPrimitive(
            contentHash,
            partId,
            spec
          );
          proto = {
            partId,
            contentHash,
            name: options.name ?? defaultName,
            sourceFormat: 'PRIMITIVE',
            primitiveSpec: spec,
            boundingBox: reg.boundingBox,
            entityCatalog: reg.entityCatalog,
            meshPayload: reg.meshPayload,
            localMassProps: reg.localMassProps,
          };
          store.registerPrototype(proto);
        }
      }
      if (!proto) {
        const fallback = createPlaceholderPrimitiveCatalog(spec);
        proto = {
          partId,
          contentHash,
          name: options.name ?? defaultName,
          sourceFormat: 'PRIMITIVE',
          primitiveSpec: spec,
          boundingBox: fallback.boundingBox,
          entityCatalog: fallback.entityCatalog,
        };
        store.registerPrototype(proto);
      }
    }

    return this.finalizeInstanceInsert(proto, options, defaultName);
  }

  public async insertComponentFromDocument(
    doc: DocumentTree,
    options: InsertComponentOptions = {}
  ): Promise<InsertComponentResult> {
    const store = useAssemblyStore.getState();
    if (!store.isAssemblyMode) {
      store.setAssemblyMode(true);
    }

    const contentHash = sha256Hex(JSON.stringify(doc));
    const partId = doc.id || `doc-${contentHash.slice(0, 8)}`;

    let proto = store.prototypes[contentHash];
    if (!proto) {
      const worker = workerPool.getCADWorker();
      if (workerPool.isCADReady() && typeof worker.registerAssemblyPartFromDoc === 'function') {
        const reg = await worker.registerAssemblyPartFromDoc(contentHash, partId, doc);
        proto = {
          partId,
          contentHash,
          name: options.name ?? doc.name,
          sourceFormat: 'ACTIVE_PART',
          document: doc,
          boundingBox: reg.boundingBox,
          entityCatalog: reg.entityCatalog,
          meshPayload: reg.meshPayload,
          localMassProps: reg.localMassProps,
        };
      } else {
        proto = {
          partId,
          contentHash,
          name: options.name ?? doc.name,
          sourceFormat: 'ACTIVE_PART',
          document: doc,
          boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
          entityCatalog: [],
        };
      }
      store.registerPrototype(proto);
    }

    return this.finalizeInstanceInsert(proto, options, doc.name);
  }

  public async insertComponentFromStepBuffer(
    fileName: string,
    buffer: ArrayBuffer,
    options: InsertComponentOptions = {}
  ): Promise<InsertComponentResult> {
    const store = useAssemblyStore.getState();
    if (!store.isAssemblyMode) {
      store.setAssemblyMode(true);
    }

    const contentHash = sha256Hex(new Uint8Array(buffer));
    const partId = `step-${contentHash.slice(0, 8)}`;

    let proto = store.prototypes[contentHash];
    if (!proto) {
      const worker = workerPool.getCADWorker();
      if (typeof worker.registerAssemblyPartFromStep !== 'function') {
        throw new Error('CAD Worker does not support registerAssemblyPartFromStep');
      }
      await workerPool.waitUntilCADReady();
      const copyBuf = buffer.slice(0);
      const reg = await worker.registerAssemblyPartFromStep(contentHash, partId, copyBuf);
      proto = {
        partId,
        contentHash,
        name: options.name ?? fileName.replace(/\.(step|stp)$/i, ''),
        sourceFormat: 'STEP',
        sourceFileName: fileName,
        boundingBox: reg.boundingBox,
        entityCatalog: reg.entityCatalog,
        meshPayload: reg.meshPayload,
        localMassProps: reg.localMassProps,
      };
      store.registerPrototype(proto);
    }

    return this.finalizeInstanceInsert(
      proto,
      options,
      fileName.replace(/\.(step|stp)$/i, '')
    );
  }

  public insertExistingPrototype(
    contentHash: string,
    options: InsertComponentOptions = {}
  ): InsertComponentResult {
    const store = useAssemblyStore.getState();
    const proto = store.prototypes[contentHash];
    if (!proto) {
      return {
        ok: false,
        instanceId: '',
        contentHash,
        partId: '',
        boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
        dof: 0,
        error: `Prototype not found: ${contentHash}`,
      };
    }
    return this.finalizeInstanceInsert(proto, options, proto.name);
  }

  public duplicateInstance(instanceId: string): InsertComponentResult | null {
    const store = useAssemblyStore.getState();
    const src = store.instances[instanceId];
    if (!src) return null;
    const hash = src.contentHash ?? src.partDocumentId;
    const proto = store.prototypes[hash];
    if (!proto) return null;

    const offsetPlacement: Placement = {
      position: {
        x: src.placement.position.x + 25,
        y: src.placement.position.y,
        z: src.placement.position.z + 25,
      },
      rotation: { ...src.placement.rotation },
    };
    return this.finalizeInstanceInsert(
      proto,
      { initialTransform: offsetPlacement, fixed: false, color: src.color },
      proto.name
    );
  }

  private finalizeInstanceInsert(
    proto: AssemblyPartPrototype,
    options: InsertComponentOptions,
    baseName: string
  ): InsertComponentResult {
    const store = useAssemblyStore.getState();

    // DAG 循環參照防呆
    const graph: Record<string, string[]> = {};
    graph[store.assemblyId] = [
      ...Object.values(store.instances).map((i) => i.partDocumentId),
    ];
    assertNoAssemblyCycle(graph, store.assemblyId, proto.partId);

    const isFirstInstance = Object.keys(store.instances).length === 0;
    const isFixed = options.fixed !== undefined ? options.fixed : isFirstInstance;
    const sameProtoCount = Object.values(store.instances).filter(
      (i) => (i.contentHash ?? i.partDocumentId) === proto.contentHash
    ).length;

    const { placement, matrix } = resolvePlacementAndMatrix(options.initialTransform);
    const instanceId = makeInstanceId(proto.partId);
    const inst: AssemblyComponentInstance = {
      instanceId,
      instancePath: [instanceId],
      partDocumentId: proto.partId,
      contentHash: proto.contentHash,
      name: options.name ?? `${baseName}-${sameProtoCount + 1}`,
      placement,
      transformMatrix: matrix,
      isFixed,
      color: options.color,
      loadState: 'RESOLVED',
      isVisible: true,
      isSuppressed: false,
      dofStatus: isFixed ? 'FIXED' : 'UNDER_DEFINED',
      remainingDof: isFixed ? 0 : 6,
    };

    store.insertInstance(inst);
    useUIStore
      .getState()
      .setStatusMessage(`已插入組件 ${inst.name} (${isFixed ? '固定 (f)' : '浮動 (-)'})`);

    return {
      ok: true,
      instanceId,
      contentHash: proto.contentHash,
      partId: proto.partId,
      boundingBox: computeTransformedBoundingBox(proto.boundingBox, matrix),
      dof: isFixed ? 0 : 6,
    };
  }

  public async solveAndCommit(): Promise<AssemblySolveResponse> {
    const store = useAssemblyStore.getState();
    const res = await runSolver(
      Object.values(store.instances),
      Object.values(store.mates)
    );
    store.batchUpdateInstanceTransforms(res.poses);
    store.setSolveResult(
      res.dofReport,
      res.status,
      res.mateStatuses,
      res.mateResiduals,
      res.conflictingMateIds
    );
    return res;
  }

  /**
   * 原子交易式新增結合：若觸發衝突且 rejectOnConflict=true (預設) 或 dryRun=true，自動回滾。
   */
  public async addMateWithSolve(
    input: AddMateTransactionInput,
    options: AddMateTransactionOptions = {}
  ): Promise<AddMateTransactionResult> {
    const rejectOnConflict = options.rejectOnConflict ?? true;
    const dryRun = options.dryRun ?? false;
    const store = useAssemblyStore.getState();

    const entity1 = hydrateTargetLocalDatum(input.targetA);
    const entity2 = hydrateTargetLocalDatum(input.targetB);
    const instA = store.instances[entity1.instanceId];
    const instB = store.instances[entity2.instanceId];

    if (!instA || !instB) {
      return {
        ok: false,
        status: 'SINGULAR',
        conflictingMateIds: [],
        redundantMateIds: [],
        maxResidual: Infinity,
        totalDof: store.lastDofReport?.totalDof ?? 0,
        error: 'Target instance not found',
      };
    }

    const mateId = input.id ?? makeMateId(input.type);
    const alignment: MateAlignment = input.alignment ?? 'ALIGNED';
    const mate: AssemblyMate = {
      id: mateId,
      name: input.name ?? `${input.type}_${Object.keys(store.mates).length + 1}`,
      type: input.type,
      entity1,
      entity2,
      entity1Secondary: input.targetA2 ? hydrateTargetLocalDatum(input.targetA2) : undefined,
      entity2Secondary: input.targetB2 ? hydrateTargetLocalDatum(input.targetB2) : undefined,
      symmetryPlane: input.symmetryPlane ? hydrateTargetLocalDatum(input.symmetryPlane) : undefined,
      widthMode: input.widthMode,
      limitMin: input.limitMin,
      limitMax: input.limitMax,
      gearRatio: input.gearRatio,
      screwPitch: input.screwPitch,
      value: input.value,
      isFlipped: alignment === 'ANTI_ALIGNED',
      alignment,
      lockRotation: input.lockRotation,
      isSuppressed: false,
      status: 'OK',
    };

    if (input.type === 'LOCK') {
      const RA = quatToMat3(instA.placement.rotation);
      const RB = quatToMat3(instB.placement.rotation);
      const dp = vec3Sub(toVec3(instB.placement.position), toVec3(instA.placement.position));
      const tRel = mat3MulTransposeVec(RA, dp);
      const RRel = mat3Mul(mat3Transpose(RA), RB);
      mate.lockedRelPos = { x: tRel[0], y: tRel[1], z: tRel[2] };
      mate.lockedRelRot = mat3ToQuat(RRel);
    } else if (input.type === 'GEAR' || input.type === 'SCREW') {
      mate.mechanicalRef = initializeMechanicalMateRef(
        mate,
        {
          instanceId: instA.instanceId,
          p: toVec3(instA.placement.position),
          R: quatToMat3(instA.placement.rotation),
          isFixed: instA.isFixed,
          freeIndex: -1,
        },
        {
          instanceId: instB.instanceId,
          p: toVec3(instB.placement.position),
          R: quatToMat3(instB.placement.rotation),
          isFixed: instB.isFixed,
          freeIndex: -1,
        }
      );
    }

    const nextMates = [...Object.values(store.mates), mate];
    const res = await runSolver(Object.values(store.instances), nextMates);

    const rejected =
      dryRun || (rejectOnConflict && res.status === 'OVERCONSTRAINED_CONFLICT');

    if (!rejected) {
      store.addMate(mate);
      store.batchUpdateInstanceTransforms(res.poses);
      store.setSolveResult(
        res.dofReport,
        res.status,
        res.mateStatuses,
        res.mateResiduals,
        res.conflictingMateIds
      );
      useUIStore
        .getState()
        .setStatusMessage(
          `已建立結合 ${mate.name} (剩餘總 DOF: ${res.dofReport.totalDof})`
        );
    } else if (res.status === 'OVERCONSTRAINED_CONFLICT') {
      useUIStore
        .getState()
        .setStatusMessage(
          `結合衝突已自動回滾: ${res.conflictingMateIds.join(', ')}`
        );
    }

    return {
      ok: res.ok,
      mateId: rejected ? undefined : mateId,
      status: res.status,
      conflictingMateIds: res.conflictingMateIds,
      redundantMateIds: res.redundantMateIds,
      maxResidual: res.maxResidual,
      totalDof: res.dofReport.totalDof,
    };
  }

  public async checkInterference(options: {
    scope?: 'all' | string[];
    treatCoincidenceAsInterference?: boolean;
    minClearance?: number;
    fuzzyToleranceMm?: number;
    includeMesh?: boolean;
    timeoutMs?: number;
  } = {}): Promise<AssemblyInterferenceReport> {
    const t0 = performance.now();
    const store = useAssemblyStore.getState();
    const instances = Object.values(store.instances);
    const prototypes = store.prototypes;
    const minClearance = options.minClearance ?? 0;
    const inflateMm = Math.max(0.05, minClearance);
    const scopeIds = options.scope === 'all' || !options.scope ? undefined : options.scope;

    const candidates = findBroadPhaseCandidatePairs(instances, prototypes, {
      scopeIds,
      inflateMm,
      useObbSat: true,
    });

    const pairs: InterferencePairReport[] = [];
    let interferenceCount = 0;
    let touchingCount = 0;
    let timeoutCount = 0;

    if (candidates.length > 0 && workerPool.isCADReady() && typeof Worker !== 'undefined') {
      const cadWorker = workerPool.getCADWorker();
      const sandbox = workerPool.getInterferenceSandboxPool();
      const binCache = new Map<string, { format: 'BINTOOLS' | 'BREP_ASCII'; buffer: ArrayBuffer }>();

      const getProtoBin = async (hash: string) => {
        const cached = binCache.get(hash);
        if (cached) return cached;
        if (typeof cadWorker.exportAssemblyPrototypeBin !== 'function') return null;
        const exported = await cadWorker.exportAssemblyPrototypeBin(hash);
        if (exported) binCache.set(hash, exported);
        return exported;
      };

      for (const cand of candidates) {
        const inst1 = store.instances[cand.instance1Id];
        const inst2 = store.instances[cand.instance2Id];
        if (!inst1 || !inst2) continue;

        const need1 = !sandbox.hasUploadedHash(cand.contentHash1);
        const need2 = !sandbox.hasUploadedHash(cand.contentHash2);
        const bin1 = need1 ? await getProtoBin(cand.contentHash1) : null;
        const bin2 = need2 ? await getProtoBin(cand.contentHash2) : null;

        const resp = await sandbox.checkPairWithWatchdog(
          {
            instance1Id: cand.instance1Id,
            instance2Id: cand.instance2Id,
            contentHash1: cand.contentHash1,
            contentHash2: cand.contentHash2,
            matrix1: inst1.transformMatrix,
            matrix2: inst2.transformMatrix,
            shape1Buffer: bin1?.buffer.slice(0),
            shape1Format: bin1?.format,
            shape2Buffer: bin2?.buffer.slice(0),
            shape2Format: bin2?.format,
            fuzzyToleranceMm: options.fuzzyToleranceMm ?? 1e-4,
            treatCoincidenceAsInterference: options.treatCoincidenceAsInterference ?? false,
            includeMesh: options.includeMesh ?? true,
            computeClearance: minClearance > 0,
          },
          options.timeoutMs
        );

        const pair: InterferencePairReport = {
          instance1Id: resp.instance1Id,
          instance2Id: resp.instance2Id,
          classification: resp.classification,
          hasCollision: resp.hasCollision,
          volumeMm3: resp.volumeMm3,
          surfaceAreaMm2: resp.surfaceAreaMm2,
          effectiveThicknessMm: resp.effectiveThicknessMm,
          centroid: resp.centroid,
          clearanceMm: resp.clearanceMm,
          closestPoint1: resp.closestPoint1,
          closestPoint2: resp.closestPoint2,
          timedOut: resp.classification === 'TIMEOUT_FALLBACK',
          degradedNote: resp.errorMessage,
          interferenceMesh: resp.interferenceMesh,
        };
        if (pair.classification === 'INTERFERENCE') interferenceCount += 1;
        else if (pair.classification === 'TOUCHING') touchingCount += 1;
        else if (pair.classification === 'TIMEOUT_FALLBACK') timeoutCount += 1;
        pairs.push(pair);
      }
    }

    const report: AssemblyInterferenceReport = {
      ok: true,
      pairs,
      interferenceCount,
      touchingCount,
      timeoutCount,
      broadPhaseCandidateCount: candidates.length,
      elapsedMs: performance.now() - t0,
    };
    store.setLastInterferenceReport(report);
    return report;
  }

  public exportToWCASM(): Uint8Array {
    const store = useAssemblyStore.getState();
    const doc = store.toAssemblyDocument();
    return WCASMWriter.serialize(doc, store.prototypes);
  }

  public async loadFromWCASM(bytes: ArrayBuffer | Uint8Array): Promise<{
    instanceCount: number;
    deduplicatedPartCount: number;
  }> {
    const pkg = WCASMReader.deserialize(bytes);
    const store = useAssemblyStore.getState();

    // 若原檔內含 primitiveSpec 且 CAD Worker 就緒，主動註冊 B-Rep 進 PartShapeCache
    if (workerPool.isCADReady()) {
      const worker = workerPool.getCADWorker();
      for (const proto of Object.values(pkg.prototypes)) {
        if (
          proto.primitiveSpec &&
          typeof worker.registerAssemblyPartFromPrimitive === 'function'
        ) {
          try {
            const reg = await worker.registerAssemblyPartFromPrimitive(
              proto.contentHash,
              proto.partId,
              proto.primitiveSpec
            );
            if (!proto.meshPayload) {
              proto.meshPayload = reg.meshPayload;
            }
            if (proto.entityCatalog.length === 0) {
              proto.entityCatalog = reg.entityCatalog;
            }
            if (!proto.localMassProps && reg.localMassProps) {
              proto.localMassProps = reg.localMassProps;
            }
          } catch {
            // 保持既有 mesh cache 輕量還原
          }
        }
      }
    }

    store.loadAssemblyState(pkg.document, pkg.prototypes);
    useUIStore
      .getState()
      .setStatusMessage(
        `已載入組合件 ${pkg.document.name} (${pkg.document.instances.length} 實例 / ${pkg.deduplicatedPartCount} 獨立原型)`
      );

    return {
      instanceCount: pkg.document.instances.length,
      deduplicatedPartCount: pkg.deduplicatedPartCount,
    };
  }
}

export const assemblyController = new AssemblyController();
