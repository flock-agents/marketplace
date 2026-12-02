// Round 7 (Shiva on round 4 T1-T5, the owner on round 5 P1-P2; /tmp/loop-findings.md): the run's own words, and what code
// enforces of them. No model: a fake one where a read is needed.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { deriveRules } from "./profiles";
import { mergeWho } from "./setupStatus";
import { whoAsk } from "./setup";
import { asideOf, offOf } from "./makePlan";
import { mealFlags } from "./score/flags";
import { readSystem } from "./readPrompt";
import { addRule, commit, upsertSlot } from "./slotStore";
import type { PlanDay } from "./planDays";
import type { MealScore } from "./score/types";

describe("T5: a diabetic line is rules that say what they keep off, never empty avoids", () => {
  it("Gowri Shankar diabetic: the must and the should both carry their foods as items", () => {
    const rules = deriveRules([{ who: "Gowri Shankar", health: ["diabetic"] }], ["Gowri Shankar"]);
    const avoids = rules.filter((r) => r.what === "avoid");
    expect(avoids).toHaveLength(2);
    for (const r of avoids) expect(r.items?.length).toBeGreaterThan(0);
    expect(avoids.flatMap((r) => r.items)).toEqual(expect.arrayContaining(["sugar", "white_rice"]));
  });
  it("an allergy carries its food as its item", () => {
    const rules = deriveRules([{ who: "Tanvi", allergies: [{ tag: "peanut", severity: "severe" }] }], ["Tanvi"]);
    expect(rules.find((r) => r.allergy)?.items).toEqual(["peanut"]);
  });
});

describe("T2: every new person in one who-question", () => {
  it("one in the read's own words joins the merged question; every key is asked with it", () => {
    const out = mergeWho([
      { key: "who:ankita", text: whoAsk("Ankita"), kind: "who" },
      { key: "fast:appa", text: "What does Appa eat on Thursday?", kind: "fast" },
      { key: "who:agastya", text: "Who is Agastya to you?", kind: "who" },
    ]);
    expect(out.filter((a) => a.kind === "who")).toHaveLength(1);
    expect(out[0].text).toBe("Just to check: who is Ankita to you, and is that the right spelling? Who is Agastya to you?");
    expect(out[0].also).toEqual(["who:agastya"]);
  });
});

describe("T1/V2: a person fasting or away at a meal is said before its dishes", () => {
  const day = (o: Partial<PlanDay>): PlanDay => ({ date: "2026-12-03", slot: "Lunch", people: ["Shiva", "Ankita"], guests: [], occasion: null, new_dishes_allowed: null,
    skip: null, edited: false, fixed: false, why: [], fasting: [], dishes: ["Rice", "Sambar"], note: null, ...o });
  it("Thursday lunch without Gowri Shankar: \"Gowri Shankar fasting, not eating\"; never in the aside after the dishes", () => {
    expect(offOf(day({ off: [{ who: "Gowri Shankar", why: "fasting" }] }), [])).toBe("Gowri Shankar fasting, not eating");
    expect(offOf(day({ off: [{ who: "Ankita", why: "away" }] }), [{ name: "Ankita", label: null }])).toBe("Ankita away, not eating");
    expect(asideOf(day({ off: [{ who: "Gowri Shankar", why: "fasting" }] }), [], [], [])).toBeNull();
  });
  it("no one at the meal: nothing said of who is off", () => {
    expect(offOf(day({ people: [], off: [{ who: "Gowri Shankar", why: "fasting" }] }), [])).toBeNull();
  });
  it("planned: the fast day's meal line says it first", async () => {
    const k = await boot({ now: () => new Date(2026, 10, 29, 10) });
    for (const name of ["Shiva", "Gowri Shankar"]) await k.op("set_person", { name, group: "adult" });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ kind: "Rice" }, { kind: "Dal" }] }] }, "t", ch);
      addRule(tx, { what: "fasting", who: "Gowri Shankar", days: ["Thu"], slots: ["Lunch"], fast: "total", hard: true, quote: "Appa fasts on Thursday" }, "t", ch);
    });
    const r = await k.op("make_plan", { from: "2026-11-30", days: 7 });
    expect(r.ok).toBe(true);
    const thursday = r.message.split("*Thursday*")[1]?.split("\n").find((l: string) => l.startsWith("Lunch"));
    expect(thursday).toMatch(/^Lunch \(Gowri Shankar fasting, not eating\): /);
  });
});

describe("T4: a task for someone is no note", () => {
  it("the read is told to leave a task or a question for a person out", () => {
    expect(readSystem()).toContain("a task or a question for a person (something to ask, check, buy or tell someone) is no rule and no note");
  });
});

describe("P2: \"simpler?\" only against a limit the family said", () => {
  const score = (): MealScore => ({ date: "2026-12-01", slot: "Breakfast", valid: false, overall: 0, weights: { household: 25, people: 25, variety: 25, ease: 25 }, reasons: [],
    gates: [{ gate: "critical", ok: true, reason: "", who: [] }, { gate: "full_plate", ok: true, reason: "", who: [] }, { gate: "ease_cutoff", ok: false, reason: "too much work", who: [] }],
    scores: { household: 5, people: 5, variety: 5, ease: 3, person: { Yogesh: 5 } } });
  it("scrambled eggs on a guessed morning: no question", () => {
    expect(mealFlags([{ score: score(), dishes: ["Scrambled eggs"], work: null }])).toEqual([]);
  });
  it("they said it is too much work: asked, with what makes it work, in plain words", () => {
    expect(mealFlags([{ score: score(), dishes: ["Scrambled eggs", "Toast"], work: { dishes: 2, minutes: 50 } }])[0].gap.ask)
      .toBe("Tuesday breakfast is 2 dishes, about 50 minutes of cooking. Shall I keep it simpler?");
  });
});
