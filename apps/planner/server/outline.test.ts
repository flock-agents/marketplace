// The outline the family sees before the first plan (spec 2026-11-29 "The flow" step 6): the saved meals read back in their
// shape, in the family's words, short enough for one WhatsApp message. Pure, no model. The first fixture is the owner's house
// as it should be saved after the staging run of 29 Nov (turns.txt): what they said, not what the app saved then.
import { describe, expect, it } from "bun:test";
import { outlineMessage, outlineText, OUTLINE_ASK, OUTLINE_UPDATED_ASK, type OutlineInput, type OutlineSlot, type OutlineDish, type OutlineRule } from "./outline";
import { boot } from "./testkit";

const ALL = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const slot = (over: Partial<OutlineSlot> & { name: string }): OutlineSlot => ({ kind: "main", addon_of: null, usual_people: [], days: [...ALL], skip_days: [], templates: null, ...over });
const dish = (slot: string, name: string, kind: string | null = null, sub: string | null = null): OutlineDish => ({ slot, name, kind, sub });
const rule = (over: Partial<OutlineRule> & { what: OutlineRule["what"] }): OutlineRule => ({ who: null, slots: null, days: null, items: null, to: null, frequency: null,
  per_meal: null, fasting_food: null, quote: "", targets: null, gives: null, ...over });
const one = (item: string) => ({ parts: [{ items: [item] }] });

