import { AppShell, AgentChat, useApp, useDeepRoute, useHashRoute, label, customPages, type AppShellProps } from "./flock/ui";
import "./fields";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["What is overdue?", "Add an item from my last email"];

/** The page is `pages/list.json`, drawn by AppShell; a row opens as its own page. The chat follows the open row. */
export default function App() {
  const app = useApp();
  const open = useDeepRoute();
  const pages = customPages([{ id: "list", label: label("nav.list", "All"), icon: "list" }]);
  const [page, go] = useHashRoute("list", pages.map((p) => p.id));
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "clipboard"} accent={app.display.accent as AppShellProps["accent"]}
      nav="auto" pages={pages} current={page} onNavigate={go}
      chat={{
        placement: "side",
        render: () => (
          <AgentChat
            placement="side"
            context={open?.kind === "row" ? { table: open.table, id: open.id, label: "this item" } : null}
            starters={app.display.starters ?? STARTERS}
          />
        ),
      }}
    >
      {null}
    </AppShell>
  );
}
