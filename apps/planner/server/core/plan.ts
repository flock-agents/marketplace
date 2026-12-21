// Step 2, Plan (and Revise): the model plans the meals asked, with the rest of the range as fixed context. With a change the family
// asked for, every unlocked meal of the range is listed as one it may change, and it returns only those it changes (owner, 20 Dec:
// "the plan call sees the whole plan and decides what to change"). Code keeps every meal it returns as the model gave it, dish names
// included; the catalog is only a list of ideas in the prompt. A revise is small and focused:
// only the failing meals, each with its reasons, the needs that hold there and the findings that name it; the rest of the range
// only as dish names, for variety.
import type { Ask, Asked } from "./ask";
import { IDEAS_TEXT } from "./catalog";
import { dishesText, eatersText, mealLine, needsAt, needText, planningText } from "./context";
import { findingsSection } from "./findings";
import { packedByWhere, platesFor, presentAt } from "./presence";
import { addDays, weekdayLong, weekdayOf } from "../dates";
import { offOn } from "./slots";
import { allNeeds, holdsFor, mealKey, type Household, type Need, type Plate, type PlannedMeal, type PrepAhead } from "./types";
import { namedParents, speakerRelation } from "./keep";
import { sayFill, shapeBody } from "./shapes";
import { codeChecked } from "./check";
import { addedLine, densityText, LABEL, per100kcal, portionHolders, targetsText, tracked, trackingOf, type DishNumbers, type Nutrient } from "./nutrition";

/** A meal to plan: its date and name, the meal as it is now (feedback, revise), what the family wants there (feedback), and why
 *  the last round failed (revise). */
export type Target = { date: string; meal: string; now?: PlannedMeal | null; want?: string | null; why?: string[];
  /** For a revise: the meal as it was before this request (its plan line), when this run changed it. */
  before?: string;
  /** A meal the plan may change for the family's change but need not: returned only when it changes (never asked again). */
  optional?: boolean;
  /** The dishes the family asked to take off this meal: on no plate of it. */
  remove?: string[];
  /** The family's option dishes due at this meal (dishBook.ts dueOptions): brought in here unless they do not suit it. */
  options?: string[];
  /** For a revise: the portions now of the people with a target who eat this meal (nutrition.ts portionLines). */
  portions?: string[] };
/** What a plan left out (fix round 3), with why: which rule or target it would break. For a target left short (owner, 21 Dec: the
 *  planner names what blocks it), the change it would make if the family's rule allowed it: `who` and the target's `nutrient`, the
 *  dish (`what`), the `meal`, the `days`, and the dish it replaces (`instead`; null: beside what they have); `why` is that rule. */
export type LeftOut = { what: string; why: string; who?: string; nutrient?: string; meal?: string; days?: string[]; instead?: string | null };
export type PlanResult = { meals: PlannedMeal[]; newToFamily: string[]; leftOut?: LeftOut[] };

