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

type ProgressArg = Message_ProgressRange | Handle_Message_ProgressIndicator;

type DynamicFunction = ((...args: unknown[]) => unknown) & { argCount?: number };
type DynamicRecord = Record<string, unknown>;
type CtorFunction = (new (...args: unknown[]) => object) & DynamicRecord;

const patchedInstances = new WeakSet<object>();

export function createProgressRange(
  oc: OpenCascadeInstance,
  scope: OCCTScope
): ProgressArg | undefined {
  if (typeof oc.Message_ProgressRange_1 === 'function') {
    return scope.track(new oc.Message_ProgressRange_1());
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
    typeof oc.Message_ProgressRange_1 === 'function' ||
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
    typeof oc.Message_ProgressRange_1 === 'function' ||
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
  if (typeof oc.Message_ProgressRange_1 === 'function' || (typeof ctor.argCount === 'number' && ctor.argCount >= 3)) {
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
  const RangeCtor = ocRecord.Message_ProgressRange_1 as (new () => Deletable) | undefined;
  if (typeof RangeCtor !== 'function') {
    throw new Error('Missing Message_ProgressRange_1 in OCCT 7.6+ compat wrapper');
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
  proto[methodName] = function (this: unknown, ...args: unknown[]): unknown {
    if (args.length >= expectedArgCount && args[expectedArgCount - 1] !== undefined && args[expectedArgCount - 1] !== null) {
      return orig.apply(this, args);
    }
    return withTempProgress(ocRecord, (range) => orig.apply(this, buildArgs(args, range)));
  };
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

/**
 * 為 OCCT 7.6+ WASM 實例安裝向下相容簽章包裝（Idempotent）。
 * 讓現有測試與深層呼叫點無需修改既有參數數量即可正確執行且不洩漏 C++ 物件。
 */
export function installOCCT76CompatLayer(oc: OpenCascadeInstance): void {
  if (!oc || typeof oc !== 'object' || patchedInstances.has(oc)) {
    return;
  }
  const ocRecord = oc as unknown as DynamicRecord;
  // 僅對 OCCT 7.6+（具 Message_ProgressRange_1 且無舊版 Handle_Message_ProgressIndicator_1）啟用
  if (typeof ocRecord.Message_ProgressRange_1 !== 'function') {
    return;
  }
  patchedInstances.add(oc);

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
  const bcheck = ocRecord.BRepCheck_Analyzer as CtorFunction | undefined;
  if (typeof bcheck === 'function') {
    ocRecord.BRepCheck_Analyzer = new Proxy(bcheck, {
      construct(target, argList, newTarget) {
        const s = argList[0];
        const gc = argList.length >= 2 ? argList[1] : true;
        const parallel = argList.length >= 3 ? argList[2] : false;
        return Reflect.construct(target, [s, gc, parallel], newTarget);
      },
    });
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
}
