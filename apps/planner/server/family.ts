// The house row, the shopping apps, and what the Week page and the cart read of the family: who is at home (names only) and the
// meals of the day. The household model itself (core/householdStore.ts) is internal: written only by the cycle, never shown.
import type { Context, Hono } from "hono";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { asc, eq } from "drizzle-orm";
import { _settings } from "@flock/app-kit";
import { house } from "./db/schema";
import { appName, appOf, DATA_VERSION, isKnownApp, KNOWN_APPS, SETTINGS, type GroceryApp } from "./db/constants";
import { WEEKDAYS, type Weekday } from "./dates";
import type { HouseholdStore } from "./core/householdStore";
import { slotsToRead } from "./core/slots";
import type { Household } from "./core/types";
import { connectionsOf, OWNER_ID, personOf, SET_UP_UNKNOWN_NEXT, type Connection } from "./core/grocery";
import { liveShops } from "./liveShops";
import { joinerByName } from "./core/joinerSetup";

export type Db = BunSQLiteDatabase<any>;
/** Tell live pages a row changed, and who changed it (the kit's emitChange). */
export type Emit = (table: string, id: string, op: "insert" | "update" | "delete", by: string) => void;

/** What the pages read of the family: the names of the people and groups, and the meals of the day, in order. */
export type FamilyView = { people: { name: string }[]; slots: { name: string; for?: string[] }[] };
export type HouseRow = typeof house.$inferSelect;
/** One visit of the cook: when they come, and the meals that visit makes when the family said. */
export type CookVisit = { at: string; meals?: string[] };
/** A visit as saved: setup keeps one said by its meals alone, with no clock time (spec §6.3, §9.3: "morning" is no time). */
export type SavedVisit = { at?: string; meals?: string[] };
/** The house row with its lists read: what the routes answer with. Every day is planned; a meal not cooked at home is a slot's
 *  skip_days (slotStore.ts). */
export type HouseView = Omit<HouseRow, "cook_days" | "connected_apps" | "connections" | "app_names" | "history_synced" | "cuisines"> &
  { cook_days: Weekday[]; cook_visits: CookVisit[];
    /** The meals of each visit said with no time (setup: "she comes in the morning for breakfast and lunch"), in order. */
    cook_meal_visits: string[][]; connected_apps: GroceryApp[]; history_synced: HistorySynced;
    /** Who signed in to each connected app, by tree id: an app from before these were kept is the owner's. */
    connections: Connection[];
    /** Each app the planner does not know, by id, as the family wrote it. */
    app_names: Record<string, string>;
    /** The family's cuisine profile (kinds.json cuisines); null = not read yet. */
    cuisines: string[] | null };
/** How far each app's order history was read, by reader: whoever gave the orders (`agent:<id>`, a person's own agent reading
 *  that person's account). `*` is a date kept before readers were told apart. */
export type HistorySynced = Record<string, Record<string, string>>;
export const ANY_READER = "*";

/** The household's one row when it is there: a read that makes nothing. */
export const findHouse = (db: Db): HouseRow | undefined => db.select().from(house).orderBy(asc(house.created_at)).limit(1).get();

/** The household's one row, made the first time anything asks for it, at the newest data version (nothing to upgrade). */
export function getHouse(db: Db): HouseRow {
  return findHouse(db) ?? db.insert(house).values({ updated_by: "app", data_version: DATA_VERSION }).returning().get();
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
  const live = liveShops();
  // cook_arrival stays one time for whoever reads it as before (the first visit); cook_visits is every timed visit, and
  // cook_meal_visits the meals of each visit with no time.
  return { ...row, cook_arrival: visits[0]?.at ?? null, cook_visits: visits, cook_meal_visits: all.filter((v) => !v.at).map((v) => v.meals ?? []),
    cook_days: list(row.cook_days),
    // Connected, and whose each account is, is asked of Flock (liveShops.ts), never the row's own lists.
    connected_apps: live.apps, connections: connectionsOf(live.apps, JSON.stringify(live.connections)),
    app_names: appNamesOf(row.app_names),
    history_synced: historySynced(row.history_synced),
    cuisines: row.cuisines == null ? null : list<string>(row.cuisines) };
}

/** house.app_names read: `{ id: name }`; a row from before it was kept, or an unreadable one, has none. */
export function appNamesOf(json: string | null): Record<string, string> {
  let v: unknown = null;
  try { v = json ? JSON.parse(json) : null; } catch { /* unreadable: none kept */ }
  return isObject(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1].trim())) : {};
}

/** The names the family wrote for the apps the planner does not know: { id: name }. */
export const houseAppNames = (db: Db): Record<string, string> => appNamesOf(getHouse(db).app_names);
/** An app's name for the family: its own for a known app, else as the family wrote it, else its id. */
export const appLabel = (db: Db, id: GroceryApp): string => appName(id, appNamesOf(getHouse(db).app_names)[id]);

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
  return appOf(v) ?? (SETTINGS[0].default as GroceryApp);
}

