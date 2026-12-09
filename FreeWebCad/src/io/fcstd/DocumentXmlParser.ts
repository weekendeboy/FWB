/**
 * FreeCAD Document.xml 階層與幾何姿態解析器
 * File: FreeWebCad/src/io/fcstd/DocumentXmlParser.ts
 *
 * 依據 docs/ARCHITECTURE_MAPPING.md 第 3.1 節規範：
 * 解析 Document.xml 中的 App::Part / PartDesign::Body / Feature 階層鏈，
 * 精確提取 <PropertyPlacement> 標籤之 (Px, Py, Pz) 與四元數 (Q0, Q1, Q2, Q3)，
 * 構建 Placement 與 Matrix4x4，並關聯各形體 .brp 檔案。
 */

import { Placement, Vector3D, Quaternion, Matrix4x4 } from '../../types/math';
import { DocumentTree, PartBody } from '../../types/document';
import { FeatureNode, FeatureType } from '../../types/features';
import { getSketchPlaneFromId } from '../../utils/sketchPlaneMath';
import { ParsedGuiDocument } from './GuiXmlParser';

export interface ParsedFreeCADObject {
  name: string;
  type: string;
  id?: string;
  label: string;
  placement: Placement;
  transformMatrix: Matrix4x4;
  shapeFile?: string;
  tip?: string;
  group?: string[];
  baseFeature?: string;
  isVisible: boolean;
  properties: Record<string, unknown>;
}

export interface ParsedDocumentXml {
  name: string;
  schemaVersion?: string;
  objects: ParsedFreeCADObject[];
  parts: ParsedFreeCADObject[];
  bodies: ParsedFreeCADObject[];
  features: ParsedFreeCADObject[];
}

export interface SelectedBrepFile {
  fileKey: string;
  featureId: string;
  bytes: Uint8Array;
}

/**
 * 將四元數與位置轉換為 4x4 齊次幾何變換矩陣 (Col-Major 16 元素)
 * 100% 相容 Three.js Matrix4 與 OCCT gp_Trsf
 */
export function quaternionToMatrix4x4(pos: Vector3D, q: Quaternion): Matrix4x4 {
  const { x, y, z, w } = q;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  return [
    1 - (yy + zz), xy + wz,        xz - wy,        0,
    xy - wz,        1 - (xx + zz), yz + wx,        0,
    xz + wy,        yz - wx,        1 - (xx + yy), 0,
    pos.x,          pos.y,          pos.z,          1,
  ];
}

/**
 * 依據 FreeCAD PropertyGeo.cpp (Restore) 規範解析 PropertyPlacement
 * <PropertyPlacement Px="..." Py="..." Pz="..." Q0="..." Q1="..." Q2="..." Q3="..." A="..." Ox="..." Oy="..." Oz="..."/>
 */
