import { AppShell, AgentChat, useApp, useDeepRoute, useHashRoute, label, customPages, type AppShellProps } from "./flock/ui";
import "./fields";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["Find someone by name", "Add an entry from my last email"];

/** The page is `pages/gallery.json`, drawn by AppShell; an entry opens as its own page. The chat follows the open entry. */
export default function App() {
  const app = useApp();
  const open = useDeepRoute();
  const pages = customPages([{ id: "gallery", label: label("nav.gallery", "All"), icon: "layout-grid" }]);
  const [page, go] = useHashRoute("gallery", pages.map((p) => p.id));
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "phone"} accent={app.display.accent as AppShellProps["accent"]}
      nav="auto" pages={pages} current={page} onNavigate={go}
      chat={{
        placement: "side",
        render: () => (
          <AgentChat
            placement="side"
            context={open?.kind === "row" ? { table: open.table, id: open.id, label: "this entry" } : null}
            starters={app.display.starters ?? STARTERS}
          />
        ),
      }}
    >
      {null}
    </AppShell>
  );
}
