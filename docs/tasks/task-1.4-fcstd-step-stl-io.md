/goal 實作第一層 FreeCAD .FCStd 無損解壓解析器（fflate + XML 四元數姿態 + .brp 拓撲串流還原）與 STEP / STL / DXF / .wcad 基礎檔案交換引擎
<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 1.2, Task 1.3 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務涉及二進位封裝與檔案格式解析，指定模型為 `3.8 High`。
- **字典檔必讀要求**：必須先讀取 `docs/ARCHITECTURE_MAPPING.md` 第 3.1 節（.FCStd 解壓與 XML 四元數）與第 4.8 節（OCCT 檔案交換引擎 `STEPControl_*` / `BRepTools`）。
- **允許精準點讀**：僅允許精準點讀 FreeCAD 參考目錄之 `src/App/Document.cpp`、`src/App/PropertyGeo.cpp` (行號 L843-L890) 與 `src/Mod/Part/App/TopoShape.cpp` (行號 L808-L860)，嚴禁全局檢索。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// FreeCAD XML Placement 四元數屬性結構 (ARCHITECTURE_MAPPING 第 3.1 節)
// <PropertyPlacement Px=".." Py=".." Pz=".." Q0=".." Q1=".." Q2=".." Q3=".." A=".." Ox=".." Oy=".." Oz=".."/>
// (Px, Py, Pz) 為位置向量，(Q0, Q1, Q2, Q3) 為 (x, y, z, w) 四元數。

// OCCT BRepTools 與 STEPControl (ARCHITECTURE_MAPPING 第 4.8 節)
// 1. 讀入 .brp
oc.FS.writeFile('/temp.brp', new Uint8Array(brpBuffer));
const restoredShape = new oc.TopoDS_Shape_1();
const builder = new oc.BRep_Builder_1();
oc.BRepTools.Read_2(restoredShape, '/temp.brp', builder);
oc.FS.unlink('/temp.brp');

// 2. 讀入 STEP
const reader = new oc.STEPControl_Reader_1();
oc.FS.writeFile('/input.step', new Uint8Array(stepBuffer));
reader.ReadFile('/input.step');
reader.TransferRoots();
const stepShape = reader.OneShape();
oc.FS.unlink('/input.step');
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄。

1. **第一層 .FCStd 無損解壓與 XML 解析器**：
   - `[NEW] FreeWebCad/src/io/fcstd/FCStdArchive.ts`：
     - 利用 `fflate` 解壓 `.FCStd`（標準 ZIP 格式），提取記憶體內的 `Document.xml`、`GuiDocument.xml` 以及所有形體 `.brp` 檔案二進位資料。
   - `[NEW] FreeWebCad/src/io/fcstd/DocumentXmlParser.ts`：
     - 解析 `Document.xml`，提取 DOM 樹：識別 `App::Part` 零件層級、`PartDesign::Body` 實體、特徵節點鏈。
     - 解析 `<PropertyPlacement>` 標籤，精確提取 `(Px, Py, Pz)` 與四元數 `(Q0, Q1, Q2, Q3)`，構建 `Placement` 與 `Matrix4x4`。
     - 關聯各特徵之 shape 檔名（例如 `Part__Feature.brp`）。
   - `[NEW] FreeWebCad/src/io/fcstd/GuiXmlParser.ts`：
     - 解析 `GuiDocument.xml`，提取物體外觀顏色（`ShapeColor`）、透明度（`Transparency`）與預設可見度狀態。

2. **CAD Worker 端 .brp / STEP / STL 交換引擎**：
   - `[NEW] FreeWebCad/src/workers/cad/io/brepReader.ts`：
     - 透過 Emscripten 虛擬檔案系統 `oc.FS.writeFile` 將解壓出的 `.brp` 寫入臨時路徑，呼叫 `BRepTools.Read_2` 還原 `TopoDS_Shape`。
     - 透過 `tesselateShape` 細分並打包傳回主執行緒渲染。
     - 使用 `OCCTScope` 確保 Builder 與 Shape 妥善清理。
   - `[NEW] FreeWebCad/src/workers/cad/io/stepReader.ts`：
     - 利用 `STEPControl_Reader_1` 讀入 `.step` / `.stp` 檔案，解析形體並建立根節點。
   - `[NEW] FreeWebCad/src/workers/cad/io/stepWriter.ts`：
     - 利用 `STEPControl_Writer_1` 匯出 STEP AP214 實體檔案。
   - `[NEW] FreeWebCad/src/workers/cad/io/stlWriter.ts`：
     - 將目前模型頂點與三角網格以二進位 STL 格式（包含 80 字元標頭與三角形面法向）序列化輸出。

3. **專案原生 .wcad 與 2D DXF 支援**：
   - `[NEW] FreeWebCad/src/io/wcad/WCADWriter.ts` 與 `WCADReader.ts`：專案原生高速儲存格式（JSON 特徵樹 + 網格二進位快取）。
   - `[NEW] FreeWebCad/src/io/dxf/DxfReader.ts` 與 `DxfWriter.ts`：2D DXF 線段、圓弧讀寫。

4. **UI 對話框與整合**：
   - `[NEW] FreeWebCad/src/ui/Dialogs/OpenFileDialog.tsx`：支援拖曳與點擊開啟 `.FCStd`、`.step`、`.stl`、`.dxf`、`.wcad`。
   - `[NEW] FreeWebCad/src/ui/Dialogs/ExportDialog.tsx`：提供格式匯出選項與下載觸發。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. 零洩漏檢查：檢查 `brepReader`、`stepReader`、`stepWriter` 中所有寫入 `oc.FS` 的虛擬檔案均有呼叫 `oc.FS.unlink`，且 C++ 實例皆納入 `OCCTScope`。
2. 資料契約檢查：確認解析出的四元數 `(Q0, Q1, Q2, Q3)` 能正確映射至 Three.js Object3D 之 `quaternion.set(x, y, z, w)`。
3. 進入前端工程目錄執行編譯驗證：
   ```powershell
   cd FreeWebCad
   pnpm exec tsc --noEmit
   pnpm exec vite build
   ```
4. 確認 0 Errors、0 Warnings，且所有 TypeScript 宣告無殘留 `any`。
5. 驗證通過後，將 `docs/MASTER_PLAN.md` 中的 `[ ] Task 1.4` 更新為 `[x] Task 1.4`。
6. **止損機制**：若遇 XML 解析結構衝突或 WASM IO 例外連續 2 次無法修復，立即停手並回報具體錯誤與已排除假設。
