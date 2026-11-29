// Meal extraction by categories, end to end (design 06) with a fake model: the owner's manual run of 27 Nov and Shiva's runs as
// fixtures. Each fake meals read is what the read is asked to give for those words; the expected meals were written first.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { listRules } from "./slotStore";
import type { ModelRequest, ModelResult } from "./model";
import { isKindPart, isItemsPart, type MealTemplate } from "./kinds";

type Answers = Partial<Record<"home" | "rules" | "dishes" | "often" | "meals" | "contains" | "lint" | "kinds", unknown>>;
const partOf = (req: ModelRequest) => {
  const p = req.purpose ?? "";
  return /kinds/.test(p) ? "kinds" : /contains/.test(p) ? "contains" : /lint/.test(p) ? "lint" : /often/.test(p) ? "often" : /rules/.test(p) ? "rules"
    : /dishes/.test(p) ? "dishes" : /the meals/.test(p) ? "meals" : "home";
};
/** Every dish asked: no tag; every kinds ask: the place given for its name, else its own dish. */
function fake(answers: Answers, places: Record<string, { kind: string; sub?: string; named?: string }> = {}) {
  const asked: ModelRequest[] = [];
  let a = answers;
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    asked.push(req);
    const part = partOf(req), user = JSON.parse(req.user);
    if (part === "contains") return { ok: true, model: "fake", json: Object.fromEntries((user.dishes as string[]).map((d) => [d, Object.fromEntries((user.tags as string[]).map((t) => [t, false]))])) };
    if (part === "kinds") return { ok: true, model: "fake", json: { dishes: (user.dishes as { name: string; meal: string }[]).map((d) => ({ name: d.name, meal: d.meal, ...(places[d.name] ?? { own: true }), named: places[d.name]?.named ?? "dish" })) } };
    return { ok: true, model: "fake", json: a[part as keyof Answers] ?? (part === "lint" ? { dishes: [] } : {}) };
  };
  return { model, asked, answer: (next: Answers) => { a = next; } };
}
const words = (t: MealTemplate) => t.parts.map((p) => (isKindPart(p) ? p.kind : isItemsPart(p) ? p.items.join("/") : p.from));
const slotsOf = async (k: Awaited<ReturnType<typeof boot>>) => (await k.owner("GET", "/api/family")).body.slots as { name: string; kind: string; templates: MealTemplate[] | null; usual_people: string[] }[];
const plate = (kind: string, dishes: string[] = [], w = "", sub = "") => ({ kind, ...(sub ? { sub } : {}), dishes, words: w });

// ── A. The owner's manual run (27 Nov) ──

const MANUAL_HOUSEHOLD = {
  "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Kritika", relation: "wife", group: "adult" }, { name: "Evaani", relation: "daughter", age: 7, group: "child" }],
  "household.speaker": "Yogesh",
};
const M2 = "I am generally at home. My cofounder comes here and we both work from my home. Kritika and Evaani both take tiffins. Kritika takes her lunch and evaani takes her breakfast.";
const M4 = "Generally usual for both evaani and kritika, nothing special. We have a cook that comes in the morning and evening. We generally eat out or order in on sunday evenings. We have mix variety for breakfast like dosa, uttapam, poha, sandwich and a bit of variety in these as well. Lunch is usually roti and sabji and sometimes rice and rajma type item. Dinner is usually paratha, roti sabji, dal and variety of other interesting things like pasta, dosa, shakshuka, noodles.";
const M5 = "We also have egg omelette and chilla type things in the breakfast";
const MANUAL_HOME = { slots: [{ name: "Breakfast", kind: "main" }, { name: "Lunch", kind: "main" },
  { name: "Dinner", kind: "main", skip_days: [{ day: "Sun", skip: "ordered_in" }], quote: "We generally eat out or order in on sunday evenings" },
  { name: "Kritika's tiffin", kind: "custom", instead_of: "Lunch", home_meal: "as_made", usual_people: ["Kritika"], quote: "Kritika takes her lunch" },
  { name: "Evaani's tiffin", kind: "custom", instead_of: "Breakfast", home_meal: "as_made", usual_people: ["Evaani"], quote: "evaani takes her breakfast" }] };
