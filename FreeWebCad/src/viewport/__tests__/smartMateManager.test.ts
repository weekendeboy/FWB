import { describe, it, expect } from 'vitest';
import { SmartMateManager } from '../SmartMateManager';
import type { AssemblyDatumKind, SmartMateCandidate } from '../../types/assembly';

function cand(
  kind: AssemblyDatumKind,
  origin: [number, number, number] = [0, 0, 0],
  dir?: [number, number, number],
  hasAdjPlane = false
): SmartMateCandidate {
  const direction = dir ? { x: dir[0], y: dir[1], z: dir[2] } : undefined;
  return {
    datum: {
      id: `d-${kind}`,
      subType: kind === 'VERTEX' || kind === 'DATUM_POINT' ? 'VERTEX' : kind === 'LINE' || kind === 'CIRCLE' || kind === 'DATUM_AXIS' ? 'EDGE' : 'FACE',
      kind,
      localIndex: 0,
      origin: { x: origin[0], y: origin[1], z: origin[2] },
      direction,
      areaOrLength: 100,
      adjacentPlaneNormal: hasAdjPlane ? { x: 0, y: 1, z: 0 } : undefined,
      subShapeRef: {
        persistentId: `p:${kind}:0`,
        sourceFeatureId: 'p',
        subType: 'FACE',
        localIndex: 0,
        fingerprint: {
          areaOrLength: 100,
          centroid: { x: origin[0], y: origin[1], z: origin[2] },
          normalOrDirection: direction,
          adjacentSubShapeHashes: [],
        },
      },
    },
    worldOrigin: { x: origin[0], y: origin[1], z: origin[2] },
    worldDirection: direction,
  };
}

describe('Task 4.4: SmartMate 8x8 Decision Matrix', () => {
  it('recommends exact primary mate for all core symmetric pairs', () => {
    expect(SmartMateManager.recommend(cand('PLANE', [0, 0, 0], [0, 1, 0]), cand('PLANE', [0, 10, 0], [0, 1, 0])).primary).toBe('COINCIDENT');
    expect(SmartMateManager.recommend(cand('PLANE', [0, 0, 0], [0, 1, 0]), cand('DATUM_PLANE', [0, 5, 0], [0, 1, 0])).primary).toBe('COINCIDENT');
    expect(SmartMateManager.recommend(cand('PLANE', [0, 0, 0], [0, 1, 0]), cand('CYLINDER', [0, 5, 0], [1, 0, 0])).primary).toBe('TANGENT');
    expect(SmartMateManager.recommend(cand('PLANE', [0, 0, 0], [0, 1, 0]), cand('CYLINDER', [0, 5, 0], [1, 0, 0])).useTempAxisForSecondary).toBe(true);
    expect(SmartMateManager.recommend(cand('CYLINDER', [0, 0, 0], [0, 1, 0]), cand('CYLINDER', [10, 0, 0], [0, 1, 0])).primary).toBe('CONCENTRIC');
    expect(SmartMateManager.recommend(cand('CONE', [0, 0, 0], [0, 1, 0]), cand('CYLINDER', [0, 0, 0], [0, 1, 0])).primary).toBe('CONCENTRIC');
    expect(SmartMateManager.recommend(cand('SPHERE', [0, 0, 0]), cand('PLANE', [0, 5, 0], [0, 1, 0])).primary).toBe('TANGENT');
    expect(SmartMateManager.recommend(cand('SPHERE', [0, 0, 0]), cand('SPHERE', [10, 0, 0])).primary).toBe('CONCENTRIC');
    expect(SmartMateManager.recommend(cand('DATUM_AXIS', [0, 0, 0], [0, 1, 0]), cand('LINE', [0, 0, 0], [0, 1, 0])).primary).toBe('COINCIDENT');
    expect(SmartMateManager.recommend(cand('VERTEX', [0, 0, 0]), cand('DATUM_POINT', [5, 0, 0])).primary).toBe('COINCIDENT');
  });

  it('detects Peg-in-Hole composite when both circular edges have adjacent planes', () => {
    const recNoPlane = SmartMateManager.recommend(
      cand('CIRCLE', [0, 0, 0], [0, 1, 0], false),
      cand('CIRCLE', [5, 5, 0], [0, 1, 0], false)
    );
    expect(recNoPlane.primary).toBe('CONCENTRIC');
    expect(recNoPlane.isPegInHoleComposite).toBe(false);

    const recComposite = SmartMateManager.recommend(
      cand('CIRCLE', [0, 0, 0], [0, 1, 0], true),
      cand('CIRCLE', [5, 5, 0], [0, 1, 0], true)
    );
    expect(recComposite.primary).toBe('CONCENTRIC');
    expect(recComposite.isPegInHoleComposite).toBe(true);
  });

  it('suggests ANTI_ALIGNED when world normals oppose each other', () => {
    const aligned = SmartMateManager.recommend(
      cand('PLANE', [0, 0, 0], [0, 1, 0]),
      cand('PLANE', [0, 10, 0], [0, 1, 0])
    );
    expect(aligned.suggestedAlignment).toBe('ALIGNED');
    expect(aligned.suggestedDistance).toBeCloseTo(10, 6);

    const anti = SmartMateManager.recommend(
      cand('PLANE', [0, 0, 0], [0, 1, 0]),
      cand('PLANE', [0, 10, 0], [0, -1, 0])
    );
    expect(anti.suggestedAlignment).toBe('ANTI_ALIGNED');
  });
});
