# Task 3.34：2D 草圖複合推論鎖點、統一解析度命中測試、首尺寸等比縮放與標註防呆

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.33 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.34：2D 草圖複合推論鎖點、統一解析度命中測試、首尺寸等比縮放與標註防呆（解決 P0-06/U-2D-01, P1-01/U-2D-02, P1-12, P2-01/U-2D-05, P2-06, P3-03, N-07）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：純前端 2D 草圖渲染覆疊層、幾何推論、螢幕命中測試、智慧型尺寸標註防呆、首個尺寸全草圖等比例縮放與 GCSMapper 有向距離處理。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/types/sketch.ts`
   - `FreeWebCad/src/store/useSketchStore.ts`
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`
   - `FreeWebCad/src/viewport/SmartDimensionOverlay.tsx`
   - `FreeWebCad/src/viewport/generators/autoInference.ts`
   - `FreeWebCad/src/ui/Dialogs/DimensionInputPopover.tsx`
   - `FreeWebCad/src/workers/sketch/GCSMapper.ts`

---

#### 【核心問題與技術目標】

1. **【P1-01 (U-2D-02) 解決 `ON_ENTITY` 早退互斥問題，實作「在線上 + 水平/垂直」複合交點鎖定】**：
   - **現狀根因**：`SketchOverlay.tsx:568-683` 的 `findSnapInference` 在第 `631` 行一旦命中 `ON_ENTITY` 即直接 `return`，完全跳過第 `640` 行的 `HORIZONTAL / VERTICAL` 推論引導線，導致畫線靠近其他斜線/邊線時無法同時滿足「水平/垂直對齊」與「點在曲線上」。
   - **修補方案**：
     - 擴充 `SnapInference` 型別（`types/sketch.ts`）支援複合推論資訊（利用既有的 `guideHorizontal?: boolean`、`guideVertical?: boolean`、`guideLine` 或新增 `secondaryConstraint?: 'HORIZONTAL' | 'VERTICAL' | 'TANGENT' | 'PERPENDICULAR' | 'PARALLEL'` 及 `secondaryTargetId`）。
     - 在 `findSnapInference` 步驟 4（`ON_ENTITY`）檢查當 `options.refPoint`（或原點追蹤線）存在且游標進入水平 (`|sy - refScr.y| <= 8`) 或垂直 (`|sx - refScr.x| <= 8`) 容差區時：
       - **直接求水平射線 $y = y_{\text{ref}}$（或垂直射線 $x = x_{\text{ref}}$）與目標圖元（直線/圓/圓弧）的精確幾何交點**（取代僅對曲線作垂足投影）；
       - 若該交點同時在吸附容差內，回傳 `type: 'ON_ENTITY'` 並附帶 `guideHorizontal: true` / `guideVertical: true` 及 `guideLine`；
     - 在 `buildSnapConstraintsForPoint`（`SketchOverlay.tsx:353`）及 `LINE` 端點建立處：若 `snap` 同時攜帶 `guideHorizontal` / `guideVertical`，除了建立 `POINT_ON_CURVE` 外，同步為線段加上 `HORIZONTAL` / `VERTICAL` 約束（確保兩條幾何關係同時生效）。

2. **【P1-12 繪製期相切 (`TANGENT`)、垂直 (`PERPENDICULAR`) 與平行 (`PARALLEL`) 即時鎖點推論】**：
   - 在 `autoInference.ts` 實作純函式推論器：`inferTangentToCurve`、`inferPerpendicularToLine`、`inferParallelToLine`（夾角容差 $\le 5^\circ$）。
   - 整合至 `SketchOverlay.tsx` 繪製直線與圓弧預覽階段：畫布上繪製明確的綠色/黃色推論虛線與迷你圖示（相切 `T`、垂直 `⊥`、平行 `//`），滑鼠點下時透過 `buildSnapConstraintsForPoint` / `LINE` 建立處自動加入對應 `TANGENT` / `PERPENDICULAR` / `PARALLEL` 約束。

