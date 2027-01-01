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
  required?: boolean;
  default?: string | number | boolean;
  enum?: Array<string | number | boolean>;
}

export interface ManifestOperationDoc {
  type: string;
  domain?: 'part' | 'assembly';
  modeBehavior?: 'mutates-revision' | 'read-only' | 'depends-on-mode';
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
    partExport: Record<string, unknown>;
    partEditFeature: Record<string, unknown>;
    partSuppress: Record<string, unknown>;
    partDeleteFeature: Record<string, unknown>;
    partDatumPlane: Record<string, unknown>;
    partDatumLine: Record<string, unknown>;
    partDatumPoint: Record<string, unknown>;
    partHelix: Record<string, unknown>;
    partRib: Record<string, unknown>;
    partBoolean: Record<string, unknown>;
    partSplit: Record<string, unknown>;
    partMirror: Record<string, unknown>;
    partMeasure: Record<string, unknown>;
    partClearance: Record<string, unknown>;
    partDraftAnalysis: Record<string, unknown>;
    partGlobalVariable: Record<string, unknown>;
    partSketch: Record<string, unknown>;
    partSurfaceExtrude: Record<string, unknown>;
    partSurfaceRevolve: Record<string, unknown>;
    partSurfaceSweep: Record<string, unknown>;
    partSurfaceLoft: Record<string, unknown>;
    partSurfaceFill: Record<string, unknown>;
    partSurfaceSew: Record<string, unknown>;
    partSurfaceTrim: Record<string, unknown>;
    partSurfaceOffset: Record<string, unknown>;
    partPartingLine: Record<string, unknown>;
    partPartingSurface: Record<string, unknown>;
    partCoreCavity: Record<string, unknown>;
    asmCheckClearance: Record<string, unknown>;
    asmExplode: Record<string, unknown>;
    asmExport: Record<string, unknown>;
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

const READ_ONLY_PART_OPS = new Set<string>([
  'MEASURE',
  'CLEARANCE',
  'DRAFT_ANALYSIS',
  'PARTING_LINE',
  'PARTING_SURFACE',
  'CORE_CAVITY',
  'EXPORT',
]);

const READ_ONLY_ASM_OPS = new Set<string>([
  'ASM_QUERY_ENTITIES',
  'ASM_SNAPSHOT',
  'ASM_CHECK_INTERFERENCE',
  'ASM_CHECK_CLEARANCE',
  'ASM_EXPORT',
]);

/** 編譯期窮盡檢查：新增 HeadlessErrorCode 若未補說明會直接觸發 tsc 錯誤 */
const ERROR_CODE_DESCRIPTIONS: Record<HeadlessErrorCode, string> = {
  SCHEMA_VALIDATION_ERROR: 'Invalid schema.',
  REVISION_CONFLICT: 'baseRevision mismatch.',
  BODY_NOT_FOUND: 'bodyId missing.',
  BASE_SOLID_MISSING: 'No active solid.',
  TOPO_REF_MISSING: 'No matching sub-shape.',
  TOPO_REF_AMBIGUOUS: 'Multiple sub-shapes matched.',
  PRECHECK_FAILED: 'Precondition failed.',
  KERNEL_EXECUTION_FAILED: 'OCCT kernel failed.',
  EVIDENCE_GATE_FAILED: 'B-Rep evidence gate failed.',
  ROLLBACK_FAILED: 'Failed to restore revision.',
  INSTANCE_NOT_FOUND: 'instanceId not found.',
  MATE_NOT_FOUND: 'mateId not found.',
  MATE_CONFLICT: 'Mate conflict.',
  REF_RESOLUTION_ERROR: '$ref path unresolved.',
  LOFT_SECTIONS_INVALID: 'LOFT sections invalid.',
  LOFT_KERNEL_FAILED: 'OCCT loft failed.',
  SWEEP_PATH_INVALID: 'SWEEP path invalid.',
  SWEEP_KERNEL_FAILED: 'OCCT sweep failed.',
  PATTERN_PARAMS_INVALID: 'PATTERN params invalid.',
  PATTERN_SOURCE_NOT_FOUND: 'PATTERN source missing.',
  PATTERN_KERNEL_FAILED: 'OCCT pattern failed.',
  FEATURE_NOT_FOUND: 'featureId not found.',
  FEATURE_HAS_DEPENDENTS: 'Feature has dependents (cascade:true).',
  EDIT_PARAMS_INVALID: 'EDIT_FEATURE params invalid.',
  EXPORT_FAILED: 'Export failed.',
  DATUM_PARAMS_INVALID: 'Datum params invalid.',
  DATUM_REF_NOT_FOUND: 'Datum ref missing.',
  HELIX_PARAMS_INVALID: 'HELIX params invalid.',
  HELIX_KERNEL_FAILED: 'OCCT helix failed.',
  RIB_PARAMS_INVALID: 'RIB params invalid.',
  RIB_KERNEL_FAILED: 'OCCT rib failed.',
  BOOLEAN_TARGET_NOT_FOUND: 'BOOLEAN target missing.',
  BOOLEAN_KERNEL_FAILED: 'OCCT boolean failed.',
  SPLIT_TOOLS_INVALID: 'SPLIT tools invalid.',
  SPLIT_KERNEL_FAILED: 'OCCT split failed.',
  MIRROR_PARAMS_INVALID: 'MIRROR params invalid.',
  MIRROR_KERNEL_FAILED: 'OCCT mirror failed.',
  MEASURE_TARGETS_INVALID: 'MEASURE targets invalid.',
  MEASURE_KERNEL_FAILED: 'OCCT measure failed.',
  CLEARANCE_TARGETS_INVALID: 'CLEARANCE targets invalid.',
  CLEARANCE_KERNEL_FAILED: 'OCCT clearance failed.',
  DRAFT_ANALYSIS_PARAMS_INVALID: 'DRAFT_ANALYSIS params invalid.',
  DRAFT_ANALYSIS_FAILED: 'OCCT draft analysis failed.',
  EXPLODE_PARAMS_INVALID: 'ASM_EXPLODE params invalid.',
  EXPLODE_VIEW_NOT_FOUND: 'Exploded viewId not found.',
  VARIABLE_NAME_INVALID: 'Global variable name invalid.',
  VARIABLE_NOT_FOUND: 'Global variable missing.',
  VARIABLE_EXPRESSION_INVALID: 'Global variable expression invalid.',
  SKETCH_NOT_FOUND: 'Sketch missing/suppressed.',
  SKETCH_PARAMS_INVALID: 'Sketch params invalid.',
  SKETCH_SOLVE_FAILED: 'PlaneGCS solve failed.',
  SURFACE_PARAMS_INVALID: 'Surface params invalid.',
  SURFACE_NOT_FOUND: 'Surface ref missing.',
  SURFACE_KERNEL_FAILED: 'OCCT surface failed.',
  MOLD_PARAMS_INVALID: 'Mold params invalid.',
  MOLD_KERNEL_FAILED: 'OCCT mold failed.',
};

const WINDOW_PART_API_DOCS: Record<string, ManifestWindowApiMethodDoc> = {
  version: { signature: 'readonly "1.0"', summary: 'Contract version.' },
  manifest: { signature: 'manifest(): HeadlessCapabilityManifest', summary: 'Clone manifest.' },
  whenReady: { signature: 'whenReady(timeoutMs?): Promise<boolean>', summary: 'Await worker.' },
  isReady: { signature: 'isReady(): boolean', summary: 'Worker ready?' },
  getSchema: { signature: 'getSchema(): JsonSchemaDraft07', summary: 'Part JSON Schema.' },
  createBlankDocument: { signature: 'createBlankDocument(name?): DocumentTree', summary: 'Blank doc.' },
  init: { signature: 'init(doc?): Promise<{revision,inspection}>', summary: 'Init rev-0.' },
  inspect: { signature: 'inspect(bodyId?,options?): Promise<HeadlessModelInspection|null>', summary: 'Inspect topo.' },
  snapshot: { signature: 'snapshot(options?): Promise<HeadlessStateSnapshot>', summary: 'State snapshot.' },
  execute: { signature: 'execute(envelope): Promise<HeadlessTransactionResult>', summary: 'Run command.' },
  preview: { signature: 'preview(envelope): Promise<HeadlessTransactionResult>', summary: 'Force PREVIEW.' },
  commit: { signature: 'commit(envelope): Promise<HeadlessTransactionResult>', summary: 'Force COMMIT.' },
  executeBatch: { signature: 'executeBatch(commands[],options?): Promise<HeadlessBatchResult>', summary: 'Atomic batch.' },
  rollback: { signature: 'rollback(targetRevision): Promise<HeadlessRollbackResult>', summary: 'Restore rev.' },
  getAuditLog: { signature: 'getAuditLog(): Promise<readonly HeadlessAuditLogEntry[]>', summary: 'Audit log.' },
  exportSTEP: { signature: 'exportSTEP(bodyId?): Promise<Uint8Array>', summary: 'STEP bytes.' },
  exportSTL: { signature: 'exportSTL(bodyId?,linearDeflection?): Promise<Uint8Array>', summary: 'STL bytes.' },
  exportWCAD: { signature: 'exportWCAD(bodyId?,options?): Promise<Uint8Array>', summary: '.wcad bytes.' },
  syncToViewport: { signature: 'syncToViewport(options?): Promise<SyncToViewportResult>', summary: 'Sync 3D UI.' },
  setCameraView: { signature: 'setCameraView(view,options?): Promise<void>', summary: 'Set camera.' },
  lastReport: { signature: 'lastReport(): HeadlessLastReport | null', summary: 'Latest report.' },
};

const WINDOW_ASM_API_DOCS: Record<string, ManifestWindowApiMethodDoc> = {
  execute: { signature: 'asm.execute(envelope): Promise<HeadlessTransactionResult>', summary: 'Run ASM op.' },
  executeBatch: { signature: 'asm.executeBatch(commands[],options?): Promise<HeadlessBatchResult>', summary: 'ASM batch.' },
  rollback: { signature: 'asm.rollback(targetRevision): HeadlessRollbackResult', summary: 'Restore rev.' },
  getRevision: { signature: 'asm.getRevision(): string', summary: 'Current rev.' },
  resetRevision: { signature: 'asm.resetRevision(): void', summary: 'Reset rev-0.' },
  getSchema: { signature: 'asm.getSchema(): JsonSchemaDraft07', summary: 'ASM Schema.' },
  createAssembly: { signature: 'asm.createAssembly(name?): {ok,assemblyId,name}', summary: 'Reset asm.' },
  insertComponent: { signature: 'asm.insertComponent(params): Promise<InsertComponentResult>', summary: 'Insert part.' },
  queryEntities: { signature: 'asm.queryEntities(params): HeadlessAsmQueriedEntity[]', summary: 'Query refs.' },
  addMate: { signature: 'asm.addMate(params): Promise<AddMateTransactionResult>', summary: 'Add mate.' },
  removeMate: { signature: 'asm.removeMate(mateId): Promise<AssemblyDofReport>', summary: 'Remove mate.' },
  toggleFix: { signature: 'asm.toggleFix(instanceId,fixed?): Promise<AssemblyDofReport>', summary: 'Fix/float.' },
  getDofReport: { signature: 'asm.getDofReport(params?): Promise<AssemblyDofReport>', summary: 'Solve DOF.' },
  checkInterference: { signature: 'asm.checkInterference(params?): Promise<AssemblyInterferenceReport>', summary: 'Clearance.' },
  getMassProperties: { signature: 'asm.getMassProperties(density?): AssemblyMassPropertiesReport', summary: 'Mass props.' },
  getBom: { signature: 'asm.getBom(mode?): AssemblyBomReport', summary: 'BOM.' },
  getStateSnapshot: { signature: 'asm.getStateSnapshot(): {...}', summary: 'Snapshot.' },
  setSectionPlanes: { signature: 'asm.setSectionPlanes(planes[]): {ok,activeCount}', summary: 'Sections.' },
  setExplodedView: { signature: 'asm.setExplodedView(view): {ok,viewId}', summary: 'Explode view.' },
  setExplodeProgress: { signature: 'asm.setExplodeProgress(progress): {ok,progress}', summary: 'Explode 0..1.' },
  exportWCASM: { signature: 'asm.exportWCASM(): Uint8Array', summary: '.wcasm bytes.' },
  loadWCASM: { signature: 'asm.loadWCASM(bytes,options?): Promise<{...}>', summary: 'Load .wcasm.' },
  exportStepAssembly: { signature: 'asm.exportStepAssembly(schema?): Promise<string>', summary: 'Export STEP.' },
  importStepAssembly: { signature: 'asm.importStepAssembly(stepText): {...}', summary: 'Import STEP.' },
  importFCStdAssembly: { signature: 'asm.importFCStdAssembly(zipBytes): {...}', summary: 'Import FCStd.' },
  createSubAssembly: { signature: 'asm.createSubAssembly(params): AssemblySubAssemblyNode', summary: 'Sub-asm.' },
  setSubAssemblyMode: { signature: 'asm.setSubAssemblyMode(id,mode): {ok}', summary: 'Rigid/flex.' },
  setInstanceLoadState: { signature: 'asm.setInstanceLoadState(id,loadState): {ok}', summary: 'Load state.' },
  addPattern: { signature: 'asm.addPattern(pattern): {ok,drivenInstanceIds}', summary: 'Pattern.' },
  repairPrototypeTnp: { signature: 'asm.repairPrototypeTnp(idOrHash,catalog): CrossPartTnpRepairReport', summary: 'Repair TNP.' },
  captureInspectionViews: { signature: 'asm.captureInspectionViews(params): Promise<CapturedInspectionView[]>', summary: 'Preset PNGs.' },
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
    return node.allOf
      .map((item) => compactSchemaType(item))
      .filter((t) => t !== 'object')
      .join(' & ') || 'object';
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
      ...(requiredSet.has(key) ? { required: true } : {}),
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

  const isReadOnly =
    domain === 'assembly' ? READ_ONLY_ASM_OPS.has(opType) : READ_ONLY_PART_OPS.has(opType);

  return {
    type: opType,
    ...(isReadOnly ? { modeBehavior: 'read-only' as const } : {}),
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
          params: { width: 'X', height: 'Y', depth: 'Z' },
          bounds: 'X:[-w/2,+w/2], Y:[0,h], Z:[-d/2,+d/2]',
        },
        {
          kind: 'cylinder',
          origin: 'bottom-center (0, 0, 0)',
          axis: '+Y',
          params: { radius: 'mm', height: 'Y' },
          bounds: 'X:[-r,+r], Y:[0,h], Z:[-r,+r]',
        },
        {
          kind: 'plateWithHole',
          origin: 'bottom-center (0, 0, 0)',
          axis: '+Y through',
          params: {
            width: 'X',
            height: 'Z',
            thickness: 'Y',
            holeRadius: 'mm',
            holeOffsetX: 'mm',
            holeOffsetZ: 'mm',
          },
          bounds: 'X:[-w/2,+w/2], Y:[0,thickness], Z:[-height/2,+height/2]',
        },
      ],
    },
    envelope: {
      required: [...AI_COMMAND_JSON_SCHEMA.required],
      optional: ['bodyId', 'previewId'],
      modes: ['PREVIEW', 'COMMIT'],
      previewSemantics: 'PREVIEW validates without mutating state/revision.',
      batchFormat: '{commands:Envelope[],options?:{atomic?:true,autoChainRevision?:true}}',
      refSyntax: '{"$ref":"<commandId>.<path>"}',
    },
    selectors: {
      kinds: {
        PERSISTENT_ID: '{kind,subType,persistentId}',
        LOCAL_INDEX: '{kind,subType,localIndex,sourceFeatureId?}',
        GEOMETRY_QUERY: '{kind,subType,query,cardinality?,expectedCount?}',
      },
      geometryQueryFields: Object.keys(queryProps),
      tolerances: 'direction/normal tol default 5 deg (0..180).',
      assemblyTargetFormats: [
        '{instanceId,instancePath,partId,subShapeRef}',
        '{instanceId,selector:SemanticTopoSelector}',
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
      partExport: {
        schemaVersion: '1.0',
        commandId: 'ex-export-stl',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'EXPORT',
          format: 'STL',
          delivery: 'BOTH',
        },
      },
      partEditFeature: {
        schemaVersion: '1.0',
        commandId: 'ex-edit-pad',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'EDIT_FEATURE',
          featureId: 'pad-1',
          params: { depth: 20 },
        },
      },
      partSuppress: {
        schemaVersion: '1.0',
        commandId: 'ex-suppress-fillet',
        baseRevision: 'rev-2',
        mode: 'PREVIEW',
        operation: {
          type: 'SUPPRESS',
          featureId: 'fillet-1',
        },
      },
      partDeleteFeature: {
        schemaVersion: '1.0',
        commandId: 'ex-delete-fillet',
        baseRevision: 'rev-2',
        mode: 'PREVIEW',
        operation: {
          type: 'DELETE_FEATURE',
          featureId: 'fillet-1',
          cascade: false,
        },
      },
      partDatumPlane: {
        schemaVersion: '1.0',
        commandId: 'ex-datum-plane',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'DATUM_PLANE',
          mode: 'OFFSET',
          basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          offset: 20,
        },
      },
      partDatumLine: {
        schemaVersion: '1.0',
        commandId: 'ex-datum-line',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'DATUM_LINE',
          mode: 'TWO_POINTS',
          point1: { kind: 'POINT3D', point: { x: 0, y: 0, z: 0 } },
          point2: { kind: 'POINT3D', point: { x: 0, y: 50, z: 0 } },
        },
      },
      partDatumPoint: {
        schemaVersion: '1.0',
        commandId: 'ex-datum-point',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'DATUM_POINT',
          mode: 'COORDINATES',
          coordinates: { x: 10, y: 20, z: 30 },
        },
      },
      partHelix: {
        schemaVersion: '1.0',
        commandId: 'ex-helix',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'HELIX',
          definitionMode: 'PITCH_AND_REVOLUTIONS',
          radius: 10,
          pitch: 4,
          revolutions: 3,
        },
      },
      partRib: {
        schemaVersion: '1.0',
        commandId: 'ex-rib',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'RIB',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          profile: {
            kind: 'ENTITIES',
            entities: [{ type: 'LINE', start: { x: -10, y: 15 }, end: { x: 15, y: 0 } }],
          },
          thickness: 4,
          extrusionMode: 'PARALLEL_TO_SKETCH',
        },
      },
      partBoolean: {
        schemaVersion: '1.0',
        commandId: 'ex-boolean-cut',
        baseRevision: 'rev-2',
        mode: 'PREVIEW',
        operation: {
          type: 'BOOLEAN',
          operation: 'CUT',
          targetBodyFeatureId: 'pad-1',
          toolBodyFeatureIds: ['pad-2'],
        },
      },
      partSplit: {
        schemaVersion: '1.0',
        commandId: 'ex-split-slice',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'SPLIT',
          mode: 'SLICE_APART',
          tools: [{ kind: 'DEFAULT_PLANE', planeId: 'plane-right' }],
        },
      },
      partMirror: {
        schemaVersion: '1.0',
        commandId: 'ex-mirror-right',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'MIRROR',
          mirrorPlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
          mergeSolids: true,
        },
      },
      partMeasure: {
        schemaVersion: '1.0',
        commandId: 'ex-measure-dist',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'MEASURE',
          measureType: 'DISTANCE',
          targets: [
            { kind: 'POINT3D', point: { x: 0, y: 0, z: 0 } },
            { kind: 'POINT3D', point: { x: 30, y: 40, z: 0 } },
          ],
        },
      },
      partClearance: {
        schemaVersion: '1.0',
        commandId: 'ex-clearance',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'CLEARANCE',
          minClearance: 2,
        },
      },
      partDraftAnalysis: {
        schemaVersion: '1.0',
        commandId: 'ex-draft-analysis',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'DRAFT_ANALYSIS',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          minDraftAngleDeg: 2,
        },
      },
      partGlobalVariable: {
        schemaVersion: '1.0',
        commandId: 'ex-global-var',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'GLOBAL_VARIABLE',
          action: 'SET',
          name: 'Width',
          expression: '80',
          unit: 'mm',
        },
      },
      partSketch: {
        schemaVersion: '1.0',
        commandId: 'ex-sketch-create',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'SKETCH',
          action: 'CREATE',
          name: 'ConstrainedRect',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          entities: [
            { type: 'LINE', id: 'l1', start: { x: 0, y: 0 }, end: { x: 40, y: 0 } },
            { type: 'LINE', id: 'l2', start: { x: 40, y: 0 }, end: { x: 40, y: 20 } },
            { type: 'LINE', id: 'l3', start: { x: 40, y: 20 }, end: { x: 0, y: 20 } },
            { type: 'LINE', id: 'l4', start: { x: 0, y: 20 }, end: { x: 0, y: 0 } },
          ],
          constraints: [
            { type: 'LOCK', targets: [{ entityId: 'l1', subIndex: 0 }], valueX: 0, valueY: 0 },
            { type: 'COINCIDENT', targets: [{ entityId: 'l1', subIndex: 1 }, { entityId: 'l2', subIndex: 0 }] },
            { type: 'COINCIDENT', targets: [{ entityId: 'l2', subIndex: 1 }, { entityId: 'l3', subIndex: 0 }] },
            { type: 'COINCIDENT', targets: [{ entityId: 'l3', subIndex: 1 }, { entityId: 'l4', subIndex: 0 }] },
            { type: 'COINCIDENT', targets: [{ entityId: 'l4', subIndex: 1 }, { entityId: 'l1', subIndex: 0 }] },
            { type: 'HORIZONTAL', targets: [{ entityId: 'l1' }] },
            { type: 'HORIZONTAL', targets: [{ entityId: 'l3' }] },
            { type: 'VERTICAL', targets: [{ entityId: 'l2' }] },
            { type: 'VERTICAL', targets: [{ entityId: 'l4' }] },
            { type: 'DISTANCE', targets: [{ entityId: 'l1' }], value: 60 },
            { type: 'DISTANCE', targets: [{ entityId: 'l2' }], value: 30 },
          ],
        },
      },
      partSurfaceExtrude: {
        schemaVersion: '1.0',
        commandId: 'ex-s-ext',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'SURFACE_EXTRUDE',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: { kind: 'ENTITIES', entities: [{ type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 } }] },
          depth: 20,
        },
      },
      partSurfaceRevolve: {
        schemaVersion: '1.0',
        commandId: 'ex-s-rev',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'SURFACE_REVOLVE',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          profile: { kind: 'ENTITIES', entities: [{ type: 'LINE', start: { x: 10, y: 0 }, end: { x: 10, y: 20 } }] },
          axis: { kind: 'LINE_2D', start: { x: 0, y: 0 }, end: { x: 0, y: 20 } },
          angle: 180,
        },
      },
      partSurfaceSweep: {
        schemaVersion: '1.0',
        commandId: 'ex-s-swp',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'SURFACE_SWEEP',
          profilePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
          profile: { kind: 'ENTITIES', entities: [{ type: 'LINE', start: { x: -5, y: 0 }, end: { x: 5, y: 0 } }] },
          path: { kind: 'SKETCH', plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' }, entities: [{ type: 'LINE', start: { x: 0, y: 0 }, end: { x: 30, y: 0 } }] },
        },
      },
      partSurfaceLoft: {
        schemaVersion: '1.0',
        commandId: 'ex-s-lft',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'SURFACE_LOFT',
          sections: [
            { plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' }, profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10 } },
            { plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 20 }, profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 6 } },
          ],
        },
      },
      partSurfaceFill: {
        schemaVersion: '1.0',
        commandId: 'ex-s-fil',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'SURFACE_FILL',
          boundaries: [
            { edgeRef: { kind: 'EDGE', selector: { kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 } } },
            { edgeRef: { kind: 'EDGE', selector: { kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 1 } } },
          ],
        },
      },
      partSurfaceSew: {
        schemaVersion: '1.0',
        commandId: 'ex-s-sew',
        baseRevision: 'rev-2',
        mode: 'PREVIEW',
        operation: {
          type: 'SURFACE_SEW',
          surfaceFeatureIds: ['surf-1', 'surf-2'],
          tolerance: 0.1,
          tryFormSolid: false,
        },
      },
      partSurfaceTrim: {
        schemaVersion: '1.0',
        commandId: 'ex-s-trm',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'SURFACE_TRIM',
          targetSurfaceFeatureId: 'surf-1',
          tool: { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
        },
      },
      partSurfaceOffset: {
        schemaVersion: '1.0',
        commandId: 'ex-s-off',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'SURFACE_OFFSET',
          targetFaces: [{ kind: 'LOCAL_INDEX', subType: 'FACE', localIndex: 0 }],
          offsetDistance: 2,
        },
      },
      partPartingLine: {
        schemaVersion: '1.0',
        commandId: 'ex-p-line',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'PARTING_LINE',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
        },
      },
      partPartingSurface: {
        schemaVersion: '1.0',
        commandId: 'ex-p-surf',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'PARTING_SURFACE',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          mode: 'PLANAR',
        },
      },
      partCoreCavity: {
        schemaVersion: '1.0',
        commandId: 'ex-c-cav',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'CORE_CAVITY',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
        },
      },
      asmCheckClearance: {
        schemaVersion: '1.0',
        commandId: 'ex-asm-clearance',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'ASM_CHECK_CLEARANCE',
          scope: 'all',
          minClearance: 2,
        },
      },
      asmExplode: {
        schemaVersion: '1.0',
        commandId: 'ex-asm-explode',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'ASM_EXPLODE',
          action: 'ACTIVATE',
          viewId: null,
        },
      },
      asmExport: {
        schemaVersion: '1.0',
        commandId: 'ex-asm-export-glb',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'ASM_EXPORT',
          format: 'GLB',
          delivery: 'BOTH',
        },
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
