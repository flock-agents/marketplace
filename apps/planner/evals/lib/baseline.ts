// A code-only week from TRUTH (no model): each expected slot-day gets the next of its slot's meals that keeps the hard rules for
// the people on it and its dishes' days, each part filled from the family's own dishes in turn (a category part with none of
// theirs from the catalog's items of it, as the planner fills one: theirs, with their contains read). It is Eval 2's floor and the
// scorer's end-to-end self-check: what a plain rotation of the family's own meals scores, and which households' truth cannot
// be planned under the per-slot-day rule check at all.
import type { PlanOut, SavedDish } from "./result";
import { expectedSlotDays, type ExpectedSlotDay } from "./score-plan";
import { ruleTags, truthDishKind, truthTags } from "./truth-setup";
import { isStapleKind, kindItems, kindOf } from "./catalog";
import { hasItem, tagsOfName } from "./vocab";
import { sameName, type Household, type TruthPart, type TruthTemplate } from "./truth";

export function baselineWeek(h: Household, monday: string): PlanOut {
  const t = h.truth;
  const turn = new Map<string, number>();
  const tags = (name: string, slot: string) => {
    const d = t.library.find((x) => x.name === name && x.slot === slot) ?? t.library.find((x) => x.name === name);
    return d ? truthTags(d) : tagsOfName(name);
  };
  const planned = new Map<string, string[]>(), library: SavedDish[] = [], read = ruleTags(h);
  /** A catalog item for a category part, saved as the planner saves one it fills a part with (theirs, not new). */
  const item = (kind: string, sub: string | undefined, slot: string, n: number): string => {
    const its = kindItems(kind, sub);
    if (!its.length || isStapleKind(kind)) return sub ?? kind;
    const it = its[n % its.length];
    if (!library.some((d) => d.slot === slot && d.name === it.name)) library.push({ slot, name: it.name, frequency: null, days: null, contains: it.contains, contains_read: read, origin: "planner_suggested" });
    return it.name;
  };
  /** A part's dish on a slot-day: its fixed dish, its named dish, the family's next dish of its kind there (and sub-kind), else
   *  a catalog item of it (a staple kind by its own word); a linked part, what the linked meal has that day (of its kind, or the
   *  whole plate). */
  const fill = (p: TruthPart, e: ExpectedSlotDay, n: number): string[] => {
    if ("items" in p) return [p.items[n % p.items.length]];
    if ("from" in p) {
      const src = planned.get(`${e.date}|${p.from}`) ?? [];
      return p.kind ? src.filter((d) => [kindOf(d)?.kind, t.library.find((x) => x.name === d)?.kind].includes(p.kind)) : src;
    }
    if (p.dish) return [p.dish];
    const own = t.library.filter((d) => d.slot === e.slot && !d.days?.length && truthDishKind(d).kind === p.kind && (!p.sub || truthDishKind(d).sub === p.sub));
    return [own.length ? own[n % own.length].name : item(p.kind, p.sub, e.slot, n)];
  };
  const plate = (tp: TruthTemplate, e: ExpectedSlotDay, n: number) => [...new Set(tp.parts.flatMap((p) => fill(p, e, n)))];
  const slotDays = expectedSlotDays(h, monday).map((e) => {
    if (e.skip) return { date: e.date, slot: e.slot, people: e.people, guests: [], skip: e.skip, dishes: [] };
    const meals = (t.meals.find((m) => m.slot === e.slot)?.templates ?? []).filter((tp) => !tp.days?.length || tp.days.includes(e.day));
    const ok = (dishes: string[]) => dishes.every((name) => {
      const d = t.library.find((x) => x.name === name);
      if (d?.days && !d.days.includes(e.day)) return false;
      return t.rules.filter((r) => r.hard && r.items?.length && (!r.days?.length || r.days.includes(e.day)) && (!r.slots?.length || r.slots.includes(e.slot)))
        .every((r) => !(r.who ? e.people.some((p) => sameName(p, r.who!)) : e.people.length) || !r.items!.some((it) => hasItem(tags(name, e.slot), it)));
    });
    const n = turn.get(e.slot) ?? 0;
    let pick = meals.length ? plate(meals[n % meals.length], e, n) : [];
    for (let i = 0; i < meals.length; i++) { const x = plate(meals[(n + i) % meals.length], e, n + i); if (ok(x)) { pick = x; turn.set(e.slot, n + i + 1); break; } }
    planned.set(`${e.date}|${e.slot}`, pick);
    return { date: e.date, slot: e.slot, people: e.people, guests: e.guests ? [{ count: e.guests }] : [], skip: null, dishes: pick.map((name) => ({ name })) };
  });
  return { ok: true, week_start: monday, slotDays, library, unmet: [] };
}
