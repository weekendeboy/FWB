import type {
  AICommandEnvelope,
  GeometryQueryTopoSelector,
  HeadlessAxisRef,
  HeadlessBooleanOperation,
  HeadlessBooleanOpType,
  HeadlessChamferOperation,
  HeadlessClearanceOperation,
  HeadlessClearanceTarget,
  HeadlessCommandMode,
  HeadlessDatumLineMode,
  HeadlessDatumLineOperation,
  HeadlessDatumPlaneMode,
  HeadlessDatumPlaneOperation,
  HeadlessDatumPointMode,
  HeadlessDatumPointOperation,
  HeadlessDefaultPlaneId,
  HeadlessDeleteFeatureOperation,
  HeadlessDraftAnalysisOperation,
  HeadlessDraftOperation,
  HeadlessDraftPullDirectionSpec,
  HeadlessEditFeatureOperation,
  HeadlessExportDelivery,
  HeadlessExportFormat,
  HeadlessExportOperation,
  HeadlessFeatureTargetRef,
  HeadlessFilletOperation,
  HeadlessGlobalVariableAction,
  HeadlessGlobalVariableEntryInput,
  HeadlessGlobalVariableOperation,
  HeadlessGrooveOperation,
  HeadlessHelixDefinitionMode,
  HeadlessHelixOperation,
  HeadlessHelixVariablePitchRegion,
  HeadlessHoleOperation,
  HeadlessHoleType,
  HeadlessLoftOperation,
  HeadlessLoftOperationMode,
  HeadlessLoftSectionSpec,
  HeadlessLoftSectionTransform,
  HeadlessMeasureMode,
  HeadlessMeasureOperation,
  HeadlessMeasureTarget,
  HeadlessMirrorOperation,
  HeadlessOperation,
  HeadlessPadOperation,
  HeadlessPatternAxisInput,
  HeadlessPatternDirectionInput,
  HeadlessPatternMode,
  HeadlessPatternNamedAxis,
  HeadlessPatternOperation,
  HeadlessPatternTargetRef,
  HeadlessPocketOperation,
  HeadlessPointRef,
  HeadlessRefExpression,
  HeadlessRevolveAxisSpec,
  HeadlessRevolveNamedAxis,
  HeadlessRevolveOperation,
  HeadlessRibExtrusionMode,
  HeadlessRibOperation,
  HeadlessRibThicknessSide,
  HeadlessSketchAction,
  HeadlessSketchConstraintInput,
  HeadlessSketchConstraintType,
  HeadlessSketchConstraintUpdateInput,
  HeadlessSketchEntityInput,
  HeadlessSketchEntitySpec,
  HeadlessSketchOperation,
  HeadlessSketchPlaneSpec,
  HeadlessSketchProfile,
  HeadlessSplitMode,
  HeadlessSplitOperation,
  HeadlessSplitToolSpec,
  HeadlessSuppressOperation,
  HeadlessCoreCavityOperation,
  HeadlessMoldBlockMargin,
  HeadlessPartingLineOperation,
  HeadlessPartingSurfaceMode,
  HeadlessPartingSurfaceOperation,
  HeadlessSurfaceContinuity,
  HeadlessSurfaceEdgeRef,
  HeadlessSurfaceExtrudeOperation,
  HeadlessSurfaceFillBoundaryInput,
  HeadlessSurfaceFillOperation,
  HeadlessSurfaceLoftOperation,
  HeadlessSurfaceOffsetOperation,
  HeadlessSurfaceRevolveOperation,
  HeadlessSurfaceSewOperation,
  HeadlessSurfaceSweepOperation,
  HeadlessSurfaceTrimOperation,
  HeadlessSurfaceTrimToolSpec,
  HeadlessSweepOperation,
  HeadlessSweepOperationMode,
  HeadlessSweepOrientationMode,
  HeadlessSweepPathSpec,
  HeadlessSweepTransitionMode,
  HeadlessThickSolidOperation,
  HeadlessUnsuppressOperation,
  HeadlessValidationIssue,
  HeadlessVariableFilletControlPoint,
  HeadlessVariableFilletEdgeSpec,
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
import type { CircleDistanceMode, ConstraintTarget, Point2D } from '../../../types/sketch';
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
  'variableSpecs',
  'tangentPropagation',
]);

const VARIABLE_FILLET_SPEC_KEYS = new Set([
  'target',
  'startRadius',
  'endRadius',
  'controlPoints',
  'transitionMode',
]);
const VARIABLE_FILLET_CP_KEYS = new Set(['u', 'radius']);
const FILLET_MODES: readonly ('CONSTANT' | 'VARIABLE')[] = ['CONSTANT', 'VARIABLE'];
const FILLET_TRANSITION_MODES: readonly ('LINEAR' | 'SMOOTH')[] = ['LINEAR', 'SMOOTH'];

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

const DEFAULT_PLANE_IDS: readonly HeadlessDefaultPlaneId[] = [
  'plane-front',
  'plane-top',
  'plane-right',
];

const PAD_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'sketchId',
  'name',
  'plane',
  'profile',
  'depth',
  'depth2',
  'isSymmetric',
  'isReversed',
  'mergeSolids',
]);

const POCKET_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'sketchId',
  'name',
  'plane',
  'profile',
  'depth',
  'isThroughAll',
  'isSymmetric',
  'isReversed',
]);

const REVOLVE_NAMED_AXES: readonly HeadlessRevolveNamedAxis[] = [
  'axis-x',
  'axis-y',
  'axis-z',
  'u-axis',
  'v-axis',
];

const REVOLVE_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'sketchId',
  'name',
  'plane',
  'profile',
  'axis',
  'angle',
  'isReversed',
  'mergeSolids',
]);

const GROOVE_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'sketchId',
  'name',
  'plane',
  'profile',
  'axis',
  'angle',
  'isReversed',
]);

const HOLE_TYPES: readonly HeadlessHoleType[] = ['SIMPLE', 'COUNTERBORE', 'COUNTERSUNK'];

const HOLE_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'sketchId',
  'name',
  'plane',
  'centers',
  'holeType',
  'diameter',
  'depth',
  'isThroughAll',
  'cboreDiameter',
  'cboreDepth',
  'csinkDiameter',
  'csinkAngle',
  'tipAngle',
  'isReversed',
]);

const DRAFT_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'targetFaces',
  'neutralPlane',
  'angle',
  'isReversed',
]);

const LOFT_OPERATION_MODES: readonly HeadlessLoftOperationMode[] = ['ADD', 'SUBTRACT'];
const LOFT_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'operation',
  'sections',
  'isSolid',
  'isRuled',
  'isClosed',
  'useSmoothing',
  'mergeSolids',
]);
const LOFT_SECTION_ALLOWED_KEYS = new Set(['sketchId', 'plane', 'profile', 'transform']);
const LOFT_SECTION_TRANSFORM_KEYS = new Set(['translate', 'rotateDeg', 'scale']);

const SWEEP_OPERATION_MODES: readonly HeadlessSweepOperationMode[] = ['ADD', 'SUBTRACT'];
const SWEEP_ORIENTATION_MODES: readonly HeadlessSweepOrientationMode[] = [
  'STANDARD',
  'FRENET',
  'FIXED',
  'BINORMAL',
];
const SWEEP_TRANSITION_MODES: readonly HeadlessSweepTransitionMode[] = [
  'TRANSFORMED',
  'RIGHT_CORNER',
  'ROUND_CORNER',
];
const SWEEP_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'profileSketchId',
  'name',
  'operation',
  'profilePlane',
  'profile',
  'path',
  'orientationMode',
  'binormalVector',
  'transitionMode',
  'mergeSolids',
]);
const SWEEP_SKETCH_PATH_KEYS = new Set(['kind', 'sketchId', 'plane', 'entities']);
const SWEEP_EDGES_PATH_KEYS = new Set(['kind', 'targets']);

const PATTERN_MODES: readonly HeadlessPatternMode[] = ['POLAR', 'LINEAR'];
const PATTERN_NAMED_AXES: readonly HeadlessPatternNamedAxis[] = ['axis-x', 'axis-y', 'axis-z'];
const PATTERN_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'patternType',
  'sourceFeatureIds',
  'count',
  'axis',
  'totalAngle',
  'isEqualSpacing',
  'direction',
  'spacing',
  'direction2',
  'count2',
  'spacing2',
  'isReversed2',
  'isReversed',
  'skippedInstances',
  'mergeSolids',
]);
const PATTERN_AXIS_SPEC_KEYS = new Set(['origin', 'direction']);
const REF_EXPRESSION_KEYS = new Set(['$ref']);
const SKIPPED_INSTANCE_KEY_REGEX = /^\d+(?:,\d+)?$/;

const EXPORT_FORMATS: readonly HeadlessExportFormat[] = ['STEP', 'STL', 'OBJ', 'GLB'];
const EXPORT_DELIVERIES: readonly HeadlessExportDelivery[] = [
  'BASE64',
  'DATA_URL',
  'BLOB_URL',
  'BOTH',
];
const EXPORT_ALLOWED_KEYS = new Set([
  'type',
  'format',
  'featureId',
  'filename',
  'linearDeflection',
  'delivery',
  'download',
]);
const EDIT_FEATURE_ALLOWED_KEYS = new Set(['type', 'featureId', 'name', 'params']);
const SUPPRESS_ALLOWED_KEYS = new Set(['type', 'featureId']);
const UNSUPPRESS_ALLOWED_KEYS = new Set(['type', 'featureId']);
const DELETE_FEATURE_ALLOWED_KEYS = new Set(['type', 'featureId', 'cascade']);
const EDIT_FORBIDDEN_PARAM_KEYS = new Set(['id', 'type', 'mergeSolids']);

const LINE_2D_AXIS_KEYS = new Set(['kind', 'start', 'end']);
const MIN_AXIS_LENGTH_EPS = 1e-6;

const DEFAULT_PLANE_SPEC_KEYS = new Set(['kind', 'planeId', 'offset', 'reversed']);
const DATUM_PLANE_SPEC_KEYS = new Set(['kind', 'planeId', 'offset', 'reversed']);
const FACE_PLANE_SPEC_KEYS = new Set(['kind', 'selector', 'offset', 'reversed']);
const POINT3D_REF_KEYS = new Set(['kind', 'point']);
const DATUM_POINT_REF_KEYS = new Set(['kind', 'pointId']);
const VERTEX_REF_KEYS = new Set(['kind', 'selector']);
const DATUM_LINE_AXIS_REF_KEYS = new Set(['kind', 'lineId']);
const EDGE_AXIS_REF_KEYS = new Set(['kind', 'selector']);
const VECTOR_AXIS_REF_KEYS = new Set(['kind', 'origin', 'direction']);

const DATUM_PLANE_MODES: readonly HeadlessDatumPlaneMode[] = ['OFFSET', 'ANGLE', 'MIDPLANE'];
const DATUM_PLANE_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'mode',
  'basePlane',
  'secondPlane',
  'offset',
  'flipNormal',
  'angle',
  'rotationAxis',
]);

const DATUM_LINE_MODES: readonly HeadlessDatumLineMode[] = [
  'TWO_POINTS',
  'TWO_PLANES',
  'CYLINDER_AXIS',
  'POINT_NORMAL',
  'EDGE',
];
const DATUM_LINE_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'mode',
  'point1',
  'point2',
  'plane1',
  'plane2',
  'target',
  'normalPlane',
  'normalDirection',
  'isReversed',
  'displayLength',
]);

const DATUM_POINT_MODES: readonly HeadlessDatumPointMode[] = [
  'COORDINATES',
  'CENTER_OF_MASS',
  'ON_CURVE_RATIO',
  'THREE_PLANES',
  'MIDPOINT',
];
const DATUM_POINT_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'mode',
  'coordinates',
  'curveRatio',
  'target',
  'datumLineId',
  'planes',
  'point1',
  'point2',
]);

const HELIX_DEFINITION_MODES: readonly HeadlessHelixDefinitionMode[] = [
  'PITCH_AND_REVOLUTIONS',
  'HEIGHT_AND_REVOLUTIONS',
  'HEIGHT_AND_PITCH',
  'VARIABLE_PITCH',
];
const HELIX_HANDEDNESS_VALUES = ['RIGHT_HAND', 'LEFT_HAND'] as const;
const HELIX_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'basePlane',
  'center2D',
  'definitionMode',
  'radius',
  'pitch',
  'height',
  'revolutions',
  'startAngleDeg',
  'handedness',
  'reverseDirection',
  'taperAngleDeg',
  'taperOutward',
  'variablePitchRegions',
]);
const HELIX_VAR_REGION_KEYS = new Set(['revolution', 'pitch', 'diameter']);

const RIB_EXTRUSION_MODES: readonly HeadlessRibExtrusionMode[] = [
  'PARALLEL_TO_SKETCH',
  'NORMAL_TO_SKETCH',
];
const RIB_THICKNESS_SIDES: readonly HeadlessRibThicknessSide[] = ['BOTH', 'FIRST', 'SECOND'];
const RIB_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'sketchName',
  'plane',
  'profile',
  'thickness',
  'thicknessSide',
  'extrusionMode',
  'flipMaterialSide',
  'draftAngle',
  'draftOutward',
]);

const BOOLEAN_OP_TYPES: readonly HeadlessBooleanOpType[] = ['FUSE', 'CUT', 'COMMON'];
const BOOLEAN_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'operation',
  'targetBodyFeatureId',
  'toolBodyFeatureIds',
  'keepTools',
]);

const SPLIT_MODES: readonly HeadlessSplitMode[] = ['SPLIT', 'SLICE_APART', 'BOOLEAN_FRAGMENTS'];
const SPLIT_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'mode',
  'tools',
  'targetSolidFeatureIds',
  'keptBodyIndices',
  'consumeCutBodies',
]);
const SPLIT_FACE_TOOL_KEYS = new Set(['kind', 'selector']);
const SPLIT_SKETCH_TOOL_KEYS = new Set(['kind', 'plane', 'profile']);

const MIRROR_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'mirrorPlane',
  'sourceFeatureIds',
  'mergeSolids',
]);
const MEASURE_MODES: readonly HeadlessMeasureMode[] = ['AUTO', 'DISTANCE', 'ANGLE', 'PROPERTIES'];
const MEASURE_ALLOWED_KEYS = new Set(['type', 'targets', 'measureType']);
const MEASURE_TOPO_TARGET_KEYS = new Set(['kind', 'selector', 'featureId']);
const MEASURE_PLANE_TARGET_KEYS = new Set(['kind', 'planeId']);
const MEASURE_LINE_TARGET_KEYS = new Set(['kind', 'lineId']);
const MEASURE_POINT_TARGET_KEYS = new Set(['kind', 'pointId']);
const MEASURE_POINT3D_TARGET_KEYS = new Set(['kind', 'point']);

const CLEARANCE_ALLOWED_KEYS = new Set([
  'type',
  'featureIds',
  'targetA',
  'targetB',
  'minClearance',
  'fuzzyToleranceMm',
]);
const CLEARANCE_SOLID_TARGET_KEYS = new Set(['kind', 'featureId']);
const CLEARANCE_TOPO_TARGET_KEYS = new Set(['kind', 'selector', 'featureId']);

const DRAFT_ANALYSIS_ALLOWED_KEYS = new Set([
  'type',
  'pullDirection',
  'reversePullDirection',
  'minDraftAngleDeg',
  'faces',
  'featureId',
  'angleToleranceDeg',
]);
const GLOBAL_VARIABLE_ACTIONS: readonly HeadlessGlobalVariableAction[] = [
  'SET',
  'BATCH_SET',
  'DELETE',
  'LIST',
  'EVALUATE',
];
const GLOBAL_VARIABLE_UNITS = ['mm', 'deg'] as const;
const GLOBAL_VARIABLE_ALLOWED_KEYS = new Set([
  'type',
  'action',
  'name',
  'expression',
  'unit',
  'description',
  'variables',
]);
const GLOBAL_VARIABLE_ENTRY_KEYS = new Set(['name', 'expression', 'unit', 'description']);
const SKETCH_ACTIONS: readonly HeadlessSketchAction[] = [
  'CREATE',
  'EDIT',
  'ADD_ENTITIES',
  'REMOVE_ENTITIES',
  'ADD_CONSTRAINTS',
  'UPDATE_CONSTRAINTS',
  'REMOVE_CONSTRAINTS',
  'SOLVE',
  'INSPECT',
];
const SKETCH_CONSTRAINT_TYPES: readonly HeadlessSketchConstraintType[] = [
  'COINCIDENT',
  'HORIZONTAL',
  'VERTICAL',
  'PARALLEL',
  'PERPENDICULAR',
  'TANGENT',
  'CONCENTRIC',
  'EQUAL_LENGTH',
  'EQUAL_RADIUS',
  'DISTANCE',
  'DISTANCE_X',
  'DISTANCE_Y',
  'ANGLE',
  'FIXED',
  'POINT_ON_CURVE',
  'MIDPOINT',
  'SYMMETRIC',
  'ARC_LENGTH',
  'LOCK',
  'BLOCK',
  'DIAMETER',
];
const CIRCLE_DISTANCE_MODES: readonly CircleDistanceMode[] = ['CENTER', 'MIN', 'MAX'];
const SKETCH_ALLOWED_KEYS = new Set([
  'type',
  'action',
  'featureId',
  'sketchId',
  'name',
  'plane',
  'planeOffset',
  'planeReversed',
  'profile',
  'entities',
  'entityIds',
  'removeEntityIds',
  'constraints',
  'updates',
  'constraintIds',
  'removeConstraintIds',
  'solve',
  'allowOverConstrained',
]);
const SKETCH_POINT_ENTITY_KEYS = new Set(['type', 'id', 'isConstruction', 'position']);
const SKETCH_LINE_ENTITY_KEYS = new Set(['type', 'id', 'isConstruction', 'start', 'end']);
const SKETCH_ARC_ENTITY_KEYS = new Set([
  'type',
  'id',
  'isConstruction',
  'center',
  'radius',
  'startAngle',
  'endAngle',
]);
const SKETCH_CIRCLE_ENTITY_KEYS = new Set(['type', 'id', 'isConstruction', 'center', 'radius']);
const SKETCH_SLOT_ENTITY_KEYS = new Set([
  'type',
  'id',
  'isConstruction',
  'center1',
  'center2',
  'radius',
]);
const SKETCH_CONSTRAINT_TARGET_KEYS = new Set(['entityId', 'subIndex']);
const SKETCH_CONSTRAINT_INPUT_KEYS = new Set([
  'id',
  'name',
  'type',
  'targets',
  'value',
  'expression',
  'valueX',
  'valueY',
  'isDriving',
  'isActive',
  'isDiameter',
  'circleDistanceMode',
  'direction',
]);
const SKETCH_CONSTRAINT_UPDATE_KEYS = new Set([
  'id',
  'name',
  'value',
  'expression',
  'valueX',
  'valueY',
  'isDriving',
  'isActive',
  'targets',
  'circleDistanceMode',
  'direction',
]);
const SURFACE_CONTINUITIES: readonly HeadlessSurfaceContinuity[] = ['C0', 'G1', 'G2'];
const PARTING_SURFACE_MODES: readonly HeadlessPartingSurfaceMode[] = [
  'AUTO_PARTING_LINE',
  'PLANAR',
  'RULED_EXTEND',
];
const SURFACE_EXTRUDE_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'sketchId',
  'name',
  'plane',
  'profile',
  'depth',
  'depth2',
  'isSymmetric',
  'isReversed',
  'draftAngle',
]);
const SURFACE_REVOLVE_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'sketchId',
  'name',
  'plane',
  'profile',
  'axis',
  'angle',
  'isReversed',
]);
const SURFACE_SWEEP_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'profileSketchId',
  'name',
  'profilePlane',
  'profile',
  'path',
  'orientationMode',
  'binormalVector',
  'transitionMode',
  'twistAngleDeg',
  'autoAlignProfile',
  'flipNormal',
]);
const SURFACE_LOFT_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'sections',
  'isRuled',
  'isClosed',
  'seamlessClosed',
  'useSmoothing',
  'stationDensity',
  'tolerance',
]);
const SURFACE_EDGE_REF_TOPO_KEYS = new Set(['kind', 'selector', 'featureId']);
const SURFACE_EDGE_REF_SKETCH_KEYS = new Set(['kind', 'sketchId', 'entityId']);
const SURFACE_FILL_BOUNDARY_KEYS = new Set(['edgeRef', 'continuity', 'supportFace']);
const SURFACE_FILL_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'boundaries',
  'passingPoints',
  'degree',
  'nbPtsOnCur',
  'nbIter',
]);
const SURFACE_SEW_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'surfaceFeatureIds',
  'tolerance',
  'tryFormSolid',
]);
const SURFACE_TRIM_SURFACE_TOOL_KEYS = new Set(['kind', 'surfaceFeatureId']);
const SURFACE_TRIM_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'targetSurfaceFeatureId',
  'tool',
  'keepSeedPoint',
  'keepRegionIndex',
  'isReversed',
]);
const SURFACE_OFFSET_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'sourceFeatureId',
  'targetFaces',
  'offsetDistance',
  'isReversed',
]);
const PARTING_LINE_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'pullDirection',
  'reversePullDirection',
  'angleToleranceDeg',
  'edgeTargets',
]);
const PARTING_SURFACE_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'mode',
  'pullDirection',
  'reversePullDirection',
  'partingPlane',
  'edgeTargets',
  'extensionDistance',
  'angleToleranceDeg',
]);
const MOLD_BLOCK_MARGIN_KEYS = new Set(['x', 'y', 'z', 'uniform']);
const CORE_CAVITY_ALLOWED_KEYS = new Set([
  'type',
  'featureId',
  'name',
  'pullDirection',
  'reversePullDirection',
  'partingPlane',
  'partingElevation',
  'edgeTargets',
  'blockMargin',
  'angleToleranceDeg',
]);
const RECTANGLE_PROFILE_KEYS = new Set(['kind', 'center', 'width', 'height']);
const CIRCLE_PROFILE_KEYS = new Set(['kind', 'center', 'radius']);
const POLYGON_PROFILE_KEYS = new Set(['kind', 'points']);
const SLOT_PROFILE_KEYS = new Set(['kind', 'center1', 'center2', 'radius']);
const ENTITIES_PROFILE_KEYS = new Set(['kind', 'entities']);
const SKETCH_REF_PROFILE_KEYS = new Set(['kind', 'sketchId']);
const LINE_ENTITY_SPEC_KEYS = new Set(['type', 'id', 'isConstruction', 'start', 'end']);
const ARC_ENTITY_SPEC_KEYS = new Set([
  'type',
  'id',
  'isConstruction',
  'center',
  'radius',
  'startAngle',
  'endAngle',
]);
const CIRCLE_ENTITY_SPEC_KEYS = new Set(['type', 'id', 'isConstruction', 'center', 'radius']);
const MIN_SLOT_LENGTH_EPS = 1e-6;
const POINT2D_KEYS = new Set(['x', 'y']);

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

