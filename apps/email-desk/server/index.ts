// email-desk subprocess ENTRYPOINT, bundled into .flock-out/server/index.js at build (Flock's scripts/bundle-server.ts).
// The platform injects PORT, APP_ID, APP_DATA_DIR and, once paired, FLOCK_API_URL / FLOCK_APP_TOKEN / FLOCK_WEBHOOK_SECRET.
// It boots, answers /health and /api/health, runs its routines and ops, and prints the ready line.
import { createFlockApp, type PlatformContext } from "@flock/app-sdk";
import { allOps, routineHandlers } from "./registry";
import { handleCardClosed } from "./drafts/send";
import { voiceRoutes } from "./routes/voice";
import { healthRoutes } from "./routes/health";
import { removalRoutes } from "./removal";
import { readingRoutes } from "./routes/reading";
import { createEmailDeskHooks } from "./lifecycle";

// The platform context is the app's own, read by the hooks that are not handed one (progress rows).
let platformRef: PlatformContext | null = null;
const lifecycle = createEmailDeskHooks({ platform: () => platformRef as PlatformContext });
const flock = createFlockApp({
  // First read and progress (lifecycle.ts).
  lifecycle,
  // Owed work as one-off jobs Flock wakes the app for: a first read's retry, the booking lookback (lifecycle.ts).
  jobs: lifecycle.jobs,
  // One run per account of the paired agent's Gmail (flock.app.json routines, event trigger per account).
  routines: routineHandlers,
  // reply_context, the draft ops, send_draft and the platform read ops (registry.ts).
  ops: allOps,
  // A draft card the person dismissed discards its draft (drafts/send.ts); a sent or expired one changes nothing.
  onCardClosed: (event, ctx) => handleCardClosed(event, ctx),
});
// The health Flock reads from a kit app (routes/health.ts). The app's page (src/) is built into dist/ and Flock serves it.
// The linked SDK resolves its own hono copy; the types differ nominally, the runtime is one Hono (as calendar-desk).
flock.hono.route("/", healthRoutes(flock.env.appId) as never);
// The person's voice editor (Task 2.9): GET/PUT /api/voice (routes/voice.ts).
flock.hono.route("/", voiceRoutes(flock.platform, () => flock.holdBusy()) as never);
// "Delete my mail data" (Task 2.10, R29): POST /api/mail-data/delete {confirm: true}, the person only (routes/voice.ts
// person()). The platform takes the deleted mail's cards off Home.
flock.hono.route("/", removalRoutes(() => platformRef) as never);
// "Read new mail automatically": GET/PUT /api/reading, the person only, their flag held by Flock (routes/reading.ts).
flock.hono.route("/", readingRoutes() as never);
platformRef = flock.platform;
flock.listen();
