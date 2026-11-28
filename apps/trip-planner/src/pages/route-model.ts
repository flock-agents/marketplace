import type { RouteItem, RouteStatus } from "../flock/ui";
import { dMon, hhmm } from "../../server/format";
import type { RouteRow } from "../../server/route/types";
import { photoSrc } from "./photo";

/** A row as GET /api/route returns it. */
/** What a booked row holds, from its booking (the server reads it): shown instead of the option once chosen. */
export type BookedDetails = { provider: string; ref: string; number?: string; name?: string; from?: string; to?: string };
export type ViewRow = RouteRow & { clash_say?: string; booked?: BookedDetails };
export type StopSpans = Record<string, { from: string; to: string; nights: number }>;
/** An option as GET /api/route returns it for a row (chips come from the server). */
export interface ViewOption {
  id: string; kind: string; name: string | null; offers: { site: string; price_total: number; currency?: string }[];
  /** The option's currency, for an offer that names none. */
  currency?: string;
  trip: { depart_at?: string; arrive_at?: string; duration_min?: number; stops?: number } | null;
  /** A stay's rating out of 10, its first photo link and its area, when the search has them. */
  rating?: number | null; photo?: string | null; area?: string | null; for_dates: string | null; stale: boolean; chips?: string[]; chip_kinds?: ("nights" | "clash" | "warning")[];
}

/** Where the page opens, and the one row that reads amber: the first leg still to choose, else the first stay still to choose
 *  (a stay is choosable once both its legs are chosen; until then the server sends it as later). A row waiting on the agent
 *  (searching, no answer) is not the person's next decision. */
export function firstOpen(rows: ViewRow[]): string | null {
  const open = (r: ViewRow) => r.status === "todo" || r.status === "options";
  return (rows.find((r) => r.type === "leg" && open(r)) ?? rows.find((r) => r.type === "stop" && open(r)))?.id ?? null;
}

/**
 * The one status a row shows, and its words (owner 2026-11-28): only the next decision reads amber "to choose" ("stay to
 * choose" for a stay); any other row still to choose reads grey ("later" for a leg, "stay to choose" for a stay); a stay
 * waiting on its legs shows no status; to book is blue, done a tick; a clash keeps its own amber; a row waiting on the agent
 * says so in grey.
 */
export function statusWord(row: ViewRow, next: string | null = null): { status: RouteStatus; text?: string } {
  const isNext = row.id === next;
  switch (row.status) {
    case "todo": case "options":
      if (row.type === "stop") return { status: isNext ? "todo" : "later", text: "stay to choose" };
      return isNext ? { status: "todo", text: "to choose" } : { status: "later", text: "later" };
    case "searching": return { status: "later", text: "searching" };
    case "no_answer": return { status: "later", text: "no answer yet" };
    case "book": case "booking": return { status: "book", text: "to book" };
    case "done": return { status: "done" };
    case "clash": return { status: "todo", text: "clash" };
    case "later": return { status: "later", text: "" };
  }
}

/** The day a leg travels: the day the stop before it ends, or the trip's first day for the first leg. */
export function legDate(rows: ViewRow[], i: number, stops: StopSpans): string | undefined {
  const prev = rows.slice(0, i).reverse().find((r) => r.type === "stop");
  if (prev) return stops[prev.id]?.to;
  const first = rows.find((r) => r.type === "stop");
  return first ? stops[first.id]?.from : undefined;
}

const MODE_WORD = { fly: "Fly", train: "Train", bus: "Bus", drive: "Drive", ferry: "Ferry", walk: "Walk" } as const;
export const nightsWord = (n: number) => `${n} night${n === 1 ? "" : "s"}`;
export const range = (from: string, to: string) => (from.slice(5, 7) === to.slice(5, 7) ? `${dMon(from).split(" ")[0]} – ${dMon(to)}` : `${dMon(from)} – ${dMon(to)}`);

