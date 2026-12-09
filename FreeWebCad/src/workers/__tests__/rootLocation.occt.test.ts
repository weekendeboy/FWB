import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { tesselateShape } from '../cad/operations/tesselate';
import { OCCTScope } from '../cad/OCCTScope';

describe('V2 Root Location Determination & STEP Roundtrip', () => {
  it('determines whether root shape Location is baked into mesh vertices', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 1. 建立 10mm 立方體 (原點為 (0,0,0)，中心為 (5, 5, 5))
      const mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(10, 10, 10));
      const boxShape = mkBox.Shape();

      // 基準未變換之包圍盒
      const basePayload = tesselateShape(oc, boxShape, 'box-raw');
      const baseCenter = {
        x: (basePayload.boundingBox.min.x + basePayload.boundingBox.max.x) / 2,
        y: (basePayload.boundingBox.min.y + basePayload.boundingBox.max.y) / 2,
        z: (basePayload.boundingBox.min.z + basePayload.boundingBox.max.z) / 2,
      };
      console.log('=== [V2 根形體 Location 判定] ===');
      console.log('Base box center (untransformed):', baseCenter);
      expect(baseCenter.x).toBeCloseTo(5, 3);
      expect(baseCenter.y).toBeCloseTo(5, 3);
      expect(baseCenter.z).toBeCloseTo(5, 3);

      // 2. 構造幾何變換 Trsf: 繞 Z 軸旋轉 90° (+PI/2)，並平移 (100, 0, 0)
      const trsfRot = scope.track(new oc.gp_Trsf_1());
      const pntOrigin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const dirZ = scope.track(new oc.gp_Dir_4(0, 0, 1));
      const axZ = scope.track(new oc.gp_Ax1_2(pntOrigin, dirZ));
      trsfRot.SetRotation_1(axZ, Math.PI / 2);

      const trsfTrans = scope.track(new oc.gp_Trsf_1());
      const transVec = scope.track(new oc.gp_Vec_4(100, 0, 0));
      trsfTrans.SetTranslation_1(transVec);

      // 複合變換：先旋轉後平移 (T * R)
      const trsf = scope.track(new oc.gp_Trsf_1());
      (trsf as any).Multiply(trsfTrans);
      (trsf as any).Multiply(trsfRot);

      // 3. 包裝為 TopLoc_Location 並套用至形體 (Moved)
      const loc = scope.track(new oc.TopLoc_Location_2(trsf));
      const movedShape = scope.track(boxShape.Moved(loc));

      // 4. 透過 tesselateShape 進行網格細分與頂點提取
      const movedPayload = tesselateShape(oc, movedShape, 'box-moved');
      const movedCenter = {
        x: (movedPayload.boundingBox.min.x + movedPayload.boundingBox.max.x) / 2,
        y: (movedPayload.boundingBox.min.y + movedPayload.boundingBox.max.y) / 2,
        z: (movedPayload.boundingBox.min.z + movedPayload.boundingBox.max.z) / 2,
      };

      console.log('Moved box boundingBox:', movedPayload.boundingBox);
      console.log('Moved box center:', movedCenter);

      // 數學手算預期：
      // (5, 5, 5) 繞 Z 軸 90° -> (-5, 5, 5)
      // 平移 (100, 0, 0) -> (95, 5, 5)
      // min.x = 90, max.x = 100 -> center.x = 95
      // min.y = 0,  max.y = 10  -> center.y = 5
      // min.z = 0,  max.z = 10  -> center.z = 5
      const isLocationBaked =
        Math.abs(movedCenter.x - 95) < 1e-2 &&
        Math.abs(movedCenter.y - 5) < 1e-2 &&
        Math.abs(movedCenter.z - 5) < 1e-2;

      console.log('判定結論 (Is Location baked into mesh vertices):', isLocationBaked);
      expect(isLocationBaked).toBe(true);

      // 5. STEP 往返驗證 (同一條 tesselateShape 路徑)
      const writer = scope.track(new oc.STEPControl_Writer_1());
      const modelType = oc.STEPControl_StepModelType?.STEPControl_AsIs ?? 0;
      (writer as any).Transfer(movedShape, modelType, true);
      const tempPath = 'test.step';
      const writeStatus = (writer as any).Write(tempPath);
      expect(writeStatus).toBeDefined();

      const stepBytes = oc.FS.readFile(tempPath);
      console.log('stepBytes length:', stepBytes.byteLength);
      console.log('stepBytes text sample:', new TextDecoder().decode(stepBytes.slice(0, 300)));

      const reader = scope.track(new oc.STEPControl_Reader_1());
      const readStatus = reader.ReadFile(tempPath);
      console.log('reader.ReadFile(tempPath) status value:', (readStatus as any).value);
      console.log('reader.NbRootsForTransfer():', (reader as any).NbRootsForTransfer?.());
      reader.TransferRoots();
      oc.FS.unlink(tempPath);
      const stepShape = scope.track(reader.OneShape());
      expect(stepShape.IsNull()).toBe(false);

      const stepPayload = tesselateShape(oc, stepShape, 'box-step-roundtrip');
      const stepCenter = {
        x: (stepPayload.boundingBox.min.x + stepPayload.boundingBox.max.x) / 2,
        y: (stepPayload.boundingBox.min.y + stepPayload.boundingBox.max.y) / 2,
        z: (stepPayload.boundingBox.min.z + stepPayload.boundingBox.max.z) / 2,
      };
      console.log('STEP roundtrip box center:', stepCenter);

      expect(stepCenter.x).toBeCloseTo(95, 1);
      expect(stepCenter.y).toBeCloseTo(5, 1);
      expect(stepCenter.z).toBeCloseTo(5, 1);

      console.log('STEP 往返結論：STEP 匯入亦完整保留並烘焙 Location 至頂點，兩條路徑結論 100% 一致。');
    } finally {
      scope.dispose();
    }
  });
});
