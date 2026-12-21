// A joiner's own Meal Planner setup (joiner app setup, 10 Dec): Flock's joiner headers reach the app through the SDK ctx; the
// joiner is asked their grocery apps only, kept per person; the household's setup and apps never change.
import { describe, expect, it } from "bun:test";
import { agentOps, flockHeaders } from "../agentOps";
import { shoppingApps } from "../family";
import { boot } from "../testkit";
import { emptyHousehold, emptySetup } from "./householdStore";
import type { TreeNode } from "./types";
import { joinerAppsQuestion, joinerByName, joinerStep, readJoinerApps } from "./joinerSetup";

const NOW = () => new Date("2026-12-10T10:00:00+05:30");
const joinerCtx = (personId: string, extra: Record<string, unknown> = {}) => ({ agentId: "group-agent", personId, setupRole: "joiner", ...extra });

async function kit() {
  const k = await boot({ now: NOW });
  const call = (name: string, payload: object, ctx: object): Promise<any> =>
    Promise.resolve(agentOps(() => k.hono)[name](payload as Record<string, unknown>, ctx as any));
  return { ...k, call };
}

describe("the joiner's steps", () => {
  it("asks the apps until answered; with the connect step off, an answer is done", () => {
    expect(joinerStep(undefined, "off")).toEqual({ step: "apps" });
    expect(joinerStep({}, "off")).toEqual({ step: "apps" });
    expect(joinerStep({ apps: ["zepto"] }, "off")).toEqual({ step: "done" });
    expect(joinerStep({ apps: [] }, "off")).toEqual({ step: "done" });
  });

  it("the connect step is on (owner, 10 Dec): apps named are offered once by default", () => {
    expect(joinerStep({ apps: ["zepto"] })).toEqual({ step: "connect", apps: ["zepto"] });
    expect(joinerStep({ apps: ["zepto"], connectOffered: true })).toEqual({ step: "done" });
    expect(joinerStep({ apps: [] })).toEqual({ step: "done" });
  });

  it("finds a joiner by full or first name, case aside; none for an unknown name", () => {
    const js = { p2: { name: "Vikram Rao", apps: ["zepto"] }, p3: { apps: [] } };
    expect(joinerByName(js, "vikram rao")).toBe("joiner:p2");
    expect(joinerByName(js, "Vikram")).toBe("joiner:p2");
    expect(joinerByName(js, "Meera")).toBeNull();
    expect(joinerByName(js, " ")).toBeNull();
  });

  it("with the connect step on, apps named are offered once; none named or offered is done", () => {
    expect(joinerStep({ apps: ["zepto"] }, "offer")).toEqual({ step: "connect", apps: ["zepto"] });
    expect(joinerStep({ apps: ["zepto"], connectOffered: true }, "offer")).toEqual({ step: "done" });
    expect(joinerStep({ apps: [] }, "offer")).toEqual({ step: "done" });
  });

  it("reads app names as ids, once each, keeps any other grocery app, and keeps a food-delivery name apart", () => {
    expect(readJoinerApps({ apps: ["Blinkit", "zepto", "Swiggy Instamart", "blinkit", "DMart", "Zomato"] })).toEqual({
      apps: ["zomato-blinkit", "zepto", "swiggy-instamart", "dmart"], unknown: ["Zomato"] });
    expect(readJoinerApps({ apps: [] })).toEqual({ apps: [], unknown: [] });
    expect(readJoinerApps({}).error).toBeTruthy();
    expect(readJoinerApps({ apps: "Zepto" }).error).toBeTruthy();
    expect(readJoinerApps({ connect_offered: "yes" }).error).toBeTruthy();
  });
});

