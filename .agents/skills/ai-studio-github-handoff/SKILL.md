---
name: ai-studio-github-handoff
description: >-
  Runbook for coordinating FreeWebCAD Level-C/B exam modeling and kernel fixes
  between local Antigravity Studio, GitHub (weekendeboy/FWB.git), and Google AI
  Studio (FWB app). Use when handing off Phase 1 headless OCCT work to AI
  Studio Gemini, extracting verified fixes from fwb/master without pulling cloud
  Vite config, running Phase 2 full-UI Playwright E2E, or troubleshooting AI
  Studio GitHub sync and Windows sandbox git/Playwright hangs.
---

# AI Studio ⇄ GitHub ⇄ Antigravity 雙端連動手冊

## 1. 倉庫與分支隔離架構（`fwb` vs `origin`）

- **`fwb/verified` 與本機 `master`**：受保護的乾淨黃金基準線（`--no-ff` 合併＋`baseline-<id>-phase2` tag 所在處）。
- **`fwb/master`（AI Studio 專用收件匣 / Dropbox）**：
  - 新版 AI Studio GitHub 同步面板（`ms-github-sync-panel`）已移除 `More options -> Force push`，改採 **`Step 1: Pull changes to Google AI Studio`** / **`Step 2: Push changes to GitHub`**。
  - **開工前防呆**：先確認 `fwb/verified` 已備份最新基準（`git push fwb master:verified`），並提醒使用者在派工新階段前**先點 `Step 1: Pull changes to Google AI Studio`**，避免後續 `Step 2: Push changes to GitHub` 因雙邊分叉反灰鎖定。
  - **分叉解鎖急救（雲端已有未推送成果時）**：**嚴禁點 Pull**（會覆蓋雲端成果）；保持本機 `master`/`verified`/`fwb/verified` 不動，暫時將 `fwb/master` 強推回 AI Studio 上次基準 commit，接著在 AI Studio 切換分頁（`Versions` → `GitHub`，不重整頁面）即可重新解鎖 `Push changes to GitHub`。
- **`ai-studio/<examId>`**（如 `ai-studio/301-1`）：推送此分支即自動觸發 `.github/workflows/exam-verification.yml`，並由工作流依分支名自動只跑該題 `exam-<examId>-headless.occt.test.ts`（免跑全套 18 分鐘）。

## 2. 從 `fwb/master` 安全提取修復（嚴禁整支 merge）

AI Studio 推送常夾帶重寫後的 `FreeWebCad/package-lock.json`、根目錄 `package-lock.json`（遺失 `resolved`/`integrity`）以及上傳資產至 `public/assets/aistudio/`，**絕對禁止**直接 `git merge fwb/master`：

1. 抓取遠端並檢視差異清單：
   - `git fetch fwb`（Windows 沙盒對 `.git/FETCH_HEAD` 與 `.git/index.lock` 均無寫入權，凡 `fetch / checkout / add / commit / merge / tag / push` 等 git 寫入指令一律採 `BypassSandbox: true`）
   - `git diff --stat verified..fwb/master` 與 `git diff --name-status verified..fwb/master`
   - **必查異常刪檔**：除了排除 `package-lock.json` 與 `public/assets/aistudio/` 外，亦須檢查 `git diff --stat verified..fwb/master` 是否出現未授權的大幅刪檔（例如 AI Studio `4995139` 曾誤刪 `FreeWebCad/e2e/stlManufacturingExport.spec.ts` -701 行）；確認後僅逐檔簽出授權的 `.ts` 檔案。
   - **Phase 1B 與 E2E 混裝分流**：若 `fwb/master` 同時包含 Phase 1B（`FreeWebCad/src/workers/__tests__/exam-*-constrained.occt.test.ts`、`docs/handoff/exam-*`）與平板 E2E 檔案（`FreeWebCad/e2e/tablet/*.tablet.spec.ts`），須依當次任務授權範圍分流簽出，或主動向使用者確認是否一併驗收納管。
2. **只簽出幾何／測試／交接檔**至工作分支 `ai-studio/<examId>`（同樣需 `BypassSandbox: true`）：
   - `git checkout fwb/master -- FreeWebCad/src/... docs/handoff/exam-<examId>.json docs/handoff/exam-<examId>.md`
   - **既有共用雲端啟動橋接（已納入 `master`/`verified`，切勿刪除以免 AI Studio Pull 後 `bun install` 失敗）**：根目錄 `package.json`、`metadata.json`，以及 `FreeWebCad/vite.config.ts` 內的 `allowedHosts: true` 與 `hmr`。
   - **必須排除的雲端副作用檔**：根目錄 `package-lock.json`、`FreeWebCad/package-lock.json`、`public/assets/aistudio/**`、`FreeWebCad/package.json`（非必要不升級套件）、非授權之 `FreeWebCad/index.html` 改動（若授權修改 PWA/meta，必須保留 `/src/main.tsx` 並加驗 `vite build --base=/FWB/`）。

## 3. 雙端分階段驗證與常見回歸檢查

1. **階段一覆核（本機無頭 OCCT）**：
   - 跑 `tsc --noEmit` 與 `exam-<examId>-headless.occt.test.ts`。
   - 若修改 `makeFilletChamfer.ts` / `filletShapeHealer.ts`，務必一併加跑 `filletHybridRecovery.occt.test.ts` 與 `variableFillet.occt.test.ts`。
