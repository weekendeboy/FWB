# Task 3.57：實體分割與布林碎片化（Split Body / Slice Apart / Boolean Fragments）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.56 (Gate 3.H) | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

````markdown
/goal 執行 Task 3.57：實體分割與布林碎片化（Split Body / Slice Apart / Boolean Fragments）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：補齊 SolidWorks「分割 (Split)」與 FreeCAD `Part::SliceApart` / `Part::BooleanFragments` 同級之**參數化多本體切分特徵 (`SPLIT_BODY`)**，允許以一或多個基準面、草圖曲線或自由曲面將單一／多個實體切分為多個獨立 `TopoDS_Solid`（支援選擇保留本體、獨立本體切片分離 `SLICE_APART` 與交集拓撲碎片化拆解 `BOOLEAN_FRAGMENTS`），並完整支援 TNP、多本體渲染選取、STEP 匯出與 DAG 重算。
   - **精準讀檔邊界（GEMINI.md 鐵律一）**：所有關鍵 OCCT WASM 類別（`BRepAlgoAPI_Splitter_1`、`BRepAlgoAPI_BuilderAlgo_1`、`BRepLib.ExtendFace`、`BRepLib.OrientClosedSolid`）已於 `opencascade.wasm` 確認存在。僅若需要核對 `BRepAlgoAPI_BuilderAlgo` 進階參數（如 `SetNonDestructive` / `SetGlue`）且 `FreeWebCad/public/occ/opencascade.wasm.js` 未明示時，始允許**點讀**單一 `refs/` 或 `FreeCAD-main/` 下之 `BRepAlgoAPI_BuilderAlgo.hxx` 指定行號，**嚴禁全庫盲搜或遞迴列目錄**。
2. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律與 OCCTScope 零洩漏規範）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/types/features.ts` & `occ.ts`
   - `FreeWebCad/src/workers/cad/operations/booleanOps.ts` & `makeSurfaceOps.ts`
   - `FreeWebCad/src/workers/cad/DAGEngine.ts`、`dagFeatureExecutor.ts`、`dagFingerprint.ts`、`cad.worker.ts`
   - `FreeWebCad/src/ui/CommandManager/CommandManager.tsx`、`ui/LeftPanel/PropertyManager.tsx`、`FeatureManagerTree.tsx`、`BooleanPropertyManager.tsx`

---

#### 【核心問題與技術目標】

1. **特徵與 WASM 型別契約擴充（`FreeWebCad/src/types/features.ts`, `occ.ts`）**：
   - 於 `FeatureType` 新增 `'SPLIT_BODY'`。
   - 定義三種工程模式契約：
     - `type SplitBodyMode = 'SPLIT' | 'SLICE_APART' | 'BOOLEAN_FRAGMENTS'`
     - `interface SplitBodyToolRef { id: string; toolType: 'DATUM_PLANE' | 'SKETCH' | 'SURFACE' | 'FACE'; featureId: string; subShapeRef?: TopoSubShapeRef }`
     - `interface SplitBodyFeature extends BaseFeatureNode { type: 'SPLIT_BODY'; mode: SplitBodyMode; targetSolidFeatureIds?: string[]; tools: SplitBodyToolRef[]; keptBodyIndices?: number[]; consumeCuttingSurfaces?: boolean; autoExtendTools?: boolean; mergeCoincidentInterfaces?: boolean }`
   - 明確 `isSolidFeature` 分類：`SPLIT_BODY` 屬於產出／分割 3D 實體之特徵，更新主實體累積結果（多本體時封裝為合法 `TopoDS_Compound` of `TopoDS_Solid`，若篩選後僅剩 1 塊則直接輸出單一 `TopoDS_Solid`）。
   - 於 `occ.ts` 補齊 `BRepAlgoAPI_BuilderAlgo`（`BRepAlgoAPI_BuilderAlgo_1`）與 `BRepAlgoAPI_Splitter` 之強型別介面（實作前先透過讀檔或 WASM glue/測試驗證實際存在的方法簽章，例如 `SetArguments`、`Build`、`Shape`、`SimplifyResult`、`SetNonDestructive`，禁止臆測未公開欄位）。

2. **多本體切割與布林碎片化核心（`FreeWebCad/src/workers/cad/operations/makeSplit.ts` [NEW]）**：
   - **多類型切割工具前處理（`buildSplitToolShape`）**：
     - **`DATUM_PLANE`**：計算目標實體包圍盒 `Bnd_Box` 最大對角線長度 $D$（外擴係數 `2.5`），於基準面原點與法向建構足以完全覆蓋實體的 `gp_Pln` + `BRepBuilderAPI_MakeFace_16` 大尺寸平面刀片。
     - **`SKETCH`**：沿草圖法向與反法向各延伸 `1.5 * D` 將開放或封閉草圖輪廓拉伸為無蓋薄膜切割曲面（Thin-Sheet Surface / Shell `BRepPrimAPI_MakePrism_1` 針對 `TopoDS_Wire` 直接建構面殼；確保多段相切折線轉為連通切割片體）。
     - **`SURFACE` / `FACE`**：取出目標曲面（或經 `TNPEngine` 解析之平坦/曲面子圖元）；當 `autoExtendTools !== false` 且為單一開邊 `TopoDS_Face` 時，比對 `Bnd_Box` 若未完全包絡實體則自動呼叫 `BRepLib.ExtendFace` 延伸至完全貫穿。
   - **三大演算路徑（全數納入 `OCCTScope` + `BRepLib.OrientClosedSolid`）**：
     - **`'SPLIT'` 與 `'SLICE_APART'`**：
       - 建立 `BRepAlgoAPI_Splitter_1`，將目標實體加入 `SetArguments`，全部刀片曲面/基準面加入 `SetTools`，呼叫 `Build()`。
       - 透過 `extractSolidsFromShape` 萃取出全部獨立 `TopoDS_Solid` 碎片（若只切出 1 塊且目標是要被分割，檢查刀片是否確實與實體相交貫穿；未貫穿時回報清楚中文錯誤「切割工具未能完全貫穿目標實體，請確認刀片尺寸或啟用自動延伸」）。
       - **確定性碎片排序**：依每個 Solid 碎片之 `BRepGProp.VolumeProperties_1` 質心座標 `(x, y, z)` 執行穩定字典排序（容差 `1e-3 mm` 分桶後依 Z ➔ Y ➔ X 升序），確保上游參數微調後 `Chunk #0 / #1 / #2` 索引順序穩定不漂移！
       - 當 `mode === 'SPLIT'` 且設定 `keptBodyIndices`（非空陣列）：僅保留選定索引的 Solid；若選 1 塊則回傳該單體，若選多塊則以 `BRepBuilderAPI_MakeCompound` / `TopoDS_Compound` 組裝回傳；若全數刪除則拋出防呆錯誤。
       - 當 `mode === 'SLICE_APART'`：保留全部切分後獨立實心本體於 `TopoDS_Compound`，確保各本體互不熔合且為各自獨立之水密 `MANIFOLD_SOLID_BREP`（於 `BRepCheck_Analyzer` 逐一檢查合法性）。
     - **`'BOOLEAN_FRAGMENTS'`（General Fuse 多實體交集碎片化）**：
       - 接受 2 個以上目標實體／曲面／基準面組合，呼叫 `BRepAlgoAPI_BuilderAlgo_1`（傳入全體圖形至 `SetArguments`）進行 General Fuse 拓撲分割；萃取所有互不重疊之空間交集碎片 `TopoDS_Solid`。
       - 若多個本體相交，產出的碎片數必須精確分解出專屬差集區（$A \setminus B$、$B \setminus A$）與共同交集區（$A \cap B$），所有碎片體積總和嚴格等於 $V(A \cup B)$，且相鄰介面共享拓撲邊/點（`Standard` 分割行為）。
       - 支援預覽模式：回傳各分塊獨立邊界、體積統計與分塊識別色元資料，讓前端 UI 清楚標示「碎片 #0 (4000 mm³)、碎片 #1 (4000 mm³)...」。

3. **DAG 排程、即時預覽、TNP 與多本體視埠選取聯動**：
   - **`DAGEngine.ts` / `dagFeatureExecutor.ts` / `dagFingerprint.ts` / `cad.worker.ts`**：
     - 整合 `SPLIT_BODY` 執行與特徵指紋雜湊；當 `consumeCuttingSurfaces` 為真時，將被當作切割工具的 `SURFACE` 加入 `consumedSurfaceIds` 自動隱藏避免視覺重疊。
     - 於 `cad.worker.ts` 擴充預覽介面（可回傳多碎片統計資訊與分區高對比預覽網格），並在多本體 `TopoDS_Compound` 輸出時確保 STEP 匯出 (`exportStepFromDoc`) 完整輸出多個 `MANIFOLD_SOLID_BREP` 實體而非退化為孤立曲面。
   - **UI 與 CommandManager（`SplitBodyPropertyManager.tsx` [NEW], `CommandManager.tsx`, `PropertyManager.tsx`, `FeatureManagerTree.tsx`）**：
     - 於頂部 `FEATURES` 分頁新增 **「分割 (Split)」** 按鈕（與「布林組合」同區群組）。
     - 建立 `SplitBodyPropertyManager.tsx`：提供模式切換（`分割保留 (SPLIT)` / `切片分離 (SLICE_APART)` / `布林碎片 (BOOLEAN_FRAGMENTS)`）、切割工具挑選清單（可點選 3D 基準面、曲面、草圖或平面，支援移除與「自動延伸切割面」勾選）、結果碎片清單（顯示各塊序號與估算體積、點擊勾選保留/捨棄、滑鼠懸浮對應碎片高亮）及標準綠勾 `✓` / 紅叉 `✗` 確認角落聯動。
     - 於 `FeatureManagerTree.tsx` 支援雙擊 `SPLIT_BODY` 重編輯，並於多本體節點顯示子本體數量標籤（例：`Split1 [3 本體]`）。

