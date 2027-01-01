import { HEADLESS_ERROR_CODES, type HeadlessErrorCode } from '../types/headless';
import { AI_COMMAND_JSON_SCHEMA } from '../workers/cad/headless/commandSchema';
import { DEFAULT_DATUM_PLANES } from './datumPlanes';
import {
  createBasePlatePadCoincidentExample,
  type AssemblyBatchExamplePayload,
} from './headlessAssemblyExamples';
import {
  ASSEMBLY_COMMAND_JSON_SCHEMA,
  ASSEMBLY_OPERATION_TYPES,
} from './headlessAssemblyJsonEngine';

/**
 * Headless AI Capability Manifest 生成器（純主執行緒安全、零 OCCT / Worker 依賴）
 * File: FreeWebCad/src/utils/headlessCapabilityManifest.ts
 *
 * 設計原則：
 * - 單一資料來源：Part / ASM 操作與欄位皆由既有 AI_COMMAND_JSON_SCHEMA、
 *   ASSEMBLY_COMMAND_JSON_SCHEMA、HEADLESS_ERROR_CODES 與 DEFAULT_DATUM_PLANES 動態生成，
 *   避免手寫規格與 runtime registry 漂移。
 * - 精簡可直呼：輸出單份精簡 JSON，明確標示座標原點（含 box / cylinder / plateWithHole
 *   底面中心 (0,0,0) 約定）、單位、錯誤碼、$ref 規則、window.fwcHeadless 穩定入口與最小範例。
 */

export interface ManifestPlaneConvention {
  id: string;
  origin: [number, number, number];
  normal: [number, number, number];
  uAxis: [number, number, number];
  vAxis: [number, number, number];
  quaternion: [number, number, number, number];
}

export interface ManifestPrimitiveConvention {
  kind: 'box' | 'cylinder' | 'plateWithHole';
  origin: string;
  params: Record<string, string>;
  bounds: string;
  axis?: string;
}

export interface ManifestCoordinates {
  handedness: 'right-handed';
  upAxis: '+Y';
  axes: { x: '+X right'; y: '+Y up'; z: '+Z front' };
  units: {
    length: 'mm';
    area: 'mm²';
    volume: 'mm³';
    angle: 'deg (except ENTITIES ARC startAngle/endAngle in rad)';
  };
  sketchMapping: 'P_3D = origin + x*U + y*V';
  datumPlanes: ManifestPlaneConvention[];
  primitives: ManifestPrimitiveConvention[];
}

export interface ManifestOperationParamDoc {
  type: string;
  required: boolean;
  default?: string | number | boolean;
  enum?: Array<string | number | boolean>;
}

export interface ManifestOperationDoc {
  type: string;
  domain: 'part' | 'assembly';
  modeBehavior: 'mutates-revision' | 'read-only' | 'depends-on-mode';
  note?: string;
  required: string[];
  params: Record<string, ManifestOperationParamDoc>;
  variants?: Record<string, unknown>;
}

export interface ManifestWindowApiMethodDoc {
  signature: string;
  summary: string;
}

export interface ManifestErrorCodeDoc {
  code: HeadlessErrorCode;
  description: string;
}

export interface HeadlessCapabilityManifest {
  manifestVersion: '1.0';
  schemaVersion: '1.0';
  name: 'FreeWebCad Headless API';
  generatedFrom: string[];
  coordinates: ManifestCoordinates;
  envelope: {
    required: readonly string[];
    optional: readonly string[];
    modes: readonly ['PREVIEW', 'COMMIT'];
    previewSemantics: string;
    batchFormat: string;
    refSyntax: string;
  };
  selectors: {
    kinds: Record<string, string>;
    geometryQueryFields: string[];
    tolerances: string;
    assemblyTargetFormats: string[];
  };
  sharedTypes: {
    sketchPlanes: string[];
    sketchProfiles: string[];
    revolveAxes: string[];
    surfaceTypes: string[];
    curveTypes: string[];
  };
  operations: {
    part: ManifestOperationDoc[];
    assembly: ManifestOperationDoc[];
  };
  errorCodes: ManifestErrorCodeDoc[];
  windowApi: {
    global: 'window.fwcHeadless';
    part: Record<string, ManifestWindowApiMethodDoc>;
    assembly: Record<string, ManifestWindowApiMethodDoc>;
  };
  examples: {
    partPad: Record<string, unknown>;
    partFillet: Record<string, unknown>;
    partLoft: Record<string, unknown>;
    partSweep: Record<string, unknown>;
    partPattern: Record<string, unknown>;
    partPatternBatch: {
      commands: Array<Record<string, unknown>>;
      options: { atomic: boolean; autoChainRevision: boolean };
    };
    assemblyBatch: AssemblyBatchExamplePayload;
  };
}

