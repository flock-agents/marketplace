// Flights need airport codes: a small city → IATA map (R7). Unknown names pass through as they are.
const IATA: Record<string, string> = {
  bengaluru: "BLR", bangalore: "BLR",
  kochi: "COK", cochin: "COK", munnar: "COK",
  goa: "GOI", jaipur: "JAI", delhi: "DEL", "new delhi": "DEL", udaipur: "UDR",
  dehradun: "DED", rishikesh: "DED",
  mumbai: "BOM", bombay: "BOM", chennai: "MAA", madras: "MAA", hyderabad: "HYD", kolkata: "CCU", calcutta: "CCU",
  denpasar: "DPS", bali: "DPS", dubai: "DXB", singapore: "SIN",
  coorg: "IXE", madikeri: "IXE",
};

export function toIata(place: string): string {
  const p = place.trim();
  if (/^[A-Z]{3}$/.test(p)) return p;
  return IATA[p.toLowerCase().replace(/\s+/g, " ")] ?? p;
}
