/**
 * OpenCASCADE 3D 旋轉特徵建模核心 (Revolve Boss & Groove Engine)
 * File: FreeWebCad/src/workers/cad/operations/makeRevol.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二與鐵律三：
 * 1. 封裝 BRepPrimAPI_MakeRevol_1 (指定弧度角) 與 BRepPrimAPI_MakeRevol_2 (完整 360 度)。
 * 2. 支援多類旋轉軸來源：
 *    - 草圖內部線段 ID (優先自動選取草圖內 isConstruction === true 之中心線)
 *    - 跨草圖線段參照 (${sketchId}:${lineId} 或 ${sketchId}:SketchEntity:${lineId}，支援首特徵無 baseShape P1-13)
 *    - 標準基準軸 ('axis-x', 'axis-y', 'axis-z') 或草圖局部軸 ('u-axis', 'v-axis')
 *    - 3D 實體直線邊或圓弧/圓邊參照 (${featureId}:Edge:${localIndex} 或 Edge:${localIndex})，圓弧/圓邊透過 Circle().Axis() 提取圓心法向軸 (N-04 / P2-11)
 * 3. 實作頂點與曲線段 24 點等距採樣跨越旋轉軸自相交防呆檢查 (P0-09 / N-05)。
 * 4. 嚴格使用 OCCTScope RAII Disposer 管理所有臨時 C++ 實例，確保記憶體零洩漏。
 * 5. 嚴格模式，零 any。
 */

