// import_events as Flock's harvest calls it: items from a source become events, the same thing from two sources becomes one
// event with two source rows, a re-send changes nothing, a cancellation withdraws the event's to-dos, and one bad item is
// refused alone. The matching rules are the contract's (docs/specs/2026-11-22-family-calendar-3-contract.md), one test each.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";

// Sunday 22 Nov 2026, 10 am.
const NOW = () => new Date(2026, 10, 22, 10, 0);
const SHIVA = { source: "email:shiva", label: "Shiva's email" };
const ANKITA = { source: "email:ankita", label: "Ankita's email" };
const fee = { ref: "<m1@school>#school-fee-due", match: ["<m1@school>", "INV-2291"], kind: "deadline", title: "School fee due", date: "2026-12-10",
  start_time: "09:00", end_time: "10:00", who: "Agastya", location: "Greenwood High", notes: "Term 3, Rs 42,000",
  todos: [{ title: "Pay the school fee", due: "2026-12-10", show_from: "2026-12-03" }] };
const importOf = (k: Awaited<ReturnType<typeof boot>>, from: { source: string; label: string }, ...items: object[]) => k.op("import_events", { ...from, items });
const ms = (date: string) => new Date(`${date}T00:00:00`).getTime();

describe("import_events: a new item", () => {
  it("becomes an imported event with its source, its member and its to-do on the family's list", async () => {
    const k = await boot({ now: NOW });
    const r = await importOf(k, SHIVA, fee);
    expect(r.error).toBeUndefined();
    const [e] = k.rows("events");
    expect(r).toEqual({ results: [{ ref: fee.ref, id: e.id, result: "added" }], members_added: ["Agastya"] });
    expect(e).toMatchObject({ title: "School fee due", date: "2026-12-10", start_time: "09:00", end_time: "10:00", who: "Agastya", location: "Greenwood High",
      notes: "Term 3, Rs 42,000", kind: "deadline", status: "active", added_by: null, imported: 1, planned_at: null, plan_basis: null, repeat: "none",
      reminder_minutes: 30 });   // a timed import is nudged half an hour before
    const [s] = k.rows("event_sources");
    expect(s).toMatchObject({ event_id: e.id, source: "email:shiva", ref: fee.ref, label: "Shiva's email", first_seen_at: NOW().getTime(), last_seen_at: NOW().getTime() });
    expect(JSON.parse(s.match)).toEqual(["<m1@school>", "INV-2291"]);
    expect(k.rows("todos").map((t) => [t.event_id, t.key, t.title, t.due, t.show_from, t.status])).toEqual([[e.id, "pay-the-school-fee", "Pay the school fee", "2026-12-10", "2026-12-03", "open"]]);
    expect(k.tasks.published).toHaveLength(1);
    expect(k.tasks.published[0]).toMatchObject({ sourceRef: `event:${e.id}:pay-the-school-fee`, title: "Pay the school fee", due: ms("2026-12-10"), dueTimed: false, showFrom: "2026-12-03" });
    expect(k.rows("members").map((m) => m.name)).toEqual(["Agastya"]);
  });

  it("an all-day item gets no nudge; kind defaults to event; a to-do's show-from defaults to 3 days before it is due", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, { ref: "m2#annual-day", title: "Annual Day", date: "2026-12-12", todos: [{ title: "Buy the costume", due: "2026-12-08" }] });
    expect(k.rows("events")[0]).toMatchObject({ kind: "event", reminder_minutes: null, who: null, start_time: null });
    expect(k.rows("todos")[0]).toMatchObject({ due: "2026-12-08", show_from: "2026-12-05" });
  });

  it("the same call twice answers unchanged and makes no new rows or to-dos", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, fee);
    const before = { events: k.rows("events"), sources: k.rows("event_sources").length, todos: k.rows("todos"), published: k.tasks.published.length };
    const r = await importOf(k, SHIVA, fee);
    expect(r.results.map((x: any) => x.result)).toEqual(["unchanged"]);
    expect(r.members_added).toEqual([]);
    expect(k.rows("events")).toEqual(before.events);
    expect(k.rows("event_sources")).toHaveLength(before.sources);
    expect(k.rows("todos")).toEqual(before.todos);
    expect(k.tasks.published).toHaveLength(before.published);
  });
});

