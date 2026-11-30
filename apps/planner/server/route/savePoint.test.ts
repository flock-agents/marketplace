// The save point (route/savePoint.ts): the one place the planned meals are written, and its checks. Every write path is
// covered by these invariants here and by the replays (zReplayR16*, yShiva*, xOwner*), which assert no refusal at any step.
import { beforeEach, describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { boot } from "../testkit";
import { addRule, commit, listSlotDays, upsertLibrary, upsertSlot } from "../slotStore";
import { clearSaveRefusals, savePlan, SaveRefused, saveRefusals } from "./savePoint";
import { keyOf, scopeOf } from "./scope";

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
  it("someone with one dish twice at one meal (the family's chapati and their own chapati)", async () => {
    const { write } = await home();
    const put = [dinner(MON, [{ dish: "Chapati" }, { dish: "Toor dal" }, { dish: "Chapati ", for_people: ["Leo"] }])];
    expect(refusedBy(() => write({ scope: scopeOf("meal", put, "an edit"), put, said: new Set(put.map(keyOf)) }))[0]).toContain("Leo has one dish twice");
    // Two breads are two plates; off the family's chapati, their own phulka is their one bread.
    const two = [dinner(MON, [{ dish: "Chapati" }, { dish: "Toor dal" }, { dish: "Phulka", for_people: ["Leo"] }])];
    expect(refusedBy(() => write({ scope: scopeOf("meal", two, "an edit"), put: two, said: new Set(two.map(keyOf)) }))[0]).toContain("Chapati and Phulka");
    const ok = [dinner(MON, [{ dish: "Chapati", not_for: ["Leo"] }, { dish: "Toor dal" }, { dish: "Phulka", for_people: ["Leo"] }])];
    expect(refusedBy(() => write({ scope: scopeOf("meal", ok, "an edit"), put: ok, said: new Set(ok.map(keyOf)) }))).toEqual([]);
  });
  it("a dish on someone's plate against their hard food rule", async () => {
    const { k, write } = await home();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      addRule(tx, { hard: true, what: "avoid", who: "Leo", items: ["peanut"], quote: "no peanuts for him" }, "t", ch);
      upsertLibrary(tx, { name: "Peanut chikki", slot: "Dinner", kind: "Sweet", contains: ["peanut"], contains_read: ["peanut"] }, "t", ch);
    });
    const put = [dinner(MON, [{ dish: "Chapati" }, { dish: "Toor dal" }, { dish: "Peanut chikki" }])];
    expect(refusedBy(() => write({ scope: scopeOf("meal", put, "an edit"), put, said: new Set(put.map(keyOf)) })).join()).toContain("Leo");
    const off = [dinner(MON, [{ dish: "Chapati" }, { dish: "Toor dal" }, { dish: "Peanut chikki", not_for: ["Leo"] }])];
    expect(refusedBy(() => write({ scope: scopeOf("meal", off, "an edit"), put: off, said: new Set(off.map(keyOf)) }))).toEqual([]);
  });
  it("a dish type planned as a dish: the catalog's kind word, or a food the model judged a kind on that meal's plate (exp.3: \"Phulka, Aloo\")", async () => {
    const { k, write } = await home();
    // The model judged "aloo" a kind of sabzi: its row went onto the dinner's plate as the family's words for the sabzi.
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "Dinner", templates: [{ parts: [{ kind: "Roti" }, { kind: "Sabzi", words: "aloo or beans" }] }] }, "t", ch));
    const put = [dinner(MON, [{ dish: "Chapati" }, { dish: "Aloo" }]), dinner(TUE, [{ dish: "Chapati" }, { dish: "Sabzi" }])];
    expect(refusedBy(() => write({ scope: scopeOf("week", put, "a week"), put, said: new Set(put.map(keyOf)) }))).toEqual([
      `${MON} Dinner: Aloo is a kind of dish, not a dish`, `${TUE} Dinner: Sabzi is a kind of dish, not a dish`]);
    const real = [dinner(MON, [{ dish: "Chapati" }, { dish: "Jeera aloo" }])];
    expect(refusedBy(() => write({ scope: scopeOf("week", real, "a week"), put: real, said: new Set(real.map(keyOf)) }))).toEqual([]);
  });
  it("a changed meal below its bar with neither a note nor a question", async () => {
    const { write } = await home();
    const put = [dinner(MON, [{ dish: "Chapati" }, { dish: "Toor dal" }])], k0 = keyOf(put[0]);
    expect(refusedBy(() => write({ scope: scopeOf("week", put, "a week"), put, said: new Set([k0]), bars: { below: new Set([k0]), explained: new Set() } })))
      .toEqual([`${k0}: below its bar, no note or question`]);
    expect(refusedBy(() => write({ scope: scopeOf("week", put, "a week"), put, said: new Set([k0]), bars: { below: new Set([k0]), explained: new Set([k0]) } }))).toEqual([]);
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
