// The raw writes of the planned meals (slot_days, slot_dishes, dish_ingredients). Only the save point (route/savePoint.ts) may
// import this module (leakGuard.test.ts): every feature writes the meals through it, with a scope, and its checks.
import { and, eq, sql } from "drizzle-orm";
import { ingredients, slot_days, slot_dishes } from "../db/schema";
import { listSlotDays, seedSlotDays, slotDayById, type Change, type Ingredient, type SlotDay, type SlotDayInput, type SlotDishInput } from "../slotStore";
import type { Db } from "../family";

const js = (v: unknown[] | null | undefined): string | null => (v == null ? null : JSON.stringify(v));
const bit = (v: boolean | undefined): number | undefined => (v === undefined ? undefined : v ? 1 : 0);
const now = () => new Date().toISOString();
const given = <T extends Record<string, unknown>>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Remove the setup's seed examples (no date), with their dishes; one slot's only when given. Answers how many went. */
export function deleteSeedSlotDays(tx: Db, by: string, changes: Change[], slot?: string): number {
  const gone = seedSlotDays(tx, slot);
  for (const d of gone) {
    replaceDishes(tx, d.id, [], by, changes);
    tx.delete(slot_days).where(eq(slot_days.id, d.id)).run();
    changes.push(["slot_days", d.id, "delete", by]);
  }
  return gone.length;
}
export function replaceDishes(tx: Db, slotDayId: string, dishes: SlotDishInput[], by: string, changes: Change[]): void {
  for (const d of tx.select({ id: slot_dishes.id }).from(slot_dishes).where(eq(slot_dishes.slot_day_id, slotDayId)).all()) {
    for (const i of tx.delete(ingredients).where(eq(ingredients.slot_dish_id, d.id)).returning().all()) changes.push(["dish_ingredients", i.id, "delete", by]);
    tx.delete(slot_dishes).where(eq(slot_dishes.id, d.id)).run();
    changes.push(["slot_dishes", d.id, "delete", by]);
  }
  dishes.forEach((d, position) => {
    const row = tx.insert(slot_dishes).values({ slot_day_id: slotDayId, position, dish: d.dish.trim(), new: bit(d.new) ?? 0, feedback_asked: bit(d.feedback_asked) ?? 0,
      note: d.note ?? null, not_for: d.not_for?.length ? js(d.not_for) : null, for_people: d.for_people?.length ? js(d.for_people) : null, updated_by: by }).returning().get();
    changes.push(["slot_dishes", row.id, "insert", by]);
    setIngredients(tx, row.id, d.ingredients ?? [], by, changes);
  });
}
/** A planned dish's ingredients, in place of the ones it had. */
export function setIngredients(tx: Db, slotDishId: string, items: Ingredient[], by: string, changes: Change[]): void {
  for (const i of tx.delete(ingredients).where(eq(ingredients.slot_dish_id, slotDishId)).returning().all()) changes.push(["dish_ingredients", i.id, "delete", by]);
  for (const i of items) {
    const row = tx.insert(ingredients).values({ slot_dish_id: slotDishId, item: i.item, amount: i.amount ?? null, unit: i.unit ?? null, updated_by: by }).returning().get();
    changes.push(["dish_ingredients", row.id, "insert", by]);
  }
}
/** Save a slot-day: the one at that date and slot changes (only the fields given), else a new one is made (`planned` unless
 *  given). A seed example (date null) is always a new row, `confirmed` unless given. `dishes` replace its dishes. */
