// Prep after the setup's prep question was dropped (owner, 17 Dec): while a batter or sprouts habit is only assumed,
// tonight's prep says so each time; and a ready-made
// prep item the home orders or asks for is that prep's habit "buy", inferred silently, never over what the family said.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { assumedKinds, boughtItem, boughtPrepHabit, habitFor, withHabit, type PrepHabit, prepFact } from "./prep";
import { prepHabits, setPrepHabit } from "./prepBook";

const h = (kind: PrepHabit["kind"], value: PrepHabit["value"], from: PrepHabit["from"], at: string, item?: string): PrepHabit => ({ kind, value, from, at, ...(item ? { item } : {}) });

describe("a habit that is only assumed", () => {
  it("names only the unanswered asked kinds present", () => {
    const preps = [{ dish: "Masala dosa", prep: "ferment_overnight" as const }, { dish: "Rajma", prep: "soak_overnight" as const }, { dish: "Sprouts salad", prep: "sprout" as const }];
    expect(assumedKinds(preps, [])).toEqual(["batter", "sprout"]);
    expect(assumedKinds(preps, [h("batter", "home", "chat", "2026-12-01")])).toEqual(["sprout"]);
    expect(assumedKinds(preps, [h("sprout", "buy", "orders", "2026-12-01")])).toEqual(["batter"]);
  });

  const start = async (model?: ReturnType<typeof fakeModel>) => {
    const k = await boot({ now: () => new Date(2026, 10, 23, 19), ...(model ? { model } : {}) });
    k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, answered: ["apps"] } }, "test");
    const save = (date: string, slot: string, dishes: string[]) => k.planner.week.plans.save([{ date, meal: slot, status: "cook", dishes, plates: [{ who: "household", dishes }] }], "app");
    save("2026-11-24", "Lunch", ["Rajma"]);
    save("2026-11-24", "Breakfast", ["Masala dosa"]);
    // The day's two messages: the morning one builds tomorrow's cart (a prep bought ready is on it), the evening one is the prep.
    return Object.assign(k, {
      evening: async (): Promise<any> => { const morning = await k.op("get_reminder", { which: "morning" }); return { ...(await k.op("get_reminder", { which: "prep" })), morning }; } });
  };
  const RAJMA = prepFact("Rajma", "soak_overnight", "Lunch", "2026-11-24", "2026-11-23"), BATTER = prepFact("Masala dosa", "ferment_overnight", "Breakfast", "2026-11-24", "2026-11-23");

  it("at 19:00: the prep and that batter at home is assumed, every evening until they say; 'we make it' keeps the prep and drops the assumption", async () => {
    const k = await start();
    expect((await k.evening()).facts).toEqual({ prep: [RAJMA, BATTER], prep_assumed: ["batter"] });
    expect((await k.evening()).facts).toEqual({ prep: [RAJMA, BATTER], prep_assumed: ["batter"] });
    setPrepHabit(k.kit.db as never, h("batter", "home", "reminder", "2026-11-23T19:05:00Z"), "test");
    expect((await k.evening()).facts).toEqual({ prep: [RAJMA, BATTER] });
  });
  it("'we buy it': no batter step, the batter joins tomorrow's cart, nothing assumed", async () => {
    const k = await start();
    setPrepHabit(k.kit.db as never, h("batter", "buy", "reminder", "2026-11-23T19:05:00Z"), "test");
    const r = await k.evening();
    expect(r.facts).toEqual({ prep: [RAJMA] });
    expect(r.morning.facts.cart[0].items.map((i: any) => i.item)).toContain("Idli dosa batter");
  });
  it("a reply to the evening's prep, however the agent worded it, is heard as a habit", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], prep_habits: [{ kind: "batter", item: null, value: "buy", quote: "we buy it" }] }] });
    const k = await start(model);
    await k.op("tell", { chat: [{ id: "b", who: "Butler", text: "Rajma needs soaking tonight, and the dosa batter should go out to ferment. Or do you get the batter ready?" }, { id: "a", who: "Asha", text: "we buy it" }] });
    expect(prepHabits(k.kit.db as never).map((x) => [x.kind, x.value, x.from])).toEqual([["batter", "buy", "chat"]]);
    expect((await k.evening()).facts).toEqual({ prep: [RAJMA] });
  });
});

