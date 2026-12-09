# Task 3.22：3D 實體表面草圖附著與選取閉環修復（微移容差保護、面選取懸浮迷你工具列與一鍵開草圖）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.21 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.22：3D 實體表面草圖附著與選取閉環修復（微移容差保護、面選取懸浮迷你工具列與一鍵開草圖）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：純前端視埠拾取、防手震微移判定、SolidWorks 表面選取懸浮迷你工具列（Context Toolbar）與草圖依附閉環。
   - **零 C++ 讀取**：嚴格遵守 GEMINI.md 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/viewport/CADViewport.tsx`
   - `FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx`
   - `FreeWebCad/src/ui/CommandManager/CommandManager.tsx`
   - `FreeWebCad/src/utils/sketchPlaneMath.ts`
   - `FreeWebCad/src/store/useCadStore.ts`
   - `FreeWebCad/src/store/useSketchStore.ts`
   - `FreeWebCad/src/store/useUIStore.ts`

---

#### 【核心問題與技術目標】

1. **徹底解決點擊表面易誤判為框選之防手震缺陷（Jitter False Box-Selection）**：
   - **現狀根因**：在 `CADViewport.tsx` 的 `handlePointerMove` 中，只要 `isMouseDownRef.current` 為 true 且滑鼠產生哪怕 1 個像素的極微小位移，就會無條件將 `hasMovedRef.current` 標記為 `true`。高 DPI 滑鼠在按下到放開的數十毫秒內極易抖動 1~2 像素，導致 `handlePointerUp` 認定為「框選結束（Box Selection）」而非「單擊拾取（Click Select）」，使點擊表面選取的邏輯完全被略過。
   - **修復方案**：引入 4 像素歐氏距離防手震閾值（`Math.hypot(dx, dy) >= 4`）。唯有實際位移超過 4 像素時才啟動框選藍綠方框與標記 `hasMovedRef`，確保單擊表面 100% 穩定觸發面拾取。
2. **實現 SolidWorks 經典表面點選「懸浮快捷工具列（Context Toolbar）」**：
   - **現狀根因**：使用者在視埠中點擊長出實體的平坦表面後，僅在該表面覆蓋橙色高亮，視埠上毫無任何直接動作入口；使用者在「特徵 (Features)」分頁中找不到草圖按鈕，切換至「草圖 (Sketch)」分頁又因操作中斷不知所措。
   - **SolidWorks 標準行為**：在 3D 視埠中選取平坦表面時，在游標旁立即彈出半透明浮動選單（Floating Context Toolbar），提供三大高頻核心操作：
     1. **【草圖繪製】**（直接以該實體表面為支撐平面開啟草圖，相機正視於該面 Ctrl+8，並自動將 Ribbon 分頁切換至草圖）。
     2. **【正視於】**（相機直接對準該表面外法向正交檢視）。
     3. **【編輯特徵】**（開啟該實體對應之特徵屬性面板）。
3. **加固 `extractSketchPlaneFromMeshFace` 平面度容差與法向計算**：
   - **現狀根因**：`sketchPlaneMath.ts` 中的三角面法向比對容差過於嚴苛（`Math.abs(dot - 1.0) > 1e-3`），某些長出實體表面在邊界三角剖分細分時，因浮點數精度可能出現 0.0015 的微小誤差而被錯誤拒絕為 `REJECTED_CURVED`。
   - **修復方案**：將平坦面共面度容差放寬至工程標準 $0.02$（約 1.1 度以內），並確保面積加權外法向正確對齊。
4. **`SketchRibbon.tsx` 與「先按草圖再點面」流程完形閉環**：
   - 在 `tryStartSketch` 中，若使用者已選中實體表面，直接萃取平面並呼叫 `startSketch`。
   - 若使用者先按「草圖繪製」再點選視埠實體面，確保 `isWaitingForSketchPlane` 狀態下點擊平坦面能 100% 順暢進入草圖模式。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── viewport/
    ├── CADViewport.tsx                                    # [EDIT] 4px 防手震拖曳閾值、掛載 FaceContextToolbar
    ├── FaceContextToolbar.tsx                             # [NEW] SolidWorks 經典表面點選懸浮快捷迷你工具列
    └── __tests__/
        └── faceSketchSelection.test.ts                    # [NEW] 表面拾取、微移防手震、草圖附著與快捷工具列單元測試
├── ui/CommandManager/
│   ├── SketchRibbon.tsx                                   # [EDIT] 強化實體表面自動辨識與正視於連動
│   └── CommandManager.tsx                                 # [EDIT] 在特徵分頁中增設草圖繪製捷徑按鈕
└── utils/
    └── sketchPlaneMath.ts                                 # [EDIT] 放寬表面平面度工程容差，增加數值穩定性
```

---

#### 【核心技術規格與實作步驟】

##### 1. `CADViewport.tsx` 防手震微移閾值
```ts
const DRAG_THRESHOLD = 4; // 螢幕像素防手震閾值

// handlePointerMove 中：
if (isMouseDownRef.current && dragStartRef.current) {
  const dx = e.clientX - rect.left - dragStartRef.current.x;
  const dy = e.clientY - rect.top - dragStartRef.current.y;
  if (Math.hypot(dx, dy) >= DRAG_THRESHOLD) {
    hasMovedRef.current = true;
    setBoxSelection({ ... });
  }
  return;
}
```

##### 2. 新增 `FaceContextToolbar.tsx`
- 接收參數：
  - `visible`: 是否顯示。
  - `position`: 螢幕絕對座標 `{ x: number, y: number }`。
  - `planeDef`: 萃取之平坦表面定義 `SketchPlaneDefinition | null`。
  - `featureId`: 所屬特徵識別碼。
  - `onStartSketch`: 點擊草圖回呼。
  - `onNormalTo`: 點擊正視於回呼。
  - `onEditFeature`: 點擊編輯特徵回呼。
- SolidWorks 樣式：半透明高質感深色卡片（`bg-slate-800/90 backdrop-blur border border-slate-600 rounded shadow-xl flex items-center p-1 space-x-1`），滑鼠移入時保留，點擊空白處或進入草圖時自動關閉。

##### 3. `sketchPlaneMath.ts` 平面度容差優化
- 調整 `extractSketchPlaneFromMeshFace`：
  ```ts
  // 容許三角剖分邊界微小幾何誤差 (0.02 相當於 1.1 度夾角)
  if (Math.abs(dot - 1.0) > 0.02) {
    return null; // 真實圓柱或雙曲面等非平坦表面才拒絕
  }
  ```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤。
- [ ] `npx vitest run FreeWebCad/src/viewport/__tests__/faceSketchSelection.test.ts` 全數通過。
- [ ] 在 3D 視埠中單擊長出實體頂面或側面，能 100% 穩定出現選取高亮與懸浮快捷工具列。
- [ ] 點擊快捷工具列之「草圖繪製」，相機自動平滑過渡正視於該面（Ctrl+8），且草圖原點與座標軸精確對齊該表面。
```
