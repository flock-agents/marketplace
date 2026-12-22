// The dish book: a dish's video and how it went, kept by its name across weeks on its library rows (set_dish_video, and the
// ratings the planner reads from what the family tells it), and where both show up: the week the Week page reads, the reminder's and the Sunday's text, and the
// evening's one question about today's food. Today is Monday 23 Nov 2026, 19:00.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { addOption, bookFor, bookView, dishNotes, dishNumbers, dueOptions, ingredientStore, keepFoundDishes, keepReadNumbers, libraryNames, listOptions, numbersBook, OPTION_GAP_DAYS, rateDishes, removeOption, setFamilyNumbers } from "./dishBook";
import { catalogNumbers } from "./core/catalog";
import { staleNumbers } from "./core/nutrition";
import { REMINDER_PROMPT } from "./routines/reminders";

const MON = "2026-11-23", TUE = "2026-11-24", NEXT_MON = "2026-11-30";
const RAJMA_VIDEO = "https://www.youtube.com/watch?v=abc123XYZ";
const REEL = "https://www.instagram.com/reel/Cxyz123/";

const dish = (name: string, item = name) => ({ name, for: ["everyone"], ingredients: [{ item, amount: 200, unit: "g" }] });
const meal = (date: string, slot: string, ...names: string[]) => ({ date, slot, dishes: names.map((n) => dish(n)) });

const start = async (hour = 19, day = 23) => {
  const k = await boot({ now: () => new Date(2026, 10, day, hour) });
  return k;
};
/** Dishes the family has had: planned the week before, at lunch, so the book knows them. */
const known = (k: Awaited<ReturnType<typeof start>>, ...names: string[]) => k.plan([meal("2026-11-16", "Lunch", ...names)]);
type K = Awaited<ReturnType<typeof start>>;
type Said = { dish: string; rating?: "good" | "okay" | "didnt_work"; note?: string; again?: boolean };
/** Ratings as the read gives them from the family's words, kept on `date` (today unless given) of the test's clock. */
const rate = (k: K, ratings: Said[], date: string | null = null, today = MON) =>
  rateDishes(k.kit.db, k.kit.emitChange, ratings.map((r) => ({ dish: r.dish, date, rating: r.rating ?? null, note: r.note ?? null, again: r.again ?? null })), today, "test", () => {});
const getDish = (k: K, dish: string) => bookView(bookFor(k.kit.db, dish), dish);
const weekOf = async (k: Awaited<ReturnType<typeof start>>, monday: string) => (await k.owner("GET", `/api/weeks/${monday}`)).body;
const dishIn = (week: any, date: string, slot: string, name: string) =>
  week.days.find((d: any) => d.date === date).meals.find((m: any) => m.slot === slot).dishes.find((d: any) => d.name === name);

