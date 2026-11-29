// The code rules' changes are recorded (owner, 30 Nov: measure before deciding to keep them): logging only.
import { describe, expect, it, beforeEach } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearRuleImpacts, configureRuleImpact, ruleImpact, ruleImpacts } from "./ruleImpact";
import { boot } from "./testkit";
import { commit, addRule, upsertSlot, listSlots } from "./slotStore";
import { savePerson, saveStay } from "./profiles";
import { tidyBoxes, tidyRules, swapPlate } from "./update";
import { shapedPlates } from "./setup";
import { occasional } from "./mealRead";
import { withinPlate } from "./fillWeek";
import { standingLines, mealAside } from "./notes";
import { gapsText } from "./messages";
import { shapeFor } from "./score/plates";
import { mergeWho, firstPlanFrom } from "./setupStatus";
import { whoAsk } from "./setup";
import { matchDish } from "./kinds";
import type { Rule } from "./slotStore";

const quiet = () => configureRuleImpact({ dataDir: null, log: () => {} });
beforeEach(() => { quiet(); clearRuleImpacts(); });

describe("the helper", () => {
  it("writes one JSON line per change to the data dir; a rule that changed nothing records nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "ri-")), lines: string[] = [];
    configureRuleImpact({ dataDir: dir, log: (l) => lines.push(l) });
    ruleImpact({ stage: "t", rule: "t.same", quote: "q", before: 1, after: 1, effect: "changed" });
    ruleImpact({ stage: "t", rule: "t.rule", quote: "lemon rice is lunch", before: { slots: null }, after: { slots: ["Dinner"] }, effect: "rescoped" });
    const file = readFileSync(join(dir, "rule-impact.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(file).toHaveLength(1);
    expect(file[0]).toMatchObject({ stage: "t", rule: "t.rule", quote: "lemon rice is lunch", before: { slots: null }, after: { slots: ["Dinner"] }, effect: "rescoped" });
    expect(typeof file[0].at).toBe("string");
    expect(lines[0]).toStartWith("[planner] rule-impact: t.rule rescoped:");
  });
});

describe("each stage records its overrides with before and after", () => {
  it("setup: a plate glued of whole dishes split, a lone dish given its companions, \"when he's tired\" made sometimes", () => {
    shapedPlates([{ parts: [{ kind: "Poha", words: "poha" }, { kind: "Idli", words: "idli" }] }, { parts: [{ kind: "Flavoured rice", words: "lemon rice" }] },
      { parts: [{ kind: "Flavoured rice", words: "lemon rice" }, { kind: "Sabzi", words: "a sabji" }] }], "Lunch", "setup");
    expect(ruleImpacts("mealRead.wholePlates")[0]).toMatchObject({ effect: "split", stage: "setup" });
    expect(ruleImpacts("mealRead.withCompanions")[0]).toMatchObject({ effect: "added" });
    occasional("usually", "we usually give him curd rice when he's tired");
    expect(ruleImpacts("mealRead.occasional")[0]).toMatchObject({ before: "usually", after: "sometimes", effect: "changed" });
  });
  it("update: three egg rules of one visit, one bound to the stay and the others merged; a box of a near spelling renamed", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Parents", label: "my parents", home: "visits" }, "t", ch);
      savePerson(tx, { name: "Evaani" }, "t", ch);
      saveStay(tx, { who: ["Parents"], from: "2026-12-04", to: "2026-12-13", meals: null }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["eggs"], quote: "no eggs from next Friday for 10 days while my parents are here" }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["eggs"], when_present: ["Parents"], quote: "so no eggs when they are here" }, "t", ch);
      upsertSlot(tx, { name: "Ivani's breakfast box", kind: "custom", order: 15 }, "t", ch);
      tidyRules(tx, "t", ch, "2026-11-29");
      tidyBoxes(tx, "t", ch);
    });
    expect(ruleImpacts("ruleScope.visitOf")[0]).toMatchObject({ before: { when_present: null }, after: { when_present: ["Parents"] }, effect: "rescoped" });
    expect(ruleImpacts("ruleScope.meaningOf")[0]).toMatchObject({ effect: "merged" });
    expect(ruleImpacts("update.tidyBoxes")[0]).toMatchObject({ before: "Ivani's breakfast box", after: "Evaani's breakfast box", effect: "renamed" });
    expect(listSlots(k.kit.db).some((s) => s.name === "Evaani's breakfast box")).toBe(true);
  });
  it("feedback: \"just do chapati with dal and a sabzi\" made one dal and a named sabzi, against the plain swap", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { upsertSlot(tx, { name: "Dinner", kind: "main", order: 50 }, "t", ch); });
    const day = k.plan([{ date: "2026-12-04", slot: "Dinner", dishes: ["Capsicum rice", "Lauki chana dal", "Toor dal", "Cabbage sabzi", "Chapati"].map((name) => ({ name })) }])[0];
    swapPlate(k.kit.db, day, "Capsicum rice", ["chapati", "one dal", "a sabji"], ["north_indian"], "just do chapati with dal and a sabji");
    const e = ruleImpacts("update.swapPlate")[0];
    expect(e).toMatchObject({ quote: "just do chapati with dal and a sabji", effect: "changed" });
    expect(e.before).toContain("Dal");
    expect(e.after).toEqual(["Chapati", "Lauki chana dal", "Cabbage sabzi"]);
  });
  it("plan: a plate cut to the meal's plates", () => {
    const placeOf = (n: string) => { const m = matchDish(n); return m ? { kind: m.kind, sub: m.sub, item: m.item } : null; };
    const fd = (name: string) => ({ name, new: false, not_for: [], note: null, for_people: [], linked: false });
    const before = ["Chapati", "Mixed dal", "Palak dal"].map(fd);
    const after = withinPlate(before, { kind: "main", templates: [{ parts: [{ kind: "Roti", words: "chapati" }, { kind: "Dal", words: "dal" }] }] }, placeOf);
    expect(after.map((x) => x.name)).toEqual(["Chapati", "Mixed dal"]);
    expect(ruleImpacts("fillWeek.withinPlate")[0]).toMatchObject({ before: ["Chapati", "Mixed dal", "Palak dal"], after: ["Chapati", "Mixed dal"], effect: "dropped" });
  });
  it("notes and messages: a sentence made short, a misspelt food word, a planner note kept from the family", () => {
    const note = (who: string, quote: string, more: Partial<Rule> = {}) => ({ id: quote, hard: false, what: "note", who, quote, slots: null, days: null, items: null, to: null, frequency: null,
      per_meal: null, fasting_food: null, targets: null, gives: null, when_present: null, ...more }) as Rule;
    standingLines([note("Yogesh", "take less of the sabzi and more dal or paneer")]);
    expect(ruleImpacts("notes.compactNote")[0]).toMatchObject({ before: "take less of the sabzi and more dal or paneer", after: "less sabzi, more dal or paneer" });
    mealAside([note("Appa", "two phukkas", { slots: ["Dinner"] })], (w) => w);
    expect(ruleImpacts("notes.speltRight")[0]).toMatchObject({ before: "two phukkas", after: "two phulkas" });
    gapsText(["Fri Agastya's school tiffin: nothing for its Poha"]);
    expect(ruleImpacts("messages.forTheFamily")[0]).toMatchObject({ effect: "dropped", after: null });
  });
  it("score: dinner's dal not asked of idli with sambar", () => {
    shapeFor([{ meal: "dinner", who: null, kind: null, needs: ["Dal"] }], "dinner", "Yogesh", [{ kind: "Idli", role: "complete" }, { kind: "Rice curry", role: "main" }]);
    expect(ruleImpacts("plates.wholeDishPlate")[0]).toMatchObject({ before: "no dal", after: null, effect: "dropped" });
  });
  it("status: two new people in one question; the first plan from today at 00:22", () => {
    mergeWho(["Kritika", "Ivani"].map((n) => ({ key: `who:${n.toLowerCase()}`, text: whoAsk(n), kind: "who" as const })));
    expect(ruleImpacts("setupStatus.mergeWho")[0]).toMatchObject({ effect: "merged" });
    firstPlanFrom("2026-11-30", new Date(2026, 10, 30, 0, 22));
    expect(ruleImpacts("setupStatus.firstPlanDay")[0]).toMatchObject({ before: "2026-12-01", after: "2026-11-30" });
  });
  it("people: Flock's \"kid\" is never saved as a person", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { savePerson(tx, { name: "kid" }, "t", ch); });
    expect(ruleImpacts("profiles.isOnePersonLabel")[0]).toMatchObject({ quote: "kid", effect: "dropped" });
  });
});
