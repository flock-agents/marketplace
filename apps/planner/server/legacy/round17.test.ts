// Round 17 (owner: as little code-made judgement as possible): a fake model only; neutral households.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { addRule, commit, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";
import { clearRuleImpacts, ruleImpacts } from "./ruleImpact";
import { savePerson } from "./profiles";
import { othersAsk, stayDateAsk } from "./update";
import type { ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NOW = () => new Date(2026, 10, 29, 10);
type Fake = (req: ModelRequest, user: any) => ModelResult | null;
async function home(fake: Fake = () => null) {
  const k = await boot({ model: async (req: ModelRequest) => fake(req, (() => { try { return JSON.parse(req.user); } catch { return {}; } })()) ?? ok({}), now: NOW });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const n of ["Arun", "Nisha"]) savePerson(tx, { name: n }, "t", ch);
    savePerson(tx, { name: "Tara", group: "child" }, "t", ch);
    upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Poha" }] }] }, "t", ch);
    for (const [name, order] of [["Lunch", 30], ["Dinner", 50]] as const) upsertSlot(tx, { name, kind: "main", order, templates: [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }] }, "t", ch);
  });
  return k;
}
const familyDishes = (k: Awaited<ReturnType<typeof home>>, from: string, to: string) =>
  listSlotDays(k.kit.db, { from, to }).flatMap((d) => d.dishes.filter((x) => !x.for_people.length).map((x) => ({ date: d.date, slot: d.slot, dish: x.dish })));

describe("A. a dish saved for one person is that person's dish", () => {
  it("a row of a meal that is no longer a shared meal (an own meal whose rule went) never fills the family's bread", async () => {
    const k = await home();
    // One person's own breakfast, saved under a meal of hers that no longer exists: its kind is the family's bread.
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertLibrary(tx, { name: "Roti with jam", slot: "Tara's breakfast", kind: "Roti", origin: "setup_named" }, "t", ch));
    expect((await k.op("make_plan", { from: "2026-11-30", days: 7 })).ok).toBe(true);
    const at = familyDishes(k, "2026-11-30", "2026-12-06").filter((x) => /jam/i.test(x.dish));
    expect(at).toEqual([]);
  });
  it("a row of a person's own meal still in use is theirs; a row of a shared main meal is the family's anywhere", async () => {
    const k = await home();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      upsertSlot(tx, { name: "Tara's snack", kind: "custom", order: 40, usual_people: ["Tara"], templates: [{ parts: [{ kind: "Roti" }] }] }, "t", ch);
      upsertLibrary(tx, { name: "Roti roll", slot: "Tara's snack", kind: "Roti", origin: "setup_named" }, "t", ch);
      upsertLibrary(tx, { name: "Phulka", slot: "Dinner", kind: "Roti", origin: "setup_named" }, "t", ch);
    });
    expect((await k.op("make_plan", { from: "2026-11-30", days: 7 })).ok).toBe(true);
    const lunch = familyDishes(k, "2026-11-30", "2026-12-06").filter((x) => x.slot !== "Tara's snack");
    expect(lunch.filter((x) => /roll/i.test(x.dish))).toEqual([]);
    expect(lunch.filter((x) => x.slot === "Lunch" && /phulka/i.test(x.dish)).length).toBeGreaterThan(0);
  });
});

/** A fake chooser: for each day's meal of the request, the dishes `pick` gives from that meal's candidates (names as listed);
 *  `u` is the meal's part of the request (its name, candidates) with the meals planned around. */
const chooser = (pick: (meal: any, input: any) => string[]): Fake => (req, user) =>
  req.purpose === "meal plan: choose dishes" ? ok({ meals: user.days.map((m: any) => ({ id: m.id, dishes: pick(m, { ...user.meals.find((x: any) => x.meal === m.meal), planned_around: user.planned_around }), why: "test" })) }) : null;
const sabzis = (k: Awaited<ReturnType<typeof home>>) => commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
  for (const n of ["Bhindi sabzi", "Lauki sabzi", "Aloo gobi"]) for (const slot of ["Lunch", "Dinner"]) upsertLibrary(tx, { name: n, slot, kind: "Sabzi", origin: "setup_named" }, "t", ch);
});

