// The work a dish needs ahead (owner, 11 Dec): six kinds, each with a default (done at home, bought ready, or asked) and how
// many evenings ahead it is said, fixed here; and the family's own habit per prep item (home or buy, newest answer wins). A
// dish's prep comes from the dish book, then the catalog, then the plan step's tag (prepBook.ts); this file says what follows
// from it: the 19:00 "Tonight:" line for home prep, the cart item for bought prep, the Sunday line, and the same-day rule.
import { addDays, weekdayLong, weekdayOf } from "../dates";
import { kindOf, norm, prepWhat } from "./catalog";
import { PREPS_AHEAD, type PrepAhead } from "./types";

/** The six kinds as the family and the owner say them. Stored values stay the catalog's (soak_overnight, ferment_overnight). */
export const PREP_KINDS = ["soak", "batter", "sprout", "dough", "marinate", "set_curd"] as const;
export type PrepKind = (typeof PREP_KINDS)[number];
export const KIND_OF_PREP: Record<PrepAhead, PrepKind> = { soak_overnight: "soak", ferment_overnight: "batter", sprout: "sprout", dough: "dough", marinate: "marinate", set_curd: "set_curd" };
export const PREP_OF_KIND: Record<PrepKind, PrepAhead> = { soak: "soak_overnight", batter: "ferment_overnight", sprout: "sprout", dough: "dough", marinate: "marinate", set_curd: "set_curd" };

/** Each kind's default and lead time (owner, 11 Dec). "ask": asked in setup when the family's dishes have it; unset is home,
 *  so the reminder still goes. `nights`: how many evenings before the meal the home step is said (sprouts: two). */
export const PREP_RULES: Record<PrepKind, { default: "home" | "buy" | "ask"; nights: number }> = {
  soak: { default: "home", nights: 1 }, dough: { default: "home", nights: 1 }, marinate: { default: "home", nights: 1 },
  batter: { default: "ask", nights: 1 }, sprout: { default: "ask", nights: 2 }, set_curd: { default: "buy", nights: 1 },
};

/** The family's habit for one prep item: made at home or bought ready, where it was heard and when. `item`: a word narrowing
 *  it ("chicken" for marinated chicken); none for the whole kind. */
export type PrepHabit = { kind: PrepKind; item?: string | null; value: "home" | "buy"; from: "interview" | "chat" | "sunday"; quote?: string | null; at: string };

const itemKey = (h: Pick<PrepHabit, "kind" | "item">) => `${h.kind}|${norm(h.item ?? "")}`;
/** The habits with `h` in: the same kind and item answered again replaces the old answer (newest wins). */
export const withHabit = (habits: readonly PrepHabit[], h: PrepHabit): PrepHabit[] => [...habits.filter((x) => itemKey(x) !== itemKey(h)), h];
/** A prep word as one of the kinds ("ferment", "batter", "soak_overnight"); null for anything else. */
export const prepKindOf = (word: unknown): PrepKind | null => {
  const w = String(word ?? "").trim().toLowerCase().replace(/\s+/g, "_");
  if ((PREP_KINDS as readonly string[]).includes(w)) return w as PrepKind;
  if ((PREPS_AHEAD as readonly string[]).includes(w)) return KIND_OF_PREP[w as PrepAhead];
  return ({ ferment: "batter", sprouts: "sprout", curd: "set_curd", marinade: "marinate" } as Record<string, PrepKind>)[w] ?? null;
};

/** The habit that holds for a dish's prep: one naming an item the dish has (its words, or what is soaked or marinated) first,
 *  else the kind's own; the newest of equals. */
export function habitFor(habits: readonly PrepHabit[], prep: PrepAhead, dish: string): PrepHabit | null {
  const kind = KIND_OF_PREP[prep];
  // The dish's words, the part prepped ("chole" in Chole bhature) and the catalog's main ingredient ("chickpeas"): "canned chole"
  // (soak, item chole) drops the soak of Chole bhature and leaves its dough.
  const words = new Set(norm(`${dish} ${prepItem(dish, prep)} ${prepWhat(dish) ?? ""}`).split(" ").map((w) => w.replace(/s$/, "")));
  const mine = habits.filter((h) => h.kind === kind);
  const named = mine.filter((h) => h.item && norm(h.item).split(" ").every((w) => words.has(w.replace(/s$/, ""))));
  const pick = (xs: PrepHabit[]) => [...xs].sort((a, b) => a.at.localeCompare(b.at)).at(-1) ?? null;
  return pick(named) ?? pick(mine.filter((h) => !h.item));
}
/** Whether a dish's prep is done at home or bought: the family's habit, else the kind's default (an asked kind not answered is home). */
export const prepMode = (habits: readonly PrepHabit[], prep: PrepAhead, dish: string): "home" | "buy" =>
  habitFor(habits, prep, dish)?.value ?? (PREP_RULES[KIND_OF_PREP[prep]].default === "buy" ? "buy" : "home");
