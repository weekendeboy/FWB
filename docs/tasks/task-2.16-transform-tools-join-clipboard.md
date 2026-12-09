# Task 2.16：草圖移動／旋轉／縮放變形工具（Move / Rotate / Scale）、合併曲線（Join Curves）與剪貼簿機制

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.15 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.16：草圖移動／旋轉／縮放變形工具（Move / Rotate / Scale）、合併曲線（Join Curves）與剪貼簿機制

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：草圖幾何變換純函式工具（平移、旋轉、等比縮放、端點縫合合併）+ 草圖剪貼簿（Copy / Cut / Paste / Ctrl+Drag 複製）+ SolidWorks 風格屬性面板與測試任務。
   - **零 C++ 讀取**：FreeCAD `SketchObject.h` (L535-L550) `addCopy` 規格已於規劃階段完成精準點讀並完整抄錄於下方【FreeCAD 規格對照與資料契約摘要】，執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（確認五大鐵律與自我檢查閘門）
   - `docs/ARCHITECTURE_MAPPING.md`（第 1.1 節目錄骨架、第 2.2 節草圖資料契約）
   - `docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`（重點閱讀 Task 2.16 規格與包含的 ID：`B10`, `B11`, `B12`, `B16`, `A12`, `B6`）
   - `FreeWebCad/src/types/sketch.ts`（確認五大基底圖元定義）
   - `FreeWebCad/src/viewport/tools/MirrorEntitiesTool.ts` & `PatternEntitiesTool.ts`（參考圖元深拷貝、ID 重映射與內部約束複製寫法）
   - `FreeWebCad/src/store/useSketchStore.ts`（閱讀 `SketchActiveTool`、圖元與約束增刪 Action）
   - `FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx`（閱讀工具列按鈕配置）
   - `FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx`（閱讀左側面板子工具切換路由）
   - `FreeWebCad/src/utils/hotkeys.ts`（閱讀鍵盤快捷鍵分派器）

---

#### 【FreeCAD 規格對照與資料契約摘要】

1. **FreeCAD `SketchObject.h` (L535-L550) 幾何變換與複製語意對照**：
   - **移動（`B10` Move Entities）**：
     - 給定選取圖元集合 $S$ 與位移向量 $(\Delta x, \Delta y)$，以及選填 `copy: boolean`（是否保留原件並產生複本）與 `keepRelations: boolean`：
       - 若 `copy === false`（移動原件）：
         - 將選取圖元的所有幾何控制點（`POINT.position`、`LINE.start/end`、`CIRCLE.center`、`ARC.center`、`SLOT.center1/center2`）平移 $(+\Delta x, +\Delta y)$。
         - 若 `keepRelations === false`，自動移除選取圖元與外部未選取圖元之間的 `FIXED` / `BLOCK` / `LOCK` / 外部 `COINCIDENT` 約束，確保移動後呼叫 `solveSketch()` 不會被舊錨點拉回原位！
       - 若 `copy === true`（複製並平移）：
         - 為選取圖元生成全新唯一 ID 並平移 $(+\Delta x, +\Delta y)$，同時自動復刻**所有目標皆位於選取圖元集合 $S$ 內部**的相對約束（如內部 `COINCIDENT`、`PARALLEL`、`PERPENDICULAR`、`EQUAL_LENGTH`、`EQUAL_RADIUS`、`DISTANCE`、`ANGLE`；注意：`HORIZONTAL` / `VERTICAL` 在純平移下方向不變，亦可安全復刻）。
   - **旋轉（`B11` Rotate Entities）**：
     - 給定旋轉中心點 $C = (c_x, c_y)$、逆時針旋轉角度 $\theta_{\text{deg}}$（弧度 $\theta = \theta_{\text{deg}} \cdot \frac{\pi}{180}$）與 `copy: boolean`：
       - 任意點 $P = (x, y)$ 繞 $C$ 旋轉後的座標為：
         $$x' = c_x + (x - c_x)\cos\theta - (y - c_y)\sin\theta$$
         $$y' = c_y + (x - c_x)\sin\theta + (y - c_y)\cos\theta$$
       - 對 `ARC` 圖元：圓心繞 $C$ 旋轉，半徑不變，`startAngle` 與 `endAngle` 同步加上 $\theta$（保持逆時針 CCW 掃掠角完全不變，絕不翻轉！）。
       - 約束處理：當旋轉角度非 $360^\circ$ 倍數時，與座標軸方向綁定的約束（`HORIZONTAL`、`VERTICAL`、`DISTANCE_X`、`DISTANCE_Y`、`FIXED`、`LOCK`）在非複製模式下應自動解除（或在複製模式下不複製水平/垂直約束，但保留相對 `COINCIDENT`、`PERPENDICULAR`、`PARALLEL`、`EQUAL_LENGTH`、`EQUAL_RADIUS`、`DISTANCE`、`ANGLE`），防止旋轉後被 `HORIZONTAL` 強行掰回水平！
   - **縮放（`B12` Scale Entities）**：
     - 給定縮放基準點 $B = (b_x, b_y)$、縮放倍率 $k > 10^{-3}$ 與 `copy: boolean`：
       - 任意點 $P = (x, y)$ 縮放後座標為：
         $$x' = b_x + k(x - b_x), \quad y' = b_y + k(y - b_y)$$
       - 對 `CIRCLE`、`ARC`、`SLOT`：其 `radius` 乘以 $k$（且保護 `radius >= 1e-4`），`ARC` 的 `startAngle` 與 `endAngle` 保持不變。
       - 約束處理：若保留或複製了內部距離尺寸約束（`DISTANCE`、`DISTANCE_X`、`DISTANCE_Y`、`ARC_LENGTH`），其 `value` 必須同步乘以倍率 $k$，使幾何與尺寸約束 100% 匹配收斂！

