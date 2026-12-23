/**
 * 實體萃取、退化薄片實體/微小面清理與游離內部殼層過濾
 * File: FreeWebCad/src/workers/cad/operations/booleanOps/booleanSliverAndShellHealing.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  GProp_GProps,
} from '../../../../types/occ';
import { OCCTScope } from '../../OCCTScope';
import {
  getNumericEnum,
  isShapeTopologicallyValid,
  measureSolidVolume,
  extractSolidsFromShape,
} from './booleanTypesAndConfig';
import { unifySameDomain } from './booleanToleranceAndCutHealing';
import {
  assembleSolidsFromClosedShells,
  combineSolidsIntoShape,
} from '../shellAssembly';
import { isKernelProfilerEnabled, profileProcedure } from '../../profiler';

type SurfacePropertiesAdaptiveFn = (
  shape: TopoDS_Shape,
  props: GProp_GProps,
  eps: number,
  onlyClosed?: boolean
) => number;

/**
 * 零假陰性快速篩選參數：
 * 使用 OCCT 原生自適應 Gauss-Kronrod 積分 `BRepGProp.SurfaceProperties_2(face, props, eps=0.05, false)`，
 * 該方法與 `SurfaceProperties_1` 對完全相同的邊界 pcurve 執行 Green 定理面積積分，並回傳估計相對誤差 `relErr`。
 * 僅當 `estArea >= 100 * tinyAreaThreshold` 且 `relErr <= 0.25` 時，數學上必保證真實面積
 * `trueArea >= estArea / (1 + relErr) >= 80 * tinyAreaThreshold >> tinyAreaThreshold`（即使細長針狀退化面
 * 如 50 mm × 1e-6 mm = 5e-5 mm²、彎曲窄帶或薄管亦必然落於門檻以下），直接確認非微面；
 * 凡未滿足上述嚴格下界條件者（包含所有接近門檻或積分不確定面）一律落回精確 `SurfaceProperties_1` 複核。
 */
const SLIVER_FAST_SCREEN_EPS = 0.05;
const SLIVER_FAST_SCREEN_MAX_REL_ERR = 0.25;
const SLIVER_FAST_SCREEN_AREA_SAFETY_MULTIPLIER = 100;

interface FaceAreaBreakdown {
  totalFaces: number;
  tinyFaces: number;
  nonTinyFaces: number;
}

function inspectFaceAreaBreakdown(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  tinyAreaThreshold: number,
  scope: OCCTScope
): FaceAreaBreakdown {
  const uniqueFaces = dedupSubShapes(oc, shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope);
  let tinyFaces = 0;
  let nonTinyFaces = 0;
  const props = scope.track(new oc.GProp_GProps_1());
  const adaptiveRaw = oc.BRepGProp['SurfaceProperties_2'];
  const adaptiveSurfaceProps: SurfacePropertiesAdaptiveFn | null =
    typeof adaptiveRaw === 'function' ? (adaptiveRaw as SurfacePropertiesAdaptiveFn) : null;
  const fastAcceptAreaFloor = tinyAreaThreshold * SLIVER_FAST_SCREEN_AREA_SAFETY_MULTIPLIER;

  for (const face of uniqueFaces) {
    if (adaptiveSurfaceProps) {
      try {
        const relErr = adaptiveSurfaceProps(face, props, SLIVER_FAST_SCREEN_EPS, false);
        const estArea = Math.abs(props.Mass());
        if (
          Number.isFinite(estArea) &&
          estArea >= fastAcceptAreaFloor &&
          Number.isFinite(relErr) &&
          relErr >= 0 &&
          relErr <= SLIVER_FAST_SCREEN_MAX_REL_ERR
        ) {
          nonTinyFaces++;
          continue;
        }
      } catch {
        // 自適應積分異常時安全落回精確 SurfaceProperties_1
      }
    }

    let area = 0;
    try {
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
      area = Math.abs(props.Mass());
    } catch {
      area = 0;
    }
    if (area < tinyAreaThreshold) {
      tinyFaces++;
    } else {
      nonTinyFaces++;
    }
  }
  return { totalFaces: uniqueFaces.length, tinyFaces, nonTinyFaces };
}

