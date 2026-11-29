// The plan's messages in the family's words (messages.ts gapSentence, gapsText): what a plan could not keep is a plain
// sentence about the meal ("Tue dinner has no sabzi yet."), never the planner's own words for its steps ("I couldn't keep
// everything", "nothing for its own dish"). A scan of the messages a few real plans produce for those words.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { gapSentence, gapsByMeal, gapsText, planMessage, changeMessage, weekMessage, GAPS_SAID } from "./messages";
import type { ModelRequest, ModelResult } from "./model";

/** Words of the planner's own, never in a message to the family. */
const BANNED: RegExp[] = [/couldn't keep everything/i, /nothing for its/i, /own dish/i, /nothing to eat there/i, /of their own/i, /\bunmet\b/i,
  /\btemplates?\b/i, /\bslots?\b/i, /\bvariants?\b/i, /\bcatalog\b/i, /\blibrary\b/i, /\btags?\b/i, /\bkinds?\b/i, /\bplates?\b/i, /\brules?\b/i, /_/];
/** The banned words a message has, its links' targets left out (the Week page's address is no words). */
const internal = (msg: string): string[] => { const text = msg.replace(/\]\([^)]*\)/g, "]"); return BANNED.filter((b) => b.test(text)).map(String); };

/** Every line the fill writes about what it could not keep (fillWeek.ts res.unmet), and makePlan's folded one. */
const GAPS = ["Tue Dinner: nothing for its Sabzi", "Wed Lunch: nothing for its own dish", "Thu Kabir's tiffin: nothing for its Lunch plate",
  "Fri Lunch: no dish with white_rice or millet for Ravi", "Sat Dinner: nothing to give Asha in place of Paneer tikka", "Sun Lunch: Kabir has nothing to eat there",
  "Mon Dinner: the guests have nothing of their own", "Tue Dinner: Rajma comes back sooner than usual", "Pappu at Dinner comes back sooner than usual (Tue, Wed, Thu)",
  "Mon breakfast and lunch: 4 dishes to cook, more than Sunita's 3"];

