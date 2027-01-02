/**
 * Headless Geometry Transaction Pipeline — Batch 6 模具分析與分模引擎
 * File: FreeWebCad/src/workers/cad/headless/moldEngine.ts
 *
 * 提供 3 項 100% 純前端 OCCT WASM 模具 JSON 操作：
 *   1. PARTING_LINE    — 沿拔模方向自動辨識分模邊線、面分類 (CORE/CAVITY/VERTICAL/STRADDLE)、閉合性與共面性
 *   2. PARTING_SURFACE — 建構平面或階梯/規則延伸分模曲面並回報面積/包圍盒/拓撲指標
 *   3. CORE_CAVITY     — 建立包覆模仁毛胚，扣除零件並沿分模面拆分為型芯(Core)與型腔(Cavity)，驗證水密與體積守恆
 *
 * 所有暫存 OCCT 物件一律由本地 OCCTScope 於 finally 自動逆序釋放。
 */

import type { PartBody } from '../../../types/document';
import type {
  HeadlessCoreCavityOperation,
  HeadlessDraftPullDirectionSpec,
  HeadlessErrorCode,
  HeadlessFeatureTargetRef,
  HeadlessPartingLineOperation,
  HeadlessPartingSurfaceOperation,
  HeadlessRevisionId,
  HeadlessTransactionResult,
  SemanticResolveOutcome,
  SemanticTopoSelector,
} from '../../../types/headless';
import type { BoundingBox3D, Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Shape,
} from '../../../types/occ';
import type { TopoSubShapeRef } from '../../../types/tnp';
import {
  addVec,
  crossVec,
  dotVec,
  normalizeVec,
  scaleVec,
  subVec,
} from '../../../utils/sketchPlaneMath';
import { OCCTScope } from '../OCCTScope';
import { getOcctEnumToken } from '../occtCompat';
import { cutShapes, extractSolidsFromShape } from '../operations/booleanOps';
import { computeBBoxInfo, type EdgeGeomInfo } from '../operations/draft/draftGeometryProbe';
import {
  buildPartingSheetFromEdges,
  buildPlanarBlade,
  splitSolidWithCuttingTool,
} from '../operations/draft/draftPartingCutBuilder';
import { buildSubShapeIndex } from '../operations/tesselate';
import { createTopoSubShapeRef } from '../TNPEngine';
import {
  buildDatumEvalContextFromFeatures,
  formatErrorMessage,
  resolveHeadlessAxisRef,
  resolveHeadlessPlaneToDatumRef,
  resolveSingleTopoSelector,
} from './adapters/datumGeometryHelper';
import { extractBRepEvidence } from './brepEvidence';
import { resolveSemanticSelectors } from './semanticTopoResolver';

export interface HeadlessMoldExecutionContext {
  oc: OpenCascadeInstance;
  targetBody: PartBody;
  currentRevision: HeadlessRevisionId;
  commandId: string;
  baseRevision: HeadlessRevisionId;
  mode: 'PREVIEW' | 'COMMIT';
  resolveBaseSolid: (body: PartBody) => { featureId: string; shape: TopoDS_Shape } | null;
  getFeatureShape: (featureId: string) => TopoDS_Shape | undefined;
}

type MoldOpType = 'PARTING_LINE' | 'PARTING_SURFACE' | 'CORE_CAVITY';
type MoldFaceSide = 'CAVITY' | 'CORE' | 'VERTICAL' | 'STRADDLE';

function cleanNum(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Object.is(v, -0) ? 0 : Number(v.toFixed(6));
}

function cleanVec(v: Vector3D): Vector3D {
  return { x: cleanNum(v.x), y: cleanNum(v.y), z: cleanNum(v.z) };
}

function moldError(
  ctx: HeadlessMoldExecutionContext,
  operationType: MoldOpType,
  code: HeadlessErrorCode,
  message: string,
  resolvedTargets?: SemanticResolveOutcome[]
): HeadlessTransactionResult {
  return {
    ok: false,
    mode: ctx.mode,
    commandId: ctx.commandId,
    operationType,
    baseRevision: ctx.baseRevision,
    newRevision: ctx.currentRevision,
    ...(resolvedTargets && resolvedTargets.length > 0 ? { resolvedTargets } : {}),
    error: { code, message },
    rolledBack: false,
  };
}

function resolveMoldSolid(
  ctx: HeadlessMoldExecutionContext,
  featureRef: HeadlessFeatureTargetRef | undefined,
  label: string
):
  | { ok: true; featureId: string; shape: TopoDS_Shape }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  if (featureRef === undefined) {
    const base = ctx.resolveBaseSolid(ctx.targetBody);
    if (!base) {
      return {
        ok: false,
        code: 'BASE_SOLID_MISSING',
        message: `${label}: no valid solid shape available in body "${ctx.targetBody.id}".`,
      };
    }
    return { ok: true, featureId: base.featureId, shape: base.shape };
  }
  if (typeof featureRef !== 'string') {
    return {
      ok: false,
      code: 'REF_RESOLUTION_ERROR',
      message: `${label}: unresolved $ref "${featureRef.$ref}".`,
    };
  }
  const feat = ctx.targetBody.features.find((f) => f.id === featureRef && !f.isSuppressed);
  if (!feat) {
    return {
      ok: false,
      code: 'FEATURE_NOT_FOUND',
      message: `${label}: active feature "${featureRef}" not found.`,
    };
  }
  const shape = ctx.getFeatureShape(feat.id);
  if (!shape || shape.IsNull()) {
    return {
      ok: false,
      code: 'BASE_SOLID_MISSING',
      message: `${label}: feature "${featureRef}" has no valid shape in ShapeRegistry.`,
    };
  }
  return { ok: true, featureId: feat.id, shape };
}

