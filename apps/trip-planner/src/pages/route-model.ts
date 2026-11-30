import type { RouteItem, RouteStatus } from "../flock/ui";
import { dMon, hhmm, tripName } from "../../server/format";
import type { RouteRow } from "../../server/route/types";
import { photoSrc } from "./photo";
import { operatorOf } from "../../server/route/operator";
import { travelSpan } from "../../server/route/nights";

/** A row as GET /api/route returns it. */
/** What a booked row holds, from its booking (the server reads it): shown instead of the option once chosen. */
export type BookedDetails = { provider: string; ref: string; number?: string; name?: string; from?: string; to?: string };
export type ViewRow = RouteRow & { clash_say?: string; booked?: BookedDetails };
export type StopSpans = Record<string, { from: string; to: string; nights: number }>;
/** An option as GET /api/route returns it for a row (chips come from the server). */
export interface ViewOption {
  /** A stay on the stop's shortlist (the Stays page's heart). */ saved?: boolean;
  id: string; kind: string; name: string | null; offers: { site: string; price_total: number; currency?: string }[];
  /** The option's currency, for an offer that names none. */
  currency?: string;
  trip: { depart_at?: string; arrive_at?: string; duration_min?: number; stops?: number; from?: string; to?: string; number?: string; carrier?: string } | null;
  /** A train's tickets per class with how long ago they were checked (the server's line, owner 2026-11-30). */
  availability_line?: string;
  /** The server's chips per class (the family's classes first), the check's age and the headline (owner, live 35895). */
  seats?: SeatChip[]; seats_age?: string; seats_tag?: string | null;
  /** The operator's logo link (the server's pick: an airline's by its code, a train's or bus's looked up), loaded through /api/photo. */
  logo?: string | null;
  /** A stay's rating out of 10, its first photo link and its area, when the search has them. */
  rating?: number | null; photo?: string | null; area?: string | null; for_dates: string | null; stale: boolean; chips?: string[]; chip_kinds?: ("nights" | "clash" | "warning")[];
}

/** A stop where the family stays with family or friends (its stay skipped, live 35871): nothing to choose or book. */
const ownStay = (r: ViewRow) => r.type === "stop" && (r.mode as string | null) === "own";
/** A leg the family goes by road themselves (drive only, or two stops one airport serves): nothing to choose or book. */
export const byRoad = (r: ViewRow) => r.type === "leg" && r.mode === "drive" && !r.booking_id && !r.chosen_id;

/** Where the page opens, and the one row that reads amber: the first leg still to choose, else the first stay still to choose
 *  (a stay never waits on its legs, task 18). A row waiting on the agent
 *  (searching, no answer) is not the person's next decision. */
export function firstOpen(rows: ViewRow[]): string | null {
  const open = (r: ViewRow) => (r.status === "todo" || r.status === "options") && !ownStay(r) && !byRoad(r);
  return (rows.find((r) => r.type === "leg" && open(r)) ?? rows.find((r) => r.type === "stop" && open(r)))?.id ?? null;
}

/**
 * The one status a row shows, and its words (owner 2026-11-28; task 18: nothing reads "later", nothing is blocked): only the next
 * decision reads amber "to choose" ("stay to choose" for a stay); any other row still to choose reads the same words in grey; a row
 * stored "later" (none is written now) shows no status; to book is blue, done a tick; a clash keeps its own amber; a row waiting on
 * the agent says so in grey.
 */
