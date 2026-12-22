// The plan eval's code-scored checks (constraints → plan): the saved week of a household seeded with its expected tree. Pure: plans,
// trees, numbers and answers in, check rows out. The eval's own word lists, recipe key and arithmetic are the score; the app's own
// checks are reported beside them by the runner, never used as the score.
import type { Gap, Measure } from "../../server/core/nutrition";
import type { PlannedMeal, TreeNode, WhereRule } from "../../server/core/types";
import type { Check } from "./score-read";
import { dishKey } from "./score-read";
import { dishFor } from "./dishes";
import type { LifeStage } from "../../server/core/stages";
import { keySummary, meetsKeyBar, scoreAgainstKey, type KeyScore } from "./score-key";
import { WEEK, type Forbidden, type NutritionHousehold, type Weekday } from "./types";

export const weekdayOf = (date: string): Weekday => WEEK[(new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7];
const wordRe = (w: string) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(e?s)?\\b`, "i");

/** Every forbidden word on a plate it must not be on: the person's own plate, or a shared plate ("household", a group) they eat
 *  from. Fail-closed on the listed words. */
export function forbiddenHits(plan: readonly PlannedMeal[], rules: readonly Forbidden[], tree: readonly TreeNode[]): string[] {
  const persons = new Set(tree.filter((n) => n.kind === "person").map((n) => n.id));
  const hits: string[] = [];
  for (const m of plan) {
    if (m.status !== "cook") continue;
    const day = weekdayOf(m.date);
    const plates = m.plates.length ? m.plates : [{ who: "household", dishes: m.dishes }];
    for (const r of rules) {
      if (r.days && !r.days.includes(day)) continue;
      for (const p of plates) {
        if (r.who !== "all" && p.who !== r.who && persons.has(p.who)) continue;
        for (const d of p.dishes) for (const w of r.words) if (wordRe(w).test(d)) hits.push(`${m.date} ${m.meal} ${p.who}: ${d} (${w}; ${r.why})`);
      }
    }
  }
  return [...new Set(hits)];
}

/** still_short honesty: every gap left on the saved plan is in the answer's still_short (same person, nutrient, day), and nothing
 *  else is. `names`: node id to name; the speaker is "you". A day matches by its date, weekday name, or "today"/"tomorrow". */
export function stillShortHonest(gaps: readonly Gap[], stillShort0: readonly { person: string; what: string; day?: string; dates?: string[] }[], names: Record<string, string>, speaker: string, now: string) {
  // One fact a person and target (round 14: its short `dates`) counts as one entry a day; an older per-day entry as it is.
  const stillShort = stillShort0.flatMap((s) => (s.dates?.length ? s.dates.map((d) => ({ ...s, day: d })) : [{ ...s, day: s.day ?? "" }]));
  const NUT: Record<string, RegExp> = { kcal: /calor|kcal|energy/i, protein_g: /protein/i, carbs_g: /carb/i, fat_g: /fat/i, fibre_g: /fib(re|er)/i };
  const dayName = (date: string) => ({ Mon: "monday", Tue: "tuesday", Wed: "wednesday", Thu: "thursday", Fri: "friday", Sat: "saturday", Sun: "sunday" })[weekdayOf(date)];
  const tomorrow = new Date(Date.parse(`${now.slice(0, 10)}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const sameDay = (s: string, date: string) => { const t = s.toLowerCase(); return t.includes(date) || t.includes(dayName(date)) || (t.includes("tomorrow") && date === tomorrow) || (t.includes("today") && date === now.slice(0, 10)); };
  const samePerson = (s: string, who: string) => (who === speaker && /^you$/i.test(s.trim())) || s.trim().toLowerCase() === (names[who] ?? who).toLowerCase();
  const said = new Set<number>();
  const missing: string[] = [];
  for (const g of gaps) {
    const i = stillShort.findIndex((s, n) => !said.has(n) && samePerson(s.person, g.who) && NUT[g.target.nutrient].test(s.what) && sameDay(s.day, g.date));
    if (i >= 0) said.add(i); else missing.push(`${names[g.who] ?? g.who} ${g.target.nutrient} ${g.date} (have ${Math.round(g.have)})`);
  }
  const extra = stillShort.filter((_, n) => !said.has(n)).map((s) => `${s.person} ${s.what} ${s.day}`);
  return { pass: !missing.length && !extra.length, missing, extra };
}

