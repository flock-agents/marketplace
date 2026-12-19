// The messages the app writes for its agent to send, word for word: the order going out and the two daily reminders; and what
// a recipe's link says about itself (where it is from, its thumbnail). Text in, text out: nothing
// here reads the database, and nothing imported here is server-only, so the pages can use it too.
import { appName, SKIP_WORDS } from "./db/constants";
import { dishKey, dishText, lastTimeText } from "./dishText";
import type { MealView } from "./meals";
import { asMeasure, measureWord } from "./core/nutrition";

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

/** The one offer of nutrition tracking for the family, said once after the family OKs the first plan (owner, 15 Dec). */
export const NUTRITION_OFFER = "Want me to track protein, carbs and calories for the family?";

/** The one offer of dishes found for a target the family's own could not meet (owner, 15 Dec): "Want me to add moong chilla and
 *  sprouts to <name>'s breakfasts?" A yes adds them to the family's dishes for later plans. */
export const dishOfferLine = (dishes: string[], name: string, meal: string, you = false): string =>
  `Want me to add ${andList(dishes)} to ${you ? "your" : `${name}'s`} ${mealsWord(ownSlot(meal, name))}?`;
/** A slot named for the person ("Evening snack for Ekta") said without its own "for Ekta" beside their name. */
const ownSlot = (meal: string, name: string): string => meal.trim().replace(new RegExp(`\\s+for\\s+${name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), "") || meal.trim();
/** "breakfast" → "breakfasts", "lunch" → "lunches". */
const mealsWord = (meal: string): string => { const m = meal.trim().toLowerCase(); return /(ch|sh|s|x)$/.test(m) ? `${m}es` : `${m}s`; };
/** Said when the family says yes to the dishes offered: they are theirs from now on. */
export const dishesAddedLine = (dishes: string[]): string => `Added ${andList(dishes)} to your dishes.`;

/** A dish on a read-back plate: its portion in its unit; null when none yet. */
export type ReadBackDish = { dish: string; count: number | null; unit: string };
/** The family's portions read-back when tracking turns on (owner, 16 Dec: one message for the house), the answer's `view`, sent
 *  unchanged: "I have assumed adult portion sizes for you and Asha, and child for Kabir, correct me if I am wrong." (people by
 *  their stage word in order, anyone with none first and without one; "you" for the sender), then one day's meals, each with one
 *  line a person ("Kabir: Aloo paratha 1 · Curd ½ katori"). `day`: "Tomorrow", or the weekday of the next planned day. A dish with
 *  no portion yet says so. */
export function readBack(people: readonly { name: string; stage: string | null }[], day: string | null,
  meals: readonly { meal: string; plates: { name: string; dishes: ReadBackDish[] }[] }[]): string {
  const groups: { stage: string | null; names: string[] }[] = [];
  for (const p of people) {
    const g = groups.find((x) => x.stage === p.stage) ?? (groups.push({ stage: p.stage, names: [] }), groups[groups.length - 1]);
    g.names.push(p.name);
  }
  groups.sort((a, b) => Number(a.stage !== null) - Number(b.stage !== null));
  const parts = groups.map((g, i) => `${i ? `${g.stage} ` : `${g.stage ? `${g.stage} ` : ""}portion sizes `}for ${andList(g.names)}`);
  const said = parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
  return [...(said ? [`I have assumed ${said}, correct me if I am wrong.`] : []), ...(day && meals.length ? [`${day}:`] : []),
    ...meals.flatMap((m) => [`${m.meal}:`, ...m.plates.map((p) => `${p.name}: ${p.dishes.map((d) => `${d.dish} ${d.count === null ? "(not counted yet)" : shortAmount(d.count, d.unit)}`).join(" · ")}`)])].join("\n");
}
const FRACTION_SIGN: Record<number, string> = { 0.25: "¼", 0.5: "½", 0.75: "¾" };
/** A count in the read-back's short style: "2", "½ katori", "1½ big bowls", "2 tbsp"; to the nearest quarter, a piece by its number only. */
const shortAmount = (count0: number, unit: string): string => {
  const count = Math.max(0.25, Math.round(count0 * 4) / 4);
  const n = Math.floor(count), f = count - n;
  const num = `${n || ""}${FRACTION_SIGN[f] ?? ""}` || "0";
  return unit === "piece" ? num : `${num} ${unitWord(count, unit)}`;
};

const plural = (word: string, n: number): string => (n === 1 || /s$/.test(word) ? word : `${word}s`);
/** A measure's word for a count ("katoris", "big bowls", "glasses"; tbsp and tsp never change); a word that is no measure as it is. */
const unitWord = (count: number, unit: string): string => { const m = asMeasure(unit); return m ? measureWord(count, m) : unit; };

const article = (w: string) => (/^[aeiou]/i.test(w) ? "an" : "a");
const FRACTION: Record<number, string> = { 0.25: "a quarter", 0.5: "half", 0.75: "three-quarters" };
/** A count of something in one style a family reads (owner, 15 Dec): fractions in words, whole numbers as digits ("one and a
 *  quarter"): "2 rotis", "a roti", "half a roti", "a katori of dal", "half a katori of dal", "a quarter of a katori of dal",
 *  "three-quarters of a big bowl of rice", "2 katoris of dal", "1 and a half glasses of milk"; under an eighth, "a little dal"; a tbsp or tsp
 *  keeps its short form. Counts are said to the nearest quarter. */
export function amountText(count0: number, unit: string | undefined, name: string): string {
  if (count0 < 0.125) return `a little ${name}`;
  const count = Math.round(count0 * 4) / 4;
  const n = Math.floor(count), f = count - n;
  const half = f === 0.5 ? "a half" : FRACTION[f];
  if (!unit || unit === "piece") {
    if (!f) return n === 1 ? `${article(name)} ${name}` : `${n} ${plural(name, n)}`;
    if (!n) return f === 0.5 ? `half ${article(name)} ${name}` : `${FRACTION[f]} of ${article(name)} ${name}`;
    return `${n} and ${half} ${plural(name, 2)}`;
  }
  const u = (k: number) => unitWord(k, unit);
  if (!f) return n === 1 ? `${article(unit)} ${unit} of ${name}` : `${n} ${u(n)} of ${name}`;
  if (!n) return f === 0.5 ? `half ${article(unit)} ${unit} of ${name}` : `${FRACTION[f]} of ${article(unit)} ${unit} of ${name}`;
  return `${n} and ${half} ${u(2)} of ${name}`;
}

