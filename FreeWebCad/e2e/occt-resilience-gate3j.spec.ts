/**
 * Gate 3.J: OCCT 防禦性幾何強化與效能優化全 UI 端到端驗收套件
 * File: FreeWebCad/e2e/occt-resilience-gate3j.spec.ts
 *
 * 規格依據：
 * 1. docs/tasks/task-3.72-step-import-healing-pipeline.md
 * 2. docs/tasks/task-3.73-coplanar-pocket-and-chamfer-resilience.md
 * 3. docs/tasks/task-3.74-subshape-index-and-boolean-history-perf.md
 * 4. docs/tasks/task-3.75-tnp-evolution-history-and-dangling-guard.md
 * 5. docs/tasks/task-3.76-gate-3j-occt-resilience-regression-gate.md
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { test, expect, type Page } from '@playwright/test';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  clickSketch2D,
  clickWorld3D,
  world3DToCanvasScreen,
  world3DToSketch2D,
  orbitViewportUI,
  enterSketchOnDatumPlaneUI,
  selectSketchRibbonToolUI,
  placeSmartDimensionUI,
  confirmSketchViaUI,
  getSolidHealthSnapshot,
  saveStepScreenshot,
  exportStepViaUI,
  inspectStepFileContent,
} from './helpers/fullUiCadHelper';
import { measureGroundTruthStepNode } from './helpers/stepTruthNode';
import { OCCTScope } from '../src/workers/cad/OCCTScope';
import { makeWireFaces } from '../src/workers/cad/operations/makeWireFace';
import { makePrism } from '../src/workers/cad/operations/makePrism';
import { collectFaces } from '../src/workers/cad/operations/makeSurfaceOps';
import { exportStepFromShapes } from '../src/workers/cad/io/stepWriter';
import { readStepStreamWithHealing } from '../src/workers/cad/io/stepReader';
import { SKETCH_PLANE_FRONT } from '../src/utils/sketchPlaneMath';
import type { OpenCascadeInstance, TopoDS_Shape } from '../src/types/occ';
import type { SketchLineEntity } from '../src/types/sketch';

const SCREENSHOT_DIR = 'test-results/gate3j';

interface Point3D {
  x: number;
  y: number;
  z: number;
}

interface PickCandidate {
  localIndex: number;
  pts: Point3D[];
  edgeMid?: Point3D;
}

let nodeOccPromise: Promise<OpenCascadeInstance> | null = null;
let nodeWasmBuf: ArrayBuffer | null = null;

async function getNodeOCCT(): Promise<OpenCascadeInstance> {
  if (nodeOccPromise) return nodeOccPromise;

  nodeOccPromise = (async () => {
    const occDir = path.resolve(process.cwd(), 'public/occ');
    if (!nodeWasmBuf) {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(occDir, 'manifest.json'), 'utf8')
      ) as { totalSize: number; parts: string[] };
      const stitched = new Uint8Array(manifest.totalSize);
      let offset = 0;
      for (const partName of manifest.parts) {
        const partBuf = fs.readFileSync(path.join(occDir, partName));
        stitched.set(new Uint8Array(partBuf.buffer, partBuf.byteOffset, partBuf.byteLength), offset);
        offset += partBuf.byteLength;
      }
      nodeWasmBuf = stitched.buffer;
    }

    const g = globalThis as unknown as {
      self?: typeof globalThis;
      initOpenCascade?: (opts: { wasmBinary: ArrayBuffer }) => { ready: Promise<OpenCascadeInstance> };
    };
    if (typeof g.self === 'undefined') {
      g.self = globalThis;
    }
    if (typeof g.initOpenCascade !== 'function') {
      const gluePath = path.join(occDir, 'opencascade.wasm.js');
      const glueScript = fs.readFileSync(gluePath, 'utf8');
      if (/\bexport\s+default\b/.test(glueScript) || /\bimport\.meta\b/.test(glueScript)) {
        const { pathToFileURL } = await import('node:url');
        const dynImport = new Function('u', 'return import(u)') as (
          u: string
        ) => Promise<{ default?: typeof g.initOpenCascade }>;
        const mod = await dynImport(pathToFileURL(gluePath).href);
        if (typeof mod?.default === 'function') {
          g.initOpenCascade = mod.default;
        }
      } else {
        const localRequire =
          typeof require === 'function' ? require : createRequire(path.join(process.cwd(), 'package.json'));
        const runner = new Function('self', '__dirname', '__filename', 'require', glueScript);
        runner.call(globalThis, globalThis, occDir, gluePath, localRequire);
      }
    }
    if (typeof g.initOpenCascade !== 'function') {
      throw new Error('Gate 3.J: failed to load initOpenCascade');
    }

    const ocResult = g.initOpenCascade({ wasmBinary: nodeWasmBuf }) as unknown as
      | { ready?: Promise<OpenCascadeInstance> }
      | Promise<OpenCascadeInstance>;
    const oc =
      ocResult && 'ready' in ocResult && ocResult.ready instanceof Promise
        ? await ocResult.ready
        : await (ocResult as Promise<OpenCascadeInstance>);
    const { installOCCT76CompatLayer } = await import('../src/workers/cad/occtCompat');
    installOCCT76CompatLayer(oc);
    return oc;
  })();

  return nodeOccPromise;
}

/**
 * 產生含 4e-4 mm 頂面微隙之 6 面未縫合 Compound STEP 測試治具
 */
