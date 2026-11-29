// update, plan and feedback (update.ts; design 03 "Proposed flow", "After setup"), with a fake model answering by purpose. No
// real model: the reads' answers are written here, and what code does with them is checked.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { commit, listRules, upsertLibrary, upsertSlot } from "./slotStore";
import { saveProfile } from "./profiles";
import { DISHES_ASK } from "./setup";
import { openAsks } from "./updateState";
import type { ModelRequest, ModelResult } from "./model";

const NOW = () => new Date(2026, 10, 27, 10, 0);
const HOUSEHOLD = { "household.people": [{ name: "Kritika", relation: "self", group: "adult" }, { name: "Yogesh", group: "adult" }, { name: "Evani", age: 5, group: "child" }] };
const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NONE = { people: [], profiles: [], stays: [], cooks: [], plates: [], dated: [] };

type Answers = { profile?: (u: any, n: number) => unknown; sort?: (u: any) => unknown; feedback?: (u: any) => unknown; reader?: Record<string, unknown> };
/** A fake model by purpose; the setup reader's parts answer a plain home of three meals unless given. */
function fake(a: Answers) {
  const calls: { purpose: string; user: any }[] = [];
  const n = (p: string) => calls.filter((c) => c.purpose.includes(p)).length;
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const purpose = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return req.user; } })();
    calls.push({ purpose, user });
    if (purpose.includes("people, profiles")) { const r = a.profile ? a.profile(user, n("people, profiles")) : NONE; return r && typeof r === "object" && "ok" in (r as object) ? r as ModelResult : ok(r); }
    if (purpose.includes("sort")) return ok(a.sort ? a.sort(user) : { lines: [], answers: [] });
    if (purpose.includes("plan feedback")) return ok(a.feedback ? a.feedback(user) : { items: [] });
    if (purpose === "setup: the home") return ok(a.reader?.home ?? { slots: [{ name: "Breakfast", kind: "main" }, { name: "Lunch", kind: "main" }, { name: "Dinner", kind: "main" }] });
    if (purpose === "setup: the food rules") return ok(a.reader?.rules ?? { rules: [], unplaced: [] });
    if (purpose === "setup: the dishes") return ok(a.reader?.dishes ?? { library: [["Poha", "Breakfast", "poha"], ["Dal", "Lunch", "dal"], ["Roti", "Dinner", "roti"]] });
    if (purpose === "setup: the meals" && a.reader?.meals) return ok(a.reader.meals);
    if (purpose.includes("often")) return ok({ often: [] });
    if (purpose.includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if (purpose.includes("kinds")) return ok({ dishes: [] });
    return { ok: false, code: "unavailable", message: `no fake for ${purpose}` };
  };
  return { model, calls, n };
}
const chat = (...lines: [string, string, string][]) => lines.map(([id, who, text]) => ({ id, who, text }));

describe("update during setup", () => {
  it("only a name said: saved holds nothing (no default people, cook or meals), and no dishes question before any meal is told", async () => {
    const f = fake({ reader: { dishes: { library: [] } } });
    const k = await boot({ model: f.model, now: NOW, household: async () => ({ "household.people": [{ name: "Shiva", relation: "self", group: "adult" }] }) });
    const r = await k.op("update", { chat: chat(["m1", "Butler", "Should I call you Shiva?"], ["m2", "Shiva", "Yeah Shiva is fine. Let's start with meals planning"]) });
    expect(r.ok).toBe(true);
    expect(r.not_read_yet).toBeUndefined();
    expect(r.saved).toEqual([]);
    // During setup the questions wait for its confirm step (spec 2026-11-29): kept, never in confirm.
    expect(r.confirm).toEqual([]);
    // No meal told yet: no "I couldn't read your dishes" (manual test, 30 Nov); the rounds ask the meals.
    expect(openAsks(k.kit.db).map((a) => a.text)).not.toContain(DISHES_ASK);
  });

  it("a cook said is saved; questions stay out of saved", async () => {
    const f = fake({ reader: { home: { slots: [{ name: "Breakfast", kind: "main" }, { name: "Lunch", kind: "main" }, { name: "Dinner", kind: "main" }],
      cook: { name: "Lakshmi", days: ["Mon-Sat"], quote: "Lakshmi cooks Monday to Saturday" } } } });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const r = await k.op("update", { chat: chat(["m1", "Butler", "Who cooks at home?"], ["m2", "Kritika", "Lakshmi cooks Monday to Saturday. We have poha, dal and roti."]) });
    expect(r.ok).toBe(true);
    expect(r.saved.some((l: string) => l.startsWith("Lakshmi cooks"))).toBe(true);
    expect(r.saved.some((l: string) => l.endsWith("?"))).toBe(false);
    expect(r.saved).not.toContain("Anything to change?");
  });

  it("structures the family's words: a veg house that eats eggs, parents who visit and don't; the reader's diet rows give way to the profiles", async () => {
    const f = fake({
      profile: () => ({ people: [{ name: "Parents", label: "Parents", home: "visits", quote: "My parents visit sometimes" }],
        profiles: [{ who: "house", diet: "veg_egg", quote: "We're veg but we eat eggs" }, { who: "Parents", diet: "veg", quote: "they don't eat eggs" }], stays: [], cooks: [], dated: [] }),
      reader: { rules: { rules: [{ hard: true, what: "veg", quote: "We're veg" }], unplaced: [] } },
    });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const r = await k.op("update", { chat: chat(["m1", "Butler", "Who eats at home, and does anyone eat differently?"],
      ["m2", "Kritika", "We're veg but we eat eggs. My parents visit sometimes, they don't eat eggs."]) });
    expect(r.ok).toBe(true);
    expect(r.not_read_yet).toBeUndefined();
    expect(r.saved).toEqual(expect.arrayContaining(["At home: vegetarian with eggs", "Parents: vegetarian"]));
    expect(r.gaps.length).toBeLessThanOrEqual(3);
    expect(r.gaps.every((g: any) => g.id && g.ask && g.why)).toBe(true);
    expect(k.rows("people").find((p) => p.name === "Parents").usually_home).toBe(0);
    const rules = listRules(k.kit.db);
    // The reader's veg row is gone (diet lives in the profile); every rule left points at its source or carries its said.
    expect(rules.some((x) => x.what === "veg")).toBe(false);
    expect(rules.find((x) => x.who === "Parents")!.targets).toEqual(expect.arrayContaining([{ type: "ingredient", tag: "egg" }]));
    const said = JSON.parse(k.rows("profiles").find((p) => p.who === "house").said);
    expect([said.quote, said.said_by, said.source, said.confirmed]).toEqual(["We're veg but we eat eggs", "Kritika", "chat", true]);
  });

  it("a reader rule the plan cannot keep (an only with no days or meals) is kept as words by the reader, never as if it held", async () => {
    const f = fake({ profile: () => NONE, reader: { rules: { rules: [{ hard: true, what: "only", items: ["chicken"], quote: "chicken only" }], unplaced: [] } } });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { chat: chat(["m1", "Kritika", "chicken only"]) });
    expect(listRules(k.kit.db).filter((r) => r.quote === "chicken only").map((r) => r.what)).toEqual(["note"]);
  });

  it("skips chat ids already read: the same chat again makes no model call", async () => {
    const f = fake({ profile: () => NONE });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const c = chat(["m1", "Butler", "What's for breakfast?"], ["m2", "Kritika", "Poha mostly"]);
    await k.op("update", { chat: c });
    const before = f.calls.length;
    const again = await k.op("update", { chat: c });
    expect(f.calls.length).toBe(before);
    expect([again.saved, again.changed]).toEqual([[], []]);
  });

  it("a read that fails answers not_read_yet with the last good gaps, keeps the lines, and reads them on the next turn", async () => {
    let fail = true;
    const f = fake({ profile: () => (fail ? { ok: false, code: "timeout", message: "slow" } : { ...NONE, profiles: [{ who: "Evani", allergies: [{ tag: "peanut", severity: "severe" }], quote: "Evani can't have peanuts" }] }) });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const r1 = await k.op("update", { chat: chat(["m1", "Kritika", "Evani can't have peanuts"]) });
    expect(r1.not_read_yet).toBe(true);
    expect(r1.gaps.length).toBeGreaterThan(0);
    expect(k.rows("profiles")).toHaveLength(0);
    fail = false;
    const r2 = await k.op("update", { chat: [] });
    expect(r2.not_read_yet).toBeUndefined();
    expect(r2.saved).toContain("Evani: allergy to peanut");
    expect(listRules(k.kit.db).find((x) => x.allergy)!.who).toBe("Evani");
  });

  it("a must said only in words is never guessed: it is asked, and its topic stays open", async () => {
    const f = fake({ profile: () => ({ ...NONE, profiles: [{ who: "Yogesh", allergies: [{ tag: "dust", severity: "mild" }], quote: "I'm allergic to dust" }] }) });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const r = await k.op("update", { updates: [{ who: "Yogesh", words: "I'm allergic to dust", source: "memory" }] });
    expect(r.confirm).toEqual([]);
    expect(openAsks(k.kit.db).some((a) => a.kind === "health" && a.text.includes("allergy to dust"))).toBe(true);
    expect(listRules(k.kit.db).filter((x) => x.allergy)).toEqual([]);
    const s = (await k.owner("GET", "/api/setup/checklist")).body;
    expect(s.coverage.find((c: any) => c.id === "differently").covered).toBeNull();
    // A fact the Butler knew from memory is saved unconfirmed.
    expect(JSON.parse(k.rows("profiles").find((p) => p.who === "Yogesh").said).confirmed).toBe(false);
  });
});

