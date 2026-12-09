# Task 3.39：視埠繪製工具庫、動態橡皮筋預覽、幾何推論鎖點與專屬屬性面板

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.38 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.39：視埠繪製工具庫、動態橡皮筋預覽、幾何推論鎖點與專屬屬性面板

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：實作 SolidWorks 風格之圓錐曲線與 B-Spline 視埠互動工具集（橢圓、部分橢圓弧、拋物線、雙曲線、B-Spline 控制多邊形/點插值繪製）、多段式滑鼠互動狀態機、半透明橡皮筋即時預覽、幾何推論鎖點（中心點、焦點、頂點、象限點、控制點、曲線本體命中）與專屬屬性面板（`EllipsePropertyPanel`、`BSplinePropertyPanel`）。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（第 1.3 節 SolidWorks UI 分區規範）
   - `FreeWebCad/src/types/sketch.ts`（草圖圖元與鎖點型別）
   - `FreeWebCad/src/viewport/tools/EllipseTool.ts`（或既有橢圓/圓形工具基底）
   - `FreeWebCad/src/viewport/tools/BSplineTool.ts`（B-Spline 曲線工具）
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`（2D 畫布圖元渲染、預覽與控制器）
   - `FreeWebCad/src/viewport/interaction/snapInference.ts`（鎖點推論引擎）
   - `FreeWebCad/src/viewport/interaction/hitTest.ts`（點線命中測試器）
   - `FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx`（草圖工具列按鈕與下拉選單）
   - `FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx`（左側屬性面板派送器）

---

#### 【核心問題與技術目標】

1. **SolidWorks 互動繪圖工具集（`FreeWebCad/src/viewport/tools/`）**：
   - **橢圓工具 (`EllipseTool.ts`)**：
     - 採經典三步點擊流程：
       - 第 1 步：點擊確定橢圓中心點 $C(x_0, y_0)$；
       - 第 2 步：移動滑鼠即時橡皮筋拉伸長軸，點擊確定長軸端點 $P_1$（確立長軸半徑 $a$ 與長軸傾角 $\theta$）；
       - 第 3 步：沿短軸垂直方向動態拉伸，點擊確定短軸端點 $P_2$（確立短軸半徑 $b$），生成 `ELLIPSE` 圖元與中心建構十字輔助線。
   - **部分橢圓弧工具 (`PartialEllipseTool.ts`)**：
     - 四步點擊流程：前三步同橢圓確定長短軸，第四步動態拖曳起終角射線，點擊確立掃掠範圍，生成 `ARC_OF_ELLIPSE` 圖元。
   - **拋物線工具 (`ParabolaTool.ts`)**：
     - 三步點擊：點擊 1 定義焦點/頂點，點擊 2 定義對稱軸向與開口大小（焦距 $p$），點擊 3 定義弧段長度與端點，生成 `ARC_OF_PARABOLA`。
   - **B-Spline 曲線工具 (`BSplineTool.ts`)**：
     - 支援 SolidWorks「控制多邊形 B-Spline（Style Spline）」模式：
       - 連續單擊滑鼠依序放置控制點（Poles $P_0, P_1, \dots, P_k$）；
       - 移動滑鼠時即時以 De Boor 演算法細分生成平滑曲線橡皮筋預覽；
       - 雙擊或按下 `Enter` 鍵結束繪製；
       - 曲線建立後預設顯示虛線控制多邊形外框與圓形控制點握把（Handles）。

2. **幾何推論鎖點與命中測試擴充（`snapInference.ts` & `hitTest.ts`）**：
   - 在 `snapInference.ts` 擴充圓錐曲線特徵鎖點：
     - **中心點鎖點 (`CENTER`)**：游標靠近橢圓/雙曲線邊界時，自動提示並吸附至其幾何中心。
     - **象限點鎖點 (`QUADRANT`)**：橢圓長軸與短軸的 4 個極值頂點吸附。
     - **焦點鎖點 (`FOCUS`)**：自動推算並吸附橢圓/拋物線之幾何焦點 $F_1, F_2$。
     - **曲線實體命中 (`ON_ENTITY`)**：
       - 橢圓：計算點到橢圓代數距離或 Ramanujan 逼近射線求交。
       - 拋物線/雙曲線：點至二次曲線最近距離投影。
       - B-Spline：將曲線細分為高密線段或 Newton 迭代求最近點，命中半徑為 8px。
     - **相切/正交引導線**：自橢圓頂點或 B-Spline 端點引出水平/垂直或切向追蹤虛線。

3. **2D 視埠畫布高精度渲染與動態預覽（`SketchOverlay.tsx`）**：
   - 解決 Canvas 渲染解析度問題：
     - 圓錐曲線使用多段自適應貝茲曲線（Adaptive Bézier Segments）或平滑曲線逼近，放大時無折線感。
     - B-Spline 依據當前相機縮放等級（Zoom Level）動態調整採樣步長，確保視覺滑順水密。
   - 繪製輔助要素：
     - 橢圓/圓錐曲線：長短軸虛線（灰色或亮藍色，隨選取狀態變化）。
     - B-Spline：選取時繪製控制多邊形連線（灰色點劃線）與控制頂點方塊/圓點（可直接拾取拖曳）。
   - 橡皮筋即時反饋：滑鼠移動時呈現半透明黃色動態預覽線（`#FBBF24`），數值浮動提示框（長半徑、短半徑、角度、次數）。

