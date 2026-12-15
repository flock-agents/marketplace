import { DataView, defineTableFields, type BlockView, type ColumnSpec } from "../flock/ui";
import type { Task } from "./shared";

/** Every field of an item, named once: the table, its filters and the opened item read them. */
const TASK_FIELDS: ColumnSpec<Task>[] = [
  { key: "label", label: "Item", width: "wide" },
  { key: "group_name", label: "Group" },
  { key: "who", label: "Who", kind: "person" },
  { key: "due", label: "Due", kind: "date" },
  { key: "done", label: "Done", kind: "checkbox" },
];
defineTableFields<Task>("tasks", () => TASK_FIELDS);

/** Every item in the order it was added, as the list shows them. */
const ALL_ITEMS: BlockView = { layout: "table", properties: ["label", "group_name", "who", "due", "done"], sort: "created_at" };

/** Edit items: every item as a table that edits in place. Open shows one item with every field and Delete. */
export function ManageItems() {
  return <DataView<Task> id="all_items" table="tasks" name="All items" view={ALL_ITEMS} searchPlaceholder="Search the items" />;
}
