import "./App.css";
import { AppShell, AgentChat, useApp, useHashRoute, label, type AppShellProps } from "./flock/ui";
import { ItineraryPage } from "./pages/ItineraryPage";
import { BookingsPage } from "./pages/BookingsPage";
import { MapPage } from "./pages/MapPage";
import { ShortlistPage } from "./pages/ShortlistPage";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["What is planned for tomorrow?", "What is still not booked?", "Is there a night without a stay?"];

export default function App() {
  const app = useApp();
  const [page, go] = useHashRoute("itinerary", ["itinerary", "map", "bookings", "shortlist"]);
  const pages = [
    { id: "itinerary", label: label("nav.itinerary", "Itinerary"), icon: "calendar-days" },
    { id: "map", label: label("nav.map", "Map"), icon: "map" },
    { id: "bookings", label: label("nav.bookings", "Bookings"), icon: "ticket" },
    { id: "shortlist", label: label("nav.shortlist", "Options"), icon: "list-checks" },
  ];
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "plane"} accent={(app.display.accent ?? "blue") as AppShellProps["accent"]}
      nav="auto" pages={pages} current={page} onNavigate={go}
      chat={{ placement: "side", render: () => <AgentChat placement="side" starters={app.display.starters ?? STARTERS} /> }}
    >
      {page === "shortlist" ? <ShortlistPage />
        : page === "bookings" ? <BookingsPage />
        : page === "map" ? <MapPage />
        : <ItineraryPage />}
    </AppShell>
  );
}
