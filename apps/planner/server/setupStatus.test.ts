// The Butler's setup status (setupStatus.ts) from the planner's own questions (setupQuestions.ts): pure checks on a
// snapshot, and the route on a booted app with a fake model.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { byTopic, holds, lunchKnown, setupStatus, statusHousehold, FIRST_PLAN_DAYS, NOW_MAX, type Snapshot } from "./setupStatus";
import { askedIn, QUESTIONS } from "./setupQuestions";
import { addDays } from "./dates";
import type { ModelRequest, ModelResult } from "./model";

const TODAY = "2026-11-27";
// A made-up family (not an eval household): the speaker, her husband at the office, a child at school, a cook.
const FACTS = {
  "household.people": [{ name: "Meera", relation: "self", group: "adult" }, { name: "Arjun", relation: "husband", group: "adult" }, { name: "Tara", age: 8, group: "child" }],
  "household.help": [{ role: "cook", name: "Lakshmi", days: ["Mon-Sat"], times: "8am" }],
  "household.weekly": [{ person: "Arjun", where: "office", weekdays: ["Mon-Fri"] }, { person: "Tara", where: "school", weekdays: ["Mon-Fri"] }],
};
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({ household: statusHousehold(FACTS), facts: {}, answered: [], skipped: [], heard: {}, saved: [],
  apps: { named: [], connected: [], historyRead: false }, childOwn: [], planned: [], feedback: false, asks: [], ...over });
/** The planner's own checklist (the rich status), as its page reads it. */
const checklist = async (k: Awaited<ReturnType<typeof boot>>): Promise<any> => (await k.owner("GET", "/api/setup/checklist")).body;
const ids = (s: ReturnType<typeof setupStatus>, critical?: string) => s.missing.filter((m) => !critical || m.critical === critical).map((m) => m.id);

