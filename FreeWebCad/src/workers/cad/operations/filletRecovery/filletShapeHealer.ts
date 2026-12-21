/**
 * 圓角幾何癒合、ShapeFix / STEP Round-Trip 與平滑 B-Spline 合併輔助
 * File: FreeWebCad/src/workers/cad/operations/filletRecovery/filletShapeHealer.ts
 */

/**
 * 4. Stage D — 水密縫合、實體重建、法向翻正與 ShapeFix / XSAlgo STEP 退化極邊癒合驗證。
 *
 * 嚴格遵守 GEMINI.md 鐵律一、二、三：
 * - 零硬編碼題目座標或特定面數
 * - 嚴格模式，零 any
 * - 100% 透過內部 OCCTScope 釋放所有暫存 C++ 實例
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Face,
  Handle_Geom_BSplineCurve,
  Handle_Message_ProgressIndicator,
  Message_ProgressRange,
} from '../../../../types/occ';
import { Vector3D } from '../../../../types/math';
import { OCCTScope } from '../../OCCTScope';
import { createProgressRange } from '../../occtCompat';
import {
  collectFaces,
  collectSolids,
  orientAllSolids,
} from '../makeSurfaceOps';
import { exportStepFromShapes } from '../../io/stepWriter';
import { readStepStream } from '../../io/stepReader';
import {
  measureMaxVertexEdgeTolerance,
  sanitizeInflatedBooleanTolerances,
} from '../booleanOps';
import {
  assembleSolidsFromClosedShells,
  collectUniqueShellsFromShape,
  combineSolidsIntoShape,
} from '../shellAssembly';

export interface EdgeGeometrySummary {
  edge: TopoDS_Edge;
  length: number;
  mid: Vector3D;
  start: Vector3D;
  end: Vector3D;
}

export interface RailSample {
  p: Vector3D;
  n: Vector3D;
}

export interface OrientedRail {
  samples: RailSample[];
  supportFaceIndex: number;
}

export interface ToTrimSupportEntry {
  face: TopoDS_Face;
  isExclBsp: boolean;
  removedEdges: EdgeGeometrySummary[];
}

export function isSameShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  return typeof a.IsSame === 'function' ? a.IsSame(b) : a === b;
}

export function vecSub(a: Vector3D, b: Vector3D): Vector3D {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function vecAdd(a: Vector3D, b: Vector3D): Vector3D {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function vecScale(v: Vector3D, s: number): Vector3D {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function vecLen(v: Vector3D): number {
  return Math.hypot(v.x, v.y, v.z);
}

export function vecNorm(v: Vector3D): Vector3D {
  const len = vecLen(v);
  if (len <= 1e-12) return { x: 0, y: 1, z: 0 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

export function vecCross(a: Vector3D, b: Vector3D): Vector3D {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function vecDist(a: Vector3D, b: Vector3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function collectUniqueEdges(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Edge[] {
  const edges: TopoDS_Edge[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(oc.TopoDS.Edge_1(scope.track(exp.Current())));
    if (!edges.some((x) => isSameShape(x, cur))) {
      edges.push(cur);
    }
    exp.Next();
  }
  return edges;
}

export function summarizeEdge(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  scope: OCCTScope
): EdgeGeometrySummary {
  const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const u1 = curve.FirstParameter();
  const u2 = curve.LastParameter();
  const p1 = scope.track(curve.Value(u1));
  const pm = scope.track(curve.Value(0.5 * (u1 + u2)));
  const p2 = scope.track(curve.Value(u2));
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.LinearProperties(edge, props, false, false);
  return {
    edge,
    length: props.Mass(),
    start: { x: p1.X(), y: p1.Y(), z: p1.Z() },
    mid: { x: pm.X(), y: pm.Y(), z: pm.Z() },
    end: { x: p2.X(), y: p2.Y(), z: p2.Z() },
  };
}

export function measureFaceAreaAndCentroid(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): { area: number; centroid: Vector3D } {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
  const c = scope.track(props.CentreOfMass());
  return {
    area: props.Mass(),
    centroid: { x: c.X(), y: c.Y(), z: c.Z() },
  };
}

export function measurePointToShapeDist(
  oc: OpenCascadeInstance,
  pt: Vector3D,
  shape: TopoDS_Shape,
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
      shape,
      oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
      oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
    )
  );
  if (!dss.IsDone()) return Infinity;
  return dss.Value();
}

export function createProgressIndicator(
  oc: OpenCascadeInstance,
  scope: OCCTScope
): Message_ProgressRange | Handle_Message_ProgressIndicator | undefined {
  return createProgressRange(oc, scope);
}

export function healShapeWithShapeFix(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  precision?: number
): TopoDS_Shape {
  if (typeof oc.ShapeFix_Shape_2 !== 'function') {
    return shape;
  }
  try {
    const sfs = scope.track(new oc.ShapeFix_Shape_2(shape));
    if (precision !== undefined && typeof sfs.SetPrecision === 'function') {
      sfs.SetPrecision(precision);
    }
    const prog = createProgressIndicator(oc, scope);
    sfs.Perform(prog);
    const fixed = sfs.Shape();
    if (fixed && !fixed.IsNull()) {
      return scope.track(fixed);
    }
  } catch {
    // 忽略修復失敗並保留原形體
  }
  return shape;
}

export function promoteClosedShellToSolid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  const solids = collectSolids(oc, shape, scope);
  if (solids.length > 0) {
    orientAllSolids(oc, shape, scope);
    return shape;
  }
  const shells = collectUniqueShellsFromShape(oc, shape, scope);
  if (shells.length === 0) {
    return shape;
  }
  const built = assembleSolidsFromClosedShells(oc, shells, scope);
  if (built.length === 0) {
    return shape;
  }
  for (const s of built) {
    scope.track(s);
  }
  const combined = combineSolidsIntoShape(oc, built, scope);
  if (!combined || combined.IsNull()) {
    return shape;
  }
  if (combined !== built[0]) {
    scope.track(combined);
  }
  return combined;
}

/**
 * 將圓角結果上膨脹之頂點/邊容差（例如 Stage D 遺留之 > 0.05 mm 容差）安全收斂回 <= targetMaxTol。
 * 回傳值若與輸入 `shape` 不同，則為**未納入呼叫端 `scope`** 之全新形體。
 */
