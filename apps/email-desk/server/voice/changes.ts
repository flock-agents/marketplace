// The push the page listens to (routes/voice.ts GET /api/voice/events): a mailbox's voice state changed (a crawl began or
// ended), so the page reads /api/voice again. In-process only: the crawl that changes the state runs in this process.
export type VoiceChangeListener = (accountId: string) => void;

const listeners = new Set<VoiceChangeListener>();

/** Hears every voice change until the returned function is called. */
export function onVoiceChange(fn: VoiceChangeListener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Tells every listener this mailbox's voice state changed. A failing listener never stops the others or the caller. */
export function emitVoiceChange(accountId: string): void {
  for (const fn of [...listeners]) {
    try { fn(accountId); } catch { /* a closed stream: its own abort removes it */ }
  }
}
