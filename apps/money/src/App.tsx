import { useEffect, useState } from "react";
import { AppShell, AgentChat, useApp, useDeepRoute, useHashRoute, label, customPages, type AppShellProps } from "./flock/ui";
import { OverviewPage } from "./pages/OverviewPage";
import { BudgetsPage } from "./pages/BudgetsPage";
import { GoalsPage } from "./pages/GoalsPage";
import type { Selected } from "./pages/shared";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["Why is travel over budget?", "How much can we invest this month?", "Compare with last month"];

/** Overview, Budgets and Goals are code (the month totals and budget status come from the server). Transactions and
 *  Investments are page files (`pages/`), drawn by AppShell, as are the owner's own pages; a row opens as its own page. */
export default function App() {
  const app = useApp();
  const open = useDeepRoute();
  const [page, go] = useHashRoute("overview");
  const [selected, setSelected] = useState<Selected>(null);
  useEffect(() => setSelected(null), [page]);   // the chat follows the page: a row picked elsewhere is not what the viewer is looking at now
  const pages = customPages([
    { id: "overview", label: label("nav.overview", "Overview"), icon: "layout-dashboard" },
    { id: "transactions", label: label("nav.transactions", "Transactions"), icon: "arrow-left-right" },
    { id: "budgets", label: label("nav.budgets", "Budgets"), icon: "gauge" },
    { id: "investments", label: label("nav.investments", "Investments"), icon: "trending-up" },
    { id: "goals", label: label("nav.goals", "Goals"), icon: "target" },
  ]);
  const shown = pages.some((p) => p.id === page) ? page : "overview";   // a page the owner hid opens the overview instead
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "receipt"} accent={(app.display.accent ?? "teal") as AppShellProps["accent"]}
      nav="auto" pages={pages} current={shown} onNavigate={go}
      chat={{
        placement: "side",
        render: () => (
          <AgentChat
            placement="side"
            context={open?.kind === "row" ? { table: open.table, id: open.id, label: "this row" } : selected}
            starters={app.display.starters ?? STARTERS}
          />
        ),
      }}
    >
      {shown === "budgets" ? <BudgetsPage />
        : shown === "goals" ? <GoalsPage />
        : shown === "overview" ? <OverviewPage selected={selected} onSelect={setSelected} />
        : null}
    </AppShell>
  );
}
