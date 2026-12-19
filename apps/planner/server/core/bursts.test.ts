// Butler-driven plan updates (spec 2026-12-10-planner-butler-plan-updates-design.md): tell saves what the family said and
// records what the plan owes for it, answering plan_update (the meals owed); update_plan re-plans exactly that, once. A plan question or
// a plan asked for re-plans what is owed first (the fallback). Written from the design, with a made-up family on the
// family-b fixture (a plan out for Saturday, the setup done).
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "../testkit";
import type { ModelCall, ModelRequest } from "../model";
import { allPass, fakeModel, said } from "./fakeModel.fixture";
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
    for (const r of replies) { expect(said(r)).toMatch(/Saved/); expect(said(r)).not.toContain("Updated the plan"); expect(r.plan_update?.meals).toContainEqual({ date: SAT, meal: "Lunch" }); }
    // Only reads (and their checks) ran: no plan was made, nothing on the plan changed.
    expect(planning(model.purposes())).toEqual([]);
    expect(dishes(k)).toEqual(before);
    expect(owed(k).needs.length).toBe(3);
    const done = await k.op("update_plan");
    expect(done.ok).toBe(true);
    // Round 4: what changed is data; the view shows the changed day, no canned "Updated the plan:" title.
    expect(said(done)).not.toContain("Updated the plan:");
    expect(done.view).toContain("• Lunch: Pasta, Moong dal");
    expect(done.changed.length).toBe(1);
    expect(meal(k, "Lunch").dishes).toEqual(["Pasta", "Moong dal"]);
    // One re-check: scored, and one revise round for the failing lunch.
    expect(planning(model.purposes()).filter((p) => p === "revise").length).toBe(1);
    expect(k.planner.week.households.owed().entries).toEqual([]);
    const again = await k.op("update_plan");
    expect(again).toMatchObject({ ok: true, nothing_owed: true, view: null, changed: [] });
    expect(again.message).toBeUndefined();
  });

  // R6-3 (owner, 18 Dec): a like ("Yash likes pasta", above) may change the family's shared lunch; a wish about one person's amount
  // or nutrition goal changes only their plate (live run 11: "Viru wants to eat a bit lighter" changed Ekta's plates).
  it("a wish about one person's amount (eat lighter) re-plans their plate only; every other plate is kept", async () => {
    const lighter = { needs: { upsert: [{ node: "husband", text: "Eats lighter", hard: false, scope: "plate", nutrients: ["kcal"], said: { quote: "he wants to eat lighter" } }] }, saved: ["Eats lighter"] };
    const model = fakeModel({ read: [lighter], revise: [planned(["Clear soup"])], plan: [planned(["Clear soup"])], score: [failsLunchOnce("eats-lighter")] });
    const k = await home(model);
    const plates = () => Object.fromEntries(meal(k, "Lunch").plates.map((p) => [p.who, p.dishes]));
    const before = plates();
    await tell(k, "he wants to eat lighter");
    expect(owed(k).who).toEqual(["husband"]);
    const done = await k.op("update_plan");
    expect(done.ok).toBe(true);
    const now = plates();
    expect(now.husband).toEqual(["Clear soup"]);
    for (const [who, d] of Object.entries(before)) if (who !== "husband") expect(now[who]).toEqual(d);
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
    // The saved line is never a message of its own ahead of the plan (live cosmic-grove 11 Dec): update_plan's message opens with it.
    expect(said(r)).not.toContain("Saved for this Saturday only.");
    expect(owed(k).targets[0].said).toBe("Saved for this Saturday only.");
    expect(dishes(k)).toEqual(before);
    expect(owed(k)).toMatchObject({ targets: [{ date: SAT, meal: "Dinner", want: "rajma" }], meals: [] });
    const done = await k.op("update_plan");
    expect(done.ok).toBe(true);
    expect(done.saved).toEqual(["Saved for this Saturday only."]);
    expect(done.changed).toMatchObject([{ day: "Saturday", meal: "Dinner", to: ["Rajma", "Rice"] }]);
    expect(done.view).toContain("• Dinner: Rajma, Rice");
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
    expect(said(r)).not.toContain("only.");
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
    expect(said(r)).toContain("Pasta");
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

  it("update_plan failing (model down) answers { ok: false, notes } and keeps what is owed", async () => {
    const answers: Record<string, unknown[]> = { read: [rule("Yash likes pasta")] };
    const model = fakeModel(answers); // no score or plan answer: the re-plan fails
    const k = await home(model);
    await tell(k, "Yash likes pasta");
    const done = await k.op("update_plan");
    expect(done).toMatchObject({ ok: false, notes: [COULD_NOT_UPDATE], view: null });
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
    expect(said(first)).toContain("Saved");
    await k.op("update_plan");
    const again = await tell(k, "yes, Yash likes pasta");
    expect(said(again)).toContain("Already noted: Yash likes pasta.");
    expect(said(again)).not.toContain("The plan already fits that.");
    expect(again.plan_update ?? null).toBeNull();
    const fresh = await tell(k, "and Yash likes dosa");
    expect(said(fresh)).toContain("Saved");
    expect(said(fresh)).not.toContain("Already noted");
  });
});
