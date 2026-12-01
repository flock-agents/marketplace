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
import { mountRegularRoutes, moveRegulars } from "./regulars";
import { mountProductRoutes } from "./products";
import { mountRecipeRoutes } from "./recipes";
import { mountDishBookRoutes } from "./dishBook";
import { mountItemRoutes } from "./items";
import { mountCartRoutes } from "./cartRoutes";
import { mountReminderRoutes } from "./reminder";
import { routines } from "./routines";
import { routineEnv } from "./routines/ctx";
import { sdkDecide, sdkModel } from "./model";
import { householdOf } from "./platform";
import { mountPlanner } from "./core/app";
import { scoringOf } from "./core/tiers";
import config from "./planner.config.json";

// The app's operations for its agent (agentOps.ts): Flock relays the agent's calls to them.
const flock = createFlockApp({ ops: agentOps(() => flock.hono) });
// A saved home's older fields moved before the kit checks its tables (preKit.ts), so an upgrade from any version runs.
const appDb = flock.env.dataDir ? join(flock.env.dataDir, "app.db") : null;
if (appDb && existsSync(appDb)) {
  try { const pre = new Database(appDb); migrateBeforeKit(pre); pre.close(); } catch (e) { console.warn("[planner] the older fields were not moved", e); }
}
const kit = await mountKit(flock, { schema, settings: SETTINGS, keepTables: OLD_TABLES, privateTables: PRIVATE_TABLES, routines });
if (kit.status.state === "ok") {
  // An installed copy's everyday items become item cycles, once.
  try { moveRegulars(kit.sqlite, kit.db); } catch (e) { console.warn("[planner] the everyday items were not moved to item cycles", e); }
}

// The planner: the household model, the plan and the one cycle behind every write of meaning (core/app.ts).
const planner = mountPlanner(flock.hono, { db: kit.db, emit: kit.emitChange, model: (req) => sdkModel(flock.platform)(req), basePath: flock.env.basePath,
  household: () => householdOf(flock.platform), now: () => new Date(),
  // Scoring by the decision model is for evals only (PLANNER_SCORING=decide, or "scoring": "decide" in planner.config.json in an
  // eval's copy of the app: Flock passes an app no variables of its own); the LLM scorer is the default.
  scoring: scoringOf(process.env.PLANNER_SCORING ?? config.scoring), decide: (req) => sdkDecide(flock.platform)(req) });
routineEnv.basePath = flock.env.basePath;
routineEnv.week = planner.week;
routineEnv.cycle = planner.cycle;

mountFamilyRoutes(flock.hono, kit.db, kit.emitChange, { households: planner.week.households, appToken: flock.env.token ?? process.env.FLOCK_APP_TOKEN ?? null });
mountMealRoutes(flock.hono, kit.db, planner.week);
// set_regular, the older way to state an item's cycle (regulars.ts).
mountRegularRoutes(flock.hono, kit.db, kit.emitChange);
mountProductRoutes(flock.hono, kit.db, kit.emitChange);
mountRecipeRoutes(flock.hono, kit.db, kit.emitChange);
// Each dish's video and how it went, kept by its name across weeks (dishBook.ts).
mountDishBookRoutes(flock.hono, kit.db, kit.emitChange);
mountItemRoutes(flock.hono, kit.db, kit.emitChange);
// The app's real carts are copied by the agent: an edit on the page asks it (the sync-cart intent) once the taps stop.
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const schedule = (key: string, run: (() => void) | null, ms: number) => {
  clearTimeout(timers.get(key));
  timers.delete(key);
  if (run) timers.set(key, setTimeout(() => { timers.delete(key); run(); }, ms));
};
mountCartRoutes(flock.hono, kit.db, kit.emitChange, { askAgent: (name, p) => flock.platform.agent.intent(name, p), schedule });
// The reminder the agent sends at 15:00 and 19:00 (get_reminder); a cart it orders drops the copy to its app still waiting.
mountReminderRoutes(flock.hono, kit.db, kit.emitChange, { week: planner.week, schedule });

flock.listen();
