import type {
  AICommandEnvelope,
  GeometryQueryTopoSelector,
  HeadlessChamferOperation,
  HeadlessCommandMode,
  HeadlessFilletOperation,
  HeadlessOperation,
  HeadlessThickSolidOperation,
  HeadlessValidationIssue,
  LocalIndexTopoSelector,
  NumberRange,
  PersistentIdTopoSelector,
  SemanticGeometryQuery,
  SemanticNearestPointQuery,
  SemanticSelectionCardinality,
  SemanticSubShapeType,
  SemanticTopoSelector,
  SemanticVector3Range,
} from '../../../types/headless';
import type { Vector3D } from '../../../types/math';
import type { CurveType, SurfaceType } from '../../../types/tnp';

const SUB_SHAPE_TYPES: readonly SemanticSubShapeType[] = ['EDGE', 'FACE', 'VERTEX'];
const SELECTION_CARDINALITIES: readonly SemanticSelectionCardinality[] = [
  'SINGLE',
  'MULTIPLE',
  'ALL_MATCHING',
];
const COMMAND_MODES: readonly HeadlessCommandMode[] = ['PREVIEW', 'COMMIT'];
const CURVE_TYPES: readonly CurveType[] = [
  'LINE',
  'CIRCLE',
  'ELLIPSE',
  'HYPERBOLA',
  'PARABOLA',
  'BSPLINE',
  'OTHER',
];
const SURFACE_TYPES: readonly SurfaceType[] = [
  'PLANE',
  'CYLINDER',
  'CONE',
  'SPHERE',
  'TORUS',
  'BSPLINE',
  'BSPLINE_SURFACE',
  'REVOLUTION',
  'EXTRUSION',
  'OTHER',
];

const ENVELOPE_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'commandId',
  'baseRevision',
  'mode',
  'bodyId',
  'previewId',
  'operation',
]);

const FILLET_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'mode',
  'radius',
  'targets',
  'tangentPropagation',
]);

const CHAMFER_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'distance',
  'distance2',
  'targets',
  'refFace',
]);

const THICK_SOLID_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'thickness',
  'openingFaces',
  'isOutward',
]);

const PERSISTENT_SELECTOR_KEYS = new Set(['kind', 'subType', 'persistentId']);
const LOCAL_INDEX_SELECTOR_KEYS = new Set(['kind', 'subType', 'localIndex', 'sourceFeatureId']);
const GEOMETRY_QUERY_SELECTOR_KEYS = new Set([
  'kind',
  'subType',
  'query',
  'cardinality',
  'expectedCount',
]);

const GEOMETRY_QUERY_KEYS = new Set([
  'curveType',
  'surfaceType',
  'lengthRange',
  'areaRange',
  'centroidBounds',
  'direction',
  'directionToleranceDeg',
  'normal',
  'normalToleranceDeg',
  'adjacentFaceNormals',
  'nearestPoint',
]);

const RANGE_KEYS = new Set(['min', 'max']);
const VECTOR3_KEYS = new Set(['x', 'y', 'z']);
const NEAREST_POINT_KEYS = new Set(['point', 'maxDistance']);

const VECTOR3_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['x', 'y', 'z'],
  properties: {
    x: { type: 'number' },
    y: { type: 'number' },
    z: { type: 'number' },
  },
} as const;

const PARTIAL_VECTOR3_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    x: { type: 'number' },
    y: { type: 'number' },
    z: { type: 'number' },
  },
} as const;

const NUMBER_RANGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    min: { type: 'number', minimum: 0 },
    max: { type: 'number', minimum: 0 },
  },
} as const;

/**
 * 標準 JSON Schema Draft-07 物件，完整描述 AICommandEnvelope 與 FILLET operation，
 * 供未來 LLM Tool Calling / Function Calling 直接使用。
 */
