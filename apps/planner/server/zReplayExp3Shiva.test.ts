// Live run y-shiva-family /tmp/sfe2e-y-QFmpZB on 4.6.2-exp.3 (30 Nov, 16:40-16:56 UTC), replayed from its read log
// (zReplayExp3Shiva.reads.fixture.json) with a fake model. Setup in four messages, Tuesday to Thursday planned; "rajma twice in
// a row is a bit much" (Wednesday lunch swapped, the cook at 7:30, Thursday's tiffin and dinner); Tuesday lunch and Thursday
// dinner swapped, bisi bele bath the whole Saturday lunch; Friday to Monday planned; "rajma ... three times in the week"
// (Friday lunch swapped); Monday lunch, Saturday breakfast and shops (an update, then a feedback of the same words). Each
// feedback's edit read answers as the family's words ask (a meal they name changed as asked, what holds from now on kept with
// the read's lines, what they say is fine no change, with why). Every step is checked (zReplayR16.fixture.ts), then today's
// failures; one test logs the meal choices that fell back to code at each step and the week's lunches.
import { describe, expect, it } from "bun:test";
import { withJudges } from "./judge.fixture";
import type { PlanEditInput } from "./judge/planEdit";
import { linesOf, type FeedbackAnswers, type LoggedRead } from "./replay.fixture";
import { clearRuleImpacts, ruleImpacts } from "./ruleImpact";
import type { SlotDay } from "./slotStore";
import { mealKey, mealsWith, registerChecks, runReplay, type Replay, type StepKind, type StepOpts } from "./zReplayR16.fixture";
import { asJudged, withOpen } from "./zReplayR17.fixture";
import READS from "./zReplayExp3Shiva.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child" }, { name: "Gowri Shankar", relation: "father", group: "elder", nicknames: [{ name: "Appa", by: "Shiva" }] }],
  "household.speaker": "Shiva" };
const message = (i: number) => reads[i].lines.find((l) => !l.startsWith("Q:"))!.replace(/^\d+\.\s*[^:]{1,40}:\s+/, "");
const RAJMA_TWICE = message(5), TUE_THU = message(7), RAJMA_THRICE = message(9), MON_SAT = message(10);
const lines = (i: number) => reads[i].lines.filter((l) => !l.startsWith("Q:")).map((l) => l.replace(/^\d+\.\s*[^:]{1,40}:\s+/, ""));
const [TUE, WED, THU, FRI, SAT] = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"], MON = "2026-12-07";
const TIFFIN = "Agastya's tiffin", APPA_BREAKFAST = "Gowri Shankar's breakfast";
const keep = (words: string, reason: string) => ({ words, reason });
const mealOf = (u: PlanEditInput, id: string) => u.meals.find((m) => m.id === id);
const candidatesAt = (u: PlanEditInput, id: string) => u.candidates[id.split("|")[1]] ?? [];
/** A dish's kind at a meal ("Rice curry/Sambar"), as its candidate says; a dish not listed: its name. */
const kindAt = (u: PlanEditInput, id: string, dish: string) => { const c = candidatesAt(u, id).find((x) => x.dish === dish); return c ? `${c.kind}/${c.sub ?? ""}` : dish; };
const BASE_WORDS = /^(?:sabzi|sambar|rice|steamed|dal|curry)$/i;
/** The words of a day's other meals: a dish put in is of none of them (no vegetable twice in a day). */
const dayWords = (u: PlanEditInput, id: string) => new Set(u.meals.filter((m) => m.id !== id && m.id.startsWith(id.split("|")[0]))
  .flatMap((m) => [...m.dishes, ...Object.values(m.own ?? {}).flat()]).flatMap((d) => d.toLowerCase().split(/\s+/)).filter((w) => !BASE_WORDS.test(w)));
