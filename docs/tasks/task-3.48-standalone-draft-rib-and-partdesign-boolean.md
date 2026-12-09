# Task 3.48：獨立拔模斜度 (`Draft`)、加強肋 (`Rib`) 與多實體布林特徵 (`PartDesign::Boolean`)

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.44, Task 3.47 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.48：獨立拔模斜度 (`Draft`)、加強肋 (`Rib`) 與多實體布林特徵 (`PartDesign::Boolean`)

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：補齊最後三大工業級實體特徵——**獨立拔模斜度 (`DRAFT`)**（針對既有實體任意選定側面與中性平面加拔模角）、**加強肋 (`RIB`)**（由開放或封閉單線骨架自動加厚延伸貼合實體表面生成支撐筋板）與 **多實體布林組合 (`BOOLEAN`)**（對不合併的多本體執行聯集 Fuse / 差集 Cut / 交集 Common）。
2. **精準點讀 C++ 參考庫（僅允許開啟下列 4 個檔案，嚴禁全庫搜尋）**：
   - `FreeCAD-main/src/Mod/PartDesign/App/FeatureDraft.h`
   - `FreeCAD-main/src/Mod/PartDesign/App/FeatureDraft.cpp`（重點點讀 `Draft::execute` 與 `BRepOffsetAPI_DraftAngle` 參數推導）
   - `FreeCAD-main/src/Mod/PartDesign/App/FeatureBoolean.h`
   - `FreeCAD-main/src/Mod/PartDesign/App/FeatureBoolean.cpp`（重點點讀 `Boolean::execute` 對多實體工具體的布林組合；注：`Rib` 為 SolidWorks 工程特色特徵，FreeCAD 無獨立 `FeatureRib.cpp`）
3. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律與 `OCCTScope` RAII 管理）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（第 4.4–4.5 節 `BRepOffsetAPI_DraftAngle_2` 與第 5 節記憶體規範）
   - `FreeWebCad/src/types/features.ts` & `FreeWebCad/src/types/occ.ts`
   - `FreeWebCad/src/workers/cad/operations/booleanOps.ts` & `makePrism.ts` & `makeTransform.ts`
   - `FreeWebCad/src/workers/cad/TNPEngine.ts` & `dagFeatureExecutor.ts` & `dagReferenceResolver.ts` & `dagFingerprint.ts` & `cad.worker.ts`

---

#### 【核心問題與技術目標】

1. **資料契約擴充（`FreeWebCad/src/types/features.ts`）**：
   - 擴充 `FeatureType`：`... | 'DRAFT' | 'RIB' | 'BOOLEAN'`。
   - **獨立拔模斜度 `DraftFeature`**：
     - `targetFaces: TopoSubShapeRef[]`（選定要施加拔模斜度的側面陣列，經 TNP 解析）
     - `neutralPlaneRef: string | TopoSubShapeRef`（中性平面：該面與拔模面交線尺寸保持固定；預設可為 `'plane-top'` 或底/頂實體平面）
     - `pullDirectionRef?: string | TopoSubShapeRef`（脫模拉拔方向；未指定時自動沿中性平面法向）
     - `angle: number`（拔模角度 deg，合法範圍 $0.1^\circ \sim 45^\circ$）
     - `isReversed?: boolean`（反轉拔模角度或拉拔方向）
   - **加強肋 `RibFeature`**：
     - `sketchId: string`（允許包含**開放線段、折線、圓弧或 B-Spline 單線骨架**之草圖，無須使用者手動封閉矩形！）
     - `thickness: number`（肋板厚度 mm）
     - `thicknessMode: 'FIRST_SIDE' | 'BOTH_SIDES' | 'SECOND_SIDE'`（單側加厚 / 對稱兩側加厚）
     - `extrudeMode: 'PARALLEL_TO_SKETCH' | 'NORMAL_TO_SKETCH'`（平行於草圖平面延伸貼合至實體 / 垂直於草圖平面延伸至下一實體）
     - `draftAngle?: number`（選填肋板側面拔模角 deg）
     - `isReversed?: boolean`（反轉指向實體之延伸方向）
   - **多實體布林組合 `BooleanFeature`**：
     - `operation: 'FUSE' | 'CUT' | 'COMMON'`（聯集合併 / 差集挖除 / 交集保留重疊）
     - `targetBodyFeatureId?: string`（基底主體特徵 ID，預設自動追蹤當前累積實體或複合體內首個 Solid）
     - `toolBodyFeatureIds: string[]`（一個或多個獨立特徵/本體 ID，例如 `mergeSolids: false` 產生的獨立 Pad/Revolve/ImportedSolid/Pattern 實體）
     - `simplifyResult?: boolean`（預設 `true`，執行 `SimplifyResult` 與 `unifySameDomain`）

