/**
 * Sprint 6A Playwright E2E：製造級 Binary STL 整件與單體匯出（M02 / M03 真實瀏覽器下載驗收）
 * File: FreeWebCad/e2e/stlManufacturingExport.spec.ts
 *
 * 覆蓋 Sprint 6A 驗收編號：
 * - M02: 雙實體（A=3000 mm³, B=4000 mm³）整件與單體 Binary STL 實際下載檔獨立 Float32 解析：
 *        N > 0、byteLength === 84 + 50*N、各自 >= 12 片、open/nonManifold/sameDir === 0、
 *        minNormalDot > 0.999、整件含 2 連通殼層且帶號體積各與 3000 / 4000 誤差 < 1 mm³。
 * - M03: 六種異常情境（84-byte 空檔、缺一片、反繞序、Float32 退化、過期幾何、純開放曲面）
 *        於整件（ExportDialog UI）與單體（exportSolidSTL）兩入口均保證 download 次數 === 0 且有錯誤提示；
 *        修正後重新匯出正常觸發下載並通過 M02 檢查。
 */

import { test, expect, type Page, type Download } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

interface ParsedShellStats {
  triangleCount: number;
  signedVolumeMm3: number;
}

interface ParsedBinaryStlStats {
  byteLength: number;
  triangleCount: number;
  expectedByteLength: number;
  nonFiniteCount: number;
  degenerateCount: number;
  openEdgeCount: number;
  nonManifoldEdgeCount: number;
  sameDirectionEdgeCount: number;
  minNormalDot: number;
  totalSignedVolumeMm3: number;
  shells: ParsedShellStats[];
}

function quantizeFloat32Key(x: number, y: number, z: number): string {
  const qx = x === 0 ? 0 : x;
  const qy = y === 0 ? 0 : y;
  const qz = z === 0 ? 0 : z;
  return `${qx.toFixed(6)},${qy.toFixed(6)},${qz.toFixed(6)}`;
}

