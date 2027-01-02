/**
 * OpenCASCADE 3D 多截面放樣增料與除料引擎 (AdditiveLoft / SubtractiveLoft Engine)
 * File: FreeWebCad/src/workers/cad/operations/makeLoft.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二（OCCTScope RAII 零洩漏）與鐵律三（Worker 隔離）：
 * 1. 截面解析與內外迴路分類：
 *    - 支援 2D 草圖截面（透過 wireEdgeBuilder + wireFaceNesting 萃取外環 outerWire 與內孔清單 holeWires）
 *    - 支援首尾端點 DATUM_POINT 或單一 POINT 草圖透過 BRepBuilderAPI_MakeVertex 收斂成尖錐
 *    - 攔截中間截面使用頂點、未閉合草圖、自相交截面與相鄰共面退化（法向距離 < 1e-4 mm）
 * 2. 多截面放樣核心 (`BRepOffsetAPI_ThruSections`)：
 *    - 強制呼叫 CheckCompatibility(true) 消除方變圓等異形截面間之拓撲扭曲
 *    - 支援平滑過渡 (`isRuled: false`)、直紋放樣 (`isRuled: true`)、參數平滑 (`SetSmoothing(true)`) 與首尾閉環 (`isClosed: true`)
 *    - 空心變徑放樣：當全部非頂點截面具備一致內孔數 K >= 1 時，依 FreeCAD FeatureLoft 演算法分別建構內芯實體並執行 cutShapes 相減；數量不一致則明確報錯
 * 3. 增料 / 除料 (`ADD` / `SUBTRACT`) 搭配 `fuseShapes` / `cutShapes` 與獨立多本體支援
 * 4. 所有暫存 C++ 實例 100% 納入 OCCTScope 管理釋放
 */

import type { Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Wire,
  TopoDS_Vertex,
} from '../../../types/occ';
import type {
  FeatureNode,
  SketchFeature,
  DatumPointFeature,
  LoftFeature,
  LoftSectionRef,
} from '../../../types/features';
import type { Point2D, SketchPointEntity } from '../../../types/sketch';
import type { EvaluatedDatumPointPose } from '../../../types/worker-rpc';
import {
  SketchPlaneDefinition,
  project2Dto3D,
  normalizeVec,
} from '../../../utils/sketchPlaneMath';
import { OCCTScope } from '../OCCTScope';
import {
  normalizeSketchEntities,
  buildEdgeSegmentsAndLoops,
  extractOpenProfileDetails,
} from './wireEdgeBuilder';
import {
  computePolygonSignedArea,
  computePolygonBBox,
  getInteriorTestPoint,
  isPointInPolygon,
  checkSegmentsIntersection,
} from './wireFaceNesting';
import {
  fuseShapes,
  cutShapes,
  commonShapes,
  measureMaxVertexEdgeTolerance,
} from './booleanOps';
import { orientAllSolids } from './makeSurfaceOps';
import {
  cloneShape,
  combineShapesIntoCompound,
  ensureCompoundConstructors,
} from './makeTransform';
import {
  validateAndPairLoftLoops,
  verifyHollowLoftNoSealedHoles,
} from './loftBoundary/loftSectionAndNormal';

export interface MakeLoftParams {
  loft: LoftFeature;
  baseShape?: TopoDS_Shape;
  allFeatures: FeatureNode[];
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumPoints?: Map<string, EvaluatedDatumPointPose>;
}

export interface MakeLoftResult {
  toolShape: TopoDS_Shape;
  resultSolid: TopoDS_Shape;
}

interface ResolvedVertexSection {
  kind: 'VERTEX';
  refId: string;
  name: string;
  point3D: Vector3D;
  vertex: TopoDS_Vertex;
}

interface ResolvedWireHole {
  wire: TopoDS_Wire;
  centroid3D: Vector3D;
}

interface ResolvedWireSection {
  kind: 'WIRE_LOOPS';
  refId: string;
  name: string;
  plane: SketchPlaneDefinition;
  outerWire: TopoDS_Wire;
  outerCentroid3D: Vector3D;
  holes: ResolvedWireHole[];
}

type ResolvedLoftSection = ResolvedVertexSection | ResolvedWireSection;

type ThruSectionItem =
  | { kind: 'WIRE'; wire: TopoDS_Wire }
  | { kind: 'VERTEX'; vertex: TopoDS_Vertex };

const COPLANAR_NORMAL_DIST_TOL = 1e-4;
const PARALLEL_DOT_TOL = 1 - 1e-6;
const WIRE_JOIN_TOL = 1e-3;

function dist3D(a: Vector3D, b: Vector3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function dot3D(a: Vector3D, b: Vector3D): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function computeSignedVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

function computePolygonCentroid2D(pts: Point2D[], fallback: Point2D): Point2D {
  if (pts.length === 0) return fallback;
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / pts.length, y: sy / pts.length };
}