function getBoundingBoxSpanTuple(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): [number, number, number, number, number, number] | null {
  if (typeof oc.Bnd_Box_1 !== 'function' || typeof oc.BRepBndLib?.Add !== 'function') {
    return null;
  }
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, box, false);
  const mn = scope.track(box.CornerMin());
  const mx = scope.track(box.CornerMax());
  return [mn.X(), mn.Y(), mn.Z(), mx.X(), mx.Y(), mx.Z()];
}

/**
 * 癒合布林運算因微米級草圖鎖點偏移遺留的零面積/極窄條狀退化微面（寬度 < 1e-3 mm 且面積 < 1e-4 mm²）。
 * 嚴格保留所有面積 >= 1e-4 mm² 之合法細小特徵與有效曲面，並以 BRepCheck、實體數、體積與包圍盒守衛驗證；
 * 任一驗證不通過時安全回退原始形體。
 */
export function healDegenerateSliverFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  tinyAreaThreshold = 1e-4
): TopoDS_Shape {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'healDegenerateSliverFaces',
      'HEALING',
      'booleanSliverAndShellHealing',
      () => healDegenerateSliverFacesImpl(oc, shape, scope, tinyAreaThreshold),
      { inputShapes: [shape], tolerance: tinyAreaThreshold }
    );
  }
  return healDegenerateSliverFacesImpl(oc, shape, scope, tinyAreaThreshold);
}

