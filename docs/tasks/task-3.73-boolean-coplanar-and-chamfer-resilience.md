# Task 3.73: 布林防共面微偏移、倒角／圓角前置同域統一、倒角分批降級與條件式 `SetGlue` 強化（階段二 P1）

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.72（STEP 匯入修復管線）
**執行模型建議**：`Argon`（涉及 `makePrism.ts`、`makeFilletChamfer.ts`、`booleanOps.ts`、`dagFeatureExecutor.ts` 與 TNP 邊線重映射）

---

## 一、背景與目標（對應計畫書階段二 P1）

在現有 `opencascade.wasm` 未匯出 `SetFuzzyValue` 的限制下，多步驟參數化實體建模最常遭遇兩類幾何邊界障礙：
1. **共面除料（Coplanar Pocket）殘留薄皮或布林差集失敗**：當草圖附著於實體表面（`supportFaceRef`）或與實體頂面共面並執行 `POCKET` 時，工具體起始面與基底表面完全共面重疊，偶發布林差集殘留零厚度薄皮或局部破面。
2. **多邊倒角單點失敗與碎片邊阻塞**：[makeFilletChamfer.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts) 目前已針對 `FILLET` 實作 `Polynomial` 回退、`tryPreconditionedNativeFillet`（含容差/修復預處理）、`tryHybridFilletRecovery` 與逐邊降級，但 `CHAMFER` 分支（`L787–L868`）仍僅單次呼叫 `BRepFilletAPI_MakeChamfer.Build()`，一旦多邊倒角中有單邊受共面碎邊或相鄰邊幾何影響便整批失敗。

本任務依計畫書**決策 A**與**階段二驗收基準**落實四大強化項目：
1. **Pocket 起點側微幅過切裕度（不改變盲孔底深）**。
2. **圓角／倒角前置 `ShapeUpgrade_UnifySameDomain` 預處理（搭配 TNP 邊線重映射）**。
3. **倒角（`CHAMFER`）補齊分批逐邊降級與 `BRepCheck_Analyzer` 驗證**。
4. **條件式 `SetGlue`（`BOPAlgo_GlueEnum`）評估與守衛式啟用**。

---

## 二、具體技術規格

### 1. Pocket 起點側微幅過切偏移（決策 A — 嚴格保真設計深度）
- **適用範圍**：僅限 `POCKET` 特徵之工具體建立路徑（[dagFeatureExecutor.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/dagFeatureExecutor.ts) `resolveExtrudeToolPrism` / [makePrism.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makePrism.ts) `makePrism`）：
  - 當 `POCKET` 為**單向盲孔（`BLIND`）或 `UP_TO_SURFACE` / `OFFSET_FROM_SURFACE`** 且草圖附著於實體表面（`skFeat?.supportFaceRef` 存在或草圖平面與基底實體邊界共面），**且非 `isSymmetric`（Mid-plane）亦非雙向對稱**時：
  - 自動將除料工具體的**起點輪廓**沿**伸長反方向**微幅偏移安全裕度 `pocketStartClearance = 0.05` mm（可透過選擇性參數控制，預設啟用於實體附著 Pocket），並同步將伸長長度增加 `0.05` mm（`effectiveDepth + 0.05`）。
  - **幾何不變量保證**：工具體底面終點座標仍**嚴格位於原草圖平面沿伸長方向 `+depth` 處**，盲孔深度與圖面標註 100% 一致，絕不侵蝕下方實體；同時徹底消除入口端面共面重疊。
  - 若為 `THROUGH_ALL`（完全貫穿），確認起點側與終點側皆超出基底實體包圍盒，不因 `supportFaceRef` 共面而殘留薄皮。

### 2. 圓角／倒角前置 `UnifySameDomain` 預處理與邊線重映射
- 在 [makeFilletChamfer.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts) 中新增輔助函式 `tryPreUnifiedFilletOrChamfer(...)`：
  - 當原生批次 `FILLET` 或 `CHAMFER` 失敗（或檢測到目標邊鄰接同一平面／圓柱被上游布林切分之冗餘接縫邊）時：
    1. 對 `baseShape` 執行 `unifySameDomain(oc, baseShape, scope, true, true, false)`，產生消除共面碎邊的 `unifiedBase`。
    2. 透過 `resolveSubShapeRef`（利用 `activeRefs` 之幾何指紋與中點/切線）將原始選邊（以及雙距離倒角之 `refFaceSubShapeRef`）重新映射至 `unifiedBase` 上的對應子圖元。
    3. 於 `unifiedBase` 上執行 `FILLET` / `CHAMFER`，並以 `BRepCheck_Analyzer` 驗證產物有效性。