/** A home with a plan saved (setup done), the setup reader standing in as a reader that saves nothing. */
async function afterSetup(a: Answers) {
  const f = fake(a);
  const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD, setupRead: async () => ({ ok: true, body: { said: "", changed: [], asks: [], correction: true } }) });
  for (const name of ["Kritika", "Yogesh", "Evani"]) await k.op("set_person", { name });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ items: ["Egg curry", "Dal"] }] }] }, "app", ch);
    for (const name of ["Egg curry", "Dal"]) upsertLibrary(tx, { name, slot: "Dinner", origin: "setup_named", contains: name === "Egg curry" ? ["egg"] : [], contains_read: ["egg", "meat", "fish"] }, "app", ch);
  });
  k.plan([{ date: "2026-11-28", slot: "Dinner", dishes: [{ name: "Dal" }] }, { date: "2026-11-29", slot: "Dinner", dishes: [{ name: "Egg curry" }] }]);
  return { ...k, f };
}

describe("update after setup: sorted first", () => {
  it("a must is never changed silently: held with one question, saved once the family says yes", async () => {
    const k = await afterSetup({
      sort: (u) => (u.waiting.length ? { lines: [{ n: 0, kind: "none" }], answers: [{ id: u.waiting[0].id, answer: "yes", n: 0, quote: "yes" }] }
        : { lines: [{ n: 0, kind: "must", ask: "Just to check: Evani is allergic to peanuts?" }], answers: [] }),
      profile: () => ({ ...NONE, profiles: [{ who: "Evani", allergies: [{ tag: "peanut", severity: "severe" }], quote: "Evani is allergic to peanuts" }] }),
    });
    const r1 = await k.op("update", { chat: chat(["m1", "Kritika", "Evani is allergic to peanuts"]) });
    expect(r1.confirm).toEqual(["Just to check: Evani is allergic to peanuts?"]);
    expect(k.f.n("people, profiles")).toBe(0);
    expect(listRules(k.kit.db).filter((x) => x.allergy)).toEqual([]);
    const r2 = await k.op("update", { chat: chat(["m2", "Kritika", "yes"]) });
    expect(r2.changed).toContain("Evani: allergy to peanut");
    expect(listRules(k.kit.db).filter((x) => x.allergy).map((x) => x.who)).toEqual(["Evani"]);
    expect(r2.confirm).toEqual([]);
  });

  it("a held question stays held when no new line answers it (live run 27 Nov: an aloo gobi line came out with a message about milk)", async () => {
    const k = await afterSetup({
      sort: (u) => (u.waiting.length ? { lines: [{ n: 0, kind: "none" }], answers: [{ id: u.waiting[0].id, answer: "permanent", n: 0, quote: "we only do aloo gobi every two weeks" }] }
        : { lines: [{ n: 0, kind: "unclear", ask: "Is that for a while or for good?" }], answers: [] }),
    });
    await k.op("update", { chat: chat(["m1", "Kritika", "aloo gobi, not every week, maybe once every two weeks"]) });
    const r = await k.op("update", { chat: chat(["m2", "Kritika", "we get country delight milk every morning, 1 litre"]) });
    expect(r.confirm).toEqual(["Is that for a while or for good?"]);
    expect(k.f.n("people, profiles")).toBe(1);
  });

  it("the code holds a must change the sort missed, unless the family confirmed it", async () => {
    const k = await afterSetup({ sort: () => ({ lines: [{ n: 0, kind: "change" }], answers: [] }),
      profile: () => ({ ...NONE, profiles: [{ who: "house", diet: "veg", quote: "we've stopped eggs" }] }) });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => saveProfile(tx, { who: "house", diet: "veg_egg" }, "app", ch));
    const r = await k.op("update", { chat: chat(["m1", "Kritika", "we've stopped eggs"]) });
    expect(r.confirm[0]).toContain("everyone at home: vegetarian");
    expect(k.rows("profiles").find((p) => p.who === "house").diet).toBe("veg_egg");
  });

  it("unclear whether for a while or for good: asked, never guessed; a temporary answer saves it with its dates", async () => {
    const k = await afterSetup({
      sort: (u) => (u.waiting.length ? { lines: [{ n: 0, kind: "none" }], answers: [{ id: u.waiting[0].id, answer: "temporary", from: "2026-11-28", to: "2026-11-30", n: 0, quote: u.lines[0].text }] }
        : { lines: [{ n: 0, kind: "unclear", ask: "Is that just for a few days, or from now on?" }], answers: [] }),
      profile: (u) => ({ ...NONE, dated: [{ avoid: ["rice"], from: "2026-11-28", to: "2026-11-30", quote: u.lines[0] }] }),
    });
    const r1 = await k.op("update", { chat: chat(["m1", "Kritika", "no rice for a bit"]) });
    expect(r1.confirm).toEqual(["Is that just for a few days, or from now on?"]);
    const r2 = await k.op("update", { chat: chat(["m2", "Kritika", "just till Monday"]) });
    expect(r2.changed[0]).toContain("no rice");
    const rule = listRules(k.kit.db).find((x) => x.items?.includes("rice"))!;
    expect([rule.from_date, rule.to_date]).toEqual(["2026-11-28", "2026-11-30"]);
  });

  it("a visit is a stay; only the meals it touches are planned again", async () => {
    const k = await afterSetup({ sort: () => ({ lines: [{ n: 0, kind: "visit" }], answers: [] }),
      profile: () => ({ ...NONE, people: [{ name: "Parents", home: "visits", quote: "my parents" }], profiles: [{ who: "Parents", diet: "veg", quote: "they don't eat eggs" }],
        stays: [{ who: ["Parents"], from: "2026-11-29", to: "2026-11-29", quote: "my parents come on Sunday" }] }) });
    const r = await k.op("update", { chat: chat(["m1", "Kritika", "my parents come on Sunday, they don't eat eggs"]) });
    expect(r.changed).toEqual(expect.arrayContaining(["Parents: vegetarian", "Parents at home 29 Nov"]));
    // Only the Sunday dinner the stay touches is planned again: the parents are at it, and the egg curry is not for them (Dal was
    // Saturday's, so it comes for them as their own dish).
    expect(r.meals).toEqual([{ date: "2026-11-29", slot: "Dinner" }]);
    const sat = k.rows("slot_days").find((d) => d.date === "2026-11-28"), sunday = k.rows("slot_days").find((d) => d.date === "2026-11-29");
    expect(k.rows("slot_dishes").filter((d) => d.slot_day_id === sat.id).map((d) => d.dish)).toEqual(["Dal"]);
    expect(JSON.parse(sunday.people)).toContain("Parents");
    const egg = k.rows("slot_dishes").find((d) => d.slot_day_id === sunday.id && d.dish === "Egg curry");
    expect(egg ? JSON.parse(egg.not_for) : ["Parents"]).toContain("Parents");
  });
});

