/**
 * 拓撲命名保護模糊匹配尋回與嚴格守衛
 * File: FreeWebCad/src/workers/cad/tnpFingerprintResolver.ts
 */

import type { Vector3D } from '../../types/math';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type { TopoFingerprint, TopoSubShapeRef } from '../../types/tnp';
import { OCCTScope } from './OCCTScope';
import { buildSubShapeIndex, getSubShape, type SubShapeIndex } from './operations/tesselate';
import {
  EvolutionHistorySession,
  type TopoEvolutionRelationKind,
  getActiveEvolutionHistorySession,
  resolveEvolutionCandidateIndices,
} from './tnpEvolutionHistory';
import {
  type TNPResolutionStatus,
  areSurfaceTypesCompatible,
  areCurveTypesCompatible,
  getFingerprintFromRef,
  computeSubShapeFingerprint,
  toSubShapeKind,
} from './tnpFingerprintExtractor';

export const MAX_TNP_MATCH_SCORE = 1.25;
export const TNP_AMBIGUITY_MARGIN = 0.15;

const HASH_UPPER_BOUND = 0x3fffffff;
const SCORE_EPS = 1e-9;
const SPLIT_PARAM_CUT_EPS = 1e-3;
const SPLIT_POINT_TIE_EPS = 1e-3;
const PICK_SEPARATION_MIN_MM = 0.25;
const PICK_SEPARATION_CHAR_RATIO = 0.05;
const PARAM_SEPARATION_MIN = 0.05;
const SUPPORT_SEPARATION_MIN = 0.35;
const SPLIT_SUPPORT_TIE_BREAK_MIN = 0.2;
const EDGE_CURVE_SAMPLE_COUNT = 24;
const EDGE_REFINE_ITERATIONS = 20;

export type TnpDetailedStatus = 'MATCHED' | 'AMBIGUOUS' | 'MISSING' | 'DELETED';

export interface ResolveSubShapeCandidate {
  index: number;
  score: number;
  centroid: Vector3D;
  areaOrLength: number;
  pickDistance?: number;
  paramDistance?: number;
  supportOverlap?: number;
  tieKey: string;
  solidKey?: string;
  reason?: string;
}

export interface ResolveSubShapeOptions {
  /** 當前各子圖元索引對應之 solidKey 映射，用於 sourceSolidKey 限縮 */
  solidKeyBySubShapeIndex?: ReadonlyMap<number, string>;
  /** 當前各 solidKey 對應之子圖元索引集合映射 */
  solidKeyMap?: ReadonlyMap<string, ReadonlySet<number>>;
  /** 明確要求區分獨立父面/邊（MERGE 多對一衝突防護） */
  requireDistinctParents?: boolean;
  /** 額外要求保留之獨立支撐面清單 */
  requiredSupportFaceIds?: readonly string[];
  /** 自訂演化歷史會話 */
  evolutionSession?: EvolutionHistorySession;
}

export interface ResolveSubShapeResult {
  resolvedIndex: number;
  resolvedIndices?: number[];
  resolvedShape: TopoDS_Shape;
  resolvedShapes?: TopoDS_Shape[];
  matchScore: number;
  updatedRef: TopoSubShapeRef;
  status?: TNPResolutionStatus;
}

export interface ResolveSubShapeDiagnostics {
  status: TnpDetailedStatus;
  result: ResolveSubShapeResult | null;
  candidates: ResolveSubShapeCandidate[];
  reason: string;
}

interface InternalScoredCandidate extends ResolveSubShapeCandidate {
  shape: TopoDS_Shape;
  fp: TopoFingerprint;
  centroidDist: number;
  sizeDiff: number;
  normalDiff: number;
  touchesCutPoint?: boolean;
}

interface SolidRestriction {
  restricted: boolean;
  allowed: ReadonlySet<number> | null;
  keyByIndex: ReadonlyMap<number, string>;
  missingSolidKey: boolean;
}

interface EdgeCurveMetrics {
  isLine: boolean;
  isCircle: boolean;
  start: Vector3D;
  end: Vector3D;
  samples: Vector3D[];
  u1: number;
  u2: number;
}

interface SupportTokens {
  exact: Set<string>;
  normals: Vector3D[];
  areas: number[];
  faceNormalAreas: Array<{ normal: Vector3D; area: number }>;
  curvedAreas: number[];
  dirs: Vector3D[];
  lengths: number[];
  types: Set<string>;
  featurePrefixes: Set<string>;
}

const DUAL_SEMANTIC_REGEX =
  /(?:^|[:_\-\s])(pair|dual|both|symmetric|symmetry|twin|two[_-]?face|midplane|bisect|support[_-]?(?:a|b|1|2)|left[_-]?right)(?:$|[:_\-\s])|雙面|對稱|兩支撐|雙支撐|成對/i;

function roundStable(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function safeHash(shape: TopoDS_Shape): number {
  if (typeof shape.HashCode !== 'function') return 0;
  try {
    return shape.HashCode(HASH_UPPER_BOUND);
  } catch {
    return 0;
  }
}

function isSameShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  try {
    return typeof a.IsSame === 'function' ? a.IsSame(b) : a === b;
  } catch {
    return false;
  }
}

function normalizeVector(v?: Vector3D): Vector3D | undefined {
  if (!v) return undefined;
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len <= 1e-9) return undefined;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function canonicalizeUndirectedNormal(v?: Vector3D): Vector3D | undefined {
  const n = normalizeVector(v);
  if (!n) return undefined;
  const eps = 1e-6;
  if (n.x < -eps || (Math.abs(n.x) <= eps && n.y < -eps) || (Math.abs(n.x) <= eps && Math.abs(n.y) <= eps && n.z < -eps)) {
    return { x: -n.x, y: -n.y, z: -n.z };
  }
  return n;
}

function computeStableGeometricTieKey(
  subType: TopoSubShapeRef['subType'],
  fp: TopoFingerprint,
  solidKey?: string
): string {
  const geomType = fp.surfaceType ?? fp.curveType ?? 'NONE';
  const areaOrLen = roundStable(fp.areaOrLength, 4);
  const cx = roundStable(fp.centroid.x, 4);
  const cy = roundStable(fp.centroid.y, 4);
  const cz = roundStable(fp.centroid.z, 4);
  const dir =
    subType === 'FACE'
      ? normalizeVector(fp.normalOrDirection)
      : canonicalizeUndirectedNormal(fp.normalOrDirection);
  const dirKey = dir
    ? `${roundStable(dir.x, 4)},${roundStable(dir.y, 4)},${roundStable(dir.z, 4)}`
    : 'NONE';
  return `${subType}|${solidKey ?? ''}|${geomType}|a:${areaOrLen}|c:${cx},${cy},${cz}|n:${dirKey}`;
}

function compareCandidatesOrderIndependent(
  a: Pick<ResolveSubShapeCandidate, 'score' | 'tieKey' | 'index'>,
  b: Pick<ResolveSubShapeCandidate, 'score' | 'tieKey' | 'index'>
): number {
  const scoreDiff = a.score - b.score;
  if (Math.abs(scoreDiff) > SCORE_EPS) {
    return scoreDiff;
  }
  if (a.tieKey < b.tieKey) return -1;
  if (a.tieKey > b.tieKey) return 1;
  return a.index - b.index;
}

function toPublicCandidate(c: InternalScoredCandidate): ResolveSubShapeCandidate {
  return {
    index: c.index,
    score: c.score,
    centroid: { x: c.centroid.x, y: c.centroid.y, z: c.centroid.z },
    areaOrLength: c.areaOrLength,
    ...(c.pickDistance !== undefined ? { pickDistance: c.pickDistance } : {}),
    ...(c.paramDistance !== undefined ? { paramDistance: c.paramDistance } : {}),
    ...(c.supportOverlap !== undefined ? { supportOverlap: c.supportOverlap } : {}),
    tieKey: c.tieKey,
    ...(c.solidKey !== undefined ? { solidKey: c.solidKey } : {}),
    ...(c.reason !== undefined ? { reason: c.reason } : {}),
  };
}

function safeSetRefStatus(ref: TopoSubShapeRef, status: TNPResolutionStatus): void {
  if (!Object.isFrozen(ref)) {
    (ref as { status?: TNPResolutionStatus }).status = status;
  }
}

function safeUpdateMatchedRef(
  ref: TopoSubShapeRef,
  resolvedIndex: number,
  fp?: TopoFingerprint
): TopoSubShapeRef {
  if (!Object.isFrozen(ref)) {
    ref.localIndex = resolvedIndex;
    if (fp) {
      ref.fingerprint = fp;
      (ref as { persistentFingerprint?: TopoFingerprint }).persistentFingerprint = fp;
    }
    (ref as { status?: TNPResolutionStatus }).status = 'MATCHED';
    return ref;
  }
  return {
    ...ref,
    localIndex: resolvedIndex,
    ...(fp ? { fingerprint: fp } : {}),
    status: 'MATCHED',
  };
}

import { createProgressRange, getOcctEnumToken, OcctEnumToken } from './occtCompat';

function getEnumNumeric(
  enumObj: Record<string, unknown> | undefined,
  key: string
): OcctEnumToken | undefined {
  return enumObj ? getOcctEnumToken(enumObj[key]) : undefined;
}

function buildKeyByIndexFromMap(
  solidKeyMap: ReadonlyMap<string, ReadonlySet<number>>
): Map<number, string> {
  const out = new Map<number, string>();
  for (const [key, indices] of solidKeyMap.entries()) {
    for (const idx of indices) {
      if (!out.has(idx)) {
        out.set(idx, key);
      }
    }
  }
  return out;
}

function parseSolidIndexFromKey(solidKey: string): number | null {
  const m1 = /^solid#(\d+)$/.exec(solidKey);
  if (m1) return Number.parseInt(m1[1], 10);
  const m2 = /:solid:(\d+)$/.exec(solidKey);
  if (m2) return Number.parseInt(m2[1], 10);
  return null;
}

