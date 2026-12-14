// One item per food across shops: an order's new name filed under the house's item for the same food (by a remembered
// name, the same product, else one model call), never blocked by a failed call; and merge_items for what still split.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import type { ModelCall, ModelRequest } from "./model";

const start = (model?: ModelCall) => boot({ now: () => new Date(2026, 10, 21, 12), model });
type K = Awaited<ReturnType<typeof start>>;
const names = (k: K) => k.rows("items").map((i) => i.name).sort();
const evs = (k: K, name: string) => { const it = k.rows("items").find((i) => i.name === name); return k.rows("item_events").filter((e) => e.item_id === it?.id); };

/** A fake model that answers `same` and keeps every request it was asked. */
const fake = (same: { name: string; as: string }[], plain: { name: string; food: string }[] = []) => {
  const asked: ModelRequest[] = [];
  const model: ModelCall = async (req) => { asked.push(req); return { ok: true, json: { same, plain }, model: "fake" }; };
  return { asked, model };
};
const order = (app: string, date: string, ref: string, items: object[]) => ({ app, orders: [{ date, order_ref: ref, items }] });

describe("orders from any shop land on one item per food", () => {
  it("a banana on Zepto joins the banana bought on another shop", async () => {
    const m = fake([{ name: "Robusta banana", as: "banana" }]);
    const k = await start(m.model);
    await k.op("import_order_history", order("handpickd", "2026-11-01", "H1", [{ item: "banana", group: "few_days", product: "Banana Yelakki", pack: "500 g" }]));
    expect(m.asked).toHaveLength(1);
    const r = await k.op("import_order_history", order("zepto", "2026-11-10", "Z1", [{ item: "Robusta banana", group: "few_days", product: "Banana Robusta", product_id: "z9", pack: "1 kg" }]));
    expect(r).toMatchObject({ recorded: 1 });
    expect(names(k)).toEqual(["banana"]);
    expect(evs(k, "banana").map((e) => [e.app, e.product])).toEqual([["handpickd", "Banana Yelakki"], ["zepto", "Banana Robusta"]]);
    // The shop's product is remembered under the house's item, and the other name is kept on it.
    expect(k.rows("products")).toEqual([expect.objectContaining({ item: "banana", app: "zepto", product_id: "z9" })]);
    expect(JSON.parse(k.rows("items")[0].aka)).toEqual(["robusta banana"]);
    // Sent by that name again: no model call, the same item.
    await k.op("import_order_history", order("zepto", "2026-11-18", "Z2", [{ item: "robusta banana", product: "Banana Robusta", pack: "1 kg" }]));
    expect(m.asked).toHaveLength(2);
    expect(evs(k, "banana")).toHaveLength(3);
  });

  it("two new names for one food in the same batch become one item", async () => {
    const m = fake([{ name: "tamarind", as: "imli" }]);
    const k = await start(m.model);
    await k.op("import_order_history", { app: "handpickd", orders: [
      { date: "2026-11-01", order_ref: "H1", items: [{ item: "imli", group: "monthly", product: "Sweet Tamarind (Imli)" }] },
      { date: "2026-11-12", order_ref: "H2", items: [{ item: "tamarind", group: "monthly", product: "Tamarind Seedless" }] }] });
    expect(names(k)).toEqual(["imli"]);
    expect(evs(k, "imli")).toHaveLength(2);
    // The house's items and the new names go to the call, with their products.
    expect(JSON.parse(m.asked[0].user).new.map((n: { name: string }) => n.name)).toEqual(["imli", "tamarind"]);
    expect(m.asked[0]).toMatchObject({ task: "shopping" });
  });

  it("the same product bought before files a new name without a model call", async () => {
    const m = fake([]);
    const k = await start(m.model);
    await k.op("import_order_history", order("handpickd", "2026-11-01", "H1", [{ item: "ridge gourd", group: "few_days", product: "Tori Ridge Gourd Large" }]));
    const before = m.asked.length;
    await k.op("import_order_history", order("handpickd", "2026-11-12", "H2", [{ item: "tori", group: "few_days", product: "Tori Ridge Gourd Large" }]));
    expect(names(k)).toEqual(["ridge gourd"]);
    expect(m.asked).toHaveLength(before);
  });

  it("different foods stay apart, and a name the model gets wrong is ignored", async () => {
    const m = fake([{ name: "moong dal", as: "nothing known" }, { name: "chaat masala", as: "chaat masala" }]);
    const k = await start(m.model);
    await k.op("import_order_history", order("zepto", "2026-11-01", "Z1", [{ item: "toor dal", group: "monthly" }, { item: "garam masala", group: "monthly" }]));
    await k.op("import_order_history", order("zepto", "2026-11-12", "Z2", [{ item: "moong dal", group: "monthly" }, { item: "chaat masala", group: "monthly" }]));
    expect(names(k)).toEqual(["chaat masala", "garam masala", "moong dal", "toor dal"]);
  });

  it("a failed model call keeps the names as sent and still records the orders", async () => {
    const k = await start(async () => ({ ok: false, code: "daily_budget", message: "spent" }));
    await k.op("import_order_history", order("zepto", "2026-11-01", "Z1", [{ item: "banana", group: "few_days" }]));
    const r = await k.op("import_order_history", order("zepto", "2026-11-12", "Z2", [{ item: "kela", group: "few_days" }]));
    expect(r).toMatchObject({ recorded: 1 });
    expect(names(k)).toEqual(["banana", "kela"]);
  });
});

