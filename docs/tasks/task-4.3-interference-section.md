/goal 實作組裝件干涉檢查 (AABB 軸向包圍盒快篩 + BRepAlgoAPI_Common 精確紅色干涉體積)、干涉報告視窗與視埠動態剖面檢視 (Section View)
<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 4.2 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **開工必讀**：先讀 `docs/INDEX.md`，再依行號地圖點讀 `docs/ARCHITECTURE_MAPPING.md` 第 2.4 節（`InterferenceResult`）、第 3.4 節（實體碰撞干涉檢查演算法）與第 4.4 節（`BRepAlgoAPI_Common` 簽章）。
- **C++ 讀取限制**：本任務涉及空間幾何求交、布林 Common 運算與 WebGL 剖切渲染，指定模型為 `3.8 High`。
- **允許精準點讀**：僅允許精準點讀 FreeCAD 參考目錄之 `src/Mod/Part/App/FCBRepAlgoAPI_Common.cpp`，嚴禁全局檢索。
- **OCCT 7.6.2 相容鐵律**：現行 WASM 為客製 `occt-7.6.2-2947da0`（2 分塊），載入後務必呼叫 `installOCCT76CompatLayer(oc)`，並透過 `buildMakeShape(oc, scope, mkCommon)`（或 `Message_ProgressRange_1`）與 `OCCTScope` 執行布林運算，禁止省略進度參數或洩漏 C++ 物件。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// FreeWebCad/src/types/assembly.ts
export interface InterferenceResult {
  instance1Id: string;
  instance2Id: string;
  hasCollision: boolean;
  interferenceVolume: number;   // 干涉體積 (mm³)
  interferenceMeshBuffer?: ArrayBuffer; // 紅色干涉重疊實體之網格
}

// OCCT 7.6.2 Common 交集運算 (ARCHITECTURE_MAPPING 第 4.4 節 + occtCompat.ts)
const scope = new OCCTScope();
try {
  const mkCommon = scope.track(new oc.BRepAlgoAPI_Common_3(solidA, solidB));
  buildMakeShape(oc, scope, mkCommon); // 自動橋接 Message_ProgressRange_1
  if (mkCommon.IsDone()) {
    const commonShape = scope.track(mkCommon.Shape());
    // 呼叫 BRepGProp.VolumeProperties 計算體積並以 tesselateShape 打包網格
  }
} finally {
  scope.dispose();
}
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄。

1. **CAD Worker 端干涉檢驗引擎 (InterferenceChecker)**：
   - `[NEW] FreeWebCad/src/workers/assembly/InterferenceChecker.ts`：
     - **第一階段：AABB 空間快篩**：
       - 計算所有零件實例在組裝世界座標系下的 Axis-Aligned Bounding Box。
       - 兩兩檢查 AABB 是否在三軸同時重疊；若未重疊則直接排除，不消耗 WASM 運算。
     - **第二階段：OCCT 布林交集精確檢驗**：
       - 針對 AABB 重疊之配對，在 Worker 端分別載入對應之 `TopoDS_Shape`。
       - 套用實例之世界矩陣（構建 `TopLoc_Location_2`）。
       - 呼叫 `BRepAlgoAPI_Common_3(shapeA, shapeB)` 求解相交實體。
       - 呼叫 `BRepGProp::VolumeProperties` 計算交集體積。
       - 若體積大於數值閾值（如 $10^{-4}$ mm³），調用 `tesselateShape` 生成獨立網格緩衝區，標記干涉存在並打包回傳。
     - 過程使用 `OCCTScope` 確保暫存形體 100% 釋放。

2. **干涉檢查報告與視覺化 UI**：
   - `[NEW] FreeWebCad/src/ui/Dialogs/InterferenceModal.tsx`：
     - 點擊 Evaluate Ribbon 中的「干涉檢查」觸發。
     - 顯示「計算」按鈕；計算完成後以列表展示所有干涉實例配對與干涉體積（例如「零件A<1> ⇄ 零件B<2>：體積 14.82 mm³」）。
     - 點選任一干涉項目時，視埠將其他零件轉為半透明幽靈模式（Ghost Mode），並在重疊交界處以**鮮豔紅色網格（#FF0000，微發光線框）**高亮顯示干涉實體。

3. **3D 視埠動態剖面檢視 (Dynamic Section View)**：
   - `[NEW] FreeWebCad/src/viewport/SectionViewManager.ts`：
     - 在 Heads-Up 工具列點選「剖面檢視」圖示時啟用。
     - 啟用 Three.js WebGL 裁剪平面（`renderer.localClippingEnabled = true`）。
     - 提供三種預設剖面：前基準面 (XY)、上基準面 (XZ)、右基準面 (YZ)。
     - 支援滑鼠拖曳剖切面位移箭頭把手與旋轉弧，即時沿剖面動態切開模型內部結構。
     - 剖切斷面渲染 SolidWorks 經典黑色剖面封口（Cap Face）。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. 干涉檢驗準確性驗證：單元測試兩個邊長為 10mm 且在空間重疊 2mm 的立方體，驗證回報干涉體積為 $10 \times 10 \times 2 = 200$ mm³ 且紅色網格頂點正確生成。
2. 剖切平面顯存與深度測試驗證：啟用剖面檢視後，確認背面幾何不產生 Z-fighting，關閉剖面檢視後模型完整恢復。
3. 進入前端工程目錄執行編譯與測試驗證（Windows PowerShell 5.1，依 `GEMINI.md` 附錄使用內建 Node）：
   ```powershell
   cd FreeWebCad
   .\node-v24.21.0-win-x64\node.exe node_modules\typescript\bin\tsc --noEmit
   .\node-v24.21.0-win-x64\node.exe node_modules\vitest\vitest.mjs run
   .\node-v24.21.0-win-x64\node.exe node_modules\vite\bin\vite.js build
   ```
4. 確認 0 Errors、0 Warnings，且所有 TypeScript 宣告無殘留 `any`。
5. 驗證通過後，將 `docs/MASTER_PLAN.md` 中的 `[ ] Task 4.3` 更新為 `[x] Task 4.3`。
6. **止損機制**：若遇布林 Common 運算退化例外連續 2 次無法排除，立即停手向使用者報告。
