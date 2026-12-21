// The dish book: what the family knows about a dish, kept by its name across weeks, on the dish's library rows (one per meal
// it is eaten at). A dish's video (a link the agent found or the family saved: YouTube, an Instagram reel, any
// page; never a file) and how it went (good, okay, didn't work, and what went well or didn't, the latest with a short
// history) belong to the dish, so every one of its rows carries them and they show wherever it is planned again. The agent
// writes a video with set_dish_video; how a dish went comes from what the family tells the planner (rateDishes).
import type { Hono } from "hono";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { ingredient_values, library, slot_days, slot_dishes } from "./db/schema";
import { RATINGS_KEPT, type DishRating } from "./db/constants";
import { dishKey, PLANNER_MADE, type LastTime } from "./dishText";
import { youtubeThumb } from "./messages";
import { WEEKDAYS, weekdayOf, type Weekday } from "./dates";
import type { PlannedMeal } from "./core/types";
import { catalogNumbers, ingredientsOf } from "./core/catalog";
import { containsFood, words as foodWords, type ContentsBook, type ContentsRead } from "./core/contents";
import { staleNumbers, type DishNumbers, type NumbersBook, type NumbersRead, type Measure } from "./core/nutrition";
import { ingredientKey, type IngredientGrams, type IngredientStore, type IngredientValue } from "./core/ingredients";
import type { WebSearch } from "./model";
import { name, refuse, words, writeRoutes, type Db, type Emit } from "./family";

type LibraryRow = typeof library.$inferSelect;
/** A dish's row as the book reads it. */
export type LibraryDish = Omit<LibraryRow, "ratings" | "disliked"> & { ratings: DishRatingEntry[]; disliked: boolean };
const libraryOf = (r: LibraryRow): LibraryDish => {
  let ratings: DishRatingEntry[] = [];
  try { const v = JSON.parse(r.ratings ?? "[]"); if (Array.isArray(v)) ratings = v; } catch { /* unreadable: none */ }
  return { ...r, ratings, disliked: r.disliked === 1 };
};
function listLibrary(db: Db, names?: string[]): LibraryDish[] {
  const keys = names ? [...new Set(names.map(dishKey))] : null;
  if (keys && !keys.length) return [];
  return (keys ? db.select().from(library).where(inArray(library.key, keys)) : db.select().from(library)).orderBy(asc(library.name)).all().map(libraryOf);
}
/** The origin of a row the planner made for a dish it put on a plan (its contents, numbers or prep read): not the family's until
 *  they keep it (a rating), or it is in the plan's history (owner, 15 Dec: every new dish counts against the allowance). */
export { PLANNER_MADE };
/** Every dish in the family's dish book, by its name as kept, once each; a planner's suggestion they have not taken up, or a dish
 *  the planner made up and they have not kept, is not theirs. */
export const libraryNames = (db: Db): string[] => [...new Map(listLibrary(db).filter((r) => !r.suggested && r.origin !== PLANNER_MADE).map((r) => [r.key, r.name])).values()];
/** Change every row of a dish (all its meals) at once: its video and how it went belong to the dish. */
function updateLibraryByName(tx: Db, dish: string, set: Partial<LibraryRow>, by: string, changes: Change[]): LibraryDish[] {
  const rows = tx.update(library).set({ ...set, updated_at: new Date().toISOString(), updated_by: by }).where(eq(library.key, dishKey(dish))).returning().all();
  for (const r of rows) changes.push(["library", r.id, "update", by]);
  return rows.map(libraryOf);
}
function addLibrary(tx: Db, dish: string, meal: string, by: string, changes: Change[], origin = "family_added"): LibraryDish {
  const row = tx.insert(library).values({ key: dishKey(dish), slot: meal, name: dish.trim(), origin, contains: "[]", contains_read: "[]", updated_by: by }).returning().get();
  changes.push(["library", row.id, "insert", by]);
  return libraryOf(row);
}

/** What the book reads of a dish: its video and ratings, the same on each of its library rows. */
export type BookRow = Pick<LibraryDish, "name" | "video_url" | "video_title" | "video_thumbnail" | "rating" | "rating_note" | "rated_on" | "rated_by" | "ratings">;
export type DishVideo = { url: string; title: string | null; thumbnail: string | null };
export type DishRatingEntry = { rating: DishRating; note: string | null; date: string; by: string | null };
/** One dish as the book answers it. */
export type BookView = { name: string; video: DishVideo | null; rating: DishRating | null; note: string | null; rated_on: string | null;
  said_by: string | null; history: DishRatingEntry[] };