const MANUAL_DISHES = { library: [["Dosa", "Breakfast", "dosa, uttapam"], ["Uttapam", "Breakfast", "dosa, uttapam"], ["Poha", "Breakfast", "poha"], ["Sandwich", "Breakfast", "sandwich"],
  ["Roti", "Lunch", "roti and sabji"], ["Sabji", "Lunch", "roti and sabji"], ["Rice", "Lunch", "rice and rajma type item"], ["Rajma", "Lunch", "rice and rajma type item"],
  ["Paratha", "Dinner", "paratha"], ["Roti", "Dinner", "roti sabji"], ["Sabji", "Dinner", "roti sabji"], ["Dal", "Dinner", "dal"], ["Pasta", "Dinner", "pasta"], ["Dosa", "Dinner", "dosa"],
  ["Shakshuka", "Dinner", "shakshuka"], ["Noodles", "Dinner", "noodles"]] };
const BF = "We have mix variety for breakfast like dosa, uttapam, poha, sandwich", L1 = "Lunch is usually roti and sabji", L2 = "sometimes rice and rajma type item";
const D1 = "Dinner is usually paratha, roti sabji, dal", D2 = "variety of other interesting things like pasta, dosa, shakshuka, noodles";
const MANUAL_MEALS = { meals: [
  { slot: "Breakfast", plate: [plate("Dosa", ["Dosa", "Uttapam"], "dosa, uttapam")], quote: BF }, { slot: "Breakfast", plate: [plate("Poha", ["Poha"])], quote: BF },
  { slot: "Breakfast", plate: [plate("Sandwich", ["Sandwich"])], quote: BF },
  { slot: "Lunch", plate: [plate("Roti", ["Roti"]), plate("Sabzi", [], "sabji")], frequency: "usually", often: "usually", quote: L1 },
  { slot: "Lunch", plate: [plate("Rice", ["Rice"]), plate("Dal", ["Rajma"], "rajma type item", "Rajma/Chole")], frequency: "sometimes", often: "sometimes", quote: L2 },
  { slot: "Dinner", plate: [plate("Paratha", ["Paratha"])], frequency: "usually", often: "usually", quote: D1 },
  { slot: "Dinner", plate: [plate("Roti", ["Roti"]), plate("Sabzi", [], "sabji"), plate("Dal", [], "dal")], frequency: "usually", often: "usually", quote: D1 },
  ...["Pasta", "Dosa", "Noodles"].map((k) => ({ slot: "Dinner", plate: [plate(k, [k])], frequency: "sometimes", often: "variety of other", quote: D2 })),
  { slot: "Dinner", plate: [plate("Egg", ["Shakshuka"], "shakshuka", "Egg curry")], frequency: "sometimes", often: "variety of other", quote: D2 }] };
const MANUAL_PLACES = { Shakshuka: { kind: "Egg", sub: "Egg curry" }, Sabji: { kind: "Sabzi", sub: "Sabzi", named: "category" }, Dal: { kind: "Dal", sub: "Dal", named: "category" },
  "Egg omelette": { kind: "Egg", sub: "Eggs" }, "Chilla type things": { kind: "Chilla", sub: "Chilla", named: "category" } };

