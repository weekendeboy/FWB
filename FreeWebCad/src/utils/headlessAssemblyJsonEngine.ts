/**
 * Headless AI 組合件 JSON 合約交易包裝引擎
 * File: FreeWebCad/src/utils/headlessAssemblyJsonEngine.ts
 *
 * 設計原則：
 * - 100% 包裝既有 window.fwcHeadless.asm (createHeadlessAssemblyAPI) 與 useAssemblyStore，不重寫既有求解與建模邏輯
 * - 共用 AICommandEnvelope（schemaVersion 1.0 / commandId / baseRevision / mode / operation）
 * - 支援 PREVIEW / COMMIT、版本樂觀鎖（rev-0, rev-1, ...）、atomic 批次回滾、$ref 步驟引用、語意選擇器與結構化錯誤
 * - 嚴格遵守主執行緒零 OCCT 規範（僅於 PART_JSON 透過隔離 Worker RPC 建構 DocumentTree）
 */

import { useAssemblyStore, type AssemblyHistorySnapshot, type AssemblyState } from '../store/useAssemblyStore';
import { useUIStore } from '../store/useUIStore';
import type {
  AssemblyBomMode,
  AssemblyDatumEntity,
  AssemblyDatumKind,
  AssemblyDofReport,
  AssemblyInterferenceReport,
  AssemblyMate,
  AssemblyPartPrototype,
  AssemblyPrimitiveSpec,
  AssemblySolveOverallStatus,
  AssemblySubAssemblyNode,
  ComponentPatternNode,
  ExplodedView,
  ExplodeStep,
  MateAlignment,
  MateTarget,
  MateType,
  SectionPlaneConfig,
  WidthMateMode,
} from '../types/assembly';
import type { DocumentTree } from '../types/document';
import type {
  AIAssemblyCommandEnvelope,
  HeadlessAsmAddMateOperation,
  HeadlessAsmCheckClearanceOperation,
  HeadlessAsmCheckInterferenceOperation,
  HeadlessAsmCreateOperation,
  HeadlessAsmExplodeAction,
  HeadlessAsmExplodeOperation,
  HeadlessAsmExplodeStepInput,
  HeadlessAsmExportOperation,
  HeadlessAsmExtremeBy,
  HeadlessAsmFixOperation,
  HeadlessAsmInsertOperation,
  HeadlessAsmInsertSource,
  HeadlessAsmMateTargetInput,
  HeadlessAsmQueryEntitiesOperation,
  HeadlessAsmQueryEntityKind,
  HeadlessAsmRemoveMateOperation,
  HeadlessAsmSemanticMateTarget,
  HeadlessAsmSnapshotOperation,
  HeadlessAssemblyOperation,
  HeadlessAssemblyOperationType,
  HeadlessBatchOptions,
  HeadlessBatchResult,
  HeadlessCommandMode,
  HeadlessError,
  HeadlessErrorCode,
  HeadlessExportDelivery,
  HeadlessExportFormat,
  HeadlessRevisionId,
  HeadlessRollbackResult,
  HeadlessTransactionResult,
  HeadlessValidationIssue,
  SemanticGeometryQuery,
  SemanticResolveCandidate,
  SemanticResolveOutcome,
  SemanticSubShapeType,
  SemanticTopoSelector,
} from '../types/headless';
import type { Matrix4x4, Placement, Vector3D } from '../types/math';
import {
  bytesToBase64,
  type MeshExportEntry,
  writeBinaryStlFromMeshEntries,
  writeGlbFromMeshEntries,
  writeObjFromMeshEntries,
} from '../io/mesh/meshExportWriters';
import { validateAICommand } from '../workers/cad/headless/commandSchema';
import {
  clonePlacement,
  transformDirectionByMatrix,
  transformPointByMatrix,
} from './assemblyMath';
import { getDefaultDatumPlanes } from './datumPlanes';
import { evaluateExplodedView } from './explodedView';
import type { WindowFwcHeadlessAssemblyAPI } from './headlessAssemblyBridge';

export const ASSEMBLY_OPERATION_TYPES: readonly HeadlessAssemblyOperationType[] = [
  'ASM_CREATE',
  'ASM_INSERT',
  'ASM_QUERY_ENTITIES',
  'ASM_ADD_MATE',
  'ASM_REMOVE_MATE',
  'ASM_FIX',
  'ASM_SNAPSHOT',
  'ASM_CHECK_INTERFERENCE',
  'ASM_CHECK_CLEARANCE',
  'ASM_EXPLODE',
  'ASM_EXPORT',
] as const;

const ASM_EXPLODE_ACTIONS: readonly HeadlessAsmExplodeAction[] = [
  'UPSERT',
  'SET_PROGRESS',
  'ACTIVATE',
  'REMOVE',
  'EVALUATE',
];

const READ_ONLY_ASM_OPERATIONS = new Set<HeadlessAssemblyOperationType>([
  'ASM_QUERY_ENTITIES',
  'ASM_SNAPSHOT',
  'ASM_CHECK_INTERFERENCE',
  'ASM_CHECK_CLEARANCE',
  'ASM_EXPORT',
]);

const ASM_EXPORT_FORMATS: readonly HeadlessExportFormat[] = ['STEP', 'STL', 'OBJ', 'GLB'];
const ASM_EXPORT_DELIVERIES: readonly HeadlessExportDelivery[] = [
  'BASE64',
  'DATA_URL',
  'BLOB_URL',
  'BOTH',
];
const ASM_STEP_SCHEMAS = ['AP214', 'AP242'] as const;

const COMMAND_MODES: readonly HeadlessCommandMode[] = ['PREVIEW', 'COMMIT'];

const ENVELOPE_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'commandId',
  'baseRevision',
  'mode',
  'bodyId',
  'previewId',
  'operation',
]);

const QUERY_ENTITY_KINDS: readonly HeadlessAsmQueryEntityKind[] = [
  'face',
  'edge',
  'axis',
  'vertex',
];

const EXTREME_BY_VALUES: readonly HeadlessAsmExtremeBy[] = [
  'minX',
  'maxX',
  'minY',
  'maxY',
  'minZ',
  'maxZ',
];

const DATUM_KINDS: readonly AssemblyDatumKind[] = [
  'PLANE',
  'CYLINDER',
  'CONE',
  'SPHERE',
  'LINE',
  'CIRCLE',
  'VERTEX',
  'DATUM_PLANE',
  'DATUM_AXIS',
  'DATUM_POINT',
];

const MATE_TYPES: readonly MateType[] = [
  'COINCIDENT',
  'CONCENTRIC',
  'PARALLEL',
  'PERPENDICULAR',
  'TANGENT',
  'DISTANCE',
  'ANGLE',
  'LOCK',
  'WIDTH',
  'SYMMETRIC',
  'LIMIT_DISTANCE',
  'LIMIT_ANGLE',
  'GEAR',
  'SCREW',
];

const MATE_ALIGNMENTS: readonly MateAlignment[] = ['ALIGNED', 'ANTI_ALIGNED', 'CLOSEST'];
const WIDTH_MATE_MODES: readonly WidthMateMode[] = ['CENTERED', 'FREE', 'DIMENSION', 'PERCENT'];
const BOM_MODES: readonly AssemblyBomMode[] = ['TOP_LEVEL', 'PARTS_ONLY', 'INDENTED'];
const SUB_SHAPE_TYPES: readonly SemanticSubShapeType[] = ['EDGE', 'FACE', 'VERTEX'];

const DEFAULT_ANGLE_TOL_DEG = 5;
const NEAREST_TIE_BREAK_EPS_MM = 1e-3;

export const ASSEMBLY_COMMAND_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'AIAssemblyCommandEnvelope',
  description:
    'Assembly JSON command contract wrapping window.fwcHeadless.asm with shared AICommandEnvelope, revision locking, PREVIEW/COMMIT semantics, atomic batch rollback, and $ref step chaining.',
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'commandId', 'baseRevision', 'mode', 'operation'],
  properties: {
    schemaVersion: { const: '1.0' },
    commandId: { type: 'string', minLength: 1 },
    baseRevision: { type: 'string', minLength: 1 },
    mode: { type: 'string', enum: ['PREVIEW', 'COMMIT'] },
    bodyId: { type: 'string', minLength: 1 },
    previewId: { type: 'string', minLength: 1 },
    operation: { $ref: '#/definitions/HeadlessAssemblyOperation' },
  },
  definitions: {
    HeadlessRefExpression: {
      type: 'object',
      additionalProperties: false,
      required: ['$ref'],
      properties: {
        $ref: {
          type: 'string',
          minLength: 1,
          description:
            'Reference a previous batch step output by commandId, e.g. "step1.instanceId" or "step2.entities[0].target".',
        },
      },
    },
    HeadlessAssemblyOperation: {
      oneOf: [
        {
          type: 'object',
          required: ['type'],
          properties: {
            type: { const: 'ASM_CREATE' },
            name: { type: 'string', minLength: 1 },
          },
        },
        {
          type: 'object',
          required: ['type', 'source'],
          properties: {
            type: { const: 'ASM_INSERT' },
            name: { type: 'string', minLength: 1 },
            fixed: { type: 'boolean' },
            initialTransform: {
              type: ['object', 'array'],
              description: 'Placement { position: {x,y,z}, rotation?: {x,y,z,w} (defaults to identity {0,0,0,1}) } or 16-number Matrix4x4.',
            },
            color: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number' } },
            source: {
              oneOf: [
                {
                  type: 'object',
                  required: ['kind', 'spec'],
                  description:
                    'Y-up primitives in mm with bottom-center origin (0,0,0): box {width(X),height(Y),depth(Z)} Y:[0,height]; cylinder {radius,height(Y)} axis +Y; plateWithHole {width(X),height(Z),thickness(Y),holeRadius,holeOffsetX?,holeOffsetZ?} Y:[0,thickness].',
                  properties: {
                    kind: { const: 'PRIMITIVE' },
                    spec: { type: 'object' },
                  },
                },
                {
                  type: 'object',
                  required: ['kind', 'operations'],
                  properties: {
                    kind: { const: 'PART_JSON' },
                    name: { type: 'string' },
                    operations: { type: 'array', minItems: 1 },
                  },
                },
                {
                  type: 'object',
                  required: ['kind', 'contentHash'],
                  properties: {
                    kind: { const: 'EXISTING' },
                    contentHash: { type: 'string', minLength: 1 },
                  },
                },
              ],
            },
          },
        },
        {
          type: 'object',
          required: ['type', 'instanceId'],
          properties: {
            type: { const: 'ASM_QUERY_ENTITIES' },
            instanceId: { type: 'string', minLength: 1 },
            kind: { type: 'string', enum: ['face', 'edge', 'axis', 'vertex'] },
            normalHint: { type: 'object' },
            extremeBy: { type: 'string', enum: ['minX', 'maxX', 'minY', 'maxY', 'minZ', 'maxZ'] },
            surfaceType: { type: 'string', enum: [...DATUM_KINDS] },
            radiusRange: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } },
          },
        },
        {
          type: 'object',
          required: ['type', 'mateType', 'targetA', 'targetB'],
          properties: {
            type: { const: 'ASM_ADD_MATE' },
            name: { type: 'string', minLength: 1 },
            mateType: { type: 'string', enum: [...MATE_TYPES] },
            targetA: { type: 'object' },
            targetB: { type: 'object' },
            alignment: { type: 'string', enum: [...MATE_ALIGNMENTS] },
            value: { type: 'number' },
            lockRotation: { type: 'boolean' },
            targetA2: { type: 'object' },
            targetB2: { type: 'object' },
            symmetryPlane: { type: 'object' },
            widthMode: { type: 'string', enum: [...WIDTH_MATE_MODES] },
            limitMin: { type: 'number' },
            limitMax: { type: 'number' },
            gearRatio: { type: 'number' },
            screwPitch: { type: 'number' },
          },
        },
        {
          type: 'object',
          required: ['type', 'mateId'],
          properties: {
            type: { const: 'ASM_REMOVE_MATE' },
            mateId: { type: 'string', minLength: 1 },
          },
        },
        {
          type: 'object',
          required: ['type', 'instanceId', 'fixed'],
          properties: {
            type: { const: 'ASM_FIX' },
            instanceId: { type: 'string', minLength: 1 },
            fixed: { type: 'boolean' },
          },
        },
        {
          type: 'object',
          required: ['type'],
          properties: {
            type: { const: 'ASM_SNAPSHOT' },
            bomMode: { type: 'string', enum: [...BOM_MODES] },
          },
        },
        {
          type: 'object',
          required: ['type'],
          properties: {
            type: { const: 'ASM_CHECK_INTERFERENCE' },
            scope: {
              oneOf: [{ const: 'all' }, { type: 'array', items: { type: 'string', minLength: 1 } }],
            },
            treatCoincidenceAsInterference: { type: 'boolean' },
            minClearance: { type: 'number' },
            fuzzyToleranceMm: { type: 'number' },
            includeMesh: { type: 'boolean' },
            timeoutMs: { type: 'number' },
          },
        },
        {
          type: 'object',
          required: ['type'],
          properties: {
            type: { const: 'ASM_CHECK_CLEARANCE' },
            scope: {
              oneOf: [{ const: 'all' }, { type: 'array', items: { type: 'string', minLength: 1 } }],
            },
            minClearance: { type: 'number', minimum: 0 },
            fuzzyToleranceMm: { type: 'number', exclusiveMinimum: 0 },
            timeoutMs: { type: 'number', minimum: 0 },
          },
        },
        {
          type: 'object',
          required: ['type', 'action'],
          properties: {
            type: { const: 'ASM_EXPLODE' },
            action: {
              type: 'string',
              enum: ['UPSERT', 'SET_PROGRESS', 'ACTIVATE', 'REMOVE', 'EVALUATE'],
            },
            viewId: { type: ['string', 'null'] },
            name: { type: 'string', minLength: 1 },
            steps: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                required: ['instanceIds', 'translation'],
                properties: {
                  stepId: { type: 'string', minLength: 1 },
                  name: { type: 'string', minLength: 1 },
                  instanceIds: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
                  translation: { $ref: '#/definitions/Vector3D' },
                  radialOrigin: { $ref: '#/definitions/Vector3D' },
                  radialAxis: { $ref: '#/definitions/Vector3D' },
                  radialDistance: { type: 'number' },
                  rotationAxis: { $ref: '#/definitions/Vector3D' },
                  rotationAngleDeg: { type: 'number' },
                },
              },
            },
            activate: { type: 'boolean' },
            progress: { type: 'number', minimum: 0, maximum: 1 },
          },
        },
        {
          type: 'object',
          required: ['type', 'format'],
          properties: {
            type: { const: 'ASM_EXPORT' },
            format: { type: 'string', enum: ['STEP', 'STL', 'OBJ', 'GLB'] },
            schema: { type: 'string', enum: ['AP214', 'AP242'] },
            filename: { type: 'string', minLength: 1 },
            delivery: { type: 'string', enum: ['BASE64', 'DATA_URL', 'BLOB_URL', 'BOTH'] },
            download: { type: 'boolean' },
          },
        },
      ],
    },
  },
} as const;

export type BuildIsolatedPartDocumentFn = (
  baseDoc: DocumentTree,
  operations: readonly unknown[]
) => Promise<
  | { ok: true; document: DocumentTree }
  | { ok: false; failedStepIndex?: number; error: HeadlessError }
>;

export interface HeadlessAssemblyJsonEngineDeps {
  asm: WindowFwcHeadlessAssemblyAPI;
  ensureWorkerReady?: () => Promise<void>;
  buildPartDocument?: BuildIsolatedPartDocumentFn;
}

