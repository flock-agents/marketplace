import { useState } from "react";
import { Button, Empty, ErrorCard, Page, Schedule, Skeleton, scheduleAddKey, useAccess, useTable, useToday, label } from "../flock/ui";
import { EventEditor } from "./EventEditor";
import { EventRecord } from "./EventRecord";
import { FamilyList } from "./FamilyList";
import { useEventWrites } from "./useEventWrites";
import { addDays, canEdit, dayStart, eventOrder, occurrences, repeats, shortDate, type EventPatch } from "./dates";
import { NO_ROWS, dayLabel, dayTimeLabel, memberLabel, sourceLine, spanOf, todoCount, toneOf, useExtras, useMode, useRole, useStoreEvents, type Event, type Member, type Selected } from "./shared";

const SR = { position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" } as const;

export function WeekPage({ selected, onSelect }: { selected: Selected; onSelect: (s: Selected) => void }) {
  const [shift, setShift] = useState(0);   // 7-day steps away from today
  const [adding, setAdding] = useState<string | null>(null);   // the day a new event is being added on, under its "+ Add"
  const now = useToday();
  // The Schedule starts at today, so the days already gone do not push today down.
  const from = addDays(now, shift * 7);
  const end = addDays(from, 6);
  // Family Calendar 4.0: the week from Flock's event store (repeating and spanning events come with it); an older Flock reads
  // the app's own table, as 3.6 did.
  const mode = useMode();
  const role = useRole();
  const access = useAccess();
  const store = mode === "store";
  const live = useStoreEvents(store ? { from, to: end } : null);
  const old = mode === "tables";
  const events = useTable<Event>("events", old ? { where: { "date[gte]": from, "date[lte]": end }, limit: 500, sort: "date" } : NO_ROWS);
  // An event that repeats (skating every Tuesday) is one row, whenever it began: read apart, and shown on its days of these seven.
  const repeating = useTable<Event>("events", old ? { where: { "repeat[ne]": "none", "date[lte]": end }, limit: 500, sort: "date" } : NO_ROWS);
  // An event over several days that began before these seven (a trip still on): read apart, and shown on its days of these.
  const spanning = useTable<Event>("events", old ? { where: { "date[lt]": from, "end_date[gte]": from }, limit: 500, sort: "date" } : NO_ROWS);
  const writes = useEventWrites(store, live, events);
  const family = useTable<Member>("members", { sort: "name", limit: 100 });
  const names = family.rows.map((m) => m.name);
  // Each event once (a repeating one is in two reads), then on each of its days of these seven.
  const byId = new Map<string, Event>();
  for (const e of store ? live.rows : [...events.rows.filter((e) => !repeats(e)), ...repeating.rows, ...spanning.rows.filter((e) => !repeats(e))]) byId.set(e.id, e);
  // A later day of an event over several days sorts first on its day (it is on since midnight).
  const rows = [...byId.values()].flatMap((e) => occurrences(e, from, end).map((date) => ({ ...e, date, start_time: date === e.date ? e.start_time : null }))).sort(eventOrder);
  // Where each event came from and its to-dos: read again when the events change.
  const { extras, reload } = useExtras(rows.map((e) => `${e.id}:${e.updated_at}`).join(","), store ? [...byId.keys()] : []);
  /** The event as it is kept: a repeating one, or one over several days, is shown on its days of this week, and edited as the one
   *  row it is (its first day). */
  const kept = (e: Event): Event => byId.get(e.id) ?? e;
  /** A row of the week: an event on one of its days. An event that happens every day is seven rows of one id, so the day is in the key. */
  const keyOf = (e: Event): string => `${e.id}:${e.date}`;

  // The opened event, as it is kept (its first day); the chat points at it.
  const picked = selected?.table === "events" ? byId.get(selected.id) ?? null : null;
  const open = (e: Event) => { setAdding(null); onSelect({ table: "events", id: e.id, label: `${e.title} on ${dayLabel(e.date)}` }); };
  const add = (date: string) => { setAdding(date); onSelect(null); };
  const save = async (row: EventPatch) => { await writes.add(row); setAdding(null); };
  const mayAdd = access.mayEdit;

  return (
    <Page title={shift === 0 ? label("title.week", "This week") : `From ${shortDate(from)}`} subtitle={`${shortDate(from)} to ${shortDate(end)}`} actions={mayAdd ? <Button variant="app" icon="plus" onClick={() => add(from)}>Add</Button> : undefined}>
      <div className="fc-nav">
        <Button variant="ghost" size="sm" icon="chevron-left" onClick={() => setShift(shift - 1)}><span style={SR}>Previous 7 days</span></Button>
        <Button variant="ghost" size="sm" onClick={() => setShift(0)}>Today</Button>
        <Button variant="ghost" size="sm" icon="chevron-right" onClick={() => setShift(shift + 1)}><span style={SR}>Next 7 days</span></Button>
      </div>
      {(store ? live.error : null) ?? events.error ?? repeating.error ?? spanning.error ? <ErrorCard title="Couldn't load the week" message={((store ? live.error : null) ?? events.error ?? repeating.error ?? spanning.error)!} onRetry={() => { void live.refetch(); void events.refetch(); void repeating.refetch(); void spanning.refetch(); }} />
        : (mode === null || (store ? live.loading : events.loading || repeating.loading || spanning.loading)) && rows.length === 0 ? <Skeleton variant="card" lines={6} />
        : rows.length === 0 && !adding ? <Empty title="Nothing on these days" hint="Add the first event, or ask the assistant to." object="calendar" action={mayAdd ? <Button onClick={() => add(from)}>Add an event</Button> : undefined} />
        : <Schedule
          key={from} rows={rows} rowKey={keyOf} from={from} days={7} today={now} showEarlier={end < now}
          date={(e) => e.date} time={(e) => dayTimeLabel(kept(e), e.date)} start={(e) => dayStart(kept(e), e.date)}
          // A cancelled event stays on its day, struck through.
          title={(e) => (e.status === "cancelled" ? <><s>{e.title}</s><span style={SR}> (cancelled)</span></> : e.title)}
          secondary={(e) => [spanOf(kept(e)), memberLabel(e.who, family.rows), e.location, sourceLine(e, extras), todoCount(e.id, extras)].filter(Boolean).join(" · ")}
          tone={(e) => toneOf(e.who, family.rows)}
          selectedId={picked ? picked.id : undefined}
          onSelect={open} onAdd={mayAdd ? add : undefined}
          // A new event's form opens in place, under the "+ Add" of its day; the days below move down.
          expanded={adding ? {
            at: scheduleAddKey(adding), onClose: () => setAdding(null), label: `Add an event on ${dayLabel(adding)}`,
            content: <EventEditor key={adding} title={`Add an event on ${dayLabel(adding)}`} names={names} date={adding} onSave={save} onCancel={() => setAdding(null)} />,
          } : null}
        />}
      <EventRecord event={picked} extras={extras} mayChange={access.mayEdit && canEdit(role)} onChange={writes.change} onRemove={writes.remove}
        onTodosChanged={() => void reload()} onClose={() => onSelect(null)} />
      <FamilyList family={family} selected={selected} onSelect={onSelect} />
    </Page>
  );
}