describe("status from the planner's own questions", () => {
  it("asks at most NOW_MAX blocking questions now, related ones together, in the manifest's order and wording; the rest after", () => {
    const s = setupStatus(snap(), TODAY);
    expect(s.ready).toBe(false);
    expect(s.stage).toBe("asking");
    expect(ids(s, "blocks_first_task")).toHaveLength(NOW_MAX);
    expect(ids(s, "blocks_first_task")).toEqual(["lunchWhere", "childSame", "differently"]);
    expect(ids(s, "later")).toEqual(["cook", "otherDays", "roles", "familyBreakfast", "familyLunch", "familyDinner"]);
    const cook = s.missing.find((m) => m.id === "cook")!;
    expect(cook.ask).toBe("Which meals does Lakshmi make, and when does she come?");
    expect(s.missing.find((m) => m.id === "lunchWhere")!.ask).toBe("On weekdays Arjun is at the office and Tara is at school; you have lunch at home. Who carries lunch from home, and who eats out?");
    expect(s.next).toContain("lunchWhere, childSame, differently");
    expect(s.next).not.toContain("app's words");
  });

  it("the gaps asked together are of one topic, most needed first; a topic short of NOW_MAX is followed by the next one's", () => {
    const s = setupStatus(snap(), TODAY);
    expect(s.gaps.map((g) => [g.id, g.topic])).toEqual([["lunchWhere", "people"], ["childSame", "people"], ["differently", "people"]]);
    const people = setupStatus(snap({ answered: ["lunchWhere", "childSame", "differently"] }), TODAY);
    expect(people.gaps.map((g) => [g.id, g.topic])).toEqual([["cook", "cooking"], ["otherDays", "cooking"], ["roles", "cooking"]]);
    expect(byTopic([{ id: "familyLunch" }, { id: "cook" }, { id: "familyDinner" }, { id: "pain" }, { id: "otherDays" }]).map((x) => x.id))
      .toEqual(["familyLunch", "familyDinner", "cook", "otherDays", "pain"]);
  });

  it("never asks the grocery apps before the first plan; a question with a default never blocks", () => {
    const s = setupStatus(snap(), TODAY);
    for (const id of ["apps", "mainApp", "connectLater", "orderFindings"]) expect(ids(s)).not.toContain(id);
    for (const id of ["pain", "cookTime", "subscriptions"]) expect(s.missing.find((m) => m.id === id)!.critical).toBe("improves");
    expect(s.missing.find((m) => m.id === "cookTime")!.default).toBe("I assumed the cook has time for the full meal.");
  });

  it("asks a question heard in passing in its recall form, with what was heard", () => {
    const s = setupStatus(snap({ heard: { familyBreakfast: "idli, dosa or poha" } }), TODAY);
    const b = s.missing.find((m) => m.id === "familyBreakfast")!;
    expect(b.heard).toBe("idli, dosa or poha");
    expect(b.ask).toBe("You mentioned idli, dosa or poha for breakfast. Anything else?");
  });

  it("a question is done only when its facts are saved or it was answered; never by being asked", () => {
    const s = setupStatus(snap({ facts: { lunchWhere: "Arjun carries lunch" }, answered: ["cook"] }), TODAY);
    expect(ids(s)).not.toContain("lunchWhere");
    expect(ids(s)).not.toContain("cook");
    expect(ids(s, "blocks_first_task")).toEqual(["otherDays", "roles", "childSame"]);
  });

  it("a skipped question never blocks: later before the first plan, offered once more after it", () => {
    const all = ["lunchWhere", "cook", "otherDays", "roles", "childSame", "familyBreakfast", "familyLunch", "familyDinner"];
    let s = setupStatus(snap({ answered: all, skipped: ["differently"] }), TODAY);
    expect(s.ready).toBe(true);
    expect(s.missing.find((m) => m.id === "differently")!.critical).toBe("later");
    s = setupStatus(snap({ answered: all, skipped: ["differently"], planned: [TODAY] }), TODAY);
    expect(s.missing[0]).toMatchObject({ id: "differently", critical: "improves" });
  });

  it("follows the manifest's when: no cook, no cook questions (the household's cooking question instead); no children, no child questions", () => {
    const facts = { ...FACTS, "household.help": [], "household.people": FACTS["household.people"].slice(0, 2) };
    const s = setupStatus(snap({ household: statusHousehold(facts) }), TODAY);
    expect(ids(s)).not.toContain("cook");
    expect(ids(s)).not.toContain("childSame");
    expect(s.missing.find((m) => m.id === "otherDays")!.ask).toBe("Who cooks at home, and is any meal eaten out or ordered in, on which days?");
    expect(holds("!groceryApps and shoppers", snap({ roles: { decides: [], shops: ["Arjun"] } }))).toBe(true);
    expect(holds("!groceryApps and shoppers", snap({ household: statusHousehold({ ...facts, "household.groceriesBy": [{ person: "Arjun" }] }) }))).toBe(false);
    expect(holds("childDiffers", snap({ childOwn: ["Tara's lunch box"] }))).toBe(true);
  });

  it("answered questions leave the list; all blocking answered is ready, then the first task: 3 days from tomorrow", () => {
    const blocking = ["lunchWhere", "cook", "otherDays", "roles", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "differently"];
    const s = setupStatus(snap({ answered: blocking }), TODAY);
    expect(s.ready).toBe(true);
    expect(s.stage).toBe("first_task");
    expect(s.first_task).toBe(`Make a ${FIRST_PLAN_DAYS}-day meal plan from tomorrow`);
    expect(s.next).toContain(`plan (${FIRST_PLAN_DAYS} days from tomorrow, ${addDays(TODAY, 1)})`);
    expect(s.gaps).toEqual([]);
    expect(s.coverage.filter((c) => c.required === "first_plan").every((c) => c.covered === "answered")).toBe(true);
  });

  it("coverage: a topic is covered by its structured core, or by words; a must said only in words keeps it open; at most 3 gaps, ranked", () => {
    let s = setupStatus(snap({}), TODAY);
    expect(s.gaps.map((g) => g.id)).toEqual(s.missing.filter((m) => m.critical === "blocks_first_task").map((m) => m.id));
    expect(s.gaps.length).toBe(3);
    expect(s.gaps[0].why).toContain("needed for the first plan");
    s = setupStatus(snap({ structured: ["familyDinner", "differently"], facts: { familyLunch: "rice, dal" } }), TODAY);
    const cov = Object.fromEntries(s.coverage.map((c) => [c.id, c.covered]));
    expect([cov.familyDinner, cov.familyLunch, cov.differently, cov.familyBreakfast]).toEqual(["structured", "words", "structured", null]);
    s = setupStatus(snap({ structured: ["differently"], mustsOpen: ["Meera: allergy to dust"] }), TODAY);
    expect(s.coverage.find((c) => c.id === "differently")!.covered).toBeNull();
  });

  it("after the first plan: feedback, the rest of the week, then the grocery apps; done once those are asked", () => {
    const blocking = ["lunchWhere", "cook", "otherDays", "roles", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "differently"];
    const three = [0, 1, 2].map((i) => addDays(TODAY, i));
    let s = setupStatus(snap({ answered: blocking, planned: three }), TODAY);
    expect(s.stage).toBe("feedback");
    expect(s.missing[0].id).toBe("apps");
    expect(s.next).toContain("Ask one question about the plan");
    s = setupStatus(snap({ answered: blocking, planned: three, feedback: true }), TODAY);
    expect(s.next).toContain(`make_plan { from: "2026-11-30", days: 4 }`);
    const week = Array.from({ length: 7 }, (_, i) => addDays(TODAY, i));
    s = setupStatus(snap({ answered: blocking, planned: week, feedback: true }), TODAY);
    expect(s.stage).toBe("feedback");
    expect(s.next).toContain("grocery apps");
    s = setupStatus(snap({ answered: [...blocking, "apps"], planned: week, feedback: true }), TODAY);
    expect(s.stage).toBe("done");
  });

  it("named grocery apps are only saved: connecting is offered once after the plan, then done whatever the answer", () => {
    const blocking = ["lunchWhere", "cook", "otherDays", "roles", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "differently"];
    const week = Array.from({ length: 7 }, (_, i) => addDays(TODAY, i));
    const named = { named: ["zepto", "swiggy-instamart"], connected: [], historyRead: false };
    const base = { answered: blocking, planned: week, feedback: true, apps: named, facts: { apps: "Zepto, Swiggy Instamart" }, roles: { decides: [], shops: ["Arjun"] } };
    let s = setupStatus(snap(base), TODAY);
    expect(s.stage).toBe("feedback");
    expect(s.step).toEqual({ do: "connect_apps", apps: ["Zepto", "Swiggy Instamart"], shoppers: ["Arjun"] });
    expect(s.next).toContain("Offer once to connect Zepto and Swiggy Instamart");
    // Before the first plan, naming them offers nothing.
    expect(setupStatus(snap({ ...base, planned: [] }), TODAY).step?.do).toBe("first_plan");
    // A yes or a no (answered), or not now (skipped): offered, never again.
    for (const over of [{ answered: [...blocking, "connectLater"] }, { skipped: ["connectLater"] }, { apps: { ...named, connected: ["zepto"] } }])
      expect(setupStatus(snap({ ...base, ...over }), TODAY).stage).toBe("done");
    // Not yet named: ask which apps first, with who buys the groceries.
    expect(setupStatus(snap({ ...base, apps: { named: [], connected: [], historyRead: false }, facts: {} }), TODAY).step).toEqual({ do: "grocery_apps", shoppers: ["Arjun"] });
  });

  it("childMeals is asked only once a child has meals or a box of their own", () => {
    expect(ids(setupStatus(snap(), TODAY))).not.toContain("childMeals");
    expect(ids(setupStatus(snap({ childOwn: ["Tara's lunch box"] }), TODAY))).toContain("childMeals");
  });

  it("lunchKnown says the speaker as you and names the others", () => {
    expect(lunchKnown(statusHousehold({ ...FACTS, "household.weekly": [{ person: "Meera", where: "office", weekdays: ["Mon-Fri"] }, { person: "Arjun", where: "office", weekdays: ["Mon-Fri"] }] })))
      .toBe("On weekdays you and Arjun are at the office; Tara has lunch at home.");
    expect(lunchKnown(statusHousehold({ ...FACTS, "household.weekly": [] }))).toBeNull();
  });
});

