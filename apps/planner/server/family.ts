// The house row, the shopping apps and the Family page's read. Who is in the family, their food and the cook are the household
// model (core/householdStore.ts), written only by the cycle; the Family page shows it in the shape it always read.
import type { Context, Hono } from "hono";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { asc, eq } from "drizzle-orm";
import { _settings } from "@flock/app-kit";
import { house } from "./db/schema";
import { appOf, NEW_DISHES_CHOICES, SETTINGS, SHOP_APPS, type GroceryApp } from "./db/constants";
import { WEEKDAYS, type Weekday } from "./dates";
import type { HouseholdStore } from "./core/householdStore";
import type { Household } from "./core/types";

export type Db = BunSQLiteDatabase<any>;
/** Tell live pages a row changed, and who changed it (the kit's emitChange). */
export type Emit = (table: string, id: string, op: "insert" | "update" | "delete", by: string) => void;

/** A person or group as the Family page reads it. */
export type PersonRow = { id: string; name: string; relationship: string | null; group: string | null; portions: string | null; diet: string | null };
/** A meal of the day as the Family page reads it. */
export type FamilySlot = { name: string; days: string[]; usual_people: string[]; skip_days: { day: string; skip: string }[] };
/** A requirement as the Family page reads it: its words, who, when, hard or soft. */
export type FamilyRule = { id: string; text: string; who: string | null; days: string[]; hard: boolean; quote: string };
export type HouseRow = typeof house.$inferSelect;
/** One visit of the cook: when they come, and the meals that visit makes when the family said. */
export type CookVisit = { at: string; meals?: string[] };
/** A visit as saved: setup keeps one said by its meals alone, with no clock time (spec §6.3, §9.3: "morning" is no time). */
export type SavedVisit = { at?: string; meals?: string[] };
/** The house row with its lists read: what the routes answer with. Every day is planned; a meal not cooked at home is a slot's
 *  skip_days (slotStore.ts). */
export type HouseView = Omit<HouseRow, "cook_days" | "connected_apps" | "history_synced" | "cuisines"> &
  { cook_days: Weekday[]; cook_visits: CookVisit[];
    /** The meals of each visit said with no time (setup: "she comes in the morning for breakfast and lunch"), in order. */
    cook_meal_visits: string[][]; connected_apps: GroceryApp[]; history_synced: HistorySynced;
    /** The family's cuisine profile (kinds.json cuisines); null = not read yet. */
    cuisines: string[] | null };
/** How far each app's order history was read, by reader: whoever gave the orders (`agent:<id>`, a person's own agent reading
 *  that person's account). `*` is a date kept before readers were told apart. */
export type HistorySynced = Record<string, Record<string, string>>;
export const ANY_READER = "*";

/** The household's one row, made the first time anything asks for it. */
export function getHouse(db: Db): HouseRow {
  const row = db.select().from(house).orderBy(asc(house.created_at)).limit(1).get();
  return row ?? db.insert(house).values({ updated_by: "app" }).returning().get();
}

export const list = <T>(json: string | null): T[] => { try { const v = json ? JSON.parse(json) : []; return Array.isArray(v) ? v : []; } catch { return []; } };

/** house.history_synced read: `{ app: { reader: date } }`, an app read per shop account under "<app>:<account>"; a plain date (an install from before) is under ANY_READER. */
function historySynced(json: string | null): HistorySynced {
  let v: unknown = null;
  try { v = json ? JSON.parse(json) : null; } catch { /* unreadable: nothing read yet */ }
  const out: HistorySynced = {};
  if (!isObject(v)) return out;
  for (const [app, read] of Object.entries(v)) {
    if (typeof read === "string") out[app] = { [ANY_READER]: read };
    else if (isObject(read)) out[app] = Object.fromEntries(Object.entries(read).filter((e): e is [string, string] => typeof e[1] === "string"));
  }
  return out;
}

/** How far `reader` read `app`'s order history, or null. `legacy`: a date from before readers were told apart counts as this
 *  reader's (true only for the app's own paired agent, which was the one reading then). */
