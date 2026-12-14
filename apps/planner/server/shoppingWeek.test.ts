// A week of shopping, Monday 30 Nov to Sunday 6 Dec 2026, on a planned week (shoppingWeek.fixture.json): each day the 15:00
// and 19:00 reminders run as the routines run them (routines/reminders.ts builds a dry run and wakes the agent; the agent then
// calls get_reminder with the wake's date, and once more as its guide says), and the family answers as families do: ordering
// (and paying) some days and not others, adding an item themselves, changing Thursday's dinner on the Week page, and switching
// on Order without asking on Sunday. No model. The simple cart (docs/2026-12-14-simple-cart-spec.md): the 15:00 reminder is
// the plan only; the 19:00 one builds tomorrow's cart from what is due and says it once.
//
// The order history the reminders learn from, dated back from Sunday 29 Nov: milk 2 × 500 ml every day, curd every 2 days,
// bread every 3 days (all last bought on the 29th), atta every 20 days, three times (last 18 Nov: out 8 Dec), and tea, sugar,
// toor dal, oil, ghee and rice bought twice each (not enough to be put on by themselves). Paneer comes from the dairy on a
// subscription. SHOPPING_WEEK_TABLE=1 prints the week's reminders as a table.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { rateDishes } from "./dishBook";
import { boot } from "./testkit";
import { reminder as routineReminder } from "./routines/reminders";
import { routineEnv } from "./routines/ctx";
import { inSlotOrder } from "./core/slots";
import { reminderMessages } from "./messages";
import { timeAskLine } from "./reminderAsks";
import { emptyHousehold, emptySetup } from "./core/householdStore";
import type { PlannedMeal, Plate } from "./core/types";
import type { Which } from "./reminder";

