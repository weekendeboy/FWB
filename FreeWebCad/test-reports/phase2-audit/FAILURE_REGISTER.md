# FreeWebCad Phase 2 全面操作測試與問題盤點 — 缺陷登記冊 (FAILURE_REGISTER.md)

**文件版本**：1.0.0  
**測試模式**：Comprehensive CAD E2E Audit — Audit Only Mode  
**測試日期**：2026-11-04  
**總缺陷記錄**：6 案（APP_BUG: 2 案，ARCHITECTURE: 1 案，TEST_BUG: 3 案）

---

## 缺陷總覽索引表

| 缺陷編號 | 缺陷標題簡述 | 分類 | 嚴重等級 | 受影響之測試案例 | 關聯核心檔案 |
|---|---|---|---|---|---|
| **FAIL-01** | 中心矩形自動生成 14 條冗餘約束導致 PlaneGCS 判定過度定義 | `APP_BUG` | **P1 (主要功能錯誤)** | `audit-group-b-drawing.spec.ts:106:3` (B5) | `src/viewport/SketchOverlay.tsx:1566-1584` |
| **FAIL-02** | 剪裁圖元 (Trim) 按鈕啟動時遺漏發送 StatusBar 操作導引提示 | `APP_BUG` | **P3 (UI/易用性問題)** | `audit-group-c-editing.spec.ts:22:3` (C1) | `src/ui/CommandManager/SketchRibbon.tsx:1144` |
| **FAIL-03** | 鏡射圖元面板鏡射軸標籤字串微差導致測試等待逾時 | `TEST_BUG` | **P3 (測試腳本比對誤差)** | `audit-group-c-editing.spec.ts:69:3` (C3) | `src/ui/LeftPanel/MirrorPropertyPanel.tsx:173` |
| **FAIL-04** | 草圖陣列面板方向分組標題字串微差導致測試等待逾時 | `TEST_BUG` | **P3 (測試腳本比對誤差)** | `audit-group-c-editing.spec.ts:81:3` (C4) | `src/ui/LeftPanel/PatternPropertyPanel.tsx:210` |
| **FAIL-05** | 移動圖元面板英文後綴 `(Move)` 缺漏導致測試比對逾時 | `TEST_BUG` | **P3 (測試腳本比對誤差)** | `audit-group-c-editing.spec.ts:112:3` (C6) | `src/ui/LeftPanel/TransformPropertyPanel.tsx:128` |
| **FAIL-06** | 非同步 CAD Worker 初始化完成事件無差別覆寫狀態列最新操作訊息 | `ARCHITECTURE` | **P2 (狀態資料流競爭危害)** | `audit-group-g-interaction.spec.ts:87:3` (G4) | `src/App.tsx:30-32` |

---

## 詳細缺陷調查報告

### FAIL-01：中心矩形自動生成 14 條冗餘約束導致 PlaneGCS 判定過度定義

- **缺陷 ID**：`FAIL-01`
- **問題類型**：`APP_BUG`（幾何約束演算瑕疵）
- **優先級**：**P1 (High)**
- **受影響測試**：`e2e/audit-group-b-drawing.spec.ts:106:3` (`B5: 矩形 (Rectangle) - 邊角矩形、中心矩形、三點矩形與平行四邊形`)
- **重現步驟**：
  1. 於前基準面開啟 2D 草圖。
  2. 點擊 Ribbon「邊角矩形」下拉選單，切換為「中心矩形」模式。
  3. 在視埠畫布點擊第一點指定矩形中心點 $(C_x, C_y)$。
  4. 向外拖曳並點擊第二點指定角隅頂點 $(P_x, P_y)$。
  5. 觀察底部狀態列之約束求解狀態。
- **預期結果**：
  中心矩形繪製完成後，其中心點可自由平移、長寬可自由縮放，在未標註尺寸前系統應處於 `欠定義 (Under Defined, DOF: 4)` 狀態。
- **實際結果**：
  底部狀態列回報：`已建立中心矩形: 56.45 × 34.75 mm (自動約束)過度定義 (Over Defined)`，幾何線條轉為衝突警示色。
