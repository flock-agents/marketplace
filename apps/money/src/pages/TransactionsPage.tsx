import { useState } from "react";
import { Button, DataView, Empty, Form, InlinePanel, Page, useAccess, useTable, label, customFields } from "../flock/ui";
import { TRANSACTION_FIELDS, toTransaction, type Selected, type Transaction } from "./shared";

/** The transactions as a list: the merchant, with the date and category under it and the signed amount at the right. */
export function TransactionsPage({ onSelect }: { onSelect: (s: Selected) => void }) {
  const [adding, setAdding] = useState(false);
  const { mayEdit } = useAccess();
  const list = useTable<Transaction>("transactions", { limit: 1 });   // its create() adds a row; the list below loads its own
  const add = async (v: Record<string, any>) => {
    await list.create(toTransaction(v));
    setAdding(false);
  };
  return (
    <Page title={label("title.transactions", "Transactions")} actions={mayEdit ? <Button variant="app" icon="plus" onClick={() => setAdding(true)}>Add</Button> : undefined}>
      {adding && mayEdit ? (
        <InlinePanel label="New transaction" onClose={() => setAdding(false)}>
          <Form
            fields={customFields("transactions", TRANSACTION_FIELDS)}
            initial={{ direction: "Spent" }} submitLabel="Add" onSubmit={add} onCancel={() => setAdding(false)}
          />
        </InlinePanel>
      ) : null}
      <DataView<Transaction>
        id="all_transactions" table="transactions" name="Transactions" searchPlaceholder="Search merchants"
        view={{ layout: "list", properties: ["merchant", "date", "category", "amount"], sort: "-date" }}
        onOpen={(t) => onSelect(t ? { table: "transactions", id: t.id, label: t.merchant } : null)}
        empty={<Empty title="No transactions" hint="Add one, or ask the assistant to." object="receipt" />}
      />
    </Page>
  );
}
