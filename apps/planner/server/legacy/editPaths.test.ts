// The family's edits of planned meals (update.ts day plates, the feedback edit read), round 16: a person's own dish stays
// theirs, a dish named stays that dish, one rice or bread per plate, a dish for one person is that person's own plate, a meal
// asked for as it is shown as it is, and the update after a feedback leaves what the feedback did. A generic home: its people
// and dishes are this file's own.
import { afterEach, describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import type { ModelRequest, ModelResult } from "./model";
import { commit, listSlotDays, upsertLibrary, upsertSlot, type SlotDay } from "./slotStore";
import { fixtureWrite, saveRefusals, clearSaveRefusals } from "./route/savePoint";
import { dayPlateDishes, mealForRead, withStaple } from "./update";
import { replyMessage } from "./messages";

const WED = "2026-12-02";
const PEOPLE = ["Mira", "Arun", "Tara"];
type Dish = { dish: string; for_people?: string[]; not_for?: string[] };
/** What the fake model answers: each read by its purpose. */
const answers: { feedback: unknown; read: unknown } = { feedback: {}, read: {} };
async function model(req: ModelRequest): Promise<ModelResult> {
  const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
  const p = req.purpose ?? "", user = JSON.parse(req.user);
  if (p.includes("plan feedback")) return ok(answers.feedback);
  if (p === "update: read the new lines") return ok(answers.read);
  if (p.includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
  if (p.includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: { slot: string; name: string }) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
  return ok({});
}
afterEach(() => { answers.feedback = {}; answers.read = {}; clearSaveRefusals(); });

async function home() {
  const k = await boot({ now: () => new Date(2026, 11, 1, 10), model });
  for (const name of PEOPLE) await k.op("set_person", { name, group: "adult" });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, usual_people: PEOPLE, templates: [{ parts: [{ kind: "Roti" }, { kind: "Sabzi", sub: "Sabzi" }] }, { parts: [{ kind: "Dosa", dish: "Uttapam" }] }] }, "t", ch);
    upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, usual_people: PEOPLE, templates: [{ parts: [{ kind: "Rice" }, { kind: "Rice curry", sub: "Sambar" }, { kind: "Sabzi", sub: "Sabzi" }, { kind: "Curd" }] }, { parts: [{ kind: "Rice" }, { kind: "Dal", sub: "Rajma/Chole", dish: "Rajma" }] }] }, "t", ch);
    upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, usual_people: PEOPLE }, "t", ch);
    for (const [name, slot, kind, sub] of [["Bhindi sabzi", "Lunch", "Sabzi", "Sabzi"], ["Aloo gobi", "Lunch", "Sabzi", "Sabzi"], ["Bhindi", "Dinner", "Sabzi", "Sabzi"], ["Cabbage sabzi", "Dinner", "Sabzi", "Sabzi"],
      ["Cabbage sabzi", "Breakfast", "Sabzi", "Sabzi"], ["Mixed vegetable sambar", "Lunch", "Rice curry", "Sambar"]] as const) upsertLibrary(tx, { name, slot, kind, sub }, "t", ch);
  });
  const put = (date: string, slot: string, dishes: Dish[]): SlotDay => commit(k.kit.db, k.kit.emitChange, (tx, ch) =>
    fixtureWrite.saveSlotDay(tx, { date, slot, people: PEOPLE, dishes: dishes.map((d) => ({ dish: d.dish, for_people: d.for_people ?? [], not_for: d.not_for ?? [] })) }, "t", ch));
  const at = (date: string, slot: string) => listSlotDays(k.kit.db, { from: date, to: date }).find((d) => d.slot === slot)!;
  const plate = (d: SlotDay) => d.dishes.map((x) => `${x.dish}${x.for_people.length ? ` (${x.for_people.join("+")})` : ""}${x.not_for.length ? ` -${x.not_for.join("+")}` : ""}`);
  const feedback = (words: string) => k.owner("POST", "/api/setup/feedback", { words, who: "Mira" }).then((r) => r.body);
  return { k, put, at, plate, feedback };
}

describe("a plate asked for a planned day (day_plates)", () => {
  it("a person's own dish the read listed beside the meal stays theirs, never also everyone's (\"Dosa, Oats porridge. Arun: oats\")", async () => {
    const { k, put } = await home();
    const day = put(WED, "Breakfast", [{ dish: "Idli", not_for: ["Arun"] }, { dish: "Oats", for_people: ["Arun"] }]);
    expect(dayPlateDishes(k.kit.db, day, ["Dosa", "Oats"], [])).toEqual(["Dosa", "Oats"]);
  });
  it("a dish named whole stays that dish (curd rice is Curd rice), and a plate holds one rice", async () => {
    const { k, put } = await home();
    const lunch = put(WED, "Lunch", [{ dish: "Steamed rice" }, { dish: "Mixed vegetable sambar" }, { dish: "Bhindi sabzi" }, { dish: "Curd" }]);
    expect(dayPlateDishes(k.kit.db, lunch, ["Steamed rice", "Mixed vegetable sambar", "Curd", "Curd rice"], [])).toEqual(["Steamed rice", "Mixed vegetable sambar", "Curd", "Curd rice"]);
    expect(dayPlateDishes(k.kit.db, lunch, ["Rajma", "Chawal", "Rice"], [])).toEqual(["Rajma", "Steamed rice"]);
    expect(dayPlateDishes(k.kit.db, lunch, ["Rajma chawal"], [])).toEqual(["Rajma", "Steamed rice"]);
  });
  it("the read sees each meal's dishes for everyone apart from each person's own", async () => {
    const { put } = await home();
    const day = put(WED, "Dinner", [{ dish: "Chapati" }, { dish: "Bhindi" }, { dish: "Curd rice", for_people: ["Tara"] }]);
    expect(mealForRead(day)).toEqual({ dishes: ["Chapati", "Bhindi"], own: { Tara: ["Curd rice"] } });
  });
});

