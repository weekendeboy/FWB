/**
 * 布林結果同域合併、無效除料幾何醫療與公差膨脹淨化
 * File: FreeWebCad/src/workers/cad/operations/booleanOps/booleanToleranceAndCutHealing.ts
 */

import type { Vector3D } from '../../../../types/math';
import {
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Shape,
  TopoDS_Wire,
  gp_Ax1,
  gp_Dir,
  gp_Pnt,
} from '../../../../types/occ';
import type { BooleanOperationType } from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import { createProgressRange } from '../../occtCompat';
import { captureActiveBuilderEvolution, TopoHistoryProvider } from '../../TNPEngine';
import { isKernelProfilerEnabled, profileProcedure } from '../../profiler';
import {
  assembleSolidsFromClosedShells,
  collectUniqueShellsFromShape,
  combineSolidsIntoShape,
} from '../shellAssembly';
import {
  type UnifySameDomainOptions,
  type BooleanOpWithSimplify,
  type UnifySameDomainCtor,
  isShapeTopologicallyValid,
  shouldFillBooleanHistory,
  measureSignedVolume,
  measureSignedVolumeAndCentroid,
  measureSolidVolume,
  getActiveImmutableSolidMetricsCache,
  filterDegenerateSliverSolids,
} from './booleanTypesAndConfig';

export function trySimplifyBooleanOp(op: unknown): void {
  if (!op || typeof op !== 'object') return;
  const simplifyOp = op as BooleanOpWithSimplify;
  if (typeof simplifyOp.SimplifyResult === 'function') {
    try {
      simplifyOp.SimplifyResult(true, true, 1e-12);
    } catch {
      // 若退化拓撲不支援 SimplifyResult，交由後續 UnifySameDomain 接手處理
    }
  }
}

/**
 * 執行 OCCT 同域面與共線邊統一 (`ShapeUpgrade_UnifySameDomain_2`)。
 * 預設開啟 `SetSafeInputMode(true)` 防止就地修改輸入 `TShape`，並支援 `keepShapes` 保護關鍵子形體。
 */
export function unifySameDomain(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  unifyEdgesOrOptions: boolean | UnifySameDomainOptions = true,
  unifyFaces = true,
  concatBSplines = false
): TopoDS_Shape {
  if (isKernelProfilerEnabled()) {
    const linTol =
      typeof unifyEdgesOrOptions === 'object' && unifyEdgesOrOptions !== null
        ? (unifyEdgesOrOptions.linearTolerance ?? 1e-4)
        : 1e-4;
    return profileProcedure(
      'unifySameDomain',
      'HEALING',
      'booleanToleranceAndCutHealing',
      () => unifySameDomainImpl(oc, shape, scope, unifyEdgesOrOptions, unifyFaces, concatBSplines),
      { inputShapes: [shape], tolerance: linTol }
    );
  }
  return unifySameDomainImpl(oc, shape, scope, unifyEdgesOrOptions, unifyFaces, concatBSplines);
}

function unifySameDomainImpl(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  unifyEdgesOrOptions: boolean | UnifySameDomainOptions = true,
  unifyFaces = true,
  concatBSplines = false
): TopoDS_Shape {
  void scope;
  if (!shape || shape.IsNull()) {
    return shape;
  }

  const opts: UnifySameDomainOptions =
    typeof unifyEdgesOrOptions === 'object' && unifyEdgesOrOptions !== null
      ? unifyEdgesOrOptions
      : {
          unifyEdges: unifyEdgesOrOptions,
          unifyFaces,
          concatBSplines,
        };

  const doUnifyEdges = opts.unifyEdges !== false;
  const doUnifyFaces = opts.unifyFaces !== false;
  const doConcatBSplines = opts.concatBSplines === true;
  const safeInputMode = opts.safeInputMode !== false;

  const ocRecord = oc as unknown as Record<string, unknown>;
  const UnifierCtor = (ocRecord.ShapeUpgrade_UnifySameDomain_2 ??
    ocRecord.ShapeUpgrade_UnifySameDomain_1) as UnifySameDomainCtor | undefined;

  if (typeof UnifierCtor !== 'function') {
    return shape;
  }

  try {
    let inVol = 0;
    if (opts.knownInputVolume !== undefined && Number.isFinite(opts.knownInputVolume)) {
      inVol = Math.abs(opts.knownInputVolume);
    } else {
      const cachedIn = safeInputMode ? getActiveImmutableSolidMetricsCache()?.get(shape) : undefined;
      if (cachedIn && Number.isFinite(cachedIn.volume)) {
        inVol = cachedIn.volume;
      } else {
        const inVolScope = new OCCTScope();
        try {
          inVol = measureSolidVolume(oc, shape, inVolScope);
        } finally {
          inVolScope.dispose();
        }
      }
    }
    const hasVolGuard = inVol > 1e-3;
    const volTol = Math.max(1e-2, inVol * 1e-3);

    const runUnifyPass = (linTol: number | undefined, angTol: number | undefined): TopoDS_Shape | null => {
      const localScope = new OCCTScope();
      try {
        // OCCT 7.6+ ShapeUpgrade_UnifySameDomain 在較寬鬆公差下偶會改寫輸入形體，
        // 於有 BRepBuilderAPI_Copy_2 時先以 copyGeom=false 複製拓撲 TShape 再執行，
        // 既避免改寫原輸入拓撲，又保留共享之不可變 Handle_Geom_Surface 指標以利旋轉面同域合併。
        let inputCopy = shape;
        if (safeInputMode && typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
          const copyMaker = localScope.track(new oc.BRepBuilderAPI_Copy_2(shape, false, false));
          inputCopy = localScope.track(copyMaker.Shape());
        }

        const unifier = localScope.track(
          new UnifierCtor(inputCopy, doUnifyEdges, doUnifyFaces, doConcatBSplines)
        );
        if (typeof unifier.SetSafeInputMode === 'function') {
          unifier.SetSafeInputMode(safeInputMode);
        }
        if (
          opts.allowInternalEdges !== undefined &&
          typeof unifier.AllowInternalEdges === 'function'
        ) {
          unifier.AllowInternalEdges(opts.allowInternalEdges);
        }
        if (opts.keepShapes && typeof unifier.KeepShape === 'function') {
          for (const ks of opts.keepShapes) {
            if (ks && !ks.IsNull()) {
              unifier.KeepShape(ks);
            }
          }
        }
        if (linTol !== undefined && typeof unifier.SetLinearTolerance === 'function') {
          unifier.SetLinearTolerance(linTol);
        }
        if (angTol !== undefined && typeof unifier.SetAngularTolerance === 'function') {
          unifier.SetAngularTolerance(angTol);
        }
        if (typeof unifier.Build === 'function') {
          unifier.Build();
        }
        if (typeof unifier.Shape !== 'function') {
          return null;
        }
        const unified = unifier.Shape();
        if (!unified || unified.IsNull()) {
          return null;
        }
        localScope.track(unified);

        let outSignedVol: number | undefined;
        let outCentroid: Vector3D | undefined;
        if (hasVolGuard) {
          if (opts.onResultSignedVolume) {
            const measured = measureSignedVolumeAndCentroid(oc, unified, localScope);
            outSignedVol = measured
              ? measured.signedVolume
              : measureSignedVolume(oc, unified, localScope);
            outCentroid = measured?.centroid;
          } else {
            outSignedVol = measureSignedVolume(oc, unified, localScope);
          }
          const outVol = Math.abs(outSignedVol);
          if (!Number.isFinite(outVol) || Math.abs(outVol - inVol) > volTol) {
            return null;
          }
        }
        if (opts.acceptCandidate && !opts.acceptCandidate(unified, localScope)) {
          return null;
        }

        if (shouldFillBooleanHistory(undefined)) {
          let histObj: TopoHistoryProvider | undefined;
          let histHandle: { get?: () => TopoHistoryProvider; delete?: () => void } | undefined;
          try {
            histHandle = typeof unifier.History_1 === 'function' ? unifier.History_1() : undefined;
            histObj = histHandle && typeof histHandle.get === 'function' ? histHandle.get() : undefined;
            captureActiveBuilderEvolution(oc, shape, unified, histObj, localScope);
          } catch {
            // UnifySameDomain 歷史擷取例外不得放棄已成功統一之幾何形體
          } finally {
            histHandle?.delete?.();
          }
        }
        if (outSignedVol !== undefined && Number.isFinite(outSignedVol)) {
          opts.onResultSignedVolume?.(outSignedVol, outCentroid);
        }
        localScope.untrack(unified);
        return unified;
      } finally {
        localScope.dispose();
      }
    };

    const primaryLin = opts.linearTolerance ?? 1e-4;
    const primaryAng = opts.angularTolerance ?? 1e-4;
    const primary = runUnifyPass(primaryLin, primaryAng);
    if (primary) {
      return primary;
    }

    if (opts.disableToleranceFallback) {
      return shape;
    }

    // 寬鬆角度公差 (1e-4 rad) 若造成自由曲面/圓柱交線塌縮或無效拓撲，回退 OCCT 原生預設精密角度公差重試
    if (opts.angularTolerance === undefined) {
      const strictAng = runUnifyPass(primaryLin, undefined);
      if (strictAng) {
        return strictAng;
      }
    }
    if (opts.linearTolerance === undefined || opts.angularTolerance === undefined) {
      const strictNative = runUnifyPass(undefined, undefined);
      if (strictNative) {
        return strictNative;
      }
    }
  } catch {
    // 若遇非典型拓撲例外則保持既有合法形體，不中斷特徵重算
  }

  return shape;
}