2. **合併曲線 / 端點縫合（`B6` Join Curves）**：
   - 當使用者選取兩條曲線（`LINE` 或 `ARC`）的兩個開放端點（或選取兩條端點距離在指定容差內的曲線）執行 `joinCurves` 時：
     1. 找出兩條曲線距離最近的一對端點 $(t_1, t_2)$（其中 `subIndex` 為 `0` 或 `1`）。
     2. 將兩個端點座標先對齊至兩者的中點 $M = \frac{P_1 + P_2}{2}$（消除初始殘差），並建立一條驅動的 `COINCIDENT` 約束連接 `t1` 與 `t2`。
     3. 若兩條皆為共線（夾角 $< 10^{-3}\text{ rad}$）的 `LINE` 且使用者選擇「合併為單一直線（Merge Collinear Lines）」，則可選將兩條共線段合併為單一 `LINE` 並遷移兩端外接約束。

3. **草圖剪貼簿（`A12` Copy / Cut / Paste）與 `Ctrl + 拖曳` 快速複製（`B16`）**：
   - **剪貼簿契約（支援同草圖與跨草圖貼上）**：
     - 在 `useSketchStore.ts` 維護 `sketchClipboard: { entities: SketchEntity[]; constraints: SketchConstraint[] } | null`（注意：切換或退出草圖時**保留** `sketchClipboard`，以支援從草圖 A 複製、進入草圖 B 貼上的跨草圖工作流！）。
     - `copySelectedEntities()`：擷取目前 `selectedEntityIds` 對應的所有圖元，以及所有 `targets` 皆完全落在 `selectedEntityIds` 內的內部約束，深拷貝存入 `sketchClipboard`。
     - `cutSelectedEntities()`：先執行 `copySelectedEntities()`，再呼叫 `deleteSelectedEntities()`（含快照）。
     - `pasteEntities(offset?: Point2D)`：預設偏移 `(10, 10)` mm（若連續貼上可累加偏移或貼至指定游標位置），為剪貼簿內的每個圖元與內部約束分配全新唯一 ID，重映射所有 `targets[i].entityId`，寫入當前草圖、將新圖元設為選取狀態並呼叫 `solveSketch()`。
   - **`Ctrl + 拖曳` 複製（`B16`）**：
     - 在 `SketchOverlay.tsx` 的 `SELECT` 模式拖曳開始時，若偵測到 `e.ctrlKey === true` 且命中已選取（或當前點選）的圖元，立即複製該組選取圖元（連同內部相對約束），並將拖曳目標切換為新複製出的圖元實例。

---

#### 【實作檔案邊界與功能規格】

##### 1. `[NEW]` `FreeWebCad/src/viewport/tools/TransformEntitiesTool.ts`
- 實作純函式幾何變換引擎（零 DOM 依賴，100% 可單元測試）：
  - `moveEntities(entities, constraints, selectedIds, delta: Point2D, options?: { copy?: boolean; keepRelations?: boolean })`
  - `rotateEntities(entities, constraints, selectedIds, center: Point2D, angleDeg: number, options?: { copy?: boolean })`
  - `scaleEntities(entities, constraints, selectedIds, basePoint: Point2D, scaleFactor: number, options?: { copy?: boolean })`
  - `cloneEntitiesWithInternalConstraints(entities, constraints, sourceIds, delta: Point2D)`（供剪貼簿與 `Ctrl+Drag` 共用）

