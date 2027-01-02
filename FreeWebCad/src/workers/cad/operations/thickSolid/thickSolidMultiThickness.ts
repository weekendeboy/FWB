/**
 * 多厚度薄殼運算核心 (Multi-Thickness Shell / Special Face Thicknesses)
 * File: FreeWebCad/src/workers/cad/operations/thickSolid/thickSolidMultiThickness.ts
 *
 * 支援 SolidWorks 風格「一般壁厚 + 特殊面厚度 (faceThicknessOverrides)」：
 * - 封閉薄殼 (openingFaces = [])：以最小壁厚 tMin 生成基礎內腔，再逐組以特殊面內縮曲面分割保留深側內腔，最後自母體差集掏空。
 * - 開口薄殼 (openingFaces != [])：以 tMin 建立基礎開口薄殼，再逐組萃取特殊面對應加厚側壁板片並聯集合併。
 * - 向外增厚 (isOutward = true)：對稱支援以 tMin 為底並向外增厚特殊面。
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
} from '../../../../types/occ';
import { ThickSolidFaceOverride } from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import { requireResolvedSubShape } from '../../TNPEngine';
import { createMakeOffsetShape, createProgressRange, getOcctEnumToken, OcctEnumToken } from '../../occtCompat';
import { createConfiguredBooleanOp, unifySameDomain } from '../booleanOps';
import {
  collectFaces,
  collectSolids,
  computeFaceCentroid,
  computeSolidCentroid,
  runSplitter,
} from '../makeSurfaceOps';
import {
  type CoarseFaceTriMesh,
  buildCoarseFaceTriAABBs,
  coarseFaceMeshesWithinMargin,
} from '../localizedBooleanFuse';
import {
  computeBBoxSpans,
  computeShapeVolume,
  canSolidAccommodateThickness,
  countUniqueSolids,
  inspectInc1FreeEdgesBenign,
  inspectSolidTopologyDiagnostics,
  isShapeValid,
  validateClosedHollowDiagnostics,
} from './thickSolidGeometryCheck';

export interface MultiThicknessShellParams {
  solid: TopoDS_Shape;
  defaultThickness: number;
  isOutward: boolean;
  openingFaces: TopoDS_Face[];
  faceThicknessOverrides: ThickSolidFaceOverride[];
  closingTolerance: number;
  /** 絕對軟逾時截止時間戳 (nowMs() 基準；超過時主動中止偏移與回退鏈) */
  deadlineMs?: number;
  shellSingleSolidOpenFn: (
    oc: OpenCascadeInstance,
    solid: TopoDS_Shape,
    openingFaces: TopoDS_Face[],
    effectiveOffset: number,
    closingTolerance: number
  ) => TopoDS_Shape;
}

interface ResolvedThicknessGroup {
  thickness: number;
  faces: TopoDS_Face[];
}

function minDistanceToShape(
  oc: OpenCascadeInstance,
  pt: { x: number; y: number; z: number },
  targetShape: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function' ||
    !oc.Extrema_ExtFlag ||
    !oc.Extrema_ExtAlgo
  ) {
    return Infinity;
  }
  const gpPt = scope.track(new oc.gp_Pnt_3(pt.x, pt.y, pt.z));
  const mkV = scope.track(new oc.BRepBuilderAPI_MakeVertex(gpPt));
  const vtx = scope.track(mkV.Vertex());
  const dss = scope.track(
    new oc.BRepExtrema_DistShapeShape_2(
      vtx,
      targetShape,
      oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
      oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
    )
  );
  if (!dss.IsDone()) return Infinity;
  return dss.Value();
}

function sewFaceList(
  oc: OpenCascadeInstance,
  faces: TopoDS_Face[],
  tol: number,
  scope: OCCTScope
): TopoDS_Shape {
  if (faces.length === 1) {
    return faces[0];
  }
  if (typeof oc.BRepBuilderAPI_Sewing !== 'function') {
    throw new Error('Multi-thickness shell requires BRepBuilderAPI_Sewing.');
  }
  const sewer = scope.track(new oc.BRepBuilderAPI_Sewing(tol, true, true, true, false));
  for (const f of faces) {
    if (f && !f.IsNull()) {
      sewer.Add(f);
    }
  }
  const prog = createProgressRange(oc, scope);
  sewer.Perform(prog);
  const sewed = scope.track(sewer.SewedShape());
  if (!sewed || sewed.IsNull()) {
    throw new Error('Multi-thickness shell: failed to sew override face group.');
  }
  return sewed;
}

export interface OffsetShapeAttemptResult {
  shape: TopoDS_Shape | null;
  error: string | null;
  elapsedMs: number;
  skipped?: boolean;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function formatOffsetError(err: unknown): string {
  if (err instanceof Error && err.message) {
    return `${err.name}: ${err.message}`;
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) {
      return msg.trim();
    }
  }
  try {
    return String(err);
  } catch {
    return 'unknown OCCT offset error';
  }
}

function logOffsetAttemptFailure(
  stage: string,
  signedOffset: number,
  result: OffsetShapeAttemptResult
): void {
  console.warn('[thickSolidMultiThickness] tryOffsetShape failed', {
    stage,
    signedOffset,
    elapsedMs: Number(result.elapsedMs.toFixed(2)),
    skipped: result.skipped ?? false,
    error: result.error,
  });
}

function resolveJoinTypeCode(oc: OpenCascadeInstance, joinType: unknown): number {
  const inter = oc.GeomAbs_JoinType?.GeomAbs_Intersection;
  const jt = getOcctEnumToken(joinType);
  const it = getOcctEnumToken(inter);
  if (jt !== undefined && it !== undefined && jt === it) return 1;
  return 0;
}

/**
 * 執行單次 BRepOffsetAPI_MakeOffsetShape.PerformByJoin 並回傳完整診斷資訊（不靜默吞錯）。
 * 優先走新版 C++ FwcKernelFacade.OffsetShapeWithDeadline（可軟逾時中斷並解碼 Standard_Failure 訊息）；
 * 若舊版 WASM 不支援則優雅回退至既有 JS PerformByJoin 呼叫。
 */
export function tryOffsetShape(
  oc: OpenCascadeInstance,
  target: TopoDS_Shape,
  signedOffset: number,
  closingTolerance: number,
  joinType: unknown,
  scope: OCCTScope,
  removeIntEdges = false,
  deadlineMs?: number
): OffsetShapeAttemptResult {
  if (deadlineMs !== undefined && Number.isFinite(deadlineMs) && nowMs() >= deadlineMs) {
    return {
      shape: null,
      error: 'budget-exhausted',
      elapsedMs: 0,
      skipped: true,
    };
  }
  const t0 = nowMs();

  // Primary C++ Sprint 2 path: cooperative soft-deadline + decoded Standard_Failure message
  const facade = oc.FwcKernelFacade;
  if (
    facade &&
    typeof facade.OffsetShapeWithDeadline === 'function' &&
    typeof facade.WriteBinShape === 'function' &&
    typeof facade.ReadBinShape === 'function'
  ) {
    const softDeadlineMs =
      deadlineMs !== undefined && Number.isFinite(deadlineMs)
        ? Math.max(100, deadlineMs - nowMs())
        : 6000;
    const joinTypeCode = resolveJoinTypeCode(oc, joinType);
    let inBuf: { delete: () => void; ByteLength?: () => number } | null = null;
    let res: {
      IsOk: () => boolean;
      TimedOut: () => boolean;
      StatusCode: () => number;
      BinResult: () => { ByteLength: () => number };
      ErrorMessage: () => string;
      delete: () => void;
    } | null = null;
    try {
      inBuf = facade.WriteBinShape(target);
      if (inBuf && (typeof inBuf.ByteLength !== 'function' || inBuf.ByteLength() > 0)) {
        res = facade.OffsetShapeWithDeadline(
          inBuf as never,
          signedOffset,
          closingTolerance,
          0,
          joinTypeCode,
          softDeadlineMs
        );
        const elapsedMs = Math.max(0, nowMs() - t0);
        if (res.IsOk() && res.StatusCode() === 0) {
          const outBin = res.BinResult();
          if (outBin && outBin.ByteLength() > 0) {
            const outShape = scope.track(facade.ReadBinShape(outBin as never));
            if (outShape && !outShape.IsNull() && collectFaces(oc, outShape, scope).length > 0) {
              return { shape: outShape, error: null, elapsedMs };
            }
            return {
              shape: null,
              error: 'OffsetShapeWithDeadline returned null/empty shape',
              elapsedMs,
            };
          }
        }
        const msg = res.ErrorMessage() || 'OffsetShapeWithDeadline failed';
        return {
          shape: null,
          error: `OffsetShapeWithDeadline status=${res.StatusCode()} timedOut=${res.TimedOut()}: ${msg}`,
          elapsedMs,
        };
      }
    } catch {
      // Fall through to legacy JS PerformByJoin path
    } finally {
      try {
        res?.delete();
      } catch {
        // ignore
      }
      try {
        inBuf?.delete();
      } catch {
        // ignore
      }
    }
  }

  try {
    const mkOffset = scope.track(createMakeOffsetShape(oc));
    const prog = createProgressRange(oc, scope);
    mkOffset.PerformByJoin(
      target,
      signedOffset,
      closingTolerance,
      oc.BRepOffset_Mode.BRepOffset_Skin,
      false,
      false,
      joinType as never,
      removeIntEdges,
      prog
    );
    const elapsedMs = Math.max(0, nowMs() - t0);
    if (!mkOffset.IsDone()) {
      return { shape: null, error: 'PerformByJoin IsDone() returned false', elapsedMs };
    }
    const res = scope.track(mkOffset.Shape());
    if (!res || res.IsNull()) {
      return { shape: null, error: 'PerformByJoin returned null shape', elapsedMs };
    }
    if (collectFaces(oc, res, scope).length === 0) {
      return { shape: null, error: 'PerformByJoin produced 0 faces', elapsedMs };
    }
    return { shape: res, error: null, elapsedMs };
  } catch (err: unknown) {
    return {
      shape: null,
      error: formatOffsetError(err),
      elapsedMs: Math.max(0, nowMs() - t0),
    };
  }
}