/** "1h 10m", "2h", "45m". */
const duration = (min: number) => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`; };

export function routeItems(rows: ViewRow[], stops: StopSpans, options: Record<string, ViewOption[]> = {}): RouteItem[] {
  const spans = rows.filter((r) => r.type === "stop").map((r) => stops[r.id]).filter(Boolean);
  const next = firstOpen(rows);
  let n = 0;
  return rows.map((r, i): RouteItem => {
    if (r.type === "start" || r.type === "end") {
      const day = r.type === "start" ? spans[0]?.from : spans[spans.length - 1]?.to;
      return { type: "end", id: r.id, title: r.place ?? "", ...(day && { caption: dMon(day) }) };
    }
    const w = statusWord(r, next);
    if (r.type === "stop") {
      const s = stops[r.id];
      const caption = s ? `${nightsWord(s.nights)} · ${range(s.from, s.to)}` : r.nights != null ? nightsWord(r.nights) : "";
      return { type: "stop", id: r.id, n: ++n, title: r.place ?? "", caption, status: w.status, ...(w.text !== undefined && { statusText: w.text }) };
    }
    const chosen = r.mode && r.depart_at && r.arrive_at;
    // How long it takes when the chosen option says so (local times cross time zones), else its local times.
    const mins = (options[r.id] ?? []).find((o) => o.id === r.chosen_id)?.trip?.duration_min;
    const day = legDate(rows, i, stops);
    const title = !chosen ? `${rows[i - 1]?.place ?? ""} → ${rows[i + 1]?.place ?? ""}${day ? ` · ${dMon(day)}` : ""}`
      : typeof mins === "number" && mins > 0 ? `${MODE_WORD[r.mode!]} · ${duration(mins)}`
      : `${MODE_WORD[r.mode!]} · ${hhmm(r.depart_at!)} → ${hhmm(r.arrive_at!)}`;
    // The mode's icon marks a leg once it is chosen; before that the rail shows a plain dot.
    const picked = r.status === "book" || r.status === "booking" || r.status === "done" || r.status === "clash";
    return { type: "leg", id: r.id, ...(picked && r.mode && { mode: r.mode }), title, status: w.status, ...(w.text !== undefined && { statusText: w.text }) };
  });
}

/** The trip's nights, one segment per stop: solid for a planned city, dashed (draft) only for a stop with no nights planned yet. */
export function nightsBar(rows: ViewRow[], stops: StopSpans): { id: string; city: string; n: number; draft: boolean }[] {
  return rows.flatMap((r) => r.type === "stop" ? [{ id: r.id, city: r.place ?? "", n: stops[r.id]?.nights ?? r.nights ?? 0, draft: r.nights == null && !stops[r.id] }] : []);
}

/** Where an option can be booked, cheapest first. */
export function sellerPicks(o: Pick<ViewOption, "offers" | "currency">): { seller: string; price: string }[] {
  return [...o.offers].sort((a, b) => a.price_total - b.price_total).map((x) => ({ seller: x.site, price: money(x, o.currency) }));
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
/** A find the agent answered with nothing: its note why (owner copy "No options found: {note}") and the row's find button. */
export const noneFoundAsk = (note: string, ask: { button: string }) => {
  const n = note.trim();
  return { text: n ? `No options found: ${/[.!?]$/.test(n) ? n : `${n}.`}` : "No options found.", button: ask.button };
};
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

// ---- The route as the approved timeline of cards (Main.dc.html) ----

/** The one plain coloured word at a card's right. */
export type StatusWord = "to choose" | "to book" | "booked" | "later";
/** One option under an open card: same shape as a card, and its one action. */
export interface OptionCard { mode?: RouteRow["mode"]; id: string; title: string; subtitle: string; description: string; clash: boolean; action: "Choose" | "Book"; image?: string | null; seller?: string }
export interface TimelineItem {
  id: string; kind: "start" | "home" | "leg" | "city";
  /** The mono column: the day, and the time for a booked leg. */
  left: { date: string; time?: string };
  card: { title: string; subtitle: string; description: string; status?: StatusWord; image?: string | null; tone?: "risk" | "ok" | "default"; mode?: RouteRow["mode"]; n?: number };
  options?: OptionCard[];
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const FULL_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "Tue 2 Jun". */
const dayLabel = (d?: string) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${WD[new Date(`${d.slice(0, 10)}T00:00:00Z`).getUTCDay()]} ${dMon(d)}` : "");
const CURRENCY: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", INR: "₹" };
/** "€58", "₹4,200", "900 CZK": the offer's currency, else the option's; with neither, the plain number ("4,200"), never a guessed symbol. */
function money(o: { price_total: number; currency?: string }, fallback?: string): string {
  const cur = (o.currency ?? fallback)?.toUpperCase();
  const sym = cur ? CURRENCY[cur] : undefined;
  const n = Math.round(o.price_total).toLocaleString(!cur || cur === "INR" ? "en-IN" : "en-GB");
  return sym ? `${sym}${n}` : cur ? `${n} ${cur}` : n;
}
const cheapest = (o: Pick<ViewOption, "offers">) => [...o.offers].sort((a, b) => a.price_total - b.price_total)[0];
const KIND_WORD: Record<string, string> = { flight: "Flight", train: "Train", bus: "Bus" };
const times = (t: ViewOption["trip"]) => (t?.depart_at && t.arrive_at ? `${hhmm(t.depart_at)} → ${hhmm(t.arrive_at)}` : "");
const sentence = (s: string) => (s && !/[.!?]$/.test(s) ? `${s}.` : s);

