/goal 修補 Phase 2（Task 2.1～2.4）盤點發現之缺陷：修復 OCCTScope 真實 Embind 漏釋放根因、二次收斂 sketch.ts 型別契約、打通 SketchFeature 寫入 DocumentTree 與 CAD Worker 成面閉環、補齊草圖自動/手動幾何約束 UI、支援基準面與 3D 實體平面開草圖並修復 Ctrl+8 相機奇異點

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.1, Task 2.2, Task 2.3, Task 2.4 | 程式碼根目錄：FreeWebCad/ -->



\---



\#### 【第一步：讀取邊界與點讀清單】

\* \*\*C++ 讀取限制\*\*：本任務為前端狀態閉環、UI 補齊與既有 WASM 封裝修補，\*\*嚴格執行「零 C++ 讀取」鐵律\*\*，嚴禁開啟或搜尋 `FreeCAD-main` / `refs` 下任何檔案。

\* \*\*字典檔必讀要求\*\*：開工前必須先讀取 `GEMINI.md` 與 `docs/ARCHITECTURE\_MAPPING.md` 第 1.1 節（目錄骨架）、第 2.2～2.3 節（草圖與特徵樹契約）、第 2.6 節（Worker RPC）、第 4.2 / 4.6 / 4.7 節與第 5.2 節（`OCCTScope` 規範）。



\---



\#### 【預查資料契約摘要（直接抄錄區）】



