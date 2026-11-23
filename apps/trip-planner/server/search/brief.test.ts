import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { searchRoutes } from "./routes";
import { agentOps } from "../agentOps";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-brief-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  searchRoutes(hono, kit, {});
  const post = (body: unknown) => hono.request("/api/brief", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const get = async () => (await hono.request("/api/brief")).json() as Promise<any>;
  return { hono, kit, post, get };
};

const MUNNAR = { place: "Munnar", start_date: "2026-12-20", end_date: "2026-12-24", adults: 2, children_ages: [6, 9], stay_budget_per_night: 6000, stay_sites: ["booking.com"] };

describe("trip brief", () => {
  it("saves a brief and reads it back", async () => {
    const { post, get } = await boot();
    const res = await (await post(MUNNAR)).json() as any;
    expect(res).toMatchObject({ ok: true, said: "Saved: Munnar, 20 Dec–24 Dec, 2 adults, 2 children." });
    const b = (await get()).brief;
    expect(b).toMatchObject({ place: "Munnar", adults: 2, children_ages: [6, 9], stay_sites: ["booking.com"], stay_budget_per_night: 6000 });
  });
  it("only sent fields change", async () => {
    const { post, get } = await boot();
    await post(MUNNAR);
    await post({ stay_budget_per_night: 8000, children_ages: null });
    const b = (await get()).brief;
    expect(b).toMatchObject({ place: "Munnar", adults: 2, stay_budget_per_night: 8000, children_ages: null });
  });
  it("missing names what a stay search needs", async () => {
    const { post, get } = await boot();
    expect((await get()).missing.stay).toEqual(["place", "start_date", "end_date", "adults", "stay_budget_per_night", "stay_sites"]);
    const res = await (await post({ place: "Goa" })).json() as any;
    expect(res.missing).toEqual(["start_date", "end_date", "adults", "stay_budget_per_night", "stay_sites"]);
    await post(MUNNAR);
    expect((await get()).missing.travel).toEqual(["from_place", "travel_modes", "flight_budget_per_person", "travel_sites"]);
  });
  it("refuses an end before the start", async () => {
    const { post } = await boot();
    const r = await post({ ...MUNNAR, end_date: "2026-12-10" });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ ok: false, say: "The trip can't end before it starts." });
  });
  it("refuses bad input", async () => {
    const { post } = await boot();
    const r = await (await post({ adults: 0 })).json() as any;
    expect(r.ok).toBe(false);
    expect(typeof r.say).toBe("string");
  });
  it("must-dos become approved family activities, once", async () => {
    const { post, hono } = await boot();
    await post({ must_dos: ["Spice walk", "Boating"] });
    await post({ must_dos: ["spice walk", "Trek"] });
    const rows = (((await (await hono.request("/api/_data/activities?limit=100")).json()) as any).rows as any[]).filter((r) => !r._sample);
    expect(rows.map((r) => r.name).sort()).toEqual(["Boating", "Spice walk", "Trek"]);
    expect(rows.every((r) => r.source === "family" && r.status === "approved")).toBe(true);
  });
  it("brief is not writable through _data", async () => {
    const { hono } = await boot();
    const r = await hono.request("/api/_data/brief", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ place: "x" }) });
    expect(r.status).toBe(404);
  });
  it("set_brief operation writes as the agent", async () => {
    const { hono, kit } = await boot();
    const out = await agentOps(() => hono).set_brief(MUNNAR, { platform: {} as any, agentId: "trip-agent", pressToken: null } as any) as any;
    expect(out.ok).toBe(true);
    expect((kit.db.select().from(schema.brief).all() as any[])[0].updated_by).toBe("agent:trip-agent");
  });
});
