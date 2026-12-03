type ContentEncoding = 'br' | 'gzip' | 'identity';

function parseQuality(value: string | undefined): number {
  if (value === undefined) return 1;
  const quality = Number(value.trim());
  return Number.isFinite(quality) && quality >= 0 && quality <= 1 ? quality : 0;
}

/**
 * Quality assigned to one content coding by an Accept-Encoding header.
 * Specific codings override `*`; identity is acceptable unless explicitly
 * refused (including `*;q=0`).
 */
export function encodingQuality(header: string, encoding: ContentEncoding): number {
  let wildcard: number | undefined;
  let matched: number | undefined;
  for (const part of header.split(',')) {
    const tokens = part.trim().toLowerCase().split(';');
    const name = tokens[0]?.trim();
    if (!name) continue;
    let quality = 1;
    for (const param of tokens.slice(1)) {
      const index = param.indexOf('=');
      if (index < 0 || param.slice(0, index).trim().toLowerCase() !== 'q') continue;
      quality = parseQuality(param.slice(index + 1));
      break;
    }
    if (name === encoding) {
      matched = quality;
    } else if (name === '*') {
      wildcard = quality;
    }
  }
  if (matched !== undefined) return matched;
  if (encoding === 'identity') return wildcard === 0 ? 0 : 1;
  return wildcard ?? 0;
}

/** True when the header names a coding explicitly (even with q=0). */
function headerListsEncoding(header: string, encoding: ContentEncoding): boolean {
  for (const part of header.split(',')) {
    const name = part.trim().toLowerCase().split(';')[0]?.trim();
    if (name === encoding) return true;
  }
  return false;
}

/** Highest-quality coding available to this request, or null when none is acceptable. */
export function selectEncoding(
  header: string,
  available: Readonly<Partial<Record<ContentEncoding, boolean>>> = {
    br: true,
    gzip: true,
    identity: true,
  },
): ContentEncoding | null {
  const candidates: Array<{ encoding: ContentEncoding; quality: number; order: number }> = [];
  const order: Record<ContentEncoding, number> = { br: 0, gzip: 1, identity: 2 };
  for (const encoding of ['br', 'gzip'] as const) {
    if (available[encoding] === false) continue;
    const quality = encodingQuality(header, encoding);
    if (quality > 0) candidates.push({ encoding, quality, order: order[encoding] });
  }
  candidates.sort((a, b) => b.quality - a.quality || a.order - b.order);
  const identityQuality =
    available.identity === false ? 0 : encodingQuality(header, 'identity');
  const identityExplicit = headerListsEncoding(header, 'identity');
  // Implicit identity is a fallback, not a preference: browsers always accept
  // it, but a client that listed a compressed coding expects it when allowed.
  if (
    candidates.length > 0 &&
    (!identityExplicit || candidates[0]!.quality >= identityQuality)
  ) {
    return candidates[0]!.encoding;
  }
  return identityQuality > 0 ? 'identity' : null;
}

/** True when the If-None-Match header names this entity tag (or `*`). */
export function matchesEtag(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  for (const raw of header.split(',')) {
    const value = raw.trim();
    if (value === '*') return true;
    if (value === etag || value === `W/${etag}`) return true;
  }
  return false;
}
