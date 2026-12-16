import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit, type Kit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS } from "./db/constants";
import { fillDirections, mountDirection, signWrite } from "./direction";

const root = join(import.meta.dir, "..");
const H = { "Content-Type": "application/json", "X-Flock-User": "owner", "X-Flock-App-Level": "data" };

async function boot() {
  const hono = new Hono();
  let kit: Kit | null = null;
  mountDirection(hono, () => kit);
  kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "money-dir-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, dbFile: ":memory:", appName: "T", settings: SETTINGS, codeDir: root });
  fillDirections(kit);
  const send = async (method: string, path: string, body?: unknown) => {
    const r = await hono.request(path, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { send, kit };
}

describe("spent or received", () => {
  it("a plain amount takes the sign of its direction", () => {
    expect(signWrite({ amount: 640, direction: "Spent" }, null, null)).toEqual({ amount: -640, direction: "Spent" });
    expect(signWrite({ amount: -300, direction: "Received" }, null, null)).toEqual({ amount: 300, direction: "Received" });
    expect(signWrite({ amount: 500 }, "Spent", -100)).toEqual({ amount: -500, direction: "Spent" });
    expect(signWrite({ direction: "Received" }, "Spent", -100)).toEqual({ direction: "Received", amount: 100 });
  });
  it("a signed amount with no direction keeps its sign, as agents write it", () => {
    expect(signWrite({ amount: -999 }, null, null)).toEqual({ amount: -999, direction: "Spent" });
    expect(signWrite({ amount: -999 }, "Received", 50)).toEqual({ amount: -999, direction: "Spent" });
    expect(signWrite({ amount: 5000 }, null, null)).toEqual({ amount: 5000, direction: "Received" });
    expect(signWrite({ amount: "x" }, null, null)).toEqual({ amount: "x" });
  });

  it("Money spent stores a typed amount as spent, Money received as received", async () => {
    const { send } = await boot();
    const spent = await send("POST", "/api/_data/transactions", { _template: "spent", merchant: "Pharmacy", amount: 640 });
    expect(spent.status).toBe(201);
    expect(spent.body.row).toMatchObject({ amount: -640, direction: "Spent" });
    const got = await send("POST", "/api/_data/transactions", { _template: "received", merchant: "Refund", amount: 300 });
    expect(got.body.row).toMatchObject({ amount: 300, direction: "Received" });
    const blank = await send("POST", "/api/_data/transactions", { _template: "spent", merchant: "Later" });
    expect(blank.body.row).toMatchObject({ amount: 0, direction: "Spent" });
    const typed = await send("PATCH", `/api/_data/transactions/${blank.body.row.id}`, { amount: 1200 });
    expect(typed.body.row.amount).toBe(-1200);
    const flipped = await send("PATCH", `/api/_data/transactions/${blank.body.row.id}`, { direction: "Received" });
    expect(flipped.body.row).toMatchObject({ amount: 1200, direction: "Received" });
  });

  it("rows from before keep their amounts and get their direction from the sign", async () => {
    const { send, kit } = await boot();
    kit.sqlite.run("UPDATE transactions SET direction = NULL");
    const before = (await send("GET", "/api/_data/transactions?limit=500")).body.rows as { id: string; amount: number }[];
    fillDirections(kit);
    const after = (await send("GET", "/api/_data/transactions?limit=500")).body.rows as { id: string; amount: number; direction: string }[];
    expect(after.map((r) => [r.id, r.amount])).toEqual(before.map((r) => [r.id, r.amount]));
    for (const r of after) expect(r.direction).toBe(r.amount < 0 ? "Spent" : "Received");
  });
});
