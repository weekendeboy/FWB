import { describe, expect, it, beforeAll } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import type { SketchBSplineEntity, SketchConstraint, SketchEntity, SketchLineEntity } from '../../types/sketch';
import { resolveSketchContours2D } from '../../utils/contourResolver2D';
import { evaluateBSpline } from '../../utils/bsplineMath';
import { makeWireFaces, extractOpenProfileDetails } from '../cad/operations/makeWireFace';
import { makePrism } from '../cad/operations/makePrism';
import { cutShapes } from '../cad/operations/booleanOps';
import { extractBRepEvidence } from '../cad/headless/brepEvidence';
import { HeadlessTransactionEngine } from '../cad/headless';
import { validateAICommand } from '../cad/headless/commandSchema';
import { OCCTScope } from '../cad/OCCTScope';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import { loadRealOCCT } from './helpers/loadRealOCCT';

const FRONT_PLANE = {
  id: 'plane-front',
  name: 'Front',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

function makeFivePetalPoles(closeExact: boolean, gapMm = 0) {
  const poles: { x: number; y: number }[] = [];
  const total = 10;
  for (let i = 0; i < total; i++) {
    const ang = (i / total) * Math.PI * 2;
    const r = i % 2 === 0 ? 20 : 12;
    poles.push({ x: Math.cos(ang) * r, y: Math.sin(ang) * r });
  }
  if (closeExact) {
    poles.push({ x: poles[0].x + gapMm, y: poles[0].y });
  }
  return poles;
}

function makeEmptyDoc(): DocumentTree {
  return {
    id: 'doc-rubber-cap-reg',
    name: 'RubberCapReg',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body1',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: null,
        features: [],
      },
    ],
  };
}

