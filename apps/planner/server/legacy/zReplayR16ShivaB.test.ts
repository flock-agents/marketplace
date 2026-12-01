// Live run y-shiva-family /tmp/sfe2e-y-WpXUSk (30 Nov, 12:33-12:48 UTC), replayed from its read log
// (zReplayR16ShivaB.reads.fixture.json) with a fake model. Setup in five messages, Tuesday to Thursday planned; "make Appa's moong
// dal light" (no meal change); khichdi answered, Friday to Monday planned; "palak paneer? no paneer at home" (Friday dinner
// re-planned, methi matar malai now Friday and Monday); "swap monday's, do rajma chawal instead": an update that set Monday dinner
// to "Rajma, Steamed rice, Rice" and a feedback that changed nothing, then two more feedbacks the Butler sent (Monday lunch got
// the rajma, then put back); the Butler asked which meal, and "monday dinner should be rajma chawal" set it again. Every step is
// checked (zReplayR16.fixture.ts).
import { describe, expect, it } from "bun:test";
import { linesOf, type FeedbackAnswers, type LoggedRead } from "./replay.fixture";
import { mealKey, registerChecks, runReplay, type Replay } from "./zReplayR16.fixture";
import READS from "./zReplayR16ShivaB.reads.fixture.json";

/** The read now says whether a line replies to the plan just sent: "rest looks fine" does (the model's judgement, given here). */
const reads = (READS as LoggedRead[]).map((r, i) => (i === 5 ? { ...r, answer: { ...r.answer, plan_reply: { reply: "ok", quote: "rest looks fine, the usual stuff we do" } } } : r));
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child", age: 6 }, { name: "Gowri Shankar", relation: "father", age: 63, group: "elder", nicknames: [{ name: "Appa", by: "Shiva" }] }],
  "household.speaker": "Shiva" };
const MOONG = "looks good mostly, but just one thing - thursday dinner for appa, moong dal is fine but make sure it's really light and not too salty. and actually can you double-check the nut thing for agastya's tiffin? the school is strict about it so better safe. rest looks fine, the usual stuff we do";
const PANEER = "wait, palak paneer? we don't have paneer at home, it's all vegetarian but no paneer. and friday lunch looks good but just make sure the bhindi is cooked well, agastya doesn't like it too slimy lol. rest looks fine actually, the rajma twice a week is in there somewhere right? oh and sunday dinner chole is good but make sure it's not too spicy for appa";
const MONDAY = "yeah swap monday's, do rajma chawal instead. and we use zepto mainly, instamart if something's not there. oh and country delight milk every morning, 1 litre";
/** The Butler's own two follow-up feedbacks in that turn (their words as the run's changes quote them). */
const MONDAY_SHORT = "yeah swap monday's, do rajma chawal instead";
const LUNCH_BACK = "Monday lunch: take the rajma off, back to the usual rice, sambar, sabji and curd.";
/** A read's family lines as words to keep (the edit read's `remember`). */
const remember = (r: LoggedRead) => r.lines.filter((l) => !l.startsWith("Q:")).map((l) => ({ words: l.replace(/^\d+\.\s*[^:]{1,40}:\s+/, "") }));
/** A meal's family dishes as the edit read sees it. */
const dishesAt = (u: any, id: string): string[] => u.meals.find((m: any) => m.id === id)?.dishes ?? [];
/** The first candidate of a meal's slot that `want` matches. */
const candidate = (u: any, slot: string, want: (c: { dish: string; kind: string; sub: string }) => boolean, fallback: string): string =>
  (u.candidates[slot] ?? []).find(want)?.dish ?? fallback;
type Ask = { date: string; slot: string; dish: string };
/** Friday dinner's change, asked only when the replayed plan put paneer there (the run did; a replay may plan without it). */
const fridayAsks: Ask[] = [];
/** The edit read's answers, as the run's changes show them; a plate is built from the plan as the read sees it then. The
 *  first Monday feedback read nothing (no change, nothing to keep in the run); the Butler's short one asks for what Monday
 *  dinner already is (rajma and chawal); the Butler's last one takes rajma off Monday lunch, or says it has none. */
const FEEDBACK: FeedbackAnswers = {
  [MOONG]: { edits: [], remember: remember(reads[5]), no_change: [] },
  [PANEER]: (u) => {
    const dinner = dishesAt(u, "2026-12-04|Dinner"), paneer = dinner.find((x) => /paneer/i.test(x));
    if (!paneer) return { edits: [], remember: remember(reads[8]), no_change: [] };
    const other = candidate(u, "Dinner", (c) => !/paneer/i.test(c.dish) && !dinner.includes(c.dish) && /Sabzi|Dal/.test(c.kind), "Aloo gobi");
    fridayAsks.push({ date: "2026-12-04", slot: "Dinner", dish: "chapati" });
    return { edits: [{ meal: "2026-12-04|Dinner", dishes: dinner.map((x) => (x === paneer ? other : x)), why: "No paneer at home", words: "wait, palak paneer? we don't have paneer at home" }],
      remember: remember(reads[8]), no_change: [] };
  },
  [MONDAY_SHORT]: (u) => {
    const dinner = dishesAt(u, "2026-12-07|Dinner");
    return { edits: [{ meal: "2026-12-07|Dinner", dishes: dinner.some((x) => /rajma/i.test(x)) ? dinner : ["Rajma", "Chawal"], why: "Rajma chawal", words: MONDAY_SHORT }],
      remember: [], no_change: [] };
  },
  [LUNCH_BACK]: (u) => {
    const lunch = dishesAt(u, "2026-12-07|Lunch");
    if (!lunch.some((x) => /rajma/i.test(x))) return { edits: [], remember: [], no_change: [{ words: LUNCH_BACK, reason: `Monday lunch has no rajma: ${lunch.join(", ")}` }] };
    const plate = lunch.map((x) => (/rajma/i.test(x) ? candidate(u, "Lunch", (c) => c.sub === "Sambar", "Sambar") : x));
    return { edits: [{ meal: "2026-12-07|Lunch", dishes: plate, why: "Back to the usual lunch", words: LUNCH_BACK }], remember: [], no_change: [] };
  },
};
/** The run's clock: IST (UTC 12:35 is 18:05). */
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Shiva", id);
const SPAN = { from: "2026-12-01", to: "2026-12-07" };
const MON_LUNCH = mealKey("2026-12-07", "Lunch"), MON_DINNER = mealKey("2026-12-07", "Dinner");

