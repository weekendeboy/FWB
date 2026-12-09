# Task 2.22：幾何產生器統一架構、中心矩形無衝突約束、槽口圖元拆解與圓弧圓心拾取/約束

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.21 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.22：幾何產生器統一架構、中心矩形無衝突約束、槽口圖元拆解與圓弧圓心拾取/約束

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：2D 繪圖產生器重構、約束拓撲推論與視埠拾取幾何計算任務。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、架構邊界與自我檢查閘門）
   - `test-reports/phase2-audit/FAILURE_REGISTER.md`（FAIL-01, Issue 1, 7, 10, 11, 12 根因定位）
   - `test-reports/phase2-audit/WAVE2_EXTRAPOLATION_AUDIT.md`（DEF-01, DEF-02, DEF-03, DEF-04, DEF-11, DEF-12 精確診斷）
   - `FreeWebCad/src/utils/sketchGeometry.ts`（既有產生器邏輯）
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`（視埠互動與畫布繪製、拾取邏輯）
   - `FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx`（約束建立面板）
   - `FreeWebCad/src/types/sketch.ts`（圖元與約束型別）

---

#### 【核心問題與技術目標】
1. **解決 FAIL-01 / DEF-01 (Issue 1 中心矩形初始過度定義)**：
   - 目前 `createCenterRectangle` 為中心點同時加上了對角線 1 的 `MIDPOINT` 與對角線 2 的 `MIDPOINT`（共 14 條約束）。幾何上兩條互相平分的對角線自動決定同一中心，雙重中點約束引發 PlaneGCS 冗餘/衝突，初始即 `OVER_CONSTRAINED`。
   - **目標**：精確調整為 13 條約束系統，只在對角線 1 加 `MIDPOINT`，移除對角線 2 的中點約束。未鎖定原點時自由度 DOF 必須為 4（中心點 $x,y$ + 寬 + 高），且 PlaneGCS 回報 `UNDER_CONSTRAINED` 零衝突！
2. **解決 DEF-02 (Issue 11 槽口圖元未拆解)**：
   - 目前直槽口與中心槽口在畫布上直接推入一個封閉的自訂 `SLOT` 圖元，使用者無法獨立選取直邊、圓弧邊下尺寸或相切約束。
   - **目標**：直槽口與中心槽口繪製時統一分解為「2 條直線 + 2 條圓弧 + 1 條中心線」，自動附加 4 個端點重合、2 個相切、1 個等半徑約束。
3. **解決 DEF-03 & DEF-04 (Issue 12 槽口與平行四邊形水平/垂直推論)**：
   - 繪製接近水平或垂直時，槽口中心線與平行四邊形底邊未自動加入 `HORIZONTAL` / `VERTICAL` 約束。
   - **目標**：加入對齊閾值推論（角度偏差 $< 5^\circ$ 自動加上水平/垂直約束）。
4. **解決 DEF-11 & DEF-12 (Issue 7, 10 圓弧圓心拾取與水平/垂直約束)**：
   - 圓弧圓心目前未被視為一級可拾取點，無法選取圓心與原點或其他頂點做水平/垂直/重合約束。
   - **目標**：在 `SketchOverlay.tsx` 中將圓弧圓心（`subIndex: 2`）渲染為半透明十字/錨點並納入 hit-test 拾取；在 `SketchRelationsPanel.tsx` 中將圓心視為有效點目標，允許建立幾何約束。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── sketch.ts                                          # 保持向下相容，嚴禁刪除 SLOT 型別
├── utils/
│   ├── sketchGeometry.ts                                  # 重構產生器，修正中心矩形與槽口拆解
│   └── __tests__/
│       └── sketchGeometry.test.ts                         # 產生器拆解與約束驗證
├── viewport/
│   ├── generators/                                        # [NEW] 模組化幾何產生器
│   │   ├── centerRectangleGenerator.ts                    # 13 約束中心矩形產生器
│   │   ├── slotDecomposer.ts                              # 槽口 2 Line + 2 Arc + Centerline 分解器
│   │   └── autoInference.ts                               # 水平/垂直與對稱自動推論器
│   ├── SketchOverlay.tsx                                  # 圓弧圓心 (subIndex: 2) 渲染、拾取與高亮
│   └── __tests__/
│       └── generators.test.ts                             # [NEW] 產生器整合測試
└── ui/
    └── LeftPanel/
        └── SketchRelationsPanel.tsx                       # 支援圓弧圓心點約束建立 (水平/垂直/重合)
```

---

#### 【幾何、數學與演算法規格】

##### 1. 中心矩形 13 約束數學系統 (`centerRectangleGenerator.ts`)
- **圖元組成**：
  - 4 條邊界實體線：$L_1, L_2, L_3, L_4$。
  - 2 條對角建構線：$D_1 (\text{p1} \to \text{p3}), D_2 (\text{p2} \to \text{p4})$。
  - 1 個中心頂點：$P_{\text{center}}$（或對角線交點）。