function resolveMoldPullDir(
  ctx: HeadlessMoldExecutionContext,
  spec: HeadlessDraftPullDirectionSpec,
  reverse: boolean | undefined,
  targetSolid: TopoDS_Shape,
  targetFeatureId: string,
  datumCtx: ReturnType<typeof buildDatumEvalContextFromFeatures>,
  label: string,
  outcomesOut: SemanticResolveOutcome[]
): { ok: true; direction: Vector3D } | { ok: false; code: HeadlessErrorCode; message: string } {
  let rawDir: Vector3D;
  if (spec.kind === 'AXIS_VECTOR' || spec.kind === 'DATUM_LINE' || spec.kind === 'EDGE') {
    let edgeRef: TopoSubShapeRef | undefined;
    if (spec.kind === 'EDGE') {
      const sel = resolveSingleTopoSelector({
        oc: ctx.oc,
        baseShape: targetSolid,
        baseFeatureId: targetFeatureId,
        selector: spec.selector,
        expectedSubType: 'EDGE',
        label,
      });
      outcomesOut.push(...sel.outcomes);
      if (!sel.ok) return { ok: false, code: sel.errorCode, message: sel.errorMessage };
      edgeRef = sel.ref;
    }
    const axisRes = resolveHeadlessAxisRef({
      ref: spec,
      ctx: datumCtx,
      resolvedEdgeRef: edgeRef,
      label,
    });
    if (!axisRes.ok) {
      return {
        ok: false,
        code: axisRes.code === 'DATUM_PARAMS_INVALID' ? 'MOLD_PARAMS_INVALID' : axisRes.code,
        message: axisRes.message,
      };
    }
    rawDir = normalizeVec(axisRes.direction);
  } else {
    let faceRef: TopoSubShapeRef | undefined;
    if (spec.kind === 'FACE') {
      const sel = resolveSingleTopoSelector({
        oc: ctx.oc,
        baseShape: targetSolid,
        baseFeatureId: targetFeatureId,
        selector: spec.selector,
        expectedSubType: 'FACE',
        label,
      });
      outcomesOut.push(...sel.outcomes);
      if (!sel.ok) return { ok: false, code: sel.errorCode, message: sel.errorMessage };
      faceRef = sel.ref;
    }
    const planeRes = resolveHeadlessPlaneToDatumRef({
      spec,
      ctx: datumCtx,
      resolvedFaceRef: faceRef,
      label,
    });
    if (!planeRes.ok) {
      return {
        ok: false,
        code: planeRes.code === 'DATUM_PARAMS_INVALID' ? 'MOLD_PARAMS_INVALID' : planeRes.code,
        message: planeRes.message,
      };
    }
    rawDir = normalizeVec(planeRes.plane.normal);
  }

  return {
    ok: true,
    direction: reverse ? { x: -rawDir.x, y: -rawDir.y, z: -rawDir.z } : rawDir,
  };
}

function getFaceOrientationSign(oc: OpenCascadeInstance, face: TopoDS_Face): 1 | -1 {
  const revEnum = oc.TopAbs_Orientation as unknown as Record<string, unknown> | undefined;
  const revVal = revEnum ? getOcctEnumToken(revEnum['TopAbs_REVERSED']) : undefined;
  const rawOri =
    typeof face.Orientation_1 === 'function' ? face.Orientation_1() : face.Orientation();
  const oriVal = getOcctEnumToken(rawOri);
  return (revVal !== undefined ? oriVal === revVal : oriVal === 1) ? -1 : 1;
}

function classifyFaceNormalAgainstPull(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  fallbackNormal: Vector3D | undefined,
  pullDir: Vector3D,
  angleTolDeg: number,
  scope: OCCTScope
): MoldFaceSide {
  const sinTol = Math.sin((Math.max(0.05, angleTolDeg) * Math.PI) / 180);
  let minDot = Infinity;
  let maxDot = -Infinity;

  if (typeof oc.BRepAdaptor_Surface_2 === 'function') {
    try {
      const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const oriSign = getFaceOrientationSign(oc, face);
      const surfEnum = oc.GeomAbs_SurfaceType as unknown as Record<string, unknown> | undefined;
      const planeVal = surfEnum ? getOcctEnumToken(surfEnum['GeomAbs_Plane']) : undefined;
      const typeVal =
        typeof adaptor.GetType === 'function' ? getOcctEnumToken(adaptor.GetType()) : undefined;

      if (typeVal !== undefined && planeVal !== undefined && typeVal === planeVal) {
        const pln = scope.track(adaptor.Plane());
        const pos = scope.track(pln.Position());
        const dir = scope.track(pos.Direction());
        const n = normalizeVec({
          x: dir.X() * oriSign,
          y: dir.Y() * oriSign,
          z: dir.Z() * oriSign,
        });
        const d = dotVec(n, pullDir);
        minDot = d;
        maxDot = d;
      } else if (
        typeof adaptor.D1 === 'function' &&
        typeof adaptor.FirstUParameter === 'function' &&
        typeof adaptor.LastUParameter === 'function' &&
        typeof adaptor.FirstVParameter === 'function' &&
        typeof adaptor.LastVParameter === 'function' &&
        typeof oc.gp_Pnt_1 === 'function' &&
        typeof oc.gp_Vec_1 === 'function'
      ) {
        const u0 = adaptor.FirstUParameter();
        const u1 = adaptor.LastUParameter();
        const v0 = adaptor.FirstVParameter();
        const v1 = adaptor.LastVParameter();
        if (
          Number.isFinite(u0) &&
          Number.isFinite(u1) &&
          Number.isFinite(v0) &&
          Number.isFinite(v1) &&
          Math.abs(u0) <= 1e10 &&
          Math.abs(u1) <= 1e10 &&
          Math.abs(v0) <= 1e10 &&
          Math.abs(v1) <= 1e10 &&
          u1 - u0 > 1e-12 &&
          v1 - v0 > 1e-12
        ) {
          const pnt = scope.track(new oc.gp_Pnt_1());
          const d1u = scope.track(new oc.gp_Vec_1());
          const d1v = scope.track(new oc.gp_Vec_1());
          for (const uf of [0.25, 0.5, 0.75]) {
            for (const vf of [0.25, 0.5, 0.75]) {
              adaptor.D1(u0 + (u1 - u0) * uf, v0 + (v1 - v0) * vf, pnt, d1u, d1v);
              const raw = crossVec(
                { x: d1u.X(), y: d1u.Y(), z: d1u.Z() },
                { x: d1v.X(), y: d1v.Y(), z: d1v.Z() }
              );
              const len = Math.hypot(raw.x, raw.y, raw.z);
              if (!Number.isFinite(len) || len < 1e-10) continue;
              const d = dotVec(
                { x: (raw.x / len) * oriSign, y: (raw.y / len) * oriSign, z: (raw.z / len) * oriSign },
                pullDir
              );
              if (d < minDot) minDot = d;
              if (d > maxDot) maxDot = d;
            }
          }
        }
      }
    } catch {
      // Fallback below
    }
  }

  if (!Number.isFinite(minDot) || !Number.isFinite(maxDot)) {
    const n = fallbackNormal ? normalizeVec(fallbackNormal) : { x: 0, y: 0, z: 0 };
    const d = dotVec(n, pullDir);
    minDot = d;
    maxDot = d;
  }

  if (minDot < -sinTol && maxDot > sinTol) return 'STRADDLE';
  if (minDot > sinTol) return 'CAVITY';
  if (maxDot < -sinTol) return 'CORE';
  return 'VERTICAL';
}

