/**
 * 模型檔案匯出對話框 (ExportDialog)
 * File: FreeWebCad/src/ui/Dialogs/ExportDialog.tsx
 *
 * 支援匯出格式：
 * 1. STEP AP214 (.step) - 標準 B-Rep 實體交換格式
 * 2. STL (.stl) - 3D 列印二進位三角網格 (支援精度調整)
 * 3. 2D DXF (.dxf) - AutoCAD 草圖輪廓交換格式
 * 4. FreeWebCad (.wcad) - 原生高速暫存格式 (含網格快取)
 */

import React, { useState, useEffect } from 'react';
import { Download, X, Layers, Box, CheckCircle2, Sliders, AlertCircle, FileCode } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import {
  canExportFormatInCurrentState,
  triggerBrowserDownload,
} from '../../store/slices/cadStoreHelpers';
import {
  TNP_STATUS_LABELS,
  evaluateStlExportPreflightGuard,
  formatWorkerStlExportError,
  getUnresolvedTnpEntries,
  resolveSolidTargetIdentity,
  validateStlBufferForDownload,
  verifyPostAwaitStlExportState,
} from '../../store/slices/cadSelectionScopeSlice';
import { useSketchStore } from '../../store/useSketchStore';
import { workerPool } from '../../workers/workerPool';
import { WCADWriter } from '../../io/wcad/WCADWriter';
import { DxfWriter } from '../../io/dxf/DxfWriter';
import { SvgWriter } from '../../io/svg/SvgWriter';
import { SupportedFormat } from '../../types/io';
import { SketchEntity } from '../../types/sketch';
import { DocumentTree } from '../../types/document';
import type { SolidCatalogEntry } from '../../types/features';
import type { StlExportOptions, TnpFeatureDiagnostic } from '../../types/worker-rpc';

export function serializeDocumentToWcad(document: DocumentTree): Uint8Array {
  return WCADWriter.serialize(document, useCadStore.getState().meshPayloads);
}

export interface ExecuteExportDialogParams {
  selectedFormat: SupportedFormat;
  fileName: string;
  linearDeflection: number;
  document: DocumentTree | null;
  isGeometryStale: boolean;
  isRecomputing: boolean;
  recomputeVersion: number;
  tnpDiagnostics: Record<string, TnpFeatureDiagnostic[]> | undefined;
  solidCatalog: Record<string, SolidCatalogEntry[]>;
  sketchEntities: Record<string, SketchEntity>;
  getLatestCadState?: () => {
    document: DocumentTree | null;
    isGeometryStale: boolean;
    isRecomputing: boolean;
    recomputeVersion: number;
    tnpDiagnostics?: Record<string, TnpFeatureDiagnostic[]>;
  };
  setIsExporting: (exporting: boolean) => void;
  setErrorMsg: (msg: string | null) => void;
  setStatusMessage: (msg: string) => void;
  closeDialog: () => void;
}