type Change = Parameters<Emit>;

/** A link: http or https only. */
export const linkOf = (v: unknown, what: string): string => {
  const s = typeof v === "string" ? v.trim() : "";
  return /^https?:\/\/[^\s]+$/i.test(s) ? s : refuse(`${what} must be a link starting with https://`);
};


/** A dish's rows merged into one: the video of a row that has one, the newest rating of any. */
function merged(rows: LibraryDish[]): BookRow | null {
  if (!rows.length) return null;
  const video = rows.find((r) => r.video_url) ?? rows[0];
  const rated = [...rows].filter((r) => r.rated_on).sort((a, b) => b.rated_on!.localeCompare(a.rated_on!))[0] ?? rows[0];
  return { name: rows[0].name, video_url: video.video_url, video_title: video.video_title, video_thumbnail: video.video_thumbnail,
    rating: rated.rating, rating_note: rated.rating_note, rated_on: rated.rated_on, rated_by: rated.rated_by, ratings: rated.ratings };
}

export const bookFor = (db: Db, dish: string): BookRow | null => merged(listLibrary(db, [dish]));

/** The book's view of these dish names, by key. */
export function bookOf(db: Db, names: string[]): Map<string, BookRow> {
  const byKey = new Map<string, LibraryDish[]>();
  for (const r of listLibrary(db, names)) byKey.set(r.key, [...(byKey.get(r.key) ?? []), r]);
  return new Map([...byKey].map(([k, rows]) => [k, merged(rows)!]));
}

export const videoOf = (r: BookRow | null | undefined): DishVideo | null =>
  r?.video_url ? { url: r.video_url, title: r.video_title, thumbnail: r.video_thumbnail } : null;
export const historyOf = (r: BookRow | null | undefined): DishRatingEntry[] => (r ? r.ratings : []);
/** The latest rating of a dish, for a meal on `before` (a day): one given that same day or later is not "last time". */
export function lastTime(r: BookRow | null | undefined, before?: string): LastTime | null {
  if (!r?.rating || !r.rated_on || (before && r.rated_on >= before)) return null;
  return { rating: r.rating, note: r.rating_note, date: r.rated_on, by: r.rated_by };
}

export function bookView(r: BookRow | null, dish: string): BookView {
  return { name: r?.name ?? dish.trim(), video: videoOf(r), rating: (r?.rating as DishRating | null) ?? null, note: r?.rating_note ?? null,
    rated_on: r?.rated_on ?? null, said_by: r?.rated_by ?? null, history: historyOf(r) };
}

/** The dish's rows, one made when it has none: at the slot it was last planned at, named as it was planned. A dish never
 *  planned and not in the library is refused (add_dish puts a new one in the library). */
function bookRows(tx: Db, dish: string, by: string, changes: Change[], hint = ""): BookRow {
  const had = bookFor(tx, dish);
  if (had) return had;
  const planned = tx.select({ dish: slot_dishes.dish, slot: slot_days.slot }).from(slot_dishes).innerJoin(slot_days, eq(slot_dishes.slot_day_id, slot_days.id))
    .where(sql`lower(trim(${slot_dishes.dish})) = ${dishKey(dish)}`).orderBy(desc(slot_dishes.created_at)).limit(1).get();
  if (!planned) return refuse(`${dish.trim()} is not one of the family's dishes and was never planned${hint}`);
  return addLibrary(tx, planned.dish, planned.slot, by, changes);
}

/** Give a dish its video, or take it away (null). The thumbnail, when none is given, is a YouTube link's own. A dish planned with
 *  a video_url gets it here too: the video is the dish's, so the next week it is planned in shows it. */
export function setVideo(tx: Db, dish: string, video: { url: string; title?: string | null; thumbnail?: string | null } | null, by: string, changes: Change[]): BookRow {
  // Live cosmic-grove 11 Dec: refused a video for a dish never planned, the Butler put the dish on tonight's plan to keep it.
  const row = bookRows(tx, dish, by, changes, video ? ": nothing is kept. Send the link in your reply; never change the plan to keep a video" : "");
  const same = !!video && row.video_url === video.url;
  const set = video
    ? { video_url: video.url,
        video_title: video.title !== undefined ? video.title : same ? row.video_title : null,
        video_thumbnail: video.thumbnail !== undefined ? video.thumbnail ?? youtubeThumb(video.url) : same ? row.video_thumbnail : youtubeThumb(video.url) }
    : { video_url: null, video_title: null, video_thumbnail: null };
  if (set.video_url === row.video_url && set.video_title === row.video_title && set.video_thumbnail === row.video_thumbnail) return row;
  return merged(updateLibraryByName(tx, dish, set, by, changes))!;
}

