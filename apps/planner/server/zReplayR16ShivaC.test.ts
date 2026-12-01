// Live run y-shiva-family /tmp/sfe2e-y-AwsZhi (30 Nov, 11:30-11:44 UTC), replayed from its read log
// (zReplayR16ShivaC.reads.fixture.json) with a fake model. Setup in seven messages, Tuesday to Thursday planned; "Tuesday looks
// like a lot of work, 3h50 ... maybe skip the bhindi" (asked back, not changed); "for Tuesday just do rice sambar and maybe aloo
// gobi" (aloo gobi then on Tuesday and Wednesday); Friday to Monday planned; Wednesday's aloo gobi swapped for bhindi and Friday
// "looks heavy again, 3h35" (not changed); "for Friday just do rice sambar and aloo gobi, that's it" (still "about 3h20").
// Every step is checked (zReplayR16.fixture.ts), with this home's own "that's it" plates.
import { describe, expect, it } from "bun:test";
import { linesOf, type FeedbackAnswers, type LoggedRead } from "./replay.fixture";
import { mealKey, registerChecks, runReplay, type Replay } from "./zReplayR16.fixture";
import READS from "./zReplayR16ShivaC.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child", age: 6 }, { name: "Gowri Shankar", relation: "father", age: 63, group: "elder", nicknames: [{ name: "Appa", by: "Shiva" }] }],
  "household.speaker": "Shiva" };
const TUESDAY_HEAVY = "looks good mostly, but one thing - Lakshmi comes at 7:30 actually, not 7. and Tuesday looks like a lot of work, 3h50 is too much for her in the morning. can we simplify that? maybe skip the bhindi or something";
const TUESDAY_PLATE = "so for Tuesday just do like rice sambar and maybe aloo gobi or something, skip the bhindi, that's simpler. and bisi bele bath is a full lunch on its own, like that's enough, we don't need anything else with it. oh and just to confirm, Lakshmi comes at 7:30 in the morning and then 6 in the evening, yeah that's the timing";
const WEDNESDAY_FRIDAY = "yeah swap Wednesday's aloo gobi for something else, maybe bhindi or a different sabji. and Friday looks heavy again, 3h35 is a lot. can we do something simpler? like just rice sambar and one sabji, skip the shimla mirch maybe";
const FRIDAY_PLATE = "so for Friday just do rice sambar and aloo gobi, that's it, simple. and nah don't connect Zepto yet, I'll sort that later, Ankita usually handles it anyway so let me check with her first. but yeah the plan looks good now, thanks";
const familyWords = (r: LoggedRead) => r.lines.filter((l) => !l.startsWith("Q:")).map((l) => l.replace(/^\d+\.\s*[^:]{1,40}:\s+/, ""));
/** A read's family lines as words to keep (the edit read's `remember`). */
const remember = (r: LoggedRead) => familyWords(r).map((words) => ({ words }));
/** A meal's family dishes as the edit read sees it. */
const dishesAt = (u: any, id: string): string[] => u.meals.find((m: any) => m.id === id)?.dishes ?? [];
/** A meal's rice and sambar as planned, with `sabzi`: the plate said as "just rice sambar and ...". */
const riceSambar = (u: any, id: string, sabzi: string) => {
  const plate = dishesAt(u, id);
  return [plate.find((x) => /rice/i.test(x)) ?? "Steamed rice", plate.find((x) => /sambar/i.test(x)) ?? "Sambar", sabzi];
};
/** A sabzi candidate of a meal's slot whose first word no other meal of that day holds. */
const freshSabzi = (u: any, id: string, not: RegExp) => {
  const [date, slot] = id.split("|"), sameDay = u.meals.filter((m: any) => m.id.startsWith(`${date}|`)).flatMap((m: any) => m.dishes).join(" ").toLowerCase();
  return (u.candidates[slot] ?? []).find((c: any) => c.kind === "Sabzi" && !not.test(c.dish) && !sameDay.includes(c.dish.toLowerCase().split(" ")[0]))?.dish ?? "Aloo gobi";
};
const TUE = "2026-12-01|Lunch", WED = "2026-12-02|Lunch", FRI = "2026-12-04|Lunch";
/** The edit read's answers, as the run's changes show them; a plate is built from the plan as the read sees it then. */
const FEEDBACK: FeedbackAnswers = {
  [TUESDAY_HEAVY]: (u) => {
    const lunch = dishesAt(u, TUE), words = "Tuesday looks like a lot of work, 3h50 is too much for her in the morning. can we simplify that? maybe skip the bhindi or something";
    return lunch.some((x) => /bhindi/i.test(x))
      ? { edits: [{ meal: TUE, dishes: lunch.filter((x) => !/bhindi/i.test(x)), why: "Without the bhindi, less work", words }], remember: remember(reads[7]), no_change: [] }
      : { edits: [], remember: remember(reads[7]), no_change: [{ words, reason: `Tuesday lunch is light already: ${lunch.join(", ")}` }] };
  },
  [TUESDAY_PLATE]: (u) => ({ edits: [{ meal: TUE, dishes: riceSambar(u, TUE, "Aloo gobi"), why: "Just rice, sambar and aloo gobi", words: familyWords(reads[9])[0] }],
    remember: remember(reads[9]).slice(1), no_change: [] }),
  [WEDNESDAY_FRIDAY]: (u) => ({ edits: [
    { meal: WED, dishes: dishesAt(u, WED).map((x) => (/aloo gobi/i.test(x) ? "Bhindi" : x)), why: "Bhindi in place of aloo gobi",
      words: "yeah swap Wednesday's aloo gobi for something else, maybe bhindi or a different sabji" },
    { meal: FRI, dishes: riceSambar(u, FRI, freshSabzi(u, FRI, /shimla/i)), why: "Just rice, sambar and one sabzi",
      words: "Friday looks heavy again, 3h35 is a lot. can we do something simpler? like just rice sambar and one sabji, skip the shimla mirch maybe" }],
  remember: [], no_change: [] }),
  [FRIDAY_PLATE]: (u) => ({ edits: [{ meal: FRI, dishes: riceSambar(u, FRI, "Aloo gobi"), why: "Just rice, sambar and aloo gobi", words: "so for Friday just do rice sambar and aloo gobi, that's it, simple." }],
    remember: remember(reads[12]), no_change: [{ words: "but yeah the plan looks good now, thanks", reason: "" }] }),
};
/** The run's clock: IST (UTC 11:31 is 17:01). */
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Shiva", id);
const SPAN = { from: "2026-12-01", to: "2026-12-07" };
const SETUP_MINUTES = [1, 2, 2, 3, 4, 5, 6];

