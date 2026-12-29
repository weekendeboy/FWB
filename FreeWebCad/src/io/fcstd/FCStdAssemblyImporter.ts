/**
 * FreeCAD .FCStd 組合件匯入器 (純 TS)
 * File: FreeWebCad/src/io/fcstd/FCStdAssemblyImporter.ts
 *
 * 支援 FreeCAD 1.0 / 1.1 內建 Assembly Workbench 與 App::Link：
 * - Assembly::AssemblyObject -> 根組合件 / 子組裝節點
 * - App::Part -> 子組裝容器 (Placement 乘入子節點)
 * - App::Link -> ComponentInstance (支援 LinkTransform、ElementCount + PlacementList 陣列、VisibilityList、ColoredElements)
 * - GroundedJoint / Assembly::GroundedJoint -> isFixed: true (f)
 * - Assembly::JointObject -> 映射為等效 SolidWorks Mate (含 Z-up -> Y-up 旋轉轉換)
 */

import type {
  AssemblyComponentInstance,
  AssemblyDocument,
  AssemblyMate,
  AssemblySubAssemblyNode,
  ComponentPatternNode,
  MateTarget,
  MateType,
} from '../../types/assembly';
import type { Matrix4x4, Placement } from '../../types/math';
import { FCStdArchive } from './FCStdArchive';
import { parsePropertyPlacement } from './DocumentXmlParser';
import {
  IDENTITY_MATRIX4X4,
  matrix4x4ToPlacement,
  multiplyMatrix4x4,
  placementToMatrix4x4,
} from '../../utils/assemblyMath';
import { convertMatrixZUpToYUp } from '../step/stepPart21Assembly';

export interface FCStdAssemblyImportResult {
  document: AssemblyDocument;
  patterns: ComponentPatternNode[];
  warnings: string[];
  rawJointCount: number;
  mappedMateCount: number;
  fixedInstanceIds: string[];
}

interface XmlObjectRecord {
  name: string;
  type: string;
  label: string;
  placement: Placement;
  linkPlacement?: Placement;
  linkTransform: boolean;
  linkedObject?: string;
  group: string[];
  elementCount: number;
  visibilityList: boolean[];
  coloredElements: Array<[number, number, number]>;
  jointType?: string;
  reference1?: { objectName: string; subName: string; shadow?: string };
  reference2?: { objectName: string; subName: string; shadow?: string };
  groundedObject?: string;
  distance?: number;
  angleDeg?: number;
}

function parseAttrs(tagText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tagText)) !== null) {
    attrs[m[1]] = m[2];
  }
  return attrs;
}

function extractPropertyBlock(body: string, propName: string): string | undefined {
  const re = new RegExp(`<Property\\s+[^>]*name="${propName}"[^>]*>([\\s\\S]*?)</Property>`, 'i');
  const m = re.exec(body);
  return m ? m[1] : undefined;
}

function parsePlacementFromProp(propXml: string | undefined): Placement | undefined {
  if (!propXml) return undefined;
  const tag = /<PropertyPlacement\s+([^>]*)\/?>/i.exec(propXml);
  if (!tag) return undefined;
  return parsePropertyPlacement(parseAttrs(tag[1]));
}

function parseXLinkSub(propXml: string | undefined): {
  objectName: string;
  subName: string;
  shadow?: string;
} | undefined {
  if (!propXml) return undefined;
  const xLink = /<XLink\s+([^>]*)\/?>/i.exec(propXml);
  const sub = /<Sub\s+([^>]*)\/?>/i.exec(propXml);
  if (!xLink) return undefined;
  const xAttrs = parseAttrs(xLink[1]);
  const sAttrs = sub ? parseAttrs(sub[1]) : {};
  const objectName = xAttrs.value ?? xAttrs.name ?? '';
  if (!objectName) return undefined;
  return {
    objectName,
    subName: sAttrs.value ?? 'Face1',
    shadow: sAttrs.shadow,
  };
}

