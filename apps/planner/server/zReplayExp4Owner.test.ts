// Live run x-owner-family /tmp/sfe2e-x-jRiS0N (30 Nov, 18:31-18:36 UTC), replayed from its read log
// (zReplayExp4Owner.reads.fixture.json, reads 0-5) with a fake model, up to the family's first word on the plan (18:36:52):
// uttapam or dosa for Wednesday breakfast, and "swap one of the dals, we don't usually have three dals in a row". The plan
// feedback read (judge/planEdit.ts) is answered as a good model would: Wednesday breakfast uttapam, Wednesday dinner (the middle
// dal) roti and a sabzi, as their lunch is, no question. The plan is put as the run showed it (Tue-Thu) before the message.
// The dinner was set up as dal alone, so roti is off its usual list: the candidates hold the family's dishes of every meal
// (exp.5), and being off a meal's usual list is the model's judgement, never a refusal.
import { describe, expect, it } from "bun:test";
import { withJudges } from "./judge.fixture";
import { loopsOf } from "./makePlan";
import { linesOf, type LoggedRead } from "./replay.fixture";
import { clearSaveRefusals, saveRefusals } from "./route/savePoint";
import type { SlotDay } from "./slotStore";
import { mealKey, runReplay, type Replay } from "./zReplayR16.fixture";
import { asJudged, asShown, type ShownMeal } from "./zReplayR17.fixture";
import READS from "./zReplayExp4Owner.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Kritika", relation: "wife", group: "adult" },
  { name: "Evani", relation: "daughter", group: "child", age: 5 }], "household.speaker": "Yogesh" };
const SAID = "looks good mostly. just one thing - can we do uttapam or dosa for breakfast on wednesday instead? we usually have that once or twice a week and dosa is already there tuesday. oh and maybe swap one of the dals, we don't usually have three dals in a row like that. other than that it's fine";
const BREAKFAST = "can we do uttapam or dosa for breakfast on wednesday instead? we usually have that once or twice a week and dosa is already there tuesday.";
const DALS = "oh and maybe swap one of the dals, we don't usually have three dals in a row like that.";
/** The plan as the run's message showed it (read 6's first line). */
const SHOWN: ShownMeal[] = [
  { date: "2026-12-01", slot: "Breakfast", dishes: ["Scrambled eggs", "Bread butter toast"] }, { date: "2026-12-01", slot: "Lunch", dishes: ["Roti", "Aloo gobi"] },
  { date: "2026-12-01", slot: "Dinner", dishes: ["Moong dal"] },
  { date: "2026-12-02", slot: "Breakfast", dishes: ["Dosa"] }, { date: "2026-12-02", slot: "Lunch", dishes: ["Roti", "Bhindi sabzi"] },
  { date: "2026-12-02", slot: "Dinner", dishes: ["Masoor dal"] },
  { date: "2026-12-03", slot: "Breakfast", dishes: ["Scrambled eggs"] }, { date: "2026-12-03", slot: "Lunch", dishes: ["Roti", "Jeera aloo"] },
  { date: "2026-12-03", slot: "Dinner", dishes: ["Toor dal"] }];