export interface HeadlessCapabilityManifestSummary {
  manifestVersion: '1.0';
  schemaVersion: '1.0';
  partOpCount: number;
  partOpTypes: string[];
  assemblyOpCount: number;
  assemblyOpTypes: string[];
  errorCodeCount: number;
  coordinateSummary: string;
  primitiveOriginSummary: string;
  byteLength: number;
}

type JsonSchemaNode = Record<string, unknown>;

const READ_ONLY_ASM_OPS = new Set<string>([
  'ASM_QUERY_ENTITIES',
  'ASM_SNAPSHOT',
  'ASM_CHECK_INTERFERENCE',
]);

/** 編譯期窮盡檢查：新增 HeadlessErrorCode 若未補說明會直接觸發 tsc 錯誤 */
const ERROR_CODE_DESCRIPTIONS: Record<HeadlessErrorCode, string> = {
  SCHEMA_VALIDATION_ERROR: 'Envelope or operation failed schema validation; see issues[].',
  REVISION_CONFLICT: 'baseRevision does not match current session revision.',
  BODY_NOT_FOUND: 'Target bodyId does not exist in active document.',
  BASE_SOLID_MISSING: 'Operation requires an existing solid shape (run PAD/REVOLVE first).',
  TOPO_REF_MISSING: 'Selector matched zero faces/edges/vertices.',
  TOPO_REF_AMBIGUOUS: 'Selector matched multiple sub-shapes when SINGLE/expectedCount required.',
  PRECHECK_FAILED: 'Pre-execution geometry or RPC precondition failed.',
  KERNEL_EXECUTION_FAILED: 'OCCT kernel execution failed or produced an invalid result.',
  EVIDENCE_GATE_FAILED: 'Post-operation B-Rep evidence gate rejected the geometry.',
  ROLLBACK_FAILED: 'Failed to restore target revision snapshot.',
  INSTANCE_NOT_FOUND: 'Assembly instanceId does not exist in current assembly.',
  MATE_NOT_FOUND: 'Assembly mateId does not exist in current assembly.',
  MATE_CONFLICT: 'Proposed mate conflicts with existing constraints (rejected atomically).',
  REF_RESOLUTION_ERROR: '$ref path could not be resolved from prior completed batch step outputs.',
  LOFT_SECTIONS_INVALID: 'LOFT cross-sections are insufficient, coplanar, open, self-intersecting, or have invalid transforms/hole counts.',
  LOFT_KERNEL_FAILED: 'OCCT BRepOffsetAPI_ThruSections failed to build a valid loft shape.',
  SWEEP_PATH_INVALID: 'SWEEP path is missing, disconnected, degenerate, or missing required binormal vector.',
  SWEEP_KERNEL_FAILED: 'OCCT BRepOffsetAPI_MakePipeShell failed to build a valid swept solid.',
  PATTERN_PARAMS_INVALID: 'PATTERN parameters (count, totalAngle, spacing, axis, or direction) are invalid.',
  PATTERN_SOURCE_NOT_FOUND: 'PATTERN sourceFeatureIds entry does not exist, is suppressed, or has no solid/tool body.',
  PATTERN_KERNEL_FAILED: 'OCCT pattern transform or boolean union/cut failed to build a valid result.',
};