4. **真實 OCCT WASM 整合與零洩漏測試（`FreeWebCad/src/workers/__tests__/makeSplit.occt.test.ts` [NEW]）**：
   - **測試 1 (`SPLIT` 單刀切除與保留切換)**：$20\times 20\times 20$ 方塊以斜基準面 / 翹曲自由 `MakeFilling` 曲面分割，驗證 `chunks.length === 2`、各塊皆為閉合合法實體、兩塊體積和等於 `8000.0 ± 0.1 mm³`，僅保留 `Chunk #0` vs 僅保留 `Chunk #1` 皆通過 STEP AP214 匯出與重讀檢驗。
   - **測試 2 (`SLICE_APART` 多正交面九宮/象限切片)**：以正交二面 (`X=0`, `Y=0`) 與開放草圖直線切刀一次性 `SLICE_APART`，驗證切出 4 塊各 `2000.0 ± 0.1 mm³` 之獨立合法實心 (`solids === 4`)，且 STEP 匯出 `MANIFOLD_SOLID_BREP` 計數為 `4`。
   - **測試 3 (`BOOLEAN_FRAGMENTS` 兩重疊實體拓撲拆解)**：方塊 $A$ 與偏移/圓柱實體 $B$ 重疊，執行 `BOOLEAN_FRAGMENTS` ➔ 驗證拆解為 **3 個互不重疊且閉合合法的碎片 Solid**（$A\setminus B$、$A\cap B$、$B\setminus A$），且總體積精確等於 `fuse(A, B)` 聯集體積（誤差 `< 0.05 mm³`）。
   - **測試 4 (`OCCTScope` 記憶體零洩漏壓測)**：連續執行 `100` 次切割與碎片運算後檢查 Emscripten WASM Heap / `OCCTScope` 釋放，確保無未回收成長。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                    # [EDIT] 新增 SPLIT_BODY 特徵型別契約與 SplitBodyMode
│   └── occ.ts                                         # [EDIT] 補齊 BRepAlgoAPI_BuilderAlgo 強型別宣告
├── workers/cad/
│   ├── operations/
│   │   └── makeSplit.ts                               # [NEW] SPLIT / SLICE_APART / BOOLEAN_FRAGMENTS 核心
│   ├── DAGEngine.ts                                   # [EDIT] 支援工具曲面消耗隱藏與多本體記錄
│   ├── dagFeatureExecutor.ts                          # [EDIT] 掛載 SPLIT_BODY 執行分支
│   ├── dagFingerprint.ts                              # [EDIT] SPLIT_BODY 指紋雜湊計算
│   └── cad.worker.ts                                  # [EDIT] SPLIT_BODY 即時碎片預覽與統計回傳
├── ui/
│   ├── CommandManager/
│   │   └── CommandManager.tsx                         # [EDIT] FEATURES Ribbon 新增分割 (Split) 按鈕
│   └── LeftPanel/
│       ├── SplitBodyPropertyManager.tsx               # [NEW] 分割 / 切片 / 碎片屬性與碎片挑選面板
│       ├── PropertyManager.tsx                        # [EDIT] 路由分派 SPLIT_BODY
│       └── FeatureManagerTree.tsx                     # [EDIT] 多本體徽章顯示與重編輯支援
└── workers/__tests__/
    └── makeSplit.occt.test.ts                         # [NEW] SPLIT / SLICE_APART / BOOLEAN_FRAGMENTS OCCT 驗收
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤，嚴禁 `any`。
- [ ] `vitest run --pool=forks --no-file-parallelism` 全數通過。
- [ ] `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism` 含 `makeSplit.occt.test.ts` 全數通過（含 100 次迴圈 WASM 記憶體零洩漏）。
- [ ] `vite build` 正式打包零錯誤。
- [ ] 多本體切片後匯出 STEP 再經 `loadStepToMesh` 重讀維持完整多個閉合實心，零無故融合或面片遺失。
````