function isOffsetOnInwardSideOfSolid(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  offsetShape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  if (
    typeof oc.BRepClass3d_SolidClassifier_2 !== 'function' ||
    !oc.TopAbs_State
  ) {
    return true;
  }
  const faces = collectFaces(oc, offsetShape, scope);
  if (faces.length === 0) return false;
  const cls = scope.track(new oc.BRepClass3d_SolidClassifier_2(solid));
  const inVal = getOcctEnumToken(oc.TopAbs_State.TopAbs_IN);
  const outVal = getOcctEnumToken(oc.TopAbs_State.TopAbs_OUT);
  let inCount = 0;
  let outCount = 0;
  for (const f of faces) {
    const c = computeFaceCentroid(oc, f, scope);
    const p = scope.track(new oc.gp_Pnt_3(c.x, c.y, c.z));
    cls.Perform(p, 1e-3);
    const st = getOcctEnumToken(cls.State());
    if (st === inVal) inCount++;
    else if (st === outVal) outCount++;
  }
  if (inCount === 0 && outCount > 0) return false;
  return true;
}

function extendFacesOnShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  extDist: number,
  scope: OCCTScope
): TopoDS_Shape {
  if (typeof oc.BRepLib?.ExtendFace !== 'function' || typeof oc.TopoDS_Face !== 'function') {
    return shape;
  }
  const faces = collectFaces(oc, shape, scope);
  const extended: TopoDS_Face[] = [];
  for (const f of faces) {
    try {
      const outFace = scope.track(new oc.TopoDS_Face());
      oc.BRepLib.ExtendFace(f, extDist, true, true, true, true, outFace);
      if (outFace && !outFace.IsNull()) {
        extended.push(outFace);
      } else {
        extended.push(f);
      }
    } catch {
      extended.push(f);
    }
  }
  if (extended.length === 0) return shape;
  return sewFaceList(oc, extended, 1e-3, scope);
}

function sortFacesDeterministically(
  oc: OpenCascadeInstance,
  faces: TopoDS_Face[],
  scope: OCCTScope
): TopoDS_Face[] {
  const items = faces.map((face) => {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
    const cm = scope.track(props.CentreOfMass());
    return {
      face,
      area: props.Mass(),
      x: cm.X(),
      y: cm.Y(),
      z: cm.Z(),
    };
  });
  items.sort((a, b) => {
    if (Math.abs(a.x - b.x) > 1e-4) return a.x - b.x;
    if (Math.abs(a.y - b.y) > 1e-4) return a.y - b.y;
    if (Math.abs(a.z - b.z) > 1e-4) return a.z - b.z;
    return b.area - a.area;
  });
  return items.map((it) => it.face);
}

function computeVertexSortedSpans(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): [number, number, number] {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let hasV = false;
  const ve = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (ve.More()) {
    const vtx = scope.track(oc.TopoDS.Vertex_1(ve.Current()));
    const p = scope.track(oc.BRep_Tool.Pnt(vtx));
    if (p.X() < minX) minX = p.X();
    if (p.Y() < minY) minY = p.Y();
    if (p.Z() < minZ) minZ = p.Z();
    if (p.X() > maxX) maxX = p.X();
    if (p.Y() > maxY) maxY = p.Y();
    if (p.Z() > maxZ) maxZ = p.Z();
    hasV = true;
    ve.Next();
  }
  if (!hasV) return [0, 0, 0];
  const spans: [number, number, number] = [
    Math.abs(maxX - minX),
    Math.abs(maxY - minY),
    Math.abs(maxZ - minZ),
  ];
  spans.sort((a, b) => a - b);
  return spans;
}

function groupConnectedFaces(
  oc: OpenCascadeInstance,
  faces: TopoDS_Face[],
  scope: OCCTScope
): TopoDS_Face[][] {
  if (faces.length <= 1) return faces.length === 1 ? [faces] : [];
  const edgeLists: string[][] = faces.map((f) => {
    const keys: string[] = [];
    const ee = scope.track(
      new oc.TopExp_Explorer_2(f, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    while (ee.More()) {
      const edge = scope.track(oc.TopoDS.Edge_1(ee.Current()));
      const ca = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      const t0 = ca.FirstParameter();
      const t1 = ca.LastParameter();
      const p0 = scope.track(ca.Value(t0));
      const pm = scope.track(ca.Value(0.5 * (t0 + t1)));
      const p1 = scope.track(ca.Value(t1));
      const endA = `${p0.X().toFixed(2)},${p0.Y().toFixed(2)},${p0.Z().toFixed(2)}`;
      const endB = `${p1.X().toFixed(2)},${p1.Y().toFixed(2)},${p1.Z().toFixed(2)}`;
      const ends = endA < endB ? `${endA}|${endB}` : `${endB}|${endA}`;
      keys.push(`${pm.X().toFixed(2)},${pm.Y().toFixed(2)},${pm.Z().toFixed(2)}|${ends}`);
      ee.Next();
    }
    return keys;
  });

  const visited = new Array<boolean>(faces.length).fill(false);
  const components: TopoDS_Face[][] = [];
  for (let i = 0; i < faces.length; i++) {
    if (visited[i]) continue;
    const comp: TopoDS_Face[] = [];
    const queue = [i];
    visited[i] = true;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(faces[cur]);
      const curSet = new Set(edgeLists[cur]);
      for (let j = 0; j < faces.length; j++) {
        if (visited[j]) continue;
        if (edgeLists[j].some((k) => curSet.has(k))) {
          visited[j] = true;
          queue.push(j);
        }
      }
    }
    components.push(comp);
  }
  // 確保幾何較簡單的單平面組件先分割，再分割連續曲面群組
  components.sort((a, b) => a.length - b.length);
  return components;
}

interface OffsetShellPair {
  groupShell: TopoDS_Shape;
  offsetShell: TopoDS_Shape;
}

function buildOffsetShellsForGroup(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  faces: TopoDS_Face[],
  offsetDist: number,
  inward: boolean,
  closingTolerance: number,
  scope: OCCTScope,
  deadlineMs?: number
): { fullGroupShell: TopoDS_Shape; pairs: OffsetShellPair[] } {
  const sortedFaces = sortFacesDeterministically(oc, faces, scope);
  const groupShell = sewFaceList(oc, sortedFaces, 1e-4, scope);
  const signed = inward ? -Math.abs(offsetDist) : Math.abs(offsetDist);
  const joinTypes = [
    oc.GeomAbs_JoinType.GeomAbs_Intersection,
    oc.GeomAbs_JoinType.GeomAbs_Arc,
  ].filter(Boolean);

  // 若多面群組含寬度 <= offsetDist 之窄台階面（如 5 mm 直壁對 -5 mm 偏移完全潰縮為零高邊），
  // 預先排除該潰縮台階面並依拓撲連通子群組個別整體偏移，避免退化偏移面延伸跨入深側內腔
  if (sortedFaces.length > 1) {
    const faceSpans = sortedFaces.map((f) => computeVertexSortedSpans(oc, f, scope));
    const survivingFaces = sortedFaces.filter((_, idx) => {
      return faceSpans[idx][1] > Math.abs(offsetDist) + 0.1;
    });
    if (survivingFaces.length > 0 && survivingFaces.length < sortedFaces.length) {
      const subGroups = groupConnectedFaces(oc, survivingFaces, scope);
      const subPairs: OffsetShellPair[] = [];
      let allSubOk = true;
      for (const sub of subGroups) {
        const subShell = sewFaceList(oc, sub, 1e-4, scope);
        let subRes: TopoDS_Shape | null = null;
        for (const jt of joinTypes) {
          const candAttempt = tryOffsetShape(
            oc,
            subShell,
            signed,
            closingTolerance,
            jt,
            scope,
            false,
            deadlineMs
          );
          const cand = candAttempt.shape;
          if (cand) {
            const ok = inward
              ? isOffsetOnInwardSideOfSolid(oc, solid, cand, scope)
              : !isOffsetOnInwardSideOfSolid(oc, solid, cand, scope);
            if (ok) {
              subRes = cand;
            } else {
              const flipAttempt = tryOffsetShape(
                oc,
                subShell,
                -signed,
                closingTolerance,
                jt,
                scope,
                false,
                deadlineMs
              );
              if (!flipAttempt.shape) {
                logOffsetAttemptFailure('subGroup.flip', -signed, flipAttempt);
              }
              subRes = flipAttempt.shape ?? cand;
            }
            break;
          }
          logOffsetAttemptFailure('subGroup', signed, candAttempt);
          if (candAttempt.skipped) {
            allSubOk = false;
            break;
          }
        }
        if (subRes) {
          subPairs.push({ groupShell: subShell, offsetShell: subRes });
        } else {
          allSubOk = false;
          break;
        }
      }
      if (allSubOk && subPairs.length > 0) {
        return { fullGroupShell: groupShell, pairs: subPairs };
      }
    }
  }

  let offsetShell: TopoDS_Shape | null = null;
  for (const jt of joinTypes) {
    const candidateAttempt = tryOffsetShape(
      oc,
      groupShell,
      signed,
      closingTolerance,
      jt,
      scope,
      false,
      deadlineMs
    );
    const candidate = candidateAttempt.shape;
    if (candidate) {
      const sideOk = inward
        ? isOffsetOnInwardSideOfSolid(oc, solid, candidate, scope)
        : !isOffsetOnInwardSideOfSolid(oc, solid, candidate, scope);
      if (sideOk) {
        offsetShell = candidate;
        break;
      }
      const flippedAttempt = tryOffsetShape(
        oc,
        groupShell,
        -signed,
        closingTolerance,
        jt,
        scope,
        false,
        deadlineMs
      );
      const flipped = flippedAttempt.shape;
      if (flipped) {
        const flippedOk = inward
          ? isOffsetOnInwardSideOfSolid(oc, solid, flipped, scope)
          : !isOffsetOnInwardSideOfSolid(oc, solid, flipped, scope);
        if (flippedOk) {
          offsetShell = flipped;
          break;
        }
      } else {
        logOffsetAttemptFailure('group.flip', -signed, flippedAttempt);
        if (flippedAttempt.skipped) break;
      }
    } else {
      logOffsetAttemptFailure('group', signed, candidateAttempt);
      if (candidateAttempt.skipped) break;
    }
  }

  if (offsetShell) {
    return { fullGroupShell: groupShell, pairs: [{ groupShell, offsetShell }] };
  }

  // Fallback 2: 逐面偏移縫合
  if (sortedFaces.length > 1) {
    const perFaceOffsets: TopoDS_Face[] = [];
    for (const f of sortedFaces) {
      let part: TopoDS_Shape | null = null;
      for (const jt of joinTypes) {
        const cAttempt = tryOffsetShape(
          oc,
          f,
          signed,
          closingTolerance,
          jt,
          scope,
          false,
          deadlineMs
        );
        const c = cAttempt.shape;
        if (c) {
          const ok = inward
            ? isOffsetOnInwardSideOfSolid(oc, solid, c, scope)
            : !isOffsetOnInwardSideOfSolid(oc, solid, c, scope);
          if (ok) {
            part = c;
          } else {
            const flipAttempt = tryOffsetShape(
              oc,
              f,
              -signed,
              closingTolerance,
              jt,
              scope,
              false,
              deadlineMs
            );
            if (!flipAttempt.shape) {
              logOffsetAttemptFailure('perFace.flip', -signed, flipAttempt);
            }
            part = flipAttempt.shape ?? c;
          }
          break;
        }
        logOffsetAttemptFailure('perFace', signed, cAttempt);
        if (cAttempt.skipped) break;
      }
      if (part) {
        for (const pf of collectFaces(oc, part, scope)) {
          perFaceOffsets.push(pf);
        }
      }
    }
    if (perFaceOffsets.length > 0) {
      offsetShell = sewFaceList(oc, perFaceOffsets, 1e-3, scope);
    }
  }

  if (!offsetShell) {
    throw new Error(
      `Multi-thickness shell: failed to offset special face group at thickness ${offsetDist} mm.`
    );
  }

  return { fullGroupShell: groupShell, pairs: [{ groupShell, offsetShell }] };
}

function collectInteriorSamplePoints(
  oc: OpenCascadeInstance,
  chunk: TopoDS_Shape,
  scope: OCCTScope
): Array<{ x: number; y: number; z: number }> {
  const pts: Array<{ x: number; y: number; z: number }> = [];
  const { centroid } = computeSolidCentroid(oc, chunk, scope);
  const ClsCtor = oc.BRepClass3d_SolidClassifier_2;
  const topAbsState = oc.TopAbs_State;

  if (typeof ClsCtor === 'function' && topAbsState) {
    const cls = scope.track(new ClsCtor(chunk));
    const inVal = getOcctEnumToken(topAbsState.TopAbs_IN);
    const p = scope.track(new oc.gp_Pnt_3(centroid.x, centroid.y, centroid.z));
    cls.Perform(p, 1e-4);
    if (getOcctEnumToken(cls.State()) === inVal) {
      pts.push(centroid);
    }

    const faces = collectFaces(oc, chunk, scope);
    const faceItems = faces
      .map((f) => {
        const props = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.SurfaceProperties_1(f, props, false, false);
        const cm = scope.track(props.CentreOfMass());
        return { face: f, area: props.Mass(), x: cm.X(), y: cm.Y(), z: cm.Z() };
      })
      .sort((a, b) => {
        if (Math.abs(b.area - a.area) > 1e-3) return b.area - a.area;
        if (Math.abs(a.x - b.x) > 1e-4) return a.x - b.x;
        if (Math.abs(a.y - b.y) > 1e-4) return a.y - b.y;
        return a.z - b.z;
      });

    for (const item of faceItems.slice(0, 12)) {
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(item.face, true));
      if (
        typeof surf.FirstUParameter !== 'function' ||
        typeof surf.LastUParameter !== 'function' ||
        typeof surf.FirstVParameter !== 'function' ||
        typeof surf.LastVParameter !== 'function' ||
        typeof surf.D1 !== 'function'
      ) {
        continue;
      }
      const uMid = 0.5 * (surf.FirstUParameter() + surf.LastUParameter());
      const vMid = 0.5 * (surf.FirstVParameter() + surf.LastVParameter());
      const pt = scope.track(new oc.gp_Pnt_1());
      const d1u = scope.track(new oc.gp_Vec_1());
      const d1v = scope.track(new oc.gp_Vec_1());
      surf.D1(uMid, vMid, pt, d1u, d1v);
      const cx = d1u.Y() * d1v.Z() - d1u.Z() * d1v.Y();
      const cy = d1u.Z() * d1v.X() - d1u.X() * d1v.Z();
      const cz = d1u.X() * d1v.Y() - d1u.Y() * d1v.X();
      const nLen = Math.hypot(cx, cy, cz);
      if (nLen <= 1e-9) continue;
      const nx = cx / nLen;
      const ny = cy / nLen;
      const nz = cz / nLen;
      for (const step of [0.25, 0.5]) {
        for (const sign of [-1, 1]) {
          const tx = pt.X() + sign * step * nx;
          const ty = pt.Y() + sign * step * ny;
          const tz = pt.Z() + sign * step * nz;
          const tp = scope.track(new oc.gp_Pnt_3(tx, ty, tz));
          cls.Perform(tp, 1e-4);
          if (getOcctEnumToken(cls.State()) === inVal) {
            pts.push({ x: tx, y: ty, z: tz });
          }
        }
      }
    }
  }

  if (pts.length > 0) return pts;

  // 保底：回傳面積最大表面之質心
  const faces = collectFaces(oc, chunk, scope);
  let bestC = centroid;
  let bestArea = -1;
  for (const f of faces) {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(f, props, false, false);
    const a = props.Mass();
    if (a > bestArea) {
      bestArea = a;
      bestC = computeFaceCentroid(oc, f, scope);
    }
  }
  return [bestC];
}

