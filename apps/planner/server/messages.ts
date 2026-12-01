// The messages the app writes for its agent to send, word for word: the order going out, the two daily reminders, the
// how-to-use intro and the line about an order nobody paid for; and what a recipe's link says about itself (where it is from, its thumbnail). Text in, text out: nothing
// here reads the database, and nothing imported here is server-only, so the pages can use it too.
import { APP_NAMES, type GroceryApp, SKIP_WORDS } from "./db/constants";
import { addDays, clockText, dayLabel, weekdayLong, weekdayOf } from "./dates";
import { dishKey, dishText, forAll, lastTimeText } from "./dishText";
import type { MealView } from "./meals";
import type { Prep } from "./kinds";
import { ruleImpact } from "./ruleImpact";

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

/** What the agent is told to do with a planned week's message (closeWeek, make_plan): the message as it is (its link is the only one, signed in to
 *  this app), the intro once when there is one, and nothing after. */
export function weekSendText(intro: boolean): string {
  return [
    "Forward message to the family verbatim, word for word, as one message.",
    "It already holds the only links they need (the Week page, signed in to this app, and a dish's video when it has one): send no other link, no link of your own, and do not reword it.",
    intro ? "Then send intro verbatim, once, exactly as given: never paraphrase it, and never send it again." : null,
    `After sending ${intro ? "them" : "it"}, end your turn.`,
  ].filter(Boolean).join(" ");
}

// ── What a plan could not keep, said plainly ──

/** A meal as a sentence says it: "Tue dinner", "Leo's tiffin" as named. */
const mealWords = (label: string): string => label.replace(/\b(Breakfast|Lunch|Dinner)\b/g, (m) => m.toLowerCase());
/** An ingredient word the planner keeps ("white_rice", "onion_garlic") as the family says it. */
export const tagWords = (tag: string): string => (tag === "onion_garlic" ? "onion or garlic" : tag.replace(/_/g, " "));
/** At most this many gaps are said; the rest are counted. */
export const GAPS_SAID = 3;
/** One gap of the plan (the fill's line, "Tue Dinner: nothing for its Sabzi") as one plain sentence for the family: "Tue dinner
 *  has no sabzi yet." Never the planner's own words for its steps; a line it does not know is said as it is, plainly. */
export function gapSentence(line: string): string {
  const at = line.indexOf(": ");
  const where = at > 0 ? mealWords(line.slice(0, at)) : "", what = at > 0 ? line.slice(at + 2) : line;
  const end = (x: string) => `${x.charAt(0).toUpperCase()}${x.slice(1)}`.replace(/[.\s]*$/, ".");
  let m: RegExpExecArray | null;
  if (!where) return end(mealWords(what));
  if ((m = /^nothing for its (.+) plate$/.exec(what))) return end(`${where} has nothing yet from ${mealWords(m[1])}`);
  if (what === "nothing for its own dish") return end(`${where} is one dish short`);
  if ((m = /^nothing for its (.+)$/.exec(what))) return end(`${where} has no ${m[1].toLowerCase()} yet`);
  if ((m = /^no dish with (.+) for (.+)$/.exec(what))) return end(`${where} has no ${m[1].split(" or ").map(tagWords).join(" or ")} for ${m[2]} yet`);
  if ((m = /^nothing to give (.+) in place of (.+)$/.exec(what))) return end(`${where} has nothing for ${m[1]} in place of ${m[2]} yet`);
  if ((m = /^(.+) has nothing to eat there$/.exec(what))) return end(`${where} has nothing for ${m[1]} yet`);
  if (what === "the guests have nothing of their own") return end(`${where} has nothing yet that suits the guests`);
  if ((m = /^(.+) comes back sooner than usual$/.exec(what))) return end(`${m[1]} comes back on ${where}, sooner than usual`);
  if ((m = /^(\d+) dishes to cook, more than (.+)$/.exec(what))) return end(`${where} has ${m[1]} dishes to cook, more than ${m[2]}`);
  if (what === "nothing to plan") return end(`${where} has nothing planned yet`);
  return end(`${where}: ${what}`);
}

