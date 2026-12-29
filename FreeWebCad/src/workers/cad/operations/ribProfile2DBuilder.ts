import { getOcctEnumToken } from '../occtCompat';
/**
 * 加強肋 2D 開放骨架組裝、延伸貼合與帶狀面建構器
 * File: FreeWebCad/src/workers/cad/operations/ribProfile2DBuilder.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Edge,
} from '../../../types/occ';
import type {
  FeatureNode,
  RibFeature,
  RibThicknessMode,
} from '../../../types/features';
import type { Point2D } from '../../../types/sketch';
import {
  SketchPlaneDefinition,
  project2Dto3D,
} from '../../../utils/sketchPlaneMath';
import { OCCTScope } from '../OCCTScope';
import {
  Segment2D,
} from './wireEdgeBuilder';
import { computePolygonSignedArea } from './wireFaceNesting';
import {
  extractSolidsFromShape,
} from './booleanOps';
import { cloneShape, combineShapesIntoCompound } from './makeTransform';
import type { Vector3D } from '../../../types/math';

export interface MakeRibParams {
  rib: RibFeature;
  baseShape: TopoDS_Shape;
  allFeatures: FeatureNode[];
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>;
}

export interface MakeRibResult {
  toolShape: TopoDS_Shape;
  resultSolid: TopoDS_Shape;
}

export interface OrderedChain2D {
  edges: TopoDS_Edge[];
  points2D: Point2D[];
  isAllLines: boolean;
  lineVertices2D: Point2D[];
  start2D: Point2D;
  end2D: Point2D;
  startTangent2D: Point2D;
  endTangent2D: Point2D;
}

export function computeShapeBBox(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { min: Vector3D; max: Vector3D; center: Vector3D; diag: number } {
  if (
    typeof oc.Bnd_Box_1 === 'function' &&
    oc.BRepBndLib &&
    typeof oc.BRepBndLib.Add === 'function'
  ) {
    const bnd = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, bnd, false);
    if (!bnd.IsVoid()) {
      const cMin = scope.track(bnd.CornerMin());
      const cMax = scope.track(bnd.CornerMax());
      const min: Vector3D = { x: cMin.X(), y: cMin.Y(), z: cMin.Z() };
      const max: Vector3D = { x: cMax.X(), y: cMax.Y(), z: cMax.Z() };
      const center: Vector3D = {
        x: (min.x + max.x) * 0.5,
        y: (min.y + max.y) * 0.5,
        z: (min.z + max.z) * 0.5,
      };
      const diag = Math.hypot(max.x - min.x, max.y - min.y, max.z - min.z);
      return { min, max, center, diag: Math.max(diag, 20) };
    }
  }
  return {
    min: { x: -50, y: -50, z: -50 },
    max: { x: 50, y: 50, z: 50 },
    center: { x: 0, y: 0, z: 0 },
    diag: 100,
  };
}

export function classifyPointInShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  pt: Vector3D,
  scope: OCCTScope,
  tol = 1e-4
): 'IN' | 'ON' | 'OUT' {
  if (!oc.BRepClass3d_SolidClassifier_2 || !oc.TopAbs_State) {
    return 'OUT';
  }
  const solids = extractSolidsFromShape(oc, shape, scope);
  const gpPt = scope.track(new oc.gp_Pnt_3(pt.x, pt.y, pt.z));
  const inVal = getOcctEnumToken(oc.TopAbs_State.TopAbs_IN);
  const onVal = getOcctEnumToken(oc.TopAbs_State.TopAbs_ON);

  let sawOn = false;
  for (const solid of solids) {
    try {
      const classifier = scope.track(new oc.BRepClass3d_SolidClassifier_2(solid));
      classifier.Perform(gpPt, tol);
      const st = getOcctEnumToken(classifier.State());
      if (st === inVal) return 'IN';
      if (st === onVal) sawOn = true;
    } catch {
      // ignore classifier error on degenerate sub-solid
    }
  }
  return sawOn ? 'ON' : 'OUT';
}

export function normalize2D(v: Point2D): Point2D {
  const len = Math.hypot(v.x, v.y);
  if (len <= 1e-12) return { x: 0, y: 1 };
  return { x: v.x / len, y: v.y / len };
}

/**
 * 將草圖中的開放區段組裝為有序連續 2D/3D 曲線鏈
 */
