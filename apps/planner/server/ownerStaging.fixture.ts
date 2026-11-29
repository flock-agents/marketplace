// The owner's own staging test (29 Nov, Home flock-6b0bf1a1, Flock 0.25.0-beta.10, planner 4.3.0): Yogesh, Kritika and Evaani
// (5), vegetarian, roti and sabzi most days, dal with dinner, pasta now and then. His replies word for word (voice notes as
// transcribed, the cut words filled from his meaning), the Butler's questions between them. The fake model answers each read
// the way the run's saved planner shows the reads did, so code must turn those reads into what the family said; where only a
// read's prompt can do better, the read answers as the fixed prompt asks (each marked "prompt").
import type { ModelRequest, ModelResult } from "./model";

export const S_NOW = new Date(2026, 10, 29, 11, 0);
/** The Home's household facts as Flock sent them: the relations it knows have no names yet (spouse, kid, ...), Yogesh alone named. */
export const S_HOUSEHOLD = {
  "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "spouse", relation: "spouse" }, { name: "kid", relation: "kid", age: 5 },
    { name: "parents", relation: "parents" }, { name: "siblings", relation: "siblings" }, { name: "friends", relation: "friends" }],
  "household.speaker": "Yogesh",
};

export const Q1 = "Thanks for the voice note! Let's start with meals, a few quick things: 1. On weekdays, who has lunch at home, who carries lunch from home, and who eats out? 2. For the kids, are they eating the family's food, or something different at some meals? And does one need a school lunchbox? 3. Does anyone eat differently, something they don't eat, an allergy, less spice or salt, a fasting day, or something extra on their plate? A voice note is easiest if that's quicker.";
export const A1 = "On weekdays, um, I generally have lunch at home. Uh, Kritika and Ivani take their tiffins. Um, um, Ivani has breakfast-- takes breakfast from home. Uh, Kritika takes breakfast and lunch both. Uh, we all have dinner at home together. Uh, yeah, kids are eating family's food only. Ivani is eating family food. Uh, nothing different is getting prepared for her in general, most days. Uh, does anyone eat differently? Nothing different as such, but, uh, like Kritika and I follow, uh, high protein, low calorie diet in general. Ivani, on the other hand, has generally high calories, so we generally put a little bit of extra ghee on her chapati and things like those. No allergies as such. Uh, spice level is medium.";
export const Q2 = "Got it, thanks! A few more: 1. Should I plan ghee and chapati dishes for Ivani usually, about 4-5 times a week? 2. On the cook's days off, who cooks, and is anything eaten out or ordered in? 3. Who decides what's cooked each day, and who orders the groceries? 4. What did the family have for breakfast over the past week? Just name the dishes. Voice note is fine.";
export const A2 = "Evaani is her name, not Ivani";
export const Q3 = "Noted, thanks! So, quickly: 1. On the cook's days off, who cooks, and is anything eaten out or ordered in? 2. Who decides what's cooked each day, and who orders the groceries? 3. What did the family have for breakfast last week? Just name the dishes.";
export const A3 = "Um, and no need to plan anything special, uh, just slightly different is what generally ends up happening for us. Um, on cook's day off in general, like I and Kritika cook together. Um, and generally, like we are, uh, we also eat out on one of those meals, like most I-- most commonly on Sunday evenings. But for Ivani, we generally make something for Sunday evening if, uh, uh, if we are ordering from outside, we make a little bit at home. Uh, Kritika generally decides what gets cooked each day, and she's the one ordering groceries as well most times.";
export const Q4 = "Thanks! Almost there: 1. Does Evaani take lunch from home? 2. What did the family have for breakfast over the past week? Just the dishes. 3. And what about lunch over the past week? Just the dishes too.";
export const A4 = "Evaani doesn't take lunch from home. She eats lunch, uh, in her daycare only. Um, for breakfast we had, um, uh, yesterday we had omelet. Um, yesterday lunch we had, uh, mixed veg sabji and roti, and for dinner we had pasta. Um, for most days, we generally have roti and some form of sabji, uh, for lunch and for dinner. In dinner, we generally have, uh, dal almost every day. Whenever we are having roti and sabji, so we generally add dal along with the sabji. And, um, uh, for breakfast we have a variety of different things like dosa, uh, uttapam, um, poha, paratha. Not paratha, but, uh, more like jilebi";
/** The feedback on the first plan (Mon to Wed), as sent. */
export const A5 = "You have mixed veg sabji in al- almost all days. That doesn't make sense to me. And, uh, for lunch, I think one sabji is good enough. And sometimes also add rice and rajma type of thing. Roti doesn't go that well with rice... uh, with rajma, but, um, the, uh, rice goes much better. Um, have a little bit of variety. Like this doesn't make sense. And we don't have pasta that often, so pasta and toor dal isn't really a combination, so that's also just completely useless";
export const Q6 = "Good points, thanks! Quick ones: 1. Is pasta the whole dinner, or do you have something with it? 2. How often should I plan rice and rajma?";
export const A6 = "We generally have bread, garlic bread most, mostly with pasta. Two, three times a week planning rajma chawal is just crazy. We generally have roti sabji and, um, rice maybe once a week is good enough. And, uh, nothing special to plan for Evaani.";
export const A7 = "Also, we rarely have pasta, maybe once in two weeks or so";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NONE = { people: [], profiles: [], stays: [], cooks: [], plates: [], dated: [] };
const MAINS = ["Breakfast", "Lunch", "Dinner"].map((name) => ({ name, kind: "main" }));
type Part = { kind: string; sub?: string; dishes?: string[]; words?: string };
const meal = (slot: string, plate: Part[], quote: string, more: Record<string, unknown> = {}) => ({ slot, plate, quote, ...more });
const note = (quote: string, more: Record<string, unknown> = {}) => ({ hard: false, what: "note", quote, ...more });

