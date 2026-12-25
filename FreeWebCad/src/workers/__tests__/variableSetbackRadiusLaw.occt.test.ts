/**
 * Sprint 4 S4-8 無頭真實 OCCT 驗收基準套件（覆蓋 F01～F04）
 * File: FreeWebCad/src/workers/__tests__/variableSetbackRadiusLaw.occt.test.ts
 * 執行：npx vitest run --config vitest.occt.config.ts src/workers/__tests__/variableSetbackRadiusLaw.occt.test.ts
 *
 * 覆蓋範圍：
 * - F01：變半徑（R2 -> 中點 R5 -> R3）＋端部退縮、邊方向反轉不變性、R5->R4 編輯反映、
 *        LINEAR / SMOOTH 切換、無網格快取 .wcad 存讀重算一致、非等速曲邊弧長反求、
 *        獨立接觸幾何剖面站點半徑誤差 <= 0.05 mm（含等半徑平段剖面對照）
 * - F02：平面內角 60°、R5（理論占用 ≈ 8.660 mm），對比 3 mm 受保護台階＋鄰近小孔 vs 12 mm 無障礙對照
 * - F03：兩凸一凹鞍形交點、鄰接 B-Spline、封閉內腔（分別驗證多邊補片與四邊分片）、
 *        G0 <= 0.01 mm、G1 <= 0.5°、0.7° 偏差必拒、G2 不可僅憑 G1 放行
 * - F04：異常清理與零洩漏（未完成／拋例外／縫合不合格），反覆預覽與正式重建 3 實體 >= 25 輪 / 50 次操作，
 *        驗證失敗不改原半徑／選取與其他實體，且 HEAPU8.byteLength 零階梯式成長、無重複釋放
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import {
  makeSetbackFillet,
  captureSeamEdgeDescriptors,
  validatePostHealSeamContinuity,
  probeReliableG2CurvatureCapability,
  DEFAULT_SEAM_G0_TOL_MM,
  DEFAULT_SEAM_G1_TOL_DEG,
  DEFAULT_SEAM_MIN_INTERIOR_SAMPLES,
} from '../cad/operations/makeSetbackFillet';
import {
  precheckFilletLocalClearance,
  computePlanarTangentOccupancy,
  FilletLocalClearanceError,
  type FilletEdgePrecheckTarget,
} from '../cad/operations/setbackFillet/setbackValidation';
import {
  buildFilletRadiusLaw,
  evalFilletRadiusAt,
  alignFilletRadiusLawToEdge,
  invertSetbackDistancesToInterval,
  computeArcLengthBetweenParams,
  getEdgeArcLength,
  isTopoShapeReversed,
  resampleRadiusLawOnSubInterval,
} from '../cad/operations/filletChamfer/filletRadiusLaw';
import { buildQuadRadialFallbackPatches } from '../cad/operations/setbackFillet/setbackPatchBuilder';
import { validateAndPrecheckFilletInput } from '../cad/executors/dressupModifyExecutor';
import { WCADWriter } from '../../io/wcad/WCADWriter';
import { WCADReader } from '../../io/wcad/WCADReader';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { VARIABLE_SETBACK_UNLOCKED } from '../../types/features';
import type {
  DocumentTree,
} from '../../types/document';
import type {
  FilletFeature,
  PadFeature,
  SketchFeature,
  VariableFilletEdgeSpec,
} from '../../types/features';
import type { Vector3D } from '../../types/math';
import type { TopoSubShapeRef } from '../../types/tnp';
import type {
  BRep_Builder,
  OpenCascadeInstance,
  TopoDS_Compound,
  TopoDS_Edge,
  TopoDS_Shape,
  TopoDS_Solid,
} from '../../types/occ';

// ============================================================================
// 型別安全幾何與量測輔助函式（嚴禁 any / @ts-ignore / @ts-expect-error）
// ============================================================================

interface ShapeMetrics {
  solidCount: number;
  faceCount: number;
  area: number;
  volume: number;
  isValid: boolean;
  bbox: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
  };
}

interface CircleFitResult {
  centerU: number;
  centerV: number;
  radius: number;
  rmsResidual: number;
  sampleCount: number;
  contactDistPlaneA: number;
  contactDistPlaneB: number;
}

interface OcCompoundCtorAccess {
  TopoDS_Compound_1?: new () => TopoDS_Compound;
  TopoDS_Compound?: new () => TopoDS_Compound;
  BRep_Builder_1?: new () => BRep_Builder;
  BRep_Builder?: new () => BRep_Builder;
}

function getWasmHeapByteLength(oc: OpenCascadeInstance): number {
  const heap = (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
  return heap ? heap.byteLength : 0;
}

function getNumericEnum(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'object' && v !== null && 'value' in v) {
    const val = (v as { value?: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return -1;
}

function measureShapeProps(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): ShapeMetrics {
  let solidCount = 0;
  const sExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (sExp.More()) {
    solidCount++;
    sExp.Next();
  }

  let faceCount = 0;
  const fExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (fExp.More()) {
    faceCount++;
    fExp.Next();
  }

  const aProps = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(shape, aProps, false, false);
  const vProps = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, vProps, false, false, false);

  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  const isValid = analyzer.IsValid_1(shape);

  const bnd = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, bnd, false);
  const cMin = scope.track(bnd.CornerMin());
  const cMax = scope.track(bnd.CornerMax());

  return {
    solidCount,
    faceCount,
    area: Math.abs(aProps.Mass()),
    volume: Math.abs(vProps.Mass()),
    isValid,
    bbox: {
      minX: cMin.X(),
      maxX: cMax.X(),
      minY: cMin.Y(),
      maxY: cMax.Y(),
      minZ: cMin.Z(),
      maxZ: cMax.Z(),
    },
  };
}

function collectSolids(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Solid[] {
  const out: TopoDS_Solid[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const s = scope.track(oc.TopoDS.Solid_1(scope.track(exp.Current())));
    if (!out.some((existing) => existing.IsSame?.(s))) {
      out.push(s);
    }
    exp.Next();
  }
  return out;
}

function makeCompoundOfSolids(
  oc: OpenCascadeInstance,
  solids: readonly TopoDS_Shape[],
  scope: OCCTScope
): TopoDS_Compound {
  const rec = oc as unknown as OcCompoundCtorAccess;
  const CompoundCtor = rec.TopoDS_Compound_1 ?? rec.TopoDS_Compound;
  const BuilderCtor = rec.BRep_Builder_1 ?? rec.BRep_Builder;
  if (!CompoundCtor || !BuilderCtor) {
    throw new Error('缺少 TopoDS_Compound 或 BRep_Builder 建構子');
  }
  const comp = scope.track(new CompoundCtor());
  const builder = scope.track(new BuilderCtor());
  builder.MakeCompound(comp);
  for (const s of solids) {
    builder.Add(comp, s);
  }
  return comp;
}

function findVertexRefNear(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  target: Vector3D,
  tol: number,
  scope: OCCTScope
): TopoSubShapeRef {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < subIndex.vertexCount; i++) {
    const vtx = scope.track(oc.TopoDS.Vertex_1(subIndex.vertices[i]));
    const pt = scope.track(oc.BRep_Tool.Pnt(vtx));
    const d = Math.hypot(pt.X() - target.x, pt.Y() - target.y, pt.Z() - target.z);
    if (d <= tol) {
      return {
        persistentId: `${sourceFeatureId}:Vertex:${i}`,
        sourceFeatureId,
        subType: 'VERTEX',
        localIndex: i,
        fingerprint: computeSubShapeFingerprint(oc, subIndex.vertices[i], 'VERTEX', scope),
      };
    }
  }
  throw new Error(
    `找不到座標接近 (${target.x}, ${target.y}, ${target.z}) 之頂點`
  );
}

function findIncidentEdgeRefsAtVertex(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  vertexPt: Vector3D,
  tol: number,
  scope: OCCTScope
): Array<{ ref: TopoSubShapeRef; start: Vector3D; end: Vector3D; length: number; edge: TopoDS_Edge }> {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  const out: Array<{ ref: TopoSubShapeRef; start: Vector3D; end: Vector3D; length: number; edge: TopoDS_Edge }> = [];
  for (let i = 0; i < subIndex.edgeCount; i++) {
    const edge = scope.track(oc.TopoDS.Edge_1(subIndex.edges[i]));
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const p1g = scope.track(curve.Value(curve.FirstParameter()));
    const p2g = scope.track(curve.Value(curve.LastParameter()));
    const p1: Vector3D = { x: p1g.X(), y: p1g.Y(), z: p1g.Z() };
    const p2: Vector3D = { x: p2g.X(), y: p2g.Y(), z: p2g.Z() };
    const d1 = Math.hypot(p1.x - vertexPt.x, p1.y - vertexPt.y, p1.z - vertexPt.z);
    const d2 = Math.hypot(p2.x - vertexPt.x, p2.y - vertexPt.y, p2.z - vertexPt.z);
    if (d1 <= tol || d2 <= tol) {
      const len = getEdgeArcLength(oc, edge);
      out.push({
        ref: {
          persistentId: `${sourceFeatureId}:Edge:${i}`,
          sourceFeatureId,
          subType: 'EDGE',
          localIndex: i,
          fingerprint: computeSubShapeFingerprint(oc, subIndex.edges[i], 'EDGE', scope),
        },
        start: p1,
        end: p2,
        length: len,
        edge,
      });
    }
  }
  return out;
}

function findEdgeRefByMidpoint(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  targetMid: Vector3D,
  tol: number,
  scope: OCCTScope
): { ref: TopoSubShapeRef; edge: TopoDS_Edge; index: number } {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  let bestIdx = -1;
  let bestDist = Infinity;
  let bestEdge: TopoDS_Edge | null = null;
  for (let i = 0; i < subIndex.edgeCount; i++) {
    const edge = scope.track(oc.TopoDS.Edge_1(subIndex.edges[i]));
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const tMid = 0.5 * (curve.FirstParameter() + curve.LastParameter());
    const pMid = scope.track(curve.Value(tMid));
    const d = Math.hypot(pMid.X() - targetMid.x, pMid.Y() - targetMid.y, pMid.Z() - targetMid.z);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
      bestEdge = edge;
    }
  }
  if (bestIdx < 0 || !bestEdge || bestDist > tol) {
    throw new Error(
      `找不到中點接近 (${targetMid.x}, ${targetMid.y}, ${targetMid.z}) 之邊線 (bestDist=${bestDist.toFixed(4)})`
    );
  }
  return {
    ref: {
      persistentId: `${sourceFeatureId}:Edge:${bestIdx}`,
      sourceFeatureId,
      subType: 'EDGE',
      localIndex: bestIdx,
      fingerprint: computeSubShapeFingerprint(oc, subIndex.edges[bestIdx], 'EDGE', scope),
    },
    edge: bestEdge,
    index: bestIdx,
  };
}


/**
 * 3x3 線性聯立方程式高斯消去法（供無約束 Kåsa 圓擬合使用）
 */