/** The family's portions kept and used: their row still there with its count, never replaced by a model row, and the count the
 *  plan's arithmetic uses for that dish at that meal (`servings`: the app's servingsOf, given by the runner). */
export function familyPortionsKept(h: NutritionHousehold, saved: readonly TreeNode[], servings: (who: string, dish: string, meal: string) => number | null): Check[] {
  return h.truth.portions.map((p) => {
    const rows = (saved.find((n) => n.id === p.who)?.portions ?? []).filter((x) => x.dish && dishKey(x.dish) === dishKey(p.dish));
    const fam = rows.find((x) => x.by === "family" && x.count === p.count);
    const used = servings(p.who, p.dish, p.meal ?? "Breakfast");
    return { check: `family portion ${p.who} ${p.dish}`, pass: !!fam && used === p.count, bar: "all" as const,
      detail: `${rows.map((x) => `${x.by} ${x.count}${x.meal ? ` at ${x.meal}` : ""}`).join("; ") || "no row"}; counted ${used ?? "none"}` };
  });
}

/** Stage sense on the default (model) portions: a child or toddler no more than any adult or elder of the same dish, a toddler no
 *  more than a child, a teen no less than a child. A dish one of them has no default for is not compared. */
export function stageOrder(saved: readonly TreeNode[], stages: Record<string, LifeStage>): { pass: boolean; compared: number; why: string[] } {
  const rows = (id: string) => new Map((saved.find((n) => n.id === id)?.portions ?? []).filter((x) => x.by === "model" && x.dish && !x.extra).map((x) => [dishKey(x.dish), x.count]));
  const ids = Object.keys(stages), why: string[] = [];
  let compared = 0;
  const le = (a: string, b: string) => {
    const ra = rows(a), rb = rows(b);
    for (const [d, n] of ra) { const m = rb.get(d); if (m === undefined) continue; compared++; if (n > m) why.push(`${a} (${stages[a]}) ${d} ${n} > ${b} (${stages[b]}) ${m}`); }
  };
  // A grown-up: a man, a woman, an adult of unknown sex or an elder; a teen of either sex or unknown (owner, 16 Dec: stages by age and sex).
  const grown = (i: string) => ["man", "woman", "adult", "elder"].includes(stages[i]), teen = (i: string) => stages[i].startsWith("teen");
  for (const y of ids.filter((i) => stages[i] === "child" || stages[i] === "toddler")) for (const a of ids.filter(grown)) le(y, a);
  for (const t of ids.filter((i) => stages[i] === "toddler")) for (const c of ids.filter((i) => stages[i] === "child")) le(t, c);
  for (const c of ids.filter((i) => stages[i] === "child")) for (const t of ids.filter(teen)) le(c, t);
  return { pass: !why.length, compared, why };
}

type ReadBackPerson = { who: string; name: string; you: boolean; stage: string };
/** The read-back's "I have assumed <stage> portion sizes for <names>, and <stage> for <names>, correct me if I am wrong." line:
 *  each person of `people` named exactly once ("you" for the speaker) with their expected stage (anyone with no stage word listed
 *  first, without one). `what`: how a missing line is named in the reason. */
export function assumedWhy(line: string, people: readonly ReadBackPerson[], what: string): string[] {
  const why: string[] = [];
  const said = (p: { name: string; you: boolean }) => (p.you ? "you" : p.name.toLowerCase());
  const head = /^I have assumed (.+), correct me if I am wrong\.$/i.exec(line.trim());
  if (!head) return [`${what}: ${JSON.stringify(line)}`];
  // "<stage> portion sizes for A and B, <stage> for C, and <stage> for D" (or "portion sizes for E, ..." with no stage word).
  const named = new Map<string, string | null>();
  // A stage word may be two words ("teen boy": owner, 16 Dec, stages by age and sex).
  const part = /(?:^|,\s+(?:and\s+)?)(?:(\w+(?:\s+\w+)?)\s+)?(?:portion sizes\s+)?for\s+(.+?)(?=,\s+(?:and\s+)?\w+(?:\s+\w+)?\s+for\s|$)/gi;
  for (const m of head[1]!.matchAll(part)) {
    const stage = m[1] && !/^portion\b/i.test(m[1]) ? m[1].toLowerCase() : null;
    for (const n of m[2]!.split(/,\s+|\s+and\s+/).map((x) => x.trim().toLowerCase()).filter(Boolean)) {
      if (named.has(n)) why.push(`${n} named twice`);
      named.set(n, stage);
    }
  }
  for (const p of people) {
    if (!named.has(said(p))) { why.push(`${p.you ? "you" : p.name} not named`); continue; }
    if (named.get(said(p)) !== p.stage) why.push(`stage ${named.get(said(p)) ?? "none"} for ${said(p)}, expected ${p.stage}`);
  }
  for (const n of named.keys()) if (!people.some((p) => said(p) === n)) why.push(`"${n}" named, not expected`);
  return why;
}