export function assembleOpenChain2D(
  segments: Segment2D[],
  lineCount: number
): OrderedChain2D {
  if (segments.length === 0) {
    throw new Error('加強肋草圖中未找到任何可用的開放或封閉幾何曲線');
  }

  const TOL = 1e-3;
  const used = new Uint8Array(segments.length);

  // 尋找度數為 1 的端點作為起點
  let startIdx = 0;
  let startReversed = false;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    let degStart = 0;
    let degEnd = 0;
    for (let j = 0; j < segments.length; j++) {
      if (i === j) continue;
      if (
        Math.hypot(s.start.x - segments[j].start.x, s.start.y - segments[j].start.y) <= TOL ||
        Math.hypot(s.start.x - segments[j].end.x, s.start.y - segments[j].end.y) <= TOL
      ) {
        degStart++;
      }
      if (
        Math.hypot(s.end.x - segments[j].start.x, s.end.y - segments[j].start.y) <= TOL ||
        Math.hypot(s.end.x - segments[j].end.x, s.end.y - segments[j].end.y) <= TOL
      ) {
        degEnd++;
      }
    }
    if (degStart === 0) {
      startIdx = i;
      startReversed = false;
      break;
    }
    if (degEnd === 0) {
      startIdx = i;
      startReversed = true;
      break;
    }
  }

  const orderedEdges: TopoDS_Edge[] = [];
  const points2D: Point2D[] = [];
  const lineVertices2D: Point2D[] = [];

  used[startIdx] = 1;
  const firstSeg = segments[startIdx];
  orderedEdges.push(firstSeg.edge);
  const firstSamples = startReversed ? [...firstSeg.samples].reverse() : [...firstSeg.samples];
  points2D.push(...firstSamples);
  lineVertices2D.push(
    startReversed ? { ...firstSeg.end } : { ...firstSeg.start },
    startReversed ? { ...firstSeg.start } : { ...firstSeg.end }
  );

  let currentEnd = startReversed ? firstSeg.start : firstSeg.end;

  let foundNext = true;
  while (foundNext) {
    foundNext = false;
    for (let j = 0; j < segments.length; j++) {
      if (used[j]) continue;
      const seg = segments[j];
      if (Math.hypot(seg.start.x - currentEnd.x, seg.start.y - currentEnd.y) <= TOL) {
        used[j] = 1;
        orderedEdges.push(seg.edge);
        points2D.push(...seg.samples.slice(1));
        lineVertices2D.push({ ...seg.end });
        currentEnd = seg.end;
        foundNext = true;
        break;
      }
      if (Math.hypot(seg.end.x - currentEnd.x, seg.end.y - currentEnd.y) <= TOL) {
        used[j] = 1;
        orderedEdges.push(seg.edge);
        const rev = [...seg.samples].reverse();
        points2D.push(...rev.slice(1));
        lineVertices2D.push({ ...seg.start });
        currentEnd = seg.start;
        foundNext = true;
        break;
      }
    }
  }

  const start2D = points2D[0];
  const end2D = points2D[points2D.length - 1];
  const p1 = points2D[Math.min(1, points2D.length - 1)];
  const pPrev = points2D[Math.max(0, points2D.length - 2)];

  const startTangent2D = normalize2D({ x: p1.x - start2D.x, y: p1.y - start2D.y });
  const endTangent2D = normalize2D({ x: end2D.x - pPrev.x, y: end2D.y - pPrev.y });

  return {
    edges: orderedEdges,
    points2D,
    isAllLines: orderedEdges.length === lineCount && lineCount === segments.length,
    lineVertices2D,
    start2D,
    end2D,
    startTangent2D,
    endTangent2D,
  };
}

