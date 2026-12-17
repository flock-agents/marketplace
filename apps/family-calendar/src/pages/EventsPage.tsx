import { useState } from "react";
import { Button, Empty, InlinePanel, Page, RowList, Search, useAccess, useTable, useToday, label } from "../flock/ui";
import { EventEditor } from "./EventEditor";
import { EventRecord } from "./EventRecord";
import { useEventWrites } from "./useEventWrites";
import { addDays, canEdit, eventOrder, nextOccurrence, repeatText, repeats, type EventPatch } from "./dates";
import { NO_ROWS, dayLabel, memberLabel, sourceLine, spanOf, timeLabel, todoCount, useExtras, useMode, useRole, useStoreEvents, type Event, type Member, type Selected } from "./shared";

/** Every event from today on, soonest first, as a list: the title, with when and who under it. Add opens under the header; a
 *  tap opens the event on its own (a modal on desktop, a full page on phones). An event that repeats is listed once, at the next
 *  day it falls on. */
export function EventsPage({ selected, onSelect }: { selected: Selected; onSelect: (s: Selected) => void }) {
  const today = useToday();
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  // Family Calendar 4.0: the year ahead from Flock's event store, searched here; an older Flock reads the app's own table.
  const mode = useMode();
  const role = useRole();
  const access = useAccess();
  const store = mode === "store";
  const live = useStoreEvents(store ? { from: today, to: addDays(today, 365) } : null);
  const old = mode === "tables";
  const list = useTable<Event>("events", old ? { where: { "date[gte]": today }, sort: "date", limit: 100, q: q || undefined } : NO_ROWS);
  const repeating = useTable<Event>("events", old ? { where: { "repeat[ne]": "none" }, sort: "date", limit: 500, q: q || undefined } : NO_ROWS);
  // An event over several days that began before today is listed while it is still on (a trip under way).
  const ongoing = useTable<Event>("events", old ? { where: { "date[lt]": today, "end_date[gte]": today }, sort: "date", limit: 100, q: q || undefined } : NO_ROWS);
  const writes = useEventWrites(store, live, list);
  const words = q.trim().toLowerCase();
  const found = live.rows.filter((e) => !words || [e.title, e.who, e.location, e.notes].some((x) => (x ?? "").toLowerCase().includes(words)));
  const family = useTable<Member>("members", { sort: "name", limit: 100 });
  const names = family.rows.map((m) => m.name);
  const repeatingRows = store ? found.filter(repeats) : repeating.rows;
  // A series that ended (its repeatUntil is past) has no next day and is not coming up.
  const upcoming = (e: Event): Event[] => { const next = nextOccurrence(e, today); return next === null ? [] : [{ ...e, date: next ?? e.date }]; };
  const rows = (store ? [...found.filter((e) => !repeats(e)), ...repeatingRows.flatMap(upcoming)]
    : [...list.rows.filter((e) => !repeats(e)), ...ongoing.rows.filter((e) => !repeats(e)), ...repeating.rows.flatMap(upcoming)]).sort(eventOrder);
  /** A repeating event's own first day (it is listed at its next one): "Monthly on the 31st" stays so in a 30-day month. */
  const firstDay = (e: Event): string => repeatingRows.find((r) => r.id === e.id)?.date ?? e.date;
  const { extras, reload } = useExtras(rows.map((e) => `${e.id}:${e.updated_at}`).join(","), store ? rows.map((e) => e.id) : []);
  // The opened event as it is kept (a repeating one with its first day), not the day it is listed on.
  const picked = selected?.table === "events" ? (store ? live.rows : [...repeating.rows, ...list.rows, ...ongoing.rows]).find((e) => e.id === selected.id) ?? null : null;
  const open = (e: Event) => onSelect({ table: "events", id: e.id, label: `${e.title} on ${dayLabel(e.date)}` });
  const add = async (row: EventPatch) => { await writes.add(row); setAdding(false); };
  const when = (e: Event) => spanOf(e) || dayLabel(e.date);
  const time = (e: Event) => (repeats(e) ? `${repeatText(firstDay(e), e.repeat, e.monthly_by)}, ${timeLabel(e)}` : timeLabel(e));
  const addButton = (text: string, props: { variant?: "app"; icon?: string } = {}) => (access.mayEdit ? <Button {...props} onClick={() => setAdding(true)}>{text}</Button> : undefined);
  return (
    <Page title={label("title.events", "Upcoming events")} subtitle={`${!store && list.hasMore ? `${rows.length}+` : rows.length} coming up`} actions={addButton("Add", { variant: "app", icon: "plus" })}>
      {adding ? (
        <InlinePanel label="New event" onClose={() => setAdding(false)}>
          <EventEditor title="New event" names={names} date={today} onSave={add} onCancel={() => setAdding(false)} />
        </InlinePanel>
      ) : null}
      <Search value={q} onChange={setQ} placeholder="Search the events" />
      <RowList
        rows={rows} loading={mode === null || (store ? live.loading : list.loading || repeating.loading || ongoing.loading)} error={(store ? live.error : null) ?? list.error ?? repeating.error ?? ongoing.error} hasMore={!store && list.hasMore} onLoadMore={list.loadMore}
        // A cancelled event stays listed, struck through.
        title={(e) => (e.status === "cancelled" ? <><s>{e.title}</s> (cancelled)</> : e.title)}
        // Under the title: when, who and where; then where it came from or who added it.
        meta={(e) => {
          const from = sourceLine(e, extras);
          return <>{[when(e), time(e), memberLabel(e.who, family.rows) || "Everyone", e.location].filter(Boolean).join(" · ")}{from ? <span className="fc-source">{from}</span> : null}</>;
        }}
        trailing={(e) => todoCount(e.id, extras) || null}
        onRowClick={open}
        empty={<Empty title="Nothing coming up" hint={q ? "Nothing matches. Clear the search." : "Add the first event, or ask the assistant to."} object="calendar" action={addButton("Add an event")} />}
      />
      <EventRecord event={picked} extras={extras} mayChange={access.mayEdit && canEdit(role)} onChange={writes.change} onRemove={writes.remove}
        onTodosChanged={() => void reload()} onClose={() => onSelect(null)} />
    </Page>
  );
}