describe("a small plate fix through update", () => {
  it("\"add dal to lunch, no more rice\" changes that one meal's plate; only its planned days are planned again", async () => {
    const k = await afterSetup({ sort: () => ({ lines: [{ n: 0, kind: "change" }], answers: [] }),
      profile: () => ({ ...NONE, plates: [{ meal: "Lunch", add: ["dal"], remove: ["rice"], quote: "add dal to lunch, no more rice" }] }) });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ kind: "Rice" }, { kind: "Sabzi" }] }] }, "app", ch));
    k.plan([{ date: "2026-11-29", slot: "Lunch", dishes: [{ name: "Rice" }, { name: "Aloo gobi" }] }]);
    const r = await k.op("update", { chat: chat(["m1", "Kritika", "add dal to lunch, no more rice"]) });
    expect(r.changed).toContain("Lunch: now with dal, no rice");
    const lunch = k.rows("slots").find((x) => x.name === "Lunch");
    expect(JSON.parse(lunch.templates)).toEqual([{ parts: [{ kind: "Sabzi" }, { kind: "Dal", sub: "Dal", words: "dal" }] }]);
    // Only the planned lunch is planned again; the dinners stay as they were.
    expect(r.meals).toEqual([{ date: "2026-11-29", slot: "Lunch" }]);
  });
  it("\"we also have omelette\" read as a plate change adds it to no other plate: it is a breakfast of its own (design 06, the owner's run)", async () => {
    const k = await afterSetup({ sort: () => ({ lines: [{ n: 0, kind: "new" }], answers: [] }),
      profile: () => ({ ...NONE, plates: [{ meal: "Breakfast", add: ["egg omelette"], remove: [], quote: "We also have egg omelette in the breakfast" }] }) });
    const breakfast = [{ parts: [{ kind: "Dosa", words: "dosa" }] }, { parts: [{ kind: "Egg", sub: "Eggs", words: "egg omelette" }] }];
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: breakfast }, "app", ch));
    const r = await k.op("update", { chat: chat(["m1", "Kritika", "We also have egg omelette in the breakfast"]) });
    expect(r.changed.join("\n")).not.toContain("now with");
    expect(JSON.parse(k.rows("slots").find((x) => x.name === "Breakfast").templates)).toEqual(breakfast);
  });
});

