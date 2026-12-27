/goal 實作組裝件 Component Instancing 記憶體共享架構、插入零組件/固定/浮動 UI 與組裝件特徵樹層級管理
<!-- 指定執行模型：3.8 Low | 前置依賴任務：Gate 3.K / Headless Phase 5（已具備 types/assembly.ts, useAssemblyStore.ts, AssemblyRibbon.tsx 骨架） | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **開工必讀**：先讀 `docs/INDEX.md`，再依行號地圖點讀 `docs/ARCHITECTURE_MAPPING.md` 第 1.1 節（組裝件目錄）、第 1.3 節（組裝 UI）與第 2.4 節（`AssemblyComponentInstance` 資料合約）。
- **C++ 讀取限制**：本任務為組裝件前端資料結構與實例化渲染，指定模型為 `3.8 Low`。**嚴格執行「零 C++ 讀取」鐵律**，嚴禁開啟或讀取任何 C++ 原始碼檔案。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// FreeWebCad/src/types/assembly.ts
export interface AssemblyComponentInstance {
  instanceId: string;
  partDocumentId: string;       // 參照之零件檔案 ID (共用同一個 Shape/Geometry)
  name: string;
  placement: Placement;         // 實例當前於組裝世界之變換
  transformMatrix: Matrix4x4;   // 4x4 齊次變換矩陣
  isFixed: boolean;             // 是否固定 (Fix / Ground)
  color?: [number, number, number];
}
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄。

1. **組裝件記憶體共享實例化架構 (Component Instancing)**：
   - `[NEW] FreeWebCad/src/viewport/AssemblyRenderer.ts`：
     - 在 Three.js 場景中建立組裝根節點 `THREE.Group`。
     - 當組裝件中插入多個相同零件（例如螺栓、墊片或標準件）時，所有實例**100% 共享同一個零件之 `THREE.BufferGeometry` 與專屬材質**，嚴禁重複配置顯存或重新網格化。
     - 每個 `AssemblyComponentInstance` 映射為獨立的 `THREE.Object3D` 節點，僅透過更新節點之 `matrixWorld` 或 `(position, quaternion)` 驅動空間姿態變更。

2. **插入零組件流程與互動 UI**：
   - `[NEW] FreeWebCad/src/ui/Dialogs/InsertComponentDialog.tsx`：
     - 提供兩種來源：從當前已開啟的零件標籤頁中選取，或由本機磁碟選取 `.FCStd` / `STEP` / `.wcad` 載入。
     - 點選後，視埠進入「放置預覽模式」，滑鼠移動時零組件隨游標移動，左鍵單擊放置於指定空間位置。
     - 若為組裝件中的第一個零件，依 SolidWorks 標準自動預設為固定狀態（Fixed），其原點與組裝原點預設對齊。

3. **固定 (Fix) 與浮動 (Float) 狀態管理**：
   - `[EDIT] FreeWebCad/src/store/useAssemblyStore.ts`：
     - 管理組裝零件實例列表（`instances: Record<string, AssemblyComponentInstance>`）。
     - 提供 `toggleFixInstance(instanceId)` 方法。
   - `[NEW] FreeWebCad/src/ui/LeftPanel/AssemblyManagerTree.tsx`：
     - 組裝階層樹：根節點（組裝件）、原點、結合關係群組（Mates Folder）、零組件實例清單。
     - 零件節點前綴狀態標記：
       - `(f) 零件名<1>`：固定狀態（無法被滑鼠隨意拖曳）。
       - `(-) 零件名<2>`：浮動欠定義狀態（具備自由度，可被滑鼠拖曳移動/旋轉）。
     - 右鍵選單：提供「固定 (Fix)」、「浮動 (Float)」、「刪除實例」、「孤立顯示」等選單項目。

4. **組裝工具列 Ribbon 整合（已有骨架，勿重複新建）**：
   - `[EDIT] FreeWebCad/src/ui/CommandManager/AssemblyRibbon.tsx`（檔案已存在，目前僅為狀態列訊息與 `OPEN_FILE` / `INTERFERENCE` stub）：
     - 接線「插入零組件（Insert Components）」、「標準結合（Mate）」、「移動組件（Move Component）」、「旋轉組件（Rotate Component）」、「干涉檢查（Interference）」按鈕至 `useAssemblyStore` 與對話框。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. 記憶體共享驗證：插入 5 個相同零件實例，確認在 Chrome DevTools Memory Profiler 中僅存在 1 個 `BufferGeometry` 實例，顯存佔用不隨實例數量成倍暴增。
2. 固定/浮動切換驗證：右鍵切換固定與浮動，確認狀態標記 `(f)` 與 `(-)` 即時更新，且固定零件禁止直接位移。
3. 進入前端工程目錄執行編譯驗證（Windows PowerShell 5.1，依 `GEMINI.md` 附錄使用內建 Node 執行）：
   ```powershell
   cd FreeWebCad
   .\node-v24.21.0-win-x64\node.exe node_modules\typescript\bin\tsc --noEmit
   .\node-v24.21.0-win-x64\node.exe node_modules\vite\bin\vite.js build
   ```
   （並跑相關 Vitest 測試與確認 `useAssemblyStore` 狀態零 `any`。）
4. 確認 0 Errors、0 Warnings，且所有 TypeScript 宣告無殘留 `any`。
5. 驗證通過後，將 `docs/MASTER_PLAN.md` 中的 `[ ] Task 4.1` 更新為 `[x] Task 4.1`。
6. **止損機制**：若遇組裝樹狀資料結構循環引用連續 2 次無法排除，立即停手向使用者報告。
