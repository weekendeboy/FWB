/**
 * CAD Worker 端 STEP 檔案讀取器與匯入拓撲修復管線
 * File: FreeWebCad/src/workers/cad/io/stepReader.ts
 *
 * 依據 docs/ARCHITECTURE_MAPPING.md 第 4.8 節與 Task 3.72 規範：
 * 1. 利用 STEPControl_Reader_1 讀入 .step / .stp 檔案。
 * 2. 執行外部匯入防禦性修復管線：BRepCheck_Analyzer 健檢 -> ShapeFix_Shape_2 修補 ->
 *    漸進容差 BRepBuilderAPI_Sewing (1e-4 -> 1e-3) -> MakeSolid_3 + OrientClosedSolid。
 * 3. 若幾何嚴重損毀無法閉合為實體，安全降級為可視殼層／曲面並回報拓撲健康度。
 * 4. 遵守 OCCTScope RAII 與 MEMFS 虛擬檔案及時 unlink 鐵律。
 */

import { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import { StepImportHealthReport, TransferableMeshPayload } from '../../../types/worker-rpc';
import { OCCTScope } from '../OCCTScope';
import { createProgressRange, getOcctEnumToken, OcctEnumToken } from '../occtCompat';
import { shapeRegistry } from '../ShapeRegistry';
import {
  collectFaces,
  collectSolids,
  computeSolidCentroid,
  orientAllSolids,
} from '../operations/makeSurfaceOps';
import {
  cloneShapeWithoutTriangulation,
  shapeHasCachedTriangulation,
  tesselateShape,
} from '../operations/tesselate';
import {
  assembleSolidsFromClosedShells,
  combineSolidsIntoShape,
} from '../operations/shellAssembly';
import { allocateShortMemfsPath } from './memfsTempPath';
import { isKernelProfilerEnabled, profileProcedure } from '../profiler';

export interface HealedStepResult {
  shape: TopoDS_Shape;
  health: StepImportHealthReport;
}

function getNumericEnum(raw: unknown): OcctEnumToken | undefined {
  return getOcctEnumToken(raw);
}

function isShapeTopologicallyValid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  if (!shape || shape.IsNull()) return false;
  if (typeof oc.BRepCheck_Analyzer !== 'function') return true;
  try {
    const checker = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    return checker.IsValid_1(shape);
  } catch {
    return false;
  }
}

function collectUniqueShells(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape[] {
  const shells: TopoDS_Shape[] = [];
  if (!shape || shape.IsNull()) return shells;

  const shellEnum = getNumericEnum(oc.TopAbs_ShapeEnum?.TopAbs_SHELL);
  const shapeType = getNumericEnum(shape.ShapeType?.());
  if (shellEnum !== undefined && shapeType === shellEnum) {
    shells.push(shape);
    return shells;
  }

  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (cur && !cur.IsNull()) {
      const dup = shells.some((s) => (s.IsSame ? s.IsSame(cur) : s === cur));
      if (!dup) {
        shells.push(cur);
      }
    }
    exp.Next();
  }
  return shells;
}

function runShapeFix(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  precision = 1e-4,
  maxTol = 1e-2
): TopoDS_Shape | null {
  if (!shape || shape.IsNull() || typeof oc.ShapeFix_Shape_2 !== 'function') {
    return null;
  }
  try {
    const sfs = scope.track(new oc.ShapeFix_Shape_2(shape));
    if (typeof sfs.SetPrecision === 'function') {
      sfs.SetPrecision(precision);
    }
    if (typeof sfs.SetMaxTolerance === 'function') {
      sfs.SetMaxTolerance(maxTol);
    }
    const prog = createProgressRange(oc, scope);
    sfs.Perform(prog);
    const fixed = sfs.Shape();
    if (fixed && !fixed.IsNull()) {
      return fixed;
    }
  } catch {
    // 忽略局部 ShapeFix 例外，保留候選形體供後續縫合嘗試
  }
  return null;
}

