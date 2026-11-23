import "./App.css";
import { AppShell, AgentChat, Empty, Page, useApp, useHashRoute, label, type AppShellProps } from "./flock/ui";
import { ItineraryPage } from "./pages/ItineraryPage";
import { BookingsPage } from "./pages/BookingsPage";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["What is planned for tomorrow?", "What is still not booked?", "Is there a night without a stay?"];

/** Stands in until the Map page lands. */
function MapPlaceholder() {
  return (
    <Page title={label("title.map", "Map")}>
      <Empty title="The map is on its way" hint="The trip's stops will show here on a map." object="plane" />
    </Page>
  );
}

export default function App() {
  const app = useApp();
  const [page, go] = useHashRoute("itinerary", ["itinerary", "map", "bookings"]);
  const pages = [
    { id: "itinerary", label: label("nav.itinerary", "Itinerary"), icon: "calendar-days" },
    { id: "map", label: label("nav.map", "Map"), icon: "map" },
    { id: "bookings", label: label("nav.bookings", "Bookings"), icon: "ticket" },
  ];
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "plane"} accent={(app.display.accent ?? "blue") as AppShellProps["accent"]}
      nav="auto" pages={pages} current={page} onNavigate={go}
      chat={{ placement: "side", render: () => <AgentChat placement="side" starters={app.display.starters ?? STARTERS} /> }}
    >
      {page === "bookings" ? <BookingsPage />
        : page === "map" ? <MapPlaceholder />
        : <ItineraryPage />}
    </AppShell>
  );
}