- **錯誤代碼定位**：
  檔案：`src/viewport/SketchOverlay.tsx`，行 1566 至 1584：
  ```ts
  const centerConstraints: SketchConstraint[] = [
    // 4 個角隅頂點重合約束 (4 條)
    { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l1.id, subIndex: 1 }, { entityId: l2.id, subIndex: 0 }], isDriving: true },
    { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l2.id, subIndex: 1 }, { entityId: l3.id, subIndex: 0 }], isDriving: true },
    { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l3.id, subIndex: 1 }, { entityId: l4.id, subIndex: 0 }], isDriving: true },
    { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: l4.id, subIndex: 1 }, { entityId: l1.id, subIndex: 0 }], isDriving: true },
    // 2 條對角線的起終點分別與角隅重合 (4 條)
    { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: diag1.id, subIndex: 0 }, { entityId: l1.id, subIndex: 0 }], isDriving: true },
    { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: diag1.id, subIndex: 1 }, { entityId: l2.id, subIndex: 1 }], isDriving: true },
    { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: diag2.id, subIndex: 0 }, { entityId: l1.id, subIndex: 1 }], isDriving: true },
    { id: generateId('c-coinc'), type: 'COINCIDENT', targets: [{ entityId: diag2.id, subIndex: 1 }, { entityId: l3.id, subIndex: 1 }], isDriving: true },
    // 4 條外圍邊線分別約束為 HORIZONTAL 與 VERTICAL (4 條)
    { id: generateId('c-horiz'), type: 'HORIZONTAL', targets: [{ entityId: l1.id, subIndex: -1 }], isDriving: true },
    { id: generateId('c-horiz'), type: 'HORIZONTAL', targets: [{ entityId: l3.id, subIndex: -1 }], isDriving: true },
    { id: generateId('c-vert'), type: 'VERTICAL', targets: [{ entityId: l2.id, subIndex: -1 }], isDriving: true },
    { id: generateId('c-vert'), type: 'VERTICAL', targets: [{ entityId: l4.id, subIndex: -1 }], isDriving: true },
    // 中心點分別為兩對角線之中點 (2 條)
    { id: generateId('c-mid'), type: 'MIDPOINT', targets: [{ entityId: centerPoint.id, subIndex: 0 }, { entityId: diag1.id, subIndex: -1 }], isDriving: true },
    { id: generateId('c-mid'), type: 'MIDPOINT', targets: [{ entityId: centerPoint.id, subIndex: 0 }, { entityId: diag2.id, subIndex: -1 }], isDriving: true },
  ];
  ```
- **幾何力學分析**：
  中心矩形為 4 頂點封閉多邊形（共 8 個座標未知數）。其中 `l1 水平` + `l2 垂直` + `l3 水平` + `l4 垂直` 加上 4 個重合頂點，已完全強制該四邊形為直角矩形；在此條件下，直角矩形的兩對角線自然等長且必然平分於同一中心點。額外疊加 2 個 `MIDPOINT` 約束在數學方程上形成了完全相同的幾何方程行向量，使約束雅可比矩陣（Jacobian Matrix）產生奇異性（Rank-Deficient），引發 PlaneGCS 回報 `GCS_OVER_CONSTRAINED`。
- **佐證附件**：
  - 截圖：`test-reports/phase2-audit/screenshots/test-failed-1.png`
  - Trace：`test-reports/phase2-audit/traces/trace.zip`

---

### FAIL-02：剪裁圖元 (Trim) 按鈕啟動時遺漏發送 StatusBar 操作導引提示

- **缺陷 ID**：`FAIL-02`
- **問題類型**：`APP_BUG`（UI 狀態反饋遺漏）
- **嚴重等級**：**P3 (Low)**
- **受影響測試**：`e2e/audit-group-c-editing.spec.ts:22:3` (`C1: 剪裁圖元 (Trim)、延伸邊線 (Extend) 與分割圖元 (Split) 工具切換與面板提示`)
- **重現步驟**：
  1. 進入草圖模式。
  2. 點擊 Ribbon 上之「剪裁圖元」按鈕。
  3. 檢視底部狀態列左側訊息。
- **預期結果**：
  狀態列應提示「剪裁圖元：請按住滑鼠左鍵劃過欲修剪之實體線段 (Power Trim)」。
- **實際結果**：
  狀態列維持原先之「幾何核心已就緒」或基準面文字，使用者無法得知剪裁圖元之操作方式。
- **錯誤代碼定位**：
  檔案：`src/ui/CommandManager/SketchRibbon.tsx`，行 1144 至 1150：
  ```tsx
  <button
    type="button"
    onClick={() => {
      if (!isSketching) {
        if (!tryStartSketch('TRIM')) return;
        return;
      }
      setActiveTool(activeTool === 'TRIM' ? 'SELECT' : 'TRIM');
      // 缺漏: useUIStore.getState().setStatusMessage('剪裁圖元：請劃過欲修剪之線條');
    }}
  ```
- **修復建議**：於 `setActiveTool` 後補上 `useUIStore.getState().setStatusMessage(...)`。

---

### FAIL-03：鏡射圖元面板鏡射軸標籤字串微差導致測試等待逾時

