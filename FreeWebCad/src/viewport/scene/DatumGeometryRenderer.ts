/**
 * 3D 視埠參考基準幾何渲染器與射線拾取器 (DatumGeometryRenderer)
 * File: FreeWebCad/src/viewport/scene/DatumGeometryRenderer.ts
 *
 * 規格說明：
 * 1. 基準軸 (DatumLine)：繪製雙點劃線 (THREE.LineDashedMaterial)，預設金色 #f59e0b，選取時高亮藍色 #38bdf8。
 * 2. 基準點 (DatumPoint)：繪製 3D 正交十字星號 (LineSegments + 中心圓點 Points)。
 * 3. 局部座標系 (CoordinateSystem)：繪製紅 (+X)、綠 (+Y)、藍 (+Z) 三色正交小軸與原點球，支援子軸向獨立拾取。
 * 4. 支援隨模型包圍盒自適應縮放尺寸、即時動態預覽 (Live Preview) 與射線拾取 (Raycast)。
 * 5. 嚴格落實 GEMINI.md 鐵律二 GPU 資源釋放規範：所有 BufferGeometry、Material、Texture 100% 安全 Dispose。
 */

import * as THREE from 'three';
import {
  DatumLineFeature,
  DatumPointFeature,
  CoordinateSystemFeature,
} from '../../types/features';
import { Vector3D, Placement, BoundingBox3D } from '../../types/math';

export type DatumGeometryPreviewDef =
  | {
      kind: 'DATUM_LINE';
      origin: Vector3D;
      direction: Vector3D;
      displayLength?: number;
      name?: string;
    }
  | {
      kind: 'DATUM_POINT';
      position: Vector3D;
      name?: string;
    }
  | {
      kind: 'COORDINATE_SYSTEM';
      placement: Placement;
      xDir?: Vector3D;
      yDir?: Vector3D;
      zDir?: Vector3D;
      name?: string;
    }
  | {
      kind: 'HELIX_CURVE';
      points: Vector3D[];
      axisOrigin?: Vector3D;
      axisDirection?: Vector3D;
      height?: number;
      name?: string;
    };

export interface DatumGeometryHitResult {
  featureId: string;
  datumType: 'DATUM_LINE' | 'DATUM_POINT' | 'COORDINATE_SYSTEM';
  subRefId?: string;
  point: THREE.Vector3;
  distance: number;
}

type PreviewListener = (preview: DatumGeometryPreviewDef | null) => void;
const previewListeners = new Set<PreviewListener>();

export function setDatumGeometryPreview(preview: DatumGeometryPreviewDef | null): void {
  previewListeners.forEach((listener) => {
    try {
      listener(preview);
    } catch (err) {
      console.warn('Error in datum geometry preview listener:', err);
    }
  });
}

export function subscribeDatumGeometryPreview(listener: PreviewListener): () => void {
  previewListeners.add(listener);
  return () => {
    previewListeners.delete(listener);
  };
}

function disposeGroupResources(group: THREE.Group): void {
  group.traverse((child) => {
    if (
      child instanceof THREE.Mesh ||
      child instanceof THREE.Line ||
      child instanceof THREE.LineSegments ||
      child instanceof THREE.Points
    ) {
      if (child.geometry) {
        child.geometry.dispose();
      }
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => m.dispose());
      } else if (child.material) {
        child.material.dispose();
      }
    } else if (child instanceof THREE.Sprite) {
      if (child.geometry) {
        child.geometry.dispose();
      }
      if (child.material) {
        if (child.material.map) {
          child.material.map.dispose();
        }
        child.material.dispose();
      }
    }
  });
}

function createLabelSprite(text: string, colorHex: string): THREE.Sprite | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = 'bold 22px "Segoe UI", -apple-system, BlinkMacSystemFont, Arial, sans-serif';
  ctx.fillStyle = colorHex;
  ctx.fillText(text, 8, 38);

  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;

  const mat = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    depthTest: true,
  });

  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(20, 5, 1);
  return sprite;
}

function normalizeThreeVec(v: Vector3D): THREE.Vector3 {
  const tv = new THREE.Vector3(v.x, v.y, v.z);
  if (tv.lengthSq() < 1e-12) {
    return new THREE.Vector3(0, 1, 0);
  }
  return tv.normalize();
}