/** Keep how a dish went on a day. The same person rating the same dish on the same day again takes the place of the first;
 *  the newest day's rating is the dish's latest; at most RATINGS_KEPT are kept. */
export function rateDish(tx: Db, dish: string, r: DishRatingEntry, by: string, changes: Change[]): BookRow {
  const row = bookRows(tx, dish, by, changes);
  const who = (x: string | null) => (x ?? "").trim().toLowerCase();
  const history = [r, ...historyOf(row).filter((h) => !(h.date === r.date && who(h.by) === who(r.by)))]
    .map((h, n) => ({ h, n })).sort((a, b) => b.h.date.localeCompare(a.h.date) || a.n - b.n).map(({ h }) => h).slice(0, RATINGS_KEPT);
  const top = history[0];
  // A rating is the family keeping a dish the planner made: theirs from now on.
  tx.update(library).set({ origin: "family_added" }).where(and(eq(library.key, dishKey(dish)), eq(library.origin, PLANNER_MADE))).run();
  return merged(updateLibraryByName(tx, dish, { rating: top.rating, rating_note: top.note, rated_on: top.date, rated_by: top.by,
    ratings: JSON.stringify(history) }, by, changes))!;
}

/** The dish an op names: `dish` (its name, as planned) or `dish_id` (a planned dish, whose name it takes). */
function dishName(db: Db, b: Record<string, unknown>, what = ""): string {
  if (b.dish_id != null) {
    const row = db.select({ name: slot_dishes.dish }).from(slot_dishes).where(eq(slot_dishes.id, String(b.dish_id))).get();
    return row ? row.name : refuse(`${what}no planned dish has the id ${JSON.stringify(b.dish_id)}`);
  }
  return name(b.dish, `${what}dish (the dish's name, as planned)`);
}

export function mountDishBookRoutes(hono: Hono<any>, db: Db, emit: Emit) {
  const write = writeRoutes(hono);
  const commit = <T>(run: (tx: Db, changes: Change[]) => T): T => {
    const changes: Change[] = [];
    const out = db.transaction((tx) => run(tx as unknown as Db, changes));
    for (const c of changes) emit(...c);
    return out;
  };

  // set_dish_video { dish | dish_id, url, title?, thumbnail?, remove? }: the dish's one video, a link only.
  write("/api/dish-book/video", (b, by) => {
    const dish = dishName(db, b);
    if (b.remove === true) {
      if (!bookFor(db, dish)?.video_url) return { status: 404, body: { reason: `${dish} has no video` } };
      const row = commit((tx, ch) => setVideo(tx, dish, null, by, ch));
      return { body: { dish: bookView(row, dish) } };
    }
    const url = linkOf(b.url, "url");
    const title = b.title === undefined ? undefined : words(b.title, "title");
    const thumbnail = b.thumbnail === undefined || b.thumbnail === null ? b.thumbnail as undefined | null : linkOf(b.thumbnail, "thumbnail");
    const row = commit((tx, ch) => setVideo(tx, dish, { url, title, thumbnail }, by, ch));
    return { body: { dish: bookView(row, dish) } };
  });
}

/** How dishes went, as the family said it (the read's ratings, from tell): kept in the book on the day given (today unless
 *  said), "again: false" marking a dish not wanted; a dish planned that day has its next-day question closed. A dish the book
 *  cannot name is left out (logged). */