describe("a dish's video", () => {
  it("belongs to the dish: attached once, it shows every week the dish is planned, with no call again", async () => {
    const k = await start();
    k.plan([meal(MON, "Lunch", "Rajma chawal")]);
    const r = await k.op("set_dish_video", { dish: "rajma chawal", url: RAJMA_VIDEO, title: "Punjabi rajma" });
    expect(r.dish).toMatchObject({ name: "Rajma chawal", video: { url: RAJMA_VIDEO, title: "Punjabi rajma", thumbnail: "https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg" } });
    expect(dishIn(await weekOf(k, MON), MON, "Lunch", "Rajma chawal").video).toEqual({ url: RAJMA_VIDEO, title: "Punjabi rajma", thumbnail: "https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg" });
    // Planned again the next week, under other capitals: the video is there.
    k.plan([meal(NEXT_MON, "Dinner", "Rajma Chawal")]);
    expect(dishIn(await weekOf(k, NEXT_MON), NEXT_MON, "Dinner", "Rajma Chawal").video.url).toBe(RAJMA_VIDEO);
    // get_dish reads it.
    expect(getDish(k, "Rajma chawal").video!.url).toBe(RAJMA_VIDEO);
    // Kept on the dish's library row, made at the slot it was planned at; only a link, no file.
    expect(k.rows("library").map((r) => [r.key, r.slot, r.origin, r.video_url])).toEqual([["rajma chawal", "Lunch", "family_added", RAJMA_VIDEO]]);
  });

  it("a reel the family saved for a dish (by dish_id) is its video; another video takes its place; remove takes it away", async () => {
    const k = await start();
    k.plan([meal(MON, "Dinner", "Paneer tikka")]);
    const r = await k.op("set_dish_video", { dish_id: k.rows("slot_dishes")[0].id, url: REEL, thumbnail: "https://cdn.instagram.com/thumb.jpg" });
    expect(r.dish.video).toEqual({ url: REEL, title: null, thumbnail: "https://cdn.instagram.com/thumb.jpg" });
    await k.op("set_dish_video", { dish: "Paneer tikka", url: RAJMA_VIDEO });
    expect(getDish(k, "paneer tikka").video).toEqual({ url: RAJMA_VIDEO, title: null, thumbnail: "https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg" });
    expect((await k.op("set_dish_video", { dish: "Paneer tikka", remove: true })).dish.video).toBeNull();
    expect(dishIn(await weekOf(k, MON), MON, "Dinner", "Paneer tikka").video).toBeNull();
    expect((await k.op("set_dish_video", { dish: "Paneer tikka", remove: true })).status).toBe(404);
  });

  it("refuses anything but a link, and a dish it cannot name", async () => {
    const k = await start();
    expect((await k.op("set_dish_video", { dish: "Rajma", url: "rajma.mp4" })).error).toContain("url must be a link");
    expect((await k.op("set_dish_video", { dish: "Rajma", url: RAJMA_VIDEO, thumbnail: "data:image/png;base64,xx" })).error).toContain("thumbnail must be a link");
    expect((await k.op("set_dish_video", { dish_id: "nope", url: RAJMA_VIDEO })).error).toContain("no planned dish");
    expect((await k.op("set_dish_video", { url: RAJMA_VIDEO })).error).toContain("dish");
    // A dish the family never had and the library does not know has no row to keep a video on.
    expect((await k.op("set_dish_video", { dish: "Rajma", url: RAJMA_VIDEO })).error).toBe("Rajma is not one of the family's dishes and was never planned: nothing is kept. Send the link in your reply; never change the plan to keep a video");
    expect(getDish(k, "never heard of it")).toEqual({ name: "never heard of it", video: null, rating: null, note: null, rated_on: null, said_by: null, history: [] });
  });
});