function collectSubShapesBelongingToSolid(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  subList: readonly TopoDS_Shape[],
  shapeEnum: number,
  scope: OCCTScope
): Set<number> {
  const buckets = new Map<number, Array<{ idx: number; shape: TopoDS_Shape }>>();
  for (let i = 0; i < subList.length; i++) {
    const s = subList[i];
    const h = safeHash(s);
    const list = buckets.get(h);
    if (list) {
      list.push({ idx: i, shape: s });
    } else {
      buckets.set(h, [{ idx: i, shape: s }]);
    }
  }

  const matched = new Set<number>();
  const exp = scope.track(
    new oc.TopExp_Explorer_2(solidShape, shapeEnum, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    const h = safeHash(cur);
    const bucket = buckets.get(h);
    if (bucket) {
      for (const item of bucket) {
        if (isSameShape(item.shape, cur)) {
          matched.add(item.idx);
          break;
        }
      }
    }
    exp.Next();
  }
  return matched;
}

function resolveSolidRestriction(
  oc: OpenCascadeInstance,
  currentSolid: TopoDS_Shape,
  subIndex: SubShapeIndex,
  ref: TopoSubShapeRef,
  scope: OCCTScope,
  options?: ResolveSubShapeOptions
): SolidRestriction {
  const emptyKeyMap = new Map<number, string>();
  const targetSolidKey = ref.sourceSolidKey;
  if (!targetSolidKey) {
    if (options?.solidKeyBySubShapeIndex) {
      return {
        restricted: false,
        allowed: null,
        keyByIndex: options.solidKeyBySubShapeIndex,
        missingSolidKey: false,
      };
    }
    if (options?.solidKeyMap) {
      return {
        restricted: false,
        allowed: null,
        keyByIndex: buildKeyByIndexFromMap(options.solidKeyMap),
        missingSolidKey: false,
      };
    }
    return { restricted: false, allowed: null, keyByIndex: emptyKeyMap, missingSolidKey: false };
  }

  if (options?.solidKeyMap) {
    const keyByIndex = buildKeyByIndexFromMap(options.solidKeyMap);
    const directSet = options.solidKeyMap.get(targetSolidKey);
    if (directSet) {
      return {
        restricted: true,
        allowed: new Set<number>(directSet),
        keyByIndex,
        missingSolidKey: directSet.size === 0,
      };
    }
    if (options.solidKeyMap.size > 1) {
      return {
        restricted: true,
        allowed: new Set<number>(),
        keyByIndex,
        missingSolidKey: true,
      };
    }
    return { restricted: false, allowed: null, keyByIndex, missingSolidKey: false };
  }

  if (options?.solidKeyBySubShapeIndex) {
    const keyByIndex = options.solidKeyBySubShapeIndex;
    const allowed = new Set<number>();
    const distinctKeys = new Set<string>();
    for (const [idx, key] of keyByIndex.entries()) {
      distinctKeys.add(key);
      if (key === targetSolidKey) {
        allowed.add(idx);
      }
    }
    if (allowed.size > 0) {
      return {
        restricted: true,
        allowed,
        keyByIndex,
        missingSolidKey: false,
      };
    }
    if (distinctKeys.size > 1) {
      return {
        restricted: true,
        allowed,
        keyByIndex,
        missingSolidKey: true,
      };
    }
    return { restricted: false, allowed: null, keyByIndex, missingSolidKey: false };
  }

  // 未顯式提供實體映射時，自動從多實體 Compound 依 TopAbs_SOLID 建立映射
  const rawSolids: TopoDS_Shape[] = [];
  try {
    const solidExp = scope.track(
      new oc.TopExp_Explorer_2(
        currentSolid,
        oc.TopAbs_ShapeEnum.TopAbs_SOLID,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (solidExp.More()) {
      const cur = scope.track(solidExp.Current());
      if (!rawSolids.some((s) => isSameShape(s, cur))) {
        rawSolids.push(cur);
      }
      solidExp.Next();
    }
  } catch {
    return { restricted: false, allowed: null, keyByIndex: emptyKeyMap, missingSolidKey: false };
  }

  if (rawSolids.length <= 1) {
    return { restricted: false, allowed: null, keyByIndex: emptyKeyMap, missingSolidKey: false };
  }

  const parsedIdx = parseSolidIndexFromKey(targetSolidKey);
  if (parsedIdx === null) {
    return { restricted: false, allowed: null, keyByIndex: emptyKeyMap, missingSolidKey: false };
  }
  if (parsedIdx < 0 || parsedIdx >= rawSolids.length) {
    return {
      restricted: true,
      allowed: new Set<number>(),
      keyByIndex: emptyKeyMap,
      missingSolidKey: true,
    };
  }

  const subList =
    ref.subType === 'FACE'
      ? subIndex.faces
      : ref.subType === 'EDGE'
      ? subIndex.edges
      : subIndex.vertices;
  const shapeEnum =
    ref.subType === 'FACE'
      ? oc.TopAbs_ShapeEnum.TopAbs_FACE
      : ref.subType === 'EDGE'
      ? oc.TopAbs_ShapeEnum.TopAbs_EDGE
      : oc.TopAbs_ShapeEnum.TopAbs_VERTEX;

  const keyByIndex = new Map<number, string>();
  let allowed = new Set<number>();
  for (let sIdx = 0; sIdx < rawSolids.length; sIdx++) {
    const members = collectSubShapesBelongingToSolid(
      oc,
      rawSolids[sIdx],
      subList,
      shapeEnum as unknown as number,
      scope
    );
    const key = `solid#${sIdx}`;
    for (const mIdx of members) {
      if (!keyByIndex.has(mIdx)) {
        keyByIndex.set(mIdx, key);
      }
    }
    if (sIdx === parsedIdx) {
      allowed = members;
    }
  }

  return {
    restricted: true,
    allowed,
    keyByIndex,
    missingSolidKey: allowed.size === 0,
  };
}

function parseSupportTokens(labels: readonly string[]): SupportTokens {
  const exact = new Set<string>();
  const normals: Vector3D[] = [];
  const areas: number[] = [];
  const faceNormalAreas: Array<{ normal: Vector3D; area: number }> = [];
  const curvedAreas: number[] = [];
  const dirs: Vector3D[] = [];
  const lengths: number[] = [];
  const types = new Set<string>();
  const featurePrefixes = new Set<string>();

  for (const raw of labels) {
    const label = raw.trim();
    if (!label) continue;
    exact.add(label);

    const featMatch = /^([^:|]+):(?:Face|Edge|Vertex|LateralFace|CapFace):/i.exec(label);
    if (featMatch) {
      featurePrefixes.add(featMatch[1]);
    }

    let parsedNormal: Vector3D | undefined;
    const nMatch = /n\(\s*([+-]?\d*\.?\d+)\s*,\s*([+-]?\d*\.?\d+)\s*,\s*([+-]?\d*\.?\d+)\s*\)/.exec(label);
    if (nMatch) {
      const n = normalizeVector({
        x: Number.parseFloat(nMatch[1]),
        y: Number.parseFloat(nMatch[2]),
        z: Number.parseFloat(nMatch[3]),
      });
      if (n) {
        normals.push(n);
        parsedNormal = n;
      }
    }

    const dMatch = /dir\(\s*([+-]?\d*\.?\d+)\s*,\s*([+-]?\d*\.?\d+)\s*,\s*([+-]?\d*\.?\d+)\s*\)/.exec(label);
    if (dMatch) {
      const d = normalizeVector({
        x: Number.parseFloat(dMatch[1]),
        y: Number.parseFloat(dMatch[2]),
        z: Number.parseFloat(dMatch[3]),
      });
      if (d) dirs.push(d);
    }

    const aMatch = /a\(\s*([+-]?\d*\.?\d+)\s*\)/.exec(label);
    if (aMatch) {
      const a = Number.parseFloat(aMatch[1]);
      if (Number.isFinite(a)) {
        areas.push(a);
        if (parsedNormal) {
          faceNormalAreas.push({ normal: parsedNormal, area: a });
        } else {
          curvedAreas.push(a);
        }
      }
    }

    const lMatch = /len\(\s*([+-]?\d*\.?\d+)\s*\)/.exec(label);
    if (lMatch) {
      const l = Number.parseFloat(lMatch[1]);
      if (Number.isFinite(l)) lengths.push(l);
    }

    const tMatch = /type\(\s*([A-Za-z0-9_]+)\s*\)/.exec(label);
    if (tMatch) {
      types.add(tMatch[1].toUpperCase());
    }
  }

  return { exact, normals, areas, faceNormalAreas, curvedAreas, dirs, lengths, types, featurePrefixes };
}

function isSupportSurfaceTypeCompatible(a: string, b: string): boolean {
  return a === b || (a === 'CURVED' && b !== 'PLANE') || (b === 'CURVED' && a !== 'PLANE');
}

function collectRefSupportLabels(
  ref: TopoSubShapeRef,
  targetFp: TopoFingerprint | undefined,
  options?: ResolveSubShapeOptions
): string[] {
  const seen = new Set<string>();
  const addAll = (labels: readonly string[] | undefined): void => {
    if (!labels) return;
    for (const raw of labels) {
      if (!seen.has(raw)) {
        seen.add(raw);
      }
    }
  };
  addAll(options?.requiredSupportFaceIds);
  addAll(ref.adjacentSupportFaces);
  addAll(targetFp?.adjacentSupportFaces);
  addAll(targetFp?.adjacentSubShapeHashes);
  addAll(ref.incidentEdgeHints);
  addAll(targetFp?.incidentEdgeHints);
  return Array.from(seen);
}

function collectCandidateSupportLabels(fp: TopoFingerprint): string[] {
  const seen = new Set<string>();
  const addAll = (labels: readonly string[] | undefined): void => {
    if (!labels) return;
    for (const raw of labels) {
      if (!seen.has(raw)) {
        seen.add(raw);
      }
    }
  };
  addAll(fp.adjacentSupportFaces);
  addAll(fp.adjacentSubShapeHashes);
  addAll(fp.incidentEdgeHints);
  return Array.from(seen);
}

function isGeometricSummaryLabel(label: string): boolean {
  return /\|(?:n|a|type|len|dir)\(/.test(label) || /^(?:V|T0|T1|E):/.test(label);
}

function computeSupportOverlap(
  refLabels: readonly string[],
  candLabels: readonly string[]
): { overlap: number; hasRefInfo: boolean; hasCandInfo: boolean; hasGeometricFaceMatch: boolean } {
  if (refLabels.length === 0) {
    return {
      overlap: 0,
      hasRefInfo: false,
      hasCandInfo: candLabels.length > 0,
      hasGeometricFaceMatch: false,
    };
  }
  const refTokens = parseSupportTokens(refLabels);
  const refHasGeometricFaces =
    refTokens.faceNormalAreas.length > 0 || refTokens.curvedAreas.length > 0;
  if (candLabels.length === 0) {
    return {
      overlap: 0,
      hasRefInfo: true,
      hasCandInfo: false,
      hasGeometricFaceMatch: refHasGeometricFaces,
    };
  }

  const candTokens = parseSupportTokens(candLabels);
  const candHasGeometricFaces =
    candTokens.faceNormalAreas.length > 0 ||
    candTokens.curvedAreas.length > 0 ||
    candTokens.normals.length > 0 ||
    candTokens.types.size > 0;

  let checks = 0;
  let scoreSum = 0;

  if (refTokens.faceNormalAreas.length > 0 && candHasGeometricFaces) {
    checks += 1;
    if (candTokens.faceNormalAreas.length > 0) {
      const pairs: Array<{ ri: number; ci: number; sim: number }> = [];
      for (let ri = 0; ri < refTokens.faceNormalAreas.length; ri++) {
        const rfa = refTokens.faceNormalAreas[ri];
        for (let ci = 0; ci < candTokens.faceNormalAreas.length; ci++) {
          const cfa = candTokens.faceNormalAreas[ci];
          const dot =
            rfa.normal.x * cfa.normal.x +
            rfa.normal.y * cfa.normal.y +
            rfa.normal.z * cfa.normal.z;
          if (dot <= 0.96) continue;
          const relAreaDiff = Math.min(
            1,
            Math.abs(rfa.area - cfa.area) / Math.max(rfa.area, cfa.area, 1)
          );
          const sim = 1 - relAreaDiff * relAreaDiff;
          pairs.push({ ri, ci, sim });
        }
      }
      pairs.sort((a, b) => b.sim - a.sim);
      const usedRef = new Set<number>();
      const usedCand = new Set<number>();
      let simSum = 0;
      for (const pair of pairs) {
        if (usedRef.has(pair.ri) || usedCand.has(pair.ci)) continue;
        usedRef.add(pair.ri);
        usedCand.add(pair.ci);
        simSum += pair.sim;
      }
      scoreSum += simSum / Math.max(refTokens.faceNormalAreas.length, candTokens.faceNormalAreas.length);
    }
  } else if (refTokens.normals.length > 0 && candTokens.normals.length > 0) {
    checks += 1;
    let hits = 0;
    for (const rn of refTokens.normals) {
      if (candTokens.normals.some((cn) => rn.x * cn.x + rn.y * cn.y + rn.z * cn.z > 0.96)) {
        hits += 1;
      }
    }
    scoreSum += hits / refTokens.normals.length;
  }

  if (refTokens.curvedAreas.length > 0 && candHasGeometricFaces) {
    checks += 1;
    if (candTokens.curvedAreas.length > 0) {
      const pairs: Array<{ ri: number; ci: number; sim: number }> = [];
      for (let ri = 0; ri < refTokens.curvedAreas.length; ri++) {
        const ra = refTokens.curvedAreas[ri];
        for (let ci = 0; ci < candTokens.curvedAreas.length; ci++) {
          const ca = candTokens.curvedAreas[ci];
          const relAreaDiff = Math.min(
            1,
            Math.abs(ra - ca) / Math.max(ra, ca, 1)
          );
          const sim = 1 - relAreaDiff * relAreaDiff;
          pairs.push({ ri, ci, sim });
        }
      }
      pairs.sort((a, b) => b.sim - a.sim);
      const usedRef = new Set<number>();
      const usedCand = new Set<number>();
      let simSum = 0;
      for (const pair of pairs) {
        if (usedRef.has(pair.ri) || usedCand.has(pair.ci)) continue;
        usedRef.add(pair.ri);
        usedCand.add(pair.ci);
        simSum += pair.sim;
      }
      scoreSum += simSum / Math.max(refTokens.curvedAreas.length, candTokens.curvedAreas.length);
    }
  }

  if (refTokens.dirs.length > 0 && candTokens.dirs.length > 0) {
    checks += 1;
    let hits = 0;
    for (const rd of refTokens.dirs) {
      if (candTokens.dirs.some((cd) => Math.abs(rd.x * cd.x + rd.y * cd.y + rd.z * cd.z) > 0.95)) {
        hits += 1;
      }
    }
    scoreSum += hits / refTokens.dirs.length;
  }

  if (refTokens.types.size > 0 && candHasGeometricFaces) {
    checks += 1;
    if (candTokens.types.size > 0) {
      let hits = 0;
      for (const t of refTokens.types) {
        let matched = false;
        for (const ct of candTokens.types) {
          if (isSupportSurfaceTypeCompatible(t, ct)) {
            matched = true;
            break;
          }
        }
        if (matched) hits += 1;
      }
      scoreSum += hits / refTokens.types.size;
    }
  }

  if (refTokens.exact.size > 0) {
    if (checks === 0) {
      const nonGeomExact: string[] = [];
      for (const ex of refTokens.exact) {
        if (!isGeometricSummaryLabel(ex)) {
          nonGeomExact.push(ex);
        }
      }
      const targetExact =
        refHasGeometricFaces && !candHasGeometricFaces
          ? nonGeomExact
          : Array.from(refTokens.exact);
      if (targetExact.length > 0) {
        let exactHits = 0;
        for (const ex of targetExact) {
          if (candTokens.exact.has(ex)) exactHits += 1;
        }
        checks += 1;
        scoreSum += exactHits / targetExact.length;
      }
    } else {
      const nonGeomExact: string[] = [];
      for (const ex of refTokens.exact) {
        if (!isGeometricSummaryLabel(ex)) {
          nonGeomExact.push(ex);
        }
      }
      if (nonGeomExact.length > 0) {
        let exactHits = 0;
        for (const ex of nonGeomExact) {
          if (candTokens.exact.has(ex)) exactHits += 1;
        }
        checks += 1;
        scoreSum += exactHits / nonGeomExact.length;
      }
    }
  }

  if (checks === 0) {
    return {
      overlap: 0,
      hasRefInfo: true,
      hasCandInfo: false,
      hasGeometricFaceMatch: false,
    };
  }

  const overlap = Math.max(0, Math.min(1, scoreSum / checks));
  return {
    overlap,
    hasRefInfo: true,
    hasCandInfo: true,
    hasGeometricFaceMatch: refHasGeometricFaces && candHasGeometricFaces,
  };
}

function hasDualOrSymmetricSemanticHint(ref: TopoSubShapeRef): boolean {
  if (DUAL_SEMANTIC_REGEX.test(ref.persistentId)) return true;
  if (ref.sketchEntityId && DUAL_SEMANTIC_REGEX.test(ref.sketchEntityId)) return true;
  return false;
}

function supportLabelsHaveMergedParents(
  labels: readonly string[],
  session: EvolutionHistorySession | undefined
): boolean {
  if (!session || labels.length < 2) return false;
  const parsedFaceRefs: Array<{ featureId: string; index: number }> = [];
  for (const raw of labels) {
    const m = /^([^:|]+):Face:(\d+)/i.exec(raw.trim());
    if (m) {
      parsedFaceRefs.push({ featureId: m[1], index: Number.parseInt(m[2], 10) });
    }
  }
  if (parsedFaceRefs.length < 2) return false;
  const outputsByOwner = new Map<string, number>();
  for (const fr of parsedFaceRefs) {
    const trace = session.queryForward(fr.featureId, 'FACE', fr.index);
    for (const outIdx of trace.allOutIndices) {
      const key = `${trace.terminalFeatureId}:${outIdx}`;
      const count = (outputsByOwner.get(key) ?? 0) + 1;
      if (count >= 2) return true;
      outputsByOwner.set(key, count);
    }
  }
  return false;
}

function requiresDistinctMergeSemantics(
  ref: TopoSubShapeRef,
  options: ResolveSubShapeOptions | undefined,
  session: EvolutionHistorySession | undefined
): boolean {
  if (options?.requireDistinctParents) return true;
  if ((options?.requiredSupportFaceIds?.length ?? 0) >= 2) return true;
  if (hasDualOrSymmetricSemanticHint(ref)) return true;

  const explicitSupports = ref.adjacentSupportFaces ?? [];
  if (explicitSupports.length >= 2) {
    const tokens = parseSupportTokens(explicitSupports);
    if (tokens.featurePrefixes.size >= 2) return true;
    // 對於 FACE 參照，computeSubShapeFingerprint 不填入 adjacentSupportFaces；
    // 若明確帶有恰 2 個支撐面標籤，代表雙支撐語意參照。
    if (ref.subType === 'FACE' && tokens.exact.size === 2) return true;
    if (supportLabelsHaveMergedParents(explicitSupports, session)) return true;
  }

  return false;
}

function parseStartTangentHint(
  ref: TopoSubShapeRef,
  targetFp: TopoFingerprint | undefined
): Vector3D | undefined {
  const hints = ref.incidentEdgeHints ?? targetFp?.incidentEdgeHints ?? [];
  for (const h of hints) {
    const m = /^T0:([+-]?\d*\.?\d+),([+-]?\d*\.?\d+),([+-]?\d*\.?\d+)$/.exec(h.trim());
    if (m) {
      return normalizeVector({
        x: Number.parseFloat(m[1]),
        y: Number.parseFloat(m[2]),
        z: Number.parseFloat(m[3]),
      });
    }
  }
  return undefined;
}

function extractEdgeCurveMetrics(
  oc: OpenCascadeInstance,
  edgeShape: TopoDS_Shape
): EdgeCurveMetrics | null {
  const tmpScope = new OCCTScope();
  try {
    const topoEdge = tmpScope.track(oc.TopoDS.Edge_1(edgeShape));
    const curveAdaptor = tmpScope.track(new oc.BRepAdaptor_Curve_2(topoEdge));
    const curveEnum = oc.GeomAbs_CurveType as Record<string, unknown> | undefined;
    const lineVal = getEnumNumeric(curveEnum, 'GeomAbs_Line');
    const circleVal = getEnumNumeric(curveEnum, 'GeomAbs_Circle');
    const typeVal =
      typeof curveAdaptor.GetType === 'function' ? getOcctEnumToken(curveAdaptor.GetType()) : undefined;
    const isLine = lineVal !== undefined && typeVal === lineVal;
    const isCircle = circleVal !== undefined && typeVal === circleVal;

    const u1 = curveAdaptor.FirstParameter();
    const u2 = curveAdaptor.LastParameter();
    if (!Number.isFinite(u1) || !Number.isFinite(u2)) return null;

    const pStart = tmpScope.track(curveAdaptor.Value(u1));
    const pEnd = tmpScope.track(curveAdaptor.Value(u2));
    const start: Vector3D = { x: pStart.X(), y: pStart.Y(), z: pStart.Z() };
    const end: Vector3D = { x: pEnd.X(), y: pEnd.Y(), z: pEnd.Z() };

    const samples: Vector3D[] = [];
    if (isLine) {
      samples.push(start, end);
    } else {
      for (let s = 0; s <= EDGE_CURVE_SAMPLE_COUNT; s++) {
        const u = u1 + ((u2 - u1) * s) / EDGE_CURVE_SAMPLE_COUNT;
        const p = tmpScope.track(curveAdaptor.Value(u));
        samples.push({ x: p.X(), y: p.Y(), z: p.Z() });
      }
    }

    return { isLine, isCircle, start, end, samples, u1, u2 };
  } catch {
    return null;
  } finally {
    tmpScope.dispose();
  }
}

function distancePointToSegment(p: Vector3D, a: Vector3D, b: Vector3D): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const vz = b.z - a.z;
  const lenSq = vx * vx + vy * vy + vz * vz;
  if (lenSq <= 1e-12) {
    return Math.hypot(p.x - a.x, p.y - a.y, p.z - a.z);
  }
  const wx = p.x - a.x;
  const wy = p.y - a.y;
  const wz = p.z - a.z;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy + wz * vz) / lenSq));
  return Math.hypot(a.x + t * vx - p.x, a.y + t * vy - p.y, a.z + t * vz - p.z);
}

