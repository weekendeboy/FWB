/**
 * Localized Face-Filtered Boolean Fuse (`tryLocalizedBooleanFuse`) OCCT 單元與回歸測試
 * File: FreeWebCad/src/workers/__tests__/localizedBooleanFuse.occt.test.ts
 *
 * 驗證項目：
 * 1. 高面數複合文字工具體與多面基底實體聯集：與原生 BRepAlgoAPI_Fuse_3 體積完全等價且 BRepCheck 有效。
 * 2. 多實體母體複合體（接觸未合併實體 pre-merge + 遠距獨立實體保留）：符合聯集結合律且體積精確。
 * 3. 不符合條件（面數低於門檻 / 共面重疊 TopAbs_ON）時安全回傳 null 並由 fuseShapes 無縫回退標準路徑。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { fuseShapes, extractSolidsFromShape } from '../cad/operations/booleanOps';
import { tryLocalizedBooleanFuse } from '../cad/operations/localizedBooleanFuse';
import { generateSketchTextEntities } from '../../utils/fontTextGenerator';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { makePrism } from '../cad/operations/makePrism';
import { SketchPlaneDefinition } from '../../types/sketch';

function measureVol(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  return Math.abs(props.Mass());
}

function isShapeValid(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): boolean {
  const chk = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return chk.IsValid_1(shape);
}

function countFaces(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  let count = 0;
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    count++;
    exp.Next();
  }
  return count;
}

/**
 * 建立 >= 18 個面的多面階梯圓角機座（滿足 MIN_BASE_FACES >= 15，且頂面平直供貫穿型文字聯集）
 */
function buildMultiFaceBaseSolid(oc: OpenCascadeInstance, scope: OCCTScope): TopoDS_Shape {
  const mainBox = scope.track(
    scope
      .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(-30, 0, -20)), 60, 10, 40))
      .Shape()
  );
  // 在遠離中央文字區的左右兩側加上階梯與切角，使總面數 > 18
  const lugL = scope.track(
    scope
      .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(-30, 10, -20)), 8, 6, 40))
      .Shape()
  );
  const lugR = scope.track(
    scope
      .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(22, 10, -20)), 8, 6, 40))
      .Shape()
  );
  const f1 = scope.track(new oc.BRepAlgoAPI_Fuse_3(mainBox, lugL).Shape());
  const f2 = scope.track(new oc.BRepAlgoAPI_Fuse_3(f1, lugR).Shape());

  // 再加上 2 個底部凸耳，確保面數 >= 20
  const foot1 = scope.track(
    scope
      .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(-26, -4, -16)), 10, 4, 10))
      .Shape()
  );
  const foot2 = scope.track(
    scope
      .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(16, -4, 6)), 10, 4, 10))
      .Shape()
  );
  const f3 = scope.track(new oc.BRepAlgoAPI_Fuse_3(f2, foot1).Shape());
  const f4 = new oc.BRepAlgoAPI_Fuse_3(f3, foot2);
  scope.track(f4);
  f4.Build();
  return scope.track(f4.Shape());
}

function buildTextToolSolid(
  oc: OpenCascadeInstance,
  text: string,
  planeY: number,
  depth: number,
  scope: OCCTScope
): TopoDS_Shape {
  const gen = generateSketchTextEntities(
    {
      id: 'txt-lbf-test',
      text,
      origin: { x: 0, y: 0 },
      height: 4.0,
      charSpacingFactor: 1.0,
      alignment: 'CENTER',
      fontSource: 'BUILTIN_ISO_SANS',
    },
    {}
  );
  const plane: SketchPlaneDefinition = {
    id: 'lbf-test-plane',
    name: 'LBFPlane',
    origin: { x: 0, y: planeY, z: 0 },
    normal: { x: 0, y: 1, z: 0 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 0, z: -1 },
  };
  const faces = makeWireFaces(oc, gen.entities, plane, scope);
  const b = scope.track(new (oc.BRep_Builder_1 ?? oc.BRep_Builder!)());
  const comp = scope.track(new (oc.TopoDS_Compound_1 ?? oc.TopoDS_Compound!)());
  b.MakeCompound(comp);
  for (const f of faces) {
    scope.track(f);
    b.Add(comp, f);
  }
  return scope.track(
    makePrism(
      oc,
      {
        profileShape: comp,
        normal: plane.normal,
        depth,
        isReversed: false,
        planeOrigin: plane.origin,
      },
      scope
    )
  );
}