const ofKind = (u: PlanEditInput, id: string, kind: RegExp) => candidatesAt(u, id).filter((c) => kind.test(`${c.kind}/${c.sub ?? ""}`));
/** A candidate of a kind, on no planned meal and of no other meal's words that day. */
const freshOf = (u: PlanEditInput, id: string, kind: RegExp) => {
  const planned = new Set(u.meals.flatMap((m) => m.dishes)), words = dayWords(u, id);
  return ofKind(u, id, kind).find((c) => !planned.has(c.dish) && !c.dish.toLowerCase().split(/\s+/).some((w) => words.has(w)))!.dish;
};
const RICE = /^Rice\/|^(?:steamed |plain )?rice$|^chawal$/i, SAMBAR = /sambar/i, SABZI = /^Sabzi\//;
/** "Rice and sambar with a sabzi instead of rajma": the meal's rice and sambar where it has them, else fresh ones, and `sabzi` as
 *  the family named it (else the meal's, else a fresh one). A meal with no rajma needs no change. */
const insteadOfRajma = (u: PlanEditInput, id: string, why: string, words: string, sabzi?: string) => {
  const on = mealOf(u, id)?.dishes ?? [], has = (kind: RegExp) => on.find((d) => kind.test(kindAt(u, id, d)));
  if (!on.some((d) => /rajma/i.test(d))) return { edits: [], no_change: [keep(words, `${mealOf(u, id)?.weekday ?? "That"} lunch has no rajma.`)] };
  return { edits: [{ meal: id, dishes: [has(RICE) ?? ofKind(u, id, RICE)[0].dish, has(SAMBAR) ?? freshOf(u, id, SAMBAR), sabzi ?? has(SABZI) ?? freshOf(u, id, SABZI)], why, words }], no_change: [] };
};
const merged = (...xs: { edits: unknown[]; no_change: unknown[] }[]) => ({ edits: xs.flatMap((x) => x.edits), no_change: xs.flatMap((x) => x.no_change) });
/** The edit reads, as the family's words ask: each meal they name as they ask it (rice and sambar with a sabzi in place of the
 *  rajma, chapati and palak dal after the fast, Saturday breakfast parathas with Appa's oats); what holds from now on kept (the
 *  read's lines); what they say is fine kept as it is, with why. */
const FEEDBACK: FeedbackAnswers = {
  [RAJMA_TWICE]: (u: PlanEditInput) => {
    const wed = insteadOfRajma(u, `${WED}|Lunch`, "A sabzi and sambar in place of the rajma",
      "can we swap one of them? maybe wednesday lunch could be something else, like a sabji and sambar instead?");
    return { edits: wed.edits, remember: [{ words: lines(4)[0] }],
      no_change: [...wed.no_change, keep("oh and the tiffin for agastya on thursday looks like a lot, like curd rice and then curd rice again? that's probably too much.", "Agastya has curd rice once on Thursday."),
        keep("the thursday fast and light dinner for appa is right", "Thursday dinner stays light for Appa."), keep(lines(4)[1], "Less rice for Appa stays.")] };
  },
  [TUE_THU]: (u: PlanEditInput) => {
    const tue = insteadOfRajma(u, `${TUE}|Lunch`, "Rice, sambar and aloo gobi in place of the rajma",
      "tuesday lunch instead of rajma, maybe just do rice sambar and aloo gobi or something like that, keep it simple.", "Aloo gobi");
    return { ...merged(tue, { edits: [{ meal: `${THU}|Dinner`, dishes: ["Chapati", "Palak dal"], why: "Light after Appa's fast",
      words: "thursday dinner after appa's fast, just chapati and palak dal, that's light and good for him." }], no_change: [] }), remember: [{ words: lines(6)[0] }] };
  },
  [RAJMA_THRICE]: (u: PlanEditInput) => {
    const fri = insteadOfRajma(u, `${FRI}|Lunch`, "Rice, sambar and a sabzi in place of the rajma",
      "can we swap one of those? maybe friday lunch could be something different, like rice and sambar and a sabji instead?");
    return { edits: fri.edits, remember: [{ words: lines(8)[0] }],
      no_change: [...fri.no_change, keep("and saturday breakfast - appa doesn't usually have parathas, he prefers his ragi dosa or oats, so that's fine as is.", "Appa has his oats on Saturday."),
        keep(lines(8)[1], "Tuesday lunch stays as it is."), keep(lines(8)[2], "Bisi bele bath stays on Saturday."), keep(lines(8)[3], "Sunday stays out."), keep(lines(8)[4], "")] };
  },
  [MON_SAT]: (u: PlanEditInput) => {
    const mon = insteadOfRajma(u, `${MON}|Lunch`, "Rice, sambar and bhindi in place of the rajma", "monday lunch instead of rajma, just do rice sambar and bhindi or something", "Bhindi sabzi");
    return { ...merged(mon, { edits: [{ meal: `${SAT}|Breakfast`, dishes: ["Paratha"], own: [{ who: "Gowri Shankar", dishes: ["Oats"] }], why: "Parathas for the family, oats for Appa",
      words: "maybe just do parathas for ankita agastya and me, and oats for appa like it says" }], no_change: [keep("appa already has oats on the plan so that's fine", "Appa keeps his oats.")] }),
      remember: [{ words: lines(11)[0] }] };
  } };