4. **SolidWorks 風格屬性面板（`ui/LeftPanel/`）與 CommandManager 工具列**：
   - 新建 `EllipsePropertyPanel.tsx`：
     - 參數輸入：中心 X, 中心 Y, 長半徑 A, 短半徑 B, 旋轉角度 Deg, 建構線核取方塊。
     - 支援即時雙向綁定：在面板修改數值即時觸發草圖求解與畫布更新。
   - 新建 `BSplinePropertyPanel.tsx`：
     - 參數檢視：曲線階數（Degree，預設 3 次）、控制點數量、是否封閉週期性（Closed/Periodic）、顯示/隱藏控制多邊形。
   - 更新 `SketchRibbon.tsx`：
     - 在「圓形」工具旁新增「橢圓」下拉選單（包含：橢圓、部分橢圓弧、拋物線）。
     - 新增獨立的「B-Spline」曲線按鈕（含控制多邊形樣式與相切控制提示）。

5. **互動單元測試套件（`conicsAndBSplineViewportTools.test.ts`）**：
   - 新建 `FreeWebCad/src/viewport/__tests__/conicsAndBSplineViewportTools.test.ts`：
     - 測試 1：模擬 3 次點擊 `EllipseTool`，成功產出符合座標與長短軸半徑的 `ELLIPSE` 圖元。
     - 測試 2：模擬點擊 4 個控制點並按下 Enter，`BSplineTool` 產出階數為 3 且 poles 長度為 4 的 `BSPLINE` 圖元。
     - 測試 3：`snapInference` 靠近橢圓長軸頂點時正確返回 `QUADRANT` 鎖點與座標。
     - 測試 4：在 `EllipsePropertyPanel` 修改長軸數值，驗證 Zustand Store 內圖元參數正確更新且歷史 Undo/Redo 棧可復原。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── sketch.ts                                           # [EDIT] 擴充 SnapType (FOCUS 等) 與圖元操作參數
├── viewport/
│   ├── SketchOverlay.tsx                                   # [EDIT] 擴充圓錐曲線、B-Spline、控制多邊形與動態橡皮筋畫布渲染
│   ├── tools/
│   │   ├── EllipseTool.ts                                  # [NEW] 三步點擊橢圓繪製互動狀態機
│   │   ├── PartialEllipseTool.ts                           # [NEW] 四步點擊橢圓弧繪製互動狀態機
│   │   ├── ParabolaTool.ts                                 # [NEW] 拋物線/雙曲線繪製工具
│   │   └── BSplineTool.ts                                  # [NEW] B-Spline 控制多邊形繪製與連續點擊互動狀態機
│   ├── interaction/
│   │   ├── snapInference.ts                                # [EDIT] 圓錐曲線中心、象限點、焦點與 B-Spline 控制點鎖點推論
│   │   └── hitTest.ts                                      # [EDIT] 圓錐曲線與 B-Spline 命中檢測
│   └── __tests__/
│       └── conicsAndBSplineViewportTools.test.ts           # [NEW] 繪圖工具、鎖點推論與面板狀態互動單元測試
└── ui/
    ├── CommandManager/
    │   └── SketchRibbon.tsx                                # [EDIT] 新增橢圓下拉工具組與 B-Spline 按鈕
    └── LeftPanel/
        ├── PropertyManager.tsx                             # [EDIT] 派送橢圓與 B-Spline 屬性面板
        ├── EllipsePropertyPanel.tsx                        # [NEW] 橢圓與圓錐曲線屬性編輯面板
        └── BSplinePropertyPanel.tsx                        # [NEW] B-Spline 階數與控制點管理面板
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過（含 `conicsAndBSplineViewportTools.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
