// What stands in the way of a target still short after the last round (owner, 20 Dec): one model call names the family's own
// rules that keep a person's day short, each as one concrete plate change (a dish at a meal, or a portion); code works out the day
// total each change would reach on the short days. The still-short fact carries them as choices; nothing changes until the family
// picks one, and a pick is a normal request. Code only computes the numbers; which rule is in the way is the model's judgement. A
// hard rule (an allergy, a diet, a doctor's limit) is never a choice (review 2 I8): the call is given only the soft needs and the
// routine's words, and a change whose plate breaks a hard rule (check.ts checkPlan) is dropped.
import type { Ask } from "./ask";
import { norm } from "./catalog";
import { needsText } from "./context";
import { checkPlan } from "./check";
import { readUnknownNumbers } from "./loop";
import { dayNumbers, LABEL, plateNumbers, targetsText, withMealPortions, type DishNumbers, type Gap, type NumbersBook, type NumbersRead } from "./nutrition";
import { platesFor, presentAt } from "./presence";
import { nodeStage, STAGE_SHARE } from "./stages";
import type { Household, PlannedMeal } from "./types";
import type { HouseholdFacts } from "./setup";

/** One change the model names: the family's rule in the way (their words), for whom, at which meal (the slot's name), and the
 *  plate change: a dish to add (replacing `instead` when given), or the person's portion of a dish on their plate. */
export type WayItem = { who: string; nutrient: string; rule: string; meal: string; dish: string; instead?: string | null; count?: number | null };

export const IN_THE_WAY_SYSTEM = `A family's meal plan leaves someone short of a daily nutrition target. Name what is in the way:
each of the family's own current rules (their needs, their routine, what they said about a meal or a dish) that keeps that
person's day from reaching it, as one concrete change to their plate that would lift it: a dish at a meal (a dish to add, or one to
put in place of a dish on their plate), or their portion of a dish already on their plate (count in the dish's unit). What is in
the way is always among what the family set: their wishes and rules below, how each meal usually goes in their routine (a meal
kept light, what it usually is), and each person's share of the family's portions. A target still short means at least one of
these holds the day down, so name one to three changes a person and target, the ones that would lift the day most while keeping
the plate the family's own; a rule marked hard (an allergy, a diet, a doctor's limit) is never listed here and never broken. Only
dishes this family eats or plainly could. Never numbers of the day: code adds them. Return JSON.`;

/** The answer's shape; who and nutrient list the short people's ids and the short nutrients' keys (live 16 bug 3: an answer naming
 *  the person or the nutrient in words matched no short target and every item was dropped). */
const schemaFor = (who: string[], nutrients: string[]) => ({ type: "object", properties: { items: { type: "array", items: { type: "object", properties: {
  who: { type: "string", enum: who, description: "The person's id, as listed under Short." }, nutrient: { type: "string", enum: nutrients, description: "The nutrient's key, as listed under Short." }, rule: { type: "string", description: "The family's rule in the way, in their words." },
  meal: { type: "string", description: "The meal of the day, by its name as listed." }, dish: { type: "string" },
  instead: { type: ["string", "null"], description: "The dish on their plate it replaces; null to add it beside, or for a portion." },
  count: { type: ["number", "null"], description: "Their portion of the dish in its unit, for a portion change; null otherwise." } },
  required: ["who", "nutrient", "rule", "meal", "dish"] } } }, required: ["items"] });

/** The change on one meal: the dish onto the person's plate (in place of `instead`), or their portion of it. */
function applied(m: PlannedMeal, h: Household, x: WayItem): PlannedMeal {
  const plates = platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree);
  const on = (dishes: string[]) => dishes.some((d) => norm(d) === norm(x.dish));
  const portion = typeof x.count === "number" && x.count > 0 && plates.some((p) => p.who === x.who && on(p.dishes));
  if (portion) return { ...m, portions: [...(m.portions ?? []).filter((p) => !(p.who === x.who && norm(p.dish) === norm(x.dish))), { who: x.who, dish: x.dish, count: x.count! }] };
  const mine = plates.map((p) => (p.who !== x.who ? p : { ...p, dishes: [...p.dishes.filter((d) => !x.instead || norm(d) !== norm(x.instead)), ...(on(p.dishes) ? [] : [x.dish])] }));
  return { ...m, dishes: [...new Set([...m.dishes, x.dish])], plates: mine };
}

