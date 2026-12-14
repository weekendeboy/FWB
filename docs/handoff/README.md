# FreeWebCAD 雙端協作交接協議（AI Studio Gemini ⇄ GitHub ⇄ Antigravity）

本目錄用於在 **Google AI Studio (`FWB`)**、**GitHub (`weekendeboy/FWB.git`)** 與 **本機 Antigravity Studio** 之間傳遞「丙級／乙級零件建模」的最小必要基準資料，嚴格對齊 [cad-full-ui-modeling-playbook.md](../guides/cad-full-ui-modeling-playbook.md) 的兩階段驗證法，避免把整段對話或數千行日誌塞入 Context。

---

## 一、分支與寫入權限規範

1. **`master`**：受保護黃金基準線，僅由本機 Antigravity 在 **階段一（無頭 OCCT）＋階段二（全 UI Playwright E2E）皆 100% 通過** 後執行 `--no-ff` 合併，並標記 `baseline-<題號>-phase1` / `baseline-<題號>-phase2`。
2. **`ai-studio/<題號>`**（例如 `ai-studio/304-2`）：AI Studio 端（Gemini）開發階段一無頭測試、調整 `FreeWebCad/src/` 核心或 UI 時使用，完成無頭驗證後 Push 至此分支。
3. **`e2e/<題號>`**（例如 `e2e/304-2`）：本機 Antigravity 從 `ai-studio/<題號>` 切出，負責覆核階段一並撰寫／執行階段二全 UI Playwright E2E。

---

## 二、交接檔案命名與用途

每道題目在 `docs/handoff/` 下對應一組輕量交接檔（複製範本建立）：

- `docs/handoff/exam-<題號>.json`（由 [exam-template.json](./exam-template.json) 複製）
  - 機器可讀狀態與基準：`truth`（由 `FreeWebCad/scripts/inspect-step.mjs` 產出）、`milestones`（每步 `{ step, featureType, faces, vol }`）、`lastRun`（最新執行狀態與分歧點）。
- `docs/handoff/exam-<題號>.md`（由 [exam-template.md](./exam-template.md) 複製）
  - 人機可讀摘要：識圖防呆核對表（凹凸方向、`Ø → R` 換算、包圍盒邊界、共通拔模／圓角附註）、特徵樹計畫與除錯停損紀錄。

---

## 三、標準交接節奏

### 1. 階段一完成（AI Studio Gemini ➔ GitHub ➔ Antigravity）
AI Studio 端完成 `FreeWebCad/src/workers/__tests__/exam-<題號>-headless.occt.test.ts` 並通過下列檢查後：
```bash
cd FreeWebCad
node scripts/inspect-step.mjs e2e/fixtures/<part>.stp --json
npm run build
npm run test:occt -- src/workers/__tests__/exam-<題號>-headless.occt.test.ts
```
將基準寫入 `docs/handoff/exam-<題號>.json` 與 `.md`，設定 `"phase": "phase1_passed"`，Commit & Push 至 `ai-studio/<題號>`（GitHub Actions `exam-verification.yml` 會自動執行 `headless-occt` 複核）。

### 2. 階段二全 UI E2E（Antigravity 本機 ➔ GitHub）
本機 `git fetch fwb` 拉取 `ai-studio/<題號>`，覆核無頭測試通過後，切出 `e2e/<題號>` 撰寫 `FreeWebCad/e2e/exam-<題號>-*.spec.ts` 並以本機 GPU 執行全 UI 驗證：
- **PASS**：更新 `docs/handoff/exam-<題號>.json` 為 `"phase": "done"`，執行 Self-Check Gate 後合併回 `master`。
- **FAIL（核心／TNP／幾何問題）**：對照 `milestones` 記錄首次面數／體積出現分歧的 `divergeStep`、`featureErrors` 與根因假設寫入 `lastRun`，Push 回分支或貼給 AI Studio Gemini 接手修復；遵循「同一卡點最多 2 次即停損」原則。
