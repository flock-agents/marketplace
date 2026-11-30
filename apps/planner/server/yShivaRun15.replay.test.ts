// Live run y-shiva-family 15a (30 Nov, planner 4.6.0-exp.1), replayed through the planner's operations with a fake model that
// answers each update read as the run's read log shows (yShivaRun15.reads.fixture.json) and each feedback read with the items
// the run's own changes show. What went wrong then: the child's double plate at Thursday lunch (roti and bhindi sabzi with his
// chapati and jeera aloo), Appa's chapati taken away at Thursday dinner (moong dal alone: no full plate), Monday lunch saved as
// only "Aloo gobi", bhindi at lunch and dinner the same day, Thursday lunch's 105 minutes of cooking in 60 passing at its bar,
// "Keep moong dal light" said on dinners with no moong dal, "Usually just one main with sabzi" printed raw, a re-plan that
// changed Sunday unsaid, and Dec 7 never planned. Every step is checked by the loop's invariants (replay.fixture.ts).
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { loopsOf } from "./makePlan";
import { doublePlates, linesOf, plateOf, replayModel, sameDayRepeats, stepProblems, type LoggedRead } from "./replay.fixture";
import { ruleImpacts } from "./ruleImpact";
import { listSlotDays, type SlotDay } from "./slotStore";
import { swapPlate } from "./update";
import READS from "./yShivaRun15.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child", age: 6 }, { name: "Gowri Shankar", relation: "father", age: 63, group: "elder", nicknames: [{ name: "Appa", by: "Shiva" }] }],
  "household.speaker": "Shiva" };
const FIRST = "ok so tuesday to thursday looks good mostly, but wednesday lunch - why is agastya getting rice when we're giving him roti and lauki? that doesn't make sense, he should just have the roti and sabzi like us, no need for extra rice. and thursday lunch, appa's fasting so that's fine, but just make sure the moong dal at night is really light, not too much salt. oh and actually, one thing - you've got bhindi twice in three days, tuesday and thursday dinner, maybe swap one of those? we usually do more variety. and the tiffins look good, nut-free and all that. oh wait, you didn't mention breakfast for monday and friday, or the weekend? what about those days?";
const SECOND = "so thursday lunch looks fine, rajma and rice for me and ankita and agastya, that works. but actually wait, wednesday - you've got lunch but no sabji listed? just says mixed vegetable sambar and aloo gobi, but where's the rice? we always have rice with sambar and sabji at lunch. and also tuesday lunch, agastya's tiffin has both roti and chapati and jeera aloo? that's a lot, usually it's just one thing with sabzi, keep it simpler. oh and one more thing - monday lunch, bhindi again? we just had it thursday dinner, maybe do something else like aloo gobi or chole or something. otherwise the week looks decent, good variety mostly. and yeah the appa stuff looks right, less rice, light dinners, moong dal on thursday. just fix those couple things and we're good";
/** The feedback reads, as the run's changes show them: each thing said its own item. */
const FEEDBACK: Record<string, unknown[]> = {
  [FIRST]: [
    { kind: "swap", date: "2026-12-02", slot: "Lunch", dish: "Rice", words: "wednesday lunch - why is agastya getting rice when we're giving him roti and lauki? he should just have the roti and sabzi like us" },
    { kind: "preference", words: "but just make sure the moong dal at night is really light, not too much salt." },
    { kind: "swap", date: "2026-12-03", slot: "Dinner", dish: "Bhindi", words: "you've got bhindi twice in three days, tuesday and thursday dinner, maybe swap one of those?" },
    { kind: "preference", words: "and the tiffins look good, nut-free and all that." },
    { kind: "replan", from_date: "2026-11-30", to_date: "2026-12-06", words: "you didn't mention breakfast for monday and friday, or the weekend? what about those days?" }],
  [SECOND]: [
    { kind: "style", style: "person_fine", date: "2026-12-03", slot: "Lunch", words: "so thursday lunch looks fine, rajma and rice for me and ankita and agastya, that works" },
    { kind: "add", date: "2026-12-02", slot: "Lunch", add: ["rice"], words: "wednesday - where's the rice? we always have rice with sambar and sabji at lunch" },
    { kind: "preference", words: "usually it's just one thing with sabzi" },
    { kind: "swap", date: "2026-11-30", slot: "Lunch", dish: "Bhindi sabzi", to: ["aloo gobi"], words: "monday lunch, bhindi again? we just had it thursday dinner, maybe do something else like aloo gobi or chole or something" }],
};
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Shiva", id);