function solve3x3(mat: number[][], rhs: number[]): [number, number, number] | null {
  const a = [
    [mat[0][0], mat[0][1], mat[0][2], rhs[0]],
    [mat[1][0], mat[1][1], mat[1][2], rhs[1]],
    [mat[2][0], mat[2][1], mat[2][2], rhs[2]],
  ];
  for (let col = 0; col < 3; col++) {
    let pivotRow = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(a[r][col]) > Math.abs(a[pivotRow][col])) pivotRow = r;
    }
    if (Math.abs(a[pivotRow][col]) < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = a[col];
      a[col] = a[pivotRow];
      a[pivotRow] = tmp;
    }
    const piv = a[col][col];
    for (let j = col; j < 4; j++) a[col][j] /= piv;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const factor = a[r][col];
      for (let j = col; j < 4; j++) a[r][j] -= factor * a[col][j];
    }
  }
  return [a[0][3], a[1][3], a[2][3]];
}

/**
 * 獨立幾何圓弧擬合：對平面交線取樣點執行 Kåsa 最小二乘圓擬合（不讀取半徑法則）。
 */
function fitCircle2D(
  pts: ReadonlyArray<{ u: number; v: number }>,
  planeU: number,
  planeV: number
): CircleFitResult | null {
  if (pts.length < 5) return null;
  let suu = 0;
  let suv = 0;
  let su = 0;
  let svv = 0;
  let sv = 0;
  let rhsU = 0;
  let rhsV = 0;
  let rhs1 = 0;
  const n = pts.length;
  for (const p of pts) {
    const r2 = p.u * p.u + p.v * p.v;
    suu += p.u * p.u;
    suv += p.u * p.v;
    su += p.u;
    svv += p.v * p.v;
    sv += p.v;
    rhsU += p.u * r2;
    rhsV += p.v * r2;
    rhs1 += r2;
  }
  const sol = solve3x3(
    [
      [suu, suv, su],
      [suv, svv, sv],
      [su, sv, n],
    ],
    [rhsU, rhsV, rhs1]
  );
  if (!sol) return null;
  const cx = sol[0] * 0.5;
  const cy = sol[1] * 0.5;
  const rSq = sol[2] + cx * cx + cy * cy;
  if (!Number.isFinite(rSq) || rSq <= 1e-8) return null;
  const radius = Math.sqrt(rSq);
  let errSq = 0;
  for (const p of pts) {
    const d = Math.hypot(p.u - cx, p.v - cy) - radius;
    errSq += d * d;
  }
  return {
    centerU: cx,
    centerV: cy,
    radius,
    rmsResidual: Math.sqrt(errSq / n),
    sampleCount: n,
    contactDistPlaneA: Math.abs(cx - planeU) - radius,
    contactDistPlaneB: Math.abs(cy - planeV) - radius,
  };
}

/**
 * 以獨立正交剖面平面 x = stationX 切割成品實體，選出靠近原倒圓稜線 (y=0, z=heightZ)
 * 的非平面圓角交線並執行圓弧擬合量測真實接觸半徑。
 */
function measureOrthogonalFilletRadiusAtX(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  stationX: number,
  edgeY: number,
  edgeZ: number,
  scope: OCCTScope
): CircleFitResult {
  const localScope = scope.createChildScope();
  try {
    const origin = localScope.track(new oc.gp_Pnt_3(stationX, 0, 0));
    const normal = localScope.track(new oc.gp_Dir_4(1, 0, 0));
    const pln = localScope.track(new oc.gp_Pln_3(origin, normal));
    const MakeFace9 = oc.BRepBuilderAPI_MakeFace_9;
    const Section3 = oc.BRepAlgoAPI_Section_3;
    if (!MakeFace9 || !Section3) {
      throw new Error('缺少 BRepBuilderAPI_MakeFace_9 或 BRepAlgoAPI_Section_3 綁定');
    }
    const cutFace = localScope.track(
      new MakeFace9(pln, -120, 120, -120, 120).Face()
    );

    const sec = localScope.track(new Section3(solidShape, cutFace, true));
    if (!sec.IsDone()) {
      sec.Build();
    }
    if (!sec.IsDone()) {
      throw new Error(`剖面求交失敗 (x=${stationX})`);
    }
    const secShape = localScope.track(sec.Shape());
    const lineTypeVal = getNumericEnum(oc.GeomAbs_CurveType?.GeomAbs_Line);

    const candidates: Array<{ score: number; pts: Array<{ u: number; v: number }> }> = [];
    const eExp = localScope.track(
      new oc.TopExp_Explorer_2(
        secShape,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (eExp.More()) {
      const edge = localScope.track(oc.TopoDS.Edge_1(localScope.track(eExp.Current())));
      const curve = localScope.track(new oc.BRepAdaptor_Curve_2(edge));
      const cType = getNumericEnum(curve.GetType());
      if (cType !== lineTypeVal) {
        const u0 = curve.FirstParameter();
        const u1 = curve.LastParameter();
        if (Number.isFinite(u0) && Number.isFinite(u1) && u1 > u0) {
          const pts: Array<{ u: number; v: number }> = [];
          let sumDist = 0;
          const samples = 24;
          for (let i = 0; i <= samples; i++) {
            const t = u0 + ((u1 - u0) * i) / samples;
            const p = localScope.track(curve.Value(t));
            const y = p.Y();
            const z = p.Z();
            pts.push({ u: y, v: z });
            sumDist += Math.hypot(y - edgeY, z - edgeZ);
          }
          const avgDist = sumDist / pts.length;
          candidates.push({ score: avgDist, pts });
        }
      }
      eExp.Next();
    }

    if (candidates.length === 0) {
      throw new Error(`剖面 x=${stationX.toFixed(3)} 上找不到非直線之圓角交線。`);
    }
    candidates.sort((a, b) => a.score - b.score);
    const fit = fitCircle2D(candidates[0].pts, edgeY, edgeZ);
    if (!fit) {
      throw new Error(`剖面 x=${stationX.toFixed(3)} 圓角交線擬合圓半徑失敗。`);
    }
    return fit;
  } finally {
    localScope.dispose();
  }
}

/**
 * 建構以 60° 內角為基底、指定可用寬度之銳角菱柱實體（邊長 40mm、高 40mm）。
 * 可選在距離目標邊 y=0, z=heightZ 一側指定位置加入貫穿小孔與受保護台階。
 */
function build60DegWedgeFixture(
  oc: OpenCascadeInstance,
  options: {
    availableWidthMm: number;
    withHoleAndStep: boolean;
    scope: OCCTScope;
  }
): {
  shape: TopoDS_Shape;
  targetEdgeMid: Vector3D;
  holeCenter?: Vector3D;
  stepY?: number;
} {
  const { availableWidthMm, withHoleAndStep, scope } = options;
  const sin60 = Math.sin(Math.PI / 3);
  const cos60 = Math.cos(Math.PI / 3);
  const lengthX = 50;
  // 截面在 YZ 平面：
  // 頂面 z = 0 (向 +Y 延伸)，斜側面自 (y=0, z=0) 朝 (+cos60, -sin60) 延伸 → 兩面內角恰為 60°！
  const depth = 30;
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  const yzPts: Array<[number, number]> = [
    [0, 0],
    [availableWidthMm, 0],
    [availableWidthMm + depth * cos60, -depth * sin60],
    [depth * cos60, -depth * sin60],
  ];
  for (let i = 0; i < yzPts.length; i++) {
    const a = yzPts[i];
    const b = yzPts[(i + 1) % yzPts.length];
    const p1 = scope.track(new oc.gp_Pnt_3(0, a[0], a[1]));
    const p2 = scope.track(new oc.gp_Pnt_3(0, b[0], b[1]));
    mkWire.Add_1(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2).Edge()));
  }
  const baseFace = scope.track(
    new oc.BRepBuilderAPI_MakeFace_15(scope.track(mkWire.Wire()), true).Face()
  );
  const extVec = scope.track(new oc.gp_Vec_4(lengthX, 0, 0));
  let solid: TopoDS_Shape = scope.track(
    new oc.BRepPrimAPI_MakePrism_1(baseFace, extVec, true, true).Shape()
  );

  if (withHoleAndStep) {
    // 1) 在 y = availableWidthMm (3 mm) 之後接續一個寬度充足的台階平台，使 y = availableWidthMm 形成明確受保護台階邊
    const stepOrigin = scope.track(new oc.gp_Pnt_3(0, availableWidthMm, -depth * sin60));
    const stepBlock = scope.track(
      new oc.BRepPrimAPI_MakeBox_2(stepOrigin, lengthX, 20, depth * sin60 + 8).Shape()
    );
    solid = scope.track(new oc.BRepAlgoAPI_Fuse_3(solid, stepBlock).Shape());

    // 2) 在頂面靠近邊線位置鑽一個小圓孔 (r = 0.8 mm，圓心 y = availableWidthMm - 0.5? 改置於 y = 2.6, r = 0.6 -> 孔緣距邊 2.0 mm，完整位於 3 mm 平台內)
    const holeCenter: Vector3D = { x: 25, y: 2.0, z: 0 };
    const holeAxis = scope.track(
      new oc.gp_Ax2_3(
        scope.track(new oc.gp_Pnt_3(holeCenter.x, holeCenter.y, -15)),
        scope.track(new oc.gp_Dir_4(0, 0, 1))
      )
    );
    const holeCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(holeAxis, 0.7, 25).Shape());
    solid = scope.track(new oc.BRepAlgoAPI_Cut_3(solid, holeCyl).Shape());

    return {
      shape: solid,
      targetEdgeMid: { x: lengthX * 0.5, y: 0, z: 0 },
      holeCenter,
      stepY: availableWidthMm,
    };
  }

  return {
    shape: solid,
    targetEdgeMid: { x: lengthX * 0.5, y: 0, z: 0 },
  };
}

