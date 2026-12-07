// Family Calendar 4.0's routines with Flock's event store: once Flock preps the group itself (prepInCore) the three old
// routines return at once; until then they run over the store's events, plan_done keeping the steps on the store event.
import { describe, it, expect } from "bun:test";
import { boot, fakeStore } from "./testkit";
import { DUE_PROMPT, dueReminders, planPrepRoutine, routines, tripOfferRoutine } from "./routines";
import { prepInCore } from "./store";

// Monday 23 Nov 2026, 3:30 pm.
const NOW = new Date(2026, 10, 23, 15, 30);

async function start(opts: Parameters<typeof fakeStore>[0] = {}) {
  const store = fakeStore(opts);
  const k = await boot({ now: () => NOW, store });
  // The app has moved in already (nothing to move).
  k.kit.sqlite.run("INSERT INTO fc_meta (key, value) VALUES ('store_migrated', '{}')");
  let state: unknown = null;
  const wakes: { message: string; data: any }[] = [];
  const said: string[] = [];
  const platform = Object.assign(Object.create(k.tasks.platform), { chat: { say: async (t: string) => { said.push(t); return { ok: true, delivered: true }; } } });
  const ctx = { kit: k.kit, platform, state: { get: <T,>() => state as T | null, set: (v: unknown) => { state = v; } },
    wakeAgent: async (message: string, data?: unknown) => { wakes.push({ message, data }); return { ok: true }; } };
  return Object.assign(k, { store, ctx, wakes, said });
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
    for (const id of ["due-reminders", "plan-prep", "trip-offer"]) await routines[id](k.ctx);
    await dueReminders(k.ctx, NOW);
    expect(k.wakes).toEqual([]);
    expect(k.said).toEqual([]);
    expect(k.store.lists).toHaveLength(lists);   // not even read
  });
});

describe("until then, the routines run over the store's events", () => {
  it("due-reminders sends the store event's nudge", async () => {
    const k = await start();
    k.store.as("email:mail", { ref: "m1", title: "Dentist", date: "2026-11-23", startTime: "16:00", reminderMinutes: 30, people: ["Aarav"] });
    await dueReminders(k.ctx, NOW);
    expect(k.wakes).toEqual([{ message: DUE_PROMPT, data: { reminders: [{ who: "Aarav", text: "Dentist: today, 4 pm" }] } }]);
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
    expect(k.said).toEqual(["Your train to Chennai on 28 Nov is on the calendar. Want a trip dashboard for it?"]);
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
