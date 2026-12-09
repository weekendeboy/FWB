# Task 3.21：SolidWorks 滑鼠導覽控制器翻新（中鍵游標表面支點旋轉、相機姿態解鎖、滾輪縮放與平移手感對齊）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.20 (Gate 3.B) | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.21：SolidWorks 滑鼠導覽控制器翻新（中鍵游標表面支點旋轉、相機姿態解鎖、滾輪縮放與平移手感對齊）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：純前端視埠 3D 控制器、相機數學矩陣、SolidWorks 滑鼠操作手感與視角旋轉算法翻新任務。
   - **零 C++ 讀取**：嚴格遵守 GEMINI.md 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（第 1.3 節 SolidWorks 視埠互動標準）
   - `FreeWebCad/src/viewport/ViewportController.ts`
   - `FreeWebCad/src/viewport/CADViewport.tsx`
   - `FreeWebCad/src/viewport/SelectionRaycaster.ts`
   - `FreeWebCad/src/viewport/__tests__/viewport.test.ts`

---

#### 【核心問題與技術目標】

1. **徹底解決問題一（中鍵旋轉離心甩動，缺乏游標幾何支點）**：
   - **現狀根因**：`ViewportController.ts` 中的 `this.target` 旋轉中心固定在 `(0, 0, 0)`（或 `zoomToFit` 計算的模型全域中心）。當使用者在距離原點較遠的長出實體（例如在 (50, 50, 50) 處的特徵）上按住滑鼠滾輪中鍵（MMB）拖曳旋轉時，視角是繞著 (0, 0, 0) 轉動，導致滑鼠下方的零件瞬間劇烈甩出畫面，與 SolidWorks 體驗完全不同。
   - **SolidWorks 標準行為**：在按下中鍵（PointerDown, `e.button === 1`）的一瞬間，透過 Raycaster 對目前滑鼠游標處之實體表面執行快速求交。若命中實體表面（Vertex / Edge / Face），**立即將該命中之 3D 世界座標點 `hit.point` 設為本次中鍵旋轉的臨時支點（Pivot Point）**；若點擊在空白處，則維持當前模型包圍盒中心。
2. **徹底解決問題二（球座標 Elevation 奇異點與萬向鎖死鎖，無法自由仰角旋轉）**：
   - **現狀根因**：目前 `orbit(deltaX, deltaY)` 使用純球座標系 `theta = Math.atan2(offset.x, offset.z)` 與 `phi = Math.acos(offset.y / radius)`，並以 `phi = clamp(phi, 0.001, PI - 0.001)` 強制鎖定在世界 Y 軸向上。當相機接近頂部或底部極點時，左右拖曳產生極大畸變與反向扭轉，且相機無法自由翻轉。
   - **SolidWorks 標準行為（Turntable / Trackball 姿態計算）**：
     - 水平拖曳（`deltaX`）：相機繞著通過 Pivot 點的世界/視圖上向量（Yaw）旋轉。
     - 垂直拖曳（`deltaY`）：相機繞著通過 Pivot 點的相機局部右向量（Camera Right Vector, Pitch）旋轉。
     - 旋轉過程中完全保持相機的矩陣正交性，消除球座標的極點死鎖。
3. **新增 SolidWorks 旋轉中心指示標誌（Rotation Center Gizmo）**：
   - 當中鍵按下且命中實體表面時，在該 3D 錨點處渲染一顆直徑 6px 的半透明圓形錨點（或 SolidWorks 經典天藍色/綠色三軸微型標誌），在中鍵釋放（PointerUp）時自動隱藏，讓工程師清晰感知當前旋轉中心。
4. **平移（Pan）與滾輪縮放（Zoom）手感與方向極致校準**：
   - 確保正交與透視模式下，Ctrl+中鍵平移（或 Shift+中鍵）在任何相機角度下與滑鼠螢幕位移 1:1 精確同步。
   - 縮放以滑鼠游標為錨點（Zoom to Cursor），嚴禁相機 Quaternion 發生旋轉，並提供 SolidWorks 標準滾輪方向設定（向後滾放大、向前滾縮小，支援配置）。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
└── viewport/
    ├── ViewportController.ts                              # [EDIT] 翻新 orbit 姿態演算法、支援動態表面支點設定與旋轉指示器
    ├── CADViewport.tsx                                    # [EDIT] 中鍵按下時調用 Raycaster 拾取實體錨點並傳遞給 Controller
    └── __tests__/
        └── viewport.test.ts                               # [EDIT] 補充中鍵表面支點旋轉、極點防鎖死與姿態連動單元測試
```

---

#### 【核心技術規格與實作步驟】

##### 1. `ViewportController.ts` 重構 `orbit` 與支點設定
- 擴充 `setOrbitPivot(point: THREE.Vector3 | null)`：
  - 當傳入 `point` 時，將相機旋轉臨時支點更新至該 3D 座標，同時計算相機至新支點的距離，保持相機世界位置不突跳。
  - 當傳入 `null` 時，自動回退使用包圍盒中心。
- 翻新 `orbit(deltaX: number, deltaY: number)`：
  ```ts
  // 依據相機螢幕座標系提取 Right 與 Up 軸
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  this.camera.matrixWorld.extractBasis(right, up, new THREE.Vector3());

  // 1. 垂直旋轉 (Pitch)：繞相機局部水平軸 right 旋轉
  const pitchAngle = -deltaY * this.orbitSpeed;
  const qPitch = new THREE.Quaternion().setFromAxisAngle(right.normalize(), pitchAngle);

  // 2. 水平旋轉 (Yaw)：繞世界 Y 軸 (或相機當前上軸) 旋轉
  const yawAngle = -deltaX * this.orbitSpeed;
  const worldUp = new THREE.Vector3(0, 1, 0);
  const qYaw = new THREE.Quaternion().setFromAxisAngle(worldUp, yawAngle);

  // 組合旋轉四元數
  const qRot = new THREE.Quaternion().multiplyQuaternions(qYaw, qPitch);

  // 更新相機位置與朝向
  const offset = new THREE.Vector3().subVectors(this.camera.position, this.target);
  offset.applyQuaternion(qRot);
  this.camera.position.copy(this.target).add(offset);
  this.camera.up.applyQuaternion(qRot);
  this.camera.lookAt(this.target);
  this.syncCameras();
  ```
- 內建 `PivotIndicator`：建立微型 Three.js Group（含中心點與三軸指示），在中鍵按下時顯示於 `this.target`，中鍵放開時隱藏。

##### 2. `CADViewport.tsx` 中鍵事件連動
- 在 `onPointerDown` 捕捉 `e.button === 1`（MMB）：
  ```ts
  if (e.button === 1 && !e.ctrlKey && !e.shiftKey) {
    const mouseNDC = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const hit = raycasterRef.current?.castRay(mouseNDC, activeCam, groups, 'FACE');
    if (hit) {
      controllerRef.current?.setOrbitPivot(hit.point);
    } else {
      controllerRef.current?.resetOrbitPivot();
    }
  }
  ```
- 在 `onPointerUp` 釋放時調用 `controllerRef.current?.hideOrbitPivotIndicator()`。

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤。
- [ ] `npx vitest run FreeWebCad/src/viewport/__tests__/viewport.test.ts` 全數通過。
- [ ] 中鍵在實體任意頂點/表面旋轉時，旋轉支點嚴格鎖定於游標點擊處，模型不再發生離心甩動。
- [ ] 視角仰角越過頂部或底部時平滑過渡，零萬向鎖死鎖，零極點跳轉。
```
