# FreeWebCAD 全 UI 參數化建模與 E2E 驗收標準指南（Playbook — 兩階段驗證法）

> **用途**：未來每次進行新零件建模規劃與測試實作前，先依 [docs/INDEX.md](../INDEX.md) 確認需讀取的章節（階段 1A/1B 先讀 `§1–§4`、`§6.1`、`§7.1`；階段 2 再讀 `§2.2`、`§5`、`§6`、`§7.2–§7.3`），並嚴格遵守 **「三段式標準驗證管線：階段 1A（純無頭 OCCT）➔ 階段 1B（無頭 PlaneGCS 全約束）➔ 階段 2（100% 全 UI Playwright E2E）」**，對照使用者提供的「零件工程圖紙＋標準 `.step` 檔案（Ground Truth）＋大概繪製流程圖」執行規劃、建模與雙重 STEP 驗收。階段 1A/1B 未 100% 達標前，**嚴禁啟動階段 2**。

---

## 一、標準輸入解析與規劃前置作業

每次開工前，依序完成以下三項前置解析，並將拆解後的「特徵樹計畫表」與「識圖防呆核對表」確認無誤後，再進入階段一無頭測試。

### 1.1 優先遵從使用者流程圖
- 以使用者提供的「大概繪製流程圖」為主軸，逐階細化為明確的特徵樹（`Step 1 → Step N`），包含每一步的基準面／附著面、草圖工具、約束條件、3D 特徵參數與預期實體變化。
- **嚴禁擅自刪減、合併或偷換關鍵步驟**（例如流程圖明確要求「薄殼＋拔模＋卡扣」時，不可改成單純實心積木或水平方塊替代）。

### 1.2 標準 `.step` 唯讀解析（Ground Truth Extraction，嚴禁作弊）
- **一鍵 CLI 快速提取（最省 Token 首選）**：在 `FreeWebCad/` 下直接執行無頭 STEP 健檢指令，單行同時取得一至多個 `.stp` 的 `solids`、`faces`、精確 `volume`、`sortedSpans`、`surfaces` 分類與主要圓柱/圓弧半徑（免開瀏覽器、免手算）：
  ```powershell
  & "D:\AI test\FWC\FreeWebCad\node-v24.21.0-win-x64\node.exe" scripts/inspect-step.mjs e2e/fixtures/<part>.stp
  ```
- 若於測試內撰寫比對斷言，則透過 `inspectStepFileContent`（`FreeWebCad/e2e/helpers/fullUiCadHelper.ts`）或 `measureGroundTruthStepNode`（`FreeWebCad/e2e/helpers/stepTruthNode.ts`）取得同等幾何基準指標：
  - `solids`（必須為 `1` 個 `MANIFOLD_SOLID_BREP` 閉合實體）
  - `bbox.sortedSpans`（降冪排序包圍盒 `[max, mid, min]`）與各軸向 `min` / `max`
  - `faces` 總面數，以及 `planes`、`cylindricalSurfaces`、`conicalSurfaces`、`toroidalSurfaces`、`bsplineSurfaces` 分佈數量
  - 主要圓弧／圓柱／圓環半徑清單與標準實體體積（`Volume`）：
    - **階段一無頭環境**：於測試內以 `readStepStream`（`FreeWebCad/src/workers/cad/io/stepReader.ts`）搭配 `OCCTScope` 唯讀計算標準 `.step` 體積與包圍盒，不需啟動瀏覽器。
    - **階段二 UI 環境**：優先使用 `measureGroundTruthStepNode` 直接在 Node 端量測 Ground Truth，避免啟動瀏覽器開關標準 `.step` 耗時；若須經 `OpenFileDialog` 驗證，讀取後須立即開新空白文件並先確認 `await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30000 })`。
- **多階段 `.step` 差異前置對帳**：當使用者提供多階段 `.step`（如 Stage 1 / 2 / 3）時，應逐階提取面數、曲面類型與圓柱／孔徑半徑，提前揪出「工程圖名義值 vs 標準 `.step` 實測值」差異（例如螺紋孔 ISO 實測底孔 `M12 → Ø10.106`、`M4 → Ø3.242`、局部退刀槽寬度或圖紙未收錄之細部特徵），先與使用者確認定案再開始寫測試。
- **嚴禁作弊**：絕對禁止在正式建模流程中匯入標準 `.step` 檔案、或抄寫 `.step` 內的 `CARTESIAN_POINT` / `B_SPLINE_SURFACE` 頂點來偽造幾何。

### 1.3 識圖防呆核對表（動手前必逐項條列）
規劃草圖座標與特徵順序前，必須對照工程圖三視圖與剖視圖確認：
1. **凹凸方向**：每個局部特徵是**外凸（PAD）**還是**內凹（POCKET / HOLE）**？（例如 `308-1` 左端十字為外凸花鍵而非內凹十字槽，禁止凹凸顛倒。）
2. **`Ø` 直徑轉 `R` 半徑換算表**：迴轉草圖或圓弧特徵必須逐段列出 `直徑 Ø → 半徑 R = Ø / 2` 對照表（如 `Ø41.4 → R20.7`、`Ø40 → R20.0`、`Ø28 → R14.0`、`Ø15 → R7.5`、`Ø9.5 → R4.75`、`Ø6 → R3.0`、`Ø3 → R1.5`），禁止口算錯誤或漏除 `2`。
3. **全域包圍盒邊界**：確認 `總高 / 總長 / 總寬` 是否包含下伸段（如 `308-3` 導出口向下多伸 `15 mm`）、凸耳或卡扣，避免錯把局部高度當全高。
4. **未標註公差與共通規格**：務必檢查圖框右下角附註（如「未標註之拔模角度為 X 度」、「未標註之圓角為 R X」），以及倒角（`0.3×45°` 等）所在的內外台階位置。

---

## 二、三段式標準驗證管線（階段 1A ➔ 階段 1B ➔ 階段 2）

所有新零件一律依下列三段式順序驗證，嚴禁跳過階段 1A/1B 直接撰寫全 UI 測試。

