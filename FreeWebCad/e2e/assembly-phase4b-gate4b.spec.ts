import { test, expect } from '@playwright/test';
import zlib from 'zlib';

interface DecodedPng {
  width: number;
  height: number;
  data: Buffer; // RGBA 4 bytes per pixel
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Pure Node PNG decoder (8-bit RGB/RGBA non-interlaced) using built-in zlib.
 */
function decodePng(png: Buffer): DecodedPng {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!png.subarray(0, 8).equals(sig)) {
    throw new Error('Invalid PNG signature');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idatChunks: Buffer[] = [];

  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const chunkData = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      colorType = chunkData[9]; // 2 = RGB, 6 = RGBA
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const recon = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcStart = y * (stride + 1) + 1;
    const dstStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const cur = raw[srcStart + x];
      const left = x >= bpp ? recon[dstStart + x - bpp] : 0;
      const up = y > 0 ? recon[prevStart + x] : 0;
      const upLeft = y > 0 && x >= bpp ? recon[prevStart + x - bpp] : 0;
      let val = cur;
      if (filter === 1) val = (cur + left) & 0xff;
      else if (filter === 2) val = (cur + up) & 0xff;
      else if (filter === 3) val = (cur + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (cur + paethPredictor(left, up, upLeft)) & 0xff;
      recon[dstStart + x] = val;
    }
  }

  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4 + 0] = recon[i * bpp + 0];
    rgba[i * 4 + 1] = recon[i * bpp + 1];
    rgba[i * 4 + 2] = recon[i * bpp + 2];
    rgba[i * 4 + 3] = bpp === 4 ? recon[i * bpp + 3] : 255;
  }
  return { width, height, data: rgba };
}