describe("B. the model chooses each meal's dishes from candidates code prepares", () => {
  it("the model's plate is placed; every meal of the range in one request (a week: two, split by days, never by meal)", async () => {
    const asked: any[] = [];
    const k = await home((req, user) => { if (req.purpose === "meal plan: choose dishes") asked.push(user); return chooser((m, u) => u.meal === "Breakfast" ? [u.candidates.find((c: any) => !c.at).dish]
      : [u.candidates.find((c: any) => c.kind === "Roti").dish, m.weekday === "Tuesday" && u.meal === "Lunch" ? "Aloo gobi" : u.meal === "Lunch" ? "Lauki sabzi" : "Bhindi sabzi"])(req, user); });
    sabzis(k);
    expect((await k.op("make_plan", { from: "2026-11-30", days: 7 })).ok).toBe(true);
    expect(asked.filter((x) => !x.days.some((d: any) => d.chosen_before || d.findings)).length).toBe(2);
    const dates = (x: any) => [...new Set(x.days.map((d: any) => d.date))];
    expect([dates(asked[0]).length, dates(asked[1]).length]).toEqual([4, 3]);
    for (const x of asked) for (const date of dates(x)) expect(x.days.filter((d: any) => d.date === date).map((d: any) => d.meal).sort()).toEqual(["Breakfast", "Dinner", "Lunch"]);
    // Every candidate passes the hard rules for someone at the table; the family's own dishes are marked theirs.
    const lunch = asked[0].meals.find((m: any) => m.meal === "Lunch");
    expect(lunch.candidates.filter((c: any) => c.yours).map((c: any) => c.dish)).toEqual(expect.arrayContaining(["Bhindi sabzi", "Lauki sabzi", "Aloo gobi"]));
    // A range of up to 4 days is one request.
    asked.length = 0;
    const k2 = await home((req, user) => { if (req.purpose === "meal plan: choose dishes") asked.push(user); return chooser((_m, u) => [u.candidates[0].dish])(req, user); });
    expect((await k2.op("make_plan", { from: "2026-11-30", days: 4 })).ok).toBe(true);
    // (the repair's requests after it each hold one unit, with why)
    expect(asked.filter((x) => !x.days.some((d: any) => d.chosen_before || d.findings)).length).toBe(1);
    expect(asked[0].days.length).toBe(12);
    const days = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" });
    const at = (date: string, slot: string) => days.find((d) => d.date === date && d.slot === slot)!.dishes.map((x) => x.dish);
    expect(at("2026-12-01", "Lunch")).toContain("Aloo gobi");
    expect(at("2026-12-02", "Dinner")).toContain("Bhindi sabzi");
  });
  it("a request sees the days the other request holds, as planned around it", async () => {
    const seen: any[] = [];
    const k = await home((req, user) => { if (req.purpose === "meal plan: choose dishes") seen.push(user); return chooser((_m, u) => u.meal === "Breakfast" ? [u.candidates[0].dish]
      : [u.candidates.find((c: any) => c.kind === "Roti").dish, "Bhindi sabzi"])(req, user); });
    sabzis(k);
    await k.op("make_plan", { from: "2026-11-30", days: 7 });
    expect(Object.keys(seen[0].planned_around).sort()).toEqual(["2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(Object.keys(seen[1].planned_around)).toContain("2026-12-01");
    expect(seen[1].planned_around["2026-12-01"].Lunch.length).toBeGreaterThan(0);
  });
  it("an answer with findings is asked about once, alone, with what code noticed; the model's second answer is placed as it is, logged (exp.6)", async () => {
    const asked: any[] = [];
    const pick = chooser((m, u) => u.meal !== "Dinner" ? ["Pizza"] : u.candidates.filter((c: any) => (m.not_for[c.dish] ?? []).length === 0).slice(0, 1).map((c: any) => c.dish));
    const k = await home((req, user) => { if (req.purpose === "meal plan: choose dishes") asked.push(user); return pick(req, user); });
    sabzis(k);
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => addRule(tx, { hard: true, what: "avoid", who: "Tara", items: ["potato"], quote: "Tara can't have potato" }, "t", ch));
    clearRuleImpacts();
    expect((await k.op("make_plan", { from: "2026-11-30", days: 7 })).ok).toBe(true);
    // The second ask holds only the meals with findings, each with its earlier plate and what code noticed.
    const again = asked[2];
    expect(again.days.every((d: any) => d.meal !== "Dinner" && d.chosen_before.includes("Pizza") && d.findings.some((f: string) => f.startsWith("Pizza is not one of the listed dishes")))).toBe(true);
    // The model kept it: its choice stands (the finding logged), never the fill's plate.
    const days = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" });
    expect(days.flatMap((d) => d.dishes.map((x) => x.dish))).toContain("Pizza");
    expect(ruleImpacts("mealChoice.findings").some((e) => JSON.stringify(e.before).includes("Pizza is not one of the listed dishes"))).toBe(true);
    expect(ruleImpacts("mealChoice.fallback")).toEqual([]);
  });
  it("who a dish may go against is shown as noticed and kept off them unless the model says; a plate leaving them nothing is asked about once, the model's word placed", async () => {
    let notFor: any = null;
    const asked: any[] = [];
    const k = await home((req, user) => { if (req.purpose === "meal plan: choose dishes") { asked.push(user); notFor ??= user.days.find((d: any) => d.meal === "Dinner")?.not_for; }
      return chooser((_m, u) => u.meal === "Dinner" ? ["Aloo gobi"] : [u.candidates[0].dish])(req, user); });
    sabzis(k);
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => addRule(tx, { hard: true, what: "avoid", who: "Tara", items: ["potato"], quote: "Tara can't have potato" }, "t", ch));
    await k.op("make_plan", { from: "2026-11-30", days: 7 });
    expect(notFor["Aloo gobi"]).toEqual(["Tara"]);
    expect(asked.some((x) => x.days.some((d: any) => d.meal === "Dinner" && (d.findings ?? []).includes("Tara has no dish here that code reads as fitting their rules.")))).toBe(true);
    // The model kept its plate: placed as it chose, Tara kept off the dish code noticed (the model said nothing of who).
    const dinners = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" }).filter((d) => d.slot === "Dinner");
    expect(dinners.every((d) => d.dishes.some((x) => x.dish === "Aloo gobi" && x.not_for.includes("Tara")))).toBe(true);
  });
  it("no answer at all (an older fake, a failed call): the fill's week, as before", async () => {
    const k = await home();
    sabzis(k);
    expect((await k.op("make_plan", { from: "2026-11-30", days: 7 })).ok).toBe(true);
    expect(listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" }).filter((d) => d.dishes.length).length).toBe(21);
  });
});

describe("D-F. edits, stays and notes", () => {
  it("D: the other planned meals a new way would change are one question, never changed", () => {
    expect(othersAsk([{ date: "2026-12-01", slot: "Lunch" }, { date: "2026-12-03", slot: "Lunch" }])).toBe("Should Tuesday and Thursday lunch be like this too?");
    expect(othersAsk([])).toBeNull();
  });
  it("E: a stay whose start could be either of two Fridays is asked once, plainly", () => {
    expect(stayDateAsk(["Parents"], "2026-12-04", "2026-12-11")).toBe("Just checking: are Parents coming on Friday 4 Dec or Friday 11 Dec?");
  });
  it("E: a dish no one at the table may have, kept by the model, is on no one's plate (everyone kept off it as noticed)", async () => {
    const k = await home(chooser((m, u) => m.meal === "Breakfast" ? ["Egg bhurji"] : [u.candidates[0].dish]));
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      upsertSlot(tx, { name: "Breakfast", templates: [{ parts: [{ kind: "Egg", dish: "Egg bhurji" }] }] }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["egg"], quote: "no eggs at home this week" }, "t", ch);
    });
    await k.op("make_plan", { from: "2026-11-30", days: 7 });
    const days = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" });
    expect(days.flatMap((d) => d.dishes.filter((x) => /egg/i.test(x.dish) && d.people.some((p) => !x.not_for.includes(p))))).toEqual([]);
  });
  it("F: a note the family said needs no planning is judged by the model and kept off the plan's lines", async () => {
    const asked: any[] = [];
    const k = await home((req, user) => { if (req.purpose !== "meal plan: notes to show") return null; asked.push(user);
      return ok({ items: user.items.map((x: any) => ({ id: x.id, show: !/nothing special to plan/.test(x.line), why: "their words" })) }); });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      addRule(tx, { hard: false, what: "note", who: "Tara", words: "a little extra ghee", quote: "a bit extra ghee on her roti",
        said: { quote: "a bit extra ghee on her roti", line: "she eats what we eat, a bit extra ghee on her roti, nothing special to plan for her", said_at: "", source: "chat", confirmed: true } } as never, "t", ch);
      addRule(tx, { hard: false, what: "note", who: "Arun", words: "less oil", quote: "Arun: less oil", said: { quote: "Arun: less oil", said_at: "", source: "chat", confirmed: true } } as never, "t", ch);
    });
    const r = await k.op("make_plan", { from: "2026-11-30", days: 7 });
    expect(asked[0].items.map((x: any) => x.who).sort()).toEqual(["Arun", "Tara"]);
    expect(r.message).not.toContain("extra ghee");
    expect(r.message).toContain("less oil");
    // Judged once: the next plan asks nothing.
    await k.op("make_plan", { from: "2026-12-07", days: 7 });
    expect(asked).toHaveLength(1);
  });
});