function makeVertexFromPoint3D(
  oc: OpenCascadeInstance,
  pt: Vector3D,
  scope: OCCTScope
): TopoDS_Vertex {
  const gpPnt = scope.track(new oc.gp_Pnt_3(pt.x, pt.y, pt.z));
  const mkVert = scope.track(new oc.BRepBuilderAPI_MakeVertex(gpPnt));
  if (!mkVert.IsDone()) {
    throw new Error(`無法建立空間頂點 (${pt.x.toFixed(2)}, ${pt.y.toFixed(2)}, ${pt.z.toFixed(2)})。`);
  }
  return scope.track(mkVert.Vertex());
}

/**
 * 透過 wireEdgeBuilder 與 wireFaceNesting 從 2D 草圖萃取外環與內孔線框，或單一 POINT 頂點
 */
function resolveSketchSection(
  oc: OpenCascadeInstance,
  sketch: SketchFeature,
  plane: SketchPlaneDefinition,
  outerWireIndex: number | undefined,
  isEndpointPosition: boolean,
  internalScope: OCCTScope
): ResolvedLoftSection {
  const activeEntities = Object.values(sketch.entities).filter((e) => !e.isConstruction);

  // 檢查是否為僅含單一 POINT 圖元的頂點截面草圖
  if (activeEntities.length === 1 && activeEntities[0].type === 'POINT') {
    if (!isEndpointPosition) {
      throw new Error(
        `頂點截面草圖「${sketch.name}」僅可位於放樣首段或末段，中間截面必須為封閉草圖輪廓。`
      );
    }
    const ptEnt = activeEntities[0] as SketchPointEntity;
    const point3D = project2Dto3D(ptEnt.position, plane);
    const vertex = makeVertexFromPoint3D(oc, point3D, internalScope);
    return {
      kind: 'VERTEX',
      refId: sketch.id,
      name: sketch.name,
      point3D,
      vertex,
    };
  }

  const normalized = normalizeSketchEntities(sketch.entities);
  const { closedLoops, segments, validCircles } = buildEdgeSegmentsAndLoops(
    oc,
    normalized,
    plane,
    internalScope
  );

  // 圓與圓相交/重疊預檢
  for (let i = 0; i < validCircles.length; i++) {
    const c1 = validCircles[i];
    for (let j = i + 1; j < validCircles.length; j++) {
      const c2 = validCircles[j];
      const d = Math.hypot(c2.center.x - c1.center.x, c2.center.y - c1.center.y);
      const rDiff = Math.abs(c1.radius - c2.radius);
      const rSum = c1.radius + c2.radius;
      if ((d <= 1e-4 && rDiff <= 1e-4) || (d > rDiff + 1e-4 && d <= rSum + 1e-4)) {
        throw new Error(`放樣截面草圖「${sketch.name}」包含相交或重疊的圓形輪廓，無法放樣。`);
      }
    }
  }

  // 線段自相交預檢
  for (let i = 0; i < segments.length; i++) {
    const segA = segments[i];
    for (let j = i + 1; j < segments.length; j++) {
      const segB = segments[j];
      for (let si = 0; si < segA.samples.length - 1; si++) {
        const a1 = segA.samples[si];
        const a2 = segA.samples[si + 1];
        for (let sj = 0; sj < segB.samples.length - 1; sj++) {
          const b1 = segB.samples[sj];
          const b2 = segB.samples[sj + 1];
          if (
            Math.hypot(a1.x - b1.x, a1.y - b1.y) < 1e-3 ||
            Math.hypot(a1.x - b2.x, a1.y - b2.y) < 1e-3 ||
            Math.hypot(a2.x - b1.x, a2.y - b1.y) < 1e-3 ||
            Math.hypot(a2.x - b2.x, a2.y - b2.y) < 1e-3
          ) {
            continue;
          }
          if (checkSegmentsIntersection(a1, a2, b1, b2).intersects) {
            throw new Error(`放樣截面草圖「${sketch.name}」存在自相交輪廓線段，無法執行放樣。`);
          }
        }
      }
    }
  }

  // 將開放線段/弧/圓錐弧/B-Spline 串接組裝成封閉線框
  const used = new Uint8Array(segments.length);
  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;

    const mkWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());
    mkWire.Add_1(segments[i].edge);
    used[i] = 1;

    const loopStart = segments[i].start;
    let currentEnd = segments[i].end;
    const loopPolygon: Point2D[] = [...segments[i].samples];

    let foundNext = true;
    while (foundNext) {
      if (Math.hypot(currentEnd.x - loopStart.x, currentEnd.y - loopStart.y) <= WIRE_JOIN_TOL) {
        break;
      }

      foundNext = false;
      for (let j = 0; j < segments.length; j++) {
        if (used[j]) continue;

        if (Math.hypot(segments[j].start.x - currentEnd.x, segments[j].start.y - currentEnd.y) <= WIRE_JOIN_TOL) {
          mkWire.Add_1(segments[j].edge);
          currentEnd = segments[j].end;
          loopPolygon.push(...segments[j].samples.slice(1));
          used[j] = 1;
          foundNext = true;
          break;
        }

        if (Math.hypot(segments[j].end.x - currentEnd.x, segments[j].end.y - currentEnd.y) <= WIRE_JOIN_TOL) {
          mkWire.Add_1(segments[j].edge);
          currentEnd = segments[j].start;
          loopPolygon.push(...[...segments[j].samples].reverse().slice(1));
          used[j] = 1;
          foundNext = true;
          break;
        }
      }
    }

    if (
      Math.hypot(currentEnd.x - loopStart.x, currentEnd.y - loopStart.y) <= WIRE_JOIN_TOL &&
      mkWire.IsDone()
    ) {
      const wire = internalScope.track(mkWire.Wire());
      const signedArea = computePolygonSignedArea(loopPolygon);
      const bbox = computePolygonBBox(loopPolygon);
      const testPoint = getInteriorTestPoint(loopPolygon, bbox);
      closedLoops.push({
        wire,
        polygon: loopPolygon,
        bbox,
        signedArea,
        testPoint,
        depth: 0,
      });
    }
  }

  if (closedLoops.length === 0) {
    const openDetails = extractOpenProfileDetails(sketch.entities);
    if (openDetails.length > 0) {
      throw new Error(`放樣截面草圖「${sketch.name}」包含未閉合端點，請先閉合草圖輪廓。`);
    }
    throw new Error(`放樣截面草圖「${sketch.name}」不包含任何有效的封閉輪廓線框。`);
  }

  // Bullseye 嵌套深度分析
  for (let i = 0; i < closedLoops.length; i++) {
    for (let j = 0; j < closedLoops.length; j++) {
      if (i === j) continue;
      const outerBox = closedLoops[j].bbox;
      const innerBox = closedLoops[i].bbox;
      const outerArea = Math.abs(closedLoops[j].signedArea);
      const innerArea = Math.abs(closedLoops[i].signedArea);
      if (
        outerArea > innerArea &&
        outerBox.minX <= innerBox.minX + 1e-4 &&
        outerBox.minY <= innerBox.minY + 1e-4 &&
        outerBox.maxX >= innerBox.maxX - 1e-4 &&
        outerBox.maxY >= innerBox.maxY - 1e-4
      ) {
        if (isPointInPolygon(closedLoops[i].testPoint, closedLoops[j].polygon)) {
          closedLoops[i].depth += 1;
        }
      }
    }
  }

  // 選出所有外環 (depth % 2 === 0)，依面積由大至小穩定排序
  const outerLoops = closedLoops
    .filter((l) => l.depth % 2 === 0)
    .sort((a, b) => Math.abs(b.signedArea) - Math.abs(a.signedArea));

  if (outerLoops.length === 0) {
    throw new Error(`放樣截面草圖「${sketch.name}」無法識別外圍輪廓線框。`);
  }

  const targetOuterIdx = outerWireIndex ?? 0;
  if (targetOuterIdx < 0 || targetOuterIdx >= outerLoops.length) {
    throw new Error(
      `放樣截面草圖「${sketch.name}」指定的外環索引 (${targetOuterIdx}) 超出範圍（共 ${outerLoops.length} 個外環）。`
    );
  }

  const selectedOuter = outerLoops[targetOuterIdx];
  if (selectedOuter.signedArea < 0) {
    (selectedOuter.wire as TopoDS_Shape).Reverse?.();
  }

  const holeLoops = closedLoops.filter((l) => {
    if (l.depth !== selectedOuter.depth + 1) return false;
    const ob = selectedOuter.bbox;
    const hb = l.bbox;
    if (
      ob.minX <= hb.minX + 1e-4 &&
      ob.minY <= hb.minY + 1e-4 &&
      ob.maxX >= hb.maxX - 1e-4 &&
      ob.maxY >= hb.maxY - 1e-4
    ) {
      return isPointInPolygon(l.testPoint, selectedOuter.polygon);
    }
    return false;
  });

  const holes: ResolvedWireHole[] = holeLoops.map((h) => {
    if (h.signedArea < 0) {
      (h.wire as TopoDS_Shape).Reverse?.();
    }
    const c2d = computePolygonCentroid2D(h.polygon, h.testPoint);
    return {
      wire: h.wire,
      centroid3D: project2Dto3D(c2d, plane),
    };
  });

  const outerC2d = computePolygonCentroid2D(selectedOuter.polygon, selectedOuter.testPoint);
  return {
    kind: 'WIRE_LOOPS',
    refId: sketch.id,
    name: sketch.name,
    plane,
    outerWire: selectedOuter.wire,
    outerCentroid3D: project2Dto3D(outerC2d, plane),
    holes,
  };
}

