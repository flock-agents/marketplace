// Which events get a photo the calendar finds itself (3.7.0, owner 2026-12-06), decided in code, the same every time:
// - a trip (its journeys, its stays, a span over several days, all within a few days of each other) is photographed at its
//   DESTINATION, the place away from home, on every event of it, the journey back included. Home is the household's town when
//   known, else where the trip's first journey left from; home is never photographed;
// - a stay: its own photo (its site's preview picture when its notes give a link, else Wikipedia by its name), else the
//   destination's;
// - an outing to a place (a zoo, a museum, a beach, a fort, a park, "Visit to ..."): the place's photo.
// Everything else gets none: school, classes, appointments, meetings, deadlines, anything that repeats. Plan-prep's type for the
// event (journey, stay), when it has one, also counts. A photo a source sent is never looked up (event-photos.ts).
import type { PhotoSubject } from "./photo-find";

export type SubjectEvent = { id: string; title: string; date: string; end_date?: string | null; start_time?: string | null; location: string | null; notes: string | null;
  kind: string; repeat: string; status: string };
export type PhotoWhy = "travel" | "trip" | "stay" | "outing";
/** One lookup: a page's preview picture, or a Wikipedia search with what its article must be of. */
export type Ask = { page: string } | { query: string; subject: PhotoSubject };
/** What to look up for an event, in order (the first that finds one wins); `key` changes when any of it does. */
export interface PhotoPlan { why: PhotoWhy; asks: Ask[]; key: string }

/** Bumped when the rule changes, so every found photo (and every "none") is looked up again once; a source's never. */
const RULE = "v2";
/** Travel this many days apart or closer is one trip. */
const TRIP_GAP_DAYS = 3;

const TRAVEL = /\b(flight|flights|fly|flying|train|bus|coach|ferry|cruise|journey)\b/i;
const TRIP = /\b(trip|holiday|holidays|vacation|getaway|tour)\b/i;
const STAY = /\b(stay|hotel|resort|homestay|home stay|villa|hostel|airbnb|lodge|guest ?house|cottage)\b/i;
const OUTING = /\b(visit|outing|picnic|zoo|museum|park|fort|palace|beach|lake|falls|waterfall|temple|aquarium|safari|trek|trekking|hike|hiking|amusement|excursion|sightseeing|day out|boating|gardens?|sanctuary|planetarium|wonderla|snow ?world)\b/i;
/** Ordinary family life: never a place worth a photo, whatever else the title says (an outing or a trip span only). */
const ORDINARY = /\b(school|class|classes|lesson|lessons|tuition|coaching|practice|training|exam|exams|test|ptm|parent[- ]teacher|meeting|appointment|doctor|dentist|clinic|hospital|vaccin\w*|check-?up|fee|fees|due|deadline|submit|submission|call|interview|webinar|homework|assignment|swimming|football|cricket|dance|music|piano|karate|tennis|badminton|skating|office|work)\b/i;
const COUNTRIES = new Set(["india", "usa", "us", "united states", "uk", "united kingdom", "uae", "united arab emirates", "france", "germany", "italy", "spain", "japan", "singapore", "thailand", "sri lanka", "nepal", "czech republic", "czechia", "hungary", "austria"]);
/** A state or region an address ends with: a town is named before it. */
const REGIONS = new Set(["kerala", "karnataka", "tamil nadu", "goa", "maharashtra", "rajasthan", "gujarat", "punjab", "haryana", "uttar pradesh", "uttarakhand", "himachal pradesh",
  "madhya pradesh", "andhra pradesh", "telangana", "odisha", "orissa", "west bengal", "bihar", "jharkhand", "assam", "sikkim", "meghalaya", "jammu and kashmir", "ladakh", "delhi",
  "puducherry", "pondicherry", "chhattisgarh", "tripura", "manipur", "mizoram", "nagaland", "arunachal pradesh", "andaman and nicobar islands", "lakshadweep", "england", "scotland", "wales",
  "california", "new york", "texas", "florida", "bali"]);
