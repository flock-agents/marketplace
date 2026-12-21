// "Anything special?" (allergies) still open though the plan was made (22 Dec release; two homes said to go ahead and were never
// asked): the agent is handed it after the plan, in the chat, with an answer that
// asks nothing else, twice in all, whatever ids the lines have. No data is changed: it is worked out from what 5.6.2 stored.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import type { ModelRequest } from "../model";
import { emptySetup } from "./householdStore";
import { fakeModel } from "./fakeModel.fixture";
import { LATE_SPECIAL, PAUSED } from "../setupFocus";
import type { PlannedMeal } from "./types";

const ASK = "Anything special, like something someone doesn't eat, an allergy, a fast, a health need, or anyone who eats differently?";
const NOW = new Date("2026-12-22T09:00:00");
const MEAL_IDS = ["familyBreakfast", "familyLunch", "familyDinner"];
const read = (more: object = {}) => ({ touches: [], answered: [], saved: [], plan_ok: false, answers_ask: true, ...more });
const dinner = (date: string): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes: ["Dal"], plates: [{ who: "household", dishes: ["Dal"] }] });

/** A read that names the question as asked when the new lines hold it, as the real one does in any words. */
const seeing = (r: unknown) => (req: ModelRequest) => ({ asked: req.user.slice(req.user.indexOf("New lines to read:")).includes(ASK) ? ["special"] : [], ...(r as object) });

/** As 5.6.2 stored them two weeks ago. */
const WENT = "2026-12-08T10:00:00.000Z";
const handed = { handedOut: ["special"], handedAt: { special: WENT }, handedAsk: { special: ASK } };
const planned = { ...handed, answered: MEAL_IDS, firstPlan: { from: "2026-12-08", to: "2026-12-10", sent: "2026-12-08", sentAt: WENT }, doneAt: WENT, toldAt: WENT, settledAt: WENT, feedbackAt: WENT };
const paused = { answered: MEAL_IDS, handedOut: [], handedAt: {}, handedAsk: {}, asks: { special: { n: 0, since: WENT } }, offer: null, paused: true };

/** Lines as Flock gives them during setup (their time in the id), in a finished home ("msg 12"), or with no id. */
const IDS: Record<string, (n: number, at: number) => { id?: string }> = { timed: (_n, at) => ({ id: `${at}-x` }), msg: (n) => ({ id: `msg ${n}` }), none: () => ({}) };
const need = (more: object) => ({ id: "n1", text: "x", meals: [], hard: true, said: { quote: "", by: null, on: null }, ...more });

async function home(setup: object, reads: unknown[] = [read()], o: { ids?: string; needs?: object[] } = {}) {
  let clock = NOW.getTime();
  const model = fakeModel({ read: reads.map(seeing) });
  const k = await boot({ model, now: () => new Date(clock) });
  const { households, plans } = k.planner.week;
  const h = households.load().household;
  households.save({ household: { ...h, tree: h.tree.map((n) => (n.id === "household" ? { ...n, needs: (o.needs ?? []) as never } : n)) }, setup: { ...emptySetup(), ...setup } }, "test");
  k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
  plans.save(["2026-12-08", "2026-12-23"].map(dinner), "app");
  let n = 0;
  const line = (who: string, text: string) => ({ ...IDS[o.ids ?? "timed"]!(++n, (clock += 1_000)), who, text });
  const setupOf = () => households.load().setup;
  return { ...k, model, setupOf, on: (date: string) => { clock = new Date(`${date}T09:00:00`).getTime(); },
    tell: (b: string | null, a: string) => k.op("tell", { lines: [...(b ? [line("Butler", b)] : []), line("Asha", a)] }),
    morning: (date: string): Promise<{ facts: object }> => k.op("get_reminder", { which: "morning", date }),
    late: () => setupOf().asks?.special?.late ?? 0,
    closed: () => [...setupOf().answered, ...setupOf().skipped].includes("special") };
}