export function countFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (!shape || shape.IsNull()) return 0;
  let count = 0;
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    count++;
    exp.Next();
  }
  return count;
}

const EDGE_DEDUP_HASH_BOUND = 1_000_003;

function countUniqueEdges(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape
): number {
  if (!shape || shape.IsNull()) return 0;
  const localScope = new OCCTScope();
  try {
    const buckets = new Map<number, TopoDS_Shape[]>();
    let count = 0;
    const exp = localScope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (exp.More()) {
      const edge = localScope.track(exp.Current());
      if (edge && !edge.IsNull()) {
        const h = typeof edge.HashCode === 'function' ? edge.HashCode(EDGE_DEDUP_HASH_BOUND) : 0;
        let bucket = buckets.get(h);
        if (!bucket) {
          bucket = [];
          buckets.set(h, bucket);
        }
        const dup = bucket.some((existing) =>
          typeof existing.IsSame === 'function' ? existing.IsSame(edge) : existing === edge
        );
        if (!dup) {
          bucket.push(edge);
          count++;
        }
      }
      exp.Next();
    }
    return count;
  } finally {
    localScope.dispose();
  }
}

export interface UnifyBooleanShapeResolvedMetrics {
  signedVolume?: number;
  centroid?: Vector3D;
  brepValid?: boolean;
}

export interface UnifyBooleanShapeOptions {
  /** 來源布林運算語意；當為 'FUSE' 且未顯式允許時，跳過第二步 concatBSplines 邊線合併修補以保護後續薄殼化 */
  operation?: BooleanOperationType;
  /** 是否顯式允許第二步 C1 BSpline 邊線合併修補（預設：FUSE 為 false，CUT 或未指定為 true） */
  allowBSplineEdgeConcat?: boolean;
  /** 若呼叫端已知輸入形體體積（mm³），透傳以省去 UnifySameDomain 入口之重複量測 */
  knownInputVolume?: number;
  /** 回報最終回傳形體於管線內已量測之有號體積、質心與 BRepCheck 通過狀態 */
  onResolvedMetrics?: (metrics: UnifyBooleanShapeResolvedMetrics) => void;
}

/**
 * 布林運算標準同域簡化管道 (Sprint 1 — S1-3)：
 * 1. 先以 `concatBSplines=false` 執行同域面與一般共線邊統一；
 * 2. 對於 `FUSE`（且未顯式設定 `allowBSplineEdgeConcat: true`），跳過第二步 `concatBSplines=true`
 *    以避免改寫圓角/自由曲面邊界參數化、破壞後續 `makeThickSolid`（Shell）穩定性；
 * 3. 對於 `CUT`（或向下相容未指定 `operation`）且面數 <= 120，以 `unifyFaces=false, concatBSplines=true`
 *    嘗試合併被 2 價頂點拆散的 C1 連續 BSpline 邊線，僅在面數不變、唯一邊數嚴格減少
 *    且通過 BRepCheck 與體積守衛時採用並寫入演化歷史。
 */
