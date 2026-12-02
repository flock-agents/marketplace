// The Butler's setup status (setupStatus.ts) from the planner's own questions (setupQuestions.ts): pure checks on a
// snapshot, and the route on a booted app with a fake model.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { byTopic, holds, lunchKnown, setupStatus, statusHousehold, FIRST_PLAN_DAYS, NOW_MAX, SPECIAL_KEY, WAITING, type OpenAsk, type Snapshot } from "./setupStatus";
import { QUESTIONS } from "./setupQuestions";
import { addDays } from "./dates";
import { closeAsked } from "./updateState";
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

// The setup's order (spec 2026-11-29 "The flow"; owner: nothing read back): four rounds of one topic each, then the confirms with
// "anything special?" asked once among them, then the first plan. The questions a round has answered are done; the next round's come only then.
const COOKING = ["cook", "otherDays", "roles"], WHERE = ["lunchWhere", "childSame"], DAYTIME = ["familyBreakfast", "familyLunch"], DINNER = ["familyDinner"];
const ROUNDS_DONE = [...COOKING, ...WHERE, ...DAYTIME, ...DINNER];
const READY = [...ROUNDS_DONE, "special"];
/** "Anything special?" as the confirms carry it (never handed out yet). */
const SPECIAL = { key: SPECIAL_KEY, text: "Anything special, like something someone doesn't eat, an allergy or a fasting day?", kind: "fallback" as const };
const NOW = "2026-11-27T10:00:00.000Z";
const ask = (key: string, kind: OpenAsk["kind"], over: Partial<OpenAsk> = {}): OpenAsk => ({ key, text: `${key}?`, kind, ...over });

