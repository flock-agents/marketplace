// Round 16 (owner), exp.10: one pipeline for every write path (requirements, choose, score, loop, save, message: its trace). After each of them (a whole week, some days, the agent's set_slot_day
// with dishes or with people, a feedback swap with or without the dishes named, a side added, a rule
// changed, an exception said, a cook's time corrected), re-scoring the saved and sent plan gives the loop's final scores, no
// meal is below its bar unless it was asked about or said, and every meal the write changed is in its message. The household is
// the test home of run 15a, set up from its read log (fake model only).
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { loopsOf, PIPELINE } from "./makePlan";
import { linesOf, replayModel, stepProblems, type FeedbackAnswers, type LoggedRead } from "./replay.fixture";
import { listSlotDays, type SlotDay } from "./slotStore";
import READS from "./yShivaRun15.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child", age: 6 }, { name: "Gowri Shankar", relation: "father", age: 63, group: "elder" }], "household.speaker": "Shiva" };
const SWAP_TO = "friday dinner, can we have chole instead of the dal";
const SWAP_ANY = "saturday lunch, something else instead of the sabzi please";
const ADD = "wednesday dinner add some curd for agastya";
const STAPLE = /rice|roti|chapati|curd/i;
/** A meal's plate as the edit read is shown it. */
const plateOf = (u: any, id: string): string[] => u.meals.find((m: { id: string }) => m.id === id).dishes;
/** The edit read's answer, as a model would give it from the plan and candidates it is shown. */
const FEEDBACK: FeedbackAnswers = {
  [SWAP_TO]: (u) => ({ edits: [{ meal: "2026-12-04|Dinner", dishes: [...plateOf(u, "2026-12-04|Dinner").filter((d) => !/dal/i.test(d)), "Chole"], why: "", words: SWAP_TO }],
    remember: [], no_change: [] }),
  // The sabzi the plan put there, swapped for another of the meal's candidates of its kind.
  [SWAP_ANY]: (u) => {
    const plate = plateOf(u, "2026-12-05|Lunch"), out = plate.find((d) => !STAPLE.test(d))!;
    const kind = u.candidates.Lunch.find((c: { dish: string }) => c.dish === out)?.kind;
    const to = u.candidates.Lunch.find((c: { dish: string; kind: string }) => c.kind === kind && !plate.includes(c.dish)).dish;
    return { edits: [{ meal: "2026-12-05|Lunch", dishes: plate.map((d) => (d === out ? to : d)), why: "", words: SWAP_ANY }], remember: [], no_change: [] };
  },
  [ADD]: (u) => ({ edits: [{ meal: "2026-12-02|Dinner", dishes: plateOf(u, "2026-12-02|Dinner"), own: [{ who: "Agastya", dishes: ["Curd"] }], why: "", words: ADD }],
    remember: [], no_change: [] }),
};
const EXCEPTION: LoggedRead = { at: "", lines: ["0. Shiva: no tiffin on friday, school is off"], answer: { exceptions: [{ kind: "box_off", from: "2026-12-04", to: "2026-12-04", who: ["Agastya"], quote: "no tiffin on friday, school is off" }] } };
const RUSHED: LoggedRead = { at: "", lines: ["0. Shiva: thursday morning is a rush, keep it quick"], answer: { exceptions: [{ kind: "rushed", from: "2026-12-03", to: "2026-12-03", meals: ["Breakfast", "Lunch"], quote: "thursday morning is a rush, keep it quick" }] } };
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);

describe("every write path goes through the loop: what is saved and sent is what the loop scored", () => {
  it("make_plan (week, days, meals), set_slot_day (dishes, people), feedback (swap named or not, add), a rule, an exception, the cook's time", async () => {
    let now = at(10, 0);
    const f = replayModel([...reads.slice(0, 6), EXCEPTION, RUSHED, reads[11]], FEEDBACK);
    const k = await boot({ model: f.model, now: () => now(), household: async () => HOUSEHOLD });
    for (let i = 0; i <= 5; i++) await k.op("update", linesOf(reads[i], "Shiva", `s${i}`));
    const problems: string[] = [], traces: string[] = [];
    const step = async (name: string, run: () => Promise<any>) => {
      now = at(10, 30 + problems.length);
      const before: SlotDay[] = listSlotDays(k.kit.db, {}), runsBefore = loopsOf(k.kit.db).length;
      const r = await run();
      expect(r?.ok, `${name}: ${JSON.stringify(r).slice(0, 300)}`).not.toBe(false);
      const ran = loopsOf(k.kit.db).length - runsBefore;
      // Exp.10: one pipeline. Every run a write path made passed the same steps in the same order (the message is the caller's to
      // send when a change joins several runs: it is the last step when it is made here).
      for (const run of loopsOf(k.kit.db).slice(runsBefore)) traces.push(`${name}: ${run.steps.filter((x) => x !== "message").join(" > ")}`);
      if (process.env.LOOP_DEBUG) console.log("DBG", name, ran, JSON.stringify(r?.message ?? r).slice(0, 200));
      problems.push(...stepProblems(k.kit.db, { runsBefore, before, message: r?.message, household: HOUSEHOLD }).map((p) => `${name}: ${p}`));
      return { r, ran };
    };
    expect((await step("make_plan week", () => k.op("make_plan", { week_start: "2026-11-30" }))).ran).toBeGreaterThan(0);
    await step("make_plan days", () => k.op("make_plan", { from: "2026-12-07", days: 3 }));
    const dishes = (await step("set_slot_day dishes", () => k.op("set_slot_day", { date: "2026-12-03", slot: "Dinner", dishes: ["Chapati", "Rajma"] })));
    expect(dishes.ran).toBeGreaterThan(0);
    await step("set_slot_day people", () => k.op("set_slot_day", { date: "2026-12-02", slot: "Lunch", remove_people: ["Ankita"] }));
    await step("feedback swap named", () => k.op("feedback", { words: SWAP_TO, who: "Shiva" }));
    const open = await step("feedback swap open", () => k.op("feedback", { words: SWAP_ANY, who: "Shiva" }));
    expect(open.ran).toBeGreaterThan(0);
    await step("feedback add", () => k.op("feedback", { words: ADD, who: "Shiva" }));
    const rule = await step("set_rule", () => k.op("set_rule", { hard: true, what: "avoid", who: "Gowri Shankar", items: ["potato"], quote: "no potato for appa" }));
    if (rule.r?.stale?.length) await step("make_plan meals", () => k.op("make_plan", { meals: rule.r.stale }));
    await step("exception", () => k.op("update", linesOf(EXCEPTION, "Shiva", "e1")));
    await step("rushed day", () => k.op("update", linesOf(RUSHED, "Shiva", "e2")));
    await step("cook's time", () => k.op("update", linesOf(reads[11], "Shiva", "c1")));
    expect(problems).toEqual([]);
    const steps = PIPELINE.filter((x) => x !== "message").join(" > ");
    expect(traces.length).toBeGreaterThan(8);
    expect(traces.filter((t) => !t.endsWith(`: ${steps}`))).toEqual([]);
    expect(new Set(traces.map((t) => t.split(":")[0]))).toEqual(new Set(["make_plan week", "make_plan days", "set_slot_day dishes", "set_slot_day people", "feedback swap named",
      "feedback swap open", "feedback add", ...traces.map((t) => t.split(":")[0]).filter((n) => ["set_rule", "make_plan meals", "exception", "rushed day", "cook's time"].includes(n))]));
  });
});