function measureChunkGroupDistances(
  oc: OpenCascadeInstance,
  chunk: TopoDS_Shape,
  groupShell: TopoDS_Shape,
  scope: OCCTScope
): { minDist: number; maxDist: number; sampleCount: number } {
  const pts = collectInteriorSamplePoints(oc, chunk, scope);
  let minDist = Infinity;
  let maxDist = -Infinity;
  for (const pt of pts) {
    const d = minDistanceToShape(oc, pt, groupShell, scope);
    if (Number.isFinite(d)) {
      if (d < minDist) minDist = d;
      if (d > maxDist) maxDist = d;
    }
  }
  if (!Number.isFinite(minDist)) minDist = 0;
  if (!Number.isFinite(maxDist)) maxDist = 0;
  return { minDist, maxDist, sampleCount: pts.length };
}

function isEffectiveCavityPartition(
  oc: OpenCascadeInstance,
  chunks: TopoDS_Shape[],
  groupShell: TopoDS_Shape,
  targetThickness: number,
  scope: OCCTScope
): { validChunks: TopoDS_Shape[]; effective: boolean } {
  const validChunks = chunks.filter((c) => computeShapeVolume(oc, c, scope) > 1e-2);
  if (validChunks.length < 2) {
    return { validChunks, effective: false };
  }
  let hasShallow = false;
  let hasDeep = false;
  for (const c of validChunks) {
    const { minDist, maxDist } = measureChunkGroupDistances(oc, c, groupShell, scope);
    if (minDist < targetThickness - 0.15) hasShallow = true;
    if (maxDist > targetThickness + 0.15) hasDeep = true;
  }
  return { validChunks, effective: hasShallow && hasDeep };
}

function splitSolidWithAutoExtend(
  oc: OpenCascadeInstance,
  targetSolid: TopoDS_Shape,
  groupShell: TopoDS_Shape,
  offsetShell: TopoDS_Shape,
  offsetDist: number,
  scope: OCCTScope
): TopoDS_Shape[] {
  let fallbackChunks: TopoDS_Shape[] | null = null;
  try {
    const splitRes = runSplitter(oc, targetSolid, offsetShell, scope);
    const chunks = collectSolids(oc, splitRes, scope);
    const check = isEffectiveCavityPartition(oc, chunks, groupShell, offsetDist, scope);
    if (check.effective) return check.validChunks;
    if (check.validChunks.length >= 2) fallbackChunks = check.validChunks;
  } catch {
    // Try extending free boundaries below
  }

  const spans = computeBBoxSpans(oc, targetSolid, scope);
  const maxExt = Math.max(offsetDist * 2.5, Math.min(25, Math.max(...spans) * 0.15));
  const extCandidates = [Math.max(2.0, offsetDist * 0.6), offsetDist * 1.5, maxExt];
  for (const extDist of extCandidates) {
    try {
      const extendedShell = extendFacesOnShape(oc, offsetShell, extDist, scope);
      const splitRes2 = runSplitter(oc, targetSolid, extendedShell, scope);
      const chunks2 = collectSolids(oc, splitRes2, scope);
      const check2 = isEffectiveCavityPartition(oc, chunks2, groupShell, offsetDist, scope);
      if (check2.effective) return check2.validChunks;
      if (!fallbackChunks && check2.validChunks.length >= 2) fallbackChunks = check2.validChunks;
    } catch {
      // try larger extension
    }
  }
  if (fallbackChunks) return fallbackChunks;
  throw new Error(
    `Multi-thickness shell: offset surface at ${offsetDist} mm did not partition the solid.`
  );
}

function fuseChunkList(
  oc: OpenCascadeInstance,
  chunks: TopoDS_Shape[],
  scope: OCCTScope
): TopoDS_Shape {
  let acc = chunks[0];
  for (let i = 1; i < chunks.length; i++) {
    const mkFuse = createConfiguredBooleanOp(oc, 'FUSE', acc, chunks[i], undefined, scope);
    if (!mkFuse.IsDone()) {
      throw new Error('Multi-thickness shell: failed to fuse partitioned solid chunks.');
    }
    acc = scope.track(mkFuse.Shape());
  }
  const unified = unifySameDomain(oc, acc, scope);
  return unified;
}

