/**
 * 非平面開口分級封蓋模組 (Tier 0 ~ Tier 3)
 * File: FreeWebCad/src/workers/cad/operations/thickSolid/thickSolidNonPlanarCap.ts
 *
 * 對應 Sprint 1 分級降級策略：
 * - 優先委派 C++ FwcKernelFacade.BuildNonPlanarCapFaces（重編 WASM 後零 JS-WASM 跨界）
 * - 現有 OCCT 7.6.2 WASM 即時橋接：
 *   - Tier 0：共面快速封蓋 (BRepBuilderAPI_MakeFace_15(wire, true))
 *   - Tier 1：外伸裙邊＋平面封頂（Newell 擬合法向量 -> 2D 非自交檢核 -> 投影平面線框 ->
 *             BRepOffsetAPI_ThruSections(false, true) 直紋裙邊 -> 頂面平面封蓋），
 *             對 1~N 條邊之斜切圓柱、馬鞍形與波浪形空間開口皆可快速產出 watertight 內腔蓋。
 *   - Tier 2：2~4 條空間邊界 Coons 雙線性補片 (GeomFill_BSplineCurves, GeomFill_CoonsStyle)
 *   - Tier 3：5~16 條空間邊界之嚴格 C0 限參 MakeFilling (Degree=3, NbPtsOnCur=8, NbIter=2,
 *             MaxDeg=8, MaxSegments=9, 強制僅 GeomAbs_C0，嚴禁 G1/G2 剛度矩陣爆炸)
 */

import type {
  Handle_Geom_BSplineCurve,
  Handle_Geom_Surface,
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Shape,
  TopoDS_Wire,
} from '../../../../types/occ';
import { OCCTScope } from '../../OCCTScope';
import { createProgressRange } from '../../occtCompat';

export interface NonPlanarCapOptions {
  /** Tier 1 外伸裙邊投影高度 (mm)，預設依線框跨距自動推算 (5% ~ 12%，至少 2mm) */
  extDist?: number;
  /** 建面與 ThruSections 容差 (mm)，預設 1e-3 */
  tol?: number;
  /** 是否允許 Tier 1 外伸裙邊＋平面封頂，預設 true */
  allowExtendedSkirt?: boolean;
  /** Tier 3 C0 MakeFilling 允許之最大邊數上限，預設 16 */
  maxTier3Edges?: number;
  /** 指定強制最低啟用層級（供基準壓測精準覆蓋 Tier 0/1/2/3），預設 0 */
  minTier?: 0 | 1 | 2 | 3;
}

