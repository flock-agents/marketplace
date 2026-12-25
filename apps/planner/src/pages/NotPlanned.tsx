import { useState } from "react";
import { Button, Field, Row, Stack } from "../flock/ui";
import { offText } from "./format";

/** Not planning one meal (owner, 24 Dec: any meal can have it, and why is only a note), or planning it again. The same mark the
 *  agent's skip_meals sets. `off`: it is not planned now; `dishes`: how many it has. */
export function NotPlanned({ name, off, note, dishes, busy, onChange }: { name: string; off: boolean; note?: string | null; dishes: number; busy?: boolean;
  onChange: (skip: "skipped" | null, note: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  if (off) return (
    <Stack gap="sm">
      {note ? <span>{note}</span> : null}
      <span className="pl-quiet">Nothing is cooked or bought for it.</span>
      <Row><Button size="sm" variant="soft" disabled={busy} onClick={() => onChange(null, null)}>Plan it again</Button></Row>
    </Stack>
  );
  if (!open) return <Row><Button size="sm" variant="ghost" icon="calendar-off" onClick={() => setOpen(true)}>Don’t plan this meal</Button></Row>;
  return (
    <Stack gap="sm">
      <Field type="text" name={name} label="Note (optional)" placeholder="Eating out, vacation, leftovers…" value={text} onChange={(v) => setText(v === null ? null : String(v))} />
      <span className="pl-quiet">{offText(dishes)}</span>
      <Row>
        <Button size="sm" disabled={busy} onClick={() => onChange("skipped", text?.trim() || null)}>Don’t plan</Button>
        <Button size="sm" variant="ghost" onClick={() => { setOpen(false); setText(null); }}>Cancel</Button>
      </Row>
    </Stack>
  );
}