export const AI_COMMAND_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'https://freewebcad.local/schemas/ai-command-1.0.json',
  title: 'AICommandEnvelope',
  description: 'Structured command envelope for the FreeWebCad Headless Geometry Transaction Pipeline.',
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'commandId', 'baseRevision', 'mode', 'operation'],
  properties: {
    schemaVersion: {
      type: 'string',
      const: '1.0',
      description: 'Envelope schema version.',
    },
    commandId: {
      type: 'string',
      minLength: 1,
      description: 'Unique command identifier for tracing and idempotency.',
    },
    baseRevision: {
      type: 'string',
      minLength: 1,
      description: 'Expected document revision (e.g. "rev-0", "rev-1").',
    },
    mode: {
      type: 'string',
      enum: ['PREVIEW', 'COMMIT'],
      description: 'PREVIEW validates and computes evidence without advancing revision; COMMIT persists the new revision.',
    },
    bodyId: {
      type: 'string',
      minLength: 1,
      description: 'Optional target body ID; defaults to activeBodyId when omitted.',
    },
    previewId: {
      type: 'string',
      minLength: 1,
      description: 'Optional preview handle referencing a previously accepted preview.',
    },
    operation: {
      $ref: '#/definitions/HeadlessOperation',
    },
  },
  definitions: {
    Vector3D: VECTOR3_SCHEMA,
    PartialVector3D: PARTIAL_VECTOR3_SCHEMA,
    NumberRange: NUMBER_RANGE_SCHEMA,
    SemanticVector3Range: {
      type: 'object',
      additionalProperties: false,
      properties: {
        min: { $ref: '#/definitions/PartialVector3D' },
        max: { $ref: '#/definitions/PartialVector3D' },
      },
    },
    SemanticSubShapeType: {
      type: 'string',
      enum: [...SUB_SHAPE_TYPES],
    },
    SemanticSelectionCardinality: {
      type: 'string',
      enum: [...SELECTION_CARDINALITIES],
    },
    CurveType: {
      type: 'string',
      enum: [...CURVE_TYPES],
    },
    SurfaceType: {
      type: 'string',
      enum: [...SURFACE_TYPES],
    },
    SemanticGeometryQuery: {
      type: 'object',
      additionalProperties: false,
      properties: {
        curveType: { $ref: '#/definitions/CurveType' },
        surfaceType: { $ref: '#/definitions/SurfaceType' },
        lengthRange: { $ref: '#/definitions/NumberRange' },
        areaRange: { $ref: '#/definitions/NumberRange' },
        centroidBounds: { $ref: '#/definitions/SemanticVector3Range' },
        direction: { $ref: '#/definitions/Vector3D' },
        directionToleranceDeg: { type: 'number', minimum: 0, maximum: 180, default: 5 },
        normal: { $ref: '#/definitions/Vector3D' },
        normalToleranceDeg: { type: 'number', minimum: 0, maximum: 180, default: 5 },
        adjacentFaceNormals: {
          type: 'array',
          items: { $ref: '#/definitions/Vector3D' },
        },
        nearestPoint: {
          type: 'object',
          additionalProperties: false,
          required: ['point'],
          properties: {
            point: { $ref: '#/definitions/Vector3D' },
            maxDistance: { type: 'number', minimum: 0 },
          },
        },
      },
    },
    PersistentIdTopoSelector: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'subType', 'persistentId'],
      properties: {
        kind: { type: 'string', const: 'PERSISTENT_ID' },
        subType: { $ref: '#/definitions/SemanticSubShapeType' },
        persistentId: { type: 'string', minLength: 1 },
      },
    },
    LocalIndexTopoSelector: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'subType', 'localIndex'],
      properties: {
        kind: { type: 'string', const: 'LOCAL_INDEX' },
        subType: { $ref: '#/definitions/SemanticSubShapeType' },
        localIndex: { type: 'integer', minimum: 0 },
        sourceFeatureId: { type: 'string', minLength: 1 },
      },
    },
    GeometryQueryTopoSelector: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'subType', 'query'],
      properties: {
        kind: { type: 'string', const: 'GEOMETRY_QUERY' },
        subType: { $ref: '#/definitions/SemanticSubShapeType' },
        query: { $ref: '#/definitions/SemanticGeometryQuery' },
        cardinality: { $ref: '#/definitions/SemanticSelectionCardinality' },
        expectedCount: { type: 'integer', minimum: 1 },
      },
    },
    SemanticTopoSelector: {
      oneOf: [
        { $ref: '#/definitions/PersistentIdTopoSelector' },
        { $ref: '#/definitions/LocalIndexTopoSelector' },
        { $ref: '#/definitions/GeometryQueryTopoSelector' },
      ],
    },
    HeadlessFilletOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'radius', 'targets'],
      properties: {
        type: { type: 'string', const: 'FILLET' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        mode: { type: 'string', enum: ['CONSTANT'] },
        radius: { type: 'number', exclusiveMinimum: 0 },
        targets: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/SemanticTopoSelector' },
        },
        tangentPropagation: { type: 'boolean' },
      },
    },
    HeadlessChamferOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'distance', 'targets'],
      properties: {
        type: { type: 'string', const: 'CHAMFER' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        distance: { type: 'number', exclusiveMinimum: 0 },
        distance2: { type: 'number', exclusiveMinimum: 0 },
        targets: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/SemanticTopoSelector' },
        },
        refFace: {
          allOf: [
            { $ref: '#/definitions/SemanticTopoSelector' },
            {
              type: 'object',
              properties: {
                subType: { type: 'string', const: 'FACE' },
              },
            },
          ],
        },
      },
    },
    HeadlessThickSolidOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'thickness', 'openingFaces'],
      properties: {
        type: { type: 'string', const: 'THICK_SOLID' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        thickness: { type: 'number', exclusiveMinimum: 0 },
        openingFaces: {
          type: 'array',
          minItems: 1,
          items: {
            allOf: [
              { $ref: '#/definitions/SemanticTopoSelector' },
              {
                type: 'object',
                properties: {
                  subType: { type: 'string', const: 'FACE' },
                },
              },
            ],
          },
        },
        isOutward: { type: 'boolean' },
      },
    },
    HeadlessOperation: {
      oneOf: [
        { $ref: '#/definitions/HeadlessFilletOperation' },
        { $ref: '#/definitions/HeadlessChamferOperation' },
        { $ref: '#/definitions/HeadlessThickSolidOperation' },
      ],
    },
  },
} as const;

