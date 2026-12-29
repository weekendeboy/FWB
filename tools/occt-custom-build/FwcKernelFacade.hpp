// FreeWebCAD Custom C++17 Kernel Facade for OCCT 8.0.2 (backward-compatible with 7.6.2+) WASM
// Keep pure class/struct declarations so opencascade.js Embind generator exports cleanly.
#ifndef FWC_KERNEL_FACADE_HPP
#define FWC_KERNEL_FACADE_HPP

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <queue>
#include <sstream>
#include <string>
#include <vector>

#if defined(__EMSCRIPTEN__) && __has_include(<emscripten.h>)
#include <emscripten.h>
#define FWC_HAS_EMSCRIPTEN_H 1
#else
#define FWC_HAS_EMSCRIPTEN_H 0
#endif

#include <Standard_Failure.hxx>
#include <Standard_Type.hxx>
#include <Standard_Version.hxx>
#include <Message_ProgressIndicator.hxx>
#include <Message_ProgressRange.hxx>
#include <Message_ProgressScope.hxx>
#include <BinTools.hxx>
#if __has_include(<BinTools_FormatVersion.hxx>)
#include <BinTools_FormatVersion.hxx>
#define FWC_HAS_BINTOOLS_FORMAT_VERSION 1
#else
#define FWC_HAS_BINTOOLS_FORMAT_VERSION 0
#endif

#include <Bnd_Box.hxx>
#include <BOPAlgo_MakerVolume.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_BooleanOperation.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_FindPlane.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepCheck_ListOfStatus.hxx>
#include <BRepCheck_Result.hxx>
#include <BRepCheck_Status.hxx>
#include <BRepGProp.hxx>
#include <BRepGProp_Face.hxx>
#include <BRepLProp_SLProps.hxx>
#include <BRepLib.hxx>
#include <BRepOffset.hxx>
#include <BRepOffset_Analyse.hxx>
#include <BRepOffset_Error.hxx>
#include <BRepOffset_MakeOffset.hxx>
#include <BRepOffset_Mode.hxx>
#include <BRepOffset_Status.hxx>
#include <BRepOffsetAPI_MakeFilling.hxx>
#include <BRepOffsetAPI_MakeOffsetShape.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepTools.hxx>
#include <BRepTools_Modification.hxx>
#include <BRepTools_Modifier.hxx>
#include <BRepTools_ReShape.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <ChFiDS_TypeOfConcavity.hxx>
#include <Geom_BezierSurface.hxx>
#include <Geom_BoundedSurface.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_Circle.hxx>
#include <Geom_ConicalSurface.hxx>
#include <Geom_Curve.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <Geom_Line.hxx>
#include <Geom_Plane.hxx>
#include <Geom_SphericalSurface.hxx>
#include <Geom_Surface.hxx>
#include <Geom_SurfaceOfRevolution.hxx>
#include <Geom_ToroidalSurface.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <Geom2d_Curve.hxx>
#include <GeomAbs_CurveType.hxx>
#include <GeomAbs_JoinType.hxx>
#include <GeomAbs_Shape.hxx>
#include <GeomAbs_SurfaceType.hxx>
#include <GeomConvert.hxx>
#include <GeomFill_BSplineCurves.hxx>
#include <GeomFill_FillingStyle.hxx>
#include <GeomLib.hxx>
#include <GProp_GProps.hxx>
#include <NCollection_DataMap.hxx>
#include <Poly_Triangulation.hxx>
#include <Precision.hxx>
#include <ShapeAnalysis_FreeBounds.hxx>
#include <ShapeCustom.hxx>
#include <ShapeCustom_Surface.hxx>
#include <ShapeFix_Face.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeFix_Shell.hxx>
#include <ShapeFix_Solid.hxx>
#include <ShapeFix_Wire.hxx>
#include <ShapeUpgrade_ClosedFaceDivide.hxx>
#include <TColgp_Array1OfDir.hxx>
#include <TopAbs_Orientation.hxx>
#include <TopAbs_ShapeEnum.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_HSequenceOfShape.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopTools_ShapeMapHasher.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shape.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Ax1.hxx>
#include <gp_Ax3.hxx>
#include <gp_Circ.hxx>
#include <gp_Dir.hxx>
#include <gp_Lin.hxx>
#include <gp_Pln.hxx>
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

#if __has_include(<GeomConvert_SurfToAnaSurf.hxx>)
#include <GeomConvert_SurfToAnaSurf.hxx>
#define FWC_HAS_SURF_TO_ANA_SURF 1
#else
#define FWC_HAS_SURF_TO_ANA_SURF 0
#endif

namespace fwc_detail {

inline double NowMs() {
#if FWC_HAS_EMSCRIPTEN_H
  return emscripten_get_now();
#else
  using clock = std::chrono::steady_clock;
  return std::chrono::duration<double, std::milli>(clock::now().time_since_epoch()).count();
#endif
}

/**
 * Throttled cooperative soft-deadline progress indicator (OCCT 7.5+ API).
 * Polls wall-clock every 16 iterations to eliminate timer overhead in hot loops.
 */
class FwcDeadlineProgress : public Message_ProgressIndicator {
public:
  explicit FwcDeadlineProgress(double deadlineMs)
    : myStartMs(NowMs()),
      myDeadlineMs(deadlineMs > 0.0 ? deadlineMs : 3000.0),
      myPollCount(0),
      myTimedOut(false) {}

  bool HasTimedOut() const { return myTimedOut; }
  double ElapsedMs() const { return NowMs() - myStartMs; }
  double RemainingMs() const {
    const double rem = myDeadlineMs - ElapsedMs();
    return rem > 0.0 ? rem : 0.0;
  }

protected:
  void Show(const Message_ProgressScope&, const Standard_Boolean) override {}

  Standard_Boolean UserBreak() override {
    if (myTimedOut) {
      return Standard_True;
    }
    if ((++myPollCount & 15u) == 0u) {
      if ((NowMs() - myStartMs) >= myDeadlineMs) {
        myTimedOut = true;
        return Standard_True;
      }
    }
    return Standard_False;
  }

private:
  double myStartMs;
  double myDeadlineMs;
  uint32_t myPollCount;
  bool myTimedOut;
};

/**
 * Custom BRepTools_Modification replacing selected faces with analytic surfaces
 * and clearing stale 2D p-curves so BRepLib::SameParameter reprojects cleanly.
 */
class FwcAnalyticSurfaceMod : public BRepTools_Modification {
public:
  FwcAnalyticSurfaceMod() = default;

  void BindFaceSurface(
    const TopoDS_Face& face,
    const opencascade::handle<Geom_Surface>& newSurf
  ) {
    myFaceMap.Bind(face, newSurf);
  }

  Standard_Integer BoundCount() const { return myFaceMap.Extent(); }

  Standard_Boolean NewSurface(
    const TopoDS_Face& F,
    opencascade::handle<Geom_Surface>& S,
    TopLoc_Location& L,
    Standard_Real& Tol,
    Standard_Boolean& RevWires,
    Standard_Boolean& RevFace
  ) override {
    if (!myFaceMap.IsBound(F)) {
      return Standard_False;
    }
    S = myFaceMap.Find(F);
    L = TopLoc_Location();
    Tol = BRep_Tool::Tolerance(F);
    RevWires = Standard_False;
    RevFace = Standard_False;
    return Standard_True;
  }

  Standard_Boolean NewCurve(
    const TopoDS_Edge&,
    opencascade::handle<Geom_Curve>&,
    TopLoc_Location&,
    Standard_Real&
  ) override {
    return Standard_False;
  }

  Standard_Boolean NewPoint(
    const TopoDS_Vertex&,
    gp_Pnt&,
    Standard_Real&
  ) override {
    return Standard_False;
  }

  Standard_Boolean NewCurve2d(
    const TopoDS_Edge&,
    const TopoDS_Face& F,
    const TopoDS_Edge&,
    const TopoDS_Face&,
    opencascade::handle<Geom2d_Curve>& C,
    Standard_Real& Tol
  ) override {
    if (!myFaceMap.IsBound(F)) {
      return Standard_False;
    }
    // Nullify stale p-curve on replaced analytic host surface; reprojected via SameParameter
    C.Nullify();
    Tol = BRep_Tool::Tolerance(F);
    return Standard_True;
  }

  Standard_Boolean NewParameter(
    const TopoDS_Vertex&,
    const TopoDS_Edge&,
    Standard_Real&,
    Standard_Real&
  ) override {
    return Standard_False;
  }

  GeomAbs_Shape Continuity(
    const TopoDS_Edge& E,
    const TopoDS_Face& F1,
    const TopoDS_Face& F2,
    const TopoDS_Edge&,
    const TopoDS_Face&,
    const TopoDS_Face&
  ) override {
    return BRep_Tool::Continuity(E, F1, F2);
  }

private:
  NCollection_DataMap<TopoDS_Shape, opencascade::handle<Geom_Surface>, TopTools_ShapeMapHasher>
    myFaceMap;
};

inline std::vector<int> ParseCsvIntList(const std::string& csv) {
  std::vector<int> out;
  if (csv.empty()) {
    return out;
  }
  std::istringstream iss(csv);
  std::string tok;
  while (std::getline(iss, tok, ',')) {
    if (tok.empty()) continue;
    try {
      out.push_back(std::stoi(tok));
    } catch (...) {
      // ignore malformed token
    }
  }
  return out;
}

inline std::string EscapeJson(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (char c : s) {
    if (c == '"' || c == '\\') {
      out.push_back('\\');
      out.push_back(c);
    } else if (c == '\n') {
      out += "\\n";
    } else if (c == '\r') {
      out += "\\r";
    } else {
      out.push_back(c);
    }
  }
  return out;
}

inline double ComputeShapeVolumeExact(const TopoDS_Shape& shape) {
  if (shape.IsNull()) return 0.0;
  GProp_GProps props;
  BRepGProp::VolumeProperties(shape, props, Standard_False, Standard_False, Standard_False);
  return props.Mass();
}

inline double MaxEdgeTolerance(const TopoDS_Shape& shape) {
  double maxTol = 0.0;
  for (TopExp_Explorer exp(shape, TopAbs_EDGE); exp.More(); exp.Next()) {
    const double t = BRep_Tool::Tolerance(TopoDS::Edge(exp.Current()));
    if (t > maxTol) maxTol = t;
  }
  return maxTol;
}

inline bool HasNonFiniteBSpline(const TopoDS_Shape& shape) {
  for (TopExp_Explorer exp(shape, TopAbs_FACE); exp.More(); exp.Next()) {
    TopLoc_Location loc;
    opencascade::handle<Geom_Surface> surf = BRep_Tool::Surface(TopoDS::Face(exp.Current()), loc);
    if (surf.IsNull()) continue;
    opencascade::handle<Geom_BSplineSurface> bs = opencascade::handle<Geom_BSplineSurface>::DownCast(surf);
    if (bs.IsNull()) continue;
    for (Standard_Integer iu = 1; iu <= bs->NbUPoles(); ++iu) {
      for (Standard_Integer iv = 1; iv <= bs->NbVPoles(); ++iv) {
        const gp_Pnt p = bs->Pole(iu, iv);
        if (!std::isfinite(p.X()) || !std::isfinite(p.Y()) || !std::isfinite(p.Z())) {
          return true;
        }
      }
    }
    for (Standard_Integer ku = 2; ku <= bs->NbUKnots(); ++ku) {
      if (!(bs->UKnot(ku) > bs->UKnot(ku - 1))) return true;
    }
    for (Standard_Integer kv = 2; kv <= bs->NbVKnots(); ++kv) {
      if (!(bs->VKnot(kv) > bs->VKnot(kv - 1))) return true;
    }
  }
  for (TopExp_Explorer exp(shape, TopAbs_EDGE); exp.More(); exp.Next()) {
    Standard_Real f = 0.0, l = 0.0;
    opencascade::handle<Geom_Curve> crv = BRep_Tool::Curve(TopoDS::Edge(exp.Current()), f, l);
    if (crv.IsNull()) continue;
    opencascade::handle<Geom_BSplineCurve> bc = opencascade::handle<Geom_BSplineCurve>::DownCast(crv);
    if (bc.IsNull()) continue;
    for (Standard_Integer ip = 1; ip <= bc->NbPoles(); ++ip) {
      const gp_Pnt p = bc->Pole(ip);
      if (!std::isfinite(p.X()) || !std::isfinite(p.Y()) || !std::isfinite(p.Z())) {
        return true;
      }
    }
    for (Standard_Integer k = 2; k <= bc->NbKnots(); ++k) {
      if (!(bc->Knot(k) > bc->Knot(k - 1))) return true;
    }
  }
  return false;
}

inline bool TryFaceMidNormal(const TopoDS_Face& face, gp_Dir& outDir) {
  Standard_Real u1 = 0.0, u2 = 0.0, v1 = 0.0, v2 = 0.0;
  BRepTools::UVBounds(face, u1, u2, v1, v2);
  if (!std::isfinite(u1) || !std::isfinite(u2) || !std::isfinite(v1) || !std::isfinite(v2)) {
    return false;
  }
  BRepAdaptor_Surface bas(face, Standard_True);
  BRepLProp_SLProps props(bas, 0.5 * (u1 + u2), 0.5 * (v1 + v2), 1, 1e-6);
  if (!props.IsNormalDefined()) {
    return false;
  }
  gp_Dir n = props.Normal();
  if (face.Orientation() == TopAbs_REVERSED) {
    n.Reverse();
  }
  outDir = n;
  return true;
}

/**
 * Exact zero-dependency recognizer for Geom_SurfaceOfRevolution -> Torus / Sphere / Cylinder / Cone / Plane.
 */
inline opencascade::handle<Geom_Surface> RecognizeRevolutionToAnalytic(
  const opencascade::handle<Geom_SurfaceOfRevolution>& revSurf,
  double offsetTest
) {
  if (revSurf.IsNull()) return opencascade::handle<Geom_Surface>();
  opencascade::handle<Geom_Curve> basis = revSurf->BasisCurve();
  while (!basis.IsNull()) {
    opencascade::handle<Geom_TrimmedCurve> tc = opencascade::handle<Geom_TrimmedCurve>::DownCast(basis);
    if (tc.IsNull()) break;
    basis = tc->BasisCurve();
  }
  if (basis.IsNull()) return opencascade::handle<Geom_Surface>();

  const gp_Ax1 axis = revSurf->Axis();
  const gp_Pnt axLoc = axis.Location();
  const gp_Dir axDir = axis.Direction();

  // Case A: Circular meridian -> Sphere (center on axis) or Torus (center off axis, coplanar with axis)
  opencascade::handle<Geom_Circle> circ = opencascade::handle<Geom_Circle>::DownCast(basis);
  if (!circ.IsNull()) {
    const gp_Circ c = circ->Circ();
    const gp_Pnt cLoc = c.Location();
    const gp_Dir cNorm = c.Axis().Direction();
    const double minorR = c.Radius();
    // Circle plane must contain revolution axis (cNorm perpendicular to axDir and axLoc lies on circle plane)
    const double perpDot = std::abs(cNorm.Dot(axDir));
    const double planeDist = std::abs(gp_Vec(cLoc, axLoc).Dot(gp_Vec(cNorm)));
    if (perpDot < 1e-5 && planeDist < 1e-4 && minorR > 1e-5) {
      const gp_Vec vLoc(axLoc, cLoc);
      const double axialProj = vLoc.Dot(gp_Vec(axDir));
      const gp_Pnt projOnAxis = axLoc.Translated(gp_Vec(axDir).Multiplied(axialProj));
      const gp_Vec radialVec(projOnAxis, cLoc);
      const double majorR = radialVec.Magnitude();
      if (majorR < 1e-5) {
        gp_Ax3 ax3(projOnAxis, axDir);
        return new Geom_SphericalSurface(ax3, minorR);
      }
      // Guard against degenerate/spindle torus self-intersection during offset
      gp_Dir xDir(radialVec);
      gp_Ax3 ax3(projOnAxis, axDir, xDir);
      opencascade::handle<Geom_ToroidalSurface> torus = new Geom_ToroidalSurface(ax3, majorR, minorR);
      BRepOffset_Status st = BRepOffset_Good;
      if (std::abs(offsetTest) > 1e-7) {
        BRepOffset::Surface(torus, offsetTest, st, Standard_True);
        if (st != BRepOffset_Good) {
          return opencascade::handle<Geom_Surface>();
        }
      }
      return torus;
    }
  }

  // Case B: Linear meridian -> Cylinder / Plane / Cone
  opencascade::handle<Geom_Line> lin = opencascade::handle<Geom_Line>::DownCast(basis);
  if (!lin.IsNull()) {
    const gp_Lin l = lin->Lin();
    const gp_Dir lDir = l.Direction();
    const gp_Pnt lLoc = l.Location();
    const double crossMag = gp_Vec(axDir).Crossed(gp_Vec(lDir)).Magnitude();
    const double dotVal = axDir.Dot(lDir);

    if (crossMag < 1e-6) {
      // Parallel to axis -> Cylinder
      const gp_Vec vLoc(axLoc, lLoc);
      const double axialProj = vLoc.Dot(gp_Vec(axDir));
      const gp_Pnt projOnAxis = axLoc.Translated(gp_Vec(axDir).Multiplied(axialProj));
      const gp_Vec radialVec(projOnAxis, lLoc);
      const double r = radialVec.Magnitude();
      if (r > 1e-5) {
        gp_Ax3 ax3(projOnAxis, axDir, gp_Dir(radialVec));
        return new Geom_CylindricalSurface(ax3, r);
      }
    } else if (std::abs(dotVal) < 1e-6) {
      // Perpendicular to axis -> Plane
      const gp_Vec vLoc(axLoc, lLoc);
      const double axialProj = vLoc.Dot(gp_Vec(axDir));
      const gp_Pnt projOnAxis = axLoc.Translated(gp_Vec(axDir).Multiplied(axialProj));
      gp_Ax3 ax3(projOnAxis, axDir);
      return new Geom_Plane(ax3);
    } else {
      // Skew check: line must be coplanar with revolution axis to form a true cone
      const gp_Vec nPlane = gp_Vec(axDir).Crossed(gp_Vec(lDir));
      const double coplanarDist = std::abs(gp_Vec(axLoc, lLoc).Dot(nPlane)) / nPlane.Magnitude();
      if (coplanarDist < 1e-4) {
        // Intersect line with axis to locate apex
        // p(t) = lLoc + t*lDir, distance to axis = 0
        const gp_Vec w0(axLoc, lLoc);
        const gp_Vec perpL = gp_Vec(lDir) - gp_Vec(axDir).Multiplied(dotVal);
        const gp_Vec perpW = w0 - gp_Vec(axDir).Multiplied(w0.Dot(gp_Vec(axDir)));
        const double denom = perpL.SquareMagnitude();
        if (denom > 1e-12) {
          const double tApex = -perpW.Dot(perpL) / denom;
          const gp_Pnt apex = lLoc.Translated(gp_Vec(lDir).Multiplied(tApex));
          const double semiAngle = std::atan2(crossMag, std::abs(dotVal));
          if (semiAngle > 1e-5 && semiAngle < (M_PI * 0.5 - 1e-5)) {
            gp_Dir coneAxisDir = dotVal >= 0.0 ? axDir : axDir.Reversed();
            gp_Ax3 ax3(apex, coneAxisDir);
            return new Geom_ConicalSurface(ax3, semiAngle, 0.0);
          }
        }
      }
    }
  }

  return opencascade::handle<Geom_Surface>();
}

inline bool SegmentsIntersect2D(
  double ax, double ay, double bx, double by,
  double cx, double cy, double dx, double dy
) {
  auto orient = [](double px, double py, double qx, double qy, double rx, double ry) {
    return (qx - px) * (ry - py) - (qy - py) * (rx - px);
  };
  const double o1 = orient(ax, ay, bx, by, cx, cy);
  const double o2 = orient(ax, ay, bx, by, dx, dy);
  const double o3 = orient(cx, cy, dx, dy, ax, ay);
  const double o4 = orient(cx, cy, dx, dy, bx, by);
  const double eps = 1e-7;
  return ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
         ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps));
}