2. **階段二全 UI E2E（Windows 必用 `BypassSandbox: true`）**：
   - **AI Studio 雲端容器未預裝 Playwright Chromium**：AI Studio 回報 E2E「完成」僅代表通過 `tsc --noEmit`、`vite build` 與無頭 `vitest`（`*.occt.test.ts`），**未實際執行瀏覽器 E2E**；凡 `.spec.ts` / `.tablet.spec.ts` 一律須回到本機 Windows 以 `BypassSandbox: true` 實跑 Playwright 作為唯一驗收依據。
   - Playwright 在 Windows 沙盒內雖可啟動 Vite 與 Chromium，但測試結束關閉 `webServer` 子進程時會卡住；請依 Playbook §7.1 一律以 `BypassSandbox: true` 執行：
     `& ".\node-v24.21.0-win-x64\node.exe" .\node_modules\@playwright\test\cli.js test e2e/<spec>.spec.ts --reporter=line`
   - **桌機全量 66 支回歸基準**：固定加上 `--project=chromium --workers=1 --trace=off`，避免預設 `retain-on-failure` 虛增耗時並與 Wave 3B/3C 同條件對照；執行完畢須還原自動重繪的受版控截圖 PNG（`FreeWebCad/e2e/screenshots/` 與 `FreeWebCad/test-reports/phase1-to-3-deep-audit/snapshots/`）。
   - **平板雙視埠 E2E**：`test e2e/tablet/ --project=tablet-landscape --project=tablet-portrait --reporter=line`。
   - **子路徑建置驗證**：觸及 `index.html` 或 `public/`（如 PWA manifest／圖示）時，一併驗證 `vite build --base=/FWB/` 零錯誤且 `dist/` 相對路徑正確。
3. **收尾與推送**：
   - 確認根目錄 AI Studio 橋接檔皆處於追蹤狀態：`git ls-files package.json metadata.json FreeWebCad/vite.config.ts`。
   - 更新 `docs/handoff/exam-<examId>.json`（`"phase": "done"`）與 `.md`，通過完整 Self-Check Gate（`tsc --noEmit`、`vitest run`、`vite build`）後，經使用者同意再：
     1. 於工作分支提交後 `--no-ff` 併入本機 `master`（並 `git branch -f verified master`）；
     2. 建立本機／遠端版次標籤（如 `exam-<examId>-pass` 或 `baseline-<examId>-phase2`）；
     3. 推送雙遠端：`git push fwb master:verified`（fast-forward）、`git push --force-with-lease fwb master:master`（清掉遠端 `fwb/master` 先前夾帶鎖檔的 AI Studio Force Push 分叉歷史），以及 `git push fwb tag <tagName>`。
     4. **同步回 AI Studio（拉取方向防呆）**：於 AI Studio 的 GitHub 同步面板務必點擊 **`Step 1: Pull changes to Google AI Studio`**，切勿誤按推送覆寫剛合併的 `master`。

## 4. 階段 1B（無頭全約束）交接給 AI Studio 的標準提示詞範本

當階段 1A（純座標無頭 OCCT `exam-<id>-headless.occt.test.ts`）對齊完成、需請 AI Studio 接手建立 `FreeWebCad/src/workers/__tests__/exam-<id>-constrained.occt.test.ts` 時，派工提示詞一律必須包含以下四項硬規定：

```text
請依 docs/handoff/exam-<id>.md 與 exam-<id>-headless.occt.test.ts 為 Exam <id> 建立階段 1B 無頭全約束測試：FreeWebCad/src/workers/__tests__/exam-<id>-constrained.occt.test.ts，並嚴格遵守：
1. 正式 PlaneGCS WASM 全約束驗證：所有草圖一律經由官方 PlaneGCSSolver（WASM）實際求解，並斷言每張草圖皆達成 DOF === 0（FULLY_CONSTRAINED）、redundants === 0、conflicting === 0。
2. 嚴禁濫用 FIXED 約束：除原點錨定（ORIGIN）外，其餘所有頂點與圖元一律由真實幾何關係（HORIZONTAL/VERTICAL/PARALLEL/PERPENDICULAR/TANGENT/COINCIDENT/CONCENTRIC 等）與工程尺寸（DISTANCE/DISTANCE_X/DISTANCE_Y/RADIUS/ANGLE）驅動，禁止以 FIXED 鎖座標替代。
3. 強制初始座標微擾（±0.3 ~ 0.5 mm）：送入 PlaneGCSSolver 求解前，必須對所有非原點初始座標施加 ±0.3 ~ 0.5 mm 的偏移擾動，驗證求解器確實能由偏離初值收斂回精確工程尺寸（同時真實重現 PlaneGCS 微小求解殘差，提早暴露 3D 布林擦邊、共面合併失敗或次微米跨軸等核心 Bug）。
4. 支援 EXPORT_WCAD=1 匯出：當環境變數 EXPORT_WCAD=1 時，於 Stage 3 通過後匯出帶完整草圖實體與約束紀錄之 docs/handoff/exam-<id>-constrained.wcad（並執行 .wcad 讀回健檢斷言）。
```