function computeDistancePointToEdge(
  oc: OpenCascadeInstance,
  edgeShape: TopoDS_Shape,
  metrics: EdgeCurveMetrics | null,
  pickPoint: Vector3D,
  fallbackCentroid: Vector3D
): number {
  if (!metrics) {
    return Math.hypot(
      pickPoint.x - fallbackCentroid.x,
      pickPoint.y - fallbackCentroid.y,
      pickPoint.z - fallbackCentroid.z
    );
  }
  if (metrics.isLine) {
    return distancePointToSegment(pickPoint, metrics.start, metrics.end);
  }

  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < metrics.samples.length; i++) {
    const s = metrics.samples[i];
    const d = Math.hypot(pickPoint.x - s.x, pickPoint.y - s.y, pickPoint.z - s.z);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }

  // 在最接近樣本區間以黃金分割細化距離，避免對曲線幾何產生猜測偏差
  const du = (metrics.u2 - metrics.u1) / Math.max(1, metrics.samples.length - 1);
  let lo = metrics.u1 + Math.max(0, bestIdx - 1) * du;
  let hi = metrics.u1 + Math.min(metrics.samples.length - 1, bestIdx + 1) * du;
  if (lo > hi) {
    const tmp = lo;
    lo = hi;
    hi = tmp;
  }

  const tmpScope = new OCCTScope();
  try {
    const topoEdge = tmpScope.track(oc.TopoDS.Edge_1(edgeShape));
    const curveAdaptor = tmpScope.track(new oc.BRepAdaptor_Curve_2(topoEdge));
    const phi = (Math.sqrt(5) - 1) * 0.5;
    let c = hi - phi * (hi - lo);
    let d = lo + phi * (hi - lo);

    const evalDist = (u: number): number => {
      const pt = tmpScope.track(curveAdaptor.Value(u));
      return Math.hypot(pickPoint.x - pt.X(), pickPoint.y - pt.Y(), pickPoint.z - pt.Z());
    };

    let fc = evalDist(c);
    let fd = evalDist(d);
    if (fc < bestDist) bestDist = fc;
    if (fd < bestDist) bestDist = fd;

    for (let iter = 0; iter < EDGE_REFINE_ITERATIONS; iter++) {
      if (fc < fd) {
        hi = d;
        d = c;
        fd = fc;
        c = hi - phi * (hi - lo);
        fc = evalDist(c);
        if (fc < bestDist) bestDist = fc;
      } else {
        lo = c;
        c = d;
        fc = fd;
        d = lo + phi * (hi - lo);
        fd = evalDist(d);
        if (fd < bestDist) bestDist = fd;
      }
    }
  } catch {
    // 保留樣本最接近距離
  } finally {
    tmpScope.dispose();
  }

  return bestDist;
}