/** How a meal is planned: shared by the plan and the revise prompts. */
const MEAL_RULES = `How a meal is planned:
- Each meal to plan lists who is eating it (and who is not). Plan for exactly those people, against their own needs and the needs of
  the groups they belong to. Someone who is not at a meal does not shape it: a dish that suits only them does not go there.
- A meal is one set of dishes cooked together ("dishes"), and each person eating it gets a plate: the dishes of that set they eat
  ("plates": one for every person listed as eating, by their id; a group whose members all eat the same may share one plate).
  Plates can differ: something special for a child while the adults eat something lighter; a shared dish is on several plates.
  Cook no dish that is on nobody's plate.
- Someone's own dish is one more dish of that meal, on their plate only, while the others eat the family's dishes: a person's usual
  dish ("she mostly has oats in the morning"), a diabetic elder's millet roti, a light dinner after a fast. It never replaces the
  family's meal, also when the family asks where it went.
- A meal is cooked once: the people at it share the same dishes, and a plate differs from the others only where that person's own
  needs or what the family said about that meal for them ask for it (their usual dish, the staple they eat instead, a rule). Plan
  the fewest dishes for the meal that meet everyone's needs and targets: two people who eat the same kind of dish there share one.
- A dish added or swapped in for one person's nutrition target goes on every plate at that meal, except a plate where it breaks
  that person's needs or what the family said about that meal for them, which keeps what it had. A packed plate, and a meal
  eaten away from the table, takes such a dish only when it fits how that meal is packed and eaten (the family's words for it);
  otherwise that plate keeps what it had. The same holds for a dish
  brought in for a wish about a nutrient (more or less of it), with or without a number. A wish about one person's amount
  (eating lighter, less or more) changes only that person's portions or their own dish; the others' plates stay as they were.
- A dish one person likes or asks for is made for everyone at that meal; only someone who strongly dislikes it, or whose needs it
  breaks, gets a separate dish of their own on their plate instead.
- A dish the family asks to add or bring in goes on every meal it fits only when they say every day, always or daily. Otherwise
  it goes only on the meals the request names, never on every meal it could go on.
- A dish liked by one person goes at a meal where this family eats that kind of dish (their own days and words for that meal), and
  takes the place of a dish of the same role on the plate (a base for a base, a main for a main), never beside it.
- A dish added to a plate takes the place of part of it (another dish, or part of one): the plate stays about that person's usual
  size, never a full meal with the new dish stacked on top.
- Someone listed as eating who fasts through this meal (a fast till evening at breakfast and lunch) gets a plate with no dishes.
- When people at a meal need different things, prefer one shared base with small variations per person over separate dishes: a
  variation from the same dough, batter or pan costs the cook little (plain phulka for adults on low oil and high protein, and a
  missi roti or paratha for the child from the same dough; a ghee roast dosa from the same batter; a less spicy portion set aside
  before the tempering, as its own dish on the child's plate). Put each person's variation on their own plate.
- Every dish is one specific dish someone can cook from its name, never a category of food. Category: "Dal", "Sabzi",
  "Usual sabji", "Dry sabzi", "Curry", "Gravy", "Rice dish", "Salad", "Snack", "Some poriyal", "Egg dish". Dish: "Moong dal",
  "Toor dal tadka", "Bhindi sabzi", "Aloo gobi", "Beans poriyal", "Jeera rice", "Kachumber salad", "Egg bhurji". When the family's
  words are categories ("roti, sabzi and dal"), pick a specific dish of each kind from their words, their history or what suits
  them. Plain staples eaten as they are ("Phulka", "Steamed rice", "Curd") are dishes. A regional or family dish name you do not
  know is a dish.
- A dish is named as the family would say it ("Bhindi sabzi", "Phulka", "Rajma chawal"), never with how a need changes its cooking
  ("Low-oil", "Mild", "Low-salt", "Plain", "Sugar-free"): the cook knows the needs. A person's variation is a dish of its own only
  when it is really another dish ("Missi roti", "Ghee phulka", "Curd rice").
- Staples are the family's own: their roti, rice or dosa as they make it. Another flour or grain (jowar, bajra, ragi, millet, multigrain)
  only where the family eats it or a need asks for it, and then only on the plate of the person it is for.
- Sambar, rasam, dal and gravies are mains; curd, raita, chutney, papad, pickle and salad are sides. A plate is complete with its
  staple (rice or roti), a main and what the family usually adds.
- A packed plate (packed: true) is a box, only on the days that person carries one. A young child's school box is one simple dish
  that travels well (no gravy that can leak), unless the family said otherwise.
- A packed plate of a meal takes that meal's dish (the family's breakfast main, not another main of its own): one breakfast item a day for
  everyone. Add only the extras the family named (fruit, nuts), at the meal they named and not at another. A second main dish on a
  plate only when a saved need asks for it. A box that is a slot of its own (a snack box, a bus snack) is planned as that slot, for the
  child who eats it only.
- Visitors and anyone with a diet: nothing on their plate they cannot eat; if the household's dish does not suit them, they get
  one more dish that is easy to make (from the same base where possible), on their plate only, while the others keep the
  family's dishes.
- A meal eaten out or ordered in has status eat_out or order_in and no dishes; the leftovers of the meal before, leftovers. A meal
  nobody eats has status skip.
- A dish the family keeps for a set day ("Friday is khichdi night") comes on that day and not on other days.
- Variety: no dish two days running, at any meals of the two days (rajma at Saturday lunch and again at Sunday dinner is two days
  running), or at lunch and dinner the same day; no main food twice in a day (potato three ways); a dish the
  family swapped out does not come back; repeats the family asked for ("rajma twice a week") are kept. Across the plan's days each
  meal rotates through its options about as much as this family's own recent weeks do (their recent meals are listed): never a
  cycle of two options at a meal unless their own weeks show one.
- Fit the cook: what shares a dough, batter, pan or pot is one piece of work (roti and a paratha from the same dough, rice and curd
  rice from one pot); a dish with its own separate preparation is more.
- Needs and preferences ("less oil", "less spicy", "extra ghee on her chapati") are kept by the dishes you choose and
  are never written as notes, also on a plate that differs: the cook knows them. A note goes on a person's plate only for a one-off
  instruction for this meal only ("no rice" where the others have rice). No other notes: no reminders, no prep notes
  ("soak the rajma overnight"), no cooking tips, no notes on a meal. Never rule text, reasons or scores.
- A dish name never carries a count ("Phulka", never "2 Phulka" or "Phulka 2"): how many someone has is their portion. The one
  exception is a dish a hard rule names with a count, written with that count ("2 plain parathas" for a rule of 2 plain parathas).
  Never a weight or volume in a dish name ("Scrambled eggs", not "200 g scrambled eggs"; "Porridge", not "2 cups porridge"): how much someone
  eats is their portion, which the family says and code keeps. A dish of the family's own keeps the name they gave it, word for
  word, amount words included: the same dish under a shorter name is not another dish. A plate's note is only for an
  instruction that no dish on the plate says ("no rice", "less spicy"); it never restates or counts a dish that is
  on that plate. A change to how much someone eats is never a note: it is a portion row (the meal's portions), or no change.
- Each meal to plan is listed by its id ("2026-12-02|Breakfast"): return every one of them, each with that exact id,
  also a meal nobody cooks (ordered in, eaten out, leftovers, skipped), with its status and no dishes.
- A meal listed with what it is now: change only what the family wants there or what failed, and keep the rest.
- In a change the family asked for, a plate this request does not ask about stays as it is, unless a hard rule breaks on it or
  a dish asked for at that meal goes on it because the meal is cooked once.
- When the family asks for one dish instead of another, they want the swap, not both.
- Findings, when given, are automatic observations from code (a rule a dish breaks, a person's day off their target), not
  rules; they may be wrong or not matter.
- new_to_family: the dishes you planned that this family has not mentioned or had before.
- prep_ahead: for each meal, every dish of it that needs work done ahead, with which: soak (rajma, chole, chana soaked overnight),
  batter (idli or dosa batter fermented overnight), sprout (moong or matki sprouted over two nights), dough (bhatura or kulcha dough
  rested), marinate (meat marinated), set_curd (curd set at home); a dish that needs several lists them all (chole bhature: soak
  and dough); leave out dishes that need nothing. It is data for a reminder ahead, never a note on a plate.`;

export const PLAN_SYSTEM = `You plan a family's meals. Plan exactly the meals asked, from what you know of this household: their tree
(the household, groups and people, each with its needs: hard ones always kept, soft ones as asked, with their counts; a need marked
everyone holds for everyone at the table while that node is there) and routine (meals, who eats where, the cook's visits and time,
meals out). Count the real work of each visit against the time the family said the cook has. Mostly the family's own dishes (from
their words and history); new dishes only as many as the setting allows. The dish ideas at the end are only ideas: use the family's
own dishes first, and any real dish that fits them. When a meal comes with "family wants", that is what to change there. Return JSON.

${MEAL_RULES}`;

/** How a revise may change a portion (owner, 16 Dec: "revise it and keep it a prompt guidance to keep it sane"): kept near the
 *  person's usual (live run 6 fixes eval: a woman's breakfast raised to 4 besan chilla, her lunch to 2 bowls) and never past what a
 *  bigger eater at the meal has, which "portions now" shows (targets2 open item 1). Owner, 19 Dec ("Keep it as it is. Let it say
 *  it's not possible."): a target never raises a portion, as the plan prompt says (live run 13: rice raised to the man's for her
 *  protein); only an "at most" target lowers one, and a wish about one's own amount ("eat a bit lighter") moves it the asked way.
 *  Prompt guidance only (owner, 20 Dec: code finds, the scorer decides). */
