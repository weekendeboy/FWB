/**
 * Headless Geometry Transaction Pipeline — Semantic TopoReference Resolver
 * File: FreeWebCad/src/workers/cad/headless/semanticTopoResolver.ts
 *
 * 將 AI Command 的語意選取條件 (PERSISTENT_ID / LOCAL_INDEX / GEOMETRY_QUERY)
 * 解析為標準 TopoSubShapeRef[]，優先重用 subShapeIndexer 與 TNPEngine。
 * 遇到缺失或歧義時一律明確回報 TOPO_REF_MISSING / TOPO_REF_AMBIGUOUS，絕不猜測。
 */

import type {
  GeometryQueryTopoSelector,
  LocalIndexTopoSelector,
  NumberRange,
  PersistentIdTopoSelector,
  SemanticResolveCandidate,
  SemanticResolveOutcome,
  SemanticSubShapeType,
  SemanticTopoSelector,
  SemanticVector3Range,
} from '../../../types/headless';
import type { Vector3D } from '../../../types/math';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import type { TopoFingerprint, TopoSubShapeRef } from '../../../types/tnp';
import { OCCTScope } from '../OCCTScope';
import {
  computeSubShapeFingerprint,
  createTopoSubShapeRef,
  resolveSubShapeRefDetailed,
} from '../TNPEngine';
import { buildSubShapeIndex, getSubShape, type SubShapeIndex } from '../operations/tesselate';

const SHAPE_HASH_BOUND = 1_000_003;
const DEFAULT_ANGLE_TOL_DEG = 5;
const NEAREST_TIE_BREAK_EPS_MM = 1e-3;

export interface ResolveSemanticSelectorOptions {
  /** 既有已知持久參照（供 PERSISTENT_ID 重新對齊） */
  knownRefs?: readonly TopoSubShapeRef[];
  /** 建立新 persistentId 時使用的前綴（預設 `${sourceFeatureId}:${subType}`） */
  persistentIdPrefix?: string;
}

export interface ResolveSemanticSelectorsResult {
  ok: boolean;
  refs: TopoSubShapeRef[];
  outcomes: SemanticResolveOutcome[];
  errorCode?: 'TOPO_REF_MISSING' | 'TOPO_REF_AMBIGUOUS';
  errorMessage?: string;
}

function getShapeHash(shape: TopoDS_Shape): number {
  return typeof shape.HashCode === 'function' ? shape.HashCode(SHAPE_HASH_BOUND) : 0;
}

function isSameShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  if (a === b) return true;
  if (typeof a.IsSame === 'function') {
    return a.IsSame(b);
  }
  return false;
}

