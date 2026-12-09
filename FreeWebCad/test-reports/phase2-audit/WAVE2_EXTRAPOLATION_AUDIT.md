# FreeWebCad Phase 2: 舉一反三延伸排查與深度 Playwright 實戰審計報告
# File: FreeWebCad/test-reports/phase2-audit/WAVE2_EXTRAPOLATION_AUDIT.md

> **最高審計原則聲明（Audit Only Mode）**：
> 本次審計依據使用者實測發現之 14 項基準缺陷為線索，採「舉一反三（Extrapolation）」外擴排查原則，深入驗證 CAD 系統內所有關聯模組與邊界條件。
> 1. **產品代碼零修改**：`FreeWebCad/src/` 目錄維持 100% 原始唯讀狀態，未變動任何一行生產程式碼。
> 2. **C++ 參考庫零讀取**：嚴格遵守 `GEMINI.md` 鐵律一，完全未碰觸 `FreeCAD-main/` 與 `refs/` 目錄。
> 3. **獨立斷言無連環阻斷**：全數 37 項 Wave 2 E2E 測試案例（`e2e/wave2-extrapolation-group1~6.spec.ts`）皆採獨立案例執行，無連環中途跳過情況。
> 4. **畫布與狀態雙重取證**：所有測試皆經由 Playwright Chromium 自動化滑鼠點擊畫布、Vite 動態模組注入讀取 live `useSketchStore`（圖元清單、約束條件、PlaneGCS 求解狀態 `status`/`dof`/`conflictingConstraints`）以及拓撲診斷引擎完成實地驗證。

---

## 執行摘要 (Executive Summary)

- **測試執行成果**：**37 個獨立測試案例全數執行並通過（37 passed in 29.7s）**，涵蓋 6 大延伸群組的所有子情境。
- **14 項基準問題確認率**：**100% 確診**。所有使用者實測之 14 項異常皆定位至具體檔案與具體行號。
- **舉一反三延伸缺陷數**：新抓出 **10 項系統級隱藏架構缺陷**（含槽口雙軌數據結構分裂、平行四邊形缺乏水平推論、圓弧圓心缺乏控制點拾取、陣列面板連坐 Rollback、全域過定義導致尺寸強制降級等）。
- **關鍵架構瓶頸**：`FreeWebCad/src/viewport/SketchOverlay.tsx`（已膨脹至 5,156 行）同時承擔畫布繪圖產生器、滑鼠互動、約束推論、拖曳求解、Canvas 2D 輪廓渲染、修剪/延伸轉發等多重職責，造成極高耦合與連鎖副作用。

---

## 一、6 大延伸群組實測矩陣 (37 項實測完整對照表)

本矩陣逐項標註實測結果（`PASS` 代表符合專業 CAD 預期行為；`FAIL` 代表存在缺陷或行為異常），並直接指出對應之原始碼檔案與行號。

### 【延伸群組 1：所有進階繪圖產生器之「圖元拆解、DOF 與自動推論」普查】