function parseWatertightBinaryStl(buf: Buffer): ParsedBinaryStlStats {
  const byteLength = buf.length;
  if (byteLength < 84) {
    return {
      byteLength,
      triangleCount: 0,
      expectedByteLength: 84,
      nonFiniteCount: 0,
      degenerateCount: 0,
      openEdgeCount: 0,
      nonManifoldEdgeCount: 0,
      sameDirectionEdgeCount: 0,
      minNormalDot: 0,
      totalSignedVolumeMm3: 0,
      shells: [],
    };
  }

  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const view = new DataView(ab);
  const triangleCount = view.getUint32(80, true);
  const expectedByteLength = 84 + triangleCount * 50;
  if (byteLength !== expectedByteLength || triangleCount === 0) {
    return {
      byteLength,
      triangleCount,
      expectedByteLength,
      nonFiniteCount: 0,
      degenerateCount: 0,
      openEdgeCount: 0,
      nonManifoldEdgeCount: 0,
      sameDirectionEdgeCount: 0,
      minNormalDot: 0,
      totalSignedVolumeMm3: 0,
      shells: [],
    };
  }

  let nonFiniteCount = 0;
  let degenerateCount = 0;
  let minNormalDot = 1;
  let totalSignedVolumeMm3 = 0;

  interface EdgeUse {
    fwd: number;
    rev: number;
    tris: number[];
  }
  const edgeMap = new Map<string, EdgeUse>();
  const triVols = new Float64Array(triangleCount);
  const triEdges: string[][] = [];

  for (let t = 0; t < triangleCount; t++) {
    const base = 84 + t * 50;
    const nx = view.getFloat32(base, true);
    const ny = view.getFloat32(base + 4, true);
    const nz = view.getFloat32(base + 8, true);

    const x1 = view.getFloat32(base + 12, true);
    const y1 = view.getFloat32(base + 16, true);
    const z1 = view.getFloat32(base + 20, true);
    const x2 = view.getFloat32(base + 24, true);
    const y2 = view.getFloat32(base + 28, true);
    const z2 = view.getFloat32(base + 32, true);
    const x3 = view.getFloat32(base + 36, true);
    const y3 = view.getFloat32(base + 40, true);
    const z3 = view.getFloat32(base + 44, true);

    const vals = [nx, ny, nz, x1, y1, z1, x2, y2, z2, x3, y3, z3];
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFiniteCount++;
    }

    const ux = x2 - x1;
    const uy = y2 - y1;
    const uz = z2 - z1;
    const vx = x3 - x1;
    const vy = y3 - y1;
    const vz = z3 - z1;
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    const area2 = Math.hypot(cx, cy, cz);
    if (area2 <= 1e-12) {
      degenerateCount++;
    } else {
      const nMag = Math.hypot(nx, ny, nz);
      if (nMag > 1e-12) {
        const dot = (nx * cx + ny * cy + nz * cz) / (nMag * area2);
        if (dot < minNormalDot) minNormalDot = dot;
      } else {
        minNormalDot = 0;
      }
    }

    const v2xv3x = y2 * z3 - z2 * y3;
    const v2xv3y = z2 * x3 - x2 * z3;
    const v2xv3z = x2 * y3 - y2 * x3;
    const tv = (x1 * v2xv3x + y1 * v2xv3y + z1 * v2xv3z) / 6;
    triVols[t] = tv;
    totalSignedVolumeMm3 += tv;

    const k1 = quantizeFloat32Key(x1, y1, z1);
    const k2 = quantizeFloat32Key(x2, y2, z2);
    const k3 = quantizeFloat32Key(x3, y3, z3);
    const pairs: Array<[string, string]> = [
      [k1, k2],
      [k2, k3],
      [k3, k1],
    ];
    const tKeys: string[] = [];
    for (const [a, b] of pairs) {
      const isFwd = a < b;
      const eKey = isFwd ? `${a}|${b}` : `${b}|${a}`;
      tKeys.push(eKey);
      let entry = edgeMap.get(eKey);
      if (!entry) {
        entry = { fwd: 0, rev: 0, tris: [] };
        edgeMap.set(eKey, entry);
      }
      if (isFwd) entry.fwd++;
      else entry.rev++;
      entry.tris.push(t);
    }
    triEdges.push(tKeys);
  }

  let openEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let sameDirectionEdgeCount = 0;
  for (const entry of edgeMap.values()) {
    const total = entry.fwd + entry.rev;
    if (total === 1) openEdgeCount++;
    else if (total > 2) nonManifoldEdgeCount++;
    else if (entry.fwd === 2 || entry.rev === 2) sameDirectionEdgeCount++;
  }

  const visited = new Uint8Array(triangleCount);
  const shells: ParsedShellStats[] = [];
  for (let t = 0; t < triangleCount; t++) {
    if (visited[t]) continue;
    visited[t] = 1;
    const stack = [t];
    let sCount = 0;
    let sVol = 0;
    while (stack.length > 0) {
      const cur = stack.pop()!;
      sCount++;
      sVol += triVols[cur];
      for (const eKey of triEdges[cur]) {
        const entry = edgeMap.get(eKey);
        if (!entry) continue;
        for (const nxt of entry.tris) {
          if (!visited[nxt]) {
            visited[nxt] = 1;
            stack.push(nxt);
          }
        }
      }
    }
    shells.push({ triangleCount: sCount, signedVolumeMm3: sVol });
  }

  return {
    byteLength,
    triangleCount,
    expectedByteLength,
    nonFiniteCount,
    degenerateCount,
    openEdgeCount,
    nonManifoldEdgeCount,
    sameDirectionEdgeCount,
    minNormalDot,
    totalSignedVolumeMm3,
    shells,
  };
}

