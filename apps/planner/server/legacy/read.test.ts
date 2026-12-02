// The one read of the new lines (planner 4.5: read.ts, readPrompt.ts, update.ts): a fake model answers the change set, and
// what code does with it is checked: the shape, the writes, the questions kept once, how many model calls a message costs, and
// that a week-2 message is read the way a week-1 one is (the new lines and a few before, never the whole chat).
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { listLibrary, listRules, listSlots } from "./slotStore";
import { listCooks, listProfiles } from "./profiles";
import { openAsks } from "./updateState";
import { quoted, templateIn } from "./read";
import { readSystem } from "./readPrompt";
import { CHECK_PURPOSES } from "./factChecks";
import type { ModelRequest, ModelResult } from "./model";

const NOW = () => new Date(2026, 10, 27, 10, 0);
const HOUSEHOLD = { "household.people": [{ name: "Kritika", relation: "self", group: "adult" }, { name: "Yogesh", group: "adult" }, { name: "Evani", age: 5, group: "child" }] };
const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const chat = (...lines: [string, string, string][]) => lines.map(([id, who, text]) => ({ id, who, text }));

/** A fake model: the read answers `read(user, n)`; the contents read says every tag false. */
function fake(read: (u: any, n: number) => unknown) {
  const calls: { purpose: string; user: any }[] = [];
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const purpose = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return req.user; } })();
    calls.push({ purpose, user });
    if (purpose === "update: read the new lines") {
      const r = read(user, calls.filter((c) => c.purpose === purpose).length);
      return r && typeof r === "object" && "ok" in (r as object) ? r as ModelResult : ok(r ?? {});
    }
    if (purpose.includes("contains")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if (purpose.includes("plan feedback")) return ok({ items: [] });
    return { ok: false, code: "unavailable", message: `no fake for ${purpose}` };
  };
  const reads = () => calls.filter((c) => c.purpose === "update: read the new lines");
  return { model, calls, reads };
}

const MEALS_READ = {
  cooks: [{ op: "add", name: "Lakshmi", visits: [{ days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], at: "08:00", meals: ["Breakfast", "Lunch"] }], quote: "Lakshmi comes at 8 Monday to Saturday" }],
  plates: [
    { op: "add", meal: "Breakfast", parts: [{ kind: "Poha", dishes: ["Poha", "Kanda poha"] }], frequency: "usually", often: "mostly", quote: "mostly poha" },
    { op: "add", meal: "Lunch", parts: [{ kind: "Rice" }, { kind: "Dal", words: "dal" }, { kind: "Sabzi", words: "a sabzi" }], quote: "rice, dal and a sabzi" },
    { op: "add", meal: "Dinner", parts: [{ kind: "Roti", dishes: ["Phulka"] }, { kind: "Sabzi", words: "sabzi" }], quote: "phulka and sabzi" },
  ],
};

