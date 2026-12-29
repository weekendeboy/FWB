/**
 * Headless AI 組合件交易式橋接層 (window.fwcHeadless.asm)
 * File: FreeWebCad/src/utils/headlessAssemblyBridge.ts
 */

import { useAssemblyStore } from '../store/useAssemblyStore';
import type {
  AssemblyBomMode,
  AssemblyBomReport,
  AssemblyDatumEntity,
  AssemblyDatumKind,
  AssemblyDofReport,
  AssemblyInterferenceReport,
  AssemblyMassPropertiesReport,
  AssemblyPrimitiveSpec,
  AssemblySubAssemblyNode,
  ComponentPatternNode,
  CrossPartTnpRepairReport,
  ExplodedView,
  InstanceLoadState,
  MateAlignment,
  MateTarget,
  MateType,
  SectionPlaneConfig,
  WidthMateMode,
} from '../types/assembly';
import { computeAssemblyMassProperties } from './assemblyMassProperties';
import { generateAssemblyBom } from './assemblyBom';
import {
  getViewportCaptureHandler,
  type CapturedInspectionView,
  type InspectionViewPreset,
} from './viewportCaptureRegistry';
import type { DocumentTree } from '../types/document';
import type { BoundingBox3D, Matrix4x4, Placement, Vector3D } from '../types/math';
import type { TopoShapeType } from '../types/tnp';
import {
  assemblyController,
  type AddMateTransactionResult,
  type InsertComponentResult,
} from './assemblyController';
import {
  transformDirectionByMatrix,
  transformPointByMatrix,
} from './assemblyMath';

export interface HeadlessAsmInsertParams {
  partSource:
    | { kind: 'primitive'; spec: AssemblyPrimitiveSpec }
    | { kind: 'document'; doc: DocumentTree }
    | { kind: 'existing'; contentHash: string };
  name?: string;
  initialTransform?: Placement | Matrix4x4;
  fixed?: boolean;
  color?: [number, number, number];
}

export interface HeadlessAsmQueryEntitiesParams {
  instanceId: string;
  kind?: 'face' | 'edge' | 'axis' | 'vertex';
  surfaceType?: AssemblyDatumKind;
  normalHint?: Vector3D;
  radiusRange?: [number, number];
  extremeBy?: 'minX' | 'maxX' | 'minY' | 'maxY' | 'minZ' | 'maxZ';
}

export interface HeadlessAsmQueriedEntity {
  id: string;
  subType: TopoShapeType;
  kind: AssemblyDatumKind;
  localIndex: number;
  worldOrigin: Vector3D;
  worldDirection?: Vector3D;
  radius?: number;
  areaOrLength: number;
  score: number;
  target: MateTarget;
}

export interface HeadlessAsmAddMateParams {
  type: MateType;
  targetA: MateTarget;
  targetB: MateTarget;
  alignment?: MateAlignment;
  value?: number;
  lockRotation?: boolean;
  dryRun?: boolean;
  targetA2?: MateTarget;
  targetB2?: MateTarget;
  symmetryPlane?: MateTarget;
  widthMode?: WidthMateMode;
  limitMin?: number;
  limitMax?: number;
  gearRatio?: number;
  screwPitch?: number;
}

export interface HeadlessAsmCheckInterferenceParams {
  scope?: 'all' | string[];
  treatCoincidenceAsInterference?: boolean;
  minClearance?: number;
  fuzzyToleranceMm?: number;
  includeMesh?: boolean;
  timeoutMs?: number;
}

