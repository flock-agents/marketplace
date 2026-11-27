// Who a plan or a shopping list is sent to (spec "Visitors, guests and stays", owner): the people who usually live at home and
// whoever decides, cooks or shops. Visitors (usually_home 0) and a meal's guests are counted as eaters, never sent to.
import { asc } from "drizzle-orm";
import { people } from "./db/schema";
import { getHouse, type Db } from "./family";
import { statusHousehold } from "./setupStatus";
import { listCooks } from "./profiles";

/** The line the agent is told with a `send_to`. */
export const SEND_TO_LINE = "Send it only to the people in `send_to`; never to visitors or guests.";

type Person = { name: string; active: number | null; usually_home: number | null };

/** The names to send to: active people usually home, then the role holders, once each (case-insensitive). */
export function recipients(family: Person[], roleHolders: string[]): string[] {
  const home = family.filter((p) => p.active !== 0 && p.usually_home !== 0).map((p) => p.name);
  const seen = new Set<string>();
  return [...home, ...roleHolders].map((n) => n.trim()).filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
}

/** recipients for this app's family and the household facts Flock holds (`household`: none read, only the saved cook). */
export function sendTo(db: Db, household: unknown): string[] {
  const family = db.select().from(people).orderBy(asc(people.created_at)).all();
  // The cooks with a name (the cooks list, design: several cooks; else the house's one cook of an install from before it).
  const cooks = [...listCooks(db).map((c) => c.name), getHouse(db).cook_name].filter((n): n is string => !!n);
  return recipients(family, [...statusHousehold(household).roleHolders, ...cooks]);
}
