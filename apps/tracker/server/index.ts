import { createFlockApp } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import manifest from "../flock.app.json" with { type: "json" };

const flock = createFlockApp();
// customize: what the owner (or their agent) may change without code: kept as the app's data, through every update.
await mountKit(flock, { schema, seed, customize: manifest.customize });
// App-specific routes go here, e.g. flock.hono.get("/api/summary", …). Agents use /api/_data for rows.
flock.listen();
