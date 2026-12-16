import { AppShell, AgentChat, useApp, useDeepRoute, useHashRoute, label, customPages, type AppShellProps } from "./flock/ui";
import "./fields";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["What is planned for tomorrow?", "What's left to book?", "Plan a rainy-day backup for Sunday"];

/** Each page is a page file (`pages/<id>.json`), drawn by AppShell; a row opens as its own page. The chat follows the
 *  open row. */
export default function App() {
  const app = useApp();
  const open = useDeepRoute();
  const pages = customPages([
    { id: "plan", label: label("nav.plan", "Plan"), icon: "calendar-days" },
    { id: "bookings", label: label("nav.bookings", "Bookings"), icon: "ticket" },
    { id: "packing", label: label("nav.packing", "Packing"), icon: "luggage" },
    { id: "budget", label: label("nav.budget", "Budget"), icon: "wallet" },
  ]);
  const [page, go] = useHashRoute("plan", pages.map((p) => p.id));
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "plane"} accent={(app.display.accent ?? "blue") as AppShellProps["accent"]}
      nav="auto" pages={pages} current={page} onNavigate={go}
      chat={{
        placement: "side",
        render: () => (
          <AgentChat
            placement="side"
            context={open?.kind === "row" ? { table: open.table, id: open.id, label: "this row" } : null}
            starters={app.display.starters ?? STARTERS}
          />
        ),
      }}
    >
      {null}
    </AppShell>
  );
}
