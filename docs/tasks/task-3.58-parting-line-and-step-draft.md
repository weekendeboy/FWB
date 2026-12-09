# Task 3.58：進階分模線與雙向／階梯拔模（Parting Line Draft & Step Draft）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.48, Task 3.57 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

````markdown
/goal 執行 Task 3.58：進階分模線與雙向／階梯拔模（Parting Line Draft & Step Draft）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：升級 Task 3.48 所實作的「單一中性面基礎拔模 (`DRAFT`)」，補齊工業模具射出／鑄造不可或缺的 **分模線拔模 (`PARTING_LINE`)** 與 **階梯拔模 (`STEP_DRAFT`)**，支援指定拉模方向（Pull Direction）、選取多段非共面 3D 分模邊線或草圖投影分模線自動分割側壁面，並對分模線上下兩側執行單側或雙向對稱／非對稱（不同正負角度）與階梯台階補面拔模。
   - **精準讀檔邊界（GEMINI.md 鐵律一）**：核心 OCCT WASM 類別 `BRepFeat_SplitShape_2`、`BRepProj_Projection_1`、`GeomProjLib` 與 `BRepOffsetAPI_DraftAngle_2` 已確認存在於 WASM binary。若實作前須查核 `BRepFeat_SplitShape::Add` 或 `BRepProj_Projection` 的 JS Embind 參數數目與多載名稱，請先查 `FreeWebCad/public/occ/opencascade.wasm.js` 或僅**點讀**單一對應 OCCT `.hxx` 標頭檔，**嚴禁全庫盲搜 C++ 目錄**。
2. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律與 OCCTScope 零洩漏規範）
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/tasks/task-3.48-standalone-draft-rib-and-partdesign-boolean.md`
   - `FreeWebCad/src/types/features.ts` & `occ.ts`
   - `FreeWebCad/src/workers/cad/operations/makeDraft.ts` & `booleanOps.ts`
   - `FreeWebCad/src/workers/cad/TNPEngine.ts`、`dagFeatureExecutor.ts`、`dagFingerprint.ts`、`dagReferenceResolver.ts`
   - `FreeWebCad/src/ui/LeftPanel/DraftPropertyManager.tsx`

---

#### 【核心問題與技術目標】

1. **分模線與階梯拔模資料契約擴充（`FreeWebCad/src/types/features.ts`, `occ.ts`）**：
   - 向後相容擴充既有 `DraftFeature`（保留所有未指定新欄位的舊案例預設為 `'NEUTRAL_PLANE'`，確保 Gate 3.G 完全零回歸）：
     - `type DraftMode = 'NEUTRAL_PLANE' | 'PARTING_LINE' | 'STEP_DRAFT'`
     - `type DraftBothSidesMode = 'SINGLE_SIDE' | 'SYMMETRIC' | 'ASYMMETRIC'`
     - `type StepDraftTransition = 'TAPERED_STEP' | 'PERPENDICULAR_STEP'`
     - 於 `DraftFeature` 新增可選欄位：
       - `draftMode?: DraftMode`（預設 `'NEUTRAL_PLANE'`）
       - `partingEdges?: TopoSubShapeRef[]`（使用者選取之 3D 實線或圓弧邊線構成的分模迴路）
       - `partingSketchId?: string`（若分模線定義於 2D 草圖，沿 `pullDirection` 投影分割側壁面）
       - `allowFaceSplit?: boolean`（允許沿草圖/延伸分模線切割跨越單一側面的邊界，預設 `true`）
       - `bothSidesMode?: DraftBothSidesMode`（單側、雙向對稱同角、雙向非對稱獨立角度）
       - `angle2?: number`（第二側獨立拔模角，度）
       - `reversePull?: boolean`（整體翻轉拉模上下判定）
       - `stepTransition?: StepDraftTransition`（階梯分模台階之斜面過渡 vs 垂直插穿過渡）
   - 於 `occ.ts` 擴充已驗證之 `BRepFeat_SplitShape`（`_2`）與 `BRepProj_Projection`（`_1`）強型別宣告。

2. **分模線分割與雙向／階梯拔模核心演算法（`FreeWebCad/src/workers/cad/operations/makeDraft.ts` [EDIT]）**：
   - **步驟一：解析拉模方向向量 $\vec{P}$ 與分模線邊界**：
     - $\vec{P}$ 可來自平面法向（基準面／平坦面）、直線邊方向、或獨立基準軸 `DATUM_LINE`（搭配 `reversePull` 翻轉符號）。
     - 若輸入為 `partingEdges`：透過 `TNPEngine.resolveSubShapeRef` 解析所有 3D 邊線。
     - 若輸入為 `partingSketchId`（或開放分模線須切開未分段側面）：使用 `wireEdgeBuilder` 建立 3D Wire 並沿 $\vec{P}$ 透過 `BRepProj_Projection_1` 投影至目標拔模面，再以 `BRepFeat_SplitShape_2` 在實體表面直接沿投影分模線劃分出上／下兩組側壁子面！（註：若非平面或跨多面迴路 `SplitShape` 失敗，優雅回退至「沿 $\vec{P}$ 將分模 Wire 掃出薄膜肋條對側壁進行局部分割」，確保幾何水密連續。）
   - **步驟二：錨定各面局部中性面與分模線樞軸拔模 (`PARTING_LINE`)**：
     - 不再假設整圈分模線必定共面！針對每一個待拔模側壁面 $F_i$，找出該面邊界上屬於分模線組的邊線（或最近公共邊界邊 $E_{part,i}$），取其中點 $Q_i$ 建構局部中性幾何平面 `gp_Pln(Q_i, pullDir)`，確保拔模旋轉時**精確鎖定分模線 $E_{part,i}$ 的座標位置不動**（分模處零階差、僅上下翼面沿分模線外張或內縮！）。
     - 區分分模線上側子面組（質心在局部 $Q_i$ 沿 $+\vec{P}$ 側）與下側子面組（$-\vec{P}$ 側）：
       - `'SINGLE_SIDE'`：僅對目標側套用 `angle` 拔模（可選 `pullDirection` 反轉切換上下哪側）。
       - `'SYMMETRIC'`：上側依 $+\vec{P}$、下側依 $-\vec{P}$ 同時向外／向內套用相等 `angle` 之雙向分模線拔模（分模腰線不變，上下兩端自然對稱收斂方便上下開模）。
       - `'ASYMMETRIC'`：上側套用 `angle`、下側獨立套用 `angle2`，實現上蓋 $3^\circ$ ＋下殼 $5^\circ$ 之不對稱雙開模斜度！
   - **步驟三：階梯分模與台階補面（`STEP_DRAFT`）**：
     - 當分模線為多段不同高度組成的**階梯狀分模線（Stepped Parting Line）** 時，兩側不同高度平面與垂直牆轉角處會因為斜面拉扯產生階差（Step）。
     - 當 `stepTransition === 'PERPENDICULAR_STEP'` 或 `'TAPERED_STEP'` 時：
       - 於各垂直台階轉換段依各面錨定平面個別執行 `BRepOffsetAPI_DraftAngle_2`（注意先驗證同一次 `MakeDraft` 是否支援不同面的獨立 `gp_Pln`，實測若同一實例對不同 `gp_Pln` 報錯或退化，則自動以安全分群執行＋縫合／布林補塊確保轉角無破面），
       - 在高度落差區域建構垂直插穿過渡面 (`PERPENDICULAR_STEP`) 或斜向過渡台階面 (`TAPERED_STEP`)，確保產出實體 $100\%$ 通過 `BRepCheck_Analyzer.IsValid_1 === true` 且維持單一水密閉合 `TopAbs_SOLID`。
   - **錯誤防護**：若選取的分模線未構成相連段或指定角度造成相鄰頂面退化消失，回傳明確可讀之中文錯誤訊息（禁止靜默返回無變化原實體）。

3. **UI 屬性面板升級（`FreeWebCad/src/ui/LeftPanel/DraftPropertyManager.tsx` [EDIT]）**：
   - 頂部新增三段模式切換按鈕組：**「中性面 (Neutral Plane)」** / **「分模線 (Parting Line)」** / **「階梯拔模 (Step Draft)」**。
   - 在 `PARTING_LINE` 與 `STEP_DRAFT` 模式下動態展開：
     - 拉模方向參照槽位（面／邊／基準軸／基準面）與反轉按鈕；
     - 分模線選取槽位（支援在視埠多選 3D 邊線，或從下拉選單選取分模草圖），並提供「自動沿拉模方向分割側壁 (`allowFaceSplit`)」開關；
     - 拔模側面方向切換（單側 / 雙向對稱 / 雙向非對稱），雙角度輸入框（支持算式 `3+2` 與全域設計變數）；
     - 階梯形式切換（斜面台階 `TAPERED_STEP` / 垂直階梯 `PERPENDICULAR_STEP`）與 Worker 即時半透明預覽。

4. **真實 OCCT WASM 整合與零洩漏測試（`FreeWebCad/src/workers/__tests__/partingLineDraft.occt.test.ts` [NEW]）**：
   - **測試 1（高階分模線草圖分割 + 雙向對稱/非對稱拔模）**：建立 $40\times 20\times 20\text{ mm}$ 長方塊，於前基準面繪製中心／波浪折線草圖作為 `partingSketchId`，執行 `PARTING_LINE` ＋ `allowFaceSplit: true` ＋ `ASYMMETRIC (上 6°, 下 10°)`：
     - 硬斷言分割線把原本 4 側垂直面正確拆分為 8 個傾斜側面（上 4 面 + 下 4 面）；
     - 分模線本身高度斷面面積維持 $40\times 20 = 800\text{ mm}^2$，頂面面積依 $\tan(6^\circ)$ 收縮、底面面積依 $\tan(10^\circ)$ 收縮，且整體保持 `BRepCheck_Analyzer` 合法閉合單體 (`solids === 1`)。
   - **測試 2（非共面階梯分模線 + `STEP_DRAFT`）**：建立帶高低台階特徵的凸台工件，選取橫跨高低兩層邊緣之階梯 3D 分模迴路並切換 `PERPENDICULAR_STEP` vs `TAPERED_STEP` ➔ 硬斷言 `BRepCheck_Analyzer.IsValid_1 === true`、STEP AP214 匯出 re-load 包圍盒一致性 `< 0.1 mm`。
   - **測試 3（回歸兼容 + 零洩漏壓測）**：既有 `NEUTRAL_PLANE` 用例保持 100% 通過；連續執行 `100` 次分模線／階梯拔模運算，驗證 `OCCTScope` 無未釋放殘留。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                    # [EDIT] 擴充 DraftFeature 支援 PARTING_LINE / STEP_DRAFT
│   └── occ.ts                                         # [EDIT] 補齊 BRepFeat_SplitShape_2 / BRepProj_Projection_1 介面
├── workers/cad/
│   ├── operations/
│   │   └── makeDraft.ts                               # [EDIT] 實作分模線分割、局部錨定中性面雙向拔模與階梯台階補面
│   ├── dagFeatureExecutor.ts                          # [EDIT] 傳遞草圖與分模邊線至 makeDraft
│   ├── dagFingerprint.ts                              # [EDIT] 將分模線/雙向/階梯欄位納入指紋計算
│   └── cad.worker.ts                                  # [EDIT] 同步 Draft 即時預覽支援新欄位
├── ui/LeftPanel/
│   └── DraftPropertyManager.tsx                       # [EDIT] 三段拔模模式 UI、分模線槽位與雙向/階梯控制
└── workers/__tests__/
    └── partingLineDraft.occt.test.ts                  # [NEW] 分模線分割、雙向非對稱與階梯拔模 WASM + 零洩漏驗證
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤。
- [ ] `vitest run --pool=forks --no-file-parallelism` 全數通過。
- [ ] `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism` 含 `partingLineDraft.occt.test.ts` 與既有 `draftRibBoolean.occt.test.ts` 全數通過。
- [ ] `vite build` 正式打包零錯誤。
````
