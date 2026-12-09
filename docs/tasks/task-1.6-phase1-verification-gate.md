/goal 補強驗證 Task 1.5 遺留項目：具鑑別力的 WASM 洩漏量測（陽性對照 + 長跑）、根形體 Location 是否被烘焙進頂點與 FCStd Placement 重複套用判定、子圖元索引契約往返驗證、OCCT 探測符號表與字典補齊、WASM 大小核對，作為 Phase 3 開工前的品質閘門
<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 1.5 | 程式碼根目錄：FreeWebCad/ -->

---

## 【執行時機與閘門】

本任務原則上於 Task 2.1 之前執行。若使用者決定延後，各項的最晚完成期限如下，AI 不得自行改動 `docs/tasks/` 中其他任務檔，僅依「文件與閘門更新」一節在 `MASTER_PLAN.md` 登記：

| 項目 | 最晚完成期限 | 理由 |
| :--- | :--- | :--- |
| V1 洩漏量測 | Task 3.1 開工前 | Task 3.2 的自檢（連續 100 次預覽）與 Task 3.1 的 double-free 止損條件都依賴它 |
| V2 Location 判定 | Phase 2 驗收前（若階段二以 `.FCStd` 模型做測試則為 Task 2.1 開工前） | 匯入 `.FCStd` 的位置與姿態正確性屬 Phase 1 DoD |
| V3 子圖元索引驗證 | Task 3.4 開工前（若 2.1 的實體面參照使用 `localIndex` 則為 2.1 前） | 圓角、倒角、薄殼、TNP 皆以 `localIndex` 取回子圖元 |
| V4、V5 文件與雜項 | 任何時候 | 不影響開發 |

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務為驗證任務，**不新增任何 C++ 讀取**。Task 1.5 在 S3 中已點讀超出授權範圍（`PropertyGeo.cpp` 的 L1134、L1248），本任務明令只允許 L843-L890 的既有結論，不得再次點讀。
- **字典檔必讀要求**：必須先讀取 `GEMINI.md` 與 `docs/ARCHITECTURE_MAPPING.md` 第 1.4 節（座標系契約）、第 4.1 節（`gp_Trsf` / `TopLoc_Location`）、第 4.6～4.8 節與第 5 節（記憶體釋放規範）、以及 Task 1.5 新增的「子圖元索引契約」。
- **程式碼修改邊界**：預設**只允許新增測試檔、測試輔助檔、測試設定與修改 `docs/`**。僅在「條件式修補規則」所列情況下，才可修改指定的單一產品檔案；超出者一律停手回報。

---

## 【審查結論摘要（本任務要解決的問題）】

| ID | 問題 | 證據 | 對應步驟 |
| :--- | :--- | :--- | :---: |
| R1 | Task 1.5 的 200 次細分量測，修補前後堆積大小皆固定為 67,108,864 bytes（連第 1 次也是），表示初始堆積即 64 MB，堆積大小在用滿前不會變動。立方體每次只漏數十個小物件，此指標**沒有鑑別力**，無法證明洩漏被修好，也無法證明原本有洩漏。`Explorer.Current()` 是否需要 `.delete()` 目前**沒有實證** | 1.5 完工報告 | V1 |
| R2 | 1.5 判定「`.brp` 為局部座標、Placement 未烘焙」但沒有實證，測試為合成資料。FreeCAD 存檔的根形體可能帶有 `TopLoc_Location`，而 `tesselate` 以 `loc.Transformation()` 變換頂點時會將其算入；若是如此，再對 `PartBody.placement` 套用一次會造成位移與旋轉**重複套用** | 1.5 完工報告 3.2 節 | V2 |
| R3a | `occ.ts` 補了 `IsSame / IsEqual / HashCode`，疑似以雜湊分桶而非規格的 `TopExp.MapShapes` 去重；`getSubShape` 往返測試與子圖元索引契約的實測驗證未被提及 | 1.5 完工報告變更清單 | V3 |
| R3b | S1 要求輸出的探測符號表與字典 4.6／4.7 的簽章補齊，完工報告未提及 | 1.5 完工報告 | V4 |
| R3c | 完工報告稱 WASM 合計 48.7 MB，與先前盤點的分塊總和 65,864,037 bytes 不一致 | 1.5 完工報告 | V5 |

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// 1. 洩漏量測協定（V1）
// 堆積只增不減（記憶體釋放回 free-list 後仍可被重用）：
//   (a) 每個量測測試必須使用「全新的 OCCT 實例」（loadFreshOCCT），不得共用快取單例；
//   (b) 同一實例上先跑過任何洩漏測試，後續測試將因 free-list 殘留而失去鑑別力；
//   (c) 陽性對照（刻意洩漏）必須在自己獨立的實例與獨立的測試檔內執行。
// 量測指標優先順序：
//   1) embind 存活實例數（若 Module 有匯出 getInheritedInstanceCount / getLiveInheritedInstances）
//   2) 堆積大小（沿用 occt.probe 測試已使用之量測方式），僅在堆積實際成長時才有意義
// 陽性對照：迴圈建立 gp_Trsf 等物件但刻意不 delete，記錄「堆積首次超出初始 64MB」所需的洩漏物件數，
//          以證明量測方法抓得到洩漏。

