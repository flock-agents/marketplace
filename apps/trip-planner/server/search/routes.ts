import { driveLegs } from "../route/routes";
import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import type { PlatformContext } from "@flock/app-sdk";
import { readBrief, setBrief, missingForStay, missingForTravel } from "./brief";
import { startSearch, addCandidates, addDetails, finishIfDone, runView } from "./gather";
import { shortlistView, setCandidateState, agentOptions } from "./shortlist";
import { pinTrip } from "./distance";
import { suggestActivities, addActivitySuggestions, SuggestionsInput, type ActivityDeps } from "./activities";
import { swapStaysUnplaced } from "../days/ideas";
import { dropAsk } from "../asks";
import { keysOf, markSaved, parseKnown, syncOwnStays, turnOf } from "../setup/items";
import { setupStatus } from "../setup/status";
import { finderOf } from "../route/find";
import { nameParts, renameForChange } from "../trip-name";
import { tripRoute, followBriefDates } from "../route/ops";
import { setPendingDates } from "../setup/items";
import type { TellNews } from "../news";

/** What the search lane is given: each optional so a test (or an older Flock) can leave it out. */
export interface SearchDeps {
  /** Wakes the paired agent with a declared intent (platform.agent.intent). */
  intent?: (name: string, payload: Record<string, unknown>) => Promise<unknown>;
  /** Hands the agent news for the family (news.ts). */
  tell?: TellNews;
  now?: () => Date;
  /** platform.model, used by ranking (Task 6). */
  model?: any;
  /** The app finds things to do near each stop itself at the setup's end (platform search): no brief-wide suggest job then. */
  placesInCode?: boolean;
  /** Turns a place into coordinates (lane A's createGeocoder); null when it can't. */
  geocode?: ActivityDeps["geocode"];
  /** The app's one-off jobs (platform.jobs): each search run's deadline job. */
  jobs?: Pick<NonNullable<PlatformContext["jobs"]>, "schedule" | "cancel">;
}

/** Who wrote: the agent, the signed-in person, or the app, as the kit stamps it. */
const by = (get: (n: string) => string | undefined) => {
  const a = get("x-flock-agent")?.trim(); if (a) return `agent:${a}`;
  const u = get("x-flock-user")?.trim(); if (u) return `user:${u}`;
  return "app";
};

export function mountBriefRoutes(hono: Hono<any>, kit: Kit, deps: SearchDeps = {}) {
  hono.get("/api/brief", (c) => {
    const b = readBrief(kit);
    return c.json({ brief: b, missing: { stay: missingForStay(b), travel: missingForTravel(b) } });
  });
  hono.post("/api/brief", async (c) => {
    let body: unknown = null;
    try { body = await c.req.json(); } catch { /* an empty or broken body is refused below */ }
    if (!body || typeof body !== "object") return c.json({ ok: false, say: "Send the brief as JSON." }, 400);
    // `known`: the fields of this save that came from the calendar offer or memory, asked back in the setup.
    const known = parseKnown((body as Record<string, unknown>).known);
    if (!known.ok) return c.json(known, 400);
    const before = readBrief(kit);
    const finder = finderOf(kit), wasDone = setupStatus(kit).done, rowsBefore = finder?.snapshot();
    const partsBefore = nameParts(kit, before, tripRoute(kit));
    const res = setBrief(kit, body, by((n) => c.req.header(n)));
    if (res.ok) {
      // New dates the family gave move a route nothing is booked on (live 35895: the route stayed in December, so "when" was
      // confirmed as December after they said February); then a name made from the old place and month follows.
      const moved = followBriefDates(kit, before, readBrief(kit), by((n) => c.req.header(n)));
      // Dates of another length than the route's: kept as the dates to ask back (when, known) until set_route lays the route.
      if (moved === "length_changed") { const b = readBrief(kit)!; setPendingDates(kit, { from: b.start_date!, to: b.end_date! }); known.keys.add("when"); }
      else if (moved === "moved") setPendingDates(kit, null);
      renameForChange(kit, partsBefore, nameParts(kit, readBrief(kit), tripRoute(kit)));
      driveLegs(kit);
      markSaved(kit, keysOf(body as Record<string, unknown>), known.keys, by((n) => c.req.header(n)), turnOf((n) => c.req.header(n), c.req.raw));
      syncOwnStays(kit, by((n) => c.req.header(n)));
      const after = readBrief(kit);
      const ready = (b: typeof after) => !!(b?.place && b.start_date && b.end_date);
      // The save that first gives place and both dates (or changes the place) asks for activity ideas; it never fails the save.
      // With search in code, the setup's end finds them per stop instead (live 35895: a "Kerala" job's ideas matched no stop).
      if (!deps.placesInCode && ready(after) && (!ready(before) || before?.place !== after?.place)) {
        suggestActivities(kit, deps).catch((e) => console.error("[search] activity suggestions failed:", e));
      }
      // Points for the app's own distances (the place, what to stay near, the things to do); never holds up the save.
      pinTrip(kit, deps.geocode, after).catch((e) => console.error("[search] pinning the trip failed:", e));
      // The save that closes the setup finds for the whole trip, once; after the setup, a save that moved rows finds them again.
      if (finder && rowsBefore) { if (wasDone) void finder.refindMoved(rowsBefore, by((n) => c.req.header(n))); else finder.afterSetupSave(false, by((n) => c.req.header(n))); }
    }
    return c.json(res, res.ok ? 200 : !res.ok && res.code === "OTHER_TRIP" ? 409 : 400);
  });
}

