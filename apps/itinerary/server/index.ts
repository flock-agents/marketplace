import { createFlockApp } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";

const flock = createFlockApp();
// What the owner (or their agent) may change without code is flock.app.json "customize", read by the kit with the page
// files it names (pages/, templates/). It is kept as the app's data, through every update.
await mountKit(flock, { schema, seed });
// App-specific routes go here, e.g. flock.hono.get("/api/summary", …). Agents use /api/_data for rows.
flock.listen();