function countTopologicalFreeEdges(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const faces = collectFaces(oc, shape, scope);
  if (faces.length === 0) return -1;

  const edgeEnum = oc.TopAbs_ShapeEnum?.TopAbs_EDGE;
  const shapeEnum = oc.TopAbs_ShapeEnum?.TopAbs_SHAPE;
  if (edgeEnum === undefined || shapeEnum === undefined) return -1;

  const buckets = new Map<number, Array<{ edge: TopoDS_Shape; count: number }>>();
  const hasDegenerated = typeof oc.BRep_Tool?.Degenerated === 'function';
  const hasIsClosed2 = typeof oc.BRep_Tool?.IsClosed_2 === 'function';

  for (const face of faces) {
    if (!face || face.IsNull()) continue;
    const fScope = new OCCTScope();
    try {
      const topoFace = fScope.track(oc.TopoDS.Face_1(face));
      const exp = fScope.track(new oc.TopExp_Explorer_2(face, edgeEnum, shapeEnum));
      while (exp.More()) {
        const curE = exp.Current();
        let tracked = false;
        try {
          const topoEdge = fScope.track(oc.TopoDS.Edge_1(curE));
          if (hasDegenerated && oc.BRep_Tool.Degenerated?.(topoEdge)) {
            exp.Next();
            continue;
          }
          const isSeam = hasIsClosed2 && Boolean(oc.BRep_Tool.IsClosed_2?.(topoEdge, topoFace));
          const inc = isSeam ? 2 : 1;
          const hash =
            typeof curE.HashCode === 'function' ? curE.HashCode(1_000_003) : 0;
          let list = buckets.get(hash);
          let matched: { edge: TopoDS_Shape; count: number } | undefined;
          if (list) {
            matched = list.find((item) =>
              item.edge.IsSame ? item.edge.IsSame(curE) : item.edge === curE
            );
          } else {
            list = [];
            buckets.set(hash, list);
          }
          if (matched) {
            matched.count += inc;
          } else {
            // Keep edge handle alive in outer scope until counting finishes
            scope.track(curE);
            tracked = true;
            list.push({ edge: curE, count: inc });
          }
        } finally {
          if (!tracked) {
            fScope.track(curE);
          }
        }
        exp.Next();
      }
    } finally {
      fScope.dispose();
    }
  }

  let freeEdges = 0;
  for (const list of buckets.values()) {
    for (const item of list) {
      if (item.count < 2) {
        freeEdges += 1;
      }
    }
  }
  return freeEdges;
}

function trySewAndPromoteToSolid(
  oc: OpenCascadeInstance,
  sourceShape: TopoDS_Shape,
  tolerance: number,
  scope: OCCTScope
): { sewedShape: TopoDS_Shape | null; solidShape: TopoDS_Shape | null; freeEdgeCount: number } {
  if (typeof oc.BRepBuilderAPI_Sewing !== 'function') {
    return { sewedShape: null, solidShape: null, freeEdgeCount: -1 };
  }

  const faces = collectFaces(oc, sourceShape, scope);
  if (faces.length === 0) {
    return { sewedShape: null, solidShape: null, freeEdgeCount: -1 };
  }

  const sew = scope.track(new oc.BRepBuilderAPI_Sewing(tolerance, true, true, true, false));
  for (const f of faces) {
    if (f && !f.IsNull()) {
      sew.Add(f);
    }
  }
  const prog = createProgressRange(oc, scope);
  sew.Perform(prog);

  const freeEdgeCount = sew.NbFreeEdges();
  const sewed = sew.SewedShape();
  if (!sewed || sewed.IsNull()) {
    return { sewedShape: null, solidShape: null, freeEdgeCount };
  }
  scope.track(sewed);

  if (freeEdgeCount > 0 || typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function') {
    return { sewedShape: sewed, solidShape: null, freeEdgeCount };
  }

  const existingSolids = collectSolids(oc, sewed, scope);
  if (existingSolids.length > 0) {
    orientAllSolids(oc, sewed, scope);
    scope.untrack(sewed);
    return { sewedShape: sewed, solidShape: sewed, freeEdgeCount: 0 };
  }

  const shells = collectUniqueShells(oc, sewed, scope);
  const builtSolids = assembleSolidsFromClosedShells(oc, shells, scope);
  for (const s of builtSolids) {
    scope.track(s);
  }

  if (builtSolids.length === 0) {
    return { sewedShape: sewed, solidShape: null, freeEdgeCount };
  }

  if (builtSolids.length === 1) {
    scope.untrack(builtSolids[0]);
    return { sewedShape: sewed, solidShape: builtSolids[0], freeEdgeCount: 0 };
  }

  const compound = combineSolidsIntoShape(oc, builtSolids, scope);
  return { sewedShape: sewed, solidShape: compound, freeEdgeCount: 0 };
}

