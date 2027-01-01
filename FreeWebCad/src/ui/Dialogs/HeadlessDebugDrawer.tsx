import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HeadlessBatchResult, HeadlessTransactionResult } from '../../types/headless';
import type { HeadlessCameraView, WindowFwcHeadlessAPI } from '../../types/headlessBridge';
import { createBasePlatePadCoincidentExample } from '../../utils/headlessAssemblyExamples';
import {
  buildCapabilityManifest,
  getCapabilityManifestSummary,
  serializeCapabilityManifest,
} from '../../utils/headlessCapabilityManifest';

export const HEADLESS_DRAWER_TOGGLE_EVENT = 'fwc-toggle-headless-drawer';

export interface HeadlessDebugDrawerProps {
  defaultOpen?: boolean;
}

export interface HeadlessStepSummary {
  stepIndex: number;
  commandId: string;
  operationType?: string;
  mode: string;
  ok: boolean;
  newRevision: string;
  instanceId?: string;
  mateId?: string;
  dof?: number;
  entityCount?: number;
  instanceCount?: number;
  mateCount?: number;
  errorCode?: string;
  errorMessage?: string;
}

const CAMERA_VIEW_BUTTONS: ReadonlyArray<{ view: HeadlessCameraView; label: string }> = [
  { view: 'iso', label: 'ISO' },
  { view: 'front', label: 'Front' },
  { view: 'back', label: 'Back' },
  { view: 'top', label: 'Top' },
  { view: 'bottom', label: 'Bottom' },
  { view: 'left', label: 'Left' },
  { view: 'right', label: 'Right' },
];

/**
 * 依據 URL Query (?headless=1 或 ?headless=true) 決定是否自動展開除錯抽屜
 */
export function shouldAutoOpenHeadlessDrawer(search: string): boolean {
  if (!search || typeof search !== 'string') {
    return false;
  }
  const normalized = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(normalized);
  const raw = params.get('headless');
  if (raw === null) {
    return false;
  }
  const value = raw.trim().toLowerCase();
  return value === '1' || value === 'true';
}

/**
 * 解析 Rollback 目標版本：支援純字串（如 "rev-0"）或 JSON 物件（{"targetRevision":"rev-0"} / {"revision":"rev-0"}）
 */
export function parseRollbackTarget(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        if (typeof record.targetRevision === 'string' && record.targetRevision.trim().length > 0) {
          return record.targetRevision.trim();
        }
        if (typeof record.revision === 'string' && record.revision.trim().length > 0) {
          return record.revision.trim();
        }
      }
      return null;
    } catch {
      return null;
    }
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return typeof parsed === 'string' && parsed.trim().length > 0 ? parsed.trim() : null;
    } catch {
      return null;
    }
  }
  if (/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function summarizeTransaction(
  tx: HeadlessTransactionResult,
  stepIndex: number
): HeadlessStepSummary {
  const data = isPlainRecord(tx.data) ? tx.data : undefined;
  let dof: number | undefined;
  if (data) {
    if (typeof data.totalDof === 'number') {
      dof = data.totalDof;
    } else if (typeof data.dof === 'number') {
      dof = data.dof;
    } else if (isPlainRecord(data.dofReport) && typeof data.dofReport.totalDof === 'number') {
      dof = data.dofReport.totalDof;
    }
  }
  const entityCount =
    data && typeof data.count === 'number'
      ? data.count
      : data && Array.isArray(data.entities)
        ? data.entities.length
        : undefined;

  return {
    stepIndex,
    commandId: tx.commandId || `step-${stepIndex}`,
    ...(tx.operationType ? { operationType: tx.operationType } : {}),
    mode: tx.mode,
    ok: tx.ok,
    newRevision: tx.newRevision,
    ...(data && typeof data.instanceId === 'string' ? { instanceId: data.instanceId } : {}),
    ...(data && typeof data.mateId === 'string' ? { mateId: data.mateId } : {}),
    ...(dof !== undefined ? { dof } : {}),
    ...(entityCount !== undefined ? { entityCount } : {}),
    ...(data && typeof data.instanceCount === 'number' ? { instanceCount: data.instanceCount } : {}),
    ...(data && typeof data.mateCount === 'number' ? { mateCount: data.mateCount } : {}),
    ...(tx.error?.code ? { errorCode: tx.error.code } : {}),
    ...(tx.error?.message ? { errorMessage: tx.error.message } : {}),
  };
}

/**
 * 將單筆或批次交易回傳整理為每步摘要（顯示 instanceId、mateId、DOF 與錯誤碼）
 */
export function extractHeadlessStepSummaries(
  result: HeadlessBatchResult | HeadlessTransactionResult
): HeadlessStepSummary[] {
  if ('results' in result && Array.isArray(result.results)) {
    return result.results.map((tx, idx) => summarizeTransaction(tx, idx));
  }
  return [summarizeTransaction(result as HeadlessTransactionResult, 0)];
}

function getInitialOpen(defaultOpen?: boolean): boolean {
  if (defaultOpen !== undefined) {
    return defaultOpen;
  }
  if (typeof window !== 'undefined') {
    return shouldAutoOpenHeadlessDrawer(window.location.search);
  }
  return false;
}

function getBridge(): WindowFwcHeadlessAPI | null {
  if (typeof window === 'undefined' || !window.fwcHeadless) {
    return null;
  }
  return window.fwcHeadless;
}

function formatJsonOutput(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch (err) {
    return JSON.stringify(
      {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      },
      null,
      2
    );
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) {
    return false;
  }
  let copied = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    copied = false;
  }
  if (!copied && typeof document !== 'undefined') {
    try {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', 'true');
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      copied = document.execCommand('copy');
      document.body.removeChild(helper);
    } catch {
      copied = false;
    }
  }
  return copied;
}