/**
 * 解析單一放樣截面參照（草圖或基準點）
 */
function resolveSingleSection(
  oc: OpenCascadeInstance,
  sectionRef: LoftSectionRef,
  index: number,
  totalCount: number,
  allFeatures: FeatureNode[],
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>,
  evaluatedDatumPoints: Map<string, EvaluatedDatumPointPose> | undefined,
  internalScope: OCCTScope
): ResolvedLoftSection {
  const isEndpoint = index === 0 || index === totalCount - 1;

  if (sectionRef.refType === 'DATUM_POINT') {
    const datumFeat = allFeatures.find(
      (f): f is DatumPointFeature => f.type === 'DATUM_POINT' && f.id === sectionRef.refId
    );
    const evalPos = evaluatedDatumPoints?.get(sectionRef.refId)?.position ?? datumFeat?.position;
    if (!evalPos) {
      throw new Error(`找不到放樣截面基準點「${sectionRef.refId}」。`);
    }
    const name = datumFeat?.name ?? sectionRef.refId;
    if (!isEndpoint) {
      throw new Error(
        `基準點截面「${name}」僅可位於放樣首段或末段，中間截面必須為封閉草圖輪廓。`
      );
    }
    const vertex = makeVertexFromPoint3D(oc, evalPos, internalScope);
    return {
      kind: 'VERTEX',
      refId: sectionRef.refId,
      name,
      point3D: { ...evalPos },
      vertex,
    };
  }

  const sketchFeat = allFeatures.find(
    (f): f is SketchFeature => f.type === 'SKETCH' && f.id === sectionRef.refId
  );
  if (!sketchFeat) {
    throw new Error(`找不到放樣截面草圖「${sectionRef.refId}」。`);
  }
  const plane = evaluatedSketchPlanes.get(sketchFeat.id) ?? sketchFeat.plane;
  if (!plane) {
    throw new Error(`放樣截面草圖「${sketchFeat.name}」缺少空間平面定義。`);
  }

  return resolveSketchSection(
    oc,
    sketchFeat,
    plane,
    sectionRef.outerWireIndex,
    isEndpoint,
    internalScope
  );
}

