/**
 * 2D 草圖修改工具單擊狀態機 (TRIM, FILLET, CHAMFER, EXTEND, SPLIT, OFFSET)
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchModifyToolsHandler.ts
 */

import React from 'react';
import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchConstraint,
} from '../../types/sketch';
import { findClosestEntityScreen } from '../interaction/hitTest';
import { FilletChamferTool } from '../tools/FilletChamferTool';
import { ExtendSplitTool } from '../tools/ExtendSplitTool';
import { useSketchStore } from '../../store/useSketchStore';
import { SketchToolActionContext } from './sketchOverlayTypes';

export function handleModifyToolsPointerDown(
  ctx: SketchToolActionContext,
  e: React.PointerEvent<HTMLCanvasElement>
): boolean {
  const {
    activeTool,
    pt,
    sx,
    sy,
    filletRadius,
    filletPreserveCorner,
    chamferMode,
    chamferDistance,
    chamferDistance2,
    chamferAngle,
    entities,
    constraints,
    selectedEntityIds,
    pushSketchSnapshot,
    undoSketch,
    solveSketch,
    setStatusMessage,
    selectEntity,
    clearSketchSelection,
    sketchToScreen,
    trimTool,
  } = ctx;

  // 0.6 修剪工具 (TRIM)
  if (activeTool === 'TRIM') {
    pushSketchSnapshot();
    trimTool.startStroke(pt);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    setStatusMessage('強力修剪：按住左鍵劃過欲剪除之圖元線段');
    return true;
  }

  // 5. 圓角 (FILLET) 與 倒角 (CHAMFER)
  if (activeTool === 'FILLET' || activeTool === 'CHAMFER') {
    const PICK_THRESHOLD = 15;
    // 1. 優先偵測是否點擊在兩線段之角隅頂點 (Corner Vertex)
    const corners = FilletChamferTool.findCorners(entities);
    const hitCorner = corners.find((c) => {
      const scr = sketchToScreen(c.point);
      return scr && Math.hypot(scr.x - sx, scr.y - sy) <= PICK_THRESHOLD;
    });

    if (hitCorner) {
      pushSketchSnapshot();
      const e1 = hitCorner.entity1 ?? hitCorner.line1;
      const e2 = hitCorner.entity2 ?? hitCorner.line2;
      if (!e1 || !e2) return true;
      const beforeConflicts = useSketchStore.getState().conflictingConstraintIds?.length ?? 0;

      if (activeTool === 'FILLET') {
        const res = FilletChamferTool.executeFillet(
          e1,
          e2,
          filletRadius,
          constraints,
          { preserveCorner: filletPreserveCorner }
        );
        if (res) {
          const nextEntities: Record<string, SketchEntity> = { ...entities };
          for (const te of res.trimmedEntities ?? res.trimmedLines) nextEntities[te.id] = te;
          nextEntities[res.newArc.id] = res.newArc;
          if (res.virtualCornerPoint) {
            nextEntities[res.virtualCornerPoint.id] = res.virtualCornerPoint;
          }
          const nextConstraints: Record<string, SketchConstraint> = {};
          for (const mc of res.migratedConstraints) nextConstraints[mc.id] = mc;
          for (const nc of res.newConstraints) nextConstraints[nc.id] = nc;
          useSketchStore.setState((s) => {
            s.entities = nextEntities;
            s.constraints = nextConstraints;
          });
          solveSketch()
            .then((solveRes) => {
              const afterConflicts = solveRes.conflictingConstraints?.length ?? 0;
              if (
                solveRes.status === 'FAILED' ||
                afterConflicts > beforeConflicts
              ) {
                undoSketch();
                solveSketch().catch(() => {});
                setStatusMessage('圓角求解過約束或衝突，已原子化還原');
              } else {
                setStatusMessage(`已在頂點建立圓角 (R: ${filletRadius} mm)`);
              }
            })
            .catch(() => {
              undoSketch();
              solveSketch().catch(() => {});
              setStatusMessage('圓角求解失敗，已自動還原');
            });
        } else {
          undoSketch();
          setStatusMessage('無法在此頂點建立圓角 (半徑過大或兩線平行)');
        }
      } else {
        if (e1.type !== 'LINE' || e2.type !== 'LINE') {
          undoSketch();
          setStatusMessage('倒角僅支援直線圖元');
          return true;
        }
        const l1 = e1 as SketchLineEntity;
        const l2 = e2 as SketchLineEntity;
        const d2 =
          chamferMode === 'EQUAL_DISTANCE'
            ? chamferDistance
            : chamferDistance2 > 0
            ? chamferDistance2
            : chamferDistance * Math.tan((chamferAngle * Math.PI) / 180);
        try {
          const res = FilletChamferTool.executeChamfer(
            l1,
            l2,
            chamferDistance,
            d2,
            constraints,
            {
              preserveCorner: filletPreserveCorner,
              mode: (chamferMode === 'DISTANCE_DISTANCE' ? 'TWO_DISTANCES' : chamferMode) as 'EQUAL_DISTANCE' | 'TWO_DISTANCES' | 'ANGLE_DISTANCE',
              angleDeg: chamferAngle,
            }
          );
          if (res) {
            const nextEntities: Record<string, SketchEntity> = { ...entities };
            for (const tl of res.trimmedLines) nextEntities[tl.id] = tl;
            nextEntities[res.newChamferLine.id] = res.newChamferLine;
            if (res.virtualCornerPoint) {
              nextEntities[res.virtualCornerPoint.id] = res.virtualCornerPoint;
            }
            const nextConstraints: Record<string, SketchConstraint> = {};
            for (const mc of res.migratedConstraints) nextConstraints[mc.id] = mc;
            for (const nc of res.newConstraints) nextConstraints[nc.id] = nc;
            useSketchStore.setState((s) => {
              s.entities = nextEntities;
              s.constraints = nextConstraints;
            });
            solveSketch()
              .then((solveRes) => {
                const afterConflicts = solveRes.conflictingConstraints?.length ?? 0;
                if (
                  solveRes.status === 'FAILED' ||
                  afterConflicts > beforeConflicts
                ) {
                  undoSketch();
                  solveSketch().catch(() => {});
                  setStatusMessage('倒角求解過約束或衝突，已原子化還原');
                } else {
                  setStatusMessage(
                    chamferMode === 'ANGLE_DISTANCE'
                      ? `已在頂點建立倒角 (${chamferDistance} mm × ${chamferAngle}°)`
                      : `已在頂點建立倒角 (${chamferDistance} mm)`
                  );
                }
              })
              .catch(() => {
                undoSketch();
                solveSketch().catch(() => {});
                setStatusMessage('倒角求解失敗，已自動還原');
              });
          } else {
            undoSketch();
            setStatusMessage('無法在此頂點建立倒角');
          }
        } catch (err) {
          undoSketch();
          solveSketch().catch(() => {});
          setStatusMessage(`倒角運算失敗: ${(err as Error).message}`);
        }
      }
      return true;
    }

    // 2. 若非頂點，檢測是否點擊在距離最近的線段、圓弧或整圓上以累計選取
    const closestCurveHit = findClosestEntityScreen(
      entities,
      { x: sx, y: sy },
      sketchToScreen,
      PICK_THRESHOLD,
      (ent) =>
        !ent.isConstruction &&
        (ent.type === 'LINE' ||
          ((ent.type === 'ARC' || ent.type === 'CIRCLE') && activeTool === 'FILLET'))
    );
    const clickedCurveId: string | null = closestCurveHit ? closestCurveHit.entity.id : null;

    if (clickedCurveId) {
      const alreadySelected = selectedEntityIds.includes(clickedCurveId);
      if (!alreadySelected) {
        if (selectedEntityIds.length === 0) {
          selectEntity(clickedCurveId, false);
          setStatusMessage('已選取第一條曲線，請點擊相鄰之第二條曲線以完成操作');
        } else if (selectedEntityIds.length === 1) {
          const firstEnt = entities[selectedEntityIds[0]];
          const secondEnt = entities[clickedCurveId];
          if (firstEnt && secondEnt) {
            pushSketchSnapshot();
            const beforeConflicts = useSketchStore.getState().conflictingConstraintIds?.length ?? 0;
            if (activeTool === 'FILLET') {
              const res = FilletChamferTool.executeFillet(
                firstEnt as SketchLineEntity | SketchArcEntity | SketchCircleEntity,
                secondEnt as SketchLineEntity | SketchArcEntity | SketchCircleEntity,
                filletRadius,
                constraints,
                { preserveCorner: filletPreserveCorner, hintPoint: pt }
              );
              if (res) {
                const nextEntities: Record<string, SketchEntity> = { ...entities };
                for (const te of res.trimmedEntities ?? res.trimmedLines) nextEntities[te.id] = te;
                nextEntities[res.newArc.id] = res.newArc;
                if (res.virtualCornerPoint) {
                  nextEntities[res.virtualCornerPoint.id] = res.virtualCornerPoint;
                }
                const nextConstraints: Record<string, SketchConstraint> = {};
                for (const mc of res.migratedConstraints) nextConstraints[mc.id] = mc;
                for (const nc of res.newConstraints) nextConstraints[nc.id] = nc;
                useSketchStore.setState((s) => {
                  s.entities = nextEntities;
                  s.constraints = nextConstraints;
                });
                solveSketch()
                  .then((solveRes) => {
                    const afterConflicts = solveRes.conflictingConstraints?.length ?? 0;
                    if (solveRes.status === 'FAILED' || afterConflicts > beforeConflicts) {
                      undoSketch();
                      solveSketch().catch(() => {});
                      setStatusMessage('圓角求解過約束或衝突，已原子化還原');
                    } else {
                      setStatusMessage(`已在兩曲線間建立圓角 (R: ${filletRadius} mm)`);
                    }
                  })
                  .catch(() => {
                    undoSketch();
                    solveSketch().catch(() => {});
                    setStatusMessage('圓角求解失敗，已自動還原');
                  });
              } else {
                undoSketch();
                const diagMsg = FilletChamferTool.diagnoseFilletFailure(
                  firstEnt as SketchLineEntity | SketchArcEntity | SketchCircleEntity,
                  secondEnt as SketchLineEntity | SketchArcEntity | SketchCircleEntity,
                  filletRadius
                );
                setStatusMessage(`無法建立圓角: ${diagMsg}`);
              }
            } else {
              if (firstEnt.type === 'LINE' && secondEnt.type === 'LINE') {
                const l1 = firstEnt as SketchLineEntity;
                const l2 = secondEnt as SketchLineEntity;
                const d2 =
                  chamferMode === 'EQUAL_DISTANCE'
                    ? chamferDistance
                    : chamferDistance2 > 0
                    ? chamferDistance2
                    : chamferDistance * Math.tan((chamferAngle * Math.PI) / 180);
                try {
                  const res = FilletChamferTool.executeChamfer(
                    l1,
                    l2,
                    chamferDistance,
                    d2,
                    constraints,
                    {
                      preserveCorner: filletPreserveCorner,
                      mode: (chamferMode === 'DISTANCE_DISTANCE' ? 'TWO_DISTANCES' : chamferMode) as 'EQUAL_DISTANCE' | 'TWO_DISTANCES' | 'ANGLE_DISTANCE',
                      angleDeg: chamferAngle,
                    }
                  );
                  if (res) {
                    const nextEntities: Record<string, SketchEntity> = { ...entities };
                    for (const tl of res.trimmedLines) nextEntities[tl.id] = tl;
                    nextEntities[res.newChamferLine.id] = res.newChamferLine;
                    if (res.virtualCornerPoint) {
                      nextEntities[res.virtualCornerPoint.id] = res.virtualCornerPoint;
                    }
                    const nextConstraints: Record<string, SketchConstraint> = {};
                    for (const mc of res.migratedConstraints) nextConstraints[mc.id] = mc;
                    for (const nc of res.newConstraints) nextConstraints[nc.id] = nc;
                    useSketchStore.setState((s) => {
                      s.entities = nextEntities;
                      s.constraints = nextConstraints;
                    });
                    solveSketch()
                      .then((solveRes) => {
                        const afterConflicts = solveRes.conflictingConstraints?.length ?? 0;
                        if (solveRes.status === 'FAILED' || afterConflicts > beforeConflicts) {
                          undoSketch();
                          solveSketch().catch(() => {});
                          setStatusMessage('倒角求解過約束或衝突，已原子化還原');
                        } else {
                          setStatusMessage(
                            chamferMode === 'ANGLE_DISTANCE'
                              ? `已在兩線間建立倒角 (${chamferDistance} mm × ${chamferAngle}°)`
                              : `已在兩線間建立倒角 (${chamferDistance} mm)`
                          );
                        }
                      })
                      .catch(() => {
                        undoSketch();
                        solveSketch().catch(() => {});
                        setStatusMessage('倒角求解失敗，已自動還原');
                      });
                  } else {
                    undoSketch();
                    const diagMsg = FilletChamferTool.diagnoseChamferFailure(
                      l1,
                      l2,
                      chamferDistance,
                      d2,
                      {
                        preserveCorner: filletPreserveCorner,
                        mode: (chamferMode === 'DISTANCE_DISTANCE' ? 'TWO_DISTANCES' : chamferMode) as 'EQUAL_DISTANCE' | 'TWO_DISTANCES' | 'ANGLE_DISTANCE',
                        angleDeg: chamferAngle,
                      }
                    );
                    setStatusMessage(`無法建立倒角: ${diagMsg}`);
                  }
                } catch (err) {
                  undoSketch();
                  solveSketch().catch(() => {});
                  setStatusMessage(`倒角運算失敗: ${(err as Error).message}`);
                }
              } else {
                setStatusMessage('倒角目前僅支援兩直線圖元');
              }
            }
            clearSketchSelection();
          }
        }
      }
    }
    return true;
  }

  // 5.2 延伸 (EXTEND)
  if (activeTool === 'EXTEND') {
    const PICK_THRESHOLD = 15;
    const closest = findClosestEntityScreen(
      entities,
      { x: sx, y: sy },
      sketchToScreen,
      PICK_THRESHOLD,
      (ent) => ent.type !== 'POINT'
    );
    if (closest) {
      const ent = closest.entity;
      const res = ExtendSplitTool.extendEntity(ent.id, pt, entities, constraints);
      if (res) {
        pushSketchSnapshot();
        const nextEntities: Record<string, SketchEntity> = { ...entities };
        if (res.removedEntityIds) {
          for (const rId of res.removedEntityIds) {
            delete nextEntities[rId];
          }
        }
        if (res.addedEntities) {
          for (const ae of res.addedEntities) {
            nextEntities[ae.id] = ae;
          }
        }
        nextEntities[res.updatedEntity.id] = res.updatedEntity;

        const nextConstraints: Record<string, SketchConstraint> = res.migratedConstraints
          ? Object.fromEntries(res.migratedConstraints.map((mc) => [mc.id, mc]))
          : { ...constraints };
        if (res.removedConstraintIds) {
          for (const rId of res.removedConstraintIds) {
            delete nextConstraints[rId];
          }
        }
        for (const nc of res.newConstraints) nextConstraints[nc.id] = nc;
        useSketchStore.setState((s) => {
          s.entities = nextEntities;
          s.constraints = nextConstraints;
        });
        solveSketch().catch(() => {});
        setStatusMessage('已延伸圖元至最近邊界');
      } else {
        setStatusMessage('前方未發現可延伸之相交幾何邊界');
      }
      return true;
    }
    return true;
  }

  // 5.3 分割 (SPLIT)
  if (activeTool === 'SPLIT') {
    const PICK_THRESHOLD = 15;
    const closest = findClosestEntityScreen(
      entities,
      { x: sx, y: sy },
      sketchToScreen,
      PICK_THRESHOLD,
      (ent) => ent.type !== 'POINT'
    );
    if (closest) {
      const ent = closest.entity;
      const res = ExtendSplitTool.splitEntity(ent.id, pt, entities, constraints);
      if (res) {
        pushSketchSnapshot();
        const nextEntities: Record<string, SketchEntity> = { ...entities };
        delete nextEntities[res.removedEntityId];
        for (const ne of res.newEntities) nextEntities[ne.id] = ne;
        const nextConstraints: Record<string, SketchConstraint> = {};
        for (const mc of res.migratedConstraints) nextConstraints[mc.id] = mc;
        for (const nc of res.newConstraints) nextConstraints[nc.id] = nc;
        useSketchStore.setState((s) => {
          s.entities = nextEntities;
          s.constraints = nextConstraints;
        });
        solveSketch().catch(() => {});
        setStatusMessage('已在點擊處分割圖元');
      } else {
        setStatusMessage('點擊位置無法分割圖元 (點距端點過近)');
      }
      return true;
    }
    return true;
  }

  // 5.5 等距工具 (OFFSET) 選取目標
  if (activeTool === 'OFFSET') {
    const PICK_THRESHOLD = 12;
    const closest = findClosestEntityScreen(
      entities,
      { x: sx, y: sy },
      sketchToScreen,
      PICK_THRESHOLD,
      (entity) => entity.type !== 'POINT'
    );
    const clickedId: string | null = closest ? closest.entity.id : null;

    if (clickedId) {
      selectEntity(clickedId, e.ctrlKey || e.shiftKey);
      setStatusMessage(`等距圖元：已選取 ${clickedId}`);
    }
    return true;
  }

  return false;
}
