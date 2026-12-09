// The connect offer (live run 2026-12-06): Lata named Zepto and BigBasket, the Butler offered to connect, she said "later",
// and the setup stayed at connect_apps for good. The offer is handed out the turn it is first shown, so the family's next reply
// answers it whatever it says; the reply that named the apps (said before the offer) never does. Connecting stays open after.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { setupFocus } from "../setupFocus";
import { fakeModel } from "./fakeModel.fixture";
import { closeHandedOut } from "./cycle";
import { emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { setupStatus, type StatusInput } from "./setup";

const NOW = new Date("2026-12-01T10:00:00");
const WEEK = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"];
const SETTLED = { firstPlan: { from: WEEK[0], to: WEEK[2] }, feedbackAt: "2026-12-01T09:00:00Z", settledAt: "2026-12-01T09:00:00Z" };
const input = (setup: Partial<Stored["setup"]>, apps: StatusInput["apps"]): StatusInput => ({
  stored: { household: emptyHousehold(), setup: { ...emptySetup(), ...SETTLED, ...setup } },
  facts: { people: [{ name: "Lata", child: false }], cookName: null, hasCook: false }, apps, now: NOW });
const ZEPTO = { named: ["Zepto", "BigBasket"], connected: [] };

describe("the connect offer is answered by the next reply", () => {
  it("connect_apps hands the offer out; once it is answered the setup is done, with connecting still open", () => {
    const offer = setupStatus(input({}, ZEPTO));
    expect(offer.step).toEqual({ do: "connect_apps", apps: ["Zepto", "BigBasket"] });
    expect(offer.handOut).toEqual(["connectLater"]);
    const done = setupStatus(input({ answered: ["connectLater"], grocery: { reofferedAt: "2026-12-01T09:30:00Z" } }, ZEPTO));
    expect(done.stage).toBe("done");
    const focus = setupFocus(done);
    expect(focus.done).toBe(true);
    expect(focus.focus).toContain("whenever they ask (\"connect Zepto\"), connect it here");
    // Connected: nothing about connecting is said.
    expect(setupStatus(input({}, { named: ["Zepto"], connected: ["Zepto"] })).next).not.toContain("not connected");
  });

  it("a family line said before the offer was handed out never closes it; one said after does, and so does a line with no time", () => {
    const setup = { ...emptySetup(), handedOut: ["connectLater"], handedAt: { connectLater: new Date(2_000_000_000_000).toISOString() } };
    expect(closeHandedOut(setup, [{ id: "1999999999000-aa", who: "Lata", text: "Mostly Zepto, sometimes BigBasket" }, { id: "2000000001000-bb", who: "Assistant", text: "Shall I connect Zepto?" }]))
      .toEqual({ closed: [], open: ["connectLater"] });
    expect(closeHandedOut(setup, [{ id: "2000000005000-cc", who: "Lata", text: "later" }])).toEqual({ closed: ["connectLater"], open: [] });
    expect(closeHandedOut(setup, [{ text: "no thanks", who: "Lata" }])).toEqual({ closed: ["connectLater"], open: [] });
    // Handed out before handedAt was kept: any reply closes it, as before.
    expect(closeHandedOut({ ...emptySetup(), handedOut: ["special"] }, [{ id: "1-x", who: "Lata", text: "no" }]).closed).toEqual(["special"]);
  });

  it("live shape: apps named, the offer made, \"later\" forwarded by Flock: the setup moves on to who cooks", async () => {
    const quiet = { touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null };
    const k = await boot({ model: fakeModel({ read: [quiet] }), now: () => NOW });
    const households = k.planner.week.households;
    // The grocery apps are the setup's first question (owner, 9 Dec): asked before any plan.
    households.save({ household: emptyHousehold(), setup: emptySetup() }, "test");
    // A status read before any tell: the Butler sends the planner's own question word for word. Every read says so until a
    // tell shows it went (final review C1): here Flock forwards the Butler's question at its turn's end.
    expect(JSON.stringify(await k.op("status"))).toContain("Which apps do you order groceries on?");
    expect(JSON.stringify(await k.op("status"))).toContain("Which apps do you order groceries on?");
    await k.op("tell", { chat: [{ id: `${NOW.getTime() - 120_000}-q`, who: "Butler", text: "Which apps do you order groceries on? Zepto, Blinkit, Instamart, BigBasket or Amazon" }] });
    expect(JSON.stringify(await k.op("status"))).toContain("The Meal Planner has already asked them which apps they order groceries on");
    await k.op("set_shopping_apps", { main: "zepto", fallback: "bigbasket", connected: [] });
    const offer = await k.op("status");
    expect(offer.done).toBe(false);
    expect(households.load().setup.handedOut).toEqual(["apps", "connectLater"]);
    // Flock forwards the turn's lines at its end: the naming reply (said before the offer) and the Butler's offer.
    const before = NOW.getTime() - 60_000;
    await k.op("tell", { chat: [{ id: `${before}-a`, who: "Lata", text: "Mostly Zepto, sometimes BigBasket" }, { id: `${before + 5_000}-b`, who: "Butler", text: "Shall I connect Zepto and BigBasket?" }] });
    expect(households.load().setup.handedOut).toEqual(["apps", "connectLater"]);
    expect((await k.op("status")).done).toBe(false);
    // Her next reply, whatever it says, answers it.
    const after = NOW.getTime() + 60_000;
    await k.op("tell", { chat: [{ id: `${after}-c`, who: "Lata", text: "later" }] });
    expect(households.load().setup.answered).toContain("connectLater");
    const next = await k.op("status");
    expect(next.done).toBe(false);
    expect(next.focus).toContain("(id whoCooks)");
  });
});