export function parsePropertyPlacement(pAttrs: Record<string, string>): Placement {
  const rawPx = pAttrs['Px'] !== undefined ? parseFloat(pAttrs['Px']) : NaN;
  const rawPy = pAttrs['Py'] !== undefined ? parseFloat(pAttrs['Py']) : NaN;
  const rawPz = pAttrs['Pz'] !== undefined ? parseFloat(pAttrs['Pz']) : NaN;

  const px = Number.isFinite(rawPx) ? rawPx : 0;
  const py = Number.isFinite(rawPy) ? rawPy : 0;
  const pz = Number.isFinite(rawPz) ? rawPz : 0;

  const rawA = pAttrs['A'] !== undefined ? parseFloat(pAttrs['A']) : NaN;
  let q0 = 0;
  let q1 = 0;
  let q2 = 0;
  let q3 = 1;

  // 若存在屬性 A：旋轉以軸 (Ox, Oy, Oz) 與角度 A (radians) 為準
  if (Number.isFinite(rawA)) {
    const rawOx = pAttrs['Ox'] !== undefined ? parseFloat(pAttrs['Ox']) : NaN;
    const rawOy = pAttrs['Oy'] !== undefined ? parseFloat(pAttrs['Oy']) : NaN;
    const rawOz = pAttrs['Oz'] !== undefined ? parseFloat(pAttrs['Oz']) : NaN;

    const ox = Number.isFinite(rawOx) ? rawOx : 0;
    const oy = Number.isFinite(rawOy) ? rawOy : 0;
    const oz = Number.isFinite(rawOz) ? rawOz : 1;

    const axisLen = Math.hypot(ox, oy, oz);
    if (axisLen > 1e-9 && Math.abs(rawA) > 1e-12) {
      const halfAngle = rawA / 2;
      const sinHalf = Math.sin(halfAngle);
      const cosHalf = Math.cos(halfAngle);
      q0 = (ox / axisLen) * sinHalf;
      q1 = (oy / axisLen) * sinHalf;
      q2 = (oz / axisLen) * sinHalf;
      q3 = cosHalf;
    } else {
      q0 = 0;
      q1 = 0;
      q2 = 0;
      q3 = 1;
    }
  } else {
    // 否則使用四元數 Q0~Q3
    const rawQ0 = pAttrs['Q0'] !== undefined ? parseFloat(pAttrs['Q0']) : NaN;
    const rawQ1 = pAttrs['Q1'] !== undefined ? parseFloat(pAttrs['Q1']) : NaN;
    const rawQ2 = pAttrs['Q2'] !== undefined ? parseFloat(pAttrs['Q2']) : NaN;
    const rawQ3 = pAttrs['Q3'] !== undefined ? parseFloat(pAttrs['Q3']) : NaN;

    q0 = Number.isFinite(rawQ0) ? rawQ0 : 0;
    q1 = Number.isFinite(rawQ1) ? rawQ1 : 0;
    q2 = Number.isFinite(rawQ2) ? rawQ2 : 0;
    q3 = Number.isFinite(rawQ3) ? rawQ3 : 1;
  }

  // 單位化四元數
  const qLen = Math.hypot(q0, q1, q2, q3);
  if (qLen > 1e-9) {
    q0 /= qLen;
    q1 /= qLen;
    q2 /= qLen;
    q3 /= qLen;
  } else {
    q0 = 0;
    q1 = 0;
    q2 = 0;
    q3 = 1;
  }

  return {
    position: { x: px, y: py, z: pz },
    rotation: { x: q0, y: q1, z: q2, w: q3 },
  };
}

/**
 * 簡易而穩健的 XML 屬性提取器
 */
function parseAttributes(tagHeader: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(tagHeader)) !== null) {
    attrs[match[1]] = match[2] ?? match[3] ?? '';
  }
  return attrs;
}

export class DocumentXmlParser {
  /**
   * 解析 Document.xml 字串
   */
  public static parse(xmlContent: string): ParsedDocumentXml {
    // 取得 Document 基本屬性
    const docTagMatch = xmlContent.match(/<Document\s+([^>]+)>/i);
    const docAttrs = docTagMatch ? parseAttributes(docTagMatch[1]) : {};
    const schemaVersion = docAttrs['SchemaVersion'];

    // 尋找 Document 標籤的 Label 或名稱
    let docName = 'FreeCAD_Model';
    const docLabelMatch = xmlContent.match(/<Property\s+name="Label"[^>]*>[\s\S]*?<String\s+value="([^"]+)"/i);
    if (docLabelMatch && docLabelMatch[1]) {
      docName = docLabelMatch[1];
    }

    const objects: ParsedFreeCADObject[] = [];
    const parts: ParsedFreeCADObject[] = [];
    const bodies: ParsedFreeCADObject[] = [];
    const features: ParsedFreeCADObject[] = [];

    // 切割各個 <Object ...> ... </Object> 區塊
    const objectRegex = /<Object\s+([^>]+)>([\s\S]*?)<\/Object>/gi;
    let objMatch: RegExpExecArray | null;

    while ((objMatch = objectRegex.exec(xmlContent)) !== null) {
      const objAttrs = parseAttributes(objMatch[1]);
      const bodyXml = objMatch[2];

      const type = objAttrs['type'] || '';
      const name = objAttrs['name'] || '';
      const id = objAttrs['id'];

      // 提取 Label
      let label = name;
      const labelMatch = bodyXml.match(/<Property\s+name="Label"[^>]*>[\s\S]*?<String\s+value="([^"]+)"/i);
      if (labelMatch && labelMatch[1]) {
        label = labelMatch[1];
      }