describe("a dish of their own, for someone whose needs differ (one common menu by default)", () => {
  const people = ["lunchWhere", "childSame", "differently"];
  it("asked only while someone is undecided, with their names, beside the other people questions", () => {
    expect(ids(setupStatus(snap(), TODAY))).not.toContain("ownDish");
    const rest = ["lunchWhere", "childSame", "cook", "otherDays", "roles", "familyBreakfast", "familyLunch", "familyDinner"];
    const s = setupStatus(snap({ undecided: ["Arjun", "Tara"], answered: rest }), TODAY);
    expect(s.gaps.map((g) => [g.id, g.topic])).toEqual([["differently", "people"], ["ownDish", "people"]]);
    expect(s.missing.find((m) => m.id === "ownDish")).toMatchObject({ critical: "blocks_first_task",
      ask: "Is a different dish made for Arjun and Tara, or do they eat the family's food adjusted?" });
  });

  it("done once nobody is undecided, or answered with set_answered", () => {
    expect(ids(setupStatus(snap({ undecided: [], answered: people }), TODAY))).not.toContain("ownDish");
    expect(ids(setupStatus(snap({ undecided: ["Arjun"], answered: [...people, "ownDish"] }), TODAY))).not.toContain("ownDish");
    expect(setupStatus(snap({ undecided: ["Arjun"], answered: people }), TODAY).coverage.find((c) => c.id === "ownDish")!.covered).toBeNull();
  });
});

