// The owner's staging test of 29 Nov (ownerStaging.fixture.ts), the whole chat through update, plan and feedback with a fake
// model answering the way the run's saved planner shows the reads did. What went wrong (owner rules A to J): one day's dishes
// became the usual ones ("mixed veg sabji" on almost every lunch), dal was glued to pasta, garlic bread became a dinner of its
// own and sat beside chapati, pasta and rice took more of the week than said, the household's relation words were people at
// every meal and "Ivani" stayed beside Evaani, questions invented "4-5 times a week", a rich paneer gravy came at most lunches,
// Evaani's Sunday dinner at home said "eating out", the notes were the family's sentences, and the feedback changed only the
// days planned after it.
import { beforeAll, describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { A5, S_HOUSEHOLD, S_NOW, S_REPLIES, stagingModel } from "./ownerStaging.fixture";
import { listLibrary, listRules, listSlotDays, listSlots, type SlotDay } from "./slotStore";
import { listProfiles } from "./profiles";
import { isKindPart, isItemsPart, matchDish, type MealTemplate } from "./kinds";
import { weekdayOf } from "./dates";

const WEEK = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
const FIRST_THREE = WEEK.slice(0, 3);
type Answer = { saved: string[]; confirm: string[]; changed: string[]; message?: string };

/** A template as its parts' categories (a family's own word by its dishes) and how often. */
const shape = (t: MealTemplate) => [t.parts.map((p) => (isKindPart(p) ? `${p.kind}${p.sub ? `/${p.sub}` : ""}${p.dish ? `=${p.dish}` : ""}` : isItemsPart(p) ? p.items.join("|") : "link")), t.share];
const kindOf = (dish: string) => matchDish(dish)?.kind ?? null;

describe("the owner's staging run: saved as the family said it, planned as they eat", () => {
  let k: Awaited<ReturnType<typeof boot>>;
  const answers: Answer[] = [];
  let first = "", rest = "";
  /** The first three days as planned before the feedback (by date and meal). */
  let before: Map<string, string[]>;
  let afterFeedback: Map<string, string[]>;
  const week = () => listSlotDays(k.kit.db, { from: WEEK[0], to: WEEK[6] });
  const at = (date: string, slot: string): SlotDay | undefined => week().find((d) => d.date === date && d.slot === slot);
  const dishes = (date: string, slot: string) => at(date, slot)?.dishes.map((x) => x.dish) ?? [];
  const plates = () => new Map(week().map((d) => [`${d.date} ${d.slot}`, d.dishes.map((x) => x.dish)]));

  beforeAll(async () => {
    let turn = 0;
    k = await boot({ model: stagingModel(() => turn), now: () => S_NOW, household: async () => S_HOUSEHOLD });
    for (const [i, [q, a]] of S_REPLIES.entries()) {
      turn = i + 1;
      // The feedback on the first plan comes as feedback; every other reply as the chat's next lines.
      const r = turn === 5 ? await k.op("feedback", { who: "Yogesh", words: a })
        : await k.op("update", { butler: "Butler", chat: [...(q ? [{ id: `q${turn}`, who: "Butler", text: q }] : []), { id: `a${turn}`, who: "Yogesh", text: a }] });
      expect(r.not_read_yet).toBeUndefined();
      answers.push(r);
      if (turn === 4) { first = (await k.op("plan", {})).message; before = plates(); }
      if (turn === 5) afterFeedback = plates();
    }
    rest = (await k.op("plan", { from: WEEK[3], days: 4 })).message;
  }, 60_000);

  describe("people (E)", () => {
    it("the Home's placeholders are no one at home: Yogesh, Kritika and Evaani, Evaani 5 (the kid), never a second Ivani", () => {
      const home = k.rows("people").filter((p) => p.active !== 0 && p.usually_home !== 0);
      expect(home.map((p) => [p.name, p.age])).toEqual([["Yogesh", null], ["Kritika", null], ["Evaani", 5]]);
      // The unnamed ones wait at no meal, only to take a name the family says for them.
      expect(k.rows("people").filter((p) => p.usually_home === 0).map((p) => p.name).sort()).toEqual(["friends", "parents", "siblings"]);
      expect(k.rows("people").map((p) => p.name)).not.toEqual(expect.arrayContaining(["spouse", "kid", "Ivani"]));
      for (const d of week()) for (const p of d.people) expect(["Yogesh", "Kritika", "Evaani"]).toContain(p);
    });
    it("everything said of Ivani or the kid is Evaani's: her calories, her ghee, her Sunday dinner", () => {
      const names = [...listProfiles(k.kit.db).map((p) => p.who), ...listRules(k.kit.db).flatMap((r) => (r.who ? [r.who] : []))];
      expect(names).not.toEqual(expect.arrayContaining(["Ivani"]));
      for (const w of ["kid", "spouse"]) expect(names).not.toContain(w);
      expect(listProfiles(k.kit.db).find((p) => p.who === "Evaani")?.goals).toEqual(["high_calorie"]);
      // 4.6 (plates.ts): her Sunday dinner is her own dish of the dinner, a plate rule.
      expect(listRules(k.kit.db).find((r) => r.what === "own" && r.who === "Evaani")).toMatchObject({ slots: ["Dinner"], days: ["Sun"], words: "Evaani's dinner" });
    });
    it("weekday lunch is Yogesh and Kritika's (Evaani has hers at daycare); never anyone not named", () => {
      for (const date of WEEK.filter((d) => !["Sat", "Sun"].includes(weekdayOf(d)))) expect(at(date, "Lunch")!.people.sort()).toEqual(["Kritika", "Yogesh"]);
    });
  });

  describe("the meals saved (A to D)", () => {
    const templates = (slot: string) => listSlots(k.kit.db).find((s) => s.name === slot)!.templates!;
    it("lunch is roti and some sabzi most days, its sabzi any (yesterday's mixed veg is no usual dish), rice and rajma once a week", () => {
      expect(templates("Lunch").map(shape)).toEqual([[["Roti", "Sabzi/Sabzi"], "usually"], [["Rice", "Dal/Rajma/Chole"], "1/week"]]);
      expect(listLibrary(k.kit.db, { slot: "Lunch" }).find((d) => d.name === "Mixed veg sabji")?.frequency ?? null).toBeNull();
    });
    it("dinner is roti, sabzi and its dal most days; pasta with its garlic bread once every two weeks, never with dal, never a bread dinner", () => {
      expect(templates("Dinner").map(shape)).toEqual([[["Roti", "Sabzi/Sabzi", "Dal/Dal"], "usually"], [["Pasta", "Garlic bread"], "fortnightly"]]);
    });
    it("breakfast is dosa or uttapam and poha by turns, yesterday's omelet now and then", () => {
      expect(templates("Breakfast").map(shape)).toEqual([[["Egg/Eggs"], "rarely"], [["Dosa=Dosa"], null], [["Poha"], null]]);
      expect(templates("Breakfast")[0].said).toBeNull();
    });
    it("the read-back says how often only in their words: never a count of the app's", () => {
      const said = answers.flatMap((a) => [...a.saved, ...a.changed]).join("\n");
      expect(said).not.toMatch(/2–3 times|4–5 times|at most once a week|dishes in the midday visit/);
      expect(said).toContain("Dinner: roti, some form of sabji and dal (most days); or pasta and garlic bread (once every two weeks).");
    });
  });

  describe("rules and notes (D, F, I)", () => {
    it("how often they have rice and pasta is the meals', no note; one sabji at lunch is the lunch plate's one sabzi", () => {
      const quotes = listRules(k.kit.db).filter((r) => !r.source && r.what !== "own" && r.what !== "packed").map((r) => [r.what, r.who, r.quote]);
      expect(quotes).toEqual([["note", "Evaani", "we generally put a little bit of extra ghee on her chapati"], ["note", "Evaani", "we make a little bit at home"],
        ["cap", null, "for lunch, I think one sabji is good enough"]]);
      expect(listRules(k.kit.db).find((r) => r.what === "cap")).toMatchObject({ per_meal: 1, slots: ["Lunch"], items: ["sabji"] });
    });
    it("no question invents a count, asks of the ghee on her chapati, asks after \"nothing special to plan\", or asks who the kid is", () => {
      const asked = answers.flatMap((a) => a.confirm).join("\n");
      expect(asked).not.toMatch(/times a week|ghee|Who is|kid|spouse|which meal is that, and what's the dish\?.*(sabji|pasta|rice)/i);
    });
    it("All week: each person's needs in a few words, the house's last", () => {
      const line = "All week: Yogesh and Kritika: less oil, extra protein. Medium spice.";
      expect(first).toContain(line);
      expect(rest).toContain(line);
      expect(`${first}\n${rest}`).not.toMatch(/\buh\b|\bum\b|Spouse|Kid:|Ivani|maybe once a week|once in two weeks/);
    });
    it("\"we generally put a little bit of extra ghee on her chapati\" is a serving note on her plate where her roti is, never All week nor every meal", () => {
      const lines = `${first}\n${rest}`.split("\n");
      const noted = lines.filter((l) => l.includes("Evaani: a little extra ghee on her chapati"));
      expect(noted.length).toBeGreaterThan(0);
      for (const l of noted) expect(l).toMatch(/chapati|roti|phulka|paratha/i);
      expect(lines.filter((l) => /^Breakfast:/.test(l) && l.includes("ghee"))).toEqual([]);
      expect(lines.find((l) => l.startsWith("All week:"))).not.toMatch(/Evaani|ghee/);
    });
    it("\"nothing special to plan for Evaani\": nothing extra planned for her, no dish of her own, no rich side for her calories", () => {
      // Her own dinner at home on the eaten-out Sunday is the one plate of her own (its own test, below).
      for (const d of week()) for (const x of d.dishes) {
        if (!d.skip) expect(x.for_people ?? [], `${d.date} ${d.slot} ${x.dish}`).not.toContain("Evaani");
        expect(x.dish).not.toMatch(/paneer (?:butter|makhani)|shahi paneer|ghee/i);
      }
    });
  });

  describe("the week planned (A to J)", () => {
    const LUNCH_DINNER = ["Lunch", "Dinner"];
    const mains = (date: string, slot: string) => dishes(date, slot).filter((x) => !["Roti", "Rice"].includes(kindOf(x) ?? "") && !/chapati|roti|phulka/i.test(x));
    it("no sabzi on almost every day: each sabzi at most twice in the week's lunches and dinners", () => {
      const count = new Map<string, number>();
      for (const date of WEEK) for (const slot of LUNCH_DINNER) for (const x of dishes(date, slot)) if (kindOf(x) === "Sabzi") count.set(x, (count.get(x) ?? 0) + 1);
      for (const [dish, n] of count) expect(n, dish).toBeLessThanOrEqual(2);
    });
    it("lunch has one sabzi or one rajma and nothing more; rice comes once in the week; no paneer gravy beside it", () => {
      let rice = 0;
      for (const date of WEEK) {
        expect(mains(date, "Lunch"), date).toHaveLength(1);
        if (dishes(date, "Lunch").some((x) => /rice|chawal/i.test(x))) rice++;
      }
      expect(rice).toBe(1);
    });
    it("every roti dinner has its dal; pasta never with dal and at most once; garlic bread only with pasta, never beside chapati", () => {
      for (const date of WEEK.filter((d) => weekdayOf(d) !== "Sun")) {
        const ds = dishes(date, "Dinner");
        if (ds.some((x) => /chapati|roti/i.test(x))) expect(ds.some((x) => kindOf(x) === "Dal"), `${date} ${ds}`).toBe(true);
        if (ds.some((x) => kindOf(x) === "Pasta")) expect(ds.some((x) => kindOf(x) === "Dal"), `${date} ${ds}`).toBe(false);
        if (ds.includes("Garlic bread")) expect(ds.some((x) => kindOf(x) === "Pasta")).toBe(true);
      }
      expect(WEEK.filter((d) => dishes(d, "Dinner").some((x) => kindOf(x) === "Pasta")).length).toBeLessThanOrEqual(1);
    });
    it("Sunday the family eats out, and Evaani's dinner is made at home: a dish of the family's food, never \"eating out\"", () => {
      expect(at(WEEK[6], "Dinner")!.skip).toBe("eaten_out");
      // 4.6: the eaten-out Sunday dinner has only her own dishes, for her, said on its line.
      const hers = at(WEEK[6], "Dinner")!.dishes.filter((x) => x.for_people.includes("Evaani"));
      expect(hers.length).toBeGreaterThan(0);
      expect(rest).toMatch(/Dinner: eating out[^\n]*\. Evaani: \w/);
    });
    it("the feedback re-plans the days shown before it (Tuesday's second main at lunch) and says what changed", () => {
      // Round 12: the plan may already keep Tuesday's lunch to one main; then nothing changes and nothing is said as changed.
      expect(afterFeedback.get(`${WEEK[1]} Lunch`)).toHaveLength(2);
      const changed = before.get(`${WEEK[1]} Lunch`)!.join(", ") !== afterFeedback.get(`${WEEK[1]} Lunch`)!.join(", ");
      if (changed) expect(answers[4].message).toContain(`Tuesday Lunch: ${afterFeedback.get(`${WEEK[1]} Lunch`)!.join(", ")}`);
      else expect(answers[4].message ?? "").not.toContain("Tuesday Lunch:");
      // A meal planned again to the same dishes is never said as changed.
      for (const a of answers.slice(5)) for (const line of (a.message ?? "").split("\n").filter((l) => /^\w+day (Lunch|Dinner): /.test(l)))
        expect(before.get(`${WEEK[["Monday", "Tuesday", "Wednesday"].indexOf(line.split(" ")[0])]} ${line.split(" ")[1].replace(":", "")}`)?.join(", ")).not.toBe(line.split(": ")[1]);
    });
    it("the first three days keep every rule said after them", () => {
      for (const date of FIRST_THREE) expect(mains(date, "Lunch"), date).toHaveLength(1);
      expect(FIRST_THREE.filter((d) => dishes(d, "Lunch").some((x) => /rice|chawal/i.test(x))).length).toBeLessThanOrEqual(1);
    });
    it("the feedback's own sentences are never asked back as meals", () => {
      expect(answers[4].confirm.join(" ")).not.toContain(A5.slice(0, 20));
      expect(answers.slice(4).flatMap((a) => a.confirm)).toEqual([]);
    });
  });
});
