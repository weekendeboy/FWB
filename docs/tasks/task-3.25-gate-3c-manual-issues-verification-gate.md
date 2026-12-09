# Task 3.25：Gate 3.C 手動測試回歸驗證與終局品質放行閘門（四項手動缺陷端到端 E2E 自動化防禦與全流程驗收）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.21 ～ Task 3.24 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.25：Gate 3.C 手動測試回歸驗證與終局品質放行閘門（四項手動缺陷端到端 E2E 自動化防禦與全流程驗收）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：手動測試四大缺陷端到端自動化 E2E 回歸硬斷言、全量系統驗證閘門與 Gate 3.C 終局簽核。
   - **零 C++ 讀取**：嚴格遵守 GEMINI.md 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `docs/tasks/task-3.21-solidworks-navigation-controller-refactor.md`
   - `docs/tasks/task-3.22-solid-face-sketch-attachment-selection.md`
   - `docs/tasks/task-3.23-sketch-profile-mesh-cleanup-and-overlay-fix.md`
   - `docs/tasks/task-3.24-datum-plane-advanced-offset-angle-midplane.md`

---

#### 【核心問題與技術目標】

1. **建立 Playwright E2E 完整回歸驗收測試套件（`manual-issues-regression-gate3c.spec.ts`）**：
   - **測項一：SolidWorks 視埠導覽手感**：
     - 驗證中鍵在實體頂面拖曳旋轉時，相機旋轉中心鎖定於滑鼠命中點，零件不產生偏心離心飛移。
     - 驗證仰角越過頂點時平滑旋轉無萬向鎖死鎖，滾輪縮放以游標為中心不發生 Quaternion 偏轉。
   - **測項二：實體長出面選取與草圖繪製閉環**：
     - 建立一個長方體（Pad 1）。
     - 在視埠中單擊頂部平坦面，驗證浮現 FaceContextToolbar 懸浮工具列。
     - 點擊「草圖繪製」，驗證相機自動正視於該面（Ctrl+8），成功於實體表面建立草圖，繪製圓形並成功二次伸長（Pad 2）。
   - **測項三：成型特徵無藍底殘影與草圖自動隱藏**：
     - 驗證伸長填料完成後，底層草圖自動被標記為隱藏（`isVisible: false`），且視埠中 100% 消除半透明天藍色面片，僅保留乾淨金屬材質 3D 實體。
   - **測項四：進階基準面特徵（平移、夾角旋轉、中性面）**：
     - 驗證從實體表面建立偏移距離 $D=30\text{mm}$ 的平移基準面，且 3D 視埠可見半透明青藍色面網格。
     - 驗證選取面與直邊線，輸入 45 度夾角建立旋轉基準面，並能在該傾斜基準面上直接開草圖建特徵。
     - 驗證選取兩平行面建立中間面（MidPlane）。
2. **五大自我檢查閘門（Self-Check Gate）全數通過**：
   - `tsc --noEmit` 零型別錯誤。
   - `vitest run` 全量單元測試 100% PASS。
   - `npm run test:occt` 真實 OCCT WASM 幾何測試 100% PASS。
   - `npm run test:e2e` 全量 Playwright 端對端測試 100% PASS。
   - `vite build` 生產打包零錯誤。
3. **簽核 `docs/MASTER_PLAN.md` Gate 3.C 里程碑，正式解鎖 Phase 4（Task 4.1）**。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
└── e2e/
    └── manual-issues-regression-gate3c.spec.ts            # [NEW] 手動測試四大缺陷回歸 Playwright E2E 硬斷言測試套件
docs/
└── MASTER_PLAN.md                                         # [EDIT] 簽核 Task 3.21 ～ Task 3.25 (Gate 3.C) 里程碑
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤。
- [ ] `npx vitest run` 單元測試全數通過。
- [ ] `npm run test:occt` 幾何核心測試全數通過。
- [ ] `npx playwright test e2e/manual-issues-regression-gate3c.spec.ts` 全數硬斷言 PASS。
- [ ] `npm run build` 正式打包零錯誤。
- [ ] `docs/MASTER_PLAN.md` 狀態更新完成，正式解鎖 Phase 4（Task 4.1）。
```
