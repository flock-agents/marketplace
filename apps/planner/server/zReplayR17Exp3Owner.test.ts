// Live run x-owner-family /tmp/sfe2e-x-R6Xawx on 4.6.2-exp.3 (30 Nov, 16:40-16:51 UTC), replayed from its read log
// (zReplayR17Exp3Owner.reads.fixture.json) with a fake model, up to the second feedback. The feedback items are as the run's
// plan_feedback rows and planner.log show them: "wednesday dinner rice with bhindi is ok but we usually do dal and roti more" read
// as a swap of the whole plate ("Steamed rice, Bhindi sabzi") said as the meal's way. Today's failure: "I can't find steamed rice
// with bhindi sabzi on Wednesday dinner. Which meal did you mean?" right after the plan showed exactly that. Wednesday's meals
// are put as the run's plan showed them first (the fake chooser plans other dishes).
import { describe, expect, it } from "bun:test";
import { withJudges } from "./judge.fixture";
import { linesOf, type LoggedRead } from "./replay.fixture";
import { runReplay, type Replay, type ReplayStep } from "./zReplayR16.fixture";
import { asJudged, asShown } from "./zReplayR17.fixture";
import READS from "./zReplayR17Exp3Owner.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Kritika", relation: "wife", group: "adult" },
  { name: "Evani", relation: "daughter", group: "child", age: 5 }], "household.speaker": "Yogesh" };
const TURN1 = "looks good, aloo is fine for lunch. but wednesday lunch has rajma and aloo both - that's too much na, just one sabzi is enough. and wednesday dinner rice with bhindi is ok but we usually do dal and roti more. otherwise fine. oh and one thing - my parents are coming next friday for 10 days, so no egg dishes while they're here ok? they don't know we eat eggs";
const TURN2 = "arrey i said wednesday dinner should be dal and roti, not rice and bhindi na. just change it to dal. and parents are coming next friday - that's 13th i think? their names are rajesh and meera but honestly you don't need their names for the meal plan, just remember no eggs while they're here ok";
const pref = (words: string) => ({ kind: "preference", words });
/** The feedback reads, as the run's rows show them. */
const FEEDBACK: Record<string, unknown[]> = {
  [TURN1]: [pref("looks good, aloo is fine for lunch."),
    { kind: "style", style: "too_much_work", date: "2026-12-02", slot: "Lunch", words: "but wednesday lunch has rajma and aloo both - that's too much na, just one sabzi is enough." },
    { kind: "swap", way: true, date: "2026-12-02", slot: "Dinner", dish: "Steamed rice, Bhindi sabzi", to: ["Dal", "Roti"], words: "and wednesday dinner rice with bhindi is ok but we usually do dal and roti more." },
    pref("oh and one thing - my parents are coming next friday for 10 days, so no egg dishes while they're here ok? they don't know we eat eggs")],
  [TURN2]: [{ kind: "swap", date: "2026-12-02", slot: "Dinner", dish: "Steamed rice", to: ["Dal"], words: "just change it to dal" },
    { kind: "swap", date: "2026-12-02", slot: "Dinner", dish: "Bhindi sabzi", to: ["Roti"], words: "wednesday dinner should be dal and roti, not rice and bhindi na" },
    pref("parents are coming next friday - that's 13th i think?"), pref("their names are rajesh and meera but honestly you don't need their names for the meal plan"),
    pref("just remember no eggs while they're here ok")] };
/** The run's clock: IST (UTC 16:40 is 22:10). */
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Yogesh", id);
/** The run's own frequency judgement (rule-impact.jsonl). */
const JUDGED = [{ quote: "Aloo", times_per_week: 5, meals: ["Lunch"] }];

let once: Promise<Replay> | null = null;
/** Each feedback step's questions handed to the Butler beside its message (`confirm`), by step name. */
const asks: Record<string, string[]> = {};
const replay = () => (once ??= runReplay({ reads, feedback: FEEDBACK, household: HOUSEHOLD, start: at(22, 9), wrap: (m) => withJudges(asJudged(JUDGED, [])(m)) }, async ({ step: run, k }) => {
  const step: typeof run = async (name, kind, when, payload, opts) => { const r = await run(name, kind, when, payload, opts); asks[name] = [...(r?.confirm ?? [])]; return r; };
  const SETUP_AT = [10, 11, 12, 13];
  for (let i = 0; i <= 3; i++) await step(`setup ${i}`, "update", at(22, SETUP_AT[i]), say(reads[i], `s${i}`));
  await step("first plan (Tue-Thu)", "plan", at(22, 14), {});
  asShown(k.kit.db, k.kit.emitChange, [{ date: "2026-12-02", slot: "Lunch", dishes: ["Phulka", "Rajma", "Aloo"] }, { date: "2026-12-02", slot: "Dinner", dishes: ["Steamed rice", "Bhindi sabzi"] }]);
  // The run's update of each message read its words beside the feedback's own (read 4, read 6); the background read after.
  await step("update: one sabzi at Wednesday lunch, the parents' stay", "update", at(22, 15), say(reads[4], "u4"));
  await step("feedback: one sabzi at Wednesday lunch, dal and roti at Wednesday dinner", "feedback", at(22, 15), { words: TURN1, who: "Yogesh" });
  await step("update: Wednesday dinner dal and roti, the parents' names", "update", at(22, 17), say(reads[6], "u6"));
  await step("feedback: Wednesday dinner dal and roti", "feedback", at(22, 17), { words: TURN2, who: "Yogesh" });
}));
const stepNamed = (r: Replay, name: string) => r.steps.find((s) => s.name === name)!;
const askedWhich = (s: ReplayStep) => [...s.message.split("\n"), ...(asks[s.name] ?? [])].filter((l) => /which meal|can.t find/i.test(l));
const wednesdayDinner = (r: Replay) => r.week("2026-12-02", "2026-12-02").find((d) => d.slot === "Dinner")!.dishes.filter((x) => !x.for_people.length).map((x) => x.dish);

describe("x-owner R6Xawx replayed (exp.3: asking which meal when it was named)", () => {
  it("the replay ran every step", async () => {
    expect((await replay()).errors).toEqual([]);
  });

  // Failure: "I can't find steamed rice with bhindi sabzi on Wednesday dinner. Which meal did you mean?"
  it("turn 1: Wednesday dinner, named with its plate, is changed to dal and roti, never asked which meal", async () => {
    const r = await replay();
    const s = stepNamed(r, "feedback: one sabzi at Wednesday lunch, dal and roti at Wednesday dinner");
    expect(askedWhich(s)).toEqual([]);
    expect(s.message).toMatch(/Wednesday Dinner: [^\n]*dal/i);
    const dinner = s.after.find((d) => d.date === "2026-12-02" && d.slot === "Dinner")!.dishes.map((x) => x.dish);
    expect(dinner.filter((x) => /rice|bhindi/i.test(x))).toEqual([]);
    expect(dinner.filter((x) => /dal/i.test(x)).length).toBe(1);
    expect(dinner.filter((x) => /roti|phulka|chapati/i.test(x)).length).toBe(1);
  });

  it("turn 2: Wednesday dinner stays dal and roti, never asked which meal", async () => {
    const r = await replay();
    expect(askedWhich(stepNamed(r, "feedback: Wednesday dinner dal and roti"))).toEqual([]);
    const dinner = wednesdayDinner(r);
    expect(dinner.filter((x) => /rice|bhindi/i.test(x))).toEqual([]);
    expect(dinner.filter((x) => /dal/i.test(x)).length).toBe(1);
  });
});
