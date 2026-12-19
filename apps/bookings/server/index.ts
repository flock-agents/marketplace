import { createFlockApp } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed, addPlanSampleBookings } from "./db/seed";
import { mountBookingRoutes } from "./bookings-routes";
import { SETTINGS } from "./db/constants";

const flock = createFlockApp();
// bookings is private: only the routes below write it, so a booking can never overlap another.
// Opening hours and slot length are settings (also listed in flock.app.json): the owner or an agent changes them without code,
// and the kit refuses values the slot loop cannot use (SETTINGS' checks).
// What the owner (or their agent) may change without code is flock.app.json "customize", read by the kit with the page files it
// names (pages/, templates/). It is kept as the app's data, through every update.
const kit = await mountKit(flock, { schema, seed, settings: SETTINGS, privateTables: { bookings: "GET/POST/PATCH/DELETE /api/bookings and GET /api/slots (see ARCHITECTURE.md)" } });
// Agents read and write services through /api/_data, and bookings through /api/bookings and /api/slots (see ARCHITECTURE.md).
addPlanSampleBookings(kit);   // a plan's sample services arrive without bookings: give Today something to show
mountBookingRoutes(flock.hono, kit.db, kit.emitChange, kit.settings, kit.flagSamples);
flock.listen();
