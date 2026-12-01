// make_plan on the kinds model (makePlan.ts, planDays.ts, fillWeek.ts, planChecks.ts; docs/kinds-model-build.md) with a fake
// model: the slot-days worked out in code (weekly patterns, the calendar or dated stays, fasts, meals eaten out, edited
// slot-days kept), the week filled by code from each meal's templates (no model call plans a meal), what dishes contain read
// only where nothing else knows it, allergies read carefully, each day's ingredients, the save and the message. The fake
// answers by the call's purpose.
import { describe, it, expect } from "bun:test";
import { scopeOf, type Scope } from "./route/scope";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "./testkit";
import { CONTAINS_SYSTEM, GUESTS_SYSTEM, INGREDIENT_SYSTEM, countedItems, itemIn, makePlan } from "./makePlan";
import { mealAside, standingLines as standingNotes } from "./notes";
import { scorePlan } from "./score/scorePlan";
import { migrateMeaning } from "./migrateMeaning";
import { coveredByWeek, EVENTS_SYSTEM, lunchSaid, platformPeers, readHousehold, withLunchSaid, type CalendarEvent } from "./planDays";
import type { MealKind, MealTemplate } from "./kinds";
import type { ModelRequest, ModelResult } from "./model";
import { byParts } from "./jointCall";
import { addRule, commit, getLibraryDish, listRules, listSlotDays, upsertLibrary, upsertSlot, type LibraryInput, type Rule, type RuleInput, type SlotInput } from "./slotStore";
import { fixtureWrite } from "./route/savePoint";
const { saveSlotDay } = fixtureWrite;
import { DELIVER_PROMPT, FESTIVAL_PROMPT } from "./routines/weekly-plan";
import { CATALOG_READ } from "./fillWeek";
import { factsOf, type Week } from "./planChecks";
import { CONTAINS_SYSTEM as SETUP_CONTAINS_SYSTEM } from "./setup";
import { SCORES_PURPOSE } from "./score/sections";
import { tierOf } from "./modelTiers";
/** A joint call's sections come back with the joint call's tier (the highest of them): a call is never below its own. */
const RANK = { fast: 0, balanced: 1, best: 2 } as const;
import { BASE_TAGS } from "./db/constants";

const MON = "2026-11-30", TODAY = "2026-11-29";
const WEEK = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
const quiet = () => {};
/** The one-time move to the one meaning model (as at boot), for a fixture saved the old way. */
const migrate = (k: { kit: { sqlite: any; db: any } }) => migrateMeaning(k.kit.sqlite, k.kit.db, new Date(2026, 10, 29, 11, 0), quiet);
const READ = ["egg", "meat", "fish", "onion_garlic", "nuts", "peanut", "sugar", "white_rice", "dairy"];
const T = (...parts: MealTemplate["parts"]): MealTemplate => ({ parts });
/** A made-up family's meals: breakfast one of four dishes, lunch rice with a dal and a sabzi, dinner roti with a sabzi or a gravy. */
const SHAPES: Record<string, { kinds: MealKind[]; templates: MealTemplate[] }> = {
  Breakfast: { kinds: [{ name: "Poha" }, { name: "Upma" }, { name: "Idli" }, { name: "Dosa" }], templates: [T({ kind: "Poha" }), T({ kind: "Upma" }), T({ kind: "Idli" }), T({ kind: "Dosa" })] },
  Lunch: { kinds: [{ name: "Rice", staple: true }, { name: "Dal" }, { name: "Sabzi" }], templates: [T({ kind: "Rice" }, { kind: "Dal" }, { kind: "Sabzi" })] },
  Dinner: { kinds: [{ name: "Roti", staple: true }, { name: "Sabzi" }, { name: "Gravy" }], templates: [T({ kind: "Roti" }, { kind: "Sabzi" }), T({ kind: "Roti" }, { kind: "Gravy" })] },
};
const MAIN: SlotInput[] = [{ name: "Breakfast", kind: "main", order: 10, ...SHAPES.Breakfast }, { name: "Lunch", kind: "main", order: 30, ...SHAPES.Lunch },
  { name: "Dinner", kind: "main", order: 50, ...SHAPES.Dinner }];
/** The family's dishes, with their kinds: [name, kind, sub?]. */
const LIB: Record<string, [string, string, string?][]> = {
  Breakfast: [["Kanda poha", "Poha"], ["Rava upma", "Upma"], ["Idli", "Idli"], ["Masala dosa", "Dosa"], ["Plain dosa", "Dosa"], ["Batata poha", "Poha"]],
  Lunch: [["Rice", "Rice"], ["Dal tadka", "Dal", "Dal"], ["Moong dal", "Dal", "Dal"], ["Masoor dal", "Dal", "Dal"], ["Toor dal", "Dal", "Dal"], ["Aloo gobi", "Sabzi"], ["Bhindi sabzi", "Sabzi"],
    ["Lauki sabzi", "Sabzi"], ["Jeera aloo", "Sabzi"], ["Cabbage sabzi", "Sabzi"], ["Beans sabzi", "Sabzi"], ["Tinda sabzi", "Sabzi"]],
  Dinner: [["Phulka", "Roti"], ["Palak paneer", "Gravy"], ["Aloo matar", "Gravy"], ["Malai kofta", "Gravy"], ["Matar paneer", "Gravy"]],
};

type Call = { req: ModelRequest; user: any };
/** A fake model by purpose: `contains`, `careful` (default: has nothing), `guests`, `day` (ingredients), `events`. */
function fakeModel(h: { contains?: (u: any) => unknown; careful?: (u: any) => unknown; guests?: (u: any) => unknown; day?: (u: any) => unknown; events?: (u: any) => unknown;
  wait?: number } = {}) {
  const calls: Call[] = [];
  const wrap = (v: unknown): ModelResult => (v && typeof v === "object" && "ok" in (v as object) ? v as ModelResult : { ok: true, json: v, model: "fake" });
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const user = JSON.parse(req.user);
    calls.push({ req, user });
    if (h.wait) await Bun.sleep(h.wait);
    const p = req.purpose ?? "";
    if (p.includes("carefully")) return wrap((h.careful ?? ((u: any) => ({ dishes: u.dishes.map((d: string) => ({ dish: d, has: [] })) })))(user));
    if (p.includes("contain")) return wrap((h.contains ?? (() => ({})))(user));
    if (p.includes("guests")) return wrap((h.guests ?? (() => ({ rules: [] })))(user));
    if (p.includes("calendar")) return wrap((h.events ?? (() => ({ changes: [] })))(user));
    return wrap((h.day ?? ingredients)(user));
  };
  const of = (s: string) => calls.filter((c) => (c.req.purpose ?? "").includes(s));
  return { model, calls, contains: () => of("contain").filter((c) => !c.req.purpose!.includes("carefully")), careful: () => of("carefully"), days: () => of("ingredients"),
    events: () => of("calendar"), guests: () => of("guests") };
}
const ingredients = (u: any) => ({ dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: d.name.toLowerCase(), amount: 200, unit: "g", tags: [] }] })) });

async function home(o: { people?: [string, string][]; slots?: SlotInput[]; lib?: Record<string, [string, string, string?][]>; library?: LibraryInput[]; rules?: RuleInput[];
  seed?: { slot: string; dishes: string[] }[]; history?: { date: string; slot: string; dishes: string[]; status: "planned" | "confirmed" }[]; newPerWeek?: number } = {}) {
  const k = await boot({ now: () => new Date(2026, 10, 29, 11, 0) });
  for (const [name, group] of o.people ?? [["Asha", "adult"], ["Ravi", "adult"], ["Kabir", "child"]]) await k.op("set_person", { name, group });
  if (o.newPerWeek !== undefined) k.kit.sqlite.run(`INSERT INTO _settings (id, created_at, updated_at, updated_by, key, value, scope) VALUES ('n1', '', '', 'app', 'new_dishes_per_week', ?, 'owner')`, [JSON.stringify(o.newPerWeek)]);
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const s of o.slots ?? MAIN) upsertSlot(tx, s, "app", ch);
    for (const [slot, rows] of Object.entries(o.lib ?? LIB)) for (const [name, kind, sub] of rows)
      upsertLibrary(tx, { name, slot, kind, sub: sub ?? null, origin: "setup_named", contains: [], contains_read: READ }, "app", ch);
    for (const d of o.library ?? []) upsertLibrary(tx, { contains_read: READ, ...d }, "app", ch);
    for (const r of o.rules ?? []) addRule(tx, r, "app", ch);
    for (const s of o.seed ?? []) saveSlotDay(tx, { date: null, slot: s.slot, dishes: s.dishes.map((dish) => ({ dish })) }, "app", ch);
    for (const h of o.history ?? []) saveSlotDay(tx, { date: h.date, slot: h.slot, status: h.status, dishes: h.dishes.map((dish) => ({ dish })) }, "app", ch);
  });
  const plan = (model: (r: ModelRequest) => Promise<ModelResult>, x: { household?: unknown; peers?: any; log?: (l: string) => void; suggest_new?: boolean;
    scope?: Scope } = {}) =>
    // (A joint call, jointCall.ts, answered part by part: the fakes answer one question by its purpose.)
    makePlan({ db: k.kit.db, emit: k.kit.emitChange, model: byParts(model), weekStart: MON, today: TODAY, basePath: "/a/t", log: x.log ?? quiet, household: x.household, peers: x.peers,
      sqlite: k.kit.sqlite, suggest_new: x.suggest_new, scope: x.scope });
  const week = () => listSlotDays(k.kit.db, { from: MON, to: WEEK[6] });
  const at = (date: string, slot: string) => week().find((d) => d.date === date && d.slot === slot);
  const dishesAt = (date: string, slot: string) => at(date, slot)?.dishes.map((d) => d.dish) ?? [];
  return { ...k, plan, week, at, dishesAt };
}
const STAPLES = ["Rice", "Phulka"];

/** 4.6 (plates.ts): a person's own dishes at a home meal that day, the dishes marked for them. */
const ownOf = (k: { at: (d: string, slot: string) => { dishes: { dish: string; for_people: string[] }[] } | undefined }, d: string, slot: string, who: string) =>
  (k.at(d, slot)?.dishes ?? []).filter((x) => x.for_people.some((p) => p === who)).map((x) => x.dish);

