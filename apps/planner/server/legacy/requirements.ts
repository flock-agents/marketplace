// The family's requirements as a checklist (owner, exp.10: "requirements are captured and rules are extracted, then the plan is
// prepared and scored, and then the plan is iterated automatically until a plan that meets all requirements with high enough
// score in all places is ready"). The model reads what is saved (the rules with their quotes, the meals' plates and words, how
// often the family said their dishes come, each person's food in their own words) and lists what the plan must keep, one line
// each: its id, the family's quote, what it asks, and its scope (a person, a meal, some days, how often). Things the family called
// out to come back ("twice a week", "on weekends") are requirements too. One balanced call when the saved facts change, kept by
// their exact input; the plan's choice, its scores and the loop read the same list. Code never decides what a quote means.
import { tierOf } from "./modelTiers";
import { asc } from "drizzle-orm";
import { people } from "./db/schema";
import type { Db } from "./family";
import { mealWords, plateText } from "./judge/mealChoice";
import type { ModelRequest, ModelResult } from "./model";
import { listLibrary, listRules, listSlots } from "./slotStore";

export const REQUIREMENT_SCOPES = ["person", "meal", "days", "frequency"] as const;
export type RequirementScope = (typeof REQUIREMENT_SCOPES)[number];
/** One thing the plan must keep: the family's own quote, what it asks in a few plain words, its scope, and who and which meals
 *  it is about when it says (none: everyone, every meal). */
export type Requirement = { id: string; quote: string; asks: string; scope: RequirementScope; who?: string[]; meals?: string[] };

/** What the checklist is read from: the saved facts, as the family said them. */
export type RequirementsInput = {
  people: { name: string; words: string[] }[];
  meals: { meal: string; plates: string[]; words: string[] }[];
  rules: { quote: string; who: string | null; meals: string[] | null; days: string[] | null; dates: string | null; how_often: string | null; hard: boolean }[];
  dishes: { dish: string; meal: string; how_often: string }[];
};

export const REQUIREMENTS_PURPOSE = "meal plan: requirements";
export const REQUIREMENTS_SCHEMA = { type: "object", required: ["requirements"], properties: { requirements: { type: "array", items: { type: "object",
  required: ["id", "quote", "asks", "scope"], properties: { id: { type: "string" }, quote: { type: "string" }, asks: { type: "string" },
    scope: { type: "string", enum: [...REQUIREMENT_SCOPES] }, who: { type: "array", items: { type: "string" } }, meals: { type: "array", items: { type: "string" } } } } } } };
export const REQUIREMENTS_SYSTEM = [
  "You turn what a household said about their food into a checklist a meal plan must keep.",
  "You get each person's food in the family's words, each meal's usual plates and words, their rules with the family's quotes, and how often they said their dishes come.",
  "List every requirement a plan of their meals can keep or break, one line each: id (r1, r2 and so on), quote (the family's own words it comes from, exactly), asks (what it asks of the plan, in a few plain words), scope (person: one person's plate; meal: what a meal's plate is; days: only on some days or dates; frequency: how often something comes or must come back), who (the people it is about, when not everyone) and meals (the meals it is about, when not every meal).",
  "Something the family said should come back (a dish twice a week, a dish once a week, a kind of meal on weekends) is a frequency requirement: the plan must have it as often as they said.",
  "Keep to their words: never add a requirement they did not say, and never merge two different asks into one line. Two lines that ask the same thing are one.",
  "Answer {requirements:[{id, quote, asks, scope, who?, meals?}]}.",
].join("\n");

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()) : []);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The saved facts the checklist is read from. */
export function requirementsInput(db: Db): RequirementsInput {
  const slots = listSlots(db), rules = listRules(db).filter((r) => !r.source), library = listLibrary(db);
  const ps = db.select().from(people).orderBy(asc(people.created_at)).all().filter((p) => p.active !== 0);
  return {
    people: ps.map((p) => ({ name: p.name, words: [p.diet, p.allergies, p.dislikes, p.targets, p.portions, p.note].filter((x): x is string => !!x && !!x.trim()) }))
      .filter((p) => p.words.length),
    meals: slots.map((s) => ({ meal: s.name, plates: (s.templates ?? []).map(plateText), words: mealWords(s, []) })).filter((m) => m.plates.length || m.words.length),
    rules: rules.map((r) => ({ quote: r.quote, who: r.who, meals: r.slots, days: r.days, dates: r.from_date ? `${r.from_date} to ${r.to_date ?? r.from_date}` : null,
      how_often: r.frequency ? JSON.stringify(r.frequency) : null, hard: r.hard })),
    dishes: library.filter((r) => !!r.frequency || !!r.said).map((r) => ({ dish: r.name, meal: r.slot, how_often: [r.frequency ?? "", r.said ?? ""].filter(Boolean).join("; ") })),
  };
}

