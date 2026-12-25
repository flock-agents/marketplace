// Family Calendar 4.0's own prep over the store's events, for as long as Flock does not prep this group itself (contract E
// prepInCore; the routines return early once it does). It is 3.6's prep as it was: plan-prep offers the events that came in
// (not the ones a person typed) that are new or moved, plan_done files the steps, trip offers follow the plan's types. What
// changed is where things live: the events and their steps on the store event (steps written with adoptSteps, each with its
// Home to-do), the plan marks in fc_store_plan, the trip sources from the store's sources.
import { addDays, isoDate, lastDay, pad, repeats } from "../src/pages/dates";
import {
  basisOf, getMeta, habitsOf, idsOf, markPlanAnswered, markTripOffers, openPlan, PLAN_MESSAGE, PLAN_HORIZON_DAYS, PLAN_MAX_CHARS, PLAN_MAX_EVENTS, PLAN_WAIT_MS, setMeta, stepRefusal, typesOf,
  type Cal, type Habits, type OpError, type PlanRecord, type TravelSnap, type Wake,
} from "./calendar";
import { defaultShowFrom } from "./db/reminder-events";
import * as K from "./kinds";
import { placeState } from "./tally";
import { listRows, markPlanned, planMarks, toRow, type StoreApi, type StoreRow } from "./store";
import { followJoins } from "./store-joins";
import { sourceLabels, unanswered } from "./store-reads";
import { fileSteps } from "./store-writes";

const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const refuse = (error: string, status = 400): OpError => ({ error, code: "APP_REFUSED", status });

/** The store's events from a month back to a year ahead: what prep and the trip offers look at; null when Flock did not answer.
 *  A planned or offered event still to come that is not among them may have been joined into another: its plan mark, type and
 *  offers go to that one. An event a person typed that another source tells of too (a mail's booking joined with it) came in
 *  from that source, so it is planned like any other. */
export async function prepRows(cal: Cal, store: StoreApi): Promise<StoreRow[] | null> {
  const { sqlite } = cal.kit, today = isoDate(cal.now());
  const r = await listRows(store, sqlite, addDays(today, -31), addDays(today, 365), addDays);
  if (!r.ok) return null;
  const planned = [...planMarks(sqlite)].filter(([, m]) => m.plan_basis >= today).map(([id]) => id);
  const inPlans = Object.entries(offersOf(cal)).filter(([, o]) => o.basis >= today).map(([id]) => id);
  const offered = (sqlite.query("SELECT event_ids FROM trip_offers WHERE last_date >= ?").all(today) as { event_ids: string }[]).flatMap((o) => idsOf(o.event_ids));
  const listed = new Set(r.data.map((e) => e.id));
  const joins = await followJoins(sqlite, store, [...new Set([...planned, ...inPlans, ...offered])].filter((id) => !listed.has(id)));
  if (!joins.ok) return null;
  const typed = r.data.filter((e) => e.imported === 0 && canPlan(e, today));
  await Promise.all(typed.map(async (e) => {
    const got = await store.get(e.id);
    if (got.ok && got.data.sources?.some((s) => !s.source.startsWith("typed:"))) e.imported = 1;
  }));
  return r.data;
}

/** The steps of these events, as the habits tally reads them (kind and place per step). */
const stepRows = (rows: StoreRow[]) => rows.flatMap((e) => e.steps.map((s) => ({ event_id: e.id, key: s.key, kind: s.kind, place: K.placeOf(s.kind, e), status: s.status })));

/** An event plan-prep may offer: active, one-off, from today to 90 days on. */
const canPlan = (e: StoreRow, today: string): boolean => e.status === "active" && !repeats(e) && e.date >= today && e.date <= addDays(today, PLAN_HORIZON_DAYS);

/** The events plan-prep offers (calendar.ts eventsToPlan): came in from a source, active, one-off, from today to 90 days on, never
 *  planned or no longer on the date and time they were planned for. */
