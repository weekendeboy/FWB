/**
 * OpenCASCADE 3D 工程標準異型孔與螺紋孔精靈建模核心 (Hole Wizard Engine)
 * File: FreeWebCad/src/workers/cad/operations/makeHole.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二與鐵律三：
 * 1. 方法 A（迴轉輪廓法）：以 BRepBuilderAPI_MakeEdge_3 + MakeWire_1 + MakeFace_15 + BRepPrimAPI_MakeRevol_1
 *    建構含頂部 0.5mm 安全過切削裕度、沉頭 (Counterbore)、皿頭 (Countersink)、主孔、可選 3D 螺紋牙槽與 118°/135° 鑽尖錐面之乾淨單一切削體。
 * 2. 方法 B（回退複核）：使用 BRepPrimAPI_MakeCylinder_3 + BRepPrimAPI_MakeCone_3 組合。
 * 3. 多孔位透過 BRepBuilderAPI_Transform_2 複製並組裝為複合工具體，註冊 CUT 工具體至 featureToolRegistry 供陣列/鏡射複製。
 * 4. 所有暫存 C++ 實例 100% 納入 OCCTScope 管理，確保 WASM 記憶體零洩漏。
 */

import { Vector3D } from '../../../types/math';
import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
} from '../../../types/occ';
import {
  FeatureNode,
  HoleFeature,
  HolePlacementPoint,
  SketchFeature,
} from '../../../types/features';
import {
  SketchPlaneDefinition,
  normalizeVec,
  project2Dto3D,
} from '../../../utils/sketchPlaneMath';
import { chooseOrthogonalVector } from '../../../utils/datumPlanes';
import { validateHoleParameters } from '../../../utils/holeStandards';
import { OCCTScope } from '../OCCTScope';
import {
  batchBooleanShapes,
  executeClassifiedBooleanOp,
  extractSolidsFromShape,
  fuseShapes,
} from './booleanOps';
import { validateGeometry } from './geometryValidation';
import {
  combineShapesIntoCompound,
  ensureCompoundConstructors,
} from './makeTransform';

export interface MakeHoleParams {
  hole: HoleFeature;
  baseShape: TopoDS_Shape;
  allFeatures: FeatureNode[];
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>;
}

export interface MakeHoleResult {
  toolShape: TopoDS_Shape;
  resultSolid: TopoDS_Shape;
}

const TOP_OVERCUT_MARGIN = 0.5;
const PROFILE_EPS = 1e-6;
const MAX_THREAD_GROOVES = 40;

function isSamePoint3D(a: Vector3D, b: Vector3D, tol = 1e-4): boolean {
  return (
    Math.abs(a.x - b.x) <= tol &&
    Math.abs(a.y - b.y) <= tol &&
    Math.abs(a.z - b.z) <= tol
  );
}

function isSameNormal(a: Vector3D, b: Vector3D, tol = 1e-5): boolean {
  return (
    Math.abs(a.x - b.x) <= tol &&
    Math.abs(a.y - b.y) <= tol &&
    Math.abs(a.z - b.z) <= tol
  );
}

/**
 * 解析孔特徵所有 3D 定位點與表面外法向 (POINT 與非建構 CIRCLE/ARC 圓心 + placementPoints)
 */
export function resolveHoleLocations(
  hole: HoleFeature,
  allFeatures: FeatureNode[],
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>
): HolePlacementPoint[] {
  const locations: HolePlacementPoint[] = [];
  const sign = hole.isReversed ? -1 : 1;

  const pushUnique = (point: Vector3D, rawNormal: Vector3D) => {
    const n = normalizeVec(rawNormal);
    const effNormal: Vector3D = { x: n.x * sign, y: n.y * sign, z: n.z * sign };
    if (
      !locations.some(
        (loc) => isSamePoint3D(loc.point, point) && isSameNormal(loc.normal, effNormal)
      )
    ) {
      locations.push({ point: { ...point }, normal: effNormal });
    }
  };

  if (hole.sketchId) {
    const skFeat = allFeatures.find(
      (f): f is SketchFeature => f.id === hole.sketchId && f.type === 'SKETCH'
    );
    if (skFeat) {
      const plane = evaluatedSketchPlanes.get(skFeat.id) ?? skFeat.plane;
      for (const ent of Object.values(skFeat.entities ?? {})) {
        if (ent.type === 'POINT') {
          pushUnique(project2Dto3D(ent.position, plane), plane.normal);
        } else if ((ent.type === 'CIRCLE' || ent.type === 'ARC') && !ent.isConstruction) {
          pushUnique(project2Dto3D(ent.center, plane), plane.normal);
        }
      }
    }
  }

  if (hole.placementPoints && hole.placementPoints.length > 0) {
    for (const pp of hole.placementPoints) {
      pushUnique(pp.point, pp.normal);
    }
  }

  return locations;
}

