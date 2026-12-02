// Round 4 (Shiva on exp1, 30 Nov; /tmp/loop-findings.md X1-X5, O8), from the run's own words, with a fake model answering the
// one read as a good read writes it. No real model.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { boot, tempDir } from "./testkit";
import { commit, listRules, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";
import { listProfiles } from "./profiles";
import { asksOf, openAsks } from "./updateState";
import { configureRuleImpact } from "./ruleImpact";
import { unprefixed } from "./update";
import { whoSubject } from "./read";
import type { ModelRequest, ModelResult } from "./model";

const NOW = () => new Date(2026, 10, 30, 10, 0);
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" }, { name: "Agastya", relation: "son", group: "child" }] };
const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const chat = (...lines: [string, string, string][]) => lines.map(([id, who, text]) => ({ id, who, text }));
function fake(read: (u: any) => unknown) {
  const reads: any[] = [];
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    if (req.purpose === "update: read the new lines") { reads.push(user); return ok(read(user) ?? {}); }
    if ((req.purpose ?? "").includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if ((req.purpose ?? "").includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return ok({});
  };
  return { model, reads };
}
const DIABETIC = "appa's diabetic so less rice, no sugar, less salt for him, and he fasts on thursdays till evening";

describe("1: each read's answer is logged", () => {
  it("one line per read in the data dir's read-log.jsonl, with the lines it read", async () => {
    const dir = tempDir();
    configureRuleImpact({ dataDir: dir, log: () => {} });
    const k = await boot({ model: fake(() => ({ profiles: [{ who: "house", diet: "veg", quote: "we're all vegetarian" }] })).model, now: NOW, household: async () => HOUSEHOLD, dataDir: dir });
    await k.op("update", { chat: chat(["m1", "Shiva", "we're all vegetarian"]) });
    const lines = readFileSync(join(dir, "read-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    configureRuleImpact({ dataDir: null, log: () => {} });
    expect(lines.length).toBe(1);
    expect(lines[0].answer.profiles[0].diet).toBe("veg");
    expect(lines[0].lines).toEqual(["0. Shiva: we're all vegetarian"]);
  });
});

describe("X1: someone named only by a relation is saved at once, with everything said of them; their name is a rename", () => {
  it("\"appa's diabetic so less rice, no sugar, less salt\" before his name: Appa saved with it; \"Gowri Shankar\" renames him, one who-question", async () => {
    let step = 0;
    const f = fake(() => (++step === 1 ? {
      profiles: [{ who: "appa", health: ["diabetic", "low_salt"], quote: "appa's diabetic so less rice, no sugar, less salt for him" }],
      rules: [{ op: "add", hard: false, what: "note", who: "appa", meals: ["Lunch", "Dinner"], items: ["rice"], words: "less rice", quote: "less rice" },
        { op: "add", hard: true, what: "fasting", who: "appa", days: ["Thu"], meals: ["Breakfast", "Lunch"], fast: "total", quote: "he fasts on thursdays till evening" }],
      asks: [{ kind: "who", about: "appa's name", text: "What's your appa's name?" }, { kind: "who", about: "Appa", text: "What's Appa's name?" }] }
      : { people: [{ op: "change", name: "Gowri Shankar", was: "appa", relationship: "father", quote: "Gowri Shankar" }] }));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { chat: chat(["m1", "Shiva", DIABETIC]) });
    expect(listProfiles(k.kit.db).find((p) => p.who === "appa")!.health).toEqual(["diabetic", "low_salt"]);
    expect(listRules(k.kit.db).filter((r) => r.who === "appa" && !r.source).map((r) => r.what).sort()).toEqual(["fasting", "note"]);
    expect(asksOf(k.kit.db).filter((a) => a.kind === "who").map((a) => a.key)).toEqual(["who:appa"]);
    await k.op("update", { chat: chat(["q2", "Butler", "What's your appa's name?"], ["m2", "Shiva", "Gowri Shankar"]) });
    const names = k.rows("people").filter((p) => p.active !== 0).map((p) => p.name).sort();
    expect(names).toEqual(["Agastya", "Ankita", "Gowri Shankar", "Shiva"]);
    expect(listProfiles(k.kit.db).find((p) => p.who === "Gowri Shankar")!.health).toEqual(["diabetic", "low_salt"]);
    expect(listRules(k.kit.db).filter((r) => r.who === "Gowri Shankar" && !r.source).length).toBe(2);
  });
  it("a who-question's subject is the person, whatever its words", () => {
    expect(["appa's name", "Appa", "your appa", "appas name"].map(whoSubject)).toEqual(["appa", "appa", "appa", "appa"]);
  });
});

describe("X2: what an update says of planned days plans them now", () => {
  async function planned() {
    const f = fake((u) => (u.new.some((l: string) => l.includes("rajma chawal on friday lunch")) ? {
      day_plates: [{ date: "2026-12-04", meal: "Lunch", dishes: ["Rajma", "Rice"], quote: "rajma chawal on friday lunch would be good" }],
      rules: [{ op: "add", hard: true, what: "fasting", who: "Shiva", days: ["Thu"], meals: ["Breakfast", "Lunch"], fast: "total", quote: "every thursday, no breakfast no lunch" }] } : {}));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Idli" }] }] }, "app", ch);
      upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ kind: "Rice" }, { kind: "Rice curry", sub: "Sambar" }] }] }, "app", ch);
      upsertSlot(tx, { name: "Shiva's breakfast", kind: "addon", addon_of: "Breakfast", usual_people: ["Shiva"], order: 60, templates: [{ parts: [{ items: ["Oats"] }] }] }, "app", ch);
      upsertLibrary(tx, { name: "Oats", slot: "Shiva's breakfast", origin: "setup_named", contains: [], contains_read: ["egg", "meat", "fish"] }, "app", ch);
    });
    k.plan([{ date: "2026-12-03", slot: "Breakfast", dishes: [{ name: "Idli" }] }, { date: "2026-12-03", slot: "Shiva's breakfast", dishes: [{ name: "Oats" }] },
      { date: "2026-12-04", slot: "Lunch", dishes: [{ name: "Steamed rice" }, { name: "Drumstick sambar" }] }]);
    return k;
  }
  it("\"rajma chawal on friday lunch\" is that Friday's lunch now, said in the update's message; a fast on breakfast plans his add-on breakfast again", async () => {
    const k = await planned();
    const r = await k.op("update", { chat: chat(["m1", "Shiva", "yeah so rajma chawal on friday lunch would be good. and it's every thursday, no breakfast no lunch"]) });
    const fri = listSlotDays(k.kit.db, { from: "2026-12-04", to: "2026-12-04" }).find((d) => d.slot === "Lunch")!;
    expect(fri.dishes.map((d) => d.dish).join(" ")).toMatch(/rajma/i);
    expect(r.message).toContain("Friday Lunch:");
    // His Thursday breakfast of his own is gone (he fasts); the family's breakfast stays for the others.
    const thu = listSlotDays(k.kit.db, { from: "2026-12-03", to: "2026-12-03" }).map((d) => d.slot);
    expect(thu).toEqual(["Breakfast"]);
    expect(r.meals).toEqual(expect.arrayContaining([{ date: "2026-12-04", slot: "Lunch" }]));
    // No standing twice-a-week plate: they said it of one day.
    expect(k.rows("slots").find((s) => s.name === "Lunch").templates).not.toContain("Rajma");
  });
});

