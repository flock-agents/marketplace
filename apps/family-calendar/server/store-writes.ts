// Family Calendar 4.0's writes into Flock's event store: import_events written through platform.events.put and cancel, and
// an event's steps kept on the store event (adoptSteps, contract E) with their Home to-dos. The store owns the merge rules
// (an item is its source's ref, or joins the event that holds one of its booking refs): nothing here matches events by title
// or date. The family's members stay the app's own.
import { isoDate } from "../src/pages/dates";
import { checkItem, logChange, memberNamed, taskOf, type Cal, type ImportResult, type Item, type OpError } from "./calendar";
import { defaultShowFrom } from "./db/reminder-events";
import { adoptSteps, keepRef, primaryRef, putAsPerson, refsFor, storeRef, toRow, type AdoptStep, type StoreApi, type StorePutItem, type StorePutResult, type StoreResult, type StoreRow } from "./store";

const refuse = (error: string, status = 400): OpError => ({ error, code: "APP_REFUSED", status });
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The ref an import item is written under: its source and its own ref, so two sources' items never collide. */
export const importRef = (source: string, ref: string): string => storeRef(`${source}:${ref}`);

/** import_events into the store: each item checked as 3.6 checks it, then put (or cancelled) under its own ref. Only the
 *  fields an item gives are sent, so a field it leaves out is never cleared. A booking reference (`match`) lets the store
 *  join it to the event another source wrote. The item's own ref is its source's ref and nothing more: it is what a
 *  re-send or a correction finds the event by, and is never sent as a booking reference (a site's id, a message's time or
 *  Flock's own event id is no booking code). An item Flock's delivery sends names its event by `event_id`. */
export async function importToStore(cal: Cal, store: StoreApi, p: Record<string, unknown>, limits: { maxItems: number; maxBytes: number }): Promise<{ results: ImportResult[]; members_added: string[] } | OpError> {
  const source = text(p.source);
  if (!source) return refuse("source is required, e.g. \"email:<personId>\"");
  if (!Array.isArray(p.items)) return refuse("items must be a list of { ref, title, date, ... }");
  if (p.items.length > limits.maxItems) return refuse(`at most ${limits.maxItems} items in one call (${p.items.length} sent): send the rest in another call`);
  if (JSON.stringify(p).length > limits.maxBytes) return refuse("a call carries 32 KB at most: send fewer items, or shorter notes");
  const label = text(p.label);
  const { db } = cal.kit;
  const nowMs = cal.now().getTime();
  const by = `import:${source}`;
  const results: ImportResult[] = [], added: string[] = [];
  const changes: [string, string, "insert" | "update" | "delete"][] = [];
  for (const raw of p.items) {
    const ref = isObject(raw) && typeof raw.ref === "string" ? raw.ref : isObject(raw) && typeof raw.event_id === "string" ? raw.event_id : "?";
    const c = checkItem(raw);
    if ("why" in c) { results.push({ ref, result: "refused", reason: c.why }); continue; }
    const it = c.ok;
    const who = it.who ? db.transaction((tx) => memberNamed(tx as any, it.who!, by, added, changes)) : null;
    try {
      results.push(await importOne(cal, store, source, label, it, who, nowMs));
    } catch (err) {
      results.push({ ref: it.ref, result: "refused", reason: `not kept: ${(err as Error).message}` });
    }
  }
  for (const [table, id, op] of changes) cal.kit.emitChange(table, id, op, by);
  return { results, members_added: added };
}

/** A put that names the store event the item is (`event_id`, from Flock's own delivery): it updates that event, so the
 *  calendar's copy never becomes a second row. Taken only when that event is on the item's day (Flock moved it there before
 *  it sent the line), so an id copied onto the wrong item never rewrites another event. An id the store does not hold for
 *  this calendar, another day's, or an older Flock that takes no eventId, gets the plain put, matched by the store's own
 *  rules as before. */
async function putItem(store: StoreApi, item: StorePutItem, eventId: string | null): Promise<StoreResult<StorePutResult>> {
  if (!eventId) return store.put(item);
  const got = await store.get(eventId);
  if (!got.ok || !onDay(toRow(got.data), item.date)) return store.put(item);
  const r = await putAsPerson(store, item, { eventId });
  return !r.ok && r.code === "not_found" ? store.put(item) : r;
}

/** Whether a store event covers `date`: its own day, or a day of its span. */
const onDay = (row: StoreRow, date: string): boolean => row.date === date || (!!row.end_date && row.date <= date && date <= row.end_date);

