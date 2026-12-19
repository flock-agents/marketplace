import { AppShell, AgentChat, useApp, useDeepRoute, useHashRoute, label, customPages, type AppShellProps } from "./flock/ui";
import { OverviewPage } from "./pages/OverviewPage";
import "./fields";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["What changed today?", "Add a number to track", "What happened this week?"];

/** Overview is code (the newest reading of each number and its trend). Recent and Readings are page files (`pages/`), drawn
 *  by AppShell, as are the owner's own pages; an event or a reading opens as its own page. */
export default function App() {
  const app = useApp();
  const open = useDeepRoute();
  const pages = customPages([
    { id: "overview", label: label("nav.overview", "Overview"), icon: "layout-dashboard" },
    { id: "recent", label: label("nav.recent", "Recent"), icon: "list" },
    { id: "readings", label: label("nav.readings", "Readings"), icon: "table" },
  ]);
  const [page, go] = useHashRoute("overview", pages.map((p) => p.id));
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "globe"} accent={app.display.accent as AppShellProps["accent"]}
      nav="auto" pages={pages} current={page} onNavigate={go}
      chat={{
        placement: "side",
        render: () => (
          <AgentChat
            placement="side"
            context={open?.kind === "row" ? { table: open.table, id: open.id, label: open.table === "events" ? "this event" : "this reading" } : null}
            starters={app.display.starters ?? STARTERS}
          />
        ),
      }}
    >
      {page === "overview" ? <OverviewPage /> : null}
    </AppShell>
  );
}
