/** Keeps only the newest request's answer: an older one that settles later (a slow read overtaken by a newer one) is dropped,
 *  so a page never goes back to stale data. Pure, for useApi. */
export function latestOnly() {
  let n = 0;
  return async <T>(run: () => Promise<T>, onData: (v: T) => void, onError?: (e: unknown) => void, onDone?: () => void): Promise<void> => {
    const mine = ++n;
    try { const v = await run(); if (mine === n) onData(v); }
    catch (e) { if (mine === n) onError?.(e); }
    finally { if (mine === n) onDone?.(); }
  };
}