export function storeEventsToPlan(cal: Cal, rows: StoreRow[]): { e: StoreRow; change: "new" | "moved" }[] {
  const today = isoDate(cal.now());
  const marks = planMarks(cal.kit.sqlite);
  return rows
    .filter((e) => e.imported === 1 && canPlan(e, today))
    .filter((e) => { const m = marks.get(e.id); return !m || m.plan_basis !== basisOf(e); })
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? "").localeCompare(b.start_time ?? ""))
    .map((e) => ({ e, change: marks.has(e.id) ? "moved" as const : "new" as const }));
}

/** An event offered this many times on the same date and time, and still not planned, is offered once a day after that. */
export const PLAN_OFFERS_MAX = 3;
const PLAN_OFFER_DAILY_MS = 24 * 3600_000;
const OFFERS = "plan_offers";
/** The last time each event waiting to be planned was in a plan, for the date and time (`basis`) it had then. */
type Offer = { basis: string; at: number; tries: number };
const offersOf = (cal: Cal) => getMeta<Record<string, Offer>>(cal.kit.sqlite, OFFERS) ?? {};

/** When an event may be in a plan again: at once when never offered or moved since; else PLAN_WAIT_MS after its last offer
 *  (so plan_done leaving it out does not offer it again straight away), a day after once it was offered PLAN_OFFERS_MAX times. */
function offerAgainAt(offers: Record<string, Offer>, e: StoreRow): number {
  const o = offers[e.id];
  if (!o || o.basis !== basisOf(e)) return 0;
  return o.at + (o.tries >= PLAN_OFFERS_MAX ? PLAN_OFFER_DAILY_MS : PLAN_WAIT_MS);
}

/** The events to plan now (of `waiting`), and when the next one held back may be offered (null when none is). */
export function planNow<T extends { e: StoreRow }>(cal: Cal, waiting: T[]): { ready: T[]; nextAt: number | null } {
  const offers = offersOf(cal), nowMs = cal.now().getTime();
  const ready: T[] = [];
  let nextAt: number | null = null;
  for (const p of waiting) {
    const at = offerAgainAt(offers, p.e);
    if (at <= nowMs) ready.push(p);
    else nextAt = Math.min(nextAt ?? at, at);
  }
  return { ready, nextAt };
}

/** The events just put in a plan are noted offered; the notes of events no longer waiting to be planned go. */
function noteOffered(cal: Cal, offered: StoreRow[], waitingIds: Set<string>, nowMs: number): void {
  const offers = offersOf(cal);
  const next: Record<string, Offer> = Object.fromEntries(Object.entries(offers).filter(([id]) => waitingIds.has(id)));
  for (const e of offered) {
    const o = offers[e.id], basis = basisOf(e);
    next[e.id] = { basis, at: nowMs, tries: o && o.basis === basis ? o.tries + 1 : 1 };
  }
  setMeta(cal.kit.sqlite, OFFERS, next);
}

/** One plan-prep run over the store (calendar.ts planPrep). A Flock that cannot keep steps (no adoptSteps): no wake, since no
 *  step the agent plans could be kept. `only`: just these events (the ones just saved). */