function formatByteSize(bytes: number): string {
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
}

function parseBatchPayload(
  parsed: unknown
): {
  commands: readonly unknown[];
  options?: { atomic?: boolean; autoChainRevision?: boolean };
} | null {
  if (Array.isArray(parsed)) {
    return { commands: parsed };
  }
  if (isPlainRecord(parsed) && Array.isArray(parsed.commands)) {
    let options: { atomic?: boolean; autoChainRevision?: boolean } | undefined;
    if (isPlainRecord(parsed.options)) {
      options = {
        ...(typeof parsed.options.atomic === 'boolean' ? { atomic: parsed.options.atomic } : {}),
        ...(typeof parsed.options.autoChainRevision === 'boolean'
          ? { autoChainRevision: parsed.options.autoChainRevision }
          : {}),
      };
    }
    return { commands: parsed.commands, options };
  }
  return null;
}

/**
 * 預設收合、低侵入之純 JSON 指令除錯抽屜（嚴守零程式碼／腳本編輯器紅線）
 * - 僅接受結構化 JSON 並委派至 window.fwcHeadless 隔離 Worker RPC 與組合件 JSON 合約引擎
 * - 全按鈕與輸入輸出區配置穩定 data-testid，支援純 DOM 瀏覽器 Agent 閉環操作
 */
