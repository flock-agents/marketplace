// Fakes of the round-17 model judgements for replays and tests (test data, never the planner's): a meal chooser that follows
// the family's plates and words the way a careful reader would, plain atomic scores, and notes shown unless the family's line
// says there is nothing to plan. They answer only their own purposes; every other call goes to the model they wrap.
import type { ModelCall, ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
type Cand = { dish: string; kind: string | null; yours: boolean; how_often?: string };
type Meal = { id: string; date: string; weekday: string; people: { name: string }[]; not_for: Record<string, string[]> };
type Input = { meal: string; plates: string[]; candidates: Cand[]; meals: Meal[]; week_so_far: Record<string, Record<string, string[]>>; last_week: string[]; new_allowed: number };

/** A plate's parts and how often, read off its words ("Roti + Sabzi, usually ("..."), on Sat"). */
function platesOf(xs: string[]): { parts: string[]; share: string; days: string[] }[] {
  return xs.map((t) => { const [head, ...rest] = t.split(", "); const tail = rest.join(", ");
    return { parts: head.split(" + ").map(norm), share: /usually|daily/.test(tail) ? "usually" : /(\d)\/week/.exec(tail)?.[1] ?? (/sometimes|rarely/.test(tail) ? "sometimes" : "usually"),
      days: /on ([A-Z][a-z]{2}(?:, [A-Z][a-z]{2})*)/.exec(tail)?.[1].split(", ") ?? [] }; });
}
/** The candidates a part words can be: its dish by name, else those of its kind. */
function forPart(part: string, cands: Cand[]): Cand[] {
  const byName = cands.filter((c) => norm(c.dish) === part);
  if (byName.length) return byName;
  const words = part.split(" or ").flatMap((w) => w.split(" "));
  return cands.filter((c) => !!c.kind && words.some((w) => w.length > 2 && norm(c.kind!).split(" ").some((k) => k === w || k + "s" === w || w.startsWith(k))));
}
/** How many a week the family's words give a dish ("about 2 a week"), if any. */
const perWeek = (c: Cand) => Number(/about (\d+) a week/.exec(c.how_often ?? "")?.[1] ?? 0);

export function fakeChoose(u: Input): { meals: { id: string; dishes: string[]; why: string }[] } {
  const plates = platesOf(u.plates);
  const used = new Map<string, number>();
  const had: string[][] = [];
  let newLeft = u.new_allowed;
  const out = u.meals.map((m, i) => {
    const today = Object.values(u.week_so_far[m.date] ?? {}).flat().map(norm);
    const ok0 = (c: Cand) => (m.not_for[c.dish]?.length ?? 0) === 0;
    const onDay = plates.filter((p) => !p.days.length || p.days.includes(m.weekday.slice(0, 3)));
    const counted = onDay.filter((p) => /^\d$/.test(p.share));
    const usual = onDay.filter((p) => p.share === "usually");
    const plate = counted.find((p) => i % Math.max(1, Math.round(7 / Number(p.share))) === 0) ?? (i % 3 === 2 ? onDay.find((p) => p.share === "sometimes") : undefined)
      ?? usual[i % Math.max(1, usual.length)] ?? onDay[0] ?? plates[0];
    const dishes: string[] = [];
    for (const part of plate?.parts ?? []) {
      const opts = forPart(part, u.candidates).filter(ok0).filter((c) => !dishes.includes(c.dish) && !today.includes(norm(c.dish)) && (c.yours || newLeft > 0));
      if (!opts.length) continue;
      const lastAt = (c: Cand) => had.map((xs, j) => (xs.includes(c.dish) ? j : -1)).reduce((a, b) => Math.max(a, b), -99);
      const owed = (c: Cand) => perWeek(c) - (used.get(c.dish) ?? 0);
      const pick = [...opts].sort((a, b) => owed(b) - owed(a) || lastAt(a) - lastAt(b) || Number(b.yours) - Number(a.yours))[0];
      dishes.push(pick.dish);
      used.set(pick.dish, (used.get(pick.dish) ?? 0) + 1);
      if (!pick.yours) newLeft--;
    }
    // Nothing of the plate allowed today (a stay's rule): the family's own dish least had lately that everyone may have.
    if (!dishes.length) { const alt = u.candidates.filter((c) => c.yours && ok0(c) && !today.includes(norm(c.dish)));
      const lastAt = (c: Cand) => had.map((xs, j) => (xs.includes(c.dish) ? j : -1)).reduce((a, b) => Math.max(a, b), -99);
      const pick = [...alt].sort((a, b) => lastAt(a) - lastAt(b))[0];
      if (pick) dishes.push(pick.dish); }
    had.push(dishes);
    return { id: m.id, dishes, why: "their plate, rotated" };
  });
  return { meals: out };
}

/** Plain atomic scores: a dish again from the day before scores low on repeats; everything else fair. */
export function fakeAtoms(purpose: string, u: { items: { id: string; plate?: string[]; earlier?: { date: string; dishes: string[] }[] }[] }) {
  const kind = purpose.replace("meal plan: score ", "");
  return { items: u.items.map((x) => {
    if (kind === "repeat") { const last = x.earlier?.at(-1)?.dishes ?? []; const again = (x.plate ?? []).some((p) => last.some((d) => p.startsWith(d)));
      return { id: x.id, score: again ? 3 : 9, why: again ? "same as just before" : "fresh" }; }
    return { id: x.id, score: kind === "full_plate" ? 9 : 8, why: "fair" };
  }) };
}

/** Notes shown unless the family's line says there is nothing to plan (test data's words). */
export const fakeNotes = (u: { items: { id: string; line: string }[] }) => ({ items: u.items.map((x) => ({ id: x.id, show: !/nothing special to plan/i.test(x.line), why: "their words" })) });

/** A model with the round-17 judgements answered by the fakes; everything else as `m` answers. */
export const withJudges = (m: ModelCall): ModelCall => async (req: ModelRequest) => {
  const p = req.purpose ?? "", u = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
  if (p === "meal plan: choose dishes") return ok(fakeChoose(u));
  if (p.startsWith("meal plan: score ")) return ok(fakeAtoms(p, u));
  if (p === "meal plan: notes to show") return ok(fakeNotes(u));
  return m(req);
};
