# Task 4.5: Gate 4.A — Phase 4A 組合件基礎架構終局驗收閘門

- **階段**：Phase 4A（最小可行組合與基礎結合）
- **測試套件**：`FreeWebCad/e2e/assembly-foundation-gate4a.spec.ts`
- **驗收項目**：
  1. UI 切換「組合件」分頁、開啟 `InsertComponentDialog` 插入底板與圓銷、驗證 `AssemblyManagerTree` `(f)`/`(-)` 顯示與固定/浮動切換。
  2. Headless `window.fwcHeadless.asm.*` 語意查詢孔洞/圓銷、建立 `CONCENTRIC` + `COINCIDENT` 栓孔結合（DOF `6 → 1`）、鎖定旋轉（DOF `→ 0`）、注入衝突 `DISTANCE` 自動原子回滾。
  3. 20 實例（4 獨立原型）`.wcasm` 匯出/清除/重載，位姿誤差 `< 1e-6 mm`、畫面非空白且零執行期錯誤。
  4. 五大自我檢查閘門：`tsc --noEmit`、`vitest run`、`vitest.occt.config.ts`、`playwright test`、`vite build` 全數 PASS。
