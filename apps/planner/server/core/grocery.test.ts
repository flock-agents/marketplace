// Grocery accounts (Task 10, owner 8 Dec): every planning adult connects their own. Family-c: Esha's snack question counted as
// feedback on the first plan, and the grocery question, left to the Butler, never went. Family-a: Jaya connected Zepto, the
// connection was the house's, and Navi was never asked for his own.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { connectorOf, setupFocus } from "../setupFocus";
import { routineEnv } from "../routines/ctx";
import { NUDGE_PROMPT, nudgeGrocery, reminder } from "../routines/reminders";
import { getHouse, houseView } from "../family";
import { house } from "../db/schema";
import { fakeModel, said as factsOf } from "./fakeModel.fixture";
import { adultsToConnect, appName, askedApp, carriesGroceryAsk, connectNamedAsk, connectionsOf, namesShopApp, ownAsk, GROCERY_ASK, GROCERY_NUDGE, groceryNudge, personOf, planningAdults } from "./grocery";
import { emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { HOW_IT_WORKS_NEXT, setupStatus, type StatusInput } from "./setup";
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
const OWN_ASK = "Jaya's Zepto is connected. Want to connect your own Zepto too?";
/** The focus asking it in the chat of the one who writes (the planner never posts it). */
const ASKS = (_who: string, ask = OWN_ASK) => `Ask it once, as worded: "${ask}"`;
const quiet = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null };

/** A setup's first plan whose week is behind them (owner, 10 Dec: the rest of the setup week comes after the first plan's
 *  feedback): these tests are about the grocery step, with no rest of the week left to plan. */
