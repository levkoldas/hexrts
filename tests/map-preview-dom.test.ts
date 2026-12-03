// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BattleMap } from '../src/sim/map';

class FakeWorker {
  static created = 0;
  static terminated = 0;
  static hold = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor() {
    FakeWorker.created++;
  }

  postMessage(options: { seed: number; players: number }): void {
    if (FakeWorker.hold) return;
    const snapshot = BattleMap.generate(options.seed, options.players).snapshot();
    setTimeout(() => {
      this.onmessage?.({ data: { snapshot } } as MessageEvent);
      setTimeout(() => {
        this.onmessage?.({ data: { landmarks: [] } } as MessageEvent);
      }, 0);
    }, 0);
  }

  terminate(): void {
    FakeWorker.terminated++;
  }
}

function canvasContext(): CanvasRenderingContext2D {
  const gradient = { addColorStop: vi.fn() };
  return {
    createImageData: (width: number, height: number) => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    }),
    putImageData: vi.fn(),
    drawImage: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    imageSmoothingEnabled: true,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
  } as unknown as CanvasRenderingContext2D;
}

beforeAll(() => {
  const context = canvasContext();
  HTMLCanvasElement.prototype.getContext = vi.fn(() => context) as never;
});

beforeEach(() => {
  FakeWorker.created = 0;
  FakeWorker.terminated = 0;
  FakeWorker.hold = false;
  vi.stubGlobal('Worker', FakeWorker);
  Object.defineProperty(window, 'devicePixelRatio', {
    configurable: true,
    value: 1,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('map preview rendering', () => {
  it('caches scans per DPR and regenerates when claimed or resolution changes', async () => {
    const { drawMapPreview } = await import('../src/ui/mapPreview');
    const canvas = document.createElement('canvas');
    const first = await drawMapPreview(canvas, 424242, 2);
    expect(first.seed).toBe(424242);
    expect(canvas.width).toBe(480);
    expect(FakeWorker.created).toBe(1);

    const cached = await drawMapPreview(canvas, 424242, 2);
    expect(cached).toEqual(first);
    expect(FakeWorker.created).toBe(1);

    const { takePreviewMap } = await import('../src/sim/mapCache');
    expect(
      takePreviewMap(424242, 2, first.width, first.height),
    ).toBeDefined();
    const regenerated = await drawMapPreview(canvas, 424242, 2);
    expect(regenerated).toEqual(first);
    expect(FakeWorker.created).toBe(2);

    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: 2,
    });
    const retina = await drawMapPreview(canvas, 424242, 2);
    expect(retina).toEqual(first);
    expect(canvas.width).toBe(960);
    expect(FakeWorker.created).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  it('terminates and rejects an in-flight preview when its view closes', async () => {
    const { drawMapPreview } = await import('../src/ui/mapPreview');
    const { cancelMapPreview } = await import('../src/ui/mapPreviewLifecycle');
    FakeWorker.hold = true;
    const pending = drawMapPreview(document.createElement('canvas'), 515151, 2);
    await Promise.resolve();
    expect(FakeWorker.created).toBe(1);
    cancelMapPreview();
    await expect(pending).rejects.toThrow(/superseded/);
    expect(FakeWorker.terminated).toBeGreaterThan(0);
  });

  it('supersedes an older preview without cancelling the newer worker', async () => {
    const { drawMapPreview } = await import('../src/ui/mapPreview');
    const { cancelMapPreview, previewWorkerKey } = await import(
      '../src/ui/mapPreviewLifecycle'
    );
    FakeWorker.hold = true;
    const first = drawMapPreview(document.createElement('canvas'), 515152, 2);
    await Promise.resolve();
    expect(previewWorkerKey()).toBe('515152|2');
    const second = drawMapPreview(document.createElement('canvas'), 515153, 2);
    await expect(first).rejects.toThrow(/superseded/);
    expect(FakeWorker.terminated).toBe(1);
    expect(previewWorkerKey()).toBe('515153|2');
    cancelMapPreview();
    await expect(second).rejects.toThrow(/superseded/);
    expect(previewWorkerKey()).toBe('');
  });
});
