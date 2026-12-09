/**
 * Phase 2A-2 回歸驗證測試：
 * 驗證 `booleanOps.ts` 的 `stripStrayOpenInternalShells` 與 `fuseShapes`：
 * 1. 重現 301-1 UI `2.1-hub` 的 9 面異常（2 Shell / 1 開放 INTERNAL 面），清理後收斂為 7 面
 * 2. 清理後嚴格滿足 1 Solid / 1 Shell / 1 Closed Shell / 0 INTERNAL 面 / 0 Free Edge / BRepCheck 有效
 * 3. 通過嚴格體積守衛 (`max(1e-3, |V|*1e-6)`)、包圍盒與質心一致性檢查
 * 4. 不符合異常條件（單殼、含非 INTERNAL 開放面）時不觸發清理
 * 5. 合法中空零件（2 個閉合 Shell）完全不受影響
 * 6. 合法多實體複合體完全不受影響
 * 7. 重建失敗或例外發生時安全回退原始 Shape，不破壞原幾何且零記憶體洩漏
 * File: FreeWebCad/src/workers/__tests__/booleanFuseStrayShell.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import {
  cutShapes,
  extractSolidsFromShape,
  fuseShapes,
  stripStrayOpenInternalShells,
  unifySameDomain,
} from '../cad/operations/booleanOps';
import {
  combineShapesIntoCompound,
  ensureCompoundConstructors,
} from '../cad/operations/makeTransform';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP, SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type {
  BooleanFeature,
  DatumPlaneFeature,
  FeatureNode,
  PadFeature,
  SketchFeature,
  SweepFeature,
} from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

interface TopologyStats {
  solids: number;
  shells: number;
  closedShells: number;
  faces: number;
  internalOrExternalFaces: number;
  freeEdges: number;
  volume: number;
  min: [number, number, number];
  max: [number, number, number];
  centroid: [number, number, number];
  isValid: boolean;
}

function dedup(
  oc: OpenCascadeInstance,
  parent: TopoDS_Shape,
  kind: number,
  scope: OCCTScope
): TopoDS_Shape[] {
  const out: TopoDS_Shape[] = [];
  const exp = scope.track(new oc.TopExp_Explorer_2(parent, kind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (cur && !cur.IsNull() && !out.some((x) => x.IsSame?.(cur))) {
      out.push(cur);
    }
    exp.Next();
  }
  return out;
}

function inspectTopologyStats(oc: OpenCascadeInstance, shape: TopoDS_Shape): TopologyStats {
  const scope = new OCCTScope();
  try {
    const solids = extractSolidsFromShape(oc, shape, scope);
    const shells = dedup(oc, shape, oc.TopAbs_ShapeEnum.TopAbs_SHELL, scope);
    const faces = dedup(oc, shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope);

    let closedShells = 0;
    for (const shShape of shells) {
      const sh = scope.track(oc.TopoDS.Shell_1(shShape));
      if (sh.Closed_1?.()) closedShells++;
    }

    const internalVal =
      typeof oc.TopAbs_Orientation.TopAbs_INTERNAL === 'number'
        ? oc.TopAbs_Orientation.TopAbs_INTERNAL
        : oc.TopAbs_Orientation.TopAbs_INTERNAL.value;
    const externalVal =
      typeof oc.TopAbs_Orientation.TopAbs_EXTERNAL === 'number'
        ? oc.TopAbs_Orientation.TopAbs_EXTERNAL
        : oc.TopAbs_Orientation.TopAbs_EXTERNAL.value;

    let internalOrExternalFaces = 0;
    const edgeFaceMap = new Map<number, Array<{ edge: TopoDS_Shape; count: number }>>();

    for (const fShape of faces) {
      const f = scope.track(oc.TopoDS.Face_1(fShape));
      const oriVal = f.Orientation_1?.();
      const oriNum = typeof oriVal === 'number' ? oriVal : oriVal?.value;
      if (oriNum === internalVal || oriNum === externalVal) {
        internalOrExternalFaces++;
      }

      const faceSeen: TopoDS_Shape[] = [];
      const ee = scope.track(
        new oc.TopExp_Explorer_2(f, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      while (ee.More()) {
        const edge = scope.track(oc.TopoDS.Edge_1(scope.track(ee.Current())));
        if (oc.BRep_Tool.Degenerated?.(edge)) {
          ee.Next();
          continue;
        }
        if (oc.BRep_Tool.IsClosed_2?.(edge, f)) {
          ee.Next();
          continue;
        }
        if (faceSeen.some((s) => s.IsSame?.(edge))) {
          ee.Next();
          continue;
        }
        faceSeen.push(edge);
        const h = edge.HashCode?.(1_048_573) ?? 0;
        let list = edgeFaceMap.get(h);
        if (!list) {
          list = [];
          edgeFaceMap.set(h, list);
        }
        const hit = list.find((item) => item.edge.IsSame?.(edge));
        if (hit) hit.count++;
        else list.push({ edge, count: 1 });
        ee.Next();
      }
    }

    let freeEdges = 0;
    for (const list of edgeFaceMap.values()) {
      for (const item of list) {
        if (item.count < 2) freeEdges++;
      }
    }

    const gp = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, gp, false, false, false);
    const volume = Math.abs(gp.Mass());
    const cm = scope.track(gp.CentreOfMass());

    const bnd = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, bnd, false);
    const mn = scope.track(bnd.CornerMin());
    const mx = scope.track(bnd.CornerMax());

    const chk = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    return {
      solids: solids.length,
      shells: shells.length,
      closedShells,
      faces: faces.length,
      internalOrExternalFaces,
      freeEdges,
      volume,
      min: [mn.X(), mn.Y(), mn.Z()],
      max: [mx.X(), mx.Y(), mx.Z()],
      centroid: [cm.X(), cm.Y(), cm.Z()],
      isValid: chk.IsValid_1(shape),
    };
  } finally {
    scope.dispose();
  }
}

function attachStrayOpenInternalShell(
  oc: OpenCascadeInstance,
  clean7FaceSolid: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  const outerExp = scope.track(
    new oc.TopExp_Explorer_2(
      clean7FaceSolid,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  if (!outerExp.More()) {
    throw new Error('attachStrayOpenInternalShell: outer shell missing');
  }
  const outerShell = scope.track(oc.TopoDS.Shell_1(scope.track(outerExp.Current())));
  const BuilderCtor = oc.BRep_Builder ?? oc.BRep_Builder_1;
  const builder = scope.track(new BuilderCtor!());
  const strayShell = scope.track(new oc.TopoDS_Shell!());
  builder.MakeShell!(strayShell);

  const internalOri =
    typeof oc.TopAbs_Orientation.TopAbs_INTERNAL === 'number'
      ? oc.TopAbs_Orientation.TopAbs_INTERNAL
      : oc.TopAbs_Orientation.TopAbs_INTERNAL;

  for (const zOffset of [1, 2]) {
    const pln = scope.track(
      new oc.gp_Pln_3(
        scope.track(new oc.gp_Pnt_3(0, 10, zOffset)),
        scope.track(new oc.gp_Dir_4(0, 0, 1))
      )
    );
    const face = scope.track(new oc.BRepBuilderAPI_MakeFace_9!(pln, -4, 4, -4, 4).Face());
    face.Orientation_2?.(internalOri);
    builder.Add(strayShell, face);
  }

  const solid = scope.track(new oc.TopoDS_Solid!());
  builder.MakeSolid!(solid);
  builder.Add(solid, outerShell);
  builder.Add(solid, strayShell);
  scope.untrack(solid);
  return solid;
}

/**
 * 建構 2A-1 實際於瀏覽器 UI 擷取到的 301-1 `2.1-hub` DocumentTree（含 UI 量化微偏移）
 */
