/**
 * Task 3.93 (P1 Stage 3) 3D 視埠草圖輪廓覆蓋層、命中測試與 GPU 資源釋放測試
 * File: FreeWebCad/src/viewport/__tests__/contourRegionOverlay.test.ts
 */

import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  ContourRegionOverlay,
  findHitContourRegion2D,
  intersectRayWithSketchPlane,
} from '../scene/ContourRegionOverlay';
import { resolveSketchContours2D } from '../../utils/contourResolver2D';
import { SKETCH_PLANE_FRONT, createSketchPlane } from '../../utils/sketchPlaneMath';
import type { SketchEntity, SketchLineEntity } from '../../types/sketch';

function makeTGridEntities(): Record<string, SketchEntity> {
  const ents: SketchLineEntity[] = [
    { id: 'b', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false },
    { id: 'r', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 10 }, isConstruction: false },
    { id: 't', type: 'LINE', start: { x: 20, y: 10 }, end: { x: 0, y: 10 }, isConstruction: false },
    { id: 'l', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 0, y: 0 }, isConstruction: false },
    { id: 'mid', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 10, y: 10 }, isConstruction: false },
  ];
  return Object.fromEntries(ents.map((e) => [e.id, e]));
}

function makeBullseyeEntities(): Record<string, SketchEntity> {
  return {
    cOuter: { id: 'cOuter', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 20, isConstruction: false },
    cMid: { id: 'cMid', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10, isConstruction: false },
    cInner: { id: 'cInner', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4, isConstruction: false },
  };
}

