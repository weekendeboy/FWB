/**
 * Sprint 6A Task S6A-5: 整件與單體統一下載守衛與缺陷回饋 UI 單元測試
 * File: FreeWebCad/src/ui/__tests__/stlUnifiedExportGuardUi.test.tsx
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExportDialog, executeExportDialogAction } from '../Dialogs/ExportDialog';
import { useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { createDefaultDocument } from '../../store/slices/cadStoreHelpers';
import { workerPool } from '../../workers/workerPool';
import type { DocumentTree } from '../../types/document';
import type { SolidCatalogEntry } from '../../types/features';
import type { StlExportOptions } from '../../types/worker-rpc';

interface FacetInput {
  v1: [number, number, number];
  v2: [number, number, number];
  v3: [number, number, number];
  normal?: [number, number, number];
}

function makeBoxFacets(
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  outward = true
): FacetInput[] {
  const p000: [number, number, number] = [x0, y0, z0];
  const p100: [number, number, number] = [x1, y0, z0];
  const p110: [number, number, number] = [x1, y1, z0];
  const p010: [number, number, number] = [x0, y1, z0];
  const p001: [number, number, number] = [x0, y0, z1];
  const p101: [number, number, number] = [x1, y0, z1];
  const p111: [number, number, number] = [x1, y1, z1];
  const p011: [number, number, number] = [x0, y1, z1];

  const outwardTris: Array<
    [[number, number, number], [number, number, number], [number, number, number]]
  > = [
    [p000, p010, p110],
    [p000, p110, p100],
    [p001, p101, p111],
    [p001, p111, p011],
    [p000, p100, p101],
    [p000, p101, p001],
    [p010, p011, p111],
    [p010, p111, p110],
    [p000, p001, p011],
    [p000, p011, p010],
    [p100, p110, p111],
    [p100, p111, p101],
  ];

  return outwardTris.map(([a, b, c]) =>
    outward ? { v1: a, v2: b, v3: c } : { v1: a, v2: c, v3: b }
  );
}

function buildBinaryStlFromFacets(facets: FacetInput[]): ArrayBuffer {
  const buf = new ArrayBuffer(84 + facets.length * 50);
  const view = new DataView(buf);
  view.setUint32(80, facets.length, true);
  let offset = 84;
  for (const f of facets) {
    let nx = f.normal?.[0] ?? 0;
    let ny = f.normal?.[1] ?? 0;
    let nz = f.normal?.[2] ?? 0;
    if (!f.normal) {
      const ax = f.v2[0] - f.v1[0];
      const ay = f.v2[1] - f.v1[1];
      const az = f.v2[2] - f.v1[2];
      const bx = f.v3[0] - f.v1[0];
      const by = f.v3[1] - f.v1[1];
      const bz = f.v3[2] - f.v1[2];
      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      const len = Math.hypot(cx, cy, cz) || 1;
      nx = cx / len;
      ny = cy / len;
      nz = cz / len;
    }
    view.setFloat32(offset, nx, true);
    view.setFloat32(offset + 4, ny, true);
    view.setFloat32(offset + 8, nz, true);
    view.setFloat32(offset + 12, f.v1[0], true);
    view.setFloat32(offset + 16, f.v1[1], true);
    view.setFloat32(offset + 20, f.v1[2], true);
    view.setFloat32(offset + 24, f.v2[0], true);
    view.setFloat32(offset + 28, f.v2[1], true);
    view.setFloat32(offset + 32, f.v2[2], true);
    view.setFloat32(offset + 36, f.v3[0], true);
    view.setFloat32(offset + 40, f.v3[1], true);
    view.setFloat32(offset + 44, f.v3[2], true);
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }
  return buf;
}

function makeTestDocument(): DocumentTree {
  const doc = createDefaultDocument('BracketPart');
  doc.id = 'doc-s6a5';
  doc.bodies[0].features.push({
    id: 'pad-main',
    name: '底座凸台',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-1',
    depth: 10,
    isSymmetric: false,
    isReversed: false,
  });
  return doc;
}

const TEST_CATALOG: Record<string, SolidCatalogEntry[]> = {
  'body-main': [
    {
      solidKey: 'pad-main::s0',
      sourceFeatureId: 'pad-main',
      name: '主體外殼',
      volume: 1000,
      centroid: { x: 5, y: 5, z: 5 },
      boundingBox: {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 10, y: 10, z: 10 },
      },
    },
  ],
};

describe('S6A-5: 整件 (ExportDialog) 與單體 (exportSolidSTL) 統一下載守衛與缺陷回饋 UI', () => {
  let downloadClickSpy: ReturnType<typeof vi.fn>;
  let createObjectUrlSpy: ReturnType<typeof vi.fn>;
  let originalWindow: typeof globalThis.window | undefined;
  let originalCreateObjectUrl: typeof URL.createObjectURL | undefined;
  let originalRevokeObjectUrl: typeof URL.revokeObjectURL | undefined;

  beforeEach(() => {
    downloadClickSpy = vi.fn();
    createObjectUrlSpy = vi.fn(() => 'blob:mock-stl');

    originalWindow = globalThis.window;
    originalCreateObjectUrl = URL.createObjectURL;
    originalRevokeObjectUrl = URL.revokeObjectURL;

    URL.createObjectURL = createObjectUrlSpy as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;

    const fakeAnchor = {
      href: '',
      download: '',
      click: downloadClickSpy,
    };

    const fakeWindow = {
      document: {
        createElement: vi.fn(() => fakeAnchor),
        body: {
          appendChild: vi.fn(),
          removeChild: vi.fn(),
        },
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
    };

    Object.defineProperty(globalThis, 'window', {
      value: fakeWindow,
      configurable: true,
      writable: true,
    });

    const doc = makeTestDocument();
    useCadStore.setState({
      document: doc,
      recomputeVersion: 5,
      isGeometryStale: false,
      isRecomputing: false,
      featureErrors: {},
      pausedFeatureIds: {},
      featureRecoveryHints: {},
      tnpDiagnostics: {},
      solidCatalog: TEST_CATALOG,
      statusMessage: 'Ready',
    });
    useUIStore.setState({
      activeDialog: 'EXPORT',
      statusMessage: 'Ready',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalCreateObjectUrl) {
      URL.createObjectURL = originalCreateObjectUrl;
    }
    if (originalRevokeObjectUrl) {
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, 'window');
    } else {
      Object.defineProperty(globalThis, 'window', {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });

  it('入口一 ExportDialog：阻擋所有 S6A-3/S6A-4 缺陷與過期版本並保證下載次數 === 0，修復後成功下載', async () => {
    const runExport = async (
      mockImpl: (
        doc: DocumentTree,
        deflection: number,
        options?: StlExportOptions
      ) => Promise<ArrayBuffer>
    ) => {
      const exportStlMock = vi.fn(mockImpl);
      vi.spyOn(workerPool, 'getCADWorker').mockReturnValue({
        exportSTL: exportStlMock,
      } as unknown as ReturnType<typeof workerPool.getCADWorker>);

      let latestError: string | null = null;
      let latestStatus = '';
      const closeSpy = vi.fn();
      const setExportingSpy = vi.fn();
      const state = useCadStore.getState();

      const ok = await executeExportDialogAction({
        selectedFormat: 'STL',
        fileName: 'BracketPart',
        linearDeflection: 0.1,
        document: state.document,
        isGeometryStale: state.isGeometryStale,
        isRecomputing: state.isRecomputing,
        recomputeVersion: state.recomputeVersion,
        tnpDiagnostics: state.tnpDiagnostics,
        solidCatalog: state.solidCatalog,
        sketchEntities: {},
        getLatestCadState: () => useCadStore.getState(),
        setIsExporting: setExportingSpy,
        setErrorMsg: (msg) => {
          latestError = msg;
        },
        setStatusMessage: (msg) => {
          latestStatus = msg;
        },
        closeDialog: closeSpy,
      });

      return { ok, exportStlMock, latestError, latestStatus, closeSpy };
    };

    // 1. 84-byte 空檔 / 0 三角形
    const rEmpty = await runExport(async () => new ArrayBuffer(84));
    expect(rEmpty.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(0);
    expect(rEmpty.closeSpy).not.toHaveBeenCalled();
    expect(rEmpty.exportStlMock).toHaveBeenCalledWith(expect.anything(), 0.1, {
      expectedRecomputeVersion: 5,
      isGeometryStale: false,
    });
    expect(rEmpty.latestError).toContain('pad-main::s0');
    expect(rEmpty.latestError).toContain('主體外殼');
    expect(rEmpty.latestError).toContain('ZERO_TRIANGLES');
    expect(rEmpty.latestError).toContain('數量: 1');

    // 2. 缺一片 / 開放邊 (OPEN_EDGE)
    const missingTri = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    missingTri.pop();
    const rOpenEdge = await runExport(async () => buildBinaryStlFromFacets(missingTri));
    expect(rOpenEdge.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rOpenEdge.latestError).toContain('pad-main::s0');
    expect(rOpenEdge.latestError).toContain('OPEN_EDGE');
    expect(rOpenEdge.latestError).toContain('數量: 3');
    expect(rOpenEdge.latestError).toContain('邊位置:');

    // 3. 非流形邊 (NON_MANIFOLD_EDGE)
    const nonManifold = [
      ...makeBoxFacets(0, 0, 0, 10, 10, 10, true),
      ...makeBoxFacets(10, 10, 0, 20, 20, 10, true),
    ];
    const rNonManifold = await runExport(async () => buildBinaryStlFromFacets(nonManifold));
    expect(rNonManifold.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rNonManifold.latestError).toContain('pad-main::s0');
    expect(rNonManifold.latestError).toContain('NON_MANIFOLD_EDGE');
    expect(rNonManifold.latestError).toContain('邊位置:');

    // 4. 反繞序 / 負帶號體積
    const invertedBox = makeBoxFacets(0, 0, 0, 10, 10, 10, false);
    const rInverted = await runExport(async () => buildBinaryStlFromFacets(invertedBox));
    expect(rInverted.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rInverted.latestError).toContain('pad-main::s0');
    expect(rInverted.latestError).toContain('INVALID_SHELL_VOLUME');
    expect(rInverted.latestError).toContain('位置:');

    // 5. Float32 量化退化三角形
    const degFacets = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    degFacets.push({
      v1: [100, 0, 0],
      v2: [100 + 1e-7, 0, 0],
      v3: [100, 1, 0],
      normal: [0, 0, 1],
    });
    const rDeg = await runExport(async () => buildBinaryStlFromFacets(degFacets));
    expect(rDeg.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rDeg.latestError).toContain('pad-main::s0');
    expect(rDeg.latestError).toContain('DEGENERATE_TRIANGLE');
    expect(rDeg.latestError).toContain('數量: 1');
    expect(rDeg.latestError).toContain('位置: (100.000, 0.333, 0.000)');

    // 6a. 過期狀態 (isGeometryStale=true 與 isRecomputing=true) -> 連 Worker 都不應呼叫
    useCadStore.setState({ isGeometryStale: true });
    const rStale = await runExport(async () =>
      buildBinaryStlFromFacets(makeBoxFacets(0, 0, 0, 10, 10, 10, true))
    );
    expect(rStale.ok).toBe(false);
    expect(rStale.exportStlMock).not.toHaveBeenCalled();
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rStale.latestError).toContain('STALE_GEOMETRY');
    expect(rStale.latestError).toContain('pad-main::s0');

    useCadStore.setState({ isGeometryStale: false, isRecomputing: true });
    const rRecomputing = await runExport(async () =>
      buildBinaryStlFromFacets(makeBoxFacets(0, 0, 0, 10, 10, 10, true))
    );
    expect(rRecomputing.ok).toBe(false);
    expect(rRecomputing.exportStlMock).not.toHaveBeenCalled();
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rRecomputing.latestError).toContain('重算尚未完成');
    expect(rRecomputing.latestError).toContain('RECOMPUTE_VERSION_MISMATCH');

    // 6b. Worker 回傳過期版本錯誤 + await 期間 recomputeVersion 漂移
    useCadStore.setState({ isGeometryStale: false, isRecomputing: false, recomputeVersion: 5 });
    const rVersionMismatch = await runExport(async () => {
      throw new Error(
        '文件重算版本已過期或不相符（預期版本=5，Worker 當前版本=6），拒絕匯出過期幾何 STL [solidKey=pad-main::s0, kind=RECOMPUTE_VERSION_MISMATCH, count=1]'
      );
    });
    expect(rVersionMismatch.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rVersionMismatch.latestError).toContain('RECOMPUTE_VERSION_MISMATCH');
    expect(rVersionMismatch.latestError).toContain('pad-main::s0');

    const rPostAwaitDrift = await runExport(async () => {
      useCadStore.setState({ recomputeVersion: 6 });
      return buildBinaryStlFromFacets(makeBoxFacets(0, 0, 0, 10, 10, 10, true));
    });
    expect(rPostAwaitDrift.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rPostAwaitDrift.latestError).toContain('預期版本: 5');
    expect(rPostAwaitDrift.latestError).toContain('當前版本: 6');

    // 7. 網格修復失敗 (INCOMPLETE_FACE_COVERAGE) 與純開放曲面 (OPEN_SURFACE_NOT_SOLID)
    useCadStore.setState({ recomputeVersion: 6 });
    const rRepairFail = await runExport(async () => {
      throw new Error(
        '網格面覆蓋不完整：共有 2 個拓撲面缺少三角網格 (faces: 1, 4) [solidKey=pad-main::s0, kind=INCOMPLETE_FACE_COVERAGE, count=2, pos=(5.0000, 5.0000, 10.0000)]'
      );
    });
    expect(rRepairFail.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rRepairFail.latestError).toContain('INCOMPLETE_FACE_COVERAGE');
    expect(rRepairFail.latestError).toContain('數量: 2');
    expect(rRepairFail.latestError).toContain('(5.000, 5.000, 10.000)');

    const rOpenSurf = await runExport(async () => {
      throw new Error(
        '未找到可製造封閉實體（模型僅包含開曲面、草圖或無 TopAbs_SOLID 形體） [solidKey=surf-open-1, kind=OPEN_SURFACE_NOT_SOLID, count=1, pos=(2.0000, 3.0000, 0.0000)]'
      );
    });
    expect(rOpenSurf.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rOpenSurf.latestError).toContain('OPEN_SURFACE_NOT_SOLID');
    expect(rOpenSurf.latestError).toContain('surf-open-1');
    expect(rOpenSurf.latestError).toContain('(2.000, 3.000, 0.000)');

    // 8. 修正模型後重新匯出：通過驗證並觸發下載 1 次
    const validBuf = buildBinaryStlFromFacets(makeBoxFacets(0, 0, 0, 10, 10, 10, true));
    const rRecovered = await runExport(async () => validBuf);
    expect(rRecovered.ok).toBe(true);
    expect(rRecovered.latestError).toBeNull();
    expect(rRecovered.exportStlMock).toHaveBeenCalledWith(expect.anything(), 0.1, {
      expectedRecomputeVersion: 6,
      isGeometryStale: false,
    });
    expect(downloadClickSpy).toHaveBeenCalledTimes(1);
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(rRecovered.closeSpy).toHaveBeenCalledTimes(1);
    expect(rRecovered.latestStatus).toContain('已成功匯出 STL 檔案');
  });

  it('入口二 cadSelectionScopeSlice.exportSolidSTL：阻擋所有 S6A-3/S6A-4 缺陷與過期版本並保證下載次數 === 0，修復後成功下載', async () => {
    const runSolidExport = async (
      mockImpl: (
        bodyId: string,
        solidKey: string,
        deflection: number,
        options?: StlExportOptions
      ) => Promise<ArrayBuffer>
    ) => {
      const exportSolidStlMock = vi.fn(mockImpl);
      vi.spyOn(workerPool, 'getCADWorker').mockReturnValue({
        exportSolidSTL: exportSolidStlMock,
      } as unknown as ReturnType<typeof workerPool.getCADWorker>);

      const ok = await useCadStore
        .getState()
        .exportSolidSTL('body-main', 'pad-main::s0', 0.1, '主體外殼');
      const status = useUIStore.getState().statusMessage;
      return { ok, exportSolidStlMock, status };
    };

    // 1. 84-byte 空檔 / 0 三角形
    const rEmpty = await runSolidExport(async () => new ArrayBuffer(84));
    expect(rEmpty.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rEmpty.exportSolidStlMock).toHaveBeenCalledWith('body-main', 'pad-main::s0', 0.1, {
      expectedRecomputeVersion: 5,
      isGeometryStale: false,
    });
    expect(rEmpty.status).toContain('pad-main::s0');
    expect(rEmpty.status).toContain('主體外殼');
    expect(rEmpty.status).toContain('ZERO_TRIANGLES');

    // 2. 缺一片 / 開放邊 & 非流形邊
    const openFacets = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    openFacets.pop();
    const rOpen = await runSolidExport(async () => buildBinaryStlFromFacets(openFacets));
    expect(rOpen.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rOpen.status).toContain('pad-main::s0');
    expect(rOpen.status).toContain('OPEN_EDGE');
    expect(rOpen.status).toContain('數量: 3');

    const nonManifold = [
      ...makeBoxFacets(0, 0, 0, 10, 10, 10, true),
      ...makeBoxFacets(10, 10, 0, 20, 20, 10, true),
    ];
    const rNm = await runSolidExport(async () => buildBinaryStlFromFacets(nonManifold));
    expect(rNm.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rNm.status).toContain('NON_MANIFOLD_EDGE');
    expect(rNm.status).toContain('pad-main::s0');

    // 3. 反繞序 / 負帶號體積
    const rInv = await runSolidExport(async () =>
      buildBinaryStlFromFacets(makeBoxFacets(0, 0, 0, 10, 10, 10, false))
    );
    expect(rInv.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rInv.status).toContain('INVALID_SHELL_VOLUME');
    expect(rInv.status).toContain('pad-main::s0');

    // 4. Float32 量化退化三角形
    const degFacets = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    degFacets.push({
      v1: [100, 0, 0],
      v2: [100 + 1e-7, 0, 0],
      v3: [100, 1, 0],
      normal: [0, 0, 1],
    });
    const rDeg = await runSolidExport(async () => buildBinaryStlFromFacets(degFacets));
    expect(rDeg.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rDeg.status).toContain('DEGENERATE_TRIANGLE');
    expect(rDeg.status).toContain('(100.000, 0.333, 0.000)');

    // 5. 過期版本 (isGeometryStale / isRecomputing / Worker 版本不符 / await 後漂移)
    useCadStore.setState({ isGeometryStale: true });
    const rStale = await runSolidExport(async () =>
      buildBinaryStlFromFacets(makeBoxFacets(0, 0, 0, 10, 10, 10, true))
    );
    expect(rStale.ok).toBe(false);
    expect(rStale.exportSolidStlMock).not.toHaveBeenCalled();
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rStale.status).toContain('STALE_GEOMETRY');
    expect(rStale.status).toContain('pad-main::s0');

    useCadStore.setState({ isGeometryStale: false, isRecomputing: true });
    const rRecomp = await runSolidExport(async () =>
      buildBinaryStlFromFacets(makeBoxFacets(0, 0, 0, 10, 10, 10, true))
    );
    expect(rRecomp.ok).toBe(false);
    expect(rRecomp.exportSolidStlMock).not.toHaveBeenCalled();
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rRecomp.status).toContain('RECOMPUTE_VERSION_MISMATCH');

    useCadStore.setState({ isGeometryStale: false, isRecomputing: false, recomputeVersion: 5 });
    const rVerWorker = await runSolidExport(async () => {
      throw new Error(
        '文件重算版本已過期或不相符 [solidKey=pad-main::s0, kind=RECOMPUTE_VERSION_MISMATCH, count=1]'
      );
    });
    expect(rVerWorker.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rVerWorker.status).toContain('RECOMPUTE_VERSION_MISMATCH');

    const rDrift = await runSolidExport(async () => {
      useCadStore.setState({ recomputeVersion: 7 });
      return buildBinaryStlFromFacets(makeBoxFacets(0, 0, 0, 10, 10, 10, true));
    });
    expect(rDrift.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rDrift.status).toContain('預期版本: 5');
    expect(rDrift.status).toContain('當前版本: 7');

    // 6. 網格修復失敗 / 純開放曲面
    const rRepair = await runSolidExport(async () => {
      throw new Error(
        '相鄰拓撲面共邊一致性驗證失敗 [solidKey=pad-main::s0, kind=TOPOLOGY_NOT_CLOSED, count=1, pos=(1.5000, 2.5000, 3.5000)]'
      );
    });
    expect(rRepair.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rRepair.status).toContain('TOPOLOGY_NOT_CLOSED');
    expect(rRepair.status).toContain('(1.500, 2.500, 3.500)');

    const rOpenSurf = await runSolidExport(async () => {
      throw new Error(
        '模型僅包含純開放曲面，非封閉實體 [solidKey=pad-main::s0, kind=OPEN_SURFACE_NOT_SOLID, count=2, pos=(0.0000, 0.0000, 0.0000)]'
      );
    });
    expect(rOpenSurf.ok).toBe(false);
    expect(downloadClickSpy).toHaveBeenCalledTimes(0);
    expect(rOpenSurf.status).toContain('OPEN_SURFACE_NOT_SOLID');
    expect(rOpenSurf.status).toContain('數量: 2');

    // 7. 修正狀態與模型後重新匯出 -> 下載次數 === 1
    const rOk = await runSolidExport(async () =>
      buildBinaryStlFromFacets(makeBoxFacets(0, 0, 0, 10, 10, 10, true))
    );
    expect(rOk.ok).toBe(true);
    expect(downloadClickSpy).toHaveBeenCalledTimes(1);
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(rOk.exportSolidStlMock).toHaveBeenCalledWith('body-main', 'pad-main::s0', 0.1, {
      expectedRecomputeVersion: 7,
      isGeometryStale: false,
    });
    expect(rOk.status).toContain('已成功匯出單體 Binary STL');
  });

  it('ExportDialog SSR 渲染：於過期/重算中正確停用 STL 匯出按鈕並顯示繁中警示', () => {
    const origUseSync = React.useSyncExternalStore;
    vi.spyOn(React, 'useSyncExternalStore').mockImplementation((subscribe, getSnapshot) =>
      origUseSync(subscribe, getSnapshot, getSnapshot)
    );

    useCadStore.setState({ isGeometryStale: true, isRecomputing: false });
    const staleHtml = renderToStaticMarkup(<ExportDialog />);
    expect(staleHtml).toContain('幾何過期已停用');
    expect(staleHtml).toContain('目前不可匯出此格式');
    expect(staleHtml).toContain('data-testid="export-format-STL"');

    useCadStore.setState({ isGeometryStale: false, isRecomputing: true });
    const recompHtml = renderToStaticMarkup(<ExportDialog />);
    expect(recompHtml).toContain('重算中停用');
    expect(recompHtml).toContain('模型重算中，已暫停匯出 STEP / STL');
  });

  it('靜態架構守衛：ExportDialog 與 cadSelectionScopeSlice 嚴禁引入 WASM 核心與 any/@ts-ignore', () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const dialogSrc = fs.readFileSync(
      path.resolve(testDir, '../Dialogs/ExportDialog.tsx'),
      'utf8'
    );
    const sliceSrc = fs.readFileSync(
      path.resolve(testDir, '../../store/slices/cadSelectionScopeSlice.ts'),
      'utf8'
    );

    for (const src of [dialogSrc, sliceSrc]) {
      expect(src).not.toContain('opencascade.js');
      expect(src).not.toContain('@salusoft89/planegcs');
      expect(src).not.toMatch(/:\s*any\b/);
      expect(src).not.toMatch(/\bas\s+any\b/);
      expect(src).not.toContain('@ts-ignore');
      expect(src).not.toContain('@ts-expect-error');
      expect(src).not.toContain('@ts-nocheck');
    }
  });
});