/**
 * 依據 thicknessMode 計算相對於草圖平面的起始偏移與擠出向量
 */
export function computeThicknessSpan(
  thickness: number,
  mode: RibThicknessMode
): { offsetStart: number; totalThickness: number } {
  const t = Math.abs(thickness);
  if (mode === 'FIRST_SIDE') {
    return { offsetStart: 0, totalThickness: t };
  }
  if (mode === 'SECOND_SIDE') {
    return { offsetStart: -t, totalThickness: t };
  }
  return { offsetStart: -t * 0.5, totalThickness: t };
}

/**
 * 判斷 PARALLEL_TO_SKETCH 模式下，開放曲線在草圖平面內指向基底實體的填充方向 dFill2D
 */
export function resolveInPlaneFillDirection2D(
  oc: OpenCascadeInstance,
  chain: OrderedChain2D,
  plane: SketchPlaneDefinition,
  baseShape: TopoDS_Shape,
  bboxCenter2D: Point2D,
  maxSpan: number,
  isReversed: boolean,
  scope: OCCTScope
): Point2D {
  const chord = {
    x: chain.end2D.x - chain.start2D.x,
    y: chain.end2D.y - chain.start2D.y,
  };
  const chordLen = Math.hypot(chord.x, chord.y);
  const baseDir =
    chordLen > 1e-4
      ? { x: chord.x / chordLen, y: chord.y / chordLen }
      : chain.startTangent2D;

  const n1: Point2D = { x: -baseDir.y, y: baseDir.x };
  const n2: Point2D = { x: baseDir.y, y: -baseDir.x };

  const sampleIndices = [
    0,
    Math.floor(chain.points2D.length * 0.25),
    Math.floor(chain.points2D.length * 0.5),
    Math.floor(chain.points2D.length * 0.75),
    chain.points2D.length - 1,
  ];
  const stepFractions = [0.02, 0.05, 0.1, 0.2, 0.35, 0.5, 0.7];

  const scoreDirection = (dir: Point2D): number => {
    let score = 0;
    for (const idx of sampleIndices) {
      const basePt = chain.points2D[Math.max(0, Math.min(chain.points2D.length - 1, idx))];
      for (let sIdx = 0; sIdx < stepFractions.length; sIdx++) {
        const dist = maxSpan * stepFractions[sIdx];
        const probe2D: Point2D = {
          x: basePt.x + dir.x * dist,
          y: basePt.y + dir.y * dist,
        };
        const probe3D = project2Dto3D(probe2D, plane);
        const state = classifyPointInShape(oc, baseShape, probe3D, scope);
        if (state === 'IN') {
          score += 10 - sIdx;
        } else if (state === 'ON') {
          score += 5;
        }
      }
    }
    return score;
  };

  const score1 = scoreDirection(n1);
  const score2 = scoreDirection(n2);

  let chosen: Point2D;
  if (score1 !== score2) {
    chosen = score1 > score2 ? n1 : n2;
  } else {
    const midPt = chain.points2D[Math.floor(chain.points2D.length * 0.5)];
    const toCenter = { x: bboxCenter2D.x - midPt.x, y: bboxCenter2D.y - midPt.y };
    const dot1 = toCenter.x * n1.x + toCenter.y * n1.y;
    chosen = dot1 >= 0 ? n1 : n2;
  }

  if (isReversed) {
    return { x: -chosen.x, y: -chosen.y };
  }
  return chosen;
}

/**
 * 若開放曲線端點尚未接觸實體，沿切線方向延伸至接觸實體表面並微幅嵌入
 */