const DAY_GAP = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (.+?): (.+)$/;
/** The same gap at one meal on several days said once, with its days ("Lunch on Mon, Tue and Wed: nothing for its Sabzi";
 *  all seven: "Lunch every day: ..."), where the first of them was; any other line as it is. */
export function gapsByMeal(unmet: string[]): string[] {
  const by = new Map<string, { slot: string; what: string; days: string[] }>();
  for (const u of new Set(unmet)) {
    const m = DAY_GAP.exec(u), k = m ? `${m[2]}|${m[3]}` : u;
    const g = by.get(k) ?? { slot: m?.[2] ?? "", what: m?.[3] ?? u, days: [] };
    if (m && !g.days.includes(m[1])) g.days.push(m[1]);
    by.set(k, g);
  }
  return [...by.values()].map((g) => !g.days.length ? g.what : g.days.length === 1 ? `${g.days[0]} ${g.slot}: ${g.what}`
    : `${g.slot} ${g.days.length === 7 ? "every day" : `on ${andList(g.days)}`}: ${g.what}`);
}
/** The planner's own notes on its week (a part with no dish of the family's yet, a dish back sooner than usual, a plate a dish
 *  short) are its own to sort out, never said to the family (B3: "Heads up: Fri tiffin has no poha yet" read as system text).
 *  Said: someone left with nothing they can eat, the guests, a meal with nothing planned, a cook's visit past her limit. */
const forTheFamily = (u: string): boolean => {
  const what = DAY_GAP.exec(u)?.[3] ?? u;
  return !/comes back sooner than usual|^nothing for its /.test(what);
};
/** What a plan could not keep, as the family reads it: a few plain sentences (a gap of several days of one meal said once),
 *  the rest counted. Null with none. */
export function gapsText(unmet: string[]): string | null {
  for (const u of unmet.filter((x) => !forTheFamily(x))) ruleImpact({ stage: "plan", rule: "messages.forTheFamily", quote: u, before: gapSentence(u), after: null, effect: "dropped" });
  const said = gapsByMeal(unmet.filter(forTheFamily)).map(gapSentence);
  if (!said.length) return null;
  const more = said.length - GAPS_SAID;
  return `Heads up: ${said.slice(0, GAPS_SAID).join(" ")}${more > 0 ? ` And ${more} more on the Week page.` : ""}`;
}

/** The Sunday message once the week is planned: Monday's meals and the link to the rest. `monday` is Monday's meals, empty when it has
 *  none. `unmet`: what the plan could not keep (the stepped plan's last resort), said plainly. */
export function weekMessage(i: { monday: MealView[]; link: string; unmet?: string[] }): string {
  const meals = i.monday.map((m) => (m.skip ? SKIP_WORDS[m.skip] : m.ordered_in ? "ordering in" : m.dishes.map(dishText).join(", "))).filter(Boolean);
  return [
    "Next week is planned.",
    `Monday: ${meals.length ? meals.join(" · ") : "nothing planned"}`,
    ...dishExtras(i.monday),
    ...(gapsText(i.unmet ?? []) ? ["", gapsText(i.unmet ?? [])!] : []),
    "",
    `The whole week: [Week page](${i.link})`,
    "Tell me anything to change.",
  ].join("\n");
}

/** One meal of the plan as the message says it. `aside`: the people whose food differs there, in their words (notes.ts
 *  mealAside: "Grandpa: two phulkas, no rice"), said after its dishes. */
export type PlanMeal = { slot: string; skip: string | null; note: string | null; aside?: string | null;
  /** Who usually eats it but not that day, said before the dishes (V2: "Lunch (Grandpa fasting, not eating): ..."). */ off?: string | null;
  /** A person's own dish at this meal, said after its dishes (owner, round 15: one meal, one line). */ specials?: { who: string[]; dishes: string[] }[];
  dishes: { name: string; note: string | null; not_for?: string[]; for_people?: string[] }[] };