/**
 * 防共面退化檢查：攔截法向距離 < 1e-4 mm 的相鄰共面截面
 */
function assertAdjacentNotCoplanar(a: ResolvedLoftSection, b: ResolvedLoftSection): void {
  if (a.kind === 'WIRE_LOOPS' && b.kind === 'WIRE_LOOPS') {
    const nA = normalizeVec(a.plane.normal);
    const nB = normalizeVec(b.plane.normal);
    const absDot = Math.abs(dot3D(nA, nB));
    if (absDot >= PARALLEL_DOT_TOL) {
      const originDiff: Vector3D = {
        x: b.plane.origin.x - a.plane.origin.x,
        y: b.plane.origin.y - a.plane.origin.y,
        z: b.plane.origin.z - a.plane.origin.z,
      };
      const centroidDiff: Vector3D = {
        x: b.outerCentroid3D.x - a.plane.origin.x,
        y: b.outerCentroid3D.y - a.plane.origin.y,
        z: b.outerCentroid3D.z - a.plane.origin.z,
      };
      const originDist = Math.abs(dot3D(originDiff, nA));
      const centroidDist = Math.abs(dot3D(centroidDiff, nA));
      if (originDist < COPLANAR_NORMAL_DIST_TOL && centroidDist < COPLANAR_NORMAL_DIST_TOL) {
        throw new Error(
          `相鄰放樣截面不可重疊在同一平面上（「${a.name}」與「${b.name}」法向距離小於 1e-4 mm）。`
        );
      }
    }
    return;
  }

  if (a.kind === 'VERTEX' && b.kind === 'WIRE_LOOPS') {
    const nB = normalizeVec(b.plane.normal);
    const d = Math.abs(
      dot3D(
        {
          x: a.point3D.x - b.plane.origin.x,
          y: a.point3D.y - b.plane.origin.y,
          z: a.point3D.z - b.plane.origin.z,
        },
        nB
      )
    );
    if (d < COPLANAR_NORMAL_DIST_TOL) {
      throw new Error(
        `相鄰放樣截面不可重疊在同一平面上（頂點「${a.name}」落在截面「${b.name}」所在平面上）。`
      );
    }
    return;
  }

  if (a.kind === 'WIRE_LOOPS' && b.kind === 'VERTEX') {
    const nA = normalizeVec(a.plane.normal);
    const d = Math.abs(
      dot3D(
        {
          x: b.point3D.x - a.plane.origin.x,
          y: b.point3D.y - a.plane.origin.y,
          z: b.point3D.z - a.plane.origin.z,
        },
        nA
      )
    );
    if (d < COPLANAR_NORMAL_DIST_TOL) {
      throw new Error(
        `相鄰放樣截面不可重疊在同一平面上（頂點「${b.name}」落在截面「${a.name}」所在平面上）。`
      );
    }
    return;
  }

  if (a.kind === 'VERTEX' && b.kind === 'VERTEX') {
    if (dist3D(a.point3D, b.point3D) < COPLANAR_NORMAL_DIST_TOL) {
      throw new Error('相鄰放樣頂點截面不可重合在同一位置。');
    }
  }
}

