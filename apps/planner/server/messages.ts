// The messages the app writes for its agent to send, word for word: the order going out and the two daily reminders; and what
// a recipe's link says about itself (where it is from, its thumbnail). Text in, text out: nothing
// here reads the database, and nothing imported here is server-only, so the pages can use it too.
import { appName, SKIP_WORDS } from "./db/constants";
import { dishKey, dishText, lastTimeText } from "./dishText";
import type { MealView } from "./meals";

export { dishText } from "./dishText";
export { clockText } from "./dates";

export type OrderLineText = { item: string; name_on_app?: string | null; qty?: number | null; price?: number | null };

const SHOWN_LINES = 8;
/** Rupees as the app's pages write them (the component library's formatINR): whole, digits grouped the Indian way. The
 *  library is the pages' own, not the server's, so the same format is written here. */
const rupees = (n: number): string => `₹${new Intl.NumberFormat("en-IN").format(Math.round(n))}`;
/** The lines' total, or null when there are none or any has no price. */
const totalOf = (lines: OrderLineText[]): number | null =>
  lines.length && lines.every((l) => l.price != null) ? lines.reduce((sum, l) => sum + (l.qty ?? 1) * l.price!, 0) : null;

/** What the agent says just before an order is placed: "Ordering this now: Aashirvaad Atta 5 kg, Amul Taaza 500 ml ×4,
 *  ~₹405 on Zepto". The estimate adds up every line, and is left out when any line has no price (a part total would read
 *  as the whole). */
export function orderingNowText(o: { app: string; app_name?: string; lines: OrderLineText[] }): string {
  const qty = (l: OrderLineText) => l.qty ?? 1;
  const names = o.lines.slice(0, SHOWN_LINES).map((l) => `${l.name_on_app ?? l.item}${qty(l) > 1 ? ` ×${qty(l)}` : ""}`);
  const more = o.lines.length - names.length;
  const sum = totalOf(o.lines);
  const total = sum == null ? "" : `, ~${rupees(sum)}`;
  return `Ordering this now: ${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}${total} on ${appName(o.app, o.app_name)}`;
}

// ── The reminder (reminder.ts builds it) ──

/** "a", "a and b", "a, b and c". */
export const andList = (xs: string[]): string => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Tomorrow's cart on one shop, as the shopping message says it: the items, and about what they cost (only on a shop whose
 *  cart is copied in the evening, Zepto and Instamart; null when a line has no price, or on a shop priced only at checkout). */
/** `items`: what tonight put on the cart; `before`: what was on it already (kept until ordered). `total`: the whole cart's. */
export type TomorrowCart = { app: string; app_name?: string; items: string[]; before?: string[]; total: number | null };
/** What a reminder's messages are made of (reminder.ts Reminder). `tomorrow`: tomorrow's cart, per shop (the evening's only);
 *  `carts` holds the lines of the carts it ordered. */
export type ReminderText = { which: "afternoon" | "evening"; meals: MealView[]; added: { item: string }[];
  cart_items: string[]; tomorrow: TomorrowCart[]; delivery_gap: { app: string; rupees: number } | null;
  ordered: { order_id: string; app: string; app_name?: string }[]; carts: { order_id: string; lines: OrderLineText[] }[]; empty: boolean;
  /** The evening's prep lines for what is done at home, each at its own lead (core/prep.ts prepTonightLine; sprouts two
   *  evenings ahead). Given, they stand in for prepLines of tomorrow's meals. */
  prep?: string[] };


type ExtraDish = { name: string; video?: { url: string } | null; last_time?: Parameters<typeof lastTimeText>[0] };
/** What the cook should know about the meals' dishes, a line each, only for a dish with something to say: how it went last time
 *  ("Bhindi, last time: too oily") and its video's link ("Rajma chawal video: https://…"). Each dish once. */
export function dishExtras(meals: { ordered_in?: boolean; dishes: ExtraDish[] }[]): string[] {
  const out: string[] = [], seen = new Set<string>();
  for (const m of meals) for (const d of m.ordered_in ? [] : m.dishes) {
    if (seen.has(dishKey(d.name))) continue;
    seen.add(dishKey(d.name));
    const note = lastTimeText(d.last_time), url = d.video?.url;
    if (note && url) out.push(`${capital(d.name)}, last time: ${note}. Video: ${url}`);
    else if (note) out.push(`${capital(d.name)}, last time: ${note}`);
    else if (url) out.push(`${capital(d.name)} video: ${url}`);
  }
  return out;
}


/** The night-before line for one dish of tomorrow (owner, 11 Dec: "if the meal plan has dishes that need soaking, then the
 *  reminder needs to send it before"): "Tonight: soak the rajma for tomorrow's lunch.". Null for a dish that needs nothing. */
