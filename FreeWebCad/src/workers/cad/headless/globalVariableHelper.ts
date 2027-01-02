/**
 * Headless Geometry Transaction Pipeline — 全域變數運算輔助核心 (Batch 4)
 * File: FreeWebCad/src/workers/cad/headless/globalVariableHelper.ts
 *
 * 包裝既有 mathExpressionParser.ts (evaluateVariableTable / parseMathExpression /
 * syncSketchConstraintExpressions / RESERVED_IDENTIFIERS)，支援：
 * - SET / BATCH_SET / DELETE / LIST / EVALUATE
 * - 嚴格識別碼與保留字檢查 (VARIABLE_NAME_INVALID)
 * - 循環參照與未定義變數偵測 (VARIABLE_EXPRESSION_INVALID)
 * - 刪除時參照完整性保護 (防止殘留懸空公式)
 * - 同步更新所有草圖特徵之公式約束並回報受影響草圖清單供 DAG 重算
 */

import type { DocumentTree } from '../../../types/document';
import type {
  HeadlessErrorCode,
  HeadlessGlobalVariableEntryInput,
  HeadlessGlobalVariableOperation,
} from '../../../types/headless';
import {
  evaluateVariableTable,
  parseMathExpression,
  RESERVED_IDENTIFIERS,
  syncSketchConstraintExpressions,
  type UnitType,
} from '../../../utils/mathExpressionParser';

export interface GlobalVariableRecord {
  expression: string;
  value: number;
  unit?: 'mm' | 'deg';
  description?: string;
}

export type GlobalVariableApplyResult =
  | {
      ok: true;
      mutatesDocument: boolean;
      nextDoc?: DocumentTree;
      affectedSketchIds: string[];
      data: Record<string, unknown>;
    }
  | {
      ok: false;
      code: HeadlessErrorCode;
      message: string;
      details?: Record<string, unknown>;
    };

const VALID_VARIABLE_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function validateGlobalVariableName(
  rawName: string
): { ok: true; name: string } | { ok: false; message: string } {
  const trimmed = rawName.trim();
  if (!VALID_VARIABLE_NAME_RE.test(trimmed)) {
    return {
      ok: false,
      message: `Invalid variable name "${rawName}": must start with a letter or underscore and contain only letters, digits, and underscores.`,
    };
  }
  if (RESERVED_IDENTIFIERS.has(trimmed.toLowerCase())) {
    return {
      ok: false,
      message: `Invalid variable name "${trimmed}": conflicts with reserved constant, function, or unit identifier.`,
    };
  }
  return { ok: true, name: trimmed };
}

function buildNumericValuesMap(
  variables: Record<string, GlobalVariableRecord> | undefined
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!variables) return out;
  for (const [k, v] of Object.entries(variables)) {
    if (Number.isFinite(v.value)) {
      out[k] = v.value;
    }
  }
  return out;
}

function cloneSortedVariables(
  variables: Record<string, GlobalVariableRecord> | undefined
): Record<string, GlobalVariableRecord> {
  const out: Record<string, GlobalVariableRecord> = {};
  if (!variables) return out;
  for (const key of Object.keys(variables).sort()) {
    const v = variables[key];
    out[key] = {
      expression: v.expression,
      value: v.value,
      ...(v.unit ? { unit: v.unit } : {}),
      ...(v.description !== undefined ? { description: v.description } : {}),
    };
  }
  return out;
}

function syncAllSketchesWithVariables(doc: DocumentTree): string[] {
  const affectedSketchIds: string[] = [];
  for (const body of doc.bodies) {
    for (const feat of body.features) {
      if (feat.type === 'SKETCH') {
        const res = syncSketchConstraintExpressions(feat.constraints, doc.variables);
        if (res.updated) {
          affectedSketchIds.push(feat.id);
        }
      }
    }
  }
  return affectedSketchIds;
}

/**
 * 針對現行 DocumentTree 執行 GLOBAL_VARIABLE 運算（不直接修改入參 currentDoc）。
 * 變更動作 (SET / BATCH_SET / DELETE) 會於深拷貝之 nextDoc 上套用並回傳受影響草圖清單。
 */
