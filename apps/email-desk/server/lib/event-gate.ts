// Which dated facts are calendar events. Ported verbatim from Flock's wiki/event-gate.ts (pure: no I/O; `today` is the
// owner-local date, YYYY-MM-DD, supplied by the caller). The family push (family/push.ts factItem) gates a family fact the
// way Calendar Desk gates an event, and reads the owner-local date and time the gate gives. Flock gates the facts it hands
// back too (memory.extract `family.blocks`); the app gates again because it needs the gate's date and time, not only its yes.
// Unrated facts (salience null) never qualify; a booked journey or stay (isBookedTravel) has a lower salience floor.
import type { ExtractedFactWire } from "@flock/app-sdk";

export const EVENT_SALIENCE_FLOOR = 0.6; // owner-approved 2026-10-05 (eval 34/37 both runs; junk <= 0.5)
export const EVENT_HORIZON_DAYS = 90;

// A BOOKED JOURNEY OR STAY (owner, 2026-11-29). Booking mail is full of dated travel lines that are not the trip: "must carry an
// ID proof for the 25 Dec journey", "web check-in opens 24 Dec", "travel insurance covers 25-29 Dec", "train arrives at 12:02".
// Content shows the booking when it names the booking's identifier (a PNR, booking, reference or confirmation number; a flight,
// train or bus number, "flight IndiGo 6E-6404" included) or its departure, check-in or check-out with a time or a place. Advice
// and cover wording (must, carry, advised, opens, covers, insurance, policy) vetoes it, except in a fact that has both the
// identifier and the departure or check-in time: IRCTC itemises the insurance in a booking's fare. A cancellation or a refund,
// and a "check-in closes" line, are never a booking. Such a fact is an event on its date (extraction), and a travel one has the
// lower BOOKED_TRAVEL_SALIENCE_FLOOR (the gate below; unrated stays out).
export const BOOKED_TRAVEL_SALIENCE_FLOOR = 0.3;
// A number with a digit in it after its label: "PNR 4560634299", "Booking ID 44907768926723363433", "Ref JDP4SB".
const BOOKING_NUMBER = /\b(?:pnr|booking\s*(?:id|ref(?:erence)?|no\.?|number|code)|reference(?:\s*(?:no\.?|number|code))?|confirmation\s*(?:no\.?|number|code)|ref(?:\s*no\.?)?)\b\s*[:#.-]?\s*(?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{4,}/i;
// "train 06524", "flight 6E 6404", "flight no. 512", "flight IndiGo 6E-6404", "Bus 7712". The code carries a capital or is all digits.
const SERVICE_NUMBER = /\b(?:[Ff]light|[Tt]rain|[Bb]us)\s*(?:[Nn]o\.?|[Nn]umber|#)?\s*[:#]?\s*(?:[A-Z][A-Za-z]+\s+){0,2}(?:(?:[A-Z][A-Z0-9]|[0-9][A-Z])[ -]?\d{2,4}|\d{3,5})\b/;
// Its departure, check-in or check-out with a time ("departing 22:00", "checking in on 26 Dec at 1:00 PM") or a place.
const LEAVES_AT = /\b(?:depart(?:s|ed|ing|ure)?|check(?:s|ed|ing)?[- ]?(?:in|out))\b[^.;]{0,40}?(?:\b\d{1,2}[:.]\d{2}\b|\b\d{1,2}\s*(?:am|pm)\b)/i;
const LEAVES_FROM = /\b(?:[Dd]epart(?:s|ed|ing|ure)?|[Cc]heck(?:s|ed|ing)?[- ]?(?:in|out))\b[^.;]{0,40}?\b(?:from|to|at)\s+[A-Z]/;
const ADVICE_OR_COVER = /\b(?:must|carry|carrying|remember|advis(?:e|es|ed|ory)|opens?|covers?|coverage|insurance|insured|policy)\b/i;
const NEVER_A_BOOKING = /\b(?:cancel(?:l?ed|s)?|cancellation\s+of|refund(?:ed|s)?)\b|\b(?:check[- ]?in|boarding|bag\s+drop)\b[^.;]{0,30}\bclos(?:es|ed|ing)\b/i;

// A CANCELLED BOOKING (owner, 2026-11-29). A cancellation is never a booking (above), but it is news for the calendar: the
// booked journey it names comes off. It counts only when it happened, for travel, in a clause of its own:
//   - a cancellation that happened ("was cancelled", "has been cancelled", "cancelled successfully / as per / as of"), never a
//     negated one ("was not cancelled", "hasn't been cancelled", "never cancelled": a strike notice says that of a running train);
//   - never a policy, fee or condition in the same clause ("free cancellation until", "if cancelled before", "can be
//     cancelled", "cancellation charges of Rs 240 apply" on its own), but "cancellation charges apply; the ticket was cancelled
//     successfully" is a cancellation: its own clause says so;
//   - only travel: the fact names a train, flight, bus, PNR, ticket, hotel, stay, booking, reservation, journey or trip (an
//     order or an appointment cancelled is not the trip's).
// cancellationText gives the words the cancellation is about: its clauses, each cut where a rebooking starts ("… and rebooked
// as PNR B", "new PNR"), so the caller matches only the booking the cancel verb attaches to.
const CANCELLED = /\b(?:was|were|has\s+been|have\s+been|had\s+been|is|got|been)\s+(?:\w+\s+){0,2}cancel(?:l)?ed\b|\bhad\s+(?:(?:a|an|the|their|his|her|my|our)\s+)?(?:\w+\s+){0,3}cancel(?:l)?ed\b|\bcancel(?:l)?ed\s+(?:successfully|as\s+(?:per|of))\b/i;
const NOT_CANCELLED = /\b(?:not|never|no\s+longer)\b(?:\s+\w+){0,3}?\s+cancel(?:l)?ed\b|n['’]t(?:\s+\w+){0,2}?\s+cancel(?:l)?ed\b/i;
const CANCELLATION_TERMS = /\b(?:if|can|could|may|unless|policy|fee|fees|charge|charges|free\s+cancellation|cancellation\s+(?:fee|charge|policy))\b/i;
const TRAVEL_WORDS = /\b(?:train|trains|flight|flights|bus|pnr|ticket|tickets|e-ticket|hotel|stay|booking|reservation|journey|trip|itinerary|berth|seat)\b/i;
// A partial cancellation or a change is not the booking gone (review, task 26): "has been partially cancelled", "cancelled for
// passenger 2", "one of the tickets", "was modified: the earlier dates were cancelled", "rescheduled".
const PARTIAL_OR_CHANGE = /\b(?:partial(?:ly)?|for\s+(?:passenger|one|some|two|three)|one\s+of|some\s+of|modif(?:ied|y|ication)|changed|amended|reschedul(?:ed|ing|e)|earlier\s+dates?|old\s+(?:booking|dates?))\b/i;
const REBOOKING = /\b(?:re-?booked|rebooking|new\s+(?:pnr|booking|ticket|reservation)|replaced\s+(?:by|with)|instead)\b/i;

// Clauses end at ";", a line break, or a full stop that ends a sentence (not "PNR No. 47…", "Rs. 3841", "Dr. Rao").
const clausesOf = (content: string) => content
  .split(/;\s*|\n|(?<!\b(?:No|Nos|Rs|Dr|Mr|Mrs|Ms|St|Ref|vs|approx))\.\s+(?=[A-Z])/)
  .map((c) => c.trim()).filter(Boolean);
const cancelClause = (c: string) => CANCELLED.test(c) && !NOT_CANCELLED.test(c) && !CANCELLATION_TERMS.test(c) && !PARTIAL_OR_CHANGE.test(c);

/** Does this text say a booking was modified or rescheduled (then no line of it cancels the booking)? */
export function saysBookingChanged(text: string | null | undefined): boolean {
  return !!text && /\b(?:modif(?:ied|ication)|reschedul(?:ed|ing)|amended|date\s+change[ds]?)\b/i.test(text);
}

/** Does this fact's content say a travel booking was cancelled (see above)? */
export function isTravelCancellation(content: string | null | undefined): boolean {
  return !!content && TRAVEL_WORDS.test(content) && clausesOf(content).some(cancelClause);
}

/** The words a cancellation is about (see above): its cancelling clauses, each cut before a rebooking. "" when none. */
export function cancellationText(content: string | null | undefined): string {
  if (!content) return "";
  return clausesOf(content).filter(cancelClause).map((c) => { const m = REBOOKING.exec(c); return m ? c.slice(0, m.index) : c; }).join(". ");
}

/** Does this fact's content show a booking (see above)? */
export function isBookedTravel(content: string | null | undefined): boolean {
  if (!content) return false;
  if (NEVER_A_BOOKING.test(content)) return false;
  const named = BOOKING_NUMBER.test(content) || SERVICE_NUMBER.test(content);
  const leaves = LEAVES_AT.test(content) || LEAVES_FROM.test(content);
  if (!named && !leaves) return false;
  const advice = content.search(ADVICE_OR_COVER);
  if (advice < 0) return true;
  // An insurance or advice line that names the booking it is about ("X has travel insurance for the train PNR … departing
  // 22:00") is not the booking: the booking's own evidence comes first in a booking fact ("… PNR …, departing 15:49. Total
  // fare includes … travel insurance").
  const evidence = [BOOKING_NUMBER, SERVICE_NUMBER, LEAVES_AT, LEAVES_FROM].map((re) => content.search(re)).filter((i) => i >= 0);
  return named && leaves && Math.min(...evidence) < advice;
}

/** A travel line about cover or advice, not a journey ("Rail travel insurance … covers them …", "must carry an ID for the
 *  journey"): never an event, whatever its salience (live 2026-11-29: the insurance line reached the family's calendar). */
export function isTravelAdvice(content: string | null | undefined): boolean {
  if (!content || !ADVICE_OR_COVER.test(content) || isBookedTravel(content)) return false;
  // A booking that names its id or service and mentions the insurance only in its fare ("… for a total fare of Rs. 3,096.75
  // including travel insurance for 3 passengers") is not an insurance line: the cover is not its subject.
  const named = BOOKING_NUMBER.test(content) || SERVICE_NUMBER.test(content);
  const rest = content
    .replace(/\b(?:includ(?:es|ing|ed)|with|plus)\s+(?:\w+\s+){0,3}?(?:travel\s+)?insurance(?:\s+(?:cover\s+)?for\s+(?:all\s+)?\w+\s+passengers?)?/gi, "")
    .replace(/\b(?:travel\s+)?insurance\s+(?:is\s+)?included(?:\s+for\s+(?:all\s+)?\w+\s+passengers?)?/gi, "");
  return !(named && !ADVICE_OR_COVER.test(rest));
}
export type GateReason = "no-date" | "no-role" | "past" | "beyond-horizon" | "unrated" | "low-salience" | "deadline" | "milestone" | "state" | "family-calendar" | "travel-advice";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parse(d: string): { y: number; m: number; d: number } | null {
  const m = DATE_RE.exec(d);
  if (!m) return null;
  const y = +m[1]!, mo = +m[2]!, da = +m[3]!;
  const probe = new Date(Date.UTC(y, mo - 1, da));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== da) return null;
  return { y, m: mo, d: da };
}
const fmt = (y: number, m: number, d: number) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
function dayNumber(s: string): number {
  const p = parse(s)!;
  return Math.round(Date.UTC(p.y, p.m - 1, p.d) / 86_400_000);
}

/** The date an event for this `when` falls on: the stored date, or for yearly the next
 *  occurrence on or after `today` (Feb 29 becomes Feb 28 in non-leap years). */
export function eventDateOf(when: { date: string; recurrence?: "yearly" | null } | null, today: string): string | null {
  if (!when) return null;
  const p = parse(when.date);
  if (!p) return null;
  if (when.recurrence !== "yearly") return fmt(p.y, p.m, p.d);
  const t = parse(today);
  if (!t) return fmt(p.y, p.m, p.d);
  const on = (y: number) => (p.m === 2 && p.d === 29 && !isLeap(y) ? fmt(y, 2, 28) : fmt(y, p.m, p.d));
  const thisYear = on(t.y);
  return thisYear >= today ? thisYear : on(t.y + 1);
}

const validTz = (tz: string): boolean => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };

/** Wall-clock `date` `time` in `fromTz` -> the same instant's date/time in `toTz`. */
function convertWall(date: string, time: string, fromTz: string, toTz: string): { date: string; time: string } | null {
  const d = parse(date);
  const tm = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !tm) return null;
  const offset = (at: number, tz: string) => {
    const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(at));
    const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
    return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"), g("second")) - Math.floor(at / 1000) * 1000;
  };
  const wall = Date.UTC(d.y, d.m - 1, d.d, +tm[1]!, +tm[2]!);
  let instant = wall - offset(wall, fromTz);
  instant = wall - offset(instant, fromTz); // second pass for DST edges
  const local = new Date(instant + offset(instant, toTz));
  return { date: fmt(local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate()), time: `${String(local.getUTCHours()).padStart(2, "0")}:${String(local.getUTCMinutes()).padStart(2, "0")}` };
}

