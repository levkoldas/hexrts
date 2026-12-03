import { isIP } from 'node:net';

/** Empty/whitespace HOST values keep the safe loopback default. */
export function resolveBindHost(value: string | undefined): string {
  return value?.trim() || '127.0.0.1';
}

/** Returns null for malformed or out-of-range PORT values. */
export function resolvePort(value: string | undefined): number | null {
  const raw = value?.trim();
  if (!raw) return 8787;
  const port = Number(raw);
  return Number.isInteger(port) && port >= 0 && port <= 65_535 ? port : null;
}

export function clientRateLimitAddress(
  remoteAddress: string | undefined,
  forwarded: string | string[] | undefined,
  trustProxy: boolean,
): string {
  let address = remoteAddress ?? 'unknown';
  if (trustProxy) {
    const hops = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded)
      ?.split(',')
      .map((hop) => hop.trim())
      .filter(Boolean);
    // A trusted proxy appends the immediate client to the right; the leftmost
    // value can be supplied by the caller.
    if (hops?.length) address = hops[hops.length - 1]!;
  }
  return rateLimitAddress(address);
}

/**
 * Group IPv6 sources by /64 so clients cannot rotate the low 64 bits, and
 * normalize IPv4-mapped IPv6 forms to their IPv4 address. Plain IPv4 remains
 * exact.
 */
function stripAddressPort(value: string): string {
  let host = value.split('%')[0]!.trim().toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end > 0) host = host.slice(1, end);
  } else if (!host.includes(':') || host.indexOf(':') === host.lastIndexOf(':')) {
    const colon = host.indexOf(':');
    if (colon > 0) host = host.slice(0, colon);
  }
  return host;
}

/** Accept loopback, IP literals, or an explicitly configured hostname. */
export function isAllowedRelayHost(
  hostHeader: string | undefined,
  allowedHosts: readonly string[],
): boolean {
  if (!hostHeader) return false;
  const host = stripAddressPort(hostHeader);
  if (!host) return false;
  if (allowedHosts.some((allowed) => stripAddressPort(allowed) === host)) return true;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
  return isIP(host) !== 0;
}

export function rateLimitAddress(address: string): string {
  let host = stripAddressPort(address);
  if (!host.includes(':')) return host;
  try {
    host = new URL(`http://[${host}]/`).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return host;
  }
  const [head, tail] = host.split('::');
  const headParts = head ? head.split(':').filter(Boolean) : [];
  const tailParts = tail ? tail.split(':').filter(Boolean) : [];
  const missing = Math.max(0, 8 - headParts.length - tailParts.length);
  const parts = [
    ...headParts,
    ...new Array<string>(missing).fill('0'),
    ...tailParts,
  ];
  if (
    parts.length === 8 &&
    parts.slice(0, 5).every((part) => part === '0') &&
    parts[5] === 'ffff'
  ) {
    const high = Number.parseInt(parts[6]!, 16);
    const low = Number.parseInt(parts[7]!, 16);
    if (Number.isInteger(high) && Number.isInteger(low)) {
      return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
    }
  }
  return `${parts.slice(0, 4).join(':')}::/64`;
}
