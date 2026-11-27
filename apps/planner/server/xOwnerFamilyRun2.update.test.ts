// Live run x-owner-family, 27 Nov 20:15 (score/xOwnerFamilyRun2.fixture.ts): after the first plan, the family's feedback and the
// parents' visit, sent through feedback and update with a fake model answering the way the run's tool calls show the reads
// did. What went wrong: the visit was held for its question and lost when a feedback ran beside it (no stay was saved, so the
// parents were never at the table), "add some paneer or a side of curd" to Tuesday lunch replaced the meal, Saturday's add in
// the same message as the visit was dropped, and two changes came as two "Updated the plan" blocks.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import type { ModelRequest, ModelResult } from "./model";
import { commit, getSlot, listSlotDays, upsertSlot } from "./slotStore";
import { updateState } from "./updateState";
import { getHouse } from "./family";
import { loadRun2, loadRun2Plan, R2_HOUSEHOLD, R2_TODAY } from "./score/xOwnerFamilyRun2.fixture";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NONE = { people: [], profiles: [], stays: [], cooks: [], plates: [], dated: [] };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const VISIT = "my parents are coming next friday for like 10 days, so from next friday onwards no eggs at all, any meal, you'll need to swap out all the egg breakfasts";
const ASK = "Just to confirm, no eggs at all from next Friday for 10 days?";
const FIRST = "looks good so far. tuesday lunch yeah add some paneer or maybe a side of curd for kritika. and can we do dosa instead of uttapam on sunday? we do both but dosa is easier in the morning. rest looks fine";
const SATURDAY = "saturday lunch, yeah add some paneer or maybe a side of dal for that one too, same as tuesday. wednesday to saturday all fine otherwise";
/** The feedback read, as the run's words hold them: every change asked for its own item. */
const FEEDBACK: Record<string, unknown[]> = {
  [FIRST]: [{ kind: "preference", words: "looks good so far" },
    { kind: "add", date: "2026-12-01", slot: "Lunch", add: ["paneer", "curd"], who: "Kritika", words: "tuesday lunch yeah add some paneer or maybe a side of curd for kritika" },
    { kind: "swap", date: "2026-11-29", slot: "Breakfast", dish: "Uttapam", to: ["dosa"], words: "can we do dosa instead of uttapam on sunday?" }],
  [SATURDAY]: [{ kind: "add", date: "2026-12-05", slot: "Lunch", add: ["paneer", "dal"], words: "saturday lunch, yeah add some paneer or maybe a side of dal for that one too, same as tuesday" },
    { kind: "preference", words: "wednesday to saturday all fine otherwise" }],
};

/** The fake model by purpose; `slow`: how long the sort of a line takes, by its words (a feedback's update runs beside the visit's). */
function model(slow: (text: string) => number = () => 0) {
  return async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    if (p.includes("plan feedback")) return ok({ items: FEEDBACK[user.said] ?? [] });
    if (p.includes("sort")) {
      await wait(Math.max(0, ...(user.lines ?? []).map((l: { text: string }) => slow(l.text))));
      return ok({ answers: [], lines: (user.lines ?? []).map((l: { n: number; text: string }) => (l.text.includes("my parents are coming")
        ? { n: l.n, kind: "must", ask: ASK, stay: { who: ["my parents"], from: "2026-12-04", to: "2026-12-13", quote: "my parents are coming next friday for like 10 days" } }
        : { n: l.n, kind: "feedback" })) });
    }
    if (p.includes("people, profiles")) return ok(NONE);
    if (p.includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, t === "egg" && /egg|omelet/i.test(d)]))])));
    if (p.includes("calendar")) return ok({ changes: [] });
    if (p.includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: { slot: string; name: string }) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return { ok: false, code: "unavailable", message: `no fake for ${p}` };
  };
}
/** The run after its first plans: its setup, and the week its plan messages showed. */
async function run(slow?: (text: string) => number, reader: (k: Awaited<ReturnType<typeof boot>>) => string[] = () => []) {
  let k!: Awaited<ReturnType<typeof boot>>;
  k = await boot({ model: model(slow), now: () => R2_TODAY, household: async () => R2_HOUSEHOLD,
    setupRead: async () => ({ ok: true, body: { facts: [], asks: [], changed: reader(k) } }) });
  loadRun2(k.kit.db, k.kit.emitChange, k.kit.sqlite);
  loadRun2Plan(k.kit.db, k.kit.emitChange);
  return k;
}
const meal = (k: Awaited<ReturnType<typeof run>>, date: string, slot: string) => listSlotDays(k.kit.db, { from: date, to: date }).find((d) => d.slot === slot)!;
const EGG = /egg|omelet/i;