export const HeadlessDebugDrawer: React.FC<HeadlessDebugDrawerProps> = ({ defaultOpen }) => {
  const [isOpen, setIsOpen] = useState<boolean>(() => getInitialOpen(defaultOpen));
  const [jsonInput, setJsonInput] = useState<string>('');
  const [jsonOutput, setJsonOutput] = useState<string>('');
  const [stepSummaries, setStepSummaries] = useState<HeadlessStepSummary[]>([]);
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [revision, setRevision] = useState<string>('-');
  const [kernelReady, setKernelReady] = useState<boolean>(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [outputCopyStatus, setOutputCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const manifestCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outputCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manifestSummary = useMemo(() => getCapabilityManifestSummary(), []);
  const outputByteLength = useMemo(
    () => (jsonOutput ? new TextEncoder().encode(jsonOutput).length : 0),
    [jsonOutput]
  );

  useEffect(() => {
    return () => {
      if (manifestCopyTimerRef.current !== null) {
        clearTimeout(manifestCopyTimerRef.current);
      }
      if (outputCopyTimerRef.current !== null) {
        clearTimeout(outputCopyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (outputCopyTimerRef.current !== null) {
      clearTimeout(outputCopyTimerRef.current);
      outputCopyTimerRef.current = null;
    }
    setOutputCopyStatus('idle');
  }, [jsonOutput]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleToggle = (): void => {
      setIsOpen((prev) => !prev);
    };
    window.addEventListener(HEADLESS_DRAWER_TOGGLE_EVENT, handleToggle);
    return () => {
      window.removeEventListener(HEADLESS_DRAWER_TOGGLE_EVENT, handleToggle);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const bridge = getBridge();
    if (bridge) {
      setKernelReady(bridge.isReady());
    }
  }, [isOpen]);

  const runAction = useCallback(async (action: (bridge: WindowFwcHeadlessAPI) => Promise<void>) => {
    const bridge = getBridge();
    if (!bridge) {
      setStepSummaries([]);
      setJsonOutput(
        formatJsonOutput({
          ok: false,
          error: { code: 'BRIDGE_UNAVAILABLE', message: 'window.fwcHeadless is not mounted.' },
        })
      );
      return;
    }
    setIsBusy(true);
    try {
      await action(bridge);
      setKernelReady(bridge.isReady());
    } catch (err) {
      setStepSummaries([]);
      setJsonOutput(
        formatJsonOutput({
          ok: false,
          error: {
            code: 'ACTION_FAILED',
            message: err instanceof Error ? err.message : String(err),
          },
        })
      );
    } finally {
      setIsBusy(false);
    }
  }, []);

  const handleInit = useCallback(() => {
    void runAction(async (bridge) => {
      const res = await bridge.init();
      setRevision(res.revision);
      setStepSummaries([]);
      setJsonOutput(formatJsonOutput(res));
    });
  }, [runAction]);

  const handleSchema = useCallback(() => {
    const bridge = getBridge();
    const manifest = bridge ? bridge.manifest() : buildCapabilityManifest();
    setStepSummaries([]);
    setJsonOutput(formatJsonOutput(manifest));
  }, []);

  const handleCopyManifest = useCallback(async () => {
    const bridge = getBridge();
    const text = bridge ? JSON.stringify(bridge.manifest(), null, 2) : serializeCapabilityManifest(true);
    const copied = await copyTextToClipboard(text);
    setCopyStatus(copied ? 'copied' : 'failed');
    setStepSummaries([]);
    setJsonOutput(text);
    if (manifestCopyTimerRef.current !== null) {
      clearTimeout(manifestCopyTimerRef.current);
    }
    manifestCopyTimerRef.current = setTimeout(() => {
      manifestCopyTimerRef.current = null;
      setCopyStatus('idle');
    }, 2000);
  }, []);

  const handleCopyOutput = useCallback(async () => {
    if (!jsonOutput) {
      return;
    }
    const copied = await copyTextToClipboard(jsonOutput);
    setOutputCopyStatus(copied ? 'copied' : 'failed');
    if (outputCopyTimerRef.current !== null) {
      clearTimeout(outputCopyTimerRef.current);
    }
    outputCopyTimerRef.current = setTimeout(() => {
      outputCopyTimerRef.current = null;
      setOutputCopyStatus('idle');
    }, 2000);
  }, [jsonOutput]);

  const handleAsmSchema = useCallback(() => {
    const bridge = getBridge();
    const manifest = bridge ? bridge.manifest() : buildCapabilityManifest();
    setStepSummaries([]);
    setJsonOutput(
      formatJsonOutput({
        schemaVersion: manifest.schemaVersion,
        coordinates: manifest.coordinates,
        operations: manifest.operations.assembly,
        windowApi: manifest.windowApi.assembly,
        example: manifest.examples.assemblyBatch,
      })
    );
  }, []);

  const handleLoadAsmExample = useCallback(() => {
    const bridge = getBridge();
    const startRev = bridge?.asm.getRevision() ?? 'rev-0';
    const example = createBasePlatePadCoincidentExample(startRev);
    setJsonInput(JSON.stringify(example, null, 2));
  }, []);

  const handleLoadPartLoftExample = useCallback(() => {
    const bridge = getBridge();
    const manifest = bridge ? bridge.manifest() : buildCapabilityManifest();
    const example = { ...manifest.examples.partLoft, baseRevision: revision };
    setJsonInput(JSON.stringify(example, null, 2));
  }, [revision]);

  const handleLoadPartSweepExample = useCallback(() => {
    const bridge = getBridge();
    const manifest = bridge ? bridge.manifest() : buildCapabilityManifest();
    const example = { ...manifest.examples.partSweep, baseRevision: revision };
    setJsonInput(JSON.stringify(example, null, 2));
  }, [revision]);

  const handleLoadPartPatternExample = useCallback(() => {
    const bridge = getBridge();
    const manifest = bridge ? bridge.manifest() : buildCapabilityManifest();
    const batch = manifest.examples.partPatternBatch;
    const commands = batch.commands.map((cmd, idx) =>
      idx === 0 ? { ...cmd, baseRevision: revision } : cmd
    );
    setJsonInput(JSON.stringify({ ...batch, commands }, null, 2));
  }, [revision]);

  const handleInspect = useCallback(() => {
    void runAction(async (bridge) => {
      const res = await bridge.inspect();
      if (res?.revision) {
        setRevision(res.revision);
      }
      setStepSummaries([]);
      setJsonOutput(formatJsonOutput(res));
    });
  }, [runAction]);

  const handleExecute = useCallback(
    (mode: 'PREVIEW' | 'COMMIT') => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonInput);
      } catch (err) {
        setStepSummaries([]);
        setJsonOutput(
          formatJsonOutput({
            ok: false,
            error: {
              code: 'JSON_PARSE_ERROR',
              message: err instanceof Error ? err.message : 'Invalid JSON input.',
            },
          })
        );
        return;
      }

      const batchPayload = parseBatchPayload(parsed);
      if (batchPayload) {
        const modeOverridden = batchPayload.commands.map((cmd) =>
          isPlainRecord(cmd) ? { ...cmd, mode } : cmd
        );
        void runAction(async (bridge) => {
          const res = await bridge.executeBatch(modeOverridden, batchPayload.options);
          if (res.finalRevision) {
            setRevision(res.finalRevision);
          }
          setStepSummaries(extractHeadlessStepSummaries(res));
          if (mode === 'COMMIT' && res.ok) {
            let autoSync: Record<string, unknown>;
            try {
              const syncRes = await bridge.syncToViewport();
              autoSync = syncRes as unknown as Record<string, unknown>;
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('fwc-zoom-fit'));
              }
            } catch (syncErr) {
              autoSync = {
                ok: false,
                error: syncErr instanceof Error ? syncErr.message : String(syncErr),
              };
            }
            setJsonOutput(formatJsonOutput({ ...res, autoSync }));
            return;
          }
          setJsonOutput(formatJsonOutput(res));
        });
        return;
      }

      if (!isPlainRecord(parsed)) {
        setStepSummaries([]);
        setJsonOutput(
          formatJsonOutput({
            ok: false,
            error: {
              code: 'JSON_PARSE_ERROR',
              message: 'Command input must be a JSON object or batch array.',
            },
          })
        );
        return;
      }
      void runAction(async (bridge) => {
        const res = await bridge.execute({ ...parsed, mode });
        if (res.newRevision) {
          setRevision(res.newRevision);
        }
        setStepSummaries(extractHeadlessStepSummaries(res));
        if (mode === 'COMMIT' && res.ok) {
          let autoSync: Record<string, unknown>;
          try {
            const syncRes = await bridge.syncToViewport();
            autoSync = syncRes as unknown as Record<string, unknown>;
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('fwc-zoom-fit'));
            }
          } catch (syncErr) {
            autoSync = {
              ok: false,
              error: syncErr instanceof Error ? syncErr.message : String(syncErr),
            };
          }
          setJsonOutput(formatJsonOutput({ ...res, autoSync }));
          return;
        }
        setJsonOutput(formatJsonOutput(res));
      });
    },
    [jsonInput, runAction]
  );

  const handleBatch = useCallback(() => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonInput);
    } catch (err) {
      setStepSummaries([]);
      setJsonOutput(
        formatJsonOutput({
          ok: false,
          error: {
            code: 'JSON_PARSE_ERROR',
            message: err instanceof Error ? err.message : 'Invalid JSON input.',
          },
        })
      );
      return;
    }

    const batchPayload = parseBatchPayload(parsed);
    if (!batchPayload) {
      setStepSummaries([]);
      setJsonOutput(
        formatJsonOutput({
          ok: false,
          error: {
            code: 'JSON_PARSE_ERROR',
            message: 'Batch input must be a JSON array or {"commands":[...],"options":{...}}.',
          },
        })
      );
      return;
    }

    void runAction(async (bridge) => {
      const res = await bridge.executeBatch(batchPayload.commands, batchPayload.options);
      if (res.finalRevision) {
        setRevision(res.finalRevision);
      }
      setStepSummaries(extractHeadlessStepSummaries(res));
      const didCommit =
        res.ok &&
        Array.isArray(res.results) &&
        res.results.some((item) => item && item.mode === 'COMMIT' && item.ok);
      if (didCommit) {
        let autoSync: Record<string, unknown>;
        try {
          const syncRes = await bridge.syncToViewport();
          autoSync = syncRes as unknown as Record<string, unknown>;
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('fwc-zoom-fit'));
          }
        } catch (syncErr) {
          autoSync = {
            ok: false,
            error: syncErr instanceof Error ? syncErr.message : String(syncErr),
          };
        }
        setJsonOutput(formatJsonOutput({ ...res, autoSync }));
        return;
      }
      setJsonOutput(formatJsonOutput(res));
    });
  }, [jsonInput, runAction]);

  const handleRollback = useCallback(() => {
    const targetRevision = parseRollbackTarget(jsonInput);
    if (!targetRevision) {
      setStepSummaries([]);
      setJsonOutput(
        formatJsonOutput({
          ok: false,
          error: {
            code: 'INVALID_ROLLBACK_TARGET',
            message: 'Enter a revision ID (e.g. rev-0) or JSON {"targetRevision":"rev-0"}.',
          },
        })
      );
      return;
    }
    void runAction(async (bridge) => {
      const res = await bridge.rollback(targetRevision);
      if (res.revision) {
        setRevision(res.revision);
      }
      setStepSummaries([]);
      setJsonOutput(formatJsonOutput(res));
    });
  }, [jsonInput, runAction]);

  const handleSync = useCallback(() => {
    void runAction(async (bridge) => {
      const res = await bridge.syncToViewport();
      if (res.revision) {
        setRevision(res.revision);
      }
      setStepSummaries([]);
      setJsonOutput(formatJsonOutput(res));
    });
  }, [runAction]);

  const handleCameraView = useCallback(
    (view: HeadlessCameraView) => {
      void runAction(async (bridge) => {
        await bridge.setCameraView(view);
        setStepSummaries([]);
        setJsonOutput(formatJsonOutput({ ok: true, cameraView: view }));
      });
    },
    [runAction]
  );

  if (!isOpen) {
    return null;
  }

  return (
    <aside
      data-testid="headless-debug-drawer"
      aria-label="AI Headless JSON Debug Drawer"
      className="fixed bottom-9 right-3 z-40 w-[440px] max-w-[calc(100vw-1.5rem)] max-h-[80vh] flex flex-col bg-slate-900/95 backdrop-blur-md border border-slate-700 rounded-lg shadow-2xl text-slate-100 text-xs select-text font-sans overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-700/80 bg-slate-800/80 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-semibold text-slate-100 truncate">Headless JSON</span>
          <span
            data-testid="headless-status-revision"
            className={`px-1.5 py-0.5 rounded font-mono text-[10px] border ${
              kernelReady
                ? 'bg-emerald-950/80 text-emerald-300 border-emerald-500/40'
                : 'bg-slate-800 text-slate-300 border-slate-600'
            }`}
          >
            {kernelReady ? 'Ready' : 'Idle'} | {revision}
          </span>
        </div>
        <button
          type="button"
          data-testid="headless-drawer-close"
          onClick={() => setIsOpen(false)}
          className="px-1.5 py-0.5 text-slate-400 hover:text-white hover:bg-slate-700 rounded transition-colors cursor-pointer"
          title="關閉面板"
        >
          ×
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5 min-h-0">
        {/* Compact Capability Manifest summary + one-click copy */}
        <div
          data-testid="headless-manifest-summary"
          className="p-2 rounded bg-slate-950/90 border border-slate-700/80 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-slate-100 truncate">
                Manifest v{manifestSummary.manifestVersion} ·{' '}
                <span className="font-mono font-normal text-slate-300">
                  {(manifestSummary.byteLength / 1024).toFixed(1)} KB
                </span>
              </div>
              <div className="text-[10px] font-mono text-slate-400 truncate">
                {manifestSummary.coordinateSummary}
              </div>
            </div>
            <button
              type="button"
              data-testid="headless-btn-copy-manifest"
              onClick={() => {
                void handleCopyManifest();
              }}
              className="shrink-0 px-2.5 py-1 rounded bg-sky-700/80 hover:bg-sky-600/80 border border-sky-500/60 text-sky-50 text-[11px] font-medium cursor-pointer"
            >
              {copyStatus === 'copied'
                ? '已複製'
                : copyStatus === 'failed'
                  ? '複製失敗'
                  : '複製 Manifest'}
            </button>
          </div>
          <div className="text-[10px] font-mono text-amber-300/90 leading-snug">
            {manifestSummary.primitiveOriginSummary}
          </div>
          <div className="text-[10px] font-mono text-slate-300 leading-snug break-words">
            <span className="text-slate-400">Part({manifestSummary.partOpCount}):</span>{' '}
            {manifestSummary.partOpTypes.join(', ')}
          </div>
          <div className="text-[10px] font-mono text-slate-300 leading-snug break-words">
            <span className="text-slate-400">ASM({manifestSummary.assemblyOpCount}):</span>{' '}
            {manifestSummary.assemblyOpTypes.join(', ')}
          </div>
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
            <span>Errors: {manifestSummary.errorCodeCount} · window.fwcHeadless.manifest()</span>
            {copyStatus !== 'idle' && (
              <span
                data-testid="headless-manifest-copy-status"
                className={copyStatus === 'copied' ? 'text-emerald-300' : 'text-rose-300'}
              >
                {copyStatus === 'copied' ? 'Copied JSON' : 'Copy failed (shown below)'}
              </span>
            )}
          </div>
        </div>

        <textarea
          data-testid="headless-json-input"
          value={jsonInput}
          onChange={(e) => setJsonInput(e.target.value)}
          placeholder='Paste AI command JSON (Part or ASM_*), batch {"commands":[...]}, or revision ID (e.g. rev-0)'
          spellCheck={false}
          className="w-full h-32 p-2 rounded bg-slate-950 border border-slate-700 text-slate-100 font-mono text-[11px] leading-snug resize-y focus:outline-none focus:border-blue-500"
        />

        {/* Primary actions */}
        <div className="grid grid-cols-4 gap-1.5">
          <button
            type="button"
            data-testid="headless-btn-init"
            disabled={isBusy}
            onClick={handleInit}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-600 text-slate-100 font-medium cursor-pointer"
          >
            Init
          </button>
          <button
            type="button"
            data-testid="headless-btn-schema"
            disabled={isBusy}
            onClick={handleSchema}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-600 text-slate-100 font-medium cursor-pointer"
          >
            Schema
          </button>
          <button
            type="button"
            data-testid="headless-btn-inspect"
            disabled={isBusy}
            onClick={handleInspect}
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-600 text-slate-100 font-medium cursor-pointer"
          >
            Inspect
          </button>
          <button
            type="button"
            data-testid="headless-btn-sync"
            disabled={isBusy}
            onClick={handleSync}
            className="px-2 py-1 rounded bg-emerald-700/80 hover:bg-emerald-600/80 disabled:opacity-50 border border-emerald-500/60 text-white font-medium cursor-pointer"
          >
            Sync
          </button>
          <button
            type="button"
            data-testid="headless-btn-preview"
            disabled={isBusy}
            onClick={() => handleExecute('PREVIEW')}
            className="px-2 py-1 rounded bg-amber-700/70 hover:bg-amber-600/80 disabled:opacity-50 border border-amber-500/50 text-amber-50 font-medium cursor-pointer"
          >
            Preview
          </button>
          <button
            type="button"
            data-testid="headless-btn-commit"
            disabled={isBusy}
            onClick={() => handleExecute('COMMIT')}
            className="px-2 py-1 rounded bg-blue-700/80 hover:bg-blue-600/80 disabled:opacity-50 border border-blue-500/60 text-white font-medium cursor-pointer"
          >
            Commit
          </button>
          <button
            type="button"
            data-testid="headless-btn-batch"
            disabled={isBusy}
            onClick={handleBatch}
            className="px-2 py-1 rounded bg-indigo-700/80 hover:bg-indigo-600/80 disabled:opacity-50 border border-indigo-500/60 text-white font-medium cursor-pointer"
          >
            Batch
          </button>
          <button
            type="button"
            data-testid="headless-btn-rollback"
            disabled={isBusy}
            onClick={handleRollback}
            className="px-2 py-1 rounded bg-rose-800/70 hover:bg-rose-700/80 disabled:opacity-50 border border-rose-500/50 text-rose-50 font-medium cursor-pointer"
          >
            Rollback
          </button>
        </div>

        {/* Part & Assembly helpers */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-800">
          <button
            type="button"
            data-testid="headless-btn-loft-example"
            disabled={isBusy}
            onClick={handleLoadPartLoftExample}
            className="px-2 py-0.5 rounded bg-violet-900/70 hover:bg-violet-800/80 disabled:opacity-50 border border-violet-600/60 text-violet-100 text-[11px] font-medium cursor-pointer"
            title="載入扭轉渦輪葉片 LOFT 放樣範例 JSON"
          >
            放樣葉片範例
          </button>
          <button
            type="button"
            data-testid="headless-btn-sweep-example"
            disabled={isBusy}
            onClick={handleLoadPartSweepExample}
            className="px-2 py-0.5 rounded bg-teal-900/70 hover:bg-teal-800/80 disabled:opacity-50 border border-teal-600/60 text-teal-100 text-[11px] font-medium cursor-pointer"
            title="載入沿路徑掃掠 SWEEP 範例 JSON"
          >
            掃掠範例
          </button>
          <button
            type="button"
            data-testid="headless-btn-pattern-example"
            disabled={isBusy}
            onClick={handleLoadPartPatternExample}
            className="px-2 py-0.5 rounded bg-emerald-900/70 hover:bg-emerald-800/80 disabled:opacity-50 border border-emerald-600/60 text-emerald-100 text-[11px] font-medium cursor-pointer"
            title="載入環狀陣列 PATTERN 批次範例 JSON"
          >
            陣列範例
          </button>
          <button
            type="button"
            data-testid="headless-btn-asm-example"
            disabled={isBusy}
            onClick={handleLoadAsmExample}
            className="px-2 py-0.5 rounded bg-cyan-900/70 hover:bg-cyan-800/80 disabled:opacity-50 border border-cyan-600/60 text-cyan-100 text-[11px] font-medium cursor-pointer"
            title="載入底板+墊塊重合結合完整範例 JSON"
          >
            載入組合範例（底板+墊塊）
          </button>
          <button
            type="button"
            data-testid="headless-btn-asm-schema"
            disabled={isBusy}
            onClick={handleAsmSchema}
            className="px-2 py-0.5 rounded bg-slate-800/80 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-slate-200 text-[11px] font-mono cursor-pointer"
          >
            Asm Schema
          </button>
        </div>

        {/* Camera views */}
        <div className="flex flex-wrap gap-1 pt-1 border-t border-slate-800">
          {CAMERA_VIEW_BUTTONS.map((item) => (
            <button
              key={item.view}
              type="button"
              data-testid={`headless-view-${item.view}`}
              disabled={isBusy}
              onClick={() => handleCameraView(item.view)}
              className="px-2 py-0.5 rounded bg-slate-800/80 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-slate-200 text-[11px] font-mono cursor-pointer"
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* Per-step execution summary */}
        {stepSummaries.length > 0 && (
          <div
            data-testid="headless-step-results"
            className="space-y-1 p-2 rounded bg-slate-950/90 border border-slate-800 max-h-40 overflow-y-auto"
          >
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Steps ({stepSummaries.length})
            </div>
            {stepSummaries.map((step) => (
              <div
                key={`${step.stepIndex}-${step.commandId}`}
                data-testid={`headless-step-item-${step.stepIndex}`}
                className="flex flex-col gap-0.5 px-2 py-1 rounded bg-slate-900/90 border border-slate-800 font-mono text-[10px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-200 truncate">
                    #{step.stepIndex} {step.commandId}
                    {step.operationType ? ` · ${step.operationType}` : ''}
                  </span>
                  <span
                    className={`shrink-0 px-1 py-0.2 rounded border text-[9px] ${
                      !step.ok
                        ? 'bg-rose-950/80 text-rose-300 border-rose-500/40'
                        : step.mode === 'PREVIEW'
                          ? 'bg-amber-950/80 text-amber-300 border-amber-500/40'
                          : 'bg-emerald-950/80 text-emerald-300 border-emerald-500/40'
                    }`}
                  >
                    {!step.ok ? step.errorCode ?? 'ERROR' : step.mode === 'PREVIEW' ? 'PREVIEW' : 'OK'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-slate-400">
                  {step.instanceId && <span>instanceId: {step.instanceId}</span>}
                  {step.mateId && <span>mateId: {step.mateId}</span>}
                  {step.dof !== undefined && <span className="text-cyan-300">DOF: {step.dof}</span>}
                  {step.entityCount !== undefined && <span>entities: {step.entityCount}</span>}
                  {step.instanceCount !== undefined && (
                    <span>
                      instances: {step.instanceCount}, mates: {step.mateCount ?? 0}
                    </span>
                  )}
                  {step.errorMessage && (
                    <span className="text-rose-300 break-all">{step.errorMessage}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* JSON output / Inspect report */}
        <div
          data-testid="headless-output-section"
          className="rounded bg-slate-950 border border-slate-800 overflow-hidden"
        >
          <div className="flex items-center justify-between gap-2 px-2 py-1.5 border-b border-slate-800/80 bg-slate-900/70">
            <div className="min-w-0 flex items-center gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 truncate">
                執行結果 / Inspect JSON
              </span>
              {outputByteLength > 0 && (
                <span className="font-mono text-[10px] text-slate-500 shrink-0">
                  {formatByteSize(outputByteLength)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {outputCopyStatus !== 'idle' && (
                <span
                  data-testid="headless-output-copy-status"
                  className={`text-[10px] font-mono ${
                    outputCopyStatus === 'copied' ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {outputCopyStatus === 'copied' ? 'Copied JSON' : 'Copy failed'}
                </span>
              )}
              <button
                type="button"
                data-testid="headless-btn-copy-output"
                disabled={!jsonOutput}
                onClick={() => {
                  void handleCopyOutput();
                }}
                className="shrink-0 px-2.5 py-1 rounded bg-sky-700/80 hover:bg-sky-600/80 disabled:opacity-40 disabled:cursor-not-allowed border border-sky-500/60 text-sky-50 text-[11px] font-medium cursor-pointer"
              >
                {outputCopyStatus === 'copied'
                  ? '已複製'
                  : outputCopyStatus === 'failed'
                    ? '複製失敗'
                    : '複製報告 JSON'}
              </button>
            </div>
          </div>
          <pre
            data-testid="headless-json-output"
            className="w-full max-h-52 overflow-auto p-2 text-slate-200 font-mono text-[11px] leading-snug whitespace-pre-wrap break-words"
          >
            {jsonOutput}
          </pre>
        </div>
      </div>
    </aside>
  );
};

