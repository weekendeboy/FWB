# Web-Native Parametric 3D CAD 主開發計畫 (Master Plan)
# File: docs/MASTER_PLAN.md

> **最高開發原則聲明**：
> 本專案為 **100% 純前端網頁版參數化 3D CAD 系統**（無任何後端運算伺服器）。
> 工作區根目錄維持僅放置 `GEMINI.md`、`docs/` 與唯讀 C++ 參考庫。
> **所有前端工程原始碼與專案設定檔一律強制置於 `FreeWebCad/` 子目錄內**（`FreeWebCad/package.json`、`FreeWebCad/vite.config.ts`、`FreeWebCad/src/...`），並完整保留既有之 `FreeWebCad/public/occ/` WASM 分塊檔案。
> 所有的任務執行必須嚴格遵守根目錄 `GEMINI.md` 最高開發憲法，並以 `docs/ARCHITECTURE_MAPPING.md` 為唯一技術字典檔。

---

## 一、架構依賴關係圖 (Architecture & Phase Dependency)

```mermaid
flowchart TD
    subgraph Phase1["Phase 1: 基礎核心架構與視埠管線"]
        T11["Task 1.1: 專案基底與 SolidWorks UI 殼層 (3.8 Low)"]
        T12["Task 1.2: 雙 Worker + OCCT WASM Loader + OCCTScope (Argon)"]
        T13["Task 1.3: Three.js 視埠 + BVH 拾取 + 三層網格管線 (3.8 High)"]
        T14["Task 1.4: .FCStd 無損解壓 + STEP/STL/DXF/wcad IO (3.8 High)"]
        T15["Task 1.5: Phase 1 缺陷修補與品質閘門 (3.8 High)"]
        T11 --> T12
        T12 --> T13
        T12 --> T14
        T13 --> T14
        T14 --> T15
    end

    subgraph Phase2["Phase 2: 2D 參數化草圖與約束求解"]
        T21["Task 2.1: 基準面轉換 + 2D 草圖圖元繪製 (3.8 High)"]
        T22["Task 2.2: PlaneGCS WASM 求解器 + 約束映射 (3.8 High)"]
        T23["Task 2.3: 智慧型尺寸標註 + 欠定義動態拖曳 (3.8 Low)"]
        T24["Task 2.4: Power Trim + 轉換圖元 + 帶孔輪廓成面 (3.8 High)"]
        T25["Task 2.5: Phase 2 缺陷修補與品質閘門 (3.8 High)"]
        T26["Task 2.6: Phase 2 聯合驗證閘門 (3.8 High)"]
        T27["Task 2.7: 草圖圓角/倒角/延伸/分割/進階繪圖 (3.8 High)"]
        T28["Task 2.8: 草圖鏡射/陣列/共線巨集/表達式尺寸 (3.8 High)"]
        T29["Task 2.9: 自由度著色/開放端點/自相交預檢 (3.8 High)"]
        T210["Task 2.10: Zero Fake Snap + 倒角 ANGLE_DISTANCE + Gate 2.A (3.8 High)"]
        T211["Task 2.11: 2D 雙軸矩陣陣列 + 槽口運動學 + OCCT 成面驗收 + Gate 2.B (Argon)"]
        T212["Task 2.12: 一鍵清理預覽 + Driven切換預檢 + Gate 2.C (3.8 High)"]
        T213["Task 2.13: 終局聯合驗證閘門 + 複查清單 100% 簽核 + 解鎖 Phase 3 (3.8 High)"]
        T214["Task 2.14: 約束契約擴充 + Via Point + GCS 部分冗餘診斷 (Argon)"]
        T215["Task 2.15: 求解診斷面板閉環 + 約束畫布徽章 + 自由度選取 (3.8 High)"]
        T216["Task 2.16: 草圖移動/旋轉/縮放變形 + 合併曲線 + 剪貼簿 (3.8 High)"]
        T217["Task 2.17: 等距驅動約束鏈 + 3點圓弧槽口 + 圓角矩形 + DXF SLOT (3.8 High)"]
        T218["Task 2.18: 草圖自動補重合 + 成面圖元定位 + 格線吸附開關 (3.8 High)"]
        T219["Task 2.19: Gate 2.D 大草圖效能基準 + 長跑零洩漏 + 解鎖 Phase 3 (Argon)"]
        T15 --> T21
        T21 --> T22
        T22 --> T23
        T22 --> T24
        T24 --> T25
        T25 --> T26
        T26 --> T27
        T27 --> T28
        T28 --> T29
        T29 --> T210
        T210 --> T211
        T211 --> T212
        T212 --> T213
        T213 --> T214
        T214 --> T215
        T215 --> T216
        T216 --> T217
        T217 --> T218
        T218 --> T219
        T219 --> T220
        T220["Task 2.20: Playwright 草圖 E2E 雙波審計 (3.8 High)"]
        T221["Task 2.21: 求解器隔離 + 直徑約束 + 圓弧運動學 (Argon)"]
        T222["Task 2.22: 幾何產生器統一 + 槽口拆解 + 圓弧圓心約束 (Argon)"]
        T223["Task 2.23: 智慧修剪 + 曲線圓角 + 差量回滾防護 (Argon)"]
        T224["Task 2.24: Even-Odd 挖空著色 + 圓弧面板 + 介面穩定 (3.8 High)"]
        T225["Task 2.25: Gate 2.E 終局驗收 + 93項 E2E 硬斷言 (3.8 High)"]
        T220 --> T221
        T221 --> T222
        T221 --> T223
        T222 --> T224
        T223 --> T224
        T224 --> T225
        T225 --> T226
        T226["Task 2.26: 直線追蹤解耦 + 圓心弧順逆掃掠 + 修剪去重 (Argon)"]
        T227["Task 2.27: 槽口滿秩拓撲 + 圓弧槽口解耦 + 3點圓弧槽口 (Argon)"]
        T228["Task 2.28: 智慧尺寸原點拾取 + 兩端點與圓心標註 (Argon)"]
        T229["Task 2.29: 姊妹圖元審計 + OCCT 成面回歸 + Gate 2.F (3.8 High)"]
        T230["Task 2.30: 草圖拓撲自動修復 + T-Junction/毛刺修剪防護網 (Argon)"]
        T231["Task 2.31: 全域設計變數表 + 跨尺寸參數表達式引擎 (Argon)"]
        T232["Task 2.32: DXF Bulge 圓弧多段線 + SVG 二維向量雙向交換 (3.8 High)"]
        T233["Task 2.33: 3D 表面草圖附著偏移 + 支撐面變更 + 跨草圖投影 (Argon)"]
        T234["Task 2.34: Gate 2.G 終局總驗收 + Phase 3 前置預檢 (3.8 High)"]
        T226 --> T227
        T227 --> T228
        T228 --> T229
        T229 --> T230
        T230 --> T231
        T231 --> T232
        T232 --> T233
        T233 --> T234
    end

    subgraph Phase3["Phase 3: 3D 參數化特徵與 DAG 建模"]
        T31["Task 3.1: 參數化 DAG 特徵樹 + Rollback + 歷史快照 (Argon)"]
        T32["Task 3.2: 伸長填料與除料 (Pad & Pocket) + 黃色預覽 (3.8 High)"]
        T33["Task 3.3: 旋轉填料與除料 (Revolve Boss & Groove) (3.8 High)"]
        T34["Task 3.4: 圓角、倒角與薄殼 (Fillet, Chamfer, Shell) (3.8 High)"]
        T35["Task 3.5: 陣列、鏡射變換 + TNP 拓撲命名保護 (Argon)"]
        T36["Task 3.6: 3D 屬性面板 Immer 回呼修復 + ConfirmationCorner 閉環 + 基準面面板 (3.8 High)"]
        T37["Task 3.7: DAG tipFeatureId 實體隔離 + Pocket 兩側對稱 + TNP 拓撲回寫 (Argon)"]
        T38["Task 3.8: 特徵樹 3D 實體特徵雙擊再編輯與原位參數回填 (3.8 High)"]
        T39["Task 3.9: Phase 3 E2E 全量回歸與 Gate 3.A 終局驗收 (3.8 High)"]
        T310["Task 3.10: 維度一底層幾何審計 (Vitest + OCCT Wasm + 雅可比滿秩) (Argon)"]
        T311["Task 3.11: 維度二前端語法與靜態架構契約審計 (TSC + Vite Build) (3.8 High)"]
        T312["Task 3.12: 維度三互動導航全鏈路審計 (Playwright E2E) (3.8 High)"]
        T313["Task 3.13: 維度四視埠視覺像素、破面與矩陣偏差審計 (Playwright Snapshot) (3.8 High)"]
        T314["Task 3.14: 維度五極端邊界記憶體零洩漏與混沌模糊審計 (CDP Heap / Fuzzing) (Argon)"]
        T315["Task 3.15: 五維度統一問題根因分析與 Task 3.16~3.20 解決方案排程 (Argon)"]
        T316["Task 3.16: 底層幾何、PlaneGCS 運動學求解與 B-Rep/TNP 拓撲缺陷修補 (Argon)"]
        T317["Task 3.17: 前端語法架構契約、SolidWorks UI/導航回呼與次級工具委派修補 (3.8 High)"]
        T318["Task 3.18: 3D 視埠視覺著色、預覽材質深度排序、曲線細分水密與原點 Gizmo 修補 (3.8 High)"]
        T319["Task 3.19: 三維記憶體零洩漏加固、DAGEngine 特徵容錯防破面與極端邊界數值護欄 (Argon)"]
        T320["Task 3.20: Gate 3.B 階段一至階段三五維度審計測試全數轉正與終局放行簽核 (3.8 High)"]
        T321["Task 3.21: SolidWorks 滑鼠導覽控制器翻新 (3.8 High)"]
        T322["Task 3.22: 實體表面草圖附著與選取閉環 (3.8 High)"]
        T323["Task 3.23: 伸長成型後殘留網格/底圖隱藏清理 (3.8 High)"]
        T324["Task 3.24: 基準面特徵平移/夾角/中性面大升級 (3.8 High)"]
        T325["Task 3.25: Gate 3.C 手動測試回歸驗證與終局放行簽核 (3.8 High)"]
        T326["Task 3.26: BVH indirect 索引保護與 3D 表面整面天藍選取高亮 (3.8 High)"]
        T327["Task 3.27: 特徵樹回溯棒即時拖曳互動與 DAG 狀態同步 (3.8 High)"]
        T328["Task 3.28: 前置草圖更新／全域參數變動與下游 3D DAG 聯動重算 (Argon)"]
        T329["Task 3.29: Gate 3.D 手動三大缺陷端到端回歸驗收與終局放行 (3.8 High)"]
        T330["Task 3.30: 3D 拾取真實幾何指紋、背面遮擋測試與 TNP 信心門檻加固 (Argon)"]
        T331["Task 3.31: 3D 特徵工具體分離與陣列/鏡射全面升級 (Argon)"]
        T332["Task 3.32: STEP/WCAD 匯入閉環、DAG 錯誤回報與成面防護 (Argon)"]
        T333["Task 3.33: 3D 無開口薄殼、曲線旋轉軸/跨軸、動態貫穿與倒角圓角深化 (Argon)"]
        T334["Task 3.34: 2D 複合鎖點、解析度命中測試、首尺寸縮放與標註防呆 (3.8 High)"]
        T335["Task 3.35: 2D 複合曲線 Offset 拓撲鏈、非相交圓角、SLOT 與鏡射陣列升級 (Argon)"]
        T336["Task 3.36: Gate 3.E 雙報告全數問題端到端回歸驗收與終局放行 (3.8 High)"]
        T234 --> T31
        T31 --> T32
        T32 --> T33
        T32 --> T34
        T33 --> T34
        T34 --> T35
        T35 --> T36
        T36 --> T37
        T37 --> T38
        T38 --> T39
        T39 --> T310
        T39 --> T311
        T39 --> T312
        T39 --> T313
        T39 --> T314
        T310 --> T315
        T311 --> T315
        T312 --> T315
        T313 --> T315
        T314 --> T315
        T315 --> T316
        T315 --> T317
        T316 --> T318
        T317 --> T318
        T318 --> T319
        T319 --> T320
        T320 --> T321
        T321 --> T322
        T322 --> T323
        T323 --> T324
        T324 --> T325
        T325 --> T326
        T325 --> T327
        T325 --> T328
        T326 --> T329
        T327 --> T329
        T328 --> T329
        T329 --> T330
        T330 --> T331
        T331 --> T332
        T332 --> T333
        T333 --> T334
        T334 --> T335
        T335 --> T336
        T336 --> T337
        T337["Task 3.37: 圓錐曲線與 B-Spline 資料契約、空間投影與 OCCT WASM 成邊成面 (Argon)"]
        T338["Task 3.38: PlaneGCS 圓錐曲線與 B-Spline 約束求解、拖曳運動學與 DOF (Argon)"]
        T339["Task 3.39: 視埠繪製工具庫、動態預覽、鎖點推論與專屬屬性面板 (3.8 High)"]
        T340["Task 3.40: 草圖修剪分割、等距偏移、鏡射陣列與 DXF/SVG 交換 (Argon)"]
        T341["Task 3.41: 3D 參數化特徵、DAG 重算與 TNP 拓撲命名保護 (Argon)"]
        T342["Task 3.42: Gate 3.F 圓錐曲線與自由曲線全量驗收閘門 (3.8 High)"]
        T343["Task 3.43: 3D 陣列/鏡射 UnifySameDomain 合併與 2D 圓錐/B-Spline 選取互動全修復 (Argon)"]
        T344["Task 3.44: 參考基準幾何擴充 (DatumLine / DatumPoint / CoordinateSystem) (Argon)"]
        T345["Task 3.45: 工程標準螺紋孔精靈 Hole (沉頭/皿頭/ISO公制螺紋/鑽孔尖角) (Argon)"]
        T346["Task 3.46: 路徑掃掠增料/除料 AdditivePipe / SubtractivePipe (Argon)"]
        T347["Task 3.47: 多截面放樣增料/除料 AdditiveLoft / SubtractiveLoft (Argon)"]
        T348["Task 3.48: 獨立拔模斜度 Draft、加強肋 Rib 與多實體布林 Boolean (Argon)"]
        T349["Task 3.49: 3D 互動變換拖曳手柄 TransformDraggerGizmo 與 MOVE_BODY (Argon)"]
        T350["Task 3.50: Gate 3.G 實測修復與進階 PartDesign 全量驗收閘門 (3.8 High)"]
        T351["Task 3.51: 15200-1060308 全 UI E2E 實測缺陷修復與舉一反三全庫加固 (Argon)"]
        T352["Task 3.52: 變化半徑圓角 Variable Radius Fillet (Argon)"]
        T353["Task 3.53: 3D 螺旋曲線 Helix 與真實實體螺紋掃掠 Auxiliary Spine (Argon)"]
        T354["Task 3.54: 曲面基礎架構、邊界填充 Filling、Coons 網格與偏移曲面 (Argon)"]
        T355["Task 3.55: 曲面延伸、修剪、縫合轉實體、加厚與切實/替換面混合造型 (Argon)"]
        T356["Task 3.56: Gate 3.H 曲面／變化半徑圓角／螺旋螺紋全量驗收閘門 (3.8 High)"]
        T357["Task 3.57: 實體分割、切片分離與布林碎片化 SPLIT_BODY (Argon)"]
        T358["Task 3.58: 進階分模線與雙向／階梯拔模 PARTING_LINE / STEP_DRAFT (Argon)"]
        T359["Task 3.59: 2D 草圖向量文字與曲線路徑排字 SKETCH_TEXT (Argon)"]
        T360["Task 3.60: 曲面包覆與浮雕／蝕刻 EMBOSS_WRAP (Argon)"]
        T361["Task 3.61: Gate 3.I 分割／階梯拔模／草圖文字／曲面包覆終局驗收閘門 (3.8 High)"]
        T362["Task 3.62: 308-1 調理機旋轉座全 UI 實作卡點與技術債系統性清零 (Argon)"]
        T363["Task 3.63: 308-2 放樣共面與弧鎖點技術債修復 (Argon)"]
        T364["Task 3.64: 302-1 UI 與幾何核心技術債修復 (Argon)"]
        T365["Task 3.65: 308-3 上蓋 UI 與 OCCT 技術債修復 (Argon)"]
        T366["Task 3.66: Task 3.62～3.65 遺留風險與邊界系統性清零修復 (Argon)"]
        T367["Task 3.67: 系統級效能優化與測試分層提速計畫 (Argon)"]
        T368["Task 3.68: GPU WebGL 硬體加速與 302-1 Fillet R5 解鎖 (Argon)"]
        T369["Task 3.69: PAD/POCKET 成形到一面與曲面平移處 (Argon)"]
        T370["Task 3.70: C++ RTTI 橋接與雙向自由曲面混合圓角重建 (Argon)"]
        T371["Task 3.71: 301-1 視埠選取穩定性與 PropertyManager UX 修復 (3.8 High)"]
        T372["Task 3.72: STEP 匯入健檢、自動修復與水密縫合轉實體管線 (Argon)"]
        T373["Task 3.73: 共面 Pocket 微偏移、倒角強化與條件式 SetGlue (Argon)"]
        T374["Task 3.74: 子圖元索引 O(N) 加速與 SetToFillHistory 瘦身 (Argon)"]
        T375["Task 3.75: TNP 演變歷史優先尋回與嚴格 DANGLING 中止防護 (Argon)"]
        T376["Task 3.76: Gate 3.J OCCT 防禦強化與效能優化全量驗收閘門 (3.8 High)"]
        T377["Task 3.77: 客製化 OCCT WASM 與 pthreads/COOP-COEP 獨立評估 (3.8 High)"]
        T337 --> T338
        T338 --> T339
        T339 --> T340
        T340 --> T341
        T341 --> T342
        T342 --> T343
        T343 --> T344
        T344 --> T345
        T345 --> T346
        T346 --> T347
        T347 --> T348
        T348 --> T349
        T349 --> T350
        T350 --> T351
        T351 --> T352
        T352 --> T353
        T353 --> T354
        T354 --> T355
        T355 --> T356
        T356 --> T357
        T357 --> T358
        T358 --> T359
        T359 --> T360
        T360 --> T361
        T361 --> T362
        T362 --> T363
        T363 --> T364
        T364 --> T365
        T365 --> T366
        T366 --> T367
        T367 --> T368
        T368 --> T369
        T369 --> T370
        T370 --> T371
        T370 --> T372
        T372 --> T373
        T373 --> T374
        T374 --> T375
        T375 --> T376
        T376 -.-> T377
    end

    subgraph Phase4["Phase 4: 3D 機構組裝、干涉檢驗與全系統驗收 (進行中: Phase 4A)"]
        subgraph Phase4A["Phase 4A: 最小可行組合與基礎結合"]
            T41["Task 4.1: 資料契約 + .wcasm ZIP + DAG 環保護"]
            T42["Task 4.2: AssemblyRenderer + PartShapeCache + UI"]
            T43["Task 4.3: 純 TS 6-DOF Assembly Solver Worker"]
            T44["Task 4.4: SmartMate 8×8 + Mate UI + Headless asm.*"]
            T45["Task 4.5: Gate 4.A 終局驗收閘門"]
        end
        subgraph Phase4B["Phase 4B: 閉環運動學、干涉與動態剖面"]
            T46["Task 4.6: RCR + 60 FPS Soft-Target 拖曳 + SVD/QR"]
            T47["Task 4.7: 進階/機械結合 (Width/Limit/Gear/Screw)"]
            T48["Task 4.8: 雙階段沙盒干涉 + 間隙 (#0032960 烘焙)"]
            T49["Task 4.9: 多色 Stencil 剖面 + 平行軸慣性"]
            T410["Task 4.10: Gate 4.B 驗收閘門"]
        end
        subgraph Phase4C["Phase 4C: 子組裝、XCAF、OPFS 與壓測"]
            T411["Task 4.11: 多層子組裝 + Lightweight + 跨件 TNP (?)"]
            T412["Task 4.12: 組件陣列 + 爆炸圖 + BOM + 截圖自檢"]
            T413["Task 4.13: 最小 C++ XCAF Facade + .FCStd 組裝"]
            T414["Task 4.14: OPFS 快取/備份 + S 輪盤 + ParametricMapper"]
            T415["Task 4.15: Gate 4.C 150 實例壓測與總驗收"]
        end
        T361 --> T41
        T376 -.-> T41
        T41 --> T42 --> T43 --> T44 --> T45
        T45 --> T46 --> T47 --> T48 --> T49 --> T410
        T410 --> T411 --> T412 --> T413 --> T414 --> T415
    end
```