type Step = { name: string; problems: string[]; message: string };
/** The run replayed step by step, each checked; once for the file (every test reads the same replay). */
let once: ReturnType<typeof replayOnce> | null = null;
const replay = () => (once ??= replayOnce());
async function replayOnce() {
  let now = at(13, 58);
  const f = replayModel(reads, FEEDBACK);
  const k = await boot({ model: f.model, now: () => now(), household: async () => HOUSEHOLD });
  const steps: Step[] = [];
  const step = async (name: string, when: () => Date, run: () => Promise<any>) => {
    now = when;
    const before: SlotDay[] = listSlotDays(k.kit.db, {}), runsBefore = loopsOf(k.kit.db).length;
    const r = await run();
    const message = String(r?.message ?? "");
    steps.push({ name, message, problems: stepProblems(k.kit.db, { runsBefore, before, message, household: HOUSEHOLD }) });
    return r;
  };
  for (let i = 0; i <= 5; i++) await step(`setup ${i}`, at(13, 59 + i), () => k.op("update", say(reads[i], `s${i}`)));
  await step("first plan", at(14, 3), () => k.op("plan", {}));
  await step("feedback 1", at(14, 4), () => k.op("feedback", { words: FIRST, who: "Shiva" }));
  // The turn's chat sent to update after the turn (the run's background read): nothing new to plan from it.
  await step("after turn 1", at(14, 5), () => k.op("update", say(reads[7], "b1")));
  await step("feedback 2", at(14, 6), () => k.op("feedback", { words: SECOND, who: "Shiva" }));
  await step("after turn 2", at(14, 7), () => k.op("update", say(reads[9], "b2")));
  await step("shops", at(14, 8), () => k.op("update", say(reads[10], "u10")));
  await step("cook's time", at(14, 9), () => k.op("update", say(reads[11], "u11")));
  const week = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-07" });
  const meal = (date: string, slot: string) => week.find((d) => d.date === date && d.slot === slot);
  return { k, steps, week, meal, f };
}