export function rateDishes(db: Db, emit: Emit, ratings: { dish: string; date: string | null; rating: DishRating | null; note: string | null; again: boolean | null }[],
  today: string, by: string, log: (line: string) => void): void {
  const changes: Change[] = [];
  for (const r of ratings) {
    const date = r.date && r.date <= today ? r.date : today;
    try {
      db.transaction((t) => {
        const tx = t as unknown as Db;
        const placed = tx.select({ id: slot_dishes.id }).from(slot_dishes).innerJoin(slot_days, eq(slot_dishes.slot_day_id, slot_days.id))
          .where(and(eq(slot_days.date, date), sql`lower(trim(${slot_dishes.dish})) = ${dishKey(r.dish)}`)).get();
        if (placed) { tx.update(slot_dishes).set({ feedback_asked: FEEDBACK_ANSWERED }).where(eq(slot_dishes.id, placed.id)).run(); changes.push(["slot_dishes", placed.id, "update", by]); }
        if (r.rating) rateDish(tx, r.dish, { rating: r.rating, note: r.note, date, by: null }, by, changes);
        if (r.again === false || r.rating === "didnt_work") updateLibraryByName(tx, r.dish, { disliked: 1 }, by, changes);
      });
    } catch (e) { log(`rating of ${r.dish} not kept: ${e instanceof Error ? e.message : String(e)}`); }
  }
  for (const c of changes) emit(...c);
}

/** The next-day question about a new dish: 1 asked, 2 answered. */
export const FEEDBACK_ASKED = 1;
export const FEEDBACK_ANSWERED = 2;

/** What the family said about dishes, for the planner: a line a dish with a rating note or not wanted again, and one a dish found
 *  for a target they said yes to (TAKEN_UP: theirs now, never a new dish; owner, 15 Dec). */
export function dishNotes(db: Db): string[] {
  const seen = new Set<string>();
  return listLibrary(db).filter((r) => (r.rating_note || r.disliked || r.origin === TAKEN_UP) && !seen.has(r.key) && seen.add(r.key))
    .map((r) => `${r.name}: ${[r.origin === TAKEN_UP && !r.disliked ? "theirs now (they said yes to adding it), not a new dish" : null,
      r.rating_note ? `last time "${r.rating_note}"` : null, r.disliked ? "not wanted again" : null].filter(Boolean).join(", ")}`);
}

/** The origin of a found dish the family said yes to (core/find.ts): one of theirs from then on. */
export const TAKEN_UP = "suggestion_kept";
/** A planner's suggestion found for what a plan was missing (core/find.ts) and not taken up yet. */
export const FOUND = "planner_suggested";

/** Keep dishes found for what a plan is missing (core/find.ts) in the book, numbers (with their ingredients) and contents cached, as
 *  suggestions (`suggested` 1) at the meal found for: never the family's own until they say yes (takeUpFound), and never deleted. A
 *  dish the book has already only gets numbers it lacked. */
export function keepFoundDishes(db: Db, found: readonly { dish: string; meal: string; unit: Measure; per: DishNumbers["per"]; contains: string[]; ingredients?: IngredientGrams[] }[], by: string, emit?: Emit): void {
  const changes: Change[] = [];
  db.transaction((t) => {
    const tx = t as unknown as Db;
    for (const f of found) {
      if (!f.dish.trim() || !f.meal.trim()) continue;
      const numbers = JSON.stringify({ unit: f.unit, per: f.per, from: "model", ...(f.ingredients?.length ? { ingredients: f.ingredients } : {}) } satisfies DishNumbers);
      const rows = rowsByKey(tx, f.dish);
      if (rows.length) {
        if (!rows.some((r) => numbersOfRow(r))) updateLibraryByName(tx, f.dish, { nutrition: numbers }, by, changes);
        continue;
      }
      const row = tx.insert(library).values({ key: dishKey(f.dish), slot: f.meal, name: f.dish.trim(), origin: FOUND, suggested: 1, untried: 1, nutrition: numbers,
        contains: JSON.stringify(uniq(f.contains)), contains_read: JSON.stringify({ from: "model" }), updated_by: by }).returning().get();
      changes.push(["library", row.id, "insert", by]);
    }
  });
  if (emit) for (const c of changes) emit(...c);
}

/** The family said yes to dishes found for a target: they become theirs (TAKEN_UP, no longer a suggestion), so later plans use them
 *  freely. Returns the names taken up, as kept; a dish the book has not is skipped. */
export function takeUpFound(db: Db, dishes: readonly string[], by: string, emit?: Emit): string[] {
  const changes: Change[] = [];
  const out = db.transaction((t) => {
    const tx = t as unknown as Db;
    return dishes.flatMap((d) => {
      const rows = rowsByKey(tx, d);
      if (!rows.length) return [];
      updateLibraryByName(tx, d, { suggested: 0, origin: TAKEN_UP }, by, changes);
      return [rows[0].name];
    });
  });
  if (emit) for (const c of changes) emit(...c);
  return out;
}