export function readUntil(synced: HistorySynced, app: string, reader: string, legacy = false): string | null {
  return synced[app]?.[reader] ?? (legacy ? synced[app]?.[ANY_READER] : undefined) ?? null;
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
/** set_shopping_apps' answer when an app it names is not connected: saving an app is not signing in to it. */
export const NAMED_ONLY = "Saved only: nothing is signed in. Offer once to connect it, and start a sign-in only on that yes, at once, in the chat you are in.";
/** The cook's visits from `cook_arrival`: one plain "HH:MM" (every row before a cook could come twice) is one visit; a cook who
 *  comes more than once, or whose visit names its meals, is kept as a JSON list. Earliest first. A visit with its meals and
 *  no time (setup, D10) is kept too. */
export function cookVisits(arrival: string | null): SavedVisit[] {
  if (!arrival) return [];
  if (CLOCK.test(arrival)) return [{ at: arrival }];
  return list<SavedVisit>(arrival).filter((v) => isObject(v) && (typeof v.at === "string" ? CLOCK.test(v.at)
    : v.at === undefined && Array.isArray(v.meals) && v.meals.length > 0));
}

export function houseView(row: HouseRow): HouseView {
  // The page's visits are the timed ones (a visit with no time is setup's and the plan's: savedOf, houseCook).
  const all = cookVisits(row.cook_arrival), visits = all.filter((v): v is CookVisit => !!v.at);
  // cook_arrival stays one time for whoever reads it as before (the first visit); cook_visits is every timed visit, and
  // cook_meal_visits the meals of each visit with no time.
  return { ...row, cook_arrival: visits[0]?.at ?? null, cook_visits: visits, cook_meal_visits: all.filter((v) => !v.at).map((v) => v.meals ?? []),
    cook_days: list(row.cook_days),
    connected_apps: list<GroceryApp>(row.connected_apps), history_synced: historySynced(row.history_synced),
    cuisines: row.cuisines == null ? null : list<string>(row.cuisines) };
}

/** One of the app's settings as saved, else its default. */
export function setting(db: Db, key: string): unknown {
  const def = SETTINGS.find((s) => s.key === key)!.default;
  try {
    const row = db.select({ value: _settings.value }).from(_settings).where(eq(_settings.key, key)).get();
    return row?.value ? JSON.parse(row.value) : def;
  } catch { return def; }
}

/** The grocery app orders go to: the owner's setting, else its default. */
export function groceryApp(db: Db): GroceryApp {
  const v = setting(db, "grocery_app");
  return (SHOP_APPS as readonly unknown[]).includes(v) ? (v as GroceryApp) : (SETTINGS[0].default as GroceryApp);
}

/** The family's shopping profile: the main app, the one tried when something is not on it, every app signed in to (the main
 *  app and the fallback are among them only once the family has signed in to them), and whether an order may go without her say. */
export function shoppingApps(db: Db): { main: GroceryApp; fallback: GroceryApp | null; connected: GroceryApp[]; order_without_asking: boolean } {
  const fb = setting(db, "fallback_app");
  return { main: groceryApp(db), fallback: (SHOP_APPS as readonly unknown[]).includes(fb) ? (fb as GroceryApp) : null,
    connected: houseView(getHouse(db)).connected_apps, order_without_asking: setting(db, "order_without_asking") === true };
}

/** A write the app will not make: the route answers 400 with the reason, and with a code when the agent acts on the kind of
 *  refusal (NEEDS_NAME: ask the family for a name). */
export class Refused extends Error {
  constructor(reason: string, readonly code?: string, readonly detail?: Record<string, unknown>) { super(reason); }
}
/** `detail`: more for the agent to act on, answered beside the reason (a plan's check lists the dishes it names). */
export const refuse = (reason: string, code?: string, detail?: Record<string, unknown>): never => { throw new Refused(reason, code, detail); };

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const DAY_NAMES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
/** A weekday however it was written ("Tue", "tuesday", "TUES"), or null. */
const weekday = (v: unknown): Weekday | null => {
  const w = typeof v === "string" ? v.trim().toLowerCase() : "";
  return w.length < 3 ? null : WEEKDAYS[DAY_NAMES.findIndex((d) => d.startsWith(w))] ?? null;
};
export const weekdays = (v: unknown, what: string): Weekday[] => {
  if (!Array.isArray(v)) return refuse(`${what} must be a list of weekdays (${WEEKDAYS.join(", ")})`);
  return v.map((d) => weekday(d) ?? refuse(`${what}: ${JSON.stringify(d)} is not a weekday (${WEEKDAYS.join(", ")})`));
};
export const name = (v: unknown, what: string): string => (typeof v === "string" && v.trim() ? v.trim() : refuse(`${what} is required`));
/** A free-text field: text, or null to clear it. Blank text clears it too. */
export const words = (v: unknown, what: string): string | null =>
  v === null ? null : typeof v === "string" ? v.trim() || null : refuse(`${what} must be text`);
export const names = (v: unknown, what: string): string[] =>
  Array.isArray(v) && v.every((n) => typeof n === "string" && n.trim()) ? v.map((n: string) => n.trim()) : refuse(`${what} must be a list of names`);

/** Who is writing: the agent Flock relayed, the person on the page, or the app itself. */
const writer = (c: Context): string => {
  const agent = c.req.header("x-flock-agent")?.trim(); if (agent) return `agent:${agent}`;
  const user = c.req.header("x-flock-user")?.trim(); return user ? `user:${user}` : "app";
};
type Answer = { status?: 404 | 409; body: Record<string, unknown> };
/** The app's write routes: a JSON body in, the answer out, a refusal as a 400 with the reason. A route answers 404 for a row
 *  that is not there and 409 for one in a state the write does not fit, each with its reason. */
export const writeRoutes = (hono: Hono<any>) =>
  (path: string, run: (b: Record<string, unknown>, by: string, c: Context) => Answer | Promise<Answer>) =>
    hono.post(path, async (c) => {
      let b: unknown = null;
      try { b = await c.req.json(); } catch { /* no JSON: refused below */ }
      if (!isObject(b)) return c.json({ ok: false, reason: "send a JSON object" }, 400);
      try {
        const res = await run(b, writer(c), c);
        return c.json(res.status ? { ok: false, ...res.body } : res.body, res.status ?? 200);
      } catch (e) {
        if (e instanceof Refused) return c.json({ ok: false, reason: e.message, ...(e.code ? { code: e.code } : {}), ...(e.detail ?? {}) }, 400);
        throw e;
      }
    });

export const LONG_DAY: Record<Weekday, string> = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };
/** Weekdays as a person says them: "every day", "Mon–Fri" (three or more in a row), "Mon, Wed and Fri". */
export function daysSaid(days: readonly string[] | undefined): string {
  const set = WEEKDAYS.filter((d) => days?.includes(d));
  if (!set.length || set.length === 7) return "every day";
  const at = set.map((d) => WEEKDAYS.indexOf(d));
  if (set.length >= 3 && at[at.length - 1] - at[0] === set.length - 1) return `${set[0]}–${set[set.length - 1]}`;
  return set.length === 1 ? `on ${LONG_DAY[set[0]]}s` : `${set.slice(0, -1).join(", ")} and ${set[set.length - 1]}`;
}

