// Live run x-owner-family (30 Nov, planner 4.6.0-exp.1), replayed through the planner's operations with a fake model that
// answers each update read as the run's read log shows (xOwnerRun15.reads.fixture.json) and each feedback read with the items
// its messages hold. A household of another shape than the test home with a tiffin: three at home, a cook for breakfast, a
// parents' stay with no eggs. Every step is checked by the loop's invariants (replay.fixture.ts).
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { loopsOf } from "./makePlan";
import { doublePlates, linesOf, replayModel, sameDayRepeats, stepProblems, type LoggedRead } from "./replay.fixture";
import { listSlotDays, type SlotDay } from "./slotStore";
import READS from "./xOwnerRun15.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Kritika", relation: "wife", group: "adult" },
  { name: "Evani", relation: "daughter", group: "child", age: 5 }], "household.speaker": "Yogesh" };
const FIRST = "looks good yaar, this works. just one thing—wednesday breakfast, the bread omelette for Kritika is a bit heavy for morning no? maybe just the eggs with roti or something simpler. otherwise fine, the mix of roti sabzi and dal looks right, protein's there. oh and just so you know, my parents are coming next Friday for 10 days, so we'll need to drop the eggs from the plan once they're here. let me know when you have the full week sorted and we can figure that out then";
const SECOND = "hmm friday to monday looks ok mostly, but sunday lunch—paneer bhurji is good but it's a bit rich no? and we're having aloo bhaji at dinner same day, so two potato dishes back to back feels repetitive. maybe swap one of them? also monday breakfast has both bhindi and idli, that's quite a bit for morning when the cook's rushing. could just be roti bhindi or just idli with something light?\n\noh and just confirming—once my parents arrive next friday, we drop all eggs from breakfast and dinner right? so no boiled eggs, no omelettes, nothing. they're staying 10 days so that's a good chunk of the month to plan around";
const THIRD = "ok so sunday dinner instead of aloo bhaji, maybe just roti and a different sabzi, like brinjal or something, keeps it lighter. and uttapam or dosa, we usually have it with a sabzi on the side, maybe some chutney, keeps it simple. oh and shopping—yeah Zepto, BigBasket, Blinkit, Swiggy Instamart, and the local market, that's it. Kritika handles most of it, she knows what to order from where. oh and one more thing—my parents are coming next friday, so from the 4th to the 13th no eggs at all, you got it right. after that we're back to normal. so yeah that's everything";
const FEEDBACK: Record<string, unknown[]> = {
  [FIRST]: [
    { kind: "swap", date: "2026-12-02", slot: "Breakfast", dish: "Bread omelette", to: ["eggs", "roti"], words: "wednesday breakfast, the bread omelette for Kritika is a bit heavy for morning no? maybe just the eggs with roti or something simpler" },
    { kind: "preference", words: "otherwise fine, the mix of roti sabzi and dal looks right, protein's there. oh and just so you know, my parents are coming next Friday for 10 days" },
    { kind: "preference", words: "let me know when you have the full week sorted and we can figure that out then" }],
  [SECOND]: [
    { kind: "swap", date: "2026-12-06", slot: "Lunch", dish: "Paneer bhurji", words: "sunday lunch—paneer bhurji is good but it's a bit rich no? and we're having aloo bhaji at dinner same day, so two potato dishes back to back feels repetitive. maybe swap one of them?" },
    { kind: "style", style: "too_much_work", date: "2026-12-07", slot: "Breakfast", words: "monday breakfast has both bhindi and idli, that's quite a bit for morning when the cook's rushing" },
    { kind: "preference", words: "once my parents arrive next friday, we drop all eggs from breakfast and dinner right?" }],
  [THIRD]: [{ kind: "preference", words: "and uttapam or dosa, we usually have it with a sabzi on the side, maybe some chutney, keeps it simple." }],
};
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Yogesh", id);

type Step = { name: string; problems: string[]; message: string };
let once: ReturnType<typeof replayOnce> | null = null;
const replay = () => (once ??= replayOnce());
async function replayOnce() {
  let now = at(11, 23);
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
  for (let i = 0; i <= 5; i++) await step(`setup ${i}`, at(11, 24 + i), () => k.op("update", say(reads[i], `s${i}`)));
  await step("first plan", at(11, 28), () => k.op("plan", {}));
  await step("feedback 1", at(11, 29), () => k.op("feedback", { words: FIRST, who: "Yogesh" }));
  await step("khichdi", at(11, 30), () => k.op("update", say(reads[8], "u8")));
  await step("the rest", at(11, 30), () => k.op("plan", { from: "2026-12-04", days: 4 }));
  await step("feedback 2", at(11, 31), () => k.op("feedback", { words: SECOND, who: "Yogesh" }));
  await step("sunday dinner", at(11, 32), () => k.op("update", say(reads[11], "u11")));
  await step("feedback 3", at(11, 32), () => k.op("feedback", { words: THIRD, who: "Yogesh" }));
  const week = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-13" });
  return { k, steps, week, f };
}

describe("the owner's run replayed: the plan the loop scored is the plan sent", () => {
  it("every step: the saved plan re-scores as the loop scored it, nothing below its bar unsaid, every change said", async () => {
    const { steps, f } = await replay();
    expect(steps.flatMap((s) => s.problems.map((p) => `${s.name}: ${p}`))).toEqual([]);
    expect([...f.used]).toEqual(expect.arrayContaining([0, 1, 2, 3, 4, 5, 6, 8, 11]));
  });

  it("no double plates and no catalog dish at two home meals of a day", async () => {
    const { k, week } = await replay();
    expect(doublePlates(k.kit.db, week)).toEqual([]);
    expect(sameDayRepeats(k.kit.db, week)).toEqual([]);
  });

  it("the parents' stay keeps eggs off every meal they are at", async () => {
    const { week } = await replay();
    const stay = week.filter((d) => d.date! >= "2026-12-04" && d.date! <= "2026-12-13" && d.people.some((p) => !["Yogesh", "Kritika", "Evani"].includes(p)));
    for (const d of stay) expect(d.dishes.filter((x) => /egg|omelet/i.test(x.dish) && !x.for_people.length), `${d.date} ${d.slot}`).toEqual([]);
  });

  it("every repaired meal's loop is logged: its score before, each change tried, kept or not, its score after", async () => {
    const { k } = await replay();
    const loops = loopsOf(k.kit.db).flatMap((r) => r.loops);
    expect(loops.length).toBeGreaterThan(0);
    for (const l of loops) {
      expect(l.before).toEqual(expect.objectContaining({ overall: expect.any(Number), ease: expect.any(Number) }));
      expect(l.after).toEqual(expect.objectContaining({ overall: expect.any(Number), ease: expect.any(Number), passes: expect.any(Boolean) }));
      for (const t of l.tries) expect(t).toEqual(expect.objectContaining({ why: expect.any(String), kept: expect.any(Boolean) }));
    }
  });
});