##### 2. `[NEW]` `FreeWebCad/src/viewport/tools/JoinCurvesTool.ts`
- 實作端點縫合與共線合併純函式：
  - `joinCurveEndpoints(entities, constraints, targetsOrEntityIds, maxGap?: number)`：自動尋找最近端點對、中點預對齊並產出 `COINCIDENT` 約束。

##### 3. `[NEW]` `FreeWebCad/src/ui/LeftPanel/TransformPropertyPanel.tsx` & `[EDIT]` `PropertyManager.tsx` / `SketchRibbon.tsx`
- 建立 SolidWorks 風格 `TransformPropertyPanel.tsx`：
  - 支援切換三種模式：`MOVE`（平移 $\Delta X, \Delta Y$）、`ROTATE`（旋轉中心 $C_x, C_y$ 與角度 $\theta$，支援算式輸入 `parseMathExpression`）、`SCALE`（基準點與縮放倍率 $k$）。
  - 支援勾選「複製 (Copy Entities)」與「保留約束關係 (Keep Relations)」。
  - 內建綠勾 `✓` 執行（含 `pushSketchSnapshot` 與失敗自動回滾保護）與紅叉 `✗` 取消。
- 在 `SketchRibbon.tsx` 新增「移動圖元」、「旋轉圖元」、「縮放圖元」、「合併端點 (Join)」按鈕。

##### 4. `[EDIT]` `FreeWebCad/src/store/useSketchStore.ts` & `FreeWebCad/src/utils/hotkeys.ts` & `FreeWebCad/src/viewport/SketchOverlay.tsx`
- 在 `useSketchStore.ts`：
  - `SketchActiveTool` 新增 `'MOVE' | 'ROTATE' | 'SCALE' | 'JOIN'`。
  - 新增 `sketchClipboard` 狀態與 `copySelectedEntities`、`cutSelectedEntities`、`pasteEntities`、`joinSelectedEntities` Actions。
- 在 `hotkeys.ts`：
  - 當 `isSketching === true` 且焦點不在 `<input>` / `<textarea>` 時，支援 `Ctrl+C`（複製選取圖元）、`Ctrl+X`（剪下選取圖元）、`Ctrl+V`（貼上圖元並重算）。
- 在 `SketchOverlay.tsx`：
  - 支援在 `SELECT` 工具下按住 `Ctrl` 鍵拖曳圖元時自動觸發複製拖曳（`B16`）。

##### 5. `[NEW]` `FreeWebCad/src/viewport/__tests__/transformAndClipboard.test.ts`
- 使用真實 `@salusoft89/planegcs` WASM 驗證：
  1. **Move（平移原件與平移複製）測試**：驗證單一與多圖元（含矩形 4 線）平移後座標精確偏移 $(\Delta x, \Delta y)$ 且 PlaneGCS 求解 `SOLVED`。
  2. **Rotate（旋轉原件與旋轉複製）測試**：驗證將含 `HORIZONTAL`/`VERTICAL` 的矩形與 `ARC` 繞指定中心旋轉 $45^\circ$ 後，圓弧起訖角保持 CCW 不翻轉，水平/垂直約束自動解綁使矩形保持 $45^\circ$ 傾斜且 `SOLVED` 無衝突。
  3. **Scale（等比縮放）測試**：驗證將標註有 `DISTANCE = 20` 的線段與 `RADIUS = 10` 的圓以 $k = 2.5$ 縮放後，座標、半徑與尺寸約束值同步放大為 $50$ 與 $25$，求解後 `SOLVED` 零誤差。
  4. **Join Curves（端點縫合補重合）測試**：驗證兩條相距 $0.5\text{ mm}$ 的分離線段/圓弧執行 `joinCurveEndpoints` 後自動補上 `COINCIDENT` 並於求解後完全閉合（端點距離 $< 10^{-6}$）。
  5. **Clipboard（同草圖與跨草圖 Copy / Cut / Paste）測試**：驗證在草圖 1 複製帶內部約束的圖元群組，切換至草圖 2 呼叫 `pasteEntities` 後，新圖元 ID 不衝突、內部相對約束完整保留且求解 `SOLVED`。

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】

宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**（嚴禁使用 `any` 或 `@ts-ignore`）。
2. `npx vitest run`：包含新增之 `transformAndClipboard.test.ts` 在內的所有單元測試 **100% PASS**。
3. `npm.cmd run test:occt`：所有 OCCT WASM 測試 **100% PASS**。
4. `npx vite build`：正式環境打包 **0 errors**。
5. **兩次不過止損機制**：若遇到同一個測試或求解問題連續嘗試修復 2 次仍未解決，必須立即停手並依 `GEMINI.md` 鐵律五回報。
```