/** An option the family gave no frequency for comes at most once in this many days (spec part 6: "once every 2–3 weeks"). */
export const OPTION_GAP_DAYS = 14;
/** An option's frequency on its library row: "every:<n>d". */
const OPTION_FREQ = /^every:(\d+)d$/;
/** A weekday as the library's days hold it ("Sat"), from "Sat", "saturday" or "Saturdays"; null for anything else. */
const shortDay = (w: string): Weekday | null => WEEKDAYS.find((d) => w.trim().toLowerCase().startsWith(d.toLowerCase())) ?? null;
const daysOf = (r: Pick<LibraryRow, "days">): Weekday[] => {
  try { const v = JSON.parse(r.days ?? "[]"); return Array.isArray(v) ? v.map(String).map(shortDay).filter((d): d is Weekday => !!d) : []; } catch { return []; }
};
const sameSlot = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Put a dish on the family's options for a meal (and weekdays; [] for any day): its library row at that meal, made when it has
 *  none, with how often (`everyDays`, else OPTION_GAP_DAYS) and the family's own words. Said again, the same row: its days grow,
 *  the latest frequency and words hold. A dish they add is wanted, so a "not wanted again" on it is lifted. */
export function addOption(db: Db, o: { dish: string; meal: string; weekdays: string[]; everyDays: number | null; said: string }, by: string, emit?: Emit): LibraryDish {
  const dish = o.dish.trim(), meal = o.meal.trim();
  if (!dish || !meal) return refuse("an option needs its dish and its meal");
  const gap = o.everyDays && o.everyDays > 0 ? Math.round(o.everyDays) : OPTION_GAP_DAYS;
  const asked = [...new Set(o.weekdays.map(shortDay).filter((d): d is Weekday => !!d))];
  const changes: Change[] = [];
  const out = db.transaction((t) => {
    const tx = t as unknown as Db;
    const had = tx.select().from(library).where(eq(library.key, dishKey(dish))).all().find((r) => sameSlot(r.slot, meal));
    const id = had?.id ?? addLibrary(tx, dish, meal, by, changes).id;
    const was = had && OPTION_FREQ.test(had.frequency ?? "") ? daysOf(had) : [];
    // An option for any day stays for any day; days said are added to the days it had.
    const days = had && OPTION_FREQ.test(had.frequency ?? "") && !was.length ? [] : WEEKDAYS.filter((d) => was.includes(d) || asked.includes(d));
    const set = { frequency: `every:${gap}d`, days: days.length ? JSON.stringify(days) : null, said: o.said.trim() || null, disliked: 0, updated_at: new Date().toISOString(), updated_by: by };
    const next = tx.update(library).set(set).where(eq(library.id, id)).returning().get();
    changes.push(["library", next.id, "update", by]);
    return libraryOf(next);
  });
  if (emit) for (const c of changes) emit(...c);
  return out;
}

/** An option row as saved: its meal and its weekdays ([] for any day). */
export const optionSaved = (r: Pick<LibraryRow, "slot" | "days">): { meal: string; weekdays: Weekday[] } => ({ meal: r.slot, weekdays: daysOf(r) });

/** The option dishes due at a meal on a date: on the family's options for that meal and weekday, and not had within their gap
 *  of days before or after it (`history`: meals eaten or planned; the meal itself is not counted). A meal eaten out, ordered in
 *  or skipped had none of them, so an option missed then is due the next time its day comes, never on another day. */
export function dueOptions(db: Db, date: string, meal: string, history: readonly PlannedMeal[]): string[] {
  const day = weekdayOf(date);
  const at = Date.parse(date);
  return listLibrary(db).filter((r) => {
    const gap = OPTION_FREQ.exec(r.frequency ?? "");
    if (!gap || r.disliked || !sameSlot(r.slot, meal)) return false;
    const days = daysOf(r);
    if (days.length && !days.includes(day)) return false;
    const within = Number(gap[1]) * 86_400_000;
    return !history.some((m) => m.status === "cook" && !(m.date === date && sameSlot(m.meal, meal)) && Math.abs(Date.parse(m.date) - at) < within
      && [...m.dishes, ...m.plates.flatMap((p) => p.dishes)].some((x) => dishKey(x) === r.key));
  }).map((r) => r.name);
}

/** The dishes on the family's options (a library row with an option's frequency), by name. */
export const listOptions = (db: Db): LibraryDish[] => listLibrary(db).filter((r) => OPTION_FREQ.test(r.frequency ?? ""));

