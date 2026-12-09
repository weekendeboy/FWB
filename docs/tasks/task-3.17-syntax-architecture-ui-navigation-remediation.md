# Task 3.17：前端語法架構契約、SolidWorks UI/導航回呼與次級工具委派修補

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.15, Task 3.16 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.17：前端語法架構契約、SolidWorks UI/導航回呼與次級工具委派修補（解決 P13-SYNTAX-02 ~ 05, 07, 08 與 P13-NAV-02 ~ 08 共 13 項問題）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一 & 鐵律四）】
1. **本任務性質**：純前端 UI / Zustand 狀態 / 互動工具 / 架構解耦任務。
   - **零 C++ 讀取**：嚴格遵守 GEMINI.md 鐵律一第 3 條純前端任務規範，**嚴禁開啟或點讀任何 `.h`、`.hxx`、`.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、SolidWorks UX 五大分區規範）
   - `docs/ARCHITECTURE_MAPPING.md`（第 1.1、1.3、2.1、2.2、2.3 節）
   - `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md`（第二章、第三章及第六章 Task 3.17 映射清單）
   - `FreeWebCad/src/types/features.ts`
   - `FreeWebCad/src/types/sketch.ts`
   - `FreeWebCad/src/utils/sketchPlaneMath.ts`
   - `FreeWebCad/src/store/useSketchStore.ts`
   - `FreeWebCad/src/store/useUIStore.ts`
   - `FreeWebCad/src/viewport/ConfirmationCorner.tsx`
   - `FreeWebCad/src/viewport/HeadsUpViewToolbar.tsx`
   - `FreeWebCad/src/ui/CommandManager/CommandManager.tsx`
   - `FreeWebCad/src/ui/StatusBar/StatusBar.tsx`
   - `FreeWebCad/src/utils/hotkeys.ts`

---

#### 【核心修補目標與具體修改方案】

本任務專責解決以下 13 項前端架構循環依賴、React 生命週期與 SolidWorks 互動狀態機缺陷：

1. **【P13-SYNTAX-02：消除 types 與 utils 間的 4 條非型別跨層循環依賴】**
   - **問題**：`SketchPlaneDefinition` 定義在 `utils/sketchPlaneMath.ts`，造成 `types/features.ts` 與 `types/worker-rpc.ts` 反向引用工具函式庫，引發 4 條運行時循環環路。
   - **修補方案**：
     - 將 `SketchPlaneDefinition` 介面移動至 `src/types/sketch.ts`（領域資料契約層）。
     - `types/features.ts` 與 `types/worker-rpc.ts` 改由 `types/sketch.ts` 引入 `SketchPlaneDefinition`。
     - 將所有跨模組純型別引用嚴格加上 `import type { ... }`，徹底切斷運行時模組循環。

2. **【P13-SYNTAX-07：解除 useSketchStore 對 Viewport Tools 的反向依賴】**
   - **問題**：`useSketchStore.ts` 跨層引用 `viewport/tools/` 中的圖元變換、曲線接合與投影演算法，破壞分層邊界。
   - **修補方案**：
     - 新建 `src/utils/sketchTransformUtils.ts`，將 `cloneEntitiesWithInternalConstraints`、`joinCurveEndpoints`、`projectOtherSketchEntitiesToPlane` 與 `SketchDiagnostics` 純演算法函式收容至 `utils/` 目錄。
     - `useSketchStore.ts` 與 `viewport/tools/` 均改為向下引用 `src/utils/sketchTransformUtils.ts`，實現單向依賴。

3. **【P13-SYNTAX-08 & P13-NAV-05：ConfirmationCorner 對 2D 次級工具之優先委派閉環】**
   - **問題**：處於等距/鏡射/陣列/變形工具時，點擊 ConfirmationCorner 綠勾無差別調用 `confirmSketch()` 強制退出全草圖，丟棄使用者參數。
   - **修補方案**：
     - 在 `useUIStore` 擴充次級工具確認/取消回呼註冊：`registerSecondaryToolCallbacks(callbacks: { onConfirm: () => void, onCancel: () => void } | null)`。
     - 2D 次級面板（Offset, Mirror, Pattern, Transform 等）掛載時註冊其套用邏輯，卸載時註銷。
     - `ConfirmationCorner.tsx` 調整優先順序：若存在次級工具回呼，綠勾優先調用次級 `onConfirm`；無次級工具時方調用 `confirmSketch()`。

4. **【P13-NAV-04：ConfirmationCorner 動態定位與 SolidWorks D 鍵瞬移貼齊游標機制】**
   - **問題**：ConfirmationCorner 絕對固定於視埠右上角，按 `D` 鍵直接提交違背 SolidWorks 原意。
   - **修補方案**：
     - 於 `useUIStore` 新增 `confirmationCornerPos: { x: number, y: number } | null`。
     - 於 `ConfirmationCorner.tsx` 支援動態浮動座標定位（若 `confirmationCornerPos` 存在則定位於該座標旁，否則預設於右上角）。
     - 於 `hotkeys.ts` 修正 `D` 鍵行為：首次按下 `D` 鍵時，讀取當前滑鼠游標座標並寫入 `confirmationCornerPos`（瞬移按鈕組至游標旁）；第二次按下 `D` 或點擊綠勾時才執行確認提交。

5. **【P13-NAV-03：SolidWorks 標誌性 S 快捷工具列與 Space 視角對齊對話框】**
   - **問題**：全域鍵盤監聽缺少 `S` 與 `Space` 鍵，無法開啟快捷工具列與視角對齊面板。
   - **修補方案**：
     - 於 `hotkeys.ts` 註冊 `'s'` / `'S'` 監聽分支以切換快捷工具列顯隱（`toggleShortcutBar`）。
     - 註冊 `' '` (Space) 監聽分支以切換視角方位對齊面板（`toggleOrientationDialog`）。

6. **【P13-SYNTAX-03 & P13-NAV-07：CommandManager 組裝/評估分頁拆分與標準結合錯接修復】**
   - **問題**：組裝/評估分頁多個按鈕為空殼，且「標準結合」錯誤綁定 `'PAD'` 伸長填料面板。
   - **修補方案**：
     - 依據目錄骨架拆分建立獨立的 `AssemblyRibbon.tsx` 與 `EvaluateRibbon.tsx`。
     - 修正「標準結合」點擊回呼，移除錯誤的 `handleOpenFeature('PAD')`，對接組裝結合模式或提示。
     - 為量測、剖面檢視、干涉檢查按鈕對接 `useUIStore.openDialog`。

7. **【P13-SYNTAX-04 & P13-NAV-02：HeadsUpViewToolbar 視角/剖面/顯隱按鈕接線】**
   - **問題**：抬頭工具列「視角方位」、「剖面檢視」、「隱藏/顯示項目」按鈕為 `onClick={() => {}}` 空殼。
   - **修補方案**：
     - 點擊「視角方位」調用 `useUIStore.openDialog('ORIENTATION')` 或切換方位選單。
     - 點擊「剖面檢視」切換 `useUIStore.toggleSectionView()`。
     - 點擊「隱藏/顯示項目」彈出基準面/軸線/原點顯隱開關選單。

8. **【P13-NAV-06：底部 StatusBar 新增 SolidWorks fx 全域方程式編輯表入口】**
   - **問題**：StatusBar 右側缺少 `fx` 全域設計變數與方程式編輯表按鈕。
   - **修補方案**：
     - 在 `StatusBar.tsx` 單位標籤（`MMGS`）左側新增 `fx` 按鈕，點擊後調用 `useUIStore.openDialog('EQUATIONS')`。

9. **【P13-SYNTAX-05 & P13-NAV-08：2D 草圖次級屬性面板 keydown useEffect 依賴陣列修正】**
   - **問題**：`Fillet`, `Mirror`, `Offset`, `Pattern`, `Polygon` 5 個面板 keydown 監聽缺少依賴陣列，高頻重綁。
   - **修補方案**：
     - 透過 `useRef` 保存最新的 `handleConfirm` 與 `handleCancel`，將 `useEffect` 依賴項收斂為穩定的 `[]`，徹底消除每次 Render 重新註冊監聽的抖動。

---

#### 【嚴格檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                 # [EDIT] 改用 import type 解耦
│   ├── sketch.ts                                   # [EDIT] 收容 SketchPlaneDefinition
│   └── worker-rpc.ts                               # [EDIT] 改用 import type 解耦
├── utils/
│   ├── sketchPlaneMath.ts                          # [EDIT] 移除循環引用
│   ├── hotkeys.ts                                  # [EDIT] 註冊 S/Space/D 鍵瞬移
│   └── sketchTransformUtils.ts                     # [NEW] 收容自 Viewport Tools 解耦之演算法
├── store/
│   ├── useSketchStore.ts                           # [EDIT] 改用 sketchTransformUtils
│   └── useUIStore.ts                               # [EDIT] 次級回呼、快捷列、視角狀態
├── viewport/
│   ├── ConfirmationCorner.tsx                      # [EDIT] 次級委派與動態定位
│   ├── HeadsUpViewToolbar.tsx                      # [EDIT] 按鈕接線
│   └── tools/                                      # [EDIT] 演算法抽離
└── ui/
    ├── CommandManager/
    │   ├── CommandManager.tsx                      # [EDIT] 引用拆分後 Ribbon
    │   ├── AssemblyRibbon.tsx                      # [NEW] 獨立組裝工具列
    │   └── EvaluateRibbon.tsx                      # [NEW] 獨立評估工具列
    ├── StatusBar/
    │   └── StatusBar.tsx                           # [EDIT] 新增 fx 方程式按鈕
    └── LeftPanel/
        ├── FilletPropertyPanel.tsx                 # [EDIT] useEffect 依賴陣列修復
        ├── MirrorPropertyPanel.tsx                 # [EDIT] useEffect 依賴陣列修復
        ├── OffsetPropertyPanel.tsx                 # [EDIT] useEffect 依賴陣列修復
        ├── PatternPropertyPanel.tsx                # [EDIT] useEffect 依賴陣列修復
        └── PolygonPropertyPanel.tsx                # [EDIT] useEffect 依賴陣列修復
```

---

#### 【自我檢查閘門（Self-Check Gate）】
1. 執行 `npx tsc --noEmit`，確保 TypeScript 零型別錯誤。
2. 執行 `npm test -- phase1To3SyntaxArchitectureAudit.test.ts`，驗證循環依賴與架構契約測試全數 PASS。
3. 執行 `npx vite build`，確保正式打包零循環警告、零錯誤。
```
