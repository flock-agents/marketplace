// Live run x-owner-family /tmp/sfe2e-x-fz0VEB on 4.6.2-exp.2 (30 Nov, 15:07-15:21 UTC), replayed from its read log
// (zReplayR17Owner.reads.fixture.json) with a fake model. Setup in six messages, Tuesday to Thursday planned; "lunch shouldn't
// have roti with ghee and jam" (lunches), the dosa night answered (Wednesday dinner); Friday to Monday planned; "this lunch thing
// is confusing" with the parents' stay (an update, then a feedback of the same words); Wednesday breakfast swapped. The feedback
// items are as the run's plan_feedback rows show them. Every step is checked (zReplayR16.fixture.ts), then today's failures.
import { describe, expect, it } from "bun:test";
import { withJudges } from "./judge.fixture";
import { listStays } from "./profiles";
import { linesOf, type LoggedRead } from "./replay.fixture";
import { mealKey, perStep, registerChecks, runReplay, outsideNamed, type Replay } from "./zReplayR16.fixture";
import { withOpen, asJudged, atMainMeals, dishForNobody, onlyDaysInRow, peopleRows, saysWords, tooManyDishes } from "./zReplayR17.fixture";
import READS from "./zReplayR17Owner.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Kritika", relation: "wife", group: "adult" },
  { name: "Evani", relation: "daughter", group: "child", age: 5 }], "household.speaker": "Yogesh" };
const LUNCH_JAM = "hmm wait, lunch shouldn't have roti with ghee and jam - that's breakfast stuff. lunch is roti and one sabzi, that's it. and wednesday dinner is just dosa? we need roti and sabzi at night too usually. also rajma at dinner with roti and bhindi feels like a lot, dal is more for dinner but not every night. let me check with kritika on the specifics but yeah these need fixing";
const DOSA_NIGHT = "nah dosa is not the whole thing, we usually have roti and sabzi with it too. or sometimes just dosa with a chutney and sambar type thing, but yeah usually roti sabzi as well. let me check the plan properly and get back to you - kritika might have other thoughts too";
const CONFUSING = "wait this lunch thing is confusing - why is it saying \"roti with ghee and jam (not for yogesh, evani and kritika)\"? that doesn't make sense, we all eat lunch together at home. lunch is just roti and one sabzi, simple. no ghee and jam at lunch yaar, that's breakfast stuff. also saturday and monday dinner - dosa with sambar is fine but we need roti and sabzi too usually, not just dosa.";
const WED_BREAKFAST = "yeah swap wednesday breakfast to something else, maybe just boiled eggs or scrambled eggs like usual";
const prefs = (r: LoggedRead) => r.lines.filter((l) => !l.startsWith("Q:")).map((l) => ({ kind: "preference", words: l.replace(/^\d+\.\s*[^:]{1,40}:\s+/, "") }));
const ROTI_SABZI = ["roti", "sabzi"];
/** The feedback reads, as the run's plan_feedback rows show them (a "said" row with no meal: a preference; with a meal and its
 *  dishes but no dish: an add; Wednesday breakfast: a swap to scrambled eggs). */
const FEEDBACK: Record<string, unknown[]> = {
  [LUNCH_JAM]: prefs(reads[6]),
  [DOSA_NIGHT]: [{ kind: "add", date: "2026-12-02", slot: "Dinner", add: ROTI_SABZI, words: "nah dosa is not the whole thing, we usually have roti and sabzi with it too." }, ...prefs(reads[8])],
  [CONFUSING]: [...prefs(reads[11]), ...["2026-12-05", "2026-12-07"].map((date) => ({ kind: "add", date, slot: "Dinner", add: ROTI_SABZI,
    words: "saturday and monday dinner - dosa with sambar is fine but we need roti and sabzi too usually, not just dosa." }))],
  [WED_BREAKFAST]: [{ kind: "swap", date: "2026-12-02", slot: "Breakfast", to: ["Scrambled eggs"], words: WED_BREAKFAST }] };
/** The run's clock: IST (UTC 15:07 is 20:37). */
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Yogesh", id);
const SPAN = { from: "2026-12-01", to: "2026-12-07" };
const STAY = { from: "2026-12-04", to: "2026-12-13" };
const SETUP_AT = [37, 39, 40, 41, 41, 42];
/** The run's own frequency judgements (rule-impact.jsonl). */
const JUDGED = [{ quote: "Dosa", times_per_week: 1, meals: ["Dinner"] }, { quote: "Scrambled eggs", times_per_week: 1, meals: ["Breakfast"] }];
const LUNCHES = (dates: string[]) => dates.map((d) => mealKey(d, "Lunch"));