function buildFaceOffsetsCsvExact(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  absDefault: number,
  groups: ResolvedThicknessGroup[],
  scope: OCCTScope
): string {
  // Use TopExp.MapShapes so 0-based indices match C++ BuildOffsetCavityVolume 1:1
  const ocAny = oc as unknown as {
    TopTools_IndexedMapOfShape_1?: new () => {
      Extent: () => number;
      FindKey: (idx: number) => TopoDS_Shape;
      delete: () => void;
    };
    TopExp?: {
      MapShapes_1?: (s: TopoDS_Shape, t: unknown, m: unknown) => void;
      MapShapes?: (s: TopoDS_Shape, t: unknown, m: unknown) => void;
    };
  };
  const pairs: string[] = [];
  if (typeof ocAny.TopTools_IndexedMapOfShape_1 === 'function' && ocAny.TopExp) {
    const faceMap = scope.track(new ocAny.TopTools_IndexedMapOfShape_1());
    const mapFn = ocAny.TopExp.MapShapes_1 ?? ocAny.TopExp.MapShapes;
    if (typeof mapFn === 'function') {
      mapFn.call(ocAny.TopExp, solid, oc.TopAbs_ShapeEnum.TopAbs_FACE, faceMap);
      const ext = faceMap.Extent();
      for (let i = 1; i <= ext; i++) {
        const f = scope.track(faceMap.FindKey(i));
        let thickness = absDefault;
        for (const grp of groups) {
          if (grp.faces.some((gf) => gf.IsSame?.(f))) {
            thickness = grp.thickness;
            break;
          }
        }
        pairs.push(`${i - 1}:${-thickness}`);
      }
      return pairs.join(',');
    }
  }
  const faces = collectFaces(oc, solid, scope);
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    let thickness = absDefault;
    for (const grp of groups) {
      if (grp.faces.some((gf) => gf.IsSame?.(f))) {
        thickness = grp.thickness;
        break;
      }
    }
    pairs.push(`${i}:${-thickness}`);
  }
  return pairs.join(',');
}

function getShapeOrientValue(shape: TopoDS_Shape): OcctEnumToken {
  const anyS = shape as unknown as {
    Orientation_1?: () => { value: number } | number | string;
    Orientation?: () => { value: number } | number | string;
  };
  const raw =
    typeof anyS.Orientation_1 === 'function'
      ? anyS.Orientation_1()
      : typeof anyS.Orientation === 'function'
        ? anyS.Orientation()
        : -1;
  return getOcctEnumToken(raw) ?? -1;
}

