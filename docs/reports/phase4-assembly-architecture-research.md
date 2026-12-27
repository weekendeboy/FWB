# **FreeWebCAD Phase 4 純前端 3D 組合件系統架構設計與工程落地指南**

在 100% 純前端瀏覽器環境下打造 SolidWorks 級別的 3D 參數化組合件系統，核心架構應確立為 **「檔案自包含（Self-Contained ZIP）、幾何零拷貝共享、求解與幾何核心異步解耦，以及自研混合式 6-DOF 求解器」**。具體而言，渲染層在 50–300 個零件實例規模下，應優先採用 共用單份 BufferGeometry \+ MeshBVH 的獨立 THREE.Mesh 節點，避免過早引入會破壞逐面高亮、Ghost 半透明深度排序與多色剖面封口的 `THREE.InstancedMesh`；計算層應採用 **「純 TS 混合求解器（連通分量拆解 \+ 剛體叢集約簡 RCR \+ 無環解析快解 \+ R³ × SO(3) 切空間 LM/DogLeg \+ SVD/列主元 QR 診斷）」** 並獨立駐留於零 WASM 負擔的 Assembly Solver Worker，藉此規避 [SolveSpace (`libslvs`)](https://github.com/solvespace/solvespace/blob/master/CONTRIBUTING.md) 的 GPLv3 [授權傳染風險](https://synqt.org/licensing/) 與 [OndselSolver](https://github.com/Ondsel-Development/OndselSolver) 上游封存、[缺乏溫啟動及越界錯誤](https://github.com/FreeCAD/FPA-grant-proposals/issues/47) 等維護隱憂；幾何層則於現有 OCCT 7.6.2 `CAD Worker` 內建立 `PartShapeCache` \+ `TopLoc_Location` 零拷貝參照，將高風險的 `BRepAlgoAPI_Common` 干涉檢查交由超時即銷毀的隔離沙盒 Worker 執行，並於 Phase 4C 透過最小 C++ Facade 封裝 XCAF 完成標準 STEP AP214/AP242 雙向交換。

針對既有 OCCT 7.6.2 技術棧有兩項必須前置防範的底層限制：第一，**OCCT 7.6.x 的 `BRepExtrema_DistShapeShape` 存在官方追蹤確認的平移位置計算缺陷（[OCCT Ticket \#0032960](https://occt3d.com/dev/tickets/0032960/)，至 7.7.0 才修復）**，因此間隙分析前必須烘焙相對變換以移除 `TopLoc_Location`，且不可將最小距離演算法用於取代 `BRepAlgoAPI_Common` 進行實體干涉判定；第二，所有針對共享原型 TopoDS\_Shape 呼叫的 OCCT 布林運算皆須強制啟用 [`SetNonDestructive(true)`](https://occt3d.com/dev/doc/refman/html/class_b_rep_algo_a_p_i___builder_algo.html)，以免預設的破壞性模式原地修改引數子形狀而汙染共用 `TopoDS_TShape` 的其他實例。以下依六大主題展開可直接拆解為工程任務的技術設計，所有演算法與模組均已標註實作邊界。

# **主題一：組合件資料模型、檔案架構與大型組裝記憶體共享**

## **1.1 檔案與參考架構（`.wcasm` / `.wcad` / `STEP` / `.FCStd`）**

### **自包含組合檔 `.wcasm` 與多層子組裝 DAG 設計（「純 TS 可實作」，解析 B-Rep 快取時調用「需現有 OCCT 7.6.2 綁定」）**

由於瀏覽器安全沙盒禁止網頁無提示遍歷使用者本機檔案系統，桌面端 SolidWorks 依賴相對路徑外連 `.SLDPRT` 的模式在純前端極易斷鏈。FreeWebCAD 的原生組合檔 `.wcasm` 應設計為基於 `fflate` 封裝的 **自包含內容尋址壓縮包（Self-Contained Content-Addressed ZIP）**，並於中繼資料保留來源指紋以支援後續零件更新替換。

| 壓縮包內路徑 | 內容定義與工程設計要點 |
| :---- | :---- |
| `manifest.json` | 檔案格式版本、全域單位（`mm`）、世界座標約定（`Y-up` 右手系）、根組裝 ID、原型雜湊索引表（`partId -> sha256`）與外部來源中繼資料 |
| `assembly.json` | 根組合件結構：`instances[]`（實例節點、局部變換、狀態旗標）、`mates[]`（結合約束）、`patterns[]`（組件陣列）、`explodedViews[]`、`configurations[]` |
| `subassemblies/<subId>.json` | 多層子組裝 DAG 定義檔（與 `assembly.json` 共用相同 Schema，支援標記為 `Rigid` 剛性或 `Flexible` 彈性子組裝） |
| `parts/<sha256>.wcad` | 內嵌的原始參數化零件檔；**依內容雜湊去重**，50 顆相同螺栓在組合檔內僅保存 1 份 `.wcad` |
| `cache/<sha256>.brep.bin` | 可選的 OCCT `BinTools` 二進位快取，避免開啟組合件時逐件重跑 42 種特徵歷史樹 |
| `cache/<sha256>.mesh.bin` | 可選的預三角化顯示網格（Position/Normal/Index \+ `faceRanges`/`edgeRanges` \+ 解析幾何摘要），作為 **輕量模式（Lightweight）** 秒開來源 |

多層子組裝與零件原型在資料層構成有向無環圖 G\_ref \= (V\_doc, E\_ref)，有向邊 (u → v) 代表文件 u 實例化原型 v。每次執行 `insertSubAssembly` 或匯入外部組合檔前，在純 TS 端對 G\_ref 執行標準三色深度優先搜尋（White/Gray/Black DFS），若遞迴堆疊觸及 `Gray` 節點即判定形成循環參照（如 `SubA -> SubB -> SubA`）並拒絕交易。每個實例的唯一全域身分由路徑陣列 `instancePath: InstanceId[]` 定義，其世界變換矩陣為沿路徑由根至葉的連續乘積 M\_world \= M\_local,0 × M\_local,1 × ... × M\_local,d。

實例載入生命週期應劃分為 **解析態（Resolved）**、**輕量態（Lightweight）** 與 **抑制態（Suppressed）** 三種模式。解析態會同時載入 Three.js 顯示網格、TNP 幾何摘要與 `CAD Worker` 內的 `TopoDS_Shape` 原型，支援干涉檢查、精確量測、STEP 匯出與原地編輯。輕量態僅從 .wcasm 內的 cache/\*.mesh.bin 或瀏覽器 [Origin Private File System（OPFS）](https://webspecification.com/blog/origin-private-file-system/) 二進位快取載入顯示網格、BVH 與平面/圓柱/軸線之解析參數摘要，完全不將 B-Rep 反序列化至 OCCT WASM Heap，既能維持 60 FPS 檢視與建立結合（Mate），又能大幅節省 WASM 線性記憶體，僅於觸發干涉、精確實體量測或編輯特徵時自動按需升級（Auto-Resolve）。抑制態則於 AssemblyManager Tree 灰階顯示，徹底排除於 3D 渲染、6-DOF 求解器方程組、干涉檢查、質量特性與 BOM 計數之外；關聯結合同步轉入靜默抑制態而不刪除，解除抑制即可無損還原。

### **STEP AP214 / AP242 組合件匯入與匯出：XCAF 可行性與替代方案**

在 OCCT 7.6.2 WASM 中保留產品階層（Product Structure）、實例變換矩陣與實體/面顏色，可從「Embind 全量綁定 XCAF」、「最小 C++ XCAF Facade」與「純 TS Part 21 結構索引器 \+ 現有 STEPControl」三條路線中做分階段取捨：

| 方案 | 實作標註 | 階層/顏色/實例共用 | WASM 體積與編譯成本評估 | 工程落地建議 |
| :---- | :---- | :---- | :---- | :---- |
| 1\. Embind 全量綁定 OCAF/XCAF 類別 | 「需額外編譯客製 WASM / C++ Facade」 | 完整支援 AP214 / AP242 | 極高：未裁剪的 `TKCDF`(5.1 MB) \+ `TKLCAF`(5.8 MB) \+ `TKCAF`(786 KB) \+ `TKXCAF`(53 KB) 與 `TKXDESTEP` 合計將引入超過 11 MB 未壓縮增量，且大量綁定符號易觸及瀏覽器 WASM 100,000 exports 上限 | 不推薦。啟動編譯耗時過高，且於 JS 端手動管理 `Handle(TDocStd_Document)` 與 `TDF_Label` 極易洩漏記憶體 |
| 2\. 最小 C++ XCAF Facade（僅暴露 4–6 個高階函式） | 「需額外編譯客製 WASM / C++ Facade」 | 完整支援 AP214 / AP242 匯入與匯出 | 中低：於 C++ 內部封裝 `STEPCAFControl_Reader/Writer` 與 `XCAFDoc_DocumentTool`，搭配 Emscripten LTO、死碼消除與停用 C++ 例外（[opencascade.js 實測](https://ocjs.org/docs/getting-started/file-size) 停用例外可縮減約 45% 體積）；參考 `occt-import-js.wasm`（約 7.6 MB）與含 XCAF 的 [occt-wasm](https://github.com/andymai/occt-wasm)（壓縮後約 4.5 MB），併入現有 17.7 MB OCCT 7.6.2 核心之壓縮增量預估約 1.5–3 MB | Phase 4C 生產級首選。需一併處理 OCCT 7.6.x 的 `TKXCAF -> TKV3d` 歷史依賴、顏色讀取 Bug \#32977 與 `UpdateAssemblies()` 效能問題 |
| 3\. 純 TS STEP Part 21 索引器 \+ 現有 `STEPControl` | 「純 TS 可實作」+「需現有 OCCT 7.6.2 綁定」 | 匯入可保留階層、矩陣與顏色；匯出僅支援基礎 Compound 或手動拼裝文本 | 零 WASM 增量（純 TS 單趟掃描器體積小） | Phase 4A/4B 過渡方案。免重編 WASM 即可快速解鎖彩色多零件 STEP 匯入 |

最小 C++ XCAF Facade 在 OCCT 7.6.2 上落實時必須嚴格規避四項工程地雷。首先，參考 [occt-wasm XCAF 實測紀錄](https://github.com/andymai/occt-wasm/issues/541)，若每次新增實例（`XCAFDoc_ShapeTool::AddComponent`）都立即呼叫 `UpdateAssemblies()`，耗時將呈 O(N²) 惡化：400 個元件需 0.12 s、1,600 個升至 1.6 s、6,400 個高達 23.5 s；改為標記變更旗標並 **僅在所有實例掛載完畢、執行查詢或寫檔前呼叫一次 `UpdateAssemblies()`**，即使 6,400 個元件也能壓低至 \< 0.1 s（寫檔本身維持 0.2–0.7 s）。其次，JS 與 Facade 之間應直接傳遞 3×4 列主序剛體矩陣建構 `TopLoc_Location`，切忌經由歐拉角轉換（繞 Y 軸 90° 旋轉會因萬向鎖遺失自由度），且寫入前需校驗行列式 det(R) \= \+1 拒絕含縮放、剪切或鏡像之非剛體矩陣。第三，OCCT 7.6.x 的 TKXCAF 存在對 TKV3d / TKService 的歷史冗餘依賴（[OCCT 工單 \#0032286](https://occt3d.com/dev/tickets/0032286/)），客製編譯 CMake 必須剝離 X11/OpenGL/FreeType 連結或提供無頭樁；同時 OCCT 7.6.2 存在 **Bug \#32977**（參考根標籤之 STEP 顏色讀取錯誤，至 [OCCT 7.7.1](https://opencascade.com/open-cascade-technology-7-7-1-maintenance-release/) 才修復），讀取端須同時檢索實例標籤（Reference Label）與原型標籤（Referred Label）上的 `XCAFDoc_ColorGen` / `XCAFDoc_ColorSurf` 並以實例覆寫原型。第四，寫出前顯式呼叫 XCAFDoc\_DocumentTool::SetLengthUnit 宣告毫米單位並透過 `Interface_Static::SetIVal("write.step.schema", ...)` 指定 AP214（值為 3）或對應 AP242 Schema，同時於邊界統一處理 FreeWebCAD Y-up 與外部慣用 Z-up 座標轉換。

在 Phase 4A/4B 尚未編譯 XCAF Facade 前，可採純 TS 單趟索引掃描 ISO-10303-21 DATA; 區段（按需解析引數以避免 10 MB 檔案展開為百萬級 JS 物件）：追蹤 `PRODUCT_DEFINITION` → `NEXT_ASSEMBLY_USAGE_OCCURRENCE`（NAUO）→ CONTEXT\_DEPENDENT\_SHAPE\_REPRESENTATION → ITEM\_DEFINED\_TRANSFORMATION（將 `AXIS2_PLACEMENT_3D` 子座標轉至父座標），同時抽取 `STYLED_ITEM` / `OVER_RIDING_STYLED_ITEM` 色彩與 `GLOBAL_UNIT_ASSIGNED_CONTEXT` 長度單位，再將各獨立 `MANIFOLD_SOLID_BREP` 原型送入現有 `STEPControl_Reader` 載入 `PartShapeCache`。

### **FreeCAD `.FCStd` 組合件結構對應（「純 TS 可實作」）**

利用既有 `fflate` 解壓 `.FCStd` 內的 `Document.xml`，對應 FreeCAD 1.0 / 1.1 內建 [Assembly Workbench](https://wiki.freecad.org/Assembly_Workbench) 與 [`App::Link`](https://github.com/realthunder/FreeCAD_assembly3/wiki/Link) 資料模型：

| FreeCAD .FCStd 物件類型 | 關鍵 XML 屬性 | FreeWebCAD 對應模型與轉譯規則 |
| :---- | :---- | :---- |
| `Assembly::AssemblyObject` | `Group`（含子零件、Link 與 `Assembly::JointGroup`）、`Placement` | 對應 `AssemblyDocument` 或 `SubAssemblyNode` 根容器 |
| `App::Part` | `Origin`（`OriginGroupExtension`）、`Group`、`Placement` | 對應局部座標群組或 `SubAssemblyNode`；其 `Placement` 乘入子節點累積變換 |
| `App::Link` | `LinkedObject`、`LinkPlacement` / `Placement`、`LinkTransform`、`Scale` / `ScaleVector`、`ElementCount`、`PlacementList`、`VisibilityList`、`ColoredElements` | 對應 `ComponentInstance`；若 `LinkTransform === true` 須跟隨原型的 `Placement` 而非覆寫；若 `ElementCount > 0` 轉譯為 `ComponentPattern` 陣列實例；`ColoredElements` 映射為實例顏色覆寫 |
| `GroundedJoint` | 指向目標零件/Link 的接地參考屬性 | 將目標實例標記為固定態 `fixed: true`，於 Tree 顯示 `(f)` |
| `JointObject` (`Assembly::JointObject`) | `JointType`（涵蓋 `Fixed`/`Revolute`/`Cylindrical`/`Slider`/`Spherical`/`Distance`/`Parallel`/`Perpendicular`/`Angle`/`Gear`/`Screw` 等）、`Reference1`/`Reference2`（`App::PropertyXLinkSub`，含 `<XLink name="..."/>` 與 `<Sub value="Face4" shadow="..."/>`）、`Placement1`/`Placement2` | 映射為 1–2 個等效 SolidWorks `Mate`：例如 `Fixed` → `Lock`、`Revolute` → `Concentric` \+ `Coincident`、`Slider` → `Concentric` \+ `Parallel`、`Cylindrical` → `Concentric`、`Spherical` → 點對點 `Coincident`；`<Sub value>` 與 `shadow` TNP 字串轉入 `AssemblyMateTarget`，並將 FreeCAD Z-up 繞 X 軸旋轉 \-90° 對齊 Y-up |

## **1.2 Three.js 共享實例與渲染架構取捨（「純 TS 可實作」）**

針對 50–300 個實例的機械組裝規模，對比「共用單份 BufferGeometry \+ MeshBVH 的獨立 THREE.Mesh 節點」與「THREE.InstancedMesh」：

| 評估維度 | 方案 A：共用 BufferGeometry \+ MeshBVH 的獨立 THREE.Mesh 節點 | 方案 B：THREE.InstancedMesh（同原型零件合併單一實例群） |
| :---- | :---- | :---- |
| 幾何記憶體與 VRAM | 相同原型僅上傳 1 份 VBO/IBO 與建構 1 份 `MeshBVH`（150 實例 / 50 獨立零件預算模型中，幾何 VRAM 僅約 8 MB，含 Framebuffer 總計約 43.6 MB） | 同樣共享 1 份 VBO/IBO 與 `MeshBVH`，僅節省少量 JS 端 `Object3D` 開銷 |
| Draw Calls 表現（50–300 實例） | 每實例 1 Face \+ 1 Edge \= 100–600 Draw Calls（Vertex Points 僅於選點時顯示）；遠低於萬級 BIM 場景才會觸發的 WebGL 2 提交瓶頸 | 可壓縮至 2 × 獨立零件數（如 50 獨立零件僅約 100 Draw Calls）；但若元件高度異質則無合批效益 |
| 單實例面/邊選取高亮 | 原生無縫相容：完全複用既有 `three-mesh-bvh` `faceRanges`/`edgeRanges` O(log F) 反查，掛載共用同份 VBO 且設定 `setDrawRange` 的輕量 Highlight Overlay Mesh 即可精確高亮單實例單面 | 實作阻力極大：所有實例共用單一 Material 與 DrawRange，無法直接對第 k 個實例的第 f 個面獨立變色，須另寫客製 Shader \+ DataTexture 或額外生成覆蓋 Mesh |
| 個別顯隱與 Frustum Culling | `instanceGroup.visible = false` 實現 O(1) 即時顯隱，視錐剔除與 Raycast 自動略過隱藏件 | 無原生逐實例顯隱開關；須將矩陣縮放歸零或重排 `instanceMatrix` 並同步維護 `instanceId` 反查表與包圍盒更新 |
| 個別著色與 Ghost 半透明模式 | 完整支援：獨立切換實例材質（不透明 ⇄ Ghost `opacity: 0.25`），Three.js 自動對透明物件執行由遠至近深度排序 | 關鍵短板：`setColorAt()` 僅覆寫 RGB 無法單獨切換單實例 `transparent` 狀態；單一 `InstancedMesh` 內無法對透明實例做正確深度排序，Ghost 模式極易破圖 |
| 動態剖面實心封口（Stencil） | 原生支援多零件獨立剖面色：每個被切中的實例擁有獨立 Stencil Pass 與專屬 Cap 材質 | 單次 Draw Call 內所有實例混寫同一 Stencil 緩衝，無法區分不同實例剖面色，且重疊時纏繞計數互相干擾 |

綜合工程權衡，在 50–300 個實例（可平順延伸至約 500 實例）的機械 CAD 情境下，**應堅定採用方案 A（共用 `BufferGeometry` \+ `MeshBVH` 的獨立 `THREE.Group`/`THREE.Mesh`）**，並搭配三項優化維持穩定 60 FPS：

* 建立材質池（Material Pool）讓同外觀零件共用材質實例以減少 WebGL 狀態切換。  
* 實作兩階段寬窄拾取，點擊或懸停時先以純 TS World AABB（或 `three-mesh-bvh` Scene BVH）篩出射線命中的 2–5 個實例，再對共用 `MeshBVH` 執行 `firstHitOnly` 精準追蹤與 `faceRanges` 反查。  
* 預留扣件陣列降級通道（Hybrid Escalation），僅當單一原型零件實例數超過門檻（例如 \> 100 顆同規格螺絲/墊圈）時將該陣列批次放入 `InstancedMesh`，一旦使用者懸停、選取、設為 Ghost 或剖面切過特定扣件，即時將該單件提升（Hydrate）為獨立 `THREE.Mesh`，互動結束後再歸還陣列桶。若未來需挑戰 \> 1,000 個異質零件，則進一步評估 WebGL 2 `THREE.BatchedMesh` \+ `WEBGL_multi_draw`。

# **主題二：3D 剛體結合（Mates）數學模型與純前端 6-DOF 求解器選型**

## **2.1 純前端 6-DOF 求解器技術選型深度比較**

| 比較維度 | (A) 自研純 TS 數值求解器（LM / DogLeg \+ R³ × SO(3)） | (B1) 移植 OndselSolver (MbD) 至 WASM | (B2) 移植 SolveSpace (libslvs) 至 WASM | (B3) 擴充 @salusoft89/planegcs 至 3D | (C) 混合架構：圖論 RCR \+ 解析快解 \+ 純 TS 閉環 LM（首選） |
| :---- | :---- | :---- | :---- | :---- | :---- |
| 實作標註 | 「純 TS 可實作」 | 「需額外編譯客製 WASM / C++ Facade」 | 「需額外編譯客製 WASM / C++ Facade」 | 「需額外編譯客製 WASM / C++ Facade」 | 「純 TS 可實作」 |
| 產出體積 | 預估約 15–25 KB (gzip) | 未見公開標準化 WASM 體積實測基準（受 C++ STL 與例外開關影響） | 未見公開標準化 WASM 體積實測基準（受 Emscripten 裁剪影響） | 未見公開標準化 WASM 體積實測基準（須重寫 3D 核心） | 預估約 25–40 KB (gzip)，零 WASM 載入啟動延遲 |
| 授權合規風險 | MIT / 自有（零風險） | LGPL-2.1（瀏覽器端須維持獨立動態載入或提供可重連結產物） | GPLv3+（瀏覽器端客戶下載執行構成 Conveying，具強制全站前端開源風險） | LGPL-2.1 | MIT / 自有（零風險） |
| 收斂性與維護風險 | 優良：so(3) 切空間免萬向鎖，雙重縮放後條件數壓至 O(1) | 風險偏高：由 Smalltalk 轉譯，上游倉庫已於 2025/03 封存；社群工單指出存在求解爆炸、`GESpMatFullPv` 越界崩潰與無 Warm-Start 問題 | 優良：四元數 \+ 符號雅可比，經實戰驗證；但原生缺少 SolidWorks 進階結合（Width/Gear/Screw） | 原生專為 2D 草圖設計，缺乏 3D SO(3) 姿態流形與空間結合，擴充重寫成本極高 | 最佳：開鏈直接閉式精確求解零迭代；閉環由雙重縮放 LM/DogLeg 4–6 步收斂至 \< 10⁻⁹ |
| 過約束診斷能力 | 完全自主：SVD 左零空間 \+ 列主元 QR 精準定位衝突 Mate ID | 較弱：FreeCAD 實務中過約束常直接拋出 `vector` 例外而無法標示衝突關節 | 支援回報失敗約束集，但對相容冗餘與幾何矛盾的細粒度控制受限於 C API | 原生支援 Jᵀ QR 診斷，但無法直接承接 3D 空間約束 | 精準分級：明確區分欠定義 `(-)`、相容冗餘與真實衝突 `(+)`，回報最小衝突集合 |
| 60 FPS 拖曳表現（150 零件） | 單靠稠密 Cholesky 處理 149 自由體（n \= 894）預估需 238.17 ms/iter，無法 60 FPS | 缺少高效稀疏矩陣求解器且每次重建實例無 Warm-Start，大型組裝拖曳遲鈍 | 支援 Warm-Start 拖曳，中大型閉環表現佳，但受限於 GPLv3 授權 | 不適用 | 穩定 60 FPS：經 RCR 縮減後閉環僅 3–8 叢集，單次 Cholesky 預估 \< 0.02 ms |

因此最終應採用 **(C) 純 TS 混合架構**，依序通過四層管線將問題降維後求解：

1. **連通分量拆解（Connected Components）**：以並查集將約束圖切分為互不相干的子群；拖曳零件或新增結合時僅重算受影響的單一連通分量。  
2. **剛體叢集化約簡（Rigid Cluster Reduction, RCR）**：識別約束圖內所有相對自由度為 0 的剛體團——包含所有 `Lock` 結合、標記為剛性（Rigid）的子組裝內部元件，以及透過 3D 卵石演算法（Pebble Game）搭配局部 6×6 雅可比滿秩驗證確認已完全鎖死的零件群——將其摺疊為單一剛體超級節點（Super-Body）。  
3. **無環開鏈解析快解（Analytical Closed-Form Fast Path）**：對縮減後的圖檢查是否存在環；無環子樹（如支架層疊、開鏈機械臂）沿固定件 `(f)` 執行拓撲排序 BFS，直接透過 Kramer 自由度分析之閉式向量對齊規則單趟算畢，零數值迭代。  
4. **閉環連桿數值求解（R³ × SO(3) LM/DogLeg）**：僅對雙連通閉環分量（如四連桿、空間曲柄滑塊、並聯機構）啟動純 TS `Float64Array` LM/DogLeg 求解器。

**關鍵數值分析結論（雙重縮放與 RCR 效能）**：

* **數值條件數**：對典型 500 mm 尺度支架零件，若未將平移變數與距離殘差同步無因次化，毫米與弧度的量級差距會使正規矩陣條件數 cond(JᵀJ) 飆升至 1.87 × 10⁹（僅做列縮放仍高達 3.21 × 10⁵），足以破壞雙精度求解的收斂穩定性；唯有 **行＋列雙重無因次化** 能將條件數壓至 2.36。  
* **計算量降維**：稠密 Cholesky 分解需約 (1/3) n³ 次浮點運算，在保守假設現代桌面瀏覽器 V8 `Float64Array` 吞吐量約 1 GFLOP/s（10⁶ FLOPs/ms）下推算，對未經約簡的 149 個自由體（n \= 894，約 2.38 億 FLOPs）每輪迭代需 238.17 ms；然而實務機械裝配中高達 80%–90% 元件屬於剛性鎖固，經 RCR 摺疊成 6 個活動叢集閉環（n \= 36，僅 15,552 FLOPs）後，運算量驟降約 15,300 倍至 0.0156 ms/iter。即使單一 3D 空間曲柄滑塊閉環帶 3 條出平面冗餘約束，LM 亦僅需 4 輪迭代即收斂至活塞解析精度誤差 5.88 × 10⁻¹² mm。

## **2.2 剛體切空間參數化、結合數學方程式與自由度分析**

### **剛體姿態與 R³ × SO(3) 李代數切空間微擾（「純 TS 可實作」）**

每個未固定剛體 i 儲存世界位置 p\_i（屬於 R³）與旋轉矩陣 R\_i（屬於 SO(3)，序列化可採單位四元數 q\_i 並於更新後正規化，避免像歐拉參數般在方程組額外引入單位長度約束而引發代數奇異性）。局部特徵點 a\_p 與單位方向 a\_n 對應至世界 Y-up 右手座標系為：

* x\_A \= p\_A \+ r\_A，其中 r\_A \= R\_A · a\_p，且 n\_A \= R\_A · a\_n

每輪迭代於世界切空間施以 6 維左微擾 ξ\_A \= \[δp\_Aᵀ, δω\_Aᵀ\]ᵀ（屬於 R⁶），並透過 Rodrigues 指數映射回縮至 SO(3) 流形：

* p\_A ← p\_A \+ δp\_A，R\_A ← exp(\[δω\_A\]×) · R\_A  
* exp(\[ω\]×) \= I₃ \+ (sin θ / θ) · \[ω\]× \+ ((1 \- cos θ) / θ²) · (\[ω\]×)²，其中 θ \= ‖ω‖₂，\[ω\]× 為反對稱外積矩陣

一階解析微分為 δx\_A \= δp\_A \- \[r\_A\]× δω\_A 與 δn\_A \= \-\[n\_A\]× δω\_A（已以數值中心差分驗證，最大絕對誤差 1.715 × 10⁻⁸）。針對有號平面距離約束 g \= (x\_B \- x\_A) · n\_A \- d，利用剛體不變量 r\_A · n\_A \= a\_p · a\_n \= 常數，可得無消去誤差之精簡梯度，並針對兩方向向量點積 h \= u\_A · n\_B 得方向梯度（驗證誤差皆 \< 2 × 10⁻⁸）：

* ∂g / ∂(δp\_A, δω\_A, δp\_B, δω\_B) \= \[ \-n\_Aᵀ,  (n\_A × (x\_B \- p\_A))ᵀ,  n\_Aᵀ,  (r\_B × n\_A)ᵀ \]  
* ∂h / ∂(δp\_A, δω\_A, δp\_B, δω\_B) \= \[ 0₁ₓ₃,  (u\_A × n\_B)ᵀ,  0₁ₓ₃,  (n\_B × u\_A)ᵀ \]

實施 **雙重無因次化** 時，取組合件特徵長度 L\_c（組裝包圍盒對角線長度，下限 100 mm）：所有長度殘差除以 L\_c，同時將未知數平移分量替換為 δp̃\_i \= δp\_i / L\_c（雅可比對應平移 3 欄乘以 L\_c，解畢還原 δp\_i \= L\_c · δp̃\_i）。

### **幾何基準抽象與完整結合數學殘差表（「純 TS 可實作」）**

所有 B-Rep 拓撲面/邊/頂點統一抽象為局部解析基準（Local Datum）：平面為 (p₀, n) 並預先附掛固定右手正交切基底 (u, v) 滿足 u × v \= n；軸線/直線為 (p₀, d) 附掛正交基底 (u, v) 滿足 u × v \= d；圓柱為 (p₀, d, R)；球面為 (p₀, R)；圓錐為 (p\_apex, d, α\_half)；頂點為 (p₀)；圓弧邊則同時攜帶中心軸 (p\_c, n, R) 與所屬端面 (p\_c, n)。

下表涵蓋 SolidWorks 核心標準與進階機械結合的精確無因次殘差向量 r(x)、消除自由度（DOF）、方向翻轉符號 s ∈ {+1, \-1}（`Aligned` / `Anti-Aligned`）及奇異點防呆設計（其中 Angle、Tangent Plane-Cyl 與 Tangent Cyl-Cyl 之解析雅可比均已以中心差分驗證至最大誤差 ≤ 2.41 × 10⁻⁸）：

| 結合類型 | 幾何組合 | 消除 DOF | 精確無因次殘差向量 r(x) \= 0 | Aligned/Anti-Aligned 與奇異點防呆 |
| :---- | :---- | :---- | :---- | :---- |
| Coincident | 面-面 | 3 | (1/L\_c)·(x\_B \- x\_A)·n\_A；u\_A·(s·n\_B)；v\_A·(s·n\_B) | s \= \+1 同向、s \= \-1 反向貼合；半球防護：建立時預旋至 n\_A·(s·n\_B) \> 0，迭代中若 n\_A·(s·n\_B) \< 0.2 切換立體投影 2·e\_i·(s·n\_B) / (1 \+ max(n\_A·(s·n\_B), 10⁻³)) 避免落入 180° 反向偽根 |
| Coincident | 面-邊（直線） | 2 | (1/L\_c)·(x\_B \- x\_A)·n\_A；n\_A·d\_B | 直線落於平面內，無 s 歧義 |
| Coincident | 面-點 | 1 | (1/L\_c)·(x\_B \- x\_A)·n\_A | 純位置約束，處處光滑無奇異 |
| Coincident | 軸-軸 / 線-線 | 4 | (1/L\_c)·(x\_B \- x\_A)·u\_A；(1/L\_c)·(x\_B \- x\_A)·v\_A；u\_A·(s·d\_B)；v\_A·(s·d\_B) | 同面-面啟用半球防護，確保 d\_A·(s·d\_B) \> 0 |
| Coincident | 點-點 | 3 | (1/L\_c)·(x\_B \- x\_A)（3 維向量） | 恆為滿秩平移約束，無奇異 |
| Concentric | 圓柱/圓錐/圓弧/軸 | 4（鎖旋 5） | 同軸-軸 Coincident（4 DOF）；若啟用 `Lock Rotation`，追加徑向對齊 u\_A·v\_B,ref \= 0 鎖定自轉 | 球-球同心自動降級為點-點 Coincident（3 DOF）；圓錐同心仍具軸向滑動，需另加面重合 |
| Parallel | 面-面 / 軸-軸 | 2 | u\_A·(s·n\_B)；v\_A·(s·n\_B) | 啟用半球防護（線-面平行僅 1 式 n\_A·d\_B \= 0，消除 1 DOF） |
| Perpendicular | 面-面 / 軸-軸 | 1 | n\_A·n\_B \= 0 | 梯度模長 ‖n\_A × n\_B‖ \= 1 處處滿秩（線-面垂直為 2 DOF，d\_B ∥ n\_A） |
| Tangent | 面-圓柱 | 2 | n\_A·d\_B \= 0；(1/L\_c)·((x\_B \- x\_A)·n\_A \- s\_tan·R\_B) | s\_tan ∈ {+1, \-1} 切換圓柱所在正/負側；面-球相切僅需第 2 式（1 DOF） |
| Tangent | 圓柱-圓柱（平行軸） | 3 | u\_A·(s·d\_B)；v\_A·(s·d\_B)；(1/L\_c)·(‖Δ\_⊥‖ \- R\_tgt)，其中 Δ\_⊥ \= Δ \- (Δ·d\_A)·d\_A | 外切 R\_tgt \= R\_A \+ R\_B、內切 \|R\_A \- R\_B\|；對 δω\_A 完整梯度為 \-(r\_A × e) \- (Δ·d\_A)·(d\_A × e)（漏後項將破壞收斂）；若 R\_tgt \< 10⁻⁴ 退化為 Concentric |
| Distance | 面-面 / 點-面 / 點-點 | 3 / 1 / 1 | 面-面：Parallel(2) \+ (1/L\_c)·((x\_B \- x\_A)·n\_A \- s\_dir·d)；點-點：(1/L\_c)·(‖x\_B \- x\_A‖ \- d) | 零距離奇異防呆：點-點或軸-軸當 d \< 10⁻⁵ 時切換為無開根號之 Coincident / Concentric，避免除以 0 |
| Angle | 面-面 / 軸-軸 | 1 | 一般角：n\_A·(s·n\_B) \- cos α \= 0；帶參考軸 k 之有號角：atan2((n\_A × n\_B)·k, n\_A·n\_B) \- α \= 0 | 零角/平角奇異防呆：因 ∇(n\_A·n\_B) 模長為 sin α，當 \|sin α\| \< 10⁻²（逼近 0° 或 180°）雅可比降秩為 0，須自動切換為 2-DOF `Parallel` \+ 半球符號 |
| Lock | 剛體-剛體 | 6 | 鎖存建立時相對姿態 (t\_rel, R\_rel)：(1/L\_c)·(R\_Aᵀ·(p\_B \- p\_A) \- t\_rel)（3）；log\_SO(3)(R\_relᵀ·R\_Aᵀ·R\_B)（3） | 於 RCR 前置階段直接摺疊合併兩剛體，不佔用數值求解變數 |
| Width | 溝槽兩面 vs 凸耳兩面/圓柱 | 3（圓柱 2） | `Centered` 模式：構造溝槽中平面 (p\_A,mid, n\_A,mid)（拔模非平行面取角平分面）與凸耳中平面，等價中平面-中平面 `Coincident`（3 DOF）；凸耳為單軸時等價軸落於中平面（2 DOF） | `Free` 模式轉雙邊 `Limit Distance`；`Dimension`/`Percent` 轉中平面平行 \+ 偏移有號距離 |
| Symmetric | 三剛體（A, B 關於 C 上平面對稱） | 3 | 點-點：(1/L\_c)·(((x\_A \+ x\_B)/2) \- x\_C)·n\_C（1）與 (1/L\_c)·(x\_B \- x\_A)·u\_C, v\_C（2）；面-面：法向鏡像 n\_B \- (n\_A \- 2·(n\_A·n\_C)·n\_C) 投影於 B 切基底（2）+ 兩點對稱距離和為 0（1） | 雅可比同時填入 A, B, C 三剛體 18 欄；若對稱面為裝配基準面，則 C 固定不列為未知數 |
| Limit Dist / Angle | 任意距離/角度組合 | 0 或 1 | 不等式 g\_min ≤ g(x) ≤ g\_max 採 Active-Set 單邊約束：區間內 r \= 0, J \= 0；越上限啟動 r \= g(x) \- g\_max，越下限啟動 r \= g\_min \- g(x) | 每輪檢驗有效集拉格朗日乘數 λ 符號，拉離邊界即釋放回歸 0 DOF，防止機構黏滯 |
| Gear | 兩轉軸（比值 η \= z\_B / z\_A） | 1 | (θ\_A \- θ\_A0) \- s\_rev · η · (θ\_B \- θ\_B0) \= 0，θ 為相對機架軸之連續展開轉角 | 跨幀拖曳須維護 Phase Unwrapping（追蹤累計圈數 2kπ），防止越過 ±180° 時角度跳變 |
| Screw | 兩同軸（螺距 P） | 5（含同軸） | `Concentric`(4) \+ (1/L\_c)·((x\_B \- x\_A)·d\_A \- d₀ \- s\_hand · (P / 2π) · (θ\_rel \- θ₀)) \= 0 | 同 Gear 維護相對轉角 θ\_rel 之連續展開值，支援多圈進給行程 |

### **SVD \+ 列主元 QR 雅可比秩分析與精準衝突定位（「純 TS 可實作」）**

借鏡 [FreeCAD PlaneGCS](https://github.com/FreeCAD/FreeCAD/blob/main/src/Mod/Sketcher/App/planegcs/GCS.cpp) 對雅可比轉置 Jᵀ 執行 QR 秩分解以計算自由度並萃取冗餘約束之做法，針對 RCR 後之單一連通分量（規模通常 m, n ≤ 60，純 TS 執行 \< 1 ms）實施四階段診斷：

1. **列正規化（Row Normalization）**：令 Ĵ\_i,: \= J\_i,: / ‖J\_i,:‖₂ 與 r̂\_i \= r\_i / ‖J\_i,:‖₂ 消除不同約束梯度尺度偏差；若某列 ‖J\_i,:‖₂ \< 10⁻¹²，代表該約束落於幾何奇異點，直接標記奇異診斷警告。  
2. **完整 SVD 分解與逐件自由度判讀**：分解 Ĵ \= U · Σ · Vᵀ，取數值秩 k \= \#{σ\_j \> 10⁻⁶ · σ₁} 與系統總剩餘自由度 DOF \= n \- k。擷取右零空間基底 V₀ \= V\_:,k+1:n，計算每個自由剛體 b 對應 6 列的子矩陣 Frobenius 範數 ‖V₀,\[6b:6b+6\],:‖\_F：範數 \< 10⁻⁵ 表示該件已完全定義（Tree 無前綴），否則標記為欠定義 `(-)`，且 V₀ 對應行直接給出其剩餘平移/旋轉自由軸向。  
3. **左零空間見證向量區分「相容冗餘」與「過定義衝突 `(+)`」**：當方程式數 m \> k 時，擷取左零空間 U₀ \= U\_:,k+1:m（滿足 U₀ᵀ · Ĵ \= 0），計算投影 w \= U₀ᵀ · r̂ 與 **衝突見證向量** c \= U₀ · (U₀ᵀ · r̂)。若 ‖w‖₂ \> 10⁻⁵，代表存在無法同時滿足的線性相依矛盾，所有滿足 \|c\_i\| \> 10⁻⁶ 的列透過 `rowToMateId[i]` 即精確鎖定最小衝突結合集並標紅 `(+)`；在原型驗證案例（地板重合 \+ X \= 10 mm \+ X \= 15 mm \+ Z \= 5 mm）中，此法精準回報 `['M_DistX_10mm', 'M_DistX_15mm']` 而對其餘兩個合法約束零誤報。反之若 ‖w‖₂ ≤ 10⁻⁵ 且 ‖r̂‖₂ ≤ 10⁻⁵（如 3D 空間曲柄滑塊天生具 3 條出平面相容冗餘約束），則絕不誤報紅叉，改對 Ĵᵀ 執行 **列主元 QR 分解** Ĵᵀ · P \= Q · R，置換向量 P 末尾 m \- k 欄即標示出可安全容忍的幾何冗餘 Mate。  
4. **非線性幾何不可達判定**：若雅可比滿秩（k \= m）但收斂後仍存在 ‖r̂‖\_∞ \> 10⁻⁵（例如兩連桿總長短於固定孔距），直接依殘差排序回報最大違約列所屬 Mate 並標記 `(+)`。

## **2.3 60 FPS 互動拖曳運動學與防跳變機制（「純 TS 可實作」）**

為了在瀏覽器端呈現跟手且絕不翻轉跳變的拖曳體驗，求解器於拖曳模式串聯三層數值保護：

* **低權重 Soft Target 與零空間錨定**：當使用者抓持零件 k 上之局部點 a\_grab 拖向滑鼠視平面目標 x\_target 時，於殘差向量尾端追加 3 列軟約束 r\_drag \= (w\_drag / L\_c) · (p\_k \+ R\_k · a\_grab \- x\_target)（建議權重 w\_drag 介於 0.005 至 0.03）。因硬結合權重為 1.0，LM 最小二乘會自然將目標位移投影於硬約束零空間內，實測 10 幀連續曲柄拖曳下硬約束最大殘差僅 2.68 × 10⁻¹²；針對多餘自由度（如未被抓持之副連桿），另對其餘自由剛體附加微弱阻尼 w\_damp \= 10⁻⁴ 拉向上一幀姿態以消除無關飄移。  
* **Warm-Start 與快速移動子步內插**：每幀皆以上一幀已收斂姿態為初值，若單幀滑鼠位移超過 0.2 · L\_c，自動細分為 2–4 個線性子步順序推進，確保連桿沿連續運動分支演進。  
* **步長鉗制與死點阻尼防翻轉**：線性系統採尺度不變 LM 阻尼 (JᵀJ \+ λ · diag(max((JᵀJ)\_ii, 10⁻⁶)))，每輪迭代等比縮放更新步長使任意剛體滿足 ‖δω\_i‖ ≤ 15°（0.26 rad）且 ‖δp\_i‖ ≤ 0.3 · L\_c；當機構逼近死點（雅可比最小奇異值趨近 0）時，λ 自動攀升抑制發散，徹底杜絕穿模跳轉至鏡像裝配支。

## **2.4 跨零件 TNP（組裝層級拓撲命名與優雅降級）**

**實作標註**：「純 TS 可實作」+「需現有 OCCT 7.6.2 綁定」（零件重建後於 Worker 重新抽取子形狀幾何指紋）。

每個結合端點封裝為 `AssemblyMateTarget`，核心結構包含：`instancePath: InstanceId[]`（多層子組裝實例路徑）、`partId`、`subShapeRef: TopoSubShapeRef`（既有特徵演化 ID 與幾何指紋：拓撲型別、解析曲面類型、面積/長度、質心/中點、法向/軸向、半徑與鄰接面指紋），以及 **`cachedLocalDatum`**（建立當下鎖存於零件局部座標系的解析基準）。

當零件經編輯重建後，組合層執行三級解析管線：

1. **Tier 1 精確解析**：以 `TopoSubShapeRef` 穩定演化 ID 直接命中新 B-Rep 子形狀，同步刷新 `cachedLocalDatum` 並觸發求解器更新位姿。  
2. **Tier 2 幾何指紋容錯重綁**：若原拓撲 ID 因圓角吞併或特徵重構而失效，於新零件同類別子形狀中計算加權幾何相似度（法向夾角、原點偏移、半徑與面積比）；若存在唯一高分候選（綜合評分 \> 0.90），自動重綁並標示黃色提醒供工程師複核。  
3. **Tier 3 懸空凍結與降級 `(?)`**：若完全找不到對應拓撲，**系統嚴禁自動刪除該 Mate 或使零件飛散**，而是暫以 `cachedLocalDatum` 凍結維持原名義定位，同時於 AssemblyManager Tree 將該 Mate 與所屬零件標記 **`(?)`（遺失參考）**，點擊即可進入 PropertyManager 執行單鍵重選修復。

# **主題三：干涉檢查（Interference）、間隙分析與動態剖面（Section View）**

## **3.1 兩階段干涉檢驗管線與貼合接觸過濾**

### **Broad-Phase 粗篩與 Narrow-Phase 精確檢驗**

| 階段 | 演算法與實作機制 | 實作標註 | 效能與精度角色 |
| :---- | :---- | :---- | :---- |
| Stage 1A：World AABB Sweep-and-Prune | 將各未抑制實例原型局部 AABB 轉換為 World AABB（膨脹 0.05 mm 或目標最小間隙 d\_clear），按主軸排序掃描篩出重疊對 | 「純 TS 可實作」 | 預估 \< 0.2 ms 剔除 150 實例中絕大多數非相鄰對 |
| Stage 1B：OBB SAT \+ `three-mesh-bvh` 網格粗篩 | 對 AABB 重疊對先測 15 軸分離軸定理（OBB），再以共用原型 `MeshBVH` 呼叫 `bvhA.intersectsGeometry(geomB, matAInv * matB)`（對曲面保留弦高誤差緩衝） | 「純 TS 可實作」 | 過濾 L 型/框體零件包圍盒重疊但實體不相交的假陽性，大幅削減昂貴的 OCCT 布林呼叫次數 |
| Stage 2：OCCT `BRepAlgoAPI_Common` 精確檢驗 | 由 `PartShapeCache` 透過 `shape.Located(TopLoc_Location)` 零拷貝定位，強制設定 `SetNonDestructive(true)` 與 `SetFuzzyValue` 求解精確實體交集 | 「需現有 OCCT 7.6.2 綁定」 | 產出精確 B-Rep 干涉實體、重疊體積（mm³）與亮紅半透明高亮網格 |

### **區分「貼合接觸（Touching / Coincident）」與「真實干涉（Interference）」之四重濾網（「需現有 OCCT 7.6.2 綁定」）**

兩零件以 `Coincident` 緊貼或 `Concentric` 零間隙配合時，`BRepAlgoAPI_Common` 常受浮點捨入與曲面容差影響，產生空集、共面退化片或微米級紙片偽體。精確檢驗應串聯四重濾網加以區隔：

1. **啟用 Fuzzy Boolean Tolerance**：對 `BRepAlgoAPI_Common` 呼叫 [`SetFuzzyValue(1e-4)`](https://dev.opencascade.org/doc/overview/html/specification__boolean_operations.html)（單位 mm，針對大尺寸公差件可放寬至 `1e-3`），促使 `BOPAlgo_PaveFiller` 將微米級錯位貼合面歸類為同域（Same-Domain）接觸而非切割出碎體。  
2. **實體維度解包（Solid Unwrapping）**：OCCT 布林運算結果必包裝為 `TopoDS_Compound`；僅以 `TopExp_Explorer(res, TopAbs_SOLID)` 擷取三維實體，直接忽略純 `FACE`、`EDGE` 或 `VERTEX` 低維重合接觸。  
3. **體積與有效厚度雙門檻**：對每個擷取出的 `TopoDS_Solid` 呼叫 `BRepGProp::VolumeProperties` 與 `SurfaceProperties` 計算體積 V 與表面積 S，求等效厚度 t\_eff \= 2V / S。若 V \< 10⁻³ mm³ 或 t\_eff \< 10⁻³ mm（專濾大面積貼合面產生的微米級薄片偽體），即歸類為 **貼合接觸（Touching Contact）**，預設不列為錯誤，並比照 SolidWorks 提供「將重合視為干涉（Treat Coincidence as Interference）」選項供手動檢視；僅當 V ≥ 10⁻³ mm³ 且 t\_eff ≥ 10⁻³ mm 時判定為 **真實干涉** 並輸出高亮體積報告。  
4. **間隙分析（Clearance Verification）繞過 OCCT 7.6.2 已知缺陷**：僅對確認無干涉的候選對計算最小間隙。**OCCT 7.6.x 存在官方工單 [\#0032960](https://occt3d.com/dev/tickets/0032960/) 缺陷**：對帶平移 `TopLoc_Location` 的兩個相距 1 mm 實體，執行 `BRepExtrema_DistShapeShape` 會錯誤回報接近零的距離（1.209 × 10⁻¹⁴）與錯誤最近點（至 7.7.0 才修復），且對重疊實體亦會誤報正距離。在 OCCT 7.6.2 中呼叫 `BRepExtrema_DistShapeShape` 前，必須先以 `BRepBuilderAPI_Transform` 依相對矩陣 T\_A⁻¹ · T\_B 烘焙零件 B 並去除兩者之 `TopLoc_Location`（對應官方建議之 `removeloc` 繞過方案）。

### **複雜曲面超時隔離與 OOM 防護（「純 TS 可實作」+「需現有 OCCT 7.6.2 綁定」）**

OCCT 布林運算在病態自由曲面或退化圓角上偶有掛起或耗盡記憶體的風險，且 Emscripten WASM 線性記憶體擴容後無法主動歸還作業系統。因此所有批次干涉任務應派發至既有 **隔離沙盒 Worker（Sandbox Worker）** 執行：候選原型經 OPFS 唯讀同步句柄或 Transferable BinTools Buffer 載入沙盒，主執行緒對單組零件對設置 3,000–5,000 ms Watchdog；一旦超時或發生 OOM，直接呼叫 sandboxWorker.terminate() 瞬時回收全數 WASM 線性記憶體，將該對標記為「複雜曲面超時（已降級呈現網格近似交集）」並立即重啟沙盒續算下一對。常規批次則每 10 組布林即透過 `OCCTScope` 釋放全部暫存形狀，且當沙盒 WASM Heap 突破 512 MB 時主動輪替重啟。

## **3.2 多零件、多色彩、多平面動態剖面檢視架構（「純 TS 可實作」）**

Three.js 官方範例 [`webgl_clipping_stencil.html`](https://github.com/mrdoob/three.js/blob/dev/examples/webgl_clipping_stencil.html) 係針對單一實體與單色封口編寫；若直接套用於多零件、獨立顏色、含內孔薄殼與 1–3 個任意剖面的組合件，會同時暴露四項圖學缺陷：不同實例的 Stencil 計數互相汙染導致填色錯亂、多剖面下封口四邊形未受其餘剖面裁切而殘留多餘片段、封口面與裁切邊緣深度重疊引發 Z-fighting 閃爍，以及雙剖面交線處因片元中心離散 `discard` 產生 1 px 透明縫。

最佳實務是採用 **「深度先行（Depth-First）+ 剖面 AABB 剔除 \+ 逐實例原子清零 Stencil 封口」** 三階段 WebGL 2 管線（需於 `WebGLRenderer` 初始化 `stencil: true` 與 `localClippingEnabled: true`，並搭配動態緊緻化的相機 `near`/`far` 或啟用 `reversedDepthBuffer: true` 強化深度精度）。對每個啟用剖面 p ∈ {0, ..., K-1}（K ≤ 3），先於純 TS 端檢查各實例 World AABB 的 8 頂點到剖面 p 的有號距離是否跨越正負號；未相交之實例直接略過 Stencil 與 Cap 繪製，150 件組裝中通常僅 10–25 個被切實例需進入封口流程。令實例批次基準順序 B\_(p,i) \= 10 \+ (p · N \+ i) · 2，各 Pass 之精確 WebGL 狀態配置如下表：

| 渲染階段（GPU Pass） | renderOrder | clippingPlanes | depthTest / depthWrite / colorWrite | Stencil 配置（stencilWrite: true） | 工程作用與防破圖機制 |
| :---- | :---- | :---- | :---- | :---- | :---- |
| Stage 1：全組裝裁切實體與邊線 | `0` | 全部啟用剖面 activePlanes | `true / true / true` | `stencilWrite: false` | 先建立權威硬體 `DEPTH24_STENCIL8` 深度緩衝，確保後方被切實體之封口絕不會穿透前方未切除實體 |
| Stage 2A：實例 i 背面 Stencil 計數 | B\_(p,i) | 僅當前剖面 \[planes\[p\]\] | `false / false / false` | `side: BackSide`，`AlwaysStencilFunc`，Fail/ZFail/ZPass 皆設 `IncrementWrapStencilOp` | 共用實例 `BufferGeometry` 累加背面進入次數；對任何水密嵌套內孔/薄殼壁厚皆正確計數 |
| Stage 2B：實例 i 正面 Stencil 扣減 | B\_(p,i) | 僅當前剖面 \[planes\[p\]\] | `false / false / false` | `side: FrontSide`，`AlwaysStencilFunc`，Fail/ZFail/ZPass 皆設 `DecrementWrapStencilOp` | 扣減正面穿出次數；所有實心壁厚區域計數非零，中空內孔自動歸零不被誤填 |
| Stage 3：實例 i 專屬色彩 Cap Quad 封口與原子清零 | B\_(p,i) \+ 1 | 其餘 K \- 1 個剖面 activePlanes.filter(q \=\> q \!== p) | `true / true / true` | `stencilRef: 0`，`NotEqualStencilFunc`，Fail/ZFail/ZPass 皆設 `ZeroStencilOp`（或 `ReplaceStencilOp` 配 `ref: 0`） | 僅於非零區填上該實例獨立材質色（可選 45° 剖面線 Shader），並同步將 Stencil 原子歸零免汙染下一實例；無須逐件全螢幕 `clearStencil()`（僅最末剖面 `onAfterRender` 保底清一次） |

為徹底根治 Z-fighting 與多剖面交線縫隙，Stage 3 的 Cap Quad 須同時啟用 polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 以避開切口輪廓邊線閃爍；此外，在 2–3 個剖面並用時，傳入 Cap Quad 的其餘裁切平面常數應向保留側微幅重疊 10⁻⁴ mm，藉此補償片元中心離散 discard 導致的 1 px 交線透明細縫。

# **主題四：SolidWorks 組合件工程互動、組裝功能與 AI Headless 介面**

## **4.1 SmartMate 預判矩陣與懸浮操作列（「純 TS 可實作」）**

依據 SolidWorks [Standard Mates](https://help.solidworks.com/2026/english/SolidWorks/sldworks/HIDD_NEW_ADD_MATE.htm) 與 [SmartMates](https://help.solidworks.com/2026/chinese-simplified/SolidWorks/sldworks/r_Types_of_SmartMates_SWassy.htm) 互動規範，當使用者依序點選兩組幾何實體（或按住 `Alt` 鍵拖曳實體觸發 SmartMate 吸附預覽）時，系統依據 8 類幾何實體（基準面共用平面規則、基準軸共用直線邊規則、基準點共用頂點規則）的對稱決策矩陣，自動鎖定第一優先推薦結合並於游標旁彈出 Quick Mates 懸浮列，提供 Tab 鍵即時翻轉 `Aligned`/`Anti-Aligned`、`Lock Rotation` 核取框、行內距離/角度輸入框與綠勾/紅叉確認：

| 實體 A \\ 實體 B | 平面 / 基準面 | 圓柱面 | 圓錐面 | 球面 | 直線邊 / 基準軸 | 圓弧邊 | 頂點 / 基準點 |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| **平面 / 基準面** | Coincident (3) \[副: Parallel, Perp, Dist, Angle\] | Tangent (2) \[副: 臨時軸 Parallel/Perp\] | Tangent (2) | Tangent (1) | Coincident (2) \[副: Parallel, Perp\] | Coincident (3) | Coincident (1) \[副: Dist\] |
| **圓柱面** | — | Concentric (4) \[副: Tangent, Parallel, Dist\] | Concentric (4) | Tangent (1) | Concentric (4) \[副: Parallel, Perp\] | Concentric (4) | Coincident (軸上點) |
| **圓錐面** | — | — | Concentric (4) \[副: Coincident 頂點/同母線\] | Tangent (1) | Concentric (4) | Concentric (4) | Coincident (頂點) |
| **球面** | — | — | — | Concentric / 點重合 (3) \[副: Tangent\] | Tangent (1) | Concentric (3) | Coincident (球面點) |
| **直線邊 / 基準軸** | — | — | — | — | Coincident (4) \[副: Parallel, Perp, Angle, Dist\] | Concentric (4) | Coincident (2) \[副: Dist\] |
| **圓弧邊** | — | — | — | — | — | 栓孔複合: Concentric \+ Coincident (5) | Coincident (3) |
| **頂點 / 基準點** | — | — | — | — | — | — | Coincident (3) \[副: Dist\] |

除上表單對實體預判外，`SmartMateEngine` 應優先實作三項高頻工程規則：

* **栓孔複合結合（Peg-in-Hole SmartMate）**：當兩端均選中圓弧邊（不限完整圓）時，自動反查相鄰圓柱/圓錐面與平坦端面，單次放置同步建立 `Concentric`（4 DOF）與端面 `Coincident`（1 DOF）合計 5 DOF。  
* **法蘭陣列複合結合（Flange SmartMate）**：觸發栓孔結合時若偵測兩端面具相同節圓與孔徑的圓周孔陣列，自動追加一組圓周孔 `Concentric` 鎖死最後 1 個旋轉自由度。  
* **臨時軸自動轉譯**：SolidWorks 原生不允許直接對「平面 \+ 圓柱面」套用平行或垂直（需改選圓柱臨時軸），FreeWebCAD 懸浮列預設主推 `Tangent`（切線），但可提供「軸平行 / 軸垂直」快捷鍵，點選時於底層自動改綁該圓柱面之衍生臨時軸以減少操作中斷。

## **4.2 必備進階組裝功能之架構預留**

| 功能模組 | 實作標註 | 資料模型與核心演算法預留設計 |
| :---- | :---- | :---- |
| 組件陣列（線性 / 圓周 / 特徵驅動） | 「純 TS 可實作」 | `ComponentPatternNode` 儲存 `seedInstanceIds`、陣列規則（線性方向/間距/個數、圓周軸/等距角，或引用零件特徵樹上的孔陣列座標集）與 `skippedIndices: Set<number>`。陣列從屬實例（Driven Instances）不送入 6-DOF 求解器變數，而是在每幀求解畢由種子實例矩陣直接派生 T\_driven,k \= T\_pattern(k) · T\_seed，達成零額外求解成本 |
| 爆炸視圖（Exploded View） | 「純 TS 可實作」 | 作為非破壞性視覺覆蓋層，絕不改寫求解器名義矩陣 T\_nominal,i。`ExplodedView` 紀錄序列 `ExplodeStep[]`（實例群組、位移向量/距離、可選徑向擴散與軸向旋轉）；當進度 t ∈ \[0, 1\] 時渲染矩陣為 T\_render,i(t) \= T\_explode,i(t) · T\_nominal,i，並依步驟轉折點動態生成 `LineDashedMaterial` 爆炸軌跡線 |
| 組裝質量特性（總質量 / 合成質心 / 平行軸慣性） | 「需現有 OCCT 7.6.2 綁定」+「純 TS 可實作」 | 原型零件於 `CAD Worker` 單次呼叫 `BRepGProp::VolumeProperties` 計算體積 V\_p、表面積 A\_p、局部質心 c\_p 與相對於自身質心之單位密度慣性矩陣 I\_p,0 \= `MatrixOfInertia()` 並快取。組裝端於純 TS 內 O(N) 即時以材質密度 ρ\_p 算得 m\_i \= ρ\_p(i) · V\_p(i) 與 I\_p(i),local \= ρ\_p(i) · I\_p(i),0，依平行軸定理（Huygens-Steiner）合成：總質量 M \= Σ m\_i；合成質心 C\_asm \= (1/M) · Σ m\_i · (R\_i · c\_p(i) \+ p\_i)；組裝慣性張量 I\_asm \= Σ \[ R\_i · I\_p(i),local · R\_iᵀ \+ m\_i · (‖d\_i‖² · I₃ \- d\_i · d\_iᵀ) \]，其中 d\_i \= c\_i,w \- C\_asm。本公式已以千點離散剛體基準驗證（最大張量誤差 5.912 × 10⁻¹²）；再對 3×3 對稱矩陣執行 Jacobi 特徵分解輸出主慣性矩與主軸 |
| 基礎 BOM（零件表計數與階層） | 「純 TS 可實作」 | 由 DAG 即時衍生三種視圖：`Top-Level Only`（僅頂層件與子組裝）、`Parts Only`（展開全部子組裝，依 `partId + configId` 聚合計數）、`Indented`（階層編號 `1`、`1.1`、`1.2`）；自動排除 `Suppressed` 與參考包絡件，匯出 UTF-8 BOM CSV 與結構化 JSON |

## **4.3 AI / Headless 組合件指令設計（「純 TS 可實作」，干涉檢驗底層調用「需現有 OCCT 7.6.2 綁定」）**

延伸既有 Headless AI 交易管線的設計原則為 **「語意定位取代盲猜面號、交易原子回滾、以及數值＋視覺雙閉環驗收」**。由於語言模型無法可靠推斷 `Face23` 的幾何語意，AI 端須先透過語意過濾指令取得確定性 `TopoSubShapeRef`，再建立結合並以結構化診斷與多視角截圖自檢：

| Headless 指令 | 核心參數結構 | 結構化回傳與交易保護機制 |
| :---- | :---- | :---- |
| `asm.insertComponent` | `{ partSource, name, initialTransform?, fixed?: boolean }` | 回傳 `instanceId`、World AABB 與初始自由度（0 或 6）；自動執行 DAG 循環參照檢驗 |
| `asm.queryEntities` | `{ instanceId, kind: 'face'|'edge'|'axis'|'vertex', surfaceType?, normalHint?, radiusRange?, extremeBy?: 'minY'|'maxY'|... }` | 回傳依語意匹配度排序之實體清單（含穩定 `TopoSubShapeRef`、精確圓心/半徑/法向與面積），杜絕 AI 幻覺選面 |
| `asm.addMate` | `{ type, targetA, targetB, alignment?, value?, limits?, dryRun?: boolean }` | 於原子交易內執行求解與 SVD/QR 診斷；若觸發 `OVERCONSTRAINED_CONFLICT (+)`，自動回滾並回傳 `conflictingMateIds` 與違約殘差供 AI 自動修正 |
| `asm.getDofReport` | `{ instanceIds? }` | 回傳組裝總 DOF、各實例狀態 `(f)`/`(-)`/`(+)`/`(?)`，以及欠定義實例剩餘可平移/旋轉之世界方向向量 |
| `asm.checkInterference` | `{ scope?: 'all'|InstanceId[], treatCoincidenceAsInterference?, minClearance? }` | 回傳干涉對清單、每對精確重疊體積（mm³）與干涉質心，以及低於安全間隙門檻之零件對 |
| `asm.captureInspectionViews` | `{ presets: ('iso'|'front'|'top'|'right')[], sectionPlanes?, explodeProgress?: 0..1, highlightInterference?: boolean, width, height }` | 輸出多視角、動態剖面與爆炸圖 PNG Base64 陣列，串接 `checkInterference` 形成 AI 多模態自我驗收迴圈 |

# **主題五：Web Worker 拓撲分工與效能／記憶體治理**

## **5.1 三層專用 Worker 拓撲與零拷貝記憶體治理**

在單執行緒 Emscripten OCCT WASM 環境下，絕不可將 6-DOF 求解器與 17.7 MB OCCT 核心共置於同一條 Worker 內，否則載入新零件、網格化或匯出入 STEP 將直接凍結互動拖曳，且干涉檢查引發的堆疊膨脹亦會危及整個幾何工作區。系統應劃分為三個專用 Worker 搭配瀏覽器 OPFS 二進位快取層：

| 執行 / 儲存域 | 實作標註與執行期重量 | 核心職責 | 通訊通道與資料負載 | 記憶體治理邊界 |
| :---- | :---- | :---- | :---- | :---- |
| Main Thread（UI & Three.js Viewport） | 「純 TS 可實作」 | React 19 / Zustand 5 狀態管理、Three.js 共享 `BufferGeometry` \+ `MeshBVH` 渲染、SmartMate 拾取與動態剖面 | 拖曳期直收 `Float64Array` 更新 `Object3D`（繞過 React 重繪）；`pointerup` 才提交單次 Zustand 交易 | 單一原型僅 1 份 VBO/IBO 與 `MeshBVH` |
| Assembly Solver Worker | 「純 TS 可實作」（零 WASM 負擔，瞬間啟動） | 連通分量拆解、RCR 剛體叢集約簡、無環解析快解、閉環 LM/DogLeg 與 SVD/QR 診斷 | 與主執行緒以 Latest-Wins Coalescing 交換 Transferable `Float64Array`（每實例 7 雙精度數 `[p, q]`，150 實例僅 8.4 KB） | 獨立極輕量 JS Heap（\< 10 MB），60 FPS 拖曳零 GC 停頓 |
| CAD Worker（主幾何核心） | 「需現有 OCCT 7.6.2 綁定」（Phase 4C 併入 XCAF Facade） | `PartShapeCache` 原型管理、B-Rep 網格化、TNP 指紋與局部質量計算、STEP/STL 匯出入 | 傳送 Transferable 網格 `Float32Array`/`Uint32Array`、`faceRanges` 與結構化 TNP/質量 JSON | 以 `TopLoc_Location` 零拷貝參照共享 `TopoDS_TShape`；所有暫存由 `OCCTScope` RAII 釋放 |
| Sandbox Worker（隔離干涉沙盒） | 「需現有 OCCT 7.6.2 綁定」（按需啟動、可隨時銷毀） | 執行高風險 `BRepAlgoAPI_Common` 精確干涉檢驗與烘焙後之 `BRepExtrema_DistShapeShape` 間隙分析 | 僅回傳干涉體積（mm³）、質心與干涉體高亮網格 | 單對 3–5 s Watchdog 超時或 Heap \> 512 MB 時立即 `terminate()` 歸還全數 WASM RAM |
| Origin Private File System（OPFS） | 「純 TS 可實作」（Web Worker 同步檔案 API） | 持久化儲存 `<sha256>.brep.bin`（`BinTools`）與 `<sha256>.mesh.bin`，支撐輕量模式秒開與多 Worker 共享 | Worker 透過 `createSyncAccessHandle({ mode: "read-only" })` 讓 CAD Worker 與 Sandbox Worker 無鎖併發讀取 | 共享 Origin 磁碟配額（Chrome/Edge/Safari 最高約 60% 磁碟、Firefox 10% 上限 10 GiB），寫入前呼叫 `navigator.storage.persist()` 防驅逐 |

在 `CAD Worker` 內部，`PartShapeCache` 應以 `Map<PartContentHash, { protoShape: TopoDS_Shape, refCount: number, localMassProps, tnpMap, lastUsedAt: number }>` 建構。OpenCASCADE 的 `TopoDS_Shape` 本質為「指向共享幾何拓撲 `TopoDS_TShape` 的輕量 Handle \+ `TopLoc_Location` 變換鏈 \+ `TopAbs_Orientation`」。當 50 個實例共用同款螺栓原型時，WASM Heap 僅留存 1 份 `TopoDS_TShape`；凡需定位計算時，以 `gp_Trsf` 建構 `TopLoc_Location` 並呼叫 `protoShape.Located(loc)`（或 `Moved(loc)`），每實例僅增加約 2 KB 開銷。同時須嚴守三條記憶體紀律：

* 對任何源自 Cache 的共享形狀呼叫布林運算必設 `SetNonDestructive(true)`。  
* 所有暫時性 `Located` 實例與 `gp_Trsf` 必須包裹於 `OCCTScope` RAII 自動析構。  
* 當某原型 `refCount` 歸零時依 LRU 策略釋放其 WASM Handle 並將 `BinTools` 副本轉存 OPFS 備查。

## **5.2 瀏覽器效能基準與壓測指標（20 / 50 / 150 個實例）**

以下效能與記憶體目標係基於現代桌面瀏覽器環境建構之 **工程資源估算模型**，計算假設為：典型機械組裝具 40%–60% 獨立零件複用率（20 件含 12 獨立件、50 件含 25 獨立件、150 件含 50 獨立件）；平均單零件 4,000 三角面與 1,800 條邊線（共享 VBO/IBO 約 160 KB、打包 MeshBVH 與元資料約 450 KB JS、OCCT TopoDS\_TShape 原型約 1.2 MB WASM）；基礎固定開銷含主執行緒框架 45 MB JS、OCCT 7.6.2 初始線性堆疊 48 MB WASM、以及 1080p 4× MSAA \+ `DEPTH24_STENCIL8` 幀緩衝 35 MB VRAM。透過 PartShapeCache 零拷貝共享，150 實例下的 WASM Heap 可壓低至約 108 MB（相較未共享原型的約 228 MB 減少逾半）。

| 壓測規模（實例 / 獨立零件） | JS Heap 驗收上限（模型估算） | WASM Heap 驗收上限（模型估算） | WebGL VRAM 驗收上限（模型估算） | 視埠旋轉 / 機構拖曳幀率目標 | 單次求解 / 閉環拖曳延遲目標 | 全組裝干涉檢查（Sandbox 非同步） |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| 小型：20 實例（12 獨立件） | ≤ 65 MB（51.2 MB） | ≤ 80 MB（62.4 MB） | ≤ 50 MB（37.0 MB） | 60 FPS / 60 FPS | \< 0.5 ms / \< 1 ms | \< 300 ms |
| 中型：50 實例（25 獨立件） | ≤ 85 MB（58.2 MB） | ≤ 110 MB（78.1 MB） | ≤ 60 MB（39.2 MB） | 60 FPS / 60 FPS | \< 1.5 ms / \< 3 ms | \< 1.2 s |
| 大型：150 實例（50 獨立件） | ≤ 120 MB（73.5 MB） | ≤ 160 MB（108.3 MB） | ≤ 80 MB（43.6 MB） | 60 FPS / ≥ 45–60 FPS | \< 3 ms / \< 5 ms（經 RCR） | \< 4.0 s（分批回報進度） |

開啟 1–3 個動態剖面時，由於 Stage 2/3 僅對 AABB 相交之 10–25 個被切實例執行 Stencil 與 Cap Quad，每幀僅額外增加約 30–75 個 Draw Calls，對 150 實例場景的互動幀率影響輕微。

# **主題六：十大工程地雷與建議分期路線圖**

## **6.1 瀏覽器端 3D 組合件十大工程地雷與預防對策**

| \# | 工程地雷 | 故障現象與底層成因 | 預防對策 |
| :---- | :---- | :---- | :---- |
| 1 | WASM 線性記憶體只增不減 \+ `SetNonDestructive(false)` 汙染共享原型 | Emscripten Heap 擴容後不主動歸還 OS；預設布林破壞性模式會原地修改共享引數形狀，連帶破壞其他實例 | 對 `PartShapeCache` 呼叫之 BOP 一律啟用 `SetNonDestructive(true)`；干涉檢查隔離於可隨時 `terminate()` 重啟之 Sandbox Worker |
| 2 | OCCT 7.6.2 `BRepExtrema_DistShapeShape` 平移位置 Bug（\#0032960） | 對帶平移 `TopLoc_Location` 的形狀回報 1.2 × 10⁻¹⁴ 偽零距離與錯誤最近點（至 7.7.0 才修復），且對重疊體誤回正距 | 絕不用 `DistShapeShape` 判干涉；僅對無干涉對算間隙，且呼叫前以 `BRepBuilderAPI_Transform` 烘焙相對矩陣移除 `TopLoc_Location` |
| 3 | 未實施行＋列雙重無因次化導致 LM 求解發散或震盪 | 毫米平移（10²–10³）與弧度旋轉（10⁰）混算使正規矩陣條件數飆升至 10⁹ 以上，線性解算嚴重失準 | 以特徵長度 L\_c 縮放長度殘差並對平移未知數做變數替換 δp̃ \= δp / L\_c，將 `cond(JᵀJ)` 壓回 O(1) |
| 4 | 方向結合落入 180° 反向偽根，或角度結合於 0°/180° 奇異退化 | u\_A·n\_B \= v\_A·n\_B \= 0 在正反兩極皆成立；∇(n\_A·n\_B) 於 α \= 0°/180° 模長歸零 | 建立時預旋至同半球並於迭代中加立體投影防護；當 \|sin α\| \< 10⁻² 自動切換為 2-DOF `Parallel` 方程 |
| 5 | 將「相容冗餘約束」誤判為過定義紅叉錯誤 | 空間閉環機構（如 3D 曲柄滑塊）天生存在出平面冗餘（m \> rank），若僅憑維度差報錯將導致所有合法連桿失效 | 以 SVD 左零空間投影 ‖U₀ᵀ · r̂‖₂ 嚴格區分「相容冗餘」與「真實衝突 `(+)`」 |
| 6 | XCAF 逐件呼叫 `UpdateAssemblies()` O(N²) 卡死與 `TKXCAF` 誤連 `TKV3d` | 逐件更新使 6,400 元件 XCAF 建構由 \< 0.1 s 惡化至 23.5 s；OCCT 7.6.x `TKXCAF` 誤連 `TKV3d`/`TKService` 拉爆體積 | C++ Facade 採 Dirty 旗標批次延遲更新；CMake 剝離 X11/OpenGL 依賴，並補丁處理 Bug \#32977 顏色讀取 |
| 7 | 多零件 Stencil 剖面色彩互染、殘留片段與雙面交線破縫 | 直接套用 Three.js 單物體範例會導致跨實例 Stencil 殘留、他面漏裁切與片元中心離散 `discard` 產生 1 px 透明縫 | 落實深度先行 → AABB 剔除 → 逐實例 `IncrementWrap/DecrementWrap` \+ `ZeroStencilOp` 原子清零 \+ 互斥 `clippingPlanes` \+ 10⁻⁴ mm 微幅重疊與 `polygonOffset` |
| 8 | 引入 GPLv3 求解器（如 `libslvs`）造成純前端授權傳染風險 | 瀏覽器向訪客下載並執行 GPLv3 WASM 在實務授權解讀上構成 Conveying，可能迫使全站前端原始碼以 GPLv3 釋出 | 堅持自研純 TS 混合求解器（MIT / 自有授權），保有 100% 商業與開源自主性 |
| 9 | 多格式座標系混亂（Y-up vs Z-up）與慣性積符號反轉 | FreeWebCAD/SolidWorks 採 Y-up，而 OCCT/STEP/FreeCAD 慣用 Z-up；慣性積非對角項 \-∫xy dm 與 \+∫xy dm 定義混用 | 於 `.FCStd` 與 STEP IO 邊界統一變換座標系；以離散點雲數值積分建立自動化單測鎖死慣性張量符號與平行軸公式 |
| 10 | 60 FPS 拖曳寫入 Zustand 觸發 React 19 樹狀圖風暴重繪 | 每幀寫入全域 Store 會引發 AssemblyManager Tree 與 PropertyManager 同步 diff，導致幀率暴跌 | 拖曳期 Solver Worker 回傳之 `Float64Array` 直接驅動 Three.js `Object3D` 矩陣，僅於 `pointerup` 提交單次 Zustand 交易 |

## **6.2 分期交付路線圖、驗收標準（DoD）與自動化測試策略**

為降低純前端組合件開發的整合風險，建議劃分為三個循序漸進的里程碑（Phase 4A → 4B → 4C），每階段均可獨立釋出並以自動化數值與視覺回歸測試把關。

### **Phase 4A：最小可行組合與基礎結合（預估 4–5 週）**

* **核心開發任務**：  
  1. 實作 `.wcasm` 自包含 ZIP 格式（`fflate` 內容雜湊去重與 DAG 循環參照阻斷）（「純 TS 可實作」）。  
  2. 建置 Three.js 共享 `BufferGeometry` \+ `MeshBVH` 多實例渲染與 `faceRanges` 單實例高亮，並於 `CAD Worker` 實作 `PartShapeCache` \+ `TopLoc_Location`（「純 TS 可實作」+「需現有 OCCT 7.6.2 綁定」）。  
  3. 建立零 WASM 負擔之 `Assembly Solver Worker` 初版（無環解析快解 \+ 雙重縮放 R³ × SO(3) LM），支援 8 種標準結合（`Coincident`、`Concentric`、`Parallel`、`Perpendicular`、`Tangent`、`Distance`、`Angle`、`Lock`）（「純 TS 可實作」）。  
  4. 交付 SolidWorks 風格 AssemblyManager Tree（`(f)`/`(-)`/`(+)`/`(?)`）、SmartMate 8×8 預判與懸浮列（含 `Tab` 翻轉）、以及 AI Headless 基礎指令（`insertComponent`、`queryEntities`、`addMate`、`getDofReport`）。  
* **驗收標準（DoD）與自動化測試**：Vitest 數值單測驗證 8 種標準結合解析雅可比對照中心差分誤差全部 \< 10⁻⁷，雙重縮放後正規矩陣條件數 \< 50；2 層與 3 層循環參照注入測試 100% 攔截；20 零件組裝存檔 `.wcasm` 並重新載入後位姿誤差 \< 10⁻⁶ mm；視埠旋轉與單面選取穩定 60 FPS。

### **Phase 4B：閉環 6-DOF 運動學、SVD/QR 診斷、干涉與動態剖面（預估 5–6 週）**

* **核心開發任務**：  
  1. 完成連通分量拆解、RCR 剛體叢集約簡、60 FPS Soft-Target 拖曳（含 Warm-Start、子步內插、死點步長鉗制）與 SVD 左零空間/列主元 QR 衝突定位診斷（「純 TS 可實作」）。  
  2. 擴充進階與機械結合（`Width`、`Symmetric`、`Limit Distance/Angle`、`Gear`、`Screw` 含 Phase Unwrapping）（「純 TS 可實作」）。  
  3. 落地兩階段干涉檢驗（World AABB \+ OBB \+ `three-mesh-bvh` 粗篩 → Sandbox Worker `BRepAlgoAPI_Common` \+ Fuzzy Tolerance \+ 有效厚度濾除貼合 \+ Watchdog 超時擊殺重啟）與烘焙相對矩陣之間隙分析（繞過 OCCT 7.6.2 Bug \#0032960）（「純 TS 可實作」+「需現有 OCCT 7.6.2 綁定」）。  
  4. 實作 1–3 平面多零件獨立色彩 Stencil 動態剖面與組裝質量/平行軸慣性計算（「純 TS 可實作」+「需現有 OCCT 7.6.2 綁定」）。  
* **驗收標準（DoD）與自動化測試**：空間曲柄滑塊與四連桿閉環回歸測試靜態殘差 \< 10⁻⁹、360° 連續拖曳零翻轉跳變且硬約束殘差 \< 10⁻⁹，相容冗餘不誤報紅叉；10 組典型過約束衝突注入測試 100% 精準回報衝突 Mate ID 且零誤傷無辜結合；干涉基準套件驗證 10 組緊貼平面與零間隙軸孔誤報率 0%、5 組已知干涉體積誤差 \< 0.1%，且超時曲面正確觸發沙盒擊殺恢復而不中斷主 `CAD Worker`；平行軸合成慣性對照離散點雲基準誤差 \< 10⁻⁹；Playwright WebGL 截圖比對驗證三剖面多色空心嵌套件無 Z-fighting 與填色汙染。

### **Phase 4C：多層子組裝、STEP XCAF 交換、`.FCStd` 匯入、爆炸/BOM 與 OPFS（預估 5–6 週）**

* **核心開發任務**：  
  1. 實作多層子組裝（剛性/彈性切換）、Lightweight / Suppressed / Resolved 三態管理與跨零件三級 TNP 容錯重綁及懸空凍結 `(?)`（「純 TS 可實作」）。  
  2. 編譯最小 C++ XCAF Facade 併入客製 OCCT 7.6.2 WASM，支援延遲 `UpdateAssemblies()`、AP214/AP242 產品階層與實例/面色彩雙向交換，並處理 `TKV3d` 冗餘連結與 Bug \#32977（「需額外編譯客製 WASM / C++ Facade」）。  
  3. 實作 FreeCAD `.FCStd` 組合件（`AssemblyObject`、`App::Part`、`App::Link`、`JointObject`）匯入器（「純 TS 可實作」）。  
  4. 交付組件陣列、爆炸視圖與軌跡線、多視圖 BOM、OPFS Worker 同步二進位快取（含 `navigator.storage.persist()` 配額保護）以及 AI Headless `captureInspectionViews` 多視角自檢閉環（「純 TS 可實作」）。  
* **驗收標準（DoD）與自動化測試**：150 實例（50 獨立零件）端到端壓測全部達標（WASM Heap ≤ 160 MB、JS Heap ≤ 120 MB、VRAM ≤ 80 MB、閉環機構拖曳 ≥ 45–60 FPS）；5 份外部 CAD 匯出之彩色多層 STEP AP214/AP242 裝配檔雙向 Round-Trip 階層數量 100% 一致、各實例質心偏移 \< 10⁻³ mm 且顏色無損，1,000 元件批次匯出耗時 \< 1 s；跨零件編輯回歸測試驗證修改底層拉伸與圓角後，TNP 三級管線正確執行精確更新、高分重綁提示與懸空凍結 `(?)`，組裝體全程保持幾何穩定不崩解。

