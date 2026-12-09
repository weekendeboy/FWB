# Task 3.45：工程標準螺紋孔精靈 (`Hole` Feature) — 沉頭孔、皿頭孔、ISO 公制螺紋與鑽孔尖角

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.44 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.45：工程標準螺紋孔精靈 (`Hole` Feature) — 沉頭孔、皿頭孔、ISO 公制螺紋與鑽孔尖角

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：實作工業級工程標準異型孔與螺紋孔精靈（Hole Wizard），對應 FreeCAD `PartDesign::Hole`，支援簡單直孔、沉頭孔（Counterbore）、皿頭孔（Countersink）、ISO 公制標準螺紋查表（M2～M24 粗牙與細牙）、鑽孔底部尖角（118° / 135° / 平底）與螺紋退刀槽/幾何表現。
2. **精準點讀 C++ 參考庫（僅允許開啟下列 2 個檔案，嚴禁全庫搜尋）**：
   - `FreeCAD-main/src/Mod/PartDesign/App/FeatureHole.h`
   - `FreeCAD-main/src/Mod/PartDesign/App/FeatureHole.cpp`（重點點讀 `Hole::execute` 與 `makeThread`）
3. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律與 `OCCTScope` RAII 管理）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（第 4.3–4.5 節 `BRepPrimAPI_*` 與第 5 節記憶體規範）
   - `FreeWebCad/src/types/features.ts` & `FreeWebCad/src/types/occ.ts`
   - `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` & `dagFingerprint.ts` & `cad.worker.ts`
   - `FreeWebCad/src/workers/cad/operations/booleanOps.ts` & `makeTransform.ts`

---

#### 【核心問題與技術目標】

1. **ISO 標準螺紋與異型孔規格資料契約（`src/types/features.ts` & `src/utils/holeStandards.ts`）**：
   - 擴充 `FeatureType`：`... | 'HOLE'`。
   - 新增 `HoleFeature` 介面：
     - `sketchId?: string`（可選 2D草圖：自動抓取草圖內所有 `POINT` 圖元與非建構幾何 `CIRCLE`/`ARC` 圓心作為多孔陣列座標）
     - `placementPoints?: Array<{ point: Vector3D; normal: Vector3D }>`（可選直接點選 3D 表面座標或 `DATUM_POINT` 定位，實現多點快速異型孔）
     - `holeCutType`: `'NONE' | 'COUNTERBORE' | 'COUNTERSINK'`（簡單直孔 / 內六角沉頭孔 / 錐形皿頭孔）
     - `threadStandard`: `'NONE' | 'ISO_METRIC_COARSE' | 'ISO_METRIC_FINE'`
     - `threadSize?: string`（例如 `'M3'`, `'M4'`, `'M5'`, `'M6'`, `'M8'`, `'M10'`, `'M12'`, `'M16'`, `'M20'`, `'M24'`）
     - `fitType?: 'CLOSE' | 'NORMAL' | 'LOOSE'`（通孔配合等級，或 `threaded: true` 時自動套用底孔徑）
     - `diameter: number`（主孔徑 mm）
     - `depthType`: `'DIMENSION' | 'THROUGH_ALL'`
     - `depth: number`（主孔有效柱深 mm）
     - `holeCutDiameter?: number`（沉頭外徑或皿頭外徑 mm）
     - `holeCutDepth?: number`（沉頭深度 mm）
     - `holeCutAngle?: number`（皿頭錐角 deg，標準 ISO 為 `90°`，美標為 `82°`）
     - `drillPoint`: `'FLAT' | 'ANGLED'`（平底 180° 或麻花鑽角）
     - `drillPointAngle: number`（預設 `118°`，不鏽鋼常用 `135°`）
     - `threaded: boolean`（是否啟用攻牙內螺紋標記）
     - `modelThreadRelief?: boolean`（是否以同軸螺旋/環槽幾何紋理表現實際 3D 螺紋牙型；預設為輕量裝飾紋理/特徵元資料標記以免面數爆炸，可選開啟真 3D 牙槽切除）
     - `threadPitch?: number`、`threadDepth?: number`、`isReversed?: boolean`
   - 新建純 TypeScript 標準規格表 `FreeWebCad/src/utils/holeStandards.ts`，收錄 `M2` ～ `M24` 粗細牙完整數值（公稱直徑、螺距 Pitch、底孔徑 Tap Drill、Close/Normal/Loose 通孔徑、ISO 4762 沉頭外徑/沉頭深、ISO 10642 皿頭外徑/角度），提供公式推算與反查 API。

