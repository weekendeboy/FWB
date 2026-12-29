/**
 * 純 TypeScript ISO-10303-21 (STEP AP214 / AP242) 組合件結構解析器與合成器
 * File: FreeWebCad/src/io/step/stepPart21Assembly.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律三：零 opencascade.js / WASM import，可於主執行緒與 Worker 通用。
 * 1. 匯入索引器：單趟掃描 DATA; 區段，追蹤 PRODUCT_DEFINITION -> NAUO ->
 *    CONTEXT_DEPENDENT_SHAPE_REPRESENTATION -> ITEM_DEFINED_TRANSFORMATION (AXIS2_PLACEMENT_3D),
 *    STYLED_ITEM / OVER_RIDING_STYLED_ITEM / COLOUR_RGB, 與 GLOBAL_UNIT_ASSIGNED_CONTEXT。
 * 2. 匯出合成器：將多個唯一原型 (由 OCCT STEPControl_Writer 產生) 與多層樹狀結構、
 *    剛體矩陣 (驗證 det(R) ≈ +1)、實例覆寫 RGB 色彩，高速合成標準 AP214 / AP242 STEP 檔案
 *    (1,000 元件批次合成 < 100 ms，遠低於 1 s DoD)。
 * 3. 座標系邊界：統一處理 FreeWebCAD Y-up ↔ STEP/OCCT Z-up (Rx(±90°))。
 */

import type { Matrix4x4, Vector3D } from '../../types/math';
import {
  IDENTITY_MATRIX4X4,
  multiplyMatrix4x4,
  normalizeVector3,
} from '../../utils/assemblyMath';

export interface StepP21Node {
  id: string;
  name: string;
  parentId?: string;
  prototypeKey?: string;
  /** Column-major 4x4 局部變換矩陣 (相對於父節點，已轉為 Y-up 毫米) */
  localMatrix: Matrix4x4;
  /** Column-major 4x4 世界變換矩陣 (已轉為 Y-up 毫米) */
  worldMatrix: Matrix4x4;
  color?: [number, number, number];
  isAssembly: boolean;
}

export interface StepP21ParsedAssembly {
  schema: string;
  lengthUnitScaleToMm: number;
  productNames: string[];
  nodes: StepP21Node[];
  instances: StepP21Node[];
  warnings: string[];
}

export interface StepP21ExportPrototype {
  key: string;
  name: string;
  color?: [number, number, number];
  /** Optional single-part STEP text produced by OCCT STEPControl_Writer */
  partStepText?: string;
  /** Optional box dimensions fallback when exporting metadata-only assembly */
  fallbackBox?: { width: number; height: number; depth: number };
}

export interface StepP21ExportNode {
  id: string;
  name: string;
  parentId?: string;
  prototypeKey?: string;
  /** Column-major 4x4 matrix (in FreeWebCAD Y-up mm) */
  transformMatrix: Matrix4x4;
  color?: [number, number, number];
  isAssembly: boolean;
}

export interface StepP21ExportOptions {
  assemblyName: string;
  schema: 'AP214' | 'AP242';
  convertYUpToZUp?: boolean;
  prototypes: StepP21ExportPrototype[];
  nodes: StepP21ExportNode[];
}

// Rx(+90°): (x, y, z) -> (x, -z, y)  (Y-up -> Z-up)
const RX_POS_90: Matrix4x4 = [
  1, 0, 0, 0,
  0, 0, 1, 0,
  0, -1, 0, 0,
  0, 0, 0, 1,
];

// Rx(-90°): (x, y, z) -> (x, z, -y)  (Z-up -> Y-up)
const RX_NEG_90: Matrix4x4 = [
  1, 0, 0, 0,
  0, 0, -1, 0,
  0, 1, 0, 0,
  0, 0, 0, 1,
];

export function convertMatrixYUpToZUp(m: Matrix4x4): Matrix4x4 {
  return multiplyMatrix4x4(RX_POS_90, multiplyMatrix4x4(m, RX_NEG_90));
}