- **13 條黃金約束集合**：
  - 4 條角點重合：$L_1 \cap L_2, L_2 \cap L_3, L_3 \cap L_4, L_4 \cap L_1$（`COINCIDENT`）。
  - 2 條邊線正交定位：$L_1$ `HORIZONTAL`, $L_2$ `VERTICAL`（或 $L_1 \parallel L_3, L_2 \parallel L_4$）。
  - 4 條對角線端點重合：$D_1$ 端點重合於 $p_1, p_3$；$D_2$ 端點重合於 $p_2, p_4$。
  - ⚠️ **關鍵唯一中點約束**：**只在 $D_1$ 加上 $P_{\text{center}}$ 的 `MIDPOINT` 約束（1 條）**。**絕對禁止**在 $D_2$ 上加上第 2 條中點約束！
  - 2 條長度等長（由對角線與正交自然封閉）：總計 13 條獨立約束。
- **自由度斷言**：
  - 4 條線 $\times 4 = 16$；2 條對角線 $\times 4 = 8$；1 個中心點 $\times 2 = 2$。總參數 $= 26$。
  - 約束扣除後自由度嚴格為：$\text{DOF} = 4$（未鎖原點時中心點 $X, Y$ + 矩形寬度 + 矩形高度）。
  - PlaneGCS WASM 求解必須回報 `UNDER_CONSTRAINED`，`conflictingConstraints.length === 0`。

##### 2. 槽口拆解為獨立圖元規格 (`slotDecomposer.ts`)
- **拆解圖元集合**：
  - 2 條平行直線：$L_{\text{top}}, L_{\text{bottom}}$。
  - 2 條封閉半圓弧：$A_{\text{left}}, A_{\text{right}}$。
  - 1 條中心參考建構線：$L_{\text{center}}$（`isConstruction: true`）。
- **約束拓撲集合**：
  - 4 個端點重合約束：$L_{\text{top}}.p_1 \equiv A_{\text{left}}.p_2$, $A_{\text{left}}.p_1 \equiv L_{\text{bottom}}.p_1$, $L_{\text{bottom}}.p_2 \equiv A_{\text{right}}.p_1$, $A_{\text{right}}.p_2 \equiv L_{\text{top}}.p_2$。
  - 2 個相切約束：$L_{\text{top}}$ 與 $A_{\text{left}}$ 相切、$L_{\text{bottom}}$ 與 $A_{\text{left}}$ 相切。
  - 1 個等半徑約束：$A_{\text{left}}$ 與 $A_{\text{right}}$ `EQUAL` 半徑。
  - 中心對稱約束：$L_{\text{center}}$ 端點重合於兩弧圓心。
- **自動推論（Auto-Inference）**：
  - 若 $L_{\text{center}}$ 傾角與水平軸夾角 $< 5^\circ$，自動加 `HORIZONTAL`。
  - 若傾角與垂直軸夾角 $< 5^\circ$，自動加 `VERTICAL`。
- **⚠️ 向下相容防雷條款**：
  - 既有 `types/sketch.ts` 中的 `'SLOT'` 型別、`makeWireFace.ts` 與 `DxfWriter.ts` 中對 `SLOT` 的處理**嚴禁刪除**，確保歷史專案與現有測資 100% 能讀取！

##### 3. 圓弧圓心一級拾取與約束 (`SketchOverlay.tsx` & `SketchRelationsPanel.tsx`)
- **視埠渲染與拾取**：
  - 在繪製草圖覆蓋層時，若啟用圓弧顯示，於圓弧圓心座標繪製淺橘色十字/圓點標記。
  - 在滑鼠 hit-test 射線拾取時，計算游標與圓弧圓心的距離。若在拾取半徑（8px）內，判定命中 `{ entityId: arc.id, subIndex: 2 }`。
- **約束面板對接**：
  - 當選取集合包含圓弧圓心時，`SketchRelationsPanel.tsx` 識別其為點圖元（`isPointTarget = true`），解鎖與原點或其他端點之 `HORIZONTAL`、`VERTICAL`、`COINCIDENT`、`MIDPOINT` 按鈕。

---

#### 【強制自我檢查閘門（Self-Check Gate）】
1. `npx tsc --noEmit`：0 型別錯誤。
2. `npx vitest run src/viewport/__tests__/generators.test.ts`：100% PASS（中心矩形 DOF 嚴格為 4，槽口生成 2 線 2 弧 1 中心線）。
3. `npx vitest run src/utils/__tests__/sketchGeometry.test.ts`：100% PASS。
4. `npx vitest run`：全部單元測試全數通過（320+ passed）。
5. `npx vite build`：正式打包 0 errors。
```