---

## 二、專案目錄與邊界定義 (Directory Boundaries)

```text
工作區根目錄/
├── GEMINI.md                            # 專案最高開發憲法 (鐵律一至鐵律五)
├── TESTING_CONSTITUTION.md              # 專案測試與品質審計最高憲法 (測試六大鐵律與全階段驗證矩陣)
├── docs/                                # 規劃與技術規格文件
│   ├── ARCHITECTURE_MAPPING.md          # 核心架構對照表與 API 字典檔
│   ├── MASTER_PLAN.md                   # 主開發計畫進度追蹤 (本檔)
│   └── tasks/                           # 17 份獨立子任務提示詞檔
│       ├── task-1.1-project-and-ui-shell.md
│       ├── task-1.2-dual-worker-occt-wasm.md
│       ├── ...
│       └── task-4.5-gate-4a-assembly-foundation-gate.md
│
├── FreeWebCad/                          # 【唯一前端工程目錄】所有前端程式碼與設定檔集中於此
│   ├── index.html
│   ├── package.json
│   ├── vite.config.ts
│   ├── tsconfig.json
│   ├── public/
│   │   ├── occ/                         # OpenCASCADE 7.6.2 客製 WASM 2 分塊 (part0~1.bin, 17.7 MB)
│   │   └── icons/
│   └── src/                             # 前端原始碼 (Strict TS, Zero-Any, 458 prod 檔 / 233,857 LOC)
│       ├── components/icons/            # 24x24 雙色等角 SVG 圖示庫 (7 檔)
│       ├── types/                       # 12 檔 (含 headless / headlessBridge / assembly)
│       ├── store/                       # 15 檔 (含 slices/ 10 檔與 useAssemblyStore)
│       ├── viewport/                    # 97 檔
│       ├── ui/                          # 111 檔 (含 HeadlessDebugDrawer 與 AssemblyRibbon 骨架)
│       ├── workers/                     # 173 檔 (cad/ 157 含 headless+profiler+shellSandbox, sketch/ 14, pool 2)
│       ├── io/                          # 14 檔 (fcstd / wcad / dxf / svg)
│       └── utils/                       # 26 檔 (含 headlessBrowserBridge 與 hotkeys)
│
└── FreeCAD-main/ (或 refs/FreeCAD/)     # 唯讀 C++ 演算法參考庫 (禁止編譯、禁止全局搜尋)
```

---

## 三、各階段里程碑驗收標準 (Milestone DoD)

1. **Phase 1 DoD (基礎架構建立)**：
   - `FreeWebCad/` 內 Vite + React 19 + Tailwind v4 + TypeScript Strict Mode 構建完成，`tsc --noEmit` 零錯誤。
   - Web Worker 透過 Comlink 成功加載 `FreeWebCad/public/occ/` 分塊 WASM，`OCCTScope` 能正確自動回收 C++ 記憶體，ShapeRegistry 快取有效。
   - Three.js 視埠可進行 SolidWorks 標準導覽（中鍵旋轉、Ctrl+中鍵平移、滾輪縮放），支援框選與 BVH 射線拾取面、邊、頂點。
   - 能夠以 `fflate` 解壓 `.FCStd`，解析 XML 四元數姿態並以 `BRepTools::Read` 還原形體網格。

2. **Phase 2 DoD (2D 參數化草圖)**：
   - 支援基準面與幾何面切換、正視於（Ctrl+8），具備直線、矩形、圓形、圓弧、槽口與建構線繪製能力。
   - `@salusoft89/planegcs` 於 Sketch Worker 內成功求解幾何約束（重合、水平/垂直、等長、平行、垂直、同心、相切、尺寸標註）。
   - 支援 SolidWorks 智慧型尺寸標註 UI 與欠定義頂點動態滑鼠拖曳（`SpecialTag = -1`）。
   - 具備 Power Trim 修剪、轉換實體圖元，以及外框與內部孔洞分類器（`makeWireFace.ts`），可產出乾淨之 `TopoDS_Face`。
   - 通過 Gate 2.E 終局驗收閘門（Task 2.25）：93 項 Playwright E2E 測試 100% PASS、分解輪廓真實 OCCT WASM 成面零洩漏。
   - 通過 Gate 2.F 終局放行閘門（Task 2.29）：102 項全量 Playwright E2E 測試 100% PASS、4 種槽口真實 OCCT WASM 成面與 1,000 次長跑零洩漏、單元測試 410/410 PASS、正式打包零錯誤，正式解鎖 Phase 3。
   - 通過 Gate 2.G 階段二終局總驗收閘門（Task 2.34）：跨模組聯合驗收測試套件 `gate2GPhase3Readiness.test.ts` 10/10 PASS，四大核心能力端到端閉環串聯（拓撲修復成面、全域變數公式求解、DXF/SVG 向量交換投影、3D 表面附著偏移與跨草圖投影）、Phase 3 介面契約完形預檢與 OCCTScope 長跑零洩漏 100% PASS，正式簽核解鎖 Task 3.1（參數化 DAG 特徵樹重算引擎）。

3. **Phase 3 DoD (3D 參數化特徵、圓錐曲線/B-Spline 與 DAG)**：
   - DAG 參數化重算引擎運作正常，支援特徵樹依賴拓撲更新與 Rollback 回溯棒交互。
   - 伸長填料 (Pad)、除料 (Pocket)、旋轉填料 (Revolve Boss)、除料 (Groove) 完整實作，並具備即時半透明黃色預覽網格。
   - 圓角 (Fillet)、倒角 (Chamfer)、薄殼 (Shell) 造型管線完成，且具備布林容錯與例外捕捉機制。
   - 線性/環狀陣列與鏡射變換實作完成，整合基於幾何不變量之 `TNPEngine`，有效防止拓撲命名跳號毀損下游特徵。
   - 支援圓錐曲線（橢圓、橢圓弧、雙曲線、雙曲弧、拋物線、拋物弧）與 B-Spline 自由曲線全棧貫通（資料契約、PlaneGCS WASM 約束與拖曳求解、視埠繪圖工具與屬性面板、複合編輯與 DXF/SVG 格式交換、3D 實體特徵成型與 TNP 拓撲保護）。
   - 通過 Gate 3.F 圓錐曲線與自由曲線終局品質驗收閘門（Task 3.42）：端到端 Playwright E2E 硬斷言測試 100% PASS、OCCT WASM 成邊成面長跑零洩漏、全量 5 大品質驗證閘門零錯誤，正式解鎖 Phase 4（Task 4.1）。

