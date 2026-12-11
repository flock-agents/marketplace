// The messages the app writes for its agent to send, word for word: the order going out, the two daily reminders and the line
// about an order nobody paid for; and what a recipe's link says about itself (where it is from, its thumbnail). Text in, text out: nothing
// here reads the database, and nothing imported here is server-only, so the pages can use it too.
import { APP_NAMES, type GroceryApp, SKIP_WORDS } from "./db/constants";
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
export function orderingNowText(o: { app: string; lines: OrderLineText[] }): string {
  const qty = (l: OrderLineText) => l.qty ?? 1;
  const names = o.lines.slice(0, SHOWN_LINES).map((l) => `${l.name_on_app ?? l.item}${qty(l) > 1 ? ` ×${qty(l)}` : ""}`);
  const more = o.lines.length - names.length;
  const sum = totalOf(o.lines);
  const total = sum == null ? "" : `, ~${rupees(sum)}`;
  return `Ordering this now: ${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}${total} on ${APP_NAMES[o.app as GroceryApp] ?? o.app}`;
}

// ── The reminder (reminder.ts builds it) ──

/** "a", "a and b", "a, b and c". */
export const andList = (xs: string[]): string => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const daysAgo = (n: number): string => `${n} day${n === 1 ? "" : "s"} ago`;

/** What a reminder's messages are made of (reminder.ts Reminder). `carts` holds the lines of the carts it ordered; `asks`
 *  the items that may be running low, `n` their number in the shopping message. */
export type ReminderText = { which: "afternoon" | "evening"; meals: MealView[]; added: { item: string }[];
  cart_items: string[]; asks: { n?: number; item: string; days_ago: number; /** a bought prep item: the meal it is for ("Wednesday's breakfast") */ for?: string }[]; delivery_gap: { app: string; rupees: number } | null;
  ordered: { order_id: string; app: string }[]; carts: { order_id: string; lines: OrderLineText[] }[]; empty: boolean;
  /** The evening's prep lines for what is done at home, each at its own lead (core/prep.ts prepTonightLine; sprouts two
   *  evenings ahead). Given, they stand in for prepLines of tomorrow's meals. */
  prep?: string[];
  /** The next-day question (spec §5.7): yesterday's dishes the family had not eaten before, one line each. */
  feedback?: { dish: string; from: "suggestion" | "reel" }[];
  /** The evening's question (owner, 25 Nov): tomorrow's brand-new dishes, each at its meal as said ("breakfast", "Leo's
   *  tiffin") with the family's dish it is like. */
  new_dishes?: TomorrowNew[] };

/** A brand-new dish on tomorrow's plan, as the evening reminder names it. */
/** A new dish's text in a message, at most this long. */
const NEW_DISH_TEXT_MAX = 60;
export type TomorrowNew = { dish: string; meal: string; like?: string | null };
/** "Ragi puttu at breakfast (like your Puttu)". */
const atMealText = (n: TomorrowNew): string => {
  const like = n.like?.trim();
  const text = `${capital(n.dish)} at ${n.meal}`;
  return like && dishKey(like) !== dishKey(n.dish) && `${n.dish} (like your ${like})`.length <= NEW_DISH_TEXT_MAX ? `${text} (like your ${like})` : text;
};
/** The evening before a brand-new dish is cooked, the same question as the week's message (owner, 25 Nov): "Tomorrow's new
 *  dish: Ragi puttu at breakfast (like your Puttu). OK to make it, or swap?". Null with none. */
export function tomorrowNewLine(news: TomorrowNew[]): string | null {
  if (!news.length) return null;
  const one = news.length === 1;
  return `Tomorrow's new dish${one ? "" : "es"}: ${andList(news.map(atMealText))}. ${one ? "OK to make it, or swap?" : "OK to make them, or swap any?"}`;
}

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

/** The next-day question about one dish the family had not eaten before (spec §5.7, word for word): a planner suggestion, or
 *  a dish from a reel or recipe link they sent. The only question the app asks about what was cooked. */
export const feedbackLine = (f: { dish: string; from: "suggestion" | "reel"; day?: string }): string => f.from === "reel"
  ? `${f.day ?? "Yesterday"}'s plan had ${f.dish} from the reel you sent. Did you make it, did you like it, and should I keep suggesting it?`
  : `${f.day ?? "Yesterday"}'s plan had ${f.dish}, which was new. Did you make it, did you like it, and should I suggest it again?`;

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

/** The closing question of the plan message (owner, 6 Dec). */
export const PLAN_QUESTION = "Do you want to change any of this? Or let's go ahead with this as plan?";