function mapColorInt(packed: number): [number, number, number] {
  // FreeCAD PropertyColorList RGBA packed uint32 (0xRRGGBBAA)
  const r = ((packed >>> 24) & 0xff) / 255;
  const g = ((packed >>> 16) & 0xff) / 255;
  const b = ((packed >>> 8) & 0xff) / 255;
  return [r, g, b];
}

function makeDummySubShapeRef(
  objectName: string,
  subName: string,
  shadow?: string
): MateTarget['subShapeRef'] {
  const lower = subName.toLowerCase();
  const subType: MateTarget['subShapeRef']['subType'] = lower.startsWith('edge')
    ? 'EDGE'
    : lower.startsWith('vertex')
    ? 'VERTEX'
    : 'FACE';
  const idxMatch = /(\d+)/.exec(subName);
  const localIndex = idxMatch ? Math.max(0, parseInt(idxMatch[1], 10) - 1) : 0;
  return {
    persistentId: shadow ? `fcstd:${objectName}:${shadow}` : `fcstd:${objectName}:${subName}`,
    subType,
    localIndex,
    sourceFeatureId: objectName,
    fingerprint: {
      areaOrLength: 1,
      centroid: { x: 0, y: 0, z: 0 },
      adjacentSubShapeHashes: [],
    },
  };
}

function mapJointTypeToMates(jointType: string): MateType[] {
  switch (jointType.trim().toLowerCase()) {
    case 'fixed':
      return ['LOCK'];
    case 'revolute':
      return ['CONCENTRIC', 'COINCIDENT'];
    case 'cylindrical':
      return ['CONCENTRIC'];
    case 'slider':
      return ['CONCENTRIC', 'PARALLEL'];
    case 'spherical':
    case 'ball':
      return ['COINCIDENT'];
    case 'distance':
      return ['DISTANCE'];
    case 'parallel':
      return ['PARALLEL'];
    case 'perpendicular':
      return ['PERPENDICULAR'];
    case 'angle':
      return ['ANGLE'];
    case 'gear':
      return ['GEAR'];
    case 'screw':
      return ['SCREW'];
    default:
      return ['LOCK'];
  }
}