function healDegenerateSliverFacesImpl(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  tinyAreaThreshold = 1e-4
): TopoDS_Shape {
  void scope;
  if (
    !shape ||
    shape.IsNull() ||
    typeof oc.ShapeFix_FixSmallFace !== 'function' ||
    typeof oc.BRepBuilderAPI_Copy_2 !== 'function' ||
    typeof oc.GProp_GProps_1 !== 'function' ||
    typeof oc.BRepGProp?.SurfaceProperties_1 !== 'function'
  ) {
    return shape;
  }

  const innerScope = new OCCTScope();
  try {
    const origBox = getBoundingBoxSpanTuple(oc, shape, innerScope);
    const diag = origBox
      ? Math.hypot(origBox[3] - origBox[0], origBox[4] - origBox[1], origBox[5] - origBox[2])
      : 0;
    const extractedSolids = extractSolidsFromShape(oc, shape, innerScope);
    const origSolids = extractedSolids.length;
    if (origSolids === 0) {
      return shape;
    }
    let minSolidDiag = diag;
    if (origSolids > 1) {
      for (const s of extractedSolids) {
        const sb = getBoundingBoxSpanTuple(oc, s, innerScope);
        if (!sb) continue;
        const sDiag = Math.hypot(sb[3] - sb[0], sb[4] - sb[1], sb[5] - sb[2]);
        if (sDiag > 0 && (minSolidDiag <= 0 || sDiag < minSolidDiag)) {
          minSolidDiag = sDiag;
        }
      }
    }
    const scaleDiag = minSolidDiag > 0 ? minSolidDiag : diag;
    const isSmallScale = scaleDiag > 0 && scaleDiag < 10;
    const effectiveTinyArea = isSmallScale
      ? Math.min(tinyAreaThreshold, scaleDiag * scaleDiag * 1e-6)
      : tinyAreaThreshold;
    const fixPrecision = isSmallScale ? Math.min(1e-3, Math.max(1e-6, scaleDiag * 1e-4)) : 1e-3;
    const fixMaxTolerance = isSmallScale
      ? Math.min(5e-3, Math.max(5e-6, scaleDiag * 5e-4))
      : 5e-3;

    const origStats = inspectFaceAreaBreakdown(oc, shape, effectiveTinyArea, innerScope);
    if (origStats.tinyFaces === 0) {
      return shape;
    }

    const origVol = measureSolidVolume(oc, shape, innerScope);
    if (!Number.isFinite(origVol) || origVol <= 1e-2) {
      return shape;
    }

    const copyOp = innerScope.track(new oc.BRepBuilderAPI_Copy_2(shape, true, false));
    if (!copyOp.IsDone()) {
      return shape;
    }
    const copied = innerScope.track(copyOp.Shape());
    if (!copied || copied.IsNull()) {
      return shape;
    }

    const fixer = innerScope.track(new oc.ShapeFix_FixSmallFace());
    fixer.Init(copied);
    fixer.SetPrecision?.(fixPrecision);
    fixer.SetMaxTolerance?.(fixMaxTolerance);
    fixer.Perform();
    const fixed = fixer.FixShape();
    if (!fixed || fixed.IsNull()) {
      return shape;
    }

    const trackDiscardedFixed = (): TopoDS_Shape => {
      if (fixed !== copied) {
        innerScope.track(fixed);
      } else {
        innerScope.untrack(copied);
        innerScope.track(copied);
      }
      return shape;
    };

    if (!isShapeTopologicallyValid(oc, fixed, innerScope)) {
      return trackDiscardedFixed();
    }
    const fixedSolids = extractSolidsFromShape(oc, fixed, innerScope).length;
    if (fixedSolids !== origSolids) {
      return trackDiscardedFixed();
    }
    const fixedVol = measureSolidVolume(oc, fixed, innerScope);
    if (!Number.isFinite(fixedVol) || Math.abs(fixedVol - origVol) / origVol > 1e-4) {
      return trackDiscardedFixed();
    }
    if (origBox) {
      const fixedBox = getBoundingBoxSpanTuple(oc, fixed, innerScope);
      if (!fixedBox) {
        return trackDiscardedFixed();
      }
      for (let idx = 0; idx < 6; idx++) {
        if (Math.abs(fixedBox[idx] - origBox[idx]) > 1e-3) {
          return trackDiscardedFixed();
        }
      }
    }

    const fixedStats = inspectFaceAreaBreakdown(oc, fixed, effectiveTinyArea, innerScope);
    if (
      fixedStats.totalFaces >= origStats.totalFaces ||
      fixedStats.nonTinyFaces < origStats.nonTinyFaces
    ) {
      return trackDiscardedFixed();
    }

    if (fixed === copied) {
      innerScope.untrack(copied);
    }
    return fixed;
  } catch {
    return shape;
  } finally {
    innerScope.dispose();
  }
}

const STRAY_SHELL_EDGE_HASH_BOUND = 1_048_573;

