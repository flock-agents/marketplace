// Live run y-shiva-family /tmp/sfe2e-y-QFmpZB on 4.6.2-exp.3 (30 Nov, 16:40-16:56 UTC), replayed from its read log
// (zReplayR17Exp3Shiva.reads.fixture.json) with a fake model. Each feedback's edit read answers as the family's words ask: the
// meals they name changed as asked, what holds from now on kept, and what they say is fine ("the thursday fast and light dinner
// for appa is right", "saturday breakfast ... that's fine as is") no change, with why. Today's failures: the reply said "I
// couldn't change Tuesday lunch / Thursday dinner / Monday lunch / Saturday breakfast yet" for meals the family did not ask to
// change, and the Monday lunch swap, read while the Butler's update of the same words set that meal, saved "Bhindi" beside
// "Bhindi sabzi" and was refused. Each meal a message is about is put as the run's plan showed it first (the fake chooser plans
// other dishes).
import { describe, expect, it } from "bun:test";
import { withJudges } from "./judge.fixture";
import type { ModelCall } from "./model";
import type { PlanEditInput } from "./judge/planEdit";
import { linesOf, type FeedbackAnswers, type LoggedRead } from "./replay.fixture";
import { clearSaveRefusals, saveRefusals } from "./route/savePoint";
import { runReplay, type Replay, type ReplayStep } from "./zReplayR16.fixture";
import { asJudged, asShown } from "./zReplayR17.fixture";
import READS from "./zReplayR17Exp3Shiva.reads.fixture.json";

const reads = READS as LoggedRead[];
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child" }, { name: "Gowri Shankar", relation: "father", group: "elder", nicknames: [{ name: "Appa", by: "Shiva" }] }],
  "household.speaker": "Shiva" };
const TURN1 = "ok so this looks mostly good, but rajma twice in a row is a bit much na, like tuesday and wednesday both have rajma. can we swap one of them? maybe wednesday lunch could be something else, like a sabji and sambar instead? and one more thing - actually lakshmi comes at 7:30, not 7, i just realized i said 7 earlier but it's 7:30. oh and the tiffin for agastya on thursday looks like a lot, like curd rice and then curd rice again? that's probably too much. otherwise looks fine, the thursday fast and light dinner for appa is right, and the less rice for him is good. just fix those things and we're good";
const TURN2 = "ok so tuesday lunch instead of rajma, maybe just do rice sambar and aloo gobi or something like that, keep it simple. and thursday dinner after appa's fast, just chapati and palak dal, that's light and good for him. oh and bisi bele bath on saturday, that's the whole lunch na, it's got everything in it - rice dal vegetables all mixed together, so we don't need anything else with it, just maybe some curd on the side if someone wants. that should be it";
const TURN3 = "hmm ok so rajma is coming up again on friday and monday, that's three times in the week now which is a bit much. can we swap one of those? maybe friday lunch could be something different, like rice and sambar and a sabji instead? and saturday breakfast - appa doesn't usually have parathas, he prefers his ragi dosa or oats, so that's fine as is. oh and the tuesday lunch timing, 1 hour 35 minutes is ok, lakshmi can handle that, she's got the time in the morning. rest of it looks good actually, the bisi bele bath on saturday is perfect, and sunday eating out works for us. just fix the rajma thing and we're sorted";
const TURN4 = "ok so monday lunch instead of rajma, just do rice sambar and bhindi or something, keep rotating the sabjis na. and saturday breakfast - appa already has oats on the plan so that's fine, but for the rest of us parathas are good, so maybe just do parathas for ankita agastya and me, and oats for appa like it says";
const REPEAT1 = "rajma twice in a row is a bit much na, like tuesday and wednesday both have rajma.";
const REPEAT3 = "rajma is coming up again on friday and monday, that's three times in the week now which is a bit much.";
const keep = (words: string, reason: string) => ({ words, reason });
const mealOf = (u: PlanEditInput, id: string) => u.meals.find((m) => m.id === id);
const candidatesAt = (u: PlanEditInput, id: string) => u.candidates[id.split("|")[1]] ?? [];
/** A dish's kind at a meal ("Rice curry/Sambar"), as its candidate says; a dish not listed: its name. */
const kindAt = (u: PlanEditInput, id: string, dish: string) => { const c = candidatesAt(u, id).find((x) => x.dish === dish); return c ? `${c.kind}/${c.sub ?? ""}` : dish; };
const BASE_WORDS = /^(?:sabzi|sambar|rice|steamed|dal|curry)$/i;
/** The words of a day's other meals: a dish put in is of none of them (no vegetable twice in a day). */
const dayWords = (u: PlanEditInput, id: string) => new Set(u.meals.filter((m) => m.id !== id && m.id.startsWith(id.split("|")[0]))
  .flatMap((m) => [...m.dishes, ...Object.values(m.own ?? {}).flat()]).flatMap((d) => d.toLowerCase().split(/\s+/)).filter((w) => !BASE_WORDS.test(w)));
