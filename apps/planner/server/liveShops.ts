// Which grocery apps are connected, and whose account each is: asked of Flock, never kept here (owner 22 Dec: "Meal planner
// shouldn't be tracking connections, it should check the status in real time when needed"; "if meal planner needs to know the
// owner then the connection/account check tool can give the owner as well"). Flock grants the planner each shop its agent
// connects (its grocery order sync), and the planner's connector list (ctx.connectors.list, Flock >= 0.35.1) says whether each
// one is ready now and whose its ready accounts are. A shop's connector is the app Flock named with it (shop_connected, kept in
// shop_reads), else the known app its id names (Zepto's connector); any other connector granted to the app is no shop. Whose
// an account is goes by the person's name, as a sign-in names them (the household's person, else a joiner), else the owner's.
// Read before each request the app answers, before each reminder run and after each change (the start rules read it then);
// the routes and checks read the answer (liveShops).
import { appOf, knownAppOf, type GroceryApp } from "./db/constants";
import { shop_reads } from "./db/schema";
import { householdStore } from "./core/householdStore";
import { OWNER_ID, personOf, type Connection } from "./core/grocery";
import { joinerByName } from "./core/joinerSetup";
import type { Db } from "./family";

/** One connector as Flock lists it for the app: whose each ready account is, by person id and name. */
export type ListedConnector = { skillId: string; ready: boolean; people?: Array<{ person: string; name: string | null }> };
/** The connected apps, and whose account each one is (tree ids; `joiner:<id>` for a joiner). */
export type LiveShops = { apps: GroceryApp[]; connections: Connection[] };

const NONE: LiveShops = { apps: [], connections: [] };
let lastRead: LiveShops = NONE;
let source: () => LiveShops = () => lastRead;

/** The grocery apps connected and whose they are, as Flock last said. */
export const liveShops = (): LiveShops => source();

/** Asks Flock which connectors are ready and keeps the answer. A failed ask leaves the last answer: nothing reads as signed
 *  out on a guess. The SDK answers a failed list as empty, and Flock lists every shop granted to the app, ready or not, so an
 *  empty list is no answer. */
export async function readConnectedShops(db: Db, list: () => Promise<ListedConnector[]>): Promise<LiveShops> {
  let listed: ListedConnector[];
  try { listed = await list(); } catch { return lastRead; }
  if (!listed.length) return lastRead;
  const named = new Map<string, string>();
  for (const r of db.select({ app: shop_reads.app, skill: shop_reads.skill }).from(shop_reads).all()) if (r.skill) named.set(r.skill, r.app);
  const store = householdStore(db, () => {});
  const stored = store.load();
  const whose = (name: string | null): string => (name && (personOf(stored, name) ?? joinerByName(store.joiners(), name))) || OWNER_ID;
  const connections: Connection[] = [];
  for (const c of listed.filter((x) => x.ready)) {
    const app = named.has(c.skillId) ? appOf(named.get(c.skillId)) : knownAppOf(c.skillId);
    if (!app) continue;
    for (const p of c.people?.length ? c.people : [{ person: "", name: null }]) {
      const person = whose(p.name);
      if (!connections.some((x) => x.app === app && x.person === person)) connections.push({ app, person });
    }
  }
  lastRead = { apps: [...new Set(connections.map((c) => c.app))], connections };
  return lastRead;
}

/** Flock's connector list, from the platform; none on a platform that gives no list. */
export function connectorList(platform: unknown): () => Promise<ListedConnector[]> {
  const connectors = (platform as { connectors?: { list?: () => Promise<ListedConnector[]> } } | null | undefined)?.connectors;
  return async () => (typeof connectors?.list === "function" ? await connectors.list.call(connectors) : []);
}

/** Tests: where liveShops reads from (null: Flock's last answer, as the app runs). */
export function _liveShopsFromForTesting(from: (() => LiveShops) | null): void {
  source = from ?? (() => lastRead);
  if (!from) lastRead = NONE;
}
