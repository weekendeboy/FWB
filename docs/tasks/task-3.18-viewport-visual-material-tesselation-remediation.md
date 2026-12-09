# Task 3.18：3D 視埠視覺著色、預覽材質深度排序、曲線細分水密與 2D 原點 Gizmo 修補

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.16, Task 3.17 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.18：3D 視埠視覺著色、預覽材質深度排序、曲線細分水密與 2D 原點 Gizmo 修補（解決 P13-VIS-01 ~ P13-VIS-04 共 4 項問題）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一 & TESTING_CONSTITUTION.md）】
1. **本任務性質**：3D 視埠渲染管線、Three.js 材質狀態機、幾何網格細分精度與 2D 畫布視覺瑕疵修補任務。
   - **零 C++ 盲搜**：嚴格遵守 GEMINI.md 鐵律一，嚴禁對 `FreeCAD-main/` 或 `refs/` 執行全局搜尋！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（Three.js GPU 資源釋放規範）
   - `TESTING_CONSTITUTION.md`（畫布與像素真實取證原則）
   - `docs/ARCHITECTURE_MAPPING.md`（第 1.1、4.6、5.4 節）
   - `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md`（第四章及第六章 Task 3.18 映射清單）
   - `FreeWebCad/src/viewport/RenderPipeline.ts`
   - `FreeWebCad/src/viewport/PreviewMeshRenderer.ts`
   - `FreeWebCad/src/workers/cad/operations/tesselate.ts`
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`

---

#### 【核心修補目標與具體修改方案】

本任務專責解決以下 4 項 3D 視埠與 2D 畫布之光學、材質、細分精度與圖元識別缺陷：

1. **【P13-VIS-01：applyViewportStyleToGroup 視埠樣式切換透明度徹底復原】**
   - **問題**：切換至「隱藏線可見 (HIDDEN_EDGES)」時材質被設為 `transparent = true; opacity = 0.2;`，切回 `SHADED_EDGES` 或 `SHADED` 時漏重設，導致模型永久呈現 80% 穿透半透明。
   - **修補方案**：
     - 在 `RenderPipeline.ts` 的 `applyViewportStyleToGroup` 函式中，為 `case 'SHADED_EDGES':` 與 `case 'SHADED':` 補齊材質屬性重置邏輯：
       ```ts
       if (faceMesh && faceMesh.material) {
         const mat = faceMesh.material as THREE.MeshStandardMaterial;
         mat.transparent = false;
         mat.opacity = 1.0;
         mat.needsUpdate = true;
       }
       ```
     - 確保任何顯示樣式切換均具備對稱可逆性，徹底消除半透明殘留。

2. **【P13-VIS-02：PreviewMeshRenderer 半透明黃色預覽深度排序與雙面渲染修復】**
   - **問題**：預覽材質啟用 `DoubleSide` 且關閉 `depthWrite`，導致內部凹腔與背面多邊形無序 Alpha 混合，背向三角形穿透正向表面造成嚴重破面與鋸齒亮斑。
   - **修補方案**：
     - 將 `this.faceMaterial` 的 `side` 設置為 `THREE.FrontSide`（僅渲染正向外表面），消除背面多邊形不經深度測試的重疊干擾。
     - 亦可採用雙 Pass 策略（Pass 1: BackSide 較低透明度，Pass 2: FrontSide 正常透明度），並將 `depthWrite` 配合 Alpha 剔除或獨立渲染層級管理，消除 Z-fighting 與背部幽靈穿透。

3. **【P13-VIS-03：tesselateShape 邊線離散步長依弦高差自我適應】**
   - **問題**：非直線邊線段數被寫死為固定 `24` 段無視 `linDeflection` 參數，在大半徑圓弧（如 $R = 100$ mm）時邊線弦高差達 0.85mm，與 0.1mm 的三角面網格邊界脫節裂開。
   - **修補方案**：
     - 在 `tesselate.ts` 中，依據圓弧/曲線幾何曲率半徑 $R$ 與傳入之線性弦高差 `linDeflection`，動態計算自我適應取樣段數：
       $$\theta_{\text{step}} = 2 \arccos\left(1 - \frac{\text{linDeflection}}{R}\right)$$
       $$\text{segments} = \min\left(256, \max\left(24, \left\lceil \frac{\text{curveLength}}{2 \sqrt{2 R \cdot \text{linDeflection}}} \right\rceil\right)\right)$$
     - 確保大半徑與精細細分條件下，邊線採樣密度自動提升，黑邊線段與面三角網格邊界誤差嚴格限制在 $\le \text{linDeflection}$ 內，消除幾何裂縫。

4. **【P13-VIS-04：SketchOverlay 草圖原點 Gizmo 空心化與同心貫穿孔視覺分離】**
   - **問題**：`SketchOverlay` 在 `(0, 0)` 處繪製 8px 純紅不透明實心圓點（`#ef4444`），重疊於同心孔中心時造成使用者誤判為實心幾何或端點未挖空。
   - **修補方案**：
     - 將草圖基準面原點 Gizmo 改為 SolidWorks 標準之「空心紅色雙向正交箭頭標記（紅線十字 + 箭頭）」或將實心圓點改為空心圓環（`ctx.stroke()` 且中心完全透明）。
     - 於繪製封閉輪廓填充預覽時，保持原點符號不遮蔽貫穿孔洞的背景透視，消除同心圓穿透孔視覺混淆。

---

#### 【嚴格檔案邊界】

```text
FreeWebCad/src/
├── viewport/
│   ├── RenderPipeline.ts                           # [EDIT] 視埠樣式透明度復原
│   ├── PreviewMeshRenderer.ts                      # [EDIT] FrontSide 深度排序修復
│   └── SketchOverlay.tsx                           # [EDIT] 草圖原點 Gizmo 空心化
└── workers/
    └── cad/
        └── operations/
            └── tesselate.ts                        # [EDIT] 邊線弦高差動態步長細分
```

---

#### 【自我檢查閘門（Self-Check Gate）】
1. 執行 `npx tsc --noEmit`，確保 TypeScript 零型別錯誤。
2. 執行 `npm test -- phase1To3MeshVisualAudit.test.ts`，驗證邊線水密對齊與網格細分測試全數 PASS。
3. 執行 `npm run test:e2e -- e2e/phase1-to-3-audit-viewport-visual.spec.ts`，驗證視埠樣式切換與預覽像素測試全數 PASS。
```
