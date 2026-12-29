/**
 * 三視圖組合件零件表 (BOM) 產生器與 CSV / JSON 匯出器
 * File: FreeWebCad/src/utils/assemblyBom.ts
 *
 * 支援 Top-Level Only / Parts Only / Indented 三視圖，
 * 自動排除抑制實例 (含抑制子組裝後代) 與參考包絡件 (isReferenceEnvelope)。
 */

import type {
  AssemblyBomMode,
  AssemblyBomReport,
  AssemblyBomRow,
  AssemblyComponentInstance,
  AssemblyDocument,
  AssemblyPartPrototype,
  AssemblySubAssemblyNode,
} from '../types/assembly';
import { isInstanceEffectivelySuppressed } from './subAssemblyHierarchy';

const DEFAULT_STEEL_DENSITY = 7.85e-6;

function getInstanceMassKg(
  inst: AssemblyComponentInstance,
  prototypes: Record<string, AssemblyPartPrototype>
): number | undefined {
  const key = inst.contentHash ?? inst.partDocumentId;
  const proto = prototypes[key];
  const vol = proto?.localMassProps?.volume;
  if (vol === undefined) return undefined;
  return vol * (inst.densityKgPerMm3 ?? DEFAULT_STEEL_DENSITY);
}

function escapeCsvCell(value: string | number | undefined): string {
  const str = value === undefined ? '' : String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function generateAssemblyBom(
  doc: Pick<AssemblyDocument, 'name' | 'instances' | 'subAssemblies'>,
  prototypes: Record<string, AssemblyPartPrototype>,
  mode: AssemblyBomMode
): AssemblyBomReport {
  const subMap: Record<string, AssemblySubAssemblyNode> = {};
  for (const sub of doc.subAssemblies) {
    subMap[sub.subAssemblyId] = sub;
  }

  let excludedSuppressedCount = 0;
  let excludedEnvelopeCount = 0;
  const includedInstances: AssemblyComponentInstance[] = [];

  for (const inst of doc.instances) {
    if (isInstanceEffectivelySuppressed(subMap, inst)) {
      excludedSuppressedCount += 1;
      continue;
    }
    if (inst.isReferenceEnvelope) {
      excludedEnvelopeCount += 1;
      continue;
    }
    includedInstances.push(inst);
  }

  const rows: AssemblyBomRow[] = [];

  if (mode === 'PARTS_ONLY') {
    const groups = new Map<string, AssemblyBomRow>();
    for (const inst of includedInstances) {
      const partId = inst.contentHash ?? inst.partDocumentId;
      const configKey = inst.configurationId ?? 'default';
      const key = `${partId}::${configKey}`;
      const proto = prototypes[partId];
      const mass = getInstanceMassKg(inst, prototypes);

      const existing = groups.get(key);
      if (existing) {
        existing.quantity += 1;
        existing.instanceIds.push(inst.instanceId);
        if (mass !== undefined) {
          existing.totalMassKg = (existing.totalMassKg ?? 0) + mass;
        }
      } else {
        groups.set(key, {
          itemNumber: '',
          level: 0,
          kind: 'PART',
          id: key,
          name: proto?.name ?? inst.name,
          partId: proto?.partId ?? inst.partDocumentId,
          configurationId: inst.configurationId,
          contentHash: inst.contentHash,
          quantity: 1,
          unitMassKg: mass,
          totalMassKg: mass,
          instanceIds: [inst.instanceId],
        });
      }
    }
    let idx = 1;
    for (const row of groups.values()) {
      row.itemNumber = String(idx++);
      rows.push(row);
    }
  } else if (mode === 'TOP_LEVEL') {
    let idx = 1;
    const topSubs = doc.subAssemblies.filter((s) => !s.parentSubAssemblyId && !s.isSuppressed);
    for (const sub of topSubs) {
      rows.push({
        itemNumber: String(idx++),
        level: 0,
        kind: 'SUBASSEMBLY',
        id: sub.subAssemblyId,
        name: sub.name,
        quantity: 1,
        instanceIds: [...sub.childInstanceIds],
      });
    }

    const topGroups = new Map<string, AssemblyBomRow>();
    for (const inst of includedInstances) {
      if (inst.parentSubAssemblyId) continue;
      const partId = inst.contentHash ?? inst.partDocumentId;
      const configKey = inst.configurationId ?? 'default';
      const key = `${partId}::${configKey}`;
      const proto = prototypes[partId];
      const mass = getInstanceMassKg(inst, prototypes);
      const existing = topGroups.get(key);
      if (existing) {
        existing.quantity += 1;
        existing.instanceIds.push(inst.instanceId);
        if (mass !== undefined) {
          existing.totalMassKg = (existing.totalMassKg ?? 0) + mass;
        }
      } else {
        topGroups.set(key, {
          itemNumber: '',
          level: 0,
          kind: 'PART',
          id: key,
          name: proto?.name ?? inst.name,
          partId: proto?.partId ?? inst.partDocumentId,
          configurationId: inst.configurationId,
          contentHash: inst.contentHash,
          quantity: 1,
          unitMassKg: mass,
          totalMassKg: mass,
          instanceIds: [inst.instanceId],
        });
      }
    }
    for (const row of topGroups.values()) {
      row.itemNumber = String(idx++);
      rows.push(row);
    }
  } else {
    // INDENTED
    const emitContainer = (parentSubId: string | undefined, level: number, prefix: string): void => {
      let localIdx = 1;
      const childSubs = doc.subAssemblies.filter(
        (s) => s.parentSubAssemblyId === parentSubId && !s.isSuppressed
      );
      for (const sub of childSubs) {
        const itemNumber = prefix ? `${prefix}.${localIdx++}` : String(localIdx++);
        rows.push({
          itemNumber,
          level,
          kind: 'SUBASSEMBLY',
          id: sub.subAssemblyId,
          name: sub.name,
          quantity: 1,
          instanceIds: [],
        });
        emitContainer(sub.subAssemblyId, level + 1, itemNumber);
      }

      const childInsts = includedInstances.filter((i) => i.parentSubAssemblyId === parentSubId);
      const groups = new Map<string, AssemblyBomRow>();
      for (const inst of childInsts) {
        const partId = inst.contentHash ?? inst.partDocumentId;
        const configKey = inst.configurationId ?? 'default';
        const key = `${parentSubId ?? 'root'}::${partId}::${configKey}`;
        const proto = prototypes[partId];
        const mass = getInstanceMassKg(inst, prototypes);
        const existing = groups.get(key);
        if (existing) {
          existing.quantity += 1;
          existing.instanceIds.push(inst.instanceId);
          if (mass !== undefined) {
            existing.totalMassKg = (existing.totalMassKg ?? 0) + mass;
          }
        } else {
          groups.set(key, {
            itemNumber: '',
            level,
            kind: 'PART',
            id: key,
            name: proto?.name ?? inst.name,
            partId: proto?.partId ?? inst.partDocumentId,
            configurationId: inst.configurationId,
            contentHash: inst.contentHash,
            quantity: 1,
            unitMassKg: mass,
            totalMassKg: mass,
            instanceIds: [inst.instanceId],
          });
        }
      }
      for (const row of groups.values()) {
        row.itemNumber = prefix ? `${prefix}.${localIdx++}` : String(localIdx++);
        rows.push(row);
      }
    };

    emitContainer(undefined, 0, '');
  }

  return {
    mode,
    assemblyName: doc.name,
    rows,
    totalPartCount: includedInstances.length,
    excludedSuppressedCount,
    excludedEnvelopeCount,
  };
}

/**
 * 匯出帶 UTF-8 BOM 之 RFC 4180 CSV 字串
 */
export function exportBomToCsv(report: AssemblyBomReport): string {
  const header = ['項次', '層級', '類型', '零件名稱', '零件ID', '組態', '數量', '單重(kg)', '總重(kg)'];
  const lines = [header.map(escapeCsvCell).join(',')];

  for (const row of report.rows) {
    lines.push(
      [
        row.itemNumber,
        row.level,
        row.kind === 'SUBASSEMBLY' ? '子組裝' : '零件',
        row.name,
        row.partId ?? '',
        row.configurationId ?? '',
        row.quantity,
        row.unitMassKg !== undefined ? row.unitMassKg.toFixed(6) : '',
        row.totalMassKg !== undefined ? row.totalMassKg.toFixed(6) : '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  return `\uFEFF${lines.join('\r\n')}`;
}

export function exportBomToJson(report: AssemblyBomReport): string {
  return JSON.stringify(report, null, 2);
}
