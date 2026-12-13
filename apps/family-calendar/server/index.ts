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
import { starts } from "./starts";
import { initialize, jobs } from "./jobs";
import { ensureInternalTables, INTERNAL_TABLES, PRIVATE_TABLES, syncTodos, type KitLike } from "./calendar";

let kitRef: KitLike | null = null;
const now = () => new Date();
// The app's operations for its agent (agentOps.ts): Flock relays the agent's calls to them, each with its platform.
// `initialize` (every boot when paired): which routines are on, and the app's subscription to Flock's saved events (jobs.ts).
const flock = createFlockApp({
  ops: agentOps(() => flock.hono, () => {
    if (!kitRef) throw new Error("the app is still starting");
    return { kit: kitRef, now, appId: flock.env.appId };
  }),
  lifecycle: { initialize: async (ctx) => { if (kitRef) await initialize(kitRef, ctx); } },
});
const apply = schemaModeFromEnv() === "apply";
// An install updated from 1.x: its tables move aside (kept) and their rows become the boot import mountKit applies.
const v1 = prepareV1Data(flock.env.dataDir, { writeImport: apply });
// An install updated from 2.x: its reminders table moves aside (kept); its rows become deadline events once the kit is up.
const v2 = prepareV2Data(flock.env.dataDir);
// Once the events live in Flock's event store, the old events table is read-only (events.ts guardEventTable).
guardEventTable(flock.hono, () => flock.platform);
// Each routine starts at the calendar's first real event (starts.ts: one rule per routine id); the app's jobs with Flock
// (jobs.ts) do the routines' work as things happen.
const kit = await mountKit(flock, { schema, seed, keepTables: [...v1.keep, ...v2.keep, ...INTERNAL_TABLES], privateTables: PRIVATE_TABLES, routines, starts, jobs });
ensureInternalTables(kit.sqlite);
kitRef = kit;
// The first live event the app sees in Flock's store (a person's own add, a page's read) is a change app-kit hears of, so it
// checks `starts` again: app-kit re-checks only after changes it is told of, and a store write is not one of the kit's own.
onFirstLiveStoreEvent(() => kit.emitChange("fc_store_live", "first", "insert", "app"));
if (apply && kit.status.state !== "blocked") { finishV2Data(kit); finishV1Todos(kit); }
// Many events in one call (add_events), the pages' extras and a tick; the pages and single-row edits use /api/_data.
mountEventRoutes(flock.hono, kit, { now, near: closest, platform: () => flock.platform as any, appId: flock.env.appId });
flock.listen();
// Family Calendar 4.0 on a Flock with the event store: the app's events move there on the first start (store-migrate.ts);
// a start cut short goes again on the next routine run. An older Flock keeps them here and syncs the to-dos, as 3.6 did.
// The work each one-shot start below begins is held busy, so a Flock that sleeps the app never freezes it half done.
const held = (work: () => Promise<unknown>) => { const release = flock.holdBusy(); void work().finally(release); };
setTimeout(() => {
  if (storeOf(flock.platform)) held(() => ensureMigrated({ kit, now, platform: () => flock.platform as any, appId: flock.env.appId }));
}, 3_000);
// To-dos written while Flock was away (or carried over by the update) go once the app is up; the daily plan-prep run retries.
setTimeout(() => {
  if (!storeOf(flock.platform)) held(() => syncTodos({ kit, now, platform: () => flock.platform as any, appId: flock.env.appId }).catch((e) => console.warn(`[family-calendar] to-do sync: ${(e as Error).message}`)));
}, 5_000);
