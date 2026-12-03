interface QueueItemView {
  defId: string;
  progress: number;
}

interface QueueRun {
  defId: string;
  /** Index of the first item in the underlying queue. */
  start: number;
  /** Number of consecutive copies collapsed into this row. */
  count: number;
  /** Progress of the first item; later copies have not started. */
  progress: number;
}

/**
 * Collapse only consecutive identical units. A queue such as
 * rifle, rifle, rifle, scout, scout, rifle remains three visual runs rather
 * than one aggregate rifle row, which preserves the player's production order.
 */
export function groupConsecutiveQueue(
  queue: readonly QueueItemView[],
): QueueRun[] {
  const runs: QueueRun[] = [];
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i]!;
    const previous = runs[runs.length - 1];
    if (previous && previous.defId === item.defId) {
      previous.count++;
      continue;
    }
    runs.push({
      defId: item.defId,
      start: i,
      count: 1,
      progress: item.progress,
    });
  }
  return runs;
}