/** A person's own dish at a meal: ". Leo: curd rice". */
const specialsText = (m: Pick<PlanMeal, "specials">): string => (m.specials ?? []).filter((x) => x.dishes.length).map((x) => `. ${x.who.join(", ")}: ${x.dishes.map((d) => d.toLowerCase()).join(", ")}`).join("");
/** Who is not at a meal, said before its dishes so no one reads them as theirs. */
const offText = (m: Pick<PlanMeal, "off">): string => (m.off ? ` (${m.off})` : "");
/** A meal's dishes as its line says them (or its skip), with its aside after them. */
function mealText(m: Pick<PlanMeal, "skip" | "dishes" | "aside">): string {
  // A person's own dish is said after the meal's ("Dinner: Chapati, Palak dal. Leo: curd rice"), and the meal's dishes are
  // never said "not for" someone who has their own then (owner, round 15: one meal, one line).
  const own = m.dishes.filter((x) => x.for_people?.length && !forAll(x.for_people));
  const owners = new Set(own.flatMap((x) => x.for_people!.map((p) => p.toLowerCase())));
  const ownText = [...new Set(own.map((x) => x.for_people!.join(", ")))].map((who) => `. ${who}: ${own.filter((x) => x.for_people!.join(", ") === who)
    .map((x) => dishText({ name: x.name, portion_note: x.note }).replace(/^./, (c) => c.toLowerCase())).join(", ")}`).join("");
  const shared = m.dishes.filter((x) => !own.includes(x)).map((x) => dishText({ name: x.name, portion_note: x.note, not_for: (x.not_for ?? []).filter((p) => !owners.has(p.toLowerCase())) }));
  const head = m.skip ? SKIP_WORDS[m.skip as keyof typeof SKIP_WORDS] ?? "ordering in" : shared.join(", ") || (own.length ? "" : "nothing planned");
  const body = `${head}${m.aside ? ` (${m.aside})` : ""}`;
  return own.length ? `${body}${ownText}`.replace(/^\. /, "") : body;
}
/** What make_plan's message is made of: each day planned (`label`: "Monday"), its slot-days with their dishes (who a dish is
 *  not for, its note); the family's standing notes (said once); what could not be kept; the new dishes; the one question
 *  (planQuestion: meals short of dishes, calendar entries the plan could not read for meals), or null. */
export type PlanText = {
  /** The first line; none: "Your week is planned." (make_plan from a date: rangeTitle). */
  title?: string;
  days: { date?: string; label: string; meals: PlanMeal[] }[];
  standing: string[]; unmet: string[]; new_dishes: NewDish[]; question: string | null; link: string;
};

/** A new dish as the message names it: the family's dish it stands in for (`like`), when known, and where it is placed
 *  (`date`, `slot`: one entry a placement). Its name is `dish` (the kinds planner) or `name` (the older one). */
export type NewDish = { dish?: string; name?: string; like?: string | null; date?: string | null; slot?: string | null };
const newName = (n: NewDish): string => (n.dish ?? n.name ?? "").trim();
/** A new dish's text in the message, at most this long: its reason is never more than the dish it stands in for. */
export const NEW_DISH_TEXT_MAX = 60;
/** "Palak paneer (like your Sabzi)", or the name alone: the model's own reason is never pasted (owner, 25 Nov), and a text
 *  that would run past NEW_DISH_TEXT_MAX is the name alone. */
export function newDishText(n: NewDish, days: string[] = []): string {
  const name = newName(n), like = n.like?.trim();
  const on = days.length ? ` on ${andList(days)}` : "";
  const text = like && dishKey(like) !== dishKey(name) ? `${name} (like your ${like})` : name;
  return text.length <= NEW_DISH_TEXT_MAX ? text.replace(name, `${name}${on}`) : `${name}${on}`;
}

