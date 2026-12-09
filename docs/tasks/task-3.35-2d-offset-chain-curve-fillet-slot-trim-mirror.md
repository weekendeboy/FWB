# Task 3.35：2D 草圖複合曲線編輯工具鏈全面升級（等距線弧拓撲鏈、非相交圓弧圓角、`SLOT` 修剪分割與鏡射/陣列約束）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.34 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.35：2D 草圖複合曲線編輯工具鏈全面升級（解決 P1-02/U-2D-03, P1-03/U-2D-06, P1-10/N-08, P1-11, P2-02, P2-03, P2-04, P2-05, P3-01/U-2D-04, P3-02）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：2D 草圖複合輪廓等距 (`Offset`)、任意雙弧/線弧過渡圓角 (`Fillet`)、槽口 (`SLOT`) 統一圖元展開與修剪/延伸/分割、整圓分割約束遷移、鏡射 DSU 去冗餘與環狀陣列參數化約束，以及圓角/等距即時視覺預覽。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/viewport/tools/OffsetEntitiesTool.ts`
   - `FreeWebCad/src/viewport/tools/FilletChamferTool.ts`
   - `FreeWebCad/src/viewport/tools/PowerTrimTool.ts`
   - `FreeWebCad/src/viewport/tools/ExtendSplitTool.ts`
   - `FreeWebCad/src/viewport/tools/MirrorEntitiesTool.ts`
   - `FreeWebCad/src/viewport/tools/PatternEntitiesTool.ts`
   - `FreeWebCad/src/viewport/generators/slotDecomposer.ts`
   - `FreeWebCad/src/ui/LeftPanel/OffsetPropertyPanel.tsx`
   - `FreeWebCad/src/ui/LeftPanel/FilletPropertyPanel.tsx`
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`

---

#### 【核心問題與技術目標】

1. **【P1-02 (U-2D-03), P1-11, P3-02 等距圖元 (`OffsetEntitiesTool`) 線弧混合拓撲鏈、正確封口方向與即時預覽】**：
   - **現狀根因**：
     - `OffsetEntitiesTool.ts:408-410` 將選取圖元強制拆分為獨立 `lines` 與 `arcs` 陣列各自偏移，導致「線+弧」混合輪廓（如槽口、圓角矩形、U 型槽）偏移後直線與圓弧斷開、凹弧/凸弧方向相反、端點無 `COINCIDENT` / `TANGENT` 約束。
     - 第 `520–527` 與 `811–818` 行的雙向偏移圓弧封口（`capEnds === 'ARC'`）將中點硬編碼加上 `+X` 偏移，遇到垂直線段時三點共線導致封口圓弧直接消失（`P1-11`）。
     - `OffsetPropertyPanel.tsx` 修改距離/雙向/封口時未同步將預覽線傳遞至 `SketchOverlay.tsx`（`P3-02`）。
   - **修補方案**：
     - 重構 `OffsetEntitiesTool.ts`：實作統一的 **`chainAndOrderMixedCurves(entities: (SketchLineEntity | SketchArcEntity)[])`**，將相連的 `LINE` 與 `ARC` 編排在同一條有向拓撲鏈上，依據外框總有向面積（或預設右側法向）統一各曲線偏移方向（外凸圓弧 `R + d`、內凹圓弧 `R - d`）。
     - 實作相鄰曲線段求交修剪器：對 `Line-Line`、`Line-Arc`、`Arc-Arc` 之相鄰偏移段精確求交點（若相切且相連則取交點或切點過渡圓弧），重寫端點與弧角使首尾 100% 嚴密閉合，並補齊相鄰 `COINCIDENT` 與相切 `TANGENT` 約束。
     - 修正 `capEnds === 'ARC'` 封口中點計算：計算封口起終兩端點連線的中點後，沿**原始端點切線向外方向**偏移 `Math.abs(distance) * 0.5`（不再寫死 `+X`），確保任意角度線段與圓弧都能產生完美半圓封口！
     - 建立 `OffsetPropertyPanel` ⇄ `SketchOverlay` 的預覽訂閱通道（類似既有預覽架構），在修改距離、反向、雙向、封口方式時於畫布即時渲染半透明黃色預覽輪廓。

2. **【P1-03 (U-2D-06) & P3-01 (U-2D-04) 草圖圓角 (`FilletChamferTool`) 非相交雙弧/虛擬延伸圓角與即時預覽】**：
   - **現狀根因**：
     - `FilletChamferTool.ts:158-186` 要求 `LINE+ARC` 與 `ARC+ARC` 必須在現有弧段內實際接觸（`isPointOnArc`），第 `704, 725` 行再次以 `if (!isPointOnArc(T1, entity1)) continue;` 過濾切點，徹底封殺了「兩段不相交圓弧」或「需虛擬延伸才相交的線與弧」做圓角過渡的功能。
   - **修補方案**：
     - 升級 `findCurveIntersectionOrSharedEndpoint` 與 `computeCurveFillet`：
       - 若兩圓弧/線段未在現有邊界內直接相交，允許依據各自底層整圓/無限直線求虛擬延伸交點或直接進入偏移圓求心流程；
       - 在 `computeCurveFillet` 中透過偏移圓交點（$R_1 \pm r$ 與 $R_2 \pm r$，或直線平行偏移線與偏移圓求交）算出所有合法候選圓心 `cand` 與切點 $T_1, T_2$，不再被現有端點弧長 `isPointOnArc` 限制死！選取距離使用者點擊位置（或兩弧最接近區域）最近的最佳候選圓心，並將原圓弧的 `startAngle` / `endAngle` **自動延伸或修剪**至 $T_1, T_2$ 所在角度，建立 `COINCIDENT` 與 `TANGENT` 約束！
     - 在 `SketchOverlay.tsx` 與 `FilletPropertyPanel.tsx`：滑鼠懸浮第二條圖元（或角隅點）時，即時計算並於畫布繪製半透明黃色圓角弧/倒角線預覽，並在半徑過大無法生成時於游標旁與面板明確提示原因（`P3-01`）。

3. **【P1-10 (N-08), P2-04, P2-05 `SLOT` 複合曲線修剪/延伸/分割、整圓分割約束遷移與複合約束清理】**：
   - **修補方案**：
     - 針對 `SLOT` 圖元：複用 `slotDecomposer.ts` 與統一轉換層，當 `PowerTrimTool` 掃過 `SLOT`、`ExtendSplitTool`（含 `SketchOverlay.tsx:2713-2767` 工具派送入口）對 `SLOT` 點選延伸/分割、或任何直線/圓弧需要與 `SLOT` 求交時，自動將該 `SLOT` 展開為「2 條直線 + 2 段半圓弧 + 等價約束」取代原複合圖元，再執行精確切割/延伸/分割並將外部約束無損遷移至對應子段（徹底解決 `PowerTrimTool.ts:204` 直接 `return []` 與 `ExtendSplitTool` 忽略 `SLOT` 問題）。
     - 修正 `ExtendSplitTool.splitEntity` 的 `CIRCLE` 分割分支（第 `795–809` 行）：遍歷原圓上的所有非中心約束（如 `TANGENT`、`POINT_ON_CURVE`），依據與圓相接的另一目標幾何點落在 `arcA` 或 `arcB` 的角度區間內，精準遷移至對應半圓弧（`P2-04`）。
     - 強化 `PowerTrimTool.ts` 在修剪中心矩形或正多邊形某條邊時的約束遷移（`P2-05`）：當一條邊被剪斷後，移除依賴完整四邊閉合假設且會引發剩餘幾何衝突的對角線 `SYMMETRIC` / `MIDPOINT` 冗餘約束，保持求解器 `status !== 'OVER_CONSTRAINED'`。

4. **【P2-03 & P2-02 鏡射 DSU 生成樹防過定義與環狀陣列參數關聯約束】**：
   - 在 `MirrorEntitiesTool.ts:437-505`：將雙層迴圈全配對建立內部 `COINCIDENT` 改為使用**並查集（DSU）生成樹**，每個重合端點群組僅建立 $K-1$ 條重合約束，徹底消除封閉多邊形鏡射後產生之閉環冗餘過定義（`P2-03`）。
   - 在 `PatternEntitiesTool.ts:569-700`（`executeCircularPattern`）：為環狀陣列實例與旋轉中心點建立明確的參數關聯約束（如共圓弧半徑/同心或等距參考中心線＋夾角關係），使實例在後續編輯或拖曳時能維持圓周分布而不散開（`P2-02`）。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── viewport/
│   ├── SketchOverlay.tsx                                   # [EDIT] Offset/Fillet 即時黃色預覽繪製與 EXTEND/SPLIT 對 SLOT 派送補全
│   ├── tools/
│   │   ├── OffsetEntitiesTool.ts                           # [EDIT] 線+弧混合有向拓撲鏈、交點修剪閉合與正確切線方向封口弧
│   │   ├── FilletChamferTool.ts                            # [EDIT] 支援非相交圓弧/虛擬延伸求交與自動延伸/修剪圓弧角度
│   │   ├── PowerTrimTool.ts                                # [EDIT] 支援 SLOT 展開交切修剪與中心矩形/多邊形殘留複合約束清理
│   │   ├── ExtendSplitTool.ts                              # [EDIT] 支援 SLOT 延伸/分割與整圓分割約束就近角度遷移至 arcA/arcB
│   │   ├── MirrorEntitiesTool.ts                           # [EDIT] 內部重合約束改用 DSU 生成樹，防止閉環冗餘過定義
│   │   └── PatternEntitiesTool.ts                          # [EDIT] 環狀陣列補齊與中心點幾何關聯約束
│   └── __tests__/
│       └── compoundCurveToolsRemediation.test.ts           # [NEW] 測試線+弧 Offset 閉合、垂直線 ARC 封口、雙分離圓弧 Fillet、SLOT 修剪、Circle 分割、Mirror DSU
└── ui/LeftPanel/
    ├── OffsetPropertyPanel.tsx                             # [EDIT] 驅動即時 Offset 預覽顯示與清除
    └── FilletPropertyPanel.tsx                             # [EDIT] 驅動即時圓角/倒角預覽與失敗具體原因顯示
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過（含 `compoundCurveToolsRemediation.test.ts`、`offsetSlotAndIoRoundtrip.test.ts`、`filletChamfer.test.ts`、`powerTrimExtendSplit.test.ts`、`mirrorPattern.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
