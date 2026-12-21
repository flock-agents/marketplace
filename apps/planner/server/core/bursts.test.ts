// Butler-driven plan updates (spec 2026-12-10-planner-butler-plan-updates-design.md): tell saves what the family said and
// records what the plan owes for it, answering plan_update (the meals owed); update_plan re-plans exactly that, once. A plan question or
// a plan asked for re-plans what is owed first (the fallback). Written from the design, with a made-up family on the
// family-b fixture (a plan out for Saturday, the setup done).
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "../testkit";
import type { ModelCall, ModelRequest } from "../model";
import { allPass, fakeModel } from "./fakeModel.fixture";
import { COULD_NOT_UPDATE } from "./cycle";
import { addOwed, joinOwed } from "./owed";
import { UPDATE_PLAN_NEXT } from "./routes";

const NOW = () => new Date("2026-12-08T12:00:00+05:30"); // Tuesday noon; Saturday is 2026-12-12
const SAT = "2026-12-12";
const fixture = () => JSON.parse(readFileSync(join(import.meta.dir, "../../evals/families/family-b.json"), "utf8"));

/** A read that saves one soft need for the son, at every meal or at the meals given. */
const rule = (text: string, meals: string[] = []) => ({ needs: { upsert: [{ node: "son", text, hard: false, scope: "plate", ...(meals.length ? { meals } : {}), said: { quote: text } }] }, saved: [text] });
/** A read that changes Saturday's meal this time only. */
const touch = (meal: string, want: string) => ({ touches: [{ date: SAT, meal, want, keep: "this_time" }], saved: [`${want} on Saturday ${meal.toLowerCase()}.`] });
/** A read with only a question about the plan. */
const question = { plan_question: "what's for lunch on saturday?", plan_meals: [{ date: SAT, meal: "Lunch" }], saved: [] };
const ids = (req: ModelRequest) => [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
/** Every meal it is asked to plan, made with these dishes for everyone at it. */
const planned = (dishes: string[]) => (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: [],
  plates: ["self", "son", "husband", "father-in-law", "father"].map((who) => ({ who, dishes })) })) });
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
const owed = (k: Kit) => joinOwed(k.planner.week.households.owed().entries);
const planning = (purposes: string[]) => purposes.filter((p) => p !== "read");

