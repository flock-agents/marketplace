import type { OpHandler, OpError } from "@flock/app-sdk";
import { listEvents, getEvent, upsertFlockEvent, cancelOwnEvent, findOwnEventByRef, findOwnEventsByRef, setEventNote, getEventNote, listInit, isOff, recordPrepVerdict, PREP_VERDICTS, type PrepVerdict } from "./store";
import { ymd } from "./events";
import { syncAccount } from "./sync";
import { completeFirstRead } from "./init-retry";
import { handlePlanReport } from "./plan-report";
import { holdBusy } from "./busy-hold";
import { planSoon } from "./plan-job";
import { eventsToPlan } from "./planning-store";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const err = (code: string, message: string, status = 400): OpError => ({ error: message, code, status });
const isRealDate = (s: string) => { if (!DATE_RE.test(s)) return false; const [y, m, d] = s.split("-").map(Number); return ymd(new Date(y!, m! - 1, d!)) === s; };
const REFRESH_WAIT_MS = 12_000;
const today = () => ymd(new Date());
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const at = (date: string, time: string) => { const [y, m, d] = date.split("-").map(Number); const [hh, mm] = time.split(":").map(Number); return new Date(y!, m! - 1, d!, hh, mm).getTime(); };
const hhmm = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
const strList = (v: unknown): string[] | null => Array.isArray(v) && v.every((x) => typeof x === "string" && x) ? (v as string[]) : null;
/** The fields an agent may set on its own event; null when one is malformed (the message says which). */
function ownFields(p: Record<string, unknown>): { error: string } | { title?: string; date?: string; endDate?: string | null; time?: string | null; endTime?: string | null; location?: string | null; refs?: string[]; people?: string[] } {
  const out: any = {};
  if (p.title !== undefined) { if (typeof p.title !== "string" || !p.title.trim()) return { error: "title must be text" }; out.title = p.title.trim().slice(0, 200); }
  if (p.date !== undefined) { if (typeof p.date !== "string" || !isRealDate(p.date)) return { error: "date must be a real YYYY-MM-DD" }; out.date = p.date; }
  if (p.endDate !== undefined) { if (p.endDate !== null && (typeof p.endDate !== "string" || !isRealDate(p.endDate))) return { error: "endDate must be a real YYYY-MM-DD or null" }; out.endDate = p.endDate; }
  for (const k of ["time", "endTime"] as const) if (p[k] !== undefined) { if (p[k] !== null && (typeof p[k] !== "string" || !TIME_RE.test(p[k] as string))) return { error: `${k} must be HH:MM (24h) or null` }; out[k] = p[k]; }
  if (p.location !== undefined) { if (p.location !== null && typeof p.location !== "string") return { error: "location must be text" }; out.location = p.location; }
  for (const k of ["refs", "people"] as const) if (p[k] !== undefined) { const l = strList(p[k]); if (!l) return { error: `${k} must be a list of text` }; out[k] = l; }
  return out;
}

/** An own event handed to a group lives on the group's calendar now: an add or update here would bring a second copy back. */
const handedOver = (key: string): OpError => err("HANDED_OVER", `This event (${key}) was handed to a group and lives on its calendar now. Forward the update to the group with send_event_to_group; do not add it here.`, 409);
/** The end date when it is a day on or after the start; an error message otherwise. */
const endDateError = (date: string, endDate: string | null | undefined): string | null =>
  endDate && endDate < date ? "endDate must be on or after date" : null;