/** The plan message (owner, 6 Dec): the meals it covers, each on its own line by its name in the day's order ("Tomorrow's meal
 *  plan:\nBreakfast: poha\nLunch: rajma chawal"), what the cook should know about a dish, tomorrow's new dishes, and the
 *  question; then, in the afternoon, the next-day questions about yesterday's new dishes. No ingredients: nobody is asked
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
    const news = r.which === "evening" ? tomorrowNewLine(r.new_dishes ?? []) : null;
    if (news) lines.push(news);
    parts.push(lines.join("\n"), PLAN_QUESTION);
  } else if (r.which === "evening" && r.prep?.length) parts.push(r.prep.join("\n"));
  const asked = (r.feedback ?? []).map(feedbackLine).join("\n");
  if (asked) parts.push(asked);
  return parts.join("\n\n");
}

/** How the family answers the stock check, by number (owner, 6 Dec), and what each is for answer_running_low. */
export const STOCK_REPLIES: { say: string; answer: "low" | "in_stock"; days?: number }[] = [
  { say: "low add it", answer: "low" }, { say: "fine for 3 days", answer: "in_stock", days: 3 }, { say: "fine for a week", answer: "in_stock", days: 7 },
  { say: "fine for 2 weeks", answer: "in_stock", days: 14 }, { say: "fine, not sure how long", answer: "in_stock" }];
const repliesLine = (many: boolean): string =>
  `${many ? "For each respond with" : "Respond with"}: ${STOCK_REPLIES.map((o, i) => `${i + 1} - ${o.say}`).join("; ")}.\nA voice note is fine too.`;
const orderedAgo = (n: number): string => (n <= 0 ? "ordered today" : `ordered ${daysAgo(n)}`);

/** The shopping message (owner, 6 Dec): what is on the cart (or what was ordered without asking) and how far it is from free
 *  delivery; then the items bought a while ago, all in one numbered list, answered together by number or in words, a voice
 *  note too. Plain text: no block, so it reads the same on WhatsApp, in the family group and in the app chat. "" when there
 *  is no cart and nothing to ask. */
export function shoppingMessage(r: ReminderText): string {
  if (r.empty) return "";
  const head: string[] = [];
  if (r.ordered.length) {
    for (const o of r.ordered) {
      const lines = (r.carts.find((c) => c.order_id === o.order_id)?.lines ?? []).filter((l) => (l.qty ?? 0) > 0);
      const sum = totalOf(lines);
      const total = sum == null ? "" : `, about ${rupees(sum)}`;
      head.push(`I've ordered ${andList(lines.map((l) => l.item))} on ${APP_NAMES[o.app as GroceryApp] ?? o.app}${total}.`);
    }
  }
  const cart = r.ordered.length ? [] : r.cart_items.length ? r.cart_items : [...new Set(r.added.map((a) => a.item))];
  if (cart.length) head.push(`Your shopping cart has ${andList(cart)} for tomorrow.`);
  if (r.delivery_gap) head.push(`${rupees(r.delivery_gap.rupees)} short of free delivery on ${r.delivery_gap.app}.`);
  const other = head.length ? " other" : "";
  // A bought prep item (owner, 11 Dec): asked by the meal it is for, never by when it was last ordered.
  const ago = (a: (typeof r.asks)[number]) => (a.for ? `for ${a.for}` : orderedAgo(a.days_ago));
  if (r.asks.length === 1) {
    const a = r.asks[0];
    head.push(a.for ? `${capital(a.item)} is needed for ${a.for}. Is it in stock or should I add it to the cart?` : `${capital(a.item)} was ${orderedAgo(a.days_ago)}. Is it still in stock or should I add it to the cart?`);
    return [head.join(" "), repliesLine(false)].join("\n\n");
  }
  if (!r.asks.length) return head.join(" ");
  head.push(r.asks.every((a) => a.for) ? `A few${other} items are needed for the coming meals. Are they in stock or should I add them to the cart?`
    : `A few${other} items were bought a while ago. Are they still in stock or should I add them to the cart?`);
  const list = r.asks.map((a, i) => `${a.n ?? i + 1}. ${capital(a.item)}, ${ago(a)}`).join("\n");
  return [head.join(" "), list, repliesLine(true)].join("\n\n");
}

/** The reminder as the agent sends it: the plan message, then the shopping message, each its own message, word for word; an
 *  empty one is left out. */
export const reminderMessages = (r: ReminderText): string[] => [planMessage(r), shoppingMessage(r)].filter(Boolean);

/** The link to the Week page, opening the week planned (`weekStart`, its Monday). `flock_scope=app` marks it for Flock, which signs
 *  the person in to this app only and drops the marker. */
export function weekLink(basePath: string, weekStart?: string): string { return `${basePath}/?flock_scope=app#/week${weekStart ? `?week=${weekStart}` : ""}`; }

/** What the agent is told to do with a planned week's message: the message as it is (its link is the only one, signed in to
 *  this app), and nothing after. */
export const WEEK_SEND_TEXT = "Forward message to the family verbatim, word for word, as one message. It already holds the only links they need (the Week page, signed in to this app, and a dish's video when it has one): send no other link, no link of your own, and do not reword it. After sending it, end your turn.";

/** The one line said when a placed order was not paid and the app closed it: its items are back on the app's open cart.
 *  `appName` is the app's name ("Zepto"), `placedDay` the day it was placed ("Monday"). */
export function unpaidText(appName: string, placedDay: string): string {
  return `${placedDay}'s ${appName} order wasn't paid, so its items are back in your cart.`;
}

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