describe("plan and feedback", () => {
  it("plan makes the first plan 3 days from tomorrow", async () => {
    const f = fake({});
    const k = await boot({ model: f.model, now: NOW });
    await k.op("set_person", { name: "Kritika" });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ items: ["Dal", "Rajma", "Kadhi"] }] }] }, "app", ch);
      for (const name of ["Dal", "Rajma", "Kadhi"]) upsertLibrary(tx, { name, slot: "Dinner", origin: "setup_named", contains: [], contains_read: ["egg", "meat", "fish", "onion_garlic", "nuts", "peanut", "sugar", "white_rice", "dairy"] }, "app", ch);
    });
    const r = await k.op("plan", {});
    expect(r.ok).toBe(true);
    expect([...new Set(k.rows("slot_days").map((d) => d.date))].sort()).toEqual(["2026-11-28", "2026-11-29", "2026-11-30"]);
  });

  it("feedback: a swap changes that one meal, a rating is kept, a preference goes through update", async () => {
    const k = await afterSetup({
      feedback: () => ({ items: [{ kind: "swap", date: "2026-11-29", slot: "Dinner", dish: "Egg curry", to: "Rajma", words: "rajma instead of egg curry on Sunday" },
        { kind: "rating", dish: "Dal", rating: "good", words: "the dal was lovely" }, { kind: "preference", words: "Yogesh doesn't like karela" }] }),
      sort: () => ({ lines: [{ n: 0, kind: "new" }], answers: [] }),
      profile: () => ({ ...NONE, profiles: [{ who: "Yogesh", dislikes: ["karela"], quote: "Yogesh doesn't like karela" }] }),
    });
    const r = await k.op("feedback", { words: "rajma instead of egg curry on Sunday, the dal was lovely, and Yogesh doesn't like karela", who: "Kritika" });
    expect(r.meals).toEqual([{ date: "2026-11-29", slot: "Dinner" }]);
    expect(k.rows("slot_dishes").map((d) => d.dish).sort()).toEqual(["Dal", "Rajma"]);
    expect(k.rows("library").find((d) => d.name === "Dal").rating).toBe("good");
    expect(r.changed).toContain("Yogesh: doesn't like karela");
    expect(JSON.parse(k.rows("house")[0].update_state).feedback_rounds).toBe(1);
  });
});

describe("feedback: meals said to be too much (run y: \"Wednesday and Friday tiffin is a bit much, and Thursday lunch too\")", () => {
  it("plans exactly those meals again, by date or weekday, and steps the plan's ease once", async () => {
    const words = "Saturday dinner is a bit much, and Sunday's too, simplify those";
    const k = await afterSetup({ feedback: () => ({ items: [{ kind: "style", style: "too_much_work", date: "2026-11-28", slot: "Dinner", words: "Saturday dinner is a bit much" },
      { kind: "style", style: "too_much_work", day: "Sun", slot: "Dinner", words: "and Sunday's too" }] }) });
    const r = await k.op("feedback", { words, who: "Kritika" });
    expect(r.meals).toEqual([{ date: "2026-11-28", slot: "Dinner" }, { date: "2026-11-29", slot: "Dinner" }]);
    expect(r.changed.filter((l: string) => l === "Noted: simpler meals when time is short")).toHaveLength(1);
    expect(k.rows("score_log").filter((x) => x.change === "too_much_work")).toHaveLength(1);
  });
  it("a style said of no meal or day plans nothing again", async () => {
    const k = await afterSetup({ feedback: () => ({ items: [{ kind: "style", style: "too_much_work", words: "it's all a bit much" }] }) });
    expect((await k.op("feedback", { words: "it's all a bit much", who: "Kritika" })).meals).toEqual([]);
  });
});

describe("feedback: a named swap", () => {
  it("changes exactly that meal to what they named, says it, and plans nothing else (run y: Saturday lunch kept its mixed dal)", async () => {
    const k = await afterSetup({ feedback: () => ({ items: [{ kind: "swap", date: "2026-11-28", slot: "Lunch", dish: "Mixed dal", to: ["sambar", "rice"],
      words: "for Saturday lunch I'd swap the mixed dal for something else, maybe sambar and rice? We do that quite often" }] }) });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ items: ["Mixed dal"] }] }] }, "app", ch));
    k.plan([{ date: "2026-11-28", slot: "Lunch", dishes: [{ name: "Chapati" }, { name: "Mixed dal" }] }, { date: "2026-11-30", slot: "Lunch", dishes: [{ name: "Chapati" }, { name: "Mixed dal" }] }]);
    const before = k.rows("slot_days").filter((d) => !(d.date === "2026-11-28" && d.slot === "Lunch")).map((d) => [d.id, d.updated_at]);
    const r = await k.op("feedback", { words: "for Saturday lunch I'd swap the mixed dal for something else, maybe sambar and rice? We do that quite often", who: "Kritika" });
    const sat = k.rows("slot_days").find((d) => d.date === "2026-11-28" && d.slot === "Lunch");
    expect(k.rows("slot_dishes").filter((x) => x.slot_day_id === sat.id).sort((a, b) => a.position - b.position).map((x) => x.dish)).toEqual(["Sambar", "Rice"]);
    expect(r.changed).toEqual(["Saturday Lunch: Sambar, Rice"]);
    expect(r.meals).toEqual([{ date: "2026-11-28", slot: "Lunch" }]);
    expect(r.message).toContain("Updated the plan:\nSaturday Lunch: Sambar, Rice");
    expect(k.rows("slot_days").filter((d) => !(d.date === "2026-11-28" && d.slot === "Lunch")).map((d) => [d.id, d.updated_at])).toEqual(before);
    expect(k.f.n("people, profiles")).toBe(0);
  });
});

describe("feedback: what else they tell the planner", () => {
  it("a sign-in put off for later reaches the profile read with the grocery question open, and closes it (run y: asked again which app)", async () => {
    const LATER = "don't worry about signing in to any shop right now, I'll do that later when I have time";
    const k = await afterSetup({
      feedback: () => ({ items: [{ kind: "preference", words: LATER }] }),
      sort: () => ({ lines: [{ n: 0, kind: "new" }], answers: [] }),
      profile: (u) => ({ ...NONE, answered: u.open.some((o: any) => o.id === "apps") ? [{ id: "apps", quote: LATER }] : [] }),
    });
    expect((await k.owner("GET", "/api/setup/checklist")).body.missing.map((m: any) => m.id)).toContain("apps");
    const r = await k.op("feedback", { words: `the rest looks fine. And ${LATER}`, who: "Kritika" });
    expect(r.ok).toBe(true);
    const s = (await k.owner("GET", "/api/setup/checklist")).body;
    expect(s.missing.map((m: any) => m.id)).not.toContain("apps");
    expect(s.coverage.find((c: any) => c.id === "apps").covered).toBe("words");
  });
});

