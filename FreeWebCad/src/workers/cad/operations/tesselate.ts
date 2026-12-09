/**
 * OpenCASCADE.js 拓撲實體網格細分與三角剖分提取管線
 * File: FreeWebCad/src/workers/cad/operations/tesselate.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二與鐵律三：
 * 1. 100% 依據 docs/ARCHITECTURE_MAPPING.md 第 4.6 節與 task-1.5-phase1-remediation.md 簽章
 * 2. 透過 OCCTScope RAII Disposer 管理所有中間 C++ WASM 實例，確保記憶體零洩漏
 * 3. 提取表面 Mesh (Face)、輪廓邊線 (Edge LineSegments) 與關鍵頂點 (Vertex Points)
 * 4. 建立子圖元唯一索引契約（buildSubShapeIndex / getSubShape），去重並消除共用圖元重複輸出
 * 5. 打包為 TransferableMeshPayload，供 Comlink.transfer 零拷貝傳遞
 */

import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Face, TopoDS_Edge, TopoDS_Vertex } from '../../../types/occ';
import { getFaceTriangulation } from '../occtCompat';
import type {
  MeshSolidSubRange,
  SubShapePrimitiveRange,
  TessellationMetrics,
  TessellationQualityPreset,
  TransferableMeshPayload,
} from '../../../types/worker-rpc';
import type { BoundingBox3D } from '../../../types/math';
import { OCCTScope } from '../OCCTScope';

import {
  type TesselateSolidMetadata,
  type AdaptiveTessellationParams,
  type TessellationOptions,
  type TesselateShapeOptions,
  type CleanTriangulationResult,
  type SubShapeKind,
  type SubShapeIndex,
  buildSubShapeIndex,
  getSubShape,
  buildFaceToSolidMap,
} from './tessellation/subShapeIndexer';
import {
  shapeHasCachedTriangulation,
  computeAdaptiveTessellationParams,
  cleanShapeTriangulation,
  cloneShapeWithoutTriangulation,
} from './tessellation/triangulationCleaner';

export {
  type TesselateSolidMetadata,
  type AdaptiveTessellationParams,
  type TessellationOptions,
  type TesselateShapeOptions,
  type CleanTriangulationResult,
  type SubShapeKind,
  type SubShapeIndex,
  buildSubShapeIndex,
  getSubShape,
  shapeHasCachedTriangulation,
  computeAdaptiveTessellationParams,
  cleanShapeTriangulation,
  cloneShapeWithoutTriangulation,
};

