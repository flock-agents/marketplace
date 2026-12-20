// Butler-driven plan updates (spec 2026-12-10-planner-butler-plan-updates-design.md; slim cycle, owner 20 Dec): tell saves what
// the family said and answers plan_update: only that the plan needs a change (owner, 21 Dec), with what update_plan's code needs;
// the Butler writes the change and its meals for update_plan, which re-plans for it once. No plan state is kept between the two calls, and
// nothing is re-planned behind a plan question. Written from the design, with a made-up family on the family-b fixture (a plan out
// for Saturday, the setup done).
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "../testkit";
import type { ModelCall, ModelRequest } from "../model";
import { allPass, fakeModel, said } from "./fakeModel.fixture";
import { COULD_NOT_UPDATE } from "./cycle";
import { UPDATE_PLAN_NEXT } from "./routes";

const NOW = () => new Date("2026-12-08T12:00:00+05:30"); // Tuesday noon; Saturday is 2026-12-12
const SAT = "2026-12-12";
const fixture = () => JSON.parse(readFileSync(join(import.meta.dir, "../../evals/families/family-b.json"), "utf8"));

/** A read that saves one soft need for the son, at every meal or at the meals given, to re-plan for in their words. */
const rule = (text: string, meals: string[] = []) => ({ needs: { upsert: [{ node: "son", text, hard: false, scope: "plate", ...(meals.length ? { meals } : {}), said: { quote: text } }] }, saved: [text],
  replan: true, change: text });
/** A read that changes Saturday's meal this time only. */
const touch = (meal: string, want: string) => ({ touches: [{ date: SAT, meal, want, keep: "this_time" }], saved: [`${want} on Saturday ${meal.toLowerCase()}.`] });
/** A read with only a question about the plan. */
const question = { plan_question: "what's for lunch on saturday?", plan_meals: [{ date: SAT, meal: "Lunch" }], saved: [] };
const ids = (req: ModelRequest) => [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
/** Every meal it is asked to plan, made with these dishes for everyone at it. */
const planned = (dishes: string[]) => (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: [],
  plates: ["self", "son", "husband", "father-in-law", "father"].map((who) => ({ who, dishes })) })) });
/** Only the meal whose id starts so, made with these dishes for everyone at it. */
const plannedAt = (start: string, dishes: string[]) => (req: ModelRequest) => ({ meals: planned(dishes)(req).meals.filter((m) => m.id.startsWith(start)) });
/** The score: the son's need fails Saturday lunch once, then everything passes. */
const failsLunchOnce = (id = "yash-likes-pasta") => {
  let n = 0;
  return () => (n++ === 0 ? { ...allPass([]), needs: [{ id, met: false, why: "no pasta on Saturday lunch", meals: [`${SAT} Lunch`] }] } : allPass([]));
};

async function home(model: ModelCall) {
  const k = await boot({ model, now: NOW });
  const f = fixture();
  k.planner.week.households.save({ household: { tree: f.tree, routine: f.routine, weights: f.weights, bars: f.bars }, setup: f.setup }, "fixture");
  k.planner.week.plans.save(f.plans, "fixture");
  return k;
}
type Kit = Awaited<ReturnType<typeof home>>;
let line = 0;
const tell = (k: Kit, text: string): Promise<any> => k.op("tell", { lines: [{ id: `${Date.now()}${line++}-x`, text, who: "Lata" }] });
const meal = (k: Kit, name: string) => k.planner.week.plans.list(SAT, SAT).find((m) => m.meal === name)!;
const dishes = (k: Kit) => Object.fromEntries(["Breakfast", "Lunch", "Dinner"].map((m) => [m, meal(k, m).dishes]));
const planning = (purposes: string[]) => purposes.filter((p) => p !== "read");

