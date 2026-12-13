import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { migrateBeforeKit } from "./preKit";
import { createFlockApp } from "@flock/app-sdk";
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
import { routines } from "./routines";
import { starts } from "./routines/starts";
import { routineEnv } from "./routines/ctx";
import { sdkDecide, sdkModel } from "./model";
import { householdOf, shopPlatform } from "./platform";
import { mountShopReads, shopReadJobs } from "./shopReads";
import { mountOrderJobs, orderJobHandlers } from "./orderJobs";
import { mountPlanner } from "./core/app";

// The app's operations for its agent (agentOps.ts): Flock relays the agent's calls to them.
const flock = createFlockApp({ ops: agentOps(() => flock.hono) });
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
const kitOpts = { schema, settings: SETTINGS, keepTables: OLD_TABLES, privateTables: PRIVATE_TABLES, routines, starts, jobs };
const kit = await mountKit(flock, kitOpts);
const orderJobs = mountOrderJobs(kit.db, kit.emitChange, { jobs: () => flock.platform.jobs, now: () => new Date() });

// The planner: the household model, the plan and the one cycle behind every write of meaning (core/app.ts).
const planner = mountPlanner(flock.hono, { db: kit.db, emit: kit.emitChange, model: (req) => sdkModel(flock.platform)(req), basePath: flock.env.basePath,
  household: () => householdOf(flock.platform), now: () => new Date(), decide: (req) => sdkDecide(flock.platform)(req), learn: (key, value) => { kit.settings.learn(key, value); },
  attached: () => (flock.env.agent?.id ? `agent:${flock.env.agent.id}` : null) });
routineEnv.basePath = flock.env.basePath;
routineEnv.week = planner.week;
routineEnv.cycle = planner.cycle;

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
mountCartRoutes(flock.hono, kit.db, orderJobs.emit, { askAgent: (name, p) => flock.platform.agent.intent(name, p), schedule });
// The reminder the agent sends at 15:00 and 19:00 (get_reminder); a cart it orders drops the copy to its app still waiting.
// The planner's own reads of a shop's past orders (shopReads.ts): Flock's shop_connected starts one; a restart marks a read stopped.
const reads = mountShopReads(flock.hono, kit.db, kit.emitChange, { platform: () => shopPlatform(flock.platform), model: (req) => sdkModel(flock.platform)(req),
  now: () => new Date(), hono: () => flock.hono, holdBusy: () => flock.holdBusy() });
mountReminderRoutes(flock.hono, kit.db, orderJobs.emit, { week: planner.week, schedule, ordersFirst: true, reads });
mountReminderTimeRoute(flock.hono, kit.db, kit.emitChange, { platform: () => flock.platform });

// Every order's clock armed again at boot: one that changed while the app was away, or one placed before the jobs.
if (flock.platform.configured) void orderJobs.armAll();

flock.listen();
