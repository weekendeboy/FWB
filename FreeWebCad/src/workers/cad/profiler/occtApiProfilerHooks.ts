/**
 * OCCT API 非侵入式 Proxy / 原型計時掛鉤
 * File: FreeWebCad/src/workers/cad/profiler/occtApiProfilerHooks.ts
 *
 * 設計鐵律：
 * 1. 不修改任何幾何邏輯、參數、回傳值或例外行為。
 * 2. Profiler 未啟用時 (isKernelProfilerEnabled() === false) 直接轉發原函式，零額外配置。
 * 3. Embind 建構子 Proxy 一律使用 Reflect.construct(target, argList, target) 避免破壞原建構子契約。
 * 4. 透過 WeakSet / WeakMap 追蹤建構子與實例，確保冪等安裝與零記憶體洩漏。
 */

import type { OpenCascadeInstance } from '../../../types/occ';
import type { ParamPrimitive, ShapeIdentityRef } from './profilerTypes';
import {
  getOrAssignShapeIdentity,
  tagBuilderOutputShape,
} from './shapeIdentityTracker';
import { getKernelProfiler, isKernelProfilerEnabled } from './kernelProfiler';

type DynamicRecord = Record<string, unknown>;
type DynamicFunction = ((...args: unknown[]) => unknown) & { argCount?: number };
type CtorFunction = (new (...args: unknown[]) => object) & DynamicRecord;

interface BuilderMeta {
  opType: string;
  operation: string;
  baseShapes: ShapeIdentityRef[];
  argShapes: ShapeIdentityRef[];
  toolShapes: ShapeIdentityRef[];
  params: Record<string, ParamPrimitive>;
  tolerance: number | null;
  lastSpanId: number | null;
}

const hookedInstances = new WeakSet<object>();
const wrappedMethodsByProto = new WeakMap<object, Set<string>>();
const builderMetaMap = new WeakMap<object, BuilderMeta>();
const shapeListMap = new WeakMap<object, ShapeIdentityRef[]>();
const inFlightBuilders = new WeakSet<object>();

function isObject(value: unknown): value is object {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}

function getCurrentCaller(): string | null {
  const profiler = getKernelProfiler();
  const curId = profiler.getCurrentSpanId();
  if (curId === null) return null;
  return profiler.getSpanById(curId)?.operation ?? null;
}

function toPrimitive(value: unknown): ParamPrimitive {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'object' && 'value' in value) {
    const inner = (value as { value: unknown }).value;
    if (typeof inner === 'number' || typeof inner === 'string' || typeof inner === 'boolean') {
      return inner;
    }
  }
  return null;
}

function collectShapeRefs(candidates: unknown[]): ShapeIdentityRef[] {
  const refs: ShapeIdentityRef[] = [];
  for (const item of candidates) {
    if (!isObject(item)) continue;
    const ref = getOrAssignShapeIdentity(item);
    if (ref) refs.push(ref);
  }
  return refs;
}

function getOrCreateBuilderMeta(
  instance: object,
  fallbackOpType: string,
  fallbackOperation: string
): BuilderMeta {
  const existing = builderMetaMap.get(instance);
  if (existing) {
    return existing;
  }
  const meta: BuilderMeta = {
    opType: fallbackOpType,
    operation: fallbackOperation,
    baseShapes: [],
    argShapes: [],
    toolShapes: [],
    params: {},
    tolerance: null,
    lastSpanId: null,
  };
  builderMetaMap.set(instance, meta);
  return meta;
}

function getBuilderInputShapes(meta: BuilderMeta): ShapeIdentityRef[] {
  if (meta.argShapes.length > 0 || meta.toolShapes.length > 0) {
    return [...meta.argShapes, ...meta.toolShapes];
  }
  return [...meta.baseShapes];
}

function getProto(ocRecord: DynamicRecord, className: string): DynamicRecord | undefined {
  const ctor = ocRecord[className] as { prototype?: DynamicRecord } | undefined;
  return ctor?.prototype;
}

const FUNCTION_OWN_KEYS_SKIP = new Set(['length', 'name', 'prototype', 'arguments', 'caller']);

function copyFunctionOwnProperties(orig: DynamicFunction, wrapped: DynamicFunction): void {
  for (const key of Object.getOwnPropertyNames(orig)) {
    if (FUNCTION_OWN_KEYS_SKIP.has(key)) continue;
    const desc = Object.getOwnPropertyDescriptor(orig, key);
    if (desc) {
      Object.defineProperty(wrapped, key, desc);
    }
  }
}

function wrapProtoMethodOnce(
  proto: DynamicRecord | undefined,
  methodName: string,
  onlyOwn: boolean,
  wrapperFactory: (orig: DynamicFunction) => DynamicFunction
): void {
  if (!proto) return;
  if (onlyOwn && !Object.prototype.hasOwnProperty.call(proto, methodName)) {
    return;
  }
  const orig = proto[methodName] as DynamicFunction | undefined;
  if (typeof orig !== 'function') return;

  let wrappedSet = wrappedMethodsByProto.get(proto);
  if (!wrappedSet) {
    wrappedSet = new Set<string>();
    wrappedMethodsByProto.set(proto, wrappedSet);
  }
  if (wrappedSet.has(methodName)) return;
  wrappedSet.add(methodName);

  const wrapped = wrapperFactory(orig);
  copyFunctionOwnProperties(orig, wrapped);
  proto[methodName] = wrapped;
}