let once: Promise<Replay> | null = null;
const replay = () => (once ??= runReplay({ reads, feedback: FEEDBACK, household: HOUSEHOLD, start: at(18, 4) }, async ({ step }) => {
  for (let i = 0; i <= 4; i++) await step(`setup ${i}`, "update", at(18, 5 + i), say(reads[i], `s${i}`));
  await step("first plan (Tue-Thu)", "plan", at(18, 10), {});
  await step("feedback: Appa's Thursday moong dal light", "feedback", at(18, 10), { words: MOONG, who: "Shiva" }, { named: [] });
  await step("after turn 1 (background update)", "update", at(18, 11), say(reads[6], "b1"));
  await step("khichdi is the whole lunch", "update", at(18, 11), say(reads[7], "u7"));
  await step("plan Fri-Mon", "plan", at(18, 12), { from: "2026-12-04", days: 4 });
  await step("feedback: no paneer (Friday dinner)", "feedback", at(18, 13), { words: PANEER, who: "Shiva" }, { named: [mealKey("2026-12-04", "Dinner")] });
  await step("after turn 2 (background update)", "update", at(18, 13), say(reads[9], "b2"));
  // The run sent this message to feedback and update at once: its feedback read found nothing (no change), its update read set
  // Monday dinner. Replayed update first so the logged read lands on the update, then the feedback that changes nothing.
  await step("update: Monday dinner rajma chawal", "update", at(18, 14), say(reads[10], "u10"), { named: [MON_DINNER] });
  await step("feedback: swap monday's for rajma chawal", "feedback", at(18, 14), { words: MONDAY, who: "Shiva" }, { named: [MON_DINNER] });
  await step("feedback (Butler): swap monday's", "feedback", at(18, 15), { words: MONDAY_SHORT, who: "Shiva" }, { named: [MON_DINNER] });
  await step("feedback (Butler): Monday lunch back, dinner rajma chawal", "feedback", at(18, 16), { words: LUNCH_BACK, who: "Shiva" }, { named: [MON_LUNCH, MON_DINNER] });
  await step("update: monday dinner should be rajma chawal", "update", at(18, 17), say(reads[11], "u11"), { named: [MON_DINNER] });
}));
describe("y-shiva WpXUSk replayed (round 16 checks)", () => {
  registerChecks(it, expect, replay, { span: SPAN,
    asks: { "feedback: no paneer (Friday dinner)": fridayAsks,
      "update: Monday dinner rajma chawal": [{ date: "2026-12-07", slot: "Dinner", dish: "rajma" }],
      "feedback (Butler): Monday lunch back, dinner rajma chawal": [{ date: "2026-12-07", slot: "Lunch", dish: "sambar" }],
      "update: monday dinner should be rajma chawal": [{ date: "2026-12-07", slot: "Dinner", dish: "rajma" }] },
    ownDish: { who: "Gowri Shankar", dish: /phulka|chapati|roti/i },
    atMost: [{ dish: /curd rice/i, max: 3 }],
    atLeast: [{ dish: /rajma/i, n: 2, ...SPAN, why: "the rajma twice a week is in there somewhere right?" }] });
  it("no paneer anywhere once they said there is none at home", async () => {
    const r = await replay();
    const from = r.steps.findIndex((s) => s.name === "feedback: no paneer (Friday dinner)");
    const paneer = r.steps.slice(from).flatMap((s) => s.after.filter((d) => d.date && d.date >= SPAN.from && d.date <= SPAN.to && d.dishes.some((x) => /paneer/i.test(x.dish)))
      .map((d) => `${s.name}: ${mealKey(d.date!, d.slot)} ${d.dishes.map((x) => x.dish).join(", ")}`));
    expect([...new Set(paneer)]).toEqual([]);
  });
  it("Monday ends with rajma chawal at dinner (no methi matar malai) and its usual lunch without rajma", async () => {
    const r = await replay();
    const week = r.week("2026-12-07", "2026-12-07"), dishes = (slot: string) => week.find((d) => d.slot === slot)?.dishes.filter((x) => !x.for_people.length).map((x) => x.dish) ?? [];
    expect({ dinner: dishes("Dinner").some((x) => /rajma/i.test(x)) && !dishes("Dinner").some((x) => /methi matar/i.test(x)), lunchRajma: dishes("Lunch").some((x) => /rajma/i.test(x)) })
      .toEqual({ dinner: true, lunchRajma: false });
  });
});
