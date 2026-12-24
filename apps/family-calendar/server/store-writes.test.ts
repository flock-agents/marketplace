// Family Calendar 4.0 writes through Flock's event store: the add and edit forms, add_events and import_events put events as
// the app's own source (typed:<appId>), the store merges by booking ref, and the old events table is no longer written.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot, fakeStore } from "./testkit";

const NOW = () => new Date(2026, 11, 8, 10, 0);

it("the manifest declares events: true, so Flock lets the app write the store", () => {
  expect(JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8")).events).toBe(true);
});

describe("the forms write through the store", () => {
  it("Add puts a typed event, Save changes it under the same ref, Delete cancels it and Undo brings it back", async () => {
    const store = fakeStore({ people: ["tester"] });
    const k = await boot({ now: NOW, store });
    expect((await k.owner("GET", "/api/events/mode")).body).toEqual({ mode: "store" });
    const add = await k.owner("POST", "/api/events/form", { title: "Dentist", date: "2026-12-11", start_time: "4:30 pm", who: "Aarav", reminder_minutes: 30 });
    expect(add.status).toBe(200);
    const id = add.body.id as string;
    expect(store.puts).toHaveLength(1);
    expect(store.puts[0].source).toBe("typed:t");
    expect(store.puts[0].item).toMatchObject({ title: "Dentist", date: "2026-12-11", startTime: "16:30", people: ["Aarav"], reminderMinutes: 30, kind: "event", repeat: "none" });
    expect(store.puts[0].item.ref).toStartWith("form:");
    // Nothing in the app's own table.
    expect(k.rows("events")).toHaveLength(0);

    const edit = await k.owner("PATCH", `/api/events/form/${id}`, { title: "Dentist", date: "2026-12-12", start_time: "17:00", who: "Aarav", reminder_minutes: null });
    expect(edit.status).toBe(200);
    expect(store.puts[1].item.ref).toBe(store.puts[0].item.ref);
    expect(store.byId.get(id)).toMatchObject({ date: "2026-12-12", startTime: "17:00", reminderMinutes: null });

    const del = await k.owner("DELETE", `/api/events/form/${id}`);
    expect(del.body).toMatchObject({ ok: true, result: "cancelled" });
    expect(store.byId.get(id)!.status).toBe("cancelled");
    const back = await k.owner("POST", `/api/events/form/${id}/restore`);
    expect(back.status).toBe(200);
    expect(store.byId.get(id)!.status).toBe("active");
  });

  it("the form's add says who typed it (byPerson), and its edit says who and which event (byPerson + eventId)", async () => {
    const store = fakeStore({ people: ["u-meera"] });
    const k = await boot({ now: NOW, store });
    const add = await k.viewer("user:u-meera", "member", "POST", "/api/events/form", { title: "Dentist", date: "2026-12-11", start_time: "16:30" });
    expect(add.status).toBe(200);
    const id = add.body.id as string;
    expect(store.puts[0].opts).toEqual({ byPerson: "u-meera" });
    const edit = await k.viewer("user:u-meera", "member", "PATCH", `/api/events/form/${id}`, { title: "Dentist", date: "2026-12-12", start_time: "17:00" });
    expect(edit.status).toBe(200);
    expect(store.puts[1].opts).toEqual({ byPerson: "u-meera", eventId: id });
    expect(store.byId.get(id)).toMatchObject({ date: "2026-12-12", startTime: "17:00" });
  });

  it("the owner's add and edit name them by their sign-in name (Flock reads it as their person id)", async () => {
    const store = fakeStore({ people: ["owner-name"] });
    const k = await boot({ now: NOW, store });
    const id = (await k.viewer("owner-name", "owner", "POST", "/api/events/form", { title: "Swim", date: "2026-12-11" })).body.id as string;
    expect(store.puts[0].opts).toEqual({ byPerson: "owner-name" });
    expect((await k.viewer("owner-name", "owner", "PATCH", `/api/events/form/${id}`, { title: "Swim", date: "2026-12-13" })).status).toBe(200);
    expect(store.puts[1].opts).toEqual({ byPerson: "owner-name", eventId: id });
  });

  it("an older Flock that knows no put options still takes the form's add and edit", async () => {
    const store = fakeStore({ putOptions: false, people: ["u-meera"] });
    const k = await boot({ now: NOW, store });
    const add = await k.viewer("user:u-meera", "member", "POST", "/api/events/form", { title: "Dentist", date: "2026-12-11" });
    expect(add.status).toBe(200);
    const id = add.body.id as string;
    const edit = await k.viewer("user:u-meera", "member", "PATCH", `/api/events/form/${id}`, { title: "Dentist", date: "2026-12-14" });
    expect(edit.status).toBe(200);
    expect(store.byId.get(id)!.date).toBe("2026-12-14");
    // Each tried with the options first, then sent again without them.
    expect(store.puts.map((p) => p.opts ?? null)).toEqual([{ byPerson: "u-meera" }, null, { byPerson: "u-meera", eventId: id }, null]);
  });

  it("a person Flock does not place in the group: adding is still kept as the app's own; edit, delete and restore are refused with no fallback call", async () => {
    const store = fakeStore({ people: ["u-meera"] });
    const k = await boot({ now: NOW, store });
    const add = await k.viewer("user:u-guest", "member", "POST", "/api/events/form", { title: "Dentist", date: "2026-12-11" });
    expect(add.status).toBe(200);
    const id = add.body.id as string;
    expect(store.puts.map((p) => p.opts ?? null)).toEqual([{ byPerson: "u-guest" }, null]);
    const before = store.puts.length + store.cancels.length;
    const msg = "Only the Group Calendar's form writes a person's change, and only for a person of its group";
    const edit = await k.viewer("user:u-guest", "member", "PATCH", `/api/events/form/${id}`, { title: "Dentist", date: "2026-12-15" });
    expect(edit.status).toBe(403); expect(edit.body.reason).toBe(msg);
    expect((await k.viewer("user:u-guest", "member", "DELETE", `/api/events/form/${id}`)).status).toBe(403);
    expect((await k.viewer("user:u-guest", "member", "POST", `/api/events/form/${id}/restore`)).status).toBe(403);
    expect(store.puts.length + store.cancels.length - before).toBe(3);   // one refused call each, never a plain retry
    expect(store.byId.get(id)).toMatchObject({ date: "2026-12-11", status: "active" });
  });

  it("the owner's sign-in name that Flock does not place: adding is kept, a later edit is refused", async () => {
    const store = fakeStore({ people: ["u-meera"] });
    const k = await boot({ now: NOW, store });
    const id = (await k.viewer("owner-name", "owner", "POST", "/api/events/form", { title: "Swim", date: "2026-12-11" })).body.id as string;
    expect((await k.viewer("owner-name", "owner", "PATCH", `/api/events/form/${id}`, { title: "Swim", date: "2026-12-13" })).status).toBe(403);
    expect(store.byId.get(id)!.date).toBe("2026-12-11");
  });

  it("a reworded admins-only refusal is still refused (judged by its code), with no fallback call", async () => {
    const store = fakeStore({ people: ["u-meera", "u-admin"], admins: ["u-admin"], adminsMessage: "Admins only, sorry." });
    const k = await boot({ now: NOW, store });
    const id = (await k.viewer("user:u-admin", "admin", "POST", "/api/events/form", { title: "Dentist", date: "2026-12-11" })).body.id as string;
    const before = store.puts.length;
    const edit = await k.viewer("user:u-meera", "member", "PATCH", `/api/events/form/${id}`, { title: "Dentist", date: "2026-12-15" });
    expect(edit.status).toBe(403); expect(edit.body.reason).toBe("Admins only, sorry.");
    const del = await k.viewer("user:u-meera", "member", "DELETE", `/api/events/form/${id}`);
    expect(del.status).toBe(403);
    expect(store.puts.length - before).toBe(1);
    expect(store.cancels.length).toBe(1);
    expect(store.byId.get(id)).toMatchObject({ date: "2026-12-11", status: "active" });
  });

  it("writes that are not a person typing never say a person: import_events and add_events", async () => {
    const store = fakeStore({ people: ["u-meera"] });
    const k = await boot({ now: NOW, store });
    await k.op("import_events", { source: "email:p1", items: [{ ref: "m1", title: "Flight to Goa", date: "2026-12-20" }, { ref: "m2", title: "Gone", date: "2026-12-21", cancelled: true }] });
    await k.op("import_events", { source: "trip:planner", items: [{ ref: "t1", title: "Stay in Goa", date: "2026-12-20", end_date: "2026-12-22" }] });
    await k.op("add_events", { events: [{ title: "Swim", date: "2026-12-10" }] });
    expect(store.puts.length).toBeGreaterThanOrEqual(4);
    for (const p of store.puts) expect(p.opts).toBeUndefined();
  });

  it("a bad form is refused with its field errors and nothing is put", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    const r = await k.owner("POST", "/api/events/form", { title: "", date: "2026-12-11", start_time: "25:99" });
    expect(r.status).toBe(400);
    expect(r.body.errors).toMatchObject({ title: "Required", start_time: expect.any(String) });
    expect(store.puts).toHaveLength(0);
  });

  it("an event another source wrote cannot be changed from the form, and the form says where it came from", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    const mail = store.as("email:mailapp", { ref: "PNR1", title: "Train to Varkala", date: "2026-12-25", label: "Shiva's email" });
    const id = (mail as any).data.id;
    const r = await k.owner("PATCH", `/api/events/form/${id}`, { title: "Train", date: "2026-12-26" });
    expect(r.status).toBe(409);
    expect(r.body.reason).toContain("Shiva's email");
    expect((await k.owner("DELETE", `/api/events/form/${id}`)).status).toBe(409);
    expect(store.byId.get(id)!.date).toBe("2026-12-25");
  });

  it("the kit's own routes may no longer write the events table", async () => {
    const k = await boot({ now: NOW, store: fakeStore() });
    const r = await k.owner("POST", "/api/_data/events", { title: "Swim", date: "2026-12-10" });
    expect(r.status).toBe(409);
    expect(k.rows("events")).toHaveLength(0);
    // Members are still the app's own.
    expect((await k.owner("POST", "/api/_data/members", { name: "Aarav", colour: "info" })).status).toBeLessThan(300);
  });
});

