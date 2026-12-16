import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed, sampleHoldings, sampleTransactions } from "./db/seed";

const columns = async (table: string) => {
  const hono = new Hono();
  await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "money-data-")), apiUrl: null, token: null, agent: null } }, { schema, dbFile: ":memory:", appName: "T" });
  const s = await (await hono.request("/api/_data/_schema")).json() as any;
  return (s.tables[table].columns as { name: string }[]).map((c) => c.name);
};

describe("money data", () => {
  it("transactions have no account", async () => {
    expect(await columns("transactions")).not.toContain("account");
    for (const t of sampleTransactions()) expect(Object.keys(t)).not.toContain("account");
    expect(Object.keys(schema)).not.toContain("ACCOUNTS");
  });
  it("holdings store worth and invested only; the gain and change are worked out", async () => {
    expect(await columns("holdings")).not.toContain("change_pct");
    for (const h of sampleHoldings) expect(Object.keys(h)).not.toContain("change_pct");
    const hono = new Hono();
    await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "money-data-")), apiUrl: null, token: null, agent: null } },
      { schema, seed, dbFile: ":memory:", appName: "T", codeDir: join(import.meta.dir, "..") });
    const rows = ((await (await hono.request("/api/_data/holdings?limit=50", { headers: { "X-Flock-User": "owner" } })).json()) as any).rows as any[];
    const of = (name: string) => rows.find((r) => r.name.startsWith(name));
    expect(of("Parag Parikh")).toMatchObject({ gain: 280000 });
    expect(of("Parag Parikh").change).toBeCloseTo(0.292, 3);
    expect(of("SBI FD")).toMatchObject({ gain: 0, change: 0 });
    const goals = ((await (await hono.request("/api/_data/goals?limit=50", { headers: { "X-Flock-User": "owner" } })).json()) as any).rows as any[];
    expect(goals.find((g) => g.goal === "Goa trip").progress).toBeCloseTo(0.82, 2);
  });
});
