import "./pages/planner.css";
import { AppShell, AgentChat, useApp, useHashRoute, label, type AppShellProps } from "./flock/ui";
import { WeekPage } from "./pages/WeekPage";
import { PlatesPage } from "./pages/PlatesPage";
import { ShoppingPage } from "./pages/ShoppingPage";
import { PantryPage } from "./pages/PantryPage";
import { RecipesPage } from "./pages/RecipesPage";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["Plan next week", "Add paneer to my cart", "Save a recipe video"];
// "plates" (a day's Plates page, "#/plates?date=…") is reached from the Week page, not the nav: the nav keeps Week lit there.
const PAGE_IDS = ["week", "plates", "shopping", "pantry", "recipes"];

export default function App() {
  const app = useApp();
  const [page, go] = useHashRoute("week", PAGE_IDS);
  const pages = [
    { id: "week", label: label("nav.week", "Week"), icon: "calendar-days" },
    { id: "shopping", label: label("nav.shopping", "Shopping"), icon: "shopping-basket" },
    { id: "pantry", label: label("nav.pantry", "Pantry"), icon: "archive" },
    { id: "recipes", label: label("nav.recipes", "Recipes"), icon: "book-open" },
  ];
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "grocery-bag"} accent={app.display.accent as AppShellProps["accent"]}
      nav="top" pages={pages} current={page === "plates" ? "week" : page} onNavigate={go}
      chat={{ placement: "side", render: () => <AgentChat placement="side" starters={app.display.starters ?? STARTERS} /> }}
    >
      {page === "shopping" ? <ShoppingPage /> : page === "pantry" ? <PantryPage /> : page === "recipes" ? <RecipesPage /> : page === "plates" ? <PlatesPage /> : <WeekPage />}
    </AppShell>
  );
}