/** The run's reads, by the reply last sent (1..7): each setup read sees the whole chat and writes what it holds. */
const LUNCH_SAID = "yesterday lunch we had, uh, mixed veg sabji and roti, and for dinner we had pasta. Um, for most days, we generally have roti and some form of sabji, uh, for lunch and for dinner.";
const DINNER_SAID = "for most days, we generally have roti and some form of sabji, uh, for lunch and for dinner. In dinner, we generally have, uh, dal almost every day. Whenever we are having roti and sabji, so we generally add dal along with the sabji.";
const MEALS_4 = [
  meal("Breakfast", [{ kind: "Egg", sub: "Eggs", dishes: ["Omelet"], words: "omelet" }], "yesterday we had omelet"),
  meal("Breakfast", [{ kind: "Dosa", dishes: ["Dosa", "Uttapam"], words: "dosa, uh, uttapam" }], "a variety of different things like dosa, uh, uttapam, um, poha"),
  meal("Breakfast", [{ kind: "Poha", dishes: ["Poha"], words: "poha" }], "a variety of different things like dosa, uh, uttapam, um, poha"),
  // The run's lunch: one day's lunch and the usual shape read as one, its dish pinned, "usually".
  meal("Lunch", [{ kind: "Roti", words: "roti" }, { kind: "Sabzi", sub: "Sabzi", dishes: ["Mixed veg sabji"], words: "mixed veg sabji" }], LUNCH_SAID, { frequency: "usually", often: "for most days" }),
  meal("Dinner", [{ kind: "Roti", words: "roti" }, { kind: "Sabzi", sub: "Sabzi", words: "some form of sabji" }, { kind: "Dal", sub: "Dal", words: "dal" }], DINNER_SAID, { frequency: "usually", often: "for most days" }),
  // The run's dinner of pasta with the dal of the next sentence glued on.
  meal("Dinner", [{ kind: "Pasta", words: "pasta" }, { kind: "Dal", sub: "Dal", words: "dal" }], "for dinner we had pasta"),
];
const RAJMA = { kind: "Dal", sub: "Rajma/Chole", words: "rajma type of thing" };
const MEALS: Record<number, unknown[]> = {
  1: [], 2: [], 3: [], 4: MEALS_4,
  5: [...MEALS_4, meal("Lunch", [{ kind: "Rice", words: "rice" }, RAJMA], "sometimes also add rice and rajma type of thing", { frequency: "sometimes", often: "sometimes" })],
  6: [...MEALS_4, meal("Lunch", [{ kind: "Rice", words: "rice" }, { ...RAJMA, words: "rajma" }], "rice maybe once a week is good enough", { frequency: "1/week", often: "maybe once a week" }),
    // The run's garlic bread: a dinner of its own.
    meal("Dinner", [{ kind: "Toast", words: "bread, garlic bread mostly" }], "We generally have bread, garlic bread most, mostly with pasta")],
  7: [meal("Dinner", [{ kind: "Pasta", words: "pasta" }], "we rarely have pasta, maybe once in two weeks or so", { frequency: "fortnightly", often: "once in two weeks" }),
    meal("Dinner", [{ kind: "Toast", words: "bread, garlic bread" }], "we rarely have pasta, maybe once in two weeks or so", { frequency: "fortnightly", often: "once in two weeks" })],
};
MEALS[7] = [...MEALS[6], ...MEALS[7]];
const RULES_1 = [note("Kritika and I follow, uh, high protein, low calorie diet in general", { who: "spouse" }),
  note("we generally put a little bit of extra ghee on her chapati", { who: "kid", frequency: "usually" })];