/**
 * 計算有效孔深（支援 THROUGH_ALL 包圍盒自動貫穿計算）
 */
export function computeEffectiveHoleDepth(
  oc: OpenCascadeInstance,
  hole: HoleFeature,
  baseShape: TopoDS_Shape | undefined,
  scope: OCCTScope
): number {
  if (hole.depthType === 'THROUGH_ALL') {
    let diagSpan = 0;
    if (
      baseShape &&
      !baseShape.IsNull() &&
      typeof oc.Bnd_Box_1 === 'function' &&
      oc.BRepBndLib &&
      typeof oc.BRepBndLib.Add === 'function'
    ) {
      const bndBox = scope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(baseShape, bndBox, false);
      if (!bndBox.IsVoid()) {
        const cMin = scope.track(bndBox.CornerMin());
        const cMax = scope.track(bndBox.CornerMax());
        diagSpan = Math.hypot(
          cMax.X() - cMin.X(),
          cMax.Y() - cMin.Y(),
          cMax.Z() - cMin.Z()
        );
      }
    }
    return Math.max(Math.abs(hole.depth) || 0, diagSpan > 0 ? diagSpan * 2 + 50 : 1000);
  }
  return Math.abs(hole.depth);
}

interface ProfileRZ {
  r: number;
  z: number;
}

/**
 * 建立 2D 軸對稱孔剖面 (r >= 0 沿 xDir，z 沿表面外法向 outNormal)
 */
function buildHoleProfilePoints(hole: HoleFeature, effectiveDepth: number): ProfileRZ[] {
  const rMain = hole.diameter / 2;
  const points: ProfileRZ[] = [];
  const pushPt = (r: number, z: number) => {
    const prev = points[points.length - 1];
    if (prev && Math.hypot(prev.r - r, prev.z - z) <= PROFILE_EPS) {
      return;
    }
    points.push({ r, z });
  };

  pushPt(0, TOP_OVERCUT_MARGIN);

  let cylStartZ = 0;

  if (hole.holeCutType === 'COUNTERBORE') {
    const rCb = (hole.holeCutDiameter ?? hole.diameter * 1.6) / 2;
    const hCb = Math.min(hole.holeCutDepth ?? hole.diameter, effectiveDepth - 0.05);
    if (rCb > rMain + 1e-4 && hCb > 1e-4) {
      pushPt(rCb, TOP_OVERCUT_MARGIN);
      pushPt(rCb, -hCb);
      pushPt(rMain, -hCb);
      cylStartZ = -hCb;
    } else {
      pushPt(rMain, TOP_OVERCUT_MARGIN);
    }
  } else if (hole.holeCutType === 'COUNTERSINK') {
    const rCs = (hole.holeCutDiameter ?? hole.diameter * 2.0) / 2;
    const csAngle = hole.holeCutAngle ?? 90;
    const halfRad = ((csAngle / 2) * Math.PI) / 180;
    const tanHalf = Math.tan(halfRad);
    if (rCs > rMain + 1e-4 && tanHalf > 1e-6) {
      const hCs = (rCs - rMain) / tanHalf;
      pushPt(rCs, TOP_OVERCUT_MARGIN);
      pushPt(rCs, 0);
      if (hCs < effectiveDepth - 1e-4) {
        pushPt(rMain, -hCs);
        cylStartZ = -hCs;
      } else {
        const rEnd = Math.max(0, rCs - effectiveDepth * tanHalf);
        pushPt(rEnd, -effectiveDepth);
        pushPt(0, -effectiveDepth);
        return points;
      }
    } else {
      pushPt(rMain, TOP_OVERCUT_MARGIN);
    }
  } else {
    pushPt(rMain, TOP_OVERCUT_MARGIN);
  }

  // 主孔圓柱壁 (含可選 3D 實體螺紋環形牙槽幾何表現)
  const cylLength = effectiveDepth + cylStartZ;
  if (
    hole.threaded &&
    hole.modelThreadRelief &&
    hole.diameter >= 2.0 &&
    cylLength > 0.2
  ) {
    const pitch = Math.max(0.25, hole.threadPitch ?? 1.0);
    const reqThreadDepth =
      hole.threadDepth && hole.threadDepth > 0
        ? Math.min(hole.threadDepth, cylLength)
        : cylLength;
    const grooveCount = Math.min(
      MAX_THREAD_GROOVES,
      Math.floor((reqThreadDepth - 1e-4) / pitch)
    );
    const toothDepth = Math.min(0.45 * pitch, Math.max(0.12, 0.38 * pitch));

    if (grooveCount >= 1) {
      pushPt(rMain, cylStartZ);
      let curZ = cylStartZ;
      for (let g = 0; g < grooveCount; g++) {
        const zNext = curZ - pitch;
        if (zNext < -effectiveDepth + 1e-4) break;
        pushPt(rMain + toothDepth, curZ - 0.42 * pitch);
        pushPt(rMain + toothDepth, curZ - 0.58 * pitch);
        pushPt(rMain, zNext);
        curZ = zNext;
      }
    }
  }

  pushPt(rMain, -effectiveDepth);

  // 鑽孔底尖角 (118° / 135° / 平底)
  if (hole.drillPoint === 'ANGLED' && hole.depthType !== 'THROUGH_ALL') {
    const tipHalfRad = (((hole.drillPointAngle || 118) / 2) * Math.PI) / 180;
    const tanTip = Math.tan(tipHalfRad);
    const tipH = tanTip > 1e-6 ? rMain / tanTip : 0;
    pushPt(0, -(effectiveDepth + tipH));
  } else {
    pushPt(0, -effectiveDepth);
  }

  return points;
}

