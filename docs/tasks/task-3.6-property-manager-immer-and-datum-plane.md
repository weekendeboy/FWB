# Task 3.6：3D 特徵屬性面板 Immer 不可變回呼架構修復、ConfirmationCorner 全域委派閉環與基準面屬性面板

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.5 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.6：3D 特徵屬性面板 Immer 不可變回呼架構修復、ConfirmationCorner 全域委派閉環與基準面屬性面板

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：純前端 UI 狀態架構、Zustand + Immer 不可變回呼委派與基準面屬性面板任務。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！所有介面與資料契約完全依據 `docs/ARCHITECTURE_MAPPING.md` 與前端 TypeScript 代碼。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/test-reports/phase3-audit/FAILURE_REGISTER.md`（精確研讀 `P3-FAIL-01`、`P3-FAIL-02`、`P3-FAIL-06` 根因分析）
   - `FreeWebCad/src/store/useUIStore.ts`
   - `FreeWebCad/src/viewport/ConfirmationCorner.tsx`
   - `FreeWebCad/src/utils/hotkeys.ts`
   - `FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/PadPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/PocketPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/RevolvePropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/GroovePropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/Chamfer3DPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/ShellPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/Pattern3DPropertyManager.tsx`

---

#### 【核心問題與技術目標】

1. **徹底解決 `P3-FAIL-01`（P0 阻斷性崩潰：修改 Immer 凍結物件 `activePropertyManager` 導致白屏）**：
   - **根因**：`useUIStore` 使用 `immer` 中介層，當呼叫 `openPropertyManager(config)` 時，`state.activePropertyManager` 會被 Immer 自動執行 `Object.freeze()` 遞迴凍結。而 `Pad`、`Pocket`、`Revolve`、`Groove`、`Fillet3D`、`Chamfer3D`、`Shell` 等 7 個面板在 `useEffect` 中直接執行 `activePropertyManager.onConfirm = () => confirmRef.current()`，在嚴格模式下立即拋出 `TypeError: Cannot add property onConfirm, object is not extensible`，導致整個 `<LeftDockPanel>` 崩潰卸載！
   - **目標**：在 `useUIStore.ts` 建立安全、不觸發 Immer 凍結例外的回呼註冊與觸發機制（`registerPropertyManagerCallbacks`、`triggerPropertyManagerConfirm`、`triggerPropertyManagerCancel`），並全面替換所有 3D 屬性面板中的直接屬性賦值。

2. **徹底解決 `P3-FAIL-02`（P1 功能阻斷：`Pattern3DPropertyManager` 未掛載全域確認/取消回呼）**：
   - **根因**：`Pattern3DPropertyManager.tsx` 內部定義了 `handleConfirm` 與 `handleCancel`，卻完全漏寫回呼註冊，導致使用者點擊視埠右上角 `ConfirmationCorner` 綠勾 `✓` 或按鍵盤 `Enter` / `D` 鍵時，面板直接關閉卻未建立任何陣列或鏡射特徵。
   - **目標**：在 `Pattern3DPropertyManager.tsx` 中同步接入 `registerPropertyManagerCallbacks`，並確保 `ConfirmationCorner.tsx` 與 `hotkeys.ts` 統一透過安全委派機制觸發確認與取消。

3. **徹底解決 `P3-FAIL-06`（P2 路由與假表單缺陷：`CommandManager`「基準面」按鈕落入未受控 fallback 表單）**：
   - **根因**：點擊頂部 Ribbon「基準面」按鈕會呼叫 `handleOpenFeature('DATUM_PLANE', '基準面 (Datum Plane)')`，但 `PropertyManager.tsx` 缺少 `featureType === 'DATUM_PLANE'` 分支，導致畫面落入底部預設假表單（顯示伸長深度與拔模角），按下綠勾完全不會建立 `DatumPlaneFeature`。
   - **目標**：新建 `DatumPlanePropertyManager.tsx` 並於 `PropertyManager.tsx` 路由掛載，支援選取參考面（前/上/右基準面、既有基準面或 3D 實體平面 `TopoSubShapeRef`）、輸入法向偏移距離 `offset`（整合 `parseMathExpression` 與全域變數）與反轉法向 `isReversed`，確認時真實建立 `DatumPlaneFeature` 寫入 `useCadStore`。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── store/
│   └── useUIStore.ts                                      # [EDIT] 新增非凍結回呼註冊器與觸發動作，擴充 editingFeatureId 型別預留
├── viewport/
│   └── ConfirmationCorner.tsx                             # [EDIT] 改用 triggerPropertyManagerConfirm / triggerPropertyManagerCancel
├── utils/
│   └── hotkeys.ts                                         # [EDIT] Enter / D / Escape 改用安全觸發動作
└── ui/LeftPanel/
    ├── PropertyManager.tsx                                # [EDIT] 路由新增 DATUM_PLANE 分支並安全委派回呼
    ├── DatumPlanePropertyManager.tsx                      # [NEW] 基準面 (Datum Plane) 專屬參數面板
    ├── PadPropertyManager.tsx                             # [EDIT] 改用 registerPropertyManagerCallbacks 消除凍結崩潰
    ├── PocketPropertyManager.tsx                          # [EDIT] 改用 registerPropertyManagerCallbacks 消除凍結崩潰
    ├── RevolvePropertyManager.tsx                         # [EDIT] 改用 registerPropertyManagerCallbacks 消除凍結崩潰
    ├── GroovePropertyManager.tsx                          # [EDIT] 改用 registerPropertyManagerCallbacks 消除凍結崩潰
    ├── Fillet3DPropertyManager.tsx                        # [EDIT] 改用 registerPropertyManagerCallbacks 消除凍結崩潰
    ├── Chamfer3DPropertyManager.tsx                       # [EDIT] 改用 registerPropertyManagerCallbacks 消除凍結崩潰
    ├── ShellPropertyManager.tsx                           # [EDIT] 改用 registerPropertyManagerCallbacks 消除凍結崩潰
    └── Pattern3DPropertyManager.tsx                       # [EDIT] 補齊 registerPropertyManagerCallbacks 解決確認斷路
```