describe('Task 3.93: ContourRegionOverlay 2D/3D 拾取與 GPU 資源零洩漏', () => {
  it('1. 2D 區域命中測試支援 T 型多格子與 Bullseye 內孔挖空／深層孤島優先判定', () => {
    const gridRegions = resolveSketchContours2D(makeTGridEntities()).regions;
    expect(gridRegions).toHaveLength(2);
    const left = gridRegions.find((r) => r.interiorPoint.x < 10)!;
    const right = gridRegions.find((r) => r.interiorPoint.x > 10)!;

    expect(findHitContourRegion2D({ x: 5, y: 5 }, gridRegions)?.id).toBe(left.id);
    expect(findHitContourRegion2D({ x: 15, y: 5 }, gridRegions)?.id).toBe(right.id);
    expect(findHitContourRegion2D({ x: 25, y: 5 }, gridRegions)).toBeNull();

    const bullseyeRegions = resolveSketchContours2D(makeBullseyeEntities()).regions;
    expect(bullseyeRegions).toHaveLength(2);
    const annulus = bullseyeRegions.find((r) => r.depth === 0)!;
    const island = bullseyeRegions.find((r) => r.depth === 2)!;

    // 外圓環區命中 annulus；中間空環溝槽區回傳 null；中心孤島優先命中 island (depth=2)
    expect(findHitContourRegion2D({ x: 15, y: 0 }, bullseyeRegions)?.id).toBe(annulus.id);
    expect(findHitContourRegion2D({ x: 7, y: 0 }, bullseyeRegions)).toBeNull();
    expect(findHitContourRegion2D({ x: 1, y: 1 }, bullseyeRegions)?.id).toBe(island.id);
  });

  it('2. 射線與 3D 草圖平面求交（含傾斜 3D 平面）精確還原 2D 座標並完成 raycast 命中', () => {
    const slantedPlane = createSketchPlane(
      { x: 10, y: 20, z: 30 },
      { x: 0, y: 0.6, z: 0.8 },
      { x: 1, y: 0, z: 0 },
      'slanted',
      'SlantedPlane'
    );
    const regions = resolveSketchContours2D(makeTGridEntities()).regions;
    const left = regions.find((r) => r.interiorPoint.x < 10)!;

    const target3D = new THREE.Vector3(
      slantedPlane.origin.x + slantedPlane.xDir.x * 5 + slantedPlane.yDir.x * 5,
      slantedPlane.origin.y + slantedPlane.xDir.y * 5 + slantedPlane.yDir.y * 5,
      slantedPlane.origin.z + slantedPlane.xDir.z * 5 + slantedPlane.yDir.z * 5
    );
    const normal = new THREE.Vector3(
      slantedPlane.normal.x,
      slantedPlane.normal.y,
      slantedPlane.normal.z
    );
    const ray = new THREE.Ray(target3D.clone().addScaledVector(normal, 50), normal.clone().negate());
    const pt2d = intersectRayWithSketchPlane(ray, slantedPlane);
    expect(pt2d).not.toBeNull();
    expect(pt2d!.x).toBeCloseTo(5, 4);
    expect(pt2d!.y).toBeCloseTo(5, 4);

    // 平行於平面的射線應回傳 null
    const parallelRay = new THREE.Ray(
      target3D.clone().addScaledVector(normal, 10),
      new THREE.Vector3(1, 0, 0)
    );
    expect(intersectRayWithSketchPlane(parallelRay, slantedPlane)).toBeNull();

    const scene = new THREE.Scene();
    const overlay = new ContourRegionOverlay(scene);
    overlay.update({
      active: true,
      regions,
      plane: slantedPlane,
      selectedContourIds: [left.id],
      hoveredContourId: null,
    });
    expect(overlay.getEntryCount()).toBe(2);
    expect(overlay.raycast(ray)?.id).toBe(left.id);
    overlay.dispose();
  });

  it('3. Hover/Select 重繪僅切換材質不重建幾何，且 clear / dispose 100% 呼叫 .dispose() 零 VRAM 洩漏', () => {
    const scene = new THREE.Scene();
    const overlay = new ContourRegionOverlay(scene);
    const bullseyeRegions = resolveSketchContours2D(makeBullseyeEntities()).regions;
    const annulus = bullseyeRegions.find((r) => r.depth === 0)!;
    const island = bullseyeRegions.find((r) => r.depth === 2)!;

    overlay.update({
      active: true,
      regions: bullseyeRegions,
      plane: SKETCH_PLANE_FRONT,
      selectedContourIds: [annulus.id],
      hoveredContourId: null,
    });

    const group = overlay.getGroup();
    expect(group.visible).toBe(true);
    expect(group.children.length).toBeGreaterThanOrEqual(5); // 2 fill meshes + 3 border loops

    const geomDisposes: ReturnType<typeof vi.spyOn>[] = [];
    const matDisposes: ReturnType<typeof vi.spyOn>[] = [];
    const firstGeometries: THREE.BufferGeometry[] = [];
    for (const child of group.children) {
      if (child instanceof THREE.Mesh || child instanceof THREE.LineLoop) {
        firstGeometries.push(child.geometry);
        geomDisposes.push(vi.spyOn(child.geometry, 'dispose'));
        if (child.material instanceof THREE.Material) {
          matDisposes.push(vi.spyOn(child.material, 'dispose'));
        }
      }
    }

    // 僅更新 hoveredContourId / selectedContourIds 應重用原有 BufferGeometry（0 次重建/dispose）
    overlay.update({
      active: true,
      regions: bullseyeRegions,
      plane: SKETCH_PLANE_FRONT,
      selectedContourIds: [annulus.id, island.id],
      hoveredContourId: island.id,
    });
    expect(geomDisposes.every((s) => s.mock.calls.length === 0)).toBe(true);
    expect(group.children.length).toBe(firstGeometries.length);

    // 關閉/清除覆蓋層必須 100% 呼叫 geometry.dispose() 與 material.dispose()
    overlay.update({
      active: false,
      regions: bullseyeRegions,
      plane: SKETCH_PLANE_FRONT,
      selectedContourIds: [],
      hoveredContourId: null,
    });

    expect(group.visible).toBe(false);
    expect(group.children).toHaveLength(0);
    expect(overlay.getEntryCount()).toBe(0);
    expect(geomDisposes.every((s) => s.mock.calls.length === 1)).toBe(true);
    expect(matDisposes.every((s) => s.mock.calls.length === 1)).toBe(true);

    overlay.dispose();
    expect(overlay.getGroup().parent).toBeNull();
  });
});
