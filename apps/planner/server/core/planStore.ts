// The plan as stored: one slot_days row per meal on a date (`slot` is the meal's name), its dishes in slot_dishes, its plates
// as JSON, and each dish's ingredient names from the catalog in dish_ingredients (for the pantry and the reminders). The cycle
// writes planned meals here; the Week page writes the family's own edits, which are never planned over.
import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { ingredients, slot_days, slot_dishes } from "../db/schema";
import type { Db, Emit } from "../family";
import { ingredientsOf, norm } from "./catalog";
import { bookPrep, keepModelPrep, resolvePrep } from "./prepBook";
import { prepsOf, type Plate, type PlannedMeal, type PrepAhead } from "./types";

/** A meal as stored: the plan's meal plus its row id, whether the family edited it, and each dish's id and ingredients. */
export type StoredMeal = PlannedMeal & { id: string; edited: boolean; created_at: string; /** When it was last saved again (a re-plan, an update), else null. */ updated_at: string | null; asked: string[];
  dishRows: { id: string; name: string; new: boolean; /** What it needs ahead, each prep ([]: nothing). */ prep: PrepAhead[]; ingredients: { id: string; item: string; amount: number | null; unit: string | null }[] }[] };

/** A dish row's preps as stored: a comma list of PREPS_AHEAD (one value from before 5.5.0 reads the same); [] for nothing. */
const prepCol = (v: string | null | undefined): PrepAhead[] => prepsOf(v);

/** A meal not cooked at home, as the skip column keeps it. */
const SKIP_OF: Record<PlannedMeal["status"], string | null> = { cook: null, eat_out: "eaten_out", order_in: "ordered_in", leftovers: "leftovers", skip: "skipped" };
const STATUS_OF: Record<string, PlannedMeal["status"]> = { eaten_out: "eat_out", ordered_in: "order_in", leftovers: "leftovers", skipped: "skip" };

type Ingredient = { item: string; amount?: number | null; unit?: string | null };
const json = <T>(s: string | null, d: T): T => { try { return s ? (JSON.parse(s) as T) : d; } catch { return d; } };
/** The most asks one meal keeps: the newest. */
export const MAX_ASKS = 4;
/** A meal's asks as stored: a JSON list (a plain string is one ask). */
const askedOf = (s: string | null): string[] => {
  if (!s) return [];
  const v = json<unknown>(s, s);
  return Array.isArray(v) ? v.map(String).filter(Boolean) : [String(v)];
};

export type PlanStore = {
  list(from: string, to: string): StoredMeal[];
  /** Save planned meals, each in place of what that date and meal held. `fresh`: the dish names new to the family. */
  save(meals: PlannedMeal[], by: string, fresh?: ReadonlySet<string>): void;
  /** What the family asked for these meals in chat, added to what they asked there before (the newest MAX_ASKS kept; a meal
   *  not stored is passed by). */
  saveAsked(asks: { date: string; meal: string; want: string }[], by: string): void;
  /** The family's own edit of one meal from the Week page: its dishes (with typed ingredients), or not cooked at home. */
  /** `keptOff(who)(dish)`: the family's rules keep the dish off that person's plate (check.ts keptOffPlate); none: nothing is.
   *  `ownWords(who)`: that person said something of their own for this meal (check.ts ownNeedAt); none: nobody did. */
  /** `swapTo`: the people whose plates lost a dish earlier in the same edit session (meals.ts): a dish only added now goes onto
   *  their plates, as a swap (owner: a swap reaches only the plates that had the dish taken off). Returns the people whose plates
   *  lost a dish in this edit. */
  saveEdit(e: { date: string; meal: string; dishes?: { dish: string; note?: string | null; isNew?: boolean; ingredients?: Ingredient[] }[]; skip?: string | null }, by: string,
    keptOff?: (who: string) => (dish: string) => boolean, ownWords?: (who: string) => boolean, swapTo?: ReadonlySet<string>,
    /** The dishes a plate emptied earlier in the session was given so it was never empty (fix round 5): the session's add replaces them. */
    refilled?: ReadonlyMap<string, readonly string[]>): { lost: string[]; refilled: Map<string, string[]> };
  /** Mark one meal as not planned (`how`, with why in the family's words), or planned again (null). Its dishes and plates are kept
   *  behind the mark (never read while it is off), so they are there when it is planned again. */
  setOff(date: string, meal: string, how: Exclude<PlannedMeal["status"], "cook"> | null, reason: string | null, by: string): void;
  /** One meal's plates, its dishes as they are. */
  setPlates(date: string, meal: string, plates: readonly Plate[], by: string): void;
  /** Take the planned meals of these meals (names, any case) off the plan from `from` on: past days stay as history, and the
   *  family's own edits stay. Returns how many were removed. */
  removeMeals(meals: readonly string[], from: string, by: string): number;
};