describe("add_events writes through the store", () => {
  it("puts each event as the app's own, makes the members here, and a call sent again changes what is there", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    const call = { events: [{ title: "Swimming", who: ["Aarav", "Diya"], weekdays: ["Tue"], start_time: "17:00", end_time: "18:00" }, { title: "Dentist", who: "Aarav", date: "2026-12-11", start_time: "16:30" }] };
    const r = await k.op("add_events", call);
    expect(r.added).toBe(2);
    expect(r.members_added).toEqual(["Aarav", "Diya"]);
    expect(k.rows("members").map((m) => m.name)).toEqual(["Aarav", "Diya"]);
    expect(k.rows("events")).toHaveLength(0);
    expect(store.puts.map((p) => p.source)).toEqual(["typed:t", "typed:t"]);
    const swim = store.live().find((e) => e.title === "Swimming")!;
    expect(swim).toMatchObject({ repeat: "weekly", date: "2026-12-08", people: ["Aarav", "Diya"], startTime: "17:00", reminderMinutes: null });
    // A one-off timed event takes the store's 30-minute default; the answer says so.
    expect(store.live().find((e) => e.title === "Dentist")!.reminderMinutes).toBe(30);
    expect(r.events.find((e: any) => e.title === "Dentist").reminder_minutes).toBe(30);

    const again = await k.op("add_events", { events: [{ title: "Swimming", who: "Aarav", weekdays: ["Tue"], start_time: "17:00", end_time: "18:30" }] });
    expect(again).toMatchObject({ added: 0, updated: 1 });
    expect(store.live()).toHaveLength(2);
    expect(store.live().find((e) => e.title === "Swimming")).toMatchObject({ endTime: "18:30", people: ["Aarav", "Diya"] });
  });

  it("a refusal still writes nothing", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    const r = await k.op("add_events", { events: [{ title: "Swim", weekdays: ["Tue"] }, { title: "Bad", date: "2026-13-01" }] });
    expect(r.code).toBe("APP_REFUSED");
    expect(store.puts).toHaveLength(0);
  });
});