describe("a habit inferred from what the home buys", () => {
  it("matches the cart's own words and the shop's obvious variants; curd, dry legumes and dal never", () => {
    expect(boughtPrepHabit(boughtItem("Idli", "ferment_overnight")!)).toEqual({ kind: "batter", item: null });
    expect(boughtPrepHabit("iD Fresh Idli & Dosa Batter 1 kg")).toEqual({ kind: "batter", item: null });
    expect(boughtPrepHabit("dosa batter")).toEqual({ kind: "batter", item: null });
    expect(boughtPrepHabit(boughtItem("Sprouts salad", "sprout")!)).toEqual({ kind: "sprout", item: null });
    expect(boughtPrepHabit("Sprouted moong 200 g")).toEqual({ kind: "sprout", item: null });
    expect(boughtPrepHabit("Marinated chicken tikka")).toEqual({ kind: "marinate", item: "chicken" });
    expect(boughtPrepHabit("Canned chickpeas")).toEqual({ kind: "soak", item: "chole" });
    expect(boughtPrepHabit("boiled chana")).toEqual({ kind: "soak", item: "chana" });
    expect(boughtPrepHabit("Rajma 1 kg")).toBeNull();
    expect(boughtPrepHabit("moong dal")).toBeNull();
    expect(boughtPrepHabit("Curd")).toBeNull();
    expect(boughtPrepHabit("Brussels sprouts")).toBeNull();
  });
  it("what they said wins whenever said; a later said answer replaces an inferred one; among inferred the newest", () => {
    const said = h("batter", "home", "chat", "2026-11-01");
    expect(withHabit([said], h("batter", "buy", "orders", "2026-12-01"))).toEqual([said]);
    const inferred = h("batter", "buy", "orders", "2026-12-01");
    expect(withHabit([inferred], said)).toEqual([said]);
    expect(withHabit([inferred], h("batter", "home", "request", "2026-12-05"))).toEqual([h("batter", "home", "request", "2026-12-05")]);
    // An item-level inferred habit never beats a kind-level said one.
    expect(habitFor([said, h("soak", "buy", "orders", "2026-12-01", "chole"), h("soak", "home", "chat", "2026-11-01")], "soak_overnight", "Chole bhature")!.value).toBe("home");
  });
  it("an order read with batter keeps batter 'buy' from orders, silently; one the family said is never overwritten", async () => {
    const k = await boot({ now: () => new Date(2026, 10, 23, 12) });
    const r = await k.op("import_order_history", { app: "blinkit", orders: [{ date: "2026-11-10", items: [{ item: "idli dosa batter", product: "iD Idli & Dosa Batter", pack: "1 kg" }, { item: "milk", pack: "500 ml" }] }] });
    expect(JSON.stringify(r)).not.toContain("batter ready");
    expect(prepHabits(k.kit.db as never).map((x) => [x.kind, x.value, x.from])).toEqual([["batter", "buy", "orders"]]);
    setPrepHabit(k.kit.db as never, h("batter", "home", "chat", "2026-11-20T10:00:00Z"), "test");
    await k.op("import_order_history", { app: "blinkit", orders: [{ date: "2026-11-21", items: [{ item: "dosa batter", pack: "1 kg" }] }] });
    expect(prepHabits(k.kit.db as never).map((x) => [x.kind, x.value, x.from])).toEqual([["batter", "home", "chat"]]);
  });
  it("asking to add sprouts to the cart keeps sprouts 'buy' from the request; a plan's or refill's line does not", async () => {
    const k = await boot({ now: () => new Date(2026, 10, 23, 12) });
    await k.op("set_cart_line", { item: "moong sprouts", qty: 1, app: "blinkit" });
    expect(prepHabits(k.kit.db as never).map((x) => [x.kind, x.value, x.from])).toEqual([["sprout", "buy", "request"]]);
    await k.op("set_cart_line", { item: "dosa batter", qty: 1, app: "blinkit", source: "meal" });
    expect(prepHabits(k.kit.db as never).some((x) => x.kind === "batter")).toBe(false);
  });
});

describe("Sunday's prep", () => {
  it("says sprouts at home are only assumed; not once they said", async () => {
    const k = await boot({ now: () => new Date("2026-12-13T09:30:00Z") });
    k.planner.week.plans.save([{ date: "2026-12-17", meal: "Lunch", status: "cook", dishes: ["Rajma", "Sprouts salad"], plates: [{ who: "household", dishes: ["Rajma", "Sprouts salad"] }] }], "app");
    expect(k.planner.cycle.weekFacts("2026-12-14", 7)).toMatchObject({ prep: ["soak moong for sprouts Tue", "soak rajma Wed"], prep_assumed: ["sprouts"] });
    setPrepHabit(k.kit.db as never, h("sprout", "home", "sunday", "2026-12-13T10:00:00Z"), "test");
    expect(k.planner.cycle.weekFacts("2026-12-14", 7)!.prep_assumed).toBeUndefined();
  });
});