const WINDOW_PART_API_DOCS: Record<string, ManifestWindowApiMethodDoc> = {
  version: {
    signature: 'readonly "1.0"',
    summary: 'Bridge contract version.',
  },
  manifest: {
    signature: 'manifest(): HeadlessCapabilityManifest',
    summary: 'Return a deep-cloned compact capability manifest.',
  },
  whenReady: {
    signature: 'whenReady(timeoutMs?: number): Promise<boolean>',
    summary: 'Wait until the isolated CAD WASM worker is ready (default 60s).',
  },
  isReady: {
    signature: 'isReady(): boolean',
    summary: 'Check whether the CAD WASM worker is initialized.',
  },
  getSchema: {
    signature: 'getSchema(): JsonSchemaDraft07',
    summary: 'Return a deep clone of the full Draft-07 Part command JSON Schema.',
  },
  createBlankDocument: {
    signature: 'createBlankDocument(name?: string): DocumentTree',
    summary: 'Create a blank MMGS DocumentTree with default front/top/right planes.',
  },
  init: {
    signature: 'init(doc?: DocumentTree): Promise<{ revision, inspection }>',
    summary: 'Start or reset the headless Part session at rev-0.',
  },
  inspect: {
    signature: 'inspect(bodyId?, options?): Promise<HeadlessModelInspection | null>',
    summary: 'Inspect current Part topology summaries (faces, edges, evidence).',
  },
  snapshot: {
    signature: 'snapshot(options?: { scope?: "part" | "assembly" | "both"; bodyId?; inspection? }): Promise<HeadlessStateSnapshot>',
    summary: 'Unified read-only snapshot of Part inspection and/or Assembly state.',
  },
  execute: {
    signature: 'execute(envelope): Promise<HeadlessTransactionResult>',
    summary: 'Execute a single Part or ASM_* command envelope (PREVIEW or COMMIT).',
  },
  preview: {
    signature: 'preview(envelope): Promise<HeadlessTransactionResult>',
    summary: 'Execute with mode forced to "PREVIEW" (validates + evidence, never advances revision).',
  },
  commit: {
    signature: 'commit(envelope): Promise<HeadlessTransactionResult>',
    summary: 'Execute with mode forced to "COMMIT" (persists new revision on success).',
  },
  executeBatch: {
    signature: 'executeBatch(commands[], options?: { atomic?, autoChainRevision? }): Promise<HeadlessBatchResult>',
    summary: 'Run sequential Part or ASM_* steps with atomic rollback (default true) and $ref chaining.',
  },
  rollback: {
    signature: 'rollback(targetRevision: string): Promise<HeadlessRollbackResult>',
    summary: 'Restore Part (or active Assembly) session to an earlier revision.',
  },
  getAuditLog: {
    signature: 'getAuditLog(): Promise<readonly HeadlessAuditLogEntry[]>',
    summary: 'Return chronological audit log for the headless Part session.',
  },
  exportSTEP: {
    signature: 'exportSTEP(bodyId?): Promise<Uint8Array>',
    summary: 'Export verified Part B-Rep geometry as STEP bytes.',
  },
  exportSTL: {
    signature: 'exportSTL(bodyId?, linearDeflection?): Promise<Uint8Array>',
    summary: 'Export verified Part mesh as STL bytes.',
  },
  exportWCAD: {
    signature: 'exportWCAD(bodyId?, options?): Promise<Uint8Array>',
    summary: 'Export verified Part document package as .wcad bytes.',
  },
  syncToViewport: {
    signature: 'syncToViewport(options?: { timeoutMs?, bodyId?, autoFit? }): Promise<SyncToViewportResult>',
    summary: 'One-way project headless Part state into the 3D UI viewport.',
  },
  setCameraView: {
    signature: 'setCameraView(view: "iso"|"front"|"back"|"top"|"bottom"|"left"|"right", options?): Promise<void>',
    summary: 'Orient the 3D viewport camera to a standard view.',
  },
  lastReport: {
    signature: 'lastReport(): HeadlessLastReport | null',
    summary: 'Return a deep clone of the latest execution/Inspect/snapshot report object (or null if none yet).',
  },
};