export function unifyBooleanShape(
  oc: OpenCascadeInstance,
  rawShape: TopoDS_Shape,
  scope: OCCTScope,
  keepShapes?: TopoDS_Shape[],
  options?: UnifyBooleanShapeOptions
): TopoDS_Shape {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'unifyBooleanShape',
      'HEALING',
      'booleanToleranceAndCutHealing',
      () => unifyBooleanShapeImpl(oc, rawShape, scope, keepShapes, options),
      {
        inputShapes: [rawShape],
        params: { operation: options?.operation ?? null },
      }
    );
  }
  return unifyBooleanShapeImpl(oc, rawShape, scope, keepShapes, options);
}

function unifyBooleanShapeImpl(
  oc: OpenCascadeInstance,
  rawShape: TopoDS_Shape,
  scope: OCCTScope,
  keepShapes?: TopoDS_Shape[],
  options?: UnifyBooleanShapeOptions
): TopoDS_Shape {
  if (!rawShape || rawShape.IsNull()) {
    return rawShape;
  }
  const rawFaceCount = countFaces(oc, rawShape, scope);
  if (rawFaceCount > 120) {
    return rawShape;
  }

  let pass1SignedVol: number | undefined;
  let pass1Centroid: Vector3D | undefined;
  const unified = unifySameDomain(oc, rawShape, scope, {
    unifyEdges: true,
    unifyFaces: true,
    concatBSplines: false,
    safeInputMode: true,
    keepShapes,
    knownInputVolume: options?.knownInputVolume,
    onResultSignedVolume: (sv, c) => {
      pass1SignedVol = sv;
      pass1Centroid = c;
    },
  });

  const emitPass1IfProduced = (): void => {
    if (unified !== rawShape && pass1SignedVol !== undefined) {
      options?.onResolvedMetrics?.({
        signedVolume: pass1SignedVol,
        centroid: pass1Centroid,
      });
    }
  };

  const shouldAttemptBSplineConcat =
    options?.allowBSplineEdgeConcat !== undefined
      ? options.allowBSplineEdgeConcat
      : options?.operation !== 'FUSE';
  if (!shouldAttemptBSplineConcat) {
    emitPass1IfProduced();
    return unified;
  }

  const beforeFaces = countFaces(oc, unified, scope);
  const beforeEdges = countUniqueEdges(oc, unified);
  if (beforeEdges <= 1) {
    emitPass1IfProduced();
    return unified;
  }

  let pass2SignedVol: number | undefined;
  let pass2Centroid: Vector3D | undefined;
  const pass2KnownInputVol =
    unified !== rawShape && pass1SignedVol !== undefined
      ? Math.abs(pass1SignedVol)
      : options?.knownInputVolume;
  const edgeConcat = unifySameDomain(oc, unified, scope, {
    unifyEdges: true,
    unifyFaces: false,
    concatBSplines: true,
    safeInputMode: true,
    keepShapes,
    disableToleranceFallback: true,
    knownInputVolume: pass2KnownInputVol,
    onResultSignedVolume: (sv, c) => {
      pass2SignedVol = sv;
      pass2Centroid = c;
    },
    acceptCandidate: (candidate, checkScope) => {
      const afterFaces = countFaces(oc, candidate, checkScope);
      const afterEdges = countUniqueEdges(oc, candidate);
      return (
        afterFaces === beforeFaces &&
        afterEdges > 0 &&
        afterEdges < beforeEdges &&
        isShapeTopologicallyValid(oc, candidate, checkScope)
      );
    },
  });

  if (edgeConcat !== unified) {
    if (unified !== rawShape) {
      scope.track(unified);
    }
    options?.onResolvedMetrics?.({
      signedVolume: pass2SignedVol,
      centroid: pass2Centroid,
      brepValid: true,
    });
    return edgeConcat;
  }
  emitPass1IfProduced();
  return unified;
}

export function runShapeFix(
  oc: OpenCascadeInstance,
  src: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape | null {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'runShapeFix',
      'HEALING',
      'booleanToleranceAndCutHealing',
      () => runShapeFixImpl(oc, src, scope),
      { inputShapes: [src] }
    );
  }
  return runShapeFixImpl(oc, src, scope);
}

function runShapeFixImpl(
  oc: OpenCascadeInstance,
  src: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape | null {
  if (typeof oc.ShapeFix_Shape_2 !== 'function') {
    return null;
  }
  try {
    const sfs = scope.track(new oc.ShapeFix_Shape_2(src));
    const prog = createProgressRange(oc, scope);
    sfs.Perform(prog);
    const fixed = sfs.Shape();
    if (fixed && !fixed.IsNull()) {
      return fixed;
    }
  } catch {
    // 忽略 ShapeFix 例外，交由後續縫合路徑處理
  }
  return null;
}

interface OrientedTopoShape {
  Orientation_1?(): number | { value?: number };
}

interface BRepCheckAnalyzerExt {
  IsValid_1?(shape: TopoDS_Shape): boolean;
  IsValid_2?(): boolean;
}

interface CylinderAdaptorExt {
  GetType(): number | { value?: number };
  Cylinder(): {
    Location(): gp_Pnt;
    Axis(): gp_Ax1 & { Direction(): gp_Dir };
    Radius(): number;
    delete(): void;
  };
}

interface CylinderSpec {
  lx: number;
  ly: number;
  lz: number;
  dx: number;
  dy: number;
  dz: number;
  radius: number;
}

interface DirectedEdgeEntry {
  startV: TopoDS_Shape;
  endV: TopoDS_Shape;
}

function readTopoEnumVal(v: unknown): number {
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object' && 'value' in v) {
    const inner = (v as { value?: unknown }).value;
    if (typeof inner === 'number') return inner;
  }
  return -1;
}

function isSameTopoShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  return typeof a.IsSame === 'function' ? a.IsSame(b) : a === b;
}

