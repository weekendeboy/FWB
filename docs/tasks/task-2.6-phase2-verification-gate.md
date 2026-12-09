/goal 執行 Phase 2 與 Task 1.6 聯合品質驗證閘門：驗證 OCCTScope 修復後 tesselate 30,000 次與 makeWireFace 5,000 次長跑零洩漏、真實 .FCStd Placement 與多 .brp 過濾驗證、PlaneGCS 17 種約束全覆蓋與 1,000 次求解壓測、以及草圖到 CAD Worker 嵌套成面端到端驗證，作為進入 Task 3.1 (Phase 3) 之前的最終放行閘門

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 1.6, Task 2.5 | 程式碼根目錄：FreeWebCad/ -->



\---



\#### 【第一步：讀取邊界與修改管制】

\* \*\*零 C++ 讀取鐵律\*\*：本任務為實測驗證閘門，\*\*嚴禁開啟或搜尋\*\* `FreeCAD-main` / `refs` 參考目錄下的任何檔案。

\* \*\*必讀文件\*\*：先讀取 `GEMINI.md`、`docs/ARCHITECTURE\_MAPPING.md` 與 `docs/MASTER\_PLAN.md`。

\* \*\*條件式修改邊界\*\*：預設僅允許新增/強化測試檔與更新 `docs/`；僅當實測抓出真實缺陷時，允許在下方對應條款授權的單一產品檔案內做最小化精準修補，並附上「修補前 / 修補後」實測數據對照。



\---



\#### 【驗證規格與硬性通過標準 (G1 ～ G5)】



\##### G1. Task 1.6 V1 結案：真實 OCCT WASM 長跑「零線性洩漏」硬斷言

1\. \[EDIT] `FreeWebCad/src/workers/\_\_tests\_\_/leak.tesselate.occt.test.ts`（各案例使用獨立 `loadFreshOCCT()`\[cite: 4]）：

&#x20;  \* 對 10mm 立方體與圓柱各連續呼叫 `tesselateShape` \*\*30,000 次\*\*，記錄第 1 / 1,000 / 5,000 / 10,000 / 30,000 次的 `HEAPU8.length`。

&#x20;  \* \*\*升級硬性斷言\*\*：在 Task 2.5 修復 `OCCTScope.isDeleted()` 後，記憶體池於暖機穩定後不得再線性膨脹——\*\*第 10,000 次與第 30,000 次的 `HEAPU8.length` 差值必須嚴格等於 `0`\*\*（徹底消除先前 64 MB 飆升至 229.44 MB 的洩漏；若首輪內部網格快取需 `BRepTools.Clean` 配合，以實測數據判定並在報告說明）。

2\. \[NEW] `FreeWebCad/src/workers/\_\_tests\_\_/leak.makeWireFace.occt.test.ts`（獨立 `loadFreshOCCT()`）：

&#x20;  \* 以「100×100 外框矩形（4 條 `LINE`）+ 2 個 $\\Phi 15$ 圓孔 + 1 個直槽口 + 2 條建構線」連續執行 `makeWireFaces` + `scope.dispose()`（及返回 Face 的釋放）\*\*5,000 次\*\*。

&#x20;  \* \*\*硬性斷言\*\*：第 1,000 次與第 5,000 次的 `HEAPU8.length` 差值必須嚴格等於 `0`。

3\. `loadBrepStream` 1,000 次覆寫洩漏測試：

&#x20;  \* 若 `FreeWebCad/src/io/\_\_tests\_\_/fixtures/placed-body.FCStd` 存在，直接以 `FCStdArchive.extract` 取出其中真實的 `.brp` `Uint8Array`，在同一 `ShapeRegistry` / `cadWorker` 邏輯下以同一 `featureId` 連續覆寫載入 \*\*1,000 次\*\*，驗證第 200 次至第 1,000 次 `HEAPU8.length` 零成長（若無 `.FCStd` 則嘗試從現有 STEP 測試建立或如實標記 `UNVERIFIED`）\[cite: 4]。

&#x20;  \* \*條件式修補授權\*：若 G1 任一測試仍有殘留成長，允許精準修補 `OCCTScope.ts`、`tesselate.ts`、`makeWireFace.ts` 或 `ShapeRegistry.ts`。



