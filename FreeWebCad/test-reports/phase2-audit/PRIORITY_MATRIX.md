# FreeWebCad Phase 2 全面操作測試與問題盤點 — 優先級矩陣與修復規劃 (PRIORITY_MATRIX.md)

**文件版本**：1.0.0  
**測試模式**：Comprehensive CAD E2E Audit — Audit Only Mode  
**測試日期**：2026-11-04  
**評估原則**：以 Phase 2 草圖驗收閉環與 Phase 3 3D 建模阻斷程度為首要考量

---

## 1. 缺陷嚴重度分級標準 (Severity Definitions)

- **P0（阻斷性重大缺陷）**：系統無法啟動、白屏崩潰、WebGL 上下文丟失、WASM 線性記憶體溢出 (OOM)、專案檔案損毀。
- **P1（核心 CAD 功能錯誤）**：主要繪圖或約束求解演算錯誤、草圖無法閉合成面、幾何方程無解或誤報過度定義。
- **P2（進階操作與架構瑕疵）**：非同步狀態資料流競態、快捷鍵狀態機偶發性失效、多工具切換連動延遲。
- **P3（UI 顯示與易用性微調）**：按鈕提示字串缺漏、面板副標題文字排版、測試定位器字串微調。

---

## 2. 缺陷優先級矩陣表 (Priority Matrix)

| 優先級 | 缺陷編號 | 缺陷標題 | 分類 | 影響範圍 | 建議修復工時 | Phase 3 阻斷性 |
|---|---|---|---|---|---|---|
| **P1** | `FAIL-01` | 中心矩形自動生成 14 條冗餘約束導致過度定義 | `APP_BUG` | 矩形草圖繪製、PlaneGCS 求解器診斷、封閉成面 | 1 小時 | **高**（阻斷 Extrude 矩形輪廓） |
| **P2** | `FAIL-06` | 非同步 CAD Worker 初始化完成事件無差別覆寫狀態列最新訊息 | `ARCHITECTURE` | 全域 StatusBar 提示系統、使用者操作即時回饋 | 0.5 小時 | **中**（影響 3D 建模運算進度提示） |
| **P3** | `FAIL-02` | 剪裁圖元 (Trim) 按鈕啟動時遺漏發送 StatusBar 操作導引提示 | `APP_BUG` | Ribbon 按鈕互動、剪裁工具易用性 | 0.2 小時 | **低**（不影響幾何剪裁運算） |
| **P3** | `FAIL-03` | 鏡射圖元面板鏡射軸標籤字串微差導致測試等待逾時 | `TEST_BUG` | 測試腳本定位器比對 | 0.1 小時 | **無** |
| **P3** | `FAIL-04` | 草圖陣列面板方向分組標題字串微差導致測試等待逾時 | `TEST_BUG` | 測試腳本定位器比對 | 0.1 小時 | **無** |
| **P3** | `FAIL-05` | 移動圖元面板英文後綴 `(Move)` 缺漏導致測試比對逾時 | `TEST_BUG` | 測試腳本定位器比對 | 0.1 小時 | **無** |

---

## 3. 六大維度深度分析

### 3.1 哪些問題具有共同根本原因？
- **`FAIL-02` 與 `FAIL-06`**：均屬於「狀態列訊息管理機制（Status Message Management）」的單點失真。`FAIL-02` 是 Ribbon 工具發送端遺漏；`FAIL-06` 則是背景 Worker 接收端無差別覆寫。這兩個問題可透過重構 `useUIStore.setStatusMessage` 統一建立優先級隊列或訊息分類機制一次性根治。

### 3.2 哪些問題會影響其他功能？
- **`FAIL-01` (中心矩形過度定義)**：此問題具備強連鎖反應。一旦中心矩形被標記為 `GCS_OVER_CONSTRAINED`，所有後續針對該矩形線段的尺寸標註（如使用智慧型尺寸設定長寬）、草圖圓角/倒角以及草圖輪廓驗證，都會繼承衝突狀態，進而使 `SketchRelationsPanel` 長期處於紅色警示。