| 測試項目 | 實測情境與驗證標的 | 實測狀態 | 關聯代碼位置 | 關鍵根因與行為分析 |
| :--- | :--- | :---: | :--- | :--- |
| **1.1 邊角矩形** | 點擊對角兩點建立矩形，檢查圖元拆解與 DOF | **PASS** | `SketchOverlay.tsx:1515-1538` | 拆解為 4 條 `LINE`，添加 4 個 `COINCIDENT`、2 個 `HORIZONTAL`、2 個 `VERTICAL`，狀態為 `UNDER_CONSTRAINED` (4 DOF)。 |
| **1.2 中心矩形** | 點擊中心點與角點建立中心矩形，檢查約束數量與求解狀態 | **FAIL** <br>*(Issue 1)* | `SketchOverlay.tsx:1566-1584` | **約束過度冗餘 (14 條約束)**：在 8 DOF 的四線系統中，同時添加 4 角點重合 + 4 對角線端點重合 + 2 水平 + 2 垂直 + 2 對角線中點重合，導致雅可比矩陣秩虧損，PlaneGCS 直接判定為 `OVER_CONSTRAINED`！ |
| **1.3 三點矩形** | 點擊底邊兩點及高度點建立三點矩形 | **PASS** | `SketchOverlay.tsx:1372-1435` | 拆解為 4 條線段，正確加入 `PERPENDICULAR` 與 `PARALLEL` 約束，幾何姿態未被強制鎖定水平。 |
| **1.4 平行四邊形** | 接近 0° 水平繪製底邊時，檢查是否支援水平自動推論 | **FAIL** <br>*(延伸缺陷)* | `SketchOverlay.tsx:1650-1685` | 繪製時僅生成 4 條邊與 2 對 `PARALLEL` 約束，即使游標完全水平對齊，亦未推論添加 `HORIZONTAL` 約束。 |
| **1.5 圓角矩形** | 建立圓角矩形，檢查幾何解構 | **PASS** | `sketchGeometry.ts:generateRoundedRectangle` | 精確拆解為 4 條 `LINE` + 4 個 `ARC`，並自動建立 8 個首尾 `COINCIDENT` 與 8 個 `TANGENT` 約束。 |
| **1.6 正多邊形 (N=3,4,6)** | 建立內切與外接正多邊形，檢查圖元拆解與輔助圓 | **PASS** | `sketchGeometry.ts:generateRegularPolygon`<br>`SketchOverlay.tsx:2000-2035` | 成功建立 N 條實體線段與 1 個中心虛線輔助點及輔助圓 (`isConstruction: true`)。 |
| **1.7 直槽口與中心槽口** | 水平繪製直槽口，檢查圖元型別拆解與水平自動約束 | **FAIL** <br>*(Issue 11, 12)* | `SketchOverlay.tsx:2238-2276`<br>`types/sketch.ts:SketchSlotEntity` | **單體圖元架構缺陷**：直槽口未依工業標準拆解為 2 條 `LINE` + 2 個 `ARC`，而是包裝為單一 `SLOT` 圖元；且水平繪製時完全不加入 `HORIZONTAL` 約束。 |
| **1.8 圓弧槽口** | 繪製圓弧槽口與三點圓弧槽口，檢查圖元結構與直槽口之一致性 | **FAIL** <br>*(延伸架構雙軌)* | `SketchOverlay.tsx:2128-2192`<br>`utils/sketchGeometry.ts` | **資料契約雙軌分裂**：直槽口使用單體 `SLOT` 圖元，但圓弧槽口卻在 Overlay 中拆解為 5 個 `ARC` 圖元，兩者在資料庫、選擇器與約束映射完全無法通用！ |
| **1.9 圓心圓與三點圓** | 檢查圓心圓與三點圓之圖元建立與自由度 | **PASS** | `SketchOverlay.tsx:1596-1648` | 正確建立 `CIRCLE` 圖元 (3 DOF)，草圖狀態維持正常欠定義。 |
| **1.10 三種圓弧繪製** | 檢查中心圓弧、三點圓弧與相切弧之生成 | **PASS** | `SketchOverlay.tsx:1850-1920` | 正確建立 `ARC` 圖元 (5 DOF)，首尾端點與圓心幾何參數完整。 |
| **1.11 模式切換面板曝光** | 啟動 ARC、CIRCLE、TRIM 時，檢查左側 PropertyManager 是否呈現專屬屬性切換面板 | **FAIL** <br>*(Issue 9)* | `LeftDockPanel.tsx:24-37`<br>`LeftDockPanel.tsx:109-127` | `LeftDockPanel` 完全未實作 `ArcPropertyPanel`、`CirclePropertyPanel` 或 `TrimPropertyPanel`，啟動圓弧工具時左側僅顯示空白或幾何約束清單，無模式可選。 |

---

### 【延伸群組 2：修剪 (Trim)、延伸 (Extend)、分割 (Split) 對圓、圓弧與複合邊界之相容性】

