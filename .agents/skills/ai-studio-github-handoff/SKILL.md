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
  - AI Studio 雲端沙盒無 `.git` 目錄與私有倉庫認證，且 `Settings -> GitHub -> More options` 僅支援 **`Force push to weekendeboy/FWB`** 覆寫遠端預設分支 `master`。
  - **開工前防呆**：先確認 `fwb/verified` 已備份最新基準（`git push fwb master:verified`），再讓使用者於 AI Studio 點 `Force push to weekendeboy/FWB`。
- **`ai-studio/<examId>`**（如 `ai-studio/301-1`）：推送此分支即自動觸發 `.github/workflows/exam-verification.yml`，並由工作流依分支名自動只跑該題 `exam-<examId>-headless.occt.test.ts`（免跑全套 18 分鐘）。

## 2. 從 `fwb/master` 安全提取修復（嚴禁整支 merge）

AI Studio 的 Force push 會夾帶 `postinstall` 重寫後的 `FreeWebCad/package-lock.json`（遺失 `resolved`/`integrity`）以及上傳投影片至 `public/assets/aistudio/`，**絕對禁止**直接 `git merge fwb/master`：

1. 抓取遠端並檢視差異清單：
   - `git fetch fwb`（Windows 沙盒對 `.git/FETCH_HEAD` 無寫權，需 `BypassSandbox: true`）
   - `git diff --stat verified..fwb/master`
2. **只簽出幾何／測試／交接檔**至工作分支 `ai-studio/<examId>`（同樣需 `BypassSandbox: true`）：
   - `git checkout fwb/master -- FreeWebCad/src/... docs/handoff/exam-<examId>.json docs/handoff/exam-<examId>.md`
   - **既有共用雲端啟動橋接（已納入 `master`/`verified`，切勿刪除以免 AI Studio Pull 後 `bun install` 失敗）**：根目錄 `package.json`、`metadata.json`，以及 `FreeWebCad/vite.config.ts` 內的 `allowedHosts: true` 與 `hmr`。
   - **必須排除的雲端副作用檔**：`FreeWebCad/package-lock.json`、`public/assets/aistudio/**`、`FreeWebCad/package.json`（非必要不升級套件）、`FreeWebCad/index.html`（禁止破壞 `--base=/FWB/` 部署）。

## 3. 雙端分階段驗證與常見回歸檢查

1. **階段一覆核（本機無頭 OCCT）**：
   - 跑 `tsc --noEmit` 與 `exam-<examId>-headless.occt.test.ts`。
   - 若修改 `makeFilletChamfer.ts` / `filletShapeHealer.ts`，務必一併加跑 `filletHybridRecovery.occt.test.ts` 與 `variableFillet.occt.test.ts`。
2. **階段二全 UI E2E（Windows 必用 `BypassSandbox: true`）**：
   - Playwright 在 Windows 沙盒內雖可啟動 Vite 與 Chromium，但測試結束關閉 `webServer` 子進程時會卡住；請依 Playbook §7.1 一律以 `BypassSandbox: true` 執行：
     `& ".\node-v24.21.0-win-x64\node.exe" .\node_modules\@playwright\test\cli.js test e2e/<spec>.spec.ts --reporter=line`
3. **收尾與推送**：
   - 更新 `docs/handoff/exam-<examId>.json`（`"phase": "done"`）與 `.md`，通過完整 Self-Check Gate（`tsc --noEmit`、`vitest run`、`vite build`）後，經使用者同意再 `--no-ff` 併入 `master` / `verified`、建立 `baseline-<examId>-phase2` tag 並推送 `fwb`。