/**
 * 方法 A：以迴轉輪廓法建構乾淨單一 B-Rep 切削工具體
 * 回傳 untracked 之 TopoDS_Shape，由呼叫者追蹤管理
 */
function buildRevolvedHoleTool(
  oc: OpenCascadeInstance,
  origin: Vector3D,
  outNormal: Vector3D,
  hole: HoleFeature,
  effectiveDepth: number,
  scope: OCCTScope
): TopoDS_Shape {
  const nz = normalizeVec(outNormal);
  const nx = normalizeVec(chooseOrthogonalVector(nz));
  const profilePts = buildHoleProfilePoints(hole, effectiveDepth);

  if (profilePts.length < 3) {
    throw new Error('makeHole: insufficient profile points for revolved hole tool');
  }

  const pnts3D = profilePts.map((pt) =>
    scope.track(
      new oc.gp_Pnt_3(
        origin.x + pt.r * nx.x + pt.z * nz.x,
        origin.y + pt.r * nx.y + pt.z * nz.y,
        origin.z + pt.r * nx.z + pt.z * nz.z
      )
    )
  );

  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < pnts3D.length; i++) {
    const pA = pnts3D[i];
    const pB = pnts3D[(i + 1) % pnts3D.length];
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(pA, pB));
    if (!mkEdge.IsDone()) {
      throw new Error(`makeHole: BRepBuilderAPI_MakeEdge_3 failed at segment ${i}`);
    }
    const edge: TopoDS_Edge = scope.track(mkEdge.Edge());
    mkWire.Add_1(edge);
  }

  if (!mkWire.IsDone()) {
    throw new Error('makeHole: BRepBuilderAPI_MakeWire_1 failed');
  }
  const wire = scope.track(mkWire.Wire());

  const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
  if (!mkFace.IsDone()) {
    throw new Error('makeHole: BRepBuilderAPI_MakeFace_15 failed');
  }
  const profileFace = scope.track(mkFace.Face());

  const axOrigin = scope.track(new oc.gp_Pnt_3(origin.x, origin.y, origin.z));
  const axDir = scope.track(new oc.gp_Dir_4(nz.x, nz.y, nz.z));
  const holeAx1 = scope.track(new oc.gp_Ax1_2(axOrigin, axDir));

  const mkRevol = scope.track(
    new oc.BRepPrimAPI_MakeRevol_1(profileFace, holeAx1, 2 * Math.PI, false)
  );
  mkRevol.Build();
  if (!mkRevol.IsDone()) {
    throw new Error('makeHole: BRepPrimAPI_MakeRevol_1 failed');
  }
  const revolShape = mkRevol.Shape();
  if (!revolShape || revolShape.IsNull()) {
    throw new Error('makeHole: revolved hole tool shape is null');
  }

  if (typeof oc.BRepCheck_Analyzer === 'function') {
    const analyzer = scope.track(new oc.BRepCheck_Analyzer(revolShape, true));
    if (!analyzer.IsValid_1(revolShape)) {
      scope.track(revolShape);
      throw new Error('makeHole: revolved hole tool failed BRepCheck_Analyzer validation');
    }
  }

  return revolShape;
}

