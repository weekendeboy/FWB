/**
 * 自適應網格細分參數計算與歷史 Poly_Triangulation 安全回收
 * File: FreeWebCad/src/workers/cad/operations/tessellation/triangulationCleaner.ts
 */

import type { OpenCascadeInstance, TopoDS_Shape } from '../../../../types/occ';
import type {
  TessellationQualityPreset,
} from '../../../../types/worker-rpc';
import { OCCTScope } from '../../OCCTScope';
import { cleanShapeTriangulation as cleanBRepTriangulation, getFaceTriangulation } from '../../occtCompat';

import { type CleanTriangulationResult, type AdaptiveTessellationParams } from './subShapeIndexer';
import { HASH_UPPER_BOUND } from './subShapeIndexer';

export function shapeHasCachedTriangulation(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  if (
    typeof oc.TopExp_Explorer_2 !== 'function' ||
    typeof oc.TopLoc_Location_1 !== 'function' ||
    typeof oc.BRep_Tool?.Triangulation !== 'function'
  ) {
    return false;
  }
  const fExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  const loc = scope.track(new oc.TopLoc_Location_1());
  while (fExp.More()) {
    const faceShape = scope.track(fExp.Current());
    const face = scope.track(oc.TopoDS.Face_1(faceShape));
    const triHandle = scope.track(getFaceTriangulation(oc, face, loc));
    if (triHandle && !triHandle.IsNull()) {
      return true;
    }
    fExp.Next();
  }
  return false;
}

export function getShapeHash(shape: TopoDS_Shape): number {
  if (typeof shape.HashCode !== 'function') return 0;
  try {
    return shape.HashCode(HASH_UPPER_BOUND);
  } catch {
    return 0;
  }
}

/**
 * 1. 全域尺度自適應偏差計算：
 *    - 以 Bnd_Box_1 + BRepBndLib.Add(shape, bnd, false) 計算整體包圍盒對角線 D
 *    - 'QUALITY' 預設：coeff = 0.001, angDeflection = 0.35 rad (≈ 20°), lin ∈ [0.005, 2.0] mm
 *    - 'PREVIEW' 預設：coeff = 0.0025, angDeflection = 0.50 rad (≈ 28.6°), lin ∈ [0.02, 5.0] mm
 *    - 固定輸出 isRelative: false, inParallel: false
 */
export function computeAdaptiveTessellationParams(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  quality: TessellationQualityPreset = 'QUALITY',
  scope?: OCCTScope,
  overrides?: { linearDeflection?: number; angularDeflection?: number }
): AdaptiveTessellationParams {
  const isPreview = quality === 'PREVIEW';
  const coeff = isPreview ? 0.0025 : 0.001;
  const minLin = isPreview ? 0.02 : 0.005;
  const maxLin = isPreview ? 5.0 : 2.0;
  const defaultAng = isPreview ? 0.5 : 0.35;

  let diagonalLength = 100;
  if (
    shape &&
    !shape.IsNull() &&
    typeof oc.Bnd_Box_1 === 'function' &&
    typeof oc.BRepBndLib?.Add === 'function'
  ) {
    const localScope = scope ? null : new OCCTScope();
    const activeScope = scope ?? localScope!;
    try {
      const bnd = activeScope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(shape, bnd, false);
      if (!bnd.IsVoid()) {
        const cMin = activeScope.track(bnd.CornerMin());
        const cMax = activeScope.track(bnd.CornerMax());
        const d = Math.hypot(
          cMax.X() - cMin.X(),
          cMax.Y() - cMin.Y(),
          cMax.Z() - cMin.Z()
        );
        if (Number.isFinite(d) && d > 1e-6) {
          diagonalLength = d;
        }
      }
    } catch {
      diagonalLength = 100;
    } finally {
      localScope?.dispose();
    }
  }

  const rawLin = diagonalLength * coeff;
  const adaptiveLin = Math.min(maxLin, Math.max(minLin, rawLin));
  const linearDeflection =
    overrides?.linearDeflection !== undefined && overrides.linearDeflection > 0
      ? overrides.linearDeflection
      : adaptiveLin;
  const angularDeflection =
    overrides?.angularDeflection !== undefined && overrides.angularDeflection > 0
      ? overrides.angularDeflection
      : defaultAng;

  return {
    quality,
    diagonalLength,
    linearDeflection,
    angularDeflection,
    isRelative: false,
    inParallel: false,
  };
}

