// A trip's town (3.7.0), decided in code, the same every time: the trip-offer line names it ("Your train to Varkala on 25 Dec"),
// not a station ("Varkalasivagiri"). A trip is its journeys, its stays and a span over several days; its town is the place away
// from home: a stay's town first (its address names it plainly), then where its journeys go. Home is the household's town when
// known, else where the trip's first journey left from, and is never the answer.

export type SubjectEvent = { id: string; title: string; date: string; end_date?: string | null; start_time?: string | null; location: string | null; notes: string | null;
  kind: string; repeat: string; status: string };

const TRAVEL = /\b(flight|flights|fly|flying|train|bus|coach|ferry|cruise|journey)\b/i;
const TRIP = /\b(trip|holiday|holidays|vacation|getaway|tour)\b/i;
const STAY = /\b(stay|hotel|resort|homestay|home stay|villa|hostel|airbnb|lodge|guest ?house|cottage)\b/i;
/** Ordinary family life: never a trip span, whatever else the title says. */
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

/** A trip's town, never home, by destinationFor: the trip-offer line names it ("Your train to Varkala"),
 *  not a station ("Varkalasivagiri"). `events` are the trip's; `types` plan-prep's per id. Null when no town is known. */
export function tripDestination(events: SubjectEvent[], types: Record<string, string> = {}, home: string | null = null): string | null {
  const trip = events.map((e) => ({ e, kind: tripKind(e, types) })).filter((x): x is TripPart => !!x.kind)
    .sort((a, b) => a.e.date.localeCompare(b.e.date) || (a.e.start_time ?? "").localeCompare(b.e.start_time ?? ""));
  return destinationFor(trip, home);
}
