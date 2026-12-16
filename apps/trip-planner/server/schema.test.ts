import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { OPERATION_NAMES } from "./agentOps";
import { existsSync, readFileSync, readdirSync, statSync } from "fs";

const boot = async () => {
  const hono = new Hono();
  await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-planner-schema-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  return hono;
};

describe("trip planner data", () => {
  it("exposes only stops and activities", async () => {
    // The kit lists a private table by name with its route hint only (no columns, no /api/_data route).
    const s = await (await (await boot()).request("/api/_data/_schema")).json() as any;
    expect(Object.entries(s.tables).filter(([, t]: [string, any]) => t.columns).map(([n]) => n)).toEqual(["activities", "stops"]);
    expect(Object.keys(s.tables).sort()).toEqual(["activities", "asks", "bookings", "brief", "calendar_pushes", "candidates", "change_log", "event_puts", "places", "rejections", "route_rows", "search_runs", "setup_asks", "setup_items", "status_checks", "stops"]);
    for (const n of ["bookings", "places", "status_checks", "brief", "search_runs", "candidates", "rejections", "route_rows", "change_log"]) expect(s.tables[n].routes).toBeString();
    expect((await (await boot()).request("/api/_data/bookings")).status).toBe(404);
  });
  it("route_rows and activities have photo", async () => {
    const hono = await boot();
    const s = await (await hono.request("/api/_data/_schema")).json() as any;
    expect(s.tables.activities.columns.map((c: any) => c.name ?? c)).toContain("photo");
    expect(schema.route_rows.photo).toBeDefined();
  });
  it("stops has no passport or id column", async () => {
    const s = await (await (await boot()).request("/api/_data/_schema")).json() as any;
    const names = (s.tables.stops.columns as { name: string }[]).map((c) => c.name);
    expect(names.length).toBeGreaterThan(10);
    for (const n of names) expect(n).not.toMatch(/passport|aadhaar|id_number/);
  });
  it("seeds a sample trip", async () => {
    const rows = (await (await (await boot()).request("/api/_data/stops?limit=100")).json() as any).rows as { kind: string; _sample: boolean }[];
    expect(rows.length).toBeGreaterThanOrEqual(6);
    expect(rows.every((r) => r._sample === true)).toBe(true);
    for (const k of ["flight", "stay", "activity"]) expect(rows.map((r) => r.kind)).toContain(k);
  });
});

// The manifest says what the agent can call: it must match the code, both ways.
const root = join(import.meta.dir, "..");
const json = (f: string) => JSON.parse(readFileSync(join(root, f), "utf8"));
const sources = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? sources(p) : /\.ts$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : []; });