function wrapCtorAsTagger(
  ocRecord: DynamicRecord,
  ctorName: string,
  opType: string,
  operation: string,
  argExtractor?: (args: readonly unknown[]) => {
    baseShapes?: ShapeIdentityRef[];
    argShapes?: ShapeIdentityRef[];
    toolShapes?: ShapeIdentityRef[];
    params?: Record<string, ParamPrimitive>;
    tolerance?: number | null;
  }
): void {
  const ctor = ocRecord[ctorName] as CtorFunction | undefined;
  if (typeof ctor !== 'function') return;
  ocRecord[ctorName] = new Proxy(ctor, {
    construct(target, argList) {
      const instance = Reflect.construct(target, argList, target);
      if (isKernelProfilerEnabled() && isObject(instance)) {
        const meta = getOrCreateBuilderMeta(instance, opType, operation);
        meta.opType = opType;
        meta.operation = operation;
        if (argExtractor) {
          const info = argExtractor(argList);
          if (info.baseShapes) meta.baseShapes = info.baseShapes;
          if (info.argShapes) meta.argShapes = info.argShapes;
          if (info.toolShapes) meta.toolShapes = info.toolShapes;
          if (info.params) meta.params = { ...meta.params, ...info.params };
          if (info.tolerance !== undefined) meta.tolerance = info.tolerance;
        }
      }
      return instance;
    },
  });
}

function wrapCtorWithSpan(
  ocRecord: DynamicRecord,
  ctorName: string,
  opType: string,
  operation: string,
  argExtractor: (args: readonly unknown[]) => {
    inputShapes?: ShapeIdentityRef[];
    params?: Record<string, ParamPrimitive>;
    tolerance?: number | null;
    tagAsBuilder?: boolean;
  }
): void {
  const ctor = ocRecord[ctorName] as CtorFunction | undefined;
  if (typeof ctor !== 'function') return;
  ocRecord[ctorName] = new Proxy(ctor, {
    construct(target, argList) {
      if (!isKernelProfilerEnabled()) {
        return Reflect.construct(target, argList, target);
      }
      const info = argExtractor(argList);
      const profiler = getKernelProfiler();
      return profiler.withSpan(
        {
          layer: 'OCCT_API',
          operation,
          opType,
          callerSource: getCurrentCaller(),
          ...(info.inputShapes && info.inputShapes.length > 0
            ? { inputShapes: info.inputShapes }
            : {}),
          ...(info.params ? { params: info.params } : {}),
          ...(info.tolerance !== undefined ? { tolerance: info.tolerance } : {}),
        },
        (spanId) => {
          const instance = Reflect.construct(target, argList, target);
          if (info.tagAsBuilder && isObject(instance)) {
            const meta = getOrCreateBuilderMeta(instance, opType, operation);
            meta.opType = opType;
            meta.operation = operation;
            meta.baseShapes = info.inputShapes ?? [];
            meta.params = info.params ? { ...info.params } : {};
            meta.tolerance = info.tolerance ?? null;
            meta.lastSpanId = spanId;
          }
          return instance;
        }
      );
    },
  });
}

function inferOpFromInstance(instance: object, defaultOpType: string, defaultOperation: string): {
  opType: string;
  operation: string;
} {
  const ctorName = (instance as { constructor?: { name?: string } }).constructor?.name ?? '';
  if (ctorName.includes('Fuse')) return { opType: 'OCCT_FUSE', operation: 'BRepAlgoAPI_Fuse.Build' };
  if (ctorName.includes('Cut')) return { opType: 'OCCT_CUT', operation: 'BRepAlgoAPI_Cut.Build' };
  if (ctorName.includes('Common')) return { opType: 'OCCT_COMMON', operation: 'BRepAlgoAPI_Common.Build' };
  if (ctorName.includes('Section')) return { opType: 'OCCT_SECTION', operation: 'BRepAlgoAPI_Section.Build' };
  if (ctorName.includes('Splitter')) return { opType: 'OCCT_SPLITTER', operation: 'BRepAlgoAPI_Splitter.Build' };
  if (ctorName.includes('UnifySameDomain')) {
    return { opType: 'OCCT_UNIFY_SAME_DOMAIN', operation: 'ShapeUpgrade_UnifySameDomain.Build' };
  }
  if (ctorName.includes('MakeFillet')) return { opType: 'OCCT_FILLET', operation: 'BRepFilletAPI_MakeFillet.Build' };
  if (ctorName.includes('MakeChamfer')) return { opType: 'OCCT_CHAMFER', operation: 'BRepFilletAPI_MakeChamfer.Build' };
  if (ctorName.includes('ThruSections')) return { opType: 'OCCT_LOFT', operation: 'BRepOffsetAPI_ThruSections.Build' };
  if (ctorName.includes('MakePipeShell')) return { opType: 'OCCT_SWEEP', operation: 'BRepOffsetAPI_MakePipeShell.Build' };
  if (ctorName.includes('MakeFilling')) return { opType: 'OCCT_SURFACE_FILL', operation: 'BRepOffsetAPI_MakeFilling.Build' };
  if (ctorName.includes('MakeThickSolid')) return { opType: 'OCCT_THICK_SOLID', operation: 'BRepOffsetAPI_MakeThickSolid.Build' };
  if (ctorName.includes('MakeOffsetShape')) return { opType: 'OCCT_OFFSET_SHAPE', operation: 'BRepOffsetAPI_MakeOffsetShape.Build' };
  if (ctorName.includes('MakePrism')) return { opType: 'OCCT_PRISM', operation: 'BRepPrimAPI_MakePrism.Build' };
  if (ctorName.includes('MakeRevol')) return { opType: 'OCCT_REVOL', operation: 'BRepPrimAPI_MakeRevol.Build' };
  if (ctorName.includes('MakeBox')) return { opType: 'OCCT_BOX', operation: 'BRepPrimAPI_MakeBox.Build' };
  return { opType: defaultOpType, operation: defaultOperation };
}

