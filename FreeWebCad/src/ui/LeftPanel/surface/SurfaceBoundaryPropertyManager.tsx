/**
 * SolidWorks 風格 3D 邊界曲面屬性面板 (SurfaceBoundaryPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/surface/SurfaceBoundaryPropertyManager.tsx
 */

import React from 'react';
import {
  Grid,
  Layers,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  AlertTriangle,
  AlertCircle,
  Crosshair,
  Sliders,
} from 'lucide-react';
import type {
  SurfaceBoundaryContinuity,
  SurfaceBoundaryEdgeSpec,
  SurfaceBoundaryStyle,
} from '../../../types/features';

import type { TopoSubShapeRef } from '../../../types/tnp';
import { PropertyManagerHeader } from '../components/PropertyManagerHeader';
import {
  useSurfaceBoundaryController,
  type DirectionBucket,
  CONTINUITY_OPTIONS,
  STYLE_OPTIONS,
  isTopoSubShapeRef,
  formatEdgeLabel,
} from './boundary/useSurfaceBoundaryController';

export const SurfaceBoundaryPropertyManager: React.FC = () => {
  const {
    pickTarget,
    activatePickTarget,
    addSelectedEdges,
    sketchEntityOptions,
    addSketchEdge,
    sketchNameMap,
    moveEdgeSpec,
    removeEdgeSpec,
    updateEdgeSpec,
    editingFeature,
    handleConfirm,
    handleCancel,
    errorMessage,
    conflictWarnings,
    direction1Curves,
    dir1SketchPickKey,
    setDir1SketchPickKey,
    direction2Curves,
    dir2SketchPickKey,
    setDir2SketchPickKey,
    passingPoints,
    availableDatumPoints,
    handleAddDatumPointCoords,
    pointCoordsExpr,
    setPointCoordsExpr,
    handleAddCoordPoint,
    setPassingPoints,
    style,
    setStyle,
    tryFormSolid,
    setTryFormSolid,
    mergeSolids,
    setMergeSolids,
    toleranceExpr,
    setToleranceExpr,
  } = useSurfaceBoundaryController();

  const renderEdgeSection = (
    bucket: DirectionBucket,
    title: string,
    curves: SurfaceBoundaryEdgeSpec[],
    sketchPickKey: string,
    setSketchPickKey: (val: string) => void,
    minBadgeText: string
  ) => {
    const isPickingThisBucket =
      (bucket === 'DIR1' && pickTarget.kind === 'DIR1_EDGE') ||
      (bucket === 'DIR2' && pickTarget.kind === 'DIR2_EDGE');

    return (
      <div className="bg-[#0d1117]/70 border border-slate-700/80 rounded p-2.5 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-slate-300 font-semibold">
            <Layers className="w-3.5 h-3.5 text-cyan-400" />
            <span>{title}</span>
          </div>
          <span className="text-[10px] text-slate-400">
            {curves.length} 條 · {minBadgeText}
          </span>
        </div>

        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() =>
              activatePickTarget({
                kind: bucket === 'DIR1' ? 'DIR1_EDGE' : 'DIR2_EDGE',
              })
            }
            className={`flex-1 py-1 px-2 rounded text-[11px] border flex items-center justify-center gap-1 transition-colors ${
              isPickingThisBucket
                ? 'bg-cyan-950/60 border-cyan-500 text-cyan-200'
                : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <Crosshair className="w-3 h-3" />
            <span>視埠拾取邊線</span>
          </button>
          <button
            type="button"
            onClick={() => addSelectedEdges(bucket)}
            className="px-2 py-1 rounded text-[11px] bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700"
            title="將目前視埠選中的 3D 邊線加入列表"
          >
            + 當前選取
          </button>
        </div>

        {sketchEntityOptions.length > 0 && (
          <div className="flex gap-1.5">
            <select
              value={sketchPickKey}
              onChange={(e) => setSketchPickKey(e.target.value)}
              className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-200"
            >
              {sketchEntityOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => addSketchEdge(bucket)}
              className="px-2 py-1 bg-cyan-800/70 hover:bg-cyan-700 text-white rounded text-[11px] flex items-center gap-1"
            >
              <Plus className="w-3 h-3" />
              草圖邊線
            </button>
          </div>
        )}

        <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
          {curves.map((spec, idx) => {
            const isTopo = isTopoSubShapeRef(spec.edgeRef);
            const showTangentOptions = spec.continuity !== 'C0';
            const isPickingSupport =
              pickTarget.kind === 'SUPPORT_FACE' &&
              pickTarget.bucket === bucket &&
              pickTarget.index === idx;

            return (
              <div
                key={`${bucket}-${idx}-${isTopo ? (spec.edgeRef as TopoSubShapeRef).persistentId : (spec.edgeRef as { sketchId: string; entityId: string }).entityId}`}
                className="bg-slate-900/90 border border-slate-700/80 rounded p-2 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-[11px] text-slate-200 font-medium">
                    #{idx + 1} {formatEdgeLabel(spec.edgeRef, sketchNameMap)}
                  </span>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => moveEdgeSpec(bucket, idx, -1)}
                      disabled={idx === 0}
                      className="p-0.5 text-slate-400 hover:text-white disabled:opacity-30"
                      title="上移"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveEdgeSpec(bucket, idx, 1)}
                      disabled={idx === curves.length - 1}
                      className="p-0.5 text-slate-400 hover:text-white disabled:opacity-30"
                      title="下移"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeEdgeSpec(bucket, idx)}
                      className="p-0.5 text-red-400 hover:text-red-300"
                      title="移除"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-slate-400 shrink-0">連續性</span>
                  <select
                    aria-label={`${bucket}-continuity-${idx}`}
                    value={spec.continuity}
                    onChange={(e) => {
                      const nextCont = e.target.value as SurfaceBoundaryContinuity;
                      updateEdgeSpec(bucket, idx, (prev) => ({
                        ...prev,
                        continuity: nextCont,
                        tangentDirection:
                          nextCont !== 'C0' && !isTopo && !prev.tangentDirection
                            ? { x: 0, y: 1, z: 0 }
                            : prev.tangentDirection,
                        tangentWeight:
                          nextCont !== 'C0' ? (prev.tangentWeight ?? 1.0) : prev.tangentWeight,
                      }));
                    }}
                    className="flex-1 bg-slate-800 border border-slate-700 rounded px-1.5 py-0.5 text-[11px] text-slate-200"
                  >
                    {CONTINUITY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {showTangentOptions && (
                  <div className="bg-slate-950/60 border border-slate-800 rounded p-1.5 space-y-1.5">
                    {isTopo && (
                      <div className="flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            activatePickTarget({
                              kind: 'SUPPORT_FACE',
                              bucket,
                              index: idx,
                            })
                          }
                          className={`flex-1 px-2 py-0.5 rounded text-[10px] border truncate text-left ${
                            isPickingSupport
                              ? 'bg-emerald-950/60 border-emerald-500 text-emerald-200'
                              : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800'
                          }`}
                        >
                          {spec.supportFaceRef
                            ? `支撐面: ${spec.supportFaceRef.persistentId}`
                            : '拾取鄰接支撐面 (FACE)'}
                        </button>
                        {spec.supportFaceRef && (
                          <button
                            type="button"
                            onClick={() =>
                              updateEdgeSpec(bucket, idx, (prev) => ({
                                ...prev,
                                supportFaceRef: undefined,
                              }))
                            }
                            className="text-[10px] text-slate-400 hover:text-red-300 px-1"
                          >
                            清除
                          </button>
                        )}
                      </div>
                    )}

                    {(!isTopo || !spec.supportFaceRef) && (
                      <div className="space-y-1">
                        <div className="text-[10px] text-amber-300/90">
                          {isTopo
                            ? '無支撐面 — 可選虛擬相切帶方向向量'
                            : '草圖邊線虛擬相切帶 (tangentDirection)'}
                        </div>
                        <div className="grid grid-cols-3 gap-1">
                          {(['x', 'y', 'z'] as const).map((axis) => (
                            <label key={axis} className="block">
                              <span className="text-[9px] text-slate-500 uppercase">{axis}</span>
                              <input
                                type="number"
                                step="0.1"
                                value={spec.tangentDirection?.[axis] ?? 0}
                                onChange={(e) => {
                                  const num = Number(e.target.value);
                                  updateEdgeSpec(bucket, idx, (prev) => ({
                                    ...prev,
                                    tangentDirection: {
                                      x: prev.tangentDirection?.x ?? 0,
                                      y: prev.tangentDirection?.y ?? 1,
                                      z: prev.tangentDirection?.z ?? 0,
                                      [axis]: Number.isFinite(num) ? num : 0,
                                    },
                                  }));
                                }}
                                className="w-full bg-slate-900 border border-slate-700 rounded px-1 py-0.5 text-[10px] text-slate-200 font-mono"
                              />
                            </label>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] text-slate-400">切線影響權重</span>
                      <input
                        type="number"
                        step="0.1"
                        min="0.1"
                        max="3"
                        value={spec.tangentWeight ?? 1.0}
                        onChange={(e) => {
                          const w = Number(e.target.value);
                          updateEdgeSpec(bucket, idx, (prev) => ({
                            ...prev,
                            tangentWeight: Number.isFinite(w) ? Math.max(0.1, Math.min(3, w)) : 1.0,
                          }));
                        }}
                        className="w-20 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-[10px] text-slate-200 font-mono text-right"
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {curves.length === 0 && (
            <div className="text-[11px] text-slate-500 italic py-1.5 text-center">
              尚未加入曲線 — 請從視埠選取邊線或下拉加入草圖圖元
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full bg-[#1e2430] text-slate-200 text-xs select-none">
      <PropertyManagerHeader
        title={editingFeature ? '編輯邊界曲面 (Boundary Surface)' : '邊界曲面 (Boundary Surface)'}
        icon={<Grid className="w-4 h-4 text-cyan-400" />}
        onConfirm={() => void handleConfirm()}
        onCancel={handleCancel}
        confirmTestId="surface-boundary-pm-confirm"
        cancelTestId="surface-boundary-pm-cancel"
      />

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {errorMessage && (
          <div className="bg-red-950/60 border border-red-700/70 rounded p-2 text-red-200 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {conflictWarnings.length > 0 && (
          <div
            data-testid="boundary-corner-warning"
            className="bg-amber-950/50 border border-amber-600/60 rounded p-2 text-amber-200 space-y-1"
          >
            {conflictWarnings.map((warn, i) => (
              <div key={i} className="flex items-start gap-1.5 text-[11px]">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                <span>{warn}</span>
              </div>
            ))}
          </div>
        )}

        {/* 1. 方向 1 (U 向) */}
        {renderEdgeSection(
          'DIR1',
          '方向 1 — U 向主輪廓',
          direction1Curves,
          dir1SketchPickKey,
          setDir1SketchPickKey,
          '至少 2 條'
        )}

        {/* 2. 方向 2 (V 向) */}
        {renderEdgeSection(
          'DIR2',
          '方向 2 — V 向導引／側邊界',
          direction2Curves,
          dir2SketchPickKey,
          setDir2SketchPickKey,
          '可選 0 或 >=2 條'
        )}

        {/* 3. 內部通過點 */}
        <div className="bg-[#0d1117]/70 border border-slate-700/80 rounded p-2.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-slate-300 font-semibold">內部通過點約束 (Passing Points)</span>
            <span className="text-[10px] text-slate-400">{passingPoints.length} 點</span>
          </div>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => activatePickTarget({ kind: 'PASSING_POINT' })}
              className={`flex-1 py-1 px-2 rounded text-[11px] border ${
                pickTarget.kind === 'PASSING_POINT'
                  ? 'bg-cyan-950/60 border-cyan-500 text-cyan-200'
                  : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
              }`}
            >
              視埠點選頂點 (VERTEX)
            </button>
            {availableDatumPoints.length > 0 && (
              <button
                type="button"
                onClick={() => handleAddDatumPointCoords(availableDatumPoints[0])}
                className="px-2 py-1 rounded text-[11px] bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700"
              >
                + {availableDatumPoints[0].name}
              </button>
            )}
          </div>
          <div className="grid grid-cols-4 gap-1 items-end">
            {(['x', 'y', 'z'] as const).map((axis) => (
              <label key={axis} className="block">
                <span className="text-[9px] text-slate-500 uppercase">{axis} (mm)</span>
                <input
                  type="text"
                  value={pointCoordsExpr[axis]}
                  onChange={(e) =>
                    setPointCoordsExpr((prev) => ({ ...prev, [axis]: e.target.value }))
                  }
                  className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-[11px] text-slate-200 font-mono"
                />
              </label>
            ))}
            <button
              type="button"
              onClick={handleAddCoordPoint}
              className="py-1 px-2 bg-cyan-800/70 hover:bg-cyan-700 text-white rounded text-[11px]"
            >
              + 座標點
            </button>
          </div>
          {passingPoints.length > 0 && (
            <div className="space-y-1">
              {passingPoints.map((pt, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between bg-slate-900/80 border border-slate-800 rounded px-2 py-1 text-[11px]"
                >
                  <span className="truncate text-slate-300">
                    {pt.pointRef
                      ? `頂點 (${pt.pointRef.persistentId})`
                      : pt.coords
                        ? `(${pt.coords.x}, ${pt.coords.y}, ${pt.coords.z})`
                        : '點'}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setPassingPoints((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="text-red-400 hover:text-red-300"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 4. 風格、縫合轉實體與公差 */}
        <div className="bg-[#0d1117]/70 border border-slate-700/80 rounded p-2.5 space-y-2.5">
          <div className="flex items-center gap-1.5 text-slate-300 font-semibold">
            <Sliders className="w-3.5 h-3.5 text-cyan-400" />
            <span>曲面品質與實體轉換</span>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] text-slate-400">邊界曲面風格 (Style)</span>
            <select
              aria-label="邊界曲面風格"
              value={style}
              onChange={(e) => setStyle(e.target.value as SurfaceBoundaryStyle)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 text-[11px]"
            >
              {STYLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <div className="text-[10px] text-slate-500">
              {STYLE_OPTIONS.find((s) => s.value === style)?.desc}
            </div>
          </label>

          <label className="flex items-center justify-between cursor-pointer pt-1">
            <span className="text-slate-300">封閉邊界時嘗試縫合轉實體 (Try form solid)</span>
            <input
              type="checkbox"
              checked={tryFormSolid}
              onChange={(e) => setTryFormSolid(e.target.checked)}
              className="rounded border-slate-600 bg-slate-800 text-cyan-500"
            />
          </label>

          {tryFormSolid && (
            <label className="flex items-center justify-between cursor-pointer pl-3 border-l-2 border-cyan-600/50">
              <span className="text-slate-300">與當前實體聯集 (Merge solids)</span>
              <input
                type="checkbox"
                checked={mergeSolids}
                onChange={(e) => setMergeSolids(e.target.checked)}
                className="rounded border-slate-600 bg-slate-800 text-cyan-500"
              />
            </label>
          )}

          <label className="flex items-center justify-between gap-2 pt-1">
            <span className="text-slate-400 text-[11px]">縫合／逼近公差 (mm)</span>
            <input
              type="text"
              value={toleranceExpr}
              onChange={(e) => setToleranceExpr(e.target.value)}
              className="w-24 bg-slate-900 border border-slate-700 rounded px-2 py-0.5 text-[11px] text-slate-200 font-mono text-right"
            />
          </label>
        </div>
      </div>
    </div>
  );
};
