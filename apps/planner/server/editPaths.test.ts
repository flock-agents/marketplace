// The family's edits of planned meals (update.ts: day plates, swaps, adds, "too much work"), round 16: a person's own dish stays
// theirs, a dish named stays that dish, one rice or bread per plate, a swap of a dish not on the meal is that person's plate or
// asked, a meal said to be too much work gets a lighter plate in the same reply, and the update after a feedback leaves what the
// feedback did. A generic home: its people and dishes are this file's own.
import { afterEach, describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import type { ModelRequest, ModelResult } from "./model";
import { commit, listSlotDays, upsertLibrary, upsertSlot, type SlotDay } from "./slotStore";
import { fixtureWrite, saveRefusals, clearSaveRefusals } from "./route/savePoint";
import { dayPlateDishes, lighterPlate, mealForRead, personNamed, setOwnPlate, swapPlate, withStaple } from "./update";
import { changeMessage } from "./messages";

const WED = "2026-12-02", THU = "2026-12-03";
const PEOPLE = ["Mira", "Arun", "Tara"];
type Dish = { dish: string; for_people?: string[]; not_for?: string[] };
/** What the fake model answers: each read by its purpose. */
const answers: { feedback: unknown[]; read: unknown } = { feedback: [], read: {} };
async function model(req: ModelRequest): Promise<ModelResult> {
  const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
  const p = req.purpose ?? "", user = JSON.parse(req.user);
  if (p.includes("plan feedback")) return ok({ items: answers.feedback });
  if (p === "update: read the new lines") return ok(answers.read);
  if (p.includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
  if (p.includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: { slot: string; name: string }) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
  return ok({});
}
afterEach(() => { answers.feedback = []; answers.read = {}; clearSaveRefusals(); });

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

describe("a swap as the family said it", () => {
  it("the dish they name is that dish (\"brinjal sabzi\" is never their bhindi), unless a hard rule forbids it", async () => {
    const { k, put } = await home();
    const day = put(WED, "Dinner", [{ dish: "Roti" }, { dish: "Aloo bhaji" }]);
    expect(swapPlate(k.kit.db, day, "Aloo bhaji", ["brinjal sabzi"], [])).toEqual(["Roti", "Brinjal sabzi"]);
    expect(swapPlate(k.kit.db, day, "Aloo bhaji", ["usual sabji"], [])).not.toContain("Usual sabji");
  });
  it("\"rajma chawal\" is rajma with the meal's own rice; \"rice\" keeps the plate's Steamed rice; own dishes stay theirs", async () => {
    const { k, put } = await home();
    const dinner = put(WED, "Dinner", [{ dish: "Steamed rice" }, { dish: "Methi matar malai" }, { dish: "Curd rice", for_people: ["Tara"] }]);
    expect(swapPlate(k.kit.db, dinner, "Methi matar malai", ["Rajma chawal"], [])).toEqual(["Rajma", "Steamed rice", "Curd rice"]);
    const lunch = put(WED, "Lunch", [{ dish: "Steamed rice" }, { dish: "Mixed vegetable sambar" }, { dish: "Aloo gobi" }, { dish: "Curd" }]);
    expect(swapPlate(k.kit.db, lunch, "Steamed rice", ["Rice", "Sambar", "Sabji", "Curd"], [])).toEqual(["Steamed rice", "Mixed vegetable sambar", "Aloo gobi", "Curd"]);
  });
  it("withStaple splits a dish said with its rice only when the catalog says both", () => {
    expect(withStaple("rajma chawal")).toEqual(["Rajma", "chawal"]);
    expect(withStaple("Curd rice")).toEqual(["Curd rice"]);
    expect(withStaple("Oats porridge")).toEqual(["Oats porridge"]);
  });
  it("a dish not on the meal, said with a person's name, is that person's own plate; the others' meal is as it was", async () => {
    const { k, put, at, plate, feedback } = await home();
    put(WED, "Breakfast", [{ dish: "Uttapam" }]);
    const words = "the bread omelette for Arun is a bit heavy, maybe just the eggs with roti";
    expect(personNamed(k.kit.db, at(WED, "Breakfast"), { words })).toBe("Arun");
    answers.feedback = [{ kind: "swap", date: WED, slot: "Breakfast", dish: "Bread omelette", to: ["eggs", "roti"], words }];
    const r = await feedback(words);
    const now = plate(at(WED, "Breakfast"));
    expect(now[0]).toBe("Uttapam -Arun");
    expect(now.slice(1).every((x) => x.endsWith("(Arun)"))).toBe(true);
    expect(now).toHaveLength(3);
    expect(r.message).toMatch(/Wednesday Breakfast: Uttapam\. Arun: /);
    expect(saveRefusals()).toEqual([]);
  });
  it("a dish not on the meal with no person named and none of its kind there is asked about, nothing added to everyone", async () => {
    const { put, at, plate, feedback } = await home();
    put(WED, "Breakfast", [{ dish: "Uttapam" }]);
    answers.feedback = [{ kind: "swap", date: WED, slot: "Breakfast", dish: "Bread omelette", to: ["eggs", "roti"], words: "the bread omelette is heavy, eggs with roti" }];
    const r = await feedback("the bread omelette is heavy, eggs with roti");
    expect(plate(at(WED, "Breakfast"))).toEqual(["Uttapam"]);
    expect(r.confirm.join(" ")).toMatch(/can't find bread omelette on Wednesday breakfast/);
    expect(r.confirm.join(" ")).not.toMatch(/which day and meal/i);
  });
  it("a swap asked for a meal already as asked is shown as it is, never \"couldn't change it\"", async () => {
    const { put, feedback } = await home();
    put(WED, "Lunch", [{ dish: "Steamed rice" }, { dish: "Mixed vegetable sambar" }, { dish: "Aloo gobi" }, { dish: "Curd" }]);
    answers.feedback = [{ kind: "swap", date: WED, slot: "Lunch", dish: "Steamed rice", to: ["rice", "sambar", "sabji", "curd"], words: "wednesday lunch back to rice, sambar, sabji and curd" }];
    const r = await feedback("wednesday lunch back to rice, sambar, sabji and curd");
    expect(r.message).toContain("That's in the plan already:\nWednesday Lunch: Steamed rice, Mixed vegetable sambar, Aloo gobi, Curd");
    expect(r.confirm.join(" ")).not.toMatch(/couldn't change/);
  });
});

describe("\"too much work\" said of a meal: a lighter plate in the same reply", () => {
  it("its own dishes first: less one of its curries or vegetables, the rice kept", async () => {
    const { k, put } = await home();
    const lunch = put(WED, "Lunch", [{ dish: "Steamed rice" }, { dish: "Mixed vegetable sambar" }, { dish: "Bhindi sabzi" }, { dish: "Curd" }]);
    expect(lighterPlate(k.kit.db, lunch)).toEqual(["Steamed rice", "Mixed vegetable sambar", "Curd"]);
  });
  it("else one of the meal's own ways with fewer dishes; a one-dish meal has nothing lighter", async () => {
    const { k, put } = await home();
    expect(lighterPlate(k.kit.db, put(WED, "Breakfast", [{ dish: "Roti" }, { dish: "Cabbage sabzi" }]))).toEqual(["Uttapam"]);
    expect(lighterPlate(k.kit.db, put(THU, "Breakfast", [{ dish: "Uttapam" }]))).toBeNull();
  });
  it("the reply carries the lighter plate and says it; nothing lighter is asked, never \"couldn't change it yet\"", async () => {
    const { put, at, plate, feedback } = await home();
    put(WED, "Lunch", [{ dish: "Steamed rice" }, { dish: "Mixed vegetable sambar" }, { dish: "Bhindi sabzi" }, { dish: "Curd" }]);
    put(THU, "Breakfast", [{ dish: "Uttapam" }]);
    answers.feedback = [{ kind: "style", style: "too_much_work", date: WED, slot: "Lunch", words: "wednesday lunch is a lot of work" },
      { kind: "style", style: "too_much_work", date: THU, slot: "Breakfast", words: "thursday breakfast is a lot of work too" }];
    const r = await feedback("wednesday lunch is a lot of work, thursday breakfast too");
    expect(plate(at(WED, "Lunch"))).toEqual(["Steamed rice", "Mixed vegetable sambar", "Curd"]);
    expect(r.message).toContain("Wednesday Lunch: Steamed rice, Mixed vegetable sambar, Curd");
    expect(r.confirm.join(" ")).toMatch(/Thursday breakfast is just uttapam already/);
    expect(r.confirm.join(" ")).not.toMatch(/couldn't change|which day and meal/i);
  });
});

describe("own plates are checked before they are saved", () => {
  it("a plate giving someone two of a kind is asked about, never saved", async () => {
    const { k, put, at, plate } = await home();
    const day = put(WED, "Breakfast", [{ dish: "Chapati" }, { dish: "Cabbage sabzi" }]);
    const r = setOwnPlate({ db: k.kit.db, emit: k.kit.emitChange }, day, { who: ["Arun"], out: null }, ["phulka", "chapati"], "t");
    expect("why" in r ? r.why : plate(r.day)).toMatch(/couldn't set that for Arun's breakfast on Wednesday/);
    expect(plate(at(WED, "Breakfast"))).toEqual(["Chapati", "Cabbage sabzi"]);
  });
});

describe("the update after a feedback turn leaves what the feedback did", () => {
  it("the same words' day plate for a meal the feedback changed is not set again", async () => {
    const { k, put, at, plate, feedback } = await home();
    put(WED, "Lunch", [{ dish: "Steamed rice" }, { dish: "Mixed vegetable sambar" }, { dish: "Bhindi sabzi" }, { dish: "Curd" }]);
    const words = "wednesday lunch is a lot of work, maybe skip the bhindi";
    answers.feedback = [{ kind: "style", style: "too_much_work", date: WED, slot: "Lunch", words }];
    await feedback(words);
    const after = plate(at(WED, "Lunch"));
    answers.read = { day_plates: [{ date: WED, meal: "Lunch", dishes: ["Steamed rice", "Mixed vegetable sambar", "Curd", "Rice"], quote: "maybe skip the bhindi" }] };
    const u = (await k.owner("POST", "/api/setup/update", { chat: [{ id: "m1", who: "Mira", text: words }] })).body;
    expect(plate(at(WED, "Lunch"))).toEqual(after);
    expect(u.message ?? "").not.toContain("Wednesday Lunch");
  });
});

describe("a message of meals asked for as they are", () => {
  it("is not said as updated", () => {
    const meal = { label: "Monday Lunch", skip: null, note: "Already like this", dishes: [{ name: "Rice", note: null }] };
    expect(changeMessage({ meals: [meal], unmet: [], new_dishes: [], link: "/w" }).split("\n").slice(0, 2)).toEqual(["That's in the plan already:", "Monday Lunch: Rice"]);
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
