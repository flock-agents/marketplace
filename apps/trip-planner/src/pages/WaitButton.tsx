import { useEffect, useState, type ComponentProps } from "react";
import { Button } from "../flock/ui";
import { ANSWER_DEADLINE_MIN, isWaiting, waitingWord, type WaitAction } from "./wait";

type Look = Pick<ComponentProps<typeof Button>, "variant" | "size" | "icon">;

/** A button that asks the agent: while it waits it shows a spinner and its word, and cannot be pressed again. */
export function WaitButton({ action, waiting, onClick, children, ...look }: Look & { action: WaitAction; waiting: boolean; onClick: () => void; children: string }) {
  return <Button {...look} loading={waiting} onClick={onClick}>{waiting ? waitingWord(action) : children}</Button>;
}

/** A WaitButton driven by the server: `askedAt` is when the app recorded this ask (null when none is pending). The server drops the ask
 *  when the answer lands; this also lets go at the deadline on a page left open. While the call itself is in flight it waits too. */
export function AskButton({ action, askedAt = null, ask, children, ...look }: Look & { action: WaitAction; askedAt?: string | null; ask: () => Promise<unknown> | void; children: string }) {
  const [sending, setSending] = useState(false);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!askedAt) return;
    setNow(new Date());
    const t = setTimeout(() => setNow(new Date()), Math.max(0, ANSWER_DEADLINE_MIN * 60_000 + 50 - (Date.now() - Date.parse(askedAt))));
    return () => clearTimeout(t);
  }, [askedAt]);
  const send = async () => {
    if (sending) return;
    setSending(true);
    try { await ask(); } catch { /* the page shows the refusal */ } finally { setSending(false); }
  };
  return <WaitButton {...look} action={action} waiting={sending || isWaiting(askedAt, null, now)} onClick={send}>{children}</WaitButton>;
}
