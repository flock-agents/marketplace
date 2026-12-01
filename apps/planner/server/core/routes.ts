// The routes behind the Butler's planning ops: status, set_answered, update, feedback, plan, make_plan and apply_setup. Each is a
// thin door onto the cycle (cycle.ts) or the setup status (setup.ts); the answers keep the shapes the Butler's skill reads.
import type { Hono } from "hono";
import { _settings } from "@flock/app-kit";
import { eq } from "drizzle-orm";
import { PLAN_DAYS_MAX } from "../db/constants";
import { addDays, todayStr, weekdayOf } from "../dates";
import { isObject, refuse, shoppingApps, writeRoutes, type Db } from "../family";
import { setupFocus } from "../setupFocus";
import type { Cycle, MessageResult } from "./cycle";
import { datesFrom } from "./calendar";
import { ASSISTANT, type ChatLine, type HouseholdStore, type Stored } from "./householdStore";
import type { PlanStore } from "./planStore";
import { FIRST_PLAN_DAYS, firstPlanDay, householdFacts, setupStatus, type SetupStatus } from "./setup";
import { sendTo } from "./sendTo";

/** What the Butler says when a read could not be made: nothing is lost, the next update reads it. */
export const NOT_READ_SAY = "Say in a few words that you'll come back to this shortly, then go on with the next question. Nothing is lost.";
/** How the Butler sends a plan's message. */
export const SEND_PLAN = "Send message to the family word for word as one message, only to the people in send_to; it holds the only link they need. Then end your turn.";

export type RouteDeps = {
  db: Db; cycle: Cycle; households: HouseholdStore; plans: PlanStore;
  household: () => Promise<unknown>; now: () => Date;
};

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The chat lines sent ({ id, who, text }), the Butler's own named as the assistant. */
function chatLines(v: unknown, butler: string): ChatLine[] {
  if (!Array.isArray(v)) return [];
  return v.filter(isObject).filter((l) => str(l.text)).map((l) => {
    const who = str(l.who) || "Family";
    return { ...(str(l.id) ? { id: str(l.id) } : {}), who: butler && who.toLowerCase() === butler.toLowerCase() ? ASSISTANT : who, text: str(l.text) };
  });
}
/** updates: [{ topic?, who?, words, source? }] as lines; one from memory or the household facts says so. */
function updateLines(v: unknown): ChatLine[] {
  if (!Array.isArray(v)) return [];
  return v.filter(isObject).filter((u) => str(u.words)).map((u) => {
    const from = str(u.source) === "memory" ? " (remembered, not yet confirmed)" : str(u.source) === "household" ? " (household facts)" : "";
    return { who: str(u.who) || "Family", text: `${str(u.topic) ? `${str(u.topic)}: ` : ""}${str(u.words)}${from}` };
  });
}
/** A transcript "Q: ..." / "A: ..." or "Butler: ..." / "<name>: ..." as chat lines. */
export function transcriptLines(t: string, butler: string): ChatLine[] {
  return t.split(/\n+/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = /^([^:]{1,40}):\s*(.*)$/.exec(l);
    if (!m) return { who: "Family", text: l };
    const who = m[1].trim();
    const assistant = who === "Q" || (!!butler && who.toLowerCase() === butler.toLowerCase()) || who.toLowerCase() === "butler";
    return { who: assistant ? ASSISTANT : who === "A" ? "Family" : who, text: m[2].trim() };
  });
}