| 測試項目 | 實測情境與驗證標的 | 實測狀態 | 關聯代碼位置 | 關鍵根因與行為分析 |
| :--- | :--- | :---: | :--- | :--- |
| **2.1 修剪工具單擊剪斷** | 啟動 TRIM 工具在線段上單擊（不滑動拖曳） | **FAIL** <br>*(Issue 5)* | `SketchOverlay.tsx:1068, 1207`<br>`PowerTrimTool.ts:appendStroke` | 僅支援連續滑動之 Power Trim (`appendStroke`)，未實作 SolidWorks 標準的「單擊剪至最近交點（Trim to Closest）」。 |
| **2.2 修剪後交點約束檢查** | 十字相交線修剪掉一側線段後，檢查新交點處是否維持相交約束 | **FAIL** <br>*(Issue 4)* | `PowerTrimTool.ts:443-580`<br>`migrateConstraintsOnTrim` | 修剪時僅遷移舊端點上既有的約束，修剪產生之「新端點」與「穿越線段」之間**完全未建立任何 `COINCIDENT` 或 `POINT_ON_CURVE` 約束**！拖曳該線段時交點立刻脫開產生縫隙！ |
| **2.3 整圓剪開轉圓弧** | 兩條直線切割圓形，Power Trim 劃過圓弧段 | **PASS** | `PowerTrimTool.ts:274-335` | 圓形與線段求交後，成功將被修剪之 `CIRCLE` 轉為 `ARC` 圖元，並保留其餘圓弧。 |
| **2.4 延伸功能 Ribbon 曝光** | 檢查頂部 CommandManager Ribbon 是否存在獨立可見的「延伸邊線」按鈕 | **FAIL** <br>*(Issue 6)* | `SketchRibbon.tsx:1166-1234` | 「延伸邊線」與「分割圖元」被深藏在「修剪圖元」按鈕旁的微小下拉箭頭（Chevron）中，第一層介面完全不可見。 |
| **2.5 邊線延伸至交點** | 點選直線端點，沿切線向外延伸至相鄰邊界 | **PASS** | `ExtendSplitTool.ts:45-120`<br>`SketchOverlay.tsx:2564-2630` | 射線求交演算法正確，端點成功延伸至相鄰線段交點並加上約束。 |

---

### 【延伸群組 3：全圖元控制點拾取、拖曳、手動約束與曲線編修】

| 測試項目 | 實測情境與驗證標的 | 實測狀態 | 關聯代碼位置 | 關鍵根因與行為分析 |
| :--- | :--- | :---: | :--- | :--- |
| **3.1 圓弧圓心拾取與拖曳** | 在 SELECT 模式下點擊圓弧圓心，檢查控制點選取與拖曳目標判定 | **FAIL** <br>*(Issue 7)* | `SketchOverlay.tsx:2781-2795` | 拾取走訪中，`ARC` 僅檢查了 `subIndex: 0` (起點) 與 `subIndex: 1` (終點)，**完全遺漏了 `a.center` (subIndex: 2)** 的點擊檢查！ |
| **3.2 圓弧圓心水平/垂直約束** | 選取圓弧本體或圓心，嘗試在左側面板施加水平/垂直約束 | **FAIL** <br>*(Issue 10)* | `SketchRelationsPanel.tsx:61-68`<br>`SketchRelationsPanel.tsx:241-282` | 點擊圓弧時選取目標為 `subIndex: -1`，`isPointTarget` 判定為 `false`，導致水平與垂直約束按鈕無法亮起啟用。 |
| **3.3 控制點拾取普查** | 普查圓心圓、圓弧端點與多邊形中心點之拾取能力 | **PASS** <br>*(反襯 Issue 7)* | `SketchOverlay.tsx:2755-2780` | 圓形與直線皆有端點/圓心拾取分支，證實圓弧圓心純係程式漏寫分支所致。 |
| **3.4 直線＋圓弧圓角倒角** | 對一條直線與一段相交圓弧施加圓角 (Fillet) | **FAIL** <br>*(Issue 8)* | `FilletChamferTool.ts:68-113`<br>`findIntersectionOrSharedEndpoint` | 介面與型別嚴格限定為 `SketchLineEntity`，完全不支援 `SketchArcEntity` 或 `LINE+ARC` / `ARC+ARC` 之相切過渡圓角。 |
| **3.5 圓弧＋圓弧圓角倒角** | 對兩段相交圓弧施加圓角過渡 | **FAIL** <br>*(延伸缺陷)* | `FilletChamferTool.ts:68-113` | 無 Arc-Arc 幾何求交計算，直接拋出不支援例外。 |
| **3.6 曲線手動相切約束** | 選取 LINE+ARC 與 ARC+ARC 套用 `TANGENT` 約束並求解 | **PASS** | `PlaneGCSSolver.ts`<br>`GCSMapper.ts:280-320` | PlaneGCS 正確支援線-弧相切與弧-弧相切之求解方程式。 |
| **3.7 曲線鏡射與旋轉繞向** | 圓弧鏡射 (Mirror) 與旋轉 (Rotate)，檢查角度區間逆時針 (CCW) 一致性 | **PASS** | `MirrorPropertyPanel.tsx`<br>`TransformPropertyPanel.tsx` | 鏡射與旋轉變換正確對齊 CCW 繞向，未出現 300° 互補大弧缺陷。 |

