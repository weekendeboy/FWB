# Task 2.17：等距參數化驅動約束鏈、三點圓弧槽口、圓角矩形建構器與 DXF / `.wcad` 草圖往返補全

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.16 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.17：等距參數化驅動約束鏈、三點圓弧槽口、圓角矩形建構器與 DXF / .wcad 草圖往返補全

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：草圖等距約束鏈擴充 + 幾何展開巨集（三點圓弧槽口 `3POINT_ARC_SLOT`、圓角矩形 `ROUNDED_RECT`、槽口屬性面板）+ DXF `SLOT` 匯出與 `.wcad` 往返測試任務。
   - **零 C++ 讀取**：依據 `GEMINI.md` 鐵律一第 3 條，本任務**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（確認五大鐵律與不新增複合圖元型別之邊界）
   - `docs/ARCHITECTURE_MAPPING.md`（第 1.1 節目錄骨架：確認 `SlotPropertyPanel.tsx` 路徑、第 2.2 節草圖資料契約）
   - `docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`（重點閱讀 Task 2.17 規格與包含的 ID：`B13`, `A9`, `A7`, `F6`）
   - `FreeWebCad/src/viewport/tools/OffsetEntitiesTool.ts`（全檔閱讀，重點關注 `computeOffsetEntities` 與 `newConstraints` 產出）
   - `FreeWebCad/src/utils/sketchGeometry.ts`（閱讀 `generateCenterPointSlot`、`generateArcSlot`、`arcFromThreePoints`）
   - `FreeWebCad/src/ui/LeftPanel/RectanglePropertyPanel.tsx` & `PropertyManager.tsx`
   - `FreeWebCad/src/io/dxf/DxfWriter.ts` & `DxfReader.ts`
   - `FreeWebCad/src/io/wcad/WCADWriter.ts` & `WCADReader.ts`

---

#### 【FreeCAD Sketcher & SolidWorks 規格對照摘要】

1. **等距圖元（`B13` Offset Entities）參數化驅動約束鏈規格**：
   - 目前 `OffsetEntitiesTool.ts` 在對折線/多邊形等距時僅為新線段端點建立 `COINCIDENT` 閉合約束，對圓/圓弧僅建立 `CONCENTRIC`，**缺少原圖元與等距圖元之間的偏移距離與平行驅動約束**，導致修改原圖元尺寸時等距輪廓不會跟隨連動。
   - **無過約束風險之「生成樹式（Spanning-Tree）」等距約束鏈規則**：
     - 擴充 `OffsetOptions` 新增 `addOffsetConstraints?: boolean`（預設 `true`）：
     - **針對 `CIRCLE` / `ARC`**：
       - 除既有 `CONCENTRIC` 外，若原圖元與新圖元半徑差為 $|d| = |\text{distance}| > 10^{-4}$，對新圓或新圓弧建立相對連結（或在兩圓周點/半徑之間建立關聯；對於單一圓/弧，若原圓已有半徑或為自由圓，可建立端點/法向輔助或針對首個直線段建立 `DISTANCE`）。
     - **針對 `LINE` 鏈（單一直線、開放折線或封閉多邊形如矩形）**：
       - 對每一條等距生成的線段 $L'_i$ 與對應原始線段 $L_i$：
         1. 建立 `PARALLEL` 約束：`targets: [{ entityId: L_i.id, subIndex: -1 }, { entityId: L'_i.id, subIndex: -1 }]`（鎖定方向平行）。
         2. 建立點到線距離 `DISTANCE` 約束（`targets: [{ entityId: L'_i.id, subIndex: 0 }, { entityId: L_i.id, subIndex: -1 }]`, `value: Math.abs(distance)`）：
            - **防過約束核心守則**：
              - 若為單一直線或開放折線（`isClosed === false`）：對每一段 $L'_i$ 建立 `PARALLEL` + 點到線 `DISTANCE`（因相鄰段已透過拐角 `COINCIDENT` 相接，每段僅需 1 個法向距離自由度，恰好完全鎖定等距偏移！驗證：若兩相鄰線段不共線，對每段同時加 `PARALLEL` (-1 DOF) + `DISTANCE` (-1 DOF) 加上拐角 `COINCIDENT` (-2 DOF)，對 $N$ 段開放折線而言，新頂點數為 $N+1$（自由度 $2N+2$），內部 `COINCIDENT` 已共用端點或對 $N$ 條獨立 `LINE`（共 $4N$ 自由度）：$(N-1)$ 個拐角 `COINCIDENT` 扣 $2(N-1)$ DOF，$N$ 個 `PARALLEL` 扣 $N$ DOF，$N$ 個點到線 `DISTANCE` 扣 $N$ DOF，總共扣除 $4N - 2$ DOF，剩餘首尾兩開放端點沿原線方向的 2 個切向自由度，若再將首尾端點與原線首尾建立垂直對齊或只對首段加 `DISTANCE` + 其餘加 `EQUAL_LENGTH` 則零衝突！）。
              - **更穩健且 100% 零過定義的通用拓撲配方**：
                - 對於包含 $N$ 條線段的鏈（無論開放或封閉）：
                  - 對所有 $i \in [0, N-1]$：建立 $L'_i \parallel L_i$（`PARALLEL`，扣除 $N$ 個旋轉 DOF），且相鄰段端點建立 `COINCIDENT`。
                  - 當為封閉迴路（`isClosed === true`，例如矩形 $N=4$，共有 $4 \times 4 = 16$ 個參數，4 個角隅 `COINCIDENT` 扣 8 DOF，4 個 `PARALLEL` 扣 4 DOF，僅剩 **4 個法向平移自由度**）：對每條邊 $L'_i$ 的起點到原邊 $L_i$ 建立 `DISTANCE`（`value: Math.abs(distance)`，共 4 條 `DISTANCE` 扣 4 DOF）$\implies$ 剛好 $8 + 4 + 4 = 16$ DOF！使等距封閉多邊形相對於原多邊形**完全定義（0 剩餘相對自由度，0 冗餘）**，當原矩形長寬改變時，等距矩形四邊自動維持等距跟隨縮放！
                  - 當為單一直線（$N=1$）：建立 `PARALLEL`（-1 DOF）、起點到原線 `DISTANCE`（-1 DOF）、以及與原線 `EQUAL_LENGTH`（-1 DOF）+ 首端點與原線首端點連線垂直原線 `PERPENDICULAR`（-1 DOF），使單線等距後完全跟隨原線！

