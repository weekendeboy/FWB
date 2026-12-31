import {
  SketchSlice,
  SketchLifecycleSlice,
  recoverBasePlane,
} from './sketchStoreHelpers';
import {
  SketchPlaneDefinition,
  getSketchPlaneFromId,
  applySketchPlaneAttachment,
} from '../../utils/sketchPlaneMath';
import { useCadStore } from '../useCadStore';
import { useHistoryStore } from '../useHistoryStore';
import { useUIStore } from '../useUIStore';
import { workerPool } from '../../workers/workerPool';
import { projectOtherSketchEntitiesToPlane } from '../../utils/sketchTransformUtils';
import { SketchFeature } from '../../types/features';
import { SketchEntity } from '../../types/sketch';

export const createSketchLifecycleSlice: SketchSlice<SketchLifecycleSlice> = (set, get) => ({
  isSketching: false,
  activeSketchId: null,
  supportPlaneId: null,
  basePlane: null,
  plane: null,
  supportFaceRef: null,
  attachmentOffset: 0,
  isPlaneReversed: false,
  initialSnapshot: null,

  startSketch: (
    sketchId,
    supportPlaneId,
    planeDef,
    supportFaceRef,
    attachmentOffset = 0,
    isPlaneReversed = false
  ) => {
    set((state) => {
      const rawBasePlane =
        planeDef ?? getSketchPlaneFromId(supportPlaneId, useCadStore.getState().document);
      state.isSketching = true;
      state.activeSketchId = sketchId;
      state.supportPlaneId = supportPlaneId;
      state.basePlane = rawBasePlane;
      state.attachmentOffset = attachmentOffset;
      state.isPlaneReversed = isPlaneReversed;
      state.plane = applySketchPlaneAttachment(rawBasePlane, attachmentOffset, isPlaneReversed);
      state.supportFaceRef = supportFaceRef ?? null;
      state.initialSnapshot = null;
      state.entities = {};
      state.constraints = {};
      state.textGroups = [];
      state.activeTextGroupId = null;
      state.selectedEntityIds = [];
      state.sketchPast = [];
      state.sketchFuture = [];
      state.activeTool = 'LINE';
      state.dof = 0;
      state.solverStatus = 'EMPTY';
      state.entityDofMap = {};
      state.activeSnap = null;
      state.isConstructionMode = false;
      state.conflictingConstraintIds = [];
      state.redundantConstraintIds = [];
      state.partiallyRedundantConstraintIds = [];
      state.activeDimensionInput = null;
      state.selectedConstraintId = null;
    });
    useUIStore.getState().enterSketchProjection();
  },

  editSketch: (featureId: string) => {
    const doc = useCadStore.getState().document;
    if (!doc) return false;
    const activeBody = doc.bodies.find((b) => b.id === doc.activeBodyId) || doc.bodies[0];
    if (!activeBody) return false;
    const feature = activeBody.features.find((f) => f.id === featureId);
    if (!feature || feature.type !== 'SKETCH') return false;

    const sketchFeat = feature as SketchFeature;
    const offset = sketchFeat.attachmentOffset ?? 0;
    const reversed = sketchFeat.isPlaneReversed ?? false;
    const rawBasePlane = recoverBasePlane(sketchFeat.plane, offset, reversed);

    set((state) => {
      state.isSketching = true;
      state.activeSketchId = sketchFeat.id;
      state.supportPlaneId = sketchFeat.supportPlaneId;
      state.basePlane = rawBasePlane;
      state.plane = sketchFeat.plane;
      state.supportFaceRef = sketchFeat.supportFaceRef ?? null;
      state.attachmentOffset = offset;
      state.isPlaneReversed = reversed;
      state.initialSnapshot = {
        entities: JSON.parse(JSON.stringify(sketchFeat.entities)),
        constraints: JSON.parse(JSON.stringify(sketchFeat.constraints)),
        textGroups: sketchFeat.textGroups
          ? JSON.parse(JSON.stringify(sketchFeat.textGroups))
          : [],
        supportPlaneId: sketchFeat.supportPlaneId,
        plane: JSON.parse(JSON.stringify(sketchFeat.plane)),
        supportFaceRef: sketchFeat.supportFaceRef
          ? JSON.parse(JSON.stringify(sketchFeat.supportFaceRef))
          : null,
        attachmentOffset: offset,
        isPlaneReversed: reversed,
      };
      state.entities = JSON.parse(JSON.stringify(sketchFeat.entities));
      state.constraints = JSON.parse(JSON.stringify(sketchFeat.constraints));
      state.textGroups = sketchFeat.textGroups
        ? JSON.parse(JSON.stringify(sketchFeat.textGroups))
        : [];
      state.activeTextGroupId = null;
      state.selectedEntityIds = [];
      state.activeTool = 'SELECT';
      state.dof = 0;
      state.solverStatus = 'EMPTY';
      state.entityDofMap = {};
      state.activeSnap = null;
      state.isConstructionMode = false;
      state.conflictingConstraintIds = [];
      state.redundantConstraintIds = [];
      state.partiallyRedundantConstraintIds = [];
      state.activeDimensionInput = null;
      state.selectedConstraintId = null;
    });

    const uiState = useUIStore.getState();
    uiState.setActiveRibbonTab('SKETCH');
    uiState.enterSketchProjection();
    // 觸發一次約束求解以更新自由度與狀態
    get().solveSketch().catch(() => {});
    return true;
  },

  confirmSketch: async () => {
    const {
      isSketching,
      activeSketchId,
      supportPlaneId,
      basePlane,
      plane,
      supportFaceRef,
      attachmentOffset,
      isPlaneReversed,
      initialSnapshot,
      entities,
      constraints,
      textGroups,
    } = get();
    if (!isSketching) return;

    const wasEditing = initialSnapshot !== null;
    let targetFeatureId = activeSketchId || `sketch-${Date.now()}`;
    let wasRollbackInsert = false;
    let hasDownstreamOrOtherFeatures = false;
    let isSketchVisible = true;
    let savedPlane: SketchPlaneDefinition | null = null;
    const savedEntities: Record<string, SketchEntity> = { ...entities };

    const cadStore = useCadStore.getState();
    const doc = cadStore.document;
    if (doc) {
      const activeBody = doc.bodies.find((b) => b.id === doc.activeBodyId) || doc.bodies[0];
      if (activeBody) {
        const fallbackBase = basePlane ?? getSketchPlaneFromId(supportPlaneId, doc);
        const finalPlane =
          plane ?? applySketchPlaneAttachment(fallbackBase, attachmentOffset, isPlaneReversed);
        savedPlane = finalPlane;

        if (!wasEditing) {
          // 新建草圖：寫入 History 快照以便復原新建草圖，並生成完整 SketchFeature
          useHistoryStore.getState().pushSnapshot(doc);
          const existingSketches = activeBody.features.filter((f) => f.type === 'SKETCH');
          const sketchName = `草圖${existingSketches.length + 1}`;
          const featureId = activeSketchId || `sketch-${Date.now()}`;
          targetFeatureId = featureId;

          const rIdxBefore = cadStore.rollbackIndex;
          const prevLen = activeBody.features.length;
          wasRollbackInsert = rIdxBefore >= 0 && rIdxBefore < prevLen - 1;

          const newFeature: SketchFeature = {
            id: featureId,
            name: sketchName,
            type: 'SKETCH',
            isVisible: true,
            isSuppressed: false,
            supportPlaneId: supportPlaneId || 'plane-front',
            plane: finalPlane,
            supportFaceRef: supportFaceRef ?? undefined,
            attachmentOffset,
            isPlaneReversed,
            entities: { ...entities },
            constraints: { ...constraints },
            textGroups: textGroups.length > 0 ? JSON.parse(JSON.stringify(textGroups)) : undefined,
          };

          useCadStore.setState((cadState) => {
            if (!cadState.document) return;
            const body =
              cadState.document.bodies.find((b) => b.id === cadState.document?.activeBodyId) ||
              cadState.document.bodies[0];
            if (!body) return;

            const rIdx = cadState.rollbackIndex;
            if (rIdx < 0 || rIdx >= body.features.length) {
              body.features.push(newFeature);
            } else {
              body.features.splice(rIdx + 1, 0, newFeature);
              cadState.rollbackIndex = rIdx + 1;
              cadState.document.rollbackIndex = rIdx + 1;
            }
            cadState.selectedIds = [newFeature.id];
            cadState.activeFeatureId = newFeature.id;
            cadState.documentRevision += 1;
          });
        } else {
          // 編輯既有草圖：寫入 History 快照並原地更新 PartBody.features
          useHistoryStore.getState().pushSnapshot(doc);

          const featureId = activeSketchId!;
          targetFeatureId = featureId;
          useCadStore.setState((cadState) => {
            if (!cadState.document) return;
            for (const body of cadState.document.bodies) {
              const featIdx = body.features.findIndex((f) => f.id === featureId);
              if (featIdx >= 0) {
                const feat = body.features[featIdx];
                if (feat.type === 'SKETCH') {
                  const sf = feat as SketchFeature;
                  sf.entities = { ...entities };
                  sf.constraints = { ...constraints };
                  sf.textGroups =
                    textGroups.length > 0 ? JSON.parse(JSON.stringify(textGroups)) : undefined;
                  if (supportPlaneId) sf.supportPlaneId = supportPlaneId;
                  if (finalPlane) sf.plane = finalPlane;
                  sf.supportFaceRef = supportFaceRef ?? undefined;
                  sf.attachmentOffset = attachmentOffset;
                  sf.isPlaneReversed = isPlaneReversed;
                  isSketchVisible = Boolean(sf.isVisible);
                  cadState.selectedIds = [featureId];
                  cadState.activeFeatureId = featureId;
                  cadState.documentRevision += 1;
                }
                break;
              }
            }
          });
        }
      }
    }

    get().exitSketch();
    const uiState = useUIStore.getState();
    uiState.setActiveRibbonTab('FEATURES');
    if (Object.keys(savedEntities).length > 0) {
      uiState.setStatusMessage('已完成草圖，可選擇「伸長填料」或「旋轉填料」建立 3D 特徵');
    } else {
      uiState.setStatusMessage('已結束空白草圖，可重新點選「草圖繪製」開始繪製');
    }

    // 檢查該草圖在文件樹中是否已有下游或相依特徵
    const latestDoc = useCadStore.getState().document;
    if (latestDoc) {
      for (const body of latestDoc.bodies) {
        const idx = body.features.findIndex((f) => f.id === targetFeatureId);
        if (idx >= 0) {
          const targetFeat = body.features[idx];
          if (targetFeat.type === 'SKETCH') {
            isSketchVisible = Boolean(targetFeat.isVisible);
          }
          if (idx < body.features.length - 1) {
            hasDownstreamOrOtherFeatures = true;
          }
          if (
            body.features.some((f) => {
              if (f.id === targetFeatureId) return false;
              if ('sketchId' in f && (f as { sketchId?: string }).sketchId === targetFeatureId) {
                return true;
              }
              if (f.type === 'SKETCH' && f.supportPlaneId === targetFeatureId) {
                return true;
              }
              return false;
            })
          ) {
            hasDownstreamOrOtherFeatures = true;
          }
          break;
        }
      }
    }

    if (wasEditing || wasRollbackInsert || hasDownstreamOrOtherFeatures) {
      // 統一由 DAGEngine 全鏈路重算並作為視埠網格單一真值來源，杜絕已隱藏消耗草圖殘留孤立線框
      await useCadStore.getState().recomputeDocument();
    } else if (isSketchVisible && savedPlane && typeof Worker !== 'undefined') {
      // 僅對無下游依賴且剛新建於末端之可見純草圖，執行線框細分顯示
      try {
        const cadWorker = workerPool.getCADWorker();
        const payload = await cadWorker.tessellateSketchProfile(
          targetFeatureId,
          savedEntities,
          savedPlane
        );
        useCadStore.getState().addMeshPayload(payload);
      } catch (err) {
        console.warn('CADWorker tessellateSketchProfile error:', err);
      }
    }
  },

  cancelSketch: () => {
    const { isSketching, initialSnapshot, activeSketchId } = get();
    if (!isSketching) return;

    if (initialSnapshot !== null && activeSketchId) {
      // 還原至編輯前快照
      useCadStore.setState((cadState) => {
        if (!cadState.document) return;
        for (const body of cadState.document.bodies) {
          const feat = body.features.find((f) => f.id === activeSketchId);
          if (feat && feat.type === 'SKETCH') {
            const sf = feat as SketchFeature;
            sf.entities = { ...initialSnapshot.entities };
            sf.constraints = { ...initialSnapshot.constraints };
            sf.textGroups =
              initialSnapshot.textGroups && initialSnapshot.textGroups.length > 0
                ? JSON.parse(JSON.stringify(initialSnapshot.textGroups))
                : undefined;
            if (initialSnapshot.supportPlaneId !== undefined) {
              sf.supportPlaneId = initialSnapshot.supportPlaneId;
            }
            if (initialSnapshot.plane !== undefined) {
              sf.plane = initialSnapshot.plane;
            }
            if (initialSnapshot.supportFaceRef !== undefined) {
              sf.supportFaceRef = initialSnapshot.supportFaceRef ?? undefined;
            }
            if (initialSnapshot.attachmentOffset !== undefined) {
              sf.attachmentOffset = initialSnapshot.attachmentOffset;
            }
            if (initialSnapshot.isPlaneReversed !== undefined) {
              sf.isPlaneReversed = initialSnapshot.isPlaneReversed;
            }
            cadState.documentRevision += 1;
            break;
          }
        }
      });
    }

    get().exitSketch();
    const uiState = useUIStore.getState();
    uiState.setActiveRibbonTab('FEATURES');
    uiState.setStatusMessage('已取消草圖編輯，請選取工具或基準面繼續操作');
  },

  exitSketch: () => {
    set((state) => {
      state.isSketching = false;
      state.activeSketchId = null;
      state.supportPlaneId = null;
      state.basePlane = null;
      state.plane = null;
      state.supportFaceRef = null;
      state.attachmentOffset = 0;
      state.isPlaneReversed = false;
      state.initialSnapshot = null;
      state.entities = {};
      state.constraints = {};
      state.textGroups = [];
      state.activeTextGroupId = null;
      state.selectedEntityIds = [];
      state.selectedTargets = [];
      state.dimensionOffsets = {};
      state.dimensionAngles = {};
      state.activeTool = null;
      state.activeSnap = null;
      state.conflictingConstraintIds = [];
      state.redundantConstraintIds = [];
      state.partiallyRedundantConstraintIds = [];
      state.activeDimensionInput = null;
      state.selectedConstraintId = null;
    });
    useUIStore.getState().restoreSketchProjection();
  },

  setSketchAttachment: async (offsetOrSketchId, isReversedOrOffset, maybeIsReversed) => {
    let updatedFeatureInDoc = false;

    if (typeof offsetOrSketchId === 'number') {
      const offsetDistance = offsetOrSketchId;
      const isReversed =
        typeof isReversedOrOffset === 'boolean' ? isReversedOrOffset : get().isPlaneReversed;
      const doc = useCadStore.getState().document;
      const curBase =
        get().basePlane ??
        (get().plane
          ? recoverBasePlane(get().plane!, get().attachmentOffset, get().isPlaneReversed)
          : getSketchPlaneFromId(get().supportPlaneId, doc));
      const newPlane = applySketchPlaneAttachment(curBase, offsetDistance, isReversed);

      set((state) => {
        state.basePlane = curBase;
        state.attachmentOffset = offsetDistance;
        state.isPlaneReversed = isReversed;
        state.plane = newPlane;
      });

      const activeId = get().activeSketchId;
      if (activeId && doc) {
        useCadStore.setState((cadState) => {
          if (!cadState.document) return;
          for (const body of cadState.document.bodies) {
            const feat = body.features.find((f) => f.id === activeId);
            if (feat && feat.type === 'SKETCH') {
              const sf = feat as SketchFeature;
              sf.attachmentOffset = offsetDistance;
              sf.isPlaneReversed = isReversed;
              sf.plane = newPlane;
              cadState.documentRevision += 1;
              updatedFeatureInDoc = true;
              break;
            }
          }
        });
      }
    } else {
      const targetSketchId = offsetOrSketchId;
      const offsetDistance = typeof isReversedOrOffset === 'number' ? isReversedOrOffset : 0;
      const doc = useCadStore.getState().document;
      let updatedPlane: SketchPlaneDefinition | null = null;
      let finalReversed = maybeIsReversed ?? false;

      if (doc) {
        useCadStore.setState((cadState) => {
          if (!cadState.document) return;
          for (const body of cadState.document.bodies) {
            const feat = body.features.find((f) => f.id === targetSketchId);
            if (feat && feat.type === 'SKETCH') {
              const sf = feat as SketchFeature;
              const prevOffset = sf.attachmentOffset ?? 0;
              const prevReversed = sf.isPlaneReversed ?? false;
              finalReversed = maybeIsReversed !== undefined ? maybeIsReversed : prevReversed;
              const rawBase = recoverBasePlane(sf.plane, prevOffset, prevReversed);
              const newPlane = applySketchPlaneAttachment(rawBase, offsetDistance, finalReversed);
              sf.attachmentOffset = offsetDistance;
              sf.isPlaneReversed = finalReversed;
              sf.plane = newPlane;
              updatedPlane = newPlane;
              cadState.documentRevision += 1;
              updatedFeatureInDoc = true;
              break;
            }
          }
        });
      }

      if (get().activeSketchId === targetSketchId && updatedPlane) {
        const planeToSet = updatedPlane;
        set((state) => {
          state.attachmentOffset = offsetDistance;
          state.isPlaneReversed = finalReversed;
          state.plane = planeToSet;
        });
      }
    }

    if (updatedFeatureInDoc) {
      await useCadStore.getState().recomputeDocument();
    }
  },

  reattachSketchPlane: async (
    sketchFeatureId,
    newSupportPlaneId,
    newPlaneDef,
    newSupportFaceRef,
    offset,
    isReversed
  ) => {
    const cadStore = useCadStore.getState();
    const doc = cadStore.document;
    if (!doc) return false;

    let targetSketch: SketchFeature | null = null;
    for (const body of doc.bodies) {
      const feat = body.features.find((f) => f.id === sketchFeatureId);
      if (feat && feat.type === 'SKETCH') {
        targetSketch = feat as SketchFeature;
        break;
      }
    }
    if (!targetSketch) return false;

    // 1. 先向 useHistoryStore 壓入文件快照（支援 Undo）
    useHistoryStore.getState().pushSnapshot(doc);

    const finalOffset = offset !== undefined ? offset : (targetSketch.attachmentOffset ?? 0);
    const finalReversed =
      isReversed !== undefined ? isReversed : (targetSketch.isPlaneReversed ?? false);
    const rawBasePlane = newPlaneDef ?? getSketchPlaneFromId(newSupportPlaneId, doc);
    const finalPlane = applySketchPlaneAttachment(rawBasePlane, finalOffset, finalReversed);

    // 2. 更新目標 SketchFeature
    useCadStore.setState((cadState) => {
      if (!cadState.document) return;
      for (const body of cadState.document.bodies) {
        const feat = body.features.find((f) => f.id === sketchFeatureId);
        if (feat && feat.type === 'SKETCH') {
          const sf = feat as SketchFeature;
          sf.supportPlaneId = newSupportPlaneId;
          sf.plane = finalPlane;
          sf.supportFaceRef = newSupportFaceRef;
          sf.attachmentOffset = finalOffset;
          sf.isPlaneReversed = finalReversed;
          cadState.documentRevision += 1;
          break;
        }
      }
    });

    // 若當前正在編輯此草圖，同步更新 useSketchStore 內狀態
    if (get().isSketching && get().activeSketchId === sketchFeatureId) {
      set((state) => {
        state.supportPlaneId = newSupportPlaneId;
        state.basePlane = rawBasePlane;
        state.plane = finalPlane;
        state.supportFaceRef = newSupportFaceRef ?? null;
        state.attachmentOffset = finalOffset;
        state.isPlaneReversed = finalReversed;
      });
    }

    // 3. 統一觸發全鏈路 DAG 重算，連動更新下游 3D 特徵並防止隱藏草圖線框殘留
    await useCadStore.getState().recomputeDocument();

    return true;
  },

  projectFromOtherSketch: async (sourceSketchId, targetEntityIds) => {
    const { isSketching, plane, supportPlaneId } = get();
    if (!isSketching) return 0;

    const doc = useCadStore.getState().document;
    if (!doc) return 0;

    let sourceSketch: SketchFeature | null = null;
    for (const body of doc.bodies) {
      const feat = body.features.find((f) => f.id === sourceSketchId);
      if (feat && feat.type === 'SKETCH') {
        sourceSketch = feat as SketchFeature;
        break;
      }
    }
    if (!sourceSketch) return 0;

    const targetPlane = plane ?? getSketchPlaneFromId(supportPlaneId, doc);
    const projected = projectOtherSketchEntitiesToPlane(
      sourceSketch,
      targetPlane,
      targetEntityIds
    );
    if (projected.entities.length === 0) return 0;

    get().pushSketchSnapshot();
    get().addEntities(projected.entities);
    get().addConstraints(projected.constraints);
    await get().solveSketch().catch(() => {});
    return projected.entities.length;
  },
});
