/**
 * 3D 圓角完整性守衛與週期圓柱縫線重定位恢復 OCCT 單元與回歸測試
 * File: FreeWebCad/src/workers/__tests__/filletSeamRelocation.occt.test.ts
 *
 * 驗證項目：
 * 1. `validateFilletResultIntegrity` 能精準攔截靜默負有號體積（法向翻轉實體）與實體流失。
 * 2. 當封閉圓柱面參數縫線終止於圓角 3 邊交匯頂點導致原生 `BRepFilletAPI_MakeFillet`
 *    靜默塌縮時，`trySeamRelocatedFillet` 與 `makeFilletChamfer` 自動將縫線搬移至最大安全
 *    角間隙並產出正體積、面數健全且底緣完整的合法圓角實體。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape, TopoDS_Edge } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import {
  validateFilletResultIntegrity,
  trySeamRelocatedFillet,
} from '../cad/operations/filletSeamRelocation';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';

function computeSignedVol(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  return props.Mass();
}

describe('Fillet Integrity Guard & Periodic Cylinder Seam Relocation Recovery', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('rejects inverted negative-volume or open-shell shapes while accepting valid fillets', () => {
    const scope = new OCCTScope();
    try {
      const box = scope.track(
        scope
          .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(0, 0, 0)), 30, 30, 30))
          .Shape()
      );
      const boxSub = buildSubShapeIndex(oc, box, scope);
      const firstEdge = scope.track(oc.TopoDS.Edge_1(boxSub.edges[0]));

      // 合法 R3 圓角必須通過完整性驗證
      const mkValid = scope.track(
        new oc.BRepFilletAPI_MakeFillet(box, oc.ChFi3d_FilletShape.ChFi3d_Rational)
      );
      mkValid.Add_2(3, firstEdge);
      mkValid.Build();
      const validFillet = scope.track(mkValid.Shape());
      expect(validateFilletResultIntegrity(oc, box, validFillet, 1, scope).intact).toBe(true);

      // 法向翻轉（負有號體積）必須被明確拒絕
      expect(typeof box.Reversed).toBe('function');
      const inverted = scope.track(box.Reversed!());
      const invReport = validateFilletResultIntegrity(oc, box, inverted, 1, scope);
      expect(invReport.intact).toBe(false);
      expect(invReport.reason).toContain('non-positive signed volume');

      // 單一面片（實體數 1 -> 0 流失）必須被明確拒絕
      const singleFace = boxSub.faces[0];
      const shellReport = validateFilletResultIntegrity(oc, box, singleFace, 1, scope);
      expect(shellReport.intact).toBe(false);
      expect(shellReport.reason).toContain('solid count collapsed');
    } finally {
      scope.dispose();
    }
  });

  it('relocates cylinder seam colliding with a fillet corner vertex and recovers intact solid', () => {
    const scope = new OCCTScope();
    try {
      // 構造一個立式封閉圓柱 (R=20, Y∈[0,40]) 與一水平方臂 (X∈[0,60], Y∈[20,32], Z∈[-12,12]) 聯集，
      // 並刻意將圓柱 xDir 對準圓柱與方臂側牆交線角點 (x=16, z=-12)，使圓柱參數縫線直接終止於圓角交匯頂點。
      const cornerX = Math.sqrt(20 * 20 - 12 * 12); // 16.0
      const cornerZ = -12.0;
      const cylAx2 = scope.track(
        new oc.gp_Ax2_2(
          scope.track(new oc.gp_Pnt_3(0, 0, 0)),
          scope.track(new oc.gp_Dir_4(0, 1, 0)),
          scope.track(new oc.gp_Dir_4(cornerX, 0, cornerZ))
        )
      );
      expect(typeof oc.BRepPrimAPI_MakeCylinder_3).toBe('function');
      const cylSolid = scope.track(
        scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(cylAx2, 20, 40)).Shape()
      );
      const armSolid = scope.track(
        scope
          .track(
            new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(0, 20, -12)), 60, 12, 24)
          )
          .Shape()
      );
      const fuseOp = scope.track(new oc.BRepAlgoAPI_Fuse_3(cylSolid, armSolid));
      fuseOp.Build();
      expect(fuseOp.IsDone()).toBe(true);
      const base = scope.track(fuseOp.Shape());
      const baseVol = computeSignedVol(oc, base, scope);
      const baseSub = buildSubShapeIndex(oc, base, scope);

      // 選取 2 條垂直頸部邊線 (x≈16, z=±12, y∈[20,32]) 與底部圓柱-方臂交線 (y=20)
      const targetEdgeIndices: number[] = [];
      const targetEdges: TopoDS_Edge[] = [];
      for (let i = 0; i < baseSub.edgeCount; i++) {
        const e = scope.track(oc.TopoDS.Edge_1(baseSub.edges[i]));
        const c = scope.track(new oc.BRepAdaptor_Curve_2(e));
        const u0 = c.FirstParameter();
        const u1 = c.LastParameter();
        const pm = scope.track(c.Value(0.5 * (u0 + u1)));
        const isNeck =
          Math.abs(pm.X() - cornerX) < 0.2 &&
          Math.abs(Math.abs(pm.Z()) - 12) < 0.2 &&
          pm.Y() > 22 &&
          pm.Y() < 30;
        const isBotJunction =
          Math.abs(pm.Y() - 20) < 0.2 &&
          pm.X() > 15 &&
          Math.abs(Math.hypot(pm.X(), pm.Z()) - 20) < 0.2;
        if (isNeck || isBotJunction) {
          targetEdgeIndices.push(i);
          targetEdges.push(e);
        }
      }
      expect(targetEdges.length).toBeGreaterThanOrEqual(3);

      // 驗證 trySeamRelocatedFillet 能偵測圓柱縫線與角點碰撞、搬移縫線並成功產出正體積完整圓角實體
      const relocated = trySeamRelocatedFillet(oc, base, targetEdges, 5, scope);
      expect(relocated).not.toBeNull();
      scope.track(relocated!);
      expect(validateFilletResultIntegrity(oc, base, relocated!, targetEdges.length, scope).intact).toBe(true);
      expect(computeSignedVol(oc, relocated!, scope)).toBeGreaterThan(baseVol * 0.9);

      // 驗證透過高階 makeFilletChamfer API 亦產出完整健全實體
      const refs = targetEdgeIndices.map((idx) => ({
        persistentId: `seam-test:Edge:${idx}`,
        sourceFeatureId: 'seam-test',
        subType: 'EDGE' as const,
        localIndex: idx,
        fingerprint: computeSubShapeFingerprint(oc, baseSub.edges[idx], 'EDGE', scope),
      }));
      const highLevel = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            baseShape: base,
            radius: 5,
            targetEdges: refs,
            tangentPropagation: false,
          },
          scope
        )
      );
      expect(validateFilletResultIntegrity(oc, base, highLevel, targetEdges.length, scope).intact).toBe(true);
      expect(computeSignedVol(oc, highLevel, scope)).toBeGreaterThan(baseVol * 0.9);
    } finally {
      scope.dispose();
    }
  });
});