export function statusWord(row: ViewRow, next: string | null = null): { status: RouteStatus; text?: string } {
  const isNext = row.id === next;
  if (ownStay(row)) return { status: "later", text: "staying with family" };
  if (byRoad(row)) return { status: "later", text: "by road" };
  switch (row.status) {
    case "todo": case "options":
      if (row.type === "stop") return { status: isNext ? "todo" : "later", text: "stay to choose" };
      return isNext ? { status: "todo", text: "to choose" } : { status: "later", text: "to choose" };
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
export function sellerPicks(o: Pick<ViewOption, "offers" | "currency"> & { name?: string | null }, currency = "INR"): { seller: string; price: string }[] {
  return [...o.offers].sort((a, b) => a.price_total - b.price_total).map((x) => ({ seller: x.site, price: money(x, o, currency) }));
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
export type StatusWord = "to choose" | "stay to choose" | "to book" | "booked" | "later" | "searching" | "staying with family" | "by road";
/** One option under an open card: same shape as a card, its price apart (at the right, over its button), and its one action. */
/** A train class's chip on its card (owner, live 35895): "3A · WL 58", coloured by its status. */
export type SeatChip = { class: string; label: string; tone: "ok" | "rac" | "wl" | "closed" | "unknown"; fare?: string };
export interface OptionCard { mode?: RouteRow["mode"]; id: string; title: string; subtitle: string; description: string; clash: boolean; action: "Choose" | "Choose (waitlist)" | "Book"; image?: string | null; seller?: string; price?: string;
  /** A train's chips per class (at most three), how many more, the check's age and its headline ("Waitlisted", "No seats"). */
  seats?: SeatChip[]; seatsMore?: number; seatsAge?: string; tag?: string;
  /** A leg option's flight-list row (task 18): operator at the left, times over codes, duration over the stops. */ leg?: LegLayout }
/** A leg option laid out like a flight list (owner 2026-11-29, MakeMyTrip-style). */
export interface LegLayout {
  operator: string; number: string;
  depart: { time: string; code: string }; arrive: { time: string; code: string; /** "+1" when it lands the next day. */ plusDays: number };
  /** "2h 50m", or "" when the agent gave none (local times cross time zones, so none is worked out). */ duration: string;
  /** "Direct", "1 stop", "1 stop via Belgrade", "2 stops", or "" when unknown. */ via: string;
}
export interface TimelineItem {
  id: string; kind: "start" | "home" | "leg" | "city";
  /** The mono column: the day, and the time for a booked leg. */
  left: { date: string; time?: string };
  card: { title: string; subtitle: string; description: string; status?: StatusWord; image?: string | null; tone?: "risk" | "ok" | "default" | "muted"; mode?: RouteRow["mode"]; n?: number;
    /** The agent is working on this row (a first search): the card shows a small loader. */ busy?: boolean };
  options?: OptionCard[];
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const FULL_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "Tue 2 Jun". */
const dayLabel = (d?: string) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${WD[new Date(`${d.slice(0, 10)}T00:00:00Z`).getUTCDay()]} ${dMon(d)}` : "");
const CURRENCY: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", INR: "₹" };
/** An amount in a currency: "₹1,17,099" (Indian grouping), "€58", "900 CZK" (a code without a symbol here goes after). */
export function formatMoney(amount: number, currency: string): string {
  const cur = currency.trim().toUpperCase();
  const n = Math.round(amount).toLocaleString(cur === "INR" ? "en-IN" : "en-GB");
  return CURRENCY[cur] ? `${CURRENCY[cur]}${n}` : `${n} ${cur}`;
}
/** A long multi-operator name on the option's left column (task 21): the first operator and how many more ("MÁV +2"), never
 *  broken inside a word; the full name goes in the title attribute. */
export function operatorShort(name: string): { text: string; full: string } {
  const parts = name.split(/\s*(?:\/|\+|,|&)\s*/).map((x) => x.trim()).filter(Boolean);
  return { text: parts.length > 1 ? `${parts[0]} +${parts.length - 1}` : name.trim(), full: name.trim() };
}

/** The person's currency from the app's settings (`currency`, an ISO code): INR unless set. */
export const personCurrency = (settings?: Record<string, unknown> | null): string => {
  const c = settings?.currency;
  return typeof c === "string" && /^[A-Za-z]{3}$/.test(c.trim()) ? c.trim().toUpperCase() : "INR";
};
const SYMBOL_CODE: Record<string, string> = { "€": "EUR", "$": "USD", "£": "GBP", "₹": "INR" };
/** A trailing "· €95", "· 95 EUR", "· ₹24,000" or "· 24,000" on an agent's option name: its currency (null when bare) and amount. */
export function namePrice(name: string | null | undefined): { currency: string | null; amount: number } | null {
  const m = /·\s*(?:([€$£₹])\s?|([A-Z]{3})\s)?(\d[\d,.]*)(?:\s?([A-Z]{3}))?\s*$/.exec(name ?? "");
  if (!m) return null;
  // Only a real currency's code: "KLM 1401", "ICE 123" or "39 AMS" is a service or a station, never a price (task 21).
  const code = [m[2], m[4]].find((c) => c && CODES.has(c));
  if ((m[2] && !CODES.has(m[2])) || (m[4] && !CODES.has(m[4]))) return null;
  const amount = Number(m[3].replace(/,/g, ""));
  if (!Number.isFinite(amount)) return null;
  return { currency: m[1] ? SYMBOL_CODE[m[1]] : code ?? null, amount };
}
const CODES = new Set(["EUR", "USD", "GBP", "INR", "CZK", "HUF", "CHF", "PLN", "SEK", "NOK", "DKK", "AED", "THB", "JPY", "SGD", "AUD", "CAD"]);
const WORD_CODE: Record<string, string> = { euro: "EUR", euros: "EUR", dollar: "USD", dollars: "USD", pound: "GBP", pounds: "GBP", rupee: "INR", rupees: "INR", rs: "INR" };
/** The one currency an option's text names outside its bracketed notes: a sign ("€"), a real ISO code ("EUR"), or a word
 *  ("euros", "Rs"); null when it names none or several (a "$30" bag fee in a note is not the fare's currency). */
export function textCurrency(text: string | null | undefined): string | null {
  const t = (text ?? "").replace(/\([^()]*\)/g, " ");
  const found = new Set<string>();
  for (const sgn of t.match(/[€$£₹]/g) ?? []) found.add(SYMBOL_CODE[sgn]);
  for (const w of t.split(/[^A-Za-z]+/)) { if (CODES.has(w)) found.add(w); const c = WORD_CODE[w.toLowerCase()]; if (c) found.add(c); }
  return found.size === 1 ? [...found][0] : null;
}
/** The currency a price shows in: the offer's, else the option's, else the one its name's trailing price shows ("· €95"), else any
 *  its text names; with none of those, the person's (the agent prices in it; coordinator's ruling: never a bare number). */
const currencyOf = (x: { currency?: string; price_total?: number }, o?: { currency?: string; name?: string | null }, person = "INR"): string => {
  if (x.currency ?? o?.currency) return (x.currency ?? o?.currency)!;
  // The name's trailing price says the currency only when it is this amount (task 21).
  const np = namePrice(o?.name);
  if (np?.currency && x.price_total != null && Math.round(np.amount) === Math.round(x.price_total)) return np.currency;
  return textCurrency(o?.name?.replace(/\s*·[^·]*$/, np ? "" : "$&")) ?? person;
};
function money(x: { price_total: number; currency?: string }, o?: { currency?: string; name?: string | null }, person = "INR"): string {
  return formatMoney(x.price_total, currencyOf(x, o, person));
}
/** A price the agent wrote as text (a thing to do's ticket): a bare number (no currency word or sign at all) is in the person's
 *  currency; anything else as written ("36 euros", "EUR 36", "Rs 500"). */
export function priceText(text: string, currency = "INR"): string {
  const t = text.trim();
  return /^\d[\d,]*(?:\.\d+)?$/.test(t) ? formatMoney(Number(t.replace(/,/g, "")), currency) : t;
}
const cheapest = (o: Pick<ViewOption, "offers">) => [...o.offers].sort((a, b) => a.price_total - b.price_total)[0];
const times = (t: ViewOption["trip"]) => (t?.depart_at && t.arrive_at ? `${hhmm(t.depart_at)} → ${hhmm(t.arrive_at)}` : "");
const sentence = (s: string) => (s && !/[.!?]$/.test(s) ? `${s}.` : s);

/** The way of travel an option's kind is (one mapping for the cards, the tabs and the old-dates list). */
export function modeOfKind(kind: string): RouteRow["mode"] | undefined {
  return ({ flight: "fly", train: "train", bus: "bus", ferry: "ferry" } as Record<string, RouteRow["mode"]>)[kind];
}
/** What the find-options intent tells the agent to search (flock.app.json, "kind: flight|train"; a test keeps the two the same). */
export const FIND_KINDS = ["train", "flight"] as const;
const KIND_PLURAL: Record<string, string> = { train: "trains", flight: "flights", bus: "buses", ferry: "ferries" };
const MODE_KIND: Record<string, string> = { fly: "flight", train: "train", bus: "bus", ferry: "ferry" };
const andList = (xs: string[]) => (xs.length <= 1 ? xs[0] ?? "" : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Another name an operator's service is sold under: an aside of only this adds nothing ("Eurostar (Thalys)"). */
const OPERATOR_ALIASES = new Set(["thalys", "eurostar", "ouigo", "izy"]);
const capital = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
const END = String.raw`(?=\s|$|·|,)`;

/** What an option card shows apart from its title: a piece of the title that says exactly this may go. */
export interface ShownOnCard {
  /** The leg's cities (its card's "Amsterdam to Paris") and the option's own station codes, when the agent gave them. */
  from?: string | null; to?: string | null; fromCode?: string | null; toCode?: string | null;
  /** YYYY-MM-DDTHH:MM, as the subtitle's times; the depart day is the card's day. */ depart?: string; arrive?: string;
  /** The price shown at the right, and its currency (null: shown bare); the person's currency (the agent prices in it). */
  price?: number; currency?: string | null; personCurrency?: string;
  /** As the subtitle's "direct" / "2 stops". */ stops?: number;
}

/** "Amsterdam Centraal→Paris Nord" or "AMS→CDG" taken out, only when its two ends are the leg's cities, or exactly the option's own codes from the agent. */
function dropStations(s: string, shown: ShownOnCard): string {
  const m = /\s*(?:→|->)\s*/.exec(s);
  if (!m) return s;
  const left = s.slice(0, m.index), right = s.slice(m.index + m[0].length);
  const codeL = /(^|\s)([A-Z]{3})$/.exec(left), codeR = /^([A-Z]{3})(?=\s|$|·|,)/.exec(right);
  // Codes go only when the agent gave the option's own codes and both match exactly: an unchecked pair may be another airport
  // (PNQ on a Mumbai leg), a route that stops short (AMS→CDG on Amsterdam → Nice) or not stations at all (ICE→TGV).
  const codesOk = codeL && codeR && !!shown.fromCode && !!shown.toCode && shown.fromCode === codeL[2] && shown.toCode === codeR[1];
  if (codesOk) return `${left.slice(0, codeL!.index + codeL![1].length)} ${right.slice(3)}`;
  if (!shown.from || !shown.to) return s;
  const a = left.toLowerCase().lastIndexOf(shown.from.toLowerCase());
  if (a < 0 || (a > 0 && !/\s/.test(left[a - 1])) || !right.toLowerCase().startsWith(shown.to.toLowerCase())) return s;
  const e = right.search(/\s+(?:\d{1,2}[:.]\d{2}\b|·|\(|non-?stop\b|direct\b|\d+\s*stops?\b|via\b|\+)/i);
  return `${left.slice(0, a)} ${right.slice(e < 0 ? right.length : e)}`;
}

/**
 * An agent's long option title split for the card (owner 2026-11-29; never dropping information, fix round 1): every bracketed
 * aside becomes the note, except an operator's other name ("(Thalys)"). The stations, times, stops, day and trailing price go only
 * when each says exactly what the card already shows (`shown`); anything else stays in the title, connections ("+ Air France
 * AF1341") and words after the number included. With nothing left, the raw title.
 */
export function splitOptionName(name: string | null | undefined, shown: ShownOnCard = {}): { title: string; note: string } {
  const raw = (name ?? "").trim();
  if (!raw) return { title: "Option", note: "" };
  const notes: string[] = [];
  let s = raw.replace(/\s*\(([^()]*)\)/g, (_, inner: string) => {
    const t = inner.trim();
    if (t && !OPERATOR_ALIASES.has(t.toLowerCase())) notes.push(t);
    return "";
  });
  // The trailing price goes only when it is the shown price in the shown currency (a bare one: shown bare, or in the person's).
  const np = namePrice(s);
  if (np && shown.price != null && Math.round(np.amount) === Math.round(shown.price)) {
    const same = np.currency ? np.currency === shown.currency : !shown.currency || shown.currency === (shown.personCurrency ?? "INR");
    if (same) s = s.replace(/\s*·[^·]*$/, "");
  }
  s = dropStations(s, shown);
  const shownTimes = [shown.depart, shown.arrive].filter((x): x is string => !!x && x.length >= 16).map(hhmm);
  s = s.replace(new RegExp(String.raw`(^|\s)(\d{1,2})[:.](\d{2})${END}`, "g"), (m, sp: string, h: string, mm: string) => (shownTimes.includes(`${h.padStart(2, "0")}:${mm}`) ? sp : m));
  if (shown.stops === 0) s = s.replace(new RegExp(String.raw`(^|\s)(?:non-?stop|direct)${END}`, "gi"), "$1");
  else if (typeof shown.stops === "number") s = s.replace(new RegExp(String.raw`(^|\s)${shown.stops}\s+stops?${END}`, "i"), "$1");
  if (shown.depart && /^\d{4}-\d{2}-\d{2}/.test(shown.depart)) {
    const day = Number(shown.depart.slice(8, 10)), mon = MONTH[Number(shown.depart.slice(5, 7)) - 1];
    s = s.replace(new RegExp(String.raw`(^|\s)${day}\s+${mon}[a-z]*\.?${END}`, "i"), "$1");
  }
  s = s.replace(/\s+/g, " ").replace(/^[\s·,-]+|[\s·,-]+$/g, "").trim();
  if (!s) return { title: raw, note: "" };
  return { title: s, note: notes.map((n) => sentence(capital(n))).join(" ") };
}

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A name's words with `part` taken out (its spaces optional: "KL 1401" matches "KL1401"). */
const without = (text: string, part: string) => {
  if (!part.trim()) return text;
  const re = new RegExp(`(^|\\s)${part.trim().replace(/\s+/g, "").split("").map(esc).join("\\s?")}(?=\\s|$|,|·)`, "i");
  return text.replace(re, "$1");
};
const stopsWord = (n?: number) => (n === 0 ? "Direct" : typeof n === "number" ? `${n} stop${n === 1 ? "" : "s"}` : "");
const dayDiff = (a?: string, b?: string) => (a && b && /^\d{4}-\d{2}-\d{2}/.test(a) && /^\d{4}-\d{2}-\d{2}/.test(b)
  ? Math.round((Date.parse(`${b.slice(0, 10)}T00:00:00Z`) - Date.parse(`${a.slice(0, 10)}T00:00:00Z`)) / 86_400_000) : 0);
/** What of an option's name the left column (operator, number) and the stops line do not say: kept for the description. */
function nameRest(o: ViewOption, shown: ShownOnCard): { rest: string; via: string; note: string } {
  const { title, note } = splitOptionName(o.name, shown);
  const { operator, number } = operatorOf(o.name, o.trip);
  let rest = without(without(title, operator), number).replace(/\s+/g, " ").replace(/^[\s·,-]+|[\s·,-]+$/g, "").trim();
  if (rest === title.trim() && !operator && !number) rest = ""; // nothing to strip: the name is the left column itself
  let via = "";
  const m = /^via\s+([^,·()+]+)$/i.exec(rest);
  if (m && (o.trip?.stops ?? 0) >= 1) { via = m[1].trim(); rest = ""; }
  return { rest, via, note };
}

/** A leg option as a flight-list row: who runs it (the agent's carrier and number, else read off the name), its times over their
 *  codes ("+1" a day later), the duration and the stops ("1 stop via Belgrade" when the name says where). */
export function legLayout(o: ViewOption, shown: ShownOnCard = {}): LegLayout {
  const { operator, number } = operatorOf(o.name, o.trip);
  const t = o.trip;
  const mins = t?.duration_min;
  const { via } = nameRest(o, shown);
  const stops = stopsWord(t?.stops);
  return {
    operator: operator || splitOptionName(o.name, shown).title, number,
    depart: { time: t?.depart_at && t.depart_at.length >= 16 ? hhmm(t.depart_at) : "", code: t?.from?.trim() ?? "" },
    arrive: { time: t?.arrive_at && t.arrive_at.length >= 16 ? hhmm(t.arrive_at) : "", code: t?.to?.trim() ?? "", plusDays: Math.max(0, dayDiff(t?.depart_at, t?.arrive_at)) },
    duration: typeof mins === "number" && mins > 0 ? duration(mins) : "",
    via: via && stops && stops !== "Direct" ? `${stops} via ${via}` : stops,
  };
}

/** A leg option's card (task 18): title = its times; the operator, number and logo its left column; the price at the right; the
 *  description only what is news: the rest of the agent's name, its notes, and clashes and warnings (never "keeps N nights"). */
function legOptionCard(o: ViewOption, from: string | null | undefined, to: string | null | undefined, currency: string): OptionCard {
  const best = cheapest(o);
  const shown: ShownOnCard = { from, to, fromCode: o.trip?.from ?? null, toCode: o.trip?.to ?? null, depart: o.trip?.depart_at, arrive: o.trip?.arrive_at, stops: o.trip?.stops,
    price: best?.price_total, currency: best ? currencyOf(best, o, currency) : null, personCurrency: currency };
  const leg = legLayout(o, shown);
  const { rest, note } = nameRest(o, shown);
  const chips = (o.chips ?? []).filter((_, i) => (o.chip_kinds ?? [])[i] !== "nights");
  // A train whose tickets were read (the server's seats): its own card (owner, live 35895).
  if (o.kind === "train" && (o.seats !== undefined || o.availability_line !== undefined)) {
    // A note that only repeats the train's name or number is not news.
    const bare = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, "");
    const repeats = !!note && (bare(note) === bare(o.trip?.number ?? "") || bare(trainName(o.name, o.trip?.number)).includes(bare(note)));
    return trainOptionCard(o, leg, [repeats ? "" : note, ...chips].filter(Boolean), best, currency);
  }
  return {
    id: o.id, title: [leg.depart.time, leg.arrive.time].filter(Boolean).join(" → ") || splitOptionName(o.name, shown).title,
    ...(best && { price: money(best, o, currency) }),
    subtitle: [leg.operator, leg.number].filter(Boolean).join(" "),
    // A train's tickets beside its times, first (owner 2026-11-30: never the time alone).
    description: [o.kind === "train" ? o.availability_line ?? "" : "", rest, note, ...chips].filter(Boolean).map(sentence).join(" "),
    clash: (o.chip_kinds ?? []).includes("clash"), action: "Choose", mode: modeOfKind(o.kind), image: photoSrc(o.logo), leg,
  };
}
/** A station's code: "Varkala (VAK)" → "VAK"; a short code as it is. */
const stationCode = (s?: string) => (/\(([A-Z]{2,5})\)/.exec(s ?? "")?.[1] ?? (s ?? "").trim());
/** A train's own name, its number taken off ("Kanyakumari Express (16526)", "16127 Ms Guruvayur Exp"). */
export function trainName(name: string | null, number?: string): string {
  let n = (name ?? "").trim();
  if (number) n = n.replace(new RegExp(`\\(?\\b${number.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b\\)?`, "g"), " ");
  return n.replace(/\s+/g, " ").replace(/^[\s·,.-]+|[\s·,.()-]+$/g, "").trim() || (name ?? "Train");
}
/** A train option's card (owner, live 35895): its name and number with its stations; overnight (never the halts count); one
 *  chip per class, at most three; when none of the family's classes has seats, the headline, and Choose says it waitlists. */
function trainOptionCard(o: ViewOption, leg: LegLayout, chips: string[], best: ReturnType<typeof cheapest>, currency: string): OptionCard {
  const t = o.trip;
  const number = t?.number ?? "";
  const codes = [stationCode(t?.from), stationCode(t?.to)].filter(Boolean).join(" → ");
  const overnight = !!t?.depart_at && !!t?.arrive_at && t.arrive_at.slice(0, 10) > t.depart_at.slice(0, 10);
  const seats = o.seats ?? [];
  return {
    id: o.id, title: [leg.depart.time, leg.arrive.time].filter(Boolean).join(" → ") || trainName(o.name, number),
    ...(best && { price: money(best, o, currency) }),
    subtitle: [trainName(o.name, number), number].filter(Boolean).join(" "),
    // Only what is news: how it misses what was asked, what choosing it changes. Never its name and number again.
    description: chips.map(sentence).join(" "),
    clash: (o.chip_kinds ?? []).includes("clash"), action: o.seats_tag ? "Choose (waitlist)" : "Choose", mode: "train", image: photoSrc(o.logo),
    leg: { ...leg, operator: trainName(o.name, number), number: [number, codes].filter(Boolean).join(" · "), via: overnight ? "Overnight" : "" },
    ...(seats.length && { seats: seats.slice(0, 3), ...(seats.length > 3 && { seatsMore: seats.length - 3 }) }),
    ...(o.seats_age && { seatsAge: o.seats_age }), ...(o.seats_tag && { tag: o.seats_tag }),
  };
}
function stayOptionCard(o: ViewOption, currency = "INR"): OptionCard {
  const best = cheapest(o);
  return {
    id: o.id, title: o.name ?? "Stay", ...(best && { price: money(best, o, currency) }),
    subtitle: [o.area, typeof o.rating === "number" ? o.rating.toFixed(1) : ""].filter(Boolean).join(" · "),
    description: sentence((o.chips ?? []).join(". ")), clash: (o.chip_kinds ?? []).includes("clash"), action: "Choose", image: photoSrc(o.photo),
  };
}

const MODE_GROUP: Record<string, string> = { train: "Trains", fly: "Flights", bus: "Buses", ferry: "Ferries", drive: "Drives", walk: "Walks", other: "Other" };
/** A leg's options by way of travel, for the tabs over them ("Trains 4 · Flights 2 · Buses 1"): only modes present, in the order
 *  the options came (the best first), each keeping that order. One group means the page shows no tabs. */
export function modeGroups(cards: OptionCard[]): { mode: string; label: string; items: OptionCard[] }[] {
  const out: { mode: string; label: string; items: OptionCard[] }[] = [];
  for (const c of cards) {
    const mode = c.mode ?? "other";
    let g = out.find((x) => x.mode === mode);
    if (!g) out.push((g = { mode, label: "", items: [] }));
    g.items.push(c);
  }
  return out.map((g) => ({ ...g, label: `${MODE_GROUP[g.mode] ?? "Other"} ${g.items.length}` }));
}

/** When the agent's answer is due, in the viewer's clock ("14:32"); "" with none. */
export function backBy(iso: string | null | undefined): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return "";
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
/** What a row being searched says (owner 2026-11-29): what is looked for, for when and whom, and when it is due back. */
export function searchingLine(o: { isLeg: boolean; date?: string; people?: number; stay?: { from: string; to: string }; deadline?: string | null; mode?: RouteRow["mode"] }): string {
  // A leg: its own way of travel when it has one, else what find-options searches.
  const kinds = o.mode && MODE_KIND[o.mode] ? [MODE_KIND[o.mode]] : [...FIND_KINDS];
  const what = o.isLeg ? `${andList(kinds.map((k) => KIND_PLURAL[k]))} for ${o.date ? dMon(o.date) : "this leg"}` : `stays for ${o.stay ? range(o.stay.from, o.stay.to) : "these nights"}`;
  const who = o.people ? `, ${o.people} ${o.people === 1 ? "person" : "people"}` : "";
  const by = backBy(o.deadline);
  return `Looking for ${what}${who}${by ? ` · back by ${by}` : ""}`;
}
/** A chosen option's sellers, cheapest first, each with Book. */
/** Task 19: a leg's seller is the chosen option's flight-list row (times, operator, logo) with that seller's price and the
 *  seller beside it; a stay's is the stay's name with the seller under it. Never "easyjet · ₹13,272" as a title. */
const sellerCards = (o: ViewOption, currency = "INR"): OptionCard[] => {
  const leg = o.kind === "stay" ? null : legLayout(o);
  return [...o.offers].sort((a, b) => a.price_total - b.price_total).map((x) => ({
    id: `${o.id}:${x.site}`, seller: x.site, price: money(x, o, currency), action: "Book" as const, clash: false, description: "",
    ...(leg
      ? { title: [leg.depart.time, leg.arrive.time].filter(Boolean).join(" → ") || (o.name ?? x.site), subtitle: [leg.operator, leg.number].filter(Boolean).join(" "), leg, mode: modeOfKind(o.kind), image: photoSrc(o.logo) }
      : { title: o.name ?? "Stay", subtitle: x.site, image: photoSrc(o.photo) }),
  }));
};

/** A row's status word on its card: only the next decision reads "to choose" (amber; "stay to choose" for a stay); every other
 *  open row the same words in grey (task 18: "later" read as blocked, and nothing is); a clash reads "to choose" in its own tone. */
function cardStatus(row: ViewRow, next: string | null): { status?: StatusWord; tone?: "risk" | "ok" | "muted" } {
  if (ownStay(row)) return { status: "staying with family", tone: "muted" };
  if (byRoad(row)) return { status: "by road", tone: "muted" };
  switch (row.status) {
    case "todo": case "options": {
      const word: StatusWord = row.type === "stop" ? "stay to choose" : "to choose";
      return row.id === next ? { status: word } : { status: word, tone: "muted" };
    }
    case "clash": return { status: "to choose", tone: "risk" };
    case "book": case "booking": return { status: "to book" };
    case "done": return { status: "booked", tone: "ok" };
    case "searching": return { status: "searching" };
    default: return { status: "later" };
  }
}

/** The state line a card's description slot carries while the row waits (owner-set wording, as before). */
function stateLine(row: ViewRow, stops: StopSpans, isLeg: boolean, list: ViewOption[], ask: { date?: string; people?: number } = {}): string {
  switch (row.status) {
    case "searching": return searchingLine({ isLeg, date: ask.date, people: ask.people, stay: stops[row.id], deadline: row.deadline_at, mode: row.mode });
    case "no_answer": return "No answer yet.";
    case "booking": return "Booking in progress. The agent will ask you in the chat if it needs something.";
    case "clash": return clashLine(row, stops);
    case "book": return row.chosen_id && list.some((o) => o.id === row.chosen_id && !o.offers.length) ? "No sellers yet." : "";
    default: return "";
  }
}

/** The Route list: one item per row, start and home plain, legs and cities as cards, the open row's options under it. */
/** `currency` is the person's: a bare price in an option's name is taken as theirs when matching it to the shown price. */
export function timelineItems(rows: ViewRow[], stops: StopSpans, options: Record<string, ViewOption[]> = {}, people?: number, currency = "INR"): TimelineItem[] {
  // The start and end rows read the travel's own days (the first leg's departure, the last leg's arrival), else the stays'.
  const span = travelSpan(rows, stops);
  const next = firstOpen(rows);
  let n = 0;
  return rows.map((r, i): TimelineItem => {
    if (r.type === "start" || r.type === "end") {
      const day = (r.type === "start" ? span.from : span.to) ?? undefined;
      return { id: r.id, kind: r.type === "start" ? "start" : "home", left: { date: dayLabel(day) }, card: { title: r.place ?? "", subtitle: "", description: "" } };
    }
    const list = options[r.id] ?? [];
    const fresh = splitOptions(list).fresh;
    const chosen = list.find((o) => o.id === r.chosen_id);
    const st = cardStatus(r, next);
    const busy = r.status === "searching" ? { busy: true } : {};
    if (r.type === "stop") {
      const s = stops[r.id];
      const subtitle = s ? `${nightsWord(s.nights)} · ${range(s.from, s.to)}` : r.nights != null ? nightsWord(r.nights) : "";
      const stayOpts = r.status === "options" ? fresh.map((o) => stayOptionCard(o, currency)) : (r.status === "book" || r.status === "no_answer") && chosen ? sellerCards(chosen, currency) : [];
      return {
        id: r.id, kind: "city", left: { date: dayLabel(s?.from) },
        card: { title: r.place ?? "", subtitle: r.booked?.name ? `${subtitle} · ${r.booked.name}` : chosen && (r.status === "book" || r.status === "booking" || r.status === "done") ? `${subtitle} · ${chosen.name ?? ""}` : subtitle,
          description: stateLine(r, stops, false, list, { people }), image: photoSrc(r.photo), n: ++n, ...st, ...busy },
        ...(stayOpts.length && { options: stayOpts }),
      };
    }
    const from = rows[i - 1]?.place ?? "", to = rows[i + 1]?.place ?? "";
    const picked = !!(r.mode && r.depart_at && r.arrive_at);
    const legOpts = r.status === "options" ? fresh.map((o) => legOptionCard(o, from, to, currency)) : (r.status === "book" || r.status === "no_answer") && chosen ? sellerCards(chosen, currency) : [];
    const best = chosen && cheapest(chosen);
    const mins = chosen?.trip?.duration_min;
    const chosenDesc = picked ? [typeof mins === "number" && mins > 0 ? duration(mins) : "", best ? money(best, chosen, currency) : ""].filter(Boolean).join(" · ") : "";
    // A booked leg reads as its ticket: provider and number, the ticket's own times.
    const bk = r.booked, bkTimes = bk?.from?.includes("T") ? `${hhmm(bk.from)}${bk.to?.includes("T") ? ` → ${hhmm(bk.to)}` : ""}` : "";
    const bkDay = bk?.from?.slice(0, 10);
    return {
      id: r.id, kind: "leg",
      left: bk ? { date: dayLabel(bkDay ?? r.depart_at ?? legDate(rows, i, stops)), ...(r.status === "done" && bk.from?.includes("T") && { time: hhmm(bk.from) }) }
        : { date: dayLabel(r.depart_at ?? legDate(rows, i, stops)), ...(r.status === "done" && r.depart_at && { time: hhmm(r.depart_at) }) },
      card: {
        title: `${from} to ${to}`,
        subtitle: bk ? [[bk.provider, bk.number].filter(Boolean).join(" "), bkTimes].filter(Boolean).join(" · ") : picked ? [chosenName(chosen) ?? MODE_WORD[r.mode!], `${hhmm(r.depart_at!)} → ${hhmm(r.arrive_at!)}`].join(" · ") : byRoad(r) ? "By road: nothing to book" : "No way chosen yet",
        description: stateLine(r, stops, true, list, { date: legDate(rows, i, stops), people }) || (bk ? "" : chosenDesc), image: null, ...(picked && { mode: r.mode }), ...st, ...busy,
      },
      ...(legOpts.length && { options: legOpts }),
    };
  });
}

/** The one amber row: a row to choose that is the next decision (not grey, not a clash). */
export const isNextDecision = (i: TimelineItem) => (i.card.status === "to choose" || i.card.status === "stay to choose") && !i.card.tone;

/** A chosen option's short name on its leg card ("KLM KL1401", not the agent's whole line with its stations and times). */
function chosenName(o?: ViewOption): string | undefined {
  if (!o) return undefined;
  const { operator, number } = operatorOf(o.name, o.trip);
  return operator && number ? `${operator} ${number}` : o.name ?? undefined;
}

/** The card open on load: the next decision (a row to choose), else the first one to book; none when all is settled. */
export function firstOpenId(items: TimelineItem[]): string | null {
  return (items.find((i) => isNextDecision(i)) ?? items.find((i) => i.card.status === "to book" && i.options?.length))?.id ?? null;
}

/** Who travels, as the header says it: "2 adults, 1 child (6)". A child is never counted as an adult. */
export type Travellers = { adults?: number | null; children_ages?: number[] | null };
export function travellersWord(t?: Travellers | number | null): string {
  const { adults, children_ages: kids = [] } = typeof t === "number" ? { adults: t, children_ages: [] } : t ?? {};
  const a = adults ? `${adults} adult${adults === 1 ? "" : "s"}` : "";
  const k = kids?.length ? `${kids.length} ${kids.length === 1 ? "child" : "children"} (${kids.join(", ")})` : "";
  return [a, k].filter(Boolean).join(", ");
}

/** The header line: "2 – 13 June · 2 adults · 11 nights", "25 – 30 December · 2 adults, 1 child (6) · 5 nights (3 in Varkala)". */
export function tripSubtitle(rows: ViewRow[], stops: StopSpans, travellers?: Travellers | number | null): string {
  const who = travellersWord(travellers);
  const spans = rows.filter((r) => r.type === "stop").map((r) => stops[r.id]).filter(Boolean);
  if (!spans.length) return who;
  // The dates the family travels: the first leg's departure to the last leg's arrival, else the stays'.
  const { from, to } = travelSpan(rows, stops);
  const a = from ?? spans[0].from, b = to ?? spans[spans.length - 1].to;
  const m = (d: string) => FULL_MONTHS[Number(d.slice(5, 7)) - 1];
  const dates = a.slice(5, 7) === b.slice(5, 7) ? `${Number(a.slice(8, 10))} – ${Number(b.slice(8, 10))} ${m(b)}` : `${Number(a.slice(8, 10))} ${m(a)} – ${Number(b.slice(8, 10))} ${m(b)}`;
  const nights = spans.reduce((s, x) => s + x.nights, 0);
  // The trip's own nights (live 35871: "3 nights" read as the trip when two more were on trains): when the trip runs longer
  // than its stays, both, the stays' in plain words: "5 nights (3 in Varkala)".
  const tripNights = Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
  const stays = rows.filter((r) => r.type === "stop" && stops[r.id]).map((r) => ({ place: r.place || "the stop", n: stops[r.id].nights }));
  const said = tripNights > nights
    ? `${nightsWord(tripNights)} (${stays.length <= 3 ? stays.map((s) => `${s.n} in ${s.place}`).join(", ") : `${nights} at the stops`})`
    : nightsWord(nights);
  return [dates, who, said].filter(Boolean).join(" · ");
}

/** The page's title when the server has not sent one: the trip's name by the same rule (server/format.ts tripName), without the
 *  stops' countries (only the server keeps those). The Route read's own `title` is used first. */
export function tripTitle(rows: ViewRow[], destination?: string | null, name?: string | null, start?: string | null): string {
  return tripName({ name, destination, start, stops: rows.filter((r) => r.type === "stop" && r.place).map((r) => ({ place: r.place! })) });
}