const F = JSON.parse(readFileSync(join(import.meta.dir, "shoppingWeek.fixture.json"), "utf8"));
const WEEK: string[] = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
const [MON, TUE, WED, THU, FRI, SAT, SUN] = WEEK;
const NEXT_MON = "2026-12-07";
const at = (date: string, hour: number) => { const [y, m, d] = date.split("-").map(Number); return new Date(y, m - 1, d, hour); };
const nextDay = (date: string) => { const d = at(date, 12); d.setDate(d.getDate() + 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
/** The items due by their cycle and their usual packs (milk 1 l = 2 × 500 ml; curd and bread one pack). */
const PACKS: Record<string, number> = { milk: 2, curd: 1, bread: 1 };
/** The whole week runs for real: 14 reminders, each a dry run and two get_reminder calls, plus the family's orders, about 1.5 s on
 *  an idle machine. Under a full parallel test run it takes several times that, so it gets room for its work, not bun's 5 s. */
const WEEK_TEST_MS = 30_000;
const GOPALS = "Gopal's dinner";
const STATUS: Record<string, PlannedMeal["status"]> = { ordered_in: "order_in", eaten_out: "eat_out" };

type FixtureDish = { dish: string; new?: boolean; not_for?: string[]; note?: string; ingredients: { item: string; amount?: number; unit?: string }[] };
type FixtureDay = { date: string; slot: string; skip?: string; dishes?: FixtureDish[] };

/** The fixture's week as plan-store meals: Gopal's own dinner is his plate of the family's dinner (his phulka, the dishes
 *  not kept from him), not a meal of its own. */
function weekMeals(): { meal: PlannedMeal; dishes: FixtureDish[] }[] {
  const days: FixtureDay[] = F.slot_days;
  return days.filter((d) => d.slot !== GOPALS).map((d) => {
    const status = d.skip ? STATUS[d.skip] : "cook";
    const own = status === "cook" && d.slot === "Dinner" ? days.find((x) => x.date === d.date && x.slot === GOPALS)?.dishes ?? [] : [];
    const dishes = status === "cook" ? [...(d.dishes ?? []), ...own] : [];
    const main = (d.dishes ?? []).map((x) => x.dish);
    const plates: Plate[] = own.length
      ? [{ who: "household", dishes: main }, { who: "gopal", dishes: [...(d.dishes ?? []).filter((x) => !x.not_for?.includes("Gopal")).map((x) => x.dish), ...own.map((x) => x.dish)] }]
      : [{ who: "household", dishes: main }];
    return { meal: { date: d.date, meal: d.slot, status, dishes: dishes.map((x) => x.dish), plates }, dishes };
  });
}

/** The family on a real kit: the household saved (the family known), the fixture's week in the plan store with each dish's
 *  ingredients, the apps, products, history and subscription. */
async function family() {
  let t = at("2026-11-29", 18);
  const k = await boot({ now: () => new Date(t) });
  const h = emptyHousehold();
  k.planner.week.households.save({ household: { ...h, tree: [...h.tree, ...F.people.map((p: { name: string }) =>
    ({ id: p.name.toLowerCase(), kind: "person", name: p.name, parent: "household", about: [], presence: { usuallyHome: true }, said: [] }))] },
    // The week is the family's first plan: the 15:00 reminder waits for one (routines/reminders.ts hasPlan).
    setup: { ...emptySetup(), firstPlan: { from: MON, to: SUN } } }, "app");
  routineEnv.week = k.planner.week;
  const { plans } = k.planner.week;
  for (const { meal, dishes } of weekMeals()) {
    plans.save([meal], "app");
    if (meal.status === "cook") plans.saveEdit({ date: meal.date, meal: meal.meal, dishes: dishes.map((x) => ({ dish: x.dish, note: x.note ?? null, ingredients: x.ingredients })) }, "app");
  }
  // The dishes new to the family, as the cycle marks them.
  for (const x of (F.slot_days as FixtureDay[]).flatMap((d) => d.dishes ?? []).filter((x) => x.new))
    k.kit.sqlite.run("UPDATE slot_dishes SET new = 1 WHERE dish = ?", [x.dish]);
  await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
  for (const p of F.products) await k.op("remember_product", p);
  const byDate = new Map<string, object[]>();
  for (const [item, h] of Object.entries<any>(F.history)) for (const date of h.dates)
    byDate.set(date, [...(byDate.get(date) ?? []), { item, group: h.group, pack: h.pack, ...(h.count ? { count: h.count } : {}) }]);
  await k.op("import_order_history", { app: "zepto", orders: [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, items]) => ({ date, order_ref: `Z-${date}`, items })) });
  for (const s of F.subscriptions) await k.op("set_subscription", { ...s, active: true });

  const clock = (date: string, hour: number) => { t = at(date, hour); };
  const wakes: any[] = [];
  const ctx = { kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange }, routine: { trigger: null },
    wakeAgent: async (_m: string, data?: unknown) => { wakes.push(data); return { ok: true }; } };
  /** One reminder as it really runs: the routine's dry run at 15:00 or 19:00 (null when it wakes nobody), then the agent's
   *  get_reminder with the wake's date, and the same call again (its guide's step 4). */
  const run = async (which: Which, day: string) => {
    clock(day, which === "afternoon" ? 15 : 19);
    const n = wakes.length;
    await routineReminder(ctx as any, which, new Date(t));
    if (wakes.length === n) return null;
    const wake = wakes[n];
    const first = await k.op("get_reminder", { which, date: wake.date });
    const again = await k.op("get_reminder", { which, date: wake.date });
    return { wake, first, again };
  };
  return Object.assign(k, { clock, run });
}
type K = Awaited<ReturnType<typeof family>>;

const item = (k: K, name: string) => k.rows("items").find((i) => i.item === name);
const statusOf = (k: K, orderId: string) => k.rows("orders").find((o) => o.id === orderId)?.status;
/** The meals a reminder must cover, read straight from the plan store: tonight's Dinner cooked at home (15:00), or every meal
 *  of tomorrow with dishes or not cooked at home (19:00). */