interface FaceDistVec {
  X: () => number;
  Y: () => number;
  Z: () => number;
  delete: () => void;
}

interface FaceDistSurfaceAdaptor {
  GetType?: () => unknown;
  Cylinder?: () => {
    Position: () => {
      Location: () => FaceDistVec;
      Direction: () => FaceDistVec;
      XDirection?: () => FaceDistVec;
      YDirection?: () => FaceDistVec;
      delete: () => void;
    };
    Radius: () => number;
    delete: () => void;
  };
  Sphere?: () => {
    Location: () => FaceDistVec;
    Radius: () => number;
    delete: () => void;
  };
  FirstUParameter?: () => number;
  LastUParameter?: () => number;
  FirstVParameter?: () => number;
  LastVParameter?: () => number;
  delete: () => void;
}

function computeDistancePointToFace(
  oc: OpenCascadeInstance,
  faceShape: TopoDS_Shape,
  pickPoint: Vector3D,
  fallbackCentroid: Vector3D,
  skipHeavyExtrema = false
): number {
  const fallback = Math.hypot(
    pickPoint.x - fallbackCentroid.x,
    pickPoint.y - fallbackCentroid.y,
    pickPoint.z - fallbackCentroid.z
  );
  if (
    typeof oc.TopoDS?.Face_1 !== 'function' ||
    typeof oc.BRepAdaptor_Surface_2 !== 'function'
  ) {
    return fallback;
  }

  const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
  const cylVal = getEnumNumeric(surfEnum, 'GeomAbs_Cylinder');
  const sphereVal = getEnumNumeric(surfEnum, 'GeomAbs_Sphere');

  const tmpScope = new OCCTScope();
  try {
    const topoFace = tmpScope.track(oc.TopoDS.Face_1(faceShape));
    const surfAdaptor = tmpScope.track(
      new oc.BRepAdaptor_Surface_2(topoFace, true)
    ) as unknown as FaceDistSurfaceAdaptor;
    const typeVal =
      typeof surfAdaptor.GetType === 'function'
        ? getOcctEnumToken(surfAdaptor.GetType())
        : undefined;

    if (
      cylVal !== undefined &&
      typeVal === cylVal &&
      typeof surfAdaptor.Cylinder === 'function'
    ) {
      const cyl = tmpScope.track(surfAdaptor.Cylinder());
      const pos = tmpScope.track(cyl.Position());
      const loc = tmpScope.track(pos.Location());
      const axisDir = tmpScope.track(pos.Direction());
      const r = Math.abs(cyl.Radius());

      const dx = pickPoint.x - loc.X();
      const dy = pickPoint.y - loc.Y();
      const dz = pickPoint.z - loc.Z();
      const ax = axisDir.X();
      const ay = axisDir.Y();
      const az = axisDir.Z();
      const v = dx * ax + dy * ay + dz * az;
      const rx = dx - v * ax;
      const ry = dy - v * ay;
      const rz = dz - v * az;
      const dAxis = Math.hypot(rx, ry, rz);
      const dRad = Math.abs(dAxis - r);

      let dAxial = 0;
      if (
        typeof surfAdaptor.FirstVParameter === 'function' &&
        typeof surfAdaptor.LastVParameter === 'function'
      ) {
        const vMin = surfAdaptor.FirstVParameter();
        const vMax = surfAdaptor.LastVParameter();
        if (Number.isFinite(vMin) && Number.isFinite(vMax)) {
          const lo = Math.min(vMin, vMax);
          const hi = Math.max(vMin, vMax);
          if (v < lo) dAxial = lo - v;
          else if (v > hi) dAxial = v - hi;
        }
      }

      let dArc = 0;
      if (
        typeof surfAdaptor.FirstUParameter === 'function' &&
        typeof surfAdaptor.LastUParameter === 'function' &&
        typeof pos.XDirection === 'function' &&
        typeof pos.YDirection === 'function' &&
        dAxis > 1e-9
      ) {
        const uMin = surfAdaptor.FirstUParameter();
        const uMax = surfAdaptor.LastUParameter();
        if (Number.isFinite(uMin) && Number.isFinite(uMax)) {
          const uLo = Math.min(uMin, uMax);
          const uHi = Math.max(uMin, uMax);
          if (uHi - uLo < 2 * Math.PI - 1e-3) {
            const xDir = tmpScope.track(pos.XDirection());
            const yDir = tmpScope.track(pos.YDirection());
            const ux = rx * xDir.X() + ry * xDir.Y() + rz * xDir.Z();
            const uy = rx * yDir.X() + ry * yDir.Y() + rz * yDir.Z();
            const theta = Math.atan2(uy, ux);
            let minAngDist = Infinity;
            for (let k = -2; k <= 2; k++) {
              const t = theta + k * 2 * Math.PI;
              if (t >= uLo && t <= uHi) {
                minAngDist = 0;
                break;
              }
              const distToLo = Math.abs(t - uLo);
              const distToHi = Math.abs(t - uHi);
              const dMin = Math.min(distToLo, distToHi);
              if (dMin < minAngDist) minAngDist = dMin;
            }
            if (Number.isFinite(minAngDist) && minAngDist > 0) {
              dArc = r * minAngDist;
            }
          }
        }
      }

      const d = Math.hypot(dRad, dAxial, dArc);
      return Number.isFinite(d) ? d : fallback;
    }

    if (
      sphereVal !== undefined &&
      typeVal === sphereVal &&
      typeof surfAdaptor.Sphere === 'function'
    ) {
      const sph = tmpScope.track(surfAdaptor.Sphere());
      const loc = tmpScope.track(sph.Location());
      const r = Math.abs(sph.Radius());
      const d = Math.abs(
        Math.hypot(pickPoint.x - loc.X(), pickPoint.y - loc.Y(), pickPoint.z - loc.Z()) - r
      );
      return Number.isFinite(d) ? d : fallback;
    }

    if (
      !skipHeavyExtrema &&
      typeof oc.BRepExtrema_DistShapeShape_2 === 'function' &&
      typeof oc.BRepBuilderAPI_MakeVertex === 'function' &&
      typeof oc.gp_Pnt_3 === 'function'
    ) {
      const gpPnt = tmpScope.track(new oc.gp_Pnt_3(pickPoint.x, pickPoint.y, pickPoint.z));
      const mkV = tmpScope.track(new oc.BRepBuilderAPI_MakeVertex(gpPnt));
      const vShape = tmpScope.track(mkV.Shape());
      const extFlag =
        oc.Extrema_ExtFlag?.Extrema_ExtFlag_MIN ?? oc.Extrema_ExtFlag?.Extrema_ExtFlag_MINMAX;
      const extAlgo = oc.Extrema_ExtAlgo?.Extrema_ExtAlgo_Grad;
      const prog = createProgressRange(oc, tmpScope);
      const extrema = tmpScope.track(
        prog
          ? new oc.BRepExtrema_DistShapeShape_2(vShape, faceShape, extFlag, extAlgo, prog)
          : new oc.BRepExtrema_DistShapeShape_2(vShape, faceShape, extFlag, extAlgo)
      );
      if (extrema.IsDone()) {
        const nbSol = (extrema as unknown as { NbSolution?: () => number }).NbSolution?.();
        if (nbSol === undefined || nbSol > 0) {
          const d = extrema.Value();
          if (Number.isFinite(d) && d >= 0) {
            return d;
          }
        }
      }
    }

    return fallback;
  } catch {
    return fallback;
  } finally {
    tmpScope.dispose();
  }
}

function computeSplitAxis(
  ref: TopoSubShapeRef,
  targetFp: TopoFingerprint | undefined,
  metricsList: readonly (EdgeCurveMetrics | null)[]
): Vector3D | undefined {
  const startTangent = parseStartTangentHint(ref, targetFp);
  let axis = normalizeVector(targetFp?.normalOrDirection);
  if (axis && startTangent) {
    const dot = axis.x * startTangent.x + axis.y * startTangent.y + axis.z * startTangent.z;
    if (dot < 0) {
      axis = { x: -axis.x, y: -axis.y, z: -axis.z };
    }
  }
  if (axis) return axis;
  if (startTangent) return startTangent;

  // 若無方向指紋，由候選邊樣本點之最遠端點方向建立穩定軸
  const allPts: Vector3D[] = [];
  for (const m of metricsList) {
    if (!m) continue;
    allPts.push(m.start, m.end);
  }
  if (allPts.length < 2) return undefined;
  let bestDist = -1;
  let pA = allPts[0];
  let pB = allPts[1];
  for (let i = 0; i < allPts.length; i++) {
    for (let j = i + 1; j < allPts.length; j++) {
      const dist = Math.hypot(
        allPts[j].x - allPts[i].x,
        allPts[j].y - allPts[i].y,
        allPts[j].z - allPts[i].z
      );
      if (dist > bestDist) {
        bestDist = dist;
        pA = allPts[i];
        pB = allPts[j];
      }
    }
  }
  return normalizeVector({ x: pB.x - pA.x, y: pB.y - pA.y, z: pB.z - pA.z });
}

