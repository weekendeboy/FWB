# FreeWebCad Phase 2 全面操作測試與問題盤點 — 測試範圍定義 (TEST_SCOPE.md)

**文件版本**：1.0.0  
**測試模式**：Comprehensive CAD E2E Audit — Audit Only Mode（唯讀審計模式，不更動 CAD 業務邏輯）  
**審計日期**：2026-11-04  
**測試環境**：Node.js v24.21.0, Playwright 1.64.1, Chromium (SwiftShader WebGL 軟體模擬), Vite 6.2.0, Windows 10/11 x64  
**執行目錄**：`d:\AI test\FWC\FreeWebCad`  
**參考標準**：`GEMINI.md`、`docs/MASTER_PLAN.md`、`docs/ARCHITECTURE_MAPPING.md`、`docs/ISSUES_AND_SOLUTIONS.md`

---

## 1. 審計目標與邊界原則

本測試依據專案最高開發憲法與 Phase 2 驗收標準，針對 Web-Native 參數化 3D CAD 系統之核心草圖子系統（Task 2.1 ~ Task 2.19）進行真實瀏覽器使用者情境操作測試。

### 1.1 嚴格遵守之審計原則
1. **Audit Only 鐵律**：嚴禁為迎合測試通過而竄改 `src/` 內任何 CAD 商業邏輯或求解演算核心。
2. **真實使用者操作驅動**：所有測試案例均透過 Playwright 真實模擬滑鼠移動（`mouse.move`）、單擊（`mouse.click`）、框選拖曳（`mouse.down`/`up`）、鍵盤快捷鍵（`keyboard.press`）與 DOM 事件，禁止直接 Mock 內部函式偽造成功。
3. **客觀事實歸因分類**：嚴格劃分 `PASS`、`FAIL`、`TEST_BUG`、`APP_BUG`、`ARCHITECTURE`、`ENVIRONMENT`、`NOT_IMPLEMENTED`、`DEFERRED`，絕不將測試腳本定位器錯誤誤判為 CAD 功能失敗，亦不將未實作之 Phase 3 功能誤記為 Phase 2 缺陷。

---

## 2. 測試範疇矩陣 (Test Matrix)

本審計全面覆蓋 9 大核心領域（A ~ I）與 Stage 4 極限邊界操作情境：

