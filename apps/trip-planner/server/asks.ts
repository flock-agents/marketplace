import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { asks } from "./db/schema";
import { ANSWER_DEADLINE_MIN } from "./route/routes";

/** Records that the agent was asked for `key`, with what the item looked like then. A second ask for the same key replaces the first. */
export function recordAsk(kit: Kit, key: string, base: unknown, now: Date, by = "app") {
  kit.db.delete(asks).where(eq(asks.key, key)).run();
  kit.db.insert(asks).values({ key, asked_at: now.toISOString(), base: JSON.stringify(base), updated_by: by } as any).run();
}

/** Ends the wait for `key` (the agent answered). True when there was one to end. */
export function dropAsk(kit: Kit, key: string): boolean {
  const had = !!kit.db.select().from(asks).where(eq(asks.key, key)).get();
  if (had) kit.db.delete(asks).where(eq(asks.key, key)).run();
  return had;
}

/** The asks still waiting: sent less than the answer deadline ago, and the item still looks as it did at the ask (`current` gives
 *  the item's look now for a key). An answered or expired ask is dropped. Only keys starting with one of `prefixes` are looked at or dropped. Returns key to asked_at. */
export function pendingAsks(kit: Kit, now: Date, current: (key: string) => unknown, prefixes: string[],
  /** Called for an ask dropped at its deadline while the item still looks as it did (no answer changed it). */ onUnanswered?: (key: string) => void): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of kit.db.select().from(asks).all() as { id: string; key: string; asked_at: string; base: string }[]) {
    if (!prefixes.some((p) => a.key.startsWith(p))) continue; // only the reads own keys: another page's asks are never touched
    const same = JSON.stringify(current(a.key)) === a.base;
    const live = now.getTime() < Date.parse(a.asked_at) + ANSWER_DEADLINE_MIN * 60_000 && same;
    if (live) { out[a.key] = a.asked_at; continue; }
    kit.db.delete(asks).where(eq(asks.id, a.id)).run();
    if (same) onUnanswered?.(a.key);
  }
  return out;
}
