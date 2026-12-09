# Task 3.93: P1 Stage 3 — 選擇輪廓（Selected Contours）前端屬性面板與視埠 2D/3D 區域拾取互動閉環

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.92（共用草圖輪廓契約、純 2D `contourResolver2D.ts` 與 Worker 接線完工）
**執行模型建議**：`3.8 High`（純前端 React UI / Zustand 狀態 / Three.js 視埠 2D/3D 區域懸停與點選高亮互動；**零 C++ 讀取**）
**設計規格藍本**：[p1-stage1-contour-resolver.md](file:///d:/AI%20test/FWC/docs/tasks/p1-stage1-contour-resolver.md)（後續前端階段 Stage 3）

---

## 一、背景與目標（對應 P1 Stage 3）

完成 Worker 端多輪廓選取成型後，前端需提供比照 SolidWorks 的「所選輪廓（Selected Contours）」互動體驗：使用者可在開有交叉線或複合區域的草圖上，直接點選一個或多個封閉區域進行伸長／除料／旋轉，並能於特徵樹重新選取已被先前特徵吸收之共用草圖再次造型。

1. **選取與視埠狀態契約（`src/store/`）**：
   - 於選取／PropertyManager 狀態新增 `CONTOUR_REGION` 拾取模式、候選 `ContourRegion[]` 緩存、懸停 `hoveredContourId` 與已選 `selectedContourIds` 管理動作；
   - 主執行緒直接呼叫純 TS `resolveSketchContours2D`（嚴禁 `import` `opencascade.js` 或 Worker 內部模組），達成 60 FPS 即時區域解析與命中測試。
2. **可重用 SolidWorks「所選輪廓」面板區塊（`FreeWebCad/src/ui/LeftPanel/components/SelectedContoursSection.tsx`）**：
   - 提供可折疊「所選輪廓（Selected Contours）」藍色焦點選取框：列出已選輪廓項目（含面積 $\text{mm}^2$ 與外環/內孔摘要）、單項移除 `×`、一鍵清空（未選時顯示「自動全部閉環」預設狀態）、點擊進入／退出視埠區域拾取模式；
   - 串接至 `PadPropertyManager.tsx`、`PocketPropertyManager.tsx`、`RevolvePropertyManager.tsx`、`GroovePropertyManager.tsx`，切換 `selectedContourIds` 即時觸發半透明黃色預覽更新，並支援雙擊特徵再編輯時完整回填原選取輪廓。
3. **3D 視埠草圖輪廓區域覆蓋與點選互動（`FreeWebCad/src/viewport/`）**：
   - 當上述屬性面板開啟且選定草圖包含 1 個以上封閉區域（或使用者聚焦「所選輪廓」欄位）時，於目標草圖平面計算並繪製各 `ContourRegion` 的半透明多邊形覆蓋層（含 `THREE.Shape` 外環與 `holes` 內孔挖空）；
   - 滑鼠移動自動進行射線平面交點＋2D Point-in-Polygon（含內孔排除）命中判定，懸停區高亮顯示、點擊即時切換加入／移除 `selectedContourIds`；
   - 面板關閉或草圖切換時，100% 對舊 `THREE.ShapeGeometry` / `BufferGeometry` / `Material` 呼叫 `.dispose()` 釋放 WebGL GPU 資源。
4. **特徵樹共用草圖重用體驗（`FeatureManagerTree.tsx`）**：
   - 支援使用者點選已被前期特徵吸收之草圖（含展開/顯示狀態與共用徽章標示），再次啟動 `PAD` / `POCKET` / `REVOLVE` / `GROOVE` 選取另一子輪廓區域而不與先前特徵衝突。
5. **前端單元與視埠互動測試**：
   - 新增 `FreeWebCad/src/ui/__tests__/selectedContoursUi.test.tsx` 與 `FreeWebCad/src/viewport/__tests__/contourRegionOverlay.test.ts`，驗證清單選取/清空/預覽參數傳遞、2D/3D 區域命中測試與 GPU 資源 `.dispose()` 零洩漏。

---

## 二、嚴格施工邊界

- **Strict File Allowlist（僅限前端 `src/ui/**`、`src/viewport/**`、`src/store/**` 與對應測試）**：
  - `FreeWebCad/src/store/`（相關 selection / propertyManager / document store 切片）
  - `FreeWebCad/src/ui/LeftPanel/components/SelectedContoursSection.tsx`（新增）
  - `FreeWebCad/src/ui/LeftPanel/PadPropertyManager.tsx`、`PocketPropertyManager.tsx`、`RevolvePropertyManager.tsx`、`GroovePropertyManager.tsx`、`FeatureManagerTree.tsx`
  - `FreeWebCad/src/viewport/`（輪廓覆蓋渲染器與視埠拾取事件接線）
  - `FreeWebCad/src/ui/__tests__/selectedContoursUi.test.tsx`、`FreeWebCad/src/viewport/__tests__/contourRegionOverlay.test.ts`（新增）
- **零 C++ 讀取與零 WASM 隔離**：依 `GEMINI.md` 鐵律一與三，嚴禁開啟任何 `.h`/`.hxx`/`.cpp` 檔案，嚴禁在前端 `import` `opencascade.js` 或 `@salusoft89/planegcs`。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/store/`（選取與面板狀態檔） | 修改 | 擴充 `CONTOUR_REGION` 拾取模式、`hoveredContourId`、`selectedContourIds` 同步動作 |
| `FreeWebCad/src/ui/LeftPanel/components/SelectedContoursSection.tsx` | 新增 | 可重用 SolidWorks「所選輪廓」清單選取器元件 |
| `FreeWebCad/src/ui/LeftPanel/PadPropertyManager.tsx` / `PocketPropertyManager.tsx` / `RevolvePropertyManager.tsx` / `GroovePropertyManager.tsx` | 修改 | 接入 `SelectedContoursSection` 與特徵參數 `selectedContourIds` 雙向綁定及即時預覽 |
| `FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx` | 修改 | 支援已吸收共用草圖之多特徵引用提示與再次選取造型 |
| `FreeWebCad/src/viewport/`（輪廓覆蓋渲染與拾取接線） | 修改 / 新增 | 3D 平面半透明輪廓覆蓋渲染（含內孔）、懸停/點選區域切換與 `.dispose()` 生命週期 |
| `FreeWebCad/src/ui/__tests__/selectedContoursUi.test.tsx` | 新增 | PropertyManager 所選輪廓 UI 互動與參數綁定測試 |
| `FreeWebCad/src/viewport/__tests__/contourRegionOverlay.test.ts` | 新增 | 輪廓區域命中測試與 Three.js GPU 資源 `.dispose()` 測試 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量單元與 UI/視埠測試（含新增測試）100% PASS。
3. **`npm run build`**：`vite build` 正式打包零錯誤。
4. **GPU 資源與隔離檢查**：輪廓覆蓋層切換/退出 100% 呼叫 `.dispose()`；主執行緒零 WASM 引用、零讀取 C++ 目錄。
