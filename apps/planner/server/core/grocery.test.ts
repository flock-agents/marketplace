// Grocery accounts (Task 10, owner 8 Dec): every planning adult connects their own. Family-c: Esha's snack question counted as
// feedback on the first plan, and the grocery question, left to the Butler, never went. Family-a: Jaya connected Zepto, the
// connection was the house's, and Navi was never asked for his own.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { CONNECT_OFFER } from "../setupQuestions";
import { connectorOf, GROCERY_DUE, setupFocus } from "../setupFocus";
import { routineEnv } from "../routines/ctx";
import { reminder } from "../routines/reminders";
import { getHouse, houseView } from "../family";
import { house } from "../db/schema";
import { PLAN_FITS } from "./cycle";
import { fakeModel, told } from "./fakeModel.fixture";
import { adultsToConnect, appName, askedApp, connectNamedQuestion, connectionsOf, namesShopApp, ownQuestion, personOf, planningAdults } from "./grocery";
import { emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { HOW_IT_WORKS_NEXT, HOW_IT_WORKS_NO_SHOP, setupStatus, type StatusInput } from "./setup";
import type { PlannedMeal, TreeNode } from "./types";

const NOW = new Date("2026-12-08T10:00:00");
const person = (id: string, name: string): TreeNode =>
  ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] });
const meal = (date: string, m: string, dishes: string[]): PlannedMeal => ({ date, meal: m, status: "cook", dishes, plates: [{ who: "household", dishes }] });
const PLAN = ["2026-12-09", "2026-12-10", "2026-12-11"].flatMap((d) => [meal(d, "Lunch", ["Chapati", "Bhindi sabzi"]), meal(d, "Dinner", ["Khichdi", "Kadhi"])]);
/** The house's row as it was before connections were kept per person: Zepto connected, no one named for it. */
const legacyZepto = (k: Awaited<ReturnType<typeof boot>>) => { getHouse(k.kit.db); k.kit.db.update(house).set({ connected_apps: JSON.stringify(["zepto"]) }).run(); };
/** A family line as Flock relays it: its id starts with when it was said (ms), `secs` after NOW. */
const said = (text: string, who: string, secs: number, relation?: string) => ({ id: `${NOW.getTime() + secs * 1000}-${who}`, text, who, ...(relation ? { relation } : {}) });
/** The own-account question by its id, as the focus of the one who writes gives it (the words are the agent's). */
const OWN = (person = "husband") => `own_account:${person}`;
const ASKS = (person = "husband") => `call question_asked { id: "${OWN(person)}" } in that same turn`;
/** What the read answers when the new lines reply to that question. */
const answersOwn = (person = "husband") => ({ ...quiet, answered: [OWN(person)] });
const quiet = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null };

/** A setup's first plan whose week is behind them (owner, 10 Dec: the rest of the setup week comes after the first plan's
 *  feedback): these tests are about the grocery step, with no rest of the week left to plan. Sent now. */
const FIRST_PLAN = { from: "2026-12-01", to: "2026-12-03", sent: "2026-12-08", sentAt: NOW.toISOString() };
/** A cut-down family-c: Esha (owner) and Sameer (husband), the first plan sent, no feedback on it yet. */
function familyC(): Stored {
  const h = emptyHousehold();
  return { household: { ...h, tree: [...h.tree, person("self", "Esha"), person("husband", "Sameer")],
    routine: { ...h.routine, meals: [{ name: "Lunch" }, { name: "Dinner" }] } as never },
  setup: { ...emptySetup(), firstPlan: FIRST_PLAN } };
}
/** A cut-down family-a after the grocery step: Jaya (owner), Navi (husband), Chirag (4), the first plan's feedback given. */
function familyA(setup: Partial<Stored["setup"]> = {}): Stored {
  const h = emptyHousehold();
  return { household: { ...h, tree: [...h.tree, person("self", "Jaya"), person("husband", "Navi"), { ...person("son", "Chirag"), about: ["4 years old"] }] },
    setup: { ...emptySetup(), firstPlan: FIRST_PLAN, feedbackAt: "2026-12-08T09:00:00Z", ...setup } };
}
const input = (stored: Stored, apps: StatusInput["apps"], person?: string): StatusInput =>
  ({ person, stored, facts: { people: [], cookName: null, hasCook: false }, apps, now: NOW });

describe("feedback is only what is about the plan (family-c)", () => {
  it("Esha's snack question is not plan feedback", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    k.planner.week.households.save(familyC(), "test");
    k.planner.week.plans.save(PLAN, "app");
    const r = await k.op("tell", { lines: [{ text: "Tell me some healthy snack i can take while going for movie", who: "Esha" }] });
    const setup = k.planner.week.households.load().setup;
    expect(setup.feedbackAt ?? null).toBeNull();
    expect(setup.grocery?.askedAt ?? null).toBeNull();
    expect(String(r.focus)).not.toContain(GROCERY_DUE);
  });

  it("real feedback asks no grocery question: it was the setup's first (groceryFirst.test.ts)", async () => {
    const comment = { ...quiet, ratings: [{ dish: "Kadhi", date: "2026-12-09", rating: "didnt_work", note: "too sour", again: null }] };
    const k = await boot({ model: fakeModel({ read: [comment] }), now: () => NOW });
    k.planner.week.households.save(familyC(), "test");
    k.planner.week.plans.save(PLAN, "app");
    const r = await k.op("tell", { lines: [{ text: "the kadhi was too sour", who: "Esha" }] });
    expect(k.planner.week.households.load().setup.feedbackAt).toBeTruthy();
    expect(String(r.focus)).not.toContain(GROCERY_DUE);
  });

  // 5.6.1-beta.6 (owner, 17 Dec): no grocery step before the first plan; the meals question comes first.
  it("before the first plan no tell carries the grocery question", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet, quiet] }), now: () => NOW });
    k.planner.week.households.save({ ...familyC(), setup: emptySetup() }, "test");
    const r = await k.op("tell", { lines: [{ text: "hi", who: "Esha" }] });
    expect(String(r.focus)).not.toContain(GROCERY_DUE);
    expect(r.focus).not.toMatch(/which apps/i);
    const again = await k.op("tell", { lines: [{ text: "ok", who: "Sameer", relation: "husband" }] });
    expect(String(again.focus)).not.toContain(GROCERY_DUE);
  });
});