function computeParamDistancesForSplitEdges(
  ref: TopoSubShapeRef,
  targetFp: TopoFingerprint | undefined,
  candidates: readonly { metrics: EdgeCurveMetrics | null; centroid: Vector3D; length: number }[]
): Array<{ paramDistance: number; touchesCutPoint: boolean }> | null {
  if (ref.subType !== 'EDGE' || ref.edgePickParam === undefined || !Number.isFinite(ref.edgePickParam)) {
    return null;
  }
  const tTarget = Math.max(0, Math.min(1, ref.edgePickParam));
  const axis = computeSplitAxis(
    ref,
    targetFp,
    candidates.map((c) => c.metrics)
  );
  if (!axis) return null;

  const origin = targetFp?.centroid ?? candidates[0].centroid;
  const proj = (p: Vector3D): number =>
    (p.x - origin.x) * axis.x + (p.y - origin.y) * axis.y + (p.z - origin.z) * axis.z;

  const spans = candidates.map((c) => {
    if (c.metrics && c.metrics.samples.length > 0) {
      let sMin = Infinity;
      let sMax = -Infinity;
      for (const s of c.metrics.samples) {
        const v = proj(s);
        if (v < sMin) sMin = v;
        if (v > sMax) sMax = v;
      }
      return { min: sMin, max: sMax };
    }
    const mid = proj(c.centroid);
    const half = Math.max(0, c.length * 0.5);
    return { min: mid - half, max: mid + half };
  });

  let unionMin = Infinity;
  let unionMax = -Infinity;
  for (const sp of spans) {
    if (sp.min < unionMin) unionMin = sp.min;
    if (sp.max > unionMax) unionMax = sp.max;
  }
  const unionLen = unionMax - unionMin;
  if (!Number.isFinite(unionLen) || unionLen <= 1e-6) {
    return null;
  }

  return spans.map((sp) => {
    const t0 = (sp.min - unionMin) / unionLen;
    const t1 = (sp.max - unionMin) / unionLen;
    const touches = tTarget >= t0 - SPLIT_PARAM_CUT_EPS && tTarget <= t1 + SPLIT_PARAM_CUT_EPS;
    const dist = touches ? 0 : Math.min(Math.abs(tTarget - t0), Math.abs(tTarget - t1));
    return { paramDistance: dist, touchesCutPoint: touches };
  });
}

function isTypeCompatible(
  subType: TopoSubShapeRef['subType'],
  targetFp: TopoFingerprint | undefined,
  candFp: TopoFingerprint
): boolean {
  if (!targetFp) return true;
  if (
    (targetFp.areaOrLength > 0 || subType === 'VERTEX') &&
    targetFp.surfaceType &&
    candFp.surfaceType &&
    !areSurfaceTypesCompatible(targetFp.surfaceType, candFp.surfaceType)
  ) {
    return false;
  }
  if (
    targetFp.areaOrLength > 0 &&
    targetFp.curveType &&
    candFp.curveType &&
    !areCurveTypesCompatible(targetFp.curveType, candFp.curveType)
  ) {
    return false;
  }
  return true;
}

function makeDiagnostics(
  ref: TopoSubShapeRef,
  status: TnpDetailedStatus,
  result: ResolveSubShapeResult | null,
  candidates: readonly ResolveSubShapeCandidate[],
  reason: string
): ResolveSubShapeDiagnostics {
  safeSetRefStatus(ref, status);
  return {
    status,
    result,
    candidates: [...candidates],
    reason,
  };
}

function buildMissingResult(
  ref: TopoSubShapeRef,
  reason: string,
  candidates: readonly ResolveSubShapeCandidate[] = []
): ResolveSubShapeDiagnostics {
  return makeDiagnostics(ref, 'MISSING', null, candidates, reason);
}

function buildAmbiguousResult(
  ref: TopoSubShapeRef,
  reason: string,
  candidates: readonly ResolveSubShapeCandidate[]
): ResolveSubShapeDiagnostics {
  return makeDiagnostics(ref, 'AMBIGUOUS', null, candidates, reason);
}

function buildDeletedResult(
  ref: TopoSubShapeRef,
  reason: string
): ResolveSubShapeDiagnostics {
  return makeDiagnostics(ref, 'DELETED', null, [], reason);
}

function computeCandidateBaseMetrics(
  subType: TopoSubShapeRef['subType'],
  targetFp: TopoFingerprint,
  candFp: TopoFingerprint,
  charLength: number
): { score: number; centroidDist: number; sizeDiff: number; normalDiff: number } {
  const dx = candFp.centroid.x - targetFp.centroid.x;
  const dy = candFp.centroid.y - targetFp.centroid.y;
  const dz = candFp.centroid.z - targetFp.centroid.z;
  const dist = Math.hypot(dx, dy, dz);

  let normalDiff = 0;
  let rawDot = 1;
  let absDot = 1;
  if (targetFp.normalOrDirection && candFp.normalOrDirection) {
    rawDot =
      candFp.normalOrDirection.x * targetFp.normalOrDirection.x +
      candFp.normalOrDirection.y * targetFp.normalOrDirection.y +
      candFp.normalOrDirection.z * targetFp.normalOrDirection.z;
    absDot = Math.abs(rawDot);
    if (subType === 'FACE') {
      normalDiff = 1 - Math.max(-1, Math.min(1, rawDot));
    } else {
      normalDiff = 1 - Math.min(1, absDot);
    }
  }

  const candCharLen = Math.max(
    1.0,
    candFp.areaOrLength > 0
      ? subType === 'FACE'
        ? Math.sqrt(candFp.areaOrLength)
        : candFp.areaOrLength
      : 10.0
  );
  const effectiveCharLength = Math.max(1.0, charLength + candCharLen);
  const minCharLength = Math.max(1.0, Math.min(charLength, candCharLen));

  const sizeDiff =
    Math.abs(candFp.areaOrLength - targetFp.areaOrLength) /
    (candFp.areaOrLength + targetFp.areaOrLength + 1e-6);

  // 基礎加權分數：質心權重 1.0 + 法向/切線權重 1.0 + 歸一化面積/長度權重 0.35
  let score = 1.0 * (dist / effectiveCharLength) + 1.0 * normalDiff + 0.35 * sizeDiff;

  // 方向偏差懲罰 (FACE 法向 rawDot < 0.5；EDGE 切向/軸向夾角 > 45度即 absDot < 0.7071)
  if (targetFp.normalOrDirection && candFp.normalOrDirection) {
    if (subType === 'FACE' && rawDot < 0.5) {
      score += 1.0;
    } else if (subType === 'EDGE' && absDot < 0.7071) {
      score += 1.0;
    }
  }

  // 判定是否為共面同向之等比例縮放平面 (保留上游整體縮放特徵追蹤能力)
  let isSamePlaneScale = false;
  if (
    subType === 'FACE' &&
    targetFp.surfaceType === 'PLANE' &&
    candFp.surfaceType === 'PLANE' &&
    targetFp.normalOrDirection &&
    candFp.normalOrDirection &&
    rawDot > 0.999
  ) {
    const planeNormalShift =
      dx * targetFp.normalOrDirection.x +
      dy * targetFp.normalOrDirection.y +
      dz * targetFp.normalOrDirection.z;
    if (Math.abs(planeNormalShift) < 1e-2) {
      isSamePlaneScale = true;
    }
  }

  const targetAdj = targetFp.adjacentSubShapeHashes ?? [];
  const candAdj = candFp.adjacentSubShapeHashes ?? [];
  const hasAdjSupport =
    targetAdj.length > 0 &&
    candAdj.length > 0 &&
    targetAdj.some((h) => candAdj.includes(h));

  if (!isSamePlaneScale && !hasAdjSupport) {
    const normalizedShift = dist / minCharLength;
    if (normalizedShift > 0.75) {
      score += 0.85 * (normalizedShift - 0.75);
    }

    if (targetFp.areaOrLength > 1e-6 && candFp.areaOrLength > 1e-6) {
      const sizeRatio = Math.max(
        candFp.areaOrLength / targetFp.areaOrLength,
        targetFp.areaOrLength / candFp.areaOrLength
      );
      if (sizeRatio > 1.8) {
        score += 0.35 * Math.min(3.0, sizeRatio - 1.8);
      }
    }
  }

  return { score, centroidDist: dist, sizeDiff, normalDiff };
}

function computeCandidateBaseScore(
  subType: TopoSubShapeRef['subType'],
  targetFp: TopoFingerprint,
  candFp: TopoFingerprint,
  charLength: number
): number {
  return computeCandidateBaseMetrics(subType, targetFp, candFp, charLength).score;
}

/**
 * 拓撲命名保護詳細尋回器 (resolveSubShapeRefDetailed)
 * 嚴格四分狀態：'MATCHED' | 'AMBIGUOUS' | 'MISSING' | 'DELETED'
 * 禁止猜測：遇到 DELETED、MERGE 語意衝突、SPLIT 切點歧義或候選差距小於 TNP_AMBIGUITY_MARGIN 時拒絕錯配。
 */
