import { useEffect, useState } from "react";
import { AppShell, AgentChat, useApp, useHashRoute, label, customPages, type AppShellProps } from "./flock/ui";
import { BoardPage } from "./pages/BoardPage";
import { TablePage } from "./pages/TablePage";
import type { Selected } from "./pages/shared";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["What has gone quiet?", "What is due this week?", "What should I follow up on first?"];

export default function App() {
  const app = useApp();
  const [page, go] = useHashRoute("table");
  const [selected, setSelected] = useState<Selected>(null);
  useEffect(() => setSelected(null), [page]);   // the chat follows the page: a deal picked elsewhere is not what the viewer is looking at now
  const pages = customPages([
    { id: "table", label: label("nav.table", "All deals"), icon: "table" },
    { id: "board", label: label("nav.board", "Pipeline"), icon: "kanban" },
  ]);
  const shown = pages.some((p) => p.id === page) ? page : pages[0]?.id ?? "board";   // a page the owner hid opens the first one shown
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "briefcase"} accent={app.display.accent as AppShellProps["accent"]}
      nav="auto" pages={pages} current={shown} onNavigate={go}
      chat={{
        placement: "side",
        render: () => (
          <AgentChat
            placement="side"
            context={selected}
            starters={app.display.starters ?? STARTERS}
          />
        ),
      }}
    >
      {shown === "board" ? <BoardPage onSelect={setSelected} /> : <TablePage onSelect={setSelected} />}
    </AppShell>
  );
}
