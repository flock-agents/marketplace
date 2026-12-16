import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS } from "./db/constants";

const root = join(import.meta.dir, "..");
const H = { "Content-Type": "application/json", "X-Flock-User": "owner", "X-Flock-App-Level": "customise" };

async function boot() {
  const hono = new Hono();
  const dataDir = mkdtempSync(join(tmpdir(), "money-shape-"));
  await mountKit({ hono, env: { appId: "t", dataDir, apiUrl: null, token: null, agent: null } }, { schema, seed, dbFile: ":memory:", appName: "T", settings: SETTINGS, codeDir: root });
  const get = async (path: string) => (await hono.request(path, { headers: H })).json() as Promise<any>;
  const post = async (path: string, body: unknown) => { const r = await hono.request(path, { method: "POST", headers: H, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; };
  return { get, post };
}

describe("the shape the template opens", () => {
  it("draws Transactions and Investments from page files; Overview stays locked; owner tables and pages are open", async () => {
    const { get } = await boot();
    const c = await get("/api/_app/custom");
    expect(c.pages.map((p: any) => [p.id, !!p.locked])).toEqual([["overview", true], ["transactions", false], ["budgets", false], ["investments", false], ["goals", false]]);
    expect(JSON.stringify(await get("/api/_app/pages/transactions"))).toContain("all_transactions");
    const inv = JSON.stringify(await get("/api/_app/pages/investments"));
    for (const id of ["worth", "invested", "by_kind", "all_holdings"]) expect(inv).toContain(id);
  });
  it("a new transaction, holding or goal starts from its row template, so every required field is filled", async () => {
    const { post } = await boot();
    const t = await post("/api/_data/transactions", { merchant: "Chemist", _template: "spent" });
    expect(t.status).toBe(201);
    expect(t.body.row).toMatchObject({ merchant: "Chemist", category: "Groceries", amount: 0 });
    expect(t.body.row.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await post("/api/_data/holdings", { name: "Liquid fund", _template: "holding" })).body.row).toMatchObject({ kind: "Index funds", invested: 0, value: 0 });
    expect((await post("/api/_data/goals", { goal: "Bike", _template: "goal" })).body.row).toMatchObject({ saved: 0, target: 100000 });
  });
  it("seeds a page for a sample holding and a sample goal", async () => {
    const { get } = await boot();
    const fd = ((await get("/api/_data/holdings?limit=50")).rows as any[]).find((r) => r.name === "SBI FD · 7.1%");
    expect(JSON.stringify(await get(`/api/_data/holdings/${fd.id}/_body`))).toContain("Before it matures");
    const goa = ((await get("/api/_data/goals?limit=50")).rows as any[]).find((r) => r.goal === "Goa trip");
    expect(JSON.stringify(await get(`/api/_data/goals/${goa.id}/_body`))).toContain("Assagao");
  });
});
