// Where a dish's prep and the family's prep habits are kept (owner, 11 Dec). A dish's prep: the family's dish book first
// (library.prep: a comma list of PREPS_AHEAD, or "none"; null is not known), then the catalog, then the plan step's tag. A
// tag the plan step gives a dish the catalog does not know is kept in the dish book the first time. How the family makes a
// dish ("canned chole") is a prep habit (prep.ts), not a dish-book word. The habits (home or buy, per prep item) are one JSON list on the
// house row (house.prep_habits), the newest answer for an item replacing the older.
import { and, eq, gte, isNull, lte } from "drizzle-orm";
import { house, library, slot_days, slot_dishes } from "../db/schema";
import { findHouse, type Db, type Emit } from "../family";
import { dishKey, PLANNER_MADE } from "../dishText";
import { catalogPrep, inCatalog, norm } from "./catalog";
import { KIND_OF_PREP, PREP_KINDS, withHabit, type PrepHabit, type PrepKind } from "./prep";
import type { Stored } from "./householdStore";
import { prepsOf, type PrepAhead } from "./types";

/** What the dish book says a dish needs ahead: its preps, "none" (kept as needing nothing), or null (not known). A row keeps a
 *  comma list (one value from before 5.5.0 reads the same). */
export function bookPrep(db: Db, dish: string): PrepAhead[] | "none" | null {
  // The dish book holds the planner's own tags for dishes the catalog does not know: a catalog dish's row (a tag kept before
  // the catalog knew it, like "Chole bhature|dough" in the 11 Dec run) never overrides the catalog.
  if (inCatalog(dish)) return null;
  const vals = db.select({ prep: library.prep }).from(library).where(eq(library.key, dishKey(dish))).all().map((r) => r.prep);
  if (vals.includes("none")) return "none";
  const p = vals.map(prepsOf).find((x) => x.length);
  return p ?? null;
}

/** A dish's preps: the catalog when it knows the dish, else the dish book (the planner's tag kept), else the plan step's tag. */
export function resolvePrep(db: Db, dish: string, tagged?: Readonly<Record<string, readonly PrepAhead[]>> | null): PrepAhead[] {
  const book = bookPrep(db, dish);
  if (book) return book === "none" ? [] : book;
  if (inCatalog(dish)) return catalogPrep(dish);
  return prepsOf(tagged ? Object.entries(tagged).find(([d]) => norm(d) === norm(dish))?.[1] : undefined);
}

const addRow = (db: Db, dish: string, meal: string, by: string) =>
  db.insert(library).values({ key: dishKey(dish), slot: meal, name: dish.trim(), origin: PLANNER_MADE, contains: "[]", contains_read: "[]", updated_by: by }).returning().get();

/** The plan step's tag for a dish the catalog does not know, kept in the dish book the first time (a dish with no row gets one
 *  at its meal, as the contents read keeps it). Never over preps already kept. The family's own word on how they make a dish
 *  ("we use canned chole, no soaking") is a prep habit (prep.ts), never written here (owner, 11 Dec). */
export function keepModelPrep(db: Db, dish: string, meal: string, prep: readonly PrepAhead[], by: string, emit?: Emit): boolean {
  if (!prep.length || inCatalog(dish) || bookPrep(db, dish)) return false;
  const rows = db.select().from(library).where(eq(library.key, dishKey(dish))).all();
  const ids = rows.length ? rows.map((r) => r.id) : [addRow(db, dish, meal, by).id];
  for (const id of ids) { db.update(library).set({ prep: prep.join(","), updated_at: new Date().toISOString(), updated_by: by }).where(eq(library.id, id)).run(); emit?.("library", id, rows.length ? "update" : "insert", by); }
  return true;
}

