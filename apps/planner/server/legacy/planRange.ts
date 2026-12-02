// make_plan from a date (`{ from, days, keep_edited? }`): some days planned, not a whole week. The plan is made week by week
// with the plan's own steps (makePlan `range`), each week only on the range's days (across a week's end when the range runs
// past Sunday), and said as one message. The setup's first plans are such calls: 3 days from today, then the next 4; while
// setting up (settingUp) each is said short enough for one WhatsApp message, and the how-to waits for setup's end; each is kept
// (setupRanges.ts) and the next days are planned only once the family confirmed the one before.
import type { Hono } from "hono";
import { slot_days } from "./db/schema";
import { PLAN_DAYS_MAX, SETUP_PLAN_DAYS } from "./db/constants";
import { addDays, mondayOf, todayStr } from "./dates";
import { refuse, writeRoutes, type Db, type Emit } from "./family";
import { dateOf } from "./meals";
import { joinPlanTexts, rangeTitle, weekSendText, type PlanText, replyMessage } from "./messages";
import type { ModelCall } from "./model";
import { makePlan, OP_BUDGET_MS, type MakePlanDeps } from "./makePlan";
import { platformPeers } from "./planDays";
import { SEND_TO_LINE } from "./recipients";
import type { MealGap } from "./score/flags";
import { pendingAnswer, pendingRange, recordRange, type PendingAnswer } from "./setupRanges";

export type RangeResult =
  | { ok: true; from: string; to: string; message: string; send_to: string[]; intro?: string; instructions: string; unmet?: string[]; asked?: string[]; no_ingredients?: string[]; gaps?: MealGap[] }
  | PendingAnswer
  | { ok: false; reason: string; say: string; ask?: string; planned_through?: string };

export type RangeDeps = Omit<MakePlanDeps, "weekStart" | "range"> & { from: string; days: number };

/** The weeks a range of dates falls in, each with its own part of the range. */
export function weekChunks(from: string, to: string): { weekStart: string; from: string; to: string }[] {
  const out: { weekStart: string; from: string; to: string }[] = [];
  for (let monday = mondayOf(from); monday <= to; monday = addDays(monday, 7)) {
    const end = addDays(monday, 6);
    out.push({ weekStart: monday, from: from > monday ? from : monday, to: to < end ? to : end });
  }
  return out;
}

const uniq = <T>(xs: T[]) => [...new Set(xs)];

/** Still setting up: no day planned yet, or the first planned day less than SETUP_PLAN_DAYS before today. */
export function settingUp(db: Db, today: string): boolean {
  const first = db.select({ date: slot_days.date }).from(slot_days).all().map((r) => r.date).filter((d): d is string => !!d).sort()[0];
  return !first || first > addDays(today, -SETUP_PLAN_DAYS);
}

/** Plan `days` days from `from` (today at the earliest), week by week, said as one message. A week that cannot be planned
 *  stops the run: what the weeks before it saved stays (`planned_through`). */
export async function planRange(deps: RangeDeps): Promise<RangeResult> {
  const to = addDays(deps.from, deps.days - 1);
  if (to < deps.today) refuse(`${deps.from} to ${to} is over: plan from today (${deps.today}) or later`);
  const from = deps.from < deps.today ? deps.today : deps.from;
  // The setup's plans are said short, one WhatsApp message each, and hold the how-to for setup's end (rerun b, 27 Nov).
  const setup = settingUp(deps.db, deps.today);
  // While setting up, the next days wait for the family to confirm the plan before them (manual test 30 Nov): a request that
  // goes past it answers that plan again. Its own days may be planned again (a re-plan of them is no step forward).
  const pending = setup ? pendingRange(deps.db, deps.today) : null;
  if (pending && to > pending.to) return pendingAnswer(deps.db, pending);
  const weeks = weekChunks(from, to);
  const budgetMs = Math.floor((deps.budgetMs ?? OP_BUDGET_MS) / weeks.length);
  const texts: PlanText[] = [], unmet: string[] = [], asked: string[] = [], none: string[] = [], gaps: MealGap[] = [];
  let intro: string | undefined, through: string | undefined, sendTo: string[] = [];
  for (const week of weeks) {
    const r = await makePlan({ ...deps, weekStart: week.weekStart, range: { from: week.from, to: week.to }, budgetMs, holdIntro: setup });
    if (!r.ok) return { ...r, ...(through ? { planned_through: through } : {}) };
    through = week.to;
    if (r.text) texts.push(r.text);
    intro ??= r.intro;
    sendTo = r.send_to;
    unmet.push(...(r.unmet ?? [])); asked.push(...(r.asked ?? [])); none.push(...(r.no_ingredients ?? [])); gaps.push(...(r.gaps ?? []));
  }
  const text = joinPlanTexts(texts, rangeTitle(from, to));
  if (setup) recordRange(deps.db, { from, to, text, send_to: sendTo });
  return { ok: true, from, to, message: setup ? replyMessage({ kind: "setup", text: text }) : replyMessage({ kind: "week", text: text }), send_to: sendTo, ...(intro ? { intro } : {}),
    instructions: `${weekSendText(!!intro)} ${SEND_TO_LINE}`,
    ...(unmet.length ? { unmet: uniq(unmet) } : {}), ...(asked.length ? { asked: uniq(asked) } : {}), ...(none.length ? { no_ingredients: none } : {}), ...(gaps.length ? { gaps } : {}) };
}

/** POST /api/plan { from, days, keep_edited?, household?, suggest_new? }: make_plan from a date (agentOps routes it here). */
export function mountPlanRangeRoute(hono: Hono<any>, db: Db, emit: Emit, opts: { basePath: string; model: ModelCall; now?: () => Date; platform?: () => unknown;
  sqlite?: MakePlanDeps["sqlite"] }) {
  writeRoutes(hono)("/api/plan", async (b) => {
    const from = dateOf(b.from, "from");
    const days = typeof b.days === "number" && Number.isInteger(b.days) && b.days >= 1 && b.days <= PLAN_DAYS_MAX ? b.days
      : refuse(`days must be a whole number from 1 to ${PLAN_DAYS_MAX}: how many days to plan from \`from\``);
    if (b.keep_edited !== undefined && typeof b.keep_edited !== "boolean") refuse("keep_edited must be true or false");
    const today = todayStr((opts.now ?? (() => new Date()))());
    return { body: await planRange({ db, emit, model: opts.model, from, days, today, basePath: opts.basePath, budgetMs: OP_BUDGET_MS, household: b.household,
      peers: opts.platform ? platformPeers(opts.platform()) : undefined, sqlite: opts.sqlite, keepEdited: b.keep_edited !== false, suggest_new: b.suggest_new === true }) };
  });
}