async function importOne(cal: Cal, store: StoreApi, source: string, label: string | null, it: Item, who: string | null, nowMs: number): Promise<ImportResult> {
  const { sqlite } = cal.kit;
  const ref = primaryRef(sqlite, importRef(source, it.ref));
  const refs = refsFor(it.match);
  const sourceAt = it.changed_at != null ? new Date(it.changed_at).toISOString() : null;
  if (it.cancelled) {
    const c = await store.cancel({ ref, sourceAt });
    if (!c.ok) return { ref: it.ref, result: "refused", reason: `not kept: ${c.message}` };
    if (c.data.result !== "not_found") {
      if (c.data.result === "cancelled") logChange(sqlite, c.data.id, nowMs, "cancelled");
      return { ref: it.ref, id: c.data.id, result: c.data.result === "unchanged" ? "unchanged" : "cancelled" };
    }
    // Not this source's: a booking another source holds is cancelled by its reference (the store keeps the cancel, so an
    // older mail never brings it back); with nothing to join, the cancel is kept but nothing on the calendar changes.
    const r = await putItem(store, { ref, title: it.title, date: it.date, status: "cancelled", ...(refs.length ? { refs } : {}), ...(sourceAt ? { sourceAt } : {}), ...(label ? { label } : {}) }, it.event_id);
    if (!r.ok) return { ref: it.ref, result: "refused", reason: `not kept: ${r.message}` };
    keepRef(sqlite, ref, r.data.id, "import");
    if (r.data.created) return { ref: it.ref, result: "ignored", reason: "no event on the calendar matches this cancellation" };
    logChange(sqlite, r.data.id, nowMs, "cancelled");
    return { ref: it.ref, id: r.data.id, result: r.data.stale ? "unchanged" : "cancelled" };
  }
  const given = (k: string) => it.given.has(k);
  const item = {
    ref, title: it.title, date: it.date,
    ...(given("kind") ? { kind: it.kind === "deadline" ? "deadline" : "event" } : {}),
    ...(given("end_date") ? { endDate: it.end_date } : {}),
    ...(given("start_time") ? { startTime: it.start_time } : {}),
    ...(given("end_time") || given("start_time") ? { endTime: it.end_time } : {}),
    ...(given("who") ? { people: who ? [who] : [] } : {}),
    ...(given("location") ? { location: it.location } : {}),
    ...(given("notes") ? { notes: it.notes } : {}),
    ...(it.travellers ? { details: { travellers: JSON.parse(it.travellers) as string[] } } : {}),
    ...(refs.length ? { refs } : {}),
    // A source that cancelled its own item and now sends it again, not cancelled (a trip's place approved again), brings it back.
    ...(given("cancelled") ? { status: "booked" as const } : {}),
    ...(sourceAt ? { sourceAt } : {}),
    ...(label ? { label } : {}),
  };
  const r = await putItem(store, item, it.event_id);
  if (!r.ok) return { ref: it.ref, result: "refused", reason: `not kept: ${r.message}` };
  keepRef(sqlite, ref, r.data.id, "import");
  if (r.data.created) logChange(sqlite, r.data.id, nowMs, "added");
  // The source's own to-dos (homework due, a form to sign), kept as the event's steps: a key already there is left as it is.
  if (it.todos.length) await fileSteps(cal, store, r.data.id, it.todos.map((t) => ({ key: t.key, kind: "other", title: t.title, due: t.due && t.due <= it.date ? t.due : it.date, show_from: t.show_from })), { onlyNew: true });
  const result: ImportResult["result"] = r.data.stale ? "unchanged" : r.data.created ? "added" : r.data.merged ? "merged" : "updated";
  return { ref: it.ref, id: r.data.id, result };
}

export type StepIn = { key: string; kind: string; title: string; due: string; due_time?: string | null; show_from?: string | null; why?: string | null; place?: string | null };

/**
 * An event's steps kept on the store event, each with its Home to-do: the app files the to-do as it always has (tasks.publish,
 * `event:<event id>:<key>`), then adoptSteps writes the step and takes that to-do over for the store (contract E), so the
 * family gets one card and closing it closes the step. `onlyNew`: a key the event already has is left alone. A Flock that
 * cannot keep steps (no adoptSteps) gets none: false.
 */
export async function fileSteps(cal: Cal, store: StoreApi, eventId: string, steps: StepIn[], opts: { onlyNew?: boolean } = {}): Promise<boolean> {
  if (!steps.length) return true;
  if (typeof store.adoptSteps !== "function") return false;
  const got = await store.get(eventId);
  if (!got.ok) return false;
  const row: StoreRow = toRow(got.data);
  const have = new Map(row.steps.map((s) => [s.key, s]));
  const today = isoDate(cal.now());
  const platform = cal.platform();
  const out: AdoptStep[] = [];
  for (const s of steps) {
    const had = have.get(s.key);
    if (had && (opts.onlyNew || had.status !== "open")) continue;
    const show = s.show_from ?? defaultShowFrom(s.due, today);
    let todo: AdoptStep["todo"];
    if (platform) {
      const t = { event_id: eventId, key: s.key, title: s.title, due: s.due, due_time: s.due_time ?? null, kind: s.kind === "other" && !s.why ? null : s.kind, why: s.why ?? null, show_from: show, place: s.place ?? null } as any;
      const task = taskOf(t, row, cal.appId ?? "family-calendar");
      try {
        const r = await platform.tasks.publish(task);
        if (r.ok) todo = { source_ref: task.sourceRef as string };
        else console.warn(`[family-calendar] Flock did not take to-do ${task.sourceRef as string}: ${r.reason ?? "unknown"}`);
      } catch (err) { console.warn(`[family-calendar] to-do ${s.key}: ${(err as Error).message}`); }
    }
    out.push({ key: s.key, kind: s.kind, title: s.title, due_date: s.due, ...(s.due_time ? { due_time: s.due_time } : {}), status: "open", ...(todo ? { todo } : {}) });
  }
  return adoptSteps(store, eventId, out);
}
