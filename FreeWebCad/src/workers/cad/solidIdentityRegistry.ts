/**
 * 多實體血統註冊表與獨立幾何副本工具
 * File: FreeWebCad/src/workers/cad/solidIdentityRegistry.ts
 */

import type { BoundingBox3D, Vector3D } from '../../types/math';
import type { SolidCatalogEntry } from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Solid } from '../../types/occ';
import {
  OCCTScope,
  type Deletable,
  type DeferredTransaction,
  safeDeleteWasmObject,
} from './OCCTScope';
import { extractSolidsFromShape } from './operations/booleanOps';
import { getActiveImmutableSolidMetricsCache } from './operations/booleanOps/booleanTypesAndConfig';
import { cloneShape, combineShapesIntoCompound } from './operations/makeTransform';
import { isKernelProfilerEnabled, recordCacheEvent, tagSolidIdentityShape } from './profiler';

/** 單一持久化實體之內部註冊記錄（持有獨立 BRepBuilderAPI_Copy_2 拓撲副本所有權） */
export interface SolidIdentityRecord {
  solidKey: string;
  sourceFeatureId: string;
  name: string;
  /** 獨立深拷貝之 TopoDS_Solid（不受單特徵 OCCTScope 釋放影響，覆寫/刪除時由 Registry 呼叫 .delete()） */
  solid: TopoDS_Solid;
  volume: number;
  centroid: Vector3D;
  boundingBox: BoundingBox3D;
}