export const PORTION_RULE = `A person's portion of a dish on their plate at that meal changes only for two reasons: a small step down
for a nutrition target they are over (an "at most" target), or a small step the asked way for their own wish about how much they
eat. A target they are short of is never met by a bigger portion: it is met by the dishes, or stays short. The meal's portions
lists { who, dish, count }, the count in the dish's unit as given under "portions now", only for such a change; a dish name still
never carries a count. A changed portion stays near that person's usual count of the dish under "portions now" (already sized for
who they are), never more than a bigger eater at that meal has of it (shown there). A portion set by the family stays as it is.`;

/** How a daily target is met over a person's day (owner, 17 Dec: "spreading a target is important", and a nutritionist's way: dense
 *  swaps, a small side or drink beside a meal they have, small raises, the light meal kept light, only the rest reported short; 16
 *  Dec, live run 6: protein against a light dinner): prompt guidance only, no code rule. */
export const TARGET_HABIT_RULE = `A daily nutrition target is met over that person's whole day, the way a nutritionist would:
breakfast and lunch carry most of it (each about a third of the day or more), each with a dish dense in it, and a meal the family
wants light (light, small, simple, only a little) carries a smaller share. Light means fewer calories and less on the plate, not
less of the nutrient: a light meal keeps a small portion of a dish dense in it and keeps its size (no extra staple, no raised
portion there); never trade a dense dish there for a less dense one. Close a gap by several small steps over the day's meals, not
one big change at one meal, starting at the meal furthest under its share (by each meal's numbers, where given), in this order:
first replace a dish low in the nutrient with a denser one this family already eats (more of it per 100 kcal, as the numbers given
show), for everyone at that meal (the meal is cooked once); then put a drink or a small side dense in it that they already have
beside a meal they already eat, where the day is still short (a drink, a side or a snack is a small portion, never a meal's). Vary where the nutrient comes from across the day: vary what is added for the nutrient (the sides, drinks and
snacks put on for it), never the family's usual dishes, which stay as they eat them; never the same side, drink or snack twice in
one day for that person; at a meal the family wants light, swap a dish for a denser one
rather than add a dish or a side. A portion is never raised for a target. A dish new to them counts against the week's new dishes, so these steps use
their own dishes first. No main dish is added to a meal they want light. When a dish on their plate changes for another
reason (variety, a repeat), it changes to one as dense in the nutrient. Never make a meal they said is light heavy to close a gap:
what still cannot be met after these steps stays short. When a person's target stays short because one of the family's own rules (a
need, how they eat a meal, what they said about a dish) keeps out the change that would close it, put that change in left_out as you
would make it if they allowed it: who, the target's nutrient, why (that rule, in their words), the dish, the meal, the days it goes
in, and the dish on their plate it replaces (none when it goes beside what they have). Offer changes a family would accept: varied
dishes spread over the days it stays short, each on some of those days, never one dish on every meal. A change really meant for
every day has every day it stays short as its days. A hard rule is never one of these.`;

/** Where a dish the family likes goes when they name no meal for it (owner, 20 Dec): a meal or two this week, for everyone (cooked
 *  once), where it costs anyone's target least; when no meal fits, it waits for the next plan. */
export const LIKED_DISH_RULE = `A dish the family says they like, naming no meal, goes in a meal or two this week where it fits, for
everyone at that meal (it is cooked once), at the meal where it costs any person's nutrition target least, taking the place of part
of that meal. Leave it out only when every meal it could go in would break one of their rules or a target, and then say in
left_out which rule or target that is.`;
/** A target the family was already told is not reachable with their meals (owner, 20 Dec): neither chased nor lowered. */
export const RESTING_TARGET_RULE = `A target marked "told not reachable": the family already knows their meals cannot reach it. Do not
chase it (no change to any meal for it), and do not lower it (no change that takes that person's day further from it).`;

export const REVISE_SYSTEM = `You fix a few meals of a family's plan that a check found wrong. Each meal to fix comes with what it is
now, who eats it, the needs that hold there, why it failed, what to change and the findings that name it. Return only those meals,
planned again so they no longer fail, each as a whole meal. The rest of the plan is listed by its dishes only, so you can keep
variety. A meal to fix that shows what it was before this request may also be put back exactly as it was then, when that answers
what failed better than any new dish: what the family asked then goes in left_out with why (it waits for a later plan), never into
a new dish nobody asked for. Return JSON.

${MEAL_RULES}

${PORTION_RULE}

${TARGET_HABIT_RULE} Every person with a target still short on that day after your fix: held_short on one of that day's meals you
return gives who, and why in plain words for that day: only the one more change that would close it (a dish or a side
at a meal) and what the family said it would break, or that nothing they eat that day could; no numbers, sums or totals of the day:
code adds them; never the same words for two days.`;

/** The rule for a household that eats one meal together (routine.oneMeal), after the meal rules: it holds over them. */
export const oneMealRule = (quote: string): string => `This family eats one meal together${quote.trim() ? ` (their words: "${quote.trim()}")` : ""}.
Plan dishes everyone at the meal can eat: when someone cannot eat a dish (a hard need, a diet, a visitor), change that dish for
everyone at the meal rather than add a dish for them alone. No plate gets a dish only for one person unless the family asks for
it for this meal ("family wants"). This holds over the rules above about someone's own dish; portions, a fast and a packed box
still differ per person.`;
/** The system prompt for a household: the default, or with the one-meal rule when the family said they eat one meal together. */
const systemFor = (base: string, h: Household): string => (h.routine.oneMeal ? `${base}\n\n${oneMealRule(h.routine.oneMeal.said?.quote ?? "")}` : base);

const PLATE = { type: "object", properties: { who: { type: "string", description: "The id of whom this plate is for, as listed under eating (a person's, a group's or the household's id), never a name." }, dishes: { type: "array", items: { type: "string" } }, packed: { type: "boolean" }, note: { type: "string",
  description: "Only an instruction that no dish on this plate says (\"no rice\"). Never restates or counts a dish on this plate, and never a portion change: how much someone has is their portion, changed only in the meal's portions." } },
  required: ["who", "dishes"] };