- 若原生路徑已成功則不額外插入全域 `UnifySameDomain`，維持既有建構速度與零回歸。

### 3. 倒角（`CHAMFER`）補齊分批逐邊降級與 `BRepCheck_Analyzer` 驗證
- 強化 [makeFilletChamfer.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts) `CHAMFER` 分支：
  1. 先嘗試整批 `BRepFilletAPI_MakeChamfer`（保留等距 `Add_2` 與雙距離 `Add_3(d1, d2, edge, refFace)` 邏輯）。
  2. 若整批建構失敗、拋出 OCCT 例外或未通過 `BRepCheck_Analyzer`：
     - 依序嘗試：(a) 前置 `ShapeFix_Shape_2` 預癒合重試；(b) `tryPreUnifiedFilletOrChamfer`（前置 `UnifySameDomain` + 邊線/參照面重映射）；(c) 當 `resolvedEdges.length > 1` 時進行**逐邊序列化分批倒角**（每步結束後以 `resolveSubShapeRef` 重新定位下一條待倒角邊線與雙距離參照面）。
  3. 結果驗證：每次倒角產出後若 `BRepCheck_Analyzer` 檢出拓撲異常，嘗試 `ShapeFix_Shape_2` 修復或拒收無效幾何並拋出明確中文錯誤原因（例如距離超過鄰接面寬）。

### 4. 條件式 `SetGlue` 評估與安全邊界實作
- 依據 `Task 3.67 (PERF-367-02)` 實證經驗（全域對自由曲面套用 `BOPAlgo_GlueShift` 會造成 `+0.024%` 體積誤差）：
  - 在 [booleanOps.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/booleanOps.ts) 新增選擇性選項 `BooleanOpOptions { glueMode?: 'NONE' | 'COINCIDENT' | 'SHIFT' }`（預設 `'NONE'`）。
  - 僅在呼叫端明確驗證為**純平面／規則解析面共面貼合且零交叉體積滲透風險**之特定路徑（如規則平移貼合聯集或共面對接檢查），才可於 `BRepCheck_Analyzer` ＋體積守恆檢核（誤差 `< 0.01%`）保護下條件式試用 `SetGlue`，一旦誤差超標立即回退標準無 Glue 布林結果。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :--- | :--- |
| `FreeWebCad/src/workers/cad/operations/makePrism.ts` | 修改 | 支援 `startClearance`（起點側微幅過切裕度，嚴格不改終點設計深度） |
| `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` | 修改 | 於附著表面 `POCKET` 自動計算並傳入安全起點裕度（排除對稱與雙向模式） |
| `FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts` | 修改 | 新增前置 `UnifySameDomain` 邊線重映射、`CHAMFER` 預癒合／分批逐邊降級與 `BRepCheck_Analyzer` 驗證 |
| `FreeWebCad/src/workers/cad/operations/booleanOps.ts` | 修改 | 實作具誤差守衛之條件式 `SetGlue` 選項（預設關閉，嚴守 `0.01%` 幾何保真門檻） |
| `FreeWebCad/src/workers/__tests__/coplanarPocketAndChamferResilience.occt.test.ts` | 新增 | 共面 Pocket 盲孔深度精度＋無薄皮、碎邊前置統一倒角、多邊倒角分批降級與 `SetGlue` 守衛測試 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`tsc --noEmit`**：零型別錯誤。
2. **`vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`vitest -c vitest.occt.config.ts --pool=forks --no-file-parallelism`**：
   - 新增 `coplanarPocketAndChamferResilience.occt.test.ts` 全數通過：驗證附著表面共面 Pocket 無殘留薄皮且實體體積與理論盲孔體積完全吻合（起點偏移不影響底深）；多邊倒角含共面碎邊／交匯邊成功完成並通過 `BRepCheck_Analyzer`。
   - 既有考題無頭測試（`exam-301-1`、`exam-302-1`、`exam-304-2`、`exam-308-1`、`exam-308-2`、`exam-308-3`）全數通過零退化。
4. **`vite build`**：正式打包零錯誤。
5. **記憶體與隔離檢查**：`OCCTScope` 100% 釋放所有暫存實例，零洩漏、零 C++ 目錄污染。