const FIRST_PLAN = { from: "2026-12-01", to: "2026-12-03" };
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
    expect(factsOf(r)).not.toContain(GROCERY_ASK);
  });

  it("real feedback asks no grocery question: it was the setup's first (groceryFirst.test.ts)", async () => {
    const comment = { ...quiet, ratings: [{ dish: "Kadhi", date: "2026-12-09", rating: "didnt_work", note: "too sour", again: null }] };
    const k = await boot({ model: fakeModel({ read: [comment] }), now: () => NOW });
    k.planner.week.households.save(familyC(), "test");
    k.planner.week.plans.save(PLAN, "app");
    const r = await k.op("tell", { lines: [{ text: "the kadhi was too sour", who: "Esha" }] });
    expect(k.planner.week.households.load().setup.feedbackAt).toBeTruthy();
    expect(factsOf(r)).not.toContain(GROCERY_ASK);
  });

  it("before the first plan the planner sends the grocery question as its own message, once", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet, quiet] }), now: () => NOW });
    k.planner.week.households.save({ ...familyC(), setup: emptySetup() }, "test");
    const r = await k.op("tell", { lines: [{ text: "hi", who: "Esha" }] });
    // Code's words, in the answer's `ask` as worded (round 4: the planner posts nothing; its words are matched when they come back).
    expect(r.ask).toEqual([{ id: "grocery_apps", text: GROCERY_ASK, exact: true }]);
    expect(r.post_message).toBeUndefined();
    // The focus says to ask it now, once: never that it was asked already, never twice.
    expect(r.focus).toContain("Ask the grocery_apps question in this answer's `ask` now");
    expect(r.focus).not.toMatch(/already asked them which apps/i);
    expect(r.focus).not.toContain("Ask which apps");
    // Sent once: the next line brings no second question.
    const again = await k.op("tell", { lines: [{ text: "ok", who: "Sameer", relation: "husband" }] });
    expect(factsOf(again)).not.toContain(GROCERY_ASK);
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
    expect(factsOf(r)).toBe("Added to your Sunday dinner options.");
    expect(k.planner.week.households.load().setup.grocery?.askedAt ?? null).toBeNull();
  });

  it("the same with a plan out: still no plan feedback, still no grocery question", async () => {
    const k = await boot({ model: fakeModel({ read: [KHICHDI] }), now: () => NOW });
    k.planner.week.households.save(home(), "test");
    k.planner.week.plans.save(PLAN, "app");
    const r = await k.op("tell", { lines: [{ text: "khichdi sometimes on Sundays", who: "Jaya", relation: "self" }] });
    expect(factsOf(r)).toBe("Added to your Sunday dinner options.");
    expect(factsOf(r)).not.toContain(GROCERY_ASK);
  });

  it("before the first plan, a line that saved something: the reply first, then the question, in one bubble", async () => {
    const comment = { ...quiet, ratings: [{ dish: "Kadhi", date: "2026-12-09", rating: "didnt_work", note: "too sour", again: null }],
      needs: { upsert: [{ node: "household", text: "Less sour kadhi", meals: ["Dinner"], hard: false, said: { quote: "the kadhi was too sour, make it less sour", by: "Jaya" } }] } };
    const k = await boot({ model: fakeModel({ read: [comment], score: [{ meals: [], sessions: [], variety: { score: 8, ok: true, why: "ok", meals: [] }, needs: [] }] }), now: () => NOW });
    k.planner.week.households.save({ ...home(), setup: emptySetup() }, "test");
    k.planner.week.plans.save(PLAN, "app");
    const r = await k.op("tell", { lines: [{ text: "the kadhi was too sour, make it less sour", who: "Jaya", relation: "self" }] });
    // Saved, and owed (5.4.0-exp.2): the grocery question follows tell's own reply; update_plan then checks the plan ahead
    // against the saved need, and it already fits it (the generic path, owner 10 Dec).
    expect(factsOf(r)).toBe(`Saved: less sour kadhi.\n\n${GROCERY_ASK}`);
    expect(r.plan_update).not.toBeNull();
    // Nothing had to change: no canned "already fits" sentence (round 4), nothing changed, no view.
    expect(await k.op("update_plan")).toMatchObject({ ok: true, changed: [], view: null });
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

  it("Jaya connected, Navi is asked for his own in his own chat: in the focus only, kept as asked by that tell; his no settles it", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    const households = k.planner.week.households;
    households.save(familyA({ answered: ["connectLater"] }), "test");
    // The Butler set Zepto and Jaya signed in, as before connections were kept per person: the house's row alone.
    legacyZepto(k);
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    expect(houseView(getHouse(k.kit.db)).connections).toEqual([{ app: "zepto", person: "self" }]);
    // His first line: the focus asks (mid-turn, so the Butler asks in this reply), and it is kept as asked; nothing posted.
    const r = await k.op("tell", { lines: [said("Hi, I am Navi", "Navi", 10, "husband")] }, "navi-agent");
    expect(r.focus).toContain(ASKS("Navi"));
    expect(r.focus).not.toContain("one-to-one");
    expect(r.focus).not.toContain("never in a group");
    expect(factsOf(r)).toBe("");
    expect(r.done).toBe(false);
    expect(households.load().setup.grocery?.offered?.husband).toBeTruthy();
    // Asked: never asked again (a status read shows it).
    const st = await k.op("status", { person: "Navi" });
    expect(st.focus).toContain("Never ask it again yourself");
    expect(st.focus).not.toContain(OWN_ASK);
    // His "no": a reply, still open in this turn (a yes would connect now); never asked again.
    const no = await k.op("tell", { lines: [said("no, use hers", "Navi", 30, "husband")] }, "navi-agent");
    expect(factsOf(no)).toBe("");
    expect(no.focus).not.toContain(OWN_ASK);
    expect(no.focus).toMatch(/never ask it again/i);
    expect(no.focus).toContain("On a no (or \"use hers\", or not now), say nothing more about it");
    // His next line settles it as said for himself.
    const later = await k.op("tell", { lines: [said("what is for dinner", "Navi", 40, "husband")] }, "navi-agent");
    expect(households.load().setup.grocery?.declined).toEqual(["husband"]);
    expect(factsOf(later)).not.toContain("connect your own");
    expect(later.done).toBe(true);
    // Jaya is never asked.
    const jaya = await k.op("tell", { lines: [said("thanks", "Jaya", 50)] }, "jaya-agent");
    expect(factsOf(jaya)).not.toContain("connect your own");
    expect(jaya.focus).not.toContain("connect your own");
  });

  it("a yes leaves him open, the focus has the sign-in started now; once connected he is done", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    const households = k.planner.week.households;
    households.save(familyA({ answered: ["connectLater"] }), "test");
    legacyZepto(k);
    await k.op("tell", { lines: [said("hi", "Navi", 10, "husband")] }, "navi-agent");
    expect(households.load().setup.grocery?.offered?.husband).toBeTruthy();
    const yes = await k.op("tell", { lines: [said("yes", "Navi", 30, "husband")] }, "navi-agent");
    expect(households.load().setup.grocery?.declined ?? []).not.toContain("husband");
    expect(yes.done).toBe(false);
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
    expect(jaya.focus).not.toContain("connect your own");
    const navi = await k.op("tell", { lines: [said("hello", "Navi", 10, "husband")] }, "navi-agent");
    expect(navi.focus).toContain(ASKS("Navi"));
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
    expect(jaya.focus).toContain(ASKS("Jaya", "Navi's Zepto is connected. Want to connect your own Zepto too?"));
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
    // Navi writes: he is asked, and his own setup waits for his answer.
    const navi = setupStatus(input(familyA({ answered: ["connectLater"] }), zepto, "Navi"));
    expect(navi.step).toEqual({ do: "connect_own", person: "husband", name: "Navi", ask: OWN_ASK, app: "Zepto" });
    expect(navi.stage).not.toBe("done");
    expect(setupStatus(input(familyA({ answered: ["connectLater"], grocery: { declined: ["husband"] } }), zepto, "Navi")).stage).toBe("done");
  });

  it("family-c: Sameer never writes, Esha's setup is done with how it works; Sameer's first line asks him once", async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    const households = k.planner.week.households;
    const lh = familyC();
    households.save({ ...lh, setup: { ...lh.setup, feedbackAt: "2026-12-08T09:00:00Z", grocery: { askedAt: "2026-12-08T09:00:00Z", reofferedAt: "2026-12-08T09:00:00Z" } } }, "test");
    k.planner.week.plans.save(PLAN, "app");
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: [] });
    // The home's first offer, the Butler's: Esha says later.
    expect((await k.op("status", { person: "Esha" })).focus).toContain("Offer once, in one short question, to connect them");
    const later = await k.op("tell", { lines: [said("later", "Esha", 10)] }, "esha-agent");
    expect(later.done).toBe(true);
    expect(later.focus).toContain(HOW_IT_WORKS_NEXT);
    expect(factsOf(later)).not.toContain("connect");
    // Sameer's first line: his Butler asks once, in the planner's words, and it is kept as asked.
    const ask = "Want to connect your own Zepto account, so I can see your orders and fill your cart?";
    const sameer = await k.op("tell", { lines: [said("hi, Sameer here", "Sameer", 20, "husband")] }, "sameer-agent");
    expect(sameer.focus).toContain(ASKS("Sameer", ask));
    expect(factsOf(sameer)).toBe("");
    // Setup ended on Esha's turn: how it goes from here was told then, never again.
    expect(sameer.focus).not.toContain(HOW_IT_WORKS_NEXT);
    expect(households.load().setup.grocery?.offered?.husband).toBeTruthy();
    await k.op("tell", { lines: [said("not now", "Sameer", 40, "husband")] }, "sameer-agent");
    const again = await k.op("tell", { lines: [said("thanks", "Sameer", 50, "husband")] }, "sameer-agent");
    expect(factsOf(again)).not.toContain("connect");
    expect(households.load().setup.grocery?.declined).toEqual(["self", "husband"]);
  });

  it("a setup done before Navi was asked asks him once when he writes, and nobody else", () => {
    const zepto = { named: ["zepto"], connected: ["zepto"], connections: [{ app: "zepto" as const, person: "self" }] };
    const done = familyA({ answered: ["connectLater"], doneAt: "2026-12-08T09:30:00Z" });
    expect(setupStatus(input(done, zepto, "Navi")).step.do).toBe("connect_own");
    expect(setupStatus(input(done, zepto, "Jaya")).step.do).toBe("done");
    expect(setupStatus(input({ ...done, setup: { ...done.setup, grocery: { declined: ["husband"] } } }, zepto, "Navi")).step.do).toBe("done");
  });
});

