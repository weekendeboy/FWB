/goal 實作 SolidWorks 草圖圓角 (Fillet)、草圖倒角 (Chamfer)、邊線延伸 (Extend)、邊線分割 (Split)、PowerTrim 約束無損遷移與進階幾何繪圖工具集 (三點圓, 圓心起訖弧, 相切弧, 正多邊形)
<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.5, Task 2.6 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務涉及二維幾何求交、圓弧拓撲裁切與幾何約束無損遷移演算法，指定模型為 `3.8 High`。
- **字典檔必讀要求**：必須先讀取 `docs/ARCHITECTURE_MAPPING.md` 第 2.2 節（草圖圖元與約束契約）、第 3.2 節（`planegcs` 求解映射）與 `docs/ISSUES_AND_SOLUTIONS.md`（歷史問題 1.4 Canvas 路徑隔離、2.2/2.3 吸附必綁約束、4.4 向量防翻轉與 5.1/5.3 拓撲連續性）。
- **允許精準點讀**：僅允許精準點讀 FreeCAD 參考目錄以下核心標頭檔區段，嚴禁全庫盲搜：
  1. `FreeCAD-main/src/Mod/Sketcher/App/SketchObject.h` (L440-L525)：核對 `fillet(...)`、`trim(...)`、`extend(...)`、`split(...)` 與約束推導函式 `deriveConstraintsForPieces(...)`。
  2. `FreeCAD-main/src/Mod/Sketcher/App/planegcs/Geo.h` (L160-L220)：核對 `Line` 與 `Arc` 幾何定義。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

本任務嚴格遵守**「基底型別不膨脹」鐵律**，嚴禁在 `types/sketch.ts` 加回 `RECT`、`POLYGON`、`FILLET` 實體；圓角、倒角、多邊形一律拆解為基底 `LINE` 與 `ARC` 圖元：

```ts
// FreeWebCad/src/types/sketch.ts (維持封閉且嚴格的圖元契約)
export type SketchEntityType = 'POINT' | 'LINE' | 'CIRCLE' | 'ARC' | 'SLOT';

export interface Point2D {
  x: number;
  y: number;
}

export interface SketchLineEntity extends BaseSketchEntity {
  type: 'LINE';
  start: Point2D;
  end: Point2D;
}

export interface SketchArcEntity extends BaseSketchEntity {
  type: 'ARC';
  center: Point2D;
  radius: number;
  startAngle: number; // 弧度 (rad，逆時針為正)
  endAngle: number;   // 弧度 (rad；逆時針掃過角保證在 (0, 2π])
}

export interface ConstraintTarget {
  entityId: string;
  subIndex?: number;  // 0: Start, 1: End, 2: Center, -1: Whole body
}
```

