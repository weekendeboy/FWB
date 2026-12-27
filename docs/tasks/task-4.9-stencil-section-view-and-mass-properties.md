# Task 4.9 — 1–3 平面多零件獨立色彩 Stencil 動態剖面與平行軸慣性張量

- **所屬階段**：Phase 4B（閉環運動學、干涉與動態剖面）
- **狀態**：✅ 已完成（Gate 4.B 簽核）
- **前置依賴**：Task 4.8

## 核心交付
- [`FreeWebCad/src/viewport/hooks/useThreeScene.ts`](../../FreeWebCad/src/viewport/hooks/useThreeScene.ts)：啟用 `stencil: true` 與 `renderer.localClippingEnabled = true`。
- [`FreeWebCad/src/viewport/SectionViewManager.ts`](../../FreeWebCad/src/viewport/SectionViewManager.ts)：三階段管線（Depth-First → AABB 剔除 → 背面 `IncrementWrap`/正面 `DecrementWrap` → `ZeroStencilOp` 原子歸零 + 互斥 `clippingPlanes` `1e-4 mm` 微重疊 + `polygonOffset`）。
- [`FreeWebCad/src/workers/cad/assembly/massPropertiesKernel.ts`](../../FreeWebCad/src/workers/cad/assembly/massPropertiesKernel.ts)：6 軸 `GProp_GProps.MomentOfInertia(gp_Ax1)` 精確重建完整對稱慣性張量（無需額外綁定 `gp_Mat`）。
- [`FreeWebCad/src/utils/assemblyMassProperties.ts`](../../FreeWebCad/src/utils/assemblyMassProperties.ts)：Huygens-Steiner 平行軸合成與 3×3 對稱 Jacobi 特徵分解。
- [`SectionViewPropertyManager.tsx`](../../FreeWebCad/src/ui/LeftPanel/SectionViewPropertyManager.tsx) & [`AssemblyMassPropertiesModal.tsx`](../../FreeWebCad/src/ui/Dialogs/AssemblyMassPropertiesModal.tsx)。

## 驗收結果
- `assemblyMassProperties.test.ts`：對照 1,500 點離散剛體點雲誤差 `< 1e-9`。
- `sectionViewManager.test.ts`：AABB 剔除、`renderOrder`、互斥裁切與 `ZeroStencilOp` 驗證全過。