describe("a person's own event that Flock joined into another source's", () => {
  const STAY = { title: "Coorg stay", date: "2026-12-26" };
  /** An event this app wrote, joined into the booking a mail brought. */
  async function joined(write: "form" | "add") {
    const store = fakeStore({ people: ["tester"] }), k = await boot({ now: NOW, store });
    const own = write === "form" ? (await k.owner("POST", "/api/events/form", STAY)).body.id : (await k.op("add_events", { events: [{ ...STAY }] })).events[0].id;
    const booking = (store.as("email:mail", { ref: "b", ...STAY, location: "Coorg Hills" }) as any).data.id as string;
    store.join(booking, own);
    return Object.assign(k, { store, own, booking });
  }

  it("is still theirs to change, delete and restore on the page, by the id it has now or the one it had", async () => {
    const k = await joined("form");
    // The booking's id first: the app learns the join from the event's own sources. The gone id answers the same event.
    for (const [id, date] of [[k.booking, "2026-12-27"], [k.own, "2026-12-28"]]) {
      expect((await k.owner("PATCH", `/api/events/form/${id}`, { ...STAY, date })).body).toEqual({ ok: true, id: k.booking });
      expect(k.store.live().map((e) => [e.id, e.date])).toEqual([[k.booking, date]]);
    }
    expect((await k.owner("DELETE", `/api/events/form/${k.booking}`)).body).toEqual({ ok: true, result: "cancelled" });
    expect((await k.owner("POST", `/api/events/form/${k.booking}/restore`)).status).toBe(200);
    expect(k.store.live().length).toBe(1);
  });

  it("add_events sent again changes it, as before the join", async () => {
    const k = await joined("add");
    const r = await k.op("add_events", { events: [{ ...STAY, notes: "Take the red bag" }] });
    expect([r.added, r.updated, r.events[0].id]).toEqual([0, 1, k.booking]);
    expect(k.store.live().map((e) => [e.id, e.notes])).toEqual([[k.booking, "Take the red bag"]]);
  });
});