/** Words of an address part that make it a street, not a town. */
const STREET = /\b(road|rd|street|st|lane|ln|marg|cross|main|avenue|ave|highway|hwy|near|opp|opposite|behind|po|post|floor|block|sector|phase)\b/i;
/** Words that name a station or an airport, not its town. */
const STATION_WORDS = /\b(railway|rly|station|stn|jn|jct|junction|halt|airport|international|domestic|terminal|terminus|bus stand|bus station|metro|cantt)\b/gi;

const clean = (s: string) => s.replace(/\s+/g, " ").replace(/^[\s.,;:!-]+|[\s.,;:!-]+$/g, "").trim();
/** A place's name as a lookup can use: letters, 3 to 50 characters, no digits (a flight number, a pin code), not a code. */
function placeName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = clean(raw.split(/[,(|·]/)[0].replace(/\b[A-Z]{1,3}\s?\d+\w*\b/g, "").replace(/\d+/g, ""));
  if (s.length < 3 || s.length > 50 || /^[A-Z]{3,5}$/.test(s) || !/\p{L}{3}/u.test(s)) return null;
  return s;
}
/** A station's, an airport's or a terminal's town as its name gives it: codes, brackets and station words dropped
 *  ("SMVT Bengaluru (SMVB)" is Bengaluru; "Kochi International Airport" is Kochi). */
export function townOfStop(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.split(/[,|·]/)[0].replace(/\([^)]*\)/g, " ").replace(STATION_WORDS, " ").replace(/\b[A-Z]{2,5}\b/g, " ");
  return placeName(s);
}

/** The destination a journey names: "Flight to Budapest, LH 763" is Budapest; "Train 06555: SMVT Bengaluru to Varkalasivagiri
 *  (PNR ...)" is Varkalasivagiri; codes alone ("KCG to YNK") name none. */
export function destinationOf(title: string): string | null {
  const to = /\bto\s+(.+)$/i.exec(title)?.[1];
  if (to) return townOfStop(to);
  return townOfStop(/(?:→|->|–>)\s*(.+)$/.exec(title)?.[1]);
}
/** Where a journey leaves from: the words before " to " (after any "Train 123:" head). */
export function originOf(title: string): string | null {
  const m = /(?:^|:)\s*([^:]+?)\s+to\s+/i.exec(title);
  // "Flight to Budapest" names where it goes, not where from.
  const from = m?.[1] && !new RegExp(`^(?:${TRAVEL.source})$`, "i").test(m[1].trim()) ? m[1] : null;
  return townOfStop(from) ?? townOfStop(/^([^→]+?)\s*(?:→|->|–>)/.exec(title)?.[1]);
}

/** The town an address names: its parts after the first, without numbers, streets, lone lower-case words, countries and a
 *  trailing state; the last of them ("PADDLE CULT Varkala, Black beach road Thiruvambadi, beach, Varkala, Kerala 695141" is
 *  Varkala; "Taj Malabar, Willingdon Island, Kochi, Kerala, India" is Kochi). */
export function cityOf(location: string | null | undefined): string | null {
  if (!location) return null;
  const parts = location.split(",").slice(1).map((p) => clean(p.replace(/\d+/g, " ")))
    .filter((p) => p && /^\p{Lu}/u.test(p) && !STREET.test(p) && !COUNTRIES.has(p.toLowerCase()));
  while (parts.length > 1 && REGIONS.has(parts[parts.length - 1].toLowerCase())) parts.pop();
  return placeName(parts.at(-1));
}