export const ops: Record<string, OpHandler> = {
  async refresh_calendar(_p, ctx) {
    // Only the user (through their agent) calls this: it always scrapes, within the daily cap, and answers within ONE shared
    // deadline (waitMs) however many accounts there are. Scrapes are never cancelled by the race; they finish in the background
    // (syncAccount's in-flight guard stops a second one for the same account).
    const { platform } = ctx;
    const waitMs = (ctx as { waitMs?: number }).waitMs ?? REFRESH_WAIT_MS;
    const deadline = Date.now() + waitMs;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const within = <T,>(job: Promise<T>, ms: number) => Promise.race([job, new Promise<"late">((res) => { timers.push(setTimeout(() => res("late"), Math.max(0, ms))); })]);
    type Row = { accountId: string; ok: boolean; events: number; skipped?: string; fault: string | null; running?: true };
    try {
      // An account whose first read has not landed is read as a first read: a success marks it done and plans, even after the op answered.
      const jobs = listInit().map((rec) => {
        const first = !(rec.finishedAt && rec.outcome === "done");
        const job = first
          ? Promise.resolve().then(async () => { const r = await syncAccount(rec.accountId, { platform }, "init"); await completeFirstRead(platform, rec.accountId, r, () => new Date()); return r; })
          : Promise.resolve().then(() => syncAccount(rec.accountId, { platform }, "forced"));
        job.catch(() => {}); // a late failure after the op answered is not an unhandled rejection
        return { rec, first, job };
      });
      // The reads may finish after the op answers: the app stays busy until they do.
      const release = holdBusy();
      void Promise.allSettled(jobs.map((j) => j.job)).finally(release);
      const accounts: Row[] = await Promise.all(jobs.map(async ({ rec, first, job }): Promise<Row> => {
        try {
          const r = await within(job, deadline - Date.now());
          if (r === "late" || r.skipped === "busy" || (first && r.busy)) return { accountId: rec.accountId, ok: true, events: 0, fault: null, running: true };
          return { accountId: rec.accountId, ok: r.ok, events: r.events, ...(r.skipped ? { skipped: r.skipped } : {}), fault: r.fault ?? null };
        } catch (e: any) { return { accountId: rec.accountId, ok: false, events: 0, fault: String(e?.message ?? e) }; }
      }));
      const note = accounts.some((a) => a.running) ? "Google Calendar is still reading; the new events land within a minute." : undefined;
      return { ok: true, accounts, ...(note ? { note } : {}) };
    } finally { for (const t of timers) clearTimeout(t); }
  },
  async list_upcoming(p) {
    const days = typeof p.days === "number" && p.days > 0 ? Math.min(p.days, 36500) : 14;
    const from = today(); const to = ymd(new Date(Date.now() + days * 86_400_000));
    const items = [
      ...listEvents({ fromDate: from, toDate: to }).filter((e) => e.status !== "handed_over").map((e) => ({ kind: "event" as const, date: e.localDate, ...(e.endDate ? { endDate: e.endDate } : {}), time: e.allDay || e.startAt == null ? null : new Date(e.startAt).toTimeString().slice(0, 5), title: e.title, eventKey: e.eventKey, source: e.source, status: e.status, refs: e.refs, hasNote: !!getEventNote(e.accountId, e.eventKey) })),
    ].sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? ""));
    return { from, to, items };
  },
  async add_event(p) {
    const f = ownFields(p);
    if ("error" in f) return err("BAD_EVENT", f.error);
    if (!f.title || !f.date) return err("BAD_EVENT", "title and date are required");
    const bad = endDateError(f.date, f.endDate); if (bad) return err("BAD_EVENT", bad);
    const held = findOwnEventByRef(f.refs ?? []);
    if (held && held.status === "handed_over") return handedOver(held.eventKey);
    const r = upsertFlockEvent({ title: f.title, localDate: f.date, endDate: f.endDate, startAt: f.time ? at(f.date, f.time) : null, endAt: f.time && f.endTime ? at(f.endDate ?? f.date, f.endTime) : null, location: f.location, refs: f.refs, people: f.people }, Date.now());
    return { ok: true, ...r };
  },
  async update_event(p) {
    const f = ownFields(p);
    if ("error" in f) return err("BAD_EVENT", f.error);
    const prev = typeof p.eventKey === "string" && p.eventKey ? getEvent("", p.eventKey) : typeof p.ref === "string" && p.ref ? findOwnEventByRef([p.ref]) : null;
    if (!prev || prev.source !== "flock") return err("NOT_FOUND", "No event of yours has this eventKey or ref", 404);
    if (prev.status === "handed_over") return handedOver(prev.eventKey);
    for (const ref of f.refs ?? []) {
      const held = findOwnEventByRef([ref]);
      if (held && held.eventKey !== prev.eventKey) return err("REF_HELD", `The ref ${ref} is already on another event (${held.eventKey}); update that one, or cancel it first`, 409);
    }
    const date = f.date ?? prev.localDate;
    const endDate = f.endDate !== undefined ? f.endDate : prev.endDate;
    const bad = endDateError(date, endDate); if (bad) return err("BAD_EVENT", bad);
    const time = f.time !== undefined ? f.time : prev.startAt != null ? hhmm(prev.startAt) : null;
    const endTime = f.endTime !== undefined ? f.endTime : prev.endAt != null ? hhmm(prev.endAt) : null;
    const r = upsertFlockEvent({ title: f.title ?? prev.title, localDate: date, endDate, startAt: time ? at(date, time) : null, endAt: time && endTime ? at(endDate ?? date, endTime) : null, location: f.location !== undefined ? f.location : prev.location, refs: f.refs, people: f.people, keepStatus: !("status" in p && p.status === null) }, Date.now(), prev.eventKey);
    return { ok: true, ...r };
  },
  async cancel_event(p) {
    if (p.reason !== undefined && p.reason !== null && p.reason !== "handed_over") return err("BAD_REASON", "reason is optional; the only one is \"handed_over\" (the event went to a group with send_event_to_group)");
    const status = p.reason === "handed_over" ? "handed_over" as const : "cancelled" as const;
    let key: string | undefined;
    if (typeof p.eventKey === "string" && p.eventKey) key = p.eventKey;
    else if (typeof p.ref === "string" && p.ref) {
      // By ref, only live rows count: a row already called off or handed over is never the one cancelled (NEW-2).
      const held = findOwnEventsByRef([p.ref]);
      const live = held.filter((e) => !isOff(e.status));
      if (live.length > 1) {
        return { ...err("AMBIGUOUS", "Several of your events hold this ref; cancel the one meant by its eventKey", 409), eventKeys: live.map((e) => e.eventKey) } as OpError;
      }
      // None live but one handed over: that answer still tells the PA to send the cancellation to the group.
      key = live[0]?.eventKey ?? held.find((e) => e.status === "handed_over")?.eventKey;
    }
    if (key && getEvent("", key)?.status === "handed_over") {
      return err("HANDED_OVER", `This event (${key}) now belongs to the group it was handed to; send the cancellation with send_event_to_group (status cancelled).`, 409);
    }
    if (!key || !cancelOwnEvent(key, status)) return err("NOT_FOUND", "No event of yours has this eventKey or ref", 404);
    return { ok: true, eventKey: key, status };
  },
  async plan_events_done(p, ctx) {
    const r = await handlePlanReport(p, ctx.platform, new Date());
    if ("done" in r && r.done && eventsToPlan(new Date()).length > 0) await planSoon(ctx.platform);
    return r;
  },
  async meeting_prep_done(p) {
    if (typeof p.eventKey !== "string" || !p.eventKey) return err("BAD_EVENT", "eventKey is required");
    if (!PREP_VERDICTS.includes(p.verdict as PrepVerdict)) return err("BAD_VERDICT", `verdict must be one of ${PREP_VERDICTS.join(", ")}`);
    const reason = typeof p.reason === "string" ? p.reason.slice(0, 200) : null;
    const verdict = recordPrepVerdict(p.eventKey, p.verdict as PrepVerdict, reason, Date.now());
    if (!verdict) return err("UNKNOWN_EVENT", "no prepped event has this eventKey", 404);
    if (verdict !== p.verdict) return { ok: true, verdict, note: "This event has other people on it, so it is skipped this time only; later occurrences still come to you." };
    return { ok: true, verdict };
  },
  async set_event_note(p) {
    const note = typeof p.note === "string" ? p.note.trim().slice(0, 2000) : "";
    if (!note) return err("MISSING_NOTE", "A note needs text");
    const m = p.match as { date?: string; titleContains?: string } | undefined;
    let hits = typeof p.eventKey === "string" ? listEvents({ fromDate: "0000", toDate: "9999" }).filter((e) => e.eventKey === p.eventKey) : [];
    if (!hits.length && m?.date && isRealDate(m.date)) {
      const words = (m.titleContains ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      // An own event called off or handed to a group is off this calendar: never the one a title and date name.
      hits = listEvents({ fromDate: m.date, toDate: m.date }).filter((e) => !isOff(e.status) && words.every((w) => e.title.toLowerCase().includes(w)));
    }
    if (hits.length === 0) return err("NOT_FOUND", "No event matches that day and title", 404);
    if (hits.length > 1) return { ...err("AMBIGUOUS", "Several events match; ask which one", 409), candidates: hits.map((h) => ({ eventKey: h.eventKey, title: h.title, time: h.rawTimeText })) } as OpError;
    const e = hits[0]!;
    setEventNote(e.accountId, e.eventKey, note, "user");
    return { eventKey: e.eventKey, title: e.title, date: e.localDate, note };
  },
};
