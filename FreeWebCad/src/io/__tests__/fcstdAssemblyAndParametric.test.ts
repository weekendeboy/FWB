import { describe, it, expect } from 'vitest';
import * as fflate from 'fflate';
import {
  buildStepPart21AssemblyText,
  parseStepPart21Assembly,
  type StepP21ExportNode,
} from '../step/stepPart21Assembly';
import { importFCStdAssembly } from '../fcstd/FCStdAssemblyImporter';
import { mapFreeCADObjectsToDocument } from '../fcstd/ParametricMapper';
import type { ParsedFreeCADObject } from '../fcstd/DocumentXmlParser';
import { IDENTITY_MATRIX4X4, IDENTITY_PLACEMENT, placementToMatrix4x4 } from '../../utils/assemblyMath';

describe('Task 4.13 & 4.14: STEP Part 21 Assembly, FCStd Assembly Importer & ParametricMapper', () => {
  it('round-trips multi-level colored AP214/AP242 STEP assemblies and rejects non-rigid matrices', () => {
    const matA = placementToMatrix4x4({
      position: { x: 25, y: 10, z: -5 },
      rotation: IDENTITY_PLACEMENT.rotation,
    });
    const matB = placementToMatrix4x4({
      position: { x: -12, y: 0, z: 30 },
      rotation: IDENTITY_PLACEMENT.rotation,
    });

    const stepText = buildStepPart21AssemblyText({
      assemblyName: 'GearboxAsm',
      schema: 'AP242',
      convertYUpToZUp: true,
      prototypes: [
        { key: 'proto-plate', name: 'BasePlate', color: [0.2, 0.4, 0.8] },
        { key: 'proto-pin', name: 'Pin', color: [0.8, 0.2, 0.2] },
      ],
      nodes: [
        { id: 'inst-1', name: 'Base_1', prototypeKey: 'proto-plate', transformMatrix: matA, isAssembly: false },
        { id: 'inst-2', name: 'Pin_1', prototypeKey: 'proto-pin', transformMatrix: matB, color: [0.1, 0.9, 0.3], isAssembly: false },
      ],
    });

    expect(stepText).toContain('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING');
    const parsed = parseStepPart21Assembly(stepText, { convertZUpToYUp: true });
    expect(parsed.instances.length).toBe(2);
    expect(parsed.instances[0].worldMatrix[12]).toBeCloseTo(25, 4);
    expect(parsed.instances[0].worldMatrix[13]).toBeCloseTo(10, 4);
    expect(parsed.instances[0].worldMatrix[14]).toBeCloseTo(-5, 4);
    // Instance override color wins over prototype color
    expect(parsed.instances[1].color?.[1]).toBeCloseTo(0.9, 3);

    // Reject mirrored / scaled matrix (det = -1)
    expect(() =>
      buildStepPart21AssemblyText({
        assemblyName: 'Bad',
        schema: 'AP214',
        prototypes: [{ key: 'p', name: 'P' }],
        nodes: [
          {
            id: 'bad',
            name: 'Bad',
            prototypeKey: 'p',
            isAssembly: false,
            transformMatrix: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          },
        ],
      })
    ).toThrow(/det\(R\)/);
  });

  it('synthesizes 1,000-component STEP assembly in < 1000 ms', () => {
    const nodes: StepP21ExportNode[] = [];
    for (let i = 0; i < 1000; i++) {
      nodes.push({
        id: `n_${i}`,
        name: `Bolt_${i}`,
        prototypeKey: 'bolt',
        isAssembly: false,
        transformMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i * 5, 0, 0, 1],
      });
    }
    const t0 = performance.now();
    const stepText = buildStepPart21AssemblyText({
      assemblyName: 'Stress1000',
      schema: 'AP214',
      prototypes: [{ key: 'bolt', name: 'Bolt', color: [0.5, 0.5, 0.5] }],
      nodes,
    });
    const elapsedMs = performance.now() - t0;
    expect(stepText.length).toBeGreaterThan(50000);
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('imports FreeCAD .FCStd AssemblyObject / App::Link / GroundedJoint / JointObject with Z-up->Y-up', () => {
    const xml = `<?xml version='1.0' encoding='utf-8'?>
<Document SchemaVersion="4">
  <Objects Count="6">
    <Object type="Assembly::AssemblyObject" name="Assembly" />
    <Object type="App::Link" name="BaseLink" />
    <Object type="App::Link" name="ArmLink" />
    <Object type="Assembly::GroundedJoint" name="Ground1" />
    <Object type="Assembly::JointObject" name="JointRev" />
  </Objects>
  <ObjectData Count="5">
    <Object name="Assembly" type="Assembly::AssemblyObject">
      <Properties>
        <Property name="Label"><String value="RobotArm"/></Property>
        <Property name="Group"><LinkList count="2"><Link value="BaseLink"/><Link value="ArmLink"/></LinkList></Property>
      </Properties>
    </Object>
    <Object name="BaseLink" type="App::Link">
      <Properties>
        <Property name="Label"><String value="Base"/></Property>
        <Property name="LinkedObject"><Link value="BaseBody"/></Property>
        <Property name="Placement"><PropertyPlacement Px="0" Py="0" Pz="0" Q0="0" Q1="0" Q2="0" Q3="1"/></Property>
      </Properties>
    </Object>
    <Object name="ArmLink" type="App::Link">
      <Properties>
        <Property name="Label"><String value="Arm"/></Property>
        <Property name="LinkedObject"><Link value="ArmBody"/></Property>
        <Property name="Placement"><PropertyPlacement Px="10" Py="20" Pz="30" Q0="0" Q1="0" Q2="0" Q3="1"/></Property>
        <Property name="ElementCount"><Integer value="3"/></Property>
      </Properties>
    </Object>
    <Object name="Ground1" type="Assembly::GroundedJoint">
      <Properties>
        <Property name="ObjectToGround"><Link value="BaseLink"/></Property>
      </Properties>
    </Object>
    <Object name="JointRev" type="Assembly::JointObject">
      <Properties>
        <Property name="Label"><String value="Shoulder"/></Property>
        <Property name="JointType"><String value="Revolute"/></Property>
        <Property name="Reference1"><XLink name="BaseLink" value="BaseLink"/><Sub value="Face1" shadow="sh1"/></Property>
        <Property name="Reference2"><XLink name="ArmLink" value="ArmLink"/><Sub value="Face2" shadow="sh2"/></Property>
      </Properties>
    </Object>
  </ObjectData>
</Document>`;

    const zipBytes = fflate.zipSync({ 'Document.xml': fflate.strToU8(xml) });
    const imported = importFCStdAssembly(zipBytes);
    expect(imported.document.name).toBe('RobotArm');
    expect(imported.document.instances.length).toBe(2);
    expect(imported.fixedInstanceIds).toEqual(['BaseLink']);
    expect(imported.patterns.length).toBe(1); // ElementCount=3
    expect(imported.mappedMateCount).toBe(2); // Revolute -> CONCENTRIC + COINCIDENT
    // Z-up (10, 20, 30) -> Y-up (10, 30, -20)
    const arm = imported.document.instances.find((i) => i.instanceId === 'ArmLink');
    expect(arm?.transformMatrix[12]).toBeCloseTo(10, 5);
    expect(arm?.transformMatrix[13]).toBeCloseTo(30, 5);
    expect(arm?.transformMatrix[14]).toBeCloseTo(-20, 5);
  });

  it('maps FreeCAD PartDesign features via ParametricMapper and falls back cleanly on unknown types', () => {
    const objects: ParsedFreeCADObject[] = [
      {
        name: 'Sketch001',
        type: 'Sketcher::SketchObject',
        label: 'BaseSketch',
        placement: IDENTITY_PLACEMENT,
        transformMatrix: IDENTITY_MATRIX4X4,
        isVisible: true,
        properties: {},
      },
      {
        name: 'Pad001',
        type: 'PartDesign::Pad',
        label: 'MainPad',
        placement: IDENTITY_PLACEMENT,
        transformMatrix: IDENTITY_MATRIX4X4,
        baseFeature: 'Sketch001',
        isVisible: true,
        properties: { Length: 25, Profile: 'Sketch001' },
      },
      {
        name: 'Custom001',
        type: 'PartDesign::UnknownExotic',
        label: 'Exotic',
        placement: IDENTITY_PLACEMENT,
        transformMatrix: IDENTITY_MATRIX4X4,
        isVisible: true,
        properties: {},
      },
    ];

    const report = mapFreeCADObjectsToDocument('MappedPart', objects);
    expect(report.mappedFeatureCount).toBe(2);
    expect(report.fallbackCount).toBe(1);
    expect(report.warnings.length).toBe(1);
    expect(report.document.bodies[0].features.map((f) => f.type)).toEqual([
      'SKETCH',
      'PAD',
      'IMPORTED_SOLID',
    ]);
  });
});
