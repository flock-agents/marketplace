// Live run 5 on 35871: every booking got Butler's guess ["Shiva","Ankita","Agastya"], and the ask-back said "just you". The
// Hyderabad flight's ticket named four: Gowri (the owner's mother) too. Travellers now come from the ticket (the Family
// Calendar event the booking's reference is on, get_booking_travellers): an agent's list that disagrees is replaced and the
// reply says so; and the trip's who is asked back from the tickets' names.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { mountRoutes } from "./routes";
import { routeRoutes } from "./route/routes";
import { mountBriefRoutes } from "./search/routes";
import { setupRoutes } from "./setup/routes";
import { agentOps } from "./agentOps";

const FOUR = ["Gowri Shankar", "Shiva Shankar", "Ankita Mishra", "Agastya"];
const TICKETS: Record<string, string[]> = { CY7L7M: FOUR, "7003100014": ["Shiva Shankar", "Ankita Mishra", "Agastya"] };

const boot = async (tickets: Record<string, string[]> | null = TICKETS) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "hyderabad-weekend-trip", dataDir: mkdtempSync(join(tmpdir(), "trip-trav-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  mountRoutes(hono, kit, null, undefined, tickets ? { ticketTravellers: async (refs) => refs.map((r) => tickets[r.toUpperCase()]).find(Boolean) ?? [] } : {});
  routeRoutes(hono, kit, { intent: async () => ({ ok: true }) });
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit);
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "family-butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  await ops.set_route({ start: { place: "Bengaluru", date: "2026-12-04" }, stops: [{ place: "Hyderabad", nights: 1 }], end: { place: "Bengaluru", date: "2026-12-06" },
    travellers: { adults: 2, children_ages: [6] }, known: ["where", "when", "who"] } as any, ctx);
  const traveller = (ref: string) => JSON.parse((kit.sqlite.query("SELECT travellers FROM bookings WHERE ref = ?").get(ref) as any).travellers);
  return { kit, ops, ctx, traveller };
};
const flight = { kind: "flight", provider: "IndiGo", ref: "CY7L7M", source: "email", travellers: ["Shiva", "Ankita", "Agastya"],
  legs: [{ number: "6E 6404", from: "Bengaluru", to: "Hyderabad", depart_at: "2026-12-04T13:35", arrive_at: "2026-12-04T15:00" }] };

describe("run 5: travellers come from the ticket", () => {
  it("the agent's guess disagrees with the ticket: the ticket's four are kept, and the reply says so", async () => {
    const t = await boot();
    const r = await t.ops.add_booking(flight, t.ctx) as any;
    expect(r.ok).toBe(true);
    expect(t.traveller("CY7L7M")).toEqual(FOUR);
    expect(r.said).toContain("Travellers from the ticket: Gowri Shankar, Shiva Shankar, Ankita Mishra, Agastya (not Shiva, Ankita, Agastya).");
  });
  it("the agent's list agrees with the ticket: the ticket's names, nothing said", async () => {
    const t = await boot();
    const r = await t.ops.add_booking({ ...flight, ref: "7003100014", kind: "train", provider: "IRCTC", legs: [{ from: "Hyderabad", to: "Bengaluru", depart_at: "2026-12-05T21:05", arrive_on: "2026-12-06" }] }, t.ctx) as any;
    expect(t.traveller("7003100014")).toEqual(["Shiva Shankar", "Ankita Mishra", "Agastya"]);
    expect(r.said).not.toContain("Travellers from the ticket");
  });
  it("no ticket to read (an older Flock, no calendar): the agent's list stands", async () => {
    const t = await boot(null);
    await t.ops.add_booking(flight, t.ctx);
    expect(t.traveller("CY7L7M")).toEqual(["Shiva", "Ankita", "Agastya"]);
  });
  it("who is asked back from the tickets' names, never as the route's guess", async () => {
    const t = await boot();
    await t.ops.add_booking(flight, t.ctx);
    const s = await t.ops.status({}, t.ctx) as any;
    expect(s.focus).toContain("Ask back (known): who: 4 on the tickets: Gowri Shankar, Shiva Shankar, Ankita Mishra, Agastya");
  });
  it("when the counts and the tickets agree, both are said: 3 adults, 1 child (6): the names", async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-04" }, stops: [{ place: "Hyderabad", nights: 1 }], end: { place: "Bengaluru", date: "2026-12-06" },
      travellers: { adults: 3, children_ages: [6] }, known: ["who"] } as any, t.ctx);
    await t.ops.add_booking(flight, t.ctx);
    const s = await t.ops.status({}, t.ctx) as any;
    expect(s.focus).toContain("Ask back (known): who: 3 adults, 1 child (6): Gowri Shankar, Shiva Shankar, Ankita Mishra, Agastya");
  });
  it("a who confirmed before the ticket named others is asked back again", async () => {
    const t = await boot();
    await t.ops.status({}, t.ctx);
    await t.ops.setup_confirm({ keys: ["who"] }, t.ctx);
    await t.ops.add_booking(flight, t.ctx);
    expect((t.kit.sqlite.query("SELECT state FROM setup_items WHERE key = 'who'").get() as any).state).toBe("known");
  });
});

