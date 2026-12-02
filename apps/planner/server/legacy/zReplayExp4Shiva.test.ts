// Live run y-shiva-family /tmp/sfe2e-y-dlQ7re (30 Nov, 18:31-18:38 UTC), replayed from its read log
// (zReplayExp4Shiva.reads.fixture.json, reads 0-6) with a fake model, up to the family's first word on the plan (18:38:38):
// "rajma twice in three days is a bit much", Wednesday dinner a sabji in place of chole, and the cook at 7:30 (read 6 is the
// update read of those words). The plan feedback read (judge/planEdit.ts) is answered as a good model would: the later rajma
// lunch becomes rice, sambar and a sabzi from its candidates, Wednesday dinner aloo gobi with chapati (bhindi is Thursday's),
// the cook's time to remember. The plan is put as the run showed it (Tue-Thu) before the message.
import { describe, expect, it } from "bun:test";
import { cooks } from "./db/schema";
import { withJudges } from "./judge.fixture";
import { loopsOf } from "./makePlan";
import { linesOf, type LoggedRead } from "./replay.fixture";
import { clearSaveRefusals, saveRefusals } from "./route/savePoint";
import type { SlotDay } from "./slotStore";
import { mealKey, runReplay, type Replay } from "./zReplayR16.fixture";
import { asJudged, asShown, type ShownMeal } from "./zReplayR17.fixture";
import READS from "./zReplayExp4Shiva.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child" }, { name: "Gowri Shankar", relation: "father", group: "elder", nicknames: [{ name: "Appa", by: "Shiva" }] }],
  "household.speaker": "Shiva" };
const SAID = "looks good mostly, but rajma twice in three days is a bit much no? and Wednesday dinner - chole is fine but can we do something with a sabji instead, like aloo gobi or bhindi? also just to confirm, Lakshmi comes at 7:30 actually, not 7";
const REPEAT = "rajma twice in three days is a bit much no?";
const SABJI = "Wednesday dinner - chole is fine but can we do something with a sabji instead, like aloo gobi or bhindi?";
const COOK = "Lakshmi comes at 7:30 actually, not 7";
const RAJMA = ["Steamed rice", "Rajma"];
/** The plan as the run's message showed it (read 7's first line). */
const SHOWN: ShownMeal[] = [
  { date: "2026-12-01", slot: "Breakfast", dishes: ["Idli"], own: { "Gowri Shankar": "Ragi dosa" } }, { date: "2026-12-01", slot: "Lunch", dishes: RAJMA },
  { date: "2026-12-01", slot: "Dinner", dishes: ["Chapati", "Palak dal"], own: { Agastya: "Curd rice" } },
  { date: "2026-12-02", slot: "Breakfast", dishes: ["Dosa"], own: { "Gowri Shankar": "Idli" } }, { date: "2026-12-02", slot: "Lunch", dishes: ["Steamed rice", "Drumstick sambar"] },
  { date: "2026-12-02", slot: "Dinner", dishes: ["Chapati", "Chole"] },
  { date: "2026-12-03", slot: "Breakfast", dishes: ["Matar poha"] }, { date: "2026-12-03", slot: "Lunch", dishes: RAJMA },
  { date: "2026-12-03", slot: "Dinner", dishes: ["Chapati", "Bhindi sabzi"], own: { Agastya: "Curd rice" } }];
