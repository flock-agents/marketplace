// Live run y-shiva-family (2026-11-27, e2e setup-scenarios): Shiva, Ankita, Agastya (6) and Appa. His replies, word for word,
// through update with a fake model answering the one read as a good read writes it (planner 4.5).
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
import { readSystem } from "./readPrompt";

const NOW = () => new Date(2026, 10, 27, 10, 0);
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child", age: 6 }, { name: "Gowri Shankar", relation: "father", age: 63, group: "elder", nicknames: [{ name: "Appa", by: "Shiva" }] }],
  "household.speaker": "Shiva" };
const PEOPLE_AND_MEALS = "ok so appa eats mostly the same stuff but we adjust it for him, like less rice, no sugar obviously, and at night he just has two phulkas, no rice. agastya takes a school tiffin, the school is nut-free so we have to be careful with that. dinner has been chapati with dal mostly, palak dal i think one night.";
const COOK_AND_TIFFIN = "ok so the plan looks good mostly, but um, one thing - lakshmi actually comes at 7:30, not 7. i keep forgetting to tell people that. ok so about agastya's tiffin - we usually do like rice with some sabji, or sometimes upma, poha, that kind of thing.";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
/** A fake model by purpose: the one read answers `read` (nothing changed unless given). */
function fake(read: (u: any) => unknown = () => ({})) {
  const calls: { purpose: string; user: any }[] = [];
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    calls.push({ purpose: p, user });
    if (p === "update: read the new lines") return ok(read(user) ?? {});
    if (p.includes("contains")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    return { ok: false, code: "unavailable", message: `no fake for ${p}` };
  };
  return { model, calls };
}
const say = (id: string, text: string) => ({ butler: "Butler", chat: [{ id, who: "Shiva", text }] });
const SCHOOL = ["Mon", "Tue", "Wed", "Thu", "Fri"];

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
  const TIFFIN = { op: "add", name: "Agastya's tiffin", kind: "custom", instead_of: "Lunch", usual_people: ["Agastya"], days: SCHOOL, quote: "agastya takes a school tiffin" };

  it("the school's nut-free tiffin is Agastya's own: never everyone's lunch (the read says it of the box, or of him at lunch on school days)", async () => {
    expect(readSystem()).toContain("\"the school says no peanuts\": avoid peanut, who the child, meals [Lunch], days the school days");
    const f = fake(() => ({ meals: [TIFFIN], rules: [{ op: "add", hard: true, what: "avoid", items: ["nuts"], meals: ["Agastya's tiffin"], quote: "the school is nut-free" }] }));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", say("m1", PEOPLE_AND_MEALS));
    const nuts = listRules(k.kit.db).filter((r) => (r.items ?? []).includes("nuts"));
    expect(nuts.map((r) => [r.who, r.slots])).toEqual([[null, ["Agastya's tiffin"]]]);
    expect(listSlots(k.kit.db).find((s) => s.name === "Agastya's tiffin")!.usual_people).toEqual(["Agastya"]);
  });

  it("a tiffin first read as a snack and then in place of lunch takes lunch's place, so it is Agastya's lunch on school days", async () => {
    let read: unknown = { meals: [{ ...TIFFIN, instead_of: undefined, after: "Lunch" }] };
    const k = await boot({ model: fake(() => read).model, now: NOW, household: async () => HOUSEHOLD });
    const tiffin = () => replacedMeal(listSlots(k.kit.db).find((s) => s.name === "Agastya's tiffin")!, listSlots(k.kit.db));
    await k.op("update", say("m1", PEOPLE_AND_MEALS));
    expect(tiffin()).toBeNull();
    read = { meals: [{ op: "change", name: "Agastya's tiffin", instead_of: "Lunch", quote: "about agastya's tiffin" }],
      plates: [{ op: "add", meal: "Agastya's tiffin", parts: [{ kind: "Upma", dishes: ["Upma"] }], frequency: "sometimes", often: "sometimes", quote: "sometimes upma, poha" }] };
    await k.op("update", say("m2", COOK_AND_TIFFIN));
    expect(tiffin()?.name).toBe("Lunch");
  });

  it("Appa's two phulkas at night are his portion of the shared dinner: a note for him at dinner, no meal of his own; Appa is Gowri Shankar", async () => {
    const f = fake(() => ({ rules: [{ op: "add", hard: true, what: "avoid", who: "Appa", items: ["rice"], meals: ["Dinner"], quote: "no rice" },
      { op: "add", hard: false, what: "note", who: "Appa", meals: ["Dinner"], quote: "at night he just has two phulkas" }],
      plates: [{ op: "add", meal: "Dinner", parts: [{ kind: "Roti", dishes: ["Chapati"] }, { kind: "Dal", dishes: ["Palak dal"] }], frequency: "usually", often: "mostly", quote: "dinner has been chapati with dal mostly" }] }));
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
    const f = fake();
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const r = await k.op("update", { updates: [{ topic: "cook and tiffin", who: "Shiva", words: COOK_AND_TIFFIN, source: "chat" }] });
    const read = f.calls.find((c) => c.purpose === "update: read the new lines")!.user;
    expect(JSON.stringify(read.new)).not.toContain("cook and tiffin");
    expect(read.new).toEqual([`0. Shiva: ${COOK_AND_TIFFIN}`]);
    expect(r.confirm.join(" ")).not.toMatch(/cook and tiffin|shiva ok/i);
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
    expect(g.calls.find((c) => c.purpose === "update: read the new lines")!.user.new).toHaveLength(1);
  });
});