async function generateBrokenGapStepFixture(outFileName: string): Promise<string> {
  const oc = await getNodeOCCT();
  const scope = new OCCTScope();
  try {
    const rectLines: SketchLineEntity[] = [
      { id: 'fix-l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false },
      { id: 'fix-l2', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 40 }, isConstruction: false },
      { id: 'fix-l3', type: 'LINE', start: { x: 40, y: 40 }, end: { x: 0, y: 40 }, isConstruction: false },
      { id: 'fix-l4', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 0, y: 0 }, isConstruction: false },
    ];
    const faces = makeWireFaces(oc, rectLines, SKETCH_PLANE_FRONT, scope);
    const box = scope.track(
      makePrism(oc, { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 20 }, scope)
    );
    const boxFaces = collectFaces(oc, box, scope);

    const rec = oc as unknown as Record<string, unknown>;
    const BuilderCtor = (rec.BRep_Builder_1 ?? rec.BRep_Builder) as new () => {
      MakeCompound: (c: TopoDS_Shape) => void;
      Add: (c: TopoDS_Shape, s: TopoDS_Shape) => void;
      delete: () => void;
    };
    const CompoundCtor = (rec.TopoDS_Compound_1 ?? rec.TopoDS_Compound) as new () => TopoDS_Shape;
    const compBuilder = scope.track(new BuilderCtor());
    const compound = scope.track(new CompoundCtor());
    compBuilder.MakeCompound(compound);

    for (const f of boxFaces) {
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(f, props, false, false);
      const c = scope.track(props.CentreOfMass());
      if (Math.abs(c.Z() - 20) < 1e-3) {
        const trsf = scope.track(new oc.gp_Trsf_1());
        const vec = scope.track(new oc.gp_Vec_4(0, 0, 4e-4));
        trsf.SetTranslation_1(vec);
        const xform = scope.track(new oc.BRepBuilderAPI_Transform_2(f, trsf, true));
        const moved = scope.track(xform.Shape());
        compBuilder.Add(compound, moved);
      } else {
        compBuilder.Add(compound, f);
      }
    }

    const bytes = exportStepFromShapes(oc, [compound]);
    const absDir = path.resolve(process.cwd(), SCREENSHOT_DIR);
    if (!fs.existsSync(absDir)) {
      fs.mkdirSync(absDir, { recursive: true });
    }
    const outPath = path.join(absDir, outFileName);
    fs.writeFileSync(outPath, bytes);
    return outPath;
  } finally {
    scope.dispose();
  }
}

async function openAppAndWaitKernelReady(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#root')).toBeVisible();
  await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController));
  await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30000 });
}

async function hideDatumPlanesUI(page: Page): Promise<void> {
  const visBtn = page.locator('button[title*="隱藏/顯示項目"]').first();
  if (await visBtn.isVisible()) {
    await visBtn.click();
    const datumOpt = page.getByRole('button', { name: /基準面 \(Datum Planes\)/ }).first();
    if (await datumOpt.isVisible()) {
      await datumOpt.click();
    }
    await visBtn.click();
    await page.waitForTimeout(80);
  }
}

async function zoomToFitUI(page: Page): Promise<void> {
  await page.locator('button[title*="整頁模式 / 最適大小"]').first().click();
  await waitForCameraStable(page);
}

async function openFeatureFromTabUI(
  page: Page,
  tabName: '特徵 (Features)' | '草圖 (Sketch)',
  buttonLabel: string
): Promise<void> {
  const header = page.locator('header');
  await header.getByRole('button', { name: tabName, exact: true }).click();
  const btn = header
    .locator('button')
    .filter({ has: page.locator('span', { hasText: new RegExp(`^${buttonLabel}$`) }) })
    .first();
  await expect(btn).toBeVisible({ timeout: 5000 });
  await btn.click();
  await page.waitForTimeout(120);
}

async function confirmPropertyManagerUI(page: Page): Promise<void> {
  const leftDock = page.locator('aside').first();
  const confirmBtn = leftDock.locator('button[title*="確認"]').first();
  await expect(confirmBtn).toBeVisible({ timeout: 10000 });
  await confirmBtn.click();
  await waitForCadAndSolverIdle(page, 60_000);
}