describe("status from the planner's own questions", () => {
  it("round one is the cooking: the cook's meals and time, her days off, who takes care of the cooking; nothing else is asked yet", () => {
    const s = setupStatus(snap(), TODAY);
    expect(s.ready).toBe(false);
    expect(s.stage).toBe("asking");
    expect(s.step).toEqual({ do: "ask", ids: COOKING });
    expect(s.gaps.map((g) => [g.id, g.topic])).toEqual([["cook", "cooking"], ["otherDays", "cooking"], ["roles", "cooking"]]);
    expect(ids(s, "blocks_first_task")).toEqual(COOKING);
    expect(ids(s, "later")).toEqual(["lunchWhere", "childSame", "familyBreakfast", "familyLunch", "familyDinner"]);
    expect(s.missing.find((m) => m.id === "cook")!.ask).toBe("Which meals does Lakshmi make, and when does she come?");
    expect(s.missing.find((m) => m.id === "roles")!.ask).toBe("Who takes care of the cooking, deciding what's made each day?");
    expect(s.next).toContain("cook, otherDays, roles");
    // Allergies and the rest of "anyone eats differently" are "anything special", asked with the confirms, never a round's question.
    expect(s.gaps.map((g) => g.id)).not.toContain("differently");
    expect(ids(s, "blocks_first_task")).not.toContain("differently");
  });

  it("then who eats where (weekday lunch, the children's food and box), then every meal as one question, the general pattern first", () => {
    let s = setupStatus(snap({ answered: COOKING }), TODAY);
    expect(s.step).toEqual({ do: "ask", ids: WHERE });
    expect(s.missing.find((m) => m.id === "lunchWhere")!.ask).toBe("On weekdays Arjun is at the office and Tara is at school; you have lunch at home. Who carries lunch from home, and who eats out?");
    s = setupStatus(snap({ answered: [...COOKING, ...WHERE] }), TODAY);
    expect(s.step).toEqual({ do: "ask", ids: [...DAYTIME, ...DINNER], ask: "What do you generally eat for breakfast, lunch and dinner? Recall what you had in the last few days too." });
    // A child with a box of their own: what goes in it is part of the same question.
    s = setupStatus(snap({ answered: [...COOKING, ...WHERE], childOwn: ["Tara's lunch box"] }), TODAY);
    expect(s.step).toEqual({ do: "ask", ids: [...DAYTIME, ...DINNER, "childMeals"], ask: "What do you generally eat for breakfast, lunch and dinner, and what goes in each box? Recall what you had in the last few days too." });
    // A meal answered already: the others in one question.
    s = setupStatus(snap({ answered: [...COOKING, ...WHERE, "familyBreakfast"] }), TODAY);
    expect(s.step).toEqual({ do: "ask", ids: ["familyLunch", ...DINNER], ask: "What do you generally eat for lunch and dinner? Recall what you had in the last few days too." });
    s = setupStatus(snap({ answered: [...COOKING, ...WHERE, ...DAYTIME] }), TODAY);
    expect(s.step).toEqual({ do: "ask", ids: DINNER });
    expect(s.gaps[0].ask).toBe("What do you generally eat for dinner, and any day you have something special? Recall what you had in the last few days too.");
    expect(byTopic([{ id: "familyLunch" }, { id: "cook" }, { id: "familyDinner" }, { id: "pain" }, { id: "otherDays" }]).map((x) => x.id))
      .toEqual(["familyLunch", "familyDinner", "cook", "otherDays", "pain"]);
  });

  it("a round's question heard in passing is asked in its recall form, on its own", () => {
    const s = setupStatus(snap({ answered: [...COOKING, ...WHERE], heard: { familyBreakfast: "idli, dosa or poha" } }), TODAY);
    const b = s.missing.find((m) => m.id === "familyBreakfast")!;
    expect(b.heard).toBe("idli, dosa or poha");
    expect(b.ask).toBe("You mentioned idli, dosa or poha for breakfast. Anything else?");
    expect(s.step).toEqual({ do: "ask", ids: [...DAYTIME, ...DINNER] });
  });

  it("never asks the grocery apps before the first plan; a question with a default never blocks", () => {
    const s = setupStatus(snap(), TODAY);
    for (const id of ["apps", "mainApp", "connectLater", "orderFindings"]) expect(ids(s)).not.toContain(id);
    for (const id of ["pain", "cookTime", "subscriptions"]) expect(s.missing.find((m) => m.id === id)!.critical).toBe("improves");
    expect(s.missing.find((m) => m.id === "cookTime")!.default).toBe("I assumed the cook has time for the full meal.");
  });

  it("a question is done only when its facts are saved or it was answered; never by being asked", () => {
    const s = setupStatus(snap({ facts: { otherDays: "Arjun cooks on Sundays" }, answered: ["cook"] }), TODAY);
    expect(ids(s)).not.toContain("otherDays");
    expect(ids(s)).not.toContain("cook");
    expect(ids(s, "blocks_first_task")).toEqual(["roles"]);
  });

  it("a skipped question never blocks: later before the first plan, offered once more after it", () => {
    const rest = ROUNDS_DONE.filter((x) => x !== "childSame");
    let s = setupStatus(snap({ answered: [...rest, "special"], skipped: ["childSame"] }), TODAY);
    expect(s.ready).toBe(true);
    expect(s.missing.find((m) => m.id === "childSame")!.critical).toBe("later");
    s = setupStatus(snap({ answered: [...rest, "special"], skipped: ["childSame"], planned: [TODAY] }), TODAY);
    expect(s.missing[0]).toMatchObject({ id: "childSame", critical: "improves" });
  });

  it("follows the manifest's when: no cook, no cook questions (the household's cooking question instead); no children, no child questions", () => {
    const facts = { ...FACTS, "household.help": [], "household.people": FACTS["household.people"].slice(0, 2) };
    const s = setupStatus(snap({ household: statusHousehold(facts) }), TODAY);
    expect(ids(s)).not.toContain("cook");
    expect(ids(s)).not.toContain("childSame");
    // Who does the cooking first (30 Nov); left for now, the household's own cooking questions.
    expect(s.step).toEqual({ do: "ask", ids: ["whoCooks"] });
    const left = setupStatus(snap({ household: statusHousehold(facts), skipped: ["whoCooks"] }), TODAY);
    expect(left.step).toEqual({ do: "ask", ids: ["otherDays", "roles"] });
    expect(left.missing.find((m) => m.id === "otherDays")!.ask).toBe("Who cooks at home, and is any meal eaten out or ordered in, on which days?");
    // The one connect offer (connectLater): an app named, none connected, after the first plan's feedback; who shops is no fact.
    const named = { named: ["zepto"], connected: [], historyRead: false };
    expect(holds("groceryApps and !connected and feedback", snap({ apps: named, feedback: true }))).toBe(true);
    expect(holds("groceryApps and !connected and feedback", snap({ apps: named, feedback: false }))).toBe(false);
    expect(holds("groceryApps and !connected and feedback", snap({ apps: { ...named, connected: ["zepto"] }, feedback: true }))).toBe(false);
    expect(holds("groceryApps and !connected and feedback", snap({ roles: { decides: [], shops: ["Arjun"] }, feedback: true }))).toBe(false);
    expect(holds("childDiffers", snap({ childOwn: ["Tara's lunch box"] }))).toBe(true);
  });

  it("the rounds and anything special answered is ready: the first task, 3 days from tomorrow", () => {
    const s = setupStatus(snap({ answered: READY }), TODAY);
    expect(s.ready).toBe(true);
    expect(s.stage).toBe("first_task");
    expect(s.first_task).toBe(`Make a ${FIRST_PLAN_DAYS}-day meal plan from tomorrow`);
    expect(s.next).toContain(`plan (${FIRST_PLAN_DAYS} days from tomorrow, ${addDays(TODAY, 1)})`);
    expect(s.gaps).toEqual([]);
    expect(s.coverage.filter((c) => c.required === "first_plan").every((c) => c.covered === "answered")).toBe(true);
    // "Anything special?" asked what differently and ownDish asked: done with it.
    for (const id of ["differently", "ownDish"]) expect(ids(s)).not.toContain(id);
  });

  it("coverage: a topic is covered by its structured core, or by words; a must said only in words keeps it open; at most 3 gaps, ranked", () => {
    let s = setupStatus(snap({}), TODAY);
    expect(s.gaps.map((g) => g.id)).toEqual(s.missing.filter((m) => m.critical === "blocks_first_task").map((m) => m.id));
    expect(s.gaps.length).toBeLessThanOrEqual(NOW_MAX);
    expect(s.gaps[0].why).toContain("needed for the first plan");
    s = setupStatus(snap({ structured: ["familyDinner", "differently"], facts: { familyLunch: "rice, dal" } }), TODAY);
    const cov = Object.fromEntries(s.coverage.map((c) => [c.id, c.covered]));
    expect([cov.familyDinner, cov.familyLunch, cov.differently, cov.familyBreakfast]).toEqual(["structured", "words", "structured", null]);
    s = setupStatus(snap({ structured: ["differently"], mustsOpen: ["Meera: allergy to dust"] }), TODAY);
    expect(s.coverage.find((c) => c.id === "differently")!.covered).toBeNull();
  });

  it("after the first plan: feedback, the rest of the week, then the grocery apps; done once those are asked", () => {
    const three = [0, 1, 2].map((i) => addDays(TODAY, i));
    let s = setupStatus(snap({ answered: READY, planned: three }), TODAY);
    expect(s.stage).toBe("feedback");
    expect(s.missing[0].id).toBe("apps");
    expect(s.next).toContain("Ask one question about the plan");
    s = setupStatus(snap({ answered: READY, planned: three, feedback: true }), TODAY);
    expect(s.next).toContain(`make_plan { from: "2026-11-30", days: 4 }`);
    const week = Array.from({ length: 7 }, (_, i) => addDays(TODAY, i));
    s = setupStatus(snap({ answered: READY, planned: week, feedback: true }), TODAY);
    expect(s.stage).toBe("feedback");
    expect(s.step).toEqual({ do: "grocery_apps" });
    expect(s.next).toContain("grocery apps");
    s = setupStatus(snap({ answered: [...READY, "apps"], planned: week, feedback: true }), TODAY);
    expect(s.stage).toBe("done");
  });

  it("named grocery apps are only saved: connecting is offered once after the plan, then done whatever the answer; never who buys them", () => {
    const week = Array.from({ length: 7 }, (_, i) => addDays(TODAY, i));
    const named = { named: ["zepto", "swiggy-instamart"], connected: [], historyRead: false };
    const base = { answered: READY, planned: week, feedback: true, apps: named, facts: { apps: "Zepto, Swiggy Instamart" }, roles: { decides: [], shops: ["Arjun"] } };
    let s = setupStatus(snap(base), TODAY);
    expect(s.stage).toBe("feedback");
    expect(s.step).toEqual({ do: "connect_apps", apps: ["Zepto", "Swiggy Instamart"] });
    expect(s.next).toContain("Offer once to connect Zepto and Swiggy Instamart");
    // One offer: the step and the connectLater question are the same one.
    expect(s.missing.filter((m) => m.id === "connectLater").map((m) => m.ask)).toEqual(["Shall I sign in to your grocery app here and read your past orders, so the plan and the shopping list fit what your home buys? Nothing is ordered without your yes."]);
    // Before the first plan's feedback, or with no app named, there is no offer at all.
    expect(ids(setupStatus(snap({ ...base, feedback: false }), TODAY))).not.toContain("connectLater");
    expect(ids(setupStatus(snap({ ...base, apps: { named: [], connected: [], historyRead: false }, facts: {} }), TODAY))).not.toContain("connectLater");
    // Before the first plan, naming them offers nothing.
    expect(setupStatus(snap({ ...base, planned: [] }), TODAY).step?.do).toBe("first_plan");
    // A yes or a no (answered), or not now (skipped): offered, never again.
    for (const over of [{ answered: [...READY, "connectLater"] }, { skipped: ["connectLater"] }, { apps: { ...named, connected: ["zepto"] } }])
      expect(setupStatus(snap({ ...base, ...over }), TODAY).stage).toBe("done");
    // Not yet named: ask which apps first, whoever buys the groceries.
    expect(setupStatus(snap({ ...base, apps: { named: [], connected: [], historyRead: false }, facts: {} }), TODAY).step).toEqual({ do: "grocery_apps" });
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

describe("the confirms, after the four rounds (step 5)", () => {
  it("never mixed into a round: they wait until the four rounds are answered", () => {
    const s = setupStatus(snap({ answered: COOKING, asks: [ask("who:Ekam", "who")], now: NOW }), TODAY);
    expect(s.step).toEqual({ do: "ask", ids: WHERE });
  });

  it("then one message of at most two, an allergy, a health need or a fast first, and \"anything special?\" last", () => {
    const asks = [ask("box:Tara", "box"), ask("word:kootu", "word"), ask("allergy:Ishaan", "allergy"), ask("fast:dad", "fast")];
    const s = setupStatus(snap({ answered: ROUNDS_DONE, asks, now: NOW }), TODAY);
    expect(s.stage).toBe("asking");
    expect(s.ready).toBe(false);
    expect(s.step).toEqual({ do: "confirm", asks: [asks[2], asks[3], SPECIAL] });
    expect(s.gaps).toEqual([]);
  });

  it("each asked once: one asked a while ago or closed is never handed out again; one just handed out is, until the reply", () => {
    const old = "2026-11-27T09:00:00.000Z", just = "2026-11-27T09:58:00.000Z";
    const asks = [ask("health:dad", "health", { asked_at: old }), ask("word:kootu", "word", { asked_at: just }), ask("plate:x", "plate")];
    const s = setupStatus(snap({ answered: READY, asks, now: NOW }), TODAY);
    expect(s.step).toEqual({ do: "confirm", asks: [asks[1], asks[2]] });
  });

  it("one message of confirms before the first plan (X3): after it is answered only a must waits for its answer", () => {
    const old = "2026-11-27T09:00:00.000Z", just = "2026-11-27T09:58:00.000Z";
    const asks = [ask("box:Tara", "box", { asked_at: old, closed_at: just }), ask("plate:x", "plate"), ask("fast:dad", "fast")];
    expect(setupStatus(snap({ answered: READY, asks, now: NOW }), TODAY).step).toEqual({ do: "confirm", asks: [asks[2]] });
    expect(setupStatus(snap({ answered: READY, asks: asks.slice(0, 2), now: NOW }), TODAY).step?.do).toBe("first_plan");
  });

  it("the complete-plate question (once a plan exists) stays the meals' gap, as before, never a round's", () => {
    const plate = { id: "plate:dinner|Roll", ask: "Is a roll the whole dinner, or do you have something with it?", why: "", topic: "meals" as const };
    expect(setupStatus(snap({ plate, now: NOW }), TODAY).gaps.map((g) => g.id)).toEqual([...COOKING]);
    expect(setupStatus(snap({ answered: READY, planned: [TODAY], plate, now: NOW }), TODAY).gaps).toEqual([plate]);
  });

  it("none: \"anything special?\" alone, never a read-back of what is saved", () => {
    const s = setupStatus(snap({ answered: ROUNDS_DONE, now: NOW }), TODAY);
    expect(s.step).toEqual({ do: "confirm", asks: [SPECIAL] });
  });
});

describe("\"anything special?\", asked once with the confirms (owner: nothing read back)", () => {
  it("handed out and waiting for the reply: nothing more to ask; any reply closes it and the first plan is next", () => {
    const asked = { ...SPECIAL, asked_at: "2026-11-27T09:00:00.000Z" };
    let s = setupStatus(snap({ answered: ROUNDS_DONE, asks: [asked], now: NOW }), TODAY);
    expect(s.ready).toBe(false);
    expect(s.step).toEqual({ do: "wait" });
    expect(s.next).toBe(WAITING);
    s = setupStatus(snap({ answered: ROUNDS_DONE, asks: [{ ...asked, closed_at: "2026-11-27T09:30:00.000Z" }], now: NOW }), TODAY);
    expect(s.step?.do).toBe("first_plan");
  });

  it("a confirm its reply raises (an allergy) is asked next, never \"anything special?\" again", () => {
    const closed = { ...SPECIAL, asked_at: "2026-11-27T09:00:00.000Z", closed_at: "2026-11-27T09:30:00.000Z" };
    const s = setupStatus(snap({ answered: ROUNDS_DONE, asks: [closed, ask("allergy:Ishaan", "allergy")], now: NOW }), TODAY);
    expect(s.step).toEqual({ do: "confirm", asks: [ask("allergy:Ishaan", "allergy")] });
  });

  it("answered or left for now with set_answered: the first plan; once a plan is out it is never asked", () => {
    expect(setupStatus(snap({ answered: READY }), TODAY).step?.do).toBe("first_plan");
    expect(setupStatus(snap({ answered: ROUNDS_DONE, skipped: ["special"] }), TODAY).step?.do).toBe("first_plan");
    expect(setupStatus(snap({ answered: ROUNDS_DONE, planned: [TODAY], now: NOW }), TODAY).step?.do).not.toBe("confirm");
  });
});

describe("setup is done only with nothing left open (A6)", () => {
  const week = Array.from({ length: 7 }, (_, i) => addDays(TODAY, i));
  const all = { planned: week, feedback: true, apps: { named: [], connected: ["zepto"], historyRead: true }, facts: { apps: "Zepto" }, now: NOW };
  it("not while an ask handed out has no reply yet", () => {
    expect(setupStatus(snap({ ...all, answered: READY }), TODAY).stage).toBe("done");
    const s = setupStatus(snap({ ...all, answered: READY, asks: [ask("fast:dad", "fast", { asked_at: "2026-11-26T10:00:00.000Z" })] }), TODAY);
    expect(s.stage).toBe("feedback");
    expect(s.step).toEqual({ do: "wait" });
    expect(s.next).toBe(WAITING);
  });

  it("a confirm raised during the first week is asked by the status (the update hands none out during setup)", () => {
    const s = setupStatus(snap({ ...all, answered: READY, asks: [ask("visit:Amma", "visit")] }), TODAY);
    expect(s.step).toEqual({ do: "confirm", asks: [ask("visit:Amma", "visit")] });
  });

  it("once done, it stays done: a later ask is the update's to ask", () => {
    const s = setupStatus(snap({ answered: [], planned: [TODAY], doneAt: "2026-11-20T10:00:00.000Z", asks: [ask("fast:dad", "fast")], now: NOW }), TODAY);
    expect(s.stage).toBe("done");
    expect(s.step).toEqual({ do: "done" });
  });

  it("never done before a plan was made: the first plan is next", () => {
    const s = setupStatus(snap({ answered: READY, planned: [], doneAt: "2026-11-20T10:00:00.000Z", now: NOW }), TODAY);
    expect(s.stage).toBe("first_task");
    expect(s.step?.do).toBe("first_plan");
    expect(s.next).toContain("plan");
  });

  it("every status has a next; before a plan it is never done", () => {
    const shapes = [snap({ answered: [], now: NOW }), snap({ answered: ROUNDS_DONE, now: NOW }), snap({ answered: READY, now: NOW }),
      snap({ answered: ROUNDS_DONE, asks: [{ ...SPECIAL, asked_at: "2026-11-27T09:00:00.000Z" }], now: NOW }),
      snap({ answered: READY, doneAt: "2026-11-20T10:00:00.000Z", now: NOW })];
    for (const shape of shapes) {
      const s = setupStatus({ ...shape, planned: [] }, TODAY);
      expect(s.next).toBeTruthy();
      expect(s.stage).not.toBe("done");
      expect(s.step?.do).not.toBe("done");
      if (s.ready) expect(s.step?.do).toBe("first_plan");
    }
  });
});

describe("a dish of their own, for someone whose needs differ (one common menu by default)", () => {
  it("asked by \"anything special?\", never as a round's question", () => {
    const s = setupStatus(snap({ undecided: ["Arjun", "Tara"], answered: ROUNDS_DONE, now: NOW }), TODAY);
    expect(s.step).toEqual({ do: "confirm", asks: [SPECIAL] });
    expect(s.missing.find((m) => m.id === "ownDish")).toMatchObject({ critical: "improves",
      ask: "Is a different dish made for Arjun and Tara, or do they eat the family's food adjusted?" });
  });

  it("done once nobody is undecided, or answered with set_answered, or \"anything special?\" answered", () => {
    expect(ids(setupStatus(snap({ undecided: [], answered: ROUNDS_DONE }), TODAY))).not.toContain("ownDish");
    expect(ids(setupStatus(snap({ undecided: ["Arjun"], answered: [...ROUNDS_DONE, "ownDish"] }), TODAY))).not.toContain("ownDish");
    expect(ids(setupStatus(snap({ undecided: ["Arjun"], answered: READY }), TODAY))).not.toContain("ownDish");
    expect(setupStatus(snap({ undecided: ["Arjun"], answered: ROUNDS_DONE }), TODAY).coverage.find((c) => c.id === "ownDish")!.covered).toBeNull();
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

describe("the cook the waitlist ticked (A2)", () => {
  const at = () => new Date(`${TODAY}T10:00:00`);
  const WAITLIST = { ...FACTS, "household.help": [{ role: "cook" }] };
  const cookAsked = async (k: Awaited<ReturnType<typeof boot>>) => (await checklist(k)).missing.some((m: { id: string }) => m.id === "cook");

  it("a cook with no meals or time said is still asked which meals she makes and when she comes", async () => {
    const k = await boot({ household: async () => WAITLIST, now: at });
    expect(await cookAsked(k)).toBe(true);
    expect((await checklist(k)).missing.find((m: { id: string }) => m.id === "cook").ask).toBe("Which meals does your cook make, and when does she come?");
    // "Your cook cooks every day" from the household facts is no answer, nor a family member who cooks when she is off.
    await k.op("set_cook", { name: "Ankita", days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] });
    expect(await cookAsked(k)).toBe(true);
  });

  it("her time said in the chat answers it", async () => {
    const k = await boot({ household: async () => WAITLIST, now: at });
    await k.op("set_cook", { name: "Lakshmi", days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], arrival: [{ at: "08:00", meals: ["Breakfast", "Lunch"] }] });
    expect(await cookAsked(k)).toBe(false);
  });
});

describe("the status route hands out the confirms", () => {
  const at = () => new Date(`${TODAY}T10:00:00`);
  const seed = (k: Awaited<ReturnType<typeof boot>>, answered: string[], asks: OpenAsk[] = []) => {
    k.kit.sqlite.query("UPDATE house SET setup_answered = ?, setup_state = ?").run(JSON.stringify(answered), JSON.stringify({ asks }));
  };
  const asksSaved = (k: Awaited<ReturnType<typeof boot>>): OpenAsk[] => JSON.parse(k.rows("house")[0].setup_state ?? "{}").asks ?? [];

  it("the confirm step: ask these, at most two, in one message; handing them out marks them asked", async () => {
    const k = await boot({ household: async () => FACTS, now: at });
    await checklist(k);
    seed(k, ROUNDS_DONE, [ask("box:Tara", "box", { text: "Does Tara carry a box to school, and what goes in it?" }), ask("allergy:Ishaan", "allergy", { text: "Do you cook everything without peanuts, or only Ishaan's food?" }), ask("word:kootu", "word")]);
    const f = await k.op("status", {});
    expect(f.done).toBe(false);
    expect(f.focus).toContain("1. Do you cook everything without peanuts, or only Ishaan's food?\n2. Does Tara carry a box to school, and what goes in it?\n3. Anything special, like something someone doesn't eat, an allergy or a fasting day?");
    expect(f.focus).not.toContain("word:kootu?");
    const saved = asksSaved(k);
    expect(saved.filter((a) => a.asked_at).map((a) => a.key)).toEqual(["box:Tara", "allergy:Ishaan", SPECIAL_KEY]);
    // Read again in the same turn: the same two, not the next.
    expect((await k.op("status", {})).focus).toContain("Do you cook everything without peanuts");
    // The family replies (planner_update closes every ask asked before it): within the ten minutes they are not shown again;
    // the one never handed out comes next.
    closeAsked(k.kit.db, new Date().toISOString());
    const next = await k.op("status", {});
    expect(next.focus).not.toContain("Do you cook everything without peanuts");
    expect(next.focus).not.toContain("Does Tara carry a box");
    expect(next.focus).toContain("word:kootu?");
  });

  it("no outline: the saved meals are never read back; \"anything special?\" is asked, and after any reply the first plan", async () => {
    const k = await boot({ household: async () => FACTS, now: at });
    await k.op("add_dish", { name: "Poha", slot: "Breakfast", quote: "poha" });
    await checklist(k);
    seed(k, ROUNDS_DONE);
    const f = await k.op("status", {});
    expect(f.focus).toContain("Ask this in one message: Anything special, like something someone doesn't eat, an allergy or a fasting day?");
    expect(f.focus).not.toContain("Breakfast: poha");
    expect(f.focus).not.toMatch(/outline|is this right/i);
    closeAsked(k.kit.db, new Date().toISOString());
    const r = await k.op("status", {});
    expect(r.act_now).toBe(true);
    expect(r.focus).toContain("call planner_plan {} (or POST /api/apps/planner/ops/plan with {} as the body) now");
  });
});

// 30 Nov (owner): the sign-up page no longer asks "What does your home eat?" nor "Any help at home?". No veg/non-veg question
// (the past week's dishes and "does anyone eat differently" cover it); the first question is who does the cooking. A cook said
// there is saved as the planner's cook, so her questions come next; "me" or someone in the family is never asked again.
describe("who does the cooking, asked first when the household facts name no cook", () => {
  const at = () => new Date(`${TODAY}T10:00:00`);
  const WHO_COOKS = "Who does the cooking at home: you, someone in the family, or a cook?";
  const NO_HELP = { "household.people": FACTS["household.people"], "household.weekly": FACTS["household.weekly"] };
  const noCook = (over: Partial<Snapshot> = {}) => snap({ household: statusHousehold(NO_HELP), ...over });

  it("is the setup's first question, on its own, before the hardest part of meals and before anything about food", () => {
    const s = setupStatus(noCook(), TODAY);
    expect(s.step).toEqual({ do: "ask", ids: ["whoCooks"] });
    expect(s.gaps.map((g) => [g.id, g.ask])).toEqual([["whoCooks", WHO_COOKS]]);
    expect(s.missing[0]).toMatchObject({ id: "whoCooks", critical: "blocks_first_task", ask: WHO_COOKS });
    expect(s.missing.find((m) => m.id === "pain")!.critical).toBe("improves");
    // No veg/non-veg question anywhere in the setup.
    for (const q of QUESTIONS) expect(`${q.ask} ${q.reask ?? ""}`, q.id).not.toMatch(/\bveg|non-veg|vegetarian/i);
    // The manifest asks it first too.
    expect(QUESTIONS[0].id).toBe("whoCooks");
  });

  it("is never asked when the household facts already list a cook (an older sign-up): her questions come first", () => {
    const s = setupStatus(snap(), TODAY);
    expect(ids(s)).not.toContain("whoCooks");
    expect(s.coverage.map((c) => c.id)).not.toContain("whoCooks");
    expect(s.step).toEqual({ do: "ask", ids: COOKING });
  });

  it("\"I do\" or someone in the family: who cooks and who takes care of the cooking are not asked again; the next round is", () => {
    for (const over of [{ answered: ["whoCooks"] }, { facts: { whoCooks: "My wife Ankita does the cooking" } }]) {
      const s = setupStatus(noCook(over), TODAY);
      expect(s.step, JSON.stringify(over)).toEqual({ do: "ask", ids: WHERE });
      for (const id of ["whoCooks", "otherDays", "roles", "cook", "cookTime"]) expect(ids(s), id).not.toContain(id);
    }
  });

  it("left for now: the household's own cooking questions are asked instead, as before", () => {
    const s = setupStatus(noCook({ skipped: ["whoCooks"] }), TODAY);
    expect(s.step).toEqual({ do: "ask", ids: ["otherDays", "roles"] });
    expect(s.missing.find((m) => m.id === "otherDays")!.ask).toBe("Who cooks at home, and is any meal eaten out or ordered in, on which days?");
  });

  it("a cook said in the reply (with her name) is saved as the cook, so her meals and times, and her days off, are asked next", async () => {
    const reads: any[] = [];
    const model = async (req: ModelRequest): Promise<ModelResult> => {
      if (req.purpose !== "update: read the new lines") return { ok: true, json: {}, model: "fake" };
      const user = JSON.parse(req.user);
      reads.push(user);
      return { ok: true, model: "fake", json: { cooks: [{ op: "add", name: "Sunanda", quote: "we have a cook, Sunanda" }], answered: [{ id: "whoCooks", quote: "we have a cook, Sunanda" }] } };
    };
    const k = await boot({ household: async () => NO_HELP, model, now: at });
    expect((await checklist(k)).gaps.map((g: { id: string }) => g.id)).toEqual(["whoCooks"]);
    await k.op("update", { chat: [{ id: "q1", who: "Butler", text: WHO_COOKS }, { id: "m1", who: "Meera", text: "we have a cook, Sunanda" }] });
    // The read was told the question is open.
    expect(reads[0].open.map((o: { id: string }) => o.id)).toContain("whoCooks");
    const s = await checklist(k);
    expect(s.missing.map((m: { id: string }) => m.id)).not.toContain("whoCooks");
    expect(s.gaps.map((g: { id: string }) => g.id)).toEqual(["cook", "otherDays", "roles"]);
    expect(s.missing.find((m: { id: string }) => m.id === "cook").ask).toBe("Which meals does Sunanda make, and when does she come?");
    expect(s.missing.find((m: { id: string }) => m.id === "otherDays").ask).toBe("On her days off, who cooks, and is any meal eaten out or ordered in?");
    expect(s.missing.find((m: { id: string }) => m.id === "cookTime").ask).toBe("Is Sunanda short of time, so only a few dishes?");
  });

  it("\"I cook\" said in the reply: answered, and the next round is asked, never who cooks again", async () => {
    const model = async (req: ModelRequest): Promise<ModelResult> => (req.purpose !== "update: read the new lines" ? { ok: true, json: {}, model: "fake" }
      : { ok: true, model: "fake", json: { roles: { decides: ["Meera"], quote: "I do it myself" }, answered: [{ id: "whoCooks", quote: "I do it myself" }] } });
    const k = await boot({ household: async () => NO_HELP, model, now: at });
    await k.op("update", { chat: [{ id: "q1", who: "Butler", text: WHO_COOKS }, { id: "m1", who: "Meera", text: "I do it myself" }] });
    const s = await checklist(k);
    for (const id of ["whoCooks", "otherDays", "roles", "cook"]) expect(s.missing.map((m: { id: string }) => m.id), id).not.toContain(id);
    expect(s.gaps.map((g: { id: string }) => g.id)).toEqual(WHERE);
  });
});