4. **Phase 4 DoD (組裝件機構與系統交付)**：
   - 組裝件支援 Component Instancing，不同實例共用同一 `TopoDS_Shape` 記憶體。
   - 支援重合、同軸心、平行、垂直、距離、角度標準結合 (Mates)，LM 數值求解器可即時計算機構動態拖曳連動。
   - 具備組裝件 AABB 碰撞快篩與 `BRepAlgoAPI_Common` 精確紅色干涉體積檢驗，以及動態剖面檢視。
   - 完整支援 SolidWorks 快捷鍵（`S`、`Space`、`Ctrl+8`、`D`）、OPFS 背景自動非同步防崩潰備份，通過全系統端到端驗收。

---

## 四、子任務進度總表 (Task Checklist)

| 狀態 | 任務編號 | 任務名稱與核心目標 | 指定模型 | 前置依賴 | 提示詞檔案路徑 |
| :---: | :--- | :--- | :---: | :---: | :--- |
| [x] | **Task 1.1** | 於 `FreeWebCad/` 初始化 Vite + React 19 + Tailwind v4 + TS Strict、C++ 參考隔離與 SolidWorks 五大分區 UI 殼層骨架 | `3.8 Low` | 無 | `docs/tasks/task-1.1-project-and-ui-shell.md` |
| [x] | **Task 1.2** | 雙 Worker 架構 + Comlink + `public/occ/` 分塊 WASM Loader + `OCCTScope` 記憶體回收器與 `ShapeRegistry` | `Argon` | Task 1.1 | `docs/tasks/task-1.2-dual-worker-occt-wasm.md` |
| [x] | **Task 1.3** | Three.js 視埠導覽、藍綠左右框選、`three-mesh-bvh` 點線面拾取與三層零拷貝網格管線 (`tesselate.ts`) | `3.8 High` | Task 1.2 | `docs/tasks/task-1.3-three-bvh-viewport.md` |
| [x] | **Task 1.4** | 第一層 `.FCStd` 無損解壓解析器（`fflate` + XML 四元數 + `.brp`）與 STEP / STL / DXF / `.wcad` 基礎匯出入 | `3.8 High` | Task 1.2, 1.3 | `docs/tasks/task-1.4-fcstd-step-stl-io.md` |
| [x] | **Task 1.5** | Phase 1 品質修補：真實 OCCT 測試底座、tesselate 拓撲唯一索引與釋放、FCStd Placement 還原、草圖型別收斂、座標系契約、視埠模型熱更新與正交投影 | `3.8 High` | Task 1.1, 1.2, 1.3, 1.4 | `docs/tasks/task-1.5-phase1-remediation.md` |
| [ ] | **Task 1.6** | Phase 1 品質驗證閘門：WASM 洩漏量測（陽性對照+長跑）、根形體 Location 判定、子圖元索引契約往返、OCCT 符號探測與字典補齊 (V1/V3/V4/V5 PASS；V2 待補 placed-body.FCStd 測資) | `3.8 High` | Task 1.5 | `docs/tasks/task-1.6-phase1-verification-gate.md` |
| [x] | **Task 2.1** | 基準面/實體平面 2D⇄3D 座標轉換、正視於機制與 2D 草圖圖元繪製 (Line, Rect, Circle, Arc, Slot, 建構線) | `3.8 High` | Task 1.3, 1.5 | `docs/tasks/task-2.1-sketch-plane-entities.md` |
| [x] | **Task 2.2** | `@salusoft89/planegcs` Sketch Worker 整合、約束映射與 DOF 衝突診斷 | `3.8 High` | Task 2.1 | `docs/tasks/task-2.2-planegcs-wasm-solver.md` |
| [x] | **Task 2.3** | SolidWorks 智慧型尺寸 (Smart Dimension) 自動判別標註 UI 與欠定義即時拖曳 (`SpecialTag = -1`) | `3.8 Low` | Task 2.2 | `docs/tasks/task-2.3-smart-dimension-drag.md` |
| [x] | **Task 2.4** | Power Trim 修剪、轉換實體圖元與封閉輪廓外框/內孔分類成面器 (`makeWireFace.ts`) | `3.8 High` | Task 2.2 | `docs/tasks/task-2.4-trim-offset-wireface.md` |
| [x] | **Task 2.5** | Phase 2 缺陷修補：修復 OCCTScope 真實 Embind 漏釋放根因、草圖型別二度收斂、SketchFeature 與 CAD Worker 成面閉環、自動/手動幾何約束 UI、支援基準面/實體面開草圖與 Ctrl+8 奇異點修復 | `3.8 High` | Task 2.4 | `docs/tasks/task-2.5-phase2-remediation.md` |
| [x] | **Task 2.6** | Phase 2 與 Task 1.6 聯合品質驗證閘門：OCCT 30,000次/5,000次長跑零洩漏、FCStd 子特徵去重、PlaneGCS 17種約束全覆蓋與1,000次壓測、草圖到CAD成面端到端 (G1/G3/G4 PASS；G2 待補 placed-body.FCStd 測資) | `3.8 High` | Task 1.6, Task 2.5 | `docs/tasks/task-2.6-phase2-verification-gate.md` |
| [x] | **Task 2.7** | SolidWorks 草圖圓角 (Fillet)、倒角 (Chamfer)、邊線延伸 (Extend)、分割 (Split)、PowerTrim 約束無損遷移與進階繪圖圖元集 (三點圓, 圓心弧, 相切弧, 正多邊形) | `3.8 High` | Task 2.5, 2.6 | `docs/tasks/task-2.7-sketch-fillet-chamfer-drawing.md` |
| [x] | **Task 2.8** | SolidWorks 草圖鏡射 (Mirror)、線性/環狀陣列 (Pattern)、共線巨集約束 (Collinear)、智慧尺寸表達式算式引擎與從動參考尺寸 (Driven Dimension) | `3.8 High` | Task 2.7 | `docs/tasks/task-2.8-sketch-mirror-pattern-math-dimension.md` |
| [x] | **Task 2.9** | SolidWorks 個別圖元自由度著色 (Per-entity DOF Coloring 黑/藍)、開放端點檢測高亮 (Highlight Open Vertices)、2D 自相交與重疊線段預檢器及 2D⇄3D 成面容差對齊 | `3.8 High` | Task 2.8 | `docs/tasks/task-2.9-sketch-diagnostics-dof-precheck.md` |
| [x] | **Task 2.10** | Zero Fake Snap 完形 (`ON_ENTITY` / `QUADRANT`)、倒角 `ANGLE_DISTANCE` 真實約束與 Gate 2.A 完整驗收測試 (17項 PlaneGCS WASM 幾何測試全數 PASS) | `3.8 High` | Task 2.9 | `docs/tasks/task-2.10-snap-chamfer-gate2a-remediation.md` |
| [x] | **Task 2.11** | 2D 雙軸矩陣線性陣列（`Rows × Columns`）生成樹拓撲、槽口 DOF/運動學測試、10種進階輪廓真實 OCCT WASM 成面驗證與 Gate 2.B 檢核全數放行 | `Argon` | Task 2.10 | `docs/tasks/task-2.11-pattern2d-slot-occt-gate2b-remediation.md` |
| [x] | **Task 2.12** | 一鍵拓撲清理兩階段安全確認預覽、Driven 切回 Driving 收斂預檢與 Gate 2.C UI/狀態完整測試 | `3.8 High` | Task 2.11 | `docs/tasks/task-2.12-cleanup-driven-ui-gate2c-remediation.md` |
| [x] | **Task 2.13** | 階段二終局聯合驗證閘門、複查清單 100% 簽核與文件同步（正式解鎖 Phase 3：Task 3.1） | `3.8 High` | Task 2.10, Task 2.11, Task 2.12 | `docs/tasks/task-2.13-phase2-final-precheck-gate.md` |
| [x] | **Task 2.14** | 約束資料契約擴充（`isActive` / `ARC_LENGTH` / `LOCK` / `BLOCK`）、Via Point 與 GCS 部分冗餘診斷核心加固 | `Argon` | Task 2.13 | `docs/tasks/task-2.14-constraint-types-viapoint-gcs-diagnostics.md` |
| [x] | **Task 2.15** | 求解診斷面板閉環（衝突／冗餘一鍵移除）、畫布幾何約束徽章與欠定義圖元選取 | `3.8 High` | Task 2.14 | `docs/tasks/task-2.15-solver-diagnostics-ui-constraint-badges.md` |
| [x] | **Task 2.16** | 草圖移動／旋轉／縮放變形工具（Move / Rotate / Scale）、合併曲線（Join Curves）與剪貼簿機制 | `3.8 High` | Task 2.15 | `docs/tasks/task-2.16-transform-tools-join-clipboard.md` |
| [x] | **Task 2.17** | 等距參數化驅動約束鏈、三點圓弧槽口、圓角矩形建構器與 DXF / `.wcad` 草圖往返補全 | `3.8 High` | Task 2.16 | `docs/tasks/task-2.17-offset-parametric-slot-roundedrect-io.md` |
| [x] | **Task 2.18** | 草圖驗證自動補重合（Auto-Repair Coincidences）、成面失敗圖元定位、格線／吸附開關與特徵樹顯隱連動 | `3.8 High` | Task 2.17 | `docs/tasks/task-2.18-validate-sketch-grid-snap-visibility.md` |
| [x] | **Task 2.19** | Gate 2.D 階段二終局大草圖效能基準（200+ 圖元）、WASM 長跑零洩漏驗證與文件同步（正式解鎖 Phase 3） | `Argon` | Task 2.14 ～ 2.18 | `docs/tasks/task-2.19-gate2d-benchmark-verification.md` |
| [x] | **Task 2.20** | Phase 2 2D 草圖全功能 Playwright 無頭 E2E 雙波實戰審計與差距分析報告（Audit-Only 56+37項） | `3.8 High` | Task 2.19 | `docs/tasks/task-2.20-playwright-sketch-e2e.md` |
| [x] | **Task 2.21** | PlaneGCS 求解器連通分量隔離、直徑尺寸契約與圓弧圓心拖曳運動學 | `Argon` | Task 2.20 | `docs/tasks/task-2.21-solver-isolation-and-diameter.md` |
| [x] | **Task 2.22** | 幾何產生器統一架構、中心矩形無衝突約束、槽口圖元拆解與圓弧圓心拾取/約束 | `Argon` | Task 2.21 | `docs/tasks/task-2.22-generators-unification-and-arc-center.md` |
| [x] | **Task 2.23** | Power Trim 智慧交點切割與自動重合、單擊最近邊修剪、圓弧圓角倒角與局部回滾防護 | `Argon` | Task 2.21, Task 2.22 | `docs/tasks/task-2.23-trim-coincident-and-curve-fillet.md` |
| [x] | **Task 2.24** | Even-Odd 封閉輪廓奇偶挖空著色、圓弧屬性面板、延伸工具介面顯露與狀態列穩定性 | `3.8 High` | Task 2.22, Task 2.23 | `docs/tasks/task-2.24-evenodd-shading-and-ui-exposure.md` |
| [x] | **Task 2.25** | Playwright 端對端測試強化、56項既有測試修復、37項延伸實測硬斷言化與 Gate 2.E 終局驗收 | `3.8 High` | Task 2.21, Task 2.22, Task 2.23, Task 2.24 | `docs/tasks/task-2.25-e2e-hardening-and-gate2e.md` |
| [x] | **Task 2.26** | 直線導引追蹤解耦、圓心弧順逆時針累積掃掠與修剪約束自動去重 | `Argon` | Task 2.25 | `docs/tasks/task-2.26-line-tracking-arc-winding-trim-dedup.md` |
| [x] | **Task 2.27** | 槽口滿秩約束拓撲、圓弧槽口獨立純量約束與三點圓弧槽口任意象限拱向 | `Argon` | Task 2.26 | `docs/tasks/task-2.27-slot-dof-rank-and-3pt-arc-slot.md` |
| [x] | **Task 2.28** | 智慧尺寸原點拾取、兩端點點選與圓心弧心標註支援 | `Argon` | Task 2.26, Task 2.27 | `docs/tasks/task-2.28-smart-dimension-point-origin-center.md` |
| [x] | **Task 2.29** | 姊妹圖元審計、真實 OCCT WASM 成面回歸與 Gate 2.F 終局放行 | `3.8 High` | Task 2.26, Task 2.27, Task 2.28 | `docs/tasks/task-2.29-sibling-audit-and-gate2f.md` |
| [x] | **Task 2.30** | 草圖拓撲強健度與自動修復（T-Junction 分割／過長延伸修剪／微短碎片熔接／3D 建模安全防護網） | `Argon` | Task 2.29 (Gate 2.F) | `docs/tasks/task-2.30-sketch-topology-auto-heal.md` |
| [x] | **Task 2.31** | 全域設計變數表、跨尺寸參數表達式引擎與動態公式依賴重算（參數化能力深化） | `Argon` | Task 2.30 | `docs/tasks/task-2.31-parametric-expression-engine.md` |
| [x] | **Task 2.32** | DXF R12/2000 進階幾何（Bulge 圓弧多段線）與 SVG 二維向量圖案雙向交換引擎（數據匯入/匯出能力） | `3.8 High` | Task 2.31 | `docs/tasks/task-2.32-dxf-svg-2d-exchange.md` |
| [x] | **Task 2.33** | 3D 實體表面草圖附著偏移、更改支撐面與跨草圖外部幾何投影（2D/3D 互動銜接） | `Argon` | Task 2.32 | `docs/tasks/task-2.33-3d-surface-attachment-and-projection.md` |
| [x] | **Task 2.34** | 階段二終局總驗收 Gate 2.G、Phase 3 介面預檢與文件同步（Phase 3 邁進） | `3.8 High` | Task 2.30 ～ 2.33 | `docs/tasks/task-2.34-gate2g-and-phase3-precheck.md` |
| [x] | **Task 3.1** | 參數化 DAG 特徵樹重算引擎、Rollback 回溯棒與 Undo/Redo 歷史快照架構 | `Argon` | Task 2.34 (Gate 2.G) | `docs/tasks/task-3.1-dag-engine-rollback.md` |
| [x] | **Task 3.2** | 伸長填料與除料 (Pad & Pocket) 及半透明黃色預覽網格管線 | `3.8 High` | Task 3.1 | `docs/tasks/task-3.2-pad-pocket-preview.md` |
| [x] | **Task 3.3** | 旋轉填料與除料 (Revolve Boss & Groove) | `3.8 High` | Task 3.2 | `docs/tasks/task-3.3-revolve-boss-groove.md` |
| [x] | **Task 3.4** | 修飾特徵：圓角 (Fillet)、倒角 (Chamfer)、薄殼掏空 (`MakeThickSolidByJoin`) 與失敗例外捕捉 | `3.8 High` | Task 3.2, 3.3 | `docs/tasks/task-3.4-fillet-chamfer-shell.md` |
| [x] | **Task 3.5** | 線性/環狀陣列、鏡射變換，以及基於 `TopoFingerprint` 幾何不變量之 TNP 拓撲命名保護引擎 (`TNPEngine.ts`) | `Argon` | Task 3.4 | `docs/tasks/task-3.5-pattern-mirror-tnp.md` |
| [x] | **Task 3.6** | 3D 特徵屬性面板 Immer 不可變回呼架構修復、ConfirmationCorner 全域委派閉環與基準面屬性面板（排除 P3-FAIL-01, P3-FAIL-02, P3-FAIL-06） | `3.8 High` | Task 3.5 | `docs/tasks/task-3.6-property-manager-immer-and-datum-plane.md` |
| [x] | **Task 3.7** | DAG `tipFeatureId` 實體指針隔離、除料兩側對稱 (`MID_PLANE`) 補齊與 Worker TNP 拓撲重定位回寫閉環（排除 P3-FAIL-03, P3-FAIL-04, P3-FAIL-07） | `Argon` | Task 3.6 | `docs/tasks/task-3.7-tip-solid-pocket-midplane-tnp-sync.md` |
| [x] | **Task 3.8** | 特徵管理設計樹（`FeatureManagerTree`）3D 實體特徵雙擊再編輯與原位參數回填閉環（排除 P3-FAIL-05） | `3.8 High` | Task 3.6, Task 3.7 | `docs/tasks/task-3.8-feature-tree-edit-3d-features.md` |
| [x] | **Task 3.9** | Phase 3 Playwright E2E 全量回歸測試強化與 Gate 3.A 終局放行驗收（20/20 E2E 硬斷言 PASS，解鎖 Phase 4） | `3.8 High` | Task 3.6, Task 3.7, Task 3.8 | `docs/tasks/task-3.9-phase3-e2e-hardening-and-gate3a.md` |
| [x] | **Task 3.10** | Phase 1～3 維度一「底層幾何」深度審計（Vitest + OCCT Wasm B-Rep 拓撲 + PlaneGCS 雅可比矩陣滿秩檢測，問題統一寫入 `UNIFIED_FAILURE_REGISTER.md`） | `Argon` | Task 3.9 | `docs/tasks/task-3.10-audit-geometry-occt-jacobian.md` |
| [x] | **Task 3.11** | Phase 1～3 維度二「前端語法與靜態架構」深度審計（TSC + Vite Build + 靜態型別安全、模組依賴與雙執行緒契約檢測，問題統一寫入 `UNIFIED_FAILURE_REGISTER.md`） | `3.8 High` | Task 3.9 | `docs/tasks/task-3.11-audit-syntax-tsc-vite-architecture.md` |
| [x] | **Task 3.12** | Phase 1～3 維度三「互動導航」深度審計（Playwright E2E 瀏覽器 DOM 渲染、UI 點擊與事件回呼全鏈路檢測，問題統一寫入 `UNIFIED_FAILURE_REGISTER.md`） | `3.8 High` | Task 3.9 | `docs/tasks/task-3.12-audit-interactive-navigation-e2e.md` |
| [x] | **Task 3.13** | Phase 1～3 維度四「視埠視覺」深度審計（Playwright Snapshot 3D Canvas 像素著色、模型破面與矩陣偏差檢測，問題統一寫入 `UNIFIED_FAILURE_REGISTER.md`） | `3.8 High` | Task 3.9 | `docs/tasks/task-3.13-audit-viewport-visual-snapshot-mesh.md` |
| [x] | **Task 3.14** | Phase 1～3 維度五「極端邊界」深度審計（CDP Heap Profiling 高頻重算零洩漏與極端畸形輸入 Fuzzing 不白屏檢測，問題統一寫入 `UNIFIED_FAILURE_REGISTER.md`） | `Argon` | Task 3.9 | `docs/tasks/task-3.14-audit-cdp-heap-profiling-and-fuzzing.md` |
| [x] | **Task 3.15** | Phase 1～3 五維度統一問題根因分析（RCA）與 `Task 3.16 ～ Task 3.20` 修補方案排程生成 | `Argon` | Task 3.10 ～ 3.14 | `docs/tasks/task-3.15-unified-failure-analysis-and-remediation-plan.md` |
| [x] | **Task 3.16** | 底層幾何、PlaneGCS 運動學求解與 OCCT B-Rep / TNP 拓撲缺陷修補（解決 P13-GEOM-01~05, NAV-01, BOUND-04 共 7 項問題） | `Argon` | Task 3.15 | `docs/tasks/task-3.16-geometry-planegcs-brep-tnp-remediation.md` |
| [x] | **Task 3.17** | 前端語法架構契約、SolidWorks UI/導航回呼與次級工具委派修補（解決 P13-SYNTAX-02~05, 07, 08 與 P13-NAV-02~08 共 13 項問題） | `3.8 High` | Task 3.15, Task 3.16 | `docs/tasks/task-3.17-syntax-architecture-ui-navigation-remediation.md` |
| [x] | **Task 3.18** | 3D 視埠視覺著色、預覽材質深度排序、曲線細分水密與 2D 原點 Gizmo 修補（解決 P13-VIS-01~04 共 4 項問題） | `3.8 High` | Task 3.16, Task 3.17 | `docs/tasks/task-3.18-viewport-visual-material-tesselation-remediation.md` |
| [x] | **Task 3.19** | 三維記憶體零洩漏加固、DAGEngine 特徵容錯防破面與極端邊界數值護欄（解決 P13-SYNTAX-01, 06, P13-BOUND-01~03, 05 共 6 項問題） | `Argon` | Task 3.16, Task 3.17, Task 3.18 | `docs/tasks/task-3.19-memory-lifecycle-dag-fault-tolerance-fuzzing-remediation.md` |
| [x] | **Task 3.20** | Gate 3.B 階段一至階段三五維度審計測試全數轉正（Hard Assertions 100% PASS）與終局放行簽核（正式解鎖 Phase 4：Task 4.1） | `3.8 High` | Task 3.16 ～ Task 3.19 | `docs/tasks/task-3.20-gate-3b-unified-five-dimension-verification.md` |
| [x] | **Task 3.21** | SolidWorks 滑鼠導覽控制器翻新（中鍵游標表面支點旋轉、相機姿態解鎖、滾輪縮放與平移手感對齊） | `3.8 High` | Task 3.20 (Gate 3.B) | `docs/tasks/task-3.21-solidworks-navigation-controller-refactor.md` |
| [x] | **Task 3.22** | 3D 實體表面草圖附著與選取閉環修復（微移容差保護、面選取懸浮迷你工具列與一鍵開草圖） | `3.8 High` | Task 3.21 | `docs/tasks/task-3.22-solid-face-sketch-attachment-selection.md` |
| [x] | **Task 3.23** | 草圖特徵成型後殘留網格/底圖隱藏與視埠渲染樣式清理（消除 Extrude 後藍底殘影、特徵吸收自動隱藏草圖） | `3.8 High` | Task 3.22 | `docs/tasks/task-3.23-sketch-profile-mesh-cleanup-and-overlay-fix.md` |
| [x] | **Task 3.24** | 基準面特徵大升級（表面平移 Offset、繞邊/軸旋轉 Angle、兩面中間面 MidPlane、3D 視埠幾何渲染與即時預覽） | `3.8 High` | Task 3.23 | `docs/tasks/task-3.24-datum-plane-advanced-offset-angle-midplane.md` |
| [x] | **Task 3.25** | Gate 3.C 手動測試回歸驗證與終局品質放行閘門（四項手動缺陷端到端 E2E 自動化防禦與全流程驗收） | `3.8 High` | Task 3.21 ～ Task 3.24 | `docs/tasks/task-3.25-gate-3c-manual-issues-verification-gate.md` |
| [x] | **Task 3.26** | 3D 實體表面選取與 BVH 索引錯位修復（three-mesh-bvh `indirect: true` 索引保護、整面持續天藍亮顯與拓撲共面校正） | `3.8 High` | Task 3.25 (Gate 3.C) | `docs/tasks/task-3.26-bvh-indirect-face-selection-and-highlight.md` |
| [x] | **Task 3.27** | 特徵樹回溯棒（Rollback Bar）SolidWorks 式即時拖曳互動與 DAG 狀態同步修復 | `3.8 High` | Task 3.25 (Gate 3.C) | `docs/tasks/task-3.27-rollback-bar-drag-and-dag-sync.md` |
| [x] | **Task 3.28** | 前置草圖編輯確認與全域參數變更後之全鏈路 DAG 下游 3D 特徵聯動更新修復 | `Argon` | Task 3.25 (Gate 3.C) | `docs/tasks/task-3.28-sketch-edit-downstream-3d-dag-recompute.md` |
| [x] | **Task 3.29** | Gate 3.D 手動測試三大缺陷端到端回歸驗收與終局品質放行閘門（解鎖 Phase 4） | `3.8 High` | Task 3.26 ～ Task 3.28 | `docs/tasks/task-3.29-gate-3d-manual-defects-e2e-verification-gate.md` |
| [x] | **Task 3.30** | 3D 視埠拾取、真實子圖元幾何指紋、背面遮擋測試與 TNP 信心門檻加固 | `Argon` | Task 3.29 (Gate 3.D) | `docs/tasks/task-3.30-3d-picking-tnp-fingerprint-and-occlusion.md` |
| [x] | **Task 3.31** | 3D 特徵工具體分離 (`featureToolRegistry`) 與陣列/鏡射全面升級（特定特徵/方向2/跳過實例/自訂軸/獨立實體） | `Argon` | Task 3.30 | `docs/tasks/task-3.31-3d-pattern-tool-body-and-multidir.md` |
| [x] | **Task 3.32** | STEP/WCAD 匯入閉環、多本體重算、DAG 特徵失敗顯式回報與成面安全防護 | `Argon` | Task 3.31 | `docs/tasks/task-3.32-step-wcad-import-dag-error-and-wireface-guard.md` |
| [x] | **Task 3.33** | 3D 實體建模深化（無開口封閉薄殼、曲線旋轉軸/跨軸檢查、動態貫穿與倒角圓角增強） | `Argon` | Task 3.32 | `docs/tasks/task-3.33-3d-shell-revolve-pocket-chamfer-fillet-deepening.md` |
| [x] | **Task 3.34** | 2D 草圖複合推論鎖點、統一解析度命中測試、首尺寸等比縮放與標註防呆 | `3.8 High` | Task 3.33 | `docs/tasks/task-3.34-2d-dual-snap-hit-test-and-first-dim-scale.md` |
| [x] | **Task 3.35** | 2D 草圖複合曲線編輯工具鏈全面升級（等距線弧拓撲鏈、非相交圓弧圓角、`SLOT` 修剪分割與鏡射/陣列約束） | `Argon` | Task 3.34 | `docs/tasks/task-3.35-2d-offset-chain-curve-fillet-slot-trim-mirror.md` |
| [x] | **Task 3.36** | Gate 3.E 雙報告全數問題端到端回歸驗收與終局品質放行閘門（解鎖 Phase 4） | `3.8 High` | Task 3.30 ～ Task 3.35 | `docs/tasks/task-3.36-gate-3e-full-audit-remediation-verification-gate.md` |
| [x] | **Task 3.37** | 2D 圓錐曲線與 B-Spline 圖元資料契約、空間幾何投影與 OCCT WASM 幾何成邊成面核心 | `Argon` | Task 3.36 (Gate 3.E) | `docs/tasks/task-3.37-conics-bspline-geometry-and-occt-wireface.md` |
| [x] | **Task 3.38** | PlaneGCS 二維圓錐曲線與 B-Spline 約束求解映射、運動學拖曳與自由度分析器加固 | `Argon` | Task 3.37 | `docs/tasks/task-3.38-conics-bspline-planegcs-constraints-and-dof.md` |
| [x] | **Task 3.39** | 視埠繪製工具庫、動態橡皮筋預覽、幾何推論鎖點與專屬屬性面板 | `3.8 High` | Task 3.38 | `docs/tasks/task-3.39-conics-bspline-drawing-tools-and-ui.md` |
| [x] | **Task 3.40** | 草圖複合編輯工具升級（修剪、分割、等距、鏡射、陣列）與 DXF / SVG 進階格式交換 | `Argon` | Task 3.39 | `docs/tasks/task-3.40-conics-bspline-trim-offset-and-dxf-svg-io.md` |
| [x] | **Task 3.41** | 3D 參數化特徵與 DAG 重算全鏈路整合（Pad、Pocket、Revolve、Shell、TNP 拓撲命名保護） | `Argon` | Task 3.40 | `docs/tasks/task-3.41-conics-bspline-3d-features-dag-and-tnp.md` |
| [x] | **Task 3.42** | Gate 3.F 圓錐曲線與自由曲線全量驗收閘門（端到端 Playwright E2E 硬斷言、品質閘門與解鎖 Phase 4） | `3.8 High` | Task 3.37 ～ Task 3.41 | `docs/tasks/task-3.42-gate-3f-conics-bspline-verification-gate.md` |
| [x] | **Task 3.43** | 3D 陣列/鏡射合併結果同域面統一 (`UnifySameDomain`) 與 2D 圓錐曲線/B-Spline 選取及互動全鏈路修復（解決實測問題 1/2 與舉一反三 10 項缺陷） | `Argon` | Task 3.42 (Gate 3.F) | `docs/tasks/task-3.43-3d-pattern-mirror-unify-and-2d-conics-bspline-selection-remediation.md` |
| [x] | **Task 3.44** | 參考基準幾何擴充：獨立基準軸 (`DatumLine`)、基準點 (`DatumPoint`) 與局部座標系 (`CoordinateSystem`) | `Argon` | Task 3.43 | `docs/tasks/task-3.44-datum-line-point-coordinate-system-and-reference-geometry.md` |
| [x] | **Task 3.45** | 工程標準螺紋孔精靈 (`Hole`)：沉頭孔、皿頭孔、ISO 公制螺紋表 (M2~M24) 與鑽孔尖角 | `Argon` | Task 3.44 | `docs/tasks/task-3.45-hole-wizard-counterbore-countersink-thread.md` |
| [x] | **Task 3.46** | 路徑掃掠增料與除料 (`AdditivePipe` / `SubtractivePipe` / `SWEEP`) | `Argon` | Task 3.44, Task 3.45 | `docs/tasks/task-3.46-sweep-additive-subtractive-pipe.md` |
| [x] | **Task 3.47** | 多截面放樣增料與除料 (`AdditiveLoft` / `SubtractiveLoft` / `LOFT`) | `Argon` | Task 3.44, Task 3.46 | `docs/tasks/task-3.47-loft-additive-subtractive-thrusections.md` |
| [x] | **Task 3.48** | 獨立拔模斜度 (`Draft`)、加強肋 (`Rib`) 與多實體布林特徵 (`PartDesign::Boolean`) | `Argon` | Task 3.44, Task 3.47 | `docs/tasks/task-3.48-standalone-draft-rib-and-partdesign-boolean.md` |
| [x] | **Task 3.49** | 3D 互動變換拖曳手柄 (`TransformDraggerGizmo`) 與實體移動旋轉 (`MOVE_BODY`) | `Argon` | Task 3.44, Task 3.48 | `docs/tasks/task-3.49-3d-transform-dragger-gizmo-interactive-manipulation.md` |
| [x] | **Task 3.50** | Gate 3.G 終局品質驗收閘門（實測缺陷修復與進階 PartDesign 全量單元/WASM/E2E 驗收套件） | `3.8 High` | Task 3.43 ～ Task 3.49 | `docs/tasks/task-3.50-gate-3g-advanced-partdesign-and-remediation-verification-gate.md` |
| [x] | **Task 3.51** | 丙級立體製圖 15200-1060308 全 UI 模擬 E2E 實測缺陷修復與舉一反三全庫加固 | `Argon` | Task 3.50 (Gate 3.G) | `docs/tasks/task-3.51-exam-308-ui-e2e-bug-remediation.md` |
| [x] | **Task 3.52** | 變化半徑圓角（Variable Radius Fillet：`R_start → R_end` 與多站點 `(u, R)` 漸變圓角及 3D 站點標記） | `Argon` | Task 3.50, Task 3.51 | `docs/tasks/task-3.52-variable-radius-fillet.md` |
| [x] | **Task 3.53** | 3D 螺旋曲線（Helix Curve：等距/錐度/變螺距）與實體螺紋掃掠（`SWEEP` `AUXILIARY_SPINE` 防扭轉切割與凸牙） | `Argon` | Task 3.44, Task 3.46, Task 3.52 | `docs/tasks/task-3.53-helix-curve-and-helical-thread-sweep.md` |
| [x] | **Task 3.54** | 曲面建模基礎架構（實體＋曲面雙本體共存）與 5 大建立特徵（Filling / GeomFill Coons / Offset / 拉伸 / 旋轉曲面） | `Argon` | Task 3.50, Task 3.51 | `docs/tasks/task-3.54-surface-foundation-filling-geomfill-offset.md` |
| [x] | **Task 3.55** | 曲面編修與實曲混合（Extend / Trim / Sew 轉實體 / Thicken 加厚 / Cut with Surface / Replace Face 替換面） | `Argon` | Task 3.54 | `docs/tasks/task-3.55-surface-edit-sew-thicken-cut-and-replace-face.md` |
| [x] | **Task 3.56** | Gate 3.H 終局品質驗收閘門（變化半徑圓角、螺旋螺紋掃掠與自由曲面混合建模全量 Playwright E2E 與五維品質閘門） | `3.8 High` | Task 3.52 ～ Task 3.55 | `docs/tasks/task-3.56-gate-3h-surface-varfillet-helix-verification-gate.md` |
| [x] | **Task 3.57** | 實體分割、切片分離與布林碎片化 (`SPLIT_BODY`：`BRepAlgoAPI_Splitter_1` / `BRepAlgoAPI_BuilderAlgo_1` 多本體與交集拆解) | `Argon` | Task 3.56 (Gate 3.H) | `docs/tasks/task-3.57-solid-split-slice-and-boolean-fragments.md` |
| [x] | **Task 3.58** | 進階分模線與雙向／階梯拔模 (`PARTING_LINE_DRAFT` / `STEP_DRAFT`：`BRepFeat_SplitShape_2` 分割側壁 + 局部錨定中性面雙向拔模) | `Argon` | Task 3.48, Task 3.57 | `docs/tasks/task-3.58-parting-line-and-step-draft.md` |
| [x] | **Task 3.59** | 2D 草圖向量文字與曲線路徑排字 (`SKETCH_TEXT` / `DrawSketchHandlerText`：純 TS 工程字庫與 `.ttf` 解析，含孔島閉合與 `PAD`/`POCKET` 凹凸字) | `Argon` | Task 3.56 (Gate 3.H) | `docs/tasks/task-3.59-sketch-text-shapestring-vector-generator.md` |
| [x] | **Task 3.60** | 曲面包覆與浮雕／蝕刻 (`EMBOSS_WRAP`：解析柱/錐面等弧長展開 UV 映射＋自由曲面法向投影與徑向浮雕/蝕刻) | `Argon` | Task 3.54, Task 3.55, Task 3.59 | `docs/tasks/task-3.60-surface-wrap-and-emboss-deboss.md` |
| [x] | **Task 3.61** | Gate 3.I 終局品質驗收閘門（實體分割、分模線階梯拔模、草圖文字與曲面包覆浮雕全量 E2E 與五維品質閘門） | `3.8 High` | Task 3.57 ～ Task 3.60 | `docs/tasks/task-3.61-gate-3i-split-draft-text-emboss-verification-gate.md` |
| [x] | **Task 3.62** | 丙級立體製圖 `308-1` 全 UI 實作卡點與技術債系統性清零修復（`POCKET` 拔模、已消耗工具過濾、草圖 `0.75°` 鎖點與開關、旋轉軸推論、標準視角快顯、共面碎片清理） | `Argon` | Task 3.61 (Gate 3.I) | `docs/tasks/task-3.62-exam-308-1-operational-debt-remediation.md` |
| [x] | **Task 3.63** | 丙級立體製圖 `308-2` 放樣共面微偏移防呆與草圖圓弧鎖點修復 | `Argon` | Task 3.62 | `docs/tasks/task-3.63-exam-308-2-loft-coplanar-and-arc-snap-remediation.md` |
| [x] | **Task 3.64** | 丙級立體製圖 `302-1` 放樣預設順序、狀態列重算提示與向量文字聯集核心修復 | `Argon` | Task 3.63 | `docs/tasks/task-3.64-exam-302-1-ui-and-kernel-remediation.md` |
| [x] | **Task 3.65** | 丙級立體製圖 `308-3` 上蓋拔模預覽閉環、圓角退讓與 ThinShell/Text 邊界修復 | `Argon` | Task 3.64 | `docs/tasks/task-3.65-exam-308-3-remediation.md` |
| [x] | **Task 3.66** | Task 3.62～3.65 遺留風險系統性清零修復（`302-1` E2E 去繞道標準順序、`Loft` 未消耗截面全選、`3POINT` 約束守衛、多字元文字 Fuse 效能與 RPC 防超時、`makeFilletChamfer`/`makeLoft` 契約加固） | `Argon` | Task 3.65 | `docs/tasks/task-3.66-residual-risk-remediation.md` |
| [x] | **Task 3.67** | 系統級效能優化與測試分層提速計畫（OCCT 壓測分層 `test:occt:stress`、`fuseShapes` 實證基準、`fullUiCadHelper` 動態穩定 + Node Ground Truth、`PropertyManager` 預覽 150ms 防抖） | `Argon` | Task 3.66 | `docs/tasks/task-3.67-performance-and-test-tiering.md` |
| [x] | **Task 3.68** | Playwright 無頭瀏覽器啟用實體 GPU 硬體加速（取代 SwiftShader）並解除 `302-1` Stage 2 Fillet R5 (`___cxa_is_pointer_type`) 阻塞完成全 UI 驗收 | `Argon` | Task 3.67 | `docs/tasks/task-3.68-gpu-webgl-and-302-1-fillet-unblock.md` |
| [x] | **Task 3.69** | 伸長填料 (`PAD`) 與伸長除料 (`POCKET`) 一步到位結束條件：「成形到一面 (`UP_TO_SURFACE`)」與「到曲面平移處 (`OFFSET_FROM_SURFACE`，支援法向等距／沿伸長方向平移與即時預覽)」 | `Argon` | Task 3.68 | `docs/tasks/task-3.69-pad-pocket-up-to-surface-offset.md` |
| [x] | **Task 3.70** | OCCT WASM C++ RTTI 例外橋接、4 階段分治子殼層 + `ComputedSurface` + G1 融合 + `XSAlgo` 混合圓角重建、多面偏移與實曲差集修復及開放草圖 DAG 快取（攻克 `301-1` Stage 1 `8` 面 / Stage 2 `31` 面 / Stage 3 `50` 面全數硬閘門） | `Argon` | Task 3.68, Task 3.69 | `docs/tasks/task-3.70-chfi3d-exception-bridge-and-hybrid-fillet-recovery.md` |
| [ ] | **Task 3.71** | `301-1` 實戰發現之 3D 視埠選取穩定性與屬性面板交互修復（切換 `selectionMode` 停用 `zoomToFit`、多子圖元模式禁 `isDatumHit` 清空、`Boolean` 排除 `CUT_WITH_SURFACE` 原始體、`VARIABLE` 圓角選邊前切換相切傳播） | `3.8 High` | Task 3.70 | `docs/tasks/task-3.71-exam-301-1-ui-ergonomics-remediation.md` |
| [x] | **Task 3.72** | OCCT 防禦性強化階段一（P0）：STEP 匯入健檢（`BRepCheck_Analyzer`）、`ShapeFix_Shape_2` 自動修復、開放殼層漸進容差縫合轉實體與健康度狀態回報 | `Argon` | Task 3.70 | `docs/tasks/task-3.72-step-import-healing-pipeline.md` |
| [x] | **Task 3.73** | OCCT 防禦性強化階段二（P1）：附著表面 `POCKET` 起點微偏移（不改盲孔底深）、圓角／倒角前置 `UnifySameDomain` 與邊線重映射、倒角分批降級與條件式 `SetGlue` 守衛評估 | `Argon` | Task 3.72 | `docs/tasks/task-3.73-boolean-coplanar-and-chamfer-resilience.md` |
| [x] | **Task 3.74** | OCCT 防禦性強化階段三（P1）：`buildSubShapeIndex` $O(N)$ 雙軌加速（維持 0-based 順序契約）、同步驟索引快取重用與預覽／非追蹤路徑 `SetToFillHistory(false)` 瘦身 | `Argon` | Task 3.73 | `docs/tasks/task-3.74-subshape-index-acceleration-and-history-slimming.md` |
| [x] | **Task 3.75** | OCCT 防禦性強化階段四（P2）：TNP 運算演變歷史優先尋回層（`Modified`/`Generated`/`IsDeleted`）與全面移除 `DANGLING` 靜默舊索引 fallback（報錯並保留上游健康實體） | `Argon` | Task 3.74 | `docs/tasks/task-3.75-tnp-history-tracking-and-strict-dangling-guard.md` |
| [x] | **Task 3.76** | Gate 3.J 驗收閘門：階段一至階段四 OCCT 防禦性幾何強化與效能優化全量回歸驗收（STEP 匯入加工、共面除料倒角、大模型索引基準、`DANGLING` 隔離恢復與全考題零回歸） | `3.8 High` | Task 3.72 ～ Task 3.75 | `docs/tasks/task-3.76-gate-3j-occt-resilience-regression-gate.md` |
| [ ] | **Task 3.77** | OCCT 防禦性強化階段五（長期獨立評估軌）：客製化 OCCT WASM 升級（`SetFuzzyValue`、`ShapeFix_Wireframe`、`pthreads`/COOP-COEP 雙軌降級架構）技術評估報告與建置規格（不阻塞主線） | `3.8 High` | Task 3.76（獨立軌，不阻塞上線） | `docs/tasks/task-3.77-custom-occt-wasm-upgrade-evaluation.md` |
| [x] | **Task 3.78** | P0 Stage 1 — 多實體特徵作用域核心（`solidScopeEngine.ts`：`PAD`/`POCKET` Extract-Operate-Recombine 血統註冊）與單體 STEP / Binary STL 無洩漏匯出 | `Argon` | Task 3.76 | `docs/tasks/task-3.78-p0-stage1-solid-scope-and-export.md` |
| [x] | **Task 3.79** | P0 Stage 2 — 平面蝸線幾何核心（`makeSpiral.ts`：阿基米德／對數／漸開線三定律、Clamped $C^2$ B-Spline、多圈分段與等寬條帶）與無扭轉 `SWEEP` 連動 | `Argon` | Task 3.78 | `docs/tasks/task-3.79-p0-stage2-planar-spiral-and-sweep.md` |
| [x] | **Task 3.80** | P0 Stage 3 — 3D 空間投影曲線四模式核心（`makeProjectedCurve.ts`：平行／雙草圖交線／純 D1 BFGS-LM 法向投影／錐形透視）與 `SetMode_5` 曲面跟隨掃掠 | `Argon` | Task 3.79 | `docs/tasks/task-3.80-p0-stage3-projected-curve-and-sweep.md` |
| [x] | **Task 3.81** | P0 Stage 4 — 掃出曲面四路徑核心（`makeSurfaceSweep.ts`：Double-Reflection RMF＋Holonomy 補償、2-Rail 非等向縮放、G0 尖角圓角/斜接與開殼品質守衛） | `Argon` | Task 3.80 | `docs/tasks/task-3.81-p0-stage4-surface-sweep-rmf-and-dual-guide.md` |
| [x] | **Task 3.82** | P0 Stage 5 — 多路徑導引放樣（`LOFT` 擴充 / `SURFACE_LOFT`）與統一邊界曲面（`SURFACE_BOUNDARY`）核心（切比雪夫 Hermite、殘差場、虛擬帶狀面與算力守門員） | `Argon` | Task 3.81 | `docs/tasks/task-3.82-p0-stage5-multi-guide-loft-and-boundary-surface.md` |
| [x] | **Task 3.83** | P0 Stage 6 — 圓角頂點縮進七階段混合重建核心（`makeSetbackFillet.ts`：自然停止距離預檢、無 `GeomProjLib` 阻尼 LM UV 與 G1 橋接邊、2N `MakeFilling` 與四邊形備援） | `Argon` | Task 3.82 | `docs/tasks/task-3.83-p0-stage6-setback-vertex-blend-fillet.md` |
| [x] | **Task 3.84** | 多實體 Feature Scope 全特徵擴充（`HOLE`/`REVOLVE`/`GROOVE`/`SWEEP`/`LOFT`/`RIB`/陣列鏡射）與單體 STEP / STL 零拷貝匯出 RPC | `Argon` | Task 3.78, Task 3.83 | `docs/tasks/task-3.84-feature-scope-expansion-and-solid-export-rpc.md` |
| [x] | **Task 3.85** | P0 曲線／進階曲面／頂點縮進之 Worker 指紋依賴圖、TNP 修復回寫、降載黃色即時預覽與 `tesselate.ts` 安全重網格化閉環 | `Argon` | Task 3.84 | `docs/tasks/task-3.85-worker-preview-tnp-repair-and-tesselate-safety.md` |
| [x] | **Task 3.86** | 多實體 Scope／單體右鍵匯出與圓角頂點縮進（Setback `VERTEX` 選取與參數表單）前端 UI 及 Three.js 視埠互動閉環 | `3.8 High` | Task 3.85 | `docs/tasks/task-3.86-ui-viewport-solid-scope-export-and-setback-fillet.md` |
| [x] | **Task 3.87** | 平面蝸線、3D 空間投影曲線（含 Scribe 刻劃線）與掃掠路徑選取器前端 UI 及視埠 `CURVE` 拾取閉環 | `3.8 High` | Task 3.85 | `docs/tasks/task-3.87-ui-viewport-spiral-projected-curve-and-scribe.md` |
| [x] | **Task 3.88** | 掃出／放樣／邊界曲面、多導引放樣前端 UI 及開殼曲面 `THREE.DoubleSide` 正反面微染色視埠渲染 | `3.8 High` | Task 3.85 | `docs/tasks/task-3.88-ui-viewport-advanced-surface-sweep-loft-boundary.md` |
| [x] | **Task 3.89** | Gate 3.K 終局品質驗收閘門（P0 Stage 1～6 全量 UI E2E 硬斷言、STEP 往返閉環、五大自我檢查閘門與既有考題零回歸簽核） | `3.8 High` | Task 3.86 ～ Task 3.88 | `docs/tasks/task-3.89-gate-3k-p0-full-ui-and-five-dimension-gate.md` |
| [x] | **Task 3.90** | P1 Stage 1 — 共用草圖輪廓解析核心（`ContourResolver` 2D 交點/T 型切分、Half-Edge 最小面域、Bullseye 巢狀與 `selectedContours` 契約） | `Argon` | Task 3.89 | `docs/tasks/task-3.90-p1-stage1-contour-resolver-core.md` |
| [x] | **Task 3.91** | P3 Stage 1 — 非破壞性批次布林引擎（`SetNonDestructive`/`batchBooleanShapes`/`Glue` 守衛）與全域自適應解析法線細分核心（`faceRanges`/`edgeRanges`/`cleanShapeTriangulation`） | `Argon` | Task 3.90 | `docs/tasks/task-3.91-p3-stage1-batch-boolean-and-adaptive-tesselate.md` |
| [x] | **Task 3.92** | P1 Stage 2 — 共用草圖多輪廓選取接入 3D 特徵管線與 DAG（`contourResolver2D.ts`、`makeWireFace.ts` 橋接、`Pad`/`Pocket`/`Revolve`/`Groove` 與 `resolveSketchContours` RPC） | `Argon` | Task 3.90 | `docs/tasks/task-3.92-p1-stage2-contour-selection-3d-features-and-dag.md` |
| [x] | **Task 3.93** | P1 Stage 3 — 選擇輪廓（`SelectedContoursSection`）前端屬性面板、視埠 2D/3D 區域懸停點選覆蓋與特徵樹共用草圖重用閉環 | `3.8 High` | Task 3.92 | `docs/tasks/task-3.93-p1-stage3-selected-contours-ui-and-viewport-picking.md` |
| [x] | **Task 3.94** | P3 Stage 2 — Three.js 視埠 BVH 拾取加速（`firstHitOnly` + $O(\log F)$ `ranges` 反查）、$O(1)$ 區間切片高亮與 VRAM 零洩漏治理 | `3.8 High` | Task 3.91 | `docs/tasks/task-3.94-p3-stage2-viewport-bvh-firsthit-and-vram-governance.md` |
| [x] | **Task 3.95** | P3 Stage 3 — DAG 重算網格快取跳過、預覽畫質降載（`PREVIEW`/`QUALITY`）、非活躍歷史網格清理與四階段 TNP 演變映射 | `Argon` | Task 3.91, Task 3.92 | `docs/tasks/task-3.95-p3-stage3-dag-cache-preview-downgrade-and-tnp-evolution.md` |
| [x] | **Task 3.96** | P3 Stage 4 — OCCT WASM 平行分塊啟動加速、Cache Storage 快取、高水位記憶體監測與搶佔式雙 Worker 熱回收重水合 | `Argon` | Task 3.95 | `docs/tasks/task-3.96-p3-stage4-parallel-wasm-loader-and-worker-hot-recycle.md` |
| [ ] | **Task 3.97** | Gate 3.L — 共用草圖輪廓解析與 OCCT/視埠五大效能引擎終局品質驗收閘門（測試檔 `e2e/contour-resolver-and-perf-gate3l.spec.ts` 已就緒，待正式簽核） | `3.8 High` | Task 3.93, Task 3.94, Task 3.96 | `docs/tasks/task-3.97-gate-3l-contour-resolver-and-perf-verification-gate.md` |
| [x] | **Task 4.1** | **[Phase 4A]** 組合件資料契約、自包含 `.wcasm` ZIP（`fflate` SHA-256 去重）、三色 DFS 循環參照阻斷與 `useAssemblyStore` 狀態擴充 | `3.8 High` | Gate 3.K / Headless Phase 5 | `docs/tasks/task-4.1-assembly-data-wcasm-store.md` |
| [x] | **Task 4.2** | **[Phase 4A]** 方案 A 共享 `BufferGeometry`+`MeshBVH` `AssemblyRenderer`、OCCT 7.6.2 `PartShapeCache`（`TopLoc_Location`）、`InsertComponentDialog` 與 `AssemblyManagerTree` | `3.8 High` | Task 4.1 | `docs/tasks/task-4.2-assembly-renderer-part-cache-ui.md` |
| [x] | **Task 4.3** | **[Phase 4A]** 零 WASM `Assembly Solver Worker`（8 大標準結合、雙重縮放 $\mathbb{R}^3 \times SO(3)$ LM、無環解析快解、SVD 左零空間衝突見證與列主元 QR 診斷） | `Argon` | Task 4.2 | `docs/tasks/task-4.3-assembly-solver-worker-6dof.md` |
| [x] | **Task 4.4** | **[Phase 4A]** SmartMate 8×8 對稱決策矩陣、`MatePopupToolbar`（含 `Tab` 翻轉）、`MatePropertyManager` 與 Headless `window.fwcHeadless.asm.*` 交易式 API | `3.8 High` | Task 4.3 | `docs/tasks/task-4.4-smartmate-ui-headless-asm.md` |
| [x] | **Task 4.5** | **[Phase 4A]** Gate 4.A — 組合件基礎架構端到端 Playwright E2E（栓孔結合、衝突回滾、20 實例 `.wcasm` 往返）與五大自我檢查閘門簽核 | `3.8 High` | Task 4.1 ～ Task 4.4 | `docs/tasks/task-4.5-gate-4a-assembly-foundation-gate.md` |
| [x] | **Task 4.6** | **[Phase 4B]** 連通分量拆解、剛體叢集約簡（RCR）、60 FPS Soft-Target 拖曳（Warm-Start / 子步 / 死點阻尼）與衝突高亮診斷 UI | `Argon` | Task 4.5 (Gate 4.A) | `docs/tasks/task-4.6-rcr-soft-drag-conflict-ui.md` |
| [x] | **Task 4.7** | **[Phase 4B]** 進階與機械結合（`Width` / `Symmetric` / `Limit Distance & Angle` / `Gear` / `Screw` 含 Phase Unwrapping） | `Argon` | Task 4.6 | `docs/tasks/task-4.7-advanced-mechanical-mates.md` |
| [x] | **Task 4.8** | **[Phase 4B]** 雙階段干涉檢驗（AABB+OBB+BVH → Sandbox Worker `BRepAlgoAPI_Common` + 4 層貼合濾網 + Watchdog 硬擊殺）與烘焙相對變換間隙分析（OCCT `#0032960`） | `3.8 High` | Task 4.7 | `docs/tasks/task-4.8-sandbox-interference-and-clearance.md` |
| [x] | **Task 4.9** | **[Phase 4B]** 1–3 平面多零件獨立色彩 Stencil `SectionViewManager`（啟用 `stencil: true` / `localClippingEnabled`）與組裝質量/平行軸慣性計算 | `3.8 High` | Task 4.8 | `docs/tasks/task-4.9-stencil-section-view-and-mass-properties.md` |
| [x] | **Task 4.10** | **[Phase 4B]** Gate 4.B — 閉環運動學、干涉/間隙基準、三剖面多色視覺回歸與平行軸慣性驗證閘門 | `3.8 High` | Task 4.6 ～ Task 4.9 | `docs/tasks/task-4.10-gate-4b-kinematics-interference-section-gate.md` |
| [x] | **Task 4.11** | **[Phase 4C]** 多層子組裝（`Rigid`/`Flexible` 切換）、`Lightweight` 按需自動升級與跨零件三級 TNP 容錯重綁及懸空凍結 `(?)` | `Argon` | Task 4.10 (Gate 4.B) | `docs/tasks/task-4.11-subassemblies-lightweight-cross-part-tnp.md` |
| [x] | **Task 4.12** | **[Phase 4C]** 組件陣列、非破壞性爆炸視圖與軌跡線、三視圖 BOM 匯出與 Headless `asm.captureInspectionViews` | `3.8 High` | Task 4.11 | `docs/tasks/task-4.12-component-patterns-exploded-view-bom-capture.md` |
| [x] | **Task 4.13** | **[Phase 4C]** 守衛式 C++ XCAF Facade（`BUILD_AF` 可選）、ISO-10303-21 AP214/AP242 雙向交換與 FreeCAD `.FCStd` 組合件匯入 | `Argon` | Task 4.12 | `docs/tasks/task-4.13-xcaf-facade-step-part21-fcstd-assembly.md` |
| [x] | **Task 4.14** | **[Phase 4C]** OPFS 同步快取與防崩潰自動備份（`BackupManager`/`StorageQuota`）、`S` 鍵 `ShortcutPalette` 與 `.FCStd` `ParametricMapper` | `3.8 Low` | Task 4.13 | `docs/tasks/task-4.14-opfs-cache-backup-shortcut-palette-parametric-mapper.md` |
| [x] | **Task 4.15** | **[Phase 4C]** Gate 4.C — 150 實例（50 獨立零件）端到端效能/記憶體壓測與 Phase 4 全系統總驗收簽核 | `3.8 High` | Task 4.11 ～ Task 4.14 | `docs/tasks/task-4.15-gate-4c-150-instance-stress-and-signoff.md` |

