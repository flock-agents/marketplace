import { AppShell, AgentChat, useApp, useDeepRoute, useHashRoute, label, customPages, type AppShellProps } from "./flock/ui";
import "./fields";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["What has gone quiet?", "What is due this week?", "What should I follow up on first?"];

/** The pages are `pages/table.json` and `pages/board.json`, drawn by AppShell; a deal opens as its own page. The chat follows
 *  the open deal. */
export default function App() {
  const app = useApp();
  const open = useDeepRoute();
  const pages = customPages([
    { id: "table", label: label("nav.table", "All deals"), icon: "table" },
    { id: "board", label: label("nav.board", "Pipeline"), icon: "kanban" },
  ]);
  const [page, go] = useHashRoute("table", pages.map((p) => p.id));
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "briefcase"} accent={app.display.accent as AppShellProps["accent"]}
      nav="auto" pages={pages} current={page} onNavigate={go}
      chat={{
        placement: "side",
        render: () => (
          <AgentChat
            placement="side"
            context={open?.kind === "row" ? { table: open.table, id: open.id, label: `this ${label("noun.one", "deal")}` } : null}
            starters={app.display.starters ?? STARTERS}
          />
        ),
      }}
    >
      {null}
    </AppShell>
  );
}
