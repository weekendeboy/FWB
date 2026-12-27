# FreeWebCad Playwright 端對端自動化測試計畫 (E2E Test Plan)
# File: docs/PLAYWRIGHT_E2E_TEST_PLAN.md

> **最高測試規範**（2026-12-27 更新，現況已擴充至 **63 支 `.spec.ts` / 35,476 LOC**）：
> 1. **100% 無頭背景執行（Headless by Default）**：所有 Playwright 測試預設以 `headless: true` 執行（Task 3.68 起支援實體 GPU WebGL 硬體加速，於無 GPU 環境則退回 SwiftShader `--use-gl=angle --use-angle=swiftshader`），**絕不彈出視窗搶奪使用者實體滑鼠與鍵盤焦點**。
> 2. **真實雙 WASM Worker 端對端驗證**：測試於真實瀏覽器環境載入 Vite 應用、WebGL 3D 視埠、2D 草圖疊加 Canvas 以及背景 `Sketch Worker (@salusoft89/planegcs)` 與 `CAD Worker (occt-7.6.2-2947da0)`，驗證從 UI 點擊 → Canvas 繪圖 → Web Worker 約束求解 → DOM 狀態列與屬性面板更新的完整閉環。

---

## 一、測試環境與配置架構

- **設定檔位置**：[`FreeWebCad/playwright.config.ts`](file:///d:/AI%20test/FWC/FreeWebCad/playwright.config.ts)
- **測試目錄**：`FreeWebCad/e2e/`
- **開發伺服器啟動**：自動透過 `webServer` 啟動 `npm run dev`（Port `3000`，Timeout `120,000 ms`，支援 `reuseExistingServer`）。
- **執行指令**：
  ```powershell
  cd FreeWebCad
  npm.cmd run test:e2e
  ```

---

## 二、Phase 1 & Phase 2 端對端測試套件矩陣 (E2E Test Matrix)

整體 Playwright E2E 測試分為 **4 個測試規格檔（Spec Files）**，涵蓋 SolidWorks 五大視窗分區、草圖全生命週期、繪圖與屬性面板切換、幾何變換與求解診斷：

```mermaid
flowchart TD
    subgraph E2ESuite["FreeWebCad Playwright E2E 測試體系 (e2e/)"]
        S1["1. smoke.spec.ts<br/>核心視窗殼層與 WebGL 視埠啟動"]
        S2["2. sketch-lifecycle-and-statusbar.spec.ts<br/>基準面選取、進入/退出草圖、StatusBar 開關與持久化、階梯式 Esc"]
        S3["3. sketch-drawing-and-panels.spec.ts<br/>繪圖工具切換、PropertyManager 雙模面板、Canvas 實繪與 DOF 狀態連動"]
        S4["4. sketch-relations-and-transform.spec.ts<br/>幾何關係面板、約束分類過濾、Move/Rotate/Scale 變換面板与快捷鍵 (Ctrl+A/Z/Y)"]
    end

    S1 --> S2 --> S3 --> S4
```

### 1. [`e2e/smoke.spec.ts`](file:///d:/AI%20test/FWC/FreeWebCad/e2e/smoke.spec.ts) — 基礎殼層與 3D WebGL 視埠冒煙測試
- **S1.1**：驗證網頁標題（`FreeWebCad`）與 React `#root` 根節點掛載。
- **S1.2**：驗證 Three.js WebGL `<canvas>` 成功渲染且尺寸大於 `100x100 px`。
- **S1.3**：驗證 SolidWorks `CommandManager` 頂部分頁（特徵、草圖、組裝件、評估）正常切換。
- **S1.4**：驗證底部 `StatusBar` 顯示 `MMGS` 單位與 `建模就緒` 初始狀態。

### 2. [`e2e/sketch-lifecycle-and-statusbar.spec.ts`](file:///d:/AI%20test/FWC/FreeWebCad/e2e/sketch-lifecycle-and-statusbar.spec.ts) — 草圖生命週期、狀態列開關與階梯式 `Esc`
- **S2.1 基準面選取與進入草圖閉環**：
  - 於左側 `FeatureManagerTree` 點擊 `前基準面 (Front Plane)` ➔ 切換至「草圖 (Sketch)」頁籤並點擊「草圖繪製」。
  - 驗證進入草圖模式：按鈕變為「結束草圖」、右上角 `Confirmation Corner`（儲存並結束草圖 ✓ / 放棄草圖變更 ✗）浮現、底部狀態列切換為 `完全定義 (Fully Defined | 0/0 完全約束)`。
- **S2.2 狀態列草圖輔助開關與 `localStorage` 持久化（`E1, E2, E8`）**：
  - 驗證草圖模式下底部 `StatusBar` 出現 `Grid`、`Grid Snap`、`Snap`、`Auto-Constrain` 四顆切換按鈕。
  - 點擊切換 `Grid Snap` 與 `Auto-Constrain`，驗證按鈕啟用樣式與 `localStorage.getItem('freewebcad_sketch_prefs_v1')` 同步更新。
- **S2.3 階梯式 `Esc` 狀態機（4 階段安全降級）**：
  - 啟用「直線」工具後按 `Esc` ➔ 驗證僅退出「直線」工具回到 `SELECT` 模式，**不會強制退出草圖**（右上角 Confirmation Corner 與結束草圖按鈕依然存在）。
- **S2.4 確認與取消草圖（Confirmation Corner）**：
  - 點擊右上角綠勾 `✓`（或「結束草圖」），驗證安全返回 3D 建模就緒狀態，且左側特徵樹新增草圖節點。

### 3. [`e2e/sketch-drawing-and-panels.spec.ts`](file:///d:/AI%20test/FWC/FreeWebCad/e2e/sketch-drawing-and-panels.spec.ts) — 繪圖工具、雙模 PropertyManager 面板與 Canvas 實繪求解
- **S3.1 矩形模式切換與圓角矩形設定（`A6, A7`）**：
  - 進入草圖後點擊「邊角矩形」，驗證左側面板自動切換為 `RectanglePropertyPanel`（含 4 種矩形模式卡片與角隅圓角半徑輸入框）。
- **S3.2 槽口 4 模式屬性面板（`A9`）**：
  - 點擊「直槽口」工具，驗證左側面板自動切換為 `SlotPropertyPanel`，包含「直槽口」、「中心點直槽口」、「圓弧槽口」、「三點圓弧槽口」4 張圖解切換卡片。
- **S3.3 正多邊形、圓角與倒角屬性面板（`A8, B4, B5`）**：
  - 點擊「正多邊形」與「草圖圓角 / 草圖倒角」，驗證對應 `PolygonPropertyPanel`（邊數設定、內切/外接圓）與 `FilletPropertyPanel`（含 `ANGLE_DISTANCE` 距離-角度模式）正確渲染。
- **S3.4 2D Canvas 實繪直線與矩形並觸發 PlaneGCS WASM 即時求解（`A2, A6, D2`）**：
  - 選擇「邊角矩形」工具，在 2D 草圖覆蓋層 Canvas 上點擊兩對角座標 `(450, 300)` 與 `(650, 450)`。
  - 驗證 PlaneGCS Worker 完成求解，底部狀態列即時更新為 `欠定義 (DOF: ... | 0/4 完全約束)`，且點擊該欠定義按鈕可一鍵選取所有欠定義藍色圖元（顯示 `已選取 4 個欠定義圖元`）。

### 4. [`e2e/sketch-relations-and-transform.spec.ts`](file:///d:/AI%20test/FWC/FreeWebCad/e2e/sketch-relations-and-transform.spec.ts) — 幾何關係診斷面板、Move/Rotate/Scale 變換與快捷鍵
- **S4.1 幾何關係面板、分類過濾器與一鍵清空（`C9, D1, B17`）**：
  - 進入草圖並繪製矩形後，開啟「顯示/管理關係 (Relations)」面板（`SketchRelationsPanel`）。
  - 驗證現有幾何關係清單顯示矩形自動生成的 `COINCIDENT`、`HORIZONTAL`、`VERTICAL` 約束，並測試切換 `全部` / `幾何` / `尺寸` / `停用` 分類標籤。
  - 測試單一約束之「啟用/停用」切換按鈕與「清除全部約束」/「清空草圖幾何」及 `Ctrl+Z` 復原。
- **S4.2 移動／旋轉／縮放變形面板與算式輸入（`B10, B11, B12, B15`）**：
  - 繪製圖元後按 `Ctrl+A` 全選圖元，開啟「移動圖元」面板（`TransformPropertyPanel`）。
  - 驗證面板可切換「平移 (Move)」、「旋轉 (Rotate)」、「縮放 (Scale)」三種模式，支援輸入算式（如 `10+15`）並勾選「複製圖元 (Copy)」執行變換。
- **S4.3 等距（Offset）、鏡射（Mirror）與陣列（Pattern）面板切換驗證（`B7, B8, B9, B13`）**：
  - 驗證點擊「等距圖元」、「鏡射圖元」、「線性草圖陣列」時，對應之 `OffsetPropertyPanel`、`MirrorPropertyPanel`、`PatternPropertyPanel`（含方向 1 與方向 2 `Rows × Columns` 設定）正常開啟與運作。

---

## 三、Phase 3 ～ Post-Gate 3.K 既有 E2E 套件擴充總覽（`e2e/` 共 63 支 `.spec.ts`）

| 類別 | 代表 Spec 檔案（位於 `FreeWebCad/e2e/`） | 核心驗收目標 |
| :--- | :--- | :--- |
| **Phase 2 審計與強化** | `audit-group-a..i*.spec.ts`、`ex02*.spec.ts`、`wave2-extrapolation-group1..6.spec.ts`、`wave3-gate2f-hardening.spec.ts`、`gate2GPhase3Readiness.spec.ts` | 草圖生命週期、繪圖、編輯、約束、尺寸、診斷、DXF/SVG 交換與 Phase 3 前置。 |
| **Phase 3 閘門 (Gate 3.A～3.L)** | `phase3-audit-1..5*.spec.ts`、`manual-issues-regression-gate3c/d.spec.ts`、`audit-issues-regression-gate3e.spec.ts`、`conics-bspline-gate3f.spec.ts`、`advanced-partdesign-gate3g.spec.ts`、`advanced-surface-varfillet-helix-gate3h.spec.ts`、`advanced-split-draft-text-wrap-gate3i.spec.ts`、`occt-resilience-gate3j.spec.ts`、`p0-advanced-modeling-gate3k.spec.ts`、`contour-resolver-and-perf-gate3l.spec.ts` | DAG、Pad/Pocket、Revolve、Fillet/Chamfer/Shell、TNP、圓錐/B-Spline、曲面/螺旋/文字/包覆、STEP 修復、P0 多實體與縮進圓角、P1/P3 輪廓與效能引擎。 |
| **丙級立體製圖考題全 UI** | `exam-301-1` / `301-2` / `301-3`、`exam-302-1` / `302-2`、`exam-303-1` / `303-2` / `303-3`、`exam-304-1` / `304-3-3`、`exam-308-1` / `308-2` / `308-3` | 13 支考題全 UI 端到端建模與 `.stp` 體積／面數真值雙重閘門。 |
| **Sprint 2–6A & Headless** | `shellSandboxDocumentRecovery.spec.ts`、`tnpReselectAndReopen.spec.ts`、`stlManufacturingExport.spec.ts`、`headlessBridge.spec.ts`、`extrude-up-to-surface-offset.spec.ts` | Shell 隔離沙盒恢復、TNP 模糊重選、水密製造 Binary STL、Headless `window.fwcHeadless` 與 Debug Drawer。 |

## 四、Phase 4（組合圖 / Assembly）規劃中之 E2E 測試目標

- `Task 4.1`：插入多組件實例、`BufferGeometry` 單一份共享驗證、`(f)` 固定與 `(-)` 浮動切換。
- `Task 4.2`：SmartMate 預判、MatePopupToolbar、6-DOF `COINCIDENT` / `CONCENTRIC` / `DISTANCE` 自由度鎖定與連動拖曳。
- `Task 4.3`：AABB + `BRepAlgoAPI_Common` 干涉體積驗證（例：重疊 200 mm³ 紅網格高亮）與動態剖面檢視開關。
- `Task 4.4`：`S` 快捷輪盤、`Space` 視向方塊、`D` 瞬移確認角落、OPFS 自動備份崩潰還原與全系統回歸。
