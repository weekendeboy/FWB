# Task 2.32：DXF R12/2000 進階幾何（Bulge 圓弧多段線／SPLINE 離散）與 SVG 二維向量雙向交換引擎

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.31 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.32：DXF R12/2000 進階幾何（Bulge 圓弧多段線／SPLINE 離散）與 SVG 二維向量雙向交換引擎

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：2D CAD 圖檔（DXF 與 SVG）雙向無損匯入/匯出、匯入自動端點縫合選項與對話框整合。
   - **零 C++ 讀取**：依據 `GEMINI.md` 鐵律一第 3 條，本任務為純 TypeScript 檔案格式解析與產生器，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與五大基底圖元限制）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`（第 6 節 `DxfReader.ts` / `DxfWriter.ts` 對照）
   - `docs/ARCHITECTURE_MAPPING.md`（第 1.1 節 `io/` 目錄結構、第 2.2 節草圖圖元結構）
   - `FreeWebCad/src/io/dxf/DxfReader.ts` & `FreeWebCad/src/io/dxf/DxfWriter.ts`（全檔閱讀）
   - `FreeWebCad/src/types/io.ts`（檢查 `SupportedFormat`）
   - `FreeWebCad/src/ui/Dialogs/OpenFileDialog.tsx` & `FreeWebCad/src/ui/Dialogs/ExportDialog.tsx`

---

#### 【核心問題與技術目標（數據匯入／匯出能力深化）】

目前 `DxfReader.ts` 僅支援基本 `LINE`、`CIRCLE`、`ARC`、`POINT` 與純直線段 `LWPOLYLINE`，存在以下實務痛點：
1. 工程界 AutoCAD / SolidWorks 匯出的 `LWPOLYLINE` 與傳統 `POLYLINE` 大量使用 **Group Code `42`（凸度 $\text{bulge} = \tan(\theta / 4)$）** 來表示圓角矩形、槽口與含圓弧之連續輪廓；現行 `DxfReader.ts` 忽略了 `42`，導致所有多段線圓弧被誤讀為直線斜角！
2. 缺乏 **SVG（Scalable Vector Graphics，`.svg`）** 二維圖案雙向交換能力（雷射切割、Maker 向量圖稿匯入草圖拉伸，以及將 2D 草圖匯出為帶精確公釐 `mm` 尺寸與 `viewBox` 的工程 SVG）。

##### 1. 強化 `DxfReader.ts` 與 `DxfWriter.ts`（支援 Bulge 凸度圓弧與自動拓撲縫合）
- 在 `FreeWebCad/src/io/dxf/DxfReader.ts`：
  - **支援 `LWPOLYLINE` 與 `POLYLINE / VERTEX / SEQEND` 的頂點凸度（Group Code `42` Bulge）**：
    - 當兩相鄰頂點 $P_1(x_1, y_1)$ 與 $P_2(x_2, y_2)$ 之間帶有非零凸度 $b = \tan(\Delta\theta / 4)$（$|b| > 10^{-5}$）時：
      - 弦長 $c = \|P_2 - P_1\|$，半徑 $R = \frac{c}{2} \cdot \frac{1 + b^2}{2|b|}$，弦心距 $d = \frac{c}{2} \cdot \frac{1 - b^2}{2b}$；
      - 精確推導圓心 $(c_x, c_y)$ 與符合 FreeWebCad 逆時針（CCW）約定的 `startAngle`、`endAngle`，自動轉化為原生 `SketchArcEntity`！
  - **支援匯入時可選自動縫合（`autoMergeCoincidences?: boolean`）**：
    - 可搭配 `autoRepairMissingCoincidences` 自動將匯入之封閉多段線頂點建立 `COINCIDENT` 約束。
- 在 `FreeWebCad/src/io/dxf/DxfWriter.ts`：
  - 預設過濾 `isConstruction === true` 的建構輔助線（或放入獨立 `CONSTRUCTION` 圖層），確保匯出給雷射切割機的實線輪廓乾淨無雜線。

##### 2. 新增 SVG 二維向量雙向交換模組（`SvgReader.ts` & `SvgWriter.ts`）
- 建立 `FreeWebCad/src/io/svg/SvgReader.ts`：
  - 解析 SVG 標籤：`<line>`、`<rect>`（含 `rx`, `ry` 圓角矩形分解為 4 線 + 4 弧）、`<circle>`、`<polyline>`、`<polygon>` 與 `<path d="...">`。
  - 實作輕量純 TypeScript SVG `<path>` 指令解析器：支援 `M/m`（移動）、`L/l`（直線）、`H/h`（水平線）、`V/v`（垂直線）、`A/a`（橢圓/圓弧轉 `ARC`）、`C/c` 與 `Q/q`（三次/二次貝茲曲線在可配置弦高容差內自適應離散為平滑折線段 `LINE` 序列）與 `Z/z`（閉合）。
  - 注意座標系轉換：SVG 螢幕座標為 **Y 軸朝下（Y-down）**，轉入 CAD 草圖平面時必須將 Y 座標翻轉為 **Y 軸朝上（Y-up：$y_{\text{cad}} = -y_{\text{svg}}$）**（並修正圓弧逆時針起訖角），防止匯入圖案上下顛倒！
- 建立 `FreeWebCad/src/io/svg/SvgWriter.ts`：
  - 將草圖圖元（`LINE`、`CIRCLE`、`ARC`、`SLOT`、`POINT`）計算包圍盒（BoundingBox）並加上邊距（Padding），輸出帶有精確物理單位 `width="...mm" height="...mm" viewBox="..."` 的標準 SVG 1.1 字串。

##### 3. 擴充 `types/io.ts`、`OpenFileDialog.tsx` 與 `ExportDialog.tsx`
- 在 `FreeWebCad/src/types/io.ts` 將 `SupportedFormat` 擴充為 `'FCSTD' | 'STEP' | 'STL' | 'DXF' | 'SVG' | 'WCAD'`。
- 在 `OpenFileDialog.tsx` 支援 `.svg` 檔案拖曳與選取：若當前正處於草圖編輯模式（`isSketching === true`），匯入 `.dxf` 或 `.svg` 時直接將圖元插入當前草圖（含 Undo 快照）；若在 3D 模式下，則自動在前基準面建立新草圖特徵。
- 在 `ExportDialog.tsx` 新增 `SVG 2D 向量圖 (.svg)` 匯出選項。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
├── src/
│   ├── types/
│   │   └── io.ts                                          # SupportedFormat 新增 'SVG'
│   ├── io/
│   │   ├── dxf/
│   │   │   ├── DxfReader.ts                               # 補齊 LWPOLYLINE / POLYLINE Bulge (Code 42) 圓弧解析
│   │   │   └── DxfWriter.ts                               # 支援建構線圖層分離或過濾
│   │   └── svg/
│   │       ├── SvgReader.ts                               # [NEW] 解析 SVG line/rect/circle/polygon/path 轉 SketchEntity
│   │       └── SvgWriter.ts                               # [NEW] 將草圖輪廓匯出為 1:1 公釐單位標準 SVG
│   └── ui/Dialogs/
│       ├── OpenFileDialog.tsx                             # 支援 .svg 匯入與草圖中直接插入 DXF/SVG
│       └── ExportDialog.tsx                               # 新增 SVG 格式匯出選項
└── src/io/__tests__/
    └── dxfSvgExchange.test.ts                             # [NEW] 驗證 DXF Bulge 圓弧、SVG Path 解析與雙向往返無損測試
```

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】
宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**（嚴禁使用 `any`）。
2. `npx vitest run src/io/__tests__/dxfSvgExchange.test.ts`：**100% PASS**。
3. `npx vitest run`：全專案所有單元測試 **100% PASS**。
4. `npm.cmd run test:occt`：所有 OCCT WASM 測試 **100% PASS**。
5. `npx vite build`：正式環境打包 **0 errors**。
```