function hasNegativeVolumeSolid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  const solids = collectSolids(oc, shape, scope);
  if (solids.length === 0) return false;
  for (const s of solids) {
    const { mass } = computeSolidCentroid(oc, s, scope);
    if (mass < -1e-9) {
      return true;
    }
  }
  return false;
}

function normalizeSolidOrientations(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  const solids = collectSolids(oc, shape, scope);
  if (solids.length === 0) return shape;

  if (solids.length === 1 && getNumericEnum(shape.ShapeType?.()) === getNumericEnum(oc.TopAbs_ShapeEnum?.TopAbs_SOLID)) {
    const { mass } = computeSolidCentroid(oc, shape, scope);
    if (mass < 0 && typeof shape.Reversed === 'function') {
      const rev = shape.Reversed();
      scope.track(rev);
      orientAllSolids(oc, rev, scope);
      if (computeSolidCentroid(oc, rev, scope).mass > 0) {
        return rev;
      }
    }
    orientAllSolids(oc, shape, scope);
    return shape;
  }

  const normalized: TopoDS_Shape[] = [];
  let changed = false;
  for (const s of solids) {
    let cur = s;
    const { mass } = computeSolidCentroid(oc, cur, scope);
    if (mass < 0 && typeof cur.Reversed === 'function') {
      const rev = cur.Reversed();
      scope.track(rev);
      cur = rev;
      changed = true;
    }
    orientAllSolids(oc, cur, scope);
    normalized.push(cur);
  }
  if (!changed) {
    return shape;
  }
  if (normalized.length === 1) {
    return normalized[0];
  }
  const comp = combineSolidsIntoShape(oc, normalized, scope);
  if (comp && comp !== shape) {
    scope.track(comp);
    return comp;
  }
  return shape;
}

/**
 * 外部 STEP 匯入形體防禦性健檢與修復管線（Task 3.72）：
 * 1. 先檢驗是否已為有效封閉實體，若健康則直接放行。
 * 2. 若檢出異常或開放殼層，依序執行 ShapeFix_Shape_2、漸進容差 Sewing (1e-4 -> 1e-3)、
 *    MakeSolid_3 與 OrientClosedSolid。
 * 3. 若仍無法閉合為實體，安全降級回傳最佳可用曲面／殼層與健康報告。
 *
 * 回傳之 `result.shape` 若與 `rawShape` 不同，則不納入呼叫端 `scope`（由呼叫端接管或寫入 ShapeRegistry）。
 */
