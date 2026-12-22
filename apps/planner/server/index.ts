import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { migrateBeforeKit } from "./preKit";
import { runUpgrades } from "./upgrades";
import { createFlockApp, routineStateStore } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import { agentOps } from "./agentOps";
import * as schema from "./db/schema";
import { OLD_TABLES, PRIVATE_TABLES, SETTINGS } from "./db/constants";
import { mountFamilyRoutes } from "./family";
import { mountMealRoutes } from "./meals";
import { mountProductRoutes } from "./products";
import { mountRecipeRoutes } from "./recipes";
import { mountDishBookRoutes } from "./dishBook";
import { mountItemRoutes } from "./items";
import { mountCartRoutes } from "./cartRoutes";
import { mountReminderRoutes, mountReminderTimeRoute } from "./reminder";
import { weekLink } from "./messages";
import { routines } from "./routines";
import { kitStarts } from "./routines/starts";
import { routineEnv } from "./routines/ctx";
import { sdkSearch, sdkModel } from "./model";
import { appJobs, householdOf, shopPlatform } from "./platform";
import { mountShopReads, shopReadJobs } from "./shopReads";
import { afterRead, mountRefillRoutes } from "./refill";
import { mountQuestionRoutes } from "./questions";
import { mountOrderJobs, orderJobHandlers, ORDER_CLOCK } from "./orderJobs";
import { mountPlanner } from "./core/app";
import { connectorList, readConnectedShops } from "./liveShops";

// The app's operations for its agent (agentOps.ts): Flock relays the agent's calls to them.
// initialize (each boot when paired, and when the owner switches a routine): whether the order clock is on, and every
// order's clock set again (orderJobs.ts).
const flock = createFlockApp({ ops: agentOps(() => flock.hono), lifecycle: { initialize: (ctx) => orderJobs.switched(ctx.enabledRoutines) } });
// A saved home's older fields moved before the kit checks its tables (preKit.ts), so an upgrade from any version runs.
const appDb = flock.env.dataDir ? join(flock.env.dataDir, "app.db") : null;
if (appDb && existsSync(appDb)) {
  try { const pre = new Database(appDb); migrateBeforeKit(pre); pre.close(); } catch (e) { console.warn("[planner] the older fields were not moved", e); }
}
// The app's own jobs (platform.jobs): an order's unpaid and stuck clocks (orderJobs.ts), a shop read's step limit and the end of
// its fresh jobs (shopReads.ts). Both are mounted below, after the kit; a job only runs once the app is up.
const jobs = { ...shopReadJobs(() => reads), ...orderJobHandlers(() => orderJobs) };
// When each routine is ready to start (routines/starts.ts): the production kit from Flock takes `starts`. The options go through
// a variable so only the excess-property check is skipped for `starts` (the dev kit's types lack it), never the type checks of
// the other options. The variable can go once the dev kit is 0.29.
const kitOpts = { schema, settings: SETTINGS, keepTables: OLD_TABLES, privateTables: PRIVATE_TABLES, routines, starts: kitStarts, jobs };
const kit = await mountKit(flock, kitOpts);
// Which grocery apps are connected, and whose, is asked of Flock (liveShops.ts): once now, before each request, before each
// reminder run (routineEnv.shops), and after each change, ahead of the kit's start rules (checked 2 s after it).
const shopsList = connectorList(flock.platform);
const readShops = () => readConnectedShops(kit.db, shopsList);
await readShops();
flock.hono.use("*", async (_c, next) => { await readShops(); await next(); });
kit.ctx.events.subscribe(() => { void readShops(); });
// The data upgrades after the kit (upgrades.ts): each once, silent.
try { runUpgrades(kit.db, kit.emitChange); } catch (e) { console.warn("[planner] a data upgrade did not run", e); }
const orderJobs = mountOrderJobs(kit.db, kit.emitChange, { jobs: () => appJobs(flock.platform), now: () => new Date(), holdBusy: () => flock.holdBusy(),
  store: routineStateStore(kit.ctx.dataDir, "order-clock-switch"),
  start: async () => (await flock.platform.routines.start?.(ORDER_CLOCK)) ?? { ok: false, reason: "this Flock starts no routines" } });
