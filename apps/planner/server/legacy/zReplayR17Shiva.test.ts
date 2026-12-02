// Live run y-shiva-family /tmp/sfe2e-y-xW9mYf on 4.6.2-exp.2 (30 Nov, 15:08-15:19 UTC), replayed from its read log
// (zReplayR17Shiva.reads.fixture.json) with a fake model. Setup in five messages, Tuesday to Thursday planned; "wednesday lunch
// ... something with rice and sambar like usual" and the cook at 7:30 (read as preferences: no meal named in the run's rows);
// Friday to Monday planned, the khichdi answer read after it; "we do bisi bele bath on saturdays" (that meal changed, kept for Saturdays);
// shops and milk; connect later. Each feedback's edit read answers as the family's words ask. Every step is checked
// (zReplayR16.fixture.ts), then today's failures.
import { describe, expect, it } from "bun:test";
import { withJudges } from "./judge.fixture";
import type { PlanEditInput } from "./judge/planEdit";
import { linesOf, type FeedbackAnswers, type LoggedRead } from "./replay.fixture";
import { mealKey, registerChecks, runReplay, type Replay } from "./zReplayR16.fixture";
import { withOpen, asJudged, sameDishAtMeals } from "./zReplayR17.fixture";
import READS from "./zReplayR17Shiva.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child" }, { name: "Gowri Shankar", relation: "father", group: "elder", nicknames: [{ name: "Appa", by: "Shiva" }] }],
  "household.speaker": "Shiva" };
const WED_LUNCH = "looks good mostly. just one thing - wednesday lunch, aloo gobi is fine but can we do something with rice and sambar like usual? that's what we normally do. oh and actually, lakshmi comes at 7:30 in the evening, not 7. other than that it's fine";
const BISI_BELE = "looks good. oh wait, saturday lunch - we do bisi bele bath on saturdays, not the usual rice sambar thing. can you change that? rest is fine";
const LAKSHMI = "oh and actually, lakshmi comes at 7:30 in the evening, not 7.";
const SAT_BISI = "saturday lunch - we do bisi bele bath on saturdays, not the usual rice sambar thing. can you change that?";
/** The edit reads, as the family's words ask: Wednesday lunch rice and sambar with its aloo gobi and curd (a sambar not at the
 *  week's other lunches), the cook's time kept; Saturday lunch bisi bele bath with their usual curd on the side, kept for Saturdays. */
const FEEDBACK: FeedbackAnswers = {
  [WED_LUNCH]: (u: PlanEditInput) => {
    const others = u.meals.filter((m) => m.meal === "Lunch" && m.id !== "2026-12-02|Lunch").flatMap((m) => m.dishes);
    const sambar = u.candidates.Lunch.find((c) => c.sub === "Sambar" && !others.includes(c.dish))!.dish;
    return { edits: [{ meal: "2026-12-02|Lunch", dishes: ["Chawal", sambar, "Aloo gobi", "Curd"], why: "Rice and sambar like usual, the aloo gobi kept",
      words: "wednesday lunch, aloo gobi is fine but can we do something with rice and sambar like usual?" }], remember: [{ words: LAKSHMI }], no_change: [] };
  },
  [BISI_BELE]: { edits: [{ meal: "2026-12-05|Lunch", dishes: ["Bisi bele bath", "Curd"], why: "Bisi bele bath, as on Saturdays", words: SAT_BISI }],
    remember: [{ words: SAT_BISI }], no_change: [] } };
/** The run's clock: IST (UTC 15:08 is 20:38). */
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Shiva", id);
const SPAN = { from: "2026-12-01", to: "2026-12-07" };
const SETUP_AT = [37, 38, 39, 40, 41];
/** The run's own frequency judgements (rule-impact.jsonl): "mostly" read as 5 a week for each of idli and dosa. */
const JUDGED_DISHES = [{ quote: "Bhindi", times_per_week: 5, meals: ["Dinner"] }, { quote: "Chole", times_per_week: 1, meals: ["Dinner"] },
  { quote: "Dosa", times_per_week: 5, meals: ["Breakfast"] }, { quote: "Idli", times_per_week: 5, meals: ["Breakfast"] }, { quote: "Palak dal", times_per_week: 5, meals: ["Dinner"] }];
