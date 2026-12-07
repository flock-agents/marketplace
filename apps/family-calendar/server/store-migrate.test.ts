// The first start of Family Calendar 4.0 on a Flock with the event store: the 3.6 events, sources and to-dos move into the
// store once, open to-dos taken over in place, closed ones closed; a second run does nothing.
import { describe, it, expect } from "bun:test";
import { boot, fakeStore } from "./testkit";
import { getMeta, typesOf } from "./calendar";
import { migrateToStore, MIGRATED_KEY } from "./store-migrate";
import { primaryRef, refOf } from "./store";
import { importRef } from "./store-writes";

const NOW = () => new Date(2026, 11, 8, 10, 0);

/** A 3.6 calendar (no store yet): a typed weekly class, an imported trip with to-dos (one open, one done, one withdrawn), a
 *  cancelled import, and a sample family left as it was. */
async function threeSix() {
  const k = await boot({ now: NOW, seed: true });
  await k.op("add_events", { events: [{ title: "Swimming", who: "Diya", weekdays: ["Sat"], start_time: "09:00" }], added_by: "Shiva" });
  await k.op("import_events", { source: "email:p1", label: "Shiva's email", items: [
    { ref: "m1", match: ["PNR42"], title: "Train to Varkala", date: "2026-12-25", start_time: "21:15", changed_at: "2026-12-01T09:00:00Z",
      todos: [{ title: "Pack", due: "2026-12-24" }, { title: "Print tickets", due: "2026-12-23" }, { title: "Book cab", due: "2026-12-25" }] },
    { ref: "m2", title: "Puppet show", date: "2026-12-20" },
  ] });
  await k.op("import_events", { source: "email:p1", items: [{ ref: "m2", title: "Puppet show", date: "2026-12-20", cancelled: true }] });
  const train = k.rows("events").find((e) => e.title === "Train to Varkala");
  k.kit.sqlite.run("UPDATE todos SET status = 'done' WHERE key = 'print-tickets'");
  k.kit.sqlite.run("UPDATE todos SET status = 'withdrawn' WHERE key = 'book-cab'");
  // It was planned, typed a journey, and offered as a trip.
  k.kit.sqlite.run("UPDATE events SET planned_at = 1, plan_basis = '2026-12-25T21:15' WHERE id = ?", [train.id]);
  k.kit.sqlite.run(`INSERT INTO fc_meta (key, value) VALUES ('types', ?)`, [JSON.stringify({ [train.id]: "journey" })]);
  k.kit.sqlite.run("INSERT INTO trip_offers (id, event_ids, first_date, last_date, title_line, state) VALUES ('o1', ?, '2026-12-25', '2026-12-25', 'line', 'asked')", [JSON.stringify([train.id])]);
  return Object.assign(k, { train });
}