const readJson = async (c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, any> | null> => {
  try { const b = await c.req.json(); return b && typeof b === "object" ? b as Record<string, any> : null; } catch { return null; }
};

export function mountGatherRoutes(hono: Hono<any>, kit: Kit, deps: SearchDeps) {
  hono.post("/api/search", async (c) => {
    const body = await readJson(c);
    const kind = body?.kind;
    if (kind !== "stay" && kind !== "travel") return c.json({ ok: false, say: "Say which search: stay or travel." }, 400);
    const res = await startSearch(kit, deps, kind, by((n) => c.req.header(n)));
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.post("/api/search/:run/candidates", async (c) => {
    const body = await readJson(c);
    if (!body || typeof body.site !== "string" || !body.site.trim()) return c.json({ ok: false, say: "Send {site, items, done, note} as JSON." }, 400);
    const res = await addCandidates(kit, deps, { run_id: c.req.param("run"), site: body.site, items: Array.isArray(body.items) ? body.items : [], done: body.done === true, note: typeof body.note === "string" ? body.note : undefined }, by((n) => c.req.header(n)));
    if (!res.ok) return c.json({ ok: false, say: res.say }, res.status as 404 | 409);
    return c.json(res);
  });
  hono.post("/api/search/:run/details", async (c) => {
    const body = await readJson(c);
    if (!body || !Array.isArray(body.items)) return c.json({ ok: false, say: "Send {items: [{id, site, rating?, rating_scale?, reviews?, recent_reviews?, photos?, cancellation?}], done} as JSON." }, 400);
    const res = await addDetails(kit, deps, { run_id: c.req.param("run"), items: body.items, done: body.done === true }, by((n) => c.req.header(n)));
    if (!res.ok) return c.json({ ok: false, say: res.say }, res.status as 404 | 409);
    return c.json(res);
  });
  hono.get("/api/search/:run", async (c) => {
    const id = c.req.param("run");
    await finishIfDone(kit, deps, id, (deps.now ?? (() => new Date()))());
    const view = runView(kit, id);
    return view ? c.json(view) : c.json({ ok: false, say: "There is no such search." }, 404);
  });
}

export function mountActivityRoutes(hono: Hono<any>, kit: Kit, deps: SearchDeps) {
  hono.post("/api/activities/suggest", async (c) => {
    const res = await suggestActivities(kit, deps);
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.post("/api/activities/suggestions", async (c) => {
    const body = await readJson(c);
    const parsed = SuggestionsInput.safeParse(body);
    if (!parsed.success) return c.json({ ok: false, say: "Send {items: [{name, place?, why}]} as JSON." }, 400);
    // Alternatives to an idea that is not on a day stay off the days too (task 19), whether the agent names the idea (swap_for)
    // or not (an Ideas ask still pending on an unplaced idea of that stop).
    const unplaced = swapStaysUnplaced(kit, { stopId: parsed.data.stop_id, swapFor: parsed.data.swap_for });
    const res = await addActivitySuggestions(kit, deps, parsed.data.items, by((n) => c.req.header(n)), parsed.data.stop_id, { unplaced });
    // The reply to an Ideas ask that names its idea answers it: the fallback above is then only for an agent that forgot swap_for.
    if (parsed.data.swap_for) dropAsk(kit, `swap:${parsed.data.swap_for}`);
    return c.json({ ok: true, ...res });
  });
}

export function mountShortlistRoutes(hono: Hono<any>, kit: Kit) {
  hono.get("/api/shortlist", (c) => c.json(shortlistView(kit)));
  hono.get("/api/options", (c) => c.json(agentOptions(kit)));
  hono.post("/api/candidates/:id", async (c) => {
    const body = await readJson(c);
    const res = setCandidateState(kit, c.req.param("id"), typeof body?.state === "string" ? body.state : "", by((n) => c.req.header(n)));
    return res.ok ? c.json(res) : c.json({ ok: false, say: res.say }, res.status);
  });
}

/** Everything the search lane serves. */
export function searchRoutes(hono: Hono<any>, kit: Kit, deps: SearchDeps = {}) {
  mountBriefRoutes(hono, kit, deps);
  mountGatherRoutes(hono, kit, deps);
  mountActivityRoutes(hono, kit, deps);
  mountShortlistRoutes(hono, kit);
}
