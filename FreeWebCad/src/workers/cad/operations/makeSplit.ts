/**
 * OpenCASCADE 3D 實體分割、切片分離與布林碎片化核心 (Split Body / Slice Apart / Boolean Fragments)
 * File: FreeWebCad/src/workers/cad/operations/makeSplit.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二與鐵律三：
 * 1. 支援三大模式：
 *    - SPLIT: 使用 BRepAlgoAPI_Splitter_1 分割實體並依 keptBodyIndices 選擇性保留子本體
 *    - SLICE_APART: 保留全部獨立閉合 MANIFOLD_SOLID_BREP 碎片並封裝為 TopoDS_Compound
 *    - BOOLEAN_FRAGMENTS: 使用 BRepAlgoAPI_BuilderAlgo_1 執行 General Fuse 拓撲碎片化拆解
 * 2. 支援多種切割工具：DATUM_PLANE、SKETCH (開放/封閉輪廓薄片)、SURFACE、FACE
 * 3. 依質心 (Z -> Y -> X, 1e-3 mm 分桶) 穩定排序，並透過 OCCTScope 100% 釋放暫存 C++ 實例。
 */

import type { Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Solid,
} from '../../../types/occ';
import type { SplitBodyChunkMetadata } from '../../../types/features';
import { OCCTScope } from '../OCCTScope';
import { extractSolidsFromShape } from './booleanOps';
import { ensureCompoundConstructors } from './makeTransform';
import {
  type SplitToolInput,
  type MakeSplitParams,
  type MakeSplitResult,
  SPLIT_CHUNK_PALETTE,
  getNumericEnumValue,
  buildSplitToolShape,
} from './splitToolBuilder';
import { type Box3D, computeBoxForShapes, packShapesIntoCompound } from './splitToolBuilder';

export { type SplitToolInput, type MakeSplitParams, type MakeSplitResult, buildSplitToolShape };

function appendUnpackedToolShapes(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  list: { Append_1(s: TopoDS_Shape): void },
  seen: TopoDS_Shape[],
  scope: OCCTScope
): void {
  if (!shape || shape.IsNull()) return;
  const compEnum = getNumericEnumValue(oc.TopAbs_ShapeEnum?.TopAbs_COMPOUND);
  const sType = getNumericEnumValue(shape.ShapeType?.());

  const appendUnique = (item: TopoDS_Shape) => {
    const dup = seen.some((existing) =>
      typeof existing.IsSame === 'function' ? existing.IsSame(item) : existing === item
    );
    if (!dup) {
      seen.push(item);
      list.Append_1(item);
    }
  };

  if (compEnum !== undefined && sType === compEnum) {
    let addedChild = false;
    const solidExp = scope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_SOLID,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (solidExp.More()) {
      appendUnique(scope.track(solidExp.Current()));
      addedChild = true;
      solidExp.Next();
    }

    const shellExp = scope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_SHELL,
        oc.TopAbs_ShapeEnum.TopAbs_SOLID
      )
    );
    while (shellExp.More()) {
      appendUnique(scope.track(shellExp.Current()));
      addedChild = true;
      shellExp.Next();
    }

    const faceExp = scope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHELL
      )
    );
    while (faceExp.More()) {
      appendUnique(scope.track(faceExp.Current()));
      addedChild = true;
      faceExp.Next();
    }

    if (!addedChild) {
      appendUnique(shape);
    }
    return;
  }

  appendUnique(shape);
}

function measureSolidVolumeAndCentroid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { signedMass: number; centroid: Vector3D } {
  const props = scope.track(new oc.GProp_GProps_1());
  if (typeof oc.BRepGProp.VolumeProperties_2 === 'function') {
    oc.BRepGProp.VolumeProperties_2(shape, props, 1e-4, false, false);
  } else {
    try {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
    }
  }
  const com = scope.track(props.CentreOfMass());
  return {
    signedMass: props.Mass(),
    centroid: { x: com.X(), y: com.Y(), z: com.Z() },
  };
}

function orientAndValidateSolid(
  oc: OpenCascadeInstance,
  rawSolid: TopoDS_Shape,
  cloneStandalone: boolean,
  scope: OCCTScope
): TopoDS_Solid {
  let workingShape = rawSolid;
  if (cloneStandalone && typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
    const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(rawSolid, true, false));
    const copied = scope.track(copier.Shape());
    if (copied && !copied.IsNull()) {
      workingShape = copied;
    }
  }

  const solid = scope.track(oc.TopoDS.Solid_1(workingShape));
  if (oc.BRepLib?.OrientClosedSolid) {
    oc.BRepLib.OrientClosedSolid(solid);
  }

  const { signedMass } = measureSolidVolumeAndCentroid(oc, solid, scope);
  if (signedMass < 0 && typeof solid.Reverse === 'function') {
    solid.Reverse();
  }

  if (typeof oc.BRepCheck_Analyzer === 'function') {
    const checker = scope.track(new oc.BRepCheck_Analyzer(solid, true));
    if (!checker.IsValid_1(solid)) {
      throw new Error('分割運算產生無效的拓撲實體 (BRepCheck_Analyzer 驗證失敗)');
    }
  }

  return solid;
}

