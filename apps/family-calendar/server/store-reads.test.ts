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

  it("a Flock whose list never answers cancelled events: the pages and the brief simply leave it out", async () => {
    const k = await cancelled({ includeCancelled: false });
    const list = await k.owner("GET", "/api/events/list?from=2026-11-22&to=2026-11-28");
    expect(list.body.rows.map((r: any) => r.title)).toEqual(["Train to Varkala"]);
    const b = await k.op("brief", { kind: "morning" });
    expect(b.events).toEqual([]);
  });
});

describe("the brief's changed lines", () => {
  /** A family's bookings and a weekly class, all seen by a first brief. */
  async function seenByBrief() {
    const store = fakeStore(), k = await boot({ now: NOW, store });
    const put = (ref: string, it: object) => (store.as("email:mail", { ref, ...it } as any) as any).data.id as string;
    const ids = {
      stay: put("s1", { title: "Coorg stay", date: "2026-12-26", endDate: "2026-12-28" }),
      flight: put("f1", { title: "Delhi flight", date: "2026-12-03", startTime: "07:10", endTime: "09:55", people: ["Farida", "Imran", "Zoya"] }),
      guitar: put("g1", { title: "Guitar class", date: "2026-11-07", repeat: "weekly", startTime: "17:00" }),
      picnic: put("p1", { title: "Picnic", date: "2026-11-29" }),
    };
    expect((await k.op("brief", { kind: "morning" })).changed).toEqual([]);
    const told = async () => (await k.op("brief", { kind: "evening" })).changed;
    return Object.assign(k, { store, put, ids, told });
  }

  it("a stay moved to other days is told once, with the days it was on and is on now", async () => {
    const k = await seenByBrief();
    k.put("s1", { title: "Coorg stay", date: "2026-12-28", endDate: "2026-12-30" });
    expect(await k.told()).toEqual([{ id: k.ids.stay, title: "Coorg stay", date: "2026-12-28", status: "changed",
      moved: { was: { date: "2026-12-26", end_date: "2026-12-28" }, now: { date: "2026-12-28", end_date: "2026-12-30" } } }]);
    expect(await k.told()).toEqual([]);
  });

  it("a stay that only ends on another day is a move too", async () => {
    const k = await seenByBrief();
    k.put("s1", { title: "Coorg stay", date: "2026-12-26", endDate: "2026-12-29" });
    expect((await k.told())[0].moved).toEqual({ was: { date: "2026-12-26", end_date: "2026-12-28" }, now: { date: "2026-12-26", end_date: "2026-12-29" } });
  });

  it("a new time on the same day is told with the old and the new time; a first time is not a change", async () => {
    const k = await seenByBrief();
    k.put("f1", { title: "Delhi flight", date: "2026-12-03", startTime: "09:45", endTime: "12:30" });
    k.put("p1", { title: "Picnic", date: "2026-11-29", startTime: "11:00" });
    expect(await k.told()).toEqual([{ id: k.ids.flight, title: "Delhi flight", date: "2026-12-03", status: "changed",
      new_time: { was: { start_time: "07:10", end_time: "09:55" }, now: { start_time: "09:45", end_time: "12:30" } } }]);
    expect(await k.told()).toEqual([]);
  });

  it("a last day or an end time filled in for the first time is not a change", async () => {
    const k = await seenByBrief();
    k.put("p1", { title: "Picnic", date: "2026-11-29", endDate: "2026-11-30", startTime: "11:00" });
    expect(await k.told()).toEqual([]);
    k.put("p1", { title: "Picnic", date: "2026-11-29", endTime: "16:00" });
    expect(await k.told()).toEqual([]);
  });

  for (const [what, until] of [["later on", "2026-12-26"], ["on a day already past", "2026-11-21"]] as const) {
    it(`a weekly class now ending ${what} is told once, with its last day; its end reached is not told`, async () => {
      const k = await seenByBrief();
      k.store.byId.get(k.ids.guitar)!.repeatUntil = until;
      // Flock's list leaves out a series that is over.
      const api = k.store.events as any, list = api.list;
      api.list = async (r: any) => { const l = await list(r); return { ...l, data: l.data.filter((e: any) => !e.repeatUntil || e.repeatUntil >= r.from) }; };
      expect(await k.told()).toEqual([{ id: k.ids.guitar, title: "Guitar class", date: "2026-11-07", status: "changed", ends_on: until }]);
      expect(await k.told()).toEqual([]);
      k.setNow(new Date(2026, 11, 28, 8, 0));
      expect(await k.told()).toEqual([]);
    });
  }

  for (const [what, told, now] of [["that has no end again", "2026-12-26", null], ["that ends later than told", "2026-12-26", "2027-03-27"], ["told as over already", "2026-11-21", null]] as const) {
    it(`a weekly class ${what} is told once as going on, also after other changes`, async () => {
      const k = await seenByBrief(), guitar = k.store.byId.get(k.ids.guitar)!;
      const api = k.store.events as any, list = api.list;
      api.list = async (r: any) => { const l = await list(r); return { ...l, data: l.data.filter((e: any) => !e.repeatUntil || e.repeatUntil >= r.from) }; };
      guitar.repeatUntil = told;
      expect((await k.told())[0].ends_on).toBe(told);
      guitar.startTime = "18:00";
      await k.told();
      guitar.repeatUntil = now;
      const [change, ...rest] = await k.told();
      expect([change.id, change.status, change.goes_on, rest]).toEqual([k.ids.guitar, "changed", { until: now }, []]);
      expect(await k.told()).toEqual([]);
    });
  }

  it("a weekly class whose end was never told as a change is silent when the end moves later", async () => {
    const k = await seenByBrief(), id = k.put("t1", { title: "Swim term", date: "2026-11-07", repeat: "weekly" });
    k.store.byId.get(id)!.repeatUntil = "2026-12-26";
    await k.told();
    k.store.byId.get(id)!.repeatUntil = "2027-03-27";
    expect(await k.told()).toEqual([]);
  });

  it("a person taken off is named; people added, or an event left for everyone, take nobody off", async () => {
    const k = await seenByBrief();
    k.put("f1", { title: "Delhi flight", date: "2026-12-03", people: ["Farida", "imran", "Nani"] });
    expect(await k.told()).toEqual([{ id: k.ids.flight, title: "Delhi flight", date: "2026-12-03", status: "changed", people_off: ["Zoya"] }]);
    k.put("f1", { title: "Delhi flight", date: "2026-12-03", people: [] });
    expect(await k.told()).toEqual([]);
  });

  it("one day of a weekly class called off is told once, with the day; a day already past is not", async () => {
    const k = await seenByBrief();
    k.store.byId.get(k.ids.guitar)!.skipDates = ["2026-11-14", "2026-11-28"];
    expect(await k.told()).toEqual([{ id: k.ids.guitar, title: "Guitar class", date: "2026-11-07", status: "changed", days_off: ["2026-11-28"] }]);
    expect(await k.told()).toEqual([]);
    // The class is not on that Saturday's brief (Friday 27 Nov, 9 pm).
    k.setNow(new Date(2026, 10, 27, 21, 0));
    expect((await k.op("brief", { kind: "evening" })).events).toEqual([]);
  });

  it("an event with several changes is one entry", async () => {
    const k = await seenByBrief();
    k.put("f1", { title: "Delhi flight", date: "2026-12-04", startTime: "09:45", endTime: "12:30", people: ["Farida", "Imran"] });
    expect(await k.told()).toEqual([{ id: k.ids.flight, title: "Delhi flight", date: "2026-12-04", status: "changed",
      moved: { was: { date: "2026-12-03", end_date: null }, now: { date: "2026-12-04", end_date: null } },
      new_time: { was: { start_time: "07:10", end_time: "09:55" }, now: { start_time: "09:45", end_time: "12:30" } }, people_off: ["Zoya"] }]);
  });

  it("an event new since the last brief is news, not a change, whatever was done to it since", async () => {
    const k = await seenByBrief();
    const id = k.put("m9", { title: "Dentist", date: "2026-11-27" });
    k.store.byId.get(id)!.createdAt = NOW().getTime() + 1000;
    k.put("m9", { title: "Dentist", date: "2026-11-28" });
    const b = await k.op("brief", { kind: "evening" });
    expect([b.changed, b.new.map((e: any) => e.title)]).toEqual([[], ["Dentist"]]);
  });

  it("what a brief before 4.4.6 kept (each event's day alone) tells a move of day and nothing it cannot know", async () => {
    const k = await seenByBrief();
    k.kit.sqlite.run("UPDATE fc_meta SET value = ? WHERE key = 'brief_seen'", [JSON.stringify({ [k.ids.flight]: "2026-12-03", [k.ids.guitar]: "2026-11-07", [k.ids.stay]: "2026-12-20" })]);
    k.put("f1", { title: "Delhi flight", date: "2026-12-03", startTime: "09:45", people: ["Farida"] });
    k.store.byId.get(k.ids.guitar)!.skipDates = ["2026-11-28"];
    expect(await k.told()).toEqual([{ id: k.ids.stay, title: "Coorg stay", date: "2026-12-26", status: "changed",
      moved: { was: { date: "2026-12-20", end_date: null }, now: { date: "2026-12-26", end_date: "2026-12-28" } } }]);
  });
});

