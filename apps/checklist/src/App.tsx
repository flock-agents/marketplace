import { AppShell, AgentChat, useApp, useHashRoute, label, customPages, type AppShellProps } from "./flock/ui";
import { ListPage } from "./pages/ListPage";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["What is still open for me?", "Add a group for the weekend", "Who has the most still to do?"];

export default function App() {
  const app = useApp();
  const [page, go] = useHashRoute("list");
  // One page of its own; pages the owner adds from a view join it, and the navigation shows once there are two.
  const pages = customPages([{ id: "list", label: label("title.list", "Checklist"), icon: "list" }]);
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "notebook"} accent={app.display.accent as AppShellProps["accent"]}
      nav="auto" pages={pages} current={page} onNavigate={go}
      chat={{
        placement: "side",
        render: () => <AgentChat placement="side" starters={app.display.starters ?? STARTERS} />,
      }}
    >
      <ListPage />
    </AppShell>
  );
}
