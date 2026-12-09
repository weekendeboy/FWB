# Task 2.24：Even-Odd 封閉輪廓奇偶挖空著色、圓弧屬性面板、延伸工具介面顯露與狀態列穩定性

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.22, Task 2.23 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.24：Even-Odd 封閉輪廓奇偶挖空著色、圓弧屬性面板、延伸工具介面顯露與狀態列穩定性

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：前端 Canvas 2D 著色演算法、UI PropertyManager 面板與狀態列穩定性任務。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、SolidWorks UX 標準與自我檢查閘門）
   - `test-reports/phase2-audit/FAILURE_REGISTER.md`（Issue 6, 9, 13 與 FAIL-02, FAIL-06 根因定位）
   - `test-reports/phase2-audit/WAVE2_EXTRAPOLATION_AUDIT.md`（DEF-05, DEF-08, DEF-16 精確診斷）
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`（封閉區域著色渲染函式 `drawShadedSketchContours`）
   - `FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx`（工具列按鈕配置）
   - `FreeWebCad/src/ui/LeftPanel/LeftDockPanel.tsx`（左側雙模面板掛載）
   - `FreeWebCad/src/store/useUIStore.ts` & `FreeWebCad/src/App.tsx`（狀態列與 CAD Worker 初始化訊息）

---

#### 【核心問題與技術目標】
1. **解決 DEF-16 (Issue 13 封閉內孔雙重疊色未挖空)**：
   - 目前在 `SketchOverlay.tsx` 的 `drawShadedSketchContours` 中，每個封閉迴路（Loop）各自建立獨立的 `Path2D` 並獨立呼叫 `ctx.fill(path)`。當一個大輪廓（如外矩形）內部包含一個小輪廓（如內圓孔）時，內外兩個圖形都被著色為半透明天藍色（`rgba(59, 130, 246, 0.15)`），孔洞區域疊加變深，而不是標準 CAD 的中空挖空效果。
   - **目標**：在同一連通拓撲群組內，將外環（Outer Loop）與內環（Inner Loops）組合進同一個複合 `Path2D`，使用原生 Canvas 2D 的 `ctx.fill(compoundPath, 'evenodd')` 奇偶規則填充。外環呈淡天藍色，內孔完全透明中空！
2. **解決 DEF-05 (Issue 9 缺少圓弧 PropertyManager 屬性面板)**：
   - 目前啟用「圓弧」繪圖工具時，左側面板沒有切換為專屬的 `ArcPropertyPanel`，使用者無法在「圓心弧」、「相切弧」、「三點圓弧」3 種模式間快速切換，也無法預設半徑。
   - **目標**：新建 `src/ui/LeftPanel/ArcPropertyPanel.tsx`，比照 SolidWorks 提供 3 種圓弧圖解切換卡片，並掛載進 `LeftDockPanel.tsx`。
3. **解決 DEF-08 & FAIL-02 (Issue 6 延伸按鈕深藏與操作提示缺漏)**：
   - 目前「延伸（Extend）」工具藏在修剪按鈕的二級下拉選單中，不易發現；且切換到修剪或延伸時狀態列未給予明確操作導引。
   - **目標**：在 `SketchRibbon.tsx` 中將「修剪」與「延伸」設計為顯著的一級按鈕對（或提供快捷分裂按鈕）；在啟用工具時，狀態列清晰提示操作提示（如「滑鼠劃線修剪圖元，或單擊修剪至最近交點」）。
4. **解決 FAIL-06 (CAD Worker 覆寫草圖狀態列訊息)**：
   - 目前在 `App.tsx` 中，`initCADKernel().then(...)` 非同步完成後直接呼叫 `setStatusMessage('幾何核心已就緒')`，覆寫了草圖模式下即時顯示的求解狀態（如「欠定義 (DOF: 4)」）。
   - **目標**：在更新狀態列訊息時進行防護：若目前處於草圖模式（`activeSketchId !== null`），禁止以初始化訊息覆寫草圖狀態！

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── viewport/
│   ├── SketchOverlay.tsx                                  # drawShadedSketchContours 改為 compound Path2D + evenodd
│   └── __tests__/
│       └── sketchOverlayShading.test.ts                   # [NEW] 複合 Path2D evenodd 輪廓填充單元測試
├── ui/
│   ├── LeftPanel/
│   │   ├── ArcPropertyPanel.tsx                           # [NEW] 圓弧專屬 PropertyManager 面板
│   │   └── LeftDockPanel.tsx                              # 掛載 ArcPropertyPanel
│   └── CommandManager/
│       └── SketchRibbon.tsx                               # 顯露獨立延伸按鈕與工具提示
├── store/
│   └── useUIStore.ts                                      # 狀態列訊息守護邏輯
└── App.tsx                                                # 修正 initCADKernel 不覆寫草圖狀態列
```