async function findSolidFacesInMesh(
  page: Page,
  filterFnBody: string
): Promise<PickCandidate[]> {
  return page.evaluate((fnStr) => {
    const cad = window.__test_bridge__?.useCadStore.getState();
    const doc = cad?.document;
    const payloads = (cad?.meshPayloads ?? []).filter(
      (p) => p.bodyKind !== 'SURFACE' && p.bodyKind !== 'CURVE' && p.facePositions.length > 0
    );
    const activeBody = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
    const tipId = activeBody?.tipFeatureId;
    const solidPayload =
      payloads.find((p) => p.featureId === tipId) ?? payloads[payloads.length - 1];
    if (!solidPayload) return [];

    const predicate = new Function('info', `return (${fnStr})(info);`) as (info: {
      localIndex: number;
      min: Point3D;
      max: Point3D;
      centroid: Point3D;
      avgNormal: Point3D;
      area: number;
    }) => boolean;

    const pos = solidPayload.facePositions;
    const norm = solidPayload.faceNormals;
    const idx = solidPayload.faceIndices;
    const fid = solidPayload.faceIdMap;

    const map = new Map<
      number,
      {
        min: Point3D;
        max: Point3D;
        areaSum: number;
        cxSum: number;
        cySum: number;
        czSum: number;
        nxSum: number;
        nySum: number;
        nzSum: number;
        tris: Array<{ area: number; center: Point3D }>;
      }
    >();

    for (let t = 0; t < fid.length; t++) {
      const fIdx = fid[t];
      const i0 = idx[t * 3];
      const i1 = idx[t * 3 + 1];
      const i2 = idx[t * 3 + 2];
      const x0 = pos[i0 * 3], y0 = pos[i0 * 3 + 1], z0 = pos[i0 * 3 + 2];
      const x1 = pos[i1 * 3], y1 = pos[i1 * 3 + 1], z1 = pos[i1 * 3 + 2];
      const x2 = pos[i2 * 3], y2 = pos[i2 * 3 + 1], z2 = pos[i2 * 3 + 2];
      const ax = x1 - x0, ay = y1 - y0, az = z1 - z0;
      const bx = x2 - x0, by = y2 - y0, bz = z2 - z0;
      const area =
        0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
      if (area < 1e-8) continue;

      const tnx = (norm[i0 * 3] + norm[i1 * 3] + norm[i2 * 3]) / 3;
      const tny = (norm[i0 * 3 + 1] + norm[i1 * 3 + 1] + norm[i2 * 3 + 1]) / 3;
      const tnz = (norm[i0 * 3 + 2] + norm[i1 * 3 + 2] + norm[i2 * 3 + 2]) / 3;
      const nl = Math.hypot(tnx, tny, tnz) || 1;
      const center = { x: (x0 + x1 + x2) / 3, y: (y0 + y1 + y2) / 3, z: (z0 + z1 + z2) / 3 };

      let acc = map.get(fIdx);
      if (!acc) {
        acc = {
          min: { x: Math.min(x0, x1, x2), y: Math.min(y0, y1, y2), z: Math.min(z0, z1, z2) },
          max: { x: Math.max(x0, x1, x2), y: Math.max(y0, y1, y2), z: Math.max(z0, z1, z2) },
          areaSum: 0,
          cxSum: 0,
          cySum: 0,
          czSum: 0,
          nxSum: 0,
          nySum: 0,
          nzSum: 0,
          tris: [],
        };
        map.set(fIdx, acc);
      } else {
        acc.min.x = Math.min(acc.min.x, x0, x1, x2);
        acc.min.y = Math.min(acc.min.y, y0, y1, y2);
        acc.min.z = Math.min(acc.min.z, z0, z1, z2);
        acc.max.x = Math.max(acc.max.x, x0, x1, x2);
        acc.max.y = Math.max(acc.max.y, y0, y1, y2);
        acc.max.z = Math.max(acc.max.z, z0, z1, z2);
      }
      acc.areaSum += area;
      acc.cxSum += center.x * area;
      acc.cySum += center.y * area;
      acc.czSum += center.z * area;
      acc.nxSum += (tnx / nl) * area;
      acc.nySum += (tny / nl) * area;
      acc.nzSum += (tnz / nl) * area;
      acc.tris.push({ area, center });
    }

    const out: PickCandidate[] = [];
    for (const [fIdx, acc] of map.entries()) {
      const centroid = {
        x: acc.cxSum / acc.areaSum,
        y: acc.cySum / acc.areaSum,
        z: acc.czSum / acc.areaSum,
      };
      const nl = Math.hypot(acc.nxSum, acc.nySum, acc.nzSum) || 1;
      const avgNormal = { x: acc.nxSum / nl, y: acc.nySum / nl, z: acc.nzSum / nl };
      if (
        !predicate({
          localIndex: fIdx,
          min: acc.min,
          max: acc.max,
          centroid,
          avgNormal,
          area: acc.areaSum,
        })
      ) {
        continue;
      }
      const sortedTris = [...acc.tris].sort((a, b) => b.area - a.area);
      const pts: Point3D[] = [centroid];
      const step = Math.max(1, Math.floor(sortedTris.length / 6));
      for (let i = 0; i < sortedTris.length && pts.length < 7; i += step) {
        pts.push(sortedTris[i].center);
      }
      out.push({ localIndex: fIdx, pts });
    }
    return out;
  }, filterFnBody);
}

