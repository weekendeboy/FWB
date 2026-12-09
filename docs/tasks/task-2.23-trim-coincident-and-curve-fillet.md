# Task 2.23：Power Trim 智慧交點切割與自動重合、單擊最近邊修剪、圓弧圓角倒角與局部回滾防護

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.21, Task 2.22 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.23：Power Trim 智慧交點切割與自動重合、單擊最近邊修剪、圓弧圓角倒角與局部回滾防護

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：草圖拓撲修剪幾何計算、曲線過渡圓角求解與容錯防護任務。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、架構邊界與自我檢查閘門）
   - `test-reports/phase2-audit/FAILURE_REGISTER.md`（Issue 3, 4, 5, 8 根因定位）
   - `test-reports/phase2-audit/WAVE2_EXTRAPOLATION_AUDIT.md`（DEF-06, DEF-07, DEF-09, DEF-10, DEF-14 精確診斷）
   - `FreeWebCad/src/viewport/tools/PowerTrimTool.ts`（修剪工具）
   - `FreeWebCad/src/viewport/tools/ExtendSplitTool.ts`（延伸與分割工具）
   - `FreeWebCad/src/viewport/tools/FilletChamferTool.ts`（草圖圓角與倒角工具）
   - `FreeWebCad/src/ui/LeftPanel/FilletPropertyPanel.tsx`（圓角倒角屬性面板）
   - `FreeWebCad/src/ui/LeftPanel/PatternPropertyPanel.tsx`（陣列屬性面板）

---

#### 【核心問題與技術目標】
1. **解決 DEF-06 (Issue 4 修剪完端點不會自動重合)**：
   - 目前使用 Power Trim 劃過相交圖元時，圖元被切割成兩段，但相交切割點處未自動建立 `COINCIDENT` 重合約束（或在兩圖元間建立 `POINT_ON_CURVE`），導致看似閉合的輪廓在幾何拓撲上是破裂的，後續無法成面（MakeFace 漏水）。
   - **目標**：切割圖元時，於新生交點端點自動為兩圖元注入 `COINCIDENT` 約束。
2. **解決 DEF-07 (Issue 5 修剪不能單擊剪最近邊 Trim to Closest)**：
   - 目前修剪工具僅支援滑鼠拖曳劃線（Power Trim Drag Stroke），若使用者在圖元上單擊（Click），工具沒有觸發單擊拾取與求最近交點裁切邏輯。
   - **目標**：支援 SolidWorks 標準「修剪至最近端（Trim to Closest）」單擊模式：滑鼠點擊圖元某側時，自動向兩側尋找最近交點，將點擊所在區間的線段剔除，保留剩餘線段並在端點加上重合約束。
3. **解決 DEF-09 (Issue 8 直線+圓弧、圓弧+圓弧無法圓角倒角)**：
   - 目前 `FilletChamferTool.ts` 僅支援 `LINE + LINE`，當點選直線與圓弧或兩條圓弧時，幾何求解器直接回傳 null。
   - **目標**：實作任意 2D 曲線（Line-Line, Line-Arc, Arc-Arc）通用圓角演算法：計算等距曲線交點求得圓心 $O_f$，求垂足得切點 $P_1, P_2$，截斷原曲線並置入圓角圓弧，自動附帶 2 個相切與 2 個端點重合約束。
4. **解決 DEF-10 & DEF-14 (Issue 3 消除全域連坐回滾)**：
   - 目前在 `FilletPropertyPanel` 與 `PatternPropertyPanel` 中，只要執行完特徵後的求解狀態回傳 `OVER_CONSTRAINED`，面板一律觸發全域回滾（`undo`），導致即使圓角自身約束完全合法，卻因為草圖其他無關角落原有的過定義而被瞬間抹除。
   - **目標**：實施「差量回滾防護（Differential Rollback Guard）」：只有在本次操作後，衝突約束數量增加（`afterCount > beforeCount`）時才判定為本次操作造成衝突並回滾。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── viewport/
│   ├── tools/
│   │   ├── PowerTrimTool.ts                               # 支援單擊 Trim to Closest 與新生端點自動 COINCIDENT
│   │   ├── ExtendSplitTool.ts                             # 延伸相交端點自動 COINCIDENT 補齊
│   │   ├── FilletChamferTool.ts                           # 支援 Line+Arc、Arc+Arc 曲線圓角倒角
│   │   └── __tests__/
│   │       ├── powerTrimTool.test.ts                      # 單擊最近修剪與重合約束自動注入測試
│   │       └── filletChamferTool.test.ts                  # 直線+圓弧、圓弧+圓弧圓角單元測試
│   └── SketchOverlay.tsx                                  # 確保 PowerTrimTool 單擊與拖曳事件正確分發
└── ui/
    └── LeftPanel/
        ├── FilletPropertyPanel.tsx                        # 差量回滾防護 (Differential Rollback Guard)
        └── PatternPropertyPanel.tsx                       # 差量回滾防護