inline bool HasPolygon2DSelfIntersection(const std::vector<std::pair<double, double>>& pts) {
  const size_t n = pts.size();
  if (n < 4) return false;
  for (size_t i = 0; i < n; ++i) {
    const size_t iNext = (i + 1) % n;
    for (size_t j = i + 2; j < n; ++j) {
      if (i == 0 && j == n - 1) continue; // adjacent wrap-around
      const size_t jNext = (j + 1) % n;
      if (SegmentsIntersect2D(
            pts[i].first, pts[i].second, pts[iNext].first, pts[iNext].second,
            pts[j].first, pts[j].second, pts[jNext].first, pts[jNext].second)) {
        return true;
      }
    }
  }
  return false;
}

} // namespace fwc_detail

/**
 * Raw linear-memory byte buffer for zero-corruption BinTools transfers via Module.HEAPU8.
 * Avoids Embind std::string UTF-8 transcoding corruption on arbitrary binary bytes.
 */
class FwcBinaryBuffer {
public:
  FwcBinaryBuffer() = default;

  explicit FwcBinaryBuffer(const std::string& rawBytes)
    : myBytes(rawBytes.begin(), rawBytes.end()) {}

  void Resize(int byteLength) {
    if (byteLength <= 0) {
      myBytes.clear();
    } else {
      myBytes.resize(static_cast<size_t>(byteLength));
    }
  }

  int ByteLength() const {
    return static_cast<int>(myBytes.size());
  }

  double DataPtr() const {
    if (myBytes.empty()) {
      return 0.0;
    }
    return static_cast<double>(reinterpret_cast<uintptr_t>(myBytes.data()));
  }

  bool IsEmpty() const { return myBytes.empty(); }

  const std::vector<uint8_t>& Bytes() const { return myBytes; }
  std::vector<uint8_t>& MutableBytes() { return myBytes; }

private:
  std::vector<uint8_t> myBytes;
};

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

class FwcShellPreflightReport {
public:
  FwcShellPreflightReport()
    : myCanProceed(false),
      mySolidCount(0),
      myShellCount(0),
      myFaceCount(0),
      myEdgeCount(0),
      myRiskFlags(0),
      myPreflightMs(0.0) {}

  FwcShellPreflightReport(
    bool canProceed,
    int solidCount,
    int shellCount,
    int faceCount,
    int edgeCount,
    int riskFlags,
    double preflightMs,
    const std::string& conflictFaceIndicesCsv,
    const std::string& summaryJson,
    const std::string& errorMessage
  )
    : myCanProceed(canProceed),
      mySolidCount(solidCount),
      myShellCount(shellCount),
      myFaceCount(faceCount),
      myEdgeCount(edgeCount),
      myRiskFlags(riskFlags),
      myPreflightMs(preflightMs),
      myConflictFaceIndicesCsv(conflictFaceIndicesCsv),
      mySummaryJson(summaryJson),
      myErrorMessage(errorMessage) {}

  bool CanProceed() const { return myCanProceed; }
  int SolidCount() const { return mySolidCount; }
  int ShellCount() const { return myShellCount; }
  int FaceCount() const { return myFaceCount; }
  int EdgeCount() const { return myEdgeCount; }
  int RiskFlags() const { return myRiskFlags; }
  double PreflightMs() const { return myPreflightMs; }
  std::string ConflictFaceIndicesCsv() const { return myConflictFaceIndicesCsv; }
  std::string SummaryJson() const { return mySummaryJson; }
  std::string ErrorMessage() const { return myErrorMessage; }

private:
  bool myCanProceed;
  int mySolidCount;
  int myShellCount;
  int myFaceCount;
  int myEdgeCount;
  int myRiskFlags;
  double myPreflightMs;
  std::string myConflictFaceIndicesCsv;
  std::string mySummaryJson;
  std::string myErrorMessage;
};

class FwcShellResult {
public:
  FwcShellResult()
    : myOk(false),
      myTimedOut(false),
      myStatusCode(0),
      myRiskFlags(0),
      myTotalMs(0.0) {}

  FwcShellResult(
    bool ok,
    bool timedOut,
    int statusCode,
    int riskFlags,
    double totalMs,
    const TopoDS_Shape& shape,
    const FwcBinaryBuffer& binResult,
    const std::string& preflightJson,
    const std::string& timingsJson,
    const std::string& errorMessage
  )
    : myOk(ok),
      myTimedOut(timedOut),
      myStatusCode(statusCode),
      myRiskFlags(riskFlags),
      myTotalMs(totalMs),
      myShape(shape),
      myBinResult(binResult),
      myPreflightJson(preflightJson),
      myTimingsJson(timingsJson),
      myErrorMessage(errorMessage) {}

  bool IsOk() const { return myOk; }
  bool TimedOut() const { return myTimedOut; }
  int StatusCode() const { return myStatusCode; }
  int RiskFlags() const { return myRiskFlags; }
  double TotalMs() const { return myTotalMs; }
  const TopoDS_Shape& Shape() const { return myShape; }
  const FwcBinaryBuffer& BinResult() const { return myBinResult; }
  std::string PreflightJson() const { return myPreflightJson; }
  std::string TimingsJson() const { return myTimingsJson; }
  std::string ErrorMessage() const { return myErrorMessage; }

private:
  bool myOk;
  bool myTimedOut;
  int myStatusCode;
  int myRiskFlags;
  double myTotalMs;
  TopoDS_Shape myShape;
  FwcBinaryBuffer myBinResult;
  std::string myPreflightJson;
  std::string myTimingsJson;
  std::string myErrorMessage;
};

class FwcCapResult {
public:
  FwcCapResult() : myOk(false), myTierUsed(-1), myElapsedMs(0.0) {}

  FwcCapResult(
    bool ok,
    int tierUsed,
    double elapsedMs,
    const TopTools_ListOfShape& capFaces,
    const std::string& errorMessage
  )
    : myOk(ok),
      myTierUsed(tierUsed),
      myElapsedMs(elapsedMs),
      myCapFaces(capFaces),
      myErrorMessage(errorMessage) {}

  bool IsOk() const { return myOk; }
  int TierUsed() const { return myTierUsed; }
  double ElapsedMs() const { return myElapsedMs; }
  const TopTools_ListOfShape& CapFaces() const { return myCapFaces; }
  std::string ErrorMessage() const { return myErrorMessage; }

private:
  bool myOk;
  int myTierUsed;
  double myElapsedMs;
  TopTools_ListOfShape myCapFaces;
  std::string myErrorMessage;
};

class FwcShapeDiagResult {
public:
  FwcShapeDiagResult()
    : myOk(false), myStatusCode(-1), myIsValid(false) {}

  FwcShapeDiagResult(
    bool ok,
    int statusCode,
    bool isValid,
    const std::string& diagnosticsJson,
    const std::string& errorMessage
  )
    : myOk(ok),
      myStatusCode(statusCode),
      myIsValid(isValid),
      myDiagnosticsJson(diagnosticsJson),
      myErrorMessage(errorMessage) {}

  bool IsOk() const { return myOk; }
  int StatusCode() const { return myStatusCode; }
  bool IsValid() const { return myIsValid; }
  std::string DiagnosticsJson() const { return myDiagnosticsJson; }
  std::string ErrorMessage() const { return myErrorMessage; }

private:
  bool myOk;
  int myStatusCode;
  bool myIsValid;
  std::string myDiagnosticsJson;
  std::string myErrorMessage;
};

namespace fwc_detail {

inline std::string JsonEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (static_cast<unsigned char>(c) < 0x20) {
          out += ' ';
        } else {
          out += c;
        }
        break;
    }
  }
  return out;
}

inline std::string SurfaceTypeName(GeomAbs_SurfaceType st) {
  switch (st) {
    case GeomAbs_Plane: return "Plane";
    case GeomAbs_Cylinder: return "Cylinder";
    case GeomAbs_Cone: return "Cone";
    case GeomAbs_Sphere: return "Sphere";
    case GeomAbs_Torus: return "Torus";
    case GeomAbs_BezierSurface: return "BezierSurface";
    case GeomAbs_BSplineSurface: return "BSplineSurface";
    case GeomAbs_SurfaceOfRevolution: return "SurfaceOfRevolution";
    case GeomAbs_SurfaceOfExtrusion: return "SurfaceOfExtrusion";
    case GeomAbs_OffsetSurface: return "OffsetSurface";
    default: return "OtherSurface";
  }
}

inline std::string OrientationName(TopAbs_Orientation o) {
  switch (o) {
    case TopAbs_FORWARD: return "FORWARD";
    case TopAbs_REVERSED: return "REVERSED";
    case TopAbs_INTERNAL: return "INTERNAL";
    case TopAbs_EXTERNAL: return "EXTERNAL";
    default: return "UNKNOWN";
  }
}