describe("make_plan: the week filled by code from the templates", () => {
  it("the model is asked to choose every meal at once (a week: two calls, 4 days and 3); the dishes' ingredients are asked once for the week; every slot-day saved planned, with ingredients; the week by day in the message", async () => {
    const k = await home();
    const f = fakeModel();
    const lines: string[] = [];
    const r = await k.plan(f.model, { log: (l) => lines.push(l) });
    if (!r.ok) throw new Error(r.say);
    // (and, once per dish, how it is made: blocks.ts; the cook's sessions estimated: visitTime.ts)
    // Exp.4: the model chooses every meal of the range at once (a week split by days: 4 and 3, asked together; here unanswered,
    // the test's fill stands in) and scores them atomically; beside those, as before.
    const judged = (p: string) => p === "meal plan: choose dishes" || p.startsWith("meal plan: score ");
    expect(f.calls.map((c) => c.req.purpose).filter((p) => p === "meal plan: choose dishes")).toHaveLength(2);
    // (Read beside the scores, in no set order; how the dishes the repair brought are made is read once more after it.)
    const rest = f.calls.map((c) => c.req.purpose).filter((p) => p !== "meal plan: cooking time per visit" && !judged(p!));
    expect([...new Set(rest)].sort()).toEqual(["meal plan: how dishes are made", "meal plan: requirements", "meal plan: the dishes' ingredients"]);
    expect(rest.filter((p) => p === "meal plan: how dishes are made").length).toBeLessThanOrEqual(2);
    expect(f.days().every((c) => c.req.tier === "balanced" && c.req.system === INGREDIENT_SYSTEM)).toBe(true);
    expect(k.week()).toHaveLength(21);
    for (const d of k.week()) {
      expect(d.status).toBe("planned");
      expect(d.people).toEqual(["Asha", "Ravi", "Kabir"]);
      expect(d.dishes.length).toBeGreaterThan(0);
      for (const x of d.dishes) expect(x.ingredients.length).toBeGreaterThan(0);
    }
    // Every lunch is the family's plate: rice, a dal, a sabzi; every dinner roti with a sabzi or a gravy.
    for (const d of WEEK) {
      expect(k.dishesAt(d, "Lunch")).toHaveLength(3);
      expect(k.dishesAt(d, "Lunch")[0]).toBe("Rice");
      expect(k.dishesAt(d, "Dinner")).toHaveLength(2);
      expect(k.dishesAt(d, "Dinner")[0]).toBe("Phulka");
    }
    expect(r.message).toContain("Your week is planned.");
    expect(r.message).toContain(`*Monday*\nBreakfast: ${k.dishesAt(MON, "Breakfast").join(", ")}\nLunch: ${k.dishesAt(MON, "Lunch").join(", ")}\nDinner:`);
    expect(r.message).toContain("[Week page](/a/t/?flock_scope=app#/week?week=2026-11-30)");
    expect(r.intro).toContain("How it works");
    expect(lines.some((l) => l.startsWith("filled 21 slot-days in "))).toBe(true);
  });

  it("the owner's rules hold over the week: no dish two days running, none at two meals a day, none twice on a plate, never a bare category", async () => {
    const k = await home();
    await k.plan(fakeModel().model);
    const nonStaple = (d: string) => [...k.dishesAt(d, "Breakfast"), ...k.dishesAt(d, "Lunch"), ...k.dishesAt(d, "Dinner")].filter((x) => !STAPLES.includes(x));
    for (let i = 0; i < 7; i++) {
      const today = nonStaple(WEEK[i]);
      expect(new Set(today).size).toBe(today.length);
      if (i) for (const x of today) expect(nonStaple(WEEK[i - 1])).not.toContain(x);
      for (const x of today) expect(["Sabzi", "Dal", "Gravy"]).not.toContain(x);
    }
    // The family's own dishes first: the first lunch sabzis are theirs.
    const sabzis = WEEK.map((d) => k.dishesAt(d, "Lunch")[2]);
    expect(sabzis.slice(0, 4).every((x) => LIB.Lunch.some(([n]) => n === x))).toBe(true);
  });

  it("a meal set up before templates is planned from its seed plates: the rice and curd on every plate, a part per dish", async () => {
    const k = await home({ slots: [MAIN[0], { name: "Lunch", kind: "main", order: 30 }, MAIN[2]],
      lib: { ...LIB, Lunch: [["Rice", "Rice"], ["Curd", "Curd"], ["Drumstick sambar", "Rice curry", "Sambar"], ["Arachuvitta sambar", "Rice curry", "Sambar"], ["Tomato rasam", "Rice curry", "Rasam"]] },
      seed: [1, 2, 3].map(() => ({ slot: "Lunch", dishes: ["Rice", "Drumstick sambar", "Curd"] })) });
    // Task 10: a meal with no templates plans nothing now; the one-time migration reads its templates off its seed plates.
    expect(migrate(k)).toBe("migrated");
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    for (const d of WEEK) {
      const p = k.dishesAt(d, "Lunch");
      expect(p[0]).toBe("Rice");
      expect(p.at(-1)).toBe("Curd");
      expect(p).toHaveLength(3);
      expect(p[1].toLowerCase()).toContain("sambar");
    }
  });

  it("a later week is guided by what was had: last week's dishes come last", async () => {
    const k = await home({ history: [{ date: "2026-11-29", slot: "Lunch", status: "planned", dishes: ["Rice", "Dal tadka", "Aloo gobi"] },
      { date: "2026-11-28", slot: "Lunch", status: "confirmed", dishes: ["Rice", "Moong dal", "Bhindi sabzi"] }] });
    await k.plan(fakeModel().model);
    const mon = k.dishesAt(MON, "Lunch");
    for (const x of ["Dal tadka", "Aloo gobi", "Moong dal", "Bhindi sabzi"]) expect(mon).not.toContain(x);
  });

  it("a disliked dish and a dropped untried one are never planned", async () => {
    const k = await home({ library: [{ name: "Karela sabzi", slot: "Lunch", kind: "Sabzi", disliked: true }, { name: "Reel sabzi", slot: "Lunch", kind: "Sabzi", untried: true, offers: 2, origin: "family_added" }] });
    await k.plan(fakeModel().model);
    for (const d of k.week()) for (const x of d.dishes) expect(["Karela sabzi", "Reel sabzi"]).not.toContain(x.dish);
  });

  it("a pinned dish is on its days only; a dish said once a week comes once", async () => {
    const k = await home({ slots: [{ ...MAIN[0], templates: [...SHAPES.Breakfast.templates, T({ kind: "Paratha" })] }, MAIN[1], MAIN[2]],
      library: [{ name: "Aloo paratha", slot: "Breakfast", kind: "Paratha", days: ["Sat", "Sun"] }, { name: "Rajma", slot: "Lunch", kind: "Dal", sub: "Rajma/Chole", frequency: "1/week" }] });
    await k.plan(fakeModel().model);
    expect(WEEK.filter((d) => k.dishesAt(d, "Breakfast").includes("Aloo paratha"))).toEqual([WEEK[5], WEEK[6]]);
    expect(WEEK.filter((d) => k.dishesAt(d, "Lunch").includes("Rajma")).length).toBeLessThanOrEqual(1);
  });
});

