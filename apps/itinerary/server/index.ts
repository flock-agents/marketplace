import { createFlockApp } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { normalisePlanTimes } from "./times";

const flock = createFlockApp();
// What the owner (or their agent) may change without code is flock.app.json "customize", read by the kit with the page
// files it names (pages/, templates/). It is kept as the app's data, through every update.
// A plan item's time is kept as HH:MM, whoever writes it, so each day sorts by time (beforeWrite: server/times.ts).
await mountKit(flock, { schema, seed, beforeWrite: normalisePlanTimes });
// App-specific routes go here, e.g. flock.hono.get("/api/summary", …). Agents use /api/_data for rows.
flock.listen();