inline std::string BRepCheckStatusName(BRepCheck_Status st) {
  switch (st) {
    case BRepCheck_NoError: return "NoError";
    case BRepCheck_InvalidPointOnCurve: return "InvalidPointOnCurve";
    case BRepCheck_InvalidPointOnCurveOnSurface: return "InvalidPointOnCurveOnSurface";
    case BRepCheck_InvalidPointOnSurface: return "InvalidPointOnSurface";
    case BRepCheck_No3DCurve: return "No3DCurve";
    case BRepCheck_Multiple3DCurve: return "Multiple3DCurve";
    case BRepCheck_Invalid3DCurve: return "Invalid3DCurve";
    case BRepCheck_NoCurveOnSurface: return "NoCurveOnSurface";
    case BRepCheck_InvalidCurveOnSurface: return "InvalidCurveOnSurface";
    case BRepCheck_InvalidCurveOnClosedSurface: return "InvalidCurveOnClosedSurface";
    case BRepCheck_InvalidSameRangeFlag: return "InvalidSameRangeFlag";
    case BRepCheck_InvalidSameParameterFlag: return "InvalidSameParameterFlag";
    case BRepCheck_InvalidDegeneratedFlag: return "InvalidDegeneratedFlag";
    case BRepCheck_FreeEdge: return "FreeEdge";
    case BRepCheck_InvalidMultiConnexity: return "InvalidMultiConnexity";
    case BRepCheck_InvalidRange: return "InvalidRange";
    case BRepCheck_EmptyWire: return "EmptyWire";
    case BRepCheck_RedundantEdge: return "RedundantEdge";
    case BRepCheck_SelfIntersectingWire: return "SelfIntersectingWire";
    case BRepCheck_NoSurface: return "NoSurface";
    case BRepCheck_InvalidWire: return "InvalidWire";
    case BRepCheck_RedundantWire: return "RedundantWire";
    case BRepCheck_IntersectingWires: return "IntersectingWires";
    case BRepCheck_InvalidImbricationOfWires: return "InvalidImbricationOfWires";
    case BRepCheck_EmptyShell: return "EmptyShell";
    case BRepCheck_RedundantFace: return "RedundantFace";
    case BRepCheck_InvalidImbricationOfShells: return "InvalidImbricationOfShells";
    case BRepCheck_UnorientableShape: return "UnorientableShape";
    case BRepCheck_NotClosed: return "NotClosed";
    case BRepCheck_NotConnected: return "NotConnected";
    case BRepCheck_SubshapeNotInShape: return "SubshapeNotInShape";
    case BRepCheck_BadOrientation: return "BadOrientation";
    case BRepCheck_BadOrientationOfSubshape: return "BadOrientationOfSubshape";
    case BRepCheck_InvalidPolygonOnTriangulation: return "InvalidPolygonOnTriangulation";
    case BRepCheck_InvalidToleranceValue: return "InvalidToleranceValue";
    case BRepCheck_EnclosedRegion: return "EnclosedRegion";
    case BRepCheck_CheckFail: return "CheckFail";
    default: return "UnknownStatus";
  }
}

inline std::string FormatFailureMessage(const Standard_Failure& ex, const char* fallback) {
#if defined(OCC_VERSION_HEX) && (OCC_VERSION_HEX >= 0x080000)
  const char* msg = ex.what();
  if (msg && msg[0] != '\0') {
    return std::string(msg);
  }
#else
  const char* msg = ex.GetMessageString();
  if (msg && msg[0] != '\0') {
    return std::string(msg);
  }
  if (!ex.DynamicType().IsNull() && ex.DynamicType()->Name()) {
    return std::string(ex.DynamicType()->Name());
  }
#endif
  return std::string(fallback ? fallback : "OCCT Standard_Failure");
}

struct FaceOffsetEntry {
  int faceIdx;
  double signedOffset;
};

inline std::vector<FaceOffsetEntry> ParseFaceOffsetsCsv(const std::string& csv) {
  std::vector<FaceOffsetEntry> out;
  std::istringstream iss(csv);
  std::string token;
  while (std::getline(iss, token, ',')) {
    const size_t colon = token.find(':');
    if (colon == std::string::npos) continue;
    try {
      const int idx = std::stoi(token.substr(0, colon));
      const double off = std::stod(token.substr(colon + 1));
      if (idx >= 0 && std::isfinite(off)) {
        out.push_back({ idx, off });
      }
    } catch (...) {
      // Skip malformed entry
    }
  }
  return out;
}

inline bool ComputeSafeBBox(const TopoDS_Shape& shape, double outMin[3], double outMax[3]) {
  if (shape.IsNull()) return false;
  Bnd_Box box;
  BRepBndLib::Add(shape, box, Standard_False);
  if (box.IsVoid()) return false;
  box.Get(outMin[0], outMin[1], outMin[2], outMax[0], outMax[1], outMax[2]);
  for (int i = 0; i < 3; ++i) {
    if (!std::isfinite(outMin[i]) || !std::isfinite(outMax[i])) return false;
  }
  return true;
}

inline double ComputeMaxBBoxSpan(const double mn[3], const double mx[3]) {
  return std::max({ mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2], 0.0 });
}

inline bool IsInsideBBoxWithTol(
  const double innerMin[3],
  const double innerMax[3],
  const double outerMin[3],
  const double outerMax[3],
  double tol
) {
  for (int i = 0; i < 3; ++i) {
    if (innerMin[i] < outerMin[i] - tol || innerMax[i] > outerMax[i] + tol) {
      return false;
    }
  }
  return true;
}

inline std::string BuildShapeDiagnosticsJson(
  const TopoDS_Shape& shape,
  double freeBoundTol,
  bool& outIsValid
) {
  outIsValid = false;
  if (shape.IsNull()) {
    return "{\"error\":\"null-shape\"}";
  }

  TopTools_IndexedMapOfShape solidMap, shellMap, faceMap, edgeMap, vertexMap;
  TopExp::MapShapes(shape, TopAbs_SOLID, solidMap);
  TopExp::MapShapes(shape, TopAbs_SHELL, shellMap);
  TopExp::MapShapes(shape, TopAbs_FACE, faceMap);
  TopExp::MapShapes(shape, TopAbs_EDGE, edgeMap);
  TopExp::MapShapes(shape, TopAbs_VERTEX, vertexMap);

  BRepCheck_Analyzer chk(shape, Standard_True, Standard_False);
  outIsValid = chk.IsValid() == Standard_True;

  std::ostringstream oss;
  oss << std::fixed << std::setprecision(4);
  oss << "{\"solidCount\":" << solidMap.Extent()
      << ",\"shellCount\":" << shellMap.Extent()
      << ",\"faceCount\":" << faceMap.Extent()
      << ",\"edgeCount\":" << edgeMap.Extent()
      << ",\"vertexCount\":" << vertexMap.Extent()
      << ",\"isValid\":" << (outIsValid ? "true" : "false");

  // Per-solid metrics
  oss << ",\"solids\":[";
  for (Standard_Integer si = 1; si <= solidMap.Extent(); ++si) {
    if (si > 1) oss << ',';
    const TopoDS_Shape& s = solidMap.FindKey(si);
    GProp_GProps gp;
    BRepGProp::VolumeProperties(s, gp, Standard_False, Standard_False, Standard_False);
    oss << "{\"idx\":" << (si - 1)
        << ",\"orientation\":\"" << OrientationName(s.Orientation()) << "\""
        << ",\"volume\":" << gp.Mass() << "}";
  }
  oss << "]";

  // BRepCheck_Analyzer::Result issue walk (capped at 50 entries)
  int totalIssueCount = 0;
  int emittedIssues = 0;
  oss << ",\"checkIssues\":[";
  auto inspectMap = [&](const TopTools_IndexedMapOfShape& mp, const char* kind) {
    for (Standard_Integer idx = 1; idx <= mp.Extent(); ++idx) {
      const TopoDS_Shape& sub = mp.FindKey(idx);
      const opencascade::handle<BRepCheck_Result>& res = chk.Result(sub);
      if (res.IsNull()) continue;
      for (BRepCheck_ListOfStatus::Iterator it(res->Status()); it.More(); it.Next()) {
        if (it.Value() == BRepCheck_NoError) continue;
        ++totalIssueCount;
        if (emittedIssues < 50) {
          if (emittedIssues > 0) oss << ',';
          oss << "{\"kind\":\"" << kind << "\",\"idx\":" << (idx - 1)
              << ",\"status\":\"" << BRepCheckStatusName(it.Value()) << "\"}";
          ++emittedIssues;
        }
      }
    }
  };
  inspectMap(solidMap, "SOLID");
  inspectMap(shellMap, "SHELL");
  inspectMap(faceMap, "FACE");
  inspectMap(edgeMap, "EDGE");
  inspectMap(vertexMap, "VERTEX");
  oss << "],\"totalIssueCount\":" << totalIssueCount;

  // Edge incidence histogram + face connected-component island detection
  TopTools_IndexedDataMapOfShapeListOfShape edge2Faces;
  TopExp::MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edge2Faces);
  int inc0 = 0, inc1 = 0, inc2 = 0, incGe3 = 0;
  for (Standard_Integer ei = 1; ei <= edge2Faces.Extent(); ++ei) {
    const int n = edge2Faces.FindFromIndex(ei).Extent();
    if (n == 0) ++inc0;
    else if (n == 1) ++inc1;
    else if (n == 2) ++inc2;
    else ++incGe3;
  }
  oss << ",\"edgeIncidence\":{\"inc0\":" << inc0
      << ",\"inc1Free\":" << inc1
      << ",\"inc2Manifold\":" << inc2
      << ",\"incGe3NonManifold\":" << incGe3 << "}";

  const int nFaces = faceMap.Extent();
  std::vector<bool> visited(static_cast<size_t>(nFaces + 1), false);
  std::vector<std::pair<int, bool>> islands; // (faceCount, hasFreeEdge)
  for (Standard_Integer fi = 1; fi <= nFaces; ++fi) {
    if (visited[static_cast<size_t>(fi)]) continue;
    int compFaces = 0;
    bool hasFree = false;
    std::queue<Standard_Integer> q;
    q.push(fi);
    visited[static_cast<size_t>(fi)] = true;
    while (!q.empty()) {
      const Standard_Integer cur = q.front();
      q.pop();
      ++compFaces;
      const TopoDS_Shape& curFace = faceMap.FindKey(cur);
      for (TopExp_Explorer eExp(curFace, TopAbs_EDGE); eExp.More(); eExp.Next()) {
        const TopoDS_Shape& e = eExp.Current();
        const Standard_Integer eIdx = edge2Faces.FindIndex(e);
        if (eIdx <= 0) continue;
        const TopTools_ListOfShape& adj = edge2Faces.FindFromIndex(eIdx);
        if (adj.Extent() <= 1) {
          hasFree = true;
        }
        for (TopTools_ListOfShape::Iterator it(adj); it.More(); it.Next()) {
          const Standard_Integer nxt = faceMap.FindIndex(it.Value());
          if (nxt > 0 && !visited[static_cast<size_t>(nxt)]) {
            visited[static_cast<size_t>(nxt)] = true;
            q.push(nxt);
          }
        }
      }
    }
    islands.push_back({ compFaces, hasFree });
  }
  oss << ",\"islandCount\":" << islands.size() << ",\"islands\":[";
  for (size_t i = 0; i < islands.size() && i < 30; ++i) {
    if (i > 0) oss << ',';
    oss << "{\"faceCount\":" << islands[i].first
        << ",\"hasFreeEdge\":" << (islands[i].second ? "true" : "false") << "}";
  }
  oss << "]";

  // ShapeAnalysis_FreeBounds closed/open loop stats (capped at 30 loops)
  const double fbTol = freeBoundTol > 0.0 ? freeBoundTol : 1e-3;
  try {
    ShapeAnalysis_FreeBounds fb(shape, fbTol, Standard_False, Standard_True);
    const TopoDS_Compound closedWires = fb.GetClosedWires();
    const TopoDS_Compound openWires = fb.GetOpenWires();
    TopTools_IndexedMapOfShape closedMap, openMap;
    if (!closedWires.IsNull()) TopExp::MapShapes(closedWires, TopAbs_WIRE, closedMap);
    if (!openWires.IsNull()) TopExp::MapShapes(openWires, TopAbs_WIRE, openMap);
    oss << ",\"freeBounds\":{\"tol\":" << fbTol
        << ",\"closedLoopCount\":" << closedMap.Extent()
        << ",\"openLoopCount\":" << openMap.Extent()
        << ",\"closedLoops\":[";
    for (Standard_Integer wi = 1; wi <= closedMap.Extent() && wi <= 30; ++wi) {
      if (wi > 1) oss << ',';
      const TopoDS_Shape& w = closedMap.FindKey(wi);
      TopTools_IndexedMapOfShape wEdges;
      TopExp::MapShapes(w, TopAbs_EDGE, wEdges);
      double bmin[3] = { 0, 0, 0 }, bmax[3] = { 0, 0, 0 };
      const bool okBox = ComputeSafeBBox(w, bmin, bmax);
      oss << "{\"edgeCount\":" << wEdges.Extent();
      if (okBox) {
        oss << ",\"min\":[" << bmin[0] << ',' << bmin[1] << ',' << bmin[2]
            << "],\"max\":[" << bmax[0] << ',' << bmax[1] << ',' << bmax[2] << "]";
      }
      oss << "}";
    }
    oss << "]}";
  } catch (const Standard_Failure& ex) {
    oss << ",\"freeBounds\":{\"error\":\"" << JsonEscape(FormatFailureMessage(ex, "FreeBounds failed")) << "\"}";
  }

  oss << "}";
  return oss.str();
}

} // namespace fwc_detail

class FwcKernelFacade {
public:
  // Risk flag bitmask constants (mirrored in TS worker-rpc.ts)
  // bit 0 (1): RISK_MULTI_SHELL_CAVITY
  // bit 1 (2): RISK_NON_FINITE_BSPLINE
  // bit 2 (4): RISK_SHARP_SMOOTH_CHAIN (<4 deg dot > 0.99756)
  // bit 3 (8): RISK_NONCOPLANAR_CREASE_OPENING
  // bit 4 (16): RISK_SINGLE_FACE_OFFSET_COLLAPSE
  // bit 5 (32): RISK_CHECK_INPUT_DATA_FAILED
  // bit 6 (64): RISK_PERIODIC_REVOLUTION_PRESENT