function createDatumLineObject(
  origin: Vector3D,
  direction: Vector3D,
  length: number,
  featureId: string,
  name?: string,
  isPreview = false
): { group: THREE.Group; line: THREE.Line } {
  const group = new THREE.Group();
  const dir = normalizeThreeVec(direction);
  const half = Math.max(10, length) / 2;
  const orig = new THREE.Vector3(origin.x, origin.y, origin.z);
  const p1 = orig.clone().addScaledVector(dir, -half);
  const p2 = orig.clone().addScaledVector(dir, half);

  const geom = new THREE.BufferGeometry().setFromPoints([p1, p2]);
  const mat = new THREE.LineDashedMaterial({
    color: isPreview ? 0xfbbf24 : 0xf59e0b,
    dashSize: 6,
    gapSize: 3,
    transparent: true,
    opacity: isPreview ? 0.95 : 0.9,
    depthWrite: false,
  });

  const line = new THREE.Line(geom, mat);
  line.computeLineDistances();
  line.userData = {
    featureId,
    datumType: 'DATUM_LINE',
    subRefId: featureId,
  };
  group.add(line);

  if (name) {
    const sprite = createLabelSprite(name, isPreview ? '#fde047' : '#f59e0b');
    if (sprite) {
      sprite.position.copy(p2).addScaledVector(dir, 4);
      group.add(sprite);
    }
  }

  return { group, line };
}

function createDatumPointObject(
  position: Vector3D,
  armSize: number,
  featureId: string,
  name?: string,
  isPreview = false
): { group: THREE.Group; cross: THREE.LineSegments; dot: THREE.Points } {
  const group = new THREE.Group();
  group.position.set(position.x, position.y, position.z);

  const vertices = new Float32Array([
    -armSize, 0, 0, armSize, 0, 0,
    0, -armSize, 0, 0, armSize, 0,
    0, 0, -armSize, 0, 0, armSize,
  ]);
  const crossGeom = new THREE.BufferGeometry();
  crossGeom.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  const crossMat = new THREE.LineBasicMaterial({
    color: isPreview ? 0xfde047 : 0xf59e0b,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });
  const cross = new THREE.LineSegments(crossGeom, crossMat);
  cross.userData = {
    featureId,
    datumType: 'DATUM_POINT',
    subRefId: featureId,
  };
  group.add(cross);

  const dotGeom = new THREE.BufferGeometry();
  dotGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0]), 3));
  const dotMat = new THREE.PointsMaterial({
    color: isPreview ? 0xfbbf24 : 0xf59e0b,
    size: 7,
    sizeAttenuation: false,
    depthWrite: false,
  });
  const dot = new THREE.Points(dotGeom, dotMat);
  dot.userData = {
    featureId,
    datumType: 'DATUM_POINT',
    subRefId: featureId,
  };
  group.add(dot);

  if (name) {
    const sprite = createLabelSprite(name, isPreview ? '#fde047' : '#fbbf24');
    if (sprite) {
      sprite.position.set(armSize + 4, armSize + 2, 0);
      group.add(sprite);
    }
  }

  return { group, cross, dot };
}