describe("the grocery question never replaces the reply (Task 9 fix round 1, family-a: \"khichdi sometimes on Sundays\")", () => {
  /** Family-a after the first plan's feedback, the grocery question not sent yet, Lunch and Dinner its meals. */
  const home = (): Stored => { const st = familyA(); return { ...st, household: { ...st.household, routine: { ...st.household.routine, meals: [{ name: "Lunch" }, { name: "Dinner" }] } as never } }; };
  const KHICHDI = { ...quiet, options: [{ dish: "Khichdi", meal: "Dinner", weekdays: ["Sun"], every_days: null, quote: "khichdi sometimes on Sundays" }] };

  it("a line that is no plan feedback gets its own reply, and no grocery question", async () => {
    const k = await boot({ model: fakeModel({ read: [KHICHDI] }), now: () => NOW });
    k.planner.week.households.save(home(), "test");
    const r = await k.op("tell", { lines: [{ text: "khichdi sometimes on Sundays", who: "Jaya", relation: "self" }] });
    expect(told(r)).toBe("Added to your Sunday dinner options.");
    expect(k.planner.week.households.load().setup.grocery?.askedAt ?? null).toBeNull();
  });

  it("the same with a plan out: still no plan feedback, still no grocery question", async () => {
    const k = await boot({ model: fakeModel({ read: [KHICHDI] }), now: () => NOW });
    k.planner.week.households.save(home(), "test");
    k.planner.week.plans.save(PLAN, "app");
    const r = await k.op("tell", { lines: [{ text: "khichdi sometimes on Sundays", who: "Jaya", relation: "self" }] });
    expect(told(r)).toBe("Added to your Sunday dinner options.");
    expect(String(r.focus)).not.toContain(GROCERY_DUE);
  });

  it("before the first plan, a line that saved something: the reply alone (no grocery question before the plan since 5.6.1-beta.6)", async () => {
    const comment = { ...quiet, ratings: [{ dish: "Kadhi", date: "2026-12-09", rating: "didnt_work", note: "too sour", again: null }],
      needs: { upsert: [{ node: "household", text: "Less sour kadhi", meals: ["Dinner"], hard: false, said: { quote: "the kadhi was too sour, make it less sour", by: "Jaya" } }] } };
    const k = await boot({ model: fakeModel({ read: [comment], score: [{ meals: [], sessions: [], variety: { score: 8, ok: true, why: "ok", meals: [] }, needs: [] }] }), now: () => NOW });
    k.planner.week.households.save({ ...home(), setup: emptySetup() }, "test");
    k.planner.week.plans.save(PLAN, "app");
    const r = await k.op("tell", { lines: [{ text: "the kadhi was too sour, make it less sour", who: "Jaya", relation: "self" }] });
    // Saved, and owed (5.4.0-exp.2): update_plan then checks the plan ahead against the saved need, and it already fits it
    // (the generic path, owner 10 Dec). No line of the planner's own (owner 18 Dec): update_plan's facts say
    // that the plan fits, for the Butler to say in its own words.
    expect(r.message).toBeUndefined();
    expect(r.plan_update).not.toBeNull();
    const done = await k.op("update_plan");
    expect(done.message).toBeUndefined();
    expect(done.facts).toEqual({ notes: [PLAN_FITS] });
  });
});