// Live run 5: Hyderabad's stop said 2 nights though the train home leaves on the 5th (arrive 4 Dec, leave 5 Dec: 1 night).
describe("a stop's nights follow its booked legs", () => {
  it("Hyderabad, set as 2 nights, booked in on the 4th and out on the 5th: 1 night", async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-04" }, stops: [{ place: "Hyderabad", nights: 2 }], end: { place: "Bengaluru", date: "2026-12-06" } } as any, t.ctx);
    await t.ops.add_booking(flight, t.ctx);
    await t.ops.add_booking({ kind: "train", provider: "IRCTC", ref: "7003100014", source: "email", travellers: ["Shiva"], legs: [{ from: "Hyderabad", to: "Bengaluru", depart_at: "2026-12-05T21:05", arrive_on: "2026-12-06" }] }, t.ctx);
    expect((t.kit.sqlite.query("SELECT nights FROM route_rows WHERE type = 'stop'").get() as any).nights).toBe(1);
  });
});

// Live run 5: "just need something to share with family" became the activity "something fun to do together as a family".
describe("vague words are never a thing to do", () => {
  it("a vague must-do is not saved as an activity; a real one is", async () => {
    const t = await boot();
    await t.ops.set_brief({ must_dos: ["something fun to do together as a family", "Charminar"] }, t.ctx);
    const names = (t.kit.sqlite.query("SELECT name FROM activities WHERE source = 'family'").all() as { name: string }[]).map((r) => r.name);
    expect(names).toEqual(["Charminar"]);
  });
  for (const vague of ["something fun", "anything nice to do", "things to do with the kids", "fun stuff", "something to share with family"]) {
    it(`"${vague}" is vague`, async () => {
      const t = await boot();
      await t.ops.set_brief({ must_dos: [vague] }, t.ctx);
      expect((t.kit.sqlite.query("SELECT COUNT(*) AS n FROM activities WHERE source = 'family'").get() as any).n).toBe(0);
    });
  }
});

// Live run 6: when was asked back as "4 Dec–6 Dec, 2 nights" while the stop holds 1 night (a night on the train home).
describe("when says the stays' nights beside the trip's", () => {
  it("Hyderabad: 4 Dec–6 Dec, 2 nights (1 in Hyderabad)", async () => {
    const t = await boot();
    await t.ops.add_booking(flight, t.ctx);
    await t.ops.add_booking({ kind: "train", provider: "IRCTC", ref: "7003100014", source: "email", travellers: ["Shiva"], legs: [{ from: "Hyderabad", to: "Bengaluru", depart_at: "2026-12-05T21:05", arrive_on: "2026-12-06" }] }, t.ctx);
    const s = await t.ops.status({}, t.ctx) as any;
    expect(s.focus).toContain("when: 4 Dec–6 Dec, 2 nights (1 in Hyderabad)");
  });
});
