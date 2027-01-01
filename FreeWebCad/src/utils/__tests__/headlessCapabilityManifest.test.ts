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

    // Also matches AI_COMMAND_JSON_SCHEMA HeadlessOperation.oneOf count
    expect(manifest.operations.part).toHaveLength(
      AI_COMMAND_JSON_SCHEMA.definitions.HeadlessOperation.oneOf.length
    );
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

  it('ships valid minimal Part and Assembly examples accepted by real validators', () => {
    const manifest = buildCapabilityManifest();

    const padCheck = validateAICommand(manifest.examples.partPad);
    expect(padCheck.valid, JSON.stringify(padCheck)).toBe(true);

    const filletCheck = validateAICommand(manifest.examples.partFillet);
    expect(filletCheck.valid, JSON.stringify(filletCheck)).toBe(true);

    const asmFirst = manifest.examples.assemblyBatch.commands[0];
    const asmSecond = manifest.examples.assemblyBatch.commands[1];
    const asmCheck0 = validateAssemblyCommand(asmFirst);
    const asmCheck1 = validateAssemblyCommand(asmSecond);
    expect(asmCheck0.valid, JSON.stringify(asmCheck0)).toBe(true);
    expect(asmCheck1.valid, JSON.stringify(asmCheck1)).toBe(true);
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

  it('stays compact (< 25 KB minified JSON) and preserves main-thread zero-OCCT isolation', () => {
    const raw = serializeCapabilityManifest(false);
    const bytes = new TextEncoder().encode(raw).byteLength;
    const summary = getCapabilityManifestSummary();

    expect(summary.byteLength).toBe(bytes);
    expect(bytes).toBeGreaterThan(2_000);
    expect(bytes).toBeLessThan(25_000);

    // Ensure manifest module never imports OCCT / PlaneGCS / worker modules
    const srcPath = fileURLToPath(new URL('../headlessCapabilityManifest.ts', import.meta.url));
    const src = readFileSync(srcPath, 'utf8');
    expect(src).not.toMatch(/from\s+['"]opencascade\.js|from\s+['"]@salusoft89\/planegcs|operationRegistry/);
  });
});