describe("import_events: matching", () => {
  it("rule 1: the same source and ref is the same item; a new date from it is a move that keeps plan_basis", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, fee);
    const id = k.rows("events")[0].id;
    k.kit.sqlite.run("UPDATE events SET planned_at = 1, plan_basis = '2026-12-10T09:00' WHERE id = ?", [id]);
    const r = await importOf(k, SHIVA, { ...fee, date: "2026-12-08", todos: undefined });
    expect(r.results).toEqual([{ ref: fee.ref, id, result: "moved" }]);
    expect(k.rows("events")).toHaveLength(1);
    expect(k.rows("events")[0]).toMatchObject({ date: "2026-12-08", plan_basis: "2026-12-10T09:00" });
    // Its open to-do, due after the new day, comes back to that day.
    expect(k.rows("todos")[0]).toMatchObject({ due: "2026-12-08", show_from: "2026-12-03" });
    expect(k.tasks.published.at(-1)).toMatchObject({ sourceRef: `event:${id}:pay-the-school-fee`, due: ms("2026-12-08") });
  });

  it("rule 1: a change of a field from the event's own source updates it", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, fee);
    const r = await importOf(k, SHIVA, { ...fee, location: "Greenwood High, Sarjapur campus" });
    expect(r.results[0].result).toBe("updated");
    expect(k.rows("events")[0].location).toBe("Greenwood High, Sarjapur campus");
  });

  it("rule 2: another source sharing an identifier on the same date merges into one event with two source rows", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, { ...fee, location: undefined });
    const r = await importOf(k, ANKITA, { ref: "<m1@school>#fee-reminder", match: ["inv-2291"], title: "Fee payment reminder", date: "2026-12-10", location: "Greenwood High", notes: "Pay online" });
    const [e] = k.rows("events");
    expect(r.results).toEqual([{ ref: "<m1@school>#fee-reminder", id: e.id, result: "merged" }]);
    expect(k.rows("events")).toHaveLength(1);
    // Another source fills a field that was empty and changes none that was set.
    expect(e).toMatchObject({ title: "School fee due", location: "Greenwood High", notes: "Term 3, Rs 42,000" });
    expect(k.rows("event_sources").map((s) => [s.source, s.label])).toEqual([["email:shiva", "Shiva's email"], ["email:ankita", "Ankita's email"]]);
  });

  it("rule 2: an identifier written with a hyphen or a space is the same one (a mail's 6E-512 is the trip app's 6E512)", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, { ref: "<m9@airline>#2026-12-10", match: ["6E-512"], title: "IndiGo Delhi to Goa", date: "2026-12-10", start_time: "07:40" });
    const r = await importOf(k, ANKITA, { ref: "trip:t1:booking:b1:0", match: ["6E512"], title: "Flight to Goa, 6E 512", date: "2026-12-10", start_time: "07:40" });
    expect(r.results[0].result).toBe("merged");
    expect(k.rows("events")).toHaveLength(1);
  });

  it("rule 2: a shared identifier on another date is not the same event: both are kept", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, fee);
    const r = await importOf(k, ANKITA, { ref: "x#late-fee", match: ["INV-2291"], title: "Late fee charged", date: "2026-12-20" });
    expect(r.results[0].result).toBe("added");
    expect(k.rows("events")).toHaveLength(2);
  });

  it("rule 3: the same date, titles naming the same thing (one contains the other) and times within an hour", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, { ref: "a#ptm", title: "PTM", date: "2026-12-05", start_time: "10:00" });
    const r = await importOf(k, ANKITA, { ref: "b#ptm", title: "Agastya's PTM", date: "2026-12-05", start_time: "10:30" });
    expect(r.results[0].result).toBe("merged");
    expect(k.rows("events")).toHaveLength(1);
  });

  it("rule 3: word sets alike by Jaccard 0.5 or more match; one side without a time matches any time", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, { ref: "a#expo", title: "Science exhibition at school", date: "2026-12-09", start_time: "11:00" });
    const r = await importOf(k, ANKITA, { ref: "b#fair", title: "School science fair", date: "2026-12-09" });
    expect(r.results[0].result).toBe("merged");
  });

  it("rule 3: times more than an hour apart, or titles that are not alike, are two events", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, { ref: "a#ptm", title: "PTM", date: "2026-12-05", start_time: "10:00" });
    expect((await importOf(k, ANKITA, { ref: "b#ptm", title: "PTM", date: "2026-12-05", start_time: "11:30" })).results[0].result).toBe("added");
    expect((await importOf(k, ANKITA, { ref: "c#swim", title: "Swimming gala", date: "2026-12-05", start_time: "10:00" })).results[0].result).toBe("added");
    expect(k.rows("events")).toHaveLength(3);
  });

  it("when unsure, keeps both: two events could be the one meant, or the same title for two different people", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, { ref: "a#ptm", title: "PTM", date: "2026-12-05", who: "Agastya" }, { ref: "b#ptm", title: "PTM", date: "2026-12-05", who: "Meera" });
    const other = await importOf(k, ANKITA, { ref: "d#ptm", title: "Class PTM", date: "2026-12-05", who: "Kabir" });
    expect(other.results[0].result).toBe("added");   // for another child: not the same PTM
    const two = await importOf(k, ANKITA, { ref: "c#ptm", title: "PTM", date: "2026-12-05", who: "Agastya" , location: "Room 4" });
    expect(two.results[0].result).toBe("merged");     // Agastya's: only one could be meant
    const three = await importOf(k, ANKITA, { ref: "e#ptm", title: "PTM", date: "2026-12-05" });
    expect(three.results[0].result).toBe("added");    // for no one in particular: three could be meant
    expect(k.rows("events")).toHaveLength(4);
  });

  it("an event that repeats is never matched by an import", async () => {
    const k = await boot({ now: NOW });
    await k.op("add_events", { events: [{ title: "Swimming", who: "Agastya", weekdays: ["Sat"], start_time: "09:00" }] });
    const r = await importOf(k, SHIVA, { ref: "a#swim", title: "Swimming", date: "2026-11-28", start_time: "09:00", who: "Agastya" });
    expect(r.results[0].result).toBe("added");
  });

  it("a typed-in event matched by an import takes the source row, keeps its own fields and is still not imported", async () => {
    const k = await boot({ now: NOW });
    await k.op("add_events", { events: [{ title: "Annual Day", who: "Agastya", date: "2026-12-12", start_time: "10:00" }], added_by: "Shiva" });
    const r = await importOf(k, SHIVA, { ref: "a#annual", title: "Annual Day function", date: "2026-12-12", start_time: "09:30", who: "Agastya", location: "School hall" });
    expect(r.results[0].result).toBe("merged");
    expect(k.rows("events")[0]).toMatchObject({ title: "Annual Day", start_time: "10:00", location: "School hall", added_by: "Shiva", imported: 0 });
  });
});

