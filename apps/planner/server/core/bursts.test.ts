// The chat path after the setup (spec 2026-12-21-simple-chat-path-design.md, owner decisions 21 Dec): three tools, no read.
// planner_tell saves a lasting preference exactly as its fields give it and changes no meal (its answer lists the planned meals a
// hard rule saved now goes against, as information); update_plan changes only the dated meals it names, scored once and revised
// once at most; get_plan reads the plan, the numbers and the saved preferences. Written from the design, with a made-up family on
// the family-b fixture (a plan out for Saturday, the setup done).
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "../testkit";
import type { ModelCall, ModelRequest } from "../model";
import { allPass, fakeModel, scorerItems } from "./fakeModel.fixture";
import { COULD_NOT_UPDATE } from "./cycle";
import { BREAKS_SAY } from "./routes";

const NOW = () => new Date("2026-12-08T12:00:00+05:30"); // Tuesday noon; Saturday is 2026-12-12
const SAT = "2026-12-12";
const fixture = () => JSON.parse(readFileSync(join(import.meta.dir, "../../evals/families/family-b.json"), "utf8"));
const ids = (req: ModelRequest) => [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
/** Every meal it is asked to plan, made with these dishes for everyone at it. */
const planned = (dishes: string[]) => (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: [],
  plates: ["self", "son", "husband", "father-in-law", "father"].map((who) => ({ who, dishes })) })) });

async function home(model: ModelCall) {
  const k = await boot({ model, now: NOW });
  const f = fixture();
  k.planner.week.households.save({ household: { tree: f.tree, routine: f.routine, weights: f.weights, bars: f.bars }, setup: f.setup }, "fixture");
  k.planner.week.plans.save(f.plans, "fixture");
  return k;
}
type Kit = Awaited<ReturnType<typeof home>>;
const meal = (k: Kit, name: string) => k.planner.week.plans.list(SAT, SAT).find((m) => m.meal === name)!;
const dishes = (k: Kit) => Object.fromEntries(["Breakfast", "Lunch", "Dinner"].map((m) => [m, meal(k, m).dishes]));
const needsOf = (k: Kit, node: string) => k.planner.week.households.load().household.tree.find((n: { id: string }) => n.id === node)!.needs;
const refusal = async (p: Promise<unknown>): Promise<string> => { try { const r = await p as any; return String(r?.error ?? r?.reason ?? JSON.stringify(r)); } catch (e) { return String((e as Error).message); } };