describe("how a dish went", () => {
  it("keeps the latest rating with its note and date, and a short history, newest first", async () => {
    const k = await start();
    known(k, "Bhindi", "Dal tadka");
    rate(k, [{ dish: "Bhindi", rating: "didnt_work", note: "too oily" }, { dish: "Dal tadka", rating: "good" }]);
    expect(["Bhindi", "Dal tadka"].map((d) => { const x = getDish(k, d); return [x.name, x.rating, x.note, x.rated_on]; }))
      .toEqual([["Bhindi", "didnt_work", "too oily", MON], ["Dal tadka", "good", null, MON]]);
    // A later day's rating is the latest; one for an earlier day joins the history without taking its place.
    const k2 = await start(19, 25);
    known(k2, "Bhindi");
    rate(k2, [{ dish: "Bhindi", rating: "okay", note: "better" }], MON, "2026-11-25");
    rate(k2, [{ dish: "Bhindi", rating: "didnt_work", note: "burnt" }], "2026-11-20", "2026-11-25");
    const got = getDish(k2, "bhindi");
    expect([got.rating, got.note, got.rated_on]).toEqual(["okay", "better", MON]);
    expect(got.history.map((h) => h.date)).toEqual([MON, "2026-11-20"]);
  });

  it("the same day's answer is replaced; at most 5 are kept; a day still to come is kept as today", async () => {
    const k = await start(19, 30);
    known(k, "Poha");
    rate(k, [{ dish: "Poha", rating: "good" }], MON, "2026-11-30");
    rate(k, [{ dish: "Poha", rating: "okay", note: "a bit dry" }], MON, "2026-11-30");
    expect(getDish(k, "Poha").history).toEqual([{ rating: "okay", note: "a bit dry", date: MON, by: null }]);
    for (const day of [24, 25, 26, 27, 28, 29]) rate(k, [{ dish: "Poha", rating: "good" }], `2026-11-${day}`, "2026-11-30");
    expect(getDish(k, "Poha").history.map((x) => x.date)).toEqual(["2026-11-29", "2026-11-28", "2026-11-27", "2026-11-26", "2026-11-25"]);
    rate(k, [{ dish: "Poha", rating: "good" }], "2026-12-05", "2026-11-30");
    expect(getDish(k, "Poha").rated_on).toBe("2026-11-30");
  });

  it("the next time the dish is planned, its note shows with it; not on the day it was rated", async () => {
    const k = await start();
    k.plan([meal(MON, "Lunch", "Bhindi")]);
    rate(k, [{ dish: "Bhindi", rating: "didnt_work", note: "too oily" }]);
    k.plan([meal(NEXT_MON, "Lunch", "Bhindi")]);
    expect(dishIn(await weekOf(k, MON), MON, "Lunch", "Bhindi").last_time).toBeNull();
    expect(dishIn(await weekOf(k, NEXT_MON), NEXT_MON, "Lunch", "Bhindi").last_time).toEqual({ rating: "didnt_work", note: "too oily", date: MON, by: null });
  });
});

describe("the messages", () => {
  /** Monday: lunch at home (dal, bhindi, roti), dinner ordered in. Tuesday: lunch of rajma chawal and bhindi. */
  const planned = async (k: Awaited<ReturnType<typeof start>>, monday: Parameters<typeof k.plan>[0] = [meal(MON, "Lunch", "Dal", "Bhindi", "Roti"), { date: MON, slot: "Dinner", ordered_in: true }]) => {
    k.plan([...monday, meal(TUE, "Lunch", "Rajma chawal", "Jeera aloo")]);
  };

  // A plan is a suggestion (spec §1, §5.7): no reminder asks how the day's food went or whether the plan was cooked. The
  // family's own word about a dish is still kept (through tell), and shows next time.
  it("no message asks how today's food went: the morning and the evening prep say nothing about what was cooked", async () => {
    const k = await start();
    await planned(k);
    const r = await k.op("get_reminder", { which: "morning" });
    expect(r.rate_today).toBeUndefined();
    for (const said of ["How was", "did you", "Did you"]) expect(r.messages.join("\n\n")).not.toContain(said);
    for (const which of ["morning", "prep"] as const) expect(REMINDER_PROMPT(which)).not.toContain("how today's food went");
    expect((await k.op("get_reminder", { which: "prep" })).messages.join("\n\n")).not.toContain("How was");
    // A day with only today's home food and nothing else to say: nothing to send.
    const k3 = await start();
    k3.plan([meal(MON, "Lunch", "Dal")]);
    expect((await k3.op("get_reminder", { which: "morning" })).empty).toBe(true);
  });

  it("the cook's message carries last time's note and the dish's video for the day's dishes", async () => {
    const k = await start();
    known(k, "Rajma chawal", "Jeera aloo");
    rate(k, [{ dish: "Rajma chawal", rating: "okay", note: "too salty" }, { dish: "Jeera aloo", rating: "good" }], "2026-11-20");
    await k.op("set_dish_video", { dish: "Rajma chawal", url: RAJMA_VIDEO });
    await planned(k);
    const r = await k.op("get_reminder", { which: "morning" });
    const plan = r.messages[0].split("\n");
    expect(plan[0]).toBe("Tomorrow's meal plan:");
    expect(plan[1]).toMatch(/^[A-Z][a-z]+: Rajma chawal, Jeera aloo$/);
    // The night-before line is the evening prep message's (owner, 18 Dec): the morning plan is followed by what the cook
    // should know about a dish.
    expect(plan[2]).toBe(`Rajma chawal, last time: too salty. Video: ${RAJMA_VIDEO}`);
    expect(r.messages[0]).not.toContain("Jeera aloo, last time");
  });


});