/**
 * 執行單組迴路群的 BRepOffsetAPI_ThruSections 放樣建構
 * 回傳 untracked TopoDS_Shape，由呼叫者追蹤或釋放
 */
function buildThruSectionShape(
  oc: OpenCascadeInstance,
  items: ThruSectionItem[],
  isSolid: boolean,
  isRuled: boolean,
  isClosed: boolean,
  useSmoothing: boolean,
  internalScope: OCCTScope
): TopoDS_Shape {
  const thruMaker = internalScope.track(
    new oc.BRepOffsetAPI_ThruSections(isSolid, isRuled, 1e-6)
  );

  if (useSmoothing && typeof thruMaker.SetSmoothing === 'function') {
    thruMaker.SetSmoothing(true);
  }

  for (const item of items) {
    if (item.kind === 'VERTEX') {
      thruMaker.AddVertex(item.vertex);
    } else {
      thruMaker.AddWire(item.wire);
    }
  }

  // 首尾閉環：將首截面線框回連至末截面之後（比照 FreeCAD Part::TopoShape::makeElementLoft）
  if (isClosed && items.length >= 3 && items[0].kind === 'WIRE') {
    thruMaker.AddWire(items[0].wire);
  }

  // 強制自動拓撲相容性與起點方向校準，防止異形截面發生蝴蝶結自相交扭曲
  thruMaker.CheckCompatibility(true);

  thruMaker.Build();
  if (!thruMaker.IsDone()) {
    throw new Error('BRepOffsetAPI_ThruSections::Build() 多截面放樣幾何建構失敗。');
  }

  const result = thruMaker.Shape();
  if (!result || result.IsNull()) {
    throw new Error('BRepOffsetAPI_ThruSections 回傳空幾何形體。');
  }

  if (isSolid) {
    const vol = computeSignedVolume(oc, result, internalScope);
    if (Math.abs(vol) <= 1e-6) {
      internalScope.track(result);
      throw new Error('多截面放樣產出零體積或退化實體（請檢查截面順序、偏移距離或是否自相交）。');
    }
    if (vol < -1e-6) {
      orientAllSolids(oc, result, internalScope);
    }
    // BRepOffsetAPI_ThruSections 會生成 ~1e-7 mm 極緊邊界容差；於非破壞式布林除料下與 UI 鎖點截面相交易造成 BOPAlgo 靜默漏切
    // 移除全域 maxTol < 1e-5 限制，確保即便局部頂點容差 >= 1e-5，其餘緊緻邊界也能均勻墊高至 1e-5 mm
    if (typeof oc.ShapeFix_ShapeTolerance === 'function') {
      const maxTol = measureMaxVertexEdgeTolerance(oc, result);
      const sft = internalScope.track(new oc.ShapeFix_ShapeTolerance());
      sft.LimitTolerance(result, 1e-5, Math.max(1.0, maxTol), oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    }
  }

  if (typeof oc.BRepCheck_Analyzer === 'function') {
    const analyzer = internalScope.track(new oc.BRepCheck_Analyzer(result, true));
    if (!analyzer.IsValid_1(result)) {
      internalScope.track(result);
      throw new Error('多截面放樣實體未能通過 BRepCheck_Analyzer 拓撲流形檢驗。');
    }
  }

  return result;
}

/**
 * 建構獨立多截面放樣工具實體（不與基底實體進行布林合併或差集，可供黃色即時預覽或工具體註冊使用）
 * 回傳 untracked 之 toolShape，由呼叫者追蹤或釋放。
 */
export function makeLoftToolShape(
  oc: OpenCascadeInstance,
  params: MakeLoftParams,
  _scope?: OCCTScope
): TopoDS_Shape {
  ensureCompoundConstructors(oc);
  const { loft, allFeatures, evaluatedSketchPlanes, evaluatedDatumPoints } = params;

  if (!loft.sections || loft.sections.length < 2) {
    throw new Error('多截面放樣至少需要 2 個有序截面（草圖或首尾頂點）。');
  }

  const effectiveSolid = loft.operation === 'SUBTRACT' ? true : loft.isSolid !== false;
  const isRuled = Boolean(loft.isRuled);
  const effectiveClosed = Boolean(loft.isClosed) && loft.sections.length >= 3;
  const useSmoothing = Boolean(loft.useSmoothing);

  const internalScope = new OCCTScope();
  try {
    // 1. 解析所有有序截面
    const resolvedSections: ResolvedLoftSection[] = loft.sections.map((sec, idx) =>
      resolveSingleSection(
        oc,
        sec,
        idx,
        loft.sections.length,
        allFeatures,
        evaluatedSketchPlanes,
        evaluatedDatumPoints,
        internalScope
      )
    );

    const wireSections = resolvedSections.filter(
      (s): s is ResolvedWireSection => s.kind === 'WIRE_LOOPS'
    );
    if (wireSections.length === 0) {
      throw new Error('放樣不可全部為頂點截面，至少需包含一個封閉草圖輪廓。');
    }

    if (
      effectiveClosed &&
      (resolvedSections[0].kind === 'VERTEX' ||
        resolvedSections[resolvedSections.length - 1].kind === 'VERTEX')
    ) {
      throw new Error('首尾閉環放樣不支援頂點截面，請使用 3 個以上封閉草圖截面。');
    }

    // 2. 防共面退化前置檢查
    for (let i = 0; i + 1 < resolvedSections.length; i++) {
      assertAdjacentNotCoplanar(resolvedSections[i], resolvedSections[i + 1]);
    }
    if (effectiveClosed && resolvedSections.length >= 3) {
      assertAdjacentNotCoplanar(
        resolvedSections[resolvedSections.length - 1],
        resolvedSections[0]
      );
    }

    // 3. 統一校驗截面方向、起縫對齊與內外環最優無交叉配對 (L02)
    const holeCounts = wireSections.map((s) => s.holes.length);
    const uniqueHoleCounts = new Set(holeCounts);
    if (uniqueHoleCounts.size > 1) {
      throw new Error(
        `放樣各截面的內孔迴路數量不一致（${holeCounts.join(' / ')}），無法建立空心貫穿變徑放樣，請確保所有截面具備相同數量的內孔。`
      );
    }

    const holeCount = holeCounts[0] ?? 0;
    const hasVertexSection = resolvedSections.some((s) => s.kind === 'VERTEX');
    if (holeCount > 0 && hasVertexSection) {
      throw new Error(
        '帶內孔的空心草圖截面不支援與單一頂點截面混合放樣，請移除內孔或改用封閉草圖截面。'
      );
    }

    const pairing = validateAndPairLoftLoops(
      oc,
      wireSections.map((s) => s.outerWire),
      wireSections.map((s) => s.holes.map((h) => h.wire)),
      {
        isClosedLoop: true,
        isClosedLoft: effectiveClosed,
      },
      internalScope
    );

    // 4. 建構外環放樣形體（使用已統一對齊法向與起縫之外環線框）
    let wireCursor = 0;
    const outerItems: ThruSectionItem[] = resolvedSections.map((s) =>
      s.kind === 'VERTEX'
        ? { kind: 'VERTEX', vertex: s.vertex }
        : { kind: 'WIRE', wire: pairing.outerWires[wireCursor++] }
    );

    let accShape = buildThruSectionShape(
      oc,
      outerItems,
      effectiveSolid,
      isRuled,
      effectiveClosed,
      useSmoothing,
      internalScope
    );

    // 5. 空心貫穿變徑放樣（支援實體與曲面兩路徑，嚴禁悄悄封孔或丟棄內環）
    if (holeCount > 0 && !effectiveSolid) {
      const surfaceShapes: TopoDS_Shape[] = [accShape];
      try {
        for (let hIdx = 0; hIdx < pairing.holeGroups.length; hIdx++) {
          const holeWires = pairing.holeGroups[hIdx];
          const innerItems: ThruSectionItem[] = holeWires.map((w) => ({
            kind: 'WIRE',
            wire: w,
          }));
          const holeSurface = buildThruSectionShape(
            oc,
            innerItems,
            false,
            isRuled,
            effectiveClosed,
            useSmoothing,
            internalScope
          );
          surfaceShapes.push(holeSurface);
        }
        const combined = combineShapesIntoCompound(oc, surfaceShapes, internalScope);
        for (const s of surfaceShapes) {
          internalScope.track(s);
        }
        accShape = combined;
      } catch (err) {
        for (const s of surfaceShapes) {
          internalScope.track(s);
        }
        throw err;
      }
    } else if (holeCount > 0 && effectiveSolid) {
      const holeGroups = pairing.holeGroups;
      const spineAxis = resolveLoftSpineAxis(params);
      const translateWire = (wire: TopoDS_Wire, dist: number): TopoDS_Wire => {
        const vec = internalScope.track(
          new oc.gp_Vec_4(spineAxis.x * dist, spineAxis.y * dist, spineAxis.z * dist)
        );
        const trsf = internalScope.track(new oc.gp_Trsf_1());
        trsf.SetTranslation_1(vec);
        const mkTr = internalScope.track(new oc.BRepBuilderAPI_Transform_2(wire, trsf, true));
        return internalScope.track(oc.TopoDS.Wire_1(internalScope.track(mkTr.Shape())));
      };
      for (let hIdx = 0; hIdx < holeGroups.length; hIdx++) {
        const holeWires = holeGroups[hIdx];
        try {
          const innerItems: ThruSectionItem[] = holeWires.map((w) => ({
            kind: 'WIRE',
            wire: w,
          }));
          const innerCore = internalScope.track(
            buildThruSectionShape(
              oc,
              innerItems,
              true,
              isRuled,
              effectiveClosed,
              useSmoothing,
              internalScope
            )
          );
          const beforeVol = Math.abs(computeSignedVolume(oc, accShape, internalScope));
          const coreVol = Math.abs(computeSignedVolume(oc, innerCore, internalScope));
          if (coreVol <= 1e-6 || coreVol >= beforeVol - 1e-4) {
            throw new Error(
              `空心放樣內孔 #${hIdx + 1} 體積異常（內芯 ${coreVol.toFixed(3)} mm³ vs 外體 ${beforeVol.toFixed(3)} mm³），無法貫穿扣減。`
            );
          }

          let nextShape: TopoDS_Shape | null = null;
          let cutOk = false;
          try {
            nextShape = cutShapes(oc, accShape, innerCore, internalScope);
            const afterVol = Math.abs(computeSignedVolume(oc, nextShape, internalScope));
            if (afterVol > 1e-6 && afterVol < beforeVol - 1e-4) {
              cutOk = true;
            } else {
              internalScope.track(nextShape);
              nextShape = null;
            }
          } catch {
            nextShape = null;
          }
          if (!cutOk && holeWires.length >= 2 && !effectiveClosed) {
            const extItems: ThruSectionItem[] = holeWires.map((w, idx) => ({
              kind: 'WIRE',
              wire:
                idx === 0
                  ? translateWire(w, -0.1)
                  : idx === holeWires.length - 1
                    ? translateWire(w, 0.1)
                    : w,
            }));
            const extCore = internalScope.track(
              buildThruSectionShape(
                oc,
                extItems,
                true,
                isRuled,
                false,
                useSmoothing,
                internalScope
              )
            );
            const candExt = cutShapes(oc, accShape, extCore, internalScope);
            const afterVolExt = Math.abs(computeSignedVolume(oc, candExt, internalScope));
            if (afterVolExt > 1e-6 && afterVolExt < beforeVol - 1e-4) {
              nextShape = candExt;
              cutOk = true;
            } else {
              internalScope.track(candExt);
              nextShape = null;
            }
          }
          if (!cutOk || !nextShape || nextShape.IsNull()) {
            throw new Error(
              `空心放樣內孔 #${hIdx + 1} 扣減失敗或未產生有效孔洞，禁止靜默封孔輸出。`
            );
          }
          if (typeof oc.BRepCheck_Analyzer === 'function') {
            const checker = internalScope.track(new oc.BRepCheck_Analyzer(nextShape, true));
            if (!checker.IsValid_1(nextShape)) {
              internalScope.track(nextShape);
              throw new Error(
                `空心放樣扣除內孔 #${hIdx + 1} 後未通過 BRepCheck_Analyzer 拓撲流形檢驗。`
              );
            }
          }
          internalScope.track(accShape);
          accShape = nextShape;
        } catch (err) {
          internalScope.track(accShape);
          throw err;
        }
      }

      // L02 強制反封孔貫通驗證：確認所有內孔首／中／尾皆為貫通外部空間
      try {
        verifyHollowLoftNoSealedHoles(oc, accShape, holeGroups, internalScope);
      } catch (err) {
        internalScope.track(accShape);
        throw err;
      }
    }

    return accShape;
  } finally {
    internalScope.dispose();
  }
}

export function resolveLoftSpineAxis(params: MakeLoftParams): Vector3D {
  const { loft, allFeatures, evaluatedSketchPlanes, evaluatedDatumPoints } = params;
  const resolveOrigin = (sec: LoftSectionRef): Vector3D | null => {
    if (sec.refType === 'DATUM_POINT') {
      const dp = evaluatedDatumPoints?.get(sec.refId);
      if (dp) return dp.position;
      const feat = allFeatures.find((f) => f.id === sec.refId && f.type === 'DATUM_POINT') as DatumPointFeature | undefined;
      return feat?.coordinates ?? null;
    }
    const plane = evaluatedSketchPlanes?.get(sec.refId);
    if (plane) return plane.origin;
    const sk = allFeatures.find((f) => f.id === sec.refId && f.type === 'SKETCH') as SketchFeature | undefined;
    return sk?.plane?.origin ?? null;
  };
  const first = loft.sections[0] ? resolveOrigin(loft.sections[0]) : null;
  const last = loft.sections[loft.sections.length - 1] ? resolveOrigin(loft.sections[loft.sections.length - 1]) : null;
  if (first && last) {
    const dx = last.x - first.x;
    const dy = last.y - first.y;
    const dz = last.z - first.z;
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-6) return { x: dx / len, y: dy / len, z: dz / len };
  }
  return { x: 0, y: 0, z: 1 };
}

