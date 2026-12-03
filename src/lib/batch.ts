// Doing a list of things one at a time over a bad connection: photos from
// the night, uploaded from a theater lobby. Pure, so it is unit-tested.
//
// One failure does not stop the rest. Each item gets a second try before it
// counts as failed, and the failed ones come back so they can be tried again
// later with one tap.

export interface BatchResult<T> {
  done: number;
  failed: T[];
}

export async function runBatch<T>(
  items: T[],
  work: (item: T) => Promise<void>,
  onProgress: (finished: number, total: number) => void = () => {},
  tries = 2,
): Promise<BatchResult<T>> {
  let done = 0;
  const failed: T[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    let ok = false;
    for (let attempt = 0; attempt < tries && !ok; attempt += 1) {
      try {
        await work(item);
        ok = true;
      } catch {
        // Tried again below, or counted as failed.
      }
    }
    if (ok) done += 1;
    else failed.push(item);
    onProgress(index + 1, items.length);
  }
  return { done, failed };
}