const RULES_3 = [...RULES_1, note("we make a little bit at home", { who: "Evaani", slots: ["Dinner"], days: ["Sun"] })];
const RULES_5 = [...RULES_3, { hard: true, what: "cap", slots: ["Lunch"], per_meal: 1, quote: "for lunch, I think one sabji is good enough" },
  note("sometimes also add rice and rajma type of thing", { slots: ["Lunch"], frequency: "sometimes" })];
const RULES_6 = [...RULES_5, note("rice maybe once a week is good enough")];
const RULES: Record<number, unknown[]> = { 1: RULES_1, 2: RULES_1, 3: RULES_3, 4: RULES_3, 5: RULES_5, 6: RULES_6, 7: [...RULES_6, note("we rarely have pasta, maybe once in two weeks or so")] };
const D = (name: string, slot: string, quote: string) => [name, slot, quote];
const DISHES_4 = [D("Chapati", "Dinner", "extra ghee on her chapati"), D("Omelet", "Breakfast", "yesterday we had omelet"), D("Roti", "Lunch", "mixed veg sabji and roti"),
  D("Mixed veg sabji", "Lunch", "mixed veg sabji and roti"), D("Roti", "Dinner", "roti and some form of sabji"), D("Dosa", "Breakfast", "dosa, uh, uttapam"),
  D("Uttapam", "Breakfast", "dosa, uh, uttapam"), D("Poha", "Breakfast", "um, poha"), D("Jilebi", "Breakfast", "more like jilebi")];
const DISHES_6 = [...DISHES_4, D("Rice", "Lunch", "rice maybe once a week"), D("Rajma chawal", "Lunch", "rajma chawal"), D("Bread", "Dinner", "bread, garlic bread"),
  D("Garlic bread", "Dinner", "bread, garlic bread")];
const DISHES: Record<number, unknown[]> = { 1: [D("Chapati", "Dinner", "extra ghee on her chapati")], 2: [D("Chapati", "Dinner", "extra ghee on her chapati")],
  3: [D("Chapati", "Dinner", "extra ghee on her chapati")], 4: DISHES_4, 5: DISHES_4, 6: DISHES_6, 7: DISHES_6 };
const OFTEN: Record<number, unknown[]> = { 6: [["Rice", "Lunch", "rice maybe once a week", "maybe once a week", "1/week", ""]] };
OFTEN[7] = OFTEN[6];
const EVAANI_DINNER = { name: "Evaani's dinner", kind: "addon", addon_of: "Dinner", usual_people: ["Evaani"], days: ["Sun"],
  quote: "for Ivani, we generally make something for Sunday evening" };
const HOME: Record<number, unknown> = {
  1: { slots: MAINS, weekday_lunch: [{ person: "Yogesh", lunch: "home", quote: "I generally have lunch at home" }, { person: "Kritika", lunch: "carries", quote: "Kritika takes breakfast and lunch both" }] },
  3: { slots: [...MAINS.slice(0, 2), { name: "Dinner", kind: "main", skip_days: [{ day: "Sun", skip: "eaten_out" }], quote: "most commonly on Sunday evenings" }, EVAANI_DINNER],
    weekday_lunch: [{ person: "Yogesh", lunch: "home", quote: "I generally have lunch at home" }, { person: "Kritika", lunch: "carries", quote: "Kritika takes breakfast and lunch both" }],
    family_cooks: [] },
};
HOME[2] = HOME[1];
for (const n of [4, 5, 6, 7]) HOME[n] = { ...(HOME[3] as object), weekday_lunch: [...(HOME[3] as { weekday_lunch: unknown[] }).weekday_lunch,
  { person: "Evaani", lunch: "away", quote: "She eats lunch, uh, in her daycare only" }] };
