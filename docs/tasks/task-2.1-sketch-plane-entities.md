/goal 實作基準面與實體表面 2D⇄3D 座標投影變換、正視於 (Ctrl+8) 視角對齊機制與 2D 草圖圖元繪製引擎 (Line, Rect, Circle, Arc, Slot, 建構線)
<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 1.3, Task 1.5 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務涉及幾何投影與 2D 幾何圖元定義，指定模型為 `3.8 High`。
- **字典檔必讀要求**：必須先讀取 `docs/ARCHITECTURE_MAPPING.md` 第 2.2 節（草圖圖元型別定義）與第 4.1-4.2 節（基礎座標系 `gp_Ax2`/`gp_Ax3` 與線段曲線建構）。
- **允許精準點讀**：僅允許精準點讀 FreeCAD 參考目錄之 `src/Mod/Sketcher/App/planegcs/Geo.h` (行號 L39-L220)，嚴禁全局檢索。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// FreeWebCad/src/types/sketch.ts
export type SketchEntityType = 'POINT' | 'LINE' | 'CIRCLE' | 'ARC' | 'RECT' | 'SLOT' | 'SPLINE';
export interface BaseSketchEntity { id: string; type: SketchEntityType; isConstruction: boolean; }
export interface Point2D { x: number; y: number; }
export interface SketchLineEntity extends BaseSketchEntity { type: 'LINE'; start: Point2D; end: Point2D; }
export interface SketchCircleEntity extends BaseSketchEntity { type: 'CIRCLE'; center: Point2D; radius: number; }
export interface SketchArcEntity extends BaseSketchEntity {
  type: 'ARC';
  center: Point2D;
  radius: number;
  startAngle: number;
  endAngle: number;
  startPoint: Point2D;
  endPoint: Point2D;
}
export interface SketchSlotEntity extends BaseSketchEntity {
  type: 'SLOT';
  center1: Point2D;
  center2: Point2D;
  radius: number;
}
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄。

1. **草圖基準面與 2D⇄3D 座標轉換數學引擎**：
   - `[NEW] FreeWebCad/src/utils/sketchPlaneMath.ts`：
     - 封裝平面空間轉換器：給定平面原點 $O$、法向 $\vec{N}$ 與 $X$ 軸方向 $\vec{U}$（自動外積求得 $Y$ 軸 $\vec{V} = \vec{N} \times \vec{U}$）。
     - 實現 `project3Dto2D(point3D, plane): Point2D`：將 3D 空間世界座標或射線交點精確投影至草圖 2D 局部座標系。
     - 實現 `project2Dto3D(point2D, plane): Vector3D`：將草圖 2D 座標還原為 3D 世界座標供視埠渲染。
     - 實現「正視於」（Normal To, 快捷鍵 `Ctrl+8`）相機矩陣變換函式：使相機正對平面法向，並對齊草圖 $Y$ 軸朝上。

2. **2D 草圖繪製與互動管理**：
   - `[NEW] FreeWebCad/src/viewport/SketchOverlay.tsx`：
     - 視埠上層 Canvas 2D / Three.js 疊加層，呈現草圖繪製時的即時虛擬預覽（橡皮筋預覽線）。
     - 直線（Line）：兩點單擊或按住拖曳建立線段。
     - 矩形（Corner / Center Rect）：角隅兩點或中心點向外擴展建立 4 條線段與垂直約束。
     - 圓形（Center Circle）：中心點加圓周上一點確定半徑。
     - 三點弧（3-Point Arc）：起點、終點、弧上任一點。
     - 直槽口（Straight Slot）：兩個圓心加半徑寬度。
     - 支援建構線（Construction Line）樣式（虛線），切換實體線/建構線。
     - 具備指標吸附機制（Snap）：自動吸附到端點、中點、圓心或軸線（水平/垂直推論引導虛線）。

3. **草圖工具列與狀態整合**：
   - `[NEW] FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx`：
     - SolidWorks 經典草圖工具列按鈕，點擊啟用繪圖模式。
   - `[EDIT] FreeWebCad/src/store/useSketchStore.ts`：
     - 儲存當前活躍草圖實例、圖元映射表（`entities`）與吸附推論狀態。
   - `[EDIT] FreeWebCad/src/viewport/ViewportController.ts`：
     - 整合 `Ctrl+8` 正視於熱鍵與相機平滑平移旋轉動畫。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. 數學座標轉換可逆性檢查：驗證 `project2Dto3D` 與 `project3Dto2D` 互轉誤差小於 $10^{-7}$ mm。
2. 互動狀態檢查：確認進入草圖時視埠右上角顯示確認角落（離開草圖圖示），按 `Esc` 退出當前繪圖工具。
3. 進入前端工程目錄執行編譯驗證：
   ```powershell
   cd FreeWebCad
   pnpm exec tsc --noEmit
   pnpm exec vite build
   ```
4. 確認 0 Errors、0 Warnings，且所有 TypeScript 宣告無殘留 `any`。
5. 驗證通過後，將 `docs/MASTER_PLAN.md` 中的 `[ ] Task 2.1` 更新為 `[x] Task 2.1`。
6. **止損機制**：若遇投影變換奇異點或相機翻轉問題連續 2 次無法排除，立即停手向使用者報告。
