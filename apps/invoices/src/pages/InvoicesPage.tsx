import { useState } from "react";
import { Button, Callout, Empty, FilterPill, KitError, Page, Row, Search, StatStrip, Table, kitFetch, label, useAccess, useBackClose, useToast, type ColumnSpec } from "../flock/ui";
import { formatINR } from "../flock/ui";
import { InvoicePage } from "./InvoicePage";
import { SampleBusinessNotice } from "./SampleBusinessNotice";
import { STATUSES, STATUS_LABEL, STATUS_LABEL_TONES, cap, localToday, one, useApi, useInvoiceList, type InvoiceRow, type Selected, type Summary } from "./shared";

const exact = (n: number) => formatINR(n, { exact: true });
const LABEL_TO_STATUS = Object.fromEntries(STATUSES.map((s) => [STATUS_LABEL[s], s]));
type ListRow = InvoiceRow & { status_label: string };

/** The columns of the invoice list. Only the dates edit in place; the number, customer, money and status are worked out by the
 *  server (or fixed once issued) and change on the invoice itself. A function: the customer noun is read when the page draws. */
const columns = (): ColumnSpec<ListRow>[] => [
  { key: "number", label: "Invoice", render: (r) => <span style={{ whiteSpace: "nowrap", fontFamily: "var(--mono)", fontSize: 13 }}>{r.number}</span> },
  { key: "customer_name", label: cap(one()), width: "wide", editable: false },
  { key: "issue_date", label: "Issued", kind: "date" },
  { key: "due_date", label: "Due", kind: "date" },
  { key: "total", label: "Total", align: "end", render: (r) => exact(r.total) },
  { key: "balance", label: "Balance", align: "end", render: (r) => (r.balance > 0 ? exact(r.balance) : "-") },
  { key: "status_label", label: "Status", kind: "select", tones: STATUS_LABEL_TONES, editable: false },
];

/** The invoice list with the money strip above it. Opening one swaps the list for the invoice. */
export function InvoicesPage({ selected, onSelect }: { selected: Selected; onSelect: (s: Selected) => void }) {
  const [status, setStatus] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const list = useInvoiceList(status, q);
  const summary = useApi<Summary>(`invoice-summary?today=${localToday()}`, ["invoices", "invoice_lines", "payments", "customers"]);
  const { mayEdit } = useAccess();
  const toast = useToast();
  const open = selected?.table === "invoices" ? selected.id : null;
  const closeInvoice = () => { onSelect(null); setCreating(false); };
  useBackClose(!!(open || creating), closeInvoice);   // an open invoice is not an address: Back closes it, never the app
  /** One date saved through /api/_data, where the app's guard refuses a change to an issued invoice: its reason is shown and the
   *  cell keeps the stored date. Any other failure is the table's to show, with Try again. */
  const saveCell = async (r: ListRow, key: string, value: unknown) => {
    try { await kitFetch(`_data/invoices/${r.id}`, { method: "PATCH", body: JSON.stringify({ [key]: value }) }); }
    catch (e) {
      if (!(e instanceof KitError) || e.status !== 409) throw e;
      toast.show({ message: e.message, tone: "danger" });
    }
  };
  if (open || creating) {
    return (
      <InvoicePage
        key={open ?? "new"} id={open} onClose={closeInvoice}
        onOpen={(id, label) => { setCreating(false); onSelect({ table: "invoices", id, label }); }}
      />
    );
  }
  const s = summary.data;
  return (
    <Page title={label("title.invoices", "Invoices")} subtitle={list.rows.length ? `${list.rows.length}${list.hasMore ? "+" : ""} shown` : undefined} actions={mayEdit ? <Button variant="app" icon="plus" onClick={() => setCreating(true)}>New invoice</Button> : undefined} width="wide">
      <SampleBusinessNotice />
      {summary.error && !s ? <Callout tone="danger" title="Couldn't load the totals">{summary.error}</Callout> : (
        <StatStrip stats={[
          { label: "outstanding", value: Math.round(s?.outstanding ?? 0), kind: "money", hint: "Sent and not yet fully paid" },
          { label: s && s.overdue_count ? `overdue · ${s.overdue_count} invoice${s.overdue_count === 1 ? "" : "s"}` : "overdue", value: Math.round(s?.overdue ?? 0), kind: "money", hint: "Past the due date and not paid" },
          { label: "paid this month", value: Math.round(s?.paid_this_month ?? 0), kind: "money" },
        ]} />
      )}
      <Row>
        <Search value={q} onChange={setQ} placeholder="Search invoices" />
        <FilterPill label="Status" options={STATUSES.map((x) => STATUS_LABEL[x])} value={status ? STATUS_LABEL[status] : null} onChange={(v) => setStatus(v ? LABEL_TO_STATUS[v] : null)} />
      </Row>
      <Table<ListRow>
        rows={list.rows.map((r) => ({ ...r, status_label: STATUS_LABEL[r.status] }))} loading={list.loading} error={list.error} hasMore={list.hasMore} onLoadMore={list.loadMore}
        onRowClick={(r) => onSelect({ table: "invoices", id: r.id, label: r.number })}
        {...(mayEdit ? { onCellChange: saveCell, onAdd: () => setCreating(true) } : {})}
        empty={<Empty title="No invoices" hint={q || status ? "Nothing matches. Clear the search or the filter." : "Make the first one, or ask the assistant to."} object="receipt" action={mayEdit ? <Button onClick={() => setCreating(true)}>New invoice</Button> : undefined} />}
        columns={columns()}
      />
    </Page>
  );
}
