/**
 * OpenCASCADE.js WASM C++ 綁定型別定義
 * 依據 docs/ARCHITECTURE_MAPPING.md 第 4 節與第 5 節之標頭檔簽章定義
 * 嚴格模式：禁止使用 any
 */

import { Deletable } from '../workers/cad/OCCTScope';

export interface TopoDS_Shape extends Deletable {
  ShapeType(): number;
  Orientation(): number;
  Orientation_1?(): { value: number } | number;
  Orientation_2?(ori: unknown): void;
  IsNull(): boolean;
  IsSame?(other: TopoDS_Shape): boolean;
  IsEqual?(other: TopoDS_Shape): boolean;
  IsPartner?(other: TopoDS_Shape): boolean;
  HashCode?(upper: number): number;
  Reverse?(): void;
  Reversed?(): TopoDS_Shape;
  Located?(loc: TopLoc_Location, raiseExc?: boolean): TopoDS_Shape;
  Located_1?(loc: TopLoc_Location): TopoDS_Shape;
  Moved?(loc: TopLoc_Location, raiseExc?: boolean): TopoDS_Shape;
  Moved_1?(loc: TopLoc_Location): TopoDS_Shape;
  Location_1?(): TopLoc_Location;
}

export interface TopoDS_Solid extends TopoDS_Shape {}
export interface TopoDS_Shell extends TopoDS_Shape {
  Closed_1?(): boolean;
}
export interface TopoDS_Face extends TopoDS_Shape {}
export interface TopoDS_Wire extends TopoDS_Shape {}
export interface TopoDS_Edge extends TopoDS_Shape {}
export interface TopoDS_Vertex extends TopoDS_Shape {}
export interface TopoDS_Compound extends TopoDS_Shape {}

export interface gp_Pnt extends Deletable {
  X(): number;
  Y(): number;
  Z(): number;
  SetX(x: number): void;
  SetY(y: number): void;
  SetZ(z: number): void;
  Distance?(other: gp_Pnt): number;
  Transformed(trsf: gp_Trsf): gp_Pnt;
}

export interface gp_Pnt2d extends Deletable {
  X(): number;
  Y(): number;
  SetX(x: number): void;
  SetY(y: number): void;
}

export interface gp_Dir2d extends Deletable {
  X(): number;
  Y(): number;
}

export interface gp_Vec extends Deletable {
  X(): number;
  Y(): number;
  Z(): number;
  Magnitude(): number;
}

export interface gp_Dir extends Deletable {
  X(): number;
  Y(): number;
  Z(): number;
  Transformed?(trsf: gp_Trsf): gp_Dir;
}

export interface gp_Ax1 extends Deletable {
  Direction(): gp_Dir;
  Location(): gp_Pnt;
}

export interface gp_Ax2 extends Deletable {
  Direction(): gp_Dir;
  Location(): gp_Pnt;
  XDirection(): gp_Dir;
  YDirection(): gp_Dir;
}

export interface gp_Ax3 extends Deletable {
  Direction(): gp_Dir;
  Location(): gp_Pnt;
  XDirection(): gp_Dir;
  YDirection(): gp_Dir;
  Direct?(): boolean;
}

export interface gp_Cylinder extends Deletable {
  Axis(): gp_Ax1;
  XAxis?(): gp_Ax1;
  YAxis?(): gp_Ax1;
  Location(): gp_Pnt;
  Position(): gp_Ax3;
  Radius(): number;
}

export interface Geom_CylindricalSurface extends Deletable {
  Value?(U: number, V: number): gp_Pnt;
}

export interface gp_Cone extends Deletable {
  Axis(): gp_Ax1;
  Apex(): gp_Pnt;
  Location(): gp_Pnt;
  Position(): gp_Ax3;
  RefRadius(): number;
  SemiAngle(): number;
}

export interface gp_Pln extends Deletable {
  Position(): gp_Ax3;
  Location(): gp_Pnt;
  Axis(): gp_Ax1;
  Distance_1?(p: gp_Pnt): number;
}

export interface gp_Torus extends Deletable {
  Axis(): gp_Ax1;
  MajorRadius(): number;
  MinorRadius(): number;
}

export interface gp_Sphere extends Deletable {
  Position(): gp_Ax3;
  Location(): gp_Pnt;
  Radius(): number;
}

export interface gp_Circ extends Deletable {
  Radius(): number;
  Location(): gp_Pnt;
  Axis(): gp_Ax1;
  Position(): gp_Ax2;
}

export interface gp_Elips extends Deletable {
  MajorRadius(): number;
  MinorRadius(): number;
  Location(): gp_Pnt;
  Axis(): gp_Ax1;
  Position(): gp_Ax2;
}

export interface gp_Hypr extends Deletable {
  MajorRadius(): number;
  MinorRadius(): number;
  Location(): gp_Pnt;
  Axis(): gp_Ax1;
  Position(): gp_Ax2;
}

export interface gp_Parab extends Deletable {
  Focal(): number;
  Location(): gp_Pnt;
  Axis(): gp_Ax1;
  Position(): gp_Ax2;
}

export interface Handle_Geom_Curve extends Deletable {
  IsNull(): boolean;
}

export interface Handle_Geom2d_Curve extends Deletable {
  IsNull(): boolean;
}

export interface Handle_Geom_Surface extends Deletable {
  IsNull(): boolean;
}

export interface GeomAPI_PointsToBSpline extends Deletable {
  IsDone(): boolean;
  Curve(): Handle_Geom_TrimmedCurve;
}

export interface Handle_Geom_TrimmedCurve extends Handle_Geom_Curve {
  get(): unknown;
}

export interface GC_MakeArcOfCircle extends Deletable {
  IsDone(): boolean;
  Value(): Handle_Geom_TrimmedCurve;
}

export interface GC_MakeArcOfEllipse extends Deletable {
  IsDone(): boolean;
  Value(): Handle_Geom_TrimmedCurve;
}

export interface GC_MakeArcOfHyperbola extends Deletable {
  IsDone(): boolean;
  Value(): Handle_Geom_TrimmedCurve;
}

export interface GC_MakeArcOfParabola extends Deletable {
  IsDone(): boolean;
  Value(): Handle_Geom_TrimmedCurve;
}

export interface TColgp_Array1OfPnt2d extends Deletable {
  SetValue(theIndex: number, theValue: gp_Pnt2d): void;
  Value(theIndex: number): gp_Pnt2d;
  Length(): number;
  Lower(): number;
  Upper(): number;
}

export interface TColgp_Array1OfPnt extends Deletable {
  SetValue(index: number, val: gp_Pnt): void;
  Value(index: number): gp_Pnt;
  Length(): number;
  Lower(): number;
  Upper(): number;
}

export interface TColStd_Array1OfReal extends Deletable {
  SetValue(index: number, val: number): void;
  Value(index: number): number;
  Length(): number;
  Lower(): number;
  Upper(): number;
}

export interface TColStd_Array1OfInteger extends Deletable {
  SetValue(index: number, val: number): void;
  Value(index: number): number;
  Length(): number;
  Lower(): number;
  Upper(): number;
}

export interface BRepBuilderAPI_MakeEdge extends Deletable {
  IsDone(): boolean;
  Edge(): TopoDS_Edge;
}

export interface BRepBuilderAPI_MakeWire extends Deletable {
  Add_1(edge: TopoDS_Edge): void;
  Add_2(wire: TopoDS_Wire): void;
  IsDone(): boolean;
  Wire(): TopoDS_Wire;
}

export interface BRepBuilderAPI_MakeFace extends Deletable {
  IsDone(): boolean;
  Face(): TopoDS_Face;
  Add(wire: TopoDS_Wire): void;
}

export interface BRepBuilderAPI_MakeVertex extends Deletable {
  IsDone(): boolean;
  Vertex(): TopoDS_Vertex;
  Shape(): TopoDS_Shape;
}

export interface BRepCheck_Analyzer extends Deletable {
  IsValid_1(shape: TopoDS_Shape): boolean;
  IsValid_2(): boolean;
}