const EDITED = [mealKey("2026-12-02", "Dinner"), mealKey("2026-12-03", "Lunch")];
/** The run's clock: IST (UTC 18:31 on 30 Nov is 00:01 on Tuesday 1 Dec). */
const at = (m: number) => () => new Date(2026, 11, 1, 0, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Shiva", id);
/** The run's own frequency judgements (rule-impact.jsonl). */
const JUDGED_DISHES = [{ quote: "Rajma", times_per_week: 2, meals: ["Lunch"] }, { quote: "Chole", times_per_week: 1, meals: ["Dinner"] },
  { quote: "Bisi bele bath", times_per_week: 1, meals: ["Lunch"] }];
const JUDGED_HABITS = [{ quote: "gowri shankar|oats+ragi dosa", times_per_week: 5, meals: ["Breakfast"] }, { quote: "agastya|curd rice", times_per_week: 2, meals: ["Dinner"] }];

type Cand = { dish: string; kind: string; sub: string };
/** A good model's answer, from the read's own candidates: Thursday lunch (the later rajma) is rice, a sambar and a sabzi not on
 *  the plan yet; Wednesday dinner keeps its chapati, aloo gobi in place of chole; the cook's time to remember. */
let thursdayLunch: string[] = [];
const answer = (u: { candidates: Record<string, Cand[]>; meals: { dishes: string[] }[] }) => {
  const planned = new Set([...u.meals.flatMap((m) => m.dishes), "Aloo gobi"]);
  const fresh = (kind: string) => u.candidates.Lunch.find((c) => c.kind === kind && !planned.has(c.dish))!.dish;
  thursdayLunch = ["Steamed rice", fresh("Rice curry"), fresh("Sabzi")];
  return { edits: [
    { meal: "2026-12-03|Lunch", dishes: thursdayLunch, why: "Sambar and a sabzi on Thursday, so rajma is once in these days", words: REPEAT },
    { meal: "2026-12-02|Dinner", dishes: ["Chapati", "Aloo gobi"], why: "Aloo gobi in place of chole", words: SABJI }],
    remember: [{ words: COOK }], no_change: [] };
};

let refused: string[] = [];
/** The feedback op's answer as the Butler gets it. */
let sent: { changed?: string[]; say?: string } = {};
let feedbackRuns: ReturnType<typeof loopsOf> = [];
let once: Promise<Replay> | null = null;
const replay = () => (once ??= runReplay({ reads, feedback: { [SAID]: answer }, household: HOUSEHOLD, start: at(1),
  wrap: (m) => withJudges(asJudged(JUDGED_DISHES, JUDGED_HABITS)(m)) }, async ({ step, k }) => {
  for (let i = 0; i <= 5; i++) await step(`setup ${i}`, "update", at(1 + i), say(reads[i], `s${i}`));
  await step("first plan (Tue-Thu)", "plan", at(6), {});
  asShown(k.kit.db, k.kit.emitChange, SHOWN);
  clearSaveRefusals();
  const runsBefore = loopsOf(k.kit.db).length;
  sent = await step("feedback", "feedback", at(8), { words: SAID, who: "Shiva" });
  feedbackRuns = loopsOf(k.kit.db).slice(runsBefore);
  refused = saveRefusals().map((e) => e.message);
}));
const feedback = async () => (await replay()).steps.find((s) => s.kind === "feedback")!;
const family = (d: SlotDay | undefined) => (d?.dishes ?? []).filter((x) => !x.for_people.length).map((x) => x.dish);
const mealOf = (days: SlotDay[], date: string, slot: string) => days.find((d) => d.date === date && d.slot === slot);
const plates = (days: SlotDay[]) => days.filter((d) => !EDITED.includes(mealKey(d.date!, d.slot))).map((d) => `${d.date} ${d.slot}: ${d.dishes.map((x) => `${x.dish}${x.for_people.length ? ` (${x.for_people})` : ""}`).join(", ")}`);

describe("y-shiva dlQ7re replayed (plan feedback edits the plan)", () => {
  it("the replay ran every step and used every logged read", async () => {
    const r = await replay();
    expect(r.errors).toEqual([]);
    expect(r.reads.map((_, i) => i).filter((i) => !r.f.used.has(i))).toEqual([]);
  });

  it("one rajma lunch changes (Thursday), Tuesday's stays; Wednesday dinner is aloo gobi with chapati", async () => {
    const s = await feedback();
    expect(s.changed.sort()).toEqual(EDITED);
    expect(family(mealOf(s.after, "2026-12-01", "Lunch"))).toEqual(RAJMA);
    expect(family(mealOf(s.after, "2026-12-03", "Lunch")).sort()).toEqual([...thursdayLunch].sort());
    expect(family(mealOf(s.after, "2026-12-03", "Lunch")).filter((x) => /rajma/i.test(x))).toEqual([]);
    expect(family(mealOf(s.after, "2026-12-02", "Dinner")).sort()).toEqual(["Aloo gobi", "Chapati"]);
  });

  it("every other meal stays as the run showed it", async () => {
    const s = await feedback();
    expect(plates(s.after)).toEqual(plates(s.before));
  });

  it("the reply names every changed meal as saved, never the model's why, and asks nothing", async () => {
    const s = await feedback();
    expect(s.message).toMatch(/Wednesday Dinner: [^\n]*Aloo gobi/);
    expect(s.message).not.toContain("in place of chole");
    expect(s.message).toMatch(new RegExp(`Thursday Lunch: [^\\n]*${thursdayLunch[2]}`));
    expect(s.message.split("\n").filter((l) => /\?\s*$/.test(l))).toEqual([]);
  });

  it("the cook's time reached the update read, is saved as 7:30 and handed to the Butler to say", async () => {
    const r = await replay();
    const calls = r.f.calls.map((c) => c.purpose);
    expect(calls.indexOf("update: plan feedback")).toBeLessThan(r.f.calls.findIndex((c) => c.read === 6));
    const visits: { at: string }[] = JSON.parse(r.k.kit.db.select().from(cooks).all().find((c) => c.name === "Lakshmi")!.visits as string);
    expect(visits.filter((v) => v.at.startsWith("07:")).map((v) => v.at)).toEqual(["07:30", "07:30"]);
    expect(sent.changed?.filter((x) => /^Lakshmi: .*07:30/.test(x)).length).toBe(1);
    expect(sent.changed?.filter((x) => /^(Wednesday Dinner|Thursday Lunch): /.test(x)).length).toBe(2);
    expect(sent.say).toMatch(/acknowledge/i);
  });

  it("the week is scored again with the edits, nothing refused, the loop's invariants hold", async () => {
    const s = await feedback();
    expect(feedbackRuns.flatMap((x) => x.meals.map((m) => mealKey(m.date, m.slot)))).toEqual(expect.arrayContaining(EDITED));
    expect(refused).toEqual([]);
    expect(s.problems).toEqual([]);
  });
});
