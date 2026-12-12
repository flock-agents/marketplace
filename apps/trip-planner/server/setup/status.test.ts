// The trip's own setup (spec 2026-11-29 §3): per item needed / known / confirmed, and a status that is done only when every
// needed item is confirmed or skipped. Known items (from the calendar offer or Butler's memory) are asked back, never closed
// by the app or the agent on their own.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { routeRoutes } from "../route/routes";
import { mountBriefRoutes } from "../search/routes";
import { setupRoutes } from "./routes";
import { QUESTIONS } from "./items";
import { agentOps } from "../agentOps";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-setup-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  routeRoutes(hono, kit);
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit);
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const status = async () => (await ops.status({ person: "Shiva" }, ctx)) as { done: boolean; focus: string; act_now?: boolean };
  /** Marks a route row booked, as add_booking's link does. */
  const book = (type: "leg" | "stop", nth: number, mode?: string) => {
    const rows = kit.sqlite.query("SELECT id FROM route_rows WHERE type = ? ORDER BY seq").all(type) as { id: string }[];
    kit.sqlite.prepare("UPDATE route_rows SET booking_id = ?, status = 'done', mode = ? WHERE id = ?").run(`b-${type}-${nth}`, mode ?? null, rows[nth].id);
  };
  return { kit, ops, ctx, status, book };
};

const askBacks = (focus: string) => focus.split("\n").filter((l) => l.startsWith("Ask back (known):"));
const asks = (focus: string) => focus.split("\n").filter((l) => l.startsWith("Still to ask:"));
const Q = Object.fromEntries(QUESTIONS.map((q) => [q.key, q.question])) as Record<string, string>;

/** Christmas in Varkala: everything booked (train out, PADDLE CULT, train back); where, when and who from the offer and memory. */
const varkala = async () => {
  const b = await boot();
  const r = await b.ops.set_route({
    start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 3 }], end: { place: "Bengaluru", date: "2026-12-30" },
    travellers: { adults: 2, children_ages: [6] }, known: ["stops", "start", "end", "travellers"],
  }, b.ctx) as any;
  expect(r.ok).toBe(true);
  const s = await b.ops.set_brief({ place: "Varkala", start_date: "2026-12-25", end_date: "2026-12-30", known: ["place", "start_date", "end_date"] }, b.ctx) as any;
  expect(s.ok).toBe(true);
  b.book("leg", 0, "train"); b.book("stop", 0); b.book("leg", 1, "train");
  return b;
};