const WINDOW_ASM_API_DOCS: Record<string, ManifestWindowApiMethodDoc> = {
  execute: {
    signature: 'asm.execute(envelope): Promise<HeadlessTransactionResult>',
    summary: 'Execute a single ASM_* JSON command envelope.',
  },
  executeBatch: {
    signature: 'asm.executeBatch(commands[], options?): Promise<HeadlessBatchResult>',
    summary: 'Run atomic ASM_* batch with $ref step outputs.',
  },
  rollback: {
    signature: 'asm.rollback(targetRevision: string): HeadlessRollbackResult',
    summary: 'Roll back assembly JSON engine to target revision.',
  },
  getRevision: {
    signature: 'asm.getRevision(): string',
    summary: 'Read current assembly JSON revision ID.',
  },
  resetRevision: {
    signature: 'asm.resetRevision(): void',
    summary: 'Reset assembly JSON engine revision history to rev-0.',
  },
  getSchema: {
    signature: 'asm.getSchema(): JsonSchemaDraft07',
    summary: 'Return a deep clone of the full Draft-07 Assembly JSON Schema.',
  },
  createAssembly: {
    signature: 'asm.createAssembly(name?): { ok, assemblyId, name }',
    summary: 'Create/reset active assembly document directly.',
  },
  insertComponent: {
    signature: 'asm.insertComponent(params): Promise<InsertComponentResult>',
    summary: 'Insert primitive (box/cylinder/plateWithHole), DocumentTree, or existing prototype.',
  },
  queryEntities: {
    signature: 'asm.queryEntities(params): HeadlessAsmQueriedEntity[]',
    summary: 'Query instance faces/edges/axes/vertices sorted by normalHint & extremeBy.',
  },
  addMate: {
    signature: 'asm.addMate(params): Promise<AddMateTransactionResult>',
    summary: 'Add and solve a mate constraint (supports dryRun and conflict rejection).',
  },
  removeMate: {
    signature: 'asm.removeMate(mateId): Promise<AssemblyDofReport>',
    summary: 'Remove a mate constraint and re-solve DOF.',
  },
  toggleFix: {
    signature: 'asm.toggleFix(instanceId, fixed?): Promise<AssemblyDofReport>',
    summary: 'Fix or float an assembly component and re-solve DOF.',
  },
  getDofReport: {
    signature: 'asm.getDofReport(params?): Promise<AssemblyDofReport>',
    summary: 'Solve and return DOF report for all or selected instances.',
  },
  checkInterference: {
    signature: 'asm.checkInterference(params?): Promise<AssemblyInterferenceReport>',
    summary: 'Run interference/clearance check across assembly instances.',
  },
  getMassProperties: {
    signature: 'asm.getMassProperties(density?): AssemblyMassPropertiesReport',
    summary: 'Compute mass, volume, and center of mass.',
  },
  getBom: {
    signature: 'asm.getBom(mode?: "TOP_LEVEL"|"PARTS_ONLY"|"INDENTED"): AssemblyBomReport',
    summary: 'Generate assembly Bill of Materials.',
  },
  getStateSnapshot: {
    signature: 'asm.getStateSnapshot(): { assemblyId, name, instanceCount, mateCount, instances }',
    summary: 'Return compact snapshot of assembly instances, placements, and DOF.',
  },
  setSectionPlanes: {
    signature: 'asm.setSectionPlanes(planes[]): { ok, activeCount }',
    summary: 'Configure up to 3 viewport section planes.',
  },
  setExplodedView: {
    signature: 'asm.setExplodedView(view): { ok, viewId }',
    summary: 'Register and activate an exploded view definition.',
  },
  setExplodeProgress: {
    signature: 'asm.setExplodeProgress(progress: 0..1): { ok, progress }',
    summary: 'Scrub exploded view interpolation.',
  },
  exportWCASM: {
    signature: 'asm.exportWCASM(): Uint8Array',
    summary: 'Export active assembly as .wcasm bytes.',
  },
  loadWCASM: {
    signature: 'asm.loadWCASM(bytes, options?): Promise<{ instanceCount, deduplicatedPartCount, lightweight }>',
    summary: 'Load a .wcasm package.',
  },
  exportStepAssembly: {
    signature: 'asm.exportStepAssembly(schema?: "AP214"|"AP242"): Promise<string>',
    summary: 'Export assembly as STEP text.',
  },
  importStepAssembly: {
    signature: 'asm.importStepAssembly(stepText): { schema, instanceCount, nodeCount }',
    summary: 'Import STEP assembly text.',
  },
  importFCStdAssembly: {
    signature: 'asm.importFCStdAssembly(zipBytes): { instanceCount, mateCount, patternCount }',
    summary: 'Import FreeCAD .FCStd assembly archive.',
  },
  createSubAssembly: {
    signature: 'asm.createSubAssembly(params): AssemblySubAssemblyNode',
    summary: 'Group child instances into a rigid or flexible sub-assembly.',
  },
  setSubAssemblyMode: {
    signature: 'asm.setSubAssemblyMode(id, mode: "RIGID"|"FLEXIBLE"): { ok }',
    summary: 'Switch sub-assembly rigidity mode.',
  },
  setInstanceLoadState: {
    signature: 'asm.setInstanceLoadState(id, loadState): { ok }',
    summary: 'Set instance load state (resolved/lightweight/suppressed).',
  },
  addPattern: {
    signature: 'asm.addPattern(pattern): { ok, drivenInstanceIds }',
    summary: 'Create linear or circular component pattern.',
  },
  repairPrototypeTnp: {
    signature: 'asm.repairPrototypeTnp(partIdOrHash, newCatalog): CrossPartTnpRepairReport',
    summary: 'Update prototype entity catalog and repair cross-part mate references.',
  },
  captureInspectionViews: {
    signature: 'asm.captureInspectionViews(params): Promise<CapturedInspectionView[]>',
    summary: 'Capture preset viewport inspection PNGs.',
  },
};

function isRecord(value: unknown): value is JsonSchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function refName(ref: string): string {
  const parts = ref.split('/');
  return parts[parts.length - 1] || ref;
}

function resolveDef(schemaRoot: JsonSchemaNode, ref: string): JsonSchemaNode | null {
  const defs = isRecord(schemaRoot.definitions) ? schemaRoot.definitions : null;
  if (!defs) return null;
  const target = defs[refName(ref)];
  return isRecord(target) ? target : null;
}

