# Exam `<題號>` 雙端交接備忘（`<零件名稱>`）

- **對應 JSON 基準**：`docs/handoff/exam-<題號>.json`
- **標準 STEP 檔**：`FreeWebCad/e2e/fixtures/<part>.stp`
- **無頭測試**：`FreeWebCad/src/workers/__tests__/exam-<題號>-headless.occt.test.ts`
- **全 UI E2E**：`FreeWebCad/e2e/exam-<題號>-*.spec.ts`

---

## 1. 識圖防呆核對表（動手前必填）

1. **凹凸方向確認**：
   - （例：左端凸緣為外凸 `PAD`，非內凹 `POCKET`）
2. **`Ø` 直徑轉 `R` 半徑換算表**：
   - `Ø__ → R__`
   - `Ø__ → R__`
3. **全域包圍盒邊界（降冪 `sortedSpans`）**：
   - `[max, mid, min]` = `[__, __, __] mm`（註明是否包含下伸段、凸耳或卡扣）
4. **未標註共通規格與附註**：
   - 拔模角：`__°` ／ 未標註圓角：`R__` ／ 倒角：`__×45°`

---

## 2. 定案特徵樹與里程碑（階段一輸出 ➔ 階段二沿用）

| Step | 基準面／附著面 | 特徵類型 | 關鍵尺寸與約束摘要 | 預期面數 `faces` | 預期體積 `vol` |
| :---: | :--- | :--- | :--- | :---: | :---: |
| 1 | `前基準面 (Z=0)` | `PAD` | | | |

---

## 3. 階段一無頭對齊數據（`inspect-step.mjs` vs `DAGEngine`）

| 指標 | Ground Truth (`.stp`) | 無頭建模結果 | 誤差 / 狀態 |
| :--- | :---: | :---: | :---: |
| `solids` | `1` | | |
| `faces` | | | |
| `volume` | | | `%` (`<= 1.5%`) |
| `sortedSpans` | `[ , , ]` | `[ , , ]` | `<= 0.5 mm` |
| `surfaces` (`plane/cyl/cone/torus/sphere/rev/bspline`) | | | |

---

## 4. 停損與跨端除錯交接紀錄（遇卡點才填，最多 2 次重試）

- **卡點階段**：`階段一無頭` / `階段二全 UI`
- **首次分歧 Step**：`Step __`（預期面數 `__` 實測 `__`）
- **錯誤訊息與觸發位置**：
  - `featureErrors`：
  - 檔案與行號：
- **已排除的 2 個假設**：
  1.
  2.
- **建議下一端接手動作**：
  - （例如：由 AI Studio Gemini 檢查 `FreeWebCad/src/workers/cad/...`，或由本機 Antigravity 調整 `clickWorld3D` 仰角）