/** How many evenings ahead a dish needs work at home: 0 when it needs none or it is bought ready. */
export const nightsAhead = (habits: readonly PrepHabit[], prep: PrepAhead | null, dish: string): number =>
  prep && prepMode(habits, prep, dish) === "home" ? PREP_RULES[KIND_OF_PREP[prep]].nights : 0;

/** A soaked legume named in the dish ("chole" in Chole bhature): said as the family says it. */
const LEGUME = /\b(rajma|chole|chana|lobia|matar|moong|matki|vatana|kadala|karamani|pattani|payaru|kollu)\b/;
const BATTER_KINDS = new Set(["Idli", "Dosa", "Uttapam"]);
/** The word for what the work is on: the legume soaked or sprouted ("rajma", "moong"), the meat marinated ("chicken"), the
 *  dough's bread ("bhatura"), the dish for a batter, "curd". */
export function prepItem(dish: string, prep: PrepAhead): string {
  const d = dish.trim().toLowerCase(), what = prepWhat(dish)?.toLowerCase() ?? null;
  switch (KIND_OF_PREP[prep]) {
    case "soak": return LEGUME.exec(d)?.[1] ?? what?.split(" and ")[0] ?? d;
    case "sprout": return !what || /sprout/.test(what) ? "moong" : what.replace(/^whole /, "");
    case "marinate": return what ?? d;
    case "dough": return /bhatur/.test(d) ? "bhatura" : /kulcha/.test(d) ? "kulcha" : d;
    case "set_curd": return "curd";
    case "batter": return d;
  }
}

const mealWord = (slot: string) => (["breakfast", "lunch", "dinner"].includes(slot.trim().toLowerCase()) ? slot.trim().toLowerCase() : slot.trim());
/** "tomorrow's lunch", or "Saturday's lunch" further ahead. */
export const whenSaid = (date: string, today: string, slot: string) => `${date === addDays(today, 1) ? "tomorrow" : weekdayLong(date)}'s ${mealWord(slot)}`;

/** The 19:00 line for a dish made at home (owner, 11 Dec): said `nights` evenings before its meal on `date`. */
export function prepTonightLine(dish: string, prep: PrepAhead, slot: string, date: string, today: string): string {
  const d = dish.trim(), low = d.toLowerCase(), item = prepItem(dish, prep), when = whenSaid(date, today, slot);
  const named = item !== low ? ` (${d})` : "";
  switch (KIND_OF_PREP[prep]) {
    case "soak": return `Tonight: soak the ${item} for ${when}${named}.`;
    case "sprout": return `Tonight: soak the ${item} for ${weekdayLong(date)}'s sprouts${/sprout/i.test(d) ? "" : ` (${d})`}.`;
    case "batter": return `Tonight: set the ${low} batter to ferment for ${when}.`;
    case "dough": return `${item.charAt(0).toUpperCase()}${item.slice(1)} dough: make it tomorrow morning, or tonight.`;
    case "marinate": return `Tonight: marinate the ${item} for ${when}${named}.`;
    case "set_curd": return `Tonight: set the curd for ${when}${named}.`;
  }
}

/** What a bought prep is on the cart as (owner, 11 Dec: it joins the cart like any item the meal needs): "Idli dosa batter",
 *  "Moong sprouts", "Curd", "Marinated chicken". Null for a soak (bought ready means cooked or canned: nothing to buy ahead). */
