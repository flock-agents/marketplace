import "./App.css";
import { AppShell, AgentChat, useApp, useHashRoute, label, customPages, type AppShellProps } from "./flock/ui";
import { RoutePage } from "./pages/RoutePage";
import { DaysPage } from "./pages/DaysPage";
import { BookingsPage } from "./pages/BookingsPage";
import { StaysPage } from "./pages/StaysPage";
import { pageOfHash } from "./pages/stays-model";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["What is planned for tomorrow?", "What is still not booked?", "Is there a night without a stay?"];

export default function App() {
  const app = useApp();
  // The kit's route is the whole path after "#/", and the Stays page carries its stop there ("#/stays/<row_id>"), so the
  // page is the path's first part (stays-model.ts) and no list of valid pages is given to the kit. The owner's renames and own
  // pages (made by an agent, drawn by the shell) come from the kit through customPages.
  const [path, go] = useHashRoute("route");
  const pages = customPages([
    { id: "route", label: label("nav.route", "Route"), icon: "route" },
    { id: "stays", label: label("nav.stays", "Stays"), icon: "bed-double" },
    { id: "days", label: label("nav.days", "Places & days"), icon: "calendar-days" },
    { id: "bookings", label: label("nav.bookings", "Bookings"), icon: "ticket" },
  ]);
  const page = pageOfHash(path, pages.map((p) => p.id), "route");
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "plane"} accent={(app.display.accent ?? "blue") as AppShellProps["accent"]}
      nav="auto" pages={pages} current={page} onNavigate={go}
      chat={{ placement: "side", render: () => <AgentChat placement="side" starters={app.display.starters ?? STARTERS} /> }}
    >
      {page === "bookings" ? <BookingsPage />
        : page === "stays" ? <StaysPage />
        : page === "days" ? <DaysPage />
        : <RoutePage />}
    </AppShell>
  );
}
