import { describe, expect, it } from 'vitest';
import { encodingQuality, matchesEtag, selectEncoding } from '../server/encoding';

describe('Accept-Encoding negotiation', () => {
  it('honors explicit q-values and wildcards', () => {
    expect(encodingQuality('br;q=0.1, gzip;q=1', 'br')).toBeCloseTo(0.1);
    expect(encodingQuality('br;q=0.1, gzip;q=1', 'gzip')).toBe(1);
    expect(encodingQuality('*', 'br')).toBe(1);
    expect(encodingQuality('*;q=0', 'br')).toBe(0);
    expect(encodingQuality('*;q=0', 'identity')).toBe(0);
    expect(encodingQuality('', 'identity')).toBe(1);
    expect(encodingQuality('', 'gzip')).toBe(0);
    expect(encodingQuality('br;q=2', 'br')).toBe(0);
    expect(encodingQuality('br;q=1, identity;q=0', 'br')).toBe(1);
    expect(encodingQuality('gzip;q=0, identity;q=1', 'gzip')).toBe(0);
    expect(encodingQuality('gzip;Q=0, identity;q=1', 'gzip')).toBe(0);
    expect(encodingQuality('identity;q=0, br;q=1', 'br')).toBe(1);
  });

  it('selects the highest-quality available representation', () => {
    expect(selectEncoding('br;q=0.1, gzip;q=1')).toBe('gzip');
    expect(selectEncoding('gzip;q=0, br;q=0.5')).toBe('br');
    expect(selectEncoding('br;q=0, gzip;q=0', { identity: true })).toBe('identity');
    expect(selectEncoding('br;q=0, gzip;q=0, identity;q=0')).toBeNull();
    expect(selectEncoding('br', { br: false, gzip: true, identity: true })).toBe('identity');
    expect(selectEncoding('br, gzip;q=0.5', { br: false, gzip: true })).toBe('gzip');
    expect(selectEncoding('br;q=1, identity;q=0')).toBe('br');
    expect(selectEncoding('gzip;q=0, identity;q=1', { br: false })).toBe('identity');
    expect(selectEncoding('gzip;q=1, identity;q=0.5, br;q=0.9')).toBe('gzip');
    expect(selectEncoding('br, gzip')).toBe('br');
    expect(selectEncoding('gzip, br')).toBe('br');
    expect(selectEncoding('br;q=1, gzip;q=1')).toBe('br');
  });

  it('matches strong, weak and wildcard entity-tag lists', () => {
    expect(matchesEtag('"abc"', '"abc"')).toBe(true);
    expect(matchesEtag('"x", W/"abc"', '"abc"')).toBe(true);
    expect(matchesEtag('*', '"abc"')).toBe(true);
    expect(matchesEtag('"other"', '"abc"')).toBe(false);
    expect(matchesEtag(undefined, '"abc"')).toBe(false);
  });
});
