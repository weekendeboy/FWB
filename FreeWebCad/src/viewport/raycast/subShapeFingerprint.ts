/**
 * SolidWorks 網格拓撲特徵指紋提取演算法 (TNP 指紋追蹤)
 * File: FreeWebCad/src/viewport/raycast/subShapeFingerprint.ts
 */

import * as THREE from 'three';
import {
  CurveType,
  SurfaceType,
  TnpSelectionIntent,
  TopoFingerprint,
} from '../../types/tnp';
import { Vector3D } from '../../types/math';
import { MeshSolidSubRange } from '../../types/worker-rpc';
import { ModelMeshGroup } from '../RenderPipeline';

export interface SubShapeSelectionMetadataOptions {
  pickPoint?: Vector3D;
  fallbackNormal?: Vector3D;
  solidKey?: string;
  solidSubRanges?: MeshSolidSubRange[];
  selectionIntent?: TnpSelectionIntent;
  isChainSelectionMode?: boolean;
}

export interface SubShapeSelectionMetadata {
  fingerprint: TopoFingerprint;
  pickPoint?: Vector3D;
  edgePickParam?: number;
  sourceSolidKey?: string;
  selectionIntent: TnpSelectionIntent;
  adjacentSupportFaces?: string[];
  incidentEdgeHints?: string[];
}

interface EdgeSeg {
  pA: THREE.Vector3;
  pB: THREE.Vector3;
  dir: THREE.Vector3;
  len: number;
}

interface EdgePolylineData {
  points: THREE.Vector3[];
  cumLengths: number[];
  totalLength: number;
}

interface FaceSummaryInfo {
  faceId: number;
  area: number;
  centroid: THREE.Vector3;
  normal: THREE.Vector3;
  isPlanar: boolean;
  refTriNormal: THREE.Vector3 | null;
  vertexKeys: Set<string>;
  edgeKeys: Set<string>;
}

const QUANTIZE_SCALE = 100; // 0.01 mm 網格空間量化容差
const VERTEX_MATCH_TOL_SQ = 1e-4; // (0.01 mm)^2
const MAX_ADJACENT_FACES = 16;
const MAX_INCIDENT_EDGES = 16;

function toPlainVector3(v: Vector3D): Vector3D {
  return { x: v.x, y: v.y, z: v.z };
}