describe("the planner asks the spouse itself, in the chat it is attached to (owner, 9 Dec)", () => {
  const FAMILY = { household: { people: [{ name: "Jaya" }, { name: "Navi" }] } };
  const ASK = "Navi, Jaya's Zepto is connected. Want to connect your own Zepto too?";
  /** Family-a after the grocery step, Jaya's Zepto connected (the house's old row: hers), the planner shared with the family. */
  const home = async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW, household: async () => FAMILY.household });
    k.planner.week.households.save(familyA({ answered: ["connectLater"], doneAt: "2026-12-08T09:30:00Z" }), "test");
    legacyZepto(k);
    routineEnv.week = k.planner.week;
    // Navi has written in the planner's own chat (its paired agent relayed him): the planner may say the ask there (I2).
    await k.op("tell", { lines: [said("hi all", "Navi", 1, "husband")] });
    return { k, g: () => k.planner.week.households.load().setup.grocery };
  };
  /** The planner's routine run: its own chat line (platform.chat.say, Flock's answer as given) and the agent's wake. */
  const routine = (k: Awaited<ReturnType<typeof boot>>, wakes: { message: string; data: any }[], spoken: string[] = [],
    answer: unknown = { ok: true, delivered: "now" }) => ({
    kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange }, routine: { trigger: { type: "schedule", cron: "0 15 * * *" } }, agentId: "meal-agent",
    platform: { household: { get: async () => ({ ok: true, data: FAMILY }) }, chat: { say: async (text: string) => { spoken.push(text); return answer; } } },
    wakeAgent: async (message: string, data?: unknown) => { wakes.push({ message, data }); return { ok: true }; } });

  it("the planner says the ask itself, word for word, in its own chat once, and keeps it as asked when Flock said it", async () => {
    const { k, g } = await home();
    const wakes: { message: string; data: any }[] = [], spoken: string[] = [];
    await reminder(routine(k, wakes, spoken) as never, "afternoon", new Date("2026-12-08T15:00:00"));
    expect(spoken).toEqual([ASK]);
    // No model says it: no wake carries the ask or asks the agent to send it.
    for (const w of wakes) { expect(w.data?.ask).toBeUndefined(); expect(w.message).not.toContain("Want to connect"); }
    expect(g()?.offered?.husband).toBe(new Date("2026-12-08T15:00:00").toISOString());
    expect(g()?.offered?.self).toBeUndefined();
    await reminder(routine(k, wakes, spoken) as never, "evening", new Date("2026-12-08T19:00:00"));
    expect(spoken).toEqual([ASK]);
  });

  it("a line Flock said after the turn there is still said: kept as asked", async () => {
    const { k, g } = await home();
    await reminder(routine(k, [], [], { ok: true, delivered: "after_turn" }) as never, "afternoon", new Date("2026-12-08T15:00:00"));
    expect(g()?.offered?.husband).toBeTruthy();
  });

  it("a line Flock did not say keeps nothing, and the next run says it", async () => {
    const { k, g } = await home();
    for (const refused of [{ ok: false, code: "rate_limited", message: "10 an hour" }, { ok: false, code: "no_chat", message: "no chat" }, { ok: true }, null]) {
      await reminder(routine(k, [], [], refused) as never, "afternoon", new Date("2026-12-08T15:00:00"));
      expect(g()?.offered?.husband).toBeUndefined();
    }
    const spoken: string[] = [];
    await reminder(routine(k, [], spoken) as never, "evening", new Date("2026-12-08T19:00:00"));
    expect(spoken).toEqual([ASK]);
    expect(g()?.offered?.husband).toBe(new Date("2026-12-08T19:00:00").toISOString());
  });

  it("a Flock with no chat line for apps: nothing said, nothing kept, the reminder still goes", async () => {
    const { k, g } = await home();
    const wakes: { message: string; data: any }[] = [];
    const ctx = routine(k, wakes) as any;
    ctx.platform = { household: ctx.platform.household };
    await reminder(ctx as never, "evening", new Date("2026-12-08T19:00:00"));
    expect(g()?.offered?.husband).toBeUndefined();
    expect(wakes.every((w) => w.data?.ask === undefined)).toBe(true);
  });

  it("a tell or a status from Jaya's chat never carries the ask, and a status read never keeps one", async () => {
    const { k, g } = await home();
    for (const r of [await k.op("tell", { lines: [said("plan looks good", "Jaya", 5)] }), await k.op("status", { person: "Jaya" }), await k.op("status", {})]) {
      expect(r.focus).not.toContain("connect your own");
      expect(factsOf(r)).not.toContain("connect your own");
    }
    // Navi's own line before the routine ran: still the planner's ask to send, never a focus.
    const navi = await k.op("tell", { lines: [said("hi", "Navi", 6, "husband")] });
    expect(navi.focus).not.toContain("connect your own");
    expect(await k.op("status", { person: "Navi" })).not.toHaveProperty("focus", expect.stringContaining("Want to connect"));
    expect(g()?.offered ?? {}).toEqual({});
  });

  it("Navi's \"no\" declines him; never asked again", async () => {
    const { k, g } = await home();
    await reminder(routine(k, []) as never, "afternoon", new Date("2026-12-08T15:00:00"));
    const no = await k.op("tell", { lines: [said("no, use hers", "Navi", 18000, "husband")] });
    expect(no.focus).toContain("On a no (or \"use hers\", or not now), say nothing more about it");
    await k.op("tell", { lines: [said("ok", "Navi", 18100, "husband")] });
    expect(g()?.declined).toEqual(["husband"]);
    const wakes: { message: string; data: any }[] = [];
    await reminder(routine(k, wakes) as never, "afternoon", new Date("2026-12-09T15:00:00"));
    expect(wakes.filter((w) => w.data?.ask)).toHaveLength(0);
  });

  it("Navi's \"yes\": the focus names Flock's phone sign-in, forbids delegating it, and asks the number and code in the chat", async () => {
    const { k, g } = await home();
    await reminder(routine(k, []) as never, "afternoon", new Date("2026-12-08T15:00:00"));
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
    const spoken: string[] = [];
    const ctx = { ...routine(k, wakes, spoken), platform: { household: { get: async () => ({ ok: true, data: { household: { people: [{ name: "Jaya" }] } } }) }, chat: { say: async (t: string) => { spoken.push(t); return { ok: true, delivered: "now" }; } } } };
    await reminder(ctx as never, "afternoon", new Date("2026-12-08T15:00:00"));
    expect(wakes.filter((w) => w.data?.ask)).toHaveLength(0);
    expect(spoken).toEqual([]);
    expect((await k.op("tell", { lines: [said("hi", "Navi", 10, "husband")] }, "navi-agent")).focus).toContain(ASKS("Navi"));
  });
});