describe("planner_tell: a lasting preference saved as given", () => {
  it("a wish is a soft need for the person named, at the meals named, with their words; no model call and no meal changes", async () => {
    const model = fakeModel({});
    const k = await home(model);
    const before = dishes(k);
    const r = await k.op("tell", { who: "Yash", meals: ["Lunch"], what: "pasta now and then", kind: "wish" });
    expect(r).toMatchObject({ ok: true, saved: "pasta now and then" });
    expect(r.breaks).toBeUndefined();
    const need = needsOf(k, "son").find((n: { text: string }) => n.text === "pasta now and then");
    expect(need).toMatchObject({ hard: false, meals: ["Lunch"], said: { quote: "pasta now and then" } });
    expect(model.purposes()).toEqual([]);
    expect(dishes(k)).toEqual(before);
  });

  it("never is a hard rule kept as no <what>; the planned meals it goes against are listed, and nothing in the plan changes", async () => {
    const model = fakeModel({});
    const k = await home(model);
    const before = dishes(k);
    const r = await k.op("tell", { who: "family", what: "paneer", kind: "never" });
    expect(r.ok).toBe(true);
    expect(r.saved).toBe("no paneer");
    expect(needsOf(k, "household").find((n: { text: string }) => n.text === "no paneer")).toMatchObject({ hard: true });
    expect(r.breaks).toEqual([{ date: SAT, day: "Saturday", meal: "Dinner", dishes: "Phulka, Paneer bhurji" }]);
    expect(r.breaks_say).toBe(BREAKS_SAY);
    expect(dishes(k)).toEqual(before);
    expect(model.purposes()).toEqual([]);
  });

  it("a never already worded \"no X\" is kept as said; a rule the plan already keeps lists no breaks", async () => {
    const k = await home(fakeModel({}));
    const r = await k.op("tell", { who: "Yash", what: "no mushrooms", kind: "never" });
    expect(r.saved).toBe("no mushrooms");
    expect(r.breaks).toBeUndefined();
  });

  it("always is a hard rule as said; a person's daily target is saved as their number", async () => {
    const k = await home(fakeModel({}));
    const always = await k.op("tell", { who: "Manish", meals: ["Breakfast"], what: "fruit with breakfast", kind: "always" });
    expect(always.ok).toBe(true);
    expect(needsOf(k, "husband").find((n: { text: string }) => n.text === "fruit with breakfast")).toMatchObject({ hard: true, meals: ["Breakfast"] });
    const target = await k.op("tell", { who: "Lata", what: "more protein", kind: "target", target: { nutrient: "protein", amount: 60, bound: "at_least" } });
    expect(target.ok).toBe(true);
    const self = k.planner.week.households.load().household.tree.find((n: { id: string }) => n.id === "self")!;
    expect(self.targets).toMatchObject([{ id: "self:protein_g", nutrient: "protein_g", min: 60 }]);
    expect(target.saved).toBe("at least 60 g protein a day");
  });

  it("someone not in the family, or a kind or target it cannot save, is refused with what it takes", async () => {
    const k = await home(fakeModel({}));
    expect(await refusal(k.op("tell", { who: "Priya", what: "no onions", kind: "never" }))).toContain("who must be someone in the family");
    expect(await refusal(k.op("tell", { who: "Yash", what: "pasta", kind: "sometimes" }))).toContain("kind must be wish, always, never or target");
    expect(await refusal(k.op("tell", { who: "Yash", kind: "target", target: { nutrient: "sugar", amount: 10, bound: "at_most" } }))).toContain("target.nutrient");
    expect(await refusal(k.op("tell", { who: "Yash", kind: "target", target: { nutrient: "protein", amount: 0, bound: "at_least" } }))).toContain("target.amount");
  });

  it("remove drops a saved preference by the id get_plan lists; an unknown id is refused", async () => {
    const k = await home(fakeModel({}));
    await k.op("tell", { who: "Yash", what: "pasta now and then", kind: "wish" });
    await k.op("tell", { who: "Lata", what: "more protein", kind: "target", target: { nutrient: "protein", amount: 60, bound: "at_least" } });
    const listed = (await k.op("get_plan", {})).preferences as { id: string; who: string; kind: string; what: string }[];
    const wish = listed.find((p) => p.what === "pasta now and then")!;
    expect(wish).toMatchObject({ who: "Yash", kind: "wish" });
    const target = listed.find((p) => p.kind === "target")!;
    expect(target).toMatchObject({ id: "self:protein_g", who: "Lata", what: "at least 60 g protein a day" });
    expect(await k.op("tell", { remove: wish.id })).toMatchObject({ ok: true, removed: "pasta now and then" });
    expect(await k.op("tell", { remove: target.id })).toMatchObject({ ok: true, removed: "at least 60 g protein a day" });
    const after = (await k.op("get_plan", {})).preferences as { id: string }[];
    expect(after.map((p) => p.id)).not.toContain(wish.id);
    expect(after.map((p) => p.id)).not.toContain(target.id);
    expect(await refusal(k.op("tell", { remove: "nothing-like-this" }))).toContain("remove must be the id of a saved preference");
  });
});

