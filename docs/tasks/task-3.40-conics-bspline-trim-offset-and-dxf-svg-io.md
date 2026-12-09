# Task 3.40：草圖複合編輯工具升級（修剪、分割、等距、鏡射、陣列）與 DXF / SVG 進階格式交換

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.39 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.40：草圖複合編輯工具升級（修剪、分割、等距、鏡射、陣列）與 DXF / SVG 進階格式交換

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：升級草圖幾何編輯工具鏈（`PowerTrim` 智慧修剪、`ExtendSplit` 圖元分割、`Offset` 等距偏移、`Mirror` 鏡射與 `Pattern` 線性/環狀陣列），使其全面支援圓錐曲線（橢圓、橢圓弧、拋物線、雙曲線）與 B-Spline 曲線；並擴充 DXF R12/2000（`ELLIPSE`, `SPLINE` 圖元）與 SVG（`<ellipse>`, `<path>` 橢圓弧 `A` 與貝茲曲線 `C`/`Q`）高精度雙向無損數據交換。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（第 2.2 節草圖契約與第 4.8 節檔案交換規範）
   - `FreeWebCad/src/types/sketch.ts`（草圖圖元與幾何結構）
   - `FreeWebCad/src/viewport/tools/PowerTrimTool.ts`（智慧修剪工具）
   - `FreeWebCad/src/viewport/tools/ExtendSplitTool.ts`（延伸與圖元分割工具）
   - `FreeWebCad/src/viewport/tools/OffsetEntitiesTool.ts`（等距偏置拓撲鏈工具）
   - `FreeWebCad/src/viewport/tools/MirrorEntitiesTool.ts`（草圖鏡射工具）
   - `FreeWebCad/src/viewport/tools/PatternEntitiesTool.ts`（草圖陣列工具）
   - `FreeWebCad/src/io/dxf/dxfParser.ts`（DXF 匯入解析器）
   - `FreeWebCad/src/io/dxf/dxfExporter.ts`（DXF 匯出產生器）
   - `FreeWebCad/src/io/svg/svgParser.ts`（SVG 向量圖形解析器）
   - `FreeWebCad/src/io/svg/svgExporter.ts`（SVG 向量圖形匯出器）

---

#### 【核心問題與技術目標】

1. **圓錐曲線與 B-Spline 之智慧修剪與分割（`PowerTrimTool.ts` & `ExtendSplitTool.ts`）**：
   - **橢圓與線段/圓弧求交**：
     - 代數解析直線與橢圓之交點（聯立方程式 $\frac{x'^2}{a^2} + \frac{y'^2}{b^2} = 1$），以及圓與橢圓交點。
     - 當 `PowerTrimTool` 割過整橢圓時，自動將 `ELLIPSE` 分解為保留段的 `ARC_OF_ELLIPSE`（更新 `startAngle` 與 `endAngle`），並建立端點與交點之 `COINCIDENT` 約束。
   - **B-Spline 精確分割與修剪**：
     - 利用 **Boehm / De Boor 節點插入法（Knot Insertion）**：在指定交點參數 $t_{\text{cut}}$ 處重複插入節點直至多重度達到次數 $p$（$C^0$ 連續），將原 B-Spline 無損拆解為兩段完全等價之獨立 B-Spline 曲線，且原有控制形狀 100% 保持！
     - 修剪懸空段並無損保留被修剪端點之幾何約束。
   - `ExtendSplitTool` 點選分割：支援在橢圓長短軸處或 B-Spline 上任意點擊進行等距切分。

2. **圓錐曲線與 B-Spline 等距偏移（`OffsetEntitiesTool.ts`）**：
   - **橢圓等距幾何**：
     - 數學上橢圓之嚴格等距線為 8 次代數曲線；本系統依循 CAD 業界實務，依據偏移距離 $d$ 採用自適應 B-Spline 逼近或分段半徑補償（長半徑 $a \pm d$、短半徑 $b \pm d$），並保持端點法向連續。
   - **B-Spline 等距曲線**：
     - 計算曲線切向量與單位法向 $N(t)$，將採樣點沿法向位移 $d$：$C_{\text{offset}}(t) = C(t) + d \cdot N(t)$，透過奇異值最小平方法擬合生成高精度等距 B-Spline 曲線（誤差 $< 0.01\text{mm}$）。
   - 整合至 `chainAndOrderMixedCurves` 拓撲鏈，確保與相鄰直線、圓弧端點完美求交相接。