/** The family's shopping profile: the main app, the one tried when something is not on it, every app signed in to (the main
 *  app and the fallback are among them only once the family has signed in to them), and whether an order may go without her say. */
export function shoppingApps(db: Db): { main: GroceryApp; fallback: GroceryApp | null; connected: GroceryApp[]; connections: Connection[]; order_without_asking: boolean } {
  const fb = setting(db, "fallback_app");
  const view = houseView(getHouse(db));
  return { main: groceryApp(db), fallback: fb === "none" ? null : appOf(fb),
    connected: view.connected_apps, connections: view.connections, order_without_asking: setting(db, "order_without_asking") === true };
}

/** The apps the family named: the main app once it was saved (before, the default is no choice of theirs), and the fallback. */
export function namedApps(db: Db): GroceryApp[] {
  const saved = db.select({ key: _settings.key }).from(_settings).where(eq(_settings.key, "grocery_app")).get();
  if (!saved) return [];
  const apps = shoppingApps(db);
  return [apps.main, ...(apps.fallback ? [apps.fallback] : [])];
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
type Answer = { status?: 404 | 409 | 503; body: Record<string, unknown> };
/** The app's write routes: a JSON body in, the answer out, a refusal as a 400 with the reason. A route answers 404 for a row
 *  that is not there, 409 for one in a state the write does not fit and 503 for one it could not do yet, each with its reason. */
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

  hono.get("/api/family", (c) => c.json({ ...familyView(opts.households.load().household), house: houseView(getHouse(db)), shopping: shoppingApps(db) }));

  // set_shopping_apps { main, fallback, connected, disconnected? }: the main app and the one tried when something is not on it
  // are saved as the app's settings; the apps the family has signed in to are ADDED to the house's: a call never drops one
  // (live run 9 Dec: a later call naming only the app just signed in to dropped the other and changed the main app). An app
  // goes only when named in `disconnected`. Once a main app is saved, a call that records a sign-in (signed_in) leaves main
  // and fallback as they are, and a call without main keeps them: the main app changes only on a call that names it and no
  // sign-in. The main app or the fallback may be one they have not signed in to yet: choosing an app is not signing in to it.
  // Apps by name or id.
  write("/api/family/shopping-apps", async (b, by, c) => {
    const known = `${KNOWN_APPS.join(", ")}, or any other grocery app by name`;
    // An app the planner does not know is kept under its cleaned id, and the name the family wrote it in is remembered once.
    const said: Record<string, string> = {};
    const one = (v: unknown, what: string): GroceryApp => {
      const id = appOf(v) ?? refuse(`${what}: ${JSON.stringify(v)} is not a grocery app (${known})`);
      if (!isKnownApp(id) && typeof v === "string" && v.trim() && !said[id]) said[id] = v.trim();
      return id;
    };
    const before = namedApps(db).length ? shoppingApps(db) : null;
    // No main in a house with no app saved yet (owner, 17 Dec: the main app is never asked): the first app the call names is the
    // main one, the sign-in's, else the first connected, else the fallback (which then is no fallback). It becomes the app they
    // order from most once their orders are read (refill.ts afterRead).
    const firstNamed = b.main != null ? b.main : isObject(b.signed_in) ? b.signed_in.app : Array.isArray(b.connected) && b.connected.length ? b.connected[0] : b.fallback;
    if (firstNamed == null && !before) refuse(`main is required: the first app they named (${known})`);
    const fromFallback = b.main == null && !before && firstNamed === b.fallback;
    const keep = before !== null && (b.signed_in != null || b.main == null);
    const main = keep ? before.main : one(firstNamed, "main");
    const fallback = keep ? before.fallback : b.fallback == null || fromFallback ? null : one(b.fallback, "fallback");
    if (fallback === main) refuse("fallback must be a different app from main");
    if (b.connected != null && !Array.isArray(b.connected)) refuse(`connected must be a list of shopping apps (${known})`);
    if (b.disconnected != null && !Array.isArray(b.disconnected)) refuse(`disconnected must be a list of shopping apps (${known})`);
    const dropped = new Set<GroceryApp>(((b.disconnected ?? []) as unknown[]).map((v) => one(v, "disconnected")));
    const connected = new Set<GroceryApp>(((b.connected ?? []) as unknown[]).map((v) => one(v, "connected")));
    // signed_in { app, person, relation? }: the sign-in just made, and who made it (each planning adult connects their own).
    if (b.signed_in != null && !isObject(b.signed_in)) refuse("signed_in must be { app, person, relation? }: the sign-in just made and who made it");
    const signed = isObject(b.signed_in) ? { app: one(b.signed_in.app, "signed_in.app"), person: name(b.signed_in.person, "signed_in.person"),
      relation: typeof b.signed_in.relation === "string" ? b.signed_in.relation : "" } : null;
    if (signed) connected.add(signed.app);
    // Checked before anything is saved: a call with an app we do not know changes nothing.
    await patchSettings({ grocery_app: main, fallback_app: fallback ?? "none" }, c);
    // Who connected each app (each planning adult connects their own). `connected` is the writer's: the apps signed in to in
    // the Flock of whoever this caller (one Butler per person) writes for, else the owner's. The sign-in's own app is the
    // person it names. Everyone else's connections stay; the house's list is all of them.
    const stored = opts.households.load();
    const row = getHouse(db);
    const had = connectionsOf(list<string>(row.connected_apps), row.connections ?? null);
    // A caller that relays more than one adult (a Family-group Butler: writers[by] is "") writes for no one known: its call never
    // removes anyone's connection, it only adds (final review I3: a group call with connected [] dropped the owner's Zepto).
    const unknownWriter = stored.setup.grocery?.writers?.[by] === "";
    const writer = stored.setup.grocery?.writers?.[by] || OWNER_ID;
    // A joiner's own sign-in (their setup's connect step, 10 Dec) is kept as theirs, `joiner:<personId>`, unless they are a person
    // of the household by that name: then that person's, as before.
    const joiner = signed && !personOf(stored, signed.person) ? joinerByName(opts.households.joiners(), signed.person) : null;
    const signer = signed ? joiner ?? personOf(stored, signed.person, signed.relation) ?? writer : null;
    let mineNow = [...connected].filter((a) => !(signed && signer !== writer && a === signed.app && !had.some((c) => c.app === a && c.person === writer)));
    // A writer with none of their own whose list is exactly someone else's, with no sign-in in this call: the house's apps
    // copied, not theirs (they are still asked for their own).
    const sameSet = (xs: readonly string[], ys: readonly string[]) => xs.length === ys.length && xs.every((x) => ys.includes(x));
    const others = [...new Set(had.filter((c) => c.person !== writer).map((c) => c.person))];
    if (!signed && mineNow.length && !had.some((c) => c.person === writer)
      && others.some((p) => sameSet(mineNow, had.filter((c) => c.person === p).map((c) => c.app)))) mineNow = [];
    // The writer's own: what they had, plus what this call adds, less what it disconnects. A caller writing for no one known
    // only adds, and disconnects no one's.
    const mine = [...new Set([...had.filter((c) => c.person === writer).map((c) => c.app as GroceryApp), ...mineNow])].filter((a) => !dropped.has(a));
    const kept: Connection[] = unknownWriter
      ? [...had, ...mineNow.filter((app) => !had.some((c) => c.app === app) && !(signed && app === signed.app && signer)).map((app) => ({ app, person: writer })),
        ...(signed && signer && !had.some((c) => c.app === signed.app && c.person === signer) ? [{ app: signed.app, person: signer }] : [])]
      : [...had.filter((c) => c.person !== writer), ...mine.map((app) => ({ app, person: writer })),
        ...(signed && signer && signer !== writer ? [{ app: signed.app, person: signer }] : [])];
    const keptApps = [...new Set(kept.map((c) => c.app))];
    const apps = [...KNOWN_APPS.filter((a) => keptApps.includes(a)), ...keptApps.filter((a) => !isKnownApp(a))];
    // The first name said for an app is kept: a later spelling ("example greens") does not rename it.
    const names = { ...said, ...appNamesOf(row.app_names) };
    saveHouse({ connected_apps: JSON.stringify(apps), connections: JSON.stringify(connectionsOf(apps, JSON.stringify(kept))),
      ...(Object.keys(names).length ? { app_names: JSON.stringify(names) } : {}) }, by);
    const unconnected = [main, ...(fallback ? [fallback] : [])].filter((a) => !kept.some((k) => k.app === a));
    // An app the planner has no connector for is set up by the Flock Assistant: its next names the app only.
    const unknown = unconnected.find((a) => !isKnownApp(a));
    return { body: { ...shoppingApps(db), house: houseView(getHouse(db)), ...(unknown ? { next: SET_UP_UNKNOWN_NEXT(appName(unknown, names[unknown])) } : unconnected.length ? { next: NAMED_ONLY } : {}) } };
  });
}

/** The household model as the pages read it: names and the meals of the day only. */
export function familyView(h: Household): FamilyView {
  return { people: h.tree.filter((n) => n.kind !== "household").map((n) => ({ name: n.name })), slots: slotsToRead(h.routine.meals).map((m) => {
    // A slot for some people alone names them (the Week page names the person of a one-person slot).
    const who = (m.for ?? []).map((id) => h.tree.find((n) => n.id === id)?.name).filter((x): x is string => !!x);
    return { name: m.name, ...(who.length ? { for: who } : {}) };
  }) };
}
