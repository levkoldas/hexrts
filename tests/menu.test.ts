import { describe, expect, it } from 'vitest';
import { parseSeedInput } from '../src/ui/menu';

describe('procedural seed input', () => {
  it('accepts uint32 seeds and rejects malformed or out-of-range text', () => {
    expect(parseSeedInput('123')).toBe(123);
    expect(parseSeedInput(' 4294967295 ')).toBe(4294967295);
    expect(parseSeedInput('')).toBeUndefined();
    expect(parseSeedInput('auto')).toBeUndefined();
    expect(parseSeedInput('12x')).toBeUndefined();
    expect(parseSeedInput('-1')).toBeUndefined();
    expect(parseSeedInput('0x10')).toBeUndefined();
    expect(parseSeedInput('1e3')).toBeUndefined();
    expect(parseSeedInput('4294967296')).toBeUndefined();
  });
});