export function mountCoreRoutes(hono: Hono<any>, d: RouteDeps) {
  const write = writeRoutes(hono);

  const plannedDates = (): string[] => {
    const today = todayStr(d.now());
    return [...new Set(d.plans.list(addDays(today, -14), addDays(today, 30)).map((m) => m.date))];
  };
  const namedApps = (): string[] => {
    const saved = d.db.select({ key: _settings.key }).from(_settings).where(eq(_settings.key, "grocery_app")).get();
    const apps = shoppingApps(d.db);
    return saved ? [apps.main, ...(apps.fallback ? [apps.fallback] : [])] : [];
  };
  const status = async (stored: Stored = d.households.load()): Promise<SetupStatus> => setupStatus({
    stored, facts: householdFacts(await d.household().catch(() => null)), planned: plannedDates(),
    apps: { named: namedApps(), connected: shoppingApps(d.db).connected }, now: d.now() });

  /** The status, with what it hands out marked (closed by the family's next reply) and setup's end kept. */
  const statusNow = async () => {
    const stored = d.households.load();
    const s = await status(stored);
    const handed = s.handOut.filter((id) => !(stored.setup.handedOut ?? []).includes(id));
    const done = s.stage === "done" && !stored.setup.doneAt;
    if (handed.length || done) d.households.save({ ...stored, setup: { ...stored.setup, handedOut: [...(stored.setup.handedOut ?? []), ...handed],
      ...(done ? { doneAt: d.now().toISOString() } : {}) } }, "app");
    return s;
  };

  /** A message's answer, as the Butler's skill reads it. */
  const answer = async (r: MessageResult, setupDone: boolean, household: unknown) => {
    const s = await status();
    const gaps = s.step.do === "ask" ? s.gaps.map((g) => ({ id: g.id, ask: g.ask })) : [];
    if (!r.ok) return { ok: true, not_read_yet: true, say: NOT_READ_SAY, saved: [], gaps, confirm: [], changed: [] };
    return { ok: true, saved: r.saved, gaps, confirm: setupDone && r.question ? [r.question] : [], changed: r.changed,
      ...(r.meals.length ? { meals: r.meals } : {}),
      ...(r.message ? { message: r.message, send_to: sendTo(household, d.households.load().household), instructions: SEND_PLAN } : {}) };
  };

  hono.post("/api/setup/status", async (c) => c.json(setupFocus(await statusNow())));

  write("/api/setup/answered", async (b) => {
    if (!Array.isArray(b.ids) || !b.ids.length || !b.ids.every((x) => typeof x === "string" && x.trim())) refuse("ids must be a list of the question ids from status");
    const ids = (b.ids as string[]).map((x) => x.trim());
    const stored = d.households.load();
    const without = (xs: string[]) => xs.filter((x) => !ids.includes(x));
    const setup = b.remove === true
      ? { ...stored.setup, answered: without(stored.setup.answered), skipped: without(stored.setup.skipped) }
      : b.skipped === true ? { ...stored.setup, skipped: [...new Set([...stored.setup.skipped, ...ids])] }
      : { ...stored.setup, answered: [...new Set([...stored.setup.answered, ...ids])] };
    d.households.save({ ...stored, setup }, "agent");
    return { body: { ok: true, answered: setup.answered, skipped: setup.skipped, status: setupFocus(await statusNow()) } };
  });

  const runMessage = async (lines: ChatLine[], by: string) => {
    const household = await d.household().catch(() => null);
    const setupDone = !!d.households.load().setup.doneAt;
    return answer(await d.cycle.message(lines, { by }), setupDone, household);
  };

  write("/api/setup/update", async (b, by) => {
    const butler = str(b.butler);
    return { body: await runMessage([...chatLines(b.chat, butler), ...updateLines(b.updates)], by) };
  });

  write("/api/setup/feedback", async (b, by) => {
    const words = str(b.words) || refuse("words is required: what they said about the plan");
    const lines = chatLines(b.chat, "");
    const said = lines.some((l) => l.text === words) ? [] : [{ who: str(b.who) || "Family", text: words }];
    return { body: await runMessage([...lines, ...said], by) };
  });

  write("/api/family/setup", async (b, by) => {
    const t = str(b.transcript) || refuse("transcript is required: the setup's questions and replies, word for word");
    const lines = transcriptLines(t, str(b.butler));
    if (!lines.some((l) => l.who !== ASSISTANT)) refuse("the transcript has none of the family's replies");
    const r = await d.cycle.message(lines, { by });
    return { body: r.ok ? { ok: true, said: r.saved, changed: r.changed } : { ok: false, reason: "not_read_yet", say: NOT_READ_SAY } };
  });

  const range = async (from: string, days: number) => {
    const household = await d.household().catch(() => null);
    const r = await d.cycle.planRange(from, days);
    if (!r.ok) return { ok: false, reason: r.code, say: r.say };
    return { ok: true, from: r.from, to: r.to, message: r.message, send_to: sendTo(household, d.households.load().household), instructions: SEND_PLAN };
  };
  const dateOf = (v: unknown, what: string): string => {
    const s = str(v);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s ? s : refuse(`${what} must be a date as YYYY-MM-DD`);
  };
  const daysOf = (v: unknown, fallback: number): number => {
    if (v === undefined || v === null) return fallback;
    return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= PLAN_DAYS_MAX ? v : refuse(`days must be a whole number from 1 to ${PLAN_DAYS_MAX}`);
  };

  // plan: the setup's plan, FIRST_PLAN_DAYS from tomorrow unless given; days already planned are answered as they are.
  write("/api/setup/plan", async (b) => {
    const from = b.from === undefined ? firstPlanDay(d.now()) : dateOf(b.from, "from");
    const days = daysOf(b.days, FIRST_PLAN_DAYS);
    const planned = new Set(plannedDates());
    const open = datesFrom(from, days).filter((x) => !planned.has(x));
    if (!open.length) return { body: { ok: true, already_planned: true, from, to: addDays(from, days - 1), message: "" } };
    return { body: await range(open[0], days - datesFrom(from, days).indexOf(open[0])) };
  });

  // make_plan { from, days }.
  write("/api/plan", async (b) => ({ body: await range(dateOf(b.from, "from"), daysOf(b.days, 7)) }));

  // make_plan { week_start }: the whole week from its Monday.
  hono.post("/api/weeks/:week_start/make-plan", async (c) => {
    const w = c.req.param("week_start");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(w) || addDays(w, 0) !== w || weekdayOf(w) !== "Mon") return c.json({ ok: false, reason: "week_start must be a Monday as YYYY-MM-DD" }, 400);
    return c.json(await range(w, 7));
  });
}
