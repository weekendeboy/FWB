# FreeWebCad Phase 2 全面操作測試與問題盤點 — 延後功能與階段邊界盤點 (DEFERRED_FEATURES.md)

**文件版本**：1.0.0  
**測試模式**：Comprehensive CAD E2E Audit — Audit Only Mode  
**測試日期**：2026-11-04  
**依據基準**：`docs/MASTER_PLAN.md`、`docs/ARCHITECTURE_MAPPING.md`、`docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`

---

## 1. 階段邊界防偷跑原則

依據專案最高開發憲法 `GEMINI.md` 鐵律四之第一條：
> 「不得跨越當前 `/goal` 任務指定的檔案邊界偷跑未授權功能。」

在本次全面操作測試中，我們嚴格區分「**功能缺陷 (BUG)**」與「**規劃延後之功能 (DEFERRED / NOT_IMPLEMENTED)**」。任何在 UI 上具有按鈕或 PropertyManager 骨架，但依據主進度表（Master Plan）排定於後續階段實作之後端幾何運算核心，一律嚴禁列為 Phase 2 的 FAIL，必須明確登錄於本延後功能清單中。

---

## 2. 延後功能分類與規劃歸屬矩陣

### 2.1 2D 草圖進階幾何（自 Phase 2 遞延至 Phase 2+ 或未排程）

| 功能項目 | UI 現況與代碼位置 | 延後原因與幾何困難度 | 建議歸屬階段 |
|---|---|---|---|
| **B-Spline / 樣條曲線** | `SketchOverlay.tsx` 目前支援 LINE、ARC、CIRCLE、SLOT；尚未納入自由曲線 | 涉及非均勻有理 B 樣條 (NURBS) 控制點權重、節點向量 (Knot Vector) 及 PlaneGCS 樣條約束求解，運算複雜度極高 | Phase 2+ 進階草圖 |
| **橢圓與橢圓弧 (Ellipse)** | Ribbon 尚未提供獨立橢圓繪製按鈕 | 橢圓與直線、圓弧求交之非線性方程求解複雜，當前以直槽口與相切弧滿足主要工程需求 | Phase 2+ 進階草圖 |
| **方程式驅動曲線 (Equation Curve)** | 尚未實作 | 需建立安全之純前端數學表達式評估器，非當前標準幾何零件必需 | Phase 2+ 進階草圖 |
| **文字輪廓向量化 (Text to Wire)** | 尚未實作 | 需引入 FreeType 或 OpenType.js 字型輪廓解析器轉為 B-Rep 邊線 | Phase 3 工程特徵 |

---

### 2.2 3D 參數化實體特徵（Phase 3 核心目標）

| 功能項目 | UI 現況與代碼位置 | 核心核心實作狀態 | 規劃歸屬任務 |
|---|---|---|---|
| **伸長填料/基材 (Pad / Extrude)** | `CommandManager.tsx:157` 具備按鈕；點擊可彈出 `PropertyManager.tsx` 參數面板（深度、反向、拔模） | `cad.worker.ts` 中之特徵重建函式尚未銜接 `BRepPrimAPI_MakePrism` | **Task 3.1 ~ 3.3** |
| **伸長除料 (Pocket / Cut)** | `CommandManager.tsx:162` 具備按鈕與屬性面板 | 需結合 OpenCASCADE `BRepAlgoAPI_Cut` 布林運算核心 | **Task 3.4 ~ 3.5** |
| **旋轉填料/基材 (Revolve)** | `CommandManager.tsx:168` 具備按鈕與屬性面板（角度、旋轉軸指定） | 需銜接 `BRepPrimAPI_MakeRevol` | **Task 3.6 ~ 3.7** |
| **旋轉切除 (Groove)** | `CommandManager.tsx:172` 具備按鈕 | 需銜接 Revolve 實體與母體之布林減集運算 | **Task 3.8** |
| **3D 實體圓角與倒角 (Fillet / Chamfer 3D)** | `CommandManager.tsx:178, 184` 具備按鈕 | 需透過選取之 3D 拓撲 Edge 呼叫 `BRepFilletAPI_MakeFillet` | **Task 3.9 ~ 3.10** |
| **薄殼特徵 (Shell)** | `CommandManager.tsx:188` 具備按鈕 | 需呼叫 `BRepOffsetAPI_MakeThickSolid` | **Task 3.11** |
| **3D 實體特徵陣列與鏡射 (3D Pattern / Mirror)** | `CommandManager.tsx:194, 204` 具備按鈕 | 需透過 OpenCASCADE `gp_Trsf` 進行實體複製與布林聯集 | **Task 3.12** |
| **基準面特徵 (Datum Plane Feature)** | `CommandManager.tsx:210` 具備按鈕 | 需支援偏移面、角度面、三點面於特徵樹中生成獨立節點 | **Task 3.13** |
| **拓撲命名問題 (TNP 核心解決方案)** | `src/types/tnp.ts` 已定義資料契約 | 需建立頂點、邊線、平面的歷史演進追蹤圖（History Graph） | **Task 3.14** |

---

### 2.3 裝配體、工程圖與協同（Phase 4 ~ 6）

| 功能項目 | 規劃歸屬階段 | 預定技術方案 |
|---|---|---|
| **裝配結合 (Assembly 6-DOF Mates)** | **Phase 4** | 採用 3D 剛體運動約束求解器，支援重合、同心、平行、距離等裝配約束 |
| **爆炸視圖與運動模擬 (Exploded View)** | **Phase 4** | 沿自訂軸向之位移時間軸軌跡動畫 |
| **2D 工程圖視圖產生 (TechDraw)** | **Phase 5** | 透過 OpenCASCADE `HLRBRep_Algo` 隱藏線消除演算法，將 3D 模型投影為三視圖並輸出 SVG/PDF |
| **尺寸與形位公差標註 (GD&T)** | **Phase 5** | 標準 2D 工程圖標註符號庫 |
| **OPFS 自動備份與檔案還原** | **Phase 6** | 利用瀏覽器 Origin Private File System 進行本地 5 秒背景防崩潰自動存檔 |
| **多人即時協同建模 (Cloud CRDT)** | **Phase 6+** | 以 Yjs / Automerge 進行特徵樹參數異步合併 |

---

## 3. 延後功能對本次驗收之結論

本次全面操作測試中，所有上述延後功能均確認：
1. **邊界嚴守**：未發現主執行緒偷跑未授權的 3D 幾何運算。
2. **UI 容錯防禦完善**：使用者點擊尚未實作之 3D 特徵工具時，系統能安全展示 SolidWorks 風格之 PropertyManager 介面骨架，點擊紅叉或按 Esc 能順暢退出，絕無拋出未捕捉之例外或使瀏覽器當機。
3. **資料契約已完備**：`src/types/cad.ts` 與 `docs/ARCHITECTURE_MAPPING.md` 已為 Phase 3 預留了清晰的 `ExtrudeFeature`、`RevolveFeature` 與 `CadWorkerAPI` 介面契約。