export const requirementsRequest = (input: RequirementsInput): ModelRequest => ({ tier: tierOf(REQUIREMENTS_PURPOSE), task: "plan", purpose: REQUIREMENTS_PURPOSE, system: REQUIREMENTS_SYSTEM,
  schema: REQUIREMENTS_SCHEMA, maxTokens: 4000, user: JSON.stringify(input) });

/** The answer's shape checked: each line with an id, a quote, what it asks and a known scope; ids made unique. */
export function readRequirements(r: ModelResult): Requirement[] | null {
  if (!r.ok || !isObj(r.json) || !Array.isArray(r.json.requirements)) return null;
  const out: Requirement[] = [];
  for (const x of r.json.requirements.filter(isObj)) {
    const quote = typeof x.quote === "string" ? x.quote.trim() : "", asks = typeof x.asks === "string" ? x.asks.trim() : "";
    const scope = REQUIREMENT_SCOPES.find((s) => s === x.scope);
    if (!quote || !asks || !scope) continue;
    let id = typeof x.id === "string" && x.id.trim() ? x.id.trim() : `r${out.length + 1}`;
    if (out.some((y) => y.id === id)) id = `${id}-${out.length + 1}`;
    const who = strs(x.who), meals = strs(x.meals);
    out.push({ id, quote, asks, scope, ...(who.length ? { who } : {}), ...(meals.length ? { meals } : {}) });
  }
  return out;
}

const kept = new WeakMap<object, Map<string, Requirement[]>>();
const isEmpty = (i: RequirementsInput) => !i.people.length && !i.meals.length && !i.rules.length && !i.dishes.length;

/** The household's checklist: kept by the exact saved facts it was read from (asked again only when they change); nothing saved
 *  yet, or no answer: none (logged by the caller), never a failure. */
export async function requirementsOf(db: Db, ask: (req: ModelRequest) => Promise<ModelResult>): Promise<{ list: Requirement[]; asked: boolean; stop: ModelResult | null }> {
  const input = requirementsInput(db);
  if (isEmpty(input)) return { list: [], asked: false, stop: null };
  const key = JSON.stringify(input), cache = kept.get(db as object) ?? new Map<string, Requirement[]>();
  kept.set(db as object, cache);
  const had = cache.get(key);
  if (had) return { list: had, asked: false, stop: null };
  const r = await ask(requirementsRequest(input));
  // No answer: asked again next time; an answer of no readable shape is kept as none (never asked again for the same facts).
  if (!r.ok) return { list: [], asked: true, stop: r };
  const list = readRequirements(r) ?? [];
  cache.clear();
  cache.set(key, list);
  return { list, asked: true, stop: null };
}

/** The checklist as the model's inputs show it (the choice, the scores, the diagnosis). */
export const requirementLines = (rs: Requirement[]) => rs.map((r) => ({ id: r.id, quote: r.quote, asks: r.asks, scope: r.scope, ...(r.who ? { who: r.who } : {}), ...(r.meals ? { meals: r.meals } : {}) }));
/** The requirements about a person at a meal (theirs, or everyone's), for their plate's question. */
export const requirementsFor = (rs: Requirement[], person: string, meal: string) => rs.filter((r) => r.scope !== "frequency"
  && (!r.who?.length || r.who.some((w) => w.toLowerCase() === person.toLowerCase())) && (!r.meals?.length || r.meals.some((m) => m.toLowerCase() === meal.toLowerCase())));
