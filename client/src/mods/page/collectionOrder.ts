// Row whose midpoint is below the pointer; used as the load-order drop index.
export function dropIndexAt(clientY: number, mids: readonly number[]): number {
  if (mids.length === 0) return 0;
  for (let i = 0; i < mids.length; i++) {
    if (clientY < mids[i]!) return i;
  }
  return mids.length - 1;
}