const ofKind = (u: PlanEditInput, id: string, kind: RegExp) => candidatesAt(u, id).filter((c) => kind.test(`${c.kind}/${c.sub ?? ""}`));
/** A candidate of a kind, on no planned meal and of no other meal's words that day. */
const freshOf = (u: PlanEditInput, id: string, kind: RegExp) => {
  const planned = new Set(u.meals.flatMap((m) => m.dishes)), words = dayWords(u, id);
  return ofKind(u, id, kind).find((c) => !planned.has(c.dish) && !c.dish.toLowerCase().split(/\s+/).some((w) => words.has(w)))!.dish;
};
const RICE = /^Rice\/|^(?:steamed |plain )?rice$|^chawal$/i, SAMBAR = /sambar/i, SABZI = /^Sabzi\//;
/** Rice and sambar with a sabzi: the meal's own where it has them (never its rajma), else fresh ones; `sabzi` as the family named it. */
const riceSambar = (u: PlanEditInput, id: string, sabzi?: string) => {
  const on = mealOf(u, id)?.dishes ?? [], has = (kind: RegExp) => on.find((d) => kind.test(kindAt(u, id, d)));
  return [has(RICE) ?? ofKind(u, id, RICE)[0].dish, has(SAMBAR) ?? freshOf(u, id, SAMBAR), sabzi ?? has(SABZI) ?? freshOf(u, id, SABZI)];
};
const edit = (meal: string, dishes: string[], why: string, words: string, own?: { who: string; dishes: string[] }[]) => ({ meal, dishes, why, words, ...(own ? { own } : {}) });
/** The edit reads, as the family's words ask: each meal they name as they ask it (rice and sambar with a sabzi in place of the
 *  rajma, chapati and palak dal after the fast, Saturday breakfast parathas with Appa's oats); what holds from now on kept; what
 *  they say is fine kept as it is, with why. */