function buildEdgeGeomInfo(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  localIndex: number,
  persistentId: string,
  pullDir: Vector3D,
  scope: OCCTScope
): EdgeGeomInfo & {
  localIndex: number;
  persistentId: string;
  startPoint: Vector3D;
  endPoint: Vector3D;
} {
  const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const f0 = curve.FirstParameter();
  const f1 = curve.LastParameter();
  const fm = 0.5 * (f0 + f1);
  const pStart = scope.track(curve.Value(f0));
  const pEnd = scope.track(curve.Value(f1));
  const pMid = scope.track(curve.Value(fm));
  const startPoint: Vector3D = { x: pStart.X(), y: pStart.Y(), z: pStart.Z() };
  const endPoint: Vector3D = { x: pEnd.X(), y: pEnd.Y(), z: pEnd.Z() };
  const midpoint: Vector3D = { x: pMid.X(), y: pMid.Y(), z: pMid.Z() };

  const gprops = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.LinearProperties(edge, gprops, false, false);
  const length = gprops.Mass();

  const p0 = dotVec(startPoint, pullDir);
  const p1 = dotVec(endPoint, pullDir);
  const pm = dotVec(midpoint, pullDir);
  const pMin = Math.min(p0, p1, pm);
  const pMax = Math.max(p0, p1, pm);
  const pAvg = (p0 + p1 + pm) / 3;

  const chord = subVec(endPoint, startPoint);
  const chordLen = Math.hypot(chord.x, chord.y, chord.z);
  const direction = chordLen > 1e-6 ? scaleVec(chord, 1 / chordLen) : { x: 1, y: 0, z: 0 };
  const isVerticalStep = Math.abs(dotVec(direction, pullDir)) > 0.92 && length > 1e-3;

  return {
    localIndex,
    persistentId,
    edge,
    length,
    start: startPoint,
    end: endPoint,
    midpoint,
    centroid: midpoint,
    startPoint,
    endPoint,
    direction,
    pMin,
    pMax,
    pAvg,
    isVerticalStep,
    samples: [startPoint, midpoint, endPoint],
  };
}

function checkVertexLoopClosed(
  edges: Array<{ startPoint: Vector3D; endPoint: Vector3D }>,
  tol = 1e-2
): boolean {
  if (edges.length === 0) return false;
  const pts: Vector3D[] = [];
  const counts: number[] = [];
  const register = (p: Vector3D) => {
    for (let i = 0; i < pts.length; i += 1) {
      const q = pts[i];
      if (Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) <= tol) {
        counts[i] += 1;
        return;
      }
    }
    pts.push(p);
    counts.push(1);
  };
  for (const e of edges) {
    if (Math.hypot(e.endPoint.x - e.startPoint.x, e.endPoint.y - e.startPoint.y, e.endPoint.z - e.startPoint.z) <= tol) {
      // Closed single edge (circle/ellipse)
      continue;
    }
    register(e.startPoint);
    register(e.endPoint);
  }
  return counts.every((c) => c % 2 === 0);
}

interface PartingDetectionResult {
  edges: Array<
    EdgeGeomInfo & {
      localIndex: number;
      persistentId: string;
      startPoint: Vector3D;
      endPoint: Vector3D;
    }
  >;
  cavityFaceCount: number;
  coreFaceCount: number;
  verticalFaceCount: number;
  straddleFaceCount: number;
  totalLength: number;
  isClosed: boolean;
  isCoplanar: boolean;
  elevationMin: number;
  elevationMax: number;
  meanElevation: number;
  boundingBox: BoundingBox3D | null;
}

