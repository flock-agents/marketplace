import { describe, it, expect } from "bun:test";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

// Each page block is declared in flock.app.json customize.views, so the owner's change to its view is saved under its id. The
// declaration and the page file that draws it must agree, and no page draws a row panel or hides a column on phones any more.
const dir = join(import.meta.dir, "..");
const meta = JSON.parse(readFileSync(join(dir, "flock.app.json"), "utf8"));
const pages = join(dir, "src", "pages");
const sources = readdirSync(pages).filter((f) => f.endsWith(".tsx")).map((f) => readFileSync(join(pages, f), "utf8"));
const pageFile = (id: string) => JSON.parse(readFileSync(join(dir, "pages", `${id}.json`), "utf8")) as { type: string; id: string; props: any }[];

describe("money page blocks", () => {
  it("declares each View block with its table, on a page file of customize.pages", () => {
    const views = meta.customize.views as Record<string, { table: string; page: string }>;
    expect(views).toEqual({ all_transactions: { table: "transactions", page: "transactions" }, all_holdings: { table: "holdings", page: "investments" } });
    for (const [id, v] of Object.entries(views)) {
      expect(id).toMatch(/^(?!p_)[a-z0-9_]+$/);
      expect(meta.tables).toContain(v.table);
      expect(Object.keys(meta.customize.pages)).toContain(v.page);
      expect(pageFile(v.page).find((b) => b.id === id)?.props.table, id).toBe(v.table);
    }
  });
  it("Transactions is a list and Investments a table", () => {
    expect(pageFile("transactions").find((b) => b.id === "all_transactions")?.props.view).toMatchObject({ layout: "list", properties: ["merchant", "date", "category", "amount"] });
    expect(pageFile("investments").find((b) => b.id === "all_holdings")?.props.view).toMatchObject({ layout: "table" });
  });
  it("no page keeps a row panel, an expanded row or a phone-hidden column", () => {
    for (const s of sources) expect(s).not.toMatch(/RowPanel|expanded=|phone: "hide"/);
  });
});
