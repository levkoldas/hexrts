import { describe, expect, it } from 'vitest';
import { groupConsecutiveQueue } from '../src/ui/queueGroups';

describe('factory queue display grouping', () => {
  it('collapses consecutive copies while preserving separate runs', () => {
    const queue = [
      { defId: 'infantry', progress: 0.25 },
      { defId: 'infantry', progress: 0 },
      { defId: 'infantry', progress: 0 },
      { defId: 'scout', progress: 0 },
      { defId: 'scout', progress: 0 },
      { defId: 'scout', progress: 0 },
      { defId: 'scout', progress: 0 },
      { defId: 'scout', progress: 0 },
      { defId: 'infantry', progress: 0 },
    ];
    expect(groupConsecutiveQueue(queue)).toEqual([
      { defId: 'infantry', start: 0, count: 3, progress: 0.25 },
      { defId: 'scout', start: 3, count: 5, progress: 0 },
      { defId: 'infantry', start: 8, count: 1, progress: 0 },
    ]);
  });

  it('returns no rows for an empty queue and handles a single run', () => {
    expect(groupConsecutiveQueue([])).toEqual([]);
    expect(groupConsecutiveQueue([{ defId: 'tank', progress: 0.8 }])).toEqual([
      { defId: 'tank', start: 0, count: 1, progress: 0.8 },
    ]);
  });
});
