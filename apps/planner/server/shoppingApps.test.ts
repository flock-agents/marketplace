// set_shopping_apps adds connections and never drops one (live run 9 Dec: a later call naming only the app just signed in to
// dropped Zepto and made Instamart the main app). An app leaves only through `disconnected`; once a main app is saved, a call
// recording a sign-in, or one without main, keeps main and fallback.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";

const apps = async (k: Awaited<ReturnType<typeof boot>>) => {
  const s = (await k.owner("GET", "/api/family")).body.shopping;
  return { main: s.main, fallback: s.fallback, connected: s.connected };
};

describe("set_shopping_apps keeps what was saved", () => {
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
