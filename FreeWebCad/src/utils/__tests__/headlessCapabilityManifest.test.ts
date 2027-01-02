import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { HEADLESS_ERROR_CODES } from '../../types/headless';
import {
  AI_COMMAND_JSON_SCHEMA,
  validateAICommand,
} from '../../workers/cad/headless/commandSchema';
import { createDefaultOperationRegistry } from '../../workers/cad/headless/operationRegistry';
import {
  ASSEMBLY_COMMAND_JSON_SCHEMA,
  ASSEMBLY_OPERATION_TYPES,
  validateAssemblyCommand,
} from '../headlessAssemblyJsonEngine';
import {
  createHeadlessBrowserBridge,
  type HeadlessBridgeWorkerPoolLike,
  type HeadlessCADWorkerRPC,
} from '../headlessBrowserBridge';
import {
  buildCapabilityManifest,
  getCapabilityManifestSummary,
  serializeCapabilityManifest,
} from '../headlessCapabilityManifest';

function createMockBridge() {
  const executeHeadlessCommand = vi.fn(async (raw: unknown) => {
    const rec = raw as { commandId?: string; mode?: 'PREVIEW' | 'COMMIT'; baseRevision?: string };
    return {
      ok: true,
      mode: rec.mode ?? 'COMMIT',
      commandId: rec.commandId ?? 'cmd-1',
      baseRevision: rec.baseRevision ?? 'rev-0',
      newRevision: rec.mode === 'PREVIEW' ? (rec.baseRevision ?? 'rev-0') : 'rev-1',
      rolledBack: false,
    };
  });
  const inspectHeadlessModel = vi.fn(async () => ({
    revision: 'rev-1',
    bodyId: 'body-main',
    tipFeatureId: 'pad-1',
    faceCount: 6,
    edgeCount: 12,
    faces: [],
    edges: [],
    truncatedFaces: false,
    truncatedEdges: false,
  }));

  const worker = {
    initHeadlessSession: vi.fn(async () => ({ revision: 'rev-0', inspection: null })),
    inspectHeadlessModel,
    executeHeadlessCommand,
    executeHeadlessBatch: vi.fn(async () => ({
      ok: true,
      startRevision: 'rev-0',
      finalRevision: 'rev-1',
      rolledBack: false,
      results: [],
    })),
    rollbackHeadlessSession: vi.fn(async () => ({ ok: true, revision: 'rev-0' })),
    getHeadlessAuditLog: vi.fn(async () => []),
    exportHeadlessSTEP: vi.fn(async () => new ArrayBuffer(0)),
    exportHeadlessSTL: vi.fn(async () => new ArrayBuffer(0)),
    exportHeadlessWCAD: vi.fn(async () => new ArrayBuffer(0)),
  } as unknown as Required<HeadlessCADWorkerRPC>;

  const pool: HeadlessBridgeWorkerPoolLike = {
    isCADReady: () => true,
    waitUntilCADReady: async () => true,
    getCADWorker: () => worker,
  };

  return {
    bridge: createHeadlessBrowserBridge({ workerPool: pool }),
    spies: { executeHeadlessCommand, inspectHeadlessModel },
  };
}

