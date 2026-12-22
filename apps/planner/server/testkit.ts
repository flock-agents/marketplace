// Shared setup for the server tests: the real kit on a real database (in memory unless a file is given), an HTTP caller that
// is the owner, the agent's operations, and a raw read of any table.
import { afterAll } from "bun:test";
import { routineStateStore } from "@flock/app-sdk";
import { mkdtempSync, rmSync } from "fs";
import { join, relative } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { OLD_TABLES, PRIVATE_TABLES, SETTINGS } from "./db/constants";
import { agentOps } from "./agentOps";
import { findHouse, list, mountFamilyRoutes } from "./family";
import { _liveShopsFromForTesting, type LiveShops } from "./liveShops";
import { connectionsOf } from "./core/grocery";
import { mountMealRoutes } from "./meals";
import { mountProductRoutes } from "./products";
import { mountRecipeRoutes } from "./recipes";
import { mountDishBookRoutes } from "./dishBook";
import { mountItemRoutes } from "./items";
import { mountCartRoutes } from "./cartRoutes";
import { mountReminderRoutes, mountReminderTimeRoute } from "./reminder";
import { mountQuestionRoutes } from "./questions";
import { weekLink } from "./messages";
import { counted, countedDecide, NO_MODEL, type Decide, type ModelCall } from "./model";
import type { ScorerKind } from "./core/tiers";
import { mountPlanner } from "./core/app";
import { mountShopReads } from "./shopReads";
import { mountOrderJobs } from "./orderJobs";
import { afterRead, mountRefillRoutes } from "./refill";
import type { PlannedMeal } from "./core/types";

/** A meal as a test writes it: its dishes, everyone's plate unless plates are given; `ordered_in` is ordered in. */
export type TestMeal = { date: string; slot: string; ordered_in?: boolean; note?: string;
  dishes?: { name: string; new?: boolean; ingredients?: { item: string; amount?: number; unit?: string }[] }[]; plates?: PlannedMeal["plates"] };

/** A stand-in for Flock's platform.jobs: what is scheduled now (`scheduled`, key to { handler, at }), every schedule and
 *  cancel in order (`calls`), and the subscriptions (`subscribed`, event to handler). */
export function fakeJobs() {
  const scheduled = new Map<string, { handler: string; at: string; payload?: Record<string, unknown> }>(), subscribed = new Map<string, string>();
  const calls: string[] = [];
  return { scheduled, calls, subscribed,
    schedule: async (key: string, job: { handler: string; at: string; payload?: Record<string, unknown> }): Promise<{ ok: boolean; data?: unknown; reason?: string }> => {
      calls.push(`schedule ${key} ${job.at}`);
      scheduled.set(key, { handler: job.handler, at: job.at, ...(job.payload ? { payload: job.payload } : {}) });
      return { ok: true, data: { nextAt: job.at } };
    },
    cancel: async (key: string): Promise<{ ok: boolean; reason?: string }> => { calls.push(`cancel ${key}`); scheduled.delete(key); return { ok: true }; },
    on: async (event: string, handler: string) => { subscribed.set(event, handler); return { ok: true }; } };
}
export type FakeJobs = ReturnType<typeof fakeJobs>;

/** A fresh temp directory for a test, removed when its test file is done: nothing piles up in the system's temp folder.
 *  The removal is registered here, per directory: this module loads once for the whole run, so a hook at its top level would
 *  serve the first test file only. */
