// Live run 4 on 35871 (TP 0.8.8): in a turn Flock's "the app is ready" wake started, Butler saved the offer's where and when
// as known and travellers with no `known` (so who read as the person's words), skipped from, stay, fare, musts and sites itself,
// then setup_confirm ["where","when"]: both setups closed with nothing ever asked back. The guards:
// - where, when and who are never skipped;
// - each key's ask-back time is kept (when a status or setup_now listing it was returned);
// - a confirm, or a save that would confirm, counts only in a turn the person's own message started (ctx.askerMessageAt,
//   Flock's x-flock-asker-message-at) after that ask-back; else the item stays known (a confirm is refused);
// - a skip of the other keys follows the same rule.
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
import { agentOps } from "../agentOps";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "hyderabad-weekend-trip", dataDir: mkdtempSync(join(tmpdir(), "trip-guard-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  routeRoutes(hono, kit, { intent: async () => ({ ok: true }) });
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit, { basePath: "/a/hyderabad-weekend-trip" });
  const ops = agentOps(() => hono);
  // A turn Flock's wake started: no askerMessageAt.
  const wake = { platform: {} as any, agentId: "family-butler", pressToken: null } as any;
  // A turn the person's own message started, at `at` (ms).
  const person = (at: number) => ({ ...wake, askerMessageAt: new Date(at).toISOString() });
  const items = () => Object.fromEntries((kit.sqlite.query("SELECT key, state FROM setup_items").all() as { key: string; state: string }[]).map((r) => [r.key, r.state]));
  const status = async () => await ops.status({}, wake) as any;
  return { hono, kit, ops, wake, person, items, status };
};

/** Run 4's offer fill, in a wake turn: route and brief with where and when known, travellers with no known. */
const fillFromOffer = async (t: Awaited<ReturnType<typeof boot>>) => {
  await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-04" }, stops: [{ place: "Hyderabad", nights: 1 }], end: { place: "Bengaluru", date: "2026-12-06" },
    travellers: { adults: 3, children_ages: [6] }, known: ["where", "when"] } as any, t.wake);
  await t.ops.set_brief({ place: "Hyderabad", start_date: "2026-12-04", end_date: "2026-12-06", adults: 3, children_ages: [6], known: ["where", "when"] }, t.wake);
};

