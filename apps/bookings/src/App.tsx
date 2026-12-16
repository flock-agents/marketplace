import { useEffect, useState } from "react";
import { AppShell, AgentChat, useApp, useDeepRoute, useHashRoute, label, customPages, type AppShellProps } from "./flock/ui";
import { TodayPage } from "./pages/TodayPage";
import { BookPage } from "./pages/BookPage";
import type { Selected } from "./pages/shared";
import "./fields";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["Who is booked in today?", "Book a client in for tomorrow morning", "When is the next free hour on Friday?"];

/** Today and Book are code (the slot rules live in the server). Services is `pages/services.json`, drawn by AppShell, as are the
 *  owner's own pages; a service opens as its own page. */
export default function App() {
  const app = useApp();
  const open = useDeepRoute();
  const [selected, setSelected] = useState<Selected>(null);
  const [bookDate, setBookDate] = useState<string | undefined>();
  const pages = customPages([
    { id: "today", label: label("nav.today", "Today"), icon: "calendar-days" },
    { id: "book", label: label("nav.book", "Book"), icon: "calendar-plus" },
    { id: "services", label: label("nav.services", "Services"), icon: "list" },
  ]);
  const [page, go] = useHashRoute("today", pages.map((p) => p.id));
  useEffect(() => setSelected(null), [page]);   // the chat follows the page: a booking picked elsewhere is not what the viewer is looking at now
  const shown = pages.some((p) => p.id === page) ? page : "today";   // a page the owner hid opens Today instead
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "calendar"} accent={(app.display.accent ?? "teal") as AppShellProps["accent"]}
      nav="auto" pages={pages} current={shown} onNavigate={(id) => { setBookDate(undefined); go(id); }}
      chat={{
        placement: "side",
        render: () => (
          <AgentChat
            placement="side"
            context={open?.kind === "row" ? { table: open.table, id: open.id, label: open.table === "services" ? "this service" : "this row" } : selected}
            starters={app.display.starters ?? STARTERS}
          />
        ),
      }}
    >
      {shown === "book" ? <BookPage date={bookDate} onBooked={() => go("today")} />
        : shown === "today" ? <TodayPage selected={selected} onSelect={setSelected} onBook={(d) => { setBookDate(d); go("book"); }} />
        : null}
    </AppShell>
  );
}