// Options (spec part 6, family-b 8 Dec): "Add this rice for Saturday lunch option" puts the dish on the family's dish list for
// that meal and day, at most once every OPTION_GAP_DAYS unless they say how often; the planner rotates it in.
describe("options on the dish list", () => {
  const SAT1 = "2026-12-12", SAT2 = "2026-12-19", SAT3 = "2026-12-26";
  const MANISH_SAID = "Add this rice for Saturday lunch option";
  const satti = { dish: "Egg Satti Soru", meal: "Lunch", weekdays: ["Sat"], everyDays: null, said: MANISH_SAID };
  const eaten = (date: string, meal: string, ...dishes: string[]) => ({ date, meal, status: "cook" as const, dishes, plates: [{ who: "self", dishes }], cook: null, note: null });

  it("an option is a library row: every 14 days by default, its days, the family's own words", async () => {
    const k = await start();
    const row = addOption(k.kit.db, satti, "Manish");
    expect(row).toMatchObject({ name: "Egg Satti Soru", slot: "Lunch", frequency: `every:${OPTION_GAP_DAYS}d`, said: MANISH_SAID });
    expect(OPTION_GAP_DAYS).toBe(14);
    expect(JSON.parse(row.days!)).toEqual(["Sat"]);
    // Said again, with how often: the same row, not a second one.
    const again = addOption(k.kit.db, { ...satti, everyDays: 21, said: "once in three weeks" }, "Manish");
    expect(again.id).toBe(row.id);
    expect(again.frequency).toBe("every:21d");
  });

  it("dueOptions rotation: eaten on 12 Dec, not due on the 19th, due on the 26th", async () => {
    const k = await start();
    addOption(k.kit.db, satti, "Manish");
    const history = [eaten(SAT1, "Lunch", "Egg Satti Soru", "Moong dal")];
    expect(dueOptions(k.kit.db, SAT1, "Lunch", [])).toEqual(["Egg Satti Soru"]);
    expect(dueOptions(k.kit.db, SAT2, "Lunch", history)).toEqual([]);
    expect(dueOptions(k.kit.db, SAT3, "Lunch", history)).toEqual(["Egg Satti Soru"]);
    // Only its meal and its weekday.
    expect(dueOptions(k.kit.db, SAT3, "Dinner", history)).toEqual([]);
    expect(dueOptions(k.kit.db, "2026-12-25", "Lunch", history)).toEqual([]);
  });

  it("an option due on a day eaten out waits: never on another day, due the next Saturday", async () => {
    const k = await start();
    addOption(k.kit.db, satti, "Manish");
    // Saturday 12 Dec lunch was eaten out: the option was not had.
    const history = [{ date: SAT1, meal: "Lunch", status: "eat_out" as const, dishes: [], plates: [], cook: null, note: null }];
    for (const day of ["2026-12-13", "2026-12-14", "2026-12-18"]) expect(dueOptions(k.kit.db, day, "Lunch", history)).toEqual([]);
    expect(dueOptions(k.kit.db, SAT2, "Lunch", history)).toEqual(["Egg Satti Soru"]);
  });

  it("a dish rated, never made an option, is no option", async () => {
    const k = await start();
    known(k, "Rajma chawal");
    expect(dueOptions(k.kit.db, "2026-11-30", "Lunch", [])).toEqual([]);
  });

  it("removeOption takes a dish off the options (its row, video and ratings stay); listOptions lists only options", async () => {
    const k = await start();
    known(k, "Rajma chawal");
    addOption(k.kit.db, satti, "Manish");
    expect(listOptions(k.kit.db).map((r) => r.name)).toEqual(["Egg Satti Soru"]);
    expect(removeOption(k.kit.db, "egg satti soru", "Manish", "Dinner")).toBe(false);
    expect(removeOption(k.kit.db, "egg satti soru", "Manish", "Lunch")).toBe(true);
    expect(listOptions(k.kit.db)).toEqual([]);
    expect(dueOptions(k.kit.db, SAT1, "Lunch", [])).toEqual([]);
    expect(bookFor(k.kit.db, "Egg Satti Soru")?.name).toBe("Egg Satti Soru");
    expect(removeOption(k.kit.db, "egg satti soru", "Manish")).toBe(false);
  });
});

