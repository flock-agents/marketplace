import { Button, Callout, formatINR, Empty, Page, Progress, Section, Skeleton, useTable, label, isSample, SampleChip, Stack, Row, openRow } from "../flock/ui";
import { shortDate, type Goal } from "./shared";

/** A goal past its target is a success, not an overspend: the bar stops at full and the label says reached. */
const labelOf = (g: Goal) => [g.goal, g.saved >= g.target ? (g.saved > g.target ? `reached · ${formatINR(g.saved - g.target, { compact: true })} over` : "reached") : null, g.by ? `by ${shortDate(g.by)}` : null].filter(Boolean).join(" · ");

/** A bar per goal. Open shows the goal as its own page: every field, its notes, Delete. Stays code: each bar is the goal's
 *  saved over its target, which no page block draws per row yet. */
export function GoalsPage() {
  const list = useTable<Goal>("goals", { sort: "by", limit: 100 });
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
                  <Button size="sm" variant="ghost" icon="square-arrow-out-up-right" onClick={() => openRow("goals", g.id)}>Open</Button>
                </Row>
              ))}
            </Stack>
          </Section>
        )}
    </Page>
  );
}
