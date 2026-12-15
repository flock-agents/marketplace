import { useState } from "react";
import { Button, DataView, Empty, Form, InlinePanel, Page, useAccess, useTable, label } from "../flock/ui";
import { PACK_FIELDS, type PackItem } from "./shared";

/** What to pack, a list by who carries it: tick an item packed right in the list. Add opens a small form (item, and who). */
export function PackingPage() {
  const all = useTable<PackItem>("packing", { limit: 500 });
  const { mayEdit } = useAccess();
  const [adding, setAdding] = useState(false);
  const left = all.rows.filter((i) => !i.packed).length;
  const add = async (v: Record<string, any>) => { await all.create({ ...v, packed: false } as Partial<PackItem>); setAdding(false); };
  return (
    <Page title={label("title.packing", "Packing")} subtitle={all.rows.length ? `${left} left to pack` : undefined}
      actions={mayEdit ? <Button variant="app" icon="plus" onClick={() => setAdding(true)}>Add</Button> : undefined}>
      {adding ? (
        <InlinePanel label="New packing item" onClose={() => setAdding(false)}>
          <Form fields={PACK_FIELDS} submitLabel="Add" onSubmit={add} onCancel={() => setAdding(false)} />
        </InlinePanel>
      ) : null}
      <DataView<PackItem> id="packing_list" table="packing" name={label("title.packing", "Packing")}
        view={{ layout: "list", properties: ["item", "packed"], groupBy: "who", sort: "item" }}
        onAdd={mayEdit ? () => setAdding(true) : undefined}
        empty={<Empty title="Nothing to pack yet" hint="Add the first item, or ask the assistant to." object="plane" />} />
    </Page>
  );
}