export type AICommandValidationResult =
  | { valid: true; command: AICommandEnvelope }
  | { valid: false; issues: HeadlessValidationIssue[] };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  path: string,
  issues: HeadlessValidationIssue[]
): void {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      issues.push({
        path: path ? `${path}.${key}` : key,
        code: 'UNKNOWN_PROPERTY',
        message: `Unexpected property "${key}".`,
      });
    }
  }
}

function validateVector3(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[],
  requireNonZero: boolean
): Vector3D | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Expected a Vector3D object { x, y, z }.' });
    return undefined;
  }
  rejectUnknownKeys(value, VECTOR3_KEYS, path, issues);

  const x = value.x;
  const y = value.y;
  const z = value.z;
  let ok = true;

  if (!isFiniteNumber(x)) {
    issues.push({ path: `${path}.x`, code: 'INVALID_NUMBER', message: 'Expected a finite number.' });
    ok = false;
  }
  if (!isFiniteNumber(y)) {
    issues.push({ path: `${path}.y`, code: 'INVALID_NUMBER', message: 'Expected a finite number.' });
    ok = false;
  }
  if (!isFiniteNumber(z)) {
    issues.push({ path: `${path}.z`, code: 'INVALID_NUMBER', message: 'Expected a finite number.' });
    ok = false;
  }

  if (!ok) {
    return undefined;
  }

  const vec: Vector3D = { x: x as number, y: y as number, z: z as number };
  if (requireNonZero) {
    const normSq = vec.x * vec.x + vec.y * vec.y + vec.z * vec.z;
    if (!Number.isFinite(normSq) || normSq === 0) {
      issues.push({
        path,
        code: 'ZERO_VECTOR',
        message: 'Direction/normal vector must be non-zero.',
      });
      return undefined;
    }
  }
  return vec;
}

function validatePartialVector3(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): Partial<Vector3D> | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Expected a Partial<Vector3D> object.' });
    return undefined;
  }
  rejectUnknownKeys(value, VECTOR3_KEYS, path, issues);

  const result: Partial<Vector3D> = {};
  for (const axis of ['x', 'y', 'z'] as const) {
    const coord = value[axis];
    if (coord !== undefined) {
      if (!isFiniteNumber(coord)) {
        issues.push({
          path: `${path}.${axis}`,
          code: 'INVALID_NUMBER',
          message: 'Expected a finite number.',
        });
      } else {
        result[axis] = coord;
      }
    }
  }
  return result;
}

