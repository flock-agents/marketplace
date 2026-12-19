// The planner's own nutrition question (owner, 17 Dec). Written from the owner's words before the code:
//   - "the soft wish should ask the follow up question. If they dont give a number it stays soft." A nutrition wish with no number is
//     saved soft at once and the planner asks ONE follow-up for a number (it never suggests one). A number in the reply is a firm
//     target (the normal path, the wish it answers gone); no number, "no idea" or no reply: it stays soft. Asked once per wish.
//   - Weight loss for a child: never asked for a number, never planned as a deficit; handed back to the family as a fact.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import type { Need, TreeNode } from "./types";

const NOW = () => new Date("2026-12-17T10:00:00");
const HOME = { usuallyHome: true };
const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: HOME, said: [], ...extra });
const TREE = [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: HOME, said: [], nutrition: { on: true } },
  person("self", "Viru", { sex: "man", adult: true }), person("wife", "Ekta", { sex: "woman", adult: true }), person("son", "Anay", { age: 9, sex: "man" })];
const ROUTINE = { meals: [{ name: "Breakfast", usual: "idli or poha" }, { name: "Lunch", usual: "roti sabzi dal" }, { name: "Dinner", usual: "light" }], where: [], cooks: [], words: [] };
const read = (extra: object) => ({ answered: [], saved: [], plan_ok: false, touches: [], ...extra });
const wish = (node: string, text: string, extra: object = {}) => ({ node, text, meals: [], hard: false, scope: "range", nutrients: ["protein_g"], said: { quote: text, by: "Viru" }, ...extra });

async function home(reads: object[], o: { tree?: object[]; facts?: object; answers?: Record<string, unknown[]> } = {}) {
  const model = fakeModel({ read: reads, ...o.answers });
  const k = await boot({ model, now: NOW, ...(o.facts ? { household: async () => o.facts } : {}) });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: { ...stored.household, tree: (o.tree ?? TREE) as never, routine: ROUTINE as never },
    setup: { ...stored.setup, firstPlan: { from: "2026-12-10", to: "2026-12-16" }, settledAt: "2026-12-11T10:00:00.000Z" } }, "test");
  return { k, model };
}
const tree = (k: Awaited<ReturnType<typeof boot>>) => k.planner.week.households.load().household.tree as TreeNode[];
const needsOf = (k: Awaited<ReturnType<typeof boot>>, id: string): Need[] => tree(k).find((n) => n.id === id)?.needs ?? [];
let line = 0;
const say = (k: Awaited<ReturnType<typeof boot>>, text: string) => k.op("tell", { lines: [{ id: String(++line), text, who: "Viru" }] });