let once: Promise<Replay> | null = null;
let started = 0, took = 0;
const replay = () => (once ??= (started = Date.now(), runReplay({ reads, feedback: FEEDBACK, household: HOUSEHOLD, start: at(20, 36), wrap: (m) => withJudges(asJudged(JUDGED, [])(m)) }, async ({ step }) => {
  for (let i = 0; i <= 5; i++) await step(`setup ${i}`, "update", at(20, SETUP_AT[i]), say(reads[i], `s${i}`));
  await step("first plan (Tue-Thu)", "plan", at(20, 43), {});
  await step("feedback: no roti with ghee and jam at lunch", "feedback", at(20, 44), { words: LUNCH_JAM, who: "Yogesh" },
    { named: [...LUNCHES(["2026-12-01", "2026-12-02", "2026-12-03"]), mealKey("2026-12-01", "Dinner"), mealKey("2026-12-02", "Dinner")] });
  await step("after turn 1 (background update)", "update", at(20, 45), say(reads[7], "b1"));
  await step("feedback: the dosa night has roti and sabzi too", "feedback", at(20, 46), { words: DOSA_NIGHT, who: "Yogesh" }, { named: [mealKey("2026-12-02", "Dinner")] });
  await step("plan Fri-Mon", "plan", at(20, 47), { from: "2026-12-04", days: 4 });
  await step("after turn 2 (background update)", "update", at(20, 48), say(reads[9], "b2"));
  await step("update: lunch confusing, dosa dinners, the parents' stay", "update", at(20, 49), say(reads[10], "u10"));
  await step("feedback: lunch confusing, Saturday and Monday dinner", "feedback", at(20, 49), { words: CONFUSING, who: "Yogesh" },
    { named: [...LUNCHES(["2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"]), mealKey("2026-12-05", "Dinner"), mealKey("2026-12-07", "Dinner")] });
  await step("update: Wednesday breakfast, shops", "update", at(20, 50), say(reads[12], "u12"));
  await step("feedback: swap Wednesday breakfast", "feedback", at(20, 50), { words: WED_BREAKFAST, who: "Yogesh" }, { named: [mealKey("2026-12-02", "Breakfast")] });
  took = Date.now() - started;
})));
const inSpan = (r: Replay, from = 0) => r.steps.slice(from).map((s) => ({ s, week: s.after.filter((d) => d.date && d.date >= SPAN.from && d.date <= SPAN.to) }));
const stepIndex = (r: Replay, name: string) => r.steps.findIndex((s) => s.name === name);
const uniq = (xs: string[]) => [...new Set(xs)];

/** Today's checks still open (see the open item's words). */
const open = withOpen(it, {
  'every step: the saved plan re-scores as the loop scored it, nothing below its bar unsaid, every change said': "an add saved after a model-chosen plate (roti added to Wednesday's rice and dal) is saved without its loop record", 'no dish (by catalog id or its vegetable) at two home meals of a day the step changed': 'the same add puts roti at lunch and dinner of one day; feedback adds still go through code (D: whole-plate edit by the model)',
  'no dinner has more than 4 dishes for the family': 'the family asked to add roti and sabzi to a dosa, chutney and sambar dinner; the feedback read gives an add, not their dosa, roti and sabzi plate (D)',
  'during the stay a high-protein breakfast is never toast alone 3 days in a row': "the chooser gets the protein need and the stay's rules; the fake chooser is no judge of protein: a live run decides"});
