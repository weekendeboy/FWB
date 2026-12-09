# FreeWebCad Phase 2 全面操作測試與問題盤點 — 根因分析報告 (ROOT_CAUSE_ANALYSIS.md)

**文件版本**：1.0.0  
**測試模式**：Comprehensive CAD E2E Audit — Audit Only Mode  
**測試日期**：2026-11-04  
**分析維度**：幾何約束求解器數值代數、雙執行緒異步事件流、SolidWorks 經典互動狀態機、測試自動化定位器設計

---

## 1. 根本原因歸類與拓撲關聯圖

經過 56 項端對端操作測試與執行鏈路點讀，本次發現的 6 個失敗案例可歸納為三大本質性核心問題：

```mermaid
flowchart TD
    subgraph RootCauses ["三大本質根因"]
        RC1["根因一：幾何約束過度定義 (Over-Constrained Formulation)<br>過多方程疊加於相同自由度"]
        RC2["根因二：狀態流競爭危害 (Status Message Race Condition)<br>非同步 Worker 事件盲目覆寫 UI 狀態"]
        RC3["根因三：語意命名微幅分歧 (Label String Discrepancy)<br>測試預期字串與實際渲染文字有些微差異"]
    end

    subgraph Failures ["受影響之測試案例"]
        F1["FAIL-01 (B5: 中心矩形)"]
        F2["FAIL-02 (C1: 剪裁圖元提示)"]
        F6["FAIL-06 (G4: Esc 取消選取)"]
        F3["FAIL-03 (C3: 鏡射基準軸)"]
        F4["FAIL-04 (C4: 陣列方向)"]
        F5["FAIL-05 (C6: 移動圖元)"]
    end

    subgraph Impact ["系統影響層面"]
        IMP1["幾何核心：草圖無法封閉成面<br>阻礙 Phase 3 伸長填料 Extrude"]
        IMP2["UX 體驗：使用者遺失當前提示<br>無法得知快捷鍵或繪圖模式"]
        IMP3["測試鏈路：產生偽陰性誤報<br>掩蓋真實 UI 正常運作狀態"]
    end

    RC1 --> F1 --> IMP1
    RC2 --> F2 & F6 --> IMP2
    RC3 --> F3 & F4 & F5 --> IMP3
```

---

## 2. 根因深度剖析 (Deep-Dive Analysis)

### 2.1 幾何約束方程式過度定義 (Mathematical Over-Constrained Defect)

- **涉及代碼**：`src/viewport/SketchOverlay.tsx:1566-1584`
- **問題本質**：
  在二維歐幾里得幾何中，由 4 條線段形成的四邊形具有 8 個未知頂點座標自由度 $(x_1, y_1, x_2, y_2, x_3, y_3, x_4, y_4)$。
  若要將其限定為一個「以指定中心點為對稱核心、平行於座標軸」的矩形，所需之**線性獨立約束數**計算如下：
  1. 封閉首尾端點重合：4 個重合約束 $= 4$ 條非線性方程。
  2. 水平與垂直約束：只需 1 條水平 + 1 條垂直 $= 2$ 條方程（配合封閉矩形性質，對邊自動平行）。
  3. 中心對稱約束：中心點為其中一條對角線之中點 $= 2$ 條方程。
  
  總計僅需 **8 條獨立約束方程**即可將 8 個頂點座標的相對關係完全鎖定，剩餘 4 個整體自由度（中心點 $X, Y$ 平移 2 DOF + 寬度 1 DOF + 高度 1 DOF），此時系統呈現標準之「欠定義 4 DOF」。
  
  **然而現有代碼注入了高達 14 條約束**：
  - 4 個頂點重合
  - 4 個對角線頂點重合
  - 2 條 HORIZONTAL（邊 1 與邊 3）
  - 2 條 VERTICAL（邊 2 與邊 4）
  - 2 條 MIDPOINT（中心點同時為對角線 1 與對角線 2 之中點）

  **後果**：
  `HORIZONTAL(l1)` + `HORIZONTAL(l3)` 在頂點重合條件下產生了線性相依的冗餘方程；更致命的是，矩形內部兩條對角線交點必然互為中點，代碼同時要求 `MIDPOINT(center, diag1)` 與 `MIDPOINT(center, diag2)`，向 PlaneGCS 求解器輸入了彼此重複約束的方程組。當 PlaneGCS 進行 QR 分解與 SVD 奇異值分解時，識別出方程式奇異性（Rank Defect），立即向主執行緒回報 `GCS_OVER_CONSTRAINED`。