describe("a nutrition wish with no number (owner, 17 Dec)", () => {
  it("is saved soft at once and the planner asks one follow-up for a number, never suggesting one; the next read sees the question", async () => {
    const { k, model } = await home([read({ needs: { upsert: [wish("wife", "More protein")] } }), read({})]);
    const told = await say(k, "Ekta needs more protein");
    expect(needsOf(k, "wife").map((x) => [x.text, x.hard])).toEqual([["More protein", false]]);
    // One short ask for the number (owner, 20 Dec: no snack offer).
    const ask = told.ask.find((a: { id: string }) => a.id === "nutrition_ask");
    expect(ask?.text).toBe("Does Ekta have a daily number in mind for protein?");
    expect(told.ask.filter((a: { id: string }) => a.id === "nutrition_ask").length).toBe(1);
    expect(ask.text).not.toMatch(/\d/);
    expect(model.calls[0].system).not.toContain('"snack_yes"');
    // The family's next line is read with the question open.
    await say(k, "hmm");
    expect(model.calls[1].user).toContain("Does Ekta have a daily number in mind for protein?");
  });

  it("update_plan's answer carries the ask tell opened: the Butler replies after it, so the ask is never dropped (live 10 t3)", async () => {
    const { k } = await home([read({ needs: { upsert: [wish("wife", "More protein")] } })]);
    const told = await say(k, "Ekta needs more protein");
    const ask = told.ask.find((a: { id: string }) => a.id === "nutrition_ask");
    expect(ask).toBeTruthy();
    const up = await k.op("update_plan", told.plan_update ?? {});
    expect(up.ask.filter((a: { id: string }) => a.id === "nutrition_ask")).toEqual([ask]);
    // Sent once (review R4-5): a later update_plan before the family's reply (the fallback, another Butler call) does not repeat it.
    const again = await k.op("update_plan", {});
    expect((again.ask ?? []).filter((a: { id: string }) => a.id === "nutrition_ask")).toEqual([]);
    // Still open for the family's reply.
    expect(k.planner.week.households.load().setup.nutritionAsk?.text).toBe(ask.text);
  });

  it("a number in the reply is a firm target, the wish it answers gone; never asked again", async () => {
    const target = { node: "wife", nutrient: "protein_g", min: 70, max: null, quote: "about 70 g a day" };
    const { k } = await home([read({ needs: { upsert: [wish("wife", "More protein")] } }), read({ nutrition: { targets: { upsert: [target] } } })]);
    await say(k, "Ekta needs more protein");
    const told = await say(k, "about 70 g a day");
    const ekta = tree(k).find((n) => n.id === "wife")!;
    expect(ekta.targets?.map((t) => [t.nutrient, t.min])).toEqual([["protein_g", 70]]);
    expect(ekta.needs).toEqual([]);
    // The number part is answered and closed; nothing is left to ask.
    expect(told.ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
    expect(k.planner.week.households.load().setup.nutritionAsk?.number ?? []).toEqual([]);
  });

  it("no number (\"no idea\"): it stays soft, and the same wish said again is never asked about again", async () => {
    const saved: { id?: string } = {};
    const { k } = await home([read({ needs: { upsert: [wish("wife", "More protein")] } }), read({ number_none: true }),
      () => read({ needs: { upsert: [{ ...wish("wife", "More protein, she is always tired"), id: saved.id }] } })]);
    await say(k, "Ekta needs more protein");
    const told = await say(k, "no idea");
    expect(needsOf(k, "wife").map((x) => x.text)).toEqual(["More protein"]);
    expect(told.ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
    expect(tree(k).find((n) => n.id === "wife")!.targets ?? []).toEqual([]);
    saved.id = needsOf(k, "wife")[0].id;
    const later = await say(k, "she really needs more protein, she is always tired");
    expect(needsOf(k, "wife").map((x) => x.id)).toEqual([saved.id]);
    expect(later.ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
  });

  // Live run 8 bug 8: "80 g a day." became a target and her soft "more protein" stayed; the snack-only reply had closed the whole ask.
  it("a firm target saved for a person and nutrient replaces their soft wish for it, asked for or not", async () => {
    const more = { id: "more-protein", text: "more protein", meals: [], hard: false, nutrients: ["protein_g"], scope: "range", said: { quote: "Ekta needs more protein", by: "Viru" } };
    const fibre = { ...more, id: "more-fibre", text: "more fibre", nutrients: ["fibre_g"] };
    const withWish = TREE.map((n) => (n.id === "wife" ? { ...n, needs: [more, fibre] } : n));
    const { k } = await home([read({ nutrition: { targets: { upsert: [{ node: "wife", nutrient: "protein_g", min: 80, max: null, quote: "80 g a day" }] } } })], { tree: withWish });
    await say(k, "80 g a day for Ekta");
    expect(needsOf(k, "wife").map((x) => x.id)).toEqual(["more-fibre"]);
    expect(tree(k).find((n) => n.id === "wife")!.targets?.map((t) => [t.nutrient, t.min])).toEqual([["protein_g", 80]]);
  });

  it("an answer that is not the number leaves the number question, asked once more, then never", async () => {
    const { k } = await home([read({ needs: { upsert: [wish("wife", "More protein")] } }), read({}), read({}), read({})]);
    await say(k, "Ekta needs more protein");
    const again = await say(k, "she eats well otherwise");
    expect(again.ask.find((a: { id: string }) => a.id === "nutrition_ask")?.text).toBe("Does Ekta have a daily number in mind for protein?");
    expect(k.planner.week.households.load().setup.nutritionAsk?.number.map((e) => e.who)).toEqual(["wife"]);
    const after = await say(k, "ok thanks");
    expect(after.ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
    expect(k.planner.week.households.load().setup.nutritionAsk ?? null).toBeNull();
    expect((await say(k, "fine")).ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
    expect(needsOf(k, "wife").map((x) => x.text)).toEqual(["More protein"]);
  });

  it("\"no number\" closes the number part at once; the read is told how to say it", async () => {
    const { k, model } = await home([read({ needs: { upsert: [wish("self", "Eat a bit lighter", { nutrients: ["kcal"] })] } }), read({ number_none: true }), read({})]);
    await say(k, "I want to eat a bit lighter");
    const told = await say(k, "no number, just lighter");
    expect(told.ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
    expect(model.calls[0].system).toContain('"number_none"');
  });

  it("weight loss for a child: never asked for a number, never saved as a wish to plan; handed back to the family as a fact", async () => {
    const { k } = await home([read({ needs: { upsert: [wish("son", "Lose some weight", { nutrients: ["kcal"], lose_weight: true })] } })]);
    const told = await say(k, "Anay should lose some weight");
    expect(needsOf(k, "son")).toEqual([]);
    expect(told.ask.some((a: { id: string }) => a.id === "nutrition_ask")).toBe(false);
    expect(told.notes.join(" ")).toContain("Anay");
    expect(told.notes.join(" ")).toContain("never plans a child's meals to lose weight");
  });

  // Live eval, 17 Dec: a home whose ages are only in Flock's household facts (none on the tree) was never asked: ages are read
  // from the facts first, as the portions read them.
  it("ages only in the household facts: the adult is asked for a number, the child's weight loss is not kept", async () => {
    const bare = TREE.map((n) => { const { age: _a, adult: _d, ...rest } = n as Record<string, unknown>; return rest; });
    const facts = { "household.people": [{ name: "Viru", relation: "self", age: 41 }, { name: "Ekta", relation: "wife", age: 38 }, { name: "Anay", relation: "son", age: 9, group: "child" }] };
    const a = await home([read({ needs: { upsert: [wish("wife", "More protein")] } })], { tree: bare, facts });
    expect((await say(a.k, "Ekta needs more protein")).ask.find((x: { id: string }) => x.id === "nutrition_ask")?.text).toMatch(/^Does Ekta have a daily number in mind for protein\?/);
    const b = await home([read({ needs: { upsert: [wish("son", "Lose some weight", { nutrients: ["kcal"], lose_weight: true })] } })], { tree: bare, facts });
    const told = await say(b.k, "Anay should lose some weight");
    expect(needsOf(b.k, "son")).toEqual([]);
    expect(told.notes.join(" ")).toContain("never plans a child's meals to lose weight");
  });

  it("an adult's wish to lose weight is asked for a daily calorie number", async () => {
    const { k } = await home([read({ needs: { upsert: [wish("self", "Lose weight", { nutrients: ["kcal"], lose_weight: true })] } })]);
    const told = await say(k, "I want to lose weight");
    expect(needsOf(k, "self").map((x) => [x.text, x.hard, x.loseWeight])).toEqual([["Lose weight", false, true]]);
    expect(told.ask.find((a: { id: string }) => a.id === "nutrition_ask")?.text).toMatch(/^Do you have a daily number in mind for calories\?/);
  });
});