describe("tell saves, update_plan re-plans", () => {
  it("three rule messages: three silent answers with update_plan (no saved line), no plan change until update_plan; one update_plan re-plans once", async () => {
    const model = fakeModel({ read: [rule("Yash likes pasta"), rule("Yash likes idli"), rule("Yash likes dosa")],
      revise: [planned(["Pasta", "Moong dal"])], plan: [planned(["Pasta", "Moong dal"])], score: [failsLunchOnce()] });
    const k = await home(model);
    const before = dishes(k);
    const replies = [await tell(k, "Yash likes pasta"), await tell(k, "he also likes idli"), await tell(k, "and dosa")];
    // No saved line (owner 18 Dec): nothing of tell's own; update_plan's message is the reply, nothing said before it.
    for (const r of replies) { expect(r.message).toBeUndefined(); expect(r.next).toBe(UPDATE_PLAN_NEXT); expect(r.plan_update?.meals).toContainEqual({ date: SAT, meal: "Lunch" }); }
    // Only reads (and their checks) ran: no plan was made, nothing on the plan changed.
    expect(planning(model.purposes())).toEqual([]);
    expect(dishes(k)).toEqual(before);
    expect(owed(k).needs.length).toBe(3);
    const done = await k.op("update_plan");
    expect(done.ok).toBe(true);
    // After the first plan (owner 19 Dec): no message, the change as facts for the Butler's own words.
    expect(done.message).toBeUndefined();
    expect(done.facts.changed.map((m: any) => `${m.date} ${m.meal}`)).toEqual([`${SAT} Lunch`]);
    expect(done.changed.length).toBe(1);
    expect(meal(k, "Lunch").dishes).toEqual(["Pasta", "Moong dal"]);
    // One re-check: scored, and one revise round for the failing lunch.
    expect(planning(model.purposes()).filter((p) => p === "revise").length).toBe(1);
    expect(k.planner.week.households.owed().entries).toEqual([]);
    const again = await k.op("update_plan");
    expect(again).toMatchObject({ ok: true, nothing_owed: true });
    expect(again.message).toBeUndefined();
  });

  it("a this_time change is owed for that meal only; update_plan changes only it", async () => {
    const model = fakeModel({ read: [touch("Dinner", "rajma")], plan: [planned(["Rajma", "Rice"])], revise: [planned(["Rajma", "Rice"])],
      score: [allPass([])], reply: [{ message: "Saturday dinner is rajma rice now.", question: null }] });
    const k = await home(model);
    const before = dishes(k);
    const r = await tell(k, "change Saturday dinner to rajma");
    expect(r.plan_update).toEqual({ meals: [{ date: SAT, meal: "Dinner" }], about: "this Saturday's dinner only" });
    // The answer itself says to call update_plan, first, ahead of the focus.
    expect(r.next).toMatch(/planner_update_plan/);
    expect(Object.keys(r).indexOf("next")).toBeLessThan(Object.keys(r).indexOf("focus"));
    // No saved line, before the plan or in it (owner 18 Dec): update_plan's message says what the meal became.
    expect(String(r.message ?? "")).not.toMatch(/Saved/);
    expect(owed(k).targets[0]).not.toHaveProperty("said");
    expect(dishes(k)).toEqual(before);
    expect(owed(k)).toMatchObject({ targets: [{ date: SAT, meal: "Dinner", want: "rajma" }], meals: [] });
    const done = await k.op("update_plan");
    expect(done.ok).toBe(true);
    expect(done.message).toBeUndefined();
    expect(done.facts.changed).toEqual([{ date: SAT, day: "Saturday", meal: "Dinner", dishes: "Rajma, Rice", limits: ["my dad: No eggs or mushrooms for him"] }]);
    expect(JSON.stringify(done.facts)).not.toMatch(/Saved/);
    expect(meal(k, "Dinner").dishes).toEqual(["Rajma", "Rice"]);
    expect(meal(k, "Breakfast").dishes).toEqual(before.Breakfast);
    expect(meal(k, "Lunch").dishes).toEqual(before.Lunch);
    expect(done.changed.length).toBe(1);
  });

  it("a meal touched by a lasting change never says \"Saved for this <day> only\"", async () => {
    const lasting = { touches: [{ date: SAT, meal: "Dinner", want: "rajma", keep: "from_now" }], saved: ["rajma at dinner from now on."] };
    const model = fakeModel({ read: [lasting], plan: [planned(["Rajma", "Rice"])], revise: [planned(["Rajma", "Rice"])],
      score: [allPass([])], reply: [{ message: "Saturday dinner is rajma rice now.", question: null }] });
    const k = await home(model);
    const r = await tell(k, "from now on we have rajma at dinner");
    expect(String(r.message ?? "")).not.toContain("only.");
  });

  it("update_plan given meals re-plans only those; other owed entries stay owed", async () => {
    const model = fakeModel({ read: [touch("Dinner", "rajma")], plan: [planned(["Rajma", "Rice"])], revise: [planned(["Rajma", "Rice"])],
      score: [allPass([])], reply: [{ message: "Saturday dinner is rajma rice now.", question: null }] });
    const k = await home(model);
    const before = dishes(k);
    const h = k.planner.week.households;
    h.setOwed(addOwed(h.owed(), { targets: [], meals: [`${SAT} Lunch`], who: ["son"], needs: ["yash-likes-dosa"] }), "test");
    const r = await tell(k, "change Saturday dinner to rajma");
    // tell names everything owed at that moment: the lunch rule's meal too.
    expect(r.plan_update.meals).toEqual([{ date: SAT, meal: "Dinner" }, { date: SAT, meal: "Lunch" }]);
    expect(r.plan_update.about).toBe("this Saturday's dinner only and upcoming lunches");
    const done = await k.op("update_plan", { meals: [{ date: SAT, meal: "Dinner" }, { date: "2026-12-13", meal: "Dinner" }] });
    expect(done.ok).toBe(true);
    expect(meal(k, "Dinner").dishes).toEqual(["Rajma", "Rice"]);
    expect(meal(k, "Lunch").dishes).toEqual(before.Lunch);
    expect(owed(k)).toMatchObject({ targets: [], meals: [`${SAT} Lunch`], needs: ["yash-likes-dosa"] });
  });

  it("update_plan given one of a rule's meals keeps its other meals owed, for a later update_plan", async () => {
    const SUN = "2026-12-13";
    const model = fakeModel({ read: [rule("Yash likes pasta at lunch", ["Lunch"]), { touches: [{ date: "", meal: "Breakfast", want: "poha", keep: "option" }], saved: ["Poha as a breakfast option."] }],
      revise: [planned(["Pasta", "Moong dal"])], plan: [planned(["Pasta", "Moong dal"])], score: [failsLunchOnce("yash-likes-pasta-at-lunch"), allPass([])] });
    const k = await home(model);
    k.planner.week.plans.save([{ ...meal(k, "Lunch"), date: SUN }], "test");
    const r = await tell(k, "Yash likes pasta at lunch");
    expect(r.plan_update).toEqual({ meals: [{ date: SAT, meal: "Lunch" }, { date: SUN, meal: "Lunch" }], about: "upcoming lunches" });
    const done = await k.op("update_plan", { meals: [{ date: SAT, meal: "Lunch" }] });
    expect(done.ok).toBe(true);
    expect(meal(k, "Lunch").dishes).toEqual(["Pasta", "Moong dal"]);
    // Sunday lunch stays owed, with the rule's need.
    expect(owed(k)).toMatchObject({ meals: [`${SUN} Lunch`], needs: ["yash-likes-pasta-at-lunch"] });
    const next = await tell(k, "add poha as a breakfast option");
    expect(next.plan_update).toEqual({ meals: [{ date: SUN, meal: "Lunch" }], about: "upcoming lunches" });
    const later = await k.op("update_plan", { meals: next.plan_update.meals });
    expect(later.ok).toBe(true);
    expect(k.planner.week.households.owed().entries).toEqual([]);
  });

  it("a rule about lunch owes only the lunches it is about; update_plan leaves the other meals", async () => {
    const model = fakeModel({ read: [rule("Yash likes pasta at lunch", ["Lunch"])], revise: [planned(["Pasta", "Moong dal"])], plan: [planned(["Pasta", "Moong dal"])],
      score: [failsLunchOnce("yash-likes-pasta-at-lunch")] });
    const k = await home(model);
    const before = dishes(k);
    const r = await tell(k, "Yash likes pasta at lunch");
    expect(r.plan_update).toEqual({ meals: [{ date: SAT, meal: "Lunch" }], about: "upcoming lunches" });
    expect(owed(k).meals).toEqual([`${SAT} Lunch`]);
    await k.op("update_plan");
    expect(meal(k, "Breakfast").dishes).toEqual(before.Breakfast);
    expect(meal(k, "Dinner").dishes).toEqual(before.Dinner);
  });

  it("an option, and a fact about no planned meal, owe nothing: no update_plan", async () => {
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
    expect(k.planner.week.households.owed().entries).toEqual([]);
    expect(dishes(k)).toEqual(before);
    expect(planning(model.purposes())).toEqual([]);
  });

  it("the fallback: owed changes with no update_plan are re-planned before a plan question is answered", async () => {
    const model = fakeModel({ read: [rule("Yash likes pasta"), question], revise: [planned(["Pasta", "Moong dal"])], plan: [planned(["Pasta", "Moong dal"])],
      score: [failsLunchOnce()], reply: [{ message: "Saturday lunch is pasta.", question: null }] });
    const k = await home(model);
    await tell(k, "Yash likes pasta");
    expect(meal(k, "Lunch").dishes).not.toEqual(["Pasta", "Moong dal"]);
    const r = await tell(k, "what's for lunch on saturday?");
    expect(meal(k, "Lunch").dishes).toEqual(["Pasta", "Moong dal"]);
    expect(r.plan_update).toBeNull();
    // Answered from the meals, as facts (owner 19 Dec).
    expect(r.message).toBeUndefined();
    expect(r.facts.meals).toEqual([{ date: SAT, day: "Saturday", meal: "Lunch", dishes: "Pasta, Moong dal", limits: ["my dad: No eggs or mushrooms for him"] }]);
    expect(k.planner.week.households.owed().entries).toEqual([]);
  });

  it("the fallback: the plan op re-plans what is owed before it answers", async () => {
    const model = fakeModel({ read: [rule("Yash likes pasta")], revise: [planned(["Pasta", "Moong dal"])], plan: [planned(["Pasta", "Moong dal"])], score: [failsLunchOnce()] });
    const k = await home(model);
    await tell(k, "Yash likes pasta");
    await k.op("plan", { from: SAT, days: 1 });
    expect(meal(k, "Lunch").dishes).toEqual(["Pasta", "Moong dal"]);
    expect(k.planner.week.households.owed().entries).toEqual([]);
  });

  it("update_plan failing (model down) answers { ok: false } with the reason as a fact and keeps what is owed", async () => {
    const answers: Record<string, unknown[]> = { read: [rule("Yash likes pasta")] };
    const model = fakeModel(answers); // no score or plan answer: the re-plan fails
    const k = await home(model);
    await tell(k, "Yash likes pasta");
    const done = await k.op("update_plan");
    expect(done).toMatchObject({ ok: false, facts: { failed: COULD_NOT_UPDATE } });
    expect(owed(k).needs.length).toBe(1);
  });

  it("a rule saved while update_plan runs stays owed", async () => {
    let k: Kit | null = null;
    let landed = false;
    const first = failsLunchOnce();
    const score = () => {
      // A tell lands while the re-plan is between its model calls.
      if (!landed && k) { landed = true; const h = k.planner.week.households; h.setOwed(addOwed(h.owed(), { targets: [], meals: [`${SAT} Dinner`], who: ["son"], needs: ["yash-likes-dosa"] }), "test"); }
      return first();
    };
    const model = fakeModel({ read: [rule("Yash likes pasta")], revise: [planned(["Pasta", "Moong dal"])], plan: [planned(["Pasta", "Moong dal"])], score: [score] });
    k = await home(model);
    await tell(k, "Yash likes pasta");
    const done = await k.op("update_plan");
    expect(done.ok).toBe(true);
    expect(owed(k)).toMatchObject({ meals: [`${SAT} Dinner`], needs: ["yash-likes-dosa"] });
  });

  it("a rule already saved, said again: answered from the saved row as Already noted, never silence; a new rule says no saved line", async () => {
    const model = fakeModel({ read: [rule("Yash likes pasta"), rule("Yash likes pasta"), rule("Yash likes dosa")],
      revise: [planned(["Pasta", "Moong dal"])], plan: [planned(["Pasta", "Moong dal"])], score: [failsLunchOnce()] });
    const k = await home(model);
    const first = await tell(k, "Yash likes pasta");
    expect(first.message).toBeUndefined();
    expect(first.plan_update).not.toBeNull();
    await k.op("update_plan");
    const again = await tell(k, "yes, Yash likes pasta");
    expect(again.message).toBeUndefined();
    expect(again.facts.notes).toEqual(["Already noted: Yash likes pasta.", "The plan already fits that."]);
    expect(again.plan_update ?? null).toBeNull();
    const fresh = await tell(k, "and Yash likes dosa");
    expect(fresh.message).toBeUndefined();
    expect(fresh.plan_update).not.toBeNull();
  });
});