/** The family's prep habits as kept (house.prep_habits); [] when none or unreadable. */
export function prepHabits(db: Db): PrepHabit[] {
  try {
    const v = JSON.parse(findHouse(db)?.prep_habits ?? "[]");
    return Array.isArray(v) ? v.filter((h) => h && (PREP_KINDS as readonly string[]).includes(h.kind) && (h.value === "home" || h.value === "buy")) : [];
  } catch { return []; }
}
/** Keep one habit: the same kind and item answered again replaces the older answer. */
export function setPrepHabit(db: Db, h: PrepHabit, by: string, emit?: Emit): void {
  const row = findHouse(db) ?? db.insert(house).values({ updated_by: by }).returning().get();
  db.update(house).set({ prep_habits: JSON.stringify(withHabit(prepHabits(db), h)), updated_at: new Date().toISOString(), updated_by: by }).where(eq(house.id, row.id)).run();
  emit?.("house", row.id, "update", by);
}

/** The dishes planned between two dates that need work ahead, cooked at home (a meal eaten out or ordered in needs none), with
 *  their prep as it holds now (the dish book's word over the row's). */
export function plannedPrep(db: Db, from: string, to: string): { date: string; slot: string; dish: string; prep: PrepAhead }[] {
  const rows = db.select({ date: slot_days.date, slot: slot_days.slot, dish: slot_dishes.dish, prep: slot_dishes.prep })
    .from(slot_dishes).innerJoin(slot_days, eq(slot_dishes.slot_day_id, slot_days.id))
    .where(and(gte(slot_days.date, from), lte(slot_days.date, to), isNull(slot_days.skip))).all();
  // One entry per prep: a dish that needs several (chole bhature: soak and dough) has each at its own lead.
  return rows.flatMap((r) => {
    const b = bookPrep(db, r.dish);
    const preps = b ? (b === "none" ? [] : b) : prepsOf(r.prep);
    return r.date ? preps.map((prep) => ({ date: r.date!, slot: r.slot, dish: r.dish, prep })) : [];
  });
}

const BATTER_WORDS = ["idli", "dosa", "uttapam", "appam", "dhokla", "paniyaram"];
/** The prep kinds the setup asks about (batter, sprouts) that the family's own dishes need and whose habit is not known, with the
 *  word to ask by: from the dishes they said (each meal's usual, their needs), the dish book, and the plans. */
export function prepOpenOf(db: Db, stored: Stored): { kind: PrepKind; word: string }[] {
  const habits = prepHabits(db);
  const known = new Set(habits.map((h) => h.kind));
  const names = new Set<string>();
  // A planner's suggestion the family has not taken up (core/suggest.ts) is not a dish of theirs.
  for (const r of db.select({ name: library.name, suggested: library.suggested }).from(library).all()) if (r.suggested !== 1) names.add(r.name);
  for (const r of db.select({ dish: slot_dishes.dish }).from(slot_dishes).all()) names.add(r.dish);
  const h = stored.household;
  const said = [...h.routine.meals.map((m) => m.usual ?? ""), ...h.tree.flatMap((n) => n.needs.map((x) => x.text))].join(" ").toLowerCase();
  const batter = new Set<string>(), kinds = new Set<PrepKind>();
  const see = (dish: string) => {
    for (const p of resolvePrep(db, dish)) {
      const k = KIND_OF_PREP[p];
      kinds.add(k);
      if (k === "batter") { const w = BATTER_WORDS.find((x) => dish.toLowerCase().includes(x)); if (w) batter.add(w); }
    }
  };
  for (const n of names) see(n);
  // The words they said: a batter dish or sprouts named anywhere in them.
  for (const w of BATTER_WORDS) if (new RegExp(`\\b${w}s?\\b`).test(said)) { kinds.add("batter"); batter.add(w); }
  if (/\bsprout/.test(said)) kinds.add("sprout");
  const out: { kind: PrepKind; word: string }[] = [];
  if (kinds.has("batter") && !known.has("batter")) {
    const w = batter.has("dosa") ? "dosa" : BATTER_WORDS.find((x) => batter.has(x)) ?? "dosa";
    out.push({ kind: "batter", word: `${w} batter` });
  }
  if (kinds.has("sprout") && !known.has("sprout")) out.push({ kind: "sprout", word: "sprouts" });
  return out;
}
