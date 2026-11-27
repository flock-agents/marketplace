// Live run y-shiva-family (2026-11-27, e2e setup-scenarios): Shiva, Ankita, Agastya (6) and Appa. His replies, word for word,
// through update with the real setup reader and a fake model answering the way the run's saved state shows the reads did.
// What went wrong: Agastya's tiffin options became one plate of seven dishes (the box's links laid on every plate), the
// school's nut-free rule became everyone's lunch, the Butler's topic and name were read and quoted back as the family's
// words, one message sent as an update and as a chat line was read twice, and Appa's two phulkas became a meal of his own.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { withLinks } from "./setup";
import { listRules, listSlots } from "./slotStore";
import { replacedMeal } from "./planDays";
import type { MealTemplate } from "./kinds";
import type { ModelRequest, ModelResult } from "./model";

const NOW = () => new Date(2026, 10, 27, 10, 0);
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child", age: 6 }, { name: "Gowri Shankar", relation: "father", age: 63, group: "elder", nicknames: [{ name: "Appa", by: "Shiva" }] }],
  "household.speaker": "Shiva" };
const PEOPLE_AND_MEALS = "ok so appa eats mostly the same stuff but we adjust it for him, like less rice, no sugar obviously, and at night he just has two phulkas, no rice. agastya takes a school tiffin, the school is nut-free so we have to be careful with that. dinner has been chapati with dal mostly, palak dal i think one night.";
const COOK_AND_TIFFIN = "ok so the plan looks good mostly, but um, one thing - lakshmi actually comes at 7:30, not 7. i keep forgetting to tell people that. ok so about agastya's tiffin - we usually do like rice with some sabji, or sometimes upma, poha, that kind of thing.";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NONE = { people: [], profiles: [], stays: [], cooks: [], plates: [], dated: [] };
const MAINS = ["Breakfast", "Lunch", "Dinner"].map((name) => ({ name, kind: "main" }));
type Reads = { home?: unknown; rules?: unknown[]; dishes?: unknown[]; meals?: unknown[] };
/** A fake model by purpose: the setup reader's parts as given, every other read empty. */
function fake(r: Reads = {}) {
  const calls: { purpose: string; user: any }[] = [];
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    calls.push({ purpose: p, user });
    if (p.includes("people, profiles")) return ok(NONE);
    if (p === "setup: the home") return ok(r.home ?? { slots: MAINS });
    if (p === "setup: the food rules") return ok({ rules: r.rules ?? [], unplaced: [] });
    if (p === "setup: the dishes") return ok({ library: r.dishes ?? [["Chapati", "Dinner", "chapati with dal"]] });
    if (p === "setup: the meals") return ok({ meals: r.meals ?? [] });
    if (p.includes("often")) return ok({ often: [] });
    if (p.includes("contains")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if (p.includes("kinds")) return ok({ dishes: [] });
    return { ok: false, code: "unavailable", message: `no fake for ${p}` };
  };
  return { model, calls };
}
const say = (id: string, text: string) => ({ butler: "Butler", chat: [{ id, who: "Shiva", text }] });

describe("live run y-shiva-family: Agastya's tiffin options stay options", () => {
  it("links the box's own plates already hold are those plates': rice with sabji, upma, poha, idli with sambar stay four", () => {
    const k = (kind: string, sub?: string) => ({ kind, ...(sub ? { sub } : {}), words: kind.toLowerCase() });
    const own: MealTemplate[] = [{ parts: [k("Rice"), k("Sabzi", "Sabzi")] }, { parts: [k("Upma")] }, { parts: [k("Poha")] }, { parts: [k("Idli"), k("Rice curry", "Sambar")] }];
    const links = [{ from: "Lunch", kind: "Rice", sub: null }, { from: "Lunch", kind: "Sabzi", sub: "Sabzi" }, { from: "Breakfast", kind: "Upma", sub: null },
      { from: "Breakfast", kind: "Poha", sub: null }, { from: "Breakfast", kind: "Idli", sub: null }, { from: "Lunch", kind: "Rice curry", sub: "Sambar" }];
    expect(withLinks(own, links)).toEqual(own);
  });

  it("a whole dish of another meal the box lacks is an option of its own, never a part of every plate", () => {
    const own: MealTemplate[] = [{ parts: [{ kind: "Rice", words: "rice" }, { kind: "Sabzi", words: "sabji" }] }];
    expect(withLinks(own, [{ from: "Breakfast", kind: "Upma", sub: null }, { from: "Lunch", kind: "Dal", sub: "Dal" }]).map((t) => t.parts)).toEqual([
      [{ kind: "Rice", words: "rice" }, { kind: "Sabzi", words: "sabji" }, { from: "Lunch", kind: "Dal", sub: "Dal" }], [{ from: "Breakfast", kind: "Upma" }]]);
  });
});