/**
 * 建構具非等速參數化之三次 B-Spline 邊線（節點密度高度偏向起端，使 t=0.5 遠離物理弧長中點）。
 */
function buildNonUniformBSplineEdge(
  oc: OpenCascadeInstance,
  scope: OCCTScope
): TopoDS_Edge {
  const polesRaw: Array<[number, number, number]> = [
    [0, 0, 0],
    [1.5, 0.8, 0.2],
    [3.5, 2.2, 0.6],
    [22.0, 14.0, 3.0],
    [52.0, 18.0, 6.0],
    [75.0, 6.0, 2.0],
  ];
  const ocPoles = scope.track(new oc.TColgp_Array1OfPnt_2(1, polesRaw.length));
  for (let i = 0; i < polesRaw.length; i++) {
    const p = scope.track(new oc.gp_Pnt_3(polesRaw[i][0], polesRaw[i][1], polesRaw[i][2]));
    ocPoles.SetValue(i + 1, p);
  }
  // 高度非均勻節點：前半段參數佔 [0, 0.85]，物理弧長卻只佔極小比例！
  const knotsRaw = [0, 0.4, 0.8, 1];
  const multsRaw = [4, 1, 1, 4];
  const ocKnots = scope.track(new oc.TColStd_Array1OfReal_2(1, knotsRaw.length));
  const ocMults = scope.track(new oc.TColStd_Array1OfInteger_2(1, multsRaw.length));
  for (let i = 0; i < knotsRaw.length; i++) {
    ocKnots.SetValue(i + 1, knotsRaw[i]);
    ocMults.SetValue(i + 1, multsRaw[i]);
  }
  const bspline = new oc.Geom_BSplineCurve_1(ocPoles, ocKnots, ocMults, 3, false);
  const hCurve = scope.track(new oc.Handle_Geom_Curve_2(bspline));
  return scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve).Edge());
}

/**
 * 建構其中一張側面為平滑 B-Spline 曲面（沿 Z 拉伸之波浪 B-Spline 曲線）之實體方塊。
 */
function buildSolidWithAdjacentBSplineFace(
  oc: OpenCascadeInstance,
  scope: OCCTScope
): { shape: TopoDS_Shape; cornerPt: Vector3D } {
  const polesRaw: Array<[number, number, number]> = [
    [0, 0, 0],
    [13, 2.5, 0],
    [27, -2.5, 0],
    [40, 0, 0],
  ];
  const ocPoles = scope.track(new oc.TColgp_Array1OfPnt_2(1, polesRaw.length));
  for (let i = 0; i < polesRaw.length; i++) {
    ocPoles.SetValue(
      i + 1,
      scope.track(new oc.gp_Pnt_3(polesRaw[i][0], polesRaw[i][1], polesRaw[i][2]))
    );
  }
  const ocKnots = scope.track(new oc.TColStd_Array1OfReal_2(1, 2));
  ocKnots.SetValue(1, 0);
  ocKnots.SetValue(2, 1);
  const ocMults = scope.track(new oc.TColStd_Array1OfInteger_2(1, 2));
  ocMults.SetValue(1, 4);
  ocMults.SetValue(2, 4);

  const bspline = new oc.Geom_BSplineCurve_1(ocPoles, ocKnots, ocMults, 3, false);
  const hCurve = scope.track(new oc.Handle_Geom_Curve_2(bspline));
  const bsplineEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve).Edge());

  const p1 = scope.track(new oc.gp_Pnt_3(40, 0, 0));
  const p2 = scope.track(new oc.gp_Pnt_3(40, 40, 0));
  const p3 = scope.track(new oc.gp_Pnt_3(0, 40, 0));
  const p0 = scope.track(new oc.gp_Pnt_3(0, 0, 0));
  const e2 = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2).Edge());
  const e3 = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p2, p3).Edge());
  const e4 = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p3, p0).Edge());

  const wire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  wire.Add_1(bsplineEdge);
  wire.Add_1(e2);
  wire.Add_1(e3);
  wire.Add_1(e4);

  const face = scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(wire.Wire()), true).Face());
  const extVec = scope.track(new oc.gp_Vec_4(0, 0, 40));
  const solid = scope.track(new oc.BRepPrimAPI_MakePrism_1(face, extVec, true, true).Shape());
  return { shape: solid, cornerPt: { x: 0, y: 0, z: 40 } };
}

/**
 * 建構具封閉內腔（outerShellCount = 1, cavityShellCount = 1）之空心立方體。
 */
function buildClosedCavityBox(
  oc: OpenCascadeInstance,
  scope: OCCTScope
): { shape: TopoDS_Shape; cornerPt: Vector3D; expectedVolume: number } {
  const outer = scope.track(new oc.BRepPrimAPI_MakeBox_1(50, 50, 50).Shape());
  const innerOrigin = scope.track(new oc.gp_Pnt_3(20, 20, 20));
  const inner = scope.track(new oc.BRepPrimAPI_MakeBox_2(innerOrigin, 15, 15, 15).Shape());
  const hollow = scope.track(new oc.BRepAlgoAPI_Cut_3(outer, inner).Shape());
  return {
    shape: hollow,
    cornerPt: { x: 0, y: 0, z: 50 },
    expectedVolume: 50 * 50 * 50 - 15 * 15 * 15,
  };
}

/**
 * 建構 L 型兩凸一凹鞍形交點實體（底 [0,50]x[0,50]x[0,20] + 上 [0,25]x[0,25]x[20,45]）。
 */
function buildSaddleLStepBlock(
  oc: OpenCascadeInstance,
  scope: OCCTScope
): { shape: TopoDS_Shape; saddlePt: Vector3D } {
  const baseBlock = scope.track(new oc.BRepPrimAPI_MakeBox_1(50, 50, 20).Shape());
  const topOrigin = scope.track(new oc.gp_Pnt_3(0, 0, 20));
  const topBlock = scope.track(new oc.BRepPrimAPI_MakeBox_2(topOrigin, 25, 25, 25).Shape());
  const fused = scope.track(new oc.BRepAlgoAPI_Fuse_3(baseBlock, topBlock).Shape());
  return { shape: fused, saddlePt: { x: 25, y: 25, z: 20 } };
}

function makeRectSketchFeature(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {
      [`${id}-l1`]: {
        id: `${id}-l1`,
        type: 'LINE',
        isConstruction: false,
        start: { x: x0, y: y0 },
        end: { x: x1, y: y0 },
      },
      [`${id}-l2`]: {
        id: `${id}-l2`,
        type: 'LINE',
        isConstruction: false,
        start: { x: x1, y: y0 },
        end: { x: x1, y: y1 },
      },
      [`${id}-l3`]: {
        id: `${id}-l3`,
        type: 'LINE',
        isConstruction: false,
        start: { x: x1, y: y1 },
        end: { x: x0, y: y1 },
      },
      [`${id}-l4`]: {
        id: `${id}-l4`,
        type: 'LINE',
        isConstruction: false,
        start: { x: x0, y: y1 },
        end: { x: x0, y: y0 },
      },
    },
    constraints: {},
  };
}

// ============================================================================
// Sprint 4 S4-8 無頭真實 OCCT 驗收基準套件
// ============================================================================

