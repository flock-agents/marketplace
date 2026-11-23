import { createFlockApp } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import { createGeocoder } from "./geo";
import { agentOps } from "./agentOps";
import { mountRoutes, resolveInBackground } from "./routes";
import { SOON_ROUTINE, WATCH_ROUTINE, soonRoutine, watchRoutine } from "./watch";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";

// The app's operations for its agent (agentOps.ts): Flock relays the agent's calls to them.
const flock = createFlockApp({ ops: agentOps(() => flock.hono) });
const kit = await mountKit(flock, { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS });
const geo = createGeocoder({ db: kit.db });
mountRoutes(flock.hono, kit, geo);
resolveInBackground(kit, geo); // pins any stop still without coordinates; the sample trip is already exact, so this does nothing there
// The app's own API path ("/a/<app id>/api"), for the agent's calls after $FLOCK_API_URL.
const apiPath = () => `${(process.env.APP_BASE_PATH ?? (process.env.APP_ID ? `/a/${process.env.APP_ID}` : "")).replace(/\/+$/, "")}/api`;
// The daily watch wakes the agent only when a flight leaves within 3 days or a train ticket is still waitlisted; the hourly
// soon check only when a flight leaves in about 3 hours and was not looked up in the last 2.
flock.setRoutines({ [WATCH_ROUTINE]: watchRoutine(kit, apiPath), [SOON_ROUTINE]: soonRoutine(kit, apiPath) });
flock.listen();