describe('Rubber-cap regressions (real OCCT & PlaneGCS)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  it('Item 1: closed 5-petal B-Spline (exact, near-closed 0.05mm gap, periodic) resolves 1 region, builds face, and cuts solid', () => {
    const variants: SketchBSplineEntity[] = [
      {
        id: 'bsp-exact',
        type: 'BSPLINE',
        degree: 3,
        poles: makeFivePetalPoles(true, 0),
        periodic: false,
        isConstruction: false,
      },
      {
        id: 'bsp-gap',
        type: 'BSPLINE',
        degree: 3,
        poles: makeFivePetalPoles(true, 0.05),
        periodic: false,
        isConstruction: false,
      },
      {
        id: 'bsp-periodic',
        type: 'BSPLINE',
        degree: 3,
        poles: makeFivePetalPoles(false),
        periodic: true,
        isConstruction: false,
      },
    ];

    for (const bsp of variants) {
      const p0 = evaluateBSpline(bsp, 0);
      const p1 = evaluateBSpline(bsp, 1);
      expect(Math.hypot(p1.x - p0.x, p1.y - p0.y)).toBeLessThanOrEqual(0.1);

      const ents: Record<string, SketchEntity> = { [bsp.id]: bsp };
      const contours = resolveSketchContours2D(ents);
      expect(contours.regions).toHaveLength(1);
      expect(extractOpenProfileDetails(ents)).toHaveLength(0);

      const scope = new OCCTScope();
      try {
        const faces = makeWireFaces(oc, [bsp], FRONT_PLANE, scope);
        expect(faces).toHaveLength(1);

        // Verify real pocket cut removes volume cleanly
        const plateLines: SketchEntity[] = [
          { id: 'pl1', type: 'LINE', isConstruction: false, start: { x: -30, y: -30 }, end: { x: 30, y: -30 } },
          { id: 'pl2', type: 'LINE', isConstruction: false, start: { x: 30, y: -30 }, end: { x: 30, y: 30 } },
          { id: 'pl3', type: 'LINE', isConstruction: false, start: { x: 30, y: 30 }, end: { x: -30, y: 30 } },
          { id: 'pl4', type: 'LINE', isConstruction: false, start: { x: -30, y: 30 }, end: { x: -30, y: -30 } },
        ];
        const baseFace = makeWireFaces(oc, plateLines, FRONT_PLANE, scope)[0];
        const baseSolid = scope.track(
          makePrism(
            oc,
            { profileShape: baseFace, normal: { x: 0, y: 0, z: 1 }, depth: 10 },
            scope
          )
        );
        const toolSolid = scope.track(
          makePrism(
            oc,
            { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 10 },
            scope
          )
        );
        const cutSolid = scope.track(cutShapes(oc, baseSolid, toolSolid, scope));
        const beforeEv = extractBRepEvidence(oc, baseSolid);
        const afterEv = extractBRepEvidence(oc, cutSolid);
        expect(afterEv.valid).toBe(true);
        expect(afterEv.volume ?? 0).toBeLessThan((beforeEv.volume ?? 0) - 100);
      } finally {
        scope.dispose();
      }
    }
  });

  it('Item 2: REVOLVE frustum (top Ø64, bottom Ø70, height 62) + FILLET R5 + THICK_SOLID t=3 and t=-3 succeed', () => {
    const engine = new HeadlessTransactionEngine({ oc, initialDoc: makeEmptyDoc() });
    try {
      const revRes = engine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-rev',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'REVOLVE',
          featureId: 'rev-frustum',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          profile: {
            kind: 'ENTITIES',
            entities: [
              { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 35, y: 0 } },
              { id: 'l2', type: 'LINE', start: { x: 35, y: 0 }, end: { x: 32, y: 62 } },
              { id: 'l3', type: 'LINE', start: { x: 32, y: 62 }, end: { x: 0, y: 62 } },
              { id: 'l4', type: 'LINE', start: { x: 0, y: 62 }, end: { x: 0, y: 0 } },
            ],
          },
          axis: { kind: 'LINE_2D', start: { x: 0, y: 0 }, end: { x: 0, y: 62 } },
          angle: 360,
        },
      });
      expect(revRes.ok).toBe(true);

      const filletRes = engine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-fillet',
        baseRevision: revRes.newRevision,
        mode: 'COMMIT',
        operation: {
          type: 'FILLET',
          featureId: 'fillet-top',
          radius: 5,
          targets: [
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'EDGE',
              cardinality: 'SINGLE',
              query: {
                curveType: 'CIRCLE',
                centroidBounds: { min: { y: 60 }, max: { y: 64 } },
              },
            },
          ],
        },
      });
      expect(filletRes.ok).toBe(true);

      const posPrev = engine.preview({
        schemaVersion: '1.0',
        commandId: 'cmd-shell-pos-prev',
        baseRevision: filletRes.newRevision,
        mode: 'PREVIEW',
        operation: {
          type: 'THICK_SOLID',
          thickness: 3,
          openingFaces: [
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: -1, z: 0 } },
            },
          ],
        },
      });
      expect(posPrev.ok).toBe(true);
      expect(posPrev.evidence?.passed).toBe(true);
      expect(posPrev.evidence?.valid).toBe(true);
      expect(posPrev.evidence?.after.isValid).toBe(true);
      expect(posPrev.evidence?.after.freeEdgeCount).toBe(0);

      const negPrev = engine.preview({
        schemaVersion: '1.0',
        commandId: 'cmd-shell-neg-prev',
        baseRevision: filletRes.newRevision,
        mode: 'PREVIEW',
        operation: {
          type: 'THICK_SOLID',
          thickness: -3,
          openingFaces: [
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: -1, z: 0 } },
            },
          ],
        },
      });
      expect(negPrev.ok).toBe(true);
      expect(negPrev.evidence?.passed).toBe(true);
      expect(negPrev.evidence?.valid).toBe(true);
      expect(negPrev.evidence?.after.isValid).toBe(true);
      expect(negPrev.evidence?.after.freeEdgeCount).toBe(0);
      expect(negPrev.evidence?.volume).toBeCloseTo(posPrev.evidence?.volume ?? -1, 1);

      const zeroSchema = validateAICommand({
        schemaVersion: '1.0',
        commandId: 'cmd-shell-zero',
        baseRevision: filletRes.newRevision,
        mode: 'PREVIEW',
        operation: {
          type: 'THICK_SOLID',
          thickness: 0,
          openingFaces: [
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: -1, z: 0 } },
            },
          ],
        },
      });
      expect(zeroSchema.valid).toBe(false);

      const negCommit = engine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-shell-neg-commit',
        baseRevision: filletRes.newRevision,
        mode: 'COMMIT',
        operation: {
          type: 'THICK_SOLID',
          featureId: 'shell-cap',
          thickness: -3,
          openingFaces: [
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: -1, z: 0 } },
            },
          ],
        },
      });
      expect(negCommit.ok).toBe(true);
      const doc = engine.getCurrentDocument();
      const shellFeat = doc.bodies[0].features.find((f) => f.id === 'shell-cap');
      expect(shellFeat && shellFeat.type === 'THICK_SOLID' && shellFeat.thickness).toBe(3);
      expect(shellFeat && shellFeat.type === 'THICK_SOLID' && shellFeat.isOutward).toBe(false);
    } finally {
      engine.dispose();
    }
  });

  it('Item 3: PlaneGCS anchors one edge on unconstrained rectangle DISTANCE_Y edit (40 -> 50)', async () => {
    const entities: Record<string, SketchEntity> = {
      l1: { id: 'l1', type: 'LINE', isConstruction: false, start: { x: 40, y: 20 }, end: { x: 100, y: 20 } },
      l2: { id: 'l2', type: 'LINE', isConstruction: false, start: { x: 100, y: 20 }, end: { x: 100, y: 60 } },
      l3: { id: 'l3', type: 'LINE', isConstruction: false, start: { x: 100, y: 60 }, end: { x: 40, y: 60 } },
      l4: { id: 'l4', type: 'LINE', isConstruction: false, start: { x: 40, y: 60 }, end: { x: 40, y: 20 } },
    };
    const constraints: Record<string, SketchConstraint> = {
      c1: { id: 'c1', type: 'COINCIDENT', targets: [{ entityId: 'l1', subIndex: 1 }, { entityId: 'l2', subIndex: 0 }], isDriving: true },
      c2: { id: 'c2', type: 'COINCIDENT', targets: [{ entityId: 'l2', subIndex: 1 }, { entityId: 'l3', subIndex: 0 }], isDriving: true },
      c3: { id: 'c3', type: 'COINCIDENT', targets: [{ entityId: 'l3', subIndex: 1 }, { entityId: 'l4', subIndex: 0 }], isDriving: true },
      c4: { id: 'c4', type: 'COINCIDENT', targets: [{ entityId: 'l4', subIndex: 1 }, { entityId: 'l1', subIndex: 0 }], isDriving: true },
      h1: { id: 'h1', type: 'HORIZONTAL', targets: [{ entityId: 'l1' }], isDriving: true },
      h2: { id: 'h2', type: 'HORIZONTAL', targets: [{ entityId: 'l3' }], isDriving: true },
      v1: { id: 'v1', type: 'VERTICAL', targets: [{ entityId: 'l2' }], isDriving: true },
      v2: { id: 'v2', type: 'VERTICAL', targets: [{ entityId: 'l4' }], isDriving: true },
      dy: { id: 'dy', type: 'DISTANCE_Y', targets: [{ entityId: 'l1', subIndex: 0 }, { entityId: 'l4', subIndex: 0 }], value: 50, isDriving: true },
    };
    const solver = new PlaneGCSSolver();
    await solver.init();
    try {
      const res = solver.solve(entities, constraints);
      const l1 = res.entities.l1 as SketchLineEntity;
      const l3 = res.entities.l3 as SketchLineEntity;
      expect(l1.start.y).toBeCloseTo(20, 4);
      expect(l3.start.y).toBeCloseTo(70, 4);
      expect(l1.start.x).toBeCloseTo(40, 4);
      expect(l1.end.x).toBeCloseTo(100, 4);
    } finally {
      solver.dispose();
    }
  });
});