\##### G2. Task 1.6 V2 結案：真實 `.FCStd` 姿態轉換與內部子特徵 `.brp` 去重驗證

1\. 檢查 `FreeWebCad/src/io/\_\_tests\_\_/fixtures/placed-body.FCStd` 與 `placed-body.expected.json` 是否存在\[cite: 4]：

&#x20;  \* \*\*若存在\*\*：於 `fcstdPlacement.occt.test.ts` 執行完整匯入鏈路（`FCStdArchive.extract` → `DocumentXmlParser` → `brepReader` / `tesselateShape` → `transformFreeCADToYUpPayload`），驗證轉換後 AABB 包圍盒與 `expected.json` 經 $C: (x, y, z) \\to (x, z, -y)$ 轉換後之理論包圍盒在 \*\*容差 `1e-2` mm 內完全吻合\*\*\[cite: 4]。

&#x20;  \* \*\*重疊雙影檢查（關鍵）\*\*：檢查 `placed-body.FCStd` 解壓出的 `pkg.brepFiles` 若同時包含頂層 `PartDesign::Body` 之 `.brp` 與其內部子特徵（如 `Box` / `Pad`）之 `.brp` 時，現有 `OpenFileDialog.tsx` 載入選擇邏輯是否會把未套用 Body Placement 的內部子特徵一併載入而產生局部原點殘影！

&#x20;  \* \*條件式修補授權\*：若發現內部子特徵被重複載入為獨立 Mesh，或發現 Placement 漏套用 / 重複套用，允許抽取共用挑選函式並精準修補 `DocumentXmlParser.ts` 與 `OpenFileDialog.tsx`，補上單元與 OCCT 整合測試。

&#x20;  \* \*\*若檔案仍不存在\*\*：維持 `UNVERIFIED` 標記，嚴禁偽造通過\[cite: 4]。



\##### G3. PlaneGCS 17 種約束全覆蓋真實 WASM 驗證與 1,000 次求解壓測

1\. \[NEW] `FreeWebCad/src/workers/\_\_tests\_\_/planeGCSAllConstraints.test.ts`（必須呼叫真實 `@salusoft89/planegcs` WASM，嚴禁 Mock）：

&#x20;  \* 逐一建立獨立測試案例，完整覆蓋先前尚無單獨測試的 10 種約束及組合：

&#x20;    1. `PARALLEL`（兩斜線求解後方向外積 $< 10^{-6}$）

&#x20;    2. `PERPENDICULAR`（兩線內積 $< 10^{-6}$）

&#x20;    3. `TANGENT` 全 5 種組合：線-圓、線-弧、圓-圓、圓-弧、弧-弧（驗證圓心至切線距離或圓心距與半徑和/差誤差 $< 10^{-5}$）

&#x20;    4. `EQUAL\_LENGTH`（兩線段長相等）

&#x20;    5. `EQUAL\_RADIUS`（圓與圓弧半徑相等）

&#x20;    6. `ANGLE`（兩直線指定 $45^\\circ$ / $120^\\circ$ 夾角收斂）

&#x20;    7. `POINT\_ON\_CURVE`（點在直線上、點在圓上、點在圓弧上）

&#x20;    8. `MIDPOINT`（點精確落在斜線段中點）

&#x20;    9. `SYMMETRIC`（兩點對稱於直線、兩點對稱於中心點）

&#x20;    10. 綜合工程草圖案例：帶直槽口與相切圓弧之支架輪廓完全定義（`status === 'FULLY\_CONSTRAINED'` 且 `dof === 0`）+ 刻意加入衝突尺寸驗證回傳 `OVER\_CONSTRAINED` 與非空 `conflictingConstraints`\[cite: 13]。

2\. \*\*壓力與無殘留測試\*\*：

&#x20;  \* 在同一 `PlaneGCSSolver` 實例連續執行 500 次 `solveSketch` + 500 次 `dragSolve`（共 1,000 次），驗證：（a）`dragSolve` 結束後再次以原約束呼叫 `solveSketch` 時，絕無 `tag = -1` 暫存約束殘留；（b）1,000 次總耗時合理且無 WASM 例外或記憶體崩潰\[cite: 22]。

