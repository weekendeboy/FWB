/**
 * 3D 視埠共用草圖閉合輪廓區域覆蓋層與 2D/3D 拾取命中測試器
 * File: FreeWebCad/src/viewport/scene/ContourRegionOverlay.ts
 *
 * 職責：
 * 1. 於目標草圖平面繪製各 ContourRegion 半透明填充多邊形（含 innerPolygons 內孔挖空）與輪廓邊線。
 * 2. 提供 60 FPS 零 Worker 延遲之射線平面求交（intersectRayWithSketchPlane）與 Bullseye 深度優先
 *    點內判定（findHitContourRegion2D）。
 * 3. 嚴格遵守 GEMINI.md 鐵律二與鐵律三：所有 ShapeGeometry / BufferGeometry / Material 100% 釋放，
 *    主執行緒零 opencascade.js 引用。
 */

import * as THREE from 'three';
import type { ContourRegion, Point2D } from '../../types/sketch';
import {
  project3Dto2D,
  type SketchPlaneDefinition,
} from '../../utils/sketchPlaneMath';
import { isPointInPolygon } from '../../workers/cad/operations/wireFaceNesting';

export interface ContourRegionOverlayUpdateParams {
  active: boolean;
  regions: readonly ContourRegion[];
  plane: SketchPlaneDefinition | null;
  selectedContourIds: readonly string[];
  hoveredContourId: string | null;
}

interface RegionVisualEntry {
  region: ContourRegion;
  fillMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  fillMaterial: THREE.MeshBasicMaterial;
  borderMaterials: THREE.LineBasicMaterial[];
  geometries: THREE.BufferGeometry[];
}

const REGION_STYLE = {
  selectedHovered: { fillColor: 0x60a5fa, fillOpacity: 0.56, borderColor: 0xffffff, borderOpacity: 0.98 },
  selected: { fillColor: 0x38bdf8, fillOpacity: 0.44, borderColor: 0x7dd3fc, borderOpacity: 0.95 },
  hovered: { fillColor: 0x22d3ee, fillOpacity: 0.34, borderColor: 0x22d3ee, borderOpacity: 0.95 },
  idle: { fillColor: 0x93c5fd, fillOpacity: 0.14, borderColor: 0x60a5fa, borderOpacity: 0.65 },
} as const;

/**
 * 依 Bullseye 巢狀深度（深層孤島優先於外層圓環）於 2D 草圖平面進行點內與挖空判定
 */
export function findHitContourRegion2D(
  point2D: Point2D,
  regions: readonly ContourRegion[]
): ContourRegion | null {
  if (regions.length === 0) return null;

  const sortedByDepthDesc = [...regions].sort((a, b) => b.depth - a.depth);
  for (const region of sortedByDepthDesc) {
    if (
      point2D.x < region.bbox.minX - 1e-4 ||
      point2D.x > region.bbox.maxX + 1e-4 ||
      point2D.y < region.bbox.minY - 1e-4 ||
      point2D.y > region.bbox.maxY + 1e-4
    ) {
      continue;
    }
    if (!isPointInPolygon(point2D, region.outerPolygon)) {
      continue;
    }
    const insideHole = region.innerPolygons.some((holePoly) =>
      isPointInPolygon(point2D, holePoly)
    );
    if (!insideHole) {
      return region;
    }
  }
  return null;
}

/**
 * 計算 Three.js 射線與指定草圖定義平面的 2D 交點座標
 */
export function intersectRayWithSketchPlane(
  ray: THREE.Ray,
  plane: SketchPlaneDefinition
): Point2D | null {
  const normal = new THREE.Vector3(plane.normal.x, plane.normal.y, plane.normal.z);
  const lenSq = normal.lengthSq();
  if (lenSq <= 1e-12) return null;
  normal.multiplyScalar(1 / Math.sqrt(lenSq));

  const origin = new THREE.Vector3(plane.origin.x, plane.origin.y, plane.origin.z);
  const threePlane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
  const hitPoint = new THREE.Vector3();
  const hit = ray.intersectPlane(threePlane, hitPoint);
  if (!hit) return null;

  return project3Dto2D({ x: hit.x, y: hit.y, z: hit.z }, plane);
}

