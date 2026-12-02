// The owner's own staging test (29 Nov, Home flock-6b0bf1a1, Flock 0.25.0-beta.10, planner 4.3.0): Yogesh, Kritika and Evaani
// (5), vegetarian, roti and sabzi most days, dal with dinner, pasta now and then. His replies word for word (voice notes as
// transcribed, the cut words filled from his meaning), the Butler's questions between them. The fake model answers each reply's
// one read as a good read writes it (planner 4.5): the fixture for the read's prompt, and for what code does with its change set.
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
const note = (who: string | null, quote: string, more: Record<string, unknown> = {}) => ({ op: "add", hard: false, what: "note", ...(who ? { who } : {}), quote, ...more });
const part = (kind: string, words: string, more: Record<string, unknown> = {}) => ({ kind, words, ...more });
const ROTI_SABZI = [part("Roti", "roti"), part("Sabzi", "some form of sabji", { sub: "Sabzi" })];
/** The one read of each reply (1..7), as a good read writes it (planner 4.5: the reply's change set, never the whole chat
 *  again). The run's faults are each a judgement of the read's now (readPrompt.ts): one day's dishes are dishes of their
 *  category, never on the usual plate; dal is the roti dinner's, never pasta's; garlic bread is on the pasta plate; "rice maybe
 *  once a week" is the rice plate's how often; a relation word is the person the reply names (household_person). */
const READ: Record<number, unknown> = {
  1: { people: [{ op: "add", name: "Kritika", household_person: "spouse", relationship: "wife", quote: "Kritika and I follow" },
      { op: "add", name: "Ivani", household_person: "kid", relationship: "daughter", group: "child", quote: "Ivani is eating family food" }],
    profiles: [{ who: "Yogesh", goals: ["high_protein", "low_calorie"], quote: "Kritika and I follow, uh, high protein, low calorie diet in general" },
      { who: "Kritika", goals: ["high_protein", "low_calorie"], quote: "Kritika and I follow, uh, high protein, low calorie diet in general" },
      { who: "Ivani", goals: ["high_calorie"], quote: "Ivani, on the other hand, has generally high calories" }, { who: "house", spice: "medium", quote: "spice level is medium" }],
    weekday_lunch: [{ person: "Yogesh", lunch: "home", quote: "I generally have lunch at home" }, { person: "Kritika", lunch: "carries", quote: "Kritika takes breakfast and lunch both" }],
    rules: [note("Ivani", "we generally put a little bit of extra ghee on her chapati", { words: "a little extra ghee on her chapati", items: ["chapati"], keeps: ["high_calorie"] })] },
  2: { people: [{ op: "change", name: "Evaani", was: "Ivani", quote: "Evaani is her name, not Ivani" }] },
  3: { meals: [{ op: "change", name: "Dinner", skip_days: [{ day: "Sun", skip: "eaten_out" }], quote: "most commonly on Sunday evenings" },
      { op: "add", name: "Evaani's dinner", kind: "addon", addon_of: "Dinner", usual_people: ["Evaani"], days: ["Sun"], quote: "for Ivani, we generally make something for Sunday evening" }],
    rules: [note("Evaani", "we make a little bit at home", { meals: ["Dinner"], days: ["Sun"], words: "a little made at home" })],
    roles: { decides: ["Kritika"], shops: ["Kritika"], quote: "Kritika generally decides what gets cooked each day, and she's the one ordering groceries" } },
  4: { weekday_lunch: [{ person: "Evaani", lunch: "away", quote: "She eats lunch, uh, in her daycare only" }],
    plates: [{ op: "add", meal: "Breakfast", parts: [part("Egg", "omelet", { sub: "Eggs" })], frequency: "rarely", quote: "yesterday we had omelet" },
      { op: "add", meal: "Breakfast", parts: [part("Dosa", "dosa, uttapam", { dishes: ["Dosa", "Uttapam"] })], quote: "a variety of different things like dosa, uh, uttapam, um, poha" },
      { op: "add", meal: "Breakfast", parts: [part("Poha", "poha")], quote: "a variety of different things like dosa, uh, uttapam, um, poha" },
      { op: "add", meal: "Lunch", parts: ROTI_SABZI, frequency: "usually", often: "for most days", quote: "for most days, we generally have roti and some form of sabji, uh, for lunch and for dinner" },
      { op: "add", meal: "Dinner", parts: [...ROTI_SABZI, part("Dal", "dal", { sub: "Dal" })], frequency: "usually", often: "for most days", quote: "for most days, we generally have roti and some form of sabji, uh, for lunch and for dinner" },
      { op: "add", meal: "Dinner", parts: [part("Pasta", "pasta")], frequency: "rarely", quote: "for dinner we had pasta" }],
    dishes: [{ op: "add", name: "Omelet", meal: "Breakfast", kind: "Egg", sub: "Eggs", quote: "yesterday we had omelet" },
      { op: "add", name: "Mixed veg sabji", meal: "Lunch", kind: "Sabzi", sub: "Sabzi", quote: "yesterday lunch we had, uh, mixed veg sabji and roti" },
      { op: "add", name: "Jilebi", meal: "Breakfast", kind: "own", quote: "more like jilebi" }] },
  5: { rules: [{ op: "add", hard: true, what: "cap", meals: ["Lunch"], per_meal: 1, items: ["sabji"], quote: "for lunch, I think one sabji is good enough" }],
    plates: [{ op: "add", meal: "Lunch", parts: [part("Rice", "rice"), part("Dal", "rajma type of thing", { sub: "Rajma/Chole" })], frequency: "sometimes", often: "sometimes", quote: "sometimes also add rice and rajma type of thing" }] },
  6: { plates: [{ op: "change", meal: "Lunch", n: 2, parts: [part("Rice", "rice"), part("Dal", "rajma", { sub: "Rajma/Chole" })], frequency: "1/week", often: "maybe once a week", quote: "rice maybe once a week is good enough" },
      { op: "change", meal: "Dinner", n: 2, parts: [part("Pasta", "pasta"), { kind: "own", dishes: ["Garlic bread"] }], frequency: "rarely", quote: "We generally have bread, garlic bread most, mostly with pasta" }] },
  7: { plates: [{ op: "change", meal: "Dinner", n: 2, parts: [part("Pasta", "pasta"), { kind: "own", dishes: ["Garlic bread"] }], frequency: "fortnightly", often: "once in two weeks", quote: "we rarely have pasta, maybe once in two weeks or so" }] },
};

/** The fake model of the whole run; `turn()` is the reply last sent. */
export function stagingModel(turn: () => number) {
  return async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    const n = turn();
    // The feedback on the first plan replies to it (the read's judgement, given here): the next days are planned then.
    if (p === "update: read the new lines") return ok({ ...(READ[n] ?? {}), ...(n === 5 && user.plan_sent ? { plan_reply: { reply: "changes", quote: S_REPLIES[4][1] } } : {}) });
    if (p.includes("plan feedback")) return ok({ edits: [], remember: [{ words: user.said }], no_change: [] });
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