describe("import_events writes through the store", () => {
  it("each item is put under its source's ref, with its booking refs, only the fields it gives, and a re-send updates it", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    const r = await k.op("import_events", { source: "email:p1", label: "Shiva's email", items: [
      { ref: "m1", match: ["6E512"], title: "Flight to Goa", date: "2026-12-20", start_time: "06:10", who: "Aarav", changed_at: "2026-12-01T09:00:00+05:30", travellers: ["Aarav R"] },
      { ref: "m2", title: "School trip", date: "2026-12-15", kind: "deadline", todos: [{ title: "Sign the form", due: "2026-12-12" }] },
    ] });
    expect(r.results.map((x: any) => x.result)).toEqual(["added", "added"]);
    expect(r.members_added).toEqual(["Aarav"]);
    const flight = store.puts[0].item;
    expect(store.puts[0].source).toBe("typed:t");
    expect(flight).toMatchObject({ ref: "email:p1:m1", refs: ["6E512"], title: "Flight to Goa", startTime: "06:10", people: ["Aarav"], label: "Shiva's email",
      details: { travellers: ["Aarav R"] }, sourceAt: new Date("2026-12-01T09:00:00+05:30").toISOString() });
    // Left out, never sent: the store keeps what another source said.
    // An item's own ref is its source's ref, never a booking reference: one with no match sends no refs at all.
    expect("refs" in store.puts[1].item).toBe(false);
    expect("location" in flight).toBe(false);
    expect("reminderMinutes" in flight).toBe(false);
    expect(store.puts[1].item.kind).toBe("deadline");
    // The source's own to-do: a Home to-do the app files, then the store's step that takes it over.
    const tripId = r.results[1].id;
    expect(k.tasks.published.map((t) => t.sourceRef)).toEqual([`event:${tripId}:sign-the-form`]);
    expect(store.adopted).toEqual([{ eventId: tripId, steps: [{ key: "sign-the-form", kind: "other", title: "Sign the form", due_date: "2026-12-12", status: "open", todo: { source_ref: `event:${tripId}:sign-the-form` } }] }]);
    expect(k.rows("events")).toHaveLength(0);
    expect(k.rows("todos")).toHaveLength(0);

    const again = await k.op("import_events", { source: "email:p1", items: [{ ref: "m1", title: "Flight to Goa", date: "2026-12-20", start_time: "07:00" }] });
    expect(again.results[0]).toMatchObject({ result: "updated", id: r.results[0].id });
    expect(store.byId.get(r.results[0].id)!.startTime).toBe("07:00");
    // The to-do is filed once: a re-send leaves the step there as it is.
    await k.op("import_events", { source: "email:p1", items: [{ ref: "m2", title: "School trip", date: "2026-12-15", todos: [{ title: "Sign the form", due: "2026-12-13" }] }] });
    expect(k.tasks.published).toHaveLength(1);
  });

  it("a booking another source holds is joined by its reference: merged", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    const trip = (store.as("trip:tp", { ref: "b1", title: "Train 06555", date: "2026-12-25", refs: ["4560634299"] }) as any).data.id;
    // The booking reference is given as such (match); the item's own ref is only its source's id for it.
    const r = await k.op("import_events", { source: "email:p1", items: [{ ref: "m7", match: ["4560634299"], title: "Train to Varkala", date: "2026-12-25", start_time: "21:15" }] });
    expect(r.results[0]).toMatchObject({ result: "merged", id: trip });
    expect(store.live()).toHaveLength(1);
    expect(store.puts.at(-1)!.item.refs).toEqual(["4560634299"]);
    // A re-send finds it by its own ref, with no booking reference at all.
    const again = await k.op("import_events", { source: "email:p1", items: [{ ref: "m7", title: "Train to Varkala", date: "2026-12-25", start_time: "21:30" }] });
    expect(again.results[0]).toMatchObject({ result: "updated", id: trip });
    expect(store.live()).toHaveLength(1);
  });

  it("a cancel finds the item by its own ref, or a booking by its reference; with nothing to join it is ignored", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    const r = await k.op("import_events", { source: "email:p1", items: [{ ref: "m1", match: ["PNR9"], title: "Flight", date: "2026-12-20" }] });
    const id = r.results[0].id;
    const c = await k.op("import_events", { source: "email:p1", items: [{ ref: "m1", title: "Flight", date: "2026-12-20", cancelled: true, changed_at: "2026-12-05T10:00:00Z" }] });
    expect(c.results[0]).toMatchObject({ result: "cancelled", id });
    expect(store.cancels[0]).toEqual({ ref: "email:p1:m1", sourceAt: "2026-12-05T10:00:00.000Z" });
    expect(store.byId.get(id)!.status).toBe("cancelled");

    const trip = (store.as("trip:tp", { ref: "b2", title: "Stay at Varkala", date: "2026-12-26", refs: ["HB77"] }) as any).data.id;
    const other = await k.op("import_events", { source: "email:p2", items: [{ ref: "x", match: ["HB77"], title: "Stay", date: "2026-12-26", cancelled: true }] });
    expect(other.results[0]).toMatchObject({ result: "cancelled", id: trip });
    const none = await k.op("import_events", { source: "email:p2", items: [{ ref: "y", title: "Party", date: "2026-12-27", cancelled: true }] });
    expect(none.results[0]).toMatchObject({ result: "ignored" });
    expect(store.live()).toHaveLength(0);
  });

  it("an item naming its store event (event_id, from Flock's delivery) updates that event: no second row, even with no ref to join by", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    // Flock recorded the party from a chat (no booking ref), then told the Butler its id.
    const party = (store.as("mail:p1", { ref: "chat-1", title: "Eva's birthday party", date: "2026-12-13" }) as any).data.id;
    const r = await k.op("import_events", { source: "flock-events", items: [{ ref: "chat-1", event_id: party, title: "Eva's birthday party", date: "2026-12-13", start_time: "16:00" }] });
    expect(r.results[0]).toMatchObject({ result: "updated", id: party });
    expect(store.puts.at(-1)!.opts).toEqual({ eventId: party });
    // Neither the item's own ref nor Flock's event id goes along as a booking reference.
    expect("refs" in store.puts.at(-1)!.item).toBe(false);
    expect(store.live()).toHaveLength(1);
    // A re-send finds it by its own ref now.
    const again = await k.op("import_events", { source: "flock-events", items: [{ ref: "chat-1", title: "Eva's birthday party", date: "2026-12-13", start_time: "16:30" }] });
    expect(again.results[0]).toMatchObject({ result: "updated", id: party });
    expect(store.live()).toHaveLength(1);
  });

  it("an event_id on another day's event, or one the store does not hold, is not used: the plain put, as before", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    const dentist = (store.as("mail:p1", { ref: "d1", title: "Dentist", date: "2026-12-11" }) as any).data.id;
    const wrong = await k.op("import_events", { source: "flock-events", items: [{ ref: "x1", event_id: dentist, title: "Swim class", date: "2026-12-14" }] });
    expect(wrong.results[0].result).toBe("added");
    expect(wrong.results[0].id).not.toBe(dentist);
    expect(store.byId.get(dentist)!.title).toBe("Dentist");
    expect(store.puts.at(-1)!.opts).toBeUndefined();
    const missing = await k.op("import_events", { source: "flock-events", items: [{ ref: "x2", event_id: "evx_gone", title: "Piano", date: "2026-12-15" }] });
    expect(missing.results[0].result).toBe("added");
    expect(store.puts.at(-1)!.opts).toBeUndefined();
  });

  it("a stay's event_id is taken on any day of its span", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    const stay = (store.as("mail:p1", { ref: "s1", title: "Taj stay", date: "2026-12-20", endDate: "2026-12-23" }) as any).data.id;
    const r = await k.op("import_events", { source: "flock-events", items: [{ ref: "s1", event_id: stay, title: "Taj stay", date: "2026-12-20", end_date: "2026-12-23" }] });
    expect(r.results[0]).toMatchObject({ result: "updated", id: stay });
  });

  it("an older Flock that takes no eventId still keeps the item, by the store's own rules", async () => {
    const store = fakeStore({ putOptions: false });
    const k = await boot({ now: NOW, store });
    const party = (store.as("mail:p1", { ref: "chat-1", title: "Party", date: "2026-12-13" }) as any).data.id;
    const r = await k.op("import_events", { source: "flock-events", items: [{ ref: "chat-1", event_id: party, title: "Party", date: "2026-12-13" }] });
    expect(["added", "updated", "merged"]).toContain(r.results[0].result);
    expect(store.puts.slice(-2).map((p) => p.opts ?? null)).toEqual([{ eventId: party }, null]);
  });

  it("an item with event_id and no ref is kept, the id standing as its ref, and a re-send finds it", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    const party = (store.as("mail:p1", { ref: "chat-1", title: "Eva's birthday party", date: "2026-12-19" }) as any).data.id;
    const r = await k.op("import_events", { source: "flock-events", items: [{ event_id: party, title: "Eva's birthday party", date: "2026-12-19" }] });
    expect(r.results[0]).toMatchObject({ ref: party, result: "updated", id: party });
    expect(store.puts.at(-1)!.item.ref).toBe(`flock-events:${party}`);
    const again = await k.op("import_events", { source: "flock-events", items: [{ event_id: party, title: "Eva's birthday party", date: "2026-12-19", start_time: "12:00" }] });
    expect(again.results[0]).toMatchObject({ result: "updated", id: party });
    expect(store.live()).toHaveLength(1);
    // Neither ref nor event_id: refused, as before.
    const none = await k.op("import_events", { source: "flock-events", items: [{ title: "Swim", date: "2026-12-21" }] });
    expect(none.results[0]).toMatchObject({ result: "refused" });
    expect(none.results[0].reason).toContain("ref is required");
  });

  it("an event_id that is not text is refused for its item", async () => {
    const k = await boot({ now: NOW, store: fakeStore() });
    const r = await k.op("import_events", { source: "flock-events", items: [{ ref: "a", event_id: 7, title: "A", date: "2026-12-20" }] });
    expect(r.results[0]).toMatchObject({ result: "refused" });
    expect(r.results[0].reason).toContain("event_id");
  });

  it("a refused store write is said for its item, and the others still go", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    const r = await k.op("import_events", { source: "email:p1", items: [{ ref: "m1", title: "A", date: "2026-12-20" }, { ref: "m2", title: "B", date: "not a date" }] });
    expect(r.results.map((x: any) => x.result)).toEqual(["added", "refused"]);
  });
});

