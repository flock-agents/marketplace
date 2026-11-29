// Who a plan or a shopping list is sent to (spec "Visitors, guests and stays", owner): the people who usually live at home and
// whoever decides, cooks or shops. Visitors (usually_home 0) and a meal's guests are counted as eaters, never sent to.
// Each real person once (setup-order spec D4): a waitlist placeholder ("spouse", "kid", "parents") once the chat named who it
// stands for, or a second row of a person already there ("Shiva" beside "Shiva Shankar"; "Agasti" the family corrected to
// "Agastya"), is that person, never a recipient of its own.
import { asc } from "drizzle-orm";
import { people } from "./db/schema";
import { getHouse, type Db } from "./family";
import { statusHousehold } from "./setupStatus";
import { getRoles } from "./roles";
import { listCooks } from "./profiles";

/** The line the agent is told with a `send_to`. */
export const SEND_TO_LINE = "Send it only to the people in `send_to`; never to visitors or guests.";

type Person = { name: string; active: number | null; usually_home: number | null; relationship?: string | null; label?: string | null; group?: string | null;
  said?: string | null };

/** The relationship words a waitlist placeholder is saved under, by the one tie each names (a "parents" placeholder is the
 *  father the chat named). */
const TIES: Record<string, string[]> = {
  spouse: ["spouse", "wife", "husband", "partner"],
  child: ["kid", "kids", "child", "children", "son", "daughter", "baby"],
  parent: ["parents", "parent", "father", "mother", "dad", "mom", "mum"],
};
const low = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const tieOf = (word: string | null | undefined): string | null => Object.entries(TIES).find(([, ws]) => ws.includes(low(word)))?.[0] ?? null;
/** A row standing for someone not yet named: saved with no words of the family's, its name its relationship or its label. */
const isPlaceholder = (p: Person) => !p.said && (low(p.name) === low(p.relationship) || (!!p.label && low(p.name) === low(p.label)));
/** Everything the family said of a person, with what it replaced. */
const saidOf = (p: Person): string => {
  try { const s = JSON.parse(p.said ?? "null"); return s ? [s.quote, ...(s.history ?? []).map((h: { quote?: string }) => h.quote)].filter(Boolean).join(" ") : ""; }
  catch { return ""; }
};
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The family's people as recipients, each real person once, with the names the left-out rows went by: a placeholder whose
 *  tie a named person holds (else a named person of no tie said, in no other group), a person's first name beside their full
 *  name, and a name the family corrected ("Agastya (not Agasti)"). */
function realPeople(family: Person[]): { kept: Person[]; alias: Map<string, string> } {
  const home = family.filter((p) => p.active !== 0 && p.usually_home !== 0);
  const alias = new Map<string, string>();
  const gone = new Set<Person>();
  const named = home.filter((p) => !isPlaceholder(p));
  // A name the family said is not this person's ("Son's name is Agastya (not Agasti)").
  for (const p of named) for (const q of named) {
    if (p !== q && !gone.has(p) && new RegExp(`\\bnot\\s+${escape(q.name.trim())}\\b`, "i").test(saidOf(p))) { gone.add(q); alias.set(low(q.name), p.name); }
  }
  // A first name beside the full name of the same person ("Shiva", "Shiva Shankar").
  for (const p of named) for (const q of named) {
    if (p !== q && !gone.has(p) && !gone.has(q) && !low(q.name).includes(" ") && low(p.name).startsWith(`${low(q.name)} `)) { gone.add(q); alias.set(low(q.name), p.name); }
  }
  // A placeholder the chat has named: by its tie first, then anyone named with no tie said (not someone of another group).
  const claimed = new Set<Person>();
  const free = named.filter((p) => !gone.has(p) && low(p.relationship) !== "self");
  for (const ph of home.filter(isPlaceholder)) {
    const tie = tieOf(ph.relationship) ?? tieOf(ph.name);
    const fits = (p: Person) => !claimed.has(p) && (!ph.group || !p.group || low(ph.group) === low(p.group));
    const who = free.find((p) => fits(p) && !!tie && tieOf(p.relationship) === tie) ?? free.find((p) => fits(p) && !p.relationship);
    if (!who) continue;
    claimed.add(who); gone.add(ph); alias.set(low(ph.name), who.name);
  }
  return { kept: home.filter((p) => !gone.has(p)), alias };
}

/** The names to send to: active people usually home (each real person once), then the role holders, once each (case-insensitive). */
export function recipients(family: Person[], roleHolders: string[]): string[] {
  const { kept, alias } = realPeople(family);
  const seen = new Set<string>();
  return [...kept.map((p) => p.name), ...roleHolders.map((n) => alias.get(low(n)) ?? n)].map((n) => n.trim())
    .filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
}

/** recipients for this app's family: its saved roles (who decides, who shops), the household's named cooks and its own cooks
 *  (`household`: Flock's facts, read only for the help's cooks). */
export function sendTo(db: Db, household: unknown): string[] {
  const family = db.select().from(people).orderBy(asc(people.created_at)).all();
  // The cooks with a name (the cooks list, design: several cooks; else the house's one cook of an install from before it).
  const cooks = [...listCooks(db).map((c) => c.name), getHouse(db).cook_name].filter((n): n is string => !!n);
  const roles = getRoles(db);
  return recipients(family, [...roles.decides, ...roles.shops, ...statusHousehold(household).cookNames, ...cooks]);
}