describe("the move into the store", () => {
  it("puts each event once, keeps its sources' refs, adopts its steps and follows plan marks, types and offers", async () => {
    const k = await threeSix();
    const store = fakeStore();
    // A booking the mail sorter already wrote to the store: the moved train joins it.
    const mail = (store.as("email:mailapp", { ref: "PNR42", title: "Train 16343", date: "2026-12-25" }) as any).data.id;
    k.tasks.useStore(store.events);
    const before = { events: k.rows("events").length, todos: JSON.stringify(k.rows("todos")) };
    const r = await migrateToStore(k.cal);
    expect(r).toMatchObject({ done: true, ran: true, events: 3, steps: 3 });
    // The sample family stays behind; the class, the train and the cancelled show move.
    expect(store.puts.filter((p) => p.source === "typed:t").map((p) => p.item.title).sort()).toEqual(["Puppet show", "Swimming", "Train to Varkala"]);
    const train = store.puts.find((p) => p.item.title === "Train to Varkala")!.item;
    expect(train).toMatchObject({ ref: `fc:${k.train.id}`, refs: ["PNR42", "m1"], startTime: "21:15", label: "Shiva's email", sourceAt: "2026-12-01T09:00:00.000Z" });
    expect(store.puts.find((p) => p.item.title === "Puppet show")!.item.status).toBe("cancelled");
    // One train: the moved one joined the mail's by its PNR, and the app knows it as its own.
    expect(store.live().filter((e) => e.date === "2026-12-25").map((e) => e.id)).toEqual([mail]);
    expect(refOf(k.kit.sqlite, mail)).toBe(`fc:${k.train.id}`);
    // The class keeps who and its weekly repeat, and is the family's own (never planned).
    expect(store.live().find((e) => e.title === "Swimming")).toMatchObject({ repeat: "weekly", people: ["Diya"], details: { added_by: "Shiva" } });
    // A re-send of the old mail item goes under the moved event's ref.
    expect(primaryRef(k.kit.sqlite, importRef("email:p1", "m1"))).toBe(`fc:${k.train.id}`);
    // Steps: the open to-do taken over in place, the done one done, the withdrawn one dismissed.
    expect(store.adopted).toEqual([{ eventId: mail, steps: [
      { key: "pack", kind: "other", title: "Pack", due_date: "2026-12-24", status: "open", todo: { source_ref: `event:${k.train.id}:pack` } },
      { key: "print-tickets", kind: "other", title: "Print tickets", due_date: "2026-12-23", status: "done" },
      { key: "book-cab", kind: "other", title: "Book cab", due_date: "2026-12-25", status: "dismissed" },
    ] }]);
    expect((k.kit.sqlite.query("SELECT * FROM fc_store_plan WHERE event_id = ?").get(mail) as any)).toMatchObject({ planned_at: 1, plan_basis: "2026-12-25T21:15" });
    expect(typesOf(k.kit.sqlite)[mail]).toBe("journey");
    expect(JSON.parse((k.kit.sqlite.query("SELECT event_ids FROM trip_offers WHERE id = 'o1'").get() as any).event_ids)).toEqual([mail]);
    expect(getMeta(k.kit.sqlite, MIGRATED_KEY)).toMatchObject({ events: 3, steps: 3 });
    // The old tables are only read.
    expect(k.rows("events")).toHaveLength(before.events);
    expect(JSON.stringify(k.rows("todos"))).toBe(before.todos);

    // A second run does nothing.
    const puts = store.puts.length, adopted = store.adopted.length;
    expect(await migrateToStore(k.cal)).toMatchObject({ done: true, ran: false });
    expect(store.puts).toHaveLength(puts);
    expect(store.adopted).toHaveLength(adopted);
  });

  it("a run cut short is not marked done, and goes again without doubling anything", async () => {
    const k = await threeSix();
    const store = fakeStore();
    k.tasks.useStore(store.events);
    store.down(true);
    expect(await migrateToStore(k.cal)).toMatchObject({ done: false });
    expect(getMeta(k.kit.sqlite, MIGRATED_KEY)).toBeNull();
    store.down(false);
    expect(await migrateToStore(k.cal)).toMatchObject({ done: true, events: 3 });
    expect(store.byId.size).toBe(3);
  });

  it("a Flock that cannot keep steps yet keeps the move open, so the to-dos are not lost", async () => {
    const k = await threeSix();
    const store = fakeStore({ adoptSteps: false });
    k.tasks.useStore(store.events);
    expect(await migrateToStore(k.cal)).toMatchObject({ done: false, events: 3, steps: 0 });
    expect(getMeta(k.kit.sqlite, MIGRATED_KEY)).toBeNull();
  });

  it("an older Flock with no store moves nothing", async () => {
    const k = await threeSix();
    expect(await migrateToStore(k.cal)).toMatchObject({ done: false, ran: false });
  });

  it("the pages read the old tables until the move is done, then the store", async () => {
    const k = await threeSix();
    const store = fakeStore();
    k.tasks.useStore(store.events);
    // Not moved yet: the pages keep the 3.6 tables, and ask again until the move is done.
    expect((await k.owner("GET", "/api/events/mode")).body).toEqual({ mode: "tables", moving: true });
    const old = (await k.owner("GET", "/api/events/extras")).body.events[k.train.id];
    expect(old.sources).toEqual(["Shiva's email"]);
    expect(old.todos.map((t: any) => t.key).sort()).toEqual(["pack", "print-tickets"]);
    expect((await k.owner("POST", "/api/todos/done", { event_id: k.train.id, key: "pack", done: true })).body).toMatchObject({ ok: true, todo: { key: "pack", done: true } });
    expect(await migrateToStore(k.cal)).toMatchObject({ done: true });
    expect((await k.owner("GET", "/api/events/mode")).body).toEqual({ mode: "store" });
    // The tick before the move came across: the step is done on the store event.
    const train = store.live().find((e) => e.date === "2026-12-25")!;
    expect(train.steps!.find((x) => x.key === "pack")!.status).toBe("done");
  });
});