### 2.1 階段 1A（純無頭 OCCT）與階段 1B（無頭 PlaneGCS 全約束）
1. **階段 1A 目標**：優先排除「識圖錯誤、半徑算錯、特徵順序不當、OCCT 核心 Bug」，建立 `FreeWebCad/src/workers/__tests__/exam-<題號>-headless.occt.test.ts`（純幾何座標驅動），確保 FreeWebCAD 的 `DocumentTree` + `DAGEngine` 能精準建出與標準 `.step` 吻合的 3D 模型。
2. **階段 1B 目標（無頭 PlaneGCS 全約束 + 微擾殘差壓力測試）**：於 `FreeWebCad/src/workers/__tests__/exam-<題號>-constrained.occt.test.ts` 將全部草圖改以正式 `PlaneGCSSolver`（WASM）從 `±0.3 ~ 0.5 mm` 初始座標微擾收斂至 `DOF === 0`、`redundants === 0`（禁用非原點 `FIXED`），驗證帶求解殘差下 `DAGEngine` 仍能零錯誤通過 Stage 1–3，並支援 `EXPORT_WCAD=1` 匯出完整約束 `.wcad` 檔供 UI 預覽與基準對照。
3. **實作方式**：
   - 依使用者流程圖與圖紙尺寸，分別建立階段 1A（`FreeWebCad/src/workers/__tests__/exam-<題號>-headless.occt.test.ts`）與階段 1B（`exam-<題號>-constrained.occt.test.ts`，使用 `vitest.occt.config.ts` 執行）。
   - 直接透過專案正式的 `DocumentTree` 資料結構呼叫 `DAGEngine` 重算與 `exportStepFromShapes`／`exportStepFromDoc` 匯出 `.step`，**禁止改寫或繞過正式幾何算子**；所有暫存 OCCT 物件與快取須嚴格納入 `OCCTScope` 與 `ShapeRegistry` 釋放。
4. **階段 1A/1B 硬閘門（未全數達標前，嚴禁進入階段 2）**：
   - `featureErrors` 為空，合法單一水密實體（`MANIFOLD_SOLID_BREP === 1`）。
   - 與標準 `.step` 比對：
     - 排序包圍盒 `dx × dy × dz` 誤差 **`<= 0.5 mm`**；
     - 實體體積（Volume）相對誤差 **`<= 1.5%`**；
     - 總面數與各類曲面數（平面 / 圓柱 / 圓錐 / 圓環，含 OCCT 解析等價之 `SURFACE_OF_REVOLUTION`）與標準檔一致，且**無 0 厚度殘留薄膜**。
   - 若階段 1A/1B 暴露出 `FreeWebCad/src/workers/` 底層幾何核心 Bug，先在無頭測試裡快速定位並回報（或依指示修復）直到階段 1A 與 1B 皆全綠。
5. **階段 1A/1B 完成回報與低 Token 交接閘門**：
   - 輸出無頭對齊數據表（體積、排序包圍盒、總面數與各類曲面分類對照標準 `.step`）與關鍵里程碑 `{ step, faces, vol }` 基準清單，**先暫停並等待使用者確認**（或依使用者明確授權確認無誤後進入階段二）。
   - **階段切換節流建議**：階段一確認定案後，建議執行 `/compact` 或開新對話執行階段二，僅帶入定案特徵樹與 `{ step, faces, vol }` 基準 JSON（PDF/PPTX 尺寸已轉為文字座標表者，階段二不再重複載入圖檔）。

### 2.2 階段二：100% 全 UI 模擬 Playwright E2E 驗證
1. **前提**：僅在階段一無頭測試 **100% 通過**（且經確認）後才啟動。
2. **實作方式**：
   - 嚴格沿用階段一已驗證正確的**特徵樹順序、草圖座標與尺寸參數**，撰寫 `FreeWebCad/e2e/exam-<題號>-*.spec.ts`。
   - **100% 全 UI 操作**：所有建模、STEP 匯出與開新檔重讀皆須透過真實 Playwright 滑鼠與鍵盤點擊完成，嚴禁以 `__test_bridge__` 注入草圖或特徵。
   - **除錯聚焦**：由於幾何與特徵順序已在階段一確認無誤，階段二若失敗即視為純 UI／鎖點／拾取／PropertyManager 缺陷，依同一卡點最多重試 `2` 次即停損記錄 Bug，不浪費額度盲試。
3. **階段二最終驗收**：
   - 產出 STEP 必須通過與階段一對齊的標準 `.step` 硬斷言（體積誤差 **`<= 2%`**、排序包圍盒誤差 **`<= 0.5 mm`**、面數與曲面分類一致且無 0 厚度殘留薄膜），並完成「ExportDialog 匯出 ➔ 開新檔 ➔ OpenFileDialog 重讀」往返閉環驗證。

---

## 三、2D 草圖避坑鐵律

### 3.1 少修剪、多拆步（核心原則）
- **禁止單一超載草圖**：不要把外輪廓、內孔、鍵槽、多條相切圓弧全部擠在同一張草圖裡靠大量 `Power Trim`（剪裁圖元）硬切，否則極易發生修剪錯邊、殘留毛刺或封閉環斷裂。
- **獨立特徵拆成獨立草圖**：
  - 中心圓孔與鍵槽分開切除（先 `POCKET` 圓孔、再 `POCKET` 槽口）。
  - 帶半圓端頭的鍵槽或長孔，**直接使用 `直槽口 (SLOT)` 工具**（`STRAIGHT` / `CENTER_STRAIGHT` / `ARC` / `3POINT_ARC`），不要手畫矩形＋圓弧再修剪。

### 3.2 小轉角圓角優先放 3D
- 密集草圖中（尤其是已有 `TANGENT`、`POINT_ON_CURVE` 與角度斜線的輪廓）若包含小半徑轉角圓角（如 `R5`、`R2`），**優先在草圖保留尖角**，待 3D 實體建立後再用 `FILLET` 倒出，可大幅降低 PlaneGCS 求解器翻轉或 2D 圓角工具誤選風險。

### 3.3 視埠縮放與鎖點紀律
- **注意縮放方向**：`ViewportController.ts` 預設 `invertZoom = true`，呼叫 `zoomViewportByWheel(page, deltaY)` 時：
  - **`deltaY > 0`（正值）＝ 放大（拉近鏡頭）**
  - **`deltaY < 0`（負值）＝ 縮小（拉遠鏡頭）**