describe("which questions a setup chat asked", () => {
  it("by the planner's wording, by its recall form, or by its topic, only with a reply after it", () => {
    expect(askedIn(["Q: Which meals does Lakshmi make, and when does she come?", "A: breakfast and lunch, 8 am"])).toEqual(["cook"]);
    expect(askedIn(["Q: You mentioned idli for breakfast. Anything else?", "A: poha"])).toEqual(["familyBreakfast"]);
    expect(askedIn(["Q: And what do you all usually have for dinner?", "A: roti sabzi"])).toEqual(["familyDinner"]);
    expect(askedIn(["Q: What did the family have for lunch over the past week? Tell me the dishes."])).toEqual([]);
    expect(askedIn(["Q: Does anyone have an allergy?", "A: no"])).toEqual(["differently"]);
    expect(askedIn(["Q: For Tara: the family's food, or something else at some meals? And a box for school?", "A: same food"])).toEqual(["childSame"]);
  });

  it("every question of the manifest is found by its own ask", () => {
    for (const q of QUESTIONS) {
      const ask = q.ask.replace(/\{\{\w+\}\}/g, "Tara");
      expect(askedIn([`Q: ${ask}`, "A: yes"]), q.id).toContain(q.id);
    }
  });
});

describe("the status route", () => {
  const noModel = async (_: ModelRequest): Promise<ModelResult> => ({ ok: false, code: "unavailable", message: "no model in this test" });

  it("answers the checklist with the household fresh from Flock, and no model call", async () => {
    let calls = 0;
    const k = await boot({ household: async () => FACTS, model: async (r) => { calls++; return noModel(r); }, now: () => new Date(`${TODAY}T10:00:00`) });
    expect((await k.op("status", { person: "Meera" })).done).toBe(false);
    const s = await checklist(k);
    expect(s.ready).toBe(false);
    expect(s.missing.find((m: { id: string }) => m.id === "cook").ask).toContain("Lakshmi");
    expect(calls).toBe(0);
  });

  it("refuses a person that is not a name", async () => {
    const k = await boot();
    const s = await k.op("status", { person: 7 });
    expect(s.code).toBe("APP_REFUSED");
  });
});

