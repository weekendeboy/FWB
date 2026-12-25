/**
 * 薄殼幾何驗證、體積測量與基礎閉合薄殼執行
 * File: FreeWebCad/src/workers/cad/operations/thickSolid/thickSolidGeometryCheck.ts
 */


import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Edge,
  TopoDS_Vertex,
  Message_ProgressRange,
} from '../../../../types/occ';
import { TopoSubShapeRef } from '../../../../types/tnp';
import { ThickSolidFaceOverride } from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import { isKernelProfilerEnabled, recordCacheEvent } from '../../profiler';
import {
  createConfiguredBooleanOp,
  getActiveImmutableSolidMetricsCache,
  measureSignedVolumeAndCentroid,
} from '../booleanOps/booleanTypesAndConfig';
import { createMakeOffsetShape, createMakeThickSolid, createProgressRange } from '../../occtCompat';

export interface ShapeBBox {
  min: [number, number, number];
  max: [number, number, number];
  spans: [number, number, number];
}

export function computeShapeBBox(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): ShapeBBox | null {
  if (
    typeof oc.Bnd_Box_1 !== 'function' ||
    !oc.BRepBndLib ||
    typeof oc.BRepBndLib.Add !== 'function'
  ) {
    return null;
  }
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, box, false);
  if (box.IsVoid()) {
    return null;
  }
  const pMin = scope.track(box.CornerMin());
  const pMax = scope.track(box.CornerMax());
  const min: [number, number, number] = [pMin.X(), pMin.Y(), pMin.Z()];
  const max: [number, number, number] = [pMax.X(), pMax.Y(), pMax.Z()];
  return {
    min,
    max,
    spans: [
      Math.max(0, max[0] - min[0]),
      Math.max(0, max[1] - min[1]),
      Math.max(0, max[2] - min[2]),
    ],
  };
}

export function computeBBoxSpans(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): [number, number, number] {
  const bbox = computeShapeBBox(oc, shape, scope);
  return bbox ? bbox.spans : [0, 0, 0];
}

export interface MakeThickSolidParams {
  baseShape: TopoDS_Shape;
  thickness: number;
  openingFaces: TopoSubShapeRef[];
  isOutward?: boolean;
  closingTolerance?: number;
  faceThicknessOverrides?: ThickSolidFaceOverride[];
  /** Sprint 1 軟逾時截止預算 (ms)；超過預算時主動中止深層回退鏈 */
  deadlineMs?: number;
  /** Sprint 1 控制位元遮罩 (SHELL_V2_OPTIONS) */
  optionsBitmask?: number;
}

/**
 * 統一、不可重置的薄殼執行預算狀態（單次 makeThickSolid 全流程共用同一實例）
 */
export interface ShellExecutionBudget {
  startedAtMs: number;
  deadlineAtMs: number;
  totalBudgetMs: number;
  attemptedOrders: Set<string>;
  nativeFastFailed: boolean;
}

/**
 * 以當下 performance.now() 鎖定單一絕對截止時間；嚴禁於重試或子步驟重置 deadlineAtMs。
 */
export function createShellExecutionBudget(
  deadlineMs?: number
): ShellExecutionBudget | undefined {
  if (typeof deadlineMs !== 'number' || !Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    return undefined;
  }
  const startedAtMs = performance.now();
  return {
    startedAtMs,
    deadlineAtMs: startedAtMs + deadlineMs,
    totalBudgetMs: deadlineMs,
    attemptedOrders: new Set<string>(),
    nativeFastFailed: false,
  };
}

export function remainingBudgetMs(budget?: ShellExecutionBudget): number {
  if (!budget) return Infinity;
  return Math.max(0, budget.deadlineAtMs - performance.now());
}

export function isBudgetExhausted(
  budget?: ShellExecutionBudget,
  minReserveMs = 0
): boolean {
  if (!budget) return false;
  return remainingBudgetMs(budget) <= Math.max(0, minReserveMs);
}

/**
 * 宣告特定 Defeature 順序鍵名之單次嘗試權；已被嘗試則回傳 false。
 */
export function tryClaimDefeatureAttempt(
  budget: ShellExecutionBudget | undefined,
  key: string
): boolean {
  if (!budget) return true;
  if (budget.attemptedOrders.has(key)) {
    return false;
  }
  budget.attemptedOrders.add(key);
  return true;
}

interface DeadlineProgressBinding {
  FwcDeadlineProgress_1?: new (deadlineMs: number) => Message_ProgressRange;
  FwcDeadlineProgress?: new (deadlineMs: number) => Message_ProgressRange;
}

/**
 * 依共用 budget 剩餘毫秒數建立 FwcDeadlineProgress（若當前 WASM 支援），否則回退標準 Message_ProgressRange。
 */
export function createBudgetProgressRange(
  oc: OpenCascadeInstance,
  scope: OCCTScope,
  budget?: ShellExecutionBudget
): ReturnType<typeof createProgressRange> {
  if (budget) {
    const remMs = Math.max(1, Math.floor(remainingBudgetMs(budget)));
    const ext = oc as unknown as DeadlineProgressBinding;
    const ctor = ext.FwcDeadlineProgress_1 ?? ext.FwcDeadlineProgress;
    if (typeof ctor === 'function') {
      try {
        return scope.track(new ctor(remMs));
      } catch {
        // Fallback to standard Message_ProgressRange if binding signature differs
      }
    }
  }
  return createProgressRange(oc, scope);
}

/**
 * 計算 TopoDS_Shape 體積 (mm³)
 */
export function computeShapeVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  allowCache = true
): number {
  if (!oc.BRepGProp || typeof oc.BRepGProp.VolumeProperties_1 !== 'function') {
    return 1;
  }
  const activeCache = allowCache ? getActiveImmutableSolidMetricsCache() : null;
  if (activeCache) {
    const cached = activeCache.get(shape);
    if (
      cached &&
      cached.signedVolume !== undefined &&
      Number.isFinite(cached.signedVolume)
    ) {
      if (isKernelProfilerEnabled()) {
        recordCacheEvent('solidMassCache', true);
      }
      return cached.signedVolume;
    }
    if (isKernelProfilerEnabled()) {
      recordCacheEvent('solidMassCache', false);
    }
    const measured = measureSignedVolumeAndCentroid(oc, shape, scope);
    if (measured && Number.isFinite(measured.signedVolume)) {
      activeCache.set(oc, shape, {
        signedVolume: measured.signedVolume,
        volume: Math.abs(measured.signedVolume),
        ...(measured.centroid ? { centroid: measured.centroid } : {}),
      });
      return measured.signedVolume;
    }
  }
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

/**
 * 透過 Bnd_Box 檢查單一 Solid 最小包圍盒跨距是否足以容納雙側向內薄殼壁厚
 */
export function canSolidAccommodateThickness(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  wallThickness: number,
  scope: OCCTScope
): boolean {
  if (
    typeof oc.Bnd_Box_1 === 'function' &&
    oc.BRepBndLib &&
    typeof oc.BRepBndLib.Add === 'function'
  ) {
    const bnd = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(solid, bnd, false);
    if (bnd.IsVoid()) {
      return false;
    }
    const cMin = scope.track(bnd.CornerMin());
    const cMax = scope.track(bnd.CornerMax());
    const minSpan = Math.min(
      cMax.X() - cMin.X(),
      cMax.Y() - cMin.Y(),
      cMax.Z() - cMin.Z()
    );
    if (wallThickness * 2 >= minSpan - 1e-3) {
      return false;
    }
  }
  return true;
}

/**
 * 對單一 Solid 執行無開口封閉中空薄殼運算 (P0-05)
 * 透過 BRepOffsetAPI_MakeOffsetShape.PerformByJoin 與 BRepAlgoAPI_Cut_3 生成中空內腔
 */
export function shellSingleSolidClosed(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  effectiveOffset: number,
  closingTolerance: number,
  scope: OCCTScope,
  budget?: ShellExecutionBudget
): TopoDS_Shape {
  if (typeof oc.BRepOffsetAPI_MakeOffsetShape_1 !== 'function') {
    throw new Error(
      'ThickSolid (Shell) closed hollowing requires BRepOffsetAPI_MakeOffsetShape_1.'
    );
  }

  if (isBudgetExhausted(budget)) {
    throw new Error(
      `ThickSolid (Shell) soft deadline (${budget?.totalBudgetMs ?? 0} ms) exceeded before closed shell offset.`
    );
  }

  const wallThickness = Math.abs(effectiveOffset);
  const origVol = computeShapeVolume(oc, solid, scope);

  if (effectiveOffset < 0) {
    if (!canSolidAccommodateThickness(oc, solid, wallThickness, scope)) {
      throw new Error(
        `ThickSolid (Shell) operation failed: thickness (${wallThickness} mm) exceeds solid dimensions.`
      );
    }

    const mkOffset = scope.track(createMakeOffsetShape(oc));
    const offsetProg = createBudgetProgressRange(oc, scope, budget);
    mkOffset.PerformByJoin(
      solid,
      -wallThickness,
      closingTolerance,
      oc.BRepOffset_Mode.BRepOffset_Skin,
      false,
      false,
      oc.GeomAbs_JoinType.GeomAbs_Arc,
      false,
      offsetProg
    );

    if (!mkOffset.IsDone()) {
      throw new Error(
        `ThickSolid (Shell) closed inward offset failed for thickness ${wallThickness} mm.`
      );
    }

    const innerSolid = scope.track(mkOffset.Shape());
    if (!innerSolid || innerSolid.IsNull()) {
      throw new Error('ThickSolid (Shell) closed inward offset produced a null inner cavity.');
    }

    const innerVol = computeShapeVolume(oc, innerSolid, scope);
    if (innerVol <= 1e-6) {
      throw new Error(
        `ThickSolid (Shell) operation failed: thickness (${wallThickness} mm) collapsed the inner cavity.`
      );
    }

    if (isBudgetExhausted(budget)) {
      throw new Error(
        `ThickSolid (Shell) soft deadline (${budget?.totalBudgetMs ?? 0} ms) exceeded before closed inward cut.`
      );
    }

    const mkCut = createConfiguredBooleanOp(oc, 'CUT', solid, innerSolid, undefined, scope);
    if (!mkCut.IsDone()) {
      throw new Error('ThickSolid (Shell) closed cavity boolean cut failed.');
    }

    const hollowShape = mkCut.Shape();
    if (!hollowShape || hollowShape.IsNull()) {
      throw new Error('ThickSolid (Shell) closed operation produced a null shape.');
    }

    const hollowVol = computeShapeVolume(oc, hollowShape, scope);
    if (
      hollowVol <= 1e-6 ||
      (origVol > 1e-6 && hollowVol >= origVol) ||
      countUniqueSolids(oc, hollowShape, scope) !== 1 ||
      !isShapeValid(oc, hollowShape, scope)
    ) {
      scope.track(hollowShape);
      throw new Error('ThickSolid (Shell) closed inward operation failed validity or volume checks.');
    }

    return hollowShape;
  } else {
    const mkOffset = scope.track(createMakeOffsetShape(oc));
    const offsetProg = createBudgetProgressRange(oc, scope, budget);
    mkOffset.PerformByJoin(
      solid,
      wallThickness,
      closingTolerance,
      oc.BRepOffset_Mode.BRepOffset_Skin,
      false,
      false,
      oc.GeomAbs_JoinType.GeomAbs_Arc,
      false,
      offsetProg
    );

    if (!mkOffset.IsDone()) {
      throw new Error(
        `ThickSolid (Shell) closed outward offset failed for thickness ${wallThickness} mm.`
      );
    }

    const outerSolid = scope.track(mkOffset.Shape());
    if (!outerSolid || outerSolid.IsNull()) {
      throw new Error('ThickSolid (Shell) closed outward offset produced a null outer shell.');
    }

    const outerVol = computeShapeVolume(oc, outerSolid, scope);
    if (outerVol <= 1e-6 || (origVol > 1e-6 && outerVol <= origVol + 1e-6)) {
      throw new Error('ThickSolid (Shell) closed outward offset failed outer volume expansion check.');
    }

    if (isBudgetExhausted(budget)) {
      throw new Error(
        `ThickSolid (Shell) soft deadline (${budget?.totalBudgetMs ?? 0} ms) exceeded before closed outward cut.`
      );
    }

    const mkCut = createConfiguredBooleanOp(oc, 'CUT', outerSolid, solid, undefined, scope);
    if (!mkCut.IsDone()) {
      throw new Error('ThickSolid (Shell) closed outward cavity boolean cut failed.');
    }

    const hollowShape = mkCut.Shape();
    if (!hollowShape || hollowShape.IsNull()) {
      throw new Error('ThickSolid (Shell) closed outward operation produced a null shape.');
    }

    const hollowVol = computeShapeVolume(oc, hollowShape, scope);
    if (
      hollowVol <= 1e-6 ||
      hollowVol >= outerVol ||
      countUniqueSolids(oc, hollowShape, scope) !== 1 ||
      !isShapeValid(oc, hollowShape, scope)
    ) {
      scope.track(hollowShape);
      throw new Error('ThickSolid (Shell) closed outward operation failed validity or volume checks.');
    }

    return hollowShape;
  }
}

export interface FaceTopologyInfo {
  face: TopoDS_Face;
  edges: TopoDS_Edge[];
  verts: TopoDS_Vertex[];
  area: number;
  centroid: [number, number, number];
}

export function computeFaceAreaAndCentroid(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): { area: number; centroid: [number, number, number] } {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
  const cm = scope.track(props.CentreOfMass());
  return { area: props.Mass(), centroid: [cm.X(), cm.Y(), cm.Z()] };
}

export function isShapeValid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  if (typeof oc.BRepCheck_Analyzer !== 'function') {
    return true;
  }
  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return analyzer.IsValid_2();
}

