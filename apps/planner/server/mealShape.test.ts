// A meal's plate as the family said it (Shiva's family, 29 Nov run): the plates their words saved, made right. A1, A6, B1, C1.
import { describe, expect, it } from "bun:test";
import { occasional, planDayOnly, wholePlates, withCompanions } from "./mealRead";
import { addonShare } from "./fillWeek";
import type { MealTemplate } from "./kinds";

const kinds = (ts: MealTemplate[]) => ts.map((t) => t.parts.map((p) => ("kind" in p ? p.kind : "?")));

describe("several whole dishes on one saved plate are the meal's choices (B1)", () => {
  it("\"idli with sambar, or dosa with a sabji, sometimes upma, poha also works\": one tiffin a day, never six dishes", () => {
    // As the run saved Agastya's school tiffin.
    const glued: MealTemplate = { parts: [{ kind: "Poha", words: "poha", dish: "Poha" }, { kind: "Idli", words: "idli", dish: "Idli" }, { kind: "Rice curry", words: "sambar" },
      { kind: "Dosa", words: "dosa", dish: "Plain dosa" }, { kind: "Upma", words: "upma", dish: "Upma" }, { kind: "Sabzi", words: "sabji" }, { kind: "Idli", words: "idli" }],
      share: null, said: "poha also works", days: ["Mon", "Tue", "Wed", "Thu", "Fri"] };
    const out = wholePlates([glued]);
    expect(kinds(out)).toEqual([["Poha"], ["Idli"], ["Dosa"], ["Upma"]]);
    for (const t of out) expect(t.days).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri"]);
  });
  it("one whole dish with its curries, or a thali of bread, dal and sabzi, stays one plate", () => {
    const thali: MealTemplate = { parts: [{ kind: "Roti", words: "chapati" }, { kind: "Dal", words: "dal" }, { kind: "Sabzi", words: "sabji" }] };
    const dosa: MealTemplate = { parts: [{ kind: "Dosa", words: "dosa" }, { kind: "Rice curry", words: "sambar" }] };
    expect(wholePlates([thali, dosa])).toEqual([thali, dosa]);
  });
});

describe("a whole dish said once with what goes with it has it each time at that meal (A6)", () => {
  const lunch: MealTemplate[] = [
    { parts: [{ kind: "Rice", words: "rice" }, { kind: "Rice curry", sub: "Sambar", words: "sambar" }, { kind: "Sabzi", words: "sabji" }, { kind: "Curd", words: "curd" }], share: "usually" },
    { parts: [{ kind: "Flavoured rice", words: "capsicum rice", dish: "Capsicum rice" }] },
    { parts: [{ kind: "Flavoured rice", words: "lemon rice", dish: "Lemon rice" }, { kind: "Sabzi", words: "a sabji" }, { kind: "Curd", words: "some curd" }],
      said: "when we have that it's usually like a quick lunch thing, we'd have like a sabji on the side, maybe some curd" },
  ];
  it("capsicum rice alone takes the sabji and curd said with lemon rice; the usual rice plate is as it was", () => {
    const out = withCompanions(lunch);
    expect(kinds(out)).toEqual([["Rice", "Rice curry", "Sabzi", "Curd"], ["Flavoured rice", "Sabzi", "Curd"], ["Flavoured rice", "Sabzi", "Curd"]]);
    expect(out[1].parts[0]).toMatchObject({ dish: "Capsicum rice" });
  });
  it("a whole dish never said with anything stays by itself (pasta is pasta)", () => {
    const pasta: MealTemplate = { parts: [{ kind: "Pasta", words: "pasta" }] };
    expect(withCompanions([pasta, lunch[0]])).toEqual([pasta, lunch[0]]);
  });
});

describe("a plate said of a planned day is the meal's plate (A1)", () => {
  it("\"Friday dinner still looks off ... just do one dal with chapati and a sabji\": every dinner's plate, not Friday's", () => {
    const fri: MealTemplate = { parts: [{ kind: "Roti", words: "chapati" }, { kind: "Dal", words: "one dal" }, { kind: "Sabzi", words: "a sabji" }],
      said: "Friday dinner still looks off - you've got like three dals in there, that's too many dishes for one meal, just do one dal with chapati and a sabji, keep it simple like the rest of the week", days: ["Fri"] };
    expect(planDayOnly(fri).days).toBeUndefined();
  });
  it("a change asked of one planned day stays that day's (round 10: \"friday dinner ... can we add some paneer for her\")", () => {
    const fri: MealTemplate = { parts: [{ kind: "Dal", words: "toor dal" }, { kind: "Sabzi", words: "gajar matar" }, { kind: "Gravy", sub: "Paneer", words: "some paneer" }],
      said: "friday dinner has toor dal and gajar matar, that's quite light for evani, can we add some paneer or maybe an egg curry for her?", days: ["Fri"] };
    expect(planDayOnly(fri).days).toEqual(["Fri"]);
  });
  it("words that keep a plate to its days for good keep them", () => {
    const sun: MealTemplate = { parts: [{ kind: "Puri", words: "puri" }], said: "on Sundays we have puri bhaji", days: ["Sun"] };
    expect(planDayOnly(sun).days).toEqual(["Sun"]);
    expect(planDayOnly({ ...sun, said: "every Sunday puri" }).days).toEqual(["Sun"]);
  });
});

