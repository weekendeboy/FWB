/**
 * 多實體血統註冊表與獨立幾何副本工具
 * File: FreeWebCad/src/workers/cad/solidIdentityRegistry.ts
 */

import type { BoundingBox3D, Vector3D } from '../../types/math';
import type { SolidCatalogEntry } from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Solid } from '../../types/occ';
import { OCCTScope, type Deletable } from './OCCTScope';
import { extractSolidsFromShape } from './operations/booleanOps';
import { cloneShape, combineShapesIntoCompound } from './operations/makeTransform';

/** 單一持久化實體之內部註冊記錄（持有獨立 BRepBuilderAPI_Copy_2 副本所有權） */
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
  if (!obj || typeof obj.delete !== 'function') return;
  try {
    const alreadyDeleted =
      typeof obj.isDeleted === 'function' ? obj.isDeleted() : Boolean(obj.isDeleted);
    if (!alreadyDeleted) {
      obj.delete();
      if (typeof obj.isDeleted !== 'function') {
        obj.isDeleted = true;
      }
    }
  } catch (err) {
    console.warn('solidScopeEngine: failed to dispose OCCT object:', err);
  }
}

function cloneBoundingBox(box: BoundingBox3D): BoundingBox3D {
  return {
    min: { x: box.min.x, y: box.min.y, z: box.min.z },
    max: { x: box.max.x, y: box.max.y, z: box.max.z },
  };
}

export function compareCentroids(a: Vector3D, b: Vector3D, tol = 1e-4): number {
  if (Math.abs(a.x - b.x) > tol) return a.x - b.x;
  if (Math.abs(a.y - b.y) > tol) return a.y - b.y;
  return a.z - b.z;
}

/**
 * 持久化多實體血統註冊表（與 ShapeRegistry 平行運作）
 * 鐵律：
 * 1. 寫入之 solid 一律經 BRepBuilderAPI_Copy_2(solid, true, false) 深拷貝並 untrack。
 * 2. 覆寫同 solidKey、deleteBody、clearAll 前必須明確對舊 solid 呼叫 .delete() 防止 WASM 洩漏。
 */
export class SolidIdentityRegistry {
  private bodySolids = new Map<string, Map<string, SolidIdentityRecord>>();
  private bodyAbsorptions = new Map<string, Map<string, string>>();

  public setSolid(bodyId: string, record: SolidIdentityRecord): void {
    let solidMap = this.bodySolids.get(bodyId);
    if (!solidMap) {
      solidMap = new Map<string, SolidIdentityRecord>();
      this.bodySolids.set(bodyId, solidMap);
    }

    const existing = solidMap.get(record.solidKey);
    if (existing && existing.solid !== record.solid) {
      safeDeleteObject(existing.solid);
    }

    solidMap.set(record.solidKey, record);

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

  /** 清空並釋放指定 Body 之所有 Solid WASM 實例與吸收映射 */
  public clearBody(bodyId: string): void {
    const solidMap = this.bodySolids.get(bodyId);
    if (solidMap) {
      for (const rec of solidMap.values()) {
        safeDeleteObject(rec.solid);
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

  /** 刪除指定 Body 內單一 Solid 並釋放其 WASM 記憶體 */
  public deleteSolid(bodyId: string, solidKey: string): boolean {
    const solidMap = this.bodySolids.get(bodyId);
    if (!solidMap) {
      return false;
    }
    const existing = solidMap.get(solidKey);
    if (!existing) {
      return false;
    }
    safeDeleteObject(existing.solid);
    solidMap.delete(solidKey);
    if (solidMap.size === 0) {
      this.bodySolids.delete(bodyId);
    }
    return true;
  }

  /** 清空全部 Body 並釋放所有 WASM 記憶體 */
  public clearAll(): void {
    for (const bodyId of Array.from(this.bodySolids.keys())) {
      this.clearBody(bodyId);
    }
    this.bodySolids.clear();
    this.bodyAbsorptions.clear();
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

  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(solid, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(solid, props, false, false);
  }
  const mass = props.Mass();
  const volume = Number.isFinite(mass) ? Math.abs(mass) : 0;
  const com = scope.track(props.CentreOfMass());
  const centroid: Vector3D = { x: com.X(), y: com.Y(), z: com.Z() };

  const bnd = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(solid, bnd, false);
  const cMin = scope.track(bnd.CornerMin());
  const cMax = scope.track(bnd.CornerMax());

  return {
    volume,
    centroid,
    boundingBox: {
      min: { x: cMin.X(), y: cMin.Y(), z: cMin.Z() },
      max: { x: cMax.X(), y: cMax.Y(), z: cMax.Z() },
    },
  };
}

/** 深拷貝單一實體（BRepBuilderAPI_Copy_2(solid, true, false)），回傳不歸屬 scope 之獨立副本 */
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
    const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(solid, true, false));
    if (!copier.IsDone()) {
      throw new Error('deepCopySolid: BRepBuilderAPI_Copy_2 failed');
    }
    copiedShape = copier.Shape();
  } else if (typeof oc.BRepBuilderAPI_Copy_1 === 'function') {
    const copier = scope.track(new oc.BRepBuilderAPI_Copy_1());
    copier.Perform(solid, true, false);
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

  const assignedKeys: string[] = [];
  for (let i = 0; i < measured.length; i++) {
    const solidKey = measured.length === 1 ? featureId : `${featureId}#${i}`;
    const name = measured.length === 1 ? featureName : `${featureName}#${i}`;
    const copy = deepCopySolid(oc, measured[i].shape, scope);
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