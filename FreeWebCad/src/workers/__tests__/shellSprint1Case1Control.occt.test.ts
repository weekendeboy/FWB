/**
 * Sprint 1 案例 1（果菜機杯身 304-1）控制變數壓測與無網格傳輸基準測試
 * File: FreeWebCad/src/workers/__tests__/shellSprint1Case1Control.occt.test.ts
 *
 * 對應 Implementation Plan 壓測矩陣與 KPI：
 * 1. 無網格跨執行緒序列化 (encodeShapeForSandboxTransfer / decodeShapeFromSandboxTransfer)
 *    於 304-1-1.stp 往返零幾何誤差（體積誤差 0%、面數 100% 相同）與無記憶體洩漏。
 * 2. 案例 1 實物模型（重匯 STEP `304-1-1.stp` 含 BSplineSurface ＋ 原生 `SurfaceOfRevolution` 旋轉杯身）
 *    四組控制變數矩陣：baseline / NORMALIZE_ANALYTIC / DIVIDE_CLOSED_FACES / both。
 *    驗證 O(V+E+F) 預檢精準標記風險旗標、所有模式嚴格遵守「<= 3000 ms 常規上限／0 次 > 4500 ms 死鎖」。
 * 3. 常規解析實體（單開口方盒與旋轉圓杯）在預檢守衛下無誤殺且快速收斂 (< 500 ms)。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import type { OpenCascadeInstance, TopoDS_Face, TopoDS_Shape } from '../../types/occ';
import { SHELL_RISK_FLAGS, SHELL_V2_OPTIONS } from '../../types/worker-rpc';
import { OCCTScope } from '../cad/OCCTScope';
import { readStepStream } from '../cad/io/stepReader';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { makeThickSolid } from '../cad/operations/makeThickSolid';
import { computeShapeVolume, collectFacesWithTopology } from '../cad/operations/thickSolid/thickSolidGeometryCheck';
import {
  encodeShapeForSandboxTransfer,
  decodeShapeFromSandboxTransfer,
} from '../cad/operations/thickSolid/shellBinTransfer';
import { runShellPreflightCheck } from '../cad/operations/thickSolid/shellPreflightAndNormalize';
import { cutShapes } from '../cad/operations/booleanOps';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { createProgressRange, getOcctEnumToken } from '../cad/occtCompat';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import type { SketchEntity } from '../../types/sketch';

function getWasmHeapBytes(oc: OpenCascadeInstance): number {
  const mod = oc as OpenCascadeInstance & { HEAPU8?: Uint8Array };
  return mod.HEAPU8?.byteLength ?? 0;
}

function loadStepFixture(oc: OpenCascadeInstance, fileName: string, scope: OCCTScope): TopoDS_Shape {
  const stpPath = path.resolve(__dirname, '../../../e2e/fixtures', fileName);
  const bytes = fs.readFileSync(stpPath);
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const shape = scope.track(readStepStream(oc, buf));
  if (!shape || shape.IsNull()) {
    throw new Error(`Failed to load STEP fixture: ${stpPath}`);
  }
  return shape;
}

/**
 * 尋找頂部具共享折線之雙開口平面索引（支援 Z-up STEP 與 Y-up 原生模型）
 */