export function prepLine(dish: string, prep: string | null | undefined, slot: string, what?: string | null): string | null {
  const d = dish.trim().toLowerCase(), meal = ["breakfast", "lunch", "dinner"].includes(slot.trim().toLowerCase()) ? slot.trim().toLowerCase() : slot.trim();
  // What is soaked or marinated, when the catalog says ("rajma" for Rajma chawal), with the dish named after when it differs.
  const w = what?.trim().toLowerCase(), named = w && w !== d ? `the ${w} for tomorrow's ${meal} (${dish.trim()})` : `the ${d} for tomorrow's ${meal}`;
  switch (prep) {
    case "soak_overnight": return `Tonight: soak ${named}.`;
    case "ferment_overnight": return `Tonight: set the ${d} batter to ferment for tomorrow's ${meal}.`;
    case "marinate": return `Tonight: marinate ${named}.`;
    case "set_curd": return `Tonight: set the curd for tomorrow's ${meal} (${d}).`;
    default: return null;
  }
}
/** The night-before lines of tomorrow's meals, in the day's order, each dish once a meal; none for a meal not cooked at home. */
export function prepLines(meals: readonly Pick<MealView, "slot" | "ordered_in" | "dishes">[]): string[] {
  const out: string[] = [];
  for (const m of meals) for (const d of m.ordered_in ? [] : m.dishes) for (const p of d.prep ?? []) {
    const l = prepLine(d.name, p, m.slot, d.prep_what);
    if (l && !out.includes(l)) out.push(l);
  }
  return out;
}

/** The Sunday post (owner, 14 Dec): a summary only, no day-by-day meals. Its first line carries the Week page link. */
export const WEEK_PLANNED = (link: string): string => `Next week is planned: [Week page](${link})`;
export const WEEK_PLANNED_QUESTION = "Want to change anything?";

/** The closing question of the plan message (owner, 6 Dec). */
export const PLAN_QUESTION = "Do you want to change any of this? Or let's go ahead with this as plan?";

/** The plan message (owner, 6 Dec): the meals it covers, each on its own line by its name in the day's order ("Tomorrow's meal
 *  plan:\nBreakfast: poha\nLunch: rajma chawal"), what the cook should know about a dish, and the question. No ingredients: nobody is asked
 *  what they have. "" when there is nothing to say. */
export function planMessage(r: ReminderText): string {
  if (r.empty) return "";
  const meal = (m: MealView) => (m.skip ? SKIP_WORDS[m.skip] : m.ordered_in ? "ordering in" : m.dishes.map(dishText).join(", "));
  const parts: string[] = [];
  if (r.meals.length) {
    const lines = r.which === "afternoon" && r.meals.length === 1
      ? [`Tonight's ${r.meals[0].slot.toLowerCase()}: ${meal(r.meals[0])}`]
      : [r.which === "afternoon" ? "Tonight:" : "Tomorrow's meal plan:", ...r.meals.map((m) => `${capital(m.slot)}: ${meal(m)}`)];
    // The evening before, what tomorrow's dishes need done tonight (soak, ferment, marinate, set curd).
    if (r.which === "evening") lines.push(...(r.prep ?? prepLines(r.meals)));
    lines.push(...dishExtras(r.meals));
    parts.push(lines.join("\n"), PLAN_QUESTION);
  } else if (r.which === "evening" && r.prep?.length) parts.push(r.prep.join("\n"));
  return parts.join("\n\n");
}

/** The shopping message, at 7 pm only (owner, 14 Dec): tomorrow's cart on each shop, once ("Tomorrow's cart on Zepto: milk,
 *  curd, about ₹95. Remove any, or say order."), with how far a shop copied in the evening is from free delivery; or what was
 *  ordered without asking. Each line is said once, the evening before its day. Plain text: no block, so it reads the same on
 *  WhatsApp, in the family group and in the app chat. "" when there is nothing on tomorrow's cart. */