---

## 五、Post-Gate 3.K 專項里程碑與 Phase 4 啟動前盤點 (2026-12-04 ～ 2026-12-27)

| 狀態 | 專項／階段 | Git Tag / Commit | 核心交付與驗證摘要 |
| :---: | :--- | :--- | :--- |
| [x] | **客製 OCCT 7.6.2 WASM 升級** | `5e43ce4` / `2653c59` / `occt-7.6.2-2947da0` | 部署 2 分塊客製 WASM（`17,714,081 bytes`）＋ `occtCompat.ts` 統一相容層（`Message_ProgressRange` / `Triangulation` / `Clean`）。 |
| [x] | **雙色等角 SVG 圖示庫重構** | `c2c6a04` | 建立 `src/components/icons/` 7 檔 24x24 duotone isometric SVG 圖示庫。 |
| [x] | **丙級立體製圖考題全 UI 驗收與交接** | `exam-301-1`～`304-1-pass` / `baseline-302-2-phase2` | 完成 `301-1`、`301-2`、`301-3`、`302-1`、`302-2`、`303-1`、`303-2`、`303-3`、`304-1`、`304-3-3`、`308-1`～`308-3` 全 UI E2E 與 STEP 驗證。 |
| [x] | **4 層 CAD 核心效能剖析器 & PERF-1～3c** | `3603b6c` / `d8eb084` / `b67cc0e` / `e716818` / `1f6f6dc` / `b4fa53c` | 新增 `workers/cad/profiler/`（6 檔），消除重複 `VolumeProperties`/`BRepCheck`、加入懶惰批次 CUT、粗網格距離剔除與 `computeShapeVolume` 快取。 |
| [x] | **Sprint 1 — 布林穩定性與止損 SL1–SL3** | `baseline-sprint1-pass` (`5ad8c72`) | 修復 FUSE 拓撲守衛、micro-solid sliver 濾波、WASM HEAPU8 洩漏、Sweep 三態失敗守衛與空 STL 防護。 |
| [x] | **Sprint 2 — Shell 隔離沙盒與恢復 E2E** | `baseline-sprint2-pass` (`1d680ba`) | 建立 `shellSandbox.worker.ts`、`shellSandboxPool.ts`、`shellBinTransfer.ts`（硬 `terminate()` 防凍結）與 `shellSandboxDocumentRecovery.spec.ts`。 |
| [x] | **Sprint 3 — TNP 持久性與演變護衛 (T01–T04)** | `baseline-sprint3-pass` (`d5080f1`) | 強化模糊/刪除診斷、演變守衛、Legacy v1 升級與 `tnpReselectAndReopen.spec.ts`。 |
| [x] | **Sprint 4 — 變化半徑／縮進圓角 (F01–F04)** | `baseline-sprint4-pass` (`d3868ab`) | 強化變化半徑、局部間隙與多邊頂點縮進混合補丁。 |
| [x] | **Sprint 5 — 拔模／掃掠／放樣驗證 (D01–L02)** | `baseline-sprint5-pass` (`abfe517`) | 完成三態診斷回饋（`FeatureValidationDiagnostic`）與前端診斷 UI。 |
| [x] | **Sprint 6A — 水密網格與製造級 Binary STL (M01–M03)** | `sprint-6a-watertight-stl` (`9543824`) | 新增 `stlValidation.ts`、`MeshQualityDiagnostics` 與前後雙重水密驗證（`stlManufacturingExport.spec.ts`）。 |
| [x] | **OCCT 歷史債 9/9 清零 (`96/96 GREEN`)** | `baseline-occt-debt-9of9-pass` (`fc7ce46`) | 完成 `exam-301-3` Loft Stage 1–3 與全部 9 支 Sprint 3–5 遺留 OCCT 測試全綠。 |
| [x] | **Headless 幾何交易管線 Phase 1–5** | `baseline-headless-phase5` (`8676ec7` + `a11bd61`) | 建立 `workers/cad/headless/`（11 核心 + 9 adapters）、`window.fwcHeadless` AI 橋接、`HeadlessDebugDrawer.tsx`、`e2e/headlessBridge.spec.ts` 與 Y-up 指令 Schema。 |

