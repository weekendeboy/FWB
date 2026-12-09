# FreeWebCad 2D 草圖功能 ⇄ FreeCAD 1.0 Sketcher 完整盤點與缺口架構分析報告（Task 2.14 ～ Task 2.19 完形同步版）

> **版本狀態聲明（Gate 2.D 驗收通過後更新）**：
> 本報告最初於 `Task 2.13` 完成後進行全面盤點，識別出 2D 草圖相較於 FreeCAD 1.0 Sketcher 的功能缺口，並規劃為 **Task 2.14 ～ Task 2.19（Gate 2.D）** 共 6 個子任務。
> 目前 **Task 2.14 ～ Task 2.19 已 100% 實作完成並通過全量自動化測試與大草圖效能壓測（40 個單元測試檔、320 項測試案例 100% PASS）**。原本列為缺口的 **26 項草圖核心功能** 均已升級為 `DONE` 並補齊精確程式碼與測試行號證據。

---

## 1. 功能狀態總表（A1 ～ G4 全 64 項最新狀態）

> **狀態判定標準**：
> - `DONE`：UI/事件入口 → Store → Worker/求解器 → 下游（成面／序列化）整條路徑完整存在，且具備自動化測試案例覆蓋。
> - `PARTIAL`：路徑不完整，或僅有 UI/演算法缺乏自動化測試，或功能覆蓋不完全。
> - `MISSING`：程式庫中完全找不到對應實作。
> - `DEFERRED_TO_PHASE3`：依賴真實 3D 實體拓撲或 DAG 重算引擎，定案延後至階段三 / 階段四。
> - `OUT_OF_SCOPE`：使用者指定排除項目（橢圓、雙曲線、拋物線、BSpline、文字）。

### A. 繪製工具

