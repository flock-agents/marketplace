import { RecordView } from "../flock/ui";
import { EventTodos } from "./EventTodos";
import { EVENT_COLUMNS, sourceLine, type Event, type Extras } from "./shared";

interface Props {
  event: Event | null;                   // the event as it is kept (a repeating one with its first day); null: closed
  extras: Extras;                        // where each event came from and its to-dos
  mayChange: boolean;                    // the viewer may change and delete it (app level and family role)
  onChange: (event: Event, key: string, value: unknown) => Promise<void>;
  onRemove: (event: Event) => Promise<void>;
  onTodosChanged: () => void;
  onClose: () => void;
}

/** One event opened: a modal on desktop, a full page on phones. Each field edits in place; its to-dos and where it came from sit
 *  under the fields. Read-only for someone who may not change it. */
export function EventRecord({ event, extras, mayChange, onChange, onRemove, onTodosChanged, onClose }: Props) {
  const from = event ? sourceLine(event, extras) : "";
  return (
    <RecordView open={!!event} title={event?.title ?? ""} row={event} columns={EVENT_COLUMNS} onClose={onClose}
      onChange={mayChange && event ? (key, value) => onChange(event, key, value) : undefined}
      onDelete={mayChange && event ? () => onRemove(event) : undefined}
      extra={event ? (<>
        {from ? <p className="fc-source">{from[0]!.toUpperCase() + from.slice(1)}</p> : null}
        <EventTodos eventId={event.id} todos={extras[event.id]?.todos ?? []} onChanged={onTodosChanged} />
      </>) : undefined} />
  );
}