async function findSolidEdgesInMesh(
  page: Page,
  filterFnBody: string
): Promise<PickCandidate[]> {
  return page.evaluate((fnStr) => {
    const cad = window.__test_bridge__?.useCadStore.getState();
    const doc = cad?.document;
    const payloads = (cad?.meshPayloads ?? []).filter(
      (p) => p.bodyKind !== 'SURFACE' && p.bodyKind !== 'CURVE' && p.edgePositions.length > 0
    );
    const activeBody = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
    const tipId = activeBody?.tipFeatureId;
    const solidPayload =
      payloads.find((p) => p.featureId === tipId) ?? payloads[payloads.length - 1];
    if (!solidPayload) return [];

    const predicate = new Function('info', `return (${fnStr})(info);`) as (info: {
      localIndex: number;
      min: Point3D;
      max: Point3D;
      mid: Point3D;
      length: number;
    }) => boolean;

    const pos = solidPayload.edgePositions;
    const eid = solidPayload.edgeIdMap;
    const segsByEdge = new Map<number, Array<[Point3D, Point3D]>>();
    for (let s = 0; s < eid.length; s++) {
      const eIdx = eid[s];
      const b0 = s * 6;
      const p0 = { x: pos[b0], y: pos[b0 + 1], z: pos[b0 + 2] };
      const p1 = { x: pos[b0 + 3], y: pos[b0 + 4], z: pos[b0 + 5] };
      let list = segsByEdge.get(eIdx);
      if (!list) {
        list = [];
        segsByEdge.set(eIdx, list);
      }
      list.push([p0, p1]);
    }

    const out: PickCandidate[] = [];
    for (const [eIdx, segs] of segsByEdge.entries()) {
      if (segs.length === 0) continue;
      let total = 0;
      const min = { x: Infinity, y: Infinity, z: Infinity };
      const max = { x: -Infinity, y: -Infinity, z: -Infinity };
      const midPts: Point3D[] = [];
      for (const [a, b] of segs) {
        total += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        min.x = Math.min(min.x, a.x, b.x);
        min.y = Math.min(min.y, a.y, b.y);
        min.z = Math.min(min.z, a.z, b.z);
        max.x = Math.max(max.x, a.x, b.x);
        max.y = Math.max(max.y, a.y, b.y);
        max.z = Math.max(max.z, a.z, b.z);
        midPts.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
      }
      const mid = {
        x: (min.x + max.x) / 2,
        y: (min.y + max.y) / 2,
        z: (min.z + max.z) / 2,
      };
      if (!predicate({ localIndex: eIdx, min, max, mid, length: total })) {
        continue;
      }
      const pFirst = segs[0][0];
      const pLast = segs[segs.length - 1][1];
      const pts: Point3D[] = [
        mid,
        {
          x: pFirst.x * 0.75 + pLast.x * 0.25,
          y: pFirst.y * 0.75 + pLast.y * 0.25,
          z: pFirst.z * 0.75 + pLast.z * 0.25,
        },
        {
          x: pFirst.x * 0.25 + pLast.x * 0.75,
          y: pFirst.y * 0.25 + pLast.y * 0.75,
          z: pFirst.z * 0.25 + pLast.z * 0.75,
        },
        ...midPts.slice(0, 4),
      ];
      out.push({ localIndex: eIdx, pts, edgeMid: mid });
    }
    return out;
  }, filterFnBody);
}

async function pick3DFaceUI(page: Page, candidate: PickCandidate): Promise<void> {
  const box = await page.locator('canvas').first().boundingBox();
  if (!box) throw new Error('找不到 3D Canvas');

  const trySamples = async () => {
    for (const pt of candidate.pts) {
      const scr = await world3DToCanvasScreen(page, pt.x, pt.y, pt.z);
      if (
        scr.canvasRelX < 10 ||
        scr.canvasRelX > box.width - 10 ||
        scr.canvasRelY < 10 ||
        scr.canvasRelY > box.height - 10
      ) {
        continue;
      }
      await clickWorld3D(page, pt.x, pt.y, pt.z);
      await page.waitForTimeout(100);
      const ok = await page.evaluate((idx) => {
        const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
        const last = subs[subs.length - 1];
        return last?.subType === 'FACE' && last?.localIndex === idx;
      }, candidate.localIndex);
      if (ok) return true;
    }
    return false;
  };

  if (await trySamples()) return;
  await orbitViewportUI(page, 40, -25);
  if (await trySamples()) return;

  throw new Error(`無法於 3D 視埠點選目標表面 FACE <${candidate.localIndex}>`);
}

