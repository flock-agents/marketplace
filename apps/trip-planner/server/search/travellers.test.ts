// The trip's travellers as the page shows them: adults and each child's age apart (Task 6 sim: 2 adults and a child of 6
// read "3 adults" on the Route header, from the shortlist's head count).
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
import { shortlistView } from "./shortlist";

describe("shortlist trip travellers", () => {
  it("gives adults and children's ages beside the head count", async () => {
    const hono = new Hono();
    const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-trav-")), apiUrl: null, token: null, agent: null } },
      { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
    searchRoutes(hono, kit, {});
    const res = await hono.request("/api/brief", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ place: "Varkala", start_date: "2026-12-25", end_date: "2026-12-30", adults: 2, children_ages: [6] }) });
    expect(res.status).toBe(200);
    expect(shortlistView(kit).trip).toMatchObject({ travellers: 3, adults: 2, children_ages: [6] });
  });
});
