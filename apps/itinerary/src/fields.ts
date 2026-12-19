import { defineTableFields, type ColumnSpec } from "./flock/ui";
import { KINDS, PEOPLE, STATUSES } from "../server/db/constants";

export interface PlanItem { id: string; day: string; time: string | null; kind: string; title: string; detail: string | null }
export interface Booking { id: string; what: string; ref: string | null; when: string | null; status: string; cost: number | null; plan_id: string | null }
export interface PackItem { id: string; item: string; who: string; packed: boolean | null }
export interface BudgetRow { id: string; category: string; spent: number | null; limit_amount: number }

const STATUS_TONES = { Confirmed: "success", Pending: "warning", Cancelled: "danger" } as const;
/** Plan kinds: the word shown, the tone and the icon of each. */
const KIND_LABELS = { flight: "Flight", stay: "Stay", food: "Food", do: "Activity" };
const KIND_TONES = { flight: "info", stay: "accent", food: "warning", do: "success" } as const;
const KIND_ICONS = { flight: "plane", stay: "bed-double", food: "utensils", do: "sun" };

/** Every field of each table, named once: the pages' blocks, a row's own page and any page the owner adds read them. The
 *  plan item a booking books takes its kind (a link) from flock.app.json `customize`. */
defineTableFields<PlanItem>("plan", (): ColumnSpec<PlanItem>[] => [
  { key: "title", label: "What", width: "wide" },
  { key: "day", label: "Day", kind: "date" },
  { key: "time", label: "Time" },
  { key: "kind", label: "Kind", kind: "select", options: [...KINDS], labels: KIND_LABELS, tones: KIND_TONES, icons: KIND_ICONS },
  { key: "detail", label: "Detail", width: "wide" },
]);
defineTableFields<Booking>("bookings", (): ColumnSpec<Booking>[] => [
  { key: "what", label: "What", width: "wide" },
  { key: "status", label: "Status", kind: "select", options: [...STATUSES], tones: STATUS_TONES },
  { key: "when", label: "Date", kind: "date" },
  { key: "cost", label: "Cost", kind: "money", align: "end" },
  { key: "ref", label: "Reference" },
  { key: "plan_id", label: "Plan item" },
]);
defineTableFields<PackItem>("packing", (): ColumnSpec<PackItem>[] => [
  { key: "item", label: "Item", width: "wide" },
  { key: "who", label: "Who", kind: "select", options: [...PEOPLE] },
  { key: "packed", label: "Packed", kind: "checkbox" },
]);
defineTableFields<BudgetRow>("trip_budget", (): ColumnSpec<BudgetRow>[] => [
  { key: "category", label: "Category", width: "wide" },
  { key: "spent", label: "Spent", kind: "money", align: "end" },
  { key: "limit_amount", label: "Limit", kind: "money", align: "end" },
]);