describe("the setup reader knows the planner's own people", () => {
  const RICE = { rules: [{ hard: true, what: "avoid", who: "Appa", items: ["rice"], slots: ["Dinner"], quote: "no rice at night" },
    { hard: true, what: "fasting", who: "Appa", days: ["Thu"], slots: ["Breakfast", "Lunch"], quote: "He fasts on Thursdays till evening" }], unplaced: [] };
  const appaRule = (k: Awaited<ReturnType<typeof boot>>) => listRules(k.kit.db).find((r) => r.who === "Appa" && r.what === "avoid" && !r.source);

  it("a person named in the same reply: what the reader dropped for them is read again once they are saved (run y, 27 Nov: Appa's no rice at night)", async () => {
    const f = fake({ profile: () => ({ ...NONE, people: [{ name: "Appa", group: "elder", relationship: "dad", home: "usually", quote: "Appa's my dad - he lives with us" }] }),
      reader: { rules: RICE } });
    const k = await boot({ model: f.model, now: NOW, household: async () => ({ "household.people": [{ name: "Shiva", relation: "self", group: "adult" }] }) });
    const r = await k.op("update", { chat: chat(["m1", "Butler", "Who eats at home, and does anyone eat differently?"],
      ["m2", "Shiva", "Appa's my dad - he lives with us. He has two phulkas and no rice at night. He fasts on Thursdays till evening then just light dinner. We have poha, dal and roti."]) });
    expect(r.ok).toBe(true);
    expect(f.n("the food rules")).toBe(2);
    expect(appaRule(k)).toBeDefined();
    // His Thursday fast is a rule of his too (item I): Thursday breakfast and lunch.
    const fast = listRules(k.kit.db).find((x) => x.who === "Appa" && x.what === "fasting")!;
    expect([fast.days, fast.slots]).toEqual([["Thu"], ["Breakfast", "Lunch"]]);
    expect(r.confirm.some((q: string) => q.startsWith("Who is Appa"))).toBe(false);
  });

  it("a person the planner already has, not in Flock's facts, is someone at home: no 'Who is', one read (run x: 'Who is Kritika?' asked again and again)", async () => {
    const f = fake({ reader: { rules: RICE } });
    const k = await boot({ model: f.model, now: NOW, household: async () => ({ "household.people": [{ name: "Shiva", relation: "self", group: "adult" }] }) });
    await k.op("set_person", { name: "Appa", group: "elder", relationship: "dad" });
    const r = await k.op("update", { chat: chat(["m1", "Butler", "Does anyone eat differently?"], ["m2", "Shiva", "Appa has no rice at night. We have poha, dal and roti."]) });
    expect(r.ok).toBe(true);
    expect(f.n("the food rules")).toBe(1);
    expect(appaRule(k)).toBeDefined();
    expect(r.confirm.some((q: string) => q.startsWith("Who is"))).toBe(false);
  });
});

describe("a question answered with nothing to save", () => {
  it("closes: answered as set_answered does, the family's words kept, never asked again (run x: 'the cook handles everything' asked four times)", async () => {
    const words = "the cook handles everything, maybe weekend order-in";
    const f = fake({ profile: (u) => ({ ...NONE, answered: u.open.some((q: any) => q.id === "otherDays") ? [{ id: "otherDays", quote: words }, { id: "nope", quote: "x" }] : [] }) });
    const k = await boot({ model: f.model, now: NOW, household: async () => ({ ...HOUSEHOLD, "household.help": [{ role: "cook", name: "Lakshmi", days: ["Mon-Sat"] }] }) });
    const r = await k.op("update", { chat: chat(["m1", "Butler", "On her days off, who cooks, and is any meal eaten out or ordered in?"], ["m2", "Kritika", `Dude, ${words}. We have poha, dal and roti.`]) });
    expect(r.ok).toBe(true);
    expect(r.gaps.map((g: any) => g.id)).not.toContain("otherDays");
    expect(JSON.parse(k.rows("house")[0].setup_answered)).toEqual(["otherDays"]);
    const s = (await k.owner("GET", "/api/setup/checklist")).body;
    expect(s.coverage.find((c: any) => c.id === "otherDays").covered).toBe("words");
    expect(s.missing.map((m: any) => m.id)).not.toContain("otherDays");
  });
});