/** `appToken`: the token Flock gave this app (null on an install that is not paired). The kit lets a setting change only
 *  with it, so that settings change through Flock alone; the app holds it, and uses it for the one setting its agent sets. */
export function mountFamilyRoutes(hono: Hono<any>, db: Db, emit: Emit, opts: { households: HouseholdStore; appToken?: string | null }) {
  const write = writeRoutes(hono);
  /** Settings written through the kit's own settings route: its check, its change log and the event the pages listen to,
   *  stamped with whoever asked. */
  const patchSettings = async (values: Record<string, unknown>, c: Context): Promise<void> => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (opts.appToken) headers.Authorization = `Bearer ${opts.appToken}`;
    for (const h of ["x-flock-agent", "x-flock-user"]) { const v = c.req.header(h); if (v) headers[h] = v; }
    const res = await hono.request("/api/_app/settings", { method: "PATCH", headers, body: JSON.stringify(values) });
    if (!res.ok) refuse(`the settings were not saved: ${(await res.json().catch(() => null) as any)?.message ?? res.status}`);
  };
  const saveHouse = (set: Partial<typeof house.$inferInsert>, by: string) => {
    const row = db.update(house).set({ ...set, updated_at: new Date().toISOString(), updated_by: by }).where(eq(house.id, getHouse(db).id)).returning().get();
    emit("house", row.id, "update", by);
    return { body: { house: houseView(row) } };
  };

  hono.get("/api/family", (c) => c.json({ ...familyView(opts.households.load().household), house: { ...houseView(getHouse(db)), ...cookView(opts.households.load().household) },
    shopping: shoppingApps(db) }));

  // The page's own edits of people and the cook: what the family says goes through the chat now, read into the household model.
  for (const path of ["/api/family/people", "/api/family/cook"]) write(path, () => refuse(TELL_IN_CHAT));

  // set_setting { new_dishes_per_week }: through the kit's settings route, with its check and change log.
  write("/api/planner-settings", async (b, _by, c) => {
    const v = b.new_dishes_per_week;
    if (!(NEW_DISHES_CHOICES as readonly unknown[]).includes(v)) refuse(`new_dishes_per_week must be one of: ${NEW_DISHES_CHOICES.join(", ")} (none, 1 to 2, 3 to 4, surprise me)`);
    await patchSettings({ new_dishes_per_week: v }, c);
    return { body: { ok: true, new_dishes_per_week: setting(db, "new_dishes_per_week") } };
  });

  // set_shopping_apps { main, fallback, connected }: the main app and the one tried when something is not on it are saved as
  // the app's settings; the house keeps the apps the family has signed in to, exactly as given. The main app or the fallback
  // may be one they have not signed in to yet: choosing an app is not signing in to it. Apps by name or id.
  write("/api/family/shopping-apps", async (b, by, c) => {
    const known = `${SHOP_APPS.join(", ")}`;
    const one = (v: unknown, what: string): GroceryApp => appOf(v) ?? refuse(`${what}: ${JSON.stringify(v)} is not a shopping app (${known})`);
    const main = one(b.main, "main");
    const fallback = b.fallback == null ? null : one(b.fallback, "fallback");
    if (fallback === main) refuse("fallback must be a different app from main");
    if (!Array.isArray(b.connected)) refuse(`connected must be a list of shopping apps (${known})`);
    const connected = new Set<GroceryApp>((b.connected as unknown[]).map((v) => one(v, "connected")));
    // Checked before anything is saved: a call with an app we do not know changes nothing.
    await patchSettings({ grocery_app: main, fallback_app: fallback ?? "none" }, c);
    saveHouse({ connected_apps: JSON.stringify(SHOP_APPS.filter((a) => connected.has(a))) }, by);
    const unconnected = [main, ...(fallback ? [fallback] : [])].filter((a) => !connected.has(a));
    return { body: { ...shoppingApps(db), house: houseView(getHouse(db)), ...(unconnected.length ? { next: NAMED_ONLY } : {}) } };
  });
}

