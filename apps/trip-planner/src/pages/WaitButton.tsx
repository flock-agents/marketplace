import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Button } from "../flock/ui";
import { ANSWER_DEADLINE_MIN, isWaiting, waitingWord, type WaitAction } from "./wait";

type Look = Pick<ComponentProps<typeof Button>, "variant" | "size" | "icon">;

/** A button that asks the agent: while it waits it shows a spinner and its word, and cannot be pressed again. */
export function WaitButton({ action, waiting, onClick, children, ...look }: Look & { action: WaitAction; waiting: boolean; onClick: () => void; children: string }) {
  return <Button {...look} loading={waiting} onClick={onClick}>{waiting ? waitingWord(action) : children}</Button>;
}

/** A WaitButton that keeps its own wait: it starts when the ask is sent, ends when `signal` (what the answer changes on the page:
 *  the options, the lines, the booking state) differs from what it was at the ask, and is released after the answer deadline. */
export function AskButton({ action, signal, ask, children, ...look }: Look & { action: WaitAction; signal: string; ask: () => Promise<unknown> | void; /* resolves false (or throws) when the ask did not go: the button is released at once */ children: string }) {
  const [sentAt, setSentAt] = useState<string | null>(null);
  const [answeredAt, setAnsweredAt] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const at = useRef(signal);
  useEffect(() => { if (sentAt && !answeredAt && signal !== at.current) setAnsweredAt(new Date().toISOString()); }, [signal, sentAt, answeredAt]);
  useEffect(() => {
    if (!sentAt || answeredAt) return;
    const t = setTimeout(() => setNow(new Date()), ANSWER_DEADLINE_MIN * 60_000 + 50 - (Date.now() - Date.parse(sentAt)));
    return () => clearTimeout(t);
  }, [sentAt, answeredAt]);
  const send = async () => {
    at.current = signal;
    setAnsweredAt(null);
    const t = new Date();
    setNow(t);
    setSentAt(t.toISOString());
    try { if ((await ask()) === false) setSentAt(null); } catch { setSentAt(null); }
  };
  return <WaitButton {...look} action={action} waiting={isWaiting(sentAt, answeredAt, now)} onClick={send}>{children}</WaitButton>;
}
