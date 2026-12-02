// Flights need airport codes: a small city → IATA map (R7), and for a place with no airport of its own (Ubud, Wayanad) the
// nearest airport to its point. A place neither finds has no airport the app knows: its leg is the agent's job.
const IATA: Record<string, string> = {
  bengaluru: "BLR", bangalore: "BLR",
  kochi: "COK", cochin: "COK", munnar: "COK",
  goa: "GOI", jaipur: "JAI", delhi: "DEL", "new delhi": "DEL", udaipur: "UDR",
  dehradun: "DED", rishikesh: "DED",
  mumbai: "BOM", bombay: "BOM", chennai: "MAA", madras: "MAA", hyderabad: "HYD", kolkata: "CCU", calcutta: "CCU",
  denpasar: "DPS", bali: "DPS", dubai: "DXB", singapore: "SIN",
  coorg: "IXE", madikeri: "IXE", mangaluru: "IXE", mangalore: "IXE",
  trivandrum: "TRV", thiruvananthapuram: "TRV", varkala: "TRV", kozhikode: "CCJ", calicut: "CCJ", kannur: "CNN", mysuru: "MYQ", mysore: "MYQ",
  pune: "PNQ", ahmedabad: "AMD", srinagar: "SXR", leh: "IXL", guwahati: "GAU", bagdogra: "IXB", amritsar: "ATQ", lucknow: "LKO", varanasi: "VNS",
  chandigarh: "IXC", jodhpur: "JDH", "port blair": "IXZ", coimbatore: "CJB", madurai: "IXM", bhubaneswar: "BBI",
  "abu dhabi": "AUH", doha: "DOH", bangkok: "BKK", phuket: "HKT", krabi: "KBV", "chiang mai": "CNX", "kuala lumpur": "KUL", langkawi: "LGK",
  colombo: "CMB", male: "MLE", kathmandu: "KTM", hanoi: "HAN", "ho chi minh city": "SGN", "da nang": "DAD", "hong kong": "HKG", tokyo: "NRT",
  london: "LHR", paris: "CDG", amsterdam: "AMS", frankfurt: "FRA", rome: "FCO", barcelona: "BCN", zurich: "ZRH", vienna: "VIE", prague: "PRG",
  budapest: "BUD", istanbul: "IST", "new york": "JFK", "san francisco": "SFO", sydney: "SYD",
};

export function toIata(place: string): string {
  const p = place.trim();
  if (/^[A-Z]{3}$/.test(p)) return p;
  return IATA[p.toLowerCase().replace(/\s+/g, " ")] ?? p;
}

/** The airport a name says: a code as it is, or a city the table knows; null for any other name. */
export function airportByName(place: string): string | null {
  const code = toIata(place);
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/** Airports with scheduled flights that families fly to, each with its point: [code, lat, lng]. */
const AIRPORTS: [string, number, number][] = [
  ["BLR", 13.199, 77.706], ["COK", 10.152, 76.402], ["GOI", 15.381, 73.831], ["JAI", 26.824, 75.812], ["DEL", 28.556, 77.1], ["UDR", 24.618, 73.896],
  ["DED", 30.19, 78.18], ["BOM", 19.09, 72.866], ["MAA", 12.994, 80.171], ["HYD", 17.24, 78.429], ["CCU", 22.655, 88.447], ["IXE", 12.961, 74.89],
  ["TRV", 8.482, 76.92], ["CCJ", 11.137, 75.955], ["CNN", 11.918, 75.547], ["MYQ", 12.23, 76.656], ["PNQ", 18.582, 73.92], ["AMD", 23.077, 72.635],
  ["SXR", 33.987, 74.774], ["IXL", 34.136, 77.546], ["GAU", 26.106, 91.586], ["IXB", 26.681, 88.329], ["ATQ", 31.71, 74.797], ["LKO", 26.761, 80.889],
  ["VNS", 25.452, 82.859], ["IXC", 30.673, 76.789], ["JDH", 26.251, 73.049], ["IXZ", 11.641, 92.73], ["CJB", 11.03, 77.043], ["IXM", 9.835, 78.093],
  ["VTZ", 17.721, 83.224], ["BBI", 20.244, 85.818], ["NAG", 21.092, 79.047], ["IDR", 22.722, 75.801], ["BHO", 23.287, 77.337], ["KUU", 31.877, 77.154],
  ["DHM", 32.165, 76.263], ["DPS", -8.748, 115.167], ["DXB", 25.253, 55.366], ["AUH", 24.433, 54.651], ["DOH", 25.273, 51.608], ["SIN", 1.364, 103.991],
  ["BKK", 13.69, 100.75], ["HKT", 8.113, 98.317], ["KBV", 8.099, 98.986], ["USM", 9.548, 100.062], ["CNX", 18.767, 98.963], ["KUL", 2.746, 101.71],
  ["LGK", 6.33, 99.729], ["PEN", 5.297, 100.277], ["CMB", 7.181, 79.884], ["MLE", 4.192, 73.529], ["KTM", 27.697, 85.359], ["HAN", 21.221, 105.807],
  ["SGN", 10.819, 106.652], ["DAD", 16.044, 108.199], ["HKG", 22.308, 113.918], ["NRT", 35.772, 140.393], ["LHR", 51.47, -0.454], ["CDG", 49.01, 2.548],
  ["AMS", 52.31, 4.768], ["FRA", 50.038, 8.562], ["FCO", 41.8, 12.239], ["BCN", 41.297, 2.083], ["ZRH", 47.458, 8.555], ["VIE", 48.11, 16.57],
  ["PRG", 50.101, 14.26], ["BUD", 47.439, 19.262], ["IST", 41.275, 28.752], ["JFK", 40.641, -73.778], ["SFO", 37.619, -122.375], ["SYD", -33.94, 151.175],
];
/** How far a place may be from the airport that serves it. */
export const AIRPORT_KM = 120;

/** The nearest airport to a point, when one is within AIRPORT_KM; else null. */
export function nearestAirport(at: { lat: number; lng: number }): string | null {
  const r = Math.PI / 180;
  let best: string | null = null, bestKm = AIRPORT_KM;
  for (const [code, lat, lng] of AIRPORTS) {
    const h = Math.sin(((lat - at.lat) * r) / 2) ** 2 + Math.cos(at.lat * r) * Math.cos(lat * r) * Math.sin(((lng - at.lng) * r) / 2) ** 2;
    const km = 2 * 6371 * Math.asin(Math.sqrt(h));
    if (km <= bestKm) { best = code; bestKm = km; }
  }
  return best;
}