/**
 * 放樣除料共面極薄截切退化保護：
 * 當截面與基底實體表面完全共面導致 BRepAlgoAPI_Cut 靜默回傳未切除原實體時，
 * 自動沿放樣軸向執行 ±0.001 mm 微偏移重試以消除共面退化。
 */
export function cutLoftWithCoplanarFallback(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  spineAxis: Vector3D,
  scope: OCCTScope
): TopoDS_Shape {
  let primary: TopoDS_Shape | null = null;
  let primaryError: unknown = null;
  try {
    primary = cutShapes(oc, baseShape, toolShape, scope);
  } catch (err) {
    primaryError = err;
  }

  const measureScope = new OCCTScope();
  let baseVol = 0;
  let toolVol = 0;
  let primaryVol = 0;
  try {
    baseVol = Math.abs(computeSignedVolume(oc, baseShape, measureScope));
    toolVol = Math.abs(computeSignedVolume(oc, toolShape, measureScope));
    if (primary) {
      primaryVol = Math.abs(computeSignedVolume(oc, primary, measureScope));
    }
  } finally {
    measureScope.dispose();
  }

  if (primary && (toolVol <= 1e-4 || Math.abs(primaryVol - baseVol) >= 1e-3)) {
    return primary;
  }

  // 優先向「遠離末截面」方向 (-0.001 * spineAxis) 微偏移，使首截面略超出基底頂面而不殘留 1μm 台階面
  const nudgeOffsets = [-0.001, 0.001];
  for (const offset of nudgeOffsets) {
    const xformScope = new OCCTScope();
    let nudgedTool: TopoDS_Shape | null = null;
    try {
      const trsf = xformScope.track(new oc.gp_Trsf_1());
      const vec = xformScope.track(
        new oc.gp_Vec_4(spineAxis.x * offset, spineAxis.y * offset, spineAxis.z * offset)
      );
      trsf.SetTranslation_1(vec);
      const xform = xformScope.track(new oc.BRepBuilderAPI_Transform_2(toolShape, trsf, true));
      const moved = xform.Shape();
      if (moved && !moved.IsNull()) {
        nudgedTool = scope.track(moved);
      }
    } finally {
      xformScope.dispose();
    }
    if (!nudgedTool) continue;

    try {
      const candidate = cutShapes(oc, baseShape, nudgedTool, scope);
      const checkScope = new OCCTScope();
      let candVol = baseVol;
      try {
        candVol = Math.abs(computeSignedVolume(oc, candidate, checkScope));
      } finally {
        checkScope.dispose();
      }
      if (Math.abs(candVol - baseVol) >= 1e-3) {
        if (primary) {
          scope.track(primary);
        }
        return candidate;
      }
      scope.track(candidate);
    } catch {
      // 忽略此方向微偏移失敗，繼續下一方向
    }
  }

  // 若所有共面微偏移皆未產生有效切除，確認工具與基底是否確實存在顯著體積交集；
  // 僅當無真實重疊時容許回傳原形體，若確有重疊卻零切除則顯式報錯禁止靜默吞錯。
  const overlapScope = new OCCTScope();
  try {
    const overlap = overlapScope.track(commonShapes(oc, baseShape, toolShape, overlapScope));
    const overlapVol = Math.abs(computeSignedVolume(oc, overlap, overlapScope));
    if (overlapVol > 1e-3) {
      throw new Error(
        `放樣除料失敗：工具體積與基底存在 ${overlapVol.toFixed(3)} mm³ 重疊，但布林差集及共面微偏移皆未產生有效切除。`
      );
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('放樣除料失敗：')) {
      throw err;
    }
  } finally {
    overlapScope.dispose();
  }

  if (primary) {
    return primary;
  }
  throw primaryError instanceof Error
    ? primaryError
    : new Error('放樣除料失敗：布林差集及共面微偏移皆失敗。');
}