async function waitForCadReady(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean(window.__test_bridge__?.useCadStore?.getState().document),
    undefined,
    { timeout: 30_000 }
  );
  await page.evaluate(async () => {
    const { workerPool } = await import('/src/workers/workerPool.ts');
    const deadline = Date.now() + 60_000;
    while (!workerPool.isCADReady()) {
      if (Date.now() > deadline) {
        throw new Error('CAD kernel init timeout');
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  });
}

async function buildTwoSolidsDocument(page: Page): Promise<{ solidAKey: string; solidBKey: string }> {
  return page.evaluate(async () => {
    const bridge = window.__test_bridge__!;
    const { useCadStore } = bridge;

    const frontPlane = {
      id: 'plane-front',
      name: '前基準面',
      origin: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 0, z: 1 },
      xDir: { x: 1, y: 0, z: 0 },
      yDir: { x: 0, y: 1, z: 0 },
    };

    useCadStore.getState().setDocument({
      id: 'doc-stl-m02',
      name: 'StlM02TwoSolids',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: 'Body1',
          placement: {
            position: { x: 0, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
          tipFeatureId: null,
          features: [
            {
              id: 'sk-a',
              name: '草圖A',
              type: 'SKETCH',
              isVisible: false,
              isSuppressed: false,
              plane: frontPlane,
              entities: {
                a1: { id: 'a1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 30, y: 0 }, isConstruction: false },
                a2: { id: 'a2', type: 'LINE', start: { x: 30, y: 0 }, end: { x: 30, y: 10 }, isConstruction: false },
                a3: { id: 'a3', type: 'LINE', start: { x: 30, y: 10 }, end: { x: 0, y: 10 }, isConstruction: false },
                a4: { id: 'a4', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 0, y: 0 }, isConstruction: false },
              },
              constraints: {},
            },
            {
              id: 'pad-a',
              name: '實體A',
              type: 'PAD',
              isVisible: true,
              isSuppressed: false,
              sketchId: 'sk-a',
              depth: 10,
              isSymmetric: false,
              isReversed: false,
              mergeSolids: false,
            },
            {
              id: 'sk-b',
              name: '草圖B',
              type: 'SKETCH',
              isVisible: false,
              isSuppressed: false,
              plane: frontPlane,
              entities: {
                b1: { id: 'b1', type: 'LINE', start: { x: 60, y: 0 }, end: { x: 100, y: 0 }, isConstruction: false },
                b2: { id: 'b2', type: 'LINE', start: { x: 100, y: 0 }, end: { x: 100, y: 10 }, isConstruction: false },
                b3: { id: 'b3', type: 'LINE', start: { x: 100, y: 10 }, end: { x: 60, y: 10 }, isConstruction: false },
                b4: { id: 'b4', type: 'LINE', start: { x: 60, y: 10 }, end: { x: 60, y: 0 }, isConstruction: false },
              },
              constraints: {},
            },
            {
              id: 'pad-b',
              name: '實體B',
              type: 'PAD',
              isVisible: true,
              isSuppressed: false,
              sketchId: 'sk-b',
              depth: 10,
              isSymmetric: false,
              isReversed: false,
              mergeSolids: false,
            },
          ],
        },
      ],
    });

    await useCadStore.getState().recomputeDocument();
    const catalog = useCadStore.getState().solidCatalog['body-1'] ?? [];
    if (catalog.length !== 2) {
      throw new Error(`Expected 2 solids in catalog, got ${catalog.length}`);
    }
    const sorted = [...catalog].sort((x, y) => x.volume - y.volume);
    return { solidAKey: sorted[0].solidKey, solidBKey: sorted[1].solidKey };
  });
}

