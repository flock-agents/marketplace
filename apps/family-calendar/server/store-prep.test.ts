// Family Calendar 4.0's routines with Flock's event store: once Flock preps the group itself (prepInCore) the three old
// routines return at once; until then they run over the store's events, plan_done keeping the steps on the store event.
import { describe, it, expect } from "bun:test";
import { boot, fakeStore } from "./testkit";
import { DUE_PROMPT, dueReminders, planPrepRoutine, routines, tripOfferRoutine } from "./routines";
import { setMeta } from "./calendar";
import { markPlanned, prepInCore } from "./store";

// Monday 23 Nov 2026, 3:30 pm.
const NOW = new Date(2026, 10, 23, 15, 30);

async function start(opts: Parameters<typeof fakeStore>[0] = {}) {
  const store = fakeStore(opts);
  const k = await boot({ now: () => NOW, store });
  // The app has moved in already: boot ran the first start's move (nothing to move).
  let state: unknown = null;
  const wakes: { message: string; data: any }[] = [];
  const ctx = { kit: k.kit, platform: k.tasks.platform, state: { get: <T,>() => state as T | null, set: (v: unknown) => { state = v; } },
    wakeAgent: async (message: string, data?: unknown) => { wakes.push({ message, data }); return { ok: true }; } };
  return Object.assign(k, { store, ctx, wakes });
}

describe("prep in core turns the old routines off", () => {
  it("prepInCore is false without the call, false when it fails, and what Flock says otherwise", async () => {
    expect(await prepInCore({ tasks: {} })).toBe(false);
    expect(await prepInCore({ events: fakeStore({ prepInCore: false }).events })).toBe(false);
    expect(await prepInCore({ events: { ...fakeStore().events, prepInCore: async () => { throw new Error("down"); } } })).toBe(false);
    expect(await prepInCore({ events: { ...fakeStore().events, prepInCore: async () => ({ ok: true, data: { core: true } }) } })).toBe(true);
    expect(await prepInCore({ events: { ...fakeStore().events, prepInCore: async () => ({ ok: false, code: "unavailable", message: "x" }) } })).toBe(false);
    const s = fakeStore();
    s.core(true);
    expect(await prepInCore({ events: s.events })).toBe(true);
  });

  it("with prep in core, due-reminders, plan-prep and trip-offer do nothing at all", async () => {
    const k = await start();
    k.store.as("email:mail", { ref: "m1", title: "Dentist", date: "2026-11-23", startTime: "16:00", reminderMinutes: 30 });
    k.kit.sqlite.run("INSERT INTO trip_offers (id, event_ids, first_date, last_date, title_line, state) VALUES ('o1', '[]', '2026-11-30', '2026-11-30', 'Want a trip dashboard?', 'due')");
    k.store.core(true);
    const lists = k.store.lists.length;
    for (const id of ["due-reminders", "plan-prep", "trip-offer"] as const) await routines[id](k.ctx);
    await dueReminders(k.ctx, NOW);
    expect(k.wakes).toEqual([]);
    expect(k.store.lists).toHaveLength(lists);   // not even read
  });
});