export function sanitizeFilletTolerance(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  targetMaxTol: number = 0.05
): TopoDS_Shape {
  if (!shape || shape.IsNull()) return shape;
  const curTol = measureMaxVertexEdgeTolerance(oc, shape);
  if (!Number.isFinite(curTol) || curTol <= targetMaxTol) {
    return shape;
  }

  // 1. 先嘗試純記憶體 LimitTolerance / ShapeFix_Shape_2
  const memCleaned = sanitizeInflatedBooleanTolerances(oc, shape, [], scope, {
    forceTriggerThreshold: targetMaxTol,
  });
  if (memCleaned !== shape) {
    const newTol = measureMaxVertexEdgeTolerance(oc, memCleaned);
    if (Number.isFinite(newTol) && newTol <= targetMaxTol) {
      return memCleaned;
    }
    scope.track(memCleaned);
  }

  // 2. 若單純 LimitTolerance 無法在 BRepCheck 有效下壓低膨脹容差，走 STEP XSAlgo 重新修剪還原
  const localScope = new OCCTScope();
  try {
    const origSolids = collectSolids(oc, shape, localScope).length;
    const origGp = localScope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, origGp, true, false, false);
    const origMass = origGp.Mass();

    const stepBytes = exportStepFromShapes(oc, [shape]);
    if (stepBytes.length === 0) return shape;
    const rtShape = readStepStream(oc, stepBytes);
    if (!rtShape || rtShape.IsNull()) return shape;

    const rtChk = localScope.track(new oc.BRepCheck_Analyzer(rtShape, true));
    if (!rtChk.IsValid_1(rtShape)) {
      localScope.track(rtShape);
      return shape;
    }

    const rtSolids = collectSolids(oc, rtShape, localScope).length;
    if (origSolids > 0 && rtSolids !== origSolids) {
      localScope.track(rtShape);
      return shape;
    }

    if (Math.abs(origMass) > 1e-3) {
      const rtGp = localScope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.VolumeProperties_1(rtShape, rtGp, true, false, false);
      const rtMass = rtGp.Mass();
      if (!Number.isFinite(rtMass) || Math.abs(rtMass - origMass) / Math.abs(origMass) > 0.01) {
        localScope.track(rtShape);
        return shape;
      }
    }

    const rtTol = measureMaxVertexEdgeTolerance(oc, rtShape);
    if (Number.isFinite(rtTol) && rtTol < curTol && rtTol <= Math.max(targetMaxTol, 0.1)) {
      return rtShape;
    }

    localScope.track(rtShape);
    return shape;
  } catch {
    return shape;
  } finally {
    localScope.dispose();
  }
}

function computeShapeBBoxTuple(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): [number, number, number, number, number, number] | null {
  if (typeof oc.Bnd_Box_1 !== 'function' || typeof oc.BRepBndLib?.Add !== 'function') {
    return null;
  }
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, box, false);
  if (typeof box.IsVoid === 'function' && box.IsVoid()) {
    return null;
  }
  const mn = scope.track(box.CornerMin());
  const mx = scope.track(box.CornerMax());
  return [mn.X(), mn.Y(), mn.Z(), mx.X(), mx.Y(), mx.Z()];
}

function measureFaceAbsArea(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): number {
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
    const area = props.Mass();
    return Number.isFinite(area) ? Math.abs(area) : 0;
  } catch {
    return 0;
  }
}

/**
 * 移除圓角（或 STEP XSAlgo 容差癒合）於奇異收斂尖點殘留之零面積退化微米碎面。
 * 僅清理面積 < tinyAreaThreshold 且全部非退化邊線皆處於微米級（或 2 邊退化夾縫）之無效碎面，
 * 並以 BRepCheck、實體數、非退化面數保留、體積漂移 (<= 1e-4)、包圍盒漂移 (<= 1e-2 mm) 與容差守衛把關。
 * 回傳值若與輸入 `shape` 不同，則為**未納入呼叫端 `scope`** 之全新獨立形體。
 */
export function removeDegenerateZeroAreaFilletFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  tinyAreaThreshold = 1e-4
): TopoDS_Shape {
  void scope;
  if (
    !shape ||
    shape.IsNull() ||
    typeof oc.GProp_GProps_1 !== 'function' ||
    typeof oc.BRepGProp?.SurfaceProperties_1 !== 'function' ||
    typeof oc.BRepGProp?.VolumeProperties_1 !== 'function' ||
    typeof oc.BRepCheck_Analyzer !== 'function' ||
    typeof oc.BRepBuilderAPI_Copy_2 !== 'function'
  ) {
    return shape;
  }

  const localScope = new OCCTScope();
  try {
    const faces = collectFaces(oc, shape, localScope);
    if (faces.length < 2) {
      return shape;
    }

    const origBox = computeShapeBBoxTuple(oc, shape, localScope);
    const diag = origBox
      ? Math.hypot(origBox[3] - origBox[0], origBox[4] - origBox[1], origBox[5] - origBox[2])
      : 0;
    const isSmallScale = diag > 0 && diag < 10;
    const effectiveTinyArea = isSmallScale
      ? Math.min(tinyAreaThreshold, diag * diag * 1e-6)
      : tinyAreaThreshold;
    const maxDegenerateEdgeLen = isSmallScale
      ? Math.min(0.05, Math.max(1e-3, diag * 5e-3))
      : 0.05;

    const keptFaces: TopoDS_Face[] = [];
    let degenerateCount = 0;
    let maxTinyEdgeLen = 0;

    for (const face of faces) {
      const area = measureFaceAbsArea(oc, face, localScope);
      if (area >= effectiveTinyArea) {
        keptFaces.push(face);
        continue;
      }

      const faceEdges = collectUniqueEdges(oc, face, localScope);
      let nonDegEdgeCount = 0;
      let faceMaxEdgeLen = 0;
      let allEdgesWithinTolerance = true;

      for (const edge of faceEdges) {
        let isDeg = false;
        try {
          if (typeof oc.BRep_Tool?.Degenerated === 'function') {
            isDeg = oc.BRep_Tool.Degenerated(edge);
          }
        } catch {
          isDeg = false;
        }
        if (isDeg) continue;

        nonDegEdgeCount++;
        const ep = localScope.track(new oc.GProp_GProps_1());
        let len = 0;
        try {
          oc.BRepGProp.LinearProperties(edge, ep, false, false);
          len = Math.abs(ep.Mass());
        } catch {
          len = 0;
        }
        if (len > faceMaxEdgeLen) {
          faceMaxEdgeLen = len;
        }
        let edgeTol = 0;
        try {
          if (typeof oc.BRep_Tool?.Tolerance_2 === 'function') {
            edgeTol = oc.BRep_Tool.Tolerance_2(edge);
          }
        } catch {
          edgeTol = 0;
        }
        if (len > Math.max(edgeTol * 2, 1e-3)) {
          allEdgesWithinTolerance = false;
        }
      }

      const isDegenerateSliver =
        nonDegEdgeCount === 0 ||
        faceMaxEdgeLen <= maxDegenerateEdgeLen ||
        allEdgesWithinTolerance ||
        (nonDegEdgeCount <= 2 && area < effectiveTinyArea * 0.1);

      if (isDegenerateSliver) {
        degenerateCount++;
        if (faceMaxEdgeLen > maxTinyEdgeLen) {
          maxTinyEdgeLen = faceMaxEdgeLen;
        }
      } else {
        keptFaces.push(face);
      }
    }

    if (degenerateCount === 0 || keptFaces.length === 0) {
      return shape;
    }

    const origSolids = collectSolids(oc, shape, localScope).length;
    if (origSolids === 0) {
      return shape;
    }

    const origVolGp = localScope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, origVolGp, false, false, false);
    const origVol = origVolGp.Mass();
    if (!Number.isFinite(origVol) || origVol <= 1e-2) {
      return shape;
    }

    const origMaxTol = measureMaxVertexEdgeTolerance(oc, shape);
    const origTotalFaces = faces.length;
    const origKeptFaceCount = keptFaces.length;

    const validateCandidate = (candidate: TopoDS_Shape): boolean => {
      if (!candidate || candidate.IsNull()) return false;
      const checker = localScope.track(new oc.BRepCheck_Analyzer(candidate, true));
      if (!checker.IsValid_1(candidate)) return false;

      if (collectSolids(oc, candidate, localScope).length !== origSolids) {
        return false;
      }

      const candFaces = collectFaces(oc, candidate, localScope);
      if (candFaces.length >= origTotalFaces) {
        return false;
      }
      let candNonTiny = 0;
      for (const cf of candFaces) {
        if (measureFaceAbsArea(oc, cf, localScope) >= effectiveTinyArea) {
          candNonTiny++;
        }
      }
      if (candNonTiny < origKeptFaceCount) {
        return false;
      }

      const candVolGp = localScope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.VolumeProperties_1(candidate, candVolGp, false, false, false);
      const candVol = candVolGp.Mass();
      if (!Number.isFinite(candVol) || Math.abs(candVol - origVol) / origVol > 1e-4) {
        return false;
      }

      if (origBox) {
        const candBox = computeShapeBBoxTuple(oc, candidate, localScope);
        if (!candBox) return false;
        for (let i = 0; i < 6; i++) {
          if (Math.abs(candBox[i] - origBox[i]) > 1e-2) {
            return false;
          }
        }
      }

      const candMaxTol = measureMaxVertexEdgeTolerance(oc, candidate);
      if (
        Number.isFinite(origMaxTol) &&
        Number.isFinite(candMaxTol) &&
        candMaxTol > Math.max(origMaxTol * 1.15, 0.05)
      ) {
        return false;
      }

      return true;
    };

    const copyIndependentResult = (candidate: TopoDS_Shape): TopoDS_Shape | null => {
      const CopyCtor = oc.BRepBuilderAPI_Copy_2;
      if (typeof CopyCtor !== 'function') return null;
      const copier = localScope.track(new CopyCtor(candidate, true, false));
      if (!copier.IsDone()) return null;
      const copied = copier.Shape();
      if (!copied) return null;
      if (copied.IsNull()) {
        localScope.track(copied);
        return null;
      }
      return copied;
    };

    const bRepLibSameParam = oc.BRepLib as unknown as {
      SameParameter_1?: (s: TopoDS_Shape, forced: boolean) => void;
    };

    // 策略 A：對單實體剔除零面積退化碎面後以微米級漸進公差重新縫合，維持原始幾何與低容差
    if (origSolids === 1 && typeof oc.BRepBuilderAPI_Sewing === 'function') {
      const sewTols = [1e-3, 5e-3, 1e-2];
      for (const sewTol of sewTols) {
        try {
          const sewer = localScope.track(new oc.BRepBuilderAPI_Sewing(sewTol, true, true, true, false));
          for (const kf of keptFaces) {
            sewer.Add(kf);
          }
          sewer.Perform(createProgressIndicator(oc, localScope));
          if (sewer.NbFreeEdges() !== 0) {
            continue;
          }
          const sewed = localScope.track(sewer.SewedShape());
          if (!sewed || sewed.IsNull()) {
            continue;
          }
          const promoted = promoteClosedShellToSolid(oc, sewed, localScope);
          if (promoted !== sewed && !promoted.IsNull()) {
            if (typeof bRepLibSameParam?.SameParameter_1 === 'function') {
              const preChk = localScope.track(new oc.BRepCheck_Analyzer(promoted, true));
              if (!preChk.IsValid_1(promoted)) {
                try {
                  bRepLibSameParam.SameParameter_1(promoted, false);
                } catch {
                  // 忽略 SameParameter 例外，交由 validateCandidate 驗證
                }
              }
            }
            if (validateCandidate(promoted)) {
              const out = copyIndependentResult(promoted);
              if (out) return out;
            }
          }
        } catch {
          // 繼續下一個縫合公差
        }
      }
    }

    // 策略 B：以自適應容差呼叫 ShapeFix_FixSmallFace（相容多實體或縫合無法閉合之情況）
    if (typeof oc.ShapeFix_FixSmallFace === 'function') {
      try {
        const copyOp = localScope.track(new oc.BRepBuilderAPI_Copy_2(shape, true, false));
        if (copyOp.IsDone()) {
          const copied = localScope.track(copyOp.Shape());
          if (copied && !copied.IsNull()) {
            const adaptivePrec = Math.min(0.02, Math.max(1e-3, maxTinyEdgeLen * 4));
            const adaptiveMaxTol = Math.min(0.05, Math.max(5e-3, adaptivePrec * 4));
            const fixer = localScope.track(new oc.ShapeFix_FixSmallFace());
            fixer.Init(copied);
            fixer.SetPrecision?.(adaptivePrec);
            fixer.SetMaxTolerance?.(adaptiveMaxTol);
            fixer.Perform();
            const fixed = fixer.FixShape();
            if (fixed && !fixed.IsNull()) {
              if (fixed !== copied) {
                localScope.track(fixed);
              }
              if (validateCandidate(fixed)) {
                const out = copyIndependentResult(fixed);
                if (out) return out;
              }
            }
          }
        }
      } catch {
        // 忽略 FixSmallFace 失敗並回退原形體
      }
    }

    return shape;
  } catch {
    return shape;
  } finally {
    localScope.dispose();
  }
}

