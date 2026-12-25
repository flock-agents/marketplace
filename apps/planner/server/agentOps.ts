// The app's operations for its agent (flock.app.json agentInterface.operations; Flock puts them in the paired agent's
// context and relays the api tool's `POST /api/apps/<app>/ops/<name>` here). The app owns how its agent works: each operation
// is a thin door onto the app's own route, so validation, change hooks and recomputes stay in one place, and every write
// is stamped as the agent's (x-flock-agent) exactly as a direct call would be. How to use them is the app's skill (skills/planner).
import type { Hono } from "hono";
import type { OpHandler } from "@flock/app-sdk";
import { callsSince, modelStats } from "./model";

type Call = { method: "GET" | "POST" | "PATCH" | "DELETE"; path: string; body?: unknown };
type Route = (p: Record<string, unknown>) => Call | { error: string; code: string; status: number };

/** Each operation: where it goes in the app's own API. */
export const ROUTES: Record<string, Route> = {
  set_shopping_apps: (p) => ({ method: "POST", path: "/api/family/shopping-apps", body: p }),
  status: (p) => ({ method: "POST", path: "/api/setup/status", body: p }),
  // A joiner's own grocery apps, kept per person (core/joinerSetup.ts): joiner ctx only, never the household's apps.
  joiner_apps: (p) => ({ method: "POST", path: "/api/setup/joiner-apps", body: p }),
  // The meals (core/routes.ts): tell reads the setup's chat lines, or saves one lasting preference as given (or removes one);
  // plan plans some days or a week; update_plan changes the meals a request names; get_plan reads the plan and what is saved.
  tell: (p) => ({ method: "POST", path: "/api/tell", body: p }),
  plan: (p) => ({ method: "POST", path: "/api/plan", body: p }),
  update_plan: (p) => ({ method: "POST", path: "/api/update-plan", body: p }),
  // Meals not planned, and who eats at home, on dates: saved as given, nothing planned again (core/mealDays.ts).
  skip_meals: (p) => ({ method: "POST", path: "/api/skip-meals", body: p }),
  set_eating: (p) => ({ method: "POST", path: "/api/set-eating", body: p }),
  get_plan: (p) => ({ method: "POST", path: "/api/get-plan", body: p }),
  // New dishes for a need, checked and with numbers; saves nothing until a keep (core/find.ts).
  search_meal_options: (p) => ({ method: "POST", path: "/api/search-meal-options", body: p }),
  // Nutrition tracking on or off for the whole family (round 4: no read, no plan; turned on, portions are assumed and read back):
  // core/cycle.ts setTracking.
  set_tracking: (p) => ({ method: "POST", path: "/api/tracking", body: p }),
  import_order_history: (p) => ({ method: "POST", path: "/api/order-history", body: p }),
  read_until: (p) => ({ method: "POST", path: "/api/order-history/read-until", body: p }),
  record_bought_outside: (p) => ({ method: "POST", path: "/api/items/outside", body: p }),
  set_item: (p) => ({ method: "POST", path: "/api/items", body: p }),
  merge_items: (p) => ({ method: "POST", path: "/api/items/merge", body: p }),
  set_subscription: (p) => ({ method: "POST", path: "/api/items/subscription", body: p }),
  // Refill reminders on or off: their answer to the planner's "remind you when things might be running out?" (refill.ts).
  set_refill_reminders: (p) => ({ method: "POST", path: "/api/refill-reminders", body: p }),
  get_reminder: (p) => typeof p.which === "string"
    ? { method: "POST", path: `/api/reminders/${encodeURIComponent(p.which)}`, body: p.date === undefined ? {} : { date: p.date } }
    : { error: "which is required: morning or prep", code: "APP_REFUSED", status: 400 },
  // The agent asked the open question a daily message gave it (questions.ts).
  question_asked: (p) => ({ method: "POST", path: "/api/questions/asked", body: p }),
  set_reminder_time: (p) => ({ method: "POST", path: "/api/reminder-time", body: p }),
  get_cart: (p) => ({ method: "GET", path: p.app == null ? "/api/carts" : `/api/carts?app=${encodeURIComponent(String(p.app))}` }),
  set_cart_line: (p) => ({ method: "POST", path: "/api/carts/line", body: p }),
  sync_cart: (p) => typeof p.order_id === "string" && p.order_id
    ? { method: "POST", path: `/api/carts/${encodeURIComponent(p.order_id)}/sync`, body: p }
    : { error: "order_id is required: the cart's order_id from get_cart", code: "APP_REFUSED", status: 400 },
  order_cart: (p) => typeof p.app === "string" && p.app.trim()
    ? { method: "POST", path: `/api/carts/${encodeURIComponent(p.app.trim())}/order`, body: p }
    : { error: "app is required: the shopping app whose cart she said yes to", code: "APP_REFUSED", status: 400 },
  record_order: (p) => typeof p.order_id === "string" && p.order_id
    ? { method: "POST", path: `/api/orders/${encodeURIComponent(p.order_id)}/record`, body: p }
    : { error: "order_id is required: the order_id order_cart answered", code: "APP_REFUSED", status: 400 },
  cancel_order: (p) => typeof p.order_id === "string" && p.order_id
    ? { method: "POST", path: `/api/orders/${encodeURIComponent(p.order_id)}/cancel`, body: p }
    : { error: "order_id is required: the order_id order_cart answered", code: "APP_REFUSED", status: 400 },
  remember_product: (p) => ({ method: "POST", path: "/api/products", body: p }),
  // The planner's own reads of a shop's past orders (shopReads.ts): shop_connected is Flock's, the rest the agent's.
  shop_connected: (p) => ({ method: "POST", path: "/api/shop-reads/connected", body: p }),
  read_orders: (p) => ({ method: "POST", path: "/api/shop-reads/read", body: p }),
  orders_page: (p) => ({ method: "POST", path: "/api/shop-reads/page", body: p }),
  read_status: () => ({ method: "POST", path: "/api/shop-reads/status", body: {} }),
  save_recipe: (p) => ({ method: "POST", path: "/api/recipes/save", body: p }),
  set_dish_video: (p) => ({ method: "POST", path: "/api/dish-book/video", body: p }),
};