- **小特徵繪製前必放大（局部居中＋游標深放大）**：繪製極細特徵（如 `0.3 mm` 退刀槽台階、`R1` 溝槽圓弧、窄階梯 T 型槽、`5°`/`10°` 短斜線或 `Ø3` 小孔）前，先以 `Ctrl + 中鍵拖曳` 將目標草圖座標移至視埠中央，再於該座標游標處連續正向（`deltaY > 0`）滾輪深放大並 `waitForCameraStable(page)`，確保目標點在螢幕上遠大於 `12–16 px` 鎖點半徑，避免被 `snapInference` 吸扁成水平/垂直線或重疊線；標註完成後按最適按鈕恢復全局視角。
- **非正交斜線／微弧即時控制**：`SketchRibbon` 已於「自動約束」旁並列提供「幾何吸附 (Snap)」切換鈕；手工繪製 `5°`／`25°` 等非正交斜線時，亦可於滑鼠移動與點擊期間按住 **`Alt` 鍵** 暫時略過本次幾何吸附與自動約束推論（無須來回切換 StatusBar 開關）。繪製「圓心起訖弧 (`CENTER`)」第二步指定終點時，狀態列會即時顯示半徑 `R`、張角 `Δθ` 與 `CW/CCW` 方向以利確認微小弧段（如 `0.33 mm` 圓角弧）。
- **HUD 淨空與視框對中**：自動縮框 helper（如 `frameSketchBoxUI`）平移單步位移應夾限於畫布寬高的 `±35%` 並迭代收斂至中心 `<= 35 px`，且頂部邊界至少保留 `minY >= 0.14 * box.height` 淨空，避免上方圖元落入 Heads-Up 工具列（`y ≈ 130–172 px`）攔截點擊。
- **`auto: false` 會丟失折線與圓弧重合約束**：`buildSnapConstraintsForPoint` 在 `autoConstraintsEnabled === false` 時會直接回傳 `[]`；因此折線交接點、回閉原點與 `drawCenterPointArcUI` 第三擊建立端點時必須保持 `auto: true`，而 `snap: false` 的純軸對齊線段於標註前應檢查並顯式補上 `'垂直'` / `'水平'`。
- **切換「建構線」前必先取消選取**：Header 的 `建構線` 按鈕在仍有選取圖元時會切換該已選圖元的 `isConstruction` 屬性而非切換繪製模式；呼叫 `setConstructionModeUI` 前必須先點擊面板「取消選取」。
- **智慧型尺寸選邊優先於選點**：標註平行線間距（如 T 型槽各段寬度 `6 mm / 12 mm`）時，優先點擊兩條平行線段**中段**而非端點，避免因視埠偏小誤吸相鄰頂點造成輪廓歪斜。
- **執行 `Power Trim` 避讓端點**：`dragSketch2D` 劃過軌跡應穿過目標線段中段，遠離兩端點與其他線段交點。
- **斜向特徵與角度約束**：遇 `5°`、`10°`、`60°` 等斜向幾何，先繪製建構線（Construction Line）或建立 `ANGLE` 傾斜基準面定位，**嚴禁用水平／垂直矩形偷代斜向卡扣或斜槽**。

### 3.4 全約束、跨特徵精度防線與零面積防線
- 重要草圖結束前應補齊關鍵尺寸與幾何關係（目標 `DOF = 0`，不處於 `CONFLICTING`），避免只靠未約束像素點擊座標硬撐。
- **曲面／切線接縫輪廓嚴禁用純點擊近似**：凡後續會接續 `UP_TO_SURFACE` + `Fuse` + 曲面交界大圓角（如馬鞍面 `R15`）或 `Sweep` 交集切割的輪廓，`1e-5` ~ `2e-3 mm` 的螢幕量化誤差都可能導致下游 `ChFi3d` 失敗；繪製後必須先套用幾何關係（`垂直`、`同心` 等），再用 `SmartDimension` 精確鎖定半徑與原點距離，並以唯讀檢查確認核心參數無偏移。
- `makeWireFace.ts` 與 `booleanOps.ts` 已內建零面積封閉環與退化聯集防護，但腳本仍應避免來回重複點擊同一線段導致草圖無法成面。
- **消除 `1 redundants` 防止 Levenberg-Marquardt 次微米殘差擊穿 `1e-7 mm`**：當草圖存在冗餘閉環（如封閉三角形建構線、雙端重合又重複軸線吸附）引發 `Sketcher Redundant solving: 1 redundants` 時，求解器會停止在 `~2e-7 ~ 8e-7 mm` 殘差。對後續須執行共面 `UnifySameDomain` 合併（如斜面多階刻劃 `nInner = +0.1`）或正交旋轉台階（`草圖1` 垂直肩牆）之草圖，應拆成無冗餘開鏈建構線（如獨立 `L1 + bevel`、最後再畫超出輪廓的旋轉軸）並等待 `solverStatus === 'FULLY_CONSTRAINED'`，驗證 `maxVertDx < 1e-9` 與基準端點 `< 1e-8`，否則 `1.5e-7 rad` 微斜會使端面變成 `CONICAL_SURFACE` 並讓下游圓角／倒角退化為 `B_SPLINE_SURFACE`。
- **原點多邊形／圓先偏移再重合＋斜線長度避標註圖標**：以原點為中心的正多邊形或圓（如 `草圖5/6`）直接點擊 `(0, 0)` 易無法綁定中心重合或角度定死；改先於 `(0.4, 0.4)`（`snap: false`）畫出輪廓、設定方向（`水平`）與尺寸後，再對中心與 `(0, 0)` 套用「重合」。斜線加標平行長度時應避開中點 `0.20 mm`／`//` 圖標改點 `25%` 處並將放置點沿斜線法向拉開，避免誤觸 `水平距離`。

