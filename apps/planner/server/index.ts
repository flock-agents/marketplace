import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { migrateBeforeKit } from "./preKit";
import { useHouseholdCatalog } from "./householdCatalog";
import { createFlockApp } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import { configureRuleImpact } from "./ruleImpact";
import { agentOps } from "./agentOps";
import * as schema from "./db/schema";
import { OLD_TABLES, PRIVATE_TABLES, SETTINGS } from "./db/constants";
import { mountFamilyRoutes } from "./family";
import { mountMealRoutes } from "./meals";
import { mountRegularRoutes, moveRegulars } from "./regulars";
import { migrateMeaning } from "./migrateMeaning";
import { foldPlaceholders } from "./setup";
import { runMigrations } from "./migrations";
import { commit } from "./slotStore";
import { mountProductRoutes } from "./products";
import { mountRecipeRoutes } from "./recipes";
import { mountDishBookRoutes } from "./dishBook";
import { mountItemRoutes } from "./items";
import { mountCartRoutes } from "./cartRoutes";
import { mountReminderRoutes } from "./reminder";
import { migrateOldProfile } from "./gate";
import { routines } from "./routines";
import { routineEnv } from "./routines/ctx";
import { mountMakePlanRoute } from "./makePlan";
import { mountPlanRangeRoute } from "./planRange";
import { sdkModel } from "./model";
import { mountSetupStatusRoute } from "./setupStatus";
import { platformPeers } from "./planDays";
import { mountChangeRoutes } from "./changes";
import { mountUpdateRoutes } from "./update";
import { mountScoreRoute } from "./score/scorePlan";

// The app's operations for its agent (agentOps.ts): Flock relays the agent's calls to them.
const flock = createFlockApp({ ops: agentOps(() => flock.hono) });
// Meal Planner 2.0's tables are kept as they are beside the new ones, so an upgrade is never a destructive change.
// The code rules' changes, measured (ruleImpact.ts): kept in the app's own data dir, never sent anywhere.
configureRuleImpact({ dataDir: flock.env.dataDir ?? null });
// A saved home's older fields moved before the kit checks its tables (preKit.ts), so an upgrade from any version runs.
const appDb = flock.env.dataDir ? join(flock.env.dataDir, "app.db") : null;
if (appDb && existsSync(appDb)) {
  try { const pre = new Database(appDb); migrateBeforeKit(pre); pre.close(); } catch (e) { console.warn("[planner] the older fields were not moved", e); }
}
const kit = await mountKit(flock, { schema, settings: SETTINGS, keepTables: OLD_TABLES, privateTables: PRIVATE_TABLES, routines });

// An install upgraded from 2.0 has its family as profile text only: it is carried over for the agent to structure (gate.ts).
// Only once the schema landed: a boot that is still waiting on it has no house table to write.
if (kit.status.state === "ok") {
  migrateOldProfile(kit.sqlite);
  // An installed copy's everyday items become item cycles, once.
  try { moveRegulars(kit.sqlite, kit.db); } catch (e) { console.warn("[planner] the everyday items were not moved to item cycles", e); }
  // A saved setup moves to the one meaning model (category words onto its templates, typed rule targets), once.
  try { migrateMeaning(kit.sqlite, kit.db); } catch (e) { console.warn("[planner] the saved setup was not moved to the one meaning model", e); }
  // A waitlist placeholder saved at every meal ("siblings", "friends") is its named person, or at no meal until named: silent.
  try {
    const left = commit(kit.db, kit.emitChange, (tx, ch) => foldPlaceholders(tx, "app", ch));
    if (left.length) console.log(`[planner] ${left.join(", ")}: placeholders with no name, at no meal until named`);
  } catch (e) { console.warn("[planner] the placeholders with no name were not set aside", e); }
  // The data model's versions, in order, once each (migrations.ts; 4.6: plate rules and dish types); silent, logged.
  useHouseholdCatalog(kit.db);
  try { runMigrations(kit.db, kit.emitChange); } catch (e) { console.warn("[planner] the data was not moved to the current version", e); }
}

mountFamilyRoutes(flock.hono, kit.db, kit.emitChange, { appToken: flock.env.token ?? process.env.FLOCK_APP_TOKEN ?? null });
mountMealRoutes(flock.hono, kit.db, kit.emitChange, { basePath: flock.env.basePath });
// make_plan: the week planned in steps with the model call Flock gives the app (model.ts), the same as the Sunday run; the
// platform gives it the household fresh and the Family Calendar's events, when this Flock has them (planDays.ts platformPeers).
mountMakePlanRoute(flock.hono, kit.db, kit.emitChange, { basePath: flock.env.basePath, model: (req) => sdkModel(flock.platform)(req), platform: () => flock.platform, sqlite: kit.sqlite });
// make_plan from a date ({ from, days }): the same steps on those days only, week by week, said as one message.
mountPlanRangeRoute(flock.hono, kit.db, kit.emitChange, { basePath: flock.env.basePath, model: (req) => sdkModel(flock.platform)(req), platform: () => flock.platform, sqlite: kit.sqlite });
// The household facts fresh from Flock, for the Butler's setup (status, update, and apply_setup called with the setup chat alone).
const freshHousehold = async () => (await platformPeers(flock.platform).household?.()) ?? null;
// status: the setup's checklist the Butler reads every setup turn (agentInterface.setup; setupStatus.ts).
mountSetupStatusRoute(flock.hono, kit.db, kit.emitChange, { household: freshHousehold });
// The plan's score for tests and the harness, never shown to the family (score/, design 07).
mountScoreRoute(flock.hono, kit.db, { household: freshHousehold });
// The later changes (set_slot, set_slot_day, add_dish, set_rule, set_setting, record_made, record_feedback): changes.ts; a
// change re-plans only the slot-days it touches, with the plan's own steps.
mountChangeRoutes(flock.hono, { db: kit.db, emit: kit.emitChange, basePath: flock.env.basePath, model: (req) => sdkModel(flock.platform)(req),
  platform: () => flock.platform, sqlite: kit.sqlite, appToken: flock.env.token ?? process.env.FLOCK_APP_TOKEN ?? null });
// update, feedback and plan: the Butler's one write path for what the family says about food, and the setup's first plan (update.ts).
mountUpdateRoutes(flock.hono, { db: kit.db, emit: kit.emitChange, model: (req) => sdkModel(flock.platform)(req), now: () => new Date(), household: freshHousehold,
  change: { db: kit.db, emit: kit.emitChange, model: (req) => sdkModel(flock.platform)(req), basePath: flock.env.basePath, now: () => new Date(), platform: () => flock.platform, sqlite: kit.sqlite } });
routineEnv.basePath = flock.env.basePath;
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
mountReminderRoutes(flock.hono, kit.db, kit.emitChange, { schedule });

flock.listen();