describe("run 4: a setup never closes on the agent's own word", () => {
  it("a save with no known in a wake turn leaves who known, never confirmed", async () => {
    const t = await boot();
    await fillFromOffer(t);
    expect(t.items()).toMatchObject({ where: "known", when: "known", who: "known" });
  });

  it("where, when and who are never skipped, in any turn", async () => {
    const t = await boot();
    await fillFromOffer(t);
    await t.status();
    for (const key of ["where", "when", "who"]) {
      const r = await t.ops.setup_skip({ key }, t.person(Date.now() + 60_000)) as any;
      expect(r.code).toBe("APP_REFUSED");
      expect(JSON.stringify(r)).toContain("can't be skipped");
    }
  });

  it("the run-4 sequence: skips and confirms in the wake turn are refused; the setup stays open", async () => {
    const t = await boot();
    await fillFromOffer(t);
    for (const key of ["from", "stay", "fare", "musts", "sites"]) expect((await t.ops.setup_skip({ key }, t.wake) as any).code).toBe("APP_REFUSED");
    const r = await t.ops.setup_confirm({ keys: ["where", "when"] }, t.wake) as any;
    expect(r.code).toBe("APP_REFUSED");
    expect(JSON.stringify(r)).toContain("the person's own reply");
    expect(r.say ?? null).toBeNull();
    expect(t.items()).toMatchObject({ where: "known", when: "known" });
    expect((await t.status()).done).toBe(false);
  });

  it("a person turn whose message came before the ask-back can't confirm it", async () => {
    const t = await boot();
    const before = Date.now() - 60_000;
    await fillFromOffer(t);
    await t.status();
    expect((await t.ops.setup_confirm({ keys: ["where", "when"] }, t.person(before)) as any).code).toBe("APP_REFUSED");
    expect(t.items()).toMatchObject({ where: "known", when: "known" });
  });

  it("their reply after the ask-back confirms, skips the rest, and closes the setup", async () => {
    const t = await boot();
    await fillFromOffer(t);
    const s = await t.status();
    expect(s.focus).toContain("Ask back (known): where");
    const reply = t.person(Date.now() + 1_000);
    expect(await t.ops.setup_confirm({ keys: ["where", "when", "who"] }, reply)).toMatchObject({ ok: true, confirmed: ["where", "when", "who"] });
    // The questions this trip asks (fare is not one: no flight to book is asked about).
    for (const key of ["from", "stay", "musts", "sites"]) expect(await t.ops.setup_skip({ key }, reply)).toMatchObject({ ok: true });
    expect((await t.status()).done).toBe(true);
  });

  it("a key never asked can't be skipped, even in a person turn", async () => {
    const t = await boot();
    await fillFromOffer(t);
    // No status or setup_now has listed "fare" yet in this copy? setup_now did (after set_brief): use a key it never listed instead.
    t.kit.sqlite.run("DELETE FROM setup_asks");
    expect((await t.ops.setup_skip({ key: "fare" }, t.person(Date.now() + 1_000)) as any).code).toBe("APP_REFUSED");
  });

  it("what the person typed in their own turn, answering an open question, is confirmed by the save", async () => {
    const t = await boot();
    await t.status(); // asks where, when, who …
    await t.ops.set_brief({ place: "Goa", start_date: "2027-03-10", end_date: "2027-03-14" }, t.person(Date.now() + 1_000));
    expect(t.items()).toMatchObject({ where: "confirmed", when: "confirmed" });
  });

  it("a trip asked for in the person's own first message (nothing asked yet) is theirs: confirmed", async () => {
    const t = await boot();
    await t.ops.set_brief({ place: "Goa", start_date: "2027-03-10", end_date: "2027-03-14" }, t.person(Date.now()));
    expect(t.items()).toMatchObject({ where: "confirmed", when: "confirmed" });
  });

  it("the person's own page (no agent) confirms and skips as before", async () => {
    const t = await boot();
    await fillFromOffer(t);
    const page = (path: string, body: unknown) => t.hono.request(path, { method: "POST", headers: { "Content-Type": "application/json", "x-flock-user": "u-shiva" }, body: JSON.stringify(body) });
    expect((await page("/api/setup/confirm", { keys: ["where"] })).status).toBe(200);
    expect((await page("/api/setup/skip", { key: "fare" })).status).toBe(200);
    expect(t.items()).toMatchObject({ where: "confirmed", fare: "skipped" });
  });
});

// Final review F2: x-trip-person-words passed Flock's proxy, so an agent could mark its own confirm or save as the person's.
// Only apply_setup's own in-process call carries the person's words; no request header does.
describe("F2: no request header makes an agent's call the person's", () => {
  const asAgent = (t: Awaited<ReturnType<typeof boot>>, path: string, body: unknown) => t.hono.request(path, { method: "POST",
    headers: { "Content-Type": "application/json", "x-flock-agent": "family-butler", "x-trip-person-words": "1" }, body: JSON.stringify(body) });
  it("setup_confirm with the header, in a wake turn: refused, the items stay known", async () => {
    const t = await boot();
    await fillFromOffer(t);
    await t.status();
    expect((await asAgent(t, "/api/setup/confirm", { keys: ["where", "when"] })).status).toBe(400);
    expect(t.items()).toMatchObject({ where: "known", when: "known" });
  });
  it("a brief save with the header and no known, in a wake turn: known, never confirmed", async () => {
    const t = await boot();
    await t.status();
    expect((await asAgent(t, "/api/brief", { place: "Goa", start_date: "2027-03-10", end_date: "2027-03-14" })).status).toBe(200);
    expect(t.items()).toMatchObject({ where: "known", when: "known" });
  });
});