function dedupSubShapes(
  oc: OpenCascadeInstance,
  parent: TopoDS_Shape,
  shapeKind: number,
  scope: OCCTScope
): TopoDS_Shape[] {
  const out: TopoDS_Shape[] = [];
  const buckets = new Map<number, TopoDS_Shape[]>();
  const exp = scope.track(
    new oc.TopExp_Explorer_2(parent, shapeKind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (cur && !cur.IsNull()) {
      const h =
        typeof cur.HashCode === 'function' ? cur.HashCode(STRAY_SHELL_EDGE_HASH_BOUND) : 0;
      let bucket = buckets.get(h);
      if (!bucket) {
        bucket = [];
        buckets.set(h, bucket);
      }
      const dup = bucket.some((existing) =>
        typeof existing.IsSame === 'function' ? existing.IsSame(cur) : existing === cur
      );
      if (!dup) {
        bucket.push(cur);
        out.push(cur);
      }
    }
    exp.Next();
  }
  return out;
}

function countFreeEdgesOnShell(
  oc: OpenCascadeInstance,
  shell: TopoDS_Shape,
  scope: OCCTScope
): number {
  const faces = dedupSubShapes(oc, shell, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope);
  const buckets = new Map<number, Array<{ edge: TopoDS_Shape; count: number }>>();

  for (const faceShape of faces) {
    const face = scope.track(oc.TopoDS.Face_1(faceShape));
    const faceSeen: TopoDS_Shape[] = [];
    const ee = scope.track(
      new oc.TopExp_Explorer_2(
        face,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (ee.More()) {
      const edge = scope.track(oc.TopoDS.Edge_1(scope.track(ee.Current())));
      if (typeof oc.BRep_Tool?.Degenerated === 'function' && oc.BRep_Tool.Degenerated(edge)) {
        ee.Next();
        continue;
      }
      if (typeof oc.BRep_Tool?.IsClosed_2 === 'function' && oc.BRep_Tool.IsClosed_2(edge, face)) {
        // 週期性圓柱/環面之單面自閉縫邊不屬開放自由邊
        ee.Next();
        continue;
      }
      const dupInFace = faceSeen.some((seen) =>
        typeof seen.IsSame === 'function' ? seen.IsSame(edge) : seen === edge
      );
      if (dupInFace) {
        ee.Next();
        continue;
      }
      faceSeen.push(edge);

      const h = typeof edge.HashCode === 'function' ? edge.HashCode(STRAY_SHELL_EDGE_HASH_BOUND) : 0;
      let bucket = buckets.get(h);
      if (!bucket) {
        bucket = [];
        buckets.set(h, bucket);
      }
      const hit = bucket.find((entry) =>
        typeof entry.edge.IsSame === 'function' ? entry.edge.IsSame(edge) : entry.edge === edge
      );
      if (hit) {
        hit.count++;
      } else {
        bucket.push({ edge, count: 1 });
      }
      ee.Next();
    }
  }

  let freeEdges = 0;
  for (const bucket of buckets.values()) {
    for (const entry of bucket) {
      if (entry.count < 2) {
        freeEdges++;
      }
    }
  }
  return freeEdges;
}

function measureShapeBBoxAndCentroid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { volume: number; min: [number, number, number]; max: [number, number, number]; centroid: [number, number, number] } | null {
  if (!shape || shape.IsNull() || typeof oc.Bnd_Box_1 !== 'function' || typeof oc.GProp_GProps_1 !== 'function') {
    return null;
  }
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, box, false);
  if (box.IsVoid()) return null;
  const mn = scope.track(box.CornerMin());
  const mx = scope.track(box.CornerMax());

  const gp = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, gp, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, gp, false, false);
  }
  const vol = Math.abs(gp.Mass());
  const cm = scope.track(gp.CentreOfMass());
  return {
    volume: vol,
    min: [mn.X(), mn.Y(), mn.Z()],
    max: [mx.X(), mx.Y(), mx.Z()],
    centroid: [cm.X(), cm.Y(), cm.Z()],
  };
}

/**
 * 清理布林聯集於微小共面/共圓柱邊界上偶發遺留之「未封閉且全由 INTERNAL/EXTERNAL 面組成」的異常輔助殼層：
 * 僅在單一 Solid 內確實存在唯一合法閉合外殼（無自由邊、無內部面、通過 BRepCheck）且其餘殼層皆為未封閉的 INTERNAL/EXTERNAL 殘留面時觸發；
 * 合法中空雙閉合殼、多實體或任何幾何驗證不通過之情況一律安全回退原形體。
 */
export function stripStrayOpenInternalShells(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  _scope?: OCCTScope,
  keepShapes?: TopoDS_Shape[]
): TopoDS_Shape {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'stripStrayOpenInternalShells',
      'HEALING',
      'booleanSliverAndShellHealing',
      () => stripStrayOpenInternalShellsImpl(oc, shape, _scope, keepShapes),
      { inputShapes: [shape] }
    );
  }
  return stripStrayOpenInternalShellsImpl(oc, shape, _scope, keepShapes);
}