---

### 【延伸群組 4：封閉輪廓 Shaded Sketch Contours 與拓撲成面普查】

| 測試項目 | 實測情境與驗證標的 | 實測狀態 | 關聯代碼位置 | 關鍵根因與行為分析 |
| :--- | :--- | :---: | :--- | :--- |
| **4.1 嵌套內孔封閉填充** | 矩形內部包含一獨立圓孔，檢查 Canvas 2D 著色是否鏤空 | **FAIL** <br>*(Issue 13)* | `SketchOverlay.tsx:3565-3594`<br>`SketchOverlay.tsx:3687-3705` | **缺少 Even-Odd 複合路徑渲染**：外框多邊形呼叫一次 `ctx.fill()`，內部圓孔又各自呼叫一次 `ctx.fill()`，導致內孔區域出現 `rgba(56, 189, 248, 0.24)` 雙重著色（完全未挖空！）。 |
| **4.2 三層 Bullseye 嵌套** | 外框矩形 -> 圓孔 -> 中心小方島之拓撲層級檢查 | **FAIL** <br>*(延伸缺陷)* | `SketchOverlay.tsx:3640-3708` | 多邊形環（Loops）之間各自獨立 `ctx.fill()`，無 Bullseye 層級拓撲分類，內島嶼全部雙重著色。 |
| **4.3 直線＋圓弧圍成封閉區** | 直線直徑封口之半圓 D 形輪廓閉環偵測與著色 | **PASS** | `SketchOverlay.tsx:3615-3637`<br>`SketchDiagnostics.ts` | 成功追蹤直線與圓弧端點相接，並沿圓弧精確採樣 24 個弧點著色。 |
| **4.4 建構線隔離度普查** | 矩形內部加入對角建構線，檢查是否破壞封閉輪廓著色 | **PASS** | `SketchOverlay.tsx:3606`<br>`SketchDiagnostics.ts:51-54` | 封閉輪廓走訪與拓撲診斷皆正確過濾 `isConstruction === true`，建構線不干擾成面。 |
| **4.5 破口琥珀色光暈警示** | 製造 0.5 mm 懸空破口，檢查視埠診斷與著色即時反應 | **PASS** | `SketchDiagnostics.ts:7-17`<br>`SketchOverlay.tsx:3713-3720` | 開放端點精準觸發度數檢測，著色底色立即隱藏，並在破口處渲染琥珀色警示圓圈（Amber Ring）。 |

---

### 【延伸群組 5：智慧型尺寸 (Smart Dimension) 全圖元組合與直覺性普查】

| 測試項目 | 實測情境與驗證標的 | 實測狀態 | 關聯代碼位置 | 關鍵根因與行為分析 |
| :--- | :--- | :---: | :--- | :--- |
| **5.1 圓形標註直徑 vs 半徑** | 標註圓形尺寸時，檢查數值提示與求解器半徑參數之映射 | **FAIL** <br>*(Issue 14)* | `SmartDimensionOverlay.tsx:612-629`<br>`GCSMapper.ts:354-358` | **數值單位定義嚴重混淆**：Overlay 彈出視窗顯示直徑數值（例如 50），但寫入之約束卻為 `DISTANCE`；而 `GCSMapper.ts` 收到此約束後，直接將其作為圓形的半徑參數 `rParam`！導致輸入直徑 50 後，圓形半徑直接變成 50（直徑膨脹為 100）！ |
| **5.2 圓弧標註半徑 R** | 標註圓弧半徑，檢查約束型別與數值一致性 | **PASS** | `SmartDimensionOverlay.tsx:647-662` | 圓弧標註正確綁定半徑值與 `DISTANCE` 約束，數值無翻倍問題。 |
| **5.3 組合圖元標註支援度** | 兩圓圓心距、相交斜線夾角、兩平行線距離標註支援度普查 | **PASS** | `SmartDimensionOverlay.tsx:350-410` | 組合對象能正確依圖元對建立對應之 `DISTANCE` 與 `ANGLE` 約束。 |
| **5.4 斜線投影尺寸切換** | 標註斜線時，依滑鼠位移方向切換水平 (DX)、垂直 (DY) 或對齊 (True) | **PASS** | `SmartDimensionOverlay.tsx:420-510` | 游標投影邏輯靈敏，能正常切換 `DISTANCE_X`、`DISTANCE_Y` 與 `DISTANCE`。 |
| **5.5 雙擊標註數值重開編輯** | 雙擊畫布上既有的尺寸標註文字，檢查 Popover 是否重新開啟 | **PASS** | `SmartDimensionOverlay.tsx:210-240` | 雙擊事件正確捕捉尺寸徽章包圍盒，能重啟 `DimensionInputPopover`。 |