describe("every planning adult connects their own (family-a)", () => {
  it("the planning adults are the owner and the spouse: never a child, a parent or an unnamed spouse word", () => {
    const st = familyA();
    st.household.tree.push(person("father-in-law", "Papa"), person("wife", "Wife"));
    expect(planningAdults(st).map((a) => a.id)).toEqual(["self", "husband"]);
    // A spouse known only from the chat (Flock's relation), with no node of that relation.
    const chat = { ...familyA({ chat: [{ who: "Navi", relation: "husband", text: "hi" }] }) };
    chat.household.tree = chat.household.tree.filter((n) => n.id !== "husband");
    expect(planningAdults(chat)).toEqual([{ id: "self", name: "Jaya" }, { id: "husband", name: "Navi" }]);
  });

  it("an old house-level connection is the owner's, unless who connected it is kept", () => {
    expect(connectionsOf(["zepto"], null)).toEqual([{ app: "zepto", person: "self" }]);
    expect(connectionsOf(["zepto"], JSON.stringify([{ app: "zepto", person: "husband" }]))).toEqual([{ app: "zepto", person: "husband" }]);
    // An app the house no longer lists is gone.
    expect(connectionsOf([], JSON.stringify([{ app: "zepto", person: "husband" }]))).toEqual([]);
  });

  it("Jaya connected, Navi's own is given to find out in his own chat, asked once the agent says so; his no settles it", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet, answersOwn(), quiet] }), now: () => NOW });
    const households = k.planner.week.households;
    households.save(familyA({ answered: ["connectLater"] }), "test");
    // The Butler set Zepto and Jaya signed in, as before connections were kept per person: the house's row alone.
    legacyZepto(k);
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    expect(houseView(getHouse(k.kit.db)).connections).toEqual([{ app: "zepto", person: "self" }]);
    // His first line: the focus has what to find out and why. Given is not asked.
    const r = await k.op("tell", { lines: [said("Hi, I am Navi", "Navi", 10, "husband")] }, "navi-agent");
    expect(r.focus).toContain(ASKS());
    expect(r.focus).toContain("from Navi, by name: whether they want to connect their own Zepto account too. Why: Jaya's Zepto is connected; Navi's own orders count for the home as well.");
    expect(r.focus).not.toContain("one-to-one");
    expect(r.focus).not.toContain("never in a group");
    expect(r.message).toBeUndefined();
    // Setup is done from the first plan on (owner, 18 Dec): his own-account question is a follow-up in a finished home.
    expect(r.done).toBe(true);
    expect(households.load().setup.grocery?.offered?.husband).toBeUndefined();
    expect((await k.op("question_asked", { id: OWN() }, "navi-agent")).ok).toBe(true);
    expect(households.load().setup.grocery?.offered?.husband).toBeTruthy();
    // Asked: never asked again (a status read shows it).
    const st = await k.op("status", { person: "Navi" });
    expect(st.focus).toContain("Never ask it again yourself");
    expect(st.focus).not.toContain(ASKS());
    // His "no": a reply, still open in this turn (a yes would connect now); never asked again.
    const no = await k.op("tell", { lines: [said("no, use hers", "Navi", 30, "husband")] }, "navi-agent");
    expect(no.message).toBeUndefined();
    expect(no.focus).not.toContain(ASKS());
    expect(no.focus).toMatch(/never ask it again/i);
    expect(no.focus).toContain("On a no (or \"use hers\", or not now), say nothing more about it");
    // His next line settles it as said for himself.
    const later = await k.op("tell", { lines: [said("what is for dinner", "Navi", 40, "husband")] }, "navi-agent");
    expect(households.load().setup.grocery?.declined).toEqual(["husband"]);
    expect(later.focus).not.toContain(ASKS());
    expect(later.done).toBe(true);
    // Jaya is never asked.
    const jaya = await k.op("tell", { lines: [said("thanks", "Jaya", 50)] }, "jaya-agent");
    expect(jaya.focus).not.toContain("own_account");
  });

  it("not marked as asked, it comes on two days at most; an unrelated \"ok\" the read does not list settles nothing", async () => {
    let at = NOW;
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => at });
    const households = k.planner.week.households;
    households.save(familyA({ answered: ["connectLater"] }), "test");
    legacyZepto(k);
    const tell = async (text: string) => String((await k.op("tell", { lines: [{ id: `${at.getTime() + 1000}-n`, text, who: "Navi", relation: "husband" }] }, "navi-agent")).focus);
    expect(await tell("hi")).toContain(ASKS());
    expect(await tell("ok")).toContain(ASKS());
    expect(households.load().setup.grocery?.replied?.husband).toBeUndefined();
    at = new Date("2026-12-09T10:00:00");
    expect(await tell("ok, dal it is")).toContain(ASKS());
    at = new Date("2026-12-10T10:00:00");
    expect(await tell("morning")).not.toContain(ASKS());
    expect(households.load().setup.grocery?.declined ?? []).not.toContain("husband");
  });

  it("asked by an earlier version, which kept no given day: a reply still answers it", async () => {
    const k = await boot({ model: fakeModel({ read: [answersOwn()] }), now: () => NOW });
    const households = k.planner.week.households;
    households.save(familyA({ answered: ["connectLater"], grocery: { offered: { husband: "2026-12-08T09:30:00Z" } } }), "test");
    legacyZepto(k);
    const yes = await k.op("tell", { lines: [said("yes", "Navi", 10, "husband")] }, "navi-agent");
    expect(households.load().setup.grocery?.replied?.husband).toBeTruthy();
    expect(yes.focus).toContain("On a yes, sign Navi in to Zepto yourself, at once");
  });

  it("a yes leaves him open, the focus has the sign-in started now; once connected he is done", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet, answersOwn(), quiet] }), now: () => NOW });
    const households = k.planner.week.households;
    households.save(familyA({ answered: ["connectLater"] }), "test");
    legacyZepto(k);
    await k.op("tell", { lines: [said("hi", "Navi", 10, "husband")] }, "navi-agent");
    const yes = await k.op("tell", { lines: [said("yes", "Navi", 30, "husband")] }, "navi-agent");
    expect(households.load().setup.grocery?.declined ?? []).not.toContain("husband");
    expect(yes.done).toBe(true);
    expect(yes.focus).toContain("On a yes, sign Navi in to Zepto yourself, at once");
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"], signed_in: { app: "zepto", person: "Navi", relation: "husband" } }, "navi-agent");
    expect((await k.op("tell", { lines: [said("done", "Navi", 40, "husband")] }, "navi-agent")).done).toBe(true);
  });

  it("an id-less line relayed after the ask never answers it (it may have been said before the ask arrived)", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    const households = k.planner.week.households;
    households.save(familyA({ answered: ["connectLater"] }), "test");
    legacyZepto(k);
    await k.op("tell", { lines: [said("hi", "Navi", 10, "husband")] }, "navi-agent");
    await k.op("question_asked", { id: OWN() }, "navi-agent");
    await k.op("tell", { lines: [{ text: "also, we are out on Sunday", who: "Navi", relation: "husband" }] }, "navi-agent");
    const g = households.load().setup.grocery;
    expect(g?.offered?.husband).toBeTruthy();
    expect(g?.replied?.husband).toBeUndefined();
    expect(g?.declined ?? []).not.toContain("husband");
  });

  it("the untouched family-a tree (self, a placeholder \"Wife\", naveen), the old house-level Zepto only: Navi is asked, Jaya is not", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    const h = emptyHousehold();
    k.planner.week.households.save({ household: { ...h, tree: [...h.tree, person("self", "Jaya"), person("wife", "Wife"), person("naveen", "Naveen")] },
      setup: { ...emptySetup(), firstPlan: FIRST_PLAN, feedbackAt: "2026-12-08T09:00:00Z", answered: ["connectLater"] } }, "test");
    legacyZepto(k);
    const jaya = await k.op("tell", { lines: [said("ok", "Jaya", 5)] }, "jaya-agent");
    expect(jaya.focus).not.toContain("own_account");
    const navi = await k.op("tell", { lines: [said("hello", "Navi", 10, "husband")] }, "navi-agent");
    expect(navi.focus).toContain(ASKS());
    // Seen once, the spouse is kept: the check no longer depends on the chat's last lines.
    expect(k.planner.week.households.load().setup.grocery?.spouse).toEqual({ id: "husband", name: "Navi" });
  });

  it("a status read with no ask sent never counts as asked: his next line does not decline", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    const households = k.planner.week.households;
    households.save(familyA({ answered: ["connectLater"], doneAt: "2026-12-08T09:30:00Z" }), "test");
    legacyZepto(k);
    await k.op("status", { person: "Navi" });
    expect(households.load().setup.grocery?.offered?.husband).toBeUndefined();
    await k.op("tell", { lines: [said("ok", "Navi", 10, "husband")] });
    expect(households.load().setup.grocery?.declined ?? []).not.toContain("husband");
    expect(households.load().setup.grocery?.replied?.husband).toBeUndefined();
  });

  it("the spouse's Butler saves Zepto with no signed_in: it is the spouse's, and the owner is still asked", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    k.planner.week.households.save(familyA(), "test");
    await k.op("tell", { lines: [said("hi", "Navi", 10, "husband")] }, "navi-agent");
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] }, "navi-agent");
    expect(houseView(getHouse(k.kit.db)).connections).toEqual([{ app: "zepto", person: "husband" }]);
    const jaya = await k.op("tell", { lines: [said("hello", "Jaya", 20)] }, "jaya-agent");
    expect(jaya.focus).toContain(ASKS("self"));
    // A sign-in naming Navi with no relation resolves the way the chat does.
    expect(personOf(k.planner.week.households.load(), "Navi")).toBe("husband");
  });

  it("the spouse's Butler copying the house's Zepto (exactly Jaya's, no sign-in) is not his: he is still asked", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    k.planner.week.households.save(familyA({ answered: ["connectLater"] }), "test");
    legacyZepto(k);
    await k.op("tell", { lines: [said("hi", "Navi", 10, "husband")] }, "navi-agent");
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] }, "navi-agent");
    expect(houseView(getHouse(k.kit.db)).connections).toEqual([{ app: "zepto", person: "self" }]);
  });

  it("a yes connects his own: the sign-in is kept as his", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    k.planner.week.households.save(familyA({ answered: ["connectLater"] }), "test");
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"], signed_in: { app: "Zepto", person: "Navi", relation: "husband" } });
    expect(houseView(getHouse(k.kit.db)).connections).toEqual([{ app: "zepto", person: "self" }, { app: "zepto", person: "husband" }]);
    expect((await k.op("status", { person: "Navi" })).done).toBe(true);
  });

  it("checked per person: the one who writes is asked and held; someone who has not written never holds the setup open", () => {
    const zepto = { named: ["zepto"], connected: ["zepto"], connections: [{ app: "zepto" as const, person: "self" }] };
    expect(adultsToConnect(familyA({ answered: ["connectLater"] }), zepto.connections, zepto.named)).toEqual(["husband"]);
    // Jaya writes: her account is connected, the setup is done; nothing about Navi's account.
    const jaya = setupStatus(input(familyA({ answered: ["connectLater"] }), zepto, "Jaya"));
    expect(jaya.stage).toBe("done");
    expect(setupFocus(jaya).focus).not.toContain("connect");
    // Navi writes: he is asked, as a follow-up in a finished home (setup is done from the first plan on: owner, 18 Dec).
    const navi = setupStatus(input(familyA({ answered: ["connectLater"] }), zepto, "Navi"));
    expect(navi.step).toEqual({ do: "connect_own", person: "husband", name: "Navi", question: { ...ownQuestion(familyA(), { id: "husband", name: "Navi" }, zepto.connections, zepto.named)!, id: OWN() }, app: "Zepto" });
    expect(navi.stage).toBe("done");
    expect(setupStatus(input(familyA({ answered: ["connectLater"], grocery: { declined: ["husband"] } }), zepto, "Navi")).stage).toBe("done");
  });

  it("family-c: Sameer never writes, Esha's setup is done with how it works; Sameer's first line asks him once", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet, quiet, answersOwn(), quiet] }), now: () => NOW });
    const households = k.planner.week.households;
    const lh = familyC();
    households.save({ ...lh, setup: { ...lh.setup, feedbackAt: "2026-12-08T09:00:00Z", grocery: { askedAt: "2026-12-08T09:00:00Z", reofferedAt: "2026-12-08T09:00:00Z" } } }, "test");
    k.planner.week.plans.save(PLAN, "app");
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: [] });
    // The home's first offer, the Butler's: Esha says later.
    expect((await k.op("status", { person: "Esha" })).focus).toContain(`${CONNECT_OFFER}. Ask it once, in your own words; never again.`);
    const later = await k.op("tell", { lines: [said("later", "Esha", 10)] }, "esha-agent");
    expect(later.done).toBe(true);
    // Zepto named, none connected: how it works says nothing about a cart or ordering (live run 17 Dec).
    expect(later.focus).toContain(HOW_IT_WORKS_NO_SHOP);
    expect(later.focus).not.toContain(HOW_IT_WORKS_NEXT);
    expect(String(later.message ?? "")).not.toContain("connect");
    // Sameer's first line: what to find out from him, once.
    const sameer = await k.op("tell", { lines: [said("hi, Sameer here", "Sameer", 20, "husband")] }, "sameer-agent");
    expect(sameer.focus).toContain(ASKS());
    expect(sameer.message).toBeUndefined();
    // Setup ended on Esha's turn: how it goes from here was told then, never again.
    expect(sameer.focus).not.toContain(HOW_IT_WORKS_NO_SHOP);
    await k.op("question_asked", { id: OWN() }, "sameer-agent");
    expect(households.load().setup.grocery?.offered?.husband).toBeTruthy();
    await k.op("tell", { lines: [said("not now", "Sameer", 40, "husband")] }, "sameer-agent");
    const again = await k.op("tell", { lines: [said("thanks", "Sameer", 50, "husband")] }, "sameer-agent");
    expect(String(again.message ?? "")).not.toContain("connect");
    expect(households.load().setup.grocery?.declined).toEqual(["self", "husband"]);
  });

  it("the home's connect offer the assistant did not ask stays open and is given again, on two replies at most", async () => {
    const k = await boot({ model: fakeModel({ read: [{ ...quiet, not_asked: ["connectLater"] }] }), now: () => NOW });
    const households = k.planner.week.households;
    const lh = familyC();
    households.save({ ...lh, setup: { ...lh.setup, feedbackAt: "2026-12-08T09:00:00Z" } }, "test");
    k.planner.week.plans.save(PLAN, "app");
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: [] });
    expect((await k.op("status", { person: "Esha" })).focus).toContain(CONNECT_OFFER);
    const first = await k.op("tell", { chat: [said("Glad the plan works!", "Butler", 5), said("dal was nice", "Esha", 10)] }, "esha-agent");
    expect(first.focus).toContain(CONNECT_OFFER);
    expect(households.load().setup.answered).not.toContain("connectLater");
    const second = await k.op("tell", { chat: [said("Noted, dal again soon.", "Butler", 15), said("thanks", "Esha", 20)] }, "esha-agent");
    expect(second.focus).not.toContain(CONNECT_OFFER);
  });

  it("an answer that asks something else gives no connect question beside it; a yes to one is still acted on", () => {
    const zepto = { named: ["zepto"], connected: ["zepto"], connections: [{ app: "zepto" as const, person: "self" }] };
    const at = (setup: Partial<Stored["setup"]>, asking: boolean) => setupStatus({ ...input(familyA({ answered: ["connectLater"], ...setup }), zepto, "Navi"), asking }).step;
    for (const setup of [{}, { doneAt: "2026-12-08T09:30:00Z" }]) {
      expect(at(setup, false)).toMatchObject({ do: "connect_own", person: "husband" });
      expect(at(setup, true).do).not.toBe("connect_own");
      expect(at({ ...setup, grocery: { replied: { husband: "2026-12-08T09:40:00Z" } } }, true)).toMatchObject({ do: "connect_own", replied: true });
    }
  });

  it("a setup done before Navi was asked asks him once when he writes, and nobody else", () => {
    const zepto = { named: ["zepto"], connected: ["zepto"], connections: [{ app: "zepto" as const, person: "self" }] };
    const done = familyA({ answered: ["connectLater"], doneAt: "2026-12-08T09:30:00Z" });
    expect(setupStatus(input(done, zepto, "Navi")).step.do).toBe("connect_own");
    expect(setupStatus(input(done, zepto, "Jaya")).step.do).toBe("done");
    expect(setupStatus(input({ ...done, setup: { ...done.setup, grocery: { declined: ["husband"] } } }, zepto, "Navi")).step.do).toBe("done");
  });
});