export function healImportedStepShape(
  oc: OpenCascadeInstance,
  rawShape: TopoDS_Shape,
  _callerScope?: OCCTScope
): HealedStepResult {
  const internalScope = new OCCTScope();

  try {
    const initialSolids = collectSolids(oc, rawShape, internalScope);
    const initialShells = collectUniqueShells(oc, rawShape, internalScope);
    const initialFaces = collectFaces(oc, rawShape, internalScope);
    const initialValid = isShapeTopologicallyValid(oc, rawShape, internalScope);
    const initialNegative = hasNegativeVolumeSolid(oc, rawShape, internalScope);

    // 1. 已是完全健康的封閉實體，零額外開銷直接放行
    if (initialSolids.length > 0 && initialValid && !initialNegative) {
      return {
        shape: rawShape,
        health: {
          status: 'HEALTHY_SOLID',
          repaired: false,
          solidCount: initialSolids.length,
          shellCount: initialShells.length,
          faceCount: initialFaces.length,
          freeEdgeCount: 0,
          isValid: true,
          diagnosticMessage: `STEP 實體拓撲健康（${initialSolids.length} 實體 / ${initialFaces.length} 面）`,
        },
      };
    }

    let bestCandidate: TopoDS_Shape = rawShape;
    let bestSewedSurface: TopoDS_Shape | null = null;
    let minFreeEdges = initialSolids.length > 0 ? 0 : -1;

    // 2. Step B: ShapeFix_Shape_2 預修補（含反向實體法向校正）
    const fixedFirst = runShapeFix(oc, rawShape, internalScope, 1e-4, 1e-2);
    if (fixedFirst && !fixedFirst.IsNull()) {
      internalScope.track(fixedFirst);
      const fixedSolids = collectSolids(oc, fixedFirst, internalScope);
      if (fixedSolids.length > 0) {
        const oriented = normalizeSolidOrientations(oc, fixedFirst, internalScope);
        if (isShapeTopologicallyValid(oc, oriented, internalScope) && !hasNegativeVolumeSolid(oc, oriented, internalScope)) {
          internalScope.untrack(oriented);
          const shellCount = collectUniqueShells(oc, oriented, internalScope).length;
          const faceCount = collectFaces(oc, oriented, internalScope).length;
          return {
            shape: oriented,
            health: {
              status: 'HEALED_SOLID',
              repaired: true,
              solidCount: fixedSolids.length,
              shellCount,
              faceCount,
              freeEdgeCount: 0,
              isValid: true,
              diagnosticMessage: `已透過 ShapeFix 自動修復 STEP 實體拓撲（${fixedSolids.length} 實體 / ${faceCount} 面）`,
            },
          };
        }
      }
      bestCandidate = fixedFirst;
    }

    // 2b. 若原始實體僅法向反向而 ShapeFix 未反轉，直接校正實體朝向並檢驗
    if (initialSolids.length > 0 && initialNegative) {
      const orientedRaw = normalizeSolidOrientations(oc, rawShape, internalScope);
      if (
        orientedRaw !== rawShape &&
        isShapeTopologicallyValid(oc, orientedRaw, internalScope) &&
        !hasNegativeVolumeSolid(oc, orientedRaw, internalScope)
      ) {
        internalScope.untrack(orientedRaw);
        const solidCount = collectSolids(oc, orientedRaw, internalScope).length;
        const shellCount = collectUniqueShells(oc, orientedRaw, internalScope).length;
        const faceCount = collectFaces(oc, orientedRaw, internalScope).length;
        return {
          shape: orientedRaw,
          health: {
            status: 'HEALED_SOLID',
            repaired: true,
            solidCount,
            shellCount,
            faceCount,
            freeEdgeCount: 0,
            isValid: true,
            diagnosticMessage: `已自動翻正 STEP 實體法向（${solidCount} 實體 / ${faceCount} 面）`,
          },
        };
      }
    }

    // 3. Step C: 漸進容差 Sewing (1e-4 -> 1e-3) + 升格 Solid + OrientClosedSolid
    // 若候選已含 Solid 且拓撲邊界已封閉（零自由邊），跳過 Sewing 避免拆解既有實體並觸發 OCCT 8.0.2 WASM 記憶體越界
    const candidateSolidsBeforeSew = collectSolids(oc, bestCandidate, internalScope);
    const openEdgesBeforeSew =
      candidateSolidsBeforeSew.length > 0
        ? countTopologicalFreeEdges(oc, bestCandidate, internalScope)
        : -1;
    const shouldRunSewing = candidateSolidsBeforeSew.length === 0 || openEdgesBeforeSew > 0;
    if (!shouldRunSewing) {
      minFreeEdges = 0;
    }

    const sewingTolerances = [1e-4, 1e-3];
    if (shouldRunSewing) {
      for (const tol of sewingTolerances) {
        const sewRes = trySewAndPromoteToSolid(oc, bestCandidate, tol, internalScope);
        if (sewRes.freeEdgeCount >= 0 && (minFreeEdges < 0 || sewRes.freeEdgeCount < minFreeEdges)) {
          minFreeEdges = sewRes.freeEdgeCount;
        }
        if (sewRes.sewedShape && !sewRes.sewedShape.IsNull()) {
          bestSewedSurface = sewRes.sewedShape;
        }

        if (sewRes.solidShape && !sewRes.solidShape.IsNull()) {
          internalScope.track(sewRes.solidShape);
          let finalSolid = sewRes.solidShape;
          if (!isShapeTopologicallyValid(oc, finalSolid, internalScope)) {
            const postFixed = runShapeFix(oc, finalSolid, internalScope, tol, 1e-2);
            if (postFixed && !postFixed.IsNull()) {
              internalScope.track(postFixed);
              if (collectSolids(oc, postFixed, internalScope).length > 0) {
                orientAllSolids(oc, postFixed, internalScope);
                finalSolid = postFixed;
              }
            }
          }

          const finalValid = isShapeTopologicallyValid(oc, finalSolid, internalScope);
          const solidCount = collectSolids(oc, finalSolid, internalScope).length;
          if (solidCount > 0 && finalValid) {
            internalScope.untrack(finalSolid);
            const shellCount = collectUniqueShells(oc, finalSolid, internalScope).length;
            const faceCount = collectFaces(oc, finalSolid, internalScope).length;
            return {
              shape: finalSolid,
              health: {
                status: 'HEALED_SOLID',
                repaired: true,
                solidCount,
                shellCount,
                faceCount,
                freeEdgeCount: 0,
                isValid: true,
                diagnosticMessage: `已自動縫合轉正為有效 STEP 實體（容差 ${tol} mm，${solidCount} 實體 / ${faceCount} 面）`,
              },
            };
          }
        }
      }
    }

    // 4. 若原始已有 Solid 但未通過 BRepCheck（且縫合未產生更好有效實體），優先取修復後含 Solid 之候選
    const candidateSolids = collectSolids(oc, bestCandidate, internalScope);
    if (candidateSolids.length > 0) {
      orientAllSolids(oc, bestCandidate, internalScope);
      if (bestCandidate !== rawShape) {
        internalScope.untrack(bestCandidate);
      }
      const shellCount = collectUniqueShells(oc, bestCandidate, internalScope).length;
      const faceCount = collectFaces(oc, bestCandidate, internalScope).length;
      const valid = isShapeTopologicallyValid(oc, bestCandidate, internalScope);
      return {
        shape: bestCandidate,
        health: {
          status: valid ? 'HEALED_SOLID' : 'OPEN_SURFACE_FALLBACK',
          repaired: bestCandidate !== rawShape,
          solidCount: candidateSolids.length,
          shellCount,
          faceCount,
          freeEdgeCount: Math.max(0, minFreeEdges),
          isValid: valid,
          diagnosticMessage: valid
            ? `已修復 STEP 實體方向與拓撲（${candidateSolids.length} 實體 / ${faceCount} 面）`
            : `STEP 實體部分異常未能完全修復，已載入最佳可用幾何（${candidateSolids.length} 實體 / ${faceCount} 面）`,
        },
      };
    }

    // 5. 安全降級：無法閉合為實體，保留最佳可用開放曲面／殼層以避免視埠空白
    const fallbackShape =
      bestSewedSurface && !bestSewedSurface.IsNull() ? bestSewedSurface : bestCandidate;
    if (fallbackShape !== rawShape) {
      internalScope.untrack(fallbackShape);
    }
    const fallbackShells = collectUniqueShells(oc, fallbackShape, internalScope).length;
    const fallbackFaces = collectFaces(oc, fallbackShape, internalScope).length;
    const resolvedFreeEdges = Math.max(0, minFreeEdges);

    return {
      shape: fallbackShape,
      health: {
        status: 'OPEN_SURFACE_FALLBACK',
        repaired: fallbackShape !== rawShape,
        solidCount: 0,
        shellCount: fallbackShells,
        faceCount: fallbackFaces,
        freeEdgeCount: resolvedFreeEdges,
        isValid: false,
        diagnosticMessage: `STEP 檔案為開放殼層或含未閉合縫隙（自由邊 ${resolvedFreeEdges} 條，${fallbackFaces} 面），已安全載入為可視曲面`,
      },
    };
  } finally {
    internalScope.dispose();
  }
}