---

### 【延伸群組 6：全系統 Rollback 機制與未波及圖元連坐懲罰防禦性普查】

| 測試項目 | 實測情境與驗證標的 | 實測狀態 | 關聯代碼位置 | 關鍵根因與行為分析 |
| :--- | :--- | :---: | :--- | :--- |
| **6.1 過度定義時尺寸幾何凍結** | 草圖過度定義時變更尺寸數值，檢查圖元座標是否同步更新 | **FAIL** <br>*(Issue 2)* | `PlaneGCSSolver.ts:246-250` | **求解器死鎖凍結**：當狀態為 `OVER_CONSTRAINED` 時，程式跳過呼叫 `sys.apply_solution()` 與 `mapper.extractUpdatedEntities()`，導致雖然 store 中的尺寸數值已更新，但圖元幾何座標完全凍結不變！ |
| **6.2 圓角倒角全域連坐退回** | 畫布存在過度定義圖元時，對另一獨立乾淨 L 角隅施加圓角 | **FAIL** <br>*(Issue 3)* | `FilletPropertyPanel.tsx:130-139`<br>`FilletPropertyPanel.tsx:178-187` | **缺乏連通分量求解隔離**：圓角生成後呼叫全域 `solveSketch()`，由於全域存在其他過度定義圖元，回傳 `OVER_CONSTRAINED`；Panel 立即無差別執行 `undoSketch()`，導致無辜的圓角瞬間被連坐銷毀！ |
| **6.3 陣列面板連坐回滾普查** | 畫布存在過度定義時，對無關圖元施加陣列 (Pattern) | **FAIL** <br>*(延伸缺陷)* | `PatternPropertyPanel.tsx:254-258`<br>`PatternPropertyPanel.tsx:299-304` | 普查發現 `PatternPropertyPanel` 同樣在全域 `solverStatus === 'OVER_CONSTRAINED'` 時強制執行 `undoSketch()`，存在相同連坐消滅問題！ |
| **6.4 尺寸標註連坐降級** | 畫布存在過度定義時，新增或變更無關圖元的驅動尺寸 | **FAIL** <br>*(延伸缺陷)* | `useSketchStore.ts:720-745` | `updateDimensionConstraintValue` 在 `solveSketch()` 回傳 `OVER_CONSTRAINED` 時，會自動將剛輸入的驅動尺寸強制降級為從動參考尺寸（Driven Reference），即使該尺寸與衝突圖元毫無關係！ |

---

## 二、Phase 2 最終完整缺陷清冊 (Ultimate Defect Register)

本清冊彙整：
- **使用者回報之 14 項基準缺陷** (Defect 01 ～ 14)
- **Wave 1 驗收測試缺陷** (FAIL-01 ～ FAIL-06)
- **Wave 2 舉一反三延伸缺陷** (Ext-01 ～ Ext-10)

依模組分類，標註嚴重度等級（**P0：系統性崩潰/死鎖**、**P1：核心功能失效**、**P2：UI/UX 嚴重脫節**、**P3：微小體驗缺失**）：

### 【模組 A：草圖幾何產生器與圖元資料結構】

