import { useState } from "react";
import { Card, Form } from "../flock/ui";
import { normaliseEvent, type EventPatch } from "./dates";
import { eventFields } from "./shared";

interface Props {
  title: string;
  names: string[];                       // the family, as suggestions for Who
  date?: string;                         // the day the new event starts on
  onSave: (row: EventPatch) => Promise<void>;
  onCancel: () => void;
}

/** Add one event, in place. Times are typed ("16:30" or "4:30 pm"); a bad one is said under its field. An event already on the
 *  calendar opens in its own view (EventRecord) instead. */
export function EventEditor({ title, names, date, onSave, onCancel }: Props) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = async (values: Record<string, unknown>) => {
    const r = normaliseEvent(values);
    if (!r.ok) { setErrors(r.errors); return; }
    setErrors({});
    // A new timed event is nudged half an hour before unless the form says otherwise, as one the agent adds is; a weekly
    // or daily routine is not (owner ruling 2026-11-24).
    await onSave(r.row.start_time && r.row.reminder_minutes === null && r.row.repeat !== "weekly" && r.row.repeat !== "daily" ? { ...r.row, reminder_minutes: 30 } : r.row);
  };
  return (
    <Card title={title}>
      <Form fields={[...eventFields(names)]} initial={{ date }} errors={errors} submitLabel="Add" onSubmit={submit} onCancel={onCancel} />
    </Card>
  );
}