export function readStepStream(
  oc: OpenCascadeInstance,
  stepBuffer: ArrayBuffer | Uint8Array
): TopoDS_Shape {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'readStepStream',
      'STEP_IMPORT',
      'stepReader',
      () => readStepStreamImpl(oc, stepBuffer),
      { params: { byteLength: stepBuffer.byteLength } }
    );
  }
  return readStepStreamImpl(oc, stepBuffer);
}

function readStepStreamImpl(
  oc: OpenCascadeInstance,
  stepBuffer: ArrayBuffer | Uint8Array
): TopoDS_Shape {
  const scope = new OCCTScope();
  const tempPath = allocateShortMemfsPath('r', 'stp');

  try {
    const uint8 = stepBuffer instanceof Uint8Array ? stepBuffer : new Uint8Array(stepBuffer);
    oc.FS.writeFile(tempPath, uint8);

    const reader = scope.track(new oc.STEPControl_Reader_1());
    const status = reader.ReadFile(tempPath);

    const doneStatus = oc.IFSelect_ReturnStatus?.IFSelect_RetDone ?? 1;
    const statusVal = getOcctEnumToken(status);
    const doneVal = getOcctEnumToken(doneStatus);
    if (statusVal !== doneVal && status !== doneStatus) {
      throw new Error(`STEPControl_Reader 讀取失敗，狀態碼: ${String(statusVal ?? status)}`);
    }

    const transProg = createProgressRange(oc, scope);
    if (transProg) {
      reader.TransferRoots(transProg);
    } else {
      reader.TransferRoots();
    }
    const stepShape = reader.OneShape();

    if (!stepShape || (typeof stepShape.IsNull === 'function' && stepShape.IsNull())) {
      throw new Error('STEPControl_Reader 產生無效的空實體形體');
    }

    return stepShape;
  } finally {
    try {
      oc.FS.unlink(tempPath);
    } catch {
      // 確保虛擬檔案移除
    }
    scope.dispose();
  }
}

