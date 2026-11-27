// The Butler's setup status (setupStatus.ts) from the planner's own questions (setupQuestions.ts): pure checks on a
// snapshot, and the route on a booted app with a fake model.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { holds, lunchKnown, setupStatus, statusHousehold, FIRST_PLAN_DAYS, NOW_MAX, type Snapshot } from "./setupStatus";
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
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({ household: statusHousehold(FACTS), asked: [], heard: {}, saved: [],
  apps: { named: [], connected: [], historyRead: false }, childOwn: [], planned: [], feedback: false, asks: [], ...over });
const ids = (s: ReturnType<typeof setupStatus>, critical?: string) => s.missing.filter((m) => !critical || m.critical === critical).map((m) => m.id);

describe("status from the planner's own questions", () => {
  it("asks at most NOW_MAX blocking questions now, in the manifest's order and wording; the rest after", () => {
    const s = setupStatus(snap(), TODAY);
    expect(s.ready).toBe(false);
    expect(s.stage).toBe("asking");
    expect(ids(s, "blocks_first_task")).toHaveLength(NOW_MAX);
    expect(ids(s, "blocks_first_task")).toEqual(["lunchWhere", "cook", "otherDays"]);
    expect(ids(s, "later")).toEqual(["childSame", "familyBreakfast", "familyLunch", "familyDinner", "differently"]);
    const cook = s.missing.find((m) => m.id === "cook")!;
    expect(cook.ask).toBe("Which meals does Lakshmi make, and when does she come?");
    expect(s.missing.find((m) => m.id === "lunchWhere")!.ask).toBe("On weekdays Arjun is at the office and Tara is at school; you have lunch at home. Who carries lunch from home, and who eats out?");
    expect(s.next).toContain("lunchWhere, cook, otherDays");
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

  it("follows the manifest's when: no cook, no cook questions (the household's cooking question instead); no children, no child questions", () => {
    const facts = { ...FACTS, "household.help": [], "household.people": FACTS["household.people"].slice(0, 2) };
    const s = setupStatus(snap({ household: statusHousehold(facts) }), TODAY);
    expect(ids(s)).not.toContain("cook");
    expect(ids(s)).not.toContain("childSame");
    expect(s.missing.find((m) => m.id === "otherDays")!.ask).toBe("Who cooks at home, and is any meal eaten out or ordered in, on which days?");
    expect(holds("!groceryApps and household.groceriesBy", snap({ household: { ...statusHousehold(facts), groceriesBy: true } }))).toBe(true);
    expect(holds("childDiffers", snap({ childOwn: ["Tara's lunch box"] }))).toBe(true);
  });

  it("answered questions leave the list; all blocking answered is ready, then the first task: 3 days from today", () => {
    const blocking = ["lunchWhere", "cook", "otherDays", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "differently"];
    const s = setupStatus(snap({ asked: blocking }), TODAY);
    expect(s.ready).toBe(true);
    expect(s.stage).toBe("first_task");
    expect(s.first_task).toBe(`Make a ${FIRST_PLAN_DAYS}-day meal plan from today`);
    expect(s.next).toContain(`make_plan { from: "${TODAY}", days: ${FIRST_PLAN_DAYS} }`);
  });

  it("after the first plan: feedback, the rest of the week, then the grocery apps; done once those are asked", () => {
    const blocking = ["lunchWhere", "cook", "otherDays", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "differently"];
    const three = [0, 1, 2].map((i) => addDays(TODAY, i));
    let s = setupStatus(snap({ asked: blocking, planned: three }), TODAY);
    expect(s.stage).toBe("feedback");
    expect(s.missing[0].id).toBe("apps");
    expect(s.next).toContain("Ask one question about the plan");
    s = setupStatus(snap({ asked: blocking, planned: three, feedback: true }), TODAY);
    expect(s.next).toContain(`make_plan { from: "2026-11-30", days: 4 }`);
    const week = Array.from({ length: 7 }, (_, i) => addDays(TODAY, i));
    s = setupStatus(snap({ asked: blocking, planned: week, feedback: true }), TODAY);
    expect(s.stage).toBe("feedback");
    expect(s.next).toContain("grocery apps");
    s = setupStatus(snap({ asked: [...blocking, "apps"], planned: week, feedback: true }), TODAY);
    expect(s.stage).toBe("done");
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
    const s = await k.op("status", { person: "Meera" });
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
    await k.op("status", {});
    const house = k.rows("house")[0];
    k.kit.sqlite.query("UPDATE house SET setup_state = ? WHERE id = ?").run(JSON.stringify({ asked: ["lunchWhere", "cook", "otherDays", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "differently"] }), house.id);
    expect((await k.op("status", {})).next).toContain("Ask one question about the plan");
    await k.op("rate_dishes", { ratings: [{ dish: "Poha", rating: "good" }] });
    expect((await k.op("status", {})).next).toContain(`make_plan { from: "${addDays(TODAY, 3)}", days: 4 }`);
  });
});
