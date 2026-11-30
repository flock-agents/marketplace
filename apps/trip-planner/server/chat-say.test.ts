// The app's group lines go into its own chat with platform.chat.say (Task 13; Flock's chat say contract): the exact line, no
// model call, plain on WhatsApp. When chat.say is missing (an older SDK) or answers not ok, the line falls back to the
// tell-person intent, logged.
import { describe, it, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "fs";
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
import { receiveRoutes } from "./receive";
import { agentOps } from "./agentOps";
import { finderOf } from "./route/find";
import { sayLine } from "./chat-say";

type Say = ((text: string) => Promise<unknown>) | undefined;

const boot = async (say: Say) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-say-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const sent: { name: string; payload: Record<string, any> }[] = [];
  const intent = async (name: string, payload: Record<string, unknown>) => { sent.push({ name, payload: payload as any }); return { ok: true }; };
  mountRoutes(hono, kit);
  routeRoutes(hono, kit, { intent, say, search: async (kind, body: any) => ({ ok: true, data: kind === "hotels"
    ? { options: [{ name: `Sea View ${body.location}`, rating_tier: "great", offers: [{ seller: "Booking.com", total_price: 9000, url: "https://booking.example/sea" }] }] }
    : { options: [{ price: 7000, url: "https://air.example/b", outbound: { from: body.origins[0], to: body.destinations[0], depart_at: `${body.departure_date}T06:00`, arrive_at: `${body.departure_date}T07:15`, duration_min: 75, stops: 0, segments: [{ flight_number: "6E 101", airline: "IndiGo" }] } }] } }) });
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit);
  receiveRoutes(hono, kit, { intent, say });
  const ops = agentOps(() => hono);
  const butler = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  return { kit, ops, butler, sent, settled: () => finderOf(kit)!.settled(), told: () => sent.filter((s) => s.name === "tell-person").map((s) => s.payload.text) };
};

describe("sayLine", () => {
  it("says the exact line with chat.say, and wakes no agent", async () => {
    const said: string[] = [], intents: string[] = [];
    await sayLine({ say: async (t) => { said.push(t); return { ok: true, delivered: "now" }; }, intent: async (n) => { intents.push(n); return { ok: true }; } }, "Options for 1 stay are on the trip now.");
    expect(said).toEqual(["Options for 1 stay are on the trip now."]);
    expect(intents).toEqual([]);
  });
  it("after_turn is success too: no retry, no fallback", async () => {
    const said: string[] = [], intents: string[] = [];
    await sayLine({ say: async (t) => { said.push(t); return { ok: true, delivered: "after_turn" }; }, intent: async (n) => { intents.push(n); return { ok: true }; } }, "x");
    expect([said.length, intents.length]).toEqual([1, 0]);
  });
  it("chat.say missing (an older SDK) or not ok: the tell-person intent, with the same line", async () => {
    const intents: unknown[] = [];
    const intent = async (n: string, p: Record<string, unknown>) => { intents.push([n, p]); return { ok: true }; };
    await sayLine({ say: undefined, intent }, "a");
    await sayLine({ say: async () => ({ ok: false, code: "not_declared", message: "no" }), intent }, "b");
    await sayLine({ say: async () => { throw new Error("down"); }, intent }, "c");
    expect(intents).toEqual([["tell-person", { text: "a" }], ["tell-person", { text: "b" }], ["tell-person", { text: "c" }]]);
  });
});

describe("the app's group lines go through chat.say", () => {
  it("the setup's end line: once, the exact line, by chat.say", async () => {
    const said: string[] = [];
    const t = await boot(async (text) => { said.push(text); return { ok: true, delivered: "now" }; });
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-10-28" }, stops: [{ place: "Goa", nights: 3 }], end: { place: "Bengaluru", date: "2026-10-31" }, travellers: { adults: 2 } } as any, t.butler);
    await t.ops.set_brief({ place: "Goa", from_place: "Bengaluru", travel_modes: ["flight"], stay_kinds: ["hotel"], stay_budget_per_night: 12000, flight_budget_per_person: 9000,
      must_haves: ["pool"], stay_sites: ["Booking.com"], travel_sites: ["MakeMyTrip"], known: ["stay_sites", "travel_sites"] }, t.butler);
    await t.ops.setup_confirm({ keys: ["sites"] }, t.butler);
    await t.settled();
    await t.ops.setup_skip({ key: "musts" }, t.butler);
    await t.settled();
    expect(said).toEqual(["Options are on the trip now. Bengaluru → Goa, 28 Oct: IndiGo 6E 101 at 06:00, ₹3,500 per person. Stay in Goa, 28–31 Oct: Sea View Goa, ₹3,000 a night. Goa → Bengaluru, 31 Oct: IndiGo 6E 101 at 06:00, ₹3,500 per person."]);
    expect(t.told()).toEqual([]);
  });
  it("a booking push's one line: by chat.say; with no chat.say, the tell-person intent", async () => {
    for (const viaSay of [true, false]) {
      const said: string[] = [];
      const t = await boot(viaSay ? async (text) => { said.push(text); return { ok: true, delivered: "now" }; } : undefined);
      await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-30" }, travellers: { adults: 2 } } as any, t.butler);
      await t.ops.add_booking({ kind: "train", provider: "IRCTC", ref: "4523011111", travellers: ["Shiva"], source: "email",
        legs: [{ number: "16526", from: "Bengaluru", to: "Varkala", depart_at: "2026-12-25T22:00", arrive_at: "2026-12-26T06:00" }] }, t.butler);
      await t.settled();
      await t.ops.booking_changed({ source: "email:d", label: "mail", person: "u", items: [{ ref: "<m@x>#2026-12-25", match: ["4523011111"], kind: "event", title: "Train", date: "2026-12-25", cancelled: true }] }, { ...t.butler, agentId: null });
      await t.settled();
      const line = "The train on 25 Dec (16526 Bengaluru → Varkala) is cancelled. Other ways to get to Varkala are being found and will be on the trip.";
      expect(viaSay ? said : t.told()).toEqual([line]);
      expect(viaSay ? t.told() : said).toEqual([]);
    }
  });
  it("the package manifest declares chat.say, keeping its chat placement", () => {
    const app = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
    expect(app.chat).toEqual({ say: true, placement: "side" });
  });
});