function wrapBuilderBuildMethod(
  ocRecord: DynamicRecord,
  className: string,
  defaultOpType: string,
  defaultOperation: string,
  methodName = 'Build'
): void {
  const proto = getProto(ocRecord, className);
  wrapProtoMethodOnce(proto, methodName, true, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (!isKernelProfilerEnabled() || !isObject(this)) {
        return orig.apply(this, args);
      }
      if (inFlightBuilders.has(this)) {
        return orig.apply(this, args);
      }
      const existing = builderMetaMap.get(this);
      const inferred = existing
        ? { opType: existing.opType, operation: existing.operation }
        : inferOpFromInstance(this, defaultOpType, defaultOperation);
      const meta = getOrCreateBuilderMeta(this, inferred.opType, inferred.operation);
      const inputShapes = getBuilderInputShapes(meta);
      const profiler = getKernelProfiler();
      inFlightBuilders.add(this);
      try {
        return profiler.withSpan(
          {
            layer: 'OCCT_API',
            operation: meta.operation,
            opType: meta.opType,
            callerSource: getCurrentCaller(),
            ...(inputShapes.length > 0 ? { inputShapes } : {}),
            ...(Object.keys(meta.params).length > 0 ? { params: meta.params } : {}),
            ...(meta.tolerance !== null ? { tolerance: meta.tolerance } : {}),
          },
          (spanId) => {
            meta.lastSpanId = spanId;
            return orig.apply(this, args);
          }
        );
      } finally {
        inFlightBuilders.delete(this);
      }
    };
  });
}

function wrapBuilderShapeMethod(ocRecord: DynamicRecord, className: string): void {
  const proto = getProto(ocRecord, className);
  wrapProtoMethodOnce(proto, 'Shape', true, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      const res = orig.apply(this, args);
      if (isKernelProfilerEnabled() && isObject(this) && isObject(res)) {
        const meta = builderMetaMap.get(this);
        if (meta && meta.lastSpanId !== null) {
          const outRef = tagBuilderOutputShape(meta.opType, meta.lastSpanId, res);
          if (outRef) {
            getKernelProfiler().annotateSpan(meta.lastSpanId, { outputShapes: [outRef] });
          }
        }
      }
      return res;
    };
  });
}

function wrapStaticMethod(
  ocRecord: DynamicRecord,
  namespaceName: string,
  methodName: string,
  opType: string,
  operation: string,
  argExtractor: (args: readonly unknown[]) => {
    inputShapes?: ShapeIdentityRef[];
    params?: Record<string, ParamPrimitive>;
    tolerance?: number | null;
  }
): void {
  const ns = ocRecord[namespaceName] as DynamicRecord | undefined;
  if (!ns || typeof ns[methodName] !== 'function') return;
  const orig = ns[methodName] as DynamicFunction;
  const wrapped: DynamicFunction = function (...args: unknown[]): unknown {
    if (!isKernelProfilerEnabled()) {
      return orig.apply(ns, args);
    }
    const info = argExtractor(args);
    return getKernelProfiler().withSpan(
      {
        layer: 'OCCT_API',
        operation,
        opType,
        callerSource: getCurrentCaller(),
        ...(info.inputShapes && info.inputShapes.length > 0
          ? { inputShapes: info.inputShapes }
          : {}),
        ...(info.params ? { params: info.params } : {}),
        ...(info.tolerance !== undefined ? { tolerance: info.tolerance } : {}),
      },
      () => orig.apply(ns, args)
    );
  };
  copyFunctionOwnProperties(orig, wrapped);
  ns[methodName] = wrapped;
}

/**
 * 為 OpenCASCADE 實例安裝非侵入式效能計時掛鉤（冪等）。
 */