function mealsDue(k: K, which: Which, date: string) {
  return k.planner.week.plans.list(date, date)
    .filter((m) => (which === "afternoon" ? m.meal === "Dinner" && m.status === "cook" && m.dishRows.length > 0 : m.status !== "cook" || m.dishRows.length > 0));
}
describe("a week of shopping", () => {
  it("the week as stored: the meals not cooked at home have no dishes, and the history taught each item its cycle", async () => {
    const k = await family();
    const week = k.planner.week.plans.list(MON, SUN);
    expect(week).toHaveLength(F.slot_days.filter((d: FixtureDay) => d.slot !== GOPALS).length);
    expect(week.filter((m) => m.status !== "cook").map((m) => [m.date, m.meal, m.status, m.dishRows.length])).toEqual([[SAT, "Dinner", "order_in", 0], [SUN, "Lunch", "eat_out", 0]]);
    expect(week.find((m) => m.date === TUE && m.meal === "Dinner")!.dishRows.map((x) => [x.name, x.ingredients.length])).toEqual([["Chapati", 1], ["Chole", 5], ["Phulka", 1]]);
    expect(["milk", "curd", "bread", "atta", "toor dal"].map((n) => [n, item(k, n).lasts_days, item(k, n).run_out])).toEqual([
      ["milk", 1, MON], ["curd", 2, TUE], ["bread", 3, WED], ["atta", 20, "2026-12-08"], ["toor dal", 30, TUE]]);
    expect(item(k, "milk").usual_amount).toBe(1000);
    expect(item(k, "paneer")).toMatchObject({ subscription: "the dairy" });
  });

  it("Monday to Sunday: the 15:00 and 19:00 reminders, with the family ordering some days and not others", async () => {
    const k = await family();
    let yeses = 0;
    /** Her yes to the Zepto cart, and the agent recording it placed and then paid. */
    const order = async (day: string, hour: number) => {
      k.clock(day, hour);
      const o = await k.op("order_cart", { app: "zepto" });
      expect(o.order_id).toBeString();
      yeses++;
      await k.op("record_order", { order_id: o.order_id, placed: true, app_order_ref: `ZO-${day}-${hour}` });
      await k.op("record_order", { order_id: o.order_id, paid: true });
    };
    const before: Record<string, () => Promise<void>> = {
      // Tuesday noon she puts kabuli chana on the cart herself, for the chole: it is for tomorrow.
      [`${TUE}:afternoon`]: async () => { k.clock(TUE, 12); await k.op("set_cart_line", { item: "kabuli chana", qty: 1 }); },
      // Sunday afternoon she switches on Order without asking.
      [`${SUN}:evening`]: async () => { k.clock(SUN, 17); expect((await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true })).status).toBe(200); },
    };
    const after: Record<string, (r: any) => Promise<void>> = {
      [`${MON}:evening`]: async () => { await order(MON, 20); },
      // Wednesday afternoon: Kabir loved yesterday's besan cheela; she orders the cart (what is on it for today).
      [`${WED}:afternoon`]: async () => {
        k.clock(WED, 16);
        rateDishes(k.kit.db, k.kit.emitChange, [{ dish: "Besan cheela", date: TUE, rating: "good", note: null, again: true }], WED, "test", () => {});
        await order(WED, 16);
      },
      // Wednesday night: Thursday's dinner becomes chapati and palak paneer on the Week page (the dishes typed, with what they need).
      [`${WED}:evening`]: async () => {
        k.clock(WED, 20);
        const r = await k.owner("POST", "/api/slot-days", { date: THU, slot: "Dinner", dishes: [
          { dish: "Chapati", ingredients: [{ item: "atta", amount: 400, unit: "g" }] },
          { dish: "Palak paneer", ingredients: [{ item: "palak", amount: 500, unit: "g" }, { item: "paneer", amount: 200, unit: "g" }, { item: "tomato", amount: 150, unit: "g" }, { item: "ginger", amount: 10, unit: "g" }] }] });
        expect(r).toMatchObject({ status: 200, body: { ok: true } });
      },
      [`${THU}:evening`]: async () => { await order(THU, 20); },
      [`${SAT}:evening`]: async () => { await order(SAT, 20); },
      // Sunday night: the agent checks out the order the reminder made by itself, and records it placed and paid.
      [`${SUN}:evening`]: async (r) => {
        k.clock(SUN, 20);
        await k.op("record_order", { order_id: r.ordered[0].order_id, placed: true, app_order_ref: "ZO-auto" });
        await k.op("record_order", { order_id: r.ordered[0].order_id, paid: true });
      },
    };

    type Row = { day: string; which: Which; meals: string[]; added: string[]; cart: string[]; ordered: string[]; feedback: string[] };
    const table: Row[] = [];
    for (const day of WEEK) for (const which of ["afternoon", "evening"] as Which[]) {
      const key = `${day}:${which}`;
      await before[key]?.();
      const date = which === "afternoon" ? day : nextDay(day);
      const outOfOpen = k.rows("orders").filter((o) => o.status !== "open").length;
      const ran = await k.run(which, day);
      // Saturday's dinner is ordered in: no dinner tonight, so the 15:00 reminder has nothing to say and wakes nobody.
      if (key === `${SAT}:afternoon`) { expect(ran).toBeNull(); table.push({ day, which, meals: [], added: [], cart: [], ordered: [], feedback: [] }); continue; }
      // The first evening's last message also asks the reminder time, once (reminderAsks.ts; Zepto is connected, so no connect offer).
      const once = key === `${MON}:evening` ? `\n\n${timeAskLine(null)}` : "";
      const withOnce = (m: string[]) => [...m.slice(0, -1), `${m.at(-1)}${once}`];
      // Every other reminder this week has something to say (and the evening one always wakes the agent: Zepto is connected).
      expect(ran, key).not.toBeNull();
      const { wake, first: r, again } = ran!;
      expect(wake).toMatchObject({ which, date, connected: ["zepto"] });

      // 2. The meals are exactly the right slot-days; no ingredient is asked about (owner, 6 Dec).
      const due = mealsDue(k, which, date);
      // In the day's reading order: Breakfast, then Kabir's tiffin (no slot time saved: a box is packed in the morning, slots.ts
      // byName), Lunch, Dinner.
      expect(r.meals.map((m: any) => `${m.date} ${m.slot}`)).toEqual(inSlotOrder([], due, (m) => m.meal).map((m) => `${m.date} ${m.meal}`));
      for (const m of r.messages) expect(m).not.toContain("Do you have");
      // 3. A meal eaten out or ordered in has no dishes.
      for (const m of r.meals.filter((x: any) => x.skip)) expect(m.dishes).toEqual([]);
      // The second call (the agent's step 4, the messages it sends) is the same reminder: nothing added twice.
      expect(again.messages).toEqual(withOnce(reminderMessages({ ...r, added: [] })));
      expect(again.added).toEqual([]);
      // 1. The 15:00 reminder is the plan only: nothing put on, nothing about the cart.
      if (which === "afternoon") {
        expect(r.added).toEqual([]);
        expect(r.messages.join(" ")).not.toMatch(/cart|order/i);
      }
      // Items due go on for tomorrow at the usual packs; one line per item and date across every cart, ever; none at 0.
      const tomorrow = nextDay(day);
      for (const a of r.added.filter((x: any) => PACKS[x.item]))
        expect(k.rows("order_lines").find((l) => l.item === a.item && l.for_date === tomorrow && l.source === "low")).toMatchObject({ qty: PACKS[a.item] });
      const lines = k.rows("order_lines");
      expect(lines.filter((l) => !l.qty)).toEqual([]);
      for (const l of lines) expect(lines.filter((x) => x.item === l.item && x.for_date === l.for_date)).toHaveLength(1);
      // The shopping message says exactly tomorrow's lines on the open cart, once.
      if (which === "evening" && !r.ordered.length) {
        const open = k.rows("orders").find((o) => o.status === "open");
        const forTomorrow = open ? lines.filter((l) => l.order_id === open.id && l.for_date === tomorrow).map((l) => l.item) : [];
        expect(r.cart_items).toEqual(forTomorrow);
      }
      // 6. Nothing leaves an open cart without her yes, but on Sunday night, with Order without asking on.
      expect(k.rows("orders").filter((o) => o.status !== "open").length - outOfOpen).toBe(key === `${SUN}:evening` ? 1 : 0);
      if (key !== `${SUN}:evening`) expect(r.ordered).toEqual([]);
      // 7. No reminder asks about a dish (owner, 11 Dec): the plan message is the plan (none on a day with no meals), then the
      //    shopping message.
      expect(r.messages).toEqual(withOnce(reminderMessages(r)));

      table.push({ day, which, meals: r.meals.map((m: any) => `${m.slot}${m.skip ? ` (${m.skip.replace("_", " ")})` : ""}`),
        added: r.added.map((a: any) => a.item), cart: r.cart_items, ordered: r.ordered.map((o: any) => o.message), feedback: r.messages.filter((m: string) => /did you like it|OK to make (it|them)/i.test(m)) });
      await after[key]?.(r);
    }
    if (process.env.SHOPPING_WEEK_TABLE) console.log(table.map((x) => [x.day.slice(5), x.which === "afternoon" ? "15:00" : "19:00", x.meals.join(", ") || "-",
      x.added.join(", ") || "-", x.cart.join(", ") || "-", x.feedback.join(", ") || "-", x.ordered.join(" ") || "-"].join(" | ")).join("\n"));

    const ALL = ["Breakfast", "Kabir's tiffin", "Lunch", "Dinner"];
    // The whole week, as the family saw it: meals covered, items put on, tomorrow's cart as said, next-day question.
    // Milk runs out the day after it is delivered, curd two days after, bread three: each is due from the day before it runs
    // out, so after each paid order it comes back on that window. A line not ordered is kept and not said again: Thursday and
    // Saturday evening have nothing new, so nothing is said (owner, 14 Dec evening). Thursday 8 pm orders Wednesday night's
    // lines, delivered Thursday, so bread is due again on Friday.
    expect(table.map((x) => [x.day, x.which, x.meals, x.added, x.cart, x.feedback])).toEqual([
      [MON, "afternoon", ["Dinner"], [], [], []],
      [MON, "evening", ALL, ["milk", "curd", "bread"], ["milk", "curd", "bread"], []],
      [TUE, "afternoon", ["Dinner"], [], [], []],
      [TUE, "evening", ALL, ["milk", "curd"], ["kabuli chana", "milk", "curd"], []],
      [WED, "afternoon", ["Dinner"], [], [], []],
      [WED, "evening", ALL, ["milk", "curd", "bread"], ["milk", "curd", "bread"], []],
      [THU, "afternoon", ["Dinner"], [], [], []],
      [THU, "evening", ALL, [], [], []],
      [FRI, "afternoon", ["Dinner"], [], [], []],
      [FRI, "evening", ["Breakfast", "Lunch", "Dinner (ordered in)"], ["milk", "curd", "bread"], ["milk", "curd", "bread"], []],
      [SAT, "afternoon", [], [], [], []],
      [SAT, "evening", ["Breakfast", "Lunch (eaten out)", "Dinner"], [], [], []],
      [SUN, "afternoon", ["Dinner"], [], [], []],
      [SUN, "evening", [], ["atta", "milk", "curd", "bread"], [], []],
    ]);

    // Paid orders are purchases on their delivery day: milk, curd and bread were bought for these days.
    const paidFor = (n: string) => k.rows("order_lines").filter((l) => l.item === n && l.qty > 0 && statusOf(k, l.order_id) === "paid").map((l) => l.for_date).sort();
    // A line kept from the evening before and ordered the next evening is bought on the day it is ordered (its own day).
    expect(paidFor("milk")).toEqual([TUE, WED, THU, SAT, NEXT_MON]);
    expect(paidFor("curd")).toEqual([TUE, WED, THU, SAT, NEXT_MON]);
    expect(paidFor("bread")).toEqual([TUE, THU, SAT, NEXT_MON]);
    expect(k.rows("item_events").filter((e) => e.item_id === item(k, "milk").id && e.date >= TUE).map((e) => e.date)).toEqual([TUE, WED, THU, SAT, NEXT_MON]);
    // Nothing was left unordered: every line is on a paid order.
    expect(k.rows("order_lines").filter((l) => statusOf(k, l.order_id) !== "paid")).toEqual([]);

    // Bought only twice: never put on, never asked.
    for (const n of ["tea", "sugar", "toor dal", "oil", "ghee", "rice"]) expect(k.rows("order_lines").map((l) => l.item), n).not.toContain(n);
    // Nothing but purchases, and the one hand add ("it ran out": the kabuli chana she added on Tuesday).
    expect(k.rows("item_events").filter((e) => e.kind !== "purchase").map((e) => [e.kind, e.date, k.rows("items").find((i) => i.id === e.item_id)?.item]))
      .toEqual([["out", TUE, "kabuli chana"]]);

    // 5. Paneer comes from the dairy, so never on a cart.
    expect(k.rows("order_lines").map((l) => l.item)).not.toContain("paneer");

    // 6. Sunday 19:00, Order without asking on: tomorrow's cart (atta, due in its window, with milk and curd) was ordered,
    //    nothing asked; the agent placed it.
    const auto = k.rows("orders").find((o) => o.reminder_key === `${NEXT_MON}:evening`);
    expect(auto).toMatchObject({ status: "paid", app_order_ref: "ZO-auto" });
    expect(k.rows("order_lines").filter((l) => l.order_id === auto.id).map((l) => [l.item, l.qty, l.source])).toEqual([["atta", 1, "low"], ["milk", 2, "low"], ["curd", 1, "low"], ["bread", 1, "low"]]);
    expect(table.at(-1)!.ordered).toEqual(["Ordering this now: atta, Amul Taaza toned milk ×2, Mother Dairy dahi, Harvest Gold white bread on Zepto"]);   // atta has no price: no total
    // Every other order was her yes.
    expect(k.rows("orders").filter((o) => o.status !== "open")).toHaveLength(yeses + 1);

    // 7. No dish question all week (owner, 11 Dec); what she said of the besan cheela on her own is still kept.
    expect(table.filter((x) => x.feedback.length)).toEqual([]);
    expect(k.rows("library").find((l) => l.name === "Besan cheela")).toBeTruthy();
  }, WEEK_TEST_MS);
});
