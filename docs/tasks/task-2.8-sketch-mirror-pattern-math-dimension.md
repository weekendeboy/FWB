/goal 實作 SolidWorks 草圖鏡射 (Mirror Entities)、草圖線性/環狀陣列 (Pattern)、共線巨集約束 (Collinear)、智慧尺寸表達式算式引擎 (Math Expression Engine) 與從動參考尺寸 (Driven Dimension)
<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.7 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務涉及草圖對稱幾何變換、向量防翻轉演算法、尺寸表達式解析與約束驅動狀態，指定模型為 `3.8 High`。
- **字典檔必讀要求**：必須先讀取 `docs/ARCHITECTURE_MAPPING.md` 第 2.2 節（約束契約 `isDriving`）、第 3.2 節（`planegcs` 求解映射）與 `docs/ISSUES_AND_SOLUTIONS.md`（歷史問題 3.1-3.4 尺寸互動、4.4 兩線同向/反向向量對稱防翻轉、2.4/2.5 輸入框按鍵隔離與 Undo/Redo）。
- **允許精準點讀**：僅允許精準點讀 FreeCAD 參考目錄以下核心標頭檔區段，嚴禁全庫盲搜：
  1. `FreeCAD-main/src/Mod/Sketcher/App/SketchObject.h` (L515-L550)：核對 `addSymmetric(...)`、`getSymmetric(...)` 鏡射方向反轉映射與 `addCopy(...)` 陣列複製宣告。
  2. `FreeCAD-main/src/Mod/Sketcher/App/planegcs/Constraints.h` (L49-L88)：核對 `ConstraintType` 之 `Parallel`、`PointOnLine` 與 `L2LAngle`。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// FreeWebCad/src/types/sketch.ts (維持封閉嚴格型別)
export interface SketchConstraint {
  id: string;
  type: SketchConstraintType;
  targets: ConstraintTarget[];
  value?: number;
  isDriving: boolean; // true: 尺寸驅動幾何; false: 從動參考尺寸 (標註括號顯示，不傳入求解器或設為從動)
}

// 數學表達式解析結果契約
export interface MathExpressionResult {
  success: boolean;
  value: number;
  error?: string;
}

// 鏡射與陣列參數設定契約
export interface MirrorConfig {
  sourceEntityIds: string[];
  symmetryAxisId: string;
  copy: boolean; // true: 複製鏡射; false: 僅鏡射搬移
}

export interface LinearPatternConfig {
  sourceEntityIds: string[];
  dirX: number;
  dirY: number;
  count: number;
  spacing: number;
}

export interface CircularPatternConfig {
  sourceEntityIds: string[];
  center: Point2D;
  count: number;
  totalAngle: number; // 角度 deg (預設 360)
}
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄：

### 1. 草圖鏡射 (Mirror Entities) 引擎與防翻轉演算法
- `[NEW] FreeWebCad/src/viewport/tools/MirrorEntitiesTool.ts`：
  - 支援選取多個來源圖元（點、線段、圓、圓弧、直槽口）與 1 條對稱基準線（中心線/實線）。
  - **對稱座標幾何變換**：
    - 將點 $P$ 沿對稱軸法向鏡射：$P' = P - 2 ((P - A) \cdot \vec{n}) \vec{n}$。
    - 圓弧鏡射：起訖角依軸線法向鏡像對調，逆時針掃過角維持 $(0, 2\pi]$ 正確性。
  - **強制落實向量點積防翻轉（歷史問題 4.4 RCA 對策）**：
    - 計算原線段向量 $\vec{d}_{\text{src}}$ 與鏡射線段向量 $\vec{d}_{\text{mir}}$ 投影至對稱軸平行向量之內積。
    - 自動依據同向/反向校準鏡射線段的起點與終點端點索引，避免 PlaneGCS 求解時發生兩線交叉扭曲（Twisted X-Shape）。
  - 自動為鏡射生成的圖元對附加 `SYMMETRIC` 約束；若為封閉輪廓，鏡射後自動組裝為首尾重合的連續閉環。

### 2. 草圖線性與環狀陣列 (Linear / Polar Pattern) 引擎
- `[NEW] FreeWebCad/src/viewport/tools/PatternEntitiesTool.ts`：
  - **草圖線性陣列 (Linear Pattern)**：
    - 支援沿 X 軸或自訂向量方向，指定間距（`spacing`）與數量（`count`，$\ge 2$）。
    - 複製生成新圖元，並在相鄰實例對應點之間自動添加等距 `DISTANCE` 或 `DISTANCE_X` 約束。
  - **草圖環狀陣列 (Circular Pattern)**：
    - 支援選取旋轉中心點（預設原點）、總分佈角度（預設 360°）與實例數量。
    - 依角度步進旋轉原圖元頂點座標，生成等分環狀排布圖元，自動建立同心與等長/等半徑約束。

