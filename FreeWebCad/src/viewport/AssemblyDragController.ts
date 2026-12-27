/**
 * 60 FPS Soft-Target 組合件拖曳控制器 (AssemblyDragController)
 * File: FreeWebCad/src/viewport/AssemblyDragController.ts
 *
 * 實作 Latest-Wins Coalescing 與零 React 重繪拖曳：
 * 1. pointerdown 時鎖存實例局部抓持點、視平面、以及當前 instances/mates/phaseState 快照。
 * 2. pointermove 期將目標點派發至零 WASM Assembly Solver Worker (dragMode: true)，
 *    回傳 Float64Array 位姿後直接呼叫 AssemblyRenderer.applyInstanceTransformDirect，絕不寫入 Zustand。
 * 3. pointerup 時等待在途求解結束，單次提交 Zustand batchUpdateInstanceTransforms 與完整 SVD/QR 求解。
 */

import * as THREE from 'three';
import type {
  AssemblyComponentInstance,
  AssemblyMate,
  AssemblyPoseUpdate,
  AssemblySolveResponse,
} from '../types/assembly';
import type { Vector3D } from '../types/math';
import { useAssemblyStore } from '../store/useAssemblyStore';
import { placementToMatrix4x4 } from '../utils/assemblyMath';
import { solveAssembly as solveAssemblySync } from '../workers/assembly/KinematicSolver';
import { workerPool } from '../workers/workerPool';
import type { AssemblyRenderer } from './AssemblyRenderer';

export interface ActiveDragContext {
  instanceId: string;
  localGrabPoint: Vector3D;
  dragPlane: THREE.Plane;
  instancesSnapshot: AssemblyComponentInstance[];
  matesSnapshot: AssemblyMate[];
  phaseState: Record<string, number>;
  renderer: AssemblyRenderer;
  inFlight: boolean;
  pendingTarget: Vector3D | null;
  lastResponse: AssemblySolveResponse | null;
  onFrameApplied?: () => void;
}

export class AssemblyDragController {
  private ctx: ActiveDragContext | null = null;
  private readonly raycaster = new THREE.Raycaster();
  private readonly hitPoint = new THREE.Vector3();
  private inflightPromise: Promise<void> | null = null;

  public isDragging(): boolean {
    return this.ctx !== null;
  }

  public startDrag(
    instanceId: string,
    hitPointWorld: THREE.Vector3,
    camera: THREE.Camera,
    renderer: AssemblyRenderer,
    onFrameApplied?: () => void
  ): boolean {
    const state = useAssemblyStore.getState();
    const inst = state.instances[instanceId];
    if (!inst || inst.isFixed || inst.isSuppressed) return false;

    const group = renderer.getInstanceObject(instanceId);
    if (!group) return false;

    group.updateMatrixWorld(true);
    const localHit = hitPointWorld.clone();
    group.worldToLocal(localHit);

    const camDir = new THREE.Vector3();
    camera.getWorldDirection(camDir);
    const dragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(
      camDir.negate(),
      hitPointWorld
    );

    const phaseState: Record<string, number> = {};
    for (const m of Object.values(state.mates)) {
      if (m.mechanicalRef) {
        if (m.mechanicalRef.unwrappedAngleA !== undefined) {
          phaseState[`${m.id}:A`] = m.mechanicalRef.unwrappedAngleA;
        }
        if (m.mechanicalRef.unwrappedAngleB !== undefined) {
          phaseState[`${m.id}:B`] = m.mechanicalRef.unwrappedAngleB;
        }
        if (m.mechanicalRef.unwrappedRelAngle !== undefined) {
          phaseState[`${m.id}:rel`] = m.mechanicalRef.unwrappedRelAngle;
        }
      }
    }

    this.ctx = {
      instanceId,
      localGrabPoint: { x: localHit.x, y: localHit.y, z: localHit.z },
      dragPlane,
      instancesSnapshot: Object.values(state.instances).map((i) => ({
        ...i,
        placement: {
          position: { ...i.placement.position },
          rotation: { ...i.placement.rotation },
        },
      })),
      matesSnapshot: Object.values(state.mates),
      phaseState,
      renderer,
      inFlight: false,
      pendingTarget: null,
      lastResponse: null,
      onFrameApplied,
    };
    return true;
  }

  public updateDrag(mouseNDC: THREE.Vector2, camera: THREE.Camera): void {
    const ctx = this.ctx;
    if (!ctx) return;

    this.raycaster.setFromCamera(mouseNDC, camera);
    if (!this.raycaster.ray.intersectPlane(ctx.dragPlane, this.hitPoint)) {
      return;
    }
    const worldTarget: Vector3D = {
      x: this.hitPoint.x,
      y: this.hitPoint.y,
      z: this.hitPoint.z,
    };

    if (ctx.inFlight) {
      // Latest-Wins coalescing: overwrite stale queued target
      ctx.pendingTarget = worldTarget;
      return;
    }

    this.dispatchSolve(ctx, worldTarget);
  }

