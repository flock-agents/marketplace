import type { RouteItem, RouteStatus } from "../flock/ui";
import { dMon, hhmm } from "../../server/format";
import type { RouteRow, RowStatus } from "../../server/route/types";

/** A row as GET /api/route returns it. */
export type ViewRow = RouteRow & { clash_say?: string };
export type StopSpans = Record<string, { from: string; to: string; nights: number }>;
/** An option as GET /api/route returns it for a row (chips come from the server). */
export interface ViewOption {
  id: string; kind: string; name: string | null; offers: { site: string; price_total: number }[];
  trip: { depart_at?: string; arrive_at?: string; duration_min?: number } | null; for_dates: string | null; stale: boolean; chips?: string[]; chip_kinds?: ("nights" | "clash" | "warning")[];
}

const WORD: Record<RowStatus, [RouteStatus, string | undefined]> = {
  todo: ["todo", "to choose"], searching: ["todo", "to choose"], options: ["todo", "to choose"],
  book: ["book", "to book"], booking: ["book", "to book"], done: ["done", undefined], later: ["later", "stay after the leg"],
  clash: ["todo", "clash"], no_answer: ["todo", "no answer yet"],
};

/** The one status a row shows, and its words (a stay's own to-choose reads "stay to choose"). */
export function statusWord(row: ViewRow): { status: RouteStatus; text?: string } {
  const [status, text] = WORD[row.status];
  if (row.type === "stop" && row.status !== "later" && text === "to choose") return { status, text: "stay to choose" };
  return text === undefined ? { status } : { status, text };
}

/** Where the page opens: the first leg still to choose, else the first stay still to choose. */
export function firstOpen(rows: ViewRow[]): string | null {
  return (rows.find((r) => r.type === "leg" && r.status === "todo") ?? rows.find((r) => r.type === "stop" && r.status === "todo"))?.id ?? null;
}

const MODE_WORD = { fly: "Fly", train: "Train", bus: "Bus", drive: "Drive", ferry: "Ferry", walk: "Walk" } as const;
const nightsWord = (n: number) => `${n} night${n === 1 ? "" : "s"}`;
const range = (from: string, to: string) => (from.slice(5, 7) === to.slice(5, 7) ? `${dMon(from).split(" ")[0]} – ${dMon(to)}` : `${dMon(from)} – ${dMon(to)}`);