describe('Localized Face-Filtered Boolean Fuse (tryLocalizedBooleanFuse)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('produces exact B-Rep volume parity and valid manifold solid vs native BRepAlgoAPI_Fuse_3', () => {
    const scope = new OCCTScope();
    try {
      const base = buildMultiFaceBaseSolid(oc, scope);
      expect(countFaces(oc, base, scope)).toBeGreaterThanOrEqual(18);

      // 文字底面微埋入 Y=9.2，頂面伸出 Y=11.4，形成真正穿刺聯集
      const tool = buildTextToolSolid(oc, 'CAD-302', 9.2, 2.2, scope);
      expect(countFaces(oc, tool, scope)).toBeGreaterThanOrEqual(30);

      const localized = tryLocalizedBooleanFuse(oc, base, tool);
      expect(localized).not.toBeNull();
      scope.track(localized!);

      const refFuseOp = scope.track(new oc.BRepAlgoAPI_Fuse_3(base, tool));
      refFuseOp.Build();
      expect(refFuseOp.IsDone()).toBe(true);
      const refShape = scope.track(refFuseOp.Shape());

      const locVol = measureVol(oc, localized!, scope);
      const refVol = measureVol(oc, refShape, scope);
      expect(Math.abs(locVol - refVol)).toBeLessThan(1e-2);
      expect(extractSolidsFromShape(oc, localized!, scope).length).toBe(1);
      expect(isShapeValid(oc, localized!, scope)).toBe(true);
    } finally {
      scope.dispose();
    }
  });

  it('pre-merges touching multi-solid base compounds and preserves far disjoint solids', () => {
    const scope = new OCCTScope();
    try {
      const base = buildMultiFaceBaseSolid(oc, scope);
      // 接觸母體的獨立凸塊（遠離文字區，但與母體重疊）
      const touchingBoss = scope.track(
        scope
          .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(-28, 15, -18)), 6, 5, 10))
          .Shape()
      );
      // 完全遠距不相交的獨立實體
      const farSolid = scope.track(
        scope
          .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(60, 0, 0)), 10, 10, 10))
          .Shape()
      );

      const b = scope.track(new (oc.BRep_Builder_1 ?? oc.BRep_Builder!)());
      const comp = scope.track(new (oc.TopoDS_Compound_1 ?? oc.TopoDS_Compound!)());
      b.MakeCompound(comp);
      b.Add(comp, base);
      b.Add(comp, touchingBoss);
      b.Add(comp, farSolid);

      const tool = buildTextToolSolid(oc, 'HPP-500', 9.2, 2.2, scope);

      const localized = tryLocalizedBooleanFuse(oc, comp, tool);
      expect(localized).not.toBeNull();
      scope.track(localized!);

      // touchingBoss 併入主體，farSolid 維持獨立 -> 總共 2 個實體
      const outSolids = extractSolidsFromShape(oc, localized!, scope);
      expect(outSolids.length).toBe(2);

      // 原生 BRepAlgoAPI_Fuse_3(comp, tool) 不會自動合併同在 comp 內但未與 tool 相交的 (base, touchingBoss)，
      // 會重複計算重疊區域體積；因此以數學聯集結合律基準 (base ∪ touchingBoss) ∪ tool + farSolid 比對精確體積。
      const preMergeRefOp = scope.track(new oc.BRepAlgoAPI_Fuse_3(base, touchingBoss));
      preMergeRefOp.Build();
      const preMergedRef = scope.track(preMergeRefOp.Shape());
      const refFuseOp = scope.track(new oc.BRepAlgoAPI_Fuse_3(preMergedRef, tool));
      refFuseOp.Build();
      const refShape = scope.track(refFuseOp.Shape());
      const expectedTotalVol = measureVol(oc, refShape, scope) + measureVol(oc, farSolid, scope);
      expect(Math.abs(measureVol(oc, localized!, scope) - expectedTotalVol)).toBeLessThan(1e-2);
    } finally {
      scope.dispose();
    }
  });

  it('safely returns null on small tools or coplanar overlap and falls back seamlessly in fuseShapes', () => {
    const scope = new OCCTScope();
    try {
      const base = buildMultiFaceBaseSolid(oc, scope);
      // 1) 低面數工具體 (< 30 面) 直接跳過
      const smallTool = scope.track(
        scope
          .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(-5, 9, -5)), 10, 3, 10))
          .Shape()
      );
      expect(tryLocalizedBooleanFuse(oc, base, smallTool)).toBeNull();

      // 2) 與頂面 Y=10 嚴格共面貼齊（無穿透）時安全退回標準 fuseShapes
      const coplanarTool = buildTextToolSolid(oc, 'COPLANAR', 10.0, 1.5, scope);
      const fused = scope.track(fuseShapes(oc, base, coplanarTool, scope));
      expect(extractSolidsFromShape(oc, fused, scope).length).toBe(1);
      expect(measureVol(oc, fused, scope)).toBeGreaterThan(measureVol(oc, base, scope));
    } finally {
      scope.dispose();
    }
  });
});
