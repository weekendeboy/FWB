/**
 * Shape 識別碼與版本追蹤器（零 OCCT 幾何呼叫、零序列化）
 * File: FreeWebCad/src/workers/cad/profiler/shapeIdentityTracker.ts
 */

import type { ShapeIdentityOrigin, ShapeIdentityRef } from './profilerTypes';

const MAX_ALIAS_DEPTH = 8;

let shapeMap: WeakMap<object, ShapeIdentityRef> = new WeakMap<object, ShapeIdentityRef>();
const revisionCounters = new Map<string, number>();
const aliasMap = new Map<string, ShapeIdentityRef>();
let ephemeralSeq = 0;

function isTrackableObject(value: unknown): value is object {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}

function makeAliasKey(ref: ShapeIdentityRef): string {
  return `${ref.shapeId}@${ref.revision}`;
}

function bumpRevision(canonicalId: string): number {
  const next = (revisionCounters.get(canonicalId) ?? 0) + 1;
  revisionCounters.set(canonicalId, next);
  return next;
}

function recordAliasIfNeeded(prev: ShapeIdentityRef | undefined, next: ShapeIdentityRef): void {
  if (!prev) return;
  if (prev.origin === 'BUILDER_OUT' || prev.origin === 'EPHEMERAL') {
    const key = makeAliasKey(prev);
    if (key !== makeAliasKey(next) && !aliasMap.has(key)) {
      aliasMap.set(key, next);
    }
  }
}

function assignCanonicalShape(
  canonicalId: string,
  origin: ShapeIdentityOrigin,
  shape: unknown
): ShapeIdentityRef | null {
  if (!isTrackableObject(shape)) {
    return null;
  }
  const prev = shapeMap.get(shape);
  const revision = bumpRevision(canonicalId);
  const ref: ShapeIdentityRef = { shapeId: canonicalId, revision, origin };
  recordAliasIfNeeded(prev, ref);
  shapeMap.set(shape, ref);
  return ref;
}

export function tagRegistryShape(featureId: string, shape: unknown): ShapeIdentityRef | null {
  return assignCanonicalShape(`feat:${featureId}`, 'REGISTRY', shape);
}

export function tagToolShape(featureId: string, op: string, shape: unknown): ShapeIdentityRef | null {
  return assignCanonicalShape(`tool:${featureId}:${op}`, 'TOOL_REGISTRY', shape);
}

export function tagSolidIdentityShape(
  bodyId: string,
  solidKey: string,
  shape: unknown
): ShapeIdentityRef | null {
  return assignCanonicalShape(`solid:${bodyId}:${solidKey}`, 'SOLID_REGISTRY', shape);
}

export function tagBuilderOutputShape(
  opType: string,
  spanId: number,
  shape: unknown
): ShapeIdentityRef | null {
  if (!isTrackableObject(shape)) {
    return null;
  }
  const existing = shapeMap.get(shape);
  if (existing && existing.origin !== 'EPHEMERAL') {
    return existing;
  }
  const ref: ShapeIdentityRef = {
    shapeId: `out:${opType}#${spanId}`,
    revision: 1,
    origin: 'BUILDER_OUT',
  };
  recordAliasIfNeeded(existing, ref);
  shapeMap.set(shape, ref);
  return ref;
}

export function tagExtractedSubSolid(
  parentShape: unknown,
  subSolid: unknown,
  index: number
): ShapeIdentityRef | null {
  if (!isTrackableObject(subSolid)) {
    return null;
  }
  const existing = shapeMap.get(subSolid);
  if (
    existing &&
    (existing.origin === 'REGISTRY' ||
      existing.origin === 'SOLID_REGISTRY' ||
      existing.origin === 'TOOL_REGISTRY')
  ) {
    return existing;
  }
  const parentRef = getOrAssignShapeIdentity(parentShape);
  if (!parentRef) {
    return getOrAssignShapeIdentity(subSolid);
  }
  const ref: ShapeIdentityRef = {
    shapeId: `${parentRef.shapeId}/solid[${index}]`,
    revision: parentRef.revision,
    origin: 'SUB_SOLID',
  };
  recordAliasIfNeeded(existing, ref);
  shapeMap.set(subSolid, ref);
  return ref;
}

export function getExistingShapeIdentity(shape: unknown): ShapeIdentityRef | null {
  if (!isTrackableObject(shape)) {
    return null;
  }
  return shapeMap.get(shape) ?? null;
}

export function getOrAssignShapeIdentity(shape: unknown): ShapeIdentityRef | null {
  if (!isTrackableObject(shape)) {
    return null;
  }
  const existing = shapeMap.get(shape);
  if (existing) {
    return existing;
  }
  const ref: ShapeIdentityRef = {
    shapeId: `ephem#${++ephemeralSeq}`,
    revision: 1,
    origin: 'EPHEMERAL',
  };
  shapeMap.set(shape, ref);
  return ref;
}

function resolveDirectAlias(ref: ShapeIdentityRef): ShapeIdentityRef {
  let current = ref;
  const visited = new Set<string>();
  for (let depth = 0; depth < MAX_ALIAS_DEPTH; depth++) {
    const key = makeAliasKey(current);
    if (visited.has(key)) break;
    visited.add(key);
    const next = aliasMap.get(key);
    if (!next) break;
    current = next;
  }
  return current;
}

export function canonicalizeShapeRef(ref: ShapeIdentityRef): ShapeIdentityRef {
  const direct = resolveDirectAlias(ref);
  if (direct !== ref) {
    return direct;
  }
  const solidMarkerIdx = ref.shapeId.indexOf('/solid[');
  if (solidMarkerIdx > 0) {
    const prefixId = ref.shapeId.slice(0, solidMarkerIdx);
    const suffix = ref.shapeId.slice(solidMarkerIdx);
    const prefixResolved = resolveDirectAlias({
      shapeId: prefixId,
      revision: ref.revision,
      origin: 'BUILDER_OUT',
    });
    if (prefixResolved.shapeId !== prefixId || prefixResolved.revision !== ref.revision) {
      return {
        shapeId: `${prefixResolved.shapeId}${suffix}`,
        revision: prefixResolved.revision,
        origin: 'SUB_SOLID',
      };
    }
  }
  return ref;
}

export function resetShapeIdentityTracker(): void {
  shapeMap = new WeakMap<object, ShapeIdentityRef>();
  revisionCounters.clear();
  aliasMap.clear();
  ephemeralSeq = 0;
}
