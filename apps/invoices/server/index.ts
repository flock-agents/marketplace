import { createFlockApp } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { guardInvoiceWrites, mountInvoiceRoutes, SERVER_COLUMNS } from "./invoice-routes";
import { tidyCustomerWrites } from "./gstin";
import { SETTINGS } from "./db/constants";

const flock = createFlockApp();
let db: Awaited<ReturnType<typeof mountKit>>["db"] | null = null;
let kitSettings: Awaited<ReturnType<typeof mountKit>>["settings"] | null = null;
guardInvoiceWrites(flock.hono, () => db, () => kitSettings);   // before the kit's routes: only drafts can be deleted, a customer's GSTIN is checked; bill_to and seller are the server's own (serverColumns)
// The business, its GST state code and the number prefix are settings (also listed in flock.app.json), each with its own check.
// What the owner (or their agent) may change without code is flock.app.json "customize", read by the kit with the page files it
// names (pages/, templates/). It is kept as the app's data, through every update.
// A customer's GSTIN is kept trimmed and in capitals, whoever writes it (beforeWrite: server/gstin.ts).
const kit = await mountKit(flock, { schema, seed, serverColumns: SERVER_COLUMNS, settings: SETTINGS, beforeWrite: tidyCustomerWrites });
db = kit.db;
kitSettings = kit.settings;
// App-specific routes (server/invoice-routes.ts): invoice-list, invoice/:id, invoice-summary, next-number. They add up the money and keep each issued invoice's copy of its customer and seller; agents write rows through /api/_data.
mountInvoiceRoutes(flock.hono, kit.db, kit.settings, kit.ctx.events, kit.status, kit.flagSamples);
flock.listen();
