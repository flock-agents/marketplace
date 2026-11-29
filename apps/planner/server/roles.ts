// Who decides the meals and who buys the groceries (house.roles): the planner's own data, read from the family's words by the
// update read, never from Flock's household facts. The plan and the shopping list go to them (recipients.ts); the setup's
// roles question is done once something is saved here.
import { asc, eq } from "drizzle-orm";
import { house, people } from "./db/schema";
import { getHouse, isObject, type Db } from "./family";
import { isHouseWord } from "./profiles";
import type { Change } from "./slotStore";

export type HouseRoles = { decides: string[]; shops: string[] };
const NONE: HouseRoles = { decides: [], shops: [] };

const names = (v: unknown): string[] => (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean);
const uniqNames = (xs: string[]): string[] => xs.filter((x, i) => xs.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i);

/** The roles saved; none when nothing is. */
export function getRoles(db: Db): HouseRoles {
  try {
    const v = JSON.parse(getHouse(db).roles ?? "null");
    return isObject(v) ? { decides: names(v.decides), shops: names(v.shops) } : NONE;
  } catch { return NONE; }
}

export const hasRoles = (r: HouseRoles): boolean => r.decides.length > 0 || r.shops.length > 0;

/** Each name as the planner's people write it (any capitals); a name of no one saved yet stays as said. */
export function matchPeople(said: string[], known: string[]): string[] {
  return uniqNames(said.map((n) => known.find((k) => k.toLowerCase() === n.toLowerCase()) ?? n));
}

/** The roles a read gives ({ decides?, shops? }), its names matched to the planner's people; null when it gives none. A
 *  household word ("we", "the family") names no one: the role is left to be asked. */
export function rolesOfRead(v: unknown, known: string[]): Partial<HouseRoles> | null {
  if (!isObject(v)) return null;
  const people = (x: unknown) => names(x).filter((n) => !isHouseWord(n));
  const out: Partial<HouseRoles> = {};
  if (people(v.decides).length) out.decides = matchPeople(people(v.decides), known);
  if (people(v.shops).length) out.shops = matchPeople(people(v.shops), known);
  return Object.keys(out).length ? out : null;
}

/** Saves what the read gave over what was saved: a role it names is replaced whole, the other kept. Inside a commit. */
export function saveRoles(tx: Db, given: Partial<HouseRoles>, by: string, changes: Change[]): HouseRoles {
  const h = getHouse(tx);
  const next = { ...getRoles(tx), ...given };
  tx.update(house).set({ roles: JSON.stringify(next), updated_at: new Date().toISOString(), updated_by: by }).where(eq(house.id, h.id)).run();
  changes.push(["house", h.id, "update", by]);
  return next;
}

/** The roles in plain words, for the status and `saved`; "" when none. */
export function rolesSaid(r: HouseRoles): string {
  const join = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
  return [r.decides.length ? `${join(r.decides)} decide${r.decides.length > 1 ? "" : "s"} the meals` : "",
    r.shops.length ? `${join(r.shops)} buy${r.shops.length > 1 ? "" : "s"} the groceries` : ""].filter(Boolean).join("; ");
}

/** The planner's active people's names, oldest first. */
export const peopleNames = (db: Db): string[] => db.select({ name: people.name, active: people.active }).from(people).orderBy(asc(people.created_at)).all()
  .filter((p) => p.active !== 0).map((p) => p.name);

/** The words that say each role ("Kritika decides what gets cooked", "she orders the groceries"). */
const ROLE_WORDS: Record<keyof HouseRoles, RegExp> = {
  decides: /\b(?:decid\w*|plans?|planning|what (?:to|gets|we) cook|takes? care of the cooking|in charge)\b/i,
  shops: /\b(?:orders?|ordering|buys?|buying|shops?|shopping|groceries|grocery)\b/i,
};
/** A role kept only for someone the family's own lines give it to (manual test 30 Nov: "Yogesh decides the meals; Yogesh buys
 *  the groceries" was never said): a line with the role's words that names them, or their own line saying it of themselves. */
export function rolesSaidIn(given: Partial<HouseRoles>, lines: readonly { who: string | null; text: string }[]): Partial<HouseRoles> | null {
  const out: Partial<HouseRoles> = {};
  for (const k of Object.keys(given) as (keyof HouseRoles)[]) {
    const kept = (given[k] ?? []).filter((n) => lines.some((l) => ROLE_WORDS[k].test(l.text)
      && (new RegExp(`\\b${n.split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(l.text) || (!!l.who && l.who.toLowerCase() === n.toLowerCase() && /\b(?:i|me|myself)\b/i.test(l.text)))));
    if (kept.length) out[k] = kept;
  }
  return Object.keys(out).length ? out : null;
}