function createCoordSystemObject(
  placement: Placement,
  axisLen: number,
  featureId: string,
  axes?: { xDir?: Vector3D; yDir?: Vector3D; zDir?: Vector3D },
  name?: string,
  isPreview = false
): {
  group: THREE.Group;
  originMesh: THREE.Mesh;
  axisObjects: Array<{ axis: 'X' | 'Y' | 'Z'; line: THREE.Line; cone: THREE.Mesh; defaultColor: number }>;
} {
  const group = new THREE.Group();
  group.position.set(placement.position.x, placement.position.y, placement.position.z);

  const quat = new THREE.Quaternion(
    placement.rotation.x,
    placement.rotation.y,
    placement.rotation.z,
    placement.rotation.w
  );

  const xVec = axes?.xDir
    ? normalizeThreeVec(axes.xDir)
    : new THREE.Vector3(1, 0, 0).applyQuaternion(quat).normalize();
  const yVec = axes?.yDir
    ? normalizeThreeVec(axes.yDir)
    : new THREE.Vector3(0, 1, 0).applyQuaternion(quat).normalize();
  const zVec = axes?.zDir
    ? normalizeThreeVec(axes.zDir)
    : new THREE.Vector3(0, 0, 1).applyQuaternion(quat).normalize();

  const originRadius = Math.max(1.2, axisLen * 0.08);
  const originGeom = new THREE.SphereGeometry(originRadius, 12, 12);
  const originMat = new THREE.MeshBasicMaterial({
    color: isPreview ? 0xfde047 : 0xe2e8f0,
    transparent: true,
    opacity: isPreview ? 0.85 : 0.95,
  });
  const originMesh = new THREE.Mesh(originGeom, originMat);
  originMesh.userData = {
    featureId,
    datumType: 'COORDINATE_SYSTEM',
    subRefId: featureId,
  };
  group.add(originMesh);

  const axisDefs: Array<{ axis: 'X' | 'Y' | 'Z'; dir: THREE.Vector3; color: number }> = [
    { axis: 'X', dir: xVec, color: 0xef4444 },
    { axis: 'Y', dir: yVec, color: 0x22c55e },
    { axis: 'Z', dir: zVec, color: 0x3b82f6 },
  ];

  const axisObjects: Array<{
    axis: 'X' | 'Y' | 'Z';
    line: THREE.Line;
    cone: THREE.Mesh;
    defaultColor: number;
  }> = [];

  const upAxis = new THREE.Vector3(0, 1, 0);
  const coneHeight = Math.max(3, axisLen * 0.22);
  const coneRadius = Math.max(1.0, axisLen * 0.075);

  for (const def of axisDefs) {
    const endPt = def.dir.clone().multiplyScalar(axisLen);
    const lineGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), endPt]);
    const lineMat = new THREE.LineBasicMaterial({
      color: def.color,
      transparent: true,
      opacity: isPreview ? 0.85 : 1.0,
      depthWrite: false,
    });
    const line = new THREE.Line(lineGeom, lineMat);
    line.userData = {
      featureId,
      datumType: 'COORDINATE_SYSTEM',
      subRefId: `${featureId}:${def.axis}`,
    };
    group.add(line);

    const coneGeom = new THREE.ConeGeometry(coneRadius, coneHeight, 10);
    const coneMat = new THREE.MeshBasicMaterial({
      color: def.color,
      transparent: true,
      opacity: isPreview ? 0.85 : 1.0,
    });
    const cone = new THREE.Mesh(coneGeom, coneMat);
    cone.position.copy(endPt);
    cone.quaternion.setFromUnitVectors(upAxis, def.dir);
    cone.userData = {
      featureId,
      datumType: 'COORDINATE_SYSTEM',
      subRefId: `${featureId}:${def.axis}`,
    };
    group.add(cone);

    axisObjects.push({ axis: def.axis, line, cone, defaultColor: def.color });
  }

  if (name) {
    const sprite = createLabelSprite(name, isPreview ? '#fde047' : '#94a3b8');
    if (sprite) {
      sprite.position.set(axisLen * 0.3, axisLen * 0.3, 0);
      group.add(sprite);
    }
  }

  return { group, originMesh, axisObjects };
}

export class DatumGeometryRenderer {
  private scene: THREE.Scene;
  private rootGroup = new THREE.Group();
  private axesGroup = new THREE.Group();
  private pointsGroup = new THREE.Group();
  private coordSystemsGroup = new THREE.Group();
  private previewGroup = new THREE.Group();

  private lineMap = new Map<string, { group: THREE.Group; line: THREE.Line }>();
  private pointMap = new Map<string, { group: THREE.Group; cross: THREE.LineSegments; dot: THREE.Points }>();
  private csMap = new Map<
    string,
    {
      group: THREE.Group;
      originMesh: THREE.Mesh;
      axisObjects: Array<{ axis: 'X' | 'Y' | 'Z'; line: THREE.Line; cone: THREE.Mesh; defaultColor: number }>;
    }
  >();

  private selectedIds = new Set<string>();
  private hoveredId: string | null = null;
  private currentAdaptiveSize = 100;
  private unsubscribePreview: (() => void) | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.rootGroup.name = 'DatumGeometryRenderer_Root';
    this.axesGroup.name = 'DatumGeometryRenderer_Axes';
    this.pointsGroup.name = 'DatumGeometryRenderer_Points';
    this.coordSystemsGroup.name = 'DatumGeometryRenderer_CoordSystems';
    this.previewGroup.name = 'DatumGeometryRenderer_Preview';

