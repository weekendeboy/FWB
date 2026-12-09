import { describe, it, expect } from 'vitest';
import * as fflate from 'fflate';
import { FCStdArchive } from '../fcstd/FCStdArchive';
import { DocumentXmlParser, quaternionToMatrix4x4, parsePropertyPlacement } from '../fcstd/DocumentXmlParser';
import { GuiXmlParser } from '../fcstd/GuiXmlParser';
import * as THREE from 'three';

describe('FCStdArchive & XML Parser Protocol', () => {
  const sampleDocumentXml = `<?xml version="1.0" encoding="utf-8"?>
<Document SchemaVersion="4" ProgramVersion="0.21.0">
  <Properties Count="2">
    <Property name="Label" type="App::PropertyString">
      <String value="MotorMount"/>
    </Property>
    <Property name="Author" type="App::PropertyString">
      <String value="EngineerA"/>
    </Property>
  </Properties>
  <Objects Count="3">
    <Object type="PartDesign::Body" name="Body001" id="1">
      <Properties Count="3">
        <Property name="Label" type="App::PropertyString">
          <String value="BaseBody"/>
        </Property>
        <Property name="Tip" type="App::PropertyLink">
          <Link value="Pad001"/>
        </Property>
        <Property name="Group" type="App::PropertyLinkList">
          <LinkList count="2">
            <Link value="Sketch001"/>
            <Link value="Pad001"/>
          </LinkList>
        </Property>
      </Properties>
    </Object>
    <Object type="Sketcher::SketchObject" name="Sketch001" id="2">
      <Properties Count="1">
        <Property name="Label" type="App::PropertyString">
          <String value="ProfileSketch"/>
        </Property>
      </Properties>
    </Object>
    <Object type="PartDesign::Pad" name="Pad001" id="3">
      <Properties Count="3">
        <Property name="Label" type="App::PropertyString">
          <String value="BasePad"/>
        </Property>
        <Property name="Shape" type="Part::PropertyPartShape">
          <Part file="Pad001.brp"/>
        </Property>
        <Property name="Placement" type="App::PropertyPlacement">
          <PropertyPlacement Px="12.5" Py="-5.0" Pz="30.0" Q0="0.0" Q1="0.70710678" Q2="0.0" Q3="0.70710678" A="1.570796" Ox="0" Oy="1" Oz="0"/>
        </Property>
      </Properties>
    </Object>
  </Objects>
</Document>`;

  const sampleGuiXml = `<?xml version="1.0" encoding="utf-8"?>
<Document SchemaVersion="1">
  <ViewProvider name="Pad001">
    <Properties Count="3">
      <Property name="ShapeColor" type="App::PropertyColor">
        <PropertyColor value="3368703999"/>
      </Property>
      <Property name="Transparency" type="App::PropertyPercent">
        <Integer value="20"/>
      </Property>
      <Property name="Visibility" type="App::PropertyBool">
        <Bool value="true"/>
      </Property>
    </Properties>
  </ViewProvider>
</Document>`;

  it('unpacks ZIP archive, extracts Document.xml, GuiDocument.xml, and .brp streams', () => {
    // 建立模擬的 ZIP 檔案
    const dummyBrep = new Uint8Array([66, 82, 69, 80, 49, 48]); // "BREP10"
    const zipped = fflate.zipSync({
      'Document.xml': fflate.strToU8(sampleDocumentXml),
      'GuiDocument.xml': fflate.strToU8(sampleGuiXml),
      'Pad001.brp': dummyBrep,
    });

    const pkg = FCStdArchive.extract(zipped);
    expect(pkg.documentXml).toContain('MotorMount');
    expect(pkg.guiDocumentXml).toContain('ShapeColor');
    expect(pkg.brepFiles['Pad001.brp']).toBeDefined();
    expect(pkg.brepFiles['Pad001.brp']).toEqual(dummyBrep);
    expect(pkg.fileList).toContain('Document.xml');
  });

  it('throws descriptive error if Document.xml is missing from archive', () => {
    const invalidZip = fflate.zipSync({
      'SomeOtherFile.txt': fflate.strToU8('hello'),
    });

    expect(() => FCStdArchive.extract(invalidZip)).toThrow('.FCStd 封裝缺少核心 Document.xml');
  });

  it('parses Document.xml, correctly extracting Placement (Px, Py, Pz) and Quaternion (Q0..Q3)', () => {
    const parsed = DocumentXmlParser.parse(sampleDocumentXml);

    expect(parsed.name).toBe('MotorMount');
    expect(parsed.bodies.length).toBe(1);
    expect(parsed.features.length).toBe(2);

    const padFeat = parsed.features.find((f) => f.name === 'Pad001');
    expect(padFeat).toBeDefined();
    expect(padFeat?.shapeFile).toBe('Pad001.brp');
    expect(padFeat?.placement.position).toEqual({ x: 12.5, y: -5.0, z: 30.0 });

    // 四元數檢驗 (Q0, Q1, Q2, Q3) -> (x, y, z, w)
    expect(padFeat?.placement.rotation.x).toBeCloseTo(0.0);
    expect(padFeat?.placement.rotation.y).toBeCloseTo(0.70710678);
    expect(padFeat?.placement.rotation.z).toBeCloseTo(0.0);
    expect(padFeat?.placement.rotation.w).toBeCloseTo(0.70710678);
  });

  it('verifies quaternionToMatrix4x4 strictly aligns with Three.js Object3D quaternion matrix', () => {
    const pos = { x: 10, y: 20, z: 30 };
    const quat = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 };

    const customMatrix = quaternionToMatrix4x4(pos, quat);

    // 以 Three.js 獨立計算矩陣對齊檢驗
    const threeObj = new THREE.Object3D();
    threeObj.position.set(pos.x, pos.y, pos.z);
    threeObj.quaternion.set(quat.x, quat.y, quat.z, quat.w);
    threeObj.updateMatrix();

    const threeElements = Array.from(threeObj.matrix.elements);

    // 逐元素比對 16 數值 (Col-Major)
    for (let i = 0; i < 16; i++) {
      expect(customMatrix[i]).toBeCloseTo(threeElements[i], 5);
    }
  });

  it('parses GuiDocument.xml for color, transparency and visibility', () => {
    const parsedGui = GuiXmlParser.parse(sampleGuiXml);
    const padVisual = parsedGui.viewProviders['Pad001'];

    expect(padVisual).toBeDefined();
    expect(padVisual.isVisible).toBe(true);
    expect(padVisual.transparency).toBe(20);
    expect(padVisual.alpha).toBeCloseTo(0.8);
    expect(padVisual.color).toBeDefined();
    // 3368703999: (3368703999 >>> 24) = 200, (>>>16) = 200, (>>>8) = 200
    expect(padVisual.color?.[0]).toBeCloseTo(200 / 255);
  });

  it('builds full DocumentTree from parsed Document and Gui XML', () => {
    const parsedDoc = DocumentXmlParser.parse(sampleDocumentXml);
    const parsedGui = GuiXmlParser.parse(sampleGuiXml);

    const docTree = DocumentXmlParser.buildDocumentTree(parsedDoc, parsedGui);

    expect(docTree.name).toBe('MotorMount');
    expect(docTree.bodies.length).toBe(1);
    expect(docTree.bodies[0].name).toBe('BaseBody');
    expect(docTree.bodies[0].tipFeatureId).toBe('Pad001');
    expect(docTree.bodies[0].features.length).toBe(2);

    const padNode = docTree.bodies[0].features.find((f) => f.id === 'Pad001');
    expect(padNode?.type).toBe('PAD');
    expect(padNode?.isVisible).toBe(true);
  });

  describe('PropertyPlacement Restoration Rules (PropertyGeo.cpp L843-L890)', () => {
    function applyMatrix(mat: ReturnType<typeof quaternionToMatrix4x4>, p: [number, number, number]): [number, number, number] {
      return [
        mat[0] * p[0] + mat[4] * p[1] + mat[8] * p[2] + mat[12],
        mat[1] * p[0] + mat[5] * p[1] + mat[9] * p[2] + mat[13],
        mat[2] * p[0] + mat[6] * p[1] + mat[10] * p[2] + mat[14],
      ];
    }

    it('handles Identity placement correctly', () => {
      const p = parsePropertyPlacement({ Px: '0', Py: '0', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' });
      expect(p.position).toEqual({ x: 0, y: 0, z: 0 });
      expect(p.rotation.x).toBeCloseTo(0);
      expect(p.rotation.y).toBeCloseTo(0);
      expect(p.rotation.z).toBeCloseTo(0);
      expect(p.rotation.w).toBeCloseTo(1);

      const mat = quaternionToMatrix4x4(p.position, p.rotation);
      const res = applyMatrix(mat, [1, 0, 0]);
      expect(res[0]).toBeCloseTo(1);
      expect(res[1]).toBeCloseTo(0);
      expect(res[2]).toBeCloseTo(0);
    });

    it('handles 90 deg rotation around Z axis', () => {
      // Q0=0, Q1=0, Q2=sin(pi/4)=0.70710678, Q3=cos(pi/4)=0.70710678
      const p = parsePropertyPlacement({
        Px: '0',
        Py: '0',
        Pz: '0',
        Q0: '0',
        Q1: '0',
        Q2: '0.70710678',
        Q3: '0.70710678',
      });
      const mat = quaternionToMatrix4x4(p.position, p.rotation);
      // (1, 0, 0) rotated 90 deg around Z becomes (0, 1, 0)
      const res = applyMatrix(mat, [1, 0, 0]);
      expect(res[0]).toBeCloseTo(0);
      expect(res[1]).toBeCloseTo(1);
      expect(res[2]).toBeCloseTo(0);
    });

    it('handles 180 deg rotation around X axis with Q3="0" without replacing with 1', () => {
      // 180 deg around X: q = (1, 0, 0, 0)
      const p = parsePropertyPlacement({
        Px: '5',
        Py: '10',
        Pz: '15',
        Q0: '1',
        Q1: '0',
        Q2: '0',
        Q3: '0',
      });
      // Q3 must remain 0 and not be replaced by 1!
      expect(p.rotation.x).toBeCloseTo(1);
      expect(p.rotation.y).toBeCloseTo(0);
      expect(p.rotation.z).toBeCloseTo(0);
      expect(p.rotation.w).toBeCloseTo(0);

      const mat = quaternionToMatrix4x4(p.position, p.rotation);
      // (0, 1, 0) rotated 180 deg around X becomes (0, -1, 0) + position
      const res = applyMatrix(mat, [0, 1, 0]);
      expect(res[0]).toBeCloseTo(5);
      expect(res[1]).toBeCloseTo(10 - 1);
      expect(res[2]).toBeCloseTo(15);
    });

    it('handles legacy axis-angle format (A, Ox, Oy, Oz)', () => {
      // 90 deg (pi/2 rad = 1.57079632679) around Y axis (0, 1, 0)
      const p = parsePropertyPlacement({
        Px: '0',
        Py: '0',
        Pz: '0',
        A: '1.57079632679',
        Ox: '0',
        Oy: '1',
        Oz: '0',
      });
      expect(p.rotation.x).toBeCloseTo(0);
      expect(p.rotation.y).toBeCloseTo(Math.SQRT1_2);
      expect(p.rotation.z).toBeCloseTo(0);
      expect(p.rotation.w).toBeCloseTo(Math.SQRT1_2);

      const mat = quaternionToMatrix4x4(p.position, p.rotation);
      // (1, 0, 0) rotated 90 deg around +Y becomes (0, 0, -1)
      const res = applyMatrix(mat, [1, 0, 0]);
      expect(res[0]).toBeCloseTo(0);
      expect(res[1]).toBeCloseTo(0);
      expect(res[2]).toBeCloseTo(-1);
    });

    it('prioritizes A/Ox/Oy/Oz when both Q and A are present (C++ Restore rule)', () => {
      // Q specifies identity, but A specifies 180 deg (pi rad = 3.14159265359) around Z
      const p = parsePropertyPlacement({
        Px: '0',
        Py: '0',
        Pz: '0',
        Q0: '0',
        Q1: '0',
        Q2: '0',
        Q3: '1',
        A: '3.14159265359',
        Ox: '0',
        Oy: '0',
        Oz: '1',
      });
      // Rotation around Z by 180 deg: q = (0, 0, 1, 0)
      expect(p.rotation.z).toBeCloseTo(1);
      expect(p.rotation.w).toBeCloseTo(0);

      const mat = quaternionToMatrix4x4(p.position, p.rotation);
      const res = applyMatrix(mat, [1, 0, 0]);
      expect(res[0]).toBeCloseTo(-1);
      expect(res[1]).toBeCloseTo(0);
      expect(res[2]).toBeCloseTo(0);
    });
  });

  describe('selectBrepFilesToLoad (Deduplication of Intermediate Sub-Features)', () => {
    it('selects only Body Tip shape and excludes intermediate sub-feature shapes', () => {
      const docWithSubfeatures = `<?xml version="1.0" encoding="utf-8"?>
<Document SchemaVersion="4">
  <Objects Count="3">
    <Object type="PartDesign::Body" name="Body" id="1">
      <Properties Count="2">
        <Property name="Tip" type="App::PropertyLink">
          <Link value="Pad002"/>
        </Property>
        <Property name="Group" type="App::PropertyLinkList">
          <LinkList count="2">
            <Link value="Pad001"/>
            <Link value="Pad002"/>
          </LinkList>
        </Property>
      </Properties>
    </Object>
    <Object type="PartDesign::Pad" name="Pad001" id="2">
      <Properties Count="1">
        <Property name="Shape" type="Part::PropertyPartShape"><Part file="Pad001.brp"/></Property>
      </Properties>
    </Object>
    <Object type="PartDesign::Pad" name="Pad002" id="3">
      <Properties Count="1">
        <Property name="Shape" type="Part::PropertyPartShape"><Part file="Pad002.brp"/></Property>
      </Properties>
    </Object>
  </Objects>
</Document>`;

      const parsed = DocumentXmlParser.parse(docWithSubfeatures);
      const brepFiles: Record<string, Uint8Array> = {
        'Pad001.brp': new Uint8Array([1]),
        'Pad002.brp': new Uint8Array([2]),
      };

      const selected = DocumentXmlParser.selectBrepFilesToLoad(parsed, brepFiles);
      expect(selected.length).toBe(1);
      expect(selected[0].featureId).toBe('Pad002');
      expect(selected[0].fileKey).toBe('Pad002.brp');
    });

    it('retains standalone top-level features while filtering body sub-features', () => {
      const docWithStandalone = `<?xml version="1.0" encoding="utf-8"?>
<Document SchemaVersion="4">
  <Objects Count="3">
    <Object type="PartDesign::Body" name="Body" id="1">
      <Properties Count="2">
        <Property name="Tip" type="App::PropertyLink"><Link value="Pad001"/></Property>
        <Property name="Group" type="App::PropertyLinkList">
          <LinkList count="1"><Link value="Pad001"/></LinkList>
        </Property>
      </Properties>
    </Object>
    <Object type="PartDesign::Pad" name="Pad001" id="2">
      <Properties Count="1">
        <Property name="Shape" type="Part::PropertyPartShape"><Part file="Pad001.brp"/></Property>
      </Properties>
    </Object>
    <Object type="Part::Box" name="StandaloneBox" id="3">
      <Properties Count="1">
        <Property name="Shape" type="Part::PropertyPartShape"><Part file="StandaloneBox.brp"/></Property>
      </Properties>
    </Object>
  </Objects>
</Document>`;

      const parsed = DocumentXmlParser.parse(docWithStandalone);
      const brepFiles: Record<string, Uint8Array> = {
        'Pad001.brp': new Uint8Array([1]),
        'StandaloneBox.brp': new Uint8Array([2]),
      };

      const selected = DocumentXmlParser.selectBrepFilesToLoad(parsed, brepFiles);
      expect(selected.length).toBe(2);
      expect(selected.map((s) => s.featureId).sort()).toEqual(['Pad001', 'StandaloneBox']);
    });
  });
});
