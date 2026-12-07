// Family Calendar 4.0 reads Flock's event store: get_events, the schedule widget, the brief and the pages see the group's
// events from every source (the trip's, the mail's, the forms'), with each event's steps from the store event itself.
import { describe, it, expect } from "bun:test";
import { boot, fakeStore } from "./testkit";

// Sunday 22 Nov 2026, 8 am.
const NOW = () => new Date(2026, 10, 22, 8, 0);

async function start() {
  const store = fakeStore();
  const k = await boot({ now: NOW, store });
  // A trip and a mail wrote straight to the store; the family typed a weekly class.
  store.as("trip:tp", { ref: "b1", kind: "train", title: "Train to Varkala", date: "2026-11-25", startTime: "21:15", refs: ["4560634299"], label: "Varkala trip" });
  store.as("email:mail", { ref: "m1", title: "School trip", date: "2026-11-22", startTime: "10:00", label: "Shiva's email" });
  await k.op("add_events", { events: [{ title: "Skating", who: "Agastya", weekdays: ["Sun"], start_time: "16:00", end_time: "17:30" }], added_by: "Shiva" });
  return Object.assign(k, { store });
}

describe("reads come from the store", () => {
  it("get_events lists every source's events in the range, a weekly class on each of its days", async () => {
    const k = await start();
    const r = await k.op("get_events", { from: "2026-11-22", to: "2026-11-29" });
    expect(r.events.map((e: any) => [e.title, e.date])).toEqual([["School trip", "2026-11-22"], ["Skating", "2026-11-22"], ["Train to Varkala", "2026-11-25"], ["Skating", "2026-11-29"]]);
    expect(r.events[1]).toMatchObject({ who: "Agastya", repeat: "weekly", kind: "event", start_time: "16:00" });
    expect(k.store.lists.at(-1)).toEqual({ from: "2026-11-22", to: "2026-11-29" });
    // The range rule is the same: at most 62 days.
    expect((await k.op("get_events", { from: "2026-11-22", to: "2027-02-22" })).code).toBe("APP_REFUSED");
  });

  it("get_events says so when the store does not answer", async () => {
    const k = await start();
    k.store.down(true);
    expect(await k.op("get_events", { from: "2026-11-22", to: "2026-11-29" })).toMatchObject({ status: 503 });
  });

  it("the schedule widget reads the store's week", async () => {
    const k = await start();
    const r = await k.owner("GET", "/api/widget/schedule?from=2026-11-22");
    expect(r.body).toMatchObject({ template: "schedule", date: "2026-11-22", fault: null });
    expect(r.body.items.map((i: any) => [i.title, i.date])).toEqual([["School trip", "2026-11-22"], ["Skating", "2026-11-22"], ["Train to Varkala", "2026-11-25"], ["Skating", "2026-11-29"]]);
    expect(r.body.items[1]).toMatchObject({ calendar: "Agastya", allDay: false });
  });

  it("the brief names the day's events with their sources and open steps, what is new, and the steps showing", async () => {
    const k = await start();
    // Written an hour before the brief, on the app's clock.
    for (const e of k.store.live()) e.createdAt = NOW().getTime() - 3600_000;
    const trip = k.store.live().find((e) => e.title === "School trip")!;
    trip.steps = [{ key: "pack", kind: "pack", title: "Pack the lunch", status: "open", due_date: "2026-11-22" }, { key: "form", kind: "other", title: "Sign the form", status: "done", due_date: "2026-11-21" }];
    const b = await k.op("brief", { kind: "morning" });
    expect(b.day).toBe("2026-11-22");
    expect(b.events.map((e: any) => e.title)).toEqual(["School trip", "Skating"]);
    expect(b.events[0]).toMatchObject({ sources: ["Shiva's email"], todos: { open: 1, titles: ["Pack the lunch"] } });
    expect(b.events[1]).toMatchObject({ sources: [], added_by: "Shiva", who: "Agastya" });
    expect(b.new.map((e: any) => e.title).sort()).toEqual(["School trip", "Skating", "Train to Varkala"]);
    expect(b.todos_due).toEqual([{ title: "Pack the lunch", due: "2026-11-22", event: "School trip" }]);
    // The mark moved on: nothing is new the second time.
    expect((await k.op("brief", { kind: "evening" })).new).toEqual([]);
  });

  it("the pages list the store's events, read their sources and steps, and a tick closes the step on the store", async () => {
    const k = await start();
    const list = await k.owner("GET", "/api/events/list?from=2026-11-22&to=2026-11-28");
    expect(list.body.rows.map((r: any) => r.title)).toEqual(["School trip", "Skating", "Train to Varkala"]);
    const train = k.store.live().find((e) => e.title === "Train to Varkala")!;
    train.steps = [{ key: "pnr-check", kind: "pnr-check", title: "Check the PNR", status: "open", due_date: "2026-11-24" }];
    const ex = await k.owner("GET", `/api/events/extras?ids=${train.id}`);
    expect(ex.body.events[train.id]).toEqual({ sources: ["Varkala trip"], todos: [{ key: "pnr-check", title: "Check the PNR", due: "2026-11-24", show_from: "2026-11-22", done: false }] });
    const tick = await k.owner("POST", "/api/todos/done", { event_id: train.id, key: "pnr-check", done: true });
    expect(tick.body).toMatchObject({ ok: true, todo: { key: "pnr-check", done: true } });
    expect(k.store.adopted.at(-1)).toEqual({ eventId: train.id, steps: [{ key: "pnr-check", kind: "pnr-check", title: "Check the PNR", due_date: "2026-11-24", status: "done" }] });
    expect(train.steps[0].status).toBe("done");
  });
});