- **缺陷 ID**：`FAIL-03`
- **問題類型**：`TEST_BUG`（測試腳本比對誤差）
- **嚴重等級**：**P3 (Low)**
- **受影響測試**：`e2e/audit-group-c-editing.spec.ts:69:3` (`C3: 鏡射圖元 (Mirror) 面板與參數切換 (複製開關、對稱中心線)`)
- **重現步驟**：執行 `audit-group-c-editing.spec.ts` 案例 3。
- **預期結果 (測試腳本預期)**：腳本斷言左側面板應包含子字串 `鏡射基準軸`。
- **實際結果**：
  面板實際渲染內容為：
  ```text
  鏡射依基準 / 對稱軸 (Mirror about)
  未選擇
  點擊此處以選取對稱軸
  複製 (Copy)
  ```
  CAD 功能運作正常，鏡射面板已成功展開且控制項健全，但因字串文字微差導致測試斷言失敗。

---

### FAIL-04：草圖陣列面板方向分組標題字串微差導致測試等待逾時

- **缺陷 ID**：`FAIL-04`
- **問題類型**：`TEST_BUG`（測試腳本比對誤差）
- **嚴重等級**：**P3 (Low)**
- **受影響測試**：`e2e/audit-group-c-editing.spec.ts:81:3` (`C4: 草圖陣列 (Pattern) 面板 - 線性陣列 (1D/2D) 與環狀陣列切換`)
- **重現步驟**：執行 `audit-group-c-editing.spec.ts` 案例 4。
- **預期結果 (測試腳本預期)**：腳本斷言左側面板應包含 `方向 1 (Direction 1)`。
- **實際結果**：
  `src/ui/LeftPanel/PatternPropertyPanel.tsx` 實際渲染標題為：`方向與間距 (Direction & Spacing)`。線性陣列與環狀陣列切換功能本身 100% 正常。

---

### FAIL-05：移動圖元面板英文後綴 `(Move)` 缺漏導致測試比對逾時

- **缺陷 ID**：`FAIL-05`
- **問題類型**：`TEST_BUG`（測試腳本比對誤差）
- **嚴重等級**：**P3 (Low)**
- **受影響測試**：`e2e/audit-group-c-editing.spec.ts:112:3` (`C6: 移動/旋轉/縮放 (Transform) 面板切換與算式輸入`)
- **重現步驟**：執行 `audit-group-c-editing.spec.ts` 案例 6。
- **預期結果 (測試腳本預期)**：腳本斷言左側面板應包含 `移動圖元 (Move)`。
- **實際結果**：
  `src/ui/LeftPanel/TransformPropertyPanel.tsx:128` 標題渲染為純中文 `移動圖元`，其餘平移 ΔX、ΔY、旋轉 θ、縮放倍率皆正常運作。

---

### FAIL-06：非同步 CAD Worker 初始化完成事件無差別覆寫狀態列最新操作訊息

- **缺陷 ID**：`FAIL-06`
- **問題類型**：`ARCHITECTURE`（資料流競爭危害 Race Condition）
- **嚴重等級**：**P2 (Medium)**
- **受影響測試**：`e2e/audit-group-g-interaction.spec.ts:87:3` (`G4: Esc 鍵階梯式狀態機 (Drawing Tool -> SELECT -> Deselect)`)
- **重現步驟**：
  1. 應用程式剛加載完畢（約 2～3 秒內），使用者迅速進入草圖並繪製一條直線。
  2. 使用者按下鍵盤 `Ctrl+A` 全選圖元，StatusBar 正確跳出提示 `已全選 1 個草圖圖元`。
  3. 使用者立即按下鍵盤 `Escape` 鍵以觸發階梯式取消選取。
  4. 觀察底部 StatusBar 左側訊息。
- **預期結果**：
  依據 `src/utils/hotkeys.ts:109`，狀態列應維持或顯示 `已取消圖元選取` 或 `草圖編輯中`。
- **實際結果**：
  狀態列在 50ms 內被覆寫為 `幾何核心已就緒`，導致使用者看不見剛執行的取消選取提示。
- **錯誤代碼定位**：
  檔案：`src/App.tsx`，行 29 至 33：
  ```ts
  workerPool
    .initCADKernel(undefined, (progress) => { ... })
    .then(() => {
      if (isMounted) {
        setStatusMessage('幾何核心已就緒'); // 盲目覆寫全域狀態，未比對當前是否有更高優先級之使用者互動訊息
      }
    })
  ```
- **架構缺陷根因**：
  全域狀態 `statusMessage` 為單一純字串變數，缺少「訊息來源分類」（如 `SYSTEM_READY`、`USER_ACTION`、`TOOL_HINT`、`SOLVER_STATUS`）與過期優先級判定。當重型 OpenCASCADE WASM 線程編譯完成回傳 Promise 時，直接無差別呼叫 `setStatusMessage('幾何核心已就緒')`，將前端正在進行的草圖互動回饋無情覆蓋。