export async function storePlanPrep(cal: Cal, store: StoreApi, wake: Wake, only?: ReadonlySet<string>): Promise<{ woke: boolean; planId?: string; skipped?: "nothing" | "waiting" | "no-steps" | "unavailable"; waitUntil?: number }> {
  if (typeof store.adoptSteps !== "function") return { woke: false, skipped: "no-steps" };
  const { sqlite } = cal.kit;
  const rows = await prepRows(cal, store);
  if (!rows) return { woke: false, skipped: "unavailable" };
  const waiting = storeEventsToPlan(cal, rows);
  const asked = waiting.filter((p) => !only || only.has(p.e.id));
  if (!asked.length) return { woke: false, skipped: "nothing" };
  const now = cal.now(), nowMs = now.getTime();
  const open = openPlan(sqlite, nowMs);
  // An open plan waits for the agent's answer: a run for just-saved events (`only`) never replaces it (the follow-up job plans
  // them once it is answered or overdue); a catch-up run waits only while the plan holds one of its events.
  if (open && (only || open.events.some((r) => asked.some((p) => p.e.id === r.id && basisOf(p.e) === r.basis)))) return { woke: false, skipped: "waiting", waitUntil: open.createdAt + PLAN_WAIT_MS };
  // An event a plan offered lately (left out of plan_done, or its steps refused) waits before it is offered again.
  let picks = planNow(cal, asked).ready.slice(0, PLAN_MAX_EVENTS);
  if (!picks.length) {
    // All held: the follow-up goes at the first hold's end over every waiting event. One ready outside a just-saved run is
    // already followed up (plan_done, a failed wake's retry or the daily run), so its job is left as it is.
    const all = only ? planNow(cal, waiting) : { ready: [], nextAt: planNow(cal, asked).nextAt };
    if (all.ready.length || all.nextAt === null) return { woke: false, skipped: "nothing" };
    return { woke: false, skipped: "waiting", waitUntil: all.nextAt };
  }
  const planId = `p-${nowMs}`, appId = cal.appId ?? "family-calendar";
  const { tallied, places } = await habitsOf(cal, stepRows(rows));
  const habits: Record<string, { tier: K.Tier; tally: "on" | "off"; facts: string[] }> = {};
  for (const k of [...K.KINDS].sort((a, b) => (a.kind < b.kind ? -1 : 1))) {
    const st = tallied.get(k.kind)?.state;
    if (k.tier !== "judgement" && (st === "on" || st === "off")) habits[k.kind] = { tier: k.tier, tally: st, facts: [] };
  }
  const types = typesOf(sqlite);
  const members = (sqlite.query("SELECT name FROM members ORDER BY rowid").all() as { name: string }[]).map((m) => m.name);
  const marks = planMarks(sqlite);
  const labels = new Map<string, string[]>();
  await Promise.all(picks.map(async ({ e }) => { const r = await store.get(e.id); labels.set(e.id, r.ok ? sourceLabels(r.data, cal.appId) : []); }));
  const payloadOf = (list: typeof picks) => ({
    planId, appId, today: isoDate(now), nowLocal: hhmm(now), timezone: timezone(), members, habits,
    events: list.map(({ e, change }, i) => {
      const basis = marks.get(e.id)?.plan_basis;
      const was = change === "moved" && basis ? { date: basis.slice(0, 10), start_time: basis.length > 10 ? basis.slice(11) : null } : undefined;
      const pattern: Record<string, "on" | "off"> = {};
      for (const kind of K.PLACE_KINDS) { const st = placeState(places, kind, K.placeOf(kind, e)); if (st !== "none") pattern[kind] = st; }
      return { ref: `e${i + 1}`, event: `${appId}:${e.id}`, id: e.id, title: e.title, date: e.date, ...(lastDay(e) ? { end_date: lastDay(e) } : {}), start_time: e.start_time, who: e.who, location: e.location, notes: e.notes, kind: e.kind,
        sources: labels.get(e.id) ?? [], change, ...(types[e.id] ? { type: types[e.id] } : {}), ...(Object.keys(pattern).length ? { pattern } : {}),
        ...(was ? { was } : {}),
        steps: e.steps.map((s) => ({ key: s.key, kind: s.kind, title: s.title, due: s.due_date ?? e.date, ...(s.due_time ? { due_time: s.due_time } : {}), show_from: defaultShowFrom(s.due_date ?? e.date, isoDate(now)), closed: s.status !== "open" })) };
    }),
  });
  let payload = payloadOf(picks);
  while (picks.length > 1 && JSON.stringify(payload, null, 2).length > PLAN_MAX_CHARS) payload = payloadOf(picks = picks.slice(0, -1));
  const r = await wake(PLAN_MESSAGE, payload);
  if (!r?.ok) throw new Error(`the agent was not woken: ${r?.reason ?? "no answer"}`);
  setMeta(sqlite, "plan", { planId, createdAt: nowMs, events: picks.map(({ e }, i) => ({ ref: `e${i + 1}`, id: e.id, basis: basisOf(e) })) } satisfies PlanRecord);
  noteOffered(cal, picks.map((p) => p.e), new Set(waiting.map((p) => p.e.id)), nowMs);
  return { woke: true, planId };
}