interface AssemblyStoreSnapshot {
  isAssemblyMode: boolean;
  assemblyId: string;
  assemblyName: string;
  unit: 'MMGS' | 'IPS';
  instances: AssemblyState['instances'];
  subAssemblies: Record<string, AssemblySubAssemblyNode>;
  /** 淺拷貝原型表，保留 Float32Array/Uint32Array meshPayload 參考不被 JSON 破壞 */
  prototypes: Record<string, AssemblyPartPrototype>;
  mates: Record<string, AssemblyMate>;
  activeMateTool: AssemblyState['activeMateTool'];
  activeTransformTool: AssemblyState['activeTransformTool'];
  selectedInstanceIds: string[];
  selectedMateIds: string[];
  hoveredInstanceId: string | null;
  pendingMateTargets: MateTarget[];
  matePopupPos: { x: number; y: number } | null;
  lastDofReport: AssemblyDofReport | null;
  lastSolveStatus: AssemblySolveOverallStatus | null;
  conflictingMateIds: string[];
  sectionPlanes: SectionPlaneConfig[];
  lastInterferenceReport: AssemblyInterferenceReport | null;
  patterns: Record<string, ComponentPatternNode>;
  explodedViews: Record<string, ExplodedView>;
  activeExplodedViewId: string | null;
  explodeProgress: number;
  rebindMateContext: { mateId: string; slot: 1 | 2 } | null;
  assemblyPast: AssemblyHistorySnapshot[];
  assemblyFuture: AssemblyHistorySnapshot[];
  version: number;
}

let partJsonDocSeq = 0;

function createIsolatedBlankPartDocument(name = 'AssemblyPart'): DocumentTree {
  const trimmed = name.trim();
  const docName = trimmed.length > 0 ? trimmed : 'AssemblyPart';
  const bodyId = 'body-main';
  partJsonDocSeq += 1;
  return {
    id: `doc-asm-part-${Date.now()}-${partJsonDocSeq}`,
    name: docName,
    unit: 'MMGS',
    bodies: [
      {
        id: bodyId,
        name: '實體 (Body)',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: null,
        features: [...getDefaultDatumPlanes()],
      },
    ],
    activeBodyId: bodyId,
    rollbackIndex: -1,
    variables: {},
  };
}

function deepCloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function isRefExpressionObject(value: unknown): value is { $ref: string } {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === '$ref';
}

export function isAssemblyOperationType(value: unknown): value is HeadlessAssemblyOperationType {
  return isOneOf(value, ASSEMBLY_OPERATION_TYPES);
}

export function isAssemblyCommandInput(raw: unknown): boolean {
  if (!isPlainObject(raw)) return false;
  if (!isPlainObject(raw.operation)) return false;
  const opType = raw.operation.type;
  return typeof opType === 'string' && opType.startsWith('ASM_');
}

function captureAssemblyStoreSnapshot(): AssemblyStoreSnapshot {
  const s = useAssemblyStore.getState();
  return {
    isAssemblyMode: s.isAssemblyMode,
    assemblyId: s.assemblyId,
    assemblyName: s.assemblyName,
    unit: s.unit,
    instances: deepCloneJson(s.instances),
    subAssemblies: deepCloneJson(s.subAssemblies),
    prototypes: { ...s.prototypes },
    mates: deepCloneJson(s.mates),
    activeMateTool: s.activeMateTool,
    activeTransformTool: s.activeTransformTool,
    selectedInstanceIds: [...s.selectedInstanceIds],
    selectedMateIds: [...s.selectedMateIds],
    hoveredInstanceId: s.hoveredInstanceId,
    pendingMateTargets: deepCloneJson(s.pendingMateTargets),
    matePopupPos: s.matePopupPos ? { ...s.matePopupPos } : null,
    lastDofReport: s.lastDofReport ? deepCloneJson(s.lastDofReport) : null,
    lastSolveStatus: s.lastSolveStatus,
    conflictingMateIds: [...s.conflictingMateIds],
    sectionPlanes: deepCloneJson(s.sectionPlanes),
    lastInterferenceReport: s.lastInterferenceReport
      ? {
          ...s.lastInterferenceReport,
          pairs: [...s.lastInterferenceReport.pairs],
        }
      : null,
    patterns: deepCloneJson(s.patterns),
    explodedViews: deepCloneJson(s.explodedViews),
    activeExplodedViewId: s.activeExplodedViewId,
    explodeProgress: s.explodeProgress,
    rebindMateContext: s.rebindMateContext ? { ...s.rebindMateContext } : null,
    assemblyPast: deepCloneJson(s.assemblyPast),
    assemblyFuture: deepCloneJson(s.assemblyFuture),
    version: s.version,
  };
}

function restoreAssemblyStoreSnapshot(snap: AssemblyStoreSnapshot): void {
  useAssemblyStore.setState({
    isAssemblyMode: snap.isAssemblyMode,
    assemblyId: snap.assemblyId,
    assemblyName: snap.assemblyName,
    unit: snap.unit,
    instances: deepCloneJson(snap.instances),
    subAssemblies: deepCloneJson(snap.subAssemblies),
    prototypes: { ...snap.prototypes },
    mates: deepCloneJson(snap.mates),
    activeMateTool: snap.activeMateTool,
    activeTransformTool: snap.activeTransformTool,
    selectedInstanceIds: [...snap.selectedInstanceIds],
    selectedMateIds: [...snap.selectedMateIds],
    hoveredInstanceId: snap.hoveredInstanceId,
    pendingMateTargets: deepCloneJson(snap.pendingMateTargets),
    matePopupPos: snap.matePopupPos ? { ...snap.matePopupPos } : null,
    lastDofReport: snap.lastDofReport ? deepCloneJson(snap.lastDofReport) : null,
    lastSolveStatus: snap.lastSolveStatus,
    conflictingMateIds: [...snap.conflictingMateIds],
    sectionPlanes: deepCloneJson(snap.sectionPlanes),
    lastInterferenceReport: snap.lastInterferenceReport
      ? {
          ...snap.lastInterferenceReport,
          pairs: [...snap.lastInterferenceReport.pairs],
        }
      : null,
    patterns: deepCloneJson(snap.patterns),
    explodedViews: deepCloneJson(snap.explodedViews),
    activeExplodedViewId: snap.activeExplodedViewId,
    explodeProgress: snap.explodeProgress,
    rebindMateContext: snap.rebindMateContext ? { ...snap.rebindMateContext } : null,
    assemblyPast: deepCloneJson(snap.assemblyPast),
    assemblyFuture: deepCloneJson(snap.assemblyFuture),
    version: snap.version,
  });
}

// ---------------------------------------------------------------------------
// $ref Path Tokenizer & Resolver
// ---------------------------------------------------------------------------

type PathToken = string | number;

function tokenizeRefPath(ref: string): PathToken[] | null {
  const trimmed = ref.trim();
  if (!trimmed) return null;
  const tokens: PathToken[] = [];
  let i = 0;

  while (i < trimmed.length) {
    if (trimmed[i] === '.') {
      i += 1;
      if (i >= trimmed.length) return null;
      continue;
    }
    if (trimmed[i] === '[') {
      const closeIdx = trimmed.indexOf(']', i + 1);
      if (closeIdx === -1) return null;
      const rawIndex = trimmed.slice(i + 1, closeIdx).trim();
      if (!/^\d+$/.test(rawIndex)) return null;
      tokens.push(Number(rawIndex));
      i = closeIdx + 1;
      continue;
    }
    let end = i;
    while (end < trimmed.length && trimmed[end] !== '.' && trimmed[end] !== '[') {
      end += 1;
    }
    const segment = trimmed.slice(i, end).trim();
    if (!segment) return null;
    tokens.push(segment);
    i = end;
  }

  return tokens.length > 0 ? tokens : null;
}

function readByTokens(root: unknown, tokens: readonly PathToken[]): { found: boolean; value: unknown } {
  let cursor: unknown = root;
  for (const token of tokens) {
    if (typeof token === 'number') {
      if (!Array.isArray(cursor) || token < 0 || token >= cursor.length) {
        return { found: false, value: undefined };
      }
      cursor = cursor[token];
    } else {
      if (!isPlainObject(cursor) || !Object.prototype.hasOwnProperty.call(cursor, token)) {
        return { found: false, value: undefined };
      }
      cursor = cursor[token];
    }
  }
  return { found: cursor !== undefined, value: cursor };
}

export function resolveStepRefs(
  value: unknown,
  stepResultsById: ReadonlyMap<string, HeadlessTransactionResult>,
  stepResultsList: readonly HeadlessTransactionResult[],
  currentPath = ''
): { ok: true; value: unknown } | { ok: false; error: HeadlessError } {
  if (isRefExpressionObject(value)) {
    const rawRef = value.$ref;
    if (!isNonEmptyString(rawRef)) {
      return {
        ok: false,
        error: {
          code: 'REF_RESOLUTION_ERROR',
          message: `$ref at "${currentPath || '$'}" must be a non-empty string.`,
          details: { path: currentPath || '$', ref: rawRef },
        },
      };
    }

    const tokens = tokenizeRefPath(rawRef);
    if (!tokens || typeof tokens[0] !== 'string') {
      return {
        ok: false,
        error: {
          code: 'REF_RESOLUTION_ERROR',
          message: `Invalid $ref syntax "${rawRef}" at "${currentPath || '$'}".`,
          details: { path: currentPath || '$', ref: rawRef },
        },
      };
    }

    let targetStep: HeadlessTransactionResult | undefined;
    let remainingTokens: PathToken[];

    if (tokens[0] === 'steps' && typeof tokens[1] === 'number') {
      targetStep = stepResultsList[tokens[1]];
      remainingTokens = tokens.slice(2);
    } else {
      targetStep = stepResultsById.get(tokens[0]);
      remainingTokens = tokens.slice(1);
    }

    if (!targetStep) {
      return {
        ok: false,
        error: {
          code: 'REF_RESOLUTION_ERROR',
          message: `Failed to resolve $ref "${rawRef}": step "${String(tokens[0])}" not found in prior completed steps.`,
          details: {
            path: currentPath || '$',
            ref: rawRef,
            availableStepIds: Array.from(stepResultsById.keys()),
          },
        },
      };
    }

    if (remainingTokens.length === 0) {
      return {
        ok: true,
        value: deepCloneJson(targetStep.data ?? targetStep),
      };
    }

    // 優先從 stepResult.data 查詢（支援 step1.instanceId、step2.entities[0].target），
    // 若無則回退至 stepResult 頂層（支援 step1.data.instanceId、step1.newRevision）
    const fromData = targetStep.data
      ? readByTokens(targetStep.data, remainingTokens)
      : { found: false, value: undefined };
    const resolved = fromData.found
      ? fromData
      : readByTokens(targetStep as unknown, remainingTokens);

    if (!resolved.found) {
      return {
        ok: false,
        error: {
          code: 'REF_RESOLUTION_ERROR',
          message: `Failed to resolve $ref "${rawRef}": path did not match any value on step "${targetStep.commandId}".`,
          details: {
            path: currentPath || '$',
            ref: rawRef,
            stepCommandId: targetStep.commandId,
          },
        },
      };
    }

    return { ok: true, value: deepCloneJson(resolved.value) };
  }

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i += 1) {
      const childPath = currentPath ? `${currentPath}[${i}]` : `[${i}]`;
      const res = resolveStepRefs(value[i], stepResultsById, stepResultsList, childPath);
      if (!res.ok) return res;
      out.push(res.value);
    }
    return { ok: true, value: out };
  }

  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const childPath = currentPath ? `${currentPath}.${k}` : k;
      const res = resolveStepRefs(v, stepResultsById, stepResultsList, childPath);
      if (!res.ok) return res;
      out[k] = res.value;
    }
    return { ok: true, value: out };
  }

  return { ok: true, value };
}