const JUDGED_HABITS = [{ quote: "gowri shankar|oats+ragi dosa", times_per_week: 5, meals: ["Breakfast"] }, { quote: "agastya|dosa+idli", times_per_week: 5, meals: ["Lunch"] },
  { quote: "agastya|curd rice", times_per_week: 2, meals: ["Dinner"] }];

let once: Promise<Replay> | null = null;
let started = 0, took = 0;
const replay = () => (once ??= (started = Date.now(), runReplay({ reads, feedback: FEEDBACK, household: HOUSEHOLD, start: at(20, 36), wrap: (m) => withJudges(asJudged(JUDGED_DISHES, JUDGED_HABITS)(m)) }, async ({ step }) => {
  for (let i = 0; i <= 4; i++) await step(`setup ${i}`, "update", at(20, SETUP_AT[i]), say(reads[i], `s${i}`));
  await step("first plan (Tue-Thu)", "plan", at(20, 42), {});
  await step("feedback: Wednesday lunch rice and sambar, cook at 7:30", "feedback", at(20, 43), { words: WED_LUNCH, who: "Shiva" }, { named: [mealKey("2026-12-02", "Lunch")] });
  await step("after turn 1 (background update)", "update", at(20, 44), say(reads[6], "b1"));
  await step("plan Fri-Mon", "plan", at(20, 45), { from: "2026-12-04", days: 4 });
  await step("khichdi answer (background update)", "update", at(20, 45), say(reads[7], "b2"));
  await step("feedback: Saturday lunch bisi bele bath", "feedback", at(20, 46), { words: BISI_BELE, who: "Shiva" }, { named: [mealKey("2026-12-05", "Lunch")] });
  await step("after turn 3 (background update)", "update", at(20, 46), say(reads[9], "b3"));
  await step("update: bisi bele bath whole, shops, milk", "update", at(20, 47), say(reads[10], "u10"));
  await step("connect later (background update)", "update", at(20, 48), say(reads[11], "b4"));
  took = Date.now() - started;
})));

/** Today's checks still open (see the open item's words). */
const open = withOpen(it, {
  'rajma at least 2 times 2026-12-01..2026-12-07 (we had rajma chawal a couple times last week)': 'they said what they had last week; the chooser gets it as their words, a live run decides how often', "one dish at no more than 3 of the week's 7 breakfasts": 'the fake chooser rotates plates, not dishes within one; the real chooser is told nothing comes most days unless they said so'});
describe("y-shiva xW9mYf replayed (round 17 checks)", () => {
  registerChecks(open, expect, replay, { span: SPAN,
    asks: { "feedback: Saturday lunch bisi bele bath": [{ date: "2026-12-05", slot: "Lunch", dish: "bisi bele bath" }] },
    ownDish: { who: "Gowri Shankar", dish: /phulka|chapati|roti/i },
    // "we had rajma chawal a couple times last week i think" (the owner home never said rajma chawal: this is the home that did).
    atLeast: [{ dish: /rajma/i, n: 2, ...SPAN, why: "we had rajma chawal a couple times last week" }] });

  it("replay time", async () => {
    await replay();
    console.log(`zReplayR17Shiva replay: ${took} ms`);
  });

  // Failure: dosa at 6 of the 7 breakfasts ("idli dosa poha, sometimes upma": four breakfasts said, so one dish at most 3 times).
  open("one dish at no more than 3 of the week's 7 breakfasts", async () => {
    const r = await replay();
    expect(sameDishAtMeals(r.steps.at(-1)!.after, /^breakfast$/i, SPAN, 3)).toEqual([]);
  });
});
