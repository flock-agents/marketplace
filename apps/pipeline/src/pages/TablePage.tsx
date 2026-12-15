import { Callout, DataView, Empty, Page, StatStrip, useTable, label } from "../flock/ui";
import { anyValue, many, one, selectedOf, valueByStage, type Deal, type Selected } from "./shared";

/** All deals: one table that edits in place. "+ New" adds a deal (only its name is required); Open shows every field. */
export function TablePage({ onSelect }: { onSelect: (s: Selected) => void }) {
  const all = useTable<Deal>("deals", { limit: 500 });   // the numbers above the table ignore any filter
  const titled = label("title.table", "All deals");
  const allTitle = titled === "All deals" ? `All ${many()}` : titled;   // follows a renamed noun unless the title itself was reworded
  return (
    <Page title={allTitle} subtitle={`${all.rows.length}${all.hasMore ? "+" : ""} ${all.rows.length === 1 && !all.hasMore ? one() : many()}`}>
      {all.error ? <Callout tone="danger" title="Couldn't load the totals">{all.error}</Callout> : anyValue(all.rows) ? <StatStrip stats={valueByStage(all.rows)} /> : null}
      <DataView<Deal> id="all_deals" table="deals" name={allTitle} searchPlaceholder={`Search ${many()}`}
        view={{ layout: "table", properties: ["title", "stage", "owner", "value", "next_step", "due"], sort: "due" }}
        onOpen={(d) => onSelect(selectedOf(d))}
        empty={<Empty title={`No ${many()}`} hint="Add one with + New, or ask the assistant to." object="briefcase" />} />
    </Page>
  );
}