const FEEDBACK: FeedbackAnswers = {
  [TURN1]: (u: PlanEditInput) => ({
    edits: [edit("2026-12-02|Lunch", riceSambar(u, "2026-12-02|Lunch"), "A sabzi and sambar in place of the rajma",
      "can we swap one of them? maybe wednesday lunch could be something else, like a sabji and sambar instead?")],
    remember: [{ words: "actually lakshmi comes at 7:30, not 7, i just realized i said 7 earlier but it's 7:30." }],
    no_change: [keep("oh and the tiffin for agastya on thursday looks like a lot, like curd rice and then curd rice again? that's probably too much.", "Agastya has curd rice once on Thursday."),
      keep("the thursday fast and light dinner for appa is right", "Thursday dinner stays light for Appa."), keep("and the less rice for him is good", "Less rice for Appa stays.")] }),
  [TURN2]: (u: PlanEditInput) => ({
    edits: [edit("2026-12-01|Lunch", riceSambar(u, "2026-12-01|Lunch", "Aloo gobi"), "Rice, sambar and aloo gobi in place of the rajma",
      "tuesday lunch instead of rajma, maybe just do rice sambar and aloo gobi or something like that, keep it simple."),
      edit("2026-12-03|Dinner", ["Chapati", "Palak dal"], "Light after Appa's fast", "thursday dinner after appa's fast, just chapati and palak dal, that's light and good for him.")],
    remember: [{ words: "oh and bisi bele bath on saturday, that's the whole lunch na, it's got everything in it - rice dal vegetables all mixed together, so we don't need anything else with it, just maybe some curd on the side if someone wants." }],
    no_change: [] }),
  [TURN3]: (u: PlanEditInput) => ({
    edits: [edit("2026-12-04|Lunch", riceSambar(u, "2026-12-04|Lunch"), "Rice, sambar and a sabzi in place of the rajma",
      "can we swap one of those? maybe friday lunch could be something different, like rice and sambar and a sabji instead?")],
    remember: [{ words: "appa doesn't usually have parathas, he prefers his ragi dosa or oats" }],
    no_change: [keep("and saturday breakfast - appa doesn't usually have parathas, he prefers his ragi dosa or oats, so that's fine as is.", "Appa has his oats on Saturday."),
      keep("oh and the tuesday lunch timing, 1 hour 35 minutes is ok, lakshmi can handle that, she's got the time in the morning.", "Tuesday lunch stays as it is."),
      keep("the bisi bele bath on saturday is perfect", "Bisi bele bath stays on Saturday."), keep("sunday eating out works for us", "Sunday stays out."),
      keep("rest of it looks good actually", "")] }),
  [TURN4]: (u: PlanEditInput) => ({
    edits: [edit("2026-12-07|Lunch", riceSambar(u, "2026-12-07|Lunch", "Bhindi sabzi"), "Rice, sambar and bhindi in place of the rajma",
      "monday lunch instead of rajma, just do rice sambar and bhindi or something"),
      edit("2026-12-05|Breakfast", ["Paratha"], "Parathas for the family, oats for Appa", "maybe just do parathas for ankita agastya and me, and oats for appa like it says",
        [{ who: "Gowri Shankar", dishes: ["Oats"] }])],
    remember: [{ words: "keep rotating the sabjis na" }],
    no_change: [keep("appa already has oats on the plan so that's fine", "Appa keeps his oats.")] }) };
/** The run's lunch with rajma, as its plan showed it. */
const RAJMA = ["Steamed rice", "Rajma"];
/** The run's clock: IST (UTC 16:40 is 22:10). */
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Shiva", id);
/** The run's own frequency judgements (rule-impact.jsonl). */
const JUDGED_DISHES = [{ quote: "Rajma", times_per_week: 2, meals: ["Lunch"] }, { quote: "Chole", times_per_week: 1, meals: ["Dinner"] }];
const JUDGED_HABITS = [{ quote: "gowri shankar|oats+ragi dosa", times_per_week: 5, meals: ["Breakfast"] }, { quote: "agastya|curd rice", times_per_week: 2, meals: ["Lunch"] }];
/** The feedback read of the last turn waits for the Butler's update sent beside it (the run: that update set Monday lunch while
 *  this read ran). */
let gate: Promise<void> = Promise.resolve();
const gated = (m: ModelCall): ModelCall => async (req) => { if ((req.purpose ?? "").includes("plan feedback")) await gate; return m(req); };