function findTopDualOpeningIndices(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  upAxis: 1 | 2 = 2
): number[] {
  const faces = collectFacesWithTopology(oc, shape, scope);
  const planeVal = getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Plane);

  const planarFaces: Array<{ index: number; upCoord: number; area: number; face: TopoDS_Face }> = [];
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(f.face, true));
    if (planeVal !== undefined && getOcctEnumToken(surf.GetType()) !== planeVal) continue;
    planarFaces.push({ index: i, upCoord: f.centroid[upAxis], area: f.area, face: f.face });
  }
  planarFaces.sort((a, b) => b.upCoord - a.upCoord || b.area - a.area);

  // 優先挑選頂部前 6 個平面中「共享邊且非共面」之雙開口對（還原案例 1 斜頂＋水平口折線）
  const topCandidates = planarFaces.slice(0, 6);
  for (let a = 0; a < topCandidates.length; a++) {
    for (let b = a + 1; b < topCandidates.length; b++) {
      const fa = faces[topCandidates[a].index];
      const fb = faces[topCandidates[b].index];
      const sharesEdge = fa.edges.some((ea) => fb.edges.some((eb) => ea.IsSame?.(eb)));
      if (!sharesEdge) continue;
      const sa = scope.track(new oc.BRepAdaptor_Surface_2(fa.face, true));
      const sb = scope.track(new oc.BRepAdaptor_Surface_2(fb.face, true));
      const da = scope.track(scope.track(sa.Plane().Axis()).Direction());
      const db = scope.track(scope.track(sb.Plane().Axis()).Direction());
      const dot = Math.abs(da.X() * db.X() + da.Y() * db.Y() + da.Z() * db.Z());
      if (dot < 0.996) {
        return [topCandidates[a].index, topCandidates[b].index];
      }
    }
  }

  if (planarFaces.length >= 2) {
    return [planarFaces[0].index, planarFaces[1].index];
  }
  return faces
    .map((f, idx) => ({ idx, c: f.centroid[upAxis] }))
    .sort((a, b) => b.c - a.c)
    .slice(0, 2)
    .map((x) => x.idx);
}

/**
 * 建構原生 SurfaceOfRevolution 杯身（含 R300.5 旋轉弧面）並施加斜切頂口製造雙開口折線
 */
function buildNativeRevolutionCupWithObliqueCrease(
  oc: OpenCascadeInstance,
  scope: OCCTScope
): { solid: TopoDS_Shape; openingIndices: number[] } {
  // 在 XZ (FRONT) 平面建立杯身半剖面：底半徑 55，高 160，外側弧線 (R300.5 弧肚)
  const entities: Record<string, SketchEntity> = {
    e1: {
      id: 'e1',
      type: 'LINE',
      isConstruction: false,
      start: { x: 0, y: 0 },
      end: { x: 55, y: 0 },
    },
    e2: {
      id: 'e2',
      type: 'ARC',
      isConstruction: false,
      center: { x: -230, y: 80 },
      radius: 295.97,
      startAngle: Math.atan2(-80, 285),
      endAngle: Math.atan2(80, 295),
    },
    e3: {
      id: 'e3',
      type: 'LINE',
      isConstruction: false,
      start: { x: 65, y: 160 },
      end: { x: 0, y: 160 },
    },
    e4: {
      id: 'e4',
      type: 'LINE',
      isConstruction: false,
      start: { x: 0, y: 160 },
      end: { x: 0, y: 0 },
    },
  };

  // 以精確圓弧半徑讓端點閉合
  const cx = -220;
  const cy = 80;
  const r = Math.hypot(55 - cx, 0 - cy);
  const topX = cx + Math.sqrt(r * r - (160 - cy) * (160 - cy));
  entities.e2 = {
    id: 'e2',
    type: 'ARC',
    isConstruction: false,
    center: { x: cx, y: cy },
    radius: r,
    startAngle: Math.atan2(0 - cy, 55 - cx),
    endAngle: Math.atan2(160 - cy, topX - cx),
  };
  entities.e3 = {
    id: 'e3',
    type: 'LINE',
    isConstruction: false,
    start: { x: topX, y: 160 },
    end: { x: 0, y: 160 },
  };

  const wireFaces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
  expect(wireFaces.length).toBeGreaterThan(0);

  // SKETCH_PLANE_FRONT 為 XY 平面 (+Y 朝上)，繞 +Y 軸旋轉 360° 建立具真實 SurfaceOfRevolution 之杯身
  const revAxis = scope.track(
    new oc.gp_Ax1_2(
      scope.track(new oc.gp_Pnt_3(0, 0, 0)),
      scope.track(new oc.gp_Dir_4(0, 1, 0))
    )
  );
  const mkRevol = scope.track(new oc.BRepPrimAPI_MakeRevol_2(wireFaces[0], revAxis, false));
  mkRevol.Build(createProgressRange(oc, scope));
  expect(mkRevol.IsDone()).toBe(true);
  const cupRaw = scope.track(mkRevol.Shape());

  // 建立斜切長方塊僅切掉 +X 半側頂部（y=160 水平頂面與 20° 斜切面在 x=0 共享折線，重現案例 1 雙開口折線）
  const cutBox = scope.track(
    scope.track(new oc.BRepPrimAPI_MakeBox_2(120, 80, 180)).Shape()
  );
  const trsfShift = scope.track(new oc.gp_Trsf_1());
  trsfShift.SetTranslation_1(scope.track(new oc.gp_Vec_4(0, 160, -90)));
  const xformShift = scope.track(new oc.BRepBuilderAPI_Transform_2(cutBox, trsfShift, true));
  const shiftedBox = scope.track(xformShift.Shape());

  const trsfRot = scope.track(new oc.gp_Trsf_1());
  const rotAxis = scope.track(
    new oc.gp_Ax1_2(
      scope.track(new oc.gp_Pnt_3(0, 160, 0)),
      scope.track(new oc.gp_Dir_4(0, 0, 1))
    )
  );
  // 繞 +Z 軸順時針 (-20°) 旋轉使 +X 半側下壓切入杯頂
  trsfRot.SetRotation_1(rotAxis, (-20 * Math.PI) / 180);
  const xform = scope.track(new oc.BRepBuilderAPI_Transform_2(shiftedBox, trsfRot, true));
  const angledCutter = scope.track(xform.Shape());

  const cutSolid = cutShapes(oc, cupRaw, angledCutter, scope);
  scope.track(cutSolid);

  const openingIndices = findTopDualOpeningIndices(oc, cutSolid, scope, 1);
  return { solid: cutSolid, openingIndices };
}

