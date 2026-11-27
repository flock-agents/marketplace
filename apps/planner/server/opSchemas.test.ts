// Each operation as a typed tool (flock.app.json agentInterface.operations[].input and .use): Flock exposes every operation
// with an input schema as a tool of its own and checks a call against it before the call. So each schema must say exactly
// what the handler takes (agentOps.ts FIELDS: the same fields, the same required ones), a real family's calls must fit it,
// and the handler must take those same calls.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { checkFields, FIELDS } from "./agentOps";
import { boot } from "./testkit";

type Schema = { type?: string | string[]; enum?: unknown[]; properties?: Record<string, Schema>; required?: string[]; additionalProperties?: boolean;
  items?: Schema; minItems?: number; minimum?: number; maximum?: number; exclusiveMinimum?: number; description?: string };
type Operation = { name: string; description: string; use?: string; input?: Schema };
const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
const operations: Operation[] = manifest.agentInterface.operations;
const inputOf = (op: string): Schema => operations.find((o) => o.name === op)!.input!;

/** The JSON Schema keywords the tools use; the checker below reads every one of them, and a schema may use no other. */
const KEYWORDS = new Set(["type", "enum", "properties", "required", "additionalProperties", "items", "minItems", "minimum", "maximum", "exclusiveMinimum", "description"]);
function keywords(s: Schema, at: string): string[] {
  const out = Object.keys(s).filter((k) => !KEYWORDS.has(k)).map((k) => `${at}.${k}`);
  for (const [k, p] of Object.entries(s.properties ?? {})) out.push(...keywords(p, `${at}.${k}`));
  if (s.items) out.push(...keywords(s.items, `${at}[]`));
  return out;
}

/** What is wrong with `v` against `s`, [] when it fits. */
function problems(s: Schema, v: unknown, at = "input"): string[] {
  const typeOf = (x: unknown): string => (x === null ? "null" : Array.isArray(x) ? "array" : Number.isInteger(x) ? "integer" : typeof x);
  const out: string[] = [];
  if (s.type) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    const t = typeOf(v);
    if (!types.includes(t) && !(t === "integer" && types.includes("number"))) return [`${at}: ${t} is not ${types.join(" or ")}`];
  }
  if (s.enum && !s.enum.includes(v)) out.push(`${at}: ${JSON.stringify(v)} is not one of ${JSON.stringify(s.enum)}`);
  if (typeof v === "number") {
    if (s.minimum !== undefined && v < s.minimum) out.push(`${at}: below ${s.minimum}`);
    if (s.maximum !== undefined && v > s.maximum) out.push(`${at}: above ${s.maximum}`);
    if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) out.push(`${at}: not above ${s.exclusiveMinimum}`);
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) out.push(`${at}: fewer than ${s.minItems} items`);
    if (s.items) v.forEach((x, i) => out.push(...problems(s.items!, x, `${at}[${i}]`)));
  }
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    for (const k of s.required ?? []) if (o[k] === undefined) out.push(`${at}.${k}: required`);
    for (const [k, x] of Object.entries(o)) {
      const p = s.properties?.[k];
      if (p) out.push(...problems(p, x, `${at}.${k}`));
      else if (s.additionalProperties === false) out.push(`${at}.${k}: not a field`);
    }
  }
  return out;
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
/** A cart's order_id, or the order order_cart answered, known only once the app has made it: read on the booted app. */
const CART = (app: string) => `@cart:${app}`, ORDERED = "@ordered";

