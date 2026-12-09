# Task 3.41：3D 參數化特徵與 DAG 重算全鏈路整合（Pad、Pocket、Revolve、Shell、TNP 拓撲命名保護）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.40 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.41：3D 參數化特徵與 DAG 重算全鏈路整合（Pad、Pocket、Revolve、Shell、TNP 拓撲命名保護）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：將圓錐曲線與 B-Spline 草圖輪廓貫穿至 3D 參數化建模全鏈路（Pad 伸長填料、Pocket 伸長除料、Revolve 旋轉填料/除料、Fillet/Chamfer/Shell 修飾特徵），擴充 TNP 幾何不變量指紋引擎（識別 `ELLIPSE` / `BSPLINE` 邊線與曲面類型）與 DAG 增量重算引擎，確保自由曲面特徵在參數修改與歷史回溯中 100% 穩健水密。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（第 2.1 節 TNP 契約與第 4.3-4.5 節 3D 特徵簽章）
   - `FreeWebCad/src/types/tnp.ts`（幾何指紋契約）
   - `FreeWebCad/src/workers/cad/makePrism.ts`（伸長與除料運算器）
   - `FreeWebCad/src/workers/cad/makeRevol.ts`（旋轉填料與除料運算器）
   - `FreeWebCad/src/workers/cad/makeFilletChamferShell.ts`（圓角倒角薄殼）
   - `FreeWebCad/src/workers/cad/TNPEngine.ts`（拓撲指紋生成與重定位比對器）
   - `FreeWebCad/src/workers/cad/featureToolRegistry.ts`（特徵工具體產生器）
   - `FreeWebCad/src/workers/cad/dagEngine.ts`（DAG 重算調度器）

---

#### 【核心問題與技術目標】

1. **3D 伸長填料與除料相容自由曲線（`makePrism.ts`）**：
   - 支援以橢圓、圓錐曲線或 B-Spline 為外框/內孔的草圖進行 `Pad` 伸長：
     - OCCT `BRepPrimAPI_MakePrism` 生成柱面或自由曲面（`Geom_SurfaceOfLinearExtrusion` / `Geom_BSplineSurface`）。
     - 拔模斜度（Draft Angle）與雙向/對稱伸長支援。
   - 支援以自由曲線輪廓進行 `Pocket` 除料：
     - 在長方體或圓柱體上切出橢圓孔、有機雙曲形狀貫穿孔或 B-Spline 造型盲槽，布林差集 `BRepAlgoAPI_Cut` 運算無破面。
     - 整合 `featureToolRegistry.ts`：除料特徵產生獨立工具體（Tool Body），支援後續陣列與鏡射複製。

2. **3D 旋轉特徵（`makeRevol.ts`）**：
   - 支援以封閉橢圓或 B-Spline 輪廓圍繞草圖中心線或基準軸旋轉生成凸緣環、花瓶曲面或有機旋轉體（`Geom_SurfaceOfRevolution`）。
   - 嚴格跨軸檢查：確保旋轉輪廓不與旋轉軸相交或跨越軸線，若有相交明確拋出友好錯誤。

3. **自由曲線邊線圓角、倒角與薄殼（`makeFilletChamferShell.ts`）**：
   - 支援在橢圓柱面頂部或 B-Spline 側面交界邊線上施加 `Fillet` 圓角與 `Chamfer` 倒角：
     - 處理連續可微邊線鏈（G1-continuous edges），防止曲率奇異點導致崩潰。
   - 薄殼（Shell）：對含橢圓柱或 B-Spline 壁厚之形體執行等距薄殼掏空（`BRepOffsetAPI_MakeThickSolid`），支援指定開口面與無開口封閉中空實體。

4. **TNP 拓撲命名保護指紋引擎深化（`TNPEngine.ts` & `types/tnp.ts`）**：
   - 在 `TopoFingerprint` 擴充邊線曲線型別：
     - `curveType`: `'LINE' | 'CIRCLE' | 'ELLIPSE' | 'HYPERBOLA' | 'PARABOLA' | 'BSPLINE' | 'OTHER'`。
     - 利用 OCCT `BRepAdaptor_Curve` 精確識別曲線類別，計算精確長度、曲率極值點與重心。
   - 擴充面類型指紋：
     - `surfaceType`: `'PLANE' | 'CYLINDER' | 'CONE' | 'SPHERE' | 'TORUS' | 'BSPLINE_SURFACE' | 'REVOLUTION' | 'OTHER'`。
     - 利用 `BRepAdaptor_Surface` 識別自由曲面類型，結合表面積、法向積分與外圍邊線指紋摘要。
   - 驗證下游依賴穩健性：當上游草圖微調長半徑或 B-Spline 控制點時，下游特徵（如對頂面施加的圓角或在側面開孔的草圖附著面）能透過 `findMatchingSubShape` 以 `confidence >= 0.85` 穩定重定位，拓撲不跳號。

5. **WASM 整合測試套件（`conicsAndBSpline3DFeaturesAndTNP.occt.test.ts`）**：
   - 新建 `FreeWebCad/src/workers/__tests__/conicsAndBSpline3DFeaturesAndTNP.occt.test.ts`：
     - 測試 1：橢圓草圖伸長 Pad 生成實體，計算體積與理論公式 $V = \pi \cdot a \cdot b \cdot H$ 比對誤差 $< 0.1\%$。
     - 測試 2：在長方體上以 B-Spline 封閉草圖進行 Pocket 貫穿切除，實體體積減少且拓撲包含合法 B-Spline 側面。
     - 測試 3：旋轉草圖中之偏置橢圓生成旋轉環體。
     - 測試 4：對橢圓柱頂邊施加 Fillet 圓角，驗證生成合法過渡曲面且水密。
     - 測試 5：TNP 穩定性測試：建立 Pad(橢圓) -> Fillet(頂圓弧邊) -> 修改草圖長半徑，重算 DAG 驗證 Fillet 特徵成功附著且無依賴斷鏈報錯。
     - 測試 6：500 次 DAG 增量重算長跑，確認無 WASM 記憶體洩漏。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── tnp.ts                                              # [EDIT] 擴充 ELLIPSE, BSPLINE 等曲線與自由曲面指紋型別
├── workers/
│   ├── cad/
│   │   ├── makePrism.ts                                    # [EDIT] 支援圓錐曲線與 B-Spline 之 Pad 伸長與 Pocket 除料
│   │   ├── makeRevol.ts                                    # [EDIT] 支援圓錐曲線與 B-Spline 之 Revolve 旋轉造型
│   │   ├── makeFilletChamferShell.ts                       # [EDIT] 支援自由曲面邊線圓角倒角與薄殼
│   │   ├── TNPEngine.ts                                    # [EDIT] 拓撲指紋引擎支援圓錐曲線與 B-Spline 邊線/曲面識別
│   │   └── featureToolRegistry.ts                          # [EDIT] 工具體產生器支援圓錐曲線與 B-Spline 特徵體
│   └── __tests__/
│       └── conicsAndBSpline3DFeaturesAndTNP.occt.test.ts   # [NEW] 3D 特徵造型、TNP 指紋追蹤與 DAG 重算 WASM 整合測試
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過。
- [ ] `npm run test:occt` 通過（含 `conicsAndBSpline3DFeaturesAndTNP.occt.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