/** The new dishes, one entry a dish, its days in date order (short weekdays), the dishes by their first day. */
function newDishesText(news: NewDish[]): string[] {
  const by = new Map<string, { n: NewDish; dates: string[] }>();
  for (const n of news) {
    const k = dishKey(newName(n));
    if (!k) continue;
    const x = by.get(k) ?? { n, dates: [] };
    if (n.date && !x.dates.includes(n.date)) x.dates.push(n.date);
    if (!x.n.like && n.like) x.n = { ...x.n, like: n.like };
    by.set(k, x);
  }
  const first = (x: { dates: string[] }) => [...x.dates].sort()[0] ?? "9999";
  return [...by.values()].sort((a, b) => first(a).localeCompare(first(b)))
    .map((x) => newDishText(x.n, [...x.dates].sort().map((d) => weekdayOf(d))));
}

/** At most this many new dishes are named in the plan message; the rest are counted, for the week page. */
export const NEW_DISHES_NAMED = 3;
/** The named new dishes, the first NEW_DISHES_NAMED, and "and N more on the week page" past them. */
const namedNewText = (named: string[]): string => {
  const more = named.length - NEW_DISHES_NAMED;
  return more > 0 ? `${named.slice(0, NEW_DISHES_NAMED).join(", ")} and ${more} more on the week page` : named.join(", ");
};
/** The week's brand-new dishes (owner, 25 Nov): "New this week: Ragi puttu on Tue (like your Puttu), Beetroot poriyal on
 *  Thu (like your Beans poriyal)." and, when it is the message's one question, "OK to try these, or should I swap any?".
 *  Null with none. */
export function newThisWeekLine(news: NewDish[], ask: boolean): string | null {
  const named = newDishesText(news);
  if (!named.length) return null;
  const one = named.length === 1;
  return `New this week: ${namedNewText(named)}.${ask ? ` ${one ? "OK to try it, or should I swap it?" : "OK to try these, or should I swap any?"}` : ""}`;
}

/** A meal short of the family's dishes, as the plan's question names it ("dinner", "Leo's tiffin"), and whether new
 *  dishes were added there. */
export type ShortAsk = { meal: string; added: boolean };
/** A calendar entry the plan could not read for meals: its title, whose, and when ("Thu", "Mon to Wed"). */
export type EventAsk = { title: string; who: string | null; when: string };
/** At most this many calendar entries are named in the question; the rest are counted. */
export const EVENTS_NAMED = 3;
/** A planned dish whose fit for a person's rule is not known (one meaning model: unknown = plan and ask): "is the Kadhi OK for
 *  Grandpa, no egg". `tag`: the rule's ingredient tag; `allergy`: the rule is an allergy (asked first). */
export type CheckAsk = { dish: string; who: string; tag: string; allergy: boolean };
/** At most this many checks are named in the question; the rest are counted ("2 more to check on the week page"). */
export const CHECKS_NAMED = 3;

/** The plan's one question (owner, 25 Nov: at most one in the whole message), or null with nothing to ask: the meals short
 *  of dishes, named together ("I know only a few dishes for dinner and Leo's tiffin, so I've added some new ones. What
 *  else do you make for these?"), the dishes to check against someone's rule (spec §9.1: allergies first, then as given, by
 *  first date; CHECKS_NAMED named, the rest counted), the calendar entries it could not read, and a meal no template made
 *  work (`flagged`: its plain question, score/flags.ts), folded into the same question. */
