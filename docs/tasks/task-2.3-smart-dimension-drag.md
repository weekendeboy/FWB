/goal 實現 SolidWorks 智慧型尺寸 (Smart Dimension) 自動判別標註 UI、尺寸即時修改視窗與欠定義圖元動態拖曳求解 (SpecialTag = -1)
<!-- 指定執行模型：3.8 Low | 前置依賴任務：Task 2.2 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務為 UI 標註互動與拖曳整合，指定模型為 `3.8 Low`。**嚴格執行「零 C++ 讀取」鐵律**，嚴禁開啟或讀取任何 C++ 原始碼檔案。
- **字典檔必讀要求**：必須先讀取 `docs/ARCHITECTURE_MAPPING.md` 第 2.2 節（約束定義）與第 3.2 節（`SpecialTag = -1` 拖曳機制）。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// FreeWebCad/src/types/worker-rpc.ts
export interface SketchWorkerAPI {
  dragSolve(
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>,
    draggedEntityId: string,
    draggedSubIndex: number,
    targetX: number,
    targetY: number
  ): Promise<SketchSolveResult>;
}

// FreeCAD / planegcs 欠定義拖曳機制 (ARCHITECTURE_MAPPING 第 3.2 節)
// GCS::SpecialTag: DefaultTemporaryConstraint = -1
// 拖曳時動態加入 tag = -1 的暫存目標約束，LM 求解後呼叫 clearByTag(-1) 清理。
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄。

1. **欠定義頂點動態拖曳求解器 (DragKinematics)**：
   - `[NEW] FreeWebCad/src/workers/sketch/DragKinematics.ts`：
     - 當使用者在視埠中以滑鼠左鍵按住未完全約束的頂點或線條拖曳時，傳送目標位置 $(x, y)$ 至 Worker。
     - 在 GCS 求解器中建立一筆暫時性的點對點重合約束，標註 `tagId = -1`。
     - 執行快速收斂數值求解（LM 演算法），取得收斂座標。
     - 求解結束前執行 `sys.clearByTag(-1)` 立即移除暫存約束，確保不污染草圖持久狀態。
   - `[EDIT] FreeWebCad/src/workers/sketch/sketch.worker.ts`：
     - 實現 `dragSolve` RPC 方法。

2. **智慧型尺寸 (Smart Dimension) 自動判別引擎**：
   - `[NEW] FreeWebCad/src/viewport/SmartDimensionOverlay.tsx`：
     - 單擊直線：自動生成「長度尺寸標註」。
     - 單擊圓弧或圓：自動生成「半徑尺寸 (R)」或「直徑尺寸 (Ø)」。
     - 連續單擊兩平行線段、兩點或點與線：依據滑鼠游標相對位置，自動判定為「對齊距離」、「水平距離 (DISTANCE_X)」或「垂直距離 (DISTANCE_Y)」。
     - 連續單擊兩不平行線段：自動判定為「夾角標註 (ANGLE)」。
     - 支援尺寸界線、尺寸線與箭頭之 SolidWorks 標準工程繪圖樣式。

3. **SolidWorks 風格尺寸修改浮動視窗**：
   - `[NEW] FreeWebCad/src/ui/Dialogs/DimensionInputPopover.tsx`：
     - 放置尺寸標註後，立即於滑鼠旁彈出數值修改小視窗。
     - 包含數值微調滾輪（Spinner）、正負反向按鈕、單位標籤（mm）與 Enter 鍵確認。
     - 使用者修改數值後，即時觸發 `solveSketch` 更新幾何。

4. **圖元定義顏色狀態視覺化**：
   - `[EDIT] FreeWebCad/src/viewport/SketchOverlay.tsx`：
     - 嚴格遵守 SolidWorks 經典色彩語意：
       - **藍色**：欠定義圖元（Under-defined，可被滑鼠自由拖曳）。
       - **黑色**：完全定義圖元（Fully-defined，位置已完全被幾何約束與尺寸鎖定）。
       - **紅色 / 黃色**：衝突過定義圖元（Over-defined / Conflicting）。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. 拖曳流暢度與無殘留檢查：驗證滑鼠拖曳過程中每秒至少 30 FPS 反饋，且放開滑鼠後 Worker 內部無任何殘留的暫存約束。
2. 尺寸數值驅動驗證：修改長度尺寸數值（例如從 50 改為 80），確認圖元座標同步縮放更新。
3. 進入前端工程目錄執行編譯驗證：
   ```powershell
   cd FreeWebCad
   pnpm exec tsc --noEmit
   pnpm exec vite build
   ```
4. 確認 0 Errors、0 Warnings，且所有 TypeScript 宣告無殘留 `any`。
5. 驗證通過後，將 `docs/MASTER_PLAN.md` 中的 `[ ] Task 2.3` 更新為 `[x] Task 2.3`。
6. **止損機制**：若遇尺寸衝突判別或拖曳抖動連續 2 次無法收斂，立即停手向使用者報告。