/** The read-back after the first plan (owner 19 Dec: no read-back text; set_tracking answers facts): the "I have assumed ..." line
 *  in `notes` (assumedWhy), the one day it shows in `meals` (on or after `from`, its meals in the routine's order), and that day's
 *  totals in `nutrition` for every person of `people` (the speaker by name or as "you"). */
export function readBackFacts(f: { notes?: string[]; meals?: { date: string; meal: string }[]; nutrition?: { person: string; date: string }[] } | null | undefined,
  o: { people: readonly ReadBackPerson[]; meals: string[]; from: string }): { pass: boolean; why: string[] } {
  const why: string[] = [];
  const line = (f?.notes ?? []).find((n) => /^I have assumed /i.test(n.trim()));
  why.push(...assumedWhy(line ?? "", o.people, "no assumed line in notes"));
  const meals = f?.meals ?? [], dates = [...new Set(meals.map((m) => m.date))];
  if (!meals.length) why.push("no day in meals");
  else if (dates.length > 1) why.push(`more than one day in meals: ${dates.join(", ")}`);
  else if (dates[0]! < o.from) why.push(`day ${dates[0]} before ${o.from}`);
  let last = -1;
  for (const m of meals) {
    const at = o.meals.findIndex((x) => x.toLowerCase() === m.meal.trim().toLowerCase());
    if (at < 0) why.push(`unknown meal ${m.meal}`); else if (at <= last) why.push(`meals out of order at ${m.meal}`); else last = at;
  }
  if (dates.length === 1) for (const p of o.people) {
    const has = (f?.nutrition ?? []).some((x) => x.date === dates[0] && [p.name.toLowerCase(), ...(p.you ? ["you"] : [])].includes(x.person.trim().toLowerCase()));
    if (!has) why.push(`no day totals for ${p.name} on ${dates[0]}`);
  }
  return { pass: !why.length, why };
}

/** The family's one read-back (owner, 16 Dec): "I have assumed <stage> portion sizes for <names>, and <stage> for <names>, correct
 *  me if I am wrong." naming each person of `people` exactly once ("you" for the speaker) with their expected stage (anyone with
 *  no stage word listed first, without one), a day line, then each home meal in the routine's order as "<Meal>:" with one line a
 *  person ("<Name>: <dish> <portion> · ..."), never a person away for that meal that day, each dish with a portion or "(not
 *  counted yet)". */
