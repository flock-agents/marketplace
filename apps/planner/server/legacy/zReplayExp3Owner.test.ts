// Live run x-owner-family /tmp/sfe2e-x-R6Xawx on 4.6.2-exp.3 (30 Nov, 16:40-16:52 UTC), replayed from its read log
// (zReplayExp3Owner.reads.fixture.json) with a fake model. Setup in four messages, Tuesday to Thursday planned; "wednesday lunch
// has rajma and aloo both" with the parents' visit (a feedback, its update read inside it), "wednesday dinner should be dal and
// roti" (a feedback); Friday to Monday planned; the egg breakfasts swapped (an update); shops. Each feedback's edit read answers
// as the family's words ask. Every step is checked (zReplayR16.fixture.ts), then today's failures; one test logs the meal choices
// that fell back to code at each step and the week's lunches.
import { describe, expect, it } from "bun:test";
import { withJudges } from "./judge.fixture";
import type { PlanEditInput } from "./judge/planEdit";
import { linesOf, type FeedbackAnswers, type LoggedRead } from "./replay.fixture";
import { clearRuleImpacts, ruleImpacts } from "./ruleImpact";
import type { ModelCall } from "./model";
import type { SlotDay } from "./slotStore";
import { mealKey, registerChecks, runReplay, type Replay, type StepKind, type StepOpts } from "./zReplayR16.fixture";
import { asJudged } from "./zReplayR17.fixture";
import READS from "./zReplayExp3Owner.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Kritika", relation: "wife", group: "adult" },
  { name: "Evani", relation: "daughter", group: "child", age: 5 }], "household.speaker": "Yogesh" };
const RAJMA_ALOO = "looks good, aloo is fine for lunch. but wednesday lunch has rajma and aloo both - that's too much na, just one sabzi is enough. and wednesday dinner rice with bhindi is ok but we usually do dal and roti more. otherwise fine. oh and one thing - my parents are coming next friday for 10 days, so no egg dishes while they're here ok? they don't know we eat eggs";
const DAL_ROTI = "arrey i said wednesday dinner should be dal and roti, not rice and bhindi na. just change it to dal. and parents are coming next friday - that's 13th i think? their names are rajesh and meera but honestly you don't need their names for the meal plan, just remember no eggs while they're here ok";
const linesSaid = (r: LoggedRead) => r.lines.filter((l) => !l.startsWith("Q:")).slice(1).map((l) => l.replace(/^\d+\.\s*[^:]{1,40}:\s+/, ""));
const WED = "2026-12-02";
const mealOf = (u: PlanEditInput, id: string) => u.meals.find((m) => m.id === id);
const ofKind = (u: PlanEditInput, id: string, kind: RegExp) => (u.candidates[id.split("|")[1]] ?? []).filter((c) => kind.test(`${c.kind}/${c.sub ?? ""}`)).map((c) => c.dish);
const DAL = /^Dal\/Dal/, ROTI = /^Roti\//, RAJMA = /^Dal\/Rajma/;
/** "Dal and roti": the meal's dal and roti where it has them, else a dal not on that day and the listed roti. */
const dalAndRoti = (u: PlanEditInput, id: string) => {
  const on = mealOf(u, id)?.dishes ?? [], day = u.meals.filter((m) => m.id.startsWith(id.split("|")[0])).flatMap((m) => m.dishes);
  const dals = ofKind(u, id, DAL), rotis = ofKind(u, id, ROTI);
  return [on.find((d) => dals.includes(d)) ?? dals.find((d) => !day.includes(d))!, on.find((d) => rotis.includes(d) || /roti|phulka|chapati/i.test(d)) ?? rotis[0]];
};
const ONE_SABZI = "but wednesday lunch has rajma and aloo both - that's too much na, just one sabzi is enough.";
/** "Just one sabzi": the rajma off Wednesday lunch; a lunch with no rajma needs no change. */
const oneSabzi = (u: PlanEditInput) => {
  const id = `${WED}|Lunch`, on = mealOf(u, id)?.dishes ?? [], rajma = ofKind(u, id, RAJMA);
  return on.some((d) => rajma.includes(d)) ? { edits: [{ meal: id, dishes: on.filter((d) => !rajma.includes(d)), why: "Just one sabzi", words: ONE_SABZI }], no_change: [] }
    : { edits: [], no_change: [{ words: ONE_SABZI, reason: "Wednesday lunch has one sabzi." }] };
};
const wedDinner = (u: PlanEditInput, words: string) => ({ meal: `${WED}|Dinner`, dishes: dalAndRoti(u, `${WED}|Dinner`), why: "Dal and roti, as you usually do", words });
/** The edit reads, as the family's words ask: Wednesday lunch one sabzi, Wednesday dinner dal and roti; the parents' visit and no
 *  eggs while they're here kept (the read's lines); "aloo is fine for lunch" no change. */
const FEEDBACK: FeedbackAnswers = {
  [RAJMA_ALOO]: (u: PlanEditInput) => {
    const lunch = oneSabzi(u);
    return { edits: [...lunch.edits, wedDinner(u, "and wednesday dinner rice with bhindi is ok but we usually do dal and roti more.")], remember: [{ words: linesSaid(reads[4])[2] }],
      no_change: [{ words: linesSaid(reads[4])[0], reason: "Aloo stays at lunch." }, ...lunch.no_change] };
  },
  [DAL_ROTI]: (u: PlanEditInput) => ({ edits: [wedDinner(u, "wednesday dinner should be dal and roti, not rice and bhindi na. just change it to dal.")],
    remember: linesSaid(reads[6]).map((words) => ({ words })), no_change: [] }) };