/** The run's clock: IST (UTC 16:40 is 22:10). */
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Shiva", id);
const SPAN = { from: TUE, to: MON };
const SETUP_AT = [10, 11, 12, 13];
/** The run's own frequency judgements (rule-impact.jsonl). */
const JUDGED_DISHES = [{ quote: "Chole", times_per_week: 1, meals: ["Dinner"] }, { quote: "Rajma", times_per_week: 2, meals: ["Lunch"] }];
const JUDGED_HABITS = [{ quote: "gowri shankar|oats+ragi dosa", times_per_week: 5, meals: ["Breakfast"] }, { quote: "agastya|curd rice", times_per_week: 2, meals: ["Lunch"] }];

/** The meal choices that fell back to code (mealChoice.fallback) at each step, with their reasons. */
const fallbacks: { step: string; meals: string[] }[] = [];
let once: Promise<Replay> | null = null;
let started = 0, took = 0;
const replay = () => (once ??= (started = Date.now(), clearRuleImpacts(), runReplay({ reads, feedback: FEEDBACK, household: HOUSEHOLD, start: at(22, 9), wrap: (m) => withJudges(asJudged(JUDGED_DISHES, JUDGED_HABITS)(m)) }, async ({ step: run }) => {
  const step = async (name: string, kind: StepKind, when: () => Date, payload: object, opts?: StepOpts) => {
    clearRuleImpacts();
    await run(name, kind, when, payload, opts);
    fallbacks.push({ step: name, meals: ruleImpacts("mealChoice.fallback").map((e) => `${e.quote}: ${(e.before as string[]).join("; ")}`) });
  };
  for (let i = 0; i <= 3; i++) await step(`setup ${i}`, "update", at(22, SETUP_AT[i]), say(reads[i], `s${i}`));
  await step("first plan (Tue-Thu)", "plan", at(22, 13), {});
  await step("feedback: rajma twice in a row, the cook at 7:30, Thursday's tiffin", "feedback", at(22, 17), { words: RAJMA_TWICE, who: "Shiva" },
    { named: [mealKey(TUE, "Lunch"), mealKey(WED, "Lunch"), mealKey(THU, TIFFIN), mealKey(THU, "Dinner")] });
  await step("after turn 1 (background update)", "update", at(22, 18), say(reads[5], "b1"));
  await step("feedback: Tuesday lunch and Thursday dinner swapped, bisi bele bath whole", "feedback", at(22, 19), { words: TUE_THU, who: "Shiva" },
    { named: [mealKey(TUE, "Lunch"), mealKey(THU, "Dinner")] });
  await step("plan Fri-Mon", "plan", at(22, 20), { from: FRI, days: 4 });
  await step("after turn 2 (background update)", "update", at(22, 22), say(reads[7], "b2"));
  await step("feedback: rajma three times, Friday lunch, Saturday breakfast", "feedback", at(22, 23), { words: RAJMA_THRICE, who: "Shiva" },
    { named: [mealKey(FRI, "Lunch"), mealKey(MON, "Lunch"), mealKey(SAT, "Breakfast")] });
  await step("after turn 3 (background update)", "update", at(22, 24), say(reads[9], "b3"));
  await step("update: Monday lunch, Saturday breakfast, shops", "update", at(22, 25), say(reads[10], "u10"));
  await step("feedback: Monday lunch, Saturday breakfast", "feedback", at(22, 25), { words: MON_SAT, who: "Shiva" },
    { named: [mealKey(MON, "Lunch"), mealKey(SAT, "Breakfast"), mealKey(SAT, APPA_BREAKFAST)] });
  took = Date.now() - started;
})));
const inSpan = (week: SlotDay[]) => week.filter((d) => d.date && d.date >= SPAN.from && d.date <= SPAN.to);
const lunches = (week: SlotDay[]) => inSpan(week).filter((d) => /lunch|tiffin/i.test(d.slot) && !d.skip)
  .map((d) => `${mealKey(d.date!, d.slot)}: ${d.dishes.map((x) => `${x.dish}${x.for_people.length ? ` (${x.for_people.join("+")})` : ""}`).join(", ")}`);
