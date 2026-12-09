/goal 實現 SolidWorks Power Trim 強力修剪、轉換實體圖元、等距圖元與 CAD Worker 封閉外框/帶孔島嶼分類成面管線 (makeWireFace.ts)
<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.2 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務涉及幾何修剪演算法與拓撲線框成面，指定模型為 `3.8 High`。
- **字典檔必讀要求**：必須先讀取 `docs/ARCHITECTURE_MAPPING.md` 第 3.1 節（封閉輪廓成面演算法）與第 4.2 節（2D 輪廓成邊與成面 `BRepBuilderAPI_MakeWire / MakeFace`）。
- **允許精準點讀**：僅允許精準點讀 FreeCAD 參考目錄之 `src/Mod/Part/App/FaceMakerBuildFace.h` 與 `src/Mod/Part/App/FaceMakerBullseye.cpp`，嚴禁全局檢索。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// OCCT BRepBuilderAPI 成邊、成線與帶孔成面 (ARCHITECTURE_MAPPING 第 4.2 節)
// 1. 直線成邊
const mkEdge_line = new oc.BRepBuilderAPI_MakeEdge_2(pnt1, pnt2);
// 2. 圓弧成邊 (GC_MakeArcOfCircle)
const mkArc = new oc.GC_MakeArcOfCircle_4(startPnt, midPnt, endPnt);
const mkEdge_arc = new oc.BRepBuilderAPI_MakeEdge_24(mkArc.Value());
// 3. 連續線框
const mkWire = new oc.BRepBuilderAPI_MakeWire_1();
mkWire.Add_1(edge);
// 4. 外圍面嵌套內部島嶼洞孔 (Holes)
const mkFaceWithHoles = new oc.BRepBuilderAPI_MakeFace_15(outerWire, true);
let currentFace = mkFaceWithHoles.Face();
for (const innerHoleWire of innerHoleWires) {
  const mkFaceHole = new oc.BRepBuilderAPI_MakeFace_17(currentFace, innerHoleWire);
  currentFace = mkFaceHole.Face();
}
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄。

1. **Power Trim 強力修剪互動**：
   - `[NEW] FreeWebCad/src/viewport/tools/PowerTrimTool.ts`：
     - 使用者按住滑鼠左鍵滑動時，留下連續軌跡折線。
     - 幾何求交計算：快速計算滑鼠軌跡與草圖現存所有線段/圓弧的交點。
     - 被劃過的幾何區段自動自相鄰交點處斷開並刪除被劃過之子段，保留兩端未觸碰部分。
     - 自動維護或更新相關約束（如重合約束重新錨定在交點上）。

2. **轉換實體圖元 (Convert Entities) 與等距 (Offset)**：
   - `[NEW] FreeWebCad/src/viewport/tools/ConvertEntitiesTool.ts`：
     - 選取現有 3D 實體的邊界線（Edge），投影至當前草圖平面，生成草圖線條或圓弧，並自動添加固定或關聯約束。
   - `[NEW] FreeWebCad/src/viewport/tools/OffsetEntitiesTool.ts`：
     - 對選取的連續輪廓向內或向外生成指定距離的等距線段，支援雙向等距與端點圓弧/直線封口。

3. **CAD Worker 帶孔輪廓分類與成面管線**：
   - `[NEW] FreeWebCad/src/workers/cad/operations/makeWireFace.ts`：
     - 輸入：草圖 2D 圖元集合與基準面空間位置。
     - **幾何拓撲轉換**：
       - 將 2D 線段轉為 `gp_Pnt` 並建立 `BRepBuilderAPI_MakeEdge_2`。
       - 將 2D 圓弧轉為 `GC_MakeArcOfCircle_4` 並建立 `BRepBuilderAPI_MakeEdge_24`。
       - 將完整圓轉為 `gp_Circ_2` 並建立 `BRepBuilderAPI_MakeEdge_8`。
     - **封閉環識別 (Wire Builder)**：依據端點重合走訪成一個或多個封閉的 `TopoDS_Wire`。
     - **巢狀島嶼分類器 (Bullseye Classifier)**：
       - 計算各封閉線框的多邊形包圍盒與多邊形包含測試（Point-in-Polygon）。
       - 最外層線框歸類為 `outerWire`。
       - 包含在外框內部的獨立封閉環（如圓孔、槽孔）歸類為 `innerHoleWires`。
     - **成面**：呼叫 `BRepBuilderAPI_MakeFace_15` 建立底面，再透過迴圈逐一以 `BRepBuilderAPI_MakeFace_17` 嵌入內孔，產出帶孔之單一 `TopoDS_Face`。
     - 過程嚴格以 `OCCTScope` 包裹所有 Builders 與暫存實例。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. 拓撲成面無洩漏與有效性檢查：單元測試一組外圍矩形包含 2 個圓孔之輪廓，確認產出之 `TopoDS_Face` 經 `BRepCheck_Analyzer` 檢查為 Valid，且內孔正確鏤空。
2. RAII 記憶體檢查：驗證 `makeWireFace.ts` 內的所有暫存 `gp_*` 與 `BRepBuilderAPI_*` 在運算完成後皆被釋放。
3. 進入前端工程目錄執行編譯驗證：
   ```powershell
   cd FreeWebCad
   pnpm exec tsc --noEmit
   pnpm exec vitest run
   pnpm exec vite build
   ```
4. 確認 0 Errors、0 Warnings，且所有 TypeScript 宣告無殘留 `any`。
5. 驗證通過後，將 `docs/MASTER_PLAN.md` 中的 `[ ] Task 2.4` 更新為 `[x] Task 2.4`。
6. **止損機制**：若遇帶孔嵌套輪廓自相交或 OCCT 成面例外連續 2 次無法排除，立即停手向使用者報告。