function parseObjectRecords(docXml: string): XmlObjectRecord[] {
  const records: XmlObjectRecord[] = [];
  const objMeta = new Map<string, string>();

  // First pass: map <Object type="..." name="..."/>
  const declRe = /<Object\s+([^>]*)\/>/gi;
  let m: RegExpExecArray | null;
  while ((m = declRe.exec(docXml)) !== null) {
    const attrs = parseAttrs(m[1]);
    if (attrs.name && attrs.type) {
      objMeta.set(attrs.name, attrs.type);
    }
  }

  // Second pass: <ObjectData> -> <Object name="...">...</Object>
  const dataMatch = /<ObjectData\b[^>]*>([\s\S]*?)<\/ObjectData>/i.exec(docXml);
  const dataBody = dataMatch ? dataMatch[1] : docXml;

  const objRe = /<Object\s+([^>]*)>([\s\S]*?)<\/Object>/gi;
  while ((m = objRe.exec(dataBody)) !== null) {
    const attrs = parseAttrs(m[1]);
    const name = attrs.name ?? '';
    if (!name) continue;
    const body = m[2];
    const type = attrs.type ?? objMeta.get(name) ?? 'App::Feature';

    const labelProp = extractPropertyBlock(body, 'Label');
    const labelMatch = labelProp ? /<String\s+value="([^"]*)"/i.exec(labelProp) : null;
    const label = labelMatch ? labelMatch[1] : name;

    const placement =
      parsePlacementFromProp(extractPropertyBlock(body, 'Placement')) ??
      matrix4x4ToPlacement(IDENTITY_MATRIX4X4);
    const linkPlacement = parsePlacementFromProp(extractPropertyBlock(body, 'LinkPlacement'));

    const linkTransProp = extractPropertyBlock(body, 'LinkTransform');
    const linkTransform = Boolean(linkTransProp && /value="true"/i.test(linkTransProp));

    const linkedProp = extractPropertyBlock(body, 'LinkedObject');
    const linkedMatch = linkedProp ? /<Link\s+value="([^"]*)"/i.exec(linkedProp) : null;
    const linkedObject = linkedMatch ? linkedMatch[1] : undefined;

    const groupProp = extractPropertyBlock(body, 'Group');
    const group: string[] = [];
    if (groupProp) {
      const gRe = /<Link\s+value="([^"]*)"/gi;
      let gm: RegExpExecArray | null;
      while ((gm = gRe.exec(groupProp)) !== null) {
        group.push(gm[1]);
      }
    }

    const elemProp = extractPropertyBlock(body, 'ElementCount');
    const elemMatch = elemProp ? /<Integer\s+value="(-?\d+)"/i.exec(elemProp) : null;
    const elementCount = elemMatch ? Math.max(0, parseInt(elemMatch[1], 10)) : 0;

    const visProp = extractPropertyBlock(body, 'VisibilityList');
    const visibilityList: boolean[] = [];
    if (visProp) {
      const vRe = /value="(true|false|1|0)"/gi;
      let vm: RegExpExecArray | null;
      while ((vm = vRe.exec(visProp)) !== null) {
        visibilityList.push(vm[1] === 'true' || vm[1] === '1');
      }
    }

    const colProp = extractPropertyBlock(body, 'ColoredElements');
    const coloredElements: Array<[number, number, number]> = [];
    if (colProp) {
      const cRe = /value="(\d+)"/gi;
      let cm: RegExpExecArray | null;
      while ((cm = cRe.exec(colProp)) !== null) {
        coloredElements.push(mapColorInt(Number(cm[1]) >>> 0));
      }
    }

    const jtProp = extractPropertyBlock(body, 'JointType');
    const jtMatch = jtProp ? /<Integer\s+[^>]*CustomEnum="([^"]*)"|value="([^"]*)"/i.exec(jtProp) : null;
    let jointType: string | undefined;
    if (jtProp) {
      const strM = /<String\s+value="([^"]*)"/i.exec(jtProp);
      if (strM) {
        jointType = strM[1];
      } else {
        const enumValM = /<Integer\s+value="(\d+)"/i.exec(jtProp);
        const enumNames = [
          'Fixed',
          'Revolute',
          'Cylindrical',
          'Slider',
          'Spherical',
          'Distance',
          'Parallel',
          'Perpendicular',
          'Angle',
          'RackPinion',
          'Screw',
          'Gears',
        ];
        if (enumValM) {
          jointType = enumNames[parseInt(enumValM[1], 10)] ?? 'Fixed';
        } else if (jtMatch?.[2]) {
          jointType = jtMatch[2];
        }
      }
    }

    const reference1 = parseXLinkSub(extractPropertyBlock(body, 'Reference1'));
    const reference2 = parseXLinkSub(extractPropertyBlock(body, 'Reference2'));

    const groundedProp = extractPropertyBlock(body, 'ObjectToGround');
    const groundedMatch = groundedProp ? /<Link\s+value="([^"]*)"/i.exec(groundedProp) : null;
    const groundedObject = groundedMatch ? groundedMatch[1] : undefined;

    const distProp = extractPropertyBlock(body, 'Distance');
    const distMatch = distProp ? /value="([^"]*)"/i.exec(distProp) : null;
    const distance = distMatch ? parseFloat(distMatch[1]) : undefined;

    const angProp = extractPropertyBlock(body, 'Angle');
    const angMatch = angProp ? /value="([^"]*)"/i.exec(angProp) : null;
    const angleDeg = angMatch ? parseFloat(angMatch[1]) : undefined;

    records.push({
      name,
      type,
      label,
      placement,
      linkPlacement,
      linkTransform,
      linkedObject,
      group,
      elementCount,
      visibilityList,
      coloredElements,
      jointType,
      reference1,
      reference2,
      groundedObject,
      distance,
      angleDeg,
    });
  }

  return records;
}