describe("the spouse's own account: the planner asks the agent to find out, in the chat it is attached to (owner, 9 and 21 Dec)", () => {
  const FAMILY = { household: { people: [{ name: "Jaya" }, { name: "Navi" }] } };
  /** Family-a after the grocery step, Jaya's Zepto connected (the house's old row: hers), the planner shared with the family. */
  const home = async (reads: unknown[] = [quiet]) => {
    const k = await boot({ model: fakeModel({ read: reads }), now: () => NOW, household: async () => FAMILY.household });
    k.planner.week.households.save(familyA({ answered: ["connectLater"], doneAt: "2026-12-08T09:30:00Z" }), "test");
    legacyZepto(k);
    routineEnv.week = k.planner.week;
    // Navi has written in the planner's own chat (its paired agent relayed him): the planner may ask there (I2).
    await k.op("tell", { lines: [said("hi all", "Navi", 1, "husband")] });
    return { k, g: () => k.planner.week.households.load().setup.grocery };
  };
  /** The planner's routine run; `refuse`: Flock does not wake the agent. */
  const routine = (k: Awaited<ReturnType<typeof boot>>, wakes: { message: string; data: any }[], refuse = false) => ({
    kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange }, routine: { trigger: { type: "schedule", cron: "0 15 * * *" } }, agentId: "meal-agent",
    platform: { household: { get: async () => ({ ok: true, data: FAMILY }) } },
    wakeAgent: async (message: string, data?: unknown) => { if (refuse) return { ok: false, reason: "agent busy" }; wakes.push({ message, data }); return { ok: true }; } });

  /** The morning run at 15:00 on 8 Dec, then the agent's own read of the message; `ask`: it asks the question and says so. */
  const morning = async (k: Awaited<ReturnType<typeof boot>>, ask: boolean, wakes: { message: string; data: any }[] = []) => {
    await reminder(routine(k, wakes) as never, "morning", new Date("2026-12-08T15:00:00"));
    const r = await k.op("get_reminder", { which: "morning", date: "2026-12-09" });
    if (ask) await k.op("question_asked", { id: "own_account" });
    return r.facts.open_questions as any[] | undefined;
  };

  it("the message carries what to find out from the spouse, why and what to do with the answer, until the agent asked it", async () => {
    const { k, g } = await home();
    const wakes: { message: string; data: any }[] = [];
    const [q] = (await morning(k, false, wakes))!;
    // One place for open questions: the message's facts, never the wake's data too.
    expect(wakes[0].data).not.toHaveProperty("open_question");
    expect(q).toMatchObject({ id: "own_account", find_out: "from Navi, by name: whether they want to connect their own Zepto account too" });
    expect(q.why).toContain("Jaya's Zepto is connected");
    expect(q.then).toContain("pass their reply to tell");
    // Given is not asked: Navi's next "ok", about something else, answers nothing, and the question is there again.
    expect(g()?.offered).toBeUndefined();
    await k.op("tell", { lines: [said("ok", "Navi", 18000, "husband"), said("not now", "Navi", 18010, "husband")] });
    expect([g()?.replied?.husband, g()?.declined]).toEqual([undefined, undefined]);
    expect((await morning(k, true))!.map((x) => x.id)).toEqual(["own_account"]);
    expect(g()?.offered?.husband).toBe(NOW.toISOString());
    expect(g()?.offered?.self).toBeUndefined();
    expect((await morning(k, false))?.map((x) => x.id) ?? []).not.toContain("own_account");
  });

  it("a wake that did not go keeps nothing, and the next run has it again", async () => {
    const { k, g } = await home();
    await expect(reminder(routine(k, [], true) as never, "morning", new Date("2026-12-08T15:00:00"))).rejects.toThrow("agent busy");
    expect(g()?.offered?.husband).toBeUndefined();
    expect((await morning(k, false))![0].id).toBe("own_account");
  });

  it("a tell or a status from Jaya's chat never carries the ask, and a status read never keeps one", async () => {
    const { k, g } = await home();
    for (const r of [await k.op("tell", { lines: [said("plan looks good", "Jaya", 5)] }), await k.op("status", { person: "Jaya" }), await k.op("status", {})]) {
      expect(r.focus).not.toContain("own_account");
    }
    // Navi's own line before the routine ran: still the morning's question, never a focus.
    const navi = await k.op("tell", { lines: [said("hi", "Navi", 6, "husband")] });
    expect(navi.focus).not.toContain("own_account");
    expect((await k.op("status", { person: "Navi" })).focus).not.toContain("own_account");
    expect(g()?.offered ?? {}).toEqual({});
  });

  it("Navi's \"no\" declines him; never asked again", async () => {
    const { k, g } = await home([quiet, { ...quiet, answered: ["own_account"] }, quiet]);
    await morning(k, true);
    const no = await k.op("tell", { lines: [said("no, use hers", "Navi", 18000, "husband")] });
    expect(no.focus).toContain("On a no (or \"use hers\", or not now), say nothing more about it");
    await k.op("tell", { lines: [said("ok", "Navi", 18100, "husband")] });
    expect(g()?.declined).toEqual(["husband"]);
    expect((await morning(k, false))?.map((x) => x.id) ?? []).not.toContain("own_account");
  });

  it("Navi's \"yes\": the focus names Flock's phone sign-in, forbids delegating it, and asks the number and code in the chat", async () => {
    const { k, g } = await home([quiet, { ...quiet, answered: ["own_account"] }]);
    await morning(k, true);
    const yes = await k.op("tell", { lines: [said("yes", "Navi", 18000, "husband")] });
    // His own new account, never Jaya's: the literal connector and anotherAccount, or Flock answers already_connected with hers.
    // Live 10 Dec: connector-handoffs refused zepto-mcp (not a skill); the catalog connector signs in through mcp-sign-in.
    expect(yes.focus).toContain('POST /api/internal/agent-browser/mcp-sign-in with {"agentId": "$FLOCK_AGENT_ID", "sessionId": "$FLOCK_SESSION_ID", "catalogId": "zepto-mcp", "anotherAccount": true}');
    expect(yes.focus).not.toContain("connector-handoffs");
    expect(yes.focus).toContain("Never delegate this to the Flock Assistant");
    expect(yes.focus).toContain("ask Navi, by name, here in this chat (a group too), for the phone number");
    expect(yes.focus).not.toContain("the Zepto connector's skill id");
    expect(g()?.declined ?? []).not.toContain("husband");
  });

  it("the grocery apps Flock has a connector for are named by its id; the rest have none", () => {
    expect(connectorOf("Zepto")).toBe("zepto-mcp");
    expect(connectorOf("zepto")).toBe("zepto-mcp");
    expect(connectorOf("Swiggy Instamart")).toBe("swiggy-instamart-mcp");
    expect(connectorOf("Instamart")).toBe("swiggy-instamart-mcp");
    for (const none of ["Blinkit", "BigBasket", "Amazon", "Amazon Fresh"]) expect(connectorOf(none)).toBeNull();
  });

  it("a planner in the owner's chat alone (the spouse not reached): nothing is sent; he is asked on his own first line", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    k.planner.week.households.save(familyA({ answered: ["connectLater"], doneAt: "2026-12-08T09:30:00Z" }), "test");
    legacyZepto(k);
    routineEnv.week = k.planner.week;
    const wakes: { message: string; data: any }[] = [];
    const ctx = { ...routine(k, wakes), platform: { household: { get: async () => ({ ok: true, data: { household: { people: [{ name: "Jaya" }] } } }) } } };
    await reminder(ctx as never, "morning", new Date("2026-12-08T15:00:00"));
    expect((await k.op("get_reminder", { which: "morning", date: "2026-12-09" })).facts.open_questions?.map((x: any) => x.id) ?? []).not.toContain("own_account");
    expect((await k.op("tell", { lines: [said("hi", "Navi", 10, "husband")] }, "navi-agent")).focus).toContain(ASKS());
  });
});