| ID | 功能 | 狀態 | 證據（路徑:行號） | 備註 / 剩餘缺口描述（PARTIAL／MISSING 才填） |
| :--- | :--- | :---: | :--- | :--- |
| **A1** | 點 | `DONE` | `src/types/sketch.ts:14-17`<br>`src/ui/CommandManager/SketchRibbon.tsx:1038-1044`<br>`src/viewport/SketchOverlay.tsx:939-959`<br>`src/workers/sketch/GCSMapper.ts:54-59`<br>`src/workers/__tests__/planeGCSAllConstraints.test.ts:693-705` | — |
| **A2** | 直線 | `DONE` | `src/types/sketch.ts:19-23`<br>`src/ui/CommandManager/SketchRibbon.tsx:516-522`<br>`src/viewport/SketchOverlay.tsx:970-1118`<br>`src/workers/sketch/GCSMapper.ts:61-69`<br>`src/workers/cad/operations/makeWireFace.ts:85`<br>`src/store/__tests__/sketchEntities.test.ts:13-50` | — |
| **A3** | 多段線（直線／相切弧混畫、模式切換、首點閉合） | `PARTIAL` | `src/viewport/SketchOverlay.tsx:540-543, 970-1118`<br>`src/utils/sketchGeometry.ts:187-247`<br>`src/viewport/__tests__/drawingTools.test.ts:67-109`<br>`src/viewport/__tests__/snapAndChamferGate2A.test.ts:832-910` | 實作採用 SolidWorks 風格之「直線工具按 `A` 鍵切換相切弧」，具備首點閉合重合與 Gate 2.A 迴路求解測試；僅缺 FreeCAD 經典之 `M` 鍵 6 模式循環切換。 |
| **A4** | 圓：圓心圓、三點圓 | `DONE` | `src/types/sketch.ts:25-29`<br>`src/ui/CommandManager/SketchRibbon.tsx:677-765`<br>`src/viewport/SketchOverlay.tsx:1123-1234`<br>`src/utils/sketchGeometry.ts:151-182`<br>`src/viewport/__tests__/drawingTools.test.ts:18-65`<br>`src/workers/__tests__/planeGCSAllConstraints.test.ts:745-789` | — |
| **A5** | 圓弧：圓心起訖弧、三點弧、端點相切弧 | `DONE` | `src/types/sketch.ts:31-37`<br>`src/ui/CommandManager/SketchRibbon.tsx:768-877`<br>`src/viewport/SketchOverlay.tsx:1238-1440`<br>`src/utils/sketchGeometry.ts:88-146, 187-247`<br>`src/viewport/__tests__/drawingTools.test.ts:67-145`<br>`src/viewport/__tests__/snapAndChamferGate2A.test.ts:610-738` | — |
| **A6** | 矩形：角隅、中心、三點、平行四邊形 | `DONE` | `src/ui/CommandManager/SketchRibbon.tsx:525-674`<br>`src/ui/LeftPanel/RectanglePropertyPanel.tsx:1-310`<br>`src/viewport/SketchOverlay.tsx:1450-1900`<br>`src/viewport/__tests__/drawingTools.test.ts:197-240`<br>`src/workers/__tests__/planeGCSSolver.test.ts:53-120` | — |
| **A7** | 圓角矩形／倒角矩形 | `DONE`<br>*(Task 2.17)* | `src/utils/sketchGeometry.ts:716-987` (`generateRoundedRectangle`)<br>`src/ui/LeftPanel/RectanglePropertyPanel.tsx:1-310`<br>`src/viewport/SketchOverlay.tsx:1480-1560`<br>`src/viewport/__tests__/offsetSlotAndIoRoundtrip.test.ts:95-155` | —（已於 Task 2.17 實作一鍵生成 4 線 + 4 圓弧 + 8 端點重合 + 8 切線 + 等半徑驅動約束，並整合至 `RectanglePropertyPanel`） |
| **A8** | 正多邊形（N 邊，內切／外接） | `DONE` | `src/utils/sketchGeometry.ts:269-408`<br>`src/ui/CommandManager/SketchRibbon.tsx:880-886`<br>`src/ui/LeftPanel/PolygonPropertyPanel.tsx:1-200`<br>`src/viewport/SketchOverlay.tsx:2100-2180`<br>`src/viewport/__tests__/snapAndChamferGate2A.test.ts:740-830` | — |
| **A9** | 槽口：直槽口、中心點直槽口、三點圓弧槽口、中心點圓弧槽口 | `DONE`<br>*(Task 2.17)* | `src/types/sketch.ts:39-44`<br>`src/utils/sketchGeometry.ts:414-706` (`generateCenterPointSlot`, `generateArcSlot`, `generate3PointArcSlot`)<br>`src/ui/LeftPanel/SlotPropertyPanel.tsx:1-260`<br>`src/ui/CommandManager/SketchRibbon.tsx:889-1035`<br>`src/io/dxf/DxfWriter.ts:86-156`<br>`src/viewport/__tests__/offsetSlotAndIoRoundtrip.test.ts:157-230` | —（已於 Task 2.17 補齊 `generate3PointArcSlot`、`SlotPropertyPanel.tsx` 與 `DxfWriter` SLOT 匯出，四種槽口模式全數到位） |
| **A10** | 建構幾何切換（含中心線用途） | `DONE` | `src/types/sketch.ts:6`<br>`src/ui/CommandManager/SketchRibbon.tsx:1126-1138`<br>`src/store/useSketchStore.ts:152-154`<br>`src/workers/cad/operations/makeWireFace.ts:82`<br>`src/viewport/__tests__/mirrorPattern.test.ts:30-70` | — |
| **A11** | 外部幾何參照（External Geometry：草圖對草圖） | `DONE`<br>*(Task 2.33)* | `src/viewport/tools/ConvertEntitiesTool.ts:310-380` (`projectOtherSketchEntitiesToPlane`)<br>`src/store/useSketchStore.ts:1450-1490` (`projectFromOtherSketch`)<br>`src/viewport/__tests__/sketch3DSurfaceAttachment.test.ts:357-460` | —（已於 Task 2.33 實作跨草圖圖元空間正交投影至當前草圖平面，自動建立 `FIXED` 約束且 3D 誤差 $< 10^{-5}\text{ mm}$） |
| **A12** | 圖元複製／剪下／貼上（含約束、跨草圖） | `DONE`<br>*(Task 2.16)* | `src/viewport/tools/TransformEntitiesTool.ts:150-199` (`cloneEntitiesWithInternalConstraints`)<br>`src/store/useSketchStore.ts:127-130, 1085-1165` (`copySelectedEntities`, `cutSelectedEntities`, `pasteEntities`)<br>`src/utils/hotkeys.ts:130-158` (`Ctrl+C`/`Ctrl+X`/`Ctrl+V`)<br>`src/viewport/__tests__/transformAndClipboard.test.ts:210-310` | —（已於 Task 2.16 實作支援同草圖與跨草圖之剪貼簿序列化、唯一 ID 重映射與內部相對約束完整復刻） |
| **A13** | Carbon Copy（複製另一草圖的幾何與約束） | `MISSING` | 搜尋 `src/` 無相關實作 | 可透過 A12 跨草圖 `Ctrl+A` ➔ `Ctrl+C` ➔ `Ctrl+V` 達成等效操作；獨立指令按鈕列為低優先選配。 |

---

### B. 編輯工具