export interface WindowFwcHeadlessAssemblyAPI {
  createAssembly(name?: string): { ok: true; assemblyId: string; name: string };
  insertComponent(params: HeadlessAsmInsertParams): Promise<InsertComponentResult>;
  queryEntities(params: HeadlessAsmQueryEntitiesParams): HeadlessAsmQueriedEntity[];
  addMate(params: HeadlessAsmAddMateParams): Promise<AddMateTransactionResult>;
  getDofReport(params?: { instanceIds?: string[] }): Promise<AssemblyDofReport>;
  toggleFix(instanceId: string, fixed?: boolean): Promise<AssemblyDofReport>;
  removeMate(mateId: string): Promise<AssemblyDofReport>;
  checkInterference(
    params?: HeadlessAsmCheckInterferenceParams
  ): Promise<AssemblyInterferenceReport>;
  setSectionPlanes(planes: SectionPlaneConfig[]): { ok: true; activeCount: number };
  getMassProperties(defaultDensityKgPerMm3?: number): AssemblyMassPropertiesReport;
  exportWCASM(): Uint8Array;
  loadWCASM(
    bytes: ArrayBuffer | Uint8Array,
    options?: { lightweight?: boolean }
  ): Promise<{ instanceCount: number; deduplicatedPartCount: number; lightweight: boolean }>;
  // Phase 4C Headless APIs
  createSubAssembly(params: {
    name: string;
    childInstanceIds?: string[];
    mode?: 'RIGID' | 'FLEXIBLE';
    parentSubAssemblyId?: string;
  }): AssemblySubAssemblyNode;
  setSubAssemblyMode(subAssemblyId: string, mode: 'RIGID' | 'FLEXIBLE'): { ok: true };
  setInstanceLoadState(instanceId: string, loadState: InstanceLoadState): { ok: true };
  repairPrototypeTnp(
    partIdOrHash: string,
    newCatalog: AssemblyDatumEntity[]
  ): CrossPartTnpRepairReport;
  addPattern(pattern: ComponentPatternNode): { ok: true; drivenInstanceIds: string[] };
  setExplodedView(view: ExplodedView): { ok: true; viewId: string };
  setExplodeProgress(progress: number): { ok: true; progress: number };
  getBom(mode?: AssemblyBomMode): AssemblyBomReport;
  exportStepAssembly(schema?: 'AP214' | 'AP242'): Promise<string>;
  importStepAssembly(stepText: string): {
    schema: string;
    instanceCount: number;
    nodeCount: number;
  };
  importFCStdAssembly(zipBytes: ArrayBuffer | Uint8Array): {
    instanceCount: number;
    mateCount: number;
    patternCount: number;
  };
  captureInspectionViews(params: {
    presets: InspectionViewPreset[];
    sectionPlanes?: SectionPlaneConfig[];
    explodeProgress?: number;
    width?: number;
    height?: number;
  }): Promise<CapturedInspectionView[]>;
  getStateSnapshot(): {
    assemblyId: string;
    name: string;
    instanceCount: number;
    mateCount: number;
    prototypeCount: number;
    instances: Array<{
      instanceId: string;
      name: string;
      contentHash?: string;
      isFixed: boolean;
      placement: Placement;
      dofStatus?: string;
      remainingDof?: number;
      boundingBox?: BoundingBox3D;
    }>;
  };
}

function matchesKindFilter(
  entityKind: AssemblyDatumKind,
  subType: TopoShapeType,
  filter?: HeadlessAsmQueryEntitiesParams['kind']
): boolean {
  if (!filter) return true;
  if (filter === 'face') return subType === 'FACE';
  if (filter === 'edge') return subType === 'EDGE';
  if (filter === 'vertex') return subType === 'VERTEX';
  // axis
  return (
    entityKind === 'CYLINDER' ||
    entityKind === 'CONE' ||
    entityKind === 'LINE' ||
    entityKind === 'CIRCLE' ||
    entityKind === 'DATUM_AXIS'
  );
}

function extremeValue(
  pt: Vector3D,
  mode: NonNullable<HeadlessAsmQueryEntitiesParams['extremeBy']>
): number {
  switch (mode) {
    case 'minX': return -pt.x;
    case 'maxX': return pt.x;
    case 'minY': return -pt.y;
    case 'maxY': return pt.y;
    case 'minZ': return -pt.z;
    case 'maxZ': return pt.z;
  }
}