/** Each operation's fields, exactly as its route reads them (the guide and the manifest name the same: manifest.test.ts holds
 *  them equal). A field outside the list is refused with the list, so a guessed field never passes unread. `need`: the fields
 *  it cannot do without; `flock`: fields Flock itself adds to the call, taken but never named to the agent. */
export const FIELDS: Record<string, { fields: string[]; need?: string[]; flock?: string[] }> = {
  set_shopping_apps: { fields: ["main", "fallback", "connected", "signed_in", "disconnected"] },
  status: { fields: ["person"] },
  joiner_apps: { fields: ["apps", "connect_offered"] },
  plan: { fields: ["from", "days", "week_start", "replan"] },
  update_plan: { fields: ["change", "meals"], need: ["change", "meals"] },
  skip_meals: { fields: ["from", "to", "weekdays", "meals", "reason", "undo"], need: ["from"] },
  set_eating: { fields: ["who", "eating", "from", "to", "meals"], need: ["who", "eating", "from"] },
  get_plan: { fields: ["from", "days"] },
  search_meal_options: { fields: ["who", "need", "meals", "keep"] },
  set_tracking: { fields: ["on", "who"], need: ["on"] },
  // chat: Flock adds the setup chat's lines to the setup's update operation itself; lines or chat carries what was said.
  tell: { fields: ["lines", "butler", "who", "meals", "what", "kind", "target", "remove"], flock: ["chat"] },
  import_order_history: { fields: ["app", "account", "orders"], need: ["app", "orders"] },
  read_until: { fields: ["app", "account"], need: ["app"] },
  record_bought_outside: { fields: ["item", "date"], need: ["item"] },
  set_item: { fields: ["item", "group", "usual_amount", "unit", "every_days", "follows_plan", "dont_ask", "snooze_days"], need: ["item"] },
  merge_items: { fields: ["items", "into"], need: ["items"] },
  set_subscription: { fields: ["item", "source", "active"], need: ["item", "active"] },
  get_reminder: { fields: ["which", "date"], need: ["which"] },
  question_asked: { fields: ["id"], need: ["id"] },
  set_reminder_time: { fields: ["time", "which"], need: ["time"] },
  set_refill_reminders: { fields: ["on"], need: ["on"] },
  get_cart: { fields: ["app"] },
  set_cart_line: { fields: ["item", "qty", "app", "source", "for_note", "for_date", "product_id", "name_on_app", "pack", "price", "image"], need: ["item", "qty"] },
  sync_cart: { fields: ["order_id", "lines", "total", "delivery_gap", "outside_lines"], need: ["order_id", "lines"] },
  order_cart: { fields: ["app"], need: ["app"] },   // picks and seen are the Order button's, sent by the page itself
  record_order: { fields: ["order_id", "placed", "paid", "app_order_ref", "total"], need: ["order_id"] },
  cancel_order: { fields: ["order_id"], need: ["order_id"] },
  remember_product: { fields: ["item", "app", "product_id", "name_on_app", "pack", "pack_amount", "pack_unit", "price", "image"], need: ["item", "app", "product_id", "name_on_app"] },
  shop_connected: { fields: ["app", "name", "account", "skill", "routine", "how"], need: ["app", "routine", "how"] },
  read_orders: { fields: ["app", "account"], need: ["app"] },
  orders_page: { fields: ["read", "page", "orders", "next", "done", "failed", "retry"], need: ["read", "page", "orders"] },
  read_status: { fields: [] },
  save_recipe: { fields: ["recipe_id", "name", "links", "notes", "ingredients", "tags", "for", "thumbnail"] },
  set_dish_video: { fields: ["dish", "dish_id", "url", "title", "thumbnail", "remove"] },
};