| 領域編號 | 測試領域 | 主要功能涵蓋範圍 | 實作狀態 | 納入 E2E 測試 |
|---|---|---|---|---|
| **Group A** | 草圖生命週期 (Sketch Lifecycle) | 前/上/右基準面建立草圖、進入/結束草圖、確認套用 (`D`/`Enter`)、放棄取消 (`Esc`)、特徵樹草圖節點產生、特徵顯隱切換 (`Eye`)、雙擊重入編輯 | 已實作 (Task 2.1~2.14) | **是 (A1~A5)** |
| **Group B** | 基本繪圖工具 (Basic Drawing) | 草圖點 (Point)、直線 (Line)、連續折線 (Polyline)、快捷相切弧 (`A` 鍵)、圓心圓/三點圓、三點弧/圓心弧/相切弧、邊角/中心/三點矩形、平行四邊形、正多邊形、直槽口/中心槽口/圓弧槽口/3點弧槽口、建構線 (Construction) | 已實作 (Task 2.1~2.18) | **是 (B1~B8)** |
| **Group C** | 幾何編輯工具 (Geometric Editing) | 剪裁圖元 (Power Trim)、延伸邊線 (Extend)、分割邊線 (Split)、草圖圓角 (Fillet)、草圖倒角 (Chamfer)、鏡射圖元 (Mirror)、線性陣列 (1D/2D Pattern)、環狀陣列、等距圖元 (Offset 雙向/封端)、移動/旋轉/縮放 (Transform)、剪貼簿 (Ctrl+C/X/V)、端點合併 (Join) | 已實作 (Task 2.14~2.18) | **是 (C1~C8)** |
| **Group D** | 幾何約束 (Geometric Constraints) | 水平 (Horizontal)、垂直 (Vertical)、重合 (Coincident)、平行 (Parallel)、正交 (Perpendicular)、相切 (Tangent)、同心 (Concentric)、等長 (Equal Length)、等半徑 (Equal Radius)、點在曲線上 (Point on Curve)、中點 (Midpoint)、共線 (Collinear)、固定 (Fixed)、約束啟用/停用切換、約束刪除 | 已實作 (Task 2.1~2.15) | **是 (D1~D5)** |
| **Group E** | 尺寸與參數 (Dimensions & Parameters) | 智慧型尺寸 (Smart Dimension)、長度/距離標註、水平/垂直投影距離、半徑/直徑尺寸、角度尺寸、修改尺寸浮動視窗 (DimensionInputPopover)、四則數學算式求值 (`parseMathExpression`)、微調按鈕、負值防呆阻擋、驅動/從動尺寸切換 | 已實作 (Task 2.14~2.15) | **是 (E1~E4)** |
| **Group F** | 求解與診斷 (Solver & Diagnostics) | PlaneGCS 幾何約束求解器即時求解、欠定義 (Under-Defined DOF > 0)、完全定義 (Fully Defined DOF = 0)、過度定義/約束衝突 (Conflicting)、欠定義端點滑鼠拖曳變更形狀、一鍵選取欠定義圖元、拓撲診斷 (開放端點、自相交、重疊邊線)、自動補重合端點 | 已實作 (Task 2.14~2.18) | **是 (F1~F4)** |
| **Group G** | 草圖互動與顯示 (Interaction & Display) | 底部 StatusBar 狀態列 (MMGS 單位、光標座標、DOF 計數)、草圖設定 4 顆輔助按鈕 (Grid, Grid Snap, Snap, Auto-Constrain)、SolidWorks 雙向框選 (左至右藍色完全包含 vs 右至左綠色碰觸即選)、Undo/Redo 歷程堆疊、階梯式 Esc 狀態機 | 已實作 (Task 2.14~2.19) | **是 (G1~G4)** |
| **Group H** | 資料交換與檔案管理 (Data Exchange) | 開啟本機檔案對話框 (OpenFileDialog)、支援格式 (.FCStd, .step, .stl, .dxf, .wcad)、匯出模型對話框 (ExportDialog)、AutoCAD 2D DXF 匯入與匯出序列化、FreeWebCad 原生 .wcad 封裝與反序列化、資料往返完整性 | 已實作 (Task 2.17) | **是 (H1~H3)** |
| **Group I** | 2D 與 3D 銜接及邊界 (2D-3D & Boundaries) | 封閉輪廓成面 (makeWireFaces B-Rep)、CAD Worker 網格細分、伸長填料 (Pad)、旋轉填料 (Revolve)、伸長除料 (Pocket) UI Shell 切換 | 2D 成面已實作；3D 實體特徵排入 Phase 3 | **是 (I1~I2, DEFERRED 驗證)** |
| **Stage 4** | 極限與邊界操作情境 (Edge Scenarios) | 繪圖中途按 Esc 中斷、快速連續切換工具、未閉合輪廓離開草圖、微小尺寸與退化圖元、重複圖元、連續 10 次以上 Undo/Redo 深度歷史堆疊壓力測試 | 已實作 | **是 (Edge E1~E3)** |

---

## 3. 測試規格與執行設定

- **總測試腳本檔案**：13 個 Playwright Spec 檔案（既有 4 個 + 審計新建 9 個）
- **總執行案例數**：56 個獨立 E2E 驗收測試案例
- **瀏覽器配置**：Headless Chromium, Viewport 1280×800
- **並行進程控制**：`--workers=2`（配合雙 WASM 核心線性記憶體與 WebGL SwiftShader 軟體渲染限制，確保高負載測試不發生 OOM 與伺服器餓死）
- **報告產出格式**：List 終端清單、Playwright HTML Reporter、完整 JSON 結果 (`raw-results/results.json`)、失敗截圖 (`screenshots/`)、除錯軌跡 (`traces/`)