/**
 * 方法 B（回退複核）：使用 BRepPrimAPI_MakeCylinder_3 + BRepPrimAPI_MakeCone_3 組合單孔切削體
 */
function buildCompositeHoleTool(
  oc: OpenCascadeInstance,
  origin: Vector3D,
  outNormal: Vector3D,
  hole: HoleFeature,
  effectiveDepth: number,
  scope: OCCTScope
): TopoDS_Shape {
  if (typeof oc.BRepPrimAPI_MakeCylinder_3 !== 'function') {
    throw new Error('makeHole: BRepPrimAPI_MakeCylinder_3 is unavailable for fallback');
  }

  const nz = normalizeVec(outNormal);
  const cutDir: Vector3D = { x: -nz.x, y: -nz.y, z: -nz.z };
  const rMain = hole.diameter / 2;

  const topPnt = scope.track(
    new oc.gp_Pnt_3(
      origin.x + nz.x * TOP_OVERCUT_MARGIN,
      origin.y + nz.y * TOP_OVERCUT_MARGIN,
      origin.z + nz.z * TOP_OVERCUT_MARGIN
    )
  );
  const cutAxisDir = scope.track(new oc.gp_Dir_4(cutDir.x, cutDir.y, cutDir.z));
  const mainAx2 = scope.track(new oc.gp_Ax2_3(topPnt, cutAxisDir));

  const mkMainCyl = scope.track(
    new oc.BRepPrimAPI_MakeCylinder_3(mainAx2, rMain, effectiveDepth + TOP_OVERCUT_MARGIN)
  );
  mkMainCyl.Build();
  let accShape = mkMainCyl.Shape();

  if (hole.holeCutType === 'COUNTERBORE') {
    const rCb = (hole.holeCutDiameter ?? hole.diameter * 1.6) / 2;
    const hCb = Math.min(hole.holeCutDepth ?? hole.diameter, effectiveDepth - 0.05);
    if (rCb > rMain + 1e-4 && hCb > 1e-4) {
      const mkCbCyl = scope.track(
        new oc.BRepPrimAPI_MakeCylinder_3(mainAx2, rCb, hCb + TOP_OVERCUT_MARGIN)
      );
      mkCbCyl.Build();
      const cbShape = scope.track(mkCbCyl.Shape());
      scope.track(accShape);
      accShape = fuseShapes(oc, accShape, cbShape, scope);
    }
  } else if (
    hole.holeCutType === 'COUNTERSINK' &&
    typeof oc.BRepPrimAPI_MakeCone_3 === 'function'
  ) {
    const rCs = (hole.holeCutDiameter ?? hole.diameter * 2.0) / 2;
    const csAngle = hole.holeCutAngle ?? 90;
    const tanHalf = Math.tan(((csAngle / 2) * Math.PI) / 180);
    if (rCs > rMain + 1e-4 && tanHalf > 1e-6) {
      const hCs = (rCs - rMain) / tanHalf;
      const surfPnt = scope.track(new oc.gp_Pnt_3(origin.x, origin.y, origin.z));
      const surfAx2 = scope.track(new oc.gp_Ax2_3(surfPnt, cutAxisDir));
      const mkCsCone = scope.track(new oc.BRepPrimAPI_MakeCone_3(surfAx2, rCs, rMain, hCs));
      mkCsCone.Build();
      const csShape = scope.track(mkCsCone.Shape());
      scope.track(accShape);
      accShape = fuseShapes(oc, accShape, csShape, scope);
    }
  }

  if (
    hole.drillPoint === 'ANGLED' &&
    hole.depthType !== 'THROUGH_ALL' &&
    typeof oc.BRepPrimAPI_MakeCone_3 === 'function'
  ) {
    const tipHalfRad = (((hole.drillPointAngle || 118) / 2) * Math.PI) / 180;
    const tanTip = Math.tan(tipHalfRad);
    if (tanTip > 1e-6) {
      const tipH = rMain / tanTip;
      const tipBasePnt = scope.track(
        new oc.gp_Pnt_3(
          origin.x + cutDir.x * effectiveDepth,
          origin.y + cutDir.y * effectiveDepth,
          origin.z + cutDir.z * effectiveDepth
        )
      );
      const tipAx2 = scope.track(new oc.gp_Ax2_3(tipBasePnt, cutAxisDir));
      const mkTipCone = scope.track(new oc.BRepPrimAPI_MakeCone_3(tipAx2, rMain, 0, tipH));
      mkTipCone.Build();
      const tipShape = scope.track(mkTipCone.Shape());
      scope.track(accShape);
      accShape = fuseShapes(oc, accShape, tipShape, scope);
    }
  }

  return accShape;
}

