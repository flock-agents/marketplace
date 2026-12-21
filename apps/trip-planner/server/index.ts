import { join } from "path";
import { createFlockApp, routineStateStore } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import { createGeocoder } from "./geo";
import { agentOps } from "./agentOps";
import { mountRoutes, resolveInBackground } from "./routes";
import { WATCH_ROUTINE, watchRoutine } from "./watch";
import { NEWS_ROUTINE, newsDesk } from "./news";
import { SOON_JOB, soonWatch } from "./watch-soon";
import { searchRoutes, type SearchDeps } from "./search/routes";
import { routeRoutes } from "./route/routes";
import { receiveRoutes } from "./receive";
import { setAppRename } from "./trip-name";
import { daysRoutes } from "./days/routes";
import { setupRoutes } from "./setup/routes";
import { mapRoutes } from "./map";
import { compareRoutes } from "./compare";
import { tileRoutes } from "./tiles";
import { photoRoutes } from "./photos";
import { operatorLogos } from "./operator-logos";
import { fillPhotos, photosSoon, revalidatePhotos } from "./photo-find";
import { migrateOldCopy } from "./route/migrate";
import { pushOnBoot, type FamilyPush, type PushDeps } from "./calendar-push";
import { prepInCore, type TripEvents } from "./events-put";
import { backfillActivityStops } from "./days/data";
import { syncOwnStays } from "./setup/items";
import { RUN_DEADLINE_JOB, armOpenRuns, finishDueRuns } from "./search/gather";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";

// The app's operations for its agent (agentOps.ts): Flock relays the agent's calls to them. initialize (each boot when paired)
// says whether the owner has trip-watch on: the flights' soon looks follow it.
const flock = createFlockApp({ ops: agentOps(() => flock.hono), lifecycle: { initialize: (ctx) => soon.switched(ctx.enabledRoutines) } });
const kit = await mountKit(flock, { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS });
// A copy installed before the route (0.2.0 and earlier) gets its route from its old stops, once, right after the kit's schema push.
migrateOldCopy(kit);
// Things to do placed before each kept its stop get one where their day tells it (a travel day with no times stays as it was).
try { backfillActivityStops(kit); } catch (e) { console.warn("[trip-planner] giving activities their stop failed:", (e as Error).message); }
// A stop whose stay was skipped (staying with family or friends) but searched before 0.8.4 loses its stay options, once.
try { syncOwnStays(kit); } catch (e) { console.warn("[trip-planner] marking stays with family failed:", (e as Error).message); }
const geo = createGeocoder({ db: kit.db });
// Booked legs, stays and tickets go to the family's calendar through Flock's gate (absent on an older Flock: they wait), and
// with the places kept on a day into Flock's event store (platform.events, Flock 0.28.0; absent on an older Flock: not used).
const events = (flock.platform as { events?: TripEvents }).events;
const push: PushDeps = { family: (flock.platform as { family?: FamilyPush }).family, events, appId: flock.platform.appId };
// A booking's passengers from its ticket: the Family Calendar event its reference is on (get_booking_travellers, a read op of
// another app through Flock), read at each call; none on an older Flock or with no calendar.
const appsRead = (flock.platform as unknown as { apps?: { op?: (app: string, name: string, input?: Record<string, unknown>) => Promise<{ ok: boolean; data?: unknown }> } }).apps;
mountRoutes(flock.hono, kit, geo, push, {
  ticketTravellers: async (refs) => {
    if (typeof appsRead?.op !== "function") return [];
    const r = await appsRead.op("family-calendar", "get_booking_travellers", { refs }).catch(() => null);
    const t = r?.ok ? (r.data as { travellers?: unknown } | undefined)?.travellers : null;
    return Array.isArray(t) ? t.filter((x): x is string => typeof x === "string") : [];
  },
});
resolveInBackground(kit, geo); // pins any stop still without coordinates; the sample trip is already exact, so this does nothing there