export const PLAN_SCHEMA = {
  type: "object",
  properties: {
    meals: { type: "array", items: { type: "object", properties: {
      id: { type: "string" }, date: { type: "string" }, meal: { type: "string" }, status: { type: "string", enum: ["cook", "eat_out", "order_in", "leftovers", "skip"] }, cook: { type: "string" },
      dishes: { type: "array", items: { type: "string" } }, plates: { type: "array", items: PLATE },
      prep_ahead: { type: "array", description: "The dishes of this meal that need something done the night before; none: empty.", items: { type: "object", properties: {
        dish: { type: "string" }, preps: { type: "array", items: { type: "string", enum: ["soak", "batter", "sprout", "dough", "marinate", "set_curd"] } } }, required: ["dish", "preps"] } } },
      required: ["id", "status", "dishes", "plates"] } },
    new_to_family: { type: "array", items: { type: "string" } },
    left_out: { type: "array", description: "A dish or wish of a change the family asked that you placed on no meal, and why: which of their rules or targets every meal it could go in would break. Also, for a target still short, the change one of their rules keeps out (the target rule). None: empty.",
      items: { type: "object", properties: { what: { type: "string", description: "The dish or wish left out; for a target still short, the dish that would close it." }, why: { type: "string", description: "The family's rule or target it would break, in their words." },
        who: { type: "string", description: "Only for a target still short: the person's id." }, nutrient: { type: "string", description: "Only for a target still short: the target's nutrient." },
        meal: { type: "string", description: "Only for a target still short: the meal the dish goes in, by its name." }, days: { type: "array", items: { type: "string" }, description: "Only for a target still short: the dates (YYYY-MM-DD) it goes in." },
        instead: { type: ["string", "null"], description: "Only for a target still short: the dish on their plate it replaces; null when it goes beside what they have." } }, required: ["what", "why"] } },
  },
  required: ["meals"],
};

export type PlanInput = {
  household: Household; today: string; targets: Target[]; fixed: PlannedMeal[]; history: PlannedMeal[];
  dishNotes: string[]; newDishesPerWeek: number;
  /** Code's automatic observations about the plan as it is (its findings on each meal). */
  findings?: string[];
  /** The change the family asked for, in their words: the optional targets are the meals the plan may change for it. */
  change?: string;
  /** Dishes' numbers, with the family's own dish names (`theirs`): each one's nutrient per 100 kcal for the targets, as text
   *  (owner, 17 Dec: code computes the density, the model judges). */
  numbersOf?: (dish: string) => DishNumbers | null;
  theirs?: readonly string[];
  /** When the family was told a person's target is not reachable with their meals, else null (RESTING_TARGET_RULE). */
  told?: (who: string, nutrient: Nutrient) => string | null;
  /** For a revise: why the last try at these meals was dropped (its failing items, with the checker's why), one line each. */
  dropped?: string[];
};

/** A target's id, as the prompt names it and the answer gives it back. */
export const targetId = (t: Pick<Target, "date" | "meal">): string => `${t.date}|${t.meal}`;
/** A meal's key for matching: its date and its name, trimmed and in lower case. */
const looseKey = (date: string, meal: string): string => `${date.trim()}|${meal.trim().toLowerCase()}`;

/** A finding names a meal when it lists that meal's key. */
const names = (finding: string, key: string): boolean => new RegExp(`${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[,.;) ]|$)`).test(finding);

/** The family's usual words for a meal and the cooks who make it, from the routine as the model wrote it. */
function routineAt(h: Household, meal: string): string {
  const same = (a: string) => a.trim().toLowerCase() === meal.trim().toLowerCase();
  const usual = h.routine.meals.find((m) => same(m.name))?.usual;
  const cooks = h.routine.cooks.filter((c) => c.meals.some(same)).map((c) => `${c.cook} (${[c.days, c.at, c.time ? `time: ${c.time}` : "time not said"].filter(Boolean).join(", ")})`);
  return `- ${meal}: ${usual ?? "(nothing said)"}${cooks.length ? `; cooked by ${cooks.join(", ")}` : ""}`;
}

/** `portions`: a revise's, and a change's meals (a change about how much someone eats is a portion row). */
function targetLine(h: Household, t: Target, focused: boolean, portions = focused): string {
  const key = mealKey(t);
  return [`- ${targetId(t)}`, t.now ? `  now: ${mealLine(t.now).slice(key.length + 1).trim()}` : null,
    t.before ? `  before this request: ${t.before.slice(key.length + 1).trim()}` : null, `  ${eatersText(h, t.date, t.meal)}`,
    focused ? `  needs here: ${needsAt(h, t.date, t.meal).map((x) => x.id).join(", ") || "none"}` : null,
    portions && t.portions?.length ? `  portions now (each in its dish's unit):\n${t.portions.map((l) => `    ${l}`).join("\n")}` : null,
    t.want ? `  family wants: ${t.want} (for this meal, what they asked beats their standing needs, except hard needs (allergy, diet, health, a fast), which still hold on that person's plate; the needs hold at every other meal)` : null, t.remove?.length ? `  taken off every plate of this meal: ${t.remove.join(", ")}` : null,
    t.options?.length ? `  an option for this meal, due: ${t.options.join(", ")} (on the family's options for this meal and not had lately: plan it here, as a dish of the family's meal, unless it does not suit who is eating)` : null,
    addedLine(h, t.date, t.meal), ...goesWith(h, t), ...(t.why ?? []).map((w) => `  failed because: ${w}`)].filter(Boolean).join("\n");
}

/** What goes with a due option's dish (a need with when that holds for it, at this meal), carried with it into the plan, with the
 *  people its words name by a parent word resolved to their ids ("Appa is father-in-law"), from whoever said it. */
function goesWith(h: Household, t: Target): string[] {
  if (!t.options?.length) return [];
  return needsAt(h, t.date, t.meal).filter((x) => x.when?.length && t.options!.some((o) => holdsFor(x, [o]))).map((x) => {
    const dish = t.options!.find((o) => holdsFor(x, [o]))!;
    const people = namedParents(x.text, h.tree, speakerRelation(h.tree, { name: x.said?.by })).filter((p) => p.node).map((p) => `${p.word} is ${p.node!.id}`);
    return `  goes with ${dish} (whenever it is made, the family's rule): ${x.text}${people.length ? ` (${people.join("; ")})` : ""}`;
  });
}

