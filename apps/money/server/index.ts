import { createFlockApp } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { mountMoneyRoutes } from "./money-routes";
import { SETTINGS } from "./db/constants";
import manifest from "../flock.app.json" with { type: "json" };

const flock = createFlockApp();
// customize: what the owner (or their agent) may change without code: kept as the app's data, through every update.
const kit = await mountKit(flock, { schema, seed, settings: SETTINGS, customize: manifest.customize });
// overviewLead is an app setting: what the Overview leads with, changed without code (PATCH /api/_app/settings).
// App-specific routes: budget-status and monthly-totals (server/money-routes.ts). Agents use /api/_data for rows.
mountMoneyRoutes(flock.hono, kit.db, kit.flagSamples);
flock.listen();