describe("import_events: cancellations", () => {
  it("cancels the matched event and withdraws its open to-dos; again is unchanged; with no match it is ignored", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, fee);
    const id = k.rows("events")[0].id;
    const r = await importOf(k, SHIVA, { ref: fee.ref, title: fee.title, date: fee.date, cancelled: true });
    expect(r.results).toEqual([{ ref: fee.ref, id, result: "cancelled" }]);
    expect(k.rows("events")[0].status).toBe("cancelled");
    expect(k.rows("todos")[0].status).toBe("withdrawn");
    expect(k.tasks.withdrawn).toEqual([`event:${id}:pay-the-school-fee`]);
    expect((await importOf(k, SHIVA, { ref: fee.ref, title: fee.title, date: fee.date, cancelled: true })).results[0].result).toBe("unchanged");
    const none = await importOf(k, SHIVA, { ref: "z#trip", title: "School trip", date: "2026-12-15", cancelled: true });
    expect(none.results[0]).toMatchObject({ ref: "z#trip", result: "ignored" });
    expect(none.results[0].reason).toBeString();
    expect(k.rows("events")).toHaveLength(1);
  });

  it("another source's cancellation of the same thing cancels it too; a re-send of the first item does not bring it back", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, { ref: "a#ptm", title: "PTM", date: "2026-12-05", start_time: "10:00" });
    expect((await importOf(k, ANKITA, { ref: "b#ptm-off", title: "PTM", date: "2026-12-05", cancelled: true })).results[0].result).toBe("cancelled");
    expect((await importOf(k, SHIVA, { ref: "a#ptm", title: "PTM", date: "2026-12-05", start_time: "10:00" })).results[0].result).toBe("unchanged");
    expect(k.rows("events")[0].status).toBe("cancelled");
  });
});

