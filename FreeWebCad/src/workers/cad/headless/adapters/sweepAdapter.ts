/**
 * Headless Geometry Transaction Pipeline — SWEEP 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/sweepAdapter.ts
 *
 * 透過既有 OCCT makeSweep / makeSweepToolShape（核心為 BRepOffsetAPI_MakePipeShell）
 * 支援沿 2D 草圖路徑（LINE / ARC / CIRCLE）或既有實體邊線鏈（EDGES）進行掃掠增料 / 除料。
 * COMMIT 一次原子化回傳 [profileSketch, (pathSketch?,) sweepFeature]。
 */

import type { FeatureNode, SketchFeature, SweepFeature } from '../../../../types/features';
import type {
  HeadlessSweepOperation,
  SemanticResolveOutcome,
} from '../../../../types/headless';
import type { TopoDS_Shape } from '../../../../types/occ';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import { makeSweep, makeSweepToolShape } from '../../operations/makeSweep';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { resolveSemanticSelectors } from '../semanticTopoResolver';
import { buildHeadlessSketchFeature } from '../sketchProfileBuilder';

export const SWEEP_EVIDENCE_GATE_RULES: EvidenceGateRules = {
  requireValidBRep: true,
  requirePositiveVolume: true,
  forbidOpenEdges: true,
  forbidNonManifoldEdges: true,
};

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

function getSweepFeatureId(commandId: string, operation: HeadlessSweepOperation): string {
  return operation.featureId ?? `sweep-${commandId}`;
}

function getProfileSketchId(featureId: string, operation: HeadlessSweepOperation): string {
  return operation.profileSketchId ?? `sketch-${featureId}-profile`;
}

function getPathSketchId(featureId: string, operation: HeadlessSweepOperation): string {
  if (operation.path.kind === 'SKETCH' && operation.path.sketchId) {
    return operation.path.sketchId;
  }
  return `sketch-${featureId}-path`;
}

function classifySweepErrorCode(message: string): 'SWEEP_PATH_INVALID' | 'SWEEP_KERNEL_FAILED' {
  if (
    message.includes('找不到掃掠路徑') ||
    message.includes('斷裂') ||
    message.includes('路徑長度') ||
    message.includes('長度小於') ||
    message.includes('未就緒') ||
    message.includes('副法線向量') ||
    message.includes('連續路徑') ||
    message.includes('不相交') ||
    message.includes('必須指定') ||
    message.includes('zero-length') ||
    message.includes('degenerate')
  ) {
    return 'SWEEP_PATH_INVALID';
  }
  return 'SWEEP_KERNEL_FAILED';
}

const PATH_JOIN_TOL = 1e-3;

function getEntityEndpoints2D(
  ent: Extract<HeadlessSweepOperation['path'], { kind: 'SKETCH' }>['entities'][number]
): Array<{ x: number; y: number }> {
  if (ent.type === 'LINE') {
    return [ent.start, ent.end];
  }
  if (ent.type === 'ARC') {
    return [
      {
        x: ent.center.x + ent.radius * Math.cos(ent.startAngle),
        y: ent.center.y + ent.radius * Math.sin(ent.startAngle),
      },
      {
        x: ent.center.x + ent.radius * Math.cos(ent.endAngle),
        y: ent.center.y + ent.radius * Math.sin(ent.endAngle),
      },
    ];
  }
  return [];
}

function checkSweepSketchPathConnectivity(
  entities: Extract<HeadlessSweepOperation['path'], { kind: 'SKETCH' }>['entities']
): string | null {
  if (entities.length <= 1) {
    return null;
  }
  const hasCircle = entities.some((e) => e.type === 'CIRCLE');
  if (hasCircle) {
    return 'SWEEP path contains a closed CIRCLE combined with additional segments (disconnected path).';
  }
  const endpointsList = entities.map(getEntityEndpoints2D);
  const visited = new Uint8Array(entities.length);
  const stack = [0];
  visited[0] = 1;
  let count = 1;

  while (stack.length > 0) {
    const curr = stack.pop()!;
    const currPts = endpointsList[curr];
    for (let next = 0; next < entities.length; next += 1) {
      if (visited[next]) continue;
      const nextPts = endpointsList[next];
      const touches = currPts.some((a) =>
        nextPts.some((b) => Math.hypot(a.x - b.x, a.y - b.y) <= PATH_JOIN_TOL)
      );
      if (touches) {
        visited[next] = 1;
        count += 1;
        stack.push(next);
      }
    }
  }

  if (count < entities.length) {
    return `SWEEP SKETCH path is disconnected (${count}/${entities.length} segments connected within ${PATH_JOIN_TOL} mm).`;
  }
  return null;
}

