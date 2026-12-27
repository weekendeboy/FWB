/**
 * OCCT 7.6.2 組合件共享原型快取池 (PartShapeCache)
 * File: FreeWebCad/src/workers/cad/assembly/PartShapeCache.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二與 Phase 4 架構指南：
 * 1. 依 SHA-256 內容雜湊快取單份 TopoDS_TShape 原型，50 顆相同螺栓僅佔 1 份 B-Rep。
 * 2. 透過 TopLoc_Location 零拷貝定位實例 (若當前綁定未暴露 Located/Moved，則安全回退 BRepBuilderAPI_Transform_2)。
 * 3. 所有暫存 OCCT 實例一律由呼叫端 OCCTScope 管理釋放；LRU 淘汰或歸零時明確呼叫 safeDeleteWasmObject。
 */

import type {
  AssemblyDatumEntity,
  AssemblyPrimitiveSpec,
} from '../../../types/assembly';
import type { BoundingBox3D, Matrix4x4, Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopLoc_Location,
  TopoDS_Face,
  TopoDS_Shape,
  gp_Trsf,
} from '../../../types/occ';
import {
  buildOrthonormalBasis,
  matrix4x4ToPlacement,
  normalizeVector3,
} from '../../../utils/assemblyMath';
import { OCCTScope, safeDeleteWasmObject } from '../OCCTScope';
import { buildSubShapeIndex } from '../operations/tessellation/subShapeIndexer';

export interface PartShapeCacheEntry {
  contentHash: string;
  protoShape: TopoDS_Shape;
  refCount: number;
  boundingBox: BoundingBox3D;
  entityCatalog: AssemblyDatumEntity[];
  lastUsedAt: number;
}

export interface PartShapeCacheStats {
  entryCount: number;
  totalRefCount: number;
  hashes: string[];
}

export class PartShapeCache {
  private entries = new Map<string, PartShapeCacheEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = 128) {
    this.maxEntries = maxEntries;
  }

  public has(contentHash: string): boolean {
    return this.entries.has(contentHash);
  }

  public get(contentHash: string): PartShapeCacheEntry | undefined {
    const entry = this.entries.get(contentHash);
    if (entry) {
      entry.lastUsedAt = Date.now();
    }
    return entry;
  }

  public put(
    contentHash: string,
    protoShape: TopoDS_Shape,
    boundingBox: BoundingBox3D,
    entityCatalog: AssemblyDatumEntity[]
  ): PartShapeCacheEntry {
    const existing = this.entries.get(contentHash);
    if (existing) {
      if (existing.protoShape !== protoShape) {
        safeDeleteWasmObject(existing.protoShape, `PartShapeCache.put("${contentHash}")`);
      }
      existing.protoShape = protoShape;
      existing.boundingBox = boundingBox;
      existing.entityCatalog = entityCatalog;
      existing.refCount += 1;
      existing.lastUsedAt = Date.now();
      return existing;
    }

    this.evictUnusedIfNeeded();

    const entry: PartShapeCacheEntry = {
      contentHash,
      protoShape,
      refCount: 1,
      boundingBox,
      entityCatalog,
      lastUsedAt: Date.now(),
    };
    this.entries.set(contentHash, entry);
    return entry;
  }

  public acquire(contentHash: string): PartShapeCacheEntry | undefined {
    const entry = this.entries.get(contentHash);
    if (!entry) return undefined;
    entry.refCount += 1;
    entry.lastUsedAt = Date.now();
    return entry;
  }

  public release(contentHash: string): void {
    const entry = this.entries.get(contentHash);
    if (!entry) return;
    entry.refCount = Math.max(0, entry.refCount - 1);
    entry.lastUsedAt = Date.now();
    if (entry.refCount === 0) {
      this.entries.delete(contentHash);
      safeDeleteWasmObject(entry.protoShape, `PartShapeCache.release("${contentHash}")`);
    }
  }

  public getStats(): PartShapeCacheStats {
    let totalRefCount = 0;
    for (const entry of this.entries.values()) {
      totalRefCount += entry.refCount;
    }
    return {
      entryCount: this.entries.size,
      totalRefCount,
      hashes: Array.from(this.entries.keys()),
    };
  }

  public clear(): void {
    for (const [hash, entry] of this.entries.entries()) {
      safeDeleteWasmObject(entry.protoShape, `PartShapeCache.clear("${hash}")`);
    }
    this.entries.clear();
  }

  private evictUnusedIfNeeded(): void {
    if (this.entries.size < this.maxEntries) return;
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.refCount === 0 && entry.lastUsedAt < oldestTs) {
        oldestTs = entry.lastUsedAt;
        oldestKey = key;
      }
    }
    if (oldestKey) {
      const removed = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (removed) {
        safeDeleteWasmObject(removed.protoShape, `PartShapeCache.evict("${oldestKey}")`);
      }
    }
  }
}