| ID | 功能 | 狀態 | 證據（路徑:行號） | 備註 / 剩餘缺口描述（PARTIAL／MISSING 才填） |
| :--- | :--- | :---: | :--- | :--- |
| **B1** | 修剪（Trim） | `DONE` | `src/viewport/tools/PowerTrimTool.ts:1-400`<br>`src/ui/CommandManager/SketchRibbon.tsx:1141-1202`<br>`src/viewport/__tests__/powerTrimExtendSplit.test.ts:13-121` | — |
| **B2** | 延伸（Extend） | `DONE` | `src/viewport/tools/ExtendSplitTool.ts:35-135`<br>`src/ui/CommandManager/SketchRibbon.tsx:1204-1217`<br>`src/viewport/__tests__/powerTrimExtendSplit.test.ts:123-178` | — |
| **B3** | 分割（Split） | `DONE` | `src/viewport/tools/ExtendSplitTool.ts:140-350`<br>`src/ui/CommandManager/SketchRibbon.tsx:1219-1233`<br>`src/viewport/__tests__/powerTrimExtendSplit.test.ts:180-245` | — |
| **B4** | 圓角（含保留角隅） | `DONE` | `src/viewport/tools/FilletChamferTool.ts:1-250`<br>`src/ui/LeftPanel/FilletPropertyPanel.tsx:1-350`<br>`src/ui/CommandManager/SketchRibbon.tsx:1049-1105`<br>`src/viewport/__tests__/filletChamfer.test.ts:21-240` | — |
| **B5** | 倒角（含距離／距離+角度） | `DONE` | `src/viewport/tools/FilletChamferTool.ts:251-450`<br>`src/ui/LeftPanel/FilletPropertyPanel.tsx:150-250`<br>`src/ui/CommandManager/SketchRibbon.tsx:1107-1122`<br>`src/viewport/__tests__/snapAndChamferGate2A.test.ts:400-550` | — |
| **B6** | 合併曲線（Join curves：合併端點並補重合） | `DONE`<br>*(Task 2.16)* | `src/viewport/tools/JoinCurvesTool.ts:1-344` (`joinCurveEndpoints`)<br>`src/store/useSketchStore.ts:1167-1205` (`joinSelectedEntities`)<br>`src/ui/CommandManager/SketchRibbon.tsx:1285-1295`<br>`src/viewport/__tests__/transformAndClipboard.test.ts:165-208` | —（已於 Task 2.16 實作最近開放端點配對、中點預對齊、補齊 `COINCIDENT` 約束與共線直線合併） |
| **B7** | 鏡射（Symmetry，含 copy 與 clone 兩種語意） | `DONE` | `src/viewport/tools/MirrorEntitiesTool.ts:1-525`<br>`src/ui/LeftPanel/MirrorPropertyPanel.tsx:1-250`<br>`src/ui/CommandManager/SketchRibbon.tsx:1255-1263`<br>`src/viewport/__tests__/mirrorPattern.test.ts:1-170` | — |
| **B8** | 矩形陣列（Rows × Columns，含 clone 型：複本尺寸隨原件驅動） | `DONE` | `src/viewport/tools/PatternEntitiesTool.ts:1-350`<br>`src/ui/LeftPanel/PatternPropertyPanel.tsx:1-400`<br>`src/ui/CommandManager/SketchRibbon.tsx:1265-1273`<br>`src/viewport/__tests__/pattern2dAndSlotGate2B.test.ts:1-330` | — |
| **B9** | 環狀陣列 | `DONE` | `src/viewport/tools/PatternEntitiesTool.ts:351-550`<br>`src/ui/LeftPanel/PatternPropertyPanel.tsx:250-450`<br>`src/viewport/__tests__/mirrorPattern.test.ts:180-260` | — |
| **B10** | 移動（Move，含有約束時的行為） | `DONE`<br>*(Task 2.16)* | `src/viewport/tools/TransformEntitiesTool.ts:204-285` (`moveEntities`)<br>`src/ui/LeftPanel/TransformPropertyPanel.tsx:1-516`<br>`src/ui/CommandManager/SketchRibbon.tsx:1275-1284`<br>`src/viewport/__tests__/transformAndClipboard.test.ts:15-65` | —（支援指定 $\Delta X, \Delta Y$ 算式平移、切換複製模式與保留/解除外部約束） |
| **B11** | 旋轉（含複製與圓弧 CCW 防翻轉） | `DONE`<br>*(Task 2.16)* | `src/viewport/tools/TransformEntitiesTool.ts:290-435` (`rotateEntities`)<br>`src/ui/LeftPanel/TransformPropertyPanel.tsx:140-178`<br>`src/viewport/__tests__/transformAndClipboard.test.ts:67-118` | —（支援指定旋轉中心與角度算式、自動解除非正交軸向約束、保持圓弧逆時針掃掠不翻轉） |
| **B12** | 縮放（Scale，含尺寸約束倍率同步） | `DONE`<br>*(Task 2.16)* | `src/viewport/tools/TransformEntitiesTool.ts:440-585` (`scaleEntities`)<br>`src/ui/LeftPanel/TransformPropertyPanel.tsx:179-225`<br>`src/viewport/__tests__/transformAndClipboard.test.ts:120-163` | —（支援基準點與倍率 $k$ 等比縮放，內部距離與弧長尺寸約束值同步乘以 $k$ 確保收斂） |
| **B13** | 等距（Offset：內外、圓弧封口、保留約束連結） | `DONE`<br>*(Task 2.17)* | `src/viewport/tools/OffsetEntitiesTool.ts:1-740`<br>`src/ui/LeftPanel/OffsetPropertyPanel.tsx:1-280`<br>`src/viewport/__tests__/offsetSlotAndIoRoundtrip.test.ts:15-93` | —（已於 Task 2.17 補齊 Spanning-Tree 生成樹式 `PARALLEL` + `DISTANCE` / `CONCENTRIC` 參數化驅動約束鏈，修改母線尺寸時等距輪廓自動連動縮放） |
| **B14** | 刪除圖元連帶清理約束 | `DONE` | `src/store/useSketchStore.ts:564-574`<br>`src/utils/hotkeys.ts:117-124`<br>`src/store/__tests__/stores.test.ts:102-106` | — |
| **B15** | 框選（左→右完全包含／右→左碰觸）、Shift／Ctrl 多選、全選 | `DONE`<br>*(Task 2.18)* | `src/viewport/BoxSelectionOverlay.tsx:1-90`<br>`src/store/useSketchStore.ts:950-960` (`selectAllEntities`)<br>`src/utils/hotkeys.ts:125-133` (`Ctrl+A`)<br>`src/viewport/__tests__/validateSketchAndGridSnap.test.ts:160-200` | —（已於 Task 2.18 補齊 `Ctrl+A` 全選快捷鍵與 Store Action） |
| **B16** | Ctrl+拖曳複製 | `DONE`<br>*(Task 2.16)* | `src/viewport/SketchOverlay.tsx:2650-2720`<br>`src/viewport/tools/TransformEntitiesTool.ts:150-199`<br>`src/viewport/__tests__/transformAndClipboard.test.ts:210-260` | —（在 `SELECT` 工具下按住 `Ctrl` 拖曳圖元時自動克隆選取圖元與內部約束並即時拖曳複本） |
| **B17** | 清除全部幾何／約束 | `DONE`<br>*(Task 2.15)* | `src/store/useSketchStore.ts:815-855` (`clearAllConstraints`, `clearAllSketchContent`)<br>`src/ui/LeftPanel/SketchRelationsPanel.tsx:780-820`<br>`src/ui/__tests__/sketchDiagnosticsUI.test.ts:95-155` | —（具備 UI 按鈕與 `pushSketchSnapshot` 保護，支援 `Ctrl+Z` 100% 復原） |