describe("make_plan: new dishes (kinds model rule 4)", () => {
  const FEW = { ...LIB, Lunch: [["Rice", "Rice"], ["Dal tadka", "Dal", "Dal"], ...LIB.Lunch.filter(([, kind]) => kind === "Sabzi")] as [string, string, string?][] };
  it("only once the family's own have come: of the part's kind, saved untried with an offer each placement, said with the dish of theirs it stands in for", async () => {
    // Task 10: their bare "dal" names one dish (a `dish` part): the kind's other items are new (a kind part without a dish
    // counts the catalog's items as theirs).
    const k = await home({ lib: FEW, slots: [MAIN[0], { ...MAIN[1], templates: [T({ kind: "Rice" }, { kind: "Dal", dish: "Dal tadka" }, { kind: "Sabzi" })] }, MAIN[2]] });
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    const dals = WEEK.map((d) => k.dishesAt(d, "Lunch")[1]);
    expect(dals[0]).toBe("Dal tadka");
    const news = k.week().flatMap((d) => d.dishes.filter((x) => x.new).map((x) => x.dish));
    expect(news.length).toBeGreaterThan(0);
    for (const n of news) {
      const row = getLibraryDish(k.kit.db, n, k.week().find((d) => d.dishes.some((x) => x.dish === n))!.slot)!;
      expect(row).toMatchObject({ origin: "planner_suggested", suggested: true, untried: true, catalog_item: n });
      expect(row.kind).toBeString();
    }
    const untried = () => k.rows("library").filter((x: any) => x.untried === 1);
    const placements = (name: string) => k.week().filter((d) => d.dishes.some((x) => x.dish === name)).length;
    for (const row of untried()) expect(row.offers).toBe(placements(row.name));
    const newDal = news.find((n) => dals.includes(n))!;
    expect(r.message).toContain("New this week: ");
    expect(r.message).toMatch(new RegExp(`${newDal} on \\w{3}[^(]*\\(like your Dal tadka\\)`));
    // Planned again: the offers of the placements it replaces are taken back first.
    await k.plan(fakeModel().model);
    for (const row of untried()) expect(row.offers).toBeLessThanOrEqual(Math.max(placements(row.name), 1));
  });

  it("the family's new-dishes setting caps them when they set it; a slot-day set to no new dish gets none", async () => {
    const none = await home({ lib: FEW, newPerWeek: 0 });
    await none.plan(fakeModel().model);
    expect(none.week().flatMap((d) => d.dishes).filter((x) => x.new)).toEqual([]);
    const k = await home({ lib: FEW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => saveSlotDay(tx, { date: WEEK[1], slot: "Lunch", people: ["Asha", "Ravi", "Kabir"], new_dishes_allowed: 0, edited: true }, "app", ch));
    await k.plan(fakeModel().model);
    expect(k.at(WEEK[1], "Lunch")!.dishes.filter((x) => x.new)).toEqual([]);
    expect(k.dishesAt(WEEK[1], "Lunch")).toHaveLength(3);
  });

  it("with no new-dishes setting row, the manifest's declared default (2) caps the distinct new dishes (OD1)", async () => {
    const k = await home({ lib: FEW, slots: [MAIN[0], { ...MAIN[1], templates: [T({ kind: "Rice" }, { kind: "Dal", dish: "Dal tadka" }, { kind: "Sabzi" })] }, MAIN[2]] });
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    const news = new Set(k.week().flatMap((d) => d.dishes.filter((x) => x.new).map((x) => x.dish)));
    expect(news.size).toBeGreaterThan(0);
    expect(news.size).toBeLessThanOrEqual(2);
  });

  it("a part they named as a category (\"dal\", \"sabzi\") is filled with real dishes of it, theirs: none new, none a bare word", async () => {
    const k = await home({ lib: { ...LIB, Lunch: [["Rice", "Rice"], ["Dal", "Dal", "Dal"], ["Sabzi", "Sabzi", "Sabzi"]] } });
    // Task 10: the raw category rows become their parts' words by the one-time migration (as at boot).
    expect(migrate(k)).toBe("migrated");
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    for (const d of WEEK) {
      const p = k.at(d, "Lunch")!.dishes;
      expect(p).toHaveLength(3);
      expect(p.map((x) => x.dish)).not.toContain("Dal");
      expect(p.map((x) => x.dish)).not.toContain("Sabzi");
      expect(p.every((x) => !x.new)).toBe(true);
    }
  });

  it("\"suggest some\" for a meal with none of theirs: a plain plate of that meal, every part a real dish", async () => {
    const k = await home({ slots: [MAIN[0], MAIN[1], { name: "Dinner", kind: "main", order: 50 }], lib: { Breakfast: LIB.Breakfast, Lunch: LIB.Lunch } });
    const r = await k.plan(fakeModel().model, { suggest_new: true });
    if (!r.ok) throw new Error(r.say);
    for (const d of WEEK) {
      const p = k.dishesAt(d, "Dinner");
      expect(p.length).toBeGreaterThanOrEqual(3);
      for (const x of p) expect(["Sabzi", "Dal"]).not.toContain(x);
      // Task 10: the dishes of a meal they said to suggest for are new (not counted as theirs), its staple aside.
      expect(k.at(d, "Dinner")!.dishes.filter((x) => x.new).length).toBeGreaterThanOrEqual(1);
    }
    // The plain plate is for that plan only: never saved as their templates.
    expect(k.rows("slots").find((x: any) => x.name === "Dinner").templates).toBeNull();
  });

  // H9: library rows are per meal (§5.3); a category item placed at two meals is the family's at both.
  it("a category item placed at a second meal gets its library row there too, theirs at both", async () => {
    const k = await home({
      slots: [{ name: "Breakfast", kind: "main", order: 10, days: ["Mon", "Tue", "Wed"], templates: [T({ kind: "Idli" }, { kind: "Rice curry", sub: "Sambar" })] },
        { name: "Lunch", kind: "main", order: 30, days: ["Thu", "Fri", "Sat", "Sun"], templates: [T({ kind: "Rice" }, { kind: "Rice curry", sub: "Sambar" })] }],
      lib: { Breakfast: [["Idli", "Idli"]], Lunch: [["Rice", "Rice"]] },
      // Two sambars left of the catalog's, and the meals on different days: each sambar comes at both meals.
      library: ["Drumstick sambar", "Mixed vegetable sambar", "Onion sambar", "Brinjal sambar", "Okra sambar", "Tiffin sambar"]
        .map((name) => ({ name, slot: "Lunch", kind: "Rice curry", sub: "Sambar", origin: "setup_named" as const, disliked: true })) });
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    const sambarAt = (slot: string) => new Set(WEEK.flatMap((d) => k.dishesAt(d, slot)).filter((x) => x.endsWith("sambar")));
    const both = [...sambarAt("Breakfast")].filter((x) => sambarAt("Lunch").has(x));
    expect(both.length).toBeGreaterThan(0);
    for (const slot of ["Breakfast", "Lunch"]) for (const x of sambarAt(slot)) expect(getLibraryDish(k.kit.db, x, slot)).toMatchObject({ slot, suggested: false });
  });
});

describe("make_plan: hard rules per person, fail closed", () => {
  const GRANDMA: RuleInput = { hard: true, what: "veg", who: "Nani", quote: "Nani is vegetarian" };
  const people: [string, string][] = [["Asha", "adult"], ["Nani", "elder"]];
  const FISH_LUNCH: SlotInput = { name: "Lunch", kind: "main", order: 30, 
    templates: [T({ kind: "Rice" }, { kind: "Fish & seafood" }, { kind: "Dal" })] };

  it("a fish lunch with a vegetarian grandmother: the fish is not for her, she has her own dish for its part, the fish stays in the fish curry", async () => {
    const k = await home({ people, rules: [GRANDMA], slots: [MAIN[0], FISH_LUNCH, MAIN[2]],
      library: [{ name: "Rohu curry", slot: "Lunch", kind: "Fish & seafood", sub: "Fish curry", contains: ["fish"] }] });
    const f = fakeModel({ day: (u) => ({ dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: d.name === "Rohu curry" ? "rohu" : d.name.toLowerCase(), amount: 200, unit: "g", tags: d.name === "Rohu curry" ? ["fish"] : [] }] })) }) });
    const r = await k.plan(f.model);
    if (!r.ok) throw new Error(r.say);
    const mon = k.at(MON, "Lunch")!.dishes;
    const fish = mon.find((d) => d.dish === "Rohu curry")!;
    expect(fish.not_for).toEqual(["Nani"]);
    expect(fish.ingredients.map((i) => i.item)).toEqual(["rohu"]);
    expect(mon.filter((d) => d.dish !== "Rice" && !d.not_for.length).length).toBeGreaterThanOrEqual(2);
    expect(r.message).toContain("Rohu curry (not for Nani)");
    const week = (await k.owner("GET", `/api/weeks/${MON}`)).body;
    expect(week.days[0].meals.find((m: any) => m.slot === "Lunch").dishes.find((d: any) => d.name === "Rohu curry").not_for).toEqual(["Nani"]);
    // Never a fish or meat dish given to her: whatever is not marked not for her has none.
    for (const d of k.week()) for (const x of d.dishes) if (!x.not_for.includes("Nani")) expect(x.dish).not.toMatch(/fish|chicken|mutton|prawn|rohu|macher|meen/i);
  });

  it("a dish setup never read is read first; still not known, it stays hers and she gets a dish of her own", async () => {
    const k = await home({ people, rules: [GRANDMA], slots: [MAIN[0], { name: "Lunch", kind: "main", order: 30, templates: [T({ kind: "Rice" }, { items: ["Mystery curry"] })] }, MAIN[2]],
      library: [{ name: "Mystery curry", slot: "Lunch", contains: [], contains_read: [] }] });
    const f = fakeModel({ contains: (u) => Object.fromEntries(u.dishes.map((d: string) => [d, {}])) });
    const r = await k.plan(f.model);
    expect(f.contains()[0].user.dishes).toEqual(["Mystery curry"]);
    expect(f.contains()[0].req.system).toBe(CONTAINS_SYSTEM);
    const mon = k.at(MON, "Lunch")!.dishes;
    // one meaning model: unknown = ask (planChecks.ruleUnknowns), never a block
    expect(mon.find((x) => x.dish === "Mystery curry")!.not_for).toEqual([]);
    expect(mon.some((x) => x.dish !== "Rice" && !x.not_for.includes("Nani"))).toBe(true);
    if (r.ok) expect((r.unmet ?? []).filter((u) => u.includes("nothing"))).toEqual([]);
  });

  it("a read that says chicken but not meat still counts as meat (a tag's family is added)", async () => {
    const k = await home({ people, rules: [GRANDMA], slots: [MAIN[0], { name: "Lunch", kind: "main", order: 30, templates: [T({ kind: "Rice" }, { items: ["House special"] })] }, MAIN[2]],
      library: [{ name: "House special", slot: "Lunch", contains: [], contains_read: [] }] });
    const f = fakeModel({ contains: (u) => Object.fromEntries(u.dishes.map((d: string) => [d, { chicken: true, meat: false, fish: false, egg: false }])) });
    await k.plan(f.model);
    expect(k.at(MON, "Lunch")!.dishes.find((x) => x.dish === "House special")!.not_for).toEqual(["Nani"]);
  });

  it("library dishes setup never read are read before the week is planned; a dish the catalog knows needs no read", async () => {
    const k = await home({ people, rules: [{ hard: true, what: "veg", quote: "we are vegetarian" }],
      library: [{ name: "Grandma's kootu", slot: "Lunch", kind: "Sabzi", contains: [], contains_read: [] }, { name: "Aloo gobi", slot: "Lunch", kind: "Sabzi", contains: [], contains_read: [] }] });
    const f = fakeModel({ contains: (u) => Object.fromEntries(u.dishes.map((d: string) => [d, { egg: false, meat: false, fish: false, onion_garlic: false }])) });
    const r = await k.plan(f.model);
    expect(r.ok).toBe(true);
    const read = f.contains().flatMap((c) => c.user.dishes);
    expect(read).toContain("Grandma's kootu");
    expect(read).not.toContain("Aloo gobi");
    expect(getLibraryDish(k.kit.db, "Grandma's kootu", "Lunch")!.contains_read.sort()).toEqual(["egg", "fish", "meat", "onion_garlic"]);
  });

  it("guests' food rules are read once into tags: a fish-only dinner for vegetarian guests gets a dish of theirs beside", async () => {
    const k = await home({ slots: [MAIN[0], MAIN[1], { name: "Dinner", kind: "main", order: 50, templates: [T({ kind: "Roti" }, { items: ["Fish fry"] })] }],
      library: [{ name: "Fish fry", slot: "Dinner", kind: "Fish & seafood", contains: ["fish"] }] });
    const SAT = WEEK[5];
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => saveSlotDay(tx, { date: SAT, slot: "Dinner", people: ["Asha", "Ravi", "Kabir"], guests: [{ count: 4, rules: ["Vegetarian"] }], edited: true, dishes: [] }, "app", ch));
    const f = fakeModel({ guests: () => ({ rules: [{ rule: "vegetarian", never: ["meat", "fish", "unknown_tag"] }] }) });
    await k.plan(f.model);
    expect(f.guests()).toHaveLength(1);
    expect(f.guests()[0].req.system).toBe(GUESTS_SYSTEM);
    expect(f.guests()[0].user.rules).toEqual(["vegetarian"]);
    const sat = k.dishesAt(SAT, "Dinner");
    expect(sat).toContain("Fish fry");
    expect(sat.filter((x) => x !== "Fish fry" && x !== "Phulka").length).toBeGreaterThan(0);
  });

  it("a person with their own add-on that day is fed there; the add-on has its dishes", async () => {
    const k = await home({ people, rules: [GRANDMA], slots: [MAIN[0], FISH_LUNCH, MAIN[2], { name: "Nani's lunch", kind: "addon", addon_of: "Lunch", order: 60, usual_people: ["Nani"], templates: [T({ kind: "Sabzi" })] }],
      library: [{ name: "Rohu curry", slot: "Lunch", kind: "Fish & seafood", contains: ["fish"] }, ...["Lauki sabzi", "Tinda sabzi", "Turai sabzi"].map((name) => ({ name, slot: "Nani's lunch", kind: "Sabzi" }))] });
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    for (const d of WEEK) expect(ownOf(k, d, "Lunch", "Nani").length, d).toBeGreaterThan(0);
    expect((r.unmet ?? []).filter((u) => u.includes("Nani"))).toEqual([]);
  });

  it("a soft swap with a count the week falls short of is kept by a note on some of the person's days, one a day, up to its least", async () => {
    const k = await home({ rules: [{ hard: false, what: "swap", who: "Ravi", items: ["white_rice"], to: "millet", frequency: "sometimes", quote: "millets are good for Ravi" }],
      library: [{ name: "Rice", slot: "Lunch", kind: "Rice", contains: ["white_rice"], contains_read: [...READ, "millet"] }] });
    await k.plan(fakeModel().model);
    const notes = WEEK.flatMap((d) => k.at(d, "Lunch")!.dishes.filter((x) => x.note).map((x) => `${d} ${x.dish}: ${x.note}`));
    expect(notes).toEqual([`${MON} Rice: millet in place of white rice for Ravi`, `${WEEK[1]} Rice: millet in place of white rice for Ravi`]);
  });

  it("a soft swap to one of a few ('ragi dosa or oats') is kept by any of them, his own add-on's too: no note on the family's dosa", async () => {
    const k = await home({ slots: [{ name: "Breakfast", kind: "main", order: 10, templates: [T({ kind: "Dosa" })] }, MAIN[1], MAIN[2],
      { name: "Ravi's breakfast", kind: "addon", addon_of: "Breakfast", order: 60, usual_people: ["Ravi"], templates: [T({ kind: "Dosa", dish: "Ragi dosa" }), T({ kind: "Porridge", dish: "Oats" })] }],
      library: [{ name: "Ragi dosa", slot: "Ravi's breakfast", kind: "Dosa" }, { name: "Oats", slot: "Ravi's breakfast", kind: "Porridge" }],
      rules: [{ hard: false, what: "swap", who: "Ravi", slots: ["Breakfast"], items: ["dosa"], targets: [{ type: "kind", kind: "Dosa" }], to: "ragi dosa or oats", frequency: "sometimes",
        quote: "maybe a ragi dosa or oats instead of the regular dosa" }] });
    await k.plan(fakeModel().model);
    expect(WEEK.map((d) => ownOf(k, d, "Breakfast", "Ravi").length > 0)).toEqual(WEEK.map(() => true));
    expect(WEEK.flatMap((d) => k.at(d, "Breakfast")!.dishes.filter((x) => x.note).map((x) => `${d} ${x.dish}: ${x.note}`))).toEqual([]);
  });

  it("onion and garlic: a dish is planned for the person with a note, and stays bought (kinds model rule 7)", async () => {
    const k = await home({ rules: [{ hard: true, what: "avoid", who: "Ravi", items: ["onion_garlic"], quote: "Ravi eats no onion or garlic" }],
      library: LIB.Lunch.filter(([, kind]) => kind === "Sabzi").map(([name]) => ({ name, slot: "Lunch", kind: "Sabzi", contains: ["onion_garlic"] })) });
    const f = fakeModel({ day: (u) => ({ dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "onion", amount: 50, unit: "g", tags: ["onion_garlic"] }, { item: d.name.toLowerCase(), amount: 200, unit: "g", tags: [] }] })) }) });
    await k.plan(f.model);
    const sabzi = k.at(MON, "Lunch")!.dishes[2];
    expect(sabzi.not_for).toEqual([]);
    expect(sabzi.note).toBe("make without onion and garlic, or keep Ravi's portion aside");
    expect(sabzi.ingredients.map((i) => i.item)).toContain("onion");
  });

  it("an ingredient tagged with what a person at the slot-day avoids is taken out, and a shared dish not read for it says so", async () => {
    // The family's own dishes, read for everything but sugar (a catalog item is read for every tag by its ingredients).
    const own = { ...LIB, Breakfast: [["Amma's poha", "Poha"], ["Amma's upma", "Upma"]] as [string, string][] };
    const unread = own.Breakfast.map(([name, kind]) => ({ name, slot: "Breakfast", kind, contains: [], contains_read: READ.filter((t) => t !== "sugar") }));
    const k = await home({ rules: [{ hard: true, what: "avoid", who: "Asha", items: ["sugar"], quote: "no sugar for me" }], lib: own, library: unread });
    const f = fakeModel({ day: (u) => ({ dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "rice", amount: 100, unit: "g", tags: [] },
      ...(d.slot === "Breakfast" ? [{ item: "jaggery", amount: 10, unit: "g", tags: ["sugar"] }] : [])] })) }) });
    await k.plan(f.model);
    expect(f.days()[0].user.dishes[0].tags).toEqual(["sugar"]);
    const first = k.at(MON, "Breakfast")!.dishes[0];
    expect(first.ingredients.map((i) => i.item)).toEqual(["rice"]);
    expect(first.note).toBe("no jaggery for Asha");
  });

  it("a dish read without what someone avoids says nothing of it, whatever the ingredients read tags (run y: \"Idli (no sugar for Appa)\")", async () => {
    const k = await home({ rules: [{ hard: true, what: "avoid", who: "Asha", items: ["sugar"], quote: "no sugar for me" }] });
    const f = fakeModel({ day: (u) => ({ dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "rice", amount: 100, unit: "g", tags: [] },
      { item: "sugar", amount: 5, unit: "g", tags: ["sugar"] }] })) }) });
    await k.plan(f.model);
    const notes = WEEK.flatMap((d) => ["Breakfast", "Lunch", "Dinner"].flatMap((s) => k.at(d, s)?.dishes.map((x) => x.note) ?? [])).filter(Boolean);
    expect(notes.filter((n) => n!.includes("sugar"))).toEqual([]);
    expect(k.at(MON, "Breakfast")!.dishes[0].ingredients.map((i) => i.item)).toEqual(["rice"]);
  });

  it("an ingredient the catalog knows brings the catalog's tags: coconut is no nut (run y: \"no coconut for Agastya\")", async () => {
    const own = { ...LIB, Breakfast: [["Amma's poha", "Poha"], ["Amma's upma", "Upma"]] as [string, string][] };
    const unread = own.Breakfast.map(([name, kind]) => ({ name, slot: "Breakfast", kind, contains: [], contains_read: READ.filter((t) => t !== "nuts" && t !== "peanut") }));
    const k = await home({ rules: [{ hard: true, what: "avoid", who: "Kabir", items: ["nuts"], quote: "no nuts for Kabir" }], lib: own, library: unread });
    const f = fakeModel({ day: (u) => ({ dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "coconut", amount: 50, unit: "g", tags: ["nuts"] },
      { item: "cashews", amount: 10, unit: "g", tags: [] }] })) }) });
    await k.plan(f.model);
    const poha = k.at(MON, "Breakfast")!.dishes[0];
    expect(poha.ingredients.map((i) => i.item)).toEqual(["coconut"]);
    expect(poha.note).toBe("no cashews for Kabir");
  });
});