```

---

#### 【幾何、數學與演算法規格】

##### 1. Trim to Closest 單擊修剪與端點自動重合 (`PowerTrimTool.ts`)
- **單擊拾取與分割演算法**：
  - 傳入點擊座標 $P_{\text{click}}$ 與被點擊圖元 $E$。
  - 計算 $E$ 與畫布上所有其他可見圖元的幾何交點集合 $\{ I_1, I_2, \dots, I_m \}$。
  - 將端點與交點沿圖元參數方程排序：$0 = t_{\text{start}} < t_1 < t_2 < \dots < t_{\text{end}} = 1$。
  - 找出 $P_{\text{click}}$ 所在的參數區間 $[t_a, t_b]$。
  - 刪除 $[t_a, t_b]$ 區段，保留 $[t_{\text{start}}, t_a]$ 與 $[t_b, t_{\text{end}}]$（若 $t_a = 0$ 則只保留一側）。
- **新生交點端點自動重合注入**：
  - 在交點 $I_a$ 處，為保留線段端點與相交圖元建立 `COINCIDENT` 約束。
  - 若相交圖元也恰好在端點相遇，建立端點間的 `COINCIDENT`；若在圖元身部相遇，建立 `POINT_ON_CURVE` 約束。
  - ⚠️ **精度防雷**：相交檢測容差設為 $10^{-6}$。若交點距離既有端點 $< 10^{-4}$，直接吸附該端點，禁止生成長度小於 $10^{-4}$ 的微小碎線（Micro-segment）。

##### 2. 曲線圓角通用求解演算法 (`FilletChamferTool.ts`)
- **幾何原理（等距偏置求交點）**：
  - 對於給定圓角半徑 $R$：
    - 若為直線 $L$，偏置為距離為 $R$ 的平行線 $L'_{1}, L'_{2}$。
    - 若為圓弧 $A$（半徑 $r$），偏置為同心圓弧 $A'$（半徑 $r + R$ 或 $|r - R|$）。
  - 求兩偏置曲線的交點，即為過渡圓弧圓心 $O_f$。
  - 自 $O_f$ 向兩原始曲線作垂足/投影，求得相切點 $T_1, T_2$。
  - 驗證 $T_1, T_2$ 落在原始曲線有效範圍內且方向一致。
- **圖元置換與約束建立**：
  - 截斷原曲線至 $T_1$ 與 $T_2$。
  - 插入新圓弧圖元 $A_{\text{fillet}}$：圓心 $O_f$，半徑 $R$，起終點 $T_1, T_2$。
  - 建立 2 個 `COINCIDENT` 約束（$A_{\text{fillet}}.p_1 \equiv E_1.T_1$，$A_{\text{fillet}}.p_2 \equiv E_2.T_2$）。
  - 建立 2 個 `TANGENT` 約束（$A_{\text{fillet}} \sim E_1$，$A_{\text{fillet}} \sim E_2$）。
  - 建立 1 個 `DISTANCE` 半徑尺寸約束（$R$）。

##### 3. 差量回滾防護 (`FilletPropertyPanel.tsx` & `PatternPropertyPanel.tsx`)
- **執行前採樣**：
  ```ts
  const beforeConflicts = useSketchStore.getState().conflictingConstraints?.length ?? 0;
  ```
- **執行後判定**：
  ```ts
  const afterSolve = await useSketchStore.getState().solveSketch();
  const afterConflicts = afterSolve.conflictingConstraints?.length ?? 0;
  if (afterSolve.status === 'FAILED' || afterConflicts > beforeConflicts) {
    // 確屬本次操作引入新衝突，安全回滾
    useSketchStore.getState().undo();
    setStatusMessage('圓角建立失敗：產生約束衝突');
  } else {
    // 本次操作合法，保留結果，即使草圖原先有未關聯之過定義
  }
  ```

---

#### 【強制自我檢查閘門（Self-Check Gate）】
1. `npx tsc --noEmit`：0 型別錯誤。
2. `npx vitest run src/viewport/tools/__tests__/powerTrimTool.test.ts`：100% PASS（單擊修剪與重合約束自動建立）。
3. `npx vitest run src/viewport/tools/__tests__/filletChamferTool.test.ts`：100% PASS（直線+圓弧、圓弧+圓弧圓角生成）。
4. `npx vitest run`：全部單元測試全數通過（320+ passed）。
5. `npx vite build`：正式打包 0 errors。
```