```ts

// 1. OCCTScope 真實 Embind 相容修正 (FreeWebCad/src/workers/cad/OCCTScope.ts)

// 根因：Emscripten Embind 的 ClassHandle.prototype.isDeleted 為函式 (() => boolean)。

// 舊寫法 `!item.isDeleted` 對函式求值恆為 false，導致真實 WASM 實例從未被呼叫 .delete()！

export interface Deletable {
  delete(): void;
  isDeleted?: boolean | (() => boolean);
}
// dispose() 內必須區分函式與布林屬性：

// const alreadyDeleted = typeof item.isDeleted === 'function' ? item.isDeleted() : Boolean(item.isDeleted);

// if (!alreadyDeleted) {

//   item.delete();

//   if (typeof item.isDeleted !== 'function') { item.isDeleted = true; }

// }



// 2. 草圖型別嚴格契約 (FreeWebCad/src/types/sketch.ts — 對齊 ARCHITECTURE\_MAPPING 2.2)

export type SketchEntityType = 'POINT' | 'LINE' | 'CIRCLE' | 'ARC' | 'SLOT'; // 嚴禁包含 RECT、SPLINE

// SketchArcEntity 僅保留 center, radius, startAngle, endAngle；嚴禁保留 startPoint / endPoint 冗餘欄位



// 3. SketchFeature 橋接 Phase 3 契約 (FreeWebCad/src/types/features.ts)

import { SketchPlaneDefinition } from '../utils/sketchPlaneMath';

import { TopoSubShapeRef } from './tnp';


export interface SketchFeature extends BaseFeatureNode {
  type: 'SKETCH';
  supportPlaneId: string;               // 'plane-front' | 'plane-top' | 'plane-right' | DatumPlane ID | Face Ref Key
  plane: SketchPlaneDefinition;         // 供 CAD Worker (DAGEngine / makeWireFace / makePrism) 直接消費之空間平面定義
  supportFaceRef?: TopoSubShapeRef;     // 若建立於 3D 實體平面上，記錄其 0-based localIndex 參照供下游參數化更新
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
}

【實作檔案邊界與功能規格】所有程式碼檔案必須置於 FreeWebCad/ 子目錄內。每完成一個步驟皆須確認 npx.cmd tsc --noEmit 通過。
S1. 修復 OCCTScope.ts 漏釋放 Bug 與算子生命週期清查
[EDIT] FreeWebCad/src/workers/cad/OCCTScope.ts：依上方契約 1 修正 Deletable 型別與 dispose() 邏輯，正確呼叫 Embind 原生 item.isDeleted() 方法，同時相容單元測試中的布林標記。
嚴格防呆禁令（禁止誤加引發 Double-Free）：在 tesselate.ts 中，嚴禁對 triHandle.get() 回傳之非擁有型指標包裝呼叫 .delete()，亦無須對 curve.GetType() 列舉值做任何釋放。實測確認 OCCTScope 真正開始執行 .delete() 後，tesselate.ts 內的 faceExp.Current()、TopoDS.Face_1 / Edge_1 / Vertex_1、loc.Transformation() 等追蹤項是否全部安全解構無 BindingError / deleted object 例外；若有任一方法在 Embind 中回傳非擁有型內部參照導致重複釋放，立即精準定位並移除該項多餘 track，不得盲目猜測。
[EDIT] FreeWebCad/src/workers/cad/operations/makeWireFace.ts：將迴圈中未追蹤的暫存包裝 mkEdge.Edge() 與 mkWire.Wire()（外框與孔洞組裝過程之中間 TopoDS_Edge / TopoDS_Wire）納入內部臨時 OCCTScope 管理，僅保留最終回傳給呼叫端的 TopoDS_Face[] 由外部傳入之 scope 管理。
[EDIT] FreeWebCad/src/workers/__tests__/occtScope.test.ts（並於真實 OCCT 測試驗證）：新增模擬 Embind isDeleted(): boolean 方法的測試案例，證明 dispose() 確實觸發 .delete()。
S2. src/types/sketch.ts 二次收斂（消除 Task 2.1 型別回退）
[EDIT] FreeWebCad/src/types/sketch.ts：移除 'RECT'、'SPLINE'、SketchRectEntity，並移除 SketchArcEntity 上的 startPoint? 與 endPoint?。
全域檢索 FreeWebCad/src 內所有引用 RECT、SketchRectEntity、arc.startPoint、arc.endPoint 之檔案（包含 GCSMapper.ts、makeWireFace.ts、PowerTrimTool.ts、OffsetEntitiesTool.ts、DxfReader.ts、DxfWriter.ts 與測試檔），統一改由 4 條 LINE 表示矩形，並以 arcStartPoint(arc) / arcEndPoint(arc) 計算圓弧端點。
S3. 打通「草圖編輯 ⇄ DocumentTree 特徵樹 ⇄ cad.worker.ts」閉環
[EDIT] FreeWebCad/src/types/features.ts：依上方契約 3 擴充 SketchFeature（補齊 plane: SketchPlaneDefinition 與 supportFaceRef?: TopoSubShapeRef）。
[EDIT] FreeWebCad/src/store/useSketchStore.ts、FreeWebCad/src/viewport/ConfirmationCorner.tsx、FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx：支援新建草圖與編輯既有草圖（editSketch(featureId)）兩種入口；進入草圖時保存初始快照（initialSnapshot）。點擊 ConfirmationCorner 綠勾 ✓（confirmSketch）：若為新建草圖：生成完整 SketchFeature（含自動命名如 草圖1、plane、entities、constraints），寫入當前活躍 PartBody.features（尊重 rollbackIndex 插入位置）並更新 tipFeatureId。若為編輯既有草圖：原地更新 PartBody.features 中對應 SketchFeature 的 entities 與 constraints。點擊 ConfirmationCorner 紅叉 ✗（cancelSketch）：若為新建草圖：直接清空暫態並退出，不寫入 PartBody.features。若為編輯既有草圖：將該草圖無損還原為進入編輯前的 initialSnapshot 並退出。在 FeatureManagerTree.tsx 中：確保已確認之 SketchFeature 顯示於特徵樹，並支援雙擊（或選單點擊「編輯草圖」）重新載入編輯；在非草圖編輯狀態下，3D 視埠亦應以淡灰色/青色線條渲染可見草圖輪廓（供後續拉伸選取）。
[EDIT] FreeWebCad/src/types/worker-rpc.ts 與 FreeWebCad/src/workers/cad/cad.worker.ts：將 makeWireFaces 正式接入 cad.worker.ts，新增 RPC 方法 tessellateSketchProfile(sketchId: string, entities: Record<string, SketchEntity>, plane: SketchPlaneDefinition): Promise<TransferableMeshPayload>（在 OCCTScope 內呼叫 makeWireFaces 合成複合面或單一面、存入 ShapeRegistry 或細分回傳），確保 makeWireFace.ts 不再是孤立檔案，且可直接供 Task 3.1 / 3.2 重用。
S4. 補齊草圖約束互動閉環（繪圖自動約束 + 手動約束面板 + Point 工具 + Drag 鎖）
[EDIT] FreeWebCad/src/viewport/SketchOverlay.tsx 與 FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx：新增「點 (POINT)」繪圖工具：在 SketchRibbon.tsx 補上「點」按鈕，於 SketchOverlay.tsx 支援單擊畫布建立 SketchPointEntity。繪圖自動幾何約束：邊角矩形（Corner Rect）：建立 4 條 LINE 時，自動建立 4 個角隅 COINCIDENT、2 個 HORIZONTAL 與 2 個 VERTICAL 約束，並觸發 solveSketch。中心矩形（Center Rect）：建立 4 條外框 LINE + 2 條建構對角線 LINE + 1 個中心 POINT，自動綁定四角 COINCIDENT、外框水平/垂直、以及中心點對兩條對角線的 MIDPOINT 約束。直線 / 三點弧繪製時：若起點或終點吸附至既有圖元端點/圓心/原點，自動建立 COINCIDENT（吸附原點則建立 FIXED (0,0) 或與原點重合）；直線觸發水平/垂直推論吸附時，自動建立 HORIZONTAL / VERTICAL 約束。手動幾何約束關係列（Add Relations UI）：當使用者在草圖中選取 1～3 個圖元（支援 Shift / Ctrl 多選草圖圖元或端點）時，於 LeftPanel（草圖屬性區）或視埠懸浮上下文工具列動態顯示適用的約束按鈕：重合（COINCIDENT）、水平（HORIZONTAL）、垂直（VERTICAL）、共線/平行（PARALLEL）、正交（PERPENDICULAR）、相切（TANGENT）、同心（CONCENTRIC）、等長（EQUAL_LENGTH）、等半徑（EQUAL_RADIUS）、點在曲線上（POINT_ON_CURVE）、中點（MIDPOINT）、對稱（SYMMETRIC）、固定（FIXED），以及刪除既有約束功能。點擊後寫入約束並立即呼叫 solveSketch。dragSolve In-Flight RPC 鎖：在 SketchOverlay.tsx 加入 dragInFlightRef 與 pendingDragTargetRef；前一次 dragSolve 尚未 resolve 前不重複發送新 RPC，僅更新最新游標座標並於 finally 中補發最後一筆，徹底杜絕佇列堆積延遲。
S5. 支援選取基準面／3D 實體平面開草圖 + 修復 Ctrl+8 相機奇異點
[EDIT] FreeWebCad/src/utils/sketchPlaneMath.ts、FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx、FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx：移除 SketchRibbon.tsx 硬編碼 'plane-front'。支援兩種標準 SolidWorks 開草圖流程：先選面再開草圖：若已選取 plane-front / plane-top / plane-right / DatumPlaneFeature，直接於該基準面開啟草圖；若在 3D 視埠已選取某實體的平面 FACE（由 selectedSubShapes 取得 featureId 與 localIndex），從對應 TransferableMeshPayload 提取 faceIdMap[triIdx] === localIndex 之所有三角形，驗證各三角面法向平行（平面度容差 $10^{-3}$，若為圓柱/曲面則拒絕並於狀態列提示「請選取平坦表面或基準面以建立草圖」），計算該面外法向 normal、面積加權重心 origin 與正交切向 xDir，據此建立草圖並記錄 supportFaceRef。先按「草圖繪製」再選面：若點擊按鈕時未選取任何平面，進入「等待選取基準面或平坦實體面」提示狀態（顯示三大基準面供點擊，或點擊實體平坦面後立即進入草圖並自動正視於該面）。
[EDIT] FreeWebCad/src/viewport/ViewportController.ts：修復 setNormalToPlane 反向 Up 向量奇異點：當 startUp 與目標 upVec 點積 $< -0.999$ 時，改用四元數球面插值（Quaternion.slerp）或注入與視線正交之過渡軸，嚴禁 lerpVectors 經過 (0,0,0) 產生 NaN。當活躍相機為 OrthographicCamera 時，同步依據目標距離與視埠長寬比更新正交視錐 / zoom。
S6. 文件與架構字典更新
[EDIT] docs/ARCHITECTURE_MAPPING.md：第 1.1 節目錄骨架補齊遺漏登記的所有既有與本次新增檔案（含 occ.ts、DimensionInputPopover.tsx、sketchPlaneMath.ts、ConvertEntitiesTool.ts、OffsetEntitiesTool.ts、PowerTrimTool.ts、SketchOverlay.tsx、SmartDimensionOverlay.tsx、workerPool.ts 等）。第 2.3 節同步 SketchFeature 最新介面；第 4.6 節修正 BRepMesh_IncrementalMesh_2 納入 scope.track 範例；第 5.2 節同步修正後的 OCCTScope 範本。
[EDIT] docs/MASTER_PLAN.md：於任務總表 Task 2.4 與 Task 3.1 之間插入 Task 2.5 一列，全部檢查通過後標記為 [x]。
【強制自我檢查機制（Self-Check Protocol）】單元測試擴充：新增測試涵蓋（a）OCCTScope 對 isDeleted() 函式物件的真實釋放、（b）草圖確認綠勾寫入 PartBody.features 與紅叉還原快照、（c）矩形自動約束求解後拖曳角點仍保持矩形不散架、（d）3D 實體平坦面提取 SketchPlaneDefinition 與曲面拒絕邏輯、（e）setNormalToPlane 在反向 up（如 (0,-1,0) 轉 (0,1,0)）下零 NaN。進入 FreeWebCad/ 依序實跑並確認全部通過：PowerShellnpx.cmd tsc --noEmit
npx.cmd vitest run
npm.cmd run test:occt
npx.cmd vite build
確認 0 Errors、0 Warnings，FreeWebCad/src（排除測試）內 any 數量嚴格為 0，主執行緒零 opencascade / planegcs 直接引用。止損機制：若遇特定 OCCT 實例在 OCCTScope 啟用真實 .delete() 後拋出 BindingError / double-free，連續 2 次定位未果時立即停手，回報確切類別名稱、觸發檔案行號與已排除假設。
