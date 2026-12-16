import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { normalisePlanTimes } from "./times";

const H = { "content-type": "application/json", "X-Flock-User": "maya", "X-Flock-App-Level": "data" };
const boot = async () => {
  const hono = new Hono();
  await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "itinerary-times-")), apiUrl: null, token: null, agent: null } }, { schema, seed, dbFile: ":memory:", appName: "T", beforeWrite: normalisePlanTimes });
  return hono;
};
const post = async (hono: Hono, table: string, body: unknown) => {
  const r = await hono.request(`/api/_data/${table}`, { method: "POST", headers: H, body: JSON.stringify(body) });
  return { status: r.status, row: ((await r.json()) as { row: Record<string, unknown> }).row };
};

describe("a plan item's time", () => {
  it("is kept as HH:MM, so 9:30 sorts before 19:30; anything else as typed", async () => {
    const ctx = { op: "insert" as const, stored: null, template: null, by: "user:maya" };
    const time = async (t: string) => (await normalisePlanTimes("plan", { time: t }, ctx)).time;
    expect(await time("9:30")).toBe("09:30");
    expect(await time("7.30 pm")).toBe("19:30");
    expect(await time("evening")).toBe("evening");
    expect(await normalisePlanTimes("packing", { time: "9:30" }, ctx)).toEqual({ time: "9:30" });
  });
  it("is tidied on every write through the kit, and the day reads in time order", async () => {
    const hono = await boot();
    const late = await post(hono, "plan", { day: "2027-02-01", time: "19:30", kind: "food", title: "Dinner" });
    const early = await post(hono, "plan", { day: "2027-02-01", time: "9:30", kind: "do", title: "Walk" });
    expect(early.row.time).toBe("09:30");
    const r = await hono.request(`/api/_data/plan/${early.row.id}`, { method: "PATCH", headers: H, body: JSON.stringify({ time: "8.15" }) });
    expect(((await r.json()) as { row: Record<string, unknown> }).row.time).toBe("08:15");
    const day = (await (await hono.request("/api/_data/plan?day=2027-02-01&sort=time", { headers: H })).json() as { rows: { id: string }[] }).rows;
    expect(day.map((x) => x.id)).toEqual([String(early.row.id), String(late.row.id)]);
  });
});

describe("a new row from + New", () => {
  it("a plan item needs only its day and title: it is a thing to do", async () => {
    const r = await post(await boot(), "plan", { day: "2027-02-02", title: "Spice market" });
    expect(r.status).toBe(201);
    expect(r.row.kind).toBe("do");
  });
  it("a budget category needs only its name: its limit starts at 0", async () => {
    const r = await post(await boot(), "trip_budget", { category: "Souvenirs" });
    expect(r.status).toBe(201);
    expect(r.row.limit_amount).toBe(0);
  });
});