/** Take a dish off the family's options (at one meal, or every meal it is an option at): its row stays in the book (its video
 *  and how it went), with no frequency, days or words of an option. False when it was no option there. */
export function removeOption(db: Db, key: string, by: string, meal?: string, emit?: Emit): boolean {
  const rows = db.select().from(library).where(eq(library.key, key)).all().filter((r) => OPTION_FREQ.test(r.frequency ?? "") && (!meal || sameSlot(r.slot, meal)));
  const changes: Change[] = [];
  db.transaction((t) => {
    const tx = t as unknown as Db;
    for (const r of rows) {
      tx.update(library).set({ frequency: null, days: null, said: null, updated_at: new Date().toISOString(), updated_by: by }).where(eq(library.id, r.id)).run();
      changes.push(["library", r.id, "update", by]);
    }
  });
  if (emit) for (const c of changes) emit(...c);
  return rows.length > 0;
}

// What a dish contains (core/contents.ts), on its library rows: `contains` the list (ingredient words and food groups), and
// `contains_read` who read it, { from: "family", quote, by, has, not } or { from: "model" }. A row from before 5.3.2 holds the
// legacy planner's tags ("egg", "onion_garlic") with a list in contains_read, or "[]": its tags count until the dish is read.
type ContentsMark = { from: "family"; quote: string; by: string | null; has: string[]; not: string[] } | { from: "model" };
const markOf = (r: Pick<LibraryRow, "contains_read">): ContentsMark | null => {
  try {
    const v = JSON.parse(r.contains_read ?? "null");
    return v && typeof v === "object" && !Array.isArray(v) && (v.from === "family" || v.from === "model") ? v : null;
  } catch { return null; }
};
const listOf = (s: string | null): string[] => {
  try { const v = JSON.parse(s ?? "[]"); return Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean) : []; } catch { return []; }
};
const uniq = (xs: string[]): string[] => [...new Set(xs)];
const rowsByKey = (db: Db, dish: string): LibraryRow[] => db.select().from(library).where(eq(library.key, dishKey(dish))).all();

export type DishContents = { contains: string[]; from: "family" | "catalog" | "model" | "legacy" };
/** What a dish contains, the first that knows: the family's words (their row), the catalog's ingredients, a model's list, an
 *  old row's tags; null when none knows. */
export function dishContents(db: Db, dish: string): DishContents | null {
  const rows = rowsByKey(db, dish);
  const family = rows.find((r) => markOf(r)?.from === "family");
  if (family) return { contains: listOf(family.contains), from: "family" };
  const catalog = ingredientsOf(dish);
  if (catalog.length) return { contains: catalog, from: "catalog" };
  const model = rows.find((r) => markOf(r)?.from === "model");
  if (model) return { contains: listOf(model.contains), from: "model" };
  const old = rows.find((r) => !markOf(r) && listOf(r.contains).length);
  return old ? { contains: listOf(old.contains), from: "legacy" } : null;
}

/** The slot a dish was last planned at, and its name as planned; null when it never was. */
const lastPlanned = (db: Db, dish: string) => db.select({ dish: slot_dishes.dish, slot: slot_days.slot }).from(slot_dishes).innerJoin(slot_days, eq(slot_dishes.slot_day_id, slot_days.id))
  .where(sql`lower(trim(${slot_dishes.dish})) = ${dishKey(dish)}`).orderBy(desc(slot_dishes.created_at)).limit(1).get() ?? null;

/** Keep a model's lists on the dishes' rows (a row made at the meal it was planned at when it has none). A dish the family has
 *  said what it contains is never written over. */
export function keepReadContents(db: Db, read: readonly ContentsRead[], by: string, emit?: Emit): void {
  const changes: Change[] = [];
  db.transaction((t) => {
    const tx = t as unknown as Db;
    for (const x of read) {
      if (!x.dish.trim() || !x.meal.trim()) continue;
      const rows = rowsByKey(tx, x.dish);
      if (rows.some((r) => markOf(r)?.from === "family")) continue;
      const set = { contains: JSON.stringify(uniq(x.contains)), contains_read: JSON.stringify({ from: "model" }) };
      if (rows.length) updateLibraryByName(tx, x.dish, set, by, changes);
      else { const row = addLibrary(tx, x.dish, x.meal, by, changes, PLANNER_MADE); tx.update(library).set(set).where(eq(library.id, row.id)).run(); }
    }
  });
  if (emit) for (const c of changes) emit(...c);
}

