# Task 3.68: Playwright 實體 GPU 硬體加速（取代 SwiftShader）與 `302-1` Stage 2 Fillet R5 (`___cxa_is_pointer_type`) 阻塞解除

**狀態**：已完成（通過全部門檻驗收）
**依賴**：Task 3.66、Task 3.67（Playwright Node STEP 真值直算、階段降頻、Worker 快照對拍基準已到位）

---

## 一、背景與問題定義

1. **目標一：Playwright 無頭瀏覽器啟用實體 GPU 硬體加速**
   - 先前 `FreeWebCad/playwright.config.ts` 硬編碼 `--use-angle=swiftshader`，使 Headless Chromium 以 CPU 軟體模擬 WebGL 渲染 3D B-Rep 與邊線拾取（RTX 4070 實體 GPU 完全閒置）。
   - 前置探針已驗證本機具 `NVIDIA GeForce RTX 4070`，且在 Playwright `headless: true` 下改用 `--use-gl=angle --use-angle=d3d11 --enable-gpu --enable-webgl --ignore-gpu-blocklist` 後，WebGL `UNMASKED_RENDERER_WEBGL` 直接回報 `ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 ... Direct3D11)`。
   - 需在 `playwright.config.ts` 切換為硬體 D3D11 ANGLE（僅在 `process.env.CI && process.platform === 'linux'` 等無實體 GPU 環境保留 SwiftShader 後備），並實測 GPU 模式下 E2E 耗時與 `--workers=2` 平行穩定度。

2. **目標二：解除 `302-1` Stage 2 Fillet R5 (`___cxa_is_pointer_type`) 阻塞並通過全 UI 驗收**
   - 在 Task 3.66 修正 `Revolve` / `Groove` 軸選取後，Browser E2E `exam-302-1-bottle.spec.ts` Stage 1 已過關，但 Stage 2 `Fillet R5` 仍拋出 `Fillet operation aborted: ___cxa_is_pointer_type is not defined`。
   - 嚴格遵守 `cad-full-ui-modeling-playbook.md` §7.3「單次唯讀快照 -> 5 秒無頭對拍 -> 根因修復」與 `GEMINI.md` 兩次不過即止損原則：先擷取 Browser Stage 1 / `Fillet R5` 參數與拓撲快照，於 Node OCCT 無頭對拍重現差異，修正根本原因後跑通 `exam-302-1-bottle.spec.ts` Stage 1 -> Stage 2 (`Shell 2.0mm` 等原始尺寸) -> Stage 3 (`Thread` + `Embossed Text`) 及雙門檻 STEP 幾何體積/邊界驗收（體積誤差 ≤ 2%、排序 Span 誤差 ≤ 0.5 mm、零 runtime error）。

---

## 二、修改檔案範圍

- `FreeWebCad/playwright.config.ts`：啟用 D3D11 硬體 GPU ANGLE（並實測 `--workers=2` vs `--workers=1`，確認序列單工避免 WASM CPU 爭奪）
- `FreeWebCad/src/workers/cad/TNPEngine.ts`：`areCurveTypesCompatible` 開放圓錐曲線與 NURBS `BSPLINE` 互通（維持 `LINE` 嚴格隔離），快速路徑 `dSize < 5e-3` 容許離散網格弦長誤差
- `FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts`：強化多邊逐一退讓迴圈對 `currentShape` 重解析即時 `TopoDS_Edge` 與 `OCCTScope` 釋放
- `FreeWebCad/src/ui/LeftPanel/HelixPropertyManager.tsx`、`SurfaceEditPropertyManager.tsx`、`SurfaceHybridPropertyManager.tsx`：過濾預設基準面 `plane-front`/`plane-top`/`plane-right` 避免與 `DEFAULT_PLANES` 產生重複 React `key`
- `FreeWebCad/e2e/exam-302-1-bottle.spec.ts`：保持原始題目尺寸，完成 Stage 1~3 全 UI 驗收
- `FreeWebCad/e2e/exam-308-3-upper-housing.spec.ts`：`panSketch2DToCenterUI` 改由 Canvas 中心點分段起拖並於縮放迴圈後等待相機穩定，消除硬體 GPU 高幀率下起拖點落出 Canvas 邊界之競爭問題
- `FreeWebCad/src/workers/__tests__/tnpConfidenceAndCircleEdge.occt.test.ts`：新增 Test 4 驗證網格 `CIRCLE` 對接 OCCT `BSPLINE` 圓弧邊與同心小圓防誤選
- `docs/MASTER_PLAN.md`：核銷 `Task 3.66` 與 `Task 3.68` (`[x]`)

---

## 三、驗收門檻

1. Playwright 無頭實測確認 WebGL `UNMASKED_RENDERER_WEBGL` 指向實體 NVIDIA GPU（非 SwiftShader）。
2. `npx tsc --noEmit`：Exit Code `0`。
3. `npm run test` & `npm run test:occt`：全數通過。
4. `npx playwright test e2e/exam-308-1-rotary-base.spec.ts e2e/exam-308-2-blade.spec.ts e2e/exam-302-1-bottle.spec.ts e2e/exam-308-3-upper-housing.spec.ts --reporter=list`：四題全數 PASS，0 error。
5. `npm run build`：Exit Code `0`。