// A veg home with a cook, a child's school tiffin and an elder who eats no onion and garlic, shopping on Zepto and Blinkit.
// [operation, payload], in the order a family's agent would call them, each depending only on the ones before it.
const SAMPLES: [string, Record<string, unknown>][] = [
  ["guide", {}],
  ["status", {}], ["status", { person: "Priya" }],
  ["set_answered", { ids: ["childSame"] }], ["set_answered", { ids: ["differently"], skipped: true }],
  ["update", { chat: [{ id: "m1", who: "Butler", text: "Who eats at home?" }, { id: "m2", who: "Priya", text: "Rohan, Meera and me. We're veg, eggs okay for Meera." }] }],
  ["update", { updates: [{ topic: "visit", who: "Parents", words: "my parents come on Friday for a week", source: "chat" }], butler: "Butler" }],
  ["plan", {}], ["plan", { from: "2026-12-01", days: 3 }],
  ["feedback", { words: "swap Tuesday's dinner, and the dal was lovely", who: "Priya" }],
  ["set_person", { name: "Parents", label: "Parents", home: "visits" }],
  ["set_rule", { strength: "should", what: "avoid", who: ["Rohan", "Meera"], items: ["karela"], when: { meals: ["Dinner"], from: "2026-12-01", to: "2026-12-07" }, quote: "no karela this week" }],
  ["set_person", { name: "Priya", relationship: "self", group: "adult", diet: "veg", portions: "2 rotis, a little rice" }],
  ["set_person", { name: "Rohan", relationship: "husband", group: "adult", diet: "veg", dislikes: "karela" }],
  ["set_person", { name: "Meera", relationship: "daughter", group: "child", allergies: "peanuts", note: "class 2, carries a tiffin" }],
  ["set_person", { name: "Nani", relationship: "mother", group: "elder", diet: "no onion and garlic", targets: "less salt", portions: null }],
  ["set_shopping_apps", { main: "zepto", fallback: "Blinkit", connected: ["zepto"] }],
  ["set_slot", { name: "Breakfast", kind: "main" }],
  ["set_slot", { name: "Lunch", kind: "main", days: [] }],
  ["set_slot", { name: "Dinner", kind: "main", skip_days: [{ day: "Sun", skip: "ordered_in" }] }],
  ["set_slot", { name: "Meera's tiffin", kind: "custom", usual_people: ["Meera"], days: WEEKDAYS, order: 20 }],
  ["set_cook", { name: "Sunita", days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], arrival: [{ at: "07:00", meals: ["Breakfast", "Lunch"] }, "18:30"],
    makes_well: "dal, sabzi and soft rotis", wont_make: "anything baked", time_limit: "about an hour in the morning", new_recipes: "set_menu", note: null }],
  ["add_dish", { name: "Poha", slot: "Breakfast", frequency: "2/week", quote: "poha twice a week" }],
  ["add_dish", { name: "Rajma chawal", slot: "Lunch", frequency: "sometimes" }],
  ["add_dish", { name: "Aloo paratha", slot: "Meera's tiffin", days: ["Fri"], quote: "paratha on Fridays" }],
  ["add_dish", { name: "Ragi dosa", slot: "Breakfast", link: "https://www.instagram.com/reel/C0ragidosa/" }],
  ["set_rule", { hard: true, what: "veg", quote: "we are pure vegetarian" }],
  ["set_rule", { hard: true, what: "avoid", who: "Nani", items: ["onion_garlic"], quote: "Nani doesn't eat onion and garlic" }],
  ["set_rule", { hard: true, what: "avoid", who: "Meera", items: ["peanut"], slots: ["Meera's tiffin"], quote: "no peanuts in Meera's box, the school says so" }],
  ["set_setting", { new_dishes_per_week: 2 }],
  ["set_slot_day", { date: "2026-11-30", slot: "Dinner", add_people: ["Rohan's parents"], guests: [{ count: 2, rules: ["no onion"] }],
    occasion: "Nani's birthday", new_dishes_allowed: 1, dishes: ["Paneer butter masala", { dish: "Jeera rice", note: "less oil" }] }],
  ["set_slot_day", { date: "2026-12-01", slot: "Lunch", remove_people: ["Rohan"], skip: null }],
  ["record_made", { date: "2026-11-27", slot: "Dinner", dishes: ["Khichdi", { dish: "Papad", ingredients: [{ item: "papad", amount: 4, unit: "pc" }] }] }],
  ["record_feedback", { date: "2026-11-27", slot: "Lunch", dish: "Rajma chawal", made: true, liked: true, again: true }],
  ["rate_dishes", { date: "2026-11-27", ratings: [{ dish: "Rajma chawal", rating: "good", note: "Meera finished her plate", said_by: "Priya" }] }],
  ["set_dish_video", { dish: "Rajma chawal", url: "https://www.youtube.com/watch?v=rajma123", title: "Punjabi rajma in a cooker" }],
  ["get_dish", { dish: "Rajma chawal" }],
  ["import_order_history", { app: "zepto", orders: [{ date: "2026-11-20", order_ref: "ZP-1001", items: [
    { item: "atta", group: "monthly", product: "Aashirvaad Whole Wheat Atta", product_id: "zp-atta-5", pack: "5 kg", count: 1, price: 265 },
    { item: "milk", group: "daily", product: "Amul Taaza Toned Milk", pack_amount: 500, pack_unit: "ml", count: 2, price: 56 },
    { item: "bhindi", group: "few_days", pack: "500 g", price: 40, image: "https://cdn.zeptonow.com/bhindi.jpg" }] }] }],
  ["import_order_history", { app: "Blinkit", account: "Priya", orders: [{ date: "2026-11-22", items: [{ item: "toor dal", group: "monthly", pack: "1 kg", price: 160 }] }] }],
  ["record_bought_outside", { item: "dahi", date: "2026-11-27" }],
  ["set_item", { item: "milk", group: "daily", usual_amount: 1, unit: "l", every_days: 1 }],
  ["set_item", { item: "atta", follows_plan: false, dont_ask: false, snooze_days: null }],
  ["set_regular", { item: "bread", amount: 1, unit: "pc", every: "week", times_per_week: 2 }],
  ["set_subscription", { item: "milk", source: "Country Delight", active: true }],
  ["answer_running_low", { answers: [{ item: "atta", answer: "in_stock", days: 7 }, { item: "toor dal", answer: "low" }] }],
  ["remember_product", { item: "atta", app: "zepto", product_id: "zp-atta-5", name_on_app: "Aashirvaad Whole Wheat Atta", pack: "5 kg", pack_amount: 5, pack_unit: "kg", price: 265 }],
  ["set_cart_line", { item: "toor dal", qty: 1, app: "Blinkit", source: "low", for_note: "for the week's dal" }],
  ["set_cart_line", { item: "paneer", qty: 2, source: "meal", for_date: "2026-11-30", product_id: 88123, name_on_app: "Amul Malai Paneer", pack: "200 g", price: 90 }],
  ["get_cart", {}], ["get_cart", { app: "Blinkit" }],
  ["sync_cart", { order_id: CART("zomato-blinkit"), lines: [{ product_id: "bk-toor-1", qty: 1, price: 160, in_stock: true }], total: 160, delivery_gap: 39,
    outside_lines: [{ name: "Haldiram's bhujia", qty: 1 }] }],
  ["get_reminder", { which: "afternoon", date: "2026-11-28" }],
  ["get_reminder", { which: "evening" }],
  ["order_cart", { app: "Blinkit" }],
  ["record_order", { order_id: ORDERED, placed: true, app_order_ref: "BLK-77812", total: 160 }],
  ["cancel_order", { order_id: ORDERED }],
  ["save_recipe", { name: "Ragi dosa", links: ["https://www.instagram.com/reel/C0ragidosa/"], tags: ["breakfast", "tiffin"], for: ["Meera"],
    ingredients: [{ item: "ragi flour", amount: 1, unit: "cup" }, { item: "curd" }], notes: "batter rests overnight" }],
  ["make_plan", { week_start: "2026-11-30" }],
  ["make_plan", { from: "2026-11-30", days: 3 }],
  ["make_plan", { from: "2026-12-03", days: 4, keep_edited: true }],
  ["make_plan", { meals: [{ date: "2026-12-01", slot: "Dinner", why: "fails" }] }],
  ["set_rule", { hard: true, what: "no_eggs", when_present: ["Nani"], quote: "no eggs when Nani is here" }],
  ["make_plan", { week_start: "2026-11-30", household: { people: [{ name: "Priya", relation: "self" }] }, suggest_new: true }],
  ["apply_setup", { butler: "Butler", household: { "household.people": [{ name: "Priya", relation: "self" }, { name: "Meera", relation: "daughter", age: 7 }] },
    transcript: ["Q: What's the hardest part of meals for you?", "A: Deciding what to make every day", "Q: Which apps do you order groceries on?",
      "A: Zepto mostly, Blinkit when Zepto doesn't have it", "Q: What did the family have for breakfast over the past week?", "A: poha, upma, idli and parathas on Sunday"] }],
  ["apply_setup", { transcript: "Butler: Does anything come on a subscription, like Country Delight or a milkman?\nPriya: milk from Country Delight, 1 litre a day" }],
  ["apply_setup", { butler: "Butler", transcript: "Q: Does anything come on a subscription, like Country Delight or a milkman?\nA: milk from Country Delight, 1 litre a day" }],
];