export function saveSlotDay(tx: Db, d: SlotDayInput, by: string, changes: Change[]): SlotDay {
  const had = d.date === null ? null : tx.select().from(slot_days).where(and(eq(slot_days.date, d.date), sql`lower(${slot_days.slot}) = ${d.slot.trim().toLowerCase()}`)).get();
  const set = given({ people: d.people && js(d.people), guests: d.guests && js(d.guests), occasion: d.occasion, new_dishes_allowed: d.new_dishes_allowed,
    skip: d.skip, status: d.status, edited: bit(d.edited), note: d.note });
  let id: string;
  if (had) {
    id = tx.update(slot_days).set({ ...set, updated_at: now(), updated_by: by }).where(eq(slot_days.id, had.id)).returning().get().id;
    changes.push(["slot_days", id, "update", by]);
  } else {
    id = tx.insert(slot_days).values({ people: "[]", guests: "[]", ...set, status: d.status ?? (d.date === null ? "confirmed" : "planned"), date: d.date,
      slot: d.slot.trim(), updated_by: by }).returning().get().id;
    changes.push(["slot_days", id, "insert", by]);
  }
  if (d.dishes) replaceDishes(tx, id, d.dishes, by, changes);
  return slotDayById(tx, id)!;
}
/** Remove slot-days with their dishes and ingredients: those dated `from`..`to`, all slots or one; `keepEdited` leaves the
 *  ones the family changed. Answers how many went. */
export function deleteSlotDays(tx: Db, q: { from: string; to: string; slot?: string; keepEdited?: boolean }, by: string, changes: Change[]): number {
  const gone = listSlotDays(tx, q).filter((d) => !(q.keepEdited && d.edited));
  for (const d of gone) {
    replaceDishes(tx, d.id, [], by, changes);
    tx.delete(slot_days).where(eq(slot_days.id, d.id)).run();
    changes.push(["slot_days", d.id, "delete", by]);
  }
  return gone.length;
}
/** One placed dish changed: its note, `new`, `feedback_asked`. */
export function updateSlotDish(tx: Db, id: string, set: { note?: string | null; new?: boolean; feedback_asked?: boolean }, by: string, changes: Change[]): void {
  tx.update(slot_dishes).set({ ...given({ note: set.note, new: bit(set.new), feedback_asked: bit(set.feedback_asked) }), updated_at: now(), updated_by: by })
    .where(eq(slot_dishes.id, id)).run();
  changes.push(["slot_dishes", id, "update", by]);
}


/** A slot-day removed with its dishes. */
export function dropSlotDay(tx: Db, id: string, by: string, changes: Change[]): void {
  replaceDishes(tx, id, [], by, changes);
  tx.delete(slot_days).where(eq(slot_days.id, id)).run();
  changes.push(["slot_days", id, "delete", by]);
}
/** A slot-day's meal name changed (its meal renamed). */
export function renameSlotDay(tx: Db, id: string, slot: string, by: string, changes: Change[]): void {
  tx.update(slot_days).set({ slot, updated_at: now(), updated_by: by }).where(eq(slot_days.id, id)).run();
  changes.push(["slot_days", id, "update", by]);
}
/** A slot-day's people, or a placed dish's people and note, written as given (a person renamed). */
export function setDayPeople(tx: Db, id: string, people: string[], by: string, changes: Change[]): void {
  tx.update(slot_days).set({ people: JSON.stringify(people), updated_at: now(), updated_by: by }).where(eq(slot_days.id, id)).run();
  changes.push(["slot_days", id, "update", by]);
}
export function setDishPeople(tx: Db, id: string, set: { not_for?: string[]; for_people?: string[]; note?: string; dish?: string }, by: string, changes: Change[]): void {
  tx.update(slot_dishes).set({ ...(set.not_for ? { not_for: JSON.stringify(set.not_for) } : {}), ...(set.for_people ? { for_people: JSON.stringify(set.for_people) } : {}),
    ...(set.note !== undefined ? { note: set.note } : {}), ...(set.dish !== undefined ? { dish: set.dish } : {}), updated_at: now(), updated_by: by }).where(eq(slot_dishes.id, id)).run();
  changes.push(["slot_dishes", id, "update", by]);
}
/** A placed dish's feedback mark set to a value. */
export function setFeedbackMark(tx: Db, id: string, value: number, by: string, changes: Change[]): void {
  tx.update(slot_dishes).set({ feedback_asked: value, updated_at: now(), updated_by: by }).where(eq(slot_dishes.id, id)).run();
  changes.push(["slot_dishes", id, "update", by]);
}
