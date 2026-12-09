// FreeWebCAD Custom C++17 Kernel Facade for OCCT 7.6.2 / 7.7.x / 7.8.x WASM
// Keep pure class/struct declarations so opencascade.js Embind generator exports cleanly.
#ifndef FWC_KERNEL_FACADE_HPP
#define FWC_KERNEL_FACADE_HPP

#include <string>
#include <sstream>

#include <Standard_Failure.hxx>
#include <Standard_Version.hxx>
#include <Message_ProgressRange.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <BRepTools.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepAlgoAPI_BooleanOperation.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepGProp_Face.hxx>
#include <Poly_Triangulation.hxx>
#include <ShapeFix_Shape.hxx>
#include <TopAbs_ShapeEnum.hxx>
#include <TopExp.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopTools_ListIteratorOfListOfShape.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shape.hxx>
#include <TColgp_Array1OfDir.hxx>
#include <gp_Dir.hxx>
#include <gp_Pnt.hxx>
#include <gp_Pnt2d.hxx>
#include <gp_Trsf.hxx>
#include <gp_Vec.hxx>

#if __has_include(<BRepLib_ToolTriangulatedShape.hxx>)
#include <BRepLib_ToolTriangulatedShape.hxx>
#define FWC_HAS_BREPLIB_NORMALS 1
#else
#define FWC_HAS_BREPLIB_NORMALS 0
#endif

class FwcBooleanResult {
public:
  FwcBooleanResult() : myOk(false), myIsDone(false) {}

  FwcBooleanResult(
    bool ok,
    bool isDone,
    const TopoDS_Shape& shape,
    const std::string& errorMessage
  )
    : myOk(ok), myIsDone(isDone), myShape(shape), myErrorMessage(errorMessage) {}

  bool IsOk() const { return myOk; }
  bool IsDone() const { return myIsDone; }
  const TopoDS_Shape& Shape() const { return myShape; }
  std::string ErrorMessage() const { return myErrorMessage; }

private:
  bool myOk;
  bool myIsDone;
  TopoDS_Shape myShape;
  std::string myErrorMessage;
};

class FwcKernelFacade {
public:
  static std::string OcctVersion() {
    return std::string(OCC_VERSION_COMPLETE);
  }

  /**
   * 1. Atomic Non-Destructive Fuzzy Boolean:
   *    opKind: 0 = FUSE, 1 = CUT, 2 = COMMON
   */
  static FwcBooleanResult FuzzyBoolean(
    int opKind,
    const TopoDS_Shape& baseShape,
    const TopoDS_Shape& toolShape,
    double fuzzyValue,
    bool useOBB,
    bool nonDestructive,
    bool simplifyResult
  ) {
    if (baseShape.IsNull() || toolShape.IsNull()) {
      return FwcBooleanResult(false, false, TopoDS_Shape(), "Null input shape");
    }
    try {
      BRepAlgoAPI_Fuse fuseOp;
      BRepAlgoAPI_Cut cutOp;
      BRepAlgoAPI_Common commonOp;
      BRepAlgoAPI_BooleanOperation* op = nullptr;

      if (opKind == 0) {
        op = &fuseOp;
      } else if (opKind == 1) {
        op = &cutOp;
      } else {
        op = &commonOp;
      }

      TopTools_ListOfShape args;
      TopTools_ListOfShape tools;
      args.Append(baseShape);
      tools.Append(toolShape);

      op->SetArguments(args);
      op->SetTools(tools);
      op->SetNonDestructive(nonDestructive ? Standard_True : Standard_False);
      op->SetCheckInverted(Standard_True);
      if (fuzzyValue > 0.0) {
        op->SetFuzzyValue(fuzzyValue);
      }
      op->SetUseOBB(useOBB ? Standard_True : Standard_False);

      Message_ProgressRange prog;
      op->Build(prog);
      const bool done = op->IsDone() == Standard_True;
      if (!done) {
        return FwcBooleanResult(
          false,
          false,
          TopoDS_Shape(),
          "BRepAlgoAPI::Build IsDone() == false"
        );
      }

      if (simplifyResult) {
        op->SimplifyResult(Standard_True, Standard_True, 1e-4);
      }

      TopoDS_Shape res = op->Shape();
      if (res.IsNull()) {
        return FwcBooleanResult(false, true, TopoDS_Shape(), "Boolean result shape is null");
      }
      return FwcBooleanResult(true, true, res, "");
    } catch (const Standard_Failure& ex) {
      const char* msg = ex.GetMessageString();
      return FwcBooleanResult(
        false,
        false,
        TopoDS_Shape(),
        msg ? std::string(msg) : "OCCT Standard_Failure"
      );
    }
  }

  /**
   * 2. Exact Mesh-Free Copy (isolates TShape/tolerances and cleans any residual mesh)
   */
  static TopoDS_Shape CopyWithoutMesh(const TopoDS_Shape& src, bool copyGeom) {
    if (src.IsNull()) {
      return src;
    }
    BRepBuilderAPI_Copy copier(src, copyGeom ? Standard_True : Standard_False, Standard_False);
    if (!copier.IsDone()) {
      return TopoDS_Shape();
    }
    TopoDS_Shape copy = copier.Shape();
    if (!copy.IsNull()) {
      BRepTools::Clean(copy, Standard_True);
    }
    return copy;
  }

