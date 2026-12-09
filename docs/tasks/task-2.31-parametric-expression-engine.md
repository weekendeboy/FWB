# Task 2.31：全域設計變數表、跨尺寸參數表達式引擎與圓錐曲線繪圖擴充（參數化能力深化）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.30 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.31：全域設計變數表、跨尺寸參數表達式引擎與圓錐曲線繪圖擴充（參數化能力深化）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：全域參數變數表（Design Variables / Equations）與跨約束/跨特徵動態表達式求值引擎（對標 FreeCAD `PropertyExpressionEngine` 與 SolidWorks `Equations`），以及對稱雙向尺寸標註強化。
   - **零 C++ 讀取**：依據 `GEMINI.md` 鐵律一第 3 條，本任務透過純 TypeScript 擴充遞迴下降解析器與拓撲依賴求值，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
   - **遵守五大基底圖元鐵律**：`SketchEntityType` 嚴格保持 `'POINT' | 'LINE' | 'CIRCLE' | 'ARC' | 'SLOT'`，嚴禁破壞既有型別契約。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與禁止內建 Python/腳本編輯器之規定）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`（第 2.3 節 `mathExpressionParser.ts` 與第 2.4 節 `PropertyExpressionEngine` 缺口說明）
   - `docs/ARCHITECTURE_MAPPING.md`（第 2.2 節 `SketchConstraint`、第 2.3 節 `DocumentTree`）
   - `FreeWebCad/src/utils/mathExpressionParser.ts`（全檔閱讀，檢查 Lexer、Parser 與 `IDENT` 識別碼處理）
   - `FreeWebCad/src/types/document.ts` & `FreeWebCad/src/types/sketch.ts`
   - `FreeWebCad/src/store/useCadStore.ts` & `FreeWebCad/src/store/useSketchStore.ts`
   - `FreeWebCad/src/ui/Dialogs/DimensionInputPopover.tsx` & `FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx`

---

#### 【核心問題與技術目標（參數化能力深化）】

目前 `mathExpressionParser.ts` 雖支援四則運算、數學函式與單位轉換，但僅能在輸入當下求值為靜態 `number` 常數（見 `SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md` 之 `C6 PARTIAL` 缺口），尚不支援：
1. 定義文件級**全域設計變數**（如 `Width = 100`, `Thickness = 10`）；
2. 在草圖尺寸約束或特徵參數中輸入**引用其他命名尺寸或全域變數的動態公式**（如 `= Width / 2 + 5` 或引用同草圖內名為 `BaseLen` 的約束 `= BaseLen * 0.5`），且當上游變數修改時自動拓撲重算下游尺寸！

##### 1. 擴充 `mathExpressionParser.ts` 支援符號變數查表與循環依賴檢測
- 擴充 `parseMathExpression(input: string, defaultUnit?: UnitType, variables?: Record<string, number>): MathExpressionResult`：
  - 支援前導 `=` 號（例如 `"= Width * 2"` 與 `"Width * 2"` 均合法）。
  - 在 `Parser.primary()` 處理 `IDENT` 時，除內建常數 `pi`、`e` 與函式 `sqrt, sin, cos, tan, abs, asin, acos, atan, min, max` 外，若 `variables` 字典中存在對應名稱（支援大小寫精確匹配或不分大小寫回退），自動代入其數值！
  - 若遇到未定義的變數名稱，回傳清楚錯誤訊息：`未知的參數變數 "${name}"`。
- 新增並匯出 `evaluateVariableTable(rawExpressions: Record<string, string>, externalContext?: Record<string, number>): { values: Record<string, number>; errors: Record<string, string> }`：
  - 自動建立變數間的依賴圖（Dependency DAG），以拓撲順序求值。
  - 若偵測到循環引用（如 `A = B + 1`, `B = A * 2`），精確回報循環依賴錯誤（`循環參照錯誤: A -> B -> A`），絕不陷入無窮遞迴。

##### 2. 文件級全域變數表（`DocumentTree.variables`）與草圖公式持久化（`SketchConstraint.expression`）
- 在 `FreeWebCad/src/types/document.ts` 的 `DocumentTree` 新增選填欄位：
  - `variables?: Record<string, { expression: string; value: number; unit?: 'mm' | 'deg'; description?: string }>;`
- 在 `FreeWebCad/src/types/sketch.ts` 的 `SketchConstraint` 新增選填欄位：
  - `expression?: string;`（保存使用者輸入的原始算式字串，如 `"Width / 2"` 或 `"d1 * 1.5"`）。
- 在 `useCadStore.ts` 新增全域變數管理 Actions：
  - `setGlobalVariable(name: string, expression: string, unit?: 'mm' | 'deg', description?: string): { success: boolean; error?: string }`
  - `removeGlobalVariable(name: string): void`
  - 當全域變數更新時，自動重新評估當前文件中所有綁定 `expression` 的草圖尺寸約束！
- 在 `useSketchStore.ts`：
  - 新增 `evaluateConstraintExpressions()`：收集文件全域變數 `document.variables` 與當前草圖已命名的約束（`c.name` -> `c.value`），依照依賴順序重新計算所有具 `c.expression` 之約束的 `c.value`，並觸發 `solveSketch()`。
  - 當修改某個已命名約束 `d1` 的數值時，任何公式引用 `d1` 的下游約束（如 `expression: "d1 * 2"`）在同一輪 `solveSketch()` 前自動同步更新其 `value`！

##### 3. `DimensionInputPopover.tsx` 與 `SketchRelationsPanel.tsx` 方程式 UI 整合
- 在 `DimensionInputPopover.tsx`：
  - 當開啟既有尺寸時，若該約束含有 `expression`，輸入框優先顯示原始算式（如 `Width / 2`），並於下方即時預覽求值結果（`= 50.00 mm`）。
  - 確認時同步儲存 `expression` 與計算後的 `value`。
- 在 `SketchRelationsPanel.tsx`：
  - 新增「全域設計變數 (Design Variables / Equations)」折疊管理區塊，支援新增/編輯/刪除全域變數（名稱、公式/數值、即時求值結果），並在現有尺寸清單中對含有動態公式的尺寸顯示 `fx` 方程式徽章（例如 `fx = Width / 2 (50.0)`）。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
├── src/
│   ├── types/
│   │   ├── document.ts                                    # DocumentTree 新增 variables 全域設計變數契約
│   │   └── sketch.ts                                      # SketchConstraint 新增 expression 欄位
│   ├── utils/
│   │   └── mathExpressionParser.ts                        # 支援變數上下文查表、min/max/反三角函式與 DAG 循環依賴檢測
│   ├── store/
│   │   ├── useCadStore.ts                                 # 新增 setGlobalVariable / removeGlobalVariable 與跨草圖連動
│   │   └── useSketchStore.ts                              # 實作 evaluateConstraintExpressions 跨尺寸動態公式求值
│   └── ui/
│       ├── Dialogs/
│       │   └── DimensionInputPopover.tsx                  # 支援輸入與保留 expression 公式及即時求值預覽
│       └── LeftPanel/
│           └── SketchRelationsPanel.tsx                   # 全域變數編輯區塊與尺寸 fx 公式徽章顯示
└── src/utils/__tests__/
    └── parametricExpressionEngine.test.ts                 # [NEW] 驗證全域變數、跨尺寸連動、循環依賴攔截與 PlaneGCS 求解
```

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】
宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**（嚴禁使用 `any`）。
2. `npx vitest run src/utils/__tests__/parametricExpressionEngine.test.ts`：**100% PASS**。
3. `npx vitest run`：全專案所有單元測試 **100% PASS**。
4. `npm.cmd run test:occt`：所有 OCCT WASM 測試 **100% PASS**。
5. `npx vite build`：正式環境打包 **0 errors**。
```