export function getNumericEnum(raw: unknown): number | undefined {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

export function safeDeleteObject(obj: Deletable | undefined | null): void {
  safeDeleteWasmObject(obj, 'solidScopeEngine');
}

function cloneBoundingBox(box: BoundingBox3D): BoundingBox3D {
  return {
    min: { x: box.min.x, y: box.min.y, z: box.min.z },
    max: { x: box.max.x, y: box.max.y, z: box.max.z },
  };
}

function cloneSolidRecord(rec: SolidIdentityRecord): SolidIdentityRecord {
  return {
    solidKey: rec.solidKey,
    sourceFeatureId: rec.sourceFeatureId,
    name: rec.name,
    solid: rec.solid,
    volume: rec.volume,
    centroid: { x: rec.centroid.x, y: rec.centroid.y, z: rec.centroid.z },
    boundingBox: cloneBoundingBox(rec.boundingBox),
  };
}

function cloneBodySolidMap(
  src: ReadonlyMap<string, SolidIdentityRecord>
): Map<string, SolidIdentityRecord> {
  const out = new Map<string, SolidIdentityRecord>();
  for (const [k, rec] of src.entries()) {
    out.set(k, cloneSolidRecord(rec));
  }
  return out;
}

export function compareCentroids(a: Vector3D, b: Vector3D, tol = 1e-4): number {
  if (Math.abs(a.x - b.x) > tol) return a.x - b.x;
  if (Math.abs(a.y - b.y) > tol) return a.y - b.y;
  return a.z - b.z;
}

interface SolidIdentityTransactionState {
  preTxBodies: Map<string, Map<string, SolidIdentityRecord> | undefined>;
  preTxAbsorptions: Map<string, Map<string, string> | undefined>;
  txAllocatedSolids: Set<TopoDS_Solid>;
  finalized: boolean;
}

/**
 * 持久化多實體血統註冊表（與 ShapeRegistry 平行運作）
 * 鐵律：
 * 1. 寫入之 solid 一律經 BRepBuilderAPI_Copy_2(solid, false, false) 複製獨立拓撲 TShape 並 untrack，
 *    保留不可變之共享 Handle_Geom_Surface 指標以確保 ShapeUpgrade_UnifySameDomain 可合併分割之旋轉面。
 * 2. 覆寫同 solidKey、deleteBody、clearAll 前必須明確對舊 solid 呼叫 .delete() 防止 WASM 洩漏。
 * 3. 支援延遲釋放交易（beginTransaction / commit / rollback），同時涵蓋 bodySolids 與 bodyAbsorptions。
 */
export class SolidIdentityRegistry {
  private bodySolids = new Map<string, Map<string, SolidIdentityRecord>>();
  private bodyAbsorptions = new Map<string, Map<string, string>>();
  private activeTx: SolidIdentityTransactionState | null = null;

  public isInTransaction(): boolean {
    return this.activeTx !== null;
  }

  public beginTransaction(): DeferredTransaction {
    if (this.activeTx !== null) {
      throw new Error('SolidIdentityRegistry: transaction already active');
    }
    const tx: SolidIdentityTransactionState = {
      preTxBodies: new Map<string, Map<string, SolidIdentityRecord> | undefined>(),
      preTxAbsorptions: new Map<string, Map<string, string> | undefined>(),
      txAllocatedSolids: new Set<TopoDS_Solid>(),
      finalized: false,
    };
    this.activeTx = tx;

    return {
      commit: () => this.commitActiveTransaction(tx),
      rollback: () => this.rollbackActiveTransaction(tx),
    };
  }

  private captureBodySnapshot(tx: SolidIdentityTransactionState, bodyId: string): void {
    if (!tx.preTxBodies.has(bodyId)) {
      const existing = this.bodySolids.get(bodyId);
      tx.preTxBodies.set(bodyId, existing ? cloneBodySolidMap(existing) : undefined);
    }
  }

  private captureAbsorptionSnapshot(tx: SolidIdentityTransactionState, bodyId: string): void {
    if (!tx.preTxAbsorptions.has(bodyId)) {
      const existing = this.bodyAbsorptions.get(bodyId);
      tx.preTxAbsorptions.set(bodyId, existing ? new Map(existing) : undefined);
    }
  }

  private collectLiveSolids(): Set<TopoDS_Solid> {
    const live = new Set<TopoDS_Solid>();
    for (const solidMap of this.bodySolids.values()) {
      for (const rec of solidMap.values()) {
        live.add(rec.solid);
      }
    }
    return live;
  }

  private commitActiveTransaction(tx: SolidIdentityTransactionState): void {
    if (tx.finalized || this.activeTx !== tx) {
      return;
    }
    tx.finalized = true;
    this.activeTx = null;

    const liveSolids = this.collectLiveSolids();
    const candidates = new Set<TopoDS_Solid>();
    for (const snapshot of tx.preTxBodies.values()) {
      if (snapshot) {
        for (const rec of snapshot.values()) {
          candidates.add(rec.solid);
        }
      }
    }
    for (const alloc of tx.txAllocatedSolids) {
      candidates.add(alloc);
    }
    tx.preTxBodies.clear();
    tx.preTxAbsorptions.clear();
    tx.txAllocatedSolids.clear();

    for (const solid of candidates) {
      if (!liveSolids.has(solid)) {
        safeDeleteWasmObject(solid, 'SolidIdentityRegistry.commit');
      }
    }
  }

  private rollbackActiveTransaction(tx: SolidIdentityTransactionState): void {
    if (tx.finalized || this.activeTx !== tx) {
      return;
    }
    tx.finalized = true;
    this.activeTx = null;

    for (const [bodyId, snapshot] of tx.preTxBodies.entries()) {
      if (!snapshot || snapshot.size === 0) {
        this.bodySolids.delete(bodyId);
      } else {
        this.bodySolids.set(bodyId, snapshot);
      }
    }
    for (const [bodyId, snapshot] of tx.preTxAbsorptions.entries()) {
      if (!snapshot || snapshot.size === 0) {
        this.bodyAbsorptions.delete(bodyId);
      } else {
        this.bodyAbsorptions.set(bodyId, snapshot);
      }
    }

    const liveSolids = this.collectLiveSolids();
    const allocated = Array.from(tx.txAllocatedSolids);
    tx.preTxBodies.clear();
    tx.preTxAbsorptions.clear();
    tx.txAllocatedSolids.clear();

    for (const solid of allocated) {
      if (!liveSolids.has(solid)) {
        safeDeleteWasmObject(solid, 'SolidIdentityRegistry.rollback');
      }
    }
  }

  public setSolid(bodyId: string, record: SolidIdentityRecord): void {
    const tx = this.activeTx;
    if (tx) {
      this.captureBodySnapshot(tx, bodyId);
      this.captureAbsorptionSnapshot(tx, bodyId);
    }

    let solidMap = this.bodySolids.get(bodyId);
    if (!solidMap) {
      solidMap = new Map<string, SolidIdentityRecord>();
      this.bodySolids.set(bodyId, solidMap);
    }

    const existing = solidMap.get(record.solidKey);
    if (tx) {
      if (existing && existing.solid !== record.solid) {
        tx.txAllocatedSolids.add(existing.solid);
      }
      tx.txAllocatedSolids.add(record.solid);
    } else if (existing && existing.solid !== record.solid) {
      safeDeleteWasmObject(existing.solid, `SolidIdentityRegistry.setSolid("${bodyId}:${record.solidKey}")`);
    }

    solidMap.set(record.solidKey, record);
    if (isKernelProfilerEnabled()) {
      tagSolidIdentityShape(bodyId, record.solidKey, record.solid);
    }

    const absMap = this.bodyAbsorptions.get(bodyId);
    if (absMap && absMap.has(record.solidKey)) {
      absMap.delete(record.solidKey);
    }
  }

  public getSolid(bodyId: string, solidKey: string): SolidIdentityRecord | undefined {
    return this.bodySolids.get(bodyId)?.get(solidKey);
  }

  public getBodySolids(bodyId: string): SolidIdentityRecord[] {
    const solidMap = this.bodySolids.get(bodyId);
    if (!solidMap || solidMap.size === 0) {
      return [];
    }
    return Array.from(solidMap.values()).sort((a, b) =>
      a.solidKey < b.solidKey ? -1 : a.solidKey > b.solidKey ? 1 : 0
    );
  }

  public hasBody(bodyId: string): boolean {
    const solidMap = this.bodySolids.get(bodyId);
    return solidMap !== undefined && solidMap.size > 0;
  }

  public getBodyIds(): string[] {
    return Array.from(this.bodySolids.keys());
  }

  /** 記錄某實體鍵被吸收至新主鍵（例如 multi-solid fuse 時 B -> A） */
  public recordAbsorption(bodyId: string, absorbedKey: string, hostKey: string): void {
    if (!absorbedKey || !hostKey || absorbedKey === hostKey) {
      return;
    }
    const tx = this.activeTx;
    if (tx) {
      this.captureAbsorptionSnapshot(tx, bodyId);
    }
    let absMap = this.bodyAbsorptions.get(bodyId);
    if (!absMap) {
      absMap = new Map<string, string>();
      this.bodyAbsorptions.set(bodyId, absMap);
    }
    absMap.set(absorbedKey, hostKey);
  }

  /** 遞迴追蹤吸收鏈，回傳最終存活之 solidKey（防循環保護） */
  public resolveAbsorbedKey(bodyId: string, solidKey: string): string {
    const absMap = this.bodyAbsorptions.get(bodyId);
    if (!absMap || !absMap.has(solidKey)) {
      return solidKey;
    }

    let current = solidKey;
    const visited = new Set<string>();
    while (absMap.has(current)) {
      if (visited.has(current)) {
        break;
      }
      visited.add(current);
      const next = absMap.get(current);
      if (!next || next === current) {
        break;
      }
      current = next;
    }
    return current;
  }

  /** 清空並釋放指定 Body 之所有 Solid WASM 實例與吸收映射（交易期間延遲釋放） */
  public clearBody(bodyId: string): void {
    const tx = this.activeTx;
    if (tx) {
      this.captureBodySnapshot(tx, bodyId);
      this.captureAbsorptionSnapshot(tx, bodyId);
      const solidMap = this.bodySolids.get(bodyId);
      if (solidMap) {
        for (const rec of solidMap.values()) {
          tx.txAllocatedSolids.add(rec.solid);
        }
        solidMap.clear();
        this.bodySolids.delete(bodyId);
      }
      const absMap = this.bodyAbsorptions.get(bodyId);
      if (absMap) {
        absMap.clear();
        this.bodyAbsorptions.delete(bodyId);
      }
      return;
    }

    const solidMap = this.bodySolids.get(bodyId);
    if (solidMap) {
      for (const rec of solidMap.values()) {
        safeDeleteWasmObject(rec.solid, `SolidIdentityRegistry.clearBody("${bodyId}")`);
      }
      solidMap.clear();
      this.bodySolids.delete(bodyId);
    }
    const absMap = this.bodyAbsorptions.get(bodyId);
    if (absMap) {
      absMap.clear();
      this.bodyAbsorptions.delete(bodyId);
    }
  }

  /** 刪除指定 Body 內單一 Solid 並釋放其 WASM 記憶體（交易期間延遲釋放） */
  public deleteSolid(bodyId: string, solidKey: string): boolean {
    const solidMap = this.bodySolids.get(bodyId);
    if (!solidMap) {
      return false;
    }
    const existing = solidMap.get(solidKey);
    if (!existing) {
      return false;
    }
    const tx = this.activeTx;
    if (tx) {
      this.captureBodySnapshot(tx, bodyId);
      tx.txAllocatedSolids.add(existing.solid);
    } else {
      safeDeleteWasmObject(existing.solid, `SolidIdentityRegistry.deleteSolid("${bodyId}:${solidKey}")`);
    }
    solidMap.delete(solidKey);
    if (solidMap.size === 0) {
      this.bodySolids.delete(bodyId);
    }
    return true;
  }

  /** 清空全部 Body 並釋放所有 WASM 記憶體（若存在活動交易，一併安全清理並終止交易） */
  public clearAll(): void {
    const toDispose = this.collectLiveSolids();
    const tx = this.activeTx;
    if (tx) {
      tx.finalized = true;
      this.activeTx = null;
      for (const snapshot of tx.preTxBodies.values()) {
        if (snapshot) {
          for (const rec of snapshot.values()) {
            toDispose.add(rec.solid);
          }
        }
      }
      for (const alloc of tx.txAllocatedSolids) {
        toDispose.add(alloc);
      }
      tx.preTxBodies.clear();
      tx.preTxAbsorptions.clear();
      tx.txAllocatedSolids.clear();
    }

    this.bodySolids.clear();
    this.bodyAbsorptions.clear();

    for (const solid of toDispose) {
      safeDeleteWasmObject(solid, 'SolidIdentityRegistry.clearAll');
    }
  }

  /** 輸出純資料目錄（按 solidKey 穩定排序，不含 TopoDS_Shape 指標） */
  public toCatalog(bodyId: string): SolidCatalogEntry[] {
    return this.getBodySolids(bodyId).map((rec) => ({
      solidKey: rec.solidKey,
      sourceFeatureId: rec.sourceFeatureId,
      name: rec.name,
      volume: rec.volume,
      centroid: { x: rec.centroid.x, y: rec.centroid.y, z: rec.centroid.z },
      boundingBox: cloneBoundingBox(rec.boundingBox),
    }));
  }
}

/** 計算單一 TopoDS_Solid 之體積、質心與 AABB（供註冊表與穩定排序使用） */
export function computeSolidGeometryMetrics(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  scope: OCCTScope
): { volume: number; centroid: Vector3D; boundingBox: BoundingBox3D } {
  if (!solid || solid.IsNull()) {
    throw new Error('computeSolidGeometryMetrics: solid is null');
  }

  const activeCache = getActiveImmutableSolidMetricsCache();
  const cached = activeCache?.get(solid);
  if (cached && cached.centroid && cached.boundingBox) {
    if (isKernelProfilerEnabled()) {
      recordCacheEvent('solidMassCache', true);
    }
    return {
      volume: cached.volume,
      centroid: { x: cached.centroid.x, y: cached.centroid.y, z: cached.centroid.z },
      boundingBox: cloneBoundingBox(cached.boundingBox),
    };
  }

  let signedVolume: number | undefined;
  let volume: number;
  let centroid: Vector3D;

  if (cached && cached.centroid) {
    if (isKernelProfilerEnabled()) {
      recordCacheEvent('solidMassCache', true);
    }
    signedVolume = cached.signedVolume;
    volume = cached.volume;
    centroid = { x: cached.centroid.x, y: cached.centroid.y, z: cached.centroid.z };
  } else {
    if (activeCache && isKernelProfilerEnabled()) {
      recordCacheEvent('solidMassCache', false);
    }
    const props = scope.track(new oc.GProp_GProps_1());
    try {
      oc.BRepGProp.VolumeProperties_1(solid, props, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(solid, props, false, false);
    }
    const mass = props.Mass();
    signedVolume = Number.isFinite(mass) ? mass : undefined;
    volume = Number.isFinite(mass) ? Math.abs(mass) : 0;
    const com = scope.track(props.CentreOfMass());
    centroid = { x: com.X(), y: com.Y(), z: com.Z() };
  }

  const bnd = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(solid, bnd, false);
  const cMin = scope.track(bnd.CornerMin());
  const cMax = scope.track(bnd.CornerMax());
  const boundingBox: BoundingBox3D = {
    min: { x: cMin.X(), y: cMin.Y(), z: cMin.Z() },
    max: { x: cMax.X(), y: cMax.Y(), z: cMax.Z() },
  };

  activeCache?.set(oc, solid, {
    ...(signedVolume !== undefined ? { signedVolume } : {}),
    volume,
    centroid,
    boundingBox,
  });

  return {
    volume,
    centroid,
    boundingBox,
  };
}

/**
 * 複製單一實體之獨立拓撲副本（BRepBuilderAPI_Copy_2(solid, false, false)），回傳不歸屬 scope 之獨立副本。
 * 保留不可變 Handle_Geom_Surface 共享指標，避免拆散同一旋轉面分割半面導致 ShapeUpgrade_UnifySameDomain 失效；
 * 所有 TShape（Solid/Shell/Face/Wire/Edge/Vertex）仍完全獨立隔離容差、方向與網格化狀態。
 */
export function deepCopySolid(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Solid {
  if (!solid || solid.IsNull()) {
    throw new Error('deepCopySolid: input solid is null');
  }

  let copiedShape: TopoDS_Shape;
  if (typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
    const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(solid, false, false));
    if (!copier.IsDone()) {
      throw new Error('deepCopySolid: BRepBuilderAPI_Copy_2 failed');
    }
    copiedShape = copier.Shape();
  } else if (typeof oc.BRepBuilderAPI_Copy_1 === 'function') {
    const copier = scope.track(new oc.BRepBuilderAPI_Copy_1());
    copier.Perform(solid, false, false);
    if (!copier.IsDone()) {
      throw new Error('deepCopySolid: BRepBuilderAPI_Copy_1 failed');
    }
    copiedShape = copier.Shape();
  } else {
    copiedShape = cloneShape(oc, solid, scope);
  }

  if (!copiedShape || copiedShape.IsNull()) {
    throw new Error('deepCopySolid: copied shape is null');
  }

  // 先納入暫存 scope，向下轉型取得獨立 TopoDS_Solid 包裝器（untracked）回傳給呼叫端或 Registry
  scope.track(copiedShape);
  const solidEnum = getNumericEnum(oc.TopAbs_ShapeEnum?.TopAbs_SOLID);
  const copiedType = getNumericEnum(copiedShape.ShapeType?.());
  if (solidEnum !== undefined && copiedType === solidEnum) {
    return oc.TopoDS.Solid_1(copiedShape);
  }

  const extracted = extractSolidsFromShape(oc, copiedShape, scope);
  if (extracted.length === 0) {
    throw new Error('deepCopySolid: copied shape does not contain any TopoDS_Solid');
  }
  return oc.TopoDS.Solid_1(extracted[0]);
}

/** 建立不歸屬於 caller scope 之獨立 TopoDS_Shape 副本（避免與 Registry 指標重疊） */
export function deepCopyShapeUntracked(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  const solids = extractSolidsFromShape(oc, shape, scope);
  if (solids.length === 0) {
    throw new Error('deepCopyShapeUntracked: shape contains no TopoDS_Solid');
  }
  if (solids.length === 1) {
    return deepCopySolid(oc, solids[0], scope);
  }
  const copies = solids.map((s) => scope.track(deepCopySolid(oc, s, scope)));
  return combineShapesIntoCompound(oc, copies, scope);
}

/** 判斷兩個 AABB 是否重疊（可指定容差 margin，預設 1e-4 mm） */
export function areBoundingBoxesIntersecting(
  a: BoundingBox3D,
  b: BoundingBox3D,
  margin = 1e-4
): boolean {
  return (
    a.min.x <= b.max.x + margin &&
    a.max.x >= b.min.x - margin &&
    a.min.y <= b.max.y + margin &&
    a.max.y >= b.min.y - margin &&
    a.min.z <= b.max.z + margin &&
    a.max.z >= b.min.z - margin
  );
}

/**
 * 登記獨立增料實體（例如第一個 PAD 或 mergeSolids === false 之 PAD）至 SolidIdentityRegistry
 * 單塊命名為 featureId；多塊按質心 (x, y, z) 穩定排序命名為 `${featureId}#${idx}`
 */
export function registerStandaloneSolids(
  oc: OpenCascadeInstance,
  bodyId: string,
  featureId: string,
  featureName: string,
  toolShape: TopoDS_Shape,
  registry: SolidIdentityRegistry,
  scope: OCCTScope
): string[] {
  const rawSolids = extractSolidsFromShape(oc, toolShape, scope);
  if (rawSolids.length === 0) {
    return [];
  }

  const measured = rawSolids.map((s) => ({
    shape: s,
    metrics: computeSolidGeometryMetrics(oc, s, scope),
  }));
  measured.sort((a, b) => compareCentroids(a.metrics.centroid, b.metrics.centroid));

  const activeCache = getActiveImmutableSolidMetricsCache();
  const assignedKeys: string[] = [];
  for (let i = 0; i < measured.length; i++) {
    const solidKey = measured.length === 1 ? featureId : `${featureId}#${i}`;
    const name = measured.length === 1 ? featureName : `${featureName}#${i}`;
    const copy = deepCopySolid(oc, measured[i].shape, scope);
    if (activeCache) {
      const srcCached = activeCache.get(measured[i].shape);
      activeCache.set(oc, copy, {
        ...(srcCached?.signedVolume !== undefined ? { signedVolume: srcCached.signedVolume } : {}),
        volume: measured[i].metrics.volume,
        centroid: measured[i].metrics.centroid,
        boundingBox: measured[i].metrics.boundingBox,
      });
    }
    registry.setSolid(bodyId, {
      solidKey,
      sourceFeatureId: featureId,
      name,
      solid: copy,
      volume: measured[i].metrics.volume,
      centroid: measured[i].metrics.centroid,
      boundingBox: measured[i].metrics.boundingBox,
    });
    assignedKeys.push(solidKey);
  }
  return assignedKeys;
}