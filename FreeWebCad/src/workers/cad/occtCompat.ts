/**
 * OpenCASCADE 7.6+ WASM 簽章遷移與向下相容輔助層
 * File: FreeWebCad/src/workers/cad/occtCompat.ts
 *
 * 1. 提供乾淨的 OCCT 7.6+ 原生輔助函式（Message_ProgressRange_1、Triangulation 第 3 參數、
 *    BRepTools.Clean(shape, force)、BRepCheck_Analyzer(..., isParallel) 等），同時相容單元測試模擬物件。
 * 2. 提供可重入、零洩漏的 installOCCT76CompatLayer(oc)，安全補齊 Embind 對 C++ 預設參數的省略限制
 *    (任何暫存 Message_ProgressRange_1 必於 try/finally 內立即 .delete()，絕不洩漏 WASM 記憶體)。
 */

import {
  BRepCheck_Analyzer,
  BRepOffsetAPI_MakeOffsetShape,
  BRepOffsetAPI_MakeThickSolid,
  BRep_Builder,
  Handle_Message_ProgressIndicator,
  Handle_Poly_Triangulation,
  Message_ProgressRange,
  OpenCascadeInstance,
  ShapeUpgrade_UnifySameDomain,
  TopLoc_Location,
  TopoDS_Compound,
  TopoDS_Face,
  TopoDS_Shape,
} from '../../types/occ';
import { Deletable, OCCTScope } from './OCCTScope';
import { installOCCTProfilerHooks, isKernelProfilerEnabled } from './profiler';

type ProgressArg = Message_ProgressRange | Handle_Message_ProgressIndicator;

type DynamicFunction = ((...args: unknown[]) => unknown) & { argCount?: number };
type DynamicRecord = Record<string, unknown>;
type CtorFunction = (new (...args: unknown[]) => object) & DynamicRecord;

export type OcctEnumToken = number | string;

/**
 * 統一抽取 OCCT 列舉識別碼（同時相容 OCCT 7.6.2 `{ value: number }` 與 libcascade 8.0.2 字串列舉）。
 */
export function getOcctEnumToken(raw: unknown): OcctEnumToken | undefined {
  if (typeof raw === 'number' || typeof raw === 'string') {
    return raw;
  }
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number' || typeof val === 'string') {
      return val;
    }
  }
  return undefined;
}

export function isSameOcctEnum(a: unknown, b: unknown): boolean {
  const ta = getOcctEnumToken(a);
  const tb = getOcctEnumToken(b);
  return ta !== undefined && tb !== undefined && ta === tb;
}

const patchedInstances = new WeakSet<object>();

interface NullHandleLike {
  IsNull(): true;
  get(): null;
  delete(): void;
  isDeleted(): false;
}

function createNullHandle(): NullHandleLike {
  return {
    IsNull: () => true,
    get: () => null,
    delete: () => {},
    isDeleted: () => false,
  };
}

function isOutParamRef(val: unknown): val is { current: number } {
  return Boolean(
    val &&
      typeof val === 'object' &&
      'current' in val &&
      typeof (val as { current: unknown }).current === 'number'
  );
}

function hasProgressRange(ocRecord: DynamicRecord): boolean {
  return (
    typeof ocRecord.Message_ProgressRange_1 === 'function' ||
    typeof ocRecord.Message_ProgressRange === 'function'
  );
}

/**
 * 安全解碼 Emscripten 6.0.1 / OCCT 8.0.2 原生 WebAssembly.Exception (exnref) 訊息並釋放 refcount。
 */