describe('Sprint 1 Case 1 (304-1) Control Variable Benchmark & BinTransfer', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  it('1. 304-1-1.stp 無網格二進位往返傳輸零幾何誤差且連續 10 次無 WASM 洩漏', () => {
    const scope = new OCCTScope();
    try {
      const solid = loadStepFixture(oc, '304-1-1.stp', scope);
      const origVol = computeShapeVolume(oc, solid, scope);
      const origFaces = collectFacesWithTopology(oc, solid, scope).length;
      expect(origFaces).toBeGreaterThanOrEqual(20);
      expect(origVol).toBeGreaterThan(2_000_000);

      // 預熱一次以排除首次配置噪音
      const warm = encodeShapeForSandboxTransfer(oc, solid, scope);
      decodeShapeFromSandboxTransfer(oc, warm.buffer, warm.format, scope);
      const heapBefore = getWasmHeapBytes(oc);

      const roundtripMsList: number[] = [];
      for (let i = 0; i < 10; i++) {
        const iterScope = new OCCTScope();
        try {
          const t0 = performance.now();
          const encoded = encodeShapeForSandboxTransfer(oc, solid, iterScope);
          const decoded = decodeShapeFromSandboxTransfer(oc, encoded.buffer, encoded.format, iterScope);
          const elapsed = performance.now() - t0;
          roundtripMsList.push(elapsed);

          if (i === 0) {
            const decVol = computeShapeVolume(oc, decoded, iterScope);
            const decFaces = collectFacesWithTopology(oc, decoded, iterScope).length;
            expect(decFaces).toBe(origFaces);
            expect(Math.abs(decVol - origVol) / origVol).toBeLessThan(1e-6);
          }
        } finally {
          iterScope.dispose();
        }
      }

      const heapAfter = getWasmHeapBytes(oc);
      const avgMs = roundtripMsList.reduce((a, b) => a + b, 0) / roundtripMsList.length;
      console.info('[Sprint1 BinTransfer 304-1-1.stp]', {
        format: warm.format,
        bytes: warm.buffer.byteLength,
        avgRoundtripMs: Number(avgMs.toFixed(2)),
        heapDeltaMB: Number(((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2)),
      });

      // BinTools 門檻 <= 50ms；尚未重編前 ASCII BRep 無網格串流上限 <= 250ms
      expect(avgMs).toBeLessThan(warm.format === 'BINTOOLS' ? 50 : 250);
      expect(heapAfter - heapBefore).toBeLessThan(32 * 1024 * 1024);
    } finally {
      scope.dispose();
    }
  });

  it('2. 案例 1 重匯 STEP (304-1-1.stp) 四組控制變數壓測：預檢精準攔截且全模式 <= 3000 ms', () => {
    const scope = new OCCTScope();
    try {
      const solid = loadStepFixture(oc, '304-1-1.stp', scope);
      const subIdx = buildSubShapeIndex(oc, solid, scope);
      const openIndices = findTopDualOpeningIndices(oc, solid, scope);
      expect(openIndices.length).toBe(2);

      const openTopoFaces: TopoDS_Face[] = openIndices.map((idx) =>
        scope.track(oc.TopoDS.Face_1(subIdx.faces[idx]))
      );
      const preflight = runShellPreflightCheck(oc, solid, openTopoFaces, -5, openIndices, scope);
      expect(preflight.elapsedMs).toBeLessThan(100);
      expect(preflight.nonAnalyticFaceCount).toBeGreaterThan(0);

      const openRefs = openIndices.map((idx) =>
        createTopoSubShapeRef(oc, solid, 'FACE', idx, 'step-304-1', 'step-304-1:FACE', scope)
      );

      const modes = [
        { name: 'A_baseline', mask: 0 },
        { name: 'B_analytic_only', mask: SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC },
        { name: 'C_divide_closed_only', mask: SHELL_V2_OPTIONS.DIVIDE_CLOSED_FACES },
        {
          name: 'D_analytic_plus_divide',
          mask: SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC | SHELL_V2_OPTIONS.DIVIDE_CLOSED_FACES,
        },
      ];

      const summary: Array<{ mode: string; ok: boolean; elapsedMs: number; note: string }> = [];
      for (const mode of modes) {
        const iterScope = new OCCTScope();
        const t0 = performance.now();
        try {
          const out = makeThickSolid(
            oc,
            {
              baseShape: solid,
              thickness: 5,
              openingFaces: openRefs,
              isOutward: false,
              deadlineMs: 2600,
              optionsBitmask: mode.mask,
            },
            iterScope
          );
          iterScope.track(out);
          const elapsedMs = performance.now() - t0;
          summary.push({
            mode: mode.name,
            ok: true,
            elapsedMs: Number(elapsedMs.toFixed(1)),
            note: `vol=${Math.round(computeShapeVolume(oc, out, iterScope))}`,
          });
          expect(elapsedMs).toBeLessThan(3000);
        } catch (err) {
          const elapsedMs = performance.now() - t0;
          const msg = err instanceof Error ? err.message : String(err);
          summary.push({
            mode: mode.name,
            ok: false,
            elapsedMs: Number(elapsedMs.toFixed(1)),
            note: msg.slice(0, 96),
          });
          // 硬門檻：絕不發生 > 3000ms (或 > 4500ms) 的死鎖卡死
          expect(elapsedMs).toBeLessThan(3000);
        } finally {
          iterScope.dispose();
        }
      }

      console.info('[Sprint1 Case 1 304-1-1.stp Control Matrix]', {
        openIndices,
        preflight: {
          faceCount: preflight.faceCount,
          nonAnalyticFaceCount: preflight.nonAnalyticFaceCount,
          hasNonCoplanarCreaseOpening: preflight.hasNonCoplanarCreaseOpening,
          riskFlags: preflight.riskFlags,
          elapsedMs: Number(preflight.elapsedMs.toFixed(2)),
        },
        results: summary,
      });
    } finally {
      scope.dispose();
    }
  });

  it('3. 案例 1 原生 SurfaceOfRevolution 斜頂雙開口杯身壓測：精準偵測旋轉面＋折線雙開口並嚴守 3000ms 上限', () => {
    const scope = new OCCTScope();
    try {
      const { solid, openingIndices } = buildNativeRevolutionCupWithObliqueCrease(oc, scope);
      const subIdx = buildSubShapeIndex(oc, solid, scope);
      expect(openingIndices.length).toBe(2);

      const openTopoFaces = openingIndices.map((idx) =>
        scope.track(oc.TopoDS.Face_1(subIdx.faces[idx]))
      );
      const preflight = runShellPreflightCheck(oc, solid, openTopoFaces, -5, openingIndices, scope);

      expect(preflight.hasNonCoplanarCreaseOpening).toBe(true);
      expect((preflight.riskFlags & SHELL_RISK_FLAGS.NONCOPLANAR_CREASE_OPENING) !== 0).toBe(true);
      expect(preflight.elapsedMs).toBeLessThan(100);

      const openRefs = openingIndices.map((idx) =>
        createTopoSubShapeRef(oc, solid, 'FACE', idx, 'native-cup', 'native-cup:FACE', scope)
      );

      const t0 = performance.now();
      let elapsedMs = 0;
      let succeeded = false;
      try {
        const res = makeThickSolid(
          oc,
          {
            baseShape: solid,
            thickness: 5,
            openingFaces: openRefs,
            isOutward: false,
            deadlineMs: 2600,
            optionsBitmask:
              SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC | SHELL_V2_OPTIONS.DIVIDE_CLOSED_FACES,
          },
          scope
        );
        scope.track(res);
        succeeded = true;
        elapsedMs = performance.now() - t0;
      } catch {
        elapsedMs = performance.now() - t0;
      }

      console.info('[Sprint1 Case 1 Native Revolution Cup]', {
        openingIndices,
        riskFlags: preflight.riskFlags,
        nonAnalyticFaceCount: preflight.nonAnalyticFaceCount,
        succeeded,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      });
      expect(elapsedMs).toBeLessThan(3000);
    } finally {
      scope.dispose();
    }
  });

  it('4. 常規單開口方盒於 Sprint 1 預檢＋截止預算下無誤殺且快速精確收斂 (< 500ms)', () => {
    const scope = new OCCTScope();
    try {
      const box = scope.track(scope.track(new oc.BRepPrimAPI_MakeBox_2(80, 60, 50)).Shape());
      const faces = collectFacesWithTopology(oc, box, scope);
      let topIdx = 0;
      let bestZ = -Infinity;
      for (let i = 0; i < faces.length; i++) {
        if (faces[i].centroid[2] > bestZ) {
          bestZ = faces[i].centroid[2];
          topIdx = i;
        }
      }
      const openRef = createTopoSubShapeRef(oc, box, 'FACE', topIdx, 'box-1', 'box-1:FACE', scope);

      const t0 = performance.now();
      const shelled = makeThickSolid(
        oc,
        {
          baseShape: box,
          thickness: 4,
          openingFaces: [openRef],
          isOutward: false,
          deadlineMs: 2600,
          optionsBitmask: SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC,
        },
        scope
      );
      scope.track(shelled);
      const elapsedMs = performance.now() - t0;

      const vol = computeShapeVolume(oc, shelled, scope);
      // 80*60*50 - (80-8)*(60-8)*(50-4) = 240000 - 72*52*46 = 240000 - 172224 = 67776
      expect(Math.abs(vol - 67776) / 67776).toBeLessThan(1e-3);
      expect(elapsedMs).toBeLessThan(500);
    } finally {
      scope.dispose();
    }
  });
});