const POINT2D_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['x', 'y'],
  properties: {
    x: { type: 'number' },
    y: { type: 'number' },
  },
} as const;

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
  description:
    'Structured command envelope for the FreeWebCad Headless Geometry Transaction Pipeline. Coordinate system: right-handed Y-up (+X right, +Y up, +Z front; SolidWorks convention). Units: all lengths, coordinates, radii, depths, distances, and offsets are in mm (volumes in mm³, areas in mm²). Operation angles (REVOLVE, GROOVE, DRAFT, HOLE, directionToleranceDeg, normalToleranceDeg) are in degrees, except ENTITIES ARC startAngle/endAngle which are in radians. Default datum planes: plane-front origin=(0,0,0) normal=+Z (0,0,1) U=+X (1,0,0) V=+Y (0,1,0); plane-top origin=(0,0,0) normal=+Y (0,1,0) U=+X (1,0,0) V=-Z (0,0,-1); plane-right origin=(0,0,0) normal=+X (1,0,0) U=-Z (0,0,-1) V=+Y (0,1,0). Sketch 2D points (x,y) map to 3D via P_3D = origin + x*U + y*V.',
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
    Point2D: POINT2D_SCHEMA,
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
      description:
        'Geometric topology filter in world Y-up coordinates (mm). Vectors (normal, direction, adjacentFaceNormals) and centroidBounds use world +X right, +Y up, +Z front axes; tolerances are in degrees.',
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
    HeadlessVariableFilletControlPoint: {
      type: 'object',
      additionalProperties: false,
      required: ['u', 'radius'],
      properties: {
        u: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1 },
        radius: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    HeadlessVariableFilletEdgeSpec: {
      type: 'object',
      additionalProperties: false,
      required: ['target', 'startRadius', 'endRadius'],
      properties: {
        target: {
          allOf: [
            { $ref: '#/definitions/SemanticTopoSelector' },
            {
              type: 'object',
              properties: {
                subType: { type: 'string', const: 'EDGE' },
              },
            },
          ],
        },
        startRadius: { type: 'number', exclusiveMinimum: 0 },
        endRadius: { type: 'number', exclusiveMinimum: 0 },
        controlPoints: {
          type: 'array',
          items: { $ref: '#/definitions/HeadlessVariableFilletControlPoint' },
        },
        transitionMode: { type: 'string', enum: ['LINEAR', 'SMOOTH'], default: 'SMOOTH' },
      },
    },
    HeadlessFilletOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type'],
      properties: {
        type: { type: 'string', const: 'FILLET' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        mode: { type: 'string', enum: ['CONSTANT', 'VARIABLE'], default: 'CONSTANT' },
        radius: { type: 'number', exclusiveMinimum: 0 },
        targets: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/SemanticTopoSelector' },
        },
        variableSpecs: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/HeadlessVariableFilletEdgeSpec' },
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
        thickness: {
          type: 'number',
          not: { const: 0 },
          description:
            'Non-zero wall thickness in mm. Positive values follow isOutward (default false = inward); negative values force inward shelling using |thickness|.',
        },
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
    HeadlessDefaultPlaneSpec: {
      description:
        'Reference one of the three world datum planes at origin (0,0,0): plane-front (normal=+Z (0,0,1), U=+X, V=+Y), plane-top (normal=+Y (0,1,0), U=+X, V=-Z), plane-right (normal=+X (1,0,0), U=-Z, V=+Y).',
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'planeId'],
      properties: {
        kind: { type: 'string', const: 'DEFAULT_PLANE' },
        planeId: {
          type: 'string',
          enum: [...DEFAULT_PLANE_IDS],
          description:
            'Default datum plane ID: plane-front normal=(0,0,1) U=(1,0,0) V=(0,1,0); plane-top normal=(0,1,0) U=(1,0,0) V=(0,0,-1); plane-right normal=(1,0,0) U=(0,0,-1) V=(0,1,0).',
        },
        offset: {
          type: 'number',
          description: 'Signed offset in mm along the plane normal +N.',
        },
        reversed: { type: 'boolean' },
      },
    },
    HeadlessFacePlaneSpec: {
      description:
        'Attach sketch to a planar solid face. normal points outward from the solid; origin/U/V come from the face OCCT plane frame. For deterministic world-origin alignment, prefer DEFAULT_PLANE + offset.',
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'selector'],
      properties: {
        kind: { type: 'string', const: 'FACE' },
        selector: {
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
        offset: { type: 'number' },
        reversed: { type: 'boolean' },
      },
    },
    HeadlessDatumPlaneSpec: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'planeId'],
      properties: {
        kind: { type: 'string', const: 'DATUM_PLANE' },
        planeId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        offset: { type: 'number' },
        reversed: { type: 'boolean' },
      },
    },
    HeadlessSketchPlaneSpec: {
      oneOf: [
        { $ref: '#/definitions/HeadlessDefaultPlaneSpec' },
        { $ref: '#/definitions/HeadlessDatumPlaneSpec' },
        { $ref: '#/definitions/HeadlessFacePlaneSpec' },
      ],
    },
    HeadlessPointRef: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'point'],
          properties: {
            kind: { type: 'string', const: 'POINT3D' },
            point: { $ref: '#/definitions/Vector3D' },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'pointId'],
          properties: {
            kind: { type: 'string', const: 'DATUM_POINT' },
            pointId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'selector'],
          properties: {
            kind: { type: 'string', const: 'VERTEX' },
            selector: { $ref: '#/definitions/SemanticTopoSelector' },
          },
        },
      ],
    },
    HeadlessAxisRef: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'lineId'],
          properties: {
            kind: { type: 'string', const: 'DATUM_LINE' },
            lineId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'selector'],
          properties: {
            kind: { type: 'string', const: 'EDGE' },
            selector: { $ref: '#/definitions/SemanticTopoSelector' },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'direction'],
          properties: {
            kind: { type: 'string', const: 'AXIS_VECTOR' },
            origin: { $ref: '#/definitions/Vector3D' },
            direction: { $ref: '#/definitions/Vector3D' },
          },
        },
      ],
    },
    HeadlessRectangleProfile: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'center', 'width', 'height'],
      properties: {
        kind: { type: 'string', const: 'RECTANGLE' },
        center: { $ref: '#/definitions/Point2D' },
        width: { type: 'number', exclusiveMinimum: 0 },
        height: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    HeadlessCircleProfile: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'center', 'radius'],
      properties: {
        kind: { type: 'string', const: 'CIRCLE' },
        center: { $ref: '#/definitions/Point2D' },
        radius: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    HeadlessPolygonProfile: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'points'],
      properties: {
        kind: { type: 'string', const: 'POLYGON' },
        points: {
          type: 'array',
          minItems: 3,
          items: { $ref: '#/definitions/Point2D' },
        },
      },
    },
    HeadlessSlotProfile: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'center1', 'center2', 'radius'],
      properties: {
        kind: { type: 'string', const: 'SLOT' },
        center1: { $ref: '#/definitions/Point2D' },
        center2: { $ref: '#/definitions/Point2D' },
        radius: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    HeadlessLineEntitySpec: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'start', 'end'],
      properties: {
        type: { type: 'string', const: 'LINE' },
        id: { type: 'string', minLength: 1 },
        start: { $ref: '#/definitions/Point2D' },
        end: { $ref: '#/definitions/Point2D' },
      },
    },
    HeadlessArcEntitySpec: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'center', 'radius', 'startAngle', 'endAngle'],
      properties: {
        type: { type: 'string', const: 'ARC' },
        id: { type: 'string', minLength: 1 },
        center: { $ref: '#/definitions/Point2D' },
        radius: { type: 'number', exclusiveMinimum: 0 },
        startAngle: {
          type: 'number',
          description: 'Start angle in radians (counter-clockwise positive).',
        },
        endAngle: {
          type: 'number',
          description: 'End angle in radians (counter-clockwise positive).',
        },
      },
    },
    HeadlessCircleEntitySpec: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'center', 'radius'],
      properties: {
        type: { type: 'string', const: 'CIRCLE' },
        id: { type: 'string', minLength: 1 },
        center: { $ref: '#/definitions/Point2D' },
        radius: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    HeadlessSketchEntitySpec: {
      oneOf: [
        { $ref: '#/definitions/HeadlessLineEntitySpec' },
        { $ref: '#/definitions/HeadlessArcEntitySpec' },
        { $ref: '#/definitions/HeadlessCircleEntitySpec' },
      ],
    },
    HeadlessEntitiesProfile: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'entities'],
      properties: {
        kind: { type: 'string', const: 'ENTITIES' },
        entities: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/HeadlessSketchEntitySpec' },
        },
      },
    },
    HeadlessSketchRefProfile: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'sketchId'],
      properties: {
        kind: { type: 'string', const: 'SKETCH_REF' },
        sketchId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
      },
    },
    HeadlessSketchProfile: {
      oneOf: [
        { $ref: '#/definitions/HeadlessRectangleProfile' },
        { $ref: '#/definitions/HeadlessCircleProfile' },
        { $ref: '#/definitions/HeadlessPolygonProfile' },
        { $ref: '#/definitions/HeadlessSlotProfile' },
        { $ref: '#/definitions/HeadlessEntitiesProfile' },
        { $ref: '#/definitions/HeadlessSketchRefProfile' },
      ],
    },
    HeadlessPadOperation: {
      description:
        'Additive extrusion (in mm). Extrudes along the sketch plane normal +N by default; set isReversed: true to extrude along -N.',
      type: 'object',
      additionalProperties: false,
      required: ['type', 'profile', 'depth'],
      properties: {
        type: { type: 'string', const: 'PAD' },
        featureId: { type: 'string', minLength: 1 },
        sketchId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        plane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        profile: { $ref: '#/definitions/HeadlessSketchProfile' },
        depth: { type: 'number', exclusiveMinimum: 0 },
        depth2: { type: 'number', exclusiveMinimum: 0 },
        isSymmetric: { type: 'boolean' },
        isReversed: { type: 'boolean' },
        mergeSolids: { type: 'boolean' },
      },
    },
    HeadlessPocketOperation: {
      description:
        'Subtractive extrusion cut (in mm). Cuts along the sketch plane normal +N by default. When sketching on an outer solid face (e.g. top face normal=(0,1,0)), set isReversed: true to cut inward (-N), or sketch on a bottom plane with isReversed: false and isThroughAll: true.',
      type: 'object',
      additionalProperties: false,
      required: ['type', 'profile'],
      properties: {
        type: { type: 'string', const: 'POCKET' },
        featureId: { type: 'string', minLength: 1 },
        sketchId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        plane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        profile: { $ref: '#/definitions/HeadlessSketchProfile' },
        depth: { type: 'number', minimum: 0 },
        isThroughAll: { type: 'boolean' },
        isSymmetric: { type: 'boolean' },
        isReversed: { type: 'boolean' },
      },
      if: {
        properties: { isThroughAll: { const: true } },
        required: ['isThroughAll'],
      },
      then: {
        properties: {
          depth: { type: 'number', minimum: 0 },
        },
      },
      else: {
        required: ['depth'],
        properties: {
          depth: { type: 'number', exclusiveMinimum: 0 },
        },
      },
    },
    HeadlessRevolveAxisSpec: {
      oneOf: [
        { type: 'string', enum: [...REVOLVE_NAMED_AXES] },
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'start', 'end'],
          properties: {
            kind: { type: 'string', const: 'LINE_2D' },
            start: { $ref: '#/definitions/Point2D' },
            end: { $ref: '#/definitions/Point2D' },
          },
        },
      ],
    },
    HeadlessRevolveOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'profile', 'axis'],
      properties: {
        type: { type: 'string', const: 'REVOLVE' },
        featureId: { type: 'string', minLength: 1 },
        sketchId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        plane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        profile: { $ref: '#/definitions/HeadlessSketchProfile' },
        axis: { $ref: '#/definitions/HeadlessRevolveAxisSpec' },
        angle: { type: 'number', exclusiveMinimum: 0, maximum: 360, default: 360 },
        isReversed: { type: 'boolean' },
        mergeSolids: { type: 'boolean' },
      },
    },
    HeadlessGrooveOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'profile', 'axis'],
      properties: {
        type: { type: 'string', const: 'GROOVE' },
        featureId: { type: 'string', minLength: 1 },
        sketchId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        plane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        profile: { $ref: '#/definitions/HeadlessSketchProfile' },
        axis: { $ref: '#/definitions/HeadlessRevolveAxisSpec' },
        angle: { type: 'number', exclusiveMinimum: 0, maximum: 360, default: 360 },
        isReversed: { type: 'boolean' },
      },
    },
    HeadlessHoleOperation: {
      description:
        'Standard drilled/counterbore/countersunk hole (diameters and depths in mm, angles in degrees). Cuts inward along -N (opposite to the sketch plane normal) by default, so placing a hole on an outer FACE cuts directly into the solid with isReversed: false.',
      type: 'object',
      additionalProperties: false,
      required: ['type', 'plane', 'centers', 'holeType', 'diameter'],
      properties: {
        type: { type: 'string', const: 'HOLE' },
        featureId: { type: 'string', minLength: 1 },
        sketchId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        plane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        centers: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/Point2D' },
        },
        holeType: { type: 'string', enum: ['SIMPLE', 'COUNTERBORE', 'COUNTERSUNK'] },
        diameter: { type: 'number', exclusiveMinimum: 0 },
        depth: { type: 'number', minimum: 0 },
        isThroughAll: { type: 'boolean' },
        cboreDiameter: { type: 'number', exclusiveMinimum: 0 },
        cboreDepth: { type: 'number', exclusiveMinimum: 0 },
        csinkDiameter: { type: 'number', exclusiveMinimum: 0 },
        csinkAngle: { type: 'number', exclusiveMinimum: 1, exclusiveMaximum: 179, default: 90 },
        tipAngle: { type: 'number', exclusiveMinimum: 1, maximum: 180, default: 180 },
        isReversed: { type: 'boolean' },
      },
    },
    HeadlessDraftOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'targetFaces', 'neutralPlane', 'angle'],
      properties: {
        type: { type: 'string', const: 'DRAFT' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        targetFaces: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/SemanticTopoSelector' },
        },
        neutralPlane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        angle: { type: 'number', minimum: 0.1, maximum: 45 },
        isReversed: { type: 'boolean' },
      },
    },
    HeadlessLoftSectionTransform: {
      description:
        'In-plane 2D transform applied in order: scale around sketch origin (0,0), rotateDeg (CCW around (0,0)), then translate (mm). Non-uniform scale {x,y} is supported for linear profiles (RECTANGLE, POLYGON, LINE entities).',
      type: 'object',
      additionalProperties: false,
      properties: {
        translate: { $ref: '#/definitions/Point2D' },
        rotateDeg: { type: 'number' },
        scale: {
          oneOf: [
            { type: 'number', exclusiveMinimum: 0 },
            {
              type: 'object',
              additionalProperties: false,
              required: ['x', 'y'],
              properties: {
                x: { type: 'number', exclusiveMinimum: 0 },
                y: { type: 'number', exclusiveMinimum: 0 },
              },
            },
          ],
        },
      },
    },
    HeadlessLoftSectionSpec: {
      type: 'object',
      additionalProperties: false,
      required: ['plane', 'profile'],
      properties: {
        sketchId: { type: 'string', minLength: 1 },
        plane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        profile: { $ref: '#/definitions/HeadlessSketchProfile' },
        transform: { $ref: '#/definitions/HeadlessLoftSectionTransform' },
      },
    },
    HeadlessLoftOperation: {
      description:
        'Multi-section loft solid/cut powered by OCCT BRepOffsetAPI_ThruSections. Each section can specify its own plane (e.g. offset datum plane) and optional 2D transform (translate, rotateDeg, scale) for twisted turbine/propeller blades.',
      type: 'object',
      additionalProperties: false,
      required: ['type', 'sections'],
      properties: {
        type: { type: 'string', const: 'LOFT' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        operation: { type: 'string', enum: ['ADD', 'SUBTRACT'], default: 'ADD' },
        sections: {
          type: 'array',
          minItems: 2,
          items: { $ref: '#/definitions/HeadlessLoftSectionSpec' },
        },
        isSolid: { type: 'boolean', default: true },
        isRuled: { type: 'boolean', default: false },
        isClosed: { type: 'boolean', default: false },
        useSmoothing: { type: 'boolean', default: false },
        mergeSolids: { type: 'boolean', default: true },
      },
    },
    HeadlessSweepSketchPathSpec: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'plane', 'entities'],
      properties: {
        kind: { type: 'string', const: 'SKETCH' },
        sketchId: { type: 'string', minLength: 1 },
        plane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        entities: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/HeadlessSketchEntitySpec' },
        },
      },
    },
    HeadlessSweepEdgesPathSpec: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'targets'],
      properties: {
        kind: { type: 'string', const: 'EDGES' },
        targets: {
          type: 'array',
          minItems: 1,
          items: {
            allOf: [
              { $ref: '#/definitions/SemanticTopoSelector' },
              {
                type: 'object',
                properties: {
                  subType: { type: 'string', const: 'EDGE' },
                },
              },
            ],
          },
        },
      },
    },
    HeadlessSweepPathSpec: {
      oneOf: [
        { $ref: '#/definitions/HeadlessSweepSketchPathSpec' },
        { $ref: '#/definitions/HeadlessSweepEdgesPathSpec' },
      ],
    },
    HeadlessSweepOperation: {
      description:
        'Profile-along-path sweep solid/cut powered by OCCT BRepOffsetAPI_MakePipeShell. Supports a 2D SKETCH path (LINE/ARC/CIRCLE entities on any datum/face plane) or EDGES selected from the existing solid.',
      type: 'object',
      additionalProperties: false,
      required: ['type', 'profilePlane', 'profile', 'path'],
      properties: {
        type: { type: 'string', const: 'SWEEP' },
        featureId: { type: 'string', minLength: 1 },
        profileSketchId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        operation: { type: 'string', enum: ['ADD', 'SUBTRACT'], default: 'ADD' },
        profilePlane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        profile: { $ref: '#/definitions/HeadlessSketchProfile' },
        path: { $ref: '#/definitions/HeadlessSweepPathSpec' },
        orientationMode: {
          type: 'string',
          enum: ['STANDARD', 'FRENET', 'FIXED', 'BINORMAL'],
          default: 'STANDARD',
        },
        binormalVector: { $ref: '#/definitions/Vector3D' },
        transitionMode: {
          type: 'string',
          enum: ['TRANSFORMED', 'RIGHT_CORNER', 'ROUND_CORNER'],
          default: 'TRANSFORMED',
        },
        mergeSolids: { type: 'boolean', default: true },
      },
    },
    HeadlessRefExpression: {
      type: 'object',
      additionalProperties: false,
      required: ['$ref'],
      properties: {
        $ref: { type: 'string', minLength: 1 },
      },
    },
    HeadlessPatternTargetRef: {
      oneOf: [
        { type: 'string', minLength: 1 },
        { $ref: '#/definitions/HeadlessRefExpression' },
      ],
    },
    HeadlessPatternAxisSpec: {
      type: 'object',
      additionalProperties: false,
      required: ['direction'],
      properties: {
        origin: { $ref: '#/definitions/Vector3D' },
        direction: { $ref: '#/definitions/Vector3D' },
      },
    },
    HeadlessPatternAxisInput: {
      oneOf: [
        { type: 'string', enum: [...PATTERN_NAMED_AXES] },
        { $ref: '#/definitions/HeadlessPatternAxisSpec' },
      ],
    },
    HeadlessPatternDirectionInput: {
      oneOf: [
        { type: 'string', enum: [...PATTERN_NAMED_AXES] },
        { $ref: '#/definitions/Vector3D' },
      ],
    },
    HeadlessPatternOperation: {
      description:
        '3D feature pattern reusing the existing UI pattern core (makeCircularPattern / makeLinearPattern). Supports POLAR (axis, count, totalAngle default 360 equal spacing) and LINEAR (direction default axis-x, spacing, count, optional 2nd direction). Target prior features via featureId string or { "$ref": "<commandId>.featureId" }.',
      type: 'object',
      additionalProperties: false,
      required: ['type', 'patternType', 'sourceFeatureIds', 'count'],
      properties: {
        type: { type: 'string', const: 'PATTERN' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        patternType: { type: 'string', enum: [...PATTERN_MODES] },
        sourceFeatureIds: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        },
        count: { type: 'integer', minimum: 2 },
        axis: {
          $ref: '#/definitions/HeadlessPatternAxisInput',
          description: 'POLAR rotation axis; defaults to "axis-y" through origin (0,0,0).',
        },
        totalAngle: { type: 'number', exclusiveMinimum: 0, maximum: 360, default: 360 },
        isEqualSpacing: { type: 'boolean', default: true },
        direction: {
          $ref: '#/definitions/HeadlessPatternDirectionInput',
          description: 'LINEAR direction 1; defaults to "axis-x" (1,0,0).',
        },
        spacing: { type: 'number', exclusiveMinimum: 0 },
        direction2: { $ref: '#/definitions/HeadlessPatternDirectionInput' },
        count2: { type: 'integer', minimum: 1 },
        spacing2: { type: 'number', exclusiveMinimum: 0 },
        isReversed2: { type: 'boolean', default: false },
        isReversed: { type: 'boolean', default: false },
        skippedInstances: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
        },
        mergeSolids: { type: 'boolean', default: true },
      },
    },
    HeadlessExportOperation: {
      description: 'Read-only verified Part export (STEP, STL, OBJ, GLB) returning base64 and browser blobUrl.',
      type: 'object',
      additionalProperties: false,
      required: ['type', 'format'],
      properties: {
        type: { type: 'string', const: 'EXPORT' },
        format: { type: 'string', enum: [...EXPORT_FORMATS] },
        featureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        filename: { type: 'string', minLength: 1 },
        linearDeflection: { type: 'number', exclusiveMinimum: 0, default: 0.1 },
        delivery: { type: 'string', enum: [...EXPORT_DELIVERIES], default: 'BOTH' },
        download: { type: 'boolean', default: false },
      },
    },
    HeadlessEditFeatureOperation: {
      description: 'Edit existing Part feature parameters by featureId (or $ref) and rebuild via DAGEngine.',
      type: 'object',
      additionalProperties: false,
      required: ['type', 'featureId', 'params'],
      properties: {
        type: { type: 'string', const: 'EDIT_FEATURE' },
        featureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        name: { type: 'string', minLength: 1 },
        params: { type: 'object', minProperties: 1 },
      },
    },
    HeadlessSuppressOperation: {
      description: 'Suppress a Part feature by featureId (or $ref) and recompute DAG.',
      type: 'object',
      additionalProperties: false,
      required: ['type', 'featureId'],
      properties: {
        type: { type: 'string', const: 'SUPPRESS' },
        featureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
      },
    },
    HeadlessUnsuppressOperation: {
      description: 'Unsuppress a Part feature by featureId (or $ref) and recompute DAG.',
      type: 'object',
      additionalProperties: false,
      required: ['type', 'featureId'],
      properties: {
        type: { type: 'string', const: 'UNSUPPRESS' },
        featureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
      },
    },
    HeadlessDeleteFeatureOperation: {
      description: 'Delete a Part feature by featureId (or $ref) with dependency check (cascade optional).',
      type: 'object',
      additionalProperties: false,
      required: ['type', 'featureId'],
      properties: {
        type: { type: 'string', const: 'DELETE_FEATURE' },
        featureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        cascade: { type: 'boolean', default: false },
      },
    },
    HeadlessDatumPlaneOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'mode', 'basePlane'],
      properties: {
        type: { type: 'string', const: 'DATUM_PLANE' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        mode: { type: 'string', enum: ['OFFSET', 'ANGLE', 'MIDPLANE'] },
        basePlane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        secondPlane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        offset: { type: 'number' },
        flipNormal: { type: 'boolean', default: false },
        angle: { type: 'number', minimum: -360, maximum: 360 },
        rotationAxis: { $ref: '#/definitions/HeadlessAxisRef' },
      },
    },
    HeadlessDatumLineOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'mode'],
      properties: {
        type: { type: 'string', const: 'DATUM_LINE' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        mode: {
          type: 'string',
          enum: ['TWO_POINTS', 'TWO_PLANES', 'CYLINDER_AXIS', 'POINT_NORMAL', 'EDGE'],
        },
        point1: { $ref: '#/definitions/HeadlessPointRef' },
        point2: { $ref: '#/definitions/HeadlessPointRef' },
        plane1: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        plane2: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        target: { $ref: '#/definitions/SemanticTopoSelector' },
        normalPlane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        normalDirection: { $ref: '#/definitions/Vector3D' },
        isReversed: { type: 'boolean', default: false },
        displayLength: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    HeadlessDatumPointOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'mode'],
      properties: {
        type: { type: 'string', const: 'DATUM_POINT' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        mode: {
          type: 'string',
          enum: ['COORDINATES', 'CENTER_OF_MASS', 'ON_CURVE_RATIO', 'THREE_PLANES', 'MIDPOINT'],
        },
        coordinates: { $ref: '#/definitions/Vector3D' },
        curveRatio: { type: 'number', minimum: 0, maximum: 1 },
        target: { $ref: '#/definitions/SemanticTopoSelector' },
        datumLineId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        planes: {
          type: 'array',
          minItems: 3,
          maxItems: 3,
          items: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        },
        point1: { $ref: '#/definitions/HeadlessPointRef' },
        point2: { $ref: '#/definitions/HeadlessPointRef' },
      },
    },
    HeadlessHelixOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'definitionMode', 'radius'],
      properties: {
        type: { type: 'string', const: 'HELIX' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        basePlane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        center2D: { $ref: '#/definitions/Point2D' },
        definitionMode: {
          type: 'string',
          enum: ['PITCH_AND_REVOLUTIONS', 'HEIGHT_AND_REVOLUTIONS', 'HEIGHT_AND_PITCH', 'VARIABLE_PITCH'],
        },
        radius: { type: 'number', exclusiveMinimum: 0 },
        pitch: { type: 'number', exclusiveMinimum: 0 },
        height: { type: 'number', exclusiveMinimum: 0 },
        revolutions: { type: 'number', exclusiveMinimum: 0 },
        startAngleDeg: { type: 'number', default: 0 },
        handedness: { type: 'string', enum: ['RIGHT_HAND', 'LEFT_HAND'], default: 'RIGHT_HAND' },
        reverseDirection: { type: 'boolean', default: false },
        taperAngleDeg: { type: 'number', exclusiveMinimum: -85, exclusiveMaximum: 85 },
        taperOutward: { type: 'boolean', default: false },
        variablePitchRegions: {
          type: 'array',
          minItems: 2,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['revolution', 'pitch'],
            properties: {
              revolution: { type: 'number', minimum: 0 },
              pitch: { type: 'number', exclusiveMinimum: 0 },
              diameter: { type: 'number', exclusiveMinimum: 0 },
            },
          },
        },
      },
    },
    HeadlessRibOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'profile', 'thickness'],
      properties: {
        type: { type: 'string', const: 'RIB' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        sketchName: { type: 'string', minLength: 1 },
        plane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        profile: { $ref: '#/definitions/HeadlessSketchProfile' },
        thickness: { type: 'number', exclusiveMinimum: 0 },
        thicknessSide: { type: 'string', enum: ['BOTH', 'FIRST', 'SECOND'], default: 'BOTH' },
        extrusionMode: {
          type: 'string',
          enum: ['PARALLEL_TO_SKETCH', 'NORMAL_TO_SKETCH'],
          default: 'PARALLEL_TO_SKETCH',
        },
        flipMaterialSide: { type: 'boolean', default: false },
        draftAngle: { type: 'number', minimum: 0, maximum: 45 },
        draftOutward: { type: 'boolean', default: false },
      },
    },
    HeadlessBooleanOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'operation', 'targetBodyFeatureId', 'toolBodyFeatureIds'],
      properties: {
        type: { type: 'string', const: 'BOOLEAN' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        operation: { type: 'string', enum: ['FUSE', 'CUT', 'COMMON'] },
        targetBodyFeatureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        toolBodyFeatureIds: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        },
        keepTools: { type: 'boolean', default: false },
      },
    },
    HeadlessSplitToolSpec: {
      oneOf: [
        { $ref: '#/definitions/HeadlessDefaultPlaneSpec' },
        { $ref: '#/definitions/HeadlessDatumPlaneSpec' },
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'selector'],
          properties: {
            kind: { type: 'string', const: 'FACE' },
            selector: { $ref: '#/definitions/SemanticTopoSelector' },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'plane', 'profile'],
          properties: {
            kind: { type: 'string', const: 'SKETCH' },
            plane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
            profile: { $ref: '#/definitions/HeadlessSketchProfile' },
          },
        },
      ],
    },
    HeadlessSplitOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'tools'],
      properties: {
        type: { type: 'string', const: 'SPLIT' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        mode: {
          type: 'string',
          enum: ['SPLIT', 'SLICE_APART', 'BOOLEAN_FRAGMENTS'],
          default: 'SPLIT',
        },
        tools: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/HeadlessSplitToolSpec' },
        },
        targetSolidFeatureIds: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        },
        keptBodyIndices: {
          type: 'array',
          minItems: 1,
          items: { type: 'integer', minimum: 0 },
        },
        consumeCutBodies: { type: 'boolean', default: true },
      },
    },
    HeadlessMirrorOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'mirrorPlane'],
      properties: {
        type: { type: 'string', const: 'MIRROR' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        mirrorPlane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        sourceFeatureIds: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        },
        mergeSolids: { type: 'boolean', default: true },
      },
    },
    HeadlessMeasureTarget: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'selector'],
          properties: {
            kind: { type: 'string', const: 'TOPO' },
            selector: { $ref: '#/definitions/SemanticTopoSelector' },
            featureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'planeId'],
          properties: {
            kind: { type: 'string', const: 'DATUM_PLANE' },
            planeId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'lineId'],
          properties: {
            kind: { type: 'string', const: 'DATUM_LINE' },
            lineId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'pointId'],
          properties: {
            kind: { type: 'string', const: 'DATUM_POINT' },
            pointId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'point'],
          properties: {
            kind: { type: 'string', const: 'POINT3D' },
            point: { $ref: '#/definitions/Vector3D' },
          },
        },
      ],
    },
    HeadlessMeasureOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'targets'],
      properties: {
        type: { type: 'string', const: 'MEASURE' },
        targets: {
          type: 'array',
          minItems: 1,
          maxItems: 2,
          items: { $ref: '#/definitions/HeadlessMeasureTarget' },
        },
        measureType: {
          type: 'string',
          enum: [...MEASURE_MODES],
          default: 'AUTO',
        },
      },
    },
    HeadlessClearanceTarget: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'featureId'],
          properties: {
            kind: { type: 'string', const: 'FEATURE_SOLID' },
            featureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'selector'],
          properties: {
            kind: { type: 'string', const: 'TOPO' },
            selector: { $ref: '#/definitions/SemanticTopoSelector' },
            featureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
          },
        },
      ],
    },
    HeadlessClearanceOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type'],
      properties: {
        type: { type: 'string', const: 'CLEARANCE' },
        featureIds: {
          type: 'array',
          minItems: 2,
          items: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        },
        targetA: { $ref: '#/definitions/HeadlessClearanceTarget' },
        targetB: { $ref: '#/definitions/HeadlessClearanceTarget' },
        minClearance: { type: 'number', minimum: 0, default: 0 },
        fuzzyToleranceMm: { type: 'number', exclusiveMinimum: 0, default: 0.0001 },
      },
    },
    HeadlessDraftPullDirectionSpec: {
      oneOf: [
        { $ref: '#/definitions/HeadlessAxisRef' },
        { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
      ],
    },
    HeadlessDraftAnalysisOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'pullDirection'],
      properties: {
        type: { type: 'string', const: 'DRAFT_ANALYSIS' },
        pullDirection: { $ref: '#/definitions/HeadlessDraftPullDirectionSpec' },
        reversePullDirection: { type: 'boolean', default: false },
        minDraftAngleDeg: { type: 'number', minimum: 0, exclusiveMaximum: 90, default: 1 },
        faces: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/SemanticTopoSelector' },
        },
        featureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        angleToleranceDeg: { type: 'number', minimum: 0, exclusiveMaximum: 45, default: 0.05 },
      },
    },
    HeadlessGlobalVariableOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'action'],
      properties: {
        type: { type: 'string', const: 'GLOBAL_VARIABLE' },
        action: { type: 'string', enum: ['SET', 'BATCH_SET', 'DELETE', 'LIST', 'EVALUATE'] },
        name: { type: 'string', minLength: 1 },
        expression: { type: 'string', minLength: 1 },
        unit: { type: 'string', enum: ['mm', 'deg'], default: 'mm' },
        description: { type: 'string' },
        variables: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'expression'],
            properties: {
              name: { type: 'string', minLength: 1 },
              expression: { type: 'string', minLength: 1 },
              unit: { type: 'string', enum: ['mm', 'deg'] },
              description: { type: 'string' },
            },
          },
        },
      },
    },
    HeadlessSketchEntityInput: {
      type: 'object',
      required: ['type'],
      properties: {
        type: { type: 'string', enum: ['POINT', 'LINE', 'CIRCLE', 'ARC', 'SLOT'] },
        id: { type: 'string', minLength: 1 },
        isConstruction: { type: 'boolean', default: false },
      },
    },
    HeadlessSketchConstraintInput: {
      type: 'object',
      required: ['type', 'targets'],
      properties: {
        id: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        type: { type: 'string', enum: [...SKETCH_CONSTRAINT_TYPES] },
        targets: { type: 'array', minItems: 1, items: { type: 'object' } },
        value: { type: 'number' },
        expression: { type: 'string', minLength: 1 },
        isDriving: { type: 'boolean', default: true },
        isActive: { type: 'boolean', default: true },
      },
    },
    HeadlessSketchConstraintUpdateInput: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', minLength: 1 },
        value: { type: 'number' },
        expression: { type: ['string', 'null'] },
        isDriving: { type: 'boolean' },
        isActive: { type: 'boolean' },
      },
    },
    HeadlessSketchOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'action'],
      properties: {
        type: { type: 'string', const: 'SKETCH' },
        action: { type: 'string', enum: [...SKETCH_ACTIONS] },
        featureId: { type: 'string', minLength: 1 },
        sketchId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        name: { type: 'string', minLength: 1 },
        plane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        planeOffset: { type: 'number' },
        planeReversed: { type: 'boolean' },
        profile: { $ref: '#/definitions/HeadlessSketchProfile' },
        entities: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/HeadlessSketchEntityInput' },
        },
        entityIds: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
        removeEntityIds: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
        constraints: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/HeadlessSketchConstraintInput' },
        },
        updates: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/definitions/HeadlessSketchConstraintUpdateInput' },
        },
        constraintIds: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
        removeConstraintIds: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
        solve: { type: 'boolean', default: true },
        allowOverConstrained: { type: 'boolean', default: false },
      },
    },
    HeadlessSurfaceExtrudeOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'profile', 'depth'],
      properties: {
        type: { type: 'string', const: 'SURFACE_EXTRUDE' },
        featureId: { type: 'string', minLength: 1 },
        sketchId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        plane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        profile: { $ref: '#/definitions/HeadlessSketchProfile' },
        depth: { type: 'number', exclusiveMinimum: 0 },
        depth2: { type: 'number', exclusiveMinimum: 0 },
        isSymmetric: { type: 'boolean', default: false },
        isReversed: { type: 'boolean', default: false },
        draftAngle: { type: 'number' },
      },
    },
    HeadlessSurfaceRevolveOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'profile', 'axis'],
      properties: {
        type: { type: 'string', const: 'SURFACE_REVOLVE' },
        featureId: { type: 'string', minLength: 1 },
        sketchId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        plane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        profile: { $ref: '#/definitions/HeadlessSketchProfile' },
        axis: { $ref: '#/definitions/HeadlessRevolveAxisSpec' },
        angle: { type: 'number', exclusiveMinimum: 0, maximum: 360, default: 360 },
        isReversed: { type: 'boolean', default: false },
      },
    },
    HeadlessSurfaceSweepOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'profilePlane', 'profile', 'path'],
      properties: {
        type: { type: 'string', const: 'SURFACE_SWEEP' },
        featureId: { type: 'string', minLength: 1 },
        profileSketchId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        profilePlane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        profile: { $ref: '#/definitions/HeadlessSketchProfile' },
        path: { $ref: '#/definitions/HeadlessSweepPathSpec' },
        orientationMode: { type: 'string', enum: ['STANDARD', 'FRENET', 'FIXED', 'BINORMAL'], default: 'STANDARD' },
        binormalVector: { $ref: '#/definitions/Vector3D' },
        transitionMode: { type: 'string', enum: ['TRANSFORMED', 'RIGHT_CORNER', 'ROUND_CORNER'], default: 'TRANSFORMED' },
        twistAngleDeg: { type: 'number' },
        autoAlignProfile: { type: 'boolean' },
        flipNormal: { type: 'boolean' },
      },
    },
    HeadlessSurfaceLoftOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'sections'],
      properties: {
        type: { type: 'string', const: 'SURFACE_LOFT' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        sections: { type: 'array', minItems: 2, items: { $ref: '#/definitions/HeadlessLoftSectionSpec' } },
        isRuled: { type: 'boolean', default: false },
        isClosed: { type: 'boolean', default: false },
        seamlessClosed: { type: 'boolean', default: false },
        useSmoothing: { type: 'boolean', default: false },
        stationDensity: { type: 'integer', minimum: 2 },
        tolerance: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    HeadlessSurfaceFillOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'boundaries'],
      properties: {
        type: { type: 'string', const: 'SURFACE_FILL' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        boundaries: { type: 'array', minItems: 2, items: { type: 'object' } },
        passingPoints: { type: 'array', items: { $ref: '#/definitions/Vector3D' } },
        degree: { type: 'integer', minimum: 2, maximum: 8 },
        nbPtsOnCur: { type: 'integer', minimum: 2 },
        nbIter: { type: 'integer', minimum: 1 },
      },
    },
    HeadlessSurfaceSewOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'surfaceFeatureIds'],
      properties: {
        type: { type: 'string', const: 'SURFACE_SEW' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        surfaceFeatureIds: { type: 'array', minItems: 1, items: { $ref: '#/definitions/HeadlessPatternTargetRef' } },
        tolerance: { type: 'number', exclusiveMinimum: 0 },
        tryFormSolid: { type: 'boolean', default: false },
      },
    },
    HeadlessSurfaceTrimOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'targetSurfaceFeatureId', 'tool'],
      properties: {
        type: { type: 'string', const: 'SURFACE_TRIM' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        targetSurfaceFeatureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        tool: { type: 'object' },
        keepSeedPoint: { $ref: '#/definitions/Vector3D' },
        keepRegionIndex: { type: 'integer', minimum: 0 },
        isReversed: { type: 'boolean', default: false },
      },
    },
    HeadlessSurfaceOffsetOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'targetFaces', 'offsetDistance'],
      properties: {
        type: { type: 'string', const: 'SURFACE_OFFSET' },
        featureId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        sourceFeatureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        targetFaces: { type: 'array', minItems: 1, items: { $ref: '#/definitions/SemanticTopoSelector' } },
        offsetDistance: { type: 'number' },
        isReversed: { type: 'boolean', default: false },
      },
    },
    HeadlessPartingLineOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'pullDirection'],
      properties: {
        type: { type: 'string', const: 'PARTING_LINE' },
        featureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        pullDirection: { type: 'object' },
        reversePullDirection: { type: 'boolean', default: false },
        angleToleranceDeg: { type: 'number', minimum: 0, maximum: 45 },
        edgeTargets: { type: 'array', minItems: 1, items: { $ref: '#/definitions/SemanticTopoSelector' } },
      },
    },
    HeadlessPartingSurfaceOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type'],
      properties: {
        type: { type: 'string', const: 'PARTING_SURFACE' },
        featureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        name: { type: 'string', minLength: 1 },
        mode: { type: 'string', enum: [...PARTING_SURFACE_MODES], default: 'AUTO_PARTING_LINE' },
        pullDirection: { type: 'object' },
        reversePullDirection: { type: 'boolean', default: false },
        partingPlane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        edgeTargets: { type: 'array', minItems: 1, items: { $ref: '#/definitions/SemanticTopoSelector' } },
        extensionDistance: { type: 'number', exclusiveMinimum: 0, default: 20 },
        angleToleranceDeg: { type: 'number', minimum: 0, maximum: 45 },
      },
    },
    HeadlessCoreCavityOperation: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'pullDirection'],
      properties: {
        type: { type: 'string', const: 'CORE_CAVITY' },
        featureId: { $ref: '#/definitions/HeadlessPatternTargetRef' },
        name: { type: 'string', minLength: 1 },
        pullDirection: { type: 'object' },
        reversePullDirection: { type: 'boolean', default: false },
        partingPlane: { $ref: '#/definitions/HeadlessSketchPlaneSpec' },
        partingElevation: { type: 'number' },
        edgeTargets: { type: 'array', minItems: 1, items: { $ref: '#/definitions/SemanticTopoSelector' } },
        blockMargin: { type: 'object' },
        angleToleranceDeg: { type: 'number', minimum: 0, maximum: 45 },
      },
    },
    HeadlessOperation: {
      oneOf: [
        { $ref: '#/definitions/HeadlessFilletOperation' },
        { $ref: '#/definitions/HeadlessChamferOperation' },
        { $ref: '#/definitions/HeadlessThickSolidOperation' },
        { $ref: '#/definitions/HeadlessPadOperation' },
        { $ref: '#/definitions/HeadlessPocketOperation' },
        { $ref: '#/definitions/HeadlessRevolveOperation' },
        { $ref: '#/definitions/HeadlessGrooveOperation' },
        { $ref: '#/definitions/HeadlessHoleOperation' },
        { $ref: '#/definitions/HeadlessDraftOperation' },
        { $ref: '#/definitions/HeadlessLoftOperation' },
        { $ref: '#/definitions/HeadlessSweepOperation' },
        { $ref: '#/definitions/HeadlessPatternOperation' },
        { $ref: '#/definitions/HeadlessDatumPlaneOperation' },
        { $ref: '#/definitions/HeadlessDatumLineOperation' },
        { $ref: '#/definitions/HeadlessDatumPointOperation' },
        { $ref: '#/definitions/HeadlessHelixOperation' },
        { $ref: '#/definitions/HeadlessRibOperation' },
        { $ref: '#/definitions/HeadlessBooleanOperation' },
        { $ref: '#/definitions/HeadlessSplitOperation' },
        { $ref: '#/definitions/HeadlessMirrorOperation' },
        { $ref: '#/definitions/HeadlessMeasureOperation' },
        { $ref: '#/definitions/HeadlessClearanceOperation' },
        { $ref: '#/definitions/HeadlessDraftAnalysisOperation' },
        { $ref: '#/definitions/HeadlessGlobalVariableOperation' },
        { $ref: '#/definitions/HeadlessSketchOperation' },
        { $ref: '#/definitions/HeadlessSurfaceExtrudeOperation' },
        { $ref: '#/definitions/HeadlessSurfaceRevolveOperation' },
        { $ref: '#/definitions/HeadlessSurfaceSweepOperation' },
        { $ref: '#/definitions/HeadlessSurfaceLoftOperation' },
        { $ref: '#/definitions/HeadlessSurfaceFillOperation' },
        { $ref: '#/definitions/HeadlessSurfaceSewOperation' },
        { $ref: '#/definitions/HeadlessSurfaceTrimOperation' },
        { $ref: '#/definitions/HeadlessSurfaceOffsetOperation' },
        { $ref: '#/definitions/HeadlessPartingLineOperation' },
        { $ref: '#/definitions/HeadlessPartingSurfaceOperation' },
        { $ref: '#/definitions/HeadlessCoreCavityOperation' },
        { $ref: '#/definitions/HeadlessExportOperation' },
        { $ref: '#/definitions/HeadlessEditFeatureOperation' },
        { $ref: '#/definitions/HeadlessSuppressOperation' },
        { $ref: '#/definitions/HeadlessUnsuppressOperation' },
        { $ref: '#/definitions/HeadlessDeleteFeatureOperation' },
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

  const modeValid = value.mode === undefined || isOneOf(value.mode, FILLET_MODES);
  if (!modeValid) {
    issues.push({
      path: `${path}.mode`,
      code: 'INVALID_ENUM',
      message: `mode must be one of: ${FILLET_MODES.join(', ')}.`,
    });
    ok = false;
  }

  const resolvedMode: 'CONSTANT' | 'VARIABLE' =
    value.mode === 'VARIABLE' ? 'VARIABLE' : 'CONSTANT';

  if (value.tangentPropagation !== undefined && typeof value.tangentPropagation !== 'boolean') {
    issues.push({
      path: `${path}.tangentPropagation`,
      code: 'INVALID_TYPE',
      message: 'tangentPropagation must be a boolean when provided.',
    });
    ok = false;
  }

  let targets: SemanticTopoSelector[] | undefined;
  let variableSpecs: HeadlessVariableFilletEdgeSpec[] | undefined;

  if (resolvedMode === 'VARIABLE') {
    if (value.radius !== undefined && (!isFiniteNumber(value.radius) || value.radius <= 0)) {
      issues.push({
        path: `${path}.radius`,
        code: 'INVALID_NUMBER',
        message: 'radius must be a finite number greater than 0 when provided.',
      });
      ok = false;
    }

    if (value.targets !== undefined) {
      if (!Array.isArray(value.targets)) {
        issues.push({
          path: `${path}.targets`,
          code: 'INVALID_TYPE',
          message: 'targets must be an array of selectors when provided.',
        });
        ok = false;
      } else {
        const parsedTargets: SemanticTopoSelector[] = [];
        for (let i = 0; i < value.targets.length; i += 1) {
          const selector = validateSelector(value.targets[i], `${path}.targets[${i}]`, issues);
          if (selector !== undefined) {
            parsedTargets.push(selector);
          } else {
            ok = false;
          }
        }
        if (parsedTargets.length > 0) {
          targets = parsedTargets;
        }
      }
    }

    if (!Array.isArray(value.variableSpecs) || value.variableSpecs.length === 0) {
      issues.push({
        path: `${path}.variableSpecs`,
        code: 'NON_EMPTY_ARRAY_REQUIRED',
        message: 'variableSpecs must be a non-empty array when mode is "VARIABLE".',
      });
      ok = false;
    } else {
      const parsedSpecs: HeadlessVariableFilletEdgeSpec[] = [];
      for (let i = 0; i < value.variableSpecs.length; i += 1) {
        const rawSpec = value.variableSpecs[i];
        const specPath = `${path}.variableSpecs[${i}]`;
        if (!isPlainObject(rawSpec)) {
          issues.push({
            path: specPath,
            code: 'INVALID_TYPE',
            message: 'variableSpecs item must be an object.',
          });
          ok = false;
          continue;
        }

        rejectUnknownKeys(rawSpec, VARIABLE_FILLET_SPEC_KEYS, specPath, issues);
        let specOk = true;

        const target = validateSelector(rawSpec.target, `${specPath}.target`, issues);
        if (target === undefined) {
          specOk = false;
        } else if (target.subType !== 'EDGE') {
          issues.push({
            path: `${specPath}.target.subType`,
            code: 'INVALID_ENUM',
            message: 'variableSpecs target selector subType must be "EDGE".',
          });
          specOk = false;
        }

        if (!isFiniteNumber(rawSpec.startRadius) || rawSpec.startRadius <= 0) {
          issues.push({
            path: `${specPath}.startRadius`,
            code: 'INVALID_NUMBER',
            message: 'startRadius must be a finite number greater than 0.',
          });
          specOk = false;
        }

        if (!isFiniteNumber(rawSpec.endRadius) || rawSpec.endRadius <= 0) {
          issues.push({
            path: `${specPath}.endRadius`,
            code: 'INVALID_NUMBER',
            message: 'endRadius must be a finite number greater than 0.',
          });
          specOk = false;
        }

        if (
          rawSpec.transitionMode !== undefined &&
          !isOneOf(rawSpec.transitionMode, FILLET_TRANSITION_MODES)
        ) {
          issues.push({
            path: `${specPath}.transitionMode`,
            code: 'INVALID_ENUM',
            message: `transitionMode must be one of: ${FILLET_TRANSITION_MODES.join(', ')}.`,
          });
          specOk = false;
        }

        let controlPoints: HeadlessVariableFilletControlPoint[] | undefined;
        if (rawSpec.controlPoints !== undefined) {
          if (!Array.isArray(rawSpec.controlPoints)) {
            issues.push({
              path: `${specPath}.controlPoints`,
              code: 'INVALID_TYPE',
              message: 'controlPoints must be an array when provided.',
            });
            specOk = false;
          } else {
            const parsedCps: HeadlessVariableFilletControlPoint[] = [];
            let prevU = -Infinity;
            for (let k = 0; k < rawSpec.controlPoints.length; k += 1) {
              const rawCp = rawSpec.controlPoints[k];
              const cpPath = `${specPath}.controlPoints[${k}]`;
              if (!isPlainObject(rawCp)) {
                issues.push({
                  path: cpPath,
                  code: 'INVALID_TYPE',
                  message: 'controlPoint must be an object.',
                });
                specOk = false;
                continue;
              }
              rejectUnknownKeys(rawCp, VARIABLE_FILLET_CP_KEYS, cpPath, issues);
              let cpOk = true;
              const uVal = rawCp.u;
              if (!isFiniteNumber(uVal) || uVal <= 0 || uVal >= 1) {
                issues.push({
                  path: `${cpPath}.u`,
                  code: 'INVALID_NUMBER',
                  message: 'controlPoint u must be a finite number strictly in (0, 1).',
                });
                cpOk = false;
              } else if (uVal <= prevU) {
                issues.push({
                  path: `${cpPath}.u`,
                  code: 'INVALID_ORDER',
                  message: 'controlPoints u values must be strictly increasing.',
                });
                cpOk = false;
              } else {
                prevU = uVal;
              }

              const rVal = rawCp.radius;
              if (!isFiniteNumber(rVal) || rVal <= 0) {
                issues.push({
                  path: `${cpPath}.radius`,
                  code: 'INVALID_NUMBER',
                  message: 'controlPoint radius must be a finite number greater than 0.',
                });
                cpOk = false;
              }

              if (cpOk && isFiniteNumber(uVal) && isFiniteNumber(rVal)) {
                parsedCps.push({
                  u: uVal,
                  radius: rVal,
                });
              } else {
                specOk = false;
              }
            }
            controlPoints = parsedCps;
          }
        }

        if (specOk && target) {
          const spec: HeadlessVariableFilletEdgeSpec = {
            target,
            startRadius: rawSpec.startRadius as number,
            endRadius: rawSpec.endRadius as number,
          };
          if (controlPoints !== undefined) {
            spec.controlPoints = controlPoints;
          }
          if (rawSpec.transitionMode !== undefined) {
            spec.transitionMode = rawSpec.transitionMode as 'LINEAR' | 'SMOOTH';
          }
          parsedSpecs.push(spec);
        } else {
          ok = false;
        }
      }
      variableSpecs = parsedSpecs;
    }
  } else {
    if (!isFiniteNumber(value.radius) || value.radius <= 0) {
      issues.push({
        path: `${path}.radius`,
        code: 'INVALID_NUMBER',
        message: 'radius must be a finite number greater than 0.',
      });
      ok = false;
    }

    const parsedTargets: SemanticTopoSelector[] = [];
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
          parsedTargets.push(selector);
        } else {
          ok = false;
        }
      }
    }
    targets = parsedTargets;
  }

  if (!ok) {
    return undefined;
  }

  const operation: HeadlessFilletOperation = {
    type: 'FILLET',
  };
  if (value.featureId !== undefined) {
    operation.featureId = value.featureId as string;
  }
  if (value.name !== undefined) {
    operation.name = value.name as string;
  }
  if (value.mode !== undefined) {
    operation.mode = resolvedMode;
  }
  if (value.radius !== undefined) {
    operation.radius = value.radius as number;
  }
  if (targets !== undefined) {
    operation.targets = targets;
  }
  if (variableSpecs !== undefined) {
    operation.variableSpecs = variableSpecs;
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

  if (!isFiniteNumber(value.thickness) || value.thickness === 0) {
    issues.push({
      path: `${path}.thickness`,
      code: 'INVALID_NUMBER',
      message: 'thickness must be a finite non-zero number.',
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

function validatePoint2D(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): Point2D | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Expected a Point2D object { x, y }.' });
    return undefined;
  }
  rejectUnknownKeys(value, POINT2D_KEYS, path, issues);

  let ok = true;
  if (!isFiniteNumber(value.x)) {
    issues.push({ path: `${path}.x`, code: 'INVALID_NUMBER', message: 'Expected a finite number.' });
    ok = false;
  }
  if (!isFiniteNumber(value.y)) {
    issues.push({ path: `${path}.y`, code: 'INVALID_NUMBER', message: 'Expected a finite number.' });
    ok = false;
  }
  if (!ok) {
    return undefined;
  }
  return { x: value.x as number, y: value.y as number };
}

function validateSketchPlaneSpec(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSketchPlaneSpec | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Expected a sketch plane spec object.' });
    return undefined;
  }

  let ok = true;
  if (value.offset !== undefined && !isFiniteNumber(value.offset)) {
    issues.push({
      path: `${path}.offset`,
      code: 'INVALID_NUMBER',
      message: 'offset must be a finite number when provided.',
    });
    ok = false;
  }
  if (value.reversed !== undefined && typeof value.reversed !== 'boolean') {
    issues.push({
      path: `${path}.reversed`,
      code: 'INVALID_TYPE',
      message: 'reversed must be a boolean when provided.',
    });
    ok = false;
  }

  if (value.kind === 'DEFAULT_PLANE') {
    rejectUnknownKeys(value, DEFAULT_PLANE_SPEC_KEYS, path, issues);
    if (!isOneOf(value.planeId, DEFAULT_PLANE_IDS)) {
      issues.push({
        path: `${path}.planeId`,
        code: 'INVALID_ENUM',
        message: `planeId must be one of: ${DEFAULT_PLANE_IDS.join(', ')}.`,
      });
      ok = false;
    }
    if (!ok) {
      return undefined;
    }
    const plane: HeadlessSketchPlaneSpec = {
      kind: 'DEFAULT_PLANE',
      planeId: value.planeId as HeadlessDefaultPlaneId,
    };
    if (value.offset !== undefined) {
      plane.offset = value.offset as number;
    }
    if (value.reversed !== undefined) {
      plane.reversed = value.reversed as boolean;
    }
    return plane;
  }

  if (value.kind === 'DATUM_PLANE') {
    rejectUnknownKeys(value, DATUM_PLANE_SPEC_KEYS, path, issues);
    const planeId = validateFeatureTargetRef(value.planeId, `${path}.planeId`, issues);
    if (!ok || !planeId) {
      return undefined;
    }
    const plane: HeadlessSketchPlaneSpec = {
      kind: 'DATUM_PLANE',
      planeId,
    };
    if (value.offset !== undefined) {
      plane.offset = value.offset as number;
    }
    if (value.reversed !== undefined) {
      plane.reversed = value.reversed as boolean;
    }
    return plane;
  }

  if (value.kind === 'FACE') {
    rejectUnknownKeys(value, FACE_PLANE_SPEC_KEYS, path, issues);
    const selector = validateSelector(value.selector, `${path}.selector`, issues);
    if (selector === undefined) {
      ok = false;
    } else if (selector.subType !== 'FACE') {
      issues.push({
        path: `${path}.selector.subType`,
        code: 'INVALID_ENUM',
        message: 'FACE plane selector subType must be "FACE".',
      });
      ok = false;
    }
    if (!ok || !selector) {
      return undefined;
    }
    const plane: HeadlessSketchPlaneSpec = {
      kind: 'FACE',
      selector,
    };
    if (value.offset !== undefined) {
      plane.offset = value.offset as number;
    }
    if (value.reversed !== undefined) {
      plane.reversed = value.reversed as boolean;
    }
    return plane;
  }

  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: 'plane.kind must be one of: DEFAULT_PLANE, DATUM_PLANE, FACE.',
  });
  return undefined;
}

