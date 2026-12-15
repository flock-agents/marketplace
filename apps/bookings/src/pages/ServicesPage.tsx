import { Callout, DataView, Empty, Page, defineTableFields, label, type BlockView, type ColumnSpec } from "../flock/ui";
import type { Selected, Service } from "./shared";

/** Every field of a service, named once: the table, its filters and the opened service read them. */
const SERVICE_FIELDS: ColumnSpec<Service>[] = [
  { key: "name", label: "Service", width: "wide" },
  { key: "minutes", label: "Takes", kind: "minutes" },
  { key: "price", label: "Price", kind: "money", align: "end" },
];
defineTableFields<Service>("services", () => SERVICE_FIELDS);

const ALL_SERVICES: BlockView = { layout: "table", properties: ["name", "minutes", "price"], sort: "name" };

/** What people can book: a table that edits in place. A new service takes 30 minutes until its time is changed. */
export function ServicesPage({ onSelect }: { onSelect: (s: Selected) => void }) {
  return (
    <Page title={label("title.services", "Services")} subtitle="What people can book, and how long each takes">
      <DataView<Service>
        id="all_services" table="services" name="All services" view={ALL_SERVICES} searchPlaceholder="Search services"
        onOpen={(s) => onSelect(s && { table: "services", id: s.id, label: s.name })}
        recordExtra={() => <Callout tone="muted" icon="clock">A new time applies to new bookings. Bookings already made keep the time they were booked for.</Callout>}
        empty={<Empty title="No services yet" hint="Ask the assistant to add what you offer, such as a consultation." object="calendar" />}
      />
    </Page>
  );
}
