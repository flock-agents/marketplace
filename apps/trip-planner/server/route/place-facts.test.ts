import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { activities } from "../search/schema";
import { addActivitySuggestions } from "../search/activities";
import { thingsToDo } from "./find";

const OPTIONS = [
  { name: "En Ooru Tribal Heritage Village", address: "Pookode, Wayanad", lat: 11.5421, lng: 76.0272, rating: "4.4", url: "https://enooru.example.org/visit", distance_km: 12 },
  { name: "Banasura Sagar Dam", address: "Padinjarathara, Kerala", lat: 11.6709, lng: 75.9575 },
  { name: "Old fort", url: "http://fort.example.org/", lat: 999, lng: 76 },
];
const search = (async () => ({ ok: true, data: { options: OPTIONS } })) as any;
const LIKES = {} as any;

describe("thingsToDo keeps each picked place's own page and point", () => {
  it("carries url, lat and lng from the search's option, never from the model's answer", async () => {
    const model = { json: async () => ({ ok: true, json: { picks: [
      { id: "p2", why: "A big dam with boats." },
      { id: "p1", why: "Tribal huts and crafts.", url: "https://invented.example/x", page: "https://invented.example/y", lat: 1, lng: 2 },
    ] } }) } as any;
    const out = await thingsToDo(search, model, { place: "Wayanad" }, LIKES, true);
    expect(out).toEqual([
      { name: "Banasura Sagar Dam", place: "Padinjarathara, Kerala", why: "A big dam with boats.", lat: 11.6709, lng: 75.9575 },
      { name: "En Ooru Tribal Heritage Village", place: "Pookode, Wayanad", why: "Tribal huts and crafts.", page: "https://enooru.example.org/visit", lat: 11.5421, lng: 76.0272 },
    ]);
  });
  it("keeps them with no model too, and drops a link that is not https or a point that is not on the map", async () => {
    const out = await thingsToDo(search, undefined, { place: "Wayanad" }, LIKES, false);
    expect(out[0]).toMatchObject({ page: "https://enooru.example.org/visit", lat: 11.5421, lng: 76.0272 });
    expect(out[2]).toEqual({ name: "Old fort", place: "Wayanad", why: "Near Wayanad." });
  });
});

describe("addActivitySuggestions stores the place search's page and point", () => {
  const boot = async () => {
    const hono = new Hono();
    const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-ttd-")), apiUrl: null, token: null, agent: null } },
      { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
    kit.db.delete(activities).run();
    const row = (n: string) => (kit.db.select().from(activities).all() as any[]).find((a) => a.name === n);
    return { kit, row };
  };
  const ITEM = { name: "En Ooru", place: "Pookode, Wayanad", why: "Huts.", page: "https://enooru.example.org/visit", lat: 11.5421, lng: 76.0272 };

  it("a search's own item keeps its page, and its point as the pin (marked the search's, no geocoding)", async () => {
    const { kit, row } = await boot();
    const asked: string[] = [];
    await addActivitySuggestions(kit, { geocode: async (q) => { asked.push(q); return { lat: 1, lng: 1 }; } }, [ITEM, { name: "No point", why: "x" }], "app", undefined, { search: true });
    expect(row("En Ooru")).toMatchObject({ page: "https://enooru.example.org/visit", lat: 11.5421, lng: 76.0272, pin_by: "search", photo: null });
    expect(row("No point")).toMatchObject({ page: null, lat: 1, lng: 1, pin_by: null });
    expect(asked).toContain("No point");
    expect(asked).not.toContain("Pookode, Wayanad");
  });
  it("the same fields from an agent are not read: its page is not fetched and its pin is geocoded as before", async () => {
    const { kit, row } = await boot();
    await addActivitySuggestions(kit, { geocode: async () => ({ lat: 5, lng: 6 }) }, [ITEM], "agent");
    expect(row("En Ooru")).toMatchObject({ page: null, lat: 5, lng: 6, pin_by: null });
  });
  it("a search item's page that is not https is dropped", async () => {
    const { kit, row } = await boot();
    await addActivitySuggestions(kit, {}, [{ ...ITEM, page: "http://enooru.example.org/" }], "app", undefined, { search: true });
    expect(row("En Ooru").page).toBeNull();
  });
});