export interface NonPlanarCapResult {
  faces: TopoDS_Face[];
  tierUsed: 0 | 1 | 2 | 3;
  elapsedMs: number;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface SampledEdge {
  edge: TopoDS_Edge;
  points: Vec3[];
  isLine: boolean;
  isClosedLoop: boolean;
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize3(v: Vec3): Vec3 | null {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-9 || !Number.isFinite(len)) return null;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function collectOrderedWireEdges(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  scope: OCCTScope
): TopoDS_Edge[] {
  const edges: TopoDS_Edge[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      wire,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const e = scope.track(oc.TopoDS.Edge_1(scope.track(exp.Current())));
    if (!e.IsNull() && !oc.BRep_Tool?.Degenerated?.(e)) {
      if (!edges.some((prev) => prev.IsSame?.(e))) {
        edges.push(e);
      }
    }
    exp.Next();
  }
  return edges;
}

function sampleWireEdgesOrdered(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  scope: OCCTScope
): SampledEdge[] {
  if (edges.length === 0) return [];
  const lineTypeVal = oc.GeomAbs_CurveType?.GeomAbs_Line?.value;
  const rawRev = oc.TopAbs_Orientation?.TopAbs_REVERSED;
  const isReversedVal = typeof rawRev === 'number' ? rawRev : rawRev?.value;

  // 先提取各邊的端點與幾何取樣（尚未排鏈）
  const raw: SampledEdge[] = [];
  for (const edge of edges) {
    const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const u0 = adaptor.FirstParameter();
    const u1 = adaptor.LastParameter();
    if (!Number.isFinite(u0) || !Number.isFinite(u1) || Math.abs(u1 - u0) < 1e-12) {
      continue;
    }
    const isLine = lineTypeVal !== undefined && adaptor.GetType().value === lineTypeVal;
    const pStart = scope.track(adaptor.Value(u0));
    const pEnd = scope.track(adaptor.Value(u1));
    const closedLoop =
      Math.hypot(pStart.X() - pEnd.X(), pStart.Y() - pEnd.Y(), pStart.Z() - pEnd.Z()) < 1e-4;
    const nSeg = isLine ? 2 : closedLoop ? 32 : 12;
    const rawEdgeOri = edge.Orientation_1?.();
    const edgeOriVal = typeof rawEdgeOri === 'number' ? rawEdgeOri : rawEdgeOri?.value;
    const reversed = isReversedVal !== undefined && edgeOriVal === isReversedVal;

    const pts: Vec3[] = [];
    for (let k = 0; k <= nSeg; k++) {
      const frac = k / nSeg;
      const u = reversed ? u1 + (u0 - u1) * frac : u0 + (u1 - u0) * frac;
      const p = scope.track(adaptor.Value(u));
      pts.push({ x: p.X(), y: p.Y(), z: p.Z() });
    }
    raw.push({
      edge,
      points: pts,
      isLine,
      isClosedLoop: closedLoop,
    });
  }

  if (raw.length <= 1) return raw;

  // 依 3D 端點連續性串接為閉合有序鏈（必要時翻轉個別邊取樣點順序）
  const used = new Array<boolean>(raw.length).fill(false);
  const ordered: SampledEdge[] = [raw[0]];
  used[0] = true;
  let tail = raw[0].points[raw[0].points.length - 1];

  for (let step = 1; step < raw.length; step++) {
    let bestIdx = -1;
    let bestFlip = false;
    let bestDist = Infinity;
    for (let j = 0; j < raw.length; j++) {
      if (used[j]) continue;
      const pts = raw[j].points;
      const dHead = dist3(tail, pts[0]);
      if (dHead < bestDist) {
        bestDist = dHead;
        bestIdx = j;
        bestFlip = false;
      }
      const dTail = dist3(tail, pts[pts.length - 1]);
      if (dTail < bestDist) {
        bestDist = dTail;
        bestIdx = j;
        bestFlip = true;
      }
    }
    if (bestIdx < 0) break;
    used[bestIdx] = true;
    const picked = raw[bestIdx];
    const finalPts = bestFlip ? [...picked.points].reverse() : picked.points;
    ordered.push({ ...picked, points: finalPts });
    tail = finalPts[finalPts.length - 1];
  }

  return ordered;
}

function segmentsIntersect2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  const cross = (ux: number, uy: number, vx: number, vy: number) => ux * vy - uy * vx;
  const d1 = cross(dx - cx, dy - cy, ax - cx, ay - cy);
  const d2 = cross(dx - cx, dy - cy, bx - cx, by - cy);
  const d3 = cross(bx - ax, by - ay, cx - ax, cy - ay);
  const d4 = cross(bx - ax, by - ay, dx - ax, dy - ay);
  const eps = 1e-8;
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
    ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
}

function isSimpleProjectedPolygon2D(pts2D: Array<[number, number]>): boolean {
  const n = pts2D.length;
  if (n < 3) return false;

  // 計算 2D 有號面積，排除退化折疊投影
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = pts2D[i];
    const [x2, y2] = pts2D[(i + 1) % n];
    area2 += x1 * y2 - x2 * y1;
  }
  if (Math.abs(area2) < 1e-4) {
    return false;
  }

  // O(n^2) 非相鄰線段自交檢測（抽樣點數 <= 96，耗時 < 0.2 ms）
  for (let i = 0; i < n; i++) {
    const a = pts2D[i];
    const b = pts2D[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = pts2D[j];
      const d = pts2D[(j + 1) % n];
      if (segmentsIntersect2D(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1])) {
        return false;
      }
    }
  }
  return true;
}

