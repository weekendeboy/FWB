# Task 3.30：3D 視埠拾取、真實子圖元幾何指紋、背面遮擋測試與 TNP 信心門檻加固

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.29 (Gate 3.D) | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.30：3D 視埠拾取、真實子圖元幾何指紋、背面遮擋測試與 TNP 信心門檻加固（解決 P0-01/U-3D-01, P0-02/U-3D-02, P0-08, P1-07, P2-09/N-03, P3-06, N-02）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：Three.js 3D 視埠子圖元精確拾取、背面深度遮擋測試、前端真實子圖元幾何指紋計算、`TNPEngine` 信心門檻與拒絕機制、以及旋轉/陣列軸線視埠選取閉環。
   - **零 C++ 盲搜**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**；OCCT API 簽章以 `docs/ARCHITECTURE_MAPPING.md` 第 4 節為準。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、OCCTScope RAII 規範與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/types/tnp.ts`
   - `FreeWebCad/src/types/viewport.ts`
   - `FreeWebCad/src/viewport/SelectionRaycaster.ts`
   - `FreeWebCad/src/viewport/CADViewport.tsx`
   - `FreeWebCad/src/viewport/RenderPipeline.ts`
   - `FreeWebCad/src/workers/cad/TNPEngine.ts`
   - `FreeWebCad/src/workers/cad/operations/tesselate.ts`
   - `FreeWebCad/src/ui/LeftPanel/RevolvePropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/GroovePropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/Chamfer3DPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/ShellPropertyManager.tsx`

---

#### 【核心問題與技術目標】

1. **【P0-01 (U-3D-01) & P2-09 (N-03) 消除視埠假指紋硬編碼，修復 3D 圓弧邊無法圓角/倒角】**：
   - **現狀根因**：
     - `CADViewport.tsx:836-849` 建立 `TopoSubShapeRef` 時，將所有邊線硬編碼為 `curveType: 'LINE'`、`areaOrLength: 0`，所有表面硬編碼為 `surfaceType: 'PLANE'`、`areaOrLength: 0` 且將滑鼠點擊點 `hit.point` 當作 `centroid`。
     - `TNPEngine.ts:314` 快速路徑因 `areaOrLength === 0` 永遠不成立；進入完整搜尋時第 `361` 行觸發 `'LINE' !== 'CIRCLE'` 將圓弧/圓形邊全數過濾踢除！
   - **修補方案**：
     - 在 `SelectionRaycaster.ts`（或共用純函式 helper）實作 **`computeMeshSubShapeFingerprint(group: ModelMeshGroup, subType: 'FACE' | 'EDGE' | 'VERTEX', localIndex: number)`**：
       - **EDGE**：從 `group.edgeLines` 與 `edgeIdMap` 收集該 `localIndex` 全數線段，計算真實總長度 `areaOrLength`、長度加權質心 `centroid`；檢驗各線段方向是否共線（最大角度偏差 `< 1e-2`），若共線且線段數 `<= 2` 設 `curveType: 'LINE'` 並給起訖切向，否則設 `curveType: 'CIRCLE'`（或留 `undefined` 由 Worker 端 `TNPEngine` 判定確切幾何類型，絕不硬編碼為 `'LINE'`）。
       - **FACE**：從 `group.faceMesh` 與 `faceIdMap` 收集該 `localIndex` 全數三角形，計算總面積 `areaOrLength`、面積加權質心 `centroid` 與面積加權平均法向；檢查所有三角形法向點積是否全部 `> 0.999`，僅全部共面時才標註 `surfaceType: 'PLANE'`，否則留 `undefined`。
       - 同步更新 `CADViewport.tsx:760-772` 與 `836-849` 呼叫上述真實幾何指紋計算函式（並將邊線/表面中心正確反映於 `centroid`）。
     - 在 `TNPEngine.ts`：
       - 擴充 `computeSubShapeFingerprint` 完整識別 `GeomAbs_Circle` (`'CIRCLE'`)、`GeomAbs_Ellipse` (`'ELLIPSE'`)、`GeomAbs_Hyperbola` (`'HYPERBOLA'`)、`GeomAbs_Parabola` (`'PARABOLA'`)、`GeomAbs_BSplineCurve` (`'BSPLINE'`) 與 `GeomAbs_Line` (`'LINE'`)；對封閉圓弧邊（`p1` 與 `p2` 距離 `< 1e-6`）改取圓心軸向或參數中點切線作為 `normalOrDirection`。
       - 在 `resolveSubShapeRef`：若快速路徑發現 `targetFp.areaOrLength <= 0`（相容舊存檔簡化指紋）且 `localIndex` 在合法範圍內，直接取用 `fastFp` 回填；若在完整搜尋中且 `targetFp.curveType` 未定，不進行錯誤型別剔除。

2. **【N-02 TNP 信心門檻與拒絕機制（防禦靜默錯配）】**：
   - **現狀根因**：`TNPEngine.ts:411-423` 在候選迴圈中只要找到任意最小 `bestScore` 即無條件回傳並覆寫 `ref.localIndex` 與 `ref.fingerprint`，當來源拓撲已被刪除時會靜默錯配到錯誤的鄰邊/鄰面。
   - **修補方案**：
     - 定義校準常數 `MAX_TNP_MATCH_SCORE = 1.25`（並考量當質心偏移過大或尺寸比例劇變且無鄰接支援時）與歧義邊界檢查；在 `resolveSubShapeRef` 中，若 `bestScore > MAX_TNP_MATCH_SCORE`，明確回傳 `null`（拒絕錯誤匹配），並在 `ResolveSubShapeResult` 或日誌提供明確的無法尋回狀態（`DANGLING`），禁止將已不存在的拓撲靜默轉接至錯邊。

3. **【P0-08 & P1-07 SelectionRaycaster 背面邊線深度遮擋測試與螢幕像素容差】**：
   - **現狀根因**：
     - `SelectionRaycaster.ts:344-380` 在 `EDGE` 模式下僅向 `lineObjects` 射線求交，無先對 `faceMeshes` 做深度遮擋檢查，導致點擊模型前方表面附近時經常穿透實體選中背面的隱藏邊線（`VERTEX` 模式同理）。
     - 第 `346` 行寫死 `this.raycaster.params.Line = { threshold: 4 }`（世界座標 $4\text{ mm}$），縮小看大物件時點不到邊線、放大看小圓角時鄰近邊線全部擠在 $4\text{ mm}$ 內亂跳。
   - **修補方案**：
     - 在 `SelectionRaycaster.castRay` 新增共用動態像素容差計算函式 `computeWorldPickThreshold(camera, hitPointOrTarget, pixelRadius, viewportHeightPx)`：依透視相機距離與 FOV 或正交相機 frustum 高度動態換算等價於 **螢幕 `6~8 px`** 的世界座標閾值（安全夾限 `[0.15, 12]`）。
     - 在 `EDGE` 與 `VERTEX` 模式下，先對所有可見且實心的 `faceMeshes` 執行 `intersectObjects` 取得最近表面距離 `minFaceDist`（若模型目前不為透明線框樣式）；接著求交 `lineObjects` / `pointObjects` 並過濾：僅保留 `hit.distance <= minFaceDist + Math.max(edgeTolerance, minFaceDist * 0.015)` 之可見前景命中項（允許正視與輪廓邊界微幅 Z 誤差），徹底封殺穿透實體選中背面邊線！

4. **【P0-02 (U-3D-02) & P3-06 旋轉填料/除料視埠點選軸線與 `selectionMode` 競態消除】**：
   - **現狀根因**：
     - `CADViewport.tsx:597-601, 710-714, 821-824` 的邊線拾取白名單只包含 `FILLET` / `CHAMFER`，未包含 `REVOLVE` / `GROOVE`（及後續陣列軸線）；且草圖在成型後隱藏或僅有 `edgeLines`，`tessellateSketchProfile` 未對草圖建構/實線段賦予可供拾取的 `edgeIdMap`。
     - 多個 `*PropertyManager` 在 `useEffect` unmount 時盲目 `setSelectionMode(prevMode)`，若使用者不按取消而直接從 Ribbon 切換到另一個面板，舊面板 cleanup 與新面板 mount 產生覆寫競態（`P3-06`）。
   - **修補方案**：
     - 統一由 `CADViewport.tsx` 根據 `activeProp?.featureType` 決定 `effectiveMode`（`FILLET` / `CHAMFER` / `REVOLVE` / `GROOVE` 預設允許 `'EDGE'` 拾取旋轉軸或倒角邊；`THICK_SOLID` 為 `'FACE'`）；同時在 `RevolvePropertyManager` / `GroovePropertyManager` 開啟期間，讓所選 `selectedSketchId` 的草圖線段於 3D 視埠暫時可被 `EDGE` 射線點選（或從 `edgeLines` 直接反查回對應草圖線段 ID，點擊草圖中心線/實線立即自動填入 `axisRef`！）。
     - 修正 `Fillet3DPropertyManager.tsx`、`Chamfer3DPropertyManager.tsx`、`ShellPropertyManager.tsx` 等面板之 `useEffect` unmount 清理：僅當 `useUIStore.getState().activePropertyManager === null` 時才復原預設 `'FACE'` 模式，徹底消滅面板直接切換時的 `selectionMode` 競態。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── viewport/
│   ├── SelectionRaycaster.ts                               # [EDIT] 深度遮擋測試、動態螢幕像素容差、真實 Mesh 子圖元指紋計算
│   ├── CADViewport.tsx                                     # [EDIT] 接線真實指紋、納入 REVOLVE/GROOVE 邊線拾取與草圖軸線反查
│   └── __tests__/
│       └── bvhIndirectFaceSelection.test.ts                # [EDIT/EXTEND] 或新增 pickingOcclusionAndFingerprint.test.ts 驗證遮擋、像素容差與真實指紋
├── workers/
│   ├── cad/
│   │   ├── TNPEngine.ts                                    # [EDIT] 補全 CurveType 判定、封閉圓軸方向、TNP 信心門檻拒絕機制
│   │   └── operations/tesselate.ts                         # [EDIT] 確保草圖線框 mesh 含穩健 edgeIdMap 供點選
│   └── __tests__/
│       └── tnpConfidenceAndCircleEdge.occt.test.ts         # [NEW] 真實 OCCT WASM 測試：圓弧邊 TNP 尋回/圓角與低信心拒絕 (DANGLING)
└── ui/LeftPanel/
    ├── RevolvePropertyManager.tsx                          # [EDIT] 支援視埠點選 3D 邊線或草圖線段自動填入 axisRef
    ├── GroovePropertyManager.tsx                           # [EDIT] 支援視埠點選 3D 邊線或草圖線段自動填入 axisRef
    ├── Fillet3DPropertyManager.tsx                         # [EDIT] 修復 selectionMode cleanup 競態
    ├── Chamfer3DPropertyManager.tsx                        # [EDIT] 修復 selectionMode cleanup 競態
    └── ShellPropertyManager.tsx                            # [EDIT] 修復 selectionMode cleanup 競態
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過（含背面邊線遮擋、動態像素容差、真實指紋計算與面板切換 `selectionMode` 測試）。
- [ ] `npm run test:occt -- src/workers/__tests__/tnpConfidenceAndCircleEdge.occt.test.ts` 真實 OCCT WASM 測試通過：圓柱體圓弧邊可正確被 `TNPEngine` 匹配並完成 3D 圓角/倒角，且被刪除特徵之參照拒絕錯配回傳 `null`。
- [ ] `npm run build` 正式打包零錯誤。
```
