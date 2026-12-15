import { useEffect, useState } from "react";
import { AppShell, AgentChat, useApp, useHashRoute, label, customPages, type AppShellProps } from "./flock/ui";
import { ListPage } from "./pages/ListPage";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["What is overdue?", "Add an item from my last email"];

export default function App() {
  const app = useApp();
  const [page, go] = useHashRoute("list");
  const [selected, setSelected] = useState<{ id: string; title: string } | null>(null);
  useEffect(() => setSelected(null), [page]);   // the chat only knows the row that is open on this page
  const pages = customPages([{ id: "list", label: label("nav.list", "All"), icon: "list" }]);
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "clipboard"} accent={app.display.accent as AppShellProps["accent"]}
      nav="auto" pages={pages} current={page} onNavigate={go}
      chat={{
        placement: "side",
        render: () => (
          <AgentChat
            placement="side"
            context={selected ? { table: "items", id: selected.id, label: selected.title } : null}
            starters={app.display.starters ?? STARTERS}
          />
        ),
      }}
    >
      <ListPage onOpen={(row) => setSelected(row && { id: row.id, title: row.title })} />
    </AppShell>
  );
}
