// Rows an older build made from memory's dated facts (Part B §3, until 2.2.0). Facts no longer become events: the tick only
// withdraws such a row once its fact has left the platform's SNAPSHOT (R36). Google events are never touched here.
import type { PlatformContext, EventFactWire } from "@flock/app-sdk";
import { listFactEvents, deleteFactEvent, factEventKey } from "./store";

/** Withdraw-only (2.2.1): since 2.2.0 facts no longer become events, but rows an older build made are still listed. Each tick,
 *  a stored fact row whose fact the platform's snapshot no longer holds is withdrawn. Flock leaves out of that snapshot a
 *  fact behind an event a group now holds (sorted to Family, taken into a family trip, handed over), so the family's event
 *  leaves this calendar. Nothing is ever created or updated here, and a failed or missing snapshot changes nothing. */
export async function withdrawFactEvents(platform: PlatformContext) {
  const out = { ok: false, withdrawn: 0 } as { ok: boolean; withdrawn: number; reason?: string };
  const stored = listFactEvents();
  if (!stored.length) return { ...out, ok: true };
  const read = (platform.memory as any)?.eventFacts as undefined | (() => Promise<any>);
  if (typeof read !== "function") return { ...out, reason: "eventFacts unsupported" };
  let res: any;
  try { res = await read.call(platform.memory); } catch (err: any) { res = { ok: false, reason: err?.message ?? String(err) }; }
  // Never read a failure as "no facts": that would withdraw every fact event.
  if (!res?.ok || !Array.isArray(res.data?.facts)) {
    console.warn(`[calendar-desk] fact snapshot unavailable: ${res?.reason ?? "bad payload"}: fact events unchanged`);
    return { ...out, reason: res?.reason ?? "bad payload" };
  }
  const held = new Set((res.data.facts as EventFactWire[]).map((f) => factEventKey(f.id)));
  for (const e of stored) {
    if (held.has(e.eventKey)) continue;
    deleteFactEvent(e.accountId, e.eventKey);
    out.withdrawn++;
    console.log(`[calendar-desk] fact event ${e.eventKey} withdrawn: its fact left the snapshot`);
  }
  return { ...out, ok: true };
}