describe("who deletes and restores (byPerson), and Flock's admins-only refusal", () => {
  it("the form's delete and restore send byPerson: a member by id, the owner by their sign-in name", async () => {
    const store = fakeStore({ people: ["u-meera", "owner-name"] });
    const k = await boot({ now: NOW, store });
    const id = (await k.viewer("user:u-meera", "member", "POST", "/api/events/form", { title: "Dentist", date: "2026-12-11" })).body.id as string;
    expect((await k.viewer("user:u-meera", "member", "DELETE", `/api/events/form/${id}`)).body).toMatchObject({ ok: true, result: "cancelled" });
    expect(store.cancels[0].byPerson).toBe("u-meera");
    expect((await k.viewer("owner-name", "owner", "POST", `/api/events/form/${id}/restore`)).status).toBe(200);
    expect(store.puts.at(-1)!.opts).toEqual({ byPerson: "owner-name" });
    expect(store.byId.get(id)!.status).toBe("active");
    await k.viewer("owner-name", "owner", "DELETE", `/api/events/form/${id}`);
    expect(store.cancels[1].byPerson).toBe("owner-name");
  });

  it("a non-admin's delete and restore are refused in Flock's words, and change nothing", async () => {
    const store = fakeStore({ people: ["u-meera", "u-admin"], admins: ["u-admin"] });
    const k = await boot({ now: NOW, store });
    const id = (await k.viewer("user:u-admin", "admin", "POST", "/api/events/form", { title: "Dentist", date: "2026-12-11" })).body.id as string;
    const del = await k.viewer("user:u-meera", "member", "DELETE", `/api/events/form/${id}`);
    expect(del.status).toBe(403);
    expect(del.body.reason).toBe("Only an admin of the group can change or delete its events.");
    expect(store.byId.get(id)!.status).toBe("active");
    expect((await k.viewer("user:u-admin", "admin", "DELETE", `/api/events/form/${id}`)).status).toBe(200);
    const back = await k.viewer("user:u-meera", "member", "POST", `/api/events/form/${id}/restore`);
    expect(back.status).toBe(403);
    expect(back.body.reason).toBe("Only an admin of the group can change or delete its events.");
    expect(store.byId.get(id)!.status).toBe("cancelled");
    expect((await k.viewer("user:u-admin", "admin", "POST", `/api/events/form/${id}/restore`)).status).toBe(200);
  });

  it("an older Flock that knows no byPerson still deletes and restores", async () => {
    const store = fakeStore({ putOptions: false, people: ["u-meera"] });
    const k = await boot({ now: NOW, store });
    const id = (await k.viewer("user:u-meera", "member", "POST", "/api/events/form", { title: "Dentist", date: "2026-12-11" })).body.id as string;
    expect((await k.viewer("user:u-meera", "member", "DELETE", `/api/events/form/${id}`)).status).toBe(200);
    expect((await k.viewer("user:u-meera", "member", "POST", `/api/events/form/${id}/restore`)).status).toBe(200);
    expect(store.byId.get(id)!.status).toBe("active");
  });

  it("the page asks for the viewer's role, and the event list carries skipDates and repeatUntil", async () => {
    const store = fakeStore({ people: ["u-meera", "tester"] });
    const k = await boot({ now: NOW, store });
    expect((await k.viewer("user:u-meera", "member", "GET", "/api/events/me")).body).toEqual({ role: "member" });
    const id = (await k.owner("POST", "/api/events/form", { title: "Swim", date: "2026-12-07", repeat: "weekly" })).body.id as string;
    store.byId.get(id)!.skipDates = ["2026-12-14"]; store.byId.get(id)!.repeatUntil = "2026-12-28";
    const listed = (await k.owner("GET", "/api/events/list?from=2026-12-07&to=2026-12-31")).body.rows.find((r: any) => r.id === id);
    expect(listed).toMatchObject({ skipDates: ["2026-12-14"], repeatUntil: "2026-12-28" });
  });
});