/** "1h 10m", "2h", "45m". */
const duration = (min: number) => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`; };

export function routeItems(rows: ViewRow[], stops: StopSpans, options: Record<string, ViewOption[]> = {}): RouteItem[] {
  const spans = rows.filter((r) => r.type === "stop").map((r) => stops[r.id]).filter(Boolean);
  let n = 0;
  return rows.map((r, i): RouteItem => {
    if (r.type === "start" || r.type === "end") {
      const day = r.type === "start" ? spans[0]?.from : spans[spans.length - 1]?.to;
      return { type: "end", id: r.id, title: r.place ?? "", ...(day && { caption: dMon(day) }) };
    }
    const w = statusWord(r);
    if (r.type === "stop") {
      const s = stops[r.id];
      const caption = s ? `${nightsWord(s.nights)} · ${range(s.from, s.to)}` : r.nights != null ? nightsWord(r.nights) : "";
      return { type: "stop", id: r.id, n: ++n, title: r.place ?? "", caption, status: w.status, ...(w.text && { statusText: w.text }) };
    }
    const chosen = r.mode && r.depart_at && r.arrive_at;
    // How long it takes when the chosen option says so (local times cross time zones), else its local times.
    const mins = (options[r.id] ?? []).find((o) => o.id === r.chosen_id)?.trip?.duration_min;
    const title = !chosen ? `${rows[i - 1]?.place ?? ""} → ${rows[i + 1]?.place ?? ""}`
      : typeof mins === "number" && mins > 0 ? `${MODE_WORD[r.mode!]} · ${duration(mins)}`
      : `${MODE_WORD[r.mode!]} · ${hhmm(r.depart_at!)} → ${hhmm(r.arrive_at!)}`;
    return { type: "leg", id: r.id, ...(r.mode && { mode: r.mode }), title, status: w.status, ...(w.text && { statusText: w.text }) };
  });
}

/** The trip's nights, one segment per stop; drafted (dashed) while a leg beside it is still to be chosen. */
export function nightsBar(rows: ViewRow[], stops: StopSpans): { id: string; city: string; n: number; draft: boolean }[] {
  const open = (r?: ViewRow) => !!r && r.type === "leg" && r.status !== "done" && r.status !== "book" && r.status !== "booking";
  return rows.flatMap((r, i) => r.type === "stop" ? [{ id: r.id, city: r.place ?? "", n: stops[r.id]?.nights ?? r.nights ?? 0, draft: open(rows[i - 1]) || open(rows[i + 1]) }] : []);
}

const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
/** Where an option can be booked, cheapest first. */
export function sellerPicks(o: Pick<ViewOption, "offers">): { seller: string; price: string }[] {
  return [...o.offers].sort((a, b) => a.price_total - b.price_total).map((x) => ({ seller: x.site, price: rupees(x.price_total) }));
}

/** Options for the dates the row has now, and options the agent found for dates it no longer has. */
export function splitOptions<T extends { stale: boolean }>(list: T[]): { fresh: T[]; stale: T[] } {
  return { fresh: list.filter((o) => !o.stale), stale: list.filter((o) => o.stale) };
}

/** Something the server wants the person to say yes to before a choice or change: a clash (with its own words), a stop left with no night, a trip end passed. */
export type NeedsYes = { kind: "clash"; say?: string } | { kind: "empties_stop"; stopId: string } | { kind: "past_end" } | { kind: string; say?: string; stopId?: string };

/** One line per thing to confirm; a kind with no words of its own gets its own wording. */
export function confirmLines(items: NeedsYes[], rows: ViewRow[]): string[] {
  return items.map((c) => {
    const say = (c as { say?: string }).say;
    if (say) return say;
    if (c.kind === "empties_stop") return `${rows.find((r) => r.id === (c as { stopId?: string }).stopId)?.place ?? "A stop"} would have no night`;
    if (c.kind === "past_end") return "This goes past the trip end";
    return "This clashes with something booked";
  });
}

const DAY_MS = 86_400_000;
const nightsBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/**
 * What a clash row says. A stay: what it was booked for against what the trip has now (nights, or the dates when the
 * nights are the same); anything else, or a stay with no record of its booked dates, the server's own words.
 */
export function clashLine(row: ViewRow, stops: StopSpans): string {
  const now = stops[row.id];
  const held = /^(\d{4}-\d{2}-\d{2})\|(\d{4}-\d{2}-\d{2})$/.exec(row.held_dates ?? "");
  if (row.type === "stop" && now && held) {
    const booked = nightsBetween(held[1], held[2]);
    if (booked !== now.nights) return `Booked for ${nightsWord(booked)}, the trip now has ${now.nights}.`;
    return `Booked for ${range(held[1], held[2])}, the trip now has ${range(now.from, now.to)}.`;
  }
  return row.clash_say || "This no longer fits the rest of the trip.";
}

/** An empty row's words and its one button (owner's copy). */
export function findAsk(o: { isLeg: boolean; date?: string; people?: number; stay?: { from: string; to: string } }): { text: string; button: string } {
  return o.isLeg
    ? { text: `No options yet for ${o.date ? dMon(o.date) : "this leg"}${o.people ? `, ${o.people} ${o.people === 1 ? "person" : "people"}` : ""}.`, button: "Find options" }
    : { text: `No stays yet for ${o.stay ? `${dMon(o.stay.from)} – ${dMon(o.stay.to)}` : "these nights"}.`, button: "Find stays" };
}
/** A find the agent did not answer: the same button, "No answer yet." above it. */
export const noAnswerAsk = (ask: { button: string }) => ({ text: "No answer yet.", button: ask.button });
/** A chosen option the agent found no seller for (a migrated leg): the row's own find button asks for sellers; Change still picks another. */
export const noSellersAsk = (ask: { button: string }) => ({ text: "No sellers yet.", button: ask.button });
/** The one Book button: "Book on {seller} · {price}" (a retry has "No answer yet." above it, which says why). */
export const bookButtonText = (at: { seller: string; price: string }) => `Book on ${at.seller} · ${at.price}`;

/** The lead-in to the confirm: "This clashes with:" only when something clashes; otherwise "Before you choose:" / "Before you change:". */
export function confirmLead(items: NeedsYes[], what: "choose" | "change"): string {
  return items.some((c) => c.kind === "clash") ? "This clashes with:" : `Before you ${what}:`;
}

/** How many of an option's chips are clashes (they follow the nights chip), for the amber tone. */
export const clashChipCount = (o: Pick<ViewOption, "chip_kinds">): number => (o.chip_kinds ?? []).filter((k) => k === "clash").length;