export function tempDir(prefix = "planner-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The app on a real kit. `basePath` is the app's own path (as Flock gives it, APP_BASE_PATH). `askAgent` stands in for the
 *  platform's intent call: every call is recorded in `k.asked` as `{ intent, payload }`, and its answer is the function's.
 *  `schedule` stands in for the app's per-key timer (a debounce): it holds the latest `run` for each key until the test calls
 *  `k.settle(key?)`; the routes that need it (carts, the week) take `basePath`, `askAgent` and `schedule` from `k.deps`.
 *  `now` is the app's clock (the real one unless a test pins it): the routes that need today take it from `k.deps.now`. */
export async function boot(opts: { dbFile?: string; dataDir?: string; token?: string; /** get_reminder asks for orders first (ordersRead.ts), as the app runs. */ ordersFirst?: boolean;
  basePath?: string; askAgent?: (intent: string, payload: object) => Promise<unknown>; now?: () => Date; model?: ModelCall; /** What Flock gives the app beside the model (routines.setDailyTime): a stub. */ platform?: unknown;
  /** The decision model and who scores (core/tiers.ts ScorerKind); the LLM's unless given (the core's tests fake its answers). */ decide?: Decide; scorer?: ScorerKind;
  /** The household facts Flock would give fresh (status, and apply_setup without household). */ household?: () => Promise<unknown>;
  /** The planner's log (silent unless given). */ log?: (line: string) => void;
  /** The planner's paired agent (the agent of the chat it is attached to); "meal-agent", the default caller, unless given. */ agent?: string | null;
  /** The connector calls and wakes Flock gives the shop reads (shopReads.ts): a stub; none unless given. */ shop?: import("./shopReads").ShopPlatform;
  /** The SDK's busy hold, for the shop reads and the order jobs. */ holdBusy?: () => () => void;
  /** Flock's platform.jobs for the order jobs (orderJobs.ts): a fresh fakeJobs() unless given; `k.jobs`. */ jobs?: FakeJobs;
  /** Which grocery apps Flock says are connected now, and whose (liveShops.ts); what the agent reported unless given. */ liveShops?: () => LiveShops;
 } = {}) {
  const now = opts.now ?? (() => new Date());
  // Each model call counted, as the app's own (sdkModel) are: the answers' timing says how many an operation made.
  const model = counted(opts.model ?? NO_MODEL);
  const hono = new Hono();
  const dataDir = opts.dataDir ?? tempDir();
  // The kit opens its database inside dataDir, so a file given by its full path is named from there.
  const dbFile = opts.dbFile && opts.dbFile !== ":memory:" ? relative(dataDir, opts.dbFile) : ":memory:";
  const kit = await mountKit({ hono, env: { appId: "t", dataDir, apiUrl: null, token: opts.token ?? null, agent: null } },
    { schema, settings: SETTINGS, keepTables: OLD_TABLES, privateTables: PRIVATE_TABLES, dbFile, appName: "T" });
  // Flock's answer of which grocery apps are connected and whose (liveShops.ts): a stand-in that says ready every app the agent
  // reported connected (set_shopping_apps), as the person it named, unless a test gives its own.
  _liveShopsFromForTesting(opts.liveShops ?? (() => {
    const h = findHouse(kit.db);
    const apps = h ? list<string>(h.connected_apps) : [];
    return { apps, connections: connectionsOf(apps, h?.connections ?? null) };
  }));
  const household = opts.household ?? (async () => null);
  const attached = () => (opts.agent === null ? null : `agent:${opts.agent ?? "meal-agent"}`);
  const planner = mountPlanner(hono, { db: kit.db, emit: kit.emitChange, model, ...(opts.decide ? { decide: countedDecide(opts.decide) } : {}), scorer: opts.scorer ?? "llm", basePath: opts.basePath ?? "/a/t", household, now,
    learn: (key, value) => { kit.settings.learn(key, value); }, log: opts.log ?? (() => {}),
    attached });
  mountFamilyRoutes(hono, kit.db, kit.emitChange, { households: planner.week.households, appToken: opts.token ?? null });
  mountMealRoutes(hono, kit.db, planner.week);
  mountProductRoutes(hono, kit.db, kit.emitChange);
  mountRecipeRoutes(hono, kit.db, kit.emitChange);
  mountDishBookRoutes(hono, kit.db, kit.emitChange);
  /** A request as the owner. */
  const owner = async (method: string, path: string, body?: unknown) => {
    const r = await hono.request(path, { method, headers: { "Content-Type": "application/json", "X-Flock-User": "tester" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  /** One of the agent's operations, called as Flock relays it. `agentId`: the agent calling (another person's, for a house
   *  where more than one person's agent works the app). */
  const op = (name: string, payload: object = {}, agentId = "meal-agent"): Promise<any> =>
    Promise.resolve(agentOps(() => hono)[name](payload as Record<string, unknown>, { agentId } as any));
  /** Every row of a table, straight from the database. */
  const rows = (table: string): any[] => kit.sqlite.query(`SELECT * FROM "${table}"`).all() as any[];
  /** The agent calls the app asked for, in order. */
  const asked: { intent: string; payload: object }[] = [];
  const askAgent = async (intent: string, payload: object): Promise<unknown> => { asked.push({ intent, payload }); return opts.askAgent?.(intent, payload); };
  /** The timers waiting, by key: only the latest run for a key is kept; a null run only clears the key. */
  const timers = new Map<string, () => void>();
  const schedule = (key: string, run: (() => void) | null, _ms: number): void => { if (run) timers.set(key, run); else timers.delete(key); };
  /** Is a run waiting for this key (or any key)? */
  const pending = (key?: string): boolean => (key === undefined ? timers.size > 0 : timers.has(key));
  /** Run what is waiting for this key, or for every key, once. */
  const settle = (key?: string): void => {
    const keys = key === undefined ? [...timers.keys()] : timers.has(key) ? [key] : [];
    for (const k of keys) { const run = timers.get(k)!; timers.delete(k); run(); }
  };
  const deps = { basePath: opts.basePath ?? "/a/t", askAgent, schedule, now };
  /** Write meals straight to the plan store (what the cycle saves), each in place of the one at its date and meal. */
  const plan = (meals: TestMeal[], by = "app"): void => {
    planner.week.plans.save(meals.map((m) => ({ date: m.date, meal: m.slot, status: m.ordered_in ? "order_in" : "cook", note: m.note ?? null,
      dishes: (m.dishes ?? []).map((d) => d.name), plates: m.plates ?? [{ who: "household", dishes: (m.dishes ?? []).map((d) => d.name) }] })), by,
      new Set(meals.flatMap((m) => (m.dishes ?? []).filter((d) => d.new).map((d) => d.name))));
    const typed = meals.flatMap((m) => (m.dishes ?? []).some((d) => d.ingredients) ? [m] : []);
    for (const m of typed) planner.week.plans.saveEdit({ date: m.date, meal: m.slot, dishes: (m.dishes ?? []).map((d) => ({ dish: d.name, isNew: d.new, ingredients: d.ingredients ?? [] })) }, by);
  };
  mountItemRoutes(hono, kit.db, kit.emitChange, { now, model });
  const jobs = opts.jobs ?? fakeJobs();
  /** The order-clock routine as Flock holds it: waiting for its start, on, or switched off; `starts` counts the app's
   *  platform.routines.start calls (a waiting one starts, any other is `already`). */
  const orderClock = { state: "waiting" as "waiting" | "on" | "off", starts: 0 };
  /** Where the order clock's last word is kept (the app's routineStateStore): a second mount over it is a restart. */
  const clockStore = routineStateStore(dataDir, "order-clock-switch");
  const orderJobs = mountOrderJobs(kit.db, kit.emitChange, { jobs: () => jobs, now, log: () => {}, holdBusy: opts.holdBusy, store: clockStore,
    start: async () => {
      orderClock.starts++;
      const started = orderClock.state === "waiting" ? 1 : 0;
      if (started) orderClock.state = "on";
      return { ok: true, data: { started, already: 1 - started } };
    } });
  orderJobs.follow((fn) => kit.ctx.events.subscribe(fn));
  mountCartRoutes(hono, kit.db, kit.emitChange, deps);
  mountRefillRoutes(hono, planner.week.households);
  const reads = mountShopReads(hono, kit.db, kit.emitChange, { platform: () => opts.shop ?? null, model, now, hono: () => hono, holdBusy: opts.holdBusy,
    readDone: afterRead({ db: kit.db, households: planner.week.households, learn: (key, value) => { kit.settings.learn(key, value); } }) });
  mountReminderRoutes(hono, kit.db, kit.emitChange, { ...deps, week: planner.week, ordersFirst: opts.ordersFirst, reads, link: (w) => weekLink(deps.basePath, w), household, attached });
  mountQuestionRoutes(hono, kit.db, kit.emitChange, { households: planner.week.households, now });
  mountReminderTimeRoute(hono, kit.db, kit.emitChange, { platform: () => opts.platform });
  return { kit, hono, owner, op, rows, asked, pending, settle, deps, plan, planner, reads, jobs, orderJobs, orderClock, clockStore };
}
