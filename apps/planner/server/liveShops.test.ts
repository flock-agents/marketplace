// Which grocery apps are connected is Flock's answer, read live (liveShops.ts; owner 22 Dec): never the planner's own list.
import { describe, it, expect, afterEach } from "bun:test";
import { boot } from "./testkit";
import { shop_reads } from "./db/schema";
import { liveShops, readConnectedShops, _liveShopsFromForTesting } from "./liveShops";
import { shoppingApps } from "./family";

afterEach(() => _liveShopsFromForTesting(null));

describe("connected grocery apps, as Flock says now", () => {
  it("only ready connectors count: a shop by the app Flock named with it, a known app by its id, any other is no shop", async () => {
    const k = await boot();
    k.kit.db.insert(shop_reads).values({ app: "handpickd", account: "", state: "done", skill: "site-handpickd", updated_by: "test" }).run();
    _liveShopsFromForTesting(null);
    const { apps } = await readConnectedShops(k.kit.db, async () => [
      { skillId: "site-handpickd", ready: true }, { skillId: "zepto", ready: true },
      { skillId: "bigbasket", ready: false }, { skillId: "gmail", ready: true },
    ]);
    expect(apps).toEqual(["handpickd", "zepto"]);
    expect(liveShops().apps).toEqual(["handpickd", "zepto"]);
    // No person given (an older Flock): the owner's, as for a home from before connections were kept per person.
    expect(liveShops().connections).toEqual([{ app: "handpickd", person: "self" }, { app: "zepto", person: "self" }]);
  });

  it("an app the agent reported connected, but signed out on Flock, is not connected", async () => {
    const k = await boot();
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    _liveShopsFromForTesting(null);
    await readConnectedShops(k.kit.db, async () => [{ skillId: "zepto", ready: false }]);
    expect(shoppingApps(k.kit.db).connected).toEqual([]);
    await readConnectedShops(k.kit.db, async () => [{ skillId: "zepto", ready: true }]);
    expect(shoppingApps(k.kit.db)).toMatchObject({ connected: ["zepto"], connections: [{ app: "zepto", person: "self" }] });
  });

  it("a list that could not be read keeps the last answer: nothing reads signed out on a guess", async () => {
    const k = await boot();
    _liveShopsFromForTesting(null);
    await readConnectedShops(k.kit.db, async () => [{ skillId: "zepto", ready: true }]);
    expect((await readConnectedShops(k.kit.db, async () => { throw new Error("Flock is restarting"); })).apps).toEqual(["zepto"]);
    // The SDK's answer to a list it could not get: empty, though Flock lists every shop granted, ready or not.
    expect((await readConnectedShops(k.kit.db, async () => [])).apps).toEqual(["zepto"]);
  });
});