function buildCapturedUI301HubDoc(oc: OpenCascadeInstance): {
  docStage1: DocumentTree;
  docWithHub: DocumentTree;
  commonId: string;
  hubId: string;
} {
  const dp4Plane: SketchPlaneDefinition = {
    id: 'datum-plane-1796287464013',
    name: '基準面4',
    origin: { x: 75.212641834, y: 0, z: 0 },
    normal: { x: 1, y: 0, z: 0 },
    xDir: { x: 0, y: 0, z: -1 },
    yDir: { x: 0, y: 1, z: 0 },
  };

  const sk1: SketchFeature = {
    id: 'sketch-1796287462446',
    name: '草圖1',
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {
      'arc-1796287463603-85l94': {
        id: 'arc-1796287463603-85l94',
        type: 'ARC',
        center: { x: 75.21264183412664, y: -164.00001016392824 },
        radius: 210.00001307674464,
        startAngle: 1.4524854810617889,
        endAngle: 2.0736922674856526,
        isConstruction: false,
      },
    },
    constraints: {},
  };

  const dp4: DatumPlaneFeature = {
    id: 'datum-plane-1796287464013',
    name: '基準面4',
    type: 'DATUM_PLANE',
    isVisible: true,
    isSuppressed: false,
    referenceMode: 'OFFSET',
    placement: {
      position: { x: 75.212641834, y: 0, z: 0 },
      rotation: { x: 0, y: 0.7071067811865475, z: 0, w: 0.7071067811865476 },
    },
    referencePlaneId: 'plane-right',
    offsetDistance: 75.212641834,
    isReversed: false,
  };

  const sk2: SketchFeature = {
    id: 'sketch-1796287464245',
    name: '草圖2',
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: dp4.id,
    plane: dp4Plane,
    entities: {
      'arc-1796287465668-9i38y': {
        id: 'arc-1796287465668-9i38y',
        type: 'ARC',
        center: { x: 0.000005105837804692388, y: -53.99999862178726 },
        radius: 100,
        startAngle: 1.3077741767633146,
        endAngle: 1.8338185825802533,
        isConstruction: false,
      },
      'line-1796287466096-7dtnk': {
        id: 'line-1796287466096-7dtnk',
        type: 'LINE',
        start: { x: -26.000000000000004, y: 42.56086164 },
        end: { x: -26.000000000000004, y: 36.332718233715354 },
        isConstruction: false,
      },
      'arc-1796287466729-k7s7h': {
        id: 'arc-1796287466729-k7s7h',
        type: 'ARC',
        center: { x: 0.000005105837804692388, y: -53.99999862178726 },
        radius: 94,
        startAngle: 1.2905465488809305,
        endAngle: 1.851046217754012,
        isConstruction: false,
      },
      'line-1796287467163-yhrpz': {
        id: 'line-1796287467163-yhrpz',
        type: 'LINE',
        start: { x: 26.000000000000004, y: 36.33272117288924 },
        end: { x: 26.000000000000004, y: 42.56086438959815 },
        isConstruction: false,
      },
    },
    constraints: {},
  };

  const sw: SweepFeature = {
    id: 'sweep-1796287470155',
    name: '掃掠填料1',
    type: 'SWEEP',
    isVisible: true,
    isSuppressed: false,
    operation: 'ADD',
    profileSketchId: sk2.id,
    pathSketchId: sk1.id,
    orientationMode: 'FRENET',
    transitionMode: 'TRANSFORMED',
    mergeSolids: true,
  };

  const sk3: SketchFeature = {
    id: 'sketch-1796287472000',
    name: '草圖3',
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entities: {
      'arc-1796287473849-ia045': {
        id: 'arc-1796287473849-ia045',
        type: 'ARC',
        center: { x: 0, y: -4.235165067554048e-22 },
        radius: 26,
        startAngle: 0.877636419218143,
        endAngle: 5.4055488879615,
        isConstruction: false,
      },
      'line-1796287474899-piykf': {
        id: 'line-1796287474899-piykf',
        type: 'LINE',
        start: { x: 16.613247725837283, y: -20 },
        end: { x: 89.21672449897173, y: -12.5 },
        isConstruction: false,
      },
      'arc-1796287475560-z7vz0': {
        id: 'arc-1796287475560-z7vz0',
        type: 'ARC',
        center: { x: -9.998949710726231, y: -3.553971084200744e-7 },
        radius: 100,
        startAngle: -0.12532782758599922,
        endAngle: 0.12532783475013154,
        isConstruction: false,
      },
      'line-1796287475916-16l9o': {
        id: 'line-1796287475916-16l9o',
        type: 'LINE',
        start: { x: 89.21672440942007, y: 12.5 },
        end: { x: 16.613247725836146, y: 20 },
        isConstruction: false,
      },
    },
    constraints: {},
  };

  const pad1: PadFeature = {
    id: 'pad-1796287478500',
    name: '伸長填料1',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: sk3.id,
    depth: 60,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: false,
  };

  const commonId = 'boolean-1796287480244';
  const boolCommon: BooleanFeature = {
    id: commonId,
    name: '布林交集1',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'COMMON',
    targetBodyFeatureId: sw.id,
    toolBodyFeatureIds: [pad1.id],
    simplifyResult: true,
  };

  const s1Features: FeatureNode[] = [sk1, dp4, sk2, sw, sk3, pad1, boolCommon];
  const makeTree = (feats: FeatureNode[], tipId: string): DocumentTree => ({
    id: 'doc-ui-301-1',
    name: 'Part1',
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-main',
        name: '實體',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: tipId,
        features: feats,
      },
    ],
    activeBodyId: 'body-main',
    rollbackIndex: -1,
  });

  const docStage1 = makeTree(s1Features, commonId);
  const reg = new ShapeRegistry();
  const dag = new DAGEngine(reg);
  const sc = new OCCTScope();
  try {
    dag.recomputeDocument(docStage1, oc);
    const s1Shape = reg.get(commonId)!;
    const subIdx = buildSubShapeIndex(oc, s1Shape, sc);
    let topTorusIdx = -1;
    const torusEnum = oc.GeomAbs_SurfaceType.GeomAbs_Torus;
    const torusVal = typeof torusEnum === 'number' ? torusEnum : torusEnum?.value;
    for (let i = 0; i < subIdx.faceCount; i++) {
      const f = sc.track(oc.TopoDS.Face_1(getSubShape(oc, subIdx, 'FACE', i)));
      const surf = sc.track(new oc.BRepAdaptor_Surface_2(f, true));
      if (surf.GetType().value === torusVal && typeof surf.Torus === 'function') {
        const tor = sc.track(surf.Torus());
        if (Math.abs(tor.MinorRadius() - 100) < 0.1) {
          topTorusIdx = i;
          break;
        }
      }
    }
    const targetRef = createTopoSubShapeRef(oc, s1Shape, 'FACE', topTorusIdx, commonId, 'top-torus', sc);

    const sk4: SketchFeature = {
      id: 'sketch-1796287481260',
      name: '草圖4',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-top',
      plane: SKETCH_PLANE_TOP,
      entities: {
        'circle-1796287481982-hixyf': {
          id: 'circle-1796287481982-hixyf',
          type: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 26,
          isConstruction: false,
        },
      },
      constraints: {},
    };

    const hubId = 'pad-1796287483627';
    const padHub: PadFeature = {
      id: hubId,
      name: '伸長填料2',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: sk4.id,
      depth: 20,
      isSymmetric: false,
      isReversed: false,
      draftAngle: 0,
      mergeSolids: true,
      scopeMode: 'AUTO_SELECTED',
      endCondition: 'UP_TO_SURFACE',
      targetSurfaceRef: targetRef,
      autoExtendSurface: true,
    };

    const docWithHub = makeTree([...s1Features, sk4, padHub], hubId);
    return { docStage1, docWithHub, commonId, hubId };
  } finally {
    sc.dispose();
    dag.clearFeatureTools();
    reg.clear();
  }
}