function detectPartingLineInternal(params: {
  oc: OpenCascadeInstance;
  solid: TopoDS_Shape;
  featureId: string;
  pullDir: Vector3D;
  angleToleranceDeg: number;
  edgeTargets?: SemanticTopoSelector[];
  outcomesOut: SemanticResolveOutcome[];
  scope: OCCTScope;
}):
  | { ok: true; result: PartingDetectionResult }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const { oc, solid, featureId, pullDir, angleToleranceDeg, edgeTargets, outcomesOut, scope } = params;
  const subIndex = buildSubShapeIndex(oc, solid, scope);

  const faceSides: MoldFaceSide[] = [];
  let cavityFaceCount = 0;
  let coreFaceCount = 0;
  let verticalFaceCount = 0;
  let straddleFaceCount = 0;

  for (let i = 0; i < subIndex.faceCount; i += 1) {
    const faceShape = subIndex.faces[i];
    if (!faceShape || faceShape.IsNull()) {
      faceSides.push('VERTICAL');
      continue;
    }
    const ref = createTopoSubShapeRef(
      oc,
      solid,
      'FACE',
      i,
      featureId,
      `${featureId}:FACE`,
      scope,
      { status: 'MATCHED' }
    );
    const face = scope.track(oc.TopoDS.Face_1(faceShape));
    const side = classifyFaceNormalAgainstPull(
      oc,
      face,
      ref.fingerprint.normalOrDirection,
      pullDir,
      angleToleranceDeg,
      scope
    );
    faceSides.push(side);
    if (side === 'CAVITY') cavityFaceCount += 1;
    else if (side === 'CORE') coreFaceCount += 1;
    else if (side === 'STRADDLE') straddleFaceCount += 1;
    else verticalFaceCount += 1;
  }

  let selectedEdgeIndices: number[] = [];

  if (edgeTargets && edgeTargets.length > 0) {
    const sel = resolveSemanticSelectors(oc, solid, featureId, edgeTargets);
    outcomesOut.push(...sel.outcomes);
    if (!sel.ok) {
      return {
        ok: false,
        code: sel.errorCode ?? 'TOPO_REF_MISSING',
        message: sel.errorMessage ?? 'Failed to resolve parting edgeTargets.',
      };
    }
    const unique = new Set<number>();
    for (const r of sel.refs) unique.add(r.localIndex);
    selectedEdgeIndices = Array.from(unique).sort((a, b) => a - b);
  } else {
    // Auto-detect parting edges via TopExp_Explorer_2 + HashCode/IsSame adjacency map
    const HASH_BOUND = 1_000_003;
    const getHash = (s: TopoDS_Shape): number =>
      typeof s.HashCode === 'function' ? s.HashCode(HASH_BOUND) : 0;
    const isSame = (a: TopoDS_Shape, b: TopoDS_Shape): boolean =>
      a === b || (typeof a.IsSame === 'function' && a.IsSame(b));

    const edgeBuckets = new Map<number, Array<{ index: number; shape: TopoDS_Shape }>>();
    for (let eIdx = 0; eIdx < subIndex.edges.length; eIdx += 1) {
      const eShape = subIndex.edges[eIdx];
      if (!eShape || eShape.IsNull()) continue;
      const hash = getHash(eShape);
      let bucket = edgeBuckets.get(hash);
      if (!bucket) {
        bucket = [];
        edgeBuckets.set(hash, bucket);
      }
      bucket.push({ index: eIdx, shape: eShape });
    }

    const edgeToFaceIndices = new Map<number, Set<number>>();
    for (let fIdx = 0; fIdx < subIndex.faces.length; fIdx += 1) {
      const fShape = subIndex.faces[fIdx];
      if (!fShape || fShape.IsNull()) continue;
      const fScope = new OCCTScope();
      try {
        const exp = fScope.track(
          new oc.TopExp_Explorer_2(
            fShape,
            oc.TopAbs_ShapeEnum.TopAbs_EDGE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (exp.More()) {
          const curEdge = fScope.track(exp.Current());
          if (curEdge && !curEdge.IsNull()) {
            const bucket = edgeBuckets.get(getHash(curEdge));
            if (bucket) {
              for (const entry of bucket) {
                if (isSame(entry.shape, curEdge)) {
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
        fScope.dispose();
      }
    }

    const coreBoundaryEdges: number[] = [];
    const cavityBoundaryEdges: number[] = [];
    const oppositeEdges: number[] = [];

    for (const [eIdx, fSet] of edgeToFaceIndices.entries()) {
      if (fSet.size < 2) continue;
      const edgeShape = subIndex.edges[eIdx];
      if (!edgeShape || edgeShape.IsNull()) continue;
      const edge = scope.track(oc.TopoDS.Edge_1(edgeShape));
      const degenFn = oc.BRep_Tool?.Degenerated;
      if (typeof degenFn === 'function' && degenFn.call(oc.BRep_Tool, edge)) continue;

      const adjSides: MoldFaceSide[] = [];
      for (const fIdx of fSet) {
        if (fIdx >= 0 && fIdx < faceSides.length) {
          adjSides.push(faceSides[fIdx]);
        }
      }
      const hasCavity = adjSides.includes('CAVITY');
      const hasCore = adjSides.includes('CORE');
      const hasVertical = adjSides.includes('VERTICAL');
      const hasStraddle = adjSides.includes('STRADDLE');

      if ((hasCavity && hasCore) || hasStraddle) {
        oppositeEdges.push(eIdx);
      } else if (hasCavity && hasVertical) {
        cavityBoundaryEdges.push(eIdx);
      } else if (hasCore && hasVertical) {
        coreBoundaryEdges.push(eIdx);
      }
    }

    oppositeEdges.sort((a, b) => a - b);
    cavityBoundaryEdges.sort((a, b) => a - b);
    coreBoundaryEdges.sort((a, b) => a - b);

    if (oppositeEdges.length > 0) {
      selectedEdgeIndices = oppositeEdges;
    } else if (cavityBoundaryEdges.length > 0) {
      // Standard prismatic block with vertical walls: pick cavity boundary
      selectedEdgeIndices = cavityBoundaryEdges;
    } else {
      selectedEdgeIndices = coreBoundaryEdges;
    }
  }

  const edges: PartingDetectionResult['edges'] = [];
  let totalLength = 0;
  let elevationMin = Infinity;
  let elevationMax = -Infinity;
  let wSum = 0;
  let pWeightedSum = 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const idx of selectedEdgeIndices) {
    const edgeShape = subIndex.edges[idx];
    if (!edgeShape || edgeShape.IsNull()) continue;
    const edge = scope.track(oc.TopoDS.Edge_1(edgeShape));
    const degenFn = oc.BRep_Tool?.Degenerated;
    if (typeof degenFn === 'function' && degenFn.call(oc.BRep_Tool, edge)) continue;
    const ref = createTopoSubShapeRef(
      oc,
      solid,
      'EDGE',
      idx,
      featureId,
      `${featureId}:EDGE`,
      scope,
      { status: 'MATCHED' }
    );
    const info = buildEdgeGeomInfo(oc, edge, idx, ref.persistentId, pullDir, scope);
    edges.push(info);
    totalLength += info.length;
    if (info.pMin < elevationMin) elevationMin = info.pMin;
    if (info.pMax > elevationMax) elevationMax = info.pMax;
    const w = Math.max(info.length, 1e-3);
    pWeightedSum += info.pAvg * w;
    wSum += w;
    for (const pt of [info.startPoint, info.midpoint, info.endPoint]) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.z < minZ) minZ = pt.z;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
      if (pt.z > maxZ) maxZ = pt.z;
    }
  }

  const bbox = computeBBoxInfo(oc, solid, scope);
  const centerProj = dotVec(bbox.center, pullDir);
  if (!Number.isFinite(elevationMin)) elevationMin = centerProj;
  if (!Number.isFinite(elevationMax)) elevationMax = centerProj;
  const meanElevation = wSum > 0 ? pWeightedSum / wSum : centerProj;
  const isCoplanar = elevationMax - elevationMin <= 0.05;
  const isClosed = checkVertexLoopClosed(edges);

  return {
    ok: true,
    result: {
      edges,
      cavityFaceCount,
      coreFaceCount,
      verticalFaceCount,
      straddleFaceCount,
      totalLength,
      isClosed,
      isCoplanar,
      elevationMin,
      elevationMax,
      meanElevation,
      boundingBox: Number.isFinite(minX)
        ? {
            min: cleanVec({ x: minX, y: minY, z: minZ }),
            max: cleanVec({ x: maxX, y: maxY, z: maxZ }),
          }
        : null,
    },
  };
}

function buildOrthonormalFrame(pullDir: Vector3D): { u: Vector3D; v: Vector3D; w: Vector3D } {
  const w = normalizeVec(pullDir);
  const ref = Math.abs(w.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const u = normalizeVec(crossVec(ref, w));
  const v = normalizeVec(crossVec(w, u));
  return { u, v, w };
}

function buildOrientedStockBox(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  pullDir: Vector3D,
  margin: { x: number; y: number; z: number },
  scope: OCCTScope
): { boxShape: TopoDS_Shape; minU: number; maxU: number; minV: number; maxV: number; minW: number; maxW: number; stockVolume: number } {
  const { u, v, w } = buildOrthonormalFrame(pullDir);
  const bbox = computeBBoxInfo(oc, solid, scope);
  const corners: Vector3D[] = [];
  for (const xi of [bbox.min.x, bbox.max.x]) {
    for (const yi of [bbox.min.y, bbox.max.y]) {
      for (const zi of [bbox.min.z, bbox.max.z]) {
        corners.push({ x: xi, y: yi, z: zi });
      }
    }
  }
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let minW = Infinity;
  let maxW = -Infinity;
  for (const c of corners) {
    const cu = dotVec(c, u);
    const cv = dotVec(c, v);
    const cw = dotVec(c, w);
    if (cu < minU) minU = cu;
    if (cu > maxU) maxU = cu;
    if (cv < minV) minV = cv;
    if (cv > maxV) maxV = cv;
    if (cw < minW) minW = cw;
    if (cw > maxW) maxW = cw;
  }

  minU -= margin.x;
  maxU += margin.x;
  minV -= margin.z;
  maxV += margin.z;
  minW -= margin.y;
  maxW += margin.y;

  const sizeU = maxU - minU;
  const sizeV = maxV - minV;
  const sizeW = maxW - minW;

  const origin = addVec(
    addVec(scaleVec(u, minU), scaleVec(v, minV)),
    scaleVec(w, minW)
  );
  const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(sizeU, sizeV, sizeW));
  mkBox.Build();
  if (!mkBox.IsDone()) {
    throw new Error('Failed to build mold stock block (BRepPrimAPI_MakeBox_1).');
  }
  const localBox = scope.track(mkBox.Shape());

  const trsf = scope.track(new oc.gp_Trsf_1());
  if (typeof trsf.SetValues === 'function') {
    trsf.SetValues(
      u.x, v.x, w.x, origin.x,
      u.y, v.y, w.y, origin.y,
      u.z, v.z, w.z, origin.z
    );
  } else {
    throw new Error('OCCT gp_Trsf.SetValues is required to orient mold stock block.');
  }
  const xform = scope.track(new oc.BRepBuilderAPI_Transform_2(localBox, trsf, true));
  const boxShape = scope.track(xform.Shape());
  if (!boxShape || boxShape.IsNull()) {
    throw new Error('Failed to transform mold stock block to pull frame.');
  }
  return {
    boxShape,
    minU,
    maxU,
    minV,
    maxV,
    minW,
    maxW,
    stockVolume: sizeU * sizeV * sizeW,
  };
}

function buildPartingFaceSized(
  oc: OpenCascadeInstance,
  origin: Vector3D,
  normal: Vector3D,
  center: Vector3D,
  halfSpan: number,
  scope: OCCTScope
): TopoDS_Shape {
  return buildPlanarBlade(oc, origin, normal, center, halfSpan / 2.5, scope);
}

// =============================================================================
// 1. PARTING_LINE
// =============================================================================

export function executePartingLineQuery(
  ctx: HeadlessMoldExecutionContext,
  op: HeadlessPartingLineOperation
): HeadlessTransactionResult {
  const scope = new OCCTScope();
  const outcomes: SemanticResolveOutcome[] = [];
  try {
    const solidRes = resolveMoldSolid(ctx, op.featureId, 'PARTING_LINE');
    if (!solidRes.ok) return moldError(ctx, 'PARTING_LINE', solidRes.code, solidRes.message);

    const datumCtx = buildDatumEvalContextFromFeatures({
      oc: ctx.oc,
      bodyFeatures: ctx.targetBody.features,
      baseShape: solidRes.shape,
      getFeatureShape: ctx.getFeatureShape,
      scope,
    });
    const pullRes = resolveMoldPullDir(
      ctx,
      op.pullDirection,
      op.reversePullDirection,
      solidRes.shape,
      solidRes.featureId,
      datumCtx,
      'PARTING_LINE.pullDirection',
      outcomes
    );
    if (!pullRes.ok) {
      return moldError(ctx, 'PARTING_LINE', pullRes.code, pullRes.message, outcomes);
    }

    const det = detectPartingLineInternal({
      oc: ctx.oc,
      solid: solidRes.shape,
      featureId: solidRes.featureId,
      pullDir: pullRes.direction,
      angleToleranceDeg: op.angleToleranceDeg ?? 1.0,
      edgeTargets: op.edgeTargets,
      outcomesOut: outcomes,
      scope,
    });
    if (!det.ok) {
      return moldError(ctx, 'PARTING_LINE', det.code, det.message, outcomes);
    }

    const r = det.result;
    return {
      ok: true,
      mode: ctx.mode,
      commandId: ctx.commandId,
      operationType: 'PARTING_LINE',
      baseRevision: ctx.baseRevision,
      newRevision: ctx.currentRevision,
      featureId: solidRes.featureId,
      ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}),
      data: {
        featureId: solidRes.featureId,
        pullDirection: cleanVec(pullRes.direction),
        partingEdgeCount: r.edges.length,
        totalLength: cleanNum(r.totalLength),
        isClosed: r.isClosed,
        isCoplanar: r.isCoplanar,
        elevationMin: cleanNum(r.elevationMin),
        elevationMax: cleanNum(r.elevationMax),
        meanElevation: cleanNum(r.meanElevation),
        boundingBox: r.boundingBox,
        summary: {
          cavityFaceCount: r.cavityFaceCount,
          coreFaceCount: r.coreFaceCount,
          verticalFaceCount: r.verticalFaceCount,
          straddleFaceCount: r.straddleFaceCount,
        },
        edges: r.edges.map((e) => ({
          localIndex: e.localIndex,
          persistentId: e.persistentId,
          length: cleanNum(e.length),
          startPoint: cleanVec(e.startPoint),
          endPoint: cleanVec(e.endPoint),
          midpoint: cleanVec(e.midpoint),
          elevationMin: cleanNum(e.pMin),
          elevationMax: cleanNum(e.pMax),
          isVerticalStep: e.isVerticalStep,
        })),
      },
      rolledBack: false,
    };
  } catch (err) {
    return moldError(ctx, 'PARTING_LINE', 'MOLD_KERNEL_FAILED', formatErrorMessage(err), outcomes);
  } finally {
    scope.dispose();
  }
}

// =============================================================================
// 2. PARTING_SURFACE
// =============================================================================

export function executePartingSurfaceQuery(
  ctx: HeadlessMoldExecutionContext,
  op: HeadlessPartingSurfaceOperation
): HeadlessTransactionResult {
  const scope = new OCCTScope();
  const outcomes: SemanticResolveOutcome[] = [];
  try {
    const solidRes = resolveMoldSolid(ctx, op.featureId, 'PARTING_SURFACE');
    if (!solidRes.ok) return moldError(ctx, 'PARTING_SURFACE', solidRes.code, solidRes.message);

    const datumCtx = buildDatumEvalContextFromFeatures({
      oc: ctx.oc,
      bodyFeatures: ctx.targetBody.features,
      baseShape: solidRes.shape,
      getFeatureShape: ctx.getFeatureShape,
      scope,
    });

    const mode = op.mode ?? 'AUTO_PARTING_LINE';
    const extDist = op.extensionDistance ?? 20;
    const bbox = computeBBoxInfo(ctx.oc, solidRes.shape, scope);

    let pullDir: Vector3D;
    let partingSheet: TopoDS_Shape | null = null;
    let isPlanar = true;
    let partingElevation = 0;
    let partingEdgeCount = 0;

    if (op.partingPlane) {
      let faceRef: TopoSubShapeRef | undefined;
      if (op.partingPlane.kind === 'FACE') {
        const sel = resolveSingleTopoSelector({
          oc: ctx.oc,
          baseShape: solidRes.shape,
          baseFeatureId: solidRes.featureId,
          selector: op.partingPlane.selector,
          expectedSubType: 'FACE',
          label: 'PARTING_SURFACE.partingPlane',
        });
        outcomes.push(...sel.outcomes);
        if (!sel.ok) return moldError(ctx, 'PARTING_SURFACE', sel.errorCode, sel.errorMessage, outcomes);
        faceRef = sel.ref;
      }
      const pRes = resolveHeadlessPlaneToDatumRef({
        spec: op.partingPlane,
        ctx: datumCtx,
        resolvedFaceRef: faceRef,
        label: 'PARTING_SURFACE.partingPlane',
      });
      if (!pRes.ok) {
        return moldError(
          ctx,
          'PARTING_SURFACE',
          pRes.code === 'DATUM_PARAMS_INVALID' ? 'MOLD_PARAMS_INVALID' : pRes.code,
          pRes.message,
          outcomes
        );
      }
      pullDir = normalizeVec(pRes.plane.normal);
      if (op.reversePullDirection) {
        pullDir = scaleVec(pullDir, -1);
      }
      partingElevation = dotVec(pRes.plane.origin, pullDir);
      partingSheet = buildPartingFaceSized(
        ctx.oc,
        pRes.plane.origin,
        pullDir,
        bbox.center,
        Math.max(bbox.diag * 0.5 + extDist, extDist * 2),
        scope
      );
      isPlanar = true;
    } else {
      if (!op.pullDirection) {
        return moldError(
          ctx,
          'PARTING_SURFACE',
          'MOLD_PARAMS_INVALID',
          'PARTING_SURFACE requires pullDirection or partingPlane.'
        );
      }
      const pullRes = resolveMoldPullDir(
        ctx,
        op.pullDirection,
        op.reversePullDirection,
        solidRes.shape,
        solidRes.featureId,
        datumCtx,
        'PARTING_SURFACE.pullDirection',
        outcomes
      );
      if (!pullRes.ok) return moldError(ctx, 'PARTING_SURFACE', pullRes.code, pullRes.message, outcomes);
      pullDir = pullRes.direction;

      const det = detectPartingLineInternal({
        oc: ctx.oc,
        solid: solidRes.shape,
        featureId: solidRes.featureId,
        pullDir,
        angleToleranceDeg: op.angleToleranceDeg ?? 1.0,
        edgeTargets: op.edgeTargets,
        outcomesOut: outcomes,
        scope,
      });
      if (!det.ok) return moldError(ctx, 'PARTING_SURFACE', det.code, det.message, outcomes);

      partingEdgeCount = det.result.edges.length;
      partingElevation = det.result.meanElevation;
      isPlanar = det.result.isCoplanar || mode === 'PLANAR';

      if (!isPlanar && det.result.edges.length > 0) {
        partingSheet = buildPartingSheetFromEdges(
          ctx.oc,
          det.result.edges,
          solidRes.shape,
          pullDir,
          scope
        );
      }
      if (!partingSheet || partingSheet.IsNull()) {
        const origin = scaleVec(pullDir, partingElevation);
        partingSheet = buildPartingFaceSized(
          ctx.oc,
          origin,
          pullDir,
          bbox.center,
          Math.max(bbox.diag * 0.5 + extDist, extDist * 2),
          scope
        );
        isPlanar = true;
      }
    }

    const ev = extractBRepEvidence(ctx.oc, partingSheet, { operationType: 'PARTING_SURFACE' });
    const partingFaceCount = ev.faceCount ?? ev.after.faceCount;
    const partingArea = ev.surfaceArea ?? ev.after.surfaceArea;
    if (ev.brepValid === false || ev.isEmpty || partingFaceCount === 0 || partingArea <= 1e-6) {
      return moldError(
        ctx,
        'PARTING_SURFACE',
        'MOLD_KERNEL_FAILED',
        'PARTING_SURFACE generated an invalid or zero-area surface.',
        outcomes
      );
    }

    return {
      ok: true,
      mode: ctx.mode,
      commandId: ctx.commandId,
      operationType: 'PARTING_SURFACE',
      baseRevision: ctx.baseRevision,
      newRevision: ctx.currentRevision,
      featureId: solidRes.featureId,
      ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}),
      data: {
        featureId: solidRes.featureId,
        mode,
        pullDirection: cleanVec(pullDir),
        isPlanar,
        partingElevation: cleanNum(partingElevation),
        extensionDistance: cleanNum(extDist),
        partingEdgeCount,
        faceCount: ev.faceCount ?? ev.after.faceCount,
        edgeCount: ev.edgeCount ?? ev.after.edgeCount,
        surfaceArea: cleanNum(partingArea),
        boundingBox: ev.boundingBox ?? ev.after.boundingBox,
      },
      rolledBack: false,
    };
  } catch (err) {
    return moldError(ctx, 'PARTING_SURFACE', 'MOLD_KERNEL_FAILED', formatErrorMessage(err), outcomes);
  } finally {
    scope.dispose();
  }
}

