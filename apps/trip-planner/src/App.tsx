import "./App.css";
import { AppShell, AgentChat, useApp, useHashRoute, label, type AppShellProps } from "./flock/ui";
import { RoutePage } from "./pages/RoutePage";
import { DaysPage } from "./pages/DaysPage";
import { BookingsPage } from "./pages/BookingsPage";
import { ComparePage } from "./pages/ComparePage";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["What is planned for tomorrow?", "What is still not booked?", "Is there a night without a stay?"];

export default function App() {
  const app = useApp();
  const [page, go] = useHashRoute("route", ["route", "compare", "days", "bookings"]);
  const pages = [
    { id: "route", label: label("nav.route", "Route"), icon: "route" },
    { id: "compare", label: label("nav.compare", "Compare stays"), icon: "columns-3" },
    { id: "days", label: label("nav.days", "Places & days"), icon: "calendar-days" },
    { id: "bookings", label: label("nav.bookings", "Bookings"), icon: "ticket" },
  ];
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "plane"} accent={(app.display.accent ?? "blue") as AppShellProps["accent"]}
      nav="auto" pages={pages} current={page} onNavigate={go}
      chat={{ placement: "side", render: () => <AgentChat placement="side" starters={app.display.starters ?? STARTERS} /> }}
    >
      {page === "bookings" ? <BookingsPage />
        : page === "compare" ? <ComparePage />
        : page === "days" ? <DaysPage />
        : <RoutePage />}
    </AppShell>
  );
}