  // ShellSolidV2 option bitmask:
  // bit 0 (1): OPT_NORMALIZE_ANALYTIC
  // bit 1 (2): OPT_DIVIDE_CLOSED_FACES
  // bit 2 (4): OPT_PACK_BIN_RESULT
  // bit 3 (8): OPT_PREFLIGHT_ONLY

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
      return FwcBooleanResult(
        false,
        false,
        TopoDS_Shape(),
        fwc_detail::FormatFailureMessage(ex, "OCCT Standard_Failure")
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
    for (TopTools_ListOfShape::Iterator it(shapes); it.More(); it.Next()) {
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
   * 5. In-memory ASCII BRep stream serialization (legacy compatible)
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
   * 5B. Compact mesh-free BinTools binary serialization for cross-worker Transferable ArrayBuffer.
   */
  static FwcBinaryBuffer WriteBinShape(const TopoDS_Shape& src) {
    if (src.IsNull()) {
      return FwcBinaryBuffer();
    }
    try {
      TopoDS_Shape clean = CopyWithoutMesh(src, false);
      if (clean.IsNull()) {
        clean = src;
      }
      std::ostringstream oss(std::ios::binary);
      Message_ProgressRange prog;
#if FWC_HAS_BINTOOLS_FORMAT_VERSION
      BinTools::Write(
        clean,
        oss,
        Standard_False,
        Standard_False,
        BinTools_FormatVersion_CURRENT,
        prog
      );
#else
      BinTools::Write(clean, oss, prog);
#endif
      return FwcBinaryBuffer(oss.str());
    } catch (const Standard_Failure&) {
      return FwcBinaryBuffer();
    }
  }

  static TopoDS_Shape ReadBinShape(const FwcBinaryBuffer& buf) {
    TopoDS_Shape out;
    if (buf.IsEmpty()) {
      return out;
    }
    try {
      const auto& bytes = buf.Bytes();
      std::string raw(reinterpret_cast<const char*>(bytes.data()), bytes.size());
      std::istringstream iss(raw, std::ios::binary);
      Message_ProgressRange prog;
      BinTools::Read(out, iss, prog);
      return out;
    } catch (const Standard_Failure&) {
      return TopoDS_Shape();
    }
  }

  /**
   * 6. Analytical vertex normals without TKV3d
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

  /**
   * 7. O(V + E + F) C++ Shell Preflight Engine (replaces O(E^2) JS probing).
   *    Uses TopTools_IndexedMapOfShape, independent BRepOffset_Analyse (never GetAnalyse()),
   *    BRepOffset::Surface per-face probe, 4-deg smooth chain guard, and non-coplanar opening check.
   */
  static FwcShellPreflightReport PreflightShellSolid(
    const TopoDS_Shape& solid,
    const std::string& openingFaceIndicesCsv,
    double signedOffset,
    double closingTol,
    double deadlineMs
  ) {
    const double t0 = fwc_detail::NowMs();
    if (solid.IsNull()) {
      return FwcShellPreflightReport(
        false, 0, 0, 0, 0, 0, fwc_detail::NowMs() - t0, "", "{}", "Null input shape"
      );
    }

    try {
      TopTools_IndexedMapOfShape solidMap;
      TopTools_IndexedMapOfShape shellMap;
      TopTools_IndexedMapOfShape faceMap;
      TopTools_IndexedMapOfShape edgeMap;
      TopExp::MapShapes(solid, TopAbs_SOLID, solidMap);
      TopExp::MapShapes(solid, TopAbs_SHELL, shellMap);
      TopExp::MapShapes(solid, TopAbs_FACE, faceMap);
      TopExp::MapShapes(solid, TopAbs_EDGE, edgeMap);

      const int solidCount = solidMap.Extent();
      const int shellCount = shellMap.Extent();
      const int faceCount = faceMap.Extent();
      const int edgeCount = edgeMap.Extent();

      int riskFlags = 0;
      std::vector<int> conflictFaces;

      if (solidCount != 1 || shellCount != 1) {
        riskFlags |= 1; // RISK_MULTI_SHELL_CAVITY
      }

      const std::vector<int> openIndices = fwc_detail::ParseCsvIntList(openingFaceIndicesCsv);
      std::vector<bool> isOpenFace(static_cast<size_t>(faceCount + 1), false);
      for (int idx0 : openIndices) {
        if (idx0 < 0 || idx0 >= faceCount) {
          return FwcShellPreflightReport(
            false, solidCount, shellCount, faceCount, edgeCount, riskFlags,
            fwc_detail::NowMs() - t0, "", "{}", "Opening face index out of range"
          );
        }
        isOpenFace[static_cast<size_t>(idx0 + 1)] = true;
      }

      if (fwc_detail::HasNonFiniteBSpline(solid)) {
        riskFlags |= 2; // RISK_NON_FINITE_BSPLINE
      }

      TopTools_IndexedDataMapOfShapeListOfShape edge2Faces;
      TopExp::MapShapesAndAncestors(solid, TopAbs_EDGE, TopAbs_FACE, edge2Faces);

      // Independent BRepOffset_Analyse instance (avoid undefined BRepOffset_MakeOffset::GetAnalyse)
      opencascade::handle<fwc_detail::FwcDeadlineProgress> prog =
        new fwc_detail::FwcDeadlineProgress(deadlineMs > 0.0 ? deadlineMs : 200.0);
      BRepOffset_Analyse analyse;
      analyse.Perform(solid, 1e-4, prog->Start());

      // Scan edges for:
      // (a) < 4 deg smooth chains (dot > 0.99756) that risk WASM heap corruption
      // (b) shared non-tangent crease edge between two opening faces
      bool hasNonCoplanarOpeningCrease = false;
      bool hasRevOrBSpline = false;
      int sharpSmoothEdgeCount = 0;

      for (Standard_Integer fi = 1; fi <= faceCount; ++fi) {
        const TopoDS_Face f = TopoDS::Face(faceMap.FindKey(fi));
        BRepAdaptor_Surface bas(f, Standard_True);
        const GeomAbs_SurfaceType st = bas.GetType();
        if (st == GeomAbs_SurfaceOfRevolution || st == GeomAbs_BSplineSurface) {
          hasRevOrBSpline = true;
        }
        if (isOpenFace[static_cast<size_t>(fi)]) continue;

        // Per-face analytical offset feasibility probe (milliseconds)
        TopLoc_Location loc;
        opencascade::handle<Geom_Surface> hostSurf = BRep_Tool::Surface(f, loc);
        if (!hostSurf.IsNull()) {
          BRepOffset_Status offSt = BRepOffset_Good;
          BRepOffset::Surface(hostSurf, signedOffset, offSt, Standard_True);
          if (offSt == BRepOffset_Degenerated || offSt == BRepOffset_Reversed) {
            riskFlags |= 16; // RISK_SINGLE_FACE_OFFSET_COLLAPSE
            conflictFaces.push_back(fi - 1);
          }
        }
      }
      if (hasRevOrBSpline) {
        riskFlags |= 64; // RISK_PERIODIC_REVOLUTION_PRESENT
      }

      for (Standard_Integer ei = 1; ei <= edge2Faces.Extent(); ++ei) {
        const TopTools_ListOfShape& adjFaces = edge2Faces.FindFromIndex(ei);
        if (adjFaces.Extent() < 2) continue;
        TopTools_ListOfShape::Iterator it(adjFaces);
        const TopoDS_Face f1 = TopoDS::Face(it.Value());
        it.Next();
        const TopoDS_Face f2 = TopoDS::Face(it.Value());
        const int idx1 = faceMap.FindIndex(f1);
        const int idx2 = faceMap.FindIndex(f2);
        if (idx1 <= 0 || idx2 <= 0) continue;

        gp_Dir n1, n2;
        if (fwc_detail::TryFaceMidNormal(f1, n1) && fwc_detail::TryFaceMidNormal(f2, n2)) {
          const double d = n1.Dot(n2);
          // Near-tangent (< 4 deg) but not strictly identical plane -> sharp smooth chain guard
          if (d > 0.99756 && d < 0.999999) {
            BRepAdaptor_Surface s1(f1, Standard_True);
            BRepAdaptor_Surface s2(f2, Standard_True);
            if (s1.GetType() != GeomAbs_Plane || s2.GetType() != GeomAbs_Plane) {
              ++sharpSmoothEdgeCount;
            }
          }
          // Two opening faces sharing a non-coplanar crease edge (> 3 deg angle)
          if (isOpenFace[static_cast<size_t>(idx1)] &&
              isOpenFace[static_cast<size_t>(idx2)] &&
              std::abs(d) < 0.9986) {
            hasNonCoplanarOpeningCrease = true;
          }
        }
      }

      if (sharpSmoothEdgeCount >= 2) {
        riskFlags |= 4; // RISK_SHARP_SMOOTH_CHAIN
      }
      if (hasNonCoplanarOpeningCrease && hasRevOrBSpline) {
        riskFlags |= 8; // RISK_NONCOPLANAR_CREASE_OPENING
      }

      // CheckInputData validation on BRepOffset_MakeOffset
      if (!prog->HasTimedOut() && solidCount == 1 && shellCount == 1 && (riskFlags & 2) == 0) {
        BRepOffset_MakeOffset chk;
        chk.Initialize(
          solid,
          signedOffset,
          closingTol > 0.0 ? closingTol : 1e-3,
          BRepOffset_Skin,
          Standard_False,
          Standard_False,
          GeomAbs_Arc,
          Standard_True,
          Standard_False
        );
        for (int idx0 : openIndices) {
          chk.AddFace(TopoDS::Face(faceMap.FindKey(idx0 + 1)));
        }
        if (!chk.CheckInputData(prog->Start())) {
          riskFlags |= 32; // RISK_CHECK_INPUT_DATA_FAILED
        }
      }

      std::ostringstream csv;
      for (size_t i = 0; i < conflictFaces.size(); ++i) {
        if (i > 0) csv << ",";
        csv << conflictFaces[i];
      }

      const double elapsedMs = fwc_detail::NowMs() - t0;
      const bool canProceed = (solidCount == 1) && (shellCount == 1) && ((riskFlags & 2) == 0);

      std::ostringstream json;
      json << std::fixed << std::setprecision(2)
           << "{\"solidCount\":" << solidCount
           << ",\"shellCount\":" << shellCount
           << ",\"faceCount\":" << faceCount
           << ",\"edgeCount\":" << edgeCount
           << ",\"riskFlags\":" << riskFlags
           << ",\"sharpSmoothEdges\":" << sharpSmoothEdgeCount
           << ",\"nonCoplanarOpeningCrease\":" << (hasNonCoplanarOpeningCrease ? "true" : "false")
           << ",\"hasRevOrBSpline\":" << (hasRevOrBSpline ? "true" : "false")
           << ",\"conflictFaces\":[" << csv.str() << "]"
           << ",\"preflightMs\":" << elapsedMs << "}";

      return FwcShellPreflightReport(
        canProceed,
        solidCount,
        shellCount,
        faceCount,
        edgeCount,
        riskFlags,
        elapsedMs,
        csv.str(),
        json.str(),
        canProceed ? "" : "Preflight blocked invalid or multi-shell solid"
      );
    } catch (const Standard_Failure& ex) {
      return FwcShellPreflightReport(
        false, 0, 0, 0, 0, 32, fwc_detail::NowMs() - t0, "", "{}",
        fwc_detail::FormatFailureMessage(ex, "Preflight Standard_Failure")
      );
    }
  }

  /**
   * 8. Analytical Surface Normalization & On-Demand Periodic Closed-Face Division.
   *    Guards against 10x edge tolerance blow-up, invalid BRepCheck, and spindle torus self-intersection.
   */
  static TopoDS_Shape NormalizeSolidForShell(
    const TopoDS_Shape& src,
    double signedOffset,
    bool doAnalyticNorm,
    bool doDivideClosedFaces,
    double analyticTol
  ) {
    if (src.IsNull()) return src;
    TopoDS_Shape cur = CopyWithoutMesh(src, true);
    if (cur.IsNull()) cur = src;

    try {
      // Phase 1: Orient indirect analytic coordinate frames positively
      cur = ShapeCustom::DirectFaces(cur);

      // Phase 2: Analytical surface replacement (Revolution BasisCurve + SurfToAnaSurf / ShapeCustom_Surface)
      if (doAnalyticNorm) {
        const double tol = analyticTol > 0.0 ? analyticTol : 1e-3;
        const double origMaxTol = std::max(1e-4, fwc_detail::MaxEdgeTolerance(cur));
        opencascade::handle<fwc_detail::FwcAnalyticSurfaceMod> mod =
          new fwc_detail::FwcAnalyticSurfaceMod();

        for (TopExp_Explorer exp(cur, TopAbs_FACE); exp.More(); exp.Next()) {
          const TopoDS_Face face = TopoDS::Face(exp.Current());
          TopLoc_Location loc;
          opencascade::handle<Geom_Surface> hostSurf = BRep_Tool::Surface(face, loc);
          if (hostSurf.IsNull()) continue;

          opencascade::handle<Geom_Surface> replacement;
          opencascade::handle<Geom_SurfaceOfRevolution> revSurf =
            opencascade::handle<Geom_SurfaceOfRevolution>::DownCast(hostSurf);
          if (!revSurf.IsNull()) {
            replacement = fwc_detail::RecognizeRevolutionToAnalytic(revSurf, signedOffset);
          } else {
            opencascade::handle<Geom_BSplineSurface> bsSurf =
              opencascade::handle<Geom_BSplineSurface>::DownCast(hostSurf);
            if (!bsSurf.IsNull()) {
              Standard_Real u1 = 0.0, u2 = 0.0, v1 = 0.0, v2 = 0.0;
              BRepTools::UVBounds(face, u1, u2, v1, v2);
#if FWC_HAS_SURF_TO_ANA_SURF
              GeomConvert_SurfToAnaSurf conv(bsSurf);
              opencascade::handle<Geom_Surface> cand =
                conv.ConvertToAnalytical(tol, u1, u2, v1, v2);
              if (!cand.IsNull() && conv.Gap() <= tol) {
                replacement = cand;
              }
#else
              ShapeCustom_Surface scs(bsSurf);
              opencascade::handle<Geom_Surface> cand =
                scs.ConvertToAnalytical(tol, Standard_True);
              if (!cand.IsNull() && scs.Gap() <= tol) {
                replacement = cand;
              }
#endif
              if (!replacement.IsNull() && std::abs(signedOffset) > 1e-7) {
                BRepOffset_Status st = BRepOffset_Good;
                BRepOffset::Surface(replacement, signedOffset, st, Standard_True);
                if (st != BRepOffset_Good) {
                  replacement.Nullify();
                }
              }
            }
          }

          if (!replacement.IsNull()) {
            if (!loc.IsIdentity()) {
              replacement = opencascade::handle<Geom_Surface>::DownCast(
                replacement->Transformed(loc.Transformation())
              );
            }
            if (!replacement.IsNull()) {
              mod->BindFaceSurface(face, replacement);
            }
          }
        }

        if (mod->BoundCount() > 0) {
          BRepTools_Modifier modifier(cur, mod);
          if (modifier.IsDone()) {
            TopoDS_Shape replaced = modifier.ModifiedShape(cur);
            if (!replaced.IsNull()) {
              BRepLib::SameParameter(replaced, tol, Standard_True);
              const double newMaxTol = fwc_detail::MaxEdgeTolerance(replaced);
              BRepCheck_Analyzer chk(replaced, Standard_True, Standard_False);
              if (chk.IsValid() && newMaxTol <= origMaxTol * 10.0) {
                cur = replaced;
              }
            }
          }
        }
      }

      // Phase 3: Split closed 360-deg periodic faces disabled on OCCT 7.6.2
      // (ShapeUpgrade_ClosedFaceDivide::Perform triggers getWasmTableEntry(0) trap).
      if (doDivideClosedFaces) {
        return cur;
      }

      return cur;
    } catch (const Standard_Failure&) {
      return src;
    }
  }

  /**
   * 9. Unified Sprint 1 Shell Entrypoint (ShellSolidV2).
   *    Accepts BinTools buffer OR direct TopoDS_Shape via overload below.
   */
  static FwcShellResult ShellSolidV2(
    const FwcBinaryBuffer& inputBin,
    const std::string& openingFaceIndicesCsv,
    double signedOffset,
    double closingTol,
    double deadlineMs,
    int optionsBitmask
  ) {
    TopoDS_Shape solid = ReadBinShape(inputBin);
    return ShellSolidV2Shape(
      solid, openingFaceIndicesCsv, signedOffset, closingTol, deadlineMs, optionsBitmask
    );
  }

  static FwcShellResult ShellSolidV2Shape(
    const TopoDS_Shape& inputSolid,
    const std::string& openingFaceIndicesCsv,
    double signedOffset,
    double closingTol,
    double deadlineMs,
    int optionsBitmask
  ) {
    const double tStart = fwc_detail::NowMs();
    const double budgetMs = deadlineMs > 0.0 ? deadlineMs : 2800.0;
    const bool optNorm = (optionsBitmask & 1) != 0;
    const bool optDivide = (optionsBitmask & 2) != 0;
    const bool optPackBin = (optionsBitmask & 4) != 0;
    const bool optPreflightOnly = (optionsBitmask & 8) != 0;

    if (inputSolid.IsNull()) {
      return FwcShellResult(
        false, false, -1, 0, fwc_detail::NowMs() - tStart,
        TopoDS_Shape(), FwcBinaryBuffer(), "{}", "{}", "Null input shape"
      );
    }

    // Stage A: O(V+E+F) Preflight
    FwcShellPreflightReport pre = PreflightShellSolid(
      inputSolid,
      openingFaceIndicesCsv,
      signedOffset,
      closingTol,
      std::min(250.0, budgetMs * 0.15)
    );

    if (!pre.CanProceed() || optPreflightOnly) {
      std::ostringstream tm;
      tm << std::fixed << std::setprecision(2)
         << "{\"preflightMs\":" << pre.PreflightMs()
         << ",\"normalizeMs\":0,\"solveMs\":0,\"validateMs\":0,\"totalMs\":"
         << (fwc_detail::NowMs() - tStart) << "}";
      return FwcShellResult(
        false, false, optPreflightOnly ? 0 : -2, pre.RiskFlags(),
        fwc_detail::NowMs() - tStart, TopoDS_Shape(), FwcBinaryBuffer(),
        pre.SummaryJson(), tm.str(), pre.ErrorMessage()
      );
    }

    // Guard against <4 deg smooth-edge WASM heap-corrupting chains
    if ((pre.RiskFlags() & 4) != 0) {
      std::ostringstream tm;
      tm << std::fixed << std::setprecision(2)
         << "{\"preflightMs\":" << pre.PreflightMs()
         << ",\"normalizeMs\":0,\"solveMs\":0,\"validateMs\":0,\"totalMs\":"
         << (fwc_detail::NowMs() - tStart) << "}";
      return FwcShellResult(
        false, false, -3, pre.RiskFlags(),
        fwc_detail::NowMs() - tStart, TopoDS_Shape(), FwcBinaryBuffer(),
        pre.SummaryJson(), tm.str(), "Blocked <4 deg sharp smooth chain to protect WASM heap"
      );
    }

    // Hard guard: block DIVIDE_CLOSED_FACES (bit 1 / value 2) before touching ShapeUpgrade_ClosedFaceDivide
    if (optDivide) {
      std::ostringstream tm;
      tm << std::fixed << std::setprecision(2)
         << "{\"preflightMs\":" << pre.PreflightMs()
         << ",\"normalizeMs\":0,\"solveMs\":0,\"validateMs\":0,\"totalMs\":"
         << (fwc_detail::NowMs() - tStart) << "}";
      return FwcShellResult(
        false, false, -7, pre.RiskFlags(),
        fwc_detail::NowMs() - tStart, TopoDS_Shape(), FwcBinaryBuffer(),
        pre.SummaryJson(), tm.str(),
        "DIVIDE_CLOSED_FACES disabled on OCCT 7.6.2 (known getWasmTableEntry trap)"
      );
    }

    // Stage B: Analytical Normalization
    const double tNorm0 = fwc_detail::NowMs();
    TopTools_IndexedMapOfShape origFaceMap;
    TopExp::MapShapes(inputSolid, TopAbs_FACE, origFaceMap);
    const std::vector<int> openIndices = fwc_detail::ParseCsvIntList(openingFaceIndicesCsv);

    // Record original opening face centroids + areas for reliable post-normalization matching
    struct OpenSig { gp_Pnt center; double area; };
    std::vector<OpenSig> openSigs;
    for (int idx0 : openIndices) {
      if (idx0 >= 0 && idx0 < origFaceMap.Extent()) {
        const TopoDS_Face f = TopoDS::Face(origFaceMap.FindKey(idx0 + 1));
        GProp_GProps sp;
        BRepGProp::SurfaceProperties(f, sp, Standard_False, Standard_False);
        openSigs.push_back({ sp.CentreOfMass(), std::abs(sp.Mass()) });
      }
    }

    // Track whether any opening face is a SurfaceOfRevolution (diagnostic metadata only)
    bool openHasRevolution = false;
    for (int idx0 : openIndices) {
      if (idx0 >= 0 && idx0 < origFaceMap.Extent()) {
        const TopoDS_Face f = TopoDS::Face(origFaceMap.FindKey(idx0 + 1));
        BRepAdaptor_Surface adapt(f, Standard_False);
        if (adapt.GetType() == GeomAbs_SurfaceOfRevolution) {
          openHasRevolution = true;
          break;
        }
      }
    }

    TopoDS_Shape workSolid = inputSolid;
    if (optNorm) {
      workSolid = NormalizeSolidForShell(inputSolid, signedOffset, optNorm, false, 1e-3);
    }
    const double normalizeMs = fwc_detail::NowMs() - tNorm0;

    // Remap opening faces onto workSolid
    TopTools_IndexedMapOfShape workFaceMap;
    TopExp::MapShapes(workSolid, TopAbs_FACE, workFaceMap);
    TopTools_ListOfShape closingFaces;

    if (workSolid.IsSame(inputSolid)) {
      for (int idx0 : openIndices) {
        if (idx0 >= 0 && idx0 < workFaceMap.Extent()) {
          closingFaces.Append(workFaceMap.FindKey(idx0 + 1));
        }
      }
    } else {
      std::vector<bool> matched(static_cast<size_t>(workFaceMap.Extent() + 1), false);
      for (const auto& sig : openSigs) {
        int bestIdx = -1;
        double bestDist = 1e9;
        for (Standard_Integer fi = 1; fi <= workFaceMap.Extent(); ++fi) {
          if (matched[static_cast<size_t>(fi)]) continue;
          const TopoDS_Face wf = TopoDS::Face(workFaceMap.FindKey(fi));
          GProp_GProps sp;
          BRepGProp::SurfaceProperties(wf, sp, Standard_False, Standard_False);
          const double d = sp.CentreOfMass().Distance(sig.center);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = fi;
          }
        }
        if (bestIdx > 0 && bestDist < 5.0) {
          matched[static_cast<size_t>(bestIdx)] = true;
          closingFaces.Append(workFaceMap.FindKey(bestIdx));
        }
      }
    }

    // Stage C: Controlled Primary Solve with FwcDeadlineProgress soft watchdog
    const double tSolve0 = fwc_detail::NowMs();
    const double remBudget = std::max(100.0, budgetMs - (tSolve0 - tStart) - 150.0);
    opencascade::handle<fwc_detail::FwcDeadlineProgress> solveProg =
      new fwc_detail::FwcDeadlineProgress(remBudget);

    try {
      BRepOffset_MakeOffset mkOff;
      mkOff.Initialize(
        workSolid,
        signedOffset,
        closingTol > 0.0 ? closingTol : 1e-3,
        BRepOffset_Skin,
        Standard_False,
        Standard_False,
        GeomAbs_Arc,
        Standard_True,
        Standard_False
      );
      for (TopTools_ListOfShape::Iterator it(closingFaces); it.More(); it.Next()) {
        mkOff.AddFace(TopoDS::Face(it.Value()));
      }
      mkOff.MakeThickSolid(solveProg->Start());
      const double solveMs = fwc_detail::NowMs() - tSolve0;

      const bool timedOut =
        solveProg->HasTimedOut() || mkOff.Error() == BRepOffset_UserBreak;
      if (timedOut) {
        std::ostringstream tm;
        tm << std::fixed << std::setprecision(2)
           << "{\"preflightMs\":" << pre.PreflightMs()
           << ",\"normalizeMs\":" << normalizeMs
           << ",\"solveMs\":" << solveMs
           << ",\"validateMs\":0,\"totalMs\":" << (fwc_detail::NowMs() - tStart) << "}";
        return FwcShellResult(
          false, true, 1, pre.RiskFlags(), fwc_detail::NowMs() - tStart,
          TopoDS_Shape(), FwcBinaryBuffer(), pre.SummaryJson(), tm.str(),
          "Soft deadline exceeded (BRepOffset_UserBreak)"
        );
      }

      if (!mkOff.IsDone()) {
        std::ostringstream tm;
        tm << std::fixed << std::setprecision(2)
           << "{\"preflightMs\":" << pre.PreflightMs()
           << ",\"normalizeMs\":" << normalizeMs
           << ",\"solveMs\":" << solveMs
           << ",\"validateMs\":0,\"totalMs\":" << (fwc_detail::NowMs() - tStart) << "}";
        return FwcShellResult(
          false, false, -4, pre.RiskFlags(), fwc_detail::NowMs() - tStart,
          TopoDS_Shape(), FwcBinaryBuffer(), pre.SummaryJson(), tm.str(),
          "BRepOffset_MakeOffset::MakeThickSolid failed"
        );
      }

      // Stage E: Fast Quality Validation
      const double tVal0 = fwc_detail::NowMs();
      TopoDS_Shape res = mkOff.Shape();
      const double origVol = fwc_detail::ComputeShapeVolumeExact(inputSolid);
      const double resVol = fwc_detail::ComputeShapeVolumeExact(res);
      BRepCheck_Analyzer chk(res, Standard_True, Standard_False);
      const bool volOk = signedOffset < 0.0
        ? (resVol > 1e-4 && (origVol <= 1e-4 || resVol < origVol * 0.999))
        : (resVol > origVol * 1.0001);
      const bool valid = !res.IsNull() && chk.IsValid() && volOk;
      const double validateMs = fwc_detail::NowMs() - tVal0;

      std::ostringstream tm;
      tm << std::fixed << std::setprecision(2)
         << "{\"preflightMs\":" << pre.PreflightMs()
         << ",\"normalizeMs\":" << normalizeMs
         << ",\"solveMs\":" << solveMs
         << ",\"validateMs\":" << validateMs
         << ",\"openHasRevolution\":" << (openHasRevolution ? "true" : "false")
         << ",\"totalMs\":" << (fwc_detail::NowMs() - tStart) << "}";

      if (!valid) {
        return FwcShellResult(
          false, false, -5, pre.RiskFlags(), fwc_detail::NowMs() - tStart,
          TopoDS_Shape(), FwcBinaryBuffer(), pre.SummaryJson(), tm.str(),
          "Shell result failed BRepCheck or volume sanity check"
        );
      }

      FwcBinaryBuffer packed = optPackBin ? WriteBinShape(res) : FwcBinaryBuffer();
      return FwcShellResult(
        true, false, 0, pre.RiskFlags(), fwc_detail::NowMs() - tStart,
        res, packed, pre.SummaryJson(), tm.str(), ""
      );
    } catch (const Standard_Failure& ex) {
      std::ostringstream tm;
      tm << std::fixed << std::setprecision(2)
         << "{\"preflightMs\":" << pre.PreflightMs()
         << ",\"normalizeMs\":" << normalizeMs
         << ",\"solveMs\":" << (fwc_detail::NowMs() - tSolve0)
         << ",\"openHasRevolution\":" << (openHasRevolution ? "true" : "false")
         << ",\"validateMs\":0,\"totalMs\":" << (fwc_detail::NowMs() - tStart) << "}";
      return FwcShellResult(
        false, solveProg->HasTimedOut(), -6, pre.RiskFlags(),
        fwc_detail::NowMs() - tStart, TopoDS_Shape(), FwcBinaryBuffer(),
        pre.SummaryJson(), tm.str(),
        fwc_detail::FormatFailureMessage(ex, "OCCT Standard_Failure")
      );
    }
  }

  /**
   * 10. Tiered Non-Planar Opening Cap Builder (Tier 0 / Tier 1 / Tier 2 / Tier 3):
   *     - Tier 0: BRepBuilderAPI_FindPlane planar face (<= 2 ms)
   *     - Tier 1: Extended ruled skirt + planar top cap via BRepOffsetAPI_ThruSections (<= 15 ms)
   *     - Tier 2: 2..4 edge Coons patch via GeomFill_BSplineCurves (5-20 ms)
   *     - Tier 3: Constrained C0-only BRepOffsetAPI_MakeFilling (deg=3, nbPts=8, nbIter=2, max 16 edges)
   */
  static FwcCapResult BuildNonPlanarCapFaces(
    const TopoDS_Wire& wire,
    double extDist,
    double tol,
    bool allowExtendedSkirt
  ) {
    const double t0 = fwc_detail::NowMs();
    TopTools_ListOfShape outFaces;
    if (wire.IsNull()) {
      return FwcCapResult(false, -1, 0.0, outFaces, "Null wire");
    }
    const double eps = tol > 0.0 ? tol : 1e-3;

    try {
      // Tier 0: Fast Planar Check
      BRepBuilderAPI_FindPlane findPlane(wire, eps);
      if (findPlane.Found()) {
        BRepBuilderAPI_MakeFace mkPlanar(findPlane.Plane(), wire, Standard_True);
        if (mkPlanar.IsDone() && !mkPlanar.Face().IsNull()) {
          outFaces.Append(mkPlanar.Face());
          return FwcCapResult(true, 0, fwc_detail::NowMs() - t0, outFaces, "");
        }
      }

      // Collect ordered edges and sampled loop points
      std::vector<TopoDS_Edge> edges;
      std::vector<gp_Pnt> loopPts;
      for (BRepTools_WireExplorer wExp(wire); wExp.More(); wExp.Next()) {
        const TopoDS_Edge e = wExp.Current();
        if (BRep_Tool::Degenerated(e)) continue;
        edges.push_back(e);
        BRepAdaptor_Curve bac(e);
        const double f = bac.FirstParameter();
        const double l = bac.LastParameter();
        const bool rev = (e.Orientation() == TopAbs_REVERSED);
        const int samples = 4;
        for (int k = 0; k < samples; ++k) {
          const double t = static_cast<double>(k) / static_cast<double>(samples);
          const double u = rev ? (l - t * (l - f)) : (f + t * (l - f));
          loopPts.push_back(bac.Value(u));
        }
      }
      if (edges.empty() || loopPts.size() < 3) {
        return FwcCapResult(false, -1, fwc_detail::NowMs() - t0, outFaces, "Insufficient wire edges");
      }

      // Compute Newell average normal & centroid
      gp_XYZ centroid(0.0, 0.0, 0.0);
      gp_XYZ newell(0.0, 0.0, 0.0);
      const size_t nPts = loopPts.size();
      for (size_t i = 0; i < nPts; ++i) {
        const gp_Pnt& p0 = loopPts[i];
        const gp_Pnt& p1 = loopPts[(i + 1) % nPts];
        centroid += p0.XYZ();
        newell.SetX(newell.X() + (p0.Y() - p1.Y()) * (p0.Z() + p1.Z()));
        newell.SetY(newell.Y() + (p0.Z() - p1.Z()) * (p0.X() + p1.X()));
        newell.SetZ(newell.Z() + (p0.X() - p1.X()) * (p0.Y() + p1.Y()));
      }
      centroid /= static_cast<double>(nPts);

      // Tier 1: Extended Skirt + Planar Cap (preferred for cavity-cut subtraction)
      if (allowExtendedSkirt && newell.Modulus() > 1e-7) {
        gp_Dir nDir(newell);
        gp_Pln refPln(gp_Pnt(centroid), nDir);
        const gp_Ax3 ax3 = refPln.Position();
        const gp_Dir uDir = ax3.XDirection();
        const gp_Dir vDir = ax3.YDirection();

        double maxH = -1e18;
        std::vector<std::pair<double, double>> proj2d;
        proj2d.reserve(nPts);
        for (const gp_Pnt& p : loopPts) {
          const gp_Vec d(gp_Pnt(centroid), p);
          const double h = d.Dot(gp_Vec(nDir));
          if (h > maxH) maxH = h;
          proj2d.emplace_back(d.Dot(gp_Vec(uDir)), d.Dot(gp_Vec(vDir)));
        }

        if (!fwc_detail::HasPolygon2DSelfIntersection(proj2d)) {
          const double shift = maxH + std::max(2.0, std::abs(extDist));
          const gp_Pnt extOrigin = gp_Pnt(centroid).Translated(gp_Vec(nDir).Multiplied(shift));
          gp_Pln extPln(extOrigin, nDir);

          // Build projected planar wire on extPln
          BRepBuilderAPI_MakeWire mkProjWire;
          bool projOk = true;
          for (size_t i = 0; i < nPts; ++i) {
            const gp_Pnt pA = extOrigin
              .Translated(gp_Vec(uDir).Multiplied(proj2d[i].first))
              .Translated(gp_Vec(vDir).Multiplied(proj2d[i].second));
            const size_t j = (i + 1) % nPts;
            const gp_Pnt pB = extOrigin
              .Translated(gp_Vec(uDir).Multiplied(proj2d[j].first))
              .Translated(gp_Vec(vDir).Multiplied(proj2d[j].second));
            if (pA.Distance(pB) < 1e-6) continue;
            BRepBuilderAPI_MakeEdge me(pA, pB);
            if (!me.IsDone()) { projOk = false; break; }
            mkProjWire.Add(me.Edge());
          }

          if (projOk && mkProjWire.IsDone()) {
            const TopoDS_Wire projWire = mkProjWire.Wire();
            BRepOffsetAPI_ThruSections thru(Standard_False, Standard_True, eps);
            thru.AddWire(wire);
            thru.AddWire(projWire);
            Message_ProgressRange prog;
            thru.Build(prog);

            BRepBuilderAPI_MakeFace mkTop(extPln, projWire, Standard_True);
            if (thru.IsDone() && mkTop.IsDone() && !mkTop.Face().IsNull()) {
              for (TopExp_Explorer fExp(thru.Shape(), TopAbs_FACE); fExp.More(); fExp.Next()) {
                outFaces.Append(fExp.Current());
              }
              outFaces.Append(mkTop.Face());
              if (outFaces.Extent() >= 2) {
                return FwcCapResult(true, 1, fwc_detail::NowMs() - t0, outFaces, "");
              }
              outFaces.Clear();
            }
          }
        }
      }

      // Tier 2: 2..4-Edge Analytic Coons Patch (GeomFill_BSplineCurves)
      if (edges.size() >= 2 && edges.size() <= 4) {
        std::vector<opencascade::handle<Geom_BSplineCurve>> bsCurves;
        bsCurves.reserve(edges.size());
        bool convOk = true;
        for (const TopoDS_Edge& e : edges) {
          Standard_Real f = 0.0, l = 0.0;
          opencascade::handle<Geom_Curve> crv = BRep_Tool::Curve(e, f, l);
          if (crv.IsNull()) { convOk = false; break; }
          opencascade::handle<Geom_TrimmedCurve> tc = new Geom_TrimmedCurve(crv, f, l);
          opencascade::handle<Geom_BSplineCurve> bc = GeomConvert::CurveToBSplineCurve(tc);
          if (bc.IsNull()) { convOk = false; break; }
          if (e.Orientation() == TopAbs_REVERSED) {
            bc->Reverse();
          }
          bsCurves.push_back(bc);
        }
        if (convOk) {
          opencascade::handle<Geom_BSplineSurface> coonsSurf;
          if (bsCurves.size() == 2) {
            GeomFill_BSplineCurves gf(bsCurves[0], bsCurves[1], GeomFill_CoonsStyle);
            coonsSurf = gf.Surface();
          } else if (bsCurves.size() == 3) {
            GeomFill_BSplineCurves gf(bsCurves[0], bsCurves[1], bsCurves[2], GeomFill_CoonsStyle);
            coonsSurf = gf.Surface();
          } else if (bsCurves.size() == 4) {
            GeomFill_BSplineCurves gf(
              bsCurves[0], bsCurves[1], bsCurves[2], bsCurves[3], GeomFill_CoonsStyle
            );
            coonsSurf = gf.Surface();
          }
          if (!coonsSurf.IsNull()) {
            BRepBuilderAPI_MakeFace mkCoons(coonsSurf, wire, Standard_False);
            if (mkCoons.IsDone() && !mkCoons.Face().IsNull()) {
              ShapeFix_Face sff(mkCoons.Face());
              sff.Perform();
              TopoDS_Face fixedFace = sff.Face();
              if (!fixedFace.IsNull()) {
                outFaces.Append(fixedFace);
                return FwcCapResult(true, 2, fwc_detail::NowMs() - t0, outFaces, "");
              }
            }
          }
        }
      }

      // Tier 3: Constrained C0-Only BRepOffsetAPI_MakeFilling (hard cap at 16 edges)
      if (edges.size() <= 16) {
        BRepOffsetAPI_MakeFilling filler(
          3,              // Degree = 3
          8,              // NbPtsOnCur = 8 (down from default 15)
          2,              // NbIter = 2 (down from default 3)
          Standard_False, // Anisotropie
          1e-4,           // Tol2d
          1e-3,           // Tol3d
          0.01,           // TolAng
          0.1,            // TolCurv
          8,              // MaxDeg
          9               // MaxSegments
        );
        for (const TopoDS_Edge& e : edges) {
          // STRICTLY GeomAbs_C0 only; G1/G2 forbidden to prevent GeomPlate matrix blow-up
          filler.Add(e, GeomAbs_C0, Standard_True);
        }
        Message_ProgressRange prog;
        filler.Build(prog);
        if (filler.IsDone() && !filler.Shape().IsNull()) {
          for (TopExp_Explorer fExp(filler.Shape(), TopAbs_FACE); fExp.More(); fExp.Next()) {
            TopoDS_Face f = TopoDS::Face(fExp.Current());
            ShapeFix_Wire sfw;
            for (TopExp_Explorer wExp(f, TopAbs_WIRE); wExp.More(); wExp.Next()) {
              sfw.Load(TopoDS::Wire(wExp.Current()));
              sfw.SetFace(f);
              sfw.FixEdgeCurves();
              sfw.FixGaps3d();
              sfw.FixGaps2d();
            }
            outFaces.Append(f);
          }
          if (outFaces.Extent() > 0) {
            return FwcCapResult(true, 3, fwc_detail::NowMs() - t0, outFaces, "");
          }
        }
      }

      return FwcCapResult(
        false, -1, fwc_detail::NowMs() - t0, outFaces,
        "All non-planar cap tiers failed or exceeded 16-edge Tier 3 limit"
      );
    } catch (const Standard_Failure& ex) {
      return FwcCapResult(
        false, -1, fwc_detail::NowMs() - t0, outFaces,
        fwc_detail::FormatFailureMessage(ex, "BuildNonPlanarCapFaces Standard_Failure")
      );
    }
  }

  /**
   * 11. Sprint 2: OffsetShapeWithDeadline
   *     mode: 0 = PerformByJoin, 1 = PerformBySimple
   *     joinType: 0 = GeomAbs_Arc, 1 = GeomAbs_Intersection
   *     Decodes Standard_Failure::GetMessageString() directly in C++ (no raw Emscripten int pointer).
   */
  static FwcShellResult OffsetShapeWithDeadline(
    const FwcBinaryBuffer& inputBuf,
    double offsetValue,
    double tolerance,
    int mode,
    int joinType,
    double deadlineMs
  ) {
    const double tStart = fwc_detail::NowMs();
    const double budgetMs = deadlineMs > 0.0 ? deadlineMs : 5000.0;
    const TopoDS_Shape shape = ReadBinShape(inputBuf);
    if (shape.IsNull()) {
      return FwcShellResult(
        false, false, -1, 0, fwc_detail::NowMs() - tStart,
        TopoDS_Shape(), FwcBinaryBuffer(), "{}", "{\"elapsedMs\":0}",
        "OffsetShapeWithDeadline: null input shape"
      );
    }

    opencascade::handle<fwc_detail::FwcDeadlineProgress> prog =
      new fwc_detail::FwcDeadlineProgress(budgetMs);
    try {
      BRepOffsetAPI_MakeOffsetShape mkOffset;
      const GeomAbs_JoinType jt = joinType == 1 ? GeomAbs_Intersection : GeomAbs_Arc;
      const double tol = tolerance > 0.0 ? tolerance : 1e-3;
      if (mode == 1) {
        mkOffset.PerformBySimple(shape, offsetValue);
      } else {
        mkOffset.PerformByJoin(
          shape, offsetValue, tol, BRepOffset_Skin,
          Standard_False, Standard_False, jt, Standard_False, prog->Start()
        );
      }
      const double elapsedMs = fwc_detail::NowMs() - tStart;
      std::ostringstream tm;
      tm << std::fixed << std::setprecision(2) << "{\"elapsedMs\":" << elapsedMs << "}";

      if (prog->HasTimedOut()) {
        return FwcShellResult(
          false, true, 1, 0, elapsedMs,
          TopoDS_Shape(), FwcBinaryBuffer(), "{}", tm.str(),
          "OffsetShapeWithDeadline: soft deadline exceeded"
        );
      }
      if (!mkOffset.IsDone()) {
        return FwcShellResult(
          false, false, -2, 0, elapsedMs,
          TopoDS_Shape(), FwcBinaryBuffer(), "{}", tm.str(),
          "OffsetShapeWithDeadline: IsDone() returned false"
        );
      }
      const TopoDS_Shape res = mkOffset.Shape();
      if (res.IsNull()) {
        return FwcShellResult(
          false, false, -3, 0, elapsedMs,
          TopoDS_Shape(), FwcBinaryBuffer(), "{}", tm.str(),
          "OffsetShapeWithDeadline: returned null shape"
        );
      }
      FwcBinaryBuffer packed = WriteBinShape(res);
      return FwcShellResult(
        true, false, 0, 0, fwc_detail::NowMs() - tStart,
        res, packed, "{}", tm.str(), ""
      );
    } catch (const Standard_Failure& ex) {
      const double elapsedMs = fwc_detail::NowMs() - tStart;
      std::ostringstream tm;
      tm << std::fixed << std::setprecision(2) << "{\"elapsedMs\":" << elapsedMs << "}";
      return FwcShellResult(
        false, prog->HasTimedOut(), -6, 0, elapsedMs,
        TopoDS_Shape(), FwcBinaryBuffer(), "{}", tm.str(),
        fwc_detail::FormatFailureMessage(ex, "OffsetShapeWithDeadline Standard_Failure")
      );
    } catch (const std::exception& ex) {
      const double elapsedMs = fwc_detail::NowMs() - tStart;
      std::ostringstream tm;
      tm << std::fixed << std::setprecision(2) << "{\"elapsedMs\":" << elapsedMs << "}";
      return FwcShellResult(
        false, false, -7, 0, elapsedMs,
        TopoDS_Shape(), FwcBinaryBuffer(), "{}", tm.str(),
        std::string(ex.what())
      );
    } catch (...) {
      const double elapsedMs = fwc_detail::NowMs() - tStart;
      std::ostringstream tm;
      tm << std::fixed << std::setprecision(2) << "{\"elapsedMs\":" << elapsedMs << "}";
      return FwcShellResult(
        false, false, -8, 0, elapsedMs,
        TopoDS_Shape(), FwcBinaryBuffer(), "{}", tm.str(),
        "OffsetShapeWithDeadline: unknown C++ exception"
      );
    }
  }

  /**
   * 12. Sprint 2: BuildVolumeFromFaces
   *     optionsBitmask:
   *       bit 0 (1): runShapeFix (ShapeFix_Shell + ShapeFix_Solid)
   *       bit 1 (2): strictInsideRefBBox
   *       bit 2 (4): requireSmallerThanRefVol
   *       bit 3 (8): orientForward
   */
  static FwcShellResult BuildVolumeFromFaces(
    const FwcBinaryBuffer& facesBuf,
    const FwcBinaryBuffer& refSolidBuf,
    double fuzzyValue,
    double deadlineMs,
    int optionsBitmask
  ) {
    const double tStart = fwc_detail::NowMs();
    const TopoDS_Shape facesShape = ReadBinShape(facesBuf);
    const TopoDS_Shape refSolid = refSolidBuf.ByteLength() > 0 ? ReadBinShape(refSolidBuf) : TopoDS_Shape();
    return BuildVolumeFromFacesImpl(
      facesShape, refSolid, fuzzyValue, deadlineMs, optionsBitmask, tStart, "", 0.0, 0.0
    );
  }

  /**
   * 13. Sprint 2: BuildOffsetCavityVolume
   *     Note: For closed multi-thickness shells (e.g. exam-301-2), this constructs the inner cavity solid
   *     (swallowed faces are trimmed naturally by BOPAlgo_MakerVolume); caller performs FuzzyBoolean cut.
   */
  static FwcShellResult BuildOffsetCavityVolume(
    const FwcBinaryBuffer& solidBuf,
    const std::string& faceOffsetsCsv,
    double extendDistanceMm,
    double fuzzyValue,
    double deadlineMs,
    int optionsBitmask
  ) {
    const double tStart = fwc_detail::NowMs();
    const TopoDS_Shape solid = ReadBinShape(solidBuf);
    if (solid.IsNull()) {
      return FwcShellResult(
        false, false, -1, 0, fwc_detail::NowMs() - tStart,
        TopoDS_Shape(), FwcBinaryBuffer(), "{}", "{}",
        "BuildOffsetCavityVolume: null input solid"
      );
    }

    const auto entries = fwc_detail::ParseFaceOffsetsCsv(faceOffsetsCsv);
    if (entries.empty()) {
      return FwcShellResult(
        false, false, -2, 0, fwc_detail::NowMs() - tStart,
        TopoDS_Shape(), FwcBinaryBuffer(), "{}", "{}",
        "BuildOffsetCavityVolume: empty or invalid faceOffsetsCsv"
      );
    }

    TopTools_IndexedMapOfShape faceMap;
    TopExp::MapShapes(solid, TopAbs_FACE, faceMap);

    BRep_Builder builder;
    TopoDS_Compound collectedFaces;
    builder.MakeCompound(collectedFaces);

    double offsetMsTotal = 0.0;
    double extendMsTotal = 0.0;
    int builtFaceCount = 0;

    std::ostringstream perFaceJson;
    perFaceJson << std::fixed << std::setprecision(3) << "[";
    bool firstEntry = true;

    for (const auto& ent : entries) {
      if (ent.faceIdx < 0 || ent.faceIdx >= faceMap.Extent()) continue;
      if (!firstEntry) perFaceJson << ',';
      firstEntry = false;

      const TopoDS_Face srcFace = TopoDS::Face(faceMap.FindKey(ent.faceIdx + 1));
      BRepAdaptor_Surface srcAdapt(srcFace, Standard_False);
      const GeomAbs_SurfaceType st = srcAdapt.GetType();
      const std::string stName = fwc_detail::SurfaceTypeName(st);

      bool simpleValid = false;
      TopoDS_Face offFace = srcFace;
      std::string warning;

      const double tOff0 = fwc_detail::NowMs();
      if (std::abs(ent.signedOffset) > 1e-7) {
        try {
          BRepOffsetAPI_MakeOffsetShape mkOff;
          mkOff.PerformBySimple(srcFace, ent.signedOffset);
          if (mkOff.IsDone() && !mkOff.Shape().IsNull()) {
            TopExp_Explorer fExp(mkOff.Shape(), TopAbs_FACE);
            if (fExp.More()) {
              offFace = TopoDS::Face(fExp.Current());
              simpleValid = !offFace.IsNull();
            } else {
              warning = "PerformBySimple produced 0 faces";
            }
          } else {
            warning = "PerformBySimple IsDone()==false";
          }
        } catch (const Standard_Failure& ex) {
          warning = fwc_detail::FormatFailureMessage(ex, "PerformBySimple Standard_Failure");
        }
      } else {
        simpleValid = true;
      }
      offsetMsTotal += (fwc_detail::NowMs() - tOff0);

      std::string extMode = "none";
      bool extOk = false;
      const double tExt0 = fwc_detail::NowMs();
      TopoDS_Face finalFace = offFace;

      if (simpleValid && extendDistanceMm > 1e-6) {
        double beforeMin[3] = { 0, 0, 0 }, beforeMax[3] = { 0, 0, 0 };
        const bool hasBeforeBox = fwc_detail::ComputeSafeBBox(offFace, beforeMin, beforeMax);
        const double beforeSpan = hasBeforeBox ? fwc_detail::ComputeMaxBBoxSpan(beforeMin, beforeMax) : 0.0;

        BRepAdaptor_Surface offAdapt(offFace, Standard_False);
        const GeomAbs_SurfaceType offSt = offAdapt.GetType();
        const Standard_Boolean uClosed = offAdapt.IsUClosed();
        const Standard_Boolean vClosed = offAdapt.IsVClosed();

        if (offSt == GeomAbs_BSplineSurface || offSt == GeomAbs_BezierSurface) {
          extMode = "geomlib-bounded";
          try {
            TopLoc_Location loc;
            opencascade::handle<Geom_Surface> rawSurf = BRep_Tool::Surface(offFace, loc);
            opencascade::handle<Geom_BoundedSurface> baseBounded =
              opencascade::handle<Geom_BoundedSurface>::DownCast(rawSurf);
            if (!baseBounded.IsNull()) {
              auto tryExtend = [&](int cont) -> TopoDS_Face {
                opencascade::handle<Geom_Geometry> copiedGeom = baseBounded->Copy();
                opencascade::handle<Geom_BoundedSurface> bs =
                  opencascade::handle<Geom_BoundedSurface>::DownCast(copiedGeom);
                if (bs.IsNull()) return TopoDS_Face();
                if (!uClosed) {
                  GeomLib::ExtendSurfByLength(bs, extendDistanceMm, cont, Standard_True, Standard_False);
                  GeomLib::ExtendSurfByLength(bs, extendDistanceMm, cont, Standard_True, Standard_True);
                }
                if (!vClosed) {
                  GeomLib::ExtendSurfByLength(bs, extendDistanceMm, cont, Standard_False, Standard_False);
                  GeomLib::ExtendSurfByLength(bs, extendDistanceMm, cont, Standard_False, Standard_True);
                }
                Standard_Real u1 = 0.0, u2 = 0.0, v1 = 0.0, v2 = 0.0;
                bs->Bounds(u1, u2, v1, v2);
                if (!std::isfinite(u1) || !std::isfinite(u2) || !std::isfinite(v1) || !std::isfinite(v2)) {
                  return TopoDS_Face();
                }
                BRepBuilderAPI_MakeFace mkFace(bs, u1, u2, v1, v2, Precision::Confusion());
                if (!mkFace.IsDone()) return TopoDS_Face();
                TopoDS_Face cand = mkFace.Face();
                if (!loc.IsIdentity()) {
                  cand.Move(loc);
                }
                double afterMin[3] = { 0, 0, 0 }, afterMax[3] = { 0, 0, 0 };
                if (!fwc_detail::ComputeSafeBBox(cand, afterMin, afterMax)) {
                  return TopoDS_Face();
                }
                const double afterSpan = fwc_detail::ComputeMaxBBoxSpan(afterMin, afterMax);
                if (beforeSpan > 1e-4 && afterSpan > beforeSpan * 8.0) {
                  return TopoDS_Face();
                }
                return cand;
              };

              TopoDS_Face cand = tryExtend(1);
              if (cand.IsNull()) {
                extMode = "geomlib-bounded-c0";
                cand = tryExtend(0);
              }
              if (!cand.IsNull()) {
                finalFace = cand;
                extOk = true;
              } else {
                warning = warning.empty() ? "GeomLib::ExtendSurfByLength rejected (bbox/bounds)" : warning;
              }
            } else {
              warning = warning.empty() ? "DownCast Geom_BoundedSurface failed" : warning;
            }
          } catch (const Standard_Failure& ex) {
            warning = fwc_detail::FormatFailureMessage(ex, "GeomLib::ExtendSurfByLength Standard_Failure");
          }
        } else if (
          offSt == GeomAbs_Plane ||
          offSt == GeomAbs_Cylinder ||
          offSt == GeomAbs_Cone ||
          offSt == GeomAbs_SurfaceOfExtrusion
        ) {
          extMode = "breplib-analytic";
          try {
            TopoDS_Face extFace;
            BRepLib::ExtendFace(
              offFace, extendDistanceMm,
              !uClosed, !uClosed, !vClosed, !vClosed, extFace
            );
            if (!extFace.IsNull()) {
              finalFace = extFace;
              extOk = true;
            }
          } catch (const Standard_Failure& ex) {
            warning = fwc_detail::FormatFailureMessage(ex, "BRepLib::ExtendFace Standard_Failure");
          }
        } else {
          extMode = "skipped-analytic-closed-or-revol";
          extOk = true;
        }
      }
      const double thisExtMs = fwc_detail::NowMs() - tExt0;
      extendMsTotal += thisExtMs;

      if (simpleValid && !finalFace.IsNull()) {
        builder.Add(collectedFaces, finalFace);
        ++builtFaceCount;
      }

      perFaceJson << "{\"faceIdx\":" << ent.faceIdx
                  << ",\"surfType\":\"" << stName << "\""
                  << ",\"signedOffset\":" << ent.signedOffset
                  << ",\"simpleValid\":" << (simpleValid ? "true" : "false")
                  << ",\"extMode\":\"" << extMode << "\""
                  << ",\"extOk\":" << (extOk ? "true" : "false")
                  << ",\"extMs\":" << thisExtMs
                  << ",\"warning\":\"" << fwc_detail::JsonEscape(warning) << "\"}";
    }
    perFaceJson << "]";

    if (builtFaceCount == 0) {
      return FwcShellResult(
        false, false, -3, 0, fwc_detail::NowMs() - tStart,
        TopoDS_Shape(), FwcBinaryBuffer(), perFaceJson.str(), "{}",
        "BuildOffsetCavityVolume: 0 valid offset faces built"
      );
    }

    return BuildVolumeFromFacesImpl(
      collectedFaces, solid, fuzzyValue, deadlineMs, optionsBitmask,
      tStart, perFaceJson.str(), offsetMsTotal, extendMsTotal
    );
  }

  /**
   * 14. Sprint 2: HealShellOrSolid
   *     mode: 0 = ShapeFix_Shell + ShapeFix_Solid, 1 = ShapeFix_SolidOnly, 2 = ShapeFix_ShellOnly
   */
  static FwcShellResult HealShellOrSolid(
    const FwcBinaryBuffer& inputBuf,
    double tolerance,
    int mode,
    double deadlineMs
  ) {
    const double tStart = fwc_detail::NowMs();
    const double budgetMs = deadlineMs > 0.0 ? deadlineMs : 5000.0;
    const TopoDS_Shape shape = ReadBinShape(inputBuf);
    if (shape.IsNull()) {
      return FwcShellResult(
        false, false, -1, 0, fwc_detail::NowMs() - tStart,
        TopoDS_Shape(), FwcBinaryBuffer(), "{}", "{}",
        "HealShellOrSolid: null input shape"
      );
    }

    const double tol = tolerance > 0.0 ? tolerance : 1e-3;
    const bool beforeValid = BRepCheck_Analyzer(shape, Standard_True, Standard_False).IsValid() == Standard_True;
    const double beforeVol = fwc_detail::ComputeShapeVolumeExact(shape);
    opencascade::handle<fwc_detail::FwcDeadlineProgress> prog =
      new fwc_detail::FwcDeadlineProgress(budgetMs);

    try {
      TopoDS_Shape cur = shape;
      if (mode == 0 || mode == 2) {
        if (cur.ShapeType() == TopAbs_SHELL) {
          ShapeFix_Shell sfs;
          sfs.Init(TopoDS::Shell(cur));
          sfs.SetPrecision(tol);
          sfs.SetMaxTolerance(tol * 100.0);
          sfs.Perform(prog->Start());
          if (!sfs.Shape().IsNull()) cur = sfs.Shape();
        } else {
          opencascade::handle<BRepTools_ReShape> reshaper = new BRepTools_ReShape();
          int replaced = 0;
          for (TopExp_Explorer exp(cur, TopAbs_SHELL); exp.More(); exp.Next()) {
            const TopoDS_Shell sh = TopoDS::Shell(exp.Current());
            ShapeFix_Shell sfs;
            sfs.Init(sh);
            sfs.SetPrecision(tol);
            sfs.SetMaxTolerance(tol * 100.0);
            if (sfs.Perform(prog->Start()) && !sfs.Shape().IsNull()) {
              reshaper->Replace(sh, sfs.Shape());
              ++replaced;
            }
          }
          if (replaced > 0) {
            TopoDS_Shape applied = reshaper->Apply(cur);
            if (!applied.IsNull()) cur = applied;
          }
        }
      }

      if (mode == 0 || mode == 1) {
        if (cur.ShapeType() == TopAbs_SOLID) {
          ShapeFix_Solid sfd;
          sfd.Init(TopoDS::Solid(cur));
          sfd.SetPrecision(tol);
          sfd.SetMaxTolerance(tol * 100.0);
          sfd.Perform(prog->Start());
          if (!sfd.Shape().IsNull()) cur = sfd.Shape();
        } else {
          ShapeFix_Solid sfd;
          sfd.SetPrecision(tol);
          sfd.SetMaxTolerance(tol * 100.0);
          TopExp_Explorer shExp(cur, TopAbs_SHELL);
          if (shExp.More()) {
            TopoDS_Solid rebuilt = sfd.SolidFromShell(TopoDS::Shell(shExp.Current()));
            if (!rebuilt.IsNull()) cur = rebuilt;
          }
        }
      }

      const bool afterValid = BRepCheck_Analyzer(cur, Standard_True, Standard_False).IsValid() == Standard_True;
      const double afterVol = fwc_detail::ComputeShapeVolumeExact(cur);
      TopTools_IndexedMapOfShape solids;
      TopExp::MapShapes(cur, TopAbs_SOLID, solids);
      const double elapsedMs = fwc_detail::NowMs() - tStart;

      std::ostringstream diag;
      diag << std::fixed << std::setprecision(4)
           << "{\"beforeValid\":" << (beforeValid ? "true" : "false")
           << ",\"afterValid\":" << (afterValid ? "true" : "false")
           << ",\"beforeVolume\":" << beforeVol
           << ",\"afterVolume\":" << afterVol
           << ",\"solidCount\":" << solids.Extent() << "}";
      std::ostringstream tm;
      tm << std::fixed << std::setprecision(2) << "{\"elapsedMs\":" << elapsedMs << "}";
      FwcBinaryBuffer packed = WriteBinShape(cur);
      return FwcShellResult(
        true, prog->HasTimedOut(), 0, 0, elapsedMs,
        cur, packed, diag.str(), tm.str(), ""
      );
    } catch (const Standard_Failure& ex) {
      return FwcShellResult(
        false, prog->HasTimedOut(), -6, 0, fwc_detail::NowMs() - tStart,
        TopoDS_Shape(), FwcBinaryBuffer(), "{}", "{}",
        fwc_detail::FormatFailureMessage(ex, "HealShellOrSolid Standard_Failure")
      );
    }
  }

  /**
   * 15. Sprint 2: InspectShapeDiagnostics
   *     Combines counts/volume/orientation + BRepCheck_Analyzer::Result + FreeBounds & island detection.
   */
  static FwcShapeDiagResult InspectShapeDiagnostics(
    const FwcBinaryBuffer& inputBuf,
    double freeBoundTol
  ) {
    try {
      const TopoDS_Shape shape = ReadBinShape(inputBuf);
      if (shape.IsNull()) {
        return FwcShapeDiagResult(false, -1, false, "{}", "InspectShapeDiagnostics: null input shape");
      }
      bool isValid = false;
      const std::string json = fwc_detail::BuildShapeDiagnosticsJson(shape, freeBoundTol, isValid);
      return FwcShapeDiagResult(true, 0, isValid, json, "");
    } catch (const Standard_Failure& ex) {
      return FwcShapeDiagResult(
        false, -6, false, "{}",
        fwc_detail::FormatFailureMessage(ex, "InspectShapeDiagnostics Standard_Failure")
      );
    } catch (const std::exception& ex) {
      return FwcShapeDiagResult(false, -7, false, "{}", std::string(ex.what()));
    }
  }

private:
  static FwcShellResult BuildVolumeFromFacesImpl(
    const TopoDS_Shape& facesShape,
    const TopoDS_Shape& refSolid,
    double fuzzyValue,
    double deadlineMs,
    int optionsBitmask,
    double tStart,
    const std::string& perFaceJson,
    double offsetMsTotal,
    double extendMsTotal
  ) {
    const double budgetMs = deadlineMs > 0.0 ? deadlineMs : 10000.0;
    const bool runShapeFix = (optionsBitmask & 1) != 0;
    const bool strictInsideRefBBox = (optionsBitmask & 2) != 0;
    const bool requireSmallerThanRefVol = (optionsBitmask & 4) != 0;
    const bool orientForward = (optionsBitmask & 8) != 0;

    TopTools_ListOfShape faceList;
    for (TopExp_Explorer exp(facesShape, TopAbs_FACE); exp.More(); exp.Next()) {
      faceList.Append(exp.Current());
    }
    if (faceList.IsEmpty()) {
      return FwcShellResult(
        false, false, -1, 0, fwc_detail::NowMs() - tStart,
        TopoDS_Shape(), FwcBinaryBuffer(), "{}", "{}",
        "BuildVolumeFromFaces: 0 faces in input"
      );
    }

    double refMin[3] = { 0, 0, 0 }, refMax[3] = { 0, 0, 0 };
    const bool hasRefBBox = !refSolid.IsNull() && fwc_detail::ComputeSafeBBox(refSolid, refMin, refMax);
    const double refVol = !refSolid.IsNull() ? fwc_detail::ComputeShapeVolumeExact(refSolid) : 0.0;

    const double tMv0 = fwc_detail::NowMs();
    opencascade::handle<fwc_detail::FwcDeadlineProgress> prog =
      new fwc_detail::FwcDeadlineProgress(std::max(100.0, budgetMs - (tMv0 - tStart)));

    try {
      BOPAlgo_MakerVolume mv;
      mv.SetArguments(faceList);
      mv.SetIntersect(Standard_True);
      mv.SetAvoidInternalShapes(Standard_True);
      mv.SetRunParallel(Standard_False);
      mv.SetNonDestructive(Standard_True);
      if (fuzzyValue > 0.0) {
        mv.SetFuzzyValue(fuzzyValue);
      }
      mv.Perform(prog->Start());
      const double makerVolumeMs = fwc_detail::NowMs() - tMv0;

      if (prog->HasTimedOut()) {
        return FwcShellResult(
          false, true, 1, 0, fwc_detail::NowMs() - tStart,
          TopoDS_Shape(), FwcBinaryBuffer(), "{}", "{}",
          "BuildVolumeFromFaces: soft deadline exceeded during BOPAlgo_MakerVolume"
        );
      }
      if (mv.HasErrors()) {
        std::ostringstream tm;
        tm << std::fixed << std::setprecision(2)
           << "{\"offsetMs\":" << offsetMsTotal
           << ",\"extendMs\":" << extendMsTotal
           << ",\"makerVolumeMs\":" << makerVolumeMs
           << ",\"fixMs\":0,\"totalMs\":" << (fwc_detail::NowMs() - tStart) << "}";
        return FwcShellResult(
          false, false, -4, 0, fwc_detail::NowMs() - tStart,
          TopoDS_Shape(), FwcBinaryBuffer(), "{}", tm.str(),
          "BOPAlgo_MakerVolume reported HasErrors()"
        );
      }

      const double tFix0 = fwc_detail::NowMs();
      const TopoDS_Shape mvShape = mv.Shape();
      TopTools_IndexedMapOfShape solidMap;
      if (!mvShape.IsNull()) {
        TopExp::MapShapes(mvShape, TopAbs_SOLID, solidMap);
      }

      TopoDS_Shape bestSolid;
      bool bestValid = false;
      double bestVol = -1.0;

      std::ostringstream cands;
      cands << std::fixed << std::setprecision(4) << "[";
      for (Standard_Integer si = 1; si <= solidMap.Extent(); ++si) {
        if (si > 1) cands << ',';
        TopoDS_Shape cand = solidMap.FindKey(si);
        if (runShapeFix) {
          ShapeFix_Solid sfd;
          sfd.Init(TopoDS::Solid(cand));
          sfd.SetPrecision(1e-3);
          sfd.SetMaxTolerance(0.1);
          sfd.Perform(prog->Start());
          if (!sfd.Shape().IsNull()) cand = sfd.Shape();
        }
        if (orientForward && cand.Orientation() == TopAbs_REVERSED) {
          TopTools_IndexedMapOfShape shMap;
          TopExp::MapShapes(cand, TopAbs_SHELL, shMap);
          if (shMap.Extent() == 1) {
            BRepBuilderAPI_MakeSolid mkSol(TopoDS::Shell(shMap.FindKey(1)));
            if (mkSol.IsDone()) {
              TopoDS_Solid rebuilt = mkSol.Solid();
              BRepLib::OrientClosedSolid(rebuilt);
              cand = rebuilt;
            }
          }
        }

        TopTools_IndexedMapOfShape fMap;
        TopExp::MapShapes(cand, TopAbs_FACE, fMap);
        GProp_GProps gp;
        BRepGProp::VolumeProperties(cand, gp, Standard_False, Standard_False, Standard_False);
        const double vol = std::abs(gp.Mass());
        const bool isValid = BRepCheck_Analyzer(cand, Standard_True, Standard_False).IsValid() == Standard_True;

        double cMin[3] = { 0, 0, 0 }, cMax[3] = { 0, 0, 0 };
        const bool hasCBox = fwc_detail::ComputeSafeBBox(cand, cMin, cMax);
        std::string rejectReason;
        if (strictInsideRefBBox && hasRefBBox && (!hasCBox || !fwc_detail::IsInsideBBoxWithTol(cMin, cMax, refMin, refMax, 0.5))) {
          rejectReason = "outside-ref-bbox";
        } else if (requireSmallerThanRefVol && refVol > 1e-4 && vol >= refVol * 0.999) {
          rejectReason = "not-smaller-than-ref-vol";
        } else if (vol <= 1e-4) {
          rejectReason = "zero-volume";
        }

        if (rejectReason.empty()) {
          const bool better = bestSolid.IsNull()
            || (isValid && !bestValid)
            || (isValid == bestValid && vol > bestVol);
          if (better) {
            bestSolid = cand;
            bestValid = isValid;
            bestVol = vol;
          }
        }

        cands << "{\"idx\":" << (si - 1)
              << ",\"faceCount\":" << fMap.Extent()
              << ",\"signedVolume\":" << gp.Mass()
              << ",\"orientation\":\"" << fwc_detail::OrientationName(cand.Orientation()) << "\""
              << ",\"isValid\":" << (isValid ? "true" : "false")
              << ",\"rejected\":\"" << rejectReason << "\"}";
      }
      cands << "]";
      const double fixMs = fwc_detail::NowMs() - tFix0;

      bool diagValid = false;
      const std::string bestDiag = bestSolid.IsNull()
        ? "{}"
        : fwc_detail::BuildShapeDiagnosticsJson(bestSolid, 1e-3, diagValid);

      std::ostringstream preJson;
      preJson << "{\"candidateCount\":" << solidMap.Extent()
              << ",\"hasWarnings\":" << (mv.HasWarnings() ? "true" : "false")
              << ",\"candidates\":" << cands.str()
              << ",\"bestDiag\":" << bestDiag;
      if (!perFaceJson.empty()) {
        preJson << ",\"faces\":" << perFaceJson;
      }
      preJson << "}";

      std::ostringstream tm;
      tm << std::fixed << std::setprecision(2)
         << "{\"offsetMs\":" << offsetMsTotal
         << ",\"extendMs\":" << extendMsTotal
         << ",\"makerVolumeMs\":" << makerVolumeMs
         << ",\"fixMs\":" << fixMs
         << ",\"totalMs\":" << (fwc_detail::NowMs() - tStart) << "}";

      if (bestSolid.IsNull()) {
        return FwcShellResult(
          false, false, -5, 0, fwc_detail::NowMs() - tStart,
          TopoDS_Shape(), FwcBinaryBuffer(), preJson.str(), tm.str(),
          "BuildVolumeFromFaces: no valid candidate solid matched filters"
        );
      }
      FwcBinaryBuffer packed = WriteBinShape(bestSolid);
      return FwcShellResult(
        true, false, 0, 0, fwc_detail::NowMs() - tStart,
        bestSolid, packed, preJson.str(), tm.str(), ""
      );
    } catch (const Standard_Failure& ex) {
      return FwcShellResult(
        false, prog->HasTimedOut(), -6, 0, fwc_detail::NowMs() - tStart,
        TopoDS_Shape(), FwcBinaryBuffer(), "{}", "{}",
        fwc_detail::FormatFailureMessage(ex, "BuildVolumeFromFaces Standard_Failure")
      );
    }
  }
};

class FwcPrismBuilder {
public:
  FwcPrismBuilder(const TopoDS_Shape& S, const gp_Vec& V, bool copy, bool canonize)
    : myOp(
        S,
        V,
        copy ? Standard_True : Standard_False,
        canonize ? Standard_True : Standard_False
      ) {}
  FwcPrismBuilder(const FwcPrismBuilder&) = delete;
  FwcPrismBuilder& operator=(const FwcPrismBuilder&) = delete;