---

#### 【UI 與渲染規格】

##### 1. Even-Odd 複合路徑奇偶填充演算法 (`SketchOverlay.tsx`)
- **迴路巢狀分組（Loop Hierarchy）**：
  - 由 `findClosedLoops` 提取出所有簡單封閉迴路。
  - 計算各迴路包圍盒與點包含關係（Point-in-Polygon），判定主從巢狀結構：
    - 最外層為外邊界（Outer Boundary）。
    - 包含在外邊界內部的迴路判定為孔洞（Holes）。
- **Compound Path2D 構建**：
  - 建立單一 `compoundPath = new Path2D()`。
  - 將外環的各圖元（直線 `lineTo`、圓弧 `arc`）依序寫入 `compoundPath`。
  - 將所有內孔環的圖元同樣寫入同一個 `compoundPath`。
- **渲染呼叫**：
  ```ts
  ctx.save();
  ctx.fillStyle = 'rgba(59, 130, 246, 0.12)'; // SolidWorks 經典半透明天藍色
  ctx.fill(compoundPath, 'evenodd');          // 原生奇偶規則：外框填色，內孔挖空！
  ctx.restore();
  ```
- **邊界獨立描邊**：
  - 各迴路的外圍線段依然維持原有細部顏色（黑/藍/橘）獨立繪製，不受填充模式影響。

##### 2. `ArcPropertyPanel.tsx` 規格
- **頂部標題**：`圓弧 (Arc)`，附帶綠勾 `✓`（確認）與紅叉 `✗`（取消）。
- **圓弧類型選擇（3 張互動卡片）**：
  1. `CENTER_ARC`（圓心弧）：圖示為圓心與兩端點。
  2. `TANGENT_ARC`（相切弧）：圖示為與既有線段相切的過渡弧。
  3. `THREE_POINT_ARC`（三點圓弧）：圖示為起點、終點與弧上點。
- **點擊行為**：同步更新 `useSketchStore` 的圓弧子模式與 `activeTool`。

##### 3. 工具列與狀態列拋光 (`SketchRibbon.tsx` & `App.tsx`)
- **SketchRibbon**：
  - 在「修剪圖元」旁放置顯眼的「延伸圖元」按鈕，具備獨立圖示、文字標籤與快捷鍵提示（`Extend`）。
- **App.tsx 狀態列守護**：
  ```ts
  initCADKernel().then(() => {
    // 只有在未進入草圖模式且狀態列為空或初始化狀態時才更新
    const { activeSketchId, statusMessage } = useUIStore.getState();
    if (!activeSketchId && (!statusMessage || statusMessage.includes('載入'))) {
      setStatusMessage('幾何核心已就緒');
    }
  });
  ```

---

#### 【強制自我檢查閘門（Self-Check Gate）】
1. `npx tsc --noEmit`：0 型別錯誤。
2. `npx vitest run src/viewport/__tests__/sketchOverlayShading.test.ts`：100% PASS。
3. `npx vitest run`：全部單元測試全數通過（320+ passed）。
4. `npx vite build`：正式打包 0 errors。
```