function createPolygonShape(region: ContourRegion): THREE.Shape | null {
  if (region.outerPolygon.length < 3) return null;
  const shape = new THREE.Shape();
  shape.moveTo(region.outerPolygon[0].x, region.outerPolygon[0].y);
  for (let i = 1; i < region.outerPolygon.length; i++) {
    shape.lineTo(region.outerPolygon[i].x, region.outerPolygon[i].y);
  }
  shape.closePath();

  for (const holePoly of region.innerPolygons) {
    if (holePoly.length < 3) continue;
    const hole = new THREE.Path();
    hole.moveTo(holePoly[0].x, holePoly[0].y);
    for (let i = 1; i < holePoly.length; i++) {
      hole.lineTo(holePoly[i].x, holePoly[i].y);
    }
    hole.closePath();
    shape.holes.push(hole);
  }

  return shape;
}

function buildPlaneTransformMatrix(
  plane: SketchPlaneDefinition,
  normalOffset: number
): THREE.Matrix4 {
  const xAxis = new THREE.Vector3(plane.xDir.x, plane.xDir.y, plane.xDir.z).normalize();
  const nAxis = new THREE.Vector3(plane.normal.x, plane.normal.y, plane.normal.z).normalize();
  const yAxis = new THREE.Vector3().crossVectors(nAxis, xAxis).normalize();
  if (yAxis.lengthSq() <= 1e-10) {
    yAxis.set(plane.yDir.x, plane.yDir.y, plane.yDir.z).normalize();
  }

  const pos = new THREE.Vector3(
    plane.origin.x + nAxis.x * normalOffset,
    plane.origin.y + nAxis.y * normalOffset,
    plane.origin.z + nAxis.z * normalOffset
  );

  const mat = new THREE.Matrix4();
  mat.makeBasis(xAxis, yAxis, nAxis);
  mat.setPosition(pos);
  return mat;
}

function buildGeometrySignature(
  regions: readonly ContourRegion[],
  plane: SketchPlaneDefinition
): string {
  const regionSig = regions
    .map((r) => `${r.id}:${r.outerPolygon.length}:${r.innerPolygons.length}:${r.area.toFixed(3)}`)
    .join('|');
  const pSig = [
    plane.origin.x,
    plane.origin.y,
    plane.origin.z,
    plane.normal.x,
    plane.normal.y,
    plane.normal.z,
    plane.xDir.x,
    plane.xDir.y,
    plane.xDir.z,
  ]
    .map((n) => n.toFixed(4))
    .join(',');
  return `${pSig}::${regionSig}`;
}

