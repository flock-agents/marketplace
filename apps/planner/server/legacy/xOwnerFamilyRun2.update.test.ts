// Live run x-owner-family, 27 Nov 20:15 (score/xOwnerFamilyRun2.fixture.ts): after the first plan, the family's feedback and the
// parents' visit, sent through feedback and update with a fake model answering the way the run's tool calls show the reads
// did. What went wrong: the visit was held for its question and lost when a feedback ran beside it (no stay was saved, so the
// parents were never at the table), "add some paneer or a side of curd" to Tuesday lunch replaced the meal, Saturday's add in
// the same message as the visit was dropped, and two changes came as two "Updated the plan" blocks.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import type { ModelRequest, ModelResult } from "./model";
import { listSlotDays } from "./slotStore";
import { readKeys, updateState } from "./updateState";
import { getHouse } from "./family";
import { loadRun2, loadRun2Plan, R2_HOUSEHOLD, R2_TODAY } from "./score/xOwnerFamilyRun2.fixture";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const VISIT = "my parents are coming next friday for like 10 days, so from next friday onwards no eggs at all, any meal, you'll need to swap out all the egg breakfasts";
const ASK = "Just to confirm, no eggs at all from next Friday for 10 days?";
const FIRST = "looks good so far. tuesday lunch yeah add some paneer or maybe a side of curd for kritika. and can we do dosa instead of uttapam on sunday? we do both but dosa is easier in the morning. rest looks fine";
const SATURDAY = "saturday lunch, yeah add some paneer or maybe a side of dal for that one too, same as tuesday. wednesday to saturday all fine otherwise";
const UNCLEAR = "add some curd to that one";
/** A paneer dish the meal can have, as the edit read picks one from the candidates it is given. */
const paneerOf = (u: any, slot: string): string => u.candidates[slot].map((c: { dish: string }) => c.dish).find((d: string) => /paneer/i.test(d));
/** A meal's plate as the edit read is shown it. */
const plateOf = (u: any, id: string): string[] => u.meals.find((m: { id: string }) => m.id === id).dishes;
/** The edit read, as the run's words hold them: an add is the meal's whole plate with the dish added. */
const FEEDBACK: Record<string, (u: any) => unknown> = {
  [FIRST]: (u) => ({ edits: [
    { meal: "2026-12-01|Lunch", dishes: [...plateOf(u, "2026-12-01|Lunch"), paneerOf(u, "Lunch")], why: "", words: "tuesday lunch yeah add some paneer or maybe a side of curd for kritika" },
    { meal: "2026-11-29|Breakfast", dishes: ["Dosa"], why: "", words: "can we do dosa instead of uttapam on sunday?" }],
  remember: [], no_change: [{ words: "looks good so far", reason: "" }, { words: "rest looks fine", reason: "" }] }),
  [SATURDAY]: (u) => ({ edits: [{ meal: "2026-12-05|Lunch", dishes: [...plateOf(u, "2026-12-05|Lunch"), paneerOf(u, "Lunch")], why: "",
    words: "saturday lunch, yeah add some paneer or maybe a side of dal for that one too, same as tuesday" }],
  remember: [{ words: "wednesday to saturday all fine otherwise" }], no_change: [] }),
  [UNCLEAR]: () => ({ edits: [], remember: [], no_change: [], question: "Which day and meal is that for?" }),
};

type Read = (user: any) => Record<string, unknown>;
/** The fake model by purpose; `slow`: how long the read of a line takes, by its words (a feedback's update runs beside the visit's);
 *  `more`: what else the read writes (a meal's plates changed). The visit's line is held for its must, its stay saved at once. */
