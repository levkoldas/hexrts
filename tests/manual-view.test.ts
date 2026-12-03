// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initManual, manualShell } from '../src/ui/manualView';

beforeEach(() => {
  document.body.innerHTML = '';
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
});

describe('manual view', () => {
  it('builds a section index, filters it live, and clears on Escape', () => {
    const root = document.createElement('div');
    root.innerHTML = manualShell(`
      <section><h3>Camera Control</h3><p>WASD pans the camera.</p></section>
      <section><h3>Economy</h3><p>Mass and energy fund construction.</p></section>
    `);
    document.body.appendChild(root);
    const dispose = initManual(root);
    expect(dispose).toBeTypeOf('function');
    expect(document.activeElement).toBe(root.querySelector('[data-manual-search]'));

    const count = root.querySelector('[data-manual-count]')!;
    const nav = root.querySelector('[data-manual-nav]')!;
    const search = root.querySelector<HTMLInputElement>('[data-manual-search]')!;
    const content = root.querySelector<HTMLElement>('[data-manual-content]')!;
    expect(count.textContent).toBe('02 SECTIONS');
    expect(count.getAttribute('role')).toBe('status');
    expect(count.getAttribute('aria-live')).toBe('polite');
    expect(nav.querySelectorAll('button')).toHaveLength(2);
    expect(content.querySelectorAll('section')).toHaveLength(2);

    search.value = 'energy';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const sections = content.querySelectorAll<HTMLElement>('section');
    expect(sections[0]!.hidden).toBe(true);
    expect(sections[1]!.hidden).toBe(false);
    expect(count.textContent).toBe('1 MATCH');

    search.value = 'does-not-exist';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.querySelector('.manual-shell')!.classList.contains('hidden')).toBe(true);
    expect(root.querySelector('[data-manual-empty]')!.classList.contains('hidden')).toBe(false);

    search.value = 'energy';
    content.scrollTop = 400;
    search.dispatchEvent(new Event('input', { bubbles: true }));
    expect(content.scrollTop).toBe(0);

    const composingEscape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(composingEscape, 'isComposing', { value: true });
    search.dispatchEvent(composingEscape);
    expect(search.value).toBe('energy');
    expect(composingEscape.defaultPrevented).toBe(false);

    search.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(search.value).toBe('');
    expect(count.textContent).toBe('02 SECTIONS');

    dispose?.();
  });
});