---

#### 【核心技術規格】

##### 1. `useUIStore.ts` 非凍結回呼委派架構
- 在 `useUIStore.ts` 模組作用域維護一個**不放入 Immer State** 的可變容器：
  ```ts
  const activePMCallbacks: {
    onConfirm?: () => void;
    onCancel?: () => void;
  } = {};
  ```
- 在 `PropertyManagerConfig` 介面中保留 `onConfirm?: () => void; onCancel?: () => void;`，並預留 `editingFeatureId?: string;`。
- 在 `UIActions` 介面與 store 實作中新增：
  ```ts
  registerPropertyManagerCallbacks: (callbacks: { onConfirm?: () => void; onCancel?: () => void }) => void;
  triggerPropertyManagerConfirm: () => void;
  triggerPropertyManagerCancel: () => void;
  ```
  - `openPropertyManager(config)`：在 `set` 之外將 `activePMCallbacks.onConfirm = config.onConfirm; activePMCallbacks.onCancel = config.onCancel;`，在 `set` 之內存入純資料欄位 `{ title: config.title, featureType: config.featureType, editingFeatureId: config.editingFeatureId }`。
  - `registerPropertyManagerCallbacks(callbacks)`：直接更新 `activePMCallbacks.onConfirm = callbacks.onConfirm; activePMCallbacks.onCancel = callbacks.onCancel;`（不呼叫 Immer `set`，因此零重新渲染開銷、且 100% 不會觸發 `Object.freeze` 例外！）。
  - `triggerPropertyManagerConfirm()`：若 `activePMCallbacks.onConfirm` 存在則呼叫之；否則若 `get().activePropertyManager?.onConfirm` 存在則呼叫之，否則呼叫 `get().closePropertyManager()`。
  - `triggerPropertyManagerCancel()`：若 `activePMCallbacks.onCancel` 存在則呼叫之；否則若 `get().activePropertyManager?.onCancel` 存在則呼叫之，否則呼叫 `get().closePropertyManager()`。
  - `closePropertyManager()`：清空 `activePMCallbacks.onConfirm = undefined; activePMCallbacks.onCancel = undefined;` 並將 `state.activePropertyManager` 設為 `null`、`state.leftPanelMode` 設回 `'FEATURE_MANAGER'`。