function roundNum(val: number, digits = 3): number {
  const factor = Math.pow(10, digits);
  const rounded = Math.round(val * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function quantizeCoord(val: number): number {
  const q = Math.round(val * QUANTIZE_SCALE);
  return q === 0 ? 0 : q;
}

function makeVertexKey(p: THREE.Vector3): string {
  return `${quantizeCoord(p.x)},${quantizeCoord(p.y)},${quantizeCoord(p.z)}`;
}

function makeUndirectedEdgeKey(kA: string, kB: string): string {
  return kA < kB ? `${kA}|${kB}` : `${kB}|${kA}`;
}

function readOptionalStringProp(obj: unknown, key: string): string | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  const val = (obj as Record<string, unknown>)[key];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function readSolidRanges(
  group: ModelMeshGroup | undefined,
  explicitRanges?: MeshSolidSubRange[]
): MeshSolidSubRange[] | undefined {
  if (explicitRanges && explicitRanges.length > 0) return explicitRanges;
  const faceRanges = group?.faceMesh?.geometry?.userData?.solidSubRanges as
    | MeshSolidSubRange[]
    | undefined;
  if (faceRanges && faceRanges.length > 0) return faceRanges;
  const groupRanges = group?.userData?.solidSubRanges;
  if (groupRanges && groupRanges.length > 0) return groupRanges;
  return undefined;
}

function resolveSolidKeyForSubShape(
  group: ModelMeshGroup | undefined,
  subType: 'FACE' | 'EDGE' | 'VERTEX',
  localIndex: number,
  adjacentFaceIds: number[],
  options?: SubShapeSelectionMetadataOptions
): string | undefined {
  if (options?.solidKey) return options.solidKey;

  const directSolidKey =
    (subType === 'FACE'
      ? readOptionalStringProp(group?.faceMesh?.geometry?.userData, 'solidKey')
      : subType === 'EDGE'
      ? readOptionalStringProp(group?.edgeLines?.geometry?.userData, 'solidKey')
      : readOptionalStringProp(group?.vertexPoints?.geometry?.userData, 'solidKey')) ??
    readOptionalStringProp(group?.faceMesh?.geometry?.userData, 'solidKey') ??
    readOptionalStringProp(group?.userData, 'solidKey');
  if (directSolidKey) return directSolidKey;

  const solidRanges = readSolidRanges(group, options?.solidSubRanges);
  if (!solidRanges || solidRanges.length === 0) return undefined;

  if (subType === 'FACE') {
    for (const sr of solidRanges) {
      if (sr.faceIndices.includes(localIndex)) {
        return sr.solidKey;
      }
    }
    return undefined;
  }

  for (const adjFaceId of adjacentFaceIds) {
    for (const sr of solidRanges) {
      if (sr.faceIndices.includes(adjFaceId)) {
        return sr.solidKey;
      }
    }
  }
  return undefined;
}

function formatFaceSupportSummary(featureId: string, info: FaceSummaryInfo): string {
  const area = roundNum(info.area, 1);
  if (!info.isPlanar) {
    return `${featureId}:Face:${info.faceId}|type(CURVED)|a(${area})`;
  }
  const nx = roundNum(info.normal.x, 3);
  const ny = roundNum(info.normal.y, 3);
  const nz = roundNum(info.normal.z, 3);
  return `${featureId}:Face:${info.faceId}|n(${nx},${ny},${nz})|a(${area})`;
}

/**
 * 建立實體網格各拓撲面摘要（面積、重心、平均法向、邊界量化鍵）
 */
function buildFaceSummaries(group: ModelMeshGroup | undefined): Map<number, FaceSummaryInfo> {
  const summaries = new Map<number, FaceSummaryInfo>();
  const mesh = group?.faceMesh;
  const geom = mesh?.geometry;
  const faceIdMap = geom?.userData?.faceIdMap as Uint32Array | undefined;
  const posAttr = geom?.getAttribute('position') as THREE.BufferAttribute | undefined;
  const indexAttr = geom?.getIndex();
  if (!mesh || !faceIdMap || !posAttr || !indexAttr) return summaries;

  mesh.updateWorldMatrix(true, false);
  const matrix = mesh.matrixWorld;
  const maxTriByIndex = Math.floor(indexAttr.count / 3);
  const triLimit = Math.min(faceIdMap.length, maxTriByIndex);

  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const cross = new THREE.Vector3();
  const triNormal = new THREE.Vector3();
  const triCentroid = new THREE.Vector3();

  for (let triIdx = 0; triIdx < triLimit; triIdx++) {
    const faceId = faceIdMap[triIdx];
    const i0 = indexAttr.getX(triIdx * 3);
    const i1 = indexAttr.getX(triIdx * 3 + 1);
    const i2 = indexAttr.getX(triIdx * 3 + 2);
    if (i0 >= posAttr.count || i1 >= posAttr.count || i2 >= posAttr.count) continue;

    p0.fromBufferAttribute(posAttr, i0).applyMatrix4(matrix);
    p1.fromBufferAttribute(posAttr, i1).applyMatrix4(matrix);
    p2.fromBufferAttribute(posAttr, i2).applyMatrix4(matrix);

    e1.subVectors(p1, p0);
    e2.subVectors(p2, p0);
    cross.crossVectors(e1, e2);
    const area = cross.length() * 0.5;
    if (area <= 1e-9) continue;
    triNormal.copy(cross).multiplyScalar(1 / (2 * area));

    const k0 = makeVertexKey(p0);
    const k1 = makeVertexKey(p1);
    const k2 = makeVertexKey(p2);

    let info = summaries.get(faceId);
    if (!info) {
      info = {
        faceId,
        area: 0,
        centroid: new THREE.Vector3(),
        normal: new THREE.Vector3(),
        isPlanar: true,
        refTriNormal: null,
        vertexKeys: new Set<string>(),
        edgeKeys: new Set<string>(),
      };
      summaries.set(faceId, info);
    }

    if (!info.refTriNormal) {
      info.refTriNormal = triNormal.clone();
    } else if (info.isPlanar && triNormal.dot(info.refTriNormal) < 0.998) {
      info.isPlanar = false;
    }

    info.area += area;
    triCentroid.copy(p0).add(p1).add(p2).multiplyScalar(1 / 3);
    info.centroid.addScaledVector(triCentroid, area);
    // cross 長度 = 2 * area，直接以 0.5 * cross 累加即為面積加權法向
    info.normal.addScaledVector(cross, 0.5);
    info.vertexKeys.add(k0);
    info.vertexKeys.add(k1);
    info.vertexKeys.add(k2);
    info.edgeKeys.add(makeUndirectedEdgeKey(k0, k1));
    info.edgeKeys.add(makeUndirectedEdgeKey(k1, k2));
    info.edgeKeys.add(makeUndirectedEdgeKey(k2, k0));
  }

  for (const info of summaries.values()) {
    if (info.area > 1e-9) {
      info.centroid.divideScalar(info.area);
    }
    const nLen = info.normal.length();
    if (info.area <= 1e-9 || nLen / info.area < 0.995) {
      info.isPlanar = false;
    }
    if (nLen > 1e-9) {
      info.normal.divideScalar(nLen);
    } else {
      info.normal.set(0, 0, 1);
    }
  }

  return summaries;
}

function collectAdjacentFacesForFace(
  featureId: string,
  targetFaceId: number,
  summaries: Map<number, FaceSummaryInfo>
): { ids: number[]; labels: string[] } {
  const target = summaries.get(targetFaceId);
  if (!target) return { ids: [], labels: [] };

  const edgeSharedIds: number[] = [];
  const vertexSharedIds: number[] = [];

  for (const [faceId, info] of summaries.entries()) {
    if (faceId === targetFaceId) continue;

    let sharesEdge = false;
    for (const ek of target.edgeKeys) {
      if (info.edgeKeys.has(ek)) {
        sharesEdge = true;
        break;
      }
    }
    if (sharesEdge) {
      edgeSharedIds.push(faceId);
      continue;
    }

    let sharedVertCount = 0;
    for (const vk of target.vertexKeys) {
      if (info.vertexKeys.has(vk)) {
        sharedVertCount += 1;
        if (sharedVertCount >= 2) {
          break;
        }
      }
    }
    if (sharedVertCount >= 2) {
      edgeSharedIds.push(faceId);
    } else if (sharedVertCount === 1) {
      vertexSharedIds.push(faceId);
    }
  }

  const chosen = edgeSharedIds.length > 0 ? edgeSharedIds : vertexSharedIds;
  chosen.sort((a, b) => a - b);
  const limited = chosen.slice(0, MAX_ADJACENT_FACES);
  const labels = limited
    .map((id) => summaries.get(id))
    .filter((info): info is FaceSummaryInfo => info !== undefined)
    .map((info) => formatFaceSupportSummary(featureId, info));

  return { ids: limited, labels };
}

function collectAdjacentFacesForEdge(
  featureId: string,
  edgeSegs: EdgeSeg[],
  summaries: Map<number, FaceSummaryInfo>
): { ids: number[]; labels: string[] } {
  if (edgeSegs.length === 0 || summaries.size === 0) return { ids: [], labels: [] };

  const edgeVertexKeys = new Set<string>();
  const edgeSegKeys = new Set<string>();
  for (const seg of edgeSegs) {
    const kA = makeVertexKey(seg.pA);
    const kB = makeVertexKey(seg.pB);
    edgeVertexKeys.add(kA);
    edgeVertexKeys.add(kB);
    edgeSegKeys.add(makeUndirectedEdgeKey(kA, kB));
  }

  const strongMatches: number[] = [];
  const fallbackMatches: number[] = [];

  for (const [faceId, info] of summaries.entries()) {
    let sharedSeg = false;
    for (const ek of edgeSegKeys) {
      if (info.edgeKeys.has(ek)) {
        sharedSeg = true;
        break;
      }
    }
    if (sharedSeg) {
      strongMatches.push(faceId);
      continue;
    }

    let sharedVerts = 0;
    for (const vk of edgeVertexKeys) {
      if (info.vertexKeys.has(vk)) {
        sharedVerts += 1;
        if (sharedVerts >= 2) break;
      }
    }
    if (sharedVerts >= 2) {
      strongMatches.push(faceId);
    } else if (sharedVerts === 1) {
      fallbackMatches.push(faceId);
    }
  }

  const chosen = strongMatches.length > 0 ? strongMatches : fallbackMatches;
  chosen.sort((a, b) => a - b);
  const limited = chosen.slice(0, MAX_ADJACENT_FACES);
  const labels = limited
    .map((id) => summaries.get(id))
    .filter((info): info is FaceSummaryInfo => info !== undefined)
    .map((info) => formatFaceSupportSummary(featureId, info));

  return { ids: limited, labels };
}

function collectAdjacentFacesForVertex(
  featureId: string,
  vertexWorld: THREE.Vector3,
  group: ModelMeshGroup | undefined,
  summaries: Map<number, FaceSummaryInfo>
): { ids: number[]; labels: string[] } {
  if (summaries.size === 0) return { ids: [], labels: [] };
  const vKey = makeVertexKey(vertexWorld);
  const matchedSet = new Set<number>();

  for (const [faceId, info] of summaries.entries()) {
    if (info.vertexKeys.has(vKey)) {
      matchedSet.add(faceId);
    }
  }

  // 量化邊界補檢：若頂點正好落在網格量化格線交界，執行距離容差掃描
  if (matchedSet.size === 0 && group?.faceMesh) {
    const mesh = group.faceMesh;
    const geom = mesh.geometry;
    const faceIdMap = geom?.userData?.faceIdMap as Uint32Array | undefined;
    const posAttr = geom?.getAttribute('position') as THREE.BufferAttribute | undefined;
    const indexAttr = geom?.getIndex();
    if (faceIdMap && posAttr && indexAttr) {
      mesh.updateWorldMatrix(true, false);
      const matrix = mesh.matrixWorld;
      const triLimit = Math.min(faceIdMap.length, Math.floor(indexAttr.count / 3));
      const p = new THREE.Vector3();
      for (let triIdx = 0; triIdx < triLimit; triIdx++) {
        const faceId = faceIdMap[triIdx];
        if (matchedSet.has(faceId)) continue;
        for (let k = 0; k < 3; k++) {
          const vi = indexAttr.getX(triIdx * 3 + k);
          if (vi >= posAttr.count) continue;
          p.fromBufferAttribute(posAttr, vi).applyMatrix4(matrix);
          if (p.distanceToSquared(vertexWorld) <= VERTEX_MATCH_TOL_SQ) {
            matchedSet.add(faceId);
            break;
          }
        }
      }
    }
  }

  const chosen = Array.from(matchedSet).sort((a, b) => a - b).slice(0, MAX_ADJACENT_FACES);
  const labels = chosen
    .map((id) => summaries.get(id))
    .filter((info): info is FaceSummaryInfo => info !== undefined)
    .map((info) => formatFaceSupportSummary(featureId, info));

  return { ids: chosen, labels };
}

function buildEdgePolyline(segs: EdgeSeg[]): EdgePolylineData | null {
  if (segs.length === 0) return null;
  const points: THREE.Vector3[] = [segs[0].pA.clone(), segs[0].pB.clone()];
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i];
    const last = points[points.length - 1];
    if (last.distanceToSquared(seg.pA) < 1e-6) {
      points.push(seg.pB.clone());
    } else if (last.distanceToSquared(seg.pB) < 1e-6) {
      points.push(seg.pA.clone());
    } else {
      points.push(seg.pA.clone(), seg.pB.clone());
    }
  }

  const cumLengths: number[] = [0];
  let totalLength = 0;
  for (let i = 1; i < points.length; i++) {
    totalLength += points[i - 1].distanceTo(points[i]);
    cumLengths.push(totalLength);
  }
  return { points, cumLengths, totalLength };
}