describe("get_plan: read only", () => {
  it("the plan for the days asked, the Week page link and the saved preferences; nothing planned or saved", async () => {
    const model = fakeModel({});
    const k = await home(model);
    const before = JSON.stringify(k.planner.week.households.load());
    const r = await k.op("get_plan", { from: SAT, days: 1 });
    expect(r.ok).toBe(true);
    expect(r.facts.meals.map((m: { meal: string }) => m.meal)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(r.facts.week_link).toBeDefined();
    expect(r.preferences.length).toBeGreaterThan(0);
    expect(r.preferences.every((p: { id: string; kind: string }) => p.id && ["rule", "wish", "target"].includes(p.kind))).toBe(true);
    expect(JSON.stringify(k.planner.week.households.load())).toBe(before);
    expect(model.purposes()).toEqual([]);
  });
});

describe("update_plan: only the meals named", () => {
  it("the planner is given only the dated meals named, with the request in their words; scored once; other meals stay", async () => {
    const model = fakeModel({ plan: [planned(["Rajma", "Rice"])], score: [allPass([])] });
    const k = await home(model);
    const before = dishes(k);
    const done = await k.op("update_plan", { change: "rajma for Saturday dinner", meals: [{ date: SAT, meal: "Dinner" }] });
    expect(done.ok).toBe(true);
    expect(ids(model.calls.find((c) => c.purpose === "plan")!)).toEqual([`${SAT}|Dinner`]);
    expect(model.calls.find((c) => c.purpose === "plan")!.user).toContain('What the family asked now, about the meals listed to plan: "rajma for Saturday dinner"');
    expect(model.purposes()).toEqual(["plan", "score"]);
    expect(done.facts.changed).toMatchObject([{ day: "Saturday", meal: "Dinner", dishes: "Rajma, Rice" }]);
    expect(meal(k, "Dinner").dishes).toEqual(["Rajma", "Rice"]);
    expect(meal(k, "Lunch").dishes).toEqual(before.Lunch);
    expect(meal(k, "Breakfast").dishes).toEqual(before.Breakfast);
  });

  it("a hard rule saved earlier that a named meal breaks is never added to the change: only the named meals are planned", async () => {
    const model = fakeModel({ plan: [planned(["Idli", "Sambar"])], score: [allPass([])] });
    const k = await home(model);
    await k.op("tell", { who: "family", what: "paneer", kind: "never" });
    await k.op("update_plan", { change: "idli for Saturday breakfast", meals: [{ date: SAT, meal: "Breakfast" }] });
    expect(ids(model.calls.find((c) => c.purpose === "plan")!)).toEqual([`${SAT}|Breakfast`]);
    expect(meal(k, "Dinner").dishes).toEqual(["Phulka", "Paneer bhurji"]);
  });

  it("what the planner left out goes to the Butler as it wrote it", async () => {
    const plan = (req: ModelRequest) => ({ ...planned(["Phulka", "Paneer bhurji"])(req), left_out: [{ what: "pasta for Yash", why: "Saturday dinner is roti and sabzi for this family" }] });
    const model = fakeModel({ plan: [plan], score: [allPass([])] });
    const k = await home(model);
    const done = await k.op("update_plan", { change: "pasta for Yash on Saturday night", meals: [{ date: SAT, meal: "Dinner" }] });
    expect(done.ok).toBe(true);
    expect(done.facts.left_out).toEqual([{ what: "pasta for Yash", why: "Saturday dinner is roti and sabzi for this family" }]);
    expect(done.facts_say).toContain("`left_out` is what the planner could not fit and why");
  });

  it("a failing meal is revised once and the revise goes out unscored", async () => {
    let n = 0;
    const score = (req: ModelRequest) => ({ items: scorerItems(req).map(({ id, key }) => (n++ === 0 && key === `${SAT} Dinner`
      ? { id, fail: true, why: "two mains", change: "one main", quality: 1 } : { id, fail: false, why: "fine", change: "", quality: 3 })) });
    const model = fakeModel({ plan: [planned(["Rajma", "Paneer bhurji", "Rice"])], revise: [planned(["Rajma", "Rice"])], score: [score] });
    const k = await home(model);
    const done = await k.op("update_plan", { change: "rajma for Saturday dinner", meals: [{ date: SAT, meal: "Dinner" }] });
    expect(done.ok).toBe(true);
    expect(model.purposes().filter((p) => p !== "contents")).toEqual(["plan", "score", "revise"]);
    expect(meal(k, "Dinner").dishes).toEqual(["Rajma", "Rice"]);
  });

  it("update_plan failing (model down) answers { ok: false, facts: { failed } } and changes nothing", async () => {
    const k = await home(fakeModel({}));
    const before = dishes(k);
    const done = await k.op("update_plan", { change: "rajma for Saturday dinner", meals: [{ date: SAT, meal: "Dinner" }] });
    expect(done).toMatchObject({ ok: false, facts: { failed: COULD_NOT_UPDATE } });
    expect(dishes(k)).toEqual(before);
    expect(done.facts.failed).toContain("Ask me again in a few minutes");
  });
});
