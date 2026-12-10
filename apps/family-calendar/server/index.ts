import { createFlockApp } from "@flock/app-sdk";
import { mountKit, schemaModeFromEnv } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { prepareV1Data } from "./db/migrate-v1";
import { prepareV2Data, finishV2Data, finishV1Todos } from "./db/migrate-v2";
import { agentOps, closest } from "./agentOps";
import { guardEventTable, mountEventRoutes } from "./events";
import { routines } from "./routines";
import { onFirstLiveStoreEvent, storeOf } from "./store";
import { ensureMigrated } from "./store-migrate";
import { starts, watchFirstStoreEvent } from "./starts";
import { ensureInternalTables, INTERNAL_TABLES, PRIVATE_TABLES, syncTodos, type KitLike } from "./calendar";

let kitRef: KitLike | null = null;
const now = () => new Date();
// The app's operations for its agent (agentOps.ts): Flock relays the agent's calls to them, each with its platform.
const flock = createFlockApp({ ops: agentOps(() => flock.hono, () => {
  if (!kitRef) throw new Error("the app is still starting");
  return { kit: kitRef, now, appId: flock.env.appId };
}) });
const apply = schemaModeFromEnv() === "apply";
// An install updated from 1.x: its tables move aside (kept) and their rows become the boot import mountKit applies.
const v1 = prepareV1Data(flock.env.dataDir, { writeImport: apply });
// An install updated from 2.x: its reminders table moves aside (kept); its rows become deadline events once the kit is up.
const v2 = prepareV2Data(flock.env.dataDir);
// Once the events live in Flock's event store, the old events table is read-only (events.ts guardEventTable).
guardEventTable(flock.hono, () => flock.platform);
// Each routine starts at the calendar's first real event (starts.ts: one rule per routine id); app-kit 0.29 reads this option.
// The options go through a variable so only the excess-property check is skipped for `starts` (the dev kit's types lack it),
// never the type checks of the other options. The variable can go once the dev kit is 0.29.
const kitOpts = { schema, seed, keepTables: [...v1.keep, ...v2.keep, ...INTERNAL_TABLES], privateTables: PRIVATE_TABLES, routines, starts };
const kit = await mountKit(flock, kitOpts);
ensureInternalTables(kit.sqlite);
kitRef = kit;
// The first live event the app sees in Flock's store (any source's) is a change app-kit hears of, so it checks `starts` again:
// app-kit re-checks only after changes it is told of, and a store write is not one of the kit's own (starts.ts).
onFirstLiveStoreEvent(() => kit.emitChange("fc_store_live", "first", "insert", "app"));
if (apply && kit.status.state !== "blocked") { finishV2Data(kit); finishV1Todos(kit); }
// Many events in one call (add_events), the pages' extras and a tick; the pages and single-row edits use /api/_data.
mountEventRoutes(flock.hono, kit, { now, near: closest, platform: () => flock.platform as any, appId: flock.env.appId });
flock.listen();
// Family Calendar 4.0 on a Flock with the event store: the app's events move there on the first start (store-migrate.ts);
// a start cut short goes again on the next routine run. An older Flock keeps them here and syncs the to-dos, as 3.6 did.
setTimeout(() => {
  const cal = { kit, now, platform: () => flock.platform as any, appId: flock.env.appId };
  if (storeOf(flock.platform)) void ensureMigrated(cal);
  // Until the first real event, the store is read now and every 15 minutes, so an event the Butler or mail put there starts
  // the routines even when no one opens the calendar; it stops once the rule holds (starts.ts).
  void watchFirstStoreEvent(cal, () => storeOf(flock.platform)).check();
}, 3_000);
// To-dos written while Flock was away (or carried over by the update) go once the app is up; the hourly plan-prep run retries.
setTimeout(() => { if (!storeOf(flock.platform)) void syncTodos({ kit, now, platform: () => flock.platform as any, appId: flock.env.appId }).catch((e) => console.warn(`[family-calendar] to-do sync: ${(e as Error).message}`)); }, 5_000);