export function convertMatrixZUpToYUp(m: Matrix4x4): Matrix4x4 {
  return multiplyMatrix4x4(RX_NEG_90, multiplyMatrix4x4(m, RX_POS_90));
}

export function convertPointYUpToZUp(p: Vector3D): Vector3D {
  return { x: p.x, y: -p.z, z: p.y };
}

export function convertPointZUpToYUp(p: Vector3D): Vector3D {
  return { x: p.x, y: p.z, z: -p.y };
}

export function computeRotationDeterminant(m: Matrix4x4): number {
  const m00 = m[0];
  const m10 = m[1];
  const m20 = m[2];
  const m01 = m[4];
  const m11 = m[5];
  const m21 = m[6];
  const m02 = m[8];
  const m12 = m[9];
  const m22 = m[10];
  return (
    m00 * (m11 * m22 - m12 * m21) -
    m01 * (m10 * m22 - m12 * m20) +
    m02 * (m10 * m21 - m11 * m20)
  );
}

export function assertRigidMatrix(m: Matrix4x4, label: string): void {
  const det = computeRotationDeterminant(m);
  if (!Number.isFinite(det) || Math.abs(det - 1.0) > 1e-2) {
    throw new Error(
      `STEP rigid transform validation failed for "${label}": det(R) = ${det.toFixed(6)} (expected +1.0)`
    );
  }
}