export function healViaStepRoundTrip(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape | null {
  try {
    const stepBytes = exportStepFromShapes(oc, [shape]);
    if (stepBytes.length === 0) return null;
    const rtShape = scope.track(readStepStream(oc, stepBytes));
    if (!rtShape || rtShape.IsNull()) return null;

    let candidate: TopoDS_Shape = rtShape;
    const rtChecker = scope.track(new oc.BRepCheck_Analyzer(candidate, true));
    if (!rtChecker.IsValid_1(candidate) || collectSolids(oc, candidate, scope).length === 0) {
      // 經 STEPControl XSAlgo 癒合後之各面依漸進公差重建封閉殼層，再升格為實體
      const rtFaces = collectFaces(oc, candidate, scope);
      if (rtFaces.length > 0 && typeof oc.BRepBuilderAPI_Sewing === 'function') {
        for (const sewTol of [1e-3, 5e-3, 1.5e-2]) {
          const prog = createProgressIndicator(oc, scope);
          const reSewer = scope.track(new oc.BRepBuilderAPI_Sewing(sewTol, true, true, true, false));
          for (const f of rtFaces) {
            reSewer.Add(f);
          }
          reSewer.Perform(prog);
          if (reSewer.NbFreeEdges() === 0) {
            const sewed = scope.track(reSewer.SewedShape());
            if (sewed && !sewed.IsNull()) {
              candidate = promoteClosedShellToSolid(oc, sewed, scope);
              break;
            }
          }
        }
      }
      if (collectSolids(oc, candidate, scope).length === 0) {
        candidate = promoteClosedShellToSolid(oc, rtShape, scope);
      }
    }

    let checker = scope.track(new oc.BRepCheck_Analyzer(candidate, true));
    if (!checker.IsValid_1(candidate)) {
      const fixedCand = healShapeWithShapeFix(oc, candidate, scope, 1e-3);
      if (fixedCand !== candidate) {
        const fixChecker = scope.track(new oc.BRepCheck_Analyzer(fixedCand, true));
        if (fixChecker.IsValid_1(fixedCand)) {
          candidate = fixedCand;
          checker = fixChecker;
        }
      }
    }
    if (!checker.IsValid_1(candidate)) {
      return null;
    }
    const sanitized = sanitizeFilletTolerance(oc, candidate, scope, 0.05);
    if (sanitized !== candidate) {
      return scope.track(sanitized);
    }
    return candidate;
  } catch {
    return null;
  }
}

function countUniqueSubShapes(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  shapeEnum: number,
  scope: OCCTScope
): number {
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, shapeEnum, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!seen.some((s) => (typeof s.IsSame === 'function' ? s.IsSame(cur) : s === cur))) {
      seen.push(cur);
    }
    exp.Next();
  }
  return seen.length;
}