### 3.5 草圖附著面與掃掠基準面選擇（優先基準面偏移／實際路徑座標對齊）
- **實測機制**：直接點選 3D 實體網格平面建立草圖時，UI 預覽以網格面質心（`extractSketchPlaneFromMeshFace`）作為草圖原點，但 Worker 內 `DAGEngine` 重算時會以 OCCT B-Rep 面之 UV 原點（`extractPlaneFromSolidFace`）覆寫 `sk.plane`，易導致草圖點位／孔位漂移。
- **標準解法**：
  1. 凡位於預設基準面固定偏移處之平面特徵，優先使用「預設基準面 ＋ `草圖附著偏移`（視需要勾選 `反轉法向`）」，或先建立 `DATUM_PLANE`（自訂基準面）再於該基準面起草。
  2. 注意預設 `前/上/右基準面` 已佔用編號 `1–3`，第一個使用者建立的自訂基準面預設命名為 **`基準面4`**（依序遞增）。
  3. **掃掠基準面對齊實際解算路徑**：若自訂基準面需對齊 `Sweep` 路徑弧最高點或端點法向，應唯讀讀取已確認路徑草圖的實際圓弧中心／端點座標（例如 `arc.center.x`）填入偏置距離，避免理論值與螢幕繪圖座標存在 `5e-6 mm` 差異而引發 `MakeSolid()` 失敗。
  4. 若後續 `POCKET` 預設朝向實體外側切除，務必點擊面板內的 `button[title="反轉方向"]` 切換切削方向。
  5. **反向 `OFFSET` 基準面之 `xDir` 翻轉**：以 `DatumPlanePropertyManager` 建立 `OFFSET + 反轉方向` 基準面時，其局部 `xDir` 可能同步反向（例如 `plane-top` 反向偏移時 `xDir = (-1, 0, 0)`）；於該面上繪製偏心圓或橢圓前必須先確認 `xDir` 符號（如改填 `(-x, 0)`）。
  6. **連續閉合折線、旋轉軸雙端點與微傾角鎖定**：封閉旋轉輪廓應使用連續閉合折線（點 `1 → 2 → … → 1`）防止分段重畫導致轉角自交；選取旋轉軸線 `<option>` 時須同時比對起訖兩端點座標，避免誤選共用起點的垂直端邊。對於傾角 `< 5°` 的拔模斜線（如 `2.6°` 凸台），連續繪製易被自動平行約束吸平為直圓柱，須補 `SmartDimension` 鎖定終端半徑／角度；非整數網格圓心亦應加標距原點尺寸以滿足 `0.001 mm` 導引線穿刺容差，且短圓弧（弦長 `< 10 mm`）繪製前須先局部放大。

---

## 四、3D 特徵順序黃金法則

### 4.1 迴轉件（`REVOLVE` / `GROOVE`）
- **內腔與內部倒角直接畫在 2D 旋轉截面內**：所有同軸的內部階梯孔（如 `Ø20 / Ø15 / Ø9.5 / Ø6 / Ø3`）、內壁拔模錐度、以及位於封閉空腔內部的倒角（如中心柱端 `0.3×45°`）與內部肩角，**一律直接畫在 2D 旋轉（或旋轉切除 `GROOVE`）草圖中**，嚴禁轉出外殼後才企圖在封閉空腔裡做 3D 選邊。
- **旋轉軸防呆紀律**：草圖內的旋轉軸線應優先畫成**建構中心線（Construction Line）**；因若草圖無中心線且有實線貼齊 `y = 0`，`inferDefaultRevolveAxis` 會自動推論為水平 `u-axis` 導致錯向旋轉。於 UI 面板設定旋轉軸時，一律對旋轉軸 `<select>` 呼叫 `.selectOption(...)` 明確指定目標軸線，嚴禁依賴預設推論。
- 若小孔半徑極小（如 `R1.5` 非常靠近 `Y=0` 旋轉軸線），可將外殼主體與小孔拆成「主體 `REVOLVE` ➔ 後續鑽孔 `POCKET` / `GROOVE`」，並先放大視埠再繪製中心軸附近線段。

### 4.2 薄殼拔模件（`DRAFT` + `THICK_SOLID`）
嚴格遵守以下特徵順序，不可顛倒：
1. **完整實心外型先行**：先建好底座主體＋下伸導出口實心＋斜坡造型（用 `上基準面`/`右基準面` 雙向對稱 `POCKET` 切出 `25°` 等大斜面）＋進料筒實心體。
2. **全面外拔模（`DRAFT`）**：確保所有外牆（包含圓柱面與多邊平面牆）一次選齊並完成拔模，確認 `CONICAL_SURFACE` 已生成。
3. **外觀大圓角（`FILLET`）**：在抽殼前先倒出會影響等壁厚內腔造型的大圓角（如 `R10`、`R5`）。
4. **一次性多開口抽殼（`THICK_SOLID`）**：一次點選所有連通外部的開口面（如底座底面、導出口底面、進料筒頂面），執行向內等壁厚抽殼（如 `-3 mm`），同時完成底座與進料筒等厚內腔。
5. **最後長二次特徵與細圓角**：抽殼完成後，再於頂面/側面建立弧形導引槽、凸筋、軸套凸台、斜向卡扣耳，並於特徵樹最末段統一倒出 `R2`、`R0.8`、`R0.5` 等小圓角。
- **嚴禁反序**：禁止先抽殼再去切大斜坡或對已抽殼零件硬挖無拔模直孔。

### 4.3 內部空腔肋板
- 位於封閉迴轉空腔內的加強肋，優先在中心平面以**封閉輪廓草圖 ＋ `PAD (MID_PLANE)` ＋ `CIRCULAR_PATTERN`**（並配合 `makeRib` 或對稱伸長貼合實心區）建構；若使用 `RIB` 工具，務必於該步驟後立即檢查實體包圍盒與 STEP 跨距是否嚴格收斂於母體外徑內。

### 4.4 漸變斜坡削薄（如刀刃開鋒）
- 當圖面要求厚度漸變且寬度隨曲線變化的斜面（例如 `0.75 mm → 0.50 mm` 沿雙圓弧漸變開鋒）時，應評估以雙截面 **`Subtractive LOFT`（放樣切除）** 實作；**嚴禁使用 90° 直角 `POCKET` 台階蒙混**。

### 4.5 陣列與孔特徵
- 沉頭孔／皿頭孔優先評估 `HolePropertyManager`（`COUNTERBORE` / `COUNTERSINK`），或以明確的「先孔後沉頭＋個別 `CIRCULAR_PATTERN`」實作。
- 在 `HolePropertyManager` 同時啟用「攻牙內螺紋 (Threaded)」與「沉頭孔 (CB)」自訂實測底孔／沉頭尺寸時，面板內 `input[type="text"]` 依序對應：`nth(0)` 螺紋深度、`nth(1)` 底孔直徑、`nth(2)` 孔深、`nth(3)` 鑽尖角、`nth(4)` 沉頭直徑、`nth(5)` 沉頭深度；確認套用一律點擊 `getByTestId('hole-pm-confirm')`。
- 操作 `Pattern3DPropertyManager`（含 `LINEAR_PATTERN` / `CIRCULAR_PATTERN` / `MIRRORED`）時：**先選取目標特徵節點（或先設軸向 `X / Y / Z` 與數量）再調整作用域勾選**，避免預設 `BODY + Z 軸 6×` 觸發重度即時預覽。
- 開啟 `Pattern3DPropertyManager` 時會依當下 `selectedIds` 自動帶入特徵樹選取；`PatternScopeSection` 標題列提供「全選 (`pattern-scope-select-all`)」與「清除 (`pattern-scope-clear`)」快捷鈕，可先點擊 `pattern-scope-clear` 或以 `pattern-source-<featureId>` 精準勾選目標（勿誤取消「均勻分佈」或「合併結果」等參數 checkbox），若存在同名特徵（如多個 `伸長除料`）應指定完整索引並明確選擇對稱基準面（如 `前基準面 (Z=0)`）；欲對獨立本體執行陣列（如雙線螺紋）則切換至 `整個實體 (Bodies)` 透過 `FeatureScopeSection` (`feature-scope-mode-SELECTED_BODIES`) 指定。