// 2. 根形體 Location 判定（V2）
// 建構「根形體帶 Location」的合成輸入（符號以探測結果為準；字典 4.1 已有 gp_Trsf_1 / SetTranslation_1 / SetRotation_1 / TopLoc_Location_2）：
//   立方體 10mm → 平移 (100, 0, 0) 並繞 Z 軸 90° → 寫入 MEMFS .brp → brepReader 讀回 → tesselateShape → 取頂點包圍盒
// 判定：包圍盒中心若落在 Location 變換後的位置（約 (100, 0, 0) 附近且已旋轉），表示頂點「已含 Location」（世界座標）。
//
// 不變式（最終在視埠中，每個頂點只能被「物件 Placement」變換一次）：
//   - 頂點已含 Location → 只可套用座標系轉換 C，不得再乘 PartBody.placement
//   - 頂點不含 Location → 必須乘 C·M 恰好一次
//
// 3. 真實 FCStd 固定測資（V2，由使用者提供）
//   FreeWebCad/src/io/__tests__/fixtures/placed-body.FCStd
//   FreeWebCad/src/io/__tests__/fixtures/placed-body.expected.json
//   {
//     "objectName": "Body",
//     "placement": { "Px": 0, "Py": 0, "Pz": 0, "Q0": 0, "Q1": 0, "Q2": 0, "Q3": 1 },
//     "freecadBoundBox": { "xmin": 0, "xmax": 0, "ymin": 0, "ymax": 0, "zmin": 0, "zmax": 0 }
//   }
//   （數值為使用者在 FreeCAD 內以 obj.Placement 與 obj.Shape.BoundBox 取得之 FreeCAD 座標系 Z-up 結果）
//   轉換後預期（Y-up，C: (x,y,z) → (x,z,-y)）：
//     xmin' = xmin, xmax' = xmax, ymin' = zmin, ymax' = zmax, zmin' = -ymax, zmax' = -ymin
```

```ts
// 4. 子圖元索引契約（V3，Task 1.5 已定義，本任務驗證）
// - 對外 0-based；OCCT 的 TopTools_IndexedMapOfShape 為 1-based
// - 索引順序 = 唯一化走訪的插入順序
// - faceIdMap / edgeIdMap / vertex 索引皆依此產生
// 往返驗證：
//   for kind in [FACE, EDGE, VERTEX], for i in [0, count):
//     s = getSubShape(oc, index, kind, i)
//     assert s 的 ShapeType 與 kind 相符
//     assert 以 s 反查索引 === i（以 IsSame 判定，忽略 Orientation）
// 與 payload 一致：faceIdMap 值域 = [0, faceCount)；edgeIdMap 值域 = [0, edgeCount)
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內（`docs/` 更新除外）。指令以專案實際套件管理器為準（本專案為 npm，於 Windows 使用 `npx.cmd` / `npm.cmd`）。所有 `*.occt.test.ts` 屬於 `npm run test:occt` 範圍。

### V1. 洩漏量測升級

1. `[EDIT] FreeWebCad/src/workers/__tests__/helpers/loadRealOCCT.ts`：新增 `loadFreshOCCT()`（每次回傳全新 OCCT 實例，不經單例快取）；既有單例函式行為不變。
2. 先回報：Module 是否匯出 `getInheritedInstanceCount` / `getLiveInheritedInstances`（可用與否）；以及量測堆積所使用的實際方式。
3. `[NEW] FreeWebCad/src/workers/__tests__/leak.positiveControl.occt.test.ts`（獨立檔案、獨立實例）：陽性對照，刻意洩漏 `gp_Trsf` 直到堆積成長，回報「首次堆積成長所需的洩漏物件數」；測試結束前盡可能 `.delete()` 清理。
4. `[NEW] FreeWebCad/src/workers/__tests__/leak.tesselate.occt.test.ts`（每個案例使用各自的全新實例）：
   - 對 10mm 立方體與圓柱各連續呼叫 `tesselateShape` 30000 次（依速度調整並說明依據；單一測試逾時可個別提高至 10 分鐘，不得放寬全域設定以外的任何檢查）。
   - 若存活實例數可用：記錄第 1 / 1000 / 5000 / 10000 / 30000 次的存活實例數，預期**不隨次數成長**。
   - 若不可用：以堆積大小為準；若 30000 次仍未超出初始堆積而無法判定，**如實標記 UNVERIFIED**，並說明需要多少次才能超出（依陽性對照的洩漏率推算），不得標 PASS。
   - `loadBrepStream` 路徑：以同一 `featureId` 反覆載入 1000 次（每次覆寫 `ShapeRegistry`），驗證覆寫路徑同樣不成長（需先以探測符號建立合成 `.brp`；符號不存在則標 UNVERIFIED）。