### Phase 4（組合圖）架構研究定案與分期現況盤點
- **權威架構指南**：[`docs/reports/phase4-assembly-architecture-research.md`](reports/phase4-assembly-architecture-research.md)（確立自包含 `.wcasm` ZIP、方案 A 共享 `BufferGeometry`+`MeshBVH`、零 WASM 純 TS 混合 6-DOF 求解器、Sandbox 隔離干涉與 OCCT 7.6.2 `#0032960` / `#32977` 避坑規範）。
- **已具備骨架（勿重複新建）**：`src/types/assembly.ts`、`src/store/useAssemblyStore.ts`、`src/ui/CommandManager/AssemblyRibbon.tsx`、`src/utils/hotkeys.ts`、`src/viewport/HeadsUpViewToolbar.tsx`（含 `isOrientationDialogOpen` 視角方位面板）。
- **Phase 4A (`Task 4.1`–`4.5`) 交付目標**：`.wcasm` ZIP + 三色 DFS 環保護、`PartShapeCache` + `AssemblyRenderer` + `InsertComponentDialog` + `AssemblyManagerTree`、零 WASM `Assembly Solver Worker`（8 標準結合 / 雙重縮放 LM / SVD+QR）、SmartMate 8×8 + `MatePopupToolbar` + `MatePropertyManager` + `window.fwcHeadless.asm.*`、Gate 4.A。
- **Phase 4B (`Task 4.6`–`4.10`)**：RCR + 60 FPS Soft-Target 拖曳、進階/機械結合、雙階段沙盒干涉 + 烘焙間隙、多色 Stencil 剖面 + 平行軸慣性。
- **Phase 4C (`Task 4.11`–`4.15`)**：多層子組裝 / Lightweight / 跨件 TNP `(?)`、陣列 / 爆炸圖 / BOM、最小 C++ XCAF Facade / `.FCStd` 匯入、OPFS / `S` 輪盤 / `ParametricMapper`、150 實例壓測。

