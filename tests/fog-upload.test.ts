import { describe, expect, it } from 'vitest';
import { mergedInstanceUpdateRange } from '../src/render/fog';

describe('fog instance upload ranges', () => {
  it('preserves pending ranges while a chunk is culled', () => {
    expect(
      mergedInstanceUpdateRange(Infinity, -1, [{ start: 32, count: 16 }]),
    ).toEqual({ start: 32, count: 16 });
  });

  it('merges new dirty slots with unuploaded pending slots', () => {
    expect(
      mergedInstanceUpdateRange(0, 0, [{ start: 16 * 4, count: 16 }]),
    ).toEqual({ start: 0, count: 16 * 5 });
    expect(
      mergedInstanceUpdateRange(9, 9, [
        { start: 0, count: 16 },
        { start: 32, count: 16 },
      ]),
    ).toEqual({ start: 0, count: 16 * 10 });
  });

  it('returns null when there is nothing pending', () => {
    expect(mergedInstanceUpdateRange(Infinity, -1, [])).toBeNull();
    expect(mergedInstanceUpdateRange(3, 2, [])).toBeNull();
    expect(mergedInstanceUpdateRange(Infinity, -1, [{ start: 0, count: 0 }])).toBeNull();
  });
});
