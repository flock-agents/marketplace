import { DataView, Empty, Page, useTable, label } from "../flock/ui";
import type { Booking, Selected } from "./shared";

/** Every booking, every field: a table that edits in place. "+ New" adds one (only What is required); Open shows it all. */
export function BookingsPage({ onSelect }: { onSelect: (s: Selected) => void }) {
  const all = useTable<Booking>("bookings", { limit: 500 });
  const pending = all.rows.filter((b) => b.status === "Pending").length;
  return (
    <Page title={label("title.bookings", "Bookings")} subtitle={pending ? `${pending} still to confirm` : "Everything confirmed"}>
      <DataView<Booking> id="all_bookings" table="bookings" name={label("title.bookings", "Bookings")}
        view={{ layout: "table", properties: ["what", "status", "when", "cost", "ref"], sort: "when" }}
        onOpen={(b) => onSelect(b ? { table: "bookings", id: b.id, label: b.what } : null)}
        empty={<Empty title="No bookings yet" hint="Add a flight or a stay with + New, or ask the assistant to." object="plane" />} />
    </Page>
  );
}