describe("the parents' visit is a stay, whatever path reads it", () => {
  it("held for its no-eggs question, the visit is saved at once: Parents (not a new 'my parents') at the table from Friday, no egg on their plate", async () => {
    const k = await run();
    const r = await k.op("update", { updates: [{ topic: "visit", who: "Parents", words: VISIT, source: "chat" }] });
    expect(r.confirm).toEqual([ASK]);
    expect(k.rows("stays").map((s) => [JSON.parse(s.who), s.from_date, s.to_date])).toEqual([[["Parents"], "2026-12-04", "2026-12-13"]]);
    expect(k.rows("people").map((p) => p.name)).not.toContain("my parents");
    expect(r.changed).toContain("Parents at home 4 Dec to 13 Dec");
    expect(r.message).toContain("Friday Breakfast: ");
    expect(r.message).not.toContain("like your");
    for (const date of ["2026-12-04", "2026-12-05"]) for (const slot of ["Breakfast", "Lunch", "Dinner"]) {
      const d = meal(k, date, slot);
      expect(d.people, `${date} ${slot}`).toContain("Parents");
      // Their own no-eggs holds by itself: an egg dish there is never theirs.
      for (const x of d.dishes.filter((y) => EGG.test(y.dish))) expect(x.not_for, `${date} ${slot} ${x.dish}`).toContain("Parents");
    }
    expect(meal(k, "2026-12-03", "Breakfast").people).not.toContain("Parents");
  });

  it("a feedback sent beside it (the run's two calls at once) never loses the held question or the lines it read", async () => {
    // The feedback's own update sorts slowly: it ends after the visit's update has held its question.
    const k = await run((text) => (text.includes("wednesday to saturday") ? 150 : 20));
    await Promise.all([k.op("feedback", { who: "Yogesh", words: SATURDAY }), k.op("update", { updates: [{ topic: "visit", who: "Parents", words: VISIT, source: "chat" }] })]);
    const st = updateState(getHouse(k.kit.db));
    expect(st.held?.map((h) => h.ask)).toEqual([ASK]);
    expect(st.read).toEqual(expect.arrayContaining(["u:parents my parents are coming next friday for like 10 days so from next friday onwards no eggs at all any meal youll need to swap out all the egg breakfasts",
      "u:yogesh wednesday to saturday all fine otherwise"]));
    expect(st.feedback_rounds).toBe(1);
  });
});

describe("feedback: every change in a message applied, an add keeps the meal, one message", () => {
  it("Tuesday lunch keeps its rice and moong dal and gets the paneer; Sunday's dosa swap too; one block, one link", async () => {
    const k = await run();
    const r = await k.op("feedback", { who: "Yogesh", words: FIRST });
    const tue = meal(k, "2026-12-01", "Lunch").dishes.map((x) => x.dish);
    expect(tue.slice(0, 2)).toEqual(["Steamed rice", "Moong dal"]);
    expect(tue).toHaveLength(3);
    expect(tue[2]).toMatch(/paneer/i);
    expect(meal(k, "2026-11-29", "Breakfast").dishes.map((x) => x.dish)).toEqual(["Dosa"]);
    expect(r.message).toBe(`Updated the plan:\nSunday Breakfast: Dosa\nTuesday Lunch: Steamed rice, Moong dal, ${tue[2]}\n\nThe whole week: [Week page](/a/t/?flock_scope=app#/week?week=2026-11-23)`);
    // No standing rule or own meal of Kritika's was made of a one-off add.
    expect(k.rows("rules").filter((x) => x.what === "require")).toEqual([]);
    expect(k.rows("slots").map((s) => s.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
  });

  it("Saturday's add (\"paneer or maybe a side of dal\", dal already there) gets the paneer, beside the visit said in the same message", async () => {
    const k = await run();
    const r = await k.op("feedback", { who: "Yogesh", words: SATURDAY });
    const sat = meal(k, "2026-12-05", "Lunch").dishes.map((x) => x.dish);
    expect(sat.slice(0, 2)).toEqual(["Steamed rice", "Moong dal"]);
    expect(sat[2]).toMatch(/paneer/i);
    expect(r.changed).toContain(`Saturday Lunch: Steamed rice, Moong dal, ${sat[2]}`);
    expect(r.message.match(/Updated the plan:/g)).toHaveLength(1);
    expect(r.message).not.toContain("\n\n\n");
  });

  it("an add or swap that names no planned meal is asked about, never dropped", async () => {
    const k = await run();
    FEEDBACK["add some curd to that one"] = [{ kind: "add", add: ["curd"], words: "add some curd to that one" }];
    const r = await k.op("feedback", { who: "Yogesh", words: "add some curd to that one" });
    expect(r.confirm).toEqual(["Which day and meal is that for: \"add some curd to that one\"?"]);
    expect(r.message).toBeUndefined();
  });
});

describe("a message with no change to the week plans nothing again", () => {
  /** The setup reader's write of Dinner's ways of being plated, as the run's did: its line in `changed`. */
  const dinner = (edit: (ts: NonNullable<ReturnType<typeof getSlot>>["templates"]) => NonNullable<ReturnType<typeof getSlot>>["templates"]) => (k: Awaited<ReturnType<typeof boot>>) => {
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "Dinner", templates: edit(getSlot(tx, "Dinner")!.templates) }, "t", ch));
    return ["Dinner: roti and sabzi (most days); or chapati and aloo gobi."];
  };
  const MILK = "we get country delight milk every morning, 1 litre";
  it("a way of plating only added (\"or chapati and aloo gobi\") leaves every dinner as planned (Shiva's run: every dinner re-listed)", async () => {
    const k = await run(undefined, dinner((ts) => [...ts!, { parts: [{ kind: "Roti", words: "chapati" }, { kind: "Sabzi", words: "aloo gobi", dish: "Aloo gobi" }], share: null, said: null }]));
    const r = await k.op("update", { chat: [{ id: "m1", who: "Yogesh", text: MILK }] });
    expect(r.meals).toBeUndefined();
    expect(r.message).toBeUndefined();
  });
  it("a way of plating taken away plans that meal's open days again", async () => {
    const k = await run(undefined, dinner((ts) => ts!.slice(0, 1)));
    const r = await k.op("update", { chat: [{ id: "m1", who: "Yogesh", text: "no paneer or dal with dinner, just roti sabzi" }] });
    expect(new Set(r.meals.map((m: { slot: string }) => m.slot))).toEqual(new Set(["Dinner"]));
  });
});
