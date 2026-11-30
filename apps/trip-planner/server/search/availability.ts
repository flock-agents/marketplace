// A train's ticket availability (owner 2026-11-30: "when providing train options, we need to always provide with the
// availability of tickets. Not just the time. It's not like flights where we can go ahead and book with just the time.").
// The find-options job reads it per class on the travel date (IRCTC, ConfirmTkt) and sends it on each train item; the app keeps
// it on the option's trip, ranks by it, and says it on the card, to the agent and to the group, with when it was checked.
// Pure: no kit.

export type AvailabilityKind = "available" | "rac" | "wl" | "closed" | "unknown";
export type ClassAvailability = { class: string; status: string; kind: AvailabilityKind; count?: number; fare?: number; checked_at?: string };

/** "AVAILABLE-0042" → available 42; "RAC12", "RAC 5"; "GNWL12/WL8" → wl 8 (the current position, after the slash); "CNF" →
 *  available; "REGRET", "NOT AVAILABLE" → closed. IRCTC writes them compact ("WL22", "PQWL5") or spaced. */
export function statusOf(status: string): { kind: AvailabilityKind; count?: number } {
  const s = status.trim().toUpperCase();
  const current = s.split("/").at(-1) ?? s;
  const n = /(\d+)/.exec(current)?.[1] ?? /(\d+)/.exec(s)?.[1];
  const count = n != null ? Number(n) : undefined;
  const withCount = (kind: AvailabilityKind) => (count != null ? { kind, count } : { kind });
  if (/\b(REGRET|NOT\s*(AVAILABLE|BOOKABLE)|DEPARTED|CHART\s*PREPARED|CANCELLED|CLOSED)\b/.test(s)) return { kind: "closed" };
  // The current status (after any "/"): a waitlist that cleared reads "…/CNF".
  if (/^(AVAILABLE|AVL|AVBL|CURR_AVBL|CNF|CONFIRM)/.test(current)) return withCount("available");
  if (/^RAC/.test(current)) return withCount("rac");
  if (/^(GNWL|RLWL|PQWL|TQWL|RSWL|NPWL|WL)/.test(current)) return withCount("wl");
  return { kind: "unknown" };
}

const isoOf = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined);

/** A job's `availability` as the app keeps it; null when none was sent (not checked), [] when it was sent empty (not read). */
export function parseAvailability(raw: unknown): ClassAvailability[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ClassAvailability[] = [];
  for (const x of raw) {
    if (!x || typeof x !== "object") continue;
    const r = x as Record<string, unknown>;
    const cls = typeof r.class === "string" ? r.class.trim().toUpperCase() : "";
    const status = typeof r.status === "string" ? r.status.trim() : "";
    if (!cls || !status) continue;
    const st = statusOf(status);
    const count = typeof r.count === "number" && Number.isFinite(r.count) ? r.count : st.count;
    const fare = typeof r.fare === "number" && Number.isFinite(r.fare) && r.fare > 0 ? r.fare : undefined;
    const checked_at = isoOf(r.checked_at);
    out.push({ class: cls, status, kind: st.kind, ...(count != null && { count }), ...(fare != null && { fare }), ...(checked_at && { checked_at }) });
  }
  return out;
}

const TIER: Record<AvailabilityKind, number> = { available: 0, rac: 1, unknown: 2, wl: 3, closed: 4 };
/** For ranking, the best class's: confirmed seats 0, RAC 1, not checked (or nothing readable) 2, waitlisted 3, all closed 4. */
export function availabilityTier(list: ClassAvailability[] | null | undefined): number {
  if (!list?.length) return 2;
  return Math.min(...list.map((c) => TIER[c.kind]));
}
/** Every class it was checked in is closed (REGRET, not bookable). */
export const notBookable = (list: ClassAvailability[] | null | undefined) => !!list?.length && list.every((c) => c.kind === "closed");

