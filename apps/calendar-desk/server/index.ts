// calendar-desk subprocess ENTRYPOINT. The platform injects PORT, APP_ID, APP_DATA_DIR and, once
// paired, FLOCK_API_URL / FLOCK_APP_TOKEN / FLOCK_WEBHOOK_SECRET. Everything below the SDK call is
// this app's own: the lifecycle hooks, the operations the agent may call, the widget route, and the
// minute loop.
import { createFlockApp } from "@flock/app-sdk";
import { calendarDeskHooks } from "./lifecycle";
import { ops } from "./ops";
import { widgetRoutes } from "./widget";
import { startMinuteLoop } from "./scheduler";
import { retryUnfinishedInits } from "./init-retry";
import { moveToStore } from "./central";
import { healthRoutes } from "./health";

const flock = createFlockApp({ lifecycle: calendarDeskHooks, ops });
// The linked SDK resolves its own hono copy; the types differ nominally, the runtime is one Hono.
flock.hono.route("/", widgetRoutes as never);
flock.hono.route("/", healthRoutes(flock.env.appId) as never);
flock.listen();
// Each minute: first reads that have not landed, then (3.0, once) moving this app's own rows and steps into Flock's
// event store. Both are cheap once done; a Flock with no event store skips the move.
startMinuteLoop(flock.platform, async () => {
  await retryUnfinishedInits(flock.platform, new Date());
  try { await moveToStore(flock.platform, new Date()); } catch (err: any) { console.warn(`[calendar-desk] event store move: ${err?.message ?? err}`); }
});