export function planQuestion(o: { short: ShortAsk[]; events: EventAsk[]; checks?: CheckAsk[]; flagged?: string[] }): string | null {
  const plain = (s: string) => s.replace(/[?\n\r]+/g, " ").replace(/\s+/g, " ").trim();
  let lead = "";
  const asks: string[] = [];
  if (o.short.length) {
    const meals = o.short.map((s) => s.meal), added = o.short.filter((s) => s.added).map((s) => s.meal);
    lead = `I know only a few dishes for ${andList(meals)}${added.length === meals.length ? ", so I've added some new ones"
      : added.length ? `, so I've added some new ones for ${andList(added)}` : ""}. `;
    asks.push(`what else do you make for ${meals.length === 1 ? meals[0] : "these"}${added.length < meals.length ? ", or should I suggest a few" : ""}`);
  }
  const checks = [...(o.checks ?? [])].sort((a, b) => Number(b.allergy) - Number(a.allergy));
  if (checks.length) {
    const named = checks.slice(0, CHECKS_NAMED).map((c) => `is the ${plain(c.dish)} OK for ${plain(c.who)}, no ${plain(c.tag.replace(/_/g, " "))}`);
    const more = checks.length - named.length;
    asks.push(andList(more ? [...named, `${more} more to check on the week page`] : named));
  }
  // One entry on several days (a repeating one comes once per day) is named once, with its days.
  const byEntry = new Map<string, { title: string; who: string | null; when: string[] }>();
  for (const e of o.events) {
    const k = `${plain(e.title).toLowerCase()}|${(e.who ?? "").toLowerCase()}`;
    const x = byEntry.get(k) ?? { title: plain(e.title), who: e.who ? plain(e.who) : null, when: [] };
    if (!x.when.includes(e.when)) x.when.push(e.when);
    byEntry.set(k, x);
  }
  if (byEntry.size) {
    const all = [...byEntry.values()];
    const named = all.slice(0, EVENTS_NAMED).map((e) => `"${e.title}" (${[e.who, e.when.join(", ")].filter(Boolean).join(", ")})`);
    const more = all.length - named.length;
    asks.push(`${all.length === 1 ? "does" : "do"} ${andList(more ? [...named, `${more} more`] : named)} change who eats at home`);
  }
  for (const q of o.flagged ?? []) asks.push(`${plain(q).charAt(0).toLowerCase()}${plain(q).slice(1)}`);
  return asks.length ? `${lead}${capital(asks.join(", and "))}?` : null;
}
/** What a later change's message is made of (changeMessage): each slot-day planned again (`label`: "Tuesday Lunch") with its
 *  dishes, the new ones, what could not be kept, its one question, and the Week page. */
export type ChangeText = { meals: ({ label: string; note?: string | null;
  /** A meal the family asked for as it already is: its plate shown, never said as updated. */ unchanged?: true } & Pick<PlanMeal, "skip" | "dishes" | "aside" | "off">)[]; unmet: string[]; new_dishes: NewDish[];
  question?: string | null; link: string;
  /** One short line for each point of the family's that needed no change or is not done yet. */ points?: string[] };
/** What a later change re-planned (spec §6), as the agent sends it: each slot-day planned again with its dishes, the new ones
 *  ("New this week: Rava uttapam (Sat)"), what could not be kept, its one question (planQuestion's checks for the dishes it
 *  placed: asked right away, owner 26 Nov), the meals asked for as they already are (their plates, never "updated"), the lines of
 *  points that needed no change or are not done, and the Week page. */
export function changeMessage(t: ChangeText): string {
  const line = (m: ChangeText["meals"][number]) => `${capital(m.label)}${offText(m)}: ${mealText(m)}${m.note ? `. ${m.note}` : ""}`;
  const updated = t.meals.filter((m) => !m.unchanged), asIs = t.meals.filter((m) => m.unchanged);
  const lines = updated.length ? ["Updated the plan:", ...updated.map(line)] : [];
  const block = (...xs: string[]) => lines.push(...(lines.length ? [""] : []), ...xs);
  if (asIs.length) block(...asIs.map(line));
  if (t.points?.length) block(...t.points);
  const news = newInChangeText(t.new_dishes);
  if (news) block(news);
  const gaps = gapsText(t.unmet);
  if (gaps) block(gaps);
  if (t.question) block(t.question);
  block(`The whole week: [Week page](${t.link})`);
  return lines.join("\n");
}
/** A change's new dishes, each with its days: "New this week: Rava uttapam (Sat), Beetroot poriyal (Tue and Thu)." Null with none. */
function newInChangeText(news: NewDish[]): string | null {
  const by = new Map<string, { name: string; days: string[] }>();
  for (const n of news) {
    const name = newName(n), k = dishKey(name);
    if (!k) continue;
    const x = by.get(k) ?? { name, days: [] };
    if (n.date && !x.days.includes(n.date)) x.days.push(n.date);
    by.set(k, x);
  }
  const named = [...by.values()].map((x) => (x.days.length ? `${x.name} (${andList([...x.days].sort().map((d) => weekdayOf(d)))})` : x.name));
  return named.length ? `New this week: ${named.join(", ")}.` : null;
}
/** Several changes of one message said as one (owner, 28 Nov: one block, never one per change): their meals in order, a meal
 *  planned twice as it was planned last, in its first place; what could not be kept and the new dishes once; the first
 *  question and the first Week page. Null with none. */