---
*閘門備註：Task 1.6 的 V1 為 Task 3.1 前置、V3 為 Task 3.4 前置、V2 待補 placed-body.FCStd 測資（維持既有 G2 備註留待 Task 4.4 結案）。Task 2.6 聯合驗證閘門已通過 G1～G5 自我檢查閘門全數驗證，正式勾選 [x]。Gate 2.A、Gate 2.B、Gate 2.C、Task 2.13、Gate 2.D 以及 Task 2.20 雙波 E2E 審計均已 100% 完成。Task 2.21 ～ Task 2.25 經由 Gate 2.E 終局驗收閘門全數合格簽核通過。Task 2.26 ～ Task 2.29 經由 Gate 2.F 終局放行閘門（102/102 全量 Playwright E2E 測試 100% PASS、4 種槽口真實 OCCT WASM 成面誤差 < 0.1% 與 1,000 次長跑零洩漏、單元測試 410/410 PASS、正式打包零錯誤）全數合格簽核放行，Phase 2 正式圓滿完結，正式授權解鎖進入 Phase 3（Task 3.1）。Gate 3.A 終局放行驗收閘門（Phase 3 全部 7 項缺陷 P3-FAIL-01～P3-FAIL-07 全數 RESOLVED、20/20 全量 Playwright E2E 測試 100% PASS、511/511 Vitest PASS、75/75 OCCT PASS、正式打包零錯誤）全數合格簽核放行。Task 3.10 ～ Task 3.14 五維度深度審計已完成並於 `UNIFIED_FAILURE_REGISTER.md` 登錄 30 項缺陷，Task 3.15 跨模組根因分析 (RCA) 完工，排定 Task 3.16 ～ Task 3.19 修補藍圖。Gate 3.B 終局驗收放行閘門（階段一至階段三五維度審計 30 項缺陷 P13-GEOM-01~05、P13-SYNTAX-01~08、P13-NAV-01~08、P13-VIS-01~04、P13-BOUND-01~05 全數 100% RESOLVED、7 大深度審計測試全數轉正為嚴格硬斷言 100% PASS、五大自我檢查閘門 tsc --noEmit / vitest / test:occt / test:e2e / vite build 全數零錯誤通過）正式合格簽核放行！Gate 3.C 終局手動回歸品質驗收閘門（Task 3.21 游標表面支點旋轉/相機極點解鎖、Task 3.22 實體表面點選開草圖二次伸長閉環、Task 3.23 成型後草圖自動吸收與藍底殘影消除、Task 3.24 等距平移/夾角旋轉/兩面中性面進階基準面）經由專屬 E2E 測試套件 `manual-issues-regression-gate3c.spec.ts` (9/9 PASS) 與五大自我檢查閘門全數零錯誤通過。Gate 3.D 手動三大缺陷終局品質放行閘門（Task 3.26 BVH indirect:true 索引零原地重排與整面天藍持續亮顯、Task 3.27 特徵樹回溯棒真實滑鼠上下拖曳調度與基準面底緣清空保護、Task 3.28 前置草圖編輯確認/跨回溯/全域設計變數聯動下游 3D DAG 重算）經由專屬 E2E 測試套件 `manual-issues-regression-gate3d.spec.ts` (4/4 PASS) 與全量品質閘門（tsc 零型別錯誤、vitest 641/641 PASS、test:occt 109/109 PASS、test:e2e 199/199 全量 PASS、vite build 正式打包零錯誤）全數零錯誤通過！正式簽核通過 Gate 3.D。Gate 3.E 雙報告全數問題端到端終局品質放行閘門（Task 3.30 3D 拾取/圓弧指紋/背面遮擋防誤選、Task 3.31 3D 工具體分離/除料孔陣列/方向2/獨立實體、Task 3.32 STEP 匯入防歸零/失敗特徵顯式紅字報錯/相交圓成面攔截、Task 3.33 3D 無開口薄殼/動態貫穿/雙距離倒角、Task 3.34 2D 複合鎖點/首尺寸等比縮放/幽靈圓防護、Task 3.35 2D 線弧等距閉合/非相交雙弧圓角/槽口修剪與鏡射 DSU）經由專屬 E2E 測試套件 `audit-issues-regression-gate3e.spec.ts` (17/17 PASS) 與全量 5 大品質閘門全數零錯誤通過！為使草圖與 3D 造型具備工業級完備度，Phase 3 深化拓展 Task 3.37 ～ Task 3.42 全量解鎖圓錐曲線（橢圓、橢圓弧、雙曲線、拋物線）與 B-Spline 自由曲線。Gate 3.F 圓錐曲線與自由曲線全量終局品質放行閘門（Task 3.37 圓錐曲線與 B-Spline 資料契約/空間幾何投影/OCCT 成邊成面、Task 3.38 PlaneGCS 約束映射與拖曳運動學/DOF 自由度計算、Task 3.39 視埠繪製工具/橡皮筋/鎖點/屬性面板、Task 3.40 複合曲線修剪/等距/DXF與SVG進階交換、Task 3.41 3D 參數化 Pad/Pocket/Revolve/Shell 與 TNP 拓撲保護）經由專屬 E2E 測試套件 `conics-bspline-gate3f.spec.ts` (6/6 硬斷言 100% PASS) 與全量 5 大品質閘門（tsc 零型別錯誤、vitest 699/699 PASS、test:occt 142/142 PASS、test:e2e 36/36 核心閘門測試 100% PASS、vite build 正式打包零錯誤）全數零錯誤通過！正式合格簽核通過 Gate 3.F，Phase 3 圓滿完工！在此基礎上，Stage 6 規劃並追加 **Task 3.43 ～ Task 3.50**：包含修復實測陣列/鏡射未合併 (`UnifySameDomain`) 與 2D 圓錐曲線/B-Spline 選取全鏈路及舉一反三 10 項問題（Task 3.43），並補齊工業級參考基準軸/點/局部座標系（Task 3.44）、螺紋孔精靈 `Hole`（Task 3.45）、路徑掃掠 `Sweep`（Task 3.46）、多截面放樣 `Loft`（Task 3.47）、獨立拔模 `Draft`/加強肋 `Rib`/多實體布林 `Boolean`（Task 3.48）、3D 互動操控手柄 `TransformDraggerGizmo`（Task 3.49）與終局驗收閘門 Gate 3.G（Task 3.50）。*

