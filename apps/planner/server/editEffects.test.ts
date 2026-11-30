// Round 16 (owner): a family's feedback about one meal changes only that meal, its replacement picked with the week and the day
// in view; the other meals are never changed for it, and one short question names what the edit made worse (a repeat, a day
// without what someone needs). A rule they say changes every meal it now breaks, each said. The test home of run exp.2, set up
// from its read log (fake model only), and the question itself on scores built by hand.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { changedMeals } from "./makePlan";
import { editQuestion } from "./editEffects";
import { linesOf, replayModel, sameDayRepeats, type LoggedRead } from "./replay.fixture";
import { listSlotDays } from "./slotStore";
import type { MealScore } from "./score/types";
import { catalogDishId } from "./kinds";
import READS from "./yShivaRun15b.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child", age: 6 }, { name: "Gowri Shankar", relation: "father", age: 63, group: "elder" }], "household.speaker": "Shiva" };
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);

async function home(feedback: Record<string, unknown[]>, extra: LoggedRead[] = []) {
  let now = at(15, 44);
  const f = replayModel([...reads.slice(0, 5), ...extra], feedback);
  const k = await boot({ model: f.model, now: () => now(), household: async () => HOUSEHOLD });
  for (let i = 0; i <= 4; i++) { now = at(15, 46 + i); await k.op("update", linesOf(reads[i], "Shiva", `s${i}`)); }
  now = at(15, 50);
  expect((await k.op("make_plan", { week_start: "2026-11-30" })).ok).toBe(true);
  now = at(15, 52);
  return k;
}
const mains = (k: any, date: string, slot: string) => (listSlotDays(k.kit.db, { from: date, to: date }).find((d) => d.slot === slot)?.dishes ?? [])
  .filter((x) => !x.for_people.length && !/rice|roti|chapati|curd|phulka/i.test(x.dish)).map((x) => x.dish);

describe("an edit of one meal changes only that meal", () => {
  it("a swap that brings a dish back two days after it: only that meal changes, and one question names the repeat", async () => {
    const SAID = "thursday dinner, can we have the same as tuesday's";
    const feedback: Record<string, unknown[]> = { [SAID]: [] };
    const k = await home(feedback);
    const tue = mains(k, "2026-12-01", "Dinner")[0], thu = mains(k, "2026-12-03", "Dinner")[0];
    expect(tue && thu).toBeTruthy();
    feedback[SAID].push({ kind: "swap", date: "2026-12-03", slot: "Dinner", dish: thu, to: [tue.toLowerCase()], words: SAID });
    const before = listSlotDays(k.kit.db, {});
    const r = await k.op("feedback", { words: SAID, who: "Shiva" });
    const changed = [...changedMeals(before, listSlotDays(k.kit.db, {}))];
    expect(changed).toEqual(["2026-12-03|dinner"]);
    expect(r.message).toContain(`${tue} is now on Tuesday and Thursday. Want me to swap Tuesday's?`);
  });

  it("a swap the planner picks keeps the week's variety: no repeat of the day or of the days near it is chosen while another fits", async () => {
    const SAID = "wednesday lunch, something else for the sabzi please";
    const feedback: Record<string, unknown[]> = { [SAID]: [] };
    const k = await home(feedback);
    const sabzi = mains(k, "2026-12-02", "Lunch").find((x) => !/sambar|dal|rajma/i.test(x));
    if (!sabzi) return;
    feedback[SAID].push({ kind: "swap", date: "2026-12-02", slot: "Lunch", dish: sabzi, words: SAID });
    const before = listSlotDays(k.kit.db, {});
    const r = await k.op("feedback", { words: SAID, who: "Shiva" });
    expect([...changedMeals(before, listSlotDays(k.kit.db, {}))]).toEqual(["2026-12-02|lunch"]);
    const now = mains(k, "2026-12-02", "Lunch");
    expect(now).not.toContain(sabzi);
    const near = ["2026-12-01", "2026-12-02", "2026-12-03"].flatMap((d) => ["Lunch", "Dinner"].flatMap((s) => (d === "2026-12-02" && s === "Lunch" ? [] : mains(k, d, s)))).map((x) => catalogDishId(x));
    expect(now.filter((x) => near.includes(catalogDishId(x)))).toEqual([]);
    expect(sameDayRepeats(k.kit.db, listSlotDays(k.kit.db, { from: "2026-12-02", to: "2026-12-02" }))).toEqual([]);
    expect(r.message ?? "").not.toMatch(/Want me to swap/);
  });

  it("a rule they say changes every meal it now breaks, and the reply names each", async () => {
    const RULE: LoggedRead = { at: "", lines: ["0. Shiva: appa doesn't eat dosa anymore"], answer: { rules: [{ op: "add", hard: true, what: "avoid", who: "Gowri Shankar", items: ["dosa"], quote: "appa doesn't eat dosa anymore" }] } };
    const k = await home({}, [RULE]);
    const his = () => listSlotDays(k.kit.db, { from: "2026-12-01" }).filter((d) => d.dishes.some((x) => /dosa/i.test(x.dish) && (x.for_people.includes("Gowri Shankar") || (!x.for_people.length && d.people.includes("Gowri Shankar") && !x.not_for.includes("Gowri Shankar")))));
    expect(his().length).toBeGreaterThan(0);
    const before = listSlotDays(k.kit.db, {});
    const r = await k.op("update", linesOf(RULE, "Shiva", "r1"));
    const changed = [...changedMeals(before, listSlotDays(k.kit.db, {}))];
    // Every meal it broke is planned again: no family dosa left on his plate (his own named dish stays the family's word).
    expect(his().filter((d) => d.dishes.some((x) => /dosa/i.test(x.dish) && !x.for_people.length && !x.not_for.includes("Gowri Shankar")))).toEqual([]);
    for (const key of changed) { const [date, slot] = key.split("|"); expect((r.message ?? "").toLowerCase()).toContain(`${new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }).toLowerCase()} ${slot}`); }
  });
});

describe("the question about what an edit did to the day", () => {
  const score = (o: { date: string; slot: string; person: Record<string, number>; reasons?: string[]; variety?: number }): MealScore => ({ date: o.date, slot: o.slot, gates: [], valid: true, overall: 7,
    weights: { household: 25, people: 25, variety: 25, ease: 25 }, scores: { household: 8, people: 8, variety: o.variety ?? 8, ease: 8, person: o.person }, reasons: o.reasons ?? [] });
  it("the day keeps no protein for someone now: one question names the day, the person and the meal", () => {
    const before = [score({ date: "2026-12-02", slot: "Lunch", person: { Asha: 10 } }), score({ date: "2026-12-02", slot: "Dinner", person: { Asha: 10 }, reasons: ["person Asha goals 10: Asha: 0 of 1 goals on the plate, 1 at a meal near it"] })];
    const after = [score({ date: "2026-12-02", slot: "Lunch", person: { Asha: 10 } }), score({ date: "2026-12-02", slot: "Dinner", person: { Asha: 7 }, reasons: ["person Asha goals 4: Asha: 0 of 1 goals on the plate"] })];
    expect(editQuestion(before, after, new Set(["2026-12-02|lunch"]), () => [], new Map([["Asha", ["high_protein"]]]))).toBe("Wednesday now has no protein for Asha. Want me to add some at dinner?");
  });
  it("nothing meaningfully worse: nothing asked", () => {
    const m = [score({ date: "2026-12-02", slot: "Dinner", person: { Asha: 9 } })];
    expect(editQuestion(m, m, new Set(["2026-12-02|lunch"]), () => [], new Map())).toBeNull();
  });
});