describe("X3: during setup only what blocks is asked, and one message of confirms", () => {
  it("a dish or word question of the read's is never kept during setup; who, box, allergy, health, fast and a meal's missing base (plate, exp.8) are", async () => {
    const f = fake(() => ({ asks: [{ kind: "plate", about: "dinner base", text: "What do you have the dal with at dinner, roti or rice?" }, { kind: "word", about: "ragi dosa", text: "Is ragi dosa regular?" },
      { kind: "fast", about: "Shiva thursday", text: "What does Shiva eat on his Thursday fast?" }] }));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { chat: chat(["m1", "Shiva", "dinner is dal and some vegetable, ragi dosa, and I fast on thursdays"]) });
    expect(openAsks(k.kit.db).map((a) => a.kind).sort()).toEqual(["fast", "plate"]);
  });
});

describe("X4: a diet's rules say their foods", () => {
  it("each person's diet rule lists the foods it keeps off, as items beside its targets", async () => {
    const k = await boot({ model: fake(() => ({ profiles: [{ who: "house", diet: "veg", quote: "we're all vegetarian" }] })).model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { chat: chat(["m1", "Shiva", "we're all vegetarian"]) });
    const diet = listRules(k.kit.db).filter((r) => r.source === "profile:house:diet");
    expect(diet.length).toBe(3);
    for (const r of diet) expect(r.items).toEqual(["meat", "fish", "egg"]);
  });
});

describe("X5: a standing daily item is a subscription; a correction is acknowledged", () => {
  it("\"Country Delight milk every morning, one litre\": milk on subscription with its cycle", async () => {
    const k = await boot({ model: fake(() => ({ subscriptions: [{ item: "milk", source: "Country Delight", amount: 1, unit: "l", every_days: 1, quote: "country delight milk every morning, one litre" }] })).model,
      now: NOW, household: async () => HOUSEHOLD });
    const r = await k.op("update", { chat: chat(["m1", "Shiva", "oh and we get country delight milk every morning, one litre"]) });
    const milk = k.rows("items").find((i) => i.name.toLowerCase() === "milk");
    expect(milk.subscription).toBe("Country Delight");
    expect([milk.stated_amount, milk.stated_days]).toEqual([1000, 1]);
    expect(r.saved).toContain("milk comes on subscription from Country Delight.");
  });
  it("after setup, \"she comes at 7:30, not 7\" changes the cook and tells the Butler to say so in a few words", async () => {
    let step = 0;
    const f = fake(() => (++step === 1 ? { cooks: [{ op: "add", name: "Lakshmi", visits: [{ at: "07:00", meals: ["Breakfast"] }], quote: "lakshmi comes at 7" }] }
      : { cooks: [{ op: "change", name: "Lakshmi", visits: [{ at: "07:30", meals: ["Breakfast"] }], quote: "actually she comes at 7:30" }] }));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { chat: chat(["m1", "Shiva", "lakshmi comes at 7"]) });
    k.plan([{ date: "2026-12-01", slot: "Dinner", dishes: [{ name: "Dal" }] }]);
    const r = await k.op("update", { chat: chat(["m2", "Shiva", "actually she comes at 7:30"]) });
    expect(r.changed.join(" ")).toContain("07:30");
    expect(r.say).toContain("acknowledge it in a few words");
  });
});

