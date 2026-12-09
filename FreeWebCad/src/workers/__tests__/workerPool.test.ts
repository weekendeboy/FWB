import { describe, it, expect, vi } from 'vitest';
import { WorkerPool } from '../workerPool';

describe('WorkerPool Web Worker Lifecycle & Management', () => {
  it('manages CAD Worker lifecycle and error listeners', () => {
    const mockWorker = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      terminate: vi.fn(),
      onerror: null as ((e: ErrorEvent) => void) | null,
    } as unknown as Worker;

    const pool = new WorkerPool({
      createCADWorker: () => mockWorker,
      createSketchWorker: () => mockWorker,
    });

    expect(pool.isCADReady()).toBe(false);

    const cadRemote = pool.getCADWorker();
    expect(cadRemote).toBeDefined();

    const errorHandler = vi.fn();
    const unsubscribe = pool.onCADError(errorHandler);

    // 觸發 onerror
    const errorEvent = { type: 'error', message: 'Worker crash' } as unknown as ErrorEvent;
    mockWorker.onerror?.(errorEvent);
    expect(errorHandler).toHaveBeenCalledWith(errorEvent);

    unsubscribe();
    mockWorker.onerror?.(errorEvent);
    expect(errorHandler).toHaveBeenCalledTimes(1);

    pool.terminateCADWorker();
    expect(mockWorker.terminate).toHaveBeenCalled();
    expect(pool.isCADReady()).toBe(false);
  });

  it('manages Sketch Worker lifecycle', () => {
    const mockWorker = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      terminate: vi.fn(),
      onerror: null as ((e: ErrorEvent) => void) | null,
    } as unknown as Worker;

    const pool = new WorkerPool({
      createSketchWorker: () => mockWorker,
    });

    expect(pool.isSketchReady()).toBe(false);

    const sketchRemote = pool.getSketchWorker();
    expect(sketchRemote).toBeDefined();
    expect(pool.isSketchReady()).toBe(true);

    pool.terminateSketchWorker();
    expect(mockWorker.terminate).toHaveBeenCalled();
    expect(pool.isSketchReady()).toBe(false);
  });

  it('terminateAll terminates both CAD and Sketch workers', () => {
    const mockCAD = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      terminate: vi.fn(),
      onerror: null,
    } as unknown as Worker;

    const mockSketch = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      terminate: vi.fn(),
      onerror: null,
    } as unknown as Worker;

    const pool = new WorkerPool({
      createCADWorker: () => mockCAD,
      createSketchWorker: () => mockSketch,
    });

    pool.getCADWorker();
    pool.getSketchWorker();

    pool.terminateAll();
    expect(mockCAD.terminate).toHaveBeenCalledTimes(1);
    expect(mockSketch.terminate).toHaveBeenCalledTimes(1);
  });
});