describe("import_events: what is refused", () => {
  it("one bad item is refused alone, with why; the rest go in", async () => {
    const k = await boot({ now: NOW });
    const r = await importOf(k, SHIVA,
      { ref: "a", title: "Good one", date: "2026-12-01" },
      { ref: "b", title: "Bad date", date: "2026-02-30" },
      { ref: "c", date: "2026-12-01" },
      { ref: "d", title: "To-do after", date: "2026-12-01", todos: [{ title: "Late", due: "2026-12-02" }] },
      { ref: "e", title: "Bad kind", date: "2026-12-01", kind: "holiday" },
      { title: "No ref", date: "2026-12-01" });
    expect(r.results.map((x: any) => x.result)).toEqual(["added", "refused", "refused", "refused", "refused", "refused"]);
    for (const x of r.results.slice(1)) expect(x.reason, x.ref).toBeString();
    expect(k.rows("events").map((e) => e.title)).toEqual(["Good one"]);
  });

  it("a call without a source, with more than 50 items or over 32 KB is refused whole", async () => {
    const k = await boot({ now: NOW });
    expect((await k.op("import_events", { items: [{ ref: "a", title: "A", date: "2026-12-01" }] })).error).toContain("source");
    const many = Array.from({ length: 51 }, (_, i) => ({ ref: `r${i}`, title: `Item ${i}`, date: "2026-12-01" }));
    expect((await importOf(k, SHIVA, ...many)).error).toContain("50");
    const big = [{ ref: "big", title: "Big", date: "2026-12-01", notes: "x".repeat(33 * 1024) }];
    expect((await importOf(k, SHIVA, ...big)).error).toContain("32 KB");
    expect(k.rows("events")).toEqual([]);
  });
});

describe("import_events: an item over several days (end_date)", () => {
  const trip = { ref: "<m9@travel>#goa", match: ["PNR-X1"], title: "Goa trip", date: "2026-12-20", end_date: "2026-12-23" };
  it("keeps its last day; a re-send changes nothing; the source that made it moves the last day", async () => {
    const k = await boot({ now: NOW });
    const r = await importOf(k, SHIVA, trip);
    expect(r.results[0].result).toBe("added");
    expect(k.rows("events")[0]).toMatchObject({ date: "2026-12-20", end_date: "2026-12-23", imported: 1 });
    expect((await importOf(k, SHIVA, trip)).results[0].result).toBe("unchanged");
    expect((await importOf(k, SHIVA, { ...trip, end_date: "2026-12-24" })).results[0].result).toBe("updated");
    expect(k.rows("events")[0].end_date).toBe("2026-12-24");
  });

  it("another source fills an empty last day, never changes one; a move keeps the trip's length", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, { ...trip, end_date: undefined });
    expect(k.rows("events")[0].end_date).toBeNull();
    expect((await importOf(k, ANKITA, { ...trip, ref: "<m10@travel>#goa" })).results[0].result).toBe("merged");
    expect(k.rows("events")[0].end_date).toBe("2026-12-23");
    await importOf(k, ANKITA, { ...trip, ref: "<m10@travel>#goa", end_date: "2026-12-27" });
    expect(k.rows("events")[0].end_date).toBe("2026-12-23");
    // Its own source moves it two days on without saying the last day: the trip keeps its four days.
    expect((await importOf(k, SHIVA, { ref: trip.ref, title: "Goa trip", date: "2026-12-22" })).results[0].result).toBe("moved");
    expect(k.rows("events")[0]).toMatchObject({ date: "2026-12-22", end_date: "2026-12-25" });
  });

  it("refuses alone an end_date on or before its date, or on a deadline", async () => {
    const k = await boot({ now: NOW });
    const r = await importOf(k, SHIVA, { ...trip, ref: "a", end_date: "2026-12-20" }, { ...trip, ref: "b", kind: "deadline" }, { ...trip, ref: "c" });
    expect(r.results.map((x: any) => [x.ref, x.result])).toEqual([["a", "refused"], ["b", "refused"], ["c", "added"]]);
    expect(r.results[0].reason).toContain("end_date (2026-12-20) must be after date (2026-12-20)");
    expect(r.results[1].reason).toContain("end_date is not for a deadline");
  });
});