/** `ownerTz` is the owner's IANA zone. A fact time stated in another zone (`when.tz`) is converted
 *  to it, and the converted date drives the past/horizon checks. An invalid `when.tz` is treated
 *  as the owner tz (the time is taken as owner-local rather than dropping the fact). */
export function qualifiesAsEvent(
  f: { when: ExtractedFactWire["when"] | undefined; dateRole: string | null | undefined; salience: number | null | undefined; kind?: string | null; familyPush?: string | null; content?: string | null },
  today: string,
  ownerTz: string,
): { ok: true; date: string; time: string | null } | { ok: false; reason: GateReason } {
  if (f.familyPush) return { ok: false, reason: "family-calendar" };
  // Multi-day events are dated by their start: `when.end` is ignored in v1.
  let date: string | null;
  let time: string | null = f.when?.time ?? null;
  const tz = f.when?.tz;
  const convert = !!(time && tz && tz !== ownerTz && validTz(tz) && validTz(ownerTz));
  if (convert && f.when?.recurrence === "yearly") {
    // Pick the occurrence AFTER converting to the owner tz: the stored-tz date may be
    // "yesterday" while the owner-local one is today (or the reverse), so try neighbouring years.
    const p = parse(f.when!.date), t = parse(today);
    date = null;
    if (p && t) {
      for (const y of [t.y - 1, t.y, t.y + 1, t.y + 2]) {
        const occ = p.m === 2 && p.d === 29 && !isLeap(y) ? fmt(y, 2, 28) : fmt(y, p.m, p.d);
        const c = convertWall(occ, time!, tz!, ownerTz);
        if (c && c.date >= today) { date = c.date; time = c.time; break; }
      }
    }
  } else {
    date = eventDateOf(f.when ?? null, today);
    if (date && convert) {
      const c = convertWall(date, time!, tz!, ownerTz);
      if (c) { date = c.date; time = c.time; }
    }
  }
  if (!date) return { ok: false, reason: "no-date" };
  // A promise or ask stays a TODO, never a calendar event.
  if (f.dateRole === "deadline") return { ok: false, reason: "deadline" };
  // A milestone records something landing or happening: a log entry, not a slot in the day.
  if (f.dateRole === "milestone") return { ok: false, reason: "milestone" };
  // A standing state (a routine, a goal) is not an event on its date.
  if (f.kind === "state") return { ok: false, reason: "state" };
  if (!f.dateRole) return { ok: false, reason: "no-role" };
  // Cover or advice about a journey is not the journey (isTravelAdvice).
  if (f.dateRole === "travel" && isTravelAdvice(f.content)) return { ok: false, reason: "travel-advice" };
  if (date < today) return { ok: false, reason: "past" };
  if (dayNumber(date) > dayNumber(today) + EVENT_HORIZON_DAYS) return { ok: false, reason: "beyond-horizon" };
  if (f.salience === null || f.salience === undefined) return { ok: false, reason: "unrated" };
  // A booked journey or stay has the lower floor (owner, 2026-11-29): a family's hotel stay was rated 0.4 in one run and 0.95 in
  // another. Only travel whose content shows the booking (isBookedTravel); every other rule above still applies.
  const floor = f.dateRole === "travel" && isBookedTravel(f.content) ? BOOKED_TRAVEL_SALIENCE_FLOOR : EVENT_SALIENCE_FLOOR;
  if (f.salience < floor) return { ok: false, reason: "low-salience" };
  return { ok: true, date, time };
}