export function extendEndpointToSolidIfNeeded(
  oc: OpenCascadeInstance,
  endpoint2D: Point2D,
  outwardTangent2D: Point2D,
  plane: SketchPlaneDefinition,
  baseShape: TopoDS_Shape,
  maxSpan: number,
  scope: OCCTScope
): Point2D {
  const end3D = project2Dto3D(endpoint2D, plane);
  const initialState = classifyPointInShape(oc, baseShape, end3D, scope, 5e-2);
  if (initialState === 'IN' || initialState === 'ON') {
    return endpoint2D;
  }

  const steps = 60;
  for (let i = 1; i <= steps; i++) {
    const dist = (maxSpan * i) / steps;
    const candidate2D: Point2D = {
      x: endpoint2D.x + outwardTangent2D.x * dist,
      y: endpoint2D.y + outwardTangent2D.y * dist,
    };
    const candidate3D = project2Dto3D(candidate2D, plane);
    const st = classifyPointInShape(oc, baseShape, candidate3D, scope, 1e-2);
    if (st === 'IN' || st === 'ON') {
      return {
        x: endpoint2D.x + outwardTangent2D.x * (dist + 0.2),
        y: endpoint2D.y + outwardTangent2D.y * (dist + 0.2),
      };
    }
  }

  return endpoint2D;
}

/**
 * 在 2D 草圖平面內將開放曲線沿法向偏移為封閉帶狀多邊形面 (供 NORMAL_TO_SKETCH 使用)
 */
export function buildOffsetRibbonFace2D(
  oc: OpenCascadeInstance,
  chain: OrderedChain2D,
  plane: SketchPlaneDefinition,
  thickness: number,
  thicknessMode: RibThicknessMode,
  scope: OCCTScope
): TopoDS_Face {
  const { offsetStart, totalThickness } = computeThicknessSpan(thickness, thicknessMode);
  const offsetLeft = offsetStart + totalThickness;
  const offsetRight = offsetStart;

  const pts = chain.isAllLines ? chain.lineVertices2D : chain.points2D;
  if (pts.length < 2) {
    throw new Error('加強肋草圖曲線頂點不足，無法生成厚度截面');
  }

  const leftPts: Point2D[] = [];
  const rightPts: Point2D[] = [];

  for (let i = 0; i < pts.length; i++) {
    let normal: Point2D;
    if (i === 0) {
      const t = normalize2D({ x: pts[1].x - pts[0].x, y: pts[1].y - pts[0].y });
      normal = { x: -t.y, y: t.x };
    } else if (i === pts.length - 1) {
      const t = normalize2D({
        x: pts[pts.length - 1].x - pts[pts.length - 2].x,
        y: pts[pts.length - 1].y - pts[pts.length - 2].y,
      });
      normal = { x: -t.y, y: t.x };
    } else {
      const t1 = normalize2D({ x: pts[i].x - pts[i - 1].x, y: pts[i].y - pts[i - 1].y });
      const t2 = normalize2D({ x: pts[i + 1].x - pts[i].x, y: pts[i + 1].y - pts[i].y });
      const n1 = { x: -t1.y, y: t1.x };
      const n2 = { x: -t2.y, y: t2.x };
      const avg = normalize2D({ x: n1.x + n2.x, y: n1.y + n2.y });
      const denom = Math.max(0.25, avg.x * n1.x + avg.y * n1.y);
      normal = { x: avg.x / denom, y: avg.y / denom };
    }

    leftPts.push({
      x: pts[i].x + normal.x * offsetLeft,
      y: pts[i].y + normal.y * offsetLeft,
    });
    rightPts.push({
      x: pts[i].x + normal.x * offsetRight,
      y: pts[i].y + normal.y * offsetRight,
    });
  }

  const polygon2D: Point2D[] = [...leftPts, ...rightPts.reverse()];
  if (computePolygonSignedArea(polygon2D) < 0) {
    polygon2D.reverse();
  }
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());

  for (let i = 0; i < polygon2D.length; i++) {
    const a2 = polygon2D[i];
    const b2 = polygon2D[(i + 1) % polygon2D.length];
    if (Math.hypot(b2.x - a2.x, b2.y - a2.y) <= 1e-5) continue;
    const a3 = project2Dto3D(a2, plane);
    const b3 = project2Dto3D(b2, plane);
    const p1 = scope.track(new oc.gp_Pnt_3(a3.x, a3.y, a3.z));
    const p2 = scope.track(new oc.gp_Pnt_3(b3.x, b3.y, b3.z));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    if (mkEdge.IsDone()) {
      mkWire.Add_1(scope.track(mkEdge.Edge()));
    }
  }

  if (!mkWire.IsDone()) {
    throw new Error('加強肋 (NORMAL_TO_SKETCH) 無法建構偏移封閉截面線框');
  }

  const wire = scope.track(mkWire.Wire());
  const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
  if (!mkFace.IsDone()) {
    throw new Error('加強肋 (NORMAL_TO_SKETCH) 無法建構偏移封閉截面表面');
  }
  return scope.track(mkFace.Face());
}