export const partShapeCache = new PartShapeCache();

/**
 * 將 Column-Major Matrix4x4 轉為 OCCT gp_Trsf (由 OCCTScope 管理生命週期)
 */
export function matrix4x4ToGpTrsf(
  oc: OpenCascadeInstance,
  matrix: Matrix4x4,
  scope: OCCTScope
): gp_Trsf {
  const trsf = scope.track(new oc.gp_Trsf_1());

  if (typeof trsf.SetValues === 'function') {
    trsf.SetValues(
      matrix[0], matrix[4], matrix[8], matrix[12],
      matrix[1], matrix[5], matrix[9], matrix[13],
      matrix[2], matrix[6], matrix[10], matrix[14]
    );
    return trsf;
  }

  // 安全回退：使用已確認綁定的 SetTranslation_1 + SetRotation_1 + Multiply
  const placement = matrix4x4ToPlacement(matrix);
  const { position, rotation } = placement;
  const tx = position.x;
  const ty = position.y;
  const tz = position.z;

  const tVec = scope.track(new oc.gp_Vec_4(tx, ty, tz));
  trsf.SetTranslation_1(tVec);

  const sinHalf = Math.hypot(rotation.x, rotation.y, rotation.z);
  if (sinHalf > 1e-10) {
    const angle = 2 * Math.atan2(sinHalf, rotation.w);
    const origin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
    const dir = scope.track(
      new oc.gp_Dir_4(rotation.x / sinHalf, rotation.y / sinHalf, rotation.z / sinHalf)
    );
    const ax1 = scope.track(new oc.gp_Ax1_2(origin, dir));
    const rotTrsf = scope.track(new oc.gp_Trsf_1());
    rotTrsf.SetRotation_1(ax1, angle);
    if (typeof trsf.Multiply === 'function') {
      trsf.Multiply(rotTrsf);
    } else {
      trsf.SetRotation_1(ax1, angle);
    }
  }

  return trsf;
}

/**
 * 透過 TopLoc_Location 零拷貝定位共享原型形體。
 * 僅於目前 WASM 綁定缺少 Located/Moved 時回退 BRepBuilderAPI_Transform_2 (copy=false)。
 */
export function createLocatedInstanceShape(
  oc: OpenCascadeInstance,
  protoShape: TopoDS_Shape,
  matrix: Matrix4x4,
  scope: OCCTScope
): { shape: TopoDS_Shape; usedZeroCopyLocation: boolean } {
  const trsf = matrix4x4ToGpTrsf(oc, matrix, scope);
  const loc: TopLoc_Location = scope.track(new oc.TopLoc_Location_2(trsf));

  if (typeof protoShape.Located === 'function') {
    return {
      shape: scope.track(protoShape.Located(loc, false)),
      usedZeroCopyLocation: true,
    };
  }
  if (typeof protoShape.Located_1 === 'function') {
    return {
      shape: scope.track(protoShape.Located_1(loc)),
      usedZeroCopyLocation: true,
    };
  }
  if (typeof protoShape.Moved === 'function') {
    return {
      shape: scope.track(protoShape.Moved(loc, false)),
      usedZeroCopyLocation: true,
    };
  }
  if (typeof protoShape.Moved_1 === 'function') {
    return {
      shape: scope.track(protoShape.Moved_1(loc)),
      usedZeroCopyLocation: true,
    };
  }

  const transformer = scope.track(new oc.BRepBuilderAPI_Transform_2(protoShape, trsf, false));
  return {
    shape: scope.track(transformer.Shape()),
    usedZeroCopyLocation: false,
  };
}