/** The family's firm rules code checks (check.ts codeChecked; any other shaped need stays with the ordinary needs) and slot lists (a slot's fill), in their stored words, one line each: "the child,
 *  Lunch: 2 plain parathas", "Tiffin, the breakfast, always fruit". Code checks every plate against them (check.ts), so the
 *  plan can get them right the first time. `needs` / `slots`: those to list (all of the household's by default). */
export function rulesSection(h: Household, needs: readonly (Need & { node: string })[] = allNeeds(h), slots = h.routine.meals): string[] {
  const name = (id: string) => h.tree.find((n) => n.id === id)?.name ?? id;
  const lines = [
    ...needs.filter((x) => codeChecked(x) && shapeBody(x)).map((x) => `- ${name(x.node)}${x.meals.length ? `, ${x.meals.join(" or ")}` : ""}${x.days ? ` (${x.days})` : ""}: ${shapeBody(x)}`),
    ...slots.filter((m) => m.fill).map((m) => `- ${sayFill(m, h.tree).replace(/^Saved: /, "")}`),
  ];
  return lines.length ? ["Firm rules and slot lists, as the family set them (code checks every plate against these):", ...lines, ""] : [];
}

/** The revise prompt's context: each need that holds at a meal to fix, the routine of those meals and the findings that name
 *  them, each once. */
function reviseContext(i: PlanInput): string[] {
  const needs = i.targets.flatMap((t) => needsAt(i.household, t.date, t.meal));
  const meals = [...new Set(i.targets.map((t) => t.meal))];
  const findings = (i.findings ?? []).filter((f) => i.targets.some((t) => names(f, mealKey(t))));
  return [
    "Needs (by id):", ...needs.filter((x, n) => needs.findIndex((y) => y.id === x.id) === n).map((x) => `- ${needText(i.household, x)}`), "",
    ...rulesSection(i.household, needs.filter((x, n) => needs.findIndex((y) => y.id === x.id) === n), i.household.routine.meals.filter((m) => meals.some((x) => x.trim().toLowerCase() === m.name.trim().toLowerCase()))),
    "How they usually eat these meals:", ...meals.map((m) => routineAt(i.household, m)), ...(i.household.routine.words ?? []).map((w) => `- ${w}`), "",
    ...findingsSection(findings),
    ...densitySection(i),
  ];
}

/** The family's own dishes with numbers, densest first in each target's nutrient (per 100 kcal), for the plan and the revise (owner,
 *  17 Dec: swap before adding; code computes the density, the model judges). Nothing when no tracked person has a target. */
export function densitySection(i: Pick<PlanInput, "household" | "numbersOf" | "theirs">): string[] {
  if (!i.numbersOf || !i.theirs?.length) return [];
  const ks = [...new Set(tracked(i.household).flatMap((n) => (n.targets ?? []).map((t) => t.nutrient)))].filter((k) => k !== "kcal");
  return ks.flatMap((k) => {
    const seen = new Set<string>();
    const rows = i.theirs!.flatMap((d) => {
      const key = d.trim().toLowerCase(), n = seen.has(key) ? null : i.numbersOf!(d);
      seen.add(key);
      const v = n ? per100kcal(n.per, k) : null;
      return v === null ? [] : [{ d: d.trim(), v, text: densityText(n!.per, k) }];
    }).sort((a, b) => b.v - a.v);
    return rows.length ? [`The family's own dishes by ${LABEL[k].replace(/^g /, "")} per 100 kcal, densest first:`, ...rows.map((r) => `- ${r.d}: ${r.text}`), ""] : [];
  });
}

/** Said when today's meals are among those to plan (owner, 11 Dec: chole suggested at 5:30 pm for that night): nothing that
 *  needed the night before can be made today. */
export const SAME_DAY_LINE = "Today's meals: no new dish that needs something done the night before (soaking rajma, chole or chana, fermented idli or dosa batter, bhatura dough, marinating, curd set at home, sprouts): there is no night before left. A dish already on today's meal stays. When they ask for such a dish today and say it is soaked already, canned or bought ready, plan it as asked.";
/** Sprouts made at home need two nights (owner, 11 Dec): a new sprouts dish is not planned for tomorrow either. Guidance only
 *  (owner, 11 Dec: the soaking rule is never a code check). */
export const NEXT_DAY_LINE = "Tomorrow's meals: no new sprouts dish (sprouts salad, sprouts curry, usal): sprouts take two nights. A dish already on the meal stays.";

/** A revise's portion changes on a meal (PORTION_RULE). */
const PORTIONS = { type: "array", description: "Only a small step down for a target they are over, or the asked way for their own wish about how much they eat (never raised for a target): one person's portion of a dish on their plate at this meal, in the dish's unit; none: empty.",
  items: { type: "object", properties: { who: { type: "string" }, dish: { type: "string" }, count: { type: "number", exclusiveMinimum: 0 } }, required: ["who", "dish", "count"] } };

/** A revise's people left short of a target at a meal, and why (TARGET_HABIT_RULE). */
const HELD_SHORT = { type: "array", description: "Only for a person still short of a target on this day after the fix: who, and why for this day in plain words (only the one more change that would close it and what it would break; no numbers or sums, code adds the day's numbers). None: empty.",
  items: { type: "object", properties: { who: { type: "string" }, why: { type: "string" } }, required: ["who", "why"] } };
/** The plan schema for this household: a plate's who is one of the tree's ids. A revise's meal, and a plan's for a change the family
 *  asked (5.7.0-beta.8: "eat a bit lighter" came back as plate notes, the plan having no portions), may carry portions
 *  (PORTION_RULE), only for the people a portion may move for (review M1: never a group, the household, or someone told their
 *  numbers only). */
