/**
 * 封閉 G1 相切迴圈圓角種子邊規範化（長邊優先）與 STEP 往返防禦回歸測試
 * File: FreeWebCad/src/workers/__tests__/filletClosedLoopSeedOrder.occt.test.ts
 *
 * 背景：
 * 當 Ø20 垂直凸台與曲面（如環面/偏心大圓柱）相交並被週期縫線切成一長一短兩條 G1 連續邊線時，
 * 若 BRepFilletAPI_MakeFillet 由較短的縫線碎邊啟動且 tangentPropagation=false，
 * OCCT 8.0.2 ChFiDS_Spine 會雙向建立負到正的封閉 BSpline 參數域（例如 [-53.8, +11.4]），
 * 導致後續 STEP 輸出再讀回時出現 5e9 mm 容差爆炸與實體分裂。
 *
 * 本測試驗證：
 * 1. `canonicalizeClosedTangentLoopSeedEdges` 會將同一對相鄰面之縫線分斷封閉 G1 迴圈的最長弧長邊排至最前。
 * 2. 即使使用者僅選取短碎邊且關閉相切傳播，`makeFilletChamfer` 產出之圓角實體在
 *    記憶體內與 STEP 往返後皆維持單一有效實體、低容差 (< 0.05 mm) 與體積誤差 (< 0.1%)。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { createProgressRange } from '../cad/occtCompat';
import {
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Shape,
  gp_Ax2,
} from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { canonicalizeClosedTangentLoopSeedEdges } from '../cad/operations/filletChamfer/filletEdgeRemapper';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { readStepStream } from '../cad/io/stepReader';
import { measureMaxVertexEdgeTolerance } from '../cad/operations/booleanOps';
import { collectSolids } from '../cad/operations/makeSurfaceOps';

function measureVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, props, true, false, false);
  return props.Mass();
}

function measureEdgeLength(oc: OpenCascadeInstance, edge: TopoDS_Edge, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  const linearProps = oc.BRepGProp.LinearProperties_1 as (
    s: TopoDS_Shape,
    lProps: typeof props,
    skipShared?: boolean
  ) => void;
  linearProps(edge, props, false);
  return props.Mass();
}

function buildCurvedRoofWithBoss(oc: OpenCascadeInstance, scope: OCCTScope): TopoDS_Shape {
  // 大半徑環面殼體（類似 301-1 握把頂部拱形）＋ 偏移垂直圓柱凸台 (R=10)，
  // 使交線為由圓柱參數縫線切開之一長一短兩段封閉 G1 迴圈。
  const torusOrigin = scope.track(new oc.gp_Pnt_3(0, -54, 0));
  const torusAxisDir = scope.track(new oc.gp_Dir_4(0, 0, 1));
  const torusXDir = scope.track(new oc.gp_Dir_4(1, 0, 0));
  const torusAx2 = scope.track(new oc.gp_Ax2_2(torusOrigin, torusAxisDir, torusXDir));
  const MakeTorusCtor = oc.BRepPrimAPI_MakeTorus_1 as new (
    axes: gp_Ax2,
    r1: number,
    r2: number
  ) => { Shape(): TopoDS_Shape; delete(): void };
  const torusMaker = scope.track(new MakeTorusCtor(torusAx2, 94, 16));
  const torus = scope.track(torusMaker.Shape());

  // 裁切至局部拱頂區塊，保留單純封閉的曲面與下方垂直空間
  const clipPnt = scope.track(new oc.gp_Pnt_3(-32, 0, -28));
  const clipBox = scope.track(
    scope.track(new oc.BRepPrimAPI_MakeBox_2(clipPnt, 64, 70, 56)).Shape()
  );
  const archOp = scope.track(
    new oc.BRepAlgoAPI_Common_3(torus, clipBox, createProgressRange(oc, scope)!)
  );
  archOp.Build();
  const arch = scope.track(archOp.Shape());

  // 垂直 Ø20 圓柱凸台（xDir 轉向以產生明確長短不對稱縫線切點）
  const bossAngle = 0.55; // ~31.5 deg，將圓柱縫線切點落在非對稱高度位置
  const bossOrigin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
  const bossDir = scope.track(new oc.gp_Dir_4(0, 1, 0));
  const bossXDir = scope.track(new oc.gp_Dir_4(Math.cos(bossAngle), 0, Math.sin(bossAngle)));
  const bossAx2 = scope.track(new oc.gp_Ax2_2(bossOrigin, bossDir, bossXDir));
  const MakeCylinderCtor = oc.BRepPrimAPI_MakeCylinder_3!;
  const boss = scope.track(
    scope.track(new MakeCylinderCtor(bossAx2, 10, 42)).Shape()
  );

  const fuseOp = scope.track(
    new oc.BRepAlgoAPI_Fuse_3(arch, boss, createProgressRange(oc, scope)!)
  );
  fuseOp.Build();
  const fused = scope.track(fuseOp.Shape());
  if (!fused || fused.IsNull()) {
    throw new Error('Failed to build curved-roof + boss fixture');
  }
  return fused;
}

describe('Closed G1 Tangent Loop Seed Canonicalization & STEP Round-Trip Safety', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('promotes the longest arc-length edge of a seam-split closed G1 loop and keeps STEP round-trip intact', () => {
    const scope = new OCCTScope();
    try {
      const baseShape = buildCurvedRoofWithBoss(oc, scope);
      const subIndex = buildSubShapeIndex(oc, baseShape, scope);

      // 找出 Ø20 圓柱 (R=10) 與拱頂曲面相交之封閉迴圈邊線
      const bossLoopEdges: Array<{ idx: number; edge: TopoDS_Edge; len: number }> = [];
      for (let i = 0; i < subIndex.edgeCount; i++) {
        const edge = scope.track(oc.TopoDS.Edge_1(subIndex.edges[i]));
        const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
        const uMid = 0.5 * (curve.FirstParameter() + curve.LastParameter());
        const pm = scope.track(curve.Value(uMid));
        const radial = Math.hypot(pm.X(), pm.Z());
        if (Math.abs(radial - 10) < 0.25 && pm.Y() > 20 && pm.Y() < 41.5) {
          bossLoopEdges.push({
            idx: i,
            edge,
            len: measureEdgeLength(oc, edge, scope),
          });
        }
      }

      // 確保確實切為至少 2 條不等長邊線（否則測試前提不成立）
      expect(bossLoopEdges.length).toBeGreaterThanOrEqual(2);
      bossLoopEdges.sort((a, b) => a.len - b.len);
      const shortEdge = bossLoopEdges[0];
      const longEdge = bossLoopEdges[bossLoopEdges.length - 1];
      expect(longEdge.len).toBeGreaterThan(shortEdge.len * 1.1);

      // 1. 直接驗證 canonicalizeClosedTangentLoopSeedEdges 將最長邊排到 index 0
      const canonical = canonicalizeClosedTangentLoopSeedEdges(
        oc,
        subIndex,
        [shortEdge.edge],
        scope
      );
      expect(canonical.length).toBeGreaterThanOrEqual(1);
      expect(measureEdgeLength(oc, canonical[0], scope)).toBeCloseTo(longEdge.len, 3);

      // 2. 僅選取短邊並關閉 tangentPropagation，執行完整 makeFilletChamfer
      const shortFp = computeSubShapeFingerprint(oc, shortEdge.edge, 'EDGE', scope);
      const filleted = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            baseShape,
            mode: 'CONSTANT',
            radius: 2,
            tangentPropagation: false,
            targetEdges: [
              {
                persistentId: `boss:Edge:${shortEdge.idx}`,
                sourceFeatureId: 'boss',
                subType: 'EDGE',
                localIndex: shortEdge.idx,
                fingerprint: shortFp,
              },
            ],
          },
          scope
        )
      );

      expect(collectSolids(oc, filleted, scope).length).toBe(1);
      const inMemChecker = scope.track(new oc.BRepCheck_Analyzer(filleted, true));
      expect(inMemChecker.IsValid_1(filleted)).toBe(true);
      const inMemMaxTol = measureMaxVertexEdgeTolerance(oc, filleted);
      expect(inMemMaxTol).toBeLessThan(0.05);
      const inMemVol = measureVolume(oc, filleted, scope);
      expect(inMemVol).toBeGreaterThan(0);

      // 3. STEP 輸出再讀回不得發生容差爆炸或實體分裂
      const stepBytes = exportStepFromShapes(oc, [filleted]);
      expect(stepBytes.byteLength).toBeGreaterThan(0);
      const rtShape = scope.track(readStepStream(oc, stepBytes));
      expect(collectSolids(oc, rtShape, scope).length).toBe(1);
      const rtMaxTol = measureMaxVertexEdgeTolerance(oc, rtShape);
      expect(rtMaxTol).toBeLessThan(0.05);
      const rtVol = measureVolume(oc, rtShape, scope);
      const volErrPct = (Math.abs(rtVol - inMemVol) / inMemVol) * 100;
      expect(volErrPct).toBeLessThan(0.1);
    } finally {
      scope.dispose();
    }
  });
});