describe("one fact, one home: reader rows a profile says already", () => {
  it("the reader's 'No mushrooms' and 'low oil' go beside the profile's; a person's avoid with nothing to avoid is never kept (run y, run x)", async () => {
    const f = fake({
      profile: () => ({ ...NONE, profiles: [{ who: "house", never: ["mushrooms"], quote: "No mushrooms in the house either" },
        { who: "Kritika", health: ["low_oil"], goals: ["high_protein"], quote: "low oil and high protein" }] }),
      reader: { rules: { rules: [{ hard: true, what: "avoid", items: ["mushrooms"], quote: "No mushrooms in the house either" },
        { hard: false, what: "note", who: "Kritika", quote: "low oil" }, { hard: true, what: "avoid", items: ["peanuts"], slots: ["Lunch"], quote: "no peanuts at lunch" }], unplaced: [] } },
    });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const r = await k.op("update", { chat: chat(["m1", "Butler", "Does anyone eat differently?"],
      ["m2", "Kritika", "No mushrooms in the house either. For me low oil and high protein. And no peanuts at lunch. We have poha, dal and roti."]) });
    expect(r.ok).toBe(true);
    const rules = listRules(k.kit.db);
    const own = rules.filter((x) => !x.source);
    expect(own.some((x) => x.quote === "No mushrooms in the house either")).toBe(false);
    expect(own.some((x) => x.what === "note")).toBe(false);
    // A rule only for lunch is the family's own, kept.
    expect(own.some((x) => x.quote === "no peanuts at lunch")).toBe(true);
    expect(rules.some((x) => x.source === "profile:house:never")).toBe(true);
    expect(rules.find((x) => x.source === "profile:Kritika:notes")!.quote).toBe("Kritika: less oil, extra protein");
  });

  it("a food said of one meal stays that meal's: the nut-free school tiffin is no never for the child (run y: \"no cashew nuts for Agastya\" on every meal)", async () => {
    const SAID = "Agastya takes school tiffin Monday to Friday, the school is nut-free so Lakshmi has to keep that in mind. Agastya when he's tired we give him curd rice";
    const f = fake({
      profile: () => ({ ...NONE, people: [{ name: "Agastya", group: "child", home: "usually", quote: "Agastya takes school tiffin" }],
        profiles: [{ who: "Agastya", never: ["nuts"], quote: SAID }] }),
      reader: { home: { slots: [{ name: "Breakfast", kind: "main" }, { name: "Lunch", kind: "main" }, { name: "Dinner", kind: "main" },
          { name: "Agastya's school tiffin", kind: "custom", after: "Breakfast", usual_people: ["Agastya"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"], quote: "Agastya takes school tiffin Monday to Friday" }] },
        rules: { rules: [{ hard: true, what: "avoid", items: ["nuts"], slots: ["Agastya's school tiffin"], quote: "the school is nut-free" }], unplaced: [] } },
    });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    expect((await k.op("update", { chat: chat(["m1", "Butler", "Who takes lunch from home?"], ["m2", "Kritika", `${SAID}. We have poha, dal and roti.`]) })).ok).toBe(true);
    const rules = listRules(k.kit.db);
    expect(rules.some((x) => x.source === "profile:Agastya:never")).toBe(false);
    expect(rules.find((x) => !x.source && x.what === "avoid")!.slots).toEqual(["Agastya's school tiffin"]);
    expect(JSON.parse(k.rows("profiles").find((p) => p.who === "Agastya").never)).toEqual([]);
  });

  it("mealOnlyNevers: a never said beside the meal's rule, in words of its own, stays the person's", async () => {
    const { mealOnlyNevers } = await import("./update");
    const rule = { id: "x", hard: true, what: "avoid", who: null, slots: ["Agastya's school tiffin"], days: null, items: ["nuts"], to: null, frequency: null, per_meal: null,
      fasting_food: null, quote: "the school is nut-free", targets: [{ type: "ingredient", tag: "nuts" }], gives: null } as unknown as import("./slotStore").Rule;
    const slots = [{ name: "Agastya's school tiffin", usual_people: ["Agastya"] }] as import("./slotStore").Slot[];
    const said = (quote: string) => ({ quote, said_at: "", source: "chat" as const, confirmed: true });
    expect(mealOnlyNevers([rule], [{ who: "Agastya", never: ["nuts"], said: said("the school is nut-free so keep that in mind") }], slots)).toEqual([{ who: "Agastya", item: "nuts" }]);
    expect(mealOnlyNevers([rule], [{ who: "Agastya", never: ["nuts"], said: said("he never has nuts, and the school is nut-free") }], slots)).toEqual([]);
    expect(mealOnlyNevers([rule], [{ who: "Agastya", never: ["nuts"], said: said("no nuts for Agastya") }], slots)).toEqual([]);
  });

  it("a person's avoid with no foods is dropped", async () => {
    const { coveredReaderRows } = await import("./update");
    const r = (o: Partial<import("./slotStore").Rule>) => ({ id: "x", hard: true, what: "avoid", who: null, slots: null, days: null, items: null, to: null, frequency: null,
      per_meal: null, fasting_food: null, quote: "q", targets: null, gives: null, ...o }) as import("./slotStore").Rule;
    expect(coveredReaderRows([r({ who: "Evani", quote: "nothing" }), r({ who: "Evani", items: ["nuts"], targets: [{ type: "ingredient", tag: "nuts" }] as any })], []).map((x) => x.quote))
      .toEqual(["nothing"]);
  });

  it("a note of a need the profile holds is the profile's (run y: \"less spicy obviously\" beside Agastya's mild spice)", async () => {
    const { coveredReaderRows } = await import("./update");
    const note = (who: string, quote: string) => ({ id: quote, hard: false, what: "note", who, slots: null, days: null, items: null, to: null, frequency: null,
      per_meal: null, fasting_food: null, quote, targets: null, gives: null }) as unknown as import("./slotStore").Rule;
    expect(coveredReaderRows([note("Agastya", "less spicy obviously"), note("Appa", "less salt basically"), note("Appa", "millets are good for him")],
      [{ who: "Agastya", spice: "mild" }, { who: "Appa", health: ["diabetic", "low_salt"] }]).map((r) => r.quote)).toEqual(["less spicy obviously", "less salt basically"]);
  });

  it("a note with no words is dropped; one of a held need that names a food keeps the family's words (x-owner-family)", async () => {
    const { coveredReaderRows } = await import("./update");
    const note = (who: string, quote: string) => ({ id: quote, hard: false, what: "note", who, slots: null, days: null, items: null, to: null, frequency: null,
      per_meal: null, fasting_food: null, quote, targets: null, gives: null }) as unknown as import("./slotStore").Rule;
    const profiles = [{ who: "Yogesh", health: ["low_oil"], goals: ["high_protein"] }, { who: "Agastya", spice: "mild" as const }];
    expect(coveredReaderRows([note("Yogesh", ""), note("Yogesh", "obviously"), note("Yogesh", "less oil for us"), note("Yogesh", "less oil, paneer or dal on the side"),
      note("Agastya", "less chilli")], profiles).map((r) => r.quote)).toEqual(["", "obviously", "less oil for us", "less chilli"]);
  });

  it("a note of a goal the profile holds is the profile's (x-owner-family: \"Evani needs more fat and calories\" beside her high calorie)", async () => {
    const { coveredReaderRows } = await import("./update");
    const note = (who: string, quote: string) => ({ id: quote, hard: false, what: "note", who, slots: null, days: null, items: null, to: null, frequency: null,
      per_meal: null, fasting_food: null, quote, targets: null, gives: null }) as unknown as import("./slotStore").Rule;
    expect(coveredReaderRows([note("Evani", "Evani needs more fat and calories"), note("Yogesh", "high protein for me")],
      [{ who: "Evani", goals: ["high_calorie"] }, { who: "Yogesh", goals: ["high_protein"] }]).map((r) => r.quote)).toEqual(["Evani needs more fat and calories", "high protein for me"]);
  });
});

describe("a visit's food rule is one rule that waits for the visitors (x-owner-family)", () => {
  const visitors = { name: "my parents", label: "my parents", home: "visits", quote: "my parents visit sometimes" };
  const stay = { who: ["my parents"], from: "2026-12-04", to: "2026-12-14", quote: "they'll be here for about 10 days" };
  const eggRules = (k: Awaited<ReturnType<typeof boot>>) => listRules(k.kit.db).filter((r) => !r.source && (r.targets ?? []).some((t) => "tag" in t && t.tag === "egg"));

  it("an occasion naming the visitors, with no dates or the dates of their stay, waits for them; a festival stays dated", async () => {
    const f = fake({ profile: () => ({ ...NONE, people: [visitors], stays: [stay], dated: [
      { avoid: ["egg dishes"], occasion: "when my parents visit", quote: "when they're here we can't have any egg dishes" },
      { avoid: ["eggs"], from: "2026-12-04", to: "2026-12-14", occasion: "my parents visiting", quote: "drop all the eggs from that week" },
      { avoid: ["meat"], from: "2026-10-03", to: "2026-10-11", occasion: "Navratri", quote: "no meat in Navratri" }] }) });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { chat: chat(["m1", "Yogesh", "my parents visit sometimes, when they're here we can't have any egg dishes; no meat in Navratri"]) });
    const eggs = eggRules(k);
    expect(eggs.map((r) => [r.who, r.when_present, r.from_date ?? null, r.targets])).toEqual([[null, ["my parents"], null, [{ type: "ingredient", tag: "egg" }]]]);
    const navratri = listRules(k.kit.db).find((r) => r.occasion === "Navratri")!;
    expect([navratri.from_date, navratri.when_present ?? null]).toEqual(["2026-10-03", null]);
  });

  it("the setup reader's rule for the visit stands alone: the profile read's dated row of the same food adds none", async () => {
    const f = fake({ profile: () => ({ ...NONE, people: [visitors], dated: [{ avoid: ["eggs"], occasion: "when my parents are here", quote: "no eggs when they are here" }] }),
      reader: { rules: { rules: [{ hard: true, what: "avoid", items: ["egg"], when_present: ["my parents"], quote: "no eggs when they are here" }], unplaced: [] } } });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { chat: chat(["m1", "Yogesh", "My parents visit sometimes, so no eggs when they are here"]) });
    expect(eggRules(k)).toHaveLength(1);
  });
});

describe("the household is never a person (owner's run, 27 Nov: the people table got a row named house)", () => {
  it("no read makes a person of house, the family, everyone, we or us: the house's profile keeps who house", async () => {
    const f = fake({
      profile: () => ({ people: [{ name: "house", quote: "We're veg" }, { name: "Family", quote: "the family eats together" }],
        profiles: [{ who: "House", diet: "veg_egg", quote: "We're veg but we eat eggs" }, { who: "the family", likes: ["paneer"], quote: "the family loves paneer" },
          { who: "everyone", spice: "medium", quote: "everyone likes it medium spicy" }],
        stays: [{ who: ["us"], from: "2026-12-01", to: "2026-12-03", quote: "we are away 1 to 3 Dec" }], cooks: [], plates: [],
        dated: [{ who: "we", avoid: ["meat"], occasion: "Navratri", quote: "we skip meat in Navratri" }], roles: { decides: ["we"], shops: ["Kritika"], quote: "we decide, Kritika orders" } }),
      reader: { home: { slots: [{ name: "Breakfast", kind: "main" }, { name: "Lunch", kind: "main" }, { name: "Dinner", kind: "main" },
        { name: "Evening snack", kind: "custom", after: "Lunch", usual_people: ["everyone"], quote: "the family loves paneer" }] },
        rules: { rules: [{ hard: true, what: "avoid", who: "family", items: ["mushroom"], quote: "the family eats together" }], unplaced: [] } },
    });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const r = await k.op("update", { chat: chat(["m1", "Butler", "Tell me about food at home"],
      ["m2", "Kritika", "We're veg but we eat eggs. the family eats together, the family loves paneer, everyone likes it medium spicy. we skip meat in Navratri. we decide, Kritika orders. we are away 1 to 3 Dec"]) });
    expect(r.ok).toBe(true);
    expect(k.rows("people").map((p) => p.name).sort()).toEqual(["Evani", "Kritika", "Yogesh"]);
    expect(k.rows("profiles").map((p) => p.who)).toEqual(["house"]);
    const house = k.rows("profiles")[0];
    expect([house.diet, JSON.parse(house.likes), house.spice]).toEqual(["veg_egg", ["paneer"], "medium"]);
    expect(listRules(k.kit.db).filter((x) => !x.source).map((x) => x.who)).toEqual([null, null]);
    expect(r.confirm.some((q: string) => /Who is/.test(q))).toBe(false);
    expect(JSON.parse(k.rows("slots").find((s) => s.name === "Evening snack").usual_people)).toEqual([]);
    expect(JSON.parse(k.rows("house")[0].roles)).toEqual({ decides: [], shops: ["Kritika"] });
  });

  it("set_person refuses a household word", async () => {
    const k = await boot({ now: NOW });
    const res = await k.owner("POST", "/api/family/people", { name: "Everyone" });
    expect(res.status).toBe(400);
    expect(k.rows("people")).toEqual([]);
  });
});

describe("a complete plate asked about once for each meal (design 07 \"A complete plate is learned\")", () => {
  const dishes = { library: [["Poha", "Breakfast", "poha"], ["Dal", "Lunch", "dal"], ["Roti", "Lunch", "roti"], ["Pasta", "Dinner", "pasta"], ["Biryani", "Lunch", "biryani"]] };
  const meals = { meals: [{ slot: "Lunch", plate: [{ kind: "Roti", dishes: ["Roti"] }, { kind: "Dal", dishes: ["Dal"] }], quote: "dal and roti" },
    { slot: "Dinner", plate: [{ kind: "Pasta", dishes: ["Pasta"] }], quote: "pasta at night" }] };
  const PASTA = { id: "plate:dinner|Pasta", ask: "Is pasta the whole dinner, or do you have something with it?", why: "pasta alone at dinner: a full plate or not", topic: "meals" };
  const gapsOf = async (k: Awaited<ReturnType<typeof boot>>): Promise<{ id: string; ask: string; why: string; topic: string }[]> => (await k.owner("GET", "/api/setup/checklist")).body.gaps;
  const plateGaps = async (k: Awaited<ReturnType<typeof boot>>) => (await gapsOf(k)).filter((g) => g.id.startsWith("plate:"));
  /** The family said their meals and every question before the first plan is answered; `planned`: the first plan is made. */
  async function told(o: { profile?: (u: any, n: number) => unknown; planned?: boolean } = {}) {
    const f = fake({ reader: { dishes, meals }, ...(o.profile ? { profile: o.profile } : {}) });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const r = await k.op("update", { chat: chat(["m1", "Butler", "What do you eat?"], ["m2", "Kritika", "dal and roti, and pasta at night"]) });
    for (let gaps = await gapsOf(k); gaps.some((g) => !g.id.startsWith("plate:")); gaps = await gapsOf(k))
      await k.op("set_answered", { ids: gaps.filter((g) => !g.id.startsWith("plate:")).map((g) => g.id) });
    if (o.planned !== false) k.plan([{ date: "2026-11-28", slot: "Lunch", dishes: [{ name: "Biryani" }] }]);
    return { k, r };
  }

  it("never before the first plan: it never holds it", async () => {
    const { k } = await told({ planned: false });
    expect(await gapsOf(k)).toEqual([]);
  });
  it("once the first plan exists, a dinner of pasta alone is asked about, in plain words, as a gap of the meals", async () => {
    const { k } = await told();
    expect(await gapsOf(k)).toEqual([PASTA]);
  });
  it("answered, or skipped, that meal's is never asked again; the next meal's is asked once in its turn", async () => {
    for (const skipped of [false, true]) {
      const { k } = await told();
      expect((await k.op("set_answered", { ids: [PASTA.id], ...(skipped ? { skipped } : {}) })).ok).toBe(true);
      expect((await plateGaps(k)).map((g) => g.ask)).toEqual(["Is biryani the whole lunch, or do you have something with it?"]);
      expect((await k.op("set_answered", { ids: ["plate:lunch|Biryani"] })).ok).toBe(true);
      expect(await plateGaps(k)).toEqual([]);
    }
  });
  it("an id that is no meal's plate is refused", async () => {
    const { k } = await told();
    expect((await k.op("set_answered", { ids: ["plate:brunch|Pasta"] })).code).toBe("APP_REFUSED");
  });
  it("their answer is kept as the dinner's plate: settled, so never asked again", async () => {
    const said = { ...NONE, plan_style: { plates: [{ meal: "dinner", dish: "pasta", needs: [], quote: "that's the whole dinner" }] } };
    const { k, r } = await told({ profile: (_u, n) => (n === 1 ? said : NONE) });
    expect(r.saved).toContain("Noted: pasta is the whole dinner");
    const { getScoreProfile } = await import("./score/profileStore");
    expect(getScoreProfile(k.kit.db).plates).toEqual([{ meal: "dinner", who: null, kind: "Pasta", needs: [] }]);
    expect((await plateGaps(k)).map((g) => g.id)).toEqual(["plate:lunch|Biryani"]);
  });
});

describe("setup writes the household's score profile from what was said (design 07)", () => {
  const STYLE = { variety: [{ meal: "lunch", place: "high", quote: "lunch is something different every day" }, { meal: "breakfast", place: "low", quote: "breakfast is the same every day" }],
    special_days: [{ day: "Fri", quote: "Fridays something nice" }], effort: { level: "simple", quote: "we keep it simple on weekdays" },
    leftovers: [{ dish: "Dal", slot: "Dinner", quote: "extra dal at night for the next day" }],
    cook_time: [{ dish: "Rajma", speed: "long", quote: "rajma takes long" }, { dish: "Pasta", minutes: 15, quote: "pasta is 15 minutes" }, { dish: "Lasagne", minutes: 90, quote: "lasagne takes ages" }] };
  const LINE = "breakfast is the same every day, lunch is something different every day. Fridays something nice. we keep it simple on weekdays. extra dal at night for the next day. rajma takes long, pasta is 15 minutes, lasagne takes ages";
  const dishes = { library: [["Poha", "Breakfast", "poha"], ["Rajma", "Lunch", "rajma"], ["Dal", "Dinner", "dal"], ["Pasta", "Dinner", "pasta"]] };

  it("variety by meal, a special day, simple cooking, a planned leftover and cooking times: checked steps, each logged with the family's words", async () => {
    const f = fake({ profile: () => ({ ...NONE, plan_style: STYLE }), reader: { dishes } });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const r = await k.op("update", { chat: chat(["m1", "Butler", "How do you like the week's food?"], ["m2", "Kritika", LINE]) });
    expect(r.ok).toBe(true);
    const { getScoreProfile, scoreLog } = await import("./score/profileStore");
    const p = getScoreProfile(k.kit.db);
    expect([p.variety_place.lunch, p.variety_place.breakfast, p.special_days, p.weights.ease, p.ease_cutoff, p.leftovers])
      .toEqual(["high", "low", ["Fri"], 35, 4.5, [{ dish: "Dal", slot: "Dinner" }]]);
    // Breakfast was low already (the default): nothing moved, nothing logged.
    expect(scoreLog(k.kit.db).map((x) => [x.change, x.quote])).toEqual([["variety_place", "lunch is something different every day"], ["special_day", "Fridays something nice"],
      ["too_much_work", "we keep it simple on weekdays"], ["make_extra", "extra dal at night for the next day"], ["cook_time", "rajma takes long"],
      ["cook_time", "pasta is 15 minutes"], ["cook_time", "lasagne takes ages"]]);
    expect(r.saved).toEqual(expect.arrayContaining(["Noted: lots of variety at lunch", "Noted: something special on Fridays", "Noted: simpler meals when time is short",
      "Noted: rajma takes about an hour", "Noted: pasta takes about 15 minutes", "Noted: lasagne takes about 90 minutes"]));
    // The family's cooking times stand over the estimate, for any dish their word names.
    expect(p.cook_times).toEqual([{ dish: "Rajma", minutes: 60 }, { dish: "Pasta", minutes: 15 }, { dish: "Lasagne", minutes: 90 }]);
  });

  it("nothing said about how the plan should feel: the defaults, nothing logged", async () => {
    const f = fake({ reader: { dishes } });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    expect((await k.op("update", { chat: chat(["m1", "Butler", "What do you eat?"], ["m2", "Kritika", "poha, rajma, dal and pasta"]) })).ok).toBe(true);
    const { getScoreProfile, scoreLog } = await import("./score/profileStore");
    const { DEFAULT_PROFILE } = await import("./score/profile");
    expect(getScoreProfile(k.kit.db)).toEqual(DEFAULT_PROFILE);
    expect(scoreLog(k.kit.db)).toEqual([]);
  });
});
