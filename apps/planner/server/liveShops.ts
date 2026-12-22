// Which grocery apps are connected: asked of Flock, never kept here (owner 22 Dec: "Meal planner shouldn't be tracking
// connections, it should check the status in real time when needed"). Flock grants the planner each shop its agent connects
// (its grocery order sync), and the planner's connector list (ctx.connectors.list, Flock >= 0.35.1) says whether each one is
// ready now. An account belongs to the agent it is connected to, so whoever connected it, it is the home's. A shop's
// connector is the app Flock named with it (shop_connected, kept in shop_reads), else the known app its id names (Zepto's
// connector); any other connector granted to the app is no shop.
// Read before each request the app answers, and once as it starts; the routes and checks then read the answer (connectedShops).
import { appOf, knownAppOf, type GroceryApp } from "./db/constants";
import { shop_reads } from "./db/schema";
import type { Db } from "./family";

/** One connector as Flock lists it for the app. */
export type ListedConnector = { skillId: string; ready: boolean };

let lastRead: GroceryApp[] = [];
let source: () => GroceryApp[] = () => lastRead;

/** The grocery apps connected, as Flock last said. */
export const connectedShops = (): GroceryApp[] => source();

/** Asks Flock which connectors are ready and keeps the answer for this request. A failed ask leaves the last answer: nothing
 *  reads as signed out on a guess. The SDK answers a failed list as empty, and Flock lists every shop granted to the app, ready
 *  or not, so an empty list is no answer. */
export async function readConnectedShops(db: Db, list: () => Promise<ListedConnector[]>): Promise<GroceryApp[]> {
  let listed: ListedConnector[];
  try { listed = await list(); } catch { return lastRead; }
  if (!listed.length) return lastRead;
  const named = new Map<string, string>();
  for (const r of db.select({ app: shop_reads.app, skill: shop_reads.skill }).from(shop_reads).all()) if (r.skill) named.set(r.skill, r.app);
  lastRead = [...new Set(listed.filter((c) => c.ready).map((c) => (named.has(c.skillId) ? appOf(named.get(c.skillId)) : knownAppOf(c.skillId))).filter((a): a is GroceryApp => !!a))];
  return lastRead;
}

/** Flock's connector list, from the platform; none on a platform that gives no list. */
export function connectorList(platform: unknown): () => Promise<ListedConnector[]> {
  const connectors = (platform as { connectors?: { list?: () => Promise<ListedConnector[]> } } | null | undefined)?.connectors;
  return async () => (typeof connectors?.list === "function" ? await connectors.list.call(connectors) : []);
}

/** Tests: where connectedShops reads from (null: Flock's last answer, as the app runs). */
export function _connectedShopsFromForTesting(from: (() => GroceryApp[]) | null): void {
  source = from ?? (() => lastRead);
  if (!from) lastRead = [];
}