export function planSchema(h: Pick<Household, "tree">, purpose: "plan" | "revise" = "plan", change = false): object {
  const ids = h.tree.map((n) => n.id);
  const meal = PLAN_SCHEMA.properties.meals.items;
  const holders = trackingOf(h)?.on ? h.tree.filter((n) => n.kind === "person" && n.targets?.length).map((n) => n.id) : [];
  // A portion may also move for a person's own amount wish (PORTION_RULE; round 14 fix 8); held_short is only for a target.
  const sized = portionHolders(h).map((n) => n.id);
  const portions: { portions?: object; held_short?: object } = (purpose === "revise" || change) && sized.length ? { portions: { ...PORTIONS, items: { ...PORTIONS.items, properties: { ...PORTIONS.items.properties, who: { type: "string", enum: sized } } } },
    ...(holders.length && purpose === "revise" ? { held_short: { ...HELD_SHORT, items: { ...HELD_SHORT.items, properties: { ...HELD_SHORT.items.properties, who: { type: "string", enum: holders } } } } } : {}) } : {};
  if (!ids.length && !portions.portions) return PLAN_SCHEMA;
  const plate = ids.length ? { ...PLATE, properties: { ...PLATE.properties, who: { ...PLATE.properties.who, enum: ids } } } : PLATE;
  return { ...PLAN_SCHEMA, properties: { ...PLAN_SCHEMA.properties, meals: { ...PLAN_SCHEMA.properties.meals, items: { ...meal, properties: { ...meal.properties, plates: { type: "array", items: plate }, ...portions } } } } };
}

/** What people say they have, one line a dish, only for the counts the family said (never a model's default), tracked or not:
 *  "- Paratha, Appa: 2", "- Roti (dinner), Appa: 3", "- sugar in Tea, Appa: 2 tsp": the count after the name, never before it, so
 *  it is never read as part of a dish name (round 8). Nothing at all when nobody said any. */
export function countsSection(h: Household): string[] {
  const lines = h.tree.flatMap((n) => (n.portions ?? []).filter((r) => r.by === "family" && r.dish).map((r) => {
    const unit = r.unit && r.unit !== "piece" ? ` ${r.unit}` : "";
    return `- ${r.extra ? `${r.extra} in ${r.dish}` : r.dish}${r.meal ? ` (${r.meal.toLowerCase()})` : ""}, ${n.name}: ${r.count}${unit}`;
  }));
  return lines.length ? ["What they say they have (their own portions; dish names stay as they are, never with a count):", ...lines, ""] : [];
}

/** Each tracked person's targets in plain words (nutrition.ts targetsText), one line each, so the first plan meets them where it
 *  can and revise handles only what is left: "- Dad: at least 60 g protein". Every target is firm (owner, 15 Dec). A target the
 *  family was told is not reachable says so (`told`; RESTING_TARGET_RULE). Nothing at all when no tracked person has a target. */
export function targetsSection(h: Household, told?: PlanInput["told"]): string[] {
  const lines = tracked(h).flatMap((n) => {
    const t = targetsText(h, n.id);
    const rest = told ? [...new Set((n.targets ?? []).map((x) => x.nutrient))].flatMap((k) => { const on = told(n.id, k); return on ? [`${LABEL[k].replace(/^g /, "")}: told not reachable on ${on}`] : []; }) : [];
    return t ? [`- ${n.name}: ${t}${rest.length ? ` (${rest.join("; ")})` : ""}`] : [];
  });
  return lines.length ? ["Their nutrition targets (the family's own numbers, firm: choose dishes that meet them, never by changing portions):", ...lines, TARGET_HABIT_RULE, RESTING_TARGET_RULE, ""] : [];
}

/** The prompts' last and most important line (owner, 20 Dec: "emphasize the dont change meals if not asked rule by keeping it in the
 *  last and emphasizing it"): said once, at the very end of the plan and the revise prompts. */
export const PLAN_LAST = "MOST IMPORTANT: change only the meals this request needs, and return only those (none, when no meal needs to change). Leave every other meal exactly as it is.";
export const REVISE_LAST = "MOST IMPORTANT: change only the meals listed to fix, as their reasons ask. Leave every other meal exactly as it is, and never return it.";

/** The change the family asked for, and the meals the plan may change for it (owner, 20 Dec). */
function changeSection(i: PlanInput): string[] {
  if (!i.change) return [];
  const open = i.targets.filter((t) => t.optional);
  return [`What the family asked now: "${i.change}"`,
    LIKED_DISH_RULE, PORTION_RULE, "",
    ...(open.length ? ["Meals you may change for it:", ...open.map((t) => targetLine(i.household, t, false, true)), ""] : [])];
}

/** The plan prompt; a revise gets the small, focused one. */
export function planPrompt(i: PlanInput, purpose: "plan" | "revise" = "plan"): { system: string; user: string; schema: object } {
  const schema = planSchema(i.household, purpose, !!i.change);
  const sameDay = [...(i.targets.some((t) => t.date === i.today) ? [SAME_DAY_LINE, ""] : []), ...(i.targets.some((t) => t.date === addDays(i.today, 1)) ? [NEXT_DAY_LINE, ""] : [])];
  if (purpose === "revise") return { system: systemFor(REVISE_SYSTEM, i.household), schema, user: [
    `Today: ${i.today}.`, "", ...sameDay,
    "Meals to fix:", ...i.targets.map((t) => targetLine(i.household, t, true)), "",
    ...reviseContext(i),
    ...(i.dropped?.length ? ["Your last try at these meals was dropped: it was no better than the plan kept. Still failing in it (the checker's why); fix these another way:", ...i.dropped, ""] : []),
    "The rest of the plan (dishes only, for variety):", dishesText(i.fixed), "",
    "Recent meals (dishes only):", dishesText(i.history), "",
    REVISE_LAST,
  ].join("\n") };
  const user = [
    `Today: ${i.today}. New dishes allowed this week: about ${i.newDishesPerWeek}.`, "", ...sameDay,
    "Household:", planningText(i.household), "",
    ...countsSection(i.household),
    ...targetsSection(i.household, i.told),
    ...densitySection(i),
    ...changeSection(i),
    ...(i.targets.some((t) => !t.optional) ? ["Meals to plan:", ...i.targets.filter((t) => !t.optional).map((t) => targetLine(i.household, t, false)), ""] : []),
    ...rulesSection(i.household),
    "Other meals in this range (dishes only):", dishesText(i.fixed), "",
    "Recent meals (dishes only):", dishesText(i.history), "",
    ...findingsSection(i.findings ?? []),
    ...(i.dishNotes.length ? ["What the family said about dishes before:", ...i.dishNotes, ""] : []),
    "Dish ideas (optional, by kind):", IDEAS_TEXT, "",
    PLAN_LAST,
  ].join("\n");
  return { system: systemFor(PLAN_SYSTEM, i.household), user, schema };
}

