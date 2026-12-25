/**
 * SolidWorks 風格 3D 邊界圓角屬性面板 (Fillet3DPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx
 *
 * 嚴格區隔於 2D 草圖圓角面板 (FilletPropertyPanel.tsx)
 * 規格：
 * 1. 綠勾 ✓ 與紅叉 ✗ 確認控制列 (支援 Enter / Esc 與 ConfirmCorner 同步)
 * 2. 支援模式切換：「固定半徑 (Constant)」⇄「變化半徑 (Variable)」
 * 3. 邊線選取清單：即時同步視埠中 selectedSubShapes (EDGE / FACE)，支援「選取面邊界」與單一/一鍵清除
 * 4. 變化半徑模式：支援起終點 V1/V2 半徑、一鍵反轉 (Swap V1/V2)、多個 u ∈ (0, 1) 中間控制站點、
 *    平滑/線性過渡模式切換，並與 3D 視埠 VariableFilletOverlay 雙向連動
 * 5. 半徑與比例輸入框完整支援全域變數與純手寫 mathExpressionParser 算式解析
 * 6. 即時琥珀色半透明預覽 (CADWorker.generateFeaturePreview)
 */

import {
  FilletFeature,
  FilletTransitionMode,
  SetbackPatchContinuity,
  SetbackVertexSpec,
} from '../../../types/features';
import { TopoSubShapeRef } from '../../../types/tnp';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import {
  estimateMinimumSetbackDistance,
  IncidentEdgeCandidate,
} from '../components/setbackUiUtils';

export interface ControlPointDraft {
  id: string;
  uExpr: string;
  radiusExpr: string;
}

export interface VariableSpecDraft {
  edgeRef: TopoSubShapeRef;
  startRadiusExpr: string;
  endRadiusExpr: string;
  controlPoints: ControlPointDraft[];
  transitionMode: FilletTransitionMode;
}

export interface SetbackEdgeDistanceDraft {
  edgeRef: TopoSubShapeRef;
  distanceExpr: string;
}

export interface SetbackVertexDraft {
  vertexRef: TopoSubShapeRef;
  edgeDistances: SetbackEdgeDistanceDraft[];
  continuity: SetbackPatchContinuity;
  shoulderRatio: number;
  allowQuadFallback: boolean;
}

export function buildSetbackDraftsFromFeature(
  feature: FilletFeature | undefined
): SetbackVertexDraft[] {
  if (!feature?.setbackVertices?.length) return [];
  return feature.setbackVertices.map((sv) => ({
    vertexRef: sv.vertexRef,
    edgeDistances: sv.edgeDistances.map((ed) => ({
      edgeRef: ed.edgeRef,
      distanceExpr: String(ed.setbackDistance),
    })),
    continuity: sv.continuity ?? 'G1',
    shoulderRatio: sv.shoulderRatio ?? 0.65,
    allowQuadFallback: sv.allowQuadFallback !== false,
  }));
}

export function buildVariableDraftsFromFeature(
  feature: FilletFeature | undefined
): VariableSpecDraft[] {
  if (!feature?.variableSpecs?.length) return [];
  return feature.variableSpecs.map((spec, idx) => ({
    edgeRef: spec.edgeRef,
    startRadiusExpr: String(spec.startRadius),
    endRadiusExpr: String(spec.endRadius),
    controlPoints: (spec.controlPoints ?? []).map((cp, cpIdx) => ({
      id: `cp-${feature.id}-${idx}-${cpIdx}`,
      uExpr: String(cp.u),
      radiusExpr: String(cp.radius),
    })),
    transitionMode: spec.transitionMode ?? 'SMOOTH',
  }));
}





export interface ParsedSetbackSpecsResult {
  specs: SetbackVertexSpec[];
  validationError: string | null;
  warnings: string[];
  dMinByVertexEdge: Record<string, { dMin: number; edgeLength: number }>;
}