describe("A. the owner's manual run: meals as categories, options as options", () => {
  const setup = async () => {
    const f = fake({ home: MANUAL_HOME, dishes: MANUAL_DISHES, meals: MANUAL_MEALS }, MANUAL_PLACES);
    const k = await boot({ model: f.model });
    const r = await k.op("apply_setup", { household: MANUAL_HOUSEHOLD, transcript: [`A: ${M2}`, `A: ${M4}`] });
    expect(r.ok).toBe(true);
    return { k, f };
  };
  it("reads its meals on best, once", async () => {
    const { f } = await setup();
    const reads = f.asked.filter((x) => partOf(x) === "meals");
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ tier: "best", task: "setup" });
  });
  it("breakfast is its options, lunch keeps usually roti sabji and sometimes rice rajma, dal only on the roti dinner", async () => {
    const { k } = await setup();
    const at = async (slot: string) => (await slotsOf(k)).find((s) => s.name === slot)!.templates!;
    expect((await at("Breakfast")).map(words)).toEqual([["Dosa"], ["Poha"], ["Sandwich"]]);
    expect((await at("Breakfast"))[0].parts[0]).toMatchObject({ kind: "Dosa", words: "dosa, uttapam" });
    const lunch = await at("Lunch");
    expect(lunch.map((t) => [words(t), t.share])).toEqual([[["Roti", "Sabzi"], "usually"], [["Rice", "Dal"], "sometimes"]]);
    expect(lunch[1].parts[1]).toMatchObject({ kind: "Dal", sub: "Rajma/Chole", dish: "Rajma" });
    const dinner = await at("Dinner");
    expect(dinner.map((t) => [words(t), t.share])).toEqual([[["Paratha"], "usually"], [["Roti", "Sabzi", "Dal"], "usually"], [["Pasta"], "sometimes"], [["Dosa"], "sometimes"],
      [["Noodles"], "sometimes"], [["Egg"], "sometimes"]]);
    expect(dinner.filter((t) => words(t).includes("Dal"))).toHaveLength(1);
  });
  it("the tiffins take the family's meals: no tiffin of their own, nobody taken off a meal, Kritika's lunch carried", async () => {
    const { k } = await setup();
    const slots = await slotsOf(k);
    expect(slots.map((s) => s.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(slots.every((s) => !s.usual_people.length)).toBe(true);
    expect(JSON.parse(k.rows("house")[0].setup_state).weekday_lunch).toEqual([{ person: "Kritika", lunch: "carries", quote: "Kritika takes her lunch" }]);
  });
  it("\"we also have\" adds omelette and chilla as breakfasts of their own; no other breakfast changes", async () => {
    const { k, f } = await setup();
    const before = (await slotsOf(k)).find((s) => s.name === "Breakfast")!.templates!;
    f.answer({ home: MANUAL_HOME, dishes: { library: [...MANUAL_DISHES.library, ["Egg omelette", "Breakfast", "egg omelette"], ["Chilla type things", "Breakfast", "chilla type things"]] },
      meals: { meals: [...MANUAL_MEALS.meals, { slot: "Breakfast", plate: [plate("Egg", ["Egg omelette"], "egg omelette", "Eggs")], quote: M5 },
        { slot: "Breakfast", plate: [plate("Chilla", [], "chilla type things")], quote: M5 }] } });
    expect((await k.op("apply_setup", { household: MANUAL_HOUSEHOLD, transcript: [`A: ${M2}`, `A: ${M4}`, `A: ${M5}`] })).ok).toBe(true);
    const after = (await slotsOf(k)).find((s) => s.name === "Breakfast")!.templates!;
    expect(after.slice(0, 3)).toEqual(before);
    expect(after.slice(3).map(words)).toEqual([["Egg"], ["Chilla"]]);
    expect(after[4].parts[0]).toEqual({ kind: "Chilla", words: "chilla type things" });
    expect(k.rows("library").some((d) => d.name === "Chilla type things")).toBe(false);
  });
});

// ── B. Shiva's runs ──

const SHIVA_HOUSEHOLD = {
  "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
    { name: "Gowri Shankar", relation: "father", age: 63, group: "elder", nicknames: [{ name: "Appa", by: "Shiva" }] }],
  "household.speaker": "Shiva",
};
const S_LUNCH = "Lunch is South Indian - rice, sambar, sabji, curd. Rajma chawal twice a week.";
const S_DINNER = "Dinner is chapati with dal or sabji - bhindi, aloo gobi, palak dal. Appa has two phulkas at night.";
const S_BREAKFAST = "Idli, dosa, poha. Appa has ragi dosa or oats most days.";
const SHIVA_HOME = { slots: [{ name: "Breakfast", kind: "main" }, { name: "Lunch", kind: "main" }, { name: "Dinner", kind: "main" },
  { name: "Gowri Shankar's dinner", kind: "addon", addon_of: "Dinner", usual_people: ["Appa"], quote: "Appa has two phulkas at night" },
  { name: "Gowri Shankar's breakfast", kind: "addon", addon_of: "Breakfast", usual_people: ["Appa"], quote: "Appa has ragi dosa or oats most days" }] };