describe("dish numbers on the dish book", () => {
  const per = (protein_g: number) => ({ kcal: 150, protein_g, carbs_g: 20, fat_g: 4, fibre_g: 3 });
  const read = (dish: string, protein_g: number, unit: "katori" | "piece" = "katori") => ({ dish, meal: "Lunch", unit, per: per(protein_g) });

  it("keepReadNumbers stores and dishNumbers reads back; a row kept with an old kind reads the same (round 6)", async () => {
    const k = await start();
    const { library } = await import("./db/schema");
    k.kit.db.insert(library).values({ key: "nani's paratha", slot: "Breakfast", name: "Nani's paratha", origin: "family_added", contains: "[]", contains_read: "[]", updated_by: "app",
      nutrition: JSON.stringify({ kind: "bread", unit: "piece", per: per(5), from: "model" }) }).run();
    expect(dishNumbers(k.kit.db, "Nani's paratha")).toEqual({ unit: "piece", per: per(5), from: "model" });
    expect(dishNumbers(k.kit.db, "Nani's dal")).toBeNull();
    keepReadNumbers(k.kit.db, [read("Nani's dal", 9)], "test", k.kit.emitChange);
    expect(dishNumbers(k.kit.db, "Nani's dal")).toEqual({ unit: "katori", per: per(9), from: "model" });
  });

  it("a catalog dish with no row in the book reads the catalog's numbers, by its name or, a bare kind name, its kind's dish (live run 5)", async () => {
    const k = await start();
    const { catalogNumbers } = await import("./core/catalog");
    for (const [dish, as] of [["Adai", "Adai"], ["tomato chutney", "Tomato chutney"], ["Dosa", "Plain dosa"], ["Poha", "Kanda poha"]]) {
      const c = catalogNumbers(as)!;
      expect(c).not.toBeNull();
      expect(dishNumbers(k.kit.db, dish)).toEqual({ unit: c.unit, per: c.per, from: "model", ingredients: c.ingredients, catalogOnly: true });
    }
    expect(dishNumbers(k.kit.db, "Nani's dal")).toBeNull();
  });

  it("a dish read from ingredients keeps its grams with its numbers, and writes over an older whole-dish guess (owner, 16 Dec)", async () => {
    const k = await start();
    keepReadNumbers(k.kit.db, [read("Nani's dal", 9)], "test");
    expect(staleNumbers(dishNumbers(k.kit.db, "Nani's dal"))).toBe(true);
    const ingredients = [{ name: "Pigeon peas", grams: 30, source: "usda:172436" }, { name: "Ghee", grams: 3, source: "usda:171314" }];
    keepReadNumbers(k.kit.db, [{ ...read("Nani's dal", 7), ingredients }], "test");
    expect(dishNumbers(k.kit.db, "Nani's dal")).toEqual({ unit: "katori", per: per(7), from: "model", ingredients });
    expect(staleNumbers(dishNumbers(k.kit.db, "Nani's dal"))).toBe(false);
  });

  it("an older whole-dish guess of a dish the catalog knows reads as the catalog's numbers; the family's numbers, and numbers read from ingredients, stay (owner, 16 Dec)", async () => {
    const k = await start();
    const c = catalogNumbers("Toor dal")!;
    keepReadNumbers(k.kit.db, [read("Toor dal", 9)], "test");
    expect(dishNumbers(k.kit.db, "Toor dal")).toEqual({ unit: c.unit, per: c.per, from: "model", ingredients: c.ingredients });
    expect(staleNumbers(dishNumbers(k.kit.db, "Toor dal"))).toBe(false);
    const ingredients = [{ name: "Pigeon peas", grams: 30, source: "usda:172436" }];
    keepReadNumbers(k.kit.db, [{ ...read("Rajma", 7), ingredients }], "test");
    expect(dishNumbers(k.kit.db, "Rajma")).toEqual({ unit: "katori", per: per(7), from: "model", ingredients });
    setFamilyNumbers(k.kit.db, { dish: "Dal tadka", meal: "Lunch", numbers: per(11), unit: "katori" }, "test");
    expect(dishNumbers(k.kit.db, "Dal tadka")).toEqual({ unit: "katori", per: per(11), from: "family" });
  });

  it("the ingredient table keeps each ingredient once by its normalised name, with its source and when (server only)", async () => {
    const k = await start();
    const store = ingredientStore(k.kit.db);
    expect(store.get(["Semolina"]).size).toBe(0);
    store.put([{ name: "Semolina ", per: { kcal: 360, protein_g: 12.7, carbs_g: 72.8, fat_g: 1.1, fibre_g: 3.9 }, source: "usda:168933", food: "Semolina, unenriched", at: "2026-12-16T10:00:00.000Z" }]);
    store.put([{ name: "semolina", per: { kcal: 361, protein_g: 12.7, carbs_g: 72.8, fat_g: 1.1, fibre_g: 3.9 }, source: "usda:168933", food: "Semolina, unenriched", at: "2026-12-16T11:00:00.000Z" }]);
    expect([...store.get(["SEMOLINA", "ghee"]).values()]).toEqual([{ name: "semolina", per: { kcal: 361, protein_g: 12.7, carbs_g: 72.8, fat_g: 1.1, fibre_g: 3.9 }, source: "usda:168933", food: "Semolina, unenriched", at: "2026-12-16T11:00:00.000Z" }]);
    expect(k.rows("ingredient_values")).toHaveLength(1);
    expect((await k.owner("GET", "/api/_data/ingredient_values")).status).not.toBe(200);
  });

  it("the planner's numbers book reads a catalog dish's numbers from the catalog first (owner, 16 Dec)", () => {
    expect(numbersBook({} as never).ingredients!.catalog).toBe(catalogNumbers);
  });

  it("a dish the planner made up is not the family's until they keep it (owner, 15 Dec)", async () => {
    const k = await start();
    keepReadNumbers(k.kit.db, [read("Soy paneer dosa", 20)], "test", k.kit.emitChange);
    expect(dishNumbers(k.kit.db, "Soy paneer dosa")).not.toBeNull();
    expect(libraryNames(k.kit.db)).not.toContain("Soy paneer dosa");
    rate(k, [{ dish: "Soy paneer dosa", rating: "good" }], MON);
    expect(libraryNames(k.kit.db)).toContain("Soy paneer dosa");
  });

  it("family numbers survive a later model read", async () => {
    const k = await start();
    keepReadNumbers(k.kit.db, [read("Toor dal", 7)], "test");
    setFamilyNumbers(k.kit.db, { dish: "Toor dal", numbers: per(14) }, "test");
    keepReadNumbers(k.kit.db, [read("Toor dal", 9)], "test");
    expect(dishNumbers(k.kit.db, "Toor dal")).toMatchObject({ unit: "katori", per: per(14), from: "family" });
  });

  it("setFamilyNumbers needs a unit when the dish has no numbers, and does nothing without them", async () => {
    const k = await start();
    expect(setFamilyNumbers(k.kit.db, { dish: "Nani's dal", meal: "Lunch", numbers: per(14) }, "test")).toBeNull();
    expect(dishNumbers(k.kit.db, "Nani's dal")).toBeNull();
    setFamilyNumbers(k.kit.db, { dish: "Nani's dal", meal: "Lunch", numbers: per(14), unit: "katori" }, "test");
    expect(dishNumbers(k.kit.db, "Nani's dal")).toMatchObject({ unit: "katori", from: "family" });
  });

  it("setFamilyNumbers on a dish with no row: none without a meal; with one, a library row is added and its writes are emitted", async () => {
    const k = await start();
    const seen: [string, string, string, string][] = [];
    const emit = (table: string, id: string, op: "insert" | "update" | "delete", by: string) => { seen.push([table, id, op, by]); };
    expect(setFamilyNumbers(k.kit.db, { dish: "Pesarattu", numbers: per(14), unit: "piece" }, "test", emit)).toBeNull();
    expect(seen).toEqual([]);
    expect(setFamilyNumbers(k.kit.db, { dish: "Pesarattu", meal: "Breakfast", numbers: per(14), unit: "piece" }, "test", emit))
      .toEqual({ unit: "piece", per: per(14), from: "family" });
    expect(dishNumbers(k.kit.db, "Pesarattu")).toMatchObject({ unit: "piece", from: "family" });
    expect(seen.map(([table, , op]) => `${table} ${op}`)).toContain("library insert");
    expect(seen.every(([, , , by]) => by === "test")).toBe(true);
  });

  it("catalog dishes get numbers too", async () => {
    const k = await start();
    keepReadNumbers(k.kit.db, [read("Phulka", 3, "bread", "piece")], "test");
    expect(dishNumbers(k.kit.db, "Phulka")).not.toBeNull();
  });
});