      // 提取 Placement (依據 PropertyGeo.cpp 還原規則)
      let placement: Placement = {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      };

      const placementMatch = bodyXml.match(/<PropertyPlacement\s+([^>]+)\/?>/i);
      if (placementMatch) {
        const pAttrs = parseAttributes(placementMatch[1]);
        placement = parsePropertyPlacement(pAttrs);
      }

      const transformMatrix = quaternionToMatrix4x4(placement.position, placement.rotation);

      // 提取關聯之 Shape .brp 檔案名稱
      let shapeFile: string | undefined;
      const shapeMatch = bodyXml.match(/<Property\s+name="Shape"[^>]*>[\s\S]*?<Part\s+file="([^"]+)"/i);
      if (shapeMatch && shapeMatch[1]) {
        shapeFile = shapeMatch[1];
      }

      // 提取 Tip (PartDesign::Body 頂端特徵)
      let tip: string | undefined;
      const tipMatch = bodyXml.match(/<Property\s+name="Tip"[^>]*>[\s\S]*?<Link\s+value="([^"]+)"/i);
      if (tipMatch && tipMatch[1]) {
        tip = tipMatch[1];
      }

      // 提取 BaseFeature
      let baseFeature: string | undefined;
      const baseMatch = bodyXml.match(/<Property\s+name="BaseFeature"[^>]*>[\s\S]*?<Link\s+value="([^"]+)"/i);
      if (baseMatch && baseMatch[1]) {
        baseFeature = baseMatch[1];
      }

      // 提取 Group (成員列表)
      let group: string[] | undefined;
      const groupMatch = bodyXml.match(/<Property\s+name="Group"[^>]*>[\s\S]*?<LinkList[^>]*>([\s\S]*?)<\/LinkList>/i);
      if (groupMatch && groupMatch[1]) {
        group = [];
        const linkRegex = /<Link\s+value="([^"]+)"/gi;
        let lk: RegExpExecArray | null;
        while ((lk = linkRegex.exec(groupMatch[1])) !== null) {
          group.push(lk[1]);
        }
      }

      // 提取 Visibility
      let isVisible = true;
      const visMatch = bodyXml.match(/<Property\s+name="Visibility"[^>]*>[\s\S]*?<Bool\s+value="([^"]+)"/i);
      if (visMatch && visMatch[1].toLowerCase() === 'false') {
        isVisible = false;
      }

      const parsedObj: ParsedFreeCADObject = {
        name,
        type,
        id,
        label,
        placement,
        transformMatrix,
        shapeFile,
        tip,
        group,
        baseFeature,
        isVisible,
        properties: objAttrs,
      };

      objects.push(parsedObj);

      // 分類歸檔
      if (type.includes('PartDesign::Body')) {
        bodies.push(parsedObj);
      } else if (type.includes('App::Part')) {
        parts.push(parsedObj);
      } else {
        features.push(parsedObj);
      }
    }

    return {
      name: docName,
      schemaVersion,
      objects,
      parts,
      bodies,
      features,
    };
  }

  /**
   * 轉換 ParsedDocumentXml 為系統原生 DocumentTree 資料結構
   */
  public static buildDocumentTree(
    parsed: ParsedDocumentXml,
    parsedGui?: ParsedGuiDocument
  ): DocumentTree {
    const bodies: PartBody[] = [];

    // 若具有明確的 PartDesign::Body
    if (parsed.bodies.length > 0) {
      for (const b of parsed.bodies) {
        const bodyFeatures: FeatureNode[] = [];
        const memberNames = new Set(b.group || []);

        for (const feat of parsed.features) {
          if (memberNames.has(feat.name) || feat.baseFeature === b.name) {
            bodyFeatures.push(DocumentXmlParser.mapToFeatureNode(feat, parsedGui));
          }
        }

        // 若 Group 未列出但特徵清單不為空且無其他 Body
        if (bodyFeatures.length === 0 && parsed.bodies.length === 1) {
          for (const feat of parsed.features) {
            bodyFeatures.push(DocumentXmlParser.mapToFeatureNode(feat, parsedGui));
          }
        }

        bodies.push({
          id: b.name || `body-${Date.now()}`,
          name: b.label || b.name || '實體 (Body)',
          placement: b.placement,
          tipFeatureId: b.tip || (bodyFeatures.length > 0 ? bodyFeatures[bodyFeatures.length - 1].id : null),
          features: bodyFeatures,
        });
      }
    } else {
      // 容錯回退：無明確 Body 時建立預設 Body 納入所有物件
      const bodyFeatures: FeatureNode[] = parsed.features.map((f) =>
        DocumentXmlParser.mapToFeatureNode(f, parsedGui)
      );

      bodies.push({
        id: 'body-main',
        name: parsed.name || '實體 (Body)',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: bodyFeatures.length > 0 ? bodyFeatures[bodyFeatures.length - 1].id : null,
        features: bodyFeatures,
      });
    }

    return {
      id: `doc-${Date.now()}`,
      name: parsed.name || 'FreeCAD_Model',
      unit: 'MMGS',
      bodies,
      activeBodyId: bodies[0]?.id || 'body-main',
      rollbackIndex: -1,
    };
  }

  /**
   * 依據 DocumentXml 拓撲階層與 Tip 規則，精準挑選應載入的 .brp 檔案
   * 排除 PartDesign::Body 內部的中間子特徵 .brp，避免產生重疊雙影 (ghost shadows)
   */
  public static selectBrepFilesToLoad(
    parsed: ParsedDocumentXml,
    brepFiles: Record<string, Uint8Array>
  ): SelectedBrepFile[] {
    const selected: SelectedBrepFile[] = [];
    const availableKeys = Object.keys(brepFiles).filter((k) => !k.includes('/'));
    if (availableKeys.length === 0) return selected;

    // 建立所有 Body 內包含的非 Tip 特徵名稱集合 (也就是 intermediate sub-features)
    const subFeatureNames = new Set<string>();

    for (const body of parsed.bodies) {
      const tipName = body.tip;
      const groupNames = body.group || [];

      // 若 Body 本身已有 shapeFile，則其內部所有 member 都是中間特徵
      if (body.shapeFile) {
        for (const memberName of groupNames) {
          subFeatureNames.add(memberName);
        }
      } else if (tipName) {
        // 若有明確指定 tip，則 group 內除 tip 之外的所有 member 都是中間特徵
        for (const memberName of groupNames) {
          if (memberName !== tipName) {
            subFeatureNames.add(memberName);
          }
        }
      } else if (groupNames.length > 0) {
        // 若無明確 tip，預設最後一個產生形體的特徵為 tip，其餘為中間特徵
        let foundTip = false;
        for (let i = groupNames.length - 1; i >= 0; i--) {
          const mName = groupNames[i];
          const hasShape = availableKeys.some(
            (k) => k === `${mName}.brp` || parsed.objects.find((o) => o.name === mName)?.shapeFile === k
          );
          if (hasShape && !foundTip) {
            foundTip = true;
          } else if (hasShape) {
            subFeatureNames.add(mName);
          }
        }
      }
    }

    for (const key of availableKeys) {
      const cleanKey = key.replace(/\.brp$/i, '');
      const matchFeat = parsed.objects.find(
        (obj) => obj.shapeFile === key || obj.name === cleanKey
      );
      const featureId = matchFeat ? matchFeat.name : cleanKey;

      if (subFeatureNames.has(featureId)) {
        continue;
      }

      selected.push({
        fileKey: key,
        featureId,
        bytes: brepFiles[key],
      });
    }

    return selected;
  }

  /**
   * 將 ParsedFreeCADObject 映射至 FeatureNode
   */
  private static mapToFeatureNode(
    obj: ParsedFreeCADObject,
    parsedGui?: ParsedGuiDocument
  ): FeatureNode {
    const guiProp = parsedGui?.viewProviders[obj.name];
    const isVisible = guiProp?.isVisible !== undefined ? guiProp.isVisible : obj.isVisible;

    let featureType: FeatureType = 'PAD';
    const lowerType = obj.type.toLowerCase();

    if (lowerType.includes('pad') || lowerType.includes('extrude')) {
      featureType = 'PAD';
    } else if (lowerType.includes('pocket') || lowerType.includes('cut')) {
      featureType = 'POCKET';
    } else if (lowerType.includes('revol') || lowerType.includes('revolution')) {
      featureType = 'REVOLVE';
    } else if (lowerType.includes('groove')) {
      featureType = 'GROOVE';
    } else if (lowerType.includes('fillet')) {
      featureType = 'FILLET';
    } else if (lowerType.includes('chamfer')) {
      featureType = 'CHAMFER';
    } else if (lowerType.includes('shell') || lowerType.includes('thick')) {
      featureType = 'THICK_SOLID';
    } else if (lowerType.includes('sketch')) {
      featureType = 'SKETCH';
    } else if (lowerType.includes('datumplane') || lowerType.includes('plane')) {
      featureType = 'DATUM_PLANE';
    } else if (lowerType.includes('linearpattern')) {
      featureType = 'LINEAR_PATTERN';
    } else if (lowerType.includes('polarpattern') || lowerType.includes('circularpattern')) {
      featureType = 'CIRCULAR_PATTERN';
    } else if (lowerType.includes('mirrored')) {
      featureType = 'MIRRORED';
    }

    // 針對基礎特徵建立預設節點
    const baseNode = {
      id: obj.name,
      name: obj.label || obj.name,
      type: featureType,
      isVisible,
      isSuppressed: false,
      shapeFile: obj.shapeFile,
    };

    switch (featureType) {
      case 'DATUM_PLANE':
        return {
          ...baseNode,
          type: 'DATUM_PLANE',
          placement: obj.placement,
          offsetDistance: 0,
        };
      case 'SKETCH':
        return {
          ...baseNode,
          type: 'SKETCH',
          supportPlaneId: 'plane-front',
          plane: getSketchPlaneFromId('plane-front'),
          entities: {},
          constraints: {},
        };
      case 'POCKET':
        return {
          ...baseNode,
          type: 'POCKET',
          sketchId: '',
          depth: 10,
          isThroughAll: false,
          isReversed: false,
        };
      case 'REVOLVE':
        return {
          ...baseNode,
          type: 'REVOLVE',
          sketchId: '',
          axisRef: '',
          angle: 360,
          isReversed: false,
        };
      case 'GROOVE':
        return {
          ...baseNode,
          type: 'GROOVE',
          sketchId: '',
          axisRef: '',
          angle: 360,
          isReversed: false,
        };
      case 'FILLET':
        return {
          ...baseNode,
          type: 'FILLET',
          radius: 2,
          targetEdges: [],
        };
      case 'CHAMFER':
        return {
          ...baseNode,
          type: 'CHAMFER',
          distance: 1,
          targetEdges: [],
        };
      case 'THICK_SOLID':
        return {
          ...baseNode,
          type: 'THICK_SOLID',
          thickness: 1,
          openingFaces: [],
        };
      case 'LINEAR_PATTERN':
        return {
          ...baseNode,
          type: 'LINEAR_PATTERN',
          sourceFeatureIds: [],
          direction: { x: 1, y: 0, z: 0 },
          count: 2,
          spacing: 10,
        };
      case 'CIRCULAR_PATTERN':
        return {
          ...baseNode,
          type: 'CIRCULAR_PATTERN',
          sourceFeatureIds: [],
          axisRef: '',
          count: 4,
          totalAngle: 360,
          isEqualSpacing: true,
        };
      case 'MIRRORED':
        return {
          ...baseNode,
          type: 'MIRRORED',
          sourceFeatureIds: [],
          mirrorPlaneRef: 'plane-front',
        };
      case 'PAD':
      default:
        return {
          ...baseNode,
          type: 'PAD',
          sketchId: '',
          depth: 10,
          isSymmetric: false,
          isReversed: false,
        };
    }
  }
}
