import { defineTableFields, type ColumnSpec } from "./flock/ui";

export interface Task {
  id: string; label: string; group_name: string | null; done: boolean | null; who: string | null; due: string | null;
  created_at: string; updated_at: string; updated_by: string | null;
}

/** Every field of an item, named once: the page's blocks, the row page and any page the owner adds read them. */
defineTableFields<Task>("tasks", (): ColumnSpec<Task>[] => [
  { key: "label", label: "Item", width: "wide" },
  { key: "group_name", label: "Group" },
  { key: "who", label: "Who", kind: "person" },
  { key: "due", label: "Due", kind: "date" },
  { key: "done", label: "Done", kind: "checkbox" },
]);
