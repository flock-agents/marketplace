import { agentOps } from "./agentOps";
import { searchRoutes, type SearchDeps } from "./search/routes";
import { platformSearchApi } from "./search/search-api";
import { finishDueRuns } from "./search/gather";
import { placesGeocoder } from "./search/activities";
import { readBrief } from "./search/brief";
import { createFlockApp } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";

const flock = createFlockApp({ ops: agentOps(() => flock.hono) });
const kit = await mountKit(flock, { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS });
const searchApi = platformSearchApi(flock.platform);
const searchDeps: SearchDeps = {
  api: searchApi,
  intent: (name, payload) => flock.platform.agent.intent(name, payload),
  model: flock.platform.model,
  now: () => new Date(),
  // Parallel places first, near the trip's place; then the free geocoder.
  geocode: placesGeocoder(searchApi, () => readBrief(kit)?.place,
    async () => null), // wire lane A's createGeocoder at merge
};
searchRoutes(flock.hono, kit, searchDeps);
// Runs whose site jobs went quiet still finish at their deadline.
const sweep = setInterval(() => { finishDueRuns(kit, searchDeps).catch((e) => console.error("[search] finishing runs failed:", e)); }, 5 * 60_000);
sweep.unref?.();
// App-specific routes go here. Agents and the pages use the uniform /api/_data/<table> routes.
flock.listen();