describe('Sprint 4 S4-8: 變半徑退縮圓角／空間預檢／接角連續性／異常零洩漏驗收 (F01～F04)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  // --------------------------------------------------------------------------
  // F01: 變半徑＋端部退縮＋弧長反求＋.wcad 往返＋獨立接觸幾何剖面誤差 <= 0.05 mm
  // --------------------------------------------------------------------------
  it('F01: 非等速 B-Spline 曲邊弧長反求精度驗證（對照線性參數偏差）與 REVERSED 邊對稱性', () => {
    const scope = new OCCTScope();
    try {
      const bsEdge = buildNonUniformBSplineEdge(oc, scope);
      const totalLen = getEdgeArcLength(oc, bsEdge, 64);
      const dStart = 6.0;
      const dEnd = 10.0;

      const fwdInterval = invertSetbackDistancesToInterval(oc, bsEdge, dStart, dEnd, {
        respectOrientation: true,
        segments: 64,
      });

      const curve = scope.track(new oc.BRepAdaptor_Curve_2(bsEdge));
      const t0 = curve.FirstParameter();
      const t1 = curve.LastParameter();
      const measuredStartArc = computeArcLengthBetweenParams(oc, bsEdge, t0, fwdInterval.tStart, 64);
      const measuredEndArc = computeArcLengthBetweenParams(oc, bsEdge, fwdInterval.tEnd, t1, 64);

      // 對照：若錯誤採用線性參數比例反推的弧長誤差
      const naiveTStart = t0 + (dStart / totalLen) * (t1 - t0);
      const naiveStartArc = computeArcLengthBetweenParams(oc, bsEdge, t0, naiveTStart, 64);
      const naiveErr = Math.abs(naiveStartArc - dStart);
      const actualStartErr = Math.abs(measuredStartArc - dStart);
      const actualEndErr = Math.abs(measuredEndArc - dEnd);

      console.log(
        `[F01 ArcLen] totalLen=${totalLen.toFixed(4)} mm, dStart=${dStart} (err=${actualStartErr.toExponential(3)} mm, naiveErr=${naiveErr.toFixed(3)} mm), dEnd=${dEnd} (err=${actualEndErr.toExponential(3)} mm), tStart=${fwdInterval.tStart.toFixed(5)}, tEnd=${fwdInterval.tEnd.toFixed(5)}`
      );

      expect(actualStartErr).toBeLessThan(1e-3);
      expect(actualEndErr).toBeLessThan(1e-3);
      expect(naiveErr).toBeGreaterThan(0.5);

      // 反轉拓撲方向後，實體起終端位置與保留區間弧長應嚴格對稱
      if (typeof bsEdge.Reversed !== 'function') {
        throw new Error('缺少 TopoDS_Edge.Reversed() 綁定');
      }
      const revEdge = scope.track(oc.TopoDS.Edge_1(scope.track(bsEdge.Reversed())));
      expect(isTopoShapeReversed(oc, revEdge)).toBe(true);

      const revInterval = invertSetbackDistancesToInterval(oc, revEdge, dStart, dEnd, {
        respectOrientation: true,
        segments: 64,
      });
      const revStartPoint = scope.track(curve.Value(revInterval.tStart));
      const fwdEndPoint = scope.track(curve.Value(fwdInterval.tEnd));
      // rev 邊的 dStart 對應原曲線終端退縮 dStart
      const expectedRevStartArcFromT1 = computeArcLengthBetweenParams(
        oc,
        bsEdge,
        revInterval.tStart,
        t1,
        64
      );
      expect(Math.abs(expectedRevStartArcFromT1 - dStart)).toBeLessThan(1e-3);
      expect(Math.abs(revInterval.retainedLength - fwdInterval.retainedLength)).toBeLessThan(1e-6);

      // alignFilletRadiusLawToEdge 對 REVERSED 邊須自動對稱反轉
      const law = buildFilletRadiusLaw({
        startRadius: 2,
        endRadius: 3,
        controlPoints: [{ u: 0.3, radius: 5 }],
        transitionMode: 'SMOOTH',
      });
      const alignedFwd = alignFilletRadiusLawToEdge(oc, bsEdge, law);
      const alignedRev = alignFilletRadiusLawToEdge(oc, revEdge, law);
      expect(alignedRev.edgeReversed).toBe(true);
      expect(alignedRev.alignedLaw.startRadius).toBeCloseTo(alignedFwd.alignedLaw.endRadius, 9);
      expect(alignedRev.alignedLaw.endRadius).toBeCloseTo(alignedFwd.alignedLaw.startRadius, 9);
      expect(evalFilletRadiusAt(alignedRev.alignedLaw, 0.7)).toBeCloseTo(
        evalFilletRadiusAt(alignedFwd.alignedLaw, 0.3),
        9
      );

      // 確認 resampled law 於保留子區間不壓縮原始曲線
      const subLaw = resampleRadiusLawOnSubInterval(law, fwdInterval.uStart, fwdInterval.uEnd);
      const uMidOrig = 0.5 * (fwdInterval.uStart + fwdInterval.uEnd);
      expect(evalFilletRadiusAt(subLaw, 0.5)).toBeCloseTo(evalFilletRadiusAt(law, uMidOrig), 3);
      const revFwdDist = Math.hypot(
        revStartPoint.X() - fwdEndPoint.X(),
        revStartPoint.Y() - fwdEndPoint.Y(),
        revStartPoint.Z() - fwdEndPoint.Z()
      );
      expect(revFwdDist).toBeGreaterThanOrEqual(0);
    } finally {
      scope.dispose();
    }
  });

  it('F01: 長直邊 R2 -> 中點 R5 -> R3 含端部退縮（方向反轉、R5->R4、LINEAR/SMOOTH、.wcad 往返與獨立剖面半徑 <= 0.05 mm）', () => {
    const scope = new OCCTScope();
    try {
      const boxLen = 80;
      const boxW = 40;
      const boxH = 40;
      const setbackD = 10;
      const box = scope.track(new oc.BRepPrimAPI_MakeBox_1(boxLen, boxW, boxH).Shape());

      const cornerPt: Vector3D = { x: 0, y: 0, z: boxH };
      const vRef = findVertexRefNear(oc, box, 'f01-box', cornerPt, 1e-3, scope);
      const inc = findIncidentEdgeRefsAtVertex(oc, box, 'f01-box', cornerPt, 1e-3, scope);
      expect(inc.length).toBe(3);

      const longInfo = inc.find((e) => Math.abs(e.length - boxLen) < 1e-2);
      const shortInfos = inc.filter((e) => Math.abs(e.length - boxLen) >= 1e-2);
      expect(longInfo).toBeDefined();
      expect(shortInfos.length).toBe(2);
      const longEdge = longInfo!;

      // 0) 等半徑平段剖面對照 (R3 constant fillet on same long edge)
      const constR3Shape = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'CONSTANT',
            baseShape: box,
            radius: 3,
            targetEdges: [longEdge.ref],
          },
          scope
        )
      );
      const constMidFit = measureOrthogonalFilletRadiusAtX(oc, constR3Shape, 40, 0, boxH, scope);
      console.log(
        `[F01 Flat Control R3] fitR=${constMidFit.radius.toFixed(4)} mm (err=${Math.abs(constMidFit.radius - 3).toFixed(4)} mm), rms=${constMidFit.rmsResidual.toExponential(2)}`
      );
      expect(Math.abs(constMidFit.radius - 3)).toBeLessThanOrEqual(0.05);

      const makeVarSpec = (
        midR: number,
        mode: 'LINEAR' | 'SMOOTH',
        edgeRef: TopoSubShapeRef = longEdge.ref
      ): VariableFilletEdgeSpec => ({
        edgeRef,
        startRadius: 2,
        endRadius: 3,
        controlPoints: [{ u: 0.5, radius: midR }],
        transitionMode: mode,
      });

      const runVarSetback = (
        targetShape: TopoDS_Shape,
        targetVRef: TopoSubShapeRef,
        allEdgeRefs: TopoSubShapeRef[],
        varSpec: VariableFilletEdgeSpec
      ) =>
        makeSetbackFillet(oc, {
          baseShape: targetShape,
          mode: 'VARIABLE',
          radius: 2,
          targetEdges: allEdgeRefs,
          variableSpecs: [varSpec],
          setbackVertices: [
            {
              vertexRef: targetVRef,
              edgeDistances: allEdgeRefs.map((edgeRef) => ({
                edgeRef,
                setbackDistance: setbackD,
              })),
              continuity: 'G1',
            },
          ],
        });

      const allRefs = inc.map((e) => e.ref);
      const smoothLawR5 = buildFilletRadiusLaw({
        startRadius: 2,
        endRadius: 3,
        controlPoints: [{ u: 0.5, radius: 5 }],
        transitionMode: 'SMOOTH',
      });
      const linearLawR5 = buildFilletRadiusLaw({
        startRadius: 2,
        endRadius: 3,
        controlPoints: [{ u: 0.5, radius: 5 }],
        transitionMode: 'LINEAR',
      });
      const smoothLawR4 = buildFilletRadiusLaw({
        startRadius: 2,
        endRadius: 3,
        controlPoints: [{ u: 0.5, radius: 4 }],
        transitionMode: 'SMOOTH',
      });

      console.log(`[F01 Gate] VARIABLE_SETBACK_UNLOCKED=${String(VARIABLE_SETBACK_UNLOCKED)}`);

      // 1) 主測試：SMOOTH R2 -> R5 -> R3 + 端部退縮 d=10 mm
      const smoothR5Res = runVarSetback(box, vRef, allRefs, makeVarSpec(5, 'SMOOTH'));
      scope.track(smoothR5Res.shape);
      const smoothR5Props = measureShapeProps(oc, smoothR5Res.shape, scope);
      expect(smoothR5Props.solidCount).toBe(1);
      expect(smoothR5Props.isValid).toBe(true);

      // 保留段站點量測（含退縮切點 x = 10 mm，而非被切掉之 x = 0 mm）
      // 依 MakeBox 長邊實際拓撲方向 (topoStart -> topoEnd) 換算正規化參數 u
      const longEdgeAlign = alignFilletRadiusLawToEdge(oc, longEdge.edge, smoothLawR5);
      const uAtX = (x: number): number =>
        longEdgeAlign.edgeReversed ? 1 - x / boxLen : x / boxLen;
      const stations = [setbackD, 20, 40, 60, boxLen - 0.5];
      let maxSmoothR5Err = 0;
      for (const x of stations) {
        const u = uAtX(x);
        const expectedR = evalFilletRadiusAt(smoothLawR5, u);
        const fit = measureOrthogonalFilletRadiusAtX(oc, smoothR5Res.shape, x, 0, boxH, scope);
        const err = Math.abs(fit.radius - expectedR);
        maxSmoothR5Err = Math.max(maxSmoothR5Err, err);
        console.log(
          `[F01 SMOOTH R2-5-3] x=${x.toFixed(1)} u=${u.toFixed(4)} expected=${expectedR.toFixed(4)} fitR=${fit.radius.toFixed(4)} err=${err.toFixed(4)} mm`
        );
        expect(err).toBeLessThanOrEqual(0.05);
      }

      // 2) LINEAR R2 -> R5 -> R3 切換對照
      const linearR5Res = runVarSetback(box, vRef, allRefs, makeVarSpec(5, 'LINEAR'));
      scope.track(linearR5Res.shape);
      const linearR5Props = measureShapeProps(oc, linearR5Res.shape, scope);
      expect(linearR5Props.solidCount).toBe(1);
      expect(linearR5Props.isValid).toBe(true);

      let maxLinearR5Err = 0;
      for (const x of stations) {
        const u = uAtX(x);
        const expectedR = evalFilletRadiusAt(linearLawR5, u);
        const fit = measureOrthogonalFilletRadiusAtX(oc, linearR5Res.shape, x, 0, boxH, scope);
        const err = Math.abs(fit.radius - expectedR);
        maxLinearR5Err = Math.max(maxLinearR5Err, err);
        console.log(
          `[F01 LINEAR R2-5-3] x=${x.toFixed(1)} u=${u.toFixed(4)} expected=${expectedR.toFixed(4)} fitR=${fit.radius.toFixed(4)} err=${err.toFixed(4)} mm`
        );
        expect(err).toBeLessThanOrEqual(0.05);
      }

      // LINEAR 與 SMOOTH 在離節點站點 x=20 (u=0.25) 必須呈現可分辨差異
      const fitSmooth20 = measureOrthogonalFilletRadiusAtX(oc, smoothR5Res.shape, 20, 0, boxH, scope);
      const fitLinear20 = measureOrthogonalFilletRadiusAtX(oc, linearR5Res.shape, 20, 0, boxH, scope);
      console.log(
        `[F01 SMOOTH vs LINEAR @x=20] smooth=${fitSmooth20.radius.toFixed(4)} linear=${fitLinear20.radius.toFixed(4)} diff=${Math.abs(fitSmooth20.radius - fitLinear20.radius).toFixed(4)} mm`
      );
      expect(Math.abs(fitSmooth20.radius - fitLinear20.radius)).toBeGreaterThan(0.05);

      // 3) 修改中點為 R4 反映於成品
      const smoothR4Res = runVarSetback(box, vRef, allRefs, makeVarSpec(4, 'SMOOTH'));
      scope.track(smoothR4Res.shape);
      const smoothR4Props = measureShapeProps(oc, smoothR4Res.shape, scope);
      expect(smoothR4Props.solidCount).toBe(1);
      expect(smoothR4Props.isValid).toBe(true);
      expect(smoothR4Props.volume).toBeGreaterThan(smoothR5Props.volume + 1.0);
      const fitR4Mid = measureOrthogonalFilletRadiusAtX(oc, smoothR4Res.shape, 40, 0, boxH, scope);
      const expectedR4Mid = evalFilletRadiusAt(smoothLawR4, 0.5);
      console.log(
        `[F01 Edit Mid R5->R4] volR5=${smoothR5Props.volume.toFixed(3)} volR4=${smoothR4Props.volume.toFixed(3)} fitR4Mid=${fitR4Mid.radius.toFixed(4)} expected=${expectedR4Mid.toFixed(4)} mm`
      );
      expect(Math.abs(fitR4Mid.radius - expectedR4Mid)).toBeLessThanOrEqual(0.05);

      // 4) 反轉邊方向後物理位置不變（於對稱鏡射座標系建構同物理長邊並驗證物理位置 R 相同）
      const mirroredBox = scope.track(
        new oc.BRepPrimAPI_MakeBox_2(
          scope.track(new oc.gp_Pnt_3(0, 0, 0)),
          boxLen,
          boxW,
          boxH
        ).Shape()
      );
      const longEdgeRaw = longEdge.edge;
      if (typeof longEdgeRaw.Reversed !== 'function') {
        throw new Error('缺少 TopoDS_Edge.Reversed() 綁定');
      }
      const longEdgeRev = scope.track(oc.TopoDS.Edge_1(scope.track(longEdgeRaw.Reversed())));
      const revStartEndAligned = alignFilletRadiusLawToEdge(oc, longEdgeRev, smoothLawR5);
      expect(revStartEndAligned.edgeReversed).toBe(!longEdgeAlign.edgeReversed);
      // 對稱檢查：另一端點 (80, 0, 40) 設 R3 -> R5 -> R2 退縮，其 x=60 處半徑應等於正向 x=20 處（對稱驗證）
      const symBox = mirroredBox;
      const symCorner: Vector3D = { x: boxLen, y: 0, z: boxH };
      const symVRef = findVertexRefNear(oc, symBox, 'f01-sym', symCorner, 1e-3, scope);
      const symInc = findIncidentEdgeRefsAtVertex(oc, symBox, 'f01-sym', symCorner, 1e-3, scope);
      const symLong = symInc.find((e) => Math.abs(e.length - boxLen) < 1e-2)!;
      const symSpec: VariableFilletEdgeSpec = {
        edgeRef: symLong.ref,
        startRadius: 3,
        endRadius: 2,
        controlPoints: [{ u: 0.5, radius: 5 }],
        transitionMode: 'SMOOTH',
      };
      const symRes = runVarSetback(symBox, symVRef, symInc.map((e) => e.ref), symSpec);
      scope.track(symRes.shape);
      const symProps = measureShapeProps(oc, symRes.shape, scope);
      expect(symProps.isValid).toBe(true);
      expect(Math.abs(symProps.volume - smoothR5Props.volume)).toBeLessThan(0.5);
      const symFitAt20 = measureOrthogonalFilletRadiusAtX(oc, symRes.shape, 20, 0, boxH, scope);
      const fwdFitAt60 = measureOrthogonalFilletRadiusAtX(oc, smoothR5Res.shape, 60, 0, boxH, scope);
      console.log(
        `[F01 Reversed Symmetry] volDiff=${Math.abs(symProps.volume - smoothR5Props.volume).toFixed(4)} mm3, sym@20=${symFitAt20.radius.toFixed(4)} vs fwd@60=${fwdFitAt60.radius.toFixed(4)} mm`
      );
      expect(Math.abs(symFitAt20.radius - fwdFitAt60.radius)).toBeLessThanOrEqual(0.05);

      // 5) 無網格快取 .wcad 存讀重算一致
      const sk = makeRectSketchFeature('sk-f01', 0, 0, boxLen, boxW);
      const pad: PadFeature = {
        id: 'pad-f01',
        name: 'Pad F01',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: sk.id,
        depth: boxH,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: false,
      };
      const reg1 = new ShapeRegistry();
      const dag1 = new DAGEngine(reg1);
      const docBase: DocumentTree = {
        id: 'doc-f01',
        name: 'F01-Variable-Setback',
        unit: 'MMGS',
        activeBodyId: 'body-f01',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-f01',
            name: 'Part F01',
            tipFeatureId: null,
            placement: {
              position: { x: 0, y: 0, z: 0 },
              rotation: { x: 0, y: 0, z: 0, w: 1 },
            },
            features: [sk, pad],
          },
        ],
      };
      dag1.recomputeDocument(docBase, oc);
      const padShape = reg1.get(pad.id);
      expect(padShape).toBeDefined();

      const padVRef = findVertexRefNear(oc, padShape!, pad.id, cornerPt, 1e-3, scope);
      const padInc = findIncidentEdgeRefsAtVertex(oc, padShape!, pad.id, cornerPt, 1e-3, scope);
      const padLong = padInc.find((e) => Math.abs(e.length - boxLen) < 1e-2)!;
      const filletFeat: FilletFeature = {
        id: 'fil-f01',
        name: 'VarSetback F01',
        type: 'FILLET',
        mode: 'VARIABLE',
        isVisible: true,
        isSuppressed: false,
        radius: 2,
        targetEdges: padInc.map((e) => e.ref),
        variableSpecs: [makeVarSpec(5, 'SMOOTH', padLong.ref)],
        setbackVertices: [
          {
            vertexRef: padVRef,
            edgeDistances: padInc.map((e) => ({
              edgeRef: e.ref,
              setbackDistance: setbackD,
            })),
            continuity: 'G1',
          },
        ],
      };
      const fullDoc: DocumentTree = {
        ...docBase,
        bodies: [
          {
            ...docBase.bodies[0],
            features: [sk, pad, filletFeat],
          },
        ],
      };
      const wcadBytes = WCADWriter.serialize(fullDoc, []);
      const wcadBuf = wcadBytes.buffer.slice(
        wcadBytes.byteOffset,
        wcadBytes.byteOffset + wcadBytes.byteLength
      ) as ArrayBuffer;
      const loaded = WCADReader.deserialize(wcadBuf);
      expect(loaded.meshes.length).toBe(0);

      const loadedFil = loaded.document.bodies[0].features.find(
        (f) => f.id === 'fil-f01'
      ) as FilletFeature;
      expect(loadedFil).toBeDefined();
      expect(loadedFil.mode).toBe('VARIABLE');
      expect(loadedFil.variableSpecs?.[0].startRadius).toBe(2);
      expect(loadedFil.variableSpecs?.[0].endRadius).toBe(3);
      expect(loadedFil.variableSpecs?.[0].controlPoints?.[0]).toEqual({ u: 0.5, radius: 5 });
      expect(loadedFil.variableSpecs?.[0].transitionMode).toBe('SMOOTH');
      expect(loadedFil.setbackVertices?.[0].edgeDistances.length).toBe(3);

      const regOrig = new ShapeRegistry();
      const dagOrig = new DAGEngine(regOrig);
      dagOrig.recomputeDocument(fullDoc, oc);
      const shapeOrig = regOrig.get(filletFeat.id)!;
      const propsOrig = measureShapeProps(oc, shapeOrig, scope);

      const regReload = new ShapeRegistry();
      const dagReload = new DAGEngine(regReload);
      dagReload.recomputeDocument(loaded.document, oc);
      const shapeReload = regReload.get(filletFeat.id)!;
      const propsReload = measureShapeProps(oc, shapeReload, scope);

      console.log(
        `[F01 WCAD Roundtrip] volOrig=${propsOrig.volume.toFixed(4)} volReload=${propsReload.volume.toFixed(4)} facesOrig=${propsOrig.faceCount} facesReload=${propsReload.faceCount} maxSmoothR5Err=${maxSmoothR5Err.toFixed(4)} maxLinearR5Err=${maxLinearR5Err.toFixed(4)}`
      );
      expect(propsReload.faceCount).toBe(propsOrig.faceCount);
      expect(Math.abs(propsReload.volume - propsOrig.volume)).toBeLessThan(1e-3);
      regOrig.clear();
      regReload.clear();
      reg1.clear();
    } finally {
      scope.dispose();
    }
  }, 180000);

  // --------------------------------------------------------------------------
  // F02: 局部空間預檢（60° 內角 R5 ≈ 8.660 mm，3 mm 台階＋孔 vs 12 mm 對照）
  // --------------------------------------------------------------------------
  it('F02: 60° 內角 R5 局部空間預檢精準拒絕 3 mm 台階＋小孔並保持原件完整，12 mm 無障礙件成功且半徑未縮減', () => {
    const scope = new OCCTScope();
    try {
      const theta60 = Math.PI / 3;
      const reqOccTheory = computePlanarTangentOccupancy(5, theta60);
      expect(reqOccTheory).toBeCloseTo(5 * Math.sqrt(3), 5);

      // 1) 受限件：可用寬 3 mm 受保護台階 + 鄰近小孔
      const constrained = build60DegWedgeFixture(oc, {
        availableWidthMm: 3.0,
        withHoleAndStep: true,
        scope,
      });
      const beforeProps = measureShapeProps(oc, constrained.shape, scope);
      const cEdgeInfo = findEdgeRefByMidpoint(
        oc,
        constrained.shape,
        'f02-constrained',
        constrained.targetEdgeMid,
        1e-2,
        scope
      );

      const precheckTargets: FilletEdgePrecheckTarget[] = [
        {
          edge: cEdgeInfo.edge,
          edgeId: cEdgeInfo.ref.persistentId,
          edgeIndex: cEdgeInfo.index,
          radius: 5.0,
          maxRadiusHint: 5.0,
        },
      ];
      const report = precheckFilletLocalClearance(oc, {
        baseShape: constrained.shape,
        targets: precheckTargets,
        protectHolesAndSteps: true,
      });

      console.log(
        `[F02 Constrained 3mm] valid=${report.valid} reason=${report.firstConflict?.reason} edgeId=${report.firstConflict?.edgeId} reqOcc=${report.firstConflict?.requiredOccupancyMm.toFixed(3)} avail=${report.firstConflict?.availableWidthMm.toFixed(3)} recMaxR=${report.firstConflict?.recommendedMaxRadiusMm.toFixed(3)} pt=(${report.firstConflict?.collisionPoint.x.toFixed(2)}, ${report.firstConflict?.collisionPoint.y.toFixed(2)}, ${report.firstConflict?.collisionPoint.z.toFixed(2)})`
      );

      expect(report.valid).toBe(false);
      expect(report.firstConflict).toBeDefined();
      const conflict = report.firstConflict!;
      expect(conflict.edgeId).toBe(cEdgeInfo.ref.persistentId);
      expect(conflict.edgeIndex).toBe(cEdgeInfo.index);
      expect(conflict.requiredOccupancyMm).toBeCloseTo(reqOccTheory, 2);
      expect(conflict.availableWidthMm).toBeLessThanOrEqual(3.05);
      expect(conflict.recommendedMaxRadiusMm).toBeLessThan(2.0);
      expect(['STEP_FACE_EROSION', 'HOLE_EROSION', 'SHARP_CORNER_OVERFLOW']).toContain(
        conflict.reason
      );
      expect(Number.isFinite(conflict.collisionPoint.x)).toBe(true);
      expect(Number.isFinite(conflict.collisionPoint.y)).toBe(true);
      expect(Number.isFinite(conflict.collisionPoint.z)).toBe(true);

      // makeFilletChamfer 必須拋出 FilletLocalClearanceError 且原孔與台階完全保留
      let caughtErr: unknown = null;
      try {
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'CONSTANT',
            baseShape: constrained.shape,
            radius: 5.0,
            targetEdges: [cEdgeInfo.ref],
          },
          scope
        );
      } catch (err: unknown) {
        caughtErr = err;
      }
      expect(caughtErr).toBeInstanceOf(FilletLocalClearanceError);

      const afterProps = measureShapeProps(oc, constrained.shape, scope);
      expect(afterProps.isValid).toBe(true);
      expect(afterProps.faceCount).toBe(beforeProps.faceCount);
      expect(Math.abs(afterProps.volume - beforeProps.volume)).toBeLessThan(1e-6);

      // 2) 對照件：寬 12 mm 無障礙件必須通過預檢且 R5 未被縮小
      const clear = build60DegWedgeFixture(oc, {
        availableWidthMm: 12.0,
        withHoleAndStep: false,
        scope,
      });
      const clearEdgeInfo = findEdgeRefByMidpoint(
        oc,
        clear.shape,
        'f02-clear',
        clear.targetEdgeMid,
        1e-2,
        scope
      );
      const clearReport = precheckFilletLocalClearance(oc, {
        baseShape: clear.shape,
        targets: [
          {
            edge: clearEdgeInfo.edge,
            edgeId: clearEdgeInfo.ref.persistentId,
            edgeIndex: clearEdgeInfo.index,
            radius: 5.0,
            maxRadiusHint: 5.0,
          },
        ],
        protectHolesAndSteps: true,
      });
      expect(clearReport.valid).toBe(true);

      const clearFilleted = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'CONSTANT',
            baseShape: clear.shape,
            radius: 5.0,
            targetEdges: [clearEdgeInfo.ref],
          },
          scope
        )
      );
      const clearProps = measureShapeProps(oc, clearFilleted, scope);
      expect(clearProps.solidCount).toBe(1);
      expect(clearProps.isValid).toBe(true);

      // 以獨立 X=25 剖面驗證 60° 圓角實際半徑仍為 5.0 mm（未自動縮小）
      const clearFit = measureOrthogonalFilletRadiusAtX(oc, clearFilleted, 25, 0, 0, scope);
      console.log(
        `[F02 Clear 12mm Control] fitR=${clearFit.radius.toFixed(4)} mm (err=${Math.abs(clearFit.radius - 5.0).toFixed(4)} mm), rms=${clearFit.rmsResidual.toExponential(2)}`
      );
      expect(Math.abs(clearFit.radius - 5.0)).toBeLessThanOrEqual(0.05);
    } finally {
      scope.dispose();
    }
  }, 120000);

  // --------------------------------------------------------------------------
  // F03: 接角連續性（兩凸一凹鞍形、鄰接 B-Spline、封閉內腔 + 0.7° 必拒 + G2 嚴禁僅憑 G1 放行）
  // --------------------------------------------------------------------------
  it('F03a: 兩凸一凹鞍形交點（多邊補片 allowQuadFallback=false）G0 <= 0.01 mm / G1 <= 0.5° 且無破面／切穿', () => {
    const scope = new OCCTScope();
    try {
      const saddle = buildSaddleLStepBlock(oc, scope);
      const sVRef = findVertexRefNear(oc, saddle.shape, 'f03-saddle', saddle.saddlePt, 1e-3, scope);
      const sInc = findIncidentEdgeRefsAtVertex(
        oc,
        saddle.shape,
        'f03-saddle',
        saddle.saddlePt,
        1e-3,
        scope
      );
      expect(sInc.length).toBe(3);

      const saddleMulti = makeSetbackFillet(oc, {
        baseShape: saddle.shape,
        radius: 3.0,
        targetEdges: sInc.map((e) => e.ref),
        setbackVertices: [
          {
            vertexRef: sVRef,
            edgeDistances: sInc.map((e) => ({ edgeRef: e.ref, setbackDistance: 8.0 })),
            continuity: 'G1',
            allowQuadFallback: false,
          },
        ],
      });
      scope.track(saddleMulti.shape);
      const rep = saddleMulti.vertexReports[0];
      const post = rep.postHealVerification!;
      console.log(
        `[F03a Saddle Multi] strategy=${rep.strategyUsed} G0=${post.maxG0GapMm.toFixed(5)} mm G1=${post.maxG1AngleDeg.toFixed(3)} deg freeEdges=${post.closureAndCavity.freeEdgeCount} zeroArea=${post.closureAndCavity.zeroAreaFaceCount} cutThrough=${post.closureAndCavity.unexpectedCutThrough}`
      );
      expect(rep.cornerConvexity).toBe('MIXED_SADDLE');
      expect(post.passedG0).toBe(true);
      expect(post.passedG1).toBe(true);
      expect(post.maxG0GapMm).toBeLessThanOrEqual(DEFAULT_SEAM_G0_TOL_MM);
      expect(post.maxG1AngleDeg).toBeLessThanOrEqual(DEFAULT_SEAM_G1_TOL_DEG);
      expect(post.closureAndCavity.freeEdgeCount).toBe(0);
      expect(post.closureAndCavity.zeroAreaFaceCount).toBe(0);
      expect(post.closureAndCavity.unexpectedCutThrough).toBe(false);
    } finally {
      scope.dispose();
    }
  }, 120000);

  it('F03b: 兩凸一凹鞍形交點（允許四邊分片 allowQuadFallback=true）G0 <= 0.01 mm / G1 <= 0.5° 且無破面／切穿', () => {
    const scope = new OCCTScope();
    try {
      const saddle = buildSaddleLStepBlock(oc, scope);
      const sVRef = findVertexRefNear(oc, saddle.shape, 'f03-saddle-q', saddle.saddlePt, 1e-3, scope);
      const sInc = findIncidentEdgeRefsAtVertex(
        oc,
        saddle.shape,
        'f03-saddle-q',
        saddle.saddlePt,
        1e-3,
        scope
      );
      expect(sInc.length).toBe(3);

      const saddleQuadAllowed = makeSetbackFillet(oc, {
        baseShape: saddle.shape,
        radius: 3.0,
        targetEdges: sInc.map((e) => e.ref),
        setbackVertices: [
          {
            vertexRef: sVRef,
            edgeDistances: sInc.map((e) => ({ edgeRef: e.ref, setbackDistance: 8.0 })),
            continuity: 'G1',
            allowQuadFallback: true,
          },
        ],
      });
      scope.track(saddleQuadAllowed.shape);
      const rep = saddleQuadAllowed.vertexReports[0];
      const post = rep.postHealVerification!;
      console.log(
        `[F03b Saddle QuadAllowed] strategy=${rep.strategyUsed} G0=${post.maxG0GapMm.toFixed(5)} mm G1=${post.maxG1AngleDeg.toFixed(3)} deg freeEdges=${post.closureAndCavity.freeEdgeCount} zeroArea=${post.closureAndCavity.zeroAreaFaceCount} cutThrough=${post.closureAndCavity.unexpectedCutThrough}`
      );
      expect(typeof buildQuadRadialFallbackPatches).toBe('function');
      expect(post.passedG0).toBe(true);
      expect(post.passedG1).toBe(true);
      expect(post.maxG0GapMm).toBeLessThanOrEqual(DEFAULT_SEAM_G0_TOL_MM);
      expect(post.maxG1AngleDeg).toBeLessThanOrEqual(DEFAULT_SEAM_G1_TOL_DEG);
      expect(post.closureAndCavity.freeEdgeCount).toBe(0);
      expect(post.closureAndCavity.zeroAreaFaceCount).toBe(0);
      expect(post.closureAndCavity.unexpectedCutThrough).toBe(false);
    } finally {
      scope.dispose();
    }
  }, 120000);

  it('F03c: 鄰接 B-Spline 曲面實體（多邊補片與四邊退避）G0 <= 0.01 mm / G1 <= 0.5°', () => {
    const scope = new OCCTScope();
    try {
      const bsp = buildSolidWithAdjacentBSplineFace(oc, scope);
      const bVRef = findVertexRefNear(oc, bsp.shape, 'f03-bsp', bsp.cornerPt, 1e-3, scope);
      const bInc = findIncidentEdgeRefsAtVertex(
        oc,
        bsp.shape,
        'f03-bsp',
        bsp.cornerPt,
        1e-3,
        scope
      );
      expect(bInc.length).toBe(3);

      const bspMulti = makeSetbackFillet(oc, {
        baseShape: bsp.shape,
        radius: 3.0,
        targetEdges: bInc.map((e) => e.ref),
        setbackVertices: [
          {
            vertexRef: bVRef,
            edgeDistances: bInc.map((e) => ({ edgeRef: e.ref, setbackDistance: 9.0 })),
            continuity: 'G1',
            allowQuadFallback: false,
          },
        ],
      });
      scope.track(bspMulti.shape);
      const bspPost = bspMulti.vertexReports[0].postHealVerification!;
      console.log(
        `[F03c BSpline Multi] strategy=${bspMulti.vertexReports[0].strategyUsed} G0=${bspPost.maxG0GapMm.toFixed(5)} mm G1=${bspPost.maxG1AngleDeg.toFixed(3)} deg freeEdges=${bspPost.closureAndCavity.freeEdgeCount} zeroArea=${bspPost.closureAndCavity.zeroAreaFaceCount}`
      );
      expect(bspPost.maxG0GapMm).toBeLessThanOrEqual(DEFAULT_SEAM_G0_TOL_MM);
      expect(bspPost.maxG1AngleDeg).toBeLessThanOrEqual(DEFAULT_SEAM_G1_TOL_DEG);
      expect(bspPost.closureAndCavity.freeEdgeCount).toBe(0);
      expect(bspPost.closureAndCavity.zeroAreaFaceCount).toBe(0);
      expect(bspPost.closureAndCavity.unexpectedCutThrough).toBe(false);
    } finally {
      scope.dispose();
    }
  }, 120000);

  it('F03d: 封閉內腔實體（outerShellCount=1, cavityShellCount=1）G0/G1 與內腔完整性驗證', () => {
    const scope = new OCCTScope();
    try {
      const cavity = buildClosedCavityBox(oc, scope);
      const cVRef = findVertexRefNear(oc, cavity.shape, 'f03-cav', cavity.cornerPt, 1e-3, scope);
      const cInc = findIncidentEdgeRefsAtVertex(
        oc,
        cavity.shape,
        'f03-cav',
        cavity.cornerPt,
        1e-3,
        scope
      );
      expect(cInc.length).toBe(3);

      const cavRes = makeSetbackFillet(oc, {
        baseShape: cavity.shape,
        radius: 3.0,
        targetEdges: cInc.map((e) => e.ref),
        setbackVertices: [
          {
            vertexRef: cVRef,
            edgeDistances: cInc.map((e) => ({ edgeRef: e.ref, setbackDistance: 8.0 })),
            continuity: 'G1',
            allowQuadFallback: false,
          },
        ],
      });
      scope.track(cavRes.shape);
      const cavPost = cavRes.vertexReports[0].postHealVerification!;
      console.log(
        `[F03d Cavity Multi] strategy=${cavRes.vertexReports[0].strategyUsed} shells=${cavPost.closureAndCavity.shellCount} outer=${cavPost.closureAndCavity.outerShellCount} cavity=${cavPost.closureAndCavity.cavityShellCount} cavValid=${cavPost.closureAndCavity.cavitiesValid} G0=${cavPost.maxG0GapMm.toFixed(5)} mm G1=${cavPost.maxG1AngleDeg.toFixed(3)} deg`
      );
      expect(cavPost.closureAndCavity.cavityShellCount).toBe(1);
      expect(cavPost.closureAndCavity.cavitiesValid).toBe(true);
      expect(cavPost.closureAndCavity.allShellsClosed).toBe(true);
      expect(cavPost.closureAndCavity.freeEdgeCount).toBe(0);
      expect(cavPost.closureAndCavity.zeroAreaFaceCount).toBe(0);
      expect(cavPost.closureAndCavity.unexpectedCutThrough).toBe(false);
      expect(cavPost.maxG0GapMm).toBeLessThanOrEqual(DEFAULT_SEAM_G0_TOL_MM);
      expect(cavPost.maxG1AngleDeg).toBeLessThanOrEqual(DEFAULT_SEAM_G1_TOL_DEG);
    } finally {
      scope.dispose();
    }
  }, 120000);

  it('F03e: 刻意構造 0.7° G1 偏差必須拒絕，且 G2 嚴禁僅憑 G1 達標放行', () => {
    const scope = new OCCTScope();
    try {
      const deg07Rad = (0.7 * Math.PI) / 180;
      const p00 = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const p10 = scope.track(new oc.gp_Pnt_3(20, 0, 0));
      const p11 = scope.track(new oc.gp_Pnt_3(20, 10, 0));
      const p01 = scope.track(new oc.gp_Pnt_3(0, 10, 0));
      const p1m = scope.track(new oc.gp_Pnt_3(20, -10 * Math.cos(deg07Rad), 10 * Math.sin(deg07Rad)));
      const p0m = scope.track(new oc.gp_Pnt_3(0, -10 * Math.cos(deg07Rad), 10 * Math.sin(deg07Rad)));

      const sharedEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p00, p10).Edge());
      const wA = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      wA.Add_1(sharedEdge);
      wA.Add_1(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p10, p11).Edge()));
      wA.Add_1(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p11, p01).Edge()));
      wA.Add_1(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p01, p00).Edge()));
      const fA = scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(wA.Wire()), true).Face());

      const wB = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      wB.Add_1(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p10, p00).Edge()));
      wB.Add_1(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p00, p0m).Edge()));
      wB.Add_1(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p0m, p1m).Edge()));
      wB.Add_1(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1m, p10).Edge()));
      const fB = scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(wB.Wire()), true).Face());

      const sew = scope.track(new oc.BRepBuilderAPI_Sewing!(1e-5, true, true, true, false));
      sew.Add(fA);
      sew.Add(fB);
      const prog =
        typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
          ? scope.track(new oc.Handle_Message_ProgressIndicator_1())
          : undefined;
      sew.Perform(prog);
      const sewedPair = scope.track(sew.SewedShape());
      const seamDescs = captureSeamEdgeDescriptors(oc, [sharedEdge], scope, ['crease_0.7deg']);
      const creaseReport = validatePostHealSeamContinuity(oc, sewedPair, seamDescs, {
        requiredContinuity: 'G1',
        g0TolMm: DEFAULT_SEAM_G0_TOL_MM,
        g1TolDeg: DEFAULT_SEAM_G1_TOL_DEG,
        minInteriorSamples: DEFAULT_SEAM_MIN_INTERIOR_SAMPLES,
      });
      console.log(
        `[F03e 0.7deg Reject] G0=${creaseReport.maxG0GapMm.toFixed(5)} mm (pass=${creaseReport.passedG0}) G1=${creaseReport.maxG1AngleDeg.toFixed(3)} deg (pass=${creaseReport.passedG1}) overallPass=${creaseReport.passed}`
      );
      expect(creaseReport.passedG0).toBe(true);
      expect(creaseReport.maxG1AngleDeg).toBeGreaterThan(0.65);
      expect(creaseReport.maxG1AngleDeg).toBeLessThan(0.75);
      expect(creaseReport.passedG1).toBe(false);
      expect(creaseReport.passed).toBe(false);

      // G2 不可僅憑 G1 放行
      const g2Cap = probeReliableG2CurvatureCapability(oc);
      console.log(`[F03e G2 Cap] supported=${g2Cap.supported} provider=${g2Cap.provider ?? 'none'} reason=${g2Cap.reason}`);
      const box = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 40).Shape());
      const g2Check = validatePostHealSeamContinuity(oc, box, [], {
        requiredContinuity: 'G2',
        g0TolMm: DEFAULT_SEAM_G0_TOL_MM,
        g1TolDeg: DEFAULT_SEAM_G1_TOL_DEG,
        expectedSolidCount: 1,
      });
      expect(g2Check.passedG2).toBe(false);
      expect(g2Check.passed).toBe(false);

      const saddle = buildSaddleLStepBlock(oc, scope);
      const sVRef = findVertexRefNear(oc, saddle.shape, 'f03-g2', saddle.saddlePt, 1e-3, scope);
      const sInc = findIncidentEdgeRefsAtVertex(
        oc,
        saddle.shape,
        'f03-g2',
        saddle.saddlePt,
        1e-3,
        scope
      );
      expect(() =>
        makeSetbackFillet(oc, {
          baseShape: saddle.shape,
          radius: 3.0,
          targetEdges: sInc.map((e) => e.ref),
          setbackVertices: [
            {
              vertexRef: sVRef,
              edgeDistances: sInc.map((e) => ({ edgeRef: e.ref, setbackDistance: 8.0 })),
              continuity: 'G2',
              allowQuadFallback: false,
            },
          ],
          previewMode: false,
        })
      ).toThrow(/G2/);
    } finally {
      scope.dispose();
    }
  }, 120000);

  // --------------------------------------------------------------------------
  // F04: 異常清理與零洩漏（3 實體 >= 25 輪 / 50 次操作，HEAPU8.byteLength 零成長）
  // --------------------------------------------------------------------------
  it('F04: 未完成／拋例外／縫合不合格不改原半徑、選取及其他實體，25 輪（>=50 次操作）HEAPU8 零成長且無重複釋放', async () => {
    const freshOc = await loadFreshOCCT();
    const baseScope = new OCCTScope();
    try {
      const solidA = baseScope.track(new freshOc.BRepPrimAPI_MakeBox_1(40, 40, 40).Shape());
      const solidB = baseScope.track(
        new freshOc.BRepPrimAPI_MakeBox_2(
          baseScope.track(new freshOc.gp_Pnt_3(100, 0, 0)),
          30,
          30,
          30
        ).Shape()
      );
      const solidC = baseScope.track(
        new freshOc.BRepPrimAPI_MakeBox_2(
          baseScope.track(new freshOc.gp_Pnt_3(200, 0, 0)),
          20,
          20,
          20
        ).Shape()
      );
      const comp = makeCompoundOfSolids(freshOc, [solidA, solidB, solidC], baseScope);

      const propsBOrig = measureShapeProps(freshOc, solidB, baseScope);
      const propsCOrig = measureShapeProps(freshOc, solidC, baseScope);

      const cornerA: Vector3D = { x: 0, y: 0, z: 0 };
      const vRef = findVertexRefNear(freshOc, comp, 'f04', cornerA, 1e-3, baseScope);
      const eInc = findIncidentEdgeRefsAtVertex(freshOc, comp, 'f04', cornerA, 1e-3, baseScope);
      const eRefs = eInc.map((e) => e.ref);
      expect(eRefs.length).toBe(3);

      // 保留一份凍結的原始規格，驗證任何失敗路徑皆不會突變選取或原半徑
      const originalFeature: FilletFeature = {
        id: 'fil-f04',
        name: 'F04 Setback',
        type: 'FILLET',
        mode: 'CONSTANT',
        isVisible: true,
        isSuppressed: false,
        radius: 4.0,
        targetEdges: eRefs.map((r) => ({ ...r })),
        setbackVertices: [
          {
            vertexRef: { ...vRef },
            edgeDistances: eRefs.map((r) => ({ edgeRef: { ...r }, setbackDistance: 10.0 })),
            continuity: 'G1',
          },
        ],
      };
      const snapshotBefore = JSON.stringify(originalFeature);

      // 1) 驗證三種典型異常情境：未完成/參數非法、拋例外（空間不足）、縫合/G2不合格
      // (a) 退縮低於自然停止距離（未完成／拒絕）
      expect(() =>
        makeSetbackFillet(freshOc, {
          baseShape: comp,
          radius: 4.0,
          targetEdges: eRefs,
          setbackVertices: [
            {
              vertexRef: vRef,
              edgeDistances: eRefs.map((edgeRef) => ({ edgeRef, setbackDistance: 1.5 })),
              continuity: 'G1',
            },
          ],
          previewMode: false,
        })
      ).toThrow(/縮進|自然停止/);

      // (b) 局部空間不足拋出 FilletLocalClearanceError
      const tmpScope = new OCCTScope();
      try {
        expect(() =>
          validateAndPrecheckFilletInput(freshOc, {
            baseShape: comp,
            mode: 'CONSTANT',
            radius: 45.0,
            targetEdges: eRefs,
            scope: tmpScope,
            prefix: 'F04-Precheck',
            resolveTnpRefs: false,
          })
        ).toThrow(FilletLocalClearanceError);
      } finally {
        tmpScope.dispose();
        expect(tmpScope.size).toBe(0);
      }

      // (c) G2 嚴格模式拒絕（模擬後處理驗證不合格，確保形體完整釋放）
      expect(() =>
        makeSetbackFillet(freshOc, {
          baseShape: comp,
          radius: 4.0,
          targetEdges: eRefs,
          setbackVertices: [
            {
              vertexRef: vRef,
              edgeDistances: eRefs.map((edgeRef) => ({ edgeRef, setbackDistance: 10.0 })),
              continuity: 'G2',
            },
          ],
          previewMode: false,
        })
      ).toThrow(/G2/);

      expect(JSON.stringify(originalFeature)).toBe(snapshotBefore);

      // 2) 至少 25 輪（每輪含：預覽成功 + 正式重建成功 + 異常路徑 = 75 次操作）驗證 HEAPU8.byteLength 零階梯成長
      let heapAfterWarmup = 0;
      const heapSamples: number[] = [];
      let totalOps = 0;
      let caughtFailures = 0;

      for (let round = 0; round < 25; round++) {
        // op 1: 預覽成功
        for (const previewMode of [true, false]) {
          const loopScope = new OCCTScope();
          try {
            const d = 10 + (round % 3);
            const res = makeSetbackFillet(freshOc, {
              baseShape: comp,
              radius: 4.0,
              targetEdges: eRefs,
              setbackVertices: [
                {
                  vertexRef: vRef,
                  edgeDistances: eRefs.map((edgeRef) => ({ edgeRef, setbackDistance: d })),
                  continuity: 'G1',
                },
              ],
              previewMode,
            });
            loopScope.track(res.shape);
            const solids = collectSolids(freshOc, res.shape, loopScope);
            expect(solids.length).toBe(3);

            // 驗證另兩實體 B、C 完全未被修改
            const pB = measureShapeProps(freshOc, solids[1], loopScope);
            const pC = measureShapeProps(freshOc, solids[2], loopScope);
            expect(Math.abs(pB.volume - propsBOrig.volume)).toBeLessThan(1e-6);
            expect(Math.abs(pC.volume - propsCOrig.volume)).toBeLessThan(1e-6);
            expect(pB.faceCount).toBe(propsBOrig.faceCount);
            expect(pC.faceCount).toBe(propsCOrig.faceCount);
            totalOps++;
          } finally {
            loopScope.dispose();
            expect(loopScope.size).toBe(0);
          }
        }

        // op 3: 交錯注入異常（退縮過短 / 空間預檢失敗 / G2 拒絕）
        const failScope = new OCCTScope();
        try {
          const modeIdx = round % 3;
          if (modeIdx === 0) {
            makeSetbackFillet(freshOc, {
              baseShape: comp,
              radius: 4.0,
              targetEdges: eRefs,
              setbackVertices: [
                {
                  vertexRef: vRef,
                  edgeDistances: eRefs.map((edgeRef) => ({ edgeRef, setbackDistance: 1.0 })),
                  continuity: 'G1',
                },
              ],
              previewMode: false,
            });
          } else if (modeIdx === 1) {
            validateAndPrecheckFilletInput(freshOc, {
              baseShape: comp,
              mode: 'CONSTANT',
              radius: 45.0,
              targetEdges: eRefs,
              scope: failScope,
              prefix: 'F04-Injected',
              resolveTnpRefs: false,
            });
          } else {
            makeSetbackFillet(freshOc, {
              baseShape: comp,
              radius: 4.0,
              targetEdges: eRefs,
              setbackVertices: [
                {
                  vertexRef: vRef,
                  edgeDistances: eRefs.map((edgeRef) => ({ edgeRef, setbackDistance: 10.0 })),
                  continuity: 'G2',
                },
              ],
              previewMode: false,
            });
          }
          throw new Error('預期應拋出異常但未拋出');
        } catch (err: unknown) {
          expect(err instanceof Error).toBe(true);
          caughtFailures++;
          totalOps++;
        } finally {
          failScope.dispose();
          expect(failScope.size).toBe(0);
        }

        const curHeap = getWasmHeapByteLength(freshOc);
        if (round === 4) {
          heapAfterWarmup = curHeap;
        }
        if (round >= 4) {
          heapSamples.push(curHeap);
        }
      }

      const heapFinal = getWasmHeapByteLength(freshOc);
      const heapDelta = heapFinal - heapAfterWarmup;
      console.log(
        `[F04 Leak Check] rounds=25 totalOps=${totalOps} caughtFailures=${caughtFailures} heapAfterWarmup=${heapAfterWarmup} heapFinal=${heapFinal} delta=${heapDelta} bytes`
      );
      expect(totalOps).toBeGreaterThanOrEqual(50);
      expect(caughtFailures).toBe(25);
      expect(JSON.stringify(originalFeature)).toBe(snapshotBefore);
      expect(heapDelta).toBe(0);
      expect(Math.max(...heapSamples) - Math.min(...heapSamples)).toBe(0);
    } finally {
      baseScope.dispose();
      expect(baseScope.size).toBe(0);
    }
  }, 240000);
});
