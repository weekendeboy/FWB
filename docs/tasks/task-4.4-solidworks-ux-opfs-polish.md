/goal 完善 SolidWorks 全域快捷鍵體系 (S 快捷輪盤/Space 視向方塊/Ctrl+8/D 確認瞬移)、OPFS 地端防崩潰背景自動備份 (BackupManager.ts)、.FCStd 第二層參數映射與全系統端到端驗收
<!-- 指定執行模型：3.8 Low | 前置依賴任務：Task 4.3 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **開工必讀**：先讀 `docs/INDEX.md`，再依行號地圖點讀 `docs/ARCHITECTURE_MAPPING.md` 第 1.3 節（SolidWorks 佈局規格）與第 1.1 節（`io/` 與 `utils/hotkeys.ts` 規格）。
- **C++ 讀取限制**：本任務為 UI/UX 快捷鍵拋光、OPFS 本地儲存與全系統驗收，指定模型為 `3.8 Low`。**嚴格執行「零 C++ 讀取」鐵律**，嚴禁開啟或讀取任何 C++ 原始碼檔案。
- **既有實作盤點（勿重複新建）**：
  - `FreeWebCad/src/utils/hotkeys.ts` **已實作**（含 `S`、`Space`、`D`、`Enter`、`Esc`、`Delete`、`Ctrl+N/A/C/X/V/Z/Y` 與輸入焦點隔離）。
  - `FreeWebCad/src/viewport/HeadsUpViewToolbar.tsx` **已內建** `isOrientationDialogOpen` 視角方位面板。
  - `FreeWebCad/src/viewport/ConfirmationCorner.tsx` **已支援** `confirmationCornerPos`（`D` 鍵瞬移確認角落）。
  - **真正缺口**：`ShortcutPalette.tsx`（`S` 鍵快顯 UI 尚未渲染）、`io/opfs/BackupManager.ts`、`io/opfs/StorageQuota.ts`、`io/fcstd/ParametricMapper.ts`。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// SolidWorks 經典快捷鍵定義 (ARCHITECTURE_MAPPING 第 1.1, 1.3 節)
// S      : 游標位置彈出快捷工具列 (Shortcut Bar)
// Space  : 視角方位視窗 (Orientation Dialog / View Cube)
// Ctrl+8 : 正視於目前選定之基準面或實體平面 (Normal To)
// D      : 將視埠右上角確認角落 (綠勾 ✓ / 紅叉 ✗) 瞬移至滑鼠游標旁
// F      : 縮放至最適大小 (Zoom to Fit)
// Esc    : 取消當前指令 / 退出當前選取
// Enter  : 確認當前 PropertyManager 參數並執行
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄。

1. **SolidWorks 全域快捷鍵系統整合（盤點更新）**：
   - `[EDIT] FreeWebCad/src/utils/hotkeys.ts`（已存在）：確認新增組裝模式快捷鍵情境，不破壞既有草圖/3D 階梯式 `Esc` 與 `D` 鍵二次確認。
   - `[NEW] FreeWebCad/src/ui/Dialogs/ShortcutPalette.tsx`（`S` 鍵快顯輪盤）：
     - 訂閱 `useUIStore.shortcutBarVisible` 與游標位置，以游標為中心彈出 2x4 網格之半透明膠囊工具列，並掛載至 `App.tsx`。
     - **語意情境感知**：草圖模式下顯示草圖工具（尺寸、線、矩形、修剪、圓）；模型模式下顯示特徵工具（伸長、除料、圓角、倒角、基準面）；組裝模式下顯示插入組件、標準結合、干涉檢查。
   - `[EDIT] FreeWebCad/src/viewport/HeadsUpViewToolbar.tsx`（可重構抽離為 `OrientationDialog.tsx`）：
     - 已實作 `Space` 鍵切換 `isOrientationDialogOpen`；補齊 6 個正交視圖、等角／不等角與「正視於」快捷互動驗收。
   - `[EDIT] FreeWebCad/src/viewport/ConfirmationCorner.tsx`（已支援 `confirmationCornerPos`）：
     - 驗證 `D` 鍵瞬移確認角落與二次按 `D` 提交於組裝結合模式亦正常運作。

2. **OPFS 地端防崩潰背景自動備份 (BackupManager)**：
   - `[NEW] FreeWebCad/src/io/opfs/BackupManager.ts`：
     - 利用瀏覽器原生地端檔案系統 API（`navigator.storage.getDirectory()`）。
     - 每當特徵樹發生任何有效變更（Debounce 500ms），在背景以二進位流寫入 OPFS 專屬備份檔案 `autosave.wcad`。
     - 網頁重啟或崩潰刷新時，自動檢測 OPFS 備份檔；若存在未保存變更，彈出「檢測到未儲存之崩潰備份，是否還原？」提示。
   - `[NEW] FreeWebCad/src/io/opfs/StorageQuota.ts`：
     - 監控瀏覽器儲存配額（`navigator.storage.estimate()`），在狀態列或設定對話框顯示快取佔用比例。

3. **.FCStd 第二層參數化映射 (ParametricMapper)**：
   - `[NEW] FreeWebCad/src/io/fcstd/ParametricMapper.ts`：
     - 將 FreeCAD `.FCStd` 內的標準草圖 (`Sketcher::SketchObject`) 圖元與約束轉換為原生 `SketchEntity` 與 `SketchConstraint`。
     - 將標準特徵 (`PartDesign::Pad`、`PartDesign::Pocket`、`PartDesign::Fillet`) 轉換為原生 `FeatureNode`，實現從靜態 `.brp` 檢視晉升為**完全可雙擊重新編輯尺寸參數的動態模型**。

4. **全系統整合與端到端驗收 (E2E Integration)**：
   - 整合所有 UI 分區、Worker 求解、3D 視埠與檔案交換，完成專案最高標準交付。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. 全域快捷鍵測試：在視埠中實際按下 `S`、`Space`、`Ctrl+8`、`D`、`F`、`Esc`，確認視窗無報錯且行為完全符合 SolidWorks 操作手感。
2. OPFS 崩潰恢復模擬：隨機建立 3 道特徵後強制重新載入頁面，驗證自動彈出備份還原視窗且模型完整復原。
3. 進入前端工程目錄執行編譯與測試驗證（Windows PowerShell 5.1，依 `GEMINI.md` 附錄使用內建 Node）：
   ```powershell
   cd FreeWebCad
   .\node-v24.21.0-win-x64\node.exe node_modules\typescript\bin\tsc --noEmit
   .\node-v24.21.0-win-x64\node.exe node_modules\vitest\vitest.mjs run
   .\node-v24.21.0-win-x64\node.exe node_modules\vite\bin\vite.js build
   ```
4. 確認 0 Errors、0 Warnings，且所有 TypeScript 宣告無殘留 `any`。
5. 驗證通過後，將 `docs/MASTER_PLAN.md` 中的 `[ ] Task 4.4` 更新為 `[x] Task 4.4`。
6. **止損機制**：若遇 OPFS API 權限或快捷鍵衝突問題連續 2 次無法排除，立即停手向使用者報告。