function stripStrayOpenInternalShellsImpl(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  _scope?: OCCTScope,
  keepShapes?: TopoDS_Shape[]
): TopoDS_Shape {
  if (
    !shape ||
    shape.IsNull() ||
    typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function' ||
    typeof oc.BRepLib?.OrientClosedSolid !== 'function'
  ) {
    return shape;
  }

  const innerScope = new OCCTScope();
  try {
    const solids = extractSolidsFromShape(oc, shape, innerScope);
    if (solids.length === 0) {
      return shape;
    }

    const internalOri = getNumericEnum(oc.TopAbs_Orientation?.TopAbs_INTERNAL) ?? 2;
    const externalOri = getNumericEnum(oc.TopAbs_Orientation?.TopAbs_EXTERNAL) ?? 3;
    const isInternalOrExternal = (face: TopoDS_Shape): boolean => {
      const ori = getNumericEnum(face.Orientation_1?.());
      return ori === internalOri || ori === externalOri;
    };

    const solidShellsList = solids.map((s) =>
      dedupSubShapes(oc, s, oc.TopAbs_ShapeEnum.TopAbs_SHELL, innerScope)
    );
    if (!solidShellsList.some((shells) => shells.length >= 2)) {
      return shape;
    }

    let totalSolidShellCount = 0;
    let totalSolidFaceCount = 0;
    let anyStrayFound = false;

    const cleanSolidCandidate = (
      singleSolid: TopoDS_Shape,
      solidShells: TopoDS_Shape[]
    ): TopoDS_Shape | null => {
      totalSolidShellCount += solidShells.length;
      const solidFaces = dedupSubShapes(oc, singleSolid, oc.TopAbs_ShapeEnum.TopAbs_FACE, innerScope);
      totalSolidFaceCount += solidFaces.length;

      if (solidShells.length < 2) {
        return singleSolid;
      }

      const closedShells: TopoDS_Shape[] = [];
      const strayOpenInternalShells: TopoDS_Shape[] = [];

      for (const shShape of solidShells) {
        const sh = innerScope.track(oc.TopoDS.Shell_1(shShape));
        if (typeof sh.Closed_1 !== 'function') {
          return null;
        }
        const sFaces = dedupSubShapes(oc, sh, oc.TopAbs_ShapeEnum.TopAbs_FACE, innerScope);
        if (sFaces.length === 0) {
          return null;
        }
        const intExtCount = sFaces.filter(isInternalOrExternal).length;

        if (sh.Closed_1()) {
          // 合法閉合殼（含外殼或合法內部空腔殼）不得含有 INTERNAL / EXTERNAL 面
          if (intExtCount > 0) {
            return null;
          }
          closedShells.push(sh);
        } else {
          // 待清理之異常 Shell 必須全數由 INTERNAL / EXTERNAL 面組成，避免誤刪一般開放表面
          if (intExtCount !== sFaces.length) {
            return null;
          }
          strayOpenInternalShells.push(sh);
        }
      }

      if (closedShells.length === 0 || strayOpenInternalShells.length === 0) {
        return singleSolid;
      }

      for (const cs of closedShells) {
        const csShell = innerScope.track(oc.TopoDS.Shell_1(cs));
        if (
          countFreeEdgesOnShell(oc, csShell, innerScope) !== 0 ||
          !isShapeTopologicallyValid(oc, csShell, innerScope)
        ) {
          return null;
        }
      }

      anyStrayFound = true;
      const origSolidMetrics = measureShapeBBoxAndCentroid(oc, singleSolid, innerScope);
      if (!origSolidMetrics || !(origSolidMetrics.volume > 1e-6)) {
        return null;
      }

      const builtSolids = assembleSolidsFromClosedShells(oc, closedShells, innerScope);
      if (builtSolids.length !== 1) {
        for (const bs of builtSolids) innerScope.track(bs);
        return null;
      }
      const rebuilt = innerScope.track(builtSolids[0]);
      const unified = unifySameDomain(oc, rebuilt, innerScope, {
        unifyEdges: true,
        unifyFaces: true,
        concatBSplines: false,
        safeInputMode: true,
        keepShapes,
      });
      const candSolid = unified !== rebuilt ? innerScope.track(unified) : rebuilt;

      if (extractSolidsFromShape(oc, candSolid, innerScope).length !== 1) {
        return null;
      }
      const candShells = dedupSubShapes(oc, candSolid, oc.TopAbs_ShapeEnum.TopAbs_SHELL, innerScope);
      if (candShells.length !== closedShells.length) {
        return null;
      }
      for (const cshShape of candShells) {
        const csh = innerScope.track(oc.TopoDS.Shell_1(cshShape));
        if (typeof csh.Closed_1 !== 'function' || !csh.Closed_1()) {
          return null;
        }
        if (countFreeEdgesOnShell(oc, csh, innerScope) !== 0) {
          return null;
        }
      }
      const candFaces = dedupSubShapes(oc, candSolid, oc.TopAbs_ShapeEnum.TopAbs_FACE, innerScope);
      if (candFaces.length === 0 || candFaces.some(isInternalOrExternal)) {
        return null;
      }
      if (!isShapeTopologicallyValid(oc, candSolid, innerScope)) {
        return null;
      }

      const candSolidMetrics = measureShapeBBoxAndCentroid(oc, candSolid, innerScope);
      if (!candSolidMetrics || !(candSolidMetrics.volume > 1e-6)) {
        return null;
      }
      const volTol = Math.max(1e-3, Math.abs(origSolidMetrics.volume) * 1e-6);
      if (Math.abs(candSolidMetrics.volume - origSolidMetrics.volume) > volTol) {
        return null;
      }
      for (let i = 0; i < 3; i++) {
        if (
          Math.abs(candSolidMetrics.min[i] - origSolidMetrics.min[i]) > 1e-2 ||
          Math.abs(candSolidMetrics.max[i] - origSolidMetrics.max[i]) > 1e-2
        ) {
          return null;
        }
      }
      const cDist = Math.hypot(
        candSolidMetrics.centroid[0] - origSolidMetrics.centroid[0],
        candSolidMetrics.centroid[1] - origSolidMetrics.centroid[1],
        candSolidMetrics.centroid[2] - origSolidMetrics.centroid[2]
      );
      if (cDist > 1e-2) {
        return null;
      }
      return candSolid;
    };

    const cleanedSolids: TopoDS_Shape[] = [];
    for (let i = 0; i < solids.length; i++) {
      const cleaned = cleanSolidCandidate(solids[i], solidShellsList[i]);
      if (!cleaned) {
        return shape;
      }
      cleanedSolids.push(cleaned);
    }

    if (!anyStrayFound) {
      return shape;
    }

    const allShapeShells = dedupSubShapes(oc, shape, oc.TopAbs_ShapeEnum.TopAbs_SHELL, innerScope);
    const allShapeFaces = dedupSubShapes(oc, shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, innerScope);
    if (
      allShapeShells.length !== totalSolidShellCount ||
      allShapeFaces.length !== totalSolidFaceCount
    ) {
      return shape;
    }

    const combined =
      cleanedSolids.length === 1
        ? cleanedSolids[0]
        : combineSolidsIntoShape(oc, cleanedSolids, innerScope);
    if (!combined || combined.IsNull()) {
      return shape;
    }
    if (combined !== cleanedSolids[0]) {
      innerScope.track(combined);
    }

    const origMetrics = measureShapeBBoxAndCentroid(oc, shape, innerScope);
    const candMetrics = measureShapeBBoxAndCentroid(oc, combined, innerScope);
    if (!origMetrics || !candMetrics || !(candMetrics.volume > 1e-6)) {
      return shape;
    }
    const volumeTolerance = Math.max(1e-3, Math.abs(origMetrics.volume) * 1e-6);
    if (Math.abs(candMetrics.volume - origMetrics.volume) > volumeTolerance) {
      return shape;
    }
    if (!isShapeTopologicallyValid(oc, combined, innerScope)) {
      return shape;
    }

    innerScope.untrack(combined);
    return combined;
  } catch {
    return shape;
  } finally {
    innerScope.dispose();
  }
}
