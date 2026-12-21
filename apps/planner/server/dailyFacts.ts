// What the daily message is about, as facts for the agent (reminder.ts builds them): never text to send. Data in, data out:
// nothing here reads the database.
import { lastTimeText, dishKey } from "./dishText";
import { SHARE_RULE } from "./core/shareRule";
import type { MealFact } from "./core/render";
import type { MealView } from "./meals";

type Line = { item: string; name_on_app?: string | null; qty?: number | null; price?: number | null };
/** One thing on a cart: `price` is for one of `qty`, left out when the app does not know it. */
export type CartItem = { item: string; name_on_app?: string; qty: number; price?: number };
export const cartItem = (l: Line): CartItem => ({ item: l.item, ...(l.name_on_app ? { name_on_app: l.name_on_app } : {}), qty: l.qty ?? 1,
  ...(l.price != null ? { price: l.price } : {}) });
/** What the lines cost, or null when there are none or one has no price (a part total would read as the whole). */
export const totalOf = (lines: readonly Line[]): number | null =>
  lines.length && lines.every((l) => l.price != null) ? lines.reduce((sum, l) => sum + (l.qty ?? 1) * l.price!, 0) : null;

/** Tomorrow's cart on one shop: what is new on it, what was on it already (kept until ordered), and the whole cart's cost. */
export type CartFact = { app: string; items: CartItem[]; from_before?: CartItem[]; total?: number };
/** A cart being ordered now without asking (the family's setting). */
export type OrderedFact = { order_id: string; app: string; items: CartItem[]; total?: number };
/** What the planner needs to hear from them: what to find out, why it matters, and what to do with the answer. */
export type OpenQuestion = { id: string; find_out: string; why: string; then: string };
/** What the cook should know about a dish: how it went last time, its video. */
export type DishNote = { dish: string; last_time?: string; video?: string };

export type DailyFacts = { meals?: MealFact[]; dish_notes?: DishNote[]; prep?: string[]; prep_assumed?: string[]; cart?: CartFact[];
  free_delivery_short?: { app: string; rupees: number }; ordered?: OrderedFact[]; notes?: string[]; open_questions?: OpenQuestion[]; week_link?: string };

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

const PREP_SAY = `\`prep\`: what has to be done at home this evening for the meals ahead; ${PREP_ASSUMED_SAY}. `;
const MORNING_SAY =
  "`meals`: every meal of tomorrow with its dishes, whom a dish is for when it is not for everyone; `dish_notes`: how a dish went last time, or its video, for whoever cooks. "
  + "`cart`: what is on tomorrow's cart at each app (`items` new, `from_before` still there from earlier; `total` the whole cart, missing when only the checkout knows it: never guess one), "
  + "`free_delivery_short`: rupees missing for free delivery. Nothing on `cart` is ordered until they say so, and they can take off or add anything. "
  + "`ordered`: carts being ordered now without asking, as they set it. ";
const REST_SAY = "`notes`: things worth knowing. `open_questions`: what the Meal Planner would like to know (`find_out`, `why`), given to you once; ask it in your own words, and do `then` with the answer. "
  + "Beside an open cart, word it so that a plain yes can mean only one of the two. `week_link`: the Week page, sent as [Week page](week_link). ";

/** What the message's facts are and what they are for. */
export const dailySay = (which: "morning" | "prep"): string =>
  (which === "prep" ? "`facts` is tonight's prep, so that nobody finds out too late. " + PREP_SAY
    : "`facts` is tomorrow, so the family knows what is planned and has the day to change it or to order. " + MORNING_SAY + PREP_SAY + REST_SAY) + SHARE_RULE;
