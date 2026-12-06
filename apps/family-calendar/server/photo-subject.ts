// Which events get a photo the calendar finds itself (3.7.0, owner 2026-12-06), decided in code, the same every time:
// - a journey (a flight, a train, a bus, a ferry): its destination's photo, from "to <place>" in its title;
// - a trip over several days ("Goa trip", "Holiday in Varkala"): its destination's photo;
// - a stay (a hotel, a homestay, a resort): the stay's own photo (its page's preview picture when its notes give a site, else
//   Wikipedia), else the destination's;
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

const TRAVEL = /\b(flight|flights|fly|flying|train|bus|coach|ferry|cruise|journey)\b/i;
const TRIP = /\b(trip|holiday|holidays|vacation|getaway|tour)\b/i;
const STAY = /\b(stay|hotel|resort|homestay|home stay|villa|hostel|airbnb|lodge|guest ?house|cottage)\b/i;
const OUTING = /\b(visit|outing|picnic|zoo|museum|park|fort|palace|beach|lake|falls|waterfall|temple|aquarium|safari|trek|trekking|hike|hiking|amusement|excursion|sightseeing|day out|boating|gardens?|sanctuary|planetarium|wonderla|snow ?world)\b/i;
/** Ordinary family life: never a place worth a photo, whatever else the title says (an outing or a trip span only). */
const ORDINARY = /\b(school|class|classes|lesson|lessons|tuition|coaching|practice|training|exam|exams|test|ptm|parent[- ]teacher|meeting|appointment|doctor|dentist|clinic|hospital|vaccin\w*|check-?up|fee|fees|due|deadline|submit|submission|call|interview|webinar|homework|assignment|swimming|football|cricket|dance|music|piano|karate|tennis|badminton|skating|office|work)\b/i;
const COUNTRIES = new Set(["india", "usa", "us", "united states", "uk", "united kingdom", "uae", "united arab emirates", "france", "germany", "italy", "spain", "japan", "singapore", "thailand", "sri lanka", "nepal", "czech republic", "czechia", "hungary", "austria"]);

const clean = (s: string) => s.replace(/\s+/g, " ").replace(/[\s.,;:!-]+$/, "").trim();
/** A place's name as a lookup can use: letters, 3 to 50 characters, no digits (a flight number, a pin code), not an airport code. */
function placeName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = clean(raw.split(/[,(|·]/)[0].replace(/\b[A-Z]{1,3}\s?\d+\w*\b/g, "").replace(/\d+/g, ""));
  if (s.length < 3 || s.length > 50 || /^[A-Z]{3}$/.test(s) || !/\p{L}{3}/u.test(s)) return null;
  return s;
}

/** The destination a journey's title names: "Flight to Budapest, LH 763" is Budapest; "KCG → YNK" names none (codes). */
export function destinationOf(title: string): string | null {
  const to = /\bto\s+(.+)$/i.exec(title)?.[1];
  if (to) return placeName(to);
  const arrow = /(?:→|->|–>)\s*(.+)$/.exec(title)?.[1];
  return placeName(arrow);
}

/** The town an address names: of its parts after the first that have no digits and are not a country, the next to last (a
 *  state comes last: "Taj Malabar, Willingdon Island, Kochi, Kerala, India" is Kochi), or the only one ("Wonderla, Bengaluru"). */
export function cityOf(location: string | null | undefined): string | null {
  if (!location) return null;
  const parts = location.split(",").map((p) => p.trim()).slice(1).filter((p) => p && !/\d/.test(p) && !COUNTRIES.has(p.toLowerCase()));
  return placeName(parts.length >= 2 ? parts[parts.length - 2] : parts[0]);
}

/** A trip's destination from its own title: "Trip to Goa", "Holiday in Varkala", "Varkala trip", else its location's town. */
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
const plan = (why: PhotoWhy, asks: Ask[]): PhotoPlan => ({ why, asks, key: `${why}|${asks.map((a) => ("page" in a ? `page:${a.page}` : a.query)).join("|")}` });

/** What a stay or an outing is near: the place the trip's journey before it went to (on or before its day, at most two weeks
 *  before), or the trip over several days it falls in. */
function tripCityFor(e: SubjectEvent, all: SubjectEvent[], types: Record<string, string>): string | null {
  const live = all.filter((x) => x.id !== e.id && x.status !== "cancelled" && x.repeat === "none");
  const before = live.filter((x) => isTravel(x, types) && destinationOf(x.title) && (x.date < e.date || (x.date === e.date && !!x.start_time && !!e.start_time && x.start_time <= e.start_time)) && x.date >= shift(e.date, -14))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? "").localeCompare(b.start_time ?? "")).at(-1);
  if (before) return destinationOf(before.title);
  const span = live.find((x) => x.end_date && x.date <= e.date && x.end_date >= e.date && TRIP.test(x.title) && !ORDINARY.test(x.title));
  return span ? tripPlace(span) : null;
}
const shift = (date: string, days: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const isTravel = (e: SubjectEvent, types: Record<string, string>) => types[e.id] === "journey" || (TRAVEL.test(e.title) && !STAY.test(e.title));

/** What to look up for this event's photo, or null when it gets none. `all` is the calendar's events (for a stay's or an outing's
 *  trip); `types` is plan-prep's type per event id, when known. */
export function photoPlan(e: SubjectEvent, all: SubjectEvent[] = [], types: Record<string, string> = {}): PhotoPlan | null {
  if (e.kind === "deadline" || e.repeat !== "none" || e.status === "cancelled") return null;
  const type = types[e.id];
  if (type && !["journey", "stay", "occasion"].includes(type)) return null;   // an appointment, a meeting, a reminder ...: none
  const title = e.title.trim();
  // A stay: its own photo first (its site's preview picture, then Wikipedia by its name), then the destination's.
  if (type === "stay" || (STAY.test(title) && type !== "journey")) {
    const name = placeName(title.replace(/^(?:stay|staying|check[- ]?in)\s+(?:at|in)\s+/i, "")) ?? placeName(e.location);
    const city = tripCityFor(e, all, types) ?? cityOf(e.location) ?? placeName(/\bin\s+(.+)$/i.exec(title)?.[1]);
    const page = firstLink(e.notes, e.location);
    const asks: Ask[] = [...(page ? [{ page }] : []), ...(name ? placeAsks(name, city) : []), ...(city ? [cityAsk(city)] : [])];
    return asks.length ? plan("stay", asks) : null;
  }
  if (isTravel(e, types)) {
    const to = destinationOf(title);
    return to ? plan("travel", [cityAsk(to)]) : null;
  }
  if (ORDINARY.test(title)) return null;
  if (e.end_date && e.end_date > e.date && TRIP.test(title)) {
    const to = tripPlace(e);
    return to ? plan("trip", [cityAsk(to)]) : null;
  }
  if (OUTING.test(title)) {
    const name = placeName(e.location) ?? placeName(title.replace(/^(?:a\s+)?(?:visit|trip|outing|day out|excursion)\s+(?:to|at)\s+/i, ""));
    if (!name) return null;
    const city = tripCityFor(e, all, types) ?? cityOf(e.location);
    const page = firstLink(e.notes, e.location);
    return plan("outing", [...(page ? [{ page }] : []), ...placeAsks(name, city)]);
  }
  return null;
}