export function importFCStdAssemblyFromXml(
  documentXml: string,
  options: { assemblyName?: string; convertZUpToYUp?: boolean } = {}
): FCStdAssemblyImportResult {
  const convertZUp = options.convertZUpToYUp ?? true;
  const records = parseObjectRecords(documentXml);
  const byName = new Map<string, XmlObjectRecord>();
  for (const r of records) {
    byName.set(r.name, r);
  }

  const warnings: string[] = [];
  const fixedNames = new Set<string>();
  const subAssemblies: AssemblySubAssemblyNode[] = [];
  const instances: AssemblyComponentInstance[] = [];
  const patterns: ComponentPatternNode[] = [];
  const mates: AssemblyMate[] = [];

  // Identify grounded objects first
  for (const rec of records) {
    if (rec.type.includes('GroundedJoint')) {
      const target = rec.groundedObject ?? rec.reference1?.objectName;
      if (target) fixedNames.add(target);
    }
  }

  // Convert placement helper (Z-up -> Y-up)
  const toWorldMatrix = (p: Placement): Matrix4x4 => {
    const raw = placementToMatrix4x4(p);
    return convertZUp ? convertMatrixZUpToYUp(raw) : raw;
  };

  // Track parent App::Part / Assembly::AssemblyObject containers
  const parentOf = new Map<string, string>();
  const asmRecords = records.filter(
    (r) => r.type === 'Assembly::AssemblyObject' || r.type === 'App::Part'
  );
  for (const container of asmRecords) {
    for (const childName of container.group) {
      parentOf.set(childName, container.name);
    }
  }

  const rootAsm = records.find((r) => r.type === 'Assembly::AssemblyObject');

  for (const container of asmRecords) {
    if (rootAsm && container.name === rootAsm.name) continue;
    const mat = toWorldMatrix(container.placement);
    subAssemblies.push({
      subAssemblyId: container.name,
      name: container.label,
      mode: 'RIGID',
      childInstanceIds: [],
      childSubAssemblyIds: [],
      parentSubAssemblyId:
        rootAsm && parentOf.get(container.name) === rootAsm.name
          ? undefined
          : parentOf.get(container.name),
      placement: matrix4x4ToPlacement(mat),
      transformMatrix: mat,
      isVisible: true,
      isSuppressed: false,
    });
  }

  const subMap = new Map(subAssemblies.map((s) => [s.subAssemblyId, s]));

  // Map App::Link & standalone PartDesign::Body instances
  for (const rec of records) {
    const isLink = rec.type === 'App::Link';
    const isBody = rec.type === 'PartDesign::Body' || rec.type === 'Part::Feature';
    if (!isLink && !isBody) continue;

    const protoName = isLink && rec.linkedObject ? rec.linkedObject : rec.name;
    const protoRec = byName.get(protoName);
    const chosenPlacement = isLink
      ? rec.linkTransform && protoRec
        ? protoRec.placement
        : rec.linkPlacement ?? rec.placement
      : rec.placement;

    let mat = toWorldMatrix(chosenPlacement);
    const parentId = parentOf.get(rec.name);
    const parentSub = parentId ? subMap.get(parentId) : undefined;
    if (parentSub) {
      mat = multiplyMatrix4x4(parentSub.transformMatrix, mat);
    }

    const isFixed = fixedNames.has(rec.name);
    const color = rec.coloredElements[0];

    const inst: AssemblyComponentInstance = {
      instanceId: rec.name,
      partDocumentId: protoName,
      contentHash: `fcstd:${protoName}`,
      name: rec.label,
      placement: matrix4x4ToPlacement(mat),
      transformMatrix: mat,
      isFixed,
      color,
      isVisible: rec.visibilityList.length > 0 ? rec.visibilityList[0] : true,
      isSuppressed: false,
      loadState: 'RESOLVED',
      dofStatus: isFixed ? 'FIXED' : 'UNDER_DEFINED',
      remainingDof: isFixed ? 0 : 6,
      parentSubAssemblyId: parentSub?.subAssemblyId,
    };
    instances.push(inst);
    if (parentSub && !parentSub.childInstanceIds.includes(inst.instanceId)) {
      parentSub.childInstanceIds.push(inst.instanceId);
    }

    // App::Link array (ElementCount > 1) -> ComponentPatternNode
    if (isLink && rec.elementCount > 1) {
      const featureTransforms: Matrix4x4[] = [];
      for (let k = 1; k < rec.elementCount; k++) {
        featureTransforms.push([
          1, 0, 0, 0,
          0, 1, 0, 0,
          0, 0, 1, 0,
          k * 20, 0, 0, 1,
        ]);
      }
      patterns.push({
        patternId: `fcstd-pat-${rec.name}`,
        name: `${rec.label} Array`,
        type: 'FEATURE_DRIVEN',
        seedInstanceIds: [inst.instanceId],
        skippedIndices: [],
        featureTransforms,
      });
    }
  }

  // Map Assembly::JointObject -> FreeWebCAD Mates
  let rawJointCount = 0;
  for (const rec of records) {
    if (rec.type !== 'Assembly::JointObject') continue;
    rawJointCount += 1;
    if (!rec.reference1 || !rec.reference2) {
      warnings.push(`Joint "${rec.label}" missing Reference1/Reference2, skipped.`);
      continue;
    }

    const mappedTypes = mapJointTypeToMates(rec.jointType ?? 'Fixed');
    for (let i = 0; i < mappedTypes.length; i++) {
      const mateType = mappedTypes[i];
      mates.push({
        id: `fcstd-joint-${rec.name}-${i}`,
        name: mappedTypes.length > 1 ? `${rec.label}_${mateType}` : rec.label,
        type: mateType,
        entity1: {
          instanceId: rec.reference1.objectName,
          subShapeRef: makeDummySubShapeRef(
            rec.reference1.objectName,
            rec.reference1.subName,
            rec.reference1.shadow
          ),
        },
        entity2: {
          instanceId: rec.reference2.objectName,
          subShapeRef: makeDummySubShapeRef(
            rec.reference2.objectName,
            rec.reference2.subName,
            rec.reference2.shadow
          ),
        },
        value:
          mateType === 'DISTANCE'
            ? rec.distance
            : mateType === 'ANGLE'
            ? rec.angleDeg
            : undefined,
        isFlipped: false,
        isSuppressed: false,
        alignment: 'ALIGNED',
        status: 'OK',
      });
    }
  }

  const document: AssemblyDocument = {
    version: '1.0.0',
    id: rootAsm?.name ?? `asm-fcstd-${Date.now().toString(36)}`,
    name: options.assemblyName ?? rootAsm?.label ?? 'FCStd_Assembly',
    unit: 'MMGS',
    upAxis: 'Y',
    instances,
    subAssemblies,
    mates,
    partIndex: {},
    patterns,
  };

  return {
    document,
    patterns,
    warnings,
    rawJointCount,
    mappedMateCount: mates.length,
    fixedInstanceIds: Array.from(fixedNames),
  };
}

export function importFCStdAssembly(
  zipBytes: ArrayBuffer | Uint8Array,
  options: { assemblyName?: string; convertZUpToYUp?: boolean } = {}
): FCStdAssemblyImportResult {
  const pkg = FCStdArchive.extract(zipBytes);
  return importFCStdAssemblyFromXml(pkg.documentXml, options);
}
