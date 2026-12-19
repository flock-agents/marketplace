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
  const dataDir = mkdtempSync(join(tmpdir(), "bookings-shape-"));
  await mountKit({ hono, env: { appId: "t", dataDir, apiUrl: null, token: null, agent: null } }, { schema, seed, dbFile: ":memory:", appName: "T", settings: SETTINGS, codeDir: root, privateTables: { bookings: "GET/POST/PATCH/DELETE /api/bookings" } });
  const get = async (path: string) => (await hono.request(path, { headers: H })).json() as Promise<any>;
  return { hono, get };
}

describe("the shape the template opens", () => {
  it("draws Services from its page file, keeps Today and Book locked, and opens owner tables and pages", async () => {
    const { get } = await boot();
    const c = await get("/api/_app/custom");
    expect(c.pages.map((p: any) => [p.id, !!p.locked])).toEqual([["today", true], ["book", true], ["services", false]]);
    const page = await get("/api/_app/pages/services");
    expect(JSON.stringify(page)).toContain("all_services");
    const outline = (await get("/api/_app/custom/outline")).text as string;
    expect(outline).toContain("services");
  });
  it("seeds a page for two sample services, and a new service starts from the Service row template", async () => {
    const { hono, get } = await boot();
    const rows = (await get("/api/_data/services?limit=50")).rows as any[];
    const checkup = rows.find((r) => r.name === "Health check-up");
    expect(JSON.stringify(await get(`/api/_data/services/${checkup.id}/_body`))).toContain("No food for 10 to 12 hours");
    const made = await hono.request("/api/_data/services", { method: "POST", headers: H, body: JSON.stringify({ name: "Eye test", _template: "service" }) });
    expect(made.status).toBe(201);
    const row = ((await made.json()) as any).row;
    expect(row).toMatchObject({ name: "Eye test", minutes: 30 });
    expect(JSON.stringify(await get(`/api/_data/services/${row.id}/_body`))).toContain("Before the visit");
  });
});