describe("tell saves, update_plan re-plans", () => {
  it("a rule: tell saves it and hands over the change in their words; nothing is planned until update_plan, which re-plans once", async () => {
    // The plan call sees the change and every meal ahead; it changes Saturday lunch, and the scorer passes it.
    const model = fakeModel({ read: [rule("Yash likes pasta")], plan: [plannedAt(`${SAT}|Lunch`, ["Pasta", "Moong dal"])], score: [allPass([])] });
    const k = await home(model);
    const before = dishes(k);
    const r = await tell(k, "Yash likes pasta");
    // What it kept waits for update_plan's answer (owner 18 Dec), so it is never acknowledged before the update.
    expect(r.kept).toBeUndefined();
    // Review 2 I6: what was kept and the needs saved travel inside plan_update (no state held between the two calls).
    expect(r.plan_update).toEqual({ needs: ["yash-likes-pasta"], kept: ["Yash likes pasta"] });
    expect(r.next).toBe(UPDATE_PLAN_NEXT);
    // Only the read ran: no plan was made, nothing on the plan changed.
    expect(planning(model.purposes())).toEqual([]);
    expect(dishes(k)).toEqual(before);
    const done = await k.op("update_plan", { change: "Yash likes pasta", ...r.plan_update });
    expect(done.ok).toBe(true);
    // The plan call saw the change and every meal ahead; one plan, one scoring (removal round: no plan-again).
    expect(model.calls.find((c) => c.purpose === "plan")!.user).toContain('What the family asked now: "Yash likes pasta"');
    expect(planning(model.purposes())).toEqual(["plan", "score"]);
    expect(said(done)).not.toContain("Updated the plan:");
    expect(done.kept.facts).toHaveLength(1);
    expect(done.facts.changed).toMatchObject([{ day: "Saturday", meal: "Lunch", dishes: "Pasta, Moong dal" }]);
    expect(meal(k, "Lunch").dishes).toEqual(["Pasta", "Moong dal"]);
    // Nothing kept between the calls: update_plan with nothing to do answers nothing_owed.
    const again = await k.op("update_plan", {});
    expect(again).toMatchObject({ ok: true, nothing_owed: true });
    expect(again.facts?.changed).toBeUndefined();
    expect(again.message).toBeUndefined();
  });

  it("a this_time change: the named meal with what they want; update_plan changes only it and carries what was kept", async () => {
    const model = fakeModel({ read: [touch("Dinner", "rajma")], plan: [planned(["Rajma", "Rice"])], revise: [planned(["Rajma", "Rice"])],
      score: [allPass([])], reply: [{ message: "Saturday dinner is rajma rice now.", question: null }] });
    const k = await home(model);
    const before = dishes(k);
    const r = await tell(k, "change Saturday dinner to rajma");
    // Owner, 21 Dec: no change words and no meals in plan_update; the Butler names the meal it is about.
    expect(r.plan_update).toEqual({ kept: ["Saturday dinner: rajma, for this Saturday only"] });
    // The answer itself says to call update_plan, first, ahead of the focus.
    expect(r.next).toMatch(/planner_update_plan/);
    expect(Object.keys(r).indexOf("next")).toBeLessThan(Object.keys(r).indexOf("focus"));
    // What was kept is never said ahead of the plan (live cosmic-grove 11 Dec): update_plan's answer carries it.
    expect(r.kept).toBeUndefined();
    expect(dishes(k)).toEqual(before);
    const done = await k.op("update_plan", { change: null, meals: [{ date: SAT, meal: "Dinner", want: "rajma" }], ...r.plan_update });
    expect(done.ok).toBe(true);
    expect(done.kept).toEqual({ facts: ["Saturday dinner: rajma, for this Saturday only"], plan: "changed" });
    expect(done.facts.changed).toMatchObject([{ day: "Saturday", meal: "Dinner", dishes: "Rajma, Rice" }]);
    expect(meal(k, "Dinner").dishes).toEqual(["Rajma", "Rice"]);
    expect(meal(k, "Breakfast").dishes).toEqual(before.Breakfast);
    expect(meal(k, "Lunch").dishes).toEqual(before.Lunch);
    // Only the named meal was planned: no change words, so no other meal was listed.
    expect(ids(model.calls.find((c) => c.purpose === "plan")!)).toEqual([`${SAT}|Dinner`]);
  });

  it("a meal touched by a lasting change never says \"Saved for this <day> only\"", async () => {
    const lasting = { touches: [{ date: SAT, meal: "Dinner", want: "rajma", keep: "from_now" }], saved: ["rajma at dinner from now on."] };
    const model = fakeModel({ read: [lasting], plan: [planned(["Rajma", "Rice"])], revise: [planned(["Rajma", "Rice"])],
      score: [allPass([])], reply: [{ message: "Saturday dinner is rajma rice now.", question: null }] });
    const k = await home(model);
    const r = await tell(k, "from now on we have rajma at dinner");
    expect(said(r)).not.toContain("only.");
  });

  it("update_plan re-plans only the meals it is given; one not planned ahead is left out", async () => {
    const model = fakeModel({ plan: [planned(["Rajma", "Rice"])], score: [allPass([])] });
    const k = await home(model);
    const before = dishes(k);
    const done = await k.op("update_plan", { change: null, meals: [{ date: SAT, meal: "Dinner", want: "rajma" }, { date: "2026-12-13", meal: "Dinner", want: "rajma" }] });
    expect(done.ok).toBe(true);
    expect(ids(model.calls.find((c) => c.purpose === "plan")!)).toEqual([`${SAT}|Dinner`]);
    expect(meal(k, "Dinner").dishes).toEqual(["Rajma", "Rice"]);
    expect(meal(k, "Lunch").dishes).toEqual(before.Lunch);
  });

  it("an option, and a fact about no planned meal the read says not to re-plan for: no update_plan", async () => {
    const model = fakeModel({ read: [{ touches: [{ date: "", meal: "Breakfast", want: "poha", keep: "option" }], saved: ["Poha as a breakfast option."] },
      { needs: { upsert: [{ node: "son", text: "Yash wants pasta next Monday", hard: false, scope: "plate", from: "2026-12-14", to: "2026-12-14", said: { quote: "Yash wants pasta next Monday" } }] }, saved: ["Pasta next Monday."] }],
      score: [allPass([])] });
    const k = await home(model);
    const before = dishes(k);
    const option = await tell(k, "add poha as a breakfast option");
    expect(option.plan_update).toBeNull();
    expect(option.next).toBeUndefined();
    const fact = await tell(k, "Yash wants pasta next Monday");
    expect(fact.plan_update).toBeNull();
    expect(dishes(k)).toEqual(before);
    expect(planning(model.purposes())).toEqual([]);
  });

  // Review 2 C1: a hard rule saved now is checked once in code on the plan ahead; a plate breaking it forces the plan update, whatever
  // the read's replan said. Owner, 21 Dec: plan_update names no meal; update_plan finds the breaking meals again from the needs saved
  // and plans them, whatever meals the Butler wrote.
  it("a hard rule the plan ahead breaks forces the update, and update_plan plans the breaking meal, though the read said no re-plan", async () => {
    const hard = { needs: { upsert: [{ node: "household", text: "no paneer", hard: true, scope: "plate", said: { quote: "no paneer for anyone from now on" } }] }, saved: ["No paneer."], replan: false };
    const model = fakeModel({ read: [hard], plan: [plannedAt(`${SAT}|Dinner`, ["Rajma", "Rice"])], score: [allPass([])] });
    const k = await home(model);
    const r = await tell(k, "no paneer for anyone from now on");
    expect(r.plan_update).toEqual({ needs: ["no-paneer"], kept: ["no paneer"] });
    const done = await k.op("update_plan", { change: "No paneer for anyone from now on", ...r.plan_update });
    expect(done.ok).toBe(true);
    const plan = model.calls.find((c) => c.purpose === "plan")!.user;
    expect(plan.slice(plan.indexOf("Meals to plan:"))).toStartWith(`Meals to plan:\n- ${SAT}|Dinner`);
    expect(meal(k, "Dinner").dishes).toEqual(["Rajma", "Rice"]);
  });

  it("a replan with no change words still says a change is needed, with none of its words", async () => {
    const soft = { needs: { upsert: [{ node: "son", text: "more greens", hard: false, scope: "plate", said: { quote: "more greens for Yash" } }] }, saved: ["More greens for Yash."], replan: true };
    const k = await home(fakeModel({ read: [soft] }));
    const r = await tell(k, "more greens for Yash please");
    expect(r.plan_update).toEqual({ needs: ["more-greens"], kept: ["Yash: more greens"] });
  });

  it("a hard rule the plan ahead already keeps forces nothing", async () => {
    const hard = { needs: { upsert: [{ node: "household", text: "no mushrooms", hard: true, scope: "plate", said: { quote: "no mushrooms for anyone" } }] }, saved: ["No mushrooms."], replan: false };
    const k = await home(fakeModel({ read: [hard] }));
    const r = await tell(k, "no mushrooms for anyone");
    expect(r.plan_update ?? null).toBeNull();
  });

  it("a plan question answers from the plan as saved: nothing is re-planned behind it", async () => {
    const model = fakeModel({ read: [rule("Yash likes pasta"), question], plan: [planned(["Pasta", "Moong dal"])], score: [allPass([])], reply: [{ message: "Saturday lunch.", question: null }] });
    const k = await home(model);
    const before = dishes(k);
    await tell(k, "Yash likes pasta");
    const r = await tell(k, "what's for lunch on saturday?");
    expect(r.plan_update).toBeNull();
    expect(planning(model.purposes())).toEqual([]);
    expect(dishes(k)).toEqual(before);
  });

  it("update_plan failing (model down) answers { ok: false, facts: { failed } } and changes nothing", async () => {
    const model = fakeModel({ read: [rule("Yash likes pasta")] }); // no plan or score answer: the re-plan fails
    const k = await home(model);
    const before = dishes(k);
    const r = await tell(k, "Yash likes pasta");
    const done = await k.op("update_plan", { change: "Yash likes pasta", ...r.plan_update });
    expect(done).toMatchObject({ ok: false, facts: { failed: COULD_NOT_UPDATE } });
    expect(done.notes).toBeUndefined();
    expect(dishes(k)).toEqual(before);
    // Review 2 I3: nothing retries a failed update (no owed record), so it never promises one: they ask again, as PLAN_NOT_READY.
    expect(done.facts.failed).toContain("Ask me again in a few minutes");
    expect(done.facts.failed).not.toMatch(/try again with your next message/i);
  });

  it("a rule already saved, said again: answered from the saved row as Already noted, never silence, no re-plan; a new rule says its saved line", async () => {
    const model = fakeModel({ read: [rule("Yash likes pasta"), rule("Yash likes pasta"), rule("Yash likes dosa")],
      revise: [planned(["Pasta", "Moong dal"])], plan: [{ meals: [] }], score: [failsLunchOnce()] });
    const k = await home(model);
    const first = await tell(k, "Yash likes pasta");
    expect((await k.op("update_plan", { change: "Yash likes pasta", ...first.plan_update })).kept.facts).toHaveLength(1);
    const again = await tell(k, "yes, Yash likes pasta");
    expect(said(again)).toContain("Already noted: Yash likes pasta.");
    expect(said(again)).not.toContain("The plan already fits that.");
    expect(again.plan_update ?? null).toBeNull();
    const fresh = await tell(k, "and Yash likes dosa");
    expect(said(fresh)).not.toContain("Already noted");
    expect((await k.op("update_plan", { change: "Yash likes dosa", ...fresh.plan_update })).kept.facts).toHaveLength(1);
  });
});