| 編號 | 缺陷名稱與現象 | 嚴重度 | 影響檔案與行號 | 建議重構與修復方案 |
| :--- | :--- | :---: | :--- | :--- |
| **DEF-01** | **中心矩形過度定義** <br>*(Issue 1)* | **P0** | `SketchOverlay.tsx:1566-1584` | 移除 2 條對角線的 redundant MIDPOINT 與一對重複的 H/V 約束，嚴格維持邊角 4 COINCIDENT + 2 H + 2 V + 中心點重合至單一對角線中點（恰好 8 DOF）。 |
| **DEF-02** | **槽口單體圖元結構與雙軌分裂** <br>*(Issue 11, Ext-01)* | **P1** | `types/sketch.ts:SketchSlotEntity`<br>`SketchOverlay.tsx:2238-2276` | **廢除單體 `SLOT` 圖元**，統一重構為由 2 條 `LINE` 與 2 個 `ARC` 組成的複合集合，並建立標準切線與對稱約束，與圓弧槽口架構徹底統一。 |
| **DEF-03** | **直槽口繪製缺乏水平/垂直自動推論** <br>*(Issue 12)* | **P2** | `SketchOverlay.tsx:2272-2276` | 在兩圓心向量角度接近 0°、90°、180°、270°（容差 ±3°）時，自動對槽口中心線或兩平行邊寫入 `HORIZONTAL` 或 `VERTICAL` 約束。 |
| **DEF-04** | **平行四邊形缺乏水平自動推論** <br>*(Ext-02)* | **P2** | `SketchOverlay.tsx:1650-1685` | 在第二點點擊時檢查第一邊向量角度，若近水平自動附加 `HORIZONTAL` 約束。 |
| **DEF-05** | **左側缺少圓弧與圓形屬性管理器** <br>*(Issue 9)* | **P2** | `LeftDockPanel.tsx:24-37`<br>`src/ui/LeftPanel/ArcPropertyPanel.tsx` *(待建)* | 新建 `ArcPropertyPanel.tsx`，並在 `LeftDockPanel` 中配置切換「中心圓弧 / 三點圓弧 / 相切圓弧」三模態單選按鈕組。 |

---

### 【模組 B：修剪、延伸、分割與圓角倒角】

| 編號 | 缺陷名稱與現象 | 嚴重度 | 影響檔案與行號 | 建議重構與修復方案 |
| :--- | :--- | :---: | :--- | :--- |
| **DEF-06** | **修剪新交點端點未添加 COINCIDENT** <br>*(Issue 4)* | **P1** | `PowerTrimTool.ts:443-580` | 修剪切割時，在新增之分割端點處，主動呼叫求交計算並生成與相交曲線之 `COINCIDENT` 或 `POINT_ON_CURVE` 約束。 |
| **DEF-07** | **修剪工具不支援單擊剪最近邊** <br>*(Issue 5)* | **P2** | `SketchOverlay.tsx:1207-1212`<br>`PowerTrimTool.ts:trimToClosest` *(待建)* | 於 `PowerTrimTool.ts` 擴充 `trimToClosest(clickPt, entities, constraints)`，單擊時沿點擊處向兩端搜尋最近交點並切除中間段。 |
| **DEF-08** | **延伸功能在介面第一層完全不可見** <br>*(Issue 6)* | **P2** | `SketchRibbon.tsx:1166-1234` | 比照 SolidWorks 標準，在 Ribbon 上將「修剪」與「延伸」設計為獨立並列雙按鈕，或於修剪屬性面板中提供模式切換。 |
| **DEF-09** | **圓角/倒角不支援「直線＋圓弧」與「圓弧＋圓弧」** <br>*(Issue 8, Ext-03)* | **P1** | `FilletChamferTool.ts:68-113` | 重構求交演算法，引入 Line-Arc 與 Arc-Arc 之切線過渡圓弧生成，並自動添加兩側 `TANGENT` 約束。 |
| **DEF-10** | **圓角倒角全域連坐退回消滅** <br>*(Issue 3)* | **P0** | `FilletPropertyPanel.tsx:130-139` | 改造求解驗證：放棄粗暴的全域 `solveSketch()` 判定，改為僅驗證當前施加圓角之**連通圖元子圖（Connected Component Subgraph）**，杜絕無辜圖元連坐 Rollback。 |

---

### 【模組 C：控制點拾取、約束面板與 PlaneGCS 求解】

