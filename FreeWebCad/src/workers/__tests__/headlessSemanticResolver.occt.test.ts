import { beforeAll, describe, expect, it } from 'vitest';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import {
  resolveSemanticSelector,
  resolveSemanticSelectors,
} from '../cad/headless/semanticTopoResolver';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function makeBox(
  oc: OpenCascadeInstance,
  dx: number,
  dy: number,
  dz: number,
  scope: OCCTScope
): TopoDS_Shape {
  const origin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
  const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_2(origin, dx, dy, dz));
  return scope.track(mkBox.Shape());
}

describe('Headless Semantic TopoReference Resolver (Real OCCT)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  it('resolves valid LOCAL_INDEX with full fingerprint and rejects out-of-bounds index', () => {
    const scope = new OCCTScope();
    try {
      const box = makeBox(oc, 20, 10, 30, scope);

      const okOutcome = resolveSemanticSelector(oc, box, 'box-1', {
        kind: 'LOCAL_INDEX',
        subType: 'EDGE',
        localIndex: 0,
      });
      expect(okOutcome.ok).toBe(true);
      expect(okOutcome.status).toBe('MATCHED');
      expect(okOutcome.matchedRefs).toHaveLength(1);
      expect(okOutcome.matchedRefs![0].status).toBe('MATCHED');
      expect(okOutcome.matchedRefs![0].localIndex).toBe(0);
      expect(okOutcome.matchedRefs![0].fingerprint.curveType).toBe('LINE');
      expect(okOutcome.matchedRefs![0].fingerprint.areaOrLength).toBeGreaterThan(0);

      const missOutcome = resolveSemanticSelector(oc, box, 'box-1', {
        kind: 'LOCAL_INDEX',
        subType: 'EDGE',
        localIndex: 99,
      });
      expect(missOutcome.ok).toBe(false);
      expect(missOutcome.status).toBe('MISSING');
      expect(missOutcome.errorCode).toBe('TOPO_REF_MISSING');
    } finally {
      scope.dispose();
    }
  });

  it('uniquely locates top front-right edge using SINGLE + adjacentFaceNormals', () => {
    const scope = new OCCTScope();
    try {
      const box = makeBox(oc, 20, 10, 30, scope);

      const outcome = resolveSemanticSelector(oc, box, 'box-1', {
        kind: 'GEOMETRY_QUERY',
        subType: 'EDGE',
        cardinality: 'SINGLE',
        query: {
          adjacentFaceNormals: [
            { x: 0, y: 0, z: 1 },
            { x: 1, y: 0, z: 0 },
          ],
        },
      });

      expect(outcome.ok).toBe(true);
      expect(outcome.status).toBe('MATCHED');
      expect(outcome.matchedRefs).toHaveLength(1);
      const ref = outcome.matchedRefs![0];
      expect(ref.fingerprint.centroid.x).toBeCloseTo(20, 3);
      expect(ref.fingerprint.centroid.y).toBeCloseTo(5, 3);
      expect(ref.fingerprint.centroid.z).toBeCloseTo(30, 3);
      expect(ref.fingerprint.areaOrLength).toBeCloseTo(10, 3);
    } finally {
      scope.dispose();
    }
  });

  it('returns all 4 top edges under ALL_MATCHING with centroidBounds.min.z >= 29.9', () => {
    const scope = new OCCTScope();
    try {
      const box = makeBox(oc, 20, 10, 30, scope);

      const outcome = resolveSemanticSelector(oc, box, 'box-1', {
        kind: 'GEOMETRY_QUERY',
        subType: 'EDGE',
        cardinality: 'ALL_MATCHING',
        query: {
          centroidBounds: {
            min: { z: 29.9 },
          },
        },
      });

      expect(outcome.ok).toBe(true);
      expect(outcome.status).toBe('MATCHED');
      expect(outcome.matchedRefs).toHaveLength(4);
      for (const ref of outcome.matchedRefs!) {
        expect(ref.fingerprint.centroid.z).toBeCloseTo(30, 3);
      }
    } finally {
      scope.dispose();
    }
  });

  it('blocks ambiguous SINGLE query matching 12 LINE edges and returns candidates', () => {
    const scope = new OCCTScope();
    try {
      const box = makeBox(oc, 20, 10, 30, scope);

      const outcome = resolveSemanticSelector(oc, box, 'box-1', {
        kind: 'GEOMETRY_QUERY',
        subType: 'EDGE',
        cardinality: 'SINGLE',
        query: {
          curveType: 'LINE',
        },
      });

      expect(outcome.ok).toBe(false);
      expect(outcome.status).toBe('AMBIGUOUS');
      expect(outcome.errorCode).toBe('TOPO_REF_AMBIGUOUS');
      expect(outcome.matchedRefs).toBeUndefined();
      expect(outcome.candidates).toHaveLength(12);
      for (const cand of outcome.candidates!) {
        expect(cand.curveType).toBe('LINE');
        expect(cand.centroid).toBeDefined();
        expect(cand.lengthOrArea).toBeGreaterThan(0);
      }
    } finally {
      scope.dispose();
    }
  });

  it('returns MISSING when querying CIRCLE edges on a pure box', () => {
    const scope = new OCCTScope();
    try {
      const box = makeBox(oc, 20, 10, 30, scope);

      const outcome = resolveSemanticSelector(oc, box, 'box-1', {
        kind: 'GEOMETRY_QUERY',
        subType: 'EDGE',
        cardinality: 'SINGLE',
        query: {
          curveType: 'CIRCLE',
        },
      });

      expect(outcome.ok).toBe(false);
      expect(outcome.status).toBe('MISSING');
      expect(outcome.errorCode).toBe('TOPO_REF_MISSING');
    } finally {
      scope.dispose();
    }
  });

  it('re-aligns PERSISTENT_ID via knownRefs and deduplicates batch selectors', () => {
    const scope = new OCCTScope();
    try {
      const box = makeBox(oc, 20, 10, 30, scope);

      const seedOutcome = resolveSemanticSelector(oc, box, 'box-1', {
        kind: 'GEOMETRY_QUERY',
        subType: 'EDGE',
        cardinality: 'SINGLE',
        query: {
          adjacentFaceNormals: [
            { x: 0, y: 0, z: 1 },
            { x: 1, y: 0, z: 0 },
          ],
        },
      });
      expect(seedOutcome.ok).toBe(true);
      const seedRef = seedOutcome.matchedRefs![0];

      const reResolved = resolveSemanticSelector(
        oc,
        box,
        'box-1',
        {
          kind: 'PERSISTENT_ID',
          subType: 'EDGE',
          persistentId: seedRef.persistentId,
        },
        { knownRefs: [seedRef] }
      );
      expect(reResolved.ok).toBe(true);
      expect(reResolved.status).toBe('MATCHED');
      expect(reResolved.matchedRefs).toHaveLength(1);
      expect(reResolved.matchedRefs![0].localIndex).toBe(seedRef.localIndex);

      // Batch resolve with overlapping selectors should deduplicate by (subType, localIndex)
      const batch = resolveSemanticSelectors(
        oc,
        box,
        'box-1',
        [
          { kind: 'PERSISTENT_ID', subType: 'EDGE', persistentId: seedRef.persistentId },
          { kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: seedRef.localIndex },
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'EDGE',
            cardinality: 'ALL_MATCHING',
            query: { centroidBounds: { min: { z: 29.9 } } },
          },
        ],
        { knownRefs: [seedRef] }
      );
      expect(batch.ok).toBe(true);
      expect(batch.refs).toHaveLength(4);
      expect(batch.outcomes).toHaveLength(3);
    } finally {
      scope.dispose();
    }
  });
});