async function pick3DEdgesUI(page: Page, candidates: PickCandidate[]): Promise<void> {
  const leftDock = page.locator('aside').first();
  const box = await page.locator('canvas').first().boundingBox();
  if (!box) throw new Error('找不到 3D Canvas');
  const wantedSet = new Set(candidates.map((c) => c.localIndex));

  for (const edge of candidates) {
    const alreadyPicked = await page.evaluate((idx) => {
      const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
      return subs.some((s) => s.subType === 'EDGE' && s.localIndex === idx);
    }, edge.localIndex);
    if (alreadyPicked) continue;

    const tryPick = async () => {
      for (const pt of edge.pts) {
        const scr = await world3DToCanvasScreen(page, pt.x, pt.y, pt.z);
        if (
          scr.canvasRelX < 8 ||
          scr.canvasRelX > box.width - 8 ||
          scr.canvasRelY < 8 ||
          scr.canvasRelY > box.height - 8
        ) {
          continue;
        }
        const beforeIndices = await page.evaluate(() =>
          (window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [])
            .filter((s) => s.subType === 'EDGE')
            .map((s) => s.localIndex)
        );
        await clickWorld3D(page, pt.x, pt.y, pt.z);
        await page.waitForTimeout(90);
        const afterIndices = await page.evaluate(() =>
          (window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [])
            .filter((s) => s.subType === 'EDGE')
            .map((s) => s.localIndex)
        );

        // 若誤擊已選邊造成反選，補點復原
        if (beforeIndices.some((b) => !afterIndices.includes(b))) {
          await clickWorld3D(page, pt.x, pt.y, pt.z);
          await page.waitForTimeout(80);
          continue;
        }

        // 若誤選非目標邊線，從左側清單移除
        for (const idx of afterIndices) {
          if (!beforeIndices.includes(idx) && idx !== edge.localIndex && !wantedSet.has(idx)) {
            const removeBtn = leftDock
              .locator('span', { hasText: new RegExp(`^邊線 <${idx}>$`) })
              .locator('..')
              .locator('button[title="移除此項目"], button[title="移除此邊線"]');
            if ((await removeBtn.count()) > 0) {
              await removeBtn.first().click();
              await page.waitForTimeout(60);
            }
          }
        }

        const nowHas = await page.evaluate((idx) => {
          const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
          return subs.some((s) => s.subType === 'EDGE' && s.localIndex === idx);
        }, edge.localIndex);
        if (nowHas) return true;
      }
      return false;
    };

    let picked = await tryPick();
    if (!picked) {
      await orbitViewportUI(page, -45, 30);
      picked = await tryPick();
    }
    if (!picked) {
      await orbitViewportUI(page, 85, -55);
      picked = await tryPick();
    }
    expect(picked, `無法選中邊線 EDGE <${edge.localIndex}> mid=${JSON.stringify(edge.edgeMid)}`).toBe(
      true
    );
  }
}

async function createRectBoxViaUI(
  page: Page,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  depth: number
): Promise<void> {
  await enterSketchOnDatumPlaneUI(page, '前基準面');
  await selectSketchRibbonToolUI(page, '邊角矩形');
  await clickSketch2D(page, x0, y0);
  await clickSketch2D(page, x1, y1);
  await page.keyboard.press('Escape');

  const w = Math.abs(x1 - x0);
  const h = Math.abs(y1 - y0);
  const midX = (x0 + x1) / 2;
  const midY = (y0 + y1) / 2;
  await placeSmartDimensionUI(page, [{ x: midX, y: y0 }], { x: midX, y: y0 - 6 }, String(w));
  await placeSmartDimensionUI(page, [{ x: x1, y: midY }], { x: x1 + 6, y: midY }, String(h));
  await confirmSketchViaUI(page);

  await openFeatureFromTabUI(page, '特徵 (Features)', '伸長填料');
  const leftDock = page.locator('aside').first();
  await expect(leftDock).toContainText(/伸長填料|Pad/);
  const depthInput = leftDock.locator('input[placeholder*="20"]').first();
  await depthInput.fill(String(depth));
  await confirmPropertyManagerUI(page);
}