describe("the status route through the setup's first week", () => {
  it("after the first plan, a rating kept in the feedback log is the feedback round: next is the rest of the week", async () => {
    const k = await boot({ household: async () => FACTS, now: () => new Date(`${TODAY}T10:00:00`) });
    k.plan([0, 1, 2].map((i) => ({ date: addDays(TODAY, i), slot: "Lunch", dishes: [{ name: "Poha" }] })));
    await checklist(k);
    const house = k.rows("house")[0];
    k.kit.sqlite.query("UPDATE house SET setup_answered = ? WHERE id = ?").run(JSON.stringify(["lunchWhere", "cook", "otherDays", "roles", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "differently"]), house.id);
    expect((await checklist(k)).next).toContain("Ask one question about the plan");
    await k.op("rate_dishes", { ratings: [{ dish: "Poha", rating: "good" }] });
    expect((await checklist(k)).next).toContain(`make_plan { from: "${addDays(TODAY, 3)}", days: 4 }`);
  });
});

describe("set_answered and the typed tools before any setup read", () => {
  const at = () => new Date(`${TODAY}T10:00:00`);
  it("set_answered closes a question with nothing to save; skipped twice after the first plan closes it", async () => {
    const k = await boot({ household: async () => FACTS, now: at });
    let r = await k.op("set_answered", { ids: ["childSame"] });
    expect(r.answered).toEqual(["childSame"]);
    expect((await checklist(k)).missing.map((m: { id: string }) => m.id)).not.toContain("childSame");
    expect(r.status.focus).not.toContain("(id childSame)");
    r = await k.op("set_answered", { ids: ["differently"], skipped: true });
    expect(r.skipped).toEqual(["differently"]);
    expect((await checklist(k)).missing.find((m: { id: string }) => m.id === "differently").critical).toBe("later");
    k.plan([{ date: TODAY, slot: "Lunch", dishes: [{ name: "Dal" }] }]);
    r = await k.op("set_answered", { ids: ["differently"], skipped: true });
    expect(r.answered).toContain("differently");
    expect(r.skipped).toEqual([]);
    expect((await k.op("set_answered", { ids: ["nope"] })).code).toBe("APP_REFUSED");
  });

  it("an asked question with a reply but nothing saved stays open", async () => {
    const k = await boot({ household: async () => FACTS, now: at });
    await checklist(k);
    k.kit.sqlite.query("UPDATE house SET setup_state = ?").run(JSON.stringify({ asked: ["cook", "lunchWhere"] }));
    const s = await checklist(k);
    expect(s.missing.map((m: { id: string }) => m.id)).toEqual(expect.arrayContaining(["cook", "lunchWhere"]));
  });

  it("typed tools save before any read: a person (a label too), a rule for someone new, the cook, a breakfast dish; status counts them", async () => {
    const k = await boot({ household: async () => FACTS, now: at });
    expect((await k.op("set_person", { name: "Parents", usually_home: false })).person).toMatchObject({ name: "Parents", group: "adult", usually_home: 0 });
    expect((await k.op("set_rule", { hard: true, what: "no_eggs", who: "Arjun", quote: "Arjun doesn't eat eggs" })).ok).toBe(true);
    expect(k.rows("people").map((p) => p.name)).toEqual(expect.arrayContaining(["Parents", "Arjun"]));
    expect((await k.op("set_rule", { hard: true, what: "no_eggs", who: "Arjn", quote: "no eggs" })).error).toContain("did you mean Arjun");
    expect((await k.op("set_cook", { name: "Lakshmi", days: ["Mon"], arrival: "08:00" })).house.cook_name).toBe("Lakshmi");
    expect((await k.op("add_dish", { name: "Poha", slot: "Breakfast", quote: "poha" })).ok).toBe(true);
    const s = await checklist(k);
    for (const id of ["cook", "familyBreakfast", "differently"]) expect(s.missing.map((m: { id: string }) => m.id)).not.toContain(id);
  });

  it("the cook Flock's household names is heard: asked in its recall form", async () => {
    const k = await boot({ household: async () => FACTS, now: at });
    const cook = (await checklist(k)).missing.find((m: { id: string }) => m.id === "cook");
    expect(cook.heard).toBe("Lakshmi, Mon-Sat, 8am");
    expect(cook.ask).toBe("About the cook you said: Lakshmi, Mon-Sat, 8am. Anything to add?");
  });
});
