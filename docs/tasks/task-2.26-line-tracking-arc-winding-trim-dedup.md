# Task 2.26：直線導引追蹤解耦、圓心弧順逆時針累積掃掠與修剪約束自動去重

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.25 | 程式碼根目錄：FreeWebCad/ -->

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：草圖幾何互動引擎、吸附約束推論解耦與 PowerTrim 約束拓撲維護。
   - **零 C++ 讀取**：嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄。
   - **嚴格檔案邊界**：僅允許修改 `FreeWebCad/src/viewport/SketchOverlay.tsx`、`FreeWebCad/src/viewport/tools/PowerTrimTool.ts`、`FreeWebCad/src/viewport/tools/ExtendSplitTool.ts` 及對應單元測試檔。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、架構邊界與防雷規範）
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`（L402-L710 `findSnapInference`、L1310-L1350 直線約束、L1690-L1750 圓心弧）
   - `FreeWebCad/src/viewport/tools/PowerTrimTool.ts`（L663-L860 `injectNewCutEndpointConstraints`）

---

#### 【核心問題與技術目標】

##### 1. 直線第 2 點受原點水平/垂直追蹤誤變水平/垂直線 (DEF-28)
- **根因分析**：
  在 `SketchOverlay.tsx` 的 `findSnapInference`（L677-L708）中，當游標接近草圖原點 $(0, 0)$ 的 X 軸或 Y 軸時，回傳了 `{ type: 'HORIZONTAL' }` 或 `{ type: 'VERTICAL' }`，但未區分該推論是「相對於直線繪圖起點 `lineStart` 的水平/垂直（代表該直線為水平/垂直線）」還是「相對於原點 $(0,0)$ 的軸向導引追蹤（代表游標落點在 $y=0$ 或 $x=0$ 軸上）」。
  當使用者在 L1330-L1345 建立斜線第 2 點時，只要該點吸附了原點軸線，程式碼誤將該斜線整條施加了 `HORIZONTAL` 或 `VERTICAL` 約束，導致斜線被強制拉平成水平或垂直線！
- **實作規格**：
  1. 在 `SnapInference` 擴充明確屬性：
     ```ts
     export interface SnapInference {
       point: Point2D;
       type: SnapType;
       targetEntityId?: string;
       targetSubIndex?: number;
       guideLine?: { x1: number; y1: number; x2: number; y2: number };
       quadrantAxis?: 'HORIZONTAL' | 'VERTICAL';
       isSelfAlignment?: boolean;    // 是否相對於自身起點 (refPoint)
       isOriginTracking?: boolean;   // 是否相對於原點 (0,0) 的追蹤線
     }
     ```
  2. 在 `findSnapInference` 中，區分 `refPoint` 產生的對齊（`isSelfAlignment: true`）與原點軸產生的對齊（`isOriginTracking: true`）。
  3. 在 `SketchOverlay.tsx` 建立直線（L1330）、建構線、三點矩形、平行四邊形及槽口中心線時，**僅在 `activeSnapState?.isSelfAlignment === true`（且非原點軸追蹤）時才附加 `HORIZONTAL` / `VERTICAL` 約束**！若為 `isOriginTracking: true`，僅將頂點座標吸附至軸線上（或加上該端點與原點之水平/垂直對齊，絕對不加在直線本體上）。

##### 2. 圓心弧（Centerpoint Arc）只能往逆時針找小角度 (DEF-29)
- **根因分析**：
  在 `SketchOverlay.tsx` 的 `centerArc` 建立（L1709-L1712）與預覽（L4724-L4727）中，直接採用了：
  ```ts
  let sweep = ((endRaw - startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  if (sweep < 1e-3) sweep = 2 * Math.PI;
  const endAngle = startAngle + sweep;
  ```
  這強制將掃掠角限制在正向 $[0, 2\pi)$，導致從起點往順時針方向拉動時，無法畫出順時針弧，而是直接繞了一大圈變成逆時針優弧；同時跨越 $180^\circ$ 時無法依照滑鼠軌跡平滑決定順逆方向。
- **實作規格**：
  1. 在進入 `centerArcStep === 2` 時，維持游標角度追蹤變數 `lastCursorAngle` 與累積旋轉角 `accumulatedAngle`。
  2. 當滑鼠從起點拉動時，依據相鄰幀的 $\Delta\theta = \text{atan2}(\sin(\theta_k - \theta_{k-1}), \cos(\theta_k - \theta_{k-1}))$ 累加有向角位移：
     - 若使用者往順時針移動（$\Delta\theta < 0$），即呈現順時針畫弧；
     - 若使用者往逆時針移動（$\Delta\theta > 0$），即呈現逆時針畫弧；
     - 支援平滑拉伸超過 $180^\circ$（優弧）。
  3. 實體存入 `SketchArcEntity` 時：
     - 若為逆時針方向：`startAngle = theta1, endAngle = theta1 + |sweep|`；
     - 若為順時針方向：`startAngle = theta2, endAngle = theta1`（確保底層始終符合 `startAngle < endAngle` 且 CCW 之拓撲規範，同時起終點 `subIndex: 0` 與 `subIndex: 1` 必須對應到使用者視覺上的起點與終點）。

##### 3. 修剪兩條相交線會過度約束 (DEF-30)
- **根因分析**：
  在 `PowerTrimTool.ts` 的 `injectNewCutEndpointConstraints`（L715-L860）中：
  先修剪直線 $L_1$ 時，因 $L_2$ 尚未被修剪，$L_1$ 新端點落在 $L_2$ 身部，建立了 `POINT_ON_CURVE(L1.end, L2)`；
  隨後修剪 $L_2$ 至相同交點時，$L_2$ 新端點與 $L_1$ 新端點重合，建立了 `COINCIDENT(L1.end, L2.end)`。
  但先前建立的 `POINT_ON_CURVE` 未被移除，在同一個交點上同時存在 `POINT_ON_CURVE` 與 `COINCIDENT`，導致該節點自由度被過度扣減（$-1 - 2 = -3$ DOF），在 PlaneGCS 求解器中引發局部衝突或過度約束（Over-Constrained / Partially Redundant）！
- **實作規格**：
  1. 在 `injectNewCutEndpointConstraints` 注入 `COINCIDENT(E1, E2)` 前，檢查 `allConstraints` 中是否已存在涉及 `E1` 或 `E2` 與對方圖元本體的 `POINT_ON_CURVE` 約束。
  2. 若存在，主動將該 `POINT_ON_CURVE` 從約束集合中移除（或標記為替換），以 `COINCIDENT` 取代。
  3. 同樣邏輯適用於 `ExtendSplitTool.ts`，確保修剪/延伸後的 L 形或 T 形轉角 100% 收斂為零衝突、零冗餘。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
├── src/
│   ├── viewport/
│   │   ├── SketchOverlay.tsx            # 修正 findSnapInference 軸追蹤旗標與直線約束、圓心弧累積角度
│   │   └── tools/
│   │       ├── PowerTrimTool.ts         # injectNewCutEndpointConstraints POC 與 COINCIDENT 自動去重
│   │       └── ExtendSplitTool.ts       # 延伸/分割圖元約束去重對齊
│   └── types/
│       └── sketch.ts                    # SnapInference 介面型別擴充 (isSelfAlignment / isOriginTracking)
└── src/viewport/__tests__/
    └── lineArcTrimHardening.test.ts     # [NEW] 涵蓋上述 3 項幾何問題的單元測試
```

---

#### 【強制 Self-Check Gate 驗收標準】
1. `npx tsc --noEmit`：0 errors。
2. `npx vitest run src/viewport/__tests__/lineArcTrimHardening.test.ts`：100% PASS。
3. `npx vitest run`：全數 PASS。
4. `npm run build`：打包 0 errors。