describe("live run y-shiva-family: what the family said of one person stays that person's", () => {
  const TIFFIN = { name: "Agastya's tiffin", kind: "custom", instead_of: "Lunch", home_meal: "as_made", usual_people: ["Agastya"], days: ["Mon-Fri"], quote: "agastya takes a school tiffin" };

  it("the school's nut-free tiffin is Agastya's lunch on school days, never everyone's lunch", async () => {
    const f = fake({ home: { slots: [...MAINS, TIFFIN] }, rules: [{ hard: true, what: "avoid", items: ["nuts"], slots: ["Agastya's tiffin"], quote: "the school is nut-free" }] });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", say("m1", PEOPLE_AND_MEALS));
    const nuts = listRules(k.kit.db).filter((r) => (r.items ?? []).includes("nuts"));
    expect(nuts.map((r) => [r.who, r.slots, r.days])).toEqual([["Agastya", ["Lunch"], ["Mon", "Tue", "Wed", "Thu", "Fri"]]]);
  });

  it("a tiffin first read as a snack and then in place of lunch takes lunch's place, so it is Agastya's lunch on school days", async () => {
    const reads: Reads = { home: { slots: [...MAINS, { ...TIFFIN, instead_of: undefined, home_meal: undefined, after: "Lunch" }] } };
    const k = await boot({ model: fake(reads).model, now: NOW, household: async () => HOUSEHOLD });
    const tiffin = () => replacedMeal(listSlots(k.kit.db).find((s) => s.name === "Agastya's tiffin")!, listSlots(k.kit.db));
    await k.op("update", say("m1", PEOPLE_AND_MEALS));
    expect(tiffin()).toBeNull();
    Object.assign(reads, { home: { slots: [...MAINS, { ...TIFFIN, home_meal: "none" }] }, dishes: [["Upma", "Agastya's tiffin", "sometimes upma, poha"]] });
    await k.op("update", say("m2", COOK_AND_TIFFIN));
    expect(tiffin()?.name).toBe("Lunch");
  });

  it("Appa's two phulkas at night are his portion of the shared dinner: a note for him at dinner, no meal of his own", async () => {
    const f = fake({ home: { slots: [...MAINS, { name: "Gowri Shankar's dinner", kind: "addon", addon_of: "Dinner", usual_people: ["Appa"], quote: "at night he just has two phulkas" }] },
      rules: [{ hard: true, what: "avoid", who: "Appa", items: ["rice"], slots: ["Dinner"], quote: "no rice" }],
      dishes: [["Chapati", "Dinner", "chapati with dal"], ["Palak dal", "Dinner", "palak dal i think one night"], ["Phulka", "Gowri Shankar's dinner", "at night he just has two phulkas"]],
      meals: [{ slot: "Dinner", plate: [{ kind: "Roti", dishes: ["Chapati"] }, { kind: "Dal", dishes: ["Palak dal"] }], frequency: "usually", quote: "dinner has been chapati with dal mostly" },
        { slot: "Gowri Shankar's dinner", plate: [{ kind: "Roti", dishes: ["Phulka"] }], quote: "at night he just has two phulkas" }] });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", say("m1", PEOPLE_AND_MEALS));
    expect(listSlots(k.kit.db).map((s) => s.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    const his = listRules(k.kit.db).filter((r) => r.who === "Gowri Shankar" && !r.source).map((r) => [r.what, r.hard, r.slots, r.items, r.quote]);
    expect(his).toEqual(expect.arrayContaining([["avoid", true, ["Dinner"], ["rice"], "no rice"], ["note", false, ["Dinner"], null, "at night he just has two phulkas"]]));
    expect(k.rows("library").map((d) => d.name)).not.toContain("Phulka");
  });
});

describe("live run y-shiva-family: the family's words alone, read once", () => {
  it("the Butler's topic and name are never read or quoted back as the family's words", async () => {
    const f = fake({ home: { slots: [...MAINS, { name: "Agastya's tiffin", kind: "custom", after: "Breakfast", usual_people: ["Agastya"], quote: "agastya's tiffin" }] }, dishes: [] });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const r = await k.op("update", { updates: [{ topic: "cook and tiffin", who: "Shiva", words: COOK_AND_TIFFIN, source: "chat" }] });
    const read = f.calls.find((c) => c.purpose === "setup: the dishes")!.user;
    expect(JSON.stringify(read)).not.toContain("cook and tiffin");
    expect(r.confirm.join(" ")).not.toMatch(/cook and tiffin|shiva ok/i);
    const profileLines = f.calls.find((c) => c.purpose.includes("people, profiles"))!.user.lines;
    expect(profileLines).toEqual([`Shiva: ${COOK_AND_TIFFIN}`]);
  });

  it("one message sent as an update and then as a chat line is read once", async () => {
    const f = fake();
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { updates: [{ topic: "cook and tiffin", who: "Shiva", words: COOK_AND_TIFFIN, source: "chat" }] });
    const before = f.calls.length;
    const again = await k.op("update", say("shiva-00-36", COOK_AND_TIFFIN));
    expect(f.calls.length).toBe(before);
    expect([again.saved, again.changed]).toEqual([[], []]);
    // The same words in one call, both ways, are one line too.
    const g = fake();
    const k2 = await boot({ model: g.model, now: NOW, household: async () => HOUSEHOLD });
    await k2.op("update", { updates: [{ who: "Shiva", words: COOK_AND_TIFFIN }], ...say("m1", COOK_AND_TIFFIN) });
    expect(g.calls.find((c) => c.purpose.includes("people, profiles"))!.user.lines).toHaveLength(1);
  });
});
