import { AppShell, useApp, useHashRoute, label, type AppShellProps } from "./flock/ui";
import { ShortlistPage } from "./pages/ShortlistPage";

const STARTERS = ["What is planned for tomorrow?", "What is still not booked?", "Is there a night without a stay?"];

// Placeholder: the Itinerary, Map and Bookings pages arrive in later tasks.
export default function App() {
  const app = useApp();
  const [page, go] = useHashRoute("itinerary");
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
    >
      {page === "shortlist" ? <ShortlistPage /> : <p>{page === "map" ? label("title.map", "Map") : page === "bookings" ? label("title.bookings", "Bookings") : label("title.itinerary", "Itinerary")}</p>}
    </AppShell>
  );
}