function collectPathEdgeRefs(
  operation: HeadlessSweepOperation,
  namedRefs?: Record<string, TopoSubShapeRef>
): TopoSubShapeRef[] {
  if (operation.path.kind !== 'EDGES') {
    return [];
  }
  const refs: TopoSubShapeRef[] = [];
  for (let i = 0; i < operation.path.targets.length; i += 1) {
    const ref = namedRefs?.[`pathEdge_${i}`];
    if (ref) {
      refs.push(structuredClone(ref));
    }
  }
  return refs;
}

export const sweepAdapter: HeadlessOperationAdapter<HeadlessSweepOperation, TopoDS_Shape | null> = {
  type: 'SWEEP',
  requiresBaseSolid: false,
  evidenceGateRules: SWEEP_EVIDENCE_GATE_RULES,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    const refs: TopoSubShapeRef[] = [];
    const outcomes: SemanticResolveOutcome[] = [];
    const namedRefs: Record<string, TopoSubShapeRef> = {};

    const resolveSingleFacePlane = (
      planeSpec: HeadlessSweepOperation['profilePlane'],
      key: string,
      label: string
    ): { ok: true } | { ok: false; errorCode: 'TOPO_REF_MISSING' | 'TOPO_REF_AMBIGUOUS'; errorMessage: string } => {
      if (planeSpec.kind !== 'FACE') {
        return { ok: true };
      }
      if (planeSpec.selector.subType !== 'FACE') {
        return {
          ok: false,
          errorCode: 'TOPO_REF_MISSING',
          errorMessage: `${label} selector must have subType "FACE", received "${planeSpec.selector.subType}".`,
        };
      }
      if (!baseShape || baseShape.IsNull()) {
        return {
          ok: false,
          errorCode: 'TOPO_REF_MISSING',
          errorMessage: `${label} with plane kind "FACE" requires an existing base solid shape.`,
        };
      }
      const res = resolveSemanticSelectors(oc, baseShape, baseFeatureId, [planeSpec.selector]);
      outcomes.push(...res.outcomes);
      if (!res.ok) {
        return {
          ok: false,
          errorCode: res.errorCode ?? 'TOPO_REF_MISSING',
          errorMessage: res.errorMessage ?? `${label} FACE selector failed.`,
        };
      }
      if (res.refs.length === 0) {
        return {
          ok: false,
          errorCode: 'TOPO_REF_MISSING',
          errorMessage: `${label} FACE selector resolved to zero faces.`,
        };
      }
      if (res.refs.length > 1) {
        return {
          ok: false,
          errorCode: 'TOPO_REF_AMBIGUOUS',
          errorMessage: `${label} FACE selector must resolve to exactly 1 face (got ${res.refs.length}).`,
        };
      }
      refs.push(res.refs[0]);
      namedRefs[key] = res.refs[0];
      return { ok: true };
    };

    const profileFaceRes = resolveSingleFacePlane(
      operation.profilePlane,
      'profileFace',
      'SWEEP profilePlane'
    );
    if (!profileFaceRes.ok) {
      return {
        ok: false,
        refs,
        outcomes,
        errorCode: profileFaceRes.errorCode,
        errorMessage: profileFaceRes.errorMessage,
      };
    }

    if (operation.path.kind === 'SKETCH') {
      const pathFaceRes = resolveSingleFacePlane(
        operation.path.plane,
        'pathFace',
        'SWEEP path.plane'
      );
      if (!pathFaceRes.ok) {
        return {
          ok: false,
          refs,
          outcomes,
          errorCode: pathFaceRes.errorCode,
          errorMessage: pathFaceRes.errorMessage,
        };
      }
    } else {
      if (!baseShape || baseShape.IsNull()) {
        return {
          ok: false,
          refs,
          outcomes,
          errorCode: 'TOPO_REF_MISSING',
          errorMessage: 'SWEEP with path kind "EDGES" requires an existing base solid shape.',
        };
      }
      for (let i = 0; i < operation.path.targets.length; i += 1) {
        const selector = operation.path.targets[i];
        if (selector.subType !== 'EDGE') {
          return {
            ok: false,
            refs,
            outcomes,
            errorCode: 'TOPO_REF_MISSING',
            errorMessage: `SWEEP path.targets[${i}] must have subType "EDGE", received "${selector.subType}".`,
          };
        }
        const res = resolveSemanticSelectors(oc, baseShape, baseFeatureId, [selector]);
        outcomes.push(...res.outcomes);
        if (!res.ok) {
          return {
            ok: false,
            refs,
            outcomes,
            errorCode: res.errorCode ?? 'TOPO_REF_MISSING',
            errorMessage: res.errorMessage ?? `SWEEP path.targets[${i}] failed to resolve.`,
          };
        }
        if (res.refs.length === 0) {
          return {
            ok: false,
            refs,
            outcomes,
            errorCode: 'TOPO_REF_MISSING',
            errorMessage: `SWEEP path.targets[${i}] resolved to zero edges.`,
          };
        }
        if (res.refs.length > 1) {
          return {
            ok: false,
            refs,
            outcomes,
            errorCode: 'TOPO_REF_AMBIGUOUS',
            errorMessage: `SWEEP path.targets[${i}] must resolve to exactly 1 edge (got ${res.refs.length}).`,
          };
        }
        refs.push(res.refs[0]);
        namedRefs[`pathEdge_${i}`] = res.refs[0];
      }
    }

    return {
      ok: true,
      refs,
      outcomes,
      ...(Object.keys(namedRefs).length > 0 ? { namedRefs } : {}),
    };
  },

  preview({ oc, commandId, baseShape, operation, namedRefs, bodyFeatures, scope }) {
    const mode = operation.operation ?? 'ADD';
    if (mode === 'SUBTRACT' && (!baseShape || baseShape.IsNull())) {
      return {
        ok: false,
        code: 'BASE_SOLID_MISSING',
        message: 'SWEEP with operation "SUBTRACT" requires an existing base solid shape.',
      };
    }
    if (operation.path.kind === 'EDGES' && (!baseShape || baseShape.IsNull())) {
      return {
        ok: false,
        code: 'BASE_SOLID_MISSING',
        message: 'SWEEP with path kind "EDGES" requires an existing base solid shape.',
      };
    }
    if (operation.orientationMode === 'BINORMAL') {
      const bv = operation.binormalVector;
      if (!bv || !Number.isFinite(bv.x) || !Number.isFinite(bv.y) || !Number.isFinite(bv.z) || Math.hypot(bv.x, bv.y, bv.z) <= 1e-6) {
        return {
          ok: false,
          code: 'SWEEP_PATH_INVALID',
          message: 'SWEEP orientationMode "BINORMAL" requires a non-zero finite binormalVector.',
        };
      }
    }

    const featureId = getSweepFeatureId(commandId, operation);
    const profileSketchId = getProfileSketchId(featureId, operation);

    const profileSketchRes = buildHeadlessSketchFeature({
      sketchId: profileSketchId,
      name: `Sketch_${featureId}_Profile`,
      planeSpec: operation.profilePlane,
      profile: operation.profile,
      oc,
      baseShape,
      supportFaceRef: namedRefs?.profileFace,
      bodyFeatures,
      scope,
    });
    if (!profileSketchRes.ok) {
      return {
        ok: false,
        code: profileSketchRes.code,
        message: `SWEEP profile: ${profileSketchRes.message}`,
      };
    }

    const allFeatures: FeatureNode[] = [profileSketchRes.feature];
    const evaluatedSketchPlanes = new Map([
      [profileSketchRes.feature.id, profileSketchRes.feature.plane],
    ]);

    let pathSketchId: string | undefined;
    let pathEdgeRefs: TopoSubShapeRef[] | undefined;

    if (operation.path.kind === 'SKETCH') {
      pathSketchId = getPathSketchId(featureId, operation);
      if (pathSketchId === profileSketchId) {
        return {
          ok: false,
          code: 'SWEEP_PATH_INVALID',
          message: `SWEEP path sketchId "${pathSketchId}" must differ from profileSketchId.`,
        };
      }
      const connErr = checkSweepSketchPathConnectivity(operation.path.entities);
      if (connErr) {
        return {
          ok: false,
          code: 'SWEEP_PATH_INVALID',
          message: connErr,
        };
      }
      const pathSketchRes = buildHeadlessSketchFeature({
        sketchId: pathSketchId,
        name: `Sketch_${featureId}_Path`,
        planeSpec: operation.path.plane,
        profile: {
          kind: 'ENTITIES',
          entities: operation.path.entities,
        },
        oc,
        baseShape,
        supportFaceRef: namedRefs?.pathFace,
        bodyFeatures,
        scope,
      });
      if (!pathSketchRes.ok) {
        return {
          ok: false,
          code: pathSketchRes.code === 'PRECHECK_FAILED' ? 'SWEEP_PATH_INVALID' : pathSketchRes.code,
          message: `SWEEP path: ${pathSketchRes.message}`,
        };
      }
      allFeatures.push(pathSketchRes.feature);
      evaluatedSketchPlanes.set(pathSketchRes.feature.id, pathSketchRes.feature.plane);
    } else {
      pathEdgeRefs = collectPathEdgeRefs(operation, namedRefs);
      if (pathEdgeRefs.length === 0) {
        return {
          ok: false,
          code: 'SWEEP_PATH_INVALID',
          message: 'SWEEP EDGES path resolved to zero edge references.',
        };
      }
    }

    const sweepFeature: SweepFeature = {
      id: featureId,
      name: operation.name ?? `Sweep_${featureId}`,
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: profileSketchId,
      operation: mode,
      profileSketchId,
      ...(pathSketchId ? { pathSketchId } : {}),
      ...(pathEdgeRefs ? { pathEdgeRefs } : {}),
      orientationMode: operation.orientationMode ?? 'STANDARD',
      ...(operation.binormalVector ? { binormalVector: { ...operation.binormalVector } } : {}),
      transitionMode: operation.transitionMode ?? 'TRANSFORMED',
      ...(operation.mergeSolids !== undefined ? { mergeSolids: operation.mergeSolids } : {}),
    };
    allFeatures.push(sweepFeature);

    const resolveShapeByFeatureId = (fid: string): TopoDS_Shape | undefined => {
      if (fid && baseShape && !baseShape.IsNull()) {
        return baseShape;
      }
      return undefined;
    };

    try {
      const shouldMerge =
        baseShape !== null &&
        !baseShape.IsNull() &&
        (mode === 'SUBTRACT' || operation.mergeSolids !== false);

      if (!shouldMerge) {
        const { toolShape } = makeSweepToolShape(
          oc,
          {
            sweep: sweepFeature,
            ...(baseShape && !baseShape.IsNull() ? { baseShape } : {}),
            allFeatures,
            evaluatedSketchPlanes,
            resolveShapeByFeatureId,
          },
          scope
        );
        scope.track(toolShape);
        return {
          ok: true,
          shape: toolShape,
        };
      }

      const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);
      const { resultSolid } = makeSweep(
        oc,
        {
          sweep: sweepFeature,
          baseShape: clonedBase,
          allFeatures,
          evaluatedSketchPlanes,
          resolveShapeByFeatureId,
        },
        scope
      );
      scope.track(resultSolid);
      return {
        ok: true,
        shape: resultSolid,
      };
    } catch (err) {
      const msg = formatErrorMessage(err);
      return {
        ok: false,
        code: classifySweepErrorCode(msg),
        message: msg,
      };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, namedRefs, oc, baseShape, bodyFeatures }) {
    const mode = operation.operation ?? 'ADD';
    if (mode === 'SUBTRACT' && (!baseShape || baseShape.IsNull())) {
      return {
        ok: false,
        code: 'BASE_SOLID_MISSING',
        message: 'SWEEP with operation "SUBTRACT" requires an existing base solid shape.',
      };
    }
    if (operation.path.kind === 'EDGES' && (!baseShape || baseShape.IsNull())) {
      return {
        ok: false,
        code: 'BASE_SOLID_MISSING',
        message: 'SWEEP with path kind "EDGES" requires an existing base solid shape.',
      };
    }

    const featureId = getSweepFeatureId(commandId, operation);
    const profileSketchId = getProfileSketchId(featureId, operation);

    const profileSketchRes = buildHeadlessSketchFeature({
      sketchId: profileSketchId,
      name: `Sketch_${featureId}_Profile`,
      planeSpec: operation.profilePlane,
      profile: operation.profile,
      baseFeatureId: baseFeatureId || undefined,
      oc,
      baseShape,
      supportFaceRef: namedRefs?.profileFace,
      bodyFeatures,
    });
    if (!profileSketchRes.ok) {
      return {
        ok: false,
        code: profileSketchRes.code,
        message: `SWEEP profile: ${profileSketchRes.message}`,
      };
    }

    const features: FeatureNode[] = [profileSketchRes.feature];
    let pathSketchId: string | undefined;
    let pathEdgeRefs: TopoSubShapeRef[] | undefined;

    if (operation.path.kind === 'SKETCH') {
      pathSketchId = getPathSketchId(featureId, operation);
      if (pathSketchId === profileSketchId) {
        return {
          ok: false,
          code: 'SWEEP_PATH_INVALID',
          message: `SWEEP path sketchId "${pathSketchId}" must differ from profileSketchId.`,
        };
      }
      const connErr = checkSweepSketchPathConnectivity(operation.path.entities);
      if (connErr) {
        return {
          ok: false,
          code: 'SWEEP_PATH_INVALID',
          message: connErr,
        };
      }
      const pathSketchRes = buildHeadlessSketchFeature({
        sketchId: pathSketchId,
        name: `Sketch_${featureId}_Path`,
        planeSpec: operation.path.plane,
        profile: {
          kind: 'ENTITIES',
          entities: operation.path.entities,
        },
        baseFeatureId: baseFeatureId || undefined,
        oc,
        baseShape,
        supportFaceRef: namedRefs?.pathFace,
        bodyFeatures,
      });
      if (!pathSketchRes.ok) {
        return {
          ok: false,
          code: pathSketchRes.code === 'PRECHECK_FAILED' ? 'SWEEP_PATH_INVALID' : pathSketchRes.code,
          message: `SWEEP path: ${pathSketchRes.message}`,
        };
      }
      features.push(pathSketchRes.feature as SketchFeature);
    } else {
      pathEdgeRefs = collectPathEdgeRefs(operation, namedRefs);
      if (pathEdgeRefs.length === 0) {
        return {
          ok: false,
          code: 'SWEEP_PATH_INVALID',
          message: 'SWEEP EDGES path resolved to zero edge references.',
        };
      }
    }

    const sweepFeature: SweepFeature = {
      id: featureId,
      name: operation.name ?? `Sweep_${featureId}`,
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: profileSketchId,
      operation: mode,
      profileSketchId,
      ...(pathSketchId ? { pathSketchId } : {}),
      ...(pathEdgeRefs ? { pathEdgeRefs } : {}),
      orientationMode: operation.orientationMode ?? 'STANDARD',
      ...(operation.binormalVector ? { binormalVector: { ...operation.binormalVector } } : {}),
      transitionMode: operation.transitionMode ?? 'TRANSFORMED',
      ...(operation.mergeSolids !== undefined ? { mergeSolids: operation.mergeSolids } : {}),
    };
    features.push(sweepFeature);

    return {
      ok: true,
      featureId,
      features,
    };
  },
};