function legOptionCard(o: ViewOption): OptionCard {
  const best = cheapest(o);
  const direct = o.trip?.stops === 0 ? "Direct" : typeof o.trip?.stops === "number" ? `${o.trip.stops} stop${o.trip.stops === 1 ? "" : "s"}` : "";
  const mins = o.trip?.duration_min;
  const lead = [direct, typeof mins === "number" && mins > 0 ? duration(mins) : ""].filter(Boolean).join(", ");
  return {
    id: o.id, title: [o.name ?? "Option", best && money(best, o.currency)].filter(Boolean).join(" · "),
    subtitle: [KIND_WORD[o.kind] ?? "", times(o.trip)].filter(Boolean).join(" · "),
    description: [lead, ...(o.chips ?? [])].filter(Boolean).map(sentence).join(" "),
    clash: (o.chip_kinds ?? []).includes("clash"), action: "Choose", mode: o.kind === "flight" ? "fly" : o.kind === "train" ? "train" : o.kind === "bus" ? "bus" : undefined,
  };
}
function stayOptionCard(o: ViewOption): OptionCard {
  const best = cheapest(o);
  return {
    id: o.id, title: [o.name ?? "Stay", best && money(best, o.currency)].filter(Boolean).join(" · "),
    subtitle: [o.area, typeof o.rating === "number" ? o.rating.toFixed(1) : ""].filter(Boolean).join(" · "),
    description: sentence((o.chips ?? []).join(". ")), clash: (o.chip_kinds ?? []).includes("clash"), action: "Choose", image: photoSrc(o.photo),
  };
}
/** A chosen option's sellers, cheapest first, each with Book. */
const sellerCards = (o: ViewOption): OptionCard[] => [...o.offers].sort((a, b) => a.price_total - b.price_total)
  .map((x) => ({ id: `${o.id}:${x.site}`, seller: x.site, title: `${x.site} · ${money(x, o.currency)}`, subtitle: o.name ?? "", description: "", clash: false, action: "Book" as const, image: o.kind === "stay" ? photoSrc(o.photo) : null }));

/** A row's status word on its card: only the next decision reads "to choose"; a clash reads "to choose" in its own tone. */
function cardStatus(row: ViewRow, next: string | null): { status?: StatusWord; tone?: "risk" | "ok" } {
  switch (row.status) {
    case "todo": case "options": return row.id === next ? { status: "to choose" } : { status: "later" };
    case "clash": return { status: "to choose", tone: "risk" };
    case "book": case "booking": return { status: "to book" };
    case "done": return { status: "booked", tone: "ok" };
    default: return { status: "later" };
  }
}

/** The state line a card's description slot carries while the row waits (owner-set wording, as before). */
function stateLine(row: ViewRow, stops: StopSpans, isLeg: boolean, list: ViewOption[]): string {
  switch (row.status) {
    case "searching": return isLeg ? "Searching in progress. Options will show here." : "Searching in progress. Stays will show here.";
    case "no_answer": return "No answer yet.";
    case "booking": return "Booking in progress. The agent will ask you in the chat if it needs something.";
    case "clash": return clashLine(row, stops);
    case "book": return row.chosen_id && list.some((o) => o.id === row.chosen_id && !o.offers.length) ? "No sellers yet." : "";
    default: return "";
  }
}