export function resolveSubShapeRefDetailed(
  oc: OpenCascadeInstance,
  currentSolid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  scope: OCCTScope,
  evolutionSession?: EvolutionHistorySession,
  options?: ResolveSubShapeOptions
): ResolveSubShapeDiagnostics {
  if (!ref) {
    return {
      status: 'MISSING',
      result: null,
      candidates: [],
      reason: '拓撲參照物件為空。',
    };
  }
  if (!currentSolid || currentSolid.IsNull()) {
    return buildMissingResult(ref, `目標實體為空，無法解析參照 "${ref.persistentId}"。`);
  }

  const subIndex = buildSubShapeIndex(oc, currentSolid, scope);
  const count =
    ref.subType === 'FACE'
      ? subIndex.faceCount
      : ref.subType === 'EDGE'
      ? subIndex.edgeCount
      : subIndex.vertexCount;

  if (count === 0) {
    return buildMissingResult(ref, `目標實體不包含任何 ${ref.subType} 子圖元。`);
  }

  const targetFp = getFingerprintFromRef(ref);
  if (ref.status === 'MISSING' && (!targetFp || targetFp.areaOrLength <= 0)) {
    return buildMissingResult(
      ref,
      `參照 "${ref.persistentId}" 已標記為無法驗證來源 (MISSING) 且缺乏有效幾何指紋，需手動重選。`
    );
  }
  const activeSession =
    options?.evolutionSession ?? evolutionSession ?? getActiveEvolutionHistorySession();

  // 1. 優先查詢演化歷史（明確 DELETED / SPLIT / MERGE 語意）
  let evoCandidateIndices: number[] | null = null;
  let evoRelationKind: TopoEvolutionRelationKind | undefined = undefined;
  let evoMergedFromCount = 0;
  let evoSplitIntoCount = 0;
  if (activeSession) {
    const evo = resolveEvolutionCandidateIndices(activeSession, ref);
    if (evo.explicitlyDeleted) {
      return buildDeletedResult(
        ref,
        `演化歷史確認目標 ${ref.subType} "${ref.persistentId}" 已被刪除 (explicitlyDeleted=true)，禁止吸附至其他圖元。`
      );
    }
    evoRelationKind = evo.relationKind;
    evoMergedFromCount = evo.mergedFromCount ?? 0;
    evoSplitIntoCount = evo.splitIntoCount ?? 0;
    if (evo.candidateIndices && evo.candidateIndices.length > 0) {
      const valid = evo.candidateIndices.filter((idx) => idx >= 0 && idx < count);
      if (valid.length > 0) {
        evoCandidateIndices = Array.from(new Set(valid));
      }
    }
  }

  // 2. 先限縮來源與實體（禁止跨實體錯配，如對稱孔、鏡射實體）
  const solidRestriction = resolveSolidRestriction(oc, currentSolid, subIndex, ref, scope, options);
  if (solidRestriction.missingSolidKey) {
    return buildMissingResult(
      ref,
      `目標實體集合中找不到參照所屬之 sourceSolidKey="${ref.sourceSolidKey}"，禁止跨實體錯配。`
    );
  }

  let indicesToScan: number[];
  if (evoCandidateIndices) {
    indicesToScan = solidRestriction.restricted && solidRestriction.allowed
      ? evoCandidateIndices.filter((idx) => solidRestriction.allowed!.has(idx))
      : evoCandidateIndices;
    if (indicesToScan.length === 0) {
      return buildMissingResult(
        ref,
        `演化候選 [${evoCandidateIndices.join(', ')}] 與 sourceSolidKey="${ref.sourceSolidKey}" 無交集，禁止跨實體錯配。`
      );
    }
  } else if (solidRestriction.restricted && solidRestriction.allowed) {
    indicesToScan = Array.from(solidRestriction.allowed).filter((idx) => idx >= 0 && idx < count);
    if (indicesToScan.length === 0) {
      return buildMissingResult(
        ref,
        `sourceSolidKey="${ref.sourceSolidKey}" 下無有效 ${ref.subType} 候選圖元。`
      );
    }
  } else {
    indicesToScan = Array.from({ length: count }, (_, idx) => idx);
  }

  const isMerged = evoRelationKind === 'MERGE' || evoMergedFromCount > 1;
  const isSplit =
    evoRelationKind === 'SPLIT' || evoSplitIntoCount > 1 || (evoCandidateIndices !== null && evoCandidateIndices.length > 1);
  const isChainIntent = ref.selectionIntent === 'CHAIN';

  // 3. 明確處理 MERGE（多對一）：若原參照要求區分獨立雙面/支撐語意，禁止靜默降級
  if (isMerged && requiresDistinctMergeSemantics(ref, options, activeSession)) {
    const mergeCandidates: InternalScoredCandidate[] = [];
    for (const i of indicesToScan) {
      try {
        const shape = getSubShape(oc, subIndex, toSubShapeKind(ref.subType), i);
        const fp = computeSubShapeFingerprint(oc, shape, ref.subType, scope, currentSolid, ref.sourceFeatureId);
        const solidKey = solidRestriction.keyByIndex.get(i);
        const score = targetFp
          ? computeCandidateBaseScore(
              ref.subType,
              targetFp,
              fp,
              Math.max(
                1.0,
                targetFp.areaOrLength > 0
                  ? ref.subType === 'FACE'
                    ? Math.sqrt(targetFp.areaOrLength)
                    : targetFp.areaOrLength
                  : 10.0
              )
            )
          : 0;
        mergeCandidates.push({
          index: i,
          score,
          centroid: fp.centroid,
          areaOrLength: fp.areaOrLength,
          centroidDist: targetFp
            ? Math.hypot(
                fp.centroid.x - targetFp.centroid.x,
                fp.centroid.y - targetFp.centroid.y,
                fp.centroid.z - targetFp.centroid.z
              )
            : 0,
          sizeDiff: 0,
          normalDiff: 0,
          tieKey: computeStableGeometricTieKey(ref.subType, fp, solidKey),
          solidKey,
          shape,
          fp,
          reason: `MERGE(mergedFrom=${Math.max(2, evoMergedFromCount)})`,
        });
      } catch {
        continue;
      }
    }
    mergeCandidates.sort(compareCandidatesOrderIndependent);
    return buildAmbiguousResult(
      ref,
      `偵測到多對一合併 (MERGE, mergedFromCount=${Math.max(2, evoMergedFromCount)})：參照 "${ref.persistentId}" 要求區分獨立雙面/支撐語意，禁止自動靜默降級為單一合併圖元。`,
      mergeCandidates.map(toPublicCandidate)
    );
  }

  // 4. 單一演化候選快速驗證（確認符合來源實體與幾何型別相容）
  if (
    evoCandidateIndices &&
    evoCandidateIndices.length === 1 &&
    !isSplit &&
    indicesToScan.length === 1
  ) {
    const evoIdx = indicesToScan[0];
    try {
      const evoShape = getSubShape(oc, subIndex, toSubShapeKind(ref.subType), evoIdx);
      const evoFp = computeSubShapeFingerprint(
        oc,
        evoShape,
        ref.subType,
        scope,
        currentSolid,
        ref.sourceFeatureId
      );
      if (isTypeCompatible(ref.subType, targetFp, evoFp)) {
        const solidKey = solidRestriction.keyByIndex.get(evoIdx);
        const updatedRef = safeUpdateMatchedRef(ref, evoIdx, evoFp);
        const cand: ResolveSubShapeCandidate = {
          index: evoIdx,
          score: 0,
          centroid: evoFp.centroid,
          areaOrLength: evoFp.areaOrLength,
          tieKey: computeStableGeometricTieKey(ref.subType, evoFp, solidKey),
          solidKey,
          reason: 'EVOLUTION_EXACT',
        };
        return makeDiagnostics(
          ref,
          'MATCHED',
          {
            resolvedIndex: evoIdx,
            resolvedShape: evoShape,
            matchScore: 0,
            updatedRef,
            status: 'MATCHED',
          },
          [cand],
          `由演化歷史唯一鎖定 ${ref.subType}#${evoIdx}。`
        );
      }
    } catch {
      // 交由下方完整幾何評分處理
    }
  }

  // 5. 無幾何指紋時的向下相容處理（僅於無分裂/無合併衝突且位於合法範圍內允許）
  if (!targetFp) {
    if (isSplit && !isChainIntent && indicesToScan.length > 1) {
      const splitCands: ResolveSubShapeCandidate[] = indicesToScan.map((idx) => ({
        index: idx,
        score: 0,
        centroid: { x: 0, y: 0, z: 0 },
        areaOrLength: 0,
        tieKey: `NOFP|${idx}`,
        solidKey: solidRestriction.keyByIndex.get(idx),
        reason: 'SPLIT_NO_FINGERPRINT',
      }));
      return buildAmbiguousResult(
        ref,
        `參照 "${ref.persistentId}" 發生分裂 (SPLIT=${indicesToScan.length}) 且缺少幾何指紋與拾取資訊，無法唯一區分。`,
        splitCands
      );
    }
    if (isSplit && isChainIntent && indicesToScan.length > 0) {
      const shapes = indicesToScan.map((idx) =>
        getSubShape(oc, subIndex, toSubShapeKind(ref.subType), idx)
      );
      const updatedRef = safeUpdateMatchedRef(ref, indicesToScan[0]);
      const chainCands: ResolveSubShapeCandidate[] = indicesToScan.map((idx) => ({
        index: idx,
        score: 0,
        centroid: { x: 0, y: 0, z: 0 },
        areaOrLength: 0,
        tieKey: `CHAIN|${idx}`,
        solidKey: solidRestriction.keyByIndex.get(idx),
        reason: 'SPLIT_CHAIN',
      }));
      return makeDiagnostics(
        ref,
        'MATCHED',
        {
          resolvedIndex: indicesToScan[0],
          resolvedIndices: [...indicesToScan],
          resolvedShape: shapes[0],
          resolvedShapes: shapes,
          matchScore: 0,
          updatedRef,
          status: 'MATCHED',
        },
        chainCands,
        `整鏈模式展開 ${indicesToScan.length} 段分裂子圖元。`
      );
    }
    if (ref.localIndex >= 0 && ref.localIndex < count && indicesToScan.includes(ref.localIndex)) {
      try {
        const shape = getSubShape(oc, subIndex, toSubShapeKind(ref.subType), ref.localIndex);
        const updatedRef = safeUpdateMatchedRef(ref, ref.localIndex);
        return makeDiagnostics(
          ref,
          'MATCHED',
          {
            resolvedIndex: ref.localIndex,
            resolvedShape: shape,
            matchScore: 0,
            updatedRef,
            status: 'MATCHED',
          },
          [
            {
              index: ref.localIndex,
              score: 0,
              centroid: { x: 0, y: 0, z: 0 },
              areaOrLength: 0,
              tieKey: `LEGACY|${ref.localIndex}`,
              solidKey: solidRestriction.keyByIndex.get(ref.localIndex),
              reason: 'LEGACY_INDEX',
            },
          ],
          `無幾何指紋，相容使用索引 ${ref.localIndex}。`
        );
      } catch {
        return buildMissingResult(ref, `無幾何指紋且無法讀取索引 ${ref.localIndex}。`);
      }
    }
    return buildMissingResult(ref, `參照 "${ref.persistentId}" 無幾何指紋且索引 ${ref.localIndex} 超出有效範圍。`);
  }

  const charLength = Math.max(
    1.0,
    targetFp.areaOrLength > 0
      ? ref.subType === 'FACE'
        ? Math.sqrt(targetFp.areaOrLength)
        : targetFp.areaOrLength
      : 10.0
  );

  // 6. 舊存檔簡化指紋快速相容 (areaOrLength <= 0 且非 VERTEX、非 SPLIT、非合併衝突)
  if (
    !isSplit &&
    ref.subType !== 'VERTEX' &&
    targetFp.areaOrLength <= 0 &&
    ref.localIndex >= 0 &&
    ref.localIndex < count &&
    indicesToScan.includes(ref.localIndex)
  ) {
    try {
      const shapeAtLocal = getSubShape(oc, subIndex, toSubShapeKind(ref.subType), ref.localIndex);
      const fastFp = computeSubShapeFingerprint(
        oc,
        shapeAtLocal,
        ref.subType,
        scope,
        currentSolid,
        ref.sourceFeatureId
      );
      const solidKey = solidRestriction.keyByIndex.get(ref.localIndex);
      const updatedRef = safeUpdateMatchedRef(ref, ref.localIndex, fastFp);
      return makeDiagnostics(
        ref,
        'MATCHED',
        {
          resolvedIndex: ref.localIndex,
          resolvedShape: shapeAtLocal,
          matchScore: 0,
          updatedRef,
          status: 'MATCHED',
        },
        [
          {
            index: ref.localIndex,
            score: 0,
            centroid: fastFp.centroid,
            areaOrLength: fastFp.areaOrLength,
            tieKey: computeStableGeometricTieKey(ref.subType, fastFp, solidKey),
            solidKey,
            reason: 'LEGACY_ZERO_AREA',
          },
        ],
        `相容舊存檔簡化指紋，沿用索引 ${ref.localIndex}。`
      );
    } catch {
      // 進入完整搜尋
    }
  }

  // 7. 完整候選幾何評分（含拾取點、參數、鄰接支撐、型別、質心與尺寸）
  const refSupportLabels = collectRefSupportLabels(ref, targetFp, options);
  const needsSupportDetails = refSupportLabels.length > 0;
  const rawEntries: Array<{
    index: number;
    shape: TopoDS_Shape;
    fp: TopoFingerprint;
    solidKey?: string;
    edgeMetrics: EdgeCurveMetrics | null;
    baseScore: number;
    centroidDist: number;
    sizeDiff: number;
    normalDiff: number;
    pickDistance?: number;
    supportOverlap: number;
    hasCandSupportInfo: boolean;
    hasGeometricFaceMatch: boolean;
  }> = [];

  for (const i of indicesToScan) {
    try {
      const candidateShape = getSubShape(oc, subIndex, toSubShapeKind(ref.subType), i);
      const candFp = computeSubShapeFingerprint(
        oc,
        candidateShape,
        ref.subType,
        scope,
        needsSupportDetails ? currentSolid : undefined,
        ref.sourceFeatureId
      );

      if (!isTypeCompatible(ref.subType, targetFp, candFp)) {
        continue;
      }

      const solidKey = solidRestriction.keyByIndex.get(i);
      const baseMetrics = computeCandidateBaseMetrics(ref.subType, targetFp, candFp, charLength);

      const edgeMetrics =
        ref.subType === 'EDGE' && (isSplit || ref.pickPoint !== undefined || ref.edgePickParam !== undefined)
          ? extractEdgeCurveMetrics(oc, candidateShape)
          : null;

      let pickDistance: number | undefined = undefined;
      if (ref.pickPoint) {
        if (ref.subType === 'EDGE') {
          pickDistance = computeDistancePointToEdge(
            oc,
            candidateShape,
            edgeMetrics,
            ref.pickPoint,
            candFp.centroid
          );
        } else if (ref.subType === 'FACE') {
          const skipHeavyExtrema = !isSplit && baseMetrics.score > MAX_TNP_MATCH_SCORE + 0.2;
          pickDistance = computeDistancePointToFace(
            oc,
            candidateShape,
            ref.pickPoint,
            candFp.centroid,
            skipHeavyExtrema
          );
        } else {
          pickDistance = Math.hypot(
            ref.pickPoint.x - candFp.centroid.x,
            ref.pickPoint.y - candFp.centroid.y,
            ref.pickPoint.z - candFp.centroid.z
          );
        }
      }

      const candSupportLabels = collectCandidateSupportLabels(candFp);
      const supportRes = computeSupportOverlap(refSupportLabels, candSupportLabels);

      rawEntries.push({
        index: i,
        shape: candidateShape,
        fp: candFp,
        solidKey,
        edgeMetrics,
        baseScore: baseMetrics.score,
        centroidDist: baseMetrics.centroidDist,
        sizeDiff: baseMetrics.sizeDiff,
        normalDiff: baseMetrics.normalDiff,
        pickDistance,
        supportOverlap: supportRes.overlap,
        hasCandSupportInfo: supportRes.hasCandInfo,
        hasGeometricFaceMatch: supportRes.hasGeometricFaceMatch,
      });
    } catch {
      continue;
    }
  }

  if (rawEntries.length === 0) {
    return buildMissingResult(
      ref,
      `掃描 ${indicesToScan.length} 個候選後，無任何型別相容之 ${ref.subType} 圖元。`
    );
  }

  // 8. 整鏈模式（CHAIN）且為 SPLIT：回傳所有有效分裂子段（依穩定幾何鍵排序）
  if (isSplit && isChainIntent && rawEntries.length > 0) {
    const chainScored: InternalScoredCandidate[] = rawEntries.map((entry) => ({
      index: entry.index,
      score: Math.max(0, entry.baseScore),
      centroid: entry.fp.centroid,
      areaOrLength: entry.fp.areaOrLength,
      centroidDist: entry.centroidDist,
      sizeDiff: entry.sizeDiff,
      normalDiff: entry.normalDiff,
      ...(entry.pickDistance !== undefined ? { pickDistance: entry.pickDistance } : {}),
      supportOverlap: entry.supportOverlap,
      tieKey: computeStableGeometricTieKey(ref.subType, entry.fp, entry.solidKey),
      solidKey: entry.solidKey,
      shape: entry.shape,
      fp: entry.fp,
      reason: 'SPLIT_CHAIN',
    }));
    chainScored.sort(compareCandidatesOrderIndependent);

    const resolvedIndices = chainScored.map((c) => c.index);
    const resolvedShapes = chainScored.map((c) => c.shape);
    const primary = chainScored[0];
    const updatedRef = safeUpdateMatchedRef(ref, primary.index, primary.fp);

    return makeDiagnostics(
      ref,
      'MATCHED',
      {
        resolvedIndex: primary.index,
        resolvedIndices,
        resolvedShape: primary.shape,
        resolvedShapes,
        matchScore: primary.score,
        updatedRef,
        status: 'MATCHED',
      },
      chainScored.map(toPublicCandidate),
      `整鏈模式 (CHAIN) 成功展開 ${resolvedIndices.length} 段有效分裂子圖元。`
    );
  }

  // 9. 計算 SPLIT/邊線參數距離並組裝最終候選分數
  const paramInfos =
    ref.subType === 'EDGE' && isSplit && ref.edgePickParam !== undefined
      ? computeParamDistancesForSplitEdges(
          ref,
          targetFp,
          rawEntries.map((e) => ({
            metrics: e.edgeMetrics,
            centroid: e.fp.centroid,
            length: e.fp.areaOrLength,
          }))
        )
      : null;

  const anySupportInfo =
    refSupportLabels.length > 0 && rawEntries.some((e) => e.hasCandSupportInfo);

  const scoredCandidates: InternalScoredCandidate[] = rawEntries.map((entry, idx) => {
    const paramInfo = paramInfos ? paramInfos[idx] : undefined;
    const candCharLen = Math.max(
      1.0,
      entry.fp.areaOrLength > 0
        ? ref.subType === 'FACE'
          ? Math.sqrt(entry.fp.areaOrLength)
          : entry.fp.areaOrLength
        : 10.0
    );
    const effCharLen = Math.max(1.0, charLength + candCharLen);

    let score: number;
    if (isSplit) {
      // SPLIT 模式下以拾取點、參數區間與支撐面證據為主，避免微幅長度差異掩蓋切點歧義
      score = 0;
      if (entry.pickDistance !== undefined) {
        score += 1.5 * (entry.pickDistance / effCharLen);
      }
      if (paramInfo !== undefined) {
        score += 1.5 * paramInfo.paramDistance;
      }
      if (anySupportInfo) {
        score += 0.35 * (1 - entry.supportOverlap);
      }
      // 僅在完全沒有 pick/param 時才納入基礎幾何分數
      if (entry.pickDistance === undefined && paramInfo === undefined) {
        score += entry.baseScore;
      }
    } else {
      score = entry.baseScore;
      if (entry.pickDistance !== undefined) {
        score += 1.2 * (entry.pickDistance / effCharLen);
      }
      if (paramInfo !== undefined) {
        score += 0.8 * paramInfo.paramDistance;
      }
      if (anySupportInfo) {
        score += (entry.hasGeometricFaceMatch ? 1.15 : 0.15) * (1 - entry.supportOverlap);
      }
    }

    score = Math.max(0, score);

    return {
      index: entry.index,
      score,
      centroid: entry.fp.centroid,
      areaOrLength: entry.fp.areaOrLength,
      centroidDist: entry.centroidDist,
      sizeDiff: entry.sizeDiff,
      normalDiff: entry.normalDiff,
      ...(entry.pickDistance !== undefined ? { pickDistance: entry.pickDistance } : {}),
      ...(paramInfo !== undefined ? { paramDistance: paramInfo.paramDistance } : {}),
      ...(anySupportInfo ? { supportOverlap: entry.supportOverlap } : {}),
      tieKey: computeStableGeometricTieKey(ref.subType, entry.fp, entry.solidKey),
      solidKey: entry.solidKey,
      shape: entry.shape,
      fp: entry.fp,
      touchesCutPoint: paramInfo?.touchesCutPoint,
      reason: isSplit ? 'SPLIT_CANDIDATE' : 'GEOMETRY_CANDIDATE',
    };
  });

  // 嚴格依 (score, stableGeometricTieKey) 排序，確保與候選列舉順序無關
  scoredCandidates.sort(compareCandidatesOrderIndependent);

  const best = scoredCandidates[0];
  const second = scoredCandidates.length > 1 ? scoredCandidates[1] : undefined;
  const publicCandidates = scoredCandidates.map(toPublicCandidate);

  // 10. SPLIT 切點歧義明確攔截（單邊模式）
  if (isSplit && !isChainIntent && scoredCandidates.length > 1) {
    const cutTouching = scoredCandidates.filter((c) => c.touchesCutPoint);
    if (cutTouching.length >= 2) {
      const c0 = cutTouching[0];
      const c1 = cutTouching[1];
      const pickSeparated =
        c0.pickDistance !== undefined &&
        c1.pickDistance !== undefined &&
        Math.abs(c1.pickDistance - c0.pickDistance) >= SPLIT_POINT_TIE_EPS;
      const supportSeparated =
        anySupportInfo &&
        c0.supportOverlap !== undefined &&
        c1.supportOverlap !== undefined &&
        Math.abs(c0.supportOverlap - c1.supportOverlap) >= SPLIT_SUPPORT_TIE_BREAK_MIN;
      if (!pickSeparated && !supportSeparated) {
        return buildAmbiguousResult(
          ref,
          `分裂切點歧義 (SPLIT)：edgePickParam=${ref.edgePickParam} 恰位於至少兩段子邊交界處 (${cutTouching.map((c) => `#${c.index}`).join(', ')})，且無足夠拾取/支撐證據區分，拒絕猜測。`,
          publicCandidates
        );
      }
    }

    if (
      best.pickDistance !== undefined &&
      second?.pickDistance !== undefined &&
      best.pickDistance <= SPLIT_POINT_TIE_EPS &&
      second.pickDistance <= SPLIT_POINT_TIE_EPS
    ) {
      const supportSeparated =
        anySupportInfo &&
        best.supportOverlap !== undefined &&
        second.supportOverlap !== undefined &&
        best.supportOverlap - second.supportOverlap >= SPLIT_SUPPORT_TIE_BREAK_MIN;
      if (!supportSeparated) {
        return buildAmbiguousResult(
          ref,
          `分裂切點歧義 (SPLIT)：pickPoint 同時落於子邊 #${best.index} 與 #${second.index} 交界處 (dist<=${SPLIT_POINT_TIE_EPS}mm)，且無支撐面證據區分，拒絕猜測。`,
          publicCandidates
        );
      }
    }
  }

  // 11. 門檻檢查：無任何候選達標時回報 MISSING
  if (best.score > MAX_TNP_MATCH_SCORE) {
    console.warn(
      `TNPEngine: Rejected low-confidence TNP match for "${ref.persistentId}" (score=${best.score.toFixed(3)} > ${MAX_TNP_MATCH_SCORE}). Status=MISSING.`
    );
    return buildMissingResult(
      ref,
      `最佳候選 #${best.index} 分數 ${best.score.toFixed(3)} 超過信心門檻 MAX_TNP_MATCH_SCORE=${MAX_TNP_MATCH_SCORE}。`,
      publicCandidates
    );
  }

  // 12. 信心差門檻（Ambiguity Margin）檢查：禁止在差距過小時猜測
  if (second && second.score <= MAX_TNP_MATCH_SCORE) {
    const scoreGap = second.score - best.score;
    if (scoreGap < TNP_AMBIGUITY_MARGIN) {
      const pickSepThreshold = Math.max(PICK_SEPARATION_MIN_MM, charLength * PICK_SEPARATION_CHAR_RATIO);
      const pickClearlySeparated =
        ref.pickPoint !== undefined &&
        best.pickDistance !== undefined &&
        second.pickDistance !== undefined &&
        second.pickDistance - best.pickDistance >= pickSepThreshold;
      const paramClearlySeparated =
        ref.edgePickParam !== undefined &&
        best.paramDistance !== undefined &&
        second.paramDistance !== undefined &&
        second.paramDistance - best.paramDistance >= PARAM_SEPARATION_MIN;
      const supportClearlySeparated =
        anySupportInfo &&
        best.supportOverlap !== undefined &&
        second.supportOverlap !== undefined &&
        best.supportOverlap - second.supportOverlap >= SUPPORT_SEPARATION_MIN;
      // 防止短圓柱/放樣環等高周長實體因 effectiveCharLength=2*周長 導致絕對距離 30mm 被誤判為歧義：
      // 僅當第一名為精確幾何吻合且第二名在空間/尺寸/法向上有明確實體位移時放行。
      const exactGeometricMatchSeparated =
        !isSplit &&
        best.centroidDist <= 0.25 &&
        best.normalDiff <= 0.02 &&
        best.score <= 0.06 &&
        (second.centroidDist >= Math.max(1.0, best.centroidDist * 10) ||
          (best.sizeDiff <= 0.02 && second.sizeDiff >= 0.05) ||
          (best.normalDiff <= 0.01 && second.normalDiff >= 0.05));
      const exactSurfacePickSeparated =
        !isSplit &&
        ref.subType === 'FACE' &&
        ref.pickPoint !== undefined &&
        best.pickDistance !== undefined &&
        second.pickDistance !== undefined &&
        best.score <= 0.06 &&
        best.pickDistance <= 0.1 &&
        second.pickDistance >= Math.max(0.5, best.pickDistance * 10);

      if (
        !pickClearlySeparated &&
        !paramClearlySeparated &&
        !supportClearlySeparated &&
        !exactGeometricMatchSeparated &&
        !exactSurfacePickSeparated
      ) {
        return buildAmbiguousResult(
          ref,
          `候選歧義 (gap=${scoreGap.toFixed(3)} < TNP_AMBIGUITY_MARGIN=${TNP_AMBIGUITY_MARGIN})：最佳候選 #${best.index} (score=${best.score.toFixed(3)}) 與次佳候選 #${second.index} (score=${second.score.toFixed(3)}) 無法拉開幾何/拾取差距，拒絕猜測。`,
          publicCandidates
        );
      }
    }
  }

  // 13. 唯一可信命中 -> 更新 ref 並回傳 MATCHED
  const updatedRef = safeUpdateMatchedRef(ref, best.index, best.fp);
  return makeDiagnostics(
    ref,
    'MATCHED',
    {
      resolvedIndex: best.index,
      resolvedShape: best.shape,
      matchScore: best.score,
      updatedRef,
      status: 'MATCHED',
    },
    publicCandidates,
    `成功唯一匹配 ${ref.subType}#${best.index} (score=${best.score.toFixed(3)})。`
  );
}