const SHIVA_DISHES = { library: [["Rice", "Lunch", "rice, sambar, sabji, curd"], ["Sambar", "Lunch", "rice, sambar, sabji, curd"], ["Sabji", "Lunch", "rice, sambar, sabji, curd"],
  ["Curd", "Lunch", "rice, sambar, sabji, curd"], ["Rajma chawal", "Lunch", "Rajma chawal twice a week"], ["Chapati", "Dinner", "chapati with dal or sabji"],
  ["Bhindi", "Dinner", "bhindi, aloo gobi, palak dal"], ["Aloo gobi", "Dinner", "bhindi, aloo gobi, palak dal"], ["Palak dal", "Dinner", "bhindi, aloo gobi, palak dal"],
  ["Phulka", "Gowri Shankar's dinner", "Appa has two phulkas at night"], ["Idli", "Breakfast", "Idli, dosa, poha"], ["Dosa", "Breakfast", "Idli, dosa, poha"], ["Poha", "Breakfast", "Idli, dosa, poha"],
  ["Ragi dosa", "Gowri Shankar's breakfast", "Appa has ragi dosa or oats most days"], ["Oats", "Gowri Shankar's breakfast", "Appa has ragi dosa or oats most days"]] };
const SHIVA_MEALS = { meals: [
  { slot: "Lunch", plate: [plate("Rice"), plate("Rice curry", ["Sambar"], "sambar", "Sambar"), plate("Sabzi", [], "sabji"), plate("Curd")], quote: "Lunch is South Indian - rice, sambar, sabji, curd" },
  { slot: "Lunch", plate: [plate("Rice", [], "chawal"), plate("Dal", ["Rajma"], "rajma", "Rajma/Chole")], frequency: "2/week", often: "twice a week", quote: "Rajma chawal twice a week" },
  { slot: "Dinner", plate: [plate("Roti", ["Chapati"]), plate("Dal", ["Palak dal"], "dal")], quote: "chapati with dal or sabji - bhindi, aloo gobi, palak dal" },
  { slot: "Dinner", plate: [plate("Roti", ["Chapati"]), plate("Sabzi", ["Bhindi", "Aloo gobi"], "sabji")], quote: "chapati with dal or sabji - bhindi, aloo gobi, palak dal" },
  { slot: "Gowri Shankar's dinner", plate: [plate("Roti", ["Phulka"])], quote: "Appa has two phulkas at night" },
  ...["Idli", "Dosa", "Poha"].map((k) => ({ slot: "Breakfast", plate: [plate(k, [k])], quote: "Idli, dosa, poha" })),
  { slot: "Gowri Shankar's breakfast", plate: [plate("Dosa", ["Ragi dosa"])], frequency: "usually", often: "most days", quote: "Appa has ragi dosa or oats most days" },
  { slot: "Gowri Shankar's breakfast", plate: [plate("Porridge", ["Oats"])], frequency: "usually", often: "most days", quote: "Appa has ragi dosa or oats most days" }] };

