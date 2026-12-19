import { defineTableFields, type ColumnSpec } from "./flock/ui";
import { KINDS } from "../server/db/constants";

export interface Entry {
  id: string; name: string; kind: string; image: string | null; phone: string | null; url: string | null;
  notes: string | null; created_at: string; updated_at: string; updated_by: string | null;
}

/** Every field of an entry, named once: the gallery, the row page and any page the owner adds read them. The kinds are
 *  suggestions; an entry may have any kind. */
defineTableFields<Entry>("entries", (): ColumnSpec<Entry>[] => [
  { key: "name", label: "Name", width: "wide" },
  { key: "kind", label: "Kind", kind: "select", options: [...KINDS] },
  { key: "phone", label: "Phone", kind: "phone" },
  { key: "url", label: "Website", kind: "url" },
  { key: "image", label: "Picture link", kind: "url" },
  { key: "notes", label: "Notes", width: "wide", wrap: true },
]);