describe("the trip's setup status", () => {
  it("the questions are the spec's, word for word", () => {
    expect(Q).toEqual({
      where: "Where would you like to go?",
      when: "When would you like to go, and for how many nights?",
      who: "Who's going? If children are coming, how old are they?",
      from: "Where will you leave from, and do you prefer flights or trains?",
      stay: "What kind of place do you like (hotel, homestay, Airbnb, resort), and about how much a night?",
      fare: "About how much per person for the flights?",
      musts: "Anything you must have, like kid-friendly, a pool, breakfast or free cancellation? Anything you want to do there?",
      sites: "Which sites do you usually book on? I'll look there first.",
    });
  });

  it("(a, Review Focus 5) a booked trip asks back where, when and who, asks only musts, and nothing of from, stay, fare or sites", async () => {
    const { status } = await varkala();
    const s = await status();
    expect(s.done).toBe(false);
    const back = askBacks(s.focus);
    expect(back.length).toBe(3);
    expect(back.map((l) => l.split(":")[1].trim())).toEqual(["where", "when", "who"]);
    expect(back[0]).toContain("Varkala");
    expect(back[1]).toContain("25");
    expect(back[1]).toContain("30 Dec");
    expect(back[2]).toContain("2 adults");
    expect(back[2]).toContain("6");
    expect(asks(s.focus)).toEqual([`Still to ask: ${Q.musts}`]);
    for (const k of ["from", "stay", "fare", "sites"]) expect(s.focus).not.toContain(Q[k]);
    expect(s.focus).toContain("Ask all of these in one short message");
    expect(s.act_now).toBeUndefined();
  });

  it("(Task 6 sim) when is asked back as the travel runs, 25–30 Dec, even when the brief was given the stay's 29 Dec", async () => {
    // Live: Butler sent end_date 29 Dec (the train back's departure) to set_brief, and the route's end 30 Dec (its
    // arrival). The trip's dates follow the travel (0.5.0), so the ask-back must too.
    const b = await boot();
    await b.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-30" },
      travellers: { adults: 2, children_ages: [6] }, known: ["stops", "start", "end", "travellers"] }, b.ctx);
    await b.ops.set_brief({ place: "Varkala", start_date: "2026-12-25", end_date: "2026-12-29", known: ["place", "start_date", "end_date"] }, b.ctx);
    const when = askBacks((await b.status()).focus).find((l) => l.includes("when"))!;
    expect(when).toContain("25 Dec–30 Dec, 5 nights");
  });

  it("(Task 6 sim) a trip they drive: \"drive\" is a way to travel, its legs need nothing booked, and only the stay is filled", async () => {
    // Live, Coorg: "We'll drive from Bengaluru" could not be saved (travel_modes was flight or train only), so from was
    // skipped and the drive legs stayed open rows with no options.
    const b = await boot();
    await b.ops.set_route({ start: { place: "Bengaluru", date: "2027-01-15" }, stops: [{ place: "Coorg", nights: 3 }], end: { place: "Bengaluru", date: "2027-01-18" },
      travellers: { adults: 2, children_ages: [6] } }, b.ctx);
    const saved = await b.ops.set_brief({ place: "Coorg", from_place: "Bengaluru", travel_modes: ["drive"] }, b.ctx) as any;
    expect(saved.ok).toBe(true);
    const legs = b.kit.sqlite.query("SELECT mode FROM route_rows WHERE type = 'leg'").all() as { mode: string | null }[];
    expect(legs.map((l) => l.mode)).toEqual(["drive", "drive"]);
    const s = await b.status();
    expect(s.focus).not.toContain(Q.from);
    expect(s.focus).not.toContain(Q.fare);
    const dates = await b.ops.row_dates({}, b.ctx) as any;
    expect((dates.rows ?? dates).map((r: any) => r.kind)).toEqual(["stay"]);
  });

  it("(Task 6 sim) a save while the setup is open answers with the setup as it stands now, so a booked leg asks no from", async () => {
    // Live, Hyderabad: the turn's setup-focus block was read when the copy became ready (empty), Butler saved the route
    // and the bookings, then asked from it: "Where will you leave from…?" on a trip whose legs were booked.
    const b = await boot();
    const r = await b.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-04" }, stops: [{ place: "Hyderabad", nights: 1 }], end: { place: "Bengaluru", date: "2026-12-06" },
      travellers: { adults: 3, children_ages: [6] }, known: ["stops", "start", "end", "travellers"] }, b.ctx) as any;
    expect(r.setup_now).toContain(Q.from);
    b.book("leg", 0, "fly"); b.book("leg", 1, "train");
    const s = await b.ops.set_brief({ place: "Hyderabad", known: ["place"] }, b.ctx) as any;
    expect(s.setup_now).toContain("ask from this");
    // Flock's held line (7a47a6478: you asked and nobody has replied) still wins over this save's setup.
    expect(s.setup_now).toContain("The setup as it stands after this save (ask from this, not from an earlier setup-focus block, unless your setup-focus block says you already asked and nobody has replied):");
    expect(s.setup_now).not.toContain(Q.from);
    expect(s.setup_now).toContain(Q.stay);
  });

  it("(b) the family's yes confirms the ask-backs and a must-do closes musts: done", async () => {
    const { ops, ctx, status } = await varkala();
    const c = await ops.setup_confirm({ keys: ["where", "when", "who"] }, ctx) as any;
    expect(c.ok).toBe(true);
    expect((await status()).done).toBe(false);
    expect((await ops.set_brief({ must_dos: ["backwaters"] }, ctx) as any).ok).toBe(true);
    const s = await status();
    expect(s.done).toBe(true);
    expect(s.act_now).toBeUndefined();
  });

  it("(c) a fresh trip in their own words: asks when, from (its mode), stay, musts and sites; nothing asked back; not done", async () => {
    const { ops, ctx, status } = await boot();
    expect((await ops.set_brief({ place: "Coorg", adults: 2, children_ages: [6], from_place: "Bengaluru" }, ctx) as any).ok).toBe(true);
    const s = await status();
    expect(s.done).toBe(false);
    expect(askBacks(s.focus)).toEqual([]);
    const open = asks(s.focus).join("\n");
    for (const k of ["when", "from", "stay", "musts", "sites"]) expect(open).toContain(Q[k]);
    for (const k of ["where", "who", "fare"]) expect(open).not.toContain(Q[k]);
    // What is already saved for a half-answered item is named, so it is not asked again.
    expect(asks(s.focus).find((l) => l.includes(Q.from))).toContain("Bengaluru");
    // Task 6 sim: Butler asked the whole "Where will you leave from…?" after they had said Bengaluru.
    expect(asks(s.focus).find((l) => l.includes(Q.from))).toContain("ask only the part not saved");
  });

  it("(d, Review Focus 4) a known item the family never answers keeps the setup open, however often status is read", async () => {
    const { ops, ctx, status } = await varkala();
    await ops.setup_confirm({ keys: ["where", "when"] }, ctx);
    await ops.set_brief({ must_dos: ["backwaters"] }, ctx);
    for (let i = 0; i < 6; i++) {
      const s = await status();
      expect(s.done).toBe(false);
      expect(askBacks(s.focus).map((l) => l.split(":")[1].trim())).toEqual(["who"]);
    }
  });

  it("a correction (saved again without known) confirms the item; a skip closes it", async () => {
    const { ops, ctx, status } = await varkala();
    await ops.setup_confirm({ keys: ["where", "when"] }, ctx);
    expect((await ops.set_brief({ adults: 1, children_ages: [6] }, ctx) as any).ok).toBe(true);
    expect((await ops.setup_skip({ key: "musts" }, ctx) as any).ok).toBe(true);
    expect((await status()).done).toBe(true);
  });

  it("a known save of the same value never takes back a confirmed item", async () => {
    const { ops, ctx, status } = await varkala();
    await ops.setup_confirm({ keys: ["where", "when", "who"] }, ctx);
    await ops.set_brief({ place: "Varkala", known: ["place"] }, ctx);
    expect(askBacks((await status()).focus)).toEqual([]);
    await ops.set_brief({ place: "Varkala Beach", known: ["place"] }, ctx);
    expect(askBacks((await status()).focus).map((l) => l.split(":")[1].trim())).toEqual(["where"]);
  });

  it("fare is asked when they fly and a leg is still to book", async () => {
    const { ops, ctx, status } = await boot();
    await ops.set_brief({ place: "Goa", travel_modes: ["flight"], from_place: "Bengaluru" }, ctx);
    expect(asks((await status()).focus).join("\n")).toContain(Q.fare);
  });

  it("rev 3: everything confirmed and still to book: done, with no turn to fill the route (the app finds itself)", async () => {
    const { ops, ctx, status } = await boot();
    await ops.set_route({ start: { place: "Bengaluru", date: "2027-01-15" }, stops: [{ place: "Coorg", nights: 3 }], end: { place: "Bengaluru", date: "2027-01-18" } }, ctx);
    await ops.set_brief({ place: "Coorg", start_date: "2027-01-15", end_date: "2027-01-18", adults: 2, children_ages: [6], from_place: "Bengaluru", travel_modes: ["train"],
      stay_kinds: ["homestay"], stay_budget_per_night: 6000, must_haves: ["kid_friendly"], stay_sites: ["Airbnb"], travel_sites: ["IRCTC"] }, ctx);
    const s = await status();
    expect(s.done).toBe(true);
    expect((s as any).act_now).toBeUndefined();
    expect(s.focus).not.toContain("Fill the route");
  });

  it("refuses an unknown key or known name, saying which ones there are", async () => {
    const { ops, ctx } = await boot();
    const c = await ops.setup_confirm({ keys: ["budget"] }, ctx) as any;
    expect(c.code).toBe("APP_REFUSED");
    expect(c.error).toContain("where, when, who, from, stay, fare, musts, sites");
    const k = await ops.set_brief({ place: "Goa", known: ["planet"] }, ctx) as any;
    expect(k.code).toBe("APP_REFUSED");
    expect(k.error).toContain("planet");
  });
});

