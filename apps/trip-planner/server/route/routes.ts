import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { and, eq, isNotNull, ne, sql } from "drizzle-orm";
import { stopDates, tripSpan, currentDates } from "./nights";
import { setRoute, changeRoute, routeView, changesSince, logChange } from "./ops";
import { nextStatus, blockedStay } from "./state";
import { consequences, optionChips, optionChipKinds, needsConfirm, type Booked, type Consequence } from "./deps";
import type { RouteMode, RouteRow, RowEvent, RowStatus } from "./types";
import { route_rows, stops as bookedStops, bookings } from "../db/schema";
import { candidates, activities } from "../search/schema";
import { SiteItem, addRowOptions } from "../search/gather";
import type { CandidateInput } from "../search/types";
import { readBrief } from "../search/brief";
import type { SearchDeps } from "../search/routes";
import { sellerSite, siteOfUrl } from "../search/sdk-adapter";

/** What the route's row buttons are given: each optional so a test (or an older Flock) can leave it out. */
export interface RouteDeps {
  /** Wakes the paired agent with a declared intent (platform.agent.intent). */
  intent?: (name: string, payload: Record<string, unknown>) => Promise<unknown>;
  now?: () => Date;
  /** The ranking model for options added to a row (none: ranked by code alone). */
  model?: SearchDeps["model"];
}

/** How long the agent has to answer a Find or a Book before the row reads no_answer. */
export const ANSWER_DEADLINE_MIN = 10;

type Option = { chips?: string[]; chip_kinds?: ("nights" | "clash" | "warning")[]; id: string; kind: string; name: string | null; offers: { site: string; price_total: number; url: string }[]; trip: any; for_dates: string | null; stale: boolean };

/** Who wrote: an agent op carries x-flock-agent (agentOps.ts); anything else is the person. */
export const who = (get: (n: string) => string | undefined): { actor: "person" | "agent"; by: string } => {
  const a = get("x-flock-agent")?.trim(); if (a) return { actor: "agent", by: `agent:${a}` };
  const u = get("x-flock-user")?.trim();
  return { actor: "person", by: u ? `user:${u}` : "app" };
};

const readJson = async (c: { req: { json: () => Promise<unknown> } }): Promise<unknown> => { try { return await c.req.json(); } catch { return null; } };

/** Searching or booking past the deadline reads no_answer; worked out on read, no timers. */
const effective = (r: RouteRow, now: Date): RouteRow =>
  (r.status === "searching" || r.status === "booking") && r.deadline_at && Date.parse(r.deadline_at) < now.getTime() ? { ...r, status: nextStatus(r, { kind: "timeout" }, { currentDates: "" }) } : r;

/** Everything booked on the trip, from the bookings' timeline entries; each linked to the route row holding its booking. */
export function bookedItems(kit: Kit, rows: RouteRow[]): Booked[] {
  const entries = kit.db.select().from(bookedStops).where(and(isNotNull(bookedStops.booking_id), ne(bookedStops.status, "cancelled"))).all() as any[];
  const fromTimeline = entries.flatMap((e): Booked[] => {
    const kind = e.kind === "stay" ? "stay" : e.kind === "activity" ? "activity" : e.kind === "flight" || e.kind === "train" || e.kind === "transit" ? "leg" : null;
    if (!kind) return [];
    const at = (d: string, t: string | null) => (t ? `${d}T${t}` : d);
    const row = rows.find((r) => r.booking_id && r.booking_id === e.booking_id);
    const mode: RouteMode | undefined = e.kind === "flight" ? "fly" : e.kind === "train" ? "train" : undefined;
    return [{ id: e.id, kind, rowId: row?.id ?? null, from: at(e.day, e.time), to: at(e.end_day ?? e.day, e.end_time ?? (e.end_day ? null : e.time)), place: e.place ?? "", label: e.title, ...(mode && { mode }) }];
  });
  // A row booked on the route with no timeline entry for its booking still counts, at the row's own dates (once per booking).
  const seen = new Set(entries.map((e) => e.booking_id));
  const { from, to } = tripSpan(rows);
  const spans = from && to ? stopDates(rows, from, to) : {};
  const fromRows = rows.flatMap((r, i): Booked[] => {
    if (r.status !== "done" || !r.booking_id || seen.has(r.booking_id)) return [];
    seen.add(r.booking_id);
    if (r.type === "leg" && r.depart_at && r.arrive_at) {
      return [{ id: r.id, kind: "leg", rowId: r.id, from: r.depart_at, to: r.arrive_at, place: rows[i + 1]?.place ?? "", label: `${rows[i - 1]?.place ?? ""} → ${rows[i + 1]?.place ?? ""}`, ...(r.mode && { mode: r.mode }) }];
    }
    const d = spans[r.id];
    return r.type === "stop" && d ? [{ id: r.id, kind: "stay", rowId: r.id, from: d.from, to: d.to, place: r.place ?? "", label: `The stay in ${r.place}` }] : [];
  });
  // An activity with a booked value counts at its own day and times, tied to the stop whose days hold it.
  const fromActivities = (kit.db.select().from(activities).where(isNotNull(activities.booked)).all() as any[]).flatMap((a): Booked[] => {
    if (!a.day || a.status === "rejected") return [];
    const stop = rows.find((r) => r.type === "stop" && spans[r.id] && a.day >= spans[r.id].from && a.day <= spans[r.id].to);
    return [{ id: a.id, kind: "activity", rowId: stop?.id ?? null, from: a.start ? `${a.day}T${a.start}` : a.day, to: a.end ? `${a.day}T${a.end}` : a.start ? `${a.day}T${a.start}` : a.day, place: stop?.place ?? a.place ?? "", label: a.name }];
  });
  return [...fromTimeline, ...fromRows, ...fromActivities];
}