- **對 Phase 3 的連鎖影響**：
  Phase 3 的「伸長填料 (Extrude)」在呼叫 OpenCASCADE `BRepBuilderAPI_MakeFace` 前，必須驗證草圖輪廓具備合法拓撲。若使用者使用中心矩形繪製底稿，因系統誤判為過度定義，將導致特徵樹無法產生乾淨輪廓，直接阻斷 3D 建模實體生成。

---

### 2.2 異步背景執行緒訊息覆寫危害 (Asynchronous Message Stream Race Condition)

- **涉及代碼**：`src/App.tsx:28-33` 與 `src/store/useUIStore.ts`
- **問題本質**：
  FreeWebCad 採用 Web Worker 背景載入龐大的 OpenCASCADE.js（~30MB WebAssembly 模組）。在標準寬頻與瀏覽器環境下，WASM 檔案下載、編譯與記憶體配置耗時約 1.5 至 3 秒。
  
  在此 2～3 秒空窗期內，主執行緒的 React UI 與 2D SketchOverlay 已經完全可供使用者操作。當使用者進行如：
  - 按下 `Escape` 取消圖元選取（派發 `setStatusMessage('已取消圖元選取')`）
  - 點擊「剪裁圖元」（派發操作提示）
  
  剛好在此瞬間，背景 CAD Worker 的 `workerPool.initCADKernel()` 完成了非同步 Promise 解析，觸發了 `App.tsx` 中的回呼函式：
  ```ts
  .then(() => {
    if (isMounted) {
      setStatusMessage('幾何核心已就緒');
    }
  })
  ```
  這造成了經典的**非同步競態危害（Race Condition）**：一個低優先級的系統就緒事件，在無任何時限比對或優先級權重保護的情況下，無條件覆寫了高優先級的使用者互動回饋。

- **對使用者體驗 (UX) 的影響**：
  使用者剛執行了「取消選取」或「切換工具」，目光看往底部狀態列尋求確認，卻發現文字瞬間跳成「幾何核心已就緒」，造成「操作是否生效」的心理困惑，違背 SolidWorks 清晰狀態回饋哲學。

---

### 2.3 測試定位器比對層級與標題文字微差 (Test Locator Fidelity)

- **涉及代碼**：`src/ui/LeftPanel/` 之各 PropertyPanel
- **問題本質**：
  在本次全面測試中，有 3 個測試案例（C3、C4、C6）在邏輯與功能上完全通過，但因腳本斷言之字串包含假設性的英文副標或命名微差而觸發失敗：
  1. `MirrorPropertyPanel.tsx`: UI 渲染 `鏡射依基準 / 對稱軸 (Mirror about)`，腳本要求完全匹配 `鏡射基準軸`。
  2. `PatternPropertyPanel.tsx`: UI 渲染 `方向與間距 (Direction & Spacing)`，腳本要求 `方向 1 (Direction 1)`。
  3. `TransformPropertyPanel.tsx`: UI 渲染 `移動圖元`，腳本要求包含英文標籤 `移動圖元 (Move)`。

  這 3 項依據審計規範第 IX 節明確判定為 **`TEST_BUG`**，非 CAD 功能瑕疵。

---

## 3. 共用核心模組關聯與修改風險預估

後續工程師在修復此等問題時，應特別注意以下共用核心檔案的關聯性：

| 核心檔案位置 | 影響範圍 | 修改風險評估 | 建議處置方案 |
|---|---|---|---|
| `src/viewport/SketchOverlay.tsx` | 影響所有 2D 草圖繪圖工具的滑鼠事件與圖元生成 | **中度風險** | 僅精準修改行 1566~1584 的 `centerConstraints` 陣列，精簡為 8 條獨立約束，切勿更動共用之 `handlePointerDown` |
| `src/App.tsx` | 影響全域應用程式生命週期與 Worker 綁定 | **低度風險** | 引入訊息優先級判定，或僅在狀態列目前訊息為「載入 WASM 幾何核心...」時才替換為「幾何核心已就緒」 |
| `src/ui/CommandManager/SketchRibbon.tsx` | 影響頂部 Ribbon 按鈕與狀態派發 | **低度風險** | 於行 1144 的 `TRIM` 按鈕加入 `setStatusMessage('剪裁圖元：請按住滑鼠劃過欲修剪的線條')` |