    this.rootGroup.add(this.axesGroup);
    this.rootGroup.add(this.pointsGroup);
    this.rootGroup.add(this.coordSystemsGroup);
    this.rootGroup.add(this.previewGroup);
    this.scene.add(this.rootGroup);

    this.unsubscribePreview = subscribeDatumGeometryPreview((preview) => {
      this.updatePreview(preview);
    });
  }

  public computeAdaptiveSize(boundingBox?: BoundingBox3D | null): number {
    if (!boundingBox) return 100;
    const dx = Math.abs(boundingBox.max.x - boundingBox.min.x);
    const dy = Math.abs(boundingBox.max.y - boundingBox.min.y);
    const dz = Math.abs(boundingBox.max.z - boundingBox.min.z);
    const maxDim = Math.max(dx, dy, dz);
    if (maxDim > 10) {
      return Math.max(100, Math.round(maxDim * 1.25));
    }
    return 100;
  }

  private applyAppearance(): void {
    for (const [id, entry] of this.lineMap.entries()) {
      const mat = entry.line.material as THREE.LineDashedMaterial;
      const isSelected = this.selectedIds.has(id);
      const isHovered = this.hoveredId === id;
      if (isSelected) {
        mat.color.setHex(0x38bdf8);
        mat.opacity = 1.0;
      } else if (isHovered) {
        mat.color.setHex(0xfde047);
        mat.opacity = 1.0;
      } else {
        mat.color.setHex(0xf59e0b);
        mat.opacity = 0.9;
      }
    }

    for (const [id, entry] of this.pointMap.entries()) {
      const crossMat = entry.cross.material as THREE.LineBasicMaterial;
      const dotMat = entry.dot.material as THREE.PointsMaterial;
      const isSelected = this.selectedIds.has(id);
      const isHovered = this.hoveredId === id;
      const hex = isSelected ? 0x38bdf8 : isHovered ? 0xfde047 : 0xf59e0b;
      crossMat.color.setHex(hex);
      dotMat.color.setHex(hex);
    }

    for (const [id, entry] of this.csMap.entries()) {
      const isWholeSelected = this.selectedIds.has(id);
      const isHovered = this.hoveredId === id || this.hoveredId?.startsWith(`${id}:`);
      const originMat = entry.originMesh.material as THREE.MeshBasicMaterial;
      originMat.color.setHex(isWholeSelected ? 0x38bdf8 : isHovered ? 0xfde047 : 0xe2e8f0);

      for (const axObj of entry.axisObjects) {
        const subRef = `${id}:${axObj.axis}`;
        const isAxisSelected = isWholeSelected || this.selectedIds.has(subRef);
        const isAxisHovered = this.hoveredId === subRef;
        const hex = isAxisSelected
          ? 0x38bdf8
          : isAxisHovered
          ? 0xfde047
          : axObj.defaultColor;
        (axObj.line.material as THREE.LineBasicMaterial).color.setHex(hex);
        (axObj.cone.material as THREE.MeshBasicMaterial).color.setHex(hex);
      }
    }
  }

  public setSelectedIds(ids: string[]): void {
    this.selectedIds = new Set(ids);
    this.applyAppearance();
  }

  public setHoveredId(id: string | null): void {
    if (this.hoveredId === id) return;
    this.hoveredId = id;
    this.applyAppearance();
  }

  public updateGeometries(params: {
    lines: DatumLineFeature[];
    points: DatumPointFeature[];
    coordSystems: CoordinateSystemFeature[];
    visibleAxes?: boolean;
    visiblePoints?: boolean;
    visibleCoordSystems?: boolean;
    boundingBox?: BoundingBox3D | null;
  }): void {
    const {
      lines,
      points,
      coordSystems,
      visibleAxes = true,
      visiblePoints = true,
      visibleCoordSystems = true,
      boundingBox,
    } = params;

    this.currentAdaptiveSize = this.computeAdaptiveSize(boundingBox);

    // 1. 基準軸 (DatumLine)
    this.axesGroup.visible = visibleAxes;
    for (const entry of this.lineMap.values()) {
      this.axesGroup.remove(entry.group);
      disposeGroupResources(entry.group);
    }
    this.lineMap.clear();
    if (visibleAxes) {
      for (const dl of lines) {
        if (!(dl.isVisible ?? true) || dl.isSuppressed) continue;
        const len = dl.displayLength ?? this.currentAdaptiveSize;
        const built = createDatumLineObject(dl.origin, dl.direction, len, dl.id, dl.name, false);
        this.axesGroup.add(built.group);
        this.lineMap.set(dl.id, built);
      }
    }

    // 2. 基準點 (DatumPoint)
    this.pointsGroup.visible = visiblePoints;
    for (const entry of this.pointMap.values()) {
      this.pointsGroup.remove(entry.group);
      disposeGroupResources(entry.group);
    }
    this.pointMap.clear();
    if (visiblePoints) {
      const armSize = Math.max(4, this.currentAdaptiveSize * 0.045);
      for (const dpt of points) {
        if (!(dpt.isVisible ?? true) || dpt.isSuppressed) continue;
        const built = createDatumPointObject(dpt.position, armSize, dpt.id, dpt.name, false);
        this.pointsGroup.add(built.group);
        this.pointMap.set(dpt.id, built);
      }
    }

    // 3. 局部座標系 (CoordinateSystem)
    this.coordSystemsGroup.visible = visibleCoordSystems;
    for (const entry of this.csMap.values()) {
      this.coordSystemsGroup.remove(entry.group);
      disposeGroupResources(entry.group);
    }
    this.csMap.clear();
    if (visibleCoordSystems) {
      const axisLen = Math.max(18, this.currentAdaptiveSize * 0.25);
      for (const cs of coordSystems) {
        if (!(cs.isVisible ?? true) || cs.isSuppressed) continue;
        const built = createCoordSystemObject(
          cs.placement,
          axisLen,
          cs.id,
          { xDir: cs.xDir, yDir: cs.yDir, zDir: cs.zDir },
          cs.name,
          false
        );
        this.coordSystemsGroup.add(built.group);
        this.csMap.set(cs.id, built);
      }
    }

    this.applyAppearance();
  }

  public updatePreview(preview: DatumGeometryPreviewDef | null): void {
    while (this.previewGroup.children.length > 0) {
      const child = this.previewGroup.children[0];
      this.previewGroup.remove(child);
      if (child instanceof THREE.Group) {
        disposeGroupResources(child);
      }
    }

    if (!preview) return;

    if (preview.kind === 'DATUM_LINE') {
      const len = preview.displayLength ?? this.currentAdaptiveSize;
      const { group } = createDatumLineObject(
        preview.origin,
        preview.direction,
        len,
        'preview-datum-line',
        preview.name,
        true
      );
      this.previewGroup.add(group);
    } else if (preview.kind === 'DATUM_POINT') {
      const armSize = Math.max(4, this.currentAdaptiveSize * 0.045);
      const { group } = createDatumPointObject(
        preview.position,
        armSize,
        'preview-datum-point',
        preview.name,
        true
      );
      this.previewGroup.add(group);
    } else if (preview.kind === 'COORDINATE_SYSTEM') {
      const axisLen = Math.max(18, this.currentAdaptiveSize * 0.25);
      const { group } = createCoordSystemObject(
        preview.placement,
        axisLen,
        'preview-coord-system',
        { xDir: preview.xDir, yDir: preview.yDir, zDir: preview.zDir },
        preview.name,
        true
      );
      this.previewGroup.add(group);
    } else if (preview.kind === 'HELIX_CURVE') {
      const group = new THREE.Group();
      if (preview.points.length >= 2) {
        const pts = preview.points.map((p) => new THREE.Vector3(p.x, p.y, p.z));
        const geom = new THREE.BufferGeometry().setFromPoints(pts);
        const mat = new THREE.LineDashedMaterial({
          color: 0x14b8a6,
          dashSize: 3,
          gapSize: 1.5,
          transparent: true,
          opacity: 0.95,
          depthWrite: false,
        });
        const line = new THREE.Line(geom, mat);
        line.computeLineDistances();
        group.add(line);

        // 起點切向小箭頭指示
        const p0 = pts[0];
        const p1 = pts[1];
        const tanDir = new THREE.Vector3().subVectors(p1, p0);
        if (tanDir.lengthSq() > 1e-8) {
          tanDir.normalize();
          const arrowLen = Math.max(2, Math.min(8, p0.distanceTo(p1) * 4));
          const arrow = new THREE.ArrowHelper(tanDir, p0, arrowLen, 0x2dd4bf, arrowLen * 0.4, arrowLen * 0.25);
          group.add(arrow);
        }
      }
      if (preview.axisOrigin && preview.axisDirection) {
        const axLen = Math.max(10, (preview.height ?? 20) + 4);
        const axMid = {
          x: preview.axisOrigin.x + preview.axisDirection.x * ((preview.height ?? 20) * 0.5),
          y: preview.axisOrigin.y + preview.axisDirection.y * ((preview.height ?? 20) * 0.5),
          z: preview.axisOrigin.z + preview.axisDirection.z * ((preview.height ?? 20) * 0.5),
        };
        const { group: axGroup } = createDatumLineObject(
          axMid,
          preview.axisDirection,
          axLen,
          'preview-helix-axis',
          preview.name,
          true
        );
        group.add(axGroup);
      }
      this.previewGroup.add(group);
    }
  }

  public raycast(
    raycaster: THREE.Raycaster,
    lineThreshold = 3.0,
    pointThreshold = 4.0
  ): DatumGeometryHitResult | null {
    this.rootGroup.updateMatrixWorld(true);

    const prevLineThreshold = raycaster.params.Line?.threshold ?? 1;
    const prevPointsThreshold = raycaster.params.Points?.threshold ?? 1;
    raycaster.params.Line = { threshold: lineThreshold };
    raycaster.params.Points = { threshold: pointThreshold };

    try {
      const hits: DatumGeometryHitResult[] = [];

      if (this.pointsGroup.visible) {
        for (const [id, entry] of this.pointMap.entries()) {
          const targets: THREE.Object3D[] = [entry.dot, entry.cross];
          const intersects = raycaster.intersectObjects(targets, false);
          if (intersects.length > 0) {
            hits.push({
              featureId: id,
              datumType: 'DATUM_POINT',
              subRefId: id,
              point: intersects[0].point.clone(),
              distance: intersects[0].distance,
            });
          }
        }
      }

      if (this.coordSystemsGroup.visible) {
        for (const [id, entry] of this.csMap.entries()) {
          const targets: THREE.Object3D[] = [entry.originMesh];
          for (const axObj of entry.axisObjects) {
            targets.push(axObj.cone, axObj.line);
          }
          const intersects = raycaster.intersectObjects(targets, false);
          if (intersects.length > 0) {
            const first = intersects[0];
            const subRefId =
              typeof first.object.userData?.subRefId === 'string'
                ? first.object.userData.subRefId
                : id;
            hits.push({
              featureId: id,
              datumType: 'COORDINATE_SYSTEM',
              subRefId,
              point: first.point.clone(),
              distance: first.distance,
            });
          }
        }
      }

      if (this.axesGroup.visible) {
        for (const [id, entry] of this.lineMap.entries()) {
          const intersects = raycaster.intersectObject(entry.line, false);
          if (intersects.length > 0) {
            hits.push({
              featureId: id,
              datumType: 'DATUM_LINE',
              subRefId: id,
              point: intersects[0].point.clone(),
              distance: intersects[0].distance,
            });
          }
        }
      }

      if (hits.length === 0) return null;
      hits.sort((a, b) => a.distance - b.distance);
      return hits[0];
    } finally {
      raycaster.params.Line = { threshold: prevLineThreshold };
      raycaster.params.Points = { threshold: prevPointsThreshold };
    }
  }

  public getRootGroup(): THREE.Group {
    return this.rootGroup;
  }

  public dispose(): void {
    if (this.unsubscribePreview) {
      this.unsubscribePreview();
      this.unsubscribePreview = null;
    }

    for (const entry of this.lineMap.values()) {
      this.axesGroup.remove(entry.group);
      disposeGroupResources(entry.group);
    }
    this.lineMap.clear();

    for (const entry of this.pointMap.values()) {
      this.pointsGroup.remove(entry.group);
      disposeGroupResources(entry.group);
    }
    this.pointMap.clear();

    for (const entry of this.csMap.values()) {
      this.coordSystemsGroup.remove(entry.group);
      disposeGroupResources(entry.group);
    }
    this.csMap.clear();

    this.updatePreview(null);
    this.scene.remove(this.rootGroup);
  }
}
