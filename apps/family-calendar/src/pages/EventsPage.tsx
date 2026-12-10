import { useState } from "react";
import { Button, Empty, InlinePanel, Page, Search, Table, Value, useTable, useToast, useToday, label } from "../flock/ui";
import { EventEditor } from "./EventEditor";
import { EventTodos } from "./EventTodos";
import { canEdit, eventOrder, nextOccurrence, repeatText, repeats, type EventPatch } from "./dates";
import { NO_ROWS, dayLabel, memberLabel, sourceLine, spanOf, timeLabel, todoCount, undo, useExtras, useMode, useRole, useStoreEvents, type Event, type Member, type Selected } from "./shared";
import { addDays } from "./dates";

/** Every event from today on, soonest first, with Add under the header and the picked event opened in place. An event that
 *  repeats is listed once, at the next day it falls on. */
export function EventsPage({ selected, onSelect }: { selected: Selected; onSelect: (s: Selected) => void }) {
  const today = useToday();
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const toast = useToast();
  // Family Calendar 4.0: the year ahead from Flock's event store, searched here; an older Flock reads the app's own table.
  const mode = useMode();
  const role = useRole();
  const store = mode === "store";
  const live = useStoreEvents(store ? { from: today, to: addDays(today, 365) } : null);
  const old = mode === "tables";
  const list = useTable<Event>("events", old ? { where: { "date[gte]": today }, sort: "date", limit: 100, q: q || undefined } : NO_ROWS);
  const repeating = useTable<Event>("events", old ? { where: { "repeat[ne]": "none" }, sort: "date", limit: 500, q: q || undefined } : NO_ROWS);
  // An event over several days that began before today is listed while it is still on (a trip under way).
  const ongoing = useTable<Event>("events", old ? { where: { "date[lt]": today, "end_date[gte]": today }, sort: "date", limit: 100, q: q || undefined } : NO_ROWS);
  const words = q.trim().toLowerCase();
  const found = live.rows.filter((e) => !words || [e.title, e.who, e.location, e.notes].some((x) => (x ?? "").toLowerCase().includes(words)));
  const family = useTable<Member>("members", { sort: "name", limit: 100 });
  const names = family.rows.map((m) => m.name);
  const repeatingRows = store ? found.filter(repeats) : repeating.rows;
  // A series that ended (its repeatUntil is past) has no next day and is not coming up.
  const upcoming = (e: Event): Event[] => { const next = nextOccurrence(e, today); return next === null && e.repeatUntil ? [] : [{ ...e, date: next ?? e.date }]; };
  const rows = (store ? [...found.filter((e) => !repeats(e)), ...repeatingRows.flatMap(upcoming)]
    : [...list.rows.filter((e) => !repeats(e)), ...ongoing.rows.filter((e) => !repeats(e)), ...repeating.rows.flatMap(upcoming)]).sort(eventOrder);
  /** A repeating event's own first day (it is listed at its next one): "Monthly on the 31st" stays so in a 30-day month. */
  const firstDay = (e: Event): string => repeatingRows.find((r) => r.id === e.id)?.date ?? e.date;
  const { extras, reload } = useExtras(rows.map((e) => `${e.id}:${e.updated_at}`).join(","), store ? rows.map((e) => e.id) : []);
  // The editor gets the event as it is kept (a repeating one with its first day), not the day it is listed on.
  const picked = selected?.table === "events" ? (store ? found : [...repeating.rows, ...list.rows, ...ongoing.rows]).find((e) => e.id === selected.id) : undefined;
  const pick = (e: Event) => onSelect(selected?.id === e.id ? null : { table: "events", id: e.id, label: `${e.title} on ${dayLabel(e.date)}` });
  const add = async (row: EventPatch) => {
    if (store) { try { await live.create(row); } catch (err) { toast.show({ message: `Couldn't save: ${(err as Error).message}`, tone: "danger" }); return; } }
    else await list.create(row);
    setAdding(false);
  };
  const edit = async (e: Event, row: EventPatch) => {
    if (store) { try { await live.update(e.id, row); } catch (err) { toast.show({ message: `Couldn't save: ${(err as Error).message}`, tone: "danger" }); return; } }
    else await list.update(e.id, row);
    onSelect(null);
  };
  const remove = async (e: Event) => {
    if (store) {
      // The store cancels it (off the calendar); Undo brings it back.
      try { await live.remove(e.id); } catch (err) { toast.show({ message: `Couldn't delete: ${(err as Error).message}`, tone: "danger" }); return; }
      onSelect(null);
      toast.show({ message: `Deleted ${e.title}`, tone: "success", action: { label: "Undo", onClick: () => { void live.restore(e.id).catch((err) => toast.show({ message: `Couldn't undo: ${(err as Error).message}`, tone: "danger" })); } } });
      return;
    }
    let changeId: string | undefined;
    try { changeId = await list.remove(e.id); } catch { return; }   // the hook already said why
    onSelect(null);
    toast.show({ message: `Deleted ${e.title}`, tone: "success", action: changeId ? { label: "Undo", onClick: () => undo(changeId!, () => toast.show({ message: "Couldn't undo", tone: "danger" })) } : undefined });
  };
  return (
    <Page title={label("title.events", "Upcoming events")} subtitle={`${!store && list.hasMore ? `${rows.length}+` : rows.length} coming up`} actions={<Button variant="app" icon="plus" onClick={() => setAdding(true)}>Add</Button>}>
      {adding ? (
        <InlinePanel label="New event" onClose={() => setAdding(false)}>
          <EventEditor role={role} title="New event" names={names} date={today} onSave={add} onCancel={() => setAdding(false)} />
        </InlinePanel>
      ) : null}
      <Search value={q} onChange={setQ} placeholder="Search the events" />
      <Table
        rows={rows} loading={mode === null || (store ? live.loading : list.loading || repeating.loading || ongoing.loading)} error={(store ? live.error : null) ?? list.error ?? repeating.error ?? ongoing.error} hasMore={!store && list.hasMore} onLoadMore={list.loadMore}
        selectedId={picked?.id} onRowClick={pick}
        empty={<Empty title="Nothing coming up" hint={q ? "Nothing matches. Clear the search." : "Add the first event, or ask the assistant to."} object="calendar" action={<Button onClick={() => setAdding(true)}>Add an event</Button>} />}
        columns={[
          { key: "title", label: "What", width: "wide", render: (e) => {
            const line = sourceLine(e, extras);
            // A cancelled event stays listed, struck through; the small line says where it came from or who added it.
            return <span>{e.status === "cancelled" ? <><s>{e.title}</s> (cancelled)</> : e.title}{line ? <span className="fc-source">{line}</span> : null}</span>;
          } },
          // An event over several days says its days ("Dec 20 to Dec 23"); any other its date.
          { key: "date", label: "When", kind: "date", render: (e) => spanOf(e) || <Value kind="date" value={e.date} /> },
          { key: "start_time", label: "Time", render: (e) => (repeats(e) ? `${repeatText(firstDay(e), e.repeat, e.monthly_by)}, ${timeLabel(e)}` : timeLabel(e)) },
          { key: "who", label: "Who", render: (e) => memberLabel(e.who, family.rows) || "Everyone" },
          { key: "location", label: "Where", phone: "hide" },
          { key: "id", label: "To-dos", render: (e) => todoCount(e.id, extras) },
        ]}
        // The picked event opens in place, under its row.
        expanded={picked ? {
          at: picked.id, label: `Edit ${picked.title}`, onClose: () => onSelect(null),
          content: (<>
            <EventTodos eventId={picked.id} todos={extras[picked.id]?.todos ?? []} onChanged={() => void reload()} />
            <EventEditor role={role} key={picked.id} title={`Edit ${picked.title}`} names={names} event={picked}
              onSave={(row) => edit(picked, row)} onCancel={() => onSelect(null)} onRemove={canEdit(role) ? () => remove(picked) : undefined} />
          </>),
        } : null}
      />
    </Page>
  );
}
