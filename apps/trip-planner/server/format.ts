const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-12-12` (or a date-time starting with it) as `12 Dec`: day without a leading zero, English 3-letter month. */
export function dMon(date: string): string {
  const [, , m, d] = /^(\d{4})-(\d{2})-(\d{2})/.exec(date) ?? [];
  if (!m) return date;
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m}`;
}

/** The `HH:MM` of a `YYYY-MM-DDTHH:MM` date-time. */
export const hhmm = (dateTime: string): string => dateTime.slice(11, 16);

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A day header: `2026-12-12` as `Saturday 12 Dec`. Read as a UTC date, so the viewer's time zone never shifts the weekday. */
export function weekdayDMon(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return date;
  return `${WEEKDAYS[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()]} ${dMon(date)}`;
}

const CONTINENTS: Record<string, string> = {
  Europe: "AD AL AT AX BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA XK",
  Asia: "AE AF AM AZ BD BH BN BT CN GE HK ID IL IN IQ IR JO JP KG KH KP KR KW KZ LA LB LK MM MN MO MV MY NP OM PH PK PS QA SA SG SY TH TJ TL TM TR TW UZ VN YE",
  Africa: "AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TG TN TZ UG YT ZA ZM ZW",
  "North America": "AG AI AW BB BL BM BQ BS BZ CA CR CU CW DM DO GD GL GP GT HN HT JM KN KY LC MF MQ MS MX NI PA PM PR SV SX TC TT US VC VG VI",
  "South America": "AR BO BR CL CO EC FK GF GY PE PY SR UY VE",
  Oceania: "AS AU CK FJ FM GU KI MH MP NC NF NR NU NZ PF PG PN PW SB TK TO TV UM VU WF WS",
};
const CONTINENT_OF = new Map(Object.entries(CONTINENTS).flatMap(([c, codes]) => codes.split(" ").map((k) => [k, c] as const)));
/** A country's continent by its ISO code ("HU" → Europe), or null. */
export const continentOf = (code: string | null | undefined): string | null => (code ? CONTINENT_OF.get(code.toUpperCase()) ?? null : null);
const REGION_NAMES = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch { return null; } })();
const countryName = (code: string) => REGION_NAMES?.of(code.toUpperCase()) ?? code.toUpperCase();
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export interface TripNameInput {
  /** The trip's own name (the trip_name setting: the agent's, or the person's in Settings). */ name?: string | null;
  /** The destination setting: used when it names the trip, not when it is only one of several stops. */ destination?: string | null;
  /** The stops in order, each with its country's ISO code when the geocoder knows it. */ stops: { place: string; country?: string | null }[];
  /** The trip's first day (YYYY-MM-DD), for the month in a fallback name. */ start?: string | null;
}

/**
 * The trip's name, one rule for the Route header, the calendar and the agent (task 24, owner 2026-11-29: "a nice name, not a
 * formula"; never the list of places). The name the agent or the person set; else, read naturally: where (one stop's place; one
 * country's name; one continent; else "<first stop> & N more") and when ("in June" from the trip's first day, else "trip"):
 * "Varkala in December", "Europe in June", "Varkala trip".
 */
export function tripName(o: TripNameInput): string {
  const own = o.name?.trim();
  if (own) return own;
  const stops = o.stops.map((s) => ({ ...s, place: s.place.trim() })).filter((s) => s.place);
  const d = o.destination?.trim();
  const onlyAStop = !!d && stops.length > 1 && stops.some((s) => s.place.toLowerCase() === d.toLowerCase());
  let where = "";
  if (d && !onlyAStop) where = d;
  else if (stops.length === 1) where = stops[0].place;
  else if (stops.length > 1) {
    const codes = stops.map((s) => s.country?.toUpperCase() || null);
    const known = codes.every(Boolean);
    const conts = codes.map(continentOf);
    if (known && new Set(codes).size === 1) where = countryName(codes[0]!);
    else if (known && conts.every(Boolean) && new Set(conts).size === 1) where = conts[0]!;
    else where = `${stops[0].place} & ${stops.length - 1} more`;
  }
  if (!where) return "";
  const m = o.start && /^\d{4}-(\d{2})/.exec(o.start);
  return m ? `${where} in ${MONTH_NAMES[Number(m[1]) - 1]}` : `${where} trip`;
}