/** A food as the family named it, as kept: lowercase, each word singular ("Eggs" to "egg"). */
export const foodWord = (f: string): string => foodWords(f).join(" ");

/** What the family said a dish has in it, or not ("no egg in our pongal"): kept on all its rows with
 *  their words, over what was known (the catalog's or a model's), and every later word of theirs on it added. A dish with no row
 *  gets one at the meal it was last planned at, else the meal they said; with neither it is not kept (null). */
export function setFamilyContents(db: Db, c: { dish: string; meal?: string | null; has: string[]; not: string[]; quote: string; who: string | null }, by: string, emit?: Emit): { name: string; has: string[]; not: string[] } | null {
  const has = uniq(c.has.map(foodWord).filter(Boolean)), not = uniq(c.not.map(foodWord).filter(Boolean)).filter((f) => !has.includes(f));
  if (!c.dish.trim() || (!has.length && !not.length)) return null;
  const changes: Change[] = [];
  const out = db.transaction((t) => {
    const tx = t as unknown as Db;
    let rows = rowsByKey(tx, c.dish);
    const before = dishContents(tx, c.dish);
    const said = rows.map(markOf).find((m): m is Extract<ContentsMark, { from: "family" }> => m?.from === "family");
    if (!rows.length) {
      const planned = lastPlanned(tx, c.dish);
      const meal = planned?.slot ?? c.meal?.trim();
      if (!meal) return null;
      rows = [tx.select().from(library).where(eq(library.id, addLibrary(tx, planned?.dish ?? c.dish, meal, by, changes).id)).get()!];
    }
    const allHas = uniq([...(said?.has ?? []).filter((f) => !not.includes(f)), ...has]);
    const allNot = uniq([...(said?.not ?? []).filter((f) => !has.includes(f)), ...not]);
    const contains = uniq([...(before?.contains ?? []), ...has]).filter((e) => !not.some((f) => containsFood([e], foodWords(f))));
    updateLibraryByName(tx, c.dish, { contains: JSON.stringify(contains),
      contains_read: JSON.stringify({ from: "family", quote: c.quote.trim(), by: c.who, has: allHas, not: allNot }) }, by, changes);
    return { name: rows[0].name, has, not };
  });
  if (emit) for (const ch of changes) emit(...ch);
  return out;
}

/** The dish book as the planner's loop reads and keeps what dishes contain. */
export const contentsBook = (db: Db, emit?: Emit, by = "app"): ContentsBook => ({
  of: (dish) => dishContents(db, dish)?.contains ?? null,
  keep: (read) => keepReadContents(db, read, by, emit),
});

// What a dish's portion has in it (core/nutrition.ts), on its library rows: `nutrition` is JSON DishNumbers, null = none known.
// `from: "family"` (what they told the planner) is never written over by a model's read. A row kept with an old `kind` reads the
// same (round 6: the field is dropped).
const numbersOfRow = (r: Pick<LibraryRow, "nutrition">): DishNumbers | null => {
  try {
    const v = JSON.parse(r.nutrition ?? "null");
    return v && typeof v === "object" && v.per && v.unit ? { unit: v.unit, per: v.per, from: v.from, ...(Array.isArray(v.ingredients) ? { ingredients: v.ingredients } : {}) } : null;
  } catch { return null; }
};

/** A dish's numbers, the family's first, then a model's, then the catalog's; null when none knows. A model's older whole-dish guess (staleNumbers)
 *  of a dish the catalog knows reads as the catalog's numbers (catalog-numbers.json, summed from ingredients): the catalog over an
 *  old guess (owner, 16 Dec). The family's numbers and portions are never touched. */
export function dishNumbers(db: Db, dish: string): DishNumbers | null {
  const all = rowsByKey(db, dish).map(numbersOfRow).filter((n): n is DishNumbers => !!n);
  const kept = all.find((n) => n.from === "family") ?? all[0] ?? null;
  // No row yet reads the catalog too (live run 5: a catalog dish new to the book was read again by a model call).
  const c = !kept || staleNumbers(kept) ? catalogNumbers(dish) : null;
  return c ? { unit: c.unit, per: { ...c.per }, from: "model", ingredients: c.ingredients.map((g) => ({ ...g })), ...(kept ? {} : { catalogOnly: true as const }) } : kept;
}