function projectPointToEdgeParam(segs: EdgeSeg[], pickPoint: Vector3D): number | undefined {
  const polyline = buildEdgePolyline(segs);
  if (!polyline || polyline.points.length < 2 || polyline.totalLength <= 1e-9) {
    return undefined;
  }

  const target = new THREE.Vector3(pickPoint.x, pickPoint.y, pickPoint.z);
  const ab = new THREE.Vector3();
  const ap = new THREE.Vector3();
  const proj = new THREE.Vector3();

  let bestDistSq = Infinity;
  let bestArcDist = 0;

  for (let i = 1; i < polyline.points.length; i++) {
    const a = polyline.points[i - 1];
    const b = polyline.points[i];
    ab.subVectors(b, a);
    const lenSq = ab.lengthSq();
    let t = 0;
    if (lenSq > 1e-12) {
      ap.subVectors(target, a);
      t = Math.max(0, Math.min(1, ap.dot(ab) / lenSq));
    }
    proj.copy(a).addScaledVector(ab, t);
    const distSq = proj.distanceToSquared(target);
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      const segLen = polyline.cumLengths[i] - polyline.cumLengths[i - 1];
      bestArcDist = polyline.cumLengths[i - 1] + t * segLen;
    }
  }

  const u = Math.max(0, Math.min(1, bestArcDist / polyline.totalLength));
  return roundNum(u, 4);
}