export interface gp_Trsf extends Deletable {
  SetTranslation_1(vec: gp_Vec): void;
  SetRotation_1(axis: gp_Ax1, angleRad: number): void;
  SetScale_1(origin: gp_Pnt, scale: number): void;
  SetMirror_1?(point: gp_Pnt): void;
  SetMirror_2?(axis: gp_Ax1): void;
  SetMirror_3(axis2: gp_Ax2): void;
  Multiply?(other: gp_Trsf): void;
  PreMultiply?(other: gp_Trsf): void;
  SetValues?(
    a11: number, a12: number, a13: number, a14: number,
    a21: number, a22: number, a23: number, a24: number,
    a31: number, a32: number, a33: number, a34: number
  ): void;
  Value(row: number, col: number): number;
}

export interface TopLoc_Location extends Deletable {
  Transformation(): gp_Trsf;
  IsIdentity(): boolean;
}

export interface Poly_Triangle extends Partial<Deletable> {
  Value(index: number): number;
}

export interface Poly_Triangulation {
  NbNodes(): number;
  NbTriangles(): number;
  Node(index: number): gp_Pnt;
  Triangle(index: number): Poly_Triangle;
}

export interface TColgp_Array1OfDir extends Deletable {
  Value(index: number): gp_Dir;
  Length(): number;
  Lower(): number;
  Upper(): number;
}

export interface Poly_Connect extends Deletable {
  Triangulation?(): Handle_Poly_Triangulation;
}

export interface StdPrs_ToolTriangulatedShape_Static {
  Normal?(face: TopoDS_Face, pc: Poly_Connect, normals: TColgp_Array1OfDir): void;
  IsTriangulated?(shape: TopoDS_Shape): boolean;
  [key: string]: unknown;
}

export interface Handle_Poly_Triangulation extends Deletable {
  IsNull(): boolean;
  get(): Poly_Triangulation;
}

export interface TopExp_Explorer extends Deletable {
  More(): boolean;
  Next(): void;
  Current(): TopoDS_Shape;
}

export interface TopoDSCasting {
  Solid_1(shape: TopoDS_Shape): TopoDS_Solid;
  Shell_1(shape: TopoDS_Shape): TopoDS_Shell;
  Face_1(shape: TopoDS_Shape): TopoDS_Face;
  Wire_1(shape: TopoDS_Shape): TopoDS_Wire;
  Edge_1(shape: TopoDS_Shape): TopoDS_Edge;
  Vertex_1(shape: TopoDS_Shape): TopoDS_Vertex;
  Compound_1(shape: TopoDS_Shape): TopoDS_Compound;
}

export interface BRepAdaptor_Curve extends Deletable {
  FirstParameter(): number;
  LastParameter(): number;
  Value(param: number): gp_Pnt;
  D1?(u: number, p: gp_Pnt, v: gp_Vec): void;
  GetType(): { value: number };
  Circle?(): gp_Circ;
}

export interface BRepAdaptor_Surface extends Deletable {
  GetType(): { value: number };
  Plane(): gp_Pln;
  Cylinder?(): gp_Cylinder;
  Cone?(): gp_Cone;
  Torus?(): gp_Torus;
  Sphere?(): gp_Sphere;
  FirstUParameter?(): number;
  LastUParameter?(): number;
  FirstVParameter?(): number;
  LastVParameter?(): number;
  Value?(u: number, v: number): gp_Pnt;
  D0?(u: number, v: number, p: gp_Pnt): void;
  D1?(u: number, v: number, p: gp_Pnt, d1u: gp_Vec, d1v: gp_Vec): void;
}