function validateNonNegativeRange(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): NumberRange | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Expected a range object { min?, max? }.' });
    return undefined;
  }
  rejectUnknownKeys(value, RANGE_KEYS, path, issues);

  const range: NumberRange = {};
  if (value.min !== undefined) {
    if (!isFiniteNumber(value.min) || value.min < 0) {
      issues.push({
        path: `${path}.min`,
        code: 'INVALID_NUMBER',
        message: 'Expected a finite non-negative number.',
      });
    } else {
      range.min = value.min;
    }
  }
  if (value.max !== undefined) {
    if (!isFiniteNumber(value.max) || value.max < 0) {
      issues.push({
        path: `${path}.max`,
        code: 'INVALID_NUMBER',
        message: 'Expected a finite non-negative number.',
      });
    } else {
      range.max = value.max;
    }
  }
  if (range.min !== undefined && range.max !== undefined && range.min > range.max) {
    issues.push({
      path,
      code: 'INVALID_RANGE',
      message: `Range min (${range.min}) must not exceed max (${range.max}).`,
    });
  }
  return range;
}

function validateCentroidBounds(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): SemanticVector3Range | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Expected a centroidBounds object { min?, max? }.' });
    return undefined;
  }
  rejectUnknownKeys(value, RANGE_KEYS, path, issues);

  const bounds: SemanticVector3Range = {};
  if (value.min !== undefined) {
    const min = validatePartialVector3(value.min, `${path}.min`, issues);
    if (min !== undefined) {
      bounds.min = min;
    }
  }
  if (value.max !== undefined) {
    const max = validatePartialVector3(value.max, `${path}.max`, issues);
    if (max !== undefined) {
      bounds.max = max;
    }
  }
  if (bounds.min && bounds.max) {
    for (const axis of ['x', 'y', 'z'] as const) {
      const minVal = bounds.min[axis];
      const maxVal = bounds.max[axis];
      if (minVal !== undefined && maxVal !== undefined && minVal > maxVal) {
        issues.push({
          path: `${path}.${axis}`,
          code: 'INVALID_RANGE',
          message: `Bounds min.${axis} (${minVal}) must not exceed max.${axis} (${maxVal}).`,
        });
      }
    }
  }
  return bounds;
}

function validateToleranceDeg(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): number | undefined {
  if (!isFiniteNumber(value) || value < 0 || value > 180) {
    issues.push({
      path,
      code: 'INVALID_NUMBER',
      message: 'Tolerance angle must be a finite number between 0 and 180 degrees.',
    });
    return undefined;
  }
  return value;
}

function validateGeometryQuery(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): SemanticGeometryQuery | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Expected a query object.' });
    return undefined;
  }
  rejectUnknownKeys(value, GEOMETRY_QUERY_KEYS, path, issues);

  const query: SemanticGeometryQuery = {};

  if (value.curveType !== undefined) {
    if (!isOneOf(value.curveType, CURVE_TYPES)) {
      issues.push({
        path: `${path}.curveType`,
        code: 'INVALID_ENUM',
        message: `curveType must be one of: ${CURVE_TYPES.join(', ')}.`,
      });
    } else {
      query.curveType = value.curveType;
    }
  }

  if (value.surfaceType !== undefined) {
    if (!isOneOf(value.surfaceType, SURFACE_TYPES)) {
      issues.push({
        path: `${path}.surfaceType`,
        code: 'INVALID_ENUM',
        message: `surfaceType must be one of: ${SURFACE_TYPES.join(', ')}.`,
      });
    } else {
      query.surfaceType = value.surfaceType;
    }
  }

  if (value.lengthRange !== undefined) {
    const lengthRange = validateNonNegativeRange(value.lengthRange, `${path}.lengthRange`, issues);
    if (lengthRange !== undefined) {
      query.lengthRange = lengthRange;
    }
  }

  if (value.areaRange !== undefined) {
    const areaRange = validateNonNegativeRange(value.areaRange, `${path}.areaRange`, issues);
    if (areaRange !== undefined) {
      query.areaRange = areaRange;
    }
  }

  if (value.centroidBounds !== undefined) {
    const centroidBounds = validateCentroidBounds(
      value.centroidBounds,
      `${path}.centroidBounds`,
      issues
    );
    if (centroidBounds !== undefined) {
      query.centroidBounds = centroidBounds;
    }
  }

  if (value.direction !== undefined) {
    const direction = validateVector3(value.direction, `${path}.direction`, issues, true);
    if (direction !== undefined) {
      query.direction = direction;
    }
  }

  if (value.directionToleranceDeg !== undefined) {
    const tol = validateToleranceDeg(
      value.directionToleranceDeg,
      `${path}.directionToleranceDeg`,
      issues
    );
    if (tol !== undefined) {
      query.directionToleranceDeg = tol;
    }
  }

  if (value.normal !== undefined) {
    const normal = validateVector3(value.normal, `${path}.normal`, issues, true);
    if (normal !== undefined) {
      query.normal = normal;
    }
  }

  if (value.normalToleranceDeg !== undefined) {
    const tol = validateToleranceDeg(
      value.normalToleranceDeg,
      `${path}.normalToleranceDeg`,
      issues
    );
    if (tol !== undefined) {
      query.normalToleranceDeg = tol;
    }
  }

  if (value.adjacentFaceNormals !== undefined) {
    if (!Array.isArray(value.adjacentFaceNormals)) {
      issues.push({
        path: `${path}.adjacentFaceNormals`,
        code: 'INVALID_TYPE',
        message: 'Expected an array of Vector3D.',
      });
    } else {
      const normals: Vector3D[] = [];
      for (let i = 0; i < value.adjacentFaceNormals.length; i += 1) {
        const normal = validateVector3(
          value.adjacentFaceNormals[i],
          `${path}.adjacentFaceNormals[${i}]`,
          issues,
          true
        );
        if (normal !== undefined) {
          normals.push(normal);
        }
      }
      query.adjacentFaceNormals = normals;
    }
  }

  if (value.nearestPoint !== undefined) {
    const npPath = `${path}.nearestPoint`;
    if (!isPlainObject(value.nearestPoint)) {
      issues.push({
        path: npPath,
        code: 'INVALID_TYPE',
        message: 'Expected a nearestPoint object { point, maxDistance? }.',
      });
    } else {
      rejectUnknownKeys(value.nearestPoint, NEAREST_POINT_KEYS, npPath, issues);
      const point = validateVector3(value.nearestPoint.point, `${npPath}.point`, issues, false);
      const nearest: SemanticNearestPointQuery | undefined = point ? { point } : undefined;
      if (value.nearestPoint.maxDistance !== undefined) {
        if (!isFiniteNumber(value.nearestPoint.maxDistance) || value.nearestPoint.maxDistance < 0) {
          issues.push({
            path: `${npPath}.maxDistance`,
            code: 'INVALID_NUMBER',
            message: 'maxDistance must be a finite non-negative number.',
          });
        } else if (nearest) {
          nearest.maxDistance = value.nearestPoint.maxDistance;
        }
      }
      if (nearest) {
        query.nearestPoint = nearest;
      }
    }
  }

  return query;
}