### 4.6 多截面放樣與曲面混合造型（`LOFT` / `SURFACE_OFFSET` / `CUT_WITH_SURFACE` / `BOOLEAN`）
- **多截面放樣（`LOFT`）**：先依空間順序逐一建立基準面與未消耗截面草圖再開啟 `LoftPropertyManager`（預設依未消耗草圖建立正序自動帶入），確認套用前檢查 `loft-section-row-*` 次序是否為單調前進順序。
- **曲面偏移＋曲面切除實體（凹雕/共形造型）**：
  1. 伸長產生工具實體時，務必明確取消勾選 `合併結果 (Merge Result)`，使工具體維持獨立 Solid。
  2. 操作 `SURFACE_OFFSET`（或 `REPLACE_FACE`）選取複數表面時，依序點選後須驗證面板清單與計數標籤已累積全部目標表面（如 `目標表面 (2)`），再點擊 `加入已選面`／調整法向偏移方向與確認。
  3. 開啟 `CUT_WITH_SURFACE`（曲面切除）時，同時於 `<select>` 指定 `切割曲面或基準面`（`偏移曲面`）與 `目標切割實體`（工具體），並依幾何貫穿需求決定是否取消 `自動延伸曲面`。
  4. **執行 `BOOLEAN` 前核對工具清單與取代狀態**：`BooleanPropertyManager` (`analyzeBooleanToolCandidates`) 已支援追蹤上游 `scopeMode === 'SELECTED_BODIES'` 之局部編修特徵（如僅裁切獨立螺紋體的 `伸長除料`）並結合 `solidCatalog` 排除已被取代之舊獨立本體（清單標示「已取代」），但面對 `CUT_WITH_SURFACE` 等未納入局部 `targetSolidKeys` 的流程時仍須核對工具清單（必要時使用 `boolean-clear-tools` / `boolean-reset-tools`）並斷言 `工具本體 (N)` 數量與目標名稱正確，避免舊獨立柱體重複參與布林。
  5. 後續若需鏡射工具體後一併減料，鏡射時保持 `mergeSolids = false`，最後再以 `BOOLEAN (Cut)` 明確選定基底主體與兩側工具體執行差集，避免工具體殘留於複合體內。

### 4.7 螺旋外螺紋與弧形文字凸雕（`HELIX` / `SWEEP` / `SKETCH TEXT`）
- **雙線外螺紋標準流程**：先於頸部圓柱面建立 `基準軸 (CYLINDER_AXIS)` ➔ 建立螺紋起點位移 `基準面` ➔ 建立 `螺旋曲線 (HELIX)` ➔ 繪製牙型截面草圖 ➔ `掃掠填料`（明確選取曲線與輔助脊線 `基準軸`，且取消 `合併結果`）➔ `環狀陣列 (COUNT=2, Y 軸)` ➔ `布林聯集 (Fuse)` 將雙線螺紋併入瓶身。
- **瓶底弧形文字凸雕**：先繪製弧形建構導引線，於文字工具填入內容／字高／對齊並以 `<select>` 綁定 `guideEntityId` 後產生輪廓，後續伸長方向須確認朝向瓶底實體內側（視基準面法向切換 `反轉方向`）。
- **連續多發獨立 `文字` 工具（如 `0~9` 刻度數字）**：`sketchDrawToolsHandler` 在點選放置或編輯文字後會維持 `editingGroupId != null`，若未確認即點選下一個位置只會更新既有文字群組；迴圈建立多組獨立文字時，每次皆須重選 `文字` ➔ 填寫文字／字高／字距／旋轉角／對齊 ➔ 點擊基準點 ➔ 點擊 `sketch-text-confirm-btn` 歸零 `editingGroupId`。

---

## 五、全 UI 操作與 3D 拾取避坑指南（階段二必讀）