describe("no nudge for the grocery question (owner, 17 Dec: no answer, nothing, ever)", () => {
  it("asked with the OK, no reply for days: the afternoon runs wake the agent with nothing about groceries", async () => {
    const k = await boot({ now: () => NOW });
    k.planner.week.households.save(familyA({ settledAt: "2026-12-08T08:59:00.000Z", grocery: { askedAt: "2026-12-08T09:00:00.000Z" } }), "test");
    routineEnv.week = k.planner.week;
    const wakes: { message: string; data: any }[] = [];
    const ctx = { kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange }, routine: { trigger: { type: "schedule", cron: "0 15 * * *" } },
      platform: { household: { get: async () => ({ ok: true, data: { household: { people: [{ name: "Jaya" }, { name: "Navi" }] } } }) } },
      wakeAgent: async (message: string, data?: unknown) => { wakes.push({ message, data }); return { ok: true }; } };
    await reminder(ctx as never, "morning", new Date("2026-12-09T15:00:00"));
    await reminder(ctx as never, "morning", new Date("2026-12-10T15:00:00"));
    expect(JSON.stringify(wakes)).not.toContain("order groceries");
    expect(k.planner.week.households.load().setup.grocery?.nudgedAt ?? null).toBeNull();
  });
});

// Final review I3 (family-a is a Family-group home): Navi in the group says "we order on Zepto and Blinkit", the shared Butler
// sends set_shopping_apps { main: zepto, fallback: blinkit, connected: [] }, and Jaya's Zepto dropped out of the house.
describe("a shared (group) Butler never removes anyone's grocery account", () => {
  it("\"we order on Zepto and Blinkit\" from the Family group with connected []: Jaya's Zepto stays hers", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    k.planner.week.households.save(familyA({ answered: ["connectLater"] }), "test");
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] }, "jaya-agent");
    expect(houseView(getHouse(k.kit.db)).connections).toEqual([{ app: "zepto", person: "self" }]);
    // The group's Butler relays both adults: it writes for no one in particular.
    await k.op("tell", { lines: [said("planning looks good", "Jaya", 10), said("we order on Zepto and Blinkit", "Navi", 20, "husband")] }, "family-agent");
    expect(k.planner.week.households.load().setup.grocery?.writers?.["agent:family-agent"]).toBe("");
    await k.op("set_shopping_apps", { main: "zepto", fallback: "blinkit", connected: [] }, "family-agent");
    expect(houseView(getHouse(k.kit.db)).connections).toEqual([{ app: "zepto", person: "self" }]);
    expect(JSON.parse(getHouse(k.kit.db).connected_apps ?? "[]")).toEqual(["zepto"]);
    expect(adultsToConnect(k.planner.week.households.load(), [{ app: "zepto", person: "self" }], ["zepto"])).not.toContain("self");
  });

  it("the group's Butler adding an app keeps every connection that was there", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    k.planner.week.households.save(familyA({ answered: ["connectLater"] }), "test");
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] }, "jaya-agent");
    await k.op("tell", { lines: [said("hi", "Jaya", 10), said("hello", "Navi", 20, "husband")] }, "family-agent");
    await k.op("set_shopping_apps", { main: "zepto", fallback: "blinkit", connected: ["blinkit"] }, "family-agent");
    expect(houseView(getHouse(k.kit.db)).connections).toEqual(expect.arrayContaining([{ app: "zepto", person: "self" }]));
    expect(JSON.parse(getHouse(k.kit.db).connected_apps ?? "[]")).toEqual(["zepto", "zomato-blinkit"]);
  });
});