describe("a change as the family said it", () => {
  it("withStaple splits a dish said with its rice only when the catalog says both", () => {
    expect(withStaple("rajma chawal")).toEqual(["Rajma", "chawal"]);
    expect(withStaple("Curd rice")).toEqual(["Curd rice"]);
    expect(withStaple("Oats porridge")).toEqual(["Oats porridge"]);
  });
  it("dishes for one person are that person's own plate; the others' meal is as it was", async () => {
    const { put, at, plate, feedback } = await home();
    put(WED, "Breakfast", [{ dish: "Uttapam" }]);
    const words = "the bread omelette for Arun is a bit heavy, maybe just the eggs with roti";
    answers.feedback = { edits: [{ meal: `${WED}|Breakfast`, dishes: ["Uttapam"], own: [{ who: "Arun", dishes: ["Eggs", "Roti"] }], why: "", words }], remember: [], no_change: [] };
    const r = await feedback(words);
    const now = plate(at(WED, "Breakfast"));
    expect(now[0]).toBe("Uttapam");
    expect(now.slice(1).sort()).toEqual(["Eggs (Arun)", "Roti (Arun)"]);
    expect(r.message).toMatch(/Wednesday Breakfast: Uttapam\. Arun: /);
    expect(saveRefusals()).toEqual([]);
  });
  it("a meal asked for as it already is: its plate shown, never \"updated\" or \"couldn't change it\"", async () => {
    const { put, feedback } = await home();
    put(WED, "Lunch", [{ dish: "Steamed rice" }, { dish: "Mixed vegetable sambar" }, { dish: "Aloo gobi" }, { dish: "Curd" }]);
    answers.feedback = { edits: [{ meal: `${WED}|Lunch`, dishes: ["Steamed rice", "Mixed vegetable sambar", "Aloo gobi", "Curd"], why: "", words: "wednesday lunch back to rice, sambar, sabji and curd" }], remember: [], no_change: [] };
    const r = await feedback("wednesday lunch back to rice, sambar, sabji and curd");
    expect(r.message).toContain("Wednesday Lunch: Steamed rice, Mixed vegetable sambar, Aloo gobi, Curd");
    expect(r.message).not.toMatch(/Updated the plan|already/i);
    expect(r.confirm.join(" ")).not.toMatch(/couldn't change/);
  });
});

describe("the update after a feedback turn leaves what the feedback did", () => {
  it("the same words' day plate for a meal the feedback changed is not set again", async () => {
    const { k, put, at, plate, feedback } = await home();
    put(WED, "Lunch", [{ dish: "Steamed rice" }, { dish: "Mixed vegetable sambar" }, { dish: "Bhindi sabzi" }, { dish: "Curd" }]);
    const words = "wednesday lunch is a lot of work, maybe skip the bhindi";
    answers.feedback = { edits: [{ meal: `${WED}|Lunch`, dishes: ["Steamed rice", "Mixed vegetable sambar", "Curd"], why: "", words }], remember: [], no_change: [] };
    await feedback(words);
    const after = plate(at(WED, "Lunch"));
    answers.read = { day_plates: [{ date: WED, meal: "Lunch", dishes: ["Steamed rice", "Mixed vegetable sambar", "Curd", "Rice"], quote: "maybe skip the bhindi" }] };
    const u = (await k.owner("POST", "/api/setup/update", { chat: [{ id: "m1", who: "Mira", text: words }] })).body;
    expect(plate(at(WED, "Lunch"))).toEqual(after);
    expect(u.message ?? "").not.toContain("Wednesday Lunch");
  });
});

describe("a change's message with points said", () => {
  it("the changed meals, then one line a point, then the Week page", () => {
    const meal = { label: "Monday Lunch", skip: null, dishes: [{ name: "Rice", note: null }] };
    expect(replyMessage({ kind: "change", text: { meals: [meal], unmet: [], new_dishes: [], link: "/w", points: ["Dosa stays on Tuesday"] } }).split("\n"))
      .toEqual(["Updated the plan:", "Monday Lunch: Rice", "", "Dosa stays on Tuesday", "", "The whole week: [Week page](/w)"]);
  });
});

describe("a day plate holds only what they asked", () => {
  it("a dish neither on the meal nor in their words, eaten at another meal that day, is left out", async () => {
    const { k, put } = await home();
    put(WED, "Dinner", [{ dish: "Chapati" }, { dish: "Bhindi" }, { dish: "Curd rice", for_people: ["Tara"] }]);
    const lunch = put(WED, "Lunch", [{ dish: "Steamed rice" }, { dish: "Mixed vegetable sambar" }, { dish: "Bhindi sabzi" }, { dish: "Curd" }]);
    expect(dayPlateDishes(k.kit.db, lunch, ["Steamed rice", "Mixed vegetable sambar", "Curd", "Curd rice"], [], "maybe skip the bhindi")).toEqual(["Steamed rice", "Mixed vegetable sambar", "Curd"]);
    expect(dayPlateDishes(k.kit.db, lunch, ["Steamed rice", "Curd rice"], [], "curd rice at lunch")).toEqual(["Steamed rice", "Curd rice"]);
  });
});