  private dispatchSolve(ctx: ActiveDragContext, worldTarget: Vector3D): void {
    ctx.inFlight = true;
    const req = {
      instances: ctx.instancesSnapshot,
      mates: ctx.matesSnapshot,
      maxIterations: 25,
      tolerance: 1e-8,
      enableAnalyticalFastPath: false,
      enableRcr: true,
      dragMode: true,
      dampingWeight: 1e-4,
      phaseState: ctx.phaseState,
      softTarget: {
        instanceId: ctx.instanceId,
        localGrabPoint: ctx.localGrabPoint,
        worldTarget,
        weight: 0.015,
      },
    };

    const run = async (): Promise<void> => {
      try {
        let resp: AssemblySolveResponse;
        if (typeof Worker !== 'undefined') {
          try {
            const worker = workerPool.getAssemblySolverWorker();
            resp = await worker.solveAssembly(req);
          } catch {
            resp = solveAssemblySync(req);
          }
        } else {
          resp = solveAssemblySync(req);
        }

        // Ignore stale response if drag already ended
        if (this.ctx !== ctx) return;

        ctx.lastResponse = resp;
        if (resp.phaseState) {
          ctx.phaseState = { ...resp.phaseState };
        }

        // Direct Three.js Object3D write from Float64Array (zero React/Zustand update)
        const order = resp.instanceOrder;
        const buf = resp.packedPoses;
        const updatedMap = new Map<string, { px: number; py: number; pz: number; qx: number; qy: number; qz: number; qw: number }>();
        for (let i = 0; i < order.length; i++) {
          const id = order[i];
          const off = i * 7;
          const px = buf[off];
          const py = buf[off + 1];
          const pz = buf[off + 2];
          const qx = buf[off + 3];
          const qy = buf[off + 4];
          const qz = buf[off + 5];
          const qw = buf[off + 6];
          ctx.renderer.applyInstanceTransformDirect(
            id,
            { x: px, y: py, z: pz },
            { x: qx, y: qy, z: qz, w: qw }
          );
          updatedMap.set(id, { px, py, pz, qx, qy, qz, qw });
        }

        // Warm-start snapshot for next frame
        for (const inst of ctx.instancesSnapshot) {
          const u = updatedMap.get(inst.instanceId);
          if (u) {
            inst.placement = {
              position: { x: u.px, y: u.py, z: u.pz },
              rotation: { x: u.qx, y: u.qy, z: u.qz, w: u.qw },
            };
          }
        }

        ctx.onFrameApplied?.();
      } finally {
        ctx.inFlight = false;
        const next = ctx.pendingTarget;
        if (this.ctx === ctx && next) {
          ctx.pendingTarget = null;
          this.dispatchSolve(ctx, next);
        }
      }
    };

    this.inflightPromise = run();
  }

  public async endDrag(onCommitted?: () => Promise<void> | void): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    if (this.inflightPromise) {
      await this.inflightPromise;
    }

    const lastResp = ctx.lastResponse;
    const phaseState = ctx.phaseState;
    this.ctx = null;
    this.inflightPromise = null;

    if (lastResp) {
      const store = useAssemblyStore.getState();
      const updates: Record<string, AssemblyPoseUpdate> = {};
      for (let i = 0; i < lastResp.instanceOrder.length; i++) {
        const id = lastResp.instanceOrder[i];
        const off = i * 7;
        const placement = {
          position: {
            x: lastResp.packedPoses[off],
            y: lastResp.packedPoses[off + 1],
            z: lastResp.packedPoses[off + 2],
          },
          rotation: {
            x: lastResp.packedPoses[off + 3],
            y: lastResp.packedPoses[off + 4],
            z: lastResp.packedPoses[off + 5],
            w: lastResp.packedPoses[off + 6],
          },
        };
        updates[id] = {
          placement,
          transformMatrix: placementToMatrix4x4(placement),
        };
      }
      store.batchUpdateInstanceTransforms(updates);

      // Persist updated unwrapped mechanical angles
      for (const mate of Object.values(store.mates)) {
        if (mate.type === 'GEAR' && mate.mechanicalRef) {
          const a = phaseState[`${mate.id}:A`];
          const b = phaseState[`${mate.id}:B`];
          if (a !== undefined || b !== undefined) {
            store.updateMate(mate.id, {
              mechanicalRef: {
                ...mate.mechanicalRef,
                unwrappedAngleA: a ?? mate.mechanicalRef.unwrappedAngleA,
                unwrappedAngleB: b ?? mate.mechanicalRef.unwrappedAngleB,
              },
            });
          }
        } else if (mate.type === 'SCREW' && mate.mechanicalRef) {
          const rel = phaseState[`${mate.id}:rel`];
          if (rel !== undefined) {
            store.updateMate(mate.id, {
              mechanicalRef: {
                ...mate.mechanicalRef,
                unwrappedRelAngle: rel,
              },
            });
          }
        }
      }

      if (onCommitted) {
        await onCommitted();
      }
    }
  }

  public cancelDrag(): void {
    this.ctx = null;
    this.inflightPromise = null;
  }
}