export function tesselateShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  featureId: string,
  linDeflectionOrOptions: number | TessellationOptions = 0.1,
  angDeflection = 0.4,
  legacyOptions?: TesselateShapeOptions
): TransferableMeshPayload {
  if (!shape || shape.IsNull()) {
    return {
      featureId,
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
      facePositions: new Float32Array(0),
      faceNormals: new Float32Array(0),
      faceIndices: new Uint32Array(0),
      faceIdMap: new Uint32Array(0),
      edgePositions: new Float32Array(0),
      edgeIdMap: new Uint32Array(0),
      vertexPositions: new Float32Array(0),
    };
  }

  const scope = new OCCTScope();

  try {
    const isOptionsCall =
      typeof linDeflectionOrOptions === 'object' && linDeflectionOrOptions !== null;
    const opts: TessellationOptions = isOptionsCall
      ? linDeflectionOrOptions
      : (legacyOptions ?? {});
    const quality: TessellationQualityPreset = opts.quality ?? 'QUALITY';
    const useAdaptive = isOptionsCall && opts.adaptive !== false;
    const useAnalyticalNormals = opts.useAnalyticalNormals !== false;

    let effectiveLinDeflection =
      typeof linDeflectionOrOptions === 'number'
        ? linDeflectionOrOptions
        : (opts.linearDeflection ?? 0.1);
    let effectiveAngDeflection =
      typeof linDeflectionOrOptions === 'number'
        ? angDeflection
        : (opts.angularDeflection ?? (quality === 'PREVIEW' ? 0.5 : 0.35));
    let diagonalLength = 0;

    if (useAdaptive) {
      const adaptiveParams = computeAdaptiveTessellationParams(oc, shape, quality, scope, {
        linearDeflection: opts.linearDeflection,
        angularDeflection: opts.angularDeflection,
      });
      effectiveLinDeflection = adaptiveParams.linearDeflection;
      effectiveAngDeflection = adaptiveParams.angularDeflection;
      diagonalLength = adaptiveParams.diagonalLength;
    }

    // 0. 嚴格隔離 BRepMesh_IncrementalMesh_2：一律於短命 Render Clone 離散化，絕不原地污染輸入形體之共享 TShape
    let meshTargetShape = shape;
    let copiedForClean = false;
    if (typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
      const needsDeepClean =
        opts.cleanCachedMesh === true ||
        shapeHasCachedTriangulation(oc, shape, scope);
      const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(shape, needsDeepClean, false));
      if (copier.IsDone()) {
        const copied = scope.track(copier.Shape());
        if (copied && !copied.IsNull()) {
          meshTargetShape = copied;
          copiedForClean = true;
        }
      }
    }

    // 1. 執行 B-Rep 多邊形三角細分（isRelative 與 inParallel 永遠必為 false）
    const incMesh = scope.track(
      new oc.BRepMesh_IncrementalMesh_2(
        meshTargetShape,
        effectiveLinDeflection,
        false,
        effectiveAngDeflection,
        false
      )
    );
    void incMesh;

    // 建立 0-based 唯一子圖元索引池（若有傳入 external subIndex 且未拷貝替換形體則直接複用）
    const subIndex =
      opts.subIndex && !copiedForClean
        ? opts.subIndex
        : buildSubShapeIndex(oc, meshTargetShape, scope);
    const solidMapping =
      opts.solidMetadata && opts.solidMetadata.length > 0
        ? buildFaceToSolidMap(oc, meshTargetShape, subIndex, opts.solidMetadata, scope)
        : null;

    // 2. 提取表面 Face Mesh (三角化與解析光滑法線 / 退化面叉積法線回退)
    const facePositionsList: number[] = [];
    const faceNormalsList: number[] = [];
    const faceIndicesList: number[] = [];
    const faceIdMapList: number[] = [];
    const faceRanges: SubShapePrimitiveRange[] = [];
    let analyticalNormalFaces = 0;
    let fallbackNormalFaces = 0;
    let identityTransformFaces = 0;

    const perSolidStats = solidMapping
      ? solidMapping.matchedKeys.map((solidKey, solidIndex) => ({
          solidKey,
          solidIndex,
          faceIndices: [] as number[],
          triangleStart: -1,
          triangleCount: 0,
        }))
      : null;

    const hasFacadeNormals = typeof oc.FwcKernelFacade?.ComputeFaceNormals === 'function';
    const hasLegacyNormals =
      typeof oc.StdPrs_ToolTriangulatedShape?.Normal === 'function' &&
      typeof oc.Poly_Connect_2 === 'function';
    const canUseAnalytical =
      useAnalyticalNormals &&
      (hasFacadeNormals || hasLegacyNormals) &&
      typeof oc.TColgp_Array1OfDir_2 === 'function';

    let globalVertexOffset = 0;

    for (let fIdx = 0; fIdx < subIndex.faceCount; fIdx++) {
      const faceShape = getSubShape(oc, subIndex, 'FACE', fIdx);
      const faceScope = new OCCTScope();
      const ownerSIdx = solidMapping ? solidMapping.faceOwnerSolidIdx[fIdx] : -1;
      const faceTriStart = faceIdMapList.length;

      try {
        const face: TopoDS_Face = faceScope.track(oc.TopoDS.Face_1(faceShape));
        const loc = faceScope.track(new oc.TopLoc_Location_1());
        const triHandle = faceScope.track(getFaceTriangulation(oc, face, loc));

        if (!triHandle.IsNull()) {
          const tri = triHandle.get();
          const nbNodes = tri.NbNodes();
          const nbTriangles = tri.NbTriangles();
          const isIdentityLoc = typeof loc.IsIdentity === 'function' ? loc.IsIdentity() : false;
          if (isIdentityLoc) {
            identityTransformFaces++;
          }
          const trsf = isIdentityLoc ? null : faceScope.track(loc.Transformation());

          const currentFaceStart = globalVertexOffset;

          // A. 提取 Face 頂點座標（loc.IsIdentity() 走零配置快速路徑）
          for (let i = 1; i <= nbNodes; i++) {
            const node = tri.Node(i);
            if (isIdentityLoc || !trsf) {
              facePositionsList.push(node.X(), node.Y(), node.Z());
            } else {
              const pnt = node.Transformed(trsf);
              facePositionsList.push(pnt.X(), pnt.Y(), pnt.Z());
              pnt.delete();
            }
            faceNormalsList.push(0, 0, 0);
            node.delete();
            globalVertexOffset++;
          }

          // A.2 嘗試透過 FwcKernelFacade.ComputeFaceNormals（或舊版 StdPrs_ToolTriangulatedShape.Normal）求精確解析曲面光滑法線
          let usedAnalyticalForFace = false;
          if (canUseAnalytical && nbNodes > 0) {
            try {
              const normalsArr = faceScope.track(new oc.TColgp_Array1OfDir_2!(1, nbNodes));
              let validAll = true;
              if (hasFacadeNormals) {
                validAll = oc.FwcKernelFacade!.ComputeFaceNormals(face, normalsArr);
              } else {
                const pc = faceScope.track(new oc.Poly_Connect_2!(triHandle));
                oc.StdPrs_ToolTriangulatedShape!.Normal!(face, pc, normalsArr);
              }

              if (validAll) {
                for (let i = 1; i <= nbNodes; i++) {
                  const dir = normalsArr.Value(i);
                  let nx = 0;
                  let ny = 0;
                  let nz = 0;
                  if (isIdentityLoc || !trsf) {
                    nx = dir.X();
                    ny = dir.Y();
                    nz = dir.Z();
                  } else if (typeof dir.Transformed === 'function') {
                    const worldDir = dir.Transformed(trsf);
                    nx = worldDir.X();
                    ny = worldDir.Y();
                    nz = worldDir.Z();
                    worldDir.delete();
                  } else {
                    const lx = dir.X();
                    const ly = dir.Y();
                    const lz = dir.Z();
                    nx = trsf.Value(1, 1) * lx + trsf.Value(1, 2) * ly + trsf.Value(1, 3) * lz;
                    ny = trsf.Value(2, 1) * lx + trsf.Value(2, 2) * ly + trsf.Value(2, 3) * lz;
                    nz = trsf.Value(3, 1) * lx + trsf.Value(3, 2) * ly + trsf.Value(3, 3) * lz;
                  }
                  dir.delete();

                  const nLen = Math.hypot(nx, ny, nz);
                  if (!Number.isFinite(nLen) || nLen <= 1e-7) {
                    validAll = false;
                    break;
                  }
                  const baseIdx = (currentFaceStart + i - 1) * 3;
                  faceNormalsList[baseIdx] = nx / nLen;
                  faceNormalsList[baseIdx + 1] = ny / nLen;
                  faceNormalsList[baseIdx + 2] = nz / nLen;
                }
              }

              if (validAll) {
                usedAnalyticalForFace = true;
                analyticalNormalFaces++;
              } else {
                for (let i = 0; i < nbNodes; i++) {
                  const baseIdx = (currentFaceStart + i) * 3;
                  faceNormalsList[baseIdx] = 0;
                  faceNormalsList[baseIdx + 1] = 0;
                  faceNormalsList[baseIdx + 2] = 0;
                }
              }
            } catch {
              for (let i = 0; i < nbNodes; i++) {
                const baseIdx = (currentFaceStart + i) * 3;
                faceNormalsList[baseIdx] = 0;
                faceNormalsList[baseIdx + 1] = 0;
                faceNormalsList[baseIdx + 2] = 0;
              }
            }
          }

          if (!usedAnalyticalForFace) {
            fallbackNormalFaces++;
          }

          // B. 提取 Face 三角面索引並判定朝向
          const faceOrientation =
            typeof face.Orientation_1 === 'function' ? face.Orientation_1() : face.Orientation();
          const reversedVal =
            typeof oc.TopAbs_Orientation.TopAbs_REVERSED === 'object' &&
            oc.TopAbs_Orientation.TopAbs_REVERSED !== null &&
            'value' in oc.TopAbs_Orientation.TopAbs_REVERSED
              ? (oc.TopAbs_Orientation.TopAbs_REVERSED as { value: number }).value
              : Number(oc.TopAbs_Orientation.TopAbs_REVERSED);
          const currentVal =
            typeof faceOrientation === 'object' && faceOrientation !== null && 'value' in faceOrientation
              ? (faceOrientation as { value: number }).value
              : Number(faceOrientation);
          const isReversed = currentVal === reversedVal;

          for (let i = 1; i <= nbTriangles; i++) {
            const triangle = tri.Triangle(i);
            let n1 = triangle.Value(1);
            let n2 = triangle.Value(2);
            let n3 = triangle.Value(3);

            if (isReversed) {
              const tmp = n2;
              n2 = n3;
              n3 = tmp;
            }

            const i1 = currentFaceStart + n1 - 1;
            const i2 = currentFaceStart + n2 - 1;
            const i3 = currentFaceStart + n3 - 1;

            faceIndicesList.push(i1, i2, i3);
            faceIdMapList.push(fIdx);

            if (!usedAnalyticalForFace) {
              const p1x = facePositionsList[i1 * 3];
              const p1y = facePositionsList[i1 * 3 + 1];
              const p1z = facePositionsList[i1 * 3 + 2];

              const p2x = facePositionsList[i2 * 3];
              const p2y = facePositionsList[i2 * 3 + 1];
              const p2z = facePositionsList[i2 * 3 + 2];

              const p3x = facePositionsList[i3 * 3];
              const p3y = facePositionsList[i3 * 3 + 1];
              const p3z = facePositionsList[i3 * 3 + 2];

              const v12x = p2x - p1x;
              const v12y = p2y - p1y;
              const v12z = p2z - p1z;

              const v13x = p3x - p1x;
              const v13y = p3y - p1y;
              const v13z = p3z - p1z;

              const nx = v12y * v13z - v12z * v13y;
              const ny = v12z * v13x - v12x * v13z;
              const nz = v12x * v13y - v12y * v13x;

              for (const vi of [i1, i2, i3]) {
                faceNormalsList[vi * 3] += nx;
                faceNormalsList[vi * 3 + 1] += ny;
                faceNormalsList[vi * 3 + 2] += nz;
              }
            }

            triangle.delete?.();
          }

          if (!usedAnalyticalForFace) {
            for (let i = 0; i < nbNodes; i++) {
              const baseIdx = (currentFaceStart + i) * 3;
              const nx = faceNormalsList[baseIdx];
              const ny = faceNormalsList[baseIdx + 1];
              const nz = faceNormalsList[baseIdx + 2];
              const len = Math.hypot(nx, ny, nz);
              if (len > 1e-7) {
                faceNormalsList[baseIdx] = nx / len;
                faceNormalsList[baseIdx + 1] = ny / len;
                faceNormalsList[baseIdx + 2] = nz / len;
              } else {
                faceNormalsList[baseIdx] = 0;
                faceNormalsList[baseIdx + 1] = 1;
                faceNormalsList[baseIdx + 2] = 0;
              }
            }
          }
        }
      } finally {
        faceScope.dispose();
      }

      const triCountAdded = faceIdMapList.length - faceTriStart;
      if (triCountAdded > 0) {
        faceRanges.push({
          id: fIdx,
          first: faceTriStart,
          count: triCountAdded,
        });
      }

      if (perSolidStats && ownerSIdx >= 0 && ownerSIdx < perSolidStats.length) {
        const stat = perSolidStats[ownerSIdx];
        stat.faceIndices.push(fIdx);
        if (triCountAdded > 0) {
          if (stat.triangleStart < 0) stat.triangleStart = faceTriStart;
          stat.triangleCount += triCountAdded;
        }
      }
    }

    // 3. 提取唯一輪廓與邊界 Edge LineSegments
    const edgePositionsList: number[] = [];
    const edgeIdMapList: number[] = [];
    const edgeRanges: SubShapePrimitiveRange[] = [];

    for (let eIdx = 0; eIdx < subIndex.edgeCount; eIdx++) {
      const edgeShape = getSubShape(oc, subIndex, 'EDGE', eIdx);
      const edgeScope = new OCCTScope();
      const edgeSegStart = edgeIdMapList.length;

      try {
        const edge: TopoDS_Edge = edgeScope.track(oc.TopoDS.Edge_1(edgeShape));
        const curve = edgeScope.track(new oc.BRepAdaptor_Curve_2(edge));
        const first = curve.FirstParameter();
        const last = curve.LastParameter();

        if (Number.isFinite(first) && Number.isFinite(last) && last > first) {
          const curveType = curve.GetType();
          const isLine =
            oc.GeomAbs_CurveType &&
            typeof oc.GeomAbs_CurveType.GeomAbs_Line === 'object' &&
            curveType.value === (oc.GeomAbs_CurveType.GeomAbs_Line as { value: number }).value;

          let segments = 24;
          if (isLine) {
            segments = 1;
          } else {
            let radius = 0;
            const isCircle =
              oc.GeomAbs_CurveType &&
              typeof oc.GeomAbs_CurveType.GeomAbs_Circle === 'object' &&
              curveType.value === (oc.GeomAbs_CurveType.GeomAbs_Circle as { value: number }).value;

            if (
              isCircle &&
              typeof (curve as unknown as { Circle?: () => { Radius?: () => number; delete?: () => void } }).Circle ===
                'function'
            ) {
              try {
                const circ = (
                  curve as unknown as { Circle: () => { Radius?: () => number; delete?: () => void } }
                ).Circle();
                if (circ && typeof circ.Radius === 'function') {
                  radius = circ.Radius();
                }
                circ?.delete?.();
              } catch {
                // fallback to 3-point sampling below
              }
            }

            if (radius <= 0) {
              const t1 = first;
              const t2 = first + (last - first) * 0.333333;
              const t3 = first + (last - first) * 0.666667;
              const p1 = curve.Value(t1);
              const p2 = curve.Value(t2);
              const p3 = curve.Value(t3);

              const dx12 = p2.X() - p1.X();
              const dy12 = p2.Y() - p1.Y();
              const dz12 = p2.Z() - p1.Z();
              const a = Math.hypot(dx12, dy12, dz12);

              const dx23 = p3.X() - p2.X();
              const dy23 = p3.Y() - p2.Y();
              const dz23 = p3.Z() - p2.Z();
              const b = Math.hypot(dx23, dy23, dz23);

              const dx13 = p3.X() - p1.X();
              const dy13 = p3.Y() - p1.Y();
              const dz13 = p3.Z() - p1.Z();
              const c = Math.hypot(dx13, dy13, dz13);

              const cx = dy12 * dz13 - dz12 * dy13;
              const cy = dz12 * dx13 - dx12 * dz13;
              const cz = dx12 * dy13 - dy12 * dx13;
              const crossLen = Math.hypot(cx, cy, cz);

              if (crossLen > 1e-7 && a > 1e-7 && b > 1e-7 && c > 1e-7) {
                radius = (a * b * c) / (2 * crossLen);
              }

              p1.delete?.();
              p2.delete?.();
              p3.delete?.();
            }

            let curveLength = 0;
            if (isCircle && radius > 0) {
              curveLength = radius * (last - first);
            } else {
              const N_SAMPLE = 8;
              const dt = (last - first) / N_SAMPLE;
              let pPrev = curve.Value(first);
              for (let k = 1; k <= N_SAMPLE; k++) {
                const pNext = curve.Value(first + k * dt);
                curveLength += Math.hypot(pNext.X() - pPrev.X(), pNext.Y() - pPrev.Y(), pNext.Z() - pPrev.Z());
                pPrev.delete?.();
                pPrev = pNext;
              }
              pPrev.delete?.();
            }

            if (radius > 1e-5 && effectiveLinDeflection > 0 && curveLength > 1e-5) {
              const lStep = 2 * Math.sqrt(2 * radius * effectiveLinDeflection);
              if (lStep > 1e-6) {
                const calculatedSegments = Math.ceil(curveLength / lStep);
                segments = Math.min(256, Math.max(24, calculatedSegments));
              }
            }
          }
          const step = (last - first) / segments;

          let prevPnt = curve.Value(first);
          for (let s = 1; s <= segments; s++) {
            const currentParam = first + s * step;
            const currentPnt = curve.Value(currentParam);

            edgePositionsList.push(
              prevPnt.X(),
              prevPnt.Y(),
              prevPnt.Z(),
              currentPnt.X(),
              currentPnt.Y(),
              currentPnt.Z()
            );
            edgeIdMapList.push(eIdx);

            prevPnt.delete();
            prevPnt = currentPnt;
          }
          prevPnt.delete();
        }
      } catch (err) {
        console.warn(`Edge ${eIdx} curve evaluation warning:`, err);
      } finally {
        edgeScope.dispose();
      }

      const edgeSegAdded = edgeIdMapList.length - edgeSegStart;
      if (edgeSegAdded > 0) {
        edgeRanges.push({
          id: eIdx,
          first: edgeSegStart,
          count: edgeSegAdded,
        });
      }
    }

    // 4. 提取唯一關鍵頂點 Vertex Points
    const vertexPositionsList: number[] = [];

    for (let vIdx = 0; vIdx < subIndex.vertexCount; vIdx++) {
      const vertShape = getSubShape(oc, subIndex, 'VERTEX', vIdx);
      const vertScope = new OCCTScope();

      try {
        const vert: TopoDS_Vertex = vertScope.track(oc.TopoDS.Vertex_1(vertShape));
        const pnt = vertScope.track(oc.BRep_Tool.Pnt(vert));

        vertexPositionsList.push(pnt.X(), pnt.Y(), pnt.Z());
      } finally {
        vertScope.dispose();
      }
    }

    // 5. 計算模型 AABB Bounding Box
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    const sourcePositions =
      facePositionsList.length > 0
        ? facePositionsList
        : edgePositionsList.length > 0
          ? edgePositionsList
          : vertexPositionsList;

    if (sourcePositions.length > 0) {
      for (let i = 0; i < sourcePositions.length; i += 3) {
        const x = sourcePositions[i];
        const y = sourcePositions[i + 1];
        const z = sourcePositions[i + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    } else {
      minX = minY = minZ = maxX = maxY = maxZ = 0;
    }

    const boundingBox: BoundingBox3D = {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
    };

    const solidSubRanges: MeshSolidSubRange[] | undefined = perSolidStats
      ? perSolidStats
          .filter((s) => s.faceIndices.length > 0)
          .map((s) => ({
            solidKey: s.solidKey,
            solidIndex: s.solidIndex,
            faceIndices: s.faceIndices,
            triangleStart: Math.max(0, s.triangleStart),
            triangleCount: s.triangleCount,
          }))
      : undefined;

    const tessellationMeta: TessellationMetrics = {
      quality,
      linearDeflection: effectiveLinDeflection,
      angularDeflection: effectiveAngDeflection,
      diagonalLength,
      analyticalNormalFaces,
      fallbackNormalFaces,
      identityTransformFaces,
    };

    return {
      featureId,
      boundingBox,
      ...(solidSubRanges && solidSubRanges.length > 0 ? { solidSubRanges } : {}),
      faceRanges,
      edgeRanges,
      tessellationMeta,
      facePositions: new Float32Array(facePositionsList),
      faceNormals: new Float32Array(faceNormalsList),
      faceIndices: new Uint32Array(faceIndicesList),
      faceIdMap: new Uint32Array(faceIdMapList),
      edgePositions: new Float32Array(edgePositionsList),
      edgeIdMap: new Uint32Array(edgeIdMapList),
      vertexPositions: new Float32Array(vertexPositionsList),
    };
  } finally {
    scope.dispose();
  }
}

// ==========================================
// 草圖線框細分與軸線解析向後相容重導出
// ==========================================
export type { SketchWireframeTessellationResult } from './sketchWireframeTesselate';
export {
  tessellateSketchWireframe,
  resolveSketchLineEntityIdFromEdge,
  resolveAxisRefFromSelectedEdge,
} from './sketchWireframeTesselate';

export { findSubShapeRangeByPrimitive } from '../../../utils/subShapeRangeLookup';