  bool IsDone() const { return myOp.IsDone() == Standard_True; }
  void Build() { myOp.Build(); }
  TopoDS_Shape Shape() { return myOp.Shape(); }
  TopoDS_Shape FirstShape() { return myOp.FirstShape(); }
  TopoDS_Shape FirstShapeOf(const TopoDS_Shape& S) { return myOp.FirstShape(S); }
  TopoDS_Shape LastShape() { return myOp.LastShape(); }
  TopoDS_Shape LastShapeOf(const TopoDS_Shape& S) { return myOp.LastShape(S); }
  TopTools_ListOfShape Generated(const TopoDS_Shape& S) { return myOp.Generated(S); }
  TopTools_ListOfShape Modified(const TopoDS_Shape& S) { return myOp.Modified(S); }
  bool IsDeleted(const TopoDS_Shape& S) { return myOp.IsDeleted(S) == Standard_True; }

private:
  BRepPrimAPI_MakePrism myOp;
};

#if __has_include(<STEPCAFControl_Reader.hxx>) && __has_include(<STEPCAFControl_Writer.hxx>) && __has_include(<XCAFDoc_DocumentTool.hxx>) && __has_include(<XCAFDoc_ShapeTool.hxx>) && __has_include(<XCAFDoc_ColorTool.hxx>) && __has_include(<TDocStd_Document.hxx>) && __has_include(<Interface_Static.hxx>) && __has_include(<Quantity_Color.hxx>)
#include <Interface_Static.hxx>
#include <Quantity_Color.hxx>
#include <STEPCAFControl_Reader.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <TDocStd_Document.hxx>
#include <TDF_Label.hxx>
#include <TDF_LabelSequence.hxx>
#include <TDataStd_Name.hxx>
#include <UnitsMethods_LengthUnit.hxx>
#include <XCAFDoc_ColorTool.hxx>
#include <XCAFDoc_ColorType.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <unordered_map>

/**
 * Minimal C++ XCAF Facade for OCCT 8.0.2 (activated only when BUILD_AF=ON).
 * Exposes 5 high-level methods without leaking TDocStd_Document / TDF_Label to JS.
 * Handles dirty-flag deferred UpdateAssemblies() and OCCT Bug #32977 color lookup.
 */
class FwcXcafFacade {
public:
  FwcXcafFacade() : myNextDocId(1), myNextLabelId(1) {}