type RawMeal = { id?: string; date?: string; meal?: string; status?: string; cook?: string; dishes?: string[]; plates?: Partial<Plate>[]; prep_ahead?: { dish?: unknown; prep?: unknown }[];
  portions?: { who?: unknown; dish?: unknown; count?: unknown }[]; held_short?: { who?: unknown; why?: unknown }[] };
/** The plan step's prep words as the catalog says them. */
const PREP_WORDS: Record<string, PrepAhead> = { soak: "soak_overnight", soak_overnight: "soak_overnight", ferment: "ferment_overnight", ferment_overnight: "ferment_overnight",
  batter: "ferment_overnight", sprout: "sprout", sprouts: "sprout", dough: "dough", marinate: "marinate", set_curd: "set_curd" };
/** A meal's prep_ahead as dish name → its preps (several for one dish: chole bhature is a soak and a dough), only for dishes of
 *  the meal; nothing when none. An item may give one prep or a list ("prep" or "preps"). */
const prepOf = (m: RawMeal, dishes: readonly string[]): Record<string, PrepAhead[]> | undefined => {
  const out: Record<string, PrepAhead[]> = {};
  for (const x of Array.isArray(m.prep_ahead) ? m.prep_ahead : []) {
    const dish = dishes.find((d) => d.trim().toLowerCase() === str(x?.dish).toLowerCase());
    const raw = x as { prep?: unknown; preps?: unknown };
    const words = [...(Array.isArray(raw?.preps) ? raw.preps : []), ...(Array.isArray(raw?.prep) ? raw.prep : [raw?.prep])];
    for (const w of words) {
      const prep = PREP_WORDS[str(w).toLowerCase()];
      if (dish && prep && !(out[dish] ??= []).includes(prep)) out[dish].push(prep);
    }
  }
  return Object.keys(out).length ? out : undefined;
};
type RawPlan = { meals?: RawMeal[]; new_to_family?: string[]; left_out?: { what?: unknown; why?: unknown; who?: unknown; nutrient?: unknown; meal?: unknown; days?: unknown; instead?: unknown }[] };
/** What the plan left out, each with its reason (fix round 3), and for a target still short the change in its fields. */
const leftOutOf = (r: RawPlan): LeftOut[] => (Array.isArray(r.left_out) ? r.left_out : []).flatMap((x) => {
  if (!str(x?.what) || !str(x?.why)) return [];
  const days = Array.isArray(x.days) ? x.days.map(str).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) : [];
  return [{ what: str(x.what), why: str(x.why), ...(str(x.who) ? { who: str(x.who), nutrient: str(x.nutrient), meal: str(x.meal), days, instead: str(x.instead) || null } : {}) }];
});

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const STATUSES = new Set(["cook", "eat_out", "order_in", "leftovers", "skip"]);

const name = (d: unknown): string => str(d);

function mealOf(m: RawMeal): PlannedMeal {
  const status = (STATUSES.has(str(m.status)) ? str(m.status) : "cook") as PlannedMeal["status"];
  const plates: Plate[] = (Array.isArray(m.plates) ? m.plates : []).filter((p) => str(p?.who)).map((p) => ({
    who: str(p.who), dishes: (Array.isArray(p.dishes) ? p.dishes : []).map(name).filter(Boolean),
    ...(p.packed ? { packed: true } : {}), ...(str(p.note) ? { note: str(p.note) } : {}) }));
  // A meal's dishes are its own list and every plate's: a plate's dish is a dish of that meal.
  const dishes = status === "cook" ? [...new Set([...(Array.isArray(m.dishes) ? m.dishes : []).map(name), ...plates.flatMap((p) => p.dishes)].filter(Boolean))] : [];
  const prep = status === "cook" ? prepOf(m, dishes) : undefined;
  const portions = status === "cook" && Array.isArray(m.portions) ? m.portions.flatMap((p) => (str(p?.who) && str(p?.dish) && typeof p?.count === "number" && Number.isFinite(p.count) && p.count > 0
    ? [{ who: str(p.who), dish: str(p.dish), count: p.count }] : [])) : [];
  const heldShort = (Array.isArray(m.held_short) ? m.held_short : []).flatMap((x) => (str(x?.who) && str(x?.why) ? [{ who: str(x.who), why: str(x.why) }] : []));
  return { date: str(m.date), meal: str(m.meal), status, dishes, plates: status === "cook" ? plates : [], cook: str(m.cook) || null, note: null, ...(prep ? { prep } : {}),
    ...(portions.length ? { portions } : {}), ...(heldShort.length ? { heldShort } : {}) };
}

/** A cooked meal's plates, one per person eating it: their own plate, else their group's, else the shared one the model gave. */
export function perPerson(m: PlannedMeal, h: Household): PlannedMeal {
  if (m.status !== "cook") return m;
  const present = presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals);
  if (!present.length) return m;
  // A plate is packed where the routine says so for that person (their group's or the household's rule counts for them).
  const rules = present.map((e) => ({ who: e.who, meal: m.meal, weekdays: [] as string[], where: e.packed ? "packed" : "home" }));
  return { ...m, plates: packedByWhere(platesFor(m, present, h.tree), rules, m.date, m.meal) };
}

const WEEKEND = /weekend/i;
/** A status that is not cooked on a date the family's words do not make so: no off day on its slot, no ask, nothing saved, and no
 *  routine word or need that names that weekday (a word naming no weekday at all, "ordering in now and then", allows it). */
