/**
 * Owns the one in-flight preview worker. Kept separate from the generator so
 * menu navigation can cancel synchronously without a dynamic-import race that
 * might terminate a newer preview.
 */
let worker: Worker | null = null;
let cancel: (() => void) | null = null;
let key = '';

export function previewWorkerKey(): string {
  return worker ? key : '';
}

export function setPreviewWorker(
  nextKey: string,
  next: Worker,
  cancelFn: (() => void) | null,
): void {
  worker = next;
  key = nextKey;
  cancel = cancelFn;
}

export function setPreviewWorkerCancel(next: Worker, cancelFn: () => void): void {
  if (worker === next) cancel = cancelFn;
}

export function releasePreviewWorker(next: Worker): void {
  if (worker !== next) return;
  worker = null;
  key = '';
  cancel = null;
}

export function cancelMapPreview(): void {
  const current = worker;
  const cancelCurrent = cancel;
  worker = null;
  key = '';
  cancel = null;
  if (cancelCurrent) cancelCurrent();
  else current?.terminate();
}
