import { useState } from "react";
import { Button, DataView, Empty, Form, InlinePanel, Page, useAccess, useTable, label, customFields } from "../flock/ui";
import { countText, customerGstinProblem } from "../../server/db/constants";
import { cap, many, one, type Customer, type Selected } from "./shared";

const FIELDS = [
  { type: "text", name: "name", label: "Name", required: true },
  { type: "text", name: "gstin", label: "GSTIN (15 characters)", placeholder: "29AABCT5521M1ZP" },
  { type: "text", name: "email", label: "Email" },
  { type: "text", name: "phone", label: "Phone" },
  { type: "longtext", name: "address", label: "Address" },
] as const;

/** The people billed, as a list: the name, with the phone and GSTIN under it. Open shows one to edit any field or delete it. */
export function CustomersPage({ onSelect }: { onSelect: (s: Selected) => void }) {
  const [adding, setAdding] = useState(false);
  const { mayEdit } = useAccess();
  const list = useTable<Customer>("customers", { sort: "name" });   // the count in the subtitle and create(); the list below loads its own
  const [errors, setErrors] = useState<Record<string, string>>({});
  const close = () => { setAdding(false); setErrors({}); };
  const add = async (values: Record<string, any>) => {
    const bad = customerGstinProblem(values.gstin); if (bad) { setErrors({ gstin: bad }); return; }
    setErrors({});
    await list.create({ ...values, gstin: values.gstin ? String(values.gstin).trim().toUpperCase() : null } as Partial<Customer>); setAdding(false);
  };
  const title = label("title.customers", "Customers") === "Customers" ? cap(many()) : label("title.customers", "Customers");
  return (
    <Page title={title} subtitle={countText(list.rows.length, list.hasMore, one(), many())} actions={mayEdit ? <Button variant="app" icon="plus" onClick={() => setAdding(true)}>Add</Button> : undefined}>
      {adding && mayEdit ? (
        <InlinePanel label={`New ${one()}`} onClose={close}>
          <Form fields={customFields("customers", [...FIELDS])} errors={errors} submitLabel="Add" onSubmit={add} onCancel={close} />
        </InlinePanel>
      ) : null}
      <DataView<Customer>
        id="all_customers" table="customers" name={title} searchPlaceholder={`Search ${many()}`}
        view={{ layout: "list", properties: ["name", "phone", "gstin"], sort: "name" }}
        onOpen={(c) => onSelect(c ? { table: "customers", id: c.id, label: c.name } : null)}
        empty={<Empty title={`No ${many()}`} hint="Add the people you bill, or ask the assistant to." object="handshake" action={mayEdit ? <Button onClick={() => setAdding(true)}>Add a {one()}</Button> : undefined} />}
      />
    </Page>
  );
}
