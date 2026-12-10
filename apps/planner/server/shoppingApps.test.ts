// set_shopping_apps adds connections and never drops one (live run 9 Dec: a later call naming only the app just signed in to
// dropped Zepto and made Instamart the main app). An app leaves only through `disconnected`; once a main app is saved, a call
// recording a sign-in, or one without main, keeps main and fallback.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { appName } from "./db/constants";

const apps = async (k: Awaited<ReturnType<typeof boot>>) => {
  const s = (await k.owner("GET", "/api/family")).body.shopping;
  return { main: s.main, fallback: s.fallback, connected: s.connected };
};

describe("set_shopping_apps keeps what was saved", () => {
  it("keeps an app the planner does not know, under one id and the name the family wrote", async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { main: "FirstClub", fallback: "Zepto", connected: [] });
    const first = (await k.owner("GET", "/api/family")).body;
    expect(first.shopping.main).toBe("firstclub");
    expect(first.house.app_names).toEqual({ firstclub: "FirstClub" });
    await k.op("set_shopping_apps", { main: "first club", fallback: "Zepto", connected: ["first club"] });
    const s = (await k.owner("GET", "/api/family")).body;
    expect(s.shopping.main).toBe("firstclub");
    expect(s.shopping.connected).toEqual(["firstclub"]);
    expect(s.house.app_names).toEqual({ firstclub: "FirstClub" });
    expect(appName("firstclub", s.house.app_names.firstclub)).toBe("FirstClub");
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

  it("the first call needs main", async () => {
    const k = await boot();
    const r = await k.op("set_shopping_apps", { connected: ["zepto"] }).catch((e: unknown) => e);
    expect(JSON.stringify(r)).toContain("main is required");
  });
});

describe("messages name an unknown app as the family wrote it", () => {
  it("the ordering line says FirstClub, not firstclub", async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { main: "FirstClub", fallback: null, connected: ["FirstClub"] });
    await k.op("set_cart_line", { item: "curd", qty: 2 });
    const r = await k.op("order_cart", { app: "FirstClub" });
    const text = JSON.stringify(r);
    expect(text).toContain("FirstClub");
    expect(text).not.toContain("on firstclub");
  });
});
