import { Button, Callout, formatINR, Empty, Page, Progress, RecordView, Section, Skeleton, useAccess, useReadOnlyColumns, useTable, label, isSample, SampleChip, Stack, Row, customColumns } from "../flock/ui";
import { GOAL_COLUMNS, shortDate, type Goal, type Selected } from "./shared";

/** A goal past its target is a success, not an overspend: the bar stops at full and the label says reached. */
const labelOf = (g: Goal) => [g.goal, g.saved >= g.target ? (g.saved > g.target ? `reached · ${formatINR(g.saved - g.target, { compact: true })} over` : "reached") : null, g.by ? `by ${shortDate(g.by)}` : null].filter(Boolean).join(" · ");

/** A bar per goal. Open shows the goal on its own (a modal, a full page on phones) to edit any field or delete it. */
export function GoalsPage({ selected, onSelect }: { selected: Selected; onSelect: (s: Selected) => void }) {
  const list = useTable<Goal>("goals", { sort: "by", limit: 100 });
  const { mayEdit } = useAccess();
  const readOnly = useReadOnlyColumns("goals");
  const opened = selected?.table === "goals" ? list.rows.find((g) => g.id === selected.id) ?? null : null;
  return (
    <Page title={label("title.goals", "Goals")} subtitle={list.rows.length ? `${list.rows.length} saving for` : undefined}>
      {list.error ? <Callout tone="danger" title="Couldn't load the goals">{list.error}</Callout>
        : list.loading && !list.rows.length ? <Skeleton variant="card" lines={3} />
        : !list.rows.length ? <Empty title="No goals yet" hint="Ask the assistant to set one up." object="receipt" />
        : (
          <Section>
            <Stack gap="lg">
              {list.rows.map((g) => (
                <Row key={g.id} align="end" wrap={false}>
                  <div style={{ flex: 1, minWidth: 0 }}>{isSample(g) ? <SampleChip /> : null}<div className={isSample(g) ? "fl-sample-fade" : undefined}><Progress label={labelOf(g)} value={Math.min(g.saved, g.target)} limit={g.target} kind="compact" /></div></div>
                  <Button size="sm" variant="ghost" icon="square-arrow-out-up-right" onClick={() => onSelect({ table: "goals", id: g.id, label: g.goal })}>Open</Button>
                </Row>
              ))}
            </Stack>
          </Section>
        )}
      <RecordView<Goal>
        open={!!opened} title={opened?.goal ?? ""} row={opened} columns={customColumns("goals", GOAL_COLUMNS)} readOnly={readOnly}
        onChange={mayEdit && opened ? (key, value) => list.update(opened.id, { [key]: value } as Partial<Goal>, { quiet: true }) : undefined}
        onDelete={mayEdit && opened ? () => list.remove(opened.id) : undefined}
        onClose={() => onSelect(null)}
      />
    </Page>
  );
}