*備註 (Stage 5 / Gate 3.F 終局完成驗收)：Phase 3 全階段核心任務已完成並通過 Gate 3.F 驗收，正式解鎖 Phase 4。Stage 6 追加規劃 **Task 3.43 ～ Task 3.50** 已全數實作完工並通過 **Gate 3.G 終局品質驗收閘門**（`npx tsc --noEmit` 0 錯誤、`npx vitest run` 77/77 檔 719/719 PASS、`npm run test:occt` 32/32 檔 176/176 PASS（含 WASM 30,000 次洩漏壓測固定 64.00 MB 零增長）、Gate 3.G Playwright 專屬 E2E `advanced-partdesign-gate3g.spec.ts` 16/16 100% PASS（全庫 `npm run test:e2e` 237/239 PASS，2 項既有舊檔受前期 Ribbon 拆分/歷史點擊微偏影響不在本任務邊界內）、`npm run build` 零錯誤）。*

*備註 (Gate 3.J 終局簽核驗收 — Task 3.72 ～ Task 3.76)：OCCT 防禦性強化階段一至四（STEP 匯入修復、共面除料與多邊倒角、`buildSubShapeIndex` $O(N)$ 與布林歷史瘦身、TNP 演變歷史與嚴格 `DANGLING` 防護）已全數實作並通過 Gate 3.J 全量回歸驗證：`npx tsc --noEmit` 0 錯誤；`vitest run` **83 檔 / 751 測試 100% PASS**；`vitest.occt.config.ts` **57 檔 / 266 測試 100% PASS**；`vitest.occt.stress.config.ts` **3 檔 / 4 壓測 100% PASS**（`HEAPU8` 固定 `64.00 MB`，30,000 次迴圈零洩漏）；`vite build` 0 錯誤；Playwright 全 UI 回歸 **11 套件 / 37 測項 100% PASS**（涵蓋 `occt-resilience-gate3j.spec.ts` 3/3、`advanced-partdesign-gate3g.spec.ts` 16/16、`advanced-surface-varfillet-helix-gate3h.spec.ts` 6/6、`advanced-split-draft-text-wrap-gate3i.spec.ts` 5/5 與丙級考題 `301-1` / `302-1` / `303-2` / `304-3-3` / `308-1` / `308-2` / `308-3` 全數通過），期間並一併修復 `TNPEngine` 左手系 `gp_Ax3` 法向、`makeTransform` 中小型共面陣列聯集接縫與 `makeRib` 斜向包圍盒夾限問題。*

