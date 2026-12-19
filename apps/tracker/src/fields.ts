import { defineTableFields, type ColumnSpec } from "./flock/ui";
import { PRIORITIES, STATUSES } from "../server/db/constants";

export interface Item {
  id: string; title: string; status: string; owner: string | null; due: string | null; priority: string | null;
  notes: string | null; created_at: string; updated_at: string; updated_by: string | null;
}

const STATUS_TONES = { New: "info", "In progress": "accent", Waiting: "warning", Done: "success" } as const;
const PRIORITY_TONES = { Low: "muted", Normal: "neutral", High: "danger" } as const;

/** Every field of an item, named once: the page's blocks, the row page and any page the owner adds read them. */
defineTableFields<Item>("items", () => [
  { key: "title", label: "Title", width: "wide" },
  { key: "status", label: "Status", kind: "select", tones: STATUS_TONES, options: [...STATUSES] },
  { key: "owner", label: "Owner", kind: "person" },
  { key: "due", label: "Due", kind: "date" },
  { key: "priority", label: "Priority", kind: "select", tones: PRIORITY_TONES, options: [...PRIORITIES] },
  { key: "notes", label: "Notes", width: "wide", wrap: true },
]);