let once: Promise<Replay> | null = null;
/** Each feedback step's questions handed to the Butler beside its message (`confirm`), by step name. */
const asks: Record<string, string[]> = {};
let refused: unknown[] = [];
const replay = () => (once ??= runReplay({ reads, feedback: FEEDBACK, household: HOUSEHOLD, start: at(22, 9),
  wrap: (m) => gated(withJudges(asJudged(JUDGED_DISHES, JUDGED_HABITS)(m))) }, async ({ step: run, k }) => {
  const step: typeof run = async (name, kind, when, payload, opts) => { const r = await run(name, kind, when, payload, opts); asks[name] = [...(r?.confirm ?? [])]; return r; };
  const shown = (meals: Parameters<typeof asShown>[2]) => asShown(k.kit.db, k.kit.emitChange, meals);
  const SETUP_AT = [10, 11, 12, 13];
  for (let i = 0; i <= 3; i++) await step(`setup ${i}`, "update", at(22, SETUP_AT[i]), say(reads[i], `s${i}`));
  await step("first plan (Tue-Thu)", "plan", at(22, 15), {});
  shown([{ date: "2026-12-01", slot: "Lunch", dishes: RAJMA }, { date: "2026-12-02", slot: "Lunch", dishes: RAJMA }, { date: "2026-12-03", slot: "Dinner", dishes: ["Chapati", "Bhindi"] }]);
  await step("feedback: rajma twice, swap Wednesday lunch", "feedback", at(22, 17), { words: TURN1, who: "Shiva" });
  await step("after turn 1 (background update)", "update", at(22, 18), say(reads[5], "b1"));
  await step("feedback: Tuesday lunch, Thursday dinner", "feedback", at(22, 19), { words: TURN2, who: "Shiva" });
  await step("plan Fri-Mon", "plan", at(22, 21), { from: "2026-12-04", days: 4 });
  shown([{ date: "2026-12-04", slot: "Lunch", dishes: RAJMA }, { date: "2026-12-07", slot: "Lunch", dishes: RAJMA },
    { date: "2026-12-05", slot: "Breakfast", dishes: ["Paratha"], own: { "Gowri Shankar": "Oats" } }]);
  await step("after turn 2 (background update)", "update", at(22, 22), say(reads[7], "b2"));
  await step("feedback: rajma three times, swap Friday lunch", "feedback", at(22, 23), { words: TURN3, who: "Shiva" });
  await step("after turn 3 (background update)", "update", at(22, 24), say(reads[9], "b3"));
  let open = () => {};
  gate = new Promise((r) => { open = r; });
  clearSaveRefusals();
  await Promise.all([step("update: Monday lunch, shops", "update", at(22, 25), say(reads[10], "u10")).finally(open),
    step("feedback: Monday lunch, Saturday breakfast", "feedback", at(22, 25), { words: TURN4, who: "Shiva" })]);
  refused = saveRefusals().map((e) => e.message);
}));
const stepNamed = (r: Replay, name: string) => r.steps.find((s) => s.name === name)!;
const couldNot = (s: ReplayStep) => [...s.message.split("\n"), ...(asks[s.name] ?? [])].filter((l) => /couldn.t change/i.test(l));

describe("y-shiva QFmpZB replayed (exp.3: asking instead of acting)", () => {
  it("the replay ran every step and used every logged read", async () => {
    const r = await replay();
    expect(r.errors).toEqual([]);
    expect(r.reads.map((_, i) => i).filter((i) => !r.f.used.has(i))).toEqual([]);
  });

  // Failure: "I couldn't change Tuesday lunch yet" (they asked to swap one of the two, Wednesday) and "Thursday dinner" (said
  // to be right as it is).
  it("turn 1: no meal is said as not changed; Thursday dinner, said to be right, stays as it was", async () => {
    const s = stepNamed(await replay(), "feedback: rajma twice, swap Wednesday lunch");
    expect(couldNot(s)).toEqual([]);
    expect(s.changed.filter((k) => k === "2026-12-03|dinner")).toEqual([]);
  });

  // Failure: "I couldn't change Monday lunch yet" (they asked to swap Friday's) and "Saturday breakfast" (fine as is).
  it("turn 3: no meal is said as not changed; Saturday breakfast, said to be fine, stays as it was", async () => {
    const s = stepNamed(await replay(), "feedback: rajma three times, swap Friday lunch");
    expect(couldNot(s)).toEqual([]);
    expect(s.changed.filter((k) => k === "2026-12-05|breakfast")).toEqual([]);
  });

  // Failure: the swap read after the update set the meal saved "Bhindi" beside "Bhindi sabzi" (refused), and Saturday breakfast,
  // already parathas for the family, was said as not changed.
  it("turn 4: Monday lunch is not saved again with a dish twice; no meal is said as not changed", async () => {
    const r = await replay();
    const s = stepNamed(r, "feedback: Monday lunch, Saturday breakfast");
    expect(refused).toEqual([]);
    expect(couldNot(s)).toEqual([]);
    const monday = r.week("2026-12-07", "2026-12-07").find((d) => d.slot === "Lunch")!;
    expect(monday.dishes.filter((x) => /bhindi/i.test(x.dish)).length).toBe(1);
  });
});
