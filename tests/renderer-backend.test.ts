import { describe, expect, it, vi } from 'vitest';
import type { CameraRig } from '../src/render/camera';
import { RendererBackend } from '../src/render/rendererBackend';
import type { Scene } from 'three';

interface FakeRenderer {
  compileAsync: () => Promise<void>;
  dispose: () => void;
}

interface BackendSeam {
  switchToWebGL: () => void;
}

function backend(): RendererBackend {
  return new RendererBackend(
    {} as HTMLElement,
    {} as Scene,
    { camera: {} } as CameraRig,
    1,
    1,
  );
}

describe('renderer backend shader warmup', () => {
  it('does not surface a stale compile rejection after a device-loss fallback', async () => {
    const subject = backend();
    const seam = subject as unknown as BackendSeam;
    const fallback: FakeRenderer = {
      compileAsync: async () => {},
      dispose: () => {},
    };
    const failed: FakeRenderer = {
      compileAsync: () => {
        seam.switchToWebGL = () => {
          subject.renderer = fallback as never;
          subject.backendLabel = 'WEBGL2';
        };
        seam.switchToWebGL();
        return Promise.reject(new Error('device lost'));
      },
      dispose: () => {},
    };
    subject.renderer = failed as never;
    subject.backendLabel = 'WEBGPU';

    await expect(subject.prepareShaders(100, false)).resolves.toBeUndefined();
    expect(subject.backendLabel).toBe('WEBGL2');
  });

  it('falls back and warms the replacement renderer when WebGPU compilation fails', async () => {
    const subject = backend();
    const seam = subject as unknown as BackendSeam;
    const compile = vi.fn(async () => {});
    const fallback: FakeRenderer = {
      compileAsync: compile,
      dispose: () => {},
    };
    const failed: FakeRenderer = {
      compileAsync: async () => {
        throw new Error('pipeline creation failed');
      },
      dispose: () => {},
    };
    subject.renderer = failed as never;
    subject.backendLabel = 'WEBGPU';
    seam.switchToWebGL = () => {
      subject.renderer = fallback as never;
      subject.backendLabel = 'WEBGL2';
    };

    await expect(subject.prepareShaders(100, false)).resolves.toBeUndefined();
    expect(subject.backendLabel).toBe('WEBGL2');
    expect(compile).toHaveBeenCalledTimes(1);
  });

  it('retries warmup on the same renderer after a compile timeout', async () => {
    const subject = backend();
    let calls = 0;
    const renderer: FakeRenderer = {
      compileAsync: () => {
        calls++;
        return calls === 1 ? new Promise(() => {}) : Promise.resolve();
      },
      dispose: () => {},
    };
    subject.renderer = renderer as never;
    subject.backendLabel = 'WEBGPU';

    await expect(subject.prepareShaders(1, false)).resolves.toBeUndefined();
    await expect(subject.prepareShaders(100, false)).resolves.toBeUndefined();
    expect(calls).toBe(2);
  });

  it('warms a replacement renderer after the previous compile timed out', async () => {
    const subject = backend();
    const stalled: FakeRenderer = {
      compileAsync: () => new Promise(() => {}),
      dispose: () => {},
    };
    subject.renderer = stalled as never;
    subject.backendLabel = 'WEBGPU';

    await expect(subject.prepareShaders(1, false)).resolves.toBeUndefined();

    const compile = vi.fn(async () => {});
    const replacement: FakeRenderer = {
      compileAsync: compile,
      dispose: () => {},
    };
    subject.renderer = replacement as never;
    await expect(subject.prepareShaders(100, false)).resolves.toBeUndefined();
    expect(compile).toHaveBeenCalledTimes(1);
  });

  it('propagates a genuine WebGL2 compile failure', async () => {
    const subject = backend();
    const failed: FakeRenderer = {
      compileAsync: async () => {
        throw new Error('gl shader rejected');
      },
      dispose: () => {},
    };
    subject.renderer = failed as never;
    subject.backendLabel = 'WEBGL2';

    await expect(subject.prepareShaders(100, false)).rejects.toThrow('gl shader rejected');
    expect(subject.backendLabel).toBe('WEBGL2');
  });

  it('restores a timed-out reveal immediately and ignores the late settle', async () => {
    interface SceneNode {
      visible: boolean;
      frustumCulled: boolean;
    }
    const object: SceneNode = { visible: false, frustumCulled: true };
    const scene = {
      traverse: (visit: (node: SceneNode) => void) => visit(object),
    } as unknown as Scene;
    const subject = new RendererBackend(
      {} as HTMLElement,
      scene,
      { camera: {} } as CameraRig,
      1,
      1,
    );
    const { promise: compile, resolve } = Promise.withResolvers<void>();
    const renderer: FakeRenderer = {
      compileAsync: () => compile,
      dispose: () => {},
    };
    subject.renderer = renderer as never;
    subject.backendLabel = 'WEBGPU';

    await expect(subject.prepareShaders(1, true)).resolves.toBeUndefined();
    // A driver that never settles must not leave the scene revealed for the
    // rest of the match (or hide it later under live fog/LOD changes).
    expect(object.visible).toBe(false);
    expect(object.frustumCulled).toBe(true);

    // Gameplay reveals this object while the abandoned compile is still live.
    object.visible = true;
    object.frustumCulled = false;
    resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(object.visible).toBe(true);
    expect(object.frustumCulled).toBe(false);
  });
});