export async function executeExportDialogAction(
  params: ExecuteExportDialogParams
): Promise<boolean> {
  const {
    selectedFormat,
    fileName,
    linearDeflection,
    document,
    isGeometryStale,
    isRecomputing,
    recomputeVersion,
    tnpDiagnostics,
    solidCatalog,
    sketchEntities,
    getLatestCadState,
    setIsExporting,
    setErrorMsg,
    setStatusMessage,
    closeDialog,
  } = params;

  if (!document) {
    const noDocMsg = '當前無有效開啟的文件模型';
    setErrorMsg(noDocMsg);
    setStatusMessage(noDocMsg);
    return false;
  }

  const targetIdentity = resolveSolidTargetIdentity({
    document,
    solidCatalog,
    bodyId: document.activeBodyId,
    solidKey: null,
  });

  if (selectedFormat === 'STL') {
    const stlGuard = evaluateStlExportPreflightGuard({
      document,
      isRecomputing,
      isGeometryStale,
      recomputeVersion,
      tnpDiagnostics,
      target: targetIdentity,
    });
    if (!stlGuard.allowed) {
      const reason = stlGuard.reason ?? '目前狀態禁止匯出 STL';
      setErrorMsg(reason);
      setStatusMessage(reason);
      return false;
    }
  } else {
    const baseGuard = canExportFormatInCurrentState(selectedFormat, {
      isGeometryStale,
      isRecomputing,
    });
    if (!baseGuard.allowed) {
      const reason = baseGuard.reason ?? '目前狀態禁止匯出此格式';
      setErrorMsg(reason);
      setStatusMessage(reason);
      return false;
    }
    const unresolvedTnp = getUnresolvedTnpEntries(tnpDiagnostics);
    if (selectedFormat === 'STEP' && unresolvedTnp.length > 0) {
      const unresolvedCount = unresolvedTnp.reduce((sum, [, diags]) => sum + diags.length, 0);
      const reason = `模型尚有 ${unresolvedCount} 處未解除的拓撲參照問題（AMBIGUOUS / MISSING / DELETED），已禁止匯出 STEP / STL；請先返回特徵樹重選修復後再匯出。您仍可匯出 .wcad / .dxf / .svg 保留工作進度。`;
      setErrorMsg(reason);
      setStatusMessage(reason);
      return false;
    }
  }

  setIsExporting(true);
  setErrorMsg(null);

  const safeBaseName = (fileName.trim() || 'Model').replace(/[\\/:*?"<>|]/g, '_');

  try {
    if (selectedFormat === 'STEP') {
      setStatusMessage('正在透過 CAD Worker 產生 STEP AP214 實體檔案...');
      const cadWorker = workerPool.getCADWorker();
      const stepBuffer = await cadWorker.exportSTEP(document);

      if (!stepBuffer || stepBuffer.byteLength === 0) {
        throw new Error('CAD 核心未產出有效的 STEP 資料 (請確認模型是否具有實體)');
      }

      const blob = new Blob([stepBuffer], { type: 'application/step' });
      triggerBrowserDownload(blob, `${safeBaseName}.step`);
      setStatusMessage(`已成功匯出 STEP 檔案: ${safeBaseName}.step`);
    } else if (selectedFormat === 'STL') {
      setStatusMessage('正在細分網格、核實重算版本並驗證二進位 STL...');
      const cadWorker = workerPool.getCADWorker();
      const versionSnapshot = recomputeVersion;
      const docSnapshot = document;
      const stlOptions: StlExportOptions = {
        expectedRecomputeVersion: versionSnapshot,
        isGeometryStale: false,
      };

      let stlBuffer: ArrayBuffer;
      try {
        stlBuffer = await cadWorker.exportSTL(docSnapshot, linearDeflection, stlOptions);
      } catch (workerErr) {
        const formatted = formatWorkerStlExportError({
          error: workerErr,
          document: docSnapshot,
          solidCatalog,
          bodyId: docSnapshot.activeBodyId,
          fallbackTarget: targetIdentity,
        });
        setErrorMsg(formatted);
        setStatusMessage(formatted);
        return false;
      }

      const latest = getLatestCadState ? getLatestCadState() : useCadStore.getState();
      const postAwaitCheck = verifyPostAwaitStlExportState({
        latestDocument: latest.document,
        expectedDocumentId: docSnapshot.id,
        latestIsRecomputing: latest.isRecomputing,
        latestIsGeometryStale: latest.isGeometryStale,
        latestRecomputeVersion: latest.recomputeVersion,
        expectedRecomputeVersion: versionSnapshot,
        latestTnpDiagnostics: latest.tnpDiagnostics,
        target: targetIdentity,
      });
      if (!postAwaitCheck.ok) {
        setErrorMsg(postAwaitCheck.errorMessage);
        setStatusMessage(postAwaitCheck.errorMessage);
        return false;
      }

      const bufferCheck = validateStlBufferForDownload(stlBuffer, targetIdentity);
      if (!bufferCheck.valid) {
        setErrorMsg(bufferCheck.errorMessage);
        setStatusMessage(bufferCheck.errorMessage);
        return false;
      }

      const blob = new Blob([stlBuffer], { type: 'model/stl' });
      triggerBrowserDownload(blob, `${safeBaseName}.stl`);
      setStatusMessage(
        `已成功匯出 STL 檔案: ${safeBaseName}.stl（三角形數: ${bufferCheck.validation.triangleCount}）`
      );
    } else if (selectedFormat === 'WCAD') {
      setStatusMessage('正在打包 FreeWebCad 原生格式 (.wcad)...');
      const wcadBytes = serializeDocumentToWcad(document);
      const blob = new Blob([wcadBytes.buffer as ArrayBuffer], {
        type: 'application/octet-stream',
      });
      triggerBrowserDownload(blob, `${safeBaseName}.wcad`);
      setStatusMessage(`已成功匯出 WCAD 專案: ${safeBaseName}.wcad`);
    } else if (selectedFormat === 'DXF') {
      setStatusMessage('正在匯出 2D DXF 草圖輪廓...');
      let entitiesToExport: Record<string, SketchEntity> = { ...sketchEntities };

      if (Object.keys(entitiesToExport).length === 0) {
        for (const body of document.bodies) {
          for (const feat of body.features) {
            if (feat.type === 'SKETCH' && 'entities' in feat) {
              entitiesToExport = { ...entitiesToExport, ...feat.entities };
            }
          }
        }
      }

      const dxfString = DxfWriter.exportSketch(entitiesToExport);
      const blob = new Blob([dxfString], { type: 'image/vnd.dxf' });
      triggerBrowserDownload(blob, `${safeBaseName}.dxf`);
      setStatusMessage(`已成功匯出 DXF 草圖: ${safeBaseName}.dxf`);
    } else if (selectedFormat === 'SVG') {
      setStatusMessage('正在匯出 2D SVG 向量草圖輪廓...');
      let entitiesToExport: Record<string, SketchEntity> = { ...sketchEntities };

      if (Object.keys(entitiesToExport).length === 0) {
        for (const body of document.bodies) {
          for (const feat of body.features) {
            if (feat.type === 'SKETCH' && 'entities' in feat) {
              entitiesToExport = { ...entitiesToExport, ...feat.entities };
            }
          }
        }
      }

      const svgString = SvgWriter.exportSketch(entitiesToExport);
      const blob = new Blob([svgString], { type: 'image/svg+xml' });
      triggerBrowserDownload(blob, `${safeBaseName}.svg`);
      setStatusMessage(`已成功匯出 SVG 向量圖: ${safeBaseName}.svg`);
    }

    closeDialog();
    return true;
  } catch (err) {
    console.error('匯出失敗:', err);
    const errText = err instanceof Error ? err.message : String(err);
    setErrorMsg(errText);
    setStatusMessage(`匯出失敗：${errText}`);
    return false;
  } finally {
    setIsExporting(false);
  }
}

export const ExportDialog: React.FC = () => {
  const { activeDialog, closeDialog, setStatusMessage } = useUIStore();
  const {
    document,
    featureErrors,
    pausedFeatureIds,
    featureRecoveryHints,
    tnpDiagnostics,
    solidCatalog,
    recomputeVersion,
    isGeometryStale,
    isRecomputing,
  } = useCadStore();
  const { entities: sketchEntities } = useSketchStore();

  const [selectedFormat, setSelectedFormat] = useState<SupportedFormat>('STEP');
  const [fileName, setFileName] = useState<string>(document?.name || 'Part1');
  const [linearDeflection, setLinearDeflection] = useState<number>(0.1);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (activeDialog === 'EXPORT') {
      setErrorMsg(null);
    }
  }, [activeDialog]);

  useEffect(() => {
    if (activeDialog !== 'EXPORT') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isExporting) {
        e.stopPropagation();
        closeDialog();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeDialog, isExporting, closeDialog]);

  if (activeDialog !== 'EXPORT') return null;

  const targetIdentity = resolveSolidTargetIdentity({
    document,
    solidCatalog,
    bodyId: document?.activeBodyId,
    solidKey: null,
  });

  const unresolvedTnpEntries = getUnresolvedTnpEntries(tnpDiagnostics);
  const hasUnresolvedTnp = unresolvedTnpEntries.length > 0;
  const unresolvedTnpCount = unresolvedTnpEntries.reduce(
    (sum, [, diags]) => sum + diags.length,
    0
  );

  const checkFormatExportAllowed = (
    format: SupportedFormat
  ): { allowed: boolean; reason: string | null; badge: string | null } => {
    if (format === 'STL') {
      return evaluateStlExportPreflightGuard({
        document,
        isRecomputing,
        isGeometryStale,
        recomputeVersion,
        tnpDiagnostics,
        target: targetIdentity,
      });
    }
    const baseGuard = canExportFormatInCurrentState(format, {
      isGeometryStale,
      isRecomputing,
    });
    if (!baseGuard.allowed) {
      return {
        allowed: false,
        reason: baseGuard.reason,
        badge: isRecomputing ? '重算中停用' : '幾何過期已停用',
      };
    }
    if (format === 'STEP' && hasUnresolvedTnp) {
      return {
        allowed: false,
        reason: `模型尚有 ${unresolvedTnpCount} 處未解除的拓撲參照問題（AMBIGUOUS / MISSING / DELETED），已禁止匯出 STEP / STL；請先返回特徵樹重選修復後再匯出。您仍可匯出 .wcad / .dxf / .svg 保留工作進度。`,
        badge: '拓撲參照異常已停用',
      };
    }
    return { allowed: true, reason: null, badge: null };
  };

  const exportGuard = checkFormatExportAllowed(selectedFormat);
  const failedEntries = Object.entries(featureErrors);
  const pausedCount = Object.keys(pausedFeatureIds).length;
  const resolveFeatureName = (featId: string): string => {
    if (!document) return featId;
    for (const body of document.bodies) {
      const found = body.features.find((f) => f.id === featId);
      if (found) return found.name;
    }
    return featId;
  };

  const handleExport = async () => {
    await executeExportDialogAction({
      selectedFormat,
      fileName,
      linearDeflection,
      document,
      isGeometryStale,
      isRecomputing,
      recomputeVersion,
      tnpDiagnostics,
      solidCatalog,
      sketchEntities,
      getLatestCadState: () => useCadStore.getState(),
      setIsExporting,
      setErrorMsg,
      setStatusMessage,
      closeDialog,
    });
  };

  const formats: { id: SupportedFormat; label: string; desc: string }[] = [
    {
      id: 'STEP',
      label: 'STEP AP214 (.step)',
      desc: '標準 3D CAD B-Rep 幾何實體交換格式，相容各大專業 CAD',
    },
    {
      id: 'STL',
      label: 'STL 三角網格 (.stl)',
      desc: '二進位三角網格格式，專供 3D 列印切片與 CAE 網格應用',
    },
    {
      id: 'WCAD',
      label: 'FreeWebCad 原生 (.wcad)',
      desc: '專案原生封裝格式，包含完整特徵樹與預細分網格快取',
    },
    {
      id: 'DXF',
      label: 'AutoCAD DXF (.dxf)',
      desc: '2D 草圖輪廓向量格式，適用於雷射切割與 2D 工程圖繪圖',
    },
    {
      id: 'SVG',
      label: 'SVG 2D 向量圖 (.svg)',
      desc: '標準 1:1 mm 向量圖案，適用於雷射切割、向量排版與網頁檢視',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 select-none"
      onClick={() => {
        if (!isExporting) closeDialog();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-dialog-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-slate-800 border border-slate-700 rounded-lg shadow-2xl flex flex-col overflow-hidden text-slate-100"
      >
        {/* 標題列 */}
        <div className="flex items-center justify-between px-4 py-2.5 bg-slate-900 border-b border-slate-700">
          <div className="flex items-center gap-2 text-sm font-semibold text-blue-400">
            <Download className="w-4 h-4 text-blue-400" />
            <span id="export-dialog-title">匯出模型 (Export CAD Model)</span>
          </div>
          <button
            type="button"
            disabled={isExporting}
            onClick={closeDialog}
            aria-label="關閉對話框"
            className="text-slate-400 hover:text-white rounded p-1 hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 內容區塊 */}
        <div className="p-5 flex flex-col gap-4">
          {/* 過期幾何、重算中或拓撲參照診斷警示 */}
          {(isGeometryStale || isRecomputing || hasUnresolvedTnp) && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3 bg-amber-950/60 border border-amber-600/70 rounded-lg text-amber-100 text-xs"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
              <div className="flex flex-col gap-1.5 min-w-0 flex-1">
                {(isRecomputing || isGeometryStale) && (
                  <>
                    <div className="font-semibold text-amber-300">
                      {isRecomputing
                        ? '模型重算中，已暫停匯出 STEP / STL'
                        : '模型包含未修正的失敗特徵（顯示為回滾後的過期幾何）'}
                    </div>
                    {!isRecomputing && failedEntries.length > 0 && (
                      <ul className="space-y-1 text-[11px] text-amber-100/90">
                        {failedEntries.slice(0, 3).map(([featId, msg]) => (
                          <li key={featId} className="break-words">
                            <span className="font-medium text-amber-200">
                              {resolveFeatureName(featId)}
                            </span>
                            ：{msg}
                            {featureRecoveryHints[featId] && (
                              <div className="text-amber-300/90">
                                建議：{featureRecoveryHints[featId]}
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {!isRecomputing && pausedCount > 0 && (
                      <div className="text-[11px] text-amber-200/90">
                        另有 {pausedCount} 個相依特徵已暫停重算。
                      </div>
                    )}
                  </>
                )}

                {!isRecomputing && hasUnresolvedTnp && (
                  <div className="flex flex-col gap-1">
                    <div className="font-semibold text-amber-300">
                      模型包含未解除的拓撲參照診斷（共 {unresolvedTnpCount} 處，影響 {unresolvedTnpEntries.length} 個特徵），已攔截匯出 STEP / STL
                    </div>
                    <ul className="space-y-1 text-[11px] text-amber-100/90">
                      {unresolvedTnpEntries.slice(0, 4).map(([featId, diags]) => {
                        const statusText = Array.from(
                          new Set(diags.map((d) => TNP_STATUS_LABELS[d.status]))
                        ).join('、');
                        return (
                          <li key={featId} className="break-words">
                            <span className="font-medium text-amber-200">
                              {resolveFeatureName(featId)}
                            </span>
                            （{statusText}）：{diags[0].message}
                          </li>
                        );
                      })}
                      {unresolvedTnpEntries.length > 4 && (
                        <li className="text-amber-200/90">
                          另有 {unresolvedTnpEntries.length - 4} 個特徵存在未解除參照。
                        </li>
                      )}
                    </ul>
                    <div className="text-[11px] text-amber-300/95">
                      請返回特徵樹重選修復對應特徵之幾何參照後，再執行製造級匯出。
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 text-[11px] text-amber-200/80">
                  <span>目前仍允許匯出 .wcad / .dxf / .svg 保留工作進度。</span>
                  {!isRecomputing && hasUnresolvedTnp && (
                    <button
                      type="button"
                      onClick={closeDialog}
                      className="text-amber-300 hover:text-amber-200 underline underline-offset-2 shrink-0"
                    >
                      返回特徵樹修復
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 檔名輸入 */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              匯出檔案名稱 (File Name)
            </label>
            <input
              type="text"
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              placeholder="輸入檔案名稱..."
              className="w-full bg-slate-900 border border-slate-700 rounded px-3 py-1.5 text-xs text-white focus:outline-hidden focus:border-blue-500"
            />
          </div>

          {/* 格式選擇器 */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              選擇匯出檔案格式 (Export Format)
            </label>
            <div className="grid grid-cols-1 gap-2">
              {formats.map((fmt) => {
                const fmtGuard = checkFormatExportAllowed(fmt.id);
                return (
                  <button
                    key={fmt.id}
                    type="button"
                    data-testid={`export-format-${fmt.id}`}
                    onClick={() => {
                      setSelectedFormat(fmt.id);
                      setErrorMsg(null);
                    }}
                    className={`flex items-start gap-3 p-2.5 rounded-lg border text-left transition-colors ${
                      selectedFormat === fmt.id
                        ? fmtGuard.allowed
                          ? 'border-blue-500 bg-blue-500/10 text-white'
                          : 'border-amber-500/80 bg-amber-950/30 text-amber-100'
                        : 'border-slate-700 bg-slate-850 hover:bg-slate-750 text-slate-300'
                    }`}
                  >
                    <div className="p-1 rounded bg-slate-800 border border-slate-700 shrink-0 mt-0.5">
                      {fmt.id === 'STEP' && <Box className="w-4 h-4 text-blue-400" />}
                      {fmt.id === 'STL' && <Layers className="w-4 h-4 text-amber-400" />}
                      {fmt.id === 'WCAD' && <Download className="w-4 h-4 text-purple-400" />}
                      {fmt.id === 'DXF' && <Sliders className="w-4 h-4 text-emerald-400" />}
                      {fmt.id === 'SVG' && <FileCode className="w-4 h-4 text-teal-400" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold">{fmt.label}</span>
                        {!fmtGuard.allowed && (
                          <span className="text-[10px] font-medium text-amber-300 shrink-0">
                            {fmtGuard.badge ?? '目前停用'}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{fmt.desc}</div>
                    </div>
                    {selectedFormat === fmt.id && fmtGuard.allowed && (
                      <CheckCircle2 className="w-4 h-4 text-blue-400 shrink-0 self-center" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* STL 專用細分精度設定 */}
          {selectedFormat === 'STL' && (
            <div className="p-3 bg-slate-900/80 rounded border border-slate-700/80 flex flex-col gap-2">
              <div className="flex justify-between items-center text-xs">
                <span className="text-slate-300 font-medium">弦高誤差 (Deflection)</span>
                <span className="text-blue-400 font-semibold">{linearDeflection} mm</span>
              </div>
              <input
                type="range"
                aria-label="弦高誤差"
                min="0.01"
                max="0.5"
                step="0.01"
                value={linearDeflection}
                onChange={(e) => setLinearDeflection(parseFloat(e.target.value))}
                className="w-full accent-blue-500 cursor-pointer"
              />
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>0.01 mm (超細緻)</span>
                <span>0.1 mm (標準)</span>
                <span>0.5 mm (快速)</span>
              </div>
            </div>
          )}

          {/* 錯誤回報訊息 */}
          {errorMsg && (
            <div
              role="alert"
              data-testid="export-dialog-error"
              className="flex items-start gap-2 p-2.5 bg-red-900/30 border border-red-700/60 rounded text-red-300 text-xs max-h-36 overflow-y-auto"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
              <span className="break-words whitespace-pre-wrap leading-relaxed">{errorMsg}</span>
            </div>
          )}
        </div>

        {/* 底部按鈕列 */}
        <div className="flex items-center justify-end gap-2 px-4 py-3 bg-slate-900 border-t border-slate-700">
          <button
            type="button"
            disabled={isExporting}
            onClick={closeDialog}
            className="px-4 py-1.5 rounded text-xs font-medium text-slate-300 hover:bg-slate-800 border border-slate-600 transition-colors"
          >
            取消 (Cancel)
          </button>
          <button
            type="button"
            data-testid="export-confirm-btn"
            disabled={isExporting || !exportGuard.allowed}
            onClick={handleExport}
            className={`flex items-center gap-1.5 px-4 py-1.5 rounded text-xs font-medium text-white transition-colors ${
              isExporting || !exportGuard.allowed
                ? 'bg-slate-700 text-slate-400 cursor-not-allowed'
                : 'bg-blue-600 hover:bg-blue-500 shadow-md shadow-blue-900/30'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
            <span>
              {isExporting
                ? '匯出運算中...'
                : !exportGuard.allowed
                  ? '目前不可匯出此格式'
                  : '確認匯出 (Export)'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