  int CreateDocument() {
    const int docId = myNextDocId++;
    DocState state;
    state.doc = new TDocStd_Document("MDTV-XCAF");
    state.dirty = false;
    XCAFDoc_DocumentTool::SetLengthUnit(state.doc, 1.0, UnitsMethods_LengthUnit_Millimeter);
    myDocs.emplace(docId, std::move(state));
    return docId;
  }

  void DestroyDocument(int docId) {
    myDocs.erase(docId);
  }

  int AddPrototype(
    int docId,
    const TopoDS_Shape& shape,
    const std::string& name,
    bool hasColor,
    double r,
    double g,
    double b
  ) {
    auto it = myDocs.find(docId);
    if (it == myDocs.end() || it->second.doc.IsNull()) return -1;
    auto shapeTool = XCAFDoc_DocumentTool::ShapeTool(it->second.doc->Main());
    auto colorTool = XCAFDoc_DocumentTool::ColorTool(it->second.doc->Main());
    TDF_Label label = shapeTool->AddShape(shape, Standard_False);
    if (!name.empty()) {
      TDataStd_Name::Set(label, TCollection_ExtendedString(name.c_str(), Standard_True));
    }
    if (hasColor) {
      colorTool->SetColor(label, Quantity_Color(r, g, b, Quantity_TOC_RGB), XCAFDoc_ColorSurf);
    }
    const int handleId = myNextLabelId++;
    it->second.labels.emplace(handleId, label);
    it->second.dirty = true;
    return handleId;
  }