describe("usable and share_with in the status", () => {
  const stop = (kit: any, id: string, day: string, status = "planned") => kit.sqlite.prepare(
    "INSERT INTO stops (id, day, kind, title, status, created_at, updated_at, updated_by) VALUES (?, ?, 'activity', 'Beach', ?, 'x', 'x', 'app')").run(id, day, status);
  const book = (kit: any, names: string[]) => kit.sqlite.prepare(
    "INSERT INTO bookings (id, kind, provider, ref, key, status, travellers, source, created_at, updated_at, updated_by) VALUES ('b1', 'flight', 'IndiGo', 'R1', 'indigo:R1', 'booked', ?, 'chat', 'x', 'x', 'app')").run(JSON.stringify(names));

  it("not usable with no day saved, no share list", async () => {
    const b = await boot();
    const s = await b.ops.status({ person: "Shiva" }, b.ctx) as any;
    expect(s.usable).toBe(false);
    expect(s.share_with).toBeUndefined();
  });

  it("usable once a day is saved; the other travellers are listed, never the person talking", async () => {
    const b = await boot();
    stop(b.kit, "s1", "2026-12-10");
    book(b.kit, ["Shiva", "Ankita", "Tara"]);
    const s = await b.ops.status({ person: "Shiva" }, b.ctx) as any;
    expect(s.usable).toBe(true);
    expect(s.share_with).toEqual([{ name: "Ankita", relation: "traveller" }, { name: "Tara", relation: "traveller" }]);
  });

  it("a cancelled day alone is not a plan", async () => {
    const b = await boot();
    stop(b.kit, "s1", "2026-12-10", "cancelled");
    expect(((await b.ops.status({}, b.ctx)) as any).usable).toBe(false);
  });

  it("declares why to share it", () => {
    expect(JSON.parse(require("fs").readFileSync(join(import.meta.dir, "../../flock.app.json"), "utf8")).family).toEqual({ shareReason: "so they can look at the plan too", joinLine: "Ask me \"what's the plan\" or to change a day." });
  });
});
