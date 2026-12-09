import { describe, it, expect } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { tesselateShape } from '../cad/operations/tesselate';
import { OCCTScope } from '../cad/OCCTScope';

describe('Real OCCT WASM Symbol Probing & Baseline Measurement', () => {
  it('probes OCCT symbols and signatures', async () => {
    const oc = await loadRealOCCT();
    expect(oc).toBeDefined();

    // 1. 探測 TopExp 相關方法
    console.log('--- Probing TopExp ---');
    const topExpKeys = Object.keys(oc).filter((k) => k.startsWith('TopExp'));
    console.log('TopExp keys:', topExpKeys);

    if (oc.TopExp) {
      const protoKeys = Object.getOwnPropertyNames(oc.TopExp);
      console.log('oc.TopExp static properties:', protoKeys);
    }

    // 2. 探測 Map 與 Indexed 相關類別
    console.log('--- Probing Map & Indexed keys ---');
    const mapKeys = Object.keys(oc).filter((k) => k.includes('Map') || k.includes('Indexed'));
    console.log('Map/Indexed keys:', mapKeys);

    // 探測 MapShapesAndAncestors
    for (const m of ['MapShapesAndAncestors', 'MapShapesAndUniqueAncestors']) {
      try {
        (oc.TopExp as Record<string, any>)[m]();
      } catch (e: any) {
        console.log(`${m} call error:`, e.message);
      }
    }

    // 測試利用 IsSame 走訪去重
    const scope = new OCCTScope();
    const mkBoxTest = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(10, 10, 10));
    const boxT = mkBoxTest.Shape();

    const uniqueFaces: any[] = [];
    const expF = scope.track(new oc.TopExp_Explorer_2(boxT, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    while (expF.More()) {
      const s = expF.Current();
      if (!uniqueFaces.some((u) => u.IsSame(s))) {
        uniqueFaces.push(s);
      } else {
        s.delete();
      }
      expF.Next();
    }
    console.log('uniqueFaces count:', uniqueFaces.length);

    const uniqueEdges: any[] = [];
    const expE = scope.track(new oc.TopExp_Explorer_2(boxT, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    while (expE.More()) {
      const s = expE.Current();
      if (!uniqueEdges.some((u) => u.IsSame(s))) {
        uniqueEdges.push(s);
      } else {
        s.delete();
      }
      expE.Next();
    }
    console.log('uniqueEdges count:', uniqueEdges.length);

    const uniqueVerts: any[] = [];
    const expV = scope.track(new oc.TopExp_Explorer_2(boxT, oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    while (expV.More()) {
      const s = expV.Current();
      if (!uniqueVerts.some((u) => u.IsSame(s))) {
        uniqueVerts.push(s);
      } else {
        s.delete();
      }
      expV.Next();
    }
    console.log('uniqueVerts count:', uniqueVerts.length);

    // 測試圓柱去重計數
    const mkCyl = scope.track(new (oc as any).BRepPrimAPI_MakeCylinder_1(5, 20));
    const cylT = mkCyl.Shape();

    const cylFaces: any[] = [];
    const expCF = scope.track(new oc.TopExp_Explorer_2(cylT, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    while (expCF.More()) {
      const s = expCF.Current();
      if (!cylFaces.some((u) => u.IsSame(s))) cylFaces.push(s);
      else s.delete();
      expCF.Next();
    }
    console.log('cylFaces count:', cylFaces.length);

    const cylEdges: any[] = [];
    const expCE = scope.track(new oc.TopExp_Explorer_2(cylT, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    while (expCE.More()) {
      const s = expCE.Current();
      if (!cylEdges.some((u) => u.IsSame(s))) cylEdges.push(s);
      else s.delete();
      expCE.Next();
    }
    console.log('cylEdges count:', cylEdges.length);

    const cylVerts: any[] = [];
    const expCV = scope.track(new oc.TopExp_Explorer_2(cylT, oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    while (expCV.More()) {
      const s = expCV.Current();
      if (!cylVerts.some((u) => u.IsSame(s))) cylVerts.push(s);
      else s.delete();
      expCV.Next();
    }
    console.log('cylVerts count:', cylVerts.length);

    for (const u of cylFaces) u.delete();
    for (const u of cylEdges) u.delete();
    for (const u of cylVerts) u.delete();

    for (const u of uniqueFaces) u.delete();
    for (const u of uniqueEdges) u.delete();
    for (const u of uniqueVerts) u.delete();
    scope.dispose();

    // 探測 MakeBox
    for (const b of ['BRepPrimAPI_MakeBox', 'BRepPrimAPI_MakeBox_1', 'BRepPrimAPI_MakeBox_2', 'BRepPrimAPI_MakeBox_3', 'BRepPrimAPI_MakeBox_4']) {
      const fn = (oc as Record<string, any>)[b];
      if (fn) {
        console.log(`${b}: length = ${fn.length}, argCount = ${fn.argCount}`);
      }
    }

    // 探測 MakeCylinder
    for (const c of ['BRepPrimAPI_MakeCylinder', 'BRepPrimAPI_MakeCylinder_1', 'BRepPrimAPI_MakeCylinder_2', 'BRepPrimAPI_MakeCylinder_3', 'BRepPrimAPI_MakeCylinder_4']) {
      const fn = (oc as Record<string, any>)[c];
      if (fn) {
        console.log(`${c}: length = ${fn.length}, argCount = ${fn.argCount}`);
      }
    }

    // 3. 探測 BRepAdaptor_Curve
    console.log('--- Probing BRepAdaptor_Curve ---');
    const curveKeys = Object.keys(oc).filter((k) => k.startsWith('BRepAdaptor_Curve'));
    console.log('BRepAdaptor_Curve keys:', curveKeys);

    // 4. 探測 GeomAbs_CurveType
    console.log('--- Probing GeomAbs_CurveType ---');
    console.log('GeomAbs_CurveType:', oc.GeomAbs_CurveType);

    // 5. 探測 BRep_Tool
    console.log('--- Probing BRep_Tool ---');
    if (oc.BRep_Tool) {
      console.log('BRep_Tool properties:', Object.getOwnPropertyNames(oc.BRep_Tool));
      console.log('BRep_Tool.Pnt:', typeof oc.BRep_Tool.Pnt);
      console.log('BRep_Tool.Triangulation:', typeof oc.BRep_Tool.Triangulation);
    }

    // 6. 探測 BRepPrimAPI_MakeBox & MakeCylinder
    console.log('--- Probing BRepPrimAPI ---');
    const boxKeys = Object.keys(oc).filter((k) => k.startsWith('BRepPrimAPI_MakeBox'));
    const cylKeys = Object.keys(oc).filter((k) => k.startsWith('BRepPrimAPI_MakeCylinder'));
    console.log('MakeBox keys:', boxKeys);
    console.log('MakeCylinder keys:', cylKeys);

    // 7. 探測 TopExp.MapShapes 方法與多載
    if (oc.TopExp) {
      for (const key of Object.getOwnPropertyNames(oc.TopExp)) {
        if (key.includes('MapShapes')) {
          console.log(`TopExp.${key}:`, typeof (oc.TopExp as Record<string, unknown>)[key]);
        }
      }
    }
  });

  it('probes Explorer.Current() and loc.Transformation() deletion behavior', async () => {
    const oc = await loadRealOCCT();
    const scope = new OCCTScope();

    try {
      // 探測哪一個 MakeBox 可以吃 (dx, dy, dz) 或 (p, dx, dy, dz)
      let mkBox: any;
      try {
        mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(10, 10, 10));
        console.log('BRepPrimAPI_MakeBox_1(10, 10, 10) succeeded!');
      } catch (e1: any) {
        console.log('MakeBox_1 failed:', e1.message);
        try {
          const pnt = scope.track(new oc.gp_Pnt_3(0, 0, 0));
          mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_2(pnt, 10, 10, 10));
          console.log('BRepPrimAPI_MakeBox_2(pnt, 10, 10, 10) succeeded!');
        } catch (e2: any) {
          console.log('MakeBox_2 failed:', e2.message);
        }
      }
      const box = mkBox.Shape();

      const exp = scope.track(
        new oc.TopExp_Explorer_2(box, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );

      if (exp.More()) {
        const cur1 = exp.Current();
        console.log('exp.Current() constructor:', cur1?.constructor?.name);
        console.log('exp.Current() has delete?', typeof cur1?.delete === 'function');
        console.log('cur1 === exp.Current()?', cur1 === exp.Current());

        const face = oc.TopoDS.Face_1(cur1);
        console.log('face constructor:', face?.constructor?.name);
        console.log('face has delete?', typeof face?.delete === 'function');

        // 測試刪除 cur1 是否安全
        console.log('Testing cur1.delete()...');
        cur1.delete();
        console.log('cur1.delete() succeeded without crash');
        face.delete();
      }

      const loc = scope.track(new oc.TopLoc_Location_1());
      const trsf = loc.Transformation();
      console.log('loc.Transformation() constructor:', trsf?.constructor?.name);
      console.log('loc.Transformation() has delete?', typeof trsf?.delete === 'function');
      console.log('Testing trsf.delete()...');
      trsf.delete();
      console.log('trsf.delete() succeeded without crash');
    } finally {
      scope.dispose();
    }
  });

  it('measures baseline metrics before tesselate.ts remediation', async () => {
    const oc = await loadRealOCCT();
    const scope = new OCCTScope();

    let boxShape: any;
    try {
      const mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(10, 10, 10));
      boxShape = mkBox.Shape();

      // 單次細分基準
      const payload = tesselateShape(oc, boxShape, 'box-baseline');
      const uniqueFaceIds = new Set(payload.faceIdMap);
      const uniqueEdgeIds = new Set(payload.edgeIdMap);
      const edgeSegmentCount = payload.edgePositions.length / 6;
      const vertexCount = payload.vertexPositions.length / 3;

      console.log('=== [修補前基準量測結果 (Baseline Measurement)] ===');
      console.log('faceIdMap unique count:', uniqueFaceIds.size, Array.from(uniqueFaceIds));
      console.log('edgeIdMap unique count:', uniqueEdgeIds.size, Array.from(uniqueEdgeIds));
      console.log('edgeSegments count:', edgeSegmentCount);
      console.log('vertexPositions points count:', vertexCount);
      console.log('triangle count:', payload.faceIndices.length / 3);

      expect(uniqueFaceIds.size).toBe(6);
    } finally {
      scope.dispose();
    }

    // 200 次連續細分記憶體基準
    // 量測方式：使用 oc.HEAPU8.length (WASM 堆積線性記憶體總大小)
    // 以及 process.memoryUsage().heapUsed (Node process heap)
    console.log('=== [修補前連續 200 次細分 WASM 記憶體基準量測] ===');
    const mkBox = new (oc as any).BRepPrimAPI_MakeBox_1(10, 10, 10);
    const shape = mkBox.Shape();

    const memSnapshots: Record<number, { wasmHeapBytes: number; nodeHeapUsedMB: number }> = {};

    for (let i = 1; i <= 200; i++) {
      tesselateShape(oc, shape, `feat-${i}`);
      if (i === 1 || i === 50 || i === 100 || i === 200) {
        const wasmHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        const nodeHeap = Math.round((process.memoryUsage().heapUsed / 1024 / 1024) * 100) / 100;
        memSnapshots[i] = { wasmHeapBytes: wasmHeap, nodeHeapUsedMB: nodeHeap };
        console.log(`Iteration ${i}: WASM HEAP = ${wasmHeap} bytes (${(wasmHeap / 1024 / 1024).toFixed(2)} MB), Node heapUsed = ${nodeHeap} MB`);
      }
    }

    mkBox.delete();
    shape.delete();
  });
});