describe("now and then is never every day (C1)", () => {
  it("\"we usually give him curd rice when he's tired\" is some days; a plain usually stays", () => {
    expect(occasional("usually", "we usually give him curd rice when he's tired")).toBe("sometimes");
    expect(occasional("usually", "Appa had ragi dosa a couple of times")).toBe("sometimes");
    expect(occasional("usually", "dinners were chapati with dal, the usual stuff")).toBe("usually");
  });
  it("an add-on said only now and then is planned on its share of the days; one had usually, every day", () => {
    const curdRice: MealTemplate = { parts: [{ kind: "Flavoured rice", words: "curd rice" }], share: "sometimes" };
    expect(addonShare({ kind: "addon" }, [curdRice], 7)).toBe(2);
    expect(addonShare({ kind: "addon" }, [{ ...curdRice, share: "usually" }], 7)).toBeNull();
    expect(addonShare({ kind: "main" }, [curdRice], 7)).toBeNull();
  });
});

describe("feedback re-plans only the meals it is about (A7)", () => {
  it("a lunch of rice, sambar, thoran and curd is one of lunch's plates still, so a new plate for lemon rice leaves it; a lemon rice alone is not", async () => {
    const { plateHolds } = await import("./update");
    const { matchDish } = await import("./kinds");
    const kindOf = (d: string) => { const m = matchDish(d); return { kind: m?.kind ?? null, sub: m?.sub ?? null }; };
    const usual: MealTemplate = { parts: [{ kind: "Rice", words: "rice" }, { kind: "Rice curry", sub: "Sambar", words: "sambar" }, { kind: "Sabzi", words: "sabji" }, { kind: "Curd", words: "curd" }] };
    const lemon: MealTemplate = { parts: [{ kind: "Flavoured rice", words: "lemon rice" }, { kind: "Sabzi", words: "a sabji" }, { kind: "Curd", words: "curd" }] };
    expect(plateHolds(["Rice", "Mixed vegetable sambar", "Cabbage thoran", "Curd"], usual, kindOf)).toBe(true);
    expect([usual, lemon].some((t) => plateHolds(["Lemon rice"], t, kindOf))).toBe(false);
    expect(plateHolds(["Lemon rice", "Jeera aloo", "Curd"], lemon, kindOf)).toBe(true);
  });
});

describe("a filled plate is kept to the meal's plates (A5, B1)", async () => {
  const { withinPlate } = await import("./fillWeek");
  const { matchDish } = await import("./kinds");
  const placeOf = (n: string) => { const m = matchDish(n); return m ? { kind: m.kind, sub: m.sub, item: m.item } : null; };
  const fd = (name: string, more: Partial<{ not_for: string[]; for_people: string[] }> = {}) => ({ name, new: false, not_for: [], note: null, for_people: [], linked: false, ...more });
  const dinner = { kind: "main" as const, templates: [{ parts: [{ kind: "Roti", words: "chapati" }, { kind: "Dal", words: "one dal" }, { kind: "Sabzi", words: "a sabji" }] }] as MealTemplate[] };
  it("Sunday dinner of tamarind rice, two dals, bhindi and chapati: one whole dish and one dal", () => {
    const out = withinPlate(["Chapati", "Mixed dal", "Palak dal", "Bhindi sabzi"].map((n) => fd(n)), dinner, placeOf);
    expect(out.map((x) => x.name)).toEqual(["Chapati", "Mixed dal", "Bhindi sabzi"]);
  });
  it("a dish someone cannot eat keeps their own beside it", () => {
    const out = withinPlate([fd("Rice"), fd("Rohu curry", { not_for: ["Nani"] }), fd("Toor dal"), fd("Moong dal")], { kind: "main", templates: [{ parts: [{ kind: "Rice", words: "rice" }, { kind: "Dal", words: "dal" }] }] }, (n) => (n === "Rohu curry" ? { kind: "Fish & seafood", sub: null, item: null } : placeOf(n)));
    expect(out.map((x) => x.name)).toEqual(["Rice", "Rohu curry", "Toor dal", "Moong dal"]);
  });
  it("Thursday's school tiffin: one dish and at most one beside it, never six", () => {
    const tiffin = { kind: "custom" as const, templates: [{ parts: [{ kind: "Idli", words: "idli" }, { kind: "Rice curry", words: "sambar" }] }, { parts: [{ kind: "Poha", words: "poha" }] }] as MealTemplate[] };
    const out = withinPlate(["Batata poha", "Idli", "Kollu rasam", "Plain dosa", "Rava upma", "Beetroot poriyal"].map((n) => fd(n)), tiffin, placeOf);
    expect(out.length).toBeLessThanOrEqual(2);
    expect(out.filter((x) => ["Batata poha", "Idli", "Plain dosa", "Rava upma"].includes(x.name))).toHaveLength(1);
  });
});