import { Vector3D } from '../../../types/math';
import {
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Shape,
} from '../../../types/occ';
import { FeatureNode, SketchFeature, DatumLineFeature, CoordinateSystemFeature } from '../../../types/features';
import { SketchPlaneDefinition, project2Dto3D, normalizeVec, rotateVecByQuaternion } from '../../../utils/sketchPlaneMath';
import {
  EvaluatedDatumLinePose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import { SketchEntity, SketchLineEntity } from '../../../types/sketch';
import { OCCTScope } from '../OCCTScope';
import { createProgressRange } from '../occtCompat';
import {
  buildSubShapeIndex,
  getSubShape,
  resolveSketchLineEntityIdFromEdge,
} from './tesselate';
import { makeWireFaces } from './makeWireFace';

export interface MakeRevolParams {
  /** 2D 草圖輪廓形體 (單一 TopoDS_Face 或多重外框 TopoDS_Compound) */
  profileShape: TopoDS_Shape;
  /** 旋轉軸參照字串 (草圖線段 ID、跨草圖線段 ID、標準軸 'axis-x'|'axis-y'|'axis-z'、草圖局部軸 'u-axis'|'v-axis'、或 3D 實體邊參照) */
  axisRef: string;
  /** 旋轉角度 (角度 deg，0 < angle <= 360) */
  angle: number;
  /** 是否反轉旋轉方向 */
  isReversed?: boolean;
  /** 草圖平面幾何定義 (供 2D 轉 3D 與局部軸定位) */
  sketchPlane?: SketchPlaneDefinition;
  /** 草圖圖元字典 (供根據線段 ID 解析軸線) */
  sketchEntities?: Record<string, SketchEntity>;
  /** 基礎實體形體 (供解析 3D 邊線參照) */
  baseShape?: TopoDS_Shape;
  /** 當前 Body 所有特徵節點 (供首特徵無 baseShape 時跨草圖查找旋轉軸 P1-13) */
  allFeatures?: FeatureNode[];
  /** 已求值之草圖平面映射表 (供跨草圖查找旋轉軸 P1-13) */
  evaluatedSketchPlanes?: Map<string, SketchPlaneDefinition>;
  /** 已求值之獨立基準軸映射表 */
  evaluatedDatumLines?: Map<string, EvaluatedDatumLinePose>;
  /** 已求值之局部座標系映射表 */
  evaluatedCoordSystems?: Map<string, EvaluatedCoordSystemPose>;
}

export interface RevolutionAxis {
  origin: Vector3D;
  direction: Vector3D;
}

import { getOcctEnumToken, OcctEnumToken } from '../occtCompat';

function getEnumNumericValue(
  enumObj: Record<string, unknown> | undefined,
  key: string
): OcctEnumToken | undefined {
  return enumObj ? getOcctEnumToken(enumObj[key]) : undefined;
}

function projectSketchLineToAxis(
  line: SketchLineEntity,
  sketchPlane: SketchPlaneDefinition | undefined
): RevolutionAxis {
  const p1: Vector3D = sketchPlane
    ? project2Dto3D(line.start, sketchPlane)
    : { x: line.start.x, y: line.start.y, z: 0 };
  const p2: Vector3D = sketchPlane
    ? project2Dto3D(line.end, sketchPlane)
    : { x: line.end.x, y: line.end.y, z: 0 };

  return {
    origin: p1,
    direction: {
      x: p2.x - p1.x,
      y: p2.y - p1.y,
      z: p2.z - p1.z,
    },
  };
}

function findLineInAllSketches(
  lineEntityId: string,
  allFeatures: FeatureNode[] | undefined,
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition> | undefined,
  preferredSketchId?: string
): RevolutionAxis | null {
  if (!allFeatures || allFeatures.length === 0) return null;
  const sketches = allFeatures.filter((f): f is SketchFeature => f.type === 'SKETCH');
  const orderedSketches = preferredSketchId
    ? [
        ...sketches.filter((s) => s.id === preferredSketchId),
        ...sketches.filter((s) => s.id !== preferredSketchId),
      ]
    : sketches;

  for (const sk of orderedSketches) {
    if (preferredSketchId && sk.id !== preferredSketchId) {
      continue;
    }
    const ent = sk.entities?.[lineEntityId];
    if (ent && ent.type === 'LINE') {
      const plane = evaluatedSketchPlanes?.get(sk.id) ?? sk.plane;
      return projectSketchLineToAxis(ent as SketchLineEntity, plane);
    }
  }
  return null;
}

/**
 * 解析旋轉軸參照並建構空間起點與方向向量
 */
export function resolveRevolutionAxis(
  oc: OpenCascadeInstance,
  axisRef: string,
  sketchPlane: SketchPlaneDefinition | undefined,
  sketchEntities: Record<string, SketchEntity> | undefined,
  baseShape: TopoDS_Shape | undefined,
  scope: OCCTScope,
  allFeatures?: FeatureNode[],
  evaluatedSketchPlanes?: Map<string, SketchPlaneDefinition>,
  evaluatedDatumLines?: Map<string, EvaluatedDatumLinePose>,
  evaluatedCoordSystems?: Map<string, EvaluatedCoordSystemPose>
): RevolutionAxis {
  const normRef = (axisRef || '').trim();

  // 0. 獨立基準軸 (DatumLine) 或局部座標系軸向 (CS_ID:X / :Y / :Z)
  if (normRef) {
    const evalLine = evaluatedDatumLines?.get(normRef);
    if (evalLine) {
      return { origin: { ...evalLine.origin }, direction: { ...evalLine.direction } };
    }
    const datumLineFeat = allFeatures?.find(
      (f): f is DatumLineFeature => f.type === 'DATUM_LINE' && f.id === normRef
    );
    if (datumLineFeat && !datumLineFeat.isSuppressed) {
      return {
        origin: { ...datumLineFeat.origin },
        direction: { ...datumLineFeat.direction },
      };
    }

    const csAxisMatch = normRef.match(/^(.+):(X|Y|Z)$/i);
    if (csAxisMatch) {
      const csId = csAxisMatch[1];
      const axisKey = csAxisMatch[2].toUpperCase();
      const evalCs = evaluatedCoordSystems?.get(csId);
      if (evalCs) {
        const dir =
          axisKey === 'X' ? evalCs.xDir : axisKey === 'Y' ? evalCs.yDir : evalCs.zDir;
        return { origin: { ...evalCs.placement.position }, direction: { ...dir } };
      }
      const csFeat = allFeatures?.find(
        (f): f is CoordinateSystemFeature => f.type === 'COORDINATE_SYSTEM' && f.id === csId
      );
      if (csFeat && !csFeat.isSuppressed) {
        const baseAxis =
          axisKey === 'X'
            ? { x: 1, y: 0, z: 0 }
            : axisKey === 'Y'
            ? { x: 0, y: 1, z: 0 }
            : { x: 0, y: 0, z: 1 };
        const dir =
          axisKey === 'X' && csFeat.xDir
            ? csFeat.xDir
            : axisKey === 'Y' && csFeat.yDir
            ? csFeat.yDir
            : axisKey === 'Z' && csFeat.zDir
            ? csFeat.zDir
            : normalizeVec(rotateVecByQuaternion(baseAxis, csFeat.placement.rotation));
        return { origin: { ...csFeat.placement.position }, direction: { ...dir } };
      }
    }
  }

  // 1a. 草圖內部線段 ID
  if (sketchEntities && normRef in sketchEntities) {
    const entity = sketchEntities[normRef];
    if (entity.type === 'LINE') {
      return projectSketchLineToAxis(entity as SketchLineEntity, sketchPlane);
    }
  }

  // 1b. 跨草圖線段參照 (${sketchId}:SketchEntity:${lineId} 或 ${sketchId}:${lineId})
  const sketchEntityMatch = normRef.match(/^([^:]+):SketchEntity:(.+)$/);
  if (sketchEntityMatch) {
    const [, refSketchId, lineId] = sketchEntityMatch;
    if (sketchEntities && lineId in sketchEntities && sketchEntities[lineId].type === 'LINE') {
      return projectSketchLineToAxis(sketchEntities[lineId] as SketchLineEntity, sketchPlane);
    }
    const crossSketchAxis = findLineInAllSketches(
      lineId,
      allFeatures,
      evaluatedSketchPlanes,
      refSketchId
    );
    if (crossSketchAxis) return crossSketchAxis;
  }

  const colonSketchMatch = normRef.match(/^([^:]+):([^:]+)$/);
  if (
    colonSketchMatch &&
    !/^(Edge|Face)$/i.test(colonSketchMatch[1]) &&
    !/^\d+$/.test(colonSketchMatch[2])
  ) {
    const [, refSketchId, lineId] = colonSketchMatch;
    const crossSketchAxis = findLineInAllSketches(
      lineId,
      allFeatures,
      evaluatedSketchPlanes,
      refSketchId
    );
    if (crossSketchAxis) return crossSketchAxis;
  }

  // 2. 標準基準軸或草圖平面局部軸
  if (normRef === 'axis-x') {
    return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } };
  }
  if (normRef === 'axis-y') {
    return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } };
  }
  if (normRef === 'axis-z') {
    return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } };
  }
  if (normRef === 'u-axis') {
    return {
      origin: sketchPlane ? sketchPlane.origin : { x: 0, y: 0, z: 0 },
      direction: sketchPlane ? sketchPlane.xDir : { x: 1, y: 0, z: 0 },
    };
  }
  if (normRef === 'v-axis') {
    return {
      origin: sketchPlane ? sketchPlane.origin : { x: 0, y: 0, z: 0 },
      direction: sketchPlane ? sketchPlane.yDir : { x: 0, y: 1, z: 0 },
    };
  }

  // 3. 3D 實體邊線或跨草圖 Edge 索引參照 (${featureId}:Edge:${localIndex} 或 Edge:${localIndex})
  const edgeMatch = normRef.match(/^(?:([^:]+):)?Edge:(\d+)$/i);
  if (edgeMatch) {
    const refFeatureId = edgeMatch[1];
    const localIndex = parseInt(edgeMatch[2], 10);

    // 若前綴為另一草圖特徵 ID，從該草圖線段反查 (P1-13)
    if (refFeatureId && allFeatures) {
      const targetSketch = allFeatures.find(
        (f): f is SketchFeature => f.type === 'SKETCH' && f.id === refFeatureId
      );
      if (targetSketch) {
        const lineId = resolveSketchLineEntityIdFromEdge(
          targetSketch,
          undefined,
          localIndex
        );
        if (lineId && targetSketch.entities[lineId]?.type === 'LINE') {
          const plane = evaluatedSketchPlanes?.get(targetSketch.id) ?? targetSketch.plane;
          return projectSketchLineToAxis(targetSketch.entities[lineId] as SketchLineEntity, plane);
        }
      }
    }

    if (baseShape && !baseShape.IsNull()) {
      const subIndex = buildSubShapeIndex(oc, baseShape, scope);
      if (localIndex >= 0 && localIndex < subIndex.edgeCount) {
        const edgeShape = getSubShape(oc, subIndex, 'EDGE', localIndex);
        const topoEdge = scope.track(oc.TopoDS.Edge_1(edgeShape));
        const curveAdaptor = scope.track(new oc.BRepAdaptor_Curve_2(topoEdge));
        const curveEnum = oc.GeomAbs_CurveType as Record<string, unknown> | undefined;
        const circleVal = getEnumNumericValue(curveEnum, 'GeomAbs_Circle');
        const lineVal = getEnumNumericValue(curveEnum, 'GeomAbs_Line');
        const curveTypeVal =
          typeof curveAdaptor.GetType === 'function' ? getOcctEnumToken(curveAdaptor.GetType()) : undefined;

        if (
          circleVal !== undefined &&
          curveTypeVal === circleVal &&
          typeof curveAdaptor.Circle === 'function'
        ) {
          const circ = scope.track(curveAdaptor.Circle());
          const ax = scope.track(circ.Axis());
          const loc = scope.track(ax.Location());
          const dir = scope.track(ax.Direction());
          return {
            origin: { x: loc.X(), y: loc.Y(), z: loc.Z() },
            direction: { x: dir.X(), y: dir.Y(), z: dir.Z() },
          };
        }

        if (
          curveTypeVal !== undefined &&
          lineVal !== undefined &&
          curveTypeVal !== lineVal
        ) {
          throw new Error(
            'makeRevol: Selected 3D edge must be a straight line or circular arc/circle to serve as a revolution axis.'
          );
        }

        const u1 = curveAdaptor.FirstParameter();
        const u2 = curveAdaptor.LastParameter();
        const p1 = scope.track(curveAdaptor.Value(u1));
        const p2 = scope.track(curveAdaptor.Value(u2));
        return {
          origin: { x: p1.X(), y: p1.Y(), z: p1.Z() },
          direction: {
            x: p2.X() - p1.X(),
            y: p2.Y() - p1.Y(),
            z: p2.Z() - p1.Z(),
          },
        };
      }
    }
  }

  // 3b. 若 normRef 為純線段 ID 且存在於其他草圖特徵 (P1-13)
  if (normRef && allFeatures) {
    const otherSketchAxis = findLineInAllSketches(
      normRef,
      allFeatures,
      evaluatedSketchPlanes
    );
    if (otherSketchAxis) return otherSketchAxis;
  }

  // 4. 若未指定或未匹配，優先自動尋找草圖第一條建構中心線 (isConstruction === true)
  if (sketchEntities) {
    const firstConstructionLine = Object.values(sketchEntities).find(
      (e): e is SketchLineEntity => e.type === 'LINE' && e.isConstruction
    );
    if (firstConstructionLine) {
      return projectSketchLineToAxis(firstConstructionLine, sketchPlane);
    }
  }

  // 5. 預設 Fallback：草圖 V 軸 (垂直軸) 或世界 Y 軸
  if (sketchPlane) {
    return {
      origin: sketchPlane.origin,
      direction: sketchPlane.yDir,
    };
  }

  return {
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 1, z: 0 },
  };
}