/** How alike two names are: shared words count most, then the edit distance between them. Lower is closer. */
function distance(a: string, b: string): number {
  const wa = a.toLowerCase().split(/[_\s-]+/), wb = b.toLowerCase().split(/[_\s-]+/);
  const shared = wa.filter((w) => wb.includes(w)).length;
  const s = a.toLowerCase(), t = b.toLowerCase();
  let prev = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i++) {
    const cur = [i];
    for (let j = 1; j <= t.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[t.length] - shared * 3;
}
/** The closest of `names` to `given`, when it is close enough to be what was meant. */
export function closest(given: string, names: string[]): string | null {
  let best: string | null = null, score = Infinity;
  for (const n of names) { const d = distance(given, n); if (d < score) { score = d; best = n; } }
  return best !== null && score <= Math.max(3, Math.ceil(given.length / 2)) ? best : null;
}
/** Words an agent reaches for that name another operation: "save" and "add" a dish video is set_dish_video. */
const OP_WORDS: Record<string, string> = { save: "set", add: "set", update: "set", create: "set", change: "set", edit: "set", put: "set" };

/** The prefix Flock gives this app's operations as the Butler's tools. */
const TOOL_PREFIX = /^planner_/i;

const fieldList = (op: string) => (FIELDS[op].fields.length ? FIELDS[op].fields.join(", ") : "none");

/** The answer to an operation the app does not have: the closest one and its fields. (Flock answers an undeclared name itself
 *  today; this is the text for when it asks the app.) */
export function unknownOperation(name: string): { error: string; code: string; status: number } {
  // The Butler's tool name (planner_plan) is the operation's name with the app's prefix: plan.
  const swapped = name.replace(TOOL_PREFIX, "").split("_").map((w) => OP_WORDS[w.toLowerCase()] ?? w).join("_");
  const known = Object.keys(FIELDS);
  const near = known.includes(swapped) ? swapped : closest(swapped, known) ?? closest(name, known);
  const hint = near ? ` Did you mean ${near}? Its fields: ${fieldList(near)}.` : "";
  return { error: `${name} is not an operation of this app.${hint} The operations: ${known.join(", ")}.`, code: "UNKNOWN_OP", status: 404 };
}

/** The fields sent that the operation does not take, and the ones it needs that are missing: refused with its whole field list. */
export function checkFields(op: string, p: Record<string, unknown>): { error: string; code: string; status: number } | null {
  const spec = FIELDS[op];
  if (!spec) return null;
  const wrong = Object.keys(p).filter((k) => !spec.fields.includes(k) && !(spec.flock ?? []).includes(k));
  const missing = (spec.need ?? []).filter((k) => p[k] === undefined || p[k] === null);
  if (!wrong.length && !missing.length) return null;
  const said: string[] = [];
  for (const k of wrong) {
    const near = closest(k, spec.fields);
    said.push(`${op} does not take ${k}${near ? ` (did you mean ${near}?)` : ""}.`);
  }
  if (missing.length) said.push(`${op} needs ${missing.join(", ")}.`);
  return { error: `${said.join(" ")} Its fields: ${fieldList(op)}. Send it again with those only.`, code: "APP_REFUSED", status: 400 };
}

/** The operations that answer `timing` { ms, model_calls }: the ones that may plan or read with a model. */
const TIMED = new Set(["tell", "plan", "update_plan", "search_meal_options"]);

/** The headers Flock set on the op, passed on to the app's own route as a direct call would carry them: the agent, and for a
 *  joiner's setup who is asking (x-flock-person-id, x-flock-setup-role, x-flock-private-setup, from the SDK ctx; read loosely,
 *  so an older SDK still works). Never from the payload. */
export function flockHeaders(ctx: unknown): Record<string, string> {
  const c = (ctx ?? {}) as { agentId?: unknown; personId?: unknown; setupRole?: unknown; privateSetup?: unknown };
  const out: Record<string, string> = {};
  const put = (k: string, v: unknown) => { if (typeof v === "string" && v) out[k] = v; };
  put("x-flock-agent", c.agentId); put("x-flock-person-id", c.personId);
  if (c.setupRole === "joiner") out["x-flock-setup-role"] = "joiner";
  if (c.privateSetup === "email" || c.privateSetup === "whatsapp") out["x-flock-private-setup"] = c.privateSetup;
  return out;
}

/** The operation names, for the manifest test: every declared operation has a handler. */
export const OPERATION_NAMES = Object.keys(ROUTES);

export function agentOps(hono: () => Hono<any>): Record<string, OpHandler> {
  const caller = (ctx: unknown) => async (c: Call) => {
    const headers: Record<string, string> = { "Content-Type": "application/json", ...flockHeaders(ctx) };
    const res = await hono().request(c.path, { method: c.method, headers, body: c.body === undefined ? undefined : JSON.stringify(c.body) });
    const text = await res.text();
    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* a non-JSON answer is passed on as text */ }
    return { status: res.status, body: body as any };
  };
  const ops: Record<string, OpHandler> = {};
  for (const [name, route] of Object.entries(ROUTES)) {
    ops[name] = async (payload, ctx) => {
      const bad = checkFields(name, payload ?? {});
      if (bad) return bad;
      const c = route(payload ?? {});
      if ("error" in c) return c;
      const started = Date.now(), calls = modelStats.calls, byPurpose = { ...modelStats.byPurpose };
      const res = await caller(ctx)(c);
      // How long it took and how many model calls it made, by purpose, for diagnosis (perf, 27 Nov), and logged.
      if (TIMED.has(name) && res.body && typeof res.body === "object" && !Array.isArray(res.body)) {
        const made = modelStats.calls - calls, by = callsSince(byPurpose);
        res.body = { ...res.body, timing: { ms: Date.now() - started, model_calls: made, by_purpose: by } };
        if (made) console.log(`[planner] ${name}: ${made} model call${made === 1 ? "" : "s"} (${Object.entries(by).map(([k, n]) => `${k} ${n}`).join("; ")})`);
      }
      // A refusal the route gave its own code (NEEDS_NAME) keeps it, so the agent can tell what to do about it.
      if (res.status >= 400) {
        const refusal = typeof res.body === "object" && res.body ? res.body : null;
        return { error: refusal ? (refusal.reason ?? refusal.error ?? "refused") : String(res.body),
          code: typeof refusal?.code === "string" ? refusal.code : "APP_REFUSED", status: res.status, detail: res.body };
      }
      return res.body;
    };
  }
  return ops;
}