2. **OCCT WASM 三大演算法實作模組**：
   - **`FreeWebCad/src/workers/cad/operations/makeDraft.ts`**：
     - 透過 `findMatchingSubShape` 對每個 `targetFaces` 完成 TNP 重定位並轉換為 `TopoDS_Face`。
     - 依 `neutralPlaneRef` 解析出 `gp_Pln` 與預設法向，並結合 `pullDirectionRef`（可使用直邊線、`DatumLine`、平面法向或 `axis-x/y/z`）建構 `gp_Dir_4`；對每個側面呼叫實測驗證之：
       ```ts
       const mkDraft = scope.track(new oc.BRepOffsetAPI_DraftAngle_2(baseShape));
       // 先檢查該面法向與 pullDir 不共線（非中性平行底面，避免 OCCT C++ 崩潰）
       mkDraft.Add(face, pullDir, angleRad, neutralPln, true);
       // 逐面 Add 完成後確認 mkDraft.AddDone()，再呼叫 Build()
       mkDraft.Build();
       ```
     - 若選擇的面正好平行於中性面（法向平行於拉拔方向）導致不可拔模，明確偵測並拋出清楚中文提示，禁止未捕捉 C++ Abort。
   - **`FreeWebCad/src/workers/cad/operations/makeRib.ts`**：
     - **核心難點解決**：加強肋的草圖是**開放單線/折線/圓弧**（`makeWireFace` 預設會拒絕未封閉草圖）。
     - **雙模式閉合包絡線演算法**：
       1. **`NORMAL_TO_SKETCH`**：將開放曲線鏈於草圖平面內向法線方向兩側偏移 $\pm w/2$（或單側 $+w$），封閉端點形成截面 `TopoDS_Face`，再向實體方向（依據目標實體包圍盒診斷目標交會距離 `maxSpan`）用 `BRepPrimAPI_MakePrism_1` 擠出，與目標實體對齊或延伸嵌入少許距離後再透過與實體包圍盒邊界裁剪並呼叫 `fuseShapes`。
       2. **`PARALLEL_TO_SKETCH`（經典 L 型角落支撐肋）**：沿草圖法線方向為整條開放邊線對稱/單側掃出薄壁面 (`thickness`)，或將開放折線在草圖平面往肋方向兩側自動外擴延伸貼合至實體包圍牆壁封閉成梯形/多邊形面，擠出為肋厚度後以 `cutShapes` 修剪超出實體外側輪廓之凸出部分（確保肋片頂線與底邊嚴格貼合，不多餘突出殼體外），最後與 `currentSolid` 執行 `fuseShapes` + `unifySameDomain`。
     - 若草圖中選用封閉輪廓亦完全相容。
   - **多實體布林模組（`booleanOps.ts` + `dagFeatureExecutor.ts`）**：
     - `booleanOps.ts` 新增並強化 `multiBooleanShapes(oc, baseShape, toolShapes, operation, simplify, scope)`，支援從 `TopoDS_Compound` 中依索引/位置識別獨立 Solid 本體再執行 `BRepAlgoAPI_Fuse_3` / `Cut_3` / `Common_3` + `SimplifyResult` + `unifySameDomain`；確保做完布林之後被消費的工具體不再重複保留為獨立分身實體。

