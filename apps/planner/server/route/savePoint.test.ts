// The save point (route/savePoint.ts): the one place the planned meals are written, and its checks. Every write path is
// covered by these invariants here and by the replays (zReplayR16*, yShiva*, xOwner*), which assert no refusal at any step.
import { beforeEach, describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { boot } from "../testkit";
import { addRule, commit, listSlotDays, upsertLibrary, upsertSlot } from "../slotStore";
import { clearSaveRefusals, savePlan, SaveRefused, saveRefusals } from "./savePoint";
import { keyOf, scopeOf } from "./scope";
import { ruleImpacts } from "../ruleImpact";

const MON = "2026-12-07", TUE = "2026-12-08";
const people = ["Leo", "Mira"];
async function home() {
  const k = await boot({ now: () => new Date(2026, 11, 6, 10) });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const [name, order] of [["Breakfast", 10], ["Dinner", 50]] as const) upsertSlot(tx, { name, kind: "main", order, active: true, usual_people: people }, "t", ch);
    for (const [name, kind] of [["Chapati", "Roti"], ["Phulka", "Roti"], ["Toor dal", "Dal"], ["Poha", "Poha"]] as const) upsertLibrary(tx, { name, slot: name === "Poha" ? "Breakfast" : "Dinner", kind }, "t", ch);
  });
  const write = (w: Parameters<typeof savePlan>[1]) => commit(k.kit.db, k.kit.emitChange, (tx, ch) => savePlan(tx, w, "t", ch));
  return { k, write };
}
const dinner = (date: string, dishes: { dish: string; for_people?: string[]; not_for?: string[] }[]) => ({ date, slot: "Dinner", people, dishes });
const refusedBy = (run: () => unknown): string[] => { try { run(); return []; } catch (e) { if (e instanceof SaveRefused) return e.problems; throw e; } };

beforeEach(() => clearSaveRefusals());

describe("what the model weighed is never refused (owner, exp.6: the model decides, the save point logs)", () => {
  it("a dish on someone's plate that code reads as against their hard food rule is saved, the finding logged", async () => {
    const { k, write } = await home();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      addRule(tx, { hard: true, what: "avoid", who: "Leo", items: ["peanut"], quote: "no peanuts for him" }, "t", ch);
      upsertLibrary(tx, { name: "Peanut chikki", slot: "Dinner", kind: "Sweet", contains: ["peanut"], contains_read: ["peanut"] }, "t", ch);
    });
    const put = [dinner(MON, [{ dish: "Chapati" }, { dish: "Toor dal" }, { dish: "Peanut chikki" }])];
    expect(refusedBy(() => write({ scope: scopeOf("meal", put, "an edit"), put, said: new Set(put.map(keyOf)) }))).toEqual([]);
    expect(listSlotDays(k.kit.db, {})[0].dishes.map((x) => x.dish)).toContain("Peanut chikki");
    expect(JSON.stringify(ruleImpacts("savePoint.found").at(-1)?.after)).toContain("Leo");
    expect(saveRefusals()).toEqual([]);
  });
});

describe("the save point refuses a write that breaks a guarantee, saving nothing", () => {
  it("a meal outside the write's scope changed", async () => {
    const { k, write } = await home();
    const put = [dinner(MON, [{ dish: "Chapati" }, { dish: "Toor dal" }]), dinner(TUE, [{ dish: "Chapati" }, { dish: "Toor dal" }])];
    const problems = refusedBy(() => write({ scope: scopeOf("meal", [{ date: MON, slot: "Dinner" }], "an edit of Monday"), put, said: new Set(put.map(keyOf)) }));
    expect(problems).toEqual([`${TUE}|dinner: changed outside the write's scope`]);
    expect(listSlotDays(k.kit.db, {})).toEqual([]);
    expect(saveRefusals().length).toBe(1);
  });
  it("a changed meal the reply does not name", async () => {
    const { write } = await home();
    const put = [dinner(MON, [{ dish: "Chapati" }, { dish: "Toor dal" }]), dinner(TUE, [{ dish: "Chapati" }, { dish: "Toor dal" }])];
    expect(refusedBy(() => write({ scope: scopeOf("rule", put, "a rule"), put, said: new Set([keyOf(put[0])]) }))).toEqual([`${TUE}|dinner: changed, not in the reply`]);
  });
  it("a write that keeps a meal outside its scope exactly as it was passes (no change, nothing to say)", async () => {
    const { write } = await home();
    const tue = dinner(TUE, [{ dish: "Chapati" }, { dish: "Toor dal" }]);
    write({ scope: scopeOf("week", [tue], "a week"), put: [tue], said: new Set([keyOf(tue)]) });
    const mon = dinner(MON, [{ dish: "Poha" }]);
    expect(refusedBy(() => write({ scope: scopeOf("meal", [mon], "an edit"), put: [mon, tue], said: new Set([keyOf(mon)]) }))).toEqual([]);
  });
});

