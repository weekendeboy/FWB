# Task 2.28：智慧尺寸原點拾取、兩端點點選與圓心弧心標註支援

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.26, Task 2.27 | 程式碼根目錄：FreeWebCad/ -->

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：智慧尺寸標註交互狀態機、幾何懸停拾取引擎與 GCS 求解器原生點映射。
   - **零 C++ 讀取**：嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄。
   - **嚴格檔案邊界**：僅允許修改 `FreeWebCad/src/viewport/SmartDimensionOverlay.tsx`、`FreeWebCad/src/workers/sketch/GCSMapper.ts`、`FreeWebCad/src/store/useSketchStore.ts` 及對應單元測試檔。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、架構邊界與防雷規範）
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/viewport/SmartDimensionOverlay.tsx`（L240-L360 `findHoverTarget`、L560-L910 點選與放置狀態機）
   - `FreeWebCad/src/workers/sketch/GCSMapper.ts`（L959-L1017 `getTargetPoint`）
   - `FreeWebCad/src/store/useSketchStore.ts`（L245-L320 `getTargetPoint2D` 與 `syncDrivenConstraintValues`）

---

#### 【核心問題與技術目標】

##### 1. 智慧尺寸不能以「原點 `(0,0)`」當端點量測 (DEF-34)
- **根因分析**：
  在 `SmartDimensionOverlay.tsx` 中，`findHoverTarget`（L240-L360）僅走訪了 `Object.values(entities)`，完全未對草圖原點 $(0, 0)$ 進行距離檢測與拾取；
  同時在 `GCSMapper.ts` 的 `getTargetPoint`（L959）中，只有 `entityParams.get(target.entityId)`，遇到 `{ entityId: 'ORIGIN' }` 時直接回傳 `null`，導致即便畫面選到原點也無法在 PlaneGCS 建立合法的尺寸約束！
- **實作規格**：
  1. 在 `SmartDimensionOverlay.tsx` 的 `findHoverTarget` 開頭，檢測游標與草圖原點 $(0, 0)$ 的螢幕像素距離：
     - 若距離 $\le 12\text{px}$，回傳 `{ entityId: 'ORIGIN', subIndex: 0, type: 'POINT', point: { x: 0, y: 0 } }`。
     - 在畫布懸停與拾取時，高亮原點十字或圓形標記。
  2. 在 `GCSMapper.ts` 中：
     - 於求解器初始化時，建立一組專屬的固化原點幾何參數 $(x_0, y_0)$，設定 `is_driving = true` 且固定為 $(0, 0)$。
     - 當 `getTargetPoint(target)` 的 `target.entityId === 'ORIGIN'` 時，直接回傳該原點的座標參數組 `{ xParam: originX, yParam: originY }`。
  3. 在 `useSketchStore.ts` 的 `getTargetPoint2D` 與 `resolveTargetCoords` 中加入：
     ```ts
     if (t.entityId === 'ORIGIN') return { x: 0, y: 0 };
     ```
     全面打通「頂點對原點」、「圓心對原點」、「直線對原點」之水平（`DISTANCE_X`）、垂直（`DISTANCE_Y`）與對齊（`DISTANCE`）標註。

##### 2. 智慧尺寸不能選擇「兩端點」來量測 (DEF-35)
- **根因分析**：
  在 `SmartDimensionOverlay.tsx` 的點擊處理 `handlePointerDown`（L876-L895）中：
  使用者點擊第一個目標時，若拾取到端點（`POINT`），雖然成功設定了 `setTarget1(currentTarget)`，但狀態提示與狀態機在後續處理中，若使用者在放置浮動中點選空白處，誤判為已進入單一圖元放置模式；
  更關鍵的是：當 `target1` 為點目標時，部分路徑因缺少明確的「等待第二個點」鎖定，造成第二次點選端點時被視為點擊空白處放置，而不是選定第二目標！
- **實作規格**：
  1. 嚴格鎖定兩點標註狀態機：
     - 當 `target1` 為點目標（`POINT`、端點 `subIndex: 0|1`、圓心 `subIndex: 2`、原點 `'ORIGIN'`）時，**嚴禁進入 `isPlacing = true` 放置狀態**；
     - 界面維持引導提示：`'智慧型尺寸：已選取第一點，請點擊第二個參照點或線段'`；
     - 只有在使用者點擊了 `target2` 之後，才切換 `isPlacing = true`，並根據滑鼠相對於兩點連線的投影動態切換 `DISTANCE`、`DISTANCE_X`、`DISTANCE_Y`；
     - 隨後在空白處點擊第三下時，彈出尺寸輸入對話框並建立約束。
  2. 完整保留「先點選線段 1 再點選線段 2 切換為夾角標註（`ANGLE`）」之邏輯，兩者互不干擾。

##### 3. 智慧尺寸不能選擇「圓心／弧心」當端點量測 (DEF-36)
- **根因分析**：
  在 `SmartDimensionOverlay.tsx` 的 `findHoverTarget`（L281-L284）中，雖然有：
  ```ts
  if (cScr && Math.hypot(cScr.x - sx, cScr.y - sy) <= POINT_THRESHOLD) {
    return { entityId: c.id, subIndex: 2, type: 'POINT', point: c.center };
  }
  ```
  但對 `ARC`（圓弧）只有檢查端點 `subIndex: 0` 與 `subIndex: 1`（L291-L296），完全缺少了弧心（`a.center`，`subIndex: 2`）的拾取判定！
  且在畫布視覺上，未繪製圓心十字標記，使用者難以直覺點中圓心。
- **實作規格**：
  1. 在 `SmartDimensionOverlay.tsx` 的 `findHoverTarget` 中補齊 `ARC` 圓心（`subIndex: 2`）拾取：
     - 若游標距圓弧圓心 $\le 12\text{px}$，回傳 `{ entityId: a.id, subIndex: 2, type: 'POINT', point: a.center }`。
  2. 在畫面繪製時，針對所有圓形與圓弧，繪製直徑 6px 的圓心十字標記；當懸停於圓心時以橙色/亮黃色醒目高亮。
  3. 確保 `GCSMapper.ts` 對 `ARC` 與 `CIRCLE` 的 `subIndex: 2` 均能精準映射至圓心座標參數，支持「圓心對圓心」、「圓心對線」、「圓心對原點」量測。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
├── src/
│   ├── viewport/
│   │   └── SmartDimensionOverlay.tsx    # 原點/弧心拾取、圓心標記繪製、兩點狀態機加固
│   ├── workers/
│   │   └── sketch/
│   │       └── GCSMapper.ts             # ORIGIN 原生原點參數映射與圓心約束
│   └── store/
│       └── useSketchStore.ts            # getTargetPoint2D 支援 ORIGIN 解析
└── src/viewport/__tests__/
    └── smartDimensionTargeting.test.ts  # [NEW] 原點、兩端點、圓心/弧心標註完整單元測試
```

---

#### 【強制 Self-Check Gate 驗收標準】
1. `npx tsc --noEmit`：0 errors。
2. `npx vitest run src/viewport/__tests__/smartDimensionTargeting.test.ts`：100% PASS。
3. `npx vitest run`：全數 PASS。
4. `npm run build`：打包 0 errors。