function getSingleShellFromSolid(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape | null {
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      solid,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  const shells: TopoDS_Shape[] = [];
  while (exp.More()) {
    const sh = scope.track(oc.TopoDS.Shell_1(exp.Current()));
    if (!shells.some((s) => s.IsSame?.(sh))) {
      shells.push(sh);
    }
    exp.Next();
  }
  return shells.length === 1 ? shells[0] : null;
}

function checkInnerShellStrictlyInsideOuter(
  oc: OpenCascadeInstance,
  outerSolid: TopoDS_Shape,
  outerShell: TopoDS_Shape,
  innerShell: TopoDS_Shape,
  scope: OCCTScope
): { ok: boolean; reason: string; gate1Ms: number; gate2Ms: number } {
  // Gate 1 (fast ~18 ms): BRepClass3d_SolidClassifier_2 on true on-face UV points
  const t1 = nowMs();
  if (typeof oc.BRepClass3d_SolidClassifier_2 !== 'function' || !oc.TopAbs_State) {
    return { ok: false, reason: 'SolidClassifier unavailable', gate1Ms: 0, gate2Ms: 0 };
  }
  const cls = scope.track(new oc.BRepClass3d_SolidClassifier_2(outerSolid));
  const inVal = getOcctEnumToken(oc.TopAbs_State.TopAbs_IN);
  const innerFaces = collectFaces(oc, innerShell, scope);
  if (innerFaces.length === 0) {
    return { ok: false, reason: 'innerShell has 0 faces', gate1Ms: nowMs() - t1, gate2Ms: 0 };
  }
  for (let fi = 0; fi < innerFaces.length; fi++) {
    const f = innerFaces[fi];
    const adapt = scope.track(new oc.BRepAdaptor_Surface_2(f, true));
    if (
      typeof adapt.FirstUParameter !== 'function' ||
      typeof adapt.LastUParameter !== 'function' ||
      typeof adapt.FirstVParameter !== 'function' ||
      typeof adapt.LastVParameter !== 'function' ||
      typeof adapt.Value !== 'function'
    ) {
      return {
        ok: false,
        reason: `BRepAdaptor_Surface UV evaluator unavailable on inner face #${fi}`,
        gate1Ms: Math.max(0, nowMs() - t1),
        gate2Ms: 0,
      };
    }
    const u1 = adapt.FirstUParameter();
    const u2 = adapt.LastUParameter();
    const v1 = adapt.FirstVParameter();
    const v2 = adapt.LastVParameter();
    const uvSamples: Array<[number, number]> = [
      [(u1 + u2) * 0.5, (v1 + v2) * 0.5],
      [u1 + 0.33 * (u2 - u1), v1 + 0.33 * (v2 - v1)],
      [u1 + 0.67 * (u2 - u1), v1 + 0.67 * (v2 - v1)],
    ];
    let faceIn = false;
    for (const [u, v] of uvSamples) {
      const pt = scope.track(adapt.Value(u, v));
      cls.Perform(pt, 1e-3);
      if (getOcctEnumToken(cls.State()) === inVal) {
        faceIn = true;
        break;
      }
    }
    if (!faceIn) {
      return {
        ok: false,
        reason: `inner face #${fi} not strictly IN outer solid`,
        gate1Ms: Math.max(0, nowMs() - t1),
        gate2Ms: 0,
      };
    }
  }
  const gate1Ms = Math.max(0, nowMs() - t1);

  // Gate 2 (exact zero-intersection check):
  // Conservative 3D coarse-mesh separation pre-check (linDefl=0.08 => chord error <= 0.08 mm per shell).
  // If exact 3D triangle distance between every outer/inner face pair > 0.21 mm (0.08*2 + 0.05),
  // real surfaces are guaranteed separated by >= 0.05 mm >> 1e-4 mm (zero false negatives).
  // Any missing mesh, face-count mismatch, or close/intersecting pair falls back to FuzzyBoolean(COMMON=2).
  const t2 = nowMs();
  const outerFaces = collectFaces(oc, outerShell, scope);
  if (outerFaces.length > 0 && innerFaces.length > 0) {
    const linDefl = 0.08;
    const angDefl = 0.5;
    const sepMargin = linDefl * 2 + 0.05;
    const outerMeshes = buildCoarseFaceTriAABBs(oc, outerShell, outerFaces.length, linDefl, angDefl);
    const innerMeshes =
      outerMeshes && outerMeshes.every((m): m is CoarseFaceTriMesh => m !== null)
        ? buildCoarseFaceTriAABBs(oc, innerShell, innerFaces.length, linDefl, angDefl)
        : null;
    if (
      outerMeshes &&
      innerMeshes &&
      outerMeshes.every((m): m is CoarseFaceTriMesh => m !== null) &&
      innerMeshes.every((m): m is CoarseFaceTriMesh => m !== null)
    ) {
      let coarseSeparated = true;
      for (let i = 0; i < outerMeshes.length && coarseSeparated; i++) {
        const oMesh = outerMeshes[i];
        if (!oMesh) {
          coarseSeparated = false;
          break;
        }
        for (let j = 0; j < innerMeshes.length; j++) {
          const iMesh = innerMeshes[j];
          if (!iMesh || coarseFaceMeshesWithinMargin(oMesh, iMesh, sepMargin)) {
            coarseSeparated = false;
            break;
          }
        }
      }
      if (coarseSeparated) {
        return {
          ok: true,
          reason: 'ok (coarse-3d-separated)',
          gate1Ms,
          gate2Ms: Math.max(0, nowMs() - t2),
        };
      }
    }
  }

  const facade = oc.FwcKernelFacade;
  if (!facade || typeof facade.FuzzyBoolean !== 'function') {
    return {
      ok: false,
      reason: 'FuzzyBoolean unavailable for Gate 2',
      gate1Ms,
      gate2Ms: Math.max(0, nowMs() - t2),
    };
  }
  const commonRes = scope.track(
    facade.FuzzyBoolean(2, outerShell, innerShell, 1e-4, true, true, false)
  );
  const gate2Ms = Math.max(0, nowMs() - t2);
  if (!commonRes.IsOk()) {
    return {
      ok: false,
      reason: `Shell COMMON failed: ${commonRes.ErrorMessage()}`,
      gate1Ms,
      gate2Ms,
    };
  }
  const commonShape = scope.track(commonRes.Shape());
  const cFaces = collectFaces(oc, commonShape, scope).length;
  const eExp = scope.track(
    new oc.TopExp_Explorer_2(
      commonShape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  let cEdges = 0;
  while (eExp.More()) {
    cEdges++;
    eExp.Next();
  }
  if (cFaces !== 0 || cEdges !== 0) {
    return {
      ok: false,
      reason: `Shell COMMON non-empty (faces=${cFaces}, edges=${cEdges})`,
      gate1Ms,
      gate2Ms,
    };
  }
  return { ok: true, reason: 'ok', gate1Ms, gate2Ms };
}

function assembleDirectHollowSolid(
  oc: OpenCascadeInstance,
  outerShell: TopoDS_Shape,
  innerShell: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape | null {
  const revRaw = oc.TopAbs_Orientation?.TopAbs_REVERSED;
  const revVal = getOcctEnumToken(revRaw) ?? 1;
  const shellCast = oc.TopoDS.Shell_1;
  if (
    typeof shellCast !== 'function' ||
    typeof outerShell.Reversed !== 'function' ||
    typeof innerShell.Reversed !== 'function'
  ) {
    return null;
  }
  const outerFwd =
    getShapeOrientValue(outerShell) === revVal
      ? scope.track(shellCast.call(oc.TopoDS, outerShell.Reversed()))
      : outerShell;
  const innerFwd =
    getShapeOrientValue(innerShell) === revVal
      ? scope.track(shellCast.call(oc.TopoDS, innerShell.Reversed()))
      : innerShell;
  if (typeof innerFwd.Reversed !== 'function') {
    return null;
  }
  const innerRev = scope.track(shellCast.call(oc.TopoDS, innerFwd.Reversed()));

  const BuilderCtor = oc.BRep_Builder ?? oc.BRep_Builder_1;
  if (typeof BuilderCtor !== 'function' || typeof oc.TopoDS_Solid !== 'function') {
    return null;
  }
  const builder = scope.track(new BuilderCtor());
  const hollow = scope.track(new oc.TopoDS_Solid());
  if (typeof builder.MakeSolid !== 'function') {
    return null;
  }
  builder.MakeSolid(hollow);
  builder.Add(hollow, outerFwd);
  builder.Add(hollow, innerRev);
  return hollow;
}

function convertOffsetFaceToBSpline(
  oc: OpenCascadeInstance,
  offFace: TopoDS_Face,
  scope: OCCTScope
): TopoDS_Face | null {
  const ocAny = oc as unknown as {
    BRepOffsetAPI_ThruSections?: new (
      isSolid: boolean,
      ruled: boolean,
      pres3d: number
    ) => {
      AddWire: (w: TopoDS_Shape) => void;
      Build: () => void;
      IsDone: () => boolean;
      Shape: () => TopoDS_Shape;
      delete: () => void;
    };
    GeomAPI_PointsToBSpline_2?: new (
      pts: unknown,
      degMin: number,
      degMax: number,
      continuity: unknown,
      tol3d: number
    ) => {
      IsDone: () => boolean;
      Curve: () => { get: () => unknown; delete: () => void };
      delete: () => void;
    };
    Handle_Geom_Curve_2?: new (c: unknown) => { delete: () => void };
    BRepBuilderAPI_MakeEdge_24?: new (c: unknown) => {
      IsDone: () => boolean;
      Edge: () => TopoDS_Shape;
      delete: () => void;
    };
    BRepBuilderAPI_MakeWire_2?: new (e: TopoDS_Shape) => {
      IsDone: () => boolean;
      Wire: () => TopoDS_Shape;
      delete: () => void;
    };
    TColgp_Array1OfPnt_2?: new (lower: number, upper: number) => {
      SetValue: (idx: number, p: unknown) => void;
      delete: () => void;
    };
    GeomAbs_Shape?: { GeomAbs_C2?: unknown };
  };
  if (
    typeof ocAny.BRepOffsetAPI_ThruSections !== 'function' ||
    typeof ocAny.GeomAPI_PointsToBSpline_2 !== 'function' ||
    typeof ocAny.Handle_Geom_Curve_2 !== 'function' ||
    typeof ocAny.BRepBuilderAPI_MakeEdge_24 !== 'function' ||
    typeof ocAny.BRepBuilderAPI_MakeWire_2 !== 'function' ||
    typeof ocAny.TColgp_Array1OfPnt_2 !== 'function' ||
    typeof oc.BRepAdaptor_Surface_2 !== 'function' ||
    ocAny.GeomAbs_Shape?.GeomAbs_C2 === undefined
  ) {
    return null;
  }

  const localScope = new OCCTScope();
  try {
    const ad = localScope.track(new oc.BRepAdaptor_Surface_2(offFace, true));
    const adFull = localScope.track(new oc.BRepAdaptor_Surface_2(offFace, false));
    if (
      typeof ad.FirstUParameter !== 'function' ||
      typeof ad.LastUParameter !== 'function' ||
      typeof ad.FirstVParameter !== 'function' ||
      typeof ad.LastVParameter !== 'function' ||
      typeof adFull.FirstUParameter !== 'function' ||
      typeof adFull.LastUParameter !== 'function' ||
      typeof adFull.FirstVParameter !== 'function' ||
      typeof adFull.LastVParameter !== 'function' ||
      typeof adFull.Value !== 'function'
    ) {
      return null;
    }

    const u1 = ad.FirstUParameter();
    const u2 = ad.LastUParameter();
    const v1 = ad.FirstVParameter();
    const v2 = ad.LastVParameter();
    const du = u2 - u1;
    const dv = v2 - v1;
    if (!Number.isFinite(du) || !Number.isFinite(dv) || du <= 1e-9 || dv <= 1e-9) {
      return null;
    }

    const adFullClosed = adFull as unknown as {
      IsUClosed?: () => boolean;
      IsVClosed?: () => boolean;
    };
    if (adFullClosed.IsUClosed?.() || adFullClosed.IsVClosed?.()) {
      return null;
    }

    const fu1 = adFull.FirstUParameter();
    const fu2 = adFull.LastUParameter();
    const fv1 = adFull.FirstVParameter();
    const fv2 = adFull.LastVParameter();
    const padFrac = 0.05;
    const eu1 = Math.max(fu1, u1 - du * padFrac);
    const eu2 = Math.min(fu2, u2 + du * padFrac);
    const ev1 = Math.max(fv1, v1 - dv * padFrac);
    const ev2 = Math.min(fv2, v2 + dv * padFrac);

    const nU = 17;
    const nV = 13;
    const thru = localScope.track(new ocAny.BRepOffsetAPI_ThruSections(false, false, 1e-4));
    const c2 = ocAny.GeomAbs_Shape.GeomAbs_C2;

    for (let iv = 0; iv < nV; iv++) {
      const v = ev1 + ((ev2 - ev1) * iv) / (nV - 1);
      const arr = localScope.track(new ocAny.TColgp_Array1OfPnt_2(1, nU));
      for (let iu = 0; iu < nU; iu++) {
        const u = eu1 + ((eu2 - eu1) * iu) / (nU - 1);
        const p = localScope.track(adFull.Value(u, v));
        arr.SetValue(iu + 1, p);
      }
      const fit = localScope.track(new ocAny.GeomAPI_PointsToBSpline_2(arr, 3, 8, c2, 1e-4));
      if (!fit.IsDone()) return null;
      const curve = localScope.track(fit.Curve());
      // Handle_Geom_Curve_2 adds an intrusive refcount; safe to dispose both handles in localScope.
      const hCurve = localScope.track(new ocAny.Handle_Geom_Curve_2(curve.get()));
      const me = localScope.track(new ocAny.BRepBuilderAPI_MakeEdge_24(hCurve));
      if (!me.IsDone()) return null;
      const edge = localScope.track(me.Edge());
      const mw = localScope.track(new ocAny.BRepBuilderAPI_MakeWire_2(edge));
      if (!mw.IsDone()) return null;
      thru.AddWire(localScope.track(mw.Wire()));
    }

    thru.Build();
    if (!thru.IsDone()) return null;
    const loftShape = localScope.track(thru.Shape());
    if (!loftShape || loftShape.IsNull()) return null;
    const fExp = localScope.track(
      new oc.TopExp_Explorer_2(
        loftShape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    if (!fExp.More()) return null;
    const bspFace = oc.TopoDS.Face_1(fExp.Current());
    if (!bspFace || bspFace.IsNull()) return null;
    return scope.track(bspFace);
  } catch {
    return null;
  } finally {
    localScope.dispose();
  }
}

/**
 * Workaround for OCCT 7.6.2 STEP round-trip bug on OFFSET_SURFACE wrapping a
 * SURFACE_OF_REVOLUTION (which blows shared edge tolerances up to >10 mm and
 * shifts surface area by tens of mm² on re-import). Converts only those
 * revolution-offset faces to equivalent smooth cubic BSpline surfaces before
 * passing the face set to BuildVolumeFromFaces.
 * Returns null if no such face is present so callers use BuildOffsetCavityVolume directly.
 */
function buildRevolSafeOffsetFacesCompound(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  faceOffsetsCsv: string,
  extendDistanceMm: number,
  scope: OCCTScope
): { compound: TopoDS_Shape; replacedRevolCount: number } | null {
  const revolRaw = oc.GeomAbs_SurfaceType?.GeomAbs_SurfaceOfRevolution;
  const offRaw = oc.GeomAbs_SurfaceType?.GeomAbs_OffsetSurface;
  const planeRaw = oc.GeomAbs_SurfaceType?.GeomAbs_Plane;
  const cylRaw = oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder;
  const coneRaw = oc.GeomAbs_SurfaceType?.GeomAbs_Cone;
  const extrRaw = oc.GeomAbs_SurfaceType?.GeomAbs_SurfaceOfExtrusion;
  const getEnumVal = (raw: unknown): OcctEnumToken | undefined => getOcctEnumToken(raw);
  const revolVal = getEnumVal(revolRaw);
  const offVal = getEnumVal(offRaw);
  const planeVal = getEnumVal(planeRaw);
  const cylVal = getEnumVal(cylRaw);
  const coneVal = getEnumVal(coneRaw);
  const extrVal = getEnumVal(extrRaw);
  if (revolVal === undefined || offVal === undefined) return null;

  const ocAny = oc as unknown as {
    TopTools_IndexedMapOfShape_1?: new () => {
      Extent: () => number;
      FindKey: (idx: number) => TopoDS_Shape;
      delete: () => void;
    };
    TopExp?: {
      MapShapes_1?: (s: TopoDS_Shape, t: unknown, m: unknown) => void;
      MapShapes?: (s: TopoDS_Shape, t: unknown, m: unknown) => void;
    };
  };
  const BuilderCtor = oc.BRep_Builder ?? oc.BRep_Builder_1;
  if (
    typeof ocAny.TopTools_IndexedMapOfShape_1 !== 'function' ||
    !ocAny.TopExp ||
    typeof BuilderCtor !== 'function' ||
    typeof oc.TopoDS_Compound !== 'function' ||
    typeof oc.BRepOffsetAPI_MakeOffsetShape_1 !== 'function'
  ) {
    return null;
  }

  const mapFn = ocAny.TopExp.MapShapes_1 ?? ocAny.TopExp.MapShapes;
  if (typeof mapFn !== 'function') return null;

  const entries = faceOffsetsCsv
    .split(',')
    .map((p) => {
      const [fiStr, offStr] = p.split(':');
      return { faceIdx: Number(fiStr), signedOffset: Number(offStr) };
    })
    .filter((e) => Number.isInteger(e.faceIdx) && e.faceIdx >= 0 && Number.isFinite(e.signedOffset));
  if (entries.length === 0) return null;

  const faceMap = scope.track(new ocAny.TopTools_IndexedMapOfShape_1());
  mapFn.call(ocAny.TopExp, solid, oc.TopAbs_ShapeEnum.TopAbs_FACE, faceMap);
  const faceCount = faceMap.Extent();

  // Fast pre-check: bail out immediately if solid has zero SurfaceOfRevolution faces.
  let hasRevol = false;
  for (const ent of entries) {
    if (ent.faceIdx >= faceCount || Math.abs(ent.signedOffset) <= 1e-7) continue;
    const f = scope.track(oc.TopoDS.Face_1(faceMap.FindKey(ent.faceIdx + 1)));
    const ad = scope.track(new oc.BRepAdaptor_Surface_2(f, false));
    if (getOcctEnumToken(ad.GetType()) === revolVal) {
      hasRevol = true;
      break;
    }
  }
  if (!hasRevol) return null;

  const builder = scope.track(new BuilderCtor());
  const compound = scope.track(new oc.TopoDS_Compound());
  if (typeof builder.MakeCompound !== 'function') return null;
  builder.MakeCompound(compound);

  let builtFaceCount = 0;
  let replacedRevolCount = 0;

  for (const ent of entries) {
    if (ent.faceIdx >= faceCount) continue;
    const srcFace = scope.track(oc.TopoDS.Face_1(faceMap.FindKey(ent.faceIdx + 1)));
    const srcAd = scope.track(new oc.BRepAdaptor_Surface_2(srcFace, false));
    const srcSt = getOcctEnumToken(srcAd.GetType());

    let offFace: TopoDS_Face = srcFace;
    let valid = false;
    if (Math.abs(ent.signedOffset) > 1e-7) {
      try {
        const mk = scope.track(new oc.BRepOffsetAPI_MakeOffsetShape_1());
        if (typeof mk.PerformBySimple !== 'function') return null;
        mk.PerformBySimple(srcFace, ent.signedOffset);
        if (mk.IsDone()) {
          const shp = scope.track(mk.Shape());
          if (shp && !shp.IsNull()) {
            const fExp = scope.track(
              new oc.TopExp_Explorer_2(
                shp,
                oc.TopAbs_ShapeEnum.TopAbs_FACE,
                oc.TopAbs_ShapeEnum.TopAbs_SHAPE
              )
            );
            if (fExp.More()) {
              offFace = scope.track(oc.TopoDS.Face_1(fExp.Current()));
              valid = !offFace.IsNull();
            }
          }
        }
      } catch {
        valid = false;
      }
    } else {
      valid = true;
    }
    if (!valid) continue;

    let finalFace: TopoDS_Face = offFace;
    const offAd = scope.track(new oc.BRepAdaptor_Surface_2(offFace, false));
    const offSt = getOcctEnumToken(offAd.GetType());
    const offClosed = offAd as unknown as { IsUClosed?: () => boolean; IsVClosed?: () => boolean };

    if (srcSt === revolVal && offSt === offVal) {
      const converted = convertOffsetFaceToBSpline(oc, offFace, scope);
      if (converted) {
        finalFace = converted;
        replacedRevolCount++;
      }
    } else if (
      extendDistanceMm > 1e-6 &&
      (offSt === planeVal || offSt === cylVal || offSt === coneVal || offSt === extrVal) &&
      typeof oc.BRepLib?.ExtendFace === 'function' &&
      typeof oc.TopoDS_Face === 'function'
    ) {
      try {
        const extFace = scope.track(new oc.TopoDS_Face());
        const uc = offClosed.IsUClosed?.() ?? false;
        const vc = offClosed.IsVClosed?.() ?? false;
        oc.BRepLib.ExtendFace(offFace, extendDistanceMm, !uc, !uc, !vc, !vc, extFace);
        if (extFace && !extFace.IsNull()) {
          finalFace = extFace;
        }
      } catch {
        // Keep unextended offset face
      }
    }

    builder.Add(compound, finalFace);
    builtFaceCount++;
  }

  if (builtFaceCount === 0 || replacedRevolCount === 0) {
    return null;
  }
  return { compound, replacedRevolCount };
}

function tryBuildCavityVolumeFallback(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  absDefault: number,
  groups: ResolvedThicknessGroup[],
  origVol: number,
  scope: OCCTScope,
  deadlineMs?: number
): TopoDS_Shape | null {
  const facade = oc.FwcKernelFacade;
  if (
    !facade ||
    typeof facade.BuildOffsetCavityVolume !== 'function' ||
    typeof facade.WriteBinShape !== 'function' ||
    typeof facade.ReadBinShape !== 'function'
  ) {
    return null;
  }

  const faceOffsetsCsv = buildFaceOffsetsCsvExact(oc, solid, absDefault, groups, scope);
  if (!faceOffsetsCsv) return null;

  let solidBuf: { delete: () => void; ByteLength?: () => number } | null = null;
  try {
    solidBuf = facade.WriteBinShape(solid);
    if (!solidBuf || (typeof solidBuf.ByteLength === 'function' && solidBuf.ByteLength() === 0)) {
      return null;
    }

    // Attempt 1 (primary) + at most 1 deterministic escalation retry
    const attempts = [
      { extDist: 3.0, fuzzyVal: 1e-4, deadlineMs: 30000 },
      { extDist: 5.0, fuzzyVal: 1e-3, deadlineMs: 30000 },
    ];
    // Disable bit 1 (strictInsideRefBBox): OCCT BRepBndLib::Add control-polygon inflation
    // falsely rejects valid OffsetSurface/BSpline cavities (e.g. exam-301-2 ACTUAL_R15).
    // Keep: ShapeFix (1) + requireSmallerThanRefVol (4) + orientForward (8) = 13.
    const optionsBitmask = 13;

    for (let idx = 0; idx < attempts.length; idx++) {
      const cfg = attempts[idx];
      if (deadlineMs !== undefined && Number.isFinite(deadlineMs) && nowMs() >= deadlineMs) {
        return null;
      }
      const attemptDeadlineMs =
        deadlineMs !== undefined && Number.isFinite(deadlineMs)
          ? Math.max(100, Math.min(cfg.deadlineMs, deadlineMs - nowMs()))
          : cfg.deadlineMs;
      let cavRes: {
        IsOk: () => boolean;
        TimedOut: () => boolean;
        StatusCode: () => number;
        BinResult: () => { ByteLength: () => number };
        PreflightJson: () => string;
        TimingsJson: () => string;
        ErrorMessage: () => string;
        delete: () => void;
      } | null = null;
      try {
        let usedRevolSafe = false;
        if (typeof facade.BuildVolumeFromFaces === 'function') {
          const revolSafe = buildRevolSafeOffsetFacesCompound(
            oc,
            solid,
            faceOffsetsCsv,
            cfg.extDist,
            scope
          );
          if (revolSafe) {
            let facesBuf: { delete: () => void; ByteLength?: () => number } | null = null;
            try {
              facesBuf = facade.WriteBinShape(revolSafe.compound);
              if (
                facesBuf &&
                (typeof facesBuf.ByteLength !== 'function' || facesBuf.ByteLength() > 0)
              ) {
                const bvfRes = facade.BuildVolumeFromFaces(
                  facesBuf as never,
                  solidBuf as never,
                  cfg.fuzzyVal,
                  attemptDeadlineMs,
                  optionsBitmask
                );
                if (bvfRes.IsOk() && bvfRes.BinResult().ByteLength() > 0) {
                  cavRes = bvfRes;
                  usedRevolSafe = true;
                } else {
                  bvfRes.delete();
                }
              }
            } finally {
              facesBuf?.delete();
            }
          }
        }
        if (!cavRes) {
          cavRes = facade.BuildOffsetCavityVolume(
            solidBuf as never,
            faceOffsetsCsv,
            cfg.extDist,
            cfg.fuzzyVal,
            attemptDeadlineMs,
            optionsBitmask
          );
        }
        const preRaw = cavRes.PreflightJson();
        const timingsRaw = cavRes.TimingsJson();
        const skippedOffsetCount = (preRaw.match(/skipped-analytic-closed-or-revol/g) ?? []).length;

        if (!cavRes.IsOk() || cavRes.BinResult().ByteLength() === 0) {
          console.warn('[thickSolidMultiThickness] BuildOffsetCavityVolume failed', {
            attempt: idx + 1,
            extDist: cfg.extDist,
            fuzzyVal: cfg.fuzzyVal,
            optionsBitmask,
            statusCode: cavRes.StatusCode(),
            timedOut: cavRes.TimedOut(),
            skippedOffsetCount,
            error: cavRes.ErrorMessage(),
            timings: timingsRaw,
            preflight: preRaw,
          });
          if (cavRes.TimedOut()) return null;
          continue;
        }

        const cavityShape = scope.track(facade.ReadBinShape(cavRes.BinResult() as never));
        if (!cavityShape || cavityShape.IsNull()) continue;

        const cavityDiag = inspectSolidTopologyDiagnostics(oc, cavityShape, 1e-3);
        const cavityVol = computeShapeVolume(oc, cavityShape, scope);
        const cavityEdgeAudit =
          cavityDiag && cavityDiag.edgeIncidence.inc1Free > 0
            ? inspectInc1FreeEdgesBenign(oc, cavityShape)
            : null;
        const cavityCheckOk =
          cavityVol > 1e-4 &&
          (origVol <= 1e-4 || cavityVol < origVol) &&
          cavityDiag !== null &&
          cavityDiag.isValid &&
          cavityDiag.totalIssueCount === 0 &&
          cavityDiag.solidCount === 1 &&
          cavityDiag.shellCount === 1 &&
          cavityDiag.islandCount === 1 &&
          (cavityDiag.freeBounds?.closedLoopCount ?? 0) === 0 &&
          (cavityDiag.freeBounds?.openLoopCount ?? 0) === 0 &&
          (cavityDiag.edgeIncidence.inc1Free === 0 ||
            (cavityEdgeAudit !== null && cavityEdgeAudit.realFreeCount === 0));
        if (!cavityCheckOk) {
          console.warn('[thickSolidMultiThickness] BuildOffsetCavityVolume cavity rejected', {
            attempt: idx + 1,
            cavityVol,
            origVol,
            cavityDiag,
            cavityEdgeAudit,
          });
          continue;
        }

        // FORBIDDEN: Do NOT call HealShellOrSolid(mode=0) on dual-shell hollow solids;
        // ShapeFix_Solid drops the inner cavity shell and leaves only the 12F outer shell.

        // Primary assembly: FIX_4_DIRECT_HOLLOW guarded by double non-intersection check
        const outerShell = getSingleShellFromSolid(oc, solid, scope);
        const innerShell = getSingleShellFromSolid(oc, cavityShape, scope);
        if (outerShell && innerShell) {
          const guard = checkInnerShellStrictlyInsideOuter(
            oc,
            solid,
            outerShell,
            innerShell,
            scope
          );
          if (guard.ok) {
            const directHollow = assembleDirectHollowSolid(oc, outerShell, innerShell, scope);
            if (directHollow && !directHollow.IsNull()) {
              const shellVol = computeShapeVolume(oc, directHollow, scope);
              const shellDiag = inspectSolidTopologyDiagnostics(oc, directHollow, 1e-3);
              const shellEdgeAudit =
                shellDiag && shellDiag.edgeIncidence.inc1Free > 0
                  ? inspectInc1FreeEdgesBenign(oc, directHollow)
                  : null;
              const val = shellDiag
                ? validateClosedHollowDiagnostics(shellDiag, shellEdgeAudit, {
                    outerVol: origVol,
                    cavityVol,
                    shellVol,
                    expectedShellCount: 2,
                    volRelTol: 0.005,
                  })
                : { ok: false, reasons: ['InspectShapeDiagnostics unavailable'] };
              if (val.ok) {
                console.info('[thickSolidMultiThickness] BuildOffsetCavityVolume direct hollow succeeded', {
                  attempt: idx + 1,
                  extDist: cfg.extDist,
                  fuzzyVal: cfg.fuzzyVal,
                  optionsBitmask,
                  usedRevolSafe,
                  skippedOffsetCount,
                  gate1Ms: Number(guard.gate1Ms.toFixed(1)),
                  gate2Ms: Number(guard.gate2Ms.toFixed(1)),
                  cavityVol: Number(cavityVol.toFixed(2)),
                  shellVol: Number(shellVol.toFixed(2)),
                  shellFaces: shellDiag?.faceCount,
                  inc1Free: shellDiag?.edgeIncidence.inc1Free,
                  benignFree: shellEdgeAudit?.benignCount ?? 0,
                  timings: timingsRaw,
                });
                return directHollow;
              }
              console.warn('[thickSolidMultiThickness] Direct hollow assembly rejected', {
                attempt: idx + 1,
                reasons: val.reasons,
                shellVol,
                cavityVol,
                origVol,
              });
            }
          } else {
            console.warn('[thickSolidMultiThickness] Direct hollow guard rejected', {
              attempt: idx + 1,
              reason: guard.reason,
              gate1Ms: Number(guard.gate1Ms.toFixed(1)),
              gate2Ms: Number(guard.gate2Ms.toFixed(1)),
            });
          }
        }

        // Fallback: FuzzyBoolean(CUT) strictly gated by validateClosedHollowDiagnostics
        const tCut0 = nowMs();
        const cutRes = scope.track(
          facade.FuzzyBoolean(1, solid, cavityShape, cfg.fuzzyVal, true, true, true)
        );
        const cutMs = Math.max(0, nowMs() - tCut0);
        if (!cutRes.IsOk()) {
          console.warn('[thickSolidMultiThickness] Cavity FuzzyBoolean CUT failed', {
            attempt: idx + 1,
            fuzzyVal: cfg.fuzzyVal,
            cutMs: Number(cutMs.toFixed(1)),
            error: cutRes.ErrorMessage(),
          });
          continue;
        }
        const hollowShape = scope.track(cutRes.Shape());
        const hollowVol = computeShapeVolume(oc, hollowShape, scope);
        const hollowDiag = inspectSolidTopologyDiagnostics(oc, hollowShape, 1e-3);
        const hollowEdgeAudit =
          hollowDiag && hollowDiag.edgeIncidence.inc1Free > 0
            ? inspectInc1FreeEdgesBenign(oc, hollowShape)
            : null;
        const cutVal = hollowDiag
          ? validateClosedHollowDiagnostics(hollowDiag, hollowEdgeAudit, {
              outerVol: origVol,
              cavityVol,
              shellVol: hollowVol,
              expectedShellCount: 2,
              volRelTol: 0.005,
            })
          : { ok: false, reasons: ['InspectShapeDiagnostics unavailable'] };
        if (cutVal.ok) {
          console.info('[thickSolidMultiThickness] BuildOffsetCavityVolume CUT fallback succeeded', {
            attempt: idx + 1,
            extDist: cfg.extDist,
            fuzzyVal: cfg.fuzzyVal,
            optionsBitmask,
            skippedOffsetCount,
            cavityVol: Number(cavityVol.toFixed(2)),
            shellVol: Number(hollowVol.toFixed(2)),
            shellFaces: hollowDiag?.faceCount,
            cutMs: Number(cutMs.toFixed(1)),
            timings: timingsRaw,
          });
          return hollowShape;
        }
        console.warn('[thickSolidMultiThickness] Cavity CUT result failed strict checks', {
          attempt: idx + 1,
          reasons: cutVal.reasons,
          hollowVol,
          origVol,
          cutMs: Number(cutMs.toFixed(1)),
        });
      } finally {
        try {
          cavRes?.delete();
        } catch {
          // ignore
        }
      }
    }
    return null;
  } catch (err: unknown) {
    console.warn('[thickSolidMultiThickness] BuildOffsetCavityVolume fallback threw', {
      error: formatOffsetError(err),
    });
    return null;
  } finally {
    try {
      solidBuf?.delete();
    } catch {
      // ignore
    }
  }
}

/**
 * 判斷封閉多厚度薄殼是否含非解析曲面（BSpline / SurfaceOfRevolution / Offset / Bezier），
 * 此類混編實體在 OCCT MakeOffsetShape 常拋出 FirstImageFrom 並耗時 2.5~2.7s，
 * 應優先直走 BuildOffsetCavityVolume 內腔建構管線。
 */
export function shouldPreferCavityVolumeOverOffsetShape(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  void scope;
  const facade = oc.FwcKernelFacade;
  if (
    !facade ||
    typeof facade.BuildOffsetCavityVolume !== 'function' ||
    typeof facade.WriteBinShape !== 'function' ||
    typeof facade.ReadBinShape !== 'function' ||
    !solid ||
    solid.IsNull()
  ) {
    return false;
  }
  const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
  const bsplineVal = getOcctEnumToken(surfEnum?.GeomAbs_BSplineSurface);
  const revolVal = getOcctEnumToken(surfEnum?.GeomAbs_SurfaceOfRevolution);
  const offsetVal = getOcctEnumToken(surfEnum?.GeomAbs_OffsetSurface);
  const bezierVal = getOcctEnumToken(surfEnum?.GeomAbs_BezierSurface);

  const localScope = new OCCTScope();
  try {
    const exp = localScope.track(
      new oc.TopExp_Explorer_2(
        solid,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (exp.More()) {
      const fRaw = localScope.track(exp.Current());
      if (fRaw && !fRaw.IsNull()) {
        const face = localScope.track(oc.TopoDS.Face_1(fRaw));
        const adapt = localScope.track(new oc.BRepAdaptor_Surface_2(face, false));
        const st = getOcctEnumToken(adapt.GetType?.());
        if (
          st !== undefined &&
          (st === bsplineVal || st === revolVal || st === offsetVal || st === bezierVal)
        ) {
          return true;
        }
      }
      exp.Next();
    }
    return false;
  } catch {
    return false;
  } finally {
    localScope.dispose();
  }
}

/**
 * 對單一 Solid 執行多厚度薄殼運算（支援封閉與開口、向內與向外）
 */
export function shellSingleSolidMultiThickness(
  oc: OpenCascadeInstance,
  params: MultiThicknessShellParams,
  scope: OCCTScope
): TopoDS_Shape {
  const {
    solid,
    defaultThickness,
    isOutward,
    openingFaces,
    faceThicknessOverrides,
    closingTolerance,
    deadlineMs,
    shellSingleSolidOpenFn,
  } = params;

  const absDefault = Math.abs(defaultThickness);
  if (absDefault <= 1e-6) {
    throw new Error('ThickSolid (Shell) thickness must not be zero.');
  }

  // 1. 解析與檢查特殊面厚度群組
  const allSolidFaces = collectFaces(oc, solid, scope);
  const overriddenFaces: TopoDS_Face[] = [];
  const groups: ResolvedThicknessGroup[] = [];

  for (const ov of faceThicknessOverrides) {
    if (!ov.faces || ov.faces.length === 0) continue;
    const t = Math.abs(ov.thickness);
    if (!Number.isFinite(t) || t <= 1e-6) {
      throw new Error(`ThickSolid (Shell) special face thickness must be > 0 (got ${ov.thickness}).`);
    }
    const resolvedFaces: TopoDS_Face[] = [];
    for (const ref of ov.faces) {
      const resolved = requireResolvedSubShape(
        oc,
        solid,
        ref,
        '薄殼特殊面厚度 (Shell)',
        scope
      );
      const faceShape = resolved.resolvedShape;
      if (!faceShape || faceShape.IsNull()) continue;
      const face = scope.track(oc.TopoDS.Face_1(faceShape));
      if (openingFaces.some((of) => of.IsSame?.(face))) {
        throw new Error('ThickSolid (Shell): 同一表面不可同時指定為開口面與特殊厚度面');
      }
      if (!resolvedFaces.some((rf) => rf.IsSame?.(face))) {
        resolvedFaces.push(face);
        overriddenFaces.push(face);
      }
    }
    if (resolvedFaces.length > 0) {
      groups.push({ thickness: t, faces: resolvedFaces });
    }
  }

  // 若無有效特殊面群組，應不應進入此路徑（容錯保底）
  if (groups.length === 0) {
    throw new Error('Multi-thickness shell called with no valid override faces.');
  }

  // 2. 計算基準最小壁厚 tMin 與需額外分割/增厚的群組
  const tMin = Math.min(absDefault, ...groups.map((g) => g.thickness));
  const extraGroups: ResolvedThicknessGroup[] = groups.filter((g) => g.thickness > tMin + 1e-6);

  if (absDefault > tMin + 1e-6) {
    const defaultRemainingFaces = allSolidFaces.filter(
      (f) =>
        !openingFaces.some((of) => of.IsSame?.(f)) &&
        !overriddenFaces.some((ovf) => ovf.IsSame?.(f))
    );
    if (defaultRemainingFaces.length > 0) {
      extraGroups.push({ thickness: absDefault, faces: defaultRemainingFaces });
    }
  }

  const origVol = computeShapeVolume(oc, solid, scope);

  if (!isOutward) {
    const maxWall = Math.max(absDefault, ...groups.map((g) => g.thickness));
    if (!canSolidAccommodateThickness(oc, solid, tMin, scope)) {
      throw new Error(
        `ThickSolid (Shell) operation failed: thickness (${maxWall} mm) exceeds solid dimensions.`
      );
    }

    if (openingFaces.length === 0) {
      // 封閉多厚度薄殼：含非解析混編曲面時優先直走 BuildOffsetCavityVolume，避免 tryOffsetShape 必敗耗時
      let triedCavityVolumeFirst = false;
      if (shouldPreferCavityVolumeOverOffsetShape(oc, solid, scope)) {
        triedCavityVolumeFirst = true;
        const cavityDirect = tryBuildCavityVolumeFallback(
          oc,
          solid,
          absDefault,
          groups,
          origVol,
          scope,
          deadlineMs
        );
        if (cavityDirect) {
          scope.untrack(cavityDirect);
          return cavityDirect;
        }
      }

      // 封閉多厚度薄殼：先建 tMin 基礎內腔，再逐組用更厚面的內縮曲面分割保留深側內腔
      const innerCavityAttempt = tryOffsetShape(
        oc,
        solid,
        -tMin,
        closingTolerance,
        oc.GeomAbs_JoinType.GeomAbs_Arc,
        scope,
        true,
        deadlineMs
      );
      const innerCavity = innerCavityAttempt.shape;
      if (!innerCavity || computeShapeVolume(oc, innerCavity, scope) <= 1e-6) {
        if (!innerCavity) {
          logOffsetAttemptFailure('closed.innerCavity', -tMin, innerCavityAttempt);
        }
        if (!triedCavityVolumeFirst) {
          const cavityFallback = tryBuildCavityVolumeFallback(
            oc,
            solid,
            absDefault,
            groups,
            origVol,
            scope,
            deadlineMs
          );
          if (cavityFallback) {
            scope.untrack(cavityFallback);
            return cavityFallback;
          }
        }
        const detail = innerCavityAttempt.error
          ? ` (${innerCavityAttempt.error}, ${innerCavityAttempt.elapsedMs.toFixed(1)} ms)`
          : ` (${innerCavityAttempt.elapsedMs.toFixed(1)} ms)`;
        throw new Error(
          `ThickSolid (Shell) closed inward offset failed for base thickness ${tMin} mm${detail}.`
        );
      }
      let currentCavity: TopoDS_Shape = innerCavity;

      for (const grp of extraGroups) {
        const { pairs } = buildOffsetShellsForGroup(
          oc,
          solid,
          grp.faces,
          grp.thickness,
          true,
          closingTolerance,
          scope,
          deadlineMs
        );
        const distThreshold = Math.max(tMin + 0.15, (tMin + grp.thickness) * 0.5);
        for (const { groupShell: subGroupShell, offsetShell } of pairs) {
          const chunks = splitSolidWithAutoExtend(
            oc,
            currentCavity,
            subGroupShell,
            offsetShell,
            grp.thickness,
            scope
          );

          // 對每個有效分割塊沿多個內部嚴格採樣點量測到對應子群組表皮之最小/最大距離：
          // 排除 tMin..grp.thickness 之間的淺側薄片（minDist < 中位壁厚門檻），保留深側內腔塊
          const scored = chunks.map((chunk) => {
            const { minDist, maxDist } = measureChunkGroupDistances(
              oc,
              chunk,
              subGroupShell,
              scope
            );
            return { chunk, minDist, maxDist };
          });
          scored.sort((a, b) => b.maxDist - a.maxDist);

          const kept = scored
            .filter((item) => item.minDist >= distThreshold)
            .map((item) => item.chunk);
          const finalKept = kept.length > 0 ? kept : [scored[0].chunk];
          currentCavity = fuseChunkList(oc, finalKept, scope);
        }
      }

      const mkCut = createConfiguredBooleanOp(oc, 'CUT', solid, currentCavity, undefined, scope);
      if (!mkCut.IsDone()) {
        throw new Error('ThickSolid (Shell) multi-thickness cavity boolean cut failed.');
      }
      const rawHollow = scope.track(mkCut.Shape());
      const unified = unifySameDomain(oc, rawHollow, scope, true, true, true);
      const hollowShape = unified !== rawHollow ? scope.track(unified) : rawHollow;
      const hollowVol = computeShapeVolume(oc, hollowShape, scope);
      if (
        hollowVol <= 1e-6 ||
        (origVol > 1e-6 && hollowVol >= origVol) ||
        countUniqueSolids(oc, hollowShape, scope) !== 1 ||
        !isShapeValid(oc, hollowShape, scope)
      ) {
        throw new Error('ThickSolid (Shell) closed multi-thickness operation failed validity checks.');
      }
      scope.untrack(hollowShape);
      return hollowShape;
    }

    // 開口多厚度薄殼：先建 tMin 基礎開口薄殼，再把每個特殊面組加厚板片聯集合併
    let resultShell = scope.track(
      shellSingleSolidOpenFn(oc, solid, openingFaces, -tMin, closingTolerance)
    );
    for (const grp of extraGroups) {
      const { pairs } = buildOffsetShellsForGroup(
        oc,
        solid,
        grp.faces,
        grp.thickness,
        true,
        closingTolerance,
        scope,
        deadlineMs
      );
      for (const { groupShell, offsetShell } of pairs) {
        const chunks = splitSolidWithAutoExtend(
          oc,
          solid,
          groupShell,
          offsetShell,
          grp.thickness,
          scope
        );
        const scored = chunks.map((chunk) => {
          const { minDist, maxDist } = measureChunkGroupDistances(oc, chunk, groupShell, scope);
          return { chunk, minDist, maxDist };
        });
        scored.sort((a, b) => a.minDist - b.minDist);
        const outerSlabs = scored
          .filter((item) => item.maxDist <= grp.thickness + 0.25 && item.minDist < grp.thickness - 0.05)
          .map((item) => item.chunk);
        const slabsToFuse = outerSlabs.length > 0 ? outerSlabs : [scored[0].chunk];
        for (const slab of slabsToFuse) {
          const mkFuse = createConfiguredBooleanOp(oc, 'FUSE', resultShell, slab, undefined, scope);
          if (!mkFuse.IsDone()) {
            throw new Error('ThickSolid (Shell) open multi-thickness boolean fuse failed.');
          }
          resultShell = scope.track(mkFuse.Shape());
        }
      }
      const unified = unifySameDomain(oc, resultShell, scope);
      if (unified !== resultShell) {
        resultShell = scope.track(unified);
      }
    }

    const resVol = computeShapeVolume(oc, resultShell, scope);
    if (
      resVol <= 1e-6 ||
      (origVol > 1e-6 && resVol >= origVol) ||
      countUniqueSolids(oc, resultShell, scope) !== 1 ||
      !isShapeValid(oc, resultShell, scope)
    ) {
      throw new Error('ThickSolid (Shell) open multi-thickness operation failed validity checks.');
    }
    scope.untrack(resultShell);
    return resultShell;
  }

  // 向外增厚 (isOutward === true)
  let baseOutward =
    openingFaces.length === 0
      ? (() => {
          const mkOffset = scope.track(createMakeOffsetShape(oc));
          const prog = createProgressRange(oc, scope);
          mkOffset.PerformByJoin(
            solid,
            tMin,
            closingTolerance,
            oc.BRepOffset_Mode.BRepOffset_Skin,
            false,
            false,
            oc.GeomAbs_JoinType.GeomAbs_Arc,
            false,
            prog
          );
          if (!mkOffset.IsDone()) {
            throw new Error(`ThickSolid (Shell) closed outward offset failed for ${tMin} mm.`);
          }
          const outerSolid = scope.track(mkOffset.Shape());
          const mkCut = createConfiguredBooleanOp(oc, 'CUT', outerSolid, solid, undefined, scope);
          if (!mkCut.IsDone()) {
            throw new Error('ThickSolid (Shell) closed outward cavity cut failed.');
          }
          return scope.track(mkCut.Shape());
        })()
      : scope.track(shellSingleSolidOpenFn(oc, solid, openingFaces, tMin, closingTolerance));

  for (const grp of extraGroups) {
    const mkOuter = scope.track(createMakeOffsetShape(oc));
    const prog = createProgressRange(oc, scope);
    mkOuter.PerformByJoin(
      solid,
      grp.thickness,
      closingTolerance,
      oc.BRepOffset_Mode.BRepOffset_Skin,
      false,
      false,
      oc.GeomAbs_JoinType.GeomAbs_Arc,
      false,
      prog
    );
    if (!mkOuter.IsDone()) {
      throw new Error(`ThickSolid (Shell) outward offset failed at ${grp.thickness} mm.`);
    }
    const maxOuterSolid = scope.track(mkOuter.Shape());
    const { fullGroupShell, pairs } = buildOffsetShellsForGroup(
      oc,
      solid,
      grp.faces,
      grp.thickness,
      false,
      closingTolerance,
      scope,
      deadlineMs
    );
    const offsetShell = pairs[0].offsetShell;
    const chunks = splitSolidWithAutoExtend(
      oc,
      maxOuterSolid,
      fullGroupShell,
      offsetShell,
      grp.thickness,
      scope
    );
    const scored = chunks.map((chunk) => {
      const { minDist } = measureChunkGroupDistances(oc, chunk, fullGroupShell, scope);
      return { chunk, dist: minDist };
    });
    scored.sort((a, b) => a.dist - b.dist);
    const outerSlab = scored[0].chunk;
    const mkCutSlab = createConfiguredBooleanOp(oc, 'CUT', outerSlab, solid, undefined, scope);
    if (!mkCutSlab.IsDone()) {
      throw new Error('ThickSolid (Shell) outward slab cut failed.');
    }
    const netSlab = scope.track(mkCutSlab.Shape());
    const mkFuse = createConfiguredBooleanOp(oc, 'FUSE', baseOutward, netSlab, undefined, scope);
    if (!mkFuse.IsDone()) {
      throw new Error('ThickSolid (Shell) outward fuse failed.');
    }
    baseOutward = scope.track(mkFuse.Shape());
    const unified = unifySameDomain(oc, baseOutward, scope);
    if (unified !== baseOutward) {
      baseOutward = scope.track(unified);
    }
  }

  if (countUniqueSolids(oc, baseOutward, scope) !== 1 || !isShapeValid(oc, baseOutward, scope)) {
    throw new Error('ThickSolid (Shell) outward multi-thickness operation failed validity checks.');
  }
  scope.untrack(baseOutward);
  return baseOutward;
}