// =============================================================================
// 3. CORE_CAVITY
// =============================================================================

export function executeCoreCavityQuery(
  ctx: HeadlessMoldExecutionContext,
  op: HeadlessCoreCavityOperation
): HeadlessTransactionResult {
  const scope = new OCCTScope();
  const outcomes: SemanticResolveOutcome[] = [];
  try {
    const solidRes = resolveMoldSolid(ctx, op.featureId, 'CORE_CAVITY');
    if (!solidRes.ok) return moldError(ctx, 'CORE_CAVITY', solidRes.code, solidRes.message);

    const datumCtx = buildDatumEvalContextFromFeatures({
      oc: ctx.oc,
      bodyFeatures: ctx.targetBody.features,
      baseShape: solidRes.shape,
      getFeatureShape: ctx.getFeatureShape,
      scope,
    });

    const pullRes = resolveMoldPullDir(
      ctx,
      op.pullDirection,
      op.reversePullDirection,
      solidRes.shape,
      solidRes.featureId,
      datumCtx,
      'CORE_CAVITY.pullDirection',
      outcomes
    );
    if (!pullRes.ok) return moldError(ctx, 'CORE_CAVITY', pullRes.code, pullRes.message, outcomes);
    const pullDir = pullRes.direction;

    const uMargin = op.blockMargin?.uniform ?? 15;
    const margin = {
      x: op.blockMargin?.x ?? uMargin,
      y: op.blockMargin?.y ?? uMargin,
      z: op.blockMargin?.z ?? uMargin,
    };

    const partEv = extractBRepEvidence(ctx.oc, solidRes.shape, { operationType: 'CORE_CAVITY' });
    const partValid = Boolean(partEv.valid ?? partEv.passed);
    const partVolume = partEv.volume ?? partEv.after.volume;
    if (!partValid || partVolume <= 1e-6) {
      return moldError(
        ctx,
        'CORE_CAVITY',
        'MOLD_PARAMS_INVALID',
        'CORE_CAVITY requires a valid positive-volume part solid.',
        outcomes
      );
    }

    const stock = buildOrientedStockBox(ctx.oc, solidRes.shape, pullDir, margin, scope);
    const bbox = computeBBoxInfo(ctx.oc, stock.boxShape, scope);

    // Determine parting sheet
    let partingSheet: TopoDS_Shape;
    let partingElevation: number;
    let partingIsPlanar = true;

    if (op.partingPlane) {
      let faceRef: TopoSubShapeRef | undefined;
      if (op.partingPlane.kind === 'FACE') {
        const sel = resolveSingleTopoSelector({
          oc: ctx.oc,
          baseShape: solidRes.shape,
          baseFeatureId: solidRes.featureId,
          selector: op.partingPlane.selector,
          expectedSubType: 'FACE',
          label: 'CORE_CAVITY.partingPlane',
        });
        outcomes.push(...sel.outcomes);
        if (!sel.ok) return moldError(ctx, 'CORE_CAVITY', sel.errorCode, sel.errorMessage, outcomes);
        faceRef = sel.ref;
      }
      const pRes = resolveHeadlessPlaneToDatumRef({
        spec: op.partingPlane,
        ctx: datumCtx,
        resolvedFaceRef: faceRef,
        label: 'CORE_CAVITY.partingPlane',
      });
      if (!pRes.ok) {
        return moldError(
          ctx,
          'CORE_CAVITY',
          pRes.code === 'DATUM_PARAMS_INVALID' ? 'MOLD_PARAMS_INVALID' : pRes.code,
          pRes.message,
          outcomes
        );
      }
      partingElevation = dotVec(pRes.plane.origin, pullDir);
      partingSheet = buildPlanarBlade(ctx.oc, pRes.plane.origin, pullDir, bbox.center, bbox.diag, scope);
    } else if (op.partingElevation !== undefined) {
      partingElevation = op.partingElevation;
      partingSheet = buildPlanarBlade(
        ctx.oc,
        scaleVec(pullDir, partingElevation),
        pullDir,
        bbox.center,
        bbox.diag,
        scope
      );
    } else {
      const det = detectPartingLineInternal({
        oc: ctx.oc,
        solid: solidRes.shape,
        featureId: solidRes.featureId,
        pullDir,
        angleToleranceDeg: op.angleToleranceDeg ?? 1.0,
        edgeTargets: op.edgeTargets,
        outcomesOut: outcomes,
        scope,
      });
      if (!det.ok) return moldError(ctx, 'CORE_CAVITY', det.code, det.message, outcomes);

      // Default split strictly inside stock range (use detected mean, clamped safely inside part/stock)
      const partBbox = computeBBoxInfo(ctx.oc, solidRes.shape, scope);
      const midPartElev = dotVec(partBbox.center, pullDir);
      const rawElev = det.result.meanElevation;
      partingElevation =
        rawElev > stock.minW + 0.5 && rawElev < stock.maxW - 0.5 ? rawElev : midPartElev;

      if (!det.result.isCoplanar && det.result.edges.length > 0) {
        const stepped = buildPartingSheetFromEdges(
          ctx.oc,
          det.result.edges,
          stock.boxShape,
          pullDir,
          scope
        );
        if (stepped && !stepped.IsNull()) {
          partingSheet = stepped;
          partingIsPlanar = false;
        } else {
          partingSheet = buildPlanarBlade(
            ctx.oc,
            scaleVec(pullDir, partingElevation),
            pullDir,
            bbox.center,
            bbox.diag,
            scope
          );
        }
      } else {
        partingSheet = buildPlanarBlade(
          ctx.oc,
          scaleVec(pullDir, partingElevation),
          pullDir,
          bbox.center,
          bbox.diag,
          scope
        );
      }
    }

    // Hollow the stock block by subtracting the part solid
    const hollowBlock = cutShapes(ctx.oc, stock.boxShape, solidRes.shape, scope);
    if (!hollowBlock || hollowBlock.IsNull()) {
      return moldError(
        ctx,
        'CORE_CAVITY',
        'MOLD_KERNEL_FAILED',
        'Failed to subtract part solid from mold stock block.',
        outcomes
      );
    }

    // Split hollow mold block along parting sheet into Core & Cavity solids
    const splitSolids = splitSolidWithCuttingTool(ctx.oc, hollowBlock, partingSheet, scope);
    const validSolids = splitSolids.length > 0
      ? splitSolids
      : extractSolidsFromShape(ctx.oc, hollowBlock, scope);

    if (validSolids.length < 2) {
      return moldError(
        ctx,
        'CORE_CAVITY',
        'MOLD_KERNEL_FAILED',
        `CORE_CAVITY parting split produced ${validSolids.length} solid(s); expected at least 2 (Core & Cavity). Check parting plane elevation relative to stock bounds [${cleanNum(stock.minW)}, ${cleanNum(stock.maxW)}].`,
        outcomes
      );
    }

    interface HalfReport {
      role: 'CAVITY' | 'CORE' | 'INSERT';
      volume: number;
      surfaceArea: number;
      faceCount: number;
      edgeCount: number;
      watertight: boolean;
      freeEdgeCount: number;
      centroidElevation: number;
      boundingBox: BoundingBox3D | null;
    }

    const reports: HalfReport[] = [];
    for (const s of validSolids) {
      const ev = extractBRepEvidence(ctx.oc, s, { operationType: 'CORE_CAVITY' });
      const b = computeBBoxInfo(ctx.oc, s, scope);
      const gp = scope.track(new ctx.oc.GProp_GProps_1());
      ctx.oc.BRepGProp.VolumeProperties_1(s, gp, false, false, false);
      const cm = scope.track(gp.CentreOfMass());
      const centroidElev = dotVec({ x: cm.X(), y: cm.Y(), z: cm.Z() }, pullDir);
      reports.push({
        role: 'INSERT',
        volume: ev.volume ?? ev.after.volume,
        surfaceArea: ev.surfaceArea ?? ev.after.surfaceArea,
        faceCount: ev.faceCount ?? ev.after.faceCount,
        edgeCount: ev.edgeCount ?? ev.after.edgeCount,
        watertight: ev.after.watertight ?? ev.after.isClosed ?? false,
        freeEdgeCount: ev.after.freeEdgeCount ?? ev.edgeSummary?.openEdges ?? 0,
        centroidElevation: centroidElev,
        boundingBox: {
          min: cleanVec(b.min),
          max: cleanVec(b.max),
        },
      });
    }

    // Highest centroid along +pullDir is Cavity (上模/母模); lowest is Core (下模/公模)
    reports.sort((a, b) => b.centroidElevation - a.centroidElevation);
    reports[0].role = 'CAVITY';
    reports[reports.length - 1].role = 'CORE';

    const cavity = reports[0];
    const core = reports[reports.length - 1];
    const halvesTotalVolume = reports.reduce((acc, h) => acc + h.volume, 0);
    const volumeConservationError = Math.abs(
      halvesTotalVolume + partVolume - stock.stockVolume
    );
    const relativeConservationError =
      stock.stockVolume > 0 ? volumeConservationError / stock.stockVolume : 0;
    const allWatertight = reports.every((h) => h.watertight && h.freeEdgeCount === 0);

    return {
      ok: true,
      mode: ctx.mode,
      commandId: ctx.commandId,
      operationType: 'CORE_CAVITY',
      baseRevision: ctx.baseRevision,
      newRevision: ctx.currentRevision,
      featureId: solidRes.featureId,
      ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}),
      data: {
        featureId: solidRes.featureId,
        pullDirection: cleanVec(pullDir),
        partingElevation: cleanNum(partingElevation),
        partingIsPlanar,
        blockMargin: {
          x: cleanNum(margin.x),
          y: cleanNum(margin.y),
          z: cleanNum(margin.z),
        },
        solidCount: reports.length,
        allWatertight,
        stockVolume: cleanNum(stock.stockVolume),
        partVolume: cleanNum(partVolume),
        cavityVolume: cleanNum(cavity.volume),
        coreVolume: cleanNum(core.volume),
        volumeConservationError: cleanNum(volumeConservationError),
        relativeConservationError: cleanNum(relativeConservationError),
        cavity: {
          volume: cleanNum(cavity.volume),
          surfaceArea: cleanNum(cavity.surfaceArea),
          faceCount: cavity.faceCount,
          edgeCount: cavity.edgeCount,
          watertight: cavity.watertight,
          centroidElevation: cleanNum(cavity.centroidElevation),
          boundingBox: cavity.boundingBox,
        },
        core: {
          volume: cleanNum(core.volume),
          surfaceArea: cleanNum(core.surfaceArea),
          faceCount: core.faceCount,
          edgeCount: core.edgeCount,
          watertight: core.watertight,
          centroidElevation: cleanNum(core.centroidElevation),
          boundingBox: core.boundingBox,
        },
      },
      rolledBack: false,
    };
  } catch (err) {
    return moldError(ctx, 'CORE_CAVITY', 'MOLD_KERNEL_FAILED', formatErrorMessage(err), outcomes);
  } finally {
    scope.dispose();
  }
}
