// Fakes of the round-17 model judgements for replays and tests (test data, never the planner's): a meal chooser that follows
// the family's plates and words the way a careful reader would, plain scores (each plate fair, variety read off same-day and next-day repeats), and notes shown unless the family's line
// says there is nothing to plan. They answer only their own purposes; every other call goes to the model they wrap.
import type { ModelCall, ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
type Cand = { dish: string; kind: string | null; yours: boolean; how_often?: string; at?: string };
type Meal = { id: string; date: string; weekday: string; people: { name: string }[]; not_for: Record<string, string[]> };
type Input = { meal: string; plates: string[]; candidates: Cand[]; meals: Meal[]; week_so_far: Record<string, Record<string, string[]>>; last_week: string[]; new_allowed: number };
/** The request as the planner sends it: every meal of the range's days at once (judge/mealChoice.ts ChoiceInput). */
type RangeInput = { meals: { meal: string; plates: string[]; candidates: Cand[]; last_week: string[] }[];
  days: (Meal & { meal: string; keep?: string[]; only_for?: string; was?: string[]; not_again?: string[]; findings?: string[]; chosen_before?: string[]; served?: string; proposed?: string[] })[]; planned_around: Record<string, Record<string, string[]>>; new_allowed: number };

/** A plate's parts and how often, read off its words ("Roti + Sabzi, usually ("..."), on Sat"). */
function platesOf(xs: string[]): { parts: string[]; share: string; days: string[] }[] {
  return xs.map((t) => { const [head, ...rest] = t.split(", "); const tail = rest.join(", ");
    return { parts: head.split(" + ").map(norm), share: /usually|daily/.test(tail) ? "usually" : /(\d)\/week/.exec(tail)?.[1] ?? (/sometimes|rarely/.test(tail) ? "sometimes" : "usually"),
      days: /on ([A-Z][a-z]{2}(?:, [A-Z][a-z]{2})*)/.exec(tail)?.[1].split(", ") ?? [] }; });
}
/** The candidates a part words can be: its dish by name, else those of its kind (the kind's own word first, then a dish named
 *  with the word, then a kind spelt a little differently: "sabji" for Sabzi). */
function forPart(part: string, cands: Cand[]): Cand[] {
  const byName = cands.filter((c) => norm(c.dish) === part);
  if (byName.length) return byName;
  const words = part.split(" or ").flatMap((w) => w.split(" ")).filter((w) => w.length > 2);
  const kindWords = (c: Cand) => (c.kind ? norm(c.kind).split(" ") : []);
  const exact = cands.filter((c) => words.some((w) => kindWords(c).some((k) => k === w || k + "s" === w)));
  if (exact.length) { const one = exact.filter((c) => kindWords(c).length === 1); return one.length ? one : exact; }
  const named = cands.filter((c) => words.some((w) => norm(c.dish).split(" ").includes(w)));
  if (named.length) return named;
  return cands.filter((c) => words.some((w) => kindWords(c).some((k) => w.startsWith(k) || (k.length > 3 && w.slice(0, 3) === k.slice(0, 3)))));
}
/** How many a week the family's words give a dish ("about 2 a week"), if any. */
const perWeek = (c: Cand) => Number(/about (\d+) a week/.exec(c.how_often ?? "")?.[1] ?? 0);

/** The range's meals chosen meal by meal (breakfasts, then lunches...), each seeing the days chosen before it; a meal with
 *  `keep` keeps those dishes and takes the rest of its plate. */
export function fakeChooseRange(u: RangeInput): { meals: { id: string; dishes: string[]; why: string }[] } {
  const around: Record<string, Record<string, string[]>> = JSON.parse(JSON.stringify(u.planned_around ?? {}));
  // A proposal (a box, an add-on, someone's own meal) is kept as it is (test data: a careful reader keeps the fill's plate).
  for (const d of u.days) if (d.proposed) (around[d.date] ??= {})[d.meal] = d.proposed;
  let left = u.new_allowed;
  const out: { id: string; dishes: string[]; why: string }[] = [];
  for (const info of u.meals) {
    // A meal code noticed is not cooked at home is taken as noticed (test data: nothing here says otherwise).
    const days = u.days.filter((d) => d.meal === info.meal && !d.served && !d.proposed);
    if (!days.length) continue;
    const r = fakeChoose({ meal: info.meal, plates: info.plates, candidates: info.candidates, meals: days, week_so_far: around, last_week: info.last_week, new_allowed: left });
    for (const m of r.meals) {
      const day = days.find((d) => d.id === m.id)!;
      const kindOf = (n: string) => info.candidates.find((c) => c.dish === n)?.kind ?? null;
      // A meal planned again by a change keeps what it had when all of it is still there to choose and nothing of it is kept off
      // (test data: a careful reader keeps a meal the change does not touch).
      const was = day.was ?? [];
      const wasFits = !day.chosen_before && was.length > 0 && was.every((n) => info.candidates.some((c) => c.dish === n) && !(day.not_again ?? []).includes(n) && !(day.not_for[n]?.length));
      const keep = wasFits ? was : day.keep ?? [];
      const dishes = keep.length ? [...keep, ...m.dishes.filter((n) => !keep.includes(n) && !keep.some((k) => !!kindOf(k) && kindOf(k) === kindOf(n)))] : m.dishes;
      left -= dishes.filter((n) => info.candidates.some((c) => c.dish === n && !c.yours)).length;
      (around[day.date] ??= {})[info.meal] = dishes;
      out.push({ id: m.id, dishes, why: m.why });
    }
  }
  return { meals: out };
}

/** A day's place in its week (Monday 0), so a day gets the same plate whichever request asks it. */
const dayOf = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
const hash = (x: string) => [...x].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

export function fakeChoose(u: Input): { meals: { id: string; dishes: string[]; why: string }[] } {
  const plates = platesOf(u.plates);
  /** How many times a dish is on the week's other meals of this one (planned around, and chosen in this answer). */
  const uses = new Map<string, number>();
  for (const byMeal of Object.values(u.week_so_far ?? {})) for (const n of byMeal[u.meal] ?? []) uses.set(n, (uses.get(n) ?? 0) + 1);
  let newLeft = u.new_allowed;
  const out = u.meals.map((m) => {
    const i = dayOf(m.date);
    // The day's meals before this one (test data: the usual order of a day), so a meal asked again alone sees what it saw first.
    const at = (meal: string) => { const i0 = ["breakfast", "lunch", "dinner"].indexOf(meal.toLowerCase()); return i0 < 0 ? 1 : i0; };
    const today = Object.entries(u.week_so_far[m.date] ?? {}).filter(([meal]) => at(meal) < at(u.meal)).flatMap(([, xs]) => xs).map(norm);
    const ok0 = (c: Cand) => (m.not_for[c.dish]?.length ?? 0) === 0;
    const onDay = plates.filter((p) => !p.days.length || p.days.includes(m.weekday.slice(0, 3)));
    const counted = onDay.filter((p) => /^\d$/.test(p.share));
    const usual = onDay.filter((p) => p.share === "usually");
    const plate = counted.find((p) => i % Math.max(1, Math.round(7 / Number(p.share))) === 0) ?? (i % 3 === 2 ? onDay.find((p) => p.share === "sometimes") : undefined)
      ?? usual[i % Math.max(1, usual.length)] ?? onDay[0] ?? plates[0];
    const dishes: string[] = [];
    for (const part of plate?.parts ?? []) {
      // (A careful reader keeps to the meal's own dishes; one of theirs from another meal only when asked for.)
      // (Nor a food the day has at another meal: "Bhindi" beside the day's "Bhindi sabzi".)
      const head = (n: string) => norm(n).split(" ")[0];
      const opts = forPart(part, u.candidates).filter((c) => !c.at).filter(ok0).filter((c) => !dishes.includes(c.dish) && !today.some((t) => t === norm(c.dish) || (head(c.dish).length > 3 && head(t) === head(c.dish))) && (c.yours || newLeft > 0));
      if (!opts.length) continue;
      const owed = (c: Cand) => perWeek(c) - (uses.get(c.dish) ?? 0);
      // (By the day and the dish alone after how often: a day asked again gets the same dish whatever else the request holds.)
      const pick = [...opts].sort((a, b) => Number(owed(b) > 0) - Number(owed(a) > 0) || Number(b.yours) - Number(a.yours)
        || hash(`${m.date}|${u.meal}|${a.dish}`) - hash(`${m.date}|${u.meal}|${b.dish}`))[0];
      dishes.push(pick.dish);
      uses.set(pick.dish, (uses.get(pick.dish) ?? 0) + 1);
      if (!pick.yours) newLeft--;
    }
    // Nothing of the plate allowed today (a stay's rule): the family's own dish had least this week that everyone may have.
    if (!dishes.length) { const alt = u.candidates.filter((c) => c.yours && ok0(c) && !today.includes(norm(c.dish)));
      const pick = [...alt].filter((c) => !c.at).sort((a, b) => (uses.get(a.dish) ?? 0) - (uses.get(b.dish) ?? 0) || hash(`${m.date}|${a.dish}`) - hash(`${m.date}|${b.dish}`))[0];
      if (pick) { dishes.push(pick.dish); uses.set(pick.dish, (uses.get(pick.dish) ?? 0) + 1); } }
    return { id: m.id, dishes, why: "their plate, rotated" };
  });
  return { meals: out };
}

/** Plain atomic scores: a dish again from the meal before or another meal that day scores low on repeats; everything else fair. */
export function fakeScores(purpose: string, u: Record<string, any>) {
  const kind = purpose.replace("meal plan: score ", "");
  if (kind === "variety") {
    // The same dish, or the same food named first, on one day or two days running (test data: "Bhindi" beside "Bhindi sabzi").
    const head = (n: string) => n.toLowerCase().split(/[ (]/)[0];
    const meals: { id: string; dishes: string[] }[] = u.meals ?? [];
    const dateOf = (id: string) => id.split("|")[0];
    const near = (a: string, b: string) => Math.abs(Date.parse(dateOf(a)) - Date.parse(dateOf(b))) <= 86_400_000;
    const issues = meals.flatMap((m, i) => meals.slice(i + 1).filter((o) => near(m.id, o.id) && m.dishes.some((p) => o.dishes.some((d) => p.startsWith(d) || d.startsWith(p) || (head(p).length > 3 && head(p) === head(d)))))
      .map((o) => ({ meals: [m.id, o.id], score: 3, why: "same as just before" })));
    return { score: issues.length ? 7 : 9, why: issues.length ? "a few repeats" : "varied", issues };
  }
  if (kind === "requirements") return { items: (u.requirements ?? []).map((r: { id: string }) => ({ id: r.id, met: true, why: "kept", meals: [] })) };
  return { items: (u.items ?? []).map((x: { id: string }) => (kind === "plates" ? { id: x.id, score: 8, complete: 9, compatible: true, rules: 9, breaks: [], why: "fair" } : { id: x.id, score: 8, why: "fair" })) };
}

/** Notes shown unless the family's line says there is nothing to plan (test data's words). */
export const fakeNotes = (u: { items: { id: string; line: string }[] }) => ({ items: u.items.map((x) => ({ id: x.id, show: !/nothing special to plan/i.test(x.line), why: "their words" })) });

/** A model with the round-17 judgements answered by the fakes; everything else as `m` answers. */
export const withJudges = (m: ModelCall): ModelCall => async (req: ModelRequest) => {
  const p = req.purpose ?? "", u = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
  if (p === "meal plan: choose dishes") return ok(fakeChooseRange(u));
  if (p.startsWith("meal plan: score ")) return ok(fakeScores(p, u));
  if (p === "meal plan: requirements") return ok({ requirements: [] });
  if (p === "meal plan: notes to show") return ok(fakeNotes(u));
  return m(req);
};
