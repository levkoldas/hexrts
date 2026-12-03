import { encodeServerInputsBounded } from '../src/net/inputCodec';
import type { PlayerBatch } from '../src/net/protocol';

interface TrimmedFanout {
  payload: Uint8Array | null;
  batches: PlayerBatch[];
  offenders: Set<number>;
}

/**
 * Remove the largest contributing batches until the aggregate fits the
 * recipient budget. Only senders whose batches were removed are blamed, so a
 * flood does not disconnect peers whose small batches shared the tick.
 */
export function trimInputFanout(
  tick: number,
  batches: readonly PlayerBatch[],
  availableFor: (offenders: ReadonlySet<number>) => number,
): TrimmedFanout {
  let remaining = batches.slice();
  let payload = encodeServerInputsBounded(tick, remaining);
  const offenders = new Set<number>();
  if (!payload) return { payload: null, batches: remaining, offenders };
  while (remaining.length > 0) {
    const available = availableFor(offenders);
    if (!Number.isFinite(available) || payload.byteLength <= available) break;
    let largest = -1;
    let largestSize = -1;
    for (let index = 0; index < remaining.length; index++) {
      const batch = remaining[index]!;
      const size =
        encodeServerInputsBounded(tick, [batch])?.byteLength ?? Number.POSITIVE_INFINITY;
      if (size > largestSize) {
        largestSize = size;
        largest = index;
      }
    }
    if (largest < 0) break;
    offenders.add(remaining[largest]!.player);
    remaining = remaining.filter((_, index) => index !== largest);
    if (!remaining.length) {
      payload = null;
      break;
    }
    payload = encodeServerInputsBounded(tick, remaining);
    if (!payload) break;
  }
  return { payload, batches: remaining, offenders };
}