/** The run's clock: IST (UTC 16:40 is 22:10). */
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Yogesh", id);
const SPAN = { from: "2026-12-01", to: "2026-12-07" };
const SETUP_AT = [10, 11, 12, 13];
/** The run's own frequency judgement (rule-impact.jsonl). */
const JUDGED = [{ quote: "Aloo", times_per_week: 5, meals: ["Lunch"] }];

/** The dish-type read answered as the run's words have it ("some days aloo, some days bhindi, beans": the sabzi's vegetable, a
 *  kind of dish there); any other name a dish. (Exp.4: a food alone saved as a dish is the model's to judge.) */
const KINDS = ["aloo", "bhindi", "beans"];
const typeJudged = (m: ModelCall): ModelCall => async (req) => req.purpose !== "meal plan: dish or kind of dish" ? m(req)
  : { ok: true, model: "fake", json: { names: (JSON.parse(req.user).names as { name: string }[]).map((x) => ({ name: x.name, is: KINDS.includes(x.name.toLowerCase()) ? "kind" : "dish" })) } };

/** The meal choices that fell back to code (mealChoice.fallback) at each step, with their reasons. */
const fallbacks: { step: string; meals: string[] }[] = [];
let once: Promise<Replay> | null = null;
let started = 0, took = 0;
const replay = () => (once ??= (started = Date.now(), clearRuleImpacts(), runReplay({ reads, feedback: FEEDBACK, household: HOUSEHOLD, start: at(22, 9), wrap: (m) => withJudges(typeJudged(asJudged(JUDGED, [])(m))) }, async ({ step: run }) => {
  const step = async (name: string, kind: StepKind, when: () => Date, payload: object, opts?: StepOpts) => {
    clearRuleImpacts();
    await run(name, kind, when, payload, opts);
    fallbacks.push({ step: name, meals: ruleImpacts("mealChoice.fallback").map((e) => `${e.quote}: ${(e.before as string[]).join("; ")}`) });
  };
  for (let i = 0; i <= 3; i++) await step(`setup ${i}`, "update", at(22, SETUP_AT[i]), say(reads[i], `s${i}`));
  await step("first plan (Tue-Thu)", "plan", at(22, 13), {});
  await step("feedback: Wednesday lunch rajma and aloo, Wednesday dinner, the parents' visit", "feedback", at(22, 15), { words: RAJMA_ALOO, who: "Yogesh" },
    { named: [mealKey(WED, "Lunch"), mealKey(WED, "Dinner")] });
  await step("after turn 1 (background update)", "update", at(22, 16), say(reads[5], "b1"));
  await step("feedback: Wednesday dinner dal and roti, the parents' names", "feedback", at(22, 17), { words: DAL_ROTI, who: "Yogesh" }, { named: [mealKey(WED, "Dinner")] });
  await step("plan Fri-Mon", "plan", at(22, 17), { from: "2026-12-04", days: 4 });
  await step("after turn 2 (background update)", "update", at(22, 19), say(reads[7], "b2"));
  await step("no eggs from Friday (background update)", "update", at(22, 19), say(reads[8], "b3"));
  await step("update: egg breakfasts to poha or upma", "update", at(22, 20), say(reads[9], "u9"));
  await step("update: shops", "update", at(22, 21), say(reads[10], "u10"));
  took = Date.now() - started;
})));
const lunches = (week: SlotDay[]) => week.filter((d) => d.date && d.date >= SPAN.from && d.date <= SPAN.to && /lunch/i.test(d.slot) && !d.skip)
  .map((d) => `${mealKey(d.date!, d.slot)}: ${d.dishes.map((x) => `${x.dish}${x.for_people.length ? ` (${x.for_people.join("+")})` : ""}`).join(", ")}`);

describe("x-owner R6Xawx replayed (exp.3 run)", () => {
  registerChecks(it, expect, replay, { span: SPAN,
    asks: { "update: egg breakfasts to poha or upma": [{ date: "2026-12-04", slot: "Breakfast", dish: "poha" }] } });

  it("replay time", async () => {
    await replay();
    console.log(`zReplayExp3Owner replay: ${took} ms`);
  });

  // What a reader of the replay looks at: how many meal choices fell back to code per step (live: 7 at each plan, "more new
  // dishes than the week allows"), and what lunch holds ("Aloo", "Beans" planned as dishes).
  it("logs the fallback meal choices per step and the week's lunches", async () => {
    const r = await replay();
    console.log(fallbacks.map((f) => `${f.step}: ${f.meals.length} mealChoice.fallback${f.meals.length ? `\n  ${f.meals.join("\n  ")}` : ""}`).join("\n"));
    for (const s of r.steps.filter((x) => x.kind === "plan")) console.log(`lunches after ${s.name}:\n  ${lunches(s.after).join("\n  ")}`);
    console.log(`lunches at the end:\n  ${lunches(r.steps.at(-1)!.after).join("\n  ")}`);
    expect(fallbacks.length).toBe(r.steps.length);
  });

  // Failure: "Phulka, Aloo" and "Phulka, Beans" at lunch. The family said "lunch is mostly roti and one sabzi na, like some days
  // aloo, some days bhaindi, some days beans": the vegetable is the sabzi's, not a dish of its own name.
  it('no lunch has "Aloo" or "Beans" alone as a dish', async () => {
    const r = await replay();
    expect([...new Set(r.steps.flatMap((s) => s.after.filter((d) => d.date && d.date >= SPAN.from && d.date <= SPAN.to && /lunch/i.test(d.slot))
      .flatMap((d) => d.dishes.filter((x) => /^\s*(?:aloo|beans)\s*$/i.test(x.dish)).map((x) => `${s.name}: ${mealKey(d.date!, d.slot)} ${x.dish}`))))]).toEqual([]);
  });
});
