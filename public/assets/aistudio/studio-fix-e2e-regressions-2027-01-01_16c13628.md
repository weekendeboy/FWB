# Studio 修復派工：E2E 回歸（2027-01-01）

背景：7903a7f 版經 Antigravity 本機全套測試：tsc/build 0 錯誤；vitest 1135 通過 1 失敗；平板 E2E 8 項失敗（基線 9897bb3 為 24 通過），橫向與直向各 4 項。本機 master 因此未合併此版。

## 失敗清單（名稱為已知，精確訊息請自行重跑測試取得）
1. vitest touchGestureAndStylus「草圖模式下雙指縮放／平移」：雙指操作改由 SketchOverlay 接管後回歸。
2. E2E exam-302-1-bottle
3. E2E tabletFullModelingLoop
4. E2E tabletLayoutAndDrawer
5. E2E tabletSketchAndKeypad
6. E2E exam-308-2-blade（另確認 OCCT 布林零切除問題是否仍存在）
7. 其餘 3 項 E2E 請重跑平板 E2E 全套自行列出（橫向+直向共 8 項）。

## 另外三項（本機曾修、此版未帶到）
8. TouchNavigationCluster（搖桿）壓過左側抽屜攔截點擊：抽屜開啟時搖桿應隱藏，抽屜 z-index 高於搖桿。
9. SketchSelectionActionBar 切到標註工具後沒有隱藏：標註工具下應隱藏選取列。
10. makeLoft 布林強健性。

## 要求
- 先重跑 vitest 與平板 E2E 複現全部失敗，逐項找根因再修，不要用猜的連續試修法；同一前提失敗兩次就質疑前提。
- 修復不得破壞已驗證功能：點面建草圖、mate 選面與重合、測量、尺寸回編、倒角參數條、擠出預設草圖、組合 JSON（ASM_*）。
- 驗收：tsc 0 錯誤、vitest 全過、平板 E2E 回到基線 24 通過（或說明剩餘失敗原因）、vite build 通過。回報每項根因、改了哪些檔案、測試證據；沒實測的明說。
- 修完同步 GitHub 部署。