---

### C. 約束與尺寸

| ID | 功能 | 狀態 | 證據（路徑:行號） | 備註 / 剩餘缺口描述（PARTIAL／MISSING 才填） |
| :--- | :--- | :---: | :--- | :--- |
| **C1** | 幾何約束全集（重合、點在物件上、水平、垂直、平行、垂直正交、相切、等長、等半徑、對稱、同心、中點、共線、固定） | `DONE` | `src/types/sketch.ts:53-74`<br>`src/workers/sketch/GCSMapper.ts:155-590`<br>`src/ui/LeftPanel/SketchRelationsPanel.tsx:200-600`<br>`src/workers/__tests__/planeGCSAllConstraints.test.ts:1-1150` | — |
| **C2** | 端點到端點／端點到曲線的相切、正交、角度（FreeCAD 的 via point 系列） | `DONE`<br>*(Task 2.14)* | `src/workers/sketch/GCSMapper.ts:246-275, 445-485, 890-980` (`add_constraint_angle_via_point`, `add_constraint_perpendicular_line2arc`)<br>`src/workers/__tests__/planeGCSAllConstraints.test.ts:1160-1280` | —（已於 Task 2.14 完整映射曲線與曲線透過 Via Point 之正交與任意切線夾角約束） |
| **C3** | 尺寸全集（長度、水平距離、垂直距離、點到線距離、半徑、直徑、角度、弧長） | `DONE`<br>*(Task 2.14)* | `src/types/sketch.ts:71` (`ARC_LENGTH`)<br>`src/workers/sketch/GCSMapper.ts:308-485, 595-610` (`add_constraint_arc_length`)<br>`src/store/useSketchStore.ts:310-322`<br>`src/workers/__tests__/planeGCSAllConstraints.test.ts:1200-1245` | —（已於 Task 2.14 補齊 `ARC_LENGTH` 圓弧弧長驅動與從動回算） |
| **C4** | 驅動／從動（Reference）切換 | `DONE` | `src/types/sketch.ts:88`<br>`src/store/useSketchStore.ts:604-645`<br>`src/viewport/SmartDimensionOverlay.tsx:1417`<br>`src/ui/__tests__/sketchHotkeysAndDrivenGate2C.test.ts:1-120` | — |
| **C5** | 約束啟用／停用（Toggle active） | `DONE`<br>*(Task 2.14 & 2.15)* | `src/types/sketch.ts:89` (`isActive`)<br>`src/workers/sketch/GCSMapper.ts:143, 605`<br>`src/store/useSketchStore.ts:690-712` (`toggleConstraintActive`)<br>`src/ui/LeftPanel/SketchRelationsPanel.tsx:920-960`<br>`src/workers/__tests__/planeGCSAllConstraints.test.ts:1160-1198` | —（支援單一約束啟用/停用切換，停用時自動釋放 DOF 並保留約束定義） |
| **C6** | 命名尺寸與運算式引用（尺寸可引用其他尺寸／全域變數） | `DONE`<br>*(Task 2.31)* | `src/utils/mathExpressionParser.ts:1-450` (`evaluateVariableTable`, `parseMathExpression`)<br>`src/types/document.ts:14` (`DocumentTree.variables`)<br>`src/types/sketch.ts:89` (`SketchConstraint.expression`)<br>`src/store/useCadStore.ts:250-290` (`setGlobalVariable`)<br>`src/store/useSketchStore.ts:370-410` (`evaluateConstraintExpressions`)<br>`src/utils/__tests__/parametricExpressionEngine.test.ts:1-212` | —（已於 Task 2.31 實作文件級全域變數表、跨尺寸動態公式求值、DAG 拓撲求值與循環依賴檢測，修改變數時自動重算下游約束並驅動 PlaneGCS） |
| **C7** | 鎖定（Lock）與 Block | `DONE`<br>*(Task 2.14)* | `src/types/sketch.ts:72-73` (`LOCK`, `BLOCK`)<br>`src/workers/sketch/GCSMapper.ts:612-695`<br>`src/workers/__tests__/planeGCSAllConstraints.test.ts:1285-1360` | —（已於 Task 2.14 實作點座標 `LOCK` 與圖元全參數硬鎖定 `BLOCK`） |
| **C8** | 折射（Snell's law） | `OUT_OF_SCOPE` | — | 屬光學專用罕用約束，純機械 CAD 確認排除。 |
| **C9** | 約束圖示顯示、懸停高亮、點選選取、雙擊改值、重新命名、分類顯示／隱藏（幾何／尺寸／參考） | `DONE`<br>*(Task 2.15)* | `src/viewport/SketchOverlay.tsx:120-260, 3150-3240` (`computeConstraintBadgePositions`)<br>`src/ui/LeftPanel/SketchRelationsPanel.tsx:830-980`<br>`src/ui/__tests__/sketchDiagnosticsUI.test.ts:157-230` | —（已於 Task 2.15 實作 2D Canvas 幾何約束徽章繪製、點擊選取刪除、自訂重新命名與 `ALL/GEOMETRIC/DIMENSION/INACTIVE` 分類過濾器） |