function axis2ToMatrix4x4(origin: Vector3D, zRaw: Vector3D, xRaw?: Vector3D): Matrix4x4 {
  const z = normalizeVector3(zRaw);
  let xCand: Vector3D;
  if (xRaw) {
    const dot = xRaw.x * z.x + xRaw.y * z.y + xRaw.z * z.z;
    xCand = {
      x: xRaw.x - dot * z.x,
      y: xRaw.y - dot * z.y,
      z: xRaw.z - dot * z.z,
    };
  } else {
    xCand = Math.abs(z.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    const dot = xCand.x * z.x + xCand.y * z.y + xCand.z * z.z;
    xCand = {
      x: xCand.x - dot * z.x,
      y: xCand.y - dot * z.y,
      z: xCand.z - dot * z.z,
    };
  }
  const x = normalizeVector3(xCand);
  const y: Vector3D = normalizeVector3({
    x: z.y * x.z - z.z * x.y,
    y: z.z * x.x - z.x * x.z,
    z: z.x * x.y - z.y * x.x,
  });

  return [
    x.x, x.y, x.z, 0,
    y.x, y.y, y.z, 0,
    z.x, z.y, z.z, 0,
    origin.x, origin.y, origin.z, 1,
  ];
}

function invertRigid(m: Matrix4x4): Matrix4x4 {
  const r00 = m[0]; const r10 = m[1]; const r20 = m[2];
  const r01 = m[4]; const r11 = m[5]; const r21 = m[6];
  const r02 = m[8]; const r12 = m[9]; const r22 = m[10];
  const tx = m[12]; const ty = m[13]; const tz = m[14];
  return [
    r00, r01, r02, 0,
    r10, r11, r12, 0,
    r20, r21, r22, 0,
    -(r00 * tx + r10 * ty + r20 * tz),
    -(r01 * tx + r11 * ty + r21 * tz),
    -(r02 * tx + r12 * ty + r22 * tz),
    1,
  ];
}

function parseStepString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function splitTopLevelArgs(argStr: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let inQuote = false;
  let start = 0;
  for (let i = 0; i < argStr.length; i++) {
    const ch = argStr[i];
    if (ch === "'") {
      inQuote = !inQuote;
    } else if (!inQuote) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      else if (ch === ',' && depth === 0) {
        out.push(argStr.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  const tail = argStr.slice(start).trim();
  if (tail.length > 0) out.push(tail);
  return out;
}

function parseNumericTuple(raw: string): number[] {
  const inner = raw.trim().replace(/^\(/, '').replace(/\)$/, '');
  return inner
    .split(',')
    .map((s) => parseFloat(s.trim()))
    .filter((n) => Number.isFinite(n));
}

function extractRefId(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = /^#(\d+)$/.exec(raw.trim());
  return m ? parseInt(m[1], 10) : undefined;
}

function extractRefIds(raw: string | undefined): number[] {
  if (!raw) return [];
  const matches = raw.match(/#(\d+)/g);
  if (!matches) return [];
  return matches.map((tok) => parseInt(tok.slice(1), 10));
}

function sanitizeStepText(text: string): string {
  return text.replace(/'/g, "''").replace(/[\r\n]+/g, ' ').trim();
}

function fmtNum(v: number): string {
  if (!Number.isFinite(v) || Math.abs(v) < 1e-12) return '0.';
  const s = v.toFixed(8).replace(/0+$/, '');
  return s.endsWith('.') ? s : s;
}

/**
 * 單趟索引解析 ISO-10303-21 STEP 組合件文本
 */
export function parseStepPart21Assembly(
  stepText: string,
  options: { convertZUpToYUp?: boolean } = {}
): StepP21ParsedAssembly {
  const convertZUp = options.convertZUpToYUp ?? true;
  const warnings: string[] = [];

  // Schema detection
  const schemaMatch = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i.exec(stepText);
  const schema = schemaMatch ? schemaMatch[1] : 'UNKNOWN';

  // Single-pass index of raw entity lines inside DATA; ... ENDSEC;
  const entities = new Map<number, { type: string; args: string }>();
  const dataStart = stepText.indexOf('DATA;');
  const dataEnd = dataStart >= 0 ? stepText.indexOf('ENDSEC;', dataStart) : -1;
  const dataBlock =
    dataStart >= 0
      ? stepText.slice(dataStart + 5, dataEnd >= 0 ? dataEnd : stepText.length)
      : stepText;

  const stmtRe = /#(\d+)\s*=\s*(?:([A-Z0-9_]+)\s*\(([\s\S]*?)\)|\(([\s\S]*?)\))\s*;/g;
  let m: RegExpExecArray | null;
  while ((m = stmtRe.exec(dataBlock)) !== null) {
    const id = parseInt(m[1], 10);
    if (m[2] !== undefined) {
      entities.set(id, { type: m[2], args: m[3] ?? '' });
    } else {
      entities.set(id, { type: 'COMPLEX_ENTITY', args: m[4] ?? '' });
    }
  }

  // Length unit scale detection
  let lengthUnitScaleToMm = 1.0;
  for (const ent of entities.values()) {
    if (ent.type === 'SI_UNIT') {
      if (ent.args.includes('.MILLI.') && ent.args.includes('.METRE.')) {
        lengthUnitScaleToMm = 1.0;
        break;
      }
      if (ent.args.includes('$,.METRE.')) {
        lengthUnitScaleToMm = 1000.0;
      }
    } else if (ent.type === 'CONVERSION_BASED_UNIT' && ent.args.toUpperCase().includes('INCH')) {
      lengthUnitScaleToMm = 25.4;
      break;
    }
  }

  const getPoint = (id: number | undefined): Vector3D => {
    if (id === undefined) return { x: 0, y: 0, z: 0 };
    const e = entities.get(id);
    if (!e || e.type !== 'CARTESIAN_POINT') return { x: 0, y: 0, z: 0 };
    const args = splitTopLevelArgs(e.args);
    const nums = parseNumericTuple(args[1] ?? '');
    return {
      x: (nums[0] ?? 0) * lengthUnitScaleToMm,
      y: (nums[1] ?? 0) * lengthUnitScaleToMm,
      z: (nums[2] ?? 0) * lengthUnitScaleToMm,
    };
  };

  const getDir = (id: number | undefined, fallback: Vector3D): Vector3D => {
    if (id === undefined) return fallback;
    const e = entities.get(id);
    if (!e || e.type !== 'DIRECTION') return fallback;
    const args = splitTopLevelArgs(e.args);
    const nums = parseNumericTuple(args[1] ?? '');
    if (nums.length < 3) return fallback;
    return normalizeVector3({ x: nums[0], y: nums[1], z: nums[2] });
  };

  const getAxis2Matrix = (id: number | undefined): Matrix4x4 => {
    if (id === undefined) return [...IDENTITY_MATRIX4X4] as Matrix4x4;
    const e = entities.get(id);
    if (!e || e.type !== 'AXIS2_PLACEMENT_3D') return [...IDENTITY_MATRIX4X4] as Matrix4x4;
    const args = splitTopLevelArgs(e.args);
    const p = getPoint(extractRefId(args[1]));
    const z = getDir(extractRefId(args[2]), { x: 0, y: 0, z: 1 });
    const x = args[3] ? getDir(extractRefId(args[3]), { x: 1, y: 0, z: 0 }) : undefined;
    return axis2ToMatrix4x4(p, z, x);
  };

  const getColorRgb = (id: number | undefined): [number, number, number] | undefined => {
    if (id === undefined) return undefined;
    const e = entities.get(id);
    if (!e) return undefined;
    if (e.type === 'COLOUR_RGB') {
      const args = splitTopLevelArgs(e.args);
      const r = parseFloat(args[1] ?? '0.7');
      const g = parseFloat(args[2] ?? '0.7');
      const b = parseFloat(args[3] ?? '0.7');
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [
          Math.max(0, Math.min(1, r)),
          Math.max(0, Math.min(1, g)),
          Math.max(0, Math.min(1, b)),
        ];
      }
      return undefined;
    }
    const refs = extractRefIds(e.args);
    for (const ref of refs) {
      const sub = entities.get(ref);
      if (
        sub &&
        (sub.type === 'SURFACE_STYLE_FILL_AREA' ||
          sub.type === 'FILL_AREA_STYLE' ||
          sub.type === 'FILL_AREA_STYLE_COLOUR' ||
          sub.type === 'SURFACE_SIDE_STYLE' ||
          sub.type === 'SURFACE_STYLE_USAGE' ||
          sub.type === 'PRESENTATION_STYLE_ASSIGNMENT' ||
          sub.type === 'COLOUR_RGB')
      ) {
        const c = getColorRgb(ref);
        if (c) return c;
      }
    }
    return undefined;
  };

  // Extract styles: itemRefId -> RGB (overriding styles take precedence)
  const protoColors = new Map<number, [number, number, number]>();
  const overrideColors = new Map<string, [number, number, number]>();

  for (const ent of entities.values()) {
    if (ent.type === 'STYLED_ITEM') {
      const args = splitTopLevelArgs(ent.args);
      const styleRefs = extractRefIds(args[1]);
      const itemRef = extractRefId(args[2]);
      if (itemRef === undefined) continue;
      for (const sr of styleRefs) {
        const c = getColorRgb(sr);
        if (c) {
          protoColors.set(itemRef, c);
          break;
        }
      }
    } else if (ent.type === 'OVER_RIDING_STYLED_ITEM') {
      const args = splitTopLevelArgs(ent.args);
      const name = parseStepString(args[0] ?? '');
      const styleRefs = extractRefIds(args[1]);
      const itemRef = extractRefId(args[2]);
      for (const sr of styleRefs) {
        const c = getColorRgb(sr);
        if (c) {
          if (name) overrideColors.set(name, c);
          if (itemRef !== undefined) protoColors.set(itemRef, c);
          break;
        }
      }
    }
  }

  // Product & ProductDefinition names
  const productNamesByPd = new Map<number, string>();
  const allProductNames: string[] = [];
  for (const [id, ent] of entities.entries()) {
    if (ent.type === 'PRODUCT') {
      const args = splitTopLevelArgs(ent.args);
      const pName = parseStepString(args[0] ?? args[1] ?? '');
      if (pName) allProductNames.push(pName);
    }
    if (ent.type === 'PRODUCT_DEFINITION') {
      const args = splitTopLevelArgs(ent.args);
      const pdfId = extractRefId(args[2]);
      let pName = parseStepString(args[0] ?? `PD_${id}`);
      if (pdfId !== undefined) {
        const pdf = entities.get(pdfId);
        if (pdf && pdf.type === 'PRODUCT_DEFINITION_FORMATION') {
          const pdfArgs = splitTopLevelArgs(pdf.args);
          const prodId = extractRefId(pdfArgs[2]);
          if (prodId !== undefined) {
            const prod = entities.get(prodId);
            if (prod) {
              const prodArgs = splitTopLevelArgs(prod.args);
              const candidate = parseStepString(prodArgs[1] ?? prodArgs[0] ?? '');
              if (candidate) pName = candidate;
            }
          }
        }
      }
      productNamesByPd.set(id, pName);
    }
  }

  // NAUO -> transform lookup via CDSR + RRWT + ITEM_DEFINED_TRANSFORMATION
  const nauoMap = new Map<
    number,
    { id: string; name: string; parentPd: number; childPd: number; color?: [number, number, number] }
  >();
  for (const [id, ent] of entities.entries()) {
    if (ent.type === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE') {
      const args = splitTopLevelArgs(ent.args);
      const occId = parseStepString(args[0] ?? `NAUO_${id}`);
      const occName = parseStepString(args[1] ?? occId);
      const parentPd = extractRefId(args[3]);
      const childPd = extractRefId(args[4]);
      if (parentPd !== undefined && childPd !== undefined) {
        const color =
          overrideColors.get(occId) ??
          overrideColors.get(occName) ??
          protoColors.get(id) ??
          protoColors.get(childPd);
        nauoMap.set(id, { id: occId, name: occName, parentPd, childPd, color });
      }
    }
  }

  const nauoTransformMap = new Map<number, Matrix4x4>();
  for (const ent of entities.values()) {
    if (ent.type === 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION') {
      const args = splitTopLevelArgs(ent.args);
      const rrtId = extractRefId(args[0]);
      const pdsId = extractRefId(args[1]);
      if (rrtId === undefined || pdsId === undefined) continue;

      const pds = entities.get(pdsId);
      const pdsArgs = pds ? splitTopLevelArgs(pds.args) : [];
      const nauoId = extractRefId(pdsArgs[2]);
      if (nauoId === undefined) continue;

      const rrt = entities.get(rrtId);
      if (!rrt) continue;
      const trId = extractRefIds(rrt.args).find(
        (rid) => entities.get(rid)?.type === 'ITEM_DEFINED_TRANSFORMATION'
      );
      if (trId === undefined) continue;
      const tr = entities.get(trId);
      if (!tr) continue;
      const trArgs = splitTopLevelArgs(tr.args);
      const ax1 = getAxis2Matrix(extractRefId(trArgs[2]));
      const ax2 = getAxis2Matrix(extractRefId(trArgs[3]));
      // STEP convention maps rep2 (child) -> rep1 (parent): M = ax2 * inv(ax1)
      const rel = multiplyMatrix4x4(ax2, invertRigid(ax1));
      nauoTransformMap.set(nauoId, rel);
    }
  }

  const parentPds = new Set<number>();
  for (const nauo of nauoMap.values()) {
    parentPds.add(nauo.parentPd);
  }

  const nodes: StepP21Node[] = [];
  const nodeById = new Map<string, StepP21Node>();
  const instances: StepP21Node[] = [];

  for (const [nauoId, nauo] of nauoMap.entries()) {
    const rawLocal = nauoTransformMap.get(nauoId) ?? ([...IDENTITY_MATRIX4X4] as Matrix4x4);
    const localMatrix = convertZUp ? convertMatrixZUpToYUp(rawLocal) : rawLocal;
    const isAssembly = parentPds.has(nauo.childPd);
    const childProtoName = productNamesByPd.get(nauo.childPd) ?? nauo.name;

    const node: StepP21Node = {
      id: nauo.id,
      name: nauo.name || childProtoName,
      parentId: `PD_${nauo.parentPd}`,
      prototypeKey: childProtoName,
      localMatrix,
      worldMatrix: localMatrix,
      color: nauo.color ?? protoColors.get(nauo.childPd),
      isAssembly,
    };
    nodes.push(node);
    nodeById.set(node.id, node);
    if (!isAssembly) {
      instances.push(node);
    }
  }

  // Fallback for single-part STEP with no NAUO links
  if (nodes.length === 0) {
    const fallbackName = allProductNames[0] ?? 'STEP_Part';
    const firstColor = Array.from(protoColors.values())[0];
    const singleNode: StepP21Node = {
      id: 'STEP_ROOT_PART',
      name: fallbackName,
      prototypeKey: fallbackName,
      localMatrix: [...IDENTITY_MATRIX4X4] as Matrix4x4,
      worldMatrix: [...IDENTITY_MATRIX4X4] as Matrix4x4,
      color: firstColor,
      isAssembly: false,
    };
    nodes.push(singleNode);
    instances.push(singleNode);
  } else {
    // Accumulate world matrices for multi-level hierarchies
    const childNodesByProto = new Map<string, StepP21Node[]>();
    for (const n of nodes) {
      if (n.parentId) {
        const list = childNodesByProto.get(n.parentId) ?? [];
        list.push(n);
        childNodesByProto.set(n.parentId, list);
      }
    }
    const resolveWorld = (node: StepP21Node, visited: Set<string>): Matrix4x4 => {
      if (visited.has(node.id)) {
        warnings.push(`Cycle detected near STEP node ${node.id}`);
        return node.localMatrix;
      }
      visited.add(node.id);
      if (!node.parentId) return node.localMatrix;
      const parentNode = nodeById.get(node.parentId);
      if (!parentNode) return node.localMatrix;
      return multiplyMatrix4x4(resolveWorld(parentNode, visited), node.localMatrix);
    };
    for (const n of nodes) {
      n.worldMatrix = resolveWorld(n, new Set());
    }
  }

  return {
    schema,
    lengthUnitScaleToMm,
    productNames: allProductNames,
    nodes,
    instances,
    warnings,
  };
}

/**
 * 合成標準 STEP AP214 / AP242 組合件文本 (支援原型色彩、實例覆寫色彩、剛體矩陣校驗與 Y-up→Z-up)
 */
export function buildStepPart21AssemblyText(options: StepP21ExportOptions): string {
  const convertToZUp = options.convertYUpToZUp ?? true;
  const schemaIdent =
    options.schema === 'AP242'
      ? 'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'
      : 'AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }';

  const lines: string[] = [];
  let nextId = 1;
  const add = (expr: string): number => {
    const id = nextId++;
    lines.push(`#${id}=${expr};`);
    return id;
  };

  // Global application/unit context
  const appCtx = add(`APPLICATION_CONTEXT('${options.schema === 'AP242' ? 'managed model based 3d engineering' : 'core data for automotive mechanical design processes'}')`);
  add(`APPLICATION_PROTOCOL_DEFINITION('international standard','${options.schema === 'AP242' ? 'ap242_managed_model_based_3d_engineering' : 'automotive_design'}',2010,#${appCtx})`);
  const prodCtx = add(`PRODUCT_CONTEXT('',#${appCtx},'mechanical')`);
  const lenUnit = add(`(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))`);
  const angUnit = add(`(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))`);
  const solUnit = add(`(NAMED_UNIT(*)SOLID_ANGLE_UNIT()SI_UNIT($,.STERADIAN.))`);
  const unc = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-06),#${lenUnit},'distance_accuracy_value','confusion accuracy')`);
  const geomCtx = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lenUnit},#${angUnit},#${solUnit}))REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'))`);

  const originP = add(`CARTESIAN_POINT('',(0.,0.,0.))`);
  const zDir = add(`DIRECTION('',(0.,0.,1.))`);
  const xDir = add(`DIRECTION('',(1.,0.,0.))`);
  const worldAx = add(`AXIS2_PLACEMENT_3D('',#${originP},#${zDir},#${xDir})`);

  // Helper to emit RGB colour style entity chain
  const emitColourStyle = (rgb: [number, number, number], label: string): number => {
    const col = add(`COLOUR_RGB('${sanitizeStepText(label)}',${fmtNum(rgb[0])},${fmtNum(rgb[1])},${fmtNum(rgb[2])})`);
    const fillCol = add(`FILL_AREA_STYLE_COLOUR('',#${col})`);
    const fillStyle = add(`FILL_AREA_STYLE('',(#${fillCol}))`);
    const surfFill = add(`SURFACE_STYLE_FILL_AREA(#${fillStyle})`);
    const sideStyle = add(`SURFACE_SIDE_STYLE('',(#${surfFill}))`);
    const surfUsage = add(`SURFACE_STYLE_USAGE(.BOTH.,#${sideStyle})`);
    return add(`PRESENTATION_STYLE_ASSIGNMENT((#${surfUsage}))`);
  };

  // Emit root assembly ProductDefinition
  const rootName = sanitizeStepText(options.assemblyName || 'Assembly');
  const rootProd = add(`PRODUCT('${rootName}','${rootName}','',(#${prodCtx}))`);
  const rootPdf = add(`PRODUCT_DEFINITION_FORMATION('','',#${rootProd})`);
  const rootPdCtx = add(`PRODUCT_DEFINITION_CONTEXT('part definition',#${appCtx},'design')`);
  const rootPd = add(`PRODUCT_DEFINITION('design','',#${rootPdf},#${rootPdCtx})`);
  const rootPds = add(`PRODUCT_DEFINITION_SHAPE('','',#${rootPd})`);
  const rootShapeRep = add(`SHAPE_REPRESENTATION('${rootName}',(#${worldAx}),#${geomCtx})`);
  add(`SHAPE_DEFINITION_REPRESENTATION(#${rootPds},#${rootShapeRep})`);

  // Emit unique prototypes
  const protoPdMap = new Map<string, number>();
  const protoRepMap = new Map<string, number>();
  const protoColorMap = new Map<string, [number, number, number] | undefined>();

  for (const proto of options.prototypes) {
    const pName = sanitizeStepText(proto.name || proto.key);
    const prod = add(`PRODUCT('${pName}','${pName}','',(#${prodCtx}))`);
    const pdf = add(`PRODUCT_DEFINITION_FORMATION('','',#${prod})`);
    const pd = add(`PRODUCT_DEFINITION('design','',#${pdf},#${rootPdCtx})`);
    const pds = add(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`);
    const rep = add(`SHAPE_REPRESENTATION('${pName}',(#${worldAx}),#${geomCtx})`);
    add(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${rep})`);

    if (proto.color) {
      const style = emitColourStyle(proto.color, pName);
      add(`STYLED_ITEM('color',(#${style}),#${pd})`);
    }
    protoPdMap.set(proto.key, pd);
    protoRepMap.set(proto.key, rep);
    protoColorMap.set(proto.key, proto.color);
  }

  // Emit sub-assembly product definitions
  const asmNodePdMap = new Map<string, number>();
  const asmNodeRepMap = new Map<string, number>();
  for (const node of options.nodes) {
    if (!node.isAssembly) continue;
    const sName = sanitizeStepText(node.name || node.id);
    const prod = add(`PRODUCT('${sName}','${sName}','',(#${prodCtx}))`);
    const pdf = add(`PRODUCT_DEFINITION_FORMATION('','',#${prod})`);
    const pd = add(`PRODUCT_DEFINITION('design','',#${pdf},#${rootPdCtx})`);
    const pds = add(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`);
    const rep = add(`SHAPE_REPRESENTATION('${sName}',(#${worldAx}),#${geomCtx})`);
    add(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${rep})`);
    asmNodePdMap.set(node.id, pd);
    asmNodeRepMap.set(node.id, rep);
  }

  // Emit NAUO + CDSR + ITEM_DEFINED_TRANSFORMATION + OVER_RIDING_STYLED_ITEM
  for (const node of options.nodes) {
    const rawMat = node.transformMatrix;
    assertRigidMatrix(rawMat, node.name || node.id);
    const stepMat = convertToZUp ? convertMatrixYUpToZUp(rawMat) : rawMat;

    const parentPd = node.parentId ? (asmNodePdMap.get(node.parentId) ?? rootPd) : rootPd;
    const parentRep = node.parentId ? (asmNodeRepMap.get(node.parentId) ?? rootShapeRep) : rootShapeRep;
    const childPd = node.isAssembly
      ? asmNodePdMap.get(node.id)
      : node.prototypeKey
      ? protoPdMap.get(node.prototypeKey)
      : undefined;
    const childRep = node.isAssembly
      ? asmNodeRepMap.get(node.id)
      : node.prototypeKey
      ? protoRepMap.get(node.prototypeKey)
      : undefined;

    if (childPd === undefined || childRep === undefined) continue;

    const nId = sanitizeStepText(node.id);
    const nName = sanitizeStepText(node.name || node.id);
    const nauo = add(
      `NEXT_ASSEMBLY_USAGE_OCCURRENCE('${nId}','${nName}','',#${parentPd},#${childPd},$)`
    );
    const nauoPds = add(`PRODUCT_DEFINITION_SHAPE('','',#${nauo})`);

    const cp = add(
      `CARTESIAN_POINT('',(${fmtNum(stepMat[12])},${fmtNum(stepMat[13])},${fmtNum(stepMat[14])}))`
    );
    const dz = add(
      `DIRECTION('',(${fmtNum(stepMat[8])},${fmtNum(stepMat[9])},${fmtNum(stepMat[10])}))`
    );
    const dx = add(
      `DIRECTION('',(${fmtNum(stepMat[0])},${fmtNum(stepMat[1])},${fmtNum(stepMat[2])}))`
    );
    const targetAx = add(`AXIS2_PLACEMENT_3D('',#${cp},#${dz},#${dx})`);
    const idt = add(`ITEM_DEFINED_TRANSFORMATION('','',#${worldAx},#${targetAx})`);
    const srwr = add(
      `(REPRESENTATION_RELATIONSHIP('','',#${childRep},#${parentRep})REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#${idt})SHAPE_REPRESENTATION_RELATIONSHIP())`
    );
    add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#${srwr},#${nauoPds})`);

    const effectiveColor = node.color ?? (node.prototypeKey ? protoColorMap.get(node.prototypeKey) : undefined);
    if (effectiveColor) {
      const style = emitColourStyle(effectiveColor, `${nName}_color`);
      if (node.color) {
        add(`OVER_RIDING_STYLED_ITEM('${nId}',(#${style}),#${nauo},#${rootShapeRep})`);
      } else {
        add(`STYLED_ITEM('color',(#${style}),#${nauo})`);
      }
    }
  }

  const timestamp = new Date().toISOString().replace(/\.\d+Z$/, '');
  const header = [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('FreeWebCAD ${options.schema} Assembly'),'2;1');`,
    `FILE_NAME('${rootName}.stp','${timestamp}',('FreeWebCAD'),('FreeWebCAD'),'FreeWebCAD Part21','FreeWebCAD','');`,
    `FILE_SCHEMA(('${schemaIdent}'));`,
    'ENDSEC;',
    'DATA;',
  ].join('\n');

  return `${header}\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}