### 5.1 3D 選面／選邊避坑與無遮蔽拾取守則
- 在 `Draft`、`Fillet`、`Chamfer`、`Shell` 等 3D 選面／選邊模式下，若游標射線較靠近 `前/上/右基準面`，`CADViewport.tsx` 目前可能判定為 `isDatumHit` 並觸發 `setSelectedSubShapes([])` **清空已選清單**；同時開啟 `圓角`／`倒角` 面板會因 `useMeshSync.ts` 的 `useEffect` 依賴 `selectionMode` 而在切換至 `EDGE` 模式時自動呼叫 `zoomToFit()` 重設相機。
- **實操守則**：
  1. **主動隱藏 3D 基準面（治本）**：進入 `Draft` / `Fillet` / `Chamfer` / `Shell` 選面／選邊前，優先透過視埠頂端 Heads-Up 工具列「隱藏/顯示項目」（`button[title*="隱藏/顯示項目"]`）關閉 `基準面 (Datum Planes)`，徹底杜絕 `isDatumHit` 清空已選清單，並維持選點刻意避開 `X = 0`、`Y = 0`、`Z = 0` 交線區域之輔助習慣。
  2. **先開 PropertyManager 與切好不影響鏡頭的開關，再調鏡頭選邊**：必須先點擊工具列按鈕開啟 `圓角`／`倒角` PropertyManager 並確認面板顯示後，可先調整不會引發相機重設的選項（例如取消不需要的 `相切傳播`、`合併結果`、`自動延伸曲面` 或先設好目標實體/作用域），再執行鏡頭歸位、軌道旋轉、平移居中與游標局部放大，避免辛辛苦苦對準的視角被 `setSelectionMode('EDGE')` 觸發 `zoomToFit()` 重設，也減少途中重複觸發無效重預覽。
  3. **先選齊全部邊線，最後再填數值；歸位一律按 UI 最適按鈕**：填入半徑／倒角距離後焦點會留在輸入框內，此時按鍵盤 `'f'` 會誤鍵入 `'0.3f'` 而非縮放歸位。多視角切換前的鏡頭歸位一律點擊 Heads-Up 的 `button[title*="整頁模式 / 最適大小"]`，且應於**全部邊線選取完畢後**再填寫數值並斷言顯示文字（如 `0.30 mm` / `0.50 mm`），填完隨即確認套用。
  4. **各面板選取計數文字差異、去誤擊與防 Toggle 反選**：注意不同面板文案差異（`Fillet3DPropertyManager` 顯示 `N 項已選取`，`Chamfer3DPropertyManager` 顯示 `N 條已選取`；`Draft` 顯示 `拔模側面 (N)`；`SurfaceOffset` 顯示 `目標表面 (N)`）；每次 `clickWorld3D` 後必須立即檢查 `selectedSubShapes` 變化——若誤擊背景非目標邊線應立即點擊左側面板該列「移除此項目」按鈕剔除，若誤觸已選邊造成反選則補點復原，嚴禁在多選／漏選狀態下直接確認。
  5. **表面局部三角篩選禁止空命中退回＋內外同半徑邊線高度分離**：
     - 以 `findSolidFacesInMesh` 搭配三角面局部過濾條件（如 `Math.hypot(x, z) < 16` 鎖定薄殼內頂棚）時，若某面沒有任何三角形命中該條件，**必須直接跳過該面**，嚴禁退回改用該面全部三角形（否則外底殼大曲面會混入候選清單）。
     - 上游進行圓角或縮邊後若使外緣與內腔緣落在相近半徑（如 `R ≈ 23.5`），篩選內腔邊線不可僅靠半徑，須加上曲面高度／法向差值遮罩（如 `y < yTop(x, z) - 2.0`）徹底隔離外部邊線。
  6. **變化半徑圓角 (`VARIABLE`) 專屬操作時序**：
     - 切換至 `變化半徑 (Variable)` 模式後，**`相切傳播` checkbox 僅於選中至少 1 條邊線 (`focusedDraft`) 後才會掛載且預設勾選**，因此必須於 `pick3DEdgesUI` 選完邊線**之後**再關閉不需要的 `相切傳播`。
     - `VARIABLE` 模式下點擊 3D 邊線附近可能會自動插入控制站點；逐邊設定 `R1`、`R2` 與控制站點前，應先清光該邊既有殘留控制站點（`button[title="刪除此控制點"]`）再新增目標站點。
  7. **閉環軌道旋轉與深槽／`270°` 內凹角／內腔開口無遮蔽視角策略**：
     - 以閉環中鍵拖曳（讀取相機方向計算角差，收斂閾值 `dot > 0.998`，角度誤差 `< 3.6°`）搭配 `Ctrl + 中鍵` 局部居中與游標放大，取代硬編碼固定像素拖曳；
     - 面對斜壁退刀槽（如 `30°` / `60°` 燕尾槽底角）依幾何斜率拆成多組無遮蔽仰俯角分別拾取（例如上下兩角分別採 `14°` 與 `43°`）；
     - 面對正面方向完全受前緣實體遮蔽之 **`270°` 內凹槽角**（如 T 型槽階梯後方內角）或**薄殼內腔頂緣**，改從**貫通槽口側端斜向內視**或從開口環隙（避開中心凸台與外壁筒身）仰視拾取，確保射線全程行經開放空腔。
  8. **隱藏上游輔助曲面與避免過度放大**：執行 3D 選邊前，除關閉 3D 基準面外，亦須於特徵樹隱藏上游 `SURFACE_OFFSET` 輔助曲面，避免射線誤擊曲面邊緣造成 `DANGLING`；選取外圓周或底緣邊線時避免過度 `zoomInDeepUI`，防止邊線中點被裁切至視埠範圍外導致 `0 項已選取`。

### 5.2 工具冪等、里程碑體積／面數快驗與重算等待
- 切換草圖工具統一透過 `selectSketchRibbonToolUI(page, ...)`（冪等判斷 `bg-blue-600`，避免重複點擊意外取消啟用狀態）。
- 每個草圖確認（`confirmSketchViaUI`）與每個 3D 特徵點擊「確認套用」後，必須呼叫 `waitForCadAndSolverIdle(page, 45000)` 等待 Worker 重算與 Mesh 同步完成，並以 `getSolidHealthSnapshot(page)` 斷言 `featureErrors` 為 `{}`。
- **關鍵里程碑幾何與面數快驗（Milestone Fast-Fail）**：`featureErrors === {}` 僅保證無例外，無法揪出「繞錯軸、法向反向、布林未扣減、UP_TO_SURFACE 誤選外底面」等靜默幾何錯誤。於重大旋轉（`REVOLVE` / `GROOVE`）、`CUT_WITH_SURFACE`、`BOOLEAN`、`THICK_SOLID`、`PAD/POCKET (UP_TO_SURFACE)` 與大圓角完成後，應同步檢查體積增減方向、包圍盒跨距，以及**對照階段一無頭基準的當前總面數（`faces`）**，確保一旦出現多面或少面在當步立即停損，不帶著錯模往下游跑。
- **Stage 1 結尾曲面型別快篩（Plane / Cyl / Cone 前置攔截）**：多階段題型（Stage 1/2/3）於階段二 E2E 跑完 Stage 1 結尾里程碑時，應順帶匯出或檢驗當下 STEP 曲面分類計數（`plane / cyl / cone` 對齊 Stage 1 標準 `.stp`），提早攔截旋轉截面微傾斜造成的 `89.99999°` 錐面降級（避免帶著假通過的平面一路跑到最終 Gate 1 才發現下游圓角／倒角退化成 `B_SPLINE_SURFACE`）。

### 5.3 禁止偷簡化聲明（遇到軟體限制必停損）
- 若實作某個真實幾何特徵時，確認為 FreeWebCAD 軟體功能或幾何核心限制（例如 `PAD/POCKET` 缺 `UP_TO_FACE`、多開口 `THICK_SOLID` 在特定拓撲必敗、`LOFT` 無導引線導致自交）而無法畫出工程圖幾何：
  - **必須立即依停損規則停手並保存截圖與錯誤日誌，明確回報阻塞點與建議補強方向**；
  - **嚴禁**為了讓測試變綠而擅自將斜坡改成直角台階、將弧槽改成直槽口、將外凸改成內凹或用方塊替代斜向卡扣。

---

## 六、標準 STEP 雙重驗收閘門（階段一與階段二通用標準）

