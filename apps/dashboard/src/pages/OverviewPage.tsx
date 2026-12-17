import { useState } from "react";
import { Chart, Empty, ErrorCard, Page, Section, Skeleton, StatStrip, Tabs, View, useTable, label } from "../flock/ui";
import { deltaOf, kindOf, latestPerLabel, localDate, statValue, whenText, type Metric } from "./shared";

/** The newest reading of each label, one label's trend with its last readings, and the latest events. Stays code: "the newest
 *  reading of each label" and a trend per label are worked out here, which no page block does. Every reading and every event
 *  are the page files `readings` and `recent`; the short lists here are fixed views of the same tables (a row opens as its page). */
export function OverviewPage() {
  const [picked, setPicked] = useState<string | null>(null);
  // The page reads the newest 500 readings; a label with no reading among them drops off the strip, so agents post every label together.
  const metrics = useTable<Metric>("metrics", { sort: "-created_at", limit: 500 });
  if (metrics.error) return <Page title={label("title.overview", "Dashboard")}><ErrorCard title="Couldn't load the numbers" message={metrics.error} onRetry={metrics.refetch} /></Page>;
  if (metrics.loading && metrics.rows.length === 0) return <Page title={label("title.overview", "Dashboard")}><Skeleton variant="card" lines={5} /></Page>;
  const latest = latestPerLabel(metrics.rows).slice(0, 5);
  const shown = latest.find((m) => m.label === picked)?.label ?? latest[0]?.label;
  const mine = metrics.rows.filter((m) => m.label === shown);   // newest first
  const trend = [...mine].reverse();                            // oldest first for the line
  const unit = mine[0]?.unit ?? null;
  const perDay = new Map<string, number>();
  for (const m of trend) perDay.set(localDate(m.created_at), (perDay.get(localDate(m.created_at)) ?? 0) + 1);
  const pointLabel = (m: Metric) => whenText(m.created_at, (perDay.get(localDate(m.created_at)) ?? 0) > 1);   // the time only when a day has several points
  const newest = latest.reduce((a, m) => (m.created_at > a ? m.created_at : a), "");
  const k = kindOf(unit);
  return (
    <Page title={label("title.overview", "Dashboard")} subtitle={newest ? `Updated ${whenText(newest)}` : undefined}>
      {latest.length >= 2 ? (
        <StatStrip stats={latest.map((m) => ({ label: m.label, ...statValue(m), delta: deltaOf(metrics.rows, m.label) ?? undefined, hint: m.unit ? `in ${m.unit}` : undefined }))} />
      ) : null}
      {latest.length === 0 ? <Empty title="No numbers yet" hint="Ask the assistant to start posting readings, or add a row to metrics." object="globe" /> : (
        <>
          <Section title="Trend">
            {latest.length > 1 ? <Tabs tabs={latest.map((m) => ({ id: m.label, label: m.label }))} value={shown!} onChange={setPicked} /> : null}
            <Chart type="line" kind={k === "number" ? undefined : k} data={trend.map((m) => ({ label: pointLabel(m), [shown!]: m.value }))} series={[{ key: shown!, label: shown!, tone: "accent" }]} />
          </Section>
          {/* The value in the label's own format: rupees as money (₹34,600), a % as a share, minutes; any other unit after it (kg). */}
          <View key={shown} id="overview_readings" table="metrics" heading={`${shown} readings`} chrome="none" limit={5}
            {...(k === "number" ? {} : { kinds: { value: k } })}
            view={{ layout: "list", properties: k === "number" && unit ? ["value", "unit", "created_at"] : ["value", "created_at"], sort: "-created_at", filter: [{ field: "label", op: "eq", value: shown }] }} />
        </>
      )}
      <View id="overview_recent" table="events" heading="Recent" chrome="none" limit={8}
        view={{ layout: "list", properties: ["title", "at", "kind"], sort: "-at" }} />
    </Page>
  );
}
