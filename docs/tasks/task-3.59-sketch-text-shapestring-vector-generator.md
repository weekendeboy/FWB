# Task 3.59：2D 草圖向量文字與曲線路徑排字（DrawSketchHandlerText / ShapeString）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.56 (Gate 3.H) | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

````markdown
/goal 執行 Task 3.59：2D 草圖向量文字與曲線路徑排字（DrawSketchHandlerText / ShapeString）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：補齊原模組對照目錄 `Section 4.2` 中標記為 `N/A` 之 **`DrawSketchHandlerText` / `ShapeString`**，於 2D 草圖引擎與視埠中實作全功能 **草圖向量文字產生器 (`SKETCH_TEXT`)**，支援標準字體（內建 100% 離線可用之雙重封閉工程字型 + 純 TS SFNT `.ttf` TrueType 本機字型上傳解析）、字高／字距／粗體視覺化外擴或雙重軌跡／斜體變換，以及沿草圖直線或圓弧路徑排列，並生成 100% 閉合且含內島孔（如 `'O'`, `'A'`, `'B'`, `'8'`, `'0'`）之有效輪廓圖元，直接支援下游 `PAD`（實體凸字）、`POCKET`（實體凹字）及 `Task 3.60 EMBOSS_WRAP`（曲面包覆凹凸文字）！
   - **技術棧規範（嚴格遵守 GEMINI.md）**：嚴禁引入未經授權的新 npm 套件（`opentype.js` 等不在授權清單）亦禁止聯網抓取遠端 CDN 字型，**全數以純 TypeScript 零外部依賴實作**（含內建封閉輪廓工程向量字庫 + 輕量級純 TS SFNT `.ttf` `cmap`/`loca`/`glyf` 解析器）。
   - **零 C++ 讀取**：本任務所有文字輪廓分解於純前端 TypeScript 執行，底層草圖繪製與 OCCT 成面完全復用現有 `wireEdgeBuilder` 與 `makeWireFace` Bullseye 演算法，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/`**。
2. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律與技術棧規範）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`（`Section 4.2` & `2.3`）
   - `FreeWebCad/src/types/sketch.ts` & `features.ts`
   - `FreeWebCad/src/utils/sketchGeometry.ts` & `bsplineMath.ts`
   - `FreeWebCad/src/store/slices/sketchEntityConstraintSlice.ts`
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`、`viewport/sketchOverlay/sketchDrawToolsHandler.ts` & `sketchPreviewRenderer.ts`
   - `FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx` & `LeftPanel/LeftDockPanel.tsx`
   - `FreeWebCad/src/workers/cad/operations/makeWireFace.ts` & `wireEdgeBuilder.ts`

---

#### 【核心問題與技術目標】

1. **草圖文字資料契約與群組參數管理（`FreeWebCad/src/types/sketch.ts` [EDIT]）**：
   - 於 `SketchToolType` 新增 `'TEXT'`。
   - 新增非破壞性參數化文字群組定義（確保雙擊任意生成文字輪廓即可重新開啟文字面板改字高、改字串或改弧形曲率，而非變成一盤散沙）：
     ```ts
     export interface SketchTextGroup {
       id: string;
       text: string;
       origin: { x: number; y: number };
       height: number;              // 字高 (mm)
       charSpacingFactor?: number;  // 字距倍率 (預設 1.0)
       italicAngleDeg?: number;     // 傾斜角 (0 或 15°)
       alignment?: 'LEFT' | 'CENTER' | 'RIGHT';
       angleDeg?: number;           // 水平旋轉角
       guideEntityId?: string;      // 沿草圖直線/圓弧/圓路徑排字之導引圖元 ID
       reversePath?: boolean;       // 翻轉路徑文字方向
       offsetFromGuide?: number;    // 距離導引線垂直/徑向偏移 (mm)
       fontSource?: 'BUILTIN_ISO_SANS' | 'CUSTOM_TTF';
       customFontName?: string;
       customFontBase64?: string;   // 本機上傳 .ttf 之輕量封裝以便重繪與序列化保留
       generatedEntityIds: string[];
       generatedConstraintIds: string[];
     }
     ```
   - 於 `SketchFeature` / `useSketchStore` 新增 `textGroups?: SketchTextGroup[]` 及增刪改 action（`addOrUpdateTextGroup`、`removeTextGroup`），修改時自動清理舊有 `generatedEntityIds` 與相關約束並重產生，確認完全不污染現有圖元。

2. **純 TypeScript 雙引擎向量字輪廓產生與路徑排字核心（`FreeWebCad/src/utils/fontTextGenerator.ts` [NEW]）**：
   - **引擎 A：內建 100% 離線高精準閉合工程無襯線字型（`BUILTIN_ISO_SANS`）**：
     - 完整手刻／數學向量編碼 ASCII 可印刷字集：`A–Z`、`a–z`、`0–9`、常用工程符號（`-`, `_`, `.`, `/`, `+`, `=`, `:`, `(`, `)`, `°`, `Ø`, `%`, `,`, space）。
     - **閉合流形保證（Critical Geometric Invariant）**：每個字元皆由一個以上**嚴格首尾閉合、無自相交**的外輪廓（CCW）及內部孔洞迴路（CW）組成！例如 `'O'`、`'0'`、`'D'`、`'P'`、`'R'`、`'A'`、`'B'`、`'4'`、`'6'`、`'8'`、`'9'`、`'e'`、`'a'`、`'g'` 等必須明確產出雙層獨立迴路，送入 `makeWireFaces` 的 Bullseye 巢狀演算法後必定精確挖出透空孔島，絕對不可被實心填滿！
   - **引擎 B：純 TS SFNT TrueType (`.ttf`) 解析器（`parseTrueTypeFont`）**：
     - 支援解析標準 `.ttf` 二進位檔（讀取 SFNT 目錄之 `head`、`maxp`、`hhea`、`hmtx`、`cmap` Format 4/12、`loca`、`glyf` 簡易與複合字形表）。
     - 將 TrueType 二次貝茲曲線 (`onCurve` / `offCurve` 控制點隱式中點重構) 自適應離散化為高平滑連續直線段或 `BSPLINE` 閉合環，並依照字串方向自動修復微小重複頂點與零長線段。
   - **路徑排字變換器（`generateSketchTextEntities`）**：
     - 無導引線時：依據 `origin`、`angleDeg`、`alignment`（`LEFT`/`CENTER`/`RIGHT`）、`height`、`charSpacingFactor` 與 `italicAngleDeg` 轉換為標準 `SketchEntity[]`（`LINE`、`ARC` 或 `BSPLINE`）與首尾點 `COINCIDENT` 提示，並標記為 `isConstruction: false`（供直接拉伸成型！）及統一分配同一個 `textGroupId` 標籤。
     - 指定 `guideEntityId`（`LINE`、`ARC`、`CIRCLE`）時：計算每個字元中心距導引線起點的弧長 $s_k$，求得曲線上對應切點 $P(s_k)$、單位切向 $\vec{T}(s_k)$ 與法向 $\vec{N}(s_k)$，並計算逐字元旋轉矩陣與徑向偏移，使字元沿圓弧外環或內環均勻放射排列！

3. **視埠繪製工具、即時預覽與專屬屬性面板（`SketchTextTool.ts`, `SketchTextPropertyPanel.tsx`, `SketchRibbon.tsx`, `LeftDockPanel.tsx`）**：
   - 於 `SketchRibbon.tsx` 新增 **「文字 (Text)」** 工具按鈕。
   - 建立 `FreeWebCad/src/viewport/tools/SketchTextTool.ts`（或與 `sketchDrawToolsHandler.ts` 串接）：
     - 使用者啟動 `TEXT` 工具後，右側/左側切換至 `SketchTextPropertyPanel.tsx`：提供輸入文字字串（預設如 `"ABC-123"`）、字高 (`height`, 預設 `10 mm`)、字距、傾斜角度、對齊按鈕、字體切換（內建工程體 vs 上傳本機 `.ttf`）、選擇參考導引線/弧插槽（可點選草圖線段或圓弧）與翻轉方向開關。
     - 游標於草圖畫布移動時，即時在游標位置渲染半透明藍色預覽字型輪廓；單擊放置點後即即時寫入字型實體群組，並透過綠勾 `✓` / Enter 確認。
     - 雙擊草圖裡任一條帶有 `textGroupId` 的文字線段時，自動開啟該 `SketchTextGroup` 的 `SketchTextPropertyPanel` 供重新修改內容與字高！

4. **自動化單元與真實 OCCT 凹凸實體拉伸測試**：
   - **`FreeWebCad/src/utils/__tests__/sketchTextGenerator.test.ts` [NEW]**：
     - 驗證 `"FWC-08AB"` 每個字元輪廓首尾端點連通閉合（`openVertices === 0`）、無退化重疊邊、且 `'0'`, `'8'`, `'A'`, `'B'` 正確產生 2～3 個獨立閉合迴路（外環 + 孔洞）。
     - 驗證斜體角 (`15°`) 與沿 $R=30\text{mm}$ 圓弧路徑排字之每個字元基線與圓弧切線夾角誤差 `< 0.5°`。
     - 驗證非破壞性更新（將 `"A"` 改為 `"O"`）不遺留任何孤兒線段與無效約束。
   - **`FreeWebCad/src/workers/__tests__/sketchTextExtrude.occt.test.ts` [NEW]**：
     - 驗證將 `"CAD-08"` 生成之 `SketchEntity[]` 送入 `makeWireFaces` + `makePrism`（於 $60\times 25\times 5\text{ mm}$ 基板正面執行 `PAD +2 mm` 凸字 與 `POCKET -1.5 mm` 凹字）：
     - 硬斷言兩者皆產出合法單體實心（`BRepCheck_Analyzer.IsValid_1 === true`、`solids === 1`）、`'0'` 與 `'8'` 中心保持明確鏤空（驗證最終體積嚴格符合空心字型計算面積，絕非實心方塊或實心橢圓！），並通過 STEP 匯出檢查。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── sketch.ts                                      # [EDIT] 新增 TEXT 工具、SketchTextGroup 型別與 entity 群組關聯欄位
├── utils/
│   ├── fontTextGenerator.ts                           # [NEW] 內建閉合工程字庫 + 純 TS .ttf 解析器 + 弧線路徑排字核心
│   └── __tests__/
│       └── sketchTextGenerator.test.ts                # [NEW] 字型拓撲閉合/內孔/弧形排字/更新清理單元測試
├── store/
│   ├── useSketchStore.ts & slices/...                 # [EDIT] 新增 textGroups 增刪改動作與雙向編輯支援
├── ui/
│   ├── CommandManager/
│   │   └── SketchRibbon.tsx                           # [EDIT] 草圖工具列新增「文字 (Text)」按鈕
│   └── LeftPanel/
│       ├── SketchTextPropertyPanel.tsx                # [NEW] 草圖文字字串/字高/字型上傳/弧線路徑排字屬性面板
│       └── LeftDockPanel.tsx                          # [EDIT] 掛載 TEXT 工具屬性面版路由
├── viewport/
│   ├── sketchOverlay/
│   │   ├── sketchDrawToolsHandler.ts                  # [EDIT] 支援點擊置放文字與選取路徑導引曲線
│   │   └── sketchPreviewRenderer.ts                   # [EDIT] 畫布游標即時渲染草圖文字預覽外框
│   └── tools/
│       └── SketchTextTool.ts                          # [NEW] 草圖文字互動置放與雙擊重開編輯輔助模組
└── workers/__tests__/
    └── sketchTextExtrude.occt.test.ts                 # [NEW] 草圖文字 OCCT 成面 (含 O/8 孔島) 與凸字/凹字拉伸實測
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤，嚴禁引入未授權外部 npm 依賴。
- [ ] `vitest run --pool=forks --no-file-parallelism` 含 `sketchTextGenerator.test.ts` 全數通過。
- [ ] `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism` 含 `sketchTextExtrude.occt.test.ts` 全數通過（含 `'0'`/`'8'` 孔洞透空體積驗算）。
- [ ] `vite build` 正式打包零錯誤。
````