*備註 (Stage 7 曲面／變化圓角／螺旋線擴充與 Gate 3.H 終局簽核)：Stage 7 追加規劃 **Task 3.52 ～ Task 3.56** 已全數實作完工並通過 **Gate 3.H 終局品質驗收閘門**：`tsc --noEmit` 0 錯誤、`vitest run` 78/78 檔 731/731 PASS、`vitest.occt.config.ts` 37/37 檔 202/202 PASS（含 `variableFillet`、`helixAndThreadSweep`、`surfaceCreation`、`surfaceOpsAndHybrid` 及 30,000 次 WASM Heap 固定 64.00 MB 零洩漏壓測）、Playwright `e2e/advanced-surface-varfillet-helix-gate3h.spec.ts` 6/6 全 UI 硬斷言與 STEP 往返閉環 100% PASS、`vite build` 正式打包 0 錯誤。正式簽核放行 Stage 7，並規劃後續 Stage 8 擴充。*

*備註 (Stage 8 實體分割、分模線階梯拔模、草圖文字與曲面包覆浮雕完工與 Gate 3.I 終局簽核)：Stage 8 **Task 3.57 ～ Task 3.61** 已全數實作完工並通過 **Gate 3.I 終局品質驗收閘門**：`tsc --noEmit` 0 錯誤、`vitest run --pool=forks --no-file-parallelism` **79/79 檔 735/735 PASS**、`vitest.occt.config.ts --pool=forks --no-file-parallelism` **41/41 檔 214/214 PASS**（含 `makeSplit`、`partingLineDraft`、`sketchTextExtrude`、`embossWrap` 及 30,000 次 WASM Heap 固定 `64.00 MB` 零洩漏壓測）、Playwright `e2e/advanced-split-draft-text-wrap-gate3i.spec.ts` **5/5 全 UI 硬斷言與 STEP 往返閉環 100% PASS**（`gate3h` 6/6、`exam-308-*` 0 回歸）、`vite build` 正式打包 0 錯誤。正式簽核放行 Stage 8，並無縫銜接 Phase 4（Task 4.1）。*

*備註 (P0 Stage 1～6 與 Gate 3.K 終局品質驗收簽核 — Task 3.78 ～ Task 3.89)：P0 六大階段核心與全端 UI（`solidScopeEngine.ts` 多實體作用域與單體 STEP/STL 匯出、`makeSpiral.ts` 平面蝸線、`makeProjectedCurve.ts` 3D 空間投影曲線、`makeSurfaceSweep.ts` RMF 掃出曲面、`makeBoundaryAndGuidedLoft.ts` 多導引放樣／統一邊界曲面、`makeSetbackFillet.ts` 圓角頂點縮進）已全數實作完工，並一併完成 `localizedBooleanFuse.ts`、`filletSeamRelocation.ts`（`BRepTools_ReShape` 局部面替換）與單實體 `AUTO_SELECTED` 旁路修復，正式通過 **Gate 3.K 終局品質驗收閘門**：`tsc --noEmit` **0 錯誤**；`vitest run --pool=forks --no-file-parallelism` **86/86 檔 / 766/766 測試 100% PASS**；`vitest.occt.config.ts --pool=forks --no-file-parallelism` **67/67 檔 / 311/311 測試 100% PASS**；`vitest.occt.stress.config.ts --pool=forks --no-file-parallelism` **3/3 檔 / 4/4 壓測 100% PASS**（`HEAPU8` 固定 `67,108,864 bytes / 64.00 MB` 零洩漏）；`vite build` **0 錯誤**（2330 模組）；Playwright 全 UI 回歸（Gate 3.G～3.K 批次 **36/36 PASS**，含 `p0-advanced-modeling-gate3k.spec.ts` 6/6、`gate3g` 16/16、`gate3h` 6/6、`gate3i` 5/5、`gate3j` 3/3；丙級考題批次 `301-1` & `302-1` **2/2 PASS** 及 `303-2` / `304-3-3` / `308-1`～`308-3` **5/5 PASS**）共 **12 套件 / 43 測項 100% PASS**。*

*備註 (Gate 4.A — Phase 4A 終局品質驗收簽核 — Task 4.1 ～ Task 4.5)：Phase 4A（自包含 `.wcasm` ZIP + 三色 DFS 環保護、方案 A 共享 `BufferGeometry`+`MeshBVH` `AssemblyRenderer`、OCCT 7.6.2 `PartShapeCache`、`InsertComponentDialog`、`AssemblyManagerTree`、零 WASM `Assembly Solver Worker`［8 標準結合／雙重縮放 $\mathbb{R}^3 \times SO(3)$ LM／無環解析快解／SVD+QR 衝突見證］、SmartMate 8×8、`MatePopupToolbar`、`MatePropertyManager` 與 `window.fwcHeadless.asm.*`）已全數完工並通過五大自我檢查閘門：`tsc --noEmit` **0 錯誤**；全量 `vitest run` **112 檔 / 960 測試 100% PASS**（含修復 `MatePropertyManager.tsx` `useEffect` 依賴陣列後重驗 `phase1To3SyntaxArchitectureAudit.test.ts` **15/15 PASS**，Zero-Any / 執行緒隔離 / 無循環依賴 / `OCCTScope` 全綠）；`vitest.occt.config.ts` `partShapeCache.occt.test.ts` **1/1 PASS**（50 實例 `TopLoc_Location` 零 WASM Heap 增長）；Playwright `e2e/assembly-foundation-gate4a.spec.ts` **3/3 PASS (12.4s)**；`vite build` **0 錯誤**（2437 模組，零 WASM `assembly.worker` 僅 **26.75 kB**）。正式放行 Phase 4A，可進入 Phase 4B（`Task 4.6`）。*

*備註 (Gate 4.B — Phase 4B 終局品質驗收簽核 — Task 4.6 ～ Task 4.10)：Phase 4B（RCR 剛體叢集約簡、60 FPS Soft-Target 拖曳［`AssemblyDragController` 直寫 `Object3D`］與衝突高亮診斷 UI、6 大進階／機械結合［`WIDTH`/`SYMMETRIC`/`LIMIT_DISTANCE`/`LIMIT_ANGLE`/`GEAR`/`SCREW` 含 Active-Set 拉格朗日釋放與 Phase Unwrapping］、雙階段隔離沙盒干涉檢驗［AABB+OBB SAT → `interferenceSandbox.worker` `FuzzyBoolean` + 4 層貼合過濾 + Watchdog 硬終止］與 `#0032960` 烘焙間隙分析、1–3 平面多零件獨立色彩 Stencil `SectionViewManager`、`massPropertiesKernel` 6 軸慣性重建與 Huygens-Steiner 平行軸合成面板）已全數完工並通過五大自我檢查閘門：`tsc --noEmit` **0 錯誤**；全量 `vitest run --pool=forks --no-file-parallelism` **118 檔 / 971 測試 100% PASS**（`phase1To3SyntaxArchitectureAudit.test.ts` **15/15 PASS**，30 剛體 RCR、360° 曲柄滑塊與四連桿零跳支、10 組衝突注入零誤報、6 大進階結合中心差分雅可比 `< 1e-7`、`GEAR`/`SCREW` 三圈無跳變、1,500 點雲平行軸慣性誤差 `< 1e-9`、沙盒 Watchdog 逾時擊殺與恢復全綠）；`vitest.occt.config.ts` **2/2 檔 PASS**（10 貼合 0% 誤報、5 重疊體積 `< 0.1%`、`#0032960` 間隙 `< 1e-4 mm`、6 軸慣性 `< 1e-7`、零 WASM Heap 增長）；Playwright `e2e/assembly-foundation-gate4a.spec.ts` + `e2e/assembly-phase4b-gate4b.spec.ts` **7/7 PASS (24.0s)**（含三剖面多色空心 Stencil PNG 像素回歸驗證與零 WebGL 錯誤）；`vite build` **0 錯誤**（2,447 模組，零 WASM `assembly.worker` 僅 **45.62 kB**、`interferenceSandbox.worker` **107.09 kB**）。正式放行 Phase 4B，可進入 Phase 4C（`Task 4.11`）。*

*備註 (Gate 4.C — Phase 4C 終局品質驗收簽核 — Task 4.11 ～ Task 4.15，對齊 `baseline-occt-8.0.2`)：Phase 4C（多層子組裝 `Rigid`/`Flexible` 投影、`Lightweight` 按需自動升級、跨零件三級 TNP 容錯重綁與懸空凍結 `(?)`、線性/圓周/特徵驅動組件陣列［零求解變數］、非破壞性爆炸視圖與虛線軌跡線、三視圖 BOM［UTF-8 BOM CSV / JSON］、Headless `asm.captureInspectionViews`、守衛式 C++ `FwcXcafFacade`［`BUILD_AF` 可選］＋ ISO-10303-21 AP214/AP242 雙向交換＋ `.FCStd` 組合件匯入、OPFS 同步快取／`StorageQuota`／`BackupManager`、`S` 鍵情境式 `ShortcutPalette` 與 `ParametricMapper`）已全數完工並通過 Gate 4.C 全部閘門：150 實例（50 獨立零件）純 TS 壓測（`static=5.15 ms`、`drag=0.72 ms`、`bom=0.48 ms`、`explode=0.96 ms`）、實核 OCCT 8.0.2 壓測（`R1=100.00 MiB`、`R2=100.00 MiB`，`≤ 160 MiB` 且零增長）；`tsc --noEmit` **0 錯誤**；全庫 `vitest run --pool=forks --no-file-parallelism` **124/124 檔、989/989 tests PASS（78.68s）**（含 `phase1To3SyntaxArchitectureAudit.test.ts` **15/15 PASS**）；全量實核 OCCT 8.0.2 `vitest.occt.config.ts` **114/114 檔、567/567 tests PASS（452.20s）**；Playwright `gate4a` + `gate4b` + `gate4c` **11/11 PASS（34.1s）**；`vite build` **0 錯誤（2,460 模組，12.74s）**；`render-yaml.mjs --check` **OK**。Phase 4（4A/4B/4C）正式全階段簽核完工。*

*文件更新機制：每當任一子任務經由自我檢查閘門（Self-Check Gate）驗證完全通過後，執行該任務之代理人必須主動將上述清單對應之 `[ ]` 變更為 `[x]`。*