/**
 * 拓撲命名保護尋回器 (resolveSubShapeRef)
 * 向下相容包裝：無法唯一配對時回傳 null，並同步更新 ref.status 為四分狀態
 * ('MATCHED' | 'AMBIGUOUS' | 'MISSING' | 'DELETED')。
 */
export function resolveSubShapeRef(
  oc: OpenCascadeInstance,
  currentSolid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  scope: OCCTScope,
  evolutionSession?: EvolutionHistorySession,
  options?: ResolveSubShapeOptions
): ResolveSubShapeResult | null {
  const detailed = resolveSubShapeRefDetailed(
    oc,
    currentSolid,
    ref,
    scope,
    evolutionSession,
    options
  );
  if (detailed.status !== 'MATCHED' || !detailed.result) {
    if (detailed.status === 'MISSING' || detailed.status === 'DELETED') {
      safeSetRefStatus(ref, 'DANGLING');
    }
    return null;
  }
  return detailed.result;
}

/**
 * 拓撲命名保護重定位尋回器 (findMatchingSubShape)
 * 封裝 resolveSubShapeRefDetailed，並計算歸一化信心度 (confidence: 0 ~ 1)。
 */
export function findMatchingSubShape(
  oc: OpenCascadeInstance,
  currentSolid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  scope: OCCTScope,
  evolutionSession?: EvolutionHistorySession,
  options?: ResolveSubShapeOptions
): {
  resolvedIndex: number;
  resolvedIndices?: number[];
  resolvedShape: TopoDS_Shape;
  resolvedShapes?: TopoDS_Shape[];
  confidence: number;
  matchScore: number;
  updatedRef: TopoSubShapeRef;
} | null {
  const detailed = resolveSubShapeRefDetailed(
    oc,
    currentSolid,
    ref,
    scope,
    evolutionSession,
    options
  );
  const result = detailed.result;
  if (detailed.status !== 'MATCHED' || !result || result.resolvedShape.IsNull()) {
    return null;
  }
  const confidence = Math.max(0, Math.min(1, 1 - result.matchScore / MAX_TNP_MATCH_SCORE));
  return {
    resolvedIndex: result.resolvedIndex,
    ...(result.resolvedIndices ? { resolvedIndices: result.resolvedIndices } : {}),
    resolvedShape: result.resolvedShape,
    ...(result.resolvedShapes ? { resolvedShapes: result.resolvedShapes } : {}),
    confidence,
    matchScore: result.matchScore,
    updatedRef: result.updatedRef,
  };
}

