// Live run y-shiva-family /tmp/sfe2e-y-q2B7S4 (30 Nov, 13:10-13:22 UTC), replayed from its read log
// (zReplayR16ShivaA.reads.fixture.json) with a fake model. Setup in five messages, Tuesday to Thursday planned; "rajma without any
// sabji" (Wednesday lunch); Friday to Monday planned; Sunday breakfast swapped for idli; Monday's breakfast set to dosa (it came
// back "Dosa, Oats porridge. Gowri Shankar: oats"). Every step is checked (zReplayR16.fixture.ts).
import { describe, expect, it } from "bun:test";
import { linesOf, type LoggedRead } from "./replay.fixture";
import { mealKey, registerChecks, runReplay, type Replay } from "./zReplayR16.fixture";
import READS from "./zReplayR16ShivaA.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child", age: 6 }, { name: "Gowri Shankar", relation: "father", age: 63, group: "elder", nicknames: [{ name: "Appa", by: "Shiva" }] }],
  "household.speaker": "Shiva" };
const RAJMA = "ok so this looks mostly good, the usual stuff we do. couple of things though - Wednesday lunch, rajma without any rice sabji? like we usually do rajma chawal but there's gotta be a sabji on the side too, some vegetable. and Thursday breakfast, matar poha is fine but Appa's fasting so that's ok, but just make sure Lakshmi knows he's not eating till evening. oh and actually, Lakshmi comes at 7:30, not 7, I should've said that earlier. but yeah otherwise this looks fine, the palak dal, bhindi, chole, that's all good. just fix the rajma one and we're sorted";
const SUNDAY = "looks good, this is pretty much what we do. Saturday lunch bisi bele bath is perfect. just one thing - Sunday breakfast, Ankita makes it quick so aloo paratha might be too much, usually she just does idli or dosa or something simple. maybe just idli? otherwise all good, the sambar, the sabzis, the chole on Thursday, yeah this works for us";
const MONDAY = "yeah monday can be dosa instead, that's fine. and about zepto and instamart - let me do that later, bit busy right now with back to back calls. just let me know what we need to order and i can add it myself";
/** The feedback reads, as the run's changes show them; a swap's dish is read off the replayed plan just before it is said. */
const FEEDBACK: Record<string, unknown[]> = { [RAJMA]: [], [SUNDAY]: [], [MONDAY]: [] };
const prefs = (r: LoggedRead) => r.lines.filter((l) => !l.startsWith("Q:")).map((l) => ({ kind: "preference", words: l.replace(/^\d+\.\s*[^:]{1,40}:\s+/, "") }));
/** The run's clock: IST (UTC 13:10 is 18:40). */
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Shiva", id);
const SPAN = { from: "2026-12-01", to: "2026-12-07" };

let once: Promise<Replay> | null = null;
const replay = () => (once ??= runReplay({ reads, feedback: FEEDBACK, household: HOUSEHOLD, start: at(18, 39) }, async ({ step, shown }) => {
  for (let i = 0; i <= 4; i++) await step(`setup ${i}`, "update", at(18, 40 + i), say(reads[i], `s${i}`));
  await step("first plan (Tue-Thu)", "plan", at(18, 45), {});
  FEEDBACK[RAJMA].push({ kind: "add", date: "2026-12-02", slot: "Lunch", add: ["bhindi sabzi"], words: "Wednesday lunch, rajma without any rice sabji? like we usually do rajma chawal but there's gotta be a sabji on the side too, some vegetable" },
    ...prefs(reads[5]));
  await step("feedback: Wednesday rajma needs a sabzi", "feedback", at(18, 46), { words: RAJMA, who: "Shiva" }, { named: [mealKey("2026-12-02", "Lunch")] });
  await step("plan Fri-Mon", "plan", at(18, 48), { from: "2026-12-04", days: 4 });
  await step("after turn 1 (background update)", "update", at(18, 49), say(reads[6], "b1"));
  const sun = shown("2026-12-06", "Breakfast")[0] ?? "Aloo paratha";
  FEEDBACK[SUNDAY].push({ kind: "swap", date: "2026-12-06", slot: "Breakfast", dish: sun, to: ["idli"], words: "Sunday breakfast, Ankita makes it quick so aloo paratha might be too much, usually she just does idli or dosa or something simple. maybe just idli?" },
    ...prefs(reads[7]));
  await step("feedback: Sunday breakfast just idli", "feedback", at(18, 50), { words: SUNDAY, who: "Shiva" }, { named: [mealKey("2026-12-06", "Breakfast")] });
  await step("after turn 2 (background update)", "update", at(18, 50), say(reads[8], "b2"));
  FEEDBACK[MONDAY].push(...prefs(reads[9]));
  await step("feedback: Monday breakfast dosa", "feedback", at(18, 51), { words: MONDAY, who: "Shiva" }, { named: [mealKey("2026-12-07", "Breakfast")] });
}));
describe("y-shiva q2B7S4 replayed (round 16 checks)", () => {
  registerChecks(it, expect, replay, { span: SPAN,
    asks: { "feedback: Wednesday rajma needs a sabzi": [{ date: "2026-12-02", slot: "Lunch", dish: "sabzi" }],
      "feedback: Sunday breakfast just idli": [{ date: "2026-12-06", slot: "Breakfast", dish: "idli" }],
      "feedback: Monday breakfast dosa": [{ date: "2026-12-07", slot: "Breakfast", dish: "dosa" }] },
    ownDish: { who: "Gowri Shankar", dish: /phulka|chapati|roti/i },
    atMost: [{ dish: /curd rice/i, max: 3 }],
    atLeast: [{ dish: /rajma/i, n: 2, ...SPAN, why: "rajma chawal maybe twice a week" }] });
});
