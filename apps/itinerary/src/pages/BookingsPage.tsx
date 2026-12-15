import { useState } from "react";
import { Button, Empty, Form, InlinePanel, Page, Table, useTable, label, customColumns, customFields, type ColumnSpec } from "../flock/ui";
import { RowPanel } from "./RowPanel";
import { BOOKING_FIELDS, STATUS_TONES, type Booking, type Selected } from "./shared";

export function BookingsPage({ selected, onSelect }: { selected: Selected; onSelect: (s: Selected) => void }) {
  const list = useTable<Booking>("bookings", { sort: "when" });
  const [adding, setAdding] = useState(false);
  const add = async (v: Record<string, any>) => { await list.create(v as Partial<Booking>); setAdding(false); };
  const pending = list.rows.filter((b) => b.status === "Pending").length;
  return (
    <Page title={label("title.bookings", "Bookings")} subtitle={pending ? `${pending} still to confirm` : "Everything confirmed"} actions={<Button variant="app" icon="plus" onClick={() => setAdding(true)}>Add</Button>}>
      {adding ? (
        <InlinePanel label="New booking" onClose={() => setAdding(false)}>
          <Form
            fields={customFields("bookings", BOOKING_FIELDS)}
            initial={{ status: "Pending" }} submitLabel="Add" onSubmit={add} onCancel={() => setAdding(false)}
          />
        </InlinePanel>
      ) : null}
      <Table
        // The picked row opens in place, under the row itself.
        expanded={selected?.table === "bookings" ? {
          at: selected.id, label: selected.label, onClose: () => onSelect(null),
          content: (
            <RowPanel<Booking>
              key={selected.id} table="bookings" id={selected.id} noun="Booking" onClose={() => onSelect(null)}
              heading={(b) => b.what}
              detail={(b) => [
                { label: "Status", value: b.status, kind: "select", tones: STATUS_TONES, field: "status" }, { label: "Date", value: b.when, kind: "date", field: "when" },
                { label: "Cost", value: b.cost, kind: "money", field: "cost" }, { label: "Reference", value: b.ref, field: "ref" },
              ]}
              fields={BOOKING_FIELDS}
            />
          ),
        } : null}
        rows={list.rows} loading={list.loading} error={list.error} hasMore={list.hasMore} onLoadMore={list.loadMore}
        selectedId={selected?.table === "bookings" ? selected.id : undefined}
        onRowClick={(b) => onSelect(selected?.id === b.id ? null : { table: "bookings", id: b.id, label: b.what })}
        empty={<Empty title="No bookings yet" hint="Add a flight or a stay, or ask the assistant to." object="plane" />}
        columns={customColumns<ColumnSpec<Booking>>("bookings", [
          { key: "what", label: "Booking", width: "wide" },
          { key: "status", label: "Status", kind: "select", tones: STATUS_TONES },
          { key: "cost", label: "Cost", kind: "money", align: "end" },
          { key: "when", label: "Date", kind: "date" },
          { key: "ref", label: "Reference" },
        ])}
      />
    </Page>
  );
}