function validateSelector(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): SemanticTopoSelector | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Expected a selector object.' });
    return undefined;
  }

  const subTypeRaw = value.subType;
  if (!isOneOf(subTypeRaw, SUB_SHAPE_TYPES)) {
    issues.push({
      path: `${path}.subType`,
      code: 'INVALID_ENUM',
      message: `subType must be one of: ${SUB_SHAPE_TYPES.join(', ')}.`,
    });
  }

  const kind = value.kind;
  if (kind === 'PERSISTENT_ID') {
    rejectUnknownKeys(value, PERSISTENT_SELECTOR_KEYS, path, issues);
    if (!isNonEmptyString(value.persistentId)) {
      issues.push({
        path: `${path}.persistentId`,
        code: 'REQUIRED_NON_EMPTY_STRING',
        message: 'persistentId must be a non-empty string.',
      });
      return undefined;
    }
    if (!isOneOf(subTypeRaw, SUB_SHAPE_TYPES)) {
      return undefined;
    }
    const selector: PersistentIdTopoSelector = {
      kind: 'PERSISTENT_ID',
      subType: subTypeRaw,
      persistentId: value.persistentId,
    };
    return selector;
  }

  if (kind === 'LOCAL_INDEX') {
    rejectUnknownKeys(value, LOCAL_INDEX_SELECTOR_KEYS, path, issues);
    let ok = isOneOf(subTypeRaw, SUB_SHAPE_TYPES);
    if (!isFiniteNumber(value.localIndex) || !Number.isInteger(value.localIndex) || value.localIndex < 0) {
      issues.push({
        path: `${path}.localIndex`,
        code: 'INVALID_INTEGER',
        message: 'localIndex must be a non-negative integer.',
      });
      ok = false;
    }
    if (value.sourceFeatureId !== undefined && !isNonEmptyString(value.sourceFeatureId)) {
      issues.push({
        path: `${path}.sourceFeatureId`,
        code: 'INVALID_STRING',
        message: 'sourceFeatureId must be a non-empty string when provided.',
      });
      ok = false;
    }
    if (!ok) {
      return undefined;
    }
    const selector: LocalIndexTopoSelector = {
      kind: 'LOCAL_INDEX',
      subType: subTypeRaw as SemanticSubShapeType,
      localIndex: value.localIndex as number,
    };
    if (value.sourceFeatureId !== undefined) {
      selector.sourceFeatureId = value.sourceFeatureId as string;
    }
    return selector;
  }

  if (kind === 'GEOMETRY_QUERY') {
    rejectUnknownKeys(value, GEOMETRY_QUERY_SELECTOR_KEYS, path, issues);
    const query = validateGeometryQuery(value.query, `${path}.query`, issues);
    let ok = isOneOf(subTypeRaw, SUB_SHAPE_TYPES) && query !== undefined;

    let cardinality: SemanticSelectionCardinality | undefined;
    if (value.cardinality !== undefined) {
      if (!isOneOf(value.cardinality, SELECTION_CARDINALITIES)) {
        issues.push({
          path: `${path}.cardinality`,
          code: 'INVALID_ENUM',
          message: `cardinality must be one of: ${SELECTION_CARDINALITIES.join(', ')}.`,
        });
        ok = false;
      } else {
        cardinality = value.cardinality;
      }
    }

    let expectedCount: number | undefined;
    if (value.expectedCount !== undefined) {
      if (
        !isFiniteNumber(value.expectedCount) ||
        !Number.isInteger(value.expectedCount) ||
        value.expectedCount < 1
      ) {
        issues.push({
          path: `${path}.expectedCount`,
          code: 'INVALID_INTEGER',
          message: 'expectedCount must be a positive integer (>= 1).',
        });
        ok = false;
      } else {
        expectedCount = value.expectedCount;
      }
    }

    if (!ok || !query) {
      return undefined;
    }
    const selector: GeometryQueryTopoSelector = {
      kind: 'GEOMETRY_QUERY',
      subType: subTypeRaw as SemanticSubShapeType,
      query,
    };
    if (cardinality !== undefined) {
      selector.cardinality = cardinality;
    }
    if (expectedCount !== undefined) {
      selector.expectedCount = expectedCount;
    }
    return selector;
  }

  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: 'Selector kind must be one of: PERSISTENT_ID, LOCAL_INDEX, GEOMETRY_QUERY.',
  });
  return undefined;
}

function validateFilletOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessFilletOperation | undefined {
  rejectUnknownKeys(value, FILLET_ALLOWED_KEYS, path, issues);

  let ok = true;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({
      path: `${path}.featureId`,
      code: 'INVALID_STRING',
      message: 'featureId must be a non-empty string when provided.',
    });
    ok = false;
  }

  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({
      path: `${path}.name`,
      code: 'INVALID_STRING',
      message: 'name must be a non-empty string when provided.',
    });
    ok = false;
  }

  if (value.mode !== undefined && value.mode !== 'CONSTANT') {
    issues.push({
      path: `${path}.mode`,
      code: 'INVALID_ENUM',
      message: 'Only "CONSTANT" fillet mode is currently supported.',
    });
    ok = false;
  }

  if (!isFiniteNumber(value.radius) || value.radius <= 0) {
    issues.push({
      path: `${path}.radius`,
      code: 'INVALID_NUMBER',
      message: 'radius must be a finite number greater than 0.',
    });
    ok = false;
  }

  if (value.tangentPropagation !== undefined && typeof value.tangentPropagation !== 'boolean') {
    issues.push({
      path: `${path}.tangentPropagation`,
      code: 'INVALID_TYPE',
      message: 'tangentPropagation must be a boolean when provided.',
    });
    ok = false;
  }

  const targets: SemanticTopoSelector[] = [];
  if (!Array.isArray(value.targets) || value.targets.length === 0) {
    issues.push({
      path: `${path}.targets`,
      code: 'NON_EMPTY_ARRAY_REQUIRED',
      message: 'targets must be a non-empty array of selectors.',
    });
    ok = false;
  } else {
    for (let i = 0; i < value.targets.length; i += 1) {
      const selector = validateSelector(value.targets[i], `${path}.targets[${i}]`, issues);
      if (selector !== undefined) {
        targets.push(selector);
      } else {
        ok = false;
      }
    }
  }

  if (!ok) {
    return undefined;
  }

  const operation: HeadlessFilletOperation = {
    type: 'FILLET',
    radius: value.radius as number,
    targets,
  };
  if (value.featureId !== undefined) {
    operation.featureId = value.featureId as string;
  }
  if (value.name !== undefined) {
    operation.name = value.name as string;
  }
  if (value.mode !== undefined) {
    operation.mode = 'CONSTANT';
  }
  if (value.tangentPropagation !== undefined) {
    operation.tangentPropagation = value.tangentPropagation as boolean;
  }
  return operation;
}

function validateChamferOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessChamferOperation | undefined {
  rejectUnknownKeys(value, CHAMFER_ALLOWED_KEYS, path, issues);

  let ok = true;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({
      path: `${path}.featureId`,
      code: 'INVALID_STRING',
      message: 'featureId must be a non-empty string when provided.',
    });
    ok = false;
  }

  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({
      path: `${path}.name`,
      code: 'INVALID_STRING',
      message: 'name must be a non-empty string when provided.',
    });
    ok = false;
  }

  if (!isFiniteNumber(value.distance) || value.distance <= 0) {
    issues.push({
      path: `${path}.distance`,
      code: 'INVALID_NUMBER',
      message: 'distance must be a finite number greater than 0.',
    });
    ok = false;
  }

  if (value.distance2 !== undefined && (!isFiniteNumber(value.distance2) || value.distance2 <= 0)) {
    issues.push({
      path: `${path}.distance2`,
      code: 'INVALID_NUMBER',
      message: 'distance2 must be a finite number greater than 0 when provided.',
    });
    ok = false;
  }

  const targets: SemanticTopoSelector[] = [];
  if (!Array.isArray(value.targets) || value.targets.length === 0) {
    issues.push({
      path: `${path}.targets`,
      code: 'NON_EMPTY_ARRAY_REQUIRED',
      message: 'targets must be a non-empty array of selectors.',
    });
    ok = false;
  } else {
    for (let i = 0; i < value.targets.length; i += 1) {
      const selector = validateSelector(value.targets[i], `${path}.targets[${i}]`, issues);
      if (selector !== undefined) {
        targets.push(selector);
      } else {
        ok = false;
      }
    }
  }

  let refFace: SemanticTopoSelector | undefined;
  if (value.refFace !== undefined) {
    const validatedRefFace = validateSelector(value.refFace, `${path}.refFace`, issues);
    if (validatedRefFace === undefined) {
      ok = false;
    } else if (validatedRefFace.subType !== 'FACE') {
      issues.push({
        path: `${path}.refFace.subType`,
        code: 'INVALID_ENUM',
        message: 'refFace.subType must be "FACE".',
      });
      ok = false;
    } else {
      refFace = validatedRefFace;
    }
  }

  if (!ok) {
    return undefined;
  }

  const operation: HeadlessChamferOperation = {
    type: 'CHAMFER',
    distance: value.distance as number,
    targets,
  };
  if (value.featureId !== undefined) {
    operation.featureId = value.featureId as string;
  }
  if (value.name !== undefined) {
    operation.name = value.name as string;
  }
  if (value.distance2 !== undefined) {
    operation.distance2 = value.distance2 as number;
  }
  if (refFace !== undefined) {
    operation.refFace = refFace;
  }
  return operation;
}

function validateThickSolidOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessThickSolidOperation | undefined {
  rejectUnknownKeys(value, THICK_SOLID_ALLOWED_KEYS, path, issues);

  let ok = true;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({
      path: `${path}.featureId`,
      code: 'INVALID_STRING',
      message: 'featureId must be a non-empty string when provided.',
    });
    ok = false;
  }

  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({
      path: `${path}.name`,
      code: 'INVALID_STRING',
      message: 'name must be a non-empty string when provided.',
    });
    ok = false;
  }

  if (!isFiniteNumber(value.thickness) || value.thickness <= 0) {
    issues.push({
      path: `${path}.thickness`,
      code: 'INVALID_NUMBER',
      message: 'thickness must be a finite number greater than 0.',
    });
    ok = false;
  }

  if (value.isOutward !== undefined && typeof value.isOutward !== 'boolean') {
    issues.push({
      path: `${path}.isOutward`,
      code: 'INVALID_TYPE',
      message: 'isOutward must be a boolean when provided.',
    });
    ok = false;
  }

  const openingFaces: SemanticTopoSelector[] = [];
  if (!Array.isArray(value.openingFaces) || value.openingFaces.length === 0) {
    issues.push({
      path: `${path}.openingFaces`,
      code: 'NON_EMPTY_ARRAY_REQUIRED',
      message: 'openingFaces must be a non-empty array of FACE selectors.',
    });
    ok = false;
  } else {
    for (let i = 0; i < value.openingFaces.length; i += 1) {
      const selector = validateSelector(value.openingFaces[i], `${path}.openingFaces[${i}]`, issues);
      if (selector === undefined) {
        ok = false;
      } else if (selector.subType !== 'FACE') {
        issues.push({
          path: `${path}.openingFaces[${i}].subType`,
          code: 'INVALID_ENUM',
          message: 'openingFaces selector subType must be "FACE".',
        });
        ok = false;
      } else {
        openingFaces.push(selector);
      }
    }
  }

  if (!ok) {
    return undefined;
  }

  const operation: HeadlessThickSolidOperation = {
    type: 'THICK_SOLID',
    thickness: value.thickness as number,
    openingFaces,
  };
  if (value.featureId !== undefined) {
    operation.featureId = value.featureId as string;
  }
  if (value.name !== undefined) {
    operation.name = value.name as string;
  }
  if (value.isOutward !== undefined) {
    operation.isOutward = value.isOutward as boolean;
  }
  return operation;
}

