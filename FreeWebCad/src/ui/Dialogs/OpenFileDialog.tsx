/**
 * 開啟本機檔案對話框 (OpenFileDialog)
 * File: FreeWebCad/src/ui/Dialogs/OpenFileDialog.tsx
 *
 * 支援格式：.FCStd (FreeCAD)、.step/.stp (STEP AP214)、.stl、.dxf (2D 草圖)、.wcad (原生)。
 * SolidWorks 工程風格對話框，具備拖曳上傳、格式辨識與載入進度回饋。
 */

import React, { useState, useRef, useEffect } from 'react';
import { UploadCloud, FileCode, CheckCircle2, AlertCircle, AlertTriangle, X, FolderOpen } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore, createDefaultDocument } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { FCStdArchive } from '../../io/fcstd/FCStdArchive';
import { DocumentXmlParser } from '../../io/fcstd/DocumentXmlParser';
import { GuiXmlParser } from '../../io/fcstd/GuiXmlParser';
import { WCADReader, type WCADPackage } from '../../io/wcad/WCADReader';
import { DxfReader } from '../../io/dxf/DxfReader';
import { SvgReader } from '../../io/svg/SvgReader';
import { workerPool } from '../../workers/workerPool';
import type { DocumentTree } from '../../types/document';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { TnpFeatureDiagnostic, TransferableMeshPayload } from '../../types/worker-rpc';
import type { SketchEntity } from '../../types/sketch';
import { getSketchPlaneFromId } from '../../utils/sketchPlaneMath';
import {
  transformFreeCADToYUpPlacement,
  transformFreeCADToYUpPayload,
} from '../../utils/datumPlanes';

function cleanupActiveEditingStateBeforeImport(): void {
  const sketchState = useSketchStore.getState();
  if (sketchState.isSketching) {
    sketchState.exitSketch();
  }
  const uiState = useUIStore.getState();
  if (uiState.activePropertyManager) {
    uiState.closePropertyManager();
  }
}

export async function importStepFileBuffer(
  filename: string,
  buffer: ArrayBuffer
): Promise<TransferableMeshPayload | null> {
  cleanupActiveEditingStateBeforeImport();
  const { setStatusMessage } = useUIStore.getState();
  const { setDocument, addMeshPayload } = useCadStore.getState();

  setStatusMessage(`正在透過 CAD Worker 讀取 STEP 實體: ${filename}...`);
  const featId = `step-${Date.now()}`;

  let payload: TransferableMeshPayload | null = null;
  if (typeof workerPool.loadStepStream === 'function') {
    payload = await workerPool.loadStepStream(featId, buffer);
  } else {
    const cadWorker = workerPool.getCADWorker();
    if (typeof cadWorker.loadStepStream === 'function') {
      payload = await cadWorker.loadStepStream(featId, buffer);
    }
  }

  const newDoc = createDefaultDocument(filename.replace(/\.(step|stp)$/i, ''));
  const body = newDoc.bodies[0];
  body.features.push({
    id: featId,
    name: filename,
    type: 'IMPORTED_SOLID',
    isVisible: true,
    isSuppressed: false,
    sourceFormat: 'STEP',
    sourceFileName: filename,
  });
  body.tipFeatureId = featId;
  setDocument(newDoc);
  if (payload && payload.facePositions && payload.facePositions.length > 0) {
    addMeshPayload(payload);
  }
  const health = payload?.importHealth;
  if (health?.status === 'HEALED_SOLID') {
    setStatusMessage(`已匯入並自動修復 STEP 實體: ${filename}（${health.diagnosticMessage}）`);
  } else if (health?.status === 'OPEN_SURFACE_FALLBACK') {
    setStatusMessage(`已匯入 STEP（開放殼層降級）: ${filename} — ${health.diagnosticMessage}`);
  } else {
    setStatusMessage(`已匯入 STEP 實體: ${filename}`);
  }
  return payload;
}

type UnresolvedTnpStatus = TnpFeatureDiagnostic['status'];

interface UnresolvedFeatureSummary {
  featureId: string;
  featureName: string;
  statuses: UnresolvedTnpStatus[];
}

const UNRESOLVED_TNP_STATUSES: ReadonlySet<string> = new Set([
  'AMBIGUOUS',
  'MISSING',
  'DELETED',
]);