function bucketCoord(val: number, tol = 1e-3): number {
  return Math.round(val / tol);
}

function compareChunkCentroids(
  a: { centroid: Vector3D },
  b: { centroid: Vector3D }
): number {
  const az = bucketCoord(a.centroid.z);
  const bz = bucketCoord(b.centroid.z);
  if (az !== bz) return az - bz;

  const ay = bucketCoord(a.centroid.y);
  const by = bucketCoord(b.centroid.y);
  if (ay !== by) return ay - by;

  const ax = bucketCoord(a.centroid.x);
  const bx = bucketCoord(b.centroid.x);
  if (ax !== bx) return ax - bx;

  if (Math.abs(a.centroid.z - b.centroid.z) > 1e-9) return a.centroid.z - b.centroid.z;
  if (Math.abs(a.centroid.y - b.centroid.y) > 1e-9) return a.centroid.y - b.centroid.y;
  return a.centroid.x - b.centroid.x;
}

interface InternalChunk {
  solid: TopoDS_Solid;
  volume: number;
  centroid: Vector3D;
  boundingBox: Box3D;
}

/**
 * 執行實體分割 (SPLIT)、切片分離 (SLICE_APART) 或布林碎片化 (BOOLEAN_FRAGMENTS)
 * 回傳形體不保留於 internalScope，由呼叫端自行管理（存入 ShapeRegistry 或於暫時 scope track 釋放）
 */