describe("two copies joined into one", () => {
  const HOUR = 3600_000, T0 = NOW().getTime();
  const STAY = { title: "Coorg stay", date: "2026-12-26", endDate: "2026-12-28" }, BOOKING = { ...STAY, title: "Stay at Coorg Hills" };

  /** A calendar whose clock is `hours` after the first brief: `put` writes as a source at that time, `brief` asks for a brief. */
  async function calendar() {
    const store = fakeStore(), k = await boot({ now: NOW, store });
    const put = (source: string, item: object, hours: number): string => {
      const { id, created } = (store.as(source, { ref: source, ...item } as any) as any).data;
      if (created) { store.byId.get(id)!.createdAt = T0 + hours * HOUR; store.sources.at(-1)!.firstSeenAt = T0 + hours * HOUR; }
      return id;
    };
    const brief = async (hours: number) => {
      k.setNow(new Date(T0 + hours * HOUR));
      const b = await k.op("brief", { kind: "evening" });
      return { changed: b.changed, news: b.new.map((e: any) => e.id) };
    };
    return Object.assign(k, { store, put, brief });
  }
  const SILENT = { changed: [], news: [] };
  /** The family's own "Coorg stay", seen by a brief. */
  async function seenStay(item: object = STAY) {
    const k = await calendar();
    const stay = k.put("chat:family", item, -1);
    await k.brief(0);
    return Object.assign(k, { stay });
  }

  for (const keep of ["family", "booking"] as const) {
    it(`a stay a brief saw, joined with its new booking, the ${keep}'s copy kept: silent, listed once, and a later change is told`, async () => {
      const k = await seenStay();
      const booking = k.put("email:mail", BOOKING, 1);
      const [kept, gone] = keep === "family" ? [k.stay, booking] : [booking, k.stay];
      k.store.join(kept, gone);
      expect(await k.brief(2)).toEqual(SILENT);
      const list = await k.owner("GET", "/api/events/list?from=2026-12-20&to=2026-12-31");
      expect(list.body.rows.map((r: any) => [r.id, r.status])).toEqual([[kept, "active"]]);
      expect(await k.brief(4)).toEqual(SILENT);
      k.store.byId.get(kept)!.date = "2026-12-27";
      expect((await k.brief(6)).changed.map((c: any) => [c.id, c.status])).toEqual([[kept, "changed"]]);
    });
  }

  it("two events a brief saw, joined and then cancelled: told once", async () => {
    const k = await calendar();
    const stay = k.put("chat:family", STAY, -1), booking = k.put("email:mail", BOOKING, -1);
    await k.brief(0);
    k.store.join(booking, stay);
    k.put("email:mail", { ...BOOKING, status: "cancelled" }, 1);
    expect((await k.brief(2)).changed).toEqual([{ id: booking, title: BOOKING.title, date: BOOKING.date, status: "cancelled" }]);
    expect(await k.brief(4)).toEqual(SILENT);
  });

  it("one told as cancelled and joined after that is told once as on again, by the kept event", async () => {
    const k = await seenStay();
    k.put("chat:family", { ...STAY, status: "cancelled" }, 1);
    expect((await k.brief(2)).changed.map((c: any) => c.status)).toEqual(["cancelled"]);
    const booking = k.put("email:mail", { ...BOOKING, status: "cancelled" }, 3);
    k.store.join(booking, k.stay);
    expect(await k.brief(4)).toEqual(SILENT);
    k.put("email:mail", { ...BOOKING, status: "booked" }, 5);
    expect(await k.brief(6)).toEqual({ changed: [{ id: booking, title: BOOKING.title, date: BOOKING.date, status: "on_again" }], news: [] });
    expect(await k.brief(8)).toEqual(SILENT);
  });

  it("one a brief saw, joined and then cancelled, is told as cancelled, then once as on again", async () => {
    const k = await seenStay();
    const booking = k.put("email:mail", BOOKING, 1);
    k.store.join(booking, k.stay);
    k.put("email:mail", { ...BOOKING, status: "cancelled" }, 1);
    expect((await k.brief(2)).changed.map((c: any) => [c.id, c.status])).toEqual([[booking, "cancelled"]]);
    k.put("email:mail", { ...BOOKING, status: "booked" }, 3);
    expect((await k.brief(4)).changed.map((c: any) => [c.id, c.status])).toEqual([[booking, "on_again"]]);
    expect(await k.brief(6)).toEqual(SILENT);
  });

  for (const [what, bookedAt] of [["a new booking that then moved", 1], ["an older private booking on other days", -50]] as const) {
    it(`one a brief saw, joined into ${what}: told as moved from the days the family knows`, async () => {
      const k = await calendar();
      const stay = k.put("chat:family", STAY, -1);
      await k.brief(0);
      const booking = k.put("email:mail", { ...BOOKING, date: "2026-12-27", endDate: "2026-12-29" }, bookedAt);
      k.store.join(booking, stay);
      expect(await k.brief(2)).toEqual({ news: [], changed: [{ id: booking, title: BOOKING.title, date: "2026-12-27", status: "changed",
        moved: { was: { date: "2026-12-26", end_date: "2026-12-28" }, now: { date: "2026-12-27", end_date: "2026-12-29" } } }] });
      expect(await k.brief(4)).toEqual(SILENT);
    });
  }

  it("one a brief saw, joined into a booking at another time: told as a new time; a first time is silent", async () => {
    for (const [startTime, changes] of [["07:10", 1], [undefined, 0]] as const) {
      const k = await seenStay({ title: "Delhi flight", date: "2026-12-03", ...(startTime ? { startTime } : {}) });
      const booking = k.put("email:mail", { title: "Flight to Delhi", date: "2026-12-03", startTime: "09:45", endTime: "12:30" }, 1);
      k.store.join(booking, k.stay);
      const { changed } = await k.brief(2);
      expect(changed.length).toBe(changes);
      if (changes) expect(changed[0].new_time).toEqual({ was: { start_time: "07:10", end_time: null }, now: { start_time: "09:45", end_time: "12:30" } });
    }
  });

  it("a group event new since the last brief, joined into an older private booking, is new once", async () => {
    const k = await calendar();
    await k.brief(0);
    const stay = k.put("chat:family", STAY, 1), booking = k.put("email:mail", BOOKING, -50);
    k.store.join(booking, stay);
    expect(await k.brief(2)).toEqual({ changed: [], news: [booking] });
    expect(await k.brief(4)).toEqual(SILENT);
  });

  it("an old event no brief saw, with nothing new about it, is not news", async () => {
    const k = await calendar();
    await k.brief(0);
    k.put("email:mail", BOOKING, -50);
    expect(await k.brief(2)).toEqual(SILENT);
  });

  for (const keep of ["family", "booking"] as const) {
    it(`a passenger named in full on the booking is the same person, the ${keep}'s copy kept; one really taken off is told`, async () => {
      const flight = { title: "Delhi flight", date: "2026-12-03" };
      const k = await seenStay({ ...flight, people: ["Imran", "Zoya"] });
      const booking = k.put("email:mail", { ...flight, people: ["Imran Khan", "Zoya Khan"] }, 1);
      const [kept, gone] = keep === "family" ? [k.stay, booking] : [booking, k.stay];
      k.store.join(kept, gone);
      expect(await k.brief(2)).toEqual(SILENT);                      // both spellings are there until Flock knows who they are
      k.store.settleNames(kept, { Imran: "Imran Khan", Zoya: "Zoya Khan" });
      expect(k.store.byId.get(kept)!.people).toEqual(["Imran Khan", "Zoya Khan"]);
      expect(await k.brief(3)).toEqual(SILENT);
      k.store.byId.get(kept)!.people = ["Imran"];
      expect((await k.brief(4)).changed.map((c: any) => c.people_off)).toEqual([["Zoya Khan"]]);
    });
  }

  for (const late of ["first", "second"] as const) {
    it(`two a brief saw on different days, joined into one: the one on its day speaks for it, the ${late} answered last`, async () => {
      const k = await calendar();
      const first = k.put("chat:family", { title: "Coorg stay", date: "2026-12-26" }, -1), second = k.put("whatsapp:x", { title: "Coorg", date: "2026-12-27" }, -1);
      await k.brief(0);
      const booking = k.put("email:mail", { title: "Coorg Hills", date: "2026-12-27" }, -50);
      k.store.join(booking, first);
      k.store.join(booking, second);
      const api = k.store.events as any, get = api.get, slow = late === "first" ? first : second;
      api.get = async (id: string) => { if (id === slow) await Bun.sleep(10); return get(id); };
      expect(await k.brief(2)).toEqual(SILENT);
    });
  }

  it("Flock not answering for one of them fails the brief, and the next one says it all, once", async () => {
    const k = await seenStay();
    const booking = k.put("email:mail", { ...BOOKING, date: "2026-12-27", endDate: "2026-12-29" }, -50);
    k.store.join(booking, k.stay);
    const api = k.store.events as any, get = api.get;
    api.get = async (id: string) => (id === k.stay ? { ok: false, code: "unavailable", message: "down" } : get(id));
    expect(await k.op("brief", { kind: "evening" })).toMatchObject({ code: "APP_UNAVAILABLE", status: 503 });
    api.get = get;
    const b = await k.brief(4);
    expect([b.changed.map((c: any) => [c.id, !!c.moved]), b.news]).toEqual([[[booking, true]], []]);
    expect(await k.brief(6)).toEqual(SILENT);
  });

  it("Flock not answering for an older event fails the brief too: one that is new is not lost", async () => {
    const k = await calendar();
    await k.brief(0);
    const stay = k.put("chat:family", STAY, 1), booking = k.put("email:mail", BOOKING, -50);
    k.store.join(booking, stay);
    const api = k.store.events as any, get = api.get;
    api.get = async () => ({ ok: false, code: "unavailable", message: "down" });
    expect(await k.op("brief", { kind: "evening" })).toMatchObject({ status: 503 });
    api.get = get;
    expect((await k.brief(4)).news).toEqual([booking]);
  });

  it("a class told as ending, joined into the same class with no end, is told once as going on", async () => {
    const CLASS = { title: "Guitar class", date: "2026-11-07", repeat: "weekly" };
    const k = await seenStay(CLASS);
    k.store.byId.get(k.stay)!.repeatUntil = "2026-12-26";
    expect((await k.brief(2)).changed.map((c: any) => c.ends_on)).toEqual(["2026-12-26"]);
    const booking = k.put("email:mail", CLASS, 3);
    k.store.join(booking, k.stay);
    expect((await k.brief(4)).changed.map((c: any) => [c.id, c.goes_on])).toEqual([[booking, { until: null }]]);
    expect(await k.brief(6)).toEqual(SILENT);
  });

  it("a class told as ending, joined into one seen with no end that now ends later, is told once as going on", async () => {
    const CLASS = { title: "Guitar class", date: "2026-11-07", repeat: "weekly" };
    const k = await seenStay(CLASS);
    const other = k.put("email:mail", CLASS, 1);
    k.store.byId.get(k.stay)!.repeatUntil = "2026-12-26";
    await k.brief(2);
    k.store.join(other, k.stay);
    k.store.byId.get(other)!.repeatUntil = "2027-03-27";
    const { changed } = await k.op("brief", { kind: "evening" });
    expect(changed.map((c: any) => [c.id, c.goes_on, c.ends_on])).toEqual([[other, { until: "2027-03-27" }, undefined]]);
  });

  it("a time no longer known, as when a trip's stay was cancelled, is not told as another time", async () => {
    const k = await seenStay({ title: "Coorg trip", date: "2026-12-26", startTime: "14:00" });
    k.store.byId.get(k.stay)!.startTime = null;
    expect(await k.brief(2)).toEqual(SILENT);
  });

  it("one of two people whose names start alike, taken off, is told", async () => {
    const k = await seenStay({ title: "Delhi flight", date: "2026-12-03", people: ["Imran", "Imran Khan"] });
    k.store.byId.get(k.stay)!.people = ["Imran Khan"];
    expect((await k.brief(2)).changed.map((c: any) => c.people_off)).toEqual([["Imran"]]);
  });

  it("an event joined twice between two briefs is followed to the one kept", async () => {
    const k = await seenStay();
    const second = k.put("whatsapp:x", STAY, 1), booking = k.put("email:mail", BOOKING, 1);
    k.store.join(second, k.stay);
    k.store.join(booking, second);
    expect(await k.brief(2)).toEqual(SILENT);
  });

  it("an event that left the group is not told, and an unrelated new one on its day is", async () => {
    const k = await seenStay({ title: "Surprise dinner", date: "2026-12-05" });
    k.store.byId.delete(k.stay);
    const sports = k.put("email:mail", { title: "Sports day", date: "2026-12-05" }, 1);
    expect(await k.brief(2)).toEqual({ changed: [], news: [sports] });
    expect(await k.brief(4)).toEqual(SILENT);
  });

  it("what a brief before 4.4.6 kept (the day alone) moves to the kept event too, and tells nothing it cannot know", async () => {
    const k = await seenStay();
    k.kit.sqlite.run("UPDATE fc_meta SET value = ? WHERE key = 'brief_seen'", [JSON.stringify({ [k.stay]: STAY.date })]);
    const booking = k.put("email:mail", { ...BOOKING, startTime: "14:00" }, 1);
    k.store.join(booking, k.stay);
    expect(await k.brief(2)).toEqual(SILENT);
  });
});