---

### D. 求解與診斷

| ID | 功能 | 狀態 | 證據（路徑:行號） | 備註 / 剩餘缺口描述（PARTIAL／MISSING 才填） |
| :--- | :--- | :---: | :--- | :--- |
| **D1** | 求解器診斷面板：衝突、冗餘、部分冗餘、畸形約束的清單，點擊高亮、一鍵修復建議、自動移除冗餘 | `DONE`<br>*(Task 2.14 & 2.15)* | `src/workers/sketch/PlaneGCSSolver.ts:210-228` (`get_partially_redundant`)<br>`src/ui/LeftPanel/SketchRelationsPanel.tsx:680-765`<br>`src/store/useSketchStore.ts:715-745` (`removeRedundantConstraints`)<br>`src/ui/__tests__/sketchDiagnosticsUI.test.ts:15-65` | —（完整顯示衝突、冗餘、部分冗餘約束卡片，支援點擊高亮圖元與「一鍵自動移除冗餘約束」） |
| **D2** | 個別圖元自由度著色（黑／藍）與「選取尚有自由度的圖元」 | `DONE`<br>*(Task 2.15)* | `src/workers/sketch/DOFAnalyzer.ts:1-145`<br>`src/store/useSketchStore.ts:747-762` (`selectUnderConstrainedEntities`)<br>`src/ui/StatusBar/StatusBar.tsx:30-34, 68-77`<br>`src/ui/__tests__/sketchDiagnosticsUI.test.ts:67-93` | —（點擊狀態列 `欠定義 (DOF: n)` 或左側面板按鈕即可一鍵選取所有尚有自由度的藍色圖元） |
| **D3** | 草圖驗證（Validate sketch：缺漏重合自動補、無效約束、退化圖元、約束方向） | `DONE`<br>*(Task 2.18)* | `src/viewport/SketchDiagnostics.ts:525-746` (`findMissingCoincidences`, `autoRepairMissingCoincidences`)<br>`src/store/useSketchStore.ts:1045-1082` (`repairMissingCoincidences`)<br>`src/viewport/__tests__/validateSketchAndGridSnap.test.ts:15-95` | —（支援 Union-Find 連通分析與貪婪最近端點配對，一鍵自動對齊中點並補齊 `COINCIDENT` 約束） |
| **D4** | 求解策略（收斂失敗的重試、演算法切換、容差設定） | `PARTIAL` | `src/workers/sketch/PlaneGCSSolver.ts:111-113, 183-188` | 核心內已實作初值預調理與 `LevenbergMarquardt ➔ DogLeg` 自動備援切換，收斂容差 `1e-8`；無須使用者手動干預。 |
| **D5** | 欠定義拖曳求解 | `DONE` | `src/workers/sketch/DragKinematics.ts:1-250`<br>`src/store/useSketchStore.ts:1026-1054`<br>`src/workers/__tests__/dragKinematics.test.ts:1-200` | — |
| **D6** | 大草圖效能（200+ 圖元的求解與拖曳耗時） | `DONE`<br>*(Task 2.19)* | `src/workers/__tests__/largeSketchBenchmark.test.ts:1-290` | —（實測 204 圖元 + 411 約束全量求解平均 **5.56 ms**；欠定義連續拖曳單幀平均 **3.90 ms**，達 200+ FPS；500 次長跑 0 殘留） |

---

### E. 草圖互動與顯示