function formatCandidatesBrief(candidates: readonly ResolveSubShapeCandidate[]): string {
  if (candidates.length === 0) return '';
  const shown = candidates.slice(0, 5).map((c) => {
    const cx = roundStable(c.centroid.x, 2);
    const cy = roundStable(c.centroid.y, 2);
    const cz = roundStable(c.centroid.z, 2);
    return `#${c.index}(score=${c.score.toFixed(3)}, c=(${cx},${cy},${cz}))`;
  });
  const suffix = candidates.length > 5 ? ` ...共${candidates.length}項` : '';
  return ` 候選: [${shown.join(', ')}${suffix}]`;
}

function createStrictTnpError(
  featureLabel: string,
  ref: TopoSubShapeRef,
  detailed: ResolveSubShapeDiagnostics
): Error {
  const kindLabel = ref.subType === 'FACE' ? '表面' : ref.subType === 'EDGE' ? '邊線' : '頂點';
  const candText = formatCandidatesBrief(detailed.candidates);
  const legacyTag = detailed.status === 'DELETED' || detailed.status === 'MISSING' ? ' (DANGLING)' : '';
  return new Error(
    `[TNP:${detailed.status}]${legacyTag} 特徵「${featureLabel}」所參照的${kindLabel} (${ref.persistentId}) 解析失敗：${detailed.reason}${candText}`
  );
}

/**
 * 嚴格拓撲參照解析守衛
 * 當參照為 AMBIGUOUS / DELETED / MISSING 時立即拋出含明確分類前綴的診斷錯誤。
 */
export function requireResolvedSubShape(
  oc: OpenCascadeInstance,
  currentSolid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  featureLabel: string,
  scope: OCCTScope,
  evolutionSession?: EvolutionHistorySession,
  options?: ResolveSubShapeOptions
): ResolveSubShapeResult {
  const detailed = resolveSubShapeRefDetailed(
    oc,
    currentSolid,
    ref,
    scope,
    evolutionSession,
    options
  );
  if (detailed.status !== 'MATCHED' || !detailed.result || detailed.result.resolvedShape.IsNull()) {
    throw createStrictTnpError(featureLabel, ref, detailed);
  }
  return detailed.result;
}

export function requireMatchingSubShape(
  oc: OpenCascadeInstance,
  currentSolid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  featureLabel: string,
  scope: OCCTScope,
  evolutionSession?: EvolutionHistorySession,
  options?: ResolveSubShapeOptions
): {
  resolvedIndex: number;
  resolvedIndices?: number[];
  resolvedShape: TopoDS_Shape;
  resolvedShapes?: TopoDS_Shape[];
  confidence: number;
  matchScore: number;
  updatedRef: TopoSubShapeRef;
} {
  const detailed = resolveSubShapeRefDetailed(
    oc,
    currentSolid,
    ref,
    scope,
    evolutionSession,
    options
  );
  const res = detailed.result;
  if (detailed.status !== 'MATCHED' || !res || res.resolvedShape.IsNull()) {
    throw createStrictTnpError(featureLabel, ref, detailed);
  }
  const confidence = Math.max(0, Math.min(1, 1 - res.matchScore / MAX_TNP_MATCH_SCORE));
  return {
    resolvedIndex: res.resolvedIndex,
    ...(res.resolvedIndices ? { resolvedIndices: res.resolvedIndices } : {}),
    resolvedShape: res.resolvedShape,
    ...(res.resolvedShapes ? { resolvedShapes: res.resolvedShapes } : {}),
    confidence,
    matchScore: res.matchScore,
    updatedRef: res.updatedRef,
  };
}