describe("x-owner fz0VEB replayed (round 17 checks)", () => {
  registerChecks(open, expect, replay, { span: SPAN,
    asks: { "update: Wednesday breakfast, shops": [{ date: "2026-12-02", slot: "Breakfast", dish: "scrambled eggs" }] } });

  it("replay time", async () => {
    await replay();
    console.log(`zReplayR17Owner replay: ${took} ms`);
  });

  // Failure: "Roti with ghee and jam", saved only for Evani's breakfast, came on everyone's lunch and dinner, and as
  // "Roti with ghee and jam (not for Yogesh, Evani and Kritika)" at Friday to Monday lunch.
  it("a dish saved for one person's breakfast is never the family's lunch or dinner, nor shown as not for everyone", async () => {
    const r = await replay();
    expect(uniq(inSpan(r).flatMap(({ s, week }) => [...atMainMeals(week, /ghee and jam/i, true), ...dishForNobody(week).filter((x) => /ghee and jam/i.test(x))].map((x) => `${s.name}: ${x}`)))).toEqual([]);
  });

  // Failure: Saturday and Monday dinner had five dishes (dosa, chutney, sambar, roti, a sabzi). The family's dinners are roti
  // and sabzi, sometimes a dal, dosa with chutney and sambar, or dosa with roti and sabzi: three dishes; four is generous.
  open("no dinner has more than 4 dishes for the family", async () => {
    const r = await replay();
    expect(uniq(inSpan(r).flatMap(({ s, week }) => tooManyDishes(week, /^dinner$/i, 4).map((x) => `${s.name}: ${x}`)))).toEqual([]);
  });

  // Failure: after "lunch shouldn't have roti with ghee and jam - that's breakfast stuff" it stayed on Tuesday, Thursday and
  // Friday dinner and came back on Friday to Monday lunch.
  it("after \"lunch shouldn't have roti with ghee and jam\" that dish is on no lunch or dinner", async () => {
    const r = await replay();
    const from = stepIndex(r, "feedback: no roti with ghee and jam at lunch");
    expect(uniq(inSpan(r, from).flatMap(({ s, week }) => atMainMeals(week, /ghee and jam/i, false).map((x) => `${s.name}: ${x}`)))).toEqual([]);
  });

  // Failure: a feedback naming one meal (the dosa night, Wednesday breakfast) re-planned other meals beside it.
  it("a feedback naming one meal changes only that meal", async () => {
    const r = await replay();
    expect(r.steps.filter((s) => s.kind === "feedback" && s.named?.length === 1).flatMap((s) => outsideNamed(s).map((x) => `${s.name}: ${x}`))).toEqual([]);
  });

  // Failure: "Parents" was a person row and shown at a plate as "Scrambled eggs (not for Yogesh, Evani, Kritika and Parents)".
  it("\"Parents\" is never a member usually home nor listed beside named people at a plate", async () => {
    const r = await replay();
    const rows = peopleRows(r.k.kit.db).filter((p) => /^parents?$/i.test(p.name.trim()) && p.active !== 0 && p.usually_home !== 0).map((p) => `people row ${p.name} usually home`);
    const notFor = inSpan(r).flatMap(({ s, week }) => week.flatMap((d) => d.dishes.filter((x) => x.not_for.some((p) => /^parents?$/i.test(p)) && x.not_for.length > 1)
      .map((x) => `${s.name}: ${mealKey(d.date!, d.slot)} ${x.dish} not for ${x.not_for.join(", ")}`)));
    const lines = r.steps.flatMap((s) => s.message.split("\n").filter((l) => /not for [^)]*\bparents\b/i.test(l)).map((l) => `${s.name}: "${l.trim()}"`));
    expect(uniq([...rows, ...notFor, ...lines])).toEqual([]);
  });

  // The visit said in feedback ("my parents are coming next friday for 10 days") is a stay of 4 to 13 Dec.
  it("the parents' visit is a stay from 4 to 13 Dec", async () => {
    const r = await replay();
    expect(listStays(r.k.kit.db).map((s) => ({ from: s.from, to: s.to }))).toContainEqual(STAY);
  });

  // Failure: "Scrambled eggs (not for Yogesh, Evani, Kritika and Parents)": a dish placed for no one at the table.
  it("no dish is placed for nobody (not for everyone at the table)", async () => {
    const r = await replay();
    expect(uniq(inSpan(r).flatMap(({ s, week }) => dishForNobody(week).map((x) => `${s.name}: ${x}`)))).toEqual([]);
  });

  // Failure: with eggs off during the stay, Friday to Sunday breakfast was "Bread butter toast" alone for Yogesh and Kritika,
  // both high protein.
  open("during the stay a high-protein breakfast is never toast alone 3 days in a row", async () => {
    const r = await replay();
    const week = r.steps.at(-1)!.after;
    expect(["Yogesh", "Kritika"].flatMap((p) => onlyDaysInRow(week, p, /^breakfast$/i, /toast|^bread\b/i, { from: STAY.from, to: SPAN.to }, 2))).toEqual([]);
  });

  // Failure: "evani just eats what we eat, maybe a bit extra ghee on her chapati but that's it really, nothing special to plan
  // for her" became "(Evani: A little extra ghee on her chapati)" on every lunch line.
  it("Evani's \"nothing special to plan for her\" note is on no meal line or saved note", async () => {
    const r = await replay();
    expect(uniq(inSpan(r).flatMap(({ s, week }) => saysWords(s, week, /extra ghee/i).map((x) => `${s.name}: ${x}`)))).toEqual([]);
  });
});
