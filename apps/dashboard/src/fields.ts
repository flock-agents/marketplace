import { defineTableFields } from "./flock/ui";
import { KINDS } from "../server/db/constants";
import { KIND_TONES, type DashEvent, type Metric } from "./pages/shared";

/** Every field of a reading and an event, named once: the page blocks, a row's own page and any page the owner adds read them. */
defineTableFields<Metric>("metrics", () => [
  { key: "label", label: "Number", width: "wide" },
  { key: "value", label: "Value", kind: "number", align: "end" },
  { key: "unit", label: "Unit" },
  { key: "created_at", label: "Read at", kind: "date" },
]);
defineTableFields<DashEvent>("events", () => [
  { key: "title", label: "What happened", width: "wide", wrap: true },
  { key: "at", label: "When", kind: "date" },
  { key: "kind", label: "Kind", kind: "select", tones: KIND_TONES, options: [...KINDS] },
]);