/**
 * 純 TypeScript Runtime Validator（無外部依賴、嚴格模式零 any）。
 * 驗證 AI Command JSON 並於合法時回傳完整型別化副本。
 */
export function validateAICommand(input: unknown): AICommandValidationResult {
  const issues: HeadlessValidationIssue[] = [];

  if (!isPlainObject(input)) {
    return {
      valid: false,
      issues: [
        {
          path: '$',
          code: 'INVALID_TYPE',
          message: 'Command envelope must be a plain JSON object.',
        },
      ],
    };
  }

  rejectUnknownKeys(input, ENVELOPE_ALLOWED_KEYS, '', issues);

  if (input.schemaVersion !== '1.0') {
    issues.push({
      path: 'schemaVersion',
      code: 'UNSUPPORTED_SCHEMA_VERSION',
      message: 'schemaVersion must equal "1.0".',
    });
  }

  if (!isNonEmptyString(input.commandId)) {
    issues.push({
      path: 'commandId',
      code: 'REQUIRED_NON_EMPTY_STRING',
      message: 'commandId is required and must be a non-empty string.',
    });
  }

  if (!isNonEmptyString(input.baseRevision)) {
    issues.push({
      path: 'baseRevision',
      code: 'REQUIRED_NON_EMPTY_STRING',
      message: 'baseRevision is required and must be a non-empty string.',
    });
  }

  if (!isOneOf(input.mode, COMMAND_MODES)) {
    issues.push({
      path: 'mode',
      code: 'INVALID_ENUM',
      message: `mode must be one of: ${COMMAND_MODES.join(', ')}.`,
    });
  }

  if (input.bodyId !== undefined && !isNonEmptyString(input.bodyId)) {
    issues.push({
      path: 'bodyId',
      code: 'INVALID_STRING',
      message: 'bodyId must be a non-empty string when provided.',
    });
  }

  if (input.previewId !== undefined && !isNonEmptyString(input.previewId)) {
    issues.push({
      path: 'previewId',
      code: 'INVALID_STRING',
      message: 'previewId must be a non-empty string when provided.',
    });
  }

  let operation: HeadlessOperation | undefined;
  if (!isPlainObject(input.operation)) {
    issues.push({
      path: 'operation',
      code: 'INVALID_TYPE',
      message: 'operation is required and must be an object.',
    });
  } else if (input.operation.type === 'FILLET') {
    operation = validateFilletOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'CHAMFER') {
    operation = validateChamferOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'THICK_SOLID') {
    operation = validateThickSolidOperation(input.operation, 'operation', issues);
  } else {
    issues.push({
      path: 'operation.type',
      code: 'UNSUPPORTED_OPERATION',
      message: `Unsupported operation.type: ${String(input.operation.type)}. Supported types: FILLET, CHAMFER, THICK_SOLID.`,
    });
  }

  if (issues.length > 0 || !operation) {
    return { valid: false, issues };
  }

  const command: AICommandEnvelope = {
    schemaVersion: '1.0',
    commandId: input.commandId as string,
    baseRevision: input.baseRevision as string,
    mode: input.mode as HeadlessCommandMode,
    operation,
  };
  if (input.bodyId !== undefined) {
    command.bodyId = input.bodyId as string;
  }
  if (input.previewId !== undefined) {
    command.previewId = input.previewId as string;
  }

  return { valid: true, command };
}