/**
 * 3. 安全卸載非活躍形體之 Poly_Triangulation（封裝 BRepTools.Clean）：
 *    - 先對 protectedShapes 逐一檢查 top-level 與子面之 IsPartner() 共享關係；
 *    - 只要任一受保護活躍實體（或其子面）與目標 shape 共用同一底層 TopoDS_TShape，
 *      立即略過清理並回傳 { cleaned: false, skippedReason: 'SHARED_TSHAPE_WITH_PROTECTED' }；
 *    - 確認無共享後呼叫 oc.BRepTools.Clean(shape) 釋放三角網格記憶體。
 */
export function cleanShapeTriangulation(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  protectedShapes: ReadonlyArray<TopoDS_Shape> = [],
  scope?: OCCTScope
): CleanTriangulationResult {
  void scope;
  if (!shape || shape.IsNull()) {
    return { cleaned: false, skippedReason: 'NULL_SHAPE' };
  }
  if (typeof oc.BRepTools?.Clean !== 'function') {
    return { cleaned: false, skippedReason: 'API_UNAVAILABLE' };
  }

  if (protectedShapes.length > 0 && typeof shape.IsPartner === 'function') {
    for (const p of protectedShapes) {
      if (p && !p.IsNull() && shape.IsPartner(p)) {
        return { cleaned: false, skippedReason: 'SHARED_TSHAPE_WITH_PROTECTED' };
      }
    }

    if (typeof oc.TopExp_Explorer_2 === 'function' && oc.TopAbs_ShapeEnum) {
      const localScope = new OCCTScope();
      try {
        const protectedBuckets = new Map<number, TopoDS_Shape[]>();
        for (const p of protectedShapes) {
          if (!p || p.IsNull()) continue;
          const pExp = localScope.track(
            new oc.TopExp_Explorer_2(
              p,
              oc.TopAbs_ShapeEnum.TopAbs_FACE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (pExp.More()) {
            const pFace = localScope.track(pExp.Current());
            const h = getShapeHash(pFace);
            const bucket = protectedBuckets.get(h);
            if (bucket) {
              bucket.push(pFace);
            } else {
              protectedBuckets.set(h, [pFace]);
            }
            pExp.Next();
          }
        }

        if (protectedBuckets.size > 0) {
          const sExp = localScope.track(
            new oc.TopExp_Explorer_2(
              shape,
              oc.TopAbs_ShapeEnum.TopAbs_FACE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (sExp.More()) {
            const sFace = localScope.track(sExp.Current());
            const h = getShapeHash(sFace);
            const bucket = protectedBuckets.get(h);
            if (bucket) {
              for (const pFace of bucket) {
                if (typeof sFace.IsPartner === 'function' && sFace.IsPartner(pFace)) {
                  return { cleaned: false, skippedReason: 'SHARED_TSHAPE_WITH_PROTECTED' };
                }
              }
            } else {
              // 若目標或保護實體之 HashCode 不可用，降級於 bucket 0 比對
              const fallbackBucket = protectedBuckets.get(0);
              if (fallbackBucket && h === 0) {
                for (const pFace of fallbackBucket) {
                  if (typeof sFace.IsPartner === 'function' && sFace.IsPartner(pFace)) {
                    return { cleaned: false, skippedReason: 'SHARED_TSHAPE_WITH_PROTECTED' };
                  }
                }
              }
            }
            sExp.Next();
          }
        }
      } finally {
        localScope.dispose();
      }
    }
  }

  cleanBRepTriangulation(oc, shape, true);
  return { cleaned: true };
}

/**
 * 若形體已掛載 Poly_Triangulation，回傳 copyMesh=false 之潔淨副本供預覽或幾何運算使用，
 * 確保快取之多邊形網格不干擾 B-Rep 重建，且不原地更改 shapeRegistry 快取形體。
 */
export function cloneShapeWithoutTriangulation(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  if (
    !shape ||
    shape.IsNull() ||
    typeof oc.BRepBuilderAPI_Copy_2 !== 'function' ||
    !shapeHasCachedTriangulation(oc, shape, scope)
  ) {
    return shape;
  }
  const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(shape, true, false));
  if (copier.IsDone()) {
    const copied = scope.track(copier.Shape());
    if (copied && !copied.IsNull()) {
      return copied;
    }
  }
  return shape;
}

/**
 * 針對任意 TopoDS_Shape 執行 BRepMesh 細分並轉化為三層獨立網格緩衝負載
 * 100% 向下相容既有 3/4/5/6 參數呼叫與新版 TessellationOptions 呼叫。
 */