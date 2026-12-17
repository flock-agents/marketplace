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

describe("invoices page blocks", () => {
  it("declares each View block with its table, on a page file of customize.pages", () => {
    const views = meta.customize.views as Record<string, { table: string; page: string }>;
    expect(views).toEqual({ all_customers: { table: "customers", page: "customers" } });
    for (const [id, v] of Object.entries(views)) {
      expect(id).toMatch(/^(?!p_)[a-z0-9_]+$/);
      expect(meta.tables).toContain(v.table);
      expect(Object.keys(meta.customize.pages)).toContain(v.page);
      expect(pageFile(v.page).find((b) => b.id === id)?.props.table, id).toBe(v.table);
    }
  });
  it("Customers is a list with each one's GSTIN, phone and email (as released); the Invoices table edits its dates in place and keeps the money and status read-only", () => {
    const src = (f: string) => readFileSync(join(pages, f), "utf8");
    expect(pageFile("customers").find((b) => b.id === "all_customers")?.props.view).toMatchObject({ layout: "list", properties: ["name", "gstin", "phone", "email"] });
    const inv = src("InvoicesPage.tsx");
    expect(inv).toContain("onCellChange: saveCell");
    for (const k of ["total", "balance"]) expect(inv).toMatch(new RegExp(`key: "${k}".*render:`));
    for (const k of ["customer_name", "status_label"]) expect(inv).toMatch(new RegExp(`key: "${k}".*editable: false`));
  });
  it("no page keeps a row panel, an expanded row or a phone-hidden column", () => {
    for (const s of sources) expect(s).not.toMatch(/RowPanel|CustomerPanel|expanded=|phone: "hide"/);
  });
});