function model(slow: (text: string) => number = () => 0, more: Read = () => ({})) {
  return async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    if (p.includes("plan feedback")) return ok(FEEDBACK[user.said]?.(user) ?? { edits: [], remember: [], no_change: [] });
    if (p === "update: read the new lines") {
      const lines: string[] = (user.new ?? []).filter((l: string) => !l.startsWith("Q:"));
      await wait(Math.max(0, ...lines.map(slow)));
      const visit = lines.findIndex((l) => l.includes("my parents are coming"));
      return ok({ ...more(user), ...(visit >= 0 ? { hold: [{ n: visit, why: "must", ask: ASK }],
        stays: [{ who: ["Parents"], from: "2026-12-04", to: "2026-12-13", quote: "my parents are coming next friday for like 10 days" }] } : {}) });
    }
    if (p.includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, t === "egg" && /egg|omelet/i.test(d)]))])));
    if (p.includes("calendar")) return ok({ changes: [] });
    if (p.includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: { slot: string; name: string }) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return { ok: false, code: "unavailable", message: `no fake for ${p}` };
  };
}
/** The run after its first plans: its setup, and the week its plan messages showed. */
async function run(slow?: (text: string) => number, more?: Read) {
  const k = await boot({ model: model(slow, more), now: () => R2_TODAY, household: async () => R2_HOUSEHOLD });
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
    expect([...readKeys(st)]).toEqual(expect.arrayContaining(["u:parents my parents are coming next friday for like 10 days so from next friday onwards no eggs at all any meal youll need to swap out all the egg breakfasts",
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
    expect(r.message).toStartWith(`Updated the plan:\nSunday Breakfast: Dosa\nTuesday Lunch: Steamed rice, Moong dal, ${tue[2]}\n`);
    expect(r.message).toEndWith("The whole week: [Week page](/a/t/?flock_scope=app#/week?week=2026-11-23)");
    // Another meal of Tuesday the paneer made a repeat is planned again and said in the same block (exp.5: re-scored, repaired).
    const dinner = meal(k, "2026-12-01", "Dinner").dishes.map((x) => x.dish);
    expect(dinner.filter((x) => /paneer/i.test(x))).toEqual([]);
    for (const line of r.message.split("\n").filter((l: string) => /^\w+day \w+: /.test(l))) expect(line).toMatch(/^(Sunday Breakfast|Tuesday Lunch|Tuesday Dinner): /);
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
    const before = listSlotDays(k.kit.db, { from: "2026-11-29" }).map((d) => d.dishes.map((x) => x.dish).join(", "));
    const r = await k.op("feedback", { who: "Yogesh", words: UNCLEAR });
    expect(r.message.split("\n").filter((l: string) => l.endsWith("?"))).toEqual(["Which day and meal is that for?"]);
    expect(listSlotDays(k.kit.db, { from: "2026-11-29" }).map((d) => d.dishes.map((x) => x.dish).join(", "))).toEqual(before);
  });
});

describe("a message with no change to the week plans nothing again", () => {
  const MILK = "we get country delight milk every morning, 1 litre";
  const dinnerPlates = (u: any): number => u.saved.meals.find((m: any) => m.name === "Dinner").plates.length;
  it("a way of plating only added (\"or chapati and aloo gobi\") leaves every dinner as planned (Shiva's run: every dinner re-listed)", async () => {
    const k = await run(undefined, () => ({ plates: [{ op: "add", meal: "Dinner", parts: [{ kind: "Roti", words: "chapati" }, { kind: "Sabzi", words: "aloo gobi", dishes: ["Aloo gobi"] }], quote: "or chapati and aloo gobi" }] }));
    const r = await k.op("update", { chat: [{ id: "m1", who: "Yogesh", text: `${MILK}, or chapati and aloo gobi at dinner` }] });
    expect(r.meals).toBeUndefined();
    expect(r.message).toBeUndefined();
  });
  it("a way of plating taken away plans that meal's open days again", async () => {
    const k = await run(undefined, (u) => ({ plates: Array.from({ length: dinnerPlates(u) - 1 }, (_, i) => ({ op: "remove", meal: "Dinner", n: i + 2, quote: "just roti sabzi" })) }));
    const r = await k.op("update", { chat: [{ id: "m1", who: "Yogesh", text: "no paneer or dal with dinner, just roti sabzi" }] });
    expect(new Set(r.meals.map((m: { slot: string }) => m.slot))).toEqual(new Set(["Dinner"]));
  });
});