const RAJMA = /rajma/i;
const rajmaDays = (week: SlotDay[]) => [...new Set(mealsWith(inSpan(week), RAJMA, SPAN.from, SPAN.to).map((x) => x.split("|")[0]))].sort();
const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Today's checks still open (see the open item's words). */
const open = withOpen(it, {
  "no dish (by catalog id or its vegetable) at two home meals of a day the step changed": "the fake chooser keeps a dish off a day by its name only (Jeera aloo at Tuesday lunch, Aloo matar at dinner); then Tuesday lunch set by hand to aloo gobi beside that dinner" });
describe("y-shiva QFmpZB replayed (exp.3 run)", () => {
  registerChecks(open, expect, replay, { span: SPAN,
    asks: { "feedback: Tuesday lunch and Thursday dinner swapped, bisi bele bath whole": [{ date: THU, slot: "Dinner", dish: "palak dal" }] },
    ownDish: { who: "Gowri Shankar", dish: /phulka|chapati|roti/i } });

  it("replay time", async () => {
    await replay();
    console.log(`zReplayExp3Shiva replay: ${took} ms`);
  });

  // What a reader of the replay looks at: how many meal choices fell back to code per step (live: 3 at each plan, "no answer
  // (unavailable)"), and where rajma lands at lunch.
  it("logs the fallback meal choices per step and the week's lunches", async () => {
    const r = await replay();
    console.log(fallbacks.map((f) => `${f.step}: ${f.meals.length} mealChoice.fallback${f.meals.length ? `\n  ${f.meals.join("\n  ")}` : ""}`).join("\n"));
    for (const s of r.steps.filter((x) => x.kind === "plan")) console.log(`lunches after ${s.name}:\n  ${lunches(s.after).join("\n  ")}`);
    console.log(`lunches at the end:\n  ${lunches(r.steps.at(-1)!.after).join("\n  ")}`);
    expect(fallbacks.length).toBe(r.steps.length);
  });

  // Failure: rajma on Tuesday and Wednesday lunch ("rajma twice in a row is a bit much"), then on Friday and Monday too. They
  // said "we do rajma chawal twice a week": two days of the week, never two days in a row. Counted on the week as first
  // planned whole (later swaps they asked for take rajma off).
  open("\"rajma twice a week\" is never on two days in a row and comes 2 times in the week", async () => {
    const r = await replay();
    const inRow = r.steps.flatMap((s) => { const days = rajmaDays(s.after); return days.filter((d) => days.includes(nextDay(d))).map((d) => `${s.name}: rajma on ${d} and ${nextDay(d)}`); });
    const whole = rajmaDays(r.steps.find((s) => s.name === "plan Fri-Mon")!.after);
    expect([...new Set(inRow), ...(whole.length === 2 ? [] : [`plan Fri-Mon: rajma on ${whole.length} days (${whole.join(", ")})`])]).toEqual([]);
  });
});
