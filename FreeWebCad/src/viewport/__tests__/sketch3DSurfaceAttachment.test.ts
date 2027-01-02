import { describe, it, expect, beforeEach } from 'vitest';
import {
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_TOP,
  SKETCH_PLANE_RIGHT,
  applySketchPlaneAttachment,
  crossVec,
  dotVec,
  lengthVec,
  project2Dto3D,
  project3Dto2D,
  extractSketchPlaneFromMeshFace,
} from '../../utils/sketchPlaneMath';
import {
  ConvertEntitiesTool,
  extractFaceBoundaryEdgesFromPayload,
  projectOtherSketchEntitiesToPlane,
} from '../tools/ConvertEntitiesTool';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useHistoryStore } from '../../store/useHistoryStore';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { SketchFeature } from '../../types/features';
import {
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPointEntity,
  SketchSlotEntity,
} from '../../types/sketch';
import { TopoSubShapeRef } from '../../types/tnp';

/**
 * 建立測試用矩形平坦面網格負載 (位於 Z = 25 平面，範圍 X: [0, 40], Y: [0, 20]，由 2 個三角形組成)
 */
function createBoxTopFacePayload(featureId = 'pad-1', zHeight = 25): TransferableMeshPayload {
  // 4 個頂點: v0(0,0,z), v1(40,0,z), v2(40,20,z), v3(0,20,z)
  // 2 個三角形: (0,1,2) 與 (0,2,3)，共用對角線 (0,2)
  const facePositions = new Float32Array([
    0, 0, zHeight,
    40, 0, zHeight,
    40, 20, zHeight,
    0, 20, zHeight,
  ]);
  const faceNormals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const faceIndices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  const faceIdMap = new Uint32Array([0, 0]);

  return {
    featureId,
    boundingBox: {
      min: { x: 0, y: 0, z: zHeight },
      max: { x: 40, y: 20, z: zHeight },
    },
    facePositions,
    faceNormals,
    faceIndices,
    faceIdMap,
    edgePositions: new Float32Array(0),
    edgeIdMap: new Uint32Array(0),
    vertexPositions: new Float32Array(0),
  };
}

/**
 * 建立帶內部方孔之平坦面網格負載 (外框 [0,40]x[0,40]，內孔 [10,30]x[10,30]，位於 Z = 10)
 */
function createFaceWithHolePayload(featureId = 'holed-face', z = 10): TransferableMeshPayload {
  // 外框頂點 0..3: (0,0), (40,0), (40,40), (0,40)
  // 內孔頂點 4..7: (10,10), (30,10), (30,30), (10,30)
  const facePositions = new Float32Array([
    0, 0, z,
    40, 0, z,
    40, 40, z,
    0, 40, z,
    10, 10, z,
    30, 10, z,
    30, 30, z,
    10, 30, z,
  ]);
  const faceNormals = new Float32Array(24).fill(0);
  for (let i = 0; i < 8; i++) faceNormals[i * 3 + 2] = 1;

  // 8 個三角形構成環形區域 (4 個梯形各拆成 2 個三角形)
  const faceIndices = new Uint32Array([
    // 下梯形 (0,1,5,4)
    0, 1, 5,
    0, 5, 4,
    // 右梯形 (1,2,6,5)
    1, 2, 6,
    1, 6, 5,
    // 上梯形 (2,3,7,6)
    2, 3, 7,
    2, 7, 6,
    // 左梯形 (3,0,4,7)
    3, 0, 4,
    3, 4, 7,
  ]);
  const faceIdMap = new Uint32Array(8).fill(0);

  return {
    featureId,
    boundingBox: {
      min: { x: 0, y: 0, z },
      max: { x: 40, y: 40, z },
    },
    facePositions,
    faceNormals,
    faceIndices,
    faceIdMap,
    edgePositions: new Float32Array(0),
    edgeIdMap: new Uint32Array(0),
    vertexPositions: new Float32Array(0),
  };
}