describe("the manifest", () => {
  const app = json("flock.app.json");
  it("declares every operation the app answers, and answers every operation it declares", () => {
    const declared = app.agentInterface.operations.map((o: { name: string }) => o.name).sort();
    expect(declared).toEqual([...OPERATION_NAMES].sort());
    for (const n of ["set_route", "change_route", "changes_since", "row_booked", "add_candidates", "activity_booked", "suggest_activities"]) expect(declared).toContain(n);
  });
  it("declares every intent the server sends", () => {
    const code = sources(join(root, "server")).map((f) => readFileSync(f, "utf8")).join("\n");
    const sent = new Set([...code.matchAll(/\b(?:ask|stampThenAsk)\("([a-z-]+)"/g), ...code.matchAll(/_INTENT = "([a-z-]+)"/g)].map((m) => m[1]));
    const declared = app.agentInterface.intents.map((i: { name: string }) => i.name);
    expect([...sent].sort()).toEqual(expect.arrayContaining(["find-options", "find-stays", "book", "fix-clash", "ideas", "swap", "fit-in", "search-site", "tell-person"]));
    for (const n of sent) expect(declared).toContain(n);
    for (const n of declared) expect([...sent]).toContain(n);
  });
  it("tells the find and book jobs never to change the brief, and set_route to take travellers", () => {
    const by = (n: string) => app.agentInterface.intents.find((i: { name: string }) => i.name === n).instructions as string;
    for (const n of ["find-options", "find-stays", "book"]) expect(by(n)).toMatch(/never call set_brief/i);
    for (const n of ["find-options", "find-stays"]) expect(by(n)).toContain("never the app's search operation");
    const sa = app.agentInterface.operations.find((o: { name: string }) => o.name === "suggest_activities").description as string;
    expect(sa).toContain("said");
    expect(sa).toContain("best_time");
    expect(app.agentInterface.intents.find((i: { name: string }) => i.name === "suggest-activities").instructions).toContain("best_time");
    expect(`${sa} ${app.agentInterface.intents.find((i: { name: string }) => i.name === "suggest-activities").description}`).not.toMatch(/approve|reject/i);
    for (const n of ["find-options", "find-stays"]) expect(by(n)).toContain("If nothing is found, still call add_candidates with items: [] and a one-line note saying why.");
    expect(app.agentInterface.operations.find((o: { name: string }) => o.name === "search").description).toContain("not for a route row's find job");
    const op = app.agentInterface.operations.find((o: { name: string }) => o.name === "set_route").description as string;
    expect(op).toContain("travellers");
    expect(op).toContain("Always pass travellers when you know them.");
  });
  it("has the tabs Route, Compare stays, Places & days and Bookings (the map sits beside the route), and no old page", () => {
    expect(app.pages).toEqual(["route", "stays", "days", "bookings"]);
    expect(app.labels).toMatchObject({ "nav.route": "Route", "nav.stays": "Stays", "nav.days": "Places & days", "nav.bookings": "Bookings" });
    expect(Object.keys(app.labels).filter((k) => /itinerary|map|shortlist/.test(k))).toEqual([]);
  });
  it("opens its shape as data: pages locked, stops and things to do with their own fields and pages, owner tables and pages", async () => {
    const hono = await boot();
    const c = await (await hono.request("/api/_app/custom")).json() as any;
    expect(c.pages.filter((p: any) => !p.owner).map((p: any) => [p.id, p.locked])).toEqual([["route", true], ["stays", true], ["days", true], ["bookings", true]]);
    const status = (t: string) => c.tables.find((x: any) => x.id === t).fields.find((f: any) => f.id === "status");
    expect(status("activities")).toMatchObject({ type: "status", locked: true });
    expect(status("stops")).toMatchObject({ type: "status", locked: true });
    const app = JSON.parse(readFileSync(join(root, "flock.app.json"), "utf8"));
    expect(app.customize).toMatchObject({ ownerTables: true, ownerPages: true, tables: { stops: { addFields: true, body: true }, activities: { addFields: true, body: true } } });
  });
  it("seeds a sample page for a stop and a thing to do, and new things to do start as a family idea", async () => {
    const hono = await boot();
    const rows = async (t: string) => ((await (await hono.request(`/api/_data/${t}?limit=50`)).json()) as any).rows as any[];
    const body = async (t: string, id: string) => (await (await hono.request(`/api/_data/${t}/${id}/_body`)).json()) as any;
    const park = (await rows("stops")).find((r) => r.title === "Eravikulam National Park");
    expect(JSON.stringify(await body("stops", park.id))).toContain("Book the entry slot online");
    const museum = (await rows("activities")).find((r) => r.name === "Tea Museum");
    expect(JSON.stringify(await body("activities", museum.id))).toContain("tasting");
    const made = await hono.request("/api/_data/activities", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Spice garden walk", _template: "family_idea" }) });
    expect(made.status).toBe(201);
    const row = ((await made.json()) as any).row;
    expect(row).toMatchObject({ source: "family", status: "suggested" });
    expect(JSON.stringify(await body("activities", row.id))).toContain("Before you go");
  });
  // The Flock with data apps (customize: owner tables and pages, row pages), which also runs app jobs and events.
  const MIN_FLOCK = "0.34.0";
  it(`is one version everywhere: 0.13.1-beta.1, needing Flock ${MIN_FLOCK}`, () => {
    // The assembled copy the server tests run in holds only flock.app.json; in the package the other three are checked too.
    // catalog.json is generated (gen-schemas) and carries the version, not the Flock it needs.
    for (const f of ["flock.app.json", "flock.marketplace.json", "catalog.json", "CHANGELOG.md"]) {
      if (!existsSync(join(root, f))) { expect(f).not.toBe("flock.app.json"); continue; }
      if (f === "CHANGELOG.md") { expect(readFileSync(join(root, f), "utf8")).toMatch(/^# Changelog\n\n## 0\.13\.1-beta\.1\n/); continue; }
      if (f === "catalog.json") { expect([f, json(f).version]).toEqual([f, "0.13.1-beta.1"]); continue; }
      expect([f, json(f).version, json(f).minFlockVersion]).toEqual([f, "0.13.1-beta.1", MIN_FLOCK]);
    }
  });
  // 0.12.0: the trip writes Flock's event store, which takes writes only from a package that declares it.
  it("declares \"events\": true", () => {
    expect(json("flock.app.json").events).toBe(true);
  });
});
