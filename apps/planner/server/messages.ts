// The messages the app writes for its agent to send, word for word: the order going out, the two daily reminders and the line
// about an order nobody paid for; and what a recipe's link says about itself (where it is from, its thumbnail). Text in, text out: nothing
// here reads the database, and nothing imported here is server-only, so the pages can use it too.
import { APP_NAMES, type GroceryApp, SKIP_WORDS } from "./db/constants";
import { dishKey, dishText, lastTimeText } from "./dishText";
import type { MealView } from "./meals";
import type { Prep } from "./core/catalog";

export { dishText } from "./dishText";
export { clockText } from "./dates";

export type OrderLineText = { item: string; name_on_app?: string | null; qty?: number | null; price?: number | null };

const SHOWN_LINES = 8;
/** Rupees as the app's pages write them (the component library's formatINR): whole, digits grouped the Indian way. The
 *  library is the pages' own, not the server's, so the same format is written here. */
const rupees = (n: number): string => `₹${new Intl.NumberFormat("en-IN").format(Math.round(n))}`;
const ANYTHING = "Anything to change?";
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
const STILL_IN_STOCK = "Still in stock? If yes, when should I remind you?";

/** What a reminder's text is made of (reminder.ts Reminder). `carts` holds the lines of the carts it ordered. */
export type ReminderText = { which: "afternoon" | "evening"; meals: MealView[]; ask_ingredients: string[]; added: { item: string }[];
  cart_items: string[]; asks: { item: string; days_ago: number }[]; delivery_gap: { app: string; rupees: number } | null;
  ordered: { order_id: string; app: string }[]; carts: { order_id: string; lines: OrderLineText[] }[]; empty: boolean;
  /** The next-day question (spec §5.7): yesterday's dishes the family had not eaten before, one line each. */
  feedback?: { dish: string; from: "suggestion" | "reel" }[];
  /** The evening's question (owner, 25 Nov): tomorrow's brand-new dishes, each at its meal as said ("breakfast", "Leo's
   *  tiffin") with the family's dish it is like. */
  new_dishes?: TomorrowNew[];
  /** The evening's night-before steps: what tomorrow's dishes need tonight, each at its meal as said. */
  prep?: TomorrowPrep[] };

/** A dish on tomorrow's plan that needs the night before, as the evening reminder names it. */
export type TomorrowPrep = { dish: string; meal: string; prep: Prep };
/** Each night-before step in plain words, with the dish. */
const PREP_TEXT: Record<Prep, (dish: string) => string> = {
  soak_overnight: (d) => `soak the ${d}`,
  ferment_overnight: (d) => `get the ${d} batter ready`,
  set_curd: (d) => `set the curd for the ${d}`,
  marinate: (d) => `marinate the ${d}`,
};
/** "Tonight: soak the rajma for lunch tomorrow." Null with none. */
export function tomorrowPrepLine(preps: TomorrowPrep[]): string | null {
  if (!preps.length) return null;
  return `Tonight: ${andList(preps.map((p) => `${PREP_TEXT[p.prep](p.dish.toLowerCase())} for ${p.meal}`))} tomorrow.`;
}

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

/** The reminder as the agent sends it: the meals it covers and the ingredients to check; then the cart (what was added, else
 *  what is on it, or what was ordered without asking); the items that may be running low, numbered, asked together; and how
 *  far the cart is from free delivery. `app`: the app chat's text, without the item lines (its block asks them). Empty: "". */
export function reminderText(r: ReminderText, opts: { app?: boolean } = {}): string {
  if (r.empty) return "";
  const meal = (m: MealView) => (m.skip ? SKIP_WORDS[m.skip] : m.ordered_in ? "ordering in" : m.dishes.map(dishText).join(", "));
  const top: string[] = [];
  if (r.meals.length) {
    const when = r.which === "afternoon" ? "Tonight" : "Tomorrow";
    // Each meal on its own line by its name ("Lunch: rajma chawal, bhindi", "Leo's tiffin: idli"): one line of dishes
    // with no meal names read jumbled (F2, staging). One meal alone stays one line.
    const meals = r.meals.length === 1 ? `${when}: ${meal(r.meals[0])}` : [`${when}:`, ...r.meals.map((m) => `${capital(m.slot)}: ${meal(m)}`)].join("\n");
    top.push(r.which === "afternoon" ? (r.meals.length === 1 ? `${meals}. ${ANYTHING}` : `${meals}\n${ANYTHING}`) : meals);
    top.push(...dishExtras(r.meals));
    const news = r.which === "evening" ? tomorrowNewLine(r.new_dishes ?? []) : null;
    if (news) top.push(news);
    const prep = r.which === "evening" ? tomorrowPrepLine(r.prep ?? []) : null;
    if (prep) top.push(prep);
    if (r.ask_ingredients.length) top.push(`Do you have ${andList(r.ask_ingredients)}?`);
  }
  const rest: string[] = [];
  if (r.ordered.length) {
    for (const o of r.ordered) {
      const lines = (r.carts.find((c) => c.order_id === o.order_id)?.lines ?? []).filter((l) => (l.qty ?? 0) > 0);
      const sum = totalOf(lines);
      const total = sum == null ? "" : `, about ${rupees(sum)}`;
      rest.push(`I've ordered ${andList(lines.map((l) => l.item))} on ${APP_NAMES[o.app as GroceryApp] ?? o.app}${total}.`);
    }
  } else if (r.added.length) rest.push(`I've added ${andList([...new Set(r.added.map((a) => a.item))])} to your cart.`);
  else if (r.cart_items.length) rest.push(`Your cart: ${andList(r.cart_items)}.`);
  if (r.asks.length === 1) {
    if (!opts.app) rest.push(`${capital(r.asks[0].item)}, bought ${daysAgo(r.asks[0].days_ago)}.`);
    rest.push(STILL_IN_STOCK);
  } else if (r.asks.length) {
    rest.push("A few things were bought a while ago:");
    if (!opts.app) r.asks.forEach((a, i) => rest.push(`${i + 1}. ${capital(a.item)}, ${daysAgo(a.days_ago)}`));
    rest.push(STILL_IN_STOCK);
  }
  if (r.delivery_gap) rest.push(`${rupees(r.delivery_gap.rupees)} short of free delivery on ${r.delivery_gap.app}.`);
  const asked = (r.feedback ?? []).map(feedbackLine).join("\n");
  return [top.join("\n"), rest.join("\n"), asked].filter(Boolean).join("\n\n");
}

/** The stock check's answers, in the app chat. The guide maps them to answer_running_low: low; in_stock with days 3, 7 or 14;
 *  in_stock without days. */
export const STOCK_OPTIONS = ["Low, add it", "Fine for 3 days", "Fine for a week", "Fine for 2 weeks", "Fine, not sure how long"];

/** The stock check as a chat block: one item is one Choice, two to five are a Questions of Choice tabs. Null with none. */
export function stockBlock(asks: { item: string; days_ago: number }[], id: string): object | null {
  if (!asks.length) return null;
  if (asks.length === 1) return { type: "Choice", id, props: { question: `${capital(asks[0].item)}, ${daysAgo(asks[0].days_ago)}. Still in stock?`, options: STOCK_OPTIONS } };
  return { type: "Questions", id, props: { title: "Still in stock?", submitLabel: "Send" },
    children: asks.map((a) => ({ type: "Choice", props: { tab: capital(a.item), question: `${capital(a.item)}, ${daysAgo(a.days_ago)}`, options: STOCK_OPTIONS } })) };
}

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