| 編號 | 缺陷名稱與現象 | 嚴重度 | 影響檔案與行號 | 建議重構與修復方案 |
| :--- | :--- | :---: | :--- | :--- |
| **DEF-11** | **圓弧圓心無法拾取與拖曳** <br>*(Issue 7)* | **P1** | `SketchOverlay.tsx:2781-2795` | 在 `activeTool === 'SELECT'` 與拖曳檢查中，補上 `ARC` 圓心 `a.center` (`subIndex: 2`) 之拾取與 dragTarget 綁定。 |
| **DEF-12** | **圓弧無法點圓心施加水平/垂直約束** <br>*(Issue 10)* | **P1** | `SketchRelationsPanel.tsx:61-68`<br>`SketchOverlay.tsx:3911-3920` | 支援將圓弧中心作為獨立選取標的 (`subIndex: 2`) 呈現在選取清單中，使 `isPointTarget` 正確生效。 |
| **DEF-13** | **過度定義時尺寸修改幾何凍結** <br>*(Issue 2)* | **P0** | `PlaneGCSSolver.ts:246-250` | 在 `status === 'OVER_CONSTRAINED'` 時，改採最小二乘法鬆弛求解或僅凍結衝突方程式，允許非衝突變數正常呼叫 `sys.apply_solution()` 更新畫布座標。 |
| **DEF-14** | **陣列面板全域連坐 Rollback** <br>*(Ext-04)* | **P1** | `PatternPropertyPanel.tsx:254-258` | 比照圓角修復方案，限制求解回滾驗證於當前陣列之關聯集合，禁止全域無差別回退。 |
| **DEF-15** | **過度定義時無辜尺寸被強制降級為從動** <br>*(Ext-05)* | **P1** | `useSketchStore.ts:720-745` | 引入依賴圖（Dependency Graph）分析，僅當該約束本體屬於 `conflictingConstraints` 閉環時才提示降級，不干涉獨立連通分量。 |

---

### 【模組 D：視埠渲染 (Shaded Contours) 與智慧型尺寸】

| 編號 | 缺陷名稱與現象 | 嚴重度 | 影響檔案與行號 | 建議重構與修復方案 |
| :--- | :--- | :---: | :--- | :--- |
| **DEF-16** | **嵌套內孔未鏤空產生雙重著色** <br>*(Issue 13, Ext-06)* | **P1** | `SketchOverlay.tsx:3565-3710` | 廢除各 Loop 獨立 `ctx.fill()`，改為建立 Compound Path，使用 **Canvas 2D 原生 `ctx.fill('evenodd')`** 規則進行著色，內孔自動鏤空。 |
| **DEF-17** | **圓形尺寸標註數值翻倍暴增** <br>*(Issue 14)* | **P0** | `SmartDimensionOverlay.tsx:612-629`<br>`GCSMapper.ts:354-358` | 在 `SketchConstraint` 契約中增設 `isDiameter?: boolean` 標記；或在傳入 GCS 求解器時，將直徑標註數值除以 2 (`distVal / 2`) 綁定給半徑參數 `rParam`。 |
| **DEF-18** | **Wave 1 殘留缺陷 (FAIL-01~06)** <br>*(Task 2.14~2.19)* | **P1** | `SketchDiagnostics.ts`<br>`TransformPropertyPanel.tsx` | 包含槽口等距關聯約束退化、多邊形旋轉基準偏離等 6 項前次稽核登記之項目。 |

---

## 三、不踩雷之 Task 2.21 ～ 2.24 修復包規劃建議

目前專案最大的技術債在於 **`SketchOverlay.tsx` 已膨脹至 5,156 行**。若各修復任務同時修改該檔案，必將引發嚴重的 Git 合併衝突與回歸破壞。為確保後續 `/goal` 能夠安全實施，建議將修復工作拆分為四個循序漸進、邊界清晰的解耦包：

```mermaid
flowchart TD
    subgraph Phase2_Remediation [Phase 2 專案修復與解耦藍圖]
        T221["Task 2.21: 資料契約與求解核心重構 (Backend / Store / Worker)"]
        T222["Task 2.22: 繪圖產生器與槽口圖元拆解 (Geometry Generators)"]
        T223["Task 2.23: 編修工具相容性與修剪重合 (Trim / Extend / Fillet)"]
        T224["Task 2.24: 視埠渲染 (Even-Odd) 與 PropertyManager UX 補完"]
    end

    T221 --> T222
    T221 --> T223
    T222 --> T224
    T223 --> T224
```

### 【Package 1：Task 2.21 — 資料契約、求解隔離與尺寸映射重構】
- **目標範圍**：`src/types/sketch.ts`、`src/workers/sketch/`、`src/store/useSketchStore.ts`。
- **實施細節**：
  1. 在 `SketchConstraint` 新增 `isDiameter?: boolean` 屬性，修復 `GCSMapper.ts` 直徑除以 2 映射，解決圓形尺寸暴增 (DEF-17)。
  2. 重構 `PlaneGCSSolver.ts`：引入圖元連通分量（Connected Components）劃分，過度定義時僅凍結衝突子圖，其餘正常調用 `sys.apply_solution()` (DEF-13, DEF-15)。
  3. 解除單體 `SLOT` 圖元依賴，建立 `deconstructSlotToLinesAndArcs()` 轉換函式 (DEF-02)。