describe("cancelled events, as 3.6 showed them", () => {
  /** The mail calls the school trip off. */
  async function cancelled(opts: { includeCancelled?: boolean } = {}) {
    const store = fakeStore(opts);
    const k = await boot({ now: NOW, store });
    store.as("trip:tp", { ref: "b1", kind: "train", title: "Train to Varkala", date: "2026-11-25", startTime: "21:15", label: "Varkala trip" });
    store.as("email:mail", { ref: "m1", title: "School trip", date: "2026-11-22", startTime: "10:00", label: "Shiva's email" });
    const trip = store.live().find((e) => e.title === "School trip")!;
    trip.steps = [{ key: "pack", kind: "pack", title: "Pack the lunch", status: "open", due_date: "2026-11-22" }];
    store.as("email:mail", { ref: "m1", title: "School trip", date: "2026-11-22", status: "cancelled" });
    return Object.assign(k, { store });
  }

  it("the pages list a cancelled event (struck through there), asking the store for cancelled ones", async () => {
    const k = await cancelled();
    const list = await k.owner("GET", "/api/events/list?from=2026-11-22&to=2026-11-28");
    expect(list.body.rows.map((r: any) => [r.title, r.status])).toEqual([["School trip", "cancelled"], ["Train to Varkala", "active"]]);
    expect(k.store.lists.at(-1)).toEqual({ from: "2026-11-22", to: "2026-11-28", includeCancelled: true });
  });

  it("get_events and the widget still leave it out", async () => {
    const k = await cancelled();
    const r = await k.op("get_events", { from: "2026-11-22", to: "2026-11-29" });
    expect(r.events.map((e: any) => e.title)).toEqual(["Train to Varkala"]);
    expect(k.store.lists.at(-1)!.includeCancelled).toBeUndefined();
    const w = await k.owner("GET", "/api/widget/schedule?from=2026-11-22");
    expect(w.body.items.map((i: any) => i.title)).toEqual(["Train to Varkala"]);
  });

  it("the brief lists it on its day as cancelled, not as new, and its steps are not due", async () => {
    const k = await cancelled();
    for (const e of k.store.byId.values()) e.createdAt = NOW().getTime() - 3600_000;
    const b = await k.op("brief", { kind: "morning" });
    expect(b.events.map((e: any) => [e.title, e.status])).toEqual([["School trip", "cancelled"]]);
    expect(b.events[0].todos).toEqual({ open: 0, titles: [] });
    expect(b.new.map((e: any) => e.title)).toEqual(["Train to Varkala"]);
    expect(b.todos_due).toEqual([]);
  });

  it("a Flock whose list never answers cancelled events: the pages and the brief simply leave it out", async () => {
    const k = await cancelled({ includeCancelled: false });
    const list = await k.owner("GET", "/api/events/list?from=2026-11-22&to=2026-11-28");
    expect(list.body.rows.map((r: any) => r.title)).toEqual(["Train to Varkala"]);
    const b = await k.op("brief", { kind: "morning" });
    expect(b.events).toEqual([]);
  });
});

describe("the brief's moved line", () => {
  it("names an event whose day changed since the brief last saw it, once", async () => {
    const k = await start();
    for (const e of k.store.live()) e.createdAt = NOW().getTime() - 3600_000;
    // The first brief sees the train on the 25th.
    expect((await k.op("brief", { kind: "morning" })).changed).toEqual([]);
    k.store.as("trip:tp", { ref: "b1", kind: "train", title: "Train to Varkala", date: "2026-11-26", startTime: "21:15" });
    const train = k.store.live().find((e) => e.title === "Train to Varkala")!;
    const b = await k.op("brief", { kind: "evening" });
    expect(b.changed).toEqual([{ id: train.id, title: "Train to Varkala", date: "2026-11-26", status: "moved", was: "2026-11-25" }]);
    // Told once.
    expect((await k.op("brief", { kind: "evening" })).changed).toEqual([]);
  });

  it("a time change alone, or an event new since the last brief, is not a move", async () => {
    const k = await start();
    for (const e of k.store.live()) e.createdAt = NOW().getTime() - 3600_000;
    await k.op("brief", { kind: "morning" });
    k.store.as("trip:tp", { ref: "b1", kind: "train", title: "Train to Varkala", date: "2026-11-25", startTime: "22:00" });
    const later = k.store.as("email:mail", { ref: "m9", title: "Dentist", date: "2026-11-27" }) as any;
    k.store.byId.get(later.data.id)!.createdAt = NOW().getTime() + 1000;
    k.store.as("email:mail", { ref: "m9", title: "Dentist", date: "2026-11-28" });
    const b = await k.op("brief", { kind: "evening" });
    expect(b.changed).toEqual([]);
    expect(b.new.map((e: any) => e.title)).toEqual(["Dentist"]);
  });
});