const TOPO_SUB_SHAPE_TYPES: ReadonlySet<string> = new Set([
  'SOLID',
  'SHELL',
  'FACE',
  'WIRE',
  'EDGE',
  'VERTEX',
]);

const TNP_STATUS_LABELS: Record<UnresolvedTnpStatus, string> = {
  AMBIGUOUS: '參照歧義',
  MISSING: '參照遺失',
  DELETED: '來源已刪除',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTopoSubShapeRefLike(value: unknown): value is TopoSubShapeRef {
  if (!isRecord(value)) return false;
  return (
    typeof value.sourceFeatureId === 'string' &&
    typeof value.subType === 'string' &&
    TOPO_SUB_SHAPE_TYPES.has(value.subType) &&
    typeof value.localIndex === 'number' &&
    Number.isFinite(value.localIndex)
  );
}

function collectUnresolvedStatusesInValue(
  value: unknown,
  found: Set<UnresolvedTnpStatus>,
  visited: WeakSet<object>
): void {
  if (typeof value !== 'object' || value === null) return;
  if (visited.has(value)) return;
  visited.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      collectUnresolvedStatusesInValue(item, found, visited);
    }
    return;
  }

  if (isTopoSubShapeRefLike(value)) {
    if (typeof value.status === 'string' && UNRESOLVED_TNP_STATUSES.has(value.status)) {
      found.add(value.status as UnresolvedTnpStatus);
    }
    return;
  }

  if (isRecord(value)) {
    for (const child of Object.values(value)) {
      collectUnresolvedStatusesInValue(child, found, visited);
    }
  }
}

function collectUnresolvedTnpFeatures(
  doc: DocumentTree | null,
  tnpDiagnostics?: Record<string, TnpFeatureDiagnostic[]>
): UnresolvedFeatureSummary[] {
  if (!doc) return [];
  const summaryMap = new Map<string, { featureName: string; statuses: Set<UnresolvedTnpStatus> }>();

  const ensureEntry = (featureId: string, featureName: string) => {
    let entry = summaryMap.get(featureId);
    if (!entry) {
      entry = { featureName, statuses: new Set<UnresolvedTnpStatus>() };
      summaryMap.set(featureId, entry);
    }
    return entry;
  };

  const featureNameMap = new Map<string, string>();
  const bodies = Array.isArray(doc.bodies) ? doc.bodies : [];
  for (const body of bodies) {
    const features = Array.isArray(body.features) ? body.features : [];
    for (const feature of features) {
      featureNameMap.set(feature.id, feature.name);
      const foundStatuses = new Set<UnresolvedTnpStatus>();
      collectUnresolvedStatusesInValue(feature, foundStatuses, new WeakSet<object>());
      if (foundStatuses.size > 0) {
        const entry = ensureEntry(feature.id, feature.name);
        for (const status of foundStatuses) {
          entry.statuses.add(status);
        }
      }
    }
  }

  if (tnpDiagnostics) {
    for (const [featureId, diags] of Object.entries(tnpDiagnostics)) {
      for (const diag of diags) {
        if (UNRESOLVED_TNP_STATUSES.has(diag.status)) {
          const entry = ensureEntry(featureId, featureNameMap.get(featureId) ?? featureId);
          entry.statuses.add(diag.status);
        }
      }
    }
  }

  return Array.from(summaryMap.entries()).map(([featureId, entry]) => ({
    featureId,
    featureName: entry.featureName,
    statuses: Array.from(entry.statuses),
  }));
}

function formatUnresolvedFeatureList(items: UnresolvedFeatureSummary[]): string {
  const preview = items
    .slice(0, 5)
    .map((item) => `${item.featureName}（${item.statuses.map((s) => TNP_STATUS_LABELS[s]).join('、')}）`)
    .join('、');
  return items.length > 5 ? `${preview} 等共 ${items.length} 個特徵` : preview;
}