function validateSketchProfile(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSketchProfile | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Expected a sketch profile object.' });
    return undefined;
  }

  if (value.kind === 'RECTANGLE') {
    rejectUnknownKeys(value, RECTANGLE_PROFILE_KEYS, path, issues);
    let ok = true;
    const center = validatePoint2D(value.center, `${path}.center`, issues);
    if (!center) {
      ok = false;
    }
    if (!isFiniteNumber(value.width) || value.width <= 0) {
      issues.push({
        path: `${path}.width`,
        code: 'INVALID_NUMBER',
        message: 'width must be a finite number greater than 0.',
      });
      ok = false;
    }
    if (!isFiniteNumber(value.height) || value.height <= 0) {
      issues.push({
        path: `${path}.height`,
        code: 'INVALID_NUMBER',
        message: 'height must be a finite number greater than 0.',
      });
      ok = false;
    }
    if (!ok || !center) {
      return undefined;
    }
    return {
      kind: 'RECTANGLE',
      center,
      width: value.width as number,
      height: value.height as number,
    };
  }

  if (value.kind === 'CIRCLE') {
    rejectUnknownKeys(value, CIRCLE_PROFILE_KEYS, path, issues);
    let ok = true;
    const center = validatePoint2D(value.center, `${path}.center`, issues);
    if (!center) {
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
    if (!ok || !center) {
      return undefined;
    }
    return {
      kind: 'CIRCLE',
      center,
      radius: value.radius as number,
    };
  }

  if (value.kind === 'POLYGON') {
    rejectUnknownKeys(value, POLYGON_PROFILE_KEYS, path, issues);
    if (!Array.isArray(value.points) || value.points.length < 3) {
      issues.push({
        path: `${path}.points`,
        code: 'INVALID_ARRAY_LENGTH',
        message: 'POLYGON profile points must contain at least 3 Point2D vertices.',
      });
      return undefined;
    }
    let ok = true;
    const points: Point2D[] = [];
    for (let i = 0; i < value.points.length; i += 1) {
      const pt = validatePoint2D(value.points[i], `${path}.points[${i}]`, issues);
      if (pt) {
        points.push(pt);
      } else {
        ok = false;
      }
    }
    if (!ok) {
      return undefined;
    }
    return {
      kind: 'POLYGON',
      points,
    };
  }

  if (value.kind === 'SLOT') {
    rejectUnknownKeys(value, SLOT_PROFILE_KEYS, path, issues);
    let ok = true;
    const center1 = validatePoint2D(value.center1, `${path}.center1`, issues);
    if (!center1) {
      ok = false;
    }
    const center2 = validatePoint2D(value.center2, `${path}.center2`, issues);
    if (!center2) {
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
    if (center1 && center2) {
      const dist = Math.hypot(center2.x - center1.x, center2.y - center1.y);
      if (!Number.isFinite(dist) || dist <= MIN_SLOT_LENGTH_EPS) {
        issues.push({
          path: `${path}.center2`,
          code: 'DEGENERATE_SLOT',
          message: `SLOT center1 and center2 distance must be greater than ${MIN_SLOT_LENGTH_EPS}.`,
        });
        ok = false;
      }
    }
    if (!ok || !center1 || !center2) {
      return undefined;
    }
    return {
      kind: 'SLOT',
      center1,
      center2,
      radius: value.radius as number,
    };
  }

  if (value.kind === 'ENTITIES') {
    rejectUnknownKeys(value, ENTITIES_PROFILE_KEYS, path, issues);
    const entities = validateSketchEntitySpecs(value.entities, `${path}.entities`, issues);
    if (!entities) {
      return undefined;
    }
    return {
      kind: 'ENTITIES',
      entities,
    };
  }

  if (value.kind === 'SKETCH_REF') {
    rejectUnknownKeys(value, SKETCH_REF_PROFILE_KEYS, path, issues);
    const sketchId = validateFeatureTargetRef(value.sketchId, `${path}.sketchId`, issues);
    if (!sketchId) {
      return undefined;
    }
    return {
      kind: 'SKETCH_REF',
      sketchId,
    };
  }

  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: 'profile.kind must be one of: RECTANGLE, CIRCLE, POLYGON, SLOT, ENTITIES, SKETCH_REF.',
  });
  return undefined;
}

function validatePadOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessPadOperation | undefined {
  rejectUnknownKeys(value, PAD_ALLOWED_KEYS, path, issues);

  let ok = true;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({
      path: `${path}.featureId`,
      code: 'INVALID_STRING',
      message: 'featureId must be a non-empty string when provided.',
    });
    ok = false;
  }

  if (value.sketchId !== undefined && !isNonEmptyString(value.sketchId)) {
    issues.push({
      path: `${path}.sketchId`,
      code: 'INVALID_STRING',
      message: 'sketchId must be a non-empty string when provided.',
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

  const profile = validateSketchProfile(value.profile, `${path}.profile`, issues);
  if (!profile) {
    ok = false;
  }

  const isSketchRef = profile?.kind === 'SKETCH_REF';
  const plane =
    value.plane !== undefined || !isSketchRef
      ? validateSketchPlaneSpec(value.plane, `${path}.plane`, issues)
      : undefined;
  if (!isSketchRef && !plane) {
    ok = false;
  }
  if (isSketchRef && value.plane !== undefined && !plane) {
    ok = false;
  }

  if (!isFiniteNumber(value.depth) || value.depth <= 0) {
    issues.push({
      path: `${path}.depth`,
      code: 'INVALID_NUMBER',
      message: 'depth must be a finite number greater than 0.',
    });
    ok = false;
  }

  if (value.depth2 !== undefined && (!isFiniteNumber(value.depth2) || value.depth2 <= 0)) {
    issues.push({
      path: `${path}.depth2`,
      code: 'INVALID_NUMBER',
      message: 'depth2 must be a finite number greater than 0 when provided.',
    });
    ok = false;
  }

  if (value.isSymmetric !== undefined && typeof value.isSymmetric !== 'boolean') {
    issues.push({
      path: `${path}.isSymmetric`,
      code: 'INVALID_TYPE',
      message: 'isSymmetric must be a boolean when provided.',
    });
    ok = false;
  }

  if (value.isReversed !== undefined && typeof value.isReversed !== 'boolean') {
    issues.push({
      path: `${path}.isReversed`,
      code: 'INVALID_TYPE',
      message: 'isReversed must be a boolean when provided.',
    });
    ok = false;
  }

  if (value.mergeSolids !== undefined && typeof value.mergeSolids !== 'boolean') {
    issues.push({
      path: `${path}.mergeSolids`,
      code: 'INVALID_TYPE',
      message: 'mergeSolids must be a boolean when provided.',
    });
    ok = false;
  }

  if (!ok || (!isSketchRef && !plane) || !profile) {
    return undefined;
  }

  const operation: HeadlessPadOperation = {
    type: 'PAD',
    ...(plane ? { plane } : {}),
    profile,
    depth: value.depth as number,
  };
  if (value.featureId !== undefined) {
    operation.featureId = value.featureId as string;
  }
  if (value.sketchId !== undefined) {
    operation.sketchId = value.sketchId as string;
  }
  if (value.name !== undefined) {
    operation.name = value.name as string;
  }
  if (value.depth2 !== undefined) {
    operation.depth2 = value.depth2 as number;
  }
  if (value.isSymmetric !== undefined) {
    operation.isSymmetric = value.isSymmetric as boolean;
  }
  if (value.isReversed !== undefined) {
    operation.isReversed = value.isReversed as boolean;
  }
  if (value.mergeSolids !== undefined) {
    operation.mergeSolids = value.mergeSolids as boolean;
  }
  return operation;
}

function validatePocketOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessPocketOperation | undefined {
  rejectUnknownKeys(value, POCKET_ALLOWED_KEYS, path, issues);

  let ok = true;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({
      path: `${path}.featureId`,
      code: 'INVALID_STRING',
      message: 'featureId must be a non-empty string when provided.',
    });
    ok = false;
  }

  if (value.sketchId !== undefined && !isNonEmptyString(value.sketchId)) {
    issues.push({
      path: `${path}.sketchId`,
      code: 'INVALID_STRING',
      message: 'sketchId must be a non-empty string when provided.',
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

  const profile = validateSketchProfile(value.profile, `${path}.profile`, issues);
  if (!profile) {
    ok = false;
  }

  const isSketchRef = profile?.kind === 'SKETCH_REF';
  const plane =
    value.plane !== undefined || !isSketchRef
      ? validateSketchPlaneSpec(value.plane, `${path}.plane`, issues)
      : undefined;
  if (!isSketchRef && !plane) {
    ok = false;
  }
  if (isSketchRef && value.plane !== undefined && !plane) {
    ok = false;
  }

  let isThroughAll = false;
  if (value.isThroughAll !== undefined) {
    if (typeof value.isThroughAll !== 'boolean') {
      issues.push({
        path: `${path}.isThroughAll`,
        code: 'INVALID_TYPE',
        message: 'isThroughAll must be a boolean when provided.',
      });
      ok = false;
    } else {
      isThroughAll = value.isThroughAll;
    }
  }

  if (isThroughAll) {
    if (value.depth !== undefined && (!isFiniteNumber(value.depth) || value.depth < 0)) {
      issues.push({
        path: `${path}.depth`,
        code: 'INVALID_NUMBER',
        message: 'depth must be a finite non-negative number when isThroughAll is true.',
      });
      ok = false;
    }
  } else if (!isFiniteNumber(value.depth) || value.depth <= 0) {
    issues.push({
      path: `${path}.depth`,
      code: 'INVALID_NUMBER',
      message: 'depth must be a finite number greater than 0 when isThroughAll is not true.',
    });
    ok = false;
  }

  if (value.isSymmetric !== undefined && typeof value.isSymmetric !== 'boolean') {
    issues.push({
      path: `${path}.isSymmetric`,
      code: 'INVALID_TYPE',
      message: 'isSymmetric must be a boolean when provided.',
    });
    ok = false;
  }

  if (value.isReversed !== undefined && typeof value.isReversed !== 'boolean') {
    issues.push({
      path: `${path}.isReversed`,
      code: 'INVALID_TYPE',
      message: 'isReversed must be a boolean when provided.',
    });
    ok = false;
  }

  if (!ok || (!isSketchRef && !plane) || !profile) {
    return undefined;
  }

  const operation: HeadlessPocketOperation = {
    type: 'POCKET',
    ...(plane ? { plane } : {}),
    profile,
  };
  if (value.featureId !== undefined) {
    operation.featureId = value.featureId as string;
  }
  if (value.sketchId !== undefined) {
    operation.sketchId = value.sketchId as string;
  }
  if (value.name !== undefined) {
    operation.name = value.name as string;
  }
  if (value.depth !== undefined) {
    operation.depth = value.depth as number;
  }
  if (value.isThroughAll !== undefined) {
    operation.isThroughAll = value.isThroughAll as boolean;
  }
  if (value.isSymmetric !== undefined) {
    operation.isSymmetric = value.isSymmetric as boolean;
  }
  if (value.isReversed !== undefined) {
    operation.isReversed = value.isReversed as boolean;
  }
  return operation;
}

function validateRevolveAxisSpec(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessRevolveAxisSpec | undefined {
  if (typeof value === 'string') {
    if (isOneOf(value, REVOLVE_NAMED_AXES)) {
      return value;
    }
    issues.push({
      path,
      code: 'INVALID_ENUM',
      message: `axis must be one of: ${REVOLVE_NAMED_AXES.join(', ')}, or a { kind: "LINE_2D", start, end } object.`,
    });
    return undefined;
  }

  if (!isPlainObject(value)) {
    issues.push({
      path,
      code: 'INVALID_TYPE',
      message: `axis must be one of: ${REVOLVE_NAMED_AXES.join(', ')}, or a { kind: "LINE_2D", start, end } object.`,
    });
    return undefined;
  }

  rejectUnknownKeys(value, LINE_2D_AXIS_KEYS, path, issues);

  let ok = true;
  if (value.kind !== 'LINE_2D') {
    issues.push({
      path: `${path}.kind`,
      code: 'INVALID_ENUM',
      message: 'axis.kind must be "LINE_2D".',
    });
    ok = false;
  }

  const start = validatePoint2D(value.start, `${path}.start`, issues);
  if (!start) {
    ok = false;
  }

  const end = validatePoint2D(value.end, `${path}.end`, issues);
  if (!end) {
    ok = false;
  }

  if (!ok || !start || !end) {
    return undefined;
  }

  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  if (!Number.isFinite(dist) || dist <= MIN_AXIS_LENGTH_EPS) {
    issues.push({
      path,
      code: 'DEGENERATE_AXIS',
      message: `LINE_2D axis start and end points must be separated by more than ${MIN_AXIS_LENGTH_EPS} (got ${dist}).`,
    });
    return undefined;
  }

  return {
    kind: 'LINE_2D',
    start,
    end,
  };
}

function validateRevolveOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessRevolveOperation | undefined {
  rejectUnknownKeys(value, REVOLVE_ALLOWED_KEYS, path, issues);

  let ok = true;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({
      path: `${path}.featureId`,
      code: 'INVALID_STRING',
      message: 'featureId must be a non-empty string when provided.',
    });
    ok = false;
  }

  if (value.sketchId !== undefined && !isNonEmptyString(value.sketchId)) {
    issues.push({
      path: `${path}.sketchId`,
      code: 'INVALID_STRING',
      message: 'sketchId must be a non-empty string when provided.',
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

  const profile = validateSketchProfile(value.profile, `${path}.profile`, issues);
  if (!profile) {
    ok = false;
  }

  const isSketchRef = profile?.kind === 'SKETCH_REF';
  const plane =
    value.plane !== undefined || !isSketchRef
      ? validateSketchPlaneSpec(value.plane, `${path}.plane`, issues)
      : undefined;
  if (!isSketchRef && !plane) {
    ok = false;
  }
  if (isSketchRef && value.plane !== undefined && !plane) {
    ok = false;
  }

  const axis = validateRevolveAxisSpec(value.axis, `${path}.axis`, issues);
  if (!axis) {
    ok = false;
  }

  if (
    value.angle !== undefined &&
    (!isFiniteNumber(value.angle) || value.angle <= 0 || value.angle > 360)
  ) {
    issues.push({
      path: `${path}.angle`,
      code: 'INVALID_NUMBER',
      message: 'angle must be a finite number strictly in (0, 360] when provided.',
    });
    ok = false;
  }

  if (value.isReversed !== undefined && typeof value.isReversed !== 'boolean') {
    issues.push({
      path: `${path}.isReversed`,
      code: 'INVALID_TYPE',
      message: 'isReversed must be a boolean when provided.',
    });
    ok = false;
  }

  if (value.mergeSolids !== undefined && typeof value.mergeSolids !== 'boolean') {
    issues.push({
      path: `${path}.mergeSolids`,
      code: 'INVALID_TYPE',
      message: 'mergeSolids must be a boolean when provided.',
    });
    ok = false;
  }

  if (!ok || (!isSketchRef && !plane) || !profile || !axis) {
    return undefined;
  }

  const operation: HeadlessRevolveOperation = {
    type: 'REVOLVE',
    ...(plane ? { plane } : {}),
    profile,
    axis,
  };
  if (value.featureId !== undefined) {
    operation.featureId = value.featureId as string;
  }
  if (value.sketchId !== undefined) {
    operation.sketchId = value.sketchId as string;
  }
  if (value.name !== undefined) {
    operation.name = value.name as string;
  }
  if (value.angle !== undefined) {
    operation.angle = value.angle as number;
  }
  if (value.isReversed !== undefined) {
    operation.isReversed = value.isReversed as boolean;
  }
  if (value.mergeSolids !== undefined) {
    operation.mergeSolids = value.mergeSolids as boolean;
  }
  return operation;
}

function validateGrooveOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessGrooveOperation | undefined {
  rejectUnknownKeys(value, GROOVE_ALLOWED_KEYS, path, issues);

  let ok = true;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({
      path: `${path}.featureId`,
      code: 'INVALID_STRING',
      message: 'featureId must be a non-empty string when provided.',
    });
    ok = false;
  }

  if (value.sketchId !== undefined && !isNonEmptyString(value.sketchId)) {
    issues.push({
      path: `${path}.sketchId`,
      code: 'INVALID_STRING',
      message: 'sketchId must be a non-empty string when provided.',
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

  const profile = validateSketchProfile(value.profile, `${path}.profile`, issues);
  if (!profile) {
    ok = false;
  }

  const isSketchRef = profile?.kind === 'SKETCH_REF';
  const plane =
    value.plane !== undefined || !isSketchRef
      ? validateSketchPlaneSpec(value.plane, `${path}.plane`, issues)
      : undefined;
  if (!isSketchRef && !plane) {
    ok = false;
  }
  if (isSketchRef && value.plane !== undefined && !plane) {
    ok = false;
  }

  const axis = validateRevolveAxisSpec(value.axis, `${path}.axis`, issues);
  if (!axis) {
    ok = false;
  }

  if (
    value.angle !== undefined &&
    (!isFiniteNumber(value.angle) || value.angle <= 0 || value.angle > 360)
  ) {
    issues.push({
      path: `${path}.angle`,
      code: 'INVALID_NUMBER',
      message: 'angle must be a finite number strictly in (0, 360] when provided.',
    });
    ok = false;
  }

  if (value.isReversed !== undefined && typeof value.isReversed !== 'boolean') {
    issues.push({
      path: `${path}.isReversed`,
      code: 'INVALID_TYPE',
      message: 'isReversed must be a boolean when provided.',
    });
    ok = false;
  }

  if (!ok || (!isSketchRef && !plane) || !profile || !axis) {
    return undefined;
  }

  const operation: HeadlessGrooveOperation = {
    type: 'GROOVE',
    ...(plane ? { plane } : {}),
    profile,
    axis,
  };
  if (value.featureId !== undefined) {
    operation.featureId = value.featureId as string;
  }
  if (value.sketchId !== undefined) {
    operation.sketchId = value.sketchId as string;
  }
  if (value.name !== undefined) {
    operation.name = value.name as string;
  }
  if (value.angle !== undefined) {
    operation.angle = value.angle as number;
  }
  if (value.isReversed !== undefined) {
    operation.isReversed = value.isReversed as boolean;
  }
  return operation;
}

function validateHoleOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessHoleOperation | undefined {
  rejectUnknownKeys(value, HOLE_ALLOWED_KEYS, path, issues);

  let ok = true;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({
      path: `${path}.featureId`,
      code: 'INVALID_STRING',
      message: 'featureId must be a non-empty string when provided.',
    });
    ok = false;
  }

  if (value.sketchId !== undefined && !isNonEmptyString(value.sketchId)) {
    issues.push({
      path: `${path}.sketchId`,
      code: 'INVALID_STRING',
      message: 'sketchId must be a non-empty string when provided.',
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

  const plane = validateSketchPlaneSpec(value.plane, `${path}.plane`, issues);
  if (!plane) {
    ok = false;
  }

  const centers: Point2D[] = [];
  if (!Array.isArray(value.centers) || value.centers.length === 0) {
    issues.push({
      path: `${path}.centers`,
      code: 'NON_EMPTY_ARRAY_REQUIRED',
      message: 'centers must be a non-empty array of Point2D objects.',
    });
    ok = false;
  } else {
    for (let i = 0; i < value.centers.length; i += 1) {
      const pt = validatePoint2D(value.centers[i], `${path}.centers[${i}]`, issues);
      if (!pt) {
        ok = false;
      } else {
        centers.push(pt);
      }
    }
  }

  const holeTypeValid = isOneOf(value.holeType, HOLE_TYPES);
  if (!holeTypeValid) {
    issues.push({
      path: `${path}.holeType`,
      code: 'INVALID_ENUM',
      message: `holeType must be one of: ${HOLE_TYPES.join(', ')}.`,
    });
    ok = false;
  }

  const diameterValid = isFiniteNumber(value.diameter) && value.diameter > 0;
  if (!diameterValid) {
    issues.push({
      path: `${path}.diameter`,
      code: 'INVALID_NUMBER',
      message: 'diameter must be a finite number greater than 0.',
    });
    ok = false;
  }

  if (value.isThroughAll !== undefined && typeof value.isThroughAll !== 'boolean') {
    issues.push({
      path: `${path}.isThroughAll`,
      code: 'INVALID_TYPE',
      message: 'isThroughAll must be a boolean when provided.',
    });
    ok = false;
  }

  const isThroughAll = value.isThroughAll === true;
  if (isThroughAll) {
    if (value.depth !== undefined && (!isFiniteNumber(value.depth) || value.depth < 0)) {
      issues.push({
        path: `${path}.depth`,
        code: 'INVALID_NUMBER',
        message: 'depth must be a finite non-negative number when isThroughAll is true.',
      });
      ok = false;
    }
  } else if (!isFiniteNumber(value.depth) || value.depth <= 0) {
    issues.push({
      path: `${path}.depth`,
      code: 'INVALID_NUMBER',
      message: 'depth must be a finite number greater than 0 when isThroughAll is not true.',
    });
    ok = false;
  }

  if (value.cboreDiameter !== undefined && (!isFiniteNumber(value.cboreDiameter) || value.cboreDiameter <= 0)) {
    issues.push({
      path: `${path}.cboreDiameter`,
      code: 'INVALID_NUMBER',
      message: 'cboreDiameter must be a finite number greater than 0 when provided.',
    });
    ok = false;
  }

  if (value.cboreDepth !== undefined && (!isFiniteNumber(value.cboreDepth) || value.cboreDepth <= 0)) {
    issues.push({
      path: `${path}.cboreDepth`,
      code: 'INVALID_NUMBER',
      message: 'cboreDepth must be a finite number greater than 0 when provided.',
    });
    ok = false;
  }

  if (value.csinkDiameter !== undefined && (!isFiniteNumber(value.csinkDiameter) || value.csinkDiameter <= 0)) {
    issues.push({
      path: `${path}.csinkDiameter`,
      code: 'INVALID_NUMBER',
      message: 'csinkDiameter must be a finite number greater than 0 when provided.',
    });
    ok = false;
  }

  if (
    value.csinkAngle !== undefined &&
    (!isFiniteNumber(value.csinkAngle) || value.csinkAngle <= 1 || value.csinkAngle >= 179)
  ) {
    issues.push({
      path: `${path}.csinkAngle`,
      code: 'INVALID_NUMBER',
      message: 'csinkAngle must be a finite number strictly between 1 and 179 when provided.',
    });
    ok = false;
  }

  if (
    value.tipAngle !== undefined &&
    (!isFiniteNumber(value.tipAngle) || value.tipAngle <= 1 || value.tipAngle > 180)
  ) {
    issues.push({
      path: `${path}.tipAngle`,
      code: 'INVALID_NUMBER',
      message: 'tipAngle must be a finite number in (1, 180] when provided.',
    });
    ok = false;
  }

  if (value.isReversed !== undefined && typeof value.isReversed !== 'boolean') {
    issues.push({
      path: `${path}.isReversed`,
      code: 'INVALID_TYPE',
      message: 'isReversed must be a boolean when provided.',
    });
    ok = false;
  }

  if (holeTypeValid && value.holeType === 'COUNTERBORE') {
    if (!isFiniteNumber(value.cboreDiameter) || (diameterValid && value.cboreDiameter <= (value.diameter as number))) {
      issues.push({
        path: `${path}.cboreDiameter`,
        code: 'INVALID_NUMBER',
        message: 'cboreDiameter is required and must be greater than diameter for COUNTERBORE holes.',
      });
      ok = false;
    }
    if (!isFiniteNumber(value.cboreDepth) || value.cboreDepth <= 0) {
      issues.push({
        path: `${path}.cboreDepth`,
        code: 'INVALID_NUMBER',
        message: 'cboreDepth is required and must be greater than 0 for COUNTERBORE holes.',
      });
      ok = false;
    } else if (!isThroughAll && isFiniteNumber(value.depth) && value.cboreDepth >= value.depth) {
      issues.push({
        path: `${path}.cboreDepth`,
        code: 'INVALID_NUMBER',
        message: 'cboreDepth must be less than depth for blind COUNTERBORE holes.',
      });
      ok = false;
    }
  }

  if (holeTypeValid && value.holeType === 'COUNTERSUNK') {
    if (!isFiniteNumber(value.csinkDiameter) || (diameterValid && value.csinkDiameter <= (value.diameter as number))) {
      issues.push({
        path: `${path}.csinkDiameter`,
        code: 'INVALID_NUMBER',
        message: 'csinkDiameter is required and must be greater than diameter for COUNTERSUNK holes.',
      });
      ok = false;
    }
  }

  if (!ok || !plane || !holeTypeValid || !diameterValid) {
    return undefined;
  }

  const operation: HeadlessHoleOperation = {
    type: 'HOLE',
    plane,
    centers,
    holeType: value.holeType as HeadlessHoleType,
    diameter: value.diameter as number,
  };
  if (value.featureId !== undefined) {
    operation.featureId = value.featureId as string;
  }
  if (value.sketchId !== undefined) {
    operation.sketchId = value.sketchId as string;
  }
  if (value.name !== undefined) {
    operation.name = value.name as string;
  }
  if (value.depth !== undefined) {
    operation.depth = value.depth as number;
  }
  if (value.isThroughAll !== undefined) {
    operation.isThroughAll = value.isThroughAll as boolean;
  }
  if (value.cboreDiameter !== undefined) {
    operation.cboreDiameter = value.cboreDiameter as number;
  }
  if (value.cboreDepth !== undefined) {
    operation.cboreDepth = value.cboreDepth as number;
  }
  if (value.csinkDiameter !== undefined) {
    operation.csinkDiameter = value.csinkDiameter as number;
  }
  if (value.csinkAngle !== undefined) {
    operation.csinkAngle = value.csinkAngle as number;
  }
  if (value.tipAngle !== undefined) {
    operation.tipAngle = value.tipAngle as number;
  }
  if (value.isReversed !== undefined) {
    operation.isReversed = value.isReversed as boolean;
  }
  return operation;
}

function validateDraftOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessDraftOperation | undefined {
  rejectUnknownKeys(value, DRAFT_ALLOWED_KEYS, path, issues);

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

  const targetFaces: SemanticTopoSelector[] = [];
  if (!Array.isArray(value.targetFaces) || value.targetFaces.length === 0) {
    issues.push({
      path: `${path}.targetFaces`,
      code: 'NON_EMPTY_ARRAY_REQUIRED',
      message: 'targetFaces must be a non-empty array of FACE selectors.',
    });
    ok = false;
  } else {
    for (let i = 0; i < value.targetFaces.length; i += 1) {
      const selector = validateSelector(value.targetFaces[i], `${path}.targetFaces[${i}]`, issues);
      if (selector === undefined) {
        ok = false;
      } else if (selector.subType !== 'FACE') {
        issues.push({
          path: `${path}.targetFaces[${i}].subType`,
          code: 'INVALID_ENUM',
          message: 'targetFaces selector subType must be "FACE".',
        });
        ok = false;
      } else {
        targetFaces.push(selector);
      }
    }
  }

  const neutralPlane = validateSketchPlaneSpec(value.neutralPlane, `${path}.neutralPlane`, issues);
  if (!neutralPlane) {
    ok = false;
  }

  if (!isFiniteNumber(value.angle) || value.angle < 0.1 || value.angle > 45) {
    issues.push({
      path: `${path}.angle`,
      code: 'INVALID_NUMBER',
      message: 'angle must be a finite number in [0.1, 45].',
    });
    ok = false;
  }

  if (value.isReversed !== undefined && typeof value.isReversed !== 'boolean') {
    issues.push({
      path: `${path}.isReversed`,
      code: 'INVALID_TYPE',
      message: 'isReversed must be a boolean when provided.',
    });
    ok = false;
  }

  if (!ok || !neutralPlane) {
    return undefined;
  }

  const operation: HeadlessDraftOperation = {
    type: 'DRAFT',
    targetFaces,
    neutralPlane,
    angle: value.angle as number,
  };
  if (value.featureId !== undefined) {
    operation.featureId = value.featureId as string;
  }
  if (value.name !== undefined) {
    operation.name = value.name as string;
  }
  if (value.isReversed !== undefined) {
    operation.isReversed = value.isReversed as boolean;
  }
  return operation;
}

function validateSketchEntitySpecs(
  rawEntities: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSketchEntitySpec[] | undefined {
  if (!Array.isArray(rawEntities) || rawEntities.length === 0) {
    issues.push({
      path,
      code: 'NON_EMPTY_ARRAY_REQUIRED',
      message: 'entities must be a non-empty array of sketch entities.',
    });
    return undefined;
  }

  let ok = true;
  const entities: HeadlessSketchEntitySpec[] = [];
  for (let i = 0; i < rawEntities.length; i += 1) {
    const rawEnt = rawEntities[i];
    const entPath = `${path}[${i}]`;
    if (!isPlainObject(rawEnt)) {
      issues.push({
        path: entPath,
        code: 'INVALID_TYPE',
        message: 'Entity spec must be an object.',
      });
      ok = false;
      continue;
    }

    if (rawEnt.id !== undefined && !isNonEmptyString(rawEnt.id)) {
      issues.push({
        path: `${entPath}.id`,
        code: 'INVALID_STRING',
        message: 'Entity id must be a non-empty string when provided.',
      });
      ok = false;
    }

    if (rawEnt.type === 'LINE') {
      rejectUnknownKeys(rawEnt, LINE_ENTITY_SPEC_KEYS, entPath, issues);
      const start = validatePoint2D(rawEnt.start, `${entPath}.start`, issues);
      const end = validatePoint2D(rawEnt.end, `${entPath}.end`, issues);
      if (!start || !end) {
        ok = false;
      } else {
        entities.push({
          type: 'LINE',
          start,
          end,
          ...(rawEnt.id !== undefined && isNonEmptyString(rawEnt.id) ? { id: rawEnt.id } : {}),
        });
      }
    } else if (rawEnt.type === 'ARC') {
      rejectUnknownKeys(rawEnt, ARC_ENTITY_SPEC_KEYS, entPath, issues);
      let entOk = true;
      const center = validatePoint2D(rawEnt.center, `${entPath}.center`, issues);
      if (!center) entOk = false;
      if (!isFiniteNumber(rawEnt.radius) || rawEnt.radius <= 0) {
        issues.push({
          path: `${entPath}.radius`,
          code: 'INVALID_NUMBER',
          message: 'ARC radius must be a finite number greater than 0.',
        });
        entOk = false;
      }
      if (!isFiniteNumber(rawEnt.startAngle)) {
        issues.push({
          path: `${entPath}.startAngle`,
          code: 'INVALID_NUMBER',
          message: 'ARC startAngle must be a finite number.',
        });
        entOk = false;
      }
      if (!isFiniteNumber(rawEnt.endAngle)) {
        issues.push({
          path: `${entPath}.endAngle`,
          code: 'INVALID_NUMBER',
          message: 'ARC endAngle must be a finite number.',
        });
        entOk = false;
      }
      if (!entOk || !center) {
        ok = false;
      } else {
        entities.push({
          type: 'ARC',
          center,
          radius: rawEnt.radius as number,
          startAngle: rawEnt.startAngle as number,
          endAngle: rawEnt.endAngle as number,
          ...(rawEnt.id !== undefined && isNonEmptyString(rawEnt.id) ? { id: rawEnt.id } : {}),
        });
      }
    } else if (rawEnt.type === 'CIRCLE') {
      rejectUnknownKeys(rawEnt, CIRCLE_ENTITY_SPEC_KEYS, entPath, issues);
      let entOk = true;
      const center = validatePoint2D(rawEnt.center, `${entPath}.center`, issues);
      if (!center) entOk = false;
      if (!isFiniteNumber(rawEnt.radius) || rawEnt.radius <= 0) {
        issues.push({
          path: `${entPath}.radius`,
          code: 'INVALID_NUMBER',
          message: 'CIRCLE radius must be a finite number greater than 0.',
        });
        entOk = false;
      }
      if (!entOk || !center) {
        ok = false;
      } else {
        entities.push({
          type: 'CIRCLE',
          center,
          radius: rawEnt.radius as number,
          ...(rawEnt.id !== undefined && isNonEmptyString(rawEnt.id) ? { id: rawEnt.id } : {}),
        });
      }
    } else {
      issues.push({
        path: `${entPath}.type`,
        code: 'INVALID_ENUM',
        message: 'Entity type must be one of: LINE, ARC, CIRCLE.',
      });
      ok = false;
    }
  }

  return ok ? entities : undefined;
}

function validateLoftSectionTransform(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessLoftSectionTransform | undefined {
  if (!isPlainObject(value)) {
    issues.push({
      path,
      code: 'INVALID_TYPE',
      message: 'transform must be an object { translate?, rotateDeg?, scale? }.',
    });
    return undefined;
  }
  rejectUnknownKeys(value, LOFT_SECTION_TRANSFORM_KEYS, path, issues);

  let ok = true;
  const transform: HeadlessLoftSectionTransform = {};

  if (value.translate !== undefined) {
    const tr = validatePoint2D(value.translate, `${path}.translate`, issues);
    if (!tr) ok = false;
    else transform.translate = tr;
  }

  if (value.rotateDeg !== undefined) {
    if (!isFiniteNumber(value.rotateDeg)) {
      issues.push({
        path: `${path}.rotateDeg`,
        code: 'INVALID_NUMBER',
        message: 'rotateDeg must be a finite number (degrees).',
      });
      ok = false;
    } else {
      transform.rotateDeg = value.rotateDeg;
    }
  }

  if (value.scale !== undefined) {
    if (typeof value.scale === 'number') {
      if (!Number.isFinite(value.scale) || value.scale <= 0) {
        issues.push({
          path: `${path}.scale`,
          code: 'INVALID_NUMBER',
          message: 'Uniform scale must be a finite number greater than 0.',
        });
        ok = false;
      } else {
        transform.scale = value.scale;
      }
    } else if (isPlainObject(value.scale)) {
      rejectUnknownKeys(value.scale, POINT2D_KEYS, `${path}.scale`, issues);
      const sx = value.scale.x;
      const sy = value.scale.y;
      let scaleOk = true;
      if (!isFiniteNumber(sx) || sx <= 0) {
        issues.push({
          path: `${path}.scale.x`,
          code: 'INVALID_NUMBER',
          message: 'scale.x must be a finite number greater than 0.',
        });
        scaleOk = false;
      }
      if (!isFiniteNumber(sy) || sy <= 0) {
        issues.push({
          path: `${path}.scale.y`,
          code: 'INVALID_NUMBER',
          message: 'scale.y must be a finite number greater than 0.',
        });
        scaleOk = false;
      }
      if (!scaleOk) ok = false;
      else transform.scale = { x: sx as number, y: sy as number };
    } else {
      issues.push({
        path: `${path}.scale`,
        code: 'INVALID_TYPE',
        message: 'scale must be a positive number or { x, y } object.',
      });
      ok = false;
    }
  }

  return ok ? transform : undefined;
}

function validateLoftOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessLoftOperation | undefined {
  rejectUnknownKeys(value, LOFT_ALLOWED_KEYS, path, issues);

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

  if (value.operation !== undefined && !isOneOf(value.operation, LOFT_OPERATION_MODES)) {
    issues.push({
      path: `${path}.operation`,
      code: 'INVALID_ENUM',
      message: `operation must be one of: ${LOFT_OPERATION_MODES.join(', ')}.`,
    });
    ok = false;
  }

  for (const flag of ['isSolid', 'isRuled', 'isClosed', 'useSmoothing', 'mergeSolids'] as const) {
    if (value[flag] !== undefined && typeof value[flag] !== 'boolean') {
      issues.push({
        path: `${path}.${flag}`,
        code: 'INVALID_TYPE',
        message: `${flag} must be a boolean when provided.`,
      });
      ok = false;
    }
  }

  const sections: HeadlessLoftSectionSpec[] = [];
  if (!Array.isArray(value.sections) || value.sections.length < 2) {
    issues.push({
      path: `${path}.sections`,
      code: 'MIN_ITEMS_REQUIRED',
      message: 'LOFT sections must be an array with at least 2 cross-sections.',
    });
    ok = false;
  } else {
    if (value.isClosed === true && value.sections.length < 3) {
      issues.push({
        path: `${path}.sections`,
        code: 'MIN_ITEMS_REQUIRED',
        message: 'Closed LOFT (isClosed: true) requires at least 3 cross-sections.',
      });
      ok = false;
    }
    for (let i = 0; i < value.sections.length; i += 1) {
      const rawSec = value.sections[i];
      const secPath = `${path}.sections[${i}]`;
      if (!isPlainObject(rawSec)) {
        issues.push({
          path: secPath,
          code: 'INVALID_TYPE',
          message: 'Loft section must be an object { sketchId?, plane, profile, transform? }.',
        });
        ok = false;
        continue;
      }
      rejectUnknownKeys(rawSec, LOFT_SECTION_ALLOWED_KEYS, secPath, issues);
      let secOk = true;
      if (rawSec.sketchId !== undefined && !isNonEmptyString(rawSec.sketchId)) {
        issues.push({
          path: `${secPath}.sketchId`,
          code: 'INVALID_STRING',
          message: 'sketchId must be a non-empty string when provided.',
        });
        secOk = false;
      }
      const plane = validateSketchPlaneSpec(rawSec.plane, `${secPath}.plane`, issues);
      if (!plane) secOk = false;
      const profile = validateSketchProfile(rawSec.profile, `${secPath}.profile`, issues);
      if (!profile) secOk = false;
      let transform: HeadlessLoftSectionTransform | undefined;
      if (rawSec.transform !== undefined) {
        transform = validateLoftSectionTransform(rawSec.transform, `${secPath}.transform`, issues);
        if (!transform) secOk = false;
      }
      if (!secOk || !plane || !profile) {
        ok = false;
      } else {
        const sec: HeadlessLoftSectionSpec = { plane, profile };
        if (rawSec.sketchId !== undefined) sec.sketchId = rawSec.sketchId as string;
        if (transform !== undefined) sec.transform = transform;
        sections.push(sec);
      }
    }
  }

  if (!ok) {
    return undefined;
  }

  const operation: HeadlessLoftOperation = {
    type: 'LOFT',
    sections,
  };
  if (value.featureId !== undefined) operation.featureId = value.featureId as string;
  if (value.name !== undefined) operation.name = value.name as string;
  if (value.operation !== undefined) operation.operation = value.operation as HeadlessLoftOperationMode;
  if (value.isSolid !== undefined) operation.isSolid = value.isSolid as boolean;
  if (value.isRuled !== undefined) operation.isRuled = value.isRuled as boolean;
  if (value.isClosed !== undefined) operation.isClosed = value.isClosed as boolean;
  if (value.useSmoothing !== undefined) operation.useSmoothing = value.useSmoothing as boolean;
  if (value.mergeSolids !== undefined) operation.mergeSolids = value.mergeSolids as boolean;
  return operation;
}

function validateSweepPathSpec(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSweepPathSpec | undefined {
  if (!isPlainObject(value)) {
    issues.push({
      path,
      code: 'INVALID_TYPE',
      message: 'SWEEP path must be an object with kind "SKETCH" or "EDGES".',
    });
    return undefined;
  }

  if (value.kind === 'SKETCH') {
    rejectUnknownKeys(value, SWEEP_SKETCH_PATH_KEYS, path, issues);
    let ok = true;
    if (value.sketchId !== undefined && !isNonEmptyString(value.sketchId)) {
      issues.push({
        path: `${path}.sketchId`,
        code: 'INVALID_STRING',
        message: 'sketchId must be a non-empty string when provided.',
      });
      ok = false;
    }
    const plane = validateSketchPlaneSpec(value.plane, `${path}.plane`, issues);
    if (!plane) ok = false;
    const entities = validateSketchEntitySpecs(value.entities, `${path}.entities`, issues);
    if (!entities) ok = false;
    if (!ok || !plane || !entities) {
      return undefined;
    }
    return {
      kind: 'SKETCH',
      ...(value.sketchId !== undefined ? { sketchId: value.sketchId as string } : {}),
      plane,
      entities,
    };
  }

  if (value.kind === 'EDGES') {
    rejectUnknownKeys(value, SWEEP_EDGES_PATH_KEYS, path, issues);
    if (!Array.isArray(value.targets) || value.targets.length === 0) {
      issues.push({
        path: `${path}.targets`,
        code: 'NON_EMPTY_ARRAY_REQUIRED',
        message: 'EDGES path targets must be a non-empty array of EDGE selectors.',
      });
      return undefined;
    }
    let ok = true;
    const targets: SemanticTopoSelector[] = [];
    for (let i = 0; i < value.targets.length; i += 1) {
      const sel = validateSelector(value.targets[i], `${path}.targets[${i}]`, issues);
      if (!sel) {
        ok = false;
      } else if (sel.subType !== 'EDGE') {
        issues.push({
          path: `${path}.targets[${i}].subType`,
          code: 'INVALID_ENUM',
          message: 'EDGES path selector subType must be "EDGE".',
        });
        ok = false;
      } else {
        targets.push(sel);
      }
    }
    return ok ? { kind: 'EDGES', targets } : undefined;
  }

  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: 'SWEEP path kind must be one of: SKETCH, EDGES.',
  });
  return undefined;
}

function validateSweepOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSweepOperation | undefined {
  rejectUnknownKeys(value, SWEEP_ALLOWED_KEYS, path, issues);

  let ok = true;

  for (const strKey of ['featureId', 'profileSketchId', 'name'] as const) {
    if (value[strKey] !== undefined && !isNonEmptyString(value[strKey])) {
      issues.push({
        path: `${path}.${strKey}`,
        code: 'INVALID_STRING',
        message: `${strKey} must be a non-empty string when provided.`,
      });
      ok = false;
    }
  }

  if (value.operation !== undefined && !isOneOf(value.operation, SWEEP_OPERATION_MODES)) {
    issues.push({
      path: `${path}.operation`,
      code: 'INVALID_ENUM',
      message: `operation must be one of: ${SWEEP_OPERATION_MODES.join(', ')}.`,
    });
    ok = false;
  }

  if (
    value.orientationMode !== undefined &&
    !isOneOf(value.orientationMode, SWEEP_ORIENTATION_MODES)
  ) {
    issues.push({
      path: `${path}.orientationMode`,
      code: 'INVALID_ENUM',
      message: `orientationMode must be one of: ${SWEEP_ORIENTATION_MODES.join(', ')}.`,
    });
    ok = false;
  }

  if (
    value.transitionMode !== undefined &&
    !isOneOf(value.transitionMode, SWEEP_TRANSITION_MODES)
  ) {
    issues.push({
      path: `${path}.transitionMode`,
      code: 'INVALID_ENUM',
      message: `transitionMode must be one of: ${SWEEP_TRANSITION_MODES.join(', ')}.`,
    });
    ok = false;
  }

  if (value.mergeSolids !== undefined && typeof value.mergeSolids !== 'boolean') {
    issues.push({
      path: `${path}.mergeSolids`,
      code: 'INVALID_TYPE',
      message: 'mergeSolids must be a boolean when provided.',
    });
    ok = false;
  }

  let binormalVector: Vector3D | undefined;
  if (value.binormalVector !== undefined) {
    binormalVector = validateVector3(value.binormalVector, `${path}.binormalVector`, issues, true);
    if (!binormalVector) ok = false;
  }

  if (value.orientationMode === 'BINORMAL' && value.binormalVector === undefined) {
    issues.push({
      path: `${path}.binormalVector`,
      code: 'REQUIRED_PROPERTY',
      message: 'binormalVector is required when orientationMode is "BINORMAL".',
    });
    ok = false;
  }

  const profilePlane = validateSketchPlaneSpec(value.profilePlane, `${path}.profilePlane`, issues);
  if (!profilePlane) ok = false;

  const profile = validateSketchProfile(value.profile, `${path}.profile`, issues);
  if (!profile) ok = false;

  const sweepPath = validateSweepPathSpec(value.path, `${path}.path`, issues);
  if (!sweepPath) ok = false;

  if (!ok || !profilePlane || !profile || !sweepPath) {
    return undefined;
  }

  const operation: HeadlessSweepOperation = {
    type: 'SWEEP',
    profilePlane,
    profile,
    path: sweepPath,
  };
  if (value.featureId !== undefined) operation.featureId = value.featureId as string;
  if (value.profileSketchId !== undefined) operation.profileSketchId = value.profileSketchId as string;
  if (value.name !== undefined) operation.name = value.name as string;
  if (value.operation !== undefined) operation.operation = value.operation as HeadlessSweepOperationMode;
  if (value.orientationMode !== undefined) {
    operation.orientationMode = value.orientationMode as HeadlessSweepOrientationMode;
  }
  if (binormalVector !== undefined) operation.binormalVector = binormalVector;
  if (value.transitionMode !== undefined) {
    operation.transitionMode = value.transitionMode as HeadlessSweepTransitionMode;
  }
  if (value.mergeSolids !== undefined) operation.mergeSolids = value.mergeSolids as boolean;
  return operation;
}

function validatePatternDirectionInput(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessPatternDirectionInput | undefined {
  if (typeof value === 'string') {
    if (!isOneOf(value, PATTERN_NAMED_AXES)) {
      issues.push({
        path,
        code: 'PATTERN_DIRECTION_INVALID',
        message: `direction must be one of ${PATTERN_NAMED_AXES.join(', ')} or a non-zero Vector3D.`,
      });
      return undefined;
    }
    return value;
  }
  const vec = validateVector3(value, path, issues, true);
  if (!vec) {
    return undefined;
  }
  return vec;
}

function validatePatternAxisInput(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessPatternAxisInput | undefined {
  if (typeof value === 'string') {
    if (!isOneOf(value, PATTERN_NAMED_AXES)) {
      issues.push({
        path,
        code: 'PATTERN_AXIS_INVALID',
        message: `axis must be one of ${PATTERN_NAMED_AXES.join(', ')} or { origin?, direction }.`,
      });
      return undefined;
    }
    return value;
  }
  if (!isPlainObject(value)) {
    issues.push({
      path,
      code: 'PATTERN_AXIS_INVALID',
      message: 'axis must be "axis-x" | "axis-y" | "axis-z" or an object { origin?, direction }.',
    });
    return undefined;
  }
  rejectUnknownKeys(value, PATTERN_AXIS_SPEC_KEYS, path, issues);
  let origin: Vector3D | undefined;
  if (value.origin !== undefined) {
    origin = validateVector3(value.origin, `${path}.origin`, issues, false);
  }
  const direction = validateVector3(value.direction, `${path}.direction`, issues, true);
  if (!direction || (value.origin !== undefined && !origin)) {
    return undefined;
  }
  return origin ? { origin, direction } : { direction };
}

function validatePatternOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessPatternOperation | undefined {
  rejectUnknownKeys(value, PATTERN_ALLOWED_KEYS, path, issues);

  let ok = true;

  for (const strKey of ['featureId', 'name'] as const) {
    if (value[strKey] !== undefined && !isNonEmptyString(value[strKey])) {
      issues.push({
        path: `${path}.${strKey}`,
        code: 'INVALID_STRING',
        message: `${strKey} must be a non-empty string when provided.`,
      });
      ok = false;
    }
  }

  if (!isOneOf(value.patternType, PATTERN_MODES)) {
    issues.push({
      path: `${path}.patternType`,
      code: 'INVALID_ENUM',
      message: `patternType must be one of: ${PATTERN_MODES.join(', ')}.`,
    });
    ok = false;
  }

  const sourceFeatureIds: HeadlessPatternTargetRef[] = [];
  if (!Array.isArray(value.sourceFeatureIds) || value.sourceFeatureIds.length === 0) {
    issues.push({
      path: `${path}.sourceFeatureIds`,
      code: 'PATTERN_SOURCE_REQUIRED',
      message: 'sourceFeatureIds must be a non-empty array of feature IDs or { "$ref": "<commandId>.featureId" }.',
    });
    ok = false;
  } else {
    for (let i = 0; i < value.sourceFeatureIds.length; i += 1) {
      const entry = value.sourceFeatureIds[i];
      const entryPath = `${path}.sourceFeatureIds[${i}]`;
      if (isNonEmptyString(entry)) {
        sourceFeatureIds.push(entry);
      } else if (isPlainObject(entry)) {
        rejectUnknownKeys(entry, REF_EXPRESSION_KEYS, entryPath, issues);
        if (!isNonEmptyString(entry.$ref)) {
          issues.push({
            path: `${entryPath}.$ref`,
            code: 'INVALID_REF',
            message: '$ref must be a non-empty string like "<commandId>.featureId".',
          });
          ok = false;
        } else {
          const refExpr: HeadlessRefExpression = { $ref: entry.$ref };
          sourceFeatureIds.push(refExpr);
        }
      } else {
        issues.push({
          path: entryPath,
          code: 'INVALID_TYPE',
          message: 'sourceFeatureIds item must be a non-empty string or { "$ref": string }.',
        });
        ok = false;
      }
    }
  }

  if (
    !isFiniteNumber(value.count) ||
    !Number.isInteger(value.count) ||
    value.count < 2
  ) {
    issues.push({
      path: `${path}.count`,
      code: 'PATTERN_COUNT_INVALID',
      message: 'count must be an integer >= 2 (includes seed instance).',
    });
    ok = false;
  }

  for (const boolKey of ['isEqualSpacing', 'isReversed', 'isReversed2', 'mergeSolids'] as const) {
    if (value[boolKey] !== undefined && typeof value[boolKey] !== 'boolean') {
      issues.push({
        path: `${path}.${boolKey}`,
        code: 'INVALID_TYPE',
        message: `${boolKey} must be a boolean when provided.`,
      });
      ok = false;
    }
  }

  let skippedInstances: string[] | undefined;
  if (value.skippedInstances !== undefined) {
    if (!Array.isArray(value.skippedInstances)) {
      issues.push({
        path: `${path}.skippedInstances`,
        code: 'INVALID_TYPE',
        message: 'skippedInstances must be an array of index strings like "1" or "1,0".',
      });
      ok = false;
    } else {
      skippedInstances = [];
      for (let i = 0; i < value.skippedInstances.length; i += 1) {
        const key = value.skippedInstances[i];
        if (typeof key !== 'string' || !SKIPPED_INSTANCE_KEY_REGEX.test(key.trim())) {
          issues.push({
            path: `${path}.skippedInstances[${i}]`,
            code: 'INVALID_STRING',
            message: 'Each skippedInstances entry must match "<index>" or "<i,j>".',
          });
          ok = false;
        } else {
          skippedInstances.push(key.trim());
        }
      }
    }
  }

  let axis: HeadlessPatternAxisInput | undefined;
  let totalAngle: number | undefined;
  let direction: HeadlessPatternDirectionInput | undefined;
  let spacing: number | undefined;
  let direction2: HeadlessPatternDirectionInput | undefined;
  let count2: number | undefined;
  let spacing2: number | undefined;

  if (value.patternType === 'POLAR') {
    if (value.axis !== undefined) {
      axis = validatePatternAxisInput(value.axis, `${path}.axis`, issues);
      if (!axis) ok = false;
    }
    if (value.totalAngle !== undefined) {
      if (!isFiniteNumber(value.totalAngle) || value.totalAngle <= 0 || value.totalAngle > 360) {
        issues.push({
          path: `${path}.totalAngle`,
          code: 'PATTERN_ANGLE_INVALID',
          message: 'totalAngle must be a finite number strictly > 0 and <= 360 degrees.',
        });
        ok = false;
      } else {
        totalAngle = value.totalAngle;
      }
    }
  } else if (value.patternType === 'LINEAR') {
    if (value.direction !== undefined) {
      direction = validatePatternDirectionInput(value.direction, `${path}.direction`, issues);
      if (!direction) ok = false;
    }
    if (!isFiniteNumber(value.spacing) || value.spacing <= 0) {
      issues.push({
        path: `${path}.spacing`,
        code: 'PATTERN_SPACING_INVALID',
        message: 'LINEAR pattern requires spacing > 0 (mm).',
      });
      ok = false;
    } else {
      spacing = value.spacing;
    }

    if (value.direction2 !== undefined) {
      direction2 = validatePatternDirectionInput(value.direction2, `${path}.direction2`, issues);
      if (!direction2) ok = false;
    }
    if (value.count2 !== undefined) {
      if (!isFiniteNumber(value.count2) || !Number.isInteger(value.count2) || value.count2 < 1) {
        issues.push({
          path: `${path}.count2`,
          code: 'PATTERN_COUNT_INVALID',
          message: 'count2 must be an integer >= 1 when provided.',
        });
        ok = false;
      } else {
        count2 = value.count2;
      }
    }
    if (value.spacing2 !== undefined) {
      if (!isFiniteNumber(value.spacing2) || value.spacing2 <= 0) {
        issues.push({
          path: `${path}.spacing2`,
          code: 'PATTERN_SPACING_INVALID',
          message: 'spacing2 must be a finite number > 0 (mm) when provided.',
        });
        ok = false;
      } else {
        spacing2 = value.spacing2;
      }
    }
    if (count2 !== undefined && count2 > 1 && spacing2 === undefined) {
      issues.push({
        path: `${path}.spacing2`,
        code: 'PATTERN_SPACING_INVALID',
        message: 'spacing2 (> 0) is required when count2 >= 2.',
      });
      ok = false;
    }
  }

  if (!ok) {
    return undefined;
  }

  const operation: HeadlessPatternOperation = {
    type: 'PATTERN',
    patternType: value.patternType as HeadlessPatternMode,
    sourceFeatureIds,
    count: value.count as number,
  };
  if (value.featureId !== undefined) operation.featureId = value.featureId as string;
  if (value.name !== undefined) operation.name = value.name as string;
  if (axis !== undefined) operation.axis = axis;
  if (totalAngle !== undefined) operation.totalAngle = totalAngle;
  if (value.isEqualSpacing !== undefined) operation.isEqualSpacing = value.isEqualSpacing as boolean;
  if (direction !== undefined) operation.direction = direction;
  if (spacing !== undefined) operation.spacing = spacing;
  if (direction2 !== undefined) operation.direction2 = direction2;
  if (count2 !== undefined) operation.count2 = count2;
  if (spacing2 !== undefined) operation.spacing2 = spacing2;
  if (value.isReversed2 !== undefined) operation.isReversed2 = value.isReversed2 as boolean;
  if (value.isReversed !== undefined) operation.isReversed = value.isReversed as boolean;
  if (skippedInstances !== undefined) operation.skippedInstances = skippedInstances;
  if (value.mergeSolids !== undefined) operation.mergeSolids = value.mergeSolids as boolean;
  return operation;
}

function validateFeatureTargetRef(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessFeatureTargetRef | undefined {
  if (isNonEmptyString(value)) {
    return value;
  }
  if (isPlainObject(value)) {
    rejectUnknownKeys(value, REF_EXPRESSION_KEYS, path, issues);
    if (!isNonEmptyString(value.$ref)) {
      issues.push({
        path: `${path}.$ref`,
        code: 'INVALID_REF',
        message: '$ref must be a non-empty string like "<commandId>.featureId".',
      });
      return undefined;
    }
    return { $ref: value.$ref };
  }
  issues.push({
    path,
    code: 'INVALID_TYPE',
    message: 'featureId must be a non-empty string or { "$ref": string }.',
  });
  return undefined;
}

function assertAllNumbersFinite(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      issues.push({
        path,
        code: 'INVALID_NUMBER',
        message: 'Numeric parameter value must be finite.',
      });
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertAllNumbersFinite(value[i], `${path}[${i}]`, issues);
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      assertAllNumbersFinite(v, `${path}.${k}`, issues);
    }
  }
}

function validateExportOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessExportOperation | undefined {
  rejectUnknownKeys(value, EXPORT_ALLOWED_KEYS, path, issues);
  let ok = true;

  if (!isOneOf(value.format, EXPORT_FORMATS)) {
    issues.push({
      path: `${path}.format`,
      code: 'INVALID_ENUM',
      message: `format must be one of: ${EXPORT_FORMATS.join(', ')}.`,
    });
    ok = false;
  }

  let featureId: HeadlessFeatureTargetRef | undefined;
  if (value.featureId !== undefined) {
    featureId = validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues);
    if (!featureId) ok = false;
  }

  if (value.filename !== undefined && !isNonEmptyString(value.filename)) {
    issues.push({
      path: `${path}.filename`,
      code: 'INVALID_STRING',
      message: 'filename must be a non-empty string when provided.',
    });
    ok = false;
  }

  if (
    value.linearDeflection !== undefined &&
    (!isFiniteNumber(value.linearDeflection) || value.linearDeflection <= 0)
  ) {
    issues.push({
      path: `${path}.linearDeflection`,
      code: 'INVALID_NUMBER',
      message: 'linearDeflection must be a finite number > 0.',
    });
    ok = false;
  }

  if (value.delivery !== undefined && !isOneOf(value.delivery, EXPORT_DELIVERIES)) {
    issues.push({
      path: `${path}.delivery`,
      code: 'INVALID_ENUM',
      message: `delivery must be one of: ${EXPORT_DELIVERIES.join(', ')}.`,
    });
    ok = false;
  }

  if (value.download !== undefined && typeof value.download !== 'boolean') {
    issues.push({
      path: `${path}.download`,
      code: 'INVALID_TYPE',
      message: 'download must be a boolean when provided.',
    });
    ok = false;
  }

  if (!ok) return undefined;

  const op: HeadlessExportOperation = {
    type: 'EXPORT',
    format: value.format as HeadlessExportFormat,
  };
  if (featureId !== undefined) op.featureId = featureId;
  if (value.filename !== undefined) op.filename = value.filename as string;
  if (value.linearDeflection !== undefined) {
    op.linearDeflection = value.linearDeflection as number;
  }
  if (value.delivery !== undefined) op.delivery = value.delivery as HeadlessExportDelivery;
  if (value.download !== undefined) op.download = value.download as boolean;
  return op;
}

function validateEditFeatureOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessEditFeatureOperation | undefined {
  rejectUnknownKeys(value, EDIT_FEATURE_ALLOWED_KEYS, path, issues);
  const issueCountBefore = issues.length;

  const featureId = validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues);
  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({
      path: `${path}.name`,
      code: 'INVALID_STRING',
      message: 'name must be a non-empty string when provided.',
    });
  }

  if (!isPlainObject(value.params) || Object.keys(value.params).length === 0) {
    issues.push({
      path: `${path}.params`,
      code: 'INVALID_TYPE',
      message: 'params must be a non-empty plain object of feature parameters.',
    });
  } else {
    for (const k of Object.keys(value.params)) {
      if (EDIT_FORBIDDEN_PARAM_KEYS.has(k)) {
        issues.push({
          path: `${path}.params.${k}`,
          code: 'FORBIDDEN_PROPERTY',
          message: `Property "${k}" cannot be modified via EDIT_FEATURE.`,
        });
      }
    }
    assertAllNumbersFinite(value.params, `${path}.params`, issues);
  }

  if (issues.length > issueCountBefore || !featureId || !isPlainObject(value.params)) {
    return undefined;
  }

  const op: HeadlessEditFeatureOperation = {
    type: 'EDIT_FEATURE',
    featureId,
    params: JSON.parse(JSON.stringify(value.params)) as Record<string, unknown>,
  };
  if (value.name !== undefined) op.name = value.name as string;
  return op;
}

function validateSuppressOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSuppressOperation | undefined {
  rejectUnknownKeys(value, SUPPRESS_ALLOWED_KEYS, path, issues);
  const issueCountBefore = issues.length;
  const featureId = validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues);
  if (issues.length > issueCountBefore || !featureId) {
    return undefined;
  }
  return { type: 'SUPPRESS', featureId };
}

function validateUnsuppressOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessUnsuppressOperation | undefined {
  rejectUnknownKeys(value, UNSUPPRESS_ALLOWED_KEYS, path, issues);
  const issueCountBefore = issues.length;
  const featureId = validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues);
  if (issues.length > issueCountBefore || !featureId) {
    return undefined;
  }
  return { type: 'UNSUPPRESS', featureId };
}

function validateDeleteFeatureOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessDeleteFeatureOperation | undefined {
  rejectUnknownKeys(value, DELETE_FEATURE_ALLOWED_KEYS, path, issues);
  const issueCountBefore = issues.length;
  const featureId = validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues);
  if (value.cascade !== undefined && typeof value.cascade !== 'boolean') {
    issues.push({
      path: `${path}.cascade`,
      code: 'INVALID_TYPE',
      message: 'cascade must be a boolean when provided.',
    });
  }
  if (issues.length > issueCountBefore || !featureId) {
    return undefined;
  }
  const op: HeadlessDeleteFeatureOperation = {
    type: 'DELETE_FEATURE',
    featureId,
  };
  if (value.cascade !== undefined) op.cascade = value.cascade as boolean;
  return op;
}

function validatePointRef(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessPointRef | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Expected a point ref object.' });
    return undefined;
  }
  const before = issues.length;
  if (value.kind === 'POINT3D') {
    rejectUnknownKeys(value, POINT3D_REF_KEYS, path, issues);
    const pt = validateVector3(value.point, `${path}.point`, issues, false);
    if (issues.length > before || !pt) return undefined;
    return { kind: 'POINT3D', point: pt };
  }
  if (value.kind === 'DATUM_POINT') {
    rejectUnknownKeys(value, DATUM_POINT_REF_KEYS, path, issues);
    const pointId = validateFeatureTargetRef(value.pointId, `${path}.pointId`, issues);
    if (issues.length > before || !pointId) return undefined;
    return { kind: 'DATUM_POINT', pointId };
  }
  if (value.kind === 'VERTEX') {
    rejectUnknownKeys(value, VERTEX_REF_KEYS, path, issues);
    const selector = validateSelector(value.selector, `${path}.selector`, issues);
    if (selector && selector.subType !== 'VERTEX') {
      issues.push({
        path: `${path}.selector.subType`,
        code: 'INVALID_ENUM',
        message: 'VERTEX point ref selector subType must be "VERTEX".',
      });
    }
    if (issues.length > before || !selector) return undefined;
    return { kind: 'VERTEX', selector };
  }
  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: 'point ref kind must be one of: POINT3D, DATUM_POINT, VERTEX.',
  });
  return undefined;
}

function validateAxisRef(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessAxisRef | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Expected an axis ref object.' });
    return undefined;
  }
  const before = issues.length;
  if (value.kind === 'DATUM_LINE') {
    rejectUnknownKeys(value, DATUM_LINE_AXIS_REF_KEYS, path, issues);
    const lineId = validateFeatureTargetRef(value.lineId, `${path}.lineId`, issues);
    if (issues.length > before || !lineId) return undefined;
    return { kind: 'DATUM_LINE', lineId };
  }
  if (value.kind === 'EDGE') {
    rejectUnknownKeys(value, EDGE_AXIS_REF_KEYS, path, issues);
    const selector = validateSelector(value.selector, `${path}.selector`, issues);
    if (selector && selector.subType !== 'EDGE') {
      issues.push({
        path: `${path}.selector.subType`,
        code: 'INVALID_ENUM',
        message: 'EDGE axis ref selector subType must be "EDGE".',
      });
    }
    if (issues.length > before || !selector) return undefined;
    return { kind: 'EDGE', selector };
  }
  if (value.kind === 'AXIS_VECTOR') {
    rejectUnknownKeys(value, VECTOR_AXIS_REF_KEYS, path, issues);
    const dir = validateVector3(value.direction, `${path}.direction`, issues, true);
    let origin: Vector3D | undefined;
    if (value.origin !== undefined) {
      origin = validateVector3(value.origin, `${path}.origin`, issues, false);
    }
    if (issues.length > before || !dir) return undefined;
    return origin ? { kind: 'AXIS_VECTOR', origin, direction: dir } : { kind: 'AXIS_VECTOR', direction: dir };
  }
  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: 'axis ref kind must be one of: DATUM_LINE, EDGE, AXIS_VECTOR.',
  });
  return undefined;
}

function validateDatumPlaneOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessDatumPlaneOperation | undefined {
  rejectUnknownKeys(value, DATUM_PLANE_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({ path: `${path}.featureId`, code: 'INVALID_STRING', message: 'featureId must be a non-empty string.' });
  }
  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({ path: `${path}.name`, code: 'INVALID_STRING', message: 'name must be a non-empty string.' });
  }
  if (!isOneOf(value.mode, DATUM_PLANE_MODES)) {
    issues.push({
      path: `${path}.mode`,
      code: 'INVALID_ENUM',
      message: `mode must be one of: ${DATUM_PLANE_MODES.join(', ')}.`,
    });
  }
  const basePlane = validateSketchPlaneSpec(value.basePlane, `${path}.basePlane`, issues);
  if (value.offset !== undefined && !isFiniteNumber(value.offset)) {
    issues.push({ path: `${path}.offset`, code: 'INVALID_NUMBER', message: 'offset must be a finite number.' });
  }
  if (value.flipNormal !== undefined && typeof value.flipNormal !== 'boolean') {
    issues.push({ path: `${path}.flipNormal`, code: 'INVALID_TYPE', message: 'flipNormal must be a boolean.' });
  }
  if (value.angle !== undefined && (!isFiniteNumber(value.angle) || Math.abs(value.angle) > 360)) {
    issues.push({ path: `${path}.angle`, code: 'INVALID_NUMBER', message: 'angle must be a finite number in [-360, 360].' });
  }

  let secondPlane: HeadlessSketchPlaneSpec | undefined;
  if (value.secondPlane !== undefined) {
    secondPlane = validateSketchPlaneSpec(value.secondPlane, `${path}.secondPlane`, issues);
  }
  let rotationAxis: HeadlessAxisRef | undefined;
  if (value.rotationAxis !== undefined) {
    rotationAxis = validateAxisRef(value.rotationAxis, `${path}.rotationAxis`, issues);
  }

  if (value.mode === 'ANGLE' && value.angle === undefined) {
    issues.push({ path: `${path}.angle`, code: 'REQUIRED_FIELD', message: 'ANGLE mode requires angle.' });
  }
  if (value.mode === 'MIDPLANE' && value.secondPlane === undefined) {
    issues.push({ path: `${path}.secondPlane`, code: 'REQUIRED_FIELD', message: 'MIDPLANE mode requires secondPlane.' });
  }

  if (issues.length > before || !basePlane) return undefined;
  const op: HeadlessDatumPlaneOperation = {
    type: 'DATUM_PLANE',
    mode: value.mode as HeadlessDatumPlaneMode,
    basePlane,
  };
  if (value.featureId !== undefined) op.featureId = value.featureId as string;
  if (value.name !== undefined) op.name = value.name as string;
  if (secondPlane !== undefined) op.secondPlane = secondPlane;
  if (value.offset !== undefined) op.offset = value.offset as number;
  if (value.flipNormal !== undefined) op.flipNormal = value.flipNormal as boolean;
  if (value.angle !== undefined) op.angle = value.angle as number;
  if (rotationAxis !== undefined) op.rotationAxis = rotationAxis;
  return op;
}

function validateDatumLineOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessDatumLineOperation | undefined {
  rejectUnknownKeys(value, DATUM_LINE_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({ path: `${path}.featureId`, code: 'INVALID_STRING', message: 'featureId must be a non-empty string.' });
  }
  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({ path: `${path}.name`, code: 'INVALID_STRING', message: 'name must be a non-empty string.' });
  }
  if (!isOneOf(value.mode, DATUM_LINE_MODES)) {
    issues.push({
      path: `${path}.mode`,
      code: 'INVALID_ENUM',
      message: `mode must be one of: ${DATUM_LINE_MODES.join(', ')}.`,
    });
  }
  if (value.isReversed !== undefined && typeof value.isReversed !== 'boolean') {
    issues.push({ path: `${path}.isReversed`, code: 'INVALID_TYPE', message: 'isReversed must be a boolean.' });
  }
  if (value.displayLength !== undefined && (!isFiniteNumber(value.displayLength) || value.displayLength <= 0)) {
    issues.push({ path: `${path}.displayLength`, code: 'INVALID_NUMBER', message: 'displayLength must be > 0.' });
  }

  let point1: HeadlessPointRef | undefined;
  let point2: HeadlessPointRef | undefined;
  let plane1: HeadlessSketchPlaneSpec | undefined;
  let plane2: HeadlessSketchPlaneSpec | undefined;
  let target: SemanticTopoSelector | undefined;
  let normalPlane: HeadlessSketchPlaneSpec | undefined;
  let normalDirection: Vector3D | undefined;

  if (value.point1 !== undefined) point1 = validatePointRef(value.point1, `${path}.point1`, issues);
  if (value.point2 !== undefined) point2 = validatePointRef(value.point2, `${path}.point2`, issues);
  if (value.plane1 !== undefined) plane1 = validateSketchPlaneSpec(value.plane1, `${path}.plane1`, issues);
  if (value.plane2 !== undefined) plane2 = validateSketchPlaneSpec(value.plane2, `${path}.plane2`, issues);
  if (value.target !== undefined) target = validateSelector(value.target, `${path}.target`, issues);
  if (value.normalPlane !== undefined) normalPlane = validateSketchPlaneSpec(value.normalPlane, `${path}.normalPlane`, issues);
  if (value.normalDirection !== undefined) {
    normalDirection = validateVector3(value.normalDirection, `${path}.normalDirection`, issues, true);
  }

  if (value.mode === 'TWO_POINTS' && (!value.point1 || !value.point2)) {
    issues.push({ path, code: 'REQUIRED_FIELD', message: 'TWO_POINTS mode requires both point1 and point2.' });
  }
  if (value.mode === 'TWO_PLANES' && (!value.plane1 || !value.plane2)) {
    issues.push({ path, code: 'REQUIRED_FIELD', message: 'TWO_PLANES mode requires both plane1 and plane2.' });
  }
  if (value.mode === 'CYLINDER_AXIS') {
    if (!value.target) {
      issues.push({ path: `${path}.target`, code: 'REQUIRED_FIELD', message: 'CYLINDER_AXIS mode requires target FACE selector.' });
    } else if (target && target.subType !== 'FACE') {
      issues.push({ path: `${path}.target.subType`, code: 'INVALID_ENUM', message: 'CYLINDER_AXIS target subType must be "FACE".' });
    }
  }
  if (value.mode === 'EDGE') {
    if (!value.target) {
      issues.push({ path: `${path}.target`, code: 'REQUIRED_FIELD', message: 'EDGE mode requires target EDGE selector.' });
    } else if (target && target.subType !== 'EDGE') {
      issues.push({ path: `${path}.target.subType`, code: 'INVALID_ENUM', message: 'EDGE mode target subType must be "EDGE".' });
    }
  }
  if (value.mode === 'POINT_NORMAL') {
    if (!value.point1) {
      issues.push({ path: `${path}.point1`, code: 'REQUIRED_FIELD', message: 'POINT_NORMAL mode requires point1.' });
    }
    if (!value.normalPlane && !value.normalDirection) {
      issues.push({ path, code: 'REQUIRED_FIELD', message: 'POINT_NORMAL mode requires normalPlane or normalDirection.' });
    }
  }

  if (issues.length > before) return undefined;
  const op: HeadlessDatumLineOperation = {
    type: 'DATUM_LINE',
    mode: value.mode as HeadlessDatumLineMode,
  };
  if (value.featureId !== undefined) op.featureId = value.featureId as string;
  if (value.name !== undefined) op.name = value.name as string;
  if (point1 !== undefined) op.point1 = point1;
  if (point2 !== undefined) op.point2 = point2;
  if (plane1 !== undefined) op.plane1 = plane1;
  if (plane2 !== undefined) op.plane2 = plane2;
  if (target !== undefined) op.target = target;
  if (normalPlane !== undefined) op.normalPlane = normalPlane;
  if (normalDirection !== undefined) op.normalDirection = normalDirection;
  if (value.isReversed !== undefined) op.isReversed = value.isReversed as boolean;
  if (value.displayLength !== undefined) op.displayLength = value.displayLength as number;
  return op;
}

function validateDatumPointOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessDatumPointOperation | undefined {
  rejectUnknownKeys(value, DATUM_POINT_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({ path: `${path}.featureId`, code: 'INVALID_STRING', message: 'featureId must be a non-empty string.' });
  }
  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({ path: `${path}.name`, code: 'INVALID_STRING', message: 'name must be a non-empty string.' });
  }
  if (!isOneOf(value.mode, DATUM_POINT_MODES)) {
    issues.push({
      path: `${path}.mode`,
      code: 'INVALID_ENUM',
      message: `mode must be one of: ${DATUM_POINT_MODES.join(', ')}.`,
    });
  }
  if (
    value.curveRatio !== undefined &&
    (!isFiniteNumber(value.curveRatio) || value.curveRatio < 0 || value.curveRatio > 1)
  ) {
    issues.push({ path: `${path}.curveRatio`, code: 'INVALID_NUMBER', message: 'curveRatio must be in [0, 1].' });
  }

  let coordinates: Vector3D | undefined;
  let target: SemanticTopoSelector | undefined;
  let datumLineId: HeadlessFeatureTargetRef | undefined;
  let planes: [HeadlessSketchPlaneSpec, HeadlessSketchPlaneSpec, HeadlessSketchPlaneSpec] | undefined;
  let point1: HeadlessPointRef | undefined;
  let point2: HeadlessPointRef | undefined;

  if (value.coordinates !== undefined) coordinates = validateVector3(value.coordinates, `${path}.coordinates`, issues, false);
  if (value.target !== undefined) target = validateSelector(value.target, `${path}.target`, issues);
  if (value.datumLineId !== undefined) datumLineId = validateFeatureTargetRef(value.datumLineId, `${path}.datumLineId`, issues);
  if (value.point1 !== undefined) point1 = validatePointRef(value.point1, `${path}.point1`, issues);
  if (value.point2 !== undefined) point2 = validatePointRef(value.point2, `${path}.point2`, issues);
  if (value.planes !== undefined) {
    if (!Array.isArray(value.planes) || value.planes.length !== 3) {
      issues.push({ path: `${path}.planes`, code: 'INVALID_ARRAY', message: 'planes must be an array of exactly 3 plane specs.' });
    } else {
      const p0 = validateSketchPlaneSpec(value.planes[0], `${path}.planes[0]`, issues);
      const p1 = validateSketchPlaneSpec(value.planes[1], `${path}.planes[1]`, issues);
      const p2 = validateSketchPlaneSpec(value.planes[2], `${path}.planes[2]`, issues);
      if (p0 && p1 && p2) planes = [p0, p1, p2];
    }
  }

  if (value.mode === 'COORDINATES' && value.coordinates === undefined) {
    issues.push({ path: `${path}.coordinates`, code: 'REQUIRED_FIELD', message: 'COORDINATES mode requires coordinates.' });
  }
  if (value.mode === 'ON_CURVE_RATIO') {
    if (value.target === undefined && value.datumLineId === undefined) {
      issues.push({ path, code: 'REQUIRED_FIELD', message: 'ON_CURVE_RATIO requires target EDGE selector or datumLineId.' });
    }
    if (target && target.subType !== 'EDGE') {
      issues.push({ path: `${path}.target.subType`, code: 'INVALID_ENUM', message: 'ON_CURVE_RATIO target subType must be "EDGE".' });
    }
  }
  if (value.mode === 'THREE_PLANES' && value.planes === undefined) {
    issues.push({ path: `${path}.planes`, code: 'REQUIRED_FIELD', message: 'THREE_PLANES mode requires planes (3 items).' });
  }
  if (value.mode === 'MIDPOINT' && (!value.point1 || !value.point2)) {
    issues.push({ path, code: 'REQUIRED_FIELD', message: 'MIDPOINT mode requires both point1 and point2.' });
  }

  if (issues.length > before) return undefined;
  const op: HeadlessDatumPointOperation = {
    type: 'DATUM_POINT',
    mode: value.mode as HeadlessDatumPointMode,
  };
  if (value.featureId !== undefined) op.featureId = value.featureId as string;
  if (value.name !== undefined) op.name = value.name as string;
  if (coordinates !== undefined) op.coordinates = coordinates;
  if (value.curveRatio !== undefined) op.curveRatio = value.curveRatio as number;
  if (target !== undefined) op.target = target;
  if (datumLineId !== undefined) op.datumLineId = datumLineId;
  if (planes !== undefined) op.planes = planes;
  if (point1 !== undefined) op.point1 = point1;
  if (point2 !== undefined) op.point2 = point2;
  return op;
}

function validateHelixOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessHelixOperation | undefined {
  rejectUnknownKeys(value, HELIX_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({ path: `${path}.featureId`, code: 'INVALID_STRING', message: 'featureId must be a non-empty string.' });
  }
  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({ path: `${path}.name`, code: 'INVALID_STRING', message: 'name must be a non-empty string.' });
  }
  if (!isOneOf(value.definitionMode, HELIX_DEFINITION_MODES)) {
    issues.push({
      path: `${path}.definitionMode`,
      code: 'INVALID_ENUM',
      message: `definitionMode must be one of: ${HELIX_DEFINITION_MODES.join(', ')}.`,
    });
  }
  if (!isFiniteNumber(value.radius) || value.radius <= 0) {
    issues.push({ path: `${path}.radius`, code: 'INVALID_NUMBER', message: 'radius must be a finite number > 0.' });
  }
  if (value.pitch !== undefined && (!isFiniteNumber(value.pitch) || value.pitch <= 0)) {
    issues.push({ path: `${path}.pitch`, code: 'INVALID_NUMBER', message: 'pitch must be > 0.' });
  }
  if (value.height !== undefined && (!isFiniteNumber(value.height) || value.height <= 0)) {
    issues.push({ path: `${path}.height`, code: 'INVALID_NUMBER', message: 'height must be > 0.' });
  }
  if (value.revolutions !== undefined && (!isFiniteNumber(value.revolutions) || value.revolutions <= 0)) {
    issues.push({ path: `${path}.revolutions`, code: 'INVALID_NUMBER', message: 'revolutions must be > 0.' });
  }
  if (value.startAngleDeg !== undefined && !isFiniteNumber(value.startAngleDeg)) {
    issues.push({ path: `${path}.startAngleDeg`, code: 'INVALID_NUMBER', message: 'startAngleDeg must be a finite number.' });
  }
  if (value.handedness !== undefined && !isOneOf(value.handedness, HELIX_HANDEDNESS_VALUES)) {
    issues.push({ path: `${path}.handedness`, code: 'INVALID_ENUM', message: 'handedness must be RIGHT_HAND or LEFT_HAND.' });
  }
  if (value.reverseDirection !== undefined && typeof value.reverseDirection !== 'boolean') {
    issues.push({ path: `${path}.reverseDirection`, code: 'INVALID_TYPE', message: 'reverseDirection must be a boolean.' });
  }
  if (value.taperAngleDeg !== undefined && (!isFiniteNumber(value.taperAngleDeg) || Math.abs(value.taperAngleDeg) >= 85)) {
    issues.push({ path: `${path}.taperAngleDeg`, code: 'INVALID_NUMBER', message: 'taperAngleDeg must be strictly within (-85, 85).' });
  }
  if (value.taperOutward !== undefined && typeof value.taperOutward !== 'boolean') {
    issues.push({ path: `${path}.taperOutward`, code: 'INVALID_TYPE', message: 'taperOutward must be a boolean.' });
  }

  let basePlane: HeadlessSketchPlaneSpec | undefined;
  if (value.basePlane !== undefined) {
    basePlane = validateSketchPlaneSpec(value.basePlane, `${path}.basePlane`, issues);
  }
  let center2D: Point2D | undefined;
  if (value.center2D !== undefined) {
    center2D = validatePoint2D(value.center2D, `${path}.center2D`, issues);
  }

  let variablePitchRegions: HeadlessHelixVariablePitchRegion[] | undefined;
  if (value.variablePitchRegions !== undefined) {
    if (!Array.isArray(value.variablePitchRegions) || value.variablePitchRegions.length < 2) {
      issues.push({ path: `${path}.variablePitchRegions`, code: 'INVALID_ARRAY', message: 'variablePitchRegions must have at least 2 entries.' });
    } else {
      variablePitchRegions = [];
      for (let i = 0; i < value.variablePitchRegions.length; i += 1) {
        const raw = value.variablePitchRegions[i];
        const rPath = `${path}.variablePitchRegions[${i}]`;
        if (!isPlainObject(raw)) {
          issues.push({ path: rPath, code: 'INVALID_TYPE', message: 'Expected variable pitch region object.' });
          continue;
        }
        rejectUnknownKeys(raw, HELIX_VAR_REGION_KEYS, rPath, issues);
        if (!isFiniteNumber(raw.revolution) || raw.revolution < 0) {
          issues.push({ path: `${rPath}.revolution`, code: 'INVALID_NUMBER', message: 'revolution must be >= 0.' });
        }
        if (!isFiniteNumber(raw.pitch) || raw.pitch <= 0) {
          issues.push({ path: `${rPath}.pitch`, code: 'INVALID_NUMBER', message: 'pitch must be > 0.' });
        }
        if (raw.diameter !== undefined && (!isFiniteNumber(raw.diameter) || raw.diameter <= 0)) {
          issues.push({ path: `${rPath}.diameter`, code: 'INVALID_NUMBER', message: 'diameter must be > 0.' });
        }
        variablePitchRegions.push({
          revolution: raw.revolution as number,
          pitch: raw.pitch as number,
          ...(raw.diameter !== undefined ? { diameter: raw.diameter as number } : {}),
        });
      }
    }
  }

  if (value.definitionMode === 'PITCH_AND_REVOLUTIONS' && (value.pitch === undefined || value.revolutions === undefined)) {
    issues.push({ path, code: 'REQUIRED_FIELD', message: 'PITCH_AND_REVOLUTIONS requires pitch and revolutions.' });
  }
  if (value.definitionMode === 'HEIGHT_AND_REVOLUTIONS' && (value.height === undefined || value.revolutions === undefined)) {
    issues.push({ path, code: 'REQUIRED_FIELD', message: 'HEIGHT_AND_REVOLUTIONS requires height and revolutions.' });
  }
  if (value.definitionMode === 'HEIGHT_AND_PITCH' && (value.height === undefined || value.pitch === undefined)) {
    issues.push({ path, code: 'REQUIRED_FIELD', message: 'HEIGHT_AND_PITCH requires height and pitch.' });
  }
  if (value.definitionMode === 'VARIABLE_PITCH' && value.variablePitchRegions === undefined) {
    issues.push({ path: `${path}.variablePitchRegions`, code: 'REQUIRED_FIELD', message: 'VARIABLE_PITCH requires variablePitchRegions.' });
  }

  if (issues.length > before) return undefined;
  const op: HeadlessHelixOperation = {
    type: 'HELIX',
    definitionMode: value.definitionMode as HeadlessHelixDefinitionMode,
    radius: value.radius as number,
  };
  if (value.featureId !== undefined) op.featureId = value.featureId as string;
  if (value.name !== undefined) op.name = value.name as string;
  if (basePlane !== undefined) op.basePlane = basePlane;
  if (center2D !== undefined) op.center2D = center2D;
  if (value.pitch !== undefined) op.pitch = value.pitch as number;
  if (value.height !== undefined) op.height = value.height as number;
  if (value.revolutions !== undefined) op.revolutions = value.revolutions as number;
  if (value.startAngleDeg !== undefined) op.startAngleDeg = value.startAngleDeg as number;
  if (value.handedness !== undefined) op.handedness = value.handedness as 'RIGHT_HAND' | 'LEFT_HAND';
  if (value.reverseDirection !== undefined) op.reverseDirection = value.reverseDirection as boolean;
  if (value.taperAngleDeg !== undefined) op.taperAngleDeg = value.taperAngleDeg as number;
  if (value.taperOutward !== undefined) op.taperOutward = value.taperOutward as boolean;
  if (variablePitchRegions !== undefined) op.variablePitchRegions = variablePitchRegions;
  return op;
}

function validateRibOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessRibOperation | undefined {
  rejectUnknownKeys(value, RIB_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({ path: `${path}.featureId`, code: 'INVALID_STRING', message: 'featureId must be a non-empty string.' });
  }
  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({ path: `${path}.name`, code: 'INVALID_STRING', message: 'name must be a non-empty string.' });
  }
  if (value.sketchName !== undefined && !isNonEmptyString(value.sketchName)) {
    issues.push({ path: `${path}.sketchName`, code: 'INVALID_STRING', message: 'sketchName must be a non-empty string.' });
  }
  const profile = validateSketchProfile(value.profile, `${path}.profile`, issues);
  const isSketchRef = profile?.kind === 'SKETCH_REF';
  const plane =
    value.plane !== undefined || !isSketchRef
      ? validateSketchPlaneSpec(value.plane, `${path}.plane`, issues)
      : undefined;
  if (!isFiniteNumber(value.thickness) || value.thickness <= 0) {
    issues.push({ path: `${path}.thickness`, code: 'INVALID_NUMBER', message: 'thickness must be a finite number > 0.' });
  }
  if (value.thicknessSide !== undefined && !isOneOf(value.thicknessSide, RIB_THICKNESS_SIDES)) {
    issues.push({
      path: `${path}.thicknessSide`,
      code: 'INVALID_ENUM',
      message: `thicknessSide must be one of: ${RIB_THICKNESS_SIDES.join(', ')}.`,
    });
  }
  if (value.extrusionMode !== undefined && !isOneOf(value.extrusionMode, RIB_EXTRUSION_MODES)) {
    issues.push({
      path: `${path}.extrusionMode`,
      code: 'INVALID_ENUM',
      message: `extrusionMode must be one of: ${RIB_EXTRUSION_MODES.join(', ')}.`,
    });
  }
  if (value.flipMaterialSide !== undefined && typeof value.flipMaterialSide !== 'boolean') {
    issues.push({ path: `${path}.flipMaterialSide`, code: 'INVALID_TYPE', message: 'flipMaterialSide must be a boolean.' });
  }
  if (
    value.draftAngle !== undefined &&
    (!isFiniteNumber(value.draftAngle) || value.draftAngle < 0 || value.draftAngle > 45)
  ) {
    issues.push({ path: `${path}.draftAngle`, code: 'INVALID_NUMBER', message: 'draftAngle must be in [0, 45].' });
  }
  if (value.draftOutward !== undefined && typeof value.draftOutward !== 'boolean') {
    issues.push({ path: `${path}.draftOutward`, code: 'INVALID_TYPE', message: 'draftOutward must be a boolean.' });
  }

  if (issues.length > before || (!isSketchRef && !plane) || !profile) return undefined;
  const op: HeadlessRibOperation = {
    type: 'RIB',
    ...(plane ? { plane } : {}),
    profile,
    thickness: value.thickness as number,
  };
  if (value.featureId !== undefined) op.featureId = value.featureId as string;
  if (value.name !== undefined) op.name = value.name as string;
  if (value.sketchName !== undefined) op.sketchName = value.sketchName as string;
  if (value.thicknessSide !== undefined) op.thicknessSide = value.thicknessSide as HeadlessRibThicknessSide;
  if (value.extrusionMode !== undefined) op.extrusionMode = value.extrusionMode as HeadlessRibExtrusionMode;
  if (value.flipMaterialSide !== undefined) op.flipMaterialSide = value.flipMaterialSide as boolean;
  if (value.draftAngle !== undefined) op.draftAngle = value.draftAngle as number;
  if (value.draftOutward !== undefined) op.draftOutward = value.draftOutward as boolean;
  return op;
}

function validateBooleanOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessBooleanOperation | undefined {
  rejectUnknownKeys(value, BOOLEAN_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({ path: `${path}.featureId`, code: 'INVALID_STRING', message: 'featureId must be a non-empty string.' });
  }
  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({ path: `${path}.name`, code: 'INVALID_STRING', message: 'name must be a non-empty string.' });
  }
  if (!isOneOf(value.operation, BOOLEAN_OP_TYPES)) {
    issues.push({
      path: `${path}.operation`,
      code: 'INVALID_ENUM',
      message: `operation must be one of: ${BOOLEAN_OP_TYPES.join(', ')}.`,
    });
  }
  const targetBodyFeatureId = validateFeatureTargetRef(
    value.targetBodyFeatureId,
    `${path}.targetBodyFeatureId`,
    issues
  );
  const toolBodyFeatureIds: HeadlessFeatureTargetRef[] = [];
  if (!Array.isArray(value.toolBodyFeatureIds) || value.toolBodyFeatureIds.length === 0) {
    issues.push({
      path: `${path}.toolBodyFeatureIds`,
      code: 'INVALID_ARRAY',
      message: 'toolBodyFeatureIds must be a non-empty array of feature IDs or $ref expressions.',
    });
  } else {
    for (let i = 0; i < value.toolBodyFeatureIds.length; i += 1) {
      const ref = validateFeatureTargetRef(
        value.toolBodyFeatureIds[i],
        `${path}.toolBodyFeatureIds[${i}]`,
        issues
      );
      if (ref) toolBodyFeatureIds.push(ref);
    }
  }
  if (value.keepTools !== undefined && typeof value.keepTools !== 'boolean') {
    issues.push({ path: `${path}.keepTools`, code: 'INVALID_TYPE', message: 'keepTools must be a boolean.' });
  }

  if (issues.length > before || !targetBodyFeatureId) return undefined;
  const op: HeadlessBooleanOperation = {
    type: 'BOOLEAN',
    operation: value.operation as HeadlessBooleanOpType,
    targetBodyFeatureId,
    toolBodyFeatureIds,
  };
  if (value.featureId !== undefined) op.featureId = value.featureId as string;
  if (value.name !== undefined) op.name = value.name as string;
  if (value.keepTools !== undefined) op.keepTools = value.keepTools as boolean;
  return op;
}

function validateSplitToolSpec(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSplitToolSpec | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Expected a split tool spec object.' });
    return undefined;
  }
  const before = issues.length;
  if (value.kind === 'DEFAULT_PLANE' || value.kind === 'DATUM_PLANE') {
    const plane = validateSketchPlaneSpec(value, path, issues);
    if (!plane || (plane.kind !== 'DEFAULT_PLANE' && plane.kind !== 'DATUM_PLANE')) return undefined;
    return plane;
  }
  if (value.kind === 'FACE') {
    rejectUnknownKeys(value, SPLIT_FACE_TOOL_KEYS, path, issues);
    const selector = validateSelector(value.selector, `${path}.selector`, issues);
    if (selector && selector.subType !== 'FACE') {
      issues.push({ path: `${path}.selector.subType`, code: 'INVALID_ENUM', message: 'FACE tool selector subType must be "FACE".' });
    }
    if (issues.length > before || !selector) return undefined;
    return { kind: 'FACE', selector };
  }
  if (value.kind === 'SKETCH') {
    rejectUnknownKeys(value, SPLIT_SKETCH_TOOL_KEYS, path, issues);
    const plane = validateSketchPlaneSpec(value.plane, `${path}.plane`, issues);
    const profile = validateSketchProfile(value.profile, `${path}.profile`, issues);
    if (issues.length > before || !plane || !profile) return undefined;
    return { kind: 'SKETCH', plane, profile };
  }
  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: 'split tool kind must be one of: DEFAULT_PLANE, DATUM_PLANE, FACE, SKETCH.',
  });
  return undefined;
}

function validateSplitOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSplitOperation | undefined {
  rejectUnknownKeys(value, SPLIT_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({ path: `${path}.featureId`, code: 'INVALID_STRING', message: 'featureId must be a non-empty string.' });
  }
  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({ path: `${path}.name`, code: 'INVALID_STRING', message: 'name must be a non-empty string.' });
  }
  if (value.mode !== undefined && !isOneOf(value.mode, SPLIT_MODES)) {
    issues.push({
      path: `${path}.mode`,
      code: 'INVALID_ENUM',
      message: `mode must be one of: ${SPLIT_MODES.join(', ')}.`,
    });
  }
  const tools: HeadlessSplitToolSpec[] = [];
  if (!Array.isArray(value.tools) || value.tools.length === 0) {
    issues.push({ path: `${path}.tools`, code: 'INVALID_ARRAY', message: 'tools must be a non-empty array.' });
  } else {
    for (let i = 0; i < value.tools.length; i += 1) {
      const t = validateSplitToolSpec(value.tools[i], `${path}.tools[${i}]`, issues);
      if (t) tools.push(t);
    }
  }
  let targetSolidFeatureIds: HeadlessFeatureTargetRef[] | undefined;
  if (value.targetSolidFeatureIds !== undefined) {
    if (!Array.isArray(value.targetSolidFeatureIds) || value.targetSolidFeatureIds.length === 0) {
      issues.push({ path: `${path}.targetSolidFeatureIds`, code: 'INVALID_ARRAY', message: 'targetSolidFeatureIds must be a non-empty array when provided.' });
    } else {
      targetSolidFeatureIds = [];
      for (let i = 0; i < value.targetSolidFeatureIds.length; i += 1) {
        const ref = validateFeatureTargetRef(
          value.targetSolidFeatureIds[i],
          `${path}.targetSolidFeatureIds[${i}]`,
          issues
        );
        if (ref) targetSolidFeatureIds.push(ref);
      }
    }
  }
  let keptBodyIndices: number[] | undefined;
  if (value.keptBodyIndices !== undefined) {
    if (!Array.isArray(value.keptBodyIndices) || value.keptBodyIndices.length === 0) {
      issues.push({ path: `${path}.keptBodyIndices`, code: 'INVALID_ARRAY', message: 'keptBodyIndices must be a non-empty array of integers >= 0.' });
    } else {
      keptBodyIndices = [];
      for (let i = 0; i < value.keptBodyIndices.length; i += 1) {
        const idx = value.keptBodyIndices[i];
        if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0) {
          issues.push({ path: `${path}.keptBodyIndices[${i}]`, code: 'INVALID_INTEGER', message: 'Each keptBodyIndices entry must be an integer >= 0.' });
        } else {
          keptBodyIndices.push(idx);
        }
      }
    }
  }
  if (value.consumeCutBodies !== undefined && typeof value.consumeCutBodies !== 'boolean') {
    issues.push({ path: `${path}.consumeCutBodies`, code: 'INVALID_TYPE', message: 'consumeCutBodies must be a boolean.' });
  }

  if (issues.length > before) return undefined;
  const op: HeadlessSplitOperation = {
    type: 'SPLIT',
    tools,
  };
  if (value.featureId !== undefined) op.featureId = value.featureId as string;
  if (value.name !== undefined) op.name = value.name as string;
  if (value.mode !== undefined) op.mode = value.mode as HeadlessSplitMode;
  if (targetSolidFeatureIds !== undefined) op.targetSolidFeatureIds = targetSolidFeatureIds;
  if (keptBodyIndices !== undefined) op.keptBodyIndices = keptBodyIndices;
  if (value.consumeCutBodies !== undefined) op.consumeCutBodies = value.consumeCutBodies as boolean;
  return op;
}

function validateMirrorOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessMirrorOperation | undefined {
  rejectUnknownKeys(value, MIRROR_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({ path: `${path}.featureId`, code: 'INVALID_STRING', message: 'featureId must be a non-empty string.' });
  }
  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({ path: `${path}.name`, code: 'INVALID_STRING', message: 'name must be a non-empty string.' });
  }
  const mirrorPlane = validateSketchPlaneSpec(value.mirrorPlane, `${path}.mirrorPlane`, issues);
  let sourceFeatureIds: HeadlessFeatureTargetRef[] | undefined;
  if (value.sourceFeatureIds !== undefined) {
    if (!Array.isArray(value.sourceFeatureIds) || value.sourceFeatureIds.length === 0) {
      issues.push({ path: `${path}.sourceFeatureIds`, code: 'INVALID_ARRAY', message: 'sourceFeatureIds must be a non-empty array when provided.' });
    } else {
      sourceFeatureIds = [];
      for (let i = 0; i < value.sourceFeatureIds.length; i += 1) {
        const ref = validateFeatureTargetRef(
          value.sourceFeatureIds[i],
          `${path}.sourceFeatureIds[${i}]`,
          issues
        );
        if (ref) sourceFeatureIds.push(ref);
      }
    }
  }
  if (value.mergeSolids !== undefined && typeof value.mergeSolids !== 'boolean') {
    issues.push({ path: `${path}.mergeSolids`, code: 'INVALID_TYPE', message: 'mergeSolids must be a boolean.' });
  }

  if (issues.length > before || !mirrorPlane) return undefined;
  const op: HeadlessMirrorOperation = {
    type: 'MIRROR',
    mirrorPlane,
  };
  if (value.featureId !== undefined) op.featureId = value.featureId as string;
  if (value.name !== undefined) op.name = value.name as string;
  if (sourceFeatureIds !== undefined) op.sourceFeatureIds = sourceFeatureIds;
  if (value.mergeSolids !== undefined) op.mergeSolids = value.mergeSolids as boolean;
  return op;
}

function validateMeasureTarget(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessMeasureTarget | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Measure target must be an object.' });
    return undefined;
  }
  const before = issues.length;
  if (value.kind === 'TOPO') {
    rejectUnknownKeys(value, MEASURE_TOPO_TARGET_KEYS, path, issues);
    const selector = validateSelector(value.selector, `${path}.selector`, issues);
    let featureId: HeadlessFeatureTargetRef | undefined;
    if (value.featureId !== undefined) {
      featureId = validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues);
    }
    if (issues.length > before || !selector) return undefined;
    return { kind: 'TOPO', selector, ...(featureId !== undefined ? { featureId } : {}) };
  }
  if (value.kind === 'DATUM_PLANE') {
    rejectUnknownKeys(value, MEASURE_PLANE_TARGET_KEYS, path, issues);
    const planeId = validateFeatureTargetRef(value.planeId, `${path}.planeId`, issues);
    if (issues.length > before || !planeId) return undefined;
    return { kind: 'DATUM_PLANE', planeId };
  }
  if (value.kind === 'DATUM_LINE') {
    rejectUnknownKeys(value, MEASURE_LINE_TARGET_KEYS, path, issues);
    const lineId = validateFeatureTargetRef(value.lineId, `${path}.lineId`, issues);
    if (issues.length > before || !lineId) return undefined;
    return { kind: 'DATUM_LINE', lineId };
  }
  if (value.kind === 'DATUM_POINT') {
    rejectUnknownKeys(value, MEASURE_POINT_TARGET_KEYS, path, issues);
    const pointId = validateFeatureTargetRef(value.pointId, `${path}.pointId`, issues);
    if (issues.length > before || !pointId) return undefined;
    return { kind: 'DATUM_POINT', pointId };
  }
  if (value.kind === 'POINT3D') {
    rejectUnknownKeys(value, MEASURE_POINT3D_TARGET_KEYS, path, issues);
    const point = validateVector3(value.point, `${path}.point`, issues, false);
    if (issues.length > before || !point) return undefined;
    return { kind: 'POINT3D', point };
  }
  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: 'Measure target kind must be one of: TOPO, DATUM_PLANE, DATUM_LINE, DATUM_POINT, POINT3D.',
  });
  return undefined;
}

function validateMeasureOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessMeasureOperation | undefined {
  rejectUnknownKeys(value, MEASURE_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const targets: HeadlessMeasureTarget[] = [];
  if (!Array.isArray(value.targets) || value.targets.length < 1 || value.targets.length > 2) {
    issues.push({
      path: `${path}.targets`,
      code: 'INVALID_ARRAY',
      message: 'targets must be an array with 1 or 2 measure targets.',
    });
  } else {
    for (let i = 0; i < value.targets.length; i += 1) {
      const t = validateMeasureTarget(value.targets[i], `${path}.targets[${i}]`, issues);
      if (t) targets.push(t);
    }
  }

  let measureType: HeadlessMeasureMode | undefined;
  if (value.measureType !== undefined) {
    if (!isOneOf(value.measureType, MEASURE_MODES)) {
      issues.push({
        path: `${path}.measureType`,
        code: 'INVALID_ENUM',
        message: `measureType must be one of: ${MEASURE_MODES.join(', ')}.`,
      });
    } else {
      measureType = value.measureType;
    }
  }

  if (
    (measureType === 'DISTANCE' || measureType === 'ANGLE') &&
    Array.isArray(value.targets) &&
    value.targets.length !== 2
  ) {
    issues.push({
      path: `${path}.targets`,
      code: 'INVALID_ARRAY',
      message: `measureType "${measureType}" requires exactly 2 targets.`,
    });
  }

  if (issues.length > before || targets.length < 1 || targets.length > 2) return undefined;
  const typedTargets: [HeadlessMeasureTarget] | [HeadlessMeasureTarget, HeadlessMeasureTarget] =
    targets.length === 1 ? [targets[0]] : [targets[0], targets[1]];
  return {
    type: 'MEASURE',
    targets: typedTargets,
    ...(measureType !== undefined ? { measureType } : {}),
  };
}

function validateClearanceTarget(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessClearanceTarget | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'Clearance target must be an object.' });
    return undefined;
  }
  const before = issues.length;
  if (value.kind === 'FEATURE_SOLID') {
    rejectUnknownKeys(value, CLEARANCE_SOLID_TARGET_KEYS, path, issues);
    const featureId = validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues);
    if (issues.length > before || !featureId) return undefined;
    return { kind: 'FEATURE_SOLID', featureId };
  }
  if (value.kind === 'TOPO') {
    rejectUnknownKeys(value, CLEARANCE_TOPO_TARGET_KEYS, path, issues);
    const selector = validateSelector(value.selector, `${path}.selector`, issues);
    let featureId: HeadlessFeatureTargetRef | undefined;
    if (value.featureId !== undefined) {
      featureId = validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues);
    }
    if (issues.length > before || !selector) return undefined;
    return { kind: 'TOPO', selector, ...(featureId !== undefined ? { featureId } : {}) };
  }
  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: 'Clearance target kind must be FEATURE_SOLID or TOPO.',
  });
  return undefined;
}

function validateClearanceOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessClearanceOperation | undefined {
  rejectUnknownKeys(value, CLEARANCE_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  let featureIds: HeadlessFeatureTargetRef[] | undefined;
  if (value.featureIds !== undefined) {
    if (!Array.isArray(value.featureIds) || value.featureIds.length < 2) {
      issues.push({
        path: `${path}.featureIds`,
        code: 'INVALID_ARRAY',
        message: 'featureIds must contain at least 2 feature references.',
      });
    } else {
      featureIds = [];
      for (let i = 0; i < value.featureIds.length; i += 1) {
        const ref = validateFeatureTargetRef(value.featureIds[i], `${path}.featureIds[${i}]`, issues);
        if (ref) featureIds.push(ref);
      }
    }
  }

  let targetA: HeadlessClearanceTarget | undefined;
  let targetB: HeadlessClearanceTarget | undefined;
  if (value.targetA !== undefined || value.targetB !== undefined) {
    if (value.featureIds !== undefined) {
      issues.push({
        path,
        code: 'CONFLICTING_FIELDS',
        message: 'Specify either featureIds OR targetA/targetB, not both.',
      });
    }
    if (value.targetA === undefined || value.targetB === undefined) {
      issues.push({
        path,
        code: 'REQUIRED_FIELD',
        message: 'Both targetA and targetB must be provided together.',
      });
    } else {
      targetA = validateClearanceTarget(value.targetA, `${path}.targetA`, issues);
      targetB = validateClearanceTarget(value.targetB, `${path}.targetB`, issues);
    }
  }

  if (
    value.minClearance !== undefined &&
    (!isFiniteNumber(value.minClearance) || value.minClearance < 0)
  ) {
    issues.push({
      path: `${path}.minClearance`,
      code: 'INVALID_NUMBER',
      message: 'minClearance must be a finite number >= 0.',
    });
  }

  if (
    value.fuzzyToleranceMm !== undefined &&
    (!isFiniteNumber(value.fuzzyToleranceMm) || value.fuzzyToleranceMm <= 0)
  ) {
    issues.push({
      path: `${path}.fuzzyToleranceMm`,
      code: 'INVALID_NUMBER',
      message: 'fuzzyToleranceMm must be a finite number > 0.',
    });
  }

  if (issues.length > before) return undefined;
  const op: HeadlessClearanceOperation = { type: 'CLEARANCE' };
  if (featureIds !== undefined) op.featureIds = featureIds;
  if (targetA !== undefined) op.targetA = targetA;
  if (targetB !== undefined) op.targetB = targetB;
  if (value.minClearance !== undefined) op.minClearance = value.minClearance as number;
  if (value.fuzzyToleranceMm !== undefined) op.fuzzyToleranceMm = value.fuzzyToleranceMm as number;
  return op;
}

function validateDraftPullDirectionSpec(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessDraftPullDirectionSpec | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'pullDirection must be an object.' });
    return undefined;
  }
  if (value.kind === 'AXIS_VECTOR' || value.kind === 'DATUM_LINE' || value.kind === 'EDGE') {
    return validateAxisRef(value, path, issues);
  }
  if (value.kind === 'DEFAULT_PLANE' || value.kind === 'DATUM_PLANE' || value.kind === 'FACE') {
    return validateSketchPlaneSpec(value, path, issues);
  }
  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message:
      'pullDirection.kind must be one of: AXIS_VECTOR, DATUM_LINE, EDGE, DEFAULT_PLANE, DATUM_PLANE, FACE.',
  });
  return undefined;
}

function validateDraftAnalysisOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessDraftAnalysisOperation | undefined {
  rejectUnknownKeys(value, DRAFT_ANALYSIS_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const pullDirection = validateDraftPullDirectionSpec(
    value.pullDirection,
    `${path}.pullDirection`,
    issues
  );

  if (value.reversePullDirection !== undefined && typeof value.reversePullDirection !== 'boolean') {
    issues.push({
      path: `${path}.reversePullDirection`,
      code: 'INVALID_TYPE',
      message: 'reversePullDirection must be a boolean.',
    });
  }

  if (
    value.minDraftAngleDeg !== undefined &&
    (!isFiniteNumber(value.minDraftAngleDeg) ||
      value.minDraftAngleDeg < 0 ||
      value.minDraftAngleDeg >= 90)
  ) {
    issues.push({
      path: `${path}.minDraftAngleDeg`,
      code: 'INVALID_NUMBER',
      message: 'minDraftAngleDeg must be a finite number in [0, 90).',
    });
  }

  if (
    value.angleToleranceDeg !== undefined &&
    (!isFiniteNumber(value.angleToleranceDeg) ||
      value.angleToleranceDeg < 0 ||
      value.angleToleranceDeg >= 45)
  ) {
    issues.push({
      path: `${path}.angleToleranceDeg`,
      code: 'INVALID_NUMBER',
      message: 'angleToleranceDeg must be a finite number in [0, 45).',
    });
  }

  let faces: SemanticTopoSelector[] | undefined;
  if (value.faces !== undefined) {
    if (!Array.isArray(value.faces) || value.faces.length === 0) {
      issues.push({
        path: `${path}.faces`,
        code: 'INVALID_ARRAY',
        message: 'faces must be a non-empty array of FACE selectors when provided.',
      });
    } else {
      faces = [];
      for (let i = 0; i < value.faces.length; i += 1) {
        const sel = validateSelector(value.faces[i], `${path}.faces[${i}]`, issues);
        if (sel) {
          if (sel.subType !== 'FACE') {
            issues.push({
              path: `${path}.faces[${i}].subType`,
              code: 'INVALID_SUBTYPE',
              message: 'DRAFT_ANALYSIS.faces selectors must have subType "FACE".',
            });
          } else {
            faces.push(sel);
          }
        }
      }
    }
  }

  let featureId: HeadlessFeatureTargetRef | undefined;
  if (value.featureId !== undefined) {
    featureId = validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues);
  }

  if (issues.length > before || !pullDirection) return undefined;
  const op: HeadlessDraftAnalysisOperation = {
    type: 'DRAFT_ANALYSIS',
    pullDirection,
  };
  if (value.reversePullDirection !== undefined) {
    op.reversePullDirection = value.reversePullDirection as boolean;
  }
  if (value.minDraftAngleDeg !== undefined) {
    op.minDraftAngleDeg = value.minDraftAngleDeg as number;
  }
  if (faces !== undefined) op.faces = faces;
  if (featureId !== undefined) op.featureId = featureId;
  if (value.angleToleranceDeg !== undefined) {
    op.angleToleranceDeg = value.angleToleranceDeg as number;
  }
  return op;
}

function validateGlobalVariableOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessGlobalVariableOperation | undefined {
  rejectUnknownKeys(value, GLOBAL_VARIABLE_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  if (
    typeof value.action !== 'string' ||
    !GLOBAL_VARIABLE_ACTIONS.includes(value.action as HeadlessGlobalVariableAction)
  ) {
    issues.push({
      path: `${path}.action`,
      code: 'INVALID_ENUM',
      message: `action must be one of: ${GLOBAL_VARIABLE_ACTIONS.join(', ')}.`,
    });
    return undefined;
  }
  const action = value.action as HeadlessGlobalVariableAction;

  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({
      path: `${path}.name`,
      code: 'INVALID_STRING',
      message: 'name must be a non-empty string.',
    });
  }
  if (value.expression !== undefined && !isNonEmptyString(value.expression)) {
    issues.push({
      path: `${path}.expression`,
      code: 'INVALID_STRING',
      message: 'expression must be a non-empty string.',
    });
  }
  if (
    value.unit !== undefined &&
    (typeof value.unit !== 'string' ||
      !(GLOBAL_VARIABLE_UNITS as readonly string[]).includes(value.unit))
  ) {
    issues.push({
      path: `${path}.unit`,
      code: 'INVALID_ENUM',
      message: 'unit must be "mm" or "deg".',
    });
  }
  if (value.description !== undefined && typeof value.description !== 'string') {
    issues.push({
      path: `${path}.description`,
      code: 'INVALID_TYPE',
      message: 'description must be a string.',
    });
  }

  let variables: HeadlessGlobalVariableEntryInput[] | undefined;
  if (value.variables !== undefined) {
    if (!Array.isArray(value.variables) || value.variables.length === 0) {
      issues.push({
        path: `${path}.variables`,
        code: 'INVALID_ARRAY',
        message: 'variables must be a non-empty array of variable entries.',
      });
    } else {
      variables = [];
      for (let i = 0; i < value.variables.length; i += 1) {
        const entry = value.variables[i];
        const entryPath = `${path}.variables[${i}]`;
        if (!isPlainObject(entry)) {
          issues.push({
            path: entryPath,
            code: 'INVALID_TYPE',
            message: 'Each variable entry must be an object.',
          });
          continue;
        }
        rejectUnknownKeys(entry, GLOBAL_VARIABLE_ENTRY_KEYS, entryPath, issues);
        if (!isNonEmptyString(entry.name)) {
          issues.push({
            path: `${entryPath}.name`,
            code: 'REQUIRED_FIELD',
            message: 'Variable entry name must be a non-empty string.',
          });
        }
        if (!isNonEmptyString(entry.expression)) {
          issues.push({
            path: `${entryPath}.expression`,
            code: 'REQUIRED_FIELD',
            message: 'Variable entry expression must be a non-empty string.',
          });
        }
        if (
          entry.unit !== undefined &&
          (typeof entry.unit !== 'string' ||
            !(GLOBAL_VARIABLE_UNITS as readonly string[]).includes(entry.unit))
        ) {
          issues.push({
            path: `${entryPath}.unit`,
            code: 'INVALID_ENUM',
            message: 'Variable entry unit must be "mm" or "deg".',
          });
        }
        if (entry.description !== undefined && typeof entry.description !== 'string') {
          issues.push({
            path: `${entryPath}.description`,
            code: 'INVALID_TYPE',
            message: 'Variable entry description must be a string.',
          });
        }
        if (isNonEmptyString(entry.name) && isNonEmptyString(entry.expression)) {
          const parsedEntry: HeadlessGlobalVariableEntryInput = {
            name: entry.name,
            expression: entry.expression,
          };
          if (entry.unit === 'mm' || entry.unit === 'deg') parsedEntry.unit = entry.unit;
          if (typeof entry.description === 'string') parsedEntry.description = entry.description;
          variables.push(parsedEntry);
        }
      }
    }
  }

  if (action === 'SET') {
    if (!isNonEmptyString(value.name)) {
      issues.push({
        path: `${path}.name`,
        code: 'REQUIRED_FIELD',
        message: 'GLOBAL_VARIABLE SET requires a non-empty name.',
      });
    }
    if (!isNonEmptyString(value.expression)) {
      issues.push({
        path: `${path}.expression`,
        code: 'REQUIRED_FIELD',
        message: 'GLOBAL_VARIABLE SET requires a non-empty expression.',
      });
    }
  } else if (action === 'BATCH_SET') {
    if (!variables || variables.length === 0) {
      issues.push({
        path: `${path}.variables`,
        code: 'REQUIRED_FIELD',
        message: 'GLOBAL_VARIABLE BATCH_SET requires a non-empty variables array.',
      });
    }
  } else if (action === 'DELETE') {
    if (!isNonEmptyString(value.name)) {
      issues.push({
        path: `${path}.name`,
        code: 'REQUIRED_FIELD',
        message: 'GLOBAL_VARIABLE DELETE requires a non-empty name.',
      });
    }
  } else if (action === 'EVALUATE') {
    if (!isNonEmptyString(value.expression)) {
      issues.push({
        path: `${path}.expression`,
        code: 'REQUIRED_FIELD',
        message: 'GLOBAL_VARIABLE EVALUATE requires a non-empty expression.',
      });
    }
  }

  if (issues.length > before) return undefined;
  const op: HeadlessGlobalVariableOperation = {
    type: 'GLOBAL_VARIABLE',
    action,
  };
  if (isNonEmptyString(value.name)) op.name = value.name;
  if (isNonEmptyString(value.expression)) op.expression = value.expression;
  if (value.unit === 'mm' || value.unit === 'deg') op.unit = value.unit;
  if (typeof value.description === 'string') op.description = value.description;
  if (variables !== undefined) op.variables = variables;
  return op;
}

