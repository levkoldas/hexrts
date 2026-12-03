import { describe, expect, it } from 'vitest';
import { clientRateLimitAddress, isAllowedRelayHost, rateLimitAddress, resolveBindHost, resolvePort } from '../server/address';

describe('relay rate-limit addresses', () => {
  it('validates relay ports instead of throwing from listen', () => {
    expect(resolvePort(undefined)).toBe(8787);
    expect(resolvePort('')).toBe(8787);
    expect(resolvePort('  ')).toBe(8787);
    expect(resolvePort('0')).toBe(0);
    expect(resolvePort('8787')).toBe(8787);
    expect(resolvePort('65535')).toBe(65_535);
    expect(resolvePort('65536')).toBeNull();
    expect(resolvePort('-1')).toBeNull();
    expect(resolvePort('abc')).toBeNull();
    expect(resolvePort('1.5')).toBeNull();
  });

  it('keeps the loopback bind for unset, empty or whitespace HOST', () => {
    expect(resolveBindHost(undefined)).toBe('127.0.0.1');
    expect(resolveBindHost('')).toBe('127.0.0.1');
    expect(resolveBindHost('   ')).toBe('127.0.0.1');
    expect(resolveBindHost('0.0.0.0')).toBe('0.0.0.0');
    expect(resolveBindHost(' 192.168.1.4 ')).toBe('192.168.1.4');
  });

  it('keeps IPv4 exact and normalizes mapped forms', () => {
    expect(rateLimitAddress('203.0.113.9')).toBe('203.0.113.9');
    expect(rateLimitAddress('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(rateLimitAddress('::FFFF:203.0.113.9')).toBe('203.0.113.9');
    expect(rateLimitAddress('::ffff:cb00:7109')).toBe('203.0.113.9');
    expect(rateLimitAddress('0:0:0:0:0:ffff:cb00:7109')).toBe('203.0.113.9');
  });

  it('groups IPv6 by /64 without collapsing distinct prefixes', () => {
    expect(rateLimitAddress('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(rateLimitAddress('2001:db8:1:2:ffff::9')).toBe('2001:db8:1:2::/64');
    expect(rateLimitAddress('2001:db8:1:3::1')).toBe('2001:db8:1:3::/64');
    expect(rateLimitAddress('::1')).toBe('0:0:0:0::/64');
  });

  it('strips optional ports from forwarded addresses', () => {
    expect(rateLimitAddress('203.0.113.9:1234')).toBe('203.0.113.9');
    expect(rateLimitAddress('[2001:db8:1:2::1]:443')).toBe('2001:db8:1:2::/64');
    expect(
      clientRateLimitAddress('127.0.0.1', '198.51.100.2, 203.0.113.9:1234', true),
    ).toBe('203.0.113.9');
  });

  it('accepts loopback/IP hosts and rejects unlisted domain names', () => {
    const allowed: string[] = [];
    expect(isAllowedRelayHost('127.0.0.1:8900', allowed)).toBe(true);
    expect(isAllowedRelayHost('localhost:5173', allowed)).toBe(true);
    expect(isAllowedRelayHost('[::1]:8787', allowed)).toBe(true);
    expect(isAllowedRelayHost('192.168.1.20:8787', allowed)).toBe(true);
    expect(isAllowedRelayHost('evil.example:8787', allowed)).toBe(false);
    expect(isAllowedRelayHost('localhost.evil.example', allowed)).toBe(false);
    expect(isAllowedRelayHost('relay.example:8787', ['relay.example'])).toBe(true);
    expect(isAllowedRelayHost(undefined, allowed)).toBe(false);
  });

  it('ignores forwarded headers unless the proxy is trusted and uses the rightmost hop', () => {
    expect(
      clientRateLimitAddress('127.0.0.1', '198.51.100.2, 203.0.113.9', false),
    ).toBe('127.0.0.1');
    expect(
      clientRateLimitAddress('127.0.0.1', '198.51.100.2, 203.0.113.9', true),
    ).toBe('203.0.113.9');
    expect(
      clientRateLimitAddress('127.0.0.1', ['198.51.100.2', '203.0.113.9'], true),
    ).toBe('203.0.113.9');
    expect(clientRateLimitAddress('127.0.0.1', undefined, true)).toBe('127.0.0.1');
  });
});