describe("B. Shiva's runs: one plate told as its parts, a bread with its curries, one person's own", () => {
  const boots = async () => {
    const f = fake({ home: SHIVA_HOME, dishes: SHIVA_DISHES, meals: SHIVA_MEALS }, { Sabji: { kind: "Sabzi", sub: "Sabzi", named: "category" } });
    const k = await boot({ model: f.model });
    expect((await k.op("apply_setup", { household: SHIVA_HOUSEHOLD, transcript: [`A: ${S_BREAKFAST}`, `A: ${S_LUNCH}`, `A: ${S_DINNER}`] })).ok).toBe(true);
    return k;
  };
  const setup = async () => slotsOf(await boots());
  it("lunch is rice, sambar, sabzi and curd on one plate, and rice with rajma twice a week", async () => {
    const lunch = (await setup()).find((s) => s.name === "Lunch")!.templates!;
    expect(lunch.map((t) => [words(t), t.share])).toEqual([[["Rice", "Rice curry", "Sabzi", "Curd"], null], [["Rice", "Dal"], "2/week"]]);
    expect(lunch[1].parts[1]).toMatchObject({ dish: "Rajma" });
  });
  it("dinner is chapati with dal and chapati with sabzi, their dishes in those categories", async () => {
    const dinner = (await setup()).find((s) => s.name === "Dinner")!.templates!;
    expect(dinner.map(words)).toEqual([["Roti", "Dal"], ["Roti", "Sabzi"]]);
    expect(dinner[0].parts[1]).toMatchObject({ kind: "Dal", dish: "Palak dal" });
  });
  it("Appa's two phulkas are his portion of the shared dinner (owner, 28 Nov), his ragi dosa or oats his own breakfast", async () => {
    const k = await boots();
    const slots = await slotsOf(k);
    expect(slots.map((s) => s.name)).not.toContain("Gowri Shankar's dinner");
    expect(listRules(k.kit.db).filter((r) => r.who === "Gowri Shankar" && !r.source).map((r) => [r.what, r.hard, r.slots, r.quote]))
      .toEqual([["note", false, ["Dinner"], "Appa has two phulkas at night"]]);
    expect(slots.find((s) => s.name === "Gowri Shankar's breakfast")!.templates!.map(words)).toEqual([["Dosa"], ["Porridge"]]);
    expect(slots.find((s) => s.name === "Breakfast")!.templates!.map(words)).toEqual([["Idli"], ["Dosa"], ["Poha"]]);
  });
});

// ── C. A plate of many parts is one plate (docs 04 scenarios 14 and 15), options glued onto one plate are split ──

const GUJ_HOUSEHOLD = { "household.people": [{ name: "Hetal", relation: "self", group: "adult" }, { name: "Mehul", relation: "husband", group: "adult" },
  { name: "Jayesh", relation: "father-in-law", age: 68, group: "elder" }], "household.speaker": "Hetal" };
const G_LUNCH = "Lunch is a full thali: dal, kadhi or shaak, rotli, rice, farsan on weekends.";
const G_DINNER = "Dinner is light, khichdi or thepla.";
const GUJ_DISHES = { library: [["Dal", "Lunch", "dal"], ["Kadhi", "Lunch", "kadhi or shaak"], ["Rotli", "Lunch", "rotli"], ["Rice", "Lunch", "rice"], ["Farsan", "Lunch", "farsan on weekends"],
  ["Khichdi", "Dinner", "khichdi or thepla"], ["Thepla", "Dinner", "khichdi or thepla"]] };
const thali = (middle: ReturnType<typeof plate>, more: ReturnType<typeof plate>[] = []) => [plate("Dal", [], "dal", "Gujarati dal"), middle, plate("Roti", ["Rotli"], "rotli"), plate("Rice", [], "rice"), ...more];
const GUJ_MEALS = { meals: [
  { slot: "Lunch", plate: thali(plate("Rice curry", ["Kadhi"], "kadhi", "Kadhi")), frequency: "usually", often: "full thali", quote: G_LUNCH },
  { slot: "Lunch", plate: thali(plate("Sabzi", [], "shaak")), frequency: "usually", often: "full thali", quote: G_LUNCH },
  { slot: "Lunch", plate: thali(plate("Rice curry", ["Kadhi"], "kadhi", "Kadhi"), [plate("Dhokla", [], "farsan")]), days: ["Sat", "Sun"], often: "on weekends", quote: G_LUNCH },
  ...["Khichdi", "Thepla"].map((k) => ({ slot: "Dinner", plate: [plate(k, [k])], quote: G_DINNER }))] };