function validateSketchEntityInputs(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSketchEntityInput[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    issues.push({
      path,
      code: 'NON_EMPTY_ARRAY_REQUIRED',
      message: 'entities must be a non-empty array of sketch entities.',
    });
    return undefined;
  }

  const before = issues.length;
  const result: HeadlessSketchEntityInput[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    const itemPath = `${path}[${i}]`;
    if (!isPlainObject(item)) {
      issues.push({ path: itemPath, code: 'INVALID_TYPE', message: 'Each sketch entity must be an object.' });
      continue;
    }
    if (item.id !== undefined && !isNonEmptyString(item.id)) {
      issues.push({ path: `${itemPath}.id`, code: 'INVALID_STRING', message: 'entity id must be a non-empty string.' });
    }
    if (item.isConstruction !== undefined && typeof item.isConstruction !== 'boolean') {
      issues.push({
        path: `${itemPath}.isConstruction`,
        code: 'INVALID_TYPE',
        message: 'isConstruction must be a boolean.',
      });
    }

    const common: { id?: string; isConstruction?: boolean } = {};
    if (isNonEmptyString(item.id)) common.id = item.id;
    if (typeof item.isConstruction === 'boolean') common.isConstruction = item.isConstruction;

    if (item.type === 'POINT') {
      rejectUnknownKeys(item, SKETCH_POINT_ENTITY_KEYS, itemPath, issues);
      const position = validatePoint2D(item.position, `${itemPath}.position`, issues);
      if (position) result.push({ type: 'POINT', ...common, position });
    } else if (item.type === 'LINE') {
      rejectUnknownKeys(item, SKETCH_LINE_ENTITY_KEYS, itemPath, issues);
      const start = validatePoint2D(item.start, `${itemPath}.start`, issues);
      const end = validatePoint2D(item.end, `${itemPath}.end`, issues);
      if (start && end) result.push({ type: 'LINE', ...common, start, end });
    } else if (item.type === 'CIRCLE') {
      rejectUnknownKeys(item, SKETCH_CIRCLE_ENTITY_KEYS, itemPath, issues);
      const center = validatePoint2D(item.center, `${itemPath}.center`, issues);
      if (!isFiniteNumber(item.radius) || item.radius <= 0) {
        issues.push({ path: `${itemPath}.radius`, code: 'INVALID_NUMBER', message: 'CIRCLE radius must be > 0.' });
      } else if (center) {
        result.push({ type: 'CIRCLE', ...common, center, radius: item.radius });
      }
    } else if (item.type === 'ARC') {
      rejectUnknownKeys(item, SKETCH_ARC_ENTITY_KEYS, itemPath, issues);
      const center = validatePoint2D(item.center, `${itemPath}.center`, issues);
      let arcOk = true;
      if (!isFiniteNumber(item.radius) || item.radius <= 0) {
        issues.push({ path: `${itemPath}.radius`, code: 'INVALID_NUMBER', message: 'ARC radius must be > 0.' });
        arcOk = false;
      }
      if (!isFiniteNumber(item.startAngle)) {
        issues.push({ path: `${itemPath}.startAngle`, code: 'INVALID_NUMBER', message: 'ARC startAngle must be finite.' });
        arcOk = false;
      }
      if (!isFiniteNumber(item.endAngle)) {
        issues.push({ path: `${itemPath}.endAngle`, code: 'INVALID_NUMBER', message: 'ARC endAngle must be finite.' });
        arcOk = false;
      }
      if (arcOk && center) {
        result.push({
          type: 'ARC',
          ...common,
          center,
          radius: item.radius as number,
          startAngle: item.startAngle as number,
          endAngle: item.endAngle as number,
        });
      }
    } else if (item.type === 'SLOT') {
      rejectUnknownKeys(item, SKETCH_SLOT_ENTITY_KEYS, itemPath, issues);
      const center1 = validatePoint2D(item.center1, `${itemPath}.center1`, issues);
      const center2 = validatePoint2D(item.center2, `${itemPath}.center2`, issues);
      let slotOk = true;
      if (!isFiniteNumber(item.radius) || item.radius <= 0) {
        issues.push({ path: `${itemPath}.radius`, code: 'INVALID_NUMBER', message: 'SLOT radius must be > 0.' });
        slotOk = false;
      }
      if (center1 && center2 && Math.hypot(center2.x - center1.x, center2.y - center1.y) <= MIN_SLOT_LENGTH_EPS) {
        issues.push({ path: itemPath, code: 'DEGENERATE_GEOMETRY', message: 'SLOT center1 and center2 must be distinct.' });
        slotOk = false;
      }
      if (slotOk && center1 && center2) {
        result.push({ type: 'SLOT', ...common, center1, center2, radius: item.radius as number });
      }
    } else {
      issues.push({
        path: `${itemPath}.type`,
        code: 'INVALID_ENUM',
        message: 'entity.type must be one of: POINT, LINE, CIRCLE, ARC, SLOT.',
      });
    }
  }

  return issues.length === before ? result : undefined;
}

function validateConstraintTargets(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): ConstraintTarget[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    issues.push({
      path,
      code: 'NON_EMPTY_ARRAY_REQUIRED',
      message: 'targets must be a non-empty array of { entityId, subIndex? }.',
    });
    return undefined;
  }
  const before = issues.length;
  const targets: ConstraintTarget[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const t = value[i];
    const tPath = `${path}[${i}]`;
    if (!isPlainObject(t)) {
      issues.push({ path: tPath, code: 'INVALID_TYPE', message: 'Each constraint target must be an object.' });
      continue;
    }
    rejectUnknownKeys(t, SKETCH_CONSTRAINT_TARGET_KEYS, tPath, issues);
    if (!isNonEmptyString(t.entityId)) {
      issues.push({ path: `${tPath}.entityId`, code: 'REQUIRED_FIELD', message: 'target.entityId must be a non-empty string.' });
    }
    if (
      t.subIndex !== undefined &&
      (typeof t.subIndex !== 'number' || !Number.isInteger(t.subIndex) || t.subIndex < -1 || t.subIndex > 2)
    ) {
      issues.push({
        path: `${tPath}.subIndex`,
        code: 'INVALID_NUMBER',
        message: 'target.subIndex must be an integer in [-1, 2].',
      });
    }
    if (isNonEmptyString(t.entityId)) {
      const target: ConstraintTarget = { entityId: t.entityId };
      if (typeof t.subIndex === 'number') target.subIndex = t.subIndex;
      targets.push(target);
    }
  }
  return issues.length === before ? targets : undefined;
}

function validateSketchConstraintInputs(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSketchConstraintInput[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    issues.push({
      path,
      code: 'NON_EMPTY_ARRAY_REQUIRED',
      message: 'constraints must be a non-empty array.',
    });
    return undefined;
  }
  const before = issues.length;
  const result: HeadlessSketchConstraintInput[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    const itemPath = `${path}[${i}]`;
    if (!isPlainObject(item)) {
      issues.push({ path: itemPath, code: 'INVALID_TYPE', message: 'Each constraint must be an object.' });
      continue;
    }
    rejectUnknownKeys(item, SKETCH_CONSTRAINT_INPUT_KEYS, itemPath, issues);
    if (item.id !== undefined && !isNonEmptyString(item.id)) {
      issues.push({ path: `${itemPath}.id`, code: 'INVALID_STRING', message: 'constraint id must be a non-empty string.' });
    }
    if (item.name !== undefined && !isNonEmptyString(item.name)) {
      issues.push({ path: `${itemPath}.name`, code: 'INVALID_STRING', message: 'constraint name must be a non-empty string.' });
    }
    if (!isOneOf(item.type, SKETCH_CONSTRAINT_TYPES)) {
      issues.push({
        path: `${itemPath}.type`,
        code: 'INVALID_ENUM',
        message: `constraint type must be one of: ${SKETCH_CONSTRAINT_TYPES.join(', ')}.`,
      });
    }
    const targets = validateConstraintTargets(item.targets, `${itemPath}.targets`, issues);
    if (item.value !== undefined && !isFiniteNumber(item.value)) {
      issues.push({ path: `${itemPath}.value`, code: 'INVALID_NUMBER', message: 'constraint value must be a finite number.' });
    }
    if (item.expression !== undefined && !isNonEmptyString(item.expression)) {
      issues.push({ path: `${itemPath}.expression`, code: 'INVALID_STRING', message: 'constraint expression must be a non-empty string.' });
    }
    if (item.valueX !== undefined && !isFiniteNumber(item.valueX)) {
      issues.push({ path: `${itemPath}.valueX`, code: 'INVALID_NUMBER', message: 'valueX must be a finite number.' });
    }
    if (item.valueY !== undefined && !isFiniteNumber(item.valueY)) {
      issues.push({ path: `${itemPath}.valueY`, code: 'INVALID_NUMBER', message: 'valueY must be a finite number.' });
    }
    if (item.isDriving !== undefined && typeof item.isDriving !== 'boolean') {
      issues.push({ path: `${itemPath}.isDriving`, code: 'INVALID_TYPE', message: 'isDriving must be a boolean.' });
    }
    if (item.isActive !== undefined && typeof item.isActive !== 'boolean') {
      issues.push({ path: `${itemPath}.isActive`, code: 'INVALID_TYPE', message: 'isActive must be a boolean.' });
    }
    if (item.isDiameter !== undefined && typeof item.isDiameter !== 'boolean') {
      issues.push({ path: `${itemPath}.isDiameter`, code: 'INVALID_TYPE', message: 'isDiameter must be a boolean.' });
    }
    if (item.circleDistanceMode !== undefined && !isOneOf(item.circleDistanceMode, CIRCLE_DISTANCE_MODES)) {
      issues.push({
        path: `${itemPath}.circleDistanceMode`,
        code: 'INVALID_ENUM',
        message: 'circleDistanceMode must be CENTER, MIN, or MAX.',
      });
    }
    if (item.direction !== undefined && item.direction !== 1 && item.direction !== -1) {
      issues.push({ path: `${itemPath}.direction`, code: 'INVALID_ENUM', message: 'direction must be 1 or -1.' });
    }
    if (isOneOf(item.type, SKETCH_CONSTRAINT_TYPES) && targets) {
      const c: HeadlessSketchConstraintInput = {
        type: item.type,
        targets,
      };
      if (isNonEmptyString(item.id)) c.id = item.id;
      if (isNonEmptyString(item.name)) c.name = item.name;
      if (isFiniteNumber(item.value)) c.value = item.value;
      if (isNonEmptyString(item.expression)) c.expression = item.expression;
      if (isFiniteNumber(item.valueX)) c.valueX = item.valueX;
      if (isFiniteNumber(item.valueY)) c.valueY = item.valueY;
      if (typeof item.isDriving === 'boolean') c.isDriving = item.isDriving;
      if (typeof item.isActive === 'boolean') c.isActive = item.isActive;
      if (typeof item.isDiameter === 'boolean') c.isDiameter = item.isDiameter;
      if (isOneOf(item.circleDistanceMode, CIRCLE_DISTANCE_MODES)) c.circleDistanceMode = item.circleDistanceMode;
      if (item.direction === 1 || item.direction === -1) c.direction = item.direction;
      result.push(c);
    }
  }
  return issues.length === before ? result : undefined;
}

function validateSketchConstraintUpdates(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSketchConstraintUpdateInput[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    issues.push({
      path,
      code: 'NON_EMPTY_ARRAY_REQUIRED',
      message: 'updates must be a non-empty array of constraint update entries.',
    });
    return undefined;
  }
  const before = issues.length;
  const result: HeadlessSketchConstraintUpdateInput[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    const itemPath = `${path}[${i}]`;
    if (!isPlainObject(item)) {
      issues.push({ path: itemPath, code: 'INVALID_TYPE', message: 'Each update entry must be an object.' });
      continue;
    }
    rejectUnknownKeys(item, SKETCH_CONSTRAINT_UPDATE_KEYS, itemPath, issues);
    if (!isNonEmptyString(item.id)) {
      issues.push({ path: `${itemPath}.id`, code: 'REQUIRED_FIELD', message: 'update.id must be a non-empty string.' });
    }
    if (item.name !== undefined && !isNonEmptyString(item.name)) {
      issues.push({ path: `${itemPath}.name`, code: 'INVALID_STRING', message: 'update.name must be a non-empty string.' });
    }
    if (item.value !== undefined && !isFiniteNumber(item.value)) {
      issues.push({ path: `${itemPath}.value`, code: 'INVALID_NUMBER', message: 'update.value must be a finite number.' });
    }
    if (item.expression !== undefined && item.expression !== null && !isNonEmptyString(item.expression)) {
      issues.push({
        path: `${itemPath}.expression`,
        code: 'INVALID_STRING',
        message: 'update.expression must be a non-empty string or null.',
      });
    }
    if (item.valueX !== undefined && !isFiniteNumber(item.valueX)) {
      issues.push({ path: `${itemPath}.valueX`, code: 'INVALID_NUMBER', message: 'valueX must be a finite number.' });
    }
    if (item.valueY !== undefined && !isFiniteNumber(item.valueY)) {
      issues.push({ path: `${itemPath}.valueY`, code: 'INVALID_NUMBER', message: 'valueY must be a finite number.' });
    }
    if (item.isDriving !== undefined && typeof item.isDriving !== 'boolean') {
      issues.push({ path: `${itemPath}.isDriving`, code: 'INVALID_TYPE', message: 'isDriving must be a boolean.' });
    }
    if (item.isActive !== undefined && typeof item.isActive !== 'boolean') {
      issues.push({ path: `${itemPath}.isActive`, code: 'INVALID_TYPE', message: 'isActive must be a boolean.' });
    }
    let targets: ConstraintTarget[] | undefined;
    if (item.targets !== undefined) {
      targets = validateConstraintTargets(item.targets, `${itemPath}.targets`, issues);
    }
    if (item.circleDistanceMode !== undefined && !isOneOf(item.circleDistanceMode, CIRCLE_DISTANCE_MODES)) {
      issues.push({
        path: `${itemPath}.circleDistanceMode`,
        code: 'INVALID_ENUM',
        message: 'circleDistanceMode must be CENTER, MIN, or MAX.',
      });
    }
    if (item.direction !== undefined && item.direction !== 1 && item.direction !== -1) {
      issues.push({ path: `${itemPath}.direction`, code: 'INVALID_ENUM', message: 'direction must be 1 or -1.' });
    }
    if (isNonEmptyString(item.id)) {
      const upd: HeadlessSketchConstraintUpdateInput = { id: item.id };
      if (isNonEmptyString(item.name)) upd.name = item.name;
      if (isFiniteNumber(item.value)) upd.value = item.value;
      if (item.expression === null || isNonEmptyString(item.expression)) upd.expression = item.expression;
      if (isFiniteNumber(item.valueX)) upd.valueX = item.valueX;
      if (isFiniteNumber(item.valueY)) upd.valueY = item.valueY;
      if (typeof item.isDriving === 'boolean') upd.isDriving = item.isDriving;
      if (typeof item.isActive === 'boolean') upd.isActive = item.isActive;
      if (targets) upd.targets = targets;
      if (isOneOf(item.circleDistanceMode, CIRCLE_DISTANCE_MODES)) upd.circleDistanceMode = item.circleDistanceMode;
      if (item.direction === 1 || item.direction === -1) upd.direction = item.direction;
      result.push(upd);
    }
  }
  return issues.length === before ? result : undefined;
}

function validateNonEmptyStringArray(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    issues.push({ path, code: 'NON_EMPTY_ARRAY_REQUIRED', message: `${path} must be a non-empty array of strings.` });
    return undefined;
  }
  const before = issues.length;
  const out: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    if (!isNonEmptyString(value[i])) {
      issues.push({ path: `${path}[${i}]`, code: 'INVALID_STRING', message: 'Each item must be a non-empty string.' });
    } else {
      out.push(value[i] as string);
    }
  }
  return issues.length === before ? out : undefined;
}

function validateSketchOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSketchOperation | undefined {
  rejectUnknownKeys(value, SKETCH_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  if (!isOneOf(value.action, SKETCH_ACTIONS)) {
    issues.push({
      path: `${path}.action`,
      code: 'INVALID_ENUM',
      message: `action must be one of: ${SKETCH_ACTIONS.join(', ')}.`,
    });
    return undefined;
  }
  const action = value.action;

  if (value.featureId !== undefined && !isNonEmptyString(value.featureId)) {
    issues.push({ path: `${path}.featureId`, code: 'INVALID_STRING', message: 'featureId must be a non-empty string.' });
  }
  let sketchId: HeadlessFeatureTargetRef | undefined;
  if (value.sketchId !== undefined) {
    sketchId = validateFeatureTargetRef(value.sketchId, `${path}.sketchId`, issues);
  }
  if (value.name !== undefined && !isNonEmptyString(value.name)) {
    issues.push({ path: `${path}.name`, code: 'INVALID_STRING', message: 'name must be a non-empty string.' });
  }
  let plane: HeadlessSketchPlaneSpec | undefined;
  if (value.plane !== undefined) {
    plane = validateSketchPlaneSpec(value.plane, `${path}.plane`, issues);
  }
  if (value.planeOffset !== undefined && !isFiniteNumber(value.planeOffset)) {
    issues.push({ path: `${path}.planeOffset`, code: 'INVALID_NUMBER', message: 'planeOffset must be a finite number.' });
  }
  if (value.planeReversed !== undefined && typeof value.planeReversed !== 'boolean') {
    issues.push({ path: `${path}.planeReversed`, code: 'INVALID_TYPE', message: 'planeReversed must be a boolean.' });
  }
  let profile: HeadlessSketchProfile | undefined;
  if (value.profile !== undefined) {
    profile = validateSketchProfile(value.profile, `${path}.profile`, issues);
    if (profile?.kind === 'SKETCH_REF') {
      issues.push({
        path: `${path}.profile.kind`,
        code: 'INVALID_ENUM',
        message: 'SKETCH operation profile cannot use kind "SKETCH_REF".',
      });
    }
  }
  let entities: HeadlessSketchEntityInput[] | undefined;
  if (value.entities !== undefined) {
    entities = validateSketchEntityInputs(value.entities, `${path}.entities`, issues);
  }
  let entityIds: string[] | undefined;
  if (value.entityIds !== undefined) {
    entityIds = validateNonEmptyStringArray(value.entityIds, `${path}.entityIds`, issues);
  }
  let removeEntityIds: string[] | undefined;
  if (value.removeEntityIds !== undefined) {
    removeEntityIds = validateNonEmptyStringArray(value.removeEntityIds, `${path}.removeEntityIds`, issues);
  }
  let constraints: HeadlessSketchConstraintInput[] | undefined;
  if (value.constraints !== undefined) {
    constraints = validateSketchConstraintInputs(value.constraints, `${path}.constraints`, issues);
  }
  let updates: HeadlessSketchConstraintUpdateInput[] | undefined;
  if (value.updates !== undefined) {
    updates = validateSketchConstraintUpdates(value.updates, `${path}.updates`, issues);
  }
  let constraintIds: string[] | undefined;
  if (value.constraintIds !== undefined) {
    constraintIds = validateNonEmptyStringArray(value.constraintIds, `${path}.constraintIds`, issues);
  }
  let removeConstraintIds: string[] | undefined;
  if (value.removeConstraintIds !== undefined) {
    removeConstraintIds = validateNonEmptyStringArray(
      value.removeConstraintIds,
      `${path}.removeConstraintIds`,
      issues
    );
  }
  if (value.solve !== undefined && typeof value.solve !== 'boolean') {
    issues.push({ path: `${path}.solve`, code: 'INVALID_TYPE', message: 'solve must be a boolean.' });
  }
  if (value.allowOverConstrained !== undefined && typeof value.allowOverConstrained !== 'boolean') {
    issues.push({
      path: `${path}.allowOverConstrained`,
      code: 'INVALID_TYPE',
      message: 'allowOverConstrained must be a boolean.',
    });
  }

  // Action-specific required fields
  if (action === 'CREATE') {
    if (!plane) {
      issues.push({ path: `${path}.plane`, code: 'REQUIRED_FIELD', message: 'SKETCH CREATE requires plane.' });
    }
  } else {
    if (!sketchId) {
      issues.push({
        path: `${path}.sketchId`,
        code: 'REQUIRED_FIELD',
        message: `SKETCH ${action} requires sketchId.`,
      });
    }
    if (action === 'ADD_ENTITIES' && !entities) {
      issues.push({
        path: `${path}.entities`,
        code: 'REQUIRED_FIELD',
        message: 'SKETCH ADD_ENTITIES requires non-empty entities array.',
      });
    } else if (action === 'REMOVE_ENTITIES' && !entityIds) {
      issues.push({
        path: `${path}.entityIds`,
        code: 'REQUIRED_FIELD',
        message: 'SKETCH REMOVE_ENTITIES requires non-empty entityIds array.',
      });
    } else if (action === 'ADD_CONSTRAINTS' && !constraints) {
      issues.push({
        path: `${path}.constraints`,
        code: 'REQUIRED_FIELD',
        message: 'SKETCH ADD_CONSTRAINTS requires non-empty constraints array.',
      });
    } else if (action === 'UPDATE_CONSTRAINTS' && !updates) {
      issues.push({
        path: `${path}.updates`,
        code: 'REQUIRED_FIELD',
        message: 'SKETCH UPDATE_CONSTRAINTS requires non-empty updates array.',
      });
    } else if (action === 'REMOVE_CONSTRAINTS' && !constraintIds) {
      issues.push({
        path: `${path}.constraintIds`,
        code: 'REQUIRED_FIELD',
        message: 'SKETCH REMOVE_CONSTRAINTS requires non-empty constraintIds array.',
      });
    } else if (
      action === 'EDIT' &&
      value.name === undefined &&
      value.planeOffset === undefined &&
      value.planeReversed === undefined &&
      !profile &&
      !entities &&
      !removeEntityIds &&
      !constraints &&
      !updates &&
      !removeConstraintIds
    ) {
      issues.push({
        path,
        code: 'REQUIRED_FIELD',
        message:
          'SKETCH EDIT requires at least one of: name, planeOffset, planeReversed, profile, entities, removeEntityIds, constraints, updates, removeConstraintIds.',
      });
    }
  }

  if (issues.length > before) return undefined;
  const op: HeadlessSketchOperation = {
    type: 'SKETCH',
    action,
  };
  if (isNonEmptyString(value.featureId)) op.featureId = value.featureId;
  if (sketchId !== undefined) op.sketchId = sketchId;
  if (isNonEmptyString(value.name)) op.name = value.name;
  if (plane !== undefined) op.plane = plane;
  if (isFiniteNumber(value.planeOffset)) op.planeOffset = value.planeOffset;
  if (typeof value.planeReversed === 'boolean') op.planeReversed = value.planeReversed;
  if (profile !== undefined) op.profile = profile;
  if (entities !== undefined) op.entities = entities;
  if (entityIds !== undefined) op.entityIds = entityIds;
  if (removeEntityIds !== undefined) op.removeEntityIds = removeEntityIds;
  if (constraints !== undefined) op.constraints = constraints;
  if (updates !== undefined) op.updates = updates;
  if (constraintIds !== undefined) op.constraintIds = constraintIds;
  if (removeConstraintIds !== undefined) op.removeConstraintIds = removeConstraintIds;
  if (typeof value.solve === 'boolean') op.solve = value.solve;
  if (typeof value.allowOverConstrained === 'boolean') op.allowOverConstrained = value.allowOverConstrained;
  return op;
}

function validateOptionalPositiveNum(
  val: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): number | undefined {
  if (val === undefined) return undefined;
  if (!isFiniteNumber(val) || val <= 0) {
    issues.push({
      path,
      code: 'INVALID_NUMBER',
      message: `${path} must be a finite number > 0.`,
    });
    return undefined;
  }
  return val;
}

function validateOptionalBoolField(
  val: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): boolean | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== 'boolean') {
    issues.push({
      path,
      code: 'INVALID_TYPE',
      message: `${path} must be a boolean.`,
    });
    return undefined;
  }
  return val;
}

function validateOptionalStringField(
  val: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): string | undefined {
  if (val === undefined) return undefined;
  if (!isNonEmptyString(val)) {
    issues.push({
      path,
      code: 'INVALID_STRING',
      message: `${path} must be a non-empty string.`,
    });
    return undefined;
  }
  return val.trim();
}

function validateTypedSelectors(
  raw: unknown,
  expectedSubType: 'FACE' | 'EDGE',
  path: string,
  issues: HeadlessValidationIssue[],
  required: boolean
): SemanticTopoSelector[] | undefined {
  if (raw === undefined) {
    if (required) {
      issues.push({
        path,
        code: 'INVALID_ARRAY',
        message: `${path} must be a non-empty array of ${expectedSubType} selectors.`,
      });
    }
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    issues.push({
      path,
      code: 'INVALID_ARRAY',
      message: `${path} must be a non-empty array of ${expectedSubType} selectors.`,
    });
    return undefined;
  }
  const out: SemanticTopoSelector[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const sel = validateSelector(raw[i], `${path}[${i}]`, issues);
    if (sel) {
      if (sel.subType !== expectedSubType) {
        issues.push({
          path: `${path}[${i}].subType`,
          code: 'INVALID_SUBTYPE',
          message: `${path}[${i}] must have subType "${expectedSubType}".`,
        });
      } else {
        out.push(sel);
      }
    }
  }
  return out;
}

function validateSurfaceExtrudeOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSurfaceExtrudeOperation | undefined {
  rejectUnknownKeys(value, SURFACE_EXTRUDE_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const featureId = validateOptionalStringField(value.featureId, `${path}.featureId`, issues);
  const sketchId = validateOptionalStringField(value.sketchId, `${path}.sketchId`, issues);
  const name = validateOptionalStringField(value.name, `${path}.name`, issues);
  const plane =
    value.plane !== undefined
      ? validateSketchPlaneSpec(value.plane, `${path}.plane`, issues)
      : undefined;
  const profile = validateSketchProfile(value.profile, `${path}.profile`, issues);

  if (!isFiniteNumber(value.depth) || value.depth <= 0) {
    issues.push({
      path: `${path}.depth`,
      code: 'INVALID_NUMBER',
      message: 'SURFACE_EXTRUDE depth must be a finite number > 0.',
    });
  }
  const depth2 = validateOptionalPositiveNum(value.depth2, `${path}.depth2`, issues);
  const isSymmetric = validateOptionalBoolField(value.isSymmetric, `${path}.isSymmetric`, issues);
  const isReversed = validateOptionalBoolField(value.isReversed, `${path}.isReversed`, issues);
  if (
    value.draftAngle !== undefined &&
    (!isFiniteNumber(value.draftAngle) || Math.abs(value.draftAngle) >= 85)
  ) {
    issues.push({
      path: `${path}.draftAngle`,
      code: 'INVALID_NUMBER',
      message: 'SURFACE_EXTRUDE draftAngle must be a finite number in (-85, 85).',
    });
  }

  if (issues.length > before || !profile) return undefined;
  const op: HeadlessSurfaceExtrudeOperation = {
    type: 'SURFACE_EXTRUDE',
    profile,
    depth: value.depth as number,
  };
  if (featureId !== undefined) op.featureId = featureId;
  if (sketchId !== undefined) op.sketchId = sketchId;
  if (name !== undefined) op.name = name;
  if (plane !== undefined) op.plane = plane;
  if (depth2 !== undefined) op.depth2 = depth2;
  if (isSymmetric !== undefined) op.isSymmetric = isSymmetric;
  if (isReversed !== undefined) op.isReversed = isReversed;
  if (value.draftAngle !== undefined) op.draftAngle = value.draftAngle as number;
  return op;
}

function validateSurfaceRevolveOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSurfaceRevolveOperation | undefined {
  rejectUnknownKeys(value, SURFACE_REVOLVE_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const featureId = validateOptionalStringField(value.featureId, `${path}.featureId`, issues);
  const sketchId = validateOptionalStringField(value.sketchId, `${path}.sketchId`, issues);
  const name = validateOptionalStringField(value.name, `${path}.name`, issues);
  const plane =
    value.plane !== undefined
      ? validateSketchPlaneSpec(value.plane, `${path}.plane`, issues)
      : undefined;
  const profile = validateSketchProfile(value.profile, `${path}.profile`, issues);
  const axis = validateRevolveAxisSpec(value.axis, `${path}.axis`, issues);
  if (
    value.angle !== undefined &&
    (!isFiniteNumber(value.angle) || value.angle <= 0 || value.angle > 360)
  ) {
    issues.push({
      path: `${path}.angle`,
      code: 'INVALID_NUMBER',
      message: 'SURFACE_REVOLVE angle must be a finite number in (0, 360].',
    });
  }
  const isReversed = validateOptionalBoolField(value.isReversed, `${path}.isReversed`, issues);

  if (issues.length > before || !profile || !axis) return undefined;
  const op: HeadlessSurfaceRevolveOperation = {
    type: 'SURFACE_REVOLVE',
    profile,
    axis,
  };
  if (featureId !== undefined) op.featureId = featureId;
  if (sketchId !== undefined) op.sketchId = sketchId;
  if (name !== undefined) op.name = name;
  if (plane !== undefined) op.plane = plane;
  if (value.angle !== undefined) op.angle = value.angle as number;
  if (isReversed !== undefined) op.isReversed = isReversed;
  return op;
}

function validateSurfaceSweepOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSurfaceSweepOperation | undefined {
  rejectUnknownKeys(value, SURFACE_SWEEP_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const featureId = validateOptionalStringField(value.featureId, `${path}.featureId`, issues);
  const profileSketchId = validateOptionalStringField(
    value.profileSketchId,
    `${path}.profileSketchId`,
    issues
  );
  const name = validateOptionalStringField(value.name, `${path}.name`, issues);
  const profilePlane = validateSketchPlaneSpec(value.profilePlane, `${path}.profilePlane`, issues);
  const profile = validateSketchProfile(value.profile, `${path}.profile`, issues);
  const sweepPath = validateSweepPathSpec(value.path, `${path}.path`, issues);

  let orientationMode: HeadlessSweepOrientationMode | undefined;
  if (value.orientationMode !== undefined) {
    if (!isOneOf(value.orientationMode, SWEEP_ORIENTATION_MODES)) {
      issues.push({
        path: `${path}.orientationMode`,
        code: 'INVALID_ENUM',
        message: `orientationMode must be one of: ${SWEEP_ORIENTATION_MODES.join(', ')}.`,
      });
    } else {
      orientationMode = value.orientationMode;
    }
  }
  const binormalVector =
    value.binormalVector !== undefined
      ? validateVector3(value.binormalVector, `${path}.binormalVector`, issues, true)
      : undefined;
  if (orientationMode === 'BINORMAL' && value.binormalVector === undefined) {
    issues.push({
      path: `${path}.binormalVector`,
      code: 'MISSING_REQUIRED',
      message: 'SURFACE_SWEEP with orientationMode "BINORMAL" requires binormalVector.',
    });
  }
  let transitionMode: HeadlessSweepTransitionMode | undefined;
  if (value.transitionMode !== undefined) {
    if (!isOneOf(value.transitionMode, SWEEP_TRANSITION_MODES)) {
      issues.push({
        path: `${path}.transitionMode`,
        code: 'INVALID_ENUM',
        message: `transitionMode must be one of: ${SWEEP_TRANSITION_MODES.join(', ')}.`,
      });
    } else {
      transitionMode = value.transitionMode;
    }
  }
  if (value.twistAngleDeg !== undefined && !isFiniteNumber(value.twistAngleDeg)) {
    issues.push({
      path: `${path}.twistAngleDeg`,
      code: 'INVALID_NUMBER',
      message: 'SURFACE_SWEEP twistAngleDeg must be a finite number.',
    });
  }
  const autoAlignProfile = validateOptionalBoolField(
    value.autoAlignProfile,
    `${path}.autoAlignProfile`,
    issues
  );
  const flipNormal = validateOptionalBoolField(value.flipNormal, `${path}.flipNormal`, issues);

  if (issues.length > before || !profilePlane || !profile || !sweepPath) return undefined;
  const op: HeadlessSurfaceSweepOperation = {
    type: 'SURFACE_SWEEP',
    profilePlane,
    profile,
    path: sweepPath,
  };
  if (featureId !== undefined) op.featureId = featureId;
  if (profileSketchId !== undefined) op.profileSketchId = profileSketchId;
  if (name !== undefined) op.name = name;
  if (orientationMode !== undefined) op.orientationMode = orientationMode;
  if (binormalVector !== undefined) op.binormalVector = binormalVector;
  if (transitionMode !== undefined) op.transitionMode = transitionMode;
  if (value.twistAngleDeg !== undefined) op.twistAngleDeg = value.twistAngleDeg as number;
  if (autoAlignProfile !== undefined) op.autoAlignProfile = autoAlignProfile;
  if (flipNormal !== undefined) op.flipNormal = flipNormal;
  return op;
}

function validateSurfaceLoftOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSurfaceLoftOperation | undefined {
  rejectUnknownKeys(value, SURFACE_LOFT_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const featureId = validateOptionalStringField(value.featureId, `${path}.featureId`, issues);
  const name = validateOptionalStringField(value.name, `${path}.name`, issues);
  const isRuled = validateOptionalBoolField(value.isRuled, `${path}.isRuled`, issues);
  const isClosed = validateOptionalBoolField(value.isClosed, `${path}.isClosed`, issues);
  const seamlessClosed = validateOptionalBoolField(
    value.seamlessClosed,
    `${path}.seamlessClosed`,
    issues
  );
  const useSmoothing = validateOptionalBoolField(
    value.useSmoothing,
    `${path}.useSmoothing`,
    issues
  );
  const tolerance = validateOptionalPositiveNum(value.tolerance, `${path}.tolerance`, issues);

  if (
    value.stationDensity !== undefined &&
    (!isFiniteNumber(value.stationDensity) ||
      !Number.isInteger(value.stationDensity) ||
      value.stationDensity < 2)
  ) {
    issues.push({
      path: `${path}.stationDensity`,
      code: 'INVALID_NUMBER',
      message: 'SURFACE_LOFT stationDensity must be an integer >= 2.',
    });
  }

  const sections: HeadlessSurfaceLoftOperation['sections'] = [];
  const minSections = isClosed === true ? 3 : 2;
  if (!Array.isArray(value.sections) || value.sections.length < minSections) {
    issues.push({
      path: `${path}.sections`,
      code: 'INVALID_ARRAY',
      message: `SURFACE_LOFT requires at least ${minSections} sections.`,
    });
  } else {
    for (let i = 0; i < value.sections.length; i += 1) {
      const sPath = `${path}.sections[${i}]`;
      const rawSec = value.sections[i];
      if (!isPlainObject(rawSec)) {
        issues.push({
          path: sPath,
          code: 'INVALID_TYPE',
          message: `${sPath} must be an object.`,
        });
        continue;
      }
      rejectUnknownKeys(rawSec, LOFT_SECTION_ALLOWED_KEYS, sPath, issues);
      const sketchId = validateOptionalStringField(rawSec.sketchId, `${sPath}.sketchId`, issues);
      const plane = validateSketchPlaneSpec(rawSec.plane, `${sPath}.plane`, issues);
      const profile = validateSketchProfile(rawSec.profile, `${sPath}.profile`, issues);
      const transform =
        rawSec.transform !== undefined
          ? validateLoftSectionTransform(rawSec.transform, `${sPath}.transform`, issues)
          : undefined;
      if (plane && profile) {
        const entry: HeadlessSurfaceLoftOperation['sections'][number] = { plane, profile };
        if (sketchId !== undefined) entry.sketchId = sketchId;
        if (transform !== undefined) entry.transform = transform;
        sections.push(entry);
      }
    }
  }

  if (issues.length > before) return undefined;
  const op: HeadlessSurfaceLoftOperation = {
    type: 'SURFACE_LOFT',
    sections,
  };
  if (featureId !== undefined) op.featureId = featureId;
  if (name !== undefined) op.name = name;
  if (isRuled !== undefined) op.isRuled = isRuled;
  if (isClosed !== undefined) op.isClosed = isClosed;
  if (seamlessClosed !== undefined) op.seamlessClosed = seamlessClosed;
  if (useSmoothing !== undefined) op.useSmoothing = useSmoothing;
  if (value.stationDensity !== undefined) op.stationDensity = value.stationDensity as number;
  if (tolerance !== undefined) op.tolerance = tolerance;
  return op;
}

function validateSurfaceEdgeRef(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSurfaceEdgeRef | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: `${path} must be an object.` });
    return undefined;
  }
  if (value.kind === 'EDGE') {
    rejectUnknownKeys(value, SURFACE_EDGE_REF_TOPO_KEYS, path, issues);
    const before = issues.length;
    const selector = validateSelector(value.selector, `${path}.selector`, issues);
    if (selector && selector.subType !== 'EDGE') {
      issues.push({
        path: `${path}.selector.subType`,
        code: 'INVALID_SUBTYPE',
        message: `${path}.selector must have subType "EDGE".`,
      });
    }
    const featureId =
      value.featureId !== undefined
        ? validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues)
        : undefined;
    if (issues.length > before || !selector) return undefined;
    return featureId !== undefined
      ? { kind: 'EDGE', selector, featureId }
      : { kind: 'EDGE', selector };
  }
  if (value.kind === 'SKETCH_ENTITY') {
    rejectUnknownKeys(value, SURFACE_EDGE_REF_SKETCH_KEYS, path, issues);
    const before = issues.length;
    const sketchId = validateFeatureTargetRef(value.sketchId, `${path}.sketchId`, issues);
    const entityId = validateOptionalStringField(value.entityId, `${path}.entityId`, issues);
    if (!entityId) {
      issues.push({
        path: `${path}.entityId`,
        code: 'MISSING_REQUIRED',
        message: `${path}.entityId must be a non-empty string.`,
      });
    }
    if (issues.length > before || !sketchId || !entityId) return undefined;
    return { kind: 'SKETCH_ENTITY', sketchId, entityId };
  }
  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: `${path}.kind must be "EDGE" or "SKETCH_ENTITY".`,
  });
  return undefined;
}

function validateSurfaceFillOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSurfaceFillOperation | undefined {
  rejectUnknownKeys(value, SURFACE_FILL_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const featureId = validateOptionalStringField(value.featureId, `${path}.featureId`, issues);
  const name = validateOptionalStringField(value.name, `${path}.name`, issues);

  const boundaries: HeadlessSurfaceFillBoundaryInput[] = [];
  if (!Array.isArray(value.boundaries) || value.boundaries.length < 2) {
    issues.push({
      path: `${path}.boundaries`,
      code: 'INVALID_ARRAY',
      message: 'SURFACE_FILL requires at least 2 boundary entries.',
    });
  } else {
    for (let i = 0; i < value.boundaries.length; i += 1) {
      const bPath = `${path}.boundaries[${i}]`;
      const raw = value.boundaries[i];
      if (!isPlainObject(raw)) {
        issues.push({ path: bPath, code: 'INVALID_TYPE', message: `${bPath} must be an object.` });
        continue;
      }
      rejectUnknownKeys(raw, SURFACE_FILL_BOUNDARY_KEYS, bPath, issues);
      const edgeRef = validateSurfaceEdgeRef(raw.edgeRef, `${bPath}.edgeRef`, issues);
      let continuity: HeadlessSurfaceContinuity | undefined;
      if (raw.continuity !== undefined) {
        if (!isOneOf(raw.continuity, SURFACE_CONTINUITIES)) {
          issues.push({
            path: `${bPath}.continuity`,
            code: 'INVALID_ENUM',
            message: `continuity must be one of: ${SURFACE_CONTINUITIES.join(', ')}.`,
          });
        } else {
          continuity = raw.continuity;
        }
      }
      let supportFace: SemanticTopoSelector | undefined;
      if (raw.supportFace !== undefined) {
        const sf = validateSelector(raw.supportFace, `${bPath}.supportFace`, issues);
        if (sf && sf.subType !== 'FACE') {
          issues.push({
            path: `${bPath}.supportFace.subType`,
            code: 'INVALID_SUBTYPE',
            message: `${bPath}.supportFace must have subType "FACE".`,
          });
        } else if (sf) {
          supportFace = sf;
        }
      }
      if (edgeRef) {
        const entry: HeadlessSurfaceFillBoundaryInput = { edgeRef };
        if (continuity !== undefined) entry.continuity = continuity;
        if (supportFace !== undefined) entry.supportFace = supportFace;
        boundaries.push(entry);
      }
    }
  }

  let passingPoints: HeadlessSurfaceFillOperation['passingPoints'];
  if (value.passingPoints !== undefined) {
    if (!Array.isArray(value.passingPoints)) {
      issues.push({
        path: `${path}.passingPoints`,
        code: 'INVALID_ARRAY',
        message: 'SURFACE_FILL passingPoints must be an array of Vector3D.',
      });
    } else {
      passingPoints = [];
      for (let i = 0; i < value.passingPoints.length; i += 1) {
        const pt = validateVector3(value.passingPoints[i], `${path}.passingPoints[${i}]`, issues, false);
        if (pt) passingPoints.push(pt);
      }
    }
  }

  if (
    value.degree !== undefined &&
    (!isFiniteNumber(value.degree) || !Number.isInteger(value.degree) || value.degree < 2 || value.degree > 8)
  ) {
    issues.push({
      path: `${path}.degree`,
      code: 'INVALID_NUMBER',
      message: 'SURFACE_FILL degree must be an integer in [2, 8].',
    });
  }
  if (
    value.nbPtsOnCur !== undefined &&
    (!isFiniteNumber(value.nbPtsOnCur) || !Number.isInteger(value.nbPtsOnCur) || value.nbPtsOnCur < 2)
  ) {
    issues.push({
      path: `${path}.nbPtsOnCur`,
      code: 'INVALID_NUMBER',
      message: 'SURFACE_FILL nbPtsOnCur must be an integer >= 2.',
    });
  }
  if (
    value.nbIter !== undefined &&
    (!isFiniteNumber(value.nbIter) || !Number.isInteger(value.nbIter) || value.nbIter < 1)
  ) {
    issues.push({
      path: `${path}.nbIter`,
      code: 'INVALID_NUMBER',
      message: 'SURFACE_FILL nbIter must be an integer >= 1.',
    });
  }

  if (issues.length > before) return undefined;
  const op: HeadlessSurfaceFillOperation = {
    type: 'SURFACE_FILL',
    boundaries,
  };
  if (featureId !== undefined) op.featureId = featureId;
  if (name !== undefined) op.name = name;
  if (passingPoints !== undefined) op.passingPoints = passingPoints;
  if (value.degree !== undefined) op.degree = value.degree as number;
  if (value.nbPtsOnCur !== undefined) op.nbPtsOnCur = value.nbPtsOnCur as number;
  if (value.nbIter !== undefined) op.nbIter = value.nbIter as number;
  return op;
}

function validateSurfaceSewOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSurfaceSewOperation | undefined {
  rejectUnknownKeys(value, SURFACE_SEW_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const featureId = validateOptionalStringField(value.featureId, `${path}.featureId`, issues);
  const name = validateOptionalStringField(value.name, `${path}.name`, issues);
  const tolerance = validateOptionalPositiveNum(value.tolerance, `${path}.tolerance`, issues);
  const tryFormSolid = validateOptionalBoolField(value.tryFormSolid, `${path}.tryFormSolid`, issues);

  const surfaceFeatureIds: HeadlessFeatureTargetRef[] = [];
  if (!Array.isArray(value.surfaceFeatureIds) || value.surfaceFeatureIds.length === 0) {
    issues.push({
      path: `${path}.surfaceFeatureIds`,
      code: 'INVALID_ARRAY',
      message: 'SURFACE_SEW requires a non-empty surfaceFeatureIds array.',
    });
  } else {
    for (let i = 0; i < value.surfaceFeatureIds.length; i += 1) {
      const ref = validateFeatureTargetRef(
        value.surfaceFeatureIds[i],
        `${path}.surfaceFeatureIds[${i}]`,
        issues
      );
      if (ref !== undefined) surfaceFeatureIds.push(ref);
    }
  }

  if (issues.length > before) return undefined;
  const op: HeadlessSurfaceSewOperation = {
    type: 'SURFACE_SEW',
    surfaceFeatureIds,
  };
  if (featureId !== undefined) op.featureId = featureId;
  if (name !== undefined) op.name = name;
  if (tolerance !== undefined) op.tolerance = tolerance;
  if (tryFormSolid !== undefined) op.tryFormSolid = tryFormSolid;
  return op;
}

function validateSurfaceTrimTool(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSurfaceTrimToolSpec | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: `${path} must be an object.` });
    return undefined;
  }
  const before = issues.length;
  if (value.kind === 'SURFACE') {
    rejectUnknownKeys(value, SURFACE_TRIM_SURFACE_TOOL_KEYS, path, issues);
    const surfaceFeatureId = validateFeatureTargetRef(
      value.surfaceFeatureId,
      `${path}.surfaceFeatureId`,
      issues
    );
    if (issues.length > before || surfaceFeatureId === undefined) return undefined;
    return { kind: 'SURFACE', surfaceFeatureId };
  }
  if (value.kind === 'DEFAULT_PLANE') {
    rejectUnknownKeys(value, DATUM_PLANE_SPEC_KEYS, path, issues);
    if (!isOneOf(value.planeId, DEFAULT_PLANE_IDS)) {
      issues.push({
        path: `${path}.planeId`,
        code: 'INVALID_ENUM',
        message: `planeId must be one of: ${DEFAULT_PLANE_IDS.join(', ')}.`,
      });
    }
    if (value.offset !== undefined && !isFiniteNumber(value.offset)) {
      issues.push({
        path: `${path}.offset`,
        code: 'INVALID_NUMBER',
        message: 'offset must be a finite number.',
      });
    }
    const reversed = validateOptionalBoolField(value.reversed, `${path}.reversed`, issues);
    if (issues.length > before) return undefined;
    const out: HeadlessSurfaceTrimToolSpec = {
      kind: 'DEFAULT_PLANE',
      planeId: value.planeId as HeadlessDefaultPlaneId,
    };
    if (value.offset !== undefined) out.offset = value.offset as number;
    if (reversed !== undefined) out.reversed = reversed;
    return out;
  }
  if (value.kind === 'DATUM_PLANE') {
    rejectUnknownKeys(value, DATUM_PLANE_SPEC_KEYS, path, issues);
    const planeId = validateFeatureTargetRef(value.planeId, `${path}.planeId`, issues);
    if (value.offset !== undefined && !isFiniteNumber(value.offset)) {
      issues.push({
        path: `${path}.offset`,
        code: 'INVALID_NUMBER',
        message: 'offset must be a finite number.',
      });
    }
    const reversed = validateOptionalBoolField(value.reversed, `${path}.reversed`, issues);
    if (issues.length > before || planeId === undefined) return undefined;
    const out: HeadlessSurfaceTrimToolSpec = { kind: 'DATUM_PLANE', planeId };
    if (value.offset !== undefined) out.offset = value.offset as number;
    if (reversed !== undefined) out.reversed = reversed;
    return out;
  }
  if (value.kind === 'SKETCH') {
    rejectUnknownKeys(value, SPLIT_SKETCH_TOOL_KEYS, path, issues);
    const plane = validateSketchPlaneSpec(value.plane, `${path}.plane`, issues);
    const profile = validateSketchProfile(value.profile, `${path}.profile`, issues);
    if (issues.length > before || !plane || !profile) return undefined;
    return { kind: 'SKETCH', plane, profile };
  }
  issues.push({
    path: `${path}.kind`,
    code: 'INVALID_ENUM',
    message: `${path}.kind must be one of: SURFACE, DEFAULT_PLANE, DATUM_PLANE, SKETCH.`,
  });
  return undefined;
}

function validateSurfaceTrimOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSurfaceTrimOperation | undefined {
  rejectUnknownKeys(value, SURFACE_TRIM_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const featureId = validateOptionalStringField(value.featureId, `${path}.featureId`, issues);
  const name = validateOptionalStringField(value.name, `${path}.name`, issues);
  const targetSurfaceFeatureId = validateFeatureTargetRef(
    value.targetSurfaceFeatureId,
    `${path}.targetSurfaceFeatureId`,
    issues
  );
  const tool = validateSurfaceTrimTool(value.tool, `${path}.tool`, issues);
  const keepSeedPoint =
    value.keepSeedPoint !== undefined
      ? validateVector3(value.keepSeedPoint, `${path}.keepSeedPoint`, issues, false)
      : undefined;
  if (
    value.keepRegionIndex !== undefined &&
    (!isFiniteNumber(value.keepRegionIndex) ||
      !Number.isInteger(value.keepRegionIndex) ||
      value.keepRegionIndex < 0)
  ) {
    issues.push({
      path: `${path}.keepRegionIndex`,
      code: 'INVALID_NUMBER',
      message: 'SURFACE_TRIM keepRegionIndex must be a non-negative integer.',
    });
  }
  const isReversed = validateOptionalBoolField(value.isReversed, `${path}.isReversed`, issues);

  if (issues.length > before || targetSurfaceFeatureId === undefined || !tool) return undefined;
  const op: HeadlessSurfaceTrimOperation = {
    type: 'SURFACE_TRIM',
    targetSurfaceFeatureId,
    tool,
  };
  if (featureId !== undefined) op.featureId = featureId;
  if (name !== undefined) op.name = name;
  if (keepSeedPoint !== undefined) op.keepSeedPoint = keepSeedPoint;
  if (value.keepRegionIndex !== undefined) op.keepRegionIndex = value.keepRegionIndex as number;
  if (isReversed !== undefined) op.isReversed = isReversed;
  return op;
}

function validateSurfaceOffsetOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessSurfaceOffsetOperation | undefined {
  rejectUnknownKeys(value, SURFACE_OFFSET_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const featureId = validateOptionalStringField(value.featureId, `${path}.featureId`, issues);
  const name = validateOptionalStringField(value.name, `${path}.name`, issues);
  const sourceFeatureId =
    value.sourceFeatureId !== undefined
      ? validateFeatureTargetRef(value.sourceFeatureId, `${path}.sourceFeatureId`, issues)
      : undefined;
  const targetFaces = validateTypedSelectors(
    value.targetFaces,
    'FACE',
    `${path}.targetFaces`,
    issues,
    true
  );
  if (!isFiniteNumber(value.offsetDistance)) {
    issues.push({
      path: `${path}.offsetDistance`,
      code: 'INVALID_NUMBER',
      message: 'SURFACE_OFFSET offsetDistance must be a finite number.',
    });
  }
  const isReversed = validateOptionalBoolField(value.isReversed, `${path}.isReversed`, issues);

  if (issues.length > before || !targetFaces) return undefined;
  const op: HeadlessSurfaceOffsetOperation = {
    type: 'SURFACE_OFFSET',
    targetFaces,
    offsetDistance: value.offsetDistance as number,
  };
  if (featureId !== undefined) op.featureId = featureId;
  if (name !== undefined) op.name = name;
  if (sourceFeatureId !== undefined) op.sourceFeatureId = sourceFeatureId;
  if (isReversed !== undefined) op.isReversed = isReversed;
  return op;
}

function validatePartingLineOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessPartingLineOperation | undefined {
  rejectUnknownKeys(value, PARTING_LINE_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const featureId =
    value.featureId !== undefined
      ? validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues)
      : undefined;
  const pullDirection = validateDraftPullDirectionSpec(
    value.pullDirection,
    `${path}.pullDirection`,
    issues
  );
  const reversePullDirection = validateOptionalBoolField(
    value.reversePullDirection,
    `${path}.reversePullDirection`,
    issues
  );
  if (
    value.angleToleranceDeg !== undefined &&
    (!isFiniteNumber(value.angleToleranceDeg) ||
      value.angleToleranceDeg < 0 ||
      value.angleToleranceDeg >= 45)
  ) {
    issues.push({
      path: `${path}.angleToleranceDeg`,
      code: 'INVALID_NUMBER',
      message: 'angleToleranceDeg must be a finite number in [0, 45).',
    });
  }
  const edgeTargets = validateTypedSelectors(
    value.edgeTargets,
    'EDGE',
    `${path}.edgeTargets`,
    issues,
    false
  );

  if (issues.length > before || !pullDirection) return undefined;
  const op: HeadlessPartingLineOperation = {
    type: 'PARTING_LINE',
    pullDirection,
  };
  if (featureId !== undefined) op.featureId = featureId;
  if (reversePullDirection !== undefined) op.reversePullDirection = reversePullDirection;
  if (value.angleToleranceDeg !== undefined) {
    op.angleToleranceDeg = value.angleToleranceDeg as number;
  }
  if (edgeTargets !== undefined) op.edgeTargets = edgeTargets;
  return op;
}

function validatePartingSurfaceOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessPartingSurfaceOperation | undefined {
  rejectUnknownKeys(value, PARTING_SURFACE_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const featureId =
    value.featureId !== undefined
      ? validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues)
      : undefined;
  const name = validateOptionalStringField(value.name, `${path}.name`, issues);
  let mode: HeadlessPartingSurfaceMode | undefined;
  if (value.mode !== undefined) {
    if (!isOneOf(value.mode, PARTING_SURFACE_MODES)) {
      issues.push({
        path: `${path}.mode`,
        code: 'INVALID_ENUM',
        message: `mode must be one of: ${PARTING_SURFACE_MODES.join(', ')}.`,
      });
    } else {
      mode = value.mode;
    }
  }
  const pullDirection =
    value.pullDirection !== undefined
      ? validateDraftPullDirectionSpec(value.pullDirection, `${path}.pullDirection`, issues)
      : undefined;
  const reversePullDirection = validateOptionalBoolField(
    value.reversePullDirection,
    `${path}.reversePullDirection`,
    issues
  );
  const partingPlane =
    value.partingPlane !== undefined
      ? validateSketchPlaneSpec(value.partingPlane, `${path}.partingPlane`, issues)
      : undefined;
  const edgeTargets = validateTypedSelectors(
    value.edgeTargets,
    'EDGE',
    `${path}.edgeTargets`,
    issues,
    false
  );
  const extensionDistance = validateOptionalPositiveNum(
    value.extensionDistance,
    `${path}.extensionDistance`,
    issues
  );
  if (
    value.angleToleranceDeg !== undefined &&
    (!isFiniteNumber(value.angleToleranceDeg) ||
      value.angleToleranceDeg < 0 ||
      value.angleToleranceDeg >= 45)
  ) {
    issues.push({
      path: `${path}.angleToleranceDeg`,
      code: 'INVALID_NUMBER',
      message: 'angleToleranceDeg must be a finite number in [0, 45).',
    });
  }
  if ((mode ?? 'AUTO_PARTING_LINE') === 'PLANAR' && !partingPlane && !pullDirection) {
    issues.push({
      path: `${path}.partingPlane`,
      code: 'MISSING_REQUIRED',
      message: 'PARTING_SURFACE PLANAR mode requires partingPlane or pullDirection.',
    });
  }
  if ((mode ?? 'AUTO_PARTING_LINE') !== 'PLANAR' && !pullDirection && !partingPlane) {
    issues.push({
      path: `${path}.pullDirection`,
      code: 'MISSING_REQUIRED',
      message: 'PARTING_SURFACE requires pullDirection or partingPlane.',
    });
  }

  if (issues.length > before) return undefined;
  const op: HeadlessPartingSurfaceOperation = { type: 'PARTING_SURFACE' };
  if (featureId !== undefined) op.featureId = featureId;
  if (name !== undefined) op.name = name;
  if (mode !== undefined) op.mode = mode;
  if (pullDirection !== undefined) op.pullDirection = pullDirection;
  if (reversePullDirection !== undefined) op.reversePullDirection = reversePullDirection;
  if (partingPlane !== undefined) op.partingPlane = partingPlane;
  if (edgeTargets !== undefined) op.edgeTargets = edgeTargets;
  if (extensionDistance !== undefined) op.extensionDistance = extensionDistance;
  if (value.angleToleranceDeg !== undefined) {
    op.angleToleranceDeg = value.angleToleranceDeg as number;
  }
  return op;
}

function validateMoldBlockMargin(
  value: unknown,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessMoldBlockMargin | undefined {
  if (!isPlainObject(value)) {
    issues.push({ path, code: 'INVALID_TYPE', message: `${path} must be an object.` });
    return undefined;
  }
  rejectUnknownKeys(value, MOLD_BLOCK_MARGIN_KEYS, path, issues);
  const before = issues.length;
  const uniform = validateOptionalPositiveNum(value.uniform, `${path}.uniform`, issues);
  const x = validateOptionalPositiveNum(value.x, `${path}.x`, issues);
  const y = validateOptionalPositiveNum(value.y, `${path}.y`, issues);
  const z = validateOptionalPositiveNum(value.z, `${path}.z`, issues);
  if (issues.length > before) return undefined;
  const out: HeadlessMoldBlockMargin = {};
  if (uniform !== undefined) out.uniform = uniform;
  if (x !== undefined) out.x = x;
  if (y !== undefined) out.y = y;
  if (z !== undefined) out.z = z;
  return out;
}

function validateCoreCavityOperation(
  value: Record<string, unknown>,
  path: string,
  issues: HeadlessValidationIssue[]
): HeadlessCoreCavityOperation | undefined {
  rejectUnknownKeys(value, CORE_CAVITY_ALLOWED_KEYS, path, issues);
  const before = issues.length;

  const featureId =
    value.featureId !== undefined
      ? validateFeatureTargetRef(value.featureId, `${path}.featureId`, issues)
      : undefined;
  const name = validateOptionalStringField(value.name, `${path}.name`, issues);
  const pullDirection = validateDraftPullDirectionSpec(
    value.pullDirection,
    `${path}.pullDirection`,
    issues
  );
  const reversePullDirection = validateOptionalBoolField(
    value.reversePullDirection,
    `${path}.reversePullDirection`,
    issues
  );
  const partingPlane =
    value.partingPlane !== undefined
      ? validateSketchPlaneSpec(value.partingPlane, `${path}.partingPlane`, issues)
      : undefined;
  if (value.partingElevation !== undefined && !isFiniteNumber(value.partingElevation)) {
    issues.push({
      path: `${path}.partingElevation`,
      code: 'INVALID_NUMBER',
      message: 'CORE_CAVITY partingElevation must be a finite number.',
    });
  }
  const edgeTargets = validateTypedSelectors(
    value.edgeTargets,
    'EDGE',
    `${path}.edgeTargets`,
    issues,
    false
  );
  const blockMargin =
    value.blockMargin !== undefined
      ? validateMoldBlockMargin(value.blockMargin, `${path}.blockMargin`, issues)
      : undefined;
  if (
    value.angleToleranceDeg !== undefined &&
    (!isFiniteNumber(value.angleToleranceDeg) ||
      value.angleToleranceDeg < 0 ||
      value.angleToleranceDeg >= 45)
  ) {
    issues.push({
      path: `${path}.angleToleranceDeg`,
      code: 'INVALID_NUMBER',
      message: 'angleToleranceDeg must be a finite number in [0, 45).',
    });
  }

  if (issues.length > before || !pullDirection) return undefined;
  const op: HeadlessCoreCavityOperation = {
    type: 'CORE_CAVITY',
    pullDirection,
  };
  if (featureId !== undefined) op.featureId = featureId;
  if (name !== undefined) op.name = name;
  if (reversePullDirection !== undefined) op.reversePullDirection = reversePullDirection;
  if (partingPlane !== undefined) op.partingPlane = partingPlane;
  if (value.partingElevation !== undefined) {
    op.partingElevation = value.partingElevation as number;
  }
  if (edgeTargets !== undefined) op.edgeTargets = edgeTargets;
  if (blockMargin !== undefined) op.blockMargin = blockMargin;
  if (value.angleToleranceDeg !== undefined) {
    op.angleToleranceDeg = value.angleToleranceDeg as number;
  }
  return op;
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
  } else if (input.operation.type === 'PAD') {
    operation = validatePadOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'POCKET') {
    operation = validatePocketOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'REVOLVE') {
    operation = validateRevolveOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'GROOVE') {
    operation = validateGrooveOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'HOLE') {
    operation = validateHoleOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'DRAFT') {
    operation = validateDraftOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'LOFT') {
    operation = validateLoftOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'SWEEP') {
    operation = validateSweepOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'PATTERN') {
    operation = validatePatternOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'DATUM_PLANE') {
    operation = validateDatumPlaneOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'DATUM_LINE') {
    operation = validateDatumLineOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'DATUM_POINT') {
    operation = validateDatumPointOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'HELIX') {
    operation = validateHelixOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'RIB') {
    operation = validateRibOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'BOOLEAN') {
    operation = validateBooleanOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'SPLIT') {
    operation = validateSplitOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'MIRROR') {
    operation = validateMirrorOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'MEASURE') {
    operation = validateMeasureOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'CLEARANCE') {
    operation = validateClearanceOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'DRAFT_ANALYSIS') {
    operation = validateDraftAnalysisOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'GLOBAL_VARIABLE') {
    operation = validateGlobalVariableOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'SKETCH') {
    operation = validateSketchOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'SURFACE_EXTRUDE') {
    operation = validateSurfaceExtrudeOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'SURFACE_REVOLVE') {
    operation = validateSurfaceRevolveOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'SURFACE_SWEEP') {
    operation = validateSurfaceSweepOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'SURFACE_LOFT') {
    operation = validateSurfaceLoftOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'SURFACE_FILL') {
    operation = validateSurfaceFillOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'SURFACE_SEW') {
    operation = validateSurfaceSewOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'SURFACE_TRIM') {
    operation = validateSurfaceTrimOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'SURFACE_OFFSET') {
    operation = validateSurfaceOffsetOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'PARTING_LINE') {
    operation = validatePartingLineOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'PARTING_SURFACE') {
    operation = validatePartingSurfaceOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'CORE_CAVITY') {
    operation = validateCoreCavityOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'EXPORT') {
    operation = validateExportOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'EDIT_FEATURE') {
    operation = validateEditFeatureOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'SUPPRESS') {
    operation = validateSuppressOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'UNSUPPRESS') {
    operation = validateUnsuppressOperation(input.operation, 'operation', issues);
  } else if (input.operation.type === 'DELETE_FEATURE') {
    operation = validateDeleteFeatureOperation(input.operation, 'operation', issues);
  } else {
    issues.push({
      path: 'operation.type',
      code: 'UNSUPPORTED_OPERATION',
      message: `Unsupported operation.type: ${String(input.operation.type)}. Supported types: FILLET, CHAMFER, THICK_SOLID, PAD, POCKET, REVOLVE, GROOVE, HOLE, DRAFT, LOFT, SWEEP, PATTERN, DATUM_PLANE, DATUM_LINE, DATUM_POINT, HELIX, RIB, BOOLEAN, SPLIT, MIRROR, MEASURE, CLEARANCE, DRAFT_ANALYSIS, GLOBAL_VARIABLE, SKETCH, SURFACE_EXTRUDE, SURFACE_REVOLVE, SURFACE_SWEEP, SURFACE_LOFT, SURFACE_FILL, SURFACE_SEW, SURFACE_TRIM, SURFACE_OFFSET, PARTING_LINE, PARTING_SURFACE, CORE_CAVITY, EXPORT, EDIT_FEATURE, SUPPRESS, UNSUPPRESS, DELETE_FEATURE.`,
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
