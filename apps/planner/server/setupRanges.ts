// The setup's plans, one range of days at a time (the first days, then the rest of the week), and whether the family has seen
// and confirmed each (manual test 30 Nov: the first plan never reached them, and the next days were planned on their next
// answers). Kept on the setup's own state (house.update_state.setup_flow.ranges), no table of its own.
//
//   A range is `shown` once the family's next message reacts to it, or the Butler's own line in the chat carries it (the agent
//   reports it sent). It is `confirmed` once the family reacts to it: feedback on its days or a general OK (the update read
//   judges it, never a word list); an unrelated answer confirms nothing. The next range is planned only once the one before it
//   is confirmed: until then a plan request answers the pending plan again with a short ask to confirm (planRange).
//   A range whose days are all over no longer holds anything back.
import { getHouse, isObject, type Db } from "./family";
import { weekdayLong } from "./dates";
import { dishKey } from "./dishText";
import { setupPlanMessage, type PlanMeal, type PlanText } from "./messages";
import { patchUpdateState, updateState, type UpdateState } from "./updateState";
import { listSlotDays, type SlotDay } from "./slotStore";
import { plainWords } from "./setup";
import { ruleImpact } from "./ruleImpact";
import { SEND_TO_LINE } from "./recipients";

export type SetupRange = { from: string; to: string; text: PlanText; send_to: string[]; made_at: string;
  /** When the family saw it: their reply reacted to it, or the Butler's line carried it. */ shown_at?: string;
  /** When the family confirmed it (feedback on its days or an OK), with their words. */ confirmed_at?: string; confirmed_by?: string };

type Flow = { ranges?: SetupRange[] } & Record<string, unknown>;
const flowIn = (s: UpdateState): Flow => { const f = (s as UpdateState & { setup_flow?: unknown }).setup_flow; return isObject(f) ? f as Flow : {}; };
const rangesIn = (s: UpdateState): SetupRange[] => (Array.isArray(flowIn(s).ranges) ? flowIn(s).ranges!.filter((r) => isObject(r) && typeof r.from === "string" && typeof r.to === "string") : []);

/** Every setup range kept, oldest first. */
export const setupRanges = (db: Db): SetupRange[] => rangesIn(updateState(getHouse(db)));

function patchRanges(db: Db, patch: (now: SetupRange[]) => SetupRange[]): void {
  patchUpdateState(db, getHouse(db).id, (now) => ({ ...now, setup_flow: { ...flowIn(now), ranges: patch(rangesIn(now)) } }) as UpdateState, "app");
}

/** A setup plan made: kept with its text, to be confirmed. A range planned again (the same first day) takes the new text. */
export function recordRange(db: Db, r: Pick<SetupRange, "from" | "to" | "text" | "send_to">, at: string = new Date().toISOString()): void {
  patchRanges(db, (now) => [...now.filter((x) => x.from !== r.from), { ...r, made_at: at }].sort((a, b) => a.from.localeCompare(b.from)));
}

/** The range that holds the next one back: the first one not confirmed whose days are not all over. */
export function pendingRange(db: Db, today: string): SetupRange | null {
  return setupRanges(db).find((r) => !r.confirmed_at && r.to >= today) ?? null;
}

/** Are the setup's ranges all confirmed (null: no range kept, so this says nothing). */
export function rangesConfirmed(db: Db, today: string): boolean | null {
  const all = setupRanges(db);
  return all.length ? !pendingRange(db, today) : null;
}

/** The pending range seen by the family now. */
export function markShown(db: Db, why: string, at: string = new Date().toISOString()): void {
  patchRanges(db, (now) => now.map((r) => (r.confirmed_at || r.shown_at ? r : (ruleImpact({ stage: "setup", rule: "setupRanges.shown", quote: why, before: `${r.from}..${r.to}`, after: at, effect: "changed" }), { ...r, shown_at: at }))));
}