export function makeSplit(
  oc: OpenCascadeInstance,
  params: MakeSplitParams,
  _scope?: OCCTScope
): MakeSplitResult {
  const {
    mode,
    targetSolids,
    tools = [],
    keptBodyIndices,
    autoExtendTools = true,
    mergeCoincidentInterfaces,
  } = params;

  const validTargets = (targetSolids ?? []).filter((s) => s && !s.IsNull());
  if (validTargets.length === 0) {
    throw new Error('分割運算失敗：請指定至少一個有效的目標實體');
  }

  const internalScope = new OCCTScope();
  try {
    ensureCompoundConstructors(oc);

    // 展平目標實體為獨立 Solid 清單
    const flatTargetSolids: TopoDS_Shape[] = [];
    for (const ts of validTargets) {
      const solids = extractSolidsFromShape(oc, ts, internalScope);
      if (solids.length > 0) {
        for (const s of solids) {
          flatTargetSolids.push(s);
        }
      } else {
        flatTargetSolids.push(ts);
      }
    }

    // 建構全部工具曲面 / 基準面 / 草圖薄片
    const builtToolShapes: TopoDS_Shape[] = [];
    for (const tool of tools) {
      builtToolShapes.push(
        buildSplitToolShape(oc, tool, flatTargetSolids, autoExtendTools, internalScope)
      );
    }

    let rawResultShape: TopoDS_Shape;

    if (mode === 'BOOLEAN_FRAGMENTS') {
      if (typeof oc.BRepAlgoAPI_BuilderAlgo_1 !== 'function') {
        throw new Error('當前 OCCT WASM 環境不支援 BRepAlgoAPI_BuilderAlgo_1');
      }

      const argsList = internalScope.track(new oc.TopTools_ListOfShape_1());
      const seenArgs: TopoDS_Shape[] = [];
      for (const s of flatTargetSolids) {
        appendUnpackedToolShapes(oc, s, argsList, seenArgs, internalScope);
      }
      for (const t of builtToolShapes) {
        appendUnpackedToolShapes(oc, t, argsList, seenArgs, internalScope);
      }

      if (seenArgs.length < 2) {
        throw new Error('布林碎片化 (BOOLEAN_FRAGMENTS) 至少需要 2 個幾何實體或切割工具');
      }

      const builderAlgo = internalScope.track(new oc.BRepAlgoAPI_BuilderAlgo_1());
      builderAlgo.SetArguments(argsList);
      if (typeof builderAlgo.SetNonDestructive === 'function') {
        builderAlgo.SetNonDestructive(true);
      }
      builderAlgo.Build();
      if (!builderAlgo.IsDone()) {
        throw new Error('布林碎片化 (BRepAlgoAPI_BuilderAlgo) 運算失敗');
      }
      rawResultShape = internalScope.track(builderAlgo.Shape());
      if (!rawResultShape || rawResultShape.IsNull()) {
        throw new Error('布林碎片化產生空形體');
      }
    } else {
      if (builtToolShapes.length === 0) {
        throw new Error('分割運算失敗：請至少指定一個切割基準面、草圖或曲面工具');
      }
      if (typeof oc.BRepAlgoAPI_Splitter_1 !== 'function') {
        throw new Error('當前 OCCT WASM 環境不支援 BRepAlgoAPI_Splitter_1');
      }

      const argsList = internalScope.track(new oc.TopTools_ListOfShape_1());
      const seenArgs: TopoDS_Shape[] = [];
      for (const s of flatTargetSolids) {
        appendUnpackedToolShapes(oc, s, argsList, seenArgs, internalScope);
      }

      const toolsList = internalScope.track(new oc.TopTools_ListOfShape_1());
      const seenTools: TopoDS_Shape[] = [];
      for (const t of builtToolShapes) {
        appendUnpackedToolShapes(oc, t, toolsList, seenTools, internalScope);
      }

      const splitter = internalScope.track(new oc.BRepAlgoAPI_Splitter_1());
      splitter.SetArguments(argsList);
      splitter.SetTools(toolsList);
      if (typeof splitter.SetNonDestructive === 'function') {
        splitter.SetNonDestructive(true);
      }
      splitter.Build();
      if (!splitter.IsDone()) {
        throw new Error('實體分割運算 (BRepAlgoAPI_Splitter) 未完成');
      }
      rawResultShape = internalScope.track(splitter.Shape());
      if (!rawResultShape || rawResultShape.IsNull()) {
        throw new Error('實體分割運算產生空形體');
      }
    }

    const extractedSolids = extractSolidsFromShape(oc, rawResultShape, internalScope);
    if (extractedSolids.length === 0) {
      throw new Error('分割／碎片運算未產生有效的 3D 實心幾何');
    }

    if (mode !== 'BOOLEAN_FRAGMENTS' && extractedSolids.length <= flatTargetSolids.length) {
      throw new Error(
        '切割工具未能完全貫穿目標實體，請確認刀片尺寸或啟用自動延伸'
      );
    }

    // BOOLEAN_FRAGMENTS 預設共享介面拓撲邊/頂點 (Standard)；SLICE_APART 預設克隆為獨立無共享子圖元本體
    const shouldCloneStandalone =
      mode === 'SLICE_APART'
        ? mergeCoincidentInterfaces !== true
        : mode === 'BOOLEAN_FRAGMENTS'
        ? mergeCoincidentInterfaces === false
        : false;

    const internalChunks: InternalChunk[] = [];
    for (const rawSol of extractedSolids) {
      const solid = orientAndValidateSolid(
        oc,
        rawSol,
        shouldCloneStandalone,
        internalScope
      );
      const { signedMass, centroid } = measureSolidVolumeAndCentroid(oc, solid, internalScope);
      const volume = Math.abs(signedMass);
      if (volume <= 1e-6) continue;
      const bbox = computeBoxForShapes(oc, [solid], internalScope) ?? {
        min: { ...centroid },
        max: { ...centroid },
      };
      internalChunks.push({
        solid,
        volume,
        centroid,
        boundingBox: bbox,
      });
    }

    if (internalChunks.length === 0) {
      throw new Error('分割／碎片運算產出的所有實體體積為零');
    }

    if (mode !== 'BOOLEAN_FRAGMENTS' && internalChunks.length <= flatTargetSolids.length) {
      throw new Error(
        '切割工具未能完全貫穿目標實體，請確認刀片尺寸或啟用自動延伸'
      );
    }

    // 依質心 (Z -> Y -> X, 1e-3 mm 分桶) 確定性排序
    internalChunks.sort((a, b) => compareChunkCentroids(a, b));

    const allChunkMetadata: SplitBodyChunkMetadata[] = internalChunks.map((chunk, idx) => ({
      index: idx,
      volume: chunk.volume,
      centroid: chunk.centroid,
      boundingBox: chunk.boundingBox,
      colorHex: SPLIT_CHUNK_PALETTE[idx % SPLIT_CHUNK_PALETTE.length],
    }));

    let selectedChunks = internalChunks;
    if (mode === 'SPLIT' || (mode === 'BOOLEAN_FRAGMENTS' && keptBodyIndices !== undefined)) {
      if (keptBodyIndices !== undefined) {
        if (keptBodyIndices.length === 0) {
          throw new Error('至少須保留 1 個分割後的實體本體，不可全部刪除');
        }
        const keepSet = new Set(keptBodyIndices);
        selectedChunks = internalChunks.filter((_, idx) => keepSet.has(idx));
        if (selectedChunks.length === 0) {
          throw new Error('指定的保留本體索引超出有效範圍，請重新勾選要保留的本體');
        }
      }
    }

    let finalShape: TopoDS_Shape;
    if (selectedChunks.length === 1) {
      finalShape = selectedChunks[0].solid;
      internalScope.untrack(finalShape);
    } else {
      finalShape = packShapesIntoCompound(
        oc,
        selectedChunks.map((c) => c.solid),
        internalScope
      );
      internalScope.untrack(finalShape);
    }

    return {
      shape: finalShape,
      chunks: allChunkMetadata,
      allChunkCount: internalChunks.length,
    };
  } finally {
    internalScope.dispose();
  }
}