/** One class as the family reads it: "3A Available 42", "2A WL 12", "SL Regret". */
export function classWords(c: ClassAvailability, sep = " "): string {
  const n = c.count != null ? ` ${c.count}` : "";
  const word = c.kind === "available" ? `Available${n}` : c.kind === "rac" ? `RAC${n}` : c.kind === "wl" ? `WL${n}`
    : c.kind === "closed" ? (/REGRET/i.test(c.status) ? "Regret" : "Not bookable") : c.status;
  return `${c.class}${sep}${word}`;
}

/** How long ago it was checked: "checked 2h ago"; past a day it may have changed. */
export function checkedAge(list: ClassAvailability[], now: Date): string {
  const times = list.map((c) => c.checked_at).filter((t): t is string => !!t).map((t) => Date.parse(t));
  if (!times.length) return "";
  const mins = Math.max(0, Math.round((now.getTime() - Math.max(...times)) / 60_000));
  if (mins < 1) return "checked just now";
  const ago = mins < 60 ? `${mins}m` : mins < 24 * 60 ? `${Math.round(mins / 60)}h` : `${Math.round(mins / 1440)}d`;
  return `checked ${ago} ago${mins >= 24 * 60 ? ", may have changed" : ""}`;
}

/** The card's, the agent's and the group's line: "3A: Available 42 · 2A: WL 12 · checked 2h ago". */
export function availabilityLine(list: ClassAvailability[] | null | undefined, now: Date): string {
  if (list == null) return "Availability not checked";
  if (!list.length) return "Availability could not be read";
  const age = checkedAge(list, now);
  return [...list.map((c) => classWords(c, ": ")), ...(age ? [age] : [])].join(" · ");
}

/** The classes a family usually takes when the brief names none: the comfortable ones first. */
export const DEFAULT_FIT_CLASSES = ["3A", "2A", "1A", "CC", "EC"];
export type SeatChip = { class: string; label: string; tone: "ok" | "rac" | "wl" | "closed" | "unknown"; fare?: string };
const TONE: Record<AvailabilityKind, SeatChip["tone"]> = { available: "ok", rac: "rac", wl: "wl", closed: "closed", unknown: "unknown" };

/**
 * The card's chips, one per class (owner, live 35895): the family's classes first (the brief's `train_classes`, else the
 * usual ones), then the rest; each "3A · WL 58" with its fare when known. And the headline: "Waitlisted" or "No seats" when
 * none of the family's classes has seats (or RAC); none otherwise, or when nothing was read.
 */
export function seatsOf(list: ClassAvailability[] | null | undefined, fit: string[] = DEFAULT_FIT_CLASSES): { seats: SeatChip[]; tag: "Waitlisted" | "No seats" | null } {
  if (!list?.length) return { seats: [], tag: null };
  const want = fit.map((c) => c.toUpperCase());
  const rank = (c: ClassAvailability) => (want.indexOf(c.class) >= 0 ? want.indexOf(c.class) : 100 + list.indexOf(c));
  const ordered = [...list].sort((a, b) => rank(a) - rank(b));
  const word = (c: ClassAvailability) => {
    const n = c.count != null ? ` ${c.count}` : "";
    return c.kind === "available" ? `Avl${n}` : c.kind === "rac" ? `RAC${n}` : c.kind === "wl" ? `WL${n}` : c.kind === "closed" ? (/REGRET/i.test(c.status) ? "Regret" : "No seats") : c.status;
  };
  const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
  const seats = ordered.map((c): SeatChip => ({ class: c.class, label: `${c.class} · ${word(c)}`, tone: TONE[c.kind], ...(c.fare != null && { fare: inr(c.fare) }) }));
  const fitting = ordered.filter((c) => want.includes(c.class));
  const judged = (fitting.length ? fitting : ordered).filter((c) => c.kind !== "unknown");
  const tag = !judged.length || judged.some((c) => c.kind === "available" || c.kind === "rac") ? null
    : judged.some((c) => c.kind === "wl") ? "Waitlisted" : "No seats";
  return { seats, tag };
}