function buildBSplineEdgeFromPoints(
  oc: OpenCascadeInstance,
  pts: Vec3[],
  tol: number,
  scope: OCCTScope
): TopoDS_Edge | null {
  if (pts.length < 2) return null;

  // 過濾極近重複相鄰點
  const clean: Vec3[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (dist3(clean[clean.length - 1], pts[i]) > 1e-6) {
      clean.push(pts[i]);
    }
  }
  if (clean.length < 2) return null;

  if (clean.length === 2) {
    const p1 = scope.track(new oc.gp_Pnt_3(clean[0].x, clean[0].y, clean[0].z));
    const p2 = scope.track(new oc.gp_Pnt_3(clean[1].x, clean[1].y, clean[1].z));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    if (!mkEdge.IsDone()) return null;
    return scope.track(mkEdge.Edge());
  }

  const arr = scope.track(new oc.TColgp_Array1OfPnt_2(1, clean.length));
  for (let i = 0; i < clean.length; i++) {
    const p = scope.track(new oc.gp_Pnt_3(clean[i].x, clean[i].y, clean[i].z));
    arr.SetValue(i + 1, p);
  }
  const approx = scope.track(
    new oc.GeomAPI_PointsToBSpline_2(
      arr,
      3,
      8,
      oc.GeomAbs_Shape.GeomAbs_C2,
      Math.max(1e-4, tol)
    )
  );
  if (!approx.IsDone()) return null;
  const hBSpline = scope.track(approx.Curve());
  const hCurve = scope.track(new oc.Handle_Geom_Curve_2(hBSpline.get()));
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
  if (!mkEdge.IsDone()) return null;
  return scope.track(mkEdge.Edge());
}

function buildBSplineCurveHandleFromPoints(
  oc: OpenCascadeInstance,
  pts: Vec3[],
  tol: number,
  scope: OCCTScope
): Handle_Geom_BSplineCurve | null {
  if (pts.length < 2) return null;
  const clean: Vec3[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (dist3(clean[clean.length - 1], pts[i]) > 1e-6) {
      clean.push(pts[i]);
    }
  }
  if (clean.length === 2) {
    // 內插為 5 點確保 GeomAPI_PointsToBSpline_2 (C2) 與 GeomFill_BSplineCurves 4 邊 Coons 穩定收斂
    const a = clean[0];
    const b = clean[1];
    clean.length = 0;
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      clean.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        z: a.z + (b.z - a.z) * t,
      });
    }
  }
  if (clean.length < 3) return null;

  const arr = scope.track(new oc.TColgp_Array1OfPnt_2(1, clean.length));
  for (let i = 0; i < clean.length; i++) {
    const p = scope.track(new oc.gp_Pnt_3(clean[i].x, clean[i].y, clean[i].z));
    arr.SetValue(i + 1, p);
  }
  const approx = scope.track(
    new oc.GeomAPI_PointsToBSpline_2(
      arr,
      1,
      5,
      oc.GeomAbs_Shape.GeomAbs_C2,
      Math.max(1e-4, tol)
    )
  );
  if (!approx.IsDone()) return null;
  const curve = scope.track(approx.Curve());
  return curve as unknown as Handle_Geom_BSplineCurve;
}

function extractFacesFromShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Face[] {
  const faces: TopoDS_Face[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const f = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())));
    if (!f.IsNull() && !faces.some((prev) => prev.IsSame?.(f))) {
      faces.push(f);
    }
    exp.Next();
  }
  return faces;
}

/**
 * Tier 1：外伸裙邊＋平面封頂（僅需 BRepOffsetAPI_ThruSections + BRepBuilderAPI_MakeFace_15）
 */