describe("the one read", () => {
  it("one model call reads a message: the cook, each meal's plates and their dishes, placed; nothing is said as a question", async () => {
    const f = fake(() => MEALS_READ);
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const r = await k.op("update", { chat: chat(["m1", "Butler", "Who cooks, and what do you eat?"],
      ["m2", "Kritika", "Lakshmi comes at 8 Monday to Saturday. Breakfast is mostly poha, lunch rice, dal and a sabzi, dinner phulka and sabzi."]) });
    expect(r.ok).toBe(true);
    expect(r.not_read_yet).toBeUndefined();
    // One read; the cook's visits checked once more against their words (factChecks.ts), unanswered here: saved as read.
    expect(f.calls.map((c) => c.purpose)).toEqual(["update: read the new lines", CHECK_PURPOSES.stays]);
    const slots = listSlots(k.kit.db);
    expect(slots.map((s) => s.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(slots.find((s) => s.name === "Lunch")!.templates![0].parts.map((p: any) => p.kind)).toEqual(["Rice", "Dal", "Sabzi"]);
    expect(slots.find((s) => s.name === "Breakfast")!.templates![0].share).toBe("usually");
    // A category's word ("Poha": it rotates through the catalog's poha) is the part's, never a dish; a named one is placed.
    expect(listLibrary(k.kit.db).some((d) => d.name === "Poha")).toBe(false);
    const poha = listLibrary(k.kit.db).find((d) => d.name === "Kanda poha")!;
    expect([poha.slot, poha.kind, poha.catalog_item, poha.contains_read.length > 0]).toEqual(["Breakfast", "Poha", "Kanda poha", true]);
    expect(slots.find((s) => s.name === "Breakfast")!.templates![0].parts).toEqual([{ kind: "Poha", words: "poha or kanda poha", dish: "Kanda poha" }]);
    expect(listCooks(k.kit.db)[0]).toMatchObject({ name: "Lakshmi", visits: [{ at: "08:00", meals: ["Breakfast", "Lunch"] }] });
    expect(k.rows("house")[0].cook_name).toBe("Lakshmi");
    expect(r.saved.some((l: string) => l.endsWith("?"))).toBe(false);
    // The household's people are saved from Flock's facts.
    expect(k.rows("people").map((p) => p.name).sort()).toEqual(["Evani", "Kritika", "Yogesh"]);
  });

  it("reads only the new lines with a few before them, during setup and after it: week 2 costs what week 1 does", async () => {
    const f = fake(() => ({}));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const lines: [string, string, string][] = [];
    for (let i = 0; i < 40; i++) lines.push([`q${i}`, "Butler", `Question ${i}?`], [`a${i}`, "Kritika", `Answer ${i}`]);
    await k.op("update", { chat: chat(...lines) });
    const first = f.reads()[0].user;
    expect(first.new.length).toBe(80);
    k.plan([{ date: "2026-11-28", slot: "Dinner", dishes: [{ name: "Roti" }] }]);
    await k.op("update", { chat: chat(["q99", "Butler", "How was the plan?"], ["a99", "Kritika", "Less oil please"]) });
    const later = f.reads()[1].user;
    expect(later.after_setup).toBe(true);
    expect(later.new).toEqual(["Q: How was the plan?", "0. Kritika: Less oil please"]);
    expect(later.recent.length).toBe(8);
    expect(later.recent[7]).toBe("A: Answer 39");
  });

  it("a change the family's words do not hold is left out: no quote, no change", async () => {
    const f = fake(() => ({ plates: [{ op: "add", meal: "Dinner", parts: [{ kind: "Biryani", dishes: ["Biryani"] }], quote: "we love biryani" }] }));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { chat: chat(["m1", "Kritika", "Dinner is roti and sabzi"]) });
    expect(listSlots(k.kit.db).find((s) => s.name === "Dinner")!.templates ?? []).toEqual([]);
    expect(quoted("roti and sabzi", [{ text: "Dinner is roti and sabzi" }])).toBe(true);
    expect(quoted("Dinner is roti, and sabzi!", [{ text: "dinner is roti and sabzi" }])).toBe(true);
  });

  it("a new dish no catalog item answers is read for its contents once, unless the read gave them", async () => {
    const own = { kind: "own", dishes: ["Grandma special mash"] };
    const f = fake((_u, n) => (n === 1 ? { plates: [{ op: "add", meal: "Dinner", parts: [own], quote: "grandma special mash" }] }
      : { plates: [{ op: "add", meal: "Lunch", parts: [{ kind: "own", dishes: ["Aunty curry mix"] }], quote: "aunty curry mix" }], contains: [{ dish: "Aunty curry mix", tags: ["onion_garlic"] }] }));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { chat: chat(["m1", "Kritika", "Dinner is grandma special mash"]) });
    expect(f.calls.map((c) => c.purpose)).toEqual(["update: read the new lines", "setup: contains 1/1"]);
    expect(listLibrary(k.kit.db).find((d) => d.name === "Grandma special mash")!.contains_read.length).toBeGreaterThan(0);
    await k.op("update", { chat: chat(["m2", "Kritika", "Lunch aunty curry mix"]) });
    expect(f.calls.filter((c) => c.purpose.includes("contains")).length).toBe(1);
    expect(listLibrary(k.kit.db).find((d) => d.name === "Aunty curry mix")!.contains).toEqual(["onion_garlic"]);
    expect(listSlots(k.kit.db).find((s) => s.name === "Dinner")!.templates![0].parts).toEqual([{ items: ["Grandma special mash"] }]);
  });

  it("a plate changed by its number, a rule changed and removed by its id", async () => {
    const f = fake((u, n) => {
      if (n === 1) return { ...MEALS_READ, rules: [{ op: "add", hard: true, what: "avoid", items: ["rice"], meals: ["Dinner"], who: "Yogesh", quote: "no rice at night for Yogesh" }] };
      const id = u.saved.rules[0].id;
      return { plates: [{ op: "change", meal: "Dinner", n: 1, parts: [{ kind: "Roti", dishes: ["Chapati"] }, { kind: "Dal" }, { kind: "Sabzi" }], quote: "dinner is chapati, one dal and one sabzi" }],
        rules: [{ op: "remove", id, quote: "rice at night is fine now" }] };
    });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { chat: chat(["m1", "Kritika", "Lakshmi comes at 8 Monday to Saturday. mostly poha, rice, dal and a sabzi, phulka and sabzi. no rice at night for Yogesh"]) });
    expect(listRules(k.kit.db).filter((r) => !r.source).map((r) => r.quote)).toEqual(["no rice at night for Yogesh"]);
    await k.op("update", { chat: chat(["m2", "Kritika", "dinner is chapati, one dal and one sabzi. And rice at night is fine now"]) });
    const dinner = listSlots(k.kit.db).find((s) => s.name === "Dinner")!;
    expect(dinner.templates!.length).toBe(1);
    expect(dinner.templates![0].parts.map((p: any) => p.kind)).toEqual(["Roti", "Dal", "Sabzi"]);
    expect(listRules(k.kit.db).filter((r) => !r.source)).toEqual([]);
  });

  it("a profile: the house's diet and a person's allergy; the allergy's kitchen question is kept once", async () => {
    const f = fake(() => ({ profiles: [{ who: "house", diet: "veg_egg", quote: "We're veg but eat eggs" }, { who: "Evani", allergies: [{ tag: "peanut", severity: "severe" }], quote: "Evani is allergic to peanuts" }] }));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { chat: chat(["m1", "Kritika", "We're veg but eat eggs. Evani is allergic to peanuts"]) });
    expect(listProfiles(k.kit.db).find((p) => p.who === "house")!.diet).toBe("veg_egg");
    const asks = openAsks(k.kit.db).filter((a) => a.kind === "allergy");
    expect(asks.map((a) => a.text)).toEqual(["Do you cook everything without peanut, or only Evani's food?"]);
    await k.op("update", { chat: chat(["m2", "Kritika", "Evani is allergic to peanuts, I told you"]) });
    expect(openAsks(k.kit.db).filter((a) => a.kind === "allergy").length).toBe(1);
  });

  it("a question the read asks is kept by its kind and subject: asked once, whatever its words next time", async () => {
    let words = "What goes in Evani's box?";
    const f = fake(() => ({ asks: [{ kind: "box", about: "Evani box", text: words }] }));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    await k.op("update", { chat: chat(["m1", "Kritika", "Evani takes a box"]) });
    words = "And Evani's tiffin, what's in it?";
    await k.op("update", { chat: chat(["m2", "Kritika", "she has a box to school"]) });
    expect(openAsks(k.kit.db).filter((a) => a.kind === "box").map((a) => a.key)).toEqual(["box:evani box"]);
  });

  it("after setup: a must is held with its question and nothing of it applied; the family's yes releases it, read in the same one read", async () => {
    let step = 0;
    const f = fake((u) => {
      step++;
      if (step === 1) return { hold: [{ n: 0, why: "must", ask: "Just to check: Yogesh is now vegan, from now on?" }], profiles: [{ who: "Yogesh", diet: "vegan", quote: "Yogesh is vegan now" }] };
      expect(u.waiting.length).toBe(1);
      return { released: [{ id: u.waiting[0].id, answer: "permanent", quote: "yes for good" }], profiles: [{ who: "Yogesh", diet: "vegan", quote: "Yogesh is vegan now" }] };
    });
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    k.plan([{ date: "2026-11-28", slot: "Dinner", dishes: [{ name: "Roti" }] }]);
    const r1 = await k.op("update", { chat: chat(["m1", "Kritika", "Yogesh is vegan now"]) });
    expect(r1.confirm).toEqual(["Just to check: Yogesh is now vegan, from now on?"]);
    expect(listProfiles(k.kit.db).find((p) => p.who === "Yogesh")?.diet ?? null).toBeNull();
    await k.op("update", { chat: chat(["m2", "Kritika", "yes for good"]) });
    expect(listProfiles(k.kit.db).find((p) => p.who === "Yogesh")!.diet).toBe("vegan");
    expect(f.reads().length).toBe(2);
  });

  it("a read that fails keeps the lines and answers not_read_yet; the next update reads them", async () => {
    let fail = true;
    const f = fake(() => (fail ? { ok: false, code: "timeout", message: "slow" } : MEALS_READ));
    const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
    const r1 = await k.op("update", { chat: chat(["m1", "Kritika", "Lakshmi comes at 8 Monday to Saturday. mostly poha, rice, dal and a sabzi, phulka and sabzi"]) });
    expect(r1.not_read_yet).toBe(true);
    fail = false;
    await k.op("update", { chat: [] });
    expect(f.reads().at(-1)!.user.new).toEqual(["0. Kritika: Lakshmi comes at 8 Monday to Saturday. mostly poha, rice, dal and a sabzi, phulka and sabzi"]);
    expect(listCooks(k.kit.db).length).toBe(1);
  });

  it("calls sent while one is reading are read together in one read, and each is answered", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const users: any[] = [];
    const model = async (req: ModelRequest): Promise<ModelResult> => {
      if (req.purpose !== "update: read the new lines") return ok({});
      users.push(JSON.parse(req.user));
      if (users.length === 1) await gate;
      return ok({});
    };
    const k = await boot({ model, now: NOW, household: async () => HOUSEHOLD });
    const a = k.op("update", { chat: chat(["m1", "Kritika", "first"]) });
    await new Promise((r) => setTimeout(r, 20));
    const b = k.op("update", { chat: chat(["m2", "Kritika", "second"]) });
    const c = k.op("update", { chat: chat(["m3", "Kritika", "third"]) });
    await new Promise((r) => setTimeout(r, 20));
    release();
    const [ra, rb, rc] = await Promise.all([a, b, c]);
    expect([ra.ok, rb.ok, rc.ok]).toEqual([true, true, true]);
    expect(users.map((u) => u.new)).toEqual([["0. Kritika: first"], ["0. Kritika: second", "1. Kritika: third"]]);
  });

  it("the prompt holds the catalog and the planner's tags", () => {
    const s = readSystem();
    expect(s).toContain("Rice curry [");
    expect(s).toContain("onion_garlic");
    expect(s).not.toContain("${");
  });

  it("a plate's parts as the store keeps them: a catalog kind, a food of no kind as the family's own, a box's link", () => {
    expect(templateIn({ parts: [{ kind: "Dosa", dishes: ["Dosa", "Uttapam"] }, { kind: "Chutney" }], frequency: "usually", often: "usually" }, ["Lunch"]))
      .toEqual({ parts: [{ kind: "Dosa", words: "dosa or uttapam", dish: "Dosa" }, { kind: "Chutney", words: "chutney" }], share: "usually", said: "usually" });
    expect(templateIn({ parts: [{ kind: "own", dishes: ["Nani's mash"] }] }, [])).toEqual({ parts: [{ items: ["Nani's mash"] }], share: null, said: null });
    expect(templateIn({ parts: [{ from: "lunch", kind: "Dal" }, { kind: "Roti", dishes: ["Phulka"] }] }, ["Lunch"]))
      .toEqual({ parts: [{ from: "Lunch", kind: "Dal" }, { kind: "Roti", words: "phulka" }], share: null, said: null });
  });
});
