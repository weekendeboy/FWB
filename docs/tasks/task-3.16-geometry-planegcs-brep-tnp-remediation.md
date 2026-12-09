# Task 3.16：底層幾何、PlaneGCS 運動學求解與 OCCT B-Rep / TNP 拓撲缺陷修補

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.15 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.16：底層幾何、PlaneGCS 運動學求解與 OCCT B-Rep / TNP 拓撲缺陷修補（解決 P13-GEOM-01 ~ P13-GEOM-05、P13-NAV-01、P13-BOUND-04）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一 & TESTING_CONSTITUTION.md）】
1. **本任務性質**：底層 WASM 幾何核心、PlaneGCS 約束求解器、OCCT B-Rep 拓撲與 TNP 拓撲命名保護修補任務。
   - **零 C++ 盲搜**：遵守 GEMINI.md 鐵律一，嚴禁對 `FreeCAD-main/` 或 `refs/` 執行全局搜尋！若需確認 API 簽章，僅限查閱 `docs/ARCHITECTURE_MAPPING.md` 第 4 節。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、OCCTScope RAII 規範）
   - `TESTING_CONSTITUTION.md`（真實取證與硬斷言原則）
   - `docs/ARCHITECTURE_MAPPING.md`（第 2.2、2.3、3.2、3.3、4.2、4.5、4.8 節）
   - `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md`（第一章及第六章 Task 3.16 映射清單）
   - `FreeWebCad/src/workers/sketch/DragKinematics.ts`
   - `FreeWebCad/src/workers/cad/TNPEngine.ts`
   - `FreeWebCad/src/workers/cad/operations/makeWireFace.ts`
   - `FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts`
   - `FreeWebCad/src/workers/cad/io/stepWriter.ts`
   - `FreeWebCad/src/types/features.ts`

---

#### 【核心修補目標與具體修改方案】

本任務專責解決以下 7 項幾何與拓撲缺陷，所有修補必須具備嚴格的數學保證與 WASM 記憶體防護：

1. **【P13-GEOM-01：DragKinematics 連通分量 (DSU) 隔離求解】**
   - **問題**：`DragKinematics.ts` 無差別註冊全草圖所有圖元與約束，當獨立子圖過定義時全域拖曳凍結。
   - **修補方案**：
     - 在 `DragKinematics.solve` 之前，使用並查集（Disjoint Set Union, DSU）或連通圖遍歷，根據圖元端點/圓心重合與幾何約束關係，提取與 `draggedEntityId` 處於同一連通分量（Connected Component）的圖元與約束子集。
     - 僅將該獨立連通分量註冊進 `PlaneGCS.GcsSystem` 進行 LM / DogLeg 求解；其餘互不相連之子圖完全隔離，不受其他區域過定義衝突干擾。

2. **【P13-GEOM-02：TNP 拓撲命名保護大尺度放大面積懲罰歸一化】**
   - **問題**：`TNPEngine.ts` 面積懲罰項 `|A1 - A2| / max(A2, 1e-3)` 在特徵放大 5 倍時呈二次方爆炸（達到 24.0），懲罰分（12.0）淹沒法向量與幾何不變量。
   - **修補方案**：
     - 將面積/長度差異項改採對稱歸一化比例因子 $\frac{|A_1 - A_2|}{A_1 + A_2 + 10^{-6}} \in [0, 1)$ 或對數壓縮尺度 $\ln(1 + \frac{|A_1 - A_2|}{\max(A_1, A_2, 1e-3)})$。
     - 確保當法向量夾角為 0 且幾何形狀一致時，即使特徵整體尺寸等比放大 10 倍，`sizeDiff` 懲罰項亦被嚴格限制在 $[0, 1]$ 區間內，總 `matchScore` 保持小於 `1.0`，維持高信心度精確尋回。

3. **【P13-GEOM-03 & P13-BOUND-04：makeWireFace 相切/8字自相交非流形預檢與成面防護】**
   - **問題**：內孔與外框相切共享頂點、或 8 字形自相交輪廓直接送入 `BRepBuilderAPI_MakeFace_15`，引發非流形破面（`BRepCheck_Analyzer.IsValid_1() === false`）。
   - **修補方案**：
     - 在 `assembleWiresFromSegments` 執行前加入輕量 2D 自相交檢驗（線段與線段非端點交會判定）：若偵測到輪廓自身交錯穿透，主動拋出明確語意錯誤或裂解成多個獨立 Wire。
     - 在內孔嵌入外框前，檢驗內外環幾何距離：若切點處最小距離在數值公差內，防範產生非流形共用奇異頂點，或在成面完成後以 `BRepCheck_Analyzer` 進行流形校驗，若非流形則拋出清晰錯誤，避免生成無效實體破壞下游運算。

4. **【P13-GEOM-04：3D 雙距離非對稱倒角 refFace 手動指定介面】**
   - **問題**：`makeFilletChamfer.ts` 中 `findAdjacentFace` 盲取第 1 個相鄰面，上游特徵樹重建時面遍歷順序顛倒造成倒角方向反轉 90 度。
   - **修補方案**：
     - 於 `ChamferFeature` 型別定義中新增可選欄位 `refFaceSubShapeRef?: TopoSubShapeRef`。
     - 在 `makeFilletChamfer.ts` 中優先使用使用者指定或 TNP 尋回的參照面，調用 `Add_3(distance, distance2, edge, refFace)`；僅在未指定時方退化使用相鄰面探索，並保證其定向穩定。

5. **【P13-GEOM-05 & P13-NAV-01：STEPControl_Writer.Transfer Embind 簽章參數補齊】**
   - **問題**：`stepWriter.ts:L32` 呼叫 `writer.Transfer(shape, modelType)` 僅傳入 2 個參數，Embind 嚴格要求 3 個參數，執行階段拋錯崩潰。
   - **修補方案**：
     - 補齊第 3 個布林參數：`writer.Transfer(shape, modelType, true);`，使 STEP 匯出順暢產出合規二進位檔案。

---

#### 【嚴格檔案邊界】

```text
FreeWebCad/src/
├── workers/
│   ├── sketch/
│   │   └── DragKinematics.ts                       # [EDIT] DSU 連通分量隔離
│   └── cad/
│       ├── TNPEngine.ts                            # [EDIT] TNP 面積比例因子歸一化
│       ├── operations/
│       │   ├── makeWireFace.ts                     # [EDIT] 相切/8字自交非流形預檢
│       │   └── makeFilletChamfer.ts                # [EDIT] 雙距離倒角 refFace 指定
│       └── io/
│           └── stepWriter.ts                       # [EDIT] STEP Embind 參數補齊
└── types/
    └── features.ts                                 # [EDIT] ChamferFeature 增補 refFaceSubShapeRef
```

---

#### 【自我檢查閘門（Self-Check Gate）】
1. 執行 `npx tsc --noEmit`，確保 TypeScript 零型別錯誤。
2. 執行 `npm run test:occt -- -t "DSU|TNP|STEP|相切|倒角"`，驗證 7 項幾何測試全數 PASS。
3. 執行 `npx vitest run`，確保既有單元測試全數 PASS。
```
