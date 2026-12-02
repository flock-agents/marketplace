// Live run y-shiva-family exp.2 (30 Nov, planner 4.6.0-exp.2), replayed from its read log (yShivaRun15b.reads.fixture.json)
// with a fake model. What went wrong: one swap asked ("Saturday lunch, we usually do bisi bele bath") re-planned ten other
// meals of the week, the next turn five more; Thursday's idli and Saturday's bisi bele bath, as asked, were never shown;
// "that's it" for Saturday was refused (the meal was theirs already), so a curd stayed beside it.
// Round 16 (owner): after a family edit or answer only the meal they asked about changes, and a meal that edit made fail or fall
// below its bar; a meal already sent that still passes stays exactly as it is. Every change they asked for is in the message.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { changedMeals, loopsOf } from "./makePlan";
import { linesOf, replayModel, stepProblems, type FeedbackAnswers, type LoggedRead } from "./replay.fixture";
import { listSlotDays, type SlotDay } from "./slotStore";
import { scorePlan } from "./score/scorePlan";
import READS from "./yShivaRun15b.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child", age: 6 }, { name: "Gowri Shankar", relation: "father", age: 63, group: "elder" }], "household.speaker": "Shiva" };
const THURSDAY = "looks good mostly, but actually Lakshmi comes at 7:30, not 7. and one thing - Wednesday lunch is rajma right, we do that twice a week so that's fine. but can we swap Thursday breakfast? matar poha is ok but Agastya prefers idli or dosa in the morning. oh and just checking - the tiffin portions for Agastya, Lakshmi knows to keep it smaller right, not the full adult amount";
const SATURDAY = "looks good, Friday to Monday looks fine. just one thing - Saturday lunch, we usually do bisi bele bath on Saturday not the sambar and bhindi, can we swap that? otherwise it's all good";
const THATS_IT = "yeah bisi bele bath is the main thing for Saturday lunch, that's it really. and about Zepto - later on the sign in, I'll do that when I have time. for now just remind us when we need to order, that's enough";
/** The edit read's answers, as the run's changes show them: Thursday breakfast set to idli (the cook's time and the box's
 *  portion kept through update), Saturday lunch set to bisi bele bath with its curd, then to bisi bele bath alone. */
const FEEDBACK: FeedbackAnswers = {
  [THURSDAY]: { edits: [{ meal: "2026-12-03|Breakfast", dishes: ["Idli"], why: "Idli, Agastya likes it better",
    words: "can we swap Thursday breakfast? matar poha is ok but Agastya prefers idli or dosa in the morning" }],
  remember: [{ words: "actually Lakshmi comes at 7:30, not 7." }, { words: "the tiffin portions for Agastya, Lakshmi knows to keep it smaller right, not the full adult amount" }], no_change: [] },
  [SATURDAY]: (u) => {
    const lunch: string[] = u.meals.find((m: any) => m.id === "2026-12-05|Lunch")?.dishes ?? [];
    return { edits: [{ meal: "2026-12-05|Lunch", dishes: ["Bisi bele bath", ...lunch.filter((x) => /curd/i.test(x))], why: "Bisi bele bath, as on every Saturday",
      words: "Saturday lunch, we usually do bisi bele bath on Saturday not the sambar and bhindi, can we swap that?" }], remember: [], no_change: [] };
  },
  [THATS_IT]: { edits: [{ meal: "2026-12-05|Lunch", dishes: ["Bisi bele bath"], why: "Just bisi bele bath", words: "yeah bisi bele bath is the main thing for Saturday lunch, that's it really." }],
    remember: [{ words: "about Zepto - later on the sign in, I'll do that when I have time. for now just remind us when we need to order, that's enough" }], no_change: [] },
};
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const day = (k: { kit: { db: any } }, date: string, slot: string) => listSlotDays(k.kit.db, { from: date, to: date }).find((d) => d.slot === slot);
const shown = (d: SlotDay | undefined) => (d?.dishes ?? []).filter((x) => !x.for_people.length).map((x) => x.dish);

describe("run exp.2 replayed: a family's edit changes only what it is about", () => {
  it("one swap asked changes that meal (and only meals it made fail), every asked change is said, and \"that's it\" is kept", async () => {
    let now = at(15, 44);
    const f = replayModel(reads, FEEDBACK);
    const k = await boot({ model: f.model, now: () => now(), household: async () => HOUSEHOLD });
    for (let i = 0; i <= 4; i++) { now = at(15, 46 + i); await k.op("update", linesOf(reads[i], "Shiva", `s${i}`)); }
    now = at(15, 50);
    expect((await k.op("plan", {})).ok).toBe(true);
    const step = async (when: () => Date, run: () => Promise<any>) => {
      now = when;
      const before = listSlotDays(k.kit.db, {}), runsBefore = loopsOf(k.kit.db).length;
      const wrongBefore = new Set(scorePlan(k.kit.db, { from: "2026-11-30", to: "2026-12-07" }, { today: "2026-11-30" }).meals.filter((m) => m.gates.some((g) => !g.ok)).map((m) => `${m.date}|${m.slot.toLowerCase()}`));
      const r = await run();
      const after = scorePlan(k.kit.db, { from: "2026-11-30", to: "2026-12-07" }, { today: "2026-11-30" }).meals;
      const madeWrong = new Set(after.filter((m) => m.gates.some((g) => !g.ok) && !wrongBefore.has(`${m.date}|${m.slot.toLowerCase()}`)).map((m) => `${m.date}|${m.slot.toLowerCase()}`));
      return { r, changed: [...changedMeals(before, listSlotDays(k.kit.db, {}))], madeWrong, problems: stepProblems(k.kit.db, { runsBefore, before, message: r?.message, household: HOUSEHOLD }) };
    };
    // Thursday breakfast swapped for idli, the cook's time corrected, a question about the box's portion.
    const thu = await step(at(15, 51), () => k.op("feedback", { words: THURSDAY, who: "Shiva" }));
    expect(thu.problems).toEqual([]);
    expect(thu.changed.filter((x) => x !== "2026-12-03|breakfast" && !thu.madeWrong.has(x))).toEqual([]);
    expect(shown(day(k, "2026-12-03", "Breakfast"))).toContain("Idli");
    expect(thu.r.message).toMatch(/Thursday Breakfast[^\n]*Idli/);
    now = at(15, 52); await k.op("update", linesOf(reads[7], "Shiva", "u7"));
    now = at(15, 53); expect((await k.op("plan", { from: "2026-12-04", days: 4 })).ok).toBe(true);
    // One swap asked, said as how that lunch always is: Saturday's lunch is theirs, and nothing else moves.
    const sat = await step(at(15, 54), () => k.op("feedback", { words: SATURDAY, who: "Shiva" }));
    expect(sat.problems).toEqual([]);
    expect(sat.changed.filter((x) => x !== "2026-12-05|lunch" && !sat.madeWrong.has(x))).toEqual([]);
    expect(shown(day(k, "2026-12-05", "Lunch"))).toContain("Bisi bele bath");
    expect(sat.r.message).toMatch(/Saturday Lunch[^\n]*Bisi bele bath/);
    // "That's it": their own meal set again to the one dish, and said.
    const it2 = await step(at(15, 55), () => k.op("feedback", { words: THATS_IT, who: "Shiva" }));
    expect(it2.problems).toEqual([]);
    expect(it2.changed.filter((x) => x !== "2026-12-05|lunch" && !it2.madeWrong.has(x))).toEqual([]);
    expect(shown(day(k, "2026-12-05", "Lunch"))).toEqual(["Bisi bele bath"]);
  });
});