describe("the brief's cancelled line", () => {
  /** Two events, a morning brief that saw them (unless `unseen`), then the mail calls off the one on `date`. */
  async function calledOff(date: string, opts: { unseen?: boolean; includeCancelled?: boolean } = {}) {
    let now = NOW();
    const store = fakeStore(opts);
    const k = await boot({ now: () => now, store });
    store.as("trip:tp", { ref: "b1", kind: "train", title: "Train to Varkala", date: "2026-11-25" });
    if (opts.unseen) await k.op("brief", { kind: "morning" });
    const { id } = (store.as("email:mail", { ref: "m1", title: "Villa stay", date }) as any).data;
    if (!opts.unseen) await k.op("brief", { kind: "morning" });
    store.as("email:mail", { ref: "m1", title: "Villa stay", date, status: "cancelled" });
    return Object.assign(k, { store, id, line: { id, title: "Villa stay", date, status: "cancelled" }, clock: (d: Date) => { now = d; } });
  }

  for (const [what, date] of [["today", "2026-11-22"], ["the brief's own day", "2026-11-23"], ["another day", "2026-12-04"]] as const) {
    it(`one on ${what} is told in the next brief, in changed only, and never again, its own day's brief included`, async () => {
      const k = await calledOff(date);
      const b = await k.op("brief", { kind: "evening" });
      expect(b.changed).toEqual([k.line]);
      expect(b.events).toEqual([]);
      const [y, m, d] = date.split("-").map(Number);
      for (const at of [new Date(2026, 10, 22, 21, 30), new Date(y!, m! - 1, d!, 22, 0)]) {
        k.clock(at);
        const later = await k.op("brief", { kind: "morning" });
        expect([later.changed, later.events.map((e: any) => e.title)]).toEqual([[], []]);
      }
    });
  }

  it("one whose day is over by the next brief is told too", async () => {
    const k = await calledOff("2026-11-22");
    k.clock(new Date(2026, 10, 23, 8, 0));
    expect((await k.op("brief", { kind: "morning" })).changed).toEqual([k.line]);
  });

  it("one told as cancelled and on again is told once as on again; cancelled again, it is told again", async () => {
    const k = await calledOff("2026-12-04");
    const told = async () => (await k.op("brief", { kind: "evening" })).changed;
    const say = (status: "booked" | "cancelled") => k.store.as("email:mail", { ref: "m1", title: "Villa stay", date: "2026-12-04", status });
    expect(await told()).toEqual([k.line]);
    expect(await told()).toEqual([]);
    say("booked");
    expect(await told()).toEqual([{ ...k.line, status: "on_again" }]);
    expect(await told()).toEqual([]);
    say("cancelled");
    expect(await told()).toEqual([k.line]);
  });

  for (const [what, item] of [
    ["a series that began before today", { date: "2026-11-03", repeat: "weekly" }],
    ["a stay already under way", { date: "2026-11-20", endDate: "2026-11-28" }],
  ] as const) {
    it(`${what}, told as cancelled, is told as on again, also a brief later`, async () => {
      const store = fakeStore(), k = await boot({ now: NOW, store });
      const put = (status?: "booked" | "cancelled") => (store.as("email:mail", { ref: "m1", title: "Chess class", ...item, ...(status ? { status } : {}) }) as any).data.id;
      const told = async () => (await k.op("brief", { kind: "evening" })).changed.map((c: any) => [c.id, c.status]);
      const id = put();
      await told();
      put("cancelled");
      expect(await told()).toEqual([[id, "cancelled"]]);
      expect(await told()).toEqual([]);
      put("booked");
      expect(await told()).toEqual([[id, "on_again"]]);
      expect(await told()).toEqual([]);
    });
  }

  it("one cancelled and on again between two briefs is not told: nobody heard it was off", async () => {
    const k = await calledOff("2026-12-04");
    k.store.as("email:mail", { ref: "m1", title: "Villa stay", date: "2026-12-04", status: "booked" });
    expect((await k.op("brief", { kind: "evening" })).changed).toEqual([]);
  });

  it("one no brief ever saw is not told, on its day or before", async () => {
    const k = await calledOff("2026-11-23", { unseen: true });
    const b = await k.op("brief", { kind: "evening" });
    expect([b.changed, b.events]).toEqual([[], []]);
  });

  it("an event simply over is not told as cancelled", async () => {
    const k = await calledOff("2026-12-04");
    await k.op("brief", { kind: "evening" });
    k.clock(new Date(2026, 10, 27, 8, 0));
    expect((await k.op("brief", { kind: "morning" })).changed).toEqual([]);
  });

  it("Flock not answering for one fails the brief as a whole, and it is told in the next", async () => {
    const k = await calledOff("2026-12-04");
    const api = k.store.events as any, get = api.get;
    api.get = async (id: string) => (id === k.id ? { ok: false, code: "unavailable", message: "down" } : get(id));
    expect(await k.op("brief", { kind: "evening" })).toMatchObject({ code: "APP_UNAVAILABLE", status: 503 });
    api.get = get;
    expect((await k.op("brief", { kind: "evening" })).changed).toEqual([k.line]);
  });
});

describe("a brief that only looks (peek)", () => {
  it("gives what the brief would and marks nothing as told: a cancelled event is still told by the next real one", async () => {
    const k = await start();
    await k.op("brief", { kind: "evening" });
    k.store.as("email:mail", { ref: "m1", title: "School trip", date: "2026-11-22", status: "cancelled" });
    k.store.as("email:mail", { ref: "m2", title: "Annual Day", date: "2026-12-12", label: "Shiva's email" });
    const looked = await k.op("brief", { kind: "evening", peek: true });
    expect(looked.changed).toMatchObject([{ title: "School trip", status: "cancelled" }]);
    expect(await k.op("brief", { kind: "evening", peek: true })).toEqual(looked);
    expect(await k.op("brief", { kind: "evening" })).toEqual(looked);
    expect((await k.op("brief", { kind: "evening" })).changed).toEqual([]);
  });

  it("peek is true or false", async () => {
    expect((await (await start()).op("brief", { kind: "evening", peek: "yes" })).code).toBe("APP_REFUSED");
  });

  it("names its day, so its answer differs on every day", async () => {
    expect((await (await start()).op("brief", { kind: "evening", peek: true })).day).toBe("2026-11-23");
  });
});
