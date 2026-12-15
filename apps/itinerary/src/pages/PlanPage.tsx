import { useState } from "react";
import { Button, DataView, Empty, Form, InlinePanel, Page, useAccess, useTable, label, customFields } from "../flock/ui";
import { PLAN_FIELDS, normaliseTime, type PlanItem, type Selected } from "./shared";

/** The trip day by day: a list grouped by day, each thing at its time. Add opens the full form (day, kind and what are needed). */
export function PlanPage({ onSelect }: { onSelect: (s: Selected) => void }) {
  const all = useTable<PlanItem>("plan", { limit: 500 });
  const { mayEdit } = useAccess();
  const [adding, setAdding] = useState(false);
  const add = async (v: Record<string, any>) => { await all.create({ ...v, time: normaliseTime(v.time) } as Partial<PlanItem>); setAdding(false); };
  return (
    <Page title={label("title.plan", "Plan")} subtitle={`${all.rows.length} ${all.rows.length === 1 ? "thing" : "things"}, day by day`}
      actions={mayEdit ? <Button variant="app" icon="plus" onClick={() => setAdding(true)}>Add</Button> : undefined}>
      {adding ? (
        <InlinePanel label="New plan item" onClose={() => setAdding(false)}>
          <Form fields={customFields("plan", PLAN_FIELDS)} initial={{ kind: "do" }} submitLabel="Add" onSubmit={add} onCancel={() => setAdding(false)} />
        </InlinePanel>
      ) : null}
      <DataView<PlanItem> id="plan_by_day" table="plan" name={label("title.plan", "Plan")}
        view={{ layout: "list", properties: ["title", "time", "kind", "detail"], groupBy: "day", sort: "day,time" }}
        onOpen={(r) => onSelect(r ? { table: "plan", id: r.id, label: r.title } : null)} onAdd={() => setAdding(true)}
        empty={<Empty title="Nothing planned yet" hint="Add a flight, a stay or a dinner, or ask the assistant to." object="plane" />} />
    </Page>
  );
}