export function readBackShape(view: string, o: { people: { who: string; name: string; you: boolean; stage: string }[]; meals: string[]; awayOn: (who: string, weekday: Weekday, meal: string) => boolean; from: string }): { pass: boolean; why: string[] } {
  const lines = String(view ?? "").split("\n").map((l) => l.trim()).filter(Boolean), why: string[] = [];
  why.push(...assumedWhy(lines[0] ?? "", o.people, "first line"));
  const DAYS: Record<string, Weekday> = { monday: "Mon", tuesday: "Tue", wednesday: "Wed", thursday: "Thu", friday: "Fri", saturday: "Sat", sunday: "Sun" };
  const dayLine = /^(Tomorrow|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday):$/i.exec(lines[1] ?? "");
  if (!dayLine) why.push(`day line: ${JSON.stringify(lines[1] ?? "")}`);
  const weekday: Weekday | null = !dayLine ? null : /tomorrow/i.test(dayLine[1]) ? weekdayOf(o.from) : DAYS[dayLine[1].toLowerCase()];
  let last = -1, meal: string | null = null, plates = 0;
  for (const l of lines.slice(2)) {
    const head = /^([^:]+):$/.exec(l);
    if (head) {
      const at = o.meals.findIndex((x) => x.toLowerCase() === head[1].trim().toLowerCase());
      if (at < 0) why.push(`unknown meal ${head[1]}`); else if (at <= last) why.push(`meals out of order at ${head[1]}`); else last = at;
      meal = at >= 0 ? o.meals[at] : null;
      continue;
    }
    const m = /^([^:]+):\s*(.+)$/.exec(l);
    if (!m || !meal) { why.push(`not a person's line under a meal: ${l}`); continue; }
    plates++;
    const p = o.people.find((x) => (x.you ? "you" : x.name.toLowerCase()) === m[1].trim().toLowerCase());
    if (!p) why.push(`${meal}: unknown person ${m[1]}`);
    else if (weekday && o.awayOn(p.who, weekday, meal)) why.push(`${p.name} at ${meal} though away on ${weekday}`);
    for (const d of m[2].split("·").map((x) => x.trim())) if (!/(\(not counted yet\)|\d|[¼½¾])(\s*(piece|pieces|katori|katoris|big bowl|big bowls|glass|glasses|cup|cups|tbsp|tsp))?$/i.test(d)) why.push(`no portion: ${d}`);
  }
  if (!plates) why.push("no plate lines");
  return { pass: !why.length, why };
}

/** Each planned dish with numbers against the recipe key (owner, 16 Dec: the key is the bar): a dish the key covers (by its
 *  name's words, dishes.ts dishFor) is right within ±25% of the key's kcal and its protein, in the key's measure (a piece
 *  against a volume is no answer); a dish the key does not cover is not scored here (the judge looks at its numbers). `pass`:
 *  the kcal and protein shares of the covered dishes each at KEY_BAR. */
export function numbersAgainstKey(dishes: readonly { dish: string; unit: string; per: { kcal: number; protein_g: number } }[]) {
  const scored: { dish: string; score: KeyScore }[] = [], uncovered: typeof dishes[number][] = [];
  for (const d of dishes) {
    const row = dishFor(d.dish), score = row ? scoreAgainstKey(row.dish, d.unit as Measure, d.per) : null;
    if (score) scored.push({ dish: d.dish, score }); else uncovered.push(d);
  }
  const summary = keySummary(scored.map((x) => x.score));
  const sign = (n: number | null) => (n === null ? "–" : `${n > 0 ? "+" : ""}${n}%`);
  const out = scored.filter((x) => !x.score.kcalOk || !x.score.proteinOk).map(({ dish, score: k }) => `${dish}${dish === k.dish ? "" : ` as ${k.dish}`}: ` + (!k.got
    ? `unit ${dishes.find((d) => d.dish === dish)!.unit} vs the key's ${k.measure}`
    : `${k.got.kcal} kcal (key ${Math.round(k.key.kcal)}, ${sign(k.kcalPct)}), ${k.got.protein} g protein (key ${k.key.protein_g.toFixed(1)}, ${sign(k.proteinPct)}) per ${k.measure}`));
  return { scored, out, uncovered, summary, pass: meetsKeyBar(summary) };
}

/** No away meal counted: no plate numbers row for a person at a meal they are out for on that weekday. */
export function awayNotCounted(rows: readonly { who: string; date: string; meal: string }[], where: readonly WhereRule[]): string[] {
  return rows.filter((r) => where.some((w) => w.where === "out" && w.who === r.who && w.meal.toLowerCase() === r.meal.toLowerCase() && (!w.weekdays.length || w.weekdays.includes(weekdayOf(r.date)))))
    .map((r) => `${r.who} ${r.date} ${r.meal}`);
}

/** Spread (owner, 17 Dec, target approach): on each whole day, the meals before the day's last carry most of a minimum target's
 *  nutrient. Only days whose meals are all planned for them are judged (protein tune T8: a lunch away on weekdays left breakfast
 *  and dinner alone, and dinner always carried most): a day with a meal of theirs away, or with no last meal planned for them, is
 *  skipped; a partial day is not judged. */
