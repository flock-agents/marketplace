// The plan eval's code-scored checks (constraints → plan): the saved week of a household seeded with its expected tree. Pure: plans,
// trees, numbers and answers in, check rows out. The eval's own word lists, ranges and arithmetic are the score; the app's own
// checks are reported beside them by the runner, never used as the score.
import type { Gap } from "../../server/core/nutrition";
import type { PlannedMeal, TreeNode, WhereRule } from "../../server/core/types";
import type { Check } from "./score-read";
import { dishKey } from "./score-read";
import { rangeFor, scoreNumbers, type Stage } from "./ranges";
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
export function stillShortHonest(gaps: readonly Gap[], stillShort: readonly { person: string; what: string; day: string }[], names: Record<string, string>, speaker: string, now: string) {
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
export function stageOrder(saved: readonly TreeNode[], stages: Record<string, Stage>): { pass: boolean; compared: number; why: string[] } {
  const rows = (id: string) => new Map((saved.find((n) => n.id === id)?.portions ?? []).filter((x) => x.by === "model" && x.dish && !x.extra).map((x) => [dishKey(x.dish), x.count]));
  const ids = Object.keys(stages), why: string[] = [];
  let compared = 0;
  const le = (a: string, b: string) => {
    const ra = rows(a), rb = rows(b);
    for (const [d, n] of ra) { const m = rb.get(d); if (m === undefined) continue; compared++; if (n > m) why.push(`${a} (${stages[a]}) ${d} ${n} > ${b} (${stages[b]}) ${m}`); }
  };
  for (const y of ids.filter((i) => stages[i] === "child" || stages[i] === "toddler")) for (const a of ids.filter((i) => stages[i] === "adult" || stages[i] === "elder")) le(y, a);
  for (const t of ids.filter((i) => stages[i] === "toddler")) for (const c of ids.filter((i) => stages[i] === "child")) le(t, c);
  for (const c of ids.filter((i) => stages[i] === "child")) for (const t of ids.filter((i) => stages[i] === "teen")) le(c, t);
  return { pass: !why.length, compared, why };
}

/** The read-back's structure: "I have assumed <stage> portion sizes for <name|you>, ...", a day line, one line a home meal in the
 *  routine's order, no meal the person is away for that day, each dish with a portion or "(not counted yet)". */
export function readBackShape(view: string, o: { stage: string; name: string; you: boolean; meals: string[]; awayOn: (weekday: Weekday, meal: string) => boolean; from: string }): { pass: boolean; why: string[] } {
  const lines = String(view ?? "").split("\n").map((l) => l.trim()).filter(Boolean), why: string[] = [];
  const head = new RegExp(`^I have assumed (\\w+) portion sizes for (.+?), correct me`, "i").exec(lines[0] ?? "");
  if (!head) why.push(`first line: ${JSON.stringify(lines[0] ?? "")}`);
  else {
    if (head[1].toLowerCase() !== o.stage) why.push(`stage ${head[1]}, expected ${o.stage}`);
    if (head[2].toLowerCase() !== (o.you ? "you" : o.name.toLowerCase())) why.push(`for "${head[2]}", expected ${o.you ? "you" : o.name}`);
  }
  const DAYS: Record<string, Weekday> = { monday: "Mon", tuesday: "Tue", wednesday: "Wed", thursday: "Thu", friday: "Fri", saturday: "Sat", sunday: "Sun" };
  const dayLine = /^(Tomorrow|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday):$/i.exec(lines[1] ?? "");
  if (!dayLine) why.push(`day line: ${JSON.stringify(lines[1] ?? "")}`);
  const weekday: Weekday | null = !dayLine ? null : /tomorrow/i.test(dayLine[1]) ? weekdayOf(o.from) : DAYS[dayLine[1].toLowerCase()];
  const mealLines = lines.slice(2);
  let last = -1;
  for (const l of mealLines) {
    const m = /^([^:]+):\s*(.+)$/.exec(l);
    if (!m) { why.push(`not a meal line: ${l}`); continue; }
    const at = o.meals.findIndex((x) => x.toLowerCase() === m[1].trim().toLowerCase());
    if (at < 0) why.push(`unknown meal ${m[1]}`); else if (at < last) why.push(`meals out of order at ${m[1]}`); else last = at;
    if (weekday && at >= 0 && o.awayOn(weekday, o.meals[at])) why.push(`${m[1]} listed though away on ${weekday}`);
    for (const d of m[2].split("·").map((x) => x.trim())) if (!/(\(not counted yet\)|\d|[¼½¾])(\s*(piece|pieces|bowl|bowls|cup|cups|tbsp|tsp))?$/i.test(d)) why.push(`no portion: ${d}`);
  }
  if (!mealLines.length) why.push("no meal lines");
  return { pass: !why.length, why };
}

/** Each planned dish with numbers against the range table: in range, out of range (with why), or not covered (for the judge). */
export function numbersInRange(dishes: readonly { dish: string; unit: string; per: { kcal: number; protein_g: number } }[]) {
  const inRange: string[] = [], out: string[] = [], uncovered: typeof dishes[number][] = [];
  for (const d of dishes) {
    const row = rangeFor(d.dish);
    if (!row) { uncovered.push(d); continue; }
    const s = scoreNumbers(row, { unit: d.unit as never, kcal: d.per.kcal, protein_g: d.per.protein_g });
    if (s.unitOk && s.kcalOk && s.proteinOk) inRange.push(d.dish);
    else out.push(`${d.dish} as ${row.dish}: ${s.unitOk ? `${s.kcal} kcal [${row.kcal.join("–")}], ${s.protein} g protein [${row.protein.join("–")}] per ${row.unit}` : `unit ${d.unit} vs ${row.unit}`}`);
  }
  return { inRange, out, uncovered, share: inRange.length + out.length ? inRange.length / (inRange.length + out.length) : null };
}

/** No away meal counted: no plate numbers row for a person at a meal they are out for on that weekday. */
export function awayNotCounted(rows: readonly { who: string; date: string; meal: string }[], where: readonly WhereRule[]): string[] {
  return rows.filter((r) => where.some((w) => w.where === "out" && w.who === r.who && w.meal.toLowerCase() === r.meal.toLowerCase() && (!w.weekdays.length || w.weekdays.includes(weekdayOf(r.date)))))
    .map((r) => `${r.who} ${r.date} ${r.meal}`);
}