export function shoppingMessage(r: ReminderText): string {
  if (r.empty || r.which !== "evening") return "";
  const head: string[] = [];
  if (r.ordered.length) {
    for (const o of r.ordered) {
      const lines = (r.carts.find((c) => c.order_id === o.order_id)?.lines ?? []).filter((l) => (l.qty ?? 0) > 0);
      const sum = totalOf(lines);
      const total = sum == null ? "" : `, about ${rupees(sum)}`;
      head.push(`I've ordered ${andList(lines.map((l) => l.item))} on ${appName(o.app, o.app_name)}${total}.`);
    }
    return head.join(" ");
  }
  for (const c of r.tomorrow.filter((x) => x.items.length))
    head.push(c.before?.length
      ? `Tomorrow's cart on ${appName(c.app, c.app_name)}: ${c.items.join(", ")}. Still on it from before: ${c.before.join(", ")}.${c.total == null ? "" : ` About ${rupees(c.total)} in all.`}`
      : `Tomorrow's cart on ${appName(c.app, c.app_name)}: ${c.items.join(", ")}${c.total == null ? "" : `, about ${rupees(c.total)}`}.`);
  if (!head.length) return "";
  if (r.delivery_gap) head.push(`${rupees(r.delivery_gap.rupees)} short of free delivery on ${r.delivery_gap.app}.`);
  head.push("Remove any, or say order.");
  return head.join(" ");
}

/** The reminder as the agent sends it: the plan message, then (in the evening) the shopping message, each its own message,
 *  word for word; an empty one is left out. */
export const reminderMessages = (r: ReminderText): string[] => [planMessage(r), shoppingMessage(r)].filter(Boolean);

/** The link to the Week page, opening the week planned (`weekStart`, its Monday). `flock_scope=app` marks it for Flock, which signs
 *  the person in to this app only and drops the marker. */
export function weekLink(basePath: string, weekStart?: string): string { return `${basePath}/?flock_scope=app#/week${weekStart ? `?week=${weekStart}` : ""}`; }

/** What the agent is told to do with a planned week's message: the message as it is (its link is the only one, signed in to
 *  this app), and nothing after. */
export const WEEK_SEND_TEXT = "Forward message to the family verbatim, word for word, as one message. It already holds the only links they need (the Week page, signed in to this app, and a dish's video when it has one): send no other link, no link of your own, and do not reword it. After sending it, end your turn.";

// ── Recipe links ──

/** A link read as a URL, or null when it is not one. */
const urlOf = (link: string): URL | null => { try { return new URL(link.trim()); } catch { return null; } };
/** A site's name without the "www." or "m." in front. */
export const hostOf = (url: URL): string => url.hostname.toLowerCase().replace(/^(www|m)\./, "");

export function linkSource(url: string): "instagram" | "youtube" | "other" {
  const u = urlOf(url), host = u ? hostOf(u) : "";
  if (host === "instagram.com" || host === "instagr.am") return "instagram";
  return host === "youtube.com" || host === "youtu.be" ? "youtube" : "other";
}

/** A YouTube video's id, from youtube.com/watch?v=, youtu.be/ and /shorts/ links; null for any other link. */
export function youtubeId(url: string): string | null {
  const u = urlOf(url);
  if (!u || linkSource(url) !== "youtube") return null;
  const id = hostOf(u) === "youtu.be" ? u.pathname.split("/")[1]
    : u.pathname === "/watch" ? u.searchParams.get("v")
    : /^\/shorts\/([^/]+)/.exec(u.pathname)?.[1];
  return id || null;
}

export function youtubeThumb(url: string): string | null {
  const id = youtubeId(url);
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null;
}

/** The one offer of nutrition tracking, said once after the family OKs the first plan (owner, 15 Dec). */
export const NUTRITION_OFFER = "Great. Want me to track protein, carbs and calories for anyone?";

/** A target still missed after the last round (owner, 15 Dec): never "The plan already fits that.", but where the person is,
 *  plainly: "Asha is at about 52 g protein on most days (aim ≥70 g)." `you`: said to that person themselves. `days`: the
 *  weekdays the gap is on; `most`: more than half the days planned have it ("on most days"), else the days are named. */
export function gapLine(g: { name: string; you?: boolean; have: number; nutrient: string; kcal: boolean; min?: number | null; max?: number | null; days: string[]; most?: boolean }): string {
  const amount = (n: number) => (g.kcal ? `${n} kcal` : `${n} g`);
  const when = g.most ? "on most days" : `on ${andList(g.days)}`;
  const aim = g.min != null ? `≥${amount(g.min)}` : `≤${amount(g.max ?? 0)}`;
  return `${g.you ? "You are" : `${g.name} is`} at about ${amount(g.have)}${g.kcal ? "" : ` ${g.nutrient}`} ${when} (aim ${aim}).`;
}
/** The one offer of dishes found for a target the family's own could not meet (owner, 15 Dec): "Want me to add moong chilla and
 *  sprouts to Asha's breakfasts?" A yes adds them to the family's dishes for later plans. */
export const dishOfferLine = (dishes: string[], name: string, meal: string, you = false): string =>
  `Want me to add ${andList(dishes)} to ${you ? "your" : `${name}'s`} ${mealsWord(meal)}?`;
