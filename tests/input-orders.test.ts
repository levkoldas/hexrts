import { describe, expect, it } from 'vitest';
import { groupMoveCommand } from '../src/input';

describe('group move order mapping', () => {
  it('emits a patrol command for patrol mode', () => {
    expect(groupMoveCommand('patrol', [7, 8], 42, false)).toEqual({
      t: 'patrol',
      units: [7, 8],
      cell: 42,
      queue: false,
    });
  });

  it('emits an attack-move command for attack-move mode', () => {
    expect(groupMoveCommand('attackMove', [3], 9, true)).toEqual({
      t: 'move',
      units: [3],
      cell: 9,
      attackMove: true,
      queue: true,
    });
  });
});
