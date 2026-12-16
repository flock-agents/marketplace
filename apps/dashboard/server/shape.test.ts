import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";

const root = join(import.meta.dir, "..");
const H = { "Content-Type": "application/json", "X-Flock-User": "owner", "X-Flock-App-Level": "customise" };

async function boot() {
  const hono = new Hono();
  const dataDir = mkdtempSync(join(tmpdir(), "dashboard-shape-"));
  await mountKit({ hono, env: { appId: "t", dataDir, apiUrl: null, token: null, agent: null } }, { schema, seed, dbFile: ":memory:", appName: "T", codeDir: root });
  const get = async (path: string) => (await hono.request(path, { headers: H })).json() as Promise<any>;
  const post = async (path: string, body: unknown) => { const r = await hono.request(path, { method: "POST", headers: H, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; };
  return { get, post };
}

describe("the shape the template opens", () => {
  it("keeps Overview locked, draws Recent and Readings from page files, and opens owner tables and pages", async () => {
    const { get } = await boot();
    const c = await get("/api/_app/custom");
    expect(c.pages.map((p: any) => [p.id, !!p.locked])).toEqual([["overview", true], ["recent", false], ["readings", false]]);
    expect(JSON.stringify(await get("/api/_app/pages/recent"))).toContain("all_events");
    expect(JSON.stringify(await get("/api/_app/pages/readings"))).toContain("all_readings");
  });
  it("a new event starts as a note dated today; an alert comes with its steps; two sample events come with a body", async () => {
    const { get, post } = await boot();
    const note = await post("/api/_data/events", { title: "Menu photos reshot", _template: "note" });
    expect(note.status).toBe(201);
    expect(note.body.row).toMatchObject({ kind: "Note" });
    expect(note.body.row.at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const alert = await post("/api/_data/events", { title: "Fridge too warm", _template: "alert" });
    expect(alert.body.row.kind).toBe("Alert");
    expect(JSON.stringify(await get(`/api/_data/events/${alert.body.row.id}/_body`))).toContain("Told the person who can fix it");
    const gas = ((await get("/api/_data/events?limit=50")).rows as any[]).find((e) => e.title.startsWith("Gas cylinder"));
    expect(JSON.stringify(await get(`/api/_data/events/${gas.id}/_body`))).toContain("second connection");
  });
});
