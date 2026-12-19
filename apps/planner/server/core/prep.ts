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
/** `from`: where it was heard. "orders" and "request" are inferred, never said: a ready-made prep item in the home's order
 *  history ("orders", items.ts) or one they asked to order or put on the cart ("request", cart.ts). "interview" is only on
 *  habits kept before 18 Dec, when setup still asked a prep question. */
export type PrepHabit = { kind: PrepKind; item?: string | null; value: "home" | "buy"; from: "interview" | "chat" | "sunday" | "reminder" | "orders" | "request"; quote?: string | null; at: string };

/** A habit code inferred from what the home buys, not one the family said. */
export const inferredHabit = (h: Pick<PrepHabit, "from">): boolean => h.from === "orders" || h.from === "request";
const itemKey = (h: Pick<PrepHabit, "kind" | "item">) => `${h.kind}|${norm(h.item ?? "")}`;
/** The habits with `h` in: the same kind and item answered again replaces the old answer (newest wins). What the family said
 *  always wins over an inferred habit (owner, 17 Dec): an inferred one never replaces a said one of the same kind and item; a
 *  said one replaces an inferred one; among inferred ones the newest wins. */
export const withHabit = (habits: readonly PrepHabit[], h: PrepHabit): PrepHabit[] =>
  inferredHabit(h) && habits.some((x) => itemKey(x) === itemKey(h) && !inferredHabit(x)) ? [...habits]
    : [...habits.filter((x) => itemKey(x) !== itemKey(h)), h];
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
  // What they said, whenever said, comes before anything inferred from their orders (owner, 17 Dec).
  const said = (xs: PrepHabit[]) => xs.filter((h) => !inferredHabit(h)), guessed = (xs: PrepHabit[]) => xs.filter(inferredHabit);
  const kindOnly = mine.filter((h) => !h.item);
  return pick(said(named)) ?? pick(said(kindOnly)) ?? pick(guessed(named)) ?? pick(guessed(kindOnly));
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

/** Tonight's home prep as one statement (owner, 17 Dec): the "Tonight: …" pieces joined with commas and "and" into one
 *  sentence, each piece in its own words ("Tonight: soak the rajma for tomorrow's lunch and set the dosa batter to ferment for
 *  tomorrow's breakfast."); a line that is not a "Tonight:" piece (the dough's "make it tomorrow morning, or tonight") stays its
 *  own sentence after it. One piece: the line as it was. */
export function tonightStatement(lines: readonly string[]): string[] {
  const pieces = lines.filter((l) => l.startsWith("Tonight: ")).map((l) => l.slice("Tonight: ".length).replace(/\.$/, ""));
  const rest = lines.filter((l) => !l.startsWith("Tonight: "));
  if (pieces.length <= 1) return [...lines];
  const joined = `${pieces.slice(0, -1).join(", ")} and ${pieces[pieces.length - 1]}`;
  return [`Tonight: ${joined}.`, ...rest];
}

/** The kinds asked about (batter, sprouts) whose habit is only assumed: those among `preps` (the prep said tonight, or in the
 *  Sunday line) with no habit for the dish from any source, said or inferred. */
export function assumedKinds(preps: readonly { dish: string; prep: PrepAhead }[], habits: readonly PrepHabit[]): PrepKind[] {
  const out = new Set<PrepKind>();
  for (const x of preps) {
    const k = KIND_OF_PREP[x.prep];
    if (PREP_RULES[k].default === "ask" && !habitFor(habits, x.prep, x.dish)) out.add(k);
  }
  return (["batter", "sprout"] as PrepKind[]).filter((k) => out.has(k));
}
/** The line under the prep while its habit is only assumed (owner, 17 Dec), naming only those kinds; said every time until they
 *  answer either way. Null with none. */
export function prepClarifyLine(kinds: readonly PrepKind[]): string | null {
  const words = kinds.map((k) => (k === "sprout" ? "sprouts" : k === "batter" ? "batter" : null)).filter((w): w is "sprouts" | "batter" => !!w);
  if (!words.length) return null;
  return words.length === 1 ? `If you buy ${words[0]} ready, tell me and I'll add ${words[0] === "sprouts" ? "them" : "it"} to the cart instead.`
    : `If you buy ${words.join(" or ")} ready, tell me and I'll add them to the cart instead.`;
}
/** How the line under the prep starts: a reply after it about a habit was heard there. */
export const PREP_CLARIFY_START = "If you buy ";

/** A ready-made prep item in what the home buys (an order line's or a cart request's words), as the habit it shows: bought
 *  batter (idli / dosa / uttapam / appam / dhokla batter, "idli dosa batter"), sprouts ("moong sprouts", "sprouted moong"),
 *  marinated meat ("marinated chicken": item the meat), and canned or boiled legumes ("canned chole", "boiled chana", "rajma in brine": a soak, item the legume). Curd is already
 *  bought by default: never inferred. Null for anything else (plain "moong dal" or "rajma" is the dry legume: soaked at home). */
export function boughtPrepHabit(words: string): { kind: PrepKind; item: string | null } | null {
  const w = ` ${norm(words)} `;
  if (/ (idli|dosa|uttapam|appam|dhokla|paniyaram)s? (dosa )?batter /.test(w) || / batter (idli|dosa) /.test(w)) return { kind: "batter", item: null };
  if (/ sprouts? /.test(w) || / sprouted /.test(w)) return /brussels/.test(w) ? null : { kind: "sprout", item: null };
  const meat = / marinated (chicken|mutton|fish|prawns?|paneer|lamb|pork|beef) /.exec(w);
  if (meat) return { kind: "marinate", item: meat[1].replace(/s$/, "") };
  const legume = / (chole|chana|chickpeas?|rajma|kidney beans?|lobia) /.exec(w);
  if (legume && / (canned|tinned|boiled|ready to (eat|cook)|in brine|cooked) /.test(w)) {
    const l = legume[1].replace(/s$/, "");
    return { kind: "soak", item: l === "chickpea" ? "chole" : l === "kidney bean" ? "rajma" : l };
  }
  return null;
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
/** The saved line for a habit, in code's words: "Saved: you buy batter ready.", "Saved: you make sprouts at home.". Logged
 *  only since owner 18 Dec, never said in chat (cycle.ts SAVED_LINE). */
export function prepHabitLine(kind: PrepKind, item: string | null, value: "home" | "buy"): string {
  const what = kind === "marinate" ? `marinated ${item ?? "meat"}` : kind === "soak" ? `${item ?? "beans"} soaked` : item ? `${item} ${KIND_WORDS[kind]}`.replace(/^(\w+) curd$/, "$1") : KIND_WORDS[kind];
  if (value === "buy" && kind === "soak") return `Saved: you use ${item ?? "beans"} ready, no soaking.`;
  return value === "buy" ? `Saved: you buy ${what} ready.` : kind === "soak" ? `Saved: you soak ${item ?? "beans"} at home.` : `Saved: you make ${what} at home.`;
}