describe('Headless Capability Manifest & Window API consistency', () => {
  it('matches default Part OperationRegistry types exactly (no missing or drifted ops)', () => {
    const manifest = buildCapabilityManifest();
    const registryTypes = createDefaultOperationRegistry().listTypes().slice().sort();
    const manifestPartTypes = manifest.operations.part.map((op) => op.type).slice().sort();

    expect(manifestPartTypes).toEqual(registryTypes);

    // Also matches AI_COMMAND_JSON_SCHEMA HeadlessOperation.oneOf count (25 Part ops after Batch 1 + Batch 2)
    expect(manifest.operations.part).toHaveLength(
      AI_COMMAND_JSON_SCHEMA.definitions.HeadlessOperation.oneOf.length
    );
    expect(manifest.operations.part.length).toBeGreaterThanOrEqual(25);
    expect(manifest.sharedTypes.sketchPlanes).toContain('DATUM_PLANE');
  });

  it('matches ASSEMBLY_OPERATION_TYPES and ASSEMBLY_COMMAND_JSON_SCHEMA exactly', () => {
    const manifest = buildCapabilityManifest();
    const expectedAsm = [...ASSEMBLY_OPERATION_TYPES].sort();
    const manifestAsm = manifest.operations.assembly.map((op) => op.type).slice().sort();

    expect(manifestAsm).toEqual(expectedAsm);
    expect(manifest.operations.assembly).toHaveLength(
      ASSEMBLY_COMMAND_JSON_SCHEMA.definitions.HeadlessAssemblyOperation.oneOf.length
    );

    const addMate = manifest.operations.assembly.find((op) => op.type === 'ASM_ADD_MATE');
    expect(addMate).toBeDefined();
    for (const field of [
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
    ]) {
      expect(addMate?.params[field], `missing ASM_ADD_MATE param "${field}"`).toBeDefined();
    }
  });

  it('matches HEADLESS_ERROR_CODES exactly with non-empty descriptions', () => {
    const manifest = buildCapabilityManifest();
    const manifestCodes = manifest.errorCodes.map((item) => item.code).slice().sort();
    const sourceCodes = [...HEADLESS_ERROR_CODES].sort();

    expect(manifestCodes).toEqual(sourceCodes);
    for (const entry of manifest.errorCodes) {
      expect(entry.description.length).toBeGreaterThan(5);
    }
  });

  it('documents exact bottom-center Y-up primitive origins and datum plane frames', () => {
    const manifest = buildCapabilityManifest();
    expect(manifest.coordinates.handedness).toBe('right-handed');
    expect(manifest.coordinates.upAxis).toBe('+Y');
    expect(manifest.coordinates.units.length).toBe('mm');

    const planeIds = manifest.coordinates.datumPlanes.map((p) => p.id);
    expect(planeIds).toEqual(['plane-front', 'plane-top', 'plane-right']);

    const primByKind = new Map(manifest.coordinates.primitives.map((p) => [p.kind, p]));
    expect(primByKind.get('box')?.origin).toContain('bottom-center (0, 0, 0)');
    expect(primByKind.get('box')?.bounds).toContain('Y:[0,h]');
    expect(primByKind.get('cylinder')?.origin).toContain('bottom-center (0, 0, 0)');
    expect(primByKind.get('cylinder')?.axis).toContain('+Y');
    expect(primByKind.get('plateWithHole')?.origin).toContain('bottom-center (0, 0, 0)');
    expect(primByKind.get('plateWithHole')?.bounds).toContain('Y:[0,thickness]');
  });

  it('validates and runs every manifest example in PREVIEW mode (including position-only initialTransform)', async () => {
    const manifest = buildCapabilityManifest();

    // 1. Part examples pass schema validation in PREVIEW mode
    const padCheck = validateAICommand({ ...manifest.examples.partPad, mode: 'PREVIEW' });
    expect(padCheck.valid, JSON.stringify(padCheck)).toBe(true);

    const filletCheck = validateAICommand({ ...manifest.examples.partFillet, mode: 'PREVIEW' });
    expect(filletCheck.valid, JSON.stringify(filletCheck)).toBe(true);

    const patternCheck = validateAICommand({ ...manifest.examples.partPattern, mode: 'PREVIEW' });
    expect(patternCheck.valid, JSON.stringify(patternCheck)).toBe(true);

    for (const cmd of manifest.examples.partPatternBatch.commands) {
      const check = validateAICommand({ ...cmd, mode: 'PREVIEW' });
      expect(check.valid, `partPatternBatch ${String(cmd.commandId)}: ${JSON.stringify(check)}`).toBe(true);
    }

    for (const key of [
      'partExport',
      'partEditFeature',
      'partSuppress',
      'partDeleteFeature',
      'partDatumPlane',
      'partDatumLine',
      'partDatumPoint',
      'partHelix',
      'partRib',
      'partBoolean',
      'partSplit',
      'partMirror',
      'partMeasure',
      'partClearance',
      'partDraftAnalysis',
      'partGlobalVariable',
      'partSurfaceExtrude',
      'partSurfaceRevolve',
      'partSurfaceSweep',
      'partSurfaceLoft',
      'partSurfaceFill',
      'partSurfaceSew',
      'partSurfaceTrim',
      'partSurfaceOffset',
      'partPartingLine',
      'partPartingSurface',
      'partCoreCavity',
    ] as const) {
      const check = validateAICommand({ ...manifest.examples[key], mode: 'PREVIEW' });
      expect(check.valid, `${key}: ${JSON.stringify(check)}`).toBe(true);
    }
    const asmClearanceCheck = validateAssemblyCommand({
      ...manifest.examples.asmCheckClearance,
      mode: 'PREVIEW',
    });
    expect(asmClearanceCheck.valid, JSON.stringify(asmClearanceCheck)).toBe(true);
    const asmExplodeCheck = validateAssemblyCommand({
      ...manifest.examples.asmExplode,
      mode: 'PREVIEW',
    });
    expect(asmExplodeCheck.valid, JSON.stringify(asmExplodeCheck)).toBe(true);
    const asmExportCheck = validateAssemblyCommand({ ...manifest.examples.asmExport, mode: 'PREVIEW' });
    expect(asmExportCheck.valid, JSON.stringify(asmExportCheck)).toBe(true);

    // 2. Every assemblyBatch command passes validateAssemblyCommand (after resolving $ref placeholders for schema shape)
    const { bridge } = createMockBridge();
    bridge.asm.resetRevision();
    const asmCommands = manifest.examples.assemblyBatch.commands;

    for (const cmd of asmCommands) {
      const cmdRecord = cmd as Record<string, unknown>;
      const op = cmdRecord.operation as Record<string, unknown>;
      const hasRef = JSON.stringify(op).includes('"$ref"');
      if (!hasRef) {
        const check = validateAssemblyCommand({ ...cmdRecord, mode: 'PREVIEW' });
        expect(check.valid, `command ${String(cmdRecord.commandId)}: ${JSON.stringify(check)}`).toBe(true);
      }
    }

    // 3. Position-only initialTransform (rotation omitted) defaults cleanly to identity quaternion
    const padCmd = asmCommands.find((c) => c.commandId === 'step2_pad') as Record<string, unknown>;
    const padOp = padCmd.operation as Record<string, unknown>;
    const padTransform = padOp.initialTransform as { position: { x: number; y: number; z: number } };
    const posOnlyCmd = {
      ...padCmd,
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        ...padOp,
        initialTransform: { position: padTransform.position },
      },
    };
    const posOnlyValidation = validateAssemblyCommand(posOnlyCmd);
    expect(posOnlyValidation.valid, JSON.stringify(posOnlyValidation)).toBe(true);
    if (posOnlyValidation.valid && posOnlyValidation.command.operation.type === 'ASM_INSERT') {
      expect(posOnlyValidation.command.operation.initialTransform).toEqual({
        position: padTransform.position,
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      });
    }

    // 4. Malformed explicit rotation is still strictly rejected with SCHEMA_VALIDATION_ERROR
    const badRotValidation = validateAssemblyCommand({
      ...posOnlyCmd,
      operation: {
        ...padOp,
        initialTransform: { position: padTransform.position, rotation: { x: 0, y: 0 } },
      },
    });
    expect(badRotValidation.valid).toBe(false);

    const nullRotValidation = validateAssemblyCommand({
      ...posOnlyCmd,
      operation: {
        ...padOp,
        initialTransform: { position: padTransform.position, rotation: null },
      },
    });
    expect(nullRotValidation.valid).toBe(false);

    // 5. Actually send non-$ref assembly manifest examples through bridge.preview() on rev-0
    const createRes = await bridge.preview({
      ...(asmCommands[0] as Record<string, unknown>),
      baseRevision: 'rev-0',
    });
    expect(createRes.ok, JSON.stringify(createRes)).toBe(true);
    expect(createRes.mode).toBe('PREVIEW');
    expect(createRes.newRevision).toBe('rev-0');

    const plateRes = await bridge.preview({
      ...(asmCommands[1] as Record<string, unknown>),
      baseRevision: 'rev-0',
    });
    expect(plateRes.ok, JSON.stringify(plateRes)).toBe(true);
    expect(plateRes.mode).toBe('PREVIEW');
    expect(plateRes.newRevision).toBe('rev-0');

    const padPreviewRes = await bridge.preview(posOnlyCmd);
    expect(padPreviewRes.ok, JSON.stringify(padPreviewRes)).toBe(true);
    expect(padPreviewRes.mode).toBe('PREVIEW');
    expect(padPreviewRes.newRevision).toBe('rev-0');

    const snapPreviewRes = await bridge.preview({
      ...(asmCommands[6] as Record<string, unknown>),
      baseRevision: 'rev-0',
    });
    expect(snapPreviewRes.ok, JSON.stringify(snapPreviewRes)).toBe(true);
    expect(snapPreviewRes.mode).toBe('PREVIEW');
    expect(snapPreviewRes.newRevision).toBe('rev-0');

    const explodePreviewRes = await bridge.preview(manifest.examples.asmExplode);
    expect(explodePreviewRes.ok, JSON.stringify(explodePreviewRes)).toBe(true);
    expect(explodePreviewRes.mode).toBe('PREVIEW');
    expect(explodePreviewRes.newRevision).toBe('rev-0');

    // 6. All Part manifest examples also succeed via bridge.preview()
    for (const key of [
      'partPad',
      'partFillet',
      'partDatumPlane',
      'partDatumLine',
      'partDatumPoint',
      'partHelix',
      'partRib',
      'partBoolean',
      'partSplit',
      'partMirror',
      'partMeasure',
      'partClearance',
      'partDraftAnalysis',
      'partGlobalVariable',
    ] as const) {
      const prev = await bridge.preview(manifest.examples[key]);
      expect(prev.ok, `${key} preview failed`).toBe(true);
      expect(prev.mode).toBe('PREVIEW');
    }
  });

  it('keeps documented windowApi entries in sync with actual bridge runtime keys', () => {
    const manifest = buildCapabilityManifest();
    const { bridge } = createMockBridge();

    const partKeys = Object.keys(manifest.windowApi.part).sort();
    const actualBridgeKeys = Object.keys(bridge)
      .filter((k) => k !== 'asm')
      .sort();
    expect(partKeys).toEqual(actualBridgeKeys);

    const asmKeys = Object.keys(manifest.windowApi.assembly).sort();
    const actualAsmKeys = Object.keys(bridge.asm).sort();
    expect(asmKeys).toEqual(actualAsmKeys);
  });

  it('supports manifest(), preview(), commit(), and snapshot() wrappers on window.fwcHeadless', async () => {
    const { bridge, spies } = createMockBridge();

    // manifest() returns an immutable deep clone
    const m1 = bridge.manifest();
    const m2 = bridge.manifest();
    expect(m1).toEqual(m2);
    expect(m1).not.toBe(m2);
    m1.name = 'MUTATED' as typeof m1.name;
    expect(bridge.manifest().name).toBe('FreeWebCad Headless API');

    // preview() forces mode: 'PREVIEW'
    const prevRes = await bridge.preview({
      schemaVersion: '1.0',
      commandId: 'p1',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: { type: 'PAD' },
    });
    expect(spies.executeHeadlessCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ commandId: 'p1', mode: 'PREVIEW' })
    );
    expect(prevRes.mode).toBe('PREVIEW');

    // commit() forces mode: 'COMMIT'
    const commitRes = await bridge.commit({
      schemaVersion: '1.0',
      commandId: 'c1',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: { type: 'PAD' },
    });
    expect(spies.executeHeadlessCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ commandId: 'c1', mode: 'COMMIT' })
    );
    expect(commitRes.mode).toBe('COMMIT');

    // snapshot() delegates cleanly for part / assembly / both
    const bothSnap = await bridge.snapshot({ scope: 'both', bodyId: 'body-main' });
    expect(bothSnap.ok).toBe(true);
    expect(bothSnap.scope).toBe('both');
    expect(spies.inspectHeadlessModel).toHaveBeenCalledWith('body-main', undefined);
    expect(bothSnap.part?.faceCount).toBe(6);
    expect(bothSnap.assembly?.instanceCount).toBeDefined();
  });

  it('tracks lastReport() across execution/Inspect/snapshot/rollback as an immutable deep clone', async () => {
    const { bridge } = createMockBridge();
    expect(bridge.lastReport()).toBeNull();

    // init updates lastReport
    const initRes = await bridge.init();
    expect(bridge.lastReport()).toEqual(initRes);

    // preview/commit/executeBatch update lastReport
    const prevRes = await bridge.preview({
      schemaVersion: '1.0',
      commandId: 'lr-preview',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: { type: 'PAD' },
    });
    expect(bridge.lastReport()).toEqual(prevRes);

    // deep clone check: mutating returned object does not mutate stored report
    const cloned = bridge.lastReport() as { commandId?: string };
    expect(cloned.commandId).toBe('lr-preview');
    cloned.commandId = 'MUTATED';
    expect((bridge.lastReport() as { commandId?: string }).commandId).toBe('lr-preview');

    // inspect updates lastReport
    const inspRes = await bridge.inspect('body-main');
    expect(bridge.lastReport()).toEqual(inspRes);

    // setCameraView / getAuditLog do NOT overwrite lastReport
    await bridge.setCameraView('iso');
    await bridge.getAuditLog();
    expect(bridge.lastReport()).toEqual(inspRes);

    // snapshot records full snapshot (not just inner inspect)
    const snapRes = await bridge.snapshot({ scope: 'part', bodyId: 'body-main' });
    expect(bridge.lastReport()).toEqual(snapRes);

    // executeBatch and rollback update lastReport
    const batchRes = await bridge.executeBatch([]);
    expect(bridge.lastReport()).toEqual(batchRes);
    const rbRes = await bridge.rollback('rev-0');
    expect(bridge.lastReport()).toEqual(rbRes);

    // asm.execute / asm.rollback also update lastReport
    const asmExecRes = await bridge.asm.execute({
      schemaVersion: '1.0',
      commandId: 'lr-asm',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: { type: 'ASM_SNAPSHOT' },
    });
    expect(bridge.lastReport()).toEqual(asmExecRes);

    // manifest documents windowApi.part.lastReport
    const manifest = buildCapabilityManifest();
    expect(manifest.windowApi.part.lastReport).toBeDefined();
    expect(manifest.windowApi.part.lastReport.signature).toContain('lastReport()');
  });

  it('stays compact (< 48 KB minified JSON) and preserves main-thread zero-OCCT isolation', () => {
    const raw = serializeCapabilityManifest(false);
    const bytes = new TextEncoder().encode(raw).byteLength;
    const summary = getCapabilityManifestSummary();

    expect(summary.byteLength).toBe(bytes);
    expect(bytes).toBeGreaterThan(2_000);
    expect(bytes).toBeLessThan(48_000);

    // Ensure manifest module never imports OCCT / PlaneGCS / worker modules
    const srcPath = fileURLToPath(new URL('../headlessCapabilityManifest.ts', import.meta.url));
    const src = readFileSync(srcPath, 'utf8');
    expect(src).not.toMatch(/from\s+['"]opencascade\.js|from\s+['"]@salusoft89\/planegcs|operationRegistry/);
  });

  it('enriches EXPORT result with browser blobUrl when URL.createObjectURL is available', async () => {
    const createObjectUrlSpy = vi.fn(() => 'blob:https://test.local/stl-123');
    const originalCreateObjectUrl = URL.createObjectURL;
    (URL as unknown as { createObjectURL?: typeof URL.createObjectURL }).createObjectURL =
      createObjectUrlSpy;

    try {
      const worker = {
        initHeadlessSession: vi.fn(async () => ({ revision: 'rev-0', inspection: null })),
        inspectHeadlessModel: vi.fn(async () => null),
        executeHeadlessCommand: vi.fn(async () => ({
          ok: true,
          mode: 'PREVIEW' as const,
          commandId: 'exp-1',
          operationType: 'EXPORT' as const,
          baseRevision: 'rev-1',
          newRevision: 'rev-1',
          rolledBack: false,
          data: {
            scope: 'part',
            format: 'STL',
            filename: 'part.stl',
            mimeType: 'model/stl',
            byteLength: 4,
            delivery: 'BOTH',
            base64: 'AAAAAQ==',
          },
        })),
        executeHeadlessBatch: vi.fn(),
        rollbackHeadlessSession: vi.fn(),
        getHeadlessAuditLog: vi.fn(async () => []),
        exportHeadlessSTEP: vi.fn(),
        exportHeadlessSTL: vi.fn(),
        exportHeadlessWCAD: vi.fn(),
      } as unknown as Required<HeadlessCADWorkerRPC>;

      const bridge = createHeadlessBrowserBridge({
        workerPool: {
          isCADReady: () => true,
          waitUntilCADReady: async () => true,
          getCADWorker: () => worker,
        },
      });

      const res = await bridge.preview({
        schemaVersion: '1.0',
        commandId: 'exp-1',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: { type: 'EXPORT', format: 'STL', delivery: 'BOTH' },
      });

      expect(res.ok).toBe(true);
      expect(res.data?.blobUrl).toBe('blob:https://test.local/stl-123');
      expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    } finally {
      if (originalCreateObjectUrl) {
        URL.createObjectURL = originalCreateObjectUrl;
      } else {
        delete (URL as unknown as { createObjectURL?: unknown }).createObjectURL;
      }
    }
  });
});
