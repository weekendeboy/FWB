import React, { useCallback, useEffect, useState } from 'react';
import type { HeadlessCameraView, WindowFwcHeadlessAPI } from '../../types/headlessBridge';

export const HEADLESS_DRAWER_TOGGLE_EVENT = 'fwc-toggle-headless-drawer';

export interface HeadlessDebugDrawerProps {
  defaultOpen?: boolean;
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 預設收合、低侵入之純 JSON 指令除錯抽屜（嚴守零程式碼／腳本編輯器紅線）
 * - 僅接受結構化 JSON 並委派至 window.fwcHeadless 隔離 Worker RPC
 * - 全按鈕與輸入輸出區配置穩定 data-testid，支援純 DOM 瀏覽器 Agent 閉環操作
 */
export const HeadlessDebugDrawer: React.FC<HeadlessDebugDrawerProps> = ({ defaultOpen }) => {
  const [isOpen, setIsOpen] = useState<boolean>(() => getInitialOpen(defaultOpen));
  const [jsonInput, setJsonInput] = useState<string>('');
  const [jsonOutput, setJsonOutput] = useState<string>('');
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [revision, setRevision] = useState<string>('-');
  const [kernelReady, setKernelReady] = useState<boolean>(false);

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
      setJsonOutput(formatJsonOutput(res));
    });
  }, [runAction]);

  const handleSchema = useCallback(() => {
    const bridge = getBridge();
    if (!bridge) {
      setJsonOutput(
        formatJsonOutput({
          ok: false,
          error: { code: 'BRIDGE_UNAVAILABLE', message: 'window.fwcHeadless is not mounted.' },
        })
      );
      return;
    }
    setJsonOutput(formatJsonOutput(bridge.getSchema()));
  }, []);

  const handleInspect = useCallback(() => {
    void runAction(async (bridge) => {
      const res = await bridge.inspect();
      if (res?.revision) {
        setRevision(res.revision);
      }
      setJsonOutput(formatJsonOutput(res));
    });
  }, [runAction]);

  const handleExecute = useCallback(
    (mode: 'PREVIEW' | 'COMMIT') => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonInput);
      } catch (err) {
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
      if (!isPlainRecord(parsed)) {
        setJsonOutput(
          formatJsonOutput({
            ok: false,
            error: {
              code: 'JSON_PARSE_ERROR',
              message: 'Command input must be a JSON object.',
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

    let commands: readonly unknown[];
    let options: { atomic?: boolean; autoChainRevision?: boolean } | undefined;

    if (Array.isArray(parsed)) {
      commands = parsed;
    } else if (isPlainRecord(parsed) && Array.isArray(parsed.commands)) {
      commands = parsed.commands;
      if (isPlainRecord(parsed.options)) {
        options = {
          ...(typeof parsed.options.atomic === 'boolean' ? { atomic: parsed.options.atomic } : {}),
          ...(typeof parsed.options.autoChainRevision === 'boolean'
            ? { autoChainRevision: parsed.options.autoChainRevision }
            : {}),
        };
      }
    } else {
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
      const res = await bridge.executeBatch(commands, options);
      if (res.finalRevision) {
        setRevision(res.finalRevision);
      }
      setJsonOutput(formatJsonOutput(res));
    });
  }, [jsonInput, runAction]);

  const handleRollback = useCallback(() => {
    const targetRevision = parseRollbackTarget(jsonInput);
    if (!targetRevision) {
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
      setJsonOutput(formatJsonOutput(res));
    });
  }, [jsonInput, runAction]);

  const handleSync = useCallback(() => {
    void runAction(async (bridge) => {
      const res = await bridge.syncToViewport();
      if (res.revision) {
        setRevision(res.revision);
      }
      setJsonOutput(formatJsonOutput(res));
    });
  }, [runAction]);

  const handleCameraView = useCallback(
    (view: HeadlessCameraView) => {
      void runAction(async (bridge) => {
        await bridge.setCameraView(view);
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
      className="fixed bottom-9 right-3 z-40 w-[420px] max-w-[calc(100vw-1.5rem)] max-h-[75vh] flex flex-col bg-slate-900/95 backdrop-blur-md border border-slate-700 rounded-lg shadow-2xl text-slate-100 text-xs select-text font-sans overflow-hidden"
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
        <textarea
          data-testid="headless-json-input"
          value={jsonInput}
          onChange={(e) => setJsonInput(e.target.value)}
          placeholder='Paste AI command JSON, batch array [...], or revision ID (e.g. rev-0)'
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

        {/* JSON output */}
        <pre
          data-testid="headless-json-output"
          className="w-full max-h-52 overflow-auto p-2 rounded bg-slate-950 border border-slate-800 text-slate-200 font-mono text-[11px] leading-snug whitespace-pre-wrap break-words"
        >
          {jsonOutput}
        </pre>
      </div>
    </aside>
  );
};