5. 選用的 A/B：若專案有 git 歷史，將 Task 1.5 之前的舊版 `tesselate.ts` 以**暫存檔**複製到測試資料夾（不得覆蓋產品檔、不得提交），重跑同一測試以證明舊版確實洩漏；沒有 git 就跳過，以陽性對照代替。

### V2. 根形體 Location 判定

1. `[NEW] FreeWebCad/src/workers/__tests__/rootLocation.occt.test.ts`：依契約 2 的合成測試，回報包圍盒中心座標與判定結論（頂點是否已含 Location）。STEP 讀入同一條 `tesselateShape` 路徑，另以 STEP 往返（`stepWriter` 寫出再 `stepReader` 讀回）確認結論一致。
2. 回報 `OpenFileDialog.tsx` 目前對 `PartBody.placement` 與 payload 的實際處理流程，並對照契約 2 的不變式判定：是否存在「Location 已烘焙 + Placement 再次套用」或「完全沒套用」的情況。
3. `[NEW] FreeWebCad/src/io/__tests__/fcstdPlacement.occt.test.ts`：若 `fixtures/placed-body.FCStd` 與 `placed-body.expected.json` 存在，走完整路徑（`FCStdArchive` → `DocumentXmlParser` → `brepReader` → `tesselateShape` → 座標轉換），比對 payload 包圍盒與 `expected.json` 的轉換後預期值，容差 1e-3 mm；Placement 的位移與旋轉須同時符合。**檔案不存在則此項標記 UNVERIFIED（不得標 PASS）**，並在回報中明列使用者需要提供的檔案與取得方式（見「人工前置」）。

### V3. 子圖元索引契約驗證

1. 回報 `buildSubShapeIndex` 實際的去重方式（`TopExp.MapShapes` + `TopTools_IndexedMapOfShape`，或 `HashCode` / `IsSame` 手動分桶），以及原因（符號不存在或其他）。若為雜湊分桶，額外驗證：同一子圖元經由不同走訪路徑（如圓柱縫合邊以 FORWARD 與 REVERSED 各出現一次）是否得到同一索引。
2. `[NEW] FreeWebCad/src/workers/__tests__/subShapeIndex.occt.test.ts`：依契約 4 做往返測試，涵蓋立方體（6/12/8）、圓柱（3/3/2）與「立方體貫穿圓孔」（以字典 4.4 的 `BRepAlgoAPI_Cut_3` 建立；手算預期約為 7 面 / 15 邊 / 10 頂點，**若實測不同，先以獨立方法交叉驗證並說明原因，不得為遷就而改預期**）。若 `TopExp.MapShapes` 可用，額外以它做獨立交叉比對。
3. 回報 `getSubShape` 是否已實作；若未實作或往返失敗，依「條件式修補規則」處理。

### V4. 探測符號表與字典補齊

1. 輸出表格：`TopExp`（`MapShapes`）、`TopTools_IndexedMapOfShape`、`BRepAdaptor_Curve`、`GeomAbs_CurveType`、`BRep_Tool`（`Pnt` / `Triangulation` / `PolygonOnTriangulation`）、`BRepTools`（`Write`）、`TopoDS_Shape`（`Moved` / `Location` / `ShapeType` / `IsSame` / `HashCode`）、`BRepBuilderAPI_Transform`、`BRepPrimAPI_MakeBox`、`BRepPrimAPI_MakeCylinder`、`BRepAlgoAPI_Cut_3`——「是否存在 + 實際後綴 + 本專案實際使用於何處」。
2. `[EDIT] docs/ARCHITECTURE_MAPPING.md` 第 4.6／4.7 節：補入已探測確認的簽章；表中「不存在」或「與預期後綴不同」者不得寫入為可用簽章。

### V5. 雜項核對

1. 回報 WASM 實際大小：`manifest.json` 的 `totalSize`、拼接後 `byteLength`；解釋 Task 1.5 報告為何寫 48.7 MB（先前盤點分塊總和為 65,864,037 bytes）。
2. 回報 `FreeWebCad/src` 內 `any` 數量與 `as unknown as` 的新增處（相對於 Task 1.5 開工前）。

### V6. 文件與閘門更新（所有可驗證項目完成後才執行）