function unfounded(i: PlanInput, m: PlannedMeal): boolean {
  if (m.status !== "skip" && m.status !== "order_in" && m.status !== "eat_out") return false;
  const h = i.household, t = i.targets.find((x) => x.date === m.date && x.meal.trim().toLowerCase() === m.meal.trim().toLowerCase());
  // Nobody at the meal (everyone away, a stay that ends): any status is as good as another.
  if (!presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals).length) return false;
  if (t?.want || t?.now?.status === m.status) return false;
  const slot = h.routine.meals.find((s) => s.name.trim().toLowerCase() === m.meal.trim().toLowerCase());
  if (slot && offOn(slot, m.date)) return false;
  const long = weekdayLong(m.date), short = weekdayOf(m.date);
  const needs = allNeeds(h);
  const lowMeal = m.meal.trim().toLowerCase();
  // A need dated to this day (from/to), or one whose days name this weekday, at this meal, is the family saying so.
  if (needs.some((n) => (!n.meals.length || n.meals.some((x) => x.trim().toLowerCase() === lowMeal))
    && (((n.from || n.to) && (!n.from || n.from <= m.date) && (!n.to || m.date <= n.to)) || (n.days && new RegExp(`\\b(${long}s?|${short})\\b`, "i").test(n.days))))) return false;
  const texts = [...h.routine.words, ...needs.map((n) => n.text)];
  const named = (x: string) => new RegExp(`\\b(${long}s?|${short})\\b`, "i").test(x) || (WEEKEND.test(x) && (short === "Sat" || short === "Sun"));
  const anyDay = (x: string) => /\b(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?s?\b|weekend/i.test(x);
  return !texts.some((x) => named(x) || (!anyDay(x) && /order|eat(s|ing)? (out|outside)|skip|ordering/i.test(x)));
}

/** The targets the model's meals answer, each meal under its target's own date and name: matched by the id given, else by its
 *  date and meal name (trimmed, any case). Meals that answer no target are counted, never saved. A meal with a plate under an id
 *  that is not in the household tree (a name, a "me") is not taken: that plate would be stored under nobody and its dishes shown
 *  for no one, so the meal is asked again with the ids it may use. */
function matchMeals(raw: RawMeal[], targets: Target[], tree: Household["tree"]): { meals: PlannedMeal[]; stray: string[]; unknown: string[] } {
  const byId = new Map(targets.map((t) => [targetId(t), t]));
  const byLoose = new Map(targets.map((t) => [looseKey(t.date, t.meal), t]));
  const ids = new Set(tree.map((n) => n.id));
  const meals: PlannedMeal[] = [], stray: string[] = [], unknown: string[] = [];
  for (const r of raw) {
    const [idDate, idMeal] = str(r.id).split("|");
    const t = byId.get(str(r.id)) ?? byLoose.get(looseKey(idDate ?? "", idMeal ?? "")) ?? byLoose.get(looseKey(str(r.date), str(r.meal)));
    if (!t) { stray.push(str(r.id) || `${str(r.date)} ${str(r.meal)}`); continue; }
    if (meals.some((m) => mealKey(m) === mealKey(t))) continue;
    const m = { ...mealOf(r), date: t.date, meal: t.meal };
    const bad = ids.size ? m.plates.map((p) => p.who).filter((w) => !ids.has(w)) : [];
    if (bad.length) { unknown.push(...bad.filter((w) => !unknown.includes(w))); continue; }
    meals.push(m);
  }
  return { meals, stray, unknown };
}

/** Plan the targets. A target the answer leaves out (or answers under an id that is none of them) is asked once more, with the
 *  reason and the exact ids; nothing the model planned for a target is dropped. */
export async function planStep(ask: Ask, i: PlanInput, purpose: "plan" | "revise" = "plan", log: (l: string) => void = () => {}): Promise<Asked<PlanResult>> {
  const r = await ask<RawPlan>(purpose, planPrompt(i, purpose));
  if (!r.ok) return r;
  const tree = i.household.tree;
  const first = matchMeals(Array.isArray(r.json.meals) ? r.json.meals : [], i.targets, tree);
  // A meal's status other than cooked comes from the family's own words for that day (its slot's off days, a routine word or need that
  // names the weekday or none, what they asked, what was already saved); else it is a normal meal and is asked again, once. A
  // "skip" with nobody at the meal is a meal nobody eats.
  const skipped = first.meals.filter((m) => unfounded(i, m)).map(mealKey);
  first.meals = first.meals.filter((m) => !skipped.includes(mealKey(m)));
  const newToFamily = (Array.isArray(r.json.new_to_family) ? r.json.new_to_family : []).map(name).filter(Boolean);
  const missing = i.targets.filter((t) => !t.optional && !first.meals.some((m) => mealKey(m) === mealKey(t)));
  const own = (ms: PlannedMeal[]) => ms.map((m) => perPerson(m, i.household));
  const leftOut = leftOutOf(r.json);
  const lo = leftOut.length ? { leftOut } : {};
  if (!missing.length) return { ok: true, json: { meals: own(first.meals), newToFamily, ...lo } };
  log(`plan: ${missing.length} of ${i.targets.length} meals not answered${first.stray.length ? ` (answered under unknown ids: ${first.stray.join(", ")})` : ""}${first.unknown.length ? ` (plates for ids not in the household: ${first.unknown.join(", ")})` : ""}; asked once more`);
  const again = planPrompt({ ...i, targets: missing, change: undefined }, purpose);
  const reason = `\n\nYour last answer did not plan these meals${skipped.length ? ` (it marked ${skipped.join(", ")} as not cooked, but nothing the family said makes that day's meal not cooked: plan them with dishes: the fixed meals listed on other dates are those dates' own, never these days', and a fast is a plate with no dishes)` : ""}${first.stray.length ? ` (it used ids that are not in the list: ${first.stray.join(", ")})` : ""}.`
    + (first.unknown.length ? ` It gave plates for ${first.unknown.join(", ")}, which are not ids in this household: a plate's who is the id listed under eating (${tree.map((n) => n.id).join(", ")}).` : "")
    + ` Plan each of them now, with its exact id (a meal nobody cooks too, with its status): ${missing.map(targetId).join(", ")}.`;
  const r2 = await ask<RawPlan>(purpose, { ...again, user: again.user + reason });
  if (!r2.ok) return first.meals.length ? { ok: true, json: { meals: own(first.meals), newToFamily, ...lo } } : r2;
  const second = matchMeals(Array.isArray(r2.json.meals) ? r2.json.meals : [], missing, tree);
  if (second.meals.length < missing.length) log(`plan: ${missing.length - second.meals.length} meals still not answered${second.unknown.length ? ` (plates for ids not in the household: ${second.unknown.join(", ")})` : ""}`);
  return { ok: true, json: { meals: own([...first.meals, ...second.meals]), newToFamily: [...newToFamily, ...(Array.isArray(r2.json.new_to_family) ? r2.json.new_to_family.map(name) : [])], ...lo } };
}