describe("the joiner's setup through the ops", () => {
  it("forwards Flock's joiner headers from the ctx, and none it was not given", () => {
    expect(flockHeaders(joinerCtx("p2", { privateSetup: "email" }))).toEqual({ "x-flock-agent": "group-agent", "x-flock-person-id": "p2",
      "x-flock-setup-role": "joiner", "x-flock-private-setup": "email" });
    expect(flockHeaders({ agentId: "a", setupRole: "owner", privateSetup: "slack" })).toEqual({ "x-flock-agent": "a" });
  });

  it("gives the grocery question for the agent's own words, by name, saves the answer per person, offers the connect once, then is done", async () => {
    const k = await kit();
    const first = await k.call("status", { person: "Priya" }, joinerCtx("p2"));
    expect(first.done).toBe(false);
    const q = joinerAppsQuestion("Priya");
    for (const part of [q.find_out, q.why, q.then, "in your own words"]) expect(first.focus).toContain(part);
    expect(first.focus).not.toMatch(/word for word|as worded/);
    expect(first.focus).toContain("Priya");
    expect(first.focus).toContain("planner_joiner_apps");
    expect(first.focus).toContain("never call planner_tell");
    expect(first.focus).toContain("set_shopping_apps only to record a sign-in of theirs");
    const saved = await k.call("joiner_apps", { apps: ["Zepto", "Blinkit"] }, joinerCtx("p2"));
    expect(saved.ok).toBe(true);
    expect(saved.apps).toEqual(["zepto", "zomato-blinkit"]);
    expect(saved.done).toBe(false);
    // The connect offer: once, their own account even of an app the house has, in the group as the owner's are.
    expect(saved.focus).toContain("from Priya, by name: whether to connect their own Zepto and Blinkit");
    expect(saved.focus).toContain("Ask it once, in your own words; never again");
    expect(saved.focus).toContain("own Zepto and Blinkit");
    expect(saved.focus).toContain('"catalogId": "zepto-mcp", "anotherAccount": true');
    expect(saved.focus).toContain("ask Priya, by name, here in this chat (a group too), for the phone number their Zepto account is on");
    expect(saved.focus).not.toContain("connector-handoffs");
    expect(saved.focus).toContain('signed_in { app: "Blinkit", person: "Priya" }');
    expect(saved.focus).toContain("no main, fallback or connected");
    const answered = await k.call("joiner_apps", { connect_offered: true }, joinerCtx("p2"));
    expect(answered.done).toBe(true);
    expect((await k.call("status", { person: "Priya" }, joinerCtx("p2"))).done).toBe(true);
    expect(k.planner.week.households.joiners()).toEqual({ p2: { name: "Priya", apps: ["zepto", "zomato-blinkit"], connectOffered: true } });
  });

  it("a joiner's sign-in is kept as theirs, beside the owner's account of the same app; main and fallback never change", async () => {
    const k = await kit();
    await k.call("set_shopping_apps", { main: "Zepto", fallback: "Blinkit", connected: ["Zepto"] }, { agentId: "meal-agent" });
    const before = shoppingApps(k.kit.db);
    // Flock's name for them comes with status's person, and is kept.
    await k.call("status", { person: "Vikram" }, joinerCtx("p7"));
    await k.call("joiner_apps", { apps: ["Zepto", "Instamart"] }, joinerCtx("p7"));
    await k.call("joiner_apps", { connect_offered: true }, joinerCtx("p7"));
    // The sign-in finishes after their setup ended: no joiner headers, the group Butler records it by name.
    await k.call("set_shopping_apps", { signed_in: { app: "Zepto", person: "Vikram" } }, { agentId: "group-agent" });
    await k.call("set_shopping_apps", { signed_in: { app: "Swiggy Instamart", person: "Vikram" } }, { agentId: "group-agent" });
    const after = shoppingApps(k.kit.db);
    expect(after.main).toBe(before.main);
    expect(after.fallback).toBe(before.fallback);
    expect(after.connections).toContainEqual({ app: "zepto", person: "joiner:p7" });
    expect(after.connections).toContainEqual({ app: "swiggy-instamart", person: "joiner:p7" });
    expect(after.connections.filter((c) => c.app === "zepto").length).toBe(2);
    expect(after.connected).toContain("swiggy-instamart");
  });

  it("none or a skip is [] and done; naming apps never changes the household's apps", async () => {
    const k = await kit();
    const before = shoppingApps(k.kit.db);
    expect((await k.call("joiner_apps", { apps: [] }, joinerCtx("p3"))).done).toBe(true);
    await k.call("joiner_apps", { apps: ["Amazon"] }, joinerCtx("p2"));
    expect(shoppingApps(k.kit.db)).toEqual(before);
  });

  it("two joiners stay separate, and a household save keeps both", async () => {
    const k = await kit();
    await k.call("joiner_apps", { apps: ["Zepto"] }, joinerCtx("p2"));
    expect((await k.call("status", { person: "Ravi" }, joinerCtx("p3"))).done).toBe(false);
    await k.call("joiner_apps", { apps: [] }, joinerCtx("p3"));
    const hs = k.planner.week.households;
    hs.save(hs.load(), "app");
    expect(hs.joiners()).toEqual({ p2: { apps: ["zepto"] }, p3: { name: "Ravi", apps: [] } });
  });

  it("a spouse who joins: their answer is the own-account ask's too, and their sign-in is theirs as a person of the house", async () => {
    const k = await kit();
    const person = (id: string, name: string): TreeNode =>
      ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] });
    const h = emptyHousehold();
    k.planner.week.households.save({ household: { ...h, tree: [...h.tree, person("self", "Jaya"), person("husband", "Navi")] },
      setup: { ...emptySetup(), feedbackAt: "2026-12-08T09:00:00Z" } }, "test");
    await k.call("set_shopping_apps", { main: "Zepto", connected: ["Zepto"] }, { agentId: "meal-agent" });
    await k.call("status", { person: "Navi" }, joinerCtx("p9"));
    await k.call("joiner_apps", { apps: ["Zepto"] }, joinerCtx("p9"));
    await k.call("joiner_apps", { connect_offered: true }, joinerCtx("p9"));
    expect(k.planner.week.households.load().setup.grocery?.declined).toContain("husband");
    await k.call("set_shopping_apps", { signed_in: { app: "Zepto", person: "Navi" } }, { agentId: "group-agent" });
    expect(shoppingApps(k.kit.db).connections).toContainEqual({ app: "zepto", person: "husband" });
    expect(shoppingApps(k.kit.db).connections.some((c) => c.person.startsWith("joiner:"))).toBe(false);
  });

  it("refuses joiner_apps outside a joiner's setup, and a joiner with no person", async () => {
    const k = await kit();
    const owner = await k.call("joiner_apps", { apps: ["Zepto"] }, { agentId: "meal-agent" });
    expect(owner.code).toBe("APP_REFUSED");
    expect(owner.error).toContain("set_shopping_apps");
    expect((await k.call("joiner_apps", { apps: ["Zepto"] }, { agentId: "a", setupRole: "joiner" })).code).toBe("APP_REFUSED");
    expect((await k.call("status", {}, { agentId: "a", setupRole: "joiner" })).code).toBe("APP_REFUSED");
    expect((await k.call("joiner_apps", { apps: ["Zepto"], main: "zepto" }, joinerCtx("p2"))).code).toBe("APP_REFUSED");
    expect(k.planner.week.households.joiners()).toEqual({});
  });

  it("with no role, status is the owner's, even with a person id or a private setup", async () => {
    const k = await kit();
    const plain = await k.call("status", { person: "Asha" }, { agentId: "meal-agent" });
    const withId = await k.call("status", { person: "Asha" }, { agentId: "meal-agent", personId: "p1", privateSetup: "email" });
    expect(withId).toEqual(plain);
    expect(plain.focus).toContain("Meal Planner setup.");
    expect(plain.focus).not.toContain("joiner_apps");
  });
});