3. **鏡射與陣列支援（`MirrorEntitiesTool.ts` & `PatternEntitiesTool.ts`）**：
   - **鏡射變換（Mirror）**：
     - 橢圓鏡射：中心點對稱變換 $C' = \text{Reflect}(C)$，長軸方向角變換 $\theta' = 2\theta_{\text{axis}} - \theta$；若為橢圓弧，則反轉掃掠起終角並保持逆時針方向。
     - 拋物線/雙曲線鏡射：頂點、焦點與軸向依對稱軸鏡射。
     - B-Spline 鏡射：鏡射所有控制點 $P_i' = \text{Reflect}(P_i)$，權重、次數與節點向量維持不變。
   - **線性與環狀陣列（Pattern）**：
     - 線性陣列：沿主副軸向量平移中心點與所有控制點。
     - 環狀陣列：圍繞指定旋轉中心點，以角度 $\Delta \theta$ 旋轉圖元所有座標與軸向。

4. **DXF R12/2000 進階圖元交換（`dxfParser.ts` & `dxfExporter.ts`）**：
   - **DXF 匯入擴充**：
     - 解析 `ELLIPSE` 圖元（組碼 10/20 中心點、11/21 主軸終點向量、40 短長軸比率、41/42 起終弧度），無損轉為 `ELLIPSE` 或 `ARC_OF_ELLIPSE`。
     - 解析 `SPLINE` 圖元（組碼 70 標記、71 次數、72 節點數、73 控制點數、40 節點向量、10/20 控制點、41 權重），轉為標準 `BSPLINE` 圖元。
   - **DXF 匯出擴充**：
     - 將 `ELLIPSE` 與 `ARC_OF_ELLIPSE` 寫入符合 AutoCAD 標準之 `ELLIPSE` 區段。
     - 將 `BSPLINE` 寫入完整 `SPLINE` 區段，保留控制點、節點與階數。

5. **SVG 二維向量雙向交換（`svgParser.ts` & `svgExporter.ts`）**：
   - 支援 SVG `<ellipse cx="" cy="" rx="" ry=""/>` 與 `<path d="... A rx ry ..."/>` 橢圓弧語法雙向轉換。
   - 支援三次貝茲曲線 `<path d="... C x1 y1, x2 y2, x y"/>` 與二次貝茲曲線 `Q` 雙向轉換為 3 次/2 次 B-Spline 圖元。

6. **單元測試套件（`conicsAndBSplineEditAndIo.test.ts`）**：
   - 新建 `FreeWebCad/src/viewport/__tests__/conicsAndBSplineEditAndIo.test.ts`：
     - 測試 1：以一條穿過橢圓中心的直線進行 PowerTrim，驗證整橢圓成功分裂為兩段各 $180^\circ$ 的橢圓弧。
     - 測試 2：B-Spline 在 $t=0.5$ 處插入節點並修剪，驗證保留段在 $t \in [0, 0.5]$ 上的幾何形狀與原曲線偏差 $< 10^{-5}$。
     - 測試 3：鏡射傾斜橢圓，驗證長短半徑不變且軸向角度對稱。
     - 測試 4：DXF 往返測試：建構含橢圓與 3 階 B-Spline 之草圖，匯出 DXF 後再匯入，驗證座標與參數比對誤差 $< 10^{-3}\text{mm}$。
     - 測試 5：SVG 往返測試：驗證含橢圓弧 `A` 與貝茲 `C` 之路徑解析並正確生成草圖。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── viewport/
│   ├── tools/
│   │   ├── PowerTrimTool.ts                                # [EDIT] 擴充橢圓求交切割與 B-Spline 節點插入修剪
│   │   ├── ExtendSplitTool.ts                              # [EDIT] 支援橢圓與 B-Spline 分割
│   │   ├── OffsetEntitiesTool.ts                           # [EDIT] 支援橢圓與 B-Spline 幾何等距偏移
│   │   ├── MirrorEntitiesTool.ts                           # [EDIT] 支援圓錐曲線與 B-Spline 軸向鏡射
│   │   └── PatternEntitiesTool.ts                          # [EDIT] 支援圓錐曲線與 B-Spline 線性/環狀陣列
│   └── __tests__/
│       └── conicsAndBSplineEditAndIo.test.ts               # [NEW] 修剪、等距、鏡射、陣列與 DXF/SVG 往返單元測試
└── io/
    ├── dxf/
    │   ├── dxfParser.ts                                    # [EDIT] 解析 DXF ELLIPSE 與 SPLINE 圖元
    │   └── dxfExporter.ts                                  # [EDIT] 匯出 DXF ELLIPSE 與 SPLINE 圖元
    └── svg/
        ├── svgParser.ts                                    # [EDIT] 解析 SVG ellipse, A 弧段與 C/Q 貝茲路徑
        └── svgExporter.ts                                  # [EDIT] 匯出 SVG ellipse, A 弧段與 C 貝茲路徑
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過（含 `conicsAndBSplineEditAndIo.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