/** The Route list: one item per row, start and home plain, legs and cities as cards, the open row's options under it. */
export function timelineItems(rows: ViewRow[], stops: StopSpans, options: Record<string, ViewOption[]> = {}): TimelineItem[] {
  const spans = rows.filter((r) => r.type === "stop").map((r) => stops[r.id]).filter(Boolean);
  const next = firstOpen(rows);
  let n = 0;
  return rows.map((r, i): TimelineItem => {
    if (r.type === "start" || r.type === "end") {
      const day = r.type === "start" ? spans[0]?.from : spans[spans.length - 1]?.to;
      return { id: r.id, kind: r.type === "start" ? "start" : "home", left: { date: dayLabel(day) }, card: { title: r.place ?? "", subtitle: "", description: "" } };
    }
    const list = options[r.id] ?? [];
    const fresh = splitOptions(list).fresh;
    const chosen = list.find((o) => o.id === r.chosen_id);
    const st = cardStatus(r, next);
    if (r.type === "stop") {
      const s = stops[r.id];
      const subtitle = s ? `${nightsWord(s.nights)} · ${range(s.from, s.to)}` : r.nights != null ? nightsWord(r.nights) : "";
      const stayOpts = r.status === "options" ? fresh.map(stayOptionCard) : (r.status === "book" || r.status === "no_answer") && chosen ? sellerCards(chosen) : [];
      return {
        id: r.id, kind: "city", left: { date: dayLabel(s?.from) },
        card: { title: r.place ?? "", subtitle: r.booked?.name ? `${subtitle} · ${r.booked.name}` : chosen && (r.status === "book" || r.status === "booking" || r.status === "done") ? `${subtitle} · ${chosen.name ?? ""}` : subtitle,
          description: stateLine(r, stops, false, list), image: photoSrc(r.photo), n: ++n, ...st },
        ...(stayOpts.length && { options: stayOpts }),
      };
    }
    const from = rows[i - 1]?.place ?? "", to = rows[i + 1]?.place ?? "";
    const picked = !!(r.mode && r.depart_at && r.arrive_at);
    const legOpts = r.status === "options" ? fresh.map(legOptionCard) : (r.status === "book" || r.status === "no_answer") && chosen ? sellerCards(chosen) : [];
    const best = chosen && cheapest(chosen);
    const mins = chosen?.trip?.duration_min;
    const chosenDesc = picked ? [typeof mins === "number" && mins > 0 ? duration(mins) : "", best ? money(best, chosen?.currency) : ""].filter(Boolean).join(" · ") : "";
    // A booked leg reads as its ticket: provider and number, the ticket's own times.
    const bk = r.booked, bkTimes = bk?.from?.includes("T") ? `${hhmm(bk.from)}${bk.to?.includes("T") ? ` → ${hhmm(bk.to)}` : ""}` : "";
    const bkDay = bk?.from?.slice(0, 10);
    return {
      id: r.id, kind: "leg",
      left: bk ? { date: dayLabel(bkDay ?? r.depart_at ?? legDate(rows, i, stops)), ...(r.status === "done" && bk.from?.includes("T") && { time: hhmm(bk.from) }) }
        : { date: dayLabel(r.depart_at ?? legDate(rows, i, stops)), ...(r.status === "done" && r.depart_at && { time: hhmm(r.depart_at) }) },
      card: {
        title: `${from} to ${to}`,
        subtitle: bk ? [[bk.provider, bk.number].filter(Boolean).join(" "), bkTimes].filter(Boolean).join(" · ") : picked ? [chosen?.name ?? MODE_WORD[r.mode!], `${hhmm(r.depart_at!)} → ${hhmm(r.arrive_at!)}`].join(" · ") : "No way chosen yet",
        description: stateLine(r, stops, true, list) || (bk ? "" : chosenDesc), image: null, ...(picked && { mode: r.mode }), ...st,
      },
      ...(legOpts.length && { options: legOpts }),
    };
  });
}

/** The card open on load: the next decision (a row to choose), else the first one to book; none when all is settled. */
export function firstOpenId(items: TimelineItem[]): string | null {
  return (items.find((i) => i.card.status === "to choose" && i.card.tone !== "risk") ?? items.find((i) => i.card.status === "to book" && i.options?.length))?.id ?? null;
}

/** The header line: "2 – 13 June · 2 adults · 11 nights". */
export function tripSubtitle(rows: ViewRow[], stops: StopSpans, adults?: number | null): string {
  const spans = rows.filter((r) => r.type === "stop").map((r) => stops[r.id]).filter(Boolean);
  if (!spans.length) return adults ? `${adults} adult${adults === 1 ? "" : "s"}` : "";
  const a = spans[0].from, b = spans[spans.length - 1].to;
  const m = (d: string) => FULL_MONTHS[Number(d.slice(5, 7)) - 1];
  const dates = a.slice(5, 7) === b.slice(5, 7) ? `${Number(a.slice(8, 10))} – ${Number(b.slice(8, 10))} ${m(b)}` : `${Number(a.slice(8, 10))} ${m(a)} – ${Number(b.slice(8, 10))} ${m(b)}`;
  const nights = spans.reduce((s, x) => s + x.nights, 0);
  return [dates, adults ? `${adults} adult${adults === 1 ? "" : "s"}` : "", nightsWord(nights)].filter(Boolean).join(" · ");
}

/** The page's title: the trip's destination when set, else its cities ("Budapest, Prague and Paris"). */
export function tripTitle(rows: ViewRow[], destination?: string | null): string {
  if (destination && destination.trim()) return destination.trim();
  const cities = rows.filter((r) => r.type === "stop" && r.place).map((r) => r.place!);
  return cities.length <= 1 ? cities[0] ?? "" : `${cities.slice(0, -1).join(", ")} and ${cities[cities.length - 1]}`;
}
