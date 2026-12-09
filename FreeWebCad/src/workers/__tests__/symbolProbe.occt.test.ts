import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';

describe('V4 OCCT Symbol Table Probing', () => {
  it('probes all specified symbols and signatures', async () => {
    const oc = await loadFreshOCCT();
    expect(oc).toBeDefined();

    const ocAny = oc as any;

    console.log('=== V4 SYMBOL PROBING ===');

    // 測試 MapShapes
    for (const ms of ['MapShapes_1', 'MapShapes_2', 'MapShapes_3']) {
      try {
        console.log(`Testing TopExp.${ms}...`);
        // 嘗試呼叫
        const fn = ocAny.TopExp[ms];
        console.log(`TopExp.${ms} arg length:`, fn.length);
      } catch (e: any) {
        console.log(`TopExp.${ms} error:`, e.message);
      }
    }

    // 測試 BRepTools.Write_1 / Write_2
    const testBox = new ocAny.BRepPrimAPI_MakeBox_1(10, 10, 10);
    const boxS = testBox.Shape();
    try {
      console.log('Testing BRepTools.Write_1(boxS, "/testbox1.brp")...');
      ocAny.BRepTools.Write_1(boxS, '/testbox1.brp');
      const data1 = oc.FS.readFile('/testbox1.brp');
      console.log('BRepTools.Write_1 succeeded, output size:', data1.byteLength);
      oc.FS.unlink('/testbox1.brp');
    } catch (e: any) {
      console.log('BRepTools.Write_1 error:', e.message);
    }

    try {
      console.log('Testing Handle_Message_ProgressIndicator with relative path...');
      const hPi = new (oc as any).Handle_Message_ProgressIndicator_1();
      ocAny.BRepTools.Write_2(boxS, 'testbox2.brp', hPi);
      const data2 = oc.FS.readFile('testbox2.brp');
      console.log('BRepTools.Write_2 with Handle succeeded, output size:', data2.byteLength);
      oc.FS.unlink('testbox2.brp');
      hPi.delete?.();
    } catch (e: any) {
      console.log('BRepTools.Write_2 with relative path error:', e.message);
    }
    testBox.delete();
    boxS.delete();

    // 2. TopTools_IndexedMapOfShape
    console.log('--- TopTools_IndexedMapOfShape ---');
    const indexedMapKeys = Object.keys(oc).filter((k) => k.includes('IndexedMapOfShape'));
    console.log('IndexedMapOfShape in oc:', indexedMapKeys);

    // 3. BRepAdaptor_Curve
    console.log('--- BRepAdaptor_Curve ---');
    const curveKeys = Object.keys(oc).filter((k) => k.startsWith('BRepAdaptor_Curve'));
    console.log('BRepAdaptor_Curve keys:', curveKeys);

    // 4. GeomAbs_CurveType
    console.log('--- GeomAbs_CurveType ---');
    console.log('GeomAbs_CurveType exists:', !!ocAny.GeomAbs_CurveType);
    if (ocAny.GeomAbs_CurveType) {
      console.log('GeomAbs_CurveType keys:', Object.keys(ocAny.GeomAbs_CurveType));
    }

    // 5. BRep_Tool (Pnt, Triangulation, PolygonOnTriangulation)
    console.log('--- BRep_Tool ---');
    console.log('BRep_Tool exists:', !!ocAny.BRep_Tool);
    if (ocAny.BRep_Tool) {
      const toolProps = Object.getOwnPropertyNames(ocAny.BRep_Tool);
      const matched = toolProps.filter(
        (p) => p.startsWith('Pnt') || p.startsWith('Triangulation') || p.startsWith('PolygonOnTriangulation')
      );
      console.log('BRep_Tool matched methods:', matched);
    }

    // 6. BRepTools
    console.log('--- BRepTools properties ---');
    console.log('BRepTools exists:', !!ocAny.BRepTools);
    if (ocAny.BRepTools) {
      const brpProps = Object.getOwnPropertyNames(ocAny.BRepTools);
      console.log('All BRepTools properties:', brpProps);
    }

    // 7. TopoDS_Shape (Moved, Location, ShapeType, IsSame, HashCode)
    console.log('--- gp_Ax2 & BRepBuilderAPI_MakeEdge probing ---');
    const ax2Keys = Object.keys(oc).filter((k) => k.startsWith('gp_Ax2'));
    console.log('gp_Ax2 keys:', ax2Keys);
    for (const k of ax2Keys) {
      console.log(`${k} length:`, (oc as any)[k].length);
    }

    const mkEdgeKeys = Object.keys(oc).filter((k) => k.startsWith('BRepBuilderAPI_MakeEdge_'));
    console.log('BRepBuilderAPI_MakeEdge keys:', mkEdgeKeys);
    // 7. TopoDS_Shape (Moved, Location, ShapeType, IsSame, HashCode)
    console.log('--- TopoDS_Shape methods ---');
    const mkBox = new ocAny.BRepPrimAPI_MakeBox_1(10, 10, 10);
    const shape = mkBox.Shape();


    const shapeProto = Object.getPrototypeOf(shape);
    const shapeMethods = Object.getOwnPropertyNames(shapeProto);
    console.log('shape methods (sample):', shapeMethods.slice(0, 30));
    for (const m of ['Moved', 'Location', 'ShapeType', 'IsSame', 'HashCode']) {
      const matching = shapeMethods.filter((sm) => sm === m || sm.startsWith(`${m}_`));
      console.log(`TopoDS_Shape.${m} variants:`, matching);
    }
    mkBox.delete();
    shape.delete();

    // 8. BRepBuilderAPI_Transform
    console.log('--- BRepBuilderAPI_Transform ---');
    const transformKeys = Object.keys(oc).filter((k) => k.startsWith('BRepBuilderAPI_Transform'));
    console.log('BRepBuilderAPI_Transform keys:', transformKeys);

    // 9. BRepPrimAPI_MakeBox
    console.log('--- BRepPrimAPI_MakeBox ---');
    const boxKeys = Object.keys(oc).filter((k) => k.startsWith('BRepPrimAPI_MakeBox'));
    console.log('BRepPrimAPI_MakeBox keys:', boxKeys);

    // 10. BRepPrimAPI_MakeCylinder
    console.log('--- BRepPrimAPI_MakeCylinder ---');
    const cylKeys = Object.keys(oc).filter((k) => k.startsWith('BRepPrimAPI_MakeCylinder'));
    console.log('BRepPrimAPI_MakeCylinder keys:', cylKeys);

    // 11. BRepAlgoAPI_Cut_3
    console.log('--- BRepAlgoAPI_Cut ---');
    const cutKeys = Object.keys(oc).filter((k) => k.startsWith('BRepAlgoAPI_Cut'));
    console.log('BRepAlgoAPI_Cut keys:', cutKeys);
  });
});