export function evaluateGlobalVariableOperation(
  currentDoc: DocumentTree,
  op: HeadlessGlobalVariableOperation
): GlobalVariableApplyResult {
  const existingVars = currentDoc.variables ?? {};

  if (op.action === 'LIST') {
    const sorted = cloneSortedVariables(existingVars);
    const values = buildNumericValuesMap(sorted);
    return {
      ok: true,
      mutatesDocument: false,
      affectedSketchIds: [],
      data: {
        action: 'LIST',
        count: Object.keys(sorted).length,
        variables: sorted,
        values,
      },
    };
  }

  if (op.action === 'EVALUATE') {
    const expr = (op.expression ?? '').trim();
    if (!expr) {
      return {
        ok: false,
        code: 'VARIABLE_EXPRESSION_INVALID',
        message: 'GLOBAL_VARIABLE EVALUATE requires a non-empty expression string.',
      };
    }
    const unit: UnitType = op.unit ?? 'mm';
    const numericContext = buildNumericValuesMap(existingVars);
    const evalRes = parseMathExpression(expr, unit, numericContext);
    if (!evalRes.success || !Number.isFinite(evalRes.value)) {
      return {
        ok: false,
        code: 'VARIABLE_EXPRESSION_INVALID',
        message: `Expression "${expr}" failed evaluation: ${evalRes.error ?? 'invalid expression'}.`,
        details: { expression: expr, unit },
      };
    }
    return {
      ok: true,
      mutatesDocument: false,
      affectedSketchIds: [],
      data: {
        action: 'EVALUATE',
        expression: expr,
        unit,
        value: evalRes.value,
        ...(evalRes.warning ? { warning: evalRes.warning } : {}),
      },
    };
  }

  if (op.action === 'SET' || op.action === 'BATCH_SET') {
    const entries: HeadlessGlobalVariableEntryInput[] =
      op.action === 'SET'
        ? [
            {
              name: op.name ?? '',
              expression: op.expression ?? '',
              ...(op.unit ? { unit: op.unit } : {}),
              ...(op.description !== undefined ? { description: op.description } : {}),
            },
          ]
        : op.variables ?? [];

    if (entries.length === 0) {
      return {
        ok: false,
        code: 'VARIABLE_EXPRESSION_INVALID',
        message: `GLOBAL_VARIABLE ${op.action} requires at least one variable entry.`,
      };
    }

    const normalizedEntries: Array<{
      name: string;
      expression: string;
      unit: UnitType;
      description?: string;
    }> = [];
    const seenBatchLower = new Set<string>();

    for (const entry of entries) {
      const nameCheck = validateGlobalVariableName(entry.name);
      if (!nameCheck.ok) {
        return {
          ok: false,
          code: 'VARIABLE_NAME_INVALID',
          message: nameCheck.message,
          details: { name: entry.name },
        };
      }
      const lower = nameCheck.name.toLowerCase();
      if (seenBatchLower.has(lower)) {
        return {
          ok: false,
          code: 'VARIABLE_NAME_INVALID',
          message: `Duplicate variable name "${nameCheck.name}" within BATCH_SET.`,
          details: { name: nameCheck.name },
        };
      }
      seenBatchLower.add(lower);

      const expr = entry.expression.trim();
      if (!expr) {
        return {
          ok: false,
          code: 'VARIABLE_EXPRESSION_INVALID',
          message: `Variable "${nameCheck.name}" expression must be a non-empty string.`,
          details: { name: nameCheck.name },
        };
      }
      normalizedEntries.push({
        name: nameCheck.name,
        expression: expr,
        unit: entry.unit ?? 'mm',
        ...(entry.description !== undefined ? { description: entry.description } : {}),
      });
    }

    const rawTable: Record<string, string> = {};
    const unitTable: Record<string, UnitType> = {};
    const descTable: Record<string, string | undefined> = {};

    for (const [k, v] of Object.entries(existingVars)) {
      rawTable[k] = v.expression;
      unitTable[k] = v.unit ?? 'mm';
      descTable[k] = v.description;
    }

    for (const item of normalizedEntries) {
      // Remove any existing key that collides case-insensitively with a different casing
      for (const existingKey of Object.keys(rawTable)) {
        if (existingKey !== item.name && existingKey.toLowerCase() === item.name.toLowerCase()) {
          delete rawTable[existingKey];
          delete unitTable[existingKey];
          delete descTable[existingKey];
        }
      }
      rawTable[item.name] = item.expression;
      unitTable[item.name] = item.unit;
      if (item.description !== undefined) {
        descTable[item.name] = item.description;
      }
    }

    const { values, errors } = evaluateVariableTable(rawTable, {}, unitTable);
    const errorKeys = Object.keys(errors);
    if (errorKeys.length > 0) {
      const firstKey = errorKeys[0];
      return {
        ok: false,
        code: 'VARIABLE_EXPRESSION_INVALID',
        message: `Variable "${firstKey}" failed evaluation: ${errors[firstKey]}`,
        details: { errors },
      };
    }

    for (const item of normalizedEntries) {
      const v = values[item.name];
      if (v === undefined || !Number.isFinite(v)) {
        return {
          ok: false,
          code: 'VARIABLE_EXPRESSION_INVALID',
          message: `Variable "${item.name}" evaluated to a non-finite result.`,
          details: { name: item.name },
        };
      }
    }

    const nextDoc = structuredClone(currentDoc);
    const nextVariables: Record<string, GlobalVariableRecord> = {};
    for (const key of Object.keys(rawTable).sort()) {
      nextVariables[key] = {
        expression: rawTable[key],
        value: values[key],
        unit: unitTable[key],
        ...(descTable[key] !== undefined ? { description: descTable[key] } : {}),
      };
    }
    nextDoc.variables = nextVariables;
    const affectedSketchIds = syncAllSketchesWithVariables(nextDoc);

    if (op.action === 'SET') {
      const single = normalizedEntries[0];
      return {
        ok: true,
        mutatesDocument: true,
        nextDoc,
        affectedSketchIds,
        data: {
          action: 'SET',
          name: single.name,
          expression: single.expression,
          unit: single.unit,
          value: values[single.name],
          count: Object.keys(nextVariables).length,
          values: buildNumericValuesMap(nextVariables),
          variables: nextVariables,
          affectedSketchIds,
        },
      };
    }

    return {
      ok: true,
      mutatesDocument: true,
      nextDoc,
      affectedSketchIds,
      data: {
        action: 'BATCH_SET',
        updatedNames: normalizedEntries.map((e) => e.name),
        count: Object.keys(nextVariables).length,
        values: buildNumericValuesMap(nextVariables),
        variables: nextVariables,
        affectedSketchIds,
      },
    };
  }

  // DELETE
  const rawName = (op.name ?? '').trim();
  if (!rawName) {
    return {
      ok: false,
      code: 'VARIABLE_NAME_INVALID',
      message: 'GLOBAL_VARIABLE DELETE requires a non-empty variable name.',
    };
  }
  const matchedKey = Object.keys(existingVars).find(
    (k) => k === rawName || k.toLowerCase() === rawName.toLowerCase()
  );
  if (!matchedKey) {
    return {
      ok: false,
      code: 'VARIABLE_NOT_FOUND',
      message: `Global variable "${rawName}" does not exist.`,
      details: { name: rawName },
    };
  }

  const rawTable: Record<string, string> = {};
  const unitTable: Record<string, UnitType> = {};
  const descTable: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(existingVars)) {
    if (k === matchedKey) continue;
    rawTable[k] = v.expression;
    unitTable[k] = v.unit ?? 'mm';
    descTable[k] = v.description;
  }

  const { values, errors } = evaluateVariableTable(rawTable, {}, unitTable);
  const errorKeys = Object.keys(errors);
  if (errorKeys.length > 0) {
    return {
      ok: false,
      code: 'VARIABLE_EXPRESSION_INVALID',
      message: `Cannot delete variable "${matchedKey}": still referenced by "${errorKeys.join(', ')}".`,
      details: { name: matchedKey, brokenDependents: errors },
    };
  }

  const nextDoc = structuredClone(currentDoc);
  const nextVariables: Record<string, GlobalVariableRecord> = {};
  for (const key of Object.keys(rawTable).sort()) {
    nextVariables[key] = {
      expression: rawTable[key],
      value: values[key],
      unit: unitTable[key],
      ...(descTable[key] !== undefined ? { description: descTable[key] } : {}),
    };
  }
  nextDoc.variables = nextVariables;
  const affectedSketchIds = syncAllSketchesWithVariables(nextDoc);

  return {
    ok: true,
    mutatesDocument: true,
    nextDoc,
    affectedSketchIds,
    data: {
      action: 'DELETE',
      name: matchedKey,
      deleted: true,
      remainingCount: Object.keys(nextVariables).length,
      values: buildNumericValuesMap(nextVariables),
      variables: nextVariables,
      affectedSketchIds,
    },
  };
}