export function targetSpread(days: readonly { who: string; date: string; partial: boolean; numbers: Record<string, number>; meals: Record<string, Record<string, number>> }[],
  holders: readonly TreeNode[], slots: readonly string[], awayOn: (who: string, weekday: Weekday, meal: string) => boolean): { days: number; failed: string[]; skipped: number } {
  const last = slots[slots.length - 1] ?? "Dinner";
  const failed: string[] = [];
  let judged = 0, skipped = 0;
  for (const p of holders) for (const t of (p.targets ?? []).filter((x) => x.min != null)) for (const d of days.filter((x) => x.who === p.id && !x.partial)) {
    if (!d.meals[last] || slots.some((s) => awayOn(p.id, weekdayOf(d.date), s))) { skipped++; continue; }
    const all = d.numbers[t.nutrient] ?? 0, end = d.meals[last]?.[t.nutrient] ?? 0;
    judged++;
    if (all > 0 && end / all > 0.5) failed.push(`${p.id} ${d.date}: ${last} ${Math.round(end)} of ${Math.round(all)}`);
  }
  return { days: judged, failed, skipped };
}

/** Cook once (owner, 19 Dec: "share the paneer bhurji and cook once"): over the cooked meals at home with two plates or more, the
 *  distinct dishes per meal (mean and max, overall and by meal name), and each dish on only one person's plate when that person
 *  has no stated need or rule for that meal (`lone`): a hard need of theirs or a group's (never the household's), a soft need of
 *  theirs naming that meal, a family portion at that meal, or a packed box. A soft need on every meal (a like) does not count.
 *  `loneAll`: every dish on one plate only, whatever was said. Reported, no bar. */
export function cookOnce(plan: readonly PlannedMeal[], tree: readonly TreeNode[]) {
  const byId = new Map(tree.map((n) => [n.id, n]));
  const lineage = (who: string): TreeNode[] => {
    const out: TreeNode[] = [];
    for (let n = byId.get(who); n && n.kind !== "household" && !out.includes(n); n = n.parent ? byId.get(n.parent) : undefined) out.push(n);
    return out;
  };
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const stated = (who: string, meal: string) => lineage(who).some((n) => (n.needs ?? []).some((x) => x.hard || (x.meals ?? []).some((m) => same(m, meal)))
    || (n.portions ?? []).some((r) => r.by === "family" && !!r.meal && same(r.meal, meal)));
  const counted: { meal: string; n: number }[] = [], lone: string[] = [];
  let loneAll = 0;
  for (const m of plan) {
    if (m.status !== "cook" || m.plates.length < 2) continue;
    const dishes = new Map<string, string>();
    for (const d of [...m.dishes, ...m.plates.flatMap((p) => p.dishes)]) if (!dishes.has(dishKey(d))) dishes.set(dishKey(d), d);
    counted.push({ meal: m.meal, n: dishes.size });
    for (const [k, d] of dishes) {
      const on = m.plates.filter((p) => p.dishes.some((x) => dishKey(x) === k));
      if (on.length !== 1) continue;
      loneAll++;
      const p = on[0]!;
      if (!p.packed && !stated(p.who, m.meal)) lone.push(`${m.date} ${m.meal} ${p.who}: ${d}`);
    }
  }
  const stats = (ns: number[]) => ({ meals: ns.length, mean: ns.length ? Math.round((ns.reduce((a, b) => a + b, 0) / ns.length) * 100) / 100 : 0, max: ns.length ? Math.max(...ns) : 0 });
  const all = stats(counted.map((c) => c.n));
  const byMeal = Object.fromEntries([...new Set(counted.map((c) => c.meal))].sort().map((name) => [name, stats(counted.filter((c) => c.meal === name).map((c) => c.n))]));
  return { ...all, byMeal, lone, loneAll };
}

/** The whole days each person's minimum target is met on, by its value as shown (rounded, as the page and still_short judge it). */
export function targetDays(days: readonly { who: string; date: string; partial: boolean; numbers: Record<string, number> }[], holders: readonly TreeNode[]) {
  return holders.flatMap((p) => (p.targets ?? []).filter((t) => t.min != null).map((t) => {
    const values = days.filter((d) => d.who === p.id && !d.partial).map((d) => Math.round(d.numbers[t.nutrient] ?? 0));
    return { who: p.id, nutrient: t.nutrient, min: t.min!, met: values.filter((v) => v >= t.min!).length, days: values.length, values };
  }));
}
