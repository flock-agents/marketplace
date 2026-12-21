// What the daily message is about, as facts for the agent (reminder.ts builds them): never text to send. Data in, data out:
// nothing here reads the database.
import { lastTimeText, dishKey } from "./dishText";
import { copiesEvening } from "./db/constants";
import { PLATE_NOTES_SAY, SHARE_RULE } from "./core/shareRule";
import type { PrepFact } from "./core/prep";
import type { MealFact } from "./core/render";
import type { MealView } from "./meals";

type Line = { item: string; name_on_app?: string | null; qty?: number | null; price?: number | null; for_date?: string | null };
/** The meal something is for. */
export type ForMeal = { date: string; day: string; meal: string };
/** One thing on a cart: `price_estimate` for one of `qty`, `for_meal` the meal that needs it, `for_date` when it is for a later
 *  day than the cart it is listed on. */
export type CartItem = { item: string; name_on_app?: string; qty: number; price_estimate: number | null; for_meal?: ForMeal; for_date?: string };

/** An app copied ahead tells its prices before the checkout; any other app's are known only there. */
const estimate = (app: string, rupees: number | null | undefined): number | null => (rupees != null && copiesEvening(app) ? Math.round(rupees) : null);
export const cartItem = (app: string, l: Line): CartItem =>
  ({ item: l.item, ...(l.name_on_app ? { name_on_app: l.name_on_app } : {}), qty: l.qty ?? 1, price_estimate: estimate(app, l.price) });
/** What the lines cost by the prices last seen, or null when one has none (a part total would read as the whole) or only the
 *  app's checkout knows them. The checkout's total is the real one. */
export const totalEstimate = (app: string, lines: readonly Line[]): number | null =>
  lines.length && lines.every((l) => l.price != null) ? estimate(app, lines.reduce((sum, l) => sum + (l.qty ?? 1) * l.price!, 0)) : null;

/** The open cart on one shop, for `for_date`: what is new on it, what was on it already, and what waits for a later day. An order
 *  takes all of it, so the estimate is of all of it. `free_delivery_short`: the rupees this cart is missing. */
export type CartFact = { app: string; for_date: string; day: string; items: CartItem[]; from_before?: CartItem[]; for_later?: CartItem[];
  total_estimate: number | null; free_delivery_short?: number };
/** A cart being ordered now without asking (the family's setting). */
export type OrderedFact = { order_id: string; app: string; items: CartItem[]; total_estimate: number | null };
/** What the planner needs to hear from them: what to find out, why it matters, and what to do with the answer. */
export type OpenQuestion = { id: string; find_out: string; why: string; then: string };
/** What the cook should know about a dish: how it went last time, its video. */
export type DishNote = { dish: string; last_time?: string; video?: string };

export type DailyFacts = { meals?: MealFact[]; dish_notes?: DishNote[]; prep?: PrepFact[]; prep_assumed?: string[]; cart?: CartFact[];
  ordered?: OrderedFact[]; notes?: string[]; open_questions?: OpenQuestion[]; week_link?: string };

/** The facts without the fields that hold nothing. */
export const filled = (f: DailyFacts): DailyFacts =>
  Object.fromEntries(Object.entries(f).filter(([, v]) => (Array.isArray(v) ? v.length > 0 : v != null))) as DailyFacts;

/** The meals' dishes that have something to say, each once. */
export function dishNotes(meals: readonly Pick<MealView, "ordered_in" | "dishes">[]): DishNote[] {
  const out = new Map<string, DishNote>();
  for (const d of meals.flatMap((m) => (m.ordered_in ? [] : m.dishes))) {
    const last = lastTimeText(d.last_time), video = d.video?.url;
    if ((last || video) && !out.has(dishKey(d.name))) out.set(dishKey(d.name), { dish: d.name, ...(last ? { last_time: last } : {}), ...(video ? { video } : {}) });
  }
  return [...out.values()];
}

/** What a prep kind that is only assumed to be made at home means, wherever `prep_assumed` is given. */
export const PREP_ASSUMED_SAY = "`prep_assumed`: that they make these at home is only assumed; if they buy them ready, they go on the cart instead, so it is worth finding out";

const PREP_SAY = `\`prep\`: what has to be done at home (\`task\`), on which \`evening\` and for which meal; ${PREP_ASSUMED_SAY}. `;
const MORNING_SAY =
  "`meals`: every meal of `date` with all its dishes, whom a meal or a dish is for or not for when it is not everyone's; " + PLATE_NOTES_SAY + "; `dish_notes`: how a dish went last time, or its video, for whoever cooks. "
  + "`cart`: the open cart at each app: `items` new for `for_date`, `from_before` still there from earlier, `for_later` for a later day; an order takes them all. "
  + "`price_estimate` (for one) and `total_estimate` (the whole cart) are the last prices seen, so say about; null: only the app's checkout knows, so say no price. `free_delivery_short`: rupees this cart is missing for free delivery. "
  + "Nothing on `cart` is ordered until they clearly say so for that cart, and they can take off or add anything. "
  + "`ordered`: carts being ordered now without asking, as they set it. ";
const REST_SAY = "`notes`: things worth knowing. `open_questions`: at most one thing the Meal Planner would like to know (`find_out`, `why`). "
  + "When you ask it, ask in your own words, worded so that a yes can only be the answer to it and never to an open cart, call question_asked { id } then, and do `then` with their answer; one you do not ask comes again another morning. "
  + "`week_link`: the Week page, sent as [Week page](week_link). ";
/** A wake can be held past midnight. */
const DATES_SAY = "Go by the dates given, not by today or tomorrow: this can reach you late. ";

/** What the message's facts are and what they are for. */
export const dailySay = (which: "morning" | "prep"): string =>
  (which === "prep" ? "`facts` is the prep to do at home this `evening`, so that nobody finds out too late. " + PREP_SAY
    : "`facts` is about the day `date`, so the family knows what is planned and has the time to change it or to order. " + MORNING_SAY + PREP_SAY + REST_SAY) + DATES_SAY + SHARE_RULE;