/** The pending ranges confirmed by the family's words (and seen, since they reacted). */
export function markConfirmed(db: Db, words: string, at: string = new Date().toISOString()): void {
  patchRanges(db, (now) => now.map((r) => {
    if (r.confirmed_at) return r;
    ruleImpact({ stage: "setup", rule: "setupRanges.confirmed", quote: words, before: `${r.from}..${r.to}`, after: at, effect: "changed" });
    return { ...r, shown_at: r.shown_at ?? at, confirmed_at: at, confirmed_by: words };
  }));
}

/** Does a Butler line carry a pending plan (its own first line, as the plan said it): the agent reports it sent. */
export function carriesPlan(r: SetupRange, line: string): boolean {
  const title = plainWords(r.text.title ?? "");
  return !!title && ` ${plainWords(line)} `.includes(` ${title} `);
}

/** Do a feedback's dated items fall on a range's days. */
export const onRangeDays = (r: Pick<SetupRange, "from" | "to">, dates: string[]): boolean => dates.some((d) => d >= r.from && d <= r.to);

/** The range's days as the ask names them: "Tuesday to Thursday", "Saturday". */
export const rangeWords = (r: Pick<SetupRange, "from" | "to">): string => (r.from === r.to ? weekdayLong(r.from) : `${weekdayLong(r.from)} to ${weekdayLong(r.to)}`);
/** The short ask that comes with a pending plan. */
export const confirmAsk = (r: Pick<SetupRange, "from" | "to">, shown: boolean): string => shown
  ? `Before I plan the next days: does the plan for ${rangeWords(r)} work for you? Say ok, or tell me what to swap.`
  : `Does this work for ${rangeWords(r)}? Say ok, or tell me what to swap, and I'll plan the next days.`;

/** A plan's text with its meals as they are saved now: a meal planned again since (feedback, a re-plan) is said as it is now. */
export function refreshedText(text: PlanText, saved: SlotDay[]): PlanText {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const meal = (m: PlanMeal, date: string | undefined): PlanMeal => {
    const d = date ? saved.find((x) => x.date === date && same(x.slot, m.slot)) : undefined;
    if (!d) return m;
    const now = d.dishes.map((x) => dishKey(x.dish)), was = m.dishes.map((x) => dishKey(x.name));
    if ((d.skip ?? null) === (m.skip ?? null) && now.length === was.length && now.every((k, i) => k === was[i])) return m;
    const forAll = (f: string[]) => d.people.length > 0 && d.people.every((p) => f.some((x) => same(x, p)));
    return { ...m, skip: d.skip ?? null, dishes: d.dishes.map((x) => ({ name: x.dish, note: x.note ?? null, not_for: x.not_for, for_people: forAll(x.for_people) ? [] : x.for_people })) };
  };
  return { ...text, days: text.days.map((day) => ({ ...day, meals: day.meals.map((m) => meal(m, day.date)) })) };
}

/** What a plan request answers while a range is not confirmed: that plan again (with the ask), or, once seen, the ask alone. */
export type PendingAnswer = { ok: true; pending: true; from: string; to: string; message: string; send_to: string[]; instructions: string;
  deliver?: { text: string; key: string }[] };
export function pendingAnswer(db: Db, r: SetupRange): PendingAnswer {
  const ask = confirmAsk(r, !!r.shown_at);
  const plan = setupPlanMessage(refreshedText(r.text, listSlotDays(db, { from: r.from, to: r.to })));
  ruleImpact({ stage: "plan", rule: "setupRanges.pending", quote: `${r.from}..${r.to}`, before: "next days asked for", after: r.shown_at ? "asked to confirm" : "sent again with the ask", effect: "changed" });
  const instructions = `This plan is not confirmed yet: send message as it is, then wait for their reply and pass it to update. Plan no further days until they answer. ${SEND_TO_LINE}`;
  return r.shown_at
    ? { ok: true, pending: true, from: r.from, to: r.to, message: ask, send_to: r.send_to, instructions }
    : { ok: true, pending: true, from: r.from, to: r.to, message: `${plan}\n\n${ask}`, send_to: r.send_to, instructions, deliver: [{ text: plan, key: `week-plan:${r.from}` }] };
}