/** Keep a model's numbers on the dishes' rows (a row made at the meal it was planned at when it has none). A dish the family
 *  gave numbers for is never written over. */
export function keepReadNumbers(db: Db, read: readonly NumbersRead[], by: string, emit?: Emit): void {
  const changes: Change[] = [];
  db.transaction((t) => {
    const tx = t as unknown as Db;
    for (const x of read) {
      if (!x.dish.trim() || !x.meal.trim()) continue;
      const rows = rowsByKey(tx, x.dish);
      if (rows.some((r) => numbersOfRow(r)?.from === "family")) continue;
      const set = { nutrition: JSON.stringify({ unit: x.unit, per: x.per, from: "model", ...(x.ingredients ? { ingredients: x.ingredients } : {}) } satisfies DishNumbers) };
      if (rows.length) updateLibraryByName(tx, x.dish, set, by, changes);
      else { const row = addLibrary(tx, x.dish, x.meal, by, changes, PLANNER_MADE); tx.update(library).set(set).where(eq(library.id, row.id)).run(); }
    }
  });
  if (emit) for (const c of changes) emit(...c);
}

/** The family's numbers for a dish, kept on all its rows over a model's. The unit stays as it was unless given; a dish with no
 *  numbers yet needs one (null, nothing kept, without). A dish with no row gets one at the meal it was last
 *  planned at, else the meal given; with neither it is not kept (null). */
export function setFamilyNumbers(db: Db, x: { dish: string; meal?: string | null; numbers: DishNumbers["per"]; unit?: Measure; ingredients?: IngredientGrams[] }, by: string, emit?: Emit): DishNumbers | null {
  if (!x.dish.trim()) return null;
  const changes: Change[] = [];
  const out = db.transaction((t) => {
    const tx = t as unknown as Db;
    const before = dishNumbers(tx, x.dish);
    const unit = x.unit ?? before?.unit;
    if (!unit) return null;
    if (!rowsByKey(tx, x.dish).length) {
      const planned = lastPlanned(tx, x.dish);
      const meal = planned?.slot ?? x.meal?.trim();
      if (!meal) return null;
      addLibrary(tx, planned?.dish ?? x.dish, meal, by, changes);
    }
    const kept: DishNumbers = { unit, per: x.numbers, from: "family", ...(x.ingredients ? { ingredients: x.ingredients } : {}) };
    updateLibraryByName(tx, x.dish, { nutrition: JSON.stringify(kept) }, by, changes);
    return kept;
  });
  if (emit) for (const ch of changes) emit(...ch);
  return out;
}

/** The app's ingredient table (ingredient_values, core/ingredients.ts): each ingredient's values per 100 g by its normalised name,
 *  saved once. Server only: no change events. */
export function ingredientStore(db: Db, by = "app"): IngredientStore {
  return {
    get: (names) => {
      const keys = [...new Set(names.map(ingredientKey))].filter(Boolean);
      if (!keys.length) return new Map();
      const rows = db.select().from(ingredient_values).where(inArray(ingredient_values.name, keys)).all();
      return new Map(rows.map((r) => [r.name, { name: r.name, per: { kcal: r.kcal, protein_g: r.protein_g, carbs_g: r.carbs_g, fat_g: r.fat_g, fibre_g: r.fibre_g }, source: r.source, food: r.food, at: r.read_at } satisfies IngredientValue]));
    },
    put: (rows) => {
      for (const r of rows) {
        const name = ingredientKey(r.name);
        if (!name) continue;
        const v = { ...r.per, source: r.source, food: r.food ?? null, read_at: r.at, updated_by: by, updated_at: new Date().toISOString() };
        db.insert(ingredient_values).values({ name, ...v }).onConflictDoUpdate({ target: ingredient_values.name, set: v }).run();
      }
    },
  };
}

/** The dish book as the planner's loop reads and keeps what dishes' portions have in them, with the ingredient table and Flock's
 *  web search the numbers read sums them from, and the catalog's numbers it takes first (catalog-numbers.json). */
export const numbersBook = (db: Db, emit?: Emit, by = "app", search?: WebSearch, log?: (line: string) => void): NumbersBook => ({
  of: (dish) => dishNumbers(db, dish),
  keep: (read) => keepReadNumbers(db, read, by, emit),
  ingredients: { store: ingredientStore(db, by), catalog: catalogNumbers, ...(search ? { search } : {}), ...(log ? { log } : {}) },
});
