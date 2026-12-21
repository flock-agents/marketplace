// A joiner's own Meal Planner setup (joiner app setup, 10 Dec): a second adult who joined the family group after the
// household was set up. Flock tells the app who is asking in its own headers (x-flock-person-id, x-flock-setup-role: joiner,
// x-flock-private-setup), never in the payload; with no role the owner's setup runs as before. The joiner is asked one
// thing, the grocery apps they order on, kept per person (HouseholdStore.joiners): the household's own apps
// (set_shopping_apps) never change. Pure: the steps and their words; routes.ts reads and writes the store.
import { appOf, type GroceryApp } from "../db/constants";
import type { OpenQuestion } from "../dailyFacts";

/** The connect step (owner, 10 Dec): offered once, after the apps question, to connect the apps they named, in the group
 *  itself like the owner's own grocery sign-ins (only email and WhatsApp go private). Each person connects their own account,
 *  even of an app the house already has: every account's orders count for the pantry. */
export const JOINER_CONNECT_STEP: "offer" | "off" = "offer";

/** The one thing to find out from a joiner, for the agent to ask in its own words. Answered by planner_joiner_apps, never by
 *  matching what was said. */
export const joinerAppsQuestion = (who: string): OpenQuestion => ({ id: "joiner_apps",
  find_out: `from ${who}, by name: which apps they order groceries on (Zepto, Blinkit, Instamart, BigBasket, Amazon or any other), or none`,
  why: "what they order counts for the home's kitchen too",
  then: `call planner_joiner_apps { apps } with the apps ${who} named (by name), or [] for none, "I don't order the groceries" or a skip. Naming them only saves them: start no sign-in. Then call planner_status and do what it says` });

/** One joiner's own setup: the apps they named ([] for none or a skip), and whether the connect offer went. */
/** `name`: their name as Flock gives it on status, so a sign-in of theirs recorded later by name (set_shopping_apps signed_in)
 *  is kept as theirs. */
export type JoinerState = { apps?: string[]; connectOffered?: boolean; name?: string };

/** Who is asking, from Flock's headers (the SDK ctx): a role of joiner runs the joiner's setup; none is the owner's. */
export type Who = { personId: string | null; role: "joiner" | null; privateSetup: "email" | "whatsapp" | null; name: string | null };

export type JoinerStep = { step: "apps" } | { step: "connect"; apps: string[] } | { step: "done" };

/** Where a joiner's setup is: the apps question until answered, then (when on) the one connect offer, then done. */
export function joinerStep(s: JoinerState | undefined, connect: "offer" | "off" = JOINER_CONNECT_STEP): JoinerStep {
  if (!s || !Array.isArray(s.apps)) return { step: "apps" };
  if (connect === "offer" && s.apps.length && !s.connectOffered) return { step: "connect", apps: s.apps };
  return { step: "done" };
}

/** joiner_apps' input, read: the apps as ids, any grocery app the family names included (constants.ts appOf; a food-delivery
 *  name or a placeholder apart), and the connect offer's mark. */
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

/** The joiner's state after joiner_apps: only what was sent changes (their name, kept by status, stays). */
export function nextJoinerState(cur: JoinerState | undefined, read: { apps?: GroceryApp[]; connectOffered?: boolean }): JoinerState {
  return { ...cur, ...(read.apps !== undefined ? { apps: read.apps } : {}), ...(read.connectOffered !== undefined ? { connectOffered: read.connectOffered } : {}) };
}

/** A sign-in's person (set_shopping_apps signed_in) as a joiner's connection: `joiner:<personId>` of the joiner with that
 *  name (first name or full), else null. */
export function joinerByName(joiners: Record<string, JoinerState>, person: string): string | null {
  const low = (t: string) => t.trim().toLowerCase();
  const p = low(person);
  if (!p) return null;
  const hit = Object.entries(joiners).find(([, j]) => j.name && (low(j.name) === p || low(j.name).split(/\s+/)[0] === p.split(/\s+/)[0]));
  return hit ? `joiner:${hit[0]}` : null;
}