function buildSingleHoleToolWithFallback(
  oc: OpenCascadeInstance,
  origin: Vector3D,
  outNormal: Vector3D,
  hole: HoleFeature,
  effectiveDepth: number,
  scope: OCCTScope
): TopoDS_Shape {
  try {
    return buildRevolvedHoleTool(oc, origin, outNormal, hole, effectiveDepth, scope);
  } catch (err) {
    if (hole.modelThreadRelief) {
      throw err;
    }
    return buildCompositeHoleTool(oc, origin, outNormal, hole, effectiveDepth, scope);
  }
}

/**
 * 建構完整工程標準孔切削工具體 (單孔為 Solid，多孔為 Compound)
 * 回傳 untracked 之 TopoDS_Shape，由呼叫者追蹤管理；若尚無定位點則回傳 null
 */
export function makeHoleToolShape(
  oc: OpenCascadeInstance,
  params: MakeHoleParams,
  scope: OCCTScope
): TopoDS_Shape | null {
  ensureCompoundConstructors(oc);
  const { hole, baseShape, allFeatures, evaluatedSketchPlanes } = params;

  const validation = validateHoleParameters({
    diameter: hole.diameter,
    depth: hole.depth,
    depthType: hole.depthType,
    holeCutType: hole.holeCutType,
    holeCutDiameter: hole.holeCutDiameter,
    holeCutDepth: hole.holeCutDepth,
    holeCutAngle: hole.holeCutAngle,
    drillPoint: hole.drillPoint,
    drillPointAngle: hole.drillPointAngle,
  });
  if (!validation.valid) {
    throw new Error(`HOLE ${hole.id}: ${validation.error}`);
  }

  const locations = resolveHoleLocations(hole, allFeatures, evaluatedSketchPlanes);
  if (locations.length === 0) {
    return null;
  }

  const effectiveDepth = computeEffectiveHoleDepth(oc, hole, baseShape, scope);

  // 依據相同法向分群：每個法向僅建構一次原型孔，其餘同向孔位以 BRepBuilderAPI_Transform_2 高速平移複製
  const holeSolids: TopoDS_Shape[] = [];
  const prototypes: Array<{ normal: Vector3D; origin: Vector3D; shape: TopoDS_Shape }> = [];

  for (const loc of locations) {
    const matchedProto = prototypes.find((p) => isSameNormal(p.normal, loc.normal));
    if (!matchedProto) {
      const protoShape = scope.track(
        buildSingleHoleToolWithFallback(
          oc,
          loc.point,
          loc.normal,
          hole,
          effectiveDepth,
          scope
        )
      );
      prototypes.push({ normal: loc.normal, origin: loc.point, shape: protoShape });
      holeSolids.push(protoShape);
    } else {
      const trsf = scope.track(new oc.gp_Trsf_1());
      const delta = scope.track(
        new oc.gp_Vec_4(
          loc.point.x - matchedProto.origin.x,
          loc.point.y - matchedProto.origin.y,
          loc.point.z - matchedProto.origin.z
        )
      );
      trsf.SetTranslation_1(delta);
      const xform = scope.track(
        new oc.BRepBuilderAPI_Transform_2(matchedProto.shape, trsf, true)
      );
      const movedHole = scope.track(xform.Shape());
      holeSolids.push(movedHole);
    }
  }

  if (holeSolids.length === 1) {
    scope.untrack(holeSolids[0]);
    return holeSolids[0];
  }

  const compoundTool = combineShapesIntoCompound(oc, holeSolids, scope);
  return compoundTool;
}