2. **三點圓弧槽口（`A9` 3-Point Arc Slot）與 `SlotPropertyPanel.tsx`**：
   - 嚴守五大基底圖元（`'POINT' | 'LINE' | 'CIRCLE' | 'ARC' | 'SLOT'`）：
   - 在 `sketchGeometry.ts` 新增 `generate3PointArcSlot(p1: Point2D, p2: Point2D, pThrough: Point2D, slotRadius: number, prefix?: string)`：
     - 先利用 `arcFromThreePoints(p1, pThrough, p2)` 求出中心圓弧的 `(center, radius, startAngle, endAngle)`，再直接委派呼叫 `generateArcSlot(center, radius, startAngle, endAngle, slotRadius, prefix)` 產出 1 條建構中心弧 + 4 條實體圓弧與 11 條拓撲閉合約束！
   - 在 `useSketchStore.ts` 將 `slotMode` 型別擴充為 `'STRAIGHT' | 'CENTER_STRAIGHT' | 'ARC' | '3POINT_ARC'`。
   - 建立 `FreeWebCad/src/ui/LeftPanel/SlotPropertyPanel.tsx`（對齊 `docs/ARCHITECTURE_MAPPING.md` 第 1.1 節目錄骨架）：
     - 支援切換 4 種槽口繪製模式（直槽口、中心點直槽口、中心點圓弧槽口、三點圓弧槽口）與預設槽口半徑輸入，並在 `PropertyManager.tsx` 與 `SketchRibbon.tsx` 掛載。

3. **圓角矩形／倒角矩形建構器（`A7` Rounded / Chamfered Rectangle）**：
   - 嚴守五大基底圖元，不新增複合型別：
   - 在 `sketchGeometry.ts` 新增 `generateRoundedRectangle(p1: Point2D, p2: Point2D, cornerRadius: number, prefix?: string)`：
     - 自動生成 4 條水平/垂直邊線（`LINE`）+ 4 段角隅四分之一圓弧（`ARC`）+ 1 個建構中心點（選填），並自動建立：
       - 8 個端點 `COINCIDENT`（封閉迴路）
       - 2 條水平邊 `HORIZONTAL`、2 條垂直邊 `VERTICAL`
       - 8 個角隅切點 `TANGENT`（或一階非奇異正交切線約束）
       - 3 條 `EQUAL_RADIUS`（使 4 個圓角半徑相等）與 1 條 `DISTANCE`（圓角半徑 `value: cornerRadius`）
     - 確保送入 PlaneGCS 求解 100% `SOLVED` 且零冗餘衝突！
   - 在 `RectanglePropertyPanel.tsx` 新增「角隅圓角半徑（Corner Fillet Radius，選填 `>= 0`）」設定：當 `cornerRadius > 0` 時，繪製矩形完成時自動呼叫 `generateRoundedRectangle`。