function getOrientationSign(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const ori =
    typeof shape.Orientation_1 === 'function'
      ? shape.Orientation_1()
      : typeof shape.Orientation === 'function'
      ? shape.Orientation()
      : 0;
  const oriValue =
    typeof ori === 'object' && ori !== null && 'value' in ori
      ? Number((ori as { value: number }).value)
      : Number(ori);
  const reversedEnum = oc.TopAbs_Orientation.TopAbs_REVERSED as unknown;
  const reversedValue =
    typeof reversedEnum === 'object' && reversedEnum !== null && 'value' in reversedEnum
      ? Number((reversedEnum as { value: number }).value)
      : Number(reversedEnum);
  return oriValue === reversedValue ? -1 : 1;
}

function enumValue(e: unknown): number {
  if (typeof e === 'object' && e !== null && 'value' in e) {
    return Number((e as { value: number }).value);
  }
  return Number(e);
}

/**
 * 萃取零件原型之完整解析幾何基準目錄 (0-based 索引與 tesselateShape 100% 同步)
 */
export function extractPartEntityCatalog(
  oc: OpenCascadeInstance,
  protoShape: TopoDS_Shape,
  sourceFeatureId: string,
  scope: OCCTScope
): AssemblyDatumEntity[] {
  const catalog: AssemblyDatumEntity[] = [];
  const { faces, edges, vertices } = buildSubShapeIndex(oc, protoShape, scope);

  const planeEnum = enumValue(oc.GeomAbs_SurfaceType.GeomAbs_Plane);
  const cylEnum =
    oc.GeomAbs_SurfaceType.GeomAbs_Cylinder !== undefined
      ? enumValue(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder)
      : -1;
  const coneEnum =
    oc.GeomAbs_SurfaceType.GeomAbs_Cone !== undefined
      ? enumValue(oc.GeomAbs_SurfaceType.GeomAbs_Cone)
      : -1;
  const sphereEnum =
    oc.GeomAbs_SurfaceType.GeomAbs_Sphere !== undefined
      ? enumValue(oc.GeomAbs_SurfaceType.GeomAbs_Sphere)
      : -1;

  const lineEnum = enumValue(oc.GeomAbs_CurveType.GeomAbs_Line);
  const circleEnum = enumValue(oc.GeomAbs_CurveType.GeomAbs_Circle);

  const planarFaces: Array<{ origin: Vector3D; normal: Vector3D }> = [];

  // 1. Faces
  for (let i = 0; i < faces.length; i++) {
    const face = oc.TopoDS.Face_1(faces[i]) as TopoDS_Face;
    const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const surfTypeVal = enumValue(adaptor.GetType());
    const oriSign = getOrientationSign(oc, face);

    const gprops = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, gprops, false, false);
    const area = gprops.Mass();
    const com = scope.track(gprops.CentreOfMass());
    const centroid: Vector3D = { x: com.X(), y: com.Y(), z: com.Z() };

    if (surfTypeVal === planeEnum) {
      const pln = scope.track(adaptor.Plane());
      const axis = scope.track(pln.Axis());
      const dir = scope.track(axis.Direction());
      const rawNormal = normalizeVector3({
        x: dir.X() * oriSign,
        y: dir.Y() * oriSign,
        z: dir.Z() * oriSign,
      });
      const basis = buildOrthonormalBasis(rawNormal);
      planarFaces.push({ origin: centroid, normal: basis.n });

      catalog.push({
        id: `${sourceFeatureId}:FACE:${i}`,
        subType: 'FACE',
        kind: 'PLANE',
        localIndex: i,
        origin: centroid,
        direction: basis.n,
        uDir: basis.u,
        vDir: basis.v,
        areaOrLength: area,
        subShapeRef: {
          persistentId: `${sourceFeatureId}:Face:${i}`,
          sourceFeatureId,
          subType: 'FACE',
          localIndex: i,
          fingerprint: {
            surfaceType: 'PLANE',
            areaOrLength: area,
            centroid,
            normalOrDirection: basis.n,
            adjacentSubShapeHashes: [],
          },
        },
      });
    } else if (surfTypeVal === cylEnum && typeof adaptor.Cylinder === 'function') {
      const cyl = scope.track(adaptor.Cylinder());
      const ax = scope.track(cyl.Axis());
      const loc = scope.track(ax.Location());
      const dir = scope.track(ax.Direction());
      const radius = cyl.Radius();
      const axisOrigin: Vector3D = { x: loc.X(), y: loc.Y(), z: loc.Z() };
      const basis = buildOrthonormalBasis({ x: dir.X(), y: dir.Y(), z: dir.Z() });

      catalog.push({
        id: `${sourceFeatureId}:FACE:${i}`,
        subType: 'FACE',
        kind: 'CYLINDER',
        localIndex: i,
        origin: axisOrigin,
        direction: basis.n,
        uDir: basis.u,
        vDir: basis.v,
        radius,
        areaOrLength: area,
        subShapeRef: {
          persistentId: `${sourceFeatureId}:Face:${i}`,
          sourceFeatureId,
          subType: 'FACE',
          localIndex: i,
          fingerprint: {
            surfaceType: 'CYLINDER',
            areaOrLength: area,
            centroid,
            normalOrDirection: basis.n,
            adjacentSubShapeHashes: [],
          },
        },
      });
    } else if (surfTypeVal === coneEnum && typeof adaptor.Cone === 'function') {
      const cone = scope.track(adaptor.Cone());
      const ax = scope.track(cone.Axis());
      const apex = scope.track(cone.Apex());
      const dir = scope.track(ax.Direction());
      const semiAngle = cone.SemiAngle();
      const basis = buildOrthonormalBasis({ x: dir.X(), y: dir.Y(), z: dir.Z() });
      const apexPt: Vector3D = { x: apex.X(), y: apex.Y(), z: apex.Z() };

      catalog.push({
        id: `${sourceFeatureId}:FACE:${i}`,
        subType: 'FACE',
        kind: 'CONE',
        localIndex: i,
        origin: apexPt,
        direction: basis.n,
        uDir: basis.u,
        vDir: basis.v,
        radius: cone.RefRadius(),
        semiAngle,
        areaOrLength: area,
        subShapeRef: {
          persistentId: `${sourceFeatureId}:Face:${i}`,
          sourceFeatureId,
          subType: 'FACE',
          localIndex: i,
          fingerprint: {
            surfaceType: 'CONE',
            areaOrLength: area,
            centroid,
            normalOrDirection: basis.n,
            adjacentSubShapeHashes: [],
          },
        },
      });
    } else if (surfTypeVal === sphereEnum && typeof adaptor.Sphere === 'function') {
      const sphere = scope.track(adaptor.Sphere());
      const loc = scope.track(sphere.Location());
      const radius = sphere.Radius();
      const center: Vector3D = { x: loc.X(), y: loc.Y(), z: loc.Z() };

      catalog.push({
        id: `${sourceFeatureId}:FACE:${i}`,
        subType: 'FACE',
        kind: 'SPHERE',
        localIndex: i,
        origin: center,
        radius,
        areaOrLength: area,
        subShapeRef: {
          persistentId: `${sourceFeatureId}:Face:${i}`,
          sourceFeatureId,
          subType: 'FACE',
          localIndex: i,
          fingerprint: {
            surfaceType: 'SPHERE',
            areaOrLength: area,
            centroid: center,
            adjacentSubShapeHashes: [],
          },
        },
      });
    } else {
      catalog.push({
        id: `${sourceFeatureId}:FACE:${i}`,
        subType: 'FACE',
        kind: 'PLANE',
        localIndex: i,
        origin: centroid,
        direction: { x: 0, y: 1, z: 0 },
        uDir: { x: 1, y: 0, z: 0 },
        vDir: { x: 0, y: 0, z: -1 },
        areaOrLength: area,
        subShapeRef: {
          persistentId: `${sourceFeatureId}:Face:${i}`,
          sourceFeatureId,
          subType: 'FACE',
          localIndex: i,
          fingerprint: {
            surfaceType: 'OTHER',
            areaOrLength: area,
            centroid,
            adjacentSubShapeHashes: [],
          },
        },
      });
    }
  }

  // 2. Edges
  for (let i = 0; i < edges.length; i++) {
    const edge = oc.TopoDS.Edge_1(edges[i]);
    const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const curveTypeVal = enumValue(adaptor.GetType());

    const gprops = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(edge, gprops, false, false);
    const length = gprops.Mass();
    const u0 = adaptor.FirstParameter();
    const u1 = adaptor.LastParameter();
    const uMid = 0.5 * (u0 + u1);

    if (curveTypeVal === lineEnum) {
      const p0 = scope.track(adaptor.Value(u0));
      const p1 = scope.track(adaptor.Value(u1));
      const mid = scope.track(adaptor.Value(uMid));
      const origin: Vector3D = { x: mid.X(), y: mid.Y(), z: mid.Z() };
      const rawDir = { x: p1.X() - p0.X(), y: p1.Y() - p0.Y(), z: p1.Z() - p0.Z() };
      if (Math.hypot(rawDir.x, rawDir.y, rawDir.z) < 1e-12) continue;
      const basis = buildOrthonormalBasis(rawDir);

      catalog.push({
        id: `${sourceFeatureId}:EDGE:${i}`,
        subType: 'EDGE',
        kind: 'LINE',
        localIndex: i,
        origin,
        direction: basis.n,
        uDir: basis.u,
        vDir: basis.v,
        areaOrLength: length,
        subShapeRef: {
          persistentId: `${sourceFeatureId}:Edge:${i}`,
          sourceFeatureId,
          subType: 'EDGE',
          localIndex: i,
          fingerprint: {
            curveType: 'LINE',
            areaOrLength: length,
            centroid: origin,
            normalOrDirection: basis.n,
            adjacentSubShapeHashes: [],
          },
        },
      });
    } else if (curveTypeVal === circleEnum && typeof adaptor.Circle === 'function') {
      const circ = scope.track(adaptor.Circle());
      const loc = scope.track(circ.Location());
      const ax = scope.track(circ.Axis());
      const dir = scope.track(ax.Direction());
      const radius = circ.Radius();
      const center: Vector3D = { x: loc.X(), y: loc.Y(), z: loc.Z() };
      const basis = buildOrthonormalBasis({ x: dir.X(), y: dir.Y(), z: dir.Z() });

      // 尋回共面端面以支援栓孔複合 SmartMate (Peg-in-Hole)
      let adjPlaneOrigin: Vector3D | undefined;
      let adjPlaneNormal: Vector3D | undefined;
      for (const pf of planarFaces) {
        const align = Math.abs(
          pf.normal.x * basis.n.x + pf.normal.y * basis.n.y + pf.normal.z * basis.n.z
        );
        if (align < 0.999) continue;
        const dist = Math.abs(
          (center.x - pf.origin.x) * pf.normal.x +
            (center.y - pf.origin.y) * pf.normal.y +
            (center.z - pf.origin.z) * pf.normal.z
        );
        if (dist < 1e-3) {
          adjPlaneOrigin = pf.origin;
          adjPlaneNormal = pf.normal;
          break;
        }
      }

      catalog.push({
        id: `${sourceFeatureId}:EDGE:${i}`,
        subType: 'EDGE',
        kind: 'CIRCLE',
        localIndex: i,
        origin: center,
        direction: basis.n,
        uDir: basis.u,
        vDir: basis.v,
        radius,
        areaOrLength: length,
        adjacentPlaneOrigin: adjPlaneOrigin,
        adjacentPlaneNormal: adjPlaneNormal,
        subShapeRef: {
          persistentId: `${sourceFeatureId}:Edge:${i}`,
          sourceFeatureId,
          subType: 'EDGE',
          localIndex: i,
          fingerprint: {
            curveType: 'CIRCLE',
            areaOrLength: length,
            centroid: center,
            normalOrDirection: basis.n,
            adjacentSubShapeHashes: [],
          },
        },
      });
    }
  }

  // 3. Vertices
  for (let i = 0; i < vertices.length; i++) {
    const vtx = oc.TopoDS.Vertex_1(vertices[i]);
    const pnt = scope.track(oc.BRep_Tool.Pnt(vtx));
    const origin: Vector3D = { x: pnt.X(), y: pnt.Y(), z: pnt.Z() };
    catalog.push({
      id: `${sourceFeatureId}:VERTEX:${i}`,
      subType: 'VERTEX',
      kind: 'VERTEX',
      localIndex: i,
      origin,
      areaOrLength: 0,
      subShapeRef: {
        persistentId: `${sourceFeatureId}:Vertex:${i}`,
        sourceFeatureId,
        subType: 'VERTEX',
        localIndex: i,
        fingerprint: {
          areaOrLength: 0,
          centroid: origin,
          adjacentSubShapeHashes: [],
        },
      },
    });
  }

  return catalog;
}

