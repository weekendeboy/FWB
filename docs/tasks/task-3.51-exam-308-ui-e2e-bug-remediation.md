# Task 3.51：丙級立體製圖 15200-1060308 全 UI 模擬 E2E 實測缺陷修復與舉一反三全庫加固

<!-- 指定執行模型：Argon / 3.8 High | 前置依賴任務：Task 3.50 (Gate 3.G) | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.51：丙級立體製圖 15200-1060308 全 UI 模擬 E2E 實測缺陷修復與舉一反三全庫加固

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：修復「電腦輔助立體製圖丙級 15200-1060308（調理機 3 零件）」100% 全 UI 模擬 Playwright E2E 測試所抓出之 7 大實測與連帶缺陷（涵蓋 2D 智慧鎖點小角度斜線誤拉平、三點定弧第 3 點誤吸附與衝突約束注入、2D 全工具最近距離曲線拾取、約束徽章點擊誤選多圖元、時間戳 ID 標籤截斷重複、2D 圓角對整圓支援、以及頂部 `CommandManager` 新建文件與 STEP 匯入草圖殘留清理）。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁對 `FreeCAD-main/` 或 `refs/` 目錄執行任何搜尋或開啟任何 `.h`/`.cpp` 檔案**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、OCCTScope 零洩漏與自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/bugs/308-e2e-bug-report.md`（15200-1060308 E2E 實測缺陷報告與截圖分析）
   - 2D 鎖點、繪圖、拾取與修改工具模組：
     - `FreeWebCad/src/viewport/interaction/snapInference.ts`
     - `FreeWebCad/src/viewport/interaction/hitTest.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/useSketchOverlayInteraction.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/sketchDrawToolsHandler.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/sketchDrawArcTools.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/sketchDrawCurveTools.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/sketchSelectHandler.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/sketchModifyToolsHandler.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/sketchPointerMoveHover.ts`
     - `FreeWebCad/src/viewport/dimension/dimensionHitTest.ts`
     - `FreeWebCad/src/viewport/tools/FilletChamferTool.ts`
     - `FreeWebCad/src/viewport/tools/fillet/filletChamferMath.ts`
     - `FreeWebCad/src/viewport/tools/fillet/computeCurveFillet.ts`
   - UI 面板、頂部工具列、對話框與快捷鍵模組：
     - `FreeWebCad/src/ui/LeftPanel/sketchRelations/RelationDefinitions.tsx`
     - `FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx`
     - `FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx`
     - `FreeWebCad/src/ui/CommandManager/CommandManager.tsx`
     - `FreeWebCad/src/ui/Dialogs/OpenFileDialog.tsx`
     - `FreeWebCad/src/utils/hotkeys.ts`
   - E2E 驗證測試檔：
     - `FreeWebCad/e2e/helpers/fullUiCadHelper.ts`
     - `FreeWebCad/e2e/exam-308-2-blade.spec.ts`

---

#### 【背景與觸發測試】

在執行 `FreeWebCad/e2e/exam-308-2-blade.spec.ts`（15200-1060308 `2/3 調理機旋轉切刃` 100% 全 UI 操作模擬 E2E 測試，禁止呼叫 Store 直接注入圖元或約束）時，於 **Step 1：前基準面外輪廓草圖（`Ø44` 主圓盤、`5°` 刀尖頂部斜線、`10°` 底部斜切過渡線、`R55` 外刀刃弧、`R30` 刀背內凹弧、`R5` 刀背底部過渡弧與「相切」幾何約束套用）** 觸發自動停損機制。所有實測失敗截圖與錯誤上下文已完整保存於 `docs/bugs/308-e2e-bug-report.md` 與 `test-results/308/`。

---

#### 【缺陷清冊與根因定位（含舉一反三連帶影響清單）】

##### 1. `[BUG-308-01]` (Blocker / P0) — 水平/垂直幾何推論僅比對螢幕像素偏差 `|sy - refScr.y| <= 8px` 而未檢查線段夾角，導致 `5°` 與 `10°` 短斜線被強制拉平並鎖死 `HORIZONTAL` 約束
- **精確定位**：
  - `FreeWebCad/src/viewport/interaction/snapInference.ts`：`findSnapInference` Step 7 水平與垂直幾何推論引導線（`L819–L859`）。
  - `FreeWebCad/src/viewport/sketchOverlay/sketchDrawToolsHandler.ts`：`handleDrawToolsPointerDown` 之 `LINE` 自動水平/垂直約束建構（`L196–L224, L254–L270`）。
  - `FreeWebCad/src/utils/sketchGeometry.ts`：`inferHorizontalOrVertical`（`L289–L301`）。
- **根因分析**：
  - `snapInference.ts`（`L824, L833`）在檢查相對於 `refPoint`（如 `lineStart`）的水平/垂直對齊時，僅判斷螢幕像素垂直差 `Math.abs(sy - refScr.y) <= 8` 或水平差 `Math.abs(sx - refScr.x) <= 8`，**完全未檢查線段螢幕長度與實際夾角**。
  - 當繪製 `308-2` 刀尖頂部 `5°` 短斜線（`(-45, 23) -> (-38, 22.39)`，`dx = 7 mm, dy = -0.61 mm`）或底部 `10°` 過渡短斜線（`(-10, -19.60) -> (-14.92, -18.73)`，`dx = -4.92 mm, dy = 0.87 mm`）時，在標準視角下 `|sy - refScr.y|` 僅 `2.4 px ~ 3.5 px`（遠小於 `8 px` 門檻，甚至對長度 `20 px` 的短線而言連 `21.8°` 斜角都會落入 `<= 8 px`！）。
  - 結果 `findSnapInference` 強制將游標 Y 座標改寫為 `ref.y`（拉平為 `0°`），且 `sketchDrawToolsHandler.ts`（`L198–L210`）自動注入 `HORIZONTAL` 驅動約束（`[H]`），導致使用者在開啟 `Snap` 時根本無法畫出 `1° ~ 10°` 的短斜線。
- **舉一反三連帶影響**：
  - `308-1 調理機旋轉座` 的 `1°/2°` 拔模斜線、`0.3×45°` 微小倒角草圖線段。
  - `308-3 調理機上座` 的 `1.5°/2°` 進料筒斜線。
  - `snapInference.ts`（`L861–L918`）的「原點與既有端點水平/垂直追蹤引導線 (`isOriginTracking`)」同樣僅檢查 `<= 6 px` 像素差，當短斜線終點恰好接近某既有端點之 X/Y 水平線時亦會被誤拉偏。

##### 2. `[BUG-308-02]` (Blocker / P0) — 三點定弧 (`3-Point Arc`) 第 3 點（弧中通過點 `arcStep === 2`）被強制吸附至鄰近曲線/起終點並自動注入衝突約束，導致小半徑圓弧 (`R5`) 塌縮變形
- **精確定位**：
  - `FreeWebCad/src/viewport/sketchOverlay/sketchDrawArcTools.ts`：`handleDrawArcToolsPointerDown` 之三點弧 `arcStep === 2` 分支（`L296–L335`，特別是 `L318`）。
  - `FreeWebCad/src/viewport/sketchOverlay/useSketchOverlayInteraction.ts`：`findSnapInferenceLocal`（`L290–L331`）與 `handlePointerMove`（`L358–L363`）。
  - `FreeWebCad/src/viewport/interaction/snapInference.ts`：`buildSnapConstraintsForPoint` 之 `curveOnly = true` 分支（`L103–L138`）。
- **根因分析**：
  - 三點定弧在 `arcStep === 0`（起點 `arcStartPt`）與 `arcStep === 1`（終點 `arcEndPt`）點擊完成後，`arcStep === 2` 的第 3 次點擊是用來決定**圓弧拱高/半徑的弧上通過點**。
  - 當繪製 `308-2` 刀背底部 `R5` 小圓弧（起點 `(-23.5, 6.0)` 接 `R30` 弧端點、終點 `(-17.32, 13.56)` 接 `Ø44` 圓周、弧中點 `(-20.5, 7.8)`）時，弧中點距離鄰近的 `Ø44` 圓周與 `R30` 圓弧僅 `~1.5 mm`（螢幕上約 `6 px <= SNAP_PIXEL_THRESHOLD 12 px`）。
  - `findSnapInferenceLocal` 在 `arcStep === 2` 時未排除 `arcStartPt` / `arcEndPt` 與鄰近曲線的吸附，直接將弧中點 `effectivePt` 強制吸回 `Ø44` 圓周（`ON_ENTITY`）或端點（`ENDPOINT`）上！
  - 更嚴重的是，`sketchDrawArcTools.ts`（`L318`）對第 3 點呼叫了 `buildSnapConstraintsForPoint({ entityId: newArc.id, subIndex: -1 }, activeSnapState, true)`：一旦第 3 點被誤吸到鄰近圓或已重合的端點上，就會自動塞入衝突或冗餘的 `TANGENT` / `POINT_ON_CURVE` 約束，導致 `solveSketch()` 瞬間將 `R5` 圓弧塌縮成零半徑圓圈！
- **舉一反三連帶影響**：
  - `sketchDrawToolsHandler.ts`（`L395–L452`）三點定圓 (`circleMode === '3POINT'`, `circle3Step === 1, 2`)：未排除已點選之 `circle3Pt1` / `circle3Pt2` 端點吸附。
  - `sketchDrawCurveTools.ts`（`L195–L370`）槽口工具 (`SLOT` 之 `slotStep === 2` 決定槽寬半徑或三點弧槽拱高)：第 3 點若靠近槽中心線端點會被 `ENDPOINT` / `ON_ENTITY` 吸回中心線上，導致槽寬半徑 `radius` 退化為 `0`。

##### 3. `[BUG-308-03]` (Blocker / P0) — 2D 曲線與端點拾取在全草圖工具鏈皆採用 `Object.values(entities)` 建立順序「先命中即 `break`」而非「最小螢幕距離優先」，且約束徽章攔截點擊一次誤選多圖元、漏掉原點 `'ORIGIN'` 拾取
- **精確定位**：
  - `FreeWebCad/src/viewport/sketchOverlay/sketchSelectHandler.ts`：`handleSelectPointerDown`（`L81–L104` 約束徽章攔截、`L106–L300` 端點拾取、`L303–L315` 曲線本體拾取、`L320–L361` `Ctrl+Click` 複製 vs 多選）。
  - `FreeWebCad/src/viewport/interaction/hitTest.ts`：`hitTestSketchEntityScreen`（`L552–L750`）。
  - `FreeWebCad/src/viewport/dimension/dimensionHitTest.ts`：`findDimensionHoverTarget`（`L79–L260`）。
  - `FreeWebCad/src/viewport/sketchOverlay/sketchModifyToolsHandler.ts`：`handleModifyToolsPointerDown`（`L199–L215` `FILLET`/`CHAMFER`、`L368–L376` `EXTEND`、`L420–L428` `SPLIT`、`L459–L470` `OFFSET`）。
  - `FreeWebCad/src/viewport/sketchOverlay/sketchPointerMoveHover.ts`：`isPointOverDraggable`（`L25–L97`）。
- **根因分析**：
  1. **建立順序 `break` 取代最近距離拾取**：
     `sketchSelectHandler.ts`（`L304–L314`）以 `for (const entity of Object.values(entities))` 呼叫布林函式 `hitTestSketchEntityScreen(..., { thresholdPixels: 12 })`，只要第一個圖元在 `12 px` 內就立即 `break`。在 `308-2` 中，`Ø44` 大圓最先建立（`entities` 第 1 項）；當使用者點擊後建立的 `R5` 圓弧 `(-19.2, 9.8)`（距 `R5` 弧 `0 px`、距 `Ø44` 圓 `1.7 px <= 12 px`）時，迴圈先測試 `Ø44` 大圓即判定命中並 `break`，導致永遠選不到 `R5` 圓弧；緊接著 Shift 點擊 `Ø44` 大圓 `(0, 22)` 時，`selectTarget`（`sketchToolSelectionSlice.ts` `L83–L87`）又將已選中的 `Ø44` 大圓 Toggle 取消選取，變成 `0 個目標`！
  2. **約束徽章攔截曲線點擊並一次選入多個圖元**：
     `sketchSelectHandler.ts`（`L82–L104`）在檢查端點與曲線前，最優先檢查 `clickedBadge`；而曲線約束徽章之 `baseAnchor` 預設放在圓弧中點（`sketchConstraintBadges.ts` `L84–L89`）。當使用者點擊小圓弧中點附近欲選取該圓弧時，會先命中徽章並執行 `selectEntities(clickedBadge.targetEntityIds)`，將該約束關聯的 **2 個圖元一次全選**；隨後再 Shift 點擊目標圓時，`selectedTargets` 變成 **3 個目標**，導致所有雙圖元幾何關係按鈕（如「相切」、「同心」、「等半徑」）因 `targets.length !== 2` 全部反灰 `disabled`！
  3. **`SELECT` 模式無法選取草圖原點 `'ORIGIN'` 且 `Ctrl+單擊` 誤觸原地複製**：
     - `sketchSelectHandler.ts`（`L106–L300`）完全未檢測草圖原點 `{ x: 0, y: 0 }`（反觀 `dimensionHitTest.ts` `L74–L77` 有檢測 `'ORIGIN'`），導致使用者在 `SELECT` 模式下無法點選或 Shift 點選原點 `(0, 0)` 來套用「重合」、「水平」或「垂直」關係。
     - `sketchSelectHandler.ts`（`L320`）在 `pointerdown` 一看到 `if (e.ctrlKey)` 就立即執行 `cloneEntitiesWithInternalConstraints` 複製圖元（即使滑鼠只是單純 `Ctrl+Click` 多選而未發生拖曳位移），直接違反 `SketchRelationsPanel.tsx`（`L374`）介面提示的「請按住 Shift 或 Ctrl 在視埠選取 1～3 個草圖圖元或端點」。
- **舉一反三連帶影響**：
  - `dimensionHitTest.ts`（`L80–L260`）、`sketchModifyToolsHandler.ts`（`FILLET`/`CHAMFER`/`EXTEND`/`SPLIT`/`OFFSET`）全部使用相同的 `for (const entity of Object.values(entities))` 先命中即 `break` 模式，在密集草圖相接處標註尺寸或分割/偏移時皆會誤中舊圖元。

##### 4. `[BUG-308-04]` (Medium / P2) — `RelationDefinitions.tsx` 與 `SketchRelationsPanel.tsx` 以 `.slice(0, 6)` 截斷時間戳 ID，導致所有同類圖元顯示完全相同的名稱（如 `圓弧本體 (arc-17)`）
- **精確定位**：
  - `FreeWebCad/src/ui/LeftPanel/sketchRelations/RelationDefinitions.tsx`：`getTargetLabel`（`L56–L118`，特別是 `L59`）。
  - `FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx`：`L136, L137, L172, L270, L309, L469, L511`。
- **根因分析**：
  - 草圖圖元 ID 格式為 `${prefix}-${Date.now()}-${random}`（例如 `arc-1795056738433-k9x2a`）。
  - `t.entityId.slice(0, 6)` 固定取前 6 碼，導致所有圓弧皆顯示 `(arc-17)`、所有直線皆顯示 `(line-1)`、所有圓皆顯示 `(circle)`，在左側面板完全無法區分不同圖元。

##### 5. `[BUG-308-05]` (Blocker / P0) — 頂部 `CommandManager` 缺少「新建 (New Document)」UI 按鈕，且新建或透過 `OpenFileDialog` 匯入 3D 檔案時未自動退出 2D 草圖模式
- **精確定位**：
  - `FreeWebCad/src/ui/CommandManager/CommandManager.tsx`：頂層檔案快捷按鈕區（`L134–L162`）。
  - `FreeWebCad/src/ui/Dialogs/OpenFileDialog.tsx`：`importStepFileBuffer`（`L29–L63`）、`importWcadFileBuffer`（`L65–L75`）、`handleConfirmOpen`（`L137–L252`）。
  - `FreeWebCad/src/store/useCadStore.ts`：`createNewDocument`（`L174–L200`）。
  - `FreeWebCad/src/utils/hotkeys.ts`：`handleGlobalKeyDown`（`L241–L285`）。
- **根因分析**：
  - `useCadStore.ts` 已實作 `createNewDocument()`，但 `CommandManager.tsx`（`L134–L162`）僅渲染「開啟」與「匯出」兩顆按鈕，完全沒有「新建」按鈕，導致 E2E 測試 Step 3.3「透過 UI 建立新文件（斷言視埠網格已清空）後重讀 STEP」與真實使用者開新檔流程無 UI 按鈕可按。
  - 舉一反三：當使用者正在草圖編輯模式（`useSketchStore.getState().isSketching === true`）或開啟某個 3D `PropertyManager` 時，若執行 `createNewDocument()` 或透過 `OpenFileDialog.tsx` 匯入 `.step` / `.stp` / `.fcstd` / `.wcad` 等 3D 檔案，目前未自動呼叫 `useSketchStore.getState().exitSketch()` 與 `useUIStore.getState().closePropertyManager()`，會造成舊草圖 Canvas 覆疊層殘留卡在新匯入的 3D 模型視埠之上。

##### 6. `[BUG-308-06]` (High / P1) — 2D 草圖圓角 (`FILLET`) 排除 `CIRCLE` 圖元，無法在「整圓 (`Ø44` / `Ø28.4`) 與圓弧/直線」之間直接建立相切過渡圓角 (`R5` / `R4`)
- **精確定位**：
  - `FreeWebCad/src/viewport/sketchOverlay/sketchModifyToolsHandler.ts`：`FILLET` 曲線點選過濾（`L199–L275`）。
  - `FreeWebCad/src/viewport/sketchOverlay/sketchPointerMoveHover.ts`：`updateFilletChamferHoverPreview`（`L103–L190`）。
  - `FreeWebCad/src/viewport/tools/fillet/filletChamferMath.ts` & `computeCurveFillet.ts`。
- **根因分析**：
  - `sketchModifyToolsHandler.ts`（`L202–L204`）限制 `ent.type === 'LINE' || (ent.type === 'ARC' && activeTool === 'FILLET')`，完全拒絕點選 `CIRCLE`。
  - 在 `308-2 調理機旋轉切刃` 中，主圓盤 `Ø44` 與內孔 `Ø28.4` 皆以 `CIRCLE` 繪製，當使用者點選「草圖圓角 (`FILLET`)」欲在 `R30` 刀背弧與 `Ø44` 圓周之間導 `R5` 圓角時，點擊 `Ø44` 圓周毫無反應。

##### 7. `[BUG-308-07]` (Medium / P2) — 左側特徵樹 (`FeatureManagerTree.tsx`) 與全域 `Delete` 鍵 (`hotkeys.ts`) 缺少刪除 3D 特徵 / 草圖節點 (`removeFeature`) 之 UI 按鈕與快捷鍵
- **精確定位**：
  - `FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx`：特徵列操作按鈕群（`L557–L675`）。
  - `FreeWebCad/src/utils/hotkeys.ts`：`Delete` / `Backspace` 處理分支（`L214–L239`）。
- **根因分析**：
  - `useCadStore.ts`（`L355–L382`）已實作 `removeFeature(id)`，但 `FeatureManagerTree.tsx` 操作按鈕列僅有投影、支撐平面、編輯、隱藏、抑制、回溯，缺少「刪除特徵」按鈕；且 `hotkeys.ts` 的 `Delete`/`Backspace` 僅在 `isSketching === true` 時生效，3D 模式下選取特徵按 `Delete` 無效。

---

#### 【具體修改方案（逐檔策略、資料契約與防呆規範）】

1. **修正水平/垂直推論角度門檻 (`FreeWebCad/src/viewport/interaction/snapInference.ts` & `sketchDrawToolsHandler.ts`)**：
   - 在 `snapInference.ts` Step 7（`L819–L859`）：
     - 當具有 `options.refPoint` 時，除了檢查螢幕像素距離 `Math.abs(sy - refScr.y) <= 8`（或 `Math.abs(sx - refScr.x) <= 8`）外，**必須同時計算線段長度與夾角**：
       - 螢幕線段長度 `segLenScr = Math.hypot(sx - refScr.x, sy - refScr.y)` 必須 `>= 10`（避免極短起點抖動誤判），且**世界座標角度偏差** `Math.abs(Math.atan2(Math.abs(rawCursor.y - ref.y), Math.abs(rawCursor.x - ref.x))) <= (2.0 * Math.PI) / 180`（即嚴格限制在 `≤ 2.0°` 以內才觸發 `HORIZONTAL` / `VERTICAL` 自動吸附！）。
       - 若無 `sketchToScreen` 僅用世界座標時，同樣必須同時滿足 `Math.abs(rawCursor.y - ref.y) <= thresholdWorld` 與夾角 `<= 2.0°`。
   - 在 `sketchDrawToolsHandler.ts`（`L254–L270`）：
     - 將 `inferHorizontalOrVertical(lineStart, pt, 3.0)` 的備援容差收緊為 `1.5°`（且僅在 `useSketchStore.getState().autoConstraintsEnabled !== false` 時才自動加入 `HORIZONTAL` / `VERTICAL` 約束）。

2. **修正三點定弧 (`arcStep === 2`)、三點定圓 (`circle3Step === 2`) 與槽口 (`slotStep === 2`) 第 3 點誤吸附與衝突約束注入 (`useSketchOverlayInteraction.ts`, `sketchDrawArcTools.ts`, `snapInference.ts`)**：
   - 在 `snapInference.ts` 的 `FindSnapOptions`（`L57–L65`）新增選填屬性：
     - `excludePoints?: Point2D[]`（排除與當前正在繪製之起終點距離 `< 1e-3` 的候選點，防止第 2/3 點吸回自身起終點）。
     - `disableEntitySnap?: boolean`（供 `arcStep === 2` 決定三點弧拱高或 `slotStep === 2` 決定槽寬時，停用 `ON_ENTITY` / `ENDPOINT` / `QUADRANT` 曲線強制拉扯，僅保留格點或自由游標位置，確保小半徑 `R5` 三點弧第 3 點指哪畫哪）。
   - 在 `useSketchOverlayInteraction.ts` 的 `findSnapInferenceLocal`（`L290–L331`）：
     - 當 `activeTool === 'ARC' && arcMode === '3POINT' && arcStep === 2` 時，傳入 `disableEntitySnap: true`（或排除 `arcStartPt`, `arcEndPt`），讓第 3 點自由決定圓弧通過點與半徑，不被鄰近 12px 內的曲線強制吸走。
     - 當 `arcStep === 1`、`circle3Step === 1 | 2`、`slotStep === 1 | 2` 時，將已點選的前置點傳入 `excludePoints`。
   - 在 `sketchDrawArcTools.ts`（`L315–L320`）：
     - 移除 `L318` 對三點弧第 3 點（弧身通過點）自動注入 `TANGENT` 的 `buildSnapConstraintsForPoint({ entityId: newArc.id, subIndex: -1 }, activeSnapState, true)`（僅保留起點 `startSub` 與終點 `endSub` 的端點/曲線重合約束），徹底杜絕三點定弧在建立瞬間因第 3 點靠近鄰近圓弧而注入衝突 `TANGENT` 約束導致圓弧塌縮。

3. **實作全 2D 工具鏈「最小螢幕距離優先（Closest-Entity / Closest-Point Picking）」、修正約束徽章點擊行為與補齊 `'ORIGIN'` 選取 (`hitTest.ts`, `sketchSelectHandler.ts`, `dimensionHitTest.ts`, `sketchModifyToolsHandler.ts`, `sketchPointerMoveHover.ts`)**：
   - 在 `FreeWebCad/src/viewport/interaction/hitTest.ts` 新增並導出：
     - `computeScreenDistanceToEntity(entity: SketchEntity, screenPt: Point2D, sketchToScreen: (p: Point2D) => { x: number; y: number } | null): number`：計算游標螢幕座標 `screenPt` 到該圖元螢幕投影折線段/點之**精確最小像素距離**（若不可見回傳 `Infinity`）。
     - `findClosestEntityScreen(entities: Record<string, SketchEntity>, screenPt: Point2D, options: HitTestScreenOptions & { filter?: (e: SketchEntity) => boolean }): { entity: SketchEntity; distance: number } | null`：走訪所有符合 `filter` 的圖元，回傳 `distance <= thresholdPixels` 中**距離最小**的圖元（若距離差距 `< 0.5 px`，後建立的圖元優先於先建立的圖元，因為後畫的小圓弧常疊在先畫的大圓邊界旁）。
   - 在 `sketchSelectHandler.ts`：
     - **端點與原點最近距離拾取（`L106–L300`）**：不再遇到第一個 `<= PICK_THRESHOLD` 就 `break`，改為收集所有候選特徵點（**並補上草圖原點 `'ORIGIN'` `{ x: 0, y: 0 }`, `subIndex: 0`**），選取螢幕距離最小的特徵點！
     - **曲線最近距離拾取（`L303–L315`）**：改呼叫 `findClosestEntityScreen(entities, { x: sx, y: sy }, { thresholdPixels: PICK_THRESHOLD, sketchToScreen })` 選出距離游標最近的曲線！
     - **約束徽章與 Shift 多選防誤觸（`L81–L104`）**：
       - 當使用者按住 `Shift` 或 `Ctrl` 正在進行多圖元選取（或 `selectedEntityIds.length > 0`），且游標同時命中曲線本體（例如圓弧中點）時，**優先選取曲線圖元而非攔截為約束徽章**！
       - 當單純點擊約束徽章時，僅高亮選取該約束 `selectConstraint(clickedBadge.constraintId)`，不把該約束底下 2 個圖元同時塞入 `selectedTargets` 污染後續「加入幾何關係」的目標計數。
     - **`Ctrl+Click` 多選 vs 拖曳複製（`L320–L361`）**：
       - 在 `pointerdown` 時，`e.ctrlKey || e.shiftKey` 統一作為**多選 (`multi = true`)** 傳入 `selectTarget(..., e.shiftKey || e.ctrlKey)`，不要在 `pointerdown` 尚未移動滑鼠時就複製圖元！
   - 在 `dimensionHitTest.ts`（`L73–L260`）與 `sketchModifyToolsHandler.ts`（`FILLET`/`CHAMFER` `L199`、`EXTEND` `L368`、`SPLIT` `L420`、`OFFSET` `L459`）：
     - 全面改用 `findClosestEntityScreen`（以及端點最小距離比較），徹底消滅 `Object.values(entities)` 先命中即 `break` 的全庫通病。

4. **支援 2D 草圖圓角 (`FILLET`) 點選整圓 `CIRCLE` 並轉為圓弧或相切圓弧過渡 (`sketchModifyToolsHandler.ts`, `sketchPointerMoveHover.ts`, `filletChamferMath.ts`, `computeCurveFillet.ts`)**：
   - 在 `sketchModifyToolsHandler.ts`（`L202–L204`）與 `sketchPointerMoveHover.ts`（`L118`）：開放 `activeTool === 'FILLET'` 點選 `ent.type === 'CIRCLE'`。
   - 在 `filletChamferMath.ts` 與 `computeCurveFillet.ts`：擴充 `FilletableEntity` 或在對 `CIRCLE` 與 `LINE`/`ARC` 執行草圖圓角時，依據 `hintPoint` 計算相切過渡圓弧 `newArc` 並加上兩端 `TANGENT` + `POINT_ON_CURVE` / `COINCIDENT` 約束（或將被修剪側轉為 `ARC`）。

5. **修復 `RelationDefinitions.tsx` 與 `SketchRelationsPanel.tsx` 圖元短碼標籤重複 (`RelationDefinitions.tsx`, `SketchRelationsPanel.tsx`)**：
   - 在 `RelationDefinitions.tsx` 新增 `formatEntityShortId(entityId: string, entities?: Record<string, SketchEntity>): string`：
     - 若傳入 `entities`，可依同類型圖元順序與末尾識別碼格式化為易讀且唯一的短碼（例如 `arc-1795056738433-k9x2a` 提取類型與末尾 4 碼 `arc#9x2a` 或序號 `#1`, `#2`），取代原本千篇一律的 `.slice(0, 6)`（`"arc-17"`）。
   - 同步更新 `getTargetLabel` 與 `SketchRelationsPanel.tsx` 中的 `.slice(0, 6)` 顯示。