test.describe('Sprint 6A E2E: 製造級 Binary STL 整件與單體匯出驗收 (M02–M03)', () => {
  test.setTimeout(120_000);

  test('M02: 雙實體 (3000/4000 mm³) 整件與單體 Binary STL 實際下載檔獨立解析水密與體積', async ({
    page,
  }, testInfo) => {
    await page.goto('/');
    await waitForCadReady(page);
    const { solidAKey, solidBKey } = await buildTwoSolidsDocument(page);

    const outDir = testInfo.outputPath('stl-m02');
    fs.mkdirSync(outDir, { recursive: true });

    // 1. 透過 ExportDialog UI 匯出整件 Binary STL
    await page.evaluate(() => {
      window.__test_bridge__!.useUIStore.getState().openDialog('EXPORT');
    });
    await page.getByTestId('export-format-STL').click();
    const wholeDownloadPromise = page.waitForEvent('download', { timeout: 20_000 });
    await page.getByTestId('export-confirm-btn').click();
    const wholeDownload: Download = await wholeDownloadPromise;
    const wholePath = path.join(outDir, 'whole-two-solids.stl');
    await wholeDownload.saveAs(wholePath);

    const wholeStats = parseWatertightBinaryStl(fs.readFileSync(wholePath));
    expect(wholeStats.byteLength).toBe(wholeStats.expectedByteLength);
    expect(wholeStats.triangleCount).toBeGreaterThanOrEqual(24);
    expect(wholeStats.nonFiniteCount).toBe(0);
    expect(wholeStats.degenerateCount).toBe(0);
    expect(wholeStats.openEdgeCount).toBe(0);
    expect(wholeStats.nonManifoldEdgeCount).toBe(0);
    expect(wholeStats.sameDirectionEdgeCount).toBe(0);
    expect(wholeStats.minNormalDot).toBeGreaterThan(0.999);
    expect(wholeStats.shells).toHaveLength(2);
    const sortedShellVols = wholeStats.shells.map((s) => s.signedVolumeMm3).sort((a, b) => a - b);
    expect(Math.abs(sortedShellVols[0] - 3000)).toBeLessThan(1);
    expect(Math.abs(sortedShellVols[1] - 4000)).toBeLessThan(1);

    // 2. 透過單體匯出入口匯出實體 A 與實體 B Binary STL
    const dlAPromise = page.waitForEvent('download', { timeout: 20_000 });
    const okA = await page.evaluate(
      (key) => window.__test_bridge__!.useCadStore.getState().exportSolidSTL('body-1', key, 0.1, 'SolidA'),
      solidAKey
    );
    expect(okA).toBe(true);
    const pathA = path.join(outDir, 'solid-a.stl');
    await (await dlAPromise).saveAs(pathA);
    const statsA = parseWatertightBinaryStl(fs.readFileSync(pathA));
    expect(statsA.byteLength).toBe(statsA.expectedByteLength);
    expect(statsA.triangleCount).toBeGreaterThanOrEqual(12);
    expect(statsA.openEdgeCount).toBe(0);
    expect(statsA.nonManifoldEdgeCount).toBe(0);
    expect(statsA.sameDirectionEdgeCount).toBe(0);
    expect(statsA.minNormalDot).toBeGreaterThan(0.999);
    expect(Math.abs(statsA.totalSignedVolumeMm3 - 3000)).toBeLessThan(1);

    const dlBPromise = page.waitForEvent('download', { timeout: 20_000 });
    const okB = await page.evaluate(
      (key) => window.__test_bridge__!.useCadStore.getState().exportSolidSTL('body-1', key, 0.1, 'SolidB'),
      solidBKey
    );
    expect(okB).toBe(true);
    const pathB = path.join(outDir, 'solid-b.stl');
    await (await dlBPromise).saveAs(pathB);
    const statsB = parseWatertightBinaryStl(fs.readFileSync(pathB));
    expect(statsB.byteLength).toBe(statsB.expectedByteLength);
    expect(statsB.triangleCount).toBeGreaterThanOrEqual(12);
    expect(statsB.openEdgeCount).toBe(0);
    expect(statsB.nonManifoldEdgeCount).toBe(0);
    expect(statsB.sameDirectionEdgeCount).toBe(0);
    expect(statsB.minNormalDot).toBeGreaterThan(0.999);
    expect(Math.abs(statsB.totalSignedVolumeMm3 - 4000)).toBeLessThan(1);
  });

  test('M03: 六種異常情境雙入口 download 次數 === 0，修正後恢復匯出並通過 M02 檢查', async ({
    page,
  }, testInfo) => {
    await page.goto('/');
    await waitForCadReady(page);
    const { solidAKey } = await buildTwoSolidsDocument(page);

    let downloadCount = 0;
    const onDownload = (): void => {
      downloadCount++;
    };
    page.on('download', onDownload);

    // 情境 1–4：透過 Worker 代理注入損壞 STL（84-byte 空檔 / 缺一片 / 反繞序 / Float32 退化）
    const corruptedCases = ['empty84', 'missingFacet', 'reversedWinding', 'float32Degenerate'] as const;
    for (const kind of corruptedCases) {
      await page.evaluate(
        async ({ caseKind, key }) => {
          const { workerPool } = await import('/src/workers/workerPool.ts');
          const buildTet = (opts: {
            dropLast?: boolean;
            reverse?: boolean;
            degenerateFirst?: boolean;
          }): ArrayBuffer => {
            const p0: [number, number, number] = [0, 0, 0];
            const p1: [number, number, number] = [10, 0, 0];
            const p2: [number, number, number] = [0, 10, 0];
            const p3: [number, number, number] = [0, 0, 10];
            let tris: Array<[[number, number, number], [number, number, number], [number, number, number]]> = [
              [p0, p2, p1],
              [p0, p1, p3],
              [p0, p3, p2],
              [p1, p2, p3],
            ];
            if (opts.dropLast) tris = tris.slice(0, 3);
            if (opts.reverse) tris = tris.map(([a, b, c]) => [a, c, b]);
            if (opts.degenerateFirst) tris[0] = [p0, p0, p1];
            const buf = new ArrayBuffer(84 + tris.length * 50);
            const view = new DataView(buf);
            view.setUint32(80, tris.length, true);
            tris.forEach(([a, b, c], i) => {
              const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
              const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
              const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
              const mag = Math.hypot(nx, ny, nz) || 1;
              const base = 84 + i * 50;
              view.setFloat32(base, nx / mag, true);
              view.setFloat32(base + 4, ny / mag, true);
              view.setFloat32(base + 8, nz / mag, true);
              view.setFloat32(base + 12, a[0], true);
              view.setFloat32(base + 16, a[1], true);
              view.setFloat32(base + 20, a[2], true);
              view.setFloat32(base + 24, b[0], true);
              view.setFloat32(base + 28, b[1], true);
              view.setFloat32(base + 32, b[2], true);
              view.setFloat32(base + 36, c[0], true);
              view.setFloat32(base + 40, c[1], true);
              view.setFloat32(base + 44, c[2], true);
            });
            return buf;
          };

          const makeBadBuf = (): ArrayBuffer => {
            if (caseKind === 'empty84') return new ArrayBuffer(84);
            if (caseKind === 'missingFacet') return buildTet({ dropLast: true });
            if (caseKind === 'reversedWinding') return buildTet({ reverse: true });
            return buildTet({ degenerateFirst: true });
          };

          const origGetWorker = workerPool.getCADWorker.bind(workerPool);
          const patched = origGetWorker();
          const origWhole = patched.exportSTL;
          const origSingle = patched.exportSolidSTL;
          workerPool.getCADWorker = (() => ({
            ...patched,
            exportSTL: async () => makeBadBuf(),
            exportSolidSTL: async () => makeBadBuf(),
          })) as typeof workerPool.getCADWorker;

          try {
            const okSingle = await window.__test_bridge__!.useCadStore
              .getState()
              .exportSolidSTL('body-1', key, 0.1, `Bad_${caseKind}`);
            if (okSingle) throw new Error(`Single STL export unexpectedly succeeded for ${caseKind}`);
          } finally {
            workerPool.getCADWorker = origGetWorker;
            void origWhole;
            void origSingle;
          }
        },
        { caseKind: kind, key: solidAKey }
      );

      // ExportDialog UI 整件匯出同樣攔截
      await page.evaluate((caseKind) => {
        const w = window as unknown as {
          __origGetCadWorker?: () => unknown;
          __stlPatchActive?: string;
        };
        w.__stlPatchActive = caseKind;
      }, kind);

      await page.evaluate(async (caseKind) => {
        const { workerPool } = await import('/src/workers/workerPool.ts');
        const makeBadBuf = (): ArrayBuffer => {
          if (caseKind === 'empty84') return new ArrayBuffer(84);
          const p0: [number, number, number] = [0, 0, 0];
          const p1: [number, number, number] = [10, 0, 0];
          const p2: [number, number, number] = [0, 10, 0];
          const p3: [number, number, number] = [0, 0, 10];
          let tris: Array<[[number, number, number], [number, number, number], [number, number, number]]> = [
            [p0, p2, p1],
            [p0, p1, p3],
            [p0, p3, p2],
            [p1, p2, p3],
          ];
          if (caseKind === 'missingFacet') tris = tris.slice(0, 3);
          if (caseKind === 'reversedWinding') tris = tris.map(([a, b, c]) => [a, c, b]);
          if (caseKind === 'float32Degenerate') tris[0] = [p0, p0, p1];
          const buf = new ArrayBuffer(84 + tris.length * 50);
          const view = new DataView(buf);
          view.setUint32(80, tris.length, true);
          tris.forEach(([a, b, c], i) => {
            const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
            const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
            const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            const mag = Math.hypot(nx, ny, nz) || 1;
            const base = 84 + i * 50;
            view.setFloat32(base, nx / mag, true);
            view.setFloat32(base + 4, ny / mag, true);
            view.setFloat32(base + 8, nz / mag, true);
            view.setFloat32(base + 12, a[0], true);
            view.setFloat32(base + 16, a[1], true);
            view.setFloat32(base + 20, a[2], true);
            view.setFloat32(base + 24, b[0], true);
            view.setFloat32(base + 28, b[1], true);
            view.setFloat32(base + 32, b[2], true);
            view.setFloat32(base + 36, c[0], true);
            view.setFloat32(base + 40, c[1], true);
            view.setFloat32(base + 44, c[2], true);
          });
          return buf;
        };
        const w = window as unknown as {
          __origGetWorker?: typeof workerPool.getCADWorker;
        };
        if (!w.__origGetWorker) {
          w.__origGetWorker = workerPool.getCADWorker.bind(workerPool);
        }
        const real = w.__origGetWorker();
        workerPool.getCADWorker = (() => ({
          ...real,
          exportSTL: async () => makeBadBuf(),
        })) as typeof workerPool.getCADWorker;
        window.__test_bridge__!.useUIStore.getState().openDialog('EXPORT');
      }, kind);

      await page.getByTestId('export-format-STL').click();
      await page.getByTestId('export-confirm-btn').click();
      await expect(page.getByTestId('export-dialog-error')).toBeVisible({ timeout: 10_000 });
      await page.evaluate(async () => {
        const { workerPool } = await import('/src/workers/workerPool.ts');
        const w = window as unknown as { __origGetWorker?: typeof workerPool.getCADWorker };
        if (w.__origGetWorker) {
          workerPool.getCADWorker = w.__origGetWorker;
          delete w.__origGetWorker;
        }
        window.__test_bridge__!.useUIStore.getState().closeDialog();
      });
    }

    // 情境 5：過期幾何 (isGeometryStale: true) — 真實未 Mock 攔截
    await page.evaluate(() => {
      window.__test_bridge__!.useCadStore.setState({ isGeometryStale: true });
    });
    const okStaleSingle = await page.evaluate(
      (key) => window.__test_bridge__!.useCadStore.getState().exportSolidSTL('body-1', key, 0.1, 'StaleSolid'),
      solidAKey
    );
    expect(okStaleSingle).toBe(false);
    await page.evaluate(() => {
      window.__test_bridge__!.useUIStore.getState().openDialog('EXPORT');
    });
    await page.getByTestId('export-format-STL').click();
    await expect(page.getByTestId('export-confirm-btn')).toBeDisabled();
    await page.evaluate(() => {
      window.__test_bridge__!.useUIStore.getState().closeDialog();
      window.__test_bridge__!.useCadStore.setState({ isGeometryStale: false });
    });

    // 情境 6：純開放曲面 (SURFACE_EXTRUDE) — 真實未 Mock Worker 攔截
    await page.evaluate(async () => {
      const { useCadStore } = window.__test_bridge__!;
      const frontPlane = {
        id: 'plane-front',
        name: '前基準面',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };
      useCadStore.getState().setDocument({
        id: 'doc-open-surface',
        name: 'OpenSurfaceOnly',
        unit: 'MMGS',
        activeBodyId: 'body-surf',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-surf',
            name: 'SurfBody',
            placement: {
              position: { x: 0, y: 0, z: 0 },
              rotation: { x: 0, y: 0, z: 0, w: 1 },
            },
            tipFeatureId: null,
            features: [
              {
                id: 'sk-open-line',
                name: '開放線段',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                plane: frontPlane,
                entities: {
                  ln1: { id: 'ln1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 25, y: 0 }, isConstruction: false },
                },
                constraints: {},
              },
              {
                id: 'surf-ext-1',
                name: '開放曲面',
                type: 'SURFACE_EXTRUDE',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-open-line',
                depth: 15,
              },
            ],
          },
        ],
      });
      await useCadStore.getState().recomputeDocument();
    });
    const okOpenSingle = await page.evaluate(() =>
      window.__test_bridge__!.useCadStore.getState().exportSolidSTL('body-surf', 'surf-ext-1', 0.1, 'OpenSurf')
    );
    expect(okOpenSingle).toBe(false);
    await page.evaluate(() => {
      window.__test_bridge__!.useUIStore.getState().openDialog('EXPORT');
    });
    await page.getByTestId('export-format-STL').click();
    await page.getByTestId('export-confirm-btn').click();
    await expect(page.getByTestId('export-dialog-error')).toBeVisible({ timeout: 10_000 });
    await page.evaluate(() => {
      window.__test_bridge__!.useUIStore.getState().closeDialog();
    });

    // 以上 6 種情境合計下載次數必須嚴格為 0
    expect(downloadCount).toBe(0);

    // 修正回合法雙實體模型後重新匯出，必須成功觸發 1 次下載並通過 M02 檢查
    await buildTwoSolidsDocument(page);
    await page.evaluate(() => {
      window.__test_bridge__!.useUIStore.getState().openDialog('EXPORT');
    });
    await page.getByTestId('export-format-STL').click();
    const recoveredPromise = page.waitForEvent('download', { timeout: 20_000 });
    await page.getByTestId('export-confirm-btn').click();
    const recovered = await recoveredPromise;
    const recoveredPath = path.join(testInfo.outputPath('stl-m03'), 'recovered-two-solids.stl');
    fs.mkdirSync(path.dirname(recoveredPath), { recursive: true });
    await recovered.saveAs(recoveredPath);

    expect(downloadCount).toBe(1);
    const recoveredStats = parseWatertightBinaryStl(fs.readFileSync(recoveredPath));
    expect(recoveredStats.byteLength).toBe(recoveredStats.expectedByteLength);
    expect(recoveredStats.openEdgeCount).toBe(0);
    expect(recoveredStats.nonManifoldEdgeCount).toBe(0);
    expect(recoveredStats.sameDirectionEdgeCount).toBe(0);
    expect(recoveredStats.minNormalDot).toBeGreaterThan(0.999);
    expect(recoveredStats.shells).toHaveLength(2);
    const recVols = recoveredStats.shells.map((s) => s.signedVolumeMm3).sort((a, b) => a - b);
    expect(Math.abs(recVols[0] - 3000)).toBeLessThan(1);
    expect(Math.abs(recVols[1] - 4000)).toBeLessThan(1);

    page.off('download', onDownload);
  });
});