export function countUniqueSolids(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (cur && !cur.IsNull() && !seen.some((s) => s.IsSame?.(cur))) {
      seen.push(cur);
    }
    exp.Next();
  }
  return seen.length;
}

export function collectFacesWithTopology(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): FaceTopologyInfo[] {
  const result: FaceTopologyInfo[] = [];
  const expF = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (expF.More()) {
    const rawF = scope.track(expF.Current());
    const f = scope.track(oc.TopoDS.Face_1(rawF));
    if (!result.some((item) => item.face.IsSame?.(f))) {
      const edges: TopoDS_Edge[] = [];
      const expE = scope.track(
        new oc.TopExp_Explorer_2(
          f,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (expE.More()) {
        edges.push(scope.track(oc.TopoDS.Edge_1(scope.track(expE.Current()))));
        expE.Next();
      }
      const verts: TopoDS_Vertex[] = [];
      const expV = scope.track(
        new oc.TopExp_Explorer_2(
          f,
          oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (expV.More()) {
        verts.push(scope.track(oc.TopoDS.Vertex_1(scope.track(expV.Current()))));
        expV.Next();
      }
      const { area, centroid } = computeFaceAreaAndCentroid(oc, f, scope);
      result.push({ face: f, edges, verts, area, centroid });
    }
    expF.Next();
  }
  return result;
}

export function getPlaneEnumValue(oc: OpenCascadeInstance): number {
  const raw = oc.GeomAbs_SurfaceType?.GeomAbs_Plane;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    return (raw as { value: number }).value;
  }
  return typeof raw === 'number' ? raw : 0;
}

export function matchFacesOnShape(
  oc: OpenCascadeInstance,
  targetShape: TopoDS_Shape,
  refFaces: TopoDS_Face[],
  scope: OCCTScope
): TopoDS_Face[] {
  const candidates = collectFacesWithTopology(oc, targetShape, scope);
  const matched: TopoDS_Face[] = [];
  const planeEnumVal = getPlaneEnumValue(oc);

  for (const rf of refFaces) {
    const rProps = computeFaceAreaAndCentroid(oc, rf, scope);
    const rSurf = scope.track(new oc.BRepAdaptor_Surface_2(rf, true));
    const rIsPlane = rSurf.GetType().value === planeEnumVal;
    let rDir: [number, number, number] | null = null;
    if (rIsPlane) {
      const rPln = scope.track(rSurf.Plane());
      const rAx = scope.track(rPln.Axis());
      const d = scope.track(rAx.Direction());
      rDir = [d.X(), d.Y(), d.Z()];
    }

    let best: TopoDS_Face | null = null;
    let bestDist = Infinity;
    for (const c of candidates) {
      if (rIsPlane && rDir) {
        const cSurf = scope.track(new oc.BRepAdaptor_Surface_2(c.face, true));
        if (cSurf.GetType().value !== planeEnumVal) continue;
        const cPln = scope.track(cSurf.Plane());
        const cAx = scope.track(cPln.Axis());
        const d = scope.track(cAx.Direction());
        const dot = Math.abs(d.X() * rDir[0] + d.Y() * rDir[1] + d.Z() * rDir[2]);
        if (dot < 0.999) continue;
        const planeDist = Math.abs(
          (c.centroid[0] - rProps.centroid[0]) * rDir[0] +
            (c.centroid[1] - rProps.centroid[1]) * rDir[1] +
            (c.centroid[2] - rProps.centroid[2]) * rDir[2]
        );
        if (planeDist > 0.05) continue;
      }
      const dist = Math.hypot(
        c.centroid[0] - rProps.centroid[0],
        c.centroid[1] - rProps.centroid[1],
        c.centroid[2] - rProps.centroid[2]
      );
      if (dist < bestDist) {
        bestDist = dist;
        best = c.face;
      }
    }
    if (best && !matched.some((m) => m.IsSame?.(best))) {
      matched.push(best);
    }
  }
  return matched;
}

/**
 * 共同健檢防線：確認單一水密實體、向內體積合理、無共面封膜（防線一）且無懸空開放端點（防線二）
 */
export function passesThickSolidSanityChecks(
  oc: OpenCascadeInstance,
  result: TopoDS_Shape,
  solidOpeningFaces: TopoDS_Face[],
  effectiveOffset: number,
  origVol: number,
  totalKeptArea: number,
  scope: OCCTScope,
  baseSolid?: TopoDS_Shape
): boolean {
  if (!result || result.IsNull()) {
    return false;
  }
  if (countUniqueSolids(oc, result, scope) !== 1 || !isShapeValid(oc, result, scope)) {
    return false;
  }

  const resVol = computeShapeVolume(oc, result, scope);
  if (resVol <= 1e-6) {
    return false;
  }
  if (effectiveOffset < 0 && origVol > 1e-6) {
    if (resVol >= origVol) {
      return false;
    }
    if (totalKeptArea > 0 && resVol > totalKeptArea * Math.abs(effectiveOffset) * 2.5) {
      return false;
    }
  } else if (effectiveOffset > 0 && baseSolid && !baseSolid.IsNull()) {
    const origSpans = computeBBoxSpans(oc, baseSolid, scope);
    const resSpans = computeBBoxSpans(oc, result, scope);
    const origSum = origSpans[0] + origSpans[1] + origSpans[2];
    const resSum = resSpans[0] + resSpans[1] + resSpans[2];
    if (
      resSum <= origSum + Math.abs(effectiveOffset) * 0.25 ||
      resSpans[0] < origSpans[0] - 1e-2 ||
      resSpans[1] < origSpans[1] - 1e-2 ||
      resSpans[2] < origSpans[2] - 1e-2
    ) {
      return false;
    }
  }

  // 防線一（共面薄膜攔截）：確認每個平面開口面皆已真正貫穿移除，不可在同一平面位置殘留面積 >= 90% 原開口面積之未挖空平面封膜
  const planeEnumVal = getPlaneEnumValue(oc);
  const resFaces = collectFacesWithTopology(oc, result, scope);
  for (const openFace of solidOpeningFaces) {
    const openSurf = scope.track(new oc.BRepAdaptor_Surface_2(openFace, true));
    if (openSurf.GetType().value !== planeEnumVal) continue;
    const openProps = computeFaceAreaAndCentroid(oc, openFace, scope);
    for (const rf of resFaces) {
      const rfSurf = scope.track(new oc.BRepAdaptor_Surface_2(rf.face, true));
      if (rfSurf.GetType().value !== planeEnumVal) continue;
      const dist = Math.hypot(
        rf.centroid[0] - openProps.centroid[0],
        rf.centroid[1] - openProps.centroid[1],
        rf.centroid[2] - openProps.centroid[2]
      );
      if (dist < 0.25 && rf.area >= openProps.area * 0.9) {
        return false;
      }
    }
  }

  // 防線二（懸空開放邊/頂點攔截）：若實體含多於 1 個面，任何非退化拓撲邊線兩端頂點不可為僅連接單一邊線之懸空端點
  if (resFaces.length >= 2) {
    const uniqueEdges: TopoDS_Edge[] = [];
    for (const rf of resFaces) {
      for (const e of rf.edges) {
        if (!uniqueEdges.some((ue) => ue.IsSame?.(e))) {
          uniqueEdges.push(e);
        }
      }
    }
    for (const ue of uniqueEdges) {
      let faceCountForEdge = 0;
      for (const rf of resFaces) {
        if (rf.edges.some((re) => re.IsSame?.(ue))) {
          faceCountForEdge++;
        }
      }
      if (faceCountForEdge < 2) {
        const edgeVerts: TopoDS_Vertex[] = [];
        const expEv = scope.track(
          new oc.TopExp_Explorer_2(
            ue,
            oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (expEv.More()) {
          const v = scope.track(oc.TopoDS.Vertex_1(scope.track(expEv.Current())));
          if (!edgeVerts.some((ev) => ev.IsSame?.(v))) {
            edgeVerts.push(v);
          }
          expEv.Next();
        }
        for (const ev of edgeVerts) {
          let distinctEdgeCount = 0;
          for (const other of uniqueEdges) {
            const expOv = scope.track(
              new oc.TopExp_Explorer_2(
                other,
                oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
                oc.TopAbs_ShapeEnum.TopAbs_SHAPE
              )
            );
            let touches = false;
            while (expOv.More()) {
              const ov = scope.track(oc.TopoDS.Vertex_1(scope.track(expOv.Current())));
              if (ov.IsSame?.(ev)) {
                touches = true;
                break;
              }
              expOv.Next();
            }
            if (touches) distinctEdgeCount++;
          }
          if (distinctEdgeCount < 2) {
            return false;
          }
        }
      }
    }
  }

  return true;
}

/**
 * 執行單次 MakeThickSolidByJoin 並檢核單一水密實體與向內抽殼體積防線
 */
export function tryMakeThickSolidWithSanityCheck(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  solidOpeningFaces: TopoDS_Face[],
  effectiveOffset: number,
  closingTolerance: number,
  scope: OCCTScope,
  joinTypesOverride?: ReadonlyArray<OpenCascadeInstance['GeomAbs_JoinType']['GeomAbs_Arc']>,
  budget?: ShellExecutionBudget
): TopoDS_Shape | null {
  if (isBudgetExhausted(budget)) {
    return null;
  }

  let joinTypes: Array<OpenCascadeInstance['GeomAbs_JoinType']['GeomAbs_Arc']>;
  if (joinTypesOverride) {
    joinTypes = [...joinTypesOverride];
  } else {
    joinTypes = [oc.GeomAbs_JoinType.GeomAbs_Arc];
    if (oc.GeomAbs_JoinType.GeomAbs_Intersection) {
      joinTypes.push(oc.GeomAbs_JoinType.GeomAbs_Intersection);
    }
  }
  if (joinTypes.length === 0) {
    return null;
  }

  const origVol = computeShapeVolume(oc, solid, scope);
  const allFaces = collectFacesWithTopology(oc, solid, scope);
  let totalKeptArea = 0;
  for (const item of allFaces) {
    if (!solidOpeningFaces.some((of) => of.IsSame?.(item.face))) {
      totalKeptArea += item.area;
    }
  }

  const closingFaces = scope.track(new oc.TopTools_ListOfShape_1());
  for (const face of solidOpeningFaces) {
    closingFaces.Append_1(face);
  }

  for (const joinType of joinTypes) {
    for (const useIntersection of [false, true]) {
      if (isBudgetExhausted(budget)) {
        return null;
      }
      const mkShell = scope.track(createMakeThickSolid(oc));
      try {
        const shellProg = createBudgetProgressRange(oc, scope, budget);
        mkShell.MakeThickSolidByJoin(
          solid,
          closingFaces,
          effectiveOffset,
          closingTolerance,
          oc.BRepOffset_Mode.BRepOffset_Skin,
          useIntersection,
          false,
          joinType,
          false,
          shellProg
        );
      } catch {
        continue;
      }
      if (!mkShell.IsDone()) {
        continue;
      }

      const result = scope.track(mkShell.Shape());
      if (
        !passesThickSolidSanityChecks(
          oc,
          result,
          solidOpeningFaces,
          effectiveOffset,
          origVol,
          totalKeptArea,
          scope,
          solid
        )
      ) {
        continue;
      }

      scope.untrack(result);
      return result;
    }
  }

  return null;
}

export interface ShapeTopologyDiagnostics {
  solidCount: number;
  shellCount: number;
  faceCount: number;
  edgeCount: number;
  vertexCount: number;
  isValid: boolean;
  solids: Array<{ idx: number; orientation: string; volume: number }>;
  checkIssues: Array<{ kind: string; idx: number; status: string }>;
  totalIssueCount: number;
  edgeIncidence: {
    inc0: number;
    inc1Free: number;
    inc2Manifold: number;
    incGe3NonManifold: number;
  };
  islandCount: number;
  islands: Array<{ faceCount: number; hasFreeEdge: boolean }>;
  freeBounds?: {
    tol: number;
    closedLoopCount: number;
    openLoopCount: number;
    closedLoops?: Array<{ edgeCount: number; min?: number[]; max?: number[] }>;
    error?: string;
  };
}

/**
 * 透過 C++ FwcKernelFacade.InspectShapeDiagnostics 取得拓撲有效性、自由邊與孤島數診斷。
 * 舊版 WASM 若無此方法或序列化失敗，安全回傳 null。
 */
export function inspectSolidTopologyDiagnostics(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  freeBoundTol = 1e-3
): ShapeTopologyDiagnostics | null {
  const facade = oc.FwcKernelFacade;
  if (
    !facade ||
    typeof facade.WriteBinShape !== 'function' ||
    typeof facade.InspectShapeDiagnostics !== 'function'
  ) {
    return null;
  }
  let buf: { delete: () => void; ByteLength?: () => number } | null = null;
  let diagRes: {
    IsOk: () => boolean;
    DiagnosticsJson: () => string;
    delete: () => void;
  } | null = null;
  try {
    buf = facade.WriteBinShape(shape);
    if (!buf || (typeof buf.ByteLength === 'function' && buf.ByteLength() === 0)) {
      return null;
    }
    diagRes = facade.InspectShapeDiagnostics(buf as never, freeBoundTol);
    if (!diagRes || !diagRes.IsOk()) {
      return null;
    }
    const raw = diagRes.DiagnosticsJson();
    return JSON.parse(raw) as ShapeTopologyDiagnostics;
  } catch {
    return null;
  } finally {
    try {
      diagRes?.delete();
    } catch {
      // ignore
    }
    try {
      buf?.delete();
    } catch {
      // ignore
    }
  }
}

export interface Inc1FreeEdgeDetail {
  faceIdx: number;
  orient: number;
  degenerated: boolean;
  maxWireOcc: number;
  len?: number;
}

export interface Inc1FreeEdgeAudit {
  totalInc1: number;
  benignCount: number;
  realFreeCount: number;
  realFreeDetails: Inc1FreeEdgeDetail[];
}

function getTopoOrientValue(edge: TopoDS_Shape): number {
  try {
    const anyE = edge as unknown as {
      Orientation_1?: () => { value: number } | number;
      Orientation?: () => { value: number } | number;
    };
    const raw =
      typeof anyE.Orientation_1 === 'function'
        ? anyE.Orientation_1()
        : typeof anyE.Orientation === 'function'
          ? anyE.Orientation()
          : -1;
    if (typeof raw === 'number') return raw;
    if (raw && typeof raw === 'object' && 'value' in raw) return raw.value;
    return -1;
  } catch {
    return -1;
  }
}

/**
 * 逐邊稽核所有僅被 1 個不同 Face 參照之 edge（inc1Free），確認是否全數屬良性退化極點邊、
 * TopAbs_INTERNAL 面內印痕邊，或同一 wire 內出現 >= 2 次的 seam 接縫邊。
 * 任何真實自由邊均會計入 realFreeCount。
 */
export function inspectInc1FreeEdgesBenign(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape
): Inc1FreeEdgeAudit {
  const scope = new OCCTScope();
  try {
    const internalRaw = oc.TopAbs_Orientation?.TopAbs_INTERNAL;
    const internalVal =
      typeof internalRaw === 'number'
        ? internalRaw
        : internalRaw && typeof internalRaw === 'object' && 'value' in internalRaw
          ? internalRaw.value
          : 2;

    const faceEnum = oc.TopAbs_ShapeEnum.TopAbs_FACE;
    const wireEnum = oc.TopAbs_ShapeEnum.TopAbs_WIRE;
    const edgeEnum = oc.TopAbs_ShapeEnum.TopAbs_EDGE;
    const shapeEnum = oc.TopAbs_ShapeEnum.TopAbs_SHAPE;

    interface EdgeBucketItem {
      edge: TopoDS_Shape;
      faceIndices: Set<number>;
      maxWireOcc: number;
      firstFaceIdx: number;
    }

    const buckets = new Map<number, EdgeBucketItem[]>();
    const allItems: EdgeBucketItem[] = [];

    const fExp = scope.track(new oc.TopExp_Explorer_2(shape, faceEnum, shapeEnum));
    const uniqueFaces: TopoDS_Shape[] = [];
    while (fExp.More()) {
      const f = scope.track(fExp.Current());
      if (!uniqueFaces.some((uf) => uf.IsSame?.(f))) {
        const faceIdx = uniqueFaces.length;
        uniqueFaces.push(f);
        const wExp = scope.track(new oc.TopExp_Explorer_2(f, wireEnum, shapeEnum));
        while (wExp.More()) {
          const w = scope.track(wExp.Current());
          const wireEdgeOcc: Array<{ item: EdgeBucketItem; occ: number }> = [];
          const eExp = scope.track(new oc.TopExp_Explorer_2(w, edgeEnum, shapeEnum));
          while (eExp.More()) {
            const e = scope.track(eExp.Current());
            const hash =
              typeof (e as unknown as { HashCode?: (m: number) => number }).HashCode === 'function'
                ? (e as unknown as { HashCode: (m: number) => number }).HashCode(2147483647)
                : 0;
            let list = buckets.get(hash);
            if (!list) {
              list = [];
              buckets.set(hash, list);
            }
            let item = list.find((it) => it.edge.IsSame?.(e));
            if (!item) {
              item = {
                edge: e,
                faceIndices: new Set<number>([faceIdx]),
                maxWireOcc: 1,
                firstFaceIdx: faceIdx,
              };
              list.push(item);
              allItems.push(item);
            } else {
              item.faceIndices.add(faceIdx);
            }
            const we = wireEdgeOcc.find((x) => x.item === item);
            if (we) {
              we.occ += 1;
            } else {
              wireEdgeOcc.push({ item, occ: 1 });
            }
            eExp.Next();
          }
          for (const we of wireEdgeOcc) {
            if (we.occ > we.item.maxWireOcc) {
              we.item.maxWireOcc = we.occ;
            }
          }
          wExp.Next();
        }
      }
      fExp.Next();
    }

    let totalInc1 = 0;
    let benignCount = 0;
    let realFreeCount = 0;
    const realFreeDetails: Inc1FreeEdgeDetail[] = [];

    for (const item of allItems) {
      if (item.faceIndices.size !== 1) continue;
      totalInc1 += 1;
      const topoEdge = scope.track(oc.TopoDS.Edge_1(item.edge));
      const orient = getTopoOrientValue(item.edge);
      const degenerated =
        typeof oc.BRep_Tool?.Degenerated === 'function'
          ? Boolean(oc.BRep_Tool.Degenerated(topoEdge))
          : false;
      const isInternal = orient === internalVal;
      const isSeam = item.maxWireOcc >= 2;
      if (degenerated || isInternal || isSeam) {
        benignCount += 1;
      } else {
        realFreeCount += 1;
        if (realFreeDetails.length < 20) {
          let len: number | undefined;
          try {
            if (typeof oc.BRepGProp?.LinearProperties === 'function') {
              const lgp = scope.track(new oc.GProp_GProps_1());
              oc.BRepGProp.LinearProperties(topoEdge, lgp, false, false);
              len = Number(lgp.Mass().toFixed(4));
            }
          } catch {
            len = undefined;
          }
          realFreeDetails.push({
            faceIdx: item.firstFaceIdx,
            orient,
            degenerated,
            maxWireOcc: item.maxWireOcc,
            len,
          });
        }
      }
    }

    return { totalInc1, benignCount, realFreeCount, realFreeDetails };
  } finally {
    scope.dispose();
  }
}

export interface ClosedHollowValidationOptions {
  outerVol: number;
  cavityVol: number;
  shellVol: number;
  expectedShellCount?: number;
  volRelTol?: number;
}

export interface ClosedHollowValidationResult {
  ok: boolean;
  reasons: string[];
}

/**
 * 純函式：嚴格驗證閉合空心實體之拓撲診斷、良性 inc1Free 稽核與體積一致性。
 */
export function validateClosedHollowDiagnostics(
  diag: ShapeTopologyDiagnostics,
  edgeAudit: Inc1FreeEdgeAudit | null,
  opts: ClosedHollowValidationOptions
): ClosedHollowValidationResult {
  const reasons: string[] = [];
  const volRelTol = opts.volRelTol ?? 0.005;

  if (!diag.isValid) reasons.push('isValid=false');
  if (diag.totalIssueCount !== 0) reasons.push(`totalIssueCount=${diag.totalIssueCount}`);
  if (diag.solidCount !== 1) reasons.push(`solidCount=${diag.solidCount}`);
  if (diag.shellCount < 1) {
    reasons.push(`shellCount=${diag.shellCount}`);
  } else if (opts.expectedShellCount !== undefined && diag.shellCount !== opts.expectedShellCount) {
    reasons.push(`shellCount=${diag.shellCount} (expected ${opts.expectedShellCount})`);
  }
  if (diag.islandCount !== diag.shellCount) {
    reasons.push(`islandCount=${diag.islandCount} !== shellCount=${diag.shellCount}`);
  }
  const closedLoops = diag.freeBounds?.closedLoopCount ?? 0;
  const openLoops = diag.freeBounds?.openLoopCount ?? 0;
  if (closedLoops !== 0) reasons.push(`closedLoopCount=${closedLoops}`);
  if (openLoops !== 0) reasons.push(`openLoopCount=${openLoops}`);

  if (diag.edgeIncidence.inc1Free > 0) {
    if (!edgeAudit) {
      reasons.push(`inc1Free=${diag.edgeIncidence.inc1Free} without edgeAudit`);
    } else if (edgeAudit.realFreeCount > 0) {
      reasons.push(`realFreeCount=${edgeAudit.realFreeCount}`);
    }
  }

  if (opts.shellVol <= 1e-6 || (opts.outerVol > 1e-6 && opts.shellVol >= opts.outerVol)) {
    reasons.push(`shellVol=${opts.shellVol.toFixed(2)} out of (0, ${opts.outerVol.toFixed(2)})`);
  } else {
    const expectedVol = opts.outerVol - opts.cavityVol;
    const relErr = Math.abs(opts.shellVol - expectedVol) / Math.max(opts.outerVol, 1);
    if (relErr > volRelTol) {
      reasons.push(`volumeDrift=${(relErr * 100).toFixed(3)}% > ${(volRelTol * 100).toFixed(3)}%`);
    }
  }

  return { ok: reasons.length === 0, reasons };
}

export interface AnalyticSurfaceSignature {
  kind: 'PLANE' | 'CYLINDER' | 'TORUS' | 'CONE' | 'SPHERE' | 'OTHER';
  loc: [number, number, number];
  dir: [number, number, number];
  r1: number;
  r2: number;
}

export function readAnalyticSurfaceSignature(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): AnalyticSurfaceSignature {
  const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
  const st = surf.GetType().value;
  const planeVal = getPlaneEnumValue(oc);
  const cylVal = oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder?.value;
  const torVal = oc.GeomAbs_SurfaceType?.GeomAbs_Torus?.value;
  const coneVal = oc.GeomAbs_SurfaceType?.GeomAbs_Cone?.value;
  const sphVal = oc.GeomAbs_SurfaceType?.GeomAbs_Sphere?.value;

  if (st === planeVal) {
    const pln = scope.track(surf.Plane());
    const ax = scope.track(pln.Axis());
    const loc = scope.track(ax.Location());
    const dir = scope.track(ax.Direction());
    return {
      kind: 'PLANE',
      loc: [loc.X(), loc.Y(), loc.Z()],
      dir: [dir.X(), dir.Y(), dir.Z()],
      r1: 0,
      r2: 0,
    };
  }
  if (cylVal !== undefined && st === cylVal && surf.Cylinder) {
    const cyl = scope.track(surf.Cylinder());
    const ax = scope.track(cyl.Axis());
    const loc = scope.track(ax.Location());
    const dir = scope.track(ax.Direction());
    return {
      kind: 'CYLINDER',
      loc: [loc.X(), loc.Y(), loc.Z()],
      dir: [dir.X(), dir.Y(), dir.Z()],
      r1: cyl.Radius(),
      r2: 0,
    };
  }
  if (torVal !== undefined && st === torVal && surf.Torus) {
    const tor = scope.track(surf.Torus());
    const ax = scope.track(tor.Axis());
    const loc = scope.track(ax.Location());
    const dir = scope.track(ax.Direction());
    return {
      kind: 'TORUS',
      loc: [loc.X(), loc.Y(), loc.Z()],
      dir: [dir.X(), dir.Y(), dir.Z()],
      r1: tor.MajorRadius(),
      r2: tor.MinorRadius(),
    };
  }
  if (coneVal !== undefined && st === coneVal && surf.Cone) {
    const cone = scope.track(surf.Cone());
    const ax = scope.track(cone.Axis());
    const apex = scope.track(cone.Apex());
    const dir = scope.track(ax.Direction());
    return {
      kind: 'CONE',
      loc: [apex.X(), apex.Y(), apex.Z()],
      dir: [dir.X(), dir.Y(), dir.Z()],
      r1: cone.SemiAngle(),
      r2: 0,
    };
  }
  if (sphVal !== undefined && st === sphVal && surf.Sphere) {
    const sph = scope.track(surf.Sphere());
    const loc = scope.track(sph.Location());
    return {
      kind: 'SPHERE',
      loc: [loc.X(), loc.Y(), loc.Z()],
      dir: [0, 0, 1],
      r1: sph.Radius(),
      r2: 0,
    };
  }
  return { kind: 'OTHER', loc: [0, 0, 0], dir: [0, 0, 0], r1: 0, r2: 0 };
}

export function pointToLineDistance(
  p: [number, number, number],
  linePt: [number, number, number],
  lineDir: [number, number, number]
): number {
  const vx = p[0] - linePt[0];
  const vy = p[1] - linePt[1];
  const vz = p[2] - linePt[2];
  const cx = vy * lineDir[2] - vz * lineDir[1];
  const cy = vz * lineDir[0] - vx * lineDir[2];
  const cz = vx * lineDir[1] - vy * lineDir[0];
  return Math.hypot(cx, cy, cz);
}

export function areAnalyticSurfacesCoincident(
  a: AnalyticSurfaceSignature,
  b: AnalyticSurfaceSignature,
  posTol = 1e-3,
  radiusTol = 1e-3,
  dotTol = 0.9999
): boolean {
  if (a.kind !== b.kind || a.kind === 'OTHER') return false;

  if (a.kind === 'SPHERE') {
    const centerDist = Math.hypot(a.loc[0] - b.loc[0], a.loc[1] - b.loc[1], a.loc[2] - b.loc[2]);
    return centerDist < posTol && Math.abs(a.r1 - b.r1) < radiusTol;
  }

  const dot = Math.abs(a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1] + a.dir[2] * b.dir[2]);
  if (dot < dotTol) return false;

  if (a.kind === 'PLANE') {
    const d = Math.abs(
      (a.loc[0] - b.loc[0]) * a.dir[0] +
        (a.loc[1] - b.loc[1]) * a.dir[1] +
        (a.loc[2] - b.loc[2]) * a.dir[2]
    );
    return d < posTol;
  }
  if (a.kind === 'CYLINDER') {
    return (
      Math.abs(a.r1 - b.r1) < radiusTol &&
      pointToLineDistance(a.loc, b.loc, b.dir) < posTol
    );
  }
  if (a.kind === 'TORUS') {
    const centerDist = Math.hypot(a.loc[0] - b.loc[0], a.loc[1] - b.loc[1], a.loc[2] - b.loc[2]);
    return (
      centerDist < posTol &&
      Math.abs(a.r1 - b.r1) < radiusTol &&
      Math.abs(a.r2 - b.r2) < radiusTol
    );
  }
  if (a.kind === 'CONE') {
    const apexDist = Math.hypot(a.loc[0] - b.loc[0], a.loc[1] - b.loc[1], a.loc[2] - b.loc[2]);
    return apexDist < posTol && Math.abs(a.r1 - b.r1) < Math.max(1e-4, radiusTol * 0.25);
  }
  return false;
}

function getOrientationValue(face: TopoDS_Face): number {
  const oriRaw = face.Orientation_1?.() as unknown;
  if (typeof oriRaw === 'number') return oriRaw;
  if (typeof oriRaw === 'object' && oriRaw !== null && 'value' in oriRaw) {
    return (oriRaw as { value: number }).value;
  }
  return 0;
}

function getReversedOrientationValue(oc: OpenCascadeInstance): number {
  const revRaw = oc.TopAbs_Orientation?.TopAbs_REVERSED as unknown;
  if (typeof revRaw === 'number') return revRaw;
  if (typeof revRaw === 'object' && revRaw !== null && 'value' in revRaw) {
    return (revRaw as { value: number }).value;
  }
  return 1;
}

function computePlanarOutwardNormal(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  planeDir: [number, number, number],
  solidVolSign: number,
  scope: OCCTScope
): [number, number, number] {
  const revVal = getReversedOrientationValue(oc);
  const oriVal = getOrientationValue(face);
  const oriSign = (oriVal === revVal ? -1 : 1) * solidVolSign;
  let outNx = planeDir[0] * oriSign;
  let outNy = planeDir[1] * oriSign;
  let outNz = planeDir[2] * oriSign;

  if (
    typeof oc.BRepGProp_Face_2 === 'function' &&
    typeof oc.gp_Pnt_1 === 'function' &&
    typeof oc.gp_Vec_1 === 'function'
  ) {
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const uMin = typeof surf.FirstUParameter === 'function' ? surf.FirstUParameter() : 0;
    const uMax = typeof surf.LastUParameter === 'function' ? surf.LastUParameter() : 0;
    const vMin = typeof surf.FirstVParameter === 'function' ? surf.FirstVParameter() : 0;
    const vMax = typeof surf.LastVParameter === 'function' ? surf.LastVParameter() : 0;
    const uMid = 0.5 * (uMin + uMax);
    const vMid = 0.5 * (vMin + vMax);
    if (Number.isFinite(uMid) && Number.isFinite(vMid)) {
      const bf = scope.track(new oc.BRepGProp_Face_2(face, false));
      const pt = scope.track(new oc.gp_Pnt_1());
      const vn = scope.track(new oc.gp_Vec_1());
      bf.Normal(uMid, vMid, pt, vn);
      const vLen = Math.hypot(vn.X(), vn.Y(), vn.Z());
      if (vLen > 1e-9) {
        outNx = (vn.X() / vLen) * solidVolSign;
        outNy = (vn.Y() / vLen) * solidVolSign;
        outNz = (vn.Z() / vLen) * solidVolSign;
      }
    }
  }
  const len = Math.hypot(outNx, outNy, outNz);
  if (len > 1e-9) {
    return [outNx / len, outNy / len, outNz / len];
  }
  return [planeDir[0], planeDir[1], planeDir[2]];
}

interface FaceMetricsWithSig {
  info: FaceTopologyInfo;
  sig: AnalyticSurfaceSignature;
}

function buildPlaneBasis(normal: [number, number, number]): {
  u: [number, number, number];
  v: [number, number, number];
} {
  const ref: [number, number, number] =
    Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const ux = normal[1] * ref[2] - normal[2] * ref[1];
  const uy = normal[2] * ref[0] - normal[0] * ref[2];
  const uz = normal[0] * ref[1] - normal[1] * ref[0];
  const uLen = Math.hypot(ux, uy, uz) || 1;
  const u: [number, number, number] = [ux / uLen, uy / uLen, uz / uLen];
  const vx = normal[1] * u[2] - normal[2] * u[1];
  const vy = normal[2] * u[0] - normal[0] * u[2];
  const vz = normal[0] * u[1] - normal[1] * u[0];
  const vLen = Math.hypot(vx, vy, vz) || 1;
  const v: [number, number, number] = [vx / vLen, vy / vLen, vz / vLen];
  return { u, v };
}

interface PlanarProjectionBounds {
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
}

function projectPointsToBasis(
  pts: ReadonlyArray<[number, number, number]>,
  centroid: [number, number, number],
  u: [number, number, number],
  v: [number, number, number]
): PlanarProjectionBounds {
  if (pts.length === 0) {
    const cu = centroid[0] * u[0] + centroid[1] * u[1] + centroid[2] * u[2];
    const cv = centroid[0] * v[0] + centroid[1] * v[1] + centroid[2] * v[2];
    return { minU: cu, maxU: cu, minV: cv, maxV: cv };
  }
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of pts) {
    const pu = p[0] * u[0] + p[1] * u[1] + p[2] * u[2];
    const pv = p[0] * v[0] + p[1] * v[1] + p[2] * v[2];
    if (pu < minU) minU = pu;
    if (pu > maxU) maxU = pu;
    if (pv < minV) minV = pv;
    if (pv > maxV) maxV = pv;
  }
  return { minU, maxU, minV, maxV };
}

function doPlanarBoundsOverlap(
  a: PlanarProjectionBounds,
  b: PlanarProjectionBounds,
  minOverlap = 0.05
): boolean {
  const overlapU = Math.min(a.maxU, b.maxU) - Math.max(a.minU, b.minU);
  const overlapV = Math.min(a.maxV, b.maxV) - Math.max(a.minV, b.minV);
  return overlapU > minOverlap && overlapV > minOverlap;
}

function readFaceVertexPoints(
  oc: OpenCascadeInstance,
  info: FaceTopologyInfo,
  scope: OCCTScope
): Array<[number, number, number]> {
  const pts: Array<[number, number, number]> = [];
  if (typeof oc.BRep_Tool?.Pnt !== 'function') {
    return pts;
  }
  for (const v of info.verts) {
    const gp = scope.track(oc.BRep_Tool.Pnt(v));
    pts.push([gp.X(), gp.Y(), gp.Z()]);
  }
  return pts;
}

export interface DefeatureVerificationResult {
  ok: boolean;
  reasons: string[];
  originalVolume: number;
  defeaturedVolume: number;
  originalSolidCount: number;
  defeaturedSolidCount: number;
  remainingTargetFaces: number;
  missingProtectedFaces: number;
  effectiveProtectedFaces: number;
}

/**
 * 閘門 A — Defeature 中間體驗證：
 * 1. 確認目標面確實被移除（防靜默回傳原形），且實體有效、實體數一致。
 * 2. 確認未列入移除清單且不與目標面共邊之保護面（開口面、非目標孔壁／凸台等）未遭破壞或漂移。
 */
export function verifyDefeaturedIntermediateSolid(
  oc: OpenCascadeInstance,
  originalSolid: TopoDS_Shape,
  defeaturedSolid: TopoDS_Shape,
  removedTargetFaces: TopoDS_Face[],
  protectedFaces: TopoDS_Face[],
  scope: OCCTScope
): DefeatureVerificationResult {
  const reasons: string[] = [];

  if (!originalSolid || originalSolid.IsNull()) {
    return {
      ok: false,
      reasons: ['originalSolid is null or undefined'],
      originalVolume: 0,
      defeaturedVolume: 0,
      originalSolidCount: 0,
      defeaturedSolidCount: 0,
      remainingTargetFaces: removedTargetFaces.length,
      missingProtectedFaces: 0,
      effectiveProtectedFaces: 0,
    };
  }

  if (!defeaturedSolid || defeaturedSolid.IsNull()) {
    return {
      ok: false,
      reasons: ['defeaturedSolid is null or undefined'],
      originalVolume: computeShapeVolume(oc, originalSolid, scope),
      defeaturedVolume: 0,
      originalSolidCount: countUniqueSolids(oc, originalSolid, scope),
      defeaturedSolidCount: 0,
      remainingTargetFaces: removedTargetFaces.length,
      missingProtectedFaces: 0,
      effectiveProtectedFaces: 0,
    };
  }

  const origSolidCount = countUniqueSolids(oc, originalSolid, scope);
  const defSolidCount = countUniqueSolids(oc, defeaturedSolid, scope);
  const origVol = computeShapeVolume(oc, originalSolid, scope);
  const defVol = computeShapeVolume(oc, defeaturedSolid, scope);

  if (!isShapeValid(oc, defeaturedSolid, scope)) {
    reasons.push('defeaturedSolid failed BRepCheck_Analyzer validity');
  }
  if (origSolidCount < 1) {
    reasons.push(`originalSolidCount=${origSolidCount} < 1`);
  } else if (defSolidCount !== origSolidCount) {
    reasons.push(`solidCount changed (${origSolidCount} -> ${defSolidCount})`);
  }
  if (!Number.isFinite(defVol) || Math.abs(defVol) <= 1e-6) {
    reasons.push(`defeaturedVolume invalid (${defVol})`);
  }
  if (removedTargetFaces.length === 0) {
    reasons.push('removedTargetFaces is empty');
  }

  const origFacesRaw = collectFacesWithTopology(oc, originalSolid, scope);
  const defFacesRaw = collectFacesWithTopology(oc, defeaturedSolid, scope);
  const origFaces: FaceMetricsWithSig[] = origFacesRaw.map((info) => ({
    info,
    sig: readAnalyticSurfaceSignature(oc, info.face, scope),
  }));
  const defFaces: FaceMetricsWithSig[] = defFacesRaw.map((info) => ({
    info,
    sig: readAnalyticSurfaceSignature(oc, info.face, scope),
  }));

  const matchesUnchangedFace = (
    src: FaceMetricsWithSig,
    cand: FaceMetricsWithSig,
    posTol = 0.05,
    radiusTol = 0.02,
    areaRelTol = 0.02
  ): boolean => {
    if (src.sig.kind !== cand.sig.kind) return false;
    if (src.sig.kind !== 'OTHER') {
      if (!areAnalyticSurfacesCoincident(src.sig, cand.sig, posTol, radiusTol, 0.999)) {
        return false;
      }
    }
    const cDist = Math.hypot(
      cand.info.centroid[0] - src.info.centroid[0],
      cand.info.centroid[1] - src.info.centroid[1],
      cand.info.centroid[2] - src.info.centroid[2]
    );
    if (cDist > posTol) return false;
    const areaTol = Math.max(0.05, src.info.area * areaRelTol);
    return Math.abs(cand.info.area - src.info.area) <= areaTol;
  };

  // 1a. 確認目標面確實被移除，防止靜默回傳原實體
  if (removedTargetFaces.length > 0 && defeaturedSolid.IsSame?.(originalSolid)) {
    reasons.push('defeaturedSolid is TopoDS::IsSame with originalSolid');
  }

  const uniqueTargetFaces: TopoDS_Face[] = [];
  for (const tf of removedTargetFaces) {
    if (!uniqueTargetFaces.some((u) => u.IsSame?.(tf))) {
      uniqueTargetFaces.push(tf);
    }
  }

  const targetMetrics: FaceMetricsWithSig[] = uniqueTargetFaces.map((tf) => {
    const existing = origFaces.find((of) => of.info.face.IsSame?.(tf));
    if (existing) return existing;
    const { area, centroid } = computeFaceAreaAndCentroid(oc, tf, scope);
    return {
      info: { face: tf, edges: [], verts: [], area, centroid },
      sig: readAnalyticSurfaceSignature(oc, tf, scope),
    };
  });

  let remainingTargetFaces = 0;
  for (const tm of targetMetrics) {
    if (defFaces.some((df) => matchesUnchangedFace(tm, df, 0.05, 0.02, 0.02))) {
      remainingTargetFaces += 1;
    }
  }

  if (targetMetrics.length > 0 && remainingTargetFaces === targetMetrics.length) {
    reasons.push(
      `all removedTargetFaces (${remainingTargetFaces}/${targetMetrics.length}) remain unchanged on defeaturedSolid`
    );
  }
  const volDiff = Math.abs(defVol - origVol);
  if (
    targetMetrics.length > 0 &&
    volDiff <= Math.max(1e-4, Math.abs(origVol) * 1e-7) &&
    defFaces.length === origFaces.length &&
    remainingTargetFaces > 0
  ) {
    reasons.push(
      `defeaturedSolid appears geometrically unchanged (volDiff=${volDiff.toFixed(6)}, faceCount=${defFaces.length})`
    );
  }

  // 1b. 收集與移除目標面共邊之拓撲邊線，排除目標面與其共邊鄰面後逐一核對保護面
  const targetEdges: TopoDS_Edge[] = [];
  for (const tm of targetMetrics) {
    for (const e of tm.info.edges) {
      if (!targetEdges.some((te) => te.IsSame?.(e))) {
        targetEdges.push(e);
      }
    }
  }

  const uniqueEffectiveProtected: FaceMetricsWithSig[] = [];
  for (const pf of protectedFaces) {
    if (uniqueTargetFaces.some((tf) => tf.IsSame?.(pf))) continue;
    if (uniqueEffectiveProtected.some((ep) => ep.info.face.IsSame?.(pf))) continue;
    const origEntry = origFaces.find((of) => of.info.face.IsSame?.(pf));
    const entry: FaceMetricsWithSig = origEntry ?? {
      info: {
        face: pf,
        edges: [],
        verts: [],
        ...computeFaceAreaAndCentroid(oc, pf, scope),
      },
      sig: readAnalyticSurfaceSignature(oc, pf, scope),
    };
    const sharesEdgeWithTarget =
      entry.info.edges.length > 0 &&
      targetEdges.length > 0 &&
      entry.info.edges.some((pe) => targetEdges.some((te) => te.IsSame?.(pe)));
    if (sharesEdgeWithTarget) continue;
    uniqueEffectiveProtected.push(entry);
  }

  let missingProtectedFaces = 0;
  for (const pm of uniqueEffectiveProtected) {
    const directMatch = defFaces.some((df) => matchesUnchangedFace(pm, df, 0.05, 0.02, 0.02));
    if (directMatch) continue;

    // 若單一解析曲面（如 360° 圓柱孔壁）於 Defeature 重建後被分割或合併為同解析曲面群組，
    // 改以「同解析曲面群組總面積與面積加權質心」核對，仍嚴格攔截消失、半徑偏移或截短。
    if (pm.sig.kind !== 'OTHER') {
      const origGroup = origFaces.filter((of) =>
        areAnalyticSurfacesCoincident(pm.sig, of.sig, 0.05, 0.02, 0.999)
      );
      const defGroup = defFaces.filter((df) =>
        areAnalyticSurfacesCoincident(pm.sig, df.sig, 0.05, 0.02, 0.999)
      );
      if (defGroup.length > 0 && origGroup.length > 0) {
        const origAreaSum = origGroup.reduce((acc, g) => acc + g.info.area, 0);
        const defAreaSum = defGroup.reduce((acc, g) => acc + g.info.area, 0);
        const areaTol = Math.max(0.05, origAreaSum * 0.02);
        if (Math.abs(defAreaSum - origAreaSum) <= areaTol && origAreaSum > 1e-6 && defAreaSum > 1e-6) {
          const origCw: [number, number, number] = [0, 0, 0];
          const defCw: [number, number, number] = [0, 0, 0];
          for (const g of origGroup) {
            origCw[0] += g.info.centroid[0] * g.info.area;
            origCw[1] += g.info.centroid[1] * g.info.area;
            origCw[2] += g.info.centroid[2] * g.info.area;
          }
          for (const g of defGroup) {
            defCw[0] += g.info.centroid[0] * g.info.area;
            defCw[1] += g.info.centroid[1] * g.info.area;
            defCw[2] += g.info.centroid[2] * g.info.area;
          }
          const groupCentroidDist = Math.hypot(
            defCw[0] / defAreaSum - origCw[0] / origAreaSum,
            defCw[1] / defAreaSum - origCw[1] / origAreaSum,
            defCw[2] / defAreaSum - origCw[2] / origAreaSum
          );
          if (groupCentroidDist <= 0.05) {
            continue;
          }
        }
      }
    }

    missingProtectedFaces += 1;
    if (reasons.length < 8) {
      reasons.push(
        `protected ${pm.sig.kind} face missing or drifted (centroid=[${pm.info.centroid
          .map((v) => v.toFixed(2))
          .join(',')}], area=${pm.info.area.toFixed(2)}, r1=${pm.sig.r1.toFixed(3)})`
      );
    }
  }

  return {
    ok: reasons.length === 0,
    reasons,
    originalVolume: origVol,
    defeaturedVolume: defVol,
    originalSolidCount: origSolidCount,
    defeaturedSolidCount: defSolidCount,
    remainingTargetFaces,
    missingProtectedFaces,
    effectiveProtectedFaces: uniqueEffectiveProtected.length,
  };
}

export interface FallbackShellWallMeasurement {
  targetThickness: number;
  measuredDistance: number;
  errorMm: number;
  isOverride: boolean;
}

export interface FallbackShellVerificationResult {
  ok: boolean;
  reasons: string[];
  originalVolume: number;
  resultVolume: number;
  measuredWallChecks: FallbackShellWallMeasurement[];
  maxWallErrorMm: number;
}

interface PlanarFaceRecord {
  info: FaceTopologyInfo;
  sig: AnalyticSurfaceSignature;
  outwardNormal: [number, number, number];
  verts: Array<[number, number, number]>;
}

/**
 * 閘門 B — 替代路徑最終薄殼驗證：
 * 1. 實體有效性、單一實體、淨體積有限且方向正確、外包圍盒未異常縮水或爆炸。
 * 2. 原開口面對應區域不可被重新封死（含平面法向/質心/面積與曲面開口檢查）。
 * 3. 平直區域指定壁厚驗證（預設嚴守誤差 ≤ 0.05 mm，支援 faceThicknessOverrides）。
 */
export function verifyFallbackShellGeometry(
  oc: OpenCascadeInstance,
  originalSolid: TopoDS_Shape,
  resultShell: TopoDS_Shape,
  openingFaces: TopoDS_Face[],
  expectedThickness: number,
  faceThicknessOverrides: ThickSolidFaceOverride[] | undefined,
  scope: OCCTScope,
  options?: {
    isOutward?: boolean;
    resolvedOverrides?: Array<{ thickness: number; faces: TopoDS_Face[] }>;
    planeThicknessTolMm?: number;
  }
): FallbackShellVerificationResult {
  const reasons: string[] = [];
  const measuredWallChecks: FallbackShellWallMeasurement[] = [];
  let maxWallErrorMm = 0;

  if (!originalSolid || originalSolid.IsNull()) {
    return {
      ok: false,
      reasons: ['originalSolid is null or undefined'],
      originalVolume: 0,
      resultVolume: 0,
      measuredWallChecks,
      maxWallErrorMm,
    };
  }
  if (!resultShell || resultShell.IsNull()) {
    return {
      ok: false,
      reasons: ['resultShell is null or undefined'],
      originalVolume: computeShapeVolume(oc, originalSolid, scope),
      resultVolume: 0,
      measuredWallChecks,
      maxWallErrorMm,
    };
  }

  const absThickness = Math.abs(expectedThickness);
  const isOutward = options?.isOutward ?? expectedThickness > 0;
  const planeThicknessTol = options?.planeThicknessTolMm ?? 0.05;

  if (!Number.isFinite(absThickness) || absThickness <= 1e-6) {
    reasons.push(`invalid expectedThickness=${expectedThickness}`);
  }

  // 2a. 實體有效性、體積與外包圍盒檢查
  if (countUniqueSolids(oc, resultShell, scope) !== 1) {
    reasons.push(`resultShell solidCount=${countUniqueSolids(oc, resultShell, scope)} !== 1`);
  }
  if (!isShapeValid(oc, resultShell, scope)) {
    reasons.push('resultShell failed BRepCheck_Analyzer validity');
  }

  const origVol = computeShapeVolume(oc, originalSolid, scope);
  const resVol = computeShapeVolume(oc, resultShell, scope);

  if (!Number.isFinite(origVol) || origVol <= 1e-6) {
    reasons.push(`originalVolume invalid (${origVol})`);
  }
  if (!Number.isFinite(resVol) || resVol <= 1e-6) {
    reasons.push(`resultVolume invalid or non-positive (${resVol})`);
  } else if (Number.isFinite(origVol) && origVol > 1e-6) {
    if (!isOutward && resVol >= origVol) {
      reasons.push(`inward shell volume (${resVol.toFixed(2)}) >= original (${origVol.toFixed(2)})`);
    } else if (isOutward && resVol <= origVol) {
      reasons.push(`outward shell volume (${resVol.toFixed(2)}) <= original (${origVol.toFixed(2)})`);
    }
  }

  const origBox = computeShapeBBox(oc, originalSolid, scope);
  const resBox = computeShapeBBox(oc, resultShell, scope);
  if (!origBox || !resBox) {
    reasons.push('bounding box unavailable or void');
  } else if (!isOutward) {
    for (let k = 0; k < 3; k++) {
      const tol = Math.min(1.0, Math.max(0.25, absThickness * 0.25, origBox.spans[k] * 0.005));
      if (resBox.min[k] > origBox.min[k] + tol || resBox.max[k] < origBox.max[k] - tol) {
        reasons.push(
          `inward bbox shrunk on axis ${k} (orig=[${origBox.min[k].toFixed(2)}, ${origBox.max[k].toFixed(
            2
          )}], res=[${resBox.min[k].toFixed(2)}, ${resBox.max[k].toFixed(2)}], tol=${tol.toFixed(2)})`
        );
      }
      if (resBox.min[k] < origBox.min[k] - tol || resBox.max[k] > origBox.max[k] + tol) {
        reasons.push(
          `inward bbox expanded on axis ${k} (orig=[${origBox.min[k].toFixed(2)}, ${origBox.max[k].toFixed(
            2
          )}], res=[${resBox.min[k].toFixed(2)}, ${resBox.max[k].toFixed(2)}], tol=${tol.toFixed(2)})`
        );
      }
    }
  } else {
    const origSum = origBox.spans[0] + origBox.spans[1] + origBox.spans[2];
    const resSum = resBox.spans[0] + resBox.spans[1] + resBox.spans[2];
    if (resSum <= origSum + absThickness * 0.25) {
      reasons.push(
        `outward bbox did not expand sufficiently (origSum=${origSum.toFixed(2)}, resSum=${resSum.toFixed(2)})`
      );
    }
    const explodeTol = Math.max(0.5, absThickness * 0.5);
    for (let k = 0; k < 3; k++) {
      if (resBox.min[k] > origBox.min[k] + 0.1 || resBox.max[k] < origBox.max[k] - 0.1) {
        reasons.push(
          `outward bbox shrunk on axis ${k} (orig=[${origBox.min[k].toFixed(2)}, ${origBox.max[k].toFixed(
            2
          )}], res=[${resBox.min[k].toFixed(2)}, ${resBox.max[k].toFixed(2)}])`
        );
      }
      if (resBox.spans[k] > origBox.spans[k] + 2 * absThickness + explodeTol) {
        reasons.push(
          `outward bbox exploded on axis ${k} (origSpan=${origBox.spans[k].toFixed(
            2
          )}, resSpan=${resBox.spans[k].toFixed(2)})`
        );
      }
    }
  }

  // 預先彙整原實體與結果薄殼所有面簽章與平面外法向（純解析，零 BRepExtrema）
  const origVolSign = origVol < 0 ? -1 : 1;
  const resVolSign = resVol < 0 ? -1 : 1;
  const origFacesRaw = collectFacesWithTopology(oc, originalSolid, scope);
  const resFacesRaw = collectFacesWithTopology(oc, resultShell, scope);

  const origFaceMetrics: FaceMetricsWithSig[] = origFacesRaw.map((info) => ({
    info,
    sig: readAnalyticSurfaceSignature(oc, info.face, scope),
  }));
  const resFaceMetrics: FaceMetricsWithSig[] = resFacesRaw.map((info) => ({
    info,
    sig: readAnalyticSurfaceSignature(oc, info.face, scope),
  }));

  const openingFaceMetrics = openingFaces.map((face) => ({
    face,
    sig: readAnalyticSurfaceSignature(oc, face, scope),
    ...computeFaceAreaAndCentroid(oc, face, scope),
  }));

  // 2b. 開口位置驗證：原開口面不可被重新封死
  for (const oMeta of openingFaceMetrics) {
    const oSig = oMeta.sig;
    for (const rf of resFaceMetrics) {
      if (rf.sig.kind !== oSig.kind) continue;
      const cDist = Math.hypot(
        rf.info.centroid[0] - oMeta.centroid[0],
        rf.info.centroid[1] - oMeta.centroid[1],
        rf.info.centroid[2] - oMeta.centroid[2]
      );
      if (cDist >= 0.25) continue;

      if (oSig.kind === 'PLANE') {
        const dot = Math.abs(
          rf.sig.dir[0] * oSig.dir[0] +
            rf.sig.dir[1] * oSig.dir[1] +
            rf.sig.dir[2] * oSig.dir[2]
        );
        if (dot < 0.999) continue;
        const planeDist = Math.abs(
          (rf.info.centroid[0] - oMeta.centroid[0]) * oSig.dir[0] +
            (rf.info.centroid[1] - oMeta.centroid[1]) * oSig.dir[1] +
            (rf.info.centroid[2] - oMeta.centroid[2]) * oSig.dir[2]
        );
        if (planeDist <= 0.1 && rf.info.area >= oMeta.area * 0.9) {
          reasons.push(
            `planar opening face resealed (centroid=[${oMeta.centroid
              .map((v) => v.toFixed(2))
              .join(',')}], resArea=${rf.info.area.toFixed(2)}, origArea=${oMeta.area.toFixed(2)})`
          );
          break;
        }
      } else if (oSig.kind !== 'OTHER') {
        if (
          areAnalyticSurfacesCoincident(oSig, rf.sig, 0.05, 0.02, 0.999) &&
          rf.info.area >= oMeta.area * 0.9
        ) {
          reasons.push(
            `${oSig.kind} opening face resealed (centroid=[${oMeta.centroid
              .map((v) => v.toFixed(2))
              .join(',')}], resArea=${rf.info.area.toFixed(2)}, origArea=${oMeta.area.toFixed(2)})`
          );
          break;
        }
      } else if (Math.abs(rf.info.area - oMeta.area) <= Math.max(0.05, oMeta.area * 0.1)) {
        reasons.push(
          `opening face resealed (centroid=[${oMeta.centroid
            .map((v) => v.toFixed(2))
            .join(',')}], resArea=${rf.info.area.toFixed(2)}, origArea=${oMeta.area.toFixed(2)})`
        );
        break;
      }
    }
  }

  // 2c. 平直區域指定壁厚驗證（DF03：誤差 ≤ 0.05 mm）
  if (Number.isFinite(absThickness) && absThickness > 1e-6) {
    const origPlanes: PlanarFaceRecord[] = [];
    for (let i = 0; i < origFaceMetrics.length; i++) {
      const fm = origFaceMetrics[i];
      if (fm.sig.kind !== 'PLANE') continue;
      if (openingFaces.some((of) => of.IsSame?.(fm.info.face))) continue;
      origPlanes.push({
        info: fm.info,
        sig: fm.sig,
        outwardNormal: computePlanarOutwardNormal(oc, fm.info.face, fm.sig.dir, origVolSign, scope),
        verts: readFaceVertexPoints(oc, fm.info, scope),
      });
    }

    const resPlanes: PlanarFaceRecord[] = [];
    for (const fm of resFaceMetrics) {
      if (fm.sig.kind !== 'PLANE') continue;
      resPlanes.push({
        info: fm.info,
        sig: fm.sig,
        outwardNormal: computePlanarOutwardNormal(oc, fm.info.face, fm.sig.dir, resVolSign, scope),
        verts: readFaceVertexPoints(oc, fm.info, scope),
      });
    }

    const resolveTargetThicknessForOrigPlane = (
      op: PlanarFaceRecord,
      origFaceIdx: number
    ): { thickness: number; isOverride: boolean } => {
      if (options?.resolvedOverrides && options.resolvedOverrides.length > 0) {
        for (const ov of options.resolvedOverrides) {
          if (ov.thickness > 0 && ov.faces.some((f) => f.IsSame?.(op.info.face))) {
            return { thickness: Math.abs(ov.thickness), isOverride: true };
          }
        }
      }
      if (faceThicknessOverrides && faceThicknessOverrides.length > 0) {
        for (const ov of faceThicknessOverrides) {
          if (!(ov.thickness > 0) || !ov.faces || ov.faces.length === 0) continue;
          for (const ref of ov.faces) {
            const fp = ref.fingerprint;
            if (!fp) continue;
            if (fp.surfaceType && fp.surfaceType !== 'PLANE') continue;
            const cDist = Math.hypot(
              fp.centroid.x - op.info.centroid[0],
              fp.centroid.y - op.info.centroid[1],
              fp.centroid.z - op.info.centroid[2]
            );
            const nAligned = fp.normalOrDirection
              ? Math.abs(
                  fp.normalOrDirection.x * op.outwardNormal[0] +
                    fp.normalOrDirection.y * op.outwardNormal[1] +
                    fp.normalOrDirection.z * op.outwardNormal[2]
                ) >= 0.999
              : true;
            const areaOk =
              fp.areaOrLength > 0
                ? Math.abs(fp.areaOrLength - op.info.area) <= Math.max(0.1, op.info.area * 0.05)
                : true;
            if ((cDist <= 0.5 && nAligned && areaOk) || (ref.localIndex === origFaceIdx && cDist <= 1.0 && nAligned)) {
              return { thickness: Math.abs(ov.thickness), isOverride: true };
            }
          }
        }
      }
      return { thickness: absThickness, isOverride: false };
    };

    const isCoincidentWithAnyOrigPlane = (rp: PlanarFaceRecord): boolean => {
      const { u, v } = buildPlaneBasis(rp.outwardNormal);
      const rpBounds = projectPointsToBasis(rp.verts, rp.info.centroid, u, v);
      for (const op of origPlanes) {
        const dot =
          rp.outwardNormal[0] * op.outwardNormal[0] +
          rp.outwardNormal[1] * op.outwardNormal[1] +
          rp.outwardNormal[2] * op.outwardNormal[2];
        if (Math.abs(dot) < 0.999) continue;
        const planeDist = Math.abs(
          (rp.info.centroid[0] - op.info.centroid[0]) * op.outwardNormal[0] +
            (rp.info.centroid[1] - op.info.centroid[1]) * op.outwardNormal[1] +
            (rp.info.centroid[2] - op.info.centroid[2]) * op.outwardNormal[2]
        );
        if (planeDist > 0.05) continue;
        const opBounds = projectPointsToBasis(op.verts, op.info.centroid, u, v);
        if (doPlanarBoundsOverlap(rpBounds, opBounds, 0.05)) {
          return true;
        }
      }
      // 也檢查與原開口面共面（避免開口緣面誤判為新內腔壁）
      for (const oMeta of openingFaceMetrics) {
        const oSig = oMeta.sig;
        if (oSig.kind !== 'PLANE') continue;
        const dot = Math.abs(
          rp.outwardNormal[0] * oSig.dir[0] +
            rp.outwardNormal[1] * oSig.dir[1] +
            rp.outwardNormal[2] * oSig.dir[2]
        );
        if (dot < 0.999) continue;
        const planeDist = Math.abs(
          (rp.info.centroid[0] - oSig.loc[0]) * oSig.dir[0] +
            (rp.info.centroid[1] - oSig.loc[1]) * oSig.dir[1] +
            (rp.info.centroid[2] - oSig.loc[2]) * oSig.dir[2]
        );
        if (planeDist <= 0.05) {
          return true;
        }
      }
      return false;
    };

    // 預先篩選出結果薄殼中「新產生的內腔平面（向內抽殼）」或「新產生的外表面平面（向外增厚）」
    const newCavityOrOuterPlanes = resPlanes.filter((rp) => !isCoincidentWithAnyOrigPlane(rp));

    for (const op of origPlanes) {
      if (op.info.area < 0.25) continue;
      const origFaceIdx = origFacesRaw.findIndex((f) => f.face.IsSame?.(op.info.face));
      const { thickness: targetT, isOverride } = resolveTargetThicknessForOrigPlane(op, origFaceIdx);
      const { u, v } = buildPlaneBasis(op.outwardNormal);
      const opBounds = projectPointsToBasis(op.verts, op.info.centroid, u, v);

      // 確認該原平面在結果薄殼中仍保留對應面（向內抽殼：同向貼合原外表面；向外抽殼：反向貼合原面作為內腔面）
      const hasMatchingBaseFace = resPlanes.some((rp) => {
        const dot =
          rp.outwardNormal[0] * op.outwardNormal[0] +
          rp.outwardNormal[1] * op.outwardNormal[1] +
          rp.outwardNormal[2] * op.outwardNormal[2];
        if (!isOutward ? dot < 0.999 : dot > -0.999) return false;
        const planeDist = Math.abs(
          (rp.info.centroid[0] - op.info.centroid[0]) * op.outwardNormal[0] +
            (rp.info.centroid[1] - op.info.centroid[1]) * op.outwardNormal[1] +
            (rp.info.centroid[2] - op.outwardNormal[2]) * op.outwardNormal[2]
        );
        if (planeDist > 0.05) return false;
        const rpBounds = projectPointsToBasis(rp.verts, rp.info.centroid, u, v);
        return doPlanarBoundsOverlap(opBounds, rpBounds, 0.05);
      });
      if (!hasMatchingBaseFace) continue;

      const maxSearchDist = Math.max(targetT * 3, targetT + 5);
      let closestSep = Infinity;
      for (const np of newCavityOrOuterPlanes) {
        if (np.info.area < 0.05) continue;
        // 配對面外法向須與基準面外法向相反（dot < -0.999）
        const dot =
          np.outwardNormal[0] * op.outwardNormal[0] +
          np.outwardNormal[1] * op.outwardNormal[1] +
          np.outwardNormal[2] * op.outwardNormal[2];
        if (!isOutward ? dot > -0.999 : dot < 0.999) continue;

        const sep = isOutward
          ? (np.info.centroid[0] - op.info.centroid[0]) * op.outwardNormal[0] +
            (np.info.centroid[1] - op.info.centroid[1]) * op.outwardNormal[1] +
            (np.info.centroid[2] - op.info.centroid[2]) * op.outwardNormal[2]
          : (op.info.centroid[0] - np.info.centroid[0]) * op.outwardNormal[0] +
            (op.info.centroid[1] - np.info.centroid[1]) * op.outwardNormal[1] +
            (op.info.centroid[2] - np.info.centroid[2]) * op.outwardNormal[2];
        if (sep <= 1e-3 || sep > maxSearchDist) continue;

        const npBounds = projectPointsToBasis(np.verts, np.info.centroid, u, v);
        if (!doPlanarBoundsOverlap(opBounds, npBounds, 0.05)) continue;

        const cu =
          np.info.centroid[0] * u[0] + np.info.centroid[1] * u[1] + np.info.centroid[2] * u[2];
        const cv =
          np.info.centroid[0] * v[0] + np.info.centroid[1] * v[1] + np.info.centroid[2] * v[2];
        const centroidInsideOp =
          cu >= opBounds.minU - 0.05 &&
          cu <= opBounds.maxU + 0.05 &&
          cv >= opBounds.minV - 0.05 &&
          cv <= opBounds.maxV + 0.05;
        if (!centroidInsideOp) continue;

        if (sep < closestSep) {
          closestSep = sep;
        }
      }

      if (Number.isFinite(closestSep)) {
        const errorMm = Math.abs(closestSep - targetT);
        measuredWallChecks.push({
          targetThickness: targetT,
          measuredDistance: closestSep,
          errorMm,
          isOverride,
        });
        if (errorMm > maxWallErrorMm) {
          maxWallErrorMm = errorMm;
        }
        if (errorMm > planeThicknessTol) {
          reasons.push(
            `planar wall thickness mismatch${isOverride ? ' (override)' : ''}: measured=${closestSep.toFixed(
              4
            )} mm, target=${targetT.toFixed(4)} mm, error=${errorMm.toFixed(4)} mm > ${planeThicknessTol.toFixed(
              2
            )} mm`
          );
        }
      }
    }
  }

  return {
    ok: reasons.length === 0,
    reasons,
    originalVolume: origVol,
    resultVolume: resVol,
    measuredWallChecks,
    maxWallErrorMm,
  };
}