// 5.8.0-beta.9 (owner, 22 Dec): nothing finds dishes any more. Rows found dishes left in an older home (5.8.0-beta.5 to beta.8) still
// read: one never taken up stays out of the family's dishes, one they said yes to is theirs like any row, and neither breaks a read.
describe("found dishes left by an older version", () => {
  it("a suggestion never taken up is not the family's; one taken up is theirs; the dish notes read both", async () => {
    const k = await start();
    const { library } = await import("./db/schema");
    k.kit.db.insert(library).values({ key: "moong dal chilla", slot: "Breakfast", name: "Moong dal chilla", origin: "planner_suggested", suggested: 1, untried: 1, contains: "[]", contains_read: "[]", updated_by: "app" }).run();
    k.kit.db.insert(library).values({ key: "ragi dosa", slot: "Breakfast", name: "Ragi dosa", origin: "suggestion_kept", suggested: 0, contains: "[]", contains_read: "[]", updated_by: "app" }).run();
    expect(libraryNames(k.kit.db)).not.toContain("Moong dal chilla");
    expect(libraryNames(k.kit.db)).toContain("Ragi dosa");
    expect(dishNotes(k.kit.db)).toEqual([]);
  });
});

// search_meal_options keep (owner, 22 Dec): a found dish the family said yes to is theirs at once, with its numbers and ingredients
// (never stale, so never read again); a dish the book has already keeps its row and numbers.
describe("found dishes kept on a yes", () => {
  it("theirs with their numbers; a dish the book has keeps its row", async () => {
    const k = await start();
    addOption(k.kit.db, { dish: "Dal rice", meal: "Lunch", weekdays: [], everyDays: null, said: "dal rice sometimes" }, "test");
    const per = { kcal: 120, protein_g: 8, carbs_g: 15, fat_g: 3, fibre_g: 2 };
    const kept = keepFoundDishes(k.kit.db, [{ dish: "Moong dal chilla", meal: "Breakfast", unit: "piece", per, contains: ["moong dal"], ingredients: [{ name: "moong dal", grams: 30 }] },
      { dish: "Dal rice", meal: "Lunch", unit: "big bowl", per, contains: [] }], "app", k.kit.emitChange);
    expect(kept).toEqual(["Moong dal chilla", "Dal rice"]);
    const n = dishNumbers(k.kit.db, "Moong dal chilla")!;
    expect(n).toMatchObject({ unit: "piece", per, from: "model", ingredients: [{ name: "moong dal", grams: 30 }] });
    expect(staleNumbers(n)).toBe(false);
    expect(libraryNames(k.kit.db)).toContain("Moong dal chilla");
    expect(libraryNames(k.kit.db).filter((x) => x === "Dal rice")).toHaveLength(1);
  });
});
