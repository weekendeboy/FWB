# Task 2.29：姊妹圖元審計、真實 OCCT WASM 成面回歸與 Gate 2.F 終局放行

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.26, Task 2.27, Task 2.28 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.29：姊妹圖元審計、真實 OCCT WASM 成面回歸與 Gate 2.F 終局放行

#### 【第一步：雙憲法開工點讀（嚴格遵守 GEMINI.md 與 TESTING_CONSTITUTION.md）】
1. **最高指導雙憲法**：
   - 開工第一步必須先完整閱讀根目錄 `GEMINI.md`（五大鐵律）與 `TESTING_CONSTITUTION.md`（測試六大鐵律）。
   - **零業務代碼修改**：本任務為終局驗收模式（Hardening & Gate Mode），**嚴禁修改 `FreeWebCad/src/` 下任何前端業務產品程式碼**！所有修改僅限於測試檔 `e2e/*.spec.ts`、OCCT 測試檔與文件。
   - **零 C++ 讀取**：嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄。
2. **開工必讀檔案清單**：
   - `GEMINI.md`
   - `TESTING_CONSTITUTION.md`（重點遵循：鐵律一雙模式隔離、鐵律二四重真實取證、鐵律三舉一反三延伸排查、鐵律六環境防雷與五合一閘門）
   - `docs/tasks/task-2.26-line-tracking-arc-winding-trim-dedup.md`
   - `docs/tasks/task-2.27-slot-dof-rank-and-3pt-arc-slot.md`
   - `docs/tasks/task-2.28-smart-dimension-point-origin-center.md`
   - `docs/MASTER_PLAN.md`
```

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：全系統姊妹圖元舉一反三審計、真實 OCCT WASM 幾何成面驗證、全量 E2E 回歸與 Phase 2 終局封裝。
   - **零業務代碼修改**：**嚴禁修改 `FreeWebCad/src/` 下任何前端業務產品程式碼**！所有修改僅限於測試檔 `e2e/*.spec.ts`、OCCT 測試檔與文件。
   - **零 C++ 讀取**：嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、OCCT 記憶體零洩漏與自我檢查閘門）
   - `TESTING_CONSTITUTION.md`（測試專用最高憲法）
   - `docs/tasks/task-2.26-line-tracking-arc-winding-trim-dedup.md`
   - `docs/tasks/task-2.27-slot-dof-rank-and-3pt-arc-slot.md`
   - `docs/tasks/task-2.28-smart-dimension-point-origin-center.md`
   - `docs/MASTER_PLAN.md`

---

#### 【核心問題與技術目標】

##### 1. 姊妹工具舉一反三延伸排查
- 檢查項：
  1. **建構線與其他多邊形之原點追蹤**：確認建構線、正多邊形、三點矩形繪製時，吸附原點導引軸線不會產生誤加 `HORIZONTAL` / `VERTICAL` 約束現象。
  2. **相切弧與三點圓弧的順逆時針與優弧行為**：確認所有弧形繪製工具皆具備順時針/逆時針與大角度跨越支援。
  3. **左側關係面板（SketchRelationsPanel）對 `ORIGIN` 的相容性**：確認原點尺寸在左側面板中標籤清楚顯示為「原點 (0,0)」且不會拋出未定義屬性異常。
  4. **修剪與延伸（PowerTrim / ExtendSplit）對多重相交輪廓的約束拓撲清理**：驗證三線相交星形修剪、複雜網格修剪無殘留孤立或冗餘約束。

##### 2. 真實 OCCT WASM 4 種槽口成面與長跑零洩漏驗證
- 在 `src/workers/cad/__tests__/decomposedProfiles.occt.test.ts` 中擴充：
  1. 直槽口（Straight Slot）真實成面驗證。
  2. 中心槽口（Centerpoint Straight Slot）真實成面驗證。
  3. 圓弧槽口（Centerpoint Arc Slot）真實成面驗證。
  4. 三點圓弧槽口（3-Point Arc Slot）真實成面驗證。
  - 驗證上述 4 種槽口經 `makeWireFaces` 均產出唯一、有效之 `TopoDS_Face`，面積與理論值偏差 $< 0.1\%$。
  - 執行 1,000 次反覆建構長跑，驗證 `scope.dispose()` 後 WASM 線性記憶體零膨脹。

##### 3. Playwright E2E 實戰測試補全（Gate 2.F 測試套件）
- 新增 `e2e/wave3-gate2f-hardening.spec.ts`，涵蓋：
  1. 斜線吸附原點軸線時不變水平線，建立後能自由傾斜拖曳。
  2. 圓心弧順時針方向拉動成功建立順時針小弧與跨越 $180^\circ$ 優弧。
  3. 連續修剪相交兩線，檢查約束清單僅保留單一 `COINCIDENT`，求解狀態為 `UNDER_CONSTRAINED` 且 0 衝突 0 冗餘。
  4. 直槽口與中心槽口拉動圓弧端點保持跑道形狀不變形。
  5. 圓弧槽口建立後瞬間求解收斂（`status === 'SOLVED'`，`conflictingConstraints.length === 0`）。
  6. 三點圓弧槽口在四個象限均能自由朝滑鼠方向拱起。
  7. 智慧尺寸點選草圖原點與另一端點，成功建立標註並彈出輸入框。
  8. 智慧尺寸點選兩端點，動態切換水平/垂直/對齊尺寸並正確儲存。
  9. 智慧尺寸點選圓弧圓心與獨立點，成功建立中心距尺寸。

##### 4. Gate 2.F 終局驗收簽核與解鎖 Phase 3
- 更新 `docs/MASTER_PLAN.md`，將 Task 2.26 ～ Task 2.29 標記為 `[x]`，確認 Gate 2.F 完整收官，正式授權進入 Phase 3（Task 3.1 參數化 DAG 特徵樹引擎）。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
├── e2e/
│   └── wave3-gate2f-hardening.spec.ts                     # [NEW] 涵蓋 9 項最新問題的 Playwright E2E 硬斷言
├── src/workers/cad/__tests__/
│   └── decomposedProfiles.occt.test.ts                    # 擴充 4 種槽口真實 OCCT WASM 成面與長跑零洩漏
docs/
└── MASTER_PLAN.md                                         # 標記 Task 2.26~2.29 為 [x]，簽署 Gate 2.F
```
**⚠️ 邊界警語：本任務嚴格禁止修改 `src/` 下任何業務產品代碼！**

---

#### 【Gate 2.F 終局驗收放行標準（DoD）】
1. `npx tsc --noEmit`：**0 errors**。
2. `npm.cmd run test:occt`：**包含 4 種槽口成面在內的所有 OCCT WASM 測試 100% PASS**。
3. `npx vitest run`：**全部單元測試 100% PASS**。
4. `npm.cmd run test:e2e`：**包含既有 93 項 + Gate 2.F 新增項之 Playwright 測試 100% PASS**。
5. `npm.cmd run build`：**正式環境打包 0 errors**。
6. `docs/MASTER_PLAN.md`：**完成進度總表勾選與 Gate 2.F 簽署**。
