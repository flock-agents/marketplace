import { DataView, Empty, Page, StatStrip, useTable, label } from "../flock/ui";
import type { BudgetRow } from "./shared";

/** The budget by category, and the bookings that cost something, most expensive first: two blocks over two tables. */
export function BudgetPage() {
  const budget = useTable<BudgetRow>("trip_budget", { limit: 100 });
  const spent = budget.rows.reduce((n, r) => n + (r.spent ?? 0), 0);
  const limit = budget.rows.reduce((n, r) => n + r.limit_amount, 0);
  return (
    <Page title={label("title.budget", "Budget")} subtitle="Spent against what we planned for each part of the trip">
      {budget.rows.length ? (
        <StatStrip stats={[
          { label: "spent", value: spent, kind: "money" },
          { label: "planned", value: limit, kind: "money" },
          { label: limit >= spent ? "left" : "over", value: Math.abs(limit - spent), kind: "money" },
        ]} />
      ) : null}
      <DataView<BudgetRow> id="budget_by_category" table="trip_budget" name="By category" note="Budget" heading tools={false}
        view={{ layout: "table", properties: ["category", "spent", "limit_amount"] }}
        empty={<Empty title="No budget yet" hint="Ask the assistant to set a limit for flights, stay and food." object="plane" />} />
      <DataView id="bookings_with_cost" table="bookings" name="Bookings with a cost" note="Bookings" heading tools={false}
        view={{ layout: "table", properties: ["what", "cost", "status"], filter: [{ field: "cost", op: "gt", value: 0 }], sort: "-cost" }}
        empty={<Empty title="Nothing paid for yet" hint="Bookings with a cost show here." object="plane" />} />
    </Page>
  );
}
