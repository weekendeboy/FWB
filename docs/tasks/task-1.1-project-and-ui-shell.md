/goal 於 FreeWebCad/ 初始化 Vite + React 19 + Tailwind v4 + TS Strict 前端專案環境（保留既有 public/occ/ WASM 分塊），配置 C++ 參考目錄永久隔離，並建立 SolidWorks 五大分區 UI 殼層與 Zustand 5 Stores 骨架
<!-- 指定執行模型：3.8 Low | 前置依賴任務：無 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務為純前端 UI / 架構設定任務，指定模型為 `3.8 Low`。**嚴格執行「零 C++ 讀取」鐵律**，嚴禁開啟或讀取工作區 `FreeCAD-main` 或 OCCT 參考目錄下的任何 `.h`、`.hxx`、`.cpp`、`.py` 檔案。
- **字典檔必讀要求**：必須先讀取 `docs/ARCHITECTURE_MAPPING.md` 第 1 節（第 1.1、1.2、1.3 節）與第 2 節（各資料型別定義），確認目錄骨架與 SolidWorks 佈局規格。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// FreeWebCad/src/types/math.ts
export interface Vector3D { x: number; y: number; z: number; }
export interface Quaternion { x: number; y: number; z: number; w: number; }
export type Matrix4x4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number
];
export interface Placement { position: Vector3D; rotation: Quaternion; }
export interface BoundingBox3D { min: Vector3D; max: Vector3D; }

// FreeWebCad/src/types/document.ts
export interface DocumentTree {
  id: string;
  name: string;
  unit: 'MMGS' | 'IPS';
  bodies: PartBody[];
  activeBodyId: string;
  rollbackIndex: number;
}

// FreeWebCad/src/types/viewport.ts
export type SelectionMode = 'VERTEX' | 'EDGE' | 'FACE' | 'BODY' | 'COMPONENT';
export type ViewportStyle = 'SHADED_EDGES' | 'SHADED' | 'HIDDEN_EDGES' | 'WIREFRAME';
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁散落至外層根目錄。

1. **專案配置與工具鏈**：
   - `[NEW] FreeWebCad/package.json`：配置 React 19、React-DOM 19、Vite 6、TypeScript 5.x、TailwindCSS v4、`@tailwindcss/vite`、Zustand 5、Immer、Three.js、`three-mesh-bvh`、Comlink、fflate、lucide-react。
   - `[NEW] FreeWebCad/vite.config.ts`：設定 React 與 Tailwind 外掛，設置 Worker 支援（`format: 'es'`），加入 Cross-Origin-Opener-Policy (`same-origin`) 與 Cross-Origin-Embedder-Policy (`require-corp`) 跨域標頭以啟用 `SharedArrayBuffer`，並設定 `server.watch.ignored: ['**/FreeCAD-main/**', '**/refs/**']`。
   - `[NEW] FreeWebCad/tsconfig.json`：配置 `strict: true`、`noImplicitAny: true`、`skipLibCheck: true`，且明確在 `exclude` 中排除 `../FreeCAD-main` 與 `../refs`。
   - `[NEW] FreeWebCad/index.html`：CAD 全螢幕容器與 Canvas 節點，配置防止右鍵預設選單與文字選取樣式。
   - **注意：既有之 `FreeWebCad/public/occ/` 分塊檔案（`manifest.json`、`opencascade.wasm.js`、`part0~3.bin`）必須妥善保留，不可刪除或覆寫**。

2. **核心資料結構 (Strict TS, Zero-Any)**：
   - `[NEW] FreeWebCad/src/types/math.ts`
   - `[NEW] FreeWebCad/src/types/tnp.ts`
   - `[NEW] FreeWebCad/src/types/document.ts`
   - `[NEW] FreeWebCad/src/types/sketch.ts`
   - `[NEW] FreeWebCad/src/types/features.ts`（包含 GrooveFeature, CircularPatternFeature, MirroredFeature）
   - `[NEW] FreeWebCad/src/types/assembly.ts`
   - `[NEW] FreeWebCad/src/types/worker-rpc.ts`
   - `[NEW] FreeWebCad/src/types/viewport.ts`
   - `[NEW] FreeWebCad/src/types/io.ts`

3. **Zustand 5 + Immer 狀態管理**：
   - `[NEW] FreeWebCad/src/store/useCadStore.ts`：管理目前開啟之 `DocumentTree`、選取集合（Selected IDs）、當前特徵節點與 Rollback 棒索引。
   - `[NEW] FreeWebCad/src/store/useSketchStore.ts`：管理草圖編輯狀態（`activeSketchId`、`entities`、`constraints`、DOF 自由度）。
   - `[NEW] FreeWebCad/src/store/useAssemblyStore.ts`：管理零件實例清單與裝配結合關係。
   - `[NEW] FreeWebCad/src/store/useUIStore.ts`：管理 SolidWorks 介面分區狀態（當前 Ribbon 分頁、左側面板模式 `FEATURE_MANAGER` ⇄ `PROPERTY_MANAGER`、啟用之對話框）。
   - `[NEW] FreeWebCad/src/store/useHistoryStore.ts`：管理 Undo / Redo 快照歷史隊列。

4. **SolidWorks 五大分區 UI 殼層**：
   - `[NEW] FreeWebCad/src/App.tsx`：視窗頂層容器與全域鍵盤監聽掛載點。
   - `[NEW] FreeWebCad/src/main.tsx`：React 19 掛載進入點。
   - `[NEW] FreeWebCad/src/ui/CommandManager/CommandManager.tsx`：頂部 Ribbon（特徵、草圖、組裝、評估）。
   - `[NEW] FreeWebCad/src/ui/LeftPanel/LeftDockPanel.tsx`：左側雙模核心面板，依據 UI 狀態切換。
   - `[NEW] FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx`：基準面（前基準面/上基準面/右基準面）、原點、實體主體與特徵節點展示。
   - `[NEW] FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx`：頂部具備 SolidWorks 標誌性綠勾 `✓` 與紅叉 `✗`，提供參數輸入與選取參照欄位。
   - `[NEW] FreeWebCad/src/viewport/HeadsUpViewToolbar.tsx`：視埠懸浮工具列（最適大小 `F`、視角方位、顯示樣式）。
   - `[NEW] FreeWebCad/src/viewport/ConfirmationCorner.tsx`：右上角確認角落，支援確認綠勾與取消紅叉。
   - `[NEW] FreeWebCad/src/ui/StatusBar/StatusBar.tsx`：底層狀態列，顯示座標、草圖定義狀態、MMGS 單位切換。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. 檢查目錄邊界：確認所有新建原始碼皆位於 `FreeWebCad/`，且 `FreeWebCad/public/occ/` 分塊檔案完整無損。
2. 進入前端工程目錄執行編譯驗證：
   ```powershell
   cd FreeWebCad
   pnpm exec tsc --noEmit
   pnpm exec vite build
   ```
3. 確認 0 Errors、0 Warnings，且所有 TypeScript 宣告無殘留 `any`。
4. 驗證通過後，將 `docs/MASTER_PLAN.md` 中的 `[ ] Task 1.1` 更新為 `[x] Task 1.1`。
5. **止損機制**：若遇設定或型別錯誤連續 2 次無法排除，立即停手並向使用者報告觸發原因與狀態。