/** The profile read of each reply's new lines. People and the name correction as the fixed prompt reads them (prompt): the
 *  relation a named person is, and the name a correction replaces. */
const PROFILE: Record<number, unknown> = {
  1: { ...NONE, people: [{ name: "Kritika", relationship: "wife", quote: "Kritika and I follow" }, { name: "Ivani", relationship: "daughter", group: "child", quote: "Ivani is eating family food" }],
    profiles: [{ who: "Yogesh", goals: ["high_protein", "low_calorie"], quote: "Kritika and I follow, uh, high protein, low calorie diet in general" },
      { who: "Kritika", goals: ["high_protein", "low_calorie"], quote: "Kritika and I follow, uh, high protein, low calorie diet in general" },
      { who: "Ivani", goals: ["high_calorie"], quote: "Ivani, on the other hand, has generally high calories" }, { who: "house", spice: "medium", quote: "spice level is medium" }] },
  2: { ...NONE, people: [{ name: "Evaani", was: "Ivani", quote: "Evaani is her name, not Ivani" }] },
  3: { ...NONE, roles: { decides: ["Kritika"], shops: ["Kritika"], quote: "Kritika generally decides what gets cooked each day, and she's the one ordering groceries" } },
  // The run's: the daycare lunch on the relation's word, and two replies of how often kept as the house's words.
  4: { ...NONE, profiles: [{ who: "kid", words: "doesn't take lunch from home; eats lunch in daycare only", quote: "Evaani doesn't take lunch from home" }] },
  5: NONE,
  6: { ...NONE, profiles: [{ who: "house", words: A6, quote: A6 }] },
  7: { ...NONE, profiles: [{ who: "house", words: `${A6} ${A7}`, quote: A7 }] },
};

/** The fake model of the whole run; `turn()` is the reply last sent. */
export function stagingModel(turn: () => number) {
  return async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    const n = turn();
    if (p.includes("people, profiles")) return ok(PROFILE[n] ?? NONE);
    if (p.includes("plan feedback")) return ok({ items: [{ kind: "preference", words: user.said }] });
    if (p.includes("sort")) return ok({ answers: [], lines: (user.lines ?? []).map((l: { n: number }) => ({ n: l.n, kind: "change" })) });
    if (p.startsWith("setup: the home")) return ok(HOME[n] ?? { slots: MAINS });
    if (p.startsWith("setup: the food rules")) return ok({ rules: RULES[n] ?? [], unplaced: [] });
    if (p.startsWith("setup: the meals")) return ok({ meals: MEALS[n] ?? [] });
    if (p.startsWith("setup: the dishes")) return ok({ library: DISHES[n] ?? [] });
    if (p.includes("often")) return ok({ often: OFTEN[n] ?? [] });
    if (p.includes("lint")) return ok({ dishes: [] });
    // The run's kinds read: a dish with no kind of the catalog's is the family's own (Bread, Garlic bread, Jilebi), known ones as known.
    if (p.includes("kinds")) return ok({ dishes: (user.dishes ?? []).map((d: { name: string; meal: string; known?: string }) =>
      d.known ? { name: d.name, meal: d.meal, kind: d.known.split(" / ")[0], ...(d.known.includes(" / ") ? { sub: d.known.split(" / ")[1] } : {}), named: "dish" }
        : { name: d.name, meal: d.meal, own: true, named: "dish" }) });
    if (p.includes("carefully")) return ok({ dishes: (user.dishes ?? []).map((d: string) => ({ dish: d, has: [] })) });
    if (p.includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, /omelet|egg/i.test(d) && t === "egg"]))])));
    if (p.includes("guests")) return ok({ rules: [] });
    if (p.includes("calendar")) return ok({ changes: [] });
    if (p.includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: { slot: string; name: string }) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return { ok: false, code: "unavailable", message: `no fake for ${p}` };
  };
}

/** The chat line pairs the Butler sent, by reply: its question (if any) and the reply. */
export const S_REPLIES: [string | null, string][] = [[Q1, A1], [Q2, A2], [Q3, A3], [Q4, A4], [null, A5], [Q6, A6], [null, A7]];
