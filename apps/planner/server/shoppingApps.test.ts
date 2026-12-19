// set_shopping_apps adds connections and never drops one (live run 9 Dec: a later call naming only the app just signed in to
// dropped Zepto and made Instamart the main app). An app leaves only through `disconnected`; once a main app is saved, a call
// recording a sign-in, or one without main, keeps main and fallback.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { appName } from "./db/constants";
import { Database } from "bun:sqlite";
import { join } from "path";
import { tempDir } from "./testkit";

const apps = async (k: Awaited<ReturnType<typeof boot>>) => {
  const s = (await k.owner("GET", "/api/family")).body.shopping;
  return { main: s.main, fallback: s.fallback, connected: s.connected };
};

describe("set_shopping_apps keeps what was saved", () => {
  it("keeps an app the planner does not know, under one id and the name the family wrote", async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { main: "Example Greens", fallback: "Zepto", connected: [] });
    const first = (await k.owner("GET", "/api/family")).body;
    expect(first.shopping.main).toBe("examplegreens");
    expect(first.house.app_names).toEqual({ examplegreens: "Example Greens" });
    await k.op("set_shopping_apps", { main: "example greens", fallback: "Zepto", connected: ["example greens"] });
    const s = (await k.owner("GET", "/api/family")).body;
    expect(s.shopping.main).toBe("examplegreens");
    expect(s.shopping.connected).toEqual(["examplegreens"]);
    expect(s.house.app_names).toEqual({ examplegreens: "Example Greens" });
    expect(appName("examplegreens", s.house.app_names.examplegreens)).toBe("Example Greens");
  });

  it("a house saved before app names were kept loads with none", async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    const s = (await k.owner("GET", "/api/family")).body;
    expect(s.house.app_names).toEqual({});
    expect(s.shopping.connected).toEqual(["zepto"]);
  });

  it("the live run: both apps signed in, then a later call naming only Instamart as main with its sign-in", async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { main: "zepto", fallback: "swiggy-instamart", connected: [] });
    await k.op("set_shopping_apps", { main: "zepto", fallback: "swiggy-instamart", connected: ["zepto", "swiggy-instamart"],
      signed_in: { app: "zepto", person: "Manish" } });
    await k.op("set_shopping_apps", { main: "swiggy-instamart", fallback: null, connected: ["swiggy-instamart"],
      signed_in: { app: "swiggy-instamart", person: "Manish" } });
    expect(await apps(k)).toEqual({ main: "zepto", fallback: "swiggy-instamart", connected: ["zepto", "swiggy-instamart"] });
  });

  it("connected adds: one sign-in at a time keeps the earlier ones", async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    await k.op("set_shopping_apps", { connected: ["zomato-blinkit"] });
    expect(await apps(k)).toEqual({ main: "zepto", fallback: null, connected: ["zepto", "zomato-blinkit"] });
  });

  it("an app leaves only when named in disconnected", async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto", "bigbasket"] });
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: [] });
    expect((await apps(k)).connected).toEqual(["zepto", "bigbasket"]);
    await k.op("set_shopping_apps", { disconnected: ["BigBasket"] });
    expect((await apps(k)).connected).toEqual(["zepto"]);
  });

  it("the main app changes on a call that names it without a sign-in", async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { main: "zepto", fallback: "swiggy-instamart", connected: [] });
    await k.op("set_shopping_apps", { main: "swiggy-instamart", fallback: "zepto" });
    expect(await apps(k)).toEqual({ main: "swiggy-instamart", fallback: "zepto", connected: [] });
  });

  // The main app is never asked (owner, 17 Dec): it is the first app they named, and the one ordered from most once their
  // orders are read (refill.ts afterRead).
  it("the first call without main: the first app named is the main one; a call naming no app at all is refused", async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { connected: ["zepto", "zomato-blinkit"] });
    expect(await apps(k)).toEqual({ main: "zepto", fallback: null, connected: ["zepto", "zomato-blinkit"] });
    const k2 = await boot();
    await k2.op("set_shopping_apps", { fallback: "zomato-blinkit", connected: [] });
    expect(await apps(k2)).toEqual({ main: "zomato-blinkit", fallback: null, connected: [] });
    const k3 = await boot();
    const r = await k3.op("set_shopping_apps", { connected: [] }).catch((e: unknown) => e);
    expect(JSON.stringify(r)).toContain("main is required");
  });
});

describe("messages name an unknown app as the family wrote it", () => {
  it("the ordering line says Example Greens, not examplegreens", async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { main: "Example Greens", fallback: null, connected: ["Example Greens"] });
    await k.op("set_cart_line", { item: "curd", qty: 2 });
    const r = await k.op("order_cart", { app: "Example Greens" });
    const text = JSON.stringify(r);
    expect(text).toContain("Example Greens");
    expect(text).not.toContain("on examplegreens");
  });
});

describe("fallback none, and a database from before app names", () => {
  it('fallback "none" means no fallback, not an app called none', async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { main: "zepto", fallback: "none", connected: [] });
    expect((await k.owner("GET", "/api/family")).body.shopping.fallback).toBeNull();
    expect((await k.owner("GET", "/api/family")).body.house.app_names).toEqual({});
  });

  it("a database made before house.app_names existed boots, loads, and saves an app name", async () => {
    const dir = tempDir(), file = join(dir, "old.db");
    const first = await boot({ dataDir: dir, dbFile: file });
    await first.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    const raw = new Database(file);
    raw.run("ALTER TABLE house DROP COLUMN app_names");
    expect(raw.query(`PRAGMA table_info("house")`).all().some((c: any) => c.name === "app_names")).toBe(false);
    raw.close();
    const k = await boot({ dataDir: dir, dbFile: file });
    const loaded = (await k.owner("GET", "/api/family")).body;
    expect(loaded.shopping.connected).toEqual(["zepto"]);
    expect(loaded.house.app_names).toEqual({});
    await k.op("set_shopping_apps", { main: "Example Greens", fallback: null, connected: [] });
    expect((await k.owner("GET", "/api/family")).body.house.app_names).toEqual({ examplegreens: "Example Greens" });
  });
});