describe("until then, the routines run over the store's events", () => {
  it("due-reminders sends the store event's nudge", async () => {
    const k = await start();
    k.store.as("email:mail", { ref: "m1", title: "Dentist", date: "2026-11-23", startTime: "16:00", reminderMinutes: 30, people: ["Aarav"] });
    await dueReminders(k.ctx, NOW);
    expect(k.wakes).toEqual([{ message: DUE_PROMPT, data: { today: "2026-11-23", reminders: [{ who: "Aarav", title: "Dentist", kind: "event", date: "2026-11-23", day: "today", end_date: null, start_time: "16:00", end_time: null, location: null, notes: null }] } }]);
  });

  it("plan-prep offers the events that came in, never the typed ones; plan_done keeps the steps on the store event with their to-dos", async () => {
    const k = await start();
    const train = (k.store.as("email:mail", { ref: "PNR1", title: "Train to Chennai", date: "2026-11-28", startTime: "06:00", label: "Shiva's email" }) as any).data.id;
    await k.op("add_events", { events: [{ title: "Swimming", weekdays: ["Sat"], start_time: "09:00" }, { title: "Dinner", date: "2026-11-27", start_time: "20:00" }] });
    await planPrepRoutine(k.ctx, NOW);
    expect(k.wakes).toHaveLength(1);
    const payload = k.wakes[0].data;
    expect(payload.events.map((e: any) => [e.title, e.id, e.sources, e.change])).toEqual([["Train to Chennai", train, ["Shiva's email"], "new"]]);
    // A second run waits for the answer.
    await planPrepRoutine(k.ctx, NOW);
    expect(k.wakes).toHaveLength(1);

    const r = await k.op("plan_done", { planId: payload.planId, events: [{ event: "e1", type: "journey", steps: [
      { key: "cab-station", kind: "cab-station", title: "Book a cab to the station", due: "2026-11-27", due_time: "20:00" },
      { key: "late", kind: "pack", title: "Pack", due: "2026-11-29" }] }] });
    expect(r.accepted).toEqual(["e1/cab-station"]);
    expect(r.refused).toEqual([{ step: "e1/late", reason: "due (2026-11-29) is after the event (2026-11-28)" }]);
    expect(k.tasks.published.map((t) => t.sourceRef)).toEqual([`event:${train}:cab-station`]);
    expect(k.store.adopted).toEqual([{ eventId: train, steps: [{ key: "cab-station", kind: "cab-station", title: "Book a cab to the station", due_date: "2026-11-27", due_time: "20:00", status: "open",
      todo: { source_ref: `event:${train}:cab-station` } }] }]);
    expect(k.store.byId.get(train)!.steps).toHaveLength(1);
    // Planned: not offered again; the plan's type is kept, and the journey no trip covers is offered once.
    k.wakes.length = 0;
    await planPrepRoutine(k.ctx, new Date(NOW.getTime() + 4 * 3600_000));
    expect(k.wakes).toEqual([]);
    await tripOfferRoutine(k.ctx, NOW);
    expect(k.wakes.map((w) => w.data.offers.map((o: any) => o.events.map((e: any) => [e.title, e.date])))).toEqual([[[["Train to Chennai", "2026-11-28"]]]]);
  });

  it("a closed step is never proposed again", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", { ref: "F1", title: "Flight to Goa", date: "2026-11-28", startTime: "10:00" }) as any).data.id;
    k.store.byId.get(id)!.steps = [{ key: "checkin", kind: "checkin", title: "Web check-in", status: "dismissed", due_date: "2026-11-27" }];
    await planPrepRoutine(k.ctx, NOW);
    expect(k.wakes[0].data.events[0].steps).toEqual([{ key: "checkin", kind: "checkin", title: "Web check-in", due: "2026-11-27", show_from: "2026-11-24", closed: true }]);
    const r = await k.op("plan_done", { planId: k.wakes[0].data.planId, events: [{ event: "e1", type: "journey", steps: [{ key: "checkin", kind: "checkin", title: "Web check-in", due: "2026-11-27" }] }] });
    expect(r.refused[0].reason).toContain("never made again");
    expect(k.store.adopted).toEqual([]);
  });

  it("a Flock that cannot keep steps yet gets no plan-prep wake", async () => {
    const k = await start({ adoptSteps: false });
    k.store.as("email:mail", { ref: "F1", title: "Flight to Goa", date: "2026-11-28", startTime: "10:00" });
    await planPrepRoutine(k.ctx, NOW);
    expect(k.wakes).toEqual([]);
  });
});

