// calendar-desk subprocess ENTRYPOINT. The platform injects PORT, APP_ID, APP_DATA_DIR and, once
// paired, FLOCK_API_URL / FLOCK_APP_TOKEN / FLOCK_WEBHOOK_SECRET. Everything below the SDK call is
// this app's own: the lifecycle hooks, the operations the agent may call, the job handlers and the widget route.
import { createFlockApp } from "@flock/app-sdk";
import { calendarDeskHooks } from "./lifecycle";
import { ops } from "./ops";
import { widgetRoutes } from "./widget";
import { calendarDeskJobs } from "./jobs";
import { moveToStore } from "./central";
import { healthRoutes } from "./health";
import { useBusyHold, holdBusy } from "./busy-hold";

const flock = createFlockApp({ lifecycle: calendarDeskHooks, ops, jobs: calendarDeskJobs });
useBusyHold(flock.holdBusy);
// The linked SDK resolves its own hono copy; the types differ nominally, the runtime is one Hono.
flock.hono.route("/", widgetRoutes as never);
flock.hono.route("/", healthRoutes(flock.env.appId) as never);
flock.listen();
// Once at start (3.0): move this app's own rows and steps into Flock's event store. Cheap once done; the daily run tries
// again until it is.
const release = holdBusy();
moveToStore(flock.platform, new Date())
  .catch((err: any) => console.warn(`[calendar-desk] event store move: ${err?.message ?? err}`))
  .finally(release);