// Final review I2: Flock's household list (send_to) said Navi was "reached", but a planner attached to Jaya's own chat said
// "Navi, Jaya's Zepto is connected…" in JAYA's chat, stamped Navi as asked, and his next unrelated line ("we are out on Sunday")
// became his answer, the line after it a decline: he was never asked. The planner now asks only in the chat it is
// attached to when Navi has written there (through its paired agent), and counts only a reply that answers the ask.
describe("the spouse's ask only where the spouse is, and only a reply to it counts", () => {
  const FAMILY = { household: { people: [{ name: "Jaya" }, { name: "Navi" }] } };
  const home = async (agent?: null, read: unknown[] = [quiet]) => {
    const k = await boot({ agent, model: fakeModel({ read }), now: () => NOW, household: async () => FAMILY.household });
    k.planner.week.households.save(familyA({ answered: ["connectLater"], doneAt: "2026-12-08T09:30:00Z" }), "test");
    legacyZepto(k);
    routineEnv.week = k.planner.week;
    return { k, g: () => k.planner.week.households.load().setup.grocery };
  };
  /** The ids of the open questions the morning message has for the planner's paired agent; `ask`: it asks and says so. */
  const morning = async (k: Awaited<ReturnType<typeof boot>>, ask = false): Promise<string[]> => {
    const ids = ((await k.op("get_reminder", { which: "morning", date: "2026-12-09" })).facts.open_questions ?? []).map((q: any) => q.id);
    if (ask) await k.op("question_asked", { id: "own_account" });
    return ids;
  };

  it("a planner in Jaya's own chat, Navi a Flock household member who wrote only through his own Butler: nothing is asked in Jaya's chat; Navi is asked in his", async () => {
    const { k, g } = await home();
    await k.op("tell", { lines: [said("plan looks good", "Jaya", 5)] });
    expect(await morning(k)).not.toContain("own_account");
    expect(g()?.offered?.husband).toBeUndefined();
    expect((await k.op("tell", { lines: [said("hi", "Navi", 10, "husband")] }, "navi-agent")).focus).toContain(ASKS());
  });

  it("Navi has written in the chat the planner is attached to: it is asked there", async () => {
    const { k, g } = await home();
    await k.op("tell", { lines: [said("hi all", "Navi", 5, "husband")] });
    expect(await morning(k, true)).toEqual(["own_account"]);
    expect(g()?.offered?.husband).toBeTruthy();
  });

  it("a yes to it still says how to connect when the agent had not marked it as asked, or marked it only after the reply", async () => {
    for (const late of [false, true]) {
      const { k, g } = await home(undefined, [quiet, { ...quiet, answered: ["own_account"] }]);
      await k.op("tell", { lines: [said("hi all", "Navi", 5, "husband")] });
      expect(await morning(k)).toEqual(["own_account"]);
      const reply = said("yes", "Navi", -60, "husband");
      if (late) await k.op("question_asked", { id: "own_account" });
      const yes = await k.op("tell", { lines: [reply] });
      expect(g()?.replied?.husband).toBeTruthy();
      expect(yes.focus).toContain("sign Navi in to Zepto yourself");
      expect(await morning(k)).not.toContain("own_account");
    }
  });

  it("someone else's \"yes\" does not close the spouse's question; the spouse's own does", async () => {
    const { k, g } = await home(undefined, [quiet, { ...quiet, answered: ["own_account"] }, { ...quiet, answered: ["own_account"] }]);
    await k.op("tell", { lines: [said("hi all", "Navi", 5, "husband")] });
    expect(await morning(k, true)).toEqual(["own_account"]);
    await k.op("tell", { lines: [said("yes", "Jaya", 18000)] });
    expect([g()?.replied?.husband, g()?.offered?.husband]).toEqual([undefined, NOW.toISOString()]);
    await k.op("tell", { lines: [said("haan, mine as well", "Navi", 18060, "husband")] });
    expect(g()?.replied?.husband).toBeTruthy();
  });

  it("marked as asked only after the reply closed it: ok, and it is not open again", async () => {
    const { k, g } = await home(undefined, [quiet, { ...quiet, answered: ["own_account"] }]);
    await k.op("tell", { lines: [said("hi all", "Navi", 5, "husband")] });
    await morning(k);
    await k.op("tell", { lines: [said("yes", "Navi", 18000, "husband")] });
    const before = JSON.stringify(g());
    expect((await k.op("question_asked", { id: "own_account" })).ok).toBe(true);
    expect(JSON.stringify(g())).toBe(before);
  });

  it("a planner paired to no agent asks nothing", async () => {
    const { k } = await home(null);
    await k.op("tell", { lines: [said("hi all", "Navi", 5, "husband")] });
    expect(await morning(k)).not.toContain("own_account");
  });

  it("after the ask, a line the read does not list is no answer to it; \"no, use hers\" is, and only the line after that settles it", async () => {
    const { k, g } = await home(undefined, [quiet, quiet, quiet, { ...quiet, answered: ["own_account"] }, quiet]);
    await k.op("tell", { lines: [said("hi all", "Navi", 5, "husband")] });
    await morning(k, true);
    await k.op("tell", { lines: [said("we are out on Sunday", "Navi", 18000, "husband")] });
    expect(g()?.offered?.husband).toBeTruthy();
    expect(g()?.replied?.husband).toBeUndefined();
    await k.op("tell", { lines: [said("dinner was nice", "Navi", 18100, "husband")] });
    expect(g()?.declined ?? []).not.toContain("husband");
    await k.op("tell", { lines: [said("no, use hers", "Navi", 18200, "husband")] });
    expect(g()?.replied?.husband).toBeTruthy();
    await k.op("tell", { lines: [said("ok", "Navi", 18300, "husband")] });
    expect(g()?.declined).toEqual(["husband"]);
  });

});