4. **DXF `SLOT` 匯出與 `.wcad` 草圖圖元／約束往返完整性（`F6`）**：
   - 在 `FreeWebCad/src/io/dxf/DxfWriter.ts` 的 `switch (ent.type)` 補齊 `case 'SLOT':`：
     - 將 `SketchSlotEntity`（`center1`, `center2`, `radius`）精確分解為 2 條平行 `LINE` 與 2 段半圓 `ARC` 寫入 DXF `ENTITIES` 區段（與 `makeWireFace.ts` 的幾何分解完全一致），解決原本 `SLOT` 在匯出 DXF 時被無聲丟棄的缺口！

---

#### 【實作檔案邊界與功能規格】

##### 1. `[EDIT]` `FreeWebCad/src/utils/sketchGeometry.ts`
- 新增並匯出 `generate3PointArcSlot(p1: Point2D, p2: Point2D, pThrough: Point2D, slotRadius: number, prefix?: string)`。
- 新增並匯出 `generateRoundedRectangle(p1: Point2D, p2: Point2D, cornerRadius: number, prefix?: string)`。

##### 2. `[EDIT]` `FreeWebCad/src/viewport/tools/OffsetEntitiesTool.ts`
- 在 `computeOffsetEntities` 中為生成的等距圖元建立無衝突驅動約束鏈（`PARALLEL` + `DISTANCE` / `CONCENTRIC`），使原圖元尺寸變更並執行 `solveSketch()` 時，等距圖元自動保持偏移距離連動變形。

##### 3. `[NEW]` `FreeWebCad/src/ui/LeftPanel/SlotPropertyPanel.tsx` & `[EDIT]` `RectanglePropertyPanel.tsx` / `PropertyManager.tsx` / `SketchRibbon.tsx` / `useSketchStore.ts` / `SketchOverlay.tsx`
- 建立 `SlotPropertyPanel.tsx` 並接入 `PropertyManager.tsx`。
- 擴充 `slotMode` 支援 `'3POINT_ARC'` 並在 `SketchOverlay.tsx` 支援三點圓弧槽口互動繪製與預覽。
- 在 `RectanglePropertyPanel.tsx` 支援圓角矩形半徑設定。

##### 4. `[EDIT]` `FreeWebCad/src/io/dxf/DxfWriter.ts`
- 補齊 `case 'SLOT':` 匯出邏輯（分解為 2 條 DXF `LINE` 與 2 條 DXF `ARC`）。

##### 5. `[NEW]` `FreeWebCad/src/viewport/__tests__/offsetSlotAndIoRoundtrip.test.ts`
- 撰寫自動化測試完整覆蓋：
  1. **Offset 參數化連動測試（PlaneGCS 真實求解）**：
     - 建立一個 $40 \times 20$ 的矩形並向外等距 $d = 5\text{ mm}$（生成外圍 $50 \times 30$ 矩形），驗證 `solveSketchWithGCS` 為 `SOLVED` 且 0 衝突；接著將原矩形寬度由 $40$ 改為 $60$ 重新求解，驗證外圍等距矩形寬度自動連動變為 $70\text{ mm}$（誤差 $< 10^{-4}$）！
  2. **`generateRoundedRectangle` 與 `generate3PointArcSlot` 求解與閉合測試**：
     - 驗證圓角矩形與三點圓弧槽口生成後經 PlaneGCS 求解 `SOLVED`、0 衝突，且 `computeSketchDiagnostics` 檢測 `openVertices.length === 0`（完全封閉）。
  3. **DXF 全圖元（含 `SLOT`）匯出與 `DxfReader` 讀回往返測試**：
     - 建立包含 `POINT`、`LINE`、`CIRCLE`、`ARC`、`SLOT` 的草圖，呼叫 `DxfWriter.exportSketch` 再由 `DxfReader.parse` 讀回，驗證 `SLOT` 被正確轉為 2 條直線與 2 段圓弧且端點封閉無遺失。
  4. **`.wcad` 專案檔草圖全圖元與全約束（含 `ARC_LENGTH`、`BLOCK`、`LOCK`、`isActive`）序列化往返測試**：
     - 驗證透過 `WCADWriter` 打包再經 `WCADReader` 解包後，所有草圖圖元與約束欄位 100% 無損一致。

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】

宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**（嚴禁使用 `any` 或 `@ts-ignore`）。
2. `npx vitest run`：包含新增之 `offsetSlotAndIoRoundtrip.test.ts` 在內的所有單元測試 **100% PASS**。
3. `npm.cmd run test:occt`：所有 OCCT WASM 測試 **100% PASS**。
4. `npx vite build`：正式環境打包 **0 errors**。
5. **兩次不過止損機制**：若遇到同一個 PlaneGCS 約束鏈過定義或測試問題連續嘗試修復 2 次仍未解決，必須立即停手並依 `GEMINI.md` 鐵律五回報。
```