describe("one next-day nudge", () => {
  const asked = (g: Partial<NonNullable<Stored["setup"]["grocery"]>> = {}) => familyA({ grocery: { askedAt: "2026-12-08T09:00:00.000Z", ...g } });
  const none = { named: [], connected: [] };

  it("due a day after the question with no reply, never before, never twice, never once answered", () => {
    expect(groceryNudge(asked(), none, new Date("2026-12-08T20:00:00Z"))).toBeNull();
    expect(groceryNudge(asked(), none, new Date("2026-12-09T09:30:00Z"))).toBe(GROCERY_NUDGE);
    expect(groceryNudge(asked({ nudgedAt: "2026-12-09T09:30:00Z" }), none, new Date("2026-12-10T09:30:00Z"))).toBeNull();
    expect(groceryNudge(asked(), { named: ["zepto"], connected: [] }, new Date("2026-12-09T09:30:00Z"))).toBeNull();
    const replied = asked();
    replied.setup.chat = [{ who: "Jaya", text: "we mostly use the kirana", at: "2026-12-08T12:00:00.000Z" }];
    expect(groceryNudge(replied, none, new Date("2026-12-09T09:30:00Z"))).toBeNull();
  });

  it("grocery step open, no reply for a day: the afternoon run wakes the agent with exactly one nudge, never a second", async () => {
    const k = await boot({ now: () => NOW });
    k.planner.week.households.save(asked(), "test");
    routineEnv.week = k.planner.week;
    const wakes: { message: string; data: any }[] = [];
    const ctx = { kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange }, routine: { trigger: { type: "schedule", cron: "0 15 * * *" } },
      platform: { household: { get: async () => ({ ok: true, data: { household: { people: [{ name: "Jaya" }, { name: "Navi" }] } } }) } },
      wakeAgent: async (message: string, data?: unknown) => { wakes.push({ message, data }); return { ok: true }; } };
    await reminder(ctx as never, "afternoon", new Date("2026-12-09T15:00:00"));
    const nudges = () => wakes.filter((w) => w.message === NUDGE_PROMPT);
    expect(nudges()).toHaveLength(1);
    expect(nudges()[0].data).toEqual({ message: GROCERY_NUDGE, send_to: ["Jaya", "Navi"] });
    await reminder(ctx as never, "afternoon", new Date("2026-12-10T15:00:00"));
    expect(nudges()).toHaveLength(1);
  });

  it("a nudge whose wake did not go is not kept as sent", async () => {
    const k = await boot({ now: () => NOW });
    k.planner.week.households.save(asked(), "test");
    routineEnv.week = k.planner.week;
    const ctx = { kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange }, routine: { trigger: { type: "schedule", cron: "0 15 * * *" } },
      platform: {}, wakeAgent: async () => ({ ok: false, reason: "busy" }) };
    await expect(nudgeGrocery(ctx as never, new Date("2026-12-09T15:00:00"))).rejects.toThrow("busy");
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
// became his answer, the line after it a decline: he was never asked. The planner now says the ask only in the chat it is
// attached to when Navi has written there (through its paired agent), and counts only a reply that answers the ask.
describe("the spouse's ask only where the spouse is, and only a reply to it counts", () => {
  const FAMILY = { household: { people: [{ name: "Jaya" }, { name: "Navi" }] } };
  const ASK = "Navi, Jaya's Zepto is connected. Want to connect your own Zepto too?";
  const home = async () => {
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW, household: async () => FAMILY.household });
    k.planner.week.households.save(familyA({ answered: ["connectLater"], doneAt: "2026-12-08T09:30:00Z" }), "test");
    legacyZepto(k);
    routineEnv.week = k.planner.week;
    return { k, g: () => k.planner.week.households.load().setup.grocery };
  };
  /** The routine of a planner paired to `agent` (the agent of the chat it is attached to). */
  const routine = (k: Awaited<ReturnType<typeof boot>>, spoken: string[], agent: string | null = "meal-agent") => ({
    kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange }, routine: { trigger: { type: "schedule", cron: "0 15 * * *" } }, ...(agent ? { agentId: agent } : {}),
    platform: { household: { get: async () => ({ ok: true, data: FAMILY }) }, chat: { say: async (text: string) => { spoken.push(text); return { ok: true, delivered: "now" }; } } },
    wakeAgent: async () => ({ ok: true }) });

  it("a planner in Jaya's own chat, Navi a Flock household member who wrote only through his own Butler: nothing is said in Jaya's chat; Navi is asked in his", async () => {
    const { k, g } = await home();
    await k.op("tell", { lines: [said("plan looks good", "Jaya", 5)] });
    const spoken: string[] = [];
    await reminder(routine(k, spoken) as never, "afternoon", new Date("2026-12-08T15:00:00"));
    expect(spoken).toEqual([]);
    expect(g()?.offered?.husband).toBeUndefined();
    expect((await k.op("tell", { lines: [said("hi", "Navi", 10, "husband")] }, "navi-agent")).focus).toContain(ASKS("Navi"));
  });

  it("Navi has written in the chat the planner is attached to: the planner says it there", async () => {
    const { k, g } = await home();
    await k.op("tell", { lines: [said("hi all", "Navi", 5, "husband")] });
    const spoken: string[] = [];
    await reminder(routine(k, spoken) as never, "afternoon", new Date("2026-12-08T15:00:00"));
    expect(spoken).toEqual([ASK]);
    expect(g()?.offered?.husband).toBeTruthy();
  });

  it("a routine that does not say which agent it runs for says nothing", async () => {
    const { k } = await home();
    await k.op("tell", { lines: [said("hi all", "Navi", 5, "husband")] });
    const spoken: string[] = [];
    await reminder(routine(k, spoken, null) as never, "afternoon", new Date("2026-12-08T15:00:00"));
    expect(spoken).toEqual([]);
  });

  it("after the ask, \"we are out on Sunday\" is no answer to it; \"no, use hers\" is, and only the line after that settles it", async () => {
    const { k, g } = await home();
    await k.op("tell", { lines: [said("hi all", "Navi", 5, "husband")] });
    await reminder(routine(k, []) as never, "afternoon", new Date("2026-12-08T15:00:00"));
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

  it("\"yes\", \"sure, connect it\" and \"Zepto\" answer the ask; a dinner remark does not", async () => {
    const { answersAsk } = await import("./grocery");
    for (const yes of ["yes", "Yes please", "sure, connect it", "haan", "ok", "not now", "later", "no thanks", "use hers", "my zepto"]) expect(answersAsk(yes)).toBe(true);
    for (const other of ["we are out on Sunday", "dinner was nice", "can we have paneer on Friday", "hi all"]) expect(answersAsk(other)).toBe(false);
  });
});

describe("any grocery app: reading the reply and the asks", () => {
  it("a line answering the grocery question that names an app the planner does not know counts", () => {
    expect(namesShopApp("We mostly use Example Greens", true)).toBe(true);
    expect(namesShopApp("We mostly use Example Greens")).toBe(false);
    expect(namesShopApp("we order dinner on Zomato", true)).toBe(false);
    expect(namesShopApp("none", true)).toBe(false);
    expect(namesShopApp("Zepto")).toBe(true);
    expect(namesShopApp("We order from Domino's", true)).toBe(false);
    expect(namesShopApp("Swiggy", true)).toBe(false);
    expect(namesShopApp("Sure, later", true)).toBe(false);
    expect(namesShopApp("Mostly Example Greens", true)).toBe(true);
    expect(namesShopApp("Instamart", false)).toBe(true);
  });
  it("carriesGroceryAsk matches the old and the new question", () => {
    expect(carriesGroceryAsk("Which apps do you order groceries on? Zepto, Blinkit, Instamart, BigBasket or Amazon")).toBe(true);
    expect(carriesGroceryAsk(GROCERY_ASK)).toBe(true);
    expect(GROCERY_ASK).toBe("Which apps do you order groceries on? Zepto, Blinkit, Instamart, BigBasket, Amazon or any other");
  });
  it("a connect ask names an unknown app as the family wrote it", () => {
    const names = { examplegreens: "Example Greens" };
    const stored: Stored = { household: { ...emptyHousehold(), tree: [person("wife", "Alex"), person("husband", "Sam")] }, setup: emptySetup() };
    const by = planningAdults(stored)[0]!;
    const ask = ownAsk(stored, planningAdults(stored)[1]!, [{ app: "examplegreens", person: by.id }], ["examplegreens"], names);
    expect(ask).toContain("Example Greens");
    expect(ask).not.toContain("examplegreens");
    expect(askedApp(planningAdults(stored)[1]!, [{ app: "examplegreens", person: by.id }], ["examplegreens"], names)).toBe("Example Greens");
    expect(connectNamedAsk([appName("examplegreens", names)])).toContain("Example Greens account");
  });
});