export function importWcadFileBuffer(buffer: ArrayBuffer): WCADPackage {
  cleanupActiveEditingStateBeforeImport();
  const { setStatusMessage } = useUIStore.getState();
  const { setDocument, setMeshPayloads } = useCadStore.getState();

  const wcadPkg = WCADReader.deserialize(buffer);
  setDocument(wcadPkg.document);
  if (wcadPkg.meshes && wcadPkg.meshes.length > 0) {
    setMeshPayloads(wcadPkg.meshes);
  }

  const isLegacyIndexOnly = Boolean(wcadPkg.legacyUpgradeSummary?.isLegacyIndexOnly);
  const unresolvedItems = collectUnresolvedTnpFeatures(wcadPkg.document);
  if (unresolvedItems.length > 0) {
    setStatusMessage(
      `已載入 ${wcadPkg.document.name}，但有未驗證／失效之拓撲參照需在特徵樹重選：${formatUnresolvedFeatureList(unresolvedItems)}`
    );
  } else if (isLegacyIndexOnly) {
    setStatusMessage(
      `已載入舊版索引格式 .wcad（v${wcadPkg.legacyUpgradeSummary?.sourceVersion ?? '1.0.0'}）: ${wcadPkg.document.name}，等待上游 DAG 重算以補齊幾何指紋`
    );
  } else if (wcadPkg.meshes.length === 0) {
    setStatusMessage(`已載入無網格快取模型: ${wcadPkg.document.name}，等待 DAG 重算產生網格`);
  } else {
    setStatusMessage(`已載入 FreeWebCad 模型: ${wcadPkg.document.name}`);
  }

  return wcadPkg;
}