describe("a plan's gaps, said plainly", () => {
  it("each line the fill writes is one plain sentence about the meal", () => {
    expect(GAPS.map(gapSentence)).toEqual([
      "Tue dinner has no sabzi yet.", "Wed lunch is one dish short.", "Thu Kabir's tiffin has nothing yet from lunch.",
      "Fri lunch has no white rice or millet for Ravi yet.", "Sat dinner has nothing for Asha in place of Paneer tikka yet.", "Sun lunch has nothing for Kabir yet.",
      "Mon dinner has nothing yet that suits the guests.", "Rajma comes back on Tue dinner, sooner than usual.", "Pappu at dinner comes back sooner than usual (Tue, Wed, Thu).",
      "Mon breakfast and lunch has 4 dishes to cook, more than Sunita's 3."]);
    for (const g of GAPS) expect(internal(gapSentence(g)), g).toEqual([]);
  });

  it(`says at most ${GAPS_SAID}, the rest counted; none: nothing`, () => {
    expect(gapsText([])).toBeNull();
    const told = GAPS.slice(3, 7);
    expect(gapsText(told.slice(0, 2))).toBe("Heads up: Fri lunch has no white rice or millet for Ravi yet. Sat dinner has nothing for Asha in place of Paneer tikka yet.");
    const forThem = [...told, GAPS[9]];
    expect(gapsText(GAPS)).toBe(`Heads up: ${forThem.slice(0, GAPS_SAID).map(gapSentence).join(" ")}${forThem.length > GAPS_SAID ? ` And ${forThem.length - GAPS_SAID} more on the Week page.` : ""}`);
  });

  it("the planner's own notes on its week are never said to the family (B3: \"Fri tiffin has no poha yet\")", () => {
    expect(gapsText(["Fri Agastya's school tiffin: nothing for its Poha", "Fri Agastya's school tiffin: Idli comes back sooner than usual", "Wed Lunch: nothing for its own dish"])).toBeNull();
  });

  it("an empty main meal is a plain sentence too", () => {
    expect(gapSentence("Thu Lunch: nothing to plan")).toBe("Thu lunch has nothing planned yet.");
  });

  it("the same gap at one meal on several days is said once, with its days, where the first was", () => {
    const week = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `${d} Lunch: nothing for its Sabzi`);
    expect(gapsByMeal(["Mon Dinner: nothing for its Dal", "Tue Lunch: nothing for its Sabzi", "Tue Dinner: nothing for its Dal", "Pappu at Dinner comes back sooner than usual (Tue, Wed)",
      "Thu Dinner: nothing for its Dal", "Tue Dinner: nothing for its Dal"]))
      .toEqual(["Dinner on Mon, Tue and Thu: nothing for its Dal", "Tue Lunch: nothing for its Sabzi", "Pappu at Dinner comes back sooner than usual (Tue, Wed)"]);
    expect(gapsByMeal(week)).toEqual(["Lunch every day: nothing for its Sabzi"]);
    expect(gapsText(["Mon Lunch: Kabir has nothing to eat there", "Wed Lunch: Kabir has nothing to eat there"])).toBe("Heads up: Lunch on Mon and Wed has nothing for Kabir yet.");
  });

  it("the week's message, a change's and Sunday's carry no planner words, whatever was left unkept", () => {
    const meals = [{ slot: "Dinner", skip: null, note: null, dishes: [{ name: "Dal", note: null }] }];
    const week = planMessage({ days: [{ label: "Monday", meals }], standing: [], unmet: GAPS, new_dishes: [], question: null, link: "/a/t/?flock_scope=app#/week" });
    const change = changeMessage({ meals: [{ label: "Tuesday Dinner", skip: null, dishes: [{ name: "Dal", note: null }] }], unmet: GAPS, new_dishes: [], link: "/w" });
    const sunday = weekMessage({ monday: [], link: "/w", unmet: GAPS });
    for (const msg of [week, change, sunday]) expect(internal(msg), msg).toEqual([]);
    // One question at most, and none from the gaps.
    expect(week.split("\n").filter((l) => l.trim().endsWith("?"))).toEqual([]);
  });
});

describe("the messages real plans produce", () => {
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const u = JSON.parse(req.user);
    if ((req.purpose ?? "").includes("ingredients"))
      return { ok: true, model: "f", json: { dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "onion", amount: 1, unit: "pc", tags: [] }] })) } };
    return { ok: true, model: "f", json: {} };
  };
  async function house() {
    const k = await boot({ now: () => new Date(2026, 10, 28, 11, 0), model });
    for (const [name, group] of [["Meera", "adult"], ["Rohan", "adult"], ["Kabir", "child"]]) await k.op("set_person", { name, group });
    await k.op("set_rule", { hard: true, what: "veg", quote: "All vegetarian" });
    await k.op("set_rule", { hard: true, what: "avoid", who: "Kabir", items: ["peanut"], quote: "Kabir is allergic to peanuts" });
    await k.op("set_rule", { hard: false, what: "note", quote: "less oil" });
    for (const [name, order] of [["Breakfast", 10], ["Lunch", 30], ["Dinner", 50]] as const) await k.op("set_slot", { name, kind: "main", order });
    for (const [slot, names] of Object.entries({ Breakfast: ["Kanda poha", "Rava upma"], Lunch: ["Dal tadka", "Aloo gobi"], Dinner: ["Palak paneer"] }))
      for (const name of names) await k.op("add_dish", { name, slot });
    return k;
  }

  it("a range, the whole week and a change say nothing of the planner's own", async () => {
    const k = await house();
    const msgs: string[] = [];
    for (const r of [await k.op("make_plan", { from: "2026-11-28", days: 3 }), await k.op("make_plan", { week_start: "2026-11-30", suggest_new: true }),
      await k.op("set_slot_day", { date: "2026-12-01", slot: "Dinner", add_people: ["Nani"] })]) {
      expect(r.ok, JSON.stringify(r)).toBe(true);
      msgs.push(r.message);
      if (r.intro) msgs.push(r.intro);
    }
    for (const m of msgs) expect(internal(m), m).toEqual([]);
  });
});