function classifyEdgeSegments(segs: EdgeSeg[]): {
  curveType?: CurveType;
  normalOrDirection?: Vector3D;
} {
  if (segs.length === 0) return {};

  const refDir = segs[0].dir;
  let maxAngleDev = 0;
  for (let i = 1; i < segs.length; i++) {
    const absDot = Math.min(1, Math.abs(segs[i].dir.dot(refDir)));
    const angle = Math.acos(absDot);
    if (angle > maxAngleDev) {
      maxAngleDev = angle;
    }
  }

  const isCollinear = maxAngleDev < 1e-2;
  const firstPt = segs[0].pA;
  const lastPt = segs[segs.length - 1].pB;
  const isClosed = firstPt.distanceTo(lastPt) < 1e-3;

  let curveType: CurveType | undefined;
  let normalOrDirection: Vector3D | undefined;

  if (isCollinear && segs.length <= 2) {
    curveType = 'LINE';
    const chord = new THREE.Vector3().subVectors(lastPt, firstPt);
    const chordLen = chord.length();
    const unit = chordLen > 1e-9 ? chord.divideScalar(chordLen) : refDir;
    normalOrDirection = { x: unit.x, y: unit.y, z: unit.z };
  } else if (!isCollinear) {
    // 採樣有序頂點，驗證是否共面且等半徑（圓弧或封閉圓）
    const samplePts: THREE.Vector3[] = [firstPt];
    for (const seg of segs) {
      samplePts.push(seg.pB);
    }

    let fittedNormal: THREE.Vector3 | null = null;
    let isCircular = false;

    if (samplePts.length >= 3) {
      const idx0 = 0;
      const idx1 = isClosed
        ? Math.floor(samplePts.length / 3)
        : Math.floor((samplePts.length - 1) / 2);
      const idx2 = isClosed
        ? Math.floor((2 * samplePts.length) / 3)
        : samplePts.length - 1;

      const q0 = samplePts[idx0];
      const q1 = samplePts[idx1];
      const q2 = samplePts[idx2];

      const a = new THREE.Vector3().subVectors(q1, q0);
      const b = new THREE.Vector3().subVectors(q2, q0);
      const crossAB = new THREE.Vector3().crossVectors(a, b);
      const crossLenSq = crossAB.lengthSq();

      if (crossLenSq > 1e-12) {
        fittedNormal = crossAB.clone().normalize();
        const term1 = new THREE.Vector3().crossVectors(crossAB, a).multiplyScalar(b.lengthSq());
        const term2 = new THREE.Vector3().crossVectors(b, crossAB).multiplyScalar(a.lengthSq());
        const center = q0.clone().add(term1.add(term2).divideScalar(2 * crossLenSq));
        const radius = center.distanceTo(q0);

        if (radius > 1e-6) {
          const planeTol = Math.max(1e-2, radius * 1e-3);
          const radialTol = Math.max(1e-2, radius * 1e-2);
          let maxPlaneErr = 0;
          let maxRadialErr = 0;
          const rel = new THREE.Vector3();

          for (const pt of samplePts) {
            rel.subVectors(pt, q0);
            const planeErr = Math.abs(rel.dot(fittedNormal));
            const radialErr = Math.abs(pt.distanceTo(center) - radius);
            if (planeErr > maxPlaneErr) maxPlaneErr = planeErr;
            if (radialErr > maxRadialErr) maxRadialErr = radialErr;
          }

          if (maxPlaneErr <= planeTol && maxRadialErr <= radialTol) {
            isCircular = true;
          }
        }
      }
    }

    if (isCircular) {
      curveType = 'CIRCLE';
    }

    if (isClosed && fittedNormal) {
      normalOrDirection = {
        x: fittedNormal.x,
        y: fittedNormal.y,
        z: fittedNormal.z,
      };
    } else {
      const chord = new THREE.Vector3().subVectors(lastPt, firstPt);
      const chordLen = chord.length();
      if (chordLen > 1e-9) {
        chord.divideScalar(chordLen);
        normalOrDirection = { x: chord.x, y: chord.y, z: chord.z };
      } else if (fittedNormal) {
        normalOrDirection = {
          x: fittedNormal.x,
          y: fittedNormal.y,
          z: fittedNormal.z,
        };
      }
    }
  } else {
    // 共線但超過 2 條細分線段：不強制指定型別，交由 Worker TNPEngine 判別
    const chord = new THREE.Vector3().subVectors(lastPt, firstPt);
    const chordLen = chord.length();
    const unit = chordLen > 1e-9 ? chord.divideScalar(chordLen) : refDir;
    normalOrDirection = { x: unit.x, y: unit.y, z: unit.z };
  }

  return { curveType, normalOrDirection };
}

