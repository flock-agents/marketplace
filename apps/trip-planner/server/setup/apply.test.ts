// apply_setup { transcript }: the fallback that reads the setup chat for answers Butler did not save. One model call; a value
// is saved (confirmed) only when its quote is in one of the person's lines, never Butler's; each item on its own.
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
import { readItems } from "./items";
import { readBrief } from "../search/brief";
import { agentOps } from "../agentOps";

type Req = { system: string; user: string; schema?: object; tier: string; task?: string; purpose?: string };
const boot = async (answer: (req: Req) => unknown) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-apply-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const asked: Req[] = [];
  const model = { json: async (req: Req) => { asked.push(req); return answer(req); } };
  routeRoutes(hono, kit);
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit, { model, now: () => new Date("2026-11-29T10:00:00Z") });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  return { kit, ops, ctx, asked };
};

const TRANSCRIPT = [
  "Butler: Christmas in Varkala is set up: you, Priya, Mum and Agastya (6), night train 25 Dec, PADDLE CULT 26–29 Dec, train back 29 Dec. Is that all right? And anything you'd like to do there?",
  "Shiva: yes, but Mum isn't coming",
].join("\n");

/** Varkala with who known as 3 adults and a child of 6 (the offer's names plus memory). */
const varkala = async (answer: (req: Req) => unknown) => {
  const b = await boot(answer);
  await b.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 3 }], end: { place: "Bengaluru", date: "2026-12-30" },
    travellers: { adults: 3, children_ages: [6] }, known: ["stops", "start", "end", "travellers"] }, b.ctx);
  await b.ops.set_brief({ place: "Varkala", start_date: "2026-12-25", end_date: "2026-12-30", known: ["place", "start_date", "end_date"] }, b.ctx);
  return b;
};

describe("apply_setup", () => {
  it("(Review Focus 3) 'yes, but Mum isn't coming': who is saved confirmed as 2 adults and the child; where and when are not changed", async () => {
    const { kit, ops, ctx, asked } = await varkala(() => ({ ok: true, model: "fake", json: { items: [
      { key: "who", quote: "yes, but Mum isn't coming", adults: 2, children_ages: [6] },
      // Butler's own line is not the person's word: never saved.
      { key: "where", quote: "Christmas in Varkala is set up", place: "Varkala Beach" },
    ] } }));
    const r = await ops.apply_setup({ transcript: TRANSCRIPT }, ctx) as any;
    expect(r.saved).toEqual(["who"]);
    expect(asked.length).toBe(1);
    expect(asked[0].task).toBe("setup");
    expect(asked[0].schema).toBeObject();
    expect(asked[0].user).toContain("Mum isn't coming");
    const items = readItems(kit);
    expect(items.who?.state).toBe("confirmed");
    expect(items.where?.state).toBe("known");
    expect(items.when?.state).toBe("known");
    const b = readBrief(kit)!;
    expect(b.adults).toBe(2);
    expect(b.children_ages).toEqual([6]);
    expect(b.place).toBe("Varkala");
  });

  it("saves each item on its own: one the brief refuses does not stop the others", async () => {
    const { kit, ops, ctx } = await varkala(() => ({ ok: true, model: "fake", json: { items: [
      { key: "when", quote: "from the 30th to the 25th", start_date: "2026-12-30", end_date: "2026-12-25" },
      { key: "musts", quote: "a backwater trip", must_dos: ["backwater trip"] },
    ] } }));
    const r = await ops.apply_setup({ transcript: "Butler: Anything you'd like to do there?\nShiva: a backwater trip, and from the 30th to the 25th" }, ctx) as any;
    expect(r.saved).toEqual(["musts"]);
    expect(readItems(kit).musts?.state).toBe("confirmed");
    expect(readItems(kit).when?.state).toBe("known");
  });

  it("a model that does not answer saves nothing and says so", async () => {
    const { ops, ctx } = await varkala(() => ({ ok: false, code: "timeout", message: "slow" }));
    const r = await ops.apply_setup({ transcript: TRANSCRIPT }, ctx) as any;
    expect(r.saved).toEqual([]);
    expect(r.say).toBeString();
  });

  it("needs a transcript", async () => {
    const { ops, ctx, asked } = await varkala(() => ({ ok: true, json: { items: [] } }));
    const r = await ops.apply_setup({}, ctx) as any;
    expect(r.code).toBe("APP_REFUSED");
    expect(asked.length).toBe(0);
  });
});
