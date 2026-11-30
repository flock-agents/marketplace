// Round 12 (owner, 30 Nov: the open issues are critical): what code enforces. A fake model only, no runs.
import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { boot, tempDir } from "./testkit";
import { addRule, commit, listLibrary, listRules, listSlotDays, listSlots, upsertLibrary, upsertSlot, HISTORY_WEEKS } from "./slotStore";
import { fixtureWrite, pruneHistory } from "./route/savePoint";
const { saveSlotDay } = fixtureWrite;
import { listStays, savePerson, saveStay } from "./profiles";
import { people as people_t } from "./db/schema";
import { CHAT_KEPT, keptReads, READ_DAYS, READ_KEPT } from "./updateState";
import { appendRotated } from "./ruleImpact";
import { buildDays } from "./planDays";
import { plateFullness } from "./score/plates";
import { missingBoxes, scoreLines } from "./score/scorePlan";
import type { ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NOW = () => new Date(2026, 10, 30, 7, 0);
const reading = (read: () => unknown) => async (req: ModelRequest) => (req.purpose === "update: read the new lines" ? ok(read()) : ok({}));

describe("1: a said box always exists, its person never at the home meal it replaces", () => {
  it("\"agastya takes the same lunch we make at home\" read as a remove and carries: the tiffin stays, as lunch made", async () => {
    const k = await boot({ model: reading(() => ({ meals: [{ op: "remove", name: "Agastya's tiffin", quote: "agastya takes the same lunch we make at home" }],
      weekday_lunch: [{ person: "Agastya", lunch: "carries", quote: "agastya takes the same lunch we make at home" }] })), now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const n of ["Shiva", "Agastya"]) savePerson(tx, { name: n }, "t", ch);
      upsertSlot(tx, { name: "Lunch", kind: "main", order: 30 }, "t", ch);
      upsertSlot(tx, { name: "Agastya's tiffin", kind: "custom", order: 35, usual_people: ["Agastya"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"] }, "t", ch);
    });
    await k.op("update", { chat: [{ id: "m1", who: "Shiva", text: "agastya takes the same lunch we make at home" }] });
    // 4.6 (plates.ts): the box is his packed plate of the lunch on its days, a plate rule.
    const box = listRules(k.kit.db).find((r) => r.what === "packed" && r.who === "Agastya");
    expect([box?.words, box?.slots, box?.days]).toEqual(["Agastya's tiffin", ["Lunch"], ["Mon", "Tue", "Wed", "Thu", "Fri"]]);
  });
});

describe("2: one person once, by the read's word, and nothing left of someone gone", () => {
  it("\"my parents are Rajesh and Meera\" (of: the Parents' id): two people with its rules and stay, no Parents row", async () => {
    let id = "";
    const k = await boot({ model: reading(() => ({ people: [{ op: "add", name: "Rajesh", of: id, home: "visits", quote: "my parents are rajesh and meera" }, { op: "add", name: "Meera", of: id, home: "visits", quote: "my parents are rajesh and meera" }] })), now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Yogesh" }, "t", ch);
      savePerson(tx, { name: "Parents", label: "Parents", home: "visits" }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["egg"], when_present: ["Parents"], quote: "no eggs when they are here" }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", who: "Parents", items: ["onion"], quote: "they don't eat onion" }, "t", ch);
      saveStay(tx, { who: ["Parents"], from: "2026-12-04", to: "2026-12-13", meals: null }, "t", ch);
    });
    id = k.kit.db.select().from(people_t).all().find((p) => p.name === "Parents")!.id;
    await k.op("update", { chat: [{ id: "m1", who: "Yogesh", text: "my parents are rajesh and meera" }] });
    const names = k.kit.db.select().from(people_t).all().map((p) => p.name).sort();
    expect(names).toEqual(["Meera", "Rajesh", "Yogesh"]);
    const rules = listRules(k.kit.db).filter((r) => !r.source);
    expect(rules.find((r) => r.when_present?.length)?.when_present?.sort()).toEqual(["Meera", "Rajesh"]);
    expect(rules.filter((r) => r.quote === "they don't eat onion").map((r) => r.who).sort()).toEqual(["Meera", "Rajesh"]);
    expect(listStays(k.kit.db)[0].who.sort()).toEqual(["Meera", "Rajesh"]);
  });
  it("same_as: \"Tanvee\" is the saved Tanvi, renamed, the older row kept; never two rows", async () => {
    let id = "";
    const k = await boot({ model: reading(() => ({ people: [{ op: "add", name: "Tanvee", same_as: id, quote: "Tanvee has school" }] })), now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => savePerson(tx, { name: "Tanvi" }, "t", ch));
    id = k.kit.db.select().from(people_t).all()[0].id;
    await k.op("update", { chat: [{ id: "m1", who: "Yogesh", text: "Tanvee has school" }] });
    const rows = k.kit.db.select().from(people_t).all();
    expect(rows.map((p) => [p.id, p.name])).toEqual([[id, "Tanvee"]]);
  });
  it("a rule said twice is one; a removed person's rules, stay and box go", async () => {
    const k = await boot({ model: reading(() => ({ people: [{ op: "remove", name: "Ekam", quote: "there is no Ekam, that was a typo" }] })), now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const n of ["Yogesh", "Ekam"]) savePerson(tx, { name: n }, "t", ch);
      for (let i = 0; i < 2; i++) addRule(tx, { hard: true, what: "avoid", who: "Yogesh", items: ["peanut"], quote: `no peanuts ${i}` }, "t", ch);
      addRule(tx, { hard: false, what: "note", who: "Ekam", words: "less spicy", quote: "less spicy for Ekam" }, "t", ch);
      upsertSlot(tx, { name: "Ekam's tiffin", kind: "custom", order: 35, usual_people: ["Ekam"], days: ["Mon"] }, "t", ch);
    });
    await k.op("update", { chat: [{ id: "m1", who: "Yogesh", text: "there is no Ekam, that was a typo" }] });
    expect(k.kit.db.select().from(people_t).all().map((p) => p.name)).toEqual(["Yogesh"]);
    expect(listRules(k.kit.db).filter((r) => !r.source).map((r) => r.who)).toEqual(["Yogesh"]);
    expect(listSlots(k.kit.db).map((s) => s.name)).not.toContain("Ekam's tiffin");
  });
});

describe("3: a dish the planner suggested that the family swapped is not suggested again", () => {
  it("shahi paneer swapped for chole: dropped from the suggestions", async () => {
    const k = await boot({ now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Shiva" }, "t", ch);
      upsertSlot(tx, { name: "Dinner", kind: "main", order: 50 }, "t", ch);
      upsertLibrary(tx, { name: "Shahi paneer", slot: "Dinner", kind: "Gravy", origin: "planner_suggested", catalog_item: "Shahi paneer" }, "t", ch);
      saveSlotDay(tx, { date: "2026-12-03", slot: "Dinner", people: ["Shiva"], dishes: [{ dish: "Chapati" }, { dish: "Shahi paneer" }] }, "app", ch);
    });
    await k.op("set_slot_day", { date: "2026-12-03", slot: "Dinner", dishes: ["Chapati", "Chole"] });
    const row = listLibrary(k.kit.db, { names: ["Shahi paneer"] })[0];
    expect([row.untried, row.offers >= 2]).toEqual([true, true]);
  });
});

describe("4: the score measures each meal by its own plates and each person where they eat", () => {
  it("a chapati-dal dinner is a full plate by the family's own dinner plates", () => {
    const f = plateFullness({ meal: "dinner", cuisines: ["south"], ways: [["Roti", "Dal"], ["Roti", "Sabzi"]] },
      { name: "Shiva", plate: [{ name: "Chapati", kind: "Roti", role: "staple" }, { name: "Palak dal", kind: "Dal", role: "main" }] as any }, []);
    expect(f?.value).toBe(10);
  });
  it("Appa's own breakfast every day (ragi dosa or oats) takes him off the family's breakfast", () => {
    const slots = [{ id: "b", name: "Breakfast", kind: "main", order: 10, usual_people: [], days: [], skip_days: [], templates: [{ parts: [{ kind: "Idli" }] }], addon_of: null, extras: false, active: true },
      { id: "a", name: "Appa's breakfast", kind: "addon", addon_of: "Breakfast", order: 11, usual_people: ["Appa"], days: [], skip_days: [], extras: false, active: true,
        templates: [{ parts: [{ kind: "Dosa", dish: "Ragi dosa" }], share: "usually" }, { parts: [{ kind: "Porridge", dish: "Oats" }], share: "usually" }] }] as any;
    const days = buildDays({ weekStart: "2026-11-30", from: "2026-11-30", slots, people: ["Shiva", "Appa"], rules: [], household: { weekly: null, dated: [] } as any, changes: [], saved: [] });
    expect(days.find((d) => d.slot === "Breakfast")?.people).toEqual(["Shiva"]);
    expect(days.find((d) => d.slot === "Appa's breakfast")?.people).toEqual(["Appa"]);
  });
  it("a school box with nothing planned on a planned day fails its person's full plate", () => {
    const box = { name: "Agastya's tiffin", kind: "custom", usual_people: ["Agastya"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"] } as any;
    const lunch = { date: "2026-12-04", slot: "Lunch", people: ["Shiva"], dishes: [{ dish: "Rice" }], skip: null } as any;
    const out = missingBoxes([box], [lunch], { from: "2026-12-04", to: "2026-12-04" });
    expect(out.map((m) => [m.slot, m.gates[0].ok, m.scores.person])).toEqual([["Agastya's tiffin", false, { Agastya: 0 }]]);
    expect(scoreLines({ from: "2026-12-04", to: "2026-12-04", meals: out, mean: 0 })[0]).toContain("full_plate:FAIL");
  });
});

describe("B: bounded history", () => {
  it("the reader keeps the last CHAT_KEPT lines and read keys within READ_DAYS, at most READ_KEPT", () => {
    expect(CHAT_KEPT).toBe(20);
    const now = new Date("2026-11-30T10:00:00Z");
    const old = { k: "old", at: new Date(now.getTime() - (READ_DAYS + 1) * 86_400_000).toISOString() };
    const many = Array.from({ length: READ_KEPT + 5 }, (_, i) => ({ k: `k${i}`, at: now.toISOString() }));
    const kept = keptReads([old, ...many, "bare"], now);
    expect(kept.length).toBe(READ_KEPT);
    expect(kept.some((m) => typeof m !== "string" && m.k === "old")).toBe(false);
  });
  it("a data log rotates past its size, keeping one previous file", () => {
    const dir = tempDir(), path = join(dir, "read-log.jsonl");
    writeFileSync(path, "x".repeat(90));
    appendRotated(path, "y".repeat(20), "read-log", 100);
    expect(existsSync(join(dir, "read-log.1.jsonl"))).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("y".repeat(20));
  });
  it("planned days older than HISTORY_WEEKS go; the newer stay", async () => {
    const k = await boot({ now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      upsertSlot(tx, { name: "Lunch", kind: "main", order: 30 }, "t", ch);
      saveSlotDay(tx, { date: "2026-01-05", slot: "Lunch", dishes: [{ dish: "Rice" }] }, "app", ch);
      saveSlotDay(tx, { date: "2026-11-02", slot: "Lunch", dishes: [{ dish: "Rice" }] }, "app", ch);
    });
    expect(HISTORY_WEEKS).toBe(26);
    expect(commit(k.kit.db, k.kit.emitChange, (tx, ch) => pruneHistory(tx, "2026-11-30", ch))).toBe(1);
    expect(listSlotDays(k.kit.db, { from: "2025-01-01", to: "2026-12-31" }).map((d) => d.date)).toEqual(["2026-11-02"]);
  });
});