const round = (v: number, kcal: boolean) => (kcal ? Math.round(v / 10) * 10 : Math.round(v));

/** The changes in the way for each short person and target ("who|nutrient"), as plain lines with the day total code computed:
 *  "Rule "no eggs at dinner": Boiled eggs at Dinner instead of Dal → about 52–58 g protein a day". A failed call: none. */
export async function inTheWay(ask: Ask, i: { household: Household; plan: PlannedMeal[]; gaps: readonly Gap[]; numbers: NumbersBook; facts?: HouseholdFacts | null;
  log?: (l: string) => void }): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const log = i.log ?? (() => {});
  const groups = new Map<string, Gap[]>();
  for (const g of i.gaps) { const k = `${g.who}|${g.target.nutrient}`; groups.set(k, [...(groups.get(k) ?? []), g]); }
  if (!groups.size) return out;
  const h = i.household;
  const name = (id: string) => h.tree.find((n) => n.id === id)?.name ?? id;
  const plates = (who: string, dates: string[]) => i.plan.filter((m) => dates.includes(m.date) && m.status === "cook").map((m) => {
    const p = platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree).find((x) => x.who === who);
    return p ? `  - ${m.date} ${m.meal}: ${p.dishes.join(", ") || "(nothing)"}` : "";
  }).filter(Boolean);
  // Their share of the family's portions (fix round 5, live 15 t4: with only the soft needs and the routine's words the call named
  // nothing): the share their life stage gives, and the portions the family set for them, as one more thing they set.
  const shareLines = (who: string): string[] => {
    const n = h.tree.find((x) => x.id === who);
    const stage = n ? nodeStage(n) : null;
    const share = stage && stage !== "infant" ? STAGE_SHARE[stage] : null;
    const own = (n?.portions ?? []).filter((p) => p.by === "family" && p.dish);
    return [...(share !== null ? [`  their portions: about ${Math.round(share * 100)}% of a grown man's (${stage})`] : []),
      ...(own.length ? [`  portions the family set for them: ${own.map((p) => `${p.dish} ${p.count}`).join(", ")}`] : [])];
  };
  // Only what the family may trade (review 2 I8): soft needs and the routine's own words, never a hard rule.
  const soft: Household = { ...h, tree: h.tree.map((n) => ({ ...n, needs: (n.needs ?? []).filter((x) => !x.hard) })) };
  const words = [...h.routine.meals.filter((m) => m.usual?.trim()).map((m) => `- ${m.name}: ${m.usual!.trim()}`), ...(h.routine.words ?? []).map((w) => `- ${w}`)];
  const user = [
    "The family's rules:", needsText(soft), "",
    ...(words.length ? ["Their routine, in their words:", ...words, ""] : []),
    `Meals of the day: ${h.routine.meals.map((m) => m.name).join(", ")}`, "",
    "Short:", ...[...groups.values()].flatMap((gs) => {
      const g = gs[0]!;
      return [`- ${g.who} (${name(g.who)}), ${g.target.nutrient}: ${targetsText(h, g.who)}; short on ${gs.map((x) => `${x.date} (${round(x.have, g.target.nutrient === "kcal")} ${LABEL[g.target.nutrient]})`).join(", ")}`,
        ...shareLines(g.who), ...plates(g.who, gs.map((x) => x.date))];
    }),
  ].join("\n");
  const shortWho = [...new Set(i.gaps.map((g) => g.who))], shortKeys = [...new Set(i.gaps.map((g) => g.target.nutrient as string))];
  const r = await ask<{ items?: Partial<WayItem>[] }>("in_the_way", { system: IN_THE_WAY_SYSTEM, user, schema: schemaFor(shortWho, shortKeys) });
  if (!r.ok) { log(`in the way: not read (${r.code})`); return out; }
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  // A person named by id, by name or as listed ("wife (Ekta)"); a nutrient by its key or its word ("protein" for protein_g).
  const whoOf = (v: string) => shortWho.find((id) => [id, name(id), `${id} (${name(id)})`].some((x) => x.toLowerCase() === v.toLowerCase())) ?? "";
  const keyOf = (v: string) => shortKeys.find((k) => k === v || k.split("_")[0] === v.toLowerCase() || LABEL[k as Gap["target"]["nutrient"]] === v.toLowerCase()) ?? "";
  const raw = Array.isArray(r.json.items) ? r.json.items : [];
  const items: WayItem[] = raw.flatMap((x) => { const who = whoOf(str(x?.who)), nutrient = keyOf(str(x?.nutrient));
    return who && nutrient && str(x?.rule) && str(x?.meal) && str(x?.dish) && groups.has(`${who}|${nutrient}`)
      ? [{ who, nutrient, rule: str(x.rule), meal: str(x.meal), dish: str(x.dish), instead: str(x.instead) || null, count: typeof x.count === "number" && x.count > 0 ? x.count : null }] : []; });
  if (items.length < raw.length) log(`in the way: ${raw.length - items.length} of ${raw.length} answers dropped, no short person and target or a field empty (${JSON.stringify(raw).slice(0, 400)})`);
  // Numbers held for this call only: a dish named here reaches the dish book only when a plan puts it on a plate.
  const held = new Map<string, NumbersRead>();
  const book: NumbersBook = { of: (d) => { const x = held.get(norm(d)); return x ? { unit: x.unit, per: x.per, from: "model" } : i.numbers.of(d); }, keep: (read) => { for (const x of read) held.set(norm(x.dish), x); },
    ...(i.numbers.ingredients ? { ingredients: i.numbers.ingredients } : {}) };
  const numbersOf = (d: string): DishNumbers | null => book.of(d);
  for (const x of items.slice(0, 12)) {
    const gs = groups.get(`${x.who}|${x.nutrient}`)!;
    const k = gs[0]!.target.nutrient, kcal = k === "kcal";
    const dates = gs.map((g) => g.date);
    const at = (m: PlannedMeal) => dates.includes(m.date) && m.meal.trim().toLowerCase() === x.meal.trim().toLowerCase() && m.status === "cook";
    const changed = i.plan.map((m) => (at(m) ? applied(m, h, x) : m));
    const hits = changed.filter(at);
    if (!hits.length) { log(`in the way: "${x.rule}: ${x.dish}" dropped, no ${x.meal} on the short days`); continue; }
    // A change whose plate breaks a rule code checks (a hard rule, a slot's list; a break the plan did not have) is never offered.
    const was = new Set(checkPlan(i.plan.filter(at), h, { locked: new Set() }).map((p) => `${p.key}|${p.text}`));
    const breaks = checkPlan(hits, h, { locked: new Set() }).filter((p) => !was.has(`${p.key}|${p.text}`));
    if (breaks.length) { log(`in the way: "${x.rule}: ${x.dish}" dropped, its plate breaks a rule (${breaks.map((p) => p.text).join("; ")})`); continue; }
    const got = await readUnknownNumbers(ask, h, hits, book, numbersOf, log, i.facts ?? null);
    const hh = withMealPortions(h, changed, { numbersOf });
    const withRows = got.added.size ? { ...hh, tree: hh.tree.map((n) => (got.added.has(n.id) ? { ...n, portions: [...(n.portions ?? []), ...got.added.get(n.id)!] } : n)) } : hh;
    const days = dayNumbers(plateNumbers(changed.filter((m) => dates.includes(m.date)), withRows, numbersOf)).filter((d) => d.who === x.who && !d.partial);
    const totals = days.map((d) => round(d.numbers[k], kcal));
    const lo = Math.min(...totals), hi = Math.max(...totals);
    const change = typeof x.count === "number" ? `${x.dish} ${x.count} at ${x.meal}` : x.instead ? `${x.dish} at ${x.meal} in place of ${x.instead}` : `${x.dish} at ${x.meal}`;
    const reach = totals.length ? ` (about ${lo === hi ? lo : `${lo}–${hi}`} ${LABEL[k]} a day)` : "";
    const line = `${x.rule}: ${change}${reach}`;
    const key = `${x.who}|${x.nutrient}`;
    out.set(key, [...(out.get(key) ?? []), line]);
  }
  log(`in the way: ${[...out].map(([k, v]) => `${k}: ${v.join("; ")}`).join(" | ") || "nothing named"}`);
  return out;
}