function findFirstUnresolvedRef(value: unknown, path = ''): { path: string; ref: unknown } | null {
  if (isRefExpressionObject(value)) {
    return { path: path || '$', ref: value.$ref };
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findFirstUnresolvedRef(value[i], path ? `${path}[${i}]` : `[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      const hit = findFirstUnresolvedRef(v, path ? `${path}.${k}` : k);
      if (hit) return hit;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Schema Validation Helpers
// ---------------------------------------------------------------------------

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: Set<string>,
  basePath: string,
  issues: HeadlessValidationIssue[]
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      issues.push({
        path: basePath ? `${basePath}.${key}` : key,
        code: 'UNKNOWN_PROPERTY',
        message: `Unknown property "${key}".`,
      });
    }
  }
}

function validateVector3(
  raw: unknown,
  path: string,
  issues: HeadlessValidationIssue[],
  requireNonZero = false
): Vector3D | undefined {
  if (!isPlainObject(raw)) {
    issues.push({ path, code: 'INVALID_TYPE', message: `${path} must be an object {x, y, z}.` });
    return undefined;
  }
  if (!isFiniteNumber(raw.x) || !isFiniteNumber(raw.y) || !isFiniteNumber(raw.z)) {
    issues.push({
      path,
      code: 'INVALID_VECTOR3',
      message: `${path} must contain finite numeric x, y, z.`,
    });
    return undefined;
  }
  if (requireNonZero && Math.hypot(raw.x, raw.y, raw.z) <= 1e-12) {
    issues.push({
      path,
      code: 'ZERO_LENGTH_VECTOR',
      message: `${path} must be a non-zero vector.`,
    });
    return undefined;
  }
  return { x: raw.x, y: raw.y, z: raw.z };
}

function validateInitialTransform(
  raw: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): Placement | Matrix4x4 | undefined {
  if (Array.isArray(raw)) {
    if (raw.length !== 16 || !raw.every(isFiniteNumber)) {
      issues.push({
        path,
        code: 'INVALID_MATRIX',
        message: `${path} array must have 16 finite numbers (Matrix4x4).`,
      });
      return undefined;
    }
    return [...raw] as unknown as Matrix4x4;
  }
  if (isPlainObject(raw)) {
    const pos = validateVector3(raw.position, `${path}.position`, issues);
    if (raw.rotation === undefined) {
      if (!pos) return undefined;
      return { position: pos, rotation: { x: 0, y: 0, z: 0, w: 1 } };
    }
    if (!isPlainObject(raw.rotation)) {
      issues.push({
        path: `${path}.rotation`,
        code: 'INVALID_TYPE',
        message: `${path}.rotation must be a quaternion object {x, y, z, w}.`,
      });
      return undefined;
    }
    const { x, y, z, w } = raw.rotation;
    if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z) || !isFiniteNumber(w)) {
      issues.push({
        path: `${path}.rotation`,
        code: 'INVALID_QUATERNION',
        message: `${path}.rotation must contain finite numbers x, y, z, w.`,
      });
      return undefined;
    }
    if (!pos) return undefined;
    return { position: pos, rotation: { x, y, z, w } };
  }
  issues.push({
    path,
    code: 'INVALID_TYPE',
    message: `${path} must be a Placement object or 16-number Matrix4x4 array.`,
  });
  return undefined;
}

function validatePrimitiveSpec(
  raw: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): AssemblyPrimitiveSpec | undefined {
  if (!isPlainObject(raw)) {
    issues.push({ path, code: 'INVALID_TYPE', message: `${path} must be an object.` });
    return undefined;
  }
  if (raw.kind === 'box') {
    if (
      !isPositiveFiniteNumber(raw.width) ||
      !isPositiveFiniteNumber(raw.height) ||
      !isPositiveFiniteNumber(raw.depth)
    ) {
      issues.push({
        path,
        code: 'INVALID_PRIMITIVE',
        message: 'box primitive requires positive finite width, height, and depth.',
      });
      return undefined;
    }
    return { kind: 'box', width: raw.width, height: raw.height, depth: raw.depth };
  }
  if (raw.kind === 'cylinder') {
    if (!isPositiveFiniteNumber(raw.radius) || !isPositiveFiniteNumber(raw.height)) {
      issues.push({
        path,
        code: 'INVALID_PRIMITIVE',
        message: 'cylinder primitive requires positive finite radius and height.',
      });
      return undefined;
    }
    return { kind: 'cylinder', radius: raw.radius, height: raw.height };
  }
  if (raw.kind === 'plateWithHole') {
    if (
      !isPositiveFiniteNumber(raw.width) ||
      !isPositiveFiniteNumber(raw.height) ||
      !isPositiveFiniteNumber(raw.thickness) ||
      !isPositiveFiniteNumber(raw.holeRadius)
    ) {
      issues.push({
        path,
        code: 'INVALID_PRIMITIVE',
        message:
          'plateWithHole primitive requires positive finite width, height, thickness, and holeRadius.',
      });
      return undefined;
    }
    if (raw.holeOffsetX !== undefined && !isFiniteNumber(raw.holeOffsetX)) {
      issues.push({
        path: `${path}.holeOffsetX`,
        code: 'INVALID_NUMBER',
        message: 'holeOffsetX must be a finite number.',
      });
      return undefined;
    }
    if (raw.holeOffsetZ !== undefined && !isFiniteNumber(raw.holeOffsetZ)) {
      issues.push({
        path: `${path}.holeOffsetZ`,
        code: 'INVALID_NUMBER',
        message: 'holeOffsetZ must be a finite number.',
      });
      return undefined;
    }
    return {
      kind: 'plateWithHole',
      width: raw.width,
      height: raw.height,
      thickness: raw.thickness,
      holeRadius: raw.holeRadius,
      ...(raw.holeOffsetX !== undefined ? { holeOffsetX: raw.holeOffsetX } : {}),
      ...(raw.holeOffsetZ !== undefined ? { holeOffsetZ: raw.holeOffsetZ } : {}),
    };
  }
  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: `Unsupported primitive kind "${String(raw.kind)}". Expected box, cylinder, or plateWithHole.`,
  });
  return undefined;
}

function validateSemanticSelectorForAsm(
  raw: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): SemanticTopoSelector | undefined {
  if (!isPlainObject(raw)) {
    issues.push({ path, code: 'INVALID_TYPE', message: `${path} must be a SemanticTopoSelector object.` });
    return undefined;
  }
  if (!isOneOf(raw.subType, SUB_SHAPE_TYPES)) {
    issues.push({
      path: `${path}.subType`,
      code: 'INVALID_ENUM',
      message: `subType must be one of: ${SUB_SHAPE_TYPES.join(', ')}.`,
    });
    return undefined;
  }

  if (raw.kind === 'PERSISTENT_ID') {
    if (!isNonEmptyString(raw.persistentId)) {
      issues.push({
        path: `${path}.persistentId`,
        code: 'REQUIRED_NON_EMPTY_STRING',
        message: 'persistentId must be a non-empty string.',
      });
      return undefined;
    }
    return { kind: 'PERSISTENT_ID', subType: raw.subType, persistentId: raw.persistentId };
  }

  if (raw.kind === 'LOCAL_INDEX') {
    if (!isFiniteNumber(raw.localIndex) || !Number.isInteger(raw.localIndex) || raw.localIndex < 0) {
      issues.push({
        path: `${path}.localIndex`,
        code: 'INVALID_INTEGER',
        message: 'localIndex must be a non-negative integer.',
      });
      return undefined;
    }
    return {
      kind: 'LOCAL_INDEX',
      subType: raw.subType,
      localIndex: raw.localIndex,
      ...(isNonEmptyString(raw.sourceFeatureId) ? { sourceFeatureId: raw.sourceFeatureId } : {}),
    };
  }

  if (raw.kind === 'GEOMETRY_QUERY') {
    if (!isPlainObject(raw.query)) {
      issues.push({
        path: `${path}.query`,
        code: 'INVALID_TYPE',
        message: 'GEOMETRY_QUERY requires a query object.',
      });
      return undefined;
    }
    const q = raw.query;
    if (q.normal !== undefined) {
      validateVector3(q.normal, `${path}.query.normal`, issues, true);
    }
    if (q.direction !== undefined) {
      validateVector3(q.direction, `${path}.query.direction`, issues, true);
    }
    if (q.normalToleranceDeg !== undefined && !isPositiveFiniteNumber(q.normalToleranceDeg)) {
      issues.push({
        path: `${path}.query.normalToleranceDeg`,
        code: 'INVALID_NUMBER',
        message: 'normalToleranceDeg must be a positive finite number.',
      });
    }
    if (q.directionToleranceDeg !== undefined && !isPositiveFiniteNumber(q.directionToleranceDeg)) {
      issues.push({
        path: `${path}.query.directionToleranceDeg`,
        code: 'INVALID_NUMBER',
        message: 'directionToleranceDeg must be a positive finite number.',
      });
    }
    if (q.nearestPoint !== undefined) {
      if (!isPlainObject(q.nearestPoint)) {
        issues.push({
          path: `${path}.query.nearestPoint`,
          code: 'INVALID_TYPE',
          message: 'nearestPoint must be an object { point, maxDistance? }.',
        });
      } else {
        validateVector3(q.nearestPoint.point, `${path}.query.nearestPoint.point`, issues);
        if (
          q.nearestPoint.maxDistance !== undefined &&
          (!isFiniteNumber(q.nearestPoint.maxDistance) || q.nearestPoint.maxDistance < 0)
        ) {
          issues.push({
            path: `${path}.query.nearestPoint.maxDistance`,
            code: 'INVALID_NUMBER',
            message: 'nearestPoint.maxDistance must be a non-negative finite number.',
          });
        }
      }
    }
    return {
      kind: 'GEOMETRY_QUERY',
      subType: raw.subType,
      query: q as SemanticGeometryQuery,
      ...(raw.cardinality === 'SINGLE' ||
      raw.cardinality === 'MULTIPLE' ||
      raw.cardinality === 'ALL_MATCHING'
        ? { cardinality: raw.cardinality }
        : {}),
      ...(typeof raw.expectedCount === 'number' ? { expectedCount: raw.expectedCount } : {}),
    };
  }

  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: `Unsupported selector kind "${String(raw.kind)}". Expected PERSISTENT_ID, LOCAL_INDEX, or GEOMETRY_QUERY.`,
  });
  return undefined;
}

function validateMateTargetInput(
  raw: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessAsmMateTargetInput | undefined {
  if (!isPlainObject(raw)) {
    issues.push({ path, code: 'INVALID_TYPE', message: `${path} must be an object.` });
    return undefined;
  }
  if (!isNonEmptyString(raw.instanceId)) {
    issues.push({
      path: `${path}.instanceId`,
      code: 'REQUIRED_NON_EMPTY_STRING',
      message: `${path}.instanceId must be a non-empty string.`,
    });
    return undefined;
  }

  if ('selector' in raw && raw.selector !== undefined) {
    const selector = validateSemanticSelectorForAsm(raw.selector, `${path}.selector`, issues);
    if (!selector) return undefined;
    return {
      instanceId: raw.instanceId,
      selector,
    } satisfies HeadlessAsmSemanticMateTarget;
  }

  if (isPlainObject(raw.subShapeRef)) {
    const ref = raw.subShapeRef;
    if (!isOneOf(ref.subType, SUB_SHAPE_TYPES) || !isFiniteNumber(ref.localIndex)) {
      issues.push({
        path: `${path}.subShapeRef`,
        code: 'INVALID_TOPO_REF',
        message: `${path}.subShapeRef must contain valid subType and numeric localIndex.`,
      });
      return undefined;
    }
    return raw as unknown as MateTarget;
  }

  issues.push({
    path,
    code: 'INVALID_MATE_TARGET',
    message: `${path} must be either a queried MateTarget ({ instanceId, subShapeRef }) or a semantic selector ({ instanceId, selector }).`,
  });
  return undefined;
}

function validateAssemblyOperation(
  raw: Record<string, unknown>,
  issues: HeadlessValidationIssue[]
): HeadlessAssemblyOperation | undefined {
  const type = raw.type;

  if (type === 'ASM_CREATE') {
    checkAllowedKeys(raw, new Set(['type', 'name']), 'operation', issues);
    if (raw.name !== undefined && !isNonEmptyString(raw.name)) {
      issues.push({
        path: 'operation.name',
        code: 'INVALID_STRING',
        message: 'name must be a non-empty string when provided.',
      });
    }
    const op: HeadlessAsmCreateOperation = {
      type: 'ASM_CREATE',
      ...(isNonEmptyString(raw.name) ? { name: raw.name } : {}),
    };
    return op;
  }

  if (type === 'ASM_INSERT') {
    checkAllowedKeys(
      raw,
      new Set(['type', 'name', 'fixed', 'initialTransform', 'color', 'source']),
      'operation',
      issues
    );
    if (raw.name !== undefined && !isNonEmptyString(raw.name)) {
      issues.push({
        path: 'operation.name',
        code: 'INVALID_STRING',
        message: 'name must be a non-empty string when provided.',
      });
    }
    if (raw.fixed !== undefined && typeof raw.fixed !== 'boolean') {
      issues.push({
        path: 'operation.fixed',
        code: 'INVALID_TYPE',
        message: 'fixed must be a boolean.',
      });
    }
    let initialTransform: Placement | Matrix4x4 | undefined;
    if (raw.initialTransform !== undefined) {
      initialTransform = validateInitialTransform(
        raw.initialTransform,
        'operation.initialTransform',
        issues
      );
    }
    let color: [number, number, number] | undefined;
    if (raw.color !== undefined) {
      if (
        !Array.isArray(raw.color) ||
        raw.color.length !== 3 ||
        !raw.color.every(isFiniteNumber)
      ) {
        issues.push({
          path: 'operation.color',
          code: 'INVALID_COLOR',
          message: 'color must be a 3-number RGB tuple [r, g, b].',
        });
      } else {
        color = [raw.color[0], raw.color[1], raw.color[2]];
      }
    }

    let source: HeadlessAsmInsertSource | undefined;
    if (!isPlainObject(raw.source)) {
      issues.push({
        path: 'operation.source',
        code: 'INVALID_TYPE',
        message: 'source is required and must be an object.',
      });
    } else if (raw.source.kind === 'PRIMITIVE') {
      const spec = validatePrimitiveSpec(raw.source.spec, 'operation.source.spec', issues);
      if (spec) {
        source = { kind: 'PRIMITIVE', spec };
      }
    } else if (raw.source.kind === 'PART_JSON') {
      if (!Array.isArray(raw.source.operations) || raw.source.operations.length === 0) {
        issues.push({
          path: 'operation.source.operations',
          code: 'INVALID_ARRAY',
          message: 'PART_JSON source requires a non-empty operations array.',
        });
      } else {
        for (let idx = 0; idx < raw.source.operations.length; idx += 1) {
          const item = raw.source.operations[idx];
          const wrapped =
            isPlainObject(item) && 'operation' in item
              ? {
                  ...item,
                  schemaVersion: item.schemaVersion ?? '1.0',
                  commandId:
                    typeof item.commandId === 'string' && item.commandId.trim().length > 0
                      ? item.commandId
                      : `part-op-${idx + 1}`,
                  baseRevision:
                    typeof item.baseRevision === 'string' && item.baseRevision.trim().length > 0
                      ? item.baseRevision
                      : 'rev-0',
                  mode: item.mode === 'PREVIEW' || item.mode === 'COMMIT' ? item.mode : 'COMMIT',
                }
              : {
                  schemaVersion: '1.0',
                  commandId: `part-op-${idx + 1}`,
                  baseRevision: 'rev-0',
                  mode: 'COMMIT',
                  operation: item,
                };
          const partVal = validateAICommand(wrapped);
          if (!partVal.valid) {
            for (const subIssue of partVal.issues) {
              issues.push({
                path: `operation.source.operations[${idx}].${subIssue.path}`,
                code: subIssue.code,
                message: subIssue.message,
              });
            }
          }
        }
        if (issues.length === 0) {
          source = {
            kind: 'PART_JSON',
            ...(isNonEmptyString(raw.source.name) ? { name: raw.source.name } : {}),
            operations: raw.source.operations as HeadlessAsmInsertOperation['source'] extends {
              kind: 'PART_JSON';
              operations: infer O;
            }
              ? O
              : never,
          };
        }
      }
    } else if (raw.source.kind === 'EXISTING') {
      if (!isNonEmptyString(raw.source.contentHash)) {
        issues.push({
          path: 'operation.source.contentHash',
          code: 'REQUIRED_NON_EMPTY_STRING',
          message: 'EXISTING source requires a non-empty contentHash string.',
        });
      } else {
        source = { kind: 'EXISTING', contentHash: raw.source.contentHash };
      }
    } else {
      issues.push({
        path: 'operation.source.kind',
        code: 'INVALID_ENUM',
        message: `Unsupported source.kind "${String(raw.source.kind)}". Expected PRIMITIVE, PART_JSON, or EXISTING.`,
      });
    }

    if (!source) return undefined;
    const op: HeadlessAsmInsertOperation = {
      type: 'ASM_INSERT',
      source,
      ...(isNonEmptyString(raw.name) ? { name: raw.name } : {}),
      ...(typeof raw.fixed === 'boolean' ? { fixed: raw.fixed } : {}),
      ...(initialTransform !== undefined ? { initialTransform } : {}),
      ...(color !== undefined ? { color } : {}),
    };
    return op;
  }

  if (type === 'ASM_QUERY_ENTITIES') {
    checkAllowedKeys(
      raw,
      new Set(['type', 'instanceId', 'kind', 'normalHint', 'extremeBy', 'surfaceType', 'radiusRange']),
      'operation',
      issues
    );
    if (!isNonEmptyString(raw.instanceId)) {
      issues.push({
        path: 'operation.instanceId',
        code: 'REQUIRED_NON_EMPTY_STRING',
        message: 'instanceId is required and must be a non-empty string.',
      });
    }
    if (raw.kind !== undefined && !isOneOf(raw.kind, QUERY_ENTITY_KINDS)) {
      issues.push({
        path: 'operation.kind',
        code: 'INVALID_ENUM',
        message: `kind must be one of: ${QUERY_ENTITY_KINDS.join(', ')}.`,
      });
    }
    if (raw.extremeBy !== undefined && !isOneOf(raw.extremeBy, EXTREME_BY_VALUES)) {
      issues.push({
        path: 'operation.extremeBy',
        code: 'INVALID_ENUM',
        message: `extremeBy must be one of: ${EXTREME_BY_VALUES.join(', ')}.`,
      });
    }
    if (raw.surfaceType !== undefined && !isOneOf(raw.surfaceType, DATUM_KINDS)) {
      issues.push({
        path: 'operation.surfaceType',
        code: 'INVALID_ENUM',
        message: `surfaceType must be one of: ${DATUM_KINDS.join(', ')}.`,
      });
    }
    let normalHint: Vector3D | undefined;
    if (raw.normalHint !== undefined) {
      normalHint = validateVector3(raw.normalHint, 'operation.normalHint', issues, true);
    }
    let radiusRange: [number, number] | undefined;
    if (raw.radiusRange !== undefined) {
      if (
        !Array.isArray(raw.radiusRange) ||
        raw.radiusRange.length !== 2 ||
        !isFiniteNumber(raw.radiusRange[0]) ||
        !isFiniteNumber(raw.radiusRange[1]) ||
        raw.radiusRange[0] > raw.radiusRange[1]
      ) {
        issues.push({
          path: 'operation.radiusRange',
          code: 'INVALID_RANGE',
          message: 'radiusRange must be a [min, max] finite number pair with min <= max.',
        });
      } else {
        radiusRange = [raw.radiusRange[0], raw.radiusRange[1]];
      }
    }
    if (!isNonEmptyString(raw.instanceId)) return undefined;
    const op: HeadlessAsmQueryEntitiesOperation = {
      type: 'ASM_QUERY_ENTITIES',
      instanceId: raw.instanceId,
      ...(isOneOf(raw.kind, QUERY_ENTITY_KINDS) ? { kind: raw.kind } : {}),
      ...(normalHint ? { normalHint } : {}),
      ...(isOneOf(raw.extremeBy, EXTREME_BY_VALUES) ? { extremeBy: raw.extremeBy } : {}),
      ...(isOneOf(raw.surfaceType, DATUM_KINDS) ? { surfaceType: raw.surfaceType } : {}),
      ...(radiusRange ? { radiusRange } : {}),
    };
    return op;
  }

  if (type === 'ASM_ADD_MATE') {
    checkAllowedKeys(
      raw,
      new Set([
        'type',
        'name',
        'mateType',
        'targetA',
        'targetB',
        'alignment',
        'value',
        'lockRotation',
        'targetA2',
        'targetB2',
        'symmetryPlane',
        'widthMode',
        'limitMin',
        'limitMax',
        'gearRatio',
        'screwPitch',
      ]),
      'operation',
      issues
    );
    if (!isOneOf(raw.mateType, MATE_TYPES)) {
      issues.push({
        path: 'operation.mateType',
        code: 'INVALID_ENUM',
        message: `mateType must be one of: ${MATE_TYPES.join(', ')}.`,
      });
    }
    const targetA = validateMateTargetInput(raw.targetA, 'operation.targetA', issues);
    const targetB = validateMateTargetInput(raw.targetB, 'operation.targetB', issues);
    const targetA2 =
      raw.targetA2 !== undefined
        ? validateMateTargetInput(raw.targetA2, 'operation.targetA2', issues)
        : undefined;
    const targetB2 =
      raw.targetB2 !== undefined
        ? validateMateTargetInput(raw.targetB2, 'operation.targetB2', issues)
        : undefined;
    const symmetryPlane =
      raw.symmetryPlane !== undefined
        ? validateMateTargetInput(raw.symmetryPlane, 'operation.symmetryPlane', issues)
        : undefined;

    if (raw.name !== undefined && !isNonEmptyString(raw.name)) {
      issues.push({ path: 'operation.name', code: 'INVALID_STRING', message: 'name must be non-empty.' });
    }
    if (raw.alignment !== undefined && !isOneOf(raw.alignment, MATE_ALIGNMENTS)) {
      issues.push({
        path: 'operation.alignment',
        code: 'INVALID_ENUM',
        message: `alignment must be one of: ${MATE_ALIGNMENTS.join(', ')}.`,
      });
    }
    if (raw.value !== undefined && !isFiniteNumber(raw.value)) {
      issues.push({ path: 'operation.value', code: 'INVALID_NUMBER', message: 'value must be a finite number.' });
    }
    if (raw.lockRotation !== undefined && typeof raw.lockRotation !== 'boolean') {
      issues.push({
        path: 'operation.lockRotation',
        code: 'INVALID_TYPE',
        message: 'lockRotation must be a boolean.',
      });
    }
    if (raw.widthMode !== undefined && !isOneOf(raw.widthMode, WIDTH_MATE_MODES)) {
      issues.push({
        path: 'operation.widthMode',
        code: 'INVALID_ENUM',
        message: `widthMode must be one of: ${WIDTH_MATE_MODES.join(', ')}.`,
      });
    }
    for (const numField of ['limitMin', 'limitMax', 'gearRatio', 'screwPitch'] as const) {
      if (raw[numField] !== undefined && !isFiniteNumber(raw[numField])) {
        issues.push({
          path: `operation.${numField}`,
          code: 'INVALID_NUMBER',
          message: `${numField} must be a finite number.`,
        });
      }
    }

    if (!isOneOf(raw.mateType, MATE_TYPES) || !targetA || !targetB) return undefined;
    const op: HeadlessAsmAddMateOperation = {
      type: 'ASM_ADD_MATE',
      mateType: raw.mateType,
      targetA,
      targetB,
      ...(isNonEmptyString(raw.name) ? { name: raw.name } : {}),
      ...(isOneOf(raw.alignment, MATE_ALIGNMENTS) ? { alignment: raw.alignment } : {}),
      ...(isFiniteNumber(raw.value) ? { value: raw.value } : {}),
      ...(typeof raw.lockRotation === 'boolean' ? { lockRotation: raw.lockRotation } : {}),
      ...(targetA2 ? { targetA2 } : {}),
      ...(targetB2 ? { targetB2 } : {}),
      ...(symmetryPlane ? { symmetryPlane } : {}),
      ...(isOneOf(raw.widthMode, WIDTH_MATE_MODES) ? { widthMode: raw.widthMode } : {}),
      ...(isFiniteNumber(raw.limitMin) ? { limitMin: raw.limitMin } : {}),
      ...(isFiniteNumber(raw.limitMax) ? { limitMax: raw.limitMax } : {}),
      ...(isFiniteNumber(raw.gearRatio) ? { gearRatio: raw.gearRatio } : {}),
      ...(isFiniteNumber(raw.screwPitch) ? { screwPitch: raw.screwPitch } : {}),
    };
    return op;
  }

  if (type === 'ASM_REMOVE_MATE') {
    checkAllowedKeys(raw, new Set(['type', 'mateId']), 'operation', issues);
    if (!isNonEmptyString(raw.mateId)) {
      issues.push({
        path: 'operation.mateId',
        code: 'REQUIRED_NON_EMPTY_STRING',
        message: 'mateId is required and must be a non-empty string.',
      });
      return undefined;
    }
    const op: HeadlessAsmRemoveMateOperation = {
      type: 'ASM_REMOVE_MATE',
      mateId: raw.mateId,
    };
    return op;
  }

  if (type === 'ASM_FIX') {
    checkAllowedKeys(raw, new Set(['type', 'instanceId', 'fixed']), 'operation', issues);
    if (!isNonEmptyString(raw.instanceId)) {
      issues.push({
        path: 'operation.instanceId',
        code: 'REQUIRED_NON_EMPTY_STRING',
        message: 'instanceId is required and must be a non-empty string.',
      });
    }
    if (typeof raw.fixed !== 'boolean') {
      issues.push({
        path: 'operation.fixed',
        code: 'INVALID_TYPE',
        message: 'fixed is required and must be a boolean.',
      });
    }
    if (!isNonEmptyString(raw.instanceId) || typeof raw.fixed !== 'boolean') return undefined;
    const op: HeadlessAsmFixOperation = {
      type: 'ASM_FIX',
      instanceId: raw.instanceId,
      fixed: raw.fixed,
    };
    return op;
  }

  if (type === 'ASM_SNAPSHOT') {
    checkAllowedKeys(raw, new Set(['type', 'bomMode']), 'operation', issues);
    if (raw.bomMode !== undefined && !isOneOf(raw.bomMode, BOM_MODES)) {
      issues.push({
        path: 'operation.bomMode',
        code: 'INVALID_ENUM',
        message: `bomMode must be one of: ${BOM_MODES.join(', ')}.`,
      });
    }
    const op: HeadlessAsmSnapshotOperation = {
      type: 'ASM_SNAPSHOT',
      ...(isOneOf(raw.bomMode, BOM_MODES) ? { bomMode: raw.bomMode } : {}),
    };
    return op;
  }

  if (type === 'ASM_CHECK_INTERFERENCE') {
    checkAllowedKeys(
      raw,
      new Set([
        'type',
        'scope',
        'treatCoincidenceAsInterference',
        'minClearance',
        'fuzzyToleranceMm',
        'includeMesh',
        'timeoutMs',
      ]),
      'operation',
      issues
    );
    let scope: 'all' | string[] | undefined;
    if (raw.scope !== undefined) {
      if (raw.scope === 'all') {
        scope = 'all';
      } else if (Array.isArray(raw.scope) && raw.scope.every(isNonEmptyString)) {
        scope = [...raw.scope];
      } else {
        issues.push({
          path: 'operation.scope',
          code: 'INVALID_SCOPE',
          message: 'scope must be "all" or an array of non-empty instanceId strings.',
        });
      }
    }
    for (const boolField of ['treatCoincidenceAsInterference', 'includeMesh'] as const) {
      if (raw[boolField] !== undefined && typeof raw[boolField] !== 'boolean') {
        issues.push({
          path: `operation.${boolField}`,
          code: 'INVALID_TYPE',
          message: `${boolField} must be a boolean.`,
        });
      }
    }
    for (const numField of ['minClearance', 'fuzzyToleranceMm', 'timeoutMs'] as const) {
      if (raw[numField] !== undefined && (!isFiniteNumber(raw[numField]) || raw[numField] < 0)) {
        issues.push({
          path: `operation.${numField}`,
          code: 'INVALID_NUMBER',
          message: `${numField} must be a non-negative finite number.`,
        });
      }
    }
    const op: HeadlessAsmCheckInterferenceOperation = {
      type: 'ASM_CHECK_INTERFERENCE',
      ...(scope !== undefined ? { scope } : {}),
      ...(typeof raw.treatCoincidenceAsInterference === 'boolean'
        ? { treatCoincidenceAsInterference: raw.treatCoincidenceAsInterference }
        : {}),
      ...(isFiniteNumber(raw.minClearance) ? { minClearance: raw.minClearance } : {}),
      ...(isFiniteNumber(raw.fuzzyToleranceMm) ? { fuzzyToleranceMm: raw.fuzzyToleranceMm } : {}),
      ...(typeof raw.includeMesh === 'boolean' ? { includeMesh: raw.includeMesh } : {}),
      ...(isFiniteNumber(raw.timeoutMs) ? { timeoutMs: raw.timeoutMs } : {}),
    };
    return op;
  }

  if (type === 'ASM_CHECK_CLEARANCE') {
    checkAllowedKeys(
      raw,
      new Set(['type', 'scope', 'minClearance', 'fuzzyToleranceMm', 'timeoutMs']),
      'operation',
      issues
    );
    let scope: 'all' | string[] | undefined;
    if (raw.scope !== undefined) {
      if (raw.scope === 'all') {
        scope = 'all';
      } else if (Array.isArray(raw.scope) && raw.scope.every(isNonEmptyString)) {
        scope = [...raw.scope];
      } else {
        issues.push({
          path: 'operation.scope',
          code: 'INVALID_SCOPE',
          message: 'scope must be "all" or an array of non-empty instanceId strings.',
        });
      }
    }
    if (raw.minClearance !== undefined && (!isFiniteNumber(raw.minClearance) || raw.minClearance < 0)) {
      issues.push({
        path: 'operation.minClearance',
        code: 'INVALID_NUMBER',
        message: 'minClearance must be a non-negative finite number.',
      });
    }
    if (
      raw.fuzzyToleranceMm !== undefined &&
      (!isFiniteNumber(raw.fuzzyToleranceMm) || raw.fuzzyToleranceMm <= 0)
    ) {
      issues.push({
        path: 'operation.fuzzyToleranceMm',
        code: 'INVALID_NUMBER',
        message: 'fuzzyToleranceMm must be a positive finite number.',
      });
    }
    if (raw.timeoutMs !== undefined && (!isFiniteNumber(raw.timeoutMs) || raw.timeoutMs < 0)) {
      issues.push({
        path: 'operation.timeoutMs',
        code: 'INVALID_NUMBER',
        message: 'timeoutMs must be a non-negative finite number.',
      });
    }
    const op: HeadlessAsmCheckClearanceOperation = {
      type: 'ASM_CHECK_CLEARANCE',
      ...(scope !== undefined ? { scope } : {}),
      ...(isFiniteNumber(raw.minClearance) ? { minClearance: raw.minClearance } : {}),
      ...(isFiniteNumber(raw.fuzzyToleranceMm) ? { fuzzyToleranceMm: raw.fuzzyToleranceMm } : {}),
      ...(isFiniteNumber(raw.timeoutMs) ? { timeoutMs: raw.timeoutMs } : {}),
    };
    return op;
  }

  if (type === 'ASM_EXPLODE') {
    checkAllowedKeys(
      raw,
      new Set(['type', 'action', 'viewId', 'name', 'steps', 'activate', 'progress']),
      'operation',
      issues
    );
    if (!isOneOf(raw.action, ASM_EXPLODE_ACTIONS)) {
      issues.push({
        path: 'operation.action',
        code: 'INVALID_ENUM',
        message: `action must be one of: ${ASM_EXPLODE_ACTIONS.join(', ')}.`,
      });
      return undefined;
    }
    const action = raw.action;

    if (raw.viewId !== undefined && raw.viewId !== null && !isNonEmptyString(raw.viewId)) {
      issues.push({
        path: 'operation.viewId',
        code: 'INVALID_STRING',
        message: 'viewId must be a non-empty string or null.',
      });
    }
    if (raw.name !== undefined && !isNonEmptyString(raw.name)) {
      issues.push({
        path: 'operation.name',
        code: 'INVALID_STRING',
        message: 'name must be a non-empty string.',
      });
    }
    if (raw.activate !== undefined && typeof raw.activate !== 'boolean') {
      issues.push({
        path: 'operation.activate',
        code: 'INVALID_TYPE',
        message: 'activate must be a boolean.',
      });
    }
    if (raw.progress !== undefined && (!isFiniteNumber(raw.progress) || raw.progress < 0 || raw.progress > 1)) {
      issues.push({
        path: 'operation.progress',
        code: 'INVALID_NUMBER',
        message: 'progress must be a finite number between 0 and 1.',
      });
    }

    let steps: HeadlessAsmExplodeStepInput[] | undefined;
    if (raw.steps !== undefined) {
      if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
        issues.push({
          path: 'operation.steps',
          code: 'INVALID_ARRAY',
          message: 'steps must be a non-empty array of explode step objects.',
        });
      } else {
        steps = [];
        const stepAllowedKeys = new Set([
          'stepId',
          'name',
          'instanceIds',
          'translation',
          'radialOrigin',
          'radialAxis',
          'radialDistance',
          'rotationAxis',
          'rotationAngleDeg',
        ]);
        for (let i = 0; i < raw.steps.length; i += 1) {
          const st = raw.steps[i];
          const stPath = `operation.steps[${i}]`;
          if (!isPlainObject(st)) {
            issues.push({
              path: stPath,
              code: 'INVALID_TYPE',
              message: 'Each explode step must be an object.',
            });
            continue;
          }
          checkAllowedKeys(st, stepAllowedKeys, stPath, issues);
          if (st.stepId !== undefined && !isNonEmptyString(st.stepId)) {
            issues.push({
              path: `${stPath}.stepId`,
              code: 'INVALID_STRING',
              message: 'stepId must be a non-empty string.',
            });
          }
          if (st.name !== undefined && !isNonEmptyString(st.name)) {
            issues.push({
              path: `${stPath}.name`,
              code: 'INVALID_STRING',
              message: 'name must be a non-empty string.',
            });
          }
          let instanceIds: string[] | undefined;
          if (!Array.isArray(st.instanceIds) || st.instanceIds.length === 0 || !st.instanceIds.every(isNonEmptyString)) {
            issues.push({
              path: `${stPath}.instanceIds`,
              code: 'INVALID_ARRAY',
              message: 'instanceIds must be a non-empty array of non-empty strings.',
            });
          } else {
            instanceIds = [...st.instanceIds];
          }
          const translation = validateVector3(st.translation, `${stPath}.translation`, issues, false);
          let radialOrigin: Vector3D | undefined;
          if (st.radialOrigin !== undefined) {
            radialOrigin = validateVector3(st.radialOrigin, `${stPath}.radialOrigin`, issues, false);
          }
          let radialAxis: Vector3D | undefined;
          if (st.radialAxis !== undefined) {
            radialAxis = validateVector3(st.radialAxis, `${stPath}.radialAxis`, issues, true);
          }
          if (st.radialDistance !== undefined && !isFiniteNumber(st.radialDistance)) {
            issues.push({
              path: `${stPath}.radialDistance`,
              code: 'INVALID_NUMBER',
              message: 'radialDistance must be a finite number.',
            });
          }
          let rotationAxis: Vector3D | undefined;
          if (st.rotationAxis !== undefined) {
            rotationAxis = validateVector3(st.rotationAxis, `${stPath}.rotationAxis`, issues, true);
          }
          if (st.rotationAngleDeg !== undefined && !isFiniteNumber(st.rotationAngleDeg)) {
            issues.push({
              path: `${stPath}.rotationAngleDeg`,
              code: 'INVALID_NUMBER',
              message: 'rotationAngleDeg must be a finite number.',
            });
          }
          if (instanceIds && translation) {
            steps.push({
              ...(isNonEmptyString(st.stepId) ? { stepId: st.stepId } : {}),
              ...(isNonEmptyString(st.name) ? { name: st.name } : {}),
              instanceIds,
              translation,
              ...(radialOrigin ? { radialOrigin } : {}),
              ...(radialAxis ? { radialAxis } : {}),
              ...(isFiniteNumber(st.radialDistance) ? { radialDistance: st.radialDistance } : {}),
              ...(rotationAxis ? { rotationAxis } : {}),
              ...(isFiniteNumber(st.rotationAngleDeg) ? { rotationAngleDeg: st.rotationAngleDeg } : {}),
            });
          }
        }
      }
    }

    if (action === 'UPSERT') {
      if (!steps || steps.length === 0) {
        issues.push({
          path: 'operation.steps',
          code: 'REQUIRED_FIELD',
          message: 'ASM_EXPLODE UPSERT requires a non-empty steps array.',
        });
      }
      if (raw.viewId === null) {
        issues.push({
          path: 'operation.viewId',
          code: 'INVALID_STRING',
          message: 'ASM_EXPLODE UPSERT viewId cannot be null.',
        });
      }
    } else if (action === 'SET_PROGRESS') {
      if (!isFiniteNumber(raw.progress)) {
        issues.push({
          path: 'operation.progress',
          code: 'REQUIRED_FIELD',
          message: 'ASM_EXPLODE SET_PROGRESS requires progress in [0, 1].',
        });
      }
      if (raw.viewId === null) {
        issues.push({
          path: 'operation.viewId',
          code: 'INVALID_STRING',
          message: 'ASM_EXPLODE SET_PROGRESS viewId cannot be null.',
        });
      }
    } else if (action === 'ACTIVATE') {
      if (raw.viewId === undefined) {
        issues.push({
          path: 'operation.viewId',
          code: 'REQUIRED_FIELD',
          message: 'ASM_EXPLODE ACTIVATE requires viewId (string or null).',
        });
      }
    } else if (action === 'REMOVE') {
      if (!isNonEmptyString(raw.viewId)) {
        issues.push({
          path: 'operation.viewId',
          code: 'REQUIRED_NON_EMPTY_STRING',
          message: 'ASM_EXPLODE REMOVE requires a non-empty viewId string.',
        });
      }
    } else if (action === 'EVALUATE') {
      if (raw.viewId === null) {
        issues.push({
          path: 'operation.viewId',
          code: 'INVALID_STRING',
          message: 'ASM_EXPLODE EVALUATE viewId cannot be null.',
        });
      }
    }

    const op: HeadlessAsmExplodeOperation = {
      type: 'ASM_EXPLODE',
      action,
      ...(raw.viewId !== undefined ? { viewId: raw.viewId as string | null } : {}),
      ...(isNonEmptyString(raw.name) ? { name: raw.name } : {}),
      ...(steps !== undefined ? { steps } : {}),
      ...(typeof raw.activate === 'boolean' ? { activate: raw.activate } : {}),
      ...(isFiniteNumber(raw.progress) ? { progress: raw.progress } : {}),
    };
    return op;
  }

  if (type === 'ASM_EXPORT') {
    checkAllowedKeys(
      raw,
      new Set(['type', 'format', 'schema', 'filename', 'delivery', 'download']),
      'operation',
      issues
    );
    if (!isOneOf(raw.format, ASM_EXPORT_FORMATS)) {
      issues.push({
        path: 'operation.format',
        code: 'INVALID_ENUM',
        message: `format must be one of: ${ASM_EXPORT_FORMATS.join(', ')}.`,
      });
    }
    if (raw.schema !== undefined && !isOneOf(raw.schema, ASM_STEP_SCHEMAS)) {
      issues.push({
        path: 'operation.schema',
        code: 'INVALID_ENUM',
        message: `schema must be one of: ${ASM_STEP_SCHEMAS.join(', ')}.`,
      });
    }
    if (raw.filename !== undefined && !isNonEmptyString(raw.filename)) {
      issues.push({
        path: 'operation.filename',
        code: 'INVALID_STRING',
        message: 'filename must be a non-empty string.',
      });
    }
    if (raw.delivery !== undefined && !isOneOf(raw.delivery, ASM_EXPORT_DELIVERIES)) {
      issues.push({
        path: 'operation.delivery',
        code: 'INVALID_ENUM',
        message: `delivery must be one of: ${ASM_EXPORT_DELIVERIES.join(', ')}.`,
      });
    }
    if (raw.download !== undefined && typeof raw.download !== 'boolean') {
      issues.push({
        path: 'operation.download',
        code: 'INVALID_TYPE',
        message: 'download must be a boolean.',
      });
    }
    const op: HeadlessAsmExportOperation = {
      type: 'ASM_EXPORT',
      format: isOneOf(raw.format, ASM_EXPORT_FORMATS) ? raw.format : 'STEP',
      ...(isOneOf(raw.schema, ASM_STEP_SCHEMAS) ? { schema: raw.schema } : {}),
      ...(isNonEmptyString(raw.filename) ? { filename: raw.filename.trim() } : {}),
      ...(isOneOf(raw.delivery, ASM_EXPORT_DELIVERIES) ? { delivery: raw.delivery } : {}),
      ...(typeof raw.download === 'boolean' ? { download: raw.download } : {}),
    };
    return op;
  }

  issues.push({
    path: 'operation.type',
    code: 'UNSUPPORTED_OPERATION',
    message: `Unsupported assembly operation.type: ${String(type)}. Supported types: ${ASSEMBLY_OPERATION_TYPES.join(', ')}.`,
  });
  return undefined;
}

export function validateAssemblyCommand(
  input: unknown
):
  | { valid: true; command: AIAssemblyCommandEnvelope }
  | { valid: false; issues: HeadlessValidationIssue[] } {
  const issues: HeadlessValidationIssue[] = [];
  if (!isPlainObject(input)) {
    return {
      valid: false,
      issues: [{ path: '', code: 'INVALID_TYPE', message: 'Command envelope must be a JSON object.' }],
    };
  }

  checkAllowedKeys(input, ENVELOPE_ALLOWED_KEYS, '', issues);

  if (input.schemaVersion !== '1.0') {
    issues.push({
      path: 'schemaVersion',
      code: 'INVALID_SCHEMA_VERSION',
      message: 'schemaVersion must be "1.0".',
    });
  }

  if (!isNonEmptyString(input.commandId)) {
    issues.push({
      path: 'commandId',
      code: 'REQUIRED_NON_EMPTY_STRING',
      message: 'commandId is required and must be a non-empty string.',
    });
  }

  if (!isNonEmptyString(input.baseRevision)) {
    issues.push({
      path: 'baseRevision',
      code: 'REQUIRED_NON_EMPTY_STRING',
      message: 'baseRevision is required and must be a non-empty string.',
    });
  }

  if (!isOneOf(input.mode, COMMAND_MODES)) {
    issues.push({
      path: 'mode',
      code: 'INVALID_ENUM',
      message: `mode must be one of: ${COMMAND_MODES.join(', ')}.`,
    });
  }

  if (input.bodyId !== undefined && !isNonEmptyString(input.bodyId)) {
    issues.push({
      path: 'bodyId',
      code: 'INVALID_STRING',
      message: 'bodyId must be a non-empty string when provided.',
    });
  }

  if (input.previewId !== undefined && !isNonEmptyString(input.previewId)) {
    issues.push({
      path: 'previewId',
      code: 'INVALID_STRING',
      message: 'previewId must be a non-empty string when provided.',
    });
  }

  let operation: HeadlessAssemblyOperation | undefined;
  if (!isPlainObject(input.operation)) {
    issues.push({
      path: 'operation',
      code: 'INVALID_TYPE',
      message: 'operation is required and must be an object.',
    });
  } else {
    operation = validateAssemblyOperation(input.operation, issues);
  }

  if (issues.length > 0 || !operation) {
    return { valid: false, issues };
  }

  const command: AIAssemblyCommandEnvelope = {
    schemaVersion: '1.0',
    commandId: input.commandId as string,
    baseRevision: input.baseRevision as string,
    mode: input.mode as HeadlessCommandMode,
    operation,
    ...(input.bodyId !== undefined ? { bodyId: input.bodyId as string } : {}),
    ...(input.previewId !== undefined ? { previewId: input.previewId as string } : {}),
  };

  return { valid: true, command };
}

// ---------------------------------------------------------------------------
// Semantic Mate Target Resolver (GEOMETRY_QUERY / PERSISTENT_ID / LOCAL_INDEX)
// ---------------------------------------------------------------------------

function normalizeVec(v: Vector3D): Vector3D | null {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len <= 1e-12) return null;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function dotVec(a: Vector3D, b: Vector3D): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function roundVec(v: Vector3D): Vector3D {
  return {
    x: Math.round(v.x * 1e6) / 1e6,
    y: Math.round(v.y * 1e6) / 1e6,
    z: Math.round(v.z * 1e6) / 1e6,
  };
}

interface WorldCatalogCandidate {
  entity: AssemblyDatumEntity;
  worldOrigin: Vector3D;
  worldDirection?: Vector3D;
  score: number;
  distanceToPoint?: number;
  matchReasons: string[];
}

function toSemanticCandidate(
  c: WorldCatalogCandidate,
  partId: string
): SemanticResolveCandidate {
  return {
    localIndex: c.entity.localIndex,
    subType: c.entity.subType as SemanticSubShapeType,
    persistentId: c.entity.subShapeRef.persistentId,
    sourceFeatureId: partId,
    score: c.score,
    lengthOrArea: c.entity.areaOrLength,
    centroid: roundVec(c.worldOrigin),
    ...(c.worldDirection ? { directionOrNormal: roundVec(c.worldDirection) } : {}),
    ...(c.entity.subType === 'FACE'
      ? { surfaceType: c.entity.kind as SemanticResolveCandidate['surfaceType'] }
      : {}),
    ...(c.entity.subType === 'EDGE'
      ? { curveType: c.entity.kind as SemanticResolveCandidate['curveType'] }
      : {}),
    ...(c.distanceToPoint !== undefined ? { distanceToPoint: c.distanceToPoint } : {}),
    matchReasons: c.matchReasons,
  };
}

function resolveMateTargetInput(
  input: HeadlessAsmMateTargetInput,
  slot: string
):
  | { ok: true; target: MateTarget; outcome?: SemanticResolveOutcome }
  | { ok: false; error: HeadlessError; outcome?: SemanticResolveOutcome } {
  const state = useAssemblyStore.getState();
  const inst = state.instances[input.instanceId];

  // Direct MateTarget (e.g. from ASM_QUERY_ENTITIES entities[i].target)
  if (!('selector' in input)) {
    if (!inst) {
      return {
        ok: false,
        error: {
          code: 'INSTANCE_NOT_FOUND',
          message: `${slot}: instance "${input.instanceId}" not found.`,
          details: { slot, instanceId: input.instanceId },
        },
      };
    }
    return { ok: true, target: input };
  }

  // Semantic selector target: { instanceId, selector }
  const { instanceId, selector } = input;
  if (!inst) {
    return {
      ok: false,
      error: {
        code: 'TOPO_REF_MISSING',
        message: `${slot}: cannot resolve selector because instance "${instanceId}" does not exist.`,
        details: { slot, instanceId, selector, candidates: [] },
      },
      outcome: {
        ok: false,
        status: 'MISSING',
        selector,
        resolved: [],
        candidates: [],
        errorCode: 'TOPO_REF_MISSING',
        message: `Instance "${instanceId}" does not exist.`,
      },
    };
  }

  const hash = inst.contentHash ?? inst.partDocumentId;
  const proto = state.prototypes[hash];
  if (!proto || proto.entityCatalog.length === 0) {
    return {
      ok: false,
      error: {
        code: 'TOPO_REF_MISSING',
        message: `${slot}: prototype for instance "${instanceId}" has no queryable entityCatalog.`,
        details: { slot, instanceId, selector, candidates: [] },
      },
      outcome: {
        ok: false,
        status: 'MISSING',
        selector,
        resolved: [],
        candidates: [],
        errorCode: 'TOPO_REF_MISSING',
        message: `Prototype for "${instanceId}" has empty entityCatalog.`,
      },
    };
  }

  const worldEntries: WorldCatalogCandidate[] = proto.entityCatalog
    .filter((e) => e.subType === selector.subType)
    .map((entity) => ({
      entity,
      worldOrigin: transformPointByMatrix(entity.origin, inst.transformMatrix),
      worldDirection: entity.direction
        ? transformDirectionByMatrix(entity.direction, inst.transformMatrix)
        : undefined,
      score: 0,
      matchReasons: [],
    }));

  let matched: WorldCatalogCandidate[] = [];

  if (selector.kind === 'PERSISTENT_ID') {
    matched = worldEntries
      .filter(
        (c) =>
          c.entity.subShapeRef.persistentId === selector.persistentId ||
          c.entity.id === selector.persistentId
      )
      .map((c) => ({ ...c, score: 100, matchReasons: [`persistentId=${selector.persistentId}`] }));
  } else if (selector.kind === 'LOCAL_INDEX') {
    matched = worldEntries
      .filter((c) => c.entity.localIndex === selector.localIndex)
      .map((c) => ({ ...c, score: 100, matchReasons: [`localIndex=${selector.localIndex}`] }));
  } else {
    const q = selector.query;
    const normTarget = q.normal ? normalizeVec(q.normal) : null;
    const normCosMin = Math.cos(((q.normalToleranceDeg ?? DEFAULT_ANGLE_TOL_DEG) * Math.PI) / 180);
    const dirTarget = q.direction ? normalizeVec(q.direction) : null;
    const dirCosMin = Math.cos(
      ((q.directionToleranceDeg ?? DEFAULT_ANGLE_TOL_DEG) * Math.PI) / 180
    );

    for (const entry of worldEntries) {
      const reasons: string[] = [];
      let score = 0;

      if (q.surfaceType && entry.entity.kind !== q.surfaceType) continue;
      if (q.surfaceType) reasons.push(`surfaceType=${q.surfaceType}`);

      if (q.curveType && entry.entity.kind !== q.curveType) continue;
      if (q.curveType) reasons.push(`curveType=${q.curveType}`);

      if (q.areaRange) {
        if (q.areaRange.min !== undefined && entry.entity.areaOrLength < q.areaRange.min) continue;
        if (q.areaRange.max !== undefined && entry.entity.areaOrLength > q.areaRange.max) continue;
        reasons.push('areaRange');
      }

      if (q.lengthRange) {
        if (q.lengthRange.min !== undefined && entry.entity.areaOrLength < q.lengthRange.min) {
          continue;
        }
        if (q.lengthRange.max !== undefined && entry.entity.areaOrLength > q.lengthRange.max) {
          continue;
        }
        reasons.push('lengthRange');
      }

      if (q.centroidBounds) {
        const { min, max } = q.centroidBounds;
        const p = entry.worldOrigin;
        if (min?.x !== undefined && p.x < min.x) continue;
        if (min?.y !== undefined && p.y < min.y) continue;
        if (min?.z !== undefined && p.z < min.z) continue;
        if (max?.x !== undefined && p.x > max.x) continue;
        if (max?.y !== undefined && p.y > max.y) continue;
        if (max?.z !== undefined && p.z > max.z) continue;
        reasons.push('centroidBounds');
      }

      if (normTarget) {
        const wd = entry.worldDirection ? normalizeVec(entry.worldDirection) : null;
        if (!wd) continue;
        const cos = dotVec(wd, normTarget);
        if (cos < normCosMin - 1e-9) continue;
        score += cos * 100;
        reasons.push(`normalDot=${cos.toFixed(4)}`);
      }

      if (dirTarget) {
        const wd = entry.worldDirection ? normalizeVec(entry.worldDirection) : null;
        if (!wd) continue;
        const absCos = Math.abs(dotVec(wd, dirTarget));
        if (absCos < dirCosMin - 1e-9) continue;
        score += absCos * 100;
        reasons.push(`dirDot=${absCos.toFixed(4)}`);
      }

      let distanceToPoint: number | undefined;
      if (q.nearestPoint) {
        const pt = q.nearestPoint.point;
        distanceToPoint = Math.hypot(
          entry.worldOrigin.x - pt.x,
          entry.worldOrigin.y - pt.y,
          entry.worldOrigin.z - pt.z
        );
        if (
          q.nearestPoint.maxDistance !== undefined &&
          distanceToPoint > q.nearestPoint.maxDistance + 1e-9
        ) {
          continue;
        }
        score -= distanceToPoint;
        reasons.push(`dist=${distanceToPoint.toFixed(3)}`);
      }

      matched.push({
        ...entry,
        score,
        distanceToPoint,
        matchReasons: reasons,
      });
    }

    if (q.nearestPoint && matched.length > 1) {
      matched.sort((a, b) => (a.distanceToPoint ?? Infinity) - (b.distanceToPoint ?? Infinity));
      const d0 = matched[0].distanceToPoint ?? Infinity;
      const d1 = matched[1].distanceToPoint ?? Infinity;
      if (d1 - d0 > NEAREST_TIE_BREAK_EPS_MM) {
        matched = [matched[0]];
      }
    }
  }

  if (matched.length === 0) {
    const fallbackCandidates = worldEntries
      .slice(0, 12)
      .map((c) => toSemanticCandidate(c, proto.partId));
    return {
      ok: false,
      error: {
        code: 'TOPO_REF_MISSING',
        message: `${slot}: semantic selector matched 0 ${selector.subType} entities on instance "${instanceId}".`,
        details: {
          slot,
          instanceId,
          selector,
          candidates: fallbackCandidates,
        },
      },
      outcome: {
        ok: false,
        status: 'MISSING',
        selector,
        resolved: [],
        candidates: fallbackCandidates,
        errorCode: 'TOPO_REF_MISSING',
        message: `Matched 0 ${selector.subType} entities on "${instanceId}".`,
      },
    };
  }

  if (matched.length > 1) {
    const ambiguousCandidates = matched.map((c) => toSemanticCandidate(c, proto.partId));
    return {
      ok: false,
      error: {
        code: 'TOPO_REF_AMBIGUOUS',
        message: `${slot}: semantic selector matched ${matched.length} ${selector.subType} entities on instance "${instanceId}" (expected exactly 1).`,
        details: {
          slot,
          instanceId,
          selector,
          matchCount: matched.length,
          candidates: ambiguousCandidates,
        },
      },
      outcome: {
        ok: false,
        status: 'AMBIGUOUS',
        selector,
        resolved: [],
        candidates: ambiguousCandidates,
        errorCode: 'TOPO_REF_AMBIGUOUS',
        message: `Matched ${matched.length} ${selector.subType} entities on "${instanceId}".`,
      },
    };
  }

  const winner = matched[0];
  const candidateSummary = toSemanticCandidate(winner, proto.partId);
  const target: MateTarget = {
    instanceId: inst.instanceId,
    instancePath: inst.instancePath ?? [inst.instanceId],
    partId: proto.partId,
    subShapeRef: winner.entity.subShapeRef,
    cachedLocalDatum: winner.entity,
  };

  return {
    ok: true,
    target,
    outcome: {
      ok: true,
      status: 'MATCHED',
      selector,
      resolved: [candidateSummary],
      matchedRefs: [winner.entity.subShapeRef],
    },
  };
}

// ---------------------------------------------------------------------------
// Read-Only DOF Summary Fallback
// ---------------------------------------------------------------------------

function getReadOnlyDofReport(): AssemblyDofReport {
  const s = useAssemblyStore.getState();
  if (s.lastDofReport) {
    return deepCloneJson(s.lastDofReport);
  }
  const instancesReport: AssemblyDofReport['instances'] = {};
  let totalDof = 0;
  for (const inst of Object.values(s.instances)) {
    const remaining = inst.isFixed ? 0 : (inst.remainingDof ?? 6);
    totalDof += remaining;
    instancesReport[inst.instanceId] = {
      instanceId: inst.instanceId,
      status: inst.isFixed ? 'FIXED' : (inst.dofStatus ?? 'UNDER_DEFINED'),
      remainingDof: remaining,
      freeTranslationAxes: inst.freeTranslationAxes ? deepCloneJson(inst.freeTranslationAxes) : [],
      freeRotationAxes: inst.freeRotationAxes ? deepCloneJson(inst.freeRotationAxes) : [],
    };
  }
  return {
    totalDof,
    status: totalDof === 0 ? 'FULLY_DEFINED' : 'UNDER_DEFINED',
    instances: instancesReport,
    conflictingMateIds: [...s.conflictingMateIds],
    redundantMateIds: [],
    singularMateIds: [],
    conditionNumber: 1,
    rank: 0,
    equationCount: 0,
    variableCount: Object.values(s.instances).filter((i) => !i.isFixed).length * 6,
  };
}

function extractRawMeta(raw: unknown): {
  commandId: string;
  baseRevision: string;
  mode: HeadlessCommandMode;
  operationType?: HeadlessAssemblyOperationType;
} {
  if (!isPlainObject(raw)) {
    return { commandId: '', baseRevision: '', mode: 'PREVIEW' };
  }
  const opType =
    isPlainObject(raw.operation) && isAssemblyOperationType(raw.operation.type)
      ? raw.operation.type
      : undefined;
  return {
    commandId: typeof raw.commandId === 'string' ? raw.commandId : '',
    baseRevision: typeof raw.baseRevision === 'string' ? raw.baseRevision : '',
    mode: raw.mode === 'COMMIT' ? 'COMMIT' : 'PREVIEW',
    ...(opType ? { operationType: opType } : {}),
  };
}

// ---------------------------------------------------------------------------
// HeadlessAssemblyJsonEngine
// ---------------------------------------------------------------------------

export class HeadlessAssemblyJsonEngine {
  private readonly asm: WindowFwcHeadlessAssemblyAPI;
  private readonly ensureWorkerReady?: () => Promise<void>;
  private readonly buildPartDocument?: BuildIsolatedPartDocumentFn;
  private revisionCounter = 0;
  private currentRevision: HeadlessRevisionId = 'rev-0';
  private previewCounter = 0;
  private readonly history = new Map<HeadlessRevisionId, AssemblyStoreSnapshot>();

  constructor(deps: HeadlessAssemblyJsonEngineDeps) {
    this.asm = deps.asm;
    this.ensureWorkerReady = deps.ensureWorkerReady;
    this.buildPartDocument = deps.buildPartDocument;
    this.history.set(this.currentRevision, captureAssemblyStoreSnapshot());
  }

  public getCurrentRevision(): HeadlessRevisionId {
    return this.currentRevision;
  }

  public hasRevision(rev: HeadlessRevisionId): boolean {
    return this.history.has(rev);
  }

  public reset(): void {
    this.revisionCounter = 0;
    this.currentRevision = 'rev-0';
    this.previewCounter = 0;
    this.history.clear();
    this.history.set(this.currentRevision, captureAssemblyStoreSnapshot());
  }

  public getSchema(): typeof ASSEMBLY_COMMAND_JSON_SCHEMA {
    return deepCloneJson(ASSEMBLY_COMMAND_JSON_SCHEMA);
  }

  public rollback(targetRevision: HeadlessRevisionId): HeadlessRollbackResult {
    const snap = this.history.get(targetRevision);
    if (!snap) {
      return {
        ok: false,
        revision: this.currentRevision,
        error: {
          code: 'ROLLBACK_FAILED',
          message: `Assembly revision "${targetRevision}" does not exist in history.`,
        },
      };
    }
    restoreAssemblyStoreSnapshot(snap);
    this.currentRevision = targetRevision;
    return {
      ok: true,
      revision: this.currentRevision,
    };
  }

  public async execute(rawCommand: unknown): Promise<HeadlessTransactionResult> {
    const unresolved = findFirstUnresolvedRef(rawCommand);
    if (unresolved) {
      const meta = extractRawMeta(rawCommand);
      return {
        ok: false,
        mode: meta.mode,
        commandId: meta.commandId,
        ...(meta.operationType ? { operationType: meta.operationType } : {}),
        baseRevision: meta.baseRevision,
        newRevision: this.currentRevision,
        error: {
          code: 'REF_RESOLUTION_ERROR',
          message: `Unresolved $ref "${String(unresolved.ref)}" at "${unresolved.path}". $ref expressions are only supported inside executeBatch().`,
          details: { path: unresolved.path, ref: unresolved.ref },
        },
        rolledBack: false,
      };
    }
    return this.executeSingleResolved(rawCommand, { sandboxPreview: true });
  }

  public async executeBatch(
    commands: readonly unknown[],
    options?: HeadlessBatchOptions
  ): Promise<HeadlessBatchResult> {
    const startRevision = this.currentRevision;
    const atomic = options?.atomic !== false;
    const autoChainRevision = options?.autoChainRevision !== false;
    const results: HeadlessTransactionResult[] = [];

    if (commands.length === 0) {
      return {
        ok: true,
        startRevision,
        finalRevision: startRevision,
        rolledBack: false,
        results,
      };
    }

    // 判斷整批是否皆為 PREVIEW 模式：若是，採整批沙盒執行（讓步驟間 $ref 可串接）並於結束後還原狀態
    const isAllPreviewBatch = commands.every(
      (step) => isPlainObject(step) && step.mode === 'PREVIEW'
    );

    const batchStartSnap = captureAssemblyStoreSnapshot();
    const prevStatusMessage = useUIStore.getState().statusMessage;
    const startHistoryKeys = new Set(this.history.keys());
    const startCounter = this.revisionCounter;

    const restoreBatchStart = (): void => {
      restoreAssemblyStoreSnapshot(batchStartSnap);
      useUIStore.getState().setStatusMessage(prevStatusMessage);
      this.currentRevision = startRevision;
      this.revisionCounter = startCounter;
      for (const key of Array.from(this.history.keys())) {
        if (!startHistoryKeys.has(key)) {
          this.history.delete(key);
        }
      }
    };

    let expectedRevision = startRevision;
    let firstFailedIndex: number | undefined;
    let firstError: HeadlessError | undefined;
    const completedById = new Map<string, HeadlessTransactionResult>();

    try {
      for (let i = 0; i < commands.length; i += 1) {
        const rawStep = commands[i];

        // 1. 解析本步驟中的 $ref（引用前步回傳的 instanceId / entity target 等）
        const refRes = resolveStepRefs(rawStep, completedById, results);
        if (!refRes.ok) {
          const meta = extractRawMeta(rawStep);
          const failedTx: HeadlessTransactionResult = {
            ok: false,
            mode: meta.mode,
            commandId: meta.commandId,
            ...(meta.operationType ? { operationType: meta.operationType } : {}),
            baseRevision: meta.baseRevision,
            newRevision: this.currentRevision,
            error: refRes.error,
            rolledBack: false,
          };
          results.push(failedTx);
          if (firstFailedIndex === undefined) {
            firstFailedIndex = i;
            firstError = refRes.error;
          }
          if (atomic) {
            restoreBatchStart();
            return {
              ok: false,
              startRevision,
              finalRevision: startRevision,
              rolledBack: true,
              failedStepIndex: i,
              results,
              error: refRes.error,
            };
          }
          continue;
        }

        const resolvedStep = refRes.value;
        const stepCommand =
          autoChainRevision && i > 0 && isPlainObject(resolvedStep)
            ? { ...resolvedStep, baseRevision: expectedRevision }
            : resolvedStep;

        // 若為全 PREVIEW 批次，讓步驟於批次沙盒內持續生效（直到 finally 統一回滾），
        // 讓 step 0 ASM_CREATE -> step 1 ASM_INSERT -> step 5 ASM_ADD_MATE 能無副作用預演完整流程。
        const stepResult = await this.executeSingleResolved(stepCommand, {
          sandboxPreview: !isAllPreviewBatch,
        });
        results.push(stepResult);

        if (!stepResult.ok) {
          if (firstFailedIndex === undefined) {
            firstFailedIndex = i;
            firstError = stepResult.error;
          }
          if (atomic) {
            restoreBatchStart();
            return {
              ok: false,
              startRevision,
              finalRevision: startRevision,
              rolledBack: true,
              failedStepIndex: i,
              results,
              ...(stepResult.error ? { error: stepResult.error } : {}),
            };
          }
          continue;
        }

        if (stepResult.commandId) {
          completedById.set(stepResult.commandId, stepResult);
        }

        if (stepResult.mode === 'COMMIT') {
          expectedRevision = stepResult.newRevision;
        }
      }

      if (firstFailedIndex !== undefined) {
        return {
          ok: false,
          startRevision,
          finalRevision: this.currentRevision,
          rolledBack: false,
          failedStepIndex: firstFailedIndex,
          results,
          ...(firstError ? { error: firstError } : {}),
        };
      }

      return {
        ok: true,
        startRevision,
        finalRevision: isAllPreviewBatch ? startRevision : this.currentRevision,
        rolledBack: false,
        results,
      };
    } finally {
      if (isAllPreviewBatch) {
        restoreBatchStart();
      }
    }
  }

  private async executeSingleResolved(
    rawCommand: unknown,
    opts: { sandboxPreview: boolean }
  ): Promise<HeadlessTransactionResult> {
    const currentRev = this.currentRevision;

    // 1. Schema 驗證
    const validation = validateAssemblyCommand(rawCommand);
    if (!validation.valid) {
      const meta = extractRawMeta(rawCommand);
      return {
        ok: false,
        mode: meta.mode,
        commandId: meta.commandId,
        ...(meta.operationType ? { operationType: meta.operationType } : {}),
        baseRevision: meta.baseRevision,
        newRevision: currentRev,
        error: {
          code: 'SCHEMA_VALIDATION_ERROR',
          message: `Assembly command failed schema validation (${validation.issues.length} issue(s)).`,
          issues: validation.issues,
        },
        rolledBack: false,
      };
    }

    const cmd = validation.command;

    // 2. baseRevision 樂觀鎖檢查
    if (cmd.baseRevision !== currentRev) {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: cmd.operation.type,
        baseRevision: cmd.baseRevision,
        newRevision: currentRev,
        error: {
          code: 'REVISION_CONFLICT',
          message: `Base revision mismatch: expected "${currentRev}", got "${cmd.baseRevision}".`,
          details: {
            expectedRevision: currentRev,
            providedBaseRevision: cmd.baseRevision,
          },
        },
        rolledBack: false,
      };
    }

    const isReadOnly =
      READ_ONLY_ASM_OPERATIONS.has(cmd.operation.type) ||
      (cmd.operation.type === 'ASM_EXPLODE' && cmd.operation.action === 'EVALUATE');
    const shouldRollbackAfterPreview = cmd.mode === 'PREVIEW' && !isReadOnly && opts.sandboxPreview;
    const beforeSnap = !isReadOnly ? captureAssemblyStoreSnapshot() : null;
    const prevStatusMessage = !isReadOnly ? useUIStore.getState().statusMessage : '';

    try {
      const execRes = await this.dispatchOperation(cmd.operation);

      if (!execRes.ok) {
        let rolledBack = false;
        if (beforeSnap) {
          restoreAssemblyStoreSnapshot(beforeSnap);
          useUIStore.getState().setStatusMessage(prevStatusMessage);
          rolledBack = true;
        }
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: cmd.operation.type,
          baseRevision: cmd.baseRevision,
          newRevision: currentRev,
          ...(execRes.resolvedTargets ? { resolvedTargets: execRes.resolvedTargets } : {}),
          error: execRes.error,
          rolledBack,
        };
      }

      if (cmd.mode === 'PREVIEW') {
        if (shouldRollbackAfterPreview && beforeSnap) {
          restoreAssemblyStoreSnapshot(beforeSnap);
          useUIStore.getState().setStatusMessage(prevStatusMessage);
        }
        this.previewCounter += 1;
        return {
          ok: true,
          mode: 'PREVIEW',
          commandId: cmd.commandId,
          operationType: cmd.operation.type,
          baseRevision: cmd.baseRevision,
          newRevision: currentRev,
          previewId: `asm-prev-${currentRev}-${this.previewCounter}`,
          ...(execRes.resolvedTargets ? { resolvedTargets: execRes.resolvedTargets } : {}),
          data: execRes.data,
          rolledBack: false,
        };
      }

      // COMMIT 模式：唯讀指令不推進 revision；變更指令推進 revision 並保存快照
      let newRevision = currentRev;
      if (!isReadOnly) {
        this.revisionCounter += 1;
        newRevision = `rev-${this.revisionCounter}`;
        this.currentRevision = newRevision;
        this.history.set(newRevision, captureAssemblyStoreSnapshot());
      }

      return {
        ok: true,
        mode: 'COMMIT',
        commandId: cmd.commandId,
        operationType: cmd.operation.type,
        baseRevision: cmd.baseRevision,
        newRevision,
        ...(execRes.resolvedTargets ? { resolvedTargets: execRes.resolvedTargets } : {}),
        data: execRes.data,
        rolledBack: false,
      };
    } catch (err) {
      let rolledBack = false;
      if (beforeSnap) {
        restoreAssemblyStoreSnapshot(beforeSnap);
        useUIStore.getState().setStatusMessage(prevStatusMessage);
        rolledBack = true;
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: cmd.operation.type,
        baseRevision: cmd.baseRevision,
        newRevision: currentRev,
        error: {
          code: 'KERNEL_EXECUTION_FAILED',
          message: `Assembly operation ${cmd.operation.type} threw an unexpected error: ${message}`,
        },
        rolledBack,
      };
    }
  }

  private async dispatchOperation(
    op: HeadlessAssemblyOperation
  ): Promise<
    | { ok: true; data: Record<string, unknown>; resolvedTargets?: SemanticResolveOutcome[] }
    | { ok: false; error: HeadlessError; resolvedTargets?: SemanticResolveOutcome[] }
  > {
    switch (op.type) {
      case 'ASM_CREATE': {
        const res = this.asm.createAssembly(op.name);
        return {
          ok: true,
          data: {
            assemblyId: res.assemblyId,
            name: res.name,
          },
        };
      }

      case 'ASM_INSERT': {
        // 於瀏覽器環境下確保 CAD Worker 已就緒，避免 PRIMITIVE 退化為空 entityCatalog
        if (
          (op.source.kind === 'PRIMITIVE' || op.source.kind === 'PART_JSON') &&
          typeof Worker !== 'undefined' &&
          this.ensureWorkerReady
        ) {
          await this.ensureWorkerReady();
        }

        if (op.source.kind === 'PRIMITIVE') {
          const ins = await this.asm.insertComponent({
            partSource: { kind: 'primitive', spec: op.source.spec },
            name: op.name,
            fixed: op.fixed,
            initialTransform: op.initialTransform,
            color: op.color,
          });
          if (!ins.ok) {
            return {
              ok: false,
              error: {
                code: 'KERNEL_EXECUTION_FAILED',
                message: ins.error ?? 'Failed to insert primitive component.',
              },
            };
          }
          const inst = useAssemblyStore.getState().instances[ins.instanceId];
          return {
            ok: true,
            data: {
              instanceId: ins.instanceId,
              name: inst?.name ?? op.name ?? ins.partId,
              partId: ins.partId,
              contentHash: ins.contentHash,
              boundingBox: ins.boundingBox,
              dof: ins.dof,
              isFixed: inst?.isFixed ?? Boolean(op.fixed),
            },
          };
        }

        if (op.source.kind === 'EXISTING') {
          const ins = await this.asm.insertComponent({
            partSource: { kind: 'existing', contentHash: op.source.contentHash },
            name: op.name,
            fixed: op.fixed,
            initialTransform: op.initialTransform,
            color: op.color,
          });
          if (!ins.ok) {
            return {
              ok: false,
              error: {
                code: 'PRECHECK_FAILED',
                message: ins.error ?? `Prototype "${op.source.contentHash}" not found.`,
                details: { contentHash: op.source.contentHash },
              },
            };
          }
          const inst = useAssemblyStore.getState().instances[ins.instanceId];
          return {
            ok: true,
            data: {
              instanceId: ins.instanceId,
              name: inst?.name ?? op.name ?? ins.partId,
              partId: ins.partId,
              contentHash: ins.contentHash,
              boundingBox: ins.boundingBox,
              dof: ins.dof,
              isFixed: inst?.isFixed ?? Boolean(op.fixed),
            },
          };
        }

        // PART_JSON：於隔離空白 DocumentTree 執行 part 操作後插入，絕不污染現行零件文件
        if (!this.buildPartDocument) {
          return {
            ok: false,
            error: {
              code: 'PRECHECK_FAILED',
              message:
                'PART_JSON source requires CAD worker buildHeadlessPartDocument RPC which is unavailable.',
            },
          };
        }
        const blankDoc = createIsolatedBlankPartDocument(op.source.name ?? op.name ?? 'AssemblyPart');
        const built = await this.buildPartDocument(blankDoc, op.source.operations);
        if (!built.ok) {
          return {
            ok: false,
            error: {
              ...built.error,
              details: {
                ...(built.error.details ?? {}),
                ...(built.failedStepIndex !== undefined
                  ? { failedPartStepIndex: built.failedStepIndex }
                  : {}),
              },
            },
          };
        }

        const ins = await this.asm.insertComponent({
          partSource: { kind: 'document', doc: built.document },
          name: op.name ?? op.source.name,
          fixed: op.fixed,
          initialTransform: op.initialTransform,
          color: op.color,
        });
        if (!ins.ok) {
          return {
            ok: false,
            error: {
              code: 'KERNEL_EXECUTION_FAILED',
              message: ins.error ?? 'Failed to insert PART_JSON component.',
            },
          };
        }
        const inst = useAssemblyStore.getState().instances[ins.instanceId];
        return {
          ok: true,
          data: {
            instanceId: ins.instanceId,
            name: inst?.name ?? op.name ?? ins.partId,
            partId: ins.partId,
            contentHash: ins.contentHash,
            boundingBox: ins.boundingBox,
            dof: ins.dof,
            isFixed: inst?.isFixed ?? Boolean(op.fixed),
          },
        };
      }

      case 'ASM_QUERY_ENTITIES': {
        const inst = useAssemblyStore.getState().instances[op.instanceId];
        if (!inst) {
          return {
            ok: false,
            error: {
              code: 'INSTANCE_NOT_FOUND',
              message: `Instance "${op.instanceId}" not found.`,
              details: { instanceId: op.instanceId },
            },
          };
        }
        const entities = this.asm.queryEntities({
          instanceId: op.instanceId,
          kind: op.kind,
          normalHint: op.normalHint,
          extremeBy: op.extremeBy,
          surfaceType: op.surfaceType,
          radiusRange: op.radiusRange,
        });
        return {
          ok: true,
          data: {
            instanceId: op.instanceId,
            count: entities.length,
            entities,
          },
        };
      }

      case 'ASM_ADD_MATE': {
        const resolvedOutcomes: SemanticResolveOutcome[] = [];
        const resA = resolveMateTargetInput(op.targetA, 'targetA');
        if (resA.outcome) resolvedOutcomes.push(resA.outcome);
        if (!resA.ok) {
          return { ok: false, error: resA.error, resolvedTargets: resolvedOutcomes };
        }

        const resB = resolveMateTargetInput(op.targetB, 'targetB');
        if (resB.outcome) resolvedOutcomes.push(resB.outcome);
        if (!resB.ok) {
          return { ok: false, error: resB.error, resolvedTargets: resolvedOutcomes };
        }

        let targetA2: MateTarget | undefined;
        if (op.targetA2) {
          const r = resolveMateTargetInput(op.targetA2, 'targetA2');
          if (r.outcome) resolvedOutcomes.push(r.outcome);
          if (!r.ok) return { ok: false, error: r.error, resolvedTargets: resolvedOutcomes };
          targetA2 = r.target;
        }
        let targetB2: MateTarget | undefined;
        if (op.targetB2) {
          const r = resolveMateTargetInput(op.targetB2, 'targetB2');
          if (r.outcome) resolvedOutcomes.push(r.outcome);
          if (!r.ok) return { ok: false, error: r.error, resolvedTargets: resolvedOutcomes };
          targetB2 = r.target;
        }
        let symmetryPlane: MateTarget | undefined;
        if (op.symmetryPlane) {
          const r = resolveMateTargetInput(op.symmetryPlane, 'symmetryPlane');
          if (r.outcome) resolvedOutcomes.push(r.outcome);
          if (!r.ok) return { ok: false, error: r.error, resolvedTargets: resolvedOutcomes };
          symmetryPlane = r.target;
        }

        const addRes = await this.asm.addMate({
          type: op.mateType,
          targetA: resA.target,
          targetB: resB.target,
          alignment: op.alignment,
          value: op.value,
          lockRotation: op.lockRotation,
          dryRun: false,
          targetA2,
          targetB2,
          symmetryPlane,
          widthMode: op.widthMode,
          limitMin: op.limitMin,
          limitMax: op.limitMax,
          gearRatio: op.gearRatio,
          screwPitch: op.screwPitch,
        });

        if (!addRes.ok) {
          const code: HeadlessErrorCode =
            addRes.status === 'OVERCONSTRAINED_CONFLICT'
              ? 'MATE_CONFLICT'
              : 'KERNEL_EXECUTION_FAILED';
          return {
            ok: false,
            error: {
              code,
              message:
                addRes.error ??
                `Mate ${op.mateType} failed with solver status ${addRes.status}.`,
              details: {
                status: addRes.status,
                conflictingMateIds: addRes.conflictingMateIds,
                redundantMateIds: addRes.redundantMateIds,
                maxResidual: addRes.maxResidual,
                totalDof: addRes.totalDof,
              },
            },
            ...(resolvedOutcomes.length > 0 ? { resolvedTargets: resolvedOutcomes } : {}),
          };
        }

        const afterState = useAssemblyStore.getState();
        const instA = afterState.instances[resA.target.instanceId];
        const instB = afterState.instances[resB.target.instanceId];
        const dofReport = getReadOnlyDofReport();

        const placements: Record<string, Placement> = {};
        if (instA) placements[instA.instanceId] = clonePlacement(instA.placement);
        if (instB) placements[instB.instanceId] = clonePlacement(instB.placement);

        return {
          ok: true,
          ...(resolvedOutcomes.length > 0 ? { resolvedTargets: resolvedOutcomes } : {}),
          data: {
            mateId: addRes.mateId,
            mateType: op.mateType,
            status: addRes.status,
            maxResidual: addRes.maxResidual,
            totalDof: addRes.totalDof,
            dofReport,
            placements,
            ...(instA ? { targetAPlacement: clonePlacement(instA.placement) } : {}),
            ...(instB ? { targetBPlacement: clonePlacement(instB.placement) } : {}),
          },
        };
      }

      case 'ASM_REMOVE_MATE': {
        const existing = useAssemblyStore.getState().mates[op.mateId];
        if (!existing) {
          return {
            ok: false,
            error: {
              code: 'MATE_NOT_FOUND',
              message: `Mate "${op.mateId}" not found.`,
              details: { mateId: op.mateId },
            },
          };
        }
        const dofReport = await this.asm.removeMate(op.mateId);
        return {
          ok: true,
          data: {
            mateId: op.mateId,
            removed: true,
            totalDof: dofReport.totalDof,
            dofReport,
            mateCount: Object.keys(useAssemblyStore.getState().mates).length,
          },
        };
      }

      case 'ASM_FIX': {
        const existing = useAssemblyStore.getState().instances[op.instanceId];
        if (!existing) {
          return {
            ok: false,
            error: {
              code: 'INSTANCE_NOT_FOUND',
              message: `Instance "${op.instanceId}" not found.`,
              details: { instanceId: op.instanceId },
            },
          };
        }
        const dofReport = await this.asm.toggleFix(op.instanceId, op.fixed);
        return {
          ok: true,
          data: {
            instanceId: op.instanceId,
            fixed: op.fixed,
            totalDof: dofReport.totalDof,
            dofReport,
          },
        };
      }

      case 'ASM_SNAPSHOT': {
        const snap = this.asm.getStateSnapshot();
        const state = useAssemblyStore.getState();
        const bom = this.asm.getBom(op.bomMode ?? 'PARTS_ONLY');
        const dofReport = getReadOnlyDofReport();

        const mates = Object.values(state.mates).map((m) => ({
          id: m.id,
          name: m.name,
          type: m.type,
          entity1InstanceId: m.entity1.instanceId,
          entity2InstanceId: m.entity2.instanceId,
          alignment: m.alignment,
          value: m.value,
          status: m.status,
          residual: m.residual,
          isSuppressed: m.isSuppressed,
        }));

        return {
          ok: true,
          data: {
            assemblyId: snap.assemblyId,
            name: snap.name,
            instanceCount: snap.instanceCount,
            mateCount: snap.mateCount,
            prototypeCount: snap.prototypeCount,
            instances: snap.instances,
            mates,
            totalDof: dofReport.totalDof,
            dofReport,
            bom: {
              mode: bom.mode,
              assemblyName: bom.assemblyName,
              totalPartCount: bom.totalPartCount,
              rows: bom.rows,
            },
            explodedView: {
              activeExplodedViewId: state.activeExplodedViewId,
              explodeProgress: state.explodeProgress,
              viewCount: Object.keys(state.explodedViews).length,
              views: Object.values(state.explodedViews).map((v) => ({
                viewId: v.viewId,
                name: v.name,
                stepCount: v.steps.length,
              })),
            },
          },
        };
      }

      case 'ASM_CHECK_INTERFERENCE': {
        const report = await this.asm.checkInterference({
          scope: op.scope,
          treatCoincidenceAsInterference: op.treatCoincidenceAsInterference,
          minClearance: op.minClearance,
          fuzzyToleranceMm: op.fuzzyToleranceMm,
          includeMesh: op.includeMesh,
          timeoutMs: op.timeoutMs,
        });
        return {
          ok: true,
          data: report as unknown as Record<string, unknown>,
        };
      }

      case 'ASM_CHECK_CLEARANCE': {
        const state = useAssemblyStore.getState();
        if (Array.isArray(op.scope)) {
          for (const id of op.scope) {
            if (!state.instances[id]) {
              return {
                ok: false,
                error: {
                  code: 'INSTANCE_NOT_FOUND',
                  message: `Assembly instance "${id}" was not found.`,
                },
              };
            }
          }
        }
        const thresholdMm = op.minClearance ?? 0;
        const queryClearanceMm = thresholdMm > 0 ? thresholdMm : 1.0;
        const report = await this.asm.checkInterference({
          scope: op.scope,
          minClearance: queryClearanceMm,
          fuzzyToleranceMm: op.fuzzyToleranceMm,
          includeMesh: false,
          timeoutMs: op.timeoutMs,
        });
        let minClearanceMm = Infinity;
        let violationsCount = 0;
        const pairs = report.pairs.map((p) => {
          const clearanceMm =
            p.classification === 'INTERFERENCE' ? 0 : (p.clearanceMm ?? 0);
          const violatesClearance =
            p.classification === 'INTERFERENCE' ||
            p.classification === 'ERROR' ||
            (thresholdMm > 0 && clearanceMm < thresholdMm - 1e-6);
          if (violatesClearance) violationsCount += 1;
          if (clearanceMm < minClearanceMm) minClearanceMm = clearanceMm;
          return {
            instance1Id: p.instance1Id,
            instance2Id: p.instance2Id,
            classification: p.classification,
            hasCollision: p.hasCollision,
            clearanceMm,
            violatesClearance,
            ...(p.volumeMm3 > 0 ? { volumeMm3: p.volumeMm3 } : {}),
            ...(p.closestPoint1 ? { closestPoint1: p.closestPoint1 } : {}),
            ...(p.closestPoint2 ? { closestPoint2: p.closestPoint2 } : {}),
          };
        });
        return {
          ok: true,
          data: {
            minClearanceMm: Number.isFinite(minClearanceMm) ? minClearanceMm : null,
            thresholdMm,
            passed: violationsCount === 0,
            pairCount: pairs.length,
            violationsCount,
            interferenceCount: report.interferenceCount,
            touchingCount: report.touchingCount,
            elapsedMs: report.elapsedMs,
            pairs,
          },
        };
      }

      case 'ASM_EXPLODE': {
        const state = useAssemblyStore.getState();

        if (op.action === 'UPSERT') {
          const rawSteps = op.steps ?? [];
          if (rawSteps.length === 0) {
            return {
              ok: false,
              error: {
                code: 'EXPLODE_PARAMS_INVALID',
                message: 'ASM_EXPLODE UPSERT requires at least one step.',
              },
            };
          }

          const seenStepIds = new Set<string>();
          const builtSteps: ExplodeStep[] = [];
          for (let i = 0; i < rawSteps.length; i += 1) {
            const st = rawSteps[i];
            const stepId = st.stepId?.trim() || `step-${i + 1}`;
            if (seenStepIds.has(stepId)) {
              return {
                ok: false,
                error: {
                  code: 'EXPLODE_PARAMS_INVALID',
                  message: `Duplicate explode stepId "${stepId}".`,
                  details: { stepId },
                },
              };
            }
            seenStepIds.add(stepId);

            if (st.radialDistance !== undefined && !st.radialOrigin) {
              return {
                ok: false,
                error: {
                  code: 'EXPLODE_PARAMS_INVALID',
                  message: `Step "${stepId}" specifies radialDistance without radialOrigin.`,
                  details: { stepId },
                },
              };
            }
            if (st.rotationAngleDeg !== undefined && !st.rotationAxis) {
              return {
                ok: false,
                error: {
                  code: 'EXPLODE_PARAMS_INVALID',
                  message: `Step "${stepId}" specifies rotationAngleDeg without rotationAxis.`,
                  details: { stepId },
                },
              };
            }

            const dedupInstances: string[] = [];
            const seenInst = new Set<string>();
            for (const instId of st.instanceIds) {
              if (!state.instances[instId]) {
                return {
                  ok: false,
                  error: {
                    code: 'INSTANCE_NOT_FOUND',
                    message: `Assembly instance "${instId}" not found for explode step "${stepId}".`,
                    details: { instanceId: instId, stepId },
                  },
                };
              }
              if (!seenInst.has(instId)) {
                seenInst.add(instId);
                dedupInstances.push(instId);
              }
            }

            builtSteps.push({
              stepId,
              name: st.name?.trim() || `Step ${i + 1}`,
              instanceIds: dedupInstances,
              translation: { ...st.translation },
              ...(st.radialOrigin ? { radialOrigin: { ...st.radialOrigin } } : {}),
              ...(st.radialAxis ? { radialAxis: { ...st.radialAxis } } : {}),
              ...(st.radialDistance !== undefined ? { radialDistance: st.radialDistance } : {}),
              ...(st.rotationAxis ? { rotationAxis: { ...st.rotationAxis } } : {}),
              ...(st.rotationAngleDeg !== undefined
                ? { rotationAngleDeg: st.rotationAngleDeg }
                : {}),
            });
          }

          const existingCount = Object.keys(state.explodedViews).length;
          const viewId =
            typeof op.viewId === 'string' && op.viewId.trim().length > 0
              ? op.viewId.trim()
              : `explode-view-${existingCount + 1}`;
          const view: ExplodedView = {
            viewId,
            name: op.name?.trim() || `Exploded View ${existingCount + 1}`,
            steps: builtSteps,
          };

          state.upsertExplodedView(view);
          if (op.activate !== false) {
            useAssemblyStore.getState().setActiveExplodedView(viewId);
          }
          if (op.progress !== undefined) {
            useAssemblyStore.getState().setExplodeProgress(op.progress);
          }

          const nextState = useAssemblyStore.getState();
          const evalProgress = op.progress ?? nextState.explodeProgress;
          const evaluation = evaluateExplodedView(nextState.instances, view, evalProgress);
          return {
            ok: true,
            data: {
              action: 'UPSERT',
              viewId,
              name: view.name,
              stepCount: view.steps.length,
              activeExplodedViewId: nextState.activeExplodedViewId,
              explodeProgress: nextState.explodeProgress,
              viewCount: Object.keys(nextState.explodedViews).length,
              affectedInstanceIds: Object.keys(evaluation.renderMatrices),
              trailCount: evaluation.trails.length,
            },
          };
        }

        if (op.action === 'SET_PROGRESS') {
          const targetViewId =
            typeof op.viewId === 'string' && op.viewId.trim().length > 0
              ? op.viewId.trim()
              : state.activeExplodedViewId;
          if (!targetViewId || !state.explodedViews[targetViewId]) {
            return {
              ok: false,
              error: {
                code: 'EXPLODE_VIEW_NOT_FOUND',
                message: targetViewId
                  ? `Exploded view "${targetViewId}" not found.`
                  : 'No active exploded view to set progress on.',
                details: { viewId: targetViewId },
              },
            };
          }
          const progress = op.progress ?? 0;
          if (!Number.isFinite(progress) || progress < 0 || progress > 1) {
            return {
              ok: false,
              error: {
                code: 'EXPLODE_PARAMS_INVALID',
                message: 'progress must be between 0 and 1.',
              },
            };
          }
          if (state.activeExplodedViewId !== targetViewId) {
            state.setActiveExplodedView(targetViewId);
          }
          useAssemblyStore.getState().setExplodeProgress(progress);
          const nextState = useAssemblyStore.getState();
          const view = nextState.explodedViews[targetViewId];
          const evaluation = evaluateExplodedView(nextState.instances, view, nextState.explodeProgress);
          return {
            ok: true,
            data: {
              action: 'SET_PROGRESS',
              viewId: targetViewId,
              explodeProgress: nextState.explodeProgress,
              activeExplodedViewId: nextState.activeExplodedViewId,
              affectedInstanceIds: Object.keys(evaluation.renderMatrices),
              trailCount: evaluation.trails.length,
            },
          };
        }

        if (op.action === 'ACTIVATE') {
          const targetViewId = op.viewId ?? null;
          if (targetViewId !== null && !state.explodedViews[targetViewId]) {
            return {
              ok: false,
              error: {
                code: 'EXPLODE_VIEW_NOT_FOUND',
                message: `Exploded view "${targetViewId}" not found.`,
                details: { viewId: targetViewId },
              },
            };
          }
          state.setActiveExplodedView(targetViewId);
          if (targetViewId === null) {
            useAssemblyStore.getState().setExplodeProgress(0);
          } else if (op.progress !== undefined) {
            useAssemblyStore.getState().setExplodeProgress(op.progress);
          }
          const nextState = useAssemblyStore.getState();
          return {
            ok: true,
            data: {
              action: 'ACTIVATE',
              activeExplodedViewId: nextState.activeExplodedViewId,
              explodeProgress: nextState.explodeProgress,
              viewCount: Object.keys(nextState.explodedViews).length,
            },
          };
        }

        if (op.action === 'REMOVE') {
          const targetViewId = typeof op.viewId === 'string' ? op.viewId.trim() : '';
          if (!targetViewId || !state.explodedViews[targetViewId]) {
            return {
              ok: false,
              error: {
                code: 'EXPLODE_VIEW_NOT_FOUND',
                message: `Exploded view "${targetViewId}" not found.`,
                details: { viewId: targetViewId },
              },
            };
          }
          state.removeExplodedView(targetViewId);
          const nextState = useAssemblyStore.getState();
          return {
            ok: true,
            data: {
              action: 'REMOVE',
              viewId: targetViewId,
              removed: true,
              activeExplodedViewId: nextState.activeExplodedViewId,
              explodeProgress: nextState.explodeProgress,
              remainingViewCount: Object.keys(nextState.explodedViews).length,
            },
          };
        }

        // EVALUATE (read-only)
        const targetViewId =
          typeof op.viewId === 'string' && op.viewId.trim().length > 0
            ? op.viewId.trim()
            : state.activeExplodedViewId;
        if (!targetViewId || !state.explodedViews[targetViewId]) {
          return {
            ok: false,
            error: {
              code: 'EXPLODE_VIEW_NOT_FOUND',
              message: targetViewId
                ? `Exploded view "${targetViewId}" not found.`
                : 'No active exploded view to evaluate.',
              details: { viewId: targetViewId },
            },
          };
        }
        const view = state.explodedViews[targetViewId];
        const evalProgress = op.progress ?? state.explodeProgress;
        const evaluation = evaluateExplodedView(state.instances, view, evalProgress);
        return {
          ok: true,
          data: {
            action: 'EVALUATE',
            viewId: view.viewId,
            name: view.name,
            progress: evalProgress,
            stepCount: view.steps.length,
            affectedInstanceCount: Object.keys(evaluation.renderMatrices).length,
            renderMatrices: evaluation.renderMatrices,
            trails: evaluation.trails,
          },
        };
      }

      case 'ASM_EXPORT': {
        const state = useAssemblyStore.getState();
        const allInstances = Object.values(state.instances);
        if (allInstances.length === 0) {
          return {
            ok: false,
            error: {
              code: 'PRECHECK_FAILED',
              message: 'Cannot export empty assembly: insert at least one component first.',
            },
          };
        }

        const safeNameRaw = (state.assemblyName || 'assembly')
          .trim()
          .replace(/[^\w.-]+/g, '_');
        const safeName = safeNameRaw.length > 0 ? safeNameRaw : 'assembly';
        const delivery: HeadlessExportDelivery = op.delivery ?? 'BOTH';

        let bytes: Uint8Array;
        let mimeType: string;
        let ext: string;
        let triangleCount: number | undefined;
        let vertexCount: number | undefined;
        let exportedInstanceCount = allInstances.length;

        if (op.format === 'STEP') {
          let stepText: string;
          try {
            stepText = await this.asm.exportStepAssembly(op.schema ?? 'AP214');
          } catch (err) {
            return {
              ok: false,
              error: {
                code: 'EXPORT_FAILED',
                message: err instanceof Error ? err.message : String(err),
              },
            };
          }
          if (!stepText || stepText.trim().length === 0) {
            return {
              ok: false,
              error: {
                code: 'EXPORT_FAILED',
                message: 'Assembly STEP export produced empty output.',
              },
            };
          }
          bytes = new TextEncoder().encode(stepText);
          mimeType = 'application/step';
          ext = 'step';
        } else {
          const entries: MeshExportEntry[] = [];
          for (const inst of allInstances) {
            if (
              inst.isVisible === false ||
              inst.isSuppressed === true ||
              inst.loadState === 'SUPPRESSED'
            ) {
              continue;
            }
            const proto = state.prototypes[inst.contentHash ?? inst.partDocumentId];
            if (!proto?.meshPayload || proto.meshPayload.faceIndices.length === 0) {
              continue;
            }
            entries.push({
              name: inst.name || proto.name || inst.instanceId,
              mesh: proto.meshPayload,
              transformMatrix: inst.transformMatrix,
              ...(inst.color ? { color: inst.color } : {}),
            });
          }

          if (entries.length === 0) {
            return {
              ok: false,
              error: {
                code: 'EXPORT_FAILED',
                message: `Cannot export assembly ${op.format}: no visible resolved component meshes found.`,
              },
            };
          }
          exportedInstanceCount = entries.length;

          try {
            if (op.format === 'STL') {
              const stlBuf = writeBinaryStlFromMeshEntries(entries, safeName);
              bytes = new Uint8Array(stlBuf);
              mimeType = 'model/stl';
              ext = 'stl';
              triangleCount = bytes.byteLength >= 84 ? new DataView(stlBuf).getUint32(80, true) : 0;
            } else if (op.format === 'OBJ') {
              const objOut = writeObjFromMeshEntries(entries);
              bytes = new TextEncoder().encode(objOut.text);
              mimeType = 'text/plain';
              ext = 'obj';
              triangleCount = objOut.triangleCount;
              vertexCount = objOut.vertexCount;
            } else {
              const glbOut = writeGlbFromMeshEntries(entries);
              bytes = new Uint8Array(glbOut.buffer);
              mimeType = 'model/gltf-binary';
              ext = 'glb';
              triangleCount = glbOut.triangleCount;
              vertexCount = glbOut.vertexCount;
            }
          } catch (err) {
            return {
              ok: false,
              error: {
                code: 'EXPORT_FAILED',
                message: err instanceof Error ? err.message : String(err),
              },
            };
          }
        }

        const base64 = bytesToBase64(bytes);
        const filename = op.filename ?? `${safeName}.${ext}`;

        return {
          ok: true,
          data: {
            scope: 'assembly',
            format: op.format,
            filename,
            mimeType,
            byteLength: bytes.byteLength,
            delivery,
            base64,
            ...(delivery === 'DATA_URL' ? { dataUrl: `data:${mimeType};base64,${base64}` } : {}),
            instanceCount: exportedInstanceCount,
            ...(triangleCount !== undefined ? { triangleCount } : {}),
            ...(vertexCount !== undefined ? { vertexCount } : {}),
            ...(op.download !== undefined ? { downloadRequested: op.download } : {}),
          },
        };
      }
    }
  }
}

export function createHeadlessAssemblyJsonEngine(
  deps: HeadlessAssemblyJsonEngineDeps
): HeadlessAssemblyJsonEngine {
  return new HeadlessAssemblyJsonEngine(deps);
}