/**
 * 從 rawEnvelope \ baseShape 的差集結果中，挑選出與草圖骨架曲線直接貼合的有效肋板實體
 */
export function selectConnectedRibSolids(
  oc: OpenCascadeInstance,
  diffShape: TopoDS_Shape,
  probePoints3D: Vector3D[],
  farRejectPoints3D: Vector3D[],
  scope: OCCTScope
): TopoDS_Shape {
  const solids = extractSolidsFromShape(oc, diffShape, scope);
  if (solids.length === 0) {
    throw new Error('加強肋延伸後完全位於基底實體內部或未產生有效幾何');
  }
  if (solids.length === 1) {
    return cloneShape(oc, solids[0], scope);
  }

  const matched: TopoDS_Shape[] = [];
  for (const solid of solids) {
    let touchesCurve = false;
    for (const pt of probePoints3D) {
      const st = classifyPointInShape(oc, solid, pt, scope, 5e-2);
      if (st === 'IN' || st === 'ON') {
        touchesCurve = true;
        break;
      }
    }

    let touchesFarBack = false;
    for (const farPt of farRejectPoints3D) {
      const st = classifyPointInShape(oc, solid, farPt, scope, 5e-2);
      if (st === 'IN' || st === 'ON') {
        touchesFarBack = true;
        break;
      }
    }

    if (touchesCurve && !touchesFarBack) {
      matched.push(solid);
    }
  }

  if (matched.length === 0) {
    // 退回挑選不含遠端外溢點且重心最接近探測點之實體
    let bestSolid = solids[0];
    let bestDist = Infinity;
    const refPt = probePoints3D[Math.floor(probePoints3D.length * 0.5)] ?? { x: 0, y: 0, z: 0 };

    for (const solid of solids) {
      let touchesFarBack = false;
      for (const farPt of farRejectPoints3D) {
        const st = classifyPointInShape(oc, solid, farPt, scope, 5e-2);
        if (st === 'IN' || st === 'ON') {
          touchesFarBack = true;
          break;
        }
      }
      if (touchesFarBack) continue;

      const props = scope.track(new oc.GProp_GProps_1());
      try {
        oc.BRepGProp.VolumeProperties_1(solid, props, false, false, false);
      } catch {
        oc.BRepGProp.VolumeProperties_1(solid, props, false, false);
      }
      const com = scope.track(props.CentreOfMass());
      const d = Math.hypot(com.X() - refPt.x, com.Y() - refPt.y, com.Z() - refPt.z);
      if (d < bestDist) {
        bestDist = d;
        bestSolid = solid;
      }
    }
    return cloneShape(oc, bestSolid, scope);
  }

  if (matched.length === 1) {
    return cloneShape(oc, matched[0], scope);
  }
  return combineShapesIntoCompound(oc, matched, scope);
}

/**
 * 建構獨立加強肋工具實體（經基底實體邊界修剪後之純肋板形體，供黃色預覽與布林聯集使用）
 * 回傳 untracked 之 TopoDS_Shape
 */