// A booking both sides know (the same PNR from the mail and from the trip app): the latest change wins, judged by when the
// change happened (`changed_at`: the mail's own sent time, the trip app's own update time), not when it was read.
describe("import_events: changed_at on a booking both sides know", () => {
  const TRIP = { source: "trip:trip-planner", label: "Trip planner" };
  const mail = { ref: "<pnr@airline>#flight", match: ["PNR ABC123"], title: "Flight to Goa", date: "2026-12-20", start_time: "08:00", changed_at: "2026-11-20T09:00:00+05:30" };
  const trip = { ref: "leg-1", match: ["pnr abc123"], title: "Flight BLR to GOI", date: "2026-12-20", start_time: "08:00", changed_at: "2026-11-21T09:00:00+05:30" };
  const { changed_at: _m, ...mailNoTime } = mail;
  const { changed_at: _t, ...tripNoTime } = trip;

  it("email first, then trip push with later changed_at moves the time", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, mail);
    const r = await importOf(k, TRIP, { ...trip, start_time: "11:30" });
    expect(r.results.map((x: any) => x.result)).toEqual(["moved"]);
    expect(k.rows("events")).toHaveLength(1);
    expect(k.rows("events")[0]).toMatchObject({ start_time: "11:30", changed_at: Date.parse(trip.changed_at) });
    expect(k.rows("event_sources").map((s) => [s.source, s.changed_at])).toEqual([["email:shiva", Date.parse(mail.changed_at)], ["trip:trip-planner", Date.parse(trip.changed_at)]]);
  });

  it("trip first, then an older email re-read does not move it back", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, TRIP, { ...trip, start_time: "11:30" });
    expect((await importOf(k, SHIVA, mail)).results[0].result).toBe("merged");
    expect((await importOf(k, SHIVA, mail)).results[0].result).toBe("unchanged");   // the re-read, found by its own ref
    expect(k.rows("events")[0]).toMatchObject({ start_time: "11:30", changed_at: Date.parse(trip.changed_at) });
    // A newer mail (the airline moved it again) does move it, though it is not the event's first source.
    const r = await importOf(k, SHIVA, { ...mail, start_time: "14:00", changed_at: "2026-11-22T09:00:00Z" });
    expect(r.results[0].result).toBe("moved");
    expect(k.rows("events")[0]).toMatchObject({ start_time: "14:00", changed_at: Date.parse("2026-11-22T09:00:00Z") });
  });

  it("same order without changed_at keeps the origin rule", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, mailNoTime);
    expect((await importOf(k, TRIP, { ...tripNoTime, start_time: "11:30" })).results[0].result).toBe("merged");
    expect(k.rows("events")[0]).toMatchObject({ start_time: "08:00", changed_at: null });
  });

  it("title-matched (no shared id) events keep the origin rule even with changed_at", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, { ...mail, match: [], title: "Flight to Goa" });
    const r = await importOf(k, TRIP, { ...trip, match: [], title: "Flight to Goa", start_time: "08:30" });
    expect(r.results[0].result).toBe("merged");
    expect(k.rows("events")).toHaveLength(1);
    expect(k.rows("events")[0]).toMatchObject({ start_time: "08:00" });
  });

  it("changed_at \"yesterday-ish\" garbage is refused with a reason", async () => {
    const k = await boot({ now: NOW });
    const r = await importOf(k, SHIVA, { ...mail, changed_at: "yesterday-ish" });
    expect(r.results[0]).toMatchObject({ ref: mail.ref, result: "refused" });
    expect(r.results[0].reason).toContain("changed_at");
    expect(k.rows("events")).toHaveLength(0);
  });

  it("trip:<id> source accepted", async () => {
    const k = await boot({ now: NOW });
    const r = await importOf(k, TRIP, trip);
    expect(r.results[0].result).toBe("added");
    expect(k.rows("event_sources")[0]).toMatchObject({ source: "trip:trip-planner", label: "Trip planner" });
  });

  it("a cancel lands from either side, and a cancelled event never comes back", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, mail);
    await importOf(k, TRIP, trip);
    expect((await importOf(k, SHIVA, { ...mail, cancelled: true })).results[0].result).toBe("cancelled");
    const r = await importOf(k, TRIP, { ...trip, start_time: "11:30", changed_at: "2026-11-25T09:00:00Z" });
    expect(r.results[0].result).toBe("unchanged");
    expect(k.rows("events")[0]).toMatchObject({ status: "cancelled", start_time: "08:00" });
  });

  it("6b: a new booking after a cancelled one (same title and day, a new ref and PNR) is a new event, never merged into the cancelled one", async () => {
    // Task 6b sim: the 22:00 train to Varkala was cancelled, then a 21:15 train was booked; the import answered "merged" into the
    // cancelled event, so the new train had no active event, no reminder and no prep.
    const k = await boot({ now: NOW });
    const first = { ref: "t1#2026-12-25", match: ["4560634299"], title: "Train to Varkala", date: "2026-12-25", start_time: "22:00" };
    await importOf(k, SHIVA, first);
    await importOf(k, SHIVA, { ...first, cancelled: true });
    const r = await importOf(k, SHIVA, { ref: "t2#2026-12-25", match: ["4561112223"], title: "Train to Varkala", date: "2026-12-25", start_time: "21:15" });
    expect(r.results[0].result).toBe("added");
    const rows = k.rows("events").map((e) => [e.start_time, e.status]).sort();
    expect(rows).toEqual([["21:15", "active"], ["22:00", "cancelled"]]);
  });

  it("mail, then the trip moves it, then the same mail again: the time stays moved", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, mailNoTime);
    expect((await importOf(k, TRIP, { ...trip, start_time: "11:30" })).results[0].result).toBe("moved");
    expect((await importOf(k, SHIVA, mailNoTime)).results[0].result).toBe("unchanged");   // no changed_at: the oldest
    expect(k.rows("events")[0]).toMatchObject({ start_time: "11:30", changed_at: Date.parse(trip.changed_at) });
    // It still fills what is empty.
    await importOf(k, SHIVA, { ...mailNoTime, location: "Kempegowda T1" });
    expect(k.rows("events")[0]).toMatchObject({ start_time: "11:30", location: "Kempegowda T1" });
  });

  it("changed_at without a time zone, or on an impossible day, is refused", async () => {
    const k = await boot({ now: NOW });
    const r = await importOf(k, SHIVA, { ...mail, ref: "a", changed_at: "2026-11-20T09:00:00" }, { ...mail, ref: "b", changed_at: "2026-02-31T09:00:00Z" },
      { ...mail, ref: "c", changed_at: "2026-11-20T25:00:00Z" });
    expect(r.results.map((x: any) => x.result)).toEqual(["refused", "refused", "refused"]);
    for (const x of r.results) expect(x.reason).toContain("changed_at");
  });

  it("a cancel from the trip side lands on an event the mail made", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, mail);
    expect((await importOf(k, TRIP, { ...trip, cancelled: true, changed_at: "2026-11-19T09:00:00Z" })).results[0].result).toBe("cancelled");   // older still cancels
    expect(k.rows("events")[0]).toMatchObject({ status: "cancelled" });
    expect((await importOf(k, SHIVA, { ...mail, changed_at: "2026-11-26T09:00:00Z", start_time: "15:00" })).results[0].result).toBe("unchanged");
    expect(k.rows("events")[0]).toMatchObject({ status: "cancelled", start_time: "08:00" });
  });

  it("a changed_at-only write stamps updated_at and updated_by", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, mail);
    await importOf(k, TRIP, trip);   // same fields, later changed_at
    expect(k.rows("events")[0]).toMatchObject({ start_time: "08:00", changed_at: Date.parse(trip.changed_at), updated_by: "import:trip:trip-planner" });
  });

  it("moved event is offered to plan-prep again", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, SHIVA, mail);
    const { eventsToPlan } = await import("./calendar");
    const [e] = k.rows("events");
    k.kit.sqlite.query("UPDATE events SET planned_at = ?, plan_basis = ? WHERE id = ?").run(NOW().getTime(), "2026-12-20T08:00", e.id);
    expect(eventsToPlan(k.cal as any)).toEqual([]);
    await importOf(k, TRIP, { ...trip, start_time: "11:30" });
    expect(eventsToPlan(k.cal as any).map((x) => [x.e.id, x.change])).toEqual([[e.id, "moved"]]);
  });
});
