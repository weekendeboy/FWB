# Task 3.42：Gate 3.F 圓錐曲線與自由曲線全量驗收閘門（端到端 Playwright E2E 硬斷言、品質閘門與解鎖 Phase 4）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.37 ～ Task 3.41 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.42：Gate 3.F 圓錐曲線與自由曲線全量驗收閘門（端到端 Playwright E2E 硬斷言、品質閘門與解鎖 Phase 4）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：`Task 3.37 ～ Task 3.41` 全體圓錐曲線與 B-Spline 功能端到端 Playwright E2E 硬斷言自動化防禦測試建置、全量 5 大品質驗證閘門執行與 `docs/MASTER_PLAN.md` Gate 3.F 終局放行簽核，正式解鎖 Phase 4（Task 4.1）。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `docs/tasks/task-3.37-conics-bspline-geometry-and-occt-wireface.md`
   - `docs/tasks/task-3.38-conics-bspline-planegcs-constraints-and-dof.md`
   - `docs/tasks/task-3.39-conics-bspline-drawing-tools-and-ui.md`
   - `docs/tasks/task-3.40-conics-bspline-trim-offset-and-dxf-svg-io.md`
   - `docs/tasks/task-3.41-conics-bspline-3d-features-dag-and-tnp.md`
   - `FreeWebCad/e2e/audit-issues-regression-gate3e.spec.ts`

---

#### 【核心問題與技術目標】

1. **新建 Gate 3.F 端到端 Playwright E2E 驗收測試套件（`FreeWebCad/e2e/conics-bspline-gate3f.spec.ts`）**：
   以真實瀏覽器 UI 操作、視埠滑鼠互動與 Store/Geometry/BoundingBox 硬斷言覆蓋下列核心測項：
   - **測項 1（橢圓繪製、約束標註與 3D 伸長成型）**：
     - 在前基準面上以 `EllipseTool` 繪製橢圓，對長短軸標註驅動尺寸並固定中心；
     - 點擊 ConfirmationCorner 綠勾確認，執行 `Pad` 伸長 20mm，硬斷言視埠生成合法實體網格，包圍盒 $X, Y, Z$ 尺寸與橢圓長短軸精確匹配。
   - **測項 2（橢圓弧與拋物線草圖閉合成面）**：
     - 以 `PartialEllipseTool` 繪製半橢圓弧，用 `LineTool` 連接兩端點閉合；
     - 硬斷言自動捕獲 `COINCIDENT` 鎖點，執行 `Pad` 成功產出 3D 半橢圓柱。
   - **測項 3（B-Spline 控制多邊形互動、動態拖曳與除料 Pocket）**：
     - 以 `BSplineTool` 連續點擊 4 點建立 3 階 B-Spline，在畫布拖曳控制點握把，硬斷言曲線形狀即時重算；
     - 在長方體上以 B-Spline 封閉輪廓執行 `Pocket (Through All)`，硬斷言成功挖出平滑自由曲面貫穿孔。
   - **測項 4（PowerTrim 修剪自由曲線與成面）**：
     - 繪製交叉之直線與橢圓，使用 `PowerTrimTool` 劃過外側橢圓段；
     - 硬斷言橢圓無損轉為橢圓弧且端點重合，閉合輪廓可順利成面。
   - **測項 5（DXF 與 SVG 進階格式往返）**：
     - 匯入含 AutoCAD `ELLIPSE` 與 `SPLINE` 之 DXF 檔案，驗證視埠草圖正確渲染；
     - 匯出再匯入，驗證幾何偏差 $< 0.01\text{mm}$。
   - **測項 6（DAG 參數聯動重算與 TNP 拓撲保護）**：
     - 對橢圓實體頂邊施加 `Fillet` 圓角，隨後雙擊前置草圖修改長半徑（40 ➔ 60）；
     - 確認草圖後，硬斷言 3D DAG 自動重算成功，下游 Fillet 圓角穩定附著，無 TNP 拓撲斷鏈或報錯。

2. **執行專案全量 5 大品質驗證閘門（嚴禁任何測試跳過或放寬斷言）**：
   - `npx tsc --noEmit`（零型別錯誤）
   - `npx vitest run`（全量單元測試 100% PASS）
   - `npm run test:occt`（全量真實 OCCT WASM 測試 100% PASS）
   - `npm run test:e2e`（全量 Playwright E2E 測試 100% PASS，含 Gate 3.C、Gate 3.D、Gate 3.E、Gate 3.F）
   - `npm run build`（Vite 正式生產打包零錯誤）

3. **更新 `docs/MASTER_PLAN.md` 勾選 `Task 3.37 ～ Task 3.42` 並完成 Gate 3.F 放行簽核，正式解鎖 Phase 4（Task 4.1）**。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
└── e2e/
    └── conics-bspline-gate3f.spec.ts                       # [NEW] Gate 3.F 圓錐曲線與 B-Spline 端到端驗收 Playwright 套件
docs/
└── MASTER_PLAN.md                                          # [EDIT] 勾選 Task 3.37 ～ Task 3.42 並簽核 Gate 3.F 正式解鎖 Phase 4
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤。
- [ ] `npx vitest run` 全數通過。
- [ ] `npm run test:occt` 全數通過。
- [ ] `npm run test:e2e` 全數 PASS（含 `conics-bspline-gate3f.spec.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
- [ ] `docs/MASTER_PLAN.md` 完成 `Task 3.37 ～ Task 3.42` 勾選與 Gate 3.F 放行簽核，正式解鎖 Phase 4（Task 4.1）。
```