function getEdgeDirectedEndpoints(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  scope: OCCTScope
): DirectedEdgeEntry | null {
  const fwdEnum = readTopoEnumVal(oc.TopAbs_Orientation?.TopAbs_FORWARD);
  const revEnum = readTopoEnumVal(oc.TopAbs_Orientation?.TopAbs_REVERSED);
  let startV: TopoDS_Shape | null = null;
  let endV: TopoDS_Shape | null = null;

  const ve = scope.track(
    new oc.TopExp_Explorer_2(
      edge,
      oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (ve.More()) {
    const v = scope.track(ve.Current());
    const ori = readTopoEnumVal((v as unknown as OrientedTopoShape).Orientation_1?.());
    if (ori === fwdEnum && !startV) {
      startV = v;
    } else if (ori === revEnum && !endV) {
      endV = v;
    }
    ve.Next();
  }
  if (!startV || !endV) {
    return null;
  }
  return { startV, endV };
}

function readCylinderSpec(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  cylTypeVal: number,
  scope: OCCTScope
): CylinderSpec | null {
  const ad = scope.track(
    new oc.BRepAdaptor_Surface_2(face, true)
  ) as unknown as CylinderAdaptorExt;
  if (readTopoEnumVal(ad.GetType()) !== cylTypeVal) {
    return null;
  }
  const cyl = scope.track(ad.Cylinder());
  const loc = scope.track(cyl.Location());
  const axis = scope.track(cyl.Axis());
  const dir = scope.track(axis.Direction());
  const dx = dir.X();
  const dy = dir.Y();
  const dz = dir.Z();
  const dLen = Math.hypot(dx, dy, dz);
  if (!(dLen > 1e-9)) return null;
  return {
    lx: loc.X(),
    ly: loc.Y(),
    lz: loc.Z(),
    dx: dx / dLen,
    dy: dy / dLen,
    dz: dz / dLen,
    radius: cyl.Radius(),
  };
}

function matchesCylinderSpec(a: CylinderSpec, b: CylinderSpec): boolean {
  const radiusTol = Math.max(1e-5, Math.max(a.radius, b.radius) * 1e-6);
  if (Math.abs(a.radius - b.radius) > radiusTol) return false;
  const dot = Math.abs(a.dx * b.dx + a.dy * b.dy + a.dz * b.dz);
  if (dot < 1 - 1e-7) return false;
  const vx = a.lx - b.lx;
  const vy = a.ly - b.ly;
  const vz = a.lz - b.lz;
  const proj = vx * b.dx + vy * b.dy + vz * b.dz;
  const perp = Math.hypot(vx - proj * b.dx, vy - proj * b.dy, vz - proj * b.dz);
  return perp <= 1e-4;
}

function isPinchedPeriodicCylinderFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): boolean {
  const wires: TopoDS_Wire[] = [];
  const wExp = scope.track(
    new oc.TopExp_Explorer_2(
      face,
      oc.TopAbs_ShapeEnum.TopAbs_WIRE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (wExp.More()) {
    wires.push(scope.track(oc.TopoDS.Wire_1(scope.track(wExp.Current()))));
    wExp.Next();
  }
  if (wires.length !== 1) return false;

  const wireEdges: TopoDS_Edge[] = [];
  const eExp = scope.track(
    new oc.TopExp_Explorer_2(
      wires[0],
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (eExp.More()) {
    wireEdges.push(scope.track(oc.TopoDS.Edge_1(scope.track(eExp.Current()))));
    eExp.Next();
  }
  if (wireEdges.length < 5) return false;

  const seamIndices = new Set<number>();
  for (let i = 0; i < wireEdges.length; i++) {
    let dupCount = 0;
    for (let j = 0; j < wireEdges.length; j++) {
      if (isSameTopoShape(wireEdges[i], wireEdges[j])) {
        dupCount++;
      }
    }
    const isClosedOnFace =
      typeof oc.BRep_Tool.IsClosed_2 === 'function'
        ? oc.BRep_Tool.IsClosed_2(wireEdges[i], face)
        : false;
    if (dupCount === 2 && isClosedOnFace) {
      seamIndices.add(i);
    }
  }
  if (seamIndices.size !== 2) return false;

  const nonSeamEntries: DirectedEdgeEntry[] = [];
  for (let i = 0; i < wireEdges.length; i++) {
    if (seamIndices.has(i)) continue;
    const eps = getEdgeDirectedEndpoints(oc, wireEdges[i], scope);
    if (!eps) return false;
    nonSeamEntries.push(eps);
  }
  if (nonSeamEntries.length < 3) return false;

  const vertexDegs: Array<{ vertex: TopoDS_Shape; inDeg: number; outDeg: number }> = [];
  const addDeg = (v: TopoDS_Shape, isOut: boolean): void => {
    let rec = vertexDegs.find((item) => isSameTopoShape(item.vertex, v));
    if (!rec) {
      rec = { vertex: v, inDeg: 0, outDeg: 0 };
      vertexDegs.push(rec);
    }
    if (isOut) rec.outDeg++;
    else rec.inDeg++;
  };
  for (const entry of nonSeamEntries) {
    addDeg(entry.startV, true);
    addDeg(entry.endV, false);
  }
  const pinchCount = vertexDegs.filter((d) => d.inDeg === 2 && d.outDeg === 2).length;
  const allOthersSimple = vertexDegs.every(
    (d) => (d.inDeg === 2 && d.outDeg === 2) || (d.inDeg === 1 && d.outDeg === 1)
  );
  return pinchCount === 1 && allOthersSimple;
}

/**
 * 當 `ShapeUpgrade_UnifySameDomain` 合併同軸週期圓柱半面時，若因端點切觸產生
 * 「單一 Wire + 接縫邊 + 4 價切點」之無效拓撲 (`BRepCheck_Analyzer(true) === false`)，
 * 改於 `rawShape` 之 `copyGeom=false` 複本上找出對應同軸圓柱半面間的非接縫共享邊，
 * 以 OCCT 原生 `unifier.KeepShape(sharedEdge)` 保留該分裂邊並重新執行同域合併，
 * 讓其餘共面/共線區域照常合併同時保持圓柱面拓撲 100% 合法。
 * 僅於候選形體通過 `BRepCheck_Analyzer(true) === true`、面數嚴格減少且體積守恆時回傳。
 */
export function unifySameDomainKeepingPinchedCylinderSeams(
  oc: OpenCascadeInstance,
  rawShape: TopoDS_Shape,
  invalidUnified: TopoDS_Shape,
  outScope: OCCTScope,
  referenceVol: number,
  onResolvedMetrics?: (metrics: {
    signedVolume: number;
    centroid?: Vector3D;
    brepValid: boolean;
  }) => void
): TopoDS_Shape | null {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'unifySameDomainKeepingPinchedCylinderSeams',
      'HEALING',
      'booleanToleranceAndCutHealing',
      () =>
        unifySameDomainKeepingPinchedCylinderSeamsImpl(
          oc,
          rawShape,
          invalidUnified,
          outScope,
          referenceVol,
          onResolvedMetrics
        ),
      { inputShapes: [rawShape, invalidUnified] }
    );
  }
  return unifySameDomainKeepingPinchedCylinderSeamsImpl(
    oc,
    rawShape,
    invalidUnified,
    outScope,
    referenceVol,
    onResolvedMetrics
  );
}

function unifySameDomainKeepingPinchedCylinderSeamsImpl(
  oc: OpenCascadeInstance,
  rawShape: TopoDS_Shape,
  invalidUnified: TopoDS_Shape,
  outScope: OCCTScope,
  referenceVol: number,
  onResolvedMetrics?: (metrics: {
    signedVolume: number;
    centroid?: Vector3D;
    brepValid: boolean;
  }) => void
): TopoDS_Shape | null {
  if (!rawShape || rawShape.IsNull() || !invalidUnified || invalidUnified.IsNull()) {
    return null;
  }
  if (
    typeof oc.BRepBuilderAPI_Copy_2 !== 'function' ||
    typeof oc.BRepCheck_Analyzer !== 'function'
  ) {
    return null;
  }
  const ocRecord = oc as unknown as Record<string, unknown>;
  const UnifierCtor = (ocRecord.ShapeUpgrade_UnifySameDomain_2 ??
    ocRecord.ShapeUpgrade_UnifySameDomain_1) as UnifySameDomainCtor | undefined;
  if (typeof UnifierCtor !== 'function') {
    return null;
  }

  const workScope = new OCCTScope();
  try {
    const cylTypeVal = readTopoEnumVal(oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder ?? 1);
    const uniChk = workScope.track(
      new oc.BRepCheck_Analyzer(invalidUnified, true)
    ) as unknown as BRepCheckAnalyzerExt;
    if (uniChk.IsValid_2?.()) {
      return null;
    }

    // 1. 收集 invalidUnified 中出現「單線圈接縫 + 4 價切點」之無效圓柱面幾何規格
    const pinchedSpecs: CylinderSpec[] = [];
    const uExp = workScope.track(
      new oc.TopExp_Explorer_2(
        invalidUnified,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (uExp.More()) {
      const fShape = workScope.track(uExp.Current());
      if (uniChk.IsValid_1 && !uniChk.IsValid_1(fShape)) {
        const face = workScope.track(oc.TopoDS.Face_1(fShape));
        const spec = readCylinderSpec(oc, face, cylTypeVal, workScope);
        if (spec && isPinchedPeriodicCylinderFace(oc, face, workScope)) {
          if (!pinchedSpecs.some((existing) => matchesCylinderSpec(existing, spec))) {
            pinchedSpecs.push(spec);
          }
        }
      }
      uExp.Next();
    }
    if (pinchedSpecs.length === 0) {
      return null;
    }

    // 2. 建立 copyGeom=false 複本（保留共享表面指標與無損原始拓撲），找出匹配圓柱半面間的非接縫共享邊
    const copyMaker = workScope.track(new oc.BRepBuilderAPI_Copy_2(rawShape, false, false));
    if (!copyMaker.IsDone()) return null;
    const inputCopy = workScope.track(copyMaker.Shape());
    if (!inputCopy || inputCopy.IsNull()) return null;

    const rawFaceCount = countFaces(oc, inputCopy, workScope);
    const matchingFaces: Array<{ face: TopoDS_Face; spec: CylinderSpec }> = [];
    const rExp = workScope.track(
      new oc.TopExp_Explorer_2(
        inputCopy,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (rExp.More()) {
      const face = workScope.track(oc.TopoDS.Face_1(workScope.track(rExp.Current())));
      const spec = readCylinderSpec(oc, face, cylTypeVal, workScope);
      if (spec && pinchedSpecs.some((ps) => matchesCylinderSpec(spec, ps))) {
        matchingFaces.push({ face, spec });
      }
      rExp.Next();
    }
    if (matchingFaces.length < 2) {
      return null;
    }

    const keepEdges: TopoDS_Edge[] = [];
    for (let i = 0; i < matchingFaces.length; i++) {
      for (let j = i + 1; j < matchingFaces.length; j++) {
        if (!matchesCylinderSpec(matchingFaces[i].spec, matchingFaces[j].spec)) continue;
        const e0Exp = workScope.track(
          new oc.TopExp_Explorer_2(
            matchingFaces[i].face,
            oc.TopAbs_ShapeEnum.TopAbs_EDGE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (e0Exp.More()) {
          const ed0 = workScope.track(oc.TopoDS.Edge_1(workScope.track(e0Exp.Current())));
          const e1Exp = workScope.track(
            new oc.TopExp_Explorer_2(
              matchingFaces[j].face,
              oc.TopAbs_ShapeEnum.TopAbs_EDGE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (e1Exp.More()) {
            const ed1 = workScope.track(oc.TopoDS.Edge_1(workScope.track(e1Exp.Current())));
            if (
              isSameTopoShape(ed0, ed1) &&
              !keepEdges.some((existing) => isSameTopoShape(existing, ed0))
            ) {
              keepEdges.push(ed0);
            }
            e1Exp.Next();
          }
          e0Exp.Next();
        }
      }
    }
    if (keepEdges.length === 0) {
      return null;
    }

    // 3. 重新執行 UnifySameDomain 並透過 KeepShape 保護該分裂邊
    const unifier = workScope.track(new UnifierCtor(inputCopy, true, true, false));
    if (typeof unifier.KeepShape !== 'function') {
      return null;
    }
    unifier.SetSafeInputMode?.(true);
    unifier.SetLinearTolerance?.(1e-4);
    unifier.SetAngularTolerance?.(1e-4);
    for (const ke of keepEdges) {
      unifier.KeepShape(ke);
    }
    unifier.Build?.();
    if (typeof unifier.Shape !== 'function') {
      return null;
    }
    const candidate = workScope.track(unifier.Shape());
    if (!candidate || candidate.IsNull()) {
      return null;
    }

    const outFaces = countFaces(oc, candidate, workScope);
    if (outFaces <= 0 || outFaces >= rawFaceCount) {
      return null;
    }
    const volTol = Math.max(1e-2, Math.abs(referenceVol) * 1e-3);
    const measuredOut = onResolvedMetrics
      ? measureSignedVolumeAndCentroid(oc, candidate, workScope)
      : null;
    const outSignedVol = measuredOut
      ? measuredOut.signedVolume
      : measureSignedVolume(oc, candidate, workScope);
    const outVol = Math.abs(outSignedVol);
    if (!Number.isFinite(outVol) || Math.abs(outVol - referenceVol) > volTol) {
      return null;
    }
    const candChk = workScope.track(
      new oc.BRepCheck_Analyzer(candidate, true)
    ) as unknown as BRepCheckAnalyzerExt;
    if (!candChk.IsValid_2?.()) {
      return null;
    }

    onResolvedMetrics?.({
      signedVolume: outSignedVol,
      centroid: measuredOut?.centroid,
      brepValid: true,
    });
    workScope.untrack(candidate);
    outScope.track(candidate);
    return candidate;
  } catch {
    return null;
  } finally {
    workScope.dispose();
  }
}

export interface HealInvalidBooleanCutOptions {
  /** 若 candidate 已由上游量測有號體積，透傳以省去重複 VolumeProperties_1 */
  knownCandidateSignedVolume?: number;
  knownCandidateCentroid?: Vector3D;
  /** 僅於 candidate 本身已通過 BRepCheck_Analyzer(candidate, true) 且未改寫時透傳 true */
  knownCandidateBrepValid?: boolean;
  /** 若 rawShape 已由上游量測有號體積，透傳以省去回退檢查重複量測 */
  knownRawSignedVolume?: number;
  knownRawCentroid?: Vector3D;
  /** 回報最終回傳形體於本函式內已確認之體積、質心與 BRepCheck 通過狀態 */
  onResolvedMetrics?: (metrics: UnifyBooleanShapeResolvedMetrics) => void;
}

/**
 * 當自由曲面或 OffsetSurface 布林差集因 SimplifyResult / UnifySameDomain 遺留錯向殼層面時，
 * 自動回退 preSimplifyRaw、ShapeFix_Shape_2 或逐面複製縫合重建為合法正向實體。
 */
export function healInvalidBooleanCut(
  oc: OpenCascadeInstance,
  candidate: TopoDS_Shape,
  preSimplifyRaw: TopoDS_Shape,
  rawShape: TopoDS_Shape,
  baseVol: number,
  scope: OCCTScope,
  options?: HealInvalidBooleanCutOptions
): TopoDS_Shape {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'healInvalidBooleanCut',
      'HEALING',
      'booleanToleranceAndCutHealing',
      () => healInvalidBooleanCutImpl(oc, candidate, preSimplifyRaw, rawShape, baseVol, scope, options),
      { inputShapes: [candidate] }
    );
  }
  return healInvalidBooleanCutImpl(oc, candidate, preSimplifyRaw, rawShape, baseVol, scope, options);
}

function healInvalidBooleanCutImpl(
  oc: OpenCascadeInstance,
  candidate: TopoDS_Shape,
  preSimplifyRaw: TopoDS_Shape,
  rawShape: TopoDS_Shape,
  baseVol: number,
  scope: OCCTScope,
  options?: HealInvalidBooleanCutOptions
): TopoDS_Shape {
  const measuredVolMap = new Map<TopoDS_Shape, { signedVolume: number; centroid?: Vector3D }>();
  if (
    rawShape &&
    !rawShape.IsNull() &&
    options?.knownRawSignedVolume !== undefined &&
    Number.isFinite(options.knownRawSignedVolume)
  ) {
    measuredVolMap.set(rawShape, {
      signedVolume: options.knownRawSignedVolume,
      centroid: options.knownRawCentroid,
    });
  }
  if (
    candidate &&
    !candidate.IsNull() &&
    options?.knownCandidateSignedVolume !== undefined &&
    Number.isFinite(options.knownCandidateSignedVolume)
  ) {
    measuredVolMap.set(candidate, {
      signedVolume: options.knownCandidateSignedVolume,
      centroid: options.knownCandidateCentroid,
    });
  }

  const getOrMeasureSignedVol = (
    sh: TopoDS_Shape
  ): { signedVolume: number; centroid?: Vector3D } => {
    const existing = measuredVolMap.get(sh);
    if (existing) {
      return existing;
    }
    const measured = measureSignedVolumeAndCentroid(oc, sh, scope);
    const entry = measured ?? { signedVolume: measureSignedVolume(oc, sh, scope) };
    measuredVolMap.set(sh, entry);
    return entry;
  };

  const emitResolved = (sh: TopoDS_Shape, brepValid: boolean): void => {
    if (!options?.onResolvedMetrics) {
      return;
    }
    const m = measuredVolMap.get(sh);
    options.onResolvedMetrics({
      signedVolume: m?.signedVolume,
      centroid: m?.centroid,
      ...(brepValid ? { brepValid: true } : {}),
    });
  };

  const isValidVolume = (sh: TopoDS_Shape): boolean => {
    const { signedVolume: signedVol } = getOrMeasureSignedVol(sh);
    if (signedVol <= 0) return false;
    if (baseVol > 1e-3 && signedVol > baseVol + 1e-2) return false;
    return true;
  };

  const isHealthyCut = (sh: TopoDS_Shape, knownBrepValid = false): boolean => {
    if (!sh || sh.IsNull()) return false;
    if (!isValidVolume(sh)) return false;
    if (knownBrepValid) {
      return true;
    }
    try {
      const chk = scope.track(new oc.BRepCheck_Analyzer(sh, true));
      return chk.IsValid_1(sh);
    } catch {
      return false;
    }
  };

  const trackIfUnused = (sh: TopoDS_Shape, winner: TopoDS_Shape): void => {
    if (sh && !sh.IsNull() && sh !== winner) {
      scope.track(sh);
    }
  };

  if (isHealthyCut(candidate, options?.knownCandidateBrepValid === true)) {
    trackIfUnused(preSimplifyRaw, candidate);
    trackIfUnused(rawShape, candidate);
    emitResolved(candidate, true);
    return candidate;
  }

  // Fallback 1: 未簡化 / 未 Unify 之原始差集形體
  for (const fallbackRaw of [rawShape, preSimplifyRaw]) {
    if (fallbackRaw && !fallbackRaw.IsNull() && isHealthyCut(fallbackRaw)) {
      const cleaned = filterDegenerateSliverSolids(oc, fallbackRaw, scope);
      trackIfUnused(candidate, cleaned);
      trackIfUnused(rawShape, cleaned);
      trackIfUnused(preSimplifyRaw, cleaned);
      trackIfUnused(fallbackRaw, cleaned);
      if (cleaned === fallbackRaw) {
        emitResolved(cleaned, true);
      }
      return cleaned;
    }
  }

  // Fallback 2: 依序對 candidate、rawShape 與 preSimplifyRaw 執行 ShapeFix_Shape_2
  let bestVolumeFallback: TopoDS_Shape | null = null;
  for (const src of [candidate, rawShape, preSimplifyRaw]) {
    if (!src || src.IsNull()) continue;
    const fixed = runShapeFix(oc, src, scope);
    if (!fixed) continue;
    if (isHealthyCut(fixed)) {
      trackIfUnused(candidate, fixed);
      trackIfUnused(rawShape, fixed);
      trackIfUnused(preSimplifyRaw, fixed);
      if (bestVolumeFallback) scope.track(bestVolumeFallback);
      emitResolved(fixed, true);
      return fixed;
    }
    if (!bestVolumeFallback && isValidVolume(fixed)) {
      bestVolumeFallback = fixed;
    } else {
      scope.track(fixed);
    }
  }

  // Fallback 3: 逐面 Copy + Sewing(5e-3) + MakeSolid + OrientClosedSolid + ShapeFix_Shape_2
  if (
    typeof oc.BRepBuilderAPI_Sewing === 'function' &&
    typeof oc.BRepBuilderAPI_MakeSolid_3 === 'function' &&
    typeof oc.BRepBuilderAPI_Copy_2 === 'function'
  ) {
    for (const src of [preSimplifyRaw, rawShape, candidate]) {
      if (!src || src.IsNull()) continue;
      try {
        const sewer = scope.track(new oc.BRepBuilderAPI_Sewing(5e-3, true, true, true, false));
        const faceExp = scope.track(
          new oc.TopExp_Explorer_2(
            src,
            oc.TopAbs_ShapeEnum.TopAbs_FACE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        let faceCount = 0;
        while (faceExp.More()) {
          const curFace = scope.track(faceExp.Current());
          const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(curFace, false, false));
          const copied = scope.track(copier.Shape());
          if (copied && !copied.IsNull()) {
            sewer.Add(copied);
            faceCount++;
          }
          faceExp.Next();
        }
        if (faceCount === 0) continue;
        const prog = createProgressRange(oc, scope);
        sewer.Perform(prog);
        if (sewer.NbFreeEdges() !== 0) continue;
        const sewed = scope.track(sewer.SewedShape());
        const shells = collectUniqueShellsFromShape(oc, sewed, scope);
        if (shells.length === 0) continue;

        const rebuiltSolids = assembleSolidsFromClosedShells(oc, shells, scope);
        if (rebuiltSolids.length === 0) continue;
        for (const rs of rebuiltSolids) {
          scope.track(rs);
        }
        const combined = combineSolidsIntoShape(oc, rebuiltSolids, scope);
        if (!combined || combined.IsNull()) continue;
        if (combined !== rebuiltSolids[0]) {
          scope.track(combined);
        }
        const rebuilt = runShapeFix(oc, combined, scope) ?? combined;
        if (rebuilt === combined) {
          scope.untrack(combined);
        }
        if (isHealthyCut(rebuilt)) {
          trackIfUnused(candidate, rebuilt);
          trackIfUnused(rawShape, rebuilt);
          trackIfUnused(preSimplifyRaw, rebuilt);
          if (bestVolumeFallback) scope.track(bestVolumeFallback);
          emitResolved(rebuilt, true);
          return rebuilt;
        }
        if (!bestVolumeFallback && isValidVolume(rebuilt)) {
          bestVolumeFallback = rebuilt;
        } else {
          scope.track(rebuilt);
        }
      } catch {
        // 繼續下一個修復來源
      }
    }
  }

  if (bestVolumeFallback && !isValidVolume(candidate)) {
    trackIfUnused(candidate, bestVolumeFallback);
    trackIfUnused(rawShape, bestVolumeFallback);
    trackIfUnused(preSimplifyRaw, bestVolumeFallback);
    emitResolved(bestVolumeFallback, false);
    return bestVolumeFallback;
  }
  if (bestVolumeFallback) {
    scope.track(bestVolumeFallback);
  }
  trackIfUnused(preSimplifyRaw, candidate);
  trackIfUnused(rawShape, candidate);
  emitResolved(candidate, false);
  return candidate;
}


export function measureMaxVertexEdgeTolerance(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape
): number {
  if (!shape || shape.IsNull() || !oc.BRep_Tool) return 0;
  const localScope = new OCCTScope();
  try {
    let maxTol = 0;
    if (typeof oc.BRep_Tool.Tolerance_3 === 'function') {
      const ev = localScope.track(
        new oc.TopExp_Explorer_2(
          shape,
          oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (ev.More()) {
        try {
          const v = localScope.track(oc.TopoDS.Vertex_1(localScope.track(ev.Current())));
          const t = oc.BRep_Tool.Tolerance_3(v);
          if (typeof t === 'number' && Number.isFinite(t) && t > maxTol) {
            maxTol = t;
          }
        } catch {
          // 忽略不完整頂點容差查詢
        }
        ev.Next();
      }
    }
    if (typeof oc.BRep_Tool.Tolerance_2 === 'function') {
      const ee = localScope.track(
        new oc.TopExp_Explorer_2(
          shape,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (ee.More()) {
        try {
          const e = localScope.track(oc.TopoDS.Edge_1(localScope.track(ee.Current())));
          const t = oc.BRep_Tool.Tolerance_2(e);
          if (typeof t === 'number' && Number.isFinite(t) && t > maxTol) {
            maxTol = t;
          }
        } catch {
          // 忽略不完整邊線容差查詢
        }
        ee.Next();
      }
    }
    return maxTol;
  } finally {
    localScope.dispose();
  }
}

export interface SanitizeToleranceOptions {
  /** 強制觸發閾值（主要用於前置異常輸入搶救），未指定時採 max(0.05, maxInputTol * 10) */
  forceTriggerThreshold?: number;
  /** 允許 ShapeFix 回退容差高於 0.1 mm，只要低於原最大容差之 25%（用於已損毀舊檔輸入搶救） */
  allowReductionRatioFallback?: boolean;
}

/**
 * 清理 OCCT 布林運算（如近切面圓柱/環面交線）產生之異常頂點/邊線容差膨脹。
 * 僅在輸出容差遠高於輸入容差且超過 0.05 mm 時複製並以 LimitTolerance 收斂，
 * 全程經 BRepCheck_Analyzer、面數不變與 <= 0.01% 體積守衛驗證；任一守衛失敗安全回退原形體。
 */
export function sanitizeInflatedBooleanTolerances(
  oc: OpenCascadeInstance,
  resultShape: TopoDS_Shape,
  inputShapes: TopoDS_Shape[],
  scope: OCCTScope,
  options?: SanitizeToleranceOptions
): TopoDS_Shape {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'sanitizeInflatedBooleanTolerances',
      'HEALING',
      'booleanToleranceAndCutHealing',
      () => sanitizeInflatedBooleanTolerancesImpl(oc, resultShape, inputShapes, scope, options),
      { inputShapes: [resultShape] }
    );
  }
  return sanitizeInflatedBooleanTolerancesImpl(oc, resultShape, inputShapes, scope, options);
}

function sanitizeInflatedBooleanTolerancesImpl(
  oc: OpenCascadeInstance,
  resultShape: TopoDS_Shape,
  inputShapes: TopoDS_Shape[],
  scope: OCCTScope,
  options?: SanitizeToleranceOptions
): TopoDS_Shape {
  void scope;
  if (
    !resultShape ||
    resultShape.IsNull() ||
    typeof oc.ShapeFix_ShapeTolerance !== 'function' ||
    typeof oc.BRepBuilderAPI_Copy_2 !== 'function'
  ) {
    return resultShape;
  }

  const maxOutTol = measureMaxVertexEdgeTolerance(oc, resultShape);
  if (options?.forceTriggerThreshold === undefined && maxOutTol <= 0.05) {
    return resultShape;
  }
  const maxInputTol = inputShapes.reduce(
    (maxVal, s) => (s && !s.IsNull() ? Math.max(maxVal, measureMaxVertexEdgeTolerance(oc, s)) : maxVal),
    0
  );
  const triggerThreshold = options?.forceTriggerThreshold ?? Math.max(0.05, maxInputTol * 10);
  if (maxOutTol <= triggerThreshold) {
    return resultShape;
  }

  const innerScope = new OCCTScope();
  try {
    const origFaces = countFaces(oc, resultShape, innerScope);
    const origVol = measureSolidVolume(oc, resultShape, innerScope);

    const isAcceptableCandidate = (cand: TopoDS_Shape | null | undefined): cand is TopoDS_Shape => {
      if (!cand || cand.IsNull()) return false;
      if (!isShapeTopologicallyValid(oc, cand, innerScope)) return false;
      if (countFaces(oc, cand, innerScope) !== origFaces) return false;
      if (origVol > 1e-3) {
        const candVol = measureSolidVolume(oc, cand, innerScope);
        if (Math.abs(candVol - origVol) / origVol > 1e-4) return false;
      }
      return true;
    };

    const sft = innerScope.track(new oc.ShapeFix_ShapeTolerance());
    const baseLimit = Math.max(1e-3, Math.min(0.05, Math.max(maxInputTol * 2, 1e-3)));
    const candidates = Array.from(new Set([baseLimit, 1e-2, 5e-2])).filter(
      (tol) => tol < maxOutTol * 0.25
    );

    for (const targetTol of candidates) {
      const copyOp = innerScope.track(new oc.BRepBuilderAPI_Copy_2(resultShape, true, false));
      const copied = copyOp.Shape();
      if (!copied || copied.IsNull()) {
        if (copied) innerScope.track(copied);
        continue;
      }
      sft.LimitTolerance(copied, 0, targetTol, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
      if (isAcceptableCandidate(copied)) {
        return copied;
      }
      innerScope.track(copied);
    }

    // 若單純 LimitTolerance 未通過 BRepCheck（代表邊線 PCurve 也曾受上游寬容差影響），
    // 以深複製 + LimitTolerance(1e-3) + ShapeFix_Shape_2 重算交線容差並嚴格驗證
    if (typeof oc.ShapeFix_Shape_2 === 'function') {
      const copyOp = innerScope.track(new oc.BRepBuilderAPI_Copy_2(resultShape, true, false));
      const copied = innerScope.track(copyOp.Shape());
      if (copied && !copied.IsNull()) {
        sft.LimitTolerance(copied, 0, 1e-3, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
        const sf = innerScope.track(new oc.ShapeFix_Shape_2(copied));
        sf.SetPrecision?.(1e-3);
        sf.SetMaxTolerance?.(1e-2);
        const prog = createProgressRange(oc, innerScope);
        sf.Perform(prog);
        const fixed = sf.Shape();
        if (fixed && !fixed.IsNull()) {
          const fixedMaxTol = measureMaxVertexEdgeTolerance(oc, fixed);
          const maxAllowedAfterFix = options?.allowReductionRatioFallback
            ? Math.max(0.1, maxOutTol * 0.25)
            : 0.1;
          if (fixedMaxTol <= maxAllowedAfterFix && isAcceptableCandidate(fixed)) {
            return fixed;
          }
          if (fixed !== copied) {
            innerScope.track(fixed);
          }
        }
      }
    }

    return resultShape;
  } catch {
    return resultShape;
  } finally {
    innerScope.dispose();
  }
}

/**
 * 若進入布林運算之上游/匯入形體已帶有 > 0.5 mm 病態大容差，先行於複本上安全收斂，
 * 避免 OCCT BOPAlgo 將小型相交特徵靜默吞併或發生體積潰縮。
 */
export function normalizeInputIfBloated(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'normalizeInputIfBloated',
      'HEALING',
      'booleanToleranceAndCutHealing',
      () => normalizeInputIfBloatedImpl(oc, shape, scope),
      { inputShapes: [shape] }
    );
  }
  return normalizeInputIfBloatedImpl(oc, shape, scope);
}

function normalizeInputIfBloatedImpl(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  if (!shape || shape.IsNull() || measureMaxVertexEdgeTolerance(oc, shape) <= 0.1) {
    return shape;
  }
  const normalized = sanitizeInflatedBooleanTolerances(oc, shape, [], scope, {
    forceTriggerThreshold: 0.1,
    allowReductionRatioFallback: true,
  });
  if (normalized !== shape) {
    scope.track(normalized);
  }
  return normalized;
}

/**
 * 實體布林聯集 (Fuse)
 * 對應 FreeCAD Part::Fuse / BRepAlgoAPI_Fuse_3，並自動消除共面與共線接縫
 */