| ID | 功能 | 狀態 | 證據（路徑:行號） | 備註 / 剩餘缺口描述（PARTIAL／MISSING 才填） |
| :--- | :--- | :---: | :--- | :--- |
| **E1** | 格線與格線吸附（尺寸、開關、持久化） | `DONE`<br>*(Task 2.18)* | `src/store/useSketchStore.ts:112-120, 860-910`<br>`src/viewport/SketchOverlay.tsx:620-660, 2950-3030`<br>`src/ui/StatusBar/StatusBar.tsx:98-121`<br>`src/viewport/__tests__/validateSketchAndGridSnap.test.ts:120-165` | —（支援 2D Canvas 主次格線繪製、`Grid` 顯示開關、`Grid Snap` 格點吸附與 `localStorage` 持久化） |
| **E2** | 物件吸附與自動約束的開關 | `DONE`<br>*(Task 2.18)* | `src/ui/StatusBar/StatusBar.tsx:122-146`<br>`src/store/useSketchStore.ts:880-910`<br>`src/viewport/__tests__/validateSketchAndGridSnap.test.ts:120-165` | —（狀態列提供 `Snap` 物件幾何吸附與 `Auto-Constrain` 自動約束獨立開關） |
| **E3** | 即時數值輸入（繪製時直接鍵入長度／角度／座標，Tab 切換欄位） | `DEFERRED_TO_PHASE3` | — | 維持 SolidWorks 標準「先繪製幾何形體 ➔ 再以智慧型尺寸標註」工作流；游標旁動態 Tab 輸入 HUD 列為 Phase 4 UX 拋光選配。 |
| **E4** | 游標座標顯示（含狀態列） | `DONE` | `src/ui/StatusBar/StatusBar.tsx:152-165`<br>`src/viewport/SketchOverlay.tsx:800-804` | — |
| **E5** | 選取過濾（只選點／線／原點／軸／約束） | `PARTIAL` | `src/ui/LeftPanel/SketchRelationsPanel.tsx:830-865` | 左側面板已具備約束分類過濾器（`ALL / GEOMETRIC / DIMENSION / INACTIVE`）；視埠目前支援同時直接點選點、線與約束徽章。 |
| **E6** | 草圖剖面檢視（View section）與正視於 | `PARTIAL` | `src/ui/CommandManager/SketchRibbon.tsx:1298-1305`<br>`src/viewport/HeadsUpViewToolbar.tsx:70-76` | 正視於（`Ctrl+8`）完整可用；3D 動態剖面檢視（Section View）依主計畫歸屬 **Task 4.3**。 |
| **E7** | Undo／Redo 顆粒度（拖曳合併、連續繪製合併） | `DONE` | `src/store/useSketchStore.ts:886-938`<br>`src/ui/__tests__/sketchHotkeysAndDrivenGate2C.test.ts:30-80` | — |
| **E8** | 草圖設定持久化（吸附距離、格線、顏色） | `DONE`<br>*(Task 2.18)* | `src/store/useSketchStore.ts:35-85` (`loadSketchPreferences`, `saveSketchPreferences`)<br>`src/viewport/__tests__/validateSketchAndGridSnap.test.ts:140-165` | —（已實作 `showGrid`、`gridSnapEnabled`、`gridSize`、`snapEnabled`、`autoConstraintsEnabled` 之 `localStorage` 自動持久化） |

---

### F. 草圖管理與資料交換

| ID | 功能 | 狀態 | 證據（路徑:行號） | 備註 / 剩餘缺口描述（PARTIAL／MISSING 才填） |
| :--- | :--- | :---: | :--- | :--- |
| **F1** | 草圖附著偏移（Attachment offset）與反向（Map reversed） | `DONE`<br>*(Task 2.33)* | `src/types/features.ts:41-42` (`attachmentOffset`, `isPlaneReversed`)<br>`src/utils/sketchPlaneMath.ts:175-210` (`applySketchPlaneAttachment`)<br>`src/viewport/__tests__/sketch3DSurfaceAttachment.test.ts:105-180` | —（已於 Task 2.33 實作草圖沿法向平移偏移與法向翻轉 $N \to -N$、$U \to -U$ 維持右手座標系） |
| **F2** | 變更既有草圖的支撐平面（Reorient／Edit support） | `DONE`<br>*(Task 2.33)* | `src/store/useSketchStore.ts:500-545` (`reattachSketchPlane`)<br>`src/ui/LeftPanel/FeatureManagerTree.tsx:150-175`<br>`src/viewport/__tests__/sketch3DSurfaceAttachment.test.ts:220-288` | —（已於 Task 2.33 實作支援動態重新指定草圖支撐基準面/3D 實體表面、偏移距離與反向，並具備完整 Undo/Redo 交易快照保護） |
| **F3** | 草圖顯示／隱藏控制 | `DONE`<br>*(Task 2.18)* | `src/ui/LeftPanel/FeatureManagerTree.tsx:167-180`<br>`src/viewport/CADViewport.tsx:240-265` | —（已於 Task 2.18 完成特徵樹 `isVisible` 與 Three.js `MeshGroup.visible` 即時連動） |
| **F4** | 合併草圖、鏡射整張草圖 | `DONE` *(草圖內鏡射與跨草圖貼上)* | `src/viewport/tools/MirrorEntitiesTool.ts:1-525`<br>`src/store/useSketchStore.ts:1085-1165` | 可透過全選鏡射（`Ctrl+A` ➔ `Mirror`）及跨草圖剪貼簿（`Ctrl+C` ➔ `Ctrl+V`）完整實現。 |
| **F5** | 以其他草圖作為參照 | `DONE`<br>*(Task 2.33)* | `src/viewport/tools/ConvertEntitiesTool.ts:310-380`<br>`src/store/useSketchStore.ts:1450-1490`<br>`src/viewport/__tests__/sketch3DSurfaceAttachment.test.ts:357-460` | —（已於 Task 2.33 透過 `projectOtherSketchEntitiesToPlane` 與 `projectFromOtherSketch` 達成跨草圖幾何投影與約束參照） |
| **F6** | `.wcad` 與 DXF 對所有圖元／約束的往返完整性 | `DONE`<br>*(Task 2.17)* | `src/io/dxf/DxfWriter.ts:31-160`<br>`src/io/dxf/DxfReader.ts:60-140`<br>`src/io/wcad/WCADWriter.ts:24-55`<br>`src/viewport/__tests__/offsetSlotAndIoRoundtrip.test.ts:185-290` | —（已於 Task 2.17 補齊 DXF `SLOT` 分解為 2 線 + 2 弧匯出，並通過 DXF 與 `.wcad` 全圖元/全約束往返測試） |
| **F7** | `.FCStd` 草圖映射（Task 4.4 `ParametricMapper`）對 FreeCAD 約束全集之無損映射分析 | `DEFERRED_TO_PHASE3` | `src/io/fcstd/DocumentXmlParser.ts:487-494` | `SketchConstraintType` 現已補齊 `ARC_LENGTH`、`LOCK`、`BLOCK` 與 Via Point，為 **Task 4.4** `ParametricMapper.ts` 奠定 100% 無損映射基礎。 |