export function formatOCCTException(oc: OpenCascadeInstance | null | undefined, err: unknown): string {
  const wasmNs = (
    typeof WebAssembly !== 'undefined' ? (WebAssembly as unknown as { Exception?: new (...args: never[]) => object }) : undefined
  );
  if (
    oc &&
    typeof wasmNs?.Exception === 'function' &&
    err instanceof wasmNs.Exception
  ) {
    const ocRecord = oc as unknown as DynamicRecord;
    const getMsg = ocRecord.getExceptionMessage as ((ex: unknown) => unknown) | undefined;
    const decRef = ocRecord.decrementExceptionRefcount as ((ex: unknown) => void) | undefined;
    try {
      if (typeof getMsg === 'function') {
        const msg = getMsg(err);
        if (Array.isArray(msg)) {
          return msg.map((x) => String(x)).join(': ');
        }
        return String(msg);
      }
    } catch {
      // ignore decoding failures
    } finally {
      if (typeof decRef === 'function') {
        try {
          decRef(err);
        } catch {
          // ignore refcount cleanup failures
        }
      }
    }
  }
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

export function createProgressRange(
  oc: OpenCascadeInstance,
  scope: OCCTScope
): ProgressArg | undefined {
  if (typeof oc.Message_ProgressRange_1 === 'function') {
    return scope.track(new oc.Message_ProgressRange_1());
  }
  const ocRecord = oc as unknown as DynamicRecord;
  const ModernRange = ocRecord.Message_ProgressRange as (new () => ProgressArg & Deletable) | undefined;
  if (typeof ModernRange === 'function') {
    return scope.track(new ModernRange());
  }
  if (typeof oc.Handle_Message_ProgressIndicator_1 === 'function') {
    return scope.track(new oc.Handle_Message_ProgressIndicator_1());
  }
  return undefined;
}

export function buildMakeShape(
  oc: OpenCascadeInstance,
  scope: OCCTScope,
  builder: { Build(range?: ProgressArg): void }
): void {
  const prog = createProgressRange(oc, scope);
  if (prog !== undefined) {
    builder.Build(prog);
  } else {
    builder.Build();
  }
}

export function getFaceTriangulation(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  loc: TopLoc_Location
): Handle_Poly_Triangulation {
  const triFn = oc.BRep_Tool.Triangulation as unknown as DynamicFunction;
  if (
    hasProgressRange(oc as unknown as DynamicRecord) ||
    (typeof triFn.argCount === 'number' && triFn.argCount >= 3) ||
    triFn.length >= 3
  ) {
    return oc.BRep_Tool.Triangulation(face, loc, 0);
  }
  return oc.BRep_Tool.Triangulation(face, loc);
}

export function cleanShapeTriangulation(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  force = true
): void {
  const cleanFn = oc.BRepTools.Clean as unknown as DynamicFunction | undefined;
  if (typeof cleanFn !== 'function') {
    return;
  }
  if (
    hasProgressRange(oc as unknown as DynamicRecord) ||
    (typeof cleanFn.argCount === 'number' && cleanFn.argCount >= 2) ||
    cleanFn.length >= 2
  ) {
    cleanFn.call(oc.BRepTools, shape, force);
  } else {
    cleanFn.call(oc.BRepTools, shape);
  }
}

function trackWithOptionalScope<T extends Deletable>(scope: OCCTScope | undefined, obj: T): T {
  return scope ? scope.track(obj) : obj;
}

export function createBRepCheckAnalyzer(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  geomControls = true,
  isParallel = false,
  scope?: OCCTScope
): BRepCheck_Analyzer {
  const ctor = oc.BRepCheck_Analyzer as unknown as CtorFunction & { argCount?: number };
  if (
    hasProgressRange(oc as unknown as DynamicRecord) ||
    (typeof ctor.argCount === 'number' && ctor.argCount >= 3)
  ) {
    return trackWithOptionalScope(scope, new oc.BRepCheck_Analyzer(shape, geomControls, isParallel));
  }
  return trackWithOptionalScope(scope, new oc.BRepCheck_Analyzer(shape, geomControls));
}

export function createBRepBuilder(oc: OpenCascadeInstance, scope?: OCCTScope): BRep_Builder {
  if (typeof oc.BRep_Builder === 'function') {
    return trackWithOptionalScope(scope, new oc.BRep_Builder());
  }
  if (typeof oc.BRep_Builder_1 === 'function') {
    return trackWithOptionalScope(scope, new oc.BRep_Builder_1());
  }
  throw new Error('OCCT WASM 缺少 BRep_Builder / BRep_Builder_1 綁定');
}

export function createTopoDSCompound(oc: OpenCascadeInstance, scope?: OCCTScope): TopoDS_Compound {
  if (typeof oc.TopoDS_Compound === 'function') {
    return trackWithOptionalScope(scope, new oc.TopoDS_Compound());
  }
  if (typeof oc.TopoDS_Compound_1 === 'function') {
    return trackWithOptionalScope(scope, new oc.TopoDS_Compound_1());
  }
  throw new Error('OCCT WASM 缺少 TopoDS_Compound / TopoDS_Compound_1 綁定');
}

export function createTopoDSShape(oc: OpenCascadeInstance, scope?: OCCTScope): TopoDS_Shape {
  if (typeof oc.TopoDS_Shape === 'function') {
    return trackWithOptionalScope(scope, new oc.TopoDS_Shape());
  }
  if (typeof oc.TopoDS_Shape_1 === 'function') {
    return trackWithOptionalScope(scope, new oc.TopoDS_Shape_1());
  }
  throw new Error('OCCT WASM 缺少 TopoDS_Shape / TopoDS_Shape_1 綁定');
}

export function createMakeThickSolid(oc: OpenCascadeInstance, scope?: OCCTScope): BRepOffsetAPI_MakeThickSolid {
  if (typeof oc.BRepOffsetAPI_MakeThickSolid === 'function') {
    return trackWithOptionalScope(scope, new oc.BRepOffsetAPI_MakeThickSolid());
  }
  if (typeof oc.BRepOffsetAPI_MakeThickSolid_1 === 'function') {
    return trackWithOptionalScope(scope, new oc.BRepOffsetAPI_MakeThickSolid_1());
  }
  throw new Error('OCCT WASM 缺少 BRepOffsetAPI_MakeThickSolid 綁定');
}

export function createMakeOffsetShape(oc: OpenCascadeInstance, scope?: OCCTScope): BRepOffsetAPI_MakeOffsetShape {
  if (typeof oc.BRepOffsetAPI_MakeOffsetShape === 'function') {
    return trackWithOptionalScope(scope, new oc.BRepOffsetAPI_MakeOffsetShape());
  }
  if (typeof oc.BRepOffsetAPI_MakeOffsetShape_1 === 'function') {
    return trackWithOptionalScope(scope, new oc.BRepOffsetAPI_MakeOffsetShape_1());
  }
  throw new Error('OCCT WASM 缺少 BRepOffsetAPI_MakeOffsetShape 綁定');
}

export function createUnifySameDomain(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  unifyEdges = true,
  unifyFaces = true,
  concatBSplines = false,
  scope?: OCCTScope
): ShapeUpgrade_UnifySameDomain {
  if (typeof oc.ShapeUpgrade_UnifySameDomain_2 === 'function') {
    return trackWithOptionalScope(
      scope,
      new oc.ShapeUpgrade_UnifySameDomain_2(shape, unifyEdges, unifyFaces, concatBSplines)
    );
  }
  if (typeof oc.ShapeUpgrade_UnifySameDomain_1 === 'function') {
    return trackWithOptionalScope(
      scope,
      new oc.ShapeUpgrade_UnifySameDomain_1(shape, unifyEdges, unifyFaces, concatBSplines)
    );
  }
  throw new Error('OCCT WASM 缺少 ShapeUpgrade_UnifySameDomain 綁定');
}

function withTempProgress<T>(ocRecord: DynamicRecord, fn: (range: Deletable) => T): T {
  const RangeCtor = (ocRecord.Message_ProgressRange_1 ?? ocRecord.Message_ProgressRange) as
    | (new () => Deletable)
    | undefined;
  if (typeof RangeCtor !== 'function') {
    throw new Error('Missing Message_ProgressRange_1 / Message_ProgressRange in OCCT 7.6+ compat wrapper');
  }
  const range = new RangeCtor();
  try {
    return fn(range);
  } finally {
    if (typeof range.delete === 'function') {
      range.delete();
    }
  }
}

const FUNCTION_OWN_KEYS_SKIP = new Set(['length', 'name', 'prototype', 'arguments', 'caller']);

function wrapEmbindMethod(
  host: DynamicRecord,
  methodName: string,
  impl: (orig: DynamicFunction, self: unknown, args: unknown[]) => unknown,
  ownOnly = false
): void {
  if (ownOnly && !Object.prototype.hasOwnProperty.call(host, methodName)) {
    return;
  }
  const orig = host[methodName] as DynamicFunction | undefined;
  if (typeof orig !== 'function') {
    return;
  }
  const wrapped: DynamicFunction = function (this: unknown, ...args: unknown[]): unknown {
    return impl(orig, this, args);
  };
  for (const key of Object.getOwnPropertyNames(orig)) {
    if (FUNCTION_OWN_KEYS_SKIP.has(key)) continue;
    const desc = Object.getOwnPropertyDescriptor(orig, key);
    if (desc) {
      Object.defineProperty(wrapped, key, desc);
    }
  }
  host[methodName] = wrapped;
}

function wrapProtoProgressMethod(
  ocRecord: DynamicRecord,
  className: string,
  methodName: string,
  expectedArgCount: number,
  buildArgs: (origArgs: unknown[], range: Deletable) => unknown[]
): void {
  const ctor = ocRecord[className] as { prototype?: DynamicRecord } | undefined;
  const proto = ctor?.prototype;
  if (!proto || !Object.prototype.hasOwnProperty.call(proto, methodName)) {
    return;
  }
  const orig = proto[methodName] as DynamicFunction | undefined;
  if (typeof orig !== 'function') {
    return;
  }
  if (typeof orig.argCount === 'number' && orig.argCount < expectedArgCount) {
    return;
  }
  wrapEmbindMethod(
    proto,
    methodName,
    (origFn, self, args) => {
      if (args.length >= expectedArgCount && args[expectedArgCount - 1] !== undefined && args[expectedArgCount - 1] !== null) {
        return origFn.apply(self, args);
      }
      return withTempProgress(ocRecord, (range) => origFn.apply(self, buildArgs(args, range)));
    },
    true
  );
}

function wrapTrailingProgressCtor(
  ocRecord: DynamicRecord,
  className: string,
  expectedArgCount: number
): void {
  const ctor = ocRecord[className] as CtorFunction | undefined;
  if (typeof ctor !== 'function') {
    return;
  }
  ocRecord[className] = new Proxy(ctor, {
    construct(target, argList, newTarget) {
      if (argList.length >= expectedArgCount && argList[expectedArgCount - 1] !== undefined && argList[expectedArgCount - 1] !== null) {
        return Reflect.construct(target, argList, newTarget);
      }
      return withTempProgress(ocRecord, (range) => {
        const padded = argList.slice(0, expectedArgCount - 1);
        while (padded.length < expectedArgCount - 1) {
          padded.push(undefined);
        }
        padded.push(range);
        return Reflect.construct(target, padded, newTarget);
      });
    },
  });
}

function wrapV8Ctor(
  ocRecord: DynamicRecord,
  className: string,
  constructFn: (target: CtorFunction, argList: unknown[], newTarget: CtorFunction) => object
): void {
  const ctor = ocRecord[className] as CtorFunction | undefined;
  if (typeof ctor !== 'function') return;
  ocRecord[className] = new Proxy(ctor, {
    construct(target, argList, newTarget) {
      return constructFn(target, argList, newTarget as CtorFunction);
    },
  });
}

function wrapV8ProtoMethod(
  ocRecord: DynamicRecord,
  className: string,
  methodName: string,
  impl: (orig: DynamicFunction, self: unknown, args: unknown[]) => unknown
): void {
  const proto = (ocRecord[className] as { prototype?: DynamicRecord } | undefined)?.prototype;
  if (!proto) return;
  wrapEmbindMethod(proto, methodName, impl, true);
}

function installLibcascadeV8CompatLayer(ocRecord: DynamicRecord, oc: OpenCascadeInstance): void {
  // a) Standard_Transient.prototype 補齊 handle 相容方法 IsNull() / get()
  const stdTransient = ocRecord.Standard_Transient as { prototype?: DynamicRecord } | undefined;
  const stProto = stdTransient?.prototype;
  if (stProto) {
    if (typeof stProto.IsNull !== 'function') {
      Object.defineProperty(stProto, 'IsNull', {
        value: function (): boolean {
          return false;
        },
        configurable: true,
        writable: true,
      });
    }
    if (typeof stProto.get !== 'function') {
      Object.defineProperty(stProto, 'get', {
        value: function (this: unknown): unknown {
          return this;
        },
        configurable: true,
        writable: true,
      });
    }
  }

  // b) Handle_* 建構子相容墊片（libcascade V8 直接使用 Embind smart_ptr，不輸出獨立 Handle_* 類別）
  const msgRangeCtor = ocRecord.Message_ProgressRange;
  if (typeof msgRangeCtor === 'function') {
    ocRecord.Message_ProgressRange_1 = msgRangeCtor;
    ocRecord.Handle_Message_ProgressIndicator_1 = msgRangeCtor;
  }

  const makeHandleShim = function (obj?: unknown): unknown {
    if (obj === undefined || obj === null) {
      return createNullHandle();
    }
    const rec = obj as { clone?: () => unknown };
    return typeof rec.clone === 'function' ? rec.clone() : obj;
  };
  for (const handleName of [
    'Handle_Geom_Curve',
    'Handle_Geom_Curve_1',
    'Handle_Geom_Curve_2',
    'Handle_Geom_Surface',
    'Handle_Geom_Surface_1',
    'Handle_Geom_Surface_2',
    'Handle_Geom2d_Curve',
    'Handle_Geom2d_Curve_1',
    'Handle_Geom2d_Curve_2',
  ]) {
    if (typeof ocRecord[handleName] !== 'function') {
      ocRecord[handleName] = makeHandleShim;
    }
  }

  // c) NCollection typedef 別名補齊
  const collectionAliases: Array<[string, string]> = [
    ['TopTools_ListOfShape', 'NCollection_List_TopoDS_Shape'],
    ['TopTools_SequenceOfShape', 'NCollection_Sequence_TopoDS_Shape'],
    ['TopTools_IndexedMapOfShape', 'NCollection_IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher'],
    ['TColgp_Array1OfPnt', 'NCollection_Array1_gp_Pnt'],
    ['TColgp_Array1OfPnt2d', 'NCollection_Array1_gp_Pnt2d'],
    ['TColgp_Array1OfDir', 'NCollection_Array1_gp_Dir'],
    ['TColStd_Array1OfInteger', 'NCollection_Array1_int'],
    ['TColStd_Array1OfReal', 'NCollection_Array1_double'],
  ];
  for (const [legacyName, modernName] of collectionAliases) {
    if (typeof ocRecord[legacyName] !== 'function' && typeof ocRecord[modernName] === 'function') {
      ocRecord[legacyName] = ocRecord[modernName];
    }
  }

  // d) 簽章與預設參數包裝（必須在泛用後綴別名產生之前，確保 _1/_2/_3 別名繼承包裝後的方法）
  const topAbsShape = (ocRecord.TopAbs_ShapeEnum as DynamicRecord | undefined) ?? {};
  const geomAbsShape = (ocRecord.GeomAbs_Shape as DynamicRecord | undefined) ?? {};
  const filletShapeEnum = (ocRecord.ChFi3d_FilletShape as DynamicRecord | undefined) ?? {};

  // d1) 建構子預設參數補齊（libcascade Embind 不會自動填補 C++ 預設參數）
  wrapV8Ctor(ocRecord, 'BRepCheck_Analyzer', (target, args, newTarget) => {
    if (args.length >= 1 && args.length <= 3) {
      return Reflect.construct(
        target,
        [args[0], args[1] ?? true, args[2] ?? false, args[3] ?? false],
        newTarget
      );
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'BRepBuilderAPI_Transform', (target, args, newTarget) => {
    if (args.length === 2 || args.length === 3) {
      return Reflect.construct(
        target,
        [args[0], args[1], args[2] ?? false, args[3] ?? false],
        newTarget
      );
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'BRepBuilderAPI_Copy', (target, args, newTarget) => {
    if (args.length === 1 || args.length === 2) {
      return Reflect.construct(target, [args[0], args[1] ?? true, args[2] ?? false], newTarget);
    }
    return Reflect.construct(target, args, newTarget);
  });

  for (const boolCtor of ['BRepAlgoAPI_Cut', 'BRepAlgoAPI_Fuse', 'BRepAlgoAPI_Common']) {
    wrapV8Ctor(ocRecord, boolCtor, (target, args, newTarget) => {
      if (args.length === 2 || (args.length === 3 && (args[2] === undefined || args[2] === null))) {
        return withTempProgress(ocRecord, (range) =>
          Reflect.construct(target, [args[0], args[1], range], newTarget)
        );
      }
      return Reflect.construct(target, args, newTarget);
    });
  }

  wrapV8Ctor(ocRecord, 'BRepExtrema_DistShapeShape', (target, args, newTarget) => {
    if (args.length >= 2 && args.length <= 5) {
      const inst = Reflect.construct(target, [], newTarget) as {
        LoadS1(s: unknown): void;
        LoadS2(s: unknown): void;
        Perform(r: unknown): boolean;
      };
      inst.LoadS1(args[0]);
      inst.LoadS2(args[1]);
      if (args.length === 5 && args[4] !== undefined && args[4] !== null) {
        inst.Perform(args[4]);
      } else {
        withTempProgress(ocRecord, (range) => inst.Perform(range));
      }
      return inst;
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'GeomAPI_PointsToBSpline', (target, args, newTarget) => {
    if (args.length >= 1 && args.length <= 5) {
      const inst = Reflect.construct(target, [], newTarget) as {
        Init(pts: unknown, degMin: number, degMax: number, cont: unknown, tol: number): void;
      };
      inst.Init(
        args[0],
        (args[1] as number | undefined) ?? 3,
        (args[2] as number | undefined) ?? 8,
        args[3] ?? geomAbsShape.GeomAbs_C2 ?? 'GeomAbs_C2',
        (args[4] as number | undefined) ?? 1e-3
      );
      return inst;
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'BRepGProp_Face', (target, args, newTarget) => {
    if (args.length === 1) {
      return Reflect.construct(target, [args[0], false], newTarget);
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'BRepMesh_IncrementalMesh', (target, args, newTarget) => {
    if (args.length >= 2 && args.length <= 4 && typeof args[1] === 'number') {
      return Reflect.construct(
        target,
        [args[0], args[1], args[2] ?? false, args[3] ?? 0.5, false],
        newTarget
      );
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'ShapeUpgrade_UnifySameDomain', (target, args, newTarget) => {
    if (args.length >= 1 && args.length <= 3) {
      return Reflect.construct(
        target,
        [args[0], args[1] ?? true, args[2] ?? true, args[3] ?? false],
        newTarget
      );
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'TopExp_Explorer', (target, args, newTarget) => {
    if (args.length === 2) {
      return Reflect.construct(target, [args[0], args[1], topAbsShape.TopAbs_SHAPE], newTarget);
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'BRepBuilderAPI_Sewing', (target, args, newTarget) => {
    if (args.length <= 4) {
      return Reflect.construct(
        target,
        [args[0] ?? 1e-6, args[1] ?? true, args[2] ?? true, args[3] ?? true, args[4] ?? false],
        newTarget
      );
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'BRepFilletAPI_MakeFillet', (target, args, newTarget) => {
    if (args.length === 1) {
      return Reflect.construct(
        target,
        [args[0], filletShapeEnum.ChFi3d_Rational ?? 'ChFi3d_Rational'],
        newTarget
      );
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'BRepOffsetAPI_ThruSections', (target, args, newTarget) => {
    if (args.length <= 2) {
      return Reflect.construct(
        target,
        [args[0] ?? false, args[1] ?? false, args[2] ?? 1e-6],
        newTarget
      );
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'BRepPrimAPI_MakePrism', (target, args, newTarget) => {
    if (args.length >= 2 && args.length <= 4) {
      const arg1Name = (args[1] as { constructor?: { name?: string } } | null | undefined)?.constructor?.name;
      if (arg1Name === 'gp_Dir') {
        if (args.length === 2 || args.length === 3) {
          return Reflect.construct(
            target,
            [args[0], args[1], args[2] ?? true, false, true],
            newTarget
          );
        }
        return Reflect.construct(target, args, newTarget);
      }
      const PrismVecCtor = ocRecord.FwcPrismBuilder as CtorFunction | undefined;
      if (typeof PrismVecCtor === 'function') {
        return Reflect.construct(
          PrismVecCtor,
          [
            args[0],
            args[1],
            Boolean(args[2] ?? false),
            args[3] !== undefined ? Boolean(args[3]) : true,
          ],
          PrismVecCtor
        );
      }
      return Reflect.construct(target, [args[0], args[1], args[2] ?? false, true], newTarget);
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8ProtoMethod(ocRecord, 'FwcPrismBuilder', 'FirstShape', (orig, self, args) => {
    if (args.length === 1) {
      const rec = self as { FirstShapeOf?: (s: unknown) => unknown };
      if (typeof rec.FirstShapeOf === 'function') {
        return rec.FirstShapeOf(args[0]);
      }
    }
    return orig.apply(self, args);
  });

  wrapV8ProtoMethod(ocRecord, 'FwcPrismBuilder', 'LastShape', (orig, self, args) => {
    if (args.length === 1) {
      const rec = self as { LastShapeOf?: (s: unknown) => unknown };
      if (typeof rec.LastShapeOf === 'function') {
        return rec.LastShapeOf(args[0]);
      }
    }
    return orig.apply(self, args);
  });

  wrapV8Ctor(ocRecord, 'BRepPrimAPI_MakeRevol', (target, args, newTarget) => {
    if (args.length === 2) {
      return Reflect.construct(target, [args[0], args[1], false], newTarget);
    }
    if (args.length === 3 && typeof args[2] === 'number') {
      return Reflect.construct(target, [args[0], args[1], args[2], false], newTarget);
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'BRepOffsetAPI_MakePipe', (target, args, newTarget) => {
    if (args.length === 3) {
      return Reflect.construct(target, [args[0], args[1], args[2], false], newTarget);
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'Geom_TrimmedCurve', (target, args, newTarget) => {
    if (args.length === 3 || args.length === 4) {
      return Reflect.construct(
        target,
        [args[0], args[1], args[2], args[3] ?? true, args[4] ?? true],
        newTarget
      );
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'BRepAlgoAPI_Section', (target, args, newTarget) => {
    if (args.length === 2) {
      return Reflect.construct(target, [args[0], args[1], true], newTarget);
    }
    return Reflect.construct(target, args, newTarget);
  });

  wrapV8Ctor(ocRecord, 'BRepBuilderAPI_MakeFace', (target, args, newTarget) => {
    const getShapeType = (obj: unknown): unknown =>
      (obj as { ShapeType?: () => unknown } | null | undefined)?.ShapeType?.();
    if (args.length === 1 && getShapeType(args[0]) === topAbsShape.TopAbs_WIRE) {
      return Reflect.construct(target, [args[0], false], newTarget);
    }
    if (
      args.length === 2 &&
      getShapeType(args[1]) === topAbsShape.TopAbs_WIRE &&
      getShapeType(args[0]) !== topAbsShape.TopAbs_FACE
    ) {
      return Reflect.construct(target, [args[0], args[1], true], newTarget);
    }
    return Reflect.construct(target, args, newTarget);
  });

  // d2) 靜態方法與原型方法預設參數補齊（以 wrapEmbindMethod 保留 Embind .Va 多載表）
  const brepBndLib = ocRecord.BRepBndLib as DynamicRecord | undefined;
  if (brepBndLib) {
    wrapEmbindMethod(brepBndLib, 'Add', (origAdd, self, args) => {
      if (args.length === 2) {
        return origAdd.call(self, args[0], args[1], true);
      }
      return origAdd.apply(self, args);
    });
    wrapEmbindMethod(brepBndLib, 'AddOptimal', (origAddOpt, self, args) => {
      if (args.length === 2 || args.length === 3) {
        return origAddOpt.call(self, args[0], args[1], args[2] ?? true, args[3] ?? false);
      }
      return origAddOpt.apply(self, args);
    });
  }

  const brepTool = ocRecord.BRep_Tool as DynamicRecord | undefined;
  if (brepTool) {
    wrapEmbindMethod(brepTool, 'Triangulation', (origTri, self, args) => {
      const [face, loc, purpose] = args;
      const res = origTri.call(self, face, loc, purpose ?? 0);
      return res === null || res === undefined ? createNullHandle() : res;
    });
    wrapEmbindMethod(brepTool, 'Surface', (origSurf, self, args) => {
      const res = origSurf.apply(self, args);
      return res === null || res === undefined ? createNullHandle() : res;
    });
    wrapEmbindMethod(brepTool, 'Curve', (origCurve, self, args) => {
      if (args.length === 3 && isOutParamRef(args[1]) && isOutParamRef(args[2])) {
        const [edge, fRef, lRef] = args as [unknown, { current: number }, { current: number }];
        const res = origCurve.call(self, edge, fRef.current, lRef.current) as
          | { returnValue?: unknown; First?: number; Last?: number }
          | null
          | undefined;
        if (!res) {
          return createNullHandle();
        }
        if (typeof res.First === 'number') fRef.current = res.First;
        if (typeof res.Last === 'number') lRef.current = res.Last;
        return res.returnValue === null || res.returnValue === undefined
          ? createNullHandle()
          : res.returnValue;
      }
      return origCurve.apply(self, args);
    });
  }

  const brepTools = ocRecord.BRepTools as DynamicRecord | undefined;
  if (brepTools) {
    wrapEmbindMethod(brepTools, 'Clean', (origClean, self, args) => {
      return origClean.call(self, args[0], args[1] ?? true);
    });
    wrapEmbindMethod(brepTools, 'Read', (origRead, self, args) => {
      const [sh, file, builder, prog] = args;
      if (prog !== undefined && prog !== null) {
        return origRead.call(self, sh, file, builder, prog);
      }
      return withTempProgress(ocRecord, (range) => origRead.call(self, sh, file, builder, range));
    });
    wrapEmbindMethod(brepTools, 'Write', (origWrite, self, args) => {
      if (args.length === 2 && typeof args[1] === 'string') {
        return withTempProgress(ocRecord, (range) => origWrite.call(self, args[0], args[1], range));
      }
      if (args.length === 3 && (args[2] === undefined || args[2] === null)) {
        return withTempProgress(ocRecord, (range) => origWrite.call(self, args[0], args[1], range));
      }
      return origWrite.apply(self, args);
    });
  }

  const brepGProp = ocRecord.BRepGProp as DynamicRecord | undefined;
  if (brepGProp) {
    wrapEmbindMethod(brepGProp, 'VolumeProperties', (origVol, self, args) => {
      if (args.length === 2) {
        return origVol.call(self, args[0], args[1], false, false, false);
      }
      if (args.length === 3 && typeof args[2] !== 'number') {
        return origVol.call(self, args[0], args[1], args[2] ?? false, false, false);
      }
      if (args.length === 4 && typeof args[2] !== 'number') {
        return origVol.call(self, args[0], args[1], args[2] ?? false, args[3] ?? false, false);
      }
      return origVol.apply(self, args);
    });
    wrapEmbindMethod(brepGProp, 'SurfaceProperties', (origSurf, self, args) => {
      if (args.length === 2) {
        return origSurf.call(self, args[0], args[1], false, false);
      }
      if (args.length === 3 && typeof args[2] !== 'number') {
        return origSurf.call(self, args[0], args[1], args[2] ?? false, false);
      }
      return origSurf.apply(self, args);
    });
    wrapEmbindMethod(brepGProp, 'LinearProperties', (origLin, self, args) => {
      if (args.length === 2) {
        return origLin.call(self, args[0], args[1], false, false);
      }
      if (args.length === 3) {
        return origLin.call(self, args[0], args[1], args[2] ?? false, false);
      }
      return origLin.apply(self, args);
    });
  }

  const stepWriterProto = (ocRecord.STEPControl_Writer as { prototype?: DynamicRecord } | undefined)?.prototype;
  if (stepWriterProto) {
    wrapEmbindMethod(stepWriterProto, 'Transfer', (origTransfer, self, args) => {
      if (args.length >= 4 && args[3] !== undefined && args[3] !== null) {
        return origTransfer.apply(self, args);
      }
      const compgraph = args.length >= 3 && args[2] !== undefined ? args[2] : true;
      return withTempProgress(ocRecord, (range) =>
        origTransfer.call(self, args[0], args[1], compgraph, range)
      );
    });
  }

  const v8BuildClasses = [
    'BRepBuilderAPI_MakeShape',
    'BRepAlgoAPI_BuilderAlgo',
    'BRepAlgoAPI_BooleanOperation',
    'BRepAlgoAPI_Section',
    'BRepAlgoAPI_Defeaturing',
    'BRepAlgoAPI_Splitter',
    'BRepFilletAPI_MakeFillet',
    'BRepFilletAPI_MakeChamfer',
    'BRepFeat_SplitShape',
    'BRepPrimAPI_MakeBox',
    'BRepPrimAPI_MakeOneAxis',
    'BRepPrimAPI_MakePrism',
    'BRepPrimAPI_MakeRevol',
    'BRepOffsetAPI_MakeFilling',
    'BRepOffsetAPI_MakeOffsetShape',
    'BRepOffsetAPI_MakeOffset',
    'BRepOffsetAPI_DraftAngle',
    'BRepOffsetAPI_MakePipeShell',
    'BRepOffsetAPI_ThruSections',
    'BRepOffsetAPI_MakeThickSolid',
    'BRepOffsetAPI_MakePipe',
  ];
  for (const cls of v8BuildClasses) {
    wrapV8ProtoMethod(ocRecord, cls, 'Build', (orig, self, args) => {
      if (args.length >= 1 && args[0] !== undefined && args[0] !== null) {
        return orig.apply(self, args);
      }
      return withTempProgress(ocRecord, (range) => orig.call(self, range));
    });
  }

  for (const cls of [
    'BRepBuilderAPI_Sewing',
    'ShapeFix_Shape',
    'ShapeFix_Wire',
    'ShapeFix_Face',
    'BRepExtrema_DistShapeShape',
    'BRepMesh_DiscretRoot',
    'BRepMesh_IncrementalMesh',
  ]) {
    wrapV8ProtoMethod(ocRecord, cls, 'Perform', (orig, self, args) => {
      if (args.length >= 1 && args[0] !== undefined && args[0] !== null) {
        return orig.apply(self, args);
      }
      return withTempProgress(ocRecord, (range) => orig.call(self, range));
    });
  }

  wrapV8ProtoMethod(ocRecord, 'XSControl_Reader', 'TransferRoots', (orig, self, args) => {
    if (args.length >= 1 && args[0] !== undefined && args[0] !== null) {
      return orig.apply(self, args);
    }
    return withTempProgress(ocRecord, (range) => orig.call(self, range));
  });

  wrapV8ProtoMethod(ocRecord, 'BRepOffsetAPI_MakeThickSolid', 'MakeThickSolidByJoin', (orig, self, args) => {
    if (args.length === 9 || (args.length === 10 && (args[9] === undefined || args[9] === null))) {
      return withTempProgress(ocRecord, (range) =>
        orig.call(self, args[0], args[1], args[2], args[3], args[4], args[5], args[6], args[7], args[8], range)
      );
    }
    return orig.apply(self, args);
  });

  wrapV8ProtoMethod(ocRecord, 'BRepOffsetAPI_MakeOffsetShape', 'PerformByJoin', (orig, self, args) => {
    if (args.length === 8 || (args.length === 9 && (args[8] === undefined || args[8] === null))) {
      return withTempProgress(ocRecord, (range) =>
        orig.call(self, args[0], args[1], args[2], args[3], args[4], args[5], args[6], args[7], range)
      );
    }
    return orig.apply(self, args);
  });

  wrapV8ProtoMethod(ocRecord, 'BRepBuilderAPI_Sewing', 'Init', (orig, self, args) => {
    if (args.length <= 4) {
      return orig.call(self, args[0] ?? 1e-6, args[1] ?? true, args[2] ?? true, args[3] ?? true, args[4] ?? false);
    }
    return orig.apply(self, args);
  });

  wrapV8ProtoMethod(ocRecord, 'ShapeUpgrade_UnifySameDomain', 'Initialize', (orig, self, args) => {
    if (args.length >= 1 && args.length <= 3) {
      return orig.call(self, args[0], args[1] ?? true, args[2] ?? true, args[3] ?? false);
    }
    return orig.apply(self, args);
  });

  wrapV8ProtoMethod(ocRecord, 'TopExp_Explorer', 'Init', (orig, self, args) => {
    if (args.length === 2) {
      return orig.call(self, args[0], args[1], topAbsShape.TopAbs_SHAPE);
    }
    return orig.apply(self, args);
  });

  wrapV8ProtoMethod(ocRecord, 'BRepBuilderAPI_Transform', 'Perform', (orig, self, args) => {
    if (args.length === 1 || args.length === 2) {
      return orig.call(self, args[0], args[1] ?? false, args[2] ?? false);
    }
    return orig.apply(self, args);
  });

  wrapV8ProtoMethod(ocRecord, 'BRepBuilderAPI_Copy', 'Perform', (orig, self, args) => {
    if (args.length === 1 || args.length === 2) {
      return orig.call(self, args[0], args[1] ?? true, args[2] ?? false);
    }
    return orig.apply(self, args);
  });

  wrapV8ProtoMethod(ocRecord, 'BRepOffsetAPI_DraftAngle', 'Add', (orig, self, args) => {
    if (args.length === 4) {
      return orig.call(self, args[0], args[1], args[2], args[3], true);
    }
    return orig.apply(self, args);
  });

  wrapV8ProtoMethod(ocRecord, 'BRepOffsetAPI_ThruSections', 'CheckCompatibility', (orig, self, args) => {
    if (args.length === 0) {
      return orig.call(self, true);
    }
    return orig.apply(self, args);
  });

  const shapeProto = (ocRecord.TopoDS_Shape as { prototype?: DynamicRecord } | undefined)?.prototype;
  if (shapeProto) {
    wrapEmbindMethod(shapeProto, 'Moved', (origMoved, self, args) => {
      return origMoved.call(self, args[0], args[1] ?? false);
    });
    wrapEmbindMethod(shapeProto, 'Located', (origLocated, self, args) => {
      return origLocated.call(self, args[0], args[1] ?? false);
    });
  }

  const bcheckProto = (ocRecord.BRepCheck_Analyzer as { prototype?: DynamicRecord } | undefined)?.prototype;
  if (bcheckProto) {
    wrapEmbindMethod(bcheckProto, 'Init', (origInit, self, args) => {
      const [s, gc, isParallel] = args;
      const selfRec = self as DynamicRecord;
      if (isParallel !== undefined && typeof selfRec.SetParallel === 'function') {
        selfRec.SetParallel(Boolean(isParallel));
      }
      return origInit.call(self, s, gc !== undefined ? Boolean(gc) : true);
    });
  }

  // e) 泛用舊版 _1.._N 多載後綴別名補齊（只針對非後綴之基底名稱與函式屬性，絕不觸發 getter）
  const STATIC_SKIP = new Set(['length', 'name', 'prototype', 'bb', 'argCount', 'Va']);
  const PROTO_SKIP = new Set([
    'constructor',
    'delete',
    'isDeleted',
    'clone',
    'deleteLater',
    'isAliasOf',
    'IsNull',
    'get',
  ]);
  const baseNames = Object.getOwnPropertyNames(ocRecord);
  for (const name of baseNames) {
    if (/_\d+$/.test(name)) continue;
    const desc = Object.getOwnPropertyDescriptor(ocRecord, name);
    if (!desc || typeof desc.value !== 'function') continue;
    const cls = desc.value as CtorFunction;
    if (!cls.prototype) continue;

    const maxCtorSuffix =
      name === 'BRepBuilderAPI_MakeEdge' || name === 'BRepBuilderAPI_MakeFace' ? 40 : 9;
    for (let i = 1; i <= maxCtorSuffix; i++) {
      const alias = `${name}_${i}`;
      if (ocRecord[alias] === undefined) {
        ocRecord[alias] = cls;
      }
    }

    const staticKeys = Object.getOwnPropertyNames(cls);
    for (const m of staticKeys) {
      if (STATIC_SKIP.has(m) || /_\d+$/.test(m)) continue;
      const mDesc = Object.getOwnPropertyDescriptor(cls, m);
      if (!mDesc || typeof mDesc.value !== 'function') continue;
      for (let i = 1; i <= 5; i++) {
        const alias = `${m}_${i}`;
        if (!Object.prototype.hasOwnProperty.call(cls, alias)) {
          (cls as DynamicRecord)[alias] = mDesc.value;
        }
      }
    }

    const proto = cls.prototype as DynamicRecord;
    const protoKeys = Object.getOwnPropertyNames(proto);
    for (const m of protoKeys) {
      if (PROTO_SKIP.has(m) || /_\d+$/.test(m)) continue;
      const mDesc = Object.getOwnPropertyDescriptor(proto, m);
      if (!mDesc || typeof mDesc.value !== 'function') continue;
      for (let i = 1; i <= 5; i++) {
        const alias = `${m}_${i}`;
        if (!Object.prototype.hasOwnProperty.call(proto, alias)) {
          proto[alias] = mDesc.value;
        }
      }
    }
  }

  if (isKernelProfilerEnabled()) {
    installOCCTProfilerHooks(oc);
  }
}

/**
 * 為 OCCT 7.6+ / 8.0+ WASM 實例安裝向下相容簽章包裝（Idempotent）。
 * 讓現有測試與深層呼叫點無需修改既有參數數量即可正確執行且不洩漏 C++ 物件。
 */
export function installOCCT76CompatLayer(oc: OpenCascadeInstance): void {
  if (!oc || typeof oc !== 'object' || patchedInstances.has(oc)) {
    return;
  }
  const ocRecord = oc as unknown as DynamicRecord;
  if (!hasProgressRange(ocRecord)) {
    return;
  }
  patchedInstances.add(oc);

  // libcascade OCCT 8.0.2：無 _1 後綴之單一名稱多載分派 + smart_ptr 直接回傳
  if (
    typeof ocRecord.Message_ProgressRange === 'function' &&
    typeof ocRecord.Message_ProgressRange_1 !== 'function'
  ) {
    installLibcascadeV8CompatLayer(ocRecord, oc);
    return;
  }

  // 1. 單一建構子類別失去 _1 後綴的別名補齊
  const aliasPairs: Array<[string, string]> = [
    ['Handle_Message_ProgressIndicator_1', 'Message_ProgressRange_1'],
    ['BRep_Builder_1', 'BRep_Builder'],
    ['TopoDS_Compound_1', 'TopoDS_Compound'],
    ['TopoDS_Shape_1', 'TopoDS_Shape'],
    ['BRepOffsetAPI_MakeThickSolid_1', 'BRepOffsetAPI_MakeThickSolid'],
    ['BRepOffsetAPI_MakeOffsetShape_1', 'BRepOffsetAPI_MakeOffsetShape'],
  ];
  for (const [legacyName, modernName] of aliasPairs) {
    if (typeof ocRecord[legacyName] !== 'function' && typeof ocRecord[modernName] === 'function') {
      ocRecord[legacyName] = ocRecord[modernName];
    }
  }

  // 2. BRepPrimAPI_MakeBox 多載後綴順移相容
  const makeBox1 = ocRecord.BRepPrimAPI_MakeBox_1 as CtorFunction | undefined;
  const makeBox2 = ocRecord.BRepPrimAPI_MakeBox_2 as CtorFunction | undefined;
  const makeBox3 = ocRecord.BRepPrimAPI_MakeBox_3 as CtorFunction | undefined;
  if (typeof makeBox1 === 'function' && typeof makeBox2 === 'function') {
    ocRecord.BRepPrimAPI_MakeBox_1 = new Proxy(makeBox1, {
      construct(target, argList, newTarget) {
        if (argList.length === 0) {
          return Reflect.construct(target, argList, newTarget);
        }
        return Reflect.construct(makeBox2, argList, makeBox2);
      },
    });
  }
  if (typeof makeBox2 === 'function' && typeof makeBox3 === 'function') {
    ocRecord.BRepPrimAPI_MakeBox_2 = new Proxy(makeBox2, {
      construct(target, argList, newTarget) {
        if (argList.length === 3) {
          return Reflect.construct(target, argList, newTarget);
        }
        return Reflect.construct(makeBox3, argList, makeBox3);
      },
    });
  }

  // 3. ShapeUpgrade_UnifySameDomain_1(shape, e, f, b) -> _2
  const unify1 = ocRecord.ShapeUpgrade_UnifySameDomain_1 as CtorFunction | undefined;
  const unify2 = ocRecord.ShapeUpgrade_UnifySameDomain_2 as CtorFunction | undefined;
  if (typeof unify1 === 'function' && typeof unify2 === 'function') {
    ocRecord.ShapeUpgrade_UnifySameDomain_1 = new Proxy(unify1, {
      construct(target, argList, newTarget) {
        if (argList.length === 0) {
          return Reflect.construct(target, argList, newTarget);
        }
        return Reflect.construct(unify2, argList, unify2);
      },
    });
  }

  // 4. BRepCheck_Analyzer(shape, geomControls = true, isParallel = false)
  //    OCCT 7.6.2 Embind 之 BRepCheck_Analyzer 綁定了空解構器 (no-op rawDestructor)，
  //    每次 new + delete 會永久洩漏整個 BRepCheck_DataMapOfShapeResult（單體 56~133 KB）。
  //    改以每實例池化重用並透過 Init(s, gc, isParallel) 觸發 C++ 端 myMap.Clear()，將單次洩漏降至 0。
  const bcheck = ocRecord.BRepCheck_Analyzer as CtorFunction | undefined;
  if (typeof bcheck === 'function') {
    interface NativeBRepCheckAnalyzer {
      Init(shape: unknown, geomControls: boolean, isParallel: boolean): void;
      IsValid_1(shape: unknown): boolean;
      IsValid_2(): boolean;
      Result(shape: unknown): unknown;
      delete(): void;
    }
    const pool: NativeBRepCheckAnalyzer[] = [];
    const sampleProto = bcheck.prototype as DynamicRecord | undefined;
    const canPool = Boolean(
      sampleProto &&
        typeof sampleProto.Init === 'function' &&
        typeof sampleProto.IsValid_1 === 'function' &&
        typeof sampleProto.IsValid_2 === 'function'
    );
    ocRecord.BRepCheck_Analyzer = new Proxy(bcheck, {
      construct(target, argList, newTarget) {
        const s = argList[0];
        const gc = argList.length >= 2 ? Boolean(argList[1]) : true;
        const parallel = argList.length >= 3 ? Boolean(argList[2]) : false;
        if (!canPool) {
          return Reflect.construct(target, [s, gc, parallel], newTarget);
        }
        let inst: NativeBRepCheckAnalyzer | undefined;
        while (pool.length > 0 && !inst) {
          const candidate = pool.pop()!;
          try {
            candidate.Init(s, gc, parallel);
            inst = candidate;
          } catch {
            // 丟棄可能處於異常狀態的池化實例，交由下方重新建構以拋出精確原始例外
          }
        }
        if (!inst) {
          inst = Reflect.construct(target, [s, gc, parallel], newTarget) as NativeBRepCheckAnalyzer;
        }
        const activeInst = inst;
        let released = false;
        return {
          Init(ns: unknown, ngc?: boolean, npar?: boolean): void {
            activeInst.Init(ns, ngc !== undefined ? Boolean(ngc) : true, Boolean(npar));
          },
          IsValid_1(ns: unknown): boolean {
            return activeInst.IsValid_1(ns);
          },
          IsValid_2(): boolean {
            return activeInst.IsValid_2();
          },
          Result(ns: unknown): unknown {
            return activeInst.Result(ns);
          },
          isDeleted(): boolean {
            return released;
          },
          delete(): void {
            if (released) return;
            released = true;
            pool.push(activeInst);
          },
        };
      },
    });
  }

  // 4b. 偵測並修復 OCCT 7.6.2 Embind 之空解構器 (no-op rawDestructor) 洩漏：
  //     - TopoDS_Shape 及其全部子類別（Solid/Shell/Face/Wire/Edge/Vertex/Compound）：
  //       在最後一個 JS handle 銷毀時補呼叫 Nullify()（釋放 Handle<TopoDS_TShape>）與 _free(ptr)（歸還 16B 外殼）。
  //     - 嚴格白名單內之無堆積持有 POD/值型別（gp_*、Poly_Triangle、Bnd_Box、BRep_Builder、ShapeFix_ShapeTolerance）：
  //       在 rawDestructor 與動態偵測之空解構器完全一致時，於 Embind 清理後補呼叫 _free(ptr)。
  const freeFn = ocRecord._free as ((ptr: number) => void) | undefined;
  const shapeCtor = ocRecord.TopoDS_Shape as CtorFunction | undefined;
  if (typeof freeFn === 'function' && typeof shapeCtor === 'function') {
    interface EmbindHandle {
      ptr: number;
      smartPtr?: unknown;
      count?: { value: number };
      ptrType?: {
        registeredClass?: {
          name?: string;
          rawDestructor?: (...args: unknown[]) => unknown;
        };
      };
    }
    interface EmbindObject extends DynamicRecord {
      $$?: EmbindHandle;
      Nullify?: () => void;
      isDeleted?: () => boolean;
      delete?: () => unknown;
    }

    try {
      const p1Obj = Reflect.construct(shapeCtor, []) as EmbindObject;
      const p1Handle = p1Obj.$$;
      const noopDtor = p1Handle?.ptrType?.registeredClass?.rawDestructor;
      const p1Ptr = p1Handle?.ptr ?? 0;
      p1Obj.delete?.();

      const p2Obj = Reflect.construct(shapeCtor, []) as EmbindObject;
      const p2Ptr = p2Obj.$$?.ptr ?? 0;
      p2Obj.delete?.();

      const isNoopDtor = Boolean(noopDtor && p1Ptr > 0 && p2Ptr > 0 && p1Ptr !== p2Ptr);
      if (isNoopDtor) {
        if (p1Ptr > 0) freeFn(p1Ptr);
        if (p2Ptr > 0 && p2Ptr !== p1Ptr) freeFn(p2Ptr);
      }

      if (isNoopDtor && noopDtor) {
        const shapeProto = shapeCtor.prototype as EmbindObject | undefined;
        const baseProto = shapeProto ? (Object.getPrototypeOf(shapeProto) as EmbindObject | null) : null;
        const origDelete = baseProto?.delete as ((this: EmbindObject) => unknown) | undefined;

        if (shapeProto && baseProto && typeof origDelete === 'function') {
          const TRIVIAL_POD_NOOP_CLASSES = new Set<string>([
            'gp_Pnt',
            'gp_Pnt2d',
            'gp_Vec',
            'gp_Vec2d',
            'gp_Dir',
            'gp_Dir2d',
            'gp_XYZ',
            'gp_XY',
            'gp_Ax1',
            'gp_Ax2',
            'gp_Ax3',
            'gp_Ax2d',
            'gp_Ax22d',
            'gp_Trsf',
            'gp_Trsf2d',
            'gp_GTrsf',
            'gp_Pln',
            'gp_Lin',
            'gp_Circ',
            'gp_Elips',
            'gp_Quaternion',
            'gp_Mat',
            'gp_Mat2d',
            'Poly_Triangle',
            'Bnd_Box',
            'BRep_Builder',
            'ShapeFix_ShapeTolerance',
          ]);

          shapeProto.delete = function (this: EmbindObject): unknown {
            const h = this.$$;
            const shouldManualFree = Boolean(
              h &&
                !h.smartPtr &&
                h.count?.value === 1 &&
                h.ptr > 0 &&
                h.ptrType?.registeredClass?.rawDestructor === noopDtor
            );
            const ptr = shouldManualFree && h ? h.ptr : 0;
            if (shouldManualFree && typeof this.Nullify === 'function') {
              try {
                this.Nullify();
              } catch {
                // 若底層指標異常仍繼續執行 origDelete
              }
            }
            const res = origDelete.call(this);
            if (shouldManualFree && ptr > 0) {
              freeFn(ptr);
            }
            return res;
          };

          baseProto.delete = function (this: EmbindObject): unknown {
            const h = this.$$;
            const rc = h?.ptrType?.registeredClass;
            const shouldManualFree = Boolean(
              h &&
                !h.smartPtr &&
                h.count?.value === 1 &&
                h.ptr > 0 &&
                rc?.rawDestructor === noopDtor &&
                rc?.name &&
                TRIVIAL_POD_NOOP_CLASSES.has(rc.name)
            );
            const ptr = shouldManualFree && h ? h.ptr : 0;
            const res = origDelete.call(this);
            if (shouldManualFree && ptr > 0) {
              freeFn(ptr);
            }
            return res;
          };
        }
      }
    } catch {
      // 動態偵測失敗時維持原始 Embind delete 行為，不影響功能正確性
    }
  }

  // 5. 建構子尾端 Message_ProgressRange 相容
  wrapTrailingProgressCtor(ocRecord, 'BRepAlgoAPI_Fuse_3', 3);
  wrapTrailingProgressCtor(ocRecord, 'BRepAlgoAPI_Cut_3', 3);
  wrapTrailingProgressCtor(ocRecord, 'BRepAlgoAPI_Common_3', 3);
  wrapTrailingProgressCtor(ocRecord, 'BRepExtrema_DistShapeShape_2', 5);

  // 6. 靜態方法補齊必要參數
  const brepTool = ocRecord.BRep_Tool as DynamicRecord | undefined;
  if (brepTool && typeof brepTool.Triangulation === 'function') {
    const origTri = brepTool.Triangulation as DynamicFunction;
    brepTool.Triangulation = function (face: unknown, loc: unknown, purpose?: unknown): unknown {
      return origTri.call(brepTool, face, loc, purpose ?? 0);
    };
  }

  const brepTools = ocRecord.BRepTools as DynamicRecord | undefined;
  if (brepTools) {
    if (typeof brepTools.Clean === 'function') {
      const origClean = brepTools.Clean as DynamicFunction;
      brepTools.Clean = function (shape: unknown, force?: unknown): unknown {
        return origClean.call(brepTools, shape, force ?? true);
      };
    }
    if (typeof brepTools.Read_2 === 'function') {
      const origRead2 = brepTools.Read_2 as DynamicFunction;
      brepTools.Read_2 = function (sh: unknown, file: unknown, builder: unknown, prog?: unknown): unknown {
        if (prog !== undefined && prog !== null) {
          return origRead2.call(brepTools, sh, file, builder, prog);
        }
        return withTempProgress(ocRecord, (range) => origRead2.call(brepTools, sh, file, builder, range));
      };
    }
    if (typeof brepTools.Write_3 === 'function') {
      const origWrite2 = brepTools.Write_2 as DynamicFunction | undefined;
      const origWrite3 = brepTools.Write_3 as DynamicFunction;
      brepTools.Write_2 = function (a0: unknown, a1: unknown, a2?: unknown, a3?: unknown, a4?: unknown, a5?: unknown): unknown {
        if (typeof a1 === 'string') {
          if (a2 !== undefined && a2 !== null) {
            return origWrite3.call(brepTools, a0, a1, a2);
          }
          return withTempProgress(ocRecord, (range) => origWrite3.call(brepTools, a0, a1, range));
        }
        if (origWrite2) {
          return origWrite2.call(brepTools, a0, a1, a2, a3, a4, a5);
        }
        return false;
      };
      brepTools.Write_3 = function (sh: unknown, file: unknown, prog?: unknown): unknown {
        if (prog !== undefined && prog !== null) {
          return origWrite3.call(brepTools, sh, file, prog);
        }
        return withTempProgress(ocRecord, (range) => origWrite3.call(brepTools, sh, file, range));
      };
    }
  }

  const brepGProp = ocRecord.BRepGProp as DynamicRecord | undefined;
  if (brepGProp) {
    if (typeof brepGProp.VolumeProperties_1 === 'function') {
      const origVol1 = brepGProp.VolumeProperties_1 as DynamicFunction;
      brepGProp.VolumeProperties_1 = function (
        s: unknown,
        props: unknown,
        onlyClosed?: unknown,
        skipShared?: unknown,
        useTri?: unknown
      ): unknown {
        return origVol1.call(
          brepGProp,
          s,
          props,
          onlyClosed ?? false,
          skipShared ?? false,
          useTri ?? false
        );
      };
    }
    if (typeof brepGProp.SurfaceProperties_1 === 'function') {
      const origSurf1 = brepGProp.SurfaceProperties_1 as DynamicFunction;
      brepGProp.SurfaceProperties_1 = function (
        s: unknown,
        props: unknown,
        skipShared?: unknown,
        useTri?: unknown
      ): unknown {
        return origSurf1.call(brepGProp, s, props, skipShared ?? false, useTri ?? false);
      };
    }
    if (typeof brepGProp.LinearProperties === 'function') {
      const origLin = brepGProp.LinearProperties as DynamicFunction;
      brepGProp.LinearProperties = function (
        s: unknown,
        props: unknown,
        skipShared?: unknown,
        useTri?: unknown
      ): unknown {
        return origLin.call(brepGProp, s, props, skipShared ?? false, useTri ?? false);
      };
    }
  }

  // 7. 類別原型 Build / Perform / Join / Transfer 補齊 Message_ProgressRange
  const buildClasses = [
    'BRepBuilderAPI_MakeShape',
    'BRepAlgoAPI_BuilderAlgo',
    'BRepAlgoAPI_BooleanOperation',
    'BRepAlgoAPI_Section',
    'BRepAlgoAPI_Defeaturing',
    'BRepAlgoAPI_Splitter',
    'BRepFilletAPI_MakeFillet',
    'BRepFilletAPI_MakeChamfer',
    'BRepFeat_SplitShape',
    'BRepPrimAPI_MakeBox',
    'BRepPrimAPI_MakeOneAxis',
    'BRepPrimAPI_MakePrism',
    'BRepPrimAPI_MakeRevol',
    'BRepOffsetAPI_MakeFilling',
    'BRepOffsetAPI_MakeOffsetShape',
    'BRepOffsetAPI_MakeOffset',
    'BRepOffsetAPI_DraftAngle',
    'BRepOffsetAPI_MakePipeShell',
    'BRepOffsetAPI_ThruSections',
    'BRepOffsetAPI_MakeThickSolid',
    'BRepOffsetAPI_MakePipe',
  ];
  for (const cls of buildClasses) {
    wrapProtoProgressMethod(ocRecord, cls, 'Build', 1, (_args, range) => [range]);
  }

  wrapProtoProgressMethod(ocRecord, 'BRepBuilderAPI_Sewing', 'Perform', 1, (_args, range) => [range]);
  wrapProtoProgressMethod(ocRecord, 'ShapeFix_Shape', 'Perform', 1, (_args, range) => [range]);
  wrapProtoProgressMethod(ocRecord, 'BRepExtrema_DistShapeShape', 'Perform', 1, (_args, range) => [range]);
  wrapProtoProgressMethod(ocRecord, 'BRepMesh_DiscretRoot', 'Perform', 1, (_args, range) => [range]);
  wrapProtoProgressMethod(ocRecord, 'BRepMesh_IncrementalMesh', 'Perform_1', 1, (_args, range) => [range]);
  wrapProtoProgressMethod(ocRecord, 'XSControl_Reader', 'TransferRoots', 1, (_args, range) => [range]);

  const shapeProto = (ocRecord.TopoDS_Shape as { prototype?: DynamicRecord } | undefined)?.prototype;
  if (shapeProto && typeof shapeProto.Moved === 'function') {
    const origMoved = shapeProto.Moved as DynamicFunction;
    if (origMoved.argCount === undefined || origMoved.argCount >= 2) {
      shapeProto.Moved = function (this: unknown, loc: unknown, raiseExc?: unknown): unknown {
        return origMoved.call(this, loc, raiseExc ?? false);
      };
    }
  }

  wrapProtoProgressMethod(ocRecord, 'STEPControl_Writer', 'Transfer', 4, (args, range) => [
    args[0],
    args[1],
    args.length >= 3 && args[2] !== undefined ? args[2] : true,
    range,
  ]);
  wrapProtoProgressMethod(ocRecord, 'BRepOffsetAPI_MakeThickSolid', 'MakeThickSolidByJoin', 10, (args, range) => [
    args[0],
    args[1],
    args[2],
    args[3],
    args[4],
    args[5],
    args[6],
    args[7],
    args[8],
    range,
  ]);
  wrapProtoProgressMethod(ocRecord, 'BRepOffsetAPI_MakeOffsetShape', 'PerformByJoin', 9, (args, range) => [
    args[0],
    args[1],
    args[2],
    args[3],
    args[4],
    args[5],
    args[6],
    args[7],
    range,
  ]);

  if (isKernelProfilerEnabled()) {
    installOCCTProfilerHooks(oc);
  }
}