/**
 * 執行完整參數化多截面放樣增料 (`ADD`) / 除料 (`SUBTRACT`) 特徵運算
 * @returns toolShape (tracked in `scope`) 與 resultSolid (untracked，由呼叫者 / ShapeRegistry 管理)
 */
export function makeLoft(
  oc: OpenCascadeInstance,
  params: MakeLoftParams,
  scope: OCCTScope
): MakeLoftResult {
  const { loft, baseShape } = params;

  const toolRaw = makeLoftToolShape(oc, params, scope);
  const toolShape = scope.track(toolRaw);

  let resultSolid: TopoDS_Shape;
  if (loft.operation === 'SUBTRACT') {
    if (!baseShape || baseShape.IsNull()) {
      throw new Error(`放樣除料「${loft.name}」找不到可切除的基底實體。`);
    }
    const spineAxis = resolveLoftSpineAxis(params);
    resultSolid = cutLoftWithCoplanarFallback(oc, baseShape, toolShape, spineAxis, scope);
  } else {
    if (baseShape && !baseShape.IsNull()) {
      if (loft.mergeSolids === false || loft.isSolid === false) {
        resultSolid = combineShapesIntoCompound(oc, [baseShape, toolShape], scope);
      } else {
        resultSolid = fuseShapes(oc, baseShape, toolShape, scope);
      }
    } else {
      resultSolid = cloneShape(oc, toolShape, scope);
    }
  }

  if (!resultSolid || resultSolid.IsNull()) {
    throw new Error(`多截面放樣「${loft.name}」未能產生有效的 3D 形體。`);
  }

  return {
    toolShape,
    resultSolid,
  };
}