const parse = <T>(s: unknown, fallback: T): T => { try { return s == null ? fallback : JSON.parse(String(s)); } catch { return fallback; } };

function rowOptions(kit: Kit): Record<string, Option[]> {
  const out: Record<string, Option[]> = {};
  const all = kit.db.select().from(candidates).where(and(isNotNull(candidates.row_id), ne(candidates.state, "dropped"))).orderBy(sql`rowid`).all() as any[];
  for (const c of all) (out[c.row_id] ??= []).push({ id: c.id, kind: c.kind, name: c.name, offers: parse(c.offers, []), trip: parse(c.trip, null), for_dates: c.for_dates, stale: !!c.stale });
  return out;
}

const legOption = (rows: RouteRow[], legId: string, o: Option) => {
  const i = rows.findIndex((r) => r.id === legId);
  const mode: RouteMode = o.kind === "flight" ? "fly" : o.kind === "train" ? "train" : "bus";
  return { depart_at: String(o.trip?.depart_at ?? ""), arrive_at: String(o.trip?.arrive_at ?? ""), from_place: rows[i - 1]?.place ?? "", to_place: rows[i + 1]?.place ?? "", mode };
};

export function routeRoutes(hono: Hono<any>, kit: Kit, deps: RouteDeps = {}) {
  const now = () => (deps.now ?? (() => new Date()))();
  const rowsNow = () => routeView(kit).map((r) => effective(r, now()));
  const touch = (id: string, patch: Record<string, unknown>, by: string) => {
    kit.db.update(route_rows).set({ ...patch, updated_at: now().toISOString(), updated_by: by } as any).where(eq(route_rows.id, id)).run();
    kit.emitChange("route_rows", id, "update", by);
  };
  const no = (say: string, status: 400 | 404 | 409 | 502 | 503 = 409) => ({ body: { ok: false as const, say }, status });
  /** The row and the route, or a refusal. */
  const rowOf = (id: string) => {
    const rows = rowsNow();
    const row = rows.find((r) => r.id === id);
    return { rows, row };
  };
  const ask = async (name: string, payload: Record<string, unknown>) => {
    if (!deps.intent) return no("The agent can't be reached from here.", 503);
    try { await deps.intent(name, payload); return null; } catch { return no("The agent didn't answer; try again.", 502); }
  };
  /** A Book that got no answer can be retried or changed: it still holds its choice. */
  const retryable = (row: RouteRow): RouteRow => (row.status === "no_answer" && row.chosen_id ? { ...row, status: "book" } : row);
  const step = (row: RouteRow, rows: RouteRow[], event: RowEvent): RowStatus => nextStatus(row, event, { currentDates: currentDates(rows, row) });

  hono.get("/api/route", (c) => {
    const rows = rowsNow();
    const { from, to } = tripSpan(rows);
    const options = rowOptions(kit);
    if (from && to) {
      const booked = bookedItems(kit, rows);
      for (const [rowId, list] of Object.entries(options)) {
        if (rows.find((r) => r.id === rowId)?.type !== "leg") continue;
        for (const o of list) {
          try {
            const cs = consequences(rows, booked, { legId: rowId, option: legOption(rows, rowId, o) }, to);
            o.chips = optionChips(cs); o.chip_kinds = optionChipKinds(cs);
          } catch { /* an option without times has no chips */ }
        }
      }
    }
    // Why a row is in clash: the say of the clash a chosen leg's times make with it (a clash row still holds its booking).
    let out: (RouteRow & { clash_say?: string })[] = rows;
    if (from && to && rows.some((r) => r.status === "clash")) {
      const booked = bookedItems(kit, rows.map((r) => (r.status === "clash" ? { ...r, status: "done" as const } : r)));
      const says: Record<string, string> = {};
      rows.forEach((l, i) => {
        if (l.type !== "leg" || !l.depart_at || !l.arrive_at || !l.mode || !["book", "booking", "done", "no_answer"].includes(l.status)) return;
        const option = { depart_at: l.depart_at, arrive_at: l.arrive_at, from_place: rows[i - 1]?.place ?? "", to_place: rows[i + 1]?.place ?? "", mode: l.mode };
        for (const x of consequences(rows, booked, { legId: l.id, option }, to)) {
          if (x.kind === "clash" && x.booked.rowId && x.booked.rowId !== l.id) says[x.booked.rowId] ??= x.say;
        }
      });
      out = rows.map((r) => (r.status === "clash" && says[r.id] ? { ...r, clash_say: says[r.id] } : r));
    }
    return c.json({ rows: out, stops: from && to ? stopDates(rows, from, to) : {}, options });
  });

  // Find: a leg asks for ways to travel, a stay for places to stay (once both its legs are chosen).
  hono.post("/api/route/:id/find", async (c) => {
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row || (row.type !== "leg" && row.type !== "stop")) return c.json(no("There is no such row on the route.", 404).body, 404);
    if (row.type === "stop" && blockedStay(rows, row.id)) return c.json(no("Stays are searched once the legs are chosen.").body, 409);
    const status = step(row, rows, { kind: "find" });
    if (status === row.status) return c.json(no("This row already has a choice; change it first.").body, 409);
    const { from, to } = tripSpan(rows);
    if (!from || !to) return c.json(no("The route has no dates yet.").body, 409);
    const for_dates = currentDates(rows, row);
    let refusal;
    if (row.type === "leg") {
      const i = rows.indexOf(row), prev = rows[i - 1], next = rows[i + 1];
      const b = readBrief(kit) as Record<string, any> | null;
      const keep = next?.type === "stop" ? next.nights : prev?.type === "stop" ? prev.nights : null;
      refusal = await ask("find-options", { row_id: row.id, from: prev?.place, to: next?.place, date: for_dates, travellers: { adults: b?.adults ?? null, children_ages: b?.children_ages ?? [] }, keep_nights: keep, for_dates });
    } else {
      const d = stopDates(rows, from, to)[row.id];
      const near = (readBrief(kit) as Record<string, any> | null)?.near;
      const prefs = parse<Record<string, any>>((kit.db.select({ prefs: route_rows.prefs }).from(route_rows).where(eq(route_rows.id, row.id)).get() as any)?.prefs, {});
      refusal = await ask("find-stays", { row_id: row.id, place: row.place, check_in: d.from, check_out: d.to, ...(near && { near }), ...(prefs.parking != null && { parking: prefs.parking }), for_dates });
    }
    if (refusal) return c.json(refusal.body, refusal.status as 502);
    touch(row.id, { status, deadline_at: new Date(now().getTime() + ANSWER_DEADLINE_MIN * 60_000).toISOString() }, who((n) => c.req.header(n)).by);
    return c.json({ ok: true, status });
  });

  // The agent's options for one row (add_candidates with row_id). Options for dates the row no longer has are kept, stale.
  hono.post("/api/route/:id/candidates", async (c) => {
    const body = (await readJson(c)) as Record<string, any> | null;
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    if (!body || typeof body.for_dates !== "string" || !Array.isArray(body.items)) return c.json(no("Send {row_id, for_dates, items} as JSON; for_dates exactly as the request gave it.", 400).body, 400);
    const by = who((n) => c.req.header(n)).by;
    const stale = body.for_dates !== currentDates(rows, row);
    const good: CandidateInput[] = [];
    for (const raw of body.items as unknown[]) {
      const p = SiteItem.safeParse(raw);
      if (!p.success) continue;
      const x = p.data;
      const kind = x.kind ?? (row.type === "stop" ? "stay" : "flight");
      if ((row.type === "stop") !== (kind === "stay")) continue;
      const named = (raw as any)?.offer?.site;
      const item = { ...x, kind, offer: { ...x.offer, site: typeof named === "string" && named.trim() ? sellerSite(named) : siteOfUrl(x.offer.url) } } as CandidateInput;
      for (const k of Object.keys(item) as (keyof CandidateInput)[]) if (item[k] === undefined) delete item[k];
      good.push(item);
    }
    const added = good.length;
    if (added) await addRowOptions(kit, { model: deps.model }, { row_id: row.id, for_dates: body.for_dates, stale, items: good }, by);
    const status = added ? step(row, rows, { kind: "options_added", forDates: body.for_dates }) : row.status;
    if (status !== row.status) touch(row.id, { status, deadline_at: null }, by);
    return c.json({ ok: true, added, dropped: body.items.length - added, stale, status });
  });

  // Choose one option. Clashes with something booked need the person's confirm; warnings never do.
  hono.post("/api/route/:id/choose", async (c) => {
    const body = (await readJson(c)) as Record<string, any> | null;
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    if (row.status !== "options" && row.status !== "book") return c.json(no("This row has no options to choose from yet.").body, 409);
    const option = (rowOptions(kit)[row.id] ?? []).find((o) => o.id === body?.candidate_id);
    if (!option) return c.json(no("That option isn't one of this row's.", 404).body, 404);
    const w = who((n) => c.req.header(n));
    if (row.type === "stop") {
      kit.sqlite.transaction(() => {
        touch(row.id, { status: "book", chosen_id: option.id }, w.by);
        logChange(kit, w.actor, { op: "choose", row: row.id, place: row.place, option: option.name }, w.by);
      })();
      return c.json({ ok: true, status: "book", recheck: [] });
    }
    const { to } = tripSpan(rows);
    const opt = legOption(rows, row.id, option);
    if (!to || !opt.depart_at || !opt.arrive_at) return c.json(no("That option has no times.", 400).body, 400);
    const cs = consequences(rows, bookedItems(kit, rows), { legId: row.id, option: opt }, to);
    const clashes = cs.filter((x): x is Extract<Consequence, { kind: "clash" }> => x.kind === "clash");
    // Clashes, a stop left with no night, and a trip end passed all need the person's yes; the trip end never moves unasked.
    const ask = needsConfirm(cs);
    if (ask.length && body?.confirm !== true) return c.json({ ok: false, needsConfirm: true, clashes: ask, chips: optionChips(cs) });
    // A chosen stay whose nights moved: still to book goes back to book (its price was for the old nights); one being
    // booked becomes a clash (what is being bought may not match the new dates); a booked one is never touched here.
    const moved = cs.flatMap((x) => (x.kind === "stay_to_recheck" ? [rows.find((r) => r.id === x.stopId)!] : []));
    const recheck = moved.filter((r) => r.status === "book" || r.status === "options").map((r) => r.id);
    kit.sqlite.transaction(() => {
      touch(row.id, { status: "book", chosen_id: option.id, depart_at: opt.depart_at, arrive_at: opt.arrive_at, mode: opt.mode, deadline_at: null }, w.by);
      const hit = new Set(clashes.map((x) => x.booked.rowId).filter((id): id is string => !!id && id !== row.id));
      for (const r of moved) if (r.status === "booking" || (r.status === "no_answer" && r.chosen_id)) hit.add(r.id);
      for (const id of hit) touch(id, { status: "clash" }, w.by);
      for (const id of recheck) touch(id, { status: "book", deadline_at: null }, w.by);
      logChange(kit, w.actor, { op: "choose", row: row.id, option: option.name, depart_at: opt.depart_at, arrive_at: opt.arrive_at, clashes: [...hit], stay_to_recheck: recheck }, w.by);
    })();
    return c.json({ ok: true, status: "book", recheck, warnings: cs.flatMap((x) => (x.kind === "warning" ? [x.say] : [])) });
  });

  // Book the chosen option on one seller: the agent books it in its own browser.
  hono.post("/api/route/:id/book", async (c) => {
    const body = (await readJson(c)) as Record<string, any> | null;
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    const seller = typeof body?.seller === "string" ? body.seller.trim() : "";
    if (!seller) return c.json(no("Say which seller to book on.", 400).body, 400);
    const status = step(retryable(row), rows, { kind: "book" });
    const option = (rowOptions(kit)[row.id] ?? []).find((o) => o.id === row.chosen_id);
    if (status === row.status || !option) return c.json(no("Choose an option before booking.").body, 409);
    const offer = option.offers.find((o) => sellerSite(o.site) === sellerSite(seller)) ?? option.offers[0];
    const refusal = await ask("book", { row_id: row.id, candidate_id: option.id, seller, price: offer?.price_total ?? null });
    if (refusal) return c.json(refusal.body, refusal.status as 502);
    touch(row.id, { status, deadline_at: new Date(now().getTime() + ANSWER_DEADLINE_MIN * 60_000).toISOString() }, who((n) => c.req.header(n)).by);
    return c.json({ ok: true, status });
  });

  // The agent records the booking on the row (row_booked): booking or clash → done.
  hono.post("/api/route/:id/booked", async (c) => {
    const body = (await readJson(c)) as Record<string, any> | null;
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    const bookingId = typeof body?.booking_id === "string" ? body.booking_id.trim() : "";
    if (!bookingId) return c.json(no("booking_id is required: add the booking with add_booking first.", 400).body, 400);
    if (!kit.db.select({ id: bookings.id }).from(bookings).where(eq(bookings.id, bookingId)).get()) return c.json(no("There is no booking with that id: add it with add_booking first, then use the booking_id it returns.", 404).body, 404);
    // no_answer is only how a late booking reads: the agent's late answer still lands.
    const status = step(row.status === "no_answer" ? { ...row, status: "booking" } : row, rows, { kind: "booked", bookingId });
    if (status !== "done") return c.json(no("This row is not being booked.").body, 409);
    const w = who((n) => c.req.header(n));
    kit.sqlite.transaction(() => {
      touch(row.id, { status, booking_id: bookingId, deadline_at: null }, w.by);
      logChange(kit, w.actor, { op: "booked", row: row.id, place: row.place, booking_id: bookingId }, w.by);
    })();
    return c.json({ ok: true, status });
  });

  // Fix a clash: the agent works out what to change. The row leaves clash when it is booked again or changed.
  hono.post("/api/route/:id/fix", async (c) => {
    const { row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    if (row.status !== "clash") return c.json(no("This row has no clash to fix.").body, 409);
    const refusal = await ask("fix-clash", { row_id: row.id });
    if (refusal) return c.json(refusal.body, refusal.status as 502);
    return c.json({ ok: true, status: row.status });
  });

  // Change: back to the row's options; a leg lets go of its times, so its stops return to the plan's dates.
  // A leg's stops go back to their planned dates: anything booked that no longer fits needs the person's confirm first.
  // Nothing is cancelled: a booked leg keeps its booking_id and the agent rebooks.
  hono.post("/api/route/:id/change", async (c) => {
    const body = (await readJson(c)) as Record<string, any> | null;
    const { rows, row } = rowOf(c.req.param("id"));
    if (!row) return c.json(no("There is no such row on the route.", 404).body, 404);
    const status = step(retryable(row), rows, { kind: "change" });
    if (status === row.status) return c.json(no("There is no choice on this row to change.").body, 409);
    const w = who((n) => c.req.header(n));
    let hit: string[] = [];
    const { to } = tripSpan(rows);
    if (row.type === "leg" && row.depart_at && row.arrive_at && to) {
      const planned = currentDates(rows, row);
      const i = rows.indexOf(row);
      const back = { depart_at: planned, arrive_at: planned, from_place: rows[i - 1]?.place ?? "", to_place: rows[i + 1]?.place ?? "", mode: row.mode ?? "train" };
      // The leg's own booking is not a clash with clearing it.
      const all = consequences(rows, bookedItems(kit, rows), { legId: row.id, option: back }, to);
      const ask = needsConfirm(all).filter((x) => x.kind !== "clash" || x.booked.rowId !== row.id);
      const clashes = ask.filter((x): x is Extract<Consequence, { kind: "clash" }> => x.kind === "clash");
      if (ask.length && body?.confirm !== true) return c.json({ ok: false, needsConfirm: true, clashes: ask });
      hit = [...new Set(clashes.map((x) => x.booked.rowId).filter((id): id is string => !!id))];
    }
    kit.sqlite.transaction(() => {
      touch(row.id, { status, chosen_id: null, deadline_at: null, ...(row.type === "leg" && { depart_at: null, arrive_at: null, mode: null }) }, w.by);
      for (const id of hit) touch(id, { status: "clash" }, w.by);
      logChange(kit, w.actor, { op: "change", row: row.id, place: row.place, clashes: hit }, w.by);
    })();
    return c.json({ ok: true, status });
  });
  hono.post("/api/route", async (c) => {
    const body = await readJson(c);
    if (!body || typeof body !== "object") return c.json({ ok: false, say: "Send the route as JSON." }, 400);
    const w = who((n) => c.req.header(n));
    const res = setRoute(kit, body, w.actor, w.by);
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.post("/api/route/change", async (c) => {
    const body = await readJson(c);
    if (!body || typeof body !== "object") return c.json({ ok: false, say: "Send the change as JSON." }, 400);
    const w = who((n) => c.req.header(n));
    const res = changeRoute(kit, body, w.actor, w.by);
    return c.json(res, res.ok ? 200 : 400);
  });
  hono.get("/api/route/changes", (c) => c.json({ changes: changesSince(kit, c.req.query("since") ?? "") }));
}
