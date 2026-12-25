/**
 * Sprint 2 收尾真實 OCCT 測試：DF03（方盒基準／孔與凸台去特徵／小圓角薄凸緣凹槽多厚度／跨傳輸錨點重核）+ DF01 極短預算受控保護
 * File: FreeWebCad/src/workers/__tests__/shellDefeatureAndMultiThickness.occt.test.ts
 *
 * 由本機 vitest.occt.config.ts 執行，遵循 loadRealOCCT + installOCCT76CompatLayer + 100% OCCTScope。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { installOCCT76CompatLayer, createBRepBuilder, createTopoDSCompound } from '../cad/occtCompat';
import { OCCTScope } from '../cad/OCCTScope';
import { makeThickSolid } from '../cad/operations/makeThickSolid';
import { cutShapes, fuseShapes } from '../cad/operations/booleanOps';
import { defeatureFacesWithVerification } from '../cad/operations/thickSolid/thickSolidDefeatureAndCavity';
import {
  encodeShapeForSandboxTransfer,
  decodeShapeFromSandboxTransfer,
  extractShellFaceAnchor,
  extractShellSolidAnchor,
  reverifyTransferredShellTargets,
} from '../cad/operations/thickSolid/shellBinTransfer';
import {
  computeShapeVolume,
  collectFacesWithTopology,
  computeShapeBBox,
  isShapeValid,
  countUniqueSolids,
} from '../cad/operations/thickSolid/thickSolidGeometryCheck';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { SHELL_V2_OPTIONS } from '../../types/worker-rpc';
import type { OpenCascadeInstance, TopoDS_Face, TopoDS_Shape } from '../../types/occ';

function getWasmHeapBytes(oc: OpenCascadeInstance): number {
  const mod = oc as OpenCascadeInstance & { HEAPU8?: Uint8Array };
  return mod.HEAPU8?.byteLength ?? 0;
}

function getEnumValue(enumObj: unknown, key: string): number | undefined {
  if (!enumObj || (typeof enumObj !== 'object' && typeof enumObj !== 'function')) return undefined;
  const entry = (enumObj as Record<string, unknown>)[key];
  if (typeof entry === 'number') return entry;
  if (typeof entry === 'object' && entry !== null && 'value' in entry) {
    const val = (entry as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

function makeTranslatedBox(
  oc: OpenCascadeInstance,
  dx: number,
  dy: number,
  dz: number,
  tx: number,
  ty: number,
  tz: number,
  scope: OCCTScope
): TopoDS_Shape {
  const rawBox = scope.track(scope.track(new oc.BRepPrimAPI_MakeBox_2(dx, dy, dz)).Shape());
  if (tx === 0 && ty === 0 && tz === 0) {
    return rawBox;
  }
  const trsf = scope.track(new oc.gp_Trsf_1());
  trsf.SetTranslation_1(scope.track(new oc.gp_Vec_4(tx, ty, tz)));
  const xform = scope.track(new oc.BRepBuilderAPI_Transform_2(rawBox, trsf, true));
  return scope.track(xform.Shape());
}

function makeVerticalCylinder(
  oc: OpenCascadeInstance,
  cx: number,
  cy: number,
  zMin: number,
  radius: number,
  height: number,
  scope: OCCTScope
): TopoDS_Shape {
  const ax2 = scope.track(
    new oc.gp_Ax2_3(
      scope.track(new oc.gp_Pnt_3(cx, cy, zMin)),
      scope.track(new oc.gp_Dir_4(0, 0, 1))
    )
  );
  const MakeCyl = oc.BRepPrimAPI_MakeCylinder_3;
  if (typeof MakeCyl !== 'function') {
    throw new Error('BRepPrimAPI_MakeCylinder_3 is unavailable');
  }
  const mkCyl = scope.track(new MakeCyl(ax2, radius, height));
  return scope.track(mkCyl.Shape());
}

function findPlanarFaceIndexByNormalAndAxis(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  axis: 0 | 1 | 2,
  targetCoord: number,
  scope: OCCTScope,
  tol = 0.2
): number {
  const faces = collectFacesWithTopology(oc, shape, scope);
  const planeVal = getEnumValue(oc.GeomAbs_SurfaceType, 'GeomAbs_Plane');
  let bestIdx = -1;
  let bestArea = -1;

  for (let i = 0; i < faces.length; i++) {
    const fi = faces[i];
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(fi.face, true));
    if (planeVal !== undefined && surf.GetType().value !== planeVal) continue;
    if (Math.abs(fi.centroid[axis] - targetCoord) <= tol && fi.area > bestArea) {
      bestArea = fi.area;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) {
    throw new Error(`Planar face not found at axis=${axis}, coord=${targetCoord}`);
  }
  return bestIdx;
}

function findCylindricalFacesNear(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  cx: number,
  cy: number,
  expectedRadius: number,
  scope: OCCTScope,
  opts?: { minCentroidZ?: number; radiusTol?: number; xyTol?: number }
): TopoDS_Face[] {
  const faces = collectFacesWithTopology(oc, shape, scope);
  const cylVal = getEnumValue(oc.GeomAbs_SurfaceType, 'GeomAbs_Cylinder');
  const radiusTol = opts?.radiusTol ?? 0.25;
  const xyTol = opts?.xyTol ?? 0.5;
  const minZ = opts?.minCentroidZ ?? -Infinity;
  const matches: TopoDS_Face[] = [];

  for (const fi of faces) {
    if (fi.centroid[2] < minZ) continue;
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(fi.face, true));
    if (cylVal !== undefined && surf.GetType().value !== cylVal) continue;
    if (typeof surf.Cylinder !== 'function') continue;
    const cyl = scope.track(surf.Cylinder());
    const radius = cyl.Radius();
    const loc = scope.track(cyl.Location());
    const distXY = Math.hypot(loc.X() - cx, loc.Y() - cy);
    if (Math.abs(radius - expectedRadius) <= radiusTol && distXY <= xyTol) {
      matches.push(fi.face);
    }
  }
  return matches;
}

function measurePointToNearestParallelFaceDistance(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  point: [number, number, number],
  axis: 0 | 1 | 2,
  expectedMinCoord: number,
  expectedMaxCoord: number,
  scope: OCCTScope
): number {
  const faces = collectFacesWithTopology(oc, shape, scope);
  const planeVal = getEnumValue(oc.GeomAbs_SurfaceType, 'GeomAbs_Plane');
  const pnt = scope.track(new oc.gp_Pnt_3(point[0], point[1], point[2]));
  const vtx = scope.track(scope.track(new oc.BRepBuilderAPI_MakeVertex(pnt)).Vertex());

  let bestDist = Infinity;
  for (const fi of faces) {
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(fi.face, true));
    if (planeVal !== undefined && surf.GetType().value !== planeVal) continue;
    const coord = fi.centroid[axis];
    if (coord < expectedMinCoord || coord > expectedMaxCoord) continue;
    const pln = scope.track(surf.Plane());
    const dir = scope.track(scope.track(pln.Axis()).Direction());
    const axisComp = axis === 0 ? Math.abs(dir.X()) : axis === 1 ? Math.abs(dir.Y()) : Math.abs(dir.Z());
    if (axisComp < 0.99) continue;

    const DistCtor = oc.BRepExtrema_DistShapeShape_2;
    const extFlag = oc.Extrema_ExtFlag;
    const extAlgo = oc.Extrema_ExtAlgo;
    if (typeof DistCtor !== 'function' || !extFlag || !extAlgo) {
      throw new Error('BRepExtrema_DistShapeShape_2 is unavailable');
    }
    const dss = scope.track(
      new DistCtor(
        vtx,
        fi.face,
        extFlag.Extrema_ExtFlag_MINMAX,
        extAlgo.Extrema_ExtAlgo_Grad
      )
    );
    if (dss.IsDone()) {
      const val = dss.Value();
      if (val < bestDist) {
        bestDist = val;
      }
    }
  }
  return bestDist;
}

function classifyPointInSolid(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  point: [number, number, number],
  scope: OCCTScope
): 'IN' | 'OUT' | 'ON' {
  const ClassifierCtor = oc.BRepClass3d_SolidClassifier_2;
  const topAbsState = oc.TopAbs_State;
  if (typeof ClassifierCtor !== 'function' || !topAbsState) {
    throw new Error('BRepClass3d_SolidClassifier_2 is unavailable');
  }
  const cls = scope.track(new ClassifierCtor(solid));
  const pt = scope.track(new oc.gp_Pnt_3(point[0], point[1], point[2]));
  cls.Perform(pt, 1e-3);
  const st = cls.State().value;
  if (st === topAbsState.TopAbs_IN.value) return 'IN';
  if (st === topAbsState.TopAbs_OUT.value) return 'OUT';
  return 'ON';
}

describe('Sprint 2 S2-8: DF03 Defeature / Multi-Thickness / Transfer Reverify & DF01 Controlled Guard', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    installOCCT76CompatLayer(oc);
  }, 60_000);

  it('DF03(a): 單開口 80×60×50 方盒厚 4 mm — 體積與 67776 相對誤差 < 0.1%（暖機後記錄耗時）', () => {
    const scope = new OCCTScope();
    try {
      const box = makeTranslatedBox(oc, 80, 60, 50, 0, 0, 0, scope);
      const topIdx = findPlanarFaceIndexByNormalAndAxis(oc, box, 2, 50, scope);
      const topRef = createTopoSubShapeRef(oc, box, 'FACE', topIdx, 'box-df03a', 'box-df03a:FACE', scope);

      // 暖機執行（排除首次編譯／快取冷啟動耗時）
      const warmShell = scope.track(
        makeThickSolid(
          oc,
          {
            baseShape: box,
            thickness: 4,
            openingFaces: [topRef],
            isOutward: false,
            deadlineMs: 2600,
            optionsBitmask: SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC,
          },
          scope
        )
      );
      expect(isShapeValid(oc, warmShell, scope)).toBe(true);

      // 正式量測
      const t0 = performance.now();
      const shelled = scope.track(
        makeThickSolid(
          oc,
          {
            baseShape: box,
            thickness: 4,
            openingFaces: [topRef],
            isOutward: false,
            deadlineMs: 2600,
            optionsBitmask: SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC,
          },
          scope
        )
      );
      const elapsedMs = performance.now() - t0;

      const vol = computeShapeVolume(oc, shelled, scope);
      const expectedVol = 67776;
      const relErr = Math.abs(vol - expectedVol) / expectedVol;

      console.info('[DF03a] 80x60x50 t=4 shell', {
        vol: Number(vol.toFixed(2)),
        expectedVol,
        relErrPct: Number((relErr * 100).toFixed(4)),
        elapsedMs: Number(elapsedMs.toFixed(2)),
      });

      expect(isShapeValid(oc, shelled, scope)).toBe(true);
      expect(countUniqueSolids(oc, shelled, scope)).toBe(1);
      expect(relErr).toBeLessThan(0.001);
    } finally {
      scope.dispose();
    }
  });

  it('DF03(b): 單孔移除與凸台移除（defeatureFacesWithVerification）— 目標移除且鄰近受保護孔洞完整保留', () => {
    const scope = new OCCTScope();
    try {
      // --- 1. 雙孔平板：移除 R6 目標孔，保護鄰近 R4 孔洞 ---
      const plate = makeTranslatedBox(oc, 80, 60, 20, 0, 0, 0, scope);
      const targetHoleTool = makeVerticalCylinder(oc, 24, 30, -2, 6, 24, scope);
      const protectedHoleTool = makeVerticalCylinder(oc, 58, 30, -2, 4, 24, scope);

      const plate1Hole = scope.track(cutShapes(oc, plate, targetHoleTool, scope));
      const plate2Holes = scope.track(cutShapes(oc, plate1Hole, protectedHoleTool, scope));
      expect(isShapeValid(oc, plate2Holes, scope)).toBe(true);

      const targetHoleFaces = findCylindricalFacesNear(oc, plate2Holes, 24, 30, 6, scope);
      const protectedHoleFaces = findCylindricalFacesNear(oc, plate2Holes, 58, 30, 4, scope);
      expect(targetHoleFaces.length).toBeGreaterThanOrEqual(1);
      expect(protectedHoleFaces.length).toBeGreaterThanOrEqual(1);

      const allPlateHoleFaces = collectFacesWithTopology(oc, plate2Holes, scope).map((fi) => fi.face);
      const protectedForHoleRemoval = allPlateHoleFaces.filter(
        (f) => !targetHoleFaces.some((tf) => tf.IsSame?.(f))
      );

      const holeRes = defeatureFacesWithVerification(
        oc,
        plate2Holes,
        targetHoleFaces,
        protectedForHoleRemoval,
        scope
      );
      expect(holeRes.ok).toBe(true);
      expect(holeRes.shape).not.toBeNull();
      expect(holeRes.verification?.ok).toBe(true);

      const afterHoleRemoved = holeRes.shape!;
      const expectedAfterHoleVol = 80 * 60 * 20 - Math.PI * 4 * 4 * 20;
      const holeVol = computeShapeVolume(oc, afterHoleRemoved, scope);
      expect(Math.abs(holeVol - expectedAfterHoleVol) / expectedAfterHoleVol).toBeLessThan(0.001);
      expect(findCylindricalFacesNear(oc, afterHoleRemoved, 24, 30, 6, scope).length).toBe(0);
      expect(findCylindricalFacesNear(oc, afterHoleRemoved, 58, 30, 4, scope).length).toBeGreaterThanOrEqual(1);

      // --- 2. 帶孔平板＋圓柱凸台：移除 R7×14 凸台，保護鄰近 R4 孔洞 ---
      const bossCyl = makeVerticalCylinder(oc, 24, 30, 20, 7, 14, scope);
      const plateWithBoss = scope.track(fuseShapes(oc, afterHoleRemoved, bossCyl, scope));
      expect(isShapeValid(oc, plateWithBoss, scope)).toBe(true);

      const allBossSolidFaces = collectFacesWithTopology(oc, plateWithBoss, scope);
      const bossFaces = allBossSolidFaces
        .filter((fi) => fi.centroid[2] > 20.5)
        .map((fi) => fi.face);
      expect(bossFaces.length).toBeGreaterThanOrEqual(2);

      const protectedForBossRemoval = allBossSolidFaces
        .map((fi) => fi.face)
        .filter((f) => !bossFaces.some((bf) => bf.IsSame?.(f)));

      const bossRes = defeatureFacesWithVerification(
        oc,
        plateWithBoss,
        bossFaces,
        protectedForBossRemoval,
        scope
      );
      expect(bossRes.ok).toBe(true);
      expect(bossRes.shape).not.toBeNull();
      expect(bossRes.verification?.ok).toBe(true);

      const afterBossRemoved = bossRes.shape!;
      const bossRemovedVol = computeShapeVolume(oc, afterBossRemoved, scope);
      const bboxAfterBoss = computeShapeBBox(oc, afterBossRemoved, scope);
      expect(bboxAfterBoss).not.toBeNull();
      expect(Math.abs(bboxAfterBoss!.max[2] - 20)).toBeLessThanOrEqual(0.05);
      expect(Math.abs(bossRemovedVol - expectedAfterHoleVol) / expectedAfterHoleVol).toBeLessThan(0.001);
      expect(findCylindricalFacesNear(oc, afterBossRemoved, 24, 30, 7, scope).length).toBe(0);
      expect(findCylindricalFacesNear(oc, afterBossRemoved, 58, 30, 4, scope).length).toBeGreaterThanOrEqual(1);
    } finally {
      scope.dispose();
    }
  });

  it('DF03(c): 小圓角、薄凸緣、凹槽與逐面不同厚度抽殼 — 外形復原、開口正確、平直壁厚誤差 ≤ 0.05 mm', () => {
    const scope = new OCCTScope();
    try {
      const baseBox = makeTranslatedBox(oc, 80, 60, 50, 0, 0, 0, scope);

      // 小圓角 R2.5 (< 壁厚 4 mm)，施於 (x=0, y=0) 垂直外邊
      const mkFil = scope.track(
        new oc.BRepFilletAPI_MakeFillet(baseBox, oc.ChFi3d_FilletShape.ChFi3d_Rational)
      );
      const expE = scope.track(
        new oc.TopExp_Explorer_2(
          baseBox,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      const filletedEdges: TopoDS_Shape[] = [];
      let filletedEdgeCount = 0;
      while (expE.More()) {
        const edge = scope.track(oc.TopoDS.Edge_1(scope.track(expE.Current())));
        if (!filletedEdges.some((e) => e.IsSame?.(edge))) {
          const props = scope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.LinearProperties(edge, props, false, false);
          const cm = scope.track(props.CentreOfMass());
          if (Math.abs(cm.X()) < 0.1 && Math.abs(cm.Y()) < 0.1 && Math.abs(props.Mass() - 50) < 0.5) {
            mkFil.Add_2(2.5, edge);
            filletedEdges.push(edge);
            filletedEdgeCount += 1;
          }
        }
        expE.Next();
      }
      expect(filletedEdgeCount).toBe(1);
      mkFil.Build();
      expect(mkFil.IsDone()).toBe(true);
      const filletedBox = scope.track(mkFil.Shape());

      // 薄凸緣（厚 3 mm <= 4 mm 壁厚）配置於 +X 外側中段 z ∈ [15, 18]
      const thinFlange = makeTranslatedBox(oc, 12, 40, 3, 80, 10, 15, scope);
      const withFlange = scope.track(fuseShapes(oc, filletedBox, thinFlange, scope));

      // 凹槽 / 口袋（深 3 mm）配置於 +Y 外側面中段 x ∈ [25, 55], z ∈ [15, 35]
      const pocketTool = makeTranslatedBox(oc, 30, 5, 20, 25, 57, 15, scope);
      const compositeSolid = scope.track(cutShapes(oc, withFlange, pocketTool, scope));
      expect(isShapeValid(oc, compositeSolid, scope)).toBe(true);

      const origVol = computeShapeVolume(oc, compositeSolid, scope);
      const topIdx = findPlanarFaceIndexByNormalAndAxis(oc, compositeSolid, 2, 50, scope);
      const bottomIdx = findPlanarFaceIndexByNormalAndAxis(oc, compositeSolid, 2, 0, scope);

      const topRef = createTopoSubShapeRef(
        oc,
        compositeSolid,
        'FACE',
        topIdx,
        'df03c',
        'df03c:FACE',
        scope
      );
      const bottomRef = createTopoSubShapeRef(
        oc,
        compositeSolid,
        'FACE',
        bottomIdx,
        'df03c',
        'df03c:FACE',
        scope
      );

      const shelled = scope.track(
        makeThickSolid(
          oc,
          {
            baseShape: compositeSolid,
            thickness: 4,
            openingFaces: [topRef],
            isOutward: false,
            deadlineMs: 2800,
            optionsBitmask: SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC,
            faceThicknessOverrides: [
              {
                id: 'ov-bottom-8',
                thickness: 8,
                faces: [bottomRef],
              },
            ],
          },
          scope
        )
      );

      expect(isShapeValid(oc, shelled, scope)).toBe(true);
      expect(countUniqueSolids(oc, shelled, scope)).toBe(1);
      const shelledVol = computeShapeVolume(oc, shelled, scope);
      expect(shelledVol).toBeGreaterThan(0);
      expect(shelledVol).toBeLessThan(origVol);

      // 外形復原：含 +X 薄凸緣之包圍盒須維持 92 × 60 × 50 mm
      const bbox = computeShapeBBox(oc, shelled, scope);
      expect(bbox).not.toBeNull();
      expect(Math.abs(bbox!.spans[0] - 92)).toBeLessThanOrEqual(0.2);
      expect(Math.abs(bbox!.spans[1] - 60)).toBeLessThanOrEqual(0.2);
      expect(Math.abs(bbox!.spans[2] - 50)).toBeLessThanOrEqual(0.2);

      // 開口位置正確：頂部中央 (40, 30, 49) 必須為 OUT（貫通開口），側壁實體點 (40, 2, 25) 必須為 IN
      expect(classifyPointInSolid(oc, shelled, [40, 30, 49], scope)).toBe('OUT');
      expect(classifyPointInSolid(oc, shelled, [40, 2, 25], scope)).toBe('IN');
      expect(classifyPointInSolid(oc, shelled, [40, 30, 6], scope)).toBe('IN');
      expect(classifyPointInSolid(oc, shelled, [40, 30, 10], scope)).toBe('OUT');

      // 平直區域壁厚精準量測：一般側壁 = 4.00 mm (±0.05)，底部覆寫區 = 8.00 mm (±0.05)
      const sideWallMeasured = measurePointToNearestParallelFaceDistance(
        oc,
        shelled,
        [40, 0, 25],
        1,
        2,
        8,
        scope
      );
      const leftWallMeasured = measurePointToNearestParallelFaceDistance(
        oc,
        shelled,
        [0, 42, 25],
        0,
        2,
        8,
        scope
      );
      const bottomWallMeasured = measurePointToNearestParallelFaceDistance(
        oc,
        shelled,
        [40, 30, 0],
        2,
        4,
        12,
        scope
      );

      console.info('[DF03c] Fillet + ThinFlange + Pocket + Multi-Thickness', {
        spans: bbox!.spans.map((v) => Number(v.toFixed(2))),
        sideWallMeasured: Number(sideWallMeasured.toFixed(4)),
        leftWallMeasured: Number(leftWallMeasured.toFixed(4)),
        bottomWallMeasured: Number(bottomWallMeasured.toFixed(4)),
      });

      expect(Math.abs(sideWallMeasured - 4.0)).toBeLessThanOrEqual(0.05);
      expect(Math.abs(leftWallMeasured - 4.0)).toBeLessThanOrEqual(0.05);
      expect(Math.abs(bottomWallMeasured - 8.0)).toBeLessThanOrEqual(0.05);
    } finally {
      scope.dispose();
    }
  });

  it('DF03(d): 跨傳輸重核（BINTOOLS / BREP_ASCII）— 目標實體、開口面與多厚度錨點皆正確重核，並拒絕歧義／錯誤錨點', () => {
    const scope = new OCCTScope();
    try {
      const solidA = makeTranslatedBox(oc, 40, 30, 20, 0, 0, 0, scope);
      const solidB = makeTranslatedBox(oc, 50, 35, 25, 80, 0, 0, scope);
      const builder = scope.track(createBRepBuilder(oc));
      const compound = scope.track(createTopoDSCompound(oc));
      builder.MakeCompound(compound);
      builder.Add(compound, solidA);
      builder.Add(compound, solidB);

      const solidBAnchor = extractShellSolidAnchor(oc, compound, 1, scope);
      const allSub = buildSubShapeIndex(oc, compound, scope);
      const faces = collectFacesWithTopology(oc, compound, scope);

      // 找出屬於 solidB（x >= 79.5）之頂面 (z = 25) 與底面 (z = 0)
      const solidBTopIdx = faces.findIndex(
        (fi) => fi.centroid[0] > 79.5 && Math.abs(fi.centroid[2] - 25) < 0.2
      );
      const solidBBottomIdx = faces.findIndex(
        (fi) => fi.centroid[0] > 79.5 && Math.abs(fi.centroid[2] - 0) < 0.2
      );
      expect(solidBTopIdx).toBeGreaterThanOrEqual(0);
      expect(solidBBottomIdx).toBeGreaterThanOrEqual(0);
      expect(allSub.faceCount).toBe(12);

      const openingAnchor = extractShellFaceAnchor(oc, compound, solidBTopIdx, 'solidB:top', scope);
      const overrideAnchor = extractShellFaceAnchor(
        oc,
        compound,
        solidBBottomIdx,
        'solidB:bottom',
        scope
      );

      const encodedNative = encodeShapeForSandboxTransfer(oc, compound, scope);
      const transferPairs: Array<{ format: 'BINTOOLS' | 'BREP_ASCII'; buffer: ArrayBuffer }> = [
        { format: encodedNative.format, buffer: encodedNative.buffer },
      ];

      // 若當前 WASM 亦支援 ASCII BRep 串流，一併驗證 BREP_ASCII 往返
      if (
        encodedNative.format !== 'BREP_ASCII' &&
        oc.FwcKernelFacade &&
        typeof oc.FwcKernelFacade.WriteBRepToString === 'function' &&
        typeof oc.FwcKernelFacade.ReadBRepFromString === 'function'
      ) {
        const brepText = oc.FwcKernelFacade.WriteBRepToString(compound);
        const bytes = new TextEncoder().encode(brepText);
        transferPairs.push({ format: 'BREP_ASCII', buffer: bytes.buffer.slice(0) });
      }

      for (const pair of transferPairs) {
        const decoded = decodeShapeFromSandboxTransfer(oc, pair.buffer, pair.format, scope);
        const verified = reverifyTransferredShellTargets(
          oc,
          decoded,
          {
            targetSolidAnchor: solidBAnchor,
            openingFaceIndices: [solidBTopIdx],
            openingFaceAnchors: [openingAnchor],
            faceThicknessOverrides: [
              {
                thickness: 6,
                faceIndices: [solidBBottomIdx],
                faceAnchors: [overrideAnchor],
              },
            ],
          },
          scope
        );
        expect(verified.ok).toBe(true);
        if (verified.ok) {
          expect(verified.targetSolidIndex).toBe(1);
          expect(verified.openingFaceIndices).toEqual([solidBTopIdx]);
          expect(verified.faceThicknessOverrides[0].faceIndices).toEqual([solidBBottomIdx]);
        }

        // 注入錯誤索引但正確幾何錨點 -> 應自動重排並唯一匹配成功
        const reordered = reverifyTransferredShellTargets(
          oc,
          decoded,
          {
            targetSolidAnchor: solidBAnchor,
            openingFaceIndices: [0],
            openingFaceAnchors: [{ ...openingAnchor, expectedIndex: 0 }],
          },
          scope
        );
        expect(reordered.ok).toBe(true);
        if (reordered.ok) {
          expect(reordered.openingFaceIndices).toEqual([solidBTopIdx]);
          expect(reordered.reorderedOpeningFaces).toContain(solidBTopIdx);
        }

        // 拒絕 1：實體數量不符
        const badSolidCount = reverifyTransferredShellTargets(
          oc,
          decoded,
          { targetSolidAnchor: { ...solidBAnchor, solidCount: 5 } },
          scope
        );
        expect(badSolidCount.ok).toBe(false);

        // 拒絕 2：錯誤開口面面積／質心錨點
        const badFaceAnchor = reverifyTransferredShellTargets(
          oc,
          decoded,
          {
            targetSolidAnchor: solidBAnchor,
            openingFaceIndices: [solidBTopIdx],
            openingFaceAnchors: [
              {
                ...openingAnchor,
                area: openingAnchor.area * 3,
                centroid: [999, 999, 999],
              },
            ],
          },
          scope
        );
        expect(badFaceAnchor.ok).toBe(false);

        // 拒絕 3：開口面與逐面厚度覆寫面發生衝突
        const conflictOverride = reverifyTransferredShellTargets(
          oc,
          decoded,
          {
            targetSolidAnchor: solidBAnchor,
            openingFaceIndices: [solidBTopIdx],
            openingFaceAnchors: [openingAnchor],
            faceThicknessOverrides: [
              {
                thickness: 6,
                faceIndices: [solidBTopIdx],
                faceAnchors: [openingAnchor],
              },
            ],
          },
          scope
        );
        expect(conflictOverride.ok).toBe(false);

        // 拒絕 4：無錨點索引越界／屬於錯誤實體
        const wrongSolidFace = reverifyTransferredShellTargets(
          oc,
          decoded,
          {
            targetSolidAnchor: solidBAnchor,
            openingFaceIndices: [0],
          },
          scope
        );
        expect(wrongSolidFace.ok).toBe(false);
      }

      // 拒絕 5：雙同尺寸實體（完全對稱）且 expectedSolidIndex 越界 -> 必須判定歧義拒絕
      const symA = makeTranslatedBox(oc, 30, 30, 30, 0, 0, 0, scope);
      const symB = makeTranslatedBox(oc, 30, 30, 30, 0, 0, 0, scope);
      const symBuilder = scope.track(createBRepBuilder(oc));
      const symCompound = scope.track(createTopoDSCompound(oc));
      symBuilder.MakeCompound(symCompound);
      symBuilder.Add(symCompound, symA);
      symBuilder.Add(symCompound, symB);
      const symAnchor = extractShellSolidAnchor(oc, symCompound, 0, scope);
      const symEncoded = encodeShapeForSandboxTransfer(oc, symCompound, scope);
      const symDecoded = decodeShapeFromSandboxTransfer(oc, symEncoded.buffer, symEncoded.format, scope);
      const ambiguousSolid = reverifyTransferredShellTargets(
        oc,
        symDecoded,
        {
          targetSolidAnchor: { ...symAnchor, expectedSolidIndex: 99 },
        },
        scope
      );
      expect(ambiguousSolid.ok).toBe(false);
    } finally {
      scope.dispose();
    }
  });

  it('DF01 受控保護：極短 deadlineMs 在預算內受控失敗退出，且不影響下一個普通方盒正常抽殼成功', () => {
    const scope = new OCCTScope();
    try {
      const box1 = makeTranslatedBox(oc, 80, 60, 50, 0, 0, 0, scope);
      const topIdx1 = findPlanarFaceIndexByNormalAndAxis(oc, box1, 2, 50, scope);
      const topRef1 = createTopoSubShapeRef(oc, box1, 'FACE', topIdx1, 'df01-short', 'df01-short:FACE', scope);

      const heapBefore = getWasmHeapBytes(oc);
      const tShortStart = performance.now();
      let caughtError: Error | null = null;
      try {
        const res = makeThickSolid(
          oc,
          {
            baseShape: box1,
            thickness: 4,
            openingFaces: [topRef1],
            isOutward: false,
            deadlineMs: 5,
            optionsBitmask: SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC,
          },
          scope
        );
        scope.track(res);
      } catch (err: unknown) {
        caughtError = err instanceof Error ? err : new Error(String(err));
      }
      const shortElapsedMs = performance.now() - tShortStart;

      expect(caughtError).not.toBeNull();
      expect(caughtError!.message).toMatch(/deadline|exceeded|aborted/i);
      expect(shortElapsedMs).toBeLessThan(500);

      // 緊接著執行普通方盒正常抽殼 -> 必須零殘留狀態且精確通過
      const box2 = makeTranslatedBox(oc, 80, 60, 50, 0, 0, 0, scope);
      const topIdx2 = findPlanarFaceIndexByNormalAndAxis(oc, box2, 2, 50, scope);
      const topRef2 = createTopoSubShapeRef(oc, box2, 'FACE', topIdx2, 'df01-ok', 'df01-ok:FACE', scope);

      const shelled2 = scope.track(
        makeThickSolid(
          oc,
          {
            baseShape: box2,
            thickness: 4,
            openingFaces: [topRef2],
            isOutward: false,
            deadlineMs: 2600,
            optionsBitmask: SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC,
          },
          scope
        )
      );
      const heapAfter = getWasmHeapBytes(oc);
      const vol2 = computeShapeVolume(oc, shelled2, scope);

      expect(isShapeValid(oc, shelled2, scope)).toBe(true);
      expect(countUniqueSolids(oc, shelled2, scope)).toBe(1);
      expect(Math.abs(vol2 - 67776) / 67776).toBeLessThan(0.001);
      expect(heapAfter - heapBefore).toBeLessThan(16 * 1024 * 1024);
    } finally {
      scope.dispose();
    }
  });
});
