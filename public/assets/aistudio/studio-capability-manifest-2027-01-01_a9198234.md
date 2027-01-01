# Studio 派工：capability manifest + window API 文件化（2027-01-01）

問題：外部 AI 讀 JSON 規格靠抽屜下拉慢慢翻，慢且易漏（box 原點猜錯）。
目標：AI 一次取得完整規格直接呼叫，不翻 UI。

要求：
1. capability manifest：一份精簡 JSON（window.fwcHeadless.manifest() 或靜態檔），含全部 Part/ASM 操作、參數 schema、座標約定（原點/軸向/單位）、選取器、錯誤碼、最小範例。由既有型別/registry 生成，避免手寫漂移；加測試斷言 manifest 操作清單與實際 registry 一致。
2. window API 文件化：execute/preview/commit/snapshot 等入口穩定命名，manifest 內說明呼叫方式。
3. 抽屜 UI 改為顯示 manifest 摘要+複製按鈕（取代下拉長文），保留貼上執行。
驗收：tsc/vitest/E2E/build 全過；manifest 大小合理（精簡）；修完同步部署，回報根因式說明、改動檔案、manifest 範例片段、測試證據。
