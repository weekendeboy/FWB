/**
 * 爆炸視圖虛線軌跡線渲染器 (ExplodeTrailRenderer)
 * File: FreeWebCad/src/viewport/ExplodeTrailRenderer.ts
 *
 * 嚴格遵守 Three.js GPU 資源釋放鐵律：更新或 dispose 時釋放所有舊 BufferGeometry 與 Material。
 */

import * as THREE from 'three';
import type { ExplodeTrailSegment } from '../utils/explodedView';

export class ExplodeTrailRenderer {
  public readonly group: THREE.Group;
  private readonly material: THREE.LineDashedMaterial;
  private linesMesh: THREE.LineSegments | null = null;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'AssemblyExplodeTrails';
    this.material = new THREE.LineDashedMaterial({
      color: 0x38bdf8,
      dashSize: 3,
      gapSize: 2,
      transparent: true,
      opacity: 0.78,
      depthTest: true,
    });
  }

  public updateTrails(trails: ExplodeTrailSegment[]): void {
    this.clearGeometry();
    if (trails.length === 0) return;

    const coords: number[] = [];
    for (const trail of trails) {
      for (let i = 0; i < trail.points.length - 1; i++) {
        const a = trail.points[i];
        const b = trail.points[i + 1];
        coords.push(a.x, a.y, a.z, b.x, b.y, b.z);
      }
    }
    if (coords.length === 0) return;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
    const lines = new THREE.LineSegments(geo, this.material);
    lines.computeLineDistances();
    lines.renderOrder = 5;
    this.linesMesh = lines;
    this.group.add(lines);
  }

  public clearGeometry(): void {
    if (this.linesMesh) {
      this.group.remove(this.linesMesh);
      this.linesMesh.geometry.dispose();
      this.linesMesh = null;
    }
  }

  public dispose(): void {
    this.clearGeometry();
    this.material.dispose();
  }
}