export function joinChanges(ts: ChangeText[]): ChangeText | null {
  if (!ts.length) return null;
  const meals: ChangeText["meals"] = [];
  for (const m of ts.flatMap((t) => t.meals)) {
    const at = meals.findIndex((x) => x.label.toLowerCase() === m.label.toLowerCase());
    if (at >= 0) meals[at] = m; else meals.push(m);
  }
  const points = [...new Set(ts.flatMap((t) => t.points ?? []))];
  return { meals, unmet: [...new Set(ts.flatMap((t) => t.unmet))], new_dishes: ts.flatMap((t) => t.new_dishes), question: ts.find((t) => t.question)?.question ?? null,
    link: ts[0].link, ...(points.length ? { points } : {}) };
}

/** A meal's note (a fast) on this many days or more is said once, under "All week", not on each day. A dish's own note ("no
 *  cashews for Leo") stays on its dish: it holds for that dish, never the whole week. */
const ALL_WEEK_DAYS = 3;

/** The plan's message (spec §5.6): the week by day, the standing notes once ("All week"), what could not be kept and the
 *  one question; then the Week page. The one question (owner, 25 Nov) is planQuestion's when there is one: a meal short of
 *  dishes or a calendar entry changes what is planned at all, and each new dish is asked about again the evening before it
 *  is cooked, so then the new dishes are only named. Else it is the new dishes' "OK to try these, or should I swap any?". */
export function planMessage(t: PlanText): string {
  const lines = planDaysLines(t);
  const news = mostlyNew(t) ? suggestionsLine(!t.question) : newThisWeekLine(t.new_dishes, !t.question);
  if (news) lines.push("", news);
  if (t.question) lines.push("", t.question);
  lines.push("", `The whole week: [Week page](${t.link})`, "Tell me anything to change.");
  return lines.join("\n");
}

/** The line a plan made while setting up ends on, in place of the new dishes: every dish is open to a swap. */
export const SETUP_SWAP_LINE = "Suggestions for now: tell me what to swap.";
/** A plan made while setting up (the first 3 days, then the next 4), short enough for one WhatsApp message: the days, the
 *  standing notes and the gaps, one line that the dishes are suggestions, the one question when there is one, the Week link. */
export function setupPlanMessage(t: PlanText): string {
  return [...planDaysLines(t), "", SETUP_SWAP_LINE, ...(t.question ? [t.question] : []), `[Week page](${t.link})`].join("\n");
}

/** The plan's title, its days with their meals, the standing notes once ("All week") and the gaps. */
function planDaysLines(t: PlanText): string[] {
  const daysWith = new Map<string, Set<string>>();
  const seen = (note: string | null, day: string) => { if (note) daysWith.set(note, (daysWith.get(note) ?? new Set()).add(day)); };
  for (const d of t.days) for (const m of d.meals) seen(m.note, d.label);
  const allWeek = [...daysWith].filter(([, ds]) => ds.size >= ALL_WEEK_DAYS).map(([n]) => n);
  const shown = (note: string | null) => (note && !allWeek.includes(note) ? note : null);
  const lines = [t.title ?? "Your week is planned."];
  for (const d of t.days) {
    if (!d.meals.length) continue;
    lines.push("", `*${d.label}*`);
    for (const m of d.meals) {
      // Only the plan's one question ends in "?": a note the model wrote as a question does not.
      lines.push(`${capital(m.slot)}${offText(m)}: ${mealText(m)}${specialsText(m)}${shown(m.note) ? `. ${m.note}` : ""}`.replace(/\?+\s*$/, "."));
    }
  }
  const standing = [...new Set([...t.standing, ...allWeek])];
  if (standing.length) lines.push("", `All week: ${standing.map((x) => x.replace(/[.?\s]+$/, "")).join(". ")}.`);
  const gaps = gapsText(t.unmet);
  if (gaps) lines.push("", gaps);
  return lines;
}