export function readStepStreamWithHealing(
  oc: OpenCascadeInstance,
  stepBuffer: ArrayBuffer | Uint8Array
): HealedStepResult {
  const scope = new OCCTScope();
  try {
    const rawShape = readStepStream(oc, stepBuffer);
    const res = healImportedStepShape(oc, rawShape, scope);
    if (res.shape !== rawShape) {
      scope.track(rawShape);
    }
    return res;
  } finally {
    scope.dispose();
  }
}

export function loadStepToMesh(
  oc: OpenCascadeInstance,
  featureId: string,
  stepBuffer: ArrayBuffer | Uint8Array,
  cacheInRegistry: boolean = true
): TransferableMeshPayload {
  const scope = new OCCTScope();

  try {
    const rawShape = readStepStream(oc, stepBuffer);
    const healed = healImportedStepShape(oc, rawShape, scope);
    if (healed.shape !== rawShape) {
      scope.track(rawShape);
    }

    let exactShape = healed.shape;
    if (shapeHasCachedTriangulation(oc, healed.shape, scope)) {
      const cleanCopy = cloneShapeWithoutTriangulation(oc, healed.shape, scope);
      if (cleanCopy !== healed.shape) {
        scope.track(healed.shape);
        exactShape = cleanCopy;
      }
    }

    if (cacheInRegistry) {
      scope.untrack(exactShape);
      shapeRegistry.set(featureId, exactShape);
    } else {
      scope.track(exactShape);
    }

    const payload = tesselateShape(oc, exactShape, featureId);
    payload.importHealth = healed.health;
    return payload;
  } finally {
    scope.dispose();
  }
}