/** The page's edit buttons answer this: the family tells the Butler, and the planner reads it. */
export const TELL_IN_CHAT = "Tell me in chat and I'll update it.";

/** The household model in the Family page's shape: people and groups, the meals of the day, the requirements. */
export function familyView(h: Household): { people: PersonRow[]; slots: FamilySlot[]; rules: FamilyRule[] } {
  const nameOf = (id: string) => h.tree.find((n) => n.id === id)?.name ?? id;
  return {
    people: h.tree.filter((n) => n.kind !== "household").map((n) => ({ id: n.id, name: n.name, relationship: n.kind === "group" ? "group" : null, group: null,
      portions: null, diet: n.about.join("; ") || null })),
    slots: h.routine.meals.map((m) => ({ name: m.name, days: [], usual_people: [], skip_days: [] })),
    rules: h.requirements.map((r) => ({ id: r.id, text: r.text, who: r.who.length ? r.who.map(nameOf).join(", ") : null, days: r.days ? [r.days] : [], hard: r.hard, quote: r.said.quote })),
  };
}

/** The cook as the Family page reads it, from the routine's cook visits. */
function cookView(h: Household): Partial<HouseView> {
  const c = h.routine.cooks[0];
  if (!c) return {};
  return { cook_name: c.cook, cook_time_limit: h.routine.cooks.map((v) => v.time).filter(Boolean).join("; ") || null,
    cook_meal_visits: h.routine.cooks.filter((v) => v.cook === c.cook).map((v) => v.meals), cook_note: h.routine.cooks.filter((v) => v.cook === c.cook).map((v) => `${v.days}${v.at ? ` at ${v.at}` : ""}`).join("; ") };
}