##### 2. 8 大既有 3D 屬性面板與全域確認入口統一更新
- 在 `PadPropertyManager.tsx`、`PocketPropertyManager.tsx`、`RevolvePropertyManager.tsx`、`GroovePropertyManager.tsx`、`Fillet3DPropertyManager.tsx`、`Chamfer3DPropertyManager.tsx`、`ShellPropertyManager.tsx` 與 `Pattern3DPropertyManager.tsx` 中：
  ```tsx
  const { registerPropertyManagerCallbacks } = useUIStore();

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => confirmRef.current(),
      onCancel: () => cancelRef.current(),
    });
  }, [registerPropertyManagerCallbacks]);
  ```
- 在 `ConfirmationCorner.tsx` 與 `hotkeys.ts` 中：
  - 當處於非草圖之 `activePropertyManager` 狀態時，點擊綠勾或按 `Enter` / `D` 鍵一律呼叫 `useUIStore.getState().triggerPropertyManagerConfirm()`；點擊紅叉或按 `Escape` 鍵一律呼叫 `useUIStore.getState().triggerPropertyManagerCancel()`。

##### 3. `DatumPlanePropertyManager.tsx` 基準面屬性面板規格
- **UI 結構**：
  - 頂部標準 SolidWorks 綠勾 `✓`（`title="確認套用 (Enter / ✓)"`）與紅叉 `✗`（`title="放棄取消 (Esc / ✗)"`），標題顯示 `基準面 (Datum Plane)`。
  - **第一參考 (First Reference)**：
    - 若使用者已在 3D 視埠選取平面子圖元（`selectedSubShapes` 中有 `subType === 'FACE'`），優先顯示並使用該 `TopoSubShapeRef`。
    - 提供下拉選單可切換標準基準面（`plane-front` 前基準面、`plane-top` 上基準面、`plane-right` 右基準面）或文件中既有的其他 `DatumPlaneFeature`。
  - **偏移距離 (Offset Distance)**：
    - 支援數學算式與全域變數解析（`parseMathExpression(offsetExpr, 'mm', variableMap)`），預設 `'20'` mm。
    - 提供「反轉偏移方向 (`isReversed`)」切換按鈕。
- **確認建立邏輯 (`handleConfirm`)**：
  - 根據參考面原點 $\mathbf{o}_0$、單位法向量 $\hat{\mathbf{n}}$、四元數 `rotation` 與有號偏移量 $d = (\text{isReversed} ? -1 : 1) \times \text{parsedOffset}$，計算新基準面位置：
    $$\mathbf{p} = \mathbf{o}_0 + d \cdot \hat{\mathbf{n}}$$
  - 組裝 `DatumPlaneFeature`（`type: 'DATUM_PLANE'`，包含 `placement: { position: p, rotation }`、`offset: parsedOffset`、`referenceFace`）呼叫 `addFeature(newDatumPlane)`、`closePropertyManager()` 與 `await recomputeDocument()`。

---

#### 【強制自我檢查閘門（Self-Check Gate）】
1. `npx tsc --noEmit`：**0 型別錯誤**。
2. `npx vitest run`：**所有單元測試 100% 通過**。
3. `npx vite build`：**正式打包 0 錯誤**。
4. 啟動開發伺服器並執行 Playwright 驗證：點擊伸長、除料、旋轉、圓角、倒角、薄殼、線性陣列、基準面等所有按鈕，瀏覽器 Console **零 `Cannot add property onConfirm, object is not extensible` 例外**，且 `Pattern3DPropertyManager` 點擊右上角 `ConfirmationCorner` 綠勾能成功建立陣列特徵。
```