let once: Promise<Replay> | null = null;
const replay = () => (once ??= runReplay({ reads, feedback: FEEDBACK, household: HOUSEHOLD, start: at(17, 0) }, async ({ step }) => {
  for (const [i, m] of SETUP_MINUTES.entries()) await step(`setup ${i}`, "update", at(17, m), say(reads[i], `s${i}`));
  await step("first plan (Tue-Thu)", "plan", at(17, 6), {});
  await step("feedback: Tuesday lunch too much work", "feedback", at(17, 7), { words: TUESDAY_HEAVY, who: "Shiva" }, { named: [mealKey("2026-12-01", "Lunch")] });
  await step("after turn 1 (background update)", "update", at(17, 7), say(reads[8], "b1"));
  await step("feedback: Tuesday just rice sambar aloo gobi", "feedback", at(17, 8), { words: TUESDAY_PLATE, who: "Shiva" }, { named: [mealKey("2026-12-01", "Lunch")] });
  await step("plan Fri-Mon", "plan", at(17, 9), { from: "2026-12-04", days: 4 });
  await step("after turn 2 (background update)", "update", at(17, 9), say(reads[10], "b2"));
  await step("feedback: Wednesday bhindi, Friday simpler", "feedback", at(17, 10), { words: WEDNESDAY_FRIDAY, who: "Shiva" },
    { named: [mealKey("2026-12-02", "Lunch"), mealKey("2026-12-04", "Lunch")] });
  await step("after turn 3 (background update)", "update", at(17, 10), say(reads[11], "b3"));
  await step("feedback: Friday rice sambar aloo gobi, that's it", "feedback", at(17, 11), { words: FRIDAY_PLATE, who: "Shiva" }, { named: [mealKey("2026-12-04", "Lunch")] });
  await step("after turn 4 (background update)", "update", at(17, 12), say(reads[13], "b4"));
}));

/** The family's dishes at a meal of the final plan (their own dishes aside). */
const familyAt = (r: Replay, date: string, slot: string) =>
  (r.week(date, date).find((d) => d.slot === slot)?.dishes ?? []).filter((x) => !x.for_people.length).map((x) => x.dish);

describe("y-shiva AwsZhi replayed (round 16 checks)", () => {
  registerChecks(it, expect, replay, { span: SPAN,
    asks: { "feedback: Tuesday lunch too much work": [{ date: "2026-12-01", slot: "Lunch", dish: "rice" }],
      "feedback: Tuesday just rice sambar aloo gobi": [{ date: "2026-12-01", slot: "Lunch", dish: "aloo gobi" }],
      "feedback: Wednesday bhindi, Friday simpler": [{ date: "2026-12-02", slot: "Lunch", dish: "bhindi" }, { date: "2026-12-04", slot: "Lunch", dish: "sambar" }],
      "feedback: Friday rice sambar aloo gobi, that's it": [{ date: "2026-12-04", slot: "Lunch", dish: "aloo gobi" }] },
    ownDish: { who: "Gowri Shankar", dish: /phulka|chapati|roti/i },
    atMost: [{ dish: /curd rice/i, max: 3 }] });
  it("the plates said as \"just\" stay as said: Tuesday and Friday lunch rice, sambar and aloo gobi only, bisi bele bath on its own", async () => {
    const r = await replay();
    const exactly = (date: string, want: RegExp[]) => {
      const got = familyAt(r, date, "Lunch");
      return got.length === want.length && want.every((w) => got.some((d) => w.test(d))) ? [] : [`${date} Lunch: [${got.join(", ")}]`];
    };
    const plate = [/rice/i, /sambar/i, /aloo gobi/i];
    const sat = familyAt(r, "2026-12-05", "Lunch");
    const bisiAlone = sat.some((d) => /bisi bele/i.test(d)) && sat.length > 1 ? [`2026-12-05 Lunch: [${sat.join(", ")}]`] : [];
    expect([...exactly("2026-12-01", plate), ...exactly("2026-12-04", plate), ...bisiAlone]).toEqual([]);
  });
});
