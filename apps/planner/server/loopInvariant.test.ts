// Round 16 (owner): one pipeline for every write path. After each of them (a whole week, some days, the agent's set_slot_day
// with dishes or with people, a feedback swap with or without the dishes named, a side added, days planned again, a rule
// changed, an exception said, a cook's time corrected), re-scoring the saved and sent plan gives the loop's final scores, no
// meal is below its bar unless it was asked about or said, and every meal the write changed is in its message. The household is
// the test home of run 15a, set up from its read log (fake model only).
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { loopsOf } from "./makePlan";
import { linesOf, replayModel, stepProblems, type LoggedRead } from "./replay.fixture";
import { listSlotDays, type SlotDay } from "./slotStore";
import READS from "./yShivaRun15.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child", age: 6 }, { name: "Gowri Shankar", relation: "father", age: 63, group: "elder" }], "household.speaker": "Shiva" };
const SWAP_TO = "friday dinner, can we have chole instead of the dal";
const SWAP_ANY = "saturday lunch, something else instead of the sabzi please";
const ADD = "wednesday dinner add some curd for agastya";
const REDO = "redo tuesday and wednesday please";
const FEEDBACK: Record<string, unknown[]> = {
  [SWAP_TO]: [{ kind: "swap", date: "2026-12-04", slot: "Dinner", dish: "Palak dal", to: ["chole"], words: SWAP_TO }],
  // Its dish is the one the plan put there (set once the week is planned).
  [SWAP_ANY]: [],
  [ADD]: [{ kind: "add", date: "2026-12-02", slot: "Dinner", add: ["curd"], who: "Agastya", words: ADD }],
  [REDO]: [{ kind: "replan", from_date: "2026-12-01", to_date: "2026-12-02", words: REDO }],
};
const EXCEPTION: LoggedRead = { at: "", lines: ["0. Shiva: no tiffin on friday, school is off"], answer: { exceptions: [{ kind: "box_off", from: "2026-12-04", to: "2026-12-04", who: ["Agastya"], quote: "no tiffin on friday, school is off" }] } };
const RUSHED: LoggedRead = { at: "", lines: ["0. Shiva: thursday morning is a rush, keep it quick"], answer: { exceptions: [{ kind: "rushed", from: "2026-12-03", to: "2026-12-03", meals: ["Breakfast", "Lunch"], quote: "thursday morning is a rush, keep it quick" }] } };
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);

describe("every write path goes through the loop: what is saved and sent is what the loop scored", () => {
  it("make_plan (week, days, meals), set_slot_day (dishes, people), feedback (swap named or not, add, re-plan), a rule, an exception, the cook's time", async () => {
    let now = at(10, 0);
    const f = replayModel([...reads.slice(0, 6), EXCEPTION, RUSHED, reads[11]], FEEDBACK);
    const k = await boot({ model: f.model, now: () => now(), household: async () => HOUSEHOLD });
    for (let i = 0; i <= 5; i++) await k.op("update", linesOf(reads[i], "Shiva", `s${i}`));
    const problems: string[] = [];
    const step = async (name: string, run: () => Promise<any>) => {
      now = at(10, 30 + problems.length);
      const before: SlotDay[] = listSlotDays(k.kit.db, {}), runsBefore = loopsOf(k.kit.db).length;
      const r = await run();
      expect(r?.ok, `${name}: ${JSON.stringify(r).slice(0, 300)}`).not.toBe(false);
      const ran = loopsOf(k.kit.db).length - runsBefore;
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
    const sat = listSlotDays(k.kit.db, { from: "2026-12-05", to: "2026-12-05" }).find((d) => d.slot === "Lunch")!;
    FEEDBACK[SWAP_ANY].push({ kind: "swap", date: "2026-12-05", slot: "Lunch", dish: sat.dishes.find((x) => !x.for_people.length && !/rice|roti|chapati|curd/i.test(x.dish))!.dish, words: SWAP_ANY });
    const open = await step("feedback swap open", () => k.op("feedback", { words: SWAP_ANY, who: "Shiva" }));
    expect(open.ran).toBeGreaterThan(0);
    await step("feedback add", () => k.op("feedback", { words: ADD, who: "Shiva" }));
    await step("feedback re-plan", () => k.op("feedback", { words: REDO, who: "Shiva" }));
    const rule = await step("set_rule", () => k.op("set_rule", { hard: true, what: "avoid", who: "Gowri Shankar", items: ["potato"], quote: "no potato for appa" }));
    if (rule.r?.stale?.length) await step("make_plan meals", () => k.op("make_plan", { meals: rule.r.stale }));
    await step("exception", () => k.op("update", linesOf(EXCEPTION, "Shiva", "e1")));
    await step("rushed day", () => k.op("update", linesOf(RUSHED, "Shiva", "e2")));
    await step("cook's time", () => k.op("update", linesOf(reads[11], "Shiva", "c1")));
    expect(problems).toEqual([]);
  });
});