function compactSchemaType(node: unknown): string {
  if (!isRecord(node)) return 'unknown';

  if (typeof node.$ref === 'string') {
    return refName(node.$ref);
  }
  if (typeof node.const === 'string' || typeof node.const === 'number' || typeof node.const === 'boolean') {
    return JSON.stringify(node.const);
  }
  if (Array.isArray(node.oneOf)) {
    return node.oneOf.map((item) => compactSchemaType(item)).join(' | ');
  }
  if (Array.isArray(node.allOf)) {
    return node.allOf.map((item) => compactSchemaType(item)).join(' & ');
  }
  if (node.type === 'array') {
    const itemType = compactSchemaType(node.items);
    const min = typeof node.minItems === 'number' ? `>=${node.minItems}` : '';
    const max = typeof node.maxItems === 'number' ? `<=${node.maxItems}` : '';
    const bounds = min || max ? `(${[min, max].filter(Boolean).join(',')})` : '';
    return `${itemType}[]${bounds}`;
  }
  if (Array.isArray(node.type)) {
    return node.type.join(' | ');
  }
  if (node.type === 'number' || node.type === 'integer') {
    const parts: string[] = [];
    if (typeof node.exclusiveMinimum === 'number') parts.push(`>${node.exclusiveMinimum}`);
    else if (typeof node.minimum === 'number') parts.push(`>=${node.minimum}`);
    if (typeof node.exclusiveMaximum === 'number') parts.push(`<${node.exclusiveMaximum}`);
    else if (typeof node.maximum === 'number') parts.push(`<=${node.maximum}`);
    if (isRecord(node.not) && node.not.const === 0) parts.push('!=0');
    return parts.length > 0 ? `${node.type}(${parts.join(',')})` : node.type;
  }
  if (typeof node.type === 'string') {
    return node.type;
  }
  return 'object';
}

function buildOperationDocFromSchema(
  node: JsonSchemaNode,
  domain: 'part' | 'assembly'
): ManifestOperationDoc {
  const props = isRecord(node.properties) ? node.properties : {};
  const requiredList = Array.isArray(node.required)
    ? node.required.filter((item): item is string => typeof item === 'string')
    : [];
  const requiredSet = new Set(requiredList);

  const typeNode = props.type;
  const opType =
    isRecord(typeNode) && typeof typeNode.const === 'string' ? typeNode.const : 'UNKNOWN';

  const params: Record<string, ManifestOperationParamDoc> = {};
  for (const [key, rawProp] of Object.entries(props)) {
    if (key === 'type' || !isRecord(rawProp)) continue;
    const entry: ManifestOperationParamDoc = {
      type: compactSchemaType(rawProp),
      required: requiredSet.has(key),
    };
    if (
      typeof rawProp.default === 'string' ||
      typeof rawProp.default === 'number' ||
      typeof rawProp.default === 'boolean'
    ) {
      entry.default = rawProp.default;
    }
    if (Array.isArray(rawProp.enum)) {
      entry.enum = rawProp.enum.filter(
        (v): v is string | number | boolean =>
          typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
      );
    }
    params[key] = entry;
  }

  let variants: Record<string, unknown> | undefined;
  if (opType === 'ASM_INSERT' && isRecord(props.source) && Array.isArray(props.source.oneOf)) {
    const sourceVariants: Record<string, unknown> = {};
    for (const v of props.source.oneOf) {
      if (!isRecord(v) || !isRecord(v.properties)) continue;
      const kindNode = v.properties.kind;
      const kind = isRecord(kindNode) && typeof kindNode.const === 'string' ? kindNode.const : null;
      if (!kind) continue;
      sourceVariants[kind] = {
        required: Array.isArray(v.required) ? v.required : [],
        ...(typeof v.description === 'string' ? { note: v.description } : {}),
      };
    }
    variants = { sourceKinds: sourceVariants };
  }

  const modeBehavior: ManifestOperationDoc['modeBehavior'] =
    domain === 'assembly'
      ? READ_ONLY_ASM_OPS.has(opType)
        ? 'read-only'
        : 'depends-on-mode'
      : 'depends-on-mode';

  return {
    type: opType,
    domain,
    modeBehavior,
    ...(typeof node.description === 'string' ? { note: node.description } : {}),
    required: requiredList,
    params,
    ...(variants ? { variants } : {}),
  };
}

function extractPartOperations(): ManifestOperationDoc[] {
  const root = AI_COMMAND_JSON_SCHEMA as unknown as JsonSchemaNode;
  const defs = isRecord(root.definitions) ? root.definitions : {};
  const opUnion = isRecord(defs.HeadlessOperation) ? defs.HeadlessOperation : {};
  const oneOf = Array.isArray(opUnion.oneOf) ? opUnion.oneOf : [];
  const docs: ManifestOperationDoc[] = [];

  for (const item of oneOf) {
    if (!isRecord(item) || typeof item.$ref !== 'string') continue;
    const opNode = resolveDef(root, item.$ref);
    if (!opNode) continue;
    docs.push(buildOperationDocFromSchema(opNode, 'part'));
  }

  return docs;
}

