import { useState } from "react";
import { Button, DataView, Form, InlinePanel, Page, Row, Stack, StatStrip, Value, useAccess, useTable, label } from "../flock/ui";
import { anyValue, fields, many, one, selectedOf, shownFields, STAGES, valueByStage, type Deal, type Selected } from "./shared";

/** Pipeline: the deals on a board by stage. Drag a card to move it; Open shows every field. */
export function BoardPage({ onSelect }: { onSelect: (s: Selected) => void }) {
  const all = useTable<Deal>("deals", { limit: 500 });
  const { mayEdit } = useAccess();
  const [adding, setAdding] = useState(false);
  const onBoard = all.rows.filter((d) => STAGES.includes(d.stage));   // a deal with an unknown stage has no lane
  const shown = shownFields();
  const add = async (values: Record<string, any>) => { await all.create(values as Partial<Deal>); setAdding(false); };
  const title = label("title.board", "Pipeline");
  return (
    <Page title={title} subtitle={`${onBoard.length}${all.hasMore ? "+" : ""} ${onBoard.length === 1 && !all.hasMore ? one() : many()} by stage`}
      actions={mayEdit ? <Button variant="app" icon="plus" onClick={() => setAdding(true)}>Add</Button> : undefined} width="full">
      {adding ? (
        <InlinePanel label={`New ${one()}`} onClose={() => setAdding(false)}>
          <Form fields={fields()} initial={{ stage: "Lead" }} submitLabel="Add" onSubmit={add} onCancel={() => setAdding(false)} />
        </InlinePanel>
      ) : null}
      {anyValue(all.rows) ? <StatStrip stats={valueByStage(all.rows)} /> : null}
      <DataView<Deal> id="pipeline" table="deals" name={title} searchPlaceholder={`Search ${many()}`}
        view={{ layout: "board", groupBy: "stage", properties: ["title", "owner", "value", "next_step", "due"] }}
        onOpen={(d) => onSelect(selectedOf(d))}
        card={(d) => (
          <Stack gap="xs">
            <b>{d.title}</b>
            {d.value !== null && d.value !== undefined ? <Value kind="compact" value={d.value} /> : null}
            {d.next_step && shown.has("next_step") ? <span>{d.next_step}</span> : null}
            <Row>
              {shown.has("owner") ? <Value kind="person" value={d.owner} /> : null}
              <Value kind="date" value={d.due} />
            </Row>
          </Stack>
        )} />
    </Page>
  );
}