function normalizeVec(v: Vector3D): Vector3D | null {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len <= 1e-12) return null;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function dotVec(a: Vector3D, b: Vector3D): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function distVec(a: Vector3D, b: Vector3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function roundPoint(v: Vector3D): Vector3D {
  return {
    x: Number.isFinite(v.x) ? Math.round(v.x * 1e6) / 1e6 : 0,
    y: Number.isFinite(v.y) ? Math.round(v.y * 1e6) / 1e6 : 0,
    z: Number.isFinite(v.z) ? Math.round(v.z * 1e6) / 1e6 : 0,
  };
}

function getSubShapeCount(index: SubShapeIndex, subType: SemanticSubShapeType): number {
  if (subType === 'EDGE') return index.edgeCount;
  if (subType === 'FACE') return index.faceCount;
  return index.vertexCount;
}

function defaultPersistentIdPrefix(
  sourceFeatureId: string,
  subType: SemanticSubShapeType,
  overridePrefix?: string
): string {
  return overridePrefix ?? `${sourceFeatureId}:${subType}`;
}

function makeCandidateFromFingerprint(
  localIndex: number,
  subType: SemanticSubShapeType,
  fp: TopoFingerprint,
  sourceFeatureId: string,
  matchReasons: string[],
  options?: {
    persistentId?: string;
    score?: number;
    distanceToPoint?: number;
  }
): SemanticResolveCandidate {
  const candidate: SemanticResolveCandidate = {
    localIndex,
    subType,
    sourceFeatureId,
    score: options?.score ?? 0,
    lengthOrArea: fp.areaOrLength,
    centroid: roundPoint(fp.centroid),
    matchReasons,
  };
  if (options?.persistentId !== undefined) {
    candidate.persistentId = options.persistentId;
  }
  if (fp.normalOrDirection !== undefined) {
    candidate.directionOrNormal = roundPoint(fp.normalOrDirection);
  }
  if (fp.curveType !== undefined) {
    candidate.curveType = fp.curveType;
  }
  if (fp.surfaceType !== undefined) {
    candidate.surfaceType = fp.surfaceType;
  }
  if (options?.distanceToPoint !== undefined) {
    candidate.distanceToPoint = options.distanceToPoint;
  }
  return candidate;
}

function inNumberRange(value: number, range?: NumberRange): boolean {
  if (!range) return true;
  if (range.min !== undefined && value < range.min) return false;
  if (range.max !== undefined && value > range.max) return false;
  return true;
}

function inCentroidBounds(centroid: Vector3D, bounds?: SemanticVector3Range): boolean {
  if (!bounds) return true;
  if (bounds.min) {
    if (bounds.min.x !== undefined && centroid.x < bounds.min.x) return false;
    if (bounds.min.y !== undefined && centroid.y < bounds.min.y) return false;
    if (bounds.min.z !== undefined && centroid.z < bounds.min.z) return false;
  }
  if (bounds.max) {
    if (bounds.max.x !== undefined && centroid.x > bounds.max.x) return false;
    if (bounds.max.y !== undefined && centroid.y > bounds.max.y) return false;
    if (bounds.max.z !== undefined && centroid.z > bounds.max.z) return false;
  }
  return true;
}

function buildEdgeAdjacentFaceNormalsMap(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  subIndex: SubShapeIndex,
  sourceFeatureId: string,
  scope: OCCTScope
): Map<number, Vector3D[]> {
  const edgeBuckets = new Map<number, Array<{ index: number; shape: TopoDS_Shape }>>();
  for (let eIdx = 0; eIdx < subIndex.edges.length; eIdx += 1) {
    const edgeShape = subIndex.edges[eIdx];
    const hash = getShapeHash(edgeShape);
    let bucket = edgeBuckets.get(hash);
    if (!bucket) {
      bucket = [];
      edgeBuckets.set(hash, bucket);
    }
    bucket.push({ index: eIdx, shape: edgeShape });
  }

  const edgeToFaceIndices = new Map<number, Set<number>>();
  const faceNormals: Array<Vector3D | null> = new Array(subIndex.faces.length).fill(null);

  for (let fIdx = 0; fIdx < subIndex.faces.length; fIdx += 1) {
    const faceShape = subIndex.faces[fIdx];
    const faceFp = computeSubShapeFingerprint(
      oc,
      faceShape,
      'FACE',
      scope,
      solidShape,
      sourceFeatureId
    );
    faceNormals[fIdx] = faceFp.normalOrDirection ? normalizeVec(faceFp.normalOrDirection) : null;

    const faceScope = new OCCTScope();
    try {
      const exp = faceScope.track(
        new oc.TopExp_Explorer_2(
          faceShape,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (exp.More()) {
        const curEdge = faceScope.track(exp.Current());
        if (curEdge && !curEdge.IsNull()) {
          const bucket = edgeBuckets.get(getShapeHash(curEdge));
          if (bucket) {
            for (const entry of bucket) {
              if (isSameShape(entry.shape, curEdge)) {
                let adjSet = edgeToFaceIndices.get(entry.index);
                if (!adjSet) {
                  adjSet = new Set<number>();
                  edgeToFaceIndices.set(entry.index, adjSet);
                }
                adjSet.add(fIdx);
                break;
              }
            }
          }
        }
        exp.Next();
      }
    } finally {
      faceScope.dispose();
    }
  }

  const result = new Map<number, Vector3D[]>();
  for (const [edgeIdx, faceSet] of edgeToFaceIndices.entries()) {
    const normals: Vector3D[] = [];
    for (const fIdx of faceSet) {
      const n = faceNormals[fIdx];
      if (n) {
        normals.push(n);
      }
    }
    result.set(edgeIdx, normals);
  }
  return result;
}

/**
 * 檢查邊之鄰接面法向集合是否能與目標法向清單建立一對一配對（每個目標法向對應不同鄰接面）。
 */
function matchesAdjacentFaceNormals(
  actualNormals: readonly Vector3D[],
  requiredNormals: readonly Vector3D[],
  cosThreshold: number
): boolean {
  if (requiredNormals.length === 0) return true;
  if (actualNormals.length < requiredNormals.length) return false;

  const normalizedRequired: Vector3D[] = [];
  for (const req of requiredNormals) {
    const u = normalizeVec(req);
    if (!u) return false;
    normalizedRequired.push(u);
  }

  const used = new Array<boolean>(actualNormals.length).fill(false);

  const backtrack = (reqIdx: number): boolean => {
    if (reqIdx === normalizedRequired.length) return true;
    const target = normalizedRequired[reqIdx];
    for (let i = 0; i < actualNormals.length; i += 1) {
      if (used[i]) continue;
      if (dotVec(actualNormals[i], target) >= cosThreshold) {
        used[i] = true;
        if (backtrack(reqIdx + 1)) {
          return true;
        }
        used[i] = false;
      }
    }
    return false;
  };

  return backtrack(0);
}

function parseStandardPersistentId(
  persistentId: string
): { prefix: string; subType: SemanticSubShapeType; localIndex: number } | null {
  const match = /^(.+):(EDGE|FACE|VERTEX):(\d+)$/.exec(persistentId);
  if (!match) return null;
  const localIndex = Number(match[3]);
  if (!Number.isInteger(localIndex) || localIndex < 0) return null;
  return {
    prefix: match[1],
    subType: match[2] as SemanticSubShapeType,
    localIndex,
  };
}

function resolvePersistentIdSelector(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  sourceFeatureId: string,
  selector: PersistentIdTopoSelector,
  subIndex: SubShapeIndex,
  scope: OCCTScope,
  options?: ResolveSemanticSelectorOptions
): SemanticResolveOutcome {
  const knownMatch = options?.knownRefs?.find(
    (ref) => ref.persistentId === selector.persistentId && ref.subType === selector.subType
  );

  if (knownMatch) {
    const diag = resolveSubShapeRefDetailed(oc, solidShape, knownMatch, scope);
    const candidates: SemanticResolveCandidate[] = diag.candidates.map((cand) => ({
      localIndex: cand.index,
      subType: selector.subType,
      sourceFeatureId: knownMatch.sourceFeatureId,
      score: cand.score,
      lengthOrArea: cand.areaOrLength,
      centroid: roundPoint(cand.centroid),
      matchReasons: [cand.reason ?? `TNP score ${cand.score.toFixed(4)}`],
    }));

    if (diag.status === 'MATCHED' && diag.result) {
      const updatedRef: TopoSubShapeRef = {
        ...diag.result.updatedRef,
        status: 'MATCHED',
      };
      const matchedCandidate = makeCandidateFromFingerprint(
        diag.result.resolvedIndex,
        selector.subType,
        updatedRef.fingerprint,
        updatedRef.sourceFeatureId,
        ['Matched via knownRefs + resolveSubShapeRefDetailed'],
        {
          persistentId: updatedRef.persistentId,
          score: diag.result.matchScore,
        }
      );
      return {
        ok: true,
        status: 'MATCHED',
        selector,
        resolved: [matchedCandidate],
        matchedRefs: [updatedRef],
        candidates,
      };
    }

    if (diag.status === 'AMBIGUOUS') {
      return {
        ok: false,
        status: 'AMBIGUOUS',
        selector,
        resolved: [],
        candidates,
        errorCode: 'TOPO_REF_AMBIGUOUS',
        message: `Ambiguous persistentId "${selector.persistentId}": ${diag.reason}`,
      };
    }

    return {
      ok: false,
      status: 'MISSING',
      selector,
      resolved: [],
      candidates,
      errorCode: 'TOPO_REF_MISSING',
      message: `Missing persistentId "${selector.persistentId}": ${diag.reason}`,
    };
  }

  // 未在 knownRefs 命中時，支援標準格式 `${sourceFeatureId}:${subType}:${localIndex}`
  const parsed = parseStandardPersistentId(selector.persistentId);
  const expectedPrefixes = new Set<string>([sourceFeatureId]);
  if (options?.persistentIdPrefix) {
    expectedPrefixes.add(options.persistentIdPrefix);
  }
  const count = getSubShapeCount(subIndex, selector.subType);

  if (
    parsed &&
    parsed.subType === selector.subType &&
    expectedPrefixes.has(parsed.prefix) &&
    parsed.localIndex >= 0 &&
    parsed.localIndex < count
  ) {
    const builtRef = createTopoSubShapeRef(
      oc,
      solidShape,
      selector.subType,
      parsed.localIndex,
      parsed.prefix,
      `${parsed.prefix}:${parsed.subType}`,
      scope,
      { status: 'MATCHED' }
    );
    const matchedCandidate = makeCandidateFromFingerprint(
      parsed.localIndex,
      selector.subType,
      builtRef.fingerprint,
      builtRef.sourceFeatureId,
      ['Matched via standard persistentId format'],
      { persistentId: builtRef.persistentId, score: 0 }
    );
    return {
      ok: true,
      status: 'MATCHED',
      selector,
      resolved: [matchedCandidate],
      matchedRefs: [builtRef],
    };
  }

  return {
    ok: false,
    status: 'MISSING',
    selector,
    resolved: [],
    errorCode: 'TOPO_REF_MISSING',
    message: `Persistent reference "${selector.persistentId}" (${selector.subType}) was not found in knownRefs and does not match an in-bounds "${sourceFeatureId}:${selector.subType}:<index>" ID.`,
  };
}

function resolveLocalIndexSelector(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  sourceFeatureId: string,
  selector: LocalIndexTopoSelector,
  subIndex: SubShapeIndex,
  scope: OCCTScope,
  options?: ResolveSemanticSelectorOptions
): SemanticResolveOutcome {
  const count = getSubShapeCount(subIndex, selector.subType);
  if (!Number.isInteger(selector.localIndex) || selector.localIndex < 0 || selector.localIndex >= count) {
    return {
      ok: false,
      status: 'MISSING',
      selector,
      resolved: [],
      errorCode: 'TOPO_REF_MISSING',
      message: `Local index ${selector.localIndex} is out of bounds for ${selector.subType} (count: ${count}).`,
    };
  }

  const effectiveFeatureId = selector.sourceFeatureId ?? sourceFeatureId;
  const prefix = defaultPersistentIdPrefix(
    effectiveFeatureId,
    selector.subType,
    options?.persistentIdPrefix
  );
  const ref = createTopoSubShapeRef(
    oc,
    solidShape,
    selector.subType,
    selector.localIndex,
    effectiveFeatureId,
    prefix,
    scope,
    { status: 'MATCHED' }
  );

  const candidate = makeCandidateFromFingerprint(
    selector.localIndex,
    selector.subType,
    ref.fingerprint,
    effectiveFeatureId,
    ['Matched by LOCAL_INDEX'],
    { persistentId: ref.persistentId, score: 0 }
  );

  return {
    ok: true,
    status: 'MATCHED',
    selector,
    resolved: [candidate],
    matchedRefs: [ref],
  };
}

function resolveGeometryQuerySelector(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  sourceFeatureId: string,
  selector: GeometryQueryTopoSelector,
  subIndex: SubShapeIndex,
  scope: OCCTScope,
  options?: ResolveSemanticSelectorOptions
): SemanticResolveOutcome {
  const { subType, query } = selector;
  const count = getSubShapeCount(subIndex, subType);
  if (count === 0) {
    return {
      ok: false,
      status: 'MISSING',
      selector,
      resolved: [],
      errorCode: 'TOPO_REF_MISSING',
      message: `Target solid contains no ${subType} sub-shapes.`,
    };
  }

  const dirTolDeg = query.directionToleranceDeg ?? DEFAULT_ANGLE_TOL_DEG;
  const dirCosThreshold = Math.cos((dirTolDeg * Math.PI) / 180);
  const reqDirection = query.direction ? normalizeVec(query.direction) : null;

  const normTolDeg = query.normalToleranceDeg ?? DEFAULT_ANGLE_TOL_DEG;
  const normCosThreshold = Math.cos((normTolDeg * Math.PI) / 180);
  const reqNormal = query.normal ? normalizeVec(query.normal) : null;

  const needAdjacentFaceNormals =
    subType === 'EDGE' &&
    query.adjacentFaceNormals !== undefined &&
    query.adjacentFaceNormals.length > 0;
  const adjFaceNormalsMap = needAdjacentFaceNormals
    ? buildEdgeAdjacentFaceNormalsMap(oc, solidShape, subIndex, sourceFeatureId, scope)
    : null;

  const matched: SemanticResolveCandidate[] = [];

  for (let idx = 0; idx < count; idx += 1) {
    const subShape = getSubShape(oc, subIndex, subType, idx);
    const fp = computeSubShapeFingerprint(oc, subShape, subType, scope, solidShape, sourceFeatureId);
    const reasons: string[] = [];

    if (query.curveType !== undefined) {
      if (fp.curveType !== query.curveType) continue;
      reasons.push(`curveType=${fp.curveType}`);
    }

    if (query.surfaceType !== undefined) {
      if (fp.surfaceType !== query.surfaceType) continue;
      reasons.push(`surfaceType=${fp.surfaceType}`);
    }

    if (query.lengthRange !== undefined) {
      if (subType !== 'EDGE' || !inNumberRange(fp.areaOrLength, query.lengthRange)) continue;
      reasons.push(`length=${fp.areaOrLength.toFixed(4)}`);
    }

    if (query.areaRange !== undefined) {
      if (subType !== 'FACE' || !inNumberRange(fp.areaOrLength, query.areaRange)) continue;
      reasons.push(`area=${fp.areaOrLength.toFixed(4)}`);
    }

    if (query.centroidBounds !== undefined) {
      if (!inCentroidBounds(fp.centroid, query.centroidBounds)) continue;
      reasons.push('centroidBounds');
    }

    if (reqDirection) {
      const actualDir = fp.normalOrDirection ? normalizeVec(fp.normalOrDirection) : null;
      if (!actualDir) continue;
      // 邊線切向量方向正負號可能隨參數化而異，故採軸向無號夾角比對
      const alignment = Math.abs(dotVec(actualDir, reqDirection));
      if (alignment < dirCosThreshold) continue;
      reasons.push(`direction(|dot|=${alignment.toFixed(4)})`);
    }

    if (reqNormal) {
      const actualNorm = fp.normalOrDirection ? normalizeVec(fp.normalOrDirection) : null;
      if (!actualNorm) continue;
      const alignment = dotVec(actualNorm, reqNormal);
      if (alignment < normCosThreshold) continue;
      reasons.push(`normal(dot=${alignment.toFixed(4)})`);
    }

    if (needAdjacentFaceNormals && adjFaceNormalsMap && query.adjacentFaceNormals) {
      const actualNormals = adjFaceNormalsMap.get(idx) ?? [];
      if (!matchesAdjacentFaceNormals(actualNormals, query.adjacentFaceNormals, normCosThreshold)) {
        continue;
      }
      reasons.push(`adjacentFaceNormals(${query.adjacentFaceNormals.length})`);
    }

    let distanceToPoint: number | undefined;
    if (query.nearestPoint !== undefined) {
      distanceToPoint = distVec(fp.centroid, query.nearestPoint.point);
      if (
        query.nearestPoint.maxDistance !== undefined &&
        distanceToPoint > query.nearestPoint.maxDistance
      ) {
        continue;
      }
      reasons.push(`distance=${distanceToPoint.toFixed(4)}`);
    }

    if (reasons.length === 0) {
      reasons.push('unfilteredMatch');
    }

    matched.push(
      makeCandidateFromFingerprint(idx, subType, fp, sourceFeatureId, reasons, {
        score: distanceToPoint ?? 0,
        ...(distanceToPoint !== undefined ? { distanceToPoint } : {}),
      })
    );
  }

  if (query.nearestPoint !== undefined) {
    matched.sort((a, b) => {
      const da = a.distanceToPoint ?? Number.POSITIVE_INFINITY;
      const db = b.distanceToPoint ?? Number.POSITIVE_INFINITY;
      if (da !== db) return da - db;
      return a.localIndex - b.localIndex;
    });
  }

  if (matched.length === 0) {
    return {
      ok: false,
      status: 'MISSING',
      selector,
      resolved: [],
      candidates: [],
      errorCode: 'TOPO_REF_MISSING',
      message: `No ${subType} sub-shape matched GEOMETRY_QUERY criteria.`,
    };
  }

  const cardinality = selector.cardinality ?? 'SINGLE';
  let finalMatched = matched;

  if (selector.expectedCount !== undefined && matched.length !== selector.expectedCount) {
    if (matched.length > selector.expectedCount) {
      return {
        ok: false,
        status: 'AMBIGUOUS',
        selector,
        resolved: [],
        candidates: matched,
        errorCode: 'TOPO_REF_AMBIGUOUS',
        message: `Expected ${selector.expectedCount} ${subType} match(es), but found ${matched.length}.`,
      };
    }
    return {
      ok: false,
      status: 'MISSING',
      selector,
      resolved: [],
      candidates: matched,
      errorCode: 'TOPO_REF_MISSING',
      message: `Expected ${selector.expectedCount} ${subType} match(es), but found only ${matched.length}.`,
    };
  }

  if (cardinality === 'SINGLE' && matched.length > 1) {
    const canDisambiguateByNearest =
      query.nearestPoint !== undefined &&
      matched[0].distanceToPoint !== undefined &&
      matched[1].distanceToPoint !== undefined &&
      matched[1].distanceToPoint - matched[0].distanceToPoint > NEAREST_TIE_BREAK_EPS_MM;

    if (canDisambiguateByNearest) {
      finalMatched = [matched[0]];
    } else {
      return {
        ok: false,
        status: 'AMBIGUOUS',
        selector,
        resolved: [],
        candidates: matched,
        errorCode: 'TOPO_REF_AMBIGUOUS',
        message: `SINGLE cardinality query matched ${matched.length} ${subType} sub-shapes; refine query or specify cardinality.`,
      };
    }
  }

  const prefix = defaultPersistentIdPrefix(
    sourceFeatureId,
    subType,
    options?.persistentIdPrefix
  );

  const matchedRefs: TopoSubShapeRef[] = finalMatched.map((cand) => {
    const ref = createTopoSubShapeRef(
      oc,
      solidShape,
      subType,
      cand.localIndex,
      sourceFeatureId,
      prefix,
      scope,
      { status: 'MATCHED' }
    );
    cand.persistentId = ref.persistentId;
    return ref;
  });

  return {
    ok: true,
    status: 'MATCHED',
    selector,
    resolved: finalMatched,
    matchedRefs,
    ...(matched.length !== finalMatched.length ? { candidates: matched } : {}),
  };
}

/**
 * 解析單一語意選取器為標準 TopoSubShapeRef 結果。
 */
export function resolveSemanticSelector(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  sourceFeatureId: string,
  selector: SemanticTopoSelector,
  options?: ResolveSemanticSelectorOptions
): SemanticResolveOutcome {
  if (!solidShape || solidShape.IsNull()) {
    return {
      ok: false,
      status: 'MISSING',
      selector,
      resolved: [],
      errorCode: 'TOPO_REF_MISSING',
      message: 'Target solid shape is null or empty.',
    };
  }

  const localScope = new OCCTScope();
  try {
    const subIndex = buildSubShapeIndex(oc, solidShape, localScope);

    if (selector.kind === 'PERSISTENT_ID') {
      return resolvePersistentIdSelector(
        oc,
        solidShape,
        sourceFeatureId,
        selector,
        subIndex,
        localScope,
        options
      );
    }

    if (selector.kind === 'LOCAL_INDEX') {
      return resolveLocalIndexSelector(
        oc,
        solidShape,
        sourceFeatureId,
        selector,
        subIndex,
        localScope,
        options
      );
    }

    return resolveGeometryQuerySelector(
      oc,
      solidShape,
      sourceFeatureId,
      selector,
      subIndex,
      localScope,
      options
    );
  } finally {
    localScope.dispose();
  }
}

/**
 * 批次解析多個語意選取器，並依 `(subType, localIndex)` 去重輸出標準 TopoSubShapeRef[]。
 */
export function resolveSemanticSelectors(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  sourceFeatureId: string,
  selectors: readonly SemanticTopoSelector[],
  options?: { knownRefs?: readonly TopoSubShapeRef[] }
): ResolveSemanticSelectorsResult {
  const outcomes: SemanticResolveOutcome[] = [];
  const refs: TopoSubShapeRef[] = [];
  const seenKeys = new Set<string>();

  let firstErrorCode: 'TOPO_REF_MISSING' | 'TOPO_REF_AMBIGUOUS' | undefined;
  let firstErrorMessage: string | undefined;

  for (const selector of selectors) {
    const outcome = resolveSemanticSelector(oc, solidShape, sourceFeatureId, selector, {
      knownRefs: options?.knownRefs,
    });
    outcomes.push(outcome);

    if (!outcome.ok) {
      if (firstErrorCode === undefined) {
        firstErrorCode = outcome.errorCode ?? 'TOPO_REF_MISSING';
        firstErrorMessage = outcome.message;
      }
      continue;
    }

    if (outcome.matchedRefs) {
      for (const ref of outcome.matchedRefs) {
        const key = `${ref.subType}:${ref.localIndex}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          refs.push(ref);
        }
      }
    }
  }

  if (firstErrorCode !== undefined) {
    return {
      ok: false,
      refs,
      outcomes,
      errorCode: firstErrorCode,
      errorMessage: firstErrorMessage,
    };
  }

  return {
    ok: true,
    refs,
    outcomes,
  };
}