function extractAssemblyOperations(): ManifestOperationDoc[] {
  const root = ASSEMBLY_COMMAND_JSON_SCHEMA as unknown as JsonSchemaNode;
  const defs = isRecord(root.definitions) ? root.definitions : {};
  const opUnion = isRecord(defs.HeadlessAssemblyOperation) ? defs.HeadlessAssemblyOperation : {};
  const oneOf = Array.isArray(opUnion.oneOf) ? opUnion.oneOf : [];
  const docs: ManifestOperationDoc[] = [];

  for (const item of oneOf) {
    if (!isRecord(item)) continue;
    docs.push(buildOperationDocFromSchema(item, 'assembly'));
  }

  return docs;
}

function extractEnumList(schemaRoot: JsonSchemaNode, defName: string): string[] {
  const defs = isRecord(schemaRoot.definitions) ? schemaRoot.definitions : {};
  const def = isRecord(defs[defName]) ? defs[defName] : {};
  if (Array.isArray(def.enum)) {
    return def.enum.filter((v): v is string => typeof v === 'string');
  }
  if (Array.isArray(def.oneOf)) {
    const out: string[] = [];
    for (const item of def.oneOf) {
      if (!isRecord(item)) continue;
      if (typeof item.$ref === 'string') {
        const resolved = resolveDef(schemaRoot, item.$ref);
        const kindNode = resolved && isRecord(resolved.properties) ? resolved.properties.kind : null;
        if (isRecord(kindNode) && typeof kindNode.const === 'string') {
          out.push(kindNode.const);
        } else {
          out.push(refName(item.$ref));
        }
      } else if (Array.isArray(item.enum)) {
        for (const e of item.enum) {
          if (typeof e === 'string') out.push(e);
        }
      } else if (isRecord(item.properties) && isRecord(item.properties.kind) && typeof item.properties.kind.const === 'string') {
        out.push(item.properties.kind.const);
      }
    }
    return out;
  }
  return [];
}

function buildDatumPlaneConventions(): ManifestPlaneConvention[] {
  const frameById: Record<
    string,
    { normal: [number, number, number]; uAxis: [number, number, number]; vAxis: [number, number, number] }
  > = {
    'plane-front': { normal: [0, 0, 1], uAxis: [1, 0, 0], vAxis: [0, 1, 0] },
    'plane-top': { normal: [0, 1, 0], uAxis: [1, 0, 0], vAxis: [0, 0, -1] },
    'plane-right': { normal: [1, 0, 0], uAxis: [0, 0, -1], vAxis: [0, 1, 0] },
  };

  return DEFAULT_DATUM_PLANES.map((plane) => {
    const frame = frameById[plane.id] ?? {
      normal: [0, 0, 1],
      uAxis: [1, 0, 0],
      vAxis: [0, 1, 0],
    };
    const p = plane.placement.position;
    const r = plane.placement.rotation;
    return {
      id: plane.id,
      origin: [p.x, p.y, p.z],
      normal: frame.normal,
      uAxis: frame.uAxis,
      vAxis: frame.vAxis,
      quaternion: [
        Number(r.x.toFixed(6)),
        Number(r.y.toFixed(6)),
        Number(r.z.toFixed(6)),
        Number(r.w.toFixed(6)),
      ],
    };
  });
}