/** plan_done over the store (calendar.ts planDone): the same checks, the steps kept on the store event with their to-dos. */
export async function storePlanDone(cal: Cal, store: StoreApi, p: Record<string, unknown>): Promise<{ accepted: string[]; refused: { step: string; reason: string }[] } | OpError> {
  const { sqlite } = cal.kit;
  const plan = getMeta<PlanRecord>(sqlite, "plan");
  if (typeof p.planId !== "string" || !plan || plan.planId !== p.planId) return refuse("planId is not the plan you were woken with (it was answered by a later plan, or never made): report the plan in your latest wake", 409);
  if (!Array.isArray(p.events)) return refuse("events must be a list of { event: \"e1\", type, steps: [{ key, kind, title, due, due_time?, show_from?, why? }] }");
  const now = cal.now(), today = isoDate(now), nowMs = now.getTime();
  const accepted: string[] = [], refused: { step: string; reason: string }[] = [];
  const seenEvents = new Set<string>();
  const rows = await prepRows(cal, store);
  const habits: Habits = await habitsOf(cal, stepRows(rows ?? []));
  const types = typesOf(sqlite);
  for (const entry of p.events as unknown[]) {
    const evRef = isObject(entry) && typeof entry.event === "string" ? entry.event : "?";
    const pr = plan.events.find((x) => x.ref === evRef);
    if (!pr) { refused.push({ step: evRef, reason: "event is not in this plan" }); continue; }
    if (seenEvents.has(evRef)) { refused.push({ step: evRef, reason: "event listed twice" }); continue; }
    seenEvents.add(evRef);
    const got = await store.get(pr.id);
    if (!got.ok) { refused.push({ step: evRef, reason: got.code === "not_found" ? "the event is no longer on the calendar" : `Flock did not answer: ${got.message}` }); continue; }
    const e = toRow(got.data);
    const type = (entry as Record<string, unknown>).type as K.EventType;
    if (!K.EVENT_TYPES.includes(type)) { refused.push({ step: evRef, reason: `type must be one of ${K.EVENT_TYPES.join(", ")}` }); continue; }
    const steps = (entry as Record<string, unknown>).steps;
    if (!Array.isArray(steps)) { refused.push({ step: evRef, reason: "steps must be a list (an empty one when nothing is needed)" }); continue; }
    if (steps.length && !K.typeTakesSteps(type)) { refused.push({ step: evRef, reason: `a ${type} gets no steps` }); continue; }
    if (e.status === "cancelled") {
      for (const s of steps) refused.push({ step: `${evRef}/${isObject(s) && typeof s.key === "string" ? s.key : "?"}`, reason: "the event was cancelled" });
    } else {
      const closed = new Set(e.steps.filter((x) => x.status !== "open").map((x) => x.key));
      const open = new Set(e.steps.filter((x) => x.status === "open").map((x) => x.key));
      const prepare = new Set(e.steps.filter((x) => x.status === "open" && x.kind === "prepare-ahead").map((x) => x.key));
      const seen = new Set<string>();
      const keep: { key: string; kind: string; title: string; due: string; due_time: string | null; show_from: string; why: string | null; place: string | null }[] = [];
      for (const s of steps) {
        const key = isObject(s) && typeof s.key === "string" ? s.key : "?";
        const why = stepRefusal(s, e, type, now, seen, closed, open, prepare, habits);
        if (why) { refused.push({ step: `${evRef}/${key}`, reason: why }); continue; }
        const st = s as Record<string, string>;
        const show = st.show_from ? (st.show_from < today ? today : st.show_from) : defaultShowFrom(st.due, today);
        keep.push({ key, kind: st.kind, title: st.title.trim(), due: st.due, due_time: st.due_time ?? null, show_from: show, why: text(st.why), place: K.placeOf(st.kind, e) });
        open.add(key);
        if (st.kind === "prepare-ahead") prepare.add(key);
      }
      if (keep.length && !(await fileSteps(cal, store, e.id, keep))) {
        for (const k of keep) refused.push({ step: `${evRef}/${k.key}`, reason: "Flock did not keep the step: send plan_done again" });
        continue;   // not marked planned: the next run offers it again
      }
      for (const k of keep) accepted.push(`${evRef}/${k.key}`);
    }
    markPlanned(sqlite, e.id, nowMs, pr.basis);
    types[e.id] = type;
  }
  setMeta(sqlite, "types", types);
  markPlanAnswered(sqlite, plan, nowMs);
  const snap = await storeTravel(cal, store);
  if (snap) markTripOffers(cal, snap);
  return { accepted, refused };
}

