// Live run x-owner-family /tmp/sfe2e-x-7qHga5 (30 Nov, 05:52-06:04 UTC), replayed from its read log
// (zReplayR16Owner.reads.fixture.json) with a fake model. Setup in six messages, Tuesday to Thursday planned; Kritika's Wednesday
// bread omelette made simpler (eggs with roti); the khichdi answer; Friday to Monday planned; Sunday lunch's paneer bhurji swapped
// and Monday breakfast made lighter (Sunday dinner "couldn't change yet"); Sunday dinner set to a brinjal sabzi. The parents stay
// 4 to 13 Dec and eat no eggs. Every step is checked (zReplayR16.fixture.ts).
import { describe, expect, it } from "bun:test";
import { linesOf, type FeedbackAnswers, type LoggedRead } from "./replay.fixture";
import { mealKey, registerChecks, runReplay, type Replay } from "./zReplayR16.fixture";
import READS from "./zReplayR16Owner.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Kritika", relation: "wife", group: "adult" },
  { name: "Evani", relation: "daughter", group: "child", age: 5 }], "household.speaker": "Yogesh" };
const OMELETTE = "looks good yaar, this works. just one thing—wednesday breakfast, the bread omelette for Kritika is a bit heavy for morning no? maybe just the eggs with roti or something simpler. otherwise fine, the mix of roti sabzi and dal looks right, protein's there. oh and just so you know, my parents are coming next Friday for 10 days, so we'll need to drop the eggs from the plan once they're here. let me know when you have the full week sorted and we can figure that out then";
const SUNDAY = "hmm friday to monday looks ok mostly, but sunday lunch—paneer bhurji is good but it's a bit rich no? and we're having aloo bhaji at dinner same day, so two potato dishes back to back feels repetitive. maybe swap one of them? also monday breakfast has both bhindi and idli, that's quite a bit for morning when the cook's rushing. could just be roti bhindi or just idli with something light?\n\noh and just confirming—once my parents arrive next friday, we drop all eggs from breakfast and dinner right? so no boiled eggs, no omelettes, nothing. they're staying 10 days so that's a good chunk of the month to plan around";
const BRINJAL = "ok so sunday dinner instead of aloo bhaji, maybe just roti and a different sabzi, like brinjal or something, keeps it lighter. and uttapam or dosa, we usually have it with a sabzi on the side, maybe some chutney, keeps it simple. oh and shopping—yeah Zepto, BigBasket, Blinkit, Swiggy Instamart, and the local market, that's it. Kritika handles most of it, she knows what to order from where. oh and one more thing—my parents are coming next friday, so from the 4th to the 13th no eggs at all, you got it right. after that we're back to normal. so yeah that's everything";
/** A read's family lines as words to keep (the edit read's `remember`). */
const remember = (r: LoggedRead) => r.lines.filter((l) => !l.startsWith("Q:")).map((l) => ({ words: l.replace(/^\d+\.\s*[^:]{1,40}:\s+/, "") }));
/** A meal of the edit read's input, by its id. */
const mealIn = (u: any, id: string): { dishes: string[]; own?: Record<string, string[]> } => u.meals.find((m: any) => m.id === id) ?? { dishes: [] };
/** A candidate of a meal's slot of kind Sabzi, made of nothing `not` matches and of no first word another meal that day holds. */
const freshSabzi = (u: any, id: string, not: RegExp) => {
  const [date, slot] = id.split("|"), sameDay = u.meals.filter((m: any) => m.id.startsWith(`${date}|`)).flatMap((m: any) => m.dishes).join(" ").toLowerCase();
  return (u.candidates[slot] ?? []).find((c: any) => c.kind === "Sabzi" && !not.test(c.dish) && !sameDay.includes(c.dish.toLowerCase().split(" ")[0]))?.dish ?? "Lauki sabzi";
};
const WED_BREAKFAST = "2026-12-02|Breakfast", SUN_LUNCH = "2026-12-06|Lunch", SUN_DINNER = "2026-12-06|Dinner", MON_BREAKFAST = "2026-12-07|Breakfast";
type Ask = { date: string; slot: string; dish: string };
/** Kritika's Wednesday breakfast change, asked only when the replayed plan gave her an omelette there (the run did). */
const wednesdayAsks: Ask[] = [];
/** The Sunday and Monday changes asked, as far as the replayed plan holds what they are about (the run's plan did). */
const sundayAsks: Ask[] = [];
/** The edit read's answers, as the run's changes show them; a plate is built from the plan as the read sees it then. */
const FEEDBACK: FeedbackAnswers = {
  [OMELETTE]: (u) => {
    const wed = mealIn(u, WED_BREAKFAST), words = "wednesday breakfast, the bread omelette for Kritika is a bit heavy for morning no? maybe just the eggs with roti or something simpler";
    const eggs = (u.candidates.Breakfast ?? []).find((c: any) => /^boiled eggs?$/i.test(c.dish))?.dish ?? "Eggs";
    if (!Object.values(wed.own ?? {}).flat().some((x) => /omelet/i.test(x)))
      return { edits: [], remember: remember(reads[6]), no_change: [{ words, reason: `Kritika has no omelette on Wednesday: breakfast is ${wed.dishes.join(", ")}` }] };
    wednesdayAsks.push({ date: "2026-12-02", slot: "Breakfast", dish: "roti" });
    return { edits: [{ meal: WED_BREAKFAST, dishes: wed.dishes, own: [{ who: "Kritika", dishes: [eggs, "Roti"] }], why: "Eggs with roti for Kritika, simpler", words }],
      remember: remember(reads[6]), no_change: [] };
  },
  [SUNDAY]: (u) => {
    const edits: Record<string, unknown>[] = [], lunch = mealIn(u, SUN_LUNCH).dishes, breakfast = mealIn(u, MON_BREAKFAST).dishes;
    const rich = lunch.find((x) => /paneer/i.test(x));
    if (rich) {
      edits.push({ meal: SUN_LUNCH, dishes: lunch.map((x) => (x === rich ? freshSabzi(u, SUN_LUNCH, /paneer|aloo/i) : x)), why: "A lighter sabzi in place of the paneer bhurji",
        words: "sunday lunch—paneer bhurji is good but it's a bit rich no? and we're having aloo bhaji at dinner same day, so two potato dishes back to back feels repetitive. maybe swap one of them?" });
      sundayAsks.push({ date: "2026-12-06", slot: "Lunch", dish: "roti" });
    }
    const bhindi = breakfast.find((x) => /bhindi/i.test(x));
    if (bhindi && breakfast.length > 2) {
      edits.push({ meal: MON_BREAKFAST, dishes: ["Roti", bhindi], why: "Just roti and bhindi",
        words: "monday breakfast has both bhindi and idli, that's quite a bit for morning when the cook's rushing. could just be roti bhindi or just idli with something light?" });
      sundayAsks.push({ date: "2026-12-07", slot: "Breakfast", dish: "bhindi" });
    }
    return { edits, remember: remember(reads[9]), no_change: [] };
  },
  [BRINJAL]: (u) => {
    const brinjal = (u.candidates.Dinner ?? []).find((c: any) => /brinjal|baingan/i.test(c.dish))?.dish ?? "Brinjal sabzi";
    return { edits: [{ meal: SUN_DINNER, dishes: ["Roti", brinjal], why: "Brinjal in place of aloo bhaji, lighter",
      words: "sunday dinner instead of aloo bhaji, maybe just roti and a different sabzi, like brinjal or something, keeps it lighter" }], remember: remember(reads[12]), no_change: [] };
  },
};
/** The run's clock: IST (UTC 05:54 is 11:24). */
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Yogesh", id);
const SPAN = { from: "2026-12-01", to: "2026-12-07" };
const STAY = { from: "2026-12-04", to: "2026-12-13" };
let once: Promise<Replay> | null = null;
const replay = () => (once ??= runReplay({ reads, feedback: FEEDBACK, household: HOUSEHOLD, start: at(11, 23) }, async ({ step }) => {
  for (let i = 0; i <= 5; i++) await step(`setup ${i}`, "update", at(11, 24 + i), say(reads[i], `s${i}`));
  await step("first plan (Tue-Thu)", "plan", at(11, 28), {});
  await step("feedback: Kritika's Wednesday breakfast simpler", "feedback", at(11, 29), { words: OMELETTE, who: "Yogesh" }, { named: [mealKey("2026-12-02", "Breakfast")] });
  await step("after turn 1 (background update)", "update", at(11, 29), say(reads[7], "b1"));
  await step("khichdi answer", "update", at(11, 29), say(reads[8], "u8"));
  await step("plan Fri-Mon", "plan", at(11, 30), { from: "2026-12-04", days: 4 });
  await step("feedback: Sunday lunch, Monday breakfast lighter", "feedback", at(11, 31), { words: SUNDAY, who: "Yogesh" },
    { named: [mealKey("2026-12-06", "Lunch"), mealKey("2026-12-06", "Dinner"), mealKey("2026-12-07", "Breakfast")] });
  await step("after turn 2 (background update)", "update", at(11, 31), say(reads[10], "b2"));
  await step("answers: Sunday dinner, dosa plate, shops, the stay", "update", at(11, 32), say(reads[11], "u11"));
  await step("feedback: Sunday dinner brinjal", "feedback", at(11, 32), { words: BRINJAL, who: "Yogesh" }, { named: [mealKey("2026-12-06", "Dinner")] });
}));
describe("x-owner 7qHga5 replayed (round 16 checks)", () => {
  registerChecks(it, expect, replay, { span: SPAN,
    asks: { "feedback: Kritika's Wednesday breakfast simpler": wednesdayAsks,
      "feedback: Sunday lunch, Monday breakfast lighter": sundayAsks,
      "answers: Sunday dinner, dosa plate, shops, the stay": [{ date: "2026-12-06", slot: "Dinner", dish: "brinjal" }],
      "feedback: Sunday dinner brinjal": [{ date: "2026-12-06", slot: "Dinner", dish: "brinjal" }] },
    atMost: [{ dish: /curd rice/i, max: 3 }],
    atLeast: [{ dish: /dosa|uttapam/i, n: 1, ...SPAN, why: "uttapam or dosa every week" }] });

  it("no eggs at any meal 4 to 13 Dec, own dishes too (the parents' stay: \"no eggs at all\")", async () => {
    const r = await replay();
    const eggs = r.steps.flatMap((s) => s.after.filter((d) => d.date && d.date >= STAY.from && d.date <= STAY.to && !d.skip)
      .flatMap((d) => d.dishes.filter((x) => /egg|omelet|anda|half fry/i.test(x.dish)).map((x) => `${s.name}: ${mealKey(d.date!, d.slot)} ${x.dish}${x.for_people.length ? ` (${x.for_people.join("+")})` : ""}`)));
    expect([...new Set(eggs)]).toEqual([]);
  });
});