### 3. 專屬屬性面板 (PropertyManager) UI
- `[NEW] FreeWebCad/src/ui/LeftPanel/MirrorPropertyPanel.tsx`：
  - SolidWorks 經典鏡射面板：「要鏡射的圖元」選擇框、「對稱軸」選擇框、「複製 (Copy)」核取方塊。
  - 頂部常駐綠勾 `✓`（按鍵 `Enter`）確認執行與紅叉 `✗`（按鍵 `Esc`）放棄退出。
- `[NEW] FreeWebCad/src/ui/LeftPanel/PatternPropertyPanel.tsx`：
  - 陣列面板：線性/環狀切換卡片、數量 Spinner、間距/角度輸入框、等間距分佈切換。

### 4. 智慧尺寸算式引擎 (Math Expression Engine)
- `[NEW] FreeWebCad/src/utils/mathExpressionParser.ts`：
  - 純 TypeScript 輕量無外部依賴、純安全算術表達式解析器（禁止使用不安全的 `eval()` 或 `new Function()`）。
  - 支援四則運算 `+`、`-`、`*`、`/`、冪次 `^`、括號優先級 `(...)`。
  - 支援常用工程數學函式：`sqrt`、`sin`、`cos`、`tan`、`abs`。
  - 支援單位字尾自動換算：`in`（1 英吋 = 25.4 mm）、`cm`（10 mm）、`m`（1000 mm）、`deg` / `rad`。
- `[EDIT] FreeWebCad/src/ui/Dialogs/DimensionInputPopover.tsx`：
  - 將原先純 `parseFloat(value)` 改為整合 `parseMathExpression(value)`。
  - 使用者在彈出輸入框鍵入 `100/2`、`25.4*3`、`50 + sqrt(100)` 時，按 Enter 即時換算為精確浮點數並驅動 PlaneGCS 求解。
  - 輸入語法錯誤時顯示紅色邊框與提示，不崩潰、不重設數值。

### 5. 共線巨集約束 (Collinear) 與從動參考尺寸 (Driven Dimension)
- `[EDIT] FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx`：
  - **共線巨集 (Collinear)**：選取 2 條直線時，點亮「共線」約束按鈕；點選後底層自動派發 `PARALLEL` + `POINT_ON_CURVE` 雙重約束，一鍵實現共線。
  - **從動尺寸切換**：在點選尺寸約束時，面板提供「從動參考尺寸」開關；若開啟，將約束之 `isDriving` 設為 `false`。
- `[EDIT] FreeWebCad/src/viewport/SmartDimensionOverlay.tsx`：
  - 偵測若尺寸約束之 `isDriving === false`，在 Canvas 繪製尺寸文字時自動以括號樣式呈現（例如 `(50.00)`），標識為 SolidWorks 標準參考尺寸。
  - 從動尺寸不參與 PlaneGCS 驅動方程式，徹底杜絕過定義報錯。
- `[EDIT] FreeWebCad/src/store/useSketchStore.ts`：
  - 擴充狀態機支援 `MIRROR`、`PATTERN` 工具流程與快照記錄。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. **鏡射防翻轉驗證**：選取一組傾斜 $45^\circ$ 的非對稱折線進行鏡射，確認鏡射後的線段方向向量正確對齊，交點處不發生十字扭曲翻轉，求解器正常收斂。
2. **算式引擎全覆蓋測試**：
   - 驗證 `100/2` 輸出 `50`。
   - 驗證 `25.4 * 2` 輸出 `50.8`。
   - 驗證 `(10 + 20) * 3` 輸出 `90`。
   - 驗證 `2 in` 輸出 `50.8`。
   - 驗證非法字元（如 `abc`、`10/0`）回傳語法錯誤而不引發例外。
3. **從動尺寸驗證**：在一個已標註長度的封閉三角形上標註第 3 邊長度並設為從動尺寸，確認視埠顯示為括號標註，草圖狀態維持「完全定義」而非「過定義」。
4. **進入前端目錄執行自動化測試**：
   ```powershell
   cd FreeWebCad
   pnpm exec tsc --noEmit
   pnpm exec vitest run src/utils/__tests__/mathExpressionParser.test.ts
   pnpm exec vitest run src/viewport/__tests__/mirrorPattern.test.ts
   pnpm exec vite build
   ```
5. 確認 0 Errors、0 Warnings，無殘留 `any`，UI 鍵盤事件完全隔離。
6. **止損機制**：若遇鏡射圖元拓撲閉合運算或陣列幾何求解發散連續 2 次無法修復，立即停手報告。