階段一無頭對齊與階段二 E2E 測試結尾，均須通過以下硬性驗收標準（階段二額外執行閘門二往返重讀）：

### 6.1 閘門一：與標準 `.step`（Ground Truth）幾何／拓撲比對
透過 `exportStepFromShapes` / `exportStepFromDoc`（階段一）或 `exportStepViaUI(page, ...)`（階段二）匯出 `.step` 並以 `inspectStepFileContent(content)` 解析，必須全數通過：
1. **合法單一實體**：`expect(stepReport.solids).toBe(1)`
2. **排序包圍盒誤差 `<= 0.5 mm`（統一排序方向）**：
   - `inspectStepFileContent` 回傳的 `bbox.sortedSpans` 採**降冪排列 `[max, mid, min]`**；若測試內使用自訂包圍盒跨距 helper（例如升冪排序），比對前必須先轉為同一排序方向再逐軸計算差值：
   - `Math.abs(stepReport.bbox.sortedSpans[0] - truth.sortedSpans[0]) <= 0.5`
   - `Math.abs(stepReport.bbox.sortedSpans[1] - truth.sortedSpans[1]) <= 0.5`
   - `Math.abs(stepReport.bbox.sortedSpans[2] - truth.sortedSpans[2]) <= 0.5`
   - 注意 STEP `CARTESIAN_POINT` 包含 `AXIS2_PLACEMENT_3D` 與孔特徵切削延伸原點等輔助座標，可能略超出實體外廓（如 `82 mm` 實體出現 `91.5 mm` 輔助跨距）；因此精準包圍盒驗證應嚴格以拓撲頂點 `bbox.sortedSpans` 判定，`cartesian3dSpans` 則設合理寬鬆包絡上限（如最大邊長 `+ 30%`）以防幾何飛點。若比較匯出 STEP 與外部 `.stp` 的 3D 包圍盒，亦須採同源無膨脹之 `BRepMesh_IncrementalMesh` 頂點計算跨距，避免 `BRepBndLib.Add` 附帶各來源檔案不同的 Face Tolerance Gap（可造成 `~0.5–0.7 mm` 系統偏差）干擾判定。
3. **體積誤差（階段一 `<= 1.5%` ／ 階段二 `<= 2%`）**（當已從標準 `.step` 取得 Ground Truth 體積 `truthVolume > 0` 時）：
   - 階段一：`Math.abs(modeledVolume - truthVolume) / truthVolume <= 0.015`
   - 階段二：`Math.abs(finalHealth.volume - truthVolume) / truthVolume <= 0.02`（注意 `getSolidHealthSnapshot().volume` 採離散三角網格四面體近似，通常比 OCCT `BRepGProp` 精確 B-Rep 體積小約 `0.2%–0.6%`；同時可透過 `finalHealth.brepVolume` 與匯出 STEP 實測進行 `<= 0.015` 精確 B-Rep 同口徑比對）
   - **內外複合倒角淨體積方向注意**：當單一 3D 倒角同時作用於外凸緣（`-ΔV`）與較長之內凹角（`+ΔV`，例如 T 型槽 8 邊 `0.5×45°`）時，淨體積變化可能為正值；該步驟健康檢查應驗證「顯著非零合理變化量」（如 `0.5 < |ΔV| < 15`），不應硬寫 `toBeLessThan`，最終仍以 Ground Truth 體積誤差門檻把關。
4. **關鍵曲面與面數檢查**：
   - `faces` 總面數與標準 `.step` 一致（或精準對齊對應複雜度），且**無 0 厚度殘留薄膜**：
     - **純解析幾何零件**：須驗證 `bsplineSurfaces === 0`；
     - **含放樣／螺旋／自由曲面／變化圓角零件**（如多截面瓶身、3D 螺旋掃掠或雙向曲面變化圓角）：須以 **`B_SPLINE_SURFACE_WITH_KNOTS`**（或經 OCCT 讀回統計 `GeomAbs_BSplineSurface`）統計數量，不可直接計數 `B_SPLINE_SURFACE` 子字串（OCCT `STEPControl_Writer` 會輸出含 `B_SPLINE_SURFACE` + `B_SPLINE_SURFACE_WITH_KNOTS` + `RATIONAL_B_SPLINE_SURFACE` 的複合實體，單面會被重複計數 2–3 次），且數量須對齊標準 `.step`（不允許退化零面積碎面）。
   - 含拔模／錐孔件必須具備對應數量的 `CONICAL_SURFACE`（不可為 `0`）
   - 含圓角／迴轉弧面件具備對應的 `TOROIDAL_SURFACE` / `CYLINDRICAL_SURFACE`；若 OCCT STEP 匯出器因數值容差將部分迴轉圓弧（如 `R1` 溝槽圓角）輸出為 `SURFACE_OF_REVOLUTION`（數學上與環面解析等價），驗收總環面數時應合併計數 `toroidalSurfaces + SURFACE_OF_REVOLUTION`

### 6.2 閘門二：STEP 匯出 ➔ 開新檔 ➔ 重讀往返閉環驗證（階段二專用）
1. 點擊頂部 `header.getByTestId('btn-new-document')` 建立空白新文件 ➔ `waitForCadAndSolverIdle` ➔ 斷言 `emptyHealth.payloadCount === 0`（確認舊模型與草圖殘留完全清空）。
2. 點擊 `header.getByRole('button', { name: '開啟', exact: true })` 開啟 `開啟檔案 (Open CAD File)` 對話框（`page.getByRole('dialog', { name: /開啟檔案/ })`，具 `aria-modal="true"` 與 `Esc` 關閉）➔ `setInputFiles(exported.filePath)` ➔ 點擊 `確認開啟 (Open)` ➔ **先等待對話框完全關閉（`toBeHidden({ timeout: 60000 })`，避免大型 B-Rep STEP 尚在「載入解析中...」時提前讀取狀態）** ➔ 再呼叫 `waitForCadAndSolverIdle(page, 60000)`。
3. 斷言重讀後 `reimportedHealth.payloadCount > 0`，且 X / Y / Z 三軸跨距（統一排序方向）與匯出前差異皆 **`<= 0.5 mm`**。
4. 轉至清晰**等角 3D 視角**並呼叫 `saveStepScreenshot(page, '<part>-step5-reimported.png')` 保存最終截圖供人工視覺覆核。

---

## 七、測試執行環境、Selector 與低 Token 自動停損規範