export interface BRepPrimAPI_MakePrism extends Deletable {
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface BRepPrimAPI_MakeRevol extends Deletable {
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface BRepOffsetAPI_MakePipe extends Deletable {
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
  FirstShape?(): TopoDS_Shape;
  LastShape?(): TopoDS_Shape;
}

export interface BRepOffsetAPI_MakePipeShell extends Deletable {
  SetMode_1(isFrenet: boolean): void;
  SetMode_2(axe: gp_Ax2): void;
  SetMode_3(biNormal: gp_Dir): void;
  SetMode_4?(spineSupport: TopoDS_Shape): void;
  SetMode_5(spineSupport: TopoDS_Shape, curvilinearEquivalence: boolean, keepContact: unknown): void;
  SetDiscreteMode?(): void;
  SetTransitionMode(mode: unknown): void;
  SetTolerance?(tol3d: number, boundTol: number, tolAngular: number): void;
  SetForceApproxC1?(forceApproxC1: boolean): void;
  Add_1(profile: TopoDS_Shape, withContact: boolean, withCorrection: boolean): void;
  IsReady(): boolean;
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  MakeSolid(): boolean;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
  FirstShape?(): TopoDS_Shape;
  LastShape?(): TopoDS_Shape;
}

export interface BRepOffsetAPI_ThruSections extends Deletable {
  Init(isSolid?: boolean, ruled?: boolean, pres3d?: number): void;
  AddWire(wire: TopoDS_Wire): void;
  AddVertex(aVertex: TopoDS_Vertex): void;
  CheckCompatibility(check?: boolean): void;
  SetSmoothing(useSmoothing: boolean): void;
  SetMaxDegree(maxDeg: number): void;
  SetParType?(parType: unknown): void;
  SetContinuity?(continuity: unknown): void;
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
  FirstShape?(): TopoDS_Shape;
  LastShape?(): TopoDS_Shape;
}

export interface BRepClass3d_SolidClassifier extends Deletable {
  Perform(p: gp_Pnt, tol: number): void;
  PerformInfinitePoint(tol: number): void;
  State(): { value: number };
}

export interface BRepExtrema_DistShapeShape extends Deletable {
  Perform?(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): boolean;
  IsDone(): boolean;
  Value(): number;
  PointOnShape1?(N: number): gp_Pnt;
  PointOnShape2?(N: number): gp_Pnt;
}

export interface BRepPrimAPI_MakeCone extends Deletable {
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface BRepPrimAPI_MakeCylinder extends Deletable {
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface ShapeUpgrade_UnifySameDomain extends Deletable {
  SetLinearTolerance(tol: number): void;
  SetAngularTolerance(tol: number): void;
  SetSafeInputMode?(theValue: boolean): void;
  AllowInternalEdges?(theValue: boolean): void;
  KeepShape?(theShape: TopoDS_Shape): void;
  Build(): void;
  Shape(): TopoDS_Shape;
}

export interface BRepAlgoAPI_BatchOptions {
  SetArguments?(args: TopTools_ListOfShape): void;
  SetTools?(tools: TopTools_ListOfShape): void;
  SetNonDestructive?(theFlag: boolean): void;
  NonDestructive?(): boolean;
  SetFuzzyValue?(theValue: number): void;
  FuzzyValue?(): number;
  SetUseOBB?(theFlag: boolean): void;
  UseOBB?(): boolean;
  SetGlue?(theGlue: unknown): void;
  Glue?(): unknown;
  SetToFillHistory?(theHist: boolean): void;
  SimplifyResult?(unifyEdges?: boolean, unifyFaces?: boolean, angularTol?: number): void;
}

export interface BRepAlgoAPI_BooleanOperation extends Deletable, BRepAlgoAPI_BatchOptions {
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface BRepAlgoAPI_Fuse extends BRepAlgoAPI_BooleanOperation {}
export interface BRepAlgoAPI_Cut extends BRepAlgoAPI_BooleanOperation {}
export interface BRepAlgoAPI_Common extends BRepAlgoAPI_BooleanOperation {}

export interface BRepBuilderAPI_Transform extends Deletable {
  Shape(): TopoDS_Shape;
}

export interface BRepOffsetAPI_DraftAngle extends Deletable {
  Init?(shape: TopoDS_Shape): void;
  Add(face: TopoDS_Face, direction: gp_Dir, angleRad: number, neutralPlane: gp_Pln, flag?: boolean): void;
  AddDone?(): boolean;
  Remove?(face: TopoDS_Face): void;
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface BRepFeat_SplitShape extends Deletable {
  Init(S: TopoDS_Shape): void;
  SetCheckInterior(ToCheckInterior: boolean): void;
  Add_2(W: TopoDS_Wire, F: TopoDS_Face): void;
  Add_3(E: TopoDS_Edge, F: TopoDS_Face): void;
  Add_4?(Comp: TopoDS_Compound, F: TopoDS_Face): void;
  Add_5?(E: TopoDS_Edge, EOn: TopoDS_Edge): void;
  DirectLeft?(): TopTools_ListOfShape;
  Left?(): TopTools_ListOfShape;
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
  Modified?(F: TopoDS_Shape): TopTools_ListOfShape;
}

export interface BRepProj_Projection extends Deletable {
  IsDone(): boolean;
  Init(): void;
  More(): boolean;
  Next(): void;
  Current(): TopoDS_Wire;
  Shape(): TopoDS_Shape;
}

export interface BRepAlgoAPI_Section extends Deletable {
  ComputePCurveOn1?(B: boolean): void;
  ComputePCurveOn2?(B: boolean): void;
  Approximation?(B: boolean): void;
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface BRepFilletAPI_MakeFillet extends Deletable {
  Add_1?(edge: TopoDS_Edge): void;
  Add_2(radius: number, edge: TopoDS_Edge): void;
  Add_3(r1: number, r2: number, edge: TopoDS_Edge): void;
  Add_5(uAndRArray: TColgp_Array1OfPnt2d, edge: TopoDS_Edge): void;
  SetParams?(
    tang: number,
    tolesp: number,
    tol2d: number,
    tolapp3d: number,
    tol2d2: number,
    fleche: number
  ): void;
  SetContinuity(internalContinuity: unknown, angularTolerance: number): void;
  GetBounds(ic: number, e: TopoDS_Edge): unknown;
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
  NbContours?(): number;
  Length?(ic: number): number;
  FirstVertex?(ic: number): TopoDS_Vertex;
  LastVertex?(ic: number): TopoDS_Vertex;
  Simulate?(ic: number): void;
  StripeStatus?(ic: number): { value: number };
  NbComputedSurfaces?(ic: number): number;
  ComputedSurface?(ic: number, is: number): Handle_Geom_Surface;
  NbFaultyContours?(): number;
  FaultyContour?(i: number): number;
  NbFaultyVertices?(): number;
  FaultyVertex?(iv: number): TopoDS_Vertex;
  HasResult?(): boolean;
  BadShape?(): TopoDS_Shape;
}

export interface BRepFilletAPI_MakeChamfer extends Deletable {
  Add_2(dis: number, edge: TopoDS_Edge): void;
  Add_3(dis1: number, dis2: number, edge: TopoDS_Edge, face: TopoDS_Face): void;
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface TopTools_ListOfShape extends Deletable {
  Append_1(shape: TopoDS_Shape): void;
  Clear?(): void;
  Extent?(): number;
}

export interface BRepOffsetAPI_MakeThickSolid extends Deletable {
  MakeThickSolidByJoin(
    baseShape: TopoDS_Shape,
    closingFaces: TopTools_ListOfShape,
    offset: number,
    tol: number,
    mode?: unknown,
    intersection?: boolean,
    selfInter?: boolean,
    joinType?: unknown,
    removeIntEdges?: boolean,
    theRange?: Message_ProgressRange | Handle_Message_ProgressIndicator
  ): void;
  MakeThickSolidBySimple(S: TopoDS_Shape, OffsetValue: number): void;
  Build?(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface BRepOffsetAPI_MakeOffset extends Deletable {
  Perform(offset: number, alt?: number): void;
  Build?(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface BRepAlgoAPI_Defeaturing extends Deletable {
  SetShape(shape: TopoDS_Shape): void;
  AddFaceToRemove(face: TopoDS_Face): void;
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface BRepOffsetAPI_MakeOffsetShape extends Deletable {
  PerformByJoin(
    baseShape: TopoDS_Shape,
    offset: number,
    tol: number,
    mode?: unknown,
    intersection?: boolean,
    selfInter?: boolean,
    joinType?: unknown,
    removeIntEdges?: boolean,
    theRange?: Message_ProgressRange | Handle_Message_ProgressIndicator
  ): void;
  PerformBySimple?(baseShape: TopoDS_Shape, offsetValue: number): void;
  Build?(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface BRepOffsetAPI_MakeFilling extends Deletable {
  Add_1(Constr: TopoDS_Edge, Order: unknown, IsBound?: boolean): number;
  Add_2(
    Constr: TopoDS_Edge,
    Support: TopoDS_Face,
    Order: unknown,
    IsBound?: boolean
  ): number;
  Add_3?(Support: TopoDS_Face, Order: unknown): number;
  Add_4(Point: gp_Pnt): number;
  Add_5?(U: number, V: number, Support: TopoDS_Face, Order: unknown): number;
  LoadInitSurface?(Surf: TopoDS_Face): void;
  Build(): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
}

export interface Handle_Geom_BSplineCurve extends Handle_Geom_Curve {
  get(): unknown;
}

export interface GeomFill_BSplineCurves extends Deletable {
  Init_1(
    C1: Handle_Geom_BSplineCurve,
    C2: Handle_Geom_BSplineCurve,
    C3: Handle_Geom_BSplineCurve,
    C4: Handle_Geom_BSplineCurve,
    Type: unknown
  ): void;
  Init_2(
    C1: Handle_Geom_BSplineCurve,
    C2: Handle_Geom_BSplineCurve,
    C3: Handle_Geom_BSplineCurve,
    Type: unknown
  ): void;
  Init_3(C1: Handle_Geom_BSplineCurve, C2: Handle_Geom_BSplineCurve, Type: unknown): void;
  Surface(): { get(): unknown; delete?(): void };
}

export interface BRepBuilderAPI_Copy extends Deletable {
  Perform(S: TopoDS_Shape, copyGeom?: boolean, copyMesh?: boolean): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
  ModifiedShape?(S: TopoDS_Shape): TopoDS_Shape;
}

export interface Handle_Message_ProgressIndicator extends Deletable {}

export interface Message_ProgressRange extends Deletable {
  UserBreak?(): boolean;
  More?(): boolean;
  IsActive?(): boolean;
  Close?(): void;
}

export interface FwcBooleanResult extends Deletable {
  IsOk(): boolean;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
  ErrorMessage(): string;
}

export interface FwcBinaryBuffer extends Deletable {
  Resize(byteLength: number): void;
  ByteLength(): number;
  DataPtr(): number;
  IsEmpty(): boolean;
}

export interface FwcShellPreflightReport extends Deletable {
  CanProceed(): boolean;
  SolidCount(): number;
  ShellCount(): number;
  FaceCount(): number;
  EdgeCount(): number;
  RiskFlags(): number;
  PreflightMs(): number;
  ConflictFaceIndicesCsv(): string;
  SummaryJson(): string;
  ErrorMessage(): string;
}

export interface FwcShellResult extends Deletable {
  IsOk(): boolean;
  TimedOut(): boolean;
  StatusCode(): number;
  RiskFlags(): number;
  TotalMs(): number;
  Shape(): TopoDS_Shape;
  BinResult(): FwcBinaryBuffer;
  PreflightJson(): string;
  TimingsJson(): string;
  ErrorMessage(): string;
}

export interface FwcCapResult extends Deletable {
  IsOk(): boolean;
  TierUsed(): number;
  ElapsedMs(): number;
  CapFaces(): TopTools_ListOfShape;
  ErrorMessage(): string;
}

export interface FwcShapeDiagResult extends Deletable {
  IsOk(): boolean;
  StatusCode(): number;
  IsValid(): boolean;
  DiagnosticsJson(): string;
  ErrorMessage(): string;
}

export interface FwcKernelFacade_Static {
  OcctVersion(): string;
  FuzzyBoolean(
    opKind: number,
    baseShape: TopoDS_Shape,
    toolShape: TopoDS_Shape,
    fuzzyValue: number,
    useOBB: boolean,
    nonDestructive: boolean,
    simplifyResult: boolean
  ): FwcBooleanResult;
  CopyWithoutMesh(src: TopoDS_Shape, copyGeom: boolean): TopoDS_Shape;
  SewShapes(shapes: TopTools_ListOfShape, tolerance: number, optionSewFaces: boolean): TopoDS_Shape;
  FixShape(src: TopoDS_Shape, precision: number, maxTol: number): TopoDS_Shape;
  ExtractIndexedSubShapes(shape: TopoDS_Shape, shapeType: number): TopTools_ListOfShape;
  WriteBRepToString(src: TopoDS_Shape): string;
  ReadBRepFromString(data: string): TopoDS_Shape;
  WriteBinShape?(src: TopoDS_Shape): FwcBinaryBuffer;
  ReadBinShape?(buf: FwcBinaryBuffer): TopoDS_Shape;
  ComputeFaceNormals(face: TopoDS_Face, outNormals: TColgp_Array1OfDir): boolean;
  PreflightShellSolid?(
    solid: TopoDS_Shape,
    openingFaceIndicesCsv: string,
    signedOffset: number,
    closingTol: number,
    deadlineMs: number
  ): FwcShellPreflightReport;
  NormalizeSolidForShell?(
    src: TopoDS_Shape,
    signedOffset: number,
    doAnalyticNorm: boolean,
    doDivideClosedFaces: boolean,
    analyticTol: number
  ): TopoDS_Shape;
  ShellSolidV2?(
    inputBin: FwcBinaryBuffer,
    openingFaceIndicesCsv: string,
    signedOffset: number,
    closingTol: number,
    deadlineMs: number,
    optionsBitmask: number
  ): FwcShellResult;
  ShellSolidV2Shape?(
    inputSolid: TopoDS_Shape,
    openingFaceIndicesCsv: string,
    signedOffset: number,
    closingTol: number,
    deadlineMs: number,
    optionsBitmask: number
  ): FwcShellResult;
  BuildNonPlanarCapFaces?(
    wire: TopoDS_Wire,
    extDist: number,
    tol: number,
    allowExtendedSkirt: boolean
  ): FwcCapResult;
  /** Sprint 2 (available after custom WASM rebuild) */
  OffsetShapeWithDeadline?(
    inputBuf: FwcBinaryBuffer,
    offsetValue: number,
    tolerance: number,
    mode: number,
    joinType: number,
    deadlineMs: number
  ): FwcShellResult;
  /** Sprint 2 (available after custom WASM rebuild) */
  BuildVolumeFromFaces?(
    facesBuf: FwcBinaryBuffer,
    refSolidBuf: FwcBinaryBuffer,
    fuzzyValue: number,
    deadlineMs: number,
    optionsBitmask: number
  ): FwcShellResult;
  /** Sprint 2 (available after custom WASM rebuild) */
  BuildOffsetCavityVolume?(
    solidBuf: FwcBinaryBuffer,
    faceOffsetsCsv: string,
    extendDistanceMm: number,
    fuzzyValue: number,
    deadlineMs: number,
    optionsBitmask: number
  ): FwcShellResult;
  /** Sprint 2 (available after custom WASM rebuild) */
  HealShellOrSolid?(
    inputBuf: FwcBinaryBuffer,
    tolerance: number,
    mode: number,
    deadlineMs: number
  ): FwcShellResult;
  /** Sprint 2 (available after custom WASM rebuild) */
  InspectShapeDiagnostics?(
    inputBuf: FwcBinaryBuffer,
    freeBoundTol: number
  ): FwcShapeDiagResult;
}

export interface BRepBuilderAPI_Sewing extends Deletable {
  Init(tolerance?: number, option1?: boolean, option2?: boolean, option3?: boolean, option4?: boolean): void;
  Add(shape: TopoDS_Shape): void;
  Perform(progress?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  SewedShape(): TopoDS_Shape;
  NbFreeEdges(): number;
  NbMultipleEdges?(): number;
  FreeEdge?(index: number): TopoDS_Edge;
  NbContiguousEdges?(): number;
}

export interface ShapeFix_Shape extends Deletable {
  Init?(shape: TopoDS_Shape): void;
  Perform(progress?: Message_ProgressRange | Handle_Message_ProgressIndicator): boolean;
  Shape(): TopoDS_Shape;
  SetPrecision?(prec: number): void;
  SetMinTolerance?(mintol: number): void;
  SetMaxTolerance?(maxtol: number): void;
}

export interface ShapeFix_ShapeTolerance extends Deletable {
  LimitTolerance(
    shape: TopoDS_Shape,
    tmin: number,
    tmax: number,
    styp?: unknown
  ): boolean;
  SetTolerance(shape: TopoDS_Shape, preci: number, styp?: unknown): void;
}

export interface ShapeFix_FixSmallFace extends Deletable {
  Init(shape: TopoDS_Shape): void;
  Perform(): void;
  FixShape(): TopoDS_Shape;
  Shape(): TopoDS_Shape;
  SetPrecision?(prec: number): void;
  SetMinTolerance?(mintol: number): void;
  SetMaxTolerance?(maxtol: number): void;
}

export interface ShapeFix_Face extends Deletable {
  FixMissingSeamMode?: number;
  FixOrientationMode?: number;
  Perform(): boolean;
  Face(): TopoDS_Face;
}

export interface ShapeAnalysis_Wire extends Deletable {
  Init_1?(wire: TopoDS_Wire, face: TopoDS_Face, precision: number): void;
  Load_1?(wire: TopoDS_Wire): void;
  SetFace?(face: TopoDS_Face): void;
  SetPrecision?(precision: number): void;
  Perform(): boolean;
  CheckOrder_1?(mode3d?: boolean): boolean;
  CheckConnected_1?(prec?: number): boolean;
  CheckClosed?(prec?: number): boolean;
  CheckSelfIntersection?(): boolean;
}

export interface ShapeFix_Wire extends Deletable {
  Init_1?(wire: TopoDS_Wire, face: TopoDS_Face, precision: number): void;
  Load_1?(wire: TopoDS_Wire): void;
  SetFace?(face: TopoDS_Face): void;
  SetPrecision?(precision: number): void;
  Perform(): boolean;
  FixReorder_1?(): boolean;
  FixConnected_1?(prec?: number): boolean;
  FixClosed?(prec?: number): boolean;
  Wire(): TopoDS_Wire;
  WireAPIMake?(): TopoDS_Wire;
}

export interface BRepTools_ReShape extends Deletable {
  Replace(shape: TopoDS_Shape, newshape: TopoDS_Shape): void;
  Apply(shape: TopoDS_Shape, until: number): TopoDS_Shape;
  Clear?(): void;
}

export interface BRepBuilderAPI_MakeSolid extends Deletable {
  Add?(S: TopoDS_Shell): void;
  IsDone(): boolean;
  Solid(): TopoDS_Solid;
  Shape(): TopoDS_Shape;
}

export interface BRepAlgoAPI_BuilderAlgo extends Deletable {
  SetArguments(args: TopTools_ListOfShape): void;
  Arguments(): TopTools_ListOfShape;
  SetNonDestructive(theFlag: boolean): void;
  NonDestructive(): boolean;
  SetGlue(theGlue: unknown): void;
  Glue(): unknown;
  SetCheckInverted(theCheck: boolean): void;
  CheckInverted(): boolean;
  Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
  SimplifyResult?(unifyEdges?: boolean, unifyFaces?: boolean, angularTol?: number): void;
  IsDone(): boolean;
  Shape(): TopoDS_Shape;
  Modified?(theS: TopoDS_Shape): TopTools_ListOfShape;
  Generated?(theS: TopoDS_Shape): TopTools_ListOfShape;
  IsDeleted?(theS: TopoDS_Shape): boolean;
  HasModified?(): boolean;
  HasGenerated?(): boolean;
  HasDeleted?(): boolean;
  SetToFillHistory?(theHistFlag: boolean): void;
  HasHistory?(): boolean;
  SectionEdges?(): TopTools_ListOfShape;
}

export interface BRepAlgoAPI_Splitter extends BRepAlgoAPI_BuilderAlgo {
  SetTools(tools: TopTools_ListOfShape): void;
  Tools(): TopTools_ListOfShape;
}

export interface Bnd_Box extends Deletable {
  SetVoid?(): void;
  GetXMin?(): number;
  GetXMax?(): number;
  GetYMin?(): number;
  GetYMax?(): number;
  GetZMin?(): number;
  GetZMax?(): number;
  IsVoid(): boolean;
  CornerMin(): gp_Pnt;
  CornerMax(): gp_Pnt;
  SquareExtent(): number;
}

export interface BRepBndLib_Static {
  Add(shape: TopoDS_Shape, box: Bnd_Box, useTriangulation?: boolean): void;
  AddOptimal?(
    shape: TopoDS_Shape,
    box: Bnd_Box,
    useTriangulation?: boolean,
    useShapeTolerance?: boolean
  ): void;
}

export interface GProp_GProps extends Deletable {
  Mass(): number;
  CentreOfMass(): gp_Pnt;
  MomentOfInertia?(Axis: gp_Ax1): number;
}

export interface BRepGProp_Static {
  VolumeProperties_1(
    shape: TopoDS_Shape,
    props: GProp_GProps,
    onlyClosed?: boolean,
    skipShared?: boolean,
    useTriangulation?: boolean
  ): number;
  VolumeProperties_2?(
    shape: TopoDS_Shape,
    props: GProp_GProps,
    eps: number,
    onlyClosed?: boolean,
    skipShared?: boolean
  ): number;
  SurfaceProperties_1(
    shape: TopoDS_Shape,
    props: GProp_GProps,
    skipShared?: boolean,
    useTriangulation?: boolean
  ): void;
  LinearProperties(
    shape: TopoDS_Shape,
    props: GProp_GProps,
    skipShared?: boolean,
    useTriangulation?: boolean
  ): void;
  [key: string]: unknown;
}

export interface BRepGProp_Face extends Deletable {
  Normal(U: number, V: number, P: gp_Pnt, VNor: gp_Vec): void;
}

export interface BRep_Builder extends Deletable {
  MakeCompound(compound: TopoDS_Compound): void;
  MakeShell?(shell: TopoDS_Shell): void;
  MakeSolid?(solid: TopoDS_Solid): void;
  MakeFace_2?(face: TopoDS_Face, surface: Handle_Geom_Surface, tol: number): void;
  Add(compound: TopoDS_Shape, shape: TopoDS_Shape): void;
}

export interface STEPControl_Reader extends Deletable {
  ReadFile(filename: string): number;
  TransferRoots(progress?: Message_ProgressRange | Handle_Message_ProgressIndicator): number;
  OneShape(): TopoDS_Shape;
  NbRootsForTransfer?(): number;
}

export interface STEPControl_Writer extends Deletable {
  Transfer(
    shape: TopoDS_Shape,
    modelType: number,
    compgraph?: boolean,
    progress?: Message_ProgressRange | Handle_Message_ProgressIndicator
  ): unknown;
  Write(filename: string): unknown;
}

export interface BRepTools_Static {
  Read_2(
    shape: TopoDS_Shape,
    filename: string,
    builder: BRep_Builder,
    progress?: Message_ProgressRange | Handle_Message_ProgressIndicator
  ): boolean;
  Write_1?(shape: TopoDS_Shape, filename: string): void;
  Write_2?(
    shape: TopoDS_Shape,
    filename: string,
    progress?: Message_ProgressRange | Handle_Message_ProgressIndicator
  ): boolean;
  Write_3?(
    shape: TopoDS_Shape,
    filename: string,
    progress?: Message_ProgressRange | Handle_Message_ProgressIndicator
  ): boolean;
  OuterWire?(face: TopoDS_Face): TopoDS_Wire;
  UVBounds_1?(F: TopoDS_Face, UMin: number, UMax: number, VMin: number, VMax: number): void;
  Clean?(shape: TopoDS_Shape, theForce?: boolean): void;
}

export interface BRepLib_Static {
  BuildCurve3d(
    edge: TopoDS_Edge,
    tolerance?: number,
    continuity?: unknown,
    maxDegree?: number,
    maxSegment?: number
  ): boolean;
  ExtendFace(
    theF: TopoDS_Face,
    theExtVal: number,
    theExtUMin: boolean,
    theExtUMax: boolean,
    theExtVMin: boolean,
    theExtVMax: boolean,
    theFExtended: TopoDS_Face
  ): void;
  OrientClosedSolid(solid: TopoDS_Solid): boolean;
}

export interface BRep_Tool_Static {
  Triangulation(
    face: TopoDS_Face,
    loc: TopLoc_Location,
    theMeshPurpose?: number
  ): Handle_Poly_Triangulation;
  Pnt(vertex: TopoDS_Vertex): gp_Pnt;
  Surface_2?(face: TopoDS_Face): Handle_Geom_Surface;
  IsClosed_2?(edge: TopoDS_Edge, face: TopoDS_Face): boolean;
  Degenerated?(edge: TopoDS_Edge): boolean;
  Tolerance_1?(face: TopoDS_Face): number;
  Tolerance_2?(edge: TopoDS_Edge): number;
  Tolerance_3?(vertex: TopoDS_Vertex): number;
  [key: string]: unknown;
}

export interface EmscriptenFS {
  writeFile(path: string, data: Uint8Array | string): void;
  readFile(path: string, opts?: { encoding?: 'binary' | 'utf8' }): Uint8Array;
  unlink(path: string): void;
  mkdir(path: string): void;
}

export interface OpenCascadeInstance {
  // 基礎幾何建構子
  gp_Pnt_1: new () => gp_Pnt;
  gp_Pnt_3: new (x: number, y: number, z: number) => gp_Pnt;
  gp_Pnt2d_3: new (x: number, y: number) => gp_Pnt2d;
  gp_Vec_1: new () => gp_Vec;
  gp_Vec_2: new (p1: gp_Pnt, p2: gp_Pnt) => gp_Vec;
  gp_Vec_4: new (x: number, y: number, z: number) => gp_Vec;
  gp_Dir_1: new () => gp_Dir;
  gp_Dir_2: new (v: gp_Vec) => gp_Dir;
  gp_Dir_4: new (x: number, y: number, z: number) => gp_Dir;
  gp_Dir2d_4: new (vx: number, vy: number) => gp_Dir2d;
  gp_Ax1_1: new () => gp_Ax1;
  gp_Ax1_2: new (pnt: gp_Pnt, dir: gp_Dir) => gp_Ax1;
  gp_Ax2_2: new (pnt: gp_Pnt, mainDir: gp_Dir, xDir: gp_Dir) => gp_Ax2;
  gp_Ax2_3: new (pnt: gp_Pnt, mainDir: gp_Dir) => gp_Ax2;
  gp_Ax3_1: new () => gp_Ax3;
  gp_Ax3_3: new (pnt: gp_Pnt, mainDir: gp_Dir, xDir: gp_Dir) => gp_Ax3;
  gp_Ax3_4: new (p: gp_Pnt, n: gp_Dir) => gp_Ax3;
  gp_Circ_2: new (ax2: gp_Ax2, radius: number) => gp_Circ;
  gp_Elips_2: new (ax2: gp_Ax2, majorRadius: number, minorRadius: number) => gp_Elips;
  gp_Hypr_2: new (ax2: gp_Ax2, majorRadius: number, minorRadius: number) => gp_Hypr;
  gp_Parab_2: new (ax2: gp_Ax2, focalLength: number) => gp_Parab;
  gp_Pln_1: new () => gp_Pln;
  gp_Pln_3: new (p: gp_Pnt, v: gp_Dir) => gp_Pln;
  gp_Trsf_1: new () => gp_Trsf;
  TopLoc_Location_1: new () => TopLoc_Location;
  TopLoc_Location_2: new (trsf: gp_Trsf) => TopLoc_Location;

  // 拓撲線框與面建立 API
  Handle_Geom_Curve_2: new (curve: unknown) => Handle_Geom_Curve;
  Handle_Geom2d_Curve_2: new (c: unknown) => Handle_Geom2d_Curve;
  Handle_Geom_Surface_2: new (s: unknown) => Handle_Geom_Surface;
  Geom_CylindricalSurface_1: new (A3: gp_Ax3, Radius: number) => Geom_CylindricalSurface;
  Geom_ConicalSurface_1: new (A3: gp_Ax3, Ang: number, Radius: number) => Deletable;
  Geom_OffsetSurface?: new (
    S: Handle_Geom_Surface,
    Offset: number,
    isNotCheckC0?: boolean
  ) => Deletable;
  Geom2d_Line_3: new (P: gp_Pnt2d, V: gp_Dir2d) => Deletable;
  Geom2d_BSplineCurve_1?: new (
    Poles: TColgp_Array1OfPnt2d,
    Knots: TColStd_Array1OfReal,
    Multiplicities: TColStd_Array1OfInteger,
    Degree: number,
    Periodic?: boolean
  ) => Deletable;
  Geom2d_BSplineCurve_2?: new (
    Poles: TColgp_Array1OfPnt2d,
    Weights: TColStd_Array1OfReal,
    Knots: TColStd_Array1OfReal,
    Multiplicities: TColStd_Array1OfInteger,
    Degree: number,
    Periodic?: boolean
  ) => Deletable;
  GeomAPI_PointsToBSpline_2: new (
    Points: TColgp_Array1OfPnt,
    DegMin: number,
    DegMax: number,
    Continuity: unknown,
    Tol3D: number
  ) => GeomAPI_PointsToBSpline;
  GC_MakeArcOfCircle_4: new (p1: gp_Pnt, p2: gp_Pnt, p3: gp_Pnt) => GC_MakeArcOfCircle;
  GC_MakeArcOfEllipse_1: new (elips: gp_Elips, alpha1: number, alpha2: number, sense?: boolean) => GC_MakeArcOfEllipse;
  GC_MakeArcOfHyperbola_1: new (hypr: gp_Hypr, alpha1: number, alpha2: number, sense?: boolean) => GC_MakeArcOfHyperbola;
  GC_MakeArcOfParabola_1: new (parab: gp_Parab, alpha1: number, alpha2: number, sense?: boolean) => GC_MakeArcOfParabola;
  TColgp_Array1OfPnt_2: new (lower: number, upper: number) => TColgp_Array1OfPnt;
  TColgp_Array1OfPnt2d_2: new (theLower: number, theUpper: number) => TColgp_Array1OfPnt2d;
  TColStd_Array1OfReal_2: new (lower: number, upper: number) => TColStd_Array1OfReal;
  TColStd_Array1OfInteger_2: new (lower: number, upper: number) => TColStd_Array1OfInteger;
  Geom_BSplineCurve_1: new (
    poles: TColgp_Array1OfPnt,
    knots: TColStd_Array1OfReal,
    mults: TColStd_Array1OfInteger,
    degree: number,
    periodic: boolean
  ) => unknown;
  Geom_BSplineCurve_2: new (
    poles: TColgp_Array1OfPnt,
    weights: TColStd_Array1OfReal,
    knots: TColStd_Array1OfReal,
    mults: TColStd_Array1OfInteger,
    degree: number,
    periodic: boolean,
    checkRational?: boolean
  ) => unknown;
  BRepBuilderAPI_MakeEdge_2: new (v1: TopoDS_Shape, v2: TopoDS_Shape) => BRepBuilderAPI_MakeEdge;
  BRepBuilderAPI_MakeEdge_3: new (p1: gp_Pnt, p2: gp_Pnt) => BRepBuilderAPI_MakeEdge;
  BRepBuilderAPI_MakeEdge_8: new (circ: gp_Circ) => BRepBuilderAPI_MakeEdge;
  BRepBuilderAPI_MakeEdge_9?: new (circ: gp_Circ, p1: number, p2: number) => BRepBuilderAPI_MakeEdge;
  BRepBuilderAPI_MakeEdge_12: new (elips: gp_Elips) => BRepBuilderAPI_MakeEdge;
  BRepBuilderAPI_MakeEdge_24: new (curve: Handle_Geom_Curve) => BRepBuilderAPI_MakeEdge;
  BRepBuilderAPI_MakeEdge_30?: new (
    L: Handle_Geom2d_Curve,
    S: Handle_Geom_Surface
  ) => BRepBuilderAPI_MakeEdge;
  BRepBuilderAPI_MakeEdge_31: new (
    L2d: Handle_Geom2d_Curve,
    S: Handle_Geom_Surface,
    p1: number,
    p2: number
  ) => BRepBuilderAPI_MakeEdge;
  BRepBuilderAPI_MakeWire_1: new () => BRepBuilderAPI_MakeWire;
  BRepBuilderAPI_MakeWire_2?: new (edge: TopoDS_Edge) => BRepBuilderAPI_MakeWire;
  BRepBuilderAPI_MakeFace_8?: new (S: Handle_Geom_Surface, TolDegen: number) => BRepBuilderAPI_MakeFace;
  BRepBuilderAPI_MakeFace_9?: new (
    P: gp_Pln,
    UMin: number,
    UMax: number,
    VMin: number,
    VMax: number
  ) => BRepBuilderAPI_MakeFace;
  BRepBuilderAPI_MakeFace_15: new (wire: TopoDS_Wire, onlyPlane?: boolean) => BRepBuilderAPI_MakeFace;
  BRepBuilderAPI_MakeFace_16?: new (
    P: gp_Pln,
    W: TopoDS_Wire,
    Inside?: boolean
  ) => BRepBuilderAPI_MakeFace;
  BRepBuilderAPI_MakeFace_17: new (face: TopoDS_Face, wire: TopoDS_Wire) => BRepBuilderAPI_MakeFace;
  BRepBuilderAPI_MakeFace_21?: new (
    S: Handle_Geom_Surface,
    W: TopoDS_Wire,
    Inside?: boolean
  ) => BRepBuilderAPI_MakeFace;
  BRepBuilderAPI_MakeFace_22: new (face: TopoDS_Face, wire: TopoDS_Wire) => BRepBuilderAPI_MakeFace;
  BRepBuilderAPI_MakeVertex: new (p: gp_Pnt) => BRepBuilderAPI_MakeVertex;
  BRepCheck_Analyzer: new (
    shape: TopoDS_Shape,
    geomControls?: boolean,
    isParallel?: boolean
  ) => BRepCheck_Analyzer;
  BRepExtrema_DistShapeShape_2?: new (
    S1: TopoDS_Shape,
    S2: TopoDS_Shape,
    F?: unknown,
    A?: unknown,
    range?: Message_ProgressRange | Handle_Message_ProgressIndicator
  ) => BRepExtrema_DistShapeShape;
  Extrema_ExtFlag?: {
    Extrema_ExtFlag_MIN?: unknown;
    Extrema_ExtFlag_MAX?: unknown;
    Extrema_ExtFlag_MINMAX?: unknown;
    [key: string]: unknown;
  };
  Extrema_ExtAlgo?: {
    Extrema_ExtAlgo_Grad?: unknown;
    Extrema_ExtAlgo_Tree?: unknown;
    [key: string]: unknown;
  };

  // 拓撲走訪與型別向下轉型
  TopExp_Explorer_2: new (shape: TopoDS_Shape, toFind: number, toAvoid: number) => TopExp_Explorer;
  TopoDS: TopoDSCasting;
  BRep_Tool: BRep_Tool_Static;
  BRepTools: BRepTools_Static;
  BRepTools_ReShape?: new () => BRepTools_ReShape;
  BRepLib: BRepLib_Static;
  BRep_Builder_1?: new () => BRep_Builder;
  BRep_Builder?: new () => BRep_Builder;
  TopoDS_Compound_1?: new () => TopoDS_Compound;
  TopoDS_Compound?: new () => TopoDS_Compound;
  TopoDS_Shape_1?: new () => TopoDS_Shape;
  TopoDS_Shape?: new () => TopoDS_Shape;
  TopoDS_Shell?: new () => TopoDS_Shell;
  TopoDS_Solid?: new () => TopoDS_Solid;
  TopoDS_Face?: new () => TopoDS_Face;
  Handle_Message_ProgressIndicator_1?: new () => Handle_Message_ProgressIndicator;
  Message_ProgressRange_1?: new () => Message_ProgressRange;
  FwcKernelFacade?: FwcKernelFacade_Static;
  FwcBinaryBuffer?: new () => FwcBinaryBuffer;
  FwcBinaryBuffer_1?: new () => FwcBinaryBuffer;
  BRepBuilderAPI_MakeSolid_1?: new () => BRepBuilderAPI_MakeSolid;
  BRepBuilderAPI_MakeSolid_3?: new (S: TopoDS_Shell) => BRepBuilderAPI_MakeSolid;
  BRepAlgoAPI_BuilderAlgo_1?: new () => BRepAlgoAPI_BuilderAlgo;
  BRepAlgoAPI_Splitter_1?: new () => BRepAlgoAPI_Splitter;
  BRepFeat_SplitShape_1?: new () => BRepFeat_SplitShape;
  BRepFeat_SplitShape_2?: new (S: TopoDS_Shape) => BRepFeat_SplitShape;
  BRepProj_Projection_1?: new (Wire: TopoDS_Shape, Shape: TopoDS_Shape, Dir: gp_Dir) => BRepProj_Projection;
  BRepAlgoAPI_Section_3?: new (S1: TopoDS_Shape, S2: TopoDS_Shape, PerformNow?: boolean) => BRepAlgoAPI_Section;
  STEPControl_Reader_1: new () => STEPControl_Reader;
  STEPControl_Writer_1: new () => STEPControl_Writer;

  // 檔案系統與枚舉
  FS: EmscriptenFS;

  // 網格細分與曲線計算
  BRepMesh_IncrementalMesh_2: new (
    shape: TopoDS_Shape,
    linDeflection: number,
    isRelative: boolean,
    angDeflection: number,
    inParallel: boolean
  ) => Deletable;
  BRepAdaptor_Curve_2: new (edge: TopoDS_Edge) => BRepAdaptor_Curve;
  BRepAdaptor_Surface_2: new (face: TopoDS_Face, restrict?: boolean) => BRepAdaptor_Surface;
  BRepPrimAPI_MakeBox_1: new (dx: number, dy: number, dz: number) => {
    Shape(): TopoDS_Shape;
    Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
    IsDone(): boolean;
    delete(): void;
  };
  BRepPrimAPI_MakeBox_2: new (
    a1: gp_Pnt | number,
    a2: number,
    a3: number,
    a4?: number
  ) => {
    Shape(): TopoDS_Shape;
    Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
    IsDone(): boolean;
    delete(): void;
  };
  BRepPrimAPI_MakeBox_3?: new (pnt: gp_Pnt, dx: number, dy: number, dz: number) => {
    Shape(): TopoDS_Shape;
    Build(range?: Message_ProgressRange | Handle_Message_ProgressIndicator): void;
    IsDone(): boolean;
    delete(): void;
  };
  BRepPrimAPI_MakeCylinder_1: new (r: number, h: number) => BRepPrimAPI_MakeCylinder;
  BRepPrimAPI_MakeCylinder_3?: new (axes: gp_Ax2, r: number, h: number) => BRepPrimAPI_MakeCylinder;
  BRepPrimAPI_MakeCone_1?: new (r1: number, r2: number, h: number) => BRepPrimAPI_MakeCone;
  BRepPrimAPI_MakeCone_3?: new (axes: gp_Ax2, r1: number, r2: number, h: number) => BRepPrimAPI_MakeCone;
  BRepPrimAPI_MakePrism_1: new (
    shape: TopoDS_Shape,
    vec: gp_Vec,
    copy?: boolean,
    canonize?: boolean
  ) => BRepPrimAPI_MakePrism;
  BRepPrimAPI_MakeRevol_1: new (
    shape: TopoDS_Shape,
    axis: gp_Ax1,
    angleRad: number,
    copy?: boolean
  ) => BRepPrimAPI_MakeRevol;
  BRepPrimAPI_MakeRevol_2: new (
    shape: TopoDS_Shape,
    axis: gp_Ax1,
    copy?: boolean
  ) => BRepPrimAPI_MakeRevol;
  BRepOffsetAPI_MakePipe_1: new (spine: TopoDS_Wire, profile: TopoDS_Shape) => BRepOffsetAPI_MakePipe;
  BRepOffsetAPI_MakePipe_2: new (
    spine: TopoDS_Wire,
    profile: TopoDS_Shape,
    mode: unknown,
    forceApproxC1: boolean
  ) => BRepOffsetAPI_MakePipe;
  BRepOffsetAPI_MakePipeShell: new (spine: TopoDS_Wire) => BRepOffsetAPI_MakePipeShell;
  BRepOffsetAPI_ThruSections: new (
    isSolid?: boolean,
    ruled?: boolean,
    pres3d?: number
  ) => BRepOffsetAPI_ThruSections;
  BRepClass3d_SolidClassifier_2?: new (solid: TopoDS_Shape) => BRepClass3d_SolidClassifier;
  BRepAlgoAPI_Fuse_1?: new () => BRepAlgoAPI_Fuse;
  BRepAlgoAPI_Cut_1?: new () => BRepAlgoAPI_Cut;
  BRepAlgoAPI_Common_1?: new () => BRepAlgoAPI_Common;
  BRepAlgoAPI_Fuse_3: new (
    s1: TopoDS_Shape,
    s2: TopoDS_Shape,
    range?: Message_ProgressRange | Handle_Message_ProgressIndicator
  ) => BRepAlgoAPI_Fuse;
  BRepAlgoAPI_Cut_3: new (
    s1: TopoDS_Shape,
    s2: TopoDS_Shape,
    range?: Message_ProgressRange | Handle_Message_ProgressIndicator
  ) => BRepAlgoAPI_Cut;
  BRepAlgoAPI_Common_3: new (
    s1: TopoDS_Shape,
    s2: TopoDS_Shape,
    range?: Message_ProgressRange | Handle_Message_ProgressIndicator
  ) => BRepAlgoAPI_Common;
  Poly_Connect_2?: new (triangulation: Handle_Poly_Triangulation) => Poly_Connect;
  TColgp_Array1OfDir_2?: new (lower: number, upper: number) => TColgp_Array1OfDir;
  StdPrs_ToolTriangulatedShape?: StdPrs_ToolTriangulatedShape_Static;
  ShapeUpgrade_UnifySameDomain_1?: new (
    shape: TopoDS_Shape,
    unifyEdges?: boolean,
    unifyFaces?: boolean,
    concatBSplines?: boolean
  ) => ShapeUpgrade_UnifySameDomain;
  ShapeUpgrade_UnifySameDomain_2?: new (
    shape: TopoDS_Shape,
    unifyEdges?: boolean,
    unifyFaces?: boolean,
    concatBSplines?: boolean
  ) => ShapeUpgrade_UnifySameDomain;
  BRepBuilderAPI_Transform_2: new (
    shape: TopoDS_Shape,
    trsf: gp_Trsf,
    copyGeom?: boolean
  ) => BRepBuilderAPI_Transform;
  BRepOffsetAPI_DraftAngle_2: new (shape: TopoDS_Shape) => BRepOffsetAPI_DraftAngle;
  BRepFilletAPI_MakeFillet: new (shape: TopoDS_Shape, fShape?: unknown) => BRepFilletAPI_MakeFillet;
  BRepFilletAPI_MakeChamfer: new (shape: TopoDS_Shape) => BRepFilletAPI_MakeChamfer;
  TopTools_ListOfShape_1: new () => TopTools_ListOfShape;
  BRepOffsetAPI_MakeThickSolid_1?: new () => BRepOffsetAPI_MakeThickSolid;
  BRepOffsetAPI_MakeThickSolid?: new () => BRepOffsetAPI_MakeThickSolid;
  BRepOffsetAPI_MakeOffsetShape_1?: new () => BRepOffsetAPI_MakeOffsetShape;
  BRepOffsetAPI_MakeOffsetShape?: new () => BRepOffsetAPI_MakeOffsetShape;
  BRepOffsetAPI_MakeFilling?: new (
    Degree?: number,
    NbPtsOnCur?: number,
    NbIter?: number,
    Anisotropie?: boolean,
    Tol2d?: number,
    Tol3d?: number,
    TolAng?: number,
    TolCurv?: number,
    MaxDeg?: number,
    MaxSegments?: number
  ) => BRepOffsetAPI_MakeFilling;
  GeomFill_BSplineCurves_1?: new () => GeomFill_BSplineCurves;
  GeomFill_BSplineCurves_2?: new (
    C1: Handle_Geom_BSplineCurve,
    C2: Handle_Geom_BSplineCurve,
    Type: unknown
  ) => GeomFill_BSplineCurves;
  GeomFill_BSplineCurves_4?: new (
    C1: Handle_Geom_BSplineCurve,
    C2: Handle_Geom_BSplineCurve,
    C3: Handle_Geom_BSplineCurve,
    C4: Handle_Geom_BSplineCurve,
    Type: unknown
  ) => GeomFill_BSplineCurves;
  BRepBuilderAPI_Copy_1?: new () => BRepBuilderAPI_Copy;
  BRepBuilderAPI_Copy_2?: new (S: TopoDS_Shape, copyGeom?: boolean, copyMesh?: boolean) => BRepBuilderAPI_Copy;
  BRepBuilderAPI_Sewing?: new (
    tolerance?: number,
    option1?: boolean,
    option2?: boolean,
    option3?: boolean,
    option4?: boolean
  ) => BRepBuilderAPI_Sewing;
  GeomFill_FillingStyle?: {
    GeomFill_StretchStyle: unknown;
    GeomFill_CoonsStyle: unknown;
    GeomFill_CurvedStyle: unknown;
    [key: string]: unknown;
  };
  BRepOffsetAPI_MakeOffset_2?: new (
    spine: TopoDS_Face,
    joinType: unknown,
    isOpenResult?: boolean
  ) => BRepOffsetAPI_MakeOffset;
  BRepAlgoAPI_Defeaturing?: new () => BRepAlgoAPI_Defeaturing;
  ShapeFix_Shape_1?: new () => ShapeFix_Shape;
  ShapeFix_Shape_2?: new (shape: TopoDS_Shape) => ShapeFix_Shape;
  ShapeFix_ShapeTolerance?: new () => ShapeFix_ShapeTolerance;
  ShapeFix_FixSmallFace?: new () => ShapeFix_FixSmallFace;
  ShapeFix_Face_2?: new (face: TopoDS_Face) => ShapeFix_Face;
  ShapeAnalysis_Wire_1?: new () => ShapeAnalysis_Wire;
  ShapeAnalysis_Wire_2?: new (
    wire: TopoDS_Wire,
    face: TopoDS_Face,
    precision: number
  ) => ShapeAnalysis_Wire;
  ShapeFix_Wire_1?: new () => ShapeFix_Wire;
  ShapeFix_Wire_2?: new (
    wire: TopoDS_Wire,
    face: TopoDS_Face,
    precision: number
  ) => ShapeFix_Wire;
  ChFiDS_ErrorStatus?: Record<string, { value: number } | unknown>;
  Bnd_Box_1: new () => Bnd_Box;
  BRepBndLib: BRepBndLib_Static;
  GProp_GProps_1: new () => GProp_GProps;
  BRepGProp: BRepGProp_Static;
  BRepGProp_Face_2?: new (F: TopoDS_Face, IsTriangle?: boolean) => BRepGProp_Face;

  // 列舉值集合
  ChFi3d_FilletShape: {
    ChFi3d_Rational: unknown;
    ChFi3d_QuasiAngular: unknown;
    ChFi3d_Polynomial: unknown;
    [key: string]: unknown;
  };
  BRepOffset_Mode: {
    BRepOffset_Skin: unknown;
    BRepOffset_Pipe: unknown;
    BRepOffset_RectoVerso: unknown;
    [key: string]: unknown;
  };
  GeomAbs_JoinType: {
    GeomAbs_Arc: unknown;
    GeomAbs_Tangent: unknown;
    GeomAbs_Intersection: unknown;
    [key: string]: unknown;
  };
  IFSelect_ReturnStatus: {
    IFSelect_RetVoid: number;
    IFSelect_RetDone: number;
    IFSelect_RetError: number;
    IFSelect_RetFail: number;
    IFSelect_RetStop: number;
    [key: string]: number | unknown;
  };
  STEPControl_StepModelType: {
    STEPControl_AsIs: number;
    STEPControl_ManifoldSolidBrep: number;
    STEPControl_BrepWithVoids: number;
    STEPControl_FacetedBrep: number;
    STEPControl_FacetedBrepAndBrepWithVoids: number;
    STEPControl_GeometricCurveSet: number;
    STEPControl_Hybrid: number;
    [key: string]: number | unknown;
  };
  GeomAbs_CurveType: {
    GeomAbs_Line: { value: number };
    GeomAbs_Circle: { value: number };
    [key: string]: { value: number } | unknown;
  };
  GeomAbs_SurfaceType: {
    GeomAbs_Plane: { value: number };
    GeomAbs_Cylinder?: { value: number };
    GeomAbs_Cone?: { value: number };
    GeomAbs_Sphere?: { value: number };
    GeomAbs_Torus?: { value: number };
    GeomAbs_BezierSurface?: { value: number };
    GeomAbs_BSplineSurface?: { value: number };
    GeomAbs_SurfaceOfRevolution?: { value: number };
    GeomAbs_SurfaceOfExtrusion?: { value: number };
    GeomAbs_OffsetSurface?: { value: number };
    GeomAbs_OtherSurface?: { value: number };
    [key: string]: { value: number } | unknown;
  };
  TopAbs_ShapeEnum: {
    TopAbs_COMPOUND: number;
    TopAbs_COMPSOLID: number;
    TopAbs_SOLID: number;
    TopAbs_SHELL: number;
    TopAbs_FACE: number;
    TopAbs_WIRE: number;
    TopAbs_EDGE: number;
    TopAbs_VERTEX: number;
    TopAbs_SHAPE: number;
  };
  TopAbs_Orientation: {
    TopAbs_FORWARD: number | { value: number };
    TopAbs_REVERSED: number | { value: number };
    TopAbs_INTERNAL: number | { value: number };
    TopAbs_EXTERNAL: number | { value: number };
  };
  BRepBuilderAPI_TransitionMode: {
    BRepBuilderAPI_Transformed: unknown;
    BRepBuilderAPI_RightCorner: unknown;
    BRepBuilderAPI_RoundCorner: unknown;
    [key: string]: unknown;
  };
  GeomFill_Trihedron: {
    GeomFill_IsCorrectedFrenet: unknown;
    GeomFill_IsFixed: unknown;
    GeomFill_IsFrenet: unknown;
    GeomFill_IsConstantNormal: unknown;
    GeomFill_IsDarboux: unknown;
    GeomFill_IsGuideAC: unknown;
    GeomFill_IsGuidePlan: unknown;
    GeomFill_IsGuideACWithContact: unknown;
    GeomFill_IsGuidePlanWithContact: unknown;
    GeomFill_IsDiscreteTrihedron: unknown;
    [key: string]: unknown;
  };
  TopAbs_State?: {
    TopAbs_IN: { value: number };
    TopAbs_OUT: { value: number };
    TopAbs_ON: { value: number };
    TopAbs_UNKNOWN: { value: number };
    [key: string]: unknown;
  };
  GeomAbs_Shape: {
    GeomAbs_C0: unknown;
    GeomAbs_G1: unknown;
    GeomAbs_C1: unknown;
    GeomAbs_G2: unknown;
    GeomAbs_C2: unknown;
    GeomAbs_C3: unknown;
    GeomAbs_CN: unknown;
    [key: string]: unknown;
  };
  Approx_ParametrizationType?: {
    Approx_ChordLength: unknown;
    Approx_Centripetal: unknown;
    Approx_IsoParametric: unknown;
    [key: string]: unknown;
  };
  BRepFill_TypeOfContact: {
    BRepFill_NoContact: unknown;
    [key: string]: unknown;
  };
  BOPAlgo_GlueEnum?: {
    BOPAlgo_GlueOff: unknown;
    BOPAlgo_GlueShift: unknown;
    BOPAlgo_GlueFull: unknown;
    [key: string]: unknown;
  };

  [key: string]: unknown;
}
