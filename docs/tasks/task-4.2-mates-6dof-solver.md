/goal 實作組裝標準結合 (Mates) 定義、SolidWorks SmartMate 智慧預判、Mate 快顯工具列與 Assembly Worker 6-DOF 剛體機構連動求解器 (KinematicSolver.ts)
<!-- 指定執行模型：Argon | 前置依賴任務：Task 4.1 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **開工必讀**：先讀 `docs/INDEX.md`，再依行號地圖點讀 `docs/ARCHITECTURE_MAPPING.md` 第 2.4 節（`AssemblyMate` 與結合型別）、第 2.6 節（`AssemblyWorkerAPI`）與第 3.4 節（標準接頭約束 Joints 方程式）。
- **C++ / Python 讀取限制**：本任務涉及剛體齊次座標變換與多自由度機構數值求解，指定模型為 `Argon`。
- **允許精準點讀**：僅允許精準點讀 FreeCAD 參考目錄之 `src/Mod/Assembly/App/JointObject.py` 與 `src/Mod/Assembly/App/UtilsAssembly.py`，嚴禁全局檢索。
- **備註**：`worker-rpc.ts` 已定義 `AssemblyWorkerAPI` 介面，可直接複用。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// FreeWebCad/src/types/assembly.ts
export type MateType =
  | 'COINCIDENT' | 'CONCENTRIC' | 'PARALLEL' | 'PERPENDICULAR'
  | 'DISTANCE' | 'ANGLE' | 'LOCK';

export interface MateTarget {
  instanceId: string;
  subShapeRef: TopoSubShapeRef;
}
export interface AssemblyMate {
  id: string;
  name: string;
  type: MateType;
  entity1: MateTarget;
  entity2: MateTarget;
  value?: number;
  isFlipped: boolean;
  isSuppressed: boolean;
}

// FreeWebCad/src/types/worker-rpc.ts
export interface AssemblyWorkerAPI {
  solveKinematics(
    instances: Record<string, AssemblyComponentInstance>,
    mates: Record<string, AssemblyMate>,
    draggedInstanceId?: string,
    deltaMatrix?: number[]
  ): Promise<Record<string, number[]>>;
}
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄。

1. **Assembly Worker 6-DOF 剛體機構求解器 (KinematicSolver)**：
   - `[NEW] FreeWebCad/src/workers/assembly/KinematicSolver.ts`：
     - **自由度參數化**：每個未固定實例具有 6 個空間自由度（3 個平移 $X, Y, Z$ + 3 個尤拉角/四元數旋轉 $\theta_x, \theta_y, \theta_z$）。固定實例自由度為 0。
     - **殘差方程式建構**：
       - `COINCIDENT` (面-面)：兩平面法向平行 $\vec{n}_1 \times \vec{n}_2 = 0$ 且距離差 $(\vec{p}_1 - \vec{p}_2) \cdot \vec{n}_1 = 0$（消除 3 個自由度）。
       - `CONCENTRIC` (軸-軸/圓柱-圓柱)：兩軸線方向平行且軸線間距離為 0（消除 4 個自由度，保留軸向平移與繞軸旋轉 2-DOF）。
       - `PARALLEL` / `PERPENDICULAR`：方向向量點積約束。
       - `DISTANCE` / `ANGLE`：固定距離或夾角值殘差。
     - **數值優化 (Levenberg-Marquardt LM 演算法)**：以最小二乘最小化約束殘差，解出所有浮動零件的最新 4x4 齊次矩陣。
     - **即時連動拖曳**：當使用者在視埠按住任一浮動零件拖曳時，求解器即時將滑鼠位移作為優先目標約束，驅動相連動之連桿機構平滑動態運轉（維持 60 FPS）。
   - `[NEW] FreeWebCad/src/workers/assembly/assembly.worker.ts`：
     - 暴露 `AssemblyWorkerAPI.solveKinematics`。

2. **SolidWorks SmartMate 智慧預判與快顯工具列**：
   - `[NEW] FreeWebCad/src/viewport/SmartMateManager.ts`：
     - 當使用者在視埠依序點選兩個幾何實體時，自動分析曲面類型：
       - 選取兩個平面：自動預判推薦為 `COINCIDENT`（重合）。
       - 選取兩個圓柱面：自動預判推薦為 `CONCENTRIC`（同軸心）。
       - 選取平面與圓柱軸：自動推薦切線或垂直。
   - `[NEW] FreeWebCad/src/ui/Dialogs/MatePopupToolbar.tsx`：
     - 選定第二個圖元時，滑鼠游標右上角瞬間浮現 SolidWorks 經典**半透明懸浮快捷選單**。
     - 包含：推薦結合圖示、同向/反向對齊切換按鈕（Aligned / Anti-Aligned）、綠勾確認 `✓` 與紅叉取消 `✗`。按 `Enter` 鍵直接快速完成結合。

3. **結合屬性面板 (MatePropertyManager)**：
   - `[NEW] FreeWebCad/src/ui/LeftPanel/MatePropertyManager.tsx`：
     - 結合選項群組（標準結合、進階距離/角度結合）。
     - 結合圖元清單方塊（展示選定之面/邊/軸）。
     - 對齊方向切換按鈕、數值輸入框。
   - `[EDIT] FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx`：整合結合路由。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. 結合自由度約束驗證：建立兩立方體進行面重合與同軸心結合，驗證浮動零件僅能沿軸線移動與自轉，其餘 4 個自由度被鎖定。
2. 機構連動拖曳流暢度驗證：拖曳三連桿機構之端點，確認其餘連桿即時跟隨運動，無矩陣翻轉或抖動，幀率大於 30 FPS。
3. 進入前端工程目錄執行編譯與測試驗證（Windows PowerShell 5.1，依 `GEMINI.md` 附錄使用內建 Node）：
   ```powershell
   cd FreeWebCad
   .\node-v24.21.0-win-x64\node.exe node_modules\typescript\bin\tsc --noEmit
   .\node-v24.21.0-win-x64\node.exe node_modules\vitest\vitest.mjs run
   .\node-v24.21.0-win-x64\node.exe node_modules\vite\bin\vite.js build
   ```
4. 確認 0 Errors、0 Warnings，且所有 TypeScript 宣告無殘留 `any`。
5. 驗證通過後，將 `docs/MASTER_PLAN.md` 中的 `[ ] Task 4.2` 更新為 `[x] Task 4.2`。
6. **止損機制**：若遇 LM 機構求解奇異矩陣或殘差發散連續 2 次未解決，立即停手向使用者報告。