export function evaluateSetbackSpecs(
  setbackDrafts: SetbackVertexDraft[],
  vertexIncidentCandidates: Map<string, IncidentEdgeCandidate[]>,
  getEdgeRadius: (edgeRef: TopoSubShapeRef) => number,
  variableMap: Record<string, number>
): ParsedSetbackSpecsResult {
    const SETBACK_OVERLAP_EPS = 1e-4;
    const specs: SetbackVertexSpec[] = [];
    const warnings: string[] = [];
    const dMinByVertexEdge: Record<string, { dMin: number; edgeLength: number }> = {};
    const edgeDistanceSum = new Map<
      string,
      { sum: number; length: number; localIndex: number; vertexKeys: Set<string> }
    >();
    let validationError: string | null = null;

    for (const sv of setbackDrafts) {
      const vertexKey = sv.vertexRef.persistentId || `v:${sv.vertexRef.localIndex}`;
      const seenEdgesInVertex = new Set<string>();
      const candidates =
        vertexIncidentCandidates.get(sv.vertexRef.persistentId) ??
        sv.edgeDistances.map((ed) => ({
          edgeRef: ed.edgeRef,
          tangentFromVertex: ed.edgeRef.fingerprint?.normalOrDirection ?? { x: 1, y: 0, z: 0 },
          edgeLength: ed.edgeRef.fingerprint?.areaOrLength ?? 0,
        }));

      const edgeDistances: SetbackVertexSpec['edgeDistances'] = [];
      for (let i = 0; i < sv.edgeDistances.length; i++) {
        const ed = sv.edgeDistances[i];
        const candIdx = candidates.findIndex(
          (c) =>
            c.edgeRef.persistentId === ed.edgeRef.persistentId ||
            c.edgeRef.localIndex === ed.edgeRef.localIndex
        );
        const resolvedCand = candIdx >= 0 ? candidates[candIdx] : candidates[i];
        const dMin =
          candIdx >= 0
            ? estimateMinimumSetbackDistance(candIdx, candidates, getEdgeRadius)
            : Number((getEdgeRadius(ed.edgeRef) * 1.05).toFixed(3));
        const edgeLength = resolvedCand?.edgeLength ?? ed.edgeRef.fingerprint?.areaOrLength ?? 0;
        const mapKey = `${sv.vertexRef.persistentId}::${ed.edgeRef.persistentId}`;
        dMinByVertexEdge[mapKey] = { dMin, edgeLength };

        const edgeKey = ed.edgeRef.sourceFeatureId
          ? `${ed.edgeRef.sourceFeatureId}:${ed.edgeRef.localIndex}`
          : ed.edgeRef.persistentId;
        if (seenEdgesInVertex.has(edgeKey)) {
          validationError =
            validationError ??
            `頂點 <${sv.vertexRef.localIndex}> 對邊線 <${ed.edgeRef.localIndex}> 重複設定退縮距離`;
        }
        seenEdgesInVertex.add(edgeKey);

        const dRes = parseMathExpression(ed.distanceExpr, 'mm', variableMap);
        if (!dRes.success || !Number.isFinite(dRes.value) || dRes.value <= 0) {
          validationError =
            validationError ??
            `頂點 <${sv.vertexRef.localIndex}> 邊線 <${ed.edgeRef.localIndex}> 縮進距離必須為大於 0 之有限正數`;
          continue;
        }
        if (edgeLength > 0 && dRes.value >= edgeLength - SETBACK_OVERLAP_EPS) {
          validationError =
            validationError ??
            `頂點 <${sv.vertexRef.localIndex}> 邊線 <${ed.edgeRef.localIndex}> 縮進距離 (${dRes.value.toFixed(2)} mm) 大於或等於邊長 (${edgeLength.toFixed(2)} mm)`;
        }
        if (dRes.value < dMin) {
          warnings.push(
            `頂點 <${sv.vertexRef.localIndex}> 邊線 <${ed.edgeRef.localIndex}> 縮進距離 ${dRes.value.toFixed(2)} mm 低於自然停止下限 d_min ≈ ${dMin.toFixed(2)} mm`
          );
        }

        const acc = edgeDistanceSum.get(edgeKey);
        if (acc) {
          acc.sum += dRes.value;
          acc.length = Math.max(acc.length, edgeLength);
          acc.vertexKeys.add(vertexKey);
        } else {
          edgeDistanceSum.set(edgeKey, {
            sum: dRes.value,
            length: edgeLength,
            localIndex: ed.edgeRef.localIndex,
            vertexKeys: new Set([vertexKey]),
          });
        }

        edgeDistances.push({
          edgeRef: ed.edgeRef,
          setbackDistance: dRes.value,
        });
      }

      if (edgeDistances.length > 0) {
        specs.push({
          vertexRef: sv.vertexRef,
          edgeDistances,
          continuity: sv.continuity,
          shoulderRatio: sv.shoulderRatio,
          allowQuadFallback: sv.allowQuadFallback,
        });
      }
    }

    for (const acc of edgeDistanceSum.values()) {
      if (acc.vertexKeys.size >= 2 && acc.length > 0 && acc.sum >= acc.length - SETBACK_OVERLAP_EPS) {
        const msg = `邊線 <${acc.localIndex}> 雙端頂點縮進距離總和 (${acc.sum.toFixed(2)} mm) 重疊或超過邊長 (${acc.length.toFixed(2)} mm)`;
        validationError = validationError ?? msg;
        warnings.push(msg);
      }
    }

    return { specs, validationError, warnings, dMinByVertexEdge };
}