/** Each person's plate after the family's menu edit (live run 11 bug 1; re-review 6 R6-1), `before` and `now` the menus:
 *  - a dish taken off the menu leaves every plate;
 *  - a swap (a dish taken off and one added): the dish added goes onto the plates that held a dish taken off; so does a dish only
 *    added in the edit session that took one off earlier (`swapTo`, those plates' people);
 *  - a dish only added (owner, 19 Dec: "cook once"): onto every plate with dishes, but a plate of its person's own words for this
 *    meal (`ownWords`: a need of theirs naming it) that shares no dish with another plate (live run 13: a soup-only dinner);
 *  - when no plate takes it either way, onto every plate with dishes;
 *  - a plate the edit empties (it had dishes) takes the new menu's shared dishes (those on two of the other plates or more, the
 *    other plate's when there is one), else the whole menu: never left empty, which reads as a fast;
 *  - the session's add onto a plate the session emptied and refilled (`refilled`, live 15: remove-then-add on a one-dish plate gave
 *    her every other dish of the meal) takes the added dish in place of the refill: the swap reaches only the plates that had
 *    the removed dish, and leaves them as they were but for it;
 *  - a plate with no dishes (someone fasting through it) stays so; a person's own dish still on the menu stays theirs;
 *  - never a dish the family's rules keep off that person's plate (`keptOff`, the plan's own check). */
export function editPlates(old: readonly Plate[], before: readonly string[], now: readonly string[], keptOff: (who: string) => (dish: string) => boolean,
  ownWords: (who: string) => boolean = () => false, swapTo: ReadonlySet<string> = new Set(), refilled: ReadonlyMap<string, readonly string[]> = new Map()): Plate[] {
  const key = (x: string) => x.trim().toLowerCase();
  const holds = (p: Plate, d: string) => p.dishes.some((x) => key(x) === key(d));
  const sharedOf = (plates: readonly Plate[], menu: readonly string[]) => menu.filter((d) => plates.filter((p) => holds(p, d)).length >= Math.min(2, plates.length));
  const gone = new Set(before.map(key).filter((x) => !now.some((y) => key(y) === x)));
  const added = now.filter((x) => !before.some((y) => key(y) === key(x)));
  const full = old.filter((p) => p.dishes.length);
  const swap = (p: Plate) => p.dishes.some((x) => gone.has(key(x)));
  // A plate of its own: it shares no dish with another plate (one plate alone shares with nobody, and is not one).
  const ownPlate = (p: Plate) => full.length > 1 && !p.dishes.some((d) => full.some((q) => q !== p && holds(q, d)));
  // A dish only added in the edit session that took a dish off some plates (`swapTo`; live run 14: remove-then-add in the meal
  // editor put Kachumber salad on Anay's plate, who never had the Cucumber salad) is the second half of that swap.
  const takes = (p: Plate) => (gone.size ? swap(p) : swapTo.size && full.some((q) => swapTo.has(q.who)) ? swapTo.has(p.who) : !(ownPlate(p) && ownWords(p.who)));
  const anyTakes = full.some(takes);
  const kept = old.map((p): Plate => {
    if (!p.dishes.length) return p;
    const off = keptOff(p.who);
    const plus0 = takes(p) || !anyTakes ? added.filter((d) => !p.dishes.some((y) => key(y) === key(d)) && !off(d)) : [];
    // The second half of a swap onto a plate refilled when the first half emptied it: the refill goes, the added dish stays.
    const fill = !gone.size && plus0.length && swapTo.has(p.who) ? new Set((refilled.get(p.who) ?? []).map(key)) : new Set<string>();
    const left = p.dishes.filter((x) => !gone.has(key(x)) && !fill.has(key(x)));
    const plus = plus0.filter((d) => !left.some((y) => key(y) === key(d)));
    return { ...p, dishes: [...left, ...plus] };
  });
  return kept.map((p, i) => {
    if (p.dishes.length || !old[i]!.dishes.length) return p;
    const others = kept.filter((q, j) => j !== i && q.dishes.length);
    const off = keptOff(p.who);
    const common = others.length ? sharedOf(others, now).filter((d) => !off(d)) : [];
    return { ...p, dishes: common.length ? common : now.filter((d) => !off(d)) };
  });
}