describe("the operations as typed tools", () => {
  it("every operation has a one-line use and a closed object schema in the keywords the tools use", () => {
    for (const o of operations) {
      expect(typeof o.use === "string" && o.use.trim().length > 10 && !o.use.includes("\n"), `${o.name} use`).toBe(true);
      expect(o.use!, o.name).not.toContain("—");
      expect(o.use!, o.name).not.toMatch(/\b(he|she|his|her|him)\b/i);
      expect(o.input?.type, `${o.name} input`).toBe("object");
      expect(o.input?.additionalProperties, `${o.name} closed`).toBe(false);
      expect(keywords(o.input!, o.name)).toEqual([]);
    }
  });

  it("each schema takes exactly the handler's fields, and requires exactly the ones it needs", () => {
    for (const o of operations) {
      const f = FIELDS[o.name];
      expect(f, `${o.name} has fields`).toBeDefined();
      expect(Object.keys(o.input!.properties ?? {}).sort(), o.name).toEqual([...f!.fields].sort());
      expect([...(o.input!.required ?? [])].sort(), o.name).toEqual([...(f!.need ?? [])].sort());
      for (const [k, p] of Object.entries(o.input!.properties ?? {})) expect(p.type ?? p.enum, `${o.name}.${k} has a type`).toBeTruthy();
    }
  });

  it("status and apply_setup take what the Butler sends mid-setup", () => {
    expect(inputOf("status").properties?.person?.type).toBe("string");
    const apply = inputOf("apply_setup");
    expect(apply.required).toEqual(["transcript"]);
    expect(apply.properties?.transcript?.type).toEqual(["string", "array"]);
    expect(apply.properties?.butler?.type).toBe("string");
    expect(apply.properties?.household?.type).toBe("object");
  });

  it("every operation has a sample, and each sample fits its schema and the handler's field check", () => {
    expect(new Set(SAMPLES.map(([op]) => op))).toEqual(new Set(operations.map((o) => o.name)));
    for (const [op, p] of SAMPLES) {
      expect(problems(inputOf(op), p), `${op} ${JSON.stringify(p)}`).toEqual([]);
      expect(checkFields(op, p), `${op} ${JSON.stringify(p)}`).toBeNull();
    }
  });

  it("a wrong weekday, kind, app id, rule kind or field does not fit", () => {
    const bad: [string, Record<string, unknown>][] = [
      ["set_slot", { name: "Snack", kind: "side" }], ["set_cook", { name: "Sunita", days: ["Monday"] }], ["set_person", { group: "child" }],
      ["set_rule", { what: "vegan", quote: "we are vegan" }], ["remember_product", { item: "atta", app: "amazon", product_id: "a1", name_on_app: "Atta" }],
      ["set_setting", { new_dishes_per_week: 3 }], ["get_reminder", { which: "morning" }], ["set_cart_line", { item: "dal", qty: 1.5 }],
      ["set_cook", { name: "Sunita", visits: ["07:00"] }], ["apply_setup", { transcript: [{ q: "Q", a: "A" }] }], ["status", { person: 3 }],
    ];
    for (const [op, p] of bad) expect(problems(inputOf(op), p).length, `${op} ${JSON.stringify(p)}`).toBeGreaterThan(0);
  });

  it("the booted app takes every sample: no field refusal, no 400", async () => {
    const k = await boot({ now: () => new Date(2026, 10, 28, 11, 0) });
    // Last night's and yesterday's meals, as a plan had them, for the made and feedback answers.
    k.plan([{ date: "2026-11-27", slot: "Lunch", dishes: [{ name: "Rajma chawal" }, { name: "Jeera rice" }] },
      { date: "2026-11-27", slot: "Dinner", dishes: [{ name: "Lauki sabzi" }, { name: "Roti" }] }]);
    let ordered: string | null = null;
    const resolve = async (v: unknown): Promise<unknown> => {
      if (v === ORDERED) return ordered;
      if (typeof v === "string" && v.startsWith("@cart:")) {
        const carts = (await k.op("get_cart", {})).carts as { order_id: string; app: string }[];
        return carts.find((c) => c.app === v.slice(6))?.order_id;
      }
      return v;
    };
    const refused: string[] = [];
    for (const [op, sample] of SAMPLES) {
      const p = Object.fromEntries(await Promise.all(Object.entries(sample).map(async ([key, v]) => [key, await resolve(v)] as const)));
      const r = await k.op(op, p);
      // A field refusal (checkFields, or a route reading a field's shape) is a 400; a business answer (404, 409) is fine.
      if (r && typeof r === "object" && (r.code === "UNKNOWN_OP" || r.status === 400))
        refused.push(`${op} ${JSON.stringify(p)}: ${r.error}`);
      if (op === "order_cart" && typeof r?.order_id === "string") ordered = r.order_id;
    }
    expect(refused).toEqual([]);
    expect(ordered).toBeTruthy();
  }, 60_000);
});