2. **OCCT WASM 異型孔幾何建構器（`FreeWebCad/src/workers/cad/operations/makeHole.ts`）**：
   - 使用已於 `opencascade.wasm` 驗證之精確 API，於單一迴轉軸局部座標系建構乾淨無微碎面之單孔切削工具體（Tool Body）：
     - 方法 A（迴轉輪廓法，推薦產生單一乾淨面拓撲）：依孔類型與參數在軸向剖面 $(r, z)$ 建構右半封閉折線輪廓（含頂部過切削安全裕度 $+0.5\text{mm}$ 防共面零接觸問題 ➔ 沉頭階梯或皿頭斜角 ➔ 主孔內壁 ➔ 若為 `ANGLED` 則沿 $\tan(\theta_{\text{tip}}/2)$ 斜切至軸心底尖），透過 `BRepBuilderAPI_MakeEdge_3` + `BRepBuilderAPI_MakeWire_1` + `BRepBuilderAPI_MakeFace_15` 成面後呼叫 `new oc.BRepPrimAPI_MakeRevol_1(profileFace, holeAx1, 2 * Math.PI, false)`（實測可同時產出圓柱孔壁、皿頭圓錐面或 118° 鑽尖錐面）。
     - 方法 B（組合體法作為回退/複核）：組合 `BRepPrimAPI_MakeCylinder_3(ax2, R, H)` 與 `BRepPrimAPI_MakeCone_3(ax2, R, 0, tipH)`，經 `fuseShapes` 合併為單一切削體。
     - 若開啟 `modelThreadRelief: true` 且孔徑 $\ge 2\text{mm}$，沿螺紋有效深度生成三角環形溝槽陣列或螺旋切割，保留裝飾/實體螺紋兩種模式。
   - **多孔位置支援與陣列工具體融合**：
     - 針對草圖所有定位圓心/點位置複製平移/旋轉切削工具體（`BRepBuilderAPI_Transform_2`），將全部孔位合併成一個複合切削工具體 `holeToolShape`，存入 `featureToolRegistry`（`setFeatureTool(hole.id, 'CUT', toolCopy)`）以供後續 `LINEAR_PATTERN` / `CIRCULAR_PATTERN` / `MIRRORED` 直接陣列複製孔特徵！
     - 呼叫 `cutShapes(oc, currentSolid, holeToolShape, scope)`（含 `SimplifyResult` 與 `unifySameDomain`）完成最終切除。
     - **零洩漏規範**：所有 `gp_Pnt_3`, `gp_Dir_4`, `gp_Ax1_2`, `gp_Ax2_3`, `gp_Trsf_1`, `BRepPrimAPI_MakeRevol_1`, `BRepPrimAPI_MakeCone_3` 100% 納入 `OCCTScope`。

3. **Worker DAG、預覽與 TNP 整合（`DAGEngine.ts`, `dagFeatureExecutor.ts`, `dagFingerprint.ts`, `cad.worker.ts`）**：
   - 更新 `dagFingerprint.ts` 建立 `HOLE` 對草圖/支撐面及前序實體的依賴與指紋。
   - 更新 `cad.worker.ts` 新增 `HOLE` 即時預覽網格產出（黃色半透明預覽呈現在主體上鑽出的孔或切削輪廓）。

4. **UI 入口與工程螺紋孔屬性面板（`CommandManager.tsx`, `PropertyManager.tsx`, `HolePropertyManager.tsx`）**：
   - 於 `CommandManager.tsx` Features 分頁「除料」旁新增 **「螺紋孔精靈 (Hole)」** 按鈕。
   - 新建 `FreeWebCad/src/ui/LeftPanel/HolePropertyManager.tsx`：
     - 動態繪製孔型 2D 剖面 SVG 圖示（清楚標示沉頭深/徑、皿頭角、主孔深與鑽尖 118°）。
     - 支援一鍵選擇標準（如 ISO 公制粗牙 `M6`），自動聯動填入建議通孔/底孔/沉頭/皿頭參數；亦支援手動公式輸入（整合 `parseMathExpression` + 全域變數）。
     - 支援點選草圖定位點或切換 3D 表面直接點選打孔座標，並於 `FeatureManagerTree.tsx` 支援雙擊 `HOLE` 特徵重新編輯與消費定位草圖自動隱藏。

5. **單元與真實 OCCT WASM 測試（`holeWizard.test.ts` & `holeWizard.occt.test.ts`）**：
   - 測試 M6 / M10 沉頭孔與皿頭孔體積扣減與幾何公式 $V_{\text{cut}}$ 誤差 $< 0.2\%$；驗證 118° 鑽尖底部產生合法圓錐面 (`GeomAbs_Cone`)；驗證多孔草圖一次切除 4 孔；驗證 `HOLE` 後接 `LINEAR_PATTERN` 正確陣列 3 排螺紋孔且 `OCCTScope` 零洩漏。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                         # [EDIT] 新增 HOLE 與 HoleFeature 型別契約
│   └── occ.ts                                              # [EDIT] 補齊 BRepPrimAPI_MakeCone / ShapeUpgrade_UnifySameDomain 強型別
├── utils/
│   ├── holeStandards.ts                                    # [NEW] ISO M2~M24 粗細牙與沉頭/皿頭工程標準查表與公式庫
│   └── __tests__/
│       └── holeWizard.test.ts                              # [NEW] 工程標準規格計算與 Hole 參數驗證單元測試
├── workers/
│   ├── cad/
│   │   ├── operations/
│   │   │   └── makeHole.ts                                 # [NEW] 簡單孔/沉頭孔/皿頭孔/鑽尖與螺紋孔 OCCT 建構器
│   │   ├── dagFeatureExecutor.ts                           # [EDIT] 新增 HOLE 特徵執行與 toolCopy 註冊
│   │   ├── dagFingerprint.ts                               # [EDIT] 新增 HOLE 依賴圖與指紋計算
│   │   └── cad.worker.ts                                   # [EDIT] 新增 HOLE 特徵即時預覽
│   └── __tests__/
│       └── holeWizard.occt.test.ts                         # [NEW] 沉頭/皿頭/鑽尖/陣列孔真實 OCCT WASM 整合與洩漏測試
└── ui/
    ├── CommandManager/CommandManager.tsx                   # [EDIT] 新增「螺紋孔精靈 (Hole)」指令按鈕
    └── LeftPanel/
        ├── PropertyManager.tsx                             # [EDIT] 路由 HOLE -> HolePropertyManager
        └── HolePropertyManager.tsx                         # [NEW] 異型孔與螺紋孔精靈專屬屬性面板 (含 SVG 動態剖面示意圖)
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過（含 `holeWizard.test.ts`）。
- [ ] `npm run test:occt` 通過（含 `holeWizard.occt.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
