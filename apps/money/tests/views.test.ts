import { describe, it, expect } from "bun:test";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

// Each page block (a DataView) is declared in flock.app.json customize.views, so the owner's change to its view is saved under its
// id. The declaration and the page must agree, and no page draws a row panel or hides a column on phones any more.
const dir = join(import.meta.dir, "..");
const meta = JSON.parse(readFileSync(join(dir, "flock.app.json"), "utf8"));
const pages = join(dir, "src", "pages");
const sources = readdirSync(pages).filter((f) => f.endsWith(".tsx")).map((f) => readFileSync(join(pages, f), "utf8"));

describe("money page blocks", () => {
  it("declares each DataView block with its table and a page of customize.pages", () => {
    const views = meta.customize.views as Record<string, { table: string; page: string }>;
    expect(views).toEqual({ all_transactions: { table: "transactions", page: "transactions" }, all_holdings: { table: "holdings", page: "investments" } });
    for (const [id, v] of Object.entries(views)) {
      expect(id).toMatch(/^(?!p_)[a-z0-9_]+$/);
      expect(meta.tables).toContain(v.table);
      expect(Object.keys(meta.customize.pages)).toContain(v.page);
      expect(sources.some((s) => s.includes(`id="${id}" table="${v.table}"`)), id).toBe(true);
    }
  });
  it("Transactions is a list and Investments a table", () => {
    const src = (f: string) => readFileSync(join(pages, f), "utf8");
    expect(src("TransactionsPage.tsx")).toContain('layout: "list", properties: ["merchant", "date", "category", "amount"]');
    expect(src("InvestmentsPage.tsx")).toContain('layout: "table"');
  });
  it("no page keeps a row panel, an expanded row or a phone-hidden column", () => {
    for (const s of sources) expect(s).not.toMatch(/RowPanel|expanded=|phone: "hide"/);
  });
});