function createLoopLineGeometry(
  poly: readonly Point2D[],
  transform: THREE.Matrix4
): THREE.BufferGeometry {
  const positions = new Float32Array(poly.length * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < poly.length; i++) {
    v.set(poly[i].x, poly[i].y, 0).applyMatrix4(transform);
    positions[i * 3] = v.x;
    positions[i * 3 + 1] = v.y;
    positions[i * 3 + 2] = v.z;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geom;
}

export class ContourRegionOverlay {
  private readonly scene: THREE.Scene;
  private readonly group: THREE.Group;
  private entries: RegionVisualEntry[] = [];
  private active = false;
  private plane: SketchPlaneDefinition | null = null;
  private regions: readonly ContourRegion[] = [];
  private lastGeomSignature = '';

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'contour-region-overlay';
    this.group.visible = false;
    this.group.renderOrder = 25;
    this.scene.add(this.group);
  }

  public getGroup(): THREE.Group {
    return this.group;
  }

  public getEntryCount(): number {
    return this.entries.length;
  }

  public update(params: ContourRegionOverlayUpdateParams): void {
    const { active, regions, plane, selectedContourIds, hoveredContourId } = params;
    if (!active || !plane || regions.length === 0) {
      this.clear();
      return;
    }

    const nextSig = buildGeometrySignature(regions, plane);
    this.active = true;
    this.plane = plane;
    this.regions = regions;
    this.group.visible = true;

    if (nextSig !== this.lastGeomSignature) {
      this.rebuildMeshes(regions, plane, nextSig);
    }

    const selectedSet = new Set(selectedContourIds);
    for (const entry of this.entries) {
      const isSelected = selectedSet.has(entry.region.id);
      const isHovered = hoveredContourId === entry.region.id;
      const palette = isSelected && isHovered
        ? REGION_STYLE.selectedHovered
        : isSelected
        ? REGION_STYLE.selected
        : isHovered
        ? REGION_STYLE.hovered
        : REGION_STYLE.idle;

      entry.fillMaterial.color.setHex(palette.fillColor);
      entry.fillMaterial.opacity = palette.fillOpacity;
      entry.fillMaterial.needsUpdate = true;

      for (const bMat of entry.borderMaterials) {
        bMat.color.setHex(palette.borderColor);
        bMat.opacity = palette.borderOpacity;
        bMat.needsUpdate = true;
      }
      entry.fillMesh.renderOrder = isSelected || isHovered ? 27 : 25;
    }
  }

  public raycast(ray: THREE.Ray): ContourRegion | null {
    if (!this.active || !this.plane || this.regions.length === 0) {
      return null;
    }
    const pt2d = intersectRayWithSketchPlane(ray, this.plane);
    if (!pt2d) return null;
    return findHitContourRegion2D(pt2d, this.regions);
  }

  public clear(): void {
    for (const entry of this.entries) {
      for (const g of entry.geometries) {
        g.dispose();
      }
      entry.fillMaterial.dispose();
      for (const bMat of entry.borderMaterials) {
        bMat.dispose();
      }
    }
    this.entries = [];
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[this.group.children.length - 1]);
    }
    this.active = false;
    this.plane = null;
    this.regions = [];
    this.lastGeomSignature = '';
    this.group.visible = false;
  }

  public dispose(): void {
    this.clear();
    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
  }

  private rebuildMeshes(
    regions: readonly ContourRegion[],
    plane: SketchPlaneDefinition,
    signature: string
  ): void {
    this.clear();
    this.active = true;
    this.plane = plane;
    this.regions = regions;
    this.group.visible = true;
    this.lastGeomSignature = signature;

    const fillMatrix = buildPlaneTransformMatrix(plane, 0.06);
    const borderMatrix = buildPlaneTransformMatrix(plane, 0.09);

    for (const region of regions) {
      const shape = createPolygonShape(region);
      if (!shape) continue;

      const shapeGeom = new THREE.ShapeGeometry(shape);
      shapeGeom.applyMatrix4(fillMatrix);
      shapeGeom.computeBoundingBox();
      shapeGeom.computeBoundingSphere();

      const fillMaterial = new THREE.MeshBasicMaterial({
        color: REGION_STYLE.idle.fillColor,
        transparent: true,
        opacity: REGION_STYLE.idle.fillOpacity,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });

      const fillMesh = new THREE.Mesh(shapeGeom, fillMaterial);
      fillMesh.name = `contour-region-fill-${region.id}`;
      fillMesh.userData = { contourRegionId: region.id };
      this.group.add(fillMesh);

      const geometries: THREE.BufferGeometry[] = [shapeGeom];
      const borderMaterials: THREE.LineBasicMaterial[] = [];

      const loops: readonly Point2D[][] = [region.outerPolygon, ...region.innerPolygons];
      for (const loop of loops) {
        if (loop.length < 3) continue;
        const lineGeom = createLoopLineGeometry(loop, borderMatrix);
        const lineMat = new THREE.LineBasicMaterial({
          color: REGION_STYLE.idle.borderColor,
          transparent: true,
          opacity: REGION_STYLE.idle.borderOpacity,
          depthTest: false,
        });
        const lineLoop = new THREE.LineLoop(lineGeom, lineMat);
        lineLoop.name = `contour-region-border-${region.id}`;
        lineLoop.renderOrder = 28;
        this.group.add(lineLoop);
        geometries.push(lineGeom);
        borderMaterials.push(lineMat);
      }

      this.entries.push({
        region,
        fillMesh,
        fillMaterial,
        borderMaterials,
        geometries,
      });
    }
  }
}