export function boughtItem(dish: string, prep: PrepAhead): string | null {
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const item = prepItem(dish, prep);
  switch (KIND_OF_PREP[prep]) {
    case "soak": return null;
    // A dish named just by its kind ("Dosa", "Idli") is that kind too (run 2, 11 Dec: "Dosa" was asked as "Dosa batter" beside
    // Idli's "Idli dosa batter", one batter twice).
    case "batter": { const k = kindOf(dish) ?? [...BATTER_KINDS].find((b) => b.toLowerCase() === dish.trim().toLowerCase()) ?? null; return k && BATTER_KINDS.has(k) ? "Idli dosa batter" : `${cap(k?.toLowerCase() ?? dish.trim().toLowerCase())} batter`; }
    case "sprout": return `${cap(item)} sprouts`;
    case "dough": return `${cap(item)} dough`;
    case "marinate": return `Marinated ${item}`;
    case "set_curd": return "Curd";
  }
}

const SHORT_DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Evenings in short, in order: three or more in a row as a span ("Sun–Fri"), else listed ("Mon, Wed, Sat"). */
function eveningsText(dates: readonly string[]): string {
  const d = [...new Set(dates)].sort(), day = (x: string) => SHORT_DAY[new Date(`${x}T12:00:00Z`).getUTCDay()];
  const run = d.length >= 3 && d.every((x, i) => i === 0 || addDays(d[i - 1], 1) === x);
  return run ? `${day(d[0])}–${day(d[d.length - 1])}` : d.map(day).join(", ");
}

/** The Sunday line (owner, 11 Dec): next week's prep the family does at home, one entry per task with the evenings it is done,
 *  from `today` on (owner, 11 Dec: by evening it ran to a line per night): "Night-before prep: soak moong for sprouts Sun–Fri ·
 *  marinate chicken Mon, Wed, Sat · bhatura dough Tue, Thu, Sat · soak rajma Fri". Null with none. */
export function weekPrepLine(meals: readonly { date: string; dishes: readonly { name: string; prep: readonly PrepAhead[] }[] }[], habits: readonly PrepHabit[], today: string): string | null {
  const byTask = new Map<string, string[]>();
  for (const m of meals) for (const x of m.dishes.flatMap((d) => d.prep.map((prep) => ({ name: d.name, prep })))) {
    const n = nightsAhead(habits, x.prep, x.name);
    if (!n || !x.prep) continue;
    const evening = addDays(m.date, -n);
    if (evening < today) continue;
    const item = prepItem(x.name, x.prep);
    const task = (() => {
      switch (KIND_OF_PREP[x.prep]) {
        case "soak": return `soak ${item}`;
        case "sprout": return `soak ${item} for sprouts`;
        case "batter": return `${item} batter`;
        case "dough": return `${item} dough`;
        case "marinate": return `marinate ${item}`;
        case "set_curd": return "set curd";
      }
    })();
    byTask.set(task, [...(byTask.get(task) ?? []), evening]);
  }
  if (!byTask.size) return null;
  const first = (xs: string[]) => [...xs].sort()[0];
  return `${PREP_LINE_START} ${[...byTask].sort((a, b) => first(a[1]).localeCompare(first(b[1])) || a[0].localeCompare(b[0])).map(([task, evenings]) => `${task} ${eveningsText(evenings)}`).join(" · ")}`;
}

/** How the Sunday line starts: a reply after it about a habit was heard there. */
export const PREP_LINE_START = "Night-before prep:";

const KIND_WORDS: Record<PrepKind, string> = { soak: "soaking", batter: "batter", sprout: "sprouts", dough: "dough", marinate: "marinated meat", set_curd: "curd" };
/** The saved line for a habit, in code's words: "Saved: you buy batter ready.", "Saved: you make sprouts at home.". */
export function prepHabitLine(kind: PrepKind, item: string | null, value: "home" | "buy"): string {
  const what = kind === "marinate" ? `marinated ${item ?? "meat"}` : kind === "soak" ? `${item ?? "beans"} soaked` : item ? `${item} ${KIND_WORDS[kind]}`.replace(/^(\w+) curd$/, "$1") : KIND_WORDS[kind];
  if (value === "buy" && kind === "soak") return `Saved: you use ${item ?? "beans"} ready, no soaking.`;
  return value === "buy" ? `Saved: you buy ${what} ready.` : kind === "soak" ? `Saved: you soak ${item ?? "beans"} at home.` : `Saved: you make ${what} at home.`;
}