&#x20;  \* \*條件式修補授權\*：若任一約束映射方向、角度弧度轉換或清理邏輯有誤，允許修補 `GCSMapper.ts` / `PlaneGCSSolver.ts` / `DragKinematics.ts`。



\##### G4. Phase 2 → Phase 3 端到端幾何橋接驗證（Bullseye 多層嵌套與傾斜平面成面）

1\. \[EDIT] `FreeWebCad/src/workers/\_\_tests\_\_/makeWireFace.occt.test.ts`：

&#x20;  \* \*\*三層同心島嶼（Bullseye Depth 0 / 1 / 2）測試\*\*：外框 100×100 正方形（depth 0）內含 $\\Phi 60$ 圓孔（depth 1），圓孔內部再含 20×20 正方形實心島嶼（depth 2）。驗證 `makeWireFaces` 回傳 \*\*2 個有效 `TopoDS\_Face`\*\*（皆通過 `BRepCheck\_Analyzer`），且以 `BRepGProp.SurfaceProperties`（若符號存在）或三角化面積總和驗證總面積精確等於 $(100^2 - \\pi \\cdot 30^2) + 20^2 \\approx 7572.57\\text{ mm}^2$（容差 $< 5\\text{ mm}^2$，視圓離散精度）。

&#x20;  \* \*\*任意傾斜平面（非世界軸對齊平面）成面測試\*\*：給定法向為 $\\frac{1}{\\sqrt{3}}(1, 1, 1)$、原點為 $(25, -10, 40)$ 之 `SketchPlaneDefinition`，將 40×30 草圖成面並執行 `tesselateShape`，驗證所有網格頂點到該平面的有號距離 $< 10^{-4}\\text{ mm}$，且三角面外法向與平面 `normal` 一致。

&#x20;  \* \*\*CAD Worker `tessellateSketchProfile` 往返測試\*\*：驗證草圖確認產生之 `SketchFeature` 資料結構可直接傳入 Worker 成面管線產出非空 `TransferableMeshPayload`。



\##### G5. 文件與閘門簽核更新

\* \[EDIT] `docs/MASTER\_PLAN.md`：

&#x20; \* 在任務總表 Task 2.5 與 Task 3.1 之間新增 \*\*Task 2.6\*\* 一列（指定模型 `3.8 High`，前置依賴 `Task 1.6, Task 2.5`，路徑 `docs/tasks/task-2.6-phase2-verification-gate.md`）。

&#x20; \* 若 G1～G4 全數 `PASS`（無 `FAIL`、無 `UNVERIFIED`），同時將 \*\*Task 1.6\*\* 與 \*\*Task 2.6\*\* 勾選為 \*\*`\[x]`\*\*，並將下方閘門備註更新為「Phase 1 \& Phase 2 品質驗證閘門全數通過，核准進入 Phase 3（Task 3.1）」；若僅缺 `placed-body.FCStd` 人工測資導致 G2 為 `UNVERIFIED`，則說明原因並維持對應項 `\[ ]`\[cite: 4]。



\---



\#### 【強制自我檢查閘門與回報規範】

1\. 依序實跑並貼出終端機真實統計結果：

&#x20;  ```powershell

&#x20;  cd FreeWebCad

&#x20;  npx.cmd tsc --noEmit

&#x20;  npx.cmd vitest run

&#x20;  npm.cmd run test:occt

&#x20;  npx.cmd vite build

&#x20;  ```

2\. 輸出完整完工報告：

&#x20;  \* G1 ～ G5 狀態總表（`PASS` / `FAIL` / `UNVERIFIED`）。

&#x20;  \* G1 修補前（Task 1.6 報告數據：Box 229.44 MB / Cylinder 132.75 MB）vs 修補後（30,000 次各截點 `HEAPU8.length`）對照表。

&#x20;  \* G2 真實 `.FCStd` 包圍盒實測值 vs 理論預期值對照表（若測資已提供）。

&#x20;  \* G3 17 種約束全覆蓋測試結果表與 1,000 次壓測耗時。

&#x20;  \* G4 三層嵌套面積與傾斜平面法向誤差實測值。

3\. \*\*止損機制\*\*：同一個 WASM 綁定或幾何拓撲錯誤連續修復 2 次未解，立即停手回報錯誤訊息、觸發位置與已排除假設\[cite: 22]。