describe("an event planned and offered, then joined into its booking", () => {
  const DATE = "2026-11-28";
  /** The family's stay, planned as a stay and in a trip offer (`state`), then joined into the mail's booking for it. */
  async function joinedStay(state: "due" | "handed", booking: { date?: string; offer?: boolean } = {}) {
    const k = await start(), { sqlite } = k.kit;
    const stay = (k.store.as("chat:family", { ref: "c1", title: "Coorg stay", date: DATE }) as any).data.id as string;
    const booked = (k.store.as("email:mail", { ref: "b", title: "Stay at Coorg Hills", date: booking.date ?? DATE }) as any).data.id as string;
    const offer = (id: string, ids: string[], s: string) => sqlite.run("INSERT INTO trip_offers (id, event_ids, first_date, last_date, title_line, state) VALUES (?, ?, ?, ?, '', ?)", [id, JSON.stringify(ids), DATE, DATE, s]);
    setMeta(sqlite, "types", { [stay]: "stay", ...(booking.offer ? { [booked]: "stay" } : {}) });
    markPlanned(sqlite, stay, 1, DATE);
    offer("o1", [stay], state);
    if (booking.offer) offer("o2", [booked], state);
    k.store.join(booked, stay);
    return Object.assign(k, { stay, booked, idsIn: (id: string) => JSON.parse((sqlite.query("SELECT event_ids FROM trip_offers WHERE id = ?").get(id) as any).event_ids) });
  }

  it("a waiting trip offer is still handed over, with the booking", async () => {
    const k = await joinedStay("due");
    await tripOfferRoutine(k.ctx, NOW);
    expect(k.wakes).toHaveLength(1);
    expect(k.wakes[0].data.offers.map((o: any) => [o.offer_id, o.events.map((e: any) => e.title)])).toEqual([["o1", ["Stay at Coorg Hills"]]]);
    expect(k.idsIn("o1")).toEqual([k.booked]);
  });

  it("one handed over already still has its event, with its type, when the agent reads it", async () => {
    const read = await joinedStay("handed");
    expect((await read.op("trip_offer_events", { offer_id: "o1" })).events.map((e: any) => [e.id, e.type])).toEqual([[read.booked, "stay"]]);
    const listed = await joinedStay("handed");
    expect((await listed.op("trip_offers")).offers.map((o: any) => o.events.map((e: any) => e.title))).toEqual([["Stay at Coorg Hills"]]);
  });

  it("Flock not answering is said, never read as an offer with no travel", async () => {
    const k = await joinedStay("handed"), api = k.store.events as any, get = api.get;
    api.get = async () => ({ ok: false, code: "unavailable", message: "down" });
    for (const ask of [() => k.op("trip_offers"), () => k.op("trip_offer_events", { offer_id: "o1" })]) expect(await ask()).toMatchObject({ code: "APP_UNAVAILABLE", status: 503 });
    api.get = get;
    expect((await k.op("trip_offer_events", { offer_id: "o1" })).events).toHaveLength(1);
  });

  it("when the booking is in an offer of its own, it stays in that one alone", async () => {
    const k = await joinedStay("handed", { offer: true });
    await k.op("trip_offers");
    expect([k.idsIn("o1"), k.idsIn("o2")]).toEqual([[], [k.booked]]);
  });

  it("it is not planned again, unless the booking is on another day", async () => {
    const same = await joinedStay("handed");
    await planPrepRoutine(same.ctx, NOW);
    expect(same.wakes).toEqual([]);
    const moved = await joinedStay("handed", { date: "2026-11-30" });
    await planPrepRoutine(moved.ctx, NOW);
    expect(moved.wakes[0].data.events.map((e: any) => [e.id, e.change, e.type])).toEqual([[moved.booked, "moved", "stay"]]);
  });

  it("one in a plan lately waits its turn: the join does not offer it again at once", async () => {
    const k = await start(), { sqlite } = k.kit;
    const stay = (k.store.as("chat:family", { ref: "c1", title: "Coorg stay", date: DATE }) as any).data.id as string;
    const booked = (k.store.as("email:mail", { ref: "b", title: "Stay at Coorg Hills", date: DATE }) as any).data.id as string;
    setMeta(sqlite, "plan_offers", { [stay]: { basis: DATE, at: NOW.getTime(), tries: 1 } });
    k.store.join(booked, stay);
    await planPrepRoutine(k.ctx, NOW);
    expect(k.wakes).toEqual([]);
  });

  it("Flock not answering for it leaves the waiting offer as it is", async () => {
    const k = await joinedStay("due"), api = k.store.events as any, get = api.get;
    api.get = async (id: string) => (id === k.stay ? { ok: false, code: "unavailable", message: "down" } : get(id));
    await tripOfferRoutine(k.ctx, NOW);
    expect([k.wakes, k.idsIn("o1")]).toEqual([[], [k.stay]]);
    api.get = get;
    await tripOfferRoutine(k.ctx, NOW);
    expect(k.wakes).toHaveLength(1);
  });
});

describe("a mail's booking joined with the event a person typed", () => {
  for (const keep of ["typed", "booking"] as const) for (const edited of [false, true]) {
    it(`is still planned, the ${keep} one kept${edited ? ", after the person changed it" : ""}`, async () => {
      const k = await start({ people: ["tester"] });
      const typed = (await k.owner("POST", "/api/events/form", { title: "Delhi flight", date: "2026-12-03" })).body.id as string;
      const booking = (k.store.as("email:mail", { ref: "b", title: "6E 512", date: "2026-12-03", startTime: "09:45" }) as any).data.id as string;
      const [kept, gone] = keep === "typed" ? [typed, booking] : [booking, typed];
      k.store.join(kept, gone);
      await k.op("brief", { kind: "morning" });
      if (edited) expect((await k.owner("PATCH", `/api/events/form/${kept}`, { title: "Flight to Delhi", date: "2026-12-03", start_time: "09:45" })).status).toBe(200);
      await planPrepRoutine(k.ctx, NOW);
      expect(k.wakes.map((w) => w.data.events.map((e: any) => e.id))).toEqual([[kept]]);
    });
  }
});
