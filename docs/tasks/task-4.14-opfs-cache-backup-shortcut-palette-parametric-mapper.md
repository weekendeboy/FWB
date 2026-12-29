# Task 4.14｜OPFS 同步快取、StorageQuota、BackupManager、`ShortcutPalette` 與 `ParametricMapper`

- **狀態**：`[x]` 已完成並通過 Gate 4.C
- **基線**：`baseline-occt-8.0.2` (`occt-8.0.2-bce8225`)
- **核心交付**：
  - 新增 `FreeWebCad/src/workers/cad/opfsCache.ts`（Worker 端 `createSyncAccessHandle({ mode: 'read-only' })` 併發讀取 `<sha256>.brep.bin`/`.mesh.bin`，含無參數 handle / async / Node 記憶體退回）。
  - 新增 `FreeWebCad/src/utils/storageQuota.ts`（`navigator.storage.persist()`、`estimate()` 與 LRU 淘汰鍵值計算）。
  - 新增 `FreeWebCad/src/utils/backupManager.ts`（防抖動 `.tmp` 原子寫入 `.wcad`/`.wcasm` 快照與崩潰復原檢查）。
  - 新增 `FreeWebCad/src/viewport/ShortcutPalette.tsx`（掛載於 `App.tsx`，訂閱 `S` 鍵與 `Esc`，動態切換草圖 / 組裝 / 零件三情境指令盤）。
  - 新增 `FreeWebCad/src/io/fcstd/ParametricMapper.ts`（FreeCAD `Sketcher`/`PartDesign` 轉譯為原生 `DocumentTree`，不支援特徵安全降級 `IMPORTED_SOLID`）。
- **定向測試**：`src/utils/__tests__/opfsAndBackup.test.ts` **3/3 PASS**、`src/ui/__tests__/shortcutPaletteAndBomUi.test.tsx` **2/2 PASS**。