const TAMIL_HOUSEHOLD = { "household.people": [{ name: "Raghavan", relation: "self", group: "adult" }, { name: "Vasanthi", relation: "wife", group: "adult" },
  { name: "Janaki", relation: "mother", age: 80, group: "elder" }], "household.speaker": "Raghavan" };
const T_LUNCH = "Every day it is rice, sambar, rasam, poriyal, curd.";
const TAMIL_DISHES = { library: [["Rice", "Lunch", T_LUNCH], ["Sambar", "Lunch", T_LUNCH], ["Rasam", "Lunch", T_LUNCH], ["Poriyal", "Lunch", T_LUNCH], ["Curd", "Lunch", T_LUNCH]] };
const TAMIL_MEALS = { meals: [{ slot: "Lunch", plate: [plate("Rice"), plate("Rice curry", ["Sambar"], "sambar", "Sambar"), plate("Rice curry", ["Rasam"], "rasam", "Rasam"),
  plate("Sabzi", [], "poriyal", "Poriyal/Thoran"), plate("Curd")], frequency: "daily", often: "Every day", quote: T_LUNCH }] };

describe("C. one plate of many parts stays one plate; options glued together are split", () => {
  const setup = async (household: unknown, answers: Answers, transcript: string[], places: Record<string, { kind: string; sub?: string; named?: string }> = {}) => {
    const f = fake({ home: { slots: [{ name: "Breakfast", kind: "main" }, { name: "Lunch", kind: "main" }, { name: "Dinner", kind: "main" }] }, ...answers }, places);
    const k = await boot({ model: f.model });
    expect((await k.op("apply_setup", { household, transcript })).ok).toBe(true);
    return slotsOf(k);
  };
  it("a Gujarati thali: dal, kadhi or shaak, rotli and rice, the farsan only on the weekend plate", async () => {
    const slots = await setup(GUJ_HOUSEHOLD, { dishes: GUJ_DISHES, meals: GUJ_MEALS }, [`A: ${G_LUNCH}`, `A: ${G_DINNER}`],
      { Rotli: { kind: "Roti" }, Farsan: { kind: "Dhokla", named: "category" }, Kadhi: { kind: "Rice curry", sub: "Kadhi" } });
    const lunch = slots.find((s) => s.name === "Lunch")!.templates!;
    expect(lunch.map(words)).toEqual([["Dal", "Rice curry", "Roti", "Rice"], ["Dal", "Sabzi", "Roti", "Rice"], ["Dal", "Rice curry", "Roti", "Rice", "Dhokla"]]);
    expect(lunch[2].days).toEqual(["Sat", "Sun"]);
    expect(slots.find((s) => s.name === "Dinner")!.templates!.map(words)).toEqual([["Khichdi"], ["Thepla"]]);
  });
  it("a Tamil Brahmin lunch: rice, sambar, rasam, poriyal and curd every day is one plate of five", async () => {
    const slots = await setup(TAMIL_HOUSEHOLD, { dishes: TAMIL_DISHES, meals: TAMIL_MEALS }, [`A: ${T_LUNCH}`]);
    const lunch = slots.find((s) => s.name === "Lunch")!.templates!;
    expect(lunch.map((t) => [words(t), t.share])).toEqual([[["Rice", "Rice curry", "Rice curry", "Sabzi", "Curd"], "daily"]]);
  });
  it("the owner's breakfast read as one glued plate is saved as its options", async () => {
    const glued = { meals: [{ slot: "Breakfast", plate: [plate("Dosa", ["Dosa", "Uttapam"], "dosa, uttapam"), plate("Poha", ["Poha"]), plate("Sandwich", ["Sandwich"])], quote: BF }] };
    const slots = await setup(MANUAL_HOUSEHOLD, { home: MANUAL_HOME, dishes: MANUAL_DISHES, meals: glued }, [`A: ${M2}`, `A: ${M4}`], MANUAL_PLACES);
    expect(slots.find((s) => s.name === "Breakfast")!.templates!.map(words)).toEqual([["Dosa"], ["Poha"], ["Sandwich"]]);
  });
});