- `[EDIT] docs/MASTER_PLAN.md`：在任務總表 Task 1.5 與 Task 2.1 之間新增 Task 1.6 一列（指定模型 `3.8 High`，前置依賴 Task 1.5，提示詞檔 `docs/tasks/task-1.6-phase1-verification-gate.md`）。**僅當 V1～V5 全部 PASS（無 UNVERIFIED、無 FAIL）才標記 `[x]`**；否則維持 `[ ]` 並在該列註記未完成項目。
- 同檔任務總表下方新增「閘門備註」一行：`Task 1.6 的 V1 為 Task 3.1 前置、V3 為 Task 3.4 前置、V2 為 Phase 2 驗收前置`；若本任務全部 PASS，備註改為「已完成」。
- 不得修改其他 `docs/tasks/*.md`。

---

## 【條件式修補規則】

驗證若發現問題，僅允許以下範圍內的修補，且每項修補都需提供「修補前／修補後」實測數字與回歸測試：

| 發現 | 允許修改的檔案 | 修補原則 |
| :--- | :--- | :--- |
| V1：修補版仍有成長 | `FreeWebCad/src/workers/cad/operations/tesselate.ts` | 僅補釋放路徑；不得盲目加 `.delete()`，須先以實測判定該物件是否為新實例 |
| V2：確認重複套用或漏套用 | `FreeWebCad/src/ui/Dialogs/OpenFileDialog.tsx`、`FreeWebCad/src/utils/datumPlanes.ts` | 僅調整座標轉換的套用位置，使其符合契約 2 的不變式；STEP / STL / `.wcad` 路徑不得受影響 |
| V3：`getSubShape` 缺失或往返失敗 | `FreeWebCad/src/workers/cad/operations/tesselate.ts` | 僅實作或修正索引相關函式，維持對外 0-based 契約 |

超出上述檔案範圍的任何修改，一律停手回報，由使用者決定。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. **量測鑑別力**：V1 必須同時給出陽性對照（證明量測方法抓得到洩漏）與產品程式碼長跑結果；沒有陽性對照的「無洩漏」結論一律視為無效。
2. **UNVERIFIED 不得偽裝為 PASS**：缺少真實 `.FCStd` 測資、符號不存在、迭代次數不足以超出初始堆積等情況，一律標 UNVERIFIED，並說明補救方法。
3. 進入前端工程目錄執行編譯與測試驗證：
   ```powershell
   cd FreeWebCad
   npx.cmd tsc --noEmit
   npx.cmd vitest run
   npm.cmd run test:occt
   npx.cmd vite build
   ```
4. 確認 0 Errors、0 Warnings，且 `FreeWebCad/src` 內 `any` 維持 0。
5. 驗證結論確認後，依 V6 更新文件。
6. **止損機制**：同一個 WASM 綁定錯誤、OCCT 例外（含 double-free / deleted object）或量測無法穩定重現的問題，**連續 2 次修復或重測未解，立即停手**，保留乾淨可檢視的狀態並回報：（1）錯誤訊息與觸發位置、（2）已排除的 2 個假設、（3）建議點讀的標頭檔或建議切換之模型。

---

## 【回報格式】

1. 每個步驟（V1～V6）標記 PASS / FAIL / UNVERIFIED，附實測數字與檔案:行號。
2. V1：陽性對照數字、產品程式碼長跑的第 1 / 1000 / 5000 / 10000 / 30000 次數值。
3. V2：合成測試的包圍盒中心座標、結論，以及 `OpenFileDialog` 目前的處理流程與是否符合不變式。
4. V3：去重實作方式、往返測試結果。
5. V4：探測符號表（可直接貼進字典）。
6. 新增／修改檔案清單，以及任何需要使用者決定的事項（獨立列出）。

---

## 【人工前置（由使用者執行）】

為了讓 V2 的真實 `.FCStd` 測試能產出 PASS，請於任務開始前提供：

1. 在 FreeCAD 建立（或找一個現有）零件，Body 具有明顯的**位移 + 旋轉**（例如 Pad 畫在 XZ 平面，且 Body 的 Placement 平移過、繞某軸轉過），存成 `placed-body.FCStd`。
2. 在 FreeCAD 開啟該檔，切換到 Python 主控台（檢視 → 面板 → Python 主控台），執行：
   ```python
   obj = App.ActiveDocument.getObject('Body')   # 名稱依實際物件而定
   print(obj.Placement)
   print(obj.Shape.BoundBox)
   ```
3. 把輸出的數值填入 `placed-body.expected.json`，兩個檔案放到 `FreeWebCad/src/io/__tests__/fixtures/`。
4. 沒有提供也能執行任務，但 V2 的真實檔案項目會標為 UNVERIFIED，Task 1.6 不會被標記完成。