/** Are most of the plan's dishes new to the family (a first plan, before their own dishes are known): then they are said to
 *  be suggestions once, never listed one by one (e2e 27 Nov: a 13-dish "New this week" list). */
function mostlyNew(t: PlanText): boolean {
  const all = new Set(t.days.flatMap((d) => d.meals.flatMap((m) => m.dishes.map((x) => dishKey(x.name)))));
  const fresh = new Set(t.new_dishes.map((n) => dishKey(newName(n))).filter((k) => all.has(k)));
  return fresh.size >= 3 && fresh.size * 2 >= all.size;
}
const suggestionsLine = (ask: boolean): string =>
  `These are suggestions for now, as I don't know your usual dishes yet.${ask ? " Tell me what you usually make, or what to swap." : ""}`;

/** The first line of a plan from a date: "Friday to Sunday is planned.", "Saturday is planned."; a range of more than a week
 *  names the dates ("Fri 27 Nov to Thu 10 Dec is planned."). */
export function rangeTitle(from: string, to: string): string {
  const long = to > addDays(from, 6);
  const name = (d: string) => (long ? dayLabel(d) : weekdayLong(d));
  return from === to ? `${name(from)} is planned.` : `${name(from)} to ${name(to)} is planned.`;
}

/** The weeks' parts of a plan from a date as one message's text: their days in order (named by date when the range runs past a
 *  week, so no weekday comes twice), the standing notes and what could not be kept once, the first question, the first week's link. */
export function joinPlanTexts(texts: PlanText[], title: string): PlanText {
  const uniq = (xs: string[]) => [...new Set(xs)];
  const days = texts.flatMap((t) => t.days);
  const dated = days.map((d) => d.date).filter((d): d is string => !!d).sort();
  const long = dated.length > 1 && dated.at(-1)! > addDays(dated[0], 6);
  return { title, days: long ? days.map((d) => (d.date ? { ...d, label: dayLabel(d.date) } : d)) : days, standing: uniq(texts.flatMap((t) => t.standing)),
    unmet: uniq(texts.flatMap((t) => t.unmet)), new_dishes: texts.flatMap((t) => t.new_dishes), question: texts.find((t) => t.question)?.question ?? null,
    link: texts[0]?.link ?? "" };
}

/** A time of day as it reads inside a sentence: "3", "7:30" (no am or pm). */
const bare = (time: string): string => clockText(time).replace(/ [ap]m$/, "");
const partOfDay = (time: string): string => { const h = Number(time.split(":")[0]); return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening"; };

/** The how-to-use message, sent once with the first week. `times` are when the plan and the two reminders really run, as "HH:MM";
 *  `everyday` are the things the family buys every day or two on the apps (subscriptions left out): the first two are named as
 *  what goes in the cart when due; with none known yet, none is named. */
export function introText(times: { plan: string; afternoon: string; evening: string }, everyday: string[]): string {
  const named = andList(everyday.slice(0, 2));
  const each = `each time I put what is due in the cart${named ? `, like your ${named},` : ""} and mention anything that may be running low.`;
  return [
    "How it works:",
    `• Every Sunday ${partOfDay(times.plan)} I plan the week. Change any meal by telling me, or in the app (Week).`,
    `• Every day at ${bare(times.afternoon)} I check tonight's dinner and at ${bare(times.evening)} tomorrow's meals; ${each} Reply and I order it together. Nothing is ordered until you reply.`,
    "• Saw a recipe on Instagram or YouTube? Share it here and say \"save this\"; I'll keep it and can plan it in.",
    "• Times can be changed, and you can tell me to order without asking.",
  ].join("\n");
}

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