describe("7: one message is one line, whatever channel label a relay puts before it", () => {
  it("\"[via flock-whatsapp] ...\" as a chat line and the same words as an update are read once", async () => {
    expect(unprefixed("[via flock-whatsapp] okay so agastya takes tiffin")).toBe("okay so agastya takes tiffin");
    const f = fake(() => ({}));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { updates: [{ who: "Shiva", words: "okay so agastya takes tiffin" }], chat: chat(["m1", "Shiva", "[via flock-whatsapp] okay so agastya takes tiffin"]) });
    expect(f.reads[0].new).toEqual(["0. Shiva: okay so agastya takes tiffin"]);
  });
});

describe("O8: a base said how often comes that often across the week, both meals of a day counted", () => {
  it("\"rice maybe once a week\" at lunch and at dinner: one day of rice in the week, never two meals of it in a day", async () => {
    const k = await boot({ model: fake(() => ({})).model, now: () => new Date(2026, 10, 29, 11, 0) });
    await k.op("set_person", { name: "Asha", group: "adult" });
    const read = ["egg", "meat", "fish", "onion_garlic", "nuts", "peanut", "sugar", "white_rice", "dairy"];
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const [slot, order] of [["Lunch", 30], ["Dinner", 50]] as const) {
        upsertSlot(tx, { name: slot, kind: "main", order, templates: [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }], share: "usually", said: "mostly" },
          { parts: [{ kind: "Rice" }, { kind: "Dal" }], share: "1/week", said: "rice maybe once a week" }] }, "app", ch);
        for (const name of ["Aloo gobi", "Bhindi sabzi", "Toor dal", "Moong dal"]) upsertLibrary(tx, { name, slot, origin: "setup_named", contains: [], contains_read: read }, "app", ch);
      }
      upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Poha" }] }] }, "app", ch);
    });
    const p = await k.op("make_plan", { week_start: "2026-11-30" });
    expect(p.ok).toBe(true);
    const days = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" }).filter((d) => ["Lunch", "Dinner"].includes(d.slot));
    const riceDays = new Set(days.filter((d) => d.dishes.some((x) => /rice/i.test(x.dish))).map((d) => d.date));
    expect(riceDays.size).toBeLessThanOrEqual(1);
  });
});

