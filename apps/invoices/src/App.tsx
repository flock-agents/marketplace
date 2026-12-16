import { useEffect, useState } from "react";
import { AppShell, AgentChat, useApp, useDeepRoute, useHashRoute, label, customPages, type AppShellProps } from "./flock/ui";
import { InvoicesPage } from "./pages/InvoicesPage";
import { SettingsPage } from "./pages/SettingsPage";
import { cap, many, one, type Selected } from "./pages/shared";

// The name, object, accent, starters and labels come from the app's display (GET /api/_app); these are the fallbacks.
const STARTERS = ["Which invoices are overdue?", "Draft a reminder for the oldest overdue invoice", "Make an invoice for a customer from my last email"];

/** Invoices and Settings are code (GST, numbering and the write guards live in the server). Customers is
 *  `pages/customers.json`, drawn by AppShell, as are the owner's own pages; a customer opens as its own page. */
export default function App() {
  const app = useApp();
  const open = useDeepRoute();
  const [page, go] = useHashRoute("invoices");
  const [selected, setSelected] = useState<Selected>(null);
  useEffect(() => setSelected(null), [page]);   // the chat follows the page: a record picked elsewhere is not what the viewer is looking at now
  const pages = customPages([
    { id: "invoices", label: label("nav.invoices", "Invoices"), icon: "receipt" },
    { id: "customers", label: label("nav.customers", "Customers") === "Customers" ? cap(many()) : label("nav.customers", "Customers"),   // follows a renamed noun unless the nav name itself was reworded
      icon: "users" },
    { id: "settings", label: "Settings", icon: "settings" },
  ]);   // every page is locked (the app links to each), so the owner can rename them but never hide one
  return (
    <AppShell
      name={app.name ?? document.title} object={app.display.object ?? "receipt"} accent={(app.display.accent ?? "teal") as AppShellProps["accent"]}
      nav="auto" pages={pages} current={page} onNavigate={go}
      chat={{
        placement: "side",
        render: () => (
          <AgentChat
            placement="side"
            context={open?.kind === "row" ? { table: open.table, id: open.id, label: `this ${open.table === "customers" ? one() : "row"}` } : selected}
            starters={app.display.starters ?? STARTERS}
          />
        ),
      }}
    >
      {page === "settings" ? <SettingsPage /> : page === "customers" ? null : <InvoicesPage selected={selected} onSelect={setSelected} />}
    </AppShell>
  );
}