describe('Task 2.33: 3D Surface Sketch Attachment, Reattach Support & Cross-Sketch Projection', () => {
  beforeEach(() => {
    useCadStore.getState().createNewDocument('TestPart');
    useSketchStore.getState().exitSketch();
    useHistoryStore.getState().clearHistory();
  });

  describe('1. applySketchPlaneAttachment & Right-Handed Coordinate System Contract', () => {
    it('translates origin along the plane normal when offsetDistance is specified', () => {
      const attachedFront = applySketchPlaneAttachment(SKETCH_PLANE_FRONT, 35, false);
      expect(attachedFront.origin).toEqual({ x: 0, y: 0, z: 35 });
      expect(attachedFront.normal).toEqual({ x: 0, y: 0, z: 1 });
      expect(attachedFront.xDir).toEqual({ x: 1, y: 0, z: 0 });
      expect(attachedFront.yDir).toEqual({ x: 0, y: 1, z: 0 });

      const attachedTop = applySketchPlaneAttachment(SKETCH_PLANE_TOP, -12.5, false);
      expect(attachedTop.origin).toEqual({ x: 0, y: -12.5, z: 0 });
      expect(attachedTop.normal).toEqual({ x: 0, y: 1, z: 0 });
    });

    it('reverses both normal and xDir when isReversed is true to strictly preserve N × U = V right-handedness', () => {
      for (const base of [SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP, SKETCH_PLANE_RIGHT]) {
        const reversed = applySketchPlaneAttachment(base, 20, true);

        // N' = -N, U' = -U, V' = V
        expect(reversed.normal.x).toBeCloseTo(-base.normal.x, 9);
        expect(reversed.normal.y).toBeCloseTo(-base.normal.y, 9);
        expect(reversed.normal.z).toBeCloseTo(-base.normal.z, 9);

        expect(reversed.xDir.x).toBeCloseTo(-base.xDir.x, 9);
        expect(reversed.xDir.y).toBeCloseTo(-base.xDir.y, 9);
        expect(reversed.xDir.z).toBeCloseTo(-base.xDir.z, 9);

        expect(reversed.yDir.x).toBeCloseTo(base.yDir.x, 9);
        expect(reversed.yDir.y).toBeCloseTo(base.yDir.y, 9);
        expect(reversed.yDir.z).toBeCloseTo(base.yDir.z, 9);

        // Verify right-handedness: N' × U' = V'
        const crossNU = crossVec(reversed.normal, reversed.xDir);
        expect(crossNU.x).toBeCloseTo(reversed.yDir.x, 9);
        expect(crossNU.y).toBeCloseTo(reversed.yDir.y, 9);
        expect(crossNU.z).toBeCloseTo(reversed.yDir.z, 9);

        // Verify orthogonality and unit length
        expect(lengthVec(reversed.normal)).toBeCloseTo(1, 9);
        expect(lengthVec(reversed.xDir)).toBeCloseTo(1, 9);
        expect(lengthVec(reversed.yDir)).toBeCloseTo(1, 9);
        expect(dotVec(reversed.normal, reversed.xDir)).toBeCloseTo(0, 9);
        expect(dotVec(reversed.normal, reversed.yDir)).toBeCloseTo(0, 9);
        expect(dotVec(reversed.xDir, reversed.yDir)).toBeCloseTo(0, 9);

        // Verify origin moved along effective (reversed) normal by 20mm
        expect(reversed.origin.x).toBeCloseTo(base.origin.x + reversed.normal.x * 20, 9);
        expect(reversed.origin.y).toBeCloseTo(base.origin.y + reversed.normal.y * 20, 9);
        expect(reversed.origin.z).toBeCloseTo(base.origin.z + reversed.normal.z * 20, 9);
      }
    });

    it('maintains reversible 2D ⇄ 3D projection on offset and reversed 3D surface planes', () => {
      const payload = createBoxTopFacePayload('box-1', 25);
      const facePlane = extractSketchPlaneFromMeshFace(payload, 0, 'box-1');
      expect(facePlane).not.toBeNull();

      const attachedPlane = applySketchPlaneAttachment(facePlane!, 15, true);
      // Original face normal is +Z (0,0,1) at z=25; reversed normal is -Z (0,0,-1), offset +15 along -Z => z = 10
      expect(attachedPlane.origin.z).toBeCloseTo(10, 6);
      expect(attachedPlane.normal.z).toBeCloseTo(-1, 6);

      const sample2D = { x: 12.34, y: -5.67 };
      const pt3D = project2Dto3D(sample2D, attachedPlane);
      expect(pt3D.z).toBeCloseTo(10, 6);

      const roundtrip2D = project3Dto2D(pt3D, attachedPlane);
      expect(roundtrip2D.x).toBeCloseTo(sample2D.x, 7);
      expect(roundtrip2D.y).toBeCloseTo(sample2D.y, 7);
    });
  });

  describe('2. useSketchStore Attachment Offset & Reattach Sketch Plane (F1 & F2)', () => {
    it('persists attachmentOffset and isPlaneReversed onto SketchFeature and supports non-cumulative updates', async () => {
      const sketchStore = useSketchStore.getState();
      sketchStore.startSketch('sketch-offset-1', 'plane-front', SKETCH_PLANE_FRONT);

      // First update: offset = 15, reversed = false
      sketchStore.setSketchAttachment(15, false);
      expect(useSketchStore.getState().attachmentOffset).toBe(15);
      expect(useSketchStore.getState().isPlaneReversed).toBe(false);
      expect(useSketchStore.getState().plane?.origin).toEqual({ x: 0, y: 0, z: 15 });

      // Second update: offset = 30, reversed = true (should compute from basePlane, not accumulate 15 + 30)
      sketchStore.setSketchAttachment(30, true);
      expect(useSketchStore.getState().attachmentOffset).toBe(30);
      expect(useSketchStore.getState().isPlaneReversed).toBe(true);
      expect(useSketchStore.getState().plane?.origin).toEqual({ x: 0, y: 0, z: -30 });
      expect(useSketchStore.getState().plane?.normal).toEqual({ x: 0, y: 0, z: -1 });
      expect(useSketchStore.getState().plane?.xDir).toEqual({ x: -1, y: 0, z: 0 });

      await useSketchStore.getState().confirmSketch();

      const doc = useCadStore.getState().document!;
      const savedSketch = doc.bodies[0].features.find(
        (f) => f.id === 'sketch-offset-1'
      ) as SketchFeature;
      expect(savedSketch).toBeDefined();
      expect(savedSketch.attachmentOffset).toBe(30);
      expect(savedSketch.isPlaneReversed).toBe(true);
      expect(savedSketch.plane.origin).toEqual({ x: 0, y: 0, z: -30 });
    });

    it('reattaches an existing sketch to a new datum plane or 3D surface face with History Undo support', async () => {
      const sketchStore = useSketchStore.getState();
      sketchStore.startSketch('sketch-reattach', 'plane-front', SKETCH_PLANE_FRONT);
      sketchStore.addEntity({
        id: 'line-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 20, y: 0 },
        isConstruction: false,
      });
      await sketchStore.confirmSketch();

      expect(useHistoryStore.getState().canUndo()).toBe(true);
      const pastCountBeforeReattach = useHistoryStore.getState().past.length;

      // Reattach from plane-front to a 3D surface face at Z = 25 with +5mm offset
      const payload = createBoxTopFacePayload('pad-1', 25);
      const facePlane = extractSketchPlaneFromMeshFace(payload, 0, 'pad-1')!;
      const faceRef: TopoSubShapeRef = {
        persistentId: 'pad-1:CapFace:Top',
        sourceFeatureId: 'pad-1',
        subType: 'FACE',
        localIndex: 0,
        fingerprint: {
          surfaceType: 'PLANE',
          areaOrLength: 800,
          centroid: { x: 20, y: 10, z: 25 },
          normalOrDirection: { x: 0, y: 0, z: 1 },
          adjacentSubShapeHashes: [],
        },
      };

      const ok = await useSketchStore
        .getState()
        .reattachSketchPlane('sketch-reattach', facePlane.id, facePlane, faceRef, 5, false);
      expect(ok).toBe(true);

      // Verify history snapshot was pushed for reattach
      expect(useHistoryStore.getState().past.length).toBeGreaterThan(pastCountBeforeReattach);
      expect(useHistoryStore.getState().canUndo()).toBe(true);

      const updatedDoc = useCadStore.getState().document!;
      const reattachedSketch = updatedDoc.bodies[0].features.find(
        (f) => f.id === 'sketch-reattach'
      ) as SketchFeature;
      expect(reattachedSketch.supportPlaneId).toBe(facePlane.id);
      expect(reattachedSketch.supportFaceRef?.localIndex).toBe(0);
      expect(reattachedSketch.attachmentOffset).toBe(5);
      expect(reattachedSketch.plane.origin.z).toBeCloseTo(30, 6);

      // Verify Undo restores the previous plane-front attachment
      const restoredDoc = useHistoryStore.getState().undo(updatedDoc);
      expect(restoredDoc).not.toBeNull();
      const restoredSketch = restoredDoc!.bodies[0].features.find(
        (f) => f.id === 'sketch-reattach'
      ) as SketchFeature;
      expect(restoredSketch.supportPlaneId).toBe('plane-front');
      expect(restoredSketch.plane.origin.z).toBe(0);
    });
  });

  describe('3. ConvertEntitiesTool: 3D Face Boundary Loop Extraction & Cross-Sketch Projection (A11 & F5)', () => {
    it('extracts the 4 outer boundary edges of a triangulated 3D rectangular face and eliminates shared diagonals', () => {
      const payload = createBoxTopFacePayload('pad-1', 25);
      const boundaryEdges = extractFaceBoundaryEdgesFromPayload(payload, 0);
      expect(boundaryEdges).toHaveLength(4);

      const faceRef: TopoSubShapeRef = {
        persistentId: 'pad-1:Face:0',
        sourceFeatureId: 'pad-1',
        subType: 'FACE',
        localIndex: 0,
        fingerprint: {
          areaOrLength: 800,
          centroid: { x: 20, y: 10, z: 25 },
          adjacentSubShapeHashes: [],
        },
      };

      const converted = ConvertEntitiesTool.convertSelectedSubShapes(
        [payload],
        [faceRef],
        SKETCH_PLANE_FRONT
      );
      expect(converted.entities).toHaveLength(4);
      expect(converted.entities.every((e) => e.type === 'LINE')).toBe(true);
      expect(converted.constraints).toHaveLength(4);
      expect(converted.constraints.every((c) => c.type === 'FIXED')).toBe(true);

      // Verify total perimeter of converted rectangle is 40 + 20 + 40 + 20 = 120mm
      const totalPerimeter = converted.entities.reduce((sum, ent) => {
        const line = ent as SketchLineEntity;
        return sum + Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
      }, 0);
      expect(totalPerimeter).toBeCloseTo(120, 5);
    });

    it('extracts both outer perimeter and inner hole loops (8 edges) from a 3D face with a rectangular hole', () => {
      const payload = createFaceWithHolePayload('holed-1', 10);
      const boundaryEdges = extractFaceBoundaryEdgesFromPayload(payload, 0);
      expect(boundaryEdges).toHaveLength(8);

      const faceRef: TopoSubShapeRef = {
        persistentId: 'holed-1:Face:0',
        sourceFeatureId: 'holed-1',
        subType: 'FACE',
        localIndex: 0,
        fingerprint: {
          areaOrLength: 1200,
          centroid: { x: 20, y: 20, z: 10 },
          adjacentSubShapeHashes: [],
        },
      };

      const converted = ConvertEntitiesTool.convertSelectedSubShapes(
        [payload],
        [faceRef],
        SKETCH_PLANE_FRONT
      );
      expect(converted.entities).toHaveLength(8);
      // Outer perimeter = 160, inner hole perimeter = 80 => total = 240
      const totalLength = converted.entities.reduce((sum, ent) => {
        const line = ent as SketchLineEntity;
        return sum + Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
      }, 0);
      expect(totalLength).toBeCloseTo(240, 5);
    });

    it('projects entities from another SketchFeature across parallel, reversed, and orthogonal planes', async () => {
      const sourceLine: SketchLineEntity = {
        id: 'src-line',
        type: 'LINE',
        start: { x: 10, y: 5 },
        end: { x: 30, y: 15 },
        isConstruction: false,
      };
      const sourceCircle: SketchCircleEntity = {
        id: 'src-circle',
        type: 'CIRCLE',
        center: { x: 20, y: 10 },
        radius: 8,
        isConstruction: false,
      };
      const sourceArc: SketchArcEntity = {
        id: 'src-arc',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 10,
        startAngle: 0,
        endAngle: Math.PI / 2,
        isConstruction: false,
      };
      const sourcePoint: SketchPointEntity = {
        id: 'src-pt',
        type: 'POINT',
        position: { x: -5, y: 12 },
        isConstruction: false,
      };
      const sourceSlot: SketchSlotEntity = {
        id: 'src-slot',
        type: 'SLOT',
        center1: { x: 0, y: 20 },
        center2: { x: 15, y: 20 },
        radius: 4,
        isConstruction: false,
      };

      const sourceSketch: SketchFeature = {
        id: 'sketch-source',
        name: '草圖1',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: {
          'src-line': sourceLine,
          'src-circle': sourceCircle,
          'src-arc': sourceArc,
          'src-pt': sourcePoint,
          'src-slot': sourceSlot,
        },
        constraints: {},
      };

      // Case A: Project onto an offset + reversed Front plane (xDir is -X, yDir is +Y)
      const reversedTargetPlane = applySketchPlaneAttachment(SKETCH_PLANE_FRONT, 50, true);
      const projReversed = projectOtherSketchEntitiesToPlane(sourceSketch, reversedTargetPlane);
      expect(projReversed.entities).toHaveLength(5);
      expect(projReversed.constraints).toHaveLength(5);
      expect(projReversed.constraints.every((c) => c.type === 'FIXED')).toBe(true);

      const projLine = projReversed.entities.find((e) => e.type === 'LINE') as SketchLineEntity;
      // Since xDir is reversed (-X), u' = -u while v' = v
      expect(projLine.start.x).toBeCloseTo(-10, 6);
      expect(projLine.start.y).toBeCloseTo(5, 6);
      expect(projLine.end.x).toBeCloseTo(-30, 6);
      expect(projLine.end.y).toBeCloseTo(15, 6);

      const projCircle = projReversed.entities.find(
        (e) => e.type === 'CIRCLE'
      ) as SketchCircleEntity;
      expect(projCircle.center.x).toBeCloseTo(-20, 6);
      expect(projCircle.center.y).toBeCloseTo(10, 6);
      expect(projCircle.radius).toBeCloseTo(8, 6);

      // Case B: Project onto orthogonal Top plane (Normal +Y, xDir +X, yDir -Z)
      const projTop = projectOtherSketchEntitiesToPlane(sourceSketch, SKETCH_PLANE_TOP, [
        'src-line',
        'src-circle',
      ]);
      expect(projTop.entities).toHaveLength(2);
      // Both the line and the circle on Front plane (Z=0) project onto Top plane (Y=0) along the X axis (v = -z = 0)
      const topLines = projTop.entities as SketchLineEntity[];
      expect(topLines[0].type).toBe('LINE');
      expect(topLines[0].start).toEqual({ x: 10, y: 0 });
      expect(topLines[0].end).toEqual({ x: 30, y: 0 });

      // Circle (center x=20, R=8) on Front plane projects onto Top plane as a segment of length 16 from x=12 to x=28
      expect(topLines[1].type).toBe('LINE');
      expect(Math.hypot(topLines[1].end.x - topLines[1].start.x, topLines[1].end.y - topLines[1].start.y)).toBeCloseTo(16, 6);

      // Case C: Store integration via projectFromOtherSketch
      useCadStore.getState().addFeature(sourceSketch);
      useSketchStore.getState().startSketch('sketch-target', 'plane-front', reversedTargetPlane);
      const count = await useSketchStore.getState().projectFromOtherSketch('sketch-source', [
        'src-line',
        'src-circle',
      ]);
      expect(count).toBe(2);
      expect(Object.keys(useSketchStore.getState().entities)).toHaveLength(2);
    });
  });
});