describe("Y2: what they ask of planned meals lands there, and nothing else is planned again", () => {
  it("the read is given the planned meals; \"Thursday dinner is too light, add dal\" is that dinner with dal, said as changed", async () => {
    const f = fake((u) => (u.planned ? { day_plates: [{ date: "2026-12-03", meal: "Dinner", dishes: ["Naan", "Spinach", "Dal"], quote: "thursday dinner naan and spinach is too light, add dal" }] } : {}));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }] }, "app", ch); });
    k.plan([{ date: "2026-12-03", slot: "Dinner", dishes: [{ name: "Naan" }, { name: "Spinach" }] }]);
    const r = await k.op("update", { chat: chat(["m1", "Shiva", "thursday dinner naan and spinach is too light, add dal"]) });
    expect(f.reads[0].planned).toEqual([{ date: "2026-12-03", day: "Thursday", meal: "Dinner", dishes: ["Naan", "Spinach"] }]);
    const thu = listSlotDays(k.kit.db, { from: "2026-12-03", to: "2026-12-03" })[0];
    expect(thu.dishes.length).toBe(3);
    expect(r.changed.join("\n")).toContain("Thursday Dinner:");
  });
  it("a meal a rule failed before this message is not planned again by it (the same dinners re-planned on every message)", async () => {
    const f = fake(() => ({ profiles: [{ who: "Shiva", likes: ["paneer"], quote: "I like paneer" }] }));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }] }, "app", ch); });
    k.plan([{ date: "2026-12-03", slot: "Dinner", dishes: [{ name: "Egg curry" }] }]);
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { const { addRule } = require("./slotStore"); addRule(tx, { hard: true, what: "avoid", items: ["egg"], quote: "no eggs" }, "app", ch); });
    const r = await k.op("update", { chat: chat(["m1", "Shiva", "I like paneer"]) });
    expect(r.meals ?? []).toEqual([]);
  });
});

describe("Y5: a feedback question waiting for the family keeps setup open", () => {
  it("\"which day and meal is that for\" is kept as an ask, handed out", async () => {
    const k = await boot({ model: (async (req: ModelRequest) => (req.purpose?.includes("plan feedback") ? ok({ edits: [], remember: [], no_change: [], question: "Which day and meal is that for?" }) : ok({}))) as any,
      now: NOW, household: async () => HOUSEHOLD });
    k.plan([{ date: "2026-12-03", slot: "Dinner", dishes: [{ name: "Dal" }] }]);
    const r = await k.op("feedback", { words: "add some curd to that one", who: "Shiva" });
    expect(r.message).toContain("Which day and meal is that for?");
    const a = asksOf(k.kit.db).find((x) => x.kind === "feedback")!;
    expect(a.text).toBe("Which day and meal is that for?");
    expect([!!a.asked_at, !!a.closed_at]).toEqual([true, false]);
  });
});