/** "breakfast" → "breakfasts", "lunch" → "lunches". */
const mealsWord = (meal: string): string => { const m = meal.trim().toLowerCase(); return /(ch|sh|s|x)$/.test(m) ? `${m}es` : `${m}s`; };
/** Said when the family says yes to the dishes offered: they are theirs from now on. */
export const dishesAddedLine = (dishes: string[]): string => `Added ${andList(dishes)} to your dishes.`;

/** What the model assumed a person has, said back so the family can correct it. */
/** `you`: the read-back goes to that person themselves (owner, 15 Dec): "I've assumed you have …"; anyone else by name. */
export const readBack = (name: string, portions: string, you = false): string => `I've assumed ${you ? "you have" : `${name} has`} ${portions}. Tell me if that's off.`;
/** The read-back by meal (owner, 15 Dec): "I've assumed you have: breakfast 2 idlis and half a bowl of sambar; lunch 2 rotis, a
 *  bowl of dal and a bowl of sabzi; dinner a bowl of soup. Tell me if that's off." `meals`: each meal's name and its portions in words. */
export const readBackByMeal = (name: string, meals: readonly { meal: string; portions: string }[], you = false): string =>
  `I've assumed ${you ? "you have" : `${name} has`}: ${meals.map((m) => `${m.meal.toLowerCase()} ${m.portions}`).join("; ")}. Tell me if that's off.`;

/** The everyday kinds, said in their general word; any other kind is said by the dish on the person's plates (`names`), else not. */
const KIND_NAME: Record<string, string> = { bread: "roti", rice: "rice", dal_curry: "dal", dry_sabzi: "sabzi" };
const plural = (word: string, n: number): string => (n === 1 || /s$/.test(word) ? word : `${word}s`);
const UNIT_SHORT = new Set(["tbsp", "tsp"]);
const whole = (n: number) => Math.abs(n - Math.round(n)) < 1e-9;

const article = (w: string) => (/^[aeiou]/i.test(w) ? "an" : "a");
const FRACTION: Record<number, string> = { 0.25: "a quarter", 0.5: "half", 0.75: "three-quarters" };
/** A count of something in one style a family reads (owner, 15 Dec): fractions in words, whole numbers as digits ("one and a
 *  half" for 1.5): "2 rotis", "a roti", "half a roti", "a bowl of dal", "half a bowl of dal", "three-quarters of a cup of rice",
 *  "2 bowls of dal", "one and a half cups of rice"; a tbsp or tsp keeps its short form. Counts are said to the nearest quarter. */
function amountText(count0: number, unit: string | undefined, name: string): string {
  const count = Math.max(0.25, Math.round(count0 * 4) / 4);
  const n = Math.floor(count), f = count - n;
  const lead = n === 1 ? "one" : String(n);
  if (!unit || unit === "piece") {
    if (!f) return n === 1 ? `${article(name)} ${name}` : `${n} ${plural(name, n)}`;
    if (!n) return f === 0.5 ? `half ${article(name)} ${name}` : `${FRACTION[f]} of ${article(name)} ${name}`;
    return `${lead} and ${f === 0.5 ? "a half" : FRACTION[f]} ${plural(name, 2)}`;
  }
  const u = (k: number) => (UNIT_SHORT.has(unit) ? unit : plural(unit, k));
  if (!f) return n === 1 ? `${article(unit)} ${unit} of ${name}` : `${n} ${u(n)} of ${name}`;
  if (!n) return f === 0.5 ? `half ${article(unit)} ${unit} of ${name}` : f === 0.25 ? `a quarter ${unit} of ${name}` : `three-quarters of ${article(unit)} ${unit} of ${name}`;
  return `${lead} and ${f === 0.5 ? "a half" : FRACTION[f]} ${u(2)} of ${name}`;
}

/** Portion rows in plain words: "3 rotis, 1 cup rice, half a bowl of dal and 3 idlis". An everyday kind by its general word, any
 *  other by the dish named for it in `names` ("pieces": "Idli"); a row with no name is left out. */
export function portionsText(rows: readonly { kind?: string; count: number; unit?: string }[], names: Readonly<Record<string, string>> = {}): string {
  return andJoin(portionParts(rows, names));
}
const andJoin = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);
function portionParts(rows: readonly { kind?: string; count: number; unit?: string }[], names: Readonly<Record<string, string>>): string[] {
  const parts = rows.flatMap((r) => {
    const name = KIND_NAME[r.kind ?? ""] ?? names[r.kind ?? ""]?.trim().toLowerCase();
    return name ? [amountText(r.count, r.unit, name)] : [];
  });
  return parts;
}