/**
 * 輪廓跨越旋轉軸自相交防呆檢查 (N-05)
 * 遍歷輪廓所有 TopAbs_VERTEX 與 TopAbs_EDGE (每邊於參數域等距採樣 24 個區間，共 25 點)，
 * 攔截端點在同側但弧肚跨軸、整圓跨軸等自相交幾何。
 */
export function checkProfileCrossesAxis(
  oc: OpenCascadeInstance,
  profileShape: TopoDS_Shape,
  axisOrigin: Vector3D,
  axisDir: Vector3D,
  sketchPlane: SketchPlaneDefinition | undefined,
  scope: OCCTScope
): { hasSubTolAxisCrossing: boolean } {
  if (!sketchPlane) return { hasSubTolAxisCrossing: false };

  const normal = sketchPlane.normal;
  // 檢查旋轉軸是否與草圖平面共面或近乎平行 (|axisDir · normal| <= 0.05)
  const dotWithNormal =
    axisDir.x * normal.x + axisDir.y * normal.y + axisDir.z * normal.z;

  if (Math.abs(dotWithNormal) > 0.05) {
    // 軸線不與草圖平面平行/共面 (例如斜穿或垂直穿透平面)，跳過平面符號距離檢驗
    return { hasSubTolAxisCrossing: false };
  }

  // 計算草圖平面內垂直於旋轉軸之法向向量 inPlaneNormal = normal × axisDir
  const nx = normal.y * axisDir.z - normal.z * axisDir.y;
  const ny = normal.z * axisDir.x - normal.x * axisDir.z;
  const nz = normal.x * axisDir.y - normal.y * axisDir.x;
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen < 1e-6) return { hasSubTolAxisCrossing: false };

  const unx = nx / nLen;
  const uny = ny / nLen;
  const unz = nz / nLen;

  let minSignedDist = Infinity;
  let maxSignedDist = -Infinity;

  const recordPoint = (px: number, py: number, pz: number) => {
    const dist =
      (px - axisOrigin.x) * unx +
      (py - axisOrigin.y) * uny +
      (pz - axisOrigin.z) * unz;
    if (dist < minSignedDist) minSignedDist = dist;
    if (dist > maxSignedDist) maxSignedDist = dist;
  };

  // 1. 掃描所有拓撲頂點 (TopAbs_VERTEX)
  const vertExp = scope.track(
    new oc.TopExp_Explorer_2(
      profileShape,
      oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );

  while (vertExp.More()) {
    const vShape = vertExp.Current();
    const topoV = oc.TopoDS.Vertex_1(vShape);
    const pnt = oc.BRep_Tool.Pnt(topoV);
    try {
      recordPoint(pnt.X(), pnt.Y(), pnt.Z());
    } finally {
      pnt.delete();
      topoV.delete();
      vShape.delete();
    }
    vertExp.Next();
  }

  // 2. 掃描所有拓撲邊線並進行參數域等距採樣 (TopAbs_EDGE, 24 等分區間)
  const edgeExp = scope.track(
    new oc.TopExp_Explorer_2(
      profileShape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );

  const EDGE_SAMPLE_STEPS = 24;
  while (edgeExp.More()) {
    const eShape = scope.track(edgeExp.Current());
    const topoEdge = scope.track(oc.TopoDS.Edge_1(eShape));
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(topoEdge));
    const u1 = curve.FirstParameter();
    const u2 = curve.LastParameter();

    if (Number.isFinite(u1) && Number.isFinite(u2) && u2 > u1) {
      for (let i = 0; i <= EDGE_SAMPLE_STEPS; i++) {
        const u = u1 + ((u2 - u1) * i) / EDGE_SAMPLE_STEPS;
        const pnt = curve.Value(u);
        try {
          recordPoint(pnt.X(), pnt.Y(), pnt.Z());
        } finally {
          pnt.delete();
        }
      }
    }

    edgeExp.Next();
  }

  // 若兩側均有超過 10^-5 的點，代表輪廓跨越旋轉軸造成實體自相交
  const CROSS_TOL = 1e-5;
  const OCCT_AXIS_TOL = 5e-8;
  if (minSignedDist < -CROSS_TOL && maxSignedDist > CROSS_TOL) {
    throw new Error(
      'makeRevol: The sketch profile crosses the axis of revolution, which causes self-intersection. Please adjust the sketch to lie completely on one side of the axis.'
    );
  }

  // 偵測介於 OCCT Precision::Confusion (~1e-7) 與 1e-5 mm 間之次微米跨軸求解雜訊
  const hasSubTolAxisCrossing =
    (minSignedDist < -OCCT_AXIS_TOL && maxSignedDist > CROSS_TOL) ||
    (maxSignedDist > OCCT_AXIS_TOL && minSignedDist < -CROSS_TOL);
  return { hasSubTolAxisCrossing };
}

function countShapeFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  let count = 0;
  while (exp.More()) {
    count++;
    exp.Next();
  }
  return count;
}

/**
 * 當草圖輪廓因 PlaneGCS 次微米殘差（5e-8 < |d| <= 1e-5 mm）微幅越過旋轉軸時，
 * 將距離旋轉軸 <= 1e-5 mm 之共面草圖直線端點精確正交投影回旋轉軸線（signedDist === 0），
 * 並以現有 makeWireFaces 重建乾淨輪廓，避免 BRepPrimAPI_MakeRevol_2 因次微米自交失敗。
 */
function snapPlanarSketchProfileToAxis(
  oc: OpenCascadeInstance,
  profileShape: TopoDS_Shape,
  axisOrigin: Vector3D,
  axisDir: Vector3D,
  sketchPlane: SketchPlaneDefinition | undefined,
  sketchEntities: Record<string, SketchEntity> | undefined,
  scope: OCCTScope
): TopoDS_Shape | null {
  if (!sketchPlane || !sketchEntities) return null;

  const dotDirN =
    axisDir.x * sketchPlane.normal.x +
    axisDir.y * sketchPlane.normal.y +
    axisDir.z * sketchPlane.normal.z;
  const offPlane =
    (axisOrigin.x - sketchPlane.origin.x) * sketchPlane.normal.x +
    (axisOrigin.y - sketchPlane.origin.y) * sketchPlane.normal.y +
    (axisOrigin.z - sketchPlane.origin.z) * sketchPlane.normal.z;
  if (Math.abs(dotDirN) > 1e-5 || Math.abs(offPlane) > 1e-4) {
    return null;
  }

  const dx0 = axisOrigin.x - sketchPlane.origin.x;
  const dy0 = axisOrigin.y - sketchPlane.origin.y;
  const dz0 = axisOrigin.z - sketchPlane.origin.z;
  const u0 =
    dx0 * sketchPlane.xDir.x + dy0 * sketchPlane.xDir.y + dz0 * sketchPlane.xDir.z;
  const v0 =
    dx0 * sketchPlane.yDir.x + dy0 * sketchPlane.yDir.y + dz0 * sketchPlane.yDir.z;

  const duRaw =
    axisDir.x * sketchPlane.xDir.x +
    axisDir.y * sketchPlane.xDir.y +
    axisDir.z * sketchPlane.xDir.z;
  const dvRaw =
    axisDir.x * sketchPlane.yDir.x +
    axisDir.y * sketchPlane.yDir.y +
    axisDir.z * sketchPlane.yDir.z;
  const dLen = Math.hypot(duRaw, dvRaw);
  if (dLen < 1e-9) return null;
  const du = duRaw / dLen;
  const dv = dvRaw / dLen;
  const nu = -dv;
  const nv = du;

  const AXIS_SNAP_TOL = 1e-5;
  let anySnapped = false;
  const snappedEntities: Record<string, SketchEntity> = {};

  for (const [id, ent] of Object.entries(sketchEntities)) {
    if (!ent.isConstruction && ent.type === 'LINE') {
      const line = ent as SketchLineEntity;
      const dStart = (line.start.x - u0) * nu + (line.start.y - v0) * nv;
      const dEnd = (line.end.x - u0) * nu + (line.end.y - v0) * nv;
      const snapStart = Math.abs(dStart) > 0 && Math.abs(dStart) <= AXIS_SNAP_TOL;
      const snapEnd = Math.abs(dEnd) > 0 && Math.abs(dEnd) <= AXIS_SNAP_TOL;
      if (snapStart || snapEnd) {
        anySnapped = true;
        snappedEntities[id] = {
          ...line,
          start: snapStart
            ? { x: line.start.x - dStart * nu, y: line.start.y - dStart * nv }
            : line.start,
          end: snapEnd
            ? { x: line.end.x - dEnd * nu, y: line.end.y - dEnd * nv }
            : line.end,
        };
        continue;
      }
    }
    snappedEntities[id] = ent;
  }

  if (!anySnapped) return null;

  try {
    const origFaceCount = countShapeFaces(oc, profileShape, scope);
    const rebuiltFaces = makeWireFaces(oc, snappedEntities, sketchPlane, scope);
    if (rebuiltFaces.length === 0 || rebuiltFaces.length !== origFaceCount) {
      return null;
    }
    if (rebuiltFaces.length === 1) {
      return rebuiltFaces[0];
    }
    if (!oc.TopoDS_Compound || !oc.BRep_Builder) {
      return null;
    }
    const compound = scope.track(new oc.TopoDS_Compound());
    const builder = scope.track(new oc.BRep_Builder());
    builder.MakeCompound(compound);
    for (const face of rebuiltFaces) {
      builder.Add(compound, face);
    }
    return compound;
  } catch {
    return null;
  }
}