// News for the family goes to the agent as facts, through the trip-news routine: its reply is posted in the trip's own chat.
const news = newsDesk(kit, (id, message, data) => flock.platform.routines!.wake(id, message, data));
// Search: stays, travel and things to do. The agent runs Flock's search tool and sends the options with add_candidates.
const searchDeps: SearchDeps = {
  tell: news.tell,
  intent: (name, payload) => flock.platform.agent.intent(name, payload),
  model: flock.platform.model,
  now: () => new Date(),
  // Activity pins: this app's free geocoder (OSM).
  geocode: (q) => geo.lookup(q),
  jobs: flock.platform.jobs,
};
searchRoutes(flock.hono, kit, searchDeps);
void armOpenRuns(kit, searchDeps).catch((e) => console.warn("[search] arming open runs failed:", (e as Error).message));
// Cities and things to do with no photo link get one from Wikipedia (a page read waits for it a moment).
const photos = () => photosSoon(kit);
void fillPhotos(kit);
// Photos the lookup found before it checked them are judged once, with the checks (task 19); the agent's are never touched.
void revalidatePhotos(kit).then((n) => { if (n) console.log(`[trip-planner] re-checked ${n} looked-up photo(s)`); }).catch(() => {});
// Operator logos for the route's options, looked up once per operator and kept beside the photo cache.
const logos = operatorLogos(join(kit.ctx.dataDir, "cache", "operators.json"));
// find's own search (platform.search, Flock Task 8): read at each call, so an older Flock without it answers "no search" and the
// row goes to the agent's job; and what it gathers of the family's likes (household facts, a short memory search).
const platform = flock.platform as unknown as { search?: (kind: string, body: unknown) => Promise<unknown>; household?: { get(): Promise<unknown> }; memory: { search(q: string, o: unknown): Promise<unknown> }; app?: { rename?: (name: string) => Promise<unknown> } };
// With search in code, the setup's end finds things to do near each stop itself: no brief-wide suggest job (live 35895).
searchDeps.placesInCode = typeof platform.search === "function";
// The trip's name in Flock follows its own (platform.app.rename, Flock 7abcb6cc1); none on an older SDK.
setAppRename(kit, typeof platform.app?.rename === "function" ? (name) => platform.app!.rename!(name) : undefined);
routeRoutes(flock.hono, kit, {
  photos, logos, country: (q) => geo.country!(q), geocode: searchDeps.geocode, intent: searchDeps.intent, now: searchDeps.now, model: searchDeps.model, push, tell: news.tell,
  search: async (kind, body) => (typeof platform.search === "function" ? platform.search(kind, body) : { ok: false, code: "no_search", message: "this Flock has no search for apps" }),
  household: async () => (platform.household ? platform.household.get() : { ok: false, reason: "no household" }),
  memory: (q, o) => platform.memory.search(q, o),
});
// Booking changes from the family's email (Flock's receive call, booking_changed): cancellations, moves and new bookings, in code.
receiveRoutes(flock.hono, kit, { push, tell: news.tell });
daysRoutes(flock.hono, kit, { photos, intent: searchDeps.intent, geocode: searchDeps.geocode, push });
// Compare stays: every stay option side by side, and the agent's stay-details job for their photos and reviews.
compareRoutes(flock.hono, kit, { intent: searchDeps.intent, now: searchDeps.now, geocode: searchDeps.geocode });
// The trip's own setup (agentInterface.setup): status, and the person's yes or skip.
setupRoutes(flock.hono, kit, { model: searchDeps.model, now: searchDeps.now, basePath: flock.env.basePath });
// Once on boot: the trip's calendar items as they are now (a new name since the last push, or this version's wording). Unchanged
// items are skipped by the push's own comparison, so a restart sends nothing new (task 24 review I2).
// A refused boot push (Flock not yet knowing this version's token) is tried again a few times (pushOnBoot).
void pushOnBoot(kit, push);
// The Map tab: the route's places from the geocoder, and OpenStreetMap tiles fetched and kept by the app (the page may load
// images only from the app itself).
mapRoutes(flock.hono, kit, geo);
tileRoutes(flock.hono, { dir: join(kit.ctx.dataDir, "cache", "tiles") });
// City and idea photos, the same way: fetched once from their link, kept, served same-origin.
photoRoutes(flock.hono, { dir: join(kit.ctx.dataDir, "cache", "photos") });

// The app's own API path ("/a/<app id>/api"), for the agent's calls after $FLOCK_API_URL.
const apiPath = () => `${(process.env.APP_BASE_PATH ?? (process.env.APP_ID ? `/a/${process.env.APP_ID}` : "")).replace(/\/+$/, "")}/api`;
// The daily watch wakes the agent only when a flight leaves within 3 days or a train ticket is still waitlisted, and re-arms
// each flight's soon look (3 hours before it leaves; only when not looked up in the last 2). Both stand down once Flock's
// core prep watches the trip's events (platform.events.prepInCore; false on an older Flock or any failure).
const inCore = () => prepInCore(events);
const soon = soonWatch({ kit, jobs: flock.platform.jobs, store: routineStateStore(kit.ctx.dataDir, "trip-watch-switch"), api: apiPath, inCore, holdBusy: flock.holdBusy });
soon.followChanges();
const watch = watchRoutine(kit, apiPath, undefined, inCore);
flock.setRoutines({ [WATCH_ROUTINE]: async (ctx) => { await soon.watchRan(); await watch(ctx); }, [NEWS_ROUTINE]: () => news.flush() });
// A search run's deadline job finishes the run if its last batch never came; each flight's soon job looks it up.
flock.setJobs({ [RUN_DEADLINE_JOB]: () => finishDueRuns(kit, searchDeps), [SOON_JOB]: (ctx, item) => soon.look(ctx, item) });
flock.listen();