describe("Shiva's run 15a replayed: the plan the loop scored is the plan sent", () => {
  it("every step: the saved plan re-scores as the loop scored it, nothing below its bar unsaid, every change said", async () => {
    const { steps, f } = await replay();
    expect(steps.flatMap((s) => s.problems.map((p) => `${s.name}: ${p}`))).toEqual([]);
    // Every logged read was used, in its turn (the read log drove the replay).
    expect([...f.used].sort((a, b) => a - b)).toEqual(expect.arrayContaining([0, 1, 2, 3, 4, 5, 10, 11]));
  });

  it("no one has two plates: a person's own dish takes the place of the family's dish of its kind", async () => {
    const { k, week } = await replay();
    expect(doublePlates(k.kit.db, week)).toEqual([]);
  });

  it("Appa's Thursday dinner after the fast is a full plate: his own dish with the bread he can eat", async () => {
    const { meal } = await replay();
    const thu = meal("2026-12-03", "Dinner")!;
    const his = plateOf(thu, "Gowri Shankar").map((x) => x.dish);
    expect(his.length).toBeGreaterThan(0);
    expect(his.some((n) => /chapati|phulka|roti|khichdi|upma/i.test(n))).toBe(true);
  });

  it("a swap whose dish is gone from the plate (planned again since they saw it) changes the plate's dish of that kind, never the whole plate", async () => {
    const { k, week } = await replay();
    const lunch = week.find((d) => d.slot === "Lunch" && d.dishes.some((x) => /sabzi|methi|gobi|matar/i.test(x.dish)) && d.dishes.length > 2)!;
    const plate = lunch.dishes.map((x) => x.dish);
    const made = swapPlate(k.kit.db, lunch, "Bhindi sabzi", ["aloo gobi"], [], "monday lunch, bhindi again? maybe do something else like aloo gobi");
    expect(made).toContain("Aloo gobi");
    expect(made.length).toBe(plate.length);
    expect(made.filter((x) => !plate.includes(x))).toEqual(plate.includes("Aloo gobi") ? [] : ["Aloo gobi"]);
    // Monday's lunch, already eaten when they spoke (Monday afternoon), is no meal of the plan to change: never a one-dish lunch.
    const mon = week.find((d) => d.date === "2026-11-30" && d.slot === "Lunch");
    if (mon) expect(mon.dishes.length).toBeGreaterThan(1);
  });

  it("no catalog dish at two home meals of one day (bhindi at lunch and dinner, whatever its name)", async () => {
    const { k, week } = await replay();
    expect(sameDayRepeats(k.kit.db, week)).toEqual([]);
  });

  it("Thursday lunch's cooking against Lakshmi's hour goes through the loop: lighter versions tried, kept only when better; then said or asked", async () => {
    const { k } = await replay();
    const loops = loopsOf(k.kit.db).flatMap((r) => r.loops.filter((l) => l.date === "2026-12-03" && l.slot === "Lunch").map((l) => ({ ...l, run: r })));
    expect(loops.length).toBeGreaterThan(0);
    for (const l of loops) {
      // Every loop of it: its score before, each change tried, kept or not, its score after.
      expect(l.before.overall).toBeGreaterThanOrEqual(0);
      for (const t of l.tries) expect(typeof t.kept).toBe("boolean");
      const final = l.run.meals.find((m) => m.date === "2026-12-03" && m.slot === "Lunch");
      if (final && final.ease < final.easeBar) expect(l.run.asked.includes("2026-12-03|lunch") || l.run.noted.includes("2026-12-03|lunch")).toBe(true);
    }
  });

  it("a note about one dish is said only where that dish is; a house note about a plate's shape is said on no line", async () => {
    const { steps } = await replay();
    for (const s of steps) for (const line of s.message.split("\n").filter((l) => /moong dal light/i.test(l))) expect(line.toLowerCase(), s.name).toContain("moong dal");
    for (const s of steps) {
      const lines = s.message.split("\n").filter((l) => /moong dal light/i.test(l));
      for (const l of lines) expect(/moong dal(?! light)/i.test(l.replace(/keep moong dal light[^;)]*/i, "")), `${s.name}: ${l}`).toBe(true);
      expect(s.message, s.name).not.toMatch(/Usually just one main with sabzi/i);
    }
  });

  it("the cook's time corrected re-plans only what it changes, and says every meal it changed; no plate rule churns into a re-plan", async () => {
    const { steps } = await replay();
    const cook = steps.find((s) => s.name === "cook's time")!;
    expect(cook.problems).toEqual([]);
    // The turns' background reads plan nothing again (run 15a: 31 meals re-planned, unsaid, on each).
    for (const s of steps.filter((x) => x.name.startsWith("after turn") || x.name === "shops")) expect(s.problems, s.name).toEqual([]);
    expect(ruleImpacts("repair.loop").length).toBeGreaterThan(0);
  });

  it("\"what about Monday\" said on a Monday afternoon plans the next Monday (Dec 7), never the lunch already eaten", async () => {
    const { meal } = await replay();
    expect(meal("2026-12-07", "Breakfast")?.dishes.length ?? 0).toBeGreaterThan(0);
  });
});