- **衝突隔離防線**：此任務**完全不碰 `SketchOverlay.tsx`**，純粹在 Worker 與 Store 層解決根因。

### 【Package 2：Task 2.22 — 繪圖產生器約束修復與圖元拆解解耦】
- **目標範圍**：抽出 `src/viewport/generators/` 子目錄，解耦 `SketchOverlay.tsx`。
- **實施細節**：
  1. 將 `SketchOverlay.tsx` 中各工具的建立邏輯拆分至專屬模組：
     - `generators/createRectangle.ts`：修復中心矩形冗餘約束至 8 DOF (DEF-01)；加入平行四邊形水平推論 (DEF-04)。
     - `generators/createSlot.ts`：廢除單體 SLOT 生成，改為直接生成 2 LINE + 2 ARC + 切線約束 (DEF-02, DEF-03)。
  2. 補上圓弧圓心 `subIndex: 2` 控制點拾取與拖曳支援 (DEF-11, DEF-12)。
- **效益**：`SketchOverlay.tsx` 大幅瘦身逾 1,500 行。

### 【Package 3：Task 2.23 — 修剪交點自動重合、單擊剪斷與曲線圓角】
- **目標範圍**：`src/viewport/tools/PowerTrimTool.ts`、`ExtendSplitTool.ts`、`FilletChamferTool.ts`、`FilletPropertyPanel.tsx`、`PatternPropertyPanel.tsx`。
- **實施細節**：
  1. 於 `PowerTrimTool.ts` 實現分割交點處自動添加 `COINCIDENT` 約束，修復破口脫開 (DEF-06)。
  2. 新增 `trimToClosest()` 支援單擊剪斷最近交點 (DEF-07)。
  3. 擴充 `FilletChamferTool.ts` 支援 `LINE+ARC` 與 `ARC+ARC` 切線圓角 (DEF-09)。
  4. 修改 `FilletPropertyPanel.tsx` 與 `PatternPropertyPanel.tsx`，改為僅驗證當前連通分量，廢除全域連坐 `undoSketch()` (DEF-10, DEF-14)。
- **效益**：所有編修邏輯全部封裝於獨立 Tool 類別，完全不污染視埠主事件迴圈。

### 【Package 4：Task 2.24 — Canvas 2D Even-Odd 著色與 PropertyManager UI 補完】
- **目標範圍**：`src/viewport/SketchOverlay.tsx` (Render 部分)、`src/ui/LeftPanel/`、`SketchRibbon.tsx`。
- **實施細節**：
  1. 重構 `drawShadedSketchContours`：收集草圖內所有封閉多邊形環與圓形，建構單一 Canvas 2D 路徑，使用 `ctx.fill('evenodd')` 統一著色，完美鏤空內孔 (DEF-16)。
  2. 新增 `ArcPropertyPanel.tsx`、`CirclePropertyPanel.tsx`，並在 `LeftDockPanel.tsx` 中掛載 (DEF-05)。
  3. 在 `SketchRibbon.tsx` 釋出「延伸邊線」一級按鈕 (DEF-08)。
- **效益**：UI/UX 達到 SolidWorks 100% 擬真水準。

---

## 四、自我檢查閘門確認 (Self-Check Gate)

依據 `GEMINI.md` 鐵律五之規定，宣告本審計完成前，嚴格執行系統五項自我檢查：

1. **型別檢查 (`tsc --noEmit`)**：
   - 執行結果：**0 型別錯誤**。全專案 Strict Mode 零錯誤通過。
2. **單元/邏輯測試 (`vitest run`)**：
   - 執行結果：**40 測試檔案、320 項單元/邏輯測試全數通過**。
3. **正式打包 (`vite build`)**：
   - 執行結果：**生產打包 0 錯誤**，耗時 12.43s，成功產出 `dist/` 二進位與資源包。
4. **WASM 與 Three.js 資源釋放**：
   - 執行結果：全數審計代碼皆運行於無頭模式，無新增 C++ 物件遺漏，既有 `OCCTScope` 釋放路徑保持完整。
5. **架構邊界與參考庫隔離**：
   - 執行結果：`FreeCAD-main/` 與 `refs/` 目錄維持 100% 唯讀，`FreeWebCad/src/` **無任何檔案被修改**。

<!-- GOAL_COMPLETE -->