describe("make_plan: an add-on and a box", () => {
  it("an add-on whose only dish is had twice a week is filled on 2 days, spread apart; the other 5 have no slot-day, nothing unmet, nothing said", async () => {
    const k = await home({ slots: [...MAIN, { name: "Ravi's fish", kind: "addon", addon_of: "Dinner", order: 60, usual_people: ["Ravi"], templates: [T({ items: ["Rohu curry"] })] }],
      library: [{ name: "Rohu curry", slot: "Ravi's fish", kind: "Fish & seafood", frequency: "2/week", contains: ["fish"] }] });
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    const fish = WEEK.filter((d) => ownOf(k, d, "Dinner", "Ravi").includes("Rohu curry"));
    expect(fish).toHaveLength(2);
    expect(k.week().filter((d) => d.slot === "Ravi's fish")).toEqual([]);
    const [a, b] = fish.map((d) => Date.parse(d)).sort();
    expect((b - a) / 86_400_000).toBeGreaterThanOrEqual(2);
    expect((r.unmet ?? []).filter((u) => u.includes("Ravi's fish"))).toEqual([]);
    // Round 15 (owner: one meal, one line): his own dish is said on the meal's line, on its days only.
    expect(r.message.split("Ravi: rohu curry").length - 1).toBe(2);
    await k.plan(fakeModel().model);
    expect(WEEK.filter((d) => ownOf(k, d, "Dinner", "Ravi").includes("Rohu curry"))).toHaveLength(2);
  });

  it("a hard avoid kept to Breakfast takes its tag out of dishes in the box that replaces Breakfast", async () => {
    const k = await home({ slots: [...MAIN, { name: "Kabir's breakfast box", kind: "custom", order: 15, usual_people: ["Kabir"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"], templates: [T({ items: ["Sweet bun"] })] }],
      library: [{ name: "Sweet bun", slot: "Kabir's breakfast box", kind: "Bread", frequency: "daily" }],
      rules: [{ hard: true, what: "avoid", who: "Kabir", items: ["sugar"], slots: ["Breakfast"], quote: "no sugar for Kabir at breakfast" }] });
    const f = fakeModel({ day: (u) => ({ dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "flour", amount: 100, unit: "g", tags: [] },
      { item: "sugar", amount: 10, unit: "g", tags: ["sugar"] }] })) }) });
    await k.plan(f.model);
    // 4.6: his box's own dish is a dish of the breakfast, his.
    const bun = k.at(MON, "Breakfast")?.dishes.find((x) => x.dish === "Sweet bun")!;
    expect(bun.for_people).toEqual(["Kabir"]);
    expect(bun.ingredients.map((i) => i.item)).toEqual(["flour"]);
  });

  it("a meal added after setup has its templates derived from its dishes once, at plan time, and saved (controller, Task 10)", async () => {
    const k = await home();
    expect((await k.op("set_slot", { name: "Kabir's tiffin", kind: "custom", usual_people: ["Kabir"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"], order: 20 })).ok).toBe(true);
    expect((await k.op("add_dish", { name: "Cheese sandwich", slot: "Kabir's tiffin", quote: "he takes a cheese sandwich" })).ok).toBe(true);
    const tiffin = () => k.rows("slots").find((x: any) => x.name === "Kabir's tiffin");
    expect(tiffin().templates).toBeNull();
    const lines: string[] = [];
    const r = await k.plan(fakeModel().model, { log: (l) => lines.push(l) });
    if (!r.ok) throw new Error(r.say);
    const saved = tiffin().templates;
    expect(JSON.parse(saved).length).toBeGreaterThan(0);
    expect(lines).toContain("Kabir's tiffin: templates derived from its dishes, saved");
    expect(k.dishesAt(MON, "Kabir's tiffin")).toContain("Cheese sandwich");
    // Decided once: a second plan reads the saved templates, never derives again.
    const again: string[] = [];
    await k.plan(fakeModel().model, { log: (l) => again.push(l) });
    expect(tiffin().templates).toBe(saved);
    expect(again.some((l) => l.includes("templates derived"))).toBe(false);
  });

  it("a suggest-some week never becomes the family's templates: planned again, the meal is still asked or suggested (review fix)", async () => {
    const k = await home({ slots: [MAIN[0], MAIN[1], { name: "Dinner", kind: "main", order: 50 }], lib: { Breakfast: LIB.Breakfast, Lunch: LIB.Lunch } });
    expect((await k.plan(fakeModel().model, { suggest_new: true })).ok).toBe(true);
    const dinner = () => k.rows("slots").find((x: any) => x.name === "Dinner");
    expect(dinner().templates).toBeNull();
    // Only the planner's suggestions are at Dinner now: nothing of theirs to derive from.
    const lines: string[] = [];
    const r = await k.plan(fakeModel().model, { log: (l) => lines.push(l) });
    expect(dinner().templates).toBeNull();
    expect(lines.some((l) => l.includes("templates derived"))).toBe(false);
    if (!r.ok) throw new Error(r.say);
    expect(r.asked![0]).toContain("dinner");
    expect((await k.plan(fakeModel().model, { suggest_new: true })).ok).toBe(true);
    expect(dinner().templates).toBeNull();
  });

  it("a meal setup saved with no templates on purpose (an empty list) is never derived (review fix)", async () => {
    const k = await home({ slots: [...MAIN, { name: "Kabir's tiffin", kind: "custom", order: 20, usual_people: ["Kabir"], templates: [] }],
      library: [{ name: "Cheese sandwich", slot: "Kabir's tiffin", origin: "family_added" }] });
    const lines: string[] = [];
    await k.plan(fakeModel().model, { log: (l) => lines.push(l) });
    expect(JSON.parse(k.rows("slots").find((x: any) => x.name === "Kabir's tiffin").templates)).toEqual([]);
    expect(lines.some((l) => l.includes("templates derived"))).toBe(false);
  });

  it("a tiffin with nothing of its own told carries the family's lunch: never asked about (manual test: \"Kritika takes lunch in a tiffin\")", async () => {
    const k = await home({ slots: [...MAIN, { name: "Kritika's tiffin", kind: "custom", order: 25, usual_people: [], days: ["Mon", "Tue", "Wed", "Thu", "Fri"] }] });
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    expect(r.asked ?? []).toEqual([]);
    expect(r.message).not.toMatch(/Kritika's tiffin/);
  });
  it("a box with no dishes does not stop the plan: it is left out and named in the one question; nothing known at all is asked", async () => {
    const k = await home({ slots: [...MAIN, { name: "Snack box", kind: "custom", order: 20, usual_people: ["Kabir"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"] }] });
    const lines: string[] = [];
    const r = await k.plan(fakeModel().model, { log: (l) => lines.push(l) });
    if (!r.ok) throw new Error(r.say);
    expect(k.week().filter((d) => d.slot === "Snack box")).toEqual([]);
    expect(k.week()).toHaveLength(21);
    expect(r.asked).toHaveLength(1);
    expect(r.asked![0]).toContain("Snack box");
    expect(lines.some((l) => l.includes("no dishes known for Snack box"))).toBe(true);
    const bare = await home({ lib: {}, slots: MAIN.map((s) => ({ name: s.name, kind: s.kind, order: s.order })) });
    expect(await bare.plan(fakeModel().model)).toMatchObject({ ok: false, reason: "no_dishes" });
  });
});

describe("make_plan: allergies (owner 25 Nov)", () => {
  const ALLERGY: RuleInput = { hard: true, what: "avoid", who: "Kabir", items: ["peanut"], quote: "Kabir is allergic to peanuts" };
  const readAll = [...READ, "nuts"];
  const POHA_ONLY: SlotInput = { name: "Breakfast", kind: "main", order: 10, templates: [T({ kind: "Poha" })] };

  it("a family dish on their own plates at a slot Kabir eats is his by their word: no careful read, the note keeps his portion aside, its peanuts still bought", async () => {
    const k = await home({ rules: [ALLERGY], seed: [{ slot: "Breakfast", dishes: ["Kanda poha"] }, { slot: "Breakfast", dishes: ["Rava upma"] }],
      library: [{ name: "Kanda poha", slot: "Breakfast", kind: "Poha", contains: ["peanut"], contains_read: readAll }] });
    const f = fakeModel({ day: (u) => ({ dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: d.name === "Kanda poha" ? "peanuts" : "rice", amount: 50, unit: "g", tags: d.name === "Kanda poha" ? ["peanut"] : [] }] })) }) });
    const r = await k.plan(f.model);
    if (!r.ok) throw new Error(r.say);
    expect(f.careful().flatMap((c) => c.user.dishes)).not.toContain("Kanda poha");
    const day = WEEK.find((d) => k.dishesAt(d, "Breakfast").includes("Kanda poha"))!;
    const poha = k.at(day, "Breakfast")!.dishes.find((x) => x.dish === "Kanda poha")!;
    expect(poha.not_for).toEqual([]);
    expect(poha.note).toBe("Kabir's Kanda poha without peanut");
    expect(poha.ingredients.map((i) => i.item)).toEqual(["peanuts"]);
  });

  it("a dish not known for his allergy is planned and asked, allergy first: no careful read, never kept from him unasked", async () => {
    // one meaning model: unknown = ask (was: every other dish read carefully on the balanced tier, one that may have it not his)
    const k = await home({ rules: [ALLERGY, { hard: true, what: "no_eggs", who: "Ravi", quote: "Ravi doesn't eat eggs" }],
      slots: [{ name: "Breakfast", kind: "main", order: 10, templates: [T({ items: ["Grandma's poha"] })] }, MAIN[1], MAIN[2]],
      library: [{ name: "Grandma's poha", slot: "Breakfast", kind: "Poha", contains: [], contains_read: [] }] });
    const f = fakeModel();
    const r = await k.plan(f.model);
    if (!r.ok) throw new Error(r.say);
    expect(f.calls.some((c) => c.req.purpose === "meal plan: what dishes contain, carefully (allergies)")).toBe(false);
    expect(f.calls.filter((c) => c.req.purpose !== SCORES_PURPOSE && RANK[c.req.tier] < RANK[tierOf(c.req.purpose ?? "")]).map((c) => `${c.req.purpose} ${c.req.tier}`)).toEqual([]);
    // The family's own dish, read and still not known: planned for everyone, nobody kept from it.
    for (const d of WEEK) expect(k.at(d, "Breakfast")!.dishes.find((x) => x.dish === "Grandma's poha")!.not_for).toEqual([]);
    // Asked once for the week, the allergy first.
    expect(r.asked).toHaveLength(1);
    expect(r.asked![0]).toBe("Is the Grandma's poha OK for Kabir, no peanut and is the Grandma's poha OK for Ravi, no egg?");
  });

  it("a careful read that leaves a dish out no longer counts as having it: the catalog's word decides", async () => {
    const k = await home({ rules: [ALLERGY], slots: [POHA_ONLY, MAIN[1], MAIN[2]], lib: { ...LIB, Breakfast: [["Kanda poha", "Poha"], ["Batata poha", "Poha"]] }, newPerWeek: 0 });
    const f = fakeModel({ careful: (u) => ({ dishes: u.dishes.filter((d: string) => d !== "Kanda poha").map((d: string) => ({ dish: d, has: [] })) }) });
    await k.plan(f.model);
    // one meaning model: unknown = ask; the careful read is not read by the checks (Kanda poha's peanuts can be left out)
    for (const d of WEEK) for (const x of k.at(d, "Breakfast")!.dishes) expect(x.not_for).toEqual([]);
  });
});

describe("make_plan: plan and ask (one meaning model, Task 10)", () => {
  const GS = "Gowri Shankar";
  const FAM: [string, string][] = [["Asha", "adult"], [GS, "elder"], ["Agastya", "child"]];
  const NO_EGG: RuleInput = { hard: true, what: "no_eggs", who: GS, quote: "Dad doesn't eat egg" };

  it("no careful read: one ingredients call for the week, and unknowns asked in the one question", async () => {
    const k = await home({ people: FAM, rules: [NO_EGG], slots: [MAIN[0], { name: "Lunch", kind: "main", order: 30, templates: [T({ kind: "Rice" }, { items: ["Kadhi"] })] }, MAIN[2]],
      library: [{ name: "Kadhi", slot: "Lunch", kind: "Rice curry", contains: [], contains_read: [] }] });
    const f = fakeModel();
    const r = await k.plan(f.model);
    if (!r.ok) throw new Error(r.say);
    expect(f.calls.map((c) => c.req.purpose)).not.toContain("meal plan: what dishes contain, carefully (allergies)");
    expect(f.days()).toHaveLength(1);
    expect(f.calls.filter((c) => c.req.purpose !== SCORES_PURPOSE && RANK[c.req.tier] < RANK[tierOf(c.req.purpose ?? "")]).map((c) => `${c.req.purpose} ${c.req.tier}`)).toEqual([]);
    expect(k.at(MON, "Lunch")!.dishes.find((x) => x.dish === "Kadhi")!.not_for).toEqual([]);
    expect(r.asked).toHaveLength(1);
    expect(r.asked![0]).toContain("OK for");
    expect(r.asked![0]).toBe("Is the Kadhi OK for Gowri Shankar, no egg?");
    expect(r.message).toContain("\nIs the Kadhi OK for Gowri Shankar, no egg?\n");
  });

  it("an over-limit morning is said in the plan", async () => {
    const k = await home({ people: FAM, rules: [{ hard: true, what: "cap", per_meal: 2, slots: ["Breakfast", "Lunch"], quote: "she makes two dishes in the morning" }] });
    expect((await k.op("set_cook", { name: "Savita", days: ["Mon", "Tue", "Wed", "Thu", "Fri"], arrival: [{ at: "08:00", meals: ["Breakfast", "Lunch"] }, { at: "17:00", meals: ["Dinner"] }] })).house.cook_visits).toHaveLength(2);
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    // Breakfast's dish and lunch's dal and sabzi: 3 (rice is a staple, OD6), over her 2 on her days only; no part dropped.
    expect(r.unmet!.filter((u) => u.includes("dishes to cook, more than"))).toEqual(
      ["Mon", "Tue", "Wed", "Thu", "Fri"].map((d) => `${d} breakfast and lunch: 3 dishes to cook, more than Savita's 2`));
    expect(r.message).toContain("dishes to cook, more than Savita's 2");
    expect(k.dishesAt(MON, "Lunch")).toHaveLength(3);
  });

  it("a swap item is saved for its person", async () => {
    const swap: RuleInput = { hard: true, what: "swap", who: "Agastya", targets: [{ type: "kind", kind: "Upma" }], gives: { type: "item", item: "Pancakes", kind: null },
      quote: "Pancakes for Agastya when we make upma, he doesn't like it" };
    const k = await home({ people: FAM, rules: [swap], slots: [{ name: "Breakfast", kind: "main", order: 10, templates: [T({ kind: "Upma" })] }, MAIN[1], MAIN[2]] });
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    const mon = k.at(MON, "Breakfast")!.dishes;
    expect(mon.find((x) => x.dish === "Pancakes")).toMatchObject({ for_people: ["Agastya"] });
    expect(mon.find((x) => x.dish !== "Pancakes")!.for_people).toEqual([]);
    expect(r.message).toContain(". Agastya: pancakes");
  });

  // H11(b): a swap item is only its person's; another's rule never takes from it or notes it.
  it("a swap item's ingredients keep what someone else at the meal avoids: no note, the egg stays", async () => {
    const people: [string, string][] = [["Mira", "adult"], ["Nanu", "elder"], ["Ira", "child"]];
    const swap: RuleInput = { hard: true, what: "swap", who: "Ira", targets: [{ type: "kind", kind: "Upma" }], gives: { type: "item", item: "Bread toast", kind: null },
      quote: "Ira gets bread toast when we make upma" };
    const noEgg: RuleInput = { hard: true, what: "no_eggs", who: "Nanu", quote: "Nanu never eats egg" };
    const k = await home({ people, rules: [swap, noEgg], slots: [{ name: "Breakfast", kind: "main", order: 10, templates: [T({ kind: "Upma" })] }, MAIN[1], MAIN[2]],
      // Its row was read with no egg (the U2 case): only the day's ingredients name one.
      library: [{ name: "Bread toast", slot: "Breakfast", origin: "setup_named", contains: [], contains_read: READ }] });
    const day = (u: any) => ({ dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: d.name === "Bread toast"
      ? [{ item: "bread", amount: 4, unit: "pc", tags: [] }, { item: "egg", amount: 2, unit: "pc", tags: ["egg"] }, { item: "butter", amount: 20, unit: "g", tags: ["dairy"] }]
      : [{ item: d.name.toLowerCase(), amount: 200, unit: "g", tags: [] }] })) });
    const r = await k.plan(fakeModel({ day }).model);
    if (!r.ok) throw new Error(r.say);
    const toast = k.at(MON, "Breakfast")!.dishes.find((x) => x.dish === "Bread toast")!;
    expect(toast).toMatchObject({ for_people: ["Ira"] });
    expect(toast.note).toBeNull();
    expect(toast.ingredients.map((i: any) => i.item)).toContain("egg");
  });
  it("a swap item's own person's rule takes from it with no note: nobody else eats it (P fix round 1)", async () => {
    const people: [string, string][] = [["Mira", "adult"], ["Nanu", "elder"], ["Ira", "child"]];
    const swap: RuleInput = { hard: true, what: "swap", who: "Ira", targets: [{ type: "kind", kind: "Upma" }], gives: { type: "item", item: "Bread toast", kind: null },
      quote: "Ira gets bread toast when we make upma" };
    const noEgg: RuleInput = { hard: true, what: "no_eggs", who: "Ira", quote: "Ira never eats egg" };
    const k = await home({ people, rules: [swap, noEgg], slots: [{ name: "Breakfast", kind: "main", order: 10, templates: [T({ kind: "Upma" })] }, MAIN[1], MAIN[2]],
      library: [{ name: "Bread toast", slot: "Breakfast", origin: "setup_named", contains: [], contains_read: READ }] });
    const day = (u: any) => ({ dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: d.name === "Bread toast"
      ? [{ item: "bread", amount: 4, unit: "pc", tags: [] }, { item: "egg", amount: 2, unit: "pc", tags: ["egg"] }, { item: "butter", amount: 20, unit: "g", tags: ["dairy"] }]
      : [{ item: d.name.toLowerCase(), amount: 200, unit: "g", tags: [] }] })) });
    const r = await k.plan(fakeModel({ day }).model);
    if (!r.ok) throw new Error(r.say);
    const toast = k.at(MON, "Breakfast")!.dishes.find((x) => x.dish === "Bread toast")!;
    expect(toast.ingredients.map((i: any) => i.item)).not.toContain("egg");
    expect(toast.note).toBeNull();
  });
});

