import { DataView, Empty, Page, StatStrip, defineTableFields, label, useTable, type BlockView, type ColumnSpec } from "../flock/ui";
import { PRIORITIES, PRIORITY_TONES, STATUSES, STATUS_TONES, today, type Item } from "./shared";

/** Every field of an item, named once: the table, its filters and the opened row read them. */
const ITEM_FIELDS: ColumnSpec<Item>[] = [
  { key: "title", label: "Title", width: "wide" },
  { key: "status", label: "Status", kind: "select", tones: STATUS_TONES, options: STATUSES },
  { key: "owner", label: "Owner", kind: "person" },
  { key: "due", label: "Due", kind: "date" },
  { key: "priority", label: "Priority", kind: "select", tones: PRIORITY_TONES, options: PRIORITIES },
  { key: "notes", label: "Notes", width: "wide", wrap: true },
];
defineTableFields<Item>("items", () => ITEM_FIELDS);

/** The list's view: every item by due date, notes kept for the opened row. */
const ALL_ITEMS: BlockView = { layout: "table", properties: ["title", "status", "owner", "due", "priority"], sort: "due" };

export function ListPage({ onOpen }: { onOpen: (row: Item | null) => void }) {
  const all = useTable<Item>("items", { limit: 500 });   // the numbers above the list ignore the view's filter
  const t = today(), weekAhead = today(7);
  const open = all.rows.filter((r) => r.status !== "Done");
  // The numbers come from the first 500 rows. Past that they read "500+" rather than pretend to be exact.
  const n = (count: number): string | number => (all.hasMore ? `${count}+` : count);
  const stats = [
    { label: "open", value: n(open.length) },
    { label: "waiting", value: n(all.rows.filter((r) => r.status === "Waiting").length) },
    { label: "overdue", value: n(open.filter((r) => r.due && r.due < t).length) },
    { label: "due this week", value: n(open.filter((r) => r.due && r.due >= t && r.due <= weekAhead).length) },
  ];
  return (
    <Page title={label("title.list", "Tracker")} subtitle={`${all.hasMore ? `${all.rows.length}+` : all.rows.length} in the list`}>
      <StatStrip stats={stats} />
      <DataView<Item>
        id="all_items" table="items" name="All items" view={ALL_ITEMS} searchPlaceholder="Search the list" onOpen={onOpen}
        empty={<Empty title="Nothing here yet" hint="Ask the assistant to add the first row." object="clipboard" />}
      />
    </Page>
  );
}
