import { createFlockApp } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { mountMoneyRoutes } from "./money-routes";
import { fillDirections, mountDirection } from "./direction";
import { SETTINGS } from "./db/constants";

const flock = createFlockApp();
// Spent or received: a transaction write gets the sign its direction says, before the kit's routes store it.
let mounted: Awaited<ReturnType<typeof mountKit>> | null = null;
mountDirection(flock.hono, () => mounted);
// What the owner (or their agent) may change without code is flock.app.json "customize", read by the kit with the page files it
// names (pages/). It is kept as the app's data, through every update.
const kit = await mountKit(flock, { schema, seed, settings: SETTINGS });
mounted = kit;
fillDirections(kit);
// overviewLead is an app setting: what the Overview leads with, changed without code (PATCH /api/_app/settings).
// App-specific routes: budget-status and monthly-totals (server/money-routes.ts). Agents use /api/_data for rows.
mountMoneyRoutes(flock.hono, kit.db, kit.flagSamples);
flock.listen();
