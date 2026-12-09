/**
 * Task 3.52 驗收測試：變化半徑圓角 (Variable Radius Fillet) 全棧幾何與零洩漏驗證
 * File: FreeWebCad/src/workers/__tests__/variableFillet.occt.test.ts
 *
 * 驗收標準：
 * 1. 單邊雙端漸變 R3 -> R2 與 R3 -> R1：
 *    對 20x20x20 立方體頂緣施加 R3 -> R1 變化圓角，驗證 BRepCheck_Analyzer.IsValid_1 === true、
 *    單一閉合 Solid，且體積嚴格介於固定 R3 與固定 R1 圓角之間；STEP 匯出並重讀幾何不失真。
 * 2. 3 站點多控制點變化半徑 (Add_5)：
 *    沿單邊施加 (u=0, R=3) -> (u=0.5, R=1) -> (u=1, R=2.5)，驗證成型合法且體積呈現凹腰過渡。
 * 3. 多邊線同步變化半徑與反轉方向：
 *    對 2 條鄰接邊同時設定變化半徑，確認無接縫錯誤。
 * 4. 異常邊界與 OCCTScope 100 次迴圈零洩漏壓測：
 *    半徑過大、負半徑或非法 u 值須拋出明確中文錯誤；連續執行 100 次變化圓角運算後確認 WASM Heap 無洩漏增長。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import { OCCTScope } from '../cad/OCCTScope';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { readStepStream } from '../cad/io/stepReader';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { TopoSubShapeRef } from '../../types/tnp';

function computeSolidVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props, false, false, false);
  } catch {
    try {
      (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props);
    } catch {
      (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props, false, false);
    }
  }
  return props.Mass();
}

function countUniqueSolids(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const solids: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const s = exp.Current();
    if (!solids.some((u) => u.IsSame?.(s))) {
      solids.push(s);
    } else {
      s.delete();
    }
    exp.Next();
  }
  for (const s of solids) {
    scope.track(s);
  }
  return solids.length;
}

function createBoxEdgeRefs(
  oc: OpenCascadeInstance,
  box: TopoDS_Shape,
  scope: OCCTScope
): TopoSubShapeRef[] {
  const subIndex = buildSubShapeIndex(oc, box, scope);
  const refs: TopoSubShapeRef[] = [];
  for (let i = 0; i < subIndex.edgeCount; i++) {
    const fp = computeSubShapeFingerprint(oc, subIndex.edges[i], 'EDGE', scope);
    refs.push({
      persistentId: `box:Edge:${i}`,
      sourceFeatureId: 'box',
      subType: 'EDGE',
      localIndex: i,
      fingerprint: fp,
    });
  }
  return refs;
}

describe('Task 3.52: Variable Radius Fillet (OCCT WASM)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  it('驗證 1：單邊雙端漸變 R3 -> R2 與 R3 -> R1 合法成型、體積介於 R3 與 R1 之間且 STEP 往返不失真', () => {
    const scope = new OCCTScope();
    try {
      const boxMaker = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20));
      const box = scope.track(boxMaker.Shape());
      const edgeRefs = createBoxEdgeRefs(oc, box, scope);
      expect(edgeRefs.length).toBe(12);

      const targetRef = edgeRefs[0];

      // 基準固定圓角 R1 與 R3
      const constR1 = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'CONSTANT',
            baseShape: box,
            radius: 1,
            targetEdges: [{ ...targetRef }],
          },
          scope
        )
      );
      const constR3 = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'CONSTANT',
            baseShape: box,
            radius: 3,
            targetEdges: [{ ...targetRef }],
          },
          scope
        )
      );

      const volR1 = computeSolidVolume(oc, constR1, scope);
      const volR3 = computeSolidVolume(oc, constR3, scope);
      expect(volR3).toBeLessThan(volR1);

      // 變化半徑 R3 -> R1
      const varR3toR1 = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'VARIABLE',
            baseShape: box,
            radius: 3,
            targetEdges: [{ ...targetRef }],
            variableSpecs: [
              {
                edgeRef: { ...targetRef },
                startRadius: 3,
                endRadius: 1,
                transitionMode: 'SMOOTH',
              },
            ],
          },
          scope
        )
      );

      const analyzer1 = scope.track(new oc.BRepCheck_Analyzer(varR3toR1, true));
      expect(analyzer1.IsValid_1(varR3toR1)).toBe(true);
      expect(countUniqueSolids(oc, varR3toR1, scope)).toBe(1);

      const volR3toR1 = computeSolidVolume(oc, varR3toR1, scope);
      expect(volR3toR1).toBeGreaterThan(volR3);
      expect(volR3toR1).toBeLessThan(volR1);

      // 變化半徑 R3 -> R2
      const varR3toR2 = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'VARIABLE',
            baseShape: box,
            radius: 3,
            targetEdges: [{ ...targetRef }],
            variableSpecs: [
              {
                edgeRef: { ...targetRef },
                startRadius: 3,
                endRadius: 2,
                transitionMode: 'LINEAR',
              },
            ],
          },
          scope
        )
      );

      const analyzer2 = scope.track(new oc.BRepCheck_Analyzer(varR3toR2, true));
      expect(analyzer2.IsValid_1(varR3toR2)).toBe(true);
      const volR3toR2 = computeSolidVolume(oc, varR3toR2, scope);
      expect(volR3toR2).toBeGreaterThan(volR3);
      expect(volR3toR2).toBeLessThan(volR3toR1);

      // STEP 匯出並重讀驗證幾何不失真
      const stepBytes = exportStepFromShapes(oc, [varR3toR1]);
      expect(stepBytes.length).toBeGreaterThan(100);

      const reimported = scope.track(readStepStream(oc, stepBytes));
      expect(reimported.IsNull()).toBe(false);

      const reimportedVol = computeSolidVolume(oc, reimported, scope);
      expect(Math.abs(reimportedVol - volR3toR1)).toBeLessThan(1e-2);
    } finally {
      scope.dispose();
    }
  });

  it('驗證 2：3 站點多控制點變化半徑 Add_5 (R3 -> R1 -> R2.5)', () => {
    const scope = new OCCTScope();
    try {
      const boxMaker = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20));
      const box = scope.track(boxMaker.Shape());
      const edgeRefs = createBoxEdgeRefs(oc, box, scope);
      const targetRef = edgeRefs[0];

      const constR1 = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'CONSTANT',
            baseShape: box,
            radius: 1,
            targetEdges: [{ ...targetRef }],
          },
          scope
        )
      );
      const constR3 = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'CONSTANT',
            baseShape: box,
            radius: 3,
            targetEdges: [{ ...targetRef }],
          },
          scope
        )
      );

      const multiStation = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'VARIABLE',
            baseShape: box,
            radius: 3,
            targetEdges: [{ ...targetRef }],
            variableSpecs: [
              {
                edgeRef: { ...targetRef },
                startRadius: 3,
                endRadius: 2.5,
                controlPoints: [{ u: 0.5, radius: 1 }],
                transitionMode: 'SMOOTH',
              },
            ],
          },
          scope
        )
      );

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(multiStation, true));
      expect(analyzer.IsValid_1(multiStation)).toBe(true);
      expect(countUniqueSolids(oc, multiStation, scope)).toBe(1);

      const volMulti = computeSolidVolume(oc, multiStation, scope);
      const volR1 = computeSolidVolume(oc, constR1, scope);
      const volR3 = computeSolidVolume(oc, constR3, scope);

      expect(volMulti).toBeGreaterThan(volR3);
      expect(volMulti).toBeLessThan(volR1);
    } finally {
      scope.dispose();
    }
  });

  it('驗證 3：多邊線同步變化半徑與反轉方向無接縫錯誤', () => {
    const scope = new OCCTScope();
    try {
      const boxMaker = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20));
      const box = scope.track(boxMaker.Shape());
      const edgeRefs = createBoxEdgeRefs(oc, box, scope);

      // 挑選兩條共頂點的鄰接邊（找共用某頂點座標的兩條邊）
      const e0 = edgeRefs[0];
      const e1 = edgeRefs.find(
        (r, idx) =>
          idx !== 0 &&
          r.fingerprint.centroid &&
          e0.fingerprint.centroid &&
          Math.hypot(
            r.fingerprint.centroid.x - e0.fingerprint.centroid.x,
            r.fingerprint.centroid.y - e0.fingerprint.centroid.y,
            r.fingerprint.centroid.z - e0.fingerprint.centroid.z
          ) < 16
      ) ?? edgeRefs[1];

      const multiEdgeFillet = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'VARIABLE',
            baseShape: box,
            radius: 3,
            targetEdges: [{ ...e0 }, { ...e1 }],
            variableSpecs: [
              { edgeRef: { ...e0 }, startRadius: 3, endRadius: 1, transitionMode: 'SMOOTH' },
              { edgeRef: { ...e1 }, startRadius: 1, endRadius: 3, transitionMode: 'SMOOTH' },
            ],
          },
          scope
        )
      );

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(multiEdgeFillet, true));
      expect(analyzer.IsValid_1(multiEdgeFillet)).toBe(true);
      expect(countUniqueSolids(oc, multiEdgeFillet, scope)).toBe(1);
    } finally {
      scope.dispose();
    }
  });

  it('驗證 4：異常邊界拋出明確中文錯誤，且 OCCTScope 100 次迴圈零洩漏', () => {
    const scope = new OCCTScope();
    try {
      const boxMaker = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20));
      const box = scope.track(boxMaker.Shape());
      const edgeRefs = createBoxEdgeRefs(oc, box, scope);
      const targetRef = edgeRefs[0];

      // 負半徑
      expect(() =>
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'VARIABLE',
            baseShape: box,
            radius: 2,
            targetEdges: [{ ...targetRef }],
            variableSpecs: [{ edgeRef: { ...targetRef }, startRadius: -1, endRadius: 2 }],
          },
          scope
        )
      ).toThrow(/起點半徑/);

      // 非法 u 比例
      expect(() =>
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'VARIABLE',
            baseShape: box,
            radius: 2,
            targetEdges: [{ ...targetRef }],
            variableSpecs: [
              {
                edgeRef: { ...targetRef },
                startRadius: 2,
                endRadius: 3,
                controlPoints: [{ u: 1.2, radius: 1.5 }],
              },
            ],
          },
          scope
        )
      ).toThrow(/比例 u/);

      // 過大半徑
      expect(() =>
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            mode: 'VARIABLE',
            baseShape: box,
            radius: 25,
            targetEdges: [{ ...targetRef }],
            variableSpecs: [{ edgeRef: { ...targetRef }, startRadius: 25, endRadius: 25 }],
          },
          scope
        )
      ).toThrow(/變化半徑圓角/);

      // 100 次迴圈零洩漏壓測
      let heapAt20 = 0;
      let heapAt100 = 0;

      for (let i = 1; i <= 100; i++) {
        const iterScope = new OCCTScope();
        try {
          const res = iterScope.track(
            makeFilletChamfer(
              oc,
              {
                type: 'FILLET',
                mode: 'VARIABLE',
                baseShape: box,
                radius: 3,
                targetEdges: [{ ...targetRef }],
                variableSpecs: [
                  i % 2 === 0
                    ? {
                        edgeRef: { ...targetRef },
                        startRadius: 3,
                        endRadius: 1,
                      }
                    : {
                        edgeRef: { ...targetRef },
                        startRadius: 3,
                        endRadius: 2.5,
                        controlPoints: [{ u: 0.5, radius: 1 }],
                      },
                ],
              },
              iterScope
            )
          );
          expect(res.IsNull()).toBe(false);
        } finally {
          iterScope.dispose();
        }

        if (i === 20) {
          heapAt20 = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        } else if (i === 100) {
          heapAt100 = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        }
      }

      expect(heapAt100 - heapAt20).toBe(0);
    } finally {
      scope.dispose();
    }
  }, 120000);
});