for (const ids of ["timed", "msg", "none"]) describe(`a home whose first plan was made with it open, lines with ${ids} ids`, () => {
  it("the next answer hands it out, setup still done; a no to it closes it and it is gone", async () => {
    const k = await home(planned, [read({ answers_ask: false }), read()], { ids });
    const r = await k.tell(null, "we had dal today");
    expect(r.done).toBe(true);
    for (const part of [LATE_SPECIAL, ASK]) expect(r.focus).toContain(part);
    const after = await k.tell(ASK, "no");
    expect(k.setupOf().answered).toContain("special");
    expect(after.focus).not.toContain(ASK);
  });

  it("whatever they say, it is handed out twice and never again", async () => {
    const k = await home(planned, [read({ answers_ask: false })], { ids });
    const came: boolean[] = [];
    for (let i = 0; i < 6; i++) came.push((await k.tell(`Noted ${i}.`, `we had dal ${i}`)).focus.includes(ASK));
    expect(came).toEqual([true, true, false, false, false, false]);
    expect(k.closed()).toBe(true);
  });

  it("a \"no\" already read weeks ago: its repeat may not be read, and it still ends after two", async () => {
    const old = { id: "msg 900", who: "Asha", text: "no", at: WENT };
    const k = await home({ ...planned, chat: [old], read: ["msg 900", "t:no"] }, [read({ answers_ask: false })], { ids });
    const came: boolean[] = [];
    for (let i = 0; i < 5; i++) came.push((await k.tell(ASK, "no")).focus.includes(ASK));
    expect(came.filter(Boolean).length).toBeLessThanOrEqual(2);
    expect(came.slice(2)).toEqual([false, false, false]);
  });

  it("paused with a plan: the questions stay paused, all but this one; twice, then never", async () => {
    // Dinner was never answered either: it stays paused.
    const k = await home({ ...paused, answered: MEAL_IDS.slice(0, 2) }, [read({ answers_ask: false })], { ids });
    const first = await k.tell(null, "we had dal today");
    expect(first.done).toBe(false);
    for (const part of [PAUSED, LATE_SPECIAL, ASK]) expect(first.focus).toContain(part);
    expect((await k.tell("Noted.", "and rice")).focus).toContain(ASK);
    const third = await k.tell("Nice.", "and curd");
    expect(third.focus).not.toContain(ASK);
    expect(third.focus).toContain(PAUSED);
  });

  it("an allergy or a hard food limit is saved, or told in this very message: never asked", async () => {
    for (const shape of [{ exclude: [{ group: "nuts" }] }, { exclude: [{ dish: "mushroom" }] }]) {
      const k = await home(planned, [read({ answers_ask: false })], { ids, needs: [need({ shape })] });
      expect((await k.tell(null, "we had dal today")).focus).not.toContain(ASK);
      expect(k.late()).toBe(0);
    }
    const told = await home(planned, [read({ answers_ask: false, needs: { upsert: [{ node: "household", text: "no peanuts, allergic", hard: true, scope: "plate", meals: [], shape: { exclude: [{ group: "peanut" }] }, said: "allergic to peanuts" }] } })], { ids });
    const r = await told.tell(null, "we are allergic to peanuts");
    expect(told.planner.week.households.load().household.tree.flatMap((n) => n.needs).length).toBe(1);
    expect(r.focus).not.toContain(ASK);
  });
});

describe("handed out only where it belongs", () => {
  it("a diet, a wish or one weekday's rule says nothing about an allergy: still asked", async () => {
    for (const more of [{ shape: { exclude: [{ group: "egg" }, { group: "meat" }, { group: "fish" }] } }, { text: "vegetarian" }, { hard: false, text: "less onion" }, { days: "Thursdays", shape: { exclude: [{ group: "onion" }] } }]) {
      const k = await home(planned, [read({ answers_ask: false })], { needs: [need(more)] });
      expect((await k.tell(null, "we had dal today")).focus).toContain(ASK);
    }
  });

  it("a status read, Flock's own pass and a failed read never hand it out or use one up", async () => {
    const k = await home(planned, [read({ answers_ask: false })]);
    for (let i = 0; i < 3; i++) expect((await k.op("status", {})).focus).not.toContain(ASK);
    expect((await k.op("tell", { chat: [{ id: `${NOW.getTime()}-y`, who: "Asha", text: "hello" }] })).focus).not.toContain(ASK);
    expect(k.late()).toBe(0);
    const down = await home(planned, []);
    const unread = await down.tell(null, "we had dal");
    expect(unread.detail.not_read_yet).toBe(true);
    expect(JSON.stringify(unread)).not.toContain(ASK);
    expect(down.late()).toBe(0);
  });

  it("the morning message never carries it; on the day it asked its own question the chat does not either", async () => {
    const k = await home(planned, [read({ answers_ask: false })]);
    k.kit.sqlite.run("UPDATE house SET time_asked_at = NULL");
    expect(JSON.stringify((await k.morning("2026-12-23")).facts)).not.toContain(ASK);
    expect((await k.tell(null, "we had dal today")).focus).not.toContain(ASK);
    expect(k.late()).toBe(0);
    k.on("2026-12-23");
    expect((await k.tell(null, "we had rice today")).focus).toContain(ASK);
  });

  it("never beside a question of the answer's own, or while the grocery question waits", async () => {
    const clash = await home(planned, [read({ answers_ask: false, question: "Is that for everyone?" })]);
    const r = await clash.tell(null, "no dal");
    expect(r.confirm).toEqual(["Is that for everyone?"]);
    expect(r.focus).not.toContain(ASK);
    const k = await home({ ...planned, toldAt: null, grocery: { askedAt: WENT } }, [read({ answers_ask: false })]);
    expect((await k.tell(null, "we had dal today")).focus).not.toContain(ASK);
  });

  it("answered or skipped, it is never asked again", async () => {
    for (const setup of [{ ...planned, handedOut: [], answered: [...MEAL_IDS, "special"] }, { ...planned, handedOut: [], skipped: ["special"] }])
      expect((await (await home(setup)).tell(null, "we had dal today")).focus).not.toContain(ASK);
  });

  it("paused: when it was the last one open, setup goes on to the first plan; with no plan made yet none is asked", async () => {
    const k = await home(paused, [read({ answers_ask: false }), read()]);
    expect((await k.tell(null, "we had dal today")).focus).toContain(ASK);
    expect((await k.tell(ASK, "no")).act_now).toBe(true);
    const none = await home(paused, [read({ answers_ask: false })]);
    none.kit.sqlite.run("DELETE FROM slot_days");
    expect((await none.tell(null, "we had dal today")).focus).not.toContain(ASK);
  });
});