it("member edit through the API is refused, no put fallback", async () => {
  const store = fakeStore({ people: ["u-meera", "u-admin"], admins: ["u-admin"] });
  const k = await boot({ now: NOW, store });
  const id = (await k.viewer("user:u-admin", "admin", "POST", "/api/events/form", { title: "Dentist", date: "2026-12-11" })).body.id as string;
  const before = store.puts.length;
  const edit = await k.viewer("user:u-meera", "member", "PATCH", `/api/events/form/${id}`, { title: "Dentist", date: "2026-12-15" });
  expect(edit.status).toBe(403);
  expect(edit.body.reason).toBe("Only an admin of the group can change or delete its events.");
  expect(store.puts.length).toBe(before + 1);   // the one refused put, no plain retry
  expect(store.byId.get(id)!.date).toBe("2026-12-11");
  expect((await k.viewer("user:u-admin", "admin", "PATCH", `/api/events/form/${id}`, { title: "Dentist", date: "2026-12-15" })).status).toBe(200);
});

it("an add that Flock refuses as admins_only is not retried, and one by a person not of the group is still kept", async () => {
  const store = fakeStore({ people: ["u-meera", "u-admin"], admins: ["u-admin"] });
  const k = await boot({ now: NOW, store });
  await k.viewer("user:u-admin", "admin", "POST", "/api/events/form", { title: "Dentist", date: "2026-12-11" });
  // A put Flock would merge into the group's event and refuses for a non-admin: admins_only, so no plain retry.
  store.puts.length = 0;
  store.refuseNextAdd = true;
  const merged = await k.viewer("user:u-meera", "member", "POST", "/api/events/form", { title: "Dentist", date: "2026-12-11" });
  expect(merged.status).toBe(403);
  expect(merged.body.reason).toBe("Only an admin of the group can change or delete its events.");
  expect(store.puts).toHaveLength(1);
  // Not of the group: by_person_not_allowed, the add is kept as the app's own.
  const guest = await k.viewer("user:u-guest", "member", "POST", "/api/events/form", { title: "Swim", date: "2026-12-12" });
  expect(guest.status).toBe(200);
});