  int AddComponent(
    int docId,
    int parentLabelId,
    int protoLabelId,
    const std::vector<double>& m12RowMajor,
    const std::string& name,
    bool hasColor,
    double r,
    double g,
    double b
  ) {
    auto it = myDocs.find(docId);
    if (it == myDocs.end() || it->second.doc.IsNull() || m12RowMajor.size() < 12) return -1;
    const double det =
      m12RowMajor[0] * (m12RowMajor[5] * m12RowMajor[10] - m12RowMajor[6] * m12RowMajor[9]) -
      m12RowMajor[1] * (m12RowMajor[4] * m12RowMajor[10] - m12RowMajor[6] * m12RowMajor[8]) +
      m12RowMajor[2] * (m12RowMajor[4] * m12RowMajor[9] - m12RowMajor[5] * m12RowMajor[8]);
    if (std::abs(det - 1.0) > 1e-2) return -2;

    auto shapeTool = XCAFDoc_DocumentTool::ShapeTool(it->second.doc->Main());
    auto colorTool = XCAFDoc_DocumentTool::ColorTool(it->second.doc->Main());
    auto protoIt = it->second.labels.find(protoLabelId);
    if (protoIt == it->second.labels.end()) return -1;

    gp_Trsf trsf;
    trsf.SetValues(
      m12RowMajor[0], m12RowMajor[1], m12RowMajor[2], m12RowMajor[3],
      m12RowMajor[4], m12RowMajor[5], m12RowMajor[6], m12RowMajor[7],
      m12RowMajor[8], m12RowMajor[9], m12RowMajor[10], m12RowMajor[11]
    );
    TopLoc_Location loc(trsf);
    TDF_Label parentLabel;
    if (parentLabelId > 0) {
      auto pIt = it->second.labels.find(parentLabelId);
      if (pIt != it->second.labels.end()) parentLabel = pIt->second;
    } else {
      parentLabel = shapeTool->NewShape();
    }
    TDF_Label compLabel = shapeTool->AddComponent(parentLabel, protoIt->second, loc);
    if (!name.empty()) {
      TDataStd_Name::Set(compLabel, TCollection_ExtendedString(name.c_str(), Standard_True));
    }
    if (hasColor) {
      colorTool->SetColor(compLabel, Quantity_Color(r, g, b, Quantity_TOC_RGB), XCAFDoc_ColorSurf);
    }
    const int handleId = myNextLabelId++;
    it->second.labels.emplace(handleId, compLabel);
    it->second.dirty = true;
    return handleId;
  }

