// The trip offers an older version's routine handed over: read and answered by the agent's operations.
import { describe, it, expect } from "bun:test";
import { boot, oldOfferRun } from "./testkit";
import { planPrep } from "./calendar";

describe("trip-offer", () => {
  const FLIGHT = { title: "Flight to Goa, IndiGo 6E 512", date: "2027-01-14", end_date: null, start_time: "07:10", location: "Kempegowda International Airport" };
  const STAY = { title: "Stay at Taj Fort Aguada", date: "2027-01-14", end_date: "2027-01-17", start_time: null, location: null };
  async function offered() {
    const k = await boot({ now: () => new Date(2026, 10, 22, 10, 0) });
    await k.op("import_events", { source: "email:shiva", label: "Shiva's email", items: [{ ref: "f1", title: "Flight to Goa, IndiGo 6E 512", date: "2027-01-14", start_time: "07:10", location: "Kempegowda International Airport" },
      { ref: "s1", title: "Stay at Taj Fort Aguada", date: "2027-01-14", end_date: "2027-01-17", match: ["TAJ7781"] }] });
    let plan: any = null;
    await planPrep(k.cal, async (_m, d) => { plan = d; return { ok: true }; });
    await k.op("plan_done", { planId: plan.planId, events: plan.events.map((e: any) => ({ event: e.ref, type: e.title.startsWith("Stay") ? "stay" : "journey", steps: [] })) });
    const wakes: { message: string; data: any }[] = [];
    let ok = true;
    const wakeAgent = async (message: string, data?: unknown) => { if (ok) wakes.push({ message, data }); return ok ? { ok: true } : { ok: false, reason: "busy" }; };
    const offerId = k.rows("trip_offers")[0].id as string;
    return Object.assign(k, { wakes, offerId, run: () => oldOfferRun({ kit: k.kit, wakeAgent }), fail: (v: boolean) => { ok = !v; } });
  }

  it("the agent gets each trip as facts, once, and decides itself; handed, never called asked, once the wake was taken", async () => {
    const k = await offered();
    await k.run();
    expect(k.wakes).toEqual([{ message: "trip offers", data: { offers: [{ offer_id: k.offerId, first_date: "2027-01-14", last_date: "2027-01-17", events: [STAY, FLIGHT] }] } }]);
    expect(k.rows("trip_offers")[0]).toMatchObject({ state: "handed" });
    expect(k.rows("trip_offers")[0].asked_at).toBeNumber();
  });

  it("a wake that did not go is a failed run: the offer stays due and goes on the next run", async () => {
    const k = await offered();
    k.fail(true);
    await expect(k.run()).rejects.toThrow("the agent was not woken: busy");
    expect(k.rows("trip_offers")[0]).toMatchObject({ state: "due", asked_at: null });
    k.fail(false);
    await k.run();
    expect(k.wakes).toHaveLength(1);
    expect(k.rows("trip_offers")[0].state).toBe("handed");
  });

  it("an offer still waiting with an older version's ready line is handed over as facts", async () => {
    const k = await offered();
    k.kit.sqlite.run("UPDATE trip_offers SET title_line = 'Want a trip dashboard for it?'");
    await k.run();
    expect(k.wakes[0].data.offers).toEqual([{ offer_id: k.offerId, first_date: "2027-01-14", last_date: "2027-01-17", events: [STAY, FLIGHT] }]);
    expect(k.rows("trip_offers")[0].title_line).toBe("");
  });

  it("a trip push lands after plan_done → the offer is withdrawn, no ask, and cannot be answered", async () => {
    const k = await offered();
    await k.op("import_events", { source: "trip:trip-goa", label: "Trip: Goa", items: [{ ref: "trip:trip-goa:booking:b1:0", match: ["TAJ7781"], kind: "event", title: "Stay at Taj Fort Aguada", date: "2027-01-14", end_date: "2027-01-17" }] });
    await k.run();
    expect(k.wakes).toEqual([]);
    expect(k.rows("trip_offers")[0]).toMatchObject({ state: "void", asked_at: null });
    expect(await k.op("trip_offer_answer", { offer_id: k.offerId, answer: "yes" })).toMatchObject({ code: "APP_REFUSED", status: 409 });
  });

  it("flight cancelled before :35 → no offer for it: the stay left is offered; all cancelled, no ask at all", async () => {
    const k = await offered();
    await k.op("import_events", { source: "email:shiva", label: "Shiva's email", items: [{ ref: "f1", title: "Flight to Goa, IndiGo 6E 512", date: "2027-01-14", cancelled: true }] });
    await k.run();
    expect(k.wakes.map((w) => w.data.offers.map((o: any) => o.events))).toEqual([[[STAY]]]);
    expect(JSON.parse(k.rows("trip_offers")[0].event_ids)).toHaveLength(1);
    const j = await offered();
    await j.op("import_events", { source: "email:shiva", label: "Shiva's email", items: [{ ref: "f1", title: "Flight to Goa, IndiGo 6E 512", date: "2027-01-14", cancelled: true },
      { ref: "s1", title: "Stay at Taj Fort Aguada", date: "2027-01-14", end_date: "2027-01-17", cancelled: true }] });
    await j.run();
    expect(j.wakes).toEqual([]);
    expect(j.rows("trip_offers")[0].state).toBe("void");
  });

  it("an offer handed over is never handed over again, answered or not", async () => {
    const k = await offered();
    await k.run();
    await k.run();
    expect(k.wakes).toHaveLength(1);
    expect(await k.op("trip_offer_answer", { offer_id: k.offerId, answer: "no" })).toEqual({ offer_id: k.offerId, state: "no" });
    await k.run();
    expect(k.wakes).toHaveLength(1);
  });

  it("trip_offer_answer stores yes/no; a second answer is refused; a wrong one says what it takes", async () => {
    const k = await offered();
    await k.run();
    // Live run 5: after yes Butler said the trips were "being set up" and never made the apps. The answer says the next step.
    expect(await k.op("trip_offer_answer", { offer_id: k.offerId, answer: "yes" })).toEqual({ offer_id: k.offerId, state: "yes",
      next: 'Now make its trip app: member_choose_help { app: "trip-planner", new_copy: true, name: "<trip name>" } in this chat. Say nothing about it until the app\'s setup asks.' });
    expect(k.rows("trip_offers")[0]).toMatchObject({ state: "yes" });
    expect(k.rows("trip_offers")[0].answered_at).toBeNumber();
    const again = await k.op("trip_offer_answer", { offer_id: k.offerId, answer: "no" });
    expect(again).toMatchObject({ code: "APP_REFUSED", status: 409 });
    expect(again.error).toContain("already answered yes");
    expect(k.rows("trip_offers")[0].state).toBe("yes");
    expect(await k.op("trip_offer_answer", { offer_id: k.offerId, answer: "maybe" })).toMatchObject({ code: "APP_REFUSED", status: 400 });
    expect(await k.op("trip_offer_answer", { offer_id: "nope", answer: "yes" })).toMatchObject({ code: "APP_REFUSED", status: 404 });
  });

  it("trip_offer_events gives each event's own changed_at (zoned), for add_booking; null when its source said none", async () => {
    const k = await offered();
    await k.op("import_events", { source: "email:shiva", label: "Shiva's email", items: [{ ref: "f1", title: "Flight to Goa, IndiGo 6E 512", date: "2027-01-14", start_time: "07:10",
      location: "Kempegowda International Airport", changed_at: "2026-11-20T09:30:00+05:30" }] });
    const r = await k.op("trip_offer_events", { offer_id: k.offerId });
    const byTitle = Object.fromEntries(r.events.map((e: any) => [e.title, e.changed_at]));
    expect(byTitle["Flight to Goa, IndiGo 6E 512"]).toBe("2026-11-20T04:00:00.000Z");
    expect(byTitle["Stay at Taj Fort Aguada"]).toBeNull();
  });

  it("trip_offer_events also gives the trip's travel that came after the ask (the train back), never a cancelled one", async () => {
    const k = await offered();
    await k.run(); // handed over: later travel of this trip no longer joins the offer
    await k.op("import_events", { source: "email:shiva", label: "Shiva's email", items: [
      { ref: "t2", title: "Train to Bengaluru", date: "2027-01-17", start_time: "21:00", match: ["PNR4411"] },
      { ref: "t0", title: "Train to Goa", date: "2027-01-13", cancelled: true },
      { ref: "far", title: "Flight to Delhi", date: "2027-02-10" }] });
    let plan: any = null;
    await planPrep(k.cal, async (_m, d) => { plan = d; return { ok: true }; });
    if (plan) await k.op("plan_done", { planId: plan.planId, events: plan.events.map((e: any) => ({ event: e.ref, type: "journey", steps: [] })) });
    expect(JSON.parse(k.rows("trip_offers")[0].event_ids)).toHaveLength(2);
    const r = await k.op("trip_offer_events", { offer_id: k.offerId });
    expect(r.events.map((e: any) => [e.title, e.status])).toEqual([
      ["Stay at Taj Fort Aguada", "active"], ["Flight to Goa, IndiGo 6E 512", "active"], ["Train to Bengaluru", "active"]]);
  });

  it("trip_offers lists the offers handed over, with their ids and travel, so an answer in another chat finds its offer; it never says the family was asked", async () => {
    const k = await offered();
    expect((await k.op("trip_offers", {})).offers).toEqual([]); // due, not yet handed over
    await k.run();
    expect((await k.op("trip_offers", {})).offers).toEqual([{ offer_id: k.offerId, state: "handed", first_date: "2027-01-14", last_date: "2027-01-17", events: [STAY, FLIGHT] }]);
    await k.op("trip_offer_answer", { offer_id: k.offerId, answer: "yes" });
    expect((await k.op("trip_offers", {})).offers.map((o: any) => o.state)).toEqual(["yes"]);
    expect(await k.op("trip_offers", { offer_id: "x" })).toMatchObject({ code: "APP_REFUSED" });
  });

  it("trip_offer_events answers the offer's events with times, places and their sources' match ids", async () => {
    const k = await offered();
    const r = await k.op("trip_offer_events", { offer_id: k.offerId });
    expect(r).toMatchObject({ offer_id: k.offerId, state: "due" });
    expect(r.events.map((e: any) => [e.title, e.type, e.date, e.end_date, e.start_time])).toEqual([
      ["Stay at Taj Fort Aguada", "stay", "2027-01-14", "2027-01-17", null], ["Flight to Goa, IndiGo 6E 512", "journey", "2027-01-14", null, "07:10"]]);
    expect(r.events[1]).toMatchObject({ location: "Kempegowda International Airport", status: "active", sources: [{ source: "email:shiva", label: "Shiva's email", match: [] }] });
    expect(r.events[0].sources[0].match).toEqual(["TAJ7781"]);
    expect(await k.op("trip_offer_events", { offer_id: "nope" })).toMatchObject({ code: "APP_REFUSED", status: 404 });
  });
});