describe("make_plan: a change asks its unknowns right away (Task 10b)", () => {
  const GS = "Gowri Shankar", TUE = WEEK[1];
  const FAM: [string, string][] = [["Asha", "adult"], [GS, "elder"], ["Agastya", "child"]];
  const NO_EGG: RuleInput = { hard: true, what: "no_eggs", who: GS, quote: "Dad doesn't eat egg" };
  const PEANUT: RuleInput = { hard: true, what: "avoid", who: "Agastya", items: ["peanut"], quote: "Agastya is allergic to peanuts" };
  /** The week planned with Kadhi (never read) at lunch, so the weekly question asks about it; every other dish read. */
  async function planned(rules: RuleInput[]) {
    const k = await home({ people: FAM, rules, slots: [MAIN[0], { name: "Lunch", kind: "main", order: 30, templates: [T({ kind: "Rice" }, { items: ["Kadhi"] })] }, MAIN[2]],
      library: [{ name: "Kadhi", slot: "Lunch", kind: "Rice curry", contains: [], contains_read: [] }] });
    const week = await k.plan(fakeModel().model);
    if (!week.ok) throw new Error(week.say);
    expect(week.asked![0]).toContain("Is the Kadhi OK for ");
    return k;
  }
  /** Dinner now made of this one unread dish: a change that re-plans a dinner places it. */
  const unreadDinner = (k: Awaited<ReturnType<typeof home>>, dish: string) => commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    upsertLibrary(tx, { name: dish, slot: "Dinner", origin: "setup_named", contains: [], contains_read: [] }, "app", ch);
    upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [T({ items: [dish] })] }, "app", ch);
  });

  it("a change that places an unread dish asks about it in its reply", async () => {
    const k = await planned([NO_EGG]);
    unreadDinner(k, "Bhindi masala");
    const r = await k.plan(fakeModel().model, { scope: scopeOf("meal", [{ date: TUE, slot: "Dinner" }], "a test change") });
    if (!r.ok) throw new Error(r.say);
    expect(k.dishesAt(TUE, "Dinner")).toContain("Bhindi masala");
    // Only the slot-days this change re-planned: not the week's Kadhi, already asked.
    expect(r.asked).toEqual(["Is the Bhindi masala OK for Gowri Shankar, no egg?"]);
    expect(r.message).toContain("\n\nIs the Bhindi masala OK for Gowri Shankar, no egg?\n\nThe whole week: ");
    expect(r.message).not.toContain("Kadhi");
    expect(r.message.split("?\n")).toHaveLength(2);   // one question (the link's "?" aside)
  });

  it("an allergy unknown from a change is named first", async () => {
    const k = await planned([NO_EGG, PEANUT]);
    unreadDinner(k, "Bhindi masala");
    const r = await k.plan(fakeModel().model, { scope: scopeOf("meal", [{ date: TUE, slot: "Dinner" }], "a test change") });
    if (!r.ok) throw new Error(r.say);
    expect(r.asked).toEqual(["Is the Bhindi masala OK for Agastya, no peanut and is the Bhindi masala OK for Gowri Shankar, no egg?"]);
  });

  it("a change with no unknowns asks nothing", async () => {
    const k = await planned([NO_EGG]);
    const r = await k.plan(fakeModel().model, { scope: scopeOf("meal", [{ date: TUE, slot: "Dinner" }], "a test change") });
    if (!r.ok) throw new Error(r.say);
    expect(r.asked).toBeUndefined();
    expect(r.message).not.toContain("OK for");
    expect(r.message).not.toContain("?\n");
  });
});

describe("make_plan: the contains read reads only what is unknown (J1)", () => {
  const people: [string, string][] = [["Asha", "adult"], ["Lalitha", "elder"]];
  const NO_RICE: RuleInput = { hard: true, what: "avoid", who: "Lalitha", items: ["rice"], slots: ["Dinner"], quote: "no rice at night for Lalitha",
    targets: [{ type: "kind", kind: "Rice" }, { type: "ingredient", tag: "rice" }] };
  /** A misreading model: every dish asked has every tag asked. */
  const misread = () => fakeModel({ contains: (u) => Object.fromEntries(u.dishes.map((d: string) => [d, Object.fromEntries(u.tags.map((t: string) => [t, true]))])) });
  const DINNER: SlotInput = { name: "Dinner", kind: "main", order: 50, templates: [T({ kind: "Roti" }, { kind: "Gravy" })] };

  it("contains read skips a catalog item known by its ingredients", async () => {
    const k = await home({ people, rules: [NO_RICE], slots: [MAIN[0], MAIN[1], DINNER], lib: { ...LIB, Dinner: LIB.Dinner.filter(([n]) => n !== "Phulka") },
      library: [{ name: "Chapati", slot: "Dinner", kind: "Roti", catalog_item: "Chapati", contains: ["wheat", "dairy"], contains_read: [...CATALOG_READ] }] });
    const f = misread();
    const r = await k.plan(f.model);
    if (!r.ok) throw new Error(r.say);
    expect(f.contains().flatMap((c) => c.user.dishes)).not.toContain("Chapati");
    expect(getLibraryDish(k.kit.db, "Chapati", "Dinner")!.contains).not.toContain("white_rice");
    for (const d of WEEK) expect(k.at(d, "Dinner")!.dishes.find((x) => x.dish === "Chapati")?.not_for ?? []).toEqual([]);
  });

  it("contains read asks a dish only its unread tags and keeps what was read", async () => {
    // "besan": an ingredient tag no catalog ingredient brings, so a dish read for the base tags is still not read for it.
    const k = await home({ people, rules: [{ hard: true, what: "avoid", who: "Lalitha", items: ["besan"], quote: "Lalitha keeps off besan",
      targets: [{ type: "ingredient", tag: "besan" }] }], slots: [MAIN[0], { name: "Lunch", kind: "main", order: 30, templates: [T({ kind: "Rice" }, { items: ["Kadhi pakora"] })] }, MAIN[2]],
      library: [{ name: "Kadhi pakora", slot: "Lunch", contains: [], contains_read: [...BASE_TAGS] }] });
    const f = fakeModel({ contains: (u) => Object.fromEntries(u.dishes.map((d: string) => [d, { white_rice: true, besan: true }])) });
    const r = await k.plan(f.model);
    if (!r.ok) throw new Error(r.say);
    const asked = f.contains().filter((c) => c.user.dishes.includes("Kadhi pakora"));
    expect(asked).toHaveLength(1);
    expect(asked[0].user.tags).toEqual(["besan"]);
    expect(asked[0].req.system).toBe(SETUP_CONTAINS_SYSTEM);
    const row = getLibraryDish(k.kit.db, "Kadhi pakora", "Lunch")!;
    expect(row.contains).not.toContain("white_rice");
    expect(row.contains).toContain("besan");
    expect(row.contains_read).toContain("besan");
  });

  it("a staple named by its kind takes its everyday item's contents", async () => {
    const k = await home({ people, rules: [NO_RICE], slots: [MAIN[0], MAIN[1], DINNER], lib: { ...LIB, Dinner: LIB.Dinner.filter(([n]) => n !== "Phulka") },
      library: [{ name: "Roti", slot: "Dinner", kind: "Roti", contains: [], contains_read: [] }] });
    const f = misread();
    const r = await k.plan(f.model);
    if (!r.ok) throw new Error(r.say);
    expect(f.contains().flatMap((c) => c.user.dishes)).not.toContain("Roti");
    expect(k.at(MON, "Dinner")!.dishes.find((x) => x.dish === "Roti")!.not_for).toEqual([]);
    const row = getLibraryDish(k.kit.db, "Roti", "Dinner")!;
    const facts = factsOf({ library: [row], facts: new Map() } as unknown as Week, "Dinner", "Roti");
    expect([...facts.tags]).toEqual(["wheat"]);
  });
});

describe("make_plan: no rice is the catalog's rice tag (J9)", () => {
  it("an avoid of rice at dinner keeps an idli (rice batter, by the catalog) from its person, with no contains call", async () => {
    // Saved before J9: the ingredient "rice", which no catalog item carries.
    const NO_RICE: RuleInput = { hard: true, what: "avoid", who: "Lalitha", items: ["rice"], slots: ["Dinner"], quote: "no rice at night for Lalitha",
      targets: [{ type: "kind", kind: "Rice" }, { type: "ingredient", tag: "rice" }] };
    // The fixture's breakfast Idli (read as without white rice) is left out: this Idli is known by the catalog alone.
    const k = await home({ people: [["Asha", "adult"], ["Lalitha", "elder"]], rules: [NO_RICE], lib: { ...LIB, Breakfast: LIB.Breakfast.filter(([n]) => n !== "Idli") },
      slots: [MAIN[0], MAIN[1], { name: "Dinner", kind: "main", order: 50, templates: [T({ items: ["Idli"] })] }],
      library: [{ name: "Idli", slot: "Dinner", kind: "Idli", catalog_item: "Idli", contains: [], contains_read: [] }] });
    const f = fakeModel();
    const r = await k.plan(f.model);
    if (!r.ok) throw new Error(r.say);
    expect(f.contains().flatMap((c) => c.user.dishes)).not.toContain("Idli");
    expect(k.at(MON, "Dinner")!.dishes.find((x) => x.dish === "Idli")!.not_for).toEqual(["Lalitha"]);
  });
});