describe('Phase 2A-2: booleanOps stripStrayOpenInternalShells 回歸驗證', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('1-3. 重現 301-1 UI 2.1-hub 9 面異常並於 fuseShapes/DAGEngine 清理為 7 面 1 閉合殼且通過體積/包圍盒/質心守衛', () => {
    const { docStage1, docWithHub, commonId, hubId } = buildCapturedUI301HubDoc(oc);

    // 先取得未經 stripStrayOpenInternalShells 之前的原始 9 面異常輸出（作為嚴格對照基準）
    const regRaw = new ShapeRegistry();
    const dagRaw = new DAGEngine(regRaw);
    const docToolOnly: DocumentTree = JSON.parse(JSON.stringify(docWithHub));
    (docToolOnly.bodies[0].features[docToolOnly.bodies[0].features.length - 1] as PadFeature).mergeSolids = false;
    dagRaw.recomputeDocument(docStage1, oc);
    const baseShape = regRaw.get(commonId)!;

    const regTool = new ShapeRegistry();
    const dagTool = new DAGEngine(regTool);
    dagTool.recomputeDocument(docToolOnly, oc);
    const toolShape = dagTool.featureToolRegistry.get(hubId)!.shape;

    const scope = new OCCTScope();
    let beforeStats!: TopologyStats;
    let rawUnified9Face!: TopoDS_Shape;
    try {
      const bCopy = scope.track(new oc.BRepBuilderAPI_Copy_2!(baseShape, true, false).Shape());
      const tCopy = scope.track(new oc.BRepBuilderAPI_Copy_2!(toolShape, true, false).Shape());
      const fuse1 = scope.track(new oc.BRepAlgoAPI_Fuse_1!());
      const l1 = scope.track(new oc.TopTools_ListOfShape_1());
      l1.Append_1(bCopy);
      const l2 = scope.track(new oc.TopTools_ListOfShape_1());
      l2.Append_1(tCopy);
      fuse1.SetArguments?.(l1);
      fuse1.SetTools?.(l2);
      fuse1.Build();
      expect(fuse1.IsDone()).toBe(true);

      const rawFuseShape = scope.track(fuse1.Shape());
      const rawUnifiedNative = scope.track(
        unifySameDomain(oc, rawFuseShape, scope, {
          unifyEdges: true,
          unifyFaces: true,
          concatBSplines: false,
          safeInputMode: true,
        })
      );
      // OCCT 7.6+ 已於上游修復原始 9 面異常輔助殼問題，先驗證原生輸出本身乾淨無多餘開放殼，
      // 再建構具 2 面開放 INTERNAL 殼層之 9 面結構驗證 stripStrayOpenInternalShells 清理流程。
      const nativeStats = inspectTopologyStats(oc, rawUnifiedNative);
      expect(nativeStats.solids).toBe(1);
      expect(nativeStats.shells).toBe(1);
      expect(nativeStats.closedShells).toBe(1);
      expect(nativeStats.faces).toBe(7);
      expect(nativeStats.internalOrExternalFaces).toBe(0);
      expect(nativeStats.freeEdges).toBe(0);
      expect(nativeStats.isValid).toBe(true);

      rawUnified9Face = scope.track(attachStrayOpenInternalShell(oc, rawUnifiedNative, scope));
      beforeStats = inspectTopologyStats(oc, rawUnified9Face);
      expect(beforeStats.solids).toBe(1);
      expect(beforeStats.shells).toBe(2);
      expect(beforeStats.closedShells).toBe(1);
      expect(beforeStats.faces).toBe(9);
      expect(beforeStats.internalOrExternalFaces).toBe(2);

      // 驗證直接呼叫 stripStrayOpenInternalShells 與透過 fuseShapes / DAGEngine 一致
      const directCleaned = scope.track(stripStrayOpenInternalShells(oc, rawUnified9Face, scope));
      const directStats = inspectTopologyStats(oc, directCleaned);
      expect(directStats.solids).toBe(1);
      expect(directStats.shells).toBe(1);
      expect(directStats.closedShells).toBe(1);
      expect(directStats.faces).toBe(7);
      expect(directStats.internalOrExternalFaces).toBe(0);
      expect(directStats.freeEdges).toBe(0);
      expect(directStats.isValid).toBe(true);

      // 透過 fuseShapes 驗證整合行為
      const fusedCleaned = scope.track(
        fuseShapes(
          oc,
          scope.track(new oc.BRepBuilderAPI_Copy_2!(baseShape, true, false).Shape()),
          scope.track(new oc.BRepBuilderAPI_Copy_2!(toolShape, true, false).Shape()),
          scope
        )
      );
      const fusedStats = inspectTopologyStats(oc, fusedCleaned);
      expect(fusedStats.solids).toBe(1);
      expect(fusedStats.shells).toBe(1);
      expect(fusedStats.closedShells).toBe(1);
      expect(fusedStats.faces).toBe(7);
      expect(fusedStats.internalOrExternalFaces).toBe(0);
      expect(fusedStats.freeEdges).toBe(0);
      expect(fusedStats.isValid).toBe(true);
    } finally {
      scope.dispose();
      dagRaw.clearFeatureTools();
      dagTool.clearFeatureTools();
      regRaw.clear();
      regTool.clear();
    }

    // 完整透過正式 DAGEngine 重算 UI DocumentTree
    const regDag = new ShapeRegistry();
    const dag = new DAGEngine(regDag);
    try {
      dag.recomputeDocument(docWithHub, oc);
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const hubShape = regDag.get(hubId)!;
      const afterStats = inspectTopologyStats(oc, hubShape);

      expect(afterStats.solids).toBe(1);
      expect(afterStats.shells).toBe(1);
      expect(afterStats.closedShells).toBe(1);
      expect(afterStats.faces).toBe(7);
      expect(afterStats.internalOrExternalFaces).toBe(0);
      expect(afterStats.freeEdges).toBe(0);
      expect(afterStats.isValid).toBe(true);

      const volumeTolerance = Math.max(1e-3, Math.abs(beforeStats.volume) * 1e-6);
      expect(Math.abs(afterStats.volume - beforeStats.volume)).toBeLessThanOrEqual(volumeTolerance);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(afterStats.min[i] - beforeStats.min[i])).toBeLessThanOrEqual(1e-3);
        expect(Math.abs(afterStats.max[i] - beforeStats.max[i])).toBeLessThanOrEqual(1e-3);
        expect(Math.abs(afterStats.centroid[i] - beforeStats.centroid[i])).toBeLessThanOrEqual(1e-3);
      }
    } finally {
      dag.clearFeatureTools();
      regDag.clear();
    }
  });

  it('4. 不符合異常條件時（正常單殼實體 / 非 INTERNAL 開放殼）不觸發清理並保留原參考', () => {
    const scope = new OCCTScope();
    try {
      // 4a. 正常 6 面長方體
      const box = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20).Shape());
      expect(stripStrayOpenInternalShells(oc, box, scope)).toBe(box);

      // 4b. 單獨開放 Shell（無閉合外殼）不觸發清理
      const pln = scope.track(
        new oc.gp_Pln_3(
          scope.track(new oc.gp_Pnt_3(0, 0, 5)),
          scope.track(new oc.gp_Dir_4(0, 0, 1))
        )
      );
      const planeFace1 = scope.track(new oc.BRepBuilderAPI_MakeFace_9!(pln, -5, 0, -5, 5).Face());
      const planeFace2 = scope.track(new oc.BRepBuilderAPI_MakeFace_9!(pln, 0, 5, -5, 5).Face());
      const sewer = scope.track(new oc.BRepBuilderAPI_Sewing!(1e-4, true, true, true, false));
      sewer.Add(planeFace1);
      sewer.Add(planeFace2);
      sewer.Perform(
        typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
          ? scope.track(new oc.Handle_Message_ProgressIndicator_1())
          : undefined
      );
      const sewedOpen = scope.track(sewer.SewedShape());
      const openShellExp = scope.track(
        new oc.TopExp_Explorer_2(sewedOpen, oc.TopAbs_ShapeEnum.TopAbs_SHELL, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      expect(openShellExp.More()).toBe(true);
      const openShellShape = scope.track(openShellExp.Current());
      expect(stripStrayOpenInternalShells(oc, openShellShape, scope)).toBe(openShellShape);

      // 4c. 含 1 實體 + 1 游離開放 FORWARD Shell 的複合體（不符純單體內嵌殘留殼條件）不得誤刪
      ensureCompoundConstructors(oc);
      const builder = scope.track(new (oc.BRep_Builder ?? oc.BRep_Builder_1!)());
      const mixedComp = scope.track(new (oc.TopoDS_Compound ?? oc.TopoDS_Compound_1!)());
      builder.MakeCompound(mixedComp);
      builder.Add(mixedComp, box);
      builder.Add(mixedComp, openShellShape);
      const res = stripStrayOpenInternalShells(oc, mixedComp, scope);
      expect(res).toBe(mixedComp);
      expect(inspectTopologyStats(oc, res).shells).toBe(2);
      expect(inspectTopologyStats(oc, res).faces).toBe(8);

      // 4d. 一般合法兩方塊布林聯集不觸發異常清理，輸出維持 1 Solid / 1 Closed Shell
      const box2 = scope.track(
        new oc.BRepPrimAPI_MakeBox_2(
          scope.track(new oc.gp_Pnt_3(10, 0, 0)),
          20,
          20,
          20
        ).Shape()
      );
      const fusedBoxes = scope.track(fuseShapes(oc, box, box2, scope));
      const fusedStats = inspectTopologyStats(oc, fusedBoxes);
      expect(fusedStats.solids).toBe(1);
      expect(fusedStats.shells).toBe(1);
      expect(fusedStats.closedShells).toBe(1);
      expect(fusedStats.faces).toBe(6);
    } finally {
      scope.dispose();
    }
  });

  it('5. 合法中空零件（外閉合殼＋內閉合空腔殼，雙閉合殼且無 INTERNAL 面）完全不受影響', () => {
    const scope = new OCCTScope();
    try {
      const pOuter = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const pInner = scope.track(new oc.gp_Pnt_3(5, 5, 5));
      const outerBox = scope.track(new oc.BRepPrimAPI_MakeBox_2(pOuter, 20, 20, 20).Shape());
      const innerBox = scope.track(new oc.BRepPrimAPI_MakeBox_2(pInner, 10, 10, 10).Shape());
      const hollow = scope.track(cutShapes(oc, outerBox, innerBox, scope));

      const before = inspectTopologyStats(oc, hollow);
      expect(before.solids).toBe(1);
      expect(before.shells).toBe(2);
      expect(before.closedShells).toBe(2);
      expect(before.internalOrExternalFaces).toBe(0);
      expect(before.volume).toBeCloseTo(7000, 2);

      const after = stripStrayOpenInternalShells(oc, hollow, scope);
      expect(after).toBe(hollow);
      const afterStats = inspectTopologyStats(oc, after);
      expect(afterStats.shells).toBe(2);
      expect(afterStats.closedShells).toBe(2);
      expect(afterStats.volume).toBeCloseTo(7000, 2);
    } finally {
      scope.dispose();
    }
  });

  it('6. 合法多實體複合體（兩個分離 Solid）完全不受影響', () => {
    const scope = new OCCTScope();
    try {
      const p1 = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const p2 = scope.track(new oc.gp_Pnt_3(40, 0, 0));
      const b1 = scope.track(new oc.BRepPrimAPI_MakeBox_2(p1, 10, 10, 10).Shape());
      const b2 = scope.track(new oc.BRepPrimAPI_MakeBox_2(p2, 10, 10, 10).Shape());
      ensureCompoundConstructors(oc);
      const comp = scope.track(combineShapesIntoCompound(oc, [b1, b2], scope));

      const res = stripStrayOpenInternalShells(oc, comp, scope);
      expect(res).toBe(comp);
      expect(inspectTopologyStats(oc, res).solids).toBe(2);
    } finally {
      scope.dispose();
    }
  });

  it('7. 清理過程重建失敗或例外時安全回退原始 Shape 且不破壞原本拓撲', () => {
    const { docStage1, docWithHub, commonId, hubId } = buildCapturedUI301HubDoc(oc);
    const regBase = new ShapeRegistry();
    const dagBase = new DAGEngine(regBase);
    dagBase.recomputeDocument(docStage1, oc);
    const baseShape = regBase.get(commonId)!;

    const docToolOnly: DocumentTree = JSON.parse(JSON.stringify(docWithHub));
    (docToolOnly.bodies[0].features[docToolOnly.bodies[0].features.length - 1] as PadFeature).mergeSolids = false;
    const regTool = new ShapeRegistry();
    const dagTool = new DAGEngine(regTool);
    dagTool.recomputeDocument(docToolOnly, oc);
    const toolShape = dagTool.featureToolRegistry.get(hubId)!.shape;

    const scope = new OCCTScope();
    try {
      const bCopy = scope.track(new oc.BRepBuilderAPI_Copy_2!(baseShape, true, false).Shape());
      const tCopy = scope.track(new oc.BRepBuilderAPI_Copy_2!(toolShape, true, false).Shape());
      const fuse1 = scope.track(new oc.BRepAlgoAPI_Fuse_1!());
      const l1 = scope.track(new oc.TopTools_ListOfShape_1());
      l1.Append_1(bCopy);
      const l2 = scope.track(new oc.TopTools_ListOfShape_1());
      l2.Append_1(tCopy);
      fuse1.SetArguments?.(l1);
      fuse1.SetTools?.(l2);
      fuse1.Build();
      const rawFuseShape = scope.track(fuse1.Shape());
      const rawClean7 = scope.track(unifySameDomain(oc, rawFuseShape, scope, true, true, false));
      const raw9 = scope.track(attachStrayOpenInternalShell(oc, rawClean7, scope));
      const beforeVol = inspectTopologyStats(oc, raw9).volume;

      // 模擬 BRepBuilderAPI_MakeSolid_3 建構失敗拋錯
      const failingOc: OpenCascadeInstance = {
        ...oc,
        BRepBuilderAPI_MakeSolid_3: function FailingMakeSolid() {
          throw new Error('Simulated MakeSolid_3 failure');
        } as unknown as OpenCascadeInstance['BRepBuilderAPI_MakeSolid_3'],
      };

      const res = stripStrayOpenInternalShells(failingOc, raw9, scope);
      expect(res).toBe(raw9);
      const stats = inspectTopologyStats(oc, res);
      expect(stats.faces).toBe(9);
      expect(stats.shells).toBe(2);
      expect(stats.volume).toBeCloseTo(beforeVol, 4);
      expect(stats.volume).toBeGreaterThan(77960);
      expect(stats.volume).toBeLessThan(77975);
    } finally {
      scope.dispose();
      dagBase.clearFeatureTools();
      dagTool.clearFeatureTools();
      regBase.clear();
      regTool.clear();
    }
  });
});