/**
 * 建立 3D 旋轉實體 (Revolve 填料實體 或 Groove 切削工具實體)
 */
export function makeRevol(
  oc: OpenCascadeInstance,
  params: MakeRevolParams,
  scope: OCCTScope
): TopoDS_Shape {
  const {
    profileShape,
    axisRef,
    angle,
    isReversed = false,
    sketchPlane,
    sketchEntities,
    baseShape,
    allFeatures,
    evaluatedSketchPlanes,
    evaluatedDatumLines,
    evaluatedCoordSystems,
  } = params;

  if (!profileShape || profileShape.IsNull()) {
    throw new Error('makeRevol: profileShape is null or empty');
  }

  if (angle <= 0 || angle > 360) {
    throw new Error(`makeRevol: invalid angle (${angle}). Angle must be between 0 and 360 degrees.`);
  }

  // 1. 解析旋轉軸起點與方向向量
  const axis = resolveRevolutionAxis(
    oc,
    axisRef,
    sketchPlane,
    sketchEntities,
    baseShape,
    scope,
    allFeatures,
    evaluatedSketchPlanes,
    evaluatedDatumLines,
    evaluatedCoordSystems
  );

  const len = Math.hypot(axis.direction.x, axis.direction.y, axis.direction.z);
  if (len < 1e-12) {
    throw new Error('makeRevol: revolution axis has zero length');
  }

  // 正規化方向向量，若 isReversed === true 則反轉
  const dirSign = isReversed ? -1 : 1;
  const dirX = (axis.direction.x / len) * dirSign;
  const dirY = (axis.direction.y / len) * dirSign;
  const dirZ = (axis.direction.z / len) * dirSign;

  const normalizedAxisDir: Vector3D = { x: dirX, y: dirY, z: dirZ };

  // 2. 輪廓跨越旋轉軸防呆檢查（並偵測 5e-8 ~ 1e-5 mm 次微米跨軸求解殘差）
  const { hasSubTolAxisCrossing } = checkProfileCrossesAxis(
    oc,
    profileShape,
    axis.origin,
    normalizedAxisDir,
    sketchPlane,
    scope
  );

  let effectiveProfileShape: TopoDS_Shape = profileShape;
  if (hasSubTolAxisCrossing) {
    const snappedProfile = snapPlanarSketchProfileToAxis(
      oc,
      profileShape,
      axis.origin,
      normalizedAxisDir,
      sketchPlane,
      sketchEntities,
      scope
    );
    if (snappedProfile && !snappedProfile.IsNull()) {
      effectiveProfileShape = snappedProfile;
    }
  }

  // 3. 建構 gp_Ax1
  const pnt = scope.track(new oc.gp_Pnt_3(axis.origin.x, axis.origin.y, axis.origin.z));
  const dir = scope.track(new oc.gp_Dir_4(dirX, dirY, dirZ));
  const ax1 = scope.track(new oc.gp_Ax1_2(pnt, dir));

  // 4. 呼叫 OCCT BRepPrimAPI_MakeRevol
  let revolShape: TopoDS_Shape;

  if (Math.abs(angle - 360) < 1e-6) {
    // 完整 360 度旋轉
    const mkRevol = scope.track(new oc.BRepPrimAPI_MakeRevol_2(effectiveProfileShape, ax1, false));
    mkRevol.Build();
    if (!mkRevol.IsDone()) {
      throw new Error('makeRevol: 360-degree BRepPrimAPI_MakeRevol_2 failed');
    }
    revolShape = mkRevol.Shape();
    const reoriented = reorientRevolvedSphericalCaps(oc, revolShape);
    if (reoriented !== revolShape) {
      scope.track(revolShape);
      revolShape = reoriented;
    }
  } else {
    // 部分角度旋轉 (轉弧度)
    const angleRad = (angle * Math.PI) / 180;
    const mkRevol = scope.track(
      new oc.BRepPrimAPI_MakeRevol_1(effectiveProfileShape, ax1, angleRad, false)
    );
    mkRevol.Build();
    if (!mkRevol.IsDone()) {
      throw new Error(`makeRevol: partial-angle (${angle} deg) BRepPrimAPI_MakeRevol_1 failed`);
    }
    revolShape = mkRevol.Shape();
  }

  return revolShape;
}

