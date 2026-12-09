import React, { useState, useMemo } from 'react';
import { Sparkles, CheckCircle2, CheckSquare } from 'lucide-react';
import { useSketchStore } from '../../../store/useSketchStore';
import { useUIStore } from '../../../store/useUIStore';
import { computeSketchDiagnostics } from '../../../utils/sketchDiagnostics';
import { findMissingCoincidences } from '../../../utils/sketchAutoHeal';
import { formatEntityShortId } from './RelationDefinitions';

export const TopologyCleanupSection: React.FC = () => {
  const entities = useSketchStore((state) => state.entities);
  const constraints = useSketchStore((state) => state.constraints);
  const autoHealSketch = useSketchStore((state) => state.autoHealSketch);
  const repairMissingCoincidences = useSketchStore((state) => state.repairMissingCoincidences);
  const cleanupDegenerateAndDuplicates = useSketchStore((state) => state.cleanupDegenerateAndDuplicates);
  const selectEntities = useSketchStore((state) => state.selectEntities);
  const clearSketchSelection = useSketchStore((state) => state.clearSketchSelection);
  const setStatusMessage = useUIStore((state) => state.setStatusMessage);

  const [isConfirmingCleanup, setIsConfirmingCleanup] = useState(false);

  const diagnosticReport = useMemo(() => {
    return computeSketchDiagnostics(entities);
  }, [entities]);

  const missingCoincidences = useMemo(() => {
    return findMissingCoincidences(entities, constraints, 0.05);
  }, [entities, constraints]);

  const cleanupCandidates = useMemo(() => {
    const list: Array<{ id: string; type: string; reason: string }> = [];
    const degen = diagnosticReport.degenerateEntities ?? [];
    for (const id of degen) {
      const ent = entities[id];
      if (ent) list.push({ id, type: ent.type, reason: '極小/零長度退化圖元' });
    }
    for (const pair of diagnosticReport.overlappingSegments) {
      if (pair.length >= 2) {
        const dupId = pair[1];
        const ent = entities[dupId];
        if (ent && !list.some((item) => item.id === dupId)) {
          list.push({ id: dupId, type: ent.type, reason: '全等重疊重複線段' });
        }
      }
    }
    return list;
  }, [diagnosticReport, entities]);

  const handleStartCleanupPreview = () => {
    if (cleanupCandidates.length === 0) return;
    selectEntities(cleanupCandidates.map((c) => c.id));
    setIsConfirmingCleanup(true);
  };

  const handleCancelCleanup = () => {
    clearSketchSelection();
    setIsConfirmingCleanup(false);
  };

  const handleConfirmCleanup = async () => {
    const count = cleanupCandidates.length;
    const ok = await cleanupDegenerateAndDuplicates(cleanupCandidates.map((c) => c.id));
    setIsConfirmingCleanup(false);
    clearSketchSelection();
    if (ok) {
      setStatusMessage(`已成功清理 ${count} 個退化或重複圖元`);
    }
  };

  if (
    Object.keys(entities).length === 0 &&
    (diagnosticReport.degenerateEntities?.length ?? 0) === 0 &&
    (diagnosticReport.nonManifoldVertices?.length ?? 0) === 0 &&
    (diagnosticReport.tJunctions?.length ?? 0) === 0 &&
    (diagnosticReport.danglingWhiskers?.length ?? 0) === 0 &&
    diagnosticReport.overlappingSegments.length === 0 &&
    diagnosticReport.selfIntersections.length === 0 &&
    diagnosticReport.openVertices.length === 0
  ) {
    return null;
  }

  return (
    <div className="border-t border-slate-750 pt-3 space-y-2">
      <div className="flex items-center justify-between gap-1.5">
        <div className="text-[11px] font-semibold text-amber-400">
          草圖拓撲與成面預檢診斷
        </div>
        {diagnosticReport.canMakeWireFace ? (
          <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-emerald-950/80 border border-emerald-500/60 text-emerald-300">
            ✓ 可安全生成 3D 特徵
          </span>
        ) : (
          <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-amber-950/80 border border-amber-500/60 text-amber-300">
            ⚠ 存在拓撲瑕疵，無法直接成面
          </span>
        )}
      </div>

      {(missingCoincidences.length > 0 ||
        (diagnosticReport.tJunctions?.length ?? 0) > 0 ||
        (diagnosticReport.danglingWhiskers?.length ?? 0) > 0 ||
        diagnosticReport.openVertices.length > 0 ||
        diagnosticReport.selfIntersections.length > 0 ||
        diagnosticReport.overlappingSegments.length > 0 ||
        (diagnosticReport.degenerateEntities?.length ?? 0) > 0 ||
        (diagnosticReport.nonManifoldVertices?.length ?? 0) > 0) && (
        <div className="rounded bg-slate-900/90 border border-amber-500/40 p-2 text-[11px] space-y-1 text-slate-300">
          {missingCoincidences.length > 0 && (
            <div className="text-emerald-300 font-medium">
              • 缺漏重合端點：{missingCoincidences.length} 對 (間隙 ≤ 0.05 mm)
            </div>
          )}
          {(diagnosticReport.tJunctions?.length ?? 0) > 0 && (
            <div className="text-amber-300 font-medium">
              • T-Junction 丁字交點：{diagnosticReport.tJunctions?.length} 處
            </div>
          )}
          {(diagnosticReport.danglingWhiskers?.length ?? 0) > 0 && (
            <div className="text-amber-300 font-medium">
              • 過長穿出毛刺：{diagnosticReport.danglingWhiskers?.length} 處
            </div>
          )}
          {diagnosticReport.openVertices.length > 0 && (
            <div>• 懸空開放端點：{diagnosticReport.openVertices.length} 處</div>
          )}
          {diagnosticReport.selfIntersections.length > 0 && (
            <div>• 自相交異常交點：{diagnosticReport.selfIntersections.length} 處</div>
          )}
          {diagnosticReport.overlappingSegments.length > 0 && (
            <div>• 重疊或重複圖元：{diagnosticReport.overlappingSegments.length} 組</div>
          )}
          {(diagnosticReport.degenerateEntities?.length ?? 0) > 0 && (
            <div>• 零長度/極小退化圖元：{diagnosticReport.degenerateEntities?.length} 個</div>
          )}
          {(diagnosticReport.nonManifoldVertices?.length ?? 0) > 0 && (
            <div>• 非流形分支交點 (度數 &gt; 2)：{diagnosticReport.nonManifoldVertices?.length} 處</div>
          )}
        </div>
      )}

      {(!diagnosticReport.canMakeWireFace ||
        missingCoincidences.length > 0 ||
        (diagnosticReport.tJunctions?.length ?? 0) > 0 ||
        (diagnosticReport.danglingWhiskers?.length ?? 0) > 0 ||
        cleanupCandidates.length > 0) &&
        !isConfirmingCleanup && (
          <button
            type="button"
            onClick={async () => {
              const res = await autoHealSketch();
              setStatusMessage(
                res.canMakeWireFace
                  ? `已執行一鍵全自動拓撲修復（共修復 ${res.repairedTotal} 項瑕疵），✓ 可安全生成 3D 特徵`
                  : `已執行一鍵全自動拓撲修復（共修復 ${res.repairedTotal} 項瑕疵）`
              );
            }}
            className="w-full py-1.5 px-2.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-[11px] transition-colors shadow flex items-center justify-center gap-1.5 cursor-pointer"
            title="四階段全自動修復：清除退化重複圖元 ➔ 修剪過長毛刺 ➔ 分割縫合 T-Junction ➔ 縫合微隙端點"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>一鍵全自動拓撲修復 (Auto-Heal Sketch)</span>
          </button>
        )}

      {missingCoincidences.length > 0 && !isConfirmingCleanup && (
        <button
          type="button"
          onClick={async () => {
            const count = await repairMissingCoincidences(0.05);
            setStatusMessage(`已自動補齊 ${count} 對缺漏重合約束`);
          }}
          className="w-full py-1.5 px-2.5 rounded bg-emerald-600/80 hover:bg-emerald-500 text-white font-medium text-[11px] transition-colors shadow flex items-center justify-center gap-1.5 cursor-pointer"
          title="自動將距離小於等於 0.05 mm 的鄰近端點對齊中點並追加 COINCIDENT 約束"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>一鍵自動補齊重合 / 縫合微隙 ({missingCoincidences.length})</span>
        </button>
      )}

      {cleanupCandidates.length > 0 && !isConfirmingCleanup && (
        <button
          type="button"
          onClick={handleStartCleanupPreview}
          className="w-full py-1.5 px-2.5 rounded bg-amber-600/80 hover:bg-amber-500 text-white font-medium text-[11px] transition-colors shadow flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>一鍵清理退化/重複圖元 ({cleanupCandidates.length})</span>
        </button>
      )}

      {isConfirmingCleanup && (
        <div className="border border-amber-500/60 rounded p-2.5 bg-slate-900/95 space-y-2 shadow-lg">
          <div className="flex items-center justify-between text-[11px] font-semibold text-amber-300 border-b border-slate-750 pb-1">
            <span>待清理圖元確認清單 ({cleanupCandidates.length} 項)</span>
            <button
              type="button"
              onClick={handleCancelCleanup}
              className="text-slate-400 hover:text-slate-200 text-[10px]"
            >
              ✕
            </button>
          </div>

          <div className="text-[10px] text-slate-400 leading-tight">
            視埠中已高亮選取以下圖元。合法微小特徵（≥ 1e-4 mm）受到嚴格保護不會被移除：
          </div>

          <div className="max-h-32 overflow-y-auto space-y-1 pr-0.5">
            {cleanupCandidates.map((c) => (
              <div
                key={c.id}
                className="flex items-center justify-between px-2 py-1 bg-slate-950/80 border border-slate-800 rounded text-[10px]"
              >
                <span className="font-mono text-amber-400 font-medium">
                  {c.type} #{formatEntityShortId(c.id, entities)}
                </span>
                <span className="text-slate-400 text-[9px] bg-slate-800 px-1.5 py-0.5 rounded">
                  {c.reason}
                </span>
              </div>
            ))}
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleConfirmCleanup}
              className="flex-1 py-1.5 px-2 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-[11px] transition-colors shadow flex items-center justify-center gap-1 cursor-pointer"
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span>確認移除</span>
            </button>
            <button
              type="button"
              onClick={handleCancelCleanup}
              className="py-1.5 px-3 rounded bg-slate-750 hover:bg-slate-700 text-slate-300 hover:text-white font-medium text-[11px] transition-colors cursor-pointer"
            >
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