/**
 * 以 OCCT 7.6.2 建立 Y-up 標準組合件測試/範本零件原型
 */
export function createAssemblyPrimitiveShape(
  oc: OpenCascadeInstance,
  spec: AssemblyPrimitiveSpec,
  scope: OCCTScope
): TopoDS_Shape {
  if (spec.kind === 'box') {
    const pMin = scope.track(new oc.gp_Pnt_3(-spec.width / 2, 0, -spec.depth / 2));
    const mkBox = scope.track(
      oc.BRepPrimAPI_MakeBox_3
        ? new oc.BRepPrimAPI_MakeBox_3(pMin, spec.width, spec.height, spec.depth)
        : new oc.BRepPrimAPI_MakeBox_2(spec.width, spec.height, spec.depth)
    );
    mkBox.Build();
    // 回傳獨立持有 Handle 供 PartShapeCache 長期快取
    return mkBox.Shape();
  }

  if (spec.kind === 'cylinder') {
    const origin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
    const dir = scope.track(new oc.gp_Dir_4(0, 1, 0));
    const ax2 = scope.track(new oc.gp_Ax2_3(origin, dir));
    const mkCyl = scope.track(
      oc.BRepPrimAPI_MakeCylinder_3
        ? new oc.BRepPrimAPI_MakeCylinder_3(ax2, spec.radius, spec.height)
        : new oc.BRepPrimAPI_MakeCylinder_1(spec.radius, spec.height)
    );
    mkCyl.Build();
    return mkCyl.Shape();
  }

  // plateWithHole: Y-up, bottom at Y=0, top at Y=thickness, centered X/Z
  const pMin = scope.track(new oc.gp_Pnt_3(-spec.width / 2, 0, -spec.height / 2));
  const mkBox = scope.track(
    oc.BRepPrimAPI_MakeBox_3
      ? new oc.BRepPrimAPI_MakeBox_3(pMin, spec.width, spec.thickness, spec.height)
      : new oc.BRepPrimAPI_MakeBox_2(spec.width, spec.thickness, spec.height)
  );
  mkBox.Build();
  const plateShape = scope.track(mkBox.Shape());

  const hx = spec.holeOffsetX ?? 0;
  const hz = spec.holeOffsetZ ?? 0;
  const holeOrigin = scope.track(new oc.gp_Pnt_3(hx, -2, hz));
  const holeDir = scope.track(new oc.gp_Dir_4(0, 1, 0));
  const holeAx2 = scope.track(new oc.gp_Ax2_3(holeOrigin, holeDir));
  const mkHole = scope.track(
    oc.BRepPrimAPI_MakeCylinder_3
      ? new oc.BRepPrimAPI_MakeCylinder_3(holeAx2, spec.holeRadius, spec.thickness + 4)
      : new oc.BRepPrimAPI_MakeCylinder_1(spec.holeRadius, spec.thickness + 4)
  );
  mkHole.Build();
  const holeTool = scope.track(mkHole.Shape());

  const cutter = scope.track(new oc.BRepAlgoAPI_Cut_3(plateShape, holeTool));
  if (typeof cutter.SetNonDestructive === 'function') {
    cutter.SetNonDestructive(true);
  }
  cutter.Build();
  if (!cutter.IsDone()) {
    throw new Error('createAssemblyPrimitiveShape: plateWithHole Boolean Cut failed');
  }
  return cutter.Shape();
}

export function computeCachedBoundingBox(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): BoundingBox3D {
  const bnd = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, bnd, false);
  if (bnd.IsVoid()) {
    return { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
  }
  const cMin = scope.track(bnd.CornerMin());
  const cMax = scope.track(bnd.CornerMax());
  return {
    min: { x: cMin.X(), y: cMin.Y(), z: cMin.Z() },
    max: { x: cMax.X(), y: cMax.Y(), z: cMax.Z() },
  };
}