export function planStore(db: Db, emit: Emit): PlanStore {
  const read = (rows: (typeof slot_days.$inferSelect)[]): StoredMeal[] => {
    if (!rows.length) return [];
    const dishes = db.select().from(slot_dishes).where(inArray(slot_dishes.slot_day_id, rows.map((r) => r.id))).orderBy(asc(slot_dishes.position)).all();
    const ings = dishes.length ? db.select().from(ingredients).where(inArray(ingredients.slot_dish_id, dishes.map((d) => d.id))).all() : [];
    return rows.map((r) => {
      // A meal not planned has no dishes: the ones kept behind the mark (setOff) are nobody's to read.
      const mine = r.skip ? [] : dishes.filter((d) => d.slot_day_id === r.id);
      return {
        id: r.id, date: r.date!, meal: r.slot, status: r.skip ? STATUS_OF[r.skip] ?? "skip" : "cook", edited: r.edited === 1, created_at: r.created_at, updated_at: r.updated_at ?? null, asked: askedOf(r.asked),
        dishes: mine.map((d) => d.dish), plates: r.skip ? [] : json<Plate[]>(r.plates, []), cook: r.cook, note: r.note,
        // The family's word in the dish book holds over what the row was saved with ("canned chole, no soaking").
        dishRows: mine.map((d) => ({ id: d.id, name: d.dish, new: d.new === 1, prep: effective(d.dish, prepCol(d.prep)),
          ingredients: ings.filter((i) => i.slot_dish_id === d.id).map((i) => ({ id: i.id, item: i.item, amount: i.amount, unit: i.unit })) })),
      };
    });
  };

  const clear = (dayId: string, by: string) => {
    const old = db.select({ id: slot_dishes.id }).from(slot_dishes).where(eq(slot_dishes.slot_day_id, dayId)).all().map((d) => d.id);
    if (old.length) db.delete(ingredients).where(inArray(ingredients.slot_dish_id, old)).run();
    db.delete(slot_dishes).where(eq(slot_dishes.slot_day_id, dayId)).run();
    for (const id of old) emit("slot_dishes", id, "delete", by);
  };

  const upsertDay = (date: string, meal: string, set: Partial<typeof slot_days.$inferInsert>, by: string): string => {
    const had = db.select().from(slot_days).where(and(eq(slot_days.date, date), eq(slot_days.slot, meal))).get();
    const row = had
      ? db.update(slot_days).set({ ...set, updated_at: new Date().toISOString(), updated_by: by }).where(eq(slot_days.id, had.id)).returning().get()
      : db.insert(slot_days).values({ date, slot: meal, ...set, updated_by: by }).returning().get();
    emit("slot_days", row.id, had ? "update" : "insert", by);
    return row.id;
  };

  /** A row's prep as it holds now: the dish book's word when it has one ("none" is nothing), else the row's. */
  const effective = (dish: string, row: PrepAhead[]): PrepAhead[] => { const b = bookPrep(db, dish); return b ? (b === "none" ? [] : b) : row; };
  const writeDishes = (dayId: string, list: { dish: string; note?: string | null; isNew?: boolean; ingredients?: Ingredient[] }[], by: string, tagged?: PlannedMeal["prep"], meal?: string) => {
    // A dish kept on the meal keeps what its row said it needs, when neither the catalog nor this plan says (a revise of other
    // plates of the meal returns the dish without its tag).
    const had = new Map(db.select({ dish: slot_dishes.dish, prep: slot_dishes.prep }).from(slot_dishes).where(eq(slot_dishes.slot_day_id, dayId)).all()
      .filter((x) => prepCol(x.prep).length).map((x) => [norm(x.dish), prepCol(x.prep)]));
    clear(dayId, by);
    list.forEach((d, position) => {
      const tag = prepsOf(tagged ? Object.entries(tagged).find(([x]) => norm(x) === norm(d.dish))?.[1] : undefined);
      // The plan step's tag for a dish the catalog does not know is kept in the dish book the first time.
      if (tag.length && meal) keepModelPrep(db, d.dish, meal, tag, by, emit);
      const prep = resolvePrep(db, d.dish, { ...Object.fromEntries([...had].map(([k, v]) => [k, v])), ...tagged });
      const row = db.insert(slot_dishes).values({ slot_day_id: dayId, position, dish: d.dish, note: d.note ?? null, new: d.isNew ? 1 : 0, prep: prep.length ? prep.join(",") : null, updated_by: by }).returning().get();
      emit("slot_dishes", row.id, "insert", by);
      const items: Ingredient[] = d.ingredients ?? ingredientsOf(d.dish).map((item) => ({ item }));
      for (const i of items) db.insert(ingredients).values({ slot_dish_id: row.id, item: i.item, amount: i.amount ?? null, unit: i.unit ?? null, updated_by: by }).run();
    });
  };

  return {
    list(from, to) {
      return read(db.select().from(slot_days).where(and(gte(slot_days.date, from), lte(slot_days.date, to))).orderBy(asc(slot_days.date), sql`rowid`).all());
    },
    save(meals, by, fresh = new Set()) {
      db.transaction(() => {
        for (const m of meals) {
          const people = [...new Set(m.plates.map((p) => p.who))];
          const dayId = upsertDay(m.date, m.meal, { skip: SKIP_OF[m.status], plates: JSON.stringify(m.plates), cook: m.cook ?? null, note: m.note ?? null,
            people: JSON.stringify(people), status: "planned", edited: 0 }, by);
          writeDishes(dayId, m.status === "cook" ? m.dishes.map((dish) => ({ dish, isNew: fresh.has(dish) })) : [], by, m.prep, m.meal);
        }
      });
    },
    saveAsked(asks, by) {
      for (const a of asks) {
        const where = and(eq(slot_days.date, a.date), eq(slot_days.slot, a.meal));
        const had = db.select({ asked: slot_days.asked }).from(slot_days).where(where).get();
        if (!had) continue;
        const list = [...askedOf(had.asked).filter((x) => x.trim().toLowerCase() !== a.want.trim().toLowerCase()), a.want].slice(-MAX_ASKS);
        db.update(slot_days).set({ asked: JSON.stringify(list), updated_at: new Date().toISOString(), updated_by: by }).where(where).run();
      }
    },
    saveEdit(e, by, keptOff, ownWords, swapTo, refilled) {
      const lost: string[] = [];
      const filled = new Map<string, string[]>();
      db.transaction(() => {
        // Each person's plate follows the menu (live run 11 bug 1; re-review 6 R6-1): editPlates.
        const had = db.select().from(slot_days).where(and(eq(slot_days.date, e.date), eq(slot_days.slot, e.meal))).get();
        let plates: string | undefined;
        if (had && e.dishes) {
          const before = db.select({ dish: slot_dishes.dish }).from(slot_dishes).where(eq(slot_dishes.slot_day_id, had.id)).all().map((x) => x.dish);
          const old = json<Plate[]>(had.plates, []);
          const key = (x: string) => x.trim().toLowerCase();
          const gone = new Set(before.map(key).filter((x) => !e.dishes!.some((y) => key(y.dish) === x)));
          lost.push(...old.filter((p) => p.dishes.some((x) => gone.has(key(x)))).map((p) => p.who));
          if (old.length) {
            const now = editPlates(old, before, e.dishes.map((x) => x.dish), keptOff ?? (() => () => false), ownWords, swapTo, refilled);
            // A plate this edit emptied, given dishes so it is not empty: kept, so the session's add can take their place.
            for (const p of old) {
              const np = now.find((x) => x.who === p.who);
              if (p.dishes.length && p.dishes.every((x) => gone.has(key(x))) && np?.dishes.length && !np.dishes.some((x) => !before.some((y) => key(y) === key(x)))) filled.set(p.who, np.dishes);
            }
            plates = JSON.stringify(now);
          }
        }
        // Their own edit is the meal now: what they asked for it in chat before no longer holds.
        const dayId = upsertDay(e.date, e.meal, { edited: 1, asked: null, ...(e.skip !== undefined ? { skip: e.skip } : {}), ...(plates !== undefined ? { plates } : {}) }, by);
        if (e.dishes) writeDishes(dayId, e.dishes, by);
        else if (e.skip) writeDishes(dayId, [], by);
      });
      return { lost, refilled: filled };
    },
    setOff(date, meal, how, reason, by) {
      const had = db.select({ id: slot_days.id }).from(slot_days).where(and(eq(slot_days.date, date), eq(slot_days.slot, meal))).get();
      if (!had && !how) return;
      const kept = !!had && !!db.select({ id: slot_dishes.id }).from(slot_dishes).where(eq(slot_dishes.slot_day_id, had.id)).get();
      upsertDay(date, meal, { skip: how ? SKIP_OF[how] : null, note: reason, ...(had ? {} : { plates: "[]", people: "[]", status: "planned" }), ...(!how && !kept ? { edited: 0 } : {}) }, by);
    },
    setPlates(date, meal, plates, by) {
      upsertDay(date, meal, { plates: JSON.stringify(plates), people: JSON.stringify([...new Set(plates.map((p) => p.who))]) }, by);
    },
    removeMeals(meals, from, by) {
      const names = new Set(meals.map((m) => m.trim().toLowerCase()));
      if (!names.size) return 0;
      const rows = db.select().from(slot_days).where(gte(slot_days.date, from)).all()
        .filter((r) => r.edited !== 1 && names.has(r.slot.trim().toLowerCase()));
      if (!rows.length) return 0;
      db.transaction(() => {
        for (const r of rows) {
          clear(r.id, by);
          db.delete(slot_days).where(eq(slot_days.id, r.id)).run();
          emit("slot_days", r.id, "delete", by);
        }
      });
      return rows.length;
    },
  };
}