export function createHeadlessAssemblyAPI(): WindowFwcHeadlessAssemblyAPI {
  return {
    createAssembly(name = 'Assembly1') {
      useAssemblyStore.getState().createNewAssembly(name);
      const s = useAssemblyStore.getState();
      return { ok: true, assemblyId: s.assemblyId, name: s.assemblyName };
    },

    async insertComponent(params) {
      if (params.partSource.kind === 'primitive') {
        return assemblyController.insertComponentFromPrimitive(params.partSource.spec, {
          name: params.name,
          initialTransform: params.initialTransform,
          fixed: params.fixed,
          color: params.color,
        });
      }
      if (params.partSource.kind === 'document') {
        return assemblyController.insertComponentFromDocument(params.partSource.doc, {
          name: params.name,
          initialTransform: params.initialTransform,
          fixed: params.fixed,
          color: params.color,
        });
      }
      return assemblyController.insertExistingPrototype(params.partSource.contentHash, {
        name: params.name,
        initialTransform: params.initialTransform,
        fixed: params.fixed,
        color: params.color,
      });
    },

    queryEntities(params) {
      const state = useAssemblyStore.getState();
      const inst = state.instances[params.instanceId];
      if (!inst) return [];
      const hash = inst.contentHash ?? inst.partDocumentId;
      const proto = state.prototypes[hash];
      if (!proto) return [];

      const nHintLen = params.normalHint
        ? Math.hypot(params.normalHint.x, params.normalHint.y, params.normalHint.z)
        : 0;
      const nHint =
        params.normalHint && nHintLen > 1e-12
          ? {
              x: params.normalHint.x / nHintLen,
              y: params.normalHint.y / nHintLen,
              z: params.normalHint.z / nHintLen,
            }
          : null;

      const results: HeadlessAsmQueriedEntity[] = [];

      for (const entity of proto.entityCatalog) {
        if (!matchesKindFilter(entity.kind, entity.subType, params.kind)) continue;
        if (params.surfaceType && entity.kind !== params.surfaceType) continue;
        if (params.radiusRange) {
          const [rMin, rMax] = params.radiusRange;
          if (entity.radius === undefined || entity.radius < rMin || entity.radius > rMax) {
            continue;
          }
        }

        const worldOrigin = transformPointByMatrix(entity.origin, inst.transformMatrix);
        const worldDirection = entity.direction
          ? transformDirectionByMatrix(entity.direction, inst.transformMatrix)
          : undefined;

        let score = 0;
        if (nHint && worldDirection) {
          const cos =
            worldDirection.x * nHint.x +
            worldDirection.y * nHint.y +
            worldDirection.z * nHint.z;
          score += cos * 100;
        }
        if (params.extremeBy) {
          score += extremeValue(worldOrigin, params.extremeBy);
        }

        results.push({
          id: entity.id,
          subType: entity.subType,
          kind: entity.kind,
          localIndex: entity.localIndex,
          worldOrigin,
          worldDirection,
          radius: entity.radius,
          areaOrLength: entity.areaOrLength,
          score,
          target: {
            instanceId: inst.instanceId,
            instancePath: inst.instancePath ?? [inst.instanceId],
            partId: proto.partId,
            subShapeRef: entity.subShapeRef,
            cachedLocalDatum: entity,
          },
        });
      }

      results.sort((a, b) => b.score - a.score);
      return results;
    },

    async addMate(params) {
      return assemblyController.addMateWithSolve(
        {
          type: params.type,
          targetA: params.targetA,
          targetB: params.targetB,
          alignment: params.alignment,
          value: params.value,
          lockRotation: params.lockRotation,
          targetA2: params.targetA2,
          targetB2: params.targetB2,
          symmetryPlane: params.symmetryPlane,
          widthMode: params.widthMode,
          limitMin: params.limitMin,
          limitMax: params.limitMax,
          gearRatio: params.gearRatio,
          screwPitch: params.screwPitch,
        },
        { dryRun: params.dryRun, rejectOnConflict: true }
      );
    },

    async getDofReport(params) {
      const res = await assemblyController.solveAndCommit();
      if (!params?.instanceIds || params.instanceIds.length === 0) {
        return res.dofReport;
      }
      const subset: AssemblyDofReport['instances'] = {};
      for (const id of params.instanceIds) {
        if (res.dofReport.instances[id]) {
          subset[id] = res.dofReport.instances[id];
        }
      }
      return {
        ...res.dofReport,
        instances: subset,
      };
    },

    async toggleFix(instanceId, fixed) {
      useAssemblyStore.getState().toggleFixInstance(instanceId, fixed);
      const res = await assemblyController.solveAndCommit();
      return res.dofReport;
    },

    async removeMate(mateId) {
      useAssemblyStore.getState().removeMate(mateId);
      const res = await assemblyController.solveAndCommit();
      return res.dofReport;
    },

    async checkInterference(params) {
      return assemblyController.checkInterference(params);
    },

    setSectionPlanes(planes) {
      useAssemblyStore.getState().setSectionPlanes(planes);
      return {
        ok: true,
        activeCount: planes.filter((p) => p.enabled).slice(0, 3).length,
      };
    },

    getMassProperties(defaultDensityKgPerMm3) {
      const s = useAssemblyStore.getState();
      return computeAssemblyMassProperties(
        Object.values(s.instances),
        s.prototypes,
        defaultDensityKgPerMm3
      );
    },

    exportWCASM() {
      return assemblyController.exportToWCASM();
    },

    loadWCASM(bytes, options) {
      return assemblyController.loadFromWCASM(bytes, options);
    },

    createSubAssembly(params) {
      return assemblyController.createSubAssembly(
        params.name,
        params.childInstanceIds ?? [],
        params.mode ?? 'RIGID',
        params.parentSubAssemblyId
      );
    },

    setSubAssemblyMode(subAssemblyId, mode) {
      assemblyController.setSubAssemblyMode(subAssemblyId, mode);
      return { ok: true };
    },

    setInstanceLoadState(instanceId, loadState) {
      assemblyController.setInstanceLoadState(instanceId, loadState);
      return { ok: true };
    },

    repairPrototypeTnp(partIdOrHash, newCatalog) {
      return assemblyController.updatePrototypeCatalogAndRepairTnp(partIdOrHash, newCatalog);
    },

    addPattern(pattern) {
      const drivenInstanceIds = assemblyController.addComponentPattern(pattern);
      return { ok: true, drivenInstanceIds };
    },

    setExplodedView(view) {
      const store = useAssemblyStore.getState();
      store.upsertExplodedView(view);
      store.setActiveExplodedView(view.viewId);
      return { ok: true, viewId: view.viewId };
    },

    setExplodeProgress(progress) {
      const clamped = Math.max(0, Math.min(1, progress));
      useAssemblyStore.getState().setExplodeProgress(clamped);
      return { ok: true, progress: clamped };
    },

    getBom(mode = 'PARTS_ONLY') {
      const s = useAssemblyStore.getState();
      return generateAssemblyBom(s.toAssemblyDocument(), s.prototypes, mode);
    },

    exportStepAssembly(schema = 'AP214') {
      return assemblyController.exportStepAssembly(schema);
    },

    importStepAssembly(stepText) {
      return assemblyController.importStepAssembly(stepText);
    },

    importFCStdAssembly(zipBytes) {
      return assemblyController.importFCStdAssembly(zipBytes);
    },

    async captureInspectionViews(params) {
      const store = useAssemblyStore.getState();
      const prevPlanes = store.sectionPlanes;
      const prevExplode = store.explodeProgress;
      const width = params.width ?? 640;
      const height = params.height ?? 400;

      if (params.sectionPlanes !== undefined) {
        store.setSectionPlanes(params.sectionPlanes);
      }
      if (params.explodeProgress !== undefined) {
        store.setExplodeProgress(params.explodeProgress);
      }

      try {
        const handler = getViewportCaptureHandler();
        if (handler) {
          return await handler({
            presets: params.presets,
            width,
            height,
          });
        }
        const stubPng =
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
        return params.presets.map((preset) => ({
          preset,
          width,
          height,
          dataUrl: stubPng,
        }));
      } finally {
        if (params.sectionPlanes !== undefined) {
          store.setSectionPlanes(prevPlanes);
        }
        if (params.explodeProgress !== undefined) {
          store.setExplodeProgress(prevExplode);
        }
      }
    },

    getStateSnapshot() {
      const s = useAssemblyStore.getState();
      return {
        assemblyId: s.assemblyId,
        name: s.assemblyName,
        instanceCount: Object.keys(s.instances).length,
        mateCount: Object.keys(s.mates).length,
        prototypeCount: Object.keys(s.prototypes).length,
        instances: Object.values(s.instances).map((i) => ({
          instanceId: i.instanceId,
          name: i.name,
          contentHash: i.contentHash,
          isFixed: i.isFixed,
          placement: i.placement,
          dofStatus: i.dofStatus,
          remainingDof: i.remainingDof,
        })),
      };
    },
  };
}
