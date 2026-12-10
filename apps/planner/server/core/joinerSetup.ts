// A joiner's own Meal Planner setup (joiner app setup, 10 Dec): a second adult who joined the family group after the
// household was set up. Flock tells the app who is asking in its own headers (x-flock-person-id, x-flock-setup-role: joiner,
// x-flock-private-setup), never in the payload; with no role the owner's setup runs as before. The joiner is asked one
// thing, the grocery apps they order on, kept per person (HouseholdStore.joiners): the household's own apps
// (set_shopping_apps) never change. Pure: the steps and their words; routes.ts reads and writes the store.
import { appOf, type GroceryApp } from "../db/constants";

/** The connect step waits on the owner's grocery sign-in decision (sign-ins in the group, or privately through the PA):
 *  "off" until the owner decides; "offer" offers once to connect the apps they named. */
export const JOINER_CONNECT_STEP: "offer" | "off" = "off";

export const JOINER_APPS_ASK = "Which apps do you order groceries on: Zepto, Blinkit, Instamart, BigBasket or Amazon? Or none?";

/** One joiner's own setup: the apps they named ([] for none or a skip), and whether the connect offer went. */
export type JoinerState = { apps?: string[]; connectOffered?: boolean };

/** Who is asking, from Flock's headers (the SDK ctx): a role of joiner runs the joiner's setup; none is the owner's. */
export type Who = { personId: string | null; role: "joiner" | null; privateSetup: "email" | "whatsapp" | null; name: string | null };

export type JoinerStep = { step: "apps" } | { step: "connect"; apps: string[] } | { step: "done" };

/** Where a joiner's setup is: the apps question until answered, then (when on) the one connect offer, then done. */
export function joinerStep(s: JoinerState | undefined, connect: "offer" | "off" = JOINER_CONNECT_STEP): JoinerStep {
  if (!s || !Array.isArray(s.apps)) return { step: "apps" };
  if (connect === "offer" && s.apps.length && !s.connectOffered) return { step: "connect", apps: s.apps };
  return { step: "done" };
}

/** joiner_apps' input, read: the apps as ids (unknown names apart), and the connect offer's mark. */
export function readJoinerApps(b: Record<string, unknown>): { apps?: GroceryApp[]; unknown: string[]; connectOffered?: boolean; error?: string } {
  const out: { apps?: GroceryApp[]; unknown: string[]; connectOffered?: boolean; error?: string } = { unknown: [] };
  if (b.apps !== undefined) {
    if (!Array.isArray(b.apps) || b.apps.some((a) => typeof a !== "string"))
      return { ...out, error: "apps must be a list of app names ([] for none or a skip)" };
    const ids: GroceryApp[] = [];
    for (const a of b.apps as string[]) {
      const id = appOf(a);
      if (id) { if (!ids.includes(id)) ids.push(id); } else if (a.trim()) out.unknown.push(a.trim());
    }
    out.apps = ids;
  }
  if (b.connect_offered !== undefined) {
    if (typeof b.connect_offered !== "boolean") return { ...out, error: "connect_offered must be true or false" };
    out.connectOffered = b.connect_offered;
  }
  if (out.apps === undefined && out.connectOffered === undefined) return { ...out, error: "apps is required: the apps they named, [] for none or a skip" };
  return out;
}

/** The joiner's state after joiner_apps: only what was sent changes. */
export function nextJoinerState(cur: JoinerState | undefined, read: { apps?: GroceryApp[]; connectOffered?: boolean }): JoinerState {
  return { ...cur, ...(read.apps !== undefined ? { apps: read.apps } : {}), ...(read.connectOffered !== undefined ? { connectOffered: read.connectOffered } : {}) };
}