function buildCachedManifest(): HeadlessCapabilityManifest {
  const partSchemaRoot = AI_COMMAND_JSON_SCHEMA as unknown as JsonSchemaNode;
  const defs = isRecord(partSchemaRoot.definitions) ? partSchemaRoot.definitions : {};
  const queryDef = isRecord(defs.SemanticGeometryQuery) ? defs.SemanticGeometryQuery : {};
  const queryProps = isRecord(queryDef.properties) ? queryDef.properties : {};

  const partOps = extractPartOperations();
  const assemblyOps = extractAssemblyOperations();

  // Keep reference to ASSEMBLY_OPERATION_TYPES so bundlers/readers see the exact source linkage.
  void ASSEMBLY_OPERATION_TYPES;

  return {
    manifestVersion: '1.0',
    schemaVersion: '1.0',
    name: 'FreeWebCad Headless API',
    generatedFrom: [
      'AI_COMMAND_JSON_SCHEMA',
      'ASSEMBLY_COMMAND_JSON_SCHEMA',
      'HEADLESS_ERROR_CODES',
      'DEFAULT_DATUM_PLANES',
      'PartShapeCache.createAssemblyPrimitiveShape',
    ],
    coordinates: {
      handedness: 'right-handed',
      upAxis: '+Y',
      axes: { x: '+X right', y: '+Y up', z: '+Z front' },
      units: {
        length: 'mm',
        area: 'mm²',
        volume: 'mm³',
        angle: 'deg (except ENTITIES ARC startAngle/endAngle in rad)',
      },
      sketchMapping: 'P_3D = origin + x*U + y*V',
      datumPlanes: buildDatumPlaneConventions(),
      primitives: [
        {
          kind: 'box',
          origin: 'bottom-center (0, 0, 0)',
          params: { width: 'X span (mm)', height: 'Y span (mm)', depth: 'Z span (mm)' },
          bounds: 'X:[-w/2,+w/2], Y:[0,h], Z:[-d/2,+d/2]',
        },
        {
          kind: 'cylinder',
          origin: 'bottom-center (0, 0, 0)',
          axis: '+Y (0, 1, 0)',
          params: { radius: 'radius (mm)', height: 'Y height (mm)' },
          bounds: 'X:[-r,+r], Y:[0,h], Z:[-r,+r]',
        },
        {
          kind: 'plateWithHole',
          origin: 'bottom-center (0, 0, 0)',
          axis: 'hole axis +Y through full thickness',
          params: {
            width: 'X span (mm)',
            height: 'Z span (mm)',
            thickness: 'Y span (mm)',
            holeRadius: 'mm',
            holeOffsetX: 'mm (default 0)',
            holeOffsetZ: 'mm (default 0)',
          },
          bounds: 'X:[-w/2,+w/2], Y:[0,thickness], Z:[-height/2,+height/2]',
        },
      ],
    },
    envelope: {
      required: [...AI_COMMAND_JSON_SCHEMA.required],
      optional: ['bodyId', 'previewId'],
      modes: ['PREVIEW', 'COMMIT'],
      previewSemantics: 'PREVIEW validates and computes evidence without mutating state or advancing revision.',
      batchFormat: '{ commands: Envelope[], options?: { atomic?: true, autoChainRevision?: true } }',
      refSyntax: '{ "$ref": "<commandId>.<fieldPath>" } (e.g. "step1_plate.instanceId", "step3_query.entities[0].target")',
    },
    selectors: {
      kinds: {
        PERSISTENT_ID: '{ kind, subType: "FACE"|"EDGE"|"VERTEX", persistentId }',
        LOCAL_INDEX: '{ kind, subType, localIndex: int>=0, sourceFeatureId? }',
        GEOMETRY_QUERY: '{ kind, subType, query: SemanticGeometryQuery, cardinality?, expectedCount? }',
      },
      geometryQueryFields: Object.keys(queryProps),
      tolerances: 'directionToleranceDeg/normalToleranceDeg default 5 deg (0..180).',
      assemblyTargetFormats: [
        'Queried target: { instanceId, instancePath, partId, subShapeRef, cachedLocalDatum? }',
        'Semantic target: { instanceId, selector: SemanticTopoSelector }',
      ],
    },
    sharedTypes: {
      sketchPlanes: extractEnumList(partSchemaRoot, 'HeadlessSketchPlaneSpec'),
      sketchProfiles: extractEnumList(partSchemaRoot, 'HeadlessSketchProfile'),
      revolveAxes: extractEnumList(partSchemaRoot, 'HeadlessRevolveAxisSpec'),
      surfaceTypes: extractEnumList(partSchemaRoot, 'SurfaceType'),
      curveTypes: extractEnumList(partSchemaRoot, 'CurveType'),
    },
    operations: {
      part: partOps,
      assembly: assemblyOps,
    },
    errorCodes: HEADLESS_ERROR_CODES.map((code) => ({
      code,
      description: ERROR_CODE_DESCRIPTIONS[code],
    })),
    windowApi: {
      global: 'window.fwcHeadless',
      part: WINDOW_PART_API_DOCS,
      assembly: WINDOW_ASM_API_DOCS,
    },
    examples: {
      partPad: {
        schemaVersion: '1.0',
        commandId: 'ex-pad-box',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'PAD',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 40, height: 30 },
          depth: 12,
        },
      },
      partFillet: {
        schemaVersion: '1.0',
        commandId: 'ex-fillet-r2',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'FILLET',
          mode: 'CONSTANT',
          radius: 2,
          targets: [
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'EDGE',
              cardinality: 'SINGLE',
              query: {
                curveType: 'LINE',
                adjacentFaceNormals: [
                  { x: 0, y: 1, z: 0 },
                  { x: 1, y: 0, z: 0 },
                ],
              },
            },
          ],
        },
      },
      partLoft: {
        schemaVersion: '1.0',
        commandId: 'ex-loft-twisted-blade',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'LOFT',
          name: 'TwistedBlade',
          operation: 'ADD',
          isSolid: true,
          isRuled: false,
          sections: [
            {
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 0 },
              profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 20, height: 4 },
              transform: { rotateDeg: 0, scale: 1 },
            },
            {
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 25 },
              profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 20, height: 4 },
              transform: { rotateDeg: 25, scale: 0.85, translate: { x: 1.5, y: 0 } },
            },
            {
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 50 },
              profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 20, height: 4 },
              transform: { rotateDeg: 50, scale: 0.65, translate: { x: 3, y: 0 } },
            },
          ],
        },
      },
      partSweep: {
        schemaVersion: '1.0',
        commandId: 'ex-sweep-curved-pipe',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'SWEEP',
          name: 'CurvedPipe',
          operation: 'ADD',
          profilePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 0 },
          profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4 },
          path: {
            kind: 'SKETCH',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front', offset: 0 },
            entities: [
              { type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 20 } },
              {
                type: 'ARC',
                center: { x: 20, y: 20 },
                radius: 20,
                startAngle: Math.PI * 0.5,
                endAngle: Math.PI,
              },
              { type: 'LINE', start: { x: 20, y: 40 }, end: { x: 40, y: 40 } },
            ],
          },
          orientationMode: 'FRENET',
          transitionMode: 'ROUND_CORNER',
        },
      },
      partPattern: {
        schemaVersion: '1.0',
        commandId: 'ex-pattern-polar-6x',
        baseRevision: 'rev-2',
        mode: 'PREVIEW',
        operation: {
          type: 'PATTERN',
          name: 'PolarHolePattern6x',
          patternType: 'POLAR',
          sourceFeatureIds: ['pocket-1'],
          count: 6,
        },
      },
      partPatternBatch: {
        options: { atomic: true, autoChainRevision: true },
        commands: [
          {
            schemaVersion: '1.0',
            commandId: 'step1_flange',
            baseRevision: 'rev-0',
            mode: 'COMMIT',
            operation: {
              type: 'PAD',
              name: 'FlangeBase',
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
              profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 40 },
              depth: 10,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step2_hole',
            baseRevision: 'rev-1',
            mode: 'COMMIT',
            operation: {
              type: 'POCKET',
              name: 'BoltHoleSeed',
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
              profile: { kind: 'CIRCLE', center: { x: 26, y: 0 }, radius: 5 },
              isThroughAll: true,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step3_polar_6x',
            baseRevision: 'rev-2',
            mode: 'COMMIT',
            operation: {
              type: 'PATTERN',
              name: 'BoltHoles6x',
              patternType: 'POLAR',
              sourceFeatureIds: [{ $ref: 'step2_hole.featureId' }],
              count: 6,
            },
          },
        ],
      },
      assemblyBatch: createBasePlatePadCoincidentExample('rev-0'),
    },
  };
}