orderJobs.follow((fn) => kit.ctx.events.subscribe(fn));

/** The planner's paired agent as a caller. */
const attached = () => (flock.env.agent?.id ? `agent:${flock.env.agent.id}` : null);
// The planner: the household model, the plan and the one cycle behind every write of meaning (core/app.ts).
const planner = mountPlanner(flock.hono, { db: kit.db, emit: kit.emitChange, model: (req) => sdkModel(flock.platform)(req), basePath: flock.env.basePath,
  household: () => householdOf(flock.platform), now: () => new Date(), search: (req) => sdkSearch(flock.platform)(req), learn: (key, value) => { kit.settings.learn(key, value); },
  attached });
// The data upgrades that need the model (upgrades.ts runModelUpgrades), after the boot's; each turn tries again while one is due.
void planner.upgrade();
routineEnv.basePath = flock.env.basePath;
routineEnv.shops = async () => { await readShops(); };
routineEnv.week = planner.week;
routineEnv.cycle = planner.cycle;
routineEnv.orderJobs = orderJobs;

mountFamilyRoutes(flock.hono, kit.db, kit.emitChange, { households: planner.week.households, appToken: flock.env.token ?? process.env.FLOCK_APP_TOKEN ?? null });
mountMealRoutes(flock.hono, kit.db, planner.week);
mountProductRoutes(flock.hono, kit.db, kit.emitChange);
mountRecipeRoutes(flock.hono, kit.db, kit.emitChange);
// Each dish's video and how it went, kept by its name across weeks (dishBook.ts).
mountDishBookRoutes(flock.hono, kit.db, kit.emitChange);
mountItemRoutes(flock.hono, kit.db, kit.emitChange, { model: (req) => sdkModel(flock.platform)(req) });
// The app's real carts are copied by the agent: an edit on the page asks it (the sync-cart intent) once the taps stop.
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const schedule = (key: string, run: (() => void) | null, ms: number) => {
  clearTimeout(timers.get(key));
  timers.delete(key);
  if (run) timers.set(key, setTimeout(() => { timers.delete(key); run(); }, ms));
};
mountCartRoutes(flock.hono, kit.db, kit.emitChange, { askAgent: (name, p) => flock.platform.agent.intent(name, p), schedule });
// The two daily messages the agent sends, the morning one and the evening prep (get_reminder); a cart it orders drops the copy to its app still waiting.
// The planner's own reads of a shop's past orders (shopReads.ts): Flock's shop_connected starts one; a restart marks a read stopped.
const reads = mountShopReads(flock.hono, kit.db, kit.emitChange, { platform: () => shopPlatform(flock.platform), model: (req) => sdkModel(flock.platform)(req),
  now: () => new Date(), hono: () => flock.hono, holdBusy: () => flock.holdBusy(),
  // When a read ends: the main app learned, and the refill question due once per home, for the next morning message (refill.ts).
  readDone: afterRead({ db: kit.db, households: planner.week.households, learn: (key, value) => { kit.settings.learn(key, value); }, log: (l) => console.log(`[planner] ${l}`) }) });
mountRefillRoutes(flock.hono, planner.week.households);
mountReminderRoutes(flock.hono, kit.db, kit.emitChange, { week: planner.week, schedule, ordersFirst: true, reads, idle: () => planner.cycle.idle(), link: (w) => weekLink(flock.env.basePath, w),
  household: () => householdOf(flock.platform), attached });
mountQuestionRoutes(flock.hono, kit.db, kit.emitChange, { households: planner.week.households, now: () => new Date() });
mountReminderTimeRoute(flock.hono, kit.db, kit.emitChange, { platform: () => flock.platform });

flock.listen();