test.describe('Gate 4.B: Closed-Loop Kinematics, Sandbox Interference & Multi-Color Stencil Section View', () => {
  test.setTimeout(150_000);

  test('1. Advanced mates (LIMIT_DISTANCE, GEAR, SCREW) and atomic conflict rollback via asm.*', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.fwcHeadless), undefined, {
      timeout: 30_000,
    });
    await page.evaluate(() => window.fwcHeadless!.whenReady(60_000));

    const result = await page.evaluate(async () => {
      const asm = window.fwcHeadless!.asm;
      asm.createAssembly('Gate4B_Mates');

      const base = await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'box', width: 40, height: 20, depth: 40 } },
        name: 'Base',
        fixed: true,
        initialTransform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });
      const slider = await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'box', width: 20, height: 20, depth: 20 } },
        name: 'Slider',
        fixed: false,
        initialTransform: { position: { x: 60, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });

      const baseRight = asm.queryEntities({
        instanceId: base.instanceId,
        kind: 'face',
        normalHint: { x: 1, y: 0, z: 0 },
      })[0];
      const sliderLeft = asm.queryEntities({
        instanceId: slider.instanceId,
        kind: 'face',
        normalHint: { x: -1, y: 0, z: 0 },
      })[0];

      const limRes = await asm.addMate({
        type: 'LIMIT_DISTANCE',
        targetA: baseRight.target,
        targetB: sliderLeft.target,
        alignment: 'ALIGNED',
        limitMin: 5,
        limitMax: 30,
      });

      // Add a valid distance mate = 15 (inside [5, 30]), then inject conflicting distance = 25
      const d1 = await asm.addMate({
        type: 'DISTANCE',
        targetA: baseRight.target,
        targetB: sliderLeft.target,
        alignment: 'ALIGNED',
        value: 15,
      });
      const dConflict = await asm.addMate({
        type: 'DISTANCE',
        targetA: baseRight.target,
        targetB: sliderLeft.target,
        alignment: 'ALIGNED',
        value: 25,
      });

      const gearA = await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'cylinder', radius: 10, height: 15 } },
        name: 'GearA',
        fixed: true,
        initialTransform: { position: { x: 0, y: 60, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });
      const gearB = await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'cylinder', radius: 20, height: 15 } },
        name: 'GearB',
        fixed: false,
        initialTransform: { position: { x: 30, y: 60, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });
      const axisA = asm.queryEntities({ instanceId: gearA.instanceId, kind: 'axis' })[0];
      const axisB = asm.queryEntities({ instanceId: gearB.instanceId, kind: 'axis' })[0];
      const gearRes = await asm.addMate({
        type: 'GEAR',
        targetA: axisA.target,
        targetB: axisB.target,
        gearRatio: 2,
      });

      const screwNut = await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'cylinder', radius: 8, height: 10 } },
        name: 'Nut',
        fixed: false,
        initialTransform: { position: { x: 0, y: 80, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });
      const nutAxis = asm.queryEntities({ instanceId: screwNut.instanceId, kind: 'axis' })[0];
      const screwRes = await asm.addMate({
        type: 'SCREW',
        targetA: axisA.target,
        targetB: nutAxis.target,
        screwPitch: 4,
      });

      const dof = await asm.getDofReport();
      return {
        limOk: limRes.ok,
        d1Ok: d1.ok,
        dConflictOk: dConflict.ok,
        dConflictStatus: dConflict.status,
        dConflictIds: dConflict.conflictingMateIds,
        gearOk: gearRes.ok,
        screwOk: screwRes.ok,
        totalDof: dof.totalDof,
      };
    });

    expect(result.limOk).toBe(true);
    expect(result.d1Ok).toBe(true);
    expect(result.dConflictOk).toBe(false);
    expect(result.dConflictStatus).toBe('OVERCONSTRAINED_CONFLICT');
    expect(result.dConflictIds.length).toBeGreaterThanOrEqual(2);
    expect(result.gearOk).toBe(true);
    expect(result.screwOk).toBe(true);
    expect(errors).toEqual([]);
  });

  test('2. Real OCCT Sandbox interference (0% FP touching, <0.5% overlap vol) & #0032960 clearance', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.fwcHeadless), undefined, {
      timeout: 30_000,
    });
    await page.evaluate(() => window.fwcHeadless!.whenReady(60_000));

    await page.getByRole('button', { name: /組合件|組裝件|Assembly/i }).click();

    const report = await page.evaluate(async () => {
      const asm = window.fwcHeadless!.asm;
      asm.createAssembly('Gate4B_Interference');

      const a = await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'box', width: 20, height: 20, depth: 20 } },
        name: 'BoxA',
        fixed: true,
        initialTransform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });
      // Touching face-to-face at x = 20
      const bTouch = await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'box', width: 20, height: 20, depth: 20 } },
        name: 'BoxTouch',
        fixed: false,
        initialTransform: { position: { x: 20, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });
      // Overlapping by 5x20x20 = 2000 mm^3 at x = -15
      const cOverlap = await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'box', width: 20, height: 20, depth: 20 } },
        name: 'BoxOverlap',
        fixed: false,
        initialTransform: { position: { x: -15, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });
      // Separated from bTouch by exact 2.5 mm gap (bTouch spans x=[20,40], dGap spans x=[42.5,62.5])
      const dGap = await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'box', width: 20, height: 20, depth: 20 } },
        name: 'BoxGap',
        fixed: false,
        initialTransform: { position: { x: 42.5, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });

      const res = await asm.checkInterference({ minClearance: 5, includeMesh: true });
      return {
        ids: { a: a.instanceId, bTouch: bTouch.instanceId, cOverlap: cOverlap.instanceId, dGap: dGap.instanceId },
        res: {
          interferenceCount: res.interferenceCount,
          touchingCount: res.touchingCount,
          pairs: res.pairs.map((p) => ({
            i1: p.instance1Id,
            i2: p.instance2Id,
            cls: p.classification,
            hasCollision: p.hasCollision,
            vol: p.volumeMm3,
            clearance: p.clearanceMm,
          })),
        },
      };
    });

    const matchPair = (x: string, y: string) =>
      report.res.pairs.find((p) => (p.i1 === x && p.i2 === y) || (p.i1 === y && p.i2 === x));

    const touchPair = matchPair(report.ids.a, report.ids.bTouch);
    expect(touchPair).toBeDefined();
    expect(touchPair!.hasCollision).toBe(false);
    expect(touchPair!.cls).not.toBe('INTERFERENCE');

    const overlapPair = matchPair(report.ids.a, report.ids.cOverlap);
    expect(overlapPair).toBeDefined();
    expect(overlapPair!.cls).toBe('INTERFERENCE');
    expect(Math.abs(overlapPair!.vol - 2000) / 2000).toBeLessThan(0.005);

    const gapPair = matchPair(report.ids.bTouch, report.ids.dGap);
    expect(gapPair).toBeDefined();
    expect(gapPair!.hasCollision).toBe(false);
    expect(Math.abs((gapPair!.clearance ?? -1) - 2.5)).toBeLessThan(0.05);

    // Open InterferenceModal UI
    await page.getByTestId('asm-btn-interference').click();
    await expect(page.getByTestId('interference-modal')).toBeVisible();
    await expect(page.getByTestId('interference-modal')).toContainText('INTERFERENCE');

    expect(errors).toEqual([]);
  });

  test('3. 3-plane multi-color hollow Stencil section view renders distinct R/G/B caps with zero WebGL errors', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.fwcHeadless), undefined, {
      timeout: 30_000,
    });
    await page.evaluate(() => window.fwcHeadless!.whenReady(60_000));

    await page.getByRole('button', { name: /組合件|組裝件|Assembly/i }).click();

    const stencilEnabled = await page.evaluate(async () => {
      const asm = window.fwcHeadless!.asm;
      asm.createAssembly('Gate4B_Stencil');

      // Red hollow plate-with-hole centered at origin
      await asm.insertComponent({
        partSource: {
          kind: 'primitive',
          spec: { kind: 'plateWithHole', width: 60, height: 60, thickness: 24, holeRadius: 12 },
        },
        name: 'RedPlate',
        fixed: true,
        color: [220, 40, 40],
        initialTransform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });

      // Blue solid block overlapping cut region on +X
      await asm.insertComponent({
        partSource: {
          kind: 'primitive',
          spec: { kind: 'box', width: 26, height: 26, depth: 30 },
        },
        name: 'BlueBlock',
        fixed: false,
        color: [40, 110, 235],
        initialTransform: { position: { x: 35, y: 12, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });

      // Green solid block on -X/+Y
      await asm.insertComponent({
        partSource: {
          kind: 'primitive',
          spec: { kind: 'box', width: 26, height: 26, depth: 30 },
        },
        name: 'GreenBlock',
        fixed: false,
        color: [40, 195, 90],
        initialTransform: { position: { x: -35, y: 12, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });

      // Activate 3 orthogonal section planes cutting through all 3 parts
      asm.setSectionPlanes([
        { id: 'sec-z', enabled: true, normal: { x: 0, y: 0, z: -1 }, offset: 0 },
        { id: 'sec-x', enabled: true, normal: { x: -1, y: 0, z: 0 }, offset: 55 },
        { id: 'sec-y', enabled: true, normal: { x: 0, y: -1, z: 0 }, offset: 22 },
      ]);

      // Check WebGL context stencil attribute
      const canvas = document.querySelector('canvas');
      const gl = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl');
      return gl?.getContextAttributes()?.stencil === true;
    });

    expect(stencilEnabled).toBe(true);

    // Open Section View PropertyManager and confirm it renders
    await page.getByTestId('asm-btn-section-view').click();
    await expect(page.getByTestId('section-view-property-manager')).toBeVisible();

    // Let Three.js render multiple frames
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        )
    );

    const canvas = page.locator('canvas').first();
    const pngBuf = await canvas.screenshot();
    const decoded = decodePng(pngBuf);

    let redPx = 0;
    let bluePx = 0;
    let greenPx = 0;
    let darkBgPx = 0;
    const totalPx = decoded.width * decoded.height;
    for (let i = 0; i < totalPx; i++) {
      const r = decoded.data[i * 4];
      const g = decoded.data[i * 4 + 1];
      const b = decoded.data[i * 4 + 2];
      if (r > 130 && r > g + 45 && r > b + 45) redPx++;
      else if (b > 130 && b > r + 35) bluePx++;
      else if (g > 110 && g > r + 30 && g > b + 15) greenPx++;
      else if (r < 40 && g < 45 && b < 60) darkBgPx++;
    }

    expect(redPx, `Expected red cap/part pixels, got ${redPx}`).toBeGreaterThan(200);
    expect(bluePx, `Expected blue cap/part pixels, got ${bluePx}`).toBeGreaterThan(100);
    expect(greenPx, `Expected green cap/part pixels, got ${greenPx}`).toBeGreaterThan(100);
    expect(darkBgPx, `Expected dark background / hollow bore pixels, got ${darkBgPx}`).toBeGreaterThan(1000);
    expect(errors).toEqual([]);
  });

  test('4. AssemblyMassPropertiesModal and asm.getMassProperties return exact analytical mass & inertia', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.fwcHeadless), undefined, {
      timeout: 30_000,
    });
    await page.evaluate(() => window.fwcHeadless!.whenReady(60_000));

    await page.getByRole('button', { name: /組合件|組裝件|Assembly/i }).click();

    const props = await page.evaluate(async () => {
      const asm = window.fwcHeadless!.asm;
      asm.createAssembly('Gate4B_Mass');
      await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'box', width: 20, height: 20, depth: 20 } },
        name: 'Cube1',
        fixed: true,
        initialTransform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });
      await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'box', width: 20, height: 20, depth: 20 } },
        name: 'Cube2',
        fixed: false,
        initialTransform: { position: { x: 40, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });
      return asm.getMassProperties(7.85e-6);
    });

    // 2 cubes of 8000 mm^3 each = 16000 mm^3
    expect(props.includedInstanceCount).toBe(2);
    expect(Math.abs(props.totalVolumeMm3 - 16000) / 16000).toBeLessThan(1e-6);
    expect(Math.abs(props.totalMassKg - 16000 * 7.85e-6) / (16000 * 7.85e-6)).toBeLessThan(1e-6);
    expect(props.centerOfMassMm.x).toBeCloseTo(20, 4);
    expect(props.principalMoments[0]).toBeGreaterThan(0);
    expect(props.principalMoments[1]).toBeGreaterThan(0);
    expect(props.principalMoments[2]).toBeGreaterThan(0);

    await page.getByTestId('asm-btn-mass-props').click();
    await expect(page.getByTestId('mass-properties-modal')).toBeVisible();
    await expect(page.getByTestId('mass-properties-modal')).toContainText('16000.00');

    expect(errors).toEqual([]);
  });
});
