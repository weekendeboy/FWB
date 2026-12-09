# Task 2.13：階段二終局聯合驗證閘門、複查清單 100% 簽核與文件同步（正式解鎖 Phase 3）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.10, Task 2.11, Task 2.12 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.13：階段二終局聯合驗證閘門、複查清單 100% 簽核與文件同步（正式解鎖 Phase 3）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：全量測試執行驗證 + 階段三前複查清單（`PHASE3_PRECHECK_AGENT_CHECKLIST.md`）逐項實證簽核 + 架構與計畫文件同步。
   - **零 C++ 讀取**：本任務**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`
   - `docs/PHASE3_PRECHECK_AGENT_CHECKLIST.md`（全檔讀取，準備逐項核對填寫實證並將所有 `[ ]` 轉為 `[x]`）
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/ISSUES_AND_SOLUTIONS.md`（重點閱讀第 2.6 節草圖成面容差描述與草圖診斷章節）
   - `docs/MASTER_PLAN.md`（重點閱讀 Phase 2 任務清單與 Gate 2 狀態）

---

#### 【任務目標與執行步驟】

##### 1. 執行階段二全量自動化驗證套件（Gate 2.A / 2.B / 2.C 實證收集）
於 `FreeWebCad/` 目錄下依序執行並記錄輸出結果：
1. `npx tsc --noEmit`（確認 0 型別錯誤）
2. `npx vitest run`（確認所有單元測試檔案與測試案例 100% 通過，記錄總測試數與耗時）
3. `npm.cmd run test:occt`（確認包含 `advancedSketchContours.occt.test.ts` 在內的所有真實 OCCT WASM 測試 100% 通過，記錄總測試數與耗時）
4. `npx vite build`（確認正式打包 0 錯誤）
5. 靜態防退化掃描：
   - 確認 `src/types/sketch.ts` 之 `SketchEntityType` 嚴格維持 `'POINT' | 'LINE' | 'CIRCLE' | 'ARC' | 'SLOT'` 五大基底型別。
   - 確認主執行緒 UI 層（`src/ui/`、`src/viewport/`、`src/store/`）零直接 import `opencascade.js` 或 `@salusoft89/planegcs`。
   - 確認 `src/` 下零 `any`、零 `@ts-ignore`、零 `@ts-expect-error`。

##### 2. `[EDIT]` `docs/PHASE3_PRECHECK_AGENT_CHECKLIST.md`（全數清零簽核）
- 根據 `Task 2.10`、`Task 2.11`、`Task 2.12` 的實作與測試結果，逐節更新 `docs/PHASE3_PRECHECK_AGENT_CHECKLIST.md`：
  - **第 2 節（2.1 / 2.2 / 2.3）**：將 `ON_ENTITY`、`QUADRANT`、切線弧測試、正多邊形測試與 Polyline 測試更新為 `[x]` 與 `PASS`，附上對應檔案行號與 `snapAndChamferGate2A.test.ts` 測試名稱。
  - **第 3 節（3.1 / 3.2 / 3.3）**：將倒角 `ANGLE_DISTANCE`、原子回滾、`SLOT` 運動學測試、2D `Rows × Columns` 線性陣列與 OCCT 成面測試更新為 `[x]` 與 `PASS`，附上 `pattern2dAndSlotGate2B.test.ts` 與 `advancedSketchContours.occt.test.ts` 實證。
  - **第 4 節（4.1 / 4.2 / 4.3 / 4.4）**：將一鍵清理確認預覽、Driven 切回 Driving 收斂預檢、按鍵隔離測試与階梯式 `Esc` 測試更新為 `[x]` 與 `PASS`，附上 `sketchHotkeysAndDrivenGate2C.test.ts` 實證。
  - **第 5.1 節（24 項歷史問題防迴歸表）**：將 #9、#15、#16、#22、#24 全數更新為 `[x] PASS`。
  - **第 6.3 節（OCCT 成面與拓撲轉換契約）**：將進階輪廓成面測試與建構幾何過濾更新為 `[x] PASS`。
  - **第 7 節（自動化測試覆蓋率總表）**：將 7.1、7.2、7.3 所有 `PARTIAL` / `MISSING` 更新為 `[x] PASS`。
  - **第 8 節（Gate 2.A / Gate 2.B / Gate 2.C 最終放行簽核）**：將三大閘門所有核取方塊更新為 `[x]`，並將總體判定更新為 **`PASS — 獲准進入階段三（Phase 3：Task 3.1）`**。
  - **第 9 節（10 項開放風險清單）**：逐一填寫完畢對應的修復實證並標記為 `RESOLVED`。

##### 3. `[EDIT]` `docs/ISSUES_AND_SOLUTIONS.md`
- 統一第 2.6 節中關於 2D/3D 端點閉合容差的敘述為 **`1e-3 mm`（`1e-6` 平方距離）**，消除與 `TopologyBuilder.ts` 實作的文字落差。
- 新增 `Task 2.10 ～ Task 2.12` 修復紀錄摘要（`QUADRANT` 雙約束鎖定、倒角正弦定理 `ANGLE_DISTANCE`、2D 矩陣陣列無閉環約束鏈、以及 `Driven -> Driving` 衝突預檢回滾）。

##### 4. `[EDIT]` `docs/ARCHITECTURE_MAPPING.md`
- 於前端目錄骨架與資料契約章節同步補齊：
  - `LinearPatternConfig` 的雙方向（Direction 2：`dir2X`、`dir2Y`、`count2`、`spacing2`）欄位。
  - `SnapType` 新增之 `'ON_ENTITY' | 'QUADRANT'`。
  - 新增之測試檔案清單（`snapAndChamferGate2A.test.ts`、`pattern2dAndSlotGate2B.test.ts`、`advancedSketchContours.occt.test.ts`、`sketchHotkeysAndDrivenGate2C.test.ts`）。

##### 5. `[EDIT]` `docs/MASTER_PLAN.md`
- 在階段二（Phase 2）區段補入 `Task 2.10` ～ `Task 2.13` 並標記為 `[x]` 完成，正式宣告 Gate 2.A / 2.B / 2.C 全數通過，解鎖階段三 `Task 3.1`。

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】

宣告任務完成前，必須實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**。
2. `npx vitest run`：全數通過。
3. `npm.cmd run test:occt`：全數通過。
4. `npx vite build`：正式環境打包 **0 errors**。
5. `docs/PHASE3_PRECHECK_AGENT_CHECKLIST.md` 內 Gate 2.A / 2.B / 2.C 核取方塊 **100% 為 `[x]`（0 個未勾選 `[ ]`）**。
```