describe("make_plan: failures", () => {
  it("out of credits on a read stops at once: a plain line, nothing saved, nothing more asked", async () => {
    const k = await home({ rules: [{ hard: true, what: "veg", who: "Asha", quote: "Asha is vegetarian" }], library: [{ name: "Mystery curry", slot: "Lunch", contains: [], contains_read: [] }] });
    const f = fakeModel({ contains: () => ({ ok: false, code: "out_of_credits", message: "no credits" }) });
    const r = await k.plan(f.model);
    expect(r).toEqual({ ok: false, reason: "out_of_credits", say: expect.stringContaining("credits have run out") });
    expect(k.week()).toHaveLength(0);
    expect(f.days()).toHaveLength(0);
  });

  it("the day's budget spent while the ingredients are asked stops too, nothing saved", async () => {
    const k = await home();
    const r = await k.plan(fakeModel({ day: () => ({ ok: false, code: "daily_budget", message: "spent" }) }).model);
    expect(r).toMatchObject({ ok: false, reason: "daily_budget" });
    expect(k.week()).toHaveLength(0);
  });

  it("the ingredients are asked once more for what was left out, then saved without them and named on each of its days", async () => {
    const k = await home();
    const f = fakeModel({ day: (u) => ({ dishes: (ingredients(u) as any).dishes.filter((d: any) => d.slot !== "Breakfast") }) });
    const r = await k.plan(f.model);
    expect(f.days()).toHaveLength(2);
    expect(f.days()[1].user.dishes.every((d: any) => d.slot === "Breakfast")).toBe(true);
    if (!r.ok) throw new Error(r.say);
    const breakfasts = WEEK.flatMap((date) => k.dishesAt(date, "Breakfast").map((x) => ({ date, x })));
    expect([...r.no_ingredients!].sort()).toEqual(breakfasts.map(({ date, x }) => `${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][WEEK.indexOf(date)]} Breakfast: ${x}`).sort());
    expect(k.at(MON, "Lunch")!.dishes.every((d: any) => d.ingredients.length > 0)).toBe(true);
  });

  it("a dish on days with fewer people takes its share of the amounts", async () => {
    const k = await home();
    const f = fakeModel({ day: (u) => ({ dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "atta", amount: 300, unit: "g", tags: [] }] })) }) });
    const r = await k.plan(f.model);
    if (!r.ok) throw new Error(r.say);
    for (const d of k.week()) for (const x of d.dishes) {
      const asked = f.days()[0].user.dishes.find((y: any) => y.slot === d.slot && y.name === x.dish);
      expect(x.ingredients[0].amount).toBeCloseTo(300 * d.people.length / asked.people, 1);
    }
  });

  it("make_plan needs a Monday, a family and the slots; two runs for one week at once are one run; with no model the week is still planned", async () => {
    const k = await home();
    expect((await k.op("make_plan", { week_start: "2026-12-01" })).error).toContain("must be a Monday");
    const bare = await boot({ now: () => new Date(2026, 10, 29, 11, 0) });
    expect(await bare.op("make_plan", { week_start: MON })).toMatchObject({ ok: false, reason: "no_family" });
    await bare.op("set_person", { name: "Asha", group: "adult" });
    expect(await bare.op("make_plan", { week_start: MON })).toMatchObject({ ok: false, reason: "no_slots" });
    const f = fakeModel({ wait: 5 });
    const [a, b] = await Promise.all([k.plan(f.model), k.plan(f.model)]);
    expect(a).toEqual(b);
    expect(f.days()).toHaveLength(1);
    // Flock's op, no model to ask: planned by code, the ingredients named as missing.
    const r = await k.op("make_plan", { week_start: MON, household: { "household.weekly": [] } });
    expect(r.ok).toBe(true);
    expect(r.no_ingredients.length).toBeGreaterThan(0);
  });
});

describe("make_plan: who eats (spec §5.1)", () => {
  it("a child carrying a box of their own is not at the home lunch on those days; a parent carrying the home lunch is (owner, 25 Nov)", async () => {
    const k = await home({ slots: [...MAIN, { name: "Kabir's tiffin", kind: "custom", order: 35, usual_people: ["Kabir"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"],
      templates: [T({ items: ["Sandwich", "Pasta", "Curd rice"] })] }],
      library: ["Sandwich", "Pasta", "Curd rice"].map((name) => ({ name, slot: "Kabir's tiffin" })) });
    const weekly = [{ person: "Kabir", where: "school", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], from: "08:00", to: "14:00", lunch: "carries" },
      { person: "Ravi", where: "office", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], from: "09:00", to: "18:00", lunch: "carries" }];
    await k.plan(fakeModel().model, { household: { "household.weekly": weekly } });
    // 4.6 (plates.ts): one plate a person a meal; his packed one has his own dish on school days, said as his tiffin.
    expect(k.at(MON, "Lunch")!.people).toEqual(expect.arrayContaining(["Asha", "Ravi", "Kabir"]));
    expect(ownOf(k, MON, "Lunch", "Kabir").length).toBeGreaterThan(0);
    expect(ownOf(k, WEEK[5], "Lunch", "Kabir")).toEqual([]);
  });

  it("household.weekly: away at weekday lunch is left out Mon to Fri, home on the weekend; the fresh household wins over the payload", async () => {
    const k = await home();
    const weekly = [{ person: "Ravi", where: "office", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], from: "09:00", to: "18:00" }];
    await k.plan(fakeModel().model, { household: { "household.weekly": [] }, peers: { household: async () => ({ "household.weekly": weekly }) } });
    expect(k.at(MON, "Lunch")!.people).toEqual(["Asha", "Kabir"]);
    expect(k.at(WEEK[5], "Lunch")!.people).toEqual(["Asha", "Ravi", "Kabir"]);
    expect(k.at(MON, "Dinner")!.people).toEqual(["Asha", "Ravi", "Kabir"]);
    expect(k.at(MON, "Breakfast")!.people).toEqual(["Asha", "Ravi", "Kabir"]);
    await k.plan(fakeModel().model, { household: { "household.weekly": [{ person: "Kabir", where: "school", weekdays: ["Mon"], from: "07:30", to: "13:30", lunch: "home" },
      { person: "Ravi", where: "office", weekdays: ["Mon"], from: "09:00", to: "21:00" }, { person: "Asha", where: "night shift", weekdays: ["Mon"], from: "18:00", to: "23:00" }] } });
    expect(k.at(MON, "Breakfast")!.people).toEqual(["Asha", "Ravi", "Kabir"]);
    expect(k.at(MON, "Lunch")!.people).toEqual(["Asha", "Kabir"]);
    expect(k.at(MON, "Dinner")!.people).toEqual(["Ravi", "Kabir"]);
    await k.plan(fakeModel().model, { household: { "household.weekly": "office" } });
    expect(k.at(MON, "Lunch")!.people).toEqual(["Asha", "Ravi", "Kabir"]);
  });

  it("what setup read of weekday lunch (house.setup_state) wins over household.weekly; read tolerantly", async () => {
    const h = readHousehold({ "household.weekly": [{ person: "Ravi", where: "office", weekdays: ["Mon"], lunch: "away" }] });
    expect(withLunchSaid(h, [{ person: "Ravi", lunch: "home" }, { person: "Asha", lunch: "carries" }]).weekly).toEqual([
      { person: "Ravi", where: "office", weekdays: ["Mon"], lunch: "home" }, { person: "Asha", where: "", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], lunch: "carries" }]);
    const k = await home();
    expect(lunchSaid(k.kit.sqlite)).toEqual([]);
    const fake = { query: () => ({ get: () => ({ setup_state: JSON.stringify({ weekday_lunch: [{ person: "Asha", lunch: "away", quote: "I eat at work" }, { person: "X", lunch: "maybe" }] }) }) }) };
    expect(lunchSaid(fake)).toEqual([{ person: "Asha", lunch: "away" }]);
  });

  it("the calendar's entries go to one fast call: away and joins change the slot-days; unsure is asked; a deadline is never read", async () => {
    const k = await home();
    const events: CalendarEvent[] = [{ id: "e1", title: "Ravi to Pune", date: "2026-12-01", end_date: "2026-12-02", who: "Ravi", kind: "event" },
      { id: "e2", title: "Nani comes", date: "2026-12-05", kind: "event" }, { id: "e3", title: "Thing", date: "2026-12-03", kind: "event" },
      { id: "e4", title: "Fees due", date: "2026-12-04", kind: "deadline" }];
    const f = fakeModel({ events: () => ({ changes: [{ id: "e1", effect: "away", people: ["Ravi"], dates: ["2026-12-01", "2026-12-02"], slots: null },
      { id: "e2", effect: "joins", people: ["Nani"], dates: ["2026-12-05"], slots: ["Lunch", "Dinner"] }, { id: "e3", effect: "unsure" }] }) });
    const r = await k.plan(f.model, { peers: { calendar: async () => events } });
    expect(f.events()).toHaveLength(1);
    expect(f.events()[0].req.tier).toBe("balanced");
    expect(f.events()[0].user.entries.map((e: any) => e.id)).toEqual(["e1", "e2", "e3"]);
    expect(k.at("2026-12-01", "Breakfast")!.people).toEqual(["Asha", "Kabir"]);
    expect(k.at("2026-12-05", "Lunch")!.people).toEqual(["Asha", "Ravi", "Kabir", "Nani"]);
    expect(k.at("2026-12-05", "Breakfast")!.people).toEqual(["Asha", "Ravi", "Kabir"]);
    expect(r.ok && r.asked).toEqual(['Does "Thing" (Thu) change who eats at home?']);
    if (r.ok) expect(r.message).toContain('\nDoes "Thing" (Thu) change who eats at home?\n');
  });

  it("an entry that is part of its person's week (office, school, a weekly class) is never read nor asked; one that may change who eats is", () => {
    const weekly = readHousehold({ "household.weekly": [{ person: "Shiva", where: "office", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], from: "09:00", to: "18:00" },
      { person: "Agastya", where: "school", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], from: "08:00", to: "15:00" },
      { person: "Ankita", where: "home", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"] }] }).weekly;
    const wk = { from: MON, to: WEEK[6] };
    const ev = (title: string, who: string | null, from: string, x: Partial<{ to: string; repeat: string; start_time: string; end_time: string }> = {}) => ({ title, who, from, to: x.to ?? from, ...x });
    expect(coveredByWeek(ev("Office", "Shiva", MON, { repeat: "weekly" }), weekly, wk)).toBe(true);
    expect(coveredByWeek(ev("School", "Agastya", WEEK[1], { repeat: "weekly" }), weekly, wk)).toBe(true);
    expect(coveredByWeek(ev("Football", "Agastya", WEEK[1], { repeat: "weekly", start_time: "16:00", end_time: "17:30" }), weekly, wk)).toBe(true);
    expect(coveredByWeek(ev("Office", "Shiva", MON), weekly, wk)).toBe(true);
    expect(coveredByWeek(ev("Client call", "Shiva", MON, { start_time: "11:00", end_time: "12:00" }), weekly, wk)).toBe(true);
    expect(coveredByWeek(ev("Dinner with clients", "Shiva", WEEK[1], { start_time: "20:00", end_time: "22:00" }), weekly, wk)).toBe(false);
    expect(coveredByWeek(ev("Pune trip", "Shiva", MON, { to: WEEK[2] }), weekly, wk)).toBe(false);
    expect(coveredByWeek(ev("Football", "Agastya", WEEK[5], { repeat: "weekly" }), weekly, wk)).toBe(false);
    expect(coveredByWeek(ev("Yoga", "Ankita", MON, { repeat: "weekly" }), weekly, wk)).toBe(false);
    expect(coveredByWeek(ev("Office", null, MON, { repeat: "weekly" }), weekly, wk)).toBe(false);
    expect(coveredByWeek(ev("Office", "Shiva", MON, { repeat: "weekly" }), null, wk)).toBe(false);
    expect(coveredByWeek(ev("School run", "Shiva and Agastya", MON, { repeat: "weekly" }), weekly, wk)).toBe(true);
    expect(coveredByWeek(ev("School run", "Shiva, Ankita", MON, { repeat: "weekly" }), weekly, wk)).toBe(false);
    // Class 3: an entry that names the place but is more than the routine (a school trip, an office offsite) may take them away
    // from meals at home: read, not taken as the routine. The place alone ("Office", "Agastya school") is the routine.
    expect(coveredByWeek(ev("School trip to Udaipur", "Agastya", WEEK[3], { to: WEEK[4] }), weekly, wk)).toBe(false);
    expect(coveredByWeek(ev("Office offsite", "Shiva", WEEK[1]), weekly, wk)).toBe(false);
    expect(coveredByWeek(ev("Agastya school", "Agastya", WEEK[1]), weekly, wk)).toBe(true);
  });

  it("run 31: the routine's entries are not sent to the calendar call nor asked; the one it is unsure of is the message's only question", async () => {
    const k = await home({ people: [["Shiva", "adult"], ["Ankita", "adult"], ["Agastya", "child"]] });
    const weekly = [{ person: "Shiva", where: "office", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], from: "09:00", to: "18:00" },
      { person: "Agastya", where: "school", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], from: "08:00", to: "15:00" }];
    const routine = [["Office", "Shiva", "o1", "09:00", "18:00"], ["School", "Agastya", "s1", "08:00", "15:00"], ["Football", "Agastya", "f1", "16:00", "17:30"]] as const;
    const events: CalendarEvent[] = [
      ...WEEK.slice(0, 5).flatMap((date) => routine.map(([title, who, id, start_time, end_time]) => ({ id, title, date, repeat: "weekly", kind: "event", who, start_time, end_time }))),
      { id: "d1", title: "Dinner at the Raos", date: WEEK[3], repeat: "none", kind: "event", who: "Shiva", start_time: "20:00" }];
    const f = fakeModel({ events: () => ({ changes: [{ id: "d1", effect: "unsure" }] }) });
    const r = await k.plan(f.model, { household: { "household.weekly": weekly }, peers: { calendar: async () => events } });
    if (!r.ok) throw new Error(r.say);
    expect(f.events()).toHaveLength(1);
    expect(f.events()[0].user.entries.map((e: any) => e.id)).toEqual(["d1"]);
    expect(r.asked).toEqual(['Does "Dinner at the Raos" (Shiva, Thu) change who eats at home?']);
    expect(r.message).not.toContain("Office");
    expect(r.message.split("\n").filter((l) => l.trim().endsWith("?"))).toEqual(r.asked!);
    const g = fakeModel();
    const r2 = await k.plan(g.model, { household: { "household.weekly": weekly }, peers: { calendar: async () => events.filter((e) => e.id !== "d1") } });
    expect(g.events()).toHaveLength(0);
    expect(r2.ok && r2.asked).toBeFalsy();
  });

  it("no calendar (an older SDK, or none installed): the household's dated stays are read instead", async () => {
    expect(platformPeers({})).toEqual({});
    expect(platformPeers({ apps: { read: () => null } })).toEqual({});
    const both = platformPeers({ household: { get: async () => ({ ok: true, data: { household: { "household.weekly": [] } } }) },
      apps: { op: async () => ({ ok: false, status: 404, code: "not_installed" }) } });
    expect(await both.household!()).toEqual({ "household.weekly": [] });
    expect(await both.calendar!(MON, WEEK[6])).toBeNull();
    const peers = platformPeers({ apps: { op: async () => ({ ok: false, status: 404 }) } });
    const k = await home();
    const f = fakeModel({ events: (u) => ({ changes: [{ id: u.entries[0].id, effect: "away", people: ["Asha"], dates: ["2026-12-02"], slots: null }] }) });
    await k.plan(f.model, { household: { "household.dated": [{ person: "Asha", what: "at her sister's", from: "2026-12-02" }] }, peers });
    expect(f.events()[0].user.entries[0]).toMatchObject({ title: "at her sister's", who: "Asha", from: "2026-12-02" });
    expect(k.at("2026-12-02", "Dinner")!.people).toEqual(["Ravi", "Kabir"]);
  });

  it("Shiva's Appa fasts on Thursdays till evening, then a light dinner: off Thursday breakfast and lunch, at dinner", async () => {
    const k = await home({ people: [["Shiva", "adult"], ["Appa", "adult"]],
      rules: [{ hard: true, what: "fasting", who: "Appa", days: ["Thu"], slots: ["Breakfast", "Lunch"], fast: "total", quote: "Appa fasts on Thursdays till evening, then a light dinner" },
        { hard: false, what: "note", who: "Appa", days: ["Thu"], slots: ["Dinner"], quote: "then a light dinner" }] });
    await k.plan(fakeModel().model);
    const THU = "2026-12-03";
    expect(k.at(THU, "Breakfast")!.people).toEqual(["Shiva"]);
    expect(k.at(THU, "Lunch")!.people).toEqual(["Shiva"]);
    expect(k.at(THU, "Lunch")!.note ?? "").not.toContain("fasts: only");
    expect(k.at(THU, "Dinner")!.people).toEqual(["Shiva", "Appa"]);
    expect(k.at("2026-12-02", "Lunch")!.people).toEqual(["Shiva", "Appa"]);
  });

  it("a total fast takes the person off those meals; a food fast keeps them, with a note; a skip day is skipped, not asked", async () => {
    const k = await home({
      slots: [MAIN[0], MAIN[1], { ...MAIN[2], skip_days: [{ day: "Sun", skip: "eaten_out" }] }, { name: "Ravi's dinner", kind: "addon", addon_of: "Dinner", order: 60, usual_people: ["Ravi"],
        templates: [T({ items: ["Phulka", "Jowar roti"] })] }],
      library: ["Phulka", "Jowar roti"].map((name) => ({ name, slot: "Ravi's dinner" })),
      rules: [{ hard: true, what: "fasting", who: "Asha", days: ["Thu"], slots: ["Breakfast", "Lunch"], quote: "I fast Thursdays till evening" },
        { hard: true, what: "fasting", who: "Ravi", days: ["Mon"], fasting_food: ["fruit", "sabudana"], quote: "Monday fast, only fruit" }],
    });
    const r = await k.plan(fakeModel().model);
    expect(k.at("2026-12-03", "Lunch")!.people).toEqual(["Ravi", "Kabir"]);
    expect(k.at(MON, "Lunch")!.people).toContain("Ravi");
    expect(k.at(MON, "Lunch")!.note).toBe("Ravi fasts: only fruit, sabudana (Monday fast, only fruit)");
    expect(k.at("2026-12-06", "Dinner")).toMatchObject({ skip: "eaten_out", dishes: [] });
    expect(ownOf(k, "2026-12-05", "Dinner", "Ravi").length).toBeGreaterThan(0);
    if (r.ok) expect(r.message).toContain("Dinner: eating out");
  });

  it("a meal ordered in on its day gets no dishes; a person's own meal in place of it is still cooked, and they are never at the family's (classes 3, 4)", async () => {
    const k = await home({
      slots: [MAIN[0], MAIN[1], { ...MAIN[2], usual_people: ["Asha", "Ravi"], skip_days: [{ day: "Sat", skip: "ordered_in" }] },
        { name: "Kabir's dinner", kind: "custom", order: 55, usual_people: ["Kabir"], templates: [T({ items: ["Khichdi", "Dal rice"] })] }],
      library: ["Khichdi", "Dal rice"].map((name) => ({ name, slot: "Kabir's dinner" })),
    });
    await k.plan(fakeModel().model);
    // 4.6: the ordered-in Saturday has only his own dish (for him); every day his plate is his own dish, the family's not his.
    expect(k.at("2026-12-05", "Dinner")!.skip).toBe("ordered_in");
    expect(k.at("2026-12-05", "Dinner")!.dishes.every((x) => x.for_people.includes("Kabir"))).toBe(true);
    for (const d of WEEK) {
      expect(ownOf(k, d, "Dinner", "Kabir").length, d).toBeGreaterThan(0);
      for (const x of k.at(d, "Dinner")!.dishes.filter((y) => !y.for_people.includes("Kabir"))) expect(x.not_for, d).toContain("Kabir");
    }
  });

  it("an edited slot-day is kept: with dishes it is not planned again; without, its people, guests and occasion stay as the family set them", async () => {
    const k = await home();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      saveSlotDay(tx, { date: "2026-12-02", slot: "Lunch", people: ["Asha"], edited: true, dishes: [{ dish: "Biryani" }] }, "user:x", ch);
      saveSlotDay(tx, { date: "2026-12-03", slot: "Dinner", people: ["Asha", "Ravi", "Kabir"], guests: [{ count: 4 }], occasion: "dinner party", edited: true }, "user:x", ch);
    });
    await k.plan(fakeModel().model);
    await k.plan(fakeModel().model);
    expect(k.at("2026-12-02", "Lunch")).toMatchObject({ people: ["Asha"], edited: true });
    expect(k.dishesAt("2026-12-02", "Lunch")).toEqual(["Biryani"]);
    expect(k.at("2026-12-03", "Dinner")).toMatchObject({ edited: true, guests: [{ count: 4 }], occasion: "dinner party" });
    expect(k.dishesAt("2026-12-03", "Dinner").length).toBeGreaterThan(0);
    expect(k.week()).toHaveLength(21);
  });
});