describe("any grocery app: reading the reply and the asks", () => {
  it("only a known grocery app's word names one before the question was asked; anything else is the read's to tell", () => {
    for (const named of ["Zepto", "Instamart", "we order on big basket"]) expect(namesShopApp(named)).toBe(true);
    for (const other of ["We mostly use Example Greens", "we order dinner on Zomato", "none", "Swiggy", "Sure, later"]) expect(namesShopApp(other)).toBe(false);
  });
  it("a connect ask names an unknown app as the family wrote it", () => {
    const names = { examplegreens: "Example Greens" };
    const stored: Stored = { household: { ...emptyHousehold(), tree: [person("wife", "Alex"), person("husband", "Sam")] }, setup: emptySetup() };
    const by = planningAdults(stored)[0]!;
    const ask = ownQuestion(stored, planningAdults(stored)[1]!, [{ app: "examplegreens", person: by.id }], ["examplegreens"], names)!.find_out;
    expect(ask).toContain("Example Greens");
    expect(ask).not.toContain("examplegreens");
    expect(askedApp(planningAdults(stored)[1]!, [{ app: "examplegreens", person: by.id }], ["examplegreens"], names)).toBe("Example Greens");
    expect(connectNamedQuestion("Sam", [appName("examplegreens", names)]).find_out).toContain("Example Greens account");
  });
});