function tryLightweightReSewHeal(
  oc: OpenCascadeInstance,
  rawResult: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape | null {
  if (
    typeof oc.BRepBuilderAPI_Sewing !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function' ||
    !oc.BRepLib?.OrientClosedSolid
  ) {
    return null;
  }

  const origSolids = countUniqueSubShapes(oc, rawResult, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope);
  if (origSolids !== 1) return null;
  const origFaces = countUniqueSubShapes(oc, rawResult, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope);
  const origVolProps = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(rawResult, origVolProps, false, false, false);
  const origVol = origVolProps.Mass();
  if (!Number.isFinite(origVol) || origVol <= 1e-6) return null;

  for (const tol of [1e-3, 1e-2]) {
    const tryScope = new OCCTScope();
    try {
      const sew = tryScope.track(new oc.BRepBuilderAPI_Sewing(tol, true, true, true, false));
      const fExp = tryScope.track(
        new oc.TopExp_Explorer_2(
          rawResult,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      const addedFaces: TopoDS_Shape[] = [];
      while (fExp.More()) {
        const cur = tryScope.track(fExp.Current());
        if (!addedFaces.some((f) => (typeof f.IsSame === 'function' ? f.IsSame(cur) : f === cur))) {
          addedFaces.push(cur);
          sew.Add(tryScope.track(oc.TopoDS.Face_1(cur)));
        }
        fExp.Next();
      }
      sew.Perform(createProgressRange(oc, tryScope));
      const sewed = tryScope.track(sew.SewedShape());
      if (!sewed || sewed.IsNull()) continue;

      const sExp = tryScope.track(
        new oc.TopExp_Explorer_2(
          sewed,
          oc.TopAbs_ShapeEnum.TopAbs_SHELL,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      const shells: TopoDS_Shape[] = [];
      while (sExp.More()) {
        const cur = tryScope.track(sExp.Current());
        if (!shells.some((s) => (typeof s.IsSame === 'function' ? s.IsSame(cur) : s === cur))) {
          shells.push(cur);
        }
        sExp.Next();
      }
      if (shells.length === 0) continue;

      const firstShell = tryScope.track(oc.TopoDS.Shell_1(shells[0]));
      const mkSol = tryScope.track(new oc.BRepBuilderAPI_MakeSolid_3(firstShell));
      for (let i = 1; i < shells.length; i++) {
        const nextShell = tryScope.track(oc.TopoDS.Shell_1(shells[i]));
        if (typeof mkSol.Add === 'function') {
          mkSol.Add(nextShell);
        }
      }
      if (!mkSol.IsDone()) continue;

      const rawSol = tryScope.track(mkSol.Shape());
      const sol = tryScope.track(oc.TopoDS.Solid_1(rawSol));
      oc.BRepLib.OrientClosedSolid(sol);

      const newSolids = countUniqueSubShapes(oc, sol, oc.TopAbs_ShapeEnum.TopAbs_SOLID, tryScope);
      const newFaces = countUniqueSubShapes(oc, sol, oc.TopAbs_ShapeEnum.TopAbs_FACE, tryScope);
      if (newSolids !== 1 || newFaces !== origFaces) continue;

      const newVolProps = tryScope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.VolumeProperties_1(sol, newVolProps, false, false, false);
      const newVol = newVolProps.Mass();
      if (!Number.isFinite(newVol) || newVol <= 0) continue;
      if (Math.abs(newVol - origVol) / origVol > 0.001) continue;

      const checker = tryScope.track(new oc.BRepCheck_Analyzer(sol, true));
      if (!checker.IsValid_1(sol)) continue;

      console.info('[filletShapeHealer] lightweight ReSew healed fillet result', {
        tol,
        faces: newFaces,
        origVol: Math.round(origVol * 100) / 100,
        newVol: Math.round(newVol * 100) / 100,
      });
      tryScope.untrack(sol);
      scope.track(sol);
      return sol;
    } catch {
      // 單一容差失敗則繼續嘗試下一級或退回 ShapeFix
    } finally {
      tryScope.dispose();
    }
  }
  return null;
}

/**
 * 對圓角運算產出的實體執行輕量 ReSew、ShapeFix_Shape_2 與 STEP XSAlgo 拓撲容差修復
 */
export function healFilletedSolidIfInvalid(
  oc: OpenCascadeInstance,
  rawResult: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape | null {
  void scope;
  const internalScope = new OCCTScope();
  try {
    const resewed = tryLightweightReSewHeal(oc, rawResult, internalScope);
    if (resewed) {
      internalScope.untrack(resewed);
      return resewed;
    }
    const fixed = healShapeWithShapeFix(oc, rawResult, internalScope);
    if (fixed !== rawResult) {
      const check1 = internalScope.track(new oc.BRepCheck_Analyzer(fixed, true));
      if (check1.IsValid_1(fixed)) {
        internalScope.untrack(fixed);
        return fixed;
      }
    }
    const stepHealed = healViaStepRoundTrip(oc, rawResult, internalScope);
    if (stepHealed) {
      internalScope.untrack(stepHealed);
      return stepHealed;
    }
    return null;
  } finally {
    internalScope.dispose();
  }
}

export function fitPointsToBSplineHandle(
  oc: OpenCascadeInstance,
  pts: Vector3D[],
  scope: OCCTScope
): Handle_Geom_BSplineCurve | null {
  const arr = scope.track(new oc.TColgp_Array1OfPnt_2(1, pts.length));
  for (let i = 0; i < pts.length; i++) {
    const gpP = scope.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z));
    arr.SetValue(i + 1, gpP);
  }
  const c2Enum = oc.GeomAbs_Shape?.GeomAbs_C2 ?? 2;
  const builder = scope.track(new oc.GeomAPI_PointsToBSpline_2(arr, 3, 8, c2Enum, 1e-4));
  if (!builder.IsDone()) {
    return null;
  }
  const curveHandle = builder.Curve();
  scope.track(curveHandle as unknown as { delete(): void });
  return curveHandle as unknown as Handle_Geom_BSplineCurve;
}

export function buildBladeFaceFromSamples(
  oc: OpenCascadeInstance,
  samples: RailSample[],
  extLen: number,
  halfWidth: number,
  scope: OCCTScope
): TopoDS_Face | null {
  if (
    samples.length < 2 ||
    typeof oc.GeomFill_BSplineCurves_1 !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeFace_8 !== 'function'
  ) {
    return null;
  }
  const tStart = vecNorm(vecSub(samples[1].p, samples[0].p));
  const tEnd = vecNorm(vecSub(samples[samples.length - 1].p, samples[samples.length - 2].p));
  const extSamples: RailSample[] = [
    { p: vecSub(samples[0].p, vecScale(tStart, extLen)), n: samples[0].n },
    ...samples,
    {
      p: vecAdd(samples[samples.length - 1].p, vecScale(tEnd, extLen)),
      n: samples[samples.length - 1].n,
    },
  ];
  const cMinus = fitPointsToBSplineHandle(
    oc,
    extSamples.map((s) => vecSub(s.p, vecScale(s.n, halfWidth))),
    scope
  );
  const cPlus = fitPointsToBSplineHandle(
    oc,
    extSamples.map((s) => vecAdd(s.p, vecScale(s.n, halfWidth))),
    scope
  );
  if (!cMinus || !cPlus) return null;

  const stretchStyle = oc.GeomFill_FillingStyle?.GeomFill_StretchStyle ?? 0;
  const gf = scope.track(new oc.GeomFill_BSplineCurves_1());
  gf.Init_3(cMinus, cPlus, stretchStyle);
  const rawSurf = gf.Surface();
  if (typeof rawSurf.delete === 'function') {
    scope.track(rawSurf as unknown as { delete(): void });
  }
  const hSurf = scope.track(new oc.Handle_Geom_Surface_2(rawSurf.get()));
  const mkBlade = scope.track(new oc.BRepBuilderAPI_MakeFace_8(hSurf, 1e-5));
  if (!mkBlade.IsDone()) return null;
  const bladeFace = scope.track(mkBlade.Face());
  if (!bladeFace || bladeFace.IsNull()) return null;
  return bladeFace;
}

export function extractIsoRailSamples(
  oc: OpenCascadeInstance,
  adaptor: InstanceType<OpenCascadeInstance['BRepAdaptor_Surface_2']>,
  isUFixed: boolean,
  fixedParam: number,
  pMin: number,
  pMax: number,
  fallbackParam: number,
  nPts: number,
  scope: OCCTScope
): RailSample[] {
  const out: RailSample[] = [];
  if (typeof adaptor.D1 !== 'function') {
    return out;
  }
  for (let k = 0; k < nPts; k++) {
    const s = pMin + (pMax - pMin) * (k / (nPts - 1));
    const u = isUFixed ? fixedParam : s;
    const v = isUFixed ? s : fixedParam;
    const gpP = scope.track(new oc.gp_Pnt_1());
    const gpDu = scope.track(new oc.gp_Vec_1());
    const gpDv = scope.track(new oc.gp_Vec_1());
    adaptor.D1(u, v, gpP, gpDu, gpDv);
    let nVec = vecCross(
      { x: gpDu.X(), y: gpDu.Y(), z: gpDu.Z() },
      { x: gpDv.X(), y: gpDv.Y(), z: gpDv.Z() }
    );
    if (vecLen(nVec) <= 1e-7) {
      const fu = isUFixed ? fallbackParam : s;
      const fv = isUFixed ? s : fallbackParam;
      const fpP = scope.track(new oc.gp_Pnt_1());
      const fDu = scope.track(new oc.gp_Vec_1());
      const fDv = scope.track(new oc.gp_Vec_1());
      adaptor.D1(fu, fv, fpP, fDu, fDv);
      nVec = vecCross(
        { x: fDu.X(), y: fDu.Y(), z: fDu.Z() },
        { x: fDv.X(), y: fDv.Y(), z: fDv.Z() }
      );
    }
    out.push({
      p: { x: gpP.X(), y: gpP.Y(), z: gpP.Z() },
      n: vecNorm(nVec),
    });
  }
  for (let k = 1; k < out.length; k++) {
    const prev = out[k - 1].n;
    const cur = out[k].n;
    if (prev.x * cur.x + prev.y * cur.y + prev.z * cur.z < 0) {
      out[k].n = vecScale(cur, -1);
    }
  }
  return out;
}

export function consolidateSmoothSplitBSplineFaces(
  oc: OpenCascadeInstance,
  bspFaces: TopoDS_Face[],
  scope: OCCTScope
): TopoDS_Face[] {
  if (bspFaces.length < 2 || typeof oc.BRepOffsetAPI_MakeFilling !== 'function') {
    return bspFaces;
  }

  const remaining = [...bspFaces];
  const mergedOut: TopoDS_Face[] = [];
  const c0Order = oc.GeomAbs_Shape?.GeomAbs_C0 ?? 0;

  while (remaining.length > 0) {
    const baseFace = remaining.shift()!;
    const baseEdges = collectUniqueEdges(oc, baseFace, scope);
    let partnerIdx = -1;
    let sharedEdge: TopoDS_Edge | null = null;
    let partnerEdges: TopoDS_Edge[] = [];

    for (let j = 0; j < remaining.length; j++) {
      const candEdges = collectUniqueEdges(oc, remaining[j], scope);
      const shared = baseEdges.filter((a) => candEdges.some((b) => isSameShape(a, b)));
      if (shared.length === 1) {
        partnerIdx = j;
        sharedEdge = shared[0];
        partnerEdges = candEdges;
        break;
      }
    }

    if (partnerIdx < 0 || !sharedEdge) {
      mergedOut.push(baseFace);
      continue;
    }

    const partnerFace = remaining[partnerIdx];
    const sumBefore =
      measureFaceAreaAndCentroid(oc, baseFace, scope).area +
      measureFaceAreaAndCentroid(oc, partnerFace, scope).area;
    const outerEdges = [
      ...baseEdges.filter((e) => !isSameShape(e, sharedEdge!)),
      ...partnerEdges.filter((e) => !isSameShape(e, sharedEdge!)),
    ];

    try {
      const mkFill = scope.track(
        new oc.BRepOffsetAPI_MakeFilling(3, 15, 2, false, 1e-4, 1e-4, 1e-2, 0.1, 8, 9)
      );
      for (const oe of outerEdges) {
        mkFill.Add_1(oe, c0Order, true);
      }

      for (const bf of [baseFace, partnerFace]) {
        const ad = scope.track(new oc.BRepAdaptor_Surface_2(bf, true));
        if (
          typeof ad.FirstUParameter !== 'function' ||
          typeof ad.LastUParameter !== 'function' ||
          typeof ad.FirstVParameter !== 'function' ||
          typeof ad.LastVParameter !== 'function' ||
          typeof ad.Value !== 'function'
        ) {
          continue;
        }
        const uA = ad.FirstUParameter();
        const uB = ad.LastUParameter();
        const vA = ad.FirstVParameter();
        const vB = ad.LastVParameter();
        for (const tu of [0.2, 0.4, 0.6, 0.8]) {
          for (const tv of [0.2, 0.4, 0.6, 0.8]) {
            const p = scope.track(ad.Value(uA + (uB - uA) * tu, vA + (vB - vA) * tv));
            const dist = measurePointToShapeDist(
              oc,
              { x: p.X(), y: p.Y(), z: p.Z() },
              bf,
              scope
            );
            if (dist < 1e-2) {
              mkFill.Add_4(p);
            }
          }
        }
      }

      const ca = scope.track(new oc.BRepAdaptor_Curve_2(sharedEdge));
      const cA = ca.FirstParameter();
      const cB = ca.LastParameter();
      for (const t of [0.2, 0.4, 0.6, 0.8]) {
        mkFill.Add_4(scope.track(ca.Value(cA + (cB - cA) * t)));
      }

      mkFill.Build();
      if (mkFill.IsDone()) {
        const fillShape = scope.track(mkFill.Shape());
        if (fillShape && !fillShape.IsNull()) {
          const mergedFace = scope.track(oc.TopoDS.Face_1(fillShape));
          const mergedArea = measureFaceAreaAndCentroid(oc, mergedFace, scope).area;
          if (sumBefore > 1e-4 && Math.abs(mergedArea - sumBefore) / sumBefore < 0.03) {
            remaining.splice(partnerIdx, 1);
            mergedOut.push(mergedFace);
            continue;
          }
        }
      }
    } catch {
      // 合併失敗時安全保留原分割雙面
    }

    mergedOut.push(baseFace);
  }

  return mergedOut;
}

/**
 * 檢查實例容差預修復與 SetParams 調整後之原生圓角快速路徑
 */
export function tryPreconditionedNativeFillet(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  activeEdges: TopoDS_Edge[],
  radius: number,
  scope: OCCTScope
): TopoDS_Shape | null {
  void scope;
  const internalScope = new OCCTScope();
  try {
    let workShape = baseShape;
    let workEdges = activeEdges;

    const analyzer = internalScope.track(new oc.BRepCheck_Analyzer(baseShape, true));
    if (!analyzer.IsValid_1(baseShape) && typeof oc.ShapeFix_Shape_2 === 'function') {
      const healed = healShapeWithShapeFix(oc, baseShape, internalScope);
      if (healed !== baseShape) {
        const healedEdges = collectUniqueEdges(oc, healed, internalScope).map((e) =>
          summarizeEdge(oc, e, internalScope)
        );
        const mapped: TopoDS_Edge[] = [];
        for (const srcEdge of activeEdges) {
          const sInfo = summarizeEdge(oc, srcEdge, internalScope);
          let best: EdgeGeometrySummary | null = null;
          let bestDist = 2e-2;
          for (const cand of healedEdges) {
            if (Math.abs(cand.length - sInfo.length) > 5e-2) continue;
            const d = vecDist(cand.mid, sInfo.mid);
            if (d < bestDist) {
              bestDist = d;
              best = cand;
            }
          }
          if (best) mapped.push(best.edge);
        }
        if (mapped.length === activeEdges.length) {
          workShape = healed;
          workEdges = mapped;
        }
      }
    }

    const rationalMode = oc.ChFi3d_FilletShape.ChFi3d_Rational;
    const candidateModes = [
      rationalMode,
      oc.ChFi3d_FilletShape.ChFi3d_Polynomial ?? rationalMode,
    ];

    for (const mode of candidateModes) {
      for (const useTunedParams of [true, false]) {
        if (!useTunedParams && workShape === baseShape) continue;
        try {
          const mkFillet = internalScope.track(new oc.BRepFilletAPI_MakeFillet(workShape, mode));
          if (useTunedParams && typeof mkFillet.SetParams === 'function') {
            mkFillet.SetParams(0.05, 1e-3, 1e-4, 1e-3, 1e-4, 5e-3);
          }
          for (const edge of workEdges) {
            mkFillet.Add_2(radius, edge);
          }
          mkFillet.Build();
          if (mkFillet.IsDone()) {
            const res = internalScope.track(mkFillet.Shape());
            if (res && !res.IsNull()) {
              const outCheck = internalScope.track(new oc.BRepCheck_Analyzer(res, true));
              if (outCheck.IsValid_1(res)) {
                internalScope.untrack(res);
                return res;
              }
            }
          }
        } catch {
          // 繼續下一個參數或容差組態
        }
      }
    }

    return null;
  } finally {
    internalScope.dispose();
  }
}

/**
 * 4 階段分治子殼層 + ComputedSurface + 逐支撐面連續導軌法向刀片混合圓角重建
 */