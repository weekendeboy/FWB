import React from 'react';
import type { DocumentTree } from '../../../types/document';
import type { FeatureNode, SketchFeature } from '../../../types/features';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type { TransferableMeshPayload } from '../../../types/worker-rpc';
import { extractSketchPlaneFromMeshFace, getSketchPlaneFromId, type SketchPlaneDefinition } from '../../../utils/sketchPlaneMath';
import { useSketchStore } from '../../../store/useSketchStore';
import { useUIStore } from '../../../store/useUIStore';

export interface SketchPlaneReassignPopoverProps {
  sketchFeat: SketchFeature;
  document: DocumentTree;
  features: FeatureNode[];
  selectedSubShapes: TopoSubShapeRef[];
  meshPayloads: TransferableMeshPayload[];
  reattachSketchPlane: (
    sketchId: string,
    supportPlaneId: string,
    plane: SketchPlaneDefinition,
    supportFaceRef?: TopoSubShapeRef,
    attachmentOffset?: number,
    isPlaneReversed?: boolean
  ) => Promise<boolean | void> | void;
}

export const SketchPlaneReassignPopover: React.FC<SketchPlaneReassignPopoverProps> = ({
  sketchFeat,
  document,
  features,
  selectedSubShapes,
  meshPayloads,
  reattachSketchPlane,
}) => (
                    <div
                      className="ml-4 p-2 rounded bg-slate-900/90 border border-slate-700/80 space-y-1.5 text-[11px]"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-slate-400">支撐平面:</span>
                        <select
                          aria-label="草圖支撐平面"
                          value={sketchFeat.supportPlaneId}
                          onChange={(e) => {
                            const newPlaneId = e.target.value;
                            const newPlaneDef = getSketchPlaneFromId(newPlaneId, document);
                            void reattachSketchPlane(
                              sketchFeat.id,
                              newPlaneId,
                              newPlaneDef,
                              undefined,
                              sketchFeat.attachmentOffset ?? 0,
                              sketchFeat.isPlaneReversed ?? false
                            );
                          }}
                          className="bg-slate-800 border border-slate-700 rounded px-1.5 py-0.5 text-slate-200 text-[11px] focus:outline-none focus:border-blue-500"
                        >
                          <option value="plane-front">前基準面 (Front)</option>
                          <option value="plane-top">上基準面 (Top)</option>
                          <option value="plane-right">右基準面 (Right)</option>
                          {features
                            .filter(
                              (f) =>
                                f.type === 'DATUM_PLANE' &&
                                f.id !== 'plane-front' &&
                                f.id !== 'plane-top' &&
                                f.id !== 'plane-right'
                            )
                            .map((df) => (
                              <option key={df.id} value={df.id}>
                                {df.name}
                              </option>
                            ))}
                          {sketchFeat.supportFaceRef && (
                            <option value={sketchFeat.supportPlaneId}>
                              {sketchFeat.plane.name}
                            </option>
                          )}
                        </select>
                      </div>

                      {selectedSubShapes.some((s) => s.subType === 'FACE') && (
                        <button
                          type="button"
                          onClick={() => {
                            const faceRef = selectedSubShapes.find((s) => s.subType === 'FACE');
                            if (!faceRef) return;
                            const payload = meshPayloads.find(
                              (p) => p.featureId === faceRef.sourceFeatureId
                            );
                            if (!payload) return;
                            const extracted = extractSketchPlaneFromMeshFace(
                              payload,
                              faceRef.localIndex,
                              faceRef.sourceFeatureId
                            );
                            if (extracted) {
                              void reattachSketchPlane(
                                sketchFeat.id,
                                extracted.id,
                                extracted,
                                faceRef,
                                sketchFeat.attachmentOffset ?? 0,
                                sketchFeat.isPlaneReversed ?? false
                              );
                              useUIStore
                                .getState()
                                .setStatusMessage(`已將「${sketchFeat.name}」重新附著至 ${extracted.name}`);
                            } else {
                              useUIStore.getState().setStatusMessage('請選取平坦 3D 表面以附著草圖');
                            }
                          }}
                          className="w-full py-1 px-2 rounded bg-teal-600/20 hover:bg-teal-600/30 border border-teal-500/40 text-teal-300 text-center transition-colors"
                        >
                          附著至當前選取 3D 表面
                        </button>
                      )}

                      <div className="flex items-center justify-between gap-1">
                        <span className="text-slate-400">法向偏移(mm):</span>
                        <input
                          type="number"
                          step="1"
                          value={sketchFeat.attachmentOffset ?? 0}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            const nextOffset = Number.isFinite(val) ? val : 0;
                            useSketchStore
                              .getState()
                              .setSketchAttachment(
                                sketchFeat.id,
                                nextOffset,
                                sketchFeat.isPlaneReversed ?? false
                              );
                          }}
                          className="w-16 px-1.5 py-0.5 bg-slate-800 border border-slate-700 rounded text-white font-mono text-[11px]"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-1">
                        <span className="text-slate-400">法向方向:</span>
                        <button
                          type="button"
                          onClick={() => {
                            useSketchStore
                              .getState()
                              .setSketchAttachment(
                                sketchFeat.id,
                                sketchFeat.attachmentOffset ?? 0,
                                !(sketchFeat.isPlaneReversed ?? false)
                              );
                          }}
                          className={`px-2 py-0.5 rounded border text-[10px] transition-colors ${
                            sketchFeat.isPlaneReversed
                              ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                              : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                          }`}
                        >
                          {sketchFeat.isPlaneReversed ? '已反轉 (-N)' : '標準正向 (+N)'}
                        </button>
                      </div>
                    </div>
);