### 3.3 哪些問題涉及共用核心檔案？
- `src/viewport/SketchOverlay.tsx`（涉及 `FAIL-01`）：此檔案為整個 2D 視埠的核心樞紐（共 5,156 行），負責所有草圖圖元的滑鼠事件、互動吸附、約束生成與 Canvas 繪製。修復時必須嚴格執行「微創點修（Sniper Edit）」，僅修正 `centerConstraints` 陣列生成邏輯，嚴禁重構其他工具分支。

### 3.4 哪些問題會影響 Phase 3？
- **`FAIL-01`** 直接威脅 Phase 3 的第一號任務（Task 3.1: 伸長特徵 Extrude）：在 CAD 實務中，超過 60% 的零件基材皆以「中心矩形（以原點為中心對稱）」起手繪製。若該缺陷未在 Phase 2 收官前排除，Phase 3 的 Extrude 整合測試將會在第一步就因無效草圖輪廓而卡死。

### 3.5 哪些問題可以完全獨立修復？
- 所有 6 項缺陷皆具備高度模組獨立性，彼此之間無相依交織，各可在不牽動其他模組的前提下獨立快速修正。

### 3.6 哪些問題應延後處理？
- 無。本次盤點出的 2 項 APP_BUG 與 1 項 ARCHITECTURE 問題皆極為聚焦，預估總修復工時不超過 2 小時，強烈建議在宣告 Phase 2 驗收完成（Task 2.19）時一併以微創補強消除，不應積壓至 Phase 3。

---

## 4. 具體修復方案建議（供後續修復任務參考）

### 建議 1：修復 `FAIL-01`（中心矩形約束精簡）
在 `src/viewport/SketchOverlay.tsx:1566` 中，將 `centerConstraints` 精簡為：
```ts
const centerConstraints: SketchConstraint[] = [
  // 4 頂點端點重合 (封閉四邊形)
  { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l1.id, subIndex: 1 }, { entityId: l2.id, subIndex: 0 }], isDriving: true },
  { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l2.id, subIndex: 1 }, { entityId: l3.id, subIndex: 0 }], isDriving: true },
  { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l3.id, subIndex: 1 }, { entityId: l4.id, subIndex: 0 }], isDriving: true },
  { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l4.id, subIndex: 1 }, { entityId: l1.id, subIndex: 0 }], isDriving: true },
  // 對角線 1 的端點鎖定在角隅
  { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: diag1.id, subIndex: 0 }, { entityId: l1.id, subIndex: 0 }], isDriving: true },
  { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: diag1.id, subIndex: 1 }, { entityId: l2.id, subIndex: 1 }], isDriving: true },
  // 僅保留一組相鄰邊之水平與垂直約束 (對邊由矩形性質自然平行)
  { id: generateId('c-horiz'), type: 'HORIZONTAL', targets: [{ entityId: l1.id, subIndex: -1 }], isDriving: true },
  { id: generateId('c-vert'), type: 'VERTICAL', targets: [{ entityId: l2.id, subIndex: -1 }], isDriving: true },
  // 僅保留對角線 1 之中點為中心點 (只需單一中點約束)
  { id: generateId('c-mid'), type: 'MIDPOINT', targets: [{ entityId: centerPoint.id, subIndex: 0 }, { entityId: diag1.id, subIndex: -1 }], isDriving: true },
];
```

### 建議 2：修復 `FAIL-06`（Worker 訊息競態防護）
在 `src/App.tsx:30` 中，增加條件判斷：
```ts
.then(() => {
  if (isMounted) {
    const currentMsg = useUIStore.getState().statusMessage;
    // 僅在當前為系統初始化相關文字時才更新為就緒，避免覆蓋使用者的操作提示
    if (!currentMsg || currentMsg.includes('載入') || currentMsg.includes('初始化')) {
      setStatusMessage('幾何核心已就緒');
    }
  }
})
```

### 建議 3：修復 `FAIL-02`（Trim 按鈕提示）
在 `src/ui/CommandManager/SketchRibbon.tsx:1149` 點擊回呼函式中補上：
```ts
setActiveTool(activeTool === 'TRIM' ? 'SELECT' : 'TRIM');
useUIStore.getState().setStatusMessage('剪裁圖元：請按住滑鼠左鍵劃過欲修剪的實體線段 (Power Trim)');
```