function collectIncidentEdgeHintsForVertex(
  vertexWorld: THREE.Vector3,
  group: ModelMeshGroup | undefined
): { hints: string[]; meanDirection?: Vector3D } {
  const lines = group?.edgeLines;
  const geom = lines?.geometry;
  const edgeIdMap = geom?.userData?.edgeIdMap as Uint32Array | undefined;
  const posAttr = geom?.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!lines || !edgeIdMap || !posAttr) {
    return { hints: [] };
  }

  lines.updateWorldMatrix(true, false);
  const matrix = lines.matrixWorld;
  const segLimit = Math.min(edgeIdMap.length, Math.floor(posAttr.count / 2));

  const segsByEdge = new Map<number, EdgeSeg[]>();
  const lengthsByEdge = new Map<number, number>();

  for (let segIdx = 0; segIdx < segLimit; segIdx++) {
    const edgeId = edgeIdMap[segIdx];
    const pA = new THREE.Vector3().fromBufferAttribute(posAttr, segIdx * 2).applyMatrix4(matrix);
    const pB = new THREE.Vector3().fromBufferAttribute(posAttr, segIdx * 2 + 1).applyMatrix4(matrix);
    const diff = new THREE.Vector3().subVectors(pB, pA);
    const len = diff.length();
    if (len <= 1e-9) continue;

    const dir = diff.clone().divideScalar(len);
    let list = segsByEdge.get(edgeId);
    if (!list) {
      list = [];
      segsByEdge.set(edgeId, list);
    }
    list.push({ pA, pB, dir, len });
    lengthsByEdge.set(edgeId, (lengthsByEdge.get(edgeId) ?? 0) + len);
  }

  const incident: Array<{ edgeId: number; hint: string; dir: THREE.Vector3 }> = [];
  const dirSum = new THREE.Vector3();

  for (const [edgeId, segs] of segsByEdge.entries()) {
    let outgoingDir: THREE.Vector3 | null = null;
    const firstSeg = segs[0];
    const lastSeg = segs[segs.length - 1];

    if (firstSeg.pA.distanceToSquared(vertexWorld) <= VERTEX_MATCH_TOL_SQ) {
      outgoingDir = firstSeg.dir.clone();
    } else if (lastSeg.pB.distanceToSquared(vertexWorld) <= VERTEX_MATCH_TOL_SQ) {
      outgoingDir = lastSeg.dir.clone().negate();
    } else {
      for (const seg of segs) {
        if (seg.pA.distanceToSquared(vertexWorld) <= VERTEX_MATCH_TOL_SQ) {
          outgoingDir = seg.dir.clone();
          break;
        }
        if (seg.pB.distanceToSquared(vertexWorld) <= VERTEX_MATCH_TOL_SQ) {
          outgoingDir = seg.dir.clone().negate();
          break;
        }
      }
    }

    if (!outgoingDir) continue;
    const totalLen = lengthsByEdge.get(edgeId) ?? 0;
    const { curveType } = classifyEdgeSegments(segs);
    const curveTag = curveType ?? 'CURVE';
    const dx = roundNum(outgoingDir.x, 3);
    const dy = roundNum(outgoingDir.y, 3);
    const dz = roundNum(outgoingDir.z, 3);
    const lenRounded = roundNum(totalLen, 2);

    dirSum.add(outgoingDir);
    incident.push({
      edgeId,
      dir: outgoingDir,
      hint: `E:${edgeId}|dir(${dx},${dy},${dz})|len(${lenRounded})|type(${curveTag})`,
    });
  }

  incident.sort((a, b) => a.edgeId - b.edgeId);
  const limited = incident.slice(0, MAX_INCIDENT_EDGES);

  let meanDirection: Vector3D | undefined;
  if (limited.length > 0) {
    if (dirSum.lengthSq() > 1e-9) {
      dirSum.normalize();
      meanDirection = { x: dirSum.x, y: dirSum.y, z: dirSum.z };
    } else {
      const firstDir = limited[0].dir;
      meanDirection = { x: firstDir.x, y: firstDir.y, z: firstDir.z };
    }
  }

  return {
    hints: limited.map((item) => item.hint),
    meanDirection,
  };
}