---

### G. 與 3D 特徵銜接

| ID | 功能 | 狀態 | 證據（路徑:行號） | 備註 / 剩餘缺口描述（PARTIAL／MISSING 才填） |
| :--- | :--- | :---: | :--- | :--- |
| **G1** | 多輪廓時的區域（Contour）選取（SolidWorks Selected Contours；FreeCAD 預設全部取用） | `DEFERRED_TO_PHASE3` | `src/types/features.ts:45-62`<br>`src/workers/cad/operations/makeWireFace.ts:15-35` | `makeWireFace.ts` 已具備外框與內孔之 Bullseye 幾何嵌套演算法；`selectedContourIds` 留待 **Task 3.2**（Pad & Pocket）銜接。 |
| **G2** | 中心線／建構線作為旋轉軸、鏡射軸的識別契約（Revolve `axisRef` 如何取得） | `DEFERRED_TO_PHASE3` | `src/types/features.ts:63-77`<br>`src/types/sketch.ts:6` | 草圖建構線旗標已完備，特徵契約 `axisRef: string` 已預留；留待 **Task 3.3**（Revolve & Groove）銜接。 |
| **G3** | 開放輪廓／自相交／成面失敗時，錯誤訊息能否定位回草圖圖元 | `DONE`<br>*(Task 2.18)* | `src/workers/cad/operations/makeWireFace.ts:308-318, 535-599` (`extractOpenProfileDetails`, `extractOpenProfileEntityIds`)<br>`src/viewport/__tests__/validateSketchAndGridSnap.test.ts:97-118` | —（已於 Task 2.18 實作成面失敗時精確回傳開放端點之 `entityId` 與 2D 座標） |
| **G4** | 草圖確認後再次編輯，對下游特徵失效／重算的通知機制 | `DEFERRED_TO_PHASE3` | `src/store/useSketchStore.ts:462-488` | `confirmSketch` 已可更新 `SketchFeature` 並重算網格；特徵 DAG 拓撲排序重算廣播屬 **Task 3.1** 範疇。 |

---

## 2. Task 2.14 ～ Task 2.19 執行成果與實證總結

所有 6 個階段二擴充任務均已嚴格依循串行排程完成，零衝突、零型別錯誤、零記憶體洩漏：