function tryTier1ExtendedSkirtCap(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  sampledEdges: SampledEdge[],
  tol: number,
  extDistOverride: number | undefined,
  scope: OCCTScope
): TopoDS_Face[] | null {
  if (
    sampledEdges.length === 0 ||
    typeof oc.BRepOffsetAPI_ThruSections !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeWire_1 !== 'function'
  ) {
    return null;
  }

  // 彙整有序環路頂點（去重相鄰首尾）以計算 Newell 法向量與質心
  const loopPts: Vec3[] = [];
  for (const se of sampledEdges) {
    for (let k = 0; k < se.points.length - 1; k++) {
      const p = se.points[k];
      if (loopPts.length === 0 || dist3(loopPts[loopPts.length - 1], p) > 1e-5) {
        loopPts.push(p);
      }
    }
  }
  if (loopPts.length < 3) return null;

  let cx = 0;
  let cy = 0;
  let cz = 0;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < loopPts.length; i++) {
    const a = loopPts[i];
    const b = loopPts[(i + 1) % loopPts.length];
    cx += a.x;
    cy += a.y;
    cz += a.z;
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  const centroid: Vec3 = {
    x: cx / loopPts.length,
    y: cy / loopPts.length,
    z: cz / loopPts.length,
  };
  const normal = normalize3({ x: nx, y: ny, z: nz });
  if (!normal) return null;

  // 建立正交 2D 投影基底 (U, V) 檢查投影多邊形是否非自交
  const refAxis: Vec3 = Math.abs(normal.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const uAxis = normalize3(cross3(refAxis, normal));
  if (!uAxis) return null;
  const vAxis = cross3(normal, uAxis);

  let maxProj = -Infinity;
  let minProj = Infinity;
  let maxRadius = 0;
  const pts2D: Array<[number, number]> = [];
  for (const p of loopPts) {
    const rel: Vec3 = { x: p.x - centroid.x, y: p.y - centroid.y, z: p.z - centroid.z };
    const h = dot3(rel, normal);
    if (h > maxProj) maxProj = h;
    if (h < minProj) minProj = h;
    const pu = dot3(rel, uAxis);
    const pv = dot3(rel, vAxis);
    const r = Math.hypot(pu, pv);
    if (r > maxRadius) maxRadius = r;
    pts2D.push([pu, pv]);
  }

  // 降採樣至 <= 64 點做 2D 非自交驗證（兼顧精度與速度）
  const stride = Math.max(1, Math.floor(pts2D.length / 64));
  const checkPts2D: Array<[number, number]> = [];
  for (let i = 0; i < pts2D.length; i += stride) {
    checkPts2D.push(pts2D[i]);
  }
  if (!isSimpleProjectedPolygon2D(checkPts2D)) {
    return null;
  }

  const extDist =
    extDistOverride !== undefined && extDistOverride > 0
      ? extDistOverride
      : Math.max(2.0, Math.min(25.0, maxRadius * 0.15 + (maxProj - minProj) * 0.25));
  const targetPlaneH = maxProj + extDist;

  const projectPoint = (p: Vec3): Vec3 => {
    const rel: Vec3 = { x: p.x - centroid.x, y: p.y - centroid.y, z: p.z - centroid.z };
    const delta = targetPlaneH - dot3(rel, normal);
    return {
      x: p.x + normal.x * delta,
      y: p.y + normal.y * delta,
      z: p.z + normal.z * delta,
    };
  };

  // 建立投影後之平面封閉 Wire（逐邊對應原 Wire 結構）
  const mkProjWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (const se of sampledEdges) {
    const projPts = se.points.map(projectPoint);
    // 若為單邊閉合環路，強制首尾完全重合
    if (se.isClosedLoop && projPts.length >= 4) {
      projPts[projPts.length - 1] = { ...projPts[0] };
    }
    const projEdge = buildBSplineEdgeFromPoints(
      oc,
      se.isLine ? [projPts[0], projPts[projPts.length - 1]] : projPts,
      tol,
      scope
    );
    if (!projEdge) return null;
    mkProjWire.Add_1(projEdge);
  }
  if (!mkProjWire.IsDone()) return null;
  const projWire = scope.track(mkProjWire.Wire());

  // 1. 頂面平面封蓋
  const mkTopFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(projWire, true));
  if (!mkTopFace.IsDone()) return null;
  const topFace = scope.track(mkTopFace.Face());
  if (!topFace || topFace.IsNull()) return null;

  // 2. 直紋外伸裙邊 (BRepOffsetAPI_ThruSections(isSolid=false, ruled=true))
  const loft = scope.track(new oc.BRepOffsetAPI_ThruSections(false, true, Math.max(1e-4, tol)));
  loft.CheckCompatibility(true);
  loft.AddWire(wire);
  loft.AddWire(projWire);
  try {
    loft.Build(createProgressRange(oc, scope));
  } catch {
    return null;
  }
  if (!loft.IsDone()) return null;
  const skirtShape = scope.track(loft.Shape());
  if (!skirtShape || skirtShape.IsNull()) return null;

  const skirtFaces = extractFacesFromShape(oc, skirtShape, scope);
  if (skirtFaces.length === 0) return null;

  return [...skirtFaces, topFace];
}