describe("plain food names", () => {
  it("items sent by a brand go under the food's plain name, and join it once it is known", async () => {
    const m = fake([{ name: "bingo", as: "uncle chipps" }], [{ name: "uncle chipps", food: "chips" }, { name: "bingo", food: "chips" }]);
    const k = await start(m.model);
    await k.op("import_order_history", order("zepto", "2026-11-01", "Z1", [{ item: "uncle chipps", group: "monthly", product: "Uncle Chipps Spicy Treat" },
      { item: "bingo", group: "monthly", product: "Campus Bold Moves Bingo" }, { item: "diet coke", group: "few_days", product: "Diet Coke Can" }]));
    expect(names(k)).toEqual(["chips", "diet coke"]);
    expect(evs(k, "chips").map((e) => e.product)).toEqual(["Uncle Chipps Spicy Treat"]);
    expect(JSON.parse(k.rows("items").find((i) => i.name === "chips").aka).sort()).toEqual(["bingo", "uncle chipps"]);
    // Next time "Uncle Chipps" lands on chips with no model call.
    const before = m.asked.length;
    await k.op("import_order_history", order("zepto", "2026-11-12", "Z2", [{ item: "Uncle Chipps", product: "Uncle Chipps Spicy Treat" }]));
    expect(m.asked).toHaveLength(before);
    expect(evs(k, "chips")).toHaveLength(2);
  });
});

describe("merge_items", () => {
  it("moves the purchases to one item (the most bought, a tie the first named), counts a shared order once, and remembers the other name", async () => {
    const k = await start();
    await k.op("import_order_history", { app: "handpickd", orders: [
      { date: "2026-10-23", order_ref: "H1", items: [{ item: "imli", group: "monthly", product: "Sweet Tamarind (Imli)", pack: "250 g" }] },
      { date: "2026-10-28", order_ref: "H2", items: [{ item: "imli", product: "Sweet Tamarind (Imli)", pack: "250 g" }] },
      { date: "2026-11-04", order_ref: "H3", items: [{ item: "tamarind", group: "monthly", product: "Tamarind Seedless", pack: "250 g" }] }] });
    // The same order H2 sent by the other name too (an agent's slip): one purchase after the merge.
    await k.op("import_order_history", order("handpickd", "2026-10-28", "H2", [{ item: "tamarind", product: "Sweet Tamarind (Imli)", pack: "250 g" }]));
    expect(names(k)).toEqual(["imli", "tamarind"]);
    // Two purchases each (H2 went to both): a tie keeps the first named.
    const r = await k.op("merge_items", { items: ["imli", "tamarind"] });
    expect(r).toMatchObject({ item: "imli", merged: ["tamarind"], purchases: 3 });
    expect(names(k)).toEqual(["imli"]);
    expect(evs(k, "imli").map((e) => e.date).sort()).toEqual(["2026-10-23", "2026-10-28", "2026-11-04"]);
    // A later order sent as tamarind lands on imli.
    await k.op("import_order_history", order("zepto", "2026-11-15", "Z1", [{ item: "Tamarind", product: "Tata Tamarind", pack: "200 g" }]));
    expect(names(k)).toEqual(["imli"]);
    expect(evs(k, "imli")).toHaveLength(4);
  });

  it("into picks the name kept; names that are not items, or one item twice, are refused", async () => {
    const k = await start();
    await k.op("import_order_history", order("zepto", "2026-11-01", "Z1", [{ item: "methi leaves", group: "few_days" }, { item: "methi", group: "few_days" }]));
    expect(await k.op("merge_items", { items: ["methi", "methi leaves"], into: "methi" })).toMatchObject({ item: "methi", merged: ["methi leaves"] });
    expect(await k.op("merge_items", { items: ["methi", "methi leaves"] })).toMatchObject({ error: expect.stringContaining("already one item") });
    expect(await k.op("merge_items", { items: ["methi", "saffron"] })).toMatchObject({ error: expect.stringContaining("no item saffron") });
    // into a plainer name that is no item yet: the kept item is renamed, its old name kept as another name.
    expect(await k.op("merge_items", { items: ["methi"], into: "fenugreek" })).toMatchObject({ item: "fenugreek", merged: [] });
    expect(names(k)).toEqual(["fenugreek"]);
    await k.op("import_order_history", order("zepto", "2026-11-12", "Z2", [{ item: "methi leaves", group: "few_days" }]));
    expect(names(k)).toEqual(["fenugreek"]);
  });
});