  /**
   * 3. Wrapped Sewing & ShapeFix using internal stack Message_ProgressRange
   */
  static TopoDS_Shape SewShapes(
    const TopTools_ListOfShape& shapes,
    double tolerance,
    bool optionSewFaces
  ) {
    BRepBuilderAPI_Sewing sewer(
      tolerance,
      optionSewFaces ? Standard_True : Standard_False,
      Standard_True,
      Standard_True,
      Standard_False
    );
    for (TopTools_ListIteratorOfListOfShape it(shapes); it.More(); it.Next()) {
      sewer.Add(it.Value());
    }
    Message_ProgressRange prog;
    sewer.Perform(prog);
    return sewer.SewedShape();
  }

  static TopoDS_Shape FixShape(const TopoDS_Shape& src, double precision, double maxTol) {
    if (src.IsNull()) {
      return src;
    }
    ShapeFix_Shape sfs(src);
    if (precision > 0.0) {
      sfs.SetPrecision(precision);
    }
    if (maxTol > 0.0) {
      sfs.SetMaxTolerance(maxTol);
    }
    Message_ProgressRange prog;
    sfs.Perform(prog);
    TopoDS_Shape res = sfs.Shape();
    return res.IsNull() ? src : res;
  }

  /**
   * 4. O(N) C++ topological deduplication using TopTools_IndexedMapOfShape
   */
  static TopTools_ListOfShape ExtractIndexedSubShapes(
    const TopoDS_Shape& shape,
    TopAbs_ShapeEnum shapeType
  ) {
    TopTools_ListOfShape out;
    if (shape.IsNull()) {
      return out;
    }
    TopTools_IndexedMapOfShape indexedMap;
    TopExp::MapShapes(shape, shapeType, indexedMap);
    for (Standard_Integer i = 1; i <= indexedMap.Extent(); ++i) {
      out.Append(indexedMap.FindKey(i));
    }
    return out;
  }

  /**
   * 5. In-memory BRep stream serialization (bypasses Emscripten MEMFS <= 10-byte limit)
   */
  static std::string WriteBRepToString(const TopoDS_Shape& src) {
    if (src.IsNull()) {
      return std::string();
    }
    TopoDS_Shape clean = CopyWithoutMesh(src, false);
    if (clean.IsNull()) {
      clean = src;
    }
    std::ostringstream oss(std::ios::binary);
    Message_ProgressRange prog;
    BRepTools::Write(clean, oss, prog);
    return oss.str();
  }

  static TopoDS_Shape ReadBRepFromString(const std::string& data) {
    TopoDS_Shape out;
    if (data.empty()) {
      return out;
    }
    std::istringstream iss(data, std::ios::binary);
    BRep_Builder builder;
    Message_ProgressRange prog;
    BRepTools::Read(out, iss, builder, prog);
    return out;
  }

  /**
   * 6. Analytical vertex normals without TKV3d (uses BRepLib_ToolTriangulatedShape on 7.7+
   *    and falls back to BRepGProp_Face surface evaluation on 7.6.x, matching face-local frame).
   */
  static bool ComputeFaceNormals(const TopoDS_Face& face, TColgp_Array1OfDir& outNormals) {
    if (face.IsNull()) {
      return false;
    }
    try {
      TopLoc_Location loc;
      opencascade::handle<Poly_Triangulation> tri = BRep_Tool::Triangulation(face, loc);
      if (tri.IsNull()) {
        return false;
      }
      const Standard_Integer nbNodes = tri->NbNodes();
      if (nbNodes <= 0 || outNormals.Length() < nbNodes) {
        return false;
      }

      const Standard_Integer lower = outNormals.Lower();
#if FWC_HAS_BREPLIB_NORMALS
      if (!tri->HasNormals()) {
        BRepLib_ToolTriangulatedShape::ComputeNormals(face, tri);
      }
#endif
      if (tri->HasNormals()) {
        for (Standard_Integer i = 1; i <= nbNodes; ++i) {
          outNormals.SetValue(lower + i - 1, tri->Normal(i));
        }
        return true;
      }

      if (!tri->HasUVNodes()) {
        return false;
      }

      const bool hasTrsf = !loc.IsIdentity();
      const gp_Trsf invTrsf = hasTrsf ? loc.Transformation().Inverted() : gp_Trsf();
      BRepGProp_Face bf(face, Standard_False);
      gp_Pnt pnt;
      gp_Vec vnor;
      for (Standard_Integer i = 1; i <= nbNodes; ++i) {
        const gp_Pnt2d uv = tri->UVNode(i);
        bf.Normal(uv.X(), uv.Y(), pnt, vnor);
        if (hasTrsf) {
          vnor.Transform(invTrsf);
        }
        if (vnor.SquareMagnitude() <= 1e-18) {
          return false;
        }
        outNormals.SetValue(lower + i - 1, gp_Dir(vnor));
      }
      return true;
    } catch (const Standard_Failure&) {
      return false;
    }
  }
};

#endif