/**
 * Tier 2：2~4 條空間邊界 Coons 補片 (GeomFill_BSplineCurves)
 */
function tryTier2CoonsCap(
  oc: OpenCascadeInstance,
  sampledEdges: SampledEdge[],
  tol: number,
  scope: OCCTScope
): TopoDS_Face[] | null {
  if (
    sampledEdges.length < 2 ||
    sampledEdges.length > 4 ||
    typeof oc.GeomFill_BSplineCurves_1 !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeFace_8 !== 'function' ||
    !oc.GeomFill_FillingStyle?.GeomFill_CoonsStyle
  ) {
    return null;
  }

  const pointLists: Vec3[][] = sampledEdges.map((se) => se.points);
  if (pointLists.length === 2) {
    const p0 = pointLists[0];
    const p1 = pointLists[1];
    const dSame = dist3(p0[0], p1[0]) + dist3(p0[p0.length - 1], p1[p1.length - 1]);
    const dFlip = dist3(p0[0], p1[p1.length - 1]) + dist3(p0[p0.length - 1], p1[0]);
    if (dFlip < dSame) {
      pointLists[1] = [...p1].reverse();
    }
  }

  const curves: Handle_Geom_BSplineCurve[] = [];
  for (const pts of pointLists) {
    const c = buildBSplineCurveHandleFromPoints(oc, pts, tol, scope);
    if (!c) return null;
    curves.push(c);
  }

  try {
    const filler = scope.track(new oc.GeomFill_BSplineCurves_1());
    const style = oc.GeomFill_FillingStyle.GeomFill_CoonsStyle;
    if (curves.length === 2) {
      filler.Init_3(curves[0], curves[1], style);
    } else if (curves.length === 3) {
      filler.Init_2(curves[0], curves[1], curves[2], style);
    } else {
      filler.Init_1(curves[0], curves[1], curves[2], curves[3], style);
    }
    const surfHandle = filler.Surface();
    if (!surfHandle) return null;
    const hSurf = scope.track(new oc.Handle_Geom_Surface_2(surfHandle.get()));
    surfHandle.delete?.();
    const mkFace = scope.track(
      new oc.BRepBuilderAPI_MakeFace_8(
        hSurf as unknown as Handle_Geom_Surface,
        Math.max(1e-4, tol)
      )
    );
    if (!mkFace.IsDone()) return null;
    const face = scope.track(mkFace.Face());
    if (!face || face.IsNull()) return null;
    return [face];
  } catch {
    return null;
  }
}

/**
 * Tier 3：5~16 條邊界嚴格 C0 限參 BRepOffsetAPI_MakeFilling
 */
function tryTier3ConstrainedC0Filling(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  maxEdges: number,
  tol: number,
  scope: OCCTScope
): TopoDS_Face[] | null {
  if (
    edges.length === 0 ||
    edges.length > maxEdges ||
    typeof oc.BRepOffsetAPI_MakeFilling !== 'function' ||
    !oc.GeomAbs_Shape?.GeomAbs_C0
  ) {
    return null;
  }

  try {
    // 嚴格鎖定 Sprint 1 規格參數：Degree=3, NbPtsOnCur=8, NbIter=2, MaxDeg=8, MaxSegments=9，僅 C0 連續
    const filling = scope.track(
      new oc.BRepOffsetAPI_MakeFilling(
        3,
        8,
        2,
        false,
        1e-4,
        Math.max(1e-3, tol),
        0.01,
        0.1,
        8,
        9
      )
    );
    const c0 = oc.GeomAbs_Shape.GeomAbs_C0;
    for (const edge of edges) {
      filling.Add_1(edge, c0, true);
    }
    filling.Build();
    if (!filling.IsDone()) return null;
    const res = scope.track(filling.Shape());
    if (!res || res.IsNull()) return null;
    const faces = extractFacesFromShape(oc, res, scope);
    return faces.length > 0 ? faces : null;
  } catch {
    return null;
  }
}