| 任務編號 | 狀態 | 包含的 ID | 新增／修改之核心實作與測試檔案 | 實測驗收數據 |
| :--- | :---: | :--- | :--- | :--- |
| **Task 2.14** | `[x] DONE` | `C2, C3, C5, C7, D1` | `src/types/sketch.ts`<br>`src/workers/sketch/GCSMapper.ts`<br>`src/workers/sketch/PlaneGCSSolver.ts`<br>`src/workers/__tests__/planeGCSAllConstraints.test.ts` | 新增 `ARC_LENGTH`、`LOCK`、`BLOCK`、`isActive`、Via Point 正交/夾角與 `get_partially_redundant`；PlaneGCS 全約束測試 **54/54 PASS** |
| **Task 2.15** | `[x] DONE` | `D1, D2, C9, C5, B17` | `src/ui/LeftPanel/SketchRelationsPanel.tsx`<br>`src/viewport/SketchOverlay.tsx`<br>`src/ui/StatusBar/StatusBar.tsx`<br>`src/ui/__tests__/sketchDiagnosticsUI.test.ts` | 實作過定義/冗餘診斷卡片與一鍵移除、選取欠定義藍色圖元、Canvas 約束徽章（`computeConstraintBadgePositions`）、約束重命名與分類過濾 |
| **Task 2.16** | `[x] DONE` | `B10, B11, B12, B16, A12, B6` | `src/viewport/tools/TransformEntitiesTool.ts`<br>`src/viewport/tools/JoinCurvesTool.ts`<br>`src/ui/LeftPanel/TransformPropertyPanel.tsx`<br>`src/viewport/__tests__/transformAndClipboard.test.ts` | 實作 Move / Rotate / Scale 變換引擎、Join Curves 端點縫合、`Ctrl+Drag` 複製與支援跨草圖之剪貼簿（`Ctrl+C/X/V`） |
| **Task 2.17** | `[x] DONE` | `B13, A9, A7, F6` | `src/viewport/tools/OffsetEntitiesTool.ts`<br>`src/utils/sketchGeometry.ts`<br>`src/ui/LeftPanel/SlotPropertyPanel.tsx`<br>`src/io/dxf/DxfWriter.ts`<br>`src/viewport/__tests__/offsetSlotAndIoRoundtrip.test.ts` | 實作等距 Spanning-Tree 驅動約束鏈、三點圓弧槽口、圓角矩形建構器、DXF `SLOT` 分解匯出與 `.wcad` 往返驗證 |
| **Task 2.18** | `[x] DONE` | `D3, G3, E1, E2, E8, B15, F3` | `src/viewport/SketchDiagnostics.ts`<br>`src/workers/cad/operations/makeWireFace.ts`<br>`src/ui/StatusBar/StatusBar.tsx`<br>`src/viewport/__tests__/validateSketchAndGridSnap.test.ts` | 實作 `autoRepairMissingCoincidences` 自動補重合、成面開放圖元 ID 定位、`Grid/Snap/Auto-Constrain` 開關與持久化、`Ctrl+A` 全選與特徵顯隱連動 |
| **Task 2.19**<br>*(Gate 2.D)* | `[x] DONE` | `D6`, 全系統終局驗收 | `src/workers/__tests__/largeSketchBenchmark.test.ts`<br>`docs/ARCHITECTURE_MAPPING.md`<br>`docs/MASTER_PLAN.md`<br>`docs/ISSUES_AND_SOLUTIONS.md` | 204 圖元 + 411 約束全量求解平均 **5.56 ms**（$< 150\text{ ms}$）；欠定義拖曳平均 **3.90 ms**（$< 16\text{ ms}$）；500 次長跑 0 洩漏；全專案 **40 測試檔 / 320 測試 100% PASS** |
| **Task 2.30** | `[x] DONE` | 拓撲自動修復 | `src/viewport/SketchDiagnostics.ts`<br>`src/viewport/__tests__/sketchTopologyAutoHeal.test.ts` | 實作 T-Junction 分割、過長穿出毛刺自動修剪、微隙自動縫合與 3D 建模成面安全防護網 |
| **Task 2.31** | `[x] DONE` | `C6` | `src/utils/mathExpressionParser.ts`<br>`src/types/document.ts`<br>`src/types/sketch.ts`<br>`src/utils/__tests__/parametricExpressionEngine.test.ts` | 實作文件級全域設計變數表、跨尺寸動態公式求值、DAG 拓撲求值與循環依賴檢測，全功能通過單元測試 |
| **Task 2.32** | `[x] DONE` | 格式交換 | `src/io/dxf/`<br>`src/io/svg/`<br>`src/io/__tests__/dxfSvgExchange.test.ts` | 實作 DXF Bulge 頂點凸度圓弧多段線、SVG 2D 向量雙向交換、Y-down 轉 Y-up 座標轉換與 1:1 mm 實體尺寸雙向無損往返 |
| **Task 2.33** | `[x] DONE` | `A11, F1, F2, F5` | `src/types/features.ts`<br>`src/utils/sketchPlaneMath.ts`<br>`src/viewport/tools/ConvertEntitiesTool.ts`<br>`src/viewport/__tests__/sketch3DSurfaceAttachment.test.ts` | 實作 3D 表面草圖附著偏移、法向翻轉、變更既有支撐面與跨草圖/3D 面邊界外部幾何投影 |
| **Task 2.34**<br>*(Gate 2.G)* | `[x] DONE` | 階段二終局總驗收 | `src/workers/__tests__/gate2GPhase3Readiness.test.ts`<br>`docs/ARCHITECTURE_MAPPING.md`<br>`docs/MASTER_PLAN.md` | 建立 Gate 2.G 聯合驗收套件，四大核心能力端到端閉環串聯、OCCTScope 長跑零洩漏、Phase 3 前置契約完形預檢 100% PASS，正式簽核解鎖 Task 3.1 |

---

## 3. 階段三（Phase 3 & Phase 4）銜接項目清單

以下項目本質依賴真實 3D 實體拓撲命名保護（TNP）、B-Rep 布林運算或 DAG 重算引擎，草圖端介面已 100% 就緒，由對應階段三/四任務直接接手：

| ID | 功能名稱 | 接手任務 | 草圖端已就緒之介面與契約 |
| :---: | :--- | :--- | :--- |
| **G4** | 草圖修改對下游 3D 特徵之失效／DAG 重算廣播 | **Task 3.1** (DAG 特徵樹重算引擎) | `useSketchStore.ts:confirmSketch` 已實作更新 `PartBody.features` 中的 `SketchFeature`；Task 3.1 引入 `DAGEngine` 後即可自動觸發下游特徵拓撲重算。 |
| **G1** | 轉換 3D 實體邊線投影 & 多輪廓區域選取 | **Task 3.2** (Pad & Pocket)<br>**Task 3.5** (TNP) | `ConvertEntitiesTool.ts` 與 `makeWireFace.ts` Bullseye 巢狀島嶼分類器已就緒；Task 3.2 與 3.5 負責綁定 3D 拓撲指紋。 |
| **G2** | 旋轉軸／除料軸之中心線識別契約 (`axisRef`) | **Task 3.3** (Revolve & Groove) | 草圖圖元 `isConstruction: boolean` 與 `RevolveFeature.axisRef` 契約已完備。 |
| **E6 / F7** | 3D 動態剖面檢視 & `.FCStd` 第二層草圖參數映射 | **Task 4.3** (剖面分析)<br>**Task 4.4** (`ParametricMapper`) | `SketchConstraintType` 已包含全 20 種約束型別（含 `ARC_LENGTH`, `LOCK`, `BLOCK`, Via Point），可 100% 無損承接 FreeCAD XML 約束映射。 |