export function installOCCTProfilerHooks(oc: OpenCascadeInstance): void {
  if (!oc || typeof oc !== 'object' || hookedInstances.has(oc)) {
    return;
  }
  hookedInstances.add(oc);
  const ocRecord = oc as unknown as DynamicRecord;

  // 1. TopTools_ListOfShape_1 追蹤清單內 shape IDs
  const listProto = getProto(ocRecord, 'TopTools_ListOfShape_1') ?? getProto(ocRecord, 'TopTools_ListOfShape');
  wrapProtoMethodOnce(listProto, 'Append_1', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (isKernelProfilerEnabled() && isObject(this) && isObject(args[0])) {
        const ref = getOrAssignShapeIdentity(args[0]);
        if (ref) {
          let list = shapeListMap.get(this);
          if (!list) {
            list = [];
            shapeListMap.set(this, list);
          }
          list.push(ref);
        }
      }
      return orig.apply(this, args);
    };
  });
  wrapProtoMethodOnce(listProto, 'Append_2', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (isKernelProfilerEnabled() && isObject(this) && isObject(args[0])) {
        const ref = getOrAssignShapeIdentity(args[0]);
        if (ref) {
          let list = shapeListMap.get(this);
          if (!list) {
            list = [];
            shapeListMap.set(this, list);
          }
          list.push(ref);
        }
      }
      return orig.apply(this, args);
    };
  });
  wrapProtoMethodOnce(listProto, 'Clear', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (isKernelProfilerEnabled() && isObject(this)) {
        shapeListMap.delete(this);
      }
      return orig.apply(this, args);
    };
  });

  // 2. 布林建構子與參數 Setter
  wrapCtorAsTagger(ocRecord, 'BRepAlgoAPI_Fuse_1', 'OCCT_FUSE', 'BRepAlgoAPI_Fuse.Build');
  wrapCtorAsTagger(ocRecord, 'BRepAlgoAPI_Cut_1', 'OCCT_CUT', 'BRepAlgoAPI_Cut.Build');
  wrapCtorAsTagger(ocRecord, 'BRepAlgoAPI_Common_1', 'OCCT_COMMON', 'BRepAlgoAPI_Common.Build');
  wrapCtorAsTagger(ocRecord, 'BRepAlgoAPI_Splitter_1', 'OCCT_SPLITTER', 'BRepAlgoAPI_Splitter.Build');
  wrapCtorAsTagger(ocRecord, 'BRepAlgoAPI_Section_1', 'OCCT_SECTION', 'BRepAlgoAPI_Section.Build');

  const twoShapeBooleanExtractor = (args: readonly unknown[]) => ({
    inputShapes: collectShapeRefs([args[0], args[1]]),
    tagAsBuilder: true,
  });
  wrapCtorWithSpan(ocRecord, 'BRepAlgoAPI_Fuse_3', 'OCCT_FUSE', 'BRepAlgoAPI_Fuse_3', twoShapeBooleanExtractor);
  wrapCtorWithSpan(ocRecord, 'BRepAlgoAPI_Cut_3', 'OCCT_CUT', 'BRepAlgoAPI_Cut_3', twoShapeBooleanExtractor);
  wrapCtorWithSpan(ocRecord, 'BRepAlgoAPI_Common_3', 'OCCT_COMMON', 'BRepAlgoAPI_Common_3', twoShapeBooleanExtractor);
  wrapCtorWithSpan(ocRecord, 'BRepAlgoAPI_Section_3', 'OCCT_SECTION', 'BRepAlgoAPI_Section_3', twoShapeBooleanExtractor);

  const booleanSetterClasses = [
    'BRepAlgoAPI_BuilderAlgo',
    'BRepAlgoAPI_BooleanOperation',
    'BRepAlgoAPI_Fuse',
    'BRepAlgoAPI_Cut',
    'BRepAlgoAPI_Common',
    'BRepAlgoAPI_Splitter',
  ];
  for (const cls of booleanSetterClasses) {
    const proto = getProto(ocRecord, cls);
    wrapProtoMethodOnce(proto, 'SetArguments', true, (orig) => {
      return function (this: unknown, ...args: unknown[]): unknown {
        if (isKernelProfilerEnabled() && isObject(this) && isObject(args[0])) {
          const meta = getOrCreateBuilderMeta(this, 'OCCT_BOOLEAN', `${cls}.Build`);
          const refs = shapeListMap.get(args[0]);
          if (refs) meta.argShapes = [...refs];
        }
        return orig.apply(this, args);
      };
    });
    wrapProtoMethodOnce(proto, 'SetTools', true, (orig) => {
      return function (this: unknown, ...args: unknown[]): unknown {
        if (isKernelProfilerEnabled() && isObject(this) && isObject(args[0])) {
          const meta = getOrCreateBuilderMeta(this, 'OCCT_BOOLEAN', `${cls}.Build`);
          const refs = shapeListMap.get(args[0]);
          if (refs) meta.toolShapes = [...refs];
        }
        return orig.apply(this, args);
      };
    });
    wrapProtoMethodOnce(proto, 'SetFuzzyValue', true, (orig) => {
      return function (this: unknown, ...args: unknown[]): unknown {
        if (isKernelProfilerEnabled() && isObject(this)) {
          const meta = getOrCreateBuilderMeta(this, 'OCCT_BOOLEAN', `${cls}.Build`);
          const tol = typeof args[0] === 'number' && Number.isFinite(args[0]) ? args[0] : null;
          meta.tolerance = tol;
          meta.params.fuzzyValue = tol;
        }
        return orig.apply(this, args);
      };
    });
    wrapProtoMethodOnce(proto, 'SetGlue', true, (orig) => {
      return function (this: unknown, ...args: unknown[]): unknown {
        if (isKernelProfilerEnabled() && isObject(this)) {
          const meta = getOrCreateBuilderMeta(this, 'OCCT_BOOLEAN', `${cls}.Build`);
          meta.params.glue = toPrimitive(args[0]);
        }
        return orig.apply(this, args);
      };
    });
    wrapProtoMethodOnce(proto, 'SetNonDestructive', true, (orig) => {
      return function (this: unknown, ...args: unknown[]): unknown {
        if (isKernelProfilerEnabled() && isObject(this)) {
          const meta = getOrCreateBuilderMeta(this, 'OCCT_BOOLEAN', `${cls}.Build`);
          meta.params.nonDestructive = Boolean(args[0]);
        }
        return orig.apply(this, args);
      };
    });
    wrapProtoMethodOnce(proto, 'SetToFillHistory', true, (orig) => {
      return function (this: unknown, ...args: unknown[]): unknown {
        if (isKernelProfilerEnabled() && isObject(this)) {
          const meta = getOrCreateBuilderMeta(this, 'OCCT_BOOLEAN', `${cls}.Build`);
          meta.params.fillHistory = Boolean(args[0]);
        }
        return orig.apply(this, args);
      };
    });
    wrapProtoMethodOnce(proto, 'SimplifyResult', true, (orig) => {
      return function (this: unknown, ...args: unknown[]): unknown {
        if (!isKernelProfilerEnabled() || !isObject(this)) {
          return orig.apply(this, args);
        }
        const meta = builderMetaMap.get(this);
        const inputShapes = meta ? getBuilderInputShapes(meta) : [];
        return getKernelProfiler().withSpan(
          {
            layer: 'OCCT_API',
            operation: 'BRepAlgoAPI_BuilderAlgo.SimplifyResult',
            opType: 'OCCT_SIMPLIFY_RESULT',
            callerSource: getCurrentCaller(),
            ...(inputShapes.length > 0 ? { inputShapes } : {}),
            params: {
              unifyEdges: args[0] !== undefined ? Boolean(args[0]) : true,
              unifyFaces: args[1] !== undefined ? Boolean(args[1]) : true,
              angularTol: toPrimitive(args[2]),
            },
          },
          () => orig.apply(this, args)
        );
      };
    });
  }

  // 3. Build / Shape 原型包裝
  const buildClasses: Array<[string, string, string]> = [
    ['BRepAlgoAPI_BuilderAlgo', 'OCCT_BOOLEAN', 'BRepAlgoAPI_BuilderAlgo.Build'],
    ['BRepAlgoAPI_BooleanOperation', 'OCCT_BOOLEAN', 'BRepAlgoAPI_BooleanOperation.Build'],
    ['BRepAlgoAPI_Fuse', 'OCCT_FUSE', 'BRepAlgoAPI_Fuse.Build'],
    ['BRepAlgoAPI_Cut', 'OCCT_CUT', 'BRepAlgoAPI_Cut.Build'],
    ['BRepAlgoAPI_Common', 'OCCT_COMMON', 'BRepAlgoAPI_Common.Build'],
    ['BRepAlgoAPI_Splitter', 'OCCT_SPLITTER', 'BRepAlgoAPI_Splitter.Build'],
    ['BRepAlgoAPI_Section', 'OCCT_SECTION', 'BRepAlgoAPI_Section.Build'],
    ['BRepFilletAPI_MakeFillet', 'OCCT_FILLET', 'BRepFilletAPI_MakeFillet.Build'],
    ['BRepFilletAPI_MakeChamfer', 'OCCT_CHAMFER', 'BRepFilletAPI_MakeChamfer.Build'],
    ['BRepOffsetAPI_ThruSections', 'OCCT_LOFT', 'BRepOffsetAPI_ThruSections.Build'],
    ['BRepOffsetAPI_MakePipeShell', 'OCCT_SWEEP', 'BRepOffsetAPI_MakePipeShell.Build'],
    ['BRepOffsetAPI_MakeFilling', 'OCCT_SURFACE_FILL', 'BRepOffsetAPI_MakeFilling.Build'],
    ['BRepOffsetAPI_MakeOffsetShape', 'OCCT_OFFSET_SHAPE', 'BRepOffsetAPI_MakeOffsetShape.Build'],
    ['BRepOffsetAPI_MakeThickSolid', 'OCCT_THICK_SOLID', 'BRepOffsetAPI_MakeThickSolid.Build'],
    ['BRepPrimAPI_MakePrism', 'OCCT_PRISM', 'BRepPrimAPI_MakePrism.Build'],
    ['BRepPrimAPI_MakeRevol', 'OCCT_REVOL', 'BRepPrimAPI_MakeRevol.Build'],
    ['BRepPrimAPI_MakeBox', 'OCCT_BOX', 'BRepPrimAPI_MakeBox.Build'],
    ['BRepBuilderAPI_MakeShape', 'OCCT_MAKE_SHAPE', 'BRepBuilderAPI_MakeShape.Build'],
  ];
  for (const [cls, opType, operation] of buildClasses) {
    wrapBuilderBuildMethod(ocRecord, cls, opType, operation);
    wrapBuilderShapeMethod(ocRecord, cls);
  }

  // 4. BRepCheck_Analyzer (疊在 occtCompat.ts 池化 Proxy 之上，保留回傳實例)
  wrapCtorWithSpan(
    ocRecord,
    'BRepCheck_Analyzer',
    'OCCT_BREP_CHECK',
    'BRepCheck_Analyzer',
    (args) => ({
      inputShapes: collectShapeRefs([args[0]]),
      params: {
        geomControls: args.length >= 2 ? Boolean(args[1]) : true,
        isParallel: args.length >= 3 ? Boolean(args[2]) : false,
      },
      tagAsBuilder: false,
    })
  );

  // 5. BRepGProp 靜態量測 API
  wrapStaticMethod(
    ocRecord,
    'BRepGProp',
    'VolumeProperties_1',
    'OCCT_VOLUME_PROPERTIES',
    'BRepGProp.VolumeProperties_1',
    (args) => ({
      inputShapes: collectShapeRefs([args[0]]),
      params: {
        onlyClosed: args[2] !== undefined ? Boolean(args[2]) : false,
        skipShared: args[3] !== undefined ? Boolean(args[3]) : false,
        useTri: args[4] !== undefined ? Boolean(args[4]) : false,
      },
    })
  );
  wrapStaticMethod(
    ocRecord,
    'BRepGProp',
    'SurfaceProperties_1',
    'OCCT_SURFACE_PROPERTIES',
    'BRepGProp.SurfaceProperties_1',
    (args) => ({
      inputShapes: collectShapeRefs([args[0]]),
      params: {
        skipShared: args[2] !== undefined ? Boolean(args[2]) : false,
        useTri: args[3] !== undefined ? Boolean(args[3]) : false,
      },
    })
  );
  wrapStaticMethod(
    ocRecord,
    'BRepGProp',
    'LinearProperties',
    'OCCT_LINEAR_PROPERTIES',
    'BRepGProp.LinearProperties',
    (args) => ({
      inputShapes: collectShapeRefs([args[0]]),
      params: {
        skipShared: args[2] !== undefined ? Boolean(args[2]) : false,
        useTri: args[3] !== undefined ? Boolean(args[3]) : false,
      },
    })
  );

  // 6. BRepBuilderAPI_Copy
  wrapCtorWithSpan(
    ocRecord,
    'BRepBuilderAPI_Copy_2',
    'OCCT_SHAPE_COPY',
    'BRepBuilderAPI_Copy_2',
    (args) => ({
      inputShapes: collectShapeRefs([args[0]]),
      params: {
        copyGeom: args.length >= 2 ? Boolean(args[1]) : true,
        copyMesh: args.length >= 3 ? Boolean(args[2]) : false,
      },
      tagAsBuilder: true,
    })
  );
  wrapCtorAsTagger(ocRecord, 'BRepBuilderAPI_Copy_1', 'OCCT_SHAPE_COPY', 'BRepBuilderAPI_Copy.Perform');
  const copyProto = getProto(ocRecord, 'BRepBuilderAPI_Copy');
  wrapProtoMethodOnce(copyProto, 'Perform', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (!isKernelProfilerEnabled() || !isObject(this)) {
        return orig.apply(this, args);
      }
      const meta = getOrCreateBuilderMeta(this, 'OCCT_SHAPE_COPY', 'BRepBuilderAPI_Copy.Perform');
      const inputShapes = collectShapeRefs([args[0]]);
      meta.baseShapes = inputShapes;
      return getKernelProfiler().withSpan(
        {
          layer: 'OCCT_API',
          operation: 'BRepBuilderAPI_Copy.Perform',
          opType: 'OCCT_SHAPE_COPY',
          callerSource: getCurrentCaller(),
          ...(inputShapes.length > 0 ? { inputShapes } : {}),
          params: {
            copyGeom: args.length >= 2 ? Boolean(args[1]) : true,
            copyMesh: args.length >= 3 ? Boolean(args[2]) : false,
          },
        },
        (spanId) => {
          meta.lastSpanId = spanId;
          return orig.apply(this, args);
        }
      );
    };
  });
  wrapBuilderShapeMethod(ocRecord, 'BRepBuilderAPI_Copy');

  // 7. BRepMesh_IncrementalMesh (Tessellation)
  wrapCtorWithSpan(
    ocRecord,
    'BRepMesh_IncrementalMesh_2',
    'OCCT_TESSELLATION',
    'BRepMesh_IncrementalMesh_2',
    (args) => ({
      inputShapes: collectShapeRefs([args[0]]),
      params: {
        linDeflection: toPrimitive(args[1]),
        isRelative: args.length >= 3 ? Boolean(args[2]) : false,
        angDeflection: toPrimitive(args[3]),
        inParallel: args.length >= 5 ? Boolean(args[4]) : false,
      },
      tolerance: typeof args[1] === 'number' && Number.isFinite(args[1]) ? args[1] : null,
      tagAsBuilder: true,
    })
  );
  const meshProto = getProto(ocRecord, 'BRepMesh_IncrementalMesh');
  wrapProtoMethodOnce(meshProto, 'Perform_1', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (!isKernelProfilerEnabled() || !isObject(this)) {
        return orig.apply(this, args);
      }
      const meta = builderMetaMap.get(this);
      const inputShapes = meta ? getBuilderInputShapes(meta) : [];
      return getKernelProfiler().withSpan(
        {
          layer: 'OCCT_API',
          operation: 'BRepMesh_IncrementalMesh.Perform_1',
          opType: 'OCCT_TESSELLATION',
          callerSource: getCurrentCaller(),
          ...(inputShapes.length > 0 ? { inputShapes } : {}),
          ...(meta && Object.keys(meta.params).length > 0 ? { params: meta.params } : {}),
          ...(meta && meta.tolerance !== null ? { tolerance: meta.tolerance } : {}),
        },
        () => orig.apply(this, args)
      );
    };
  });

  // 8. ShapeUpgrade_UnifySameDomain
  const unifyExtractor = (args: readonly unknown[]) => ({
    baseShapes: collectShapeRefs([args[0]]),
    params: {
      unifyEdges: args.length >= 2 ? Boolean(args[1]) : true,
      unifyFaces: args.length >= 3 ? Boolean(args[2]) : true,
      concatBSplines: args.length >= 4 ? Boolean(args[3]) : false,
    },
  });
  wrapCtorAsTagger(
    ocRecord,
    'ShapeUpgrade_UnifySameDomain_2',
    'OCCT_UNIFY_SAME_DOMAIN',
    'ShapeUpgrade_UnifySameDomain.Build',
    unifyExtractor
  );
  wrapCtorAsTagger(
    ocRecord,
    'ShapeUpgrade_UnifySameDomain_1',
    'OCCT_UNIFY_SAME_DOMAIN',
    'ShapeUpgrade_UnifySameDomain.Build',
    (args) => (args.length > 0 ? unifyExtractor(args) : {})
  );
  const unifyProto = getProto(ocRecord, 'ShapeUpgrade_UnifySameDomain');
  wrapProtoMethodOnce(unifyProto, 'SetLinearTolerance', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (isKernelProfilerEnabled() && isObject(this)) {
        const meta = getOrCreateBuilderMeta(this, 'OCCT_UNIFY_SAME_DOMAIN', 'ShapeUpgrade_UnifySameDomain.Build');
        const tol = typeof args[0] === 'number' && Number.isFinite(args[0]) ? args[0] : null;
        meta.tolerance = tol;
        meta.params.linearTol = tol;
      }
      return orig.apply(this, args);
    };
  });
  wrapProtoMethodOnce(unifyProto, 'SetAngularTolerance', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (isKernelProfilerEnabled() && isObject(this)) {
        const meta = getOrCreateBuilderMeta(this, 'OCCT_UNIFY_SAME_DOMAIN', 'ShapeUpgrade_UnifySameDomain.Build');
        meta.params.angularTol = toPrimitive(args[0]);
      }
      return orig.apply(this, args);
    };
  });
  wrapProtoMethodOnce(unifyProto, 'SetSafeInputMode', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (isKernelProfilerEnabled() && isObject(this)) {
        const meta = getOrCreateBuilderMeta(this, 'OCCT_UNIFY_SAME_DOMAIN', 'ShapeUpgrade_UnifySameDomain.Build');
        meta.params.safeInputMode = Boolean(args[0]);
      }
      return orig.apply(this, args);
    };
  });
  wrapProtoMethodOnce(unifyProto, 'AllowInternalEdges', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (isKernelProfilerEnabled() && isObject(this)) {
        const meta = getOrCreateBuilderMeta(this, 'OCCT_UNIFY_SAME_DOMAIN', 'ShapeUpgrade_UnifySameDomain.Build');
        meta.params.allowInternalEdges = Boolean(args[0]);
      }
      return orig.apply(this, args);
    };
  });
  wrapBuilderBuildMethod(ocRecord, 'ShapeUpgrade_UnifySameDomain', 'OCCT_UNIFY_SAME_DOMAIN', 'ShapeUpgrade_UnifySameDomain.Build');
  wrapBuilderShapeMethod(ocRecord, 'ShapeUpgrade_UnifySameDomain');

  // 9. ShapeFix_Shape
  wrapCtorAsTagger(
    ocRecord,
    'ShapeFix_Shape_2',
    'OCCT_SHAPE_FIX',
    'ShapeFix_Shape.Perform',
    (args) => ({ baseShapes: collectShapeRefs([args[0]]) })
  );
  wrapCtorAsTagger(ocRecord, 'ShapeFix_Shape_1', 'OCCT_SHAPE_FIX', 'ShapeFix_Shape.Perform');
  wrapBuilderBuildMethod(ocRecord, 'ShapeFix_Shape', 'OCCT_SHAPE_FIX', 'ShapeFix_Shape.Perform', 'Perform');
  wrapBuilderShapeMethod(ocRecord, 'ShapeFix_Shape');

  // 10. ThickSolid / OffsetShape / Sewing / Fillet / Chamfer / Primitives / Extrema / BBox / Clean / STEP
  const thickProto = getProto(ocRecord, 'BRepOffsetAPI_MakeThickSolid');
  wrapProtoMethodOnce(thickProto, 'MakeThickSolidByJoin', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (!isKernelProfilerEnabled() || !isObject(this)) {
        return orig.apply(this, args);
      }
      const meta = getOrCreateBuilderMeta(this, 'OCCT_THICK_SOLID', 'BRepOffsetAPI_MakeThickSolid.MakeThickSolidByJoin');
      const inputShapes = collectShapeRefs([args[0]]);
      meta.baseShapes = inputShapes;
      const tol = typeof args[3] === 'number' && Number.isFinite(args[3]) ? args[3] : null;
      return getKernelProfiler().withSpan(
        {
          layer: 'OCCT_API',
          operation: 'BRepOffsetAPI_MakeThickSolid.MakeThickSolidByJoin',
          opType: 'OCCT_THICK_SOLID',
          callerSource: getCurrentCaller(),
          ...(inputShapes.length > 0 ? { inputShapes } : {}),
          params: { offset: toPrimitive(args[2]), tol },
          tolerance: tol,
        },
        (spanId) => {
          meta.lastSpanId = spanId;
          return orig.apply(this, args);
        }
      );
    };
  });

  const offsetProto = getProto(ocRecord, 'BRepOffsetAPI_MakeOffsetShape');
  wrapProtoMethodOnce(offsetProto, 'PerformByJoin', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (!isKernelProfilerEnabled() || !isObject(this)) {
        return orig.apply(this, args);
      }
      const meta = getOrCreateBuilderMeta(this, 'OCCT_OFFSET_SHAPE', 'BRepOffsetAPI_MakeOffsetShape.PerformByJoin');
      const inputShapes = collectShapeRefs([args[0]]);
      meta.baseShapes = inputShapes;
      const tol = typeof args[2] === 'number' && Number.isFinite(args[2]) ? args[2] : null;
      return getKernelProfiler().withSpan(
        {
          layer: 'OCCT_API',
          operation: 'BRepOffsetAPI_MakeOffsetShape.PerformByJoin',
          opType: 'OCCT_OFFSET_SHAPE',
          callerSource: getCurrentCaller(),
          ...(inputShapes.length > 0 ? { inputShapes } : {}),
          params: { offset: toPrimitive(args[1]), tol },
          tolerance: tol,
        },
        (spanId) => {
          meta.lastSpanId = spanId;
          return orig.apply(this, args);
        }
      );
    };
  });

  wrapCtorAsTagger(
    ocRecord,
    'BRepBuilderAPI_Sewing',
    'OCCT_SEWING',
    'BRepBuilderAPI_Sewing.Perform',
    (args) => ({
      tolerance: typeof args[0] === 'number' && Number.isFinite(args[0]) ? args[0] : null,
      params: { tolerance: toPrimitive(args[0]) },
    })
  );
  wrapBuilderBuildMethod(ocRecord, 'BRepBuilderAPI_Sewing', 'OCCT_SEWING', 'BRepBuilderAPI_Sewing.Perform', 'Perform');

  wrapCtorAsTagger(
    ocRecord,
    'BRepFilletAPI_MakeFillet',
    'OCCT_FILLET',
    'BRepFilletAPI_MakeFillet.Build',
    (args) => ({ baseShapes: collectShapeRefs([args[0]]) })
  );
  wrapCtorAsTagger(
    ocRecord,
    'BRepFilletAPI_MakeChamfer',
    'OCCT_CHAMFER',
    'BRepFilletAPI_MakeChamfer.Build',
    (args) => ({ baseShapes: collectShapeRefs([args[0]]) })
  );

  wrapCtorWithSpan(ocRecord, 'BRepPrimAPI_MakePrism_1', 'OCCT_PRISM', 'BRepPrimAPI_MakePrism_1', (args) => ({
    inputShapes: collectShapeRefs([args[0]]),
    params: { copy: args.length >= 3 ? Boolean(args[2]) : false },
    tagAsBuilder: true,
  }));
  wrapCtorWithSpan(ocRecord, 'BRepPrimAPI_MakeRevol_1', 'OCCT_REVOL', 'BRepPrimAPI_MakeRevol_1', (args) => ({
    inputShapes: collectShapeRefs([args[0]]),
    params: { angle: toPrimitive(args[2]), copy: args.length >= 4 ? Boolean(args[3]) : false },
    tagAsBuilder: true,
  }));
  wrapCtorWithSpan(ocRecord, 'BRepPrimAPI_MakeBox_2', 'OCCT_BOX', 'BRepPrimAPI_MakeBox_2', (args) => ({
    params: { dx: toPrimitive(args[0]), dy: toPrimitive(args[1]), dz: toPrimitive(args[2]) },
    tagAsBuilder: true,
  }));
  wrapCtorWithSpan(ocRecord, 'BRepPrimAPI_MakeBox_3', 'OCCT_BOX', 'BRepPrimAPI_MakeBox_3', () => ({
    tagAsBuilder: true,
  }));

  wrapCtorWithSpan(
    ocRecord,
    'BRepExtrema_DistShapeShape_2',
    'OCCT_DIST_SHAPE_SHAPE',
    'BRepExtrema_DistShapeShape_2',
    (args) => ({
      inputShapes: collectShapeRefs([args[0], args[1]]),
      tagAsBuilder: true,
    })
  );
  wrapBuilderBuildMethod(
    ocRecord,
    'BRepExtrema_DistShapeShape',
    'OCCT_DIST_SHAPE_SHAPE',
    'BRepExtrema_DistShapeShape.Perform',
    'Perform'
  );

  wrapStaticMethod(ocRecord, 'BRepBndLib', 'Add', 'OCCT_BBOX', 'BRepBndLib.Add', (args) => ({
    inputShapes: collectShapeRefs([args[0]]),
    params: { useTriangulation: args.length >= 3 ? Boolean(args[2]) : false },
  }));
  wrapStaticMethod(ocRecord, 'BRepBndLib', 'AddOptimal', 'OCCT_BBOX', 'BRepBndLib.AddOptimal', (args) => ({
    inputShapes: collectShapeRefs([args[0]]),
    params: {
      useTriangulation: args.length >= 3 ? Boolean(args[2]) : false,
      useShapeTolerance: args.length >= 4 ? Boolean(args[3]) : false,
    },
  }));
  wrapStaticMethod(
    ocRecord,
    'BRepTools',
    'Clean',
    'OCCT_CLEAN_TRIANGULATION',
    'BRepTools.Clean',
    (args) => ({
      inputShapes: collectShapeRefs([args[0]]),
      params: { force: args.length >= 2 ? Boolean(args[1]) : true },
    })
  );

  const stepWriterProto = getProto(ocRecord, 'STEPControl_Writer');
  wrapProtoMethodOnce(stepWriterProto, 'Transfer', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (!isKernelProfilerEnabled()) return orig.apply(this, args);
      return getKernelProfiler().withSpan(
        {
          layer: 'OCCT_API',
          operation: 'STEPControl_Writer.Transfer',
          opType: 'OCCT_STEP_WRITE',
          callerSource: getCurrentCaller(),
          inputShapes: collectShapeRefs([args[0]]),
        },
        () => orig.apply(this, args)
      );
    };
  });
  wrapProtoMethodOnce(stepWriterProto, 'Write', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (!isKernelProfilerEnabled()) return orig.apply(this, args);
      return getKernelProfiler().withSpan(
        {
          layer: 'OCCT_API',
          operation: 'STEPControl_Writer.Write',
          opType: 'OCCT_STEP_WRITE',
          callerSource: getCurrentCaller(),
        },
        () => orig.apply(this, args)
      );
    };
  });

  const stepReaderProto = getProto(ocRecord, 'STEPControl_Reader');
  wrapProtoMethodOnce(stepReaderProto, 'ReadFile', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (!isKernelProfilerEnabled()) return orig.apply(this, args);
      return getKernelProfiler().withSpan(
        {
          layer: 'OCCT_API',
          operation: 'STEPControl_Reader.ReadFile',
          opType: 'OCCT_STEP_READ',
          callerSource: getCurrentCaller(),
        },
        () => orig.apply(this, args)
      );
    };
  });
  wrapProtoMethodOnce(stepReaderProto, 'TransferRoots', false, (orig) => {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (!isKernelProfilerEnabled()) return orig.apply(this, args);
      return getKernelProfiler().withSpan(
        {
          layer: 'OCCT_API',
          operation: 'STEPControl_Reader.TransferRoots',
          opType: 'OCCT_STEP_READ',
          callerSource: getCurrentCaller(),
        },
        () => orig.apply(this, args)
      );
    };
  });
}
