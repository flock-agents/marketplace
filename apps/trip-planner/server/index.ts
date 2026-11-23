import { agentOps } from "./agentOps";
import { searchRoutes } from "./search/routes";
import { createFlockApp } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";

const flock = createFlockApp({ ops: agentOps(() => flock.hono) });
const kit = await mountKit(flock, { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS });
searchRoutes(flock.hono, kit, {});
// App-specific routes go here. Agents and the pages use the uniform /api/_data/<table> routes.
flock.listen();