/**
 * 執行工程標準孔特徵：產出切削工具體並從基底實體切除，回傳 toolShape (tracked) 與 resultSolid (untracked)
 */
export function makeHole(
  oc: OpenCascadeInstance,
  params: MakeHoleParams,
  scope: OCCTScope
): MakeHoleResult {
  const { hole, baseShape } = params;
  if (!baseShape || baseShape.IsNull()) {
    throw new Error(`HOLE ${hole.id}: No base solid to cut hole from`);
  }

  const toolRaw = makeHoleToolShape(oc, params, scope);
  if (!toolRaw || toolRaw.IsNull()) {
    throw new Error(
      `HOLE ${hole.id}: 找不到有效的打孔定位點（請選擇含點/圓之草圖或直接點選 3D 表面座標）`
    );
  }
  const toolShape = scope.track(toolRaw);
  const subSolids = extractSolidsFromShape(oc, toolShape, scope);

  let resultSolid: TopoDS_Shape;

  if (subSolids.length >= 2) {
    // 多孔位：統一經由 batchBooleanShapes(..., 'CUT') 取得批次加速＋逐孔覆蓋驗證＋失敗自動退回逐件重試
    const batchRes = batchBooleanShapes(oc, baseShape, subSolids, 'CUT', true, scope, {
      nonDestructive: true,
      useBatch: true,
    });
    resultSolid = batchRes.shape;
  } else {
    // 單孔位：透過 executeClassifiedBooleanOp 強制驗證拓撲有效與實際體積減量，拒絕無警告卻回傳原形
    const cutReport = executeClassifiedBooleanOp(oc, 'CUT', baseShape, toolShape, scope, {
      simplify: true,
      allowFullCut: false,
      forbidCrossSolidContact: true,
    });

    const isAllowedStatus =
      cutReport.status === 'VALID_CHANGE' || cutReport.status === 'PROVEN_NO_INTERSECTION';
    if (!isAllowedStatus || !cutReport.shape || cutReport.shape.IsNull()) {
      if (cutReport.shape && cutReport.shape !== baseShape) {
        scope.track(cutReport.shape);
      }
      throw new Error(
        `HOLE ${hole.id}: 單孔布林切除遭拒絕 [${cutReport.status}] — ${cutReport.reason}`
      );
    }

    // 確認單孔結果通過共用幾何驗證契約 (1.1) 且在 VALID_CHANGE 下具備實質體積減量
    if (cutReport.status === 'VALID_CHANGE') {
      const volLoss = cutReport.baseVolume - cutReport.resultVolume;
      if (!(volLoss > 1e-6)) {
        if (cutReport.shape !== baseShape) {
          scope.track(cutReport.shape);
        }
        throw new Error(
          `HOLE ${hole.id}: 單孔切除未產生有效體積減量 (base=${cutReport.baseVolume.toFixed(4)}, result=${cutReport.resultVolume.toFixed(4)})`
        );
      }
      const validation =
        cutReport.validation ??
        validateGeometry(oc, cutReport.shape, scope, {
          expectedKind: 'MULTI_SOLID',
          operation: 'CUT',
          forbidCrossSolidContact: true,
          allowMultipleShellsPerSolid: true,
          allowEmpty: false,
        });
      if (!validation.valid) {
        if (cutReport.shape !== baseShape) {
          scope.track(cutReport.shape);
        }
        throw new Error(
          `HOLE ${hole.id}: 單孔幾何拓撲驗證未通過 [${validation.reasons.join(', ')}]`
        );
      }
    }

    if (cutReport.shape === baseShape && typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
      const copyScope = new OCCTScope();
      try {
        const copier = copyScope.track(new oc.BRepBuilderAPI_Copy_2(baseShape, true, false));
        resultSolid = copier.Shape();
      } finally {
        copyScope.dispose();
      }
    } else {
      resultSolid = cutReport.shape;
    }
  }

  if (!resultSolid || resultSolid.IsNull()) {
    throw new Error(`HOLE ${hole.id}: Boolean cut produced a null shape`);
  }

  return {
    toolShape,
    resultSolid,
  };
}
