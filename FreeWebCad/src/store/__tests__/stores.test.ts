import { describe, it, expect, beforeEach } from 'vitest';
import { useCadStore, createDefaultDocument } from '../useCadStore';
import { useSketchStore } from '../useSketchStore';
import { useAssemblyStore } from '../useAssemblyStore';
import { useUIStore } from '../useUIStore';
import { useHistoryStore } from '../useHistoryStore';
import { PadFeature } from '../../types/features';
import { SketchLineEntity } from '../../types/sketch';

describe('Zustand Stores Architecture & State Management', () => {
  beforeEach(() => {
    useCadStore.getState().createNewDocument('TestPart');
    useSketchStore.getState().resetSketch();
    useAssemblyStore.getState().clearSelection();
    useHistoryStore.getState().clearHistory();
    useUIStore.getState().closePropertyManager();
  });

  describe('useCadStore', () => {
    it('creates default document with standard datum planes and body', () => {
      const doc = useCadStore.getState().document;
      expect(doc).not.toBeNull();
      expect(doc?.name).toBe('TestPart');
      expect(doc?.unit).toBe('MMGS');
      expect(doc?.bodies.length).toBe(1);

      const features = doc?.bodies[0].features || [];
      expect(features.length).toBe(3); // Front, Top, Right planes
      expect(features[0].name).toBe('前基準面');
      expect(features[1].name).toBe('上基準面');
      expect(features[2].name).toBe('右基準面');
    });

    it('adds and removes features accurately', () => {
      const padFeature: PadFeature = {
        id: 'feat-pad-1',
        name: '伸長填料1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sketch-1',
        depth: 25.0,
        isSymmetric: false,
        isReversed: false,
      };

      useCadStore.getState().addFeature(padFeature);
      let doc = useCadStore.getState().document;
      expect(doc?.bodies[0].features.length).toBe(4);
      expect(doc?.bodies[0].tipFeatureId).toBe('feat-pad-1');

      // Update feature
      useCadStore.getState().updateFeature('feat-pad-1', { depth: 30.0 });
      doc = useCadStore.getState().document;
      const updated = doc?.bodies[0].features.find((f) => f.id === 'feat-pad-1') as PadFeature;
      expect(updated.depth).toBe(30.0);

      // Remove feature
      useCadStore.getState().removeFeature('feat-pad-1');
      doc = useCadStore.getState().document;
      expect(doc?.bodies[0].features.length).toBe(3);
    });

    it('manages rollback index and selections', () => {
      useCadStore.getState().select('plane-front', false);
      expect(useCadStore.getState().selectedIds).toEqual(['plane-front']);

      useCadStore.getState().select('plane-top', true);
      expect(useCadStore.getState().selectedIds).toEqual(['plane-front', 'plane-top']);

      useCadStore.getState().setRollbackIndex(1);
      expect(useCadStore.getState().rollbackIndex).toBe(1);
      expect(useCadStore.getState().document?.rollbackIndex).toBe(1);
    });
  });

  describe('useSketchStore', () => {
    it('manages sketch workflow, entities, and constraints', () => {
      useSketchStore.getState().startSketch('sketch-1', 'plane-front');
      expect(useSketchStore.getState().isSketching).toBe(true);
      expect(useSketchStore.getState().activeSketchId).toBe('sketch-1');

      const line: SketchLineEntity = {
        id: 'line-1',
        type: 'LINE',
        isConstruction: false,
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
      };

      useSketchStore.getState().addEntity(line);
      expect(useSketchStore.getState().entities['line-1']).toBeDefined();

      useSketchStore.getState().addConstraint({
        id: 'c-horiz',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'line-1' }],
        isDriving: true,
      });
      expect(useSketchStore.getState().constraints['c-horiz']).toBeDefined();

      // Removing entity removes dependent constraints
      useSketchStore.getState().removeEntity('line-1');
      expect(useSketchStore.getState().entities['line-1']).toBeUndefined();
      expect(useSketchStore.getState().constraints['c-horiz']).toBeUndefined();

      useSketchStore.getState().exitSketch();
      expect(useSketchStore.getState().isSketching).toBe(false);
    });
  });

  describe('useUIStore', () => {
    it('handles ribbon tabs and property manager lifecycle', () => {
      useUIStore.getState().setActiveRibbonTab('SKETCH');
      expect(useUIStore.getState().activeRibbonTab).toBe('SKETCH');

      let confirmed = false;
      useUIStore.getState().openPropertyManager({
        title: '伸長填料',
        featureType: 'PAD',
        onConfirm: () => {
          confirmed = true;
        },
      });

      expect(useUIStore.getState().leftPanelMode).toBe('PROPERTY_MANAGER');
      expect(useUIStore.getState().activePropertyManager?.title).toBe('伸長填料');

      useUIStore.getState().activePropertyManager?.onConfirm?.();
      expect(confirmed).toBe(true);

      useUIStore.getState().closePropertyManager();
      expect(useUIStore.getState().leftPanelMode).toBe('FEATURE_MANAGER');
      expect(useUIStore.getState().activePropertyManager).toBeNull();
    });
  });

  describe('useHistoryStore', () => {
    it('records snapshots and enables undo/redo transactions', () => {
      const doc1 = createDefaultDocument('Doc1');
      const doc2 = createDefaultDocument('Doc2');

      useHistoryStore.getState().pushSnapshot(doc1);
      expect(useHistoryStore.getState().canUndo()).toBe(true);
      expect(useHistoryStore.getState().canRedo()).toBe(false);

      const reverted = useHistoryStore.getState().undo(doc2);
      expect(reverted).not.toBeNull();
      expect(reverted?.name).toBe('Doc1');
      expect(useHistoryStore.getState().canRedo()).toBe(true);

      const restored = useHistoryStore.getState().redo(reverted!);
      expect(restored).not.toBeNull();
      expect(restored?.name).toBe('Doc2');
    });
  });
});