export const OpenFileDialog: React.FC = () => {
  const { activeDialog, closeDialog, setStatusMessage } = useUIStore();
  const { document, setDocument, addFeature } = useCadStore();
  const { isSketching, addEntities, pushSketchSnapshot } = useSketchStore();

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [warningSummary, setWarningSummary] = useState<{
    title: string;
    detail: string;
    features: UnresolvedFeatureSummary[];
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (activeDialog === 'OPEN_FILE') {
      setErrorMsg(null);
      setWarningSummary(null);
    }
  }, [activeDialog]);

  useEffect(() => {
    if (activeDialog !== 'OPEN_FILE') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoading) {
        e.stopPropagation();
        closeDialog();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeDialog, isLoading, closeDialog]);

  if (activeDialog !== 'OPEN_FILE') return null;

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      setSelectedFile(e.dataTransfer.files[0]);
      setErrorMsg(null);
      setWarningSummary(null);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      setSelectedFile(e.target.files[0]);
      setErrorMsg(null);
      setWarningSummary(null);
    }
  };

  const getFormatBadge = (filename: string): { label: string; color: string } => {
    const ext = filename.split('.').pop()?.toLowerCase();
    switch (ext) {
      case 'fcstd':
        return { label: 'FreeCAD .FCStd', color: 'bg-red-500/20 text-red-300 border-red-500/40' };
      case 'step':
      case 'stp':
        return { label: 'STEP AP214', color: 'bg-blue-500/20 text-blue-300 border-blue-500/40' };
      case 'stl':
        return { label: 'STL Mesh', color: 'bg-amber-500/20 text-amber-300 border-amber-500/40' };
      case 'dxf':
        return { label: 'AutoCAD DXF', color: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' };
      case 'svg':
        return { label: 'SVG 向量圖', color: 'bg-teal-500/20 text-teal-300 border-teal-500/40' };
      case 'wcad':
        return { label: 'FreeWebCad 原生', color: 'bg-purple-500/20 text-purple-300 border-purple-500/40' };
      default:
        return { label: '未知格式', color: 'bg-slate-700 text-slate-300 border-slate-600' };
    }
  };

  const handleConfirmOpen = async () => {
    if (!selectedFile) return;

    setIsLoading(true);
    setErrorMsg(null);
    setWarningSummary(null);

    const filename = selectedFile.name;
    const ext = filename.split('.').pop()?.toLowerCase();

    try {
      const buffer = await selectedFile.arrayBuffer();

      if (ext === 'fcstd') {
        cleanupActiveEditingStateBeforeImport();
        setStatusMessage(`正在解壓並解析 FreeCAD 專案: ${filename}...`);
        const pkg = FCStdArchive.extract(buffer);
        const parsedDoc = DocumentXmlParser.parse(pkg.documentXml);
        const parsedGui = pkg.guiDocumentXml ? GuiXmlParser.parse(pkg.guiDocumentXml) : undefined;
        const docTree = DocumentXmlParser.buildDocumentTree(parsedDoc, parsedGui);

        // 套用 FreeCAD (Z-up) → 文件世界 (Y-up) 固定轉換至 Body Placement
        for (const body of docTree.bodies) {
          body.placement = transformFreeCADToYUpPlacement(body.placement);
        }

        setDocument(docTree);

        // 背景非同步還原 .brp 形體至 CAD Worker 並轉移為 Y-up 網格
        const cadWorker = workerPool.getCADWorker();
        let loadedCount = 0;

        const filesToLoad = DocumentXmlParser.selectBrepFilesToLoad(parsedDoc, pkg.brepFiles);

        for (const item of filesToLoad) {
          try {
            const buf = item.bytes.buffer.slice(
              item.bytes.byteOffset,
              item.bytes.byteOffset + item.bytes.byteLength
            ) as ArrayBuffer;
            const rawPayload = await cadWorker.loadBrepStream(item.featureId, buf);
            const payload = transformFreeCADToYUpPayload(rawPayload);
            useCadStore.getState().addMeshPayload(payload);
            loadedCount++;
          } catch (e) {
            console.warn(`CADWorker loadBrepStream 略過 ${item.featureId}:`, e);
          }
        }

        setStatusMessage(`已載入 FreeCAD 模型: ${docTree.name} (${loadedCount} 個拓撲形體)`);
      } else if (ext === 'step' || ext === 'stp') {
        await importStepFileBuffer(filename, buffer);
      } else if (ext === 'wcad') {
        setStatusMessage(`正在載入原生專案: ${filename}...`);
        const wcadPkg = importWcadFileBuffer(buffer);
        const legacySummary = wcadPkg.legacyUpgradeSummary;
        const isLegacyIndexOnly = Boolean(legacySummary?.isLegacyIndexOnly);
        const isMissingMeshCache = wcadPkg.meshes.length === 0;

        let recomputeFailedMsg: string | null = null;
        if (isMissingMeshCache || isLegacyIndexOnly) {
          setStatusMessage(
            isLegacyIndexOnly
              ? `偵測到舊版索引參照 (v${legacySummary?.sourceVersion ?? '1.0.0'})，正在執行完整上游 DAG 重算以補齊幾何指紋...`
              : `偵測到無網格快取，正在執行完整上游 DAG 重算: ${filename}...`
          );
          try {
            await useCadStore.getState().recomputeDocument();
          } catch (recomputeErr) {
            recomputeFailedMsg =
              recomputeErr instanceof Error ? recomputeErr.message : String(recomputeErr);
          }
        }

        const latestState = useCadStore.getState();
        const unresolvedItems = collectUnresolvedTnpFeatures(
          latestState.document,
          latestState.tnpDiagnostics
        );
        const failedFeatureIds = Object.keys(latestState.featureErrors);

        if (unresolvedItems.length > 0 || failedFeatureIds.length > 0 || recomputeFailedMsg) {
          const detailParts: string[] = [];
          if (isLegacyIndexOnly && legacySummary) {
            detailParts.push(
              `偵測到舊版 v${legacySummary.sourceVersion} 僅含索引之參照共 ${legacySummary.refsNeedingBackfill} 筆（無可驗證來源 ${legacySummary.refsWithoutVerifiableSource} 筆）。`
            );
          }
          if (isMissingMeshCache) {
            detailParts.push('檔案未包含 meshes/*.bin 網格快取，已嘗試上游 DAG 重算。');
          }
          if (unresolvedItems.length > 0) {
            detailParts.push(
              `請前往特徵樹重新選取並修復下列參照：${formatUnresolvedFeatureList(unresolvedItems)}。`
            );
          }
          if (failedFeatureIds.length > 0) {
            const failedNames = failedFeatureIds
              .slice(0, 5)
              .map((fid) => {
                for (const body of latestState.document?.bodies ?? []) {
                  const found = body.features.find((f) => f.id === fid);
                  if (found) return found.name;
                }
                return fid;
              })
              .join('、');
            detailParts.push(`另有重算失敗特徵：${failedNames}。`);
          }
          if (recomputeFailedMsg) {
            detailParts.push(`重算錯誤：${recomputeFailedMsg}`);
          }

          const statusWarning =
            unresolvedItems.length > 0
              ? `已載入 ${wcadPkg.document.name}，但需在特徵樹重選修復：${formatUnresolvedFeatureList(unresolvedItems)}`
              : `已載入 ${wcadPkg.document.name}，但上游 DAG 重算未完全成功，請檢視特徵樹`;

          setStatusMessage(statusWarning);
          setWarningSummary({
            title: isLegacyIndexOnly
              ? '舊版 .wcad 升級完成，但部分拓撲參照需要重選修復'
              : '模型已載入，但存在未解除的拓撲參照或重算錯誤',
            detail: detailParts.join(' '),
            features: unresolvedItems,
          });
          return;
        }

        if (isLegacyIndexOnly) {
          setStatusMessage(
            `已升級舊版 .wcad (v${legacySummary?.sourceVersion ?? '1.0.0'}) 並完成 DAG 重算: ${wcadPkg.document.name}`
          );
        } else if (isMissingMeshCache) {
          setStatusMessage(`已載入並重算無網格快取模型: ${wcadPkg.document.name}`);
        }
      } else if (ext === 'dxf' || ext === 'svg') {
        const text = new TextDecoder().decode(buffer);
        let importedEntities: SketchEntity[] = [];

        if (ext === 'dxf') {
          setStatusMessage(`正在解析 2D DXF 幾何圖元: ${filename}...`);
          const dxfResult = DxfReader.parse(text);
          importedEntities = dxfResult.entities;
        } else {
          setStatusMessage(`正在解析 2D SVG 向量圖形: ${filename}...`);
          const svgResult = SvgReader.parse(text);
          importedEntities = svgResult.entities;
        }

        if (isSketching) {
          // 若當前正處於草圖編輯模式，直接插入圖元至當前草圖 (含 Undo 快照)
          pushSketchSnapshot();
          addEntities(importedEntities);
          setStatusMessage(`已於當前草圖插入 ${ext.toUpperCase()} 圖元 (${importedEntities.length} 個)`);
        } else {
          // 若在 3D 模式下，自動在前基準面 (Front Plane) 建立新草圖特徵
          const entitiesMap: Record<string, SketchEntity> = {};
          importedEntities.forEach((ent) => {
            entitiesMap[ent.id] = ent;
          });

          const sketchFeatId = `sketch-${ext}-${Date.now()}`;
          const sketchFeat = {
            id: sketchFeatId,
            name: `草圖 (${filename})`,
            type: 'SKETCH' as const,
            isVisible: true,
            isSuppressed: false,
            supportPlaneId: 'plane-front',
            plane: getSketchPlaneFromId('plane-front'),
            entities: entitiesMap,
            constraints: {},
          };

          if (document && document.bodies.length > 0) {
            addFeature(sketchFeat);
            setStatusMessage(`已於文件加入新草圖特徵 (${ext.toUpperCase()})，共 ${importedEntities.length} 個圖元`);
          } else {
            const newDoc = createDefaultDocument(filename.replace(new RegExp(`\\.${ext}$`, 'i'), ''));
            newDoc.bodies[0].features.push(sketchFeat);
            newDoc.bodies[0].tipFeatureId = sketchFeatId;
            setDocument(newDoc);
            setStatusMessage(`已匯入 ${ext.toUpperCase()} 草圖，共 ${importedEntities.length} 個幾何圖元`);
          }
        }
      } else {
        throw new Error(`不支援的檔案副檔名: .${ext}`);
      }

      closeDialog();
    } catch (err) {
      console.error('開啟檔案失敗:', err);
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStatusMessage('開啟檔案失敗');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 select-none"
      onClick={() => {
        if (!isLoading) closeDialog();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="open-file-dialog-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-slate-800 border border-slate-700 rounded-lg shadow-2xl flex flex-col overflow-hidden text-slate-100"
      >
        {/* 對話框標題列 (SolidWorks 風格) */}
        <div className="flex items-center justify-between px-4 py-2.5 bg-slate-900 border-b border-slate-700">
          <div className="flex items-center gap-2 text-sm font-semibold text-blue-400">
            <FolderOpen className="w-4 h-4 text-blue-400" />
            <span id="open-file-dialog-title">開啟檔案 (Open CAD File)</span>
          </div>
          <button
            type="button"
            disabled={isLoading}
            onClick={closeDialog}
            aria-label="關閉對話框"
            className="text-slate-400 hover:text-white rounded p-1 hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 對話框內容 */}
        <div className="p-5 flex flex-col gap-4">
          {/* 拖曳上傳區塊 */}
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-lg p-6 flex flex-col items-center justify-center cursor-pointer transition-colors ${
              isDragging
                ? 'border-blue-500 bg-blue-500/10'
                : 'border-slate-600 bg-slate-850 hover:bg-slate-750 hover:border-slate-500'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".fcstd,.step,.stp,.stl,.dxf,.svg,.wcad"
              onChange={handleFileChange}
              className="hidden"
            />
            <UploadCloud className="w-10 h-10 text-blue-400 mb-2" />
            <p className="text-sm font-medium text-slate-200">
              點擊選擇檔案，或將檔案拖曳至此處
            </p>
            <p className="text-xs text-slate-400 mt-1">
              支援 FreeCAD (.FCStd)、STEP (.step / .stp)、DXF、SVG、.wcad、STL
            </p>
          </div>

          {/* 已選檔案資訊 */}
          {selectedFile && (
            <div className="flex items-center justify-between p-3 bg-slate-900/80 rounded border border-slate-700/80">
              <div className="flex items-center gap-3 overflow-hidden">
                <FileCode className="w-6 h-6 text-blue-400 shrink-0" />
                <div className="overflow-hidden">
                  <p className="text-xs font-semibold text-slate-200 truncate">
                    {selectedFile.name}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    {(selectedFile.size / 1024).toFixed(1)} KB
                  </p>
                </div>
              </div>
              <div
                className={`text-[10px] px-2 py-0.5 rounded border font-medium ${
                  getFormatBadge(selectedFile.name).color
                }`}
              >
                {getFormatBadge(selectedFile.name).label}
              </div>
            </div>
          )}

          {/* 舊版升級或拓撲參照警告 */}
          {warningSummary && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3 bg-amber-950/60 border border-amber-500/70 rounded-lg text-amber-100 text-xs"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
              <div className="flex flex-col gap-1.5 min-w-0">
                <div className="font-semibold text-amber-300">{warningSummary.title}</div>
                <p className="text-[11px] text-amber-100/90 leading-relaxed">
                  {warningSummary.detail}
                </p>
                {warningSummary.features.length > 0 && (
                  <ul className="space-y-1 text-[11px] text-amber-200/95 list-disc list-inside">
                    {warningSummary.features.slice(0, 6).map((item) => (
                      <li key={item.featureId} className="break-words">
                        <span className="font-medium text-amber-100">{item.featureName}</span>
                        （{item.statuses.map((s) => TNP_STATUS_LABELS[s]).join('、')}）— 請於特徵樹重選
                      </li>
                    ))}
                    {warningSummary.features.length > 6 && (
                      <li>另有 {warningSummary.features.length - 6} 個特徵需檢視</li>
                    )}
                  </ul>
                )}
              </div>
            </div>
          )}

          {/* 錯誤回報訊息 */}
          {errorMsg && (
            <div className="flex items-center gap-2 p-2.5 bg-red-900/30 border border-red-700/60 rounded text-red-300 text-xs">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* 底部確認與取消按鈕 */}
        <div className="flex items-center justify-end gap-2 px-4 py-3 bg-slate-900 border-t border-slate-700">
          {warningSummary ? (
            <button
              type="button"
              onClick={closeDialog}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded text-xs font-medium text-white bg-amber-600 hover:bg-amber-500 transition-colors"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>前往特徵樹檢視修復</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={isLoading}
                onClick={closeDialog}
                className="px-4 py-1.5 rounded text-xs font-medium text-slate-300 hover:bg-slate-800 border border-slate-600 transition-colors"
              >
                取消 (Cancel)
              </button>
              <button
                type="button"
                disabled={!selectedFile || isLoading}
                onClick={handleConfirmOpen}
                className={`flex items-center gap-1.5 px-4 py-1.5 rounded text-xs font-medium text-white transition-colors ${
                  !selectedFile || isLoading
                    ? 'bg-blue-600/50 cursor-not-allowed text-slate-300'
                    : 'bg-blue-600 hover:bg-blue-500 shadow-md shadow-blue-900/30'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{isLoading ? '載入解析中...' : '確認開啟 (Open)'}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