/**
 * 將 360° 旋轉體中「包含極點奇異點 (v = ±π/2) 之球冠面」重參數化為赤道區無極點球面
 * （幾何完全不變，僅旋轉底層 Geom_SphericalSurface 軸向 90° 使球冠頂點落於 (u=π, v=0)），
 * 避免後續布林挖孔接近極點時造成 OCCT BRepMesh 網格偏離度暴增與 Bnd_Box 膨脹。
 * 所有中間 C++ 實例 100% 納入內部 OCCTScope 回收；任一拓撲/體積守衛不通過即原樣回退。
 */
function reorientRevolvedSphericalCaps(
  oc: OpenCascadeInstance,
  revolShape: TopoDS_Shape
): TopoDS_Shape {
  const surface2 = oc.BRep_Tool?.Surface_2;
  const isDegenerated = oc.BRep_Tool?.Degenerated;
  const Transform2 = oc.BRepBuilderAPI_Transform_2;
  const MakeFace21 = oc.BRepBuilderAPI_MakeFace_21;
  const MakeWire1 = oc.BRepBuilderAPI_MakeWire_1;
  const Copy2 = oc.BRepBuilderAPI_Copy_2;
  const SewingCtor = oc.BRepBuilderAPI_Sewing;
  const MakeSolid3 = oc.BRepBuilderAPI_MakeSolid_3;
  const orientClosedSolid = oc.BRepLib?.OrientClosedSolid;
  const sphereTypeEnum = oc.GeomAbs_SurfaceType?.GeomAbs_Sphere;

  if (
    !revolShape ||
    revolShape.IsNull() ||
    typeof surface2 !== 'function' ||
    typeof isDegenerated !== 'function' ||
    typeof Transform2 !== 'function' ||
    typeof MakeFace21 !== 'function' ||
    typeof MakeWire1 !== 'function' ||
    typeof Copy2 !== 'function' ||
    typeof SewingCtor !== 'function' ||
    typeof MakeSolid3 !== 'function' ||
    typeof orientClosedSolid !== 'function' ||
    sphereTypeEnum === undefined
  ) {
    return revolShape;
  }

  const innerScope = new OCCTScope();
  try {
    // 僅處理單一封閉實體
    let solidCount = 0;
    const sExp = innerScope.track(
      new oc.TopExp_Explorer_2(
        revolShape,
        oc.TopAbs_ShapeEnum.TopAbs_SOLID,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (sExp.More()) {
      solidCount++;
      sExp.Next();
    }
    if (solidCount !== 1) return revolShape;

    const origVolProps = innerScope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(revolShape, origVolProps, false, false, false);
    const origVol = Math.abs(origVolProps.Mass());
    if (!Number.isFinite(origVol) || origVol <= 1e-6) return revolShape;

    const sphereTypeVal = getOcctEnumToken(sphereTypeEnum);
    const faces: TopoDS_Face[] = [];
    const fExp = innerScope.track(
      new oc.TopExp_Explorer_2(
        revolShape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (fExp.More()) {
      faces.push(innerScope.track(oc.TopoDS.Face_1(fExp.Current())));
      fExp.Next();
    }
    if (faces.length === 0) return revolShape;

    const measureSignedFaceArea = (f: TopoDS_Face): number => {
      const gp = innerScope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(f, gp, false, false);
      return gp.Mass();
    };

    const measureFaceArea = (f: TopoDS_Face): number => Math.abs(measureSignedFaceArea(f));

    const tryRebuildEquatorialCap = (origFace: TopoDS_Face): TopoDS_Face | null => {
      const surf = innerScope.track(new oc.BRepAdaptor_Surface_2(origFace, true));
      if (getOcctEnumToken(surf.GetType()) !== sphereTypeVal) return null;
      if (
        typeof surf.FirstVParameter !== 'function' ||
        typeof surf.LastVParameter !== 'function' ||
        typeof surf.Sphere !== 'function'
      ) {
        return null;
      }

      const vMin = surf.FirstVParameter();
      const vMax = surf.LastVParameter();
      const isNorthCap = vMax >= Math.PI / 2 - 1e-4 && vMin > 0.15;
      const isSouthCap = vMin <= -Math.PI / 2 + 1e-4 && vMax < -0.15;
      if (!isNorthCap && !isSouthCap) return null;

      // 過濾退化極點邊與接縫邊（同一面內出現 >= 2 次之 IsSame 邊），僅保留球冠外緣閉環
      const rawNonDegenEdges: TopoDS_Edge[] = [];
      const eExp = innerScope.track(
        new oc.TopExp_Explorer_2(
          origFace,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (eExp.More()) {
        const edge = innerScope.track(oc.TopoDS.Edge_1(eExp.Current()));
        if (!isDegenerated.call(oc.BRep_Tool, edge)) {
          rawNonDegenEdges.push(edge);
        }
        eExp.Next();
      }
      if (rawNonDegenEdges.length === 0) return null;

      const rimEdges: TopoDS_Edge[] = [];
      for (let i = 0; i < rawNonDegenEdges.length; i++) {
        let sameCount = 0;
        for (let j = 0; j < rawNonDegenEdges.length; j++) {
          if (rawNonDegenEdges[i].IsSame?.(rawNonDegenEdges[j])) {
            sameCount++;
          }
        }
        if (sameCount === 1) {
          const cp = innerScope.track(new Copy2(rawNonDegenEdges[i], true, false));
          if (!cp.IsDone()) return null;
          const cpShape = innerScope.track(cp.Shape());
          if (!cpShape || cpShape.IsNull()) return null;
          rimEdges.push(innerScope.track(oc.TopoDS.Edge_1(cpShape)));
        }
      }
      if (rimEdges.length === 0) return null;

      const wb = innerScope.track(new MakeWire1());
      for (const re of rimEdges) {
        wb.Add_1(re);
      }
      if (!wb.IsDone()) return null;
      const rimWire = innerScope.track(wb.Wire());

      // 繞球心與本地 Y 軸旋轉 ±90°，將原極點球冠移至新球面之赤道中點 (u=π, v=0)
      const sph = innerScope.track(surf.Sphere());
      const ax3 = innerScope.track(sph.Position());
      const center = innerScope.track(ax3.Location());
      const yDir = innerScope.track(ax3.YDirection());
      const rotAx1 = innerScope.track(new oc.gp_Ax1_2(center, yDir));
      const trsf = innerScope.track(new oc.gp_Trsf_1());
      trsf.SetRotation_1(rotAx1, isNorthCap ? Math.PI / 2 : -Math.PI / 2);

      const tfOp = innerScope.track(new Transform2(origFace, trsf, true));
      const rotFaceShape = innerScope.track(tfOp.Shape());
      if (!rotFaceShape || rotFaceShape.IsNull()) return null;
      const rotFace = innerScope.track(oc.TopoDS.Face_1(rotFaceShape));
      const eqSurfHandle = innerScope.track(surface2.call(oc.BRep_Tool, rotFace));

      const origArea = measureFaceArea(origFace);
      if (origArea <= 1e-6) return null;

      const buildCandidateFace = (reverseWire: boolean): TopoDS_Face | null => {
        const wCopy = innerScope.track(new Copy2(rimWire, true, false));
        if (!wCopy.IsDone()) return null;
        const wShape = innerScope.track(wCopy.Shape());
        const wire = innerScope.track(oc.TopoDS.Wire_1(wShape));
        if (reverseWire) {
          wire.Reverse?.();
        }
        const mf = innerScope.track(new MakeFace21(eqSurfHandle, wire, true));
        if (!mf.IsDone()) return null;
        let candFace = innerScope.track(mf.Face());
        if (typeof oc.ShapeFix_Face_2 === 'function') {
          const sff = innerScope.track(new oc.ShapeFix_Face_2(candFace));
          sff.Perform();
          const fixed = innerScope.track(sff.Face());
          if (fixed && !fixed.IsNull()) {
            candFace = fixed;
          }
        }
        const candSignedArea = measureSignedFaceArea(candFace);
        if (!(candSignedArea > 0) || Math.abs(candSignedArea - origArea) / origArea > 1e-3) {
          return null;
        }
        const candChecker = innerScope.track(new oc.BRepCheck_Analyzer(candFace, true));
        if (!candChecker.IsValid_2()) {
          return null;
        }
        return candFace;
      };

      return buildCandidateFace(false) ?? buildCandidateFace(true);
    };

    let replacedCount = 0;
    const outputFaces: TopoDS_Face[] = [];
    for (const f of faces) {
      const rebuilt = tryRebuildEquatorialCap(f);
      if (rebuilt) {
        outputFaces.push(rebuilt);
        replacedCount++;
      } else {
        outputFaces.push(f);
      }
    }
    if (replacedCount === 0) return revolShape;

    const sew = innerScope.track(new SewingCtor(1e-6, true, true, true, false));
    for (const f of outputFaces) {
      sew.Add(f);
    }
    const prog = createProgressRange(oc, innerScope);
    sew.Perform(prog);
    const sewed = innerScope.track(sew.SewedShape());
    if (!sewed || sewed.IsNull()) return revolShape;

    const shExp = innerScope.track(
      new oc.TopExp_Explorer_2(
        sewed,
        oc.TopAbs_ShapeEnum.TopAbs_SHELL,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    if (!shExp.More()) return revolShape;
    const shell = innerScope.track(oc.TopoDS.Shell_1(shExp.Current()));
    shExp.Next();
    if (shExp.More()) return revolShape;

    const mkSolid = innerScope.track(new MakeSolid3(shell));
    if (!mkSolid.IsDone()) return revolShape;
    const newSolid = innerScope.track(mkSolid.Solid());
    orientClosedSolid.call(oc.BRepLib, newSolid);

    // 嚴格拓撲與體積守衛
    const checker = innerScope.track(new oc.BRepCheck_Analyzer(newSolid, true));
    if (!checker.IsValid_2()) {
      return revolShape;
    }

    let newFaceCount = 0;
    const nfExp = innerScope.track(
      new oc.TopExp_Explorer_2(
        newSolid,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (nfExp.More()) {
      newFaceCount++;
      nfExp.Next();
    }
    if (newFaceCount !== faces.length) {
      return revolShape;
    }

    const newVolProps = innerScope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(newSolid, newVolProps, false, false, false);
    const newVol = Math.abs(newVolProps.Mass());
    if (Math.abs(newVol - origVol) / origVol > 1e-4) {
      return revolShape;
    }

    innerScope.untrack(newSolid);
    return newSolid;
  } catch {
    return revolShape;
  } finally {
    innerScope.dispose();
  }
}
