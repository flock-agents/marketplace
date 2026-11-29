import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";

/** The trip's first real data (a booking, or a route set for it) ends the sample trip: the samples go the way the kit's Clear
 *  does (one undoable change group), as the person or agent who sent it. With no identity (the app itself) the kit refuses,
 *  and the samples stay. */
export async function clearSamples(hono: Hono<any>, kit: Pick<Kit, "sqlite">, agent?: string, user?: string) {
  const left = kit.sqlite.query("SELECT count(*) AS n FROM _samples").get() as { n: number } | null;
  if (!left?.n) return;
  const headers: Record<string, string> = agent ? { "x-flock-agent": agent } : user ? { "x-flock-user": user } : {};
  if (!Object.keys(headers).length) return;
  await hono.request("/api/_data/_samples/clear", { method: "POST", headers });
}