```ts
// 圓角與倒角計算傳入介面與回傳契約
export interface FilletResult {
  newArc: SketchArcEntity;
  trimmedLines: SketchLineEntity[];
  newConstraints: SketchConstraint[];
  migratedConstraints: SketchConstraint[];
}

export interface ChamferResult {
  newChamferLine: SketchLineEntity;
  trimmedLines: SketchLineEntity[];
  newConstraints: SketchConstraint[];
  migratedConstraints: SketchConstraint[];
}
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄：

### 1. 草圖圓角與倒角幾何核心引擎
- `[NEW] FreeWebCad/src/viewport/tools/FilletChamferTool.ts`：
  - **草圖圓角 (Sketch Fillet)**：
    - 使用者在視埠中點選兩相鄰線段（或共用交點），輸入圓角半徑 $R$。
    - **切點與圓心求交**：依據兩線方向向量計算內角平分線，以法向距 $R$ 計算圓心 $C$，求出兩線上的切點 $T_1, T_2$。
    - **裁切線段**：將原兩線段縮短至切點，端點更新為 $T_1$ 與 $T_2$。
    - **圓弧成形**：以純幾何純函式計算切點逆時針起訖角，產出標準 `ARC` 圖元。
    - **強制無損約束遷移（依據 FreeCAD `deriveConstraintsForPieces` 原則）**：
      - 原線段的 `HORIZONTAL`、`VERTICAL`、`PARALLEL` 約束 100% 保留在保留段上。
      - 原兩線交點處的 `COINCIDENT` 約束，精準轉移為兩條保留線端點分別與圓弧起訖點的 `COINCIDENT` 約束。
      - 自動為圓弧與兩線建立 `TANGENT` 約束，並加上半徑為 $R$ 的 `DISTANCE`（半徑標註）約束。
      - 絕不粗暴刪除周邊約束，杜絕矩形角隅倒圓角後散架。
  - **草圖倒角 (Sketch Chamfer)**：
    - 支援「等距離 (Equal Distance)」與「角度-距離 (Angle-Distance)」雙模式。
    - 在兩線端點以指定距離 $d_1, d_2$ 切斷，生成斜切 `LINE` 圖元，兩端自動建立 `COINCIDENT`，保留原線段幾何約束。

### 2. 邊線延伸 (Extend) 與邊線分割 (Split) 工具
- `[NEW] FreeWebCad/src/viewport/tools/ExtendSplitTool.ts`：
  - **延伸邊線 (Extend Entities)**：
    - 點選線段或圓弧靠近端點處，沿切線方向向外發射射線，計算與草圖其餘圖元的最近交點。
    - 若存在有效邊界交點，將該端點座標延伸至交點位置，並自動添加 `COINCIDENT` 或 `POINT_ON_CURVE` 約束。
  - **分割邊線 (Split Entities)**：
    - 點選線段或圓弧上任意點，將該圖元精確一分為二（兩條同向 `LINE` 或兩段同心 `ARC`）。
    - 在分割點處自動建立兩子圖元的 `COINCIDENT` 約束，原線段之本體約束（水平/垂直等）自動複製給兩子圖元。

### 3. PowerTrimTool 修剪約束無損遷移升級
- `[EDIT] FreeWebCad/src/viewport/tools/PowerTrimTool.ts`：
  - 徹底重構 `executePowerTrim` 裁切處理邏輯。
  - **廢除粗暴全刪**：移除原先的 `delete nextConstraints[cId]`。
  - **子段約束繼承**：當線段被劃過裁切時，將原線段的本體約束複製給所有存活的子段；若被刪除段無端點約束，僅清除掛在被刪除段端點上的約束，保留其他圖元間的重合關聯。

### 4. 進階繪圖圖元補齊 (三點圓、圓心弧、相切弧、正多邊形、三點矩形)
- `[EDIT] FreeWebCad/src/viewport/SketchOverlay.tsx`：
  - **三點圓 (3-Point Circle)**：3 步點選，以三點求外接圓圓心與半徑，落點自動捕捉並附加約束。
  - **圓心起訖弧 (Centerpoint Arc)**：點 1 圓心 ➔ 點 2 起點與半徑 ➔ 點 3 逆時針終點，以 `ARC` 產出。
  - **相切弧 (Tangent Arc)**：游標懸浮於既有線段/弧線端點時啟動相切推論，沿切線方向拉出光滑過渡圓弧，自動綁定 `COINCIDENT` 與 `TANGENT` 約束。
  - **正多邊形 (Regular Polygon)**：點 1 中心 ➔ 點 2 外接/內切半徑，依邊數 $N$ 生成 $N$ 條 `LINE`，頂點自動首尾重合並加上外接虛擬圓半徑約束。
  - **三點矩形 (3-Point Rect)**：點 1、點 2 定基準邊，點 3 定高度，可繪製傾斜矩形，自動附加平行與正交約束。
- `[NEW] FreeWebCad/src/ui/LeftPanel/FilletPropertyPanel.tsx`：
  - SolidWorks 經典圓角/倒角面板：數值輸入框（支援半徑）、保留角隅約束核取方塊、頂部綠勾 `✓`（`Enter`）確認與紅叉 `✗`（`Esc`）取消。
- `[NEW] FreeWebCad/src/ui/LeftPanel/PolygonPropertyPanel.tsx`：
  - 正多邊形面板：邊數輸入框（3～32）、內切圓（Inscribed）/ 外接圓（Circumscribed）切換卡片。
- `[EDIT] FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx`：
  - 擴充 Ribbon 按鈕：圓角/倒角下拉選單、圓弧多模式（三點弧/圓心弧/相切弧）、圓形多模式（圓心圓/三點圓）、正多邊形。
- `[EDIT] FreeWebCad/src/ui/LeftPanel/LeftDockPanel.tsx`：
  - 路由 `FILLET`、`CHAMFER`、`POLYGON` 工具之 PropertyManager 面板。
- `[EDIT] FreeWebCad/src/store/useSketchStore.ts`：
  - 擴充 `SketchActiveTool` 包含 `'FILLET' | 'CHAMFER' | 'EXTEND' | 'SPLIT' | 'POLYGON'`。
  - 註冊對應模式設定狀態與重置清理邏輯。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. **約束無損遷移驗證**：建立一個帶有水平與垂直約束的 $100\times 100$ mm 矩形，在 4 個角隅執行半徑 10mm 草圖圓角：
   - 驗證原 4 邊的水平與垂直約束維持有效。
   - 驗證圓角圓弧與邊線切點端點距離 $< 10^{-6}$ mm。
   - 驗證整張草圖傳入 `makeWireFace.ts` 能 100% 成功生成帶 4 圓角的封閉 `TopoDS_Face`。
2. **防假吸附驗證**：繪製相切弧與正多邊形吸附於原點或端點時，確認生成的圖元帶有 `COINCIDENT` 約束，拖曳端點不會散開。
3. **Canvas 繪圖隔離驗證**：確認所有新工具繪圖時調用 `ctx.save() / ctx.beginPath() / ctx.restore()`，無封閉三角形偽影。
4. **進入前端目錄執行自動化測試**：
   ```powershell
   cd FreeWebCad
   pnpm exec tsc --noEmit
   pnpm exec vitest run src/viewport/__tests__/filletChamfer.test.ts
   pnpm exec vitest run src/viewport/__tests__/drawingTools.test.ts
   pnpm exec vite build
   ```
5. 確認 0 Errors、0 Warnings，無殘留 `any`，記憶體無洩漏。
6. **止損機制**：若遇圓角相切求交退化或約束遷移後 PlaneGCS 求解發散，連續 2 次未排除立即停手報告。