test.describe('Gate 3.J: OCCT 防禦性幾何強化與效能優化全量回歸驗收', () => {
  test('測項 1：外部微隙開放殼層 STEP 匯入自動縫合修復，並於 UI 接續表面 POCKET + FILLET 閉環', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const fixturePath = await generateBrokenGapStepFixture('broken-gap-box.step');

    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 透過 OpenFileDialog 上傳含 4e-4 mm 縫隙的 6 面未縫合 STEP 檔
    const header = page.locator('header');
    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const openDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(openDialog).toBeVisible();
    await openDialog.locator('input[type="file"]').setInputFiles(fixturePath);
    await openDialog.locator('button:has-text("確認開啟 (Open)")').click();
    await expect(openDialog).toBeHidden({ timeout: 20_000 });
    await waitForCadAndSolverIdle(page, 45_000);

    // 2. 驗證狀態列健康回饋與 3D 實體幾何健康度
    await expect(page.getByText(/已匯入並自動修復 STEP 實體/)).toBeVisible({ timeout: 10_000 });
    await zoomToFitUI(page);
    await hideDatumPlanesUI(page);

    const importedSnap = await getSolidHealthSnapshot(page);
    expect(importedSnap.payloadCount).toBeGreaterThan(0);
    expect(importedSnap.boundingBox).not.toBeNull();
    expect(Math.abs(importedSnap.boundingBox!.spanX - 40)).toBeLessThan(0.2);
    expect(Math.abs(importedSnap.boundingBox!.spanY - 40)).toBeLessThan(0.2);
    expect(Math.abs(importedSnap.boundingBox!.spanZ - 20)).toBeLessThan(0.2);
    expect(Math.abs(importedSnap.volume - 32000)).toBeLessThan(80);

    // 3. 點選修復後實體之頂面 (Z=20) 進入草圖並繪製 10x10 中央孔槽
    const topFaces = await findSolidFacesInMesh(
      page,
      '(info) => info.avgNormal.z > 0.9 && info.max.z > 19.5'
    );
    expect(topFaces.length).toBeGreaterThan(0);
    await pick3DFaceUI(page, topFaces[0]);

    await header.getByRole('button', { name: '草圖 (Sketch)', exact: true }).click();
    await header.getByRole('button', { name: '草圖繪製', exact: true }).click();
    await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
    await waitForCameraStable(page, 70);

    const p0 = await world3DToSketch2D(page, 15, 15, 20);
    const p1 = await world3DToSketch2D(page, 25, 25, 20);
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await clickSketch2D(page, p0.x, p0.y);
    await clickSketch2D(page, p1.x, p1.y);
    await page.keyboard.press('Escape');
    await confirmSketchViaUI(page);

    // 4. 對匯入修復之實體執行盲孔 POCKET (深度 10 mm，反轉方向往 -Z 切削)
    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長除料');
    const leftDock = page.locator('aside').first();
    await expect(leftDock).toContainText(/伸長除料|Pocket/);
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.locator('input[placeholder*="10"]').first().fill('10');
    await confirmPropertyManagerUI(page);

    const afterPocketSnap = await getSolidHealthSnapshot(page);
    expect(afterPocketSnap.featureErrors).toEqual({});
    expect(Math.abs(afterPocketSnap.volume - 31000)).toBeLessThan(120);

    // 5. 對加工後頂面外框邊線執行 R2 圓角 (FILLET)
    await orbitViewportUI(page, -40, 25);
    const topEdges = await findSolidEdgesInMesh(
      page,
      '(info) => Math.abs(info.mid.z - 20) < 0.3 && info.length > 35'
    );
    expect(topEdges.length).toBeGreaterThan(0);
    await openFeatureFromTabUI(page, '特徵 (Features)', '圓角');
    await pick3DEdgesUI(page, [topEdges[0]]);
    await leftDock.locator('input[placeholder*="2 mm"]').first().fill('2');
    await confirmPropertyManagerUI(page);

    const finalSnap = await getSolidHealthSnapshot(page);
    expect(finalSnap.featureErrors).toEqual({});
    expect(finalSnap.volume).toBeLessThan(31000);
    expect(finalSnap.volume).toBeGreaterThan(30000);
    await saveStepScreenshot(page, 'gate3j-test1-healed-step-pocket-fillet', SCREENSHOT_DIR);

    // 6. 匯出 STEP 並於 Node OCCT 驗證 BRepCheck_Analyzer 通過
    const exported = await exportStepViaUI(page, 'gate3j-healed-machined', SCREENSHOT_DIR);
    const oc = await getNodeOCCT();
    const scope = new OCCTScope();
    try {
      const checkRes = readStepStreamWithHealing(
        oc,
        new Uint8Array(Buffer.from(exported.content, 'utf8'))
      );
      scope.track(checkRes.shape);
      expect(checkRes.health.solidCount).toBe(1);
      expect(checkRes.health.isValid).toBe(true);
      expect(checkRes.health.freeEdgeCount).toBe(0);
    } finally {
      scope.dispose();
    }

    await errorMonitor.assertClean();
  });

  test('測項 2：共面盲孔 POCKET 與多邊界 CHAMFER 全 UI 驗證與 STEP 精確體積比對 (<= 0.01%)', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 建立 40x40x20 置中基準方塊 (X∈[-20,20], Y∈[-20,20], Z∈[0,20]，體積 32000 mm³)
    await createRectBoxViaUI(page, -20, -20, 20, 20, 20);
    await zoomToFitUI(page);
    await hideDatumPlanesUI(page);

    // 2. 在頂面 Z=20 開啟草圖，繪製與頂面+側面(Y=20)共面之 20x20 階梯凹槽
    const topFaces = await findSolidFacesInMesh(
      page,
      '(info) => info.avgNormal.z > 0.9 && info.max.z > 19.5'
    );
    expect(topFaces.length).toBeGreaterThan(0);
    await pick3DFaceUI(page, topFaces[0]);

    const header = page.locator('header');
    await header.getByRole('button', { name: '草圖 (Sketch)', exact: true }).click();
    await header.getByRole('button', { name: '草圖繪製', exact: true }).click();
    await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
    await waitForCameraStable(page, 70);

    const p0 = await world3DToSketch2D(page, -10, 0, 20);
    const p1 = await world3DToSketch2D(page, 10, 20, 20);
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await clickSketch2D(page, p0.x, p0.y);
    await clickSketch2D(page, p1.x, p1.y);
    await page.keyboard.press('Escape');
    await confirmSketchViaUI(page);

    // 3. 盲孔除料深度 8 mm（X:[-10,10], Y:[0,20], Z:[12,20]，切去 3200 mm³ -> 理論體積 28800 mm³）
    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長除料');
    const leftDock = page.locator('aside').first();
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.locator('input[placeholder*="10"]').first().fill('8');
    await confirmPropertyManagerUI(page);

    const pocketStep = await exportStepViaUI(page, 'gate3j-coplanar-pocket', SCREENSHOT_DIR);
    const pocketTruth = await measureGroundTruthStepNode(pocketStep.filePath);
    expect(pocketTruth.report.solids).toBe(1);
    const pocketVolErr = Math.abs(pocketTruth.volume - 28800) / 28800;
    expect(pocketVolErr).toBeLessThanOrEqual(0.0001);

    // 4. 多條含共面槽交界邊線套用 CHAMFER D=1.5 mm
    await orbitViewportUI(page, -45, 28);
    const stepFloorEdge = await findSolidEdgesInMesh(
      page,
      '(info) => Math.abs(info.mid.z - 12) < 0.2 && Math.abs(info.mid.y - 0) < 0.2 && info.length > 18'
    );
    const topOuterEdge = await findSolidEdgesInMesh(
      page,
      '(info) => Math.abs(info.mid.z - 20) < 0.2 && Math.abs(info.mid.y - (-20)) < 0.2 && info.length > 35'
    );
    expect(stepFloorEdge.length).toBeGreaterThan(0);
    expect(topOuterEdge.length).toBeGreaterThan(0);

    await openFeatureFromTabUI(page, '特徵 (Features)', '倒角');
    await pick3DEdgesUI(page, [stepFloorEdge[0], topOuterEdge[0]]);
    await leftDock.locator('input[placeholder*="1.5"]').first().fill('1.5');
    await confirmPropertyManagerUI(page);

    const chamferSnap = await getSolidHealthSnapshot(page);
    expect(chamferSnap.featureErrors).toEqual({});
    await saveStepScreenshot(page, 'gate3j-test2-coplanar-pocket-chamfer', SCREENSHOT_DIR);

    // 5. STEP 匯出精確 B-Rep 體積校驗：
    //    外頂邊 (L=40, 90° 外凸直角) 倒角切除 0.5*1.5*1.5*40 = -45 mm³
    //    凹槽底邊 (L=20, 270° 內凹直角) 倒角填補 0.5*1.5*1.5*20 = +22.5 mm³ -> 理論體積 = 28777.5 mm³
    const chamferStep = await exportStepViaUI(page, 'gate3j-coplanar-chamfer', SCREENSHOT_DIR);
    const chamferTruth = await measureGroundTruthStepNode(chamferStep.filePath);
    expect(chamferTruth.report.solids).toBe(1);
    const chamferVolErr = Math.abs(chamferTruth.volume - 28777.5) / 28777.5;
    expect(chamferVolErr).toBeLessThanOrEqual(0.0001);

    await errorMonitor.assertClean();
  });

  test('測項 3：TNP 懸掛參照 (DANGLING) 錯誤隔離、上游健康實體保留與重新選邊恢復閉環', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 建立草圖1：外框 40x20 ([-20,-10]..[20,10]) + 內圓孔 (R=5 at (0,0)) -> 伸長填料 20 mm (理論體積 ≈ 14429.2 mm³)
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await clickSketch2D(page, -20, -10);
    await clickSketch2D(page, 20, 10);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(50);

    await selectSketchRibbonToolUI(page, '圓形');
    await clickSketch2D(page, 0, 0);
    await clickSketch2D(page, 5, 0);
    await page.keyboard.press('Escape');

    const createdCount = await page.evaluate(
      () => Object.keys(window.__test_bridge__?.useSketchStore.getState().entities ?? {}).length
    );
    expect(createdCount).toBe(5);
    await confirmSketchViaUI(page);

    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長填料');
    const leftDock = page.locator('aside').first();
    await leftDock.locator('input[placeholder*="20"]').first().fill('20');
    await confirmPropertyManagerUI(page);
    await zoomToFitUI(page);
    await hideDatumPlanesUI(page);

    const afterPadSnap = await getSolidHealthSnapshot(page);
    expect(Math.abs(afterPadSnap.volume - 14429.2)).toBeLessThan(150);

    // 2. 選取頂面圓孔口邊緣 (curveType=CIRCLE, Z=20, 圓心 (0,0), 圓周 ≈ 31.42 mm) 套用 R0.8 圓角
    await orbitViewportUI(page, -25, 30);
    const holeRimEdges = await findSolidEdgesInMesh(
      page,
      '(info) => Math.abs(info.mid.z - 20) < 0.25 && Math.hypot(info.mid.x, info.mid.y) < 1.5 && info.length > 28 && info.length < 35'
    );
    expect(holeRimEdges.length).toBeGreaterThan(0);

    await openFeatureFromTabUI(page, '特徵 (Features)', '圓角');
    await pick3DEdgesUI(page, [holeRimEdges[0]]);
    await leftDock.locator('input[placeholder*="2 mm"]').first().fill('0.8');
    await confirmPropertyManagerUI(page);

    const ids = await page.evaluate(() => {
      const doc = window.__test_bridge__?.useCadStore.getState().document;
      const body = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
      const sk = body?.features.find((f) => f.type === 'SKETCH');
      const fillet = body?.features.find((f) => f.type === 'FILLET');
      return { sketchId: sk?.id ?? '', filletId: fillet?.id ?? '' };
    });
    expect(ids.sketchId).toBeTruthy();
    expect(ids.filletId).toBeTruthy();
    await errorMonitor.assertClean();

    // 3. 切換回特徵樹分頁，雙擊草圖1進入編輯，點選刪除內圓孔並確認 -> 觸發下游 Fillet DANGLING 錯誤 (無任何 CIRCLE 邊線存在)
    await leftDock.getByRole('button', { name: '特徵樹', exact: true }).click();
    await leftDock.locator(`[data-feature-id="${ids.sketchId}"]`).dblclick();
    await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible({ timeout: 8000 });
    await waitForCameraStable(page, 70);

    await clickSketch2D(page, 5, 0);
    await page.keyboard.press('Delete');
    await page.waitForTimeout(100);

    const remainingEntities = await page.evaluate(
      () => Object.keys(window.__test_bridge__?.useSketchStore.getState().entities ?? {}).length
    );
    expect(remainingEntities).toBe(4);
    await confirmSketchViaUI(page);

    // 4. 斷言 FeatureManagerTree 精確顯示 DANGLING 錯誤圖示，且視埠仍保留上游 40x20x20 (16000 mm³) 健康實體
    await leftDock.getByRole('button', { name: '特徵樹', exact: true }).click();
    const failedSnap = await getSolidHealthSnapshot(page);
    const filletErrMsg = failedSnap.featureErrors[ids.filletId];
    expect(filletErrMsg).toBeTruthy();
    expect(filletErrMsg).toMatch(/DANGLING|找不到|拓撲命名|遺失/i);
    await expect(page.getByTestId(`feature-error-icon-${ids.filletId}`)).toBeVisible();

    expect(failedSnap.payloadCount).toBeGreaterThan(0);
    expect(failedSnap.vertexCount).toBeGreaterThan(0);
    expect(failedSnap.boundingBox).not.toBeNull();
    expect(Math.abs(failedSnap.boundingBox!.spanX - 40)).toBeLessThan(0.2);
    expect(Math.abs(failedSnap.boundingBox!.spanY - 20)).toBeLessThan(0.2);
    expect(Math.abs(failedSnap.boundingBox!.spanZ - 20)).toBeLessThan(0.2);
    expect(Math.abs(failedSnap.volume - 16000)).toBeLessThan(80);
    await saveStepScreenshot(page, 'gate3j-test3-dangling-isolated', SCREENSHOT_DIR);

    // 5. 雙擊失敗的 Fillet 節點進入屬性面板，清除失效邊並改選外框頂邊後確認恢復 SUCCESS
    await leftDock.locator(`[data-feature-id="${ids.filletId}"]`).dblclick();
    await expect(leftDock).toContainText(/圓角|Fillet/, { timeout: 8000 });
    await leftDock.locator('button:has-text("清除")').click();

    await orbitViewportUI(page, -35, 25);
    const outerTopEdges = await findSolidEdgesInMesh(
      page,
      '(info) => Math.abs(info.mid.y - 10) < 0.25 && Math.abs(info.mid.z - 20) < 0.25 && info.length > 38'
    );
    expect(outerTopEdges.length).toBeGreaterThan(0);
    await pick3DEdgesUI(page, [outerTopEdges[0]]);

    errorMonitor.clearLogs();
    await confirmPropertyManagerUI(page);

    await leftDock.getByRole('button', { name: '特徵樹', exact: true }).click();
    await expect(page.getByTestId(`feature-error-icon-${ids.filletId}`)).toBeHidden({ timeout: 10_000 });
    const recoveredSnap = await getSolidHealthSnapshot(page);
    expect(recoveredSnap.featureErrors).toEqual({});
    expect(recoveredSnap.volume).toBeLessThan(16000);
    expect(recoveredSnap.volume).toBeGreaterThan(15700);
    await saveStepScreenshot(page, 'gate3j-test3-recovered-success', SCREENSHOT_DIR);

    await errorMonitor.assertClean();
  });
});
