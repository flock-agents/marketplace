import { useState } from "react";
import { Chart, DataView, Empty, Form, InlinePanel, Page, Section, StatStrip, useAccess, useTable, label, customFields } from "../flock/ui";
import { HOLDING_FIELDS, type Holding, type Selected } from "./shared";

/** The holdings as a table that edits in place. Every field is required, so "+ New" opens the Add form. */
export function InvestmentsPage({ onSelect }: { onSelect: (s: Selected) => void }) {
  const list = useTable<Holding>("holdings", { sort: "-value", limit: 200 });
  const { mayEdit } = useAccess();
  const [adding, setAdding] = useState(false);
  const byKind = new Map<string, number>();
  for (const h of list.rows) byKind.set(h.kind, (byKind.get(h.kind) ?? 0) + h.value);
  const worth = list.rows.reduce((a, h) => a + h.value, 0), invested = list.rows.reduce((a, h) => a + h.invested, 0);
  return (
    <Page title={label("title.investments", "Investments")} subtitle={`${list.rows.length} ${list.rows.length === 1 ? "holding" : "holdings"}`}>
      {list.rows.length ? (
        <StatStrip stats={[
          { label: "worth today", value: worth, kind: "compact" },
          { label: "invested", value: invested, kind: "compact" },
          { label: "gain", value: worth - invested, kind: "compact" },
        ]} />
      ) : null}
      <Section title="Where the money is">
        <Chart type="share" kind="compact" data={[...byKind].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }))} series={[{ key: "value", label: "Value" }]} />
      </Section>
      {adding && mayEdit ? (
        <InlinePanel label="New holding" onClose={() => setAdding(false)}>
          <Form fields={customFields("holdings", HOLDING_FIELDS)} submitLabel="Add" onCancel={() => setAdding(false)}
            onSubmit={async (v) => { await list.create(v as Partial<Holding>); setAdding(false); }} />
        </InlinePanel>
      ) : null}
      <DataView<Holding>
        id="all_holdings" table="holdings" name="Holdings" searchPlaceholder="Search holdings"
        view={{ layout: "table", properties: ["name", "kind", "invested", "value"], sort: "-value" }}
        onAdd={() => setAdding(true)}
        onOpen={(h) => onSelect(h ? { table: "holdings", id: h.id, label: h.name } : null)}
        empty={<Empty title="No investments yet" hint="Ask the assistant to add what you hold." object="receipt" />}
      />
    </Page>
  );
}