describe("nothing writes the planned meals but the save point", () => {
  const dir = join(import.meta.dir, "..");
  const files = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === "node_modules" ? [] : files(p)) : /\.ts$/.test(f) ? [p] : []; });
  const source = files(dir).filter((p) => !/\.test\.ts$|\.fixture\.ts$|\/testkit\.ts$/.test(p));
  const rel = (p: string) => p.slice(dir.length + 1);
  it("no drizzle write of slot_days, slot_dishes or their ingredients outside route/slotWrites.ts", () => {
    const write = /\.(insert|update|delete)\(\s*(slot_days|slot_dishes|ingredients)\w*\s*\)/;
    const raw = /(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?(slot_days|slot_dishes|dish_ingredients)\b/i;
    const hits = source.filter((p) => rel(p) !== "route/slotWrites.ts").flatMap((p) => readFileSync(p, "utf8").split("\n").flatMap((l, i) => (write.test(l) || raw.test(l) ? [`${rel(p)}:${i + 1}`] : [])));
    expect(hits).toEqual([]);
  });
  it("only the save point imports the raw writes; only tests and fixtures use its unchecked fixture write", () => {
    const rawUse = source.filter((p) => rel(p) !== "route/savePoint.ts" && /from "[./]*(route\/)?slotWrites"/.test(readFileSync(p, "utf8"))).map(rel);
    const fixtureUse = source.filter((p) => rel(p) !== "route/savePoint.ts" && /\bfixtureWrite\b/.test(readFileSync(p, "utf8"))).map(rel);
    expect(rawUse).toEqual([]);
    expect(fixtureUse).toEqual([]);
  });
});

describe("the save point tidies and logs, never refuses, what is the model's judgement (owner, exp.5)", () => {
  const plate = (k: Awaited<ReturnType<typeof home>>["k"], date: string) => listSlotDays(k.kit.db, { from: date, to: date })[0].dishes.map((x) => [x.dish, x.for_people]);
  it("one dish twice on someone's plate, identical (the family's chapati and their own): one row kept, the family's", async () => {
    const { k, write } = await home();
    const put = [dinner(MON, [{ dish: "Chapati" }, { dish: "Toor dal" }, { dish: "Chapati ", for_people: ["Leo"] }])];
    expect(refusedBy(() => write({ scope: scopeOf("meal", put, "an edit"), put, said: new Set(put.map(keyOf)) }))).toEqual([]);
    expect(plate(k, MON)).toEqual([["Chapati", []], ["Toor dal", []]]);
    // Two different breads are two dishes: kept as given, the score's to judge.
    const two = [dinner(TUE, [{ dish: "Chapati" }, { dish: "Toor dal" }, { dish: "Phulka", for_people: ["Leo"] }])];
    expect(refusedBy(() => write({ scope: scopeOf("meal", two, "an edit"), put: two, said: new Set(two.map(keyOf)) }))).toEqual([]);
    expect(plate(k, TUE)).toEqual([["Chapati", []], ["Toor dal", []], ["Phulka", ["Leo"]]]);
    expect(saveRefusals()).toEqual([]);
  });
  it("a dish type planned as a dish, or a meal below its bar with nothing said, is saved and logged", async () => {
    const { write } = await home();
    const put = [dinner(MON, [{ dish: "Chapati" }, { dish: "Sabzi" }])], k0 = keyOf(put[0]);
    expect(refusedBy(() => write({ scope: scopeOf("week", put, "a week"), put, said: new Set([k0]), bars: { below: new Set([k0]), explained: new Set() } }))).toEqual([]);
  });
});