6. **補齊頂部 `CommandManager`「新建」按鈕、`OpenFileDialog` 匯入時退出草圖保護與特徵樹「刪除」動作 (`CommandManager.tsx`, `OpenFileDialog.tsx`, `FeatureManagerTree.tsx`, `hotkeys.ts`)**：
   - **`CommandManager.tsx`（`L134–L162`）**：
     - 在「開啟」按鈕左側新增「新建 (`FilePlus` 圖示)」按鈕（`title="新建空白零件 (Ctrl+N)"`，文字 `新建`）：
       - 點擊時若 `useSketchStore.getState().isSketching` 為 `true`，先呼叫 `useSketchStore.getState().exitSketch()`；若 `useUIStore.getState().activePropertyManager` 非空，先呼叫 `useUIStore.getState().closePropertyManager()`；接著呼叫 `useCadStore.getState().createNewDocument('Part1')`。
   - **`OpenFileDialog.tsx`（`L29–L75, L137–L252`）**：
     - 在 `importStepFileBuffer`、`importWcadFileBuffer` 與 `handleConfirmOpen` 的 `.fcstd` 分支中，匯入 3D 文件前若 `useSketchStore.getState().isSketching` 為 `true`，自動呼叫 `useSketchStore.getState().exitSketch()` 並關閉 `PropertyManager`，確保新匯入的 3D 視埠乾淨無殘留草圖疊層。
   - **`FeatureManagerTree.tsx`（`L557–L675`）& `hotkeys.ts`（`L214–L239`）**：
     - 在 `FeatureManagerTree.tsx` 對非預設基準面節點（`!DEFAULT_PLANE_IDS.has(feature.id)`）新增「刪除特徵 (`Trash2` 圖示，`title="刪除特徵"`)」按鈕，點擊呼叫 `removeFeature(feature.id)`。
     - 在 `hotkeys.ts` 當 `!isSketching` 且按下 `Delete` / `Backspace` 時，對 `useCadStore.getState().selectedIds` 中非預設基準面之特徵呼叫 `removeFeature(id)`。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── viewport/
