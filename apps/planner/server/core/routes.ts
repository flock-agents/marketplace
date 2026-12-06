// The routes behind the Butler's three meal ops: status, tell and plan. Each is a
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
/** Lines the app could not read yet: not taken, so whoever sent them (Flock's setup chat) sends them again. */
export const NOT_READ_STATUS = 503 as const;
export const NOT_READ_SAY = "Say in a few words that you'll come back to this shortly, then go on with the next question. Nothing is lost.";
/** How the Butler sends a plan's message. */
export const SEND_PLAN = "Send message to the family word for word as one message, only to the people in send_to; it holds the only link they need. Then end your turn.";

export type RouteDeps = {
  db: Db; cycle: Cycle; households: HouseholdStore; plans: PlanStore;
  household: () => Promise<unknown>; now: () => Date;
};

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** tell's lines: Flock's `chat` first, then the Butler's `lines`, each line once (by id or words), the Butler's own as ASSISTANT. */
export function tellLines(b: Record<string, unknown>): ChatLine[] {
  const butler = str(b.butler);
  const linesIn = (v: unknown): ChatLine[] => Array.isArray(v) ? v.filter(isObject).filter((l) => str(l.text)).map((l): ChatLine => ({
    ...(str(l.id) ? { id: str(l.id) } : {}), who: str(l.who) || "Family", text: str(l.text) })) : [];
  const lines: ChatLine[] = [];
  for (const l of [...linesIn(b.chat), ...linesIn(b.lines)]) {
    if (!lines.some((x) => (!!l.id && x.id === l.id) || x.text === l.text)) lines.push(l);
  }
  const isButler = (who: string) => who === "Butler" || (!!butler && who.toLowerCase() === butler.toLowerCase());
  return lines.map((l) => (isButler(l.who) ? { ...l, who: ASSISTANT } : l));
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
  const status = async (stored: Stored = d.households.load(), person?: string): Promise<SetupStatus> => setupStatus({
    person, stored, facts: householdFacts(await d.household().catch(() => null)), planned: plannedDates(),
    apps: { named: namedApps(), connected: shoppingApps(d.db).connected }, now: d.now() });

  /** The status, with what it hands out marked (closed by the family's next reply) and setup's end kept. */
  const statusNow = async (person?: string) => {
    const stored = d.households.load();
    const s = await status(stored, person);
    const handed = s.handOut.filter((id) => !(stored.setup.handedOut ?? []).includes(id));
    const done = s.stage === "done" && !stored.setup.doneAt;
    const at = d.now().toISOString();
    if (handed.length || done) d.households.save({ ...stored, setup: { ...stored.setup, handedOut: [...(stored.setup.handedOut ?? []), ...handed],
      handedAt: { ...stored.setup.handedAt, ...Object.fromEntries(handed.map((id) => [id, at])) },
      ...(done ? { doneAt: at } : {}) } }, "app");
    return s;
  };

  /** tell's answer, as the Butler reads it: what was read, the plan's message when meals changed, the question to ask first,
   *  and the setup's fresh focus. Lines not read answer 503, so Flock keeps its setup chat lines and sends them again. */
  const answer = async (r: MessageResult, setupDone: boolean, household: unknown) => {
    const focus = setupFocus(await statusNow());
    if (!r.ok) return { status: NOT_READ_STATUS, body: { not_read_yet: true, reason: NOT_READ_SAY, applied: [], ...focus } };
    return { body: { ok: true, applied: r.applied, saved: r.saved, confirm: setupDone && r.question ? [r.question] : [], changed: r.changed,
      ...(r.message ? { message: r.message, send_to: sendTo(household, d.households.load().household), instructions: SEND_PLAN } : {}), ...focus } };
  };

  // status: where the setup is and what to ask next.
  hono.post("/api/setup/status", async (c) => {
    const b = await c.req.json().catch(() => null) as { person?: unknown } | null;
    return c.json(setupFocus(await statusNow(typeof b?.person === "string" ? b.person : undefined)));
  });

  // tell { lines?: [{ id?, text, who? }], chat?: [{ id, who, text }] }: everything the family says about food or the plan,
  // several lines read together. `chat` is Flock's own: the setup chat's lines since the last passed on, with Flock's ids
  // (its Butler's lines as "Butler"); the Butler's `lines` follow, a line already there by id or words kept once.
  write("/api/tell", async (b, by) => {
    const named = tellLines(b);
    if (!named.length) refuse("lines is required: [{ id?, text, who? }], what the family said, word for word");
    const household = await d.household().catch(() => null);
    const setupDone = !!d.households.load().setup.doneAt;
    return answer(await d.cycle.message(named, { by }), setupDone, household);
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

  // plan { from?, days? } or { week_start? }: a whole week from its Monday, or some days; with neither, the setup's plan
  // (FIRST_PLAN_DAYS from tomorrow), whose days already planned are answered as they are.
  write("/api/plan", async (b) => {
    if (b.week_start !== undefined) {
      const w = dateOf(b.week_start, "week_start");
      if (weekdayOf(w) !== "Mon") refuse("week_start must be a Monday as YYYY-MM-DD");
      return { body: await range(w, 7) };
    }
    const from = b.from === undefined ? firstPlanDay(d.now()) : dateOf(b.from, "from");
    const days = daysOf(b.days, b.from === undefined ? FIRST_PLAN_DAYS : 7);
    const planned = new Set(plannedDates());
    const open = datesFrom(from, days).filter((x) => !planned.has(x));
    if (!open.length) return { body: { ok: true, already_planned: true, from, to: addDays(from, days - 1), message: "" } };
    return { body: await range(open[0], days - datesFrom(from, days).indexOf(open[0])) };
  });
}