  bool FlushAndExportStep(int docId, bool schemaAp242, const std::string& memfsPath) {
    auto it = myDocs.find(docId);
    if (it == myDocs.end() || it->second.doc.IsNull()) return false;
    auto shapeTool = XCAFDoc_DocumentTool::ShapeTool(it->second.doc->Main());
    if (it->second.dirty) {
      shapeTool->UpdateAssemblies();
      it->second.dirty = false;
    }
    XCAFDoc_DocumentTool::SetLengthUnit(it->second.doc, 1.0, UnitsMethods_LengthUnit_Millimeter);
    Interface_Static::SetIVal("write.step.schema", schemaAp242 ? 5 : 3);
    STEPCAFControl_Writer writer;
    writer.SetColorMode(Standard_True);
    writer.SetNameMode(Standard_True);
    if (!writer.Transfer(it->second.doc, STEPControl_AsIs)) return false;
    return writer.Write(memfsPath.c_str()) == IFSelect_RetDone;
  }

private:
  struct DocState {
    opencascade::handle<TDocStd_Document> doc;
    std::unordered_map<int, TDF_Label> labels;
    bool dirty = false;
  };
  int myNextDocId;
  int myNextLabelId;
  std::unordered_map<int, DocState> myDocs;
};
#endif

#endif