3. **DAG 調度、即時預覽與 PropertyManager UI**：
   - 更新 `dagFingerprint.ts` 與 `dagFeatureExecutor.ts` 與 `cad.worker.ts` 支援 `DRAFT`、`RIB`、`BOOLEAN` 全生命週期執行與黃色半透明即時預覽。
   - 於 `CommandManager.tsx` Features 分頁新增 **「拔模 (Draft)」**、**「加強肋 (Rib)」** 與 **「布林組合 (Boolean)」** 按鈕。
   - 新建三大面板：`DraftPropertyManager.tsx`、`RibPropertyManager.tsx`、`BooleanPropertyManager.tsx`，接入 `PropertyManager.tsx` 路由與 `FeatureManagerTree.tsx` 雙擊重編（`RIB` 自動隱藏消費草圖）。

4. **真實 OCCT WASM 測試（`draftRibBoolean.occt.test.ts`）**：
   - 驗證 1 (`Draft`)：對 $20\times 20\times 20$ 方塊的四個側面施加 $5^\circ$ 拔模斜度（中性面 $Z=0$），驗證頂面面積縮小、側邊由直角變為傾斜平面 (`angle === 5° ± 0.05°`)、整體仍為單體水密 Solid。
   - 驗證 2 (`Rib`)：在 L 型底座夾角平面上繪製一條 45° 單一直線草圖（開放未封閉草圖！），施加厚度 `6mm` 加強肋，驗證體積精確增加對應三角形肋板體積、與底座完全聯集單體且無外溢穿出面。
   - 驗證 3 (`Boolean`)：將兩個未勾選合併結果的重疊立方體透過 `BOOLEAN` 分別執行 `FUSE`、`CUT`、`COMMON`，比對輸出體積精確符合集合運算公式並驗證 `OCCTScope` 200 次迴圈零洩漏。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                         # [EDIT] 新增 DRAFT, RIB, BOOLEAN 型別契約
│   └── occ.ts                                              # [EDIT] 補齊 BRepOffsetAPI_DraftAngle_2 與 Build 方法簽章
├── workers/
│   ├── cad/
│   │   ├── operations/
│   │   │   ├── booleanOps.ts                               # [EDIT] 新增 multiBooleanShapes 多實體組合與同域面統一
│   │   │   ├── makeDraft.ts                                # [NEW] 獨立拔模斜度特徵運算模組
│   │   │   └── makeRib.ts                                  # [NEW] 開放骨架曲線加厚延伸貼合加強肋模組
│   │   ├── dagFeatureExecutor.ts                           # [EDIT] 新增 DRAFT / RIB / BOOLEAN 執行調度
│   │   ├── dagFingerprint.ts                               # [EDIT] 新增依賴圖與指紋計算
│   │   └── cad.worker.ts                                   # [EDIT] 新增 DRAFT / RIB / BOOLEAN 特徵即時預覽
│   └── __tests__/
│       └── draftRibBoolean.occt.test.ts                    # [NEW] Draft / Rib / Multi-Body Boolean 真實 OCCT WASM 測試
└── ui/
    ├── CommandManager/CommandManager.tsx                   # [EDIT] 新增「拔模」、「加強肋」、「布林組合」按鈕
    └── LeftPanel/
        ├── PropertyManager.tsx                             # [EDIT] 路由 DRAFT / RIB / BOOLEAN
        ├── DraftPropertyManager.tsx                        # [NEW] 拔模面清單、中性面、拉拔方向與角度面板
        ├── RibPropertyManager.tsx                          # [NEW] 加強肋草圖、厚度對齊與延伸模式面板
        └── BooleanPropertyManager.tsx                      # [NEW] 多實體聯集/差集/交集組合面板
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過。
- [ ] `npm run test:occt` 通過（含 `draftRibBoolean.occt.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