let cachedManifest: HeadlessCapabilityManifest | null = null;
let cachedManifestJson: string | null = null;

function ensureCache(): { manifest: HeadlessCapabilityManifest; json: string } {
  if (!cachedManifest || !cachedManifestJson) {
    cachedManifest = buildCachedManifest();
    cachedManifestJson = JSON.stringify(cachedManifest);
  }
  return { manifest: cachedManifest, json: cachedManifestJson };
}

/**
 * 取得深拷貝的 Capability Manifest（外部改動不會污染快取）
 */
export function buildCapabilityManifest(): HeadlessCapabilityManifest {
  return JSON.parse(ensureCache().json) as HeadlessCapabilityManifest;
}

/**
 * 序列化為精簡 JSON 字串（pretty=false 供程式取用、pretty=true 供抽屜檢視/複製）
 */
export function serializeCapabilityManifest(pretty = false): string {
  const { manifest, json } = ensureCache();
  return pretty ? JSON.stringify(manifest, null, 2) : json;
}

/**
 * 取得抽屜 UI 用的極簡摘要
 */
export function getCapabilityManifestSummary(): HeadlessCapabilityManifestSummary {
  const { manifest, json } = ensureCache();
  return {
    manifestVersion: manifest.manifestVersion,
    schemaVersion: manifest.schemaVersion,
    partOpCount: manifest.operations.part.length,
    partOpTypes: manifest.operations.part.map((op) => op.type),
    assemblyOpCount: manifest.operations.assembly.length,
    assemblyOpTypes: manifest.operations.assembly.map((op) => op.type),
    errorCodeCount: manifest.errorCodes.length,
    coordinateSummary: `${manifest.coordinates.handedness} ${manifest.coordinates.upAxis} · ${manifest.coordinates.units.length}`,
    primitiveOriginSummary: 'box/cylinder/plateWithHole: bottom-center (0,0,0), Y up',
    byteLength: new TextEncoder().encode(json).byteLength,
  };
}
