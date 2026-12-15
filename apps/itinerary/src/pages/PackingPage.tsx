import { DataView, Empty, Page, useTable, label } from "../flock/ui";
import type { PackItem } from "./shared";

/** What to pack, by who carries it: tick Packed in place, "+ New" under a person adds to their list. */
export function PackingPage() {
  const all = useTable<PackItem>("packing", { limit: 500 });
  const left = all.rows.filter((i) => !i.packed).length;
  return (
    <Page title={label("title.packing", "Packing")} subtitle={all.rows.length ? `${left} left to pack` : undefined}>
      <DataView<PackItem> id="packing_list" table="packing" name={label("title.packing", "Packing")}
        view={{ layout: "table", properties: ["item", "packed"], groupBy: "who", sort: "item" }}
        empty={<Empty title="Nothing to pack yet" hint="Add the first item with + New, or ask the assistant to." object="plane" />} />
    </Page>
  );
}
