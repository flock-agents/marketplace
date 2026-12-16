import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS } from "./db/constants";
import { SERVER_COLUMNS } from "./invoice-routes";

const root = join(import.meta.dir, "..");
const H = { "Content-Type": "application/json", "X-Flock-User": "owner", "X-Flock-App-Level": "customise" };

async function boot() {
  const hono = new Hono();
  const dataDir = mkdtempSync(join(tmpdir(), "invoices-shape-"));
  await mountKit({ hono, env: { appId: "t", dataDir, apiUrl: null, token: null, agent: null } }, { schema, seed, dbFile: ":memory:", appName: "T", serverColumns: SERVER_COLUMNS, settings: SETTINGS, codeDir: root });
  return async (path: string) => (await hono.request(path, { headers: H })).json() as Promise<any>;
}

describe("the shape the template opens", () => {
  it("draws Customers from its page file and keeps every page locked; owner tables and pages are open", async () => {
    const get = await boot();
    const c = await get("/api/_app/custom");
    expect(c.pages.map((p: any) => [p.id, !!p.locked])).toEqual([["invoices", true], ["customers", true], ["settings", true]]);
    expect(JSON.stringify(await get("/api/_app/pages/customers"))).toContain("all_customers");
    const invoices = c.tables.find((t: any) => t.id === "invoices");
    expect(invoices.fields.find((f: any) => f.id === "status")).toMatchObject({ type: "status", locked: true });
    const customers = c.tables.find((t: any) => t.id === "customers");
    expect(customers.fields.find((f: any) => f.id === "email")).toMatchObject({ type: "email" });
  });
  it("a customer's page lists their invoices, and two sample customers come with notes", async () => {
    const get = await boot();
    const rows = (await get("/api/_data/customers?limit=50")).rows as any[];
    const cafe = rows.find((r) => r.name === "Third Wave Kitchens Pvt Ltd");
    const body = JSON.stringify(await get(`/api/_data/customers/${cafe.id}/_body`));
    expect(body).toContain("Purchase order");
    expect(body).toContain("their_invoices");
  });
});
