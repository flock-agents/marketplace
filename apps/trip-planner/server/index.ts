import { createFlockApp } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import { createGeocoder } from "./geo";
import { agentOps } from "./agentOps";
import { mountRoutes, resolveInBackground } from "./routes";
import { SOON_ROUTINE, WATCH_ROUTINE, soonRoutine, watchRoutine } from "./watch";
import { searchRoutes, type SearchDeps } from "./search/routes";
import { platformSearchApi } from "./search/search-api";
import { finishDueRuns } from "./search/gather";
import { placesGeocoder } from "./search/activities";
import { readBrief } from "./search/brief";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";

// The app's operations for its agent (agentOps.ts): Flock relays the agent's calls to them.
const flock = createFlockApp({ ops: agentOps(() => flock.hono) });
const kit = await mountKit(flock, { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS });
const geo = createGeocoder({ db: kit.db });
mountRoutes(flock.hono, kit, geo);
resolveInBackground(kit, geo); // pins any stop still without coordinates; the sample trip is already exact, so this does nothing there

// Search: stays, travel and things to do.
const searchApi = platformSearchApi(flock.platform);
const searchDeps: SearchDeps = {
  api: searchApi,
  intent: (name, payload) => flock.platform.agent.intent(name, payload),
  model: flock.platform.model,
  now: () => new Date(),
  // Parallel places first, near the trip's place; then the free geocoder.
  geocode: placesGeocoder(searchApi, () => readBrief(kit)?.place, (q) => geo.lookup(q)),
};
searchRoutes(flock.hono, kit, searchDeps);
// Runs whose site jobs went quiet still finish at their deadline.
const sweep = setInterval(() => { finishDueRuns(kit, searchDeps).catch((e) => console.error("[search] finishing runs failed:", e)); }, 5 * 60_000);
sweep.unref?.();

// The app's own API path ("/a/<app id>/api"), for the agent's calls after $FLOCK_API_URL.
const apiPath = () => `${(process.env.APP_BASE_PATH ?? (process.env.APP_ID ? `/a/${process.env.APP_ID}` : "")).replace(/\/+$/, "")}/api`;
// The daily watch wakes the agent only when a flight leaves within 3 days or a train ticket is still waitlisted; the hourly
// soon check only when a flight leaves in about 3 hours and was not looked up in the last 2.
flock.setRoutines({ [WATCH_ROUTINE]: watchRoutine(kit, apiPath), [SOON_ROUTINE]: soonRoutine(kit, apiPath) });
flock.listen();
