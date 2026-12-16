import { useEffect, useState } from "react";
import { defineTableFields, kitFetch, subscribeEvents } from "../flock/ui";
import { leadSetting, type LeadSetting } from "./lead";
import { CATEGORIES as CATS, DIRECTIONS, KINDS as KINDS_ } from "../../server/db/constants";

export interface Transaction { id: string; date: string; merchant: string; category: string; amount: number; direction: string | null; receipt: string[] | null }
export interface Holding { id: string; name: string; kind: string; value: number; invested: number; gain: number | null; change: number | null }
export interface Goal { id: string; goal: string; saved: number; target: number; by: string | null; progress: number | null }
export interface MonthTotals { month: string; income: number; expenses: number; invested: number }
export interface BudgetLine { category: string; spent: number; limit: number }
/** What the chat is pointed at: the row the viewer last picked. */
export type Selected = { table: string; id: string; label: string } | null;

export const CATEGORIES: string[] = [...CATS];
const KIND_LIST: string[] = [...KINDS_];

const pad = (n: number) => String(n).padStart(2, "0");
/** This month as YYYY-MM in the viewer's own time zone. */
export const thisMonth = (): string => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
export const monthName = (ym: string, long = false): string =>
  new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1).toLocaleString("en-IN", { month: long ? "long" : "short" });
export const shortDate = (iso: string): string =>
  new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

/** One of the app's own routes (server/money-routes.ts), fetched again whenever a transaction or budget changes. */
export function useRoute<T>(route: string, tables: string[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true, t: ReturnType<typeof setTimeout> | undefined;
    const load = () => kitFetch<T>(`${route}${route.includes("?") ? "&" : "?"}month=${thisMonth()}`).then((d) => { if (live) { setData(d); setError(null); } }, () => { if (live) setError("Couldn't load this"); });
    const soon = () => { clearTimeout(t); t = setTimeout(load, 150); };
    void load();
    const off = subscribeEvents((e) => { if (tables.includes(e.table)) soon(); }, soon);
    return () => { live = false; clearTimeout(t); off(); };
  }, [route]); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, error };
}

/** The overviewLead setting, kept current when it changes. */
export function useOverviewLead(): LeadSetting {
  const [v, setV] = useState<LeadSetting>("auto");
  useEffect(() => {
    let live = true;
    const load = () => { kitFetch<{ settings?: Record<string, unknown> }>("_app").then((r) => { if (live) setV(leadSetting(r.settings?.overviewLead)); }).catch(() => { /* keep what we have */ }); };
    load();
    const off = subscribeEvents((e) => { if (e.table === "_settings") load(); }, load);
    return () => { live = false; off(); };
  }, []);
  return v;
}

// Each table's fields, named once: the page blocks (View), a row's own page and the owner's own pages read them.
// The first field is the row's title. Labels match flock.app.json customize, so a renamed field reads the same everywhere.
// Receipt has no kind: it shows as the files field the kit serves. Gain, Change and Progress are worked out by the kit
// (template formulas in flock.app.json) and never edited; Change and Progress are fractions, shown as a percent (0.82 reads 82%).
defineTableFields<Transaction>("transactions", () => [
  { key: "merchant", label: "Merchant", width: "wide" },
  { key: "date", label: "Date", kind: "date" },
  { key: "category", label: "Category", kind: "select", options: CATEGORIES },
  { key: "direction", label: "Spent or received", kind: "select", tones: { Spent: "neutral", Received: "success" }, options: [...DIRECTIONS] },
  { key: "amount", label: "Amount", kind: "signed", align: "end" },
  { key: "receipt", label: "Receipt" },
]);
defineTableFields<Holding>("holdings", () => [
  { key: "name", label: "Holding", width: "wide" },
  { key: "kind", label: "Kind", kind: "select", options: KIND_LIST },
  { key: "invested", label: "Invested", kind: "money", align: "end" },
  { key: "value", label: "Worth today", kind: "money", align: "end" },
  { key: "gain", label: "Gain", kind: "signed", align: "end", editable: false },
  { key: "change", label: "Change", kind: "ratio", align: "end", editable: false },
]);
defineTableFields<Goal>("goals", () => [
  { key: "goal", label: "Goal", width: "wide" },
  { key: "saved", label: "Saved so far", kind: "money", align: "end" },
  { key: "target", label: "Target", kind: "money", align: "end" },
  { key: "by", label: "By", kind: "date" },
  { key: "progress", label: "Progress", kind: "ratio", align: "end", editable: false },
]);