/**
 * 依據 Three.js 實體網格提取完整選取意圖與拓撲中繼資料（嚴禁引入 opencascade.js）
 */
export function computeMeshSubShapeSelectionMetadata(
  group: ModelMeshGroup,
  subType: 'FACE' | 'EDGE' | 'VERTEX',
  localIndex: number,
  options?: SubShapeSelectionMetadataOptions
): SubShapeSelectionMetadata {
  const featureId = group?.userData?.featureId || 'unknown';
  const selectionIntent: TnpSelectionIntent =
    options?.selectionIntent ?? (options?.isChainSelectionMode ? 'CHAIN' : 'SINGLE');
  const fallbackPoint = options?.pickPoint;
  const fallbackNormal = options?.fallbackNormal;

  if (subType === 'FACE') {
    const mesh = group?.faceMesh;
    const geom = mesh?.geometry;
    const faceIdMap = geom?.userData?.faceIdMap as Uint32Array | undefined;
    const posAttr = geom?.getAttribute('position') as THREE.BufferAttribute | undefined;
    const indexAttr = geom?.getIndex();
    const faceSummaries = buildFaceSummaries(group);
    const adj = collectAdjacentFacesForFace(featureId, localIndex, faceSummaries);
    const adjacentSupportFaces = adj.labels.length > 0 ? adj.labels : undefined;
    const sourceSolidKey = resolveSolidKeyForSubShape(group, 'FACE', localIndex, adj.ids, options);

    if (mesh && faceIdMap && posAttr && indexAttr) {
      mesh.updateWorldMatrix(true, false);
      const matrix = mesh.matrixWorld;
      const maxTriByIndex = Math.floor(indexAttr.count / 3);
      const triLimit = Math.min(faceIdMap.length, maxTriByIndex);

      const p0 = new THREE.Vector3();
      const p1 = new THREE.Vector3();
      const p2 = new THREE.Vector3();
      const e1 = new THREE.Vector3();
      const e2 = new THREE.Vector3();
      const cross = new THREE.Vector3();
      const weightedCentroid = new THREE.Vector3();
      const weightedNormal = new THREE.Vector3();
      let totalArea = 0;

      const triNormals: THREE.Vector3[] = [];

      for (let triIdx = 0; triIdx < triLimit; triIdx++) {
        if (faceIdMap[triIdx] !== localIndex) continue;

        const i0 = indexAttr.getX(triIdx * 3);
        const i1 = indexAttr.getX(triIdx * 3 + 1);
        const i2 = indexAttr.getX(triIdx * 3 + 2);
        if (i0 >= posAttr.count || i1 >= posAttr.count || i2 >= posAttr.count) continue;

        p0.fromBufferAttribute(posAttr, i0).applyMatrix4(matrix);
        p1.fromBufferAttribute(posAttr, i1).applyMatrix4(matrix);
        p2.fromBufferAttribute(posAttr, i2).applyMatrix4(matrix);

        e1.subVectors(p1, p0);
        e2.subVectors(p2, p0);
        cross.crossVectors(e1, e2);
        const area = cross.length() * 0.5;
        if (area <= 1e-9) continue;

        const triNorm = cross.clone().normalize();
        triNormals.push(triNorm);

        totalArea += area;
        const triCentroid = p0.clone().add(p1).add(p2).multiplyScalar(1 / 3);
        weightedCentroid.addScaledVector(triCentroid, area);
        weightedNormal.addScaledVector(triNorm, area);
      }

      if (totalArea > 1e-9) {
        weightedCentroid.divideScalar(totalArea);
        const normalLen = weightedNormal.length();
        const meanNormal =
          normalLen > 1e-9
            ? weightedNormal.divideScalar(normalLen)
            : new THREE.Vector3(0, 0, 1);

        let maxAngleDev = 0;
        for (const tn of triNormals) {
          const dot = Math.min(1, Math.max(-1, tn.dot(meanNormal)));
          const angle = Math.acos(dot);
          if (angle > maxAngleDev) {
            maxAngleDev = angle;
          }
        }

        let surfaceType: SurfaceType | undefined = undefined;
        if (maxAngleDev < 0.05) {
          surfaceType = 'PLANE';
        }

        const centroid = {
          x: weightedCentroid.x,
          y: weightedCentroid.y,
          z: weightedCentroid.z,
        };
        const fingerprint: TopoFingerprint = {
          surfaceType,
          areaOrLength: totalArea,
          centroid,
          normalOrDirection: {
            x: meanNormal.x,
            y: meanNormal.y,
            z: meanNormal.z,
          },
          adjacentSubShapeHashes: [],
          ...(adjacentSupportFaces ? { adjacentSupportFaces } : {}),
        };

        return {
          fingerprint,
          pickPoint: fallbackPoint ? toPlainVector3(fallbackPoint) : { ...centroid },
          sourceSolidKey,
          selectionIntent,
          adjacentSupportFaces,
        };
      }
    }

    const centroid = fallbackPoint ? toPlainVector3(fallbackPoint) : { x: 0, y: 0, z: 0 };
    const fingerprint: TopoFingerprint = {
      surfaceType: 'PLANE',
      areaOrLength: 0,
      centroid,
      normalOrDirection: fallbackNormal ? toPlainVector3(fallbackNormal) : { x: 0, y: 0, z: 1 },
      adjacentSubShapeHashes: [],
      ...(adjacentSupportFaces ? { adjacentSupportFaces } : {}),
    };

    return {
      fingerprint,
      pickPoint: fallbackPoint ? toPlainVector3(fallbackPoint) : { ...centroid },
      sourceSolidKey,
      selectionIntent,
      adjacentSupportFaces,
    };
  }

  if (subType === 'EDGE') {
    const lines = group?.edgeLines;
    const geom = lines?.geometry;
    const edgeIdMap = geom?.userData?.edgeIdMap as Uint32Array | undefined;
    const posAttr = geom?.getAttribute('position') as THREE.BufferAttribute | undefined;

    if (lines && edgeIdMap && posAttr) {
      lines.updateWorldMatrix(true, false);
      const matrix = lines.matrixWorld;
      const maxSegByIndex = Math.floor(posAttr.count / 2);
      const segLimit = Math.min(edgeIdMap.length, maxSegByIndex);

      const segs: EdgeSeg[] = [];
      const weightedCentroid = new THREE.Vector3();
      let totalLength = 0;

      for (let segIdx = 0; segIdx < segLimit; segIdx++) {
        if (edgeIdMap[segIdx] !== localIndex) continue;

        const pA = new THREE.Vector3().fromBufferAttribute(posAttr, segIdx * 2).applyMatrix4(matrix);
        const pB = new THREE.Vector3().fromBufferAttribute(posAttr, segIdx * 2 + 1).applyMatrix4(matrix);
        const diff = new THREE.Vector3().subVectors(pB, pA);
        const len = diff.length();
        if (len <= 1e-9) continue;

        const dir = diff.clone().divideScalar(len);
        segs.push({ pA, pB, dir, len });

        totalLength += len;
        weightedCentroid.x += (pA.x + pB.x) * 0.5 * len;
        weightedCentroid.y += (pA.y + pB.y) * 0.5 * len;
        weightedCentroid.z += (pA.z + pB.z) * 0.5 * len;
      }

      if (segs.length > 0 && totalLength > 1e-9) {
        weightedCentroid.divideScalar(totalLength);

        const { curveType, normalOrDirection } = classifyEdgeSegments(segs);
        const faceSummaries = buildFaceSummaries(group);
        const adj = collectAdjacentFacesForEdge(featureId, segs, faceSummaries);
        const adjacentSupportFaces = adj.labels.length > 0 ? adj.labels : undefined;
        const sourceSolidKey = resolveSolidKeyForSubShape(group, 'EDGE', localIndex, adj.ids, options);
        const edgePickParam = fallbackPoint ? projectPointToEdgeParam(segs, fallbackPoint) : undefined;

        const centroid = {
          x: weightedCentroid.x,
          y: weightedCentroid.y,
          z: weightedCentroid.z,
        };
        const resolvedNormal =
          normalOrDirection ?? (fallbackNormal ? toPlainVector3(fallbackNormal) : undefined);

        const fingerprint: TopoFingerprint = {
          curveType,
          areaOrLength: totalLength,
          centroid,
          normalOrDirection: resolvedNormal,
          adjacentSubShapeHashes: [],
          ...(adjacentSupportFaces ? { adjacentSupportFaces } : {}),
        };

        return {
          fingerprint,
          pickPoint: fallbackPoint ? toPlainVector3(fallbackPoint) : { ...centroid },
          edgePickParam,
          sourceSolidKey,
          selectionIntent,
          adjacentSupportFaces,
        };
      }
    }

    const centroid = fallbackPoint ? toPlainVector3(fallbackPoint) : { x: 0, y: 0, z: 0 };
    const sourceSolidKey = resolveSolidKeyForSubShape(group, 'EDGE', localIndex, [], options);
    const fingerprint: TopoFingerprint = {
      curveType: undefined,
      areaOrLength: 0,
      centroid,
      normalOrDirection: fallbackNormal ? toPlainVector3(fallbackNormal) : undefined,
      adjacentSubShapeHashes: [],
    };
    return {
      fingerprint,
      pickPoint: fallbackPoint ? toPlainVector3(fallbackPoint) : { ...centroid },
      sourceSolidKey,
      selectionIntent,
    };
  }

  // VERTEX
  const points = group?.vertexPoints;
  const posAttr = points?.geometry?.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (points && posAttr && localIndex >= 0 && localIndex < posAttr.count) {
    points.updateWorldMatrix(true, false);
    const v = new THREE.Vector3().fromBufferAttribute(posAttr, localIndex).applyMatrix4(points.matrixWorld);
    const faceSummaries = buildFaceSummaries(group);
    const adj = collectAdjacentFacesForVertex(featureId, v, group, faceSummaries);
    const adjacentSupportFaces = adj.labels.length > 0 ? adj.labels : undefined;
    const edgeInfo = collectIncidentEdgeHintsForVertex(v, group);
    const incidentEdgeHints = edgeInfo.hints.length > 0 ? edgeInfo.hints : undefined;
    const sourceSolidKey = resolveSolidKeyForSubShape(group, 'VERTEX', localIndex, adj.ids, options);

    let normalOrDirection: Vector3D | undefined;
    if (fallbackNormal) {
      normalOrDirection = toPlainVector3(fallbackNormal);
    } else if (edgeInfo.meanDirection) {
      normalOrDirection = edgeInfo.meanDirection;
    } else if (adj.ids.length > 0) {
      const avgNorm = new THREE.Vector3();
      for (const fId of adj.ids) {
        const info = faceSummaries.get(fId);
        if (info) avgNorm.add(info.normal);
      }
      if (avgNorm.lengthSq() > 1e-9) {
        avgNorm.normalize();
        normalOrDirection = { x: avgNorm.x, y: avgNorm.y, z: avgNorm.z };
      }
    }

    const centroid = { x: v.x, y: v.y, z: v.z };
    const fingerprint: TopoFingerprint = {
      areaOrLength: 0,
      centroid,
      ...(normalOrDirection ? { normalOrDirection } : {}),
      adjacentSubShapeHashes: [],
      ...(adjacentSupportFaces ? { adjacentSupportFaces } : {}),
      ...(incidentEdgeHints ? { incidentEdgeHints } : {}),
    };

    return {
      fingerprint,
      pickPoint: fallbackPoint ? toPlainVector3(fallbackPoint) : { ...centroid },
      sourceSolidKey,
      selectionIntent,
      adjacentSupportFaces,
      incidentEdgeHints,
    };
  }

  const centroid = fallbackPoint ? toPlainVector3(fallbackPoint) : { x: 0, y: 0, z: 0 };
  const sourceSolidKey = resolveSolidKeyForSubShape(group, 'VERTEX', localIndex, [], options);
  const fingerprint: TopoFingerprint = {
    areaOrLength: 0,
    centroid,
    ...(fallbackNormal ? { normalOrDirection: toPlainVector3(fallbackNormal) } : {}),
    adjacentSubShapeHashes: [],
  };
  return {
    fingerprint,
    pickPoint: fallbackPoint ? toPlainVector3(fallbackPoint) : { ...centroid },
    sourceSolidKey,
    selectionIntent,
  };
}

/**
 * 依據 Three.js 實體網格與幾何資訊提取拓撲次級幾何指紋 (面積/長度/質心/法向/曲線類型)
 */
export function computeMeshSubShapeFingerprint(
  group: ModelMeshGroup,
  subType: 'FACE' | 'EDGE' | 'VERTEX',
  localIndex: number,
  fallbackPoint?: Vector3D,
  fallbackNormal?: Vector3D
): TopoFingerprint {
  return computeMeshSubShapeSelectionMetadata(group, subType, localIndex, {
    pickPoint: fallbackPoint,
    fallbackNormal,
  }).fingerprint;
}