/** Two place names are the same town when one's words hold the other's ("SMVT Bengaluru" and "Bengaluru"). */
const words = (s: string) => new Set(s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").split(/[^\p{L}]+/u).filter((w) => w.length > 2));
export function sameTown(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return false;
  return [...x].every((w) => y.has(w)) || [...y].every((w) => x.has(w));
}

/** A trip span's destination from its own title: "Trip to Goa", "Holiday in Varkala", "Varkala trip", else its location's town. */
function tripPlace(e: SubjectEvent): string | null {
  const m = /\b(?:trip|holiday|holidays|vacation|getaway|tour)\s+(?:to|in|at)\s+(.+)$/i.exec(e.title)?.[1]
    ?? /^(?:the\s+)?(.+?)\s+(?:trip|holiday|holidays|vacation|getaway|tour)\b/i.exec(e.title)?.[1];
  return placeName(m) ?? cityOf(e.location) ?? placeName(e.location);
}

const firstLink = (...texts: (string | null | undefined)[]): string | null => {
  for (const t of texts) { const m = /https:\/\/[^\s<>"')]+/.exec(t ?? ""); if (m) return m[0].replace(/[.,;]+$/, ""); }
  return null;
};
const cityAsk = (city: string): Ask => ({ query: city, subject: { name: city, kind: "city" } });
const placeAsks = (name: string, city: string | null): Ask[] =>
  city && !name.toLowerCase().includes(city.toLowerCase()) ? [{ query: `${name} ${city}`, subject: { name, city } }, { query: name, subject: { name, city } }] : [{ query: name, subject: { name } }];
const plan = (why: PhotoWhy, asks: Ask[]): PhotoPlan => ({ why, asks, key: `${RULE}|${why}|${asks.map((a) => ("page" in a ? `page:${a.page}` : a.query)).join("|")}` });
const shift = (date: string, days: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const endOf = (e: SubjectEvent) => (e.end_date && e.end_date > e.date ? e.end_date : e.date);

type Kind = "journey" | "stay" | "span";
type TripPart = { e: SubjectEvent; kind: Kind };
function tripKind(e: SubjectEvent, types: Record<string, string>): Kind | null {
  if (e.kind === "deadline" || e.repeat !== "none" || e.status === "cancelled") return null;
  const type = types[e.id];
  if (type === "journey") return "journey";
  if (type === "stay") return "stay";
  if (type && type !== "occasion") return null;
  if (STAY.test(e.title)) return "stay";
  if (TRAVEL.test(e.title)) return "journey";
  if (e.end_date && e.end_date > e.date && TRIP.test(e.title) && !ORDINARY.test(e.title)) return "span";
  return null;
}
/** A journey's own ends: its title's, else its location's ("SMVT Bengaluru (SMVB) to Varkalasivagiri (VAK)"). */
const journeyTo = (e: SubjectEvent) => destinationOf(e.title) ?? destinationOf(e.location ?? "");
const journeyFrom = (e: SubjectEvent) => originOf(e.title) ?? originOf(e.location ?? "");
const stayTown = (e: SubjectEvent) => cityOf(e.location) ?? placeName(/\bin\s+(.+)$/i.exec(e.title)?.[1]);

/** The trip an event is part of: the travel events (journeys, stays, spans) within TRIP_GAP_DAYS of each other around it. */
function tripOf(e: SubjectEvent, all: SubjectEvent[], types: Record<string, string>): TripPart[] {
  const travel = [...all.filter((x) => x.id !== e.id), e].map((x) => ({ e: x, kind: tripKind(x, types) })).filter((x): x is TripPart => !!x.kind)
    .sort((a, b) => a.e.date.localeCompare(b.e.date) || (a.e.start_time ?? "").localeCompare(b.e.start_time ?? ""));
  const groups: TripPart[][] = [];
  let end = "";
  for (const t of travel) {
    if (!groups.length || t.e.date > shift(end, TRIP_GAP_DAYS)) { groups.push([]); end = ""; }
    groups.at(-1)!.push(t);
    if (endOf(t.e) > end) end = endOf(t.e);
  }
  return groups.find((g) => g.some((t) => t.e.id === e.id)) ?? [];
}

/** The trip's destination, never home: a stay's town first (its address names the town plainly), then where its first
 *  journey went, then any journey's other end that is not home, then a span's own place. */
function destinationFor(trip: TripPart[], home: string | null): string | null {
  const journeys = trip.filter((t) => t.kind === "journey");
  const homeTown = home ?? (journeys[0] ? journeyFrom(journeys[0].e) : null);
  const away = (s: string | null) => (s && !sameTown(s, homeTown) ? s : null);
  for (const t of trip) if (t.kind === "stay") { const s = away(stayTown(t.e)); if (s) return s; }
  for (const t of journeys) { const s = away(journeyTo(t.e)); if (s) return s; }
  for (const t of journeys) { const s = away(journeyFrom(t.e)); if (s) return s; }
  for (const t of trip) if (t.kind === "span") { const s = away(tripPlace(t.e)); if (s) return s; }
  return null;
}

/** A trip's town, never home, by the photo's own rule (destinationFor): the trip-offer line names it ("Your train to Varkala"),
 *  not a station ("Varkalasivagiri"). `events` are the trip's; `types` plan-prep's per id. Null when no town is known. */
export function tripDestination(events: SubjectEvent[], types: Record<string, string> = {}, home: string | null = null): string | null {
  const trip = events.map((e) => ({ e, kind: tripKind(e, types) })).filter((x): x is TripPart => !!x.kind)
    .sort((a, b) => a.e.date.localeCompare(b.e.date) || (a.e.start_time ?? "").localeCompare(b.e.start_time ?? ""));
  return destinationFor(trip, home);
}

/** The trip whose days hold this event, if any. */
function tripOfDay(e: SubjectEvent, all: SubjectEvent[], types: Record<string, string>): TripPart[] | null {
  const inside = all.find((x) => x.id !== e.id && tripKind(x, types) && x.date <= e.date && endOf(x) >= e.date);
  return inside ? tripOf(inside, all, types) : null;
}

/** What to look up for this event's photo, or null when it gets none. `all` is the calendar's events (for the trip an event is
 *  part of); `types` is plan-prep's type per event id, when known; `home` the household's town, when known. */
export function photoPlan(e: SubjectEvent, all: SubjectEvent[] = [], types: Record<string, string> = {}, home: string | null = null): PhotoPlan | null {
  const kind = tripKind(e, types);
  if (kind) {
    const dest = destinationFor(tripOf(e, all, types), home);
    if (kind === "stay") {
      const name = placeName(e.title.replace(/^(?:stay|staying|check[- ]?in)\s+(?:at|in)\s+/i, "")) ?? placeName(e.location);
      const page = firstLink(e.notes, e.location);
      // Its own photo first, then (always) the destination's.
      const asks: Ask[] = [...(page ? [{ page }] : []), ...(name ? placeAsks(name, dest) : []), ...(dest ? [cityAsk(dest)] : [])];
      return asks.length ? plan("stay", asks) : null;
    }
    return dest ? plan(kind === "journey" ? "travel" : "trip", [cityAsk(dest)]) : null;
  }
  if (e.kind === "deadline" || e.repeat !== "none" || e.status === "cancelled") return null;
  const type = types[e.id];
  if (type && type !== "occasion") return null;   // an appointment, a meeting, a reminder ...: none
  if (ORDINARY.test(e.title) || !OUTING.test(e.title)) return null;
  const name = placeName(e.location) ?? placeName(e.title.replace(/^(?:a\s+)?(?:visit|trip|outing|day out|excursion)\s+(?:to|at)\s+/i, ""));
  if (!name) return null;
  // An outing during a trip is in its destination.
  const span = tripOfDay(e, all, types);
  const city = (span ? destinationFor(span, home) : null) ?? cityOf(e.location);
  const page = firstLink(e.notes, e.location);
  return plan("outing", [...(page ? [{ page }] : []), ...placeAsks(name, city)]);
}