3. **【P0-06 (U-2D-01), N-07, P3-03 統一 2D 解析度幾何命中測試、防幽靈圓與雙圓外/內切距標註】**：
   - **現狀根因**：
     - `SmartDimensionOverlay.tsx:342-366` 對 `CIRCLE` 使用 32 點粗略採樣（放大倍率高時點間間隙大於 `LINE_THRESHOLD` 會漏選）；對 `ARC` 僅比較半徑差而未驗證角度是否在 `[startAngle, endAngle]` 內（點到不存在的空缺弧區也會誤選）。
     - 在 `CIRCLE` 工具尚未退出或清除前點擊圓心進行標註，或 `activeTool` 切換殘留 `circleCenter`，容易在原地產生多餘「幽靈圓」（`P0-06`）。
   - **修補方案**：
     - 建立共用純函式工具（可放於 `utils/sketchGeometry.ts` 或 `viewport/generators/`）提供 **`hitTestSketchEntityScreen(...)`**：
       - `CIRCLE`：解析距離 `Math.abs(Math.hypot(sx - cScr.x, sy - cScr.y) - rPx) <= threshold`（取代 32 點採樣）；
       - `ARC`：除半徑距離檢查外，先計算滑鼠對應草圖角度 `ang = Math.atan2(pt.y - arc.center.y, pt.x - arc.center.x)`，強制以 `isAngleBetweenCCW(ang, arc.startAngle, arc.endAngle)` 驗證在有限弧段域上（同時正確處理 `SLOT` 之兩條直線段與兩段半圓弧）；
       - 讓 `SmartDimensionOverlay.tsx` 與 `SketchOverlay.tsx`（`SELECT` / `EXTEND` / `SPLIT`）全面共用此精準命中測試，消除工具間判定不一致（`N-07`）。
     - 在 `useSketchStore.ts` / `SketchOverlay.tsx` 當 `activeTool` 離開 `'CIRCLE'`（例如切換至 `'SMART_DIMENSION'`、`Esc` 或點擊空白處）時，強制清理 `circleCenter`、`circle3Pt1`、`circle3Pt2`、`circle3Step` 等所有繪圖暫存狀態；在 `SmartDimensionOverlay.tsx` 提高圓心點位拾取穩定度並禁止產生重複零半徑圓（`P0-06`）。
     - 在 `SmartDimensionOverlay.tsx` 與標註邏輯支援兩個圓之間的距離切換：「圓心距 (`CENTER`) / 最小內距 (`MIN`) / 最大外距 (`MAX`)」（`P3-03`）。

4. **【P2-01 (U-2D-05) & P2-06 首個驅動尺寸等比例縮放全草圖與有向距離穩定性】**：
   - **現狀根因**：在 `DimensionInputPopover.tsx:121-133` 確認草圖第一個驅動尺寸時，直接呼叫 `solveSketch()` 僅移動該條邊，其餘邊維持舊座標，大比例縮放時極易扭曲翻轉。
   - **修補方案**：
     - 在 `useSketchStore.ts` 實作（或於 `updateConstraintValue` / `DimensionInputPopover` 確認流中觸發）`scaleSketchOnFirstDrivingDimension(constraintId, newValue, oldValue)`：
       - 判定條件：當前草圖中僅有 **1 個** 線性驅動尺寸約束（`unit === 'mm'`，`type` 為 `DISTANCE` / `DISTANCE_X` / `DISTANCE_Y` / `DIAMETER`），且尚未被其他固定尺度鎖死，`oldValue > 1e-4`、`newValue > 1e-4`。
       - 若符合條件，計算 `scale = newValue / oldValue`，在呼叫 `solveSketch()` 之前，以原點 `(0, 0)`（若無原點相關 `FIXED`/`ORIGIN` 鎖定，則以該尺寸線段中點或原點為中心）將草圖內全部 `entities` 座標/半徑與 `FIXED` / `LOCK` 座標一併乘以 `scale`，再同步交由 PlaneGCS 收斂！
     - 審查並調整 `GCSMapper.ts:448-485` 的 `DISTANCE_X` / `DISTANCE_Y` 映射：記錄顯式符號方向或支援雙向尺寸語意，防止拖曳時跨零點死鎖（`P2-06`）。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── sketch.ts                                           # [EDIT] SnapInference 擴充複合次級推論型別欄位；Dimension 圓距類型欄位
├── store/
│   └── useSketchStore.ts                                   # [EDIT] 首個尺寸等比例全草圖縮放輔助與工具切換暫存清理支援
├── utils/
│   └── sketchGeometry.ts                                   # [EDIT] 新增共用解析度命中測試 hitTestSketchEntityScreen 與水平/垂直交點求取
├── viewport/
│   ├── generators/autoInference.ts                         # [EDIT] 新增相切 / 垂直 / 平行即時推論純函式
│   ├── SketchOverlay.tsx                                   # [EDIT] 複合雙重鎖點交點計算、TANGENT/PERP/PARA 推論顯示與繪圖狀態重置防呆
│   ├── SmartDimensionOverlay.tsx                           # [EDIT] 接入統一解析度命中測試、圓心防呆與雙圓內外切距支援
│   └── __tests__/
│       └── dualSnapHitTestAndFirstDimScale.test.ts         # [NEW] 測試 ON_ENTITY+H/V 交點雙約束、TANGENT/PERP/PARA、圓弧有限域命中與首尺寸等比縮放
├── ui/Dialogs/
│   └── DimensionInputPopover.tsx                           # [EDIT] 串接首個驅動尺寸等比例縮放與圓距模式切換
└── workers/sketch/
    └── GCSMapper.ts                                        # [EDIT] DISTANCE_X / DISTANCE_Y 符號方向處理改善
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過（含 `dualSnapHitTestAndFirstDimScale.test.ts`、`smartDimensionAndArcSelection.test.ts`、`snapAndChamferGate2A.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
