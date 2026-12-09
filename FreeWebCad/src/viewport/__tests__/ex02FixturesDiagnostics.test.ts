import { describe, it, expect } from 'vitest';
import { computeSketchDiagnostics } from '../SketchDiagnostics';
import {
  buildEx01Sketch,
  buildEx02Sketch,
  buildEx03Sketch,
  buildEx04Sketch,
  buildEx05Sketch,
  buildEx06Sketch,
  buildEx07Sketch,
  buildEx08Sketch,
  buildEx09Sketch,
  buildEx10Sketch,
} from '../../../e2e/fixtures/ex02DrawingFixtures';

function assertValidSketch(entities: any) {
  const rep = computeSketchDiagnostics(entities);
  if (!rep.canMakeWireFace) {
    console.log('Topology Report:', {
      openVertices: rep.openVertices,
      selfIntersections: rep.selfIntersections,
      overlappingSegments: rep.overlappingSegments,
      nonManifoldVertices: rep.nonManifoldVertices,
      tJunctions: rep.tJunctions,
      danglingWhiskers: rep.danglingWhiskers,
    });
  }
  expect(rep.openVertices).toEqual([]);
  expect(rep.selfIntersections).toEqual([]);
  expect(rep.canMakeWireFace).toBe(true);
}

describe('Ex 02 Drawing Fixtures Topology Verification', () => {
  it('Ex 01: canMakeWireFace is true', () => {
    assertValidSketch(buildEx01Sketch().entities);
  });

  it('Ex 02: canMakeWireFace is true', () => {
    assertValidSketch(buildEx02Sketch().entities);
  });

  it('Ex 03: canMakeWireFace is true', () => {
    assertValidSketch(buildEx03Sketch().entities);
  });

  it('Ex 04: canMakeWireFace is true', () => {
    assertValidSketch(buildEx04Sketch().entities);
  });

  it('Ex 05: canMakeWireFace is true', () => {
    assertValidSketch(buildEx05Sketch().entities);
  });

  it('Ex 06: canMakeWireFace is true', () => {
    assertValidSketch(buildEx06Sketch().entities);
  });

  it('Ex 07: canMakeWireFace is true', () => {
    assertValidSketch(buildEx07Sketch().entities);
  });

  it('Ex 08: canMakeWireFace is true', () => {
    assertValidSketch(buildEx08Sketch().entities);
  });

  it('Ex 09: canMakeWireFace is true', () => {
    assertValidSketch(buildEx09Sketch().entities);
  });

  it('Ex 10 (healed): canMakeWireFace is true', () => {
    assertValidSketch(buildEx10Sketch({ untrimmedKeyway: false }).entities);
  });

  it('Ex 10 (untrimmed): triggers topology warning', () => {
    const s = buildEx10Sketch({ untrimmedKeyway: true });
    const rep = computeSketchDiagnostics(s.entities);
    expect(rep.canMakeWireFace).toBe(false);
  });
});