│   ├── interaction/
│   │   ├── hitTest.ts                                      # [EDIT] 新增 computeScreenDistanceToEntity 與 findClosestEntityScreen 最近距離拾取
│   │   └── snapInference.ts                                # [EDIT] 水平/垂直推論補齊 <=2.0° 角度門檻，支援 excludePoints 與 disableEntitySnap
│   ├── sketchOverlay/
│   │   ├── useSketchOverlayInteraction.ts                  # [EDIT] arcStep===2 等階段傳入 disableEntitySnap / excludePoints 防誤吸
│   │   ├── sketchDrawToolsHandler.ts                       # [EDIT] 收緊 LINE 備援 H/V 角度容差並於 3POINT 圓排除已點選端點
│   │   ├── sketchDrawArcTools.ts                           # [EDIT] 移除三點定弧第 3 點 (arcStep===2) 錯誤的自動 TANGENT 約束注入
│   │   ├── sketchDrawCurveTools.ts                         # [EDIT] SLOT slotStep===2 排除中心線端點誤吸附避免半徑退化為 0
│   │   ├── sketchSelectHandler.ts                          # [EDIT] 全面改用最小螢幕距離拾取、補齊 ORIGIN 選取、修正徽章攔截與 Ctrl+Click 多選
│   │   ├── sketchModifyToolsHandler.ts                     # [EDIT] FILLET/CHAMFER/EXTEND/SPLIT/OFFSET 改用最小距離拾取並開放 FILLET 點選 CIRCLE
│   │   └── sketchPointerMoveHover.ts                       # [EDIT] 同步支援 FILLET 懸停 CIRCLE 預覽與最近距離判斷
│   ├── dimension/
│   │   └── dimensionHitTest.ts                             # [EDIT] 端點與曲線本體改用最小螢幕距離拾取，防相鄰圖元誤標註
│   ├── tools/
│   │   └── fillet/
│   │       ├── filletChamferMath.ts                        # [EDIT] 支援 CIRCLE 參與 2D 草圖圓角幾何求交
│   │       └── computeCurveFillet.ts                       # [EDIT] 支援 CIRCLE 與 LINE/ARC 建立相切圓角弧
│   └── __tests__/
│       └── exam308UiRemediation.test.ts                    # [NEW] 針對 BUG-308-01 ~ 07 的單元回歸測試套件
└── ui/
    ├── CommandManager/
    │   └── CommandManager.tsx                              # [EDIT] 新增「新建」文件按鈕並於開新檔時安全清理草圖/屬性面板狀態
    ├── Dialogs/
    │   └── OpenFileDialog.tsx                              # [EDIT] 匯入 3D STEP/FCStd/WCAD 時自動退出殘留草圖模式
    └── LeftPanel/
        ├── FeatureManagerTree.tsx                          # [EDIT] 補齊非預設基準面特徵之「刪除特徵」按鈕
        ├── SketchRelationsPanel.tsx                        # [EDIT] 改用唯一可辨識圖元短碼標籤
        └── sketchRelations/
            └── RelationDefinitions.tsx                     # [EDIT] 新增 formatEntityShortId 修正 slice(0,6) 時間戳截斷重複問題