/**
 * 針對單一閉合空間邊界 Wire 執行分級非平面封蓋（Tier 0 -> Tier 1 -> Tier 2 -> Tier 3）
 */
export function buildNonPlanarCapFacesForWire(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  scope: OCCTScope,
  options: NonPlanarCapOptions = {}
): NonPlanarCapResult | null {
  const t0 = performance.now();
  const tol = options.tol ?? 1e-3;
  const allowExtendedSkirt = options.allowExtendedSkirt ?? true;
  const maxTier3Edges = options.maxTier3Edges ?? 16;
  const minTier = options.minTier ?? 0;

  // 優先走 C++ FwcKernelFacade.BuildNonPlanarCapFaces（重編 WASM 後自動啟用）
  if (
    minTier === 0 &&
    oc.FwcKernelFacade &&
    typeof oc.FwcKernelFacade.BuildNonPlanarCapFaces === 'function'
  ) {
    try {
      const res = scope.track(
        oc.FwcKernelFacade.BuildNonPlanarCapFaces(
          wire,
          options.extDist ?? 0,
          tol,
          allowExtendedSkirt
        )
      );
      if (res.IsOk()) {
        const capList = scope.track(res.CapFaces());
        const capShape = scope.track(
          oc.FwcKernelFacade.SewShapes(capList, Math.max(1e-3, tol), false)
        );
        const faces = extractFacesFromShape(oc, capShape, scope);
        if (faces.length > 0) {
          const tier = Math.max(0, Math.min(3, res.TierUsed())) as 0 | 1 | 2 | 3;
          return {
            faces,
            tierUsed: tier,
            elapsedMs: performance.now() - t0,
          };
        }
      }
    } catch {
      // fall through to JS/WASM bridge
    }
  }

  // Tier 0：共面快速封蓋
  if (minTier <= 0 && typeof oc.BRepBuilderAPI_MakeFace_15 === 'function') {
    try {
      const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
      if (mkFace.IsDone()) {
        const face = scope.track(mkFace.Face());
        if (face && !face.IsNull()) {
          return {
            faces: [face],
            tierUsed: 0,
            elapsedMs: performance.now() - t0,
          };
        }
      }
    } catch {
      // non-planar wire -> proceed to Tier 1+
    }
  }

  const edges = collectOrderedWireEdges(oc, wire, scope);
  if (edges.length === 0) return null;
  const sampledEdges = sampleWireEdgesOrdered(oc, edges, scope);

  // Tier 1：外伸裙邊＋平面封頂
  if (minTier <= 1 && allowExtendedSkirt) {
    const tier1Faces = tryTier1ExtendedSkirtCap(
      oc,
      wire,
      sampledEdges,
      tol,
      options.extDist,
      scope
    );
    if (tier1Faces && tier1Faces.length > 0) {
      return {
        faces: tier1Faces,
        tierUsed: 1,
        elapsedMs: performance.now() - t0,
      };
    }
  }

  // Tier 2：2~4 邊 Coons 補片
  if (minTier <= 2 && sampledEdges.length >= 2 && sampledEdges.length <= 4) {
    const tier2Faces = tryTier2CoonsCap(oc, sampledEdges, tol, scope);
    if (tier2Faces && tier2Faces.length > 0) {
      return {
        faces: tier2Faces,
        tierUsed: 2,
        elapsedMs: performance.now() - t0,
      };
    }
  }

  // Tier 3：嚴格 C0 限參 MakeFilling (<= 16 邊)
  const tier3Faces = tryTier3ConstrainedC0Filling(oc, edges, maxTier3Edges, tol, scope);
  if (tier3Faces && tier3Faces.length > 0) {
    return {
      faces: tier3Faces,
      tierUsed: 3,
      elapsedMs: performance.now() - t0,
    };
  }

  return null;
}