describe("make_plan: guards", () => {
  // Eval households (tuned h1–h8 and held-out h9–h12) and the sim family: no name of theirs in any model-facing text.
  const NAMES = ["Sharma", "Iyer", "Shiva", "Reddy", "Agarwal", "Kulkarni", "Menon", "Banerjee", "Ankita", "Agastya", "Gowri", "Lakshmi", "Mehta", "Qureshi",
    "Dsouza", "D'souza", "Gita", "Geeta", "Vihaan", "Reyansh", "Zayan", "Farah", "Shabana", "Debjani", "Sourav", "Rituparna", "Kantaben", "Selvi", "Srinivas"];
  it("no eval household name in any text a plan's model reads", () => {
    for (const t of [GUESTS_SYSTEM, CONTAINS_SYSTEM, INGREDIENT_SYSTEM, EVENTS_SYSTEM, DELIVER_PROMPT(true), FESTIVAL_PROMPT(MON)])
      for (const n of NAMES) expect(t.toLowerCase(), n).not.toContain(n.toLowerCase());
  });
  it("no word lists for meaning in the plan's code: no regex of day names, kinship words or less/more", () => {
    for (const file of ["makePlan.ts", "planDays.ts", "planChecks.ts", "fillWeek.ts"]) {
      const src = readFileSync(join(import.meta.dir, file), "utf8");
      for (const r of src.match(/\/\^?\(?[^/\n*][^/\n]*\/[gimsuy]*\.test|new RegExp\([^)]*\)|\/[^/\n]+\/[gimsuy]*(?=\.test|,\s*"|\))/g) ?? [])
        expect(r, `${file}: ${r}`).not.toMatch(/monday|tuesday|\bmon\b|\bsun\b|weekend|amma|papa|nani|mother|father|\bless\b|\bmore\b/i);
    }
  });
});

describe("the plan's standing notes", () => {
  it("each said once: a note another note of the same person says whole goes (run x: \"Yogesh: low oil; Yogesh: low oil, high protein\")", () => {
    const note = (who: string | null, quote: string) => ({ id: quote, hard: false, what: "note", who, slots: null, days: null, items: null, to: null, frequency: null,
      per_meal: null, fasting_food: null, quote, targets: null, gives: null }) as Rule;
    expect(standingNotes([note("Yogesh", "low oil"), note("Yogesh", "high protein"), note("Yogesh", "Yogesh: low oil, high protein"),
      note("Kritika", "Kritika: low oil, high protein"), note("Kritika", "Kritika: low oil, high protein"), note("Evani", "Evani: add ghee or paneer")]))
      .toEqual(["Yogesh and Kritika: low oil, high protein", "Evani: add ghee or paneer"]);
  });
  const note = (who: string | null, quote: string, source: string | null = null) => ({ id: quote, hard: false, what: "note", who, slots: null, days: null, items: null,
    to: null, frequency: null, per_meal: null, fasting_food: null, quote, targets: null, gives: null, source }) as Rule;
  /** A family note as the read writes it: its few words, and the goals it keeps. */
  const said = (who: string, quote: string, words: string, keeps: string[] = []) => ({ ...note(who, quote), words, ...(keeps.length ? { keeps } : {}) }) as Rule;
  it("the owner's run's notes: one line for the house, one per person or group, each need once, the family's own words first", () => {
    // The people's lines first, the house's last (owner, 29 Nov).
    expect(standingNotes([note(null, "Everyone: less oil", "profile:house:notes"), note("Yogesh", "Yogesh: less oil, extra protein", "profile:Yogesh:notes"),
      note("Kritika", "Kritika: less oil, extra protein", "profile:Kritika:notes"), note("Evani", "Evani: add ghee or paneer", "profile:Evani:notes"),
      said("Yogesh", "extra protein like paneer or dal on the side", "extra protein like paneer or dal on the side", ["high_protein"]),
      said("Kritika", "extra protein like paneer or dal on the side", "extra protein like paneer or dal on the side", ["high_protein"]),
      said("Evani", "more ghee and all that", "more ghee", ["high_calorie"])]))
      .toEqual(["Yogesh and Kritika: extra protein like paneer or dal on the side", "Evani: more ghee", "Less oil"]);
  });
  it("Shiva's run: a chat sentence with no few words is no note, and a name is a name (\"appa: less rice\" is Appa's)", () => {
    expect(standingNotes([note(null, "my appa is diabetic so we need to be careful with what he eats, less rice and all that"), note("appa", "less rice"),
      note("Agastya", "Agastya: mild spice", "profile:Agastya:notes")])).toEqual(["Appa: less rice", "Agastya: mild spice"]);
  });
  it("one line per person, each in the read's few words (run y: \"Agastya: less spicy obviously; Agastya: mild spice\")", () => {
    expect(standingNotes([note("Appa", "less rice"), note("Appa", "Appa: less salt", "profile:Appa:notes"),
      note("Agastya", "Agastya: mild spice", "profile:Agastya:notes"), said("Ankita", "basically no chilli", "no chilli")]))
      .toEqual(["Appa: less rice, less salt", "Agastya: mild spice", "Ankita: no chilli"]);
  });
});

describe("a person's difference kept to one meal (Shiva's run: \"appa's dinner: Phulka\" on a line of its own)", () => {
  const SHIVA: [string, string][] = [["Shiva", "adult"], ["Ankita", "adult"], ["Gowri Shankar", "elder"]];
  // As the read writes them (planner 4.5): the note in a few words, tied to the dish it is about.
  const HIS: RuleInput[] = [{ hard: false, strength: "should", what: "note", who: "Gowri Shankar", slots: ["Dinner"], quote: "at night he just has two phulkas", words: "two phulkas" },
    { hard: true, what: "avoid", who: "Gowri Shankar", items: ["rice"], slots: ["Dinner"], quote: "no rice" }];
  const rule = (o: Partial<Rule>) => ({ id: o.quote, hard: false, what: "note", who: null, slots: null, days: null, items: null, to: null, frequency: null, per_meal: null,
    fasting_food: null, quote: "", targets: null, gives: null, ...o }) as Rule;

  it("is said on the shared meal's line as his needs in a few words, never under All week; his plate is the family's roti and gravy, a full plate", async () => {
    const k = await home({ people: SHIVA, rules: HIS });
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    const dinners = r.message.split("\n").filter((l: string) => l.startsWith("Dinner: "));
    expect(dinners).toHaveLength(7);
    for (const l of dinners) expect(l).toEndWith(" (Gowri Shankar: two phulkas, no rice)");
    expect(r.message).not.toMatch(/^(Breakfast|Lunch): .*phulkas/m);
    expect(r.message).not.toMatch(/All week:.*phulkas/);
    const dinnerScores = scorePlan(k.kit.db, { from: MON, to: WEEK[6] }).meals.filter((m) => m.slot === "Dinner");
    expect(dinnerScores.every((m) => m.gates.find((g) => g.gate === "full_plate")!.ok)).toBe(true);
  });

  it("a person's label names them when the family gave one", async () => {
    const k = await home({ people: SHIVA, rules: HIS });
    await k.op("set_person", { name: "Gowri Shankar", label: "appa" });
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    expect(r.message).toContain(" (Appa: two phulkas, no rice)");
  });

  it("each of his needs once, in the read's few words; a hard avoid as \"no\" and its foods", () => {
    const name = (w: string) => w;
    expect(mealAside([rule({ who: "appa", slots: ["Dinner"], quote: "at night he just has two phulkas", words: "two phulkas" }),
      rule({ hard: true, what: "avoid", who: "appa", slots: ["Dinner"], items: ["rice"], quote: "at night he just has two phulkas, no rice" }),
      rule({ who: "appa", slots: ["Dinner"], quote: "he has two phulkas", words: "two phulkas" })], name)).toBe("appa: two phulkas, no rice");
  });

  it("All week keeps the notes of every meal and leaves out the ones kept to some meals", () => {
    expect(standingNotes([rule({ who: "Appa", quote: "less salt" }), rule({ who: "Appa", slots: ["Dinner"], quote: "at night he just has two phulkas" })])).toEqual(["Appa: less salt"]);
  });
});

// The staging run on muse-glow (29 Nov): "(Ankita: two rotis; Shiva Shankar: three rotis; Agasti: two rotis)" on Friday's paneer
// roll, Saturday's corn sandwich and Thursday's gobi paratha; Sunday's breakfast had pancakes in place of upma for Agastya but
// his box said Rava upma; Sunday's own oats for dad and Agastya said "ordering in" with the family's dinner.
describe("the plan's output for a family like muse-glow's (lane D)", () => {
  const FAMILY: [string, string][] = [["Shiva Shankar", "adult"], ["Ankita", "adult"], ["Agastya", "child"], ["dad", "elder"]];
  const lineOf = (message: string, day: string, slot: string) => {
    const block = message.split(`*${day}*`)[1]?.split("\n\n")[0] ?? "";
    return block.split("\n").find((l) => l.startsWith(`${slot}: `)) ?? "";
  };
  const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const PORTIONS: RuleInput[] = [
    { hard: false, what: "note", who: "Ankita", slots: ["Dinner"], items: ["roti"], quote: "Ankita takes, uh, two rotis", words: "two rotis" },
    { hard: false, what: "note", who: "Shiva Shankar", slots: ["Dinner"], items: ["roti"], quote: "I take three rotis", words: "three rotis" },
    { hard: false, what: "note", who: "Agastya", slots: ["Dinner"], items: ["roti"], quote: "Agastya takes two rotis", words: "two rotis" },
    // No meal saved with these: they are about an item, so they go with that item wherever it is.
    { hard: false, what: "note", who: "Agastya", items: ["idli"], quote: "Agastya: three idlis", words: "three idlis" },
    { hard: false, what: "note", who: "dad", items: ["burger"], quote: "dad: one burger", words: "one burger" },
  ];
  const ROTI_DAYS = ["Mon", "Tue", "Wed", "Sun"] as MealTemplate["days"];
  const slots: SlotInput[] = [
    { name: "Breakfast", kind: "main", order: 10, templates: [T({ kind: "Idli" }), T({ kind: "Poha" })] },
    MAIN[1],
    { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti" }, { kind: "Gravy" }], days: ROTI_DAYS },
      { parts: [{ kind: "Paratha", dish: "Gobi paratha" }, { kind: "Sabzi" }], days: ["Thu"] }, { parts: [{ kind: "Roll" }], days: ["Fri"] },
      { parts: [{ kind: "Sandwich", dish: "Veg burger" }], days: ["Sat"] }] },
  ];
  const lib = { ...LIB, Breakfast: [["Idli", "Idli"], ["Rava idli", "Idli"], ["Kanda poha", "Poha"], ["Batata poha", "Poha"]] as [string, string][],
    Dinner: [["Roti", "Roti"], ["Paneer butter masala", "Gravy"], ["Aloo matar", "Gravy"], ["Gobi paratha", "Paratha"], ["Aloo gobi", "Sabzi"], ["Paneer roll", "Roll"],
      ["Veg burger", "Sandwich"]] as [string, string][] };

  it("a portion note counts an item: it is said on a meal only when that item is on the plate, any meal, never under All week", async () => {
    const k = await home({ people: FAMILY, slots, lib, rules: PORTIONS });
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    for (const [i, day] of DAYS.entries()) {
      const dinner = lineOf(r.message, day, "Dinner"), plate = k.dishesAt(WEEK[i], "Dinner");
      if (plate.includes("Roti")) expect(dinner, day).toContain("Ankita: two rotis; Shiva Shankar: three rotis; Agastya: two rotis");
      else expect(dinner, day).not.toContain("rotis");
      if (plate.includes("Veg burger")) expect(dinner, day).toContain("Dad: one burger");
      else expect(dinner, day).not.toContain("burger)");
      const breakfast = lineOf(r.message, day, "Breakfast"), idli = k.dishesAt(WEEK[i], "Breakfast").some((x) => /idli/i.test(x));
      if (idli) expect(breakfast, day).toContain("Agastya: three idlis");
      else expect(breakfast, day).not.toContain("idlis");
    }
    // The week has dinners without roti (Thu gobi paratha, Fri roll, Sat burger) and breakfasts without idli.
    expect(["Thursday", "Friday", "Saturday"].map((d) => lineOf(r.message, d, "Dinner")).join("\n")).not.toContain("rotis");
    expect(lineOf(r.message, "Saturday", "Dinner")).toContain("Dad: one burger");
    expect(r.message).not.toMatch(/All week:.*(rotis|idlis|burger)/);
    expect(r.message).toMatch(/Breakfast: [^\n]*idli[^\n]*Agastya: three idlis/i);
    // Notes stay notes: nothing about them became a rule of the plate.
    expect(listRules(k.kit.db).filter((x) => x.what !== "note")).toEqual([]);
  });

  it("what a note is said on: the items the read tied it to; a note with none is no one dish's", () => {
    const note = (quote: string, items: string[] | null = null, hard = false) => ({ id: quote, hard, what: "note", who: "Ankita", slots: null, days: null, items, to: null,
      frequency: null, per_meal: null, fasting_food: null, quote, targets: null, gives: null }) as Rule;
    expect(countedItems(note("Ankita takes, uh, two rotis", ["rotis"]))).toEqual(["roti"]);
    expect(countedItems(note("dad takes two of them", ["Plain parathas"]))).toEqual(["plain paratha"]);
    expect(countedItems(note("less spicy"))).toEqual([]);
    expect(countedItems(note("no rice", ["rice"], true))).toEqual([]);
    expect([itemIn("roti", "Phulka"), itemIn("phulka", "Chapati"), itemIn("roti", "Gobi paratha"), itemIn("burger", "Veg burger"), itemIn("roti", "Paneer roll"),
      itemIn("idli", "Rava idli"), itemIn("plain paratha", "Plain paratha")]).toEqual([true, true, false, true, false, true, true]);
  });

  it("a person's swap at a meal carries into their box of that meal: pancakes in place of upma for Agastya, so his box is pancakes", async () => {
    const k = await home({ people: FAMILY, lib: { ...LIB, Breakfast: [["Rava upma", "Upma"], ["Idli", "Idli"]] },
      slots: [{ name: "Breakfast", kind: "main", order: 10, templates: [T({ kind: "Upma" }), T({ kind: "Idli" })] }, MAIN[1], MAIN[2],
        { name: "Agastya's breakfast box", kind: "custom", order: 15, usual_people: ["Agastya"], templates: [{ parts: [{ from: "Breakfast" }] }] }],
      rules: [{ hard: true, what: "swap", who: "Agastya", slots: ["Breakfast"], items: ["upma"], targets: [{ type: "kind", kind: "Upma" }],
        gives: { type: "item", item: "Pancakes", kind: null }, to: "pancakes", quote: "when we make upma or something, he takes, uh, pancakes as well" }] });
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    const upmaDays = WEEK.filter((d) => k.dishesAt(d, "Breakfast").some((x) => /upma/i.test(x)));
    expect(upmaDays.length).toBeGreaterThan(0);
    // 4.6: his box is his packed plate of the breakfast, said under it.
    for (const [i, day] of DAYS.entries()) if (upmaDays.includes(WEEK[i])) expect(lineOf(r.message, day, "Agastya's breakfast box")).toBe("Agastya's breakfast box: Pancakes");
  });

  it("an add-on with its own dish on a day the family orders in keeps that dish: Sunday oats for dad and Agastya, never 'ordering in'", async () => {
    const OATS = "Ankita makes oats for Agastya and for my dad for Sunday dinner.";
    const k = await home({ people: FAMILY, lib,
      slots: [MAIN[0], MAIN[1], { ...MAIN[2], skip_days: [{ day: "Sun", skip: "ordered_in" }] },
        { name: "Agastya's dinner", kind: "addon", addon_of: "Dinner", order: 60, usual_people: ["Agastya"], days: ["Sun"],
          templates: [{ parts: [{ kind: "Porridge", dish: "Oats" }], said: OATS, days: ["Sun"] }] },
        { name: "dad's dinner", kind: "addon", addon_of: "Dinner", order: 61, usual_people: ["dad"],
          templates: [{ parts: [{ kind: "Paratha", dish: "Plain paratha" }, { kind: "Gravy" }], share: "usually" }, { parts: [{ kind: "Porridge", dish: "Oats" }], said: OATS, days: ["Sun"] }] }],
      library: [{ name: "Oats", slot: "Agastya's dinner", kind: "Porridge" }, { name: "Oats", slot: "dad's dinner", kind: "Porridge" },
        { name: "Plain paratha", slot: "dad's dinner", kind: "Paratha" }, { name: "Paneer butter masala", slot: "dad's dinner", kind: "Gravy" }] });
    const r = await k.plan(fakeModel().model);
    if (!r.ok) throw new Error(r.say);
    const SUN = WEEK[6];
    // 4.6: the ordered-in Sunday has only their own dish, for them, on the dinner's line.
    expect(k.at(SUN, "Dinner")!.skip).toBe("ordered_in");
    for (const who of ["Agastya", "dad"]) expect(ownOf(k, SUN, "Dinner", who), who).toEqual(["Oats"]);
    expect(lineOf(r.message, "Sunday", "Dinner")).toBe("Dinner: ordering in. Agastya, dad: oats");
    // On the days the family cooks, dad's own plate is his usual one, and Agastya's Sunday dish has no other day.
    for (const d of WEEK.slice(0, 6)) {
      expect(ownOf(k, d, "Dinner", "dad").some((x) => /paratha/i.test(x)), d).toBe(true);
      expect(ownOf(k, d, "Dinner", "Agastya"), d).toEqual([]);
    }
  });
});