FreeWebCad/src/utils/
└── hotkeys.ts                                              # [EDIT] 補齊 3D 模式 Delete 刪除選取特徵與 Ctrl+N 新建文件支援
FreeWebCad/e2e/
├── helpers/
│   └── fullUiCadHelper.ts                                  # [VERIFY] 全 UI 操作輔助器
├── exam-308-2-blade.spec.ts                                # [VERIFY/RUN] 2/3 調理機旋轉切刃全 UI E2E + STEP 往返測試
├── exam-308-1-rotary-base.spec.ts                          # [NEW/RUN] 1/3 調理機旋轉座全 UI E2E + STEP 往返測試
└── exam-308-3-upper-housing.spec.ts                        # [NEW/RUN] 3/3 調理機上座全 UI E2E + STEP 往返測試
```

---

#### 【驗收閘門（Acceptance Criteria & Self-Check Gate）】

1. **單元測試硬斷言（`FreeWebCad/src/viewport/__tests__/exam308UiRemediation.test.ts`）**：
   - 驗證 `5°`（`(-45, 23) -> (-38, 22.39)`）與 `10°`（`(-10, -19.6) -> (-14.92, -18.73)`）短斜線在 `Snap` 開啟且螢幕 `|Δy| <= 8px` 時，**絕不會**被 `findSnapInference` 強制拉平為 `HORIZONTAL`（僅 `<= 2.0°` 時才觸發水平/垂直吸附）。
   - 驗證三點定弧（`3-Point Arc`）在繪製 `R5` 過渡小圓弧時，第 3 點不會被吸回起終點或自動塞入衝突 `TANGENT` 約束，求解後 `solverStatus !== 'CONFLICTING'`。
   - 驗證當大圓 `Ø44` 先建立、小圓弧 `R5` 後建立且兩者相距 `< 2px` 時，點擊小圓弧上的座標必定透過 `findClosestEntityScreen` 精準選中小圓弧而非先建立的大圓；再 Shift 點擊大圓時，`selectedTargets` 精確為 `2` 個目標且 `TANGENT.canApply` 為 `true`。
   - 驗證 `SELECT` 模式下點擊 `(0, 0)` 可選取 `{ entityId: 'ORIGIN', subIndex: 0 }`。
   - 驗證 `getTargetLabel` 對多個不同時間戳圖元產生唯一且可區分的標籤（不再全部顯示 `arc-17`）。

2. **Playwright 100% 全 UI 模擬 E2E 與 STEP 往返硬斷言**：
   - 重跑 `FreeWebCad/e2e/exam-308-2-blade.spec.ts`（**不需在測試中手動開關 Snap 繞過缺陷**），全程透過真實 UI 點擊完成：
     - 外輪廓草圖（`Ø44`、`5°/10°` 斜線、`R55`、`R30`、`R5`、相切約束與 PowerTrim）➔ `PAD`（`0.75mm`）➔ 中心異形孔 `POCKET` ➔ `4× Ø3` 孔 `CIRCULAR_PATTERN` ➔ 刀刃削薄/斜切。
     - `featureErrors` 為 `{}`，包圍盒厚度 `spanZ ≈ 0.75mm`（誤差 `≤ 0.5mm`）。
     - 點擊頂部 `匯出` 輸出 `exam-308-2-blade.step`（檔案大小 `> 0` 且含 `ISO-10303-21;`）➔ 點擊頂部 `新建` 按鈕清空視埠（`payloadCount === 0`）➔ 點擊 `開啟` 匯入 `exam-308-2-blade.step` ➔ 驗證匯入前後 X/Y/Z 包圍盒誤差 `≤ 0.5mm`。
   - 依序完成並通過 `exam-308-1-rotary-base.spec.ts` 與 `exam-308-3-upper-housing.spec.ts` 全 UI 建模與 STEP 匯出／重讀閉環驗證。

3. **強制五大自我檢查閘門（Self-Check Gate）**：
   - [ ] `npx tsc --noEmit` 零型別錯誤（Strict Mode，禁用 `any`）。
   - [ ] `npx vitest run` 全數通過。
   - [ ] `npm run test:occt` 全數通過。
   - [ ] `npx playwright test e2e/exam-308-2-blade.spec.ts` 全數通過。
   - [ ] `npm run build` 正式打包零錯誤。
```