/** What the trip offers read (calendar.ts TravelSnap), from the store: the events, and the sources of every event the plan
 *  typed as travel or the store knows as travel (a trip's bookings), so a trip's span is known. */
const TRAVEL_KINDS = new Set(["flight", "train", "bus", "stay", "visit", "cab"]);
export async function storeTravel(cal: Cal, store: StoreApi, rows?: StoreRow[] | null): Promise<{ all: StoreRow[]; sources: TravelSnap["sources"] } | null> {
  const all = rows ?? (await prepRows(cal, store));
  if (!all) return null;
  const types = typesOf(cal.kit.sqlite);
  const sources: { event_id: string; source: string }[] = [];
  await Promise.all(all.filter((e) => types[e.id] === "journey" || types[e.id] === "stay" || TRAVEL_KINDS.has(e.store_kind)).map(async (e) => {
    const r = await store.get(e.id);
    if (r.ok) for (const s of r.data.sources ?? []) sources.push({ event_id: e.id, source: s.source });
  }));
  return { all, sources };
}

/** trip_offer_events over the store: the offer's events with each source and the booking refs the event holds. */
export async function storeTripOfferEvents(cal: Cal, store: StoreApi, offer: { id: string; state: string; first_date: string; last_date: string }) {
  const snap = await storeTravel(cal, store);
  if (!snap) return unanswered("its events could not be read");
  // Read after the events: an event joined into another is in the offer by that one's id from then on.
  const types = typesOf(cal.kit.sqlite);
  const offers = (cal.kit.sqlite.query("SELECT id, event_ids FROM trip_offers").all() as { id: string; event_ids: string }[]).map((o) => ({ id: o.id, ids: idsOf(o.event_ids) }));
  const ids = offers.find((o) => o.id === offer.id)?.ids ?? [];
  const offered = new Set(offers.flatMap((o) => o.ids));
  const tripSourced = new Set(snap.sources.filter((s) => s.source.startsWith("trip:")).map((s) => s.event_id));
  const span: [string, string] = [addDays(offer.first_date, -3), addDays(offer.last_date, 3)];
  const end = (e: StoreRow) => lastDay(e) ?? e.date;
  const own = snap.all.filter((e) => ids.includes(e.id));
  const later = snap.all.filter((e) => !offered.has(e.id) && !tripSourced.has(e.id) && (types[e.id] === "journey" || types[e.id] === "stay") && e.status !== "cancelled" && e.date <= span[1] && end(e) >= span[0]);
  const list = [...own, ...later].sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? "").localeCompare(b.start_time ?? ""));
  const events = await Promise.all(list.map(async (e) => {
    const r = await store.get(e.id);
    let travellers: string[] = [];
    try { travellers = e.travellers ? JSON.parse(e.travellers) : []; } catch { /* none */ }
    return { id: e.id, title: e.title, type: types[e.id] ?? null, date: e.date, end_date: lastDay(e), start_time: e.start_time, end_time: e.end_time, location: e.location, who: e.who, notes: e.notes,
      status: e.status, travellers, changed_at: e.changed_at != null ? new Date(e.changed_at).toISOString() : null,
      sources: r.ok ? (r.data.sources ?? []).map((s) => ({ source: s.source, label: s.label, match: e.refs })) : [] };
  }));
  return { offer_id: offer.id, state: offer.state, events };
}

/** get_booking_travellers over the store: the first active event holding one of the refs that has passengers. */
export async function storeBookingTravellers(cal: Cal, store: StoreApi, refs: string[]) {
  const norm = (id: string) => id.trim().toLowerCase().replace(/[\s-]+/g, "");
  const want = new Set(refs.map(norm));
  for (const e of (await prepRows(cal, store)) ?? []) {
    if (e.status === "cancelled" || !e.refs.some((r) => want.has(norm(r)))) continue;
    let t: string[] = [];
    try { t = e.travellers ? JSON.parse(e.travellers) : []; } catch { /* none */ }
    if (t.length) return { travellers: t, event_id: e.id, title: e.title };
  }
  return { travellers: [] as string[] };
}