### 7.1 測試指令與 Windows 執行環境
- **階段一：無頭 OCCT 幾何對齊測試**（於 `FreeWebCad` 目錄下使用 `vitest.occt.config.ts` 執行）：
  ```powershell
  & "D:\AI test\FWC\FreeWebCad\node-v24.21.0-win-x64\node.exe" .\node_modules\vitest\vitest.mjs run --config vitest.occt.config.ts src/workers/__tests__/exam-<題號>-headless.occt.test.ts
  ```
  （亦對應 `npm run test:occt -- src/workers/__tests__/exam-<題號>-headless.occt.test.ts`）
  - **長時間同步 WASM 防 `birpc` 假逾時**：`vitest` 內建 `birpc` 預設單次 RPC 上限為 `60s`。若階段一單個 `it(...)` 需連續阻塞執行超過 `50s` 之同步 OCCT WASM（如長字串弧形浮雕布林），須在該 `it` 開頭執行 `await new Promise((resolve) => setTimeout(resolve, 50))` 讓前導 `onTaskUpdate` ACK 先落盤，並搭配 `vitest.occt.config.ts`（`maxWorkers: 2`、`testTimeout: 240000`）執行，避免無頭跑過卻因 IPC 超時偽失敗重跑。
- **階段二：Playwright 全 UI E2E 測試**（於 Windows 環境須使用**非沙盒模式 `BypassSandbox: true`**，以存取 `%LOCALAPPDATA%\ms-playwright` Chromium 執行檔與本地 Vite Loopback Server `127.0.0.1:3000`；透過隨附 Node 執行並搭配精簡 `--reporter=line` 可節省終端機輸出 Token 並避開 `npx.ps1` 原則限制）：
  ```powershell
  & "D:\AI test\FWC\FreeWebCad\node-v24.21.0-win-x64\node.exe" .\node_modules\@playwright\test\cli.js test e2e/<spec>.spec.ts --reporter=line
  ```
- **精簡日誌紀律（控管 Token 消耗）**：無論無頭或 E2E 常駐測試，標準輸出僅印單行結構化指標摘要（如 `{ solids, faces, volErrPct, sortedSpans }`），嚴禁在常駐測試中印出完整 `entities` / `features` JSON，避免大量輸出截斷或過度消耗 Context 額度。

### 7.2 100% 全 UI 模擬與 Selector 規範（階段二適用）
- **啟動就緒前置等待**：`page.goto('/')` 載入後，必先同時等待 `window.__test_bridge__?.viewportController` 就緒與 `await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30000 })`，方可執行唯讀量測標準 `.step` 或任何建模操作。
- **嚴禁作弊**：所有草圖進入、工具切換、2D 點擊、尺寸標註、約束套用、PropertyManager 參數填寫、確認角落、新建、匯出與開檔重讀**一律透過真實 Playwright UI 事件完成**。
- **`window.__test_bridge__` 僅限唯讀**：僅用於計算世界／草圖座標轉螢幕像素位置（`clickSketch2D` / `clickWorld3D`）及讀取 `featureErrors`、`boundingBox`、`volume`、`dof` 健檢，禁止呼叫任何修改 store 的方法。
- **下拉選單（`<select>`）與強制點擊紀律**：
  - HTML 原生 `<option>` 在未展開的 `<select>` 中 `.isVisible()` **恆為 `false`**；操作任何 `<select>`（如旋轉軸、切割曲面、目標實體、導引曲線）**一律使用 `locator('select').selectOption(...)`**，**嚴禁**對 `<option>` 呼叫 `.isVisible()` 或 `.click()`。
  - **禁止**對「必要步驟」使用 `if (await loc.isVisible())` 容錯靜默跳過；必要按鈕與選項必須直接斷言存在／可選並執行，失敗即當步報錯，不留隱性幾何瑕疵拖累下游。
- **精準選擇器**：對話框優先使用 `getByRole('dialog', { name: ... })`（`OpenFileDialog` / `ExportDialog`），按鈕與表單輸入框優先使用 `data-testid`、`aria-label` 或 `{ exact: true }`（例如 `pad-depth-input` / `pocket-depth-input` / `fillet-radius-input` / `pattern-scope-clear` / `boolean-clear-tools`），避免依賴易變動的 `placeholder` 或階層 XPath。

### 7.3 自動停損規則與低 Token 除錯順序（兩階段分工與 2 次上限）
- **階段一（幾何／核心除錯）**：若無頭 OCCT 測試未過閘門，優先核對識圖尺寸、特徵順序與 `DocumentTree` 參數；若確認為 `FreeWebCad/src/workers/` 底層幾何核心算子 Bug，在無頭測試內快速定位並清楚回報（或依指示修復），直到階段一全綠才進入階段二。
- **階段二（先對拍、再動手，嚴禁盲跑加 Log 燒額度）**：
  1. **首次失敗先查既有現場**：先讀取失敗訊息、`test-results/.../error-context.md` 與失敗截圖，不直接改腳本重跑。
  2. **單次唯讀快照＋長鏈逐步面數對拍（Zero-Retry Parity Check）**：針對 15 步以上的長鏈特徵樹，階段一應先保留各步 `{ step, faces, vol }` 精簡基準，階段二在首次執行的關鍵節點同步比對單行 `{ step, faces }`；若失敗發生在「階段一已過、但階段二報錯/體積異常」，優先比對首次面數分歧步之 `document.bodies[0].features` 唯讀參數（`plane`、`axisRef`、`isReversed`、`targetSolidFeatureId`、`targetEdges`）與階段一無頭差異，並在 **5～10 秒的無頭 Vitest** 驗證是否真因 UI 參數偏移所致；**嚴禁為了印 `console.log` 而平白重跑一整輪數分鐘的 Playwright E2E**。
  3. **2 次上限即停損**：僅在精準定位根因後修改並重跑 Playwright，**同一卡點連續嘗試修復 `2` 次仍未解決時，必須立即停損（嚴禁第 3 次盲目重試）**：
     - 清除所有臨時診斷 log / 暫存測試檔，保留乾淨可檢視的狀態與失敗截圖（`saveStepScreenshot`）、Console / `pageErrors` 與 `featureErrors`；
     - 精確回報：**（1）錯誤訊息與觸發位置、（2）已排除的 2 個假設、（3）建議點讀的 C++ 標頭檔／根因模組或切換更高階模型（`3.8 High` / `Argon`）接手診斷**；
     - 嚴禁為了硬過測試而降級幾何、竄改標準尺寸、補償殼厚或繞過 UI。