const EDITED = [mealKey("2026-12-02", "Breakfast"), mealKey("2026-12-02", "Dinner")];
/** The run's clock: IST (UTC 18:31 on 30 Nov is 00:01 on Tuesday 1 Dec). */
const at = (m: number) => () => new Date(2026, 11, 1, 0, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Yogesh", id);
/** The run's own frequency judgements (rule-impact.jsonl). */
const JUDGED_DISHES = [{ quote: "Dosa", times_per_week: 1.5, meals: ["Breakfast"] }];
const JUDGED_HABITS = [{ quote: "evani|banana+cereal", times_per_week: 1, meals: ["Breakfast"] }];

type Cand = { dish: string; kind: string };
/** A good model's answer, from the read's own candidates: Wednesday breakfast uttapam; Wednesday dinner roti and a sabzi not on
 *  the plan yet in place of its dal, as their lunch is; nothing to remember, no question. */
const answer = (u: { candidates: Record<string, Cand[]>; meals: { dishes: string[] }[] }) => {
  const planned = new Set(u.meals.flatMap((m) => m.dishes));
  const sabzi = u.candidates.Dinner.find((c) => c.kind === "Sabzi" && !planned.has(c.dish))!.dish;
  return { edits: [
    { meal: "2026-12-02|Breakfast", dishes: ["Uttapam"], why: "Uttapam for a change", words: BREAKFAST },
    { meal: "2026-12-02|Dinner", dishes: ["Roti", sabzi], why: "A sabzi in the middle, so it isn't dal three nights running", words: DALS }],
    remember: [], no_change: [] };
};

type Run = { replay: Replay; refused: string[]; confirm: string[]; runs: ReturnType<typeof loopsOf> };
const run = async (): Promise<Run> => {
  const out = { refused: [] as string[], confirm: [] as string[], runs: [] as ReturnType<typeof loopsOf> };
  const replay = await runReplay({ reads, feedback: { [SAID]: answer }, household: HOUSEHOLD, start: at(1),
    wrap: (m) => withJudges(asJudged(JUDGED_DISHES, JUDGED_HABITS)(m)) }, async ({ step, k }) => {
    for (let i = 0; i <= 5; i++) await step(`setup ${i}`, "update", at(1 + i), say(reads[i], `s${i}`));
    await step("first plan (Tue-Thu)", "plan", at(7), {});
    asShown(k.kit.db, k.kit.emitChange, SHOWN);
    clearSaveRefusals();
    const runsBefore = loopsOf(k.kit.db).length;
    const r = await step("feedback", "feedback", at(8), { words: SAID, who: "Yogesh" });
    out.confirm = r?.confirm ?? [];
    out.runs = loopsOf(k.kit.db).slice(runsBefore);
    out.refused = saveRefusals().map((e) => e.message);
  });
  return { replay, ...out };
};
let once: Promise<Run> | null = null;
const replay = () => (once ??= run());
const feedback = async () => (await replay()).replay.steps.find((s) => s.kind === "feedback")!;
const family = (d: SlotDay | undefined) => (d?.dishes ?? []).filter((x) => !x.for_people.length).map((x) => x.dish);
const mealOf = (days: SlotDay[], date: string, slot: string) => days.find((d) => d.date === date && d.slot === slot);
const plates = (days: SlotDay[]) => days.filter((d) => !EDITED.includes(mealKey(d.date!, d.slot))).map((d) => `${d.date} ${d.slot}: ${d.dishes.map((x) => `${x.dish}${x.for_people.length ? ` (${x.for_people})` : ""}`).join(", ")}`);
const isDal = (n: string) => /\bdal\b/i.test(n);

describe("x-owner jRiS0N replayed (plan feedback edits the plan)", () => {
  it("the replay ran every step and used every logged read", async () => {
    const { replay: r } = await replay();
    expect(r.errors).toEqual([]);
    expect(r.reads.map((_, i) => i).filter((i) => !r.f.used.has(i))).toEqual([]);
  });

  it("Wednesday breakfast is uttapam; Wednesday dinner roti and a sabzi, so no three dal dinners in a row", async () => {
    const s = await feedback();
    expect(s.changed.sort()).toEqual(EDITED);
    expect(family(mealOf(s.after, "2026-12-02", "Breakfast"))).toEqual(["Uttapam"]);
    const dinner = family(mealOf(s.after, "2026-12-02", "Dinner"));
    expect(dinner.filter(isDal)).toEqual([]);
    expect(dinner).toContain("Roti");
    expect(dinner.length).toBe(2);
  });

  it("every other meal stays as the run showed it", async () => {
    const s = await feedback();
    expect(plates(s.after)).toEqual(plates(s.before));
  });

  it("the reply names both changed meals as saved, never the model's why, and asks nothing", async () => {
    const { confirm } = await replay();
    const s = await feedback();
    expect(s.message).toMatch(/^Wednesday Breakfast: Uttapam$/m);
    expect(s.message).toMatch(/^Wednesday Dinner: /m);
    expect(s.message).not.toMatch(/for a change|three nights running/);
    expect(s.message.split("\n").filter((l) => /\?\s*$/.test(l))).toEqual([]);
    expect(confirm).toEqual([]);
  });

  it("the week is scored again with the edits, nothing refused, the loop's invariants hold", async () => {
    const { runs, refused } = await replay();
    const s = await feedback();
    expect(runs.flatMap((x) => x.meals.map((m) => mealKey(m.date, m.slot)))).toEqual(expect.arrayContaining(EDITED));
    expect(refused).toEqual([]);
    expect(s.problems).toEqual([]);
  });

  it("roti, off the dinner's usual list, is among its candidates and taken: asked once, never refused", async () => {
    const s = await feedback();
    expect(s.message).not.toMatch(/couldn't change/);
    expect((await replay()).replay.f.calls.filter((c) => c.purpose.includes("plan feedback"))).toHaveLength(1);
  });
});