/** The owner's house (Shiva, Ankita, Agastya, dad), as they told it on 29 Nov. */
const OWNER: OutlineInput = {
  slots: [
    slot({ name: "Breakfast", templates: ["Idli", "Dosa", "Poha", "Pongal", "Upma"].map(one) }),
    slot({ name: "Agastya's breakfast box", kind: "custom", usual_people: ["Agastya"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"],
      templates: [{ parts: [{ from: "Breakfast" }, { items: ["Fruit"] }, { items: ["Soaked almonds"] }] }] }),
    slot({ name: "Lunch", templates: [{ parts: [{ kind: "Rice", words: "rice" }, { kind: "Gravy", words: "one gravy" }, { kind: "Sabzi", sub: "Dry", words: "one dry sabzi" }] }] }),
    slot({ name: "Agastya's lunch box", kind: "custom", usual_people: ["Agastya"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"],
      templates: [{ parts: [{ items: ["Plain paratha"] }, { from: "Lunch", kind: "Sabzi" }] }] }),
    slot({ name: "Dinner", skip_days: [{ day: "Sun", skip: "ordered_in" }], templates: [
      { parts: [{ kind: "Roti", words: "rotis" }, { kind: "Sabzi", words: "a North Indian sabzi" }] },
      { parts: [{ items: ["Burger", "Roll"] }], days: ["Thu", "Fri"] },
      { parts: [{ items: ["Kerala parotta"] }, { kind: "Curry", words: "some curry" }], days: ["Thu", "Fri"] },
    ] }),
    slot({ name: "dad's dinner", kind: "addon", addon_of: "Dinner", usual_people: ["dad"], days: ["Sun"], templates: [one("Oats")] }),
    slot({ name: "Agastya's dinner", kind: "addon", addon_of: "Dinner", usual_people: ["Agastya"], days: ["Sun"], templates: [one("Oats")] }),
  ],
  dishes: [
    dish("Lunch", "Rice", "Rice"), dish("Lunch", "Sambar", "Gravy"), dish("Lunch", "Rasam", "Gravy"), dish("Lunch", "Kootu", "Gravy"), dish("Lunch", "Kuzhambu", "Gravy"),
    dish("Dinner", "Paneer butter masala", "Sabzi"), dish("Dinner", "Paneer bhurji", "Sabzi"), dish("Dinner", "Mattar masala", "Sabzi"), dish("Dinner", "Aloo gobi", "Sabzi"),
  ],
  rules: [rule({ what: "swap", who: "dad", slots: ["Dinner"], targets: [{ type: "kind", kind: "Roti" }], gives: { type: "item", item: "Plain paratha", kind: "Paratha" },
    quote: "my dad takes two parathas, plain paratha" })],
};

describe("the outline", () => {
  it("the owner's house: each meal's shape in one line, its boxes and own plates beside it, the swaps on their part, the days out", () => {
    expect(outlineText(OWNER)).toBe([
      "Breakfast: one of idli, dosa, poha, pongal or upma. Agastya's box (school days): the same, with fruit and soaked almonds.",
      "Lunch: rice, one gravy (sambar, rasam, kootu or kuzhambu) and one dry sabzi. Agastya's box (school days): plain paratha and the lunch sabzi.",
      "Dinner: rotis (dad: plain paratha) and a North Indian sabzi (paneer butter masala, paneer bhurji, mattar masala or aloo gobi); Thu/Fri: burger or roll, or kerala parotta and some curry; Sunday ordered in (oats for dad and Agastya).",
    ].join("\n"));
  });

  it("the message ends on the question: anything special, or is this right; after a correction, is this right now", () => {
    const first = outlineMessage(outlineText(OWNER), false);
    expect(first.endsWith(`\n${OUTLINE_ASK}`)).toBe(true);
    expect(OUTLINE_ASK).toBe("Anything special, like something someone doesn't eat, an allergy or a fasting day? Or is this right?");
    expect(outlineMessage(outlineText(OWNER), true).endsWith(`\n${OUTLINE_UPDATED_ASK}`)).toBe(true);
    expect(OUTLINE_UPDATED_ASK).toBe("Is this right now?");
  });

  it("short and plain: no app words, no dashes as pauses, one WhatsApp message", () => {
    const text = outlineMessage(outlineText(OWNER), false);
    expect(text.length).toBeLessThan(700);
    for (const word of ["slot", "template", "operation", "kind", "addon", " – ", " - "]) expect(text.toLowerCase()).not.toContain(word);
  });

  it("the special lines already saved come after the meals: a food someone doesn't eat, an allergy, a fast; never a note or a derived copy twice", () => {
    const text = outlineText({ ...OWNER, rules: [...OWNER.rules,
      rule({ what: "veg", quote: "we are vegetarian" }),
      rule({ what: "avoid", who: "Ishaan", targets: [{ type: "ingredient", tag: "peanut" }], quote: "Ishaan is allergic to peanuts" }),
      rule({ what: "fasting", who: "dad", days: ["Thu"], quote: "dad fasts on Thursdays" }),
      rule({ what: "note", who: "Ankita", quote: "Ankita takes two rotis" }),
    ] });
    const special = text.split("\n").at(-1)!;
    expect(special.startsWith("Also: ")).toBe(true);
    expect(special).toContain("everyone vegetarian");
    expect(special).toContain("Ishaan: no peanut");
    expect(special).toContain("dad: fasts");
    expect(text).not.toContain("two rotis");
  });

  it("a meal with dishes saved but no shape yet reads its dishes; nothing saved, nothing to read", () => {
    expect(outlineText({ slots: [slot({ name: "Breakfast" })], dishes: [dish("Breakfast", "Poha"), dish("Breakfast", "Upma")], rules: [] })).toBe("Breakfast: poha or upma.");
    expect(outlineText({ slots: [slot({ name: "Dinner" })], dishes: [], rules: [] })).toBe("");
  });

  it("a meal eaten out on some days says so; a box on other days says its days", () => {
    const text = outlineText({ slots: [
      slot({ name: "Lunch", skip_days: [{ day: "Sat", skip: "eaten_out" }, { day: "Sun", skip: "eaten_out" }], templates: [one("Dal rice")] }),
      slot({ name: "Tara's lunch box", kind: "custom", usual_people: ["Tara"], days: ["Mon", "Wed"], templates: [{ parts: [{ from: "Lunch" }] }] }),
    ], dishes: [], rules: [] });
    expect(text).toBe("Lunch: dal rice; Saturday and Sunday eaten out. Tara's box (Mon and Wed): the same.");
  });
});

describe("the outline from the saved rows", () => {
  it("reads the slots, the family's dishes (never the planner's suggestions) and the rules", async () => {
    const { readOutline } = await import("./outline");
    const k = await boot();
    await k.op("add_dish", { name: "Poha", slot: "Breakfast", quote: "poha" });
    await k.op("add_dish", { name: "Upma", slot: "Breakfast", quote: "upma" });
    expect(readOutline(k.kit.db)).toContain("Breakfast: poha or upma.");
  });